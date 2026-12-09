#!/usr/bin/env node
// orchestrator capacity. How much work this machine takes at once, in proportion to its memory. Nothing is set per
// project or per machine: every number comes from the RAM the machine has and the RAM free right now.
// (7 builders, 3 reviewers and up to 9 test suites at once slowed the machine, made timing tests
// fail and spent the account's weekly limit.)
//
// The guard uses it three ways:
//   - It caps the agents alive at once: `writers` that change files, `readers` that only judge or read. It counts
//     every orchestrator project on the machine, since they share its memory.
//   - It queues the stop checks (verify.onBuilderStop): at most `heavyChecks` run at once on the machine.
//   - It caps the test runner's workers in those checks (VITEST_MAX_WORKERS), so one suite fits in the free memory.
//
//   node capacity.mjs                  print this machine's numbers
//   node capacity.mjs list             list the agents counted now
//   node capacity.mjs forget <id>      stop counting an agent that ended without a stop (TaskStop, a crash)
//   node capacity.mjs run "<command>"  run a heavy command in a check slot, with the worker cap: the orchestrator's
//                                      verify.all goes through it
//
// ORCHESTRATOR_RUNTIME_DIR moves the records (tests). ORCHESTRATOR_MEMORY_GB="<total>,<free>" replaces the measure (tests).

import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const GB = 2 ** 30;
// A test worker with a DOM (jsdom, happy-dom) takes about this much.
const WORKER_GB = 0.5;
// An agent counts while it made a tool call this recently. One stopped without a stop hook drops out after it.
export const LIVE_MS = 30 * 60e3;
// A launch counts before its agent's first tool call, for this long.
export const PENDING_MS = 3 * 60e3;
// A check slot older than this is a dead check's: the stop hook's own limit is 1100 s.
const SLOT_MS = 20 * 60e3;
const REFRESH_MS = 60e3;

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(n)));

/** This machine's numbers. Free memory below a quarter of the total halves the writers and allows one check. */
export function capacity({ totalGB, freeGB, cpus = os.cpus().length, platform = process.platform } = {}) {
  const fake = /^\s*([\d.]+)\s*,\s*([\d.]+)\s*$/.exec(process.env.ORCHESTRATOR_MEMORY_GB ?? "");
  totalGB ??= fake ? Number(fake[1]) : os.totalmem() / GB;
  freeGB ??= fake ? Number(fake[2]) : os.freemem() / GB;
  // macOS counts only pages nobody holds as free, not the cache it hands back: there the free figure says nothing.
  const free = platform === "darwin" && !fake ? totalGB : freeGB;
  const tight = free < totalGB / 4;
  // A "16 GB" machine reports 15.8: the limits use the whole gigabytes it was sold with.
  const sold = Math.round(totalGB);
  let writers = clamp(sold / 5, 1, 6);
  const readers = clamp(sold / 8, 1, 4);
  let heavyChecks = clamp(sold / 16, 1, 4);
  if (tight) { writers = Math.max(1, Math.floor(writers / 2)); heavyChecks = 1; }
  // Each check gets its share of 40 % of the RAM, and never more than 70 % of what is free now.
  const room = Math.min(totalGB * 0.4, free * 0.7) / heavyChecks;
  const testWorkers = clamp(room / WORKER_GB, 1, Math.max(1, cpus - 1));
  const r1 = (n) => Math.round(n * 10) / 10;
  return { totalGB: r1(totalGB), freeGB: r1(freeGB), cpus, tight, writers, readers, heavyChecks, testWorkers };
}

export const describe = (c) => `This machine has ${c.totalGB} GB of RAM, ${c.freeGB} GB free${c.tight ? " (under a quarter: limits halved)" : ""}. `
  + `At most ${c.writers} writing agents and ${c.readers} reading agents run at once, `
  + `${c.heavyChecks} heavy check${c.heavyChecks === 1 ? "" : "s"} (full test suite, type check, build) at a time, with ${c.testWorkers} test workers each.`;

// ---------- the agents alive on this machine

export const runtimeDir = () => process.env.ORCHESTRATOR_RUNTIME_DIR || path.join(os.tmpdir(), "claude-orchestrator");
const agentsFile = () => path.join(runtimeDir(), "agents.json");

// Built-in agents that only read. Every other agent outside the roles may write.
const BUILTIN_READERS = /^(Explore|Plan|claude-code-guide|web-fetch|statusline-setup)$/;
/** "reader" or "writer". readOnly: the role's own answer, when it is a role. */
export const kindOf = (type, readOnly) => (readOnly === true || BUILTIN_READERS.test(String(type).replace(/^.*:/, "")) ? "reader" : "writer");

function readAgents() {
  try { const a = JSON.parse(readFileSync(agentsFile(), "utf8")); return { live: a.live ?? {}, pending: a.pending ?? [] }; }
  catch { return { live: {}, pending: [] }; }
}
function writeAgents(a, now = Date.now()) {
  a.live = Object.fromEntries(Object.entries(a.live).filter(([, e]) => now - e.at < LIVE_MS));
  a.pending = a.pending.filter((p) => now - p.at < PENDING_MS);
  try {
    mkdirSync(runtimeDir(), { recursive: true });
    const tmp = `${agentsFile()}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(a));
    renameSync(tmp, agentsFile());
  } catch { /* without a record the caps count less, never more */ }
}

/** The agents counted now, by kind. */
export function liveCounts(now = Date.now()) {
  const a = readAgents(), n = { writer: 0, reader: 0 };
  for (const e of Object.values(a.live)) if (now - e.at < LIVE_MS) n[e.kind]++;
  for (const p of a.pending) if (now - p.at < PENDING_MS) n[p.kind]++;
  return n;
}

/** A launch the main session is about to make. */
export function addPending(kind, type, now = Date.now()) {
  const a = readAgents();
  a.pending.push({ kind, type, at: now });
  writeAgents(a, now);
}

/** An agent at work: its start replaces one pending launch of its type; later calls only refresh it. */
export function touchAgent(id, kind, type, now = Date.now()) {
  if (!id) return;
  const a = readAgents(), e = a.live[id];
  if (e && now - e.at < REFRESH_MS) return;
  if (!e) {
    let i = a.pending.findIndex((p) => p.type === type);
    if (i < 0) i = a.pending.findIndex((p) => p.kind === kind);
    if (i >= 0) a.pending.splice(i, 1);
  }
  a.live[id] = { kind, type, at: now };
  writeAgents(a, now);
}

export function forgetAgent(id) {
  const a = readAgents();
  if (!(id in a.live)) return false;
  delete a.live[id];
  writeAgents(a);
  return true;
}

// ---------- check slots

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** Waits for one of `slots` check slots until `deadline`. Returns a release function, or null when time ran out. */
export function acquireSlot(slots, deadline, { poll = 2000 } = {}) {
  const dir = path.join(runtimeDir(), "checks");
  try { mkdirSync(dir, { recursive: true }); } catch { return () => {}; }
  for (;;) {
    for (let i = 0; i < slots; i++) {
      const f = path.join(dir, `slot-${i}`);
      try {
        writeFileSync(f, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx" });
        let done = false;
        const release = () => { if (!done) { done = true; try { unlinkSync(f); } catch {} } };
        process.on("exit", release);
        return release;
      } catch {
        try {
          const s = JSON.parse(readFileSync(f, "utf8"));
          if (!alive(s.pid) || Date.now() - s.at > SLOT_MS) unlinkSync(f);
        } catch { /* taken or unreadable: wait */ }
      }
    }
    if (Date.now() + poll > deadline) return null;
    sleep(poll);
  }
}

/** The environment for a heavy command: the worker cap, unless the human set one. */
export const checkEnv = (c = capacity()) => ({ ...process.env, VITEST_MAX_WORKERS: process.env.VITEST_MAX_WORKERS ?? String(c.testWorkers) });

// ---------- command line

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd) {
    const c = capacity();
    console.log(describe(c));
    console.log(JSON.stringify(c));
  } else if (cmd === "list") {
    const a = readAgents(), now = Date.now();
    for (const [id, e] of Object.entries(a.live)) if (now - e.at < LIVE_MS) console.log(`${id}  ${e.kind}  ${e.type}  seen ${Math.round((now - e.at) / 60e3)} min ago`);
    for (const p of a.pending) if (now - p.at < PENDING_MS) console.log(`(launching)  ${p.kind}  ${p.type}`);
  } else if (cmd === "forget" && arg) {
    console.log(forgetAgent(arg) ? `forgot ${arg}` : `${arg} is not counted`);
  } else if (cmd === "run" && arg) {
    const c = capacity();
    const release = acquireSlot(c.heavyChecks, Date.now() + 60 * 60e3);
    if (!release) { console.error("no check slot came free within an hour"); process.exit(1); }
    try { execSync(arg, { stdio: "inherit", env: checkEnv(c) }); }
    catch (e) { release(); process.exit(e.status ?? 1); }
    release();
  } else {
    console.error("usage: node capacity.mjs [list | forget <agent id> | run \"<command>\"]");
    process.exit(1);
  }
}
