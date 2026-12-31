#!/usr/bin/env node
// orchestrator guard. Claude Code hook for SessionStart, PreToolUse, PostToolUse, PostToolUseFailure,
// SubagentStop and Stop.
// Inert unless the repository has .orchestrator.json at its root.
// Exit 0 = allow. Exit 2 = block; stderr goes back to Claude. Exit 0 with permissionDecision "ask" on
// stdout = Claude Code asks the human to confirm.

import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ago, claim, ledgerPath, liveClaims, release } from "../skills/orchestrate/scripts/sessions.mjs";
import { acquireSlot, addPending, capacity, checkEnv, describe, forgetAgent, kindOf, liveCounts, touchAgent } from "../skills/orchestrate/scripts/capacity.mjs";

const WIN = process.platform === "win32";
// Windows and a default macOS volume (APFS) ignore case: Tests/a.test.js and tests/a.test.js are one file.
const FOLD = WIN || process.platform === "darwin";
const stripBom = (s) => s.replace(/^﻿/, "");
const input = JSON.parse(stripBom(readFileSync(0, "utf8")) || "{}");
const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();

function block(reason) {
  process.stderr.write(`orchestrator: ${reason}\n`);
  process.exit(2);
}

// A command the human must confirm. It is reported only after every other check on the line passed,
// so a blocked command never reaches the prompt.
let confirmReason = null;
const confirm = (reason) => { confirmReason ??= `orchestrator: ${reason}`; };
// A command the guard cannot read. It goes back to the agent to be written out, after every other check, and never to the human.
let rewriteReason = null;
const rewrite = (reason) => { rewriteReason ??= reason; };

function toplevel(dir) {
  let d = path.resolve(dir);
  while (!existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  try { return path.resolve(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: d, stdio: ["ignore", "pipe", "ignore"] }).toString().trim()); }
  catch { return null; }
}

// The checkout the session works in. A worktree has its own toplevel and its own branch.
const root = toplevel(cwd) ?? path.resolve(process.env.CLAUDE_PROJECT_DIR || cwd);
// The folder a shell command runs in so far: the session's, then wherever a cd on the line moved it.
// Real path: a session folder reached through a symlink must still match the repository's own paths.
const realCwd = (() => { try { return realpathSync(cwd); } catch { return cwd; } })();
// The shell's folder is logical: cd .. from a linked folder goes to the link's parent. Paths are resolved
// to real ones where they are compared (realish).
let here = cwd;
// Projects installed before the rename keep .orquestador.json and .orquestador/ until they migrate.
const STATE = existsSync(path.join(root, ".orchestrator.json")) || !existsSync(path.join(root, ".orquestador.json")) ? ".orchestrator" : ".orquestador";
const configPath = path.join(root, `${STATE}.json`);
if (!existsSync(configPath)) process.exit(0);

let config;
try { config = JSON.parse(stripBom(readFileSync(configPath, "utf8"))); }
catch (e) { block(`${STATE}.json is not valid JSON (${e.message}). Fix it before continuing.`); }

const git = config.git ?? {};
const protectedBranches = git.protectedBranches ?? ["main", "master"];
const broadAddBlocked = git.blockBroadAdd !== false;
// The role of this session: a Claude Code subagent carries it in agent_type. The main session has none.
const agentType = String(input.agent_type ?? "");
const inSubagent = Boolean(agentType);
const isRole = (r) => new RegExp(`(^|:)${r}$`).test(agentType);
// .orchestrator.json → roles.<name>.readOnly decides, then the plugin's own roles. A subagent is also
// held by its own tools list.
const configReadOnly = config.roles?.[agentType.replace(/^.*:/, "")]?.readOnly;
const readOnlyRole = typeof configReadOnly === "boolean" ? configReadOnly
  : ["reviewer", "researcher", "designer", "copywriter"].some(isRole);
// .orchestrator.json → roles.<name>: the paths and branches a role is held to (mayEditOnly, mayNotEdit, branches),
// and whether its stop runs the fast checks (verifyOnStop). The main session has none. (0.18.0.)
const roleName = agentType.replace(/^.*:/, "");
const roleEntry = inSubagent ? config.roles?.[roleName] : undefined;
const roleRules = roleEntry && ["mayEditOnly", "mayNotEdit", "branches"].some((k) => roleEntry[k]) ? roleEntry : null;
// The roles held to the verification commands, the failure breaker and the lock checks when they stop.
const gatedRole = isRole("builder") || roleEntry?.verifyOnStop === true;

// Paths are compared repo-relative, so a worktree copy of a locked file matches too.
const key = (p) => { const k = p.split(path.sep).join("/").replace(/^\.\//, ""); return FOLD ? k.toLowerCase() : k; };
const relTo = (base, p) => key(path.relative(base, path.resolve(base, p)));
const LOCK_REL = key(`${STATE}/locked-tests.txt`);
const lockFile = path.join(root, STATE, "locked-tests.txt");
const lockedPaths = existsSync(lockFile)
  ? stripBom(readFileSync(lockFile, "utf8")).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
  : [];
const locked = new Set(lockedPaths.map(key));
// The same entries through their real paths: a locked test under a symlinked folder (tests -> real/tests) is
// also guarded at real/tests/... Filled once realish exists, below.
const lockedReal = new Set();
// A directory that holds a locked file: deleting or moving it takes the file with it.
const holdsLocked = (rel) => rel === "" || [...locked].some((l) => l.startsWith(rel + "/"));
// The guard's failure count: no agent edits it, moves it or deletes the folder that holds it.
const BREAKER_REL = key(`${STATE}/work/breaker.json`);
// The record of where each run of a role with paths started, too.
const RUNS_REL = key(`${STATE}/work/runs.json`);
// And the record of what a workflow agent delivered (the stop checks, below).
const DELIVERED_REL = key(`${STATE}/work/delivered.json`);
const touchesBreaker = (rel, removes) => inSubagent && [BREAKER_REL, RUNS_REL, DELIVERED_REL].some((g) => rel === g || (removes && (rel === "" || g.startsWith(rel + "/"))));
const storiesRel = config.storiesDir ? key(path.join(config.storiesDir, "stories")) + "/" : null;
const mapRel = config.storiesDir ? key(path.join(config.storiesDir, "map.md")) : null;

// A role's paths: a folder (ends in /), a file, or *suffix (any path that ends so, e.g. *.test.ts).
const pathMatches = (rel, entry) => {
  const e = key(entry);
  return e.startsWith("*") ? rel.endsWith(e.slice(1)) : e.endsWith("/") ? rel.startsWith(e) || `${rel}/` === e : rel === e;
};
const onAllowedBranch = (branch) => !roleRules?.branches || Boolean(branch && roleRules.branches.some((b) => branch.startsWith(b)));
// A role's own report always stays writable. Paths outside the repository are not this rule's business.
const outsideRole = (rel) => {
  if (!roleRules || rel.startsWith("..") || rel.startsWith(key(`${STATE}/work/`))) return false;
  if (roleRules.mayEditOnly && !roleRules.mayEditOnly.some((e) => pathMatches(rel, e))) return true;
  return Boolean(roleRules.mayNotEdit?.some((e) => pathMatches(rel, e)));
};
// `base` is the checkout that holds the file: a worktree has its own branch, whatever folder the session started in.
function checkOwnership(rel, base = root) {
  if (!roleRules || rel.startsWith("..") || rel.startsWith(key(`${STATE}/work/`))) return;
  if (outsideRole(rel)) block(`${agentType} does not edit ${rel}. See .orchestrator.json → roles.${roleName}. Report what you need changed in your report.`);
  if (!onAllowedBranch(currentBranch(base))) block(`${agentType} works only on ${roleRules.branches.join(", ")}. Ask the orchestrator to place you on the right branch.`);
}
// What a shell writer changes: the last argument of a copy, nothing for a sed that only prints.
function writeTargets(tokens) {
  // An empty word is never a file: BSD `sed -i '' 's/a/b/' f` passes an empty backup suffix.
  const args = tokens.slice(1).filter((t) => t !== "" && !t.startsWith("-") && !/^(\/dev\/null|\$null|nul)$/i.test(t));
  if (/^sed$/i.test(tokens[0])) return tokens.some((t) => /^(-[A-Za-z]*i|--in-place)/.test(t)) ? args.slice(1) : [];
  // PowerShell cmdlets, fail closed: every word is a target, except the value after a parameter that abbreviates
  // -Value, -ItemType, -Encoding or -Type (two letters at least). -Path:x counts as the path x.
  if (/^(new-item|ni|set-content|sc|add-content|ac|out-file|clear-content|remove-item|ri|move-item|mi|copy-item|rename-item|ren|md)$/i.test(tokens[0])) {
    const notPath = (n) => n.length >= 2 && ["value", "itemtype", "encoding", "type"].some((p) => p.startsWith(n));
    const out = [];
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i], m = /^-([A-Za-z]+)(?::(.*))?$/.exec(t);
      if (!m) { if (t !== "") out.push(t); continue; }
      const name = m[1].toLowerCase();
      if (m[2] !== undefined) { if (!notPath(name) && m[2] !== "") out.push(m[2]); }
      else if (notPath(name)) i++;
    }
    return out.filter((t) => !/^(\/dev\/null|\$null|nul)$/i.test(t));
  }
  if (/^(cp|copy)$/i.test(tokens[0])) {
    const flag = tokens.findIndex((t) => /^-dest/i.test(t));
    return flag >= 0 ? tokens.slice(flag + 1, flag + 2) : args.slice(-1);
  }
  return args;
}
const checkShellWrites = (targets) => targets.forEach((t) => {
  const p = t.replace(/^[<>]+/, "");
  // A variable the guard could not resolve: checkPaths → unresolvedPath has judged it.
  if (!p || /^(\/dev\/null|\$null|nul)$/i.test(p) || /^&?\d*$/.test(p) || p.includes("$")) return;
  const abs = path.resolve(here, p);
  const base = toplevel(existsSync(path.dirname(abs)) ? path.dirname(abs) : here) ?? root;
  checkOwnership(relTo(realish(base), realish(abs)), base);
});

// True only when git answers that HEAD is detached: no repository or a git error is not a detached HEAD.
function detached(dir) {
  try { return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() === "HEAD"; }
  catch { return false; }
}

// A rebase or an am stopped on a conflict keeps HEAD detached until --continue or --abort.
function midRebase(dir) {
  try {
    const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return ["rebase-merge", "rebase-apply"].some((d) => existsSync(path.join(gitDir, d)));
  } catch { return false; }
}

// The main checkout: the folder whose .git is the repository's own. A linked worktree (git worktree add,
// Claude Code's, Orca's) has a .git file pointing there. Null outside a repository.
// git worktree list names the main worktree first; a bare repository (worktrees only) has none.
function mainCheckout(dir) {
  try {
    const first = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] }).toString().split(/\r?\n\r?\n/)[0];
    if (/^bare$/m.test(first)) return null;
    const p = /^worktree (.+)$/m.exec(first)?.[1];
    return p ? realpathIf(p) : null;
  } catch { return null; }
}
// Every main session is an orchestrator, wherever it was opened: the main checkout or any linked worktree.
// Only role agents (subagents) are restricted. Sessions share the ledger and claim the worktrees they work in
// (sessions.mjs). (0.16.0. From 0.13.0 a session opened in a linked worktree was a worker that could not load
// the procedure; the human opens a tab in any worktree and expects it to orchestrate.)
const restricted = () => inSubagent;
const session = String(input.session_id ?? "");
const SESSIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "orchestrate", "scripts", "sessions.mjs");
// A session works in a linked worktree only while no other live session holds it. Subagents carry their
// session's id, so a session's own agents share its claim. The main checkout is never claimed.
function claimHere(dir, what) {
  // Role agents work where their orchestrator sends them, an Orca builder terminal included (its own session):
  // they neither claim a worktree nor are held by a claim. Their orchestrator answers for the folder.
  if (inSubagent || !session || isMainCheckout(dir)) return;
  const top = toplevel(dir);
  if (!top || !mainCheckout(dir)) return;
  const other = claim(realpathIf(top), session, currentBranch(top));
  if (other) block(`${top} (on ${other.branch ?? "a detached HEAD"}) belongs to another session, active ${ago(other.at)}. ${what} there would mix two sessions' work in one folder: work in your own worktree. If the human says that session is finished, run \`node "${SESSIONS}" release "${top}"\`; they confirm it.`);
}
// Runs before realish is defined (SessionStart), so it resolves links on its own.
function realpathIf(p) { try { return realpathSync(p); } catch { return p; } }
function isMainCheckout(dir) { const t = toplevel(dir), m = mainCheckout(dir); return Boolean(t && m && realpathIf(t) === m); }
// A reset to a commit other than HEAD's moves the branch; git reset HEAD only unstages.
function resetMoves(dir, ref) {
  if (!isBranchOrCommit(dir, ref)) return false;
  try {
    const at = (r) => execFileSync("git", ["rev-parse", r + "^{commit}"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return at(ref) !== at("HEAD");
  } catch { return true; }
}
// Whether a checkout argument names a branch or a commit (a switch), not a file.
function isBranchOrCommit(dir, ref) {
  if (!ref) return false;
  try { execFileSync("git", ["rev-parse", "--verify", "--quiet", ref + "^{commit}"], { cwd: dir, stdio: "ignore" }); return true; } catch {}
  // git checkout <name> also creates a branch from a remote's <name>.
  try { return execFileSync("git", ["for-each-ref", "--format=%(refname)", `refs/remotes/*/${ref}`], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() !== ""; } catch { return false; }
}

function currentBranch(dir) {
  try { return execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); }
  catch { return null; }
}

// Where each run of a role with paths started: HEAD of its checkout the first time the guard sees its agent_id, and
// again after each clean stop (a resumed agent starts a new round there). Stop counts only the commits made after it.
const runsPath = path.join(root, STATE, "work", "runs.json");
const runKey = roleRules && input.agent_id ? `${input.agent_id}@${key(root)}` : null;
function readRuns() { try { return JSON.parse(stripBom(readFileSync(runsPath, "utf8"))); } catch { return {}; } }
function recordRunStart(force = false) {
  if (!runKey) return;
  const runs = readRuns();
  if (runs[runKey] && !force) return;
  let head;
  try { head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return; }
  runs[runKey] = head;
  try {
    mkdirSync(path.dirname(runsPath), { recursive: true });
    const tmp = `${runsPath}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(runs));
    renameSync(tmp, runsPath);
  } catch { /* without a record, Stop checks only the uncommitted files */ }
}
if (input.hook_event_name === "PreToolUse") recordRunStart();
const runStart = runKey ? readRuns()[runKey] ?? null : null;

// ---------- The agents alive on this machine (capacity.mjs): a subagent counts from its start to its clean stop,
// refreshed by its tool calls.
const CAPACITY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "orchestrate", "scripts", "capacity.mjs");
if (inSubagent && input.agent_id && input.hook_event_name !== "SubagentStop" && input.hook_event_name !== "Stop") {
  touchAgent(String(input.agent_id), kindOf(agentType, readOnlyRole), agentType);
  if (input.hook_event_name === "SubagentStart") process.exit(0);
}

// ---------- SessionStart: load the procedure

if (input.hook_event_name === "SessionStart") {
  // A session started as a role (claude --agent orchestrator:builder) already has its contract.
  if (inSubagent) process.exit(0);
  let debt = "";
  try {
    debt = execFileSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "orchestrate", "scripts", "tidy.mjs"), "--summary"],
      { cwd: root, stdio: ["ignore", "pipe", "ignore"], timeout: 8000 }).toString().trim();
  } catch {}
  // Every session orchestrates, wherever it was opened. They share one ledger outside every branch and claim
  // the worktrees they work in. (Three sessions once acted on one folder, and the
  // human wants every tab, in any worktree, to orchestrate.)
  const main = mainCheckout(cwd);
  const inLinked = Boolean(main && !isMainCheckout(cwd));
  let unset = "";
  if (inLinked) {
    // A worktree opened by hand (an Orca tab) skipped the project's setup: say so first.
    // (A designer in such a worktree reached for the main checkout's node_modules.)
    try {
      const mc = JSON.parse(stripBom(readFileSync(path.join(main, `${STATE}.json`), "utf8")));
      const gitDir = path.resolve(cwd, execFileSync("git", ["rev-parse", "--git-dir"], { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim());
      // Worktrees under .claude/worktrees/ come from the hook, which runs setup; one elsewhere was opened by hand.
      const script = path.join(main, STATE, "worktree.mjs");
      // Inside .claude/worktrees/: a relative path that neither climbs nor jumps to another drive.
      const fromHooks = path.relative(path.join(main, ".claude", "worktrees"), realpathIf(toplevel(cwd) ?? cwd));
      const byHook = !(fromHooks === ".." || fromHooks.startsWith(`..${path.sep}`) || path.isAbsolute(fromHooks));
      // Copied files already there mean someone set it up (0.13.0's script left no mark).
      const copiedThere = [].concat(mc.worktree?.copy ?? []).some((c) => typeof c === "string" && c.trim() && !/[*?[{]/.test(c) && existsSync(path.join(toplevel(cwd) ?? cwd, c)));
      if (([].concat(mc.worktree?.setup ?? [], mc.worktree?.copy ?? []).length || existsSync(path.join(main, ".worktreeinclude"))) && !byHook && !copiedThere && existsSync(script) && !existsSync(path.join(gitDir, "orchestrator-setup")))
        unset = ` This worktree has not been set up: before anything else, run \`node "${script}" setup "${toplevel(cwd) ?? cwd}"\` and wait for it to finish.`;
    } catch {}
  }
  const b = main ? currentBranch(main) : null;
  const off = b && !protectedBranches.includes(b)
    ? ` The main checkout is on ${b}, not ${protectedBranches[0]}: the human merges from that folder, so switch it back to ${protectedBranches[0]} once that branch's work is safe.` : "";
  const ledger = ledgerPath(cwd, main, STATE);
  // Before 0.16.0 the ledger was tracked in git, one copy per branch. Its content now lives in the shared ledger.
  const legacy = main && existsSync(path.join(main, STATE, "state.md")) ? ` The tracked ${STATE}/state.md is the ledger from before 0.16.0: its content is in the shared ledger now. Remove it from git (git rm) in your next block's branch, and never write to it again.` : "";
  const where = inLinked
    ? ` This session opened in the linked worktree ${toplevel(cwd) ?? cwd}, on ${currentBranch(cwd) ?? "a detached HEAD"}: work for this session's topic happens here, on this branch.`
    : main ? ` This session opened in the main checkout (${main}). It stays on ${protectedBranches[0]}: run each block in a worktree under ${path.join(main, ".claude", "worktrees")}.` : "";
  const others = Object.values(main ? liveClaims(main) : {}).filter((c) => c.session !== session);
  const busy = others.length ? ` Other sessions work now in: ${others.map((c) => `${c.folder} (${c.branch ?? "detached"}, active ${ago(c.at)})`).join("; ")}. Leave those folders and branches to them.` : "";
  // .orchestrator.json → procedure: the project's own skill, loaded on top of the plugin's, or instead of it with
  // procedureAlone: true. (A project's layer spent its text cancelling the procedure it sat on.)
  const own = typeof config.procedure === "string" && config.procedure.trim() ? path.join(root, config.procedure) : null;
  const alone = own && config.procedureAlone === true;
  const procedure = own && !alone
    ? ` Right after orchestrate, load the project's procedure at ${own} and follow it too: where its rules conflict with the plugin's, the project's rules win.` : "";
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart",
    additionalContext: (alone ? `This project has its own way of working: load ${own} before you change anything. It is the only procedure: do not load orchestrator:orchestrate.` : "This project uses orchestrator: load the orchestrator:orchestrate skill before you change anything.") + " Other sessions may work in this repository at the same time, each on its own topic."
      + procedure
      + (ledger ? ` The shared ledger is ${ledger}: read it, and keep your own section current.` : "")
      + where + busy + off + legacy + unset + (debt ? ` ${debt}` : "")
      + ` ${describe(capacity())} The guard holds you to these limits; run verify.all through \`node "${CAPACITY}" run "<command>"\`.` } }));
  process.exit(0);
}

// ---------- SessionEnd: the session's worktrees are free again

if (input.hook_event_name === "SessionEnd") {
  if (session && !inSubagent) release(cwd, { session });
  process.exit(0);
}

// ---------- PreToolUse: a role never takes the orchestrator's procedure

// The project's procedure (.orchestrator.json → procedure) is the orchestrator's too: its skill is named by its folder.
const procedureSkill = typeof config.procedure === "string" && config.procedure.trim() ? path.basename(path.dirname(path.resolve(root, config.procedure))) : null;
const takesProcedure = (s) => /(^|:)orchestrate$/.test(s) || (procedureSkill !== null && s.replace(/^.*:/, "").toLowerCase() === procedureSkill.toLowerCase());
if (input.hook_event_name === "PreToolUse" && input.tool_name === "Skill" && takesProcedure(String(input.tool_input?.skill ?? ""))) {
  if (inSubagent) block(`you are ${agentType}, and that skill is for the main session. Your own instructions and your task are enough.`);
}

// ---------- PreToolUse: agent launches stay within this machine's limits (capacity.mjs)
// Agent, and Task, its older name. A resumed agent (SendMessage) is no launch. (7 builders and 3 reviewers once ran at once.)

if (input.hook_event_name === "PreToolUse" && ["Agent", "Task"].includes(input.tool_name)) {
  if (inSubagent) block(`role agents never launch other agents. Say what you need in your result.`);
  const type = String(input.tool_input?.subagent_type ?? "");
  const m = /^([^:]+):(.+)$/.exec(type);
  const role = m ? m[2] : type;
  const main = mainCheckout(cwd);
  const bases = [...new Set([root, main, process.env.CLAUDE_PROJECT_DIR, cwd].filter(Boolean).map((b) => path.resolve(b)))];
  const projectAgent = !m && Boolean(type) && !/[\\/]/.test(type) && bases.some((b) => existsSync(path.join(b, ".claude", "agents", `${type}.md`)));
  const isRoleAgent = Boolean(type) && ((m ? m[1] === "orchestrator" : projectAgent) || Object.hasOwn(config.roles ?? {}, role));
  const roleReadOnly = typeof config.roles?.[role]?.readOnly === "boolean" ? config.roles[role].readOnly
    : isRoleAgent && ["reviewer", "researcher", "designer", "copywriter"].includes(role);
  const kind = kindOf(type || "general-purpose", roleReadOnly);
  const cap = capacity(), running = liveCounts()[kind], limit = kind === "writer" ? cap.writers : cap.readers;
  if (running >= limit) block(`${running} ${kind === "writer" ? "writing" : "reading"} agents already run on this machine, and its limit is ${limit}. ${describe(cap)} Wait for one to report, then launch. An agent that ended without a report (TaskStop, a crash) still counts for up to 30 minutes: \`node "${CAPACITY}" list\` shows them, and \`node "${CAPACITY}" forget <agent id>\` drops one.`);
  addPending(kind, type || "general-purpose");
  process.exit(0);
}

// A workflow starts its agents itself, past the check above: the plugin's own ones take their limits as arguments.
if (input.hook_event_name === "PreToolUse" && input.tool_name === "Workflow") {
  if (/(^|:)(build-stories|audit-block)$/.test(String(input.tool_input?.name ?? ""))) {
    let a = input.tool_input?.args;
    if (typeof a === "string") { try { a = JSON.parse(a); } catch { a = null; } }
    const cap = capacity();
    if (a?.lanes > cap.writers || a?.readers > cap.readers) block(`${describe(cap)} Launch again with lanes: ${cap.writers} and readers: ${cap.readers} at most.`);
  }
  process.exit(0);
}

// ---------- PreToolUse: file edits

// A read-only role writes only its report under .orchestrator/work/, and scratch files in the temp folder
// (its scratchpad, a log). Anything else, another worktree or the user's settings included, is not its to change.
// Symlinks are resolved first: on macOS /tmp is /private/tmp.
const realish = (abs) => { let d = abs, rest = ""; while (!existsSync(d) && path.dirname(d) !== d) { rest = path.join(path.basename(d), rest); d = path.dirname(d); } try { return path.join(realpathSync(d), rest); } catch { return abs; } };
for (const l of lockedPaths) { const r = relTo(realish(root), realish(path.join(root, l))); if (r !== key(l) && !r.startsWith("..")) lockedReal.add(r); }
const under = (abs, dir) => { const r = path.relative(dir, abs); return !(r === ".." || r.startsWith(`..${path.sep}`) || path.isAbsolute(r)); };
const TEMP_DIRS = [...new Set([os.tmpdir(), process.env.TMPDIR, process.env.TEMP, process.env.TMP, WIN ? null : "/tmp"].filter(Boolean).map((d) => realish(path.resolve(d))))];
const readOnlyBlocks = (abs) => {
  if (key(abs).includes(`/${STATE}/work/`)) return false;
  const real = realish(abs);
  return under(real, realish(root)) || !TEMP_DIRS.some((d) => under(real, d));
};

function checkFileWrite(rel, absolute) {
  if (locked.has(rel) || lockedReal.has(rel)) block(`${rel} is a locked acceptance test. Report the problem instead of changing the test; only the orchestrator unlocks it, on the product owner's request.`);
  if (rel === mapRel) block(`${rel} is generated. Change the stories and run stories.mjs instead.`);
  if (inSubagent && rel === LOCK_REL) block("subagents cannot change the locked-tests list.");
  if (touchesBreaker(rel, false)) block(`${rel} is the guard's own record. No agent changes it.`);
  if (isRole("builder") && storiesRel && rel.startsWith(storiesRel)) block("the builder does not edit story files. Report the criterion status; the orchestrator updates the markers.");
  if (readOnlyRole && readOnlyBlocks(absolute)) block(`${agentType} is read-only. It writes only its report under .orchestrator/work/, and scratch files in the temp folder.`);
}

if (input.hook_event_name === "PreToolUse" && ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(input.tool_name)) {
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!target) process.exit(0);
  // The path as written (with the session folder's link resolved) and its real path are both checked: a link to
  // the repository, or a symlinked folder inside it, must not hide a locked file.
  const written = path.resolve(cwd, target);
  const viaSession = written === cwd || written.startsWith(cwd + path.sep) ? realCwd + written.slice(cwd.length) : written;
  for (const abs of new Set([viaSession, realish(written)])) {
    const base = toplevel(path.dirname(abs)) ?? toplevel(path.dirname(realish(abs))) ?? root;
    checkFileWrite(relTo(realish(base), abs), abs);
    checkOwnership(relTo(realish(base), abs), realish(base));
  }
  // Reports and briefs under the work folder are notes, not the worktree's code: they claim nothing.
  if (!key(written).includes(`/${STATE}/work/`)) claimHere(path.dirname(realish(written)), "Editing a file");
  process.exit(0);
}

// ---------- PreToolUse: shell commands

// Split a command line into simple commands. Quoted text is kept apart: it is checked as a command
// of its own when it is itself a git or shell call, or the script a shell runs (bash -c "...").
// A shell or an interpreter anywhere on the line: then any quoted text could end up run.
const SHELLISH = /(^|[\s\\/;&|()"'])(bash|sh|zsh|dash|ksh|fish|csh|tcsh|busybox|pwsh|powershell|cmd|eval|iex|invoke-expression|source|xargs|ssh|python[0-9.]*|py|node|perl|ruby|deno|bun|php|osascript)(\.exe)?(?![\w.-])/i;
// Programs whose quoted arguments are text, never run: searches, and gh's pull requests, issues and releases.
// echo and printf are not on the list: their output is the text itself. A false block beats a bypass.
// (`rg "git push --force" docs` and a gh pull-request body were blocked as a force push.)
const TEXT_ONLY = /^(rg|grep|egrep|fgrep|ugrep|gh|select-string|sls|findstr)(\.exe)?$/i;
// What can run a search's text later on the same line: $_ (the last argument), a function that takes a
// search's name, a PATH or hash that points the name at a script, an alias.
const RERUNS = /\$_|\$\{_\}|\(\s*\)|(^|[\s;&|(])(function|hash|alias|enable)\s|(^|[\s;&|(])PATH\+?=/;
// Quoted text that is itself a git or shell call.
const RUNS_TEXT = /^\s*(\S*[\\/])?(git|bash|sh|zsh|dash|ksh|fish|pwsh|powershell)(\.exe)?(?![\w-])/i;
// What the main loop steps over to find a segment's program.
// Programs that run the rest of their line, with the options of each that take a separate value:
// `timeout -k 5 9 git push`, `sudo -u root git push`, `env -u X git push` are still git pushes.
const WRAPPERS = {
  rtk: "", command: "", nohup: "", xcrun: " sdk toolchain", arch: "de arch", setsid: "", unbuffer: "", chrt: "", taskset: "",
  exec: "a", time: "fo", env: "uSCP unset chdir split-string",
  sudo: "ugpChDrtTUR user group prompt close-from chdir chroot role type other-user host", doas: "uCa",
  timeout: "sk signal kill-after", gtimeout: "sk signal kill-after", nice: "n adjustment",
  ionice: "cnp class classdata pid", stdbuf: "ioe input output error", caffeinate: "tw",
};
const KEYWORD = /^(do|then|else|elif|if|while|until|\{|!|&)$/;
const ASSIGN = /^\$?(env:)?[A-Za-z_]\w*=/;
// The index of a command's program, past shell keywords, VAR=value prefixes and wrappers with their
// options and numbers. Calls onAssign for each prefix assignment it steps over.
// bare: the same tokens with quotes as placeholders, when raw has them restored.
function programIndex(raw, onAssign = () => {}, bare = raw) {
  let s = 0;
  while (s < raw.length) {
    const t = raw[s], name = t.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.exe$/, "");
    const w = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined;
    // command -v git only looks the name up.
    if (name === "command" && /^-[vV]$/.test(raw[s + 1] ?? "")) break;
    if (KEYWORD.test(t)) { s++; continue; }
    // X="a b" arrives as X= and a quote placeholder: the quoted value is the next token.
    if (ASSIGN.test(t)) { const q = /=$/.test(t) && /^__Q\d+__$/.test(bare[s + 1] ?? ""); onAssign(q ? t + raw[s + 1] : t); s += q ? 2 : 1; continue; }
    if (w === undefined) break;
    const [short = "", ...long] = w.split(" ");
    s++;
    while (s < raw.length - 1 && (/^-/.test(raw[s]) || /^\d[\w.,:-]*$/.test(raw[s]))) {
      const o = raw[s];
      // -u root and -uroot: a value-taking letter last takes the next word; with letters after it, they are its value.
      const letters = /^-[a-zA-Z]\w*$/.test(o) ? o.slice(1) : "";
      const at = [...letters].findIndex((c) => short.includes(c));
      const value = /^--?[\w-]+$/.test(o) && long.includes(o.replace(/^--?/, "")) ? true
        : /^--/.test(o) ? false : at >= 0 && at === letters.length - 1;
      s += value ? 2 : 1;
    }
  }
  return s;
}
let groupSeq = 0;
function commands(line, group = 0) {
  const quoted = [], double = new Set();
  // The shell leaves $ inside single quotes alone: \x01 marks it so the variable expansion leaves it too.
  const bare = line.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, d, s) => { if (d !== undefined) double.add(quoted.length); quoted.push(d ?? s.replace(/\$/g, "\x01")); return ` __Q${quoted.length - 1}__ `; });
  const scripts = new Set([...bare.matchAll(/(?:^|[\s\\/;&|(])(?:bash|sh|zsh|dash|ksh|fish|csh|tcsh|pwsh|powershell|cmd)(?:\.exe)?(?:\s+(?:[-+]\w*[oO]\s+\S+|--(?:rcfile|init-file)\s+\S+|[-+]{1,2}[\w-]+|\/(?!c\b)[a-z]:?\w*))*?\s+(?:-\w*c|-command|\/c)\s*__Q(\d+)__/gi)].map((m) => +m[1]));
  // env -S runs its string as env's own arguments: options, VAR=value, then the program.
  const envS = new Set([...bare.matchAll(/(?:^|[\s;&|(])env(?:\s+-\S+)*?\s+(?:-\w*S\s*|--split-string(?:=\s*|\s+))__Q(\d+)__/g)].map((m) => +m[1]));
  envS.forEach((i) => scripts.add(i));
  const shellish = SHELLISH.test(line) || RERUNS.test(line);
  // Quoted arguments that stay text: the line is one search or gh message, with no prefix, pipe, redirect
  // or other command, and is not itself a script another command runs.
  const text = new Set();
  const runs = (i) => scripts.has(i) || (!text.has(i) && RUNS_TEXT.test(quoted[i]));
  const out = [];
  // .sub: the segment runs in a subshell, $(...), a backtick, a pipeline or the background, so a cd there
  // does not move the commands after it.
  const parts = bare.split(/(&&|\|\||;|\||&|\n|\$\(|\x60|\(|\))/);
  let depth = 0, tick = false;
  for (let k = 0; k < parts.length; k += 2) {
    const before = parts[k - 1] ?? "", after = parts[k + 1] ?? "";
    if (before === "(" || before === "$(") depth++;
    if (before === "\x60") tick = !tick;
    const tokens = parts[k].trim().split(/\s+/).filter(Boolean);
    const p = programIndex(tokens);
    const program = tokens[p] ?? "";
    // A bare name only: ./rg or bin/grep could be any script.
    // The whole line is this one command, outside any script: nothing else can take its output.
    // A newline or an escaped quote can hide a command inside what looks like one quoted string.
    const textOnly = group === 0 && parts.length === 1 && !/\n|\\["']/.test(line) && !shellish && TEXT_ONLY.test(program) && p === 0
      && !tokens.some((t) => t.includes(">") && !/^2>>?(\/dev\/null|\$null|nul)$/i.test(t) && t !== "2>&1")
      && (!/^gh(\.exe)?$/i.test(program) || /^(pr|issue|release)$/.test(tokens[p + 1] ?? ""));
    // Double quotes still run their $(...) and backticks.
    if (textOnly) for (const t of tokens) for (const m of t.matchAll(/__Q(\d+)__/g)) if (!(double.has(+m[1]) && /\$\(|\x60/.test(quoted[+m[1]]))) text.add(+m[1]);
    // .bare keeps the quotes out: a > inside a quoted argument is text, not a redirection.
    const restore = (t) => t.replace(/__Q(\d+)__/g, (_, i) => quoted[i]);
    const sub = depth > 0 || tick || [before, after].some((d) => d === "|" || d === "&");
    if (tokens.length) out.push(Object.assign(tokens.map(restore), { bare: tokens, restore, sub, group }));
    // A script handed to a shell or to git is checked where it runs, as its own group.
    for (const m of parts[k].matchAll(/__Q(\d+)__/g)) if (runs(+m[1])) out.push(...commands((envS.has(+m[1]) ? "env " : "") + quoted[+m[1]].replace(/\x01/g, "$"), ++groupSeq).map((c) => Object.assign(c, { parent: c.parent ?? group })));
    if (after === ")" && depth > 0) depth--;
  }
  return out;
}

const INTERPRETERS = /^(\S*[\\/])?(python[0-9.]*|py|node|perl|ruby|deno|bun|php|osascript)(\.exe)?$/i;
// What starts another program from inside a script, in the languages above.
const SPAWNS = /\b(subprocess|os\.(system|popen|exec\w*|spawn\w*)|popen|child_process|shell_exec|passthru|proc_open|qx)\b|\b(exec(File)?(Sync)?|spawn(Sync)?|system)\s*\(|\bBun\.(spawn|\$)|\bDeno\.(Command|run)|do shell script|`\s*git\b|\$\(\s*git\b/i;
// git, or gh: a script that runs gh pr merge is a merge too.
const MENTIONS_GIT = /(^|[^\w-])(git|gh)(?![\w-])/i;
// The bodies of the heredocs fed to an interpreter in a command line: the text that program runs.
function interpreterHeredocs(line) {
  const bodies = [];
  for (const m of line.matchAll(/^([^\n]*?)(?<!<)<<(?!<)-?[ \t]*(['"]?)(\w+)\2[^\n]*\n([\s\S]*?)\n[ \t]*\3[ \t]*$/gm)) {
    if (m[1].split(/&&|\|\||;|\|/).some((seg) => INTERPRETERS.test(seg.trim().split(/\s+/)[0] ?? ""))) bodies.push(m[4]);
  }
  return bodies.join("\n");
}
// Heredocs that only write text: `cat > f <<E` or `tee f <<E`, with no pipe after it. Their body is data
// (HTML with >, a script saved to run later), so it is checked for git only, never as writes: a script written
// and run on one line still runs its git. (A measuring page written with cat was blocked
// over the > in its HTML.)
function splitDataHeredocs(line) {
  const bodies = [];
  const rest = line.replace(/^([^\n]*?)(?<!<)<<(?!<)-?[ \t]*(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n[ \t]*\3[ \t]*$/gm, (all, head, q, tag, after, body) => {
    // A << inside quotes or a comment is no heredoc: then the lines after it are commands.
    if (/['"#`]/.test(head)) return all;
    const seg = head.split(/&&|\|\||;|\||\(/).at(-1).trim();
    if (!/^(cat|tee)$/.test(seg.split(/\s+/)[0] ?? "") || /\|/.test(after)) return all;
    bodies.push(body);
    return `${head}<<${q}${tag}${q}${after}`;
  });
  return { rest, bodies: bodies.join("\n") };
}
const isGit = (t) => /(^|[\\/])git(\.exe)?$/i.test(t);
// The index of the subcommand in git's arguments, after its global options (-C dir, -c key=value).
function gitSubIndex(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[i]) ? 2 : 1;
  return i;
}
function gitSubcommand(c) {
  const args = c.slice(isGit(c[0]) ? 1 : 2);
  return String(args[gitSubIndex(args)] ?? "").toLowerCase();
}

// GitHub through gh. A merge or an approval is the product owner's: role agents never do either, and the
// orchestrator asks the product owner each time, whatever git.allowPush says. --admin skips branch
// protection and is blocked. Role agents only read GitHub: anything but a read verb, or a gh api call
// that is not a GET, is the orchestrator's.
const GH_VALUE_FLAGS = /^(-R|--repo|--hostname|-X|--method|-H|--header|-f|-F|--field|--raw-field|--input|-q|--jq|-t|--template|--cache|-p|--preview|-b|--body|-B|--base|-H|--head|-t|--title)$/;
// checkout, clone and download change the checkout or write files: not reads.
const GH_READS = /^(view|list|ls|status|checks|diff|watch|search|browse|issues|prs|repos|code|commits)$/;
const GH_AREAS = /^(agent-task|alias|api|attestation|auth|browse|cache|co|codespace|completion|config|copilot|extension|gist|gpg-key|help|issue|label|org|pr|preview|project|release|repo|ruleset|run|search|secret|ssh-key|status|variable|version|workflow)$/;
function checkGh(args) {
  // area and verb: the first two words that are not flags or flag values (gh pr -R o/r merge 5).
  const words = [];
  for (let i = 0; i < args.length && words.length < 2; i++) {
    if (/^-/.test(args[i])) { if (GH_VALUE_FLAGS.test(args[i])) i++; continue; }
    words.push(args[i].toLowerCase());
  }
  const [area = "", verb = ""] = words;
  const unknown = /\$/.test(area + verb);
  const api = area === "api";
  // gh api: the method from its own flag, else POST once it has fields.
  let method = "", fields = false, endpoint = "";
  if (api) {
    for (let i = 0; i < args.length; i++) {
      const t = args[i];
      const m = /^(?:-X|--method)(?:=|$)(.*)$/.exec(t) ?? /^-X(\w+)$/.exec(t);
      if (m) { method = (m[1] || args[++i] || "").toUpperCase(); continue; }
      if (/^(-f|-F|--field|--raw-field|--input)(=.*)?$/.test(t)) { fields = true; if (!/=/.test(t)) i++; continue; }
      if (/^-[fF]\S/.test(t)) { fields = true; continue; }
      if (/^-/.test(t)) { if (GH_VALUE_FLAGS.test(t)) i++; continue; }
      if (!endpoint && t.toLowerCase() !== "api") endpoint = t;
    }
  }
  const verbOf = method || (fields ? "POST" : "GET");
  const all = args.join(" ");
  const merges = (area === "pr" && verb === "merge")
    || (api && verbOf !== "GET" && (/pulls\/[^/\s]+\/merge\b|\/merges\b/i.test(endpoint) || /mergePullRequest|enablePullRequestAutoMerge|mergeBranch/i.test(all)));
  const movesRef = api && verbOf !== "GET" && (/git\/refs\/heads\//i.test(endpoint) || /updateRef|deleteRef|createRef|updateRefs/i.test(all));
  // A payload read from a file could hold a merge or an approval the guard cannot see.
  const filePayload = api && verbOf !== "GET" && args.some((t) => /^--input(=|$)/.test(t) || /^(-[fF]\S*|--field=?|--raw-field=?)?[\w.]*=@/.test(t) || /^@/.test(t) || /\$/.test(t))
    && /graphql|pulls|reviews|merge/i.test(endpoint);
  const approves = (area === "pr" && verb === "review" && args.some((t, i) => !GH_VALUE_FLAGS.test(args[i - 1] ?? "") && (/^-[a-zA-Z]*a[a-zA-Z]*$/.test(t) || /^--approve(=|$)/.test(t))))
    || (api && /\bevent["':=\s]*APPROVE\b/i.test(all));
  if (merges && args.some((t) => /^--admin(=|$)/.test(t))) block("gh pr merge --admin skips the branch protection. Merge through the normal checks.");
  if (inSubagent) {
    if (merges) block("role agents never merge. The product owner merges, or asks the orchestrator to.");
    if (approves) block("role agents never approve a pull request.");
    const reads = api ? verbOf === "GET" && !/graphql/i.test(endpoint) : /^(search|browse|status)$/.test(area) || GH_READS.test(verb) || (area === "auth" && verb === "status");
    if (unknown || !reads) block("role agents only read GitHub. Report what to post, and the orchestrator posts it.");
    return;
  }
  // What the guard cannot read, the agent rewrites. The human is asked only about an action, never about a command's spelling.
  if (unknown) rewrite("the gh command is in a shell variable the guard cannot read. Write the gh command out in full and run it again.");
  // An alias (gh pm = pr merge) or an extension hides what it runs.
  if (area === "alias" && /^(set|import)$/.test(verb)) confirm("a gh alias can hide a merge or an approval behind a new name. Confirm what it runs.");
  if (area && !api && !GH_AREAS.test(area)) confirm(`gh ${area} is not one of gh's own commands: an alias or an extension. Confirm it does not merge or approve.`);
  if (filePayload) confirm("this gh api call reads its payload from a file the guard cannot read. Confirm it does not merge or approve.");
  if (movesRef) confirm("moving or deleting a branch on GitHub is the product owner's call. Confirm they asked for it.");
  // gh pr checkout switches the folder it runs in, like git switch.
  if ((area === "pr" && /^(checkout|co)$/.test(verb)) || area === "co") {
    const b = currentBranch(here);
    if (b && protectedBranches.includes(b) && isMainCheckout(here)) block(`the main checkout stays on ${b}: the human merges from it. Check the pull request out in a worktree instead.`);
  }
  if (merges) confirm("a merge is the product owner's call. Confirm they asked for this one.");
  if (approves) confirm("approving a pull request is the product owner's call. Confirm they asked for this one.");
}

function checkGit(args) {
  const i = gitSubIndex(args);
  args.slice(0, i).forEach((a, k) => { if (a === "-c" && /^core\.hookspath=/i.test(args[k + 1] ?? "")) block("overriding core.hooksPath skips the project's hooks."); });
  const sub = (args[i] ?? "").toLowerCase();
  const rest = args.slice(i + 1);
  const has = (re) => rest.some((a) => re.test(a));
  // Only a global -C names the folder: `git commit -C <commit>` reuses a message.
  const globalC = args.slice(0, i).indexOf("-C");
  const dirArg = globalC >= 0 ? path.resolve(here, args[globalC + 1] ?? ".") : here;

  // Once core.hooksPath is set, it stays: unsetting it or pointing it elsewhere skips the project's hooks.
  // Reading it is fine, and so is setting it the first time (installing husky, for example).
  const hooksKey = rest.findIndex((a) => /^core\.hookspath$/i.test(a));
  // A whole-section change (remove, rename) or an editor session can drop it too.
  const touchesCore = has(/^(--)?(remove-section|rename-section)$/) && has(/^core$/i);
  const edits = has(/^(-e|--edit|edit)$/);
  if (sub === "config" && (hooksKey >= 0 || touchesCore || edits) && !has(/^(--get|--get-all|--list|-l|get|list)$/)) {
    // The project's own value: a global hooksPath must not stop a project setting its first one.
    let current = "";
    try { current = execFileSync("git", ["config", "--local", "--get", "core.hooksPath"], { cwd: dirArg, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); }
    catch { /* not set */ }
    const unsets = touchesCore || edits || has(/^--(unset|unset-all)$/) || rest.slice(0, Math.max(hooksKey, 0)).includes("unset");
    const value = hooksKey >= 0 ? rest[hooksKey + 1] : undefined;
    if (current && (unsets || (value !== undefined && value !== current))) block(`core.hooksPath stays at ${current}: the project's commit checks run from there.`);
  }


  // A detached HEAD takes a role's commits off the branch the orchestrator merges: the merge comes out empty.
  if (inSubagent && ["commit", "merge", "rebase", "cherry-pick", "pull", "am", "revert"].includes(sub) && detached(dirArg) && !midRebase(dirArg)) {
    block(`HEAD is detached in ${dirArg}: git ${sub} would put commits on no branch. Report BLOCKED; the orchestrator puts you back on your branch.`);
  }
  // roles.<name>.branches: every command that makes commits on the current branch. A rebase under way was started on
  // an allowed branch, and --abort or --quit undoes.
  if (["commit", "merge", "rebase", "cherry-pick", "pull", "am", "revert"].includes(sub) && !/^--(abort|quit|continue|skip)$/.test(rest[0] ?? "") && !midRebase(dirArg) && !onAllowedBranch(currentBranch(dirArg)))
    block(`${agentType} commits only on ${roleRules.branches.join(", ")}.`);
  if (sub === "push") {
    if (has(/^(--force|--force-with-lease|--force-if-includes)/) || has(/^-[a-z]*f/i) || has(/^\+/)) block("force push is blocked.");
    if (has(/^--no-verify$/)) block("--no-verify is blocked. Fix the failing hook instead.");
    if (inSubagent) block("role agents never push. Report DONE; the orchestrator pushes when the product owner asks.");
    if (git.allowPush === false) confirm("git.allowPush is false in this project, so every push needs the product owner's confirmation.");
  }
  if (sub === "commit") {
    if (has(/^--no-verify$/) || has(/^-[a-z]*n/i)) block("skipping commit hooks is blocked. Fix the failing hook instead.");
    if (broadAddBlocked && (has(/^--all$/) || has(/^-[a-z]*a/i))) block("`git commit -a` stages everything. Stage the story's files by name.");
    const b = currentBranch(dirArg);
    if (b && protectedBranches.includes(b)) block(`commits on ${b} are blocked. Create the story branch first.`);
    // A role must not commit a change to a locked file: the Stop check compares against HEAD.
    if (inSubagent) {
      const diffNames = (a) => { try { return execFileSync("git", ["diff", "--name-only", ...a], { cwd: dirArg, stdio: ["ignore", "pipe", "ignore"] }).toString().split(/\r?\n/).filter(Boolean).map(key); } catch { return []; } };
      // What the commit takes: the index, plus every tracked change with -a, plus the paths it names (git commit <path>).
      if ((roleRules?.mayEditOnly || roleRules?.mayNotEdit) && has(/^--pathspec-from-file(=|$)/)) block(`${agentType} cannot commit with --pathspec-from-file: the guard cannot read the file. Name the paths on the command line instead.`);
      const paths = [];
      for (let k = 0; k < rest.length; k++) {
        const a = rest[k];
        if (a === "--") { paths.push(...rest.slice(k + 1)); break; }
        if (/^(-m|-F|-C|-c|-t|--message|--file|--author|--date|--template|--reuse-message|--reedit-message|--fixup|--squash|--cleanup|--trailer|--pathspec-from-file)$/.test(a)) { k++; continue; }
        if (!a.startsWith("-")) paths.push(a);
      }
      const all = has(/^--all$/) || has(/^-[a-zA-Z]*a[a-zA-Z]*$/);
      const staged = [...new Set([...diffNames(["--cached"]), ...(all ? diffNames(["HEAD"]) : []), ...(paths.length ? diffNames(["HEAD", "--", ...paths]) : [])])];
      const hit = staged.find((f) => locked.has(f) || lockedReal.has(f) || f === LOCK_REL);
      if (hit) block(`${hit} is locked. Unstage it; only the orchestrator commits changes to locked files.`);
      const foreign = staged.find(outsideRole);
      if (foreign) block(`${agentType} does not commit ${foreign}. Unstage it, and report what you need changed.`);
    }
  }
  if (["merge", "rebase", "cherry-pick", "pull", "am", "revert"].includes(sub)) {
    const b = currentBranch(dirArg);
    if (b && protectedBranches.includes(b)) {
      // The orchestrator merges into a protected branch with the product owner's click on this prompt, never by
      // asking them to type the command. A fast-forward pull only brings the remote's commits, and --abort
      // undoes. Rebase, cherry-pick, am and revert write commits of their own there: blocked.
      // (Otherwise the human types every merge into main, even the smallest.) git.confirmMerge: false drops the
      // prompt where the human's yes in the chat is enough: they answered the same question twice.
      const undoes = has(/^--(abort|quit)$/);
      if (restricted() || !["merge", "pull"].includes(sub)) block(`git ${sub} on ${b} is blocked. Merging into ${b} is the orchestrator's, with the product owner's confirmation.`);
      // A plain git pull --ff-only brings the branch's own upstream; one that names a source can bring any branch.
      else if (!undoes && !(sub === "pull" && has(/^--ff-only$/) && rest.every((x) => /^-/.test(x))) && git.confirmMerge !== false) confirm(`merging into ${b} is the product owner's call. Confirm they accepted what this merge brings.`);
    }
  }
  // The human's checkout stays on the protected branch: the human merges from it, and a session that moves it
  // makes their next merge land elsewhere. Blocks run in a worktree. Roles never switch it; the orchestrator
  // is asked. (A session switched the main checkout to a feature branch and the human's
  // merge into main fast-forwarded that branch instead.)
  const loose0 = () => rest.find((a) => !/^-/.test(a)) ?? "";
  const dd = rest.indexOf("--");
  const before = dd >= 0 ? rest.slice(0, dd) : rest;
  const pathsAfter = dd >= 0 && rest.length > dd + 1;
  const swLoose = before.filter((a) => a === "-" || !/^-/.test(a));
  const switches = sub === "switch" ? !has(/^(-h|--help)$/)
    : sub === "checkout" && !pathsAfter && !has(/^(-p|--patch)$/) && (has(/^-[a-zA-Z]*[bB]|^--orphan(=|$)|^--detach$/)
      || (swLoose.length === 1 && (swLoose[0] === "-" || /^@\{-\d+\}$/.test(swLoose[0]) || isBranchOrCommit(dirArg, swLoose[0]))));
  // symbolic-ref HEAD <ref> and bisect move HEAD without a checkout.
  const movesHead = (sub === "symbolic-ref" && /^HEAD$/.test(loose0()) && rest.filter((a) => !/^-/.test(a)).length >= 2)
    || (sub === "bisect" && (/^(good|bad|old|new|skip|checkout|run)$/.test(loose0()) || (loose0() === "start" && rest.filter((a) => !/^-/.test(a)).length > 1)));
  const onProtected = () => { const b = currentBranch(dirArg); return b && protectedBranches.includes(b) ? b : null; };
  const target = sub === "switch" ? swLoose.find((a) => a !== "-") : swLoose[0];
  const noop = !has(/^-[a-zA-Z]*[bBcCd][a-zA-Z]*$|^--(orphan|detach|create|force-create)$/) && target && target === currentBranch(dirArg);
  // Nobody switches the main checkout off its protected branch: every session runs its work in a worktree.
  // (0.16.0: with several orchestrators at once, a confirmation was not enough.)
  if (((switches && !noop) || movesHead) && isMainCheckout(dirArg)) {
    const b = onProtected();
    if (b) block(`the main checkout stays on ${b}: the human merges from it, and other sessions rely on it. Work in your own worktree.`);
  }
  // Moving a protected branch without a merge command is a merge too: git fetch . x:main, git push origin x:main,
  // git branch -f / -M / -C onto main, git update-ref refs/heads/main, git reset <commit> while on main.
  const loose = rest.filter((a) => !/^-/.test(a));
  // A glob that can expand to a protected branch (refs/heads/*) counts as naming it.
  const protRef = (r) => { const n = String(r).replace(/^\+/, "").replace(/^refs\/heads\//, ""); return protectedBranches.includes(n) || (n.includes("*") && protectedBranches.some((p) => new RegExp(`^${n.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(p))); };
  const destOf = (spec) => spec.includes(":") ? spec.split(":").pop() : null;
  const srcOf = (spec) => spec.replace(/^\+/, "").split(":")[0];
  const branchForce = has(/^(-f|--force|-[a-zA-Z]*f[a-zA-Z]*)$/);
  const branchMove = has(/^(-M|-C)$/) || (has(/^(-m|-c|--move|--copy)$/) && branchForce);
  const branchRename = has(/^(-m|-M|--move)$/);
  const movesProtected = (sub === "fetch" && loose.some((a) => protRef(destOf(a) ?? "")))
    || (sub === "push" && loose.slice(1).some((a) => {
      const dest = destOf(a);
      // :main deletes it; --delete main and -d main too.
      if (dest !== null && srcOf(a) === "") return protRef(dest);
      if (has(/^(-d|--delete)$/)) return protRef(a);
      if (!protRef(dest ?? "")) return false;
      const bare = String(dest).replace(/^\+?refs\/heads\//, "");
      return srcOf(a) !== bare && !(srcOf(a) === "HEAD" && currentBranch(dirArg) === bare);
    }))
    || (sub === "branch" && branchForce && !branchMove && protRef(loose[0] ?? ""))
    || (sub === "branch" && branchMove && protRef(loose.at(-1) ?? ""))
    || (sub === "branch" && branchRename && (loose.length === 2 ? protRef(loose[0]) : loose.length === 1 && Boolean(onProtected())))
    // update-ref: any argument, past -m's message; --stdin reads refs the guard cannot see.
    || (sub === "branch" && has(/^(-d|-D|--delete)$/) && loose.some(protRef))
    // checkout -B main / switch -C main reset main wherever they run, a worktree included.
    || (((sub === "checkout" && has(/^-[a-zA-Z]*B/)) || (sub === "switch" && has(/^(-[a-zA-Z]*C|--force-create)$/))) && protRef(rest.find((a, i) => /^(-[a-zA-Z]*[BC]|--force-create)$/.test(rest[i - 1] ?? "")) ?? rest.find((a) => /^-[a-zA-Z]*B./.test(a))?.replace(/^-[a-zA-Z]*B/, "") ?? ""))
    || (sub === "update-ref" && (has(/^--stdin$/) || ((r) => protRef(r) || (/^(HEAD|@)$/.test(r) && !has(/^--no-deref$/) && Boolean(onProtected())))(rest.filter((a, i) => !/^-/.test(a) && rest[i - 1] !== "-m")[0] ?? "")))
    || (sub === "reset" && !has(/^--hard$/) && !pathsAfter && before.filter((a) => !/^-/.test(a)).length === 1 && resetMoves(dirArg, before.find((a) => !/^-/.test(a))) && Boolean(onProtected()));
  if (movesProtected) {
    if (restricted()) block("role agents never move a protected branch. The orchestrator merges, with the product owner's confirmation.");
    confirm("this moves a protected branch: it is a merge. Confirm the product owner accepted what it brings.");
  }
  // Deleting a branch on the remote asks whatever git.allowPush says, as the gh api route does.
  if (sub === "push" && (has(/^(--delete|-d|--mirror|--prune)$/) || has(/^:./))) confirm("deleting a branch on the remote is the product owner's call. Confirm they asked for it.");
  if (sub === "add" && broadAddBlocked && rest.some((a) => /^(-A|--all|-u|--update|\.|\.\/|:\/|\*)$/.test(a))) {
    block("broad `git add` is blocked. Stage the story's files by name.");
  }
  if (sub === "reset" && has(/^--hard$/)) block("git reset --hard is blocked. It discards work.");
  if (sub === "clean" && has(/^-[a-z]*f/i)) block("git clean -f is blocked. It deletes untracked files.");
  if ((sub === "checkout" || sub === "restore") && rest.some((a) => a === "." || a === ":/")) block(`git ${sub} . discards every uncommitted change. Name the files instead.`);
  // Restoring a locked file to HEAD is how a role undoes a change to it, so that stays allowed.
  const toHead = (sub === "restore" && !has(/^(-s|--source)/))
    || (sub === "checkout" && rest.includes("--") && rest.slice(0, rest.indexOf("--")).every((a) => /^HEAD$/i.test(a)));
  if (["rm", "mv"].includes(sub)) checkPaths(sub === "mv" ? rest.slice(0, -1) : rest, dirArg, true);
  if (["rm", "mv", "checkout", "restore"].includes(sub) && !toHead) checkPaths(rest, dirArg);
  // Last, so a more specific block names its own reason.
  // A command that changes a linked worktree's files or branch claims it for this session.
  if (["commit", "merge", "rebase", "cherry-pick", "pull", "am", "revert", "reset", "stash", "switch", "checkout", "restore", "add", "rm", "mv", "clean"].includes(sub)) claimHere(dirArg, `git ${sub}`);
}

const NULL_DEVICE = /^(\/dev\/null|\$null|nul)$/i;
const WRITERS = /^(rm|del|erase|rmdir|mv|move|cp|copy|tee|sed|truncate|remove-item|move-item|copy-item|set-content|add-content|out-file|clear-content|new-item)$/i;
const REMOVERS = /^(rm|del|erase|rmdir|rd|mv|move|remove-item|move-item|ri|mi)$/i;
// What a role held to its paths cannot run outside them: the writers above, and what creates or renames.
const ROLE_WRITERS = /^(rm|del|erase|rmdir|mv|move|cp|copy|tee|sed|truncate|touch|mkdir|md|sc|ac|ni|ri|mi|ren|rename-item|remove-item|move-item|copy-item|set-content|add-content|out-file|clear-content|new-item)$/i;
// What a read-only role may run in git. The subcommand comes after the global options.
function gitOnlyReads(args) {
  const i = gitSubIndex(args);
  const sub = (args[i] ?? "").toLowerCase();
  const rest = args.slice(i + 1);
  if (rest.some((a) => /^--output(=|$)/.test(a))) return false;
  const positional = rest.filter((a) => !a.startsWith("-"));
  if (/^(status|diff|log|show|blame|grep|ls-files|ls-tree|rev-parse|rev-list|merge-base|cat-file|for-each-ref|show-ref|check-ignore|describe|shortlog)$/.test(sub)) return true;
  // To stdout only: a reviewer unpacks the commit it judges in its temp folder.
  if (sub === "archive") return !rest.some((a) => /^(-o|--out|--remote|--exec)/.test(a));
  if (sub === "branch") {
    if (rest.some((a) => /^(-d|-D|-m|-M|-c|-C|-f|--delete|--move|--copy|--force|-u|--set-upstream-to)/.test(a))) return false;
    return !positional.length || rest.some((a) => /^(-l|--list|--contains|--no-contains|--merged|--no-merged|--points-at)/.test(a));
  }
  if (sub === "remote") return !positional.length || /^(show|get-url)$/.test(positional[0]);
  if (sub === "tag") return !positional.length || rest.some((a) => /^(-l|--list|--contains|--no-contains|--points-at|--merged|--no-merged)/.test(a));
  if (sub === "worktree") return positional[0] === "list";
  // git config writes whenever it gets a key and a value, even next to --list: only the forms that cannot write pass.
  // Fail closed: past pure flags and a file option's value, only a list with no key, or one get with exactly one key.
  if (sub === "config") {
    const words = [];
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k];
      if (/^(--show-origin|--show-scope|--name-only|-z|--null|--local|--global|--system|--worktree|--includes|--(file|blob)=.*)$/.test(a)) continue;
      if (/^(-f|--file|--blob)$/.test(a)) { k++; continue; }
      words.push(a);
    }
    const flags = words.filter((a) => a.startsWith("-")), pos = words.filter((a) => !a.startsWith("-"));
    if (flags.length === 1 && /^(--list|-l)$/.test(flags[0])) return pos.length === 0;
    if (flags.length === 1 && /^--(get|get-all|get-regexp)$/.test(flags[0])) return pos.length === 1;
    if (flags.length === 0 && pos[0] === "get") return pos.length === 2;
    return false;
  }
  return false;
}

// A program's bare name: /usr/bin/npm, npm.cmd and NPM.EXE are npm.
const progName = (t) => String(t ?? "").replace(/^.*[\\/]/, "").toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
// A sed without -i prints lines and changes no file: it reads, like cat.
const sedPrints = (t) => /^g?sed$/.test(progName(t[0])) && !t.some((x) => /^(-[A-Za-z]*i|--in-place)/.test(x));
// The words after the program that are not flags. Fail closed: a flag's value counts as a word.
const plainWords = (t) => t.slice(1).filter((x) => !x.startsWith("-")).map((x) => x.toLowerCase());
// A package manager or toolchain that changes the project's dependencies or installs a tool.
function changesDependencies(t) {
  const p = progName(t[0]), w = plainWords(t);
  if (/^(npm|pnpm|yarn|bun)$/.test(p)) return [t[1] ?? "", w[0] ?? ""].some((v) => /^(i|install|ci|add|remove|uninstall|rm|update|up|upgrade|link|publish)$/i.test(v));
  if (/^(pip|pip3|pip[0-9.]+)$/.test(p)) return /^(install|uninstall|download)$/.test(w[0] ?? "");
  if (/^(python[0-9.]*|py)$/.test(p)) { const k = t.indexOf("-m"); return k >= 0 && /^pip[0-9.]*$/i.test(t[k + 1] ?? "") && /^(install|uninstall)$/i.test(t.slice(k + 2).find((x) => !x.startsWith("-")) ?? ""); }
  if (p === "uv") return (w[0] === "pip" && /^(install|uninstall|sync)$/.test(w[1] ?? "")) || /^(add|remove|sync)$/.test(w[0] ?? "") || (w[0] === "tool" && w[1] === "install");
  if (p === "cargo") return /^(add|install|remove)$/.test(w[0] ?? "");
  if (/^(brew|winget|choco|scoop|gem)$/.test(p)) return /^(install|reinstall|upgrade|uninstall)$/.test(w[0] ?? "");
  if (p === "go") return /^(install|get)$/.test(w[0] ?? "");
  return false;
}
// A command that starts a dev server or a service. Runners (npx vite, pnpm exec next dev) count as what they run.
function startsService(t) {
  let p = progName(t[0]), rest = t.slice(1);
  const words = () => rest.filter((x) => !x.startsWith("-")).map((x) => x.toLowerCase());
  const runner = /^(npx|bunx|pnpx)$/.test(p) ? 0 : /^(npm|pnpm|yarn|bun)$/.test(p) && /^(exec|dlx|x)$/.test(words()[0] ?? "") ? 1 : -1;
  if (runner >= 0) {
    const k = rest.findIndex((x) => !x.startsWith("-") && x.toLowerCase() === words()[runner]);
    if (k < 0) return false;
    p = progName(rest[k]); rest = rest.slice(k + 1);
  }
  const w = words();
  if (/^(npm|pnpm|yarn|bun)$/.test(p)) {
    const r = w.findIndex((x) => /^(run|run-script)$/.test(x));
    return /^(dev|start|serve|preview)(:|$)/.test((r >= 0 ? w[r + 1] : w[0]) ?? "");
  }
  if (p === "vite") return !w.some((x) => /^(build|optimize)$/.test(x));
  if (p === "next") return /^(dev|start)$/.test(w[0] ?? "");
  if (p === "docker-compose" || p === "podman-compose") return w.some((x) => /^(up|run|start)$/.test(x));
  if (p === "docker" || p === "podman") {
    const i = w.findIndex((x) => /^(run|compose|container|start|exec|build|ps|logs|stop|pull|push|images|image|inspect|rm|kill|network|volume|system)$/.test(x));
    if (i < 0) return false;
    if (w[i] === "run" || w[i] === "start") return true;
    if (w[i] === "compose") return w.slice(i + 1).some((x) => /^(up|run|start)$/.test(x));
    if (w[i] === "container") return /^(run|start)$/.test(w[i + 1] ?? "");
  }
  return false;
}

// True after a cd the guard could not follow: relative paths are then in no known folder.
let lostDir = false;
function checkPaths(tokens, dir, removes = false) {
  const base = toplevel(dir) ?? root;
  for (const t of tokens) {
    let p = t.replace(/^[<>]+/, "").replace(/^(-\w+:)/, "");
    if (lostDir && p && !p.startsWith("-") && !p.includes("$") && !path.isAbsolute(p) && !NULL_DEVICE.test(p)) p = `$CWD/${p}`;
    if (!p || p.startsWith("-") || NULL_DEVICE.test(p)) continue;
    if (p.includes("$")) { unresolvedPath(p, dir, base, removes); continue; }
    // As written and as resolved: a symlinked folder inside the repository must not hide a guarded file.
    const rels = [...new Set([relTo(base, path.resolve(dir, p)), relTo(base, realish(path.resolve(dir, p)))])];
    for (const rel of rels) {
      // A removal also takes what lies under a matched folder.
      // A glob the guard reads for certain (*, ?, a plain [class], a flat {a,b}) is matched segment by segment;
      // any other ([[:alpha:]], []a], a brace with / or another brace) names everything under its fixed folder.
      const wild = isGlob(rel);
      const fixed = wild ? rel.slice(0, rel.search(/[*?[{\\]/)).replace(/[^/]*$/, "") : rel;
      const complex = wild && /\[:|\[!?\]|\{[^}]*[/{]|\\/.test(rel);
      const names = (g) => !wild ? g === rel : complex ? g.startsWith(fixed) : globNames(rel, g, removes);
      const hit = [...locked, ...lockedReal].find(names);
      if (hit) block(`${hit} is a locked acceptance test. It cannot be changed, moved or deleted.`);
      if (removes && !rel.startsWith("..") && !wild && (holdsLocked(rel) || [...lockedReal].some((l) => l.startsWith(rel + "/")))) block(`${rel || "."} holds locked acceptance tests. It cannot be moved or deleted.`);
      if (inSubagent && names(LOCK_REL)) block("subagents cannot change the locked-tests list.");
      if (touchesBreaker(rel, removes) || (wild && names(BREAKER_REL))) block(`${rel || "."} holds the guard's own record. No agent changes, moves or deletes it.`);
      const storiesHit = () => { const sr = storiesRel.replace(/\/$/, ""), n = sr.split("/").length, ps = rel.split("/"); return complex ? sr.startsWith(fixed) || fixed.startsWith(storiesRel) : ps.length >= n ? globNames(ps.slice(0, n).join("/"), sr, false) : globNames(rel, sr, true); };
      if (isRole("builder") && storiesRel && (rel.startsWith(storiesRel) || (wild && storiesHit()))) block("the builder does not edit story files. Report the criterion status; the orchestrator updates the markers.");
      if (mapRel && names(mapRel)) block(`${mapRel} is generated. Change the stories and run stories.mjs instead.`);
    }
  }
}

// A shell glob: *, ? or a [class] with its closing ], or a brace group with a comma or .. in it.
const isGlob = (p) => /[*?\\]|\[[^\]]*\]|\{[^{}]*(,|\.\.)/.test(p);
// One glob segment as a regex. A brace group counts as anything in its segment (a superset); an unmatched [
// is a literal. On any error the segment matches everything: a false block beats a bypass.
function segmentTest(seg) {
  try {
    let re = "";
    const s = seg.replace(/\{[^{}]*(,|\.\.)[^{}]*\}/g, "\x05");
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "\x05" || c === "*") re += "[^/]*";
      else if (c === "?") re += "[^/]";
      else if (c === "[" && s.indexOf("]", i + 2) > i) {
        const end = s.indexOf("]", i + 2);
        let body = s.slice(i + 1, end);
        const neg = /^[!^]/.test(body);
        if (neg) body = body.slice(1);
        re += `[${neg ? "^" : ""}${body.replace(/[\\\]^]/g, "\\$&")}]`;
        i = end;
      } else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    const rx = new RegExp(`^${re}$`, FOLD ? "i" : "");
    return (x) => rx.test(x);
  } catch { return () => true; }
}
function globNames(pattern, guardedPath, removes) {
  const ps = pattern.split("/").filter((x, i, a) => x || i < a.length - 1), gs = guardedPath.split("/");
  if (ps.length > gs.length || (ps.length < gs.length && !removes)) return false;
  return ps.every((seg, i) => segmentTest(seg)(gs[i]));
}

// Any .. on the command line, in a loop list too (for f in ../x), can carry a variable's path anywhere.
const LINE_CLIMBS = () => /(^|[\s\\/'"=])\.\.([\\/\s'";]|$)/.test(String(input.tool_input?.command ?? ""));
// A path with a variable the guard cannot resolve ($f in a loop, $(...)): any value could stand there.
// When the pattern can name a guarded file, the human confirms.
// Checked as written and as resolved: a folder that links elsewhere must not hide a guarded file either way.
function unresolvedPath(p, dir, base, removes) { unresolvedPathOnce(p, dir, base, removes, (x) => x); unresolvedPathOnce(p, dir, base, removes, realish); }
function unresolvedPathOnce(p, dir, base, removes, resolve) {
  const at = p.indexOf("$");
  const prefix = p.slice(0, at);
  const tail = p.slice(at);
  const climbs = /(^|[\\/])\.\.([\\/]|$)/.test(tail) || LINE_CLIMBS();
  // The fixed folder before the variable: `tests/a$X.js` sits in tests/, `$D/a` in no known folder.
  const fixedDir = /[\\/]/.test(prefix) ? prefix.replace(/[^\\/]*$/, "") : "";
  const relDir = fixedDir ? relTo(base, resolve(path.resolve(dir, fixedDir))) : null;
  if (!climbs && (relDir === ".." || relDir?.startsWith("../"))) return;
  const relPrefix = prefix ? relTo(base, resolve(path.resolve(dir, prefix))) + (/[\\/]$/.test(prefix) ? "/" : "") : null;
  if (isRole("builder") && storiesRel && relPrefix?.startsWith(storiesRel) && !climbs) block("the builder does not edit story files. Report the criterion status; the orchestrator updates the markers.");
  // A role held to its paths: a fixed folder outside them is outside them whatever the variable holds.
  if (relDir && !relDir.startsWith("..") && !climbs && outsideRole(`${relDir}/x`)) block(`${agentType} does not edit ${relDir}/. See .orchestrator.json → roles.${roleName}. Report what you need changed in your report.`);
  if (relDir !== null && !relDir.startsWith("..") && roleRules && !onAllowedBranch(currentBranch(base))) block(`${agentType} works only on ${roleRules.branches.join(", ")}. Ask the orchestrator to place you on the right branch.`);
  const guarded = [...locked, ...lockedReal, mapRel, ...(inSubagent ? [LOCK_REL, BREAKER_REL, RUNS_REL] : [])].filter(Boolean);
  let hit;
  if (climbs) hit = guarded.length || (isRole("builder") && storiesRel) || roleRules ? "any file" : null;
  else {
    const esc = (t) => t.replace(/[.*+?^{}()|[\]\\]/g, "\\$&");
    const rest = esc(key(tail).replace(/\$(\{[^}]*\}|\(.*?\)|[a-z_]\w*|\d|\S)?/gi, "\x02"))
      .replace(/^\x02\//, "(?:.*/)?").replace(/\x02/g, ".*");
    const lead = relPrefix === null ? "(?:.*/)?" : relPrefix.startsWith("..") ? "" : esc(relPrefix);
    const re = new RegExp(`^${lead}${rest}${removes ? "(/.*)?" : ""}$`, FOLD ? "i" : "");
    hit = guarded.find((g) => re.test(g)) ?? (isRole("builder") && storiesRel && (relPrefix === null || storiesRel.startsWith(relPrefix)) ? storiesRel : null);
    // A role with mayEditOnly and no fixed folder: the variable could hold any path outside its own.
    if (!hit && relDir === null && roleRules?.mayEditOnly) { rewrite(`\`${p}\` holds a shell variable the guard cannot resolve, and it could name a path outside ${agentType}'s own. Write the full path and run it again.`); }
  }
  if (hit) rewrite(`\`${p}\` holds a shell variable the guard cannot resolve, and it could name ${hit}, which no agent changes. Write the full path and run it again.`);
}

// ---------- The same failure in a row, inside one builder run
// .orchestrator/work/breaker.json is the guard's own file: for each run, how many times in a row each
// command failed with the same output. No agent edits it.
const breakerPath = path.join(root, STATE, "work", "breaker.json");
const maxSameFailure = config.verify?.maxSameFailure ?? 3;
const commandKey = (c) => String(c ?? "").replace(/\s+/g, " ").trim();
// A subagent run is its agent_id, never the session it runs in. A session started as a role
// (claude --agent) has no agent_id: the session is the run.
const runId = String(input.agent_id ?? (inSubagent ? input.session_id ?? "" : ""));
// Searches and comparisons exit 1 when they find nothing: that is an answer, not a failure. A command
// line exits with its last command, so that one decides. `rtk test <cmd>` wraps a real command.
const isProbe = (c) => {
  let t = commands(c).at(-1) ?? [];
  if (/^rtk$/i.test(t[0] ?? "") && /^(test|err|summary|proxy)$/i.test(t[1] ?? "")) t = t.slice(2);
  t = t.slice(programIndex(t));
  return /^(grep|egrep|fgrep|rg|findstr|select-string|sls|test|\[|\[\[|diff|cmp|fc)$/i.test(t[0] ?? "")
    || (isGit(t[0] ?? "") && /^(diff|grep|rev-parse|ls-files|show-ref|merge-base|cat-file|check-ignore|config)$/i.test(gitSubcommand(t)));
};
function readBreaker() { try { return JSON.parse(stripBom(readFileSync(breakerPath, "utf8"))); } catch { return {}; } }
// Only this run is kept: parallel builders work in their own worktrees, each with its own file.
function writeBreaker(mine) {
  mkdirSync(path.dirname(breakerPath), { recursive: true });
  const tmp = `${breakerPath}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ failures: { [runId]: mine } }, null, 2));
  renameSync(tmp, breakerPath);
}
const breakerOn = () => gatedRole && ["Bash", "PowerShell"].includes(input.tool_name) && maxSameFailure > 0 && runId;

// Durations, counts and line numbers change from one attempt to the next; the failure itself does not.
if (input.hook_event_name === "PostToolUseFailure") {
  if (!breakerOn() || input.is_interrupt) process.exit(0);
  const cmd = commandKey(input.tool_input?.command);
  if (isProbe(cmd)) process.exit(0);
  const signature = createHash("sha1").update(String(input.error ?? "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim()).digest("hex").slice(0, 12);
  const mine = readBreaker().failures?.[runId] ?? {};
  mine[cmd] = { signature, times: mine[cmd]?.signature === signature ? mine[cmd].times + 1 : 1 };
  writeBreaker(mine);
  process.exit(0);
}

// A success breaks the row.
if (input.hook_event_name === "PostToolUse") {
  if (!breakerOn()) process.exit(0);
  const cmd = commandKey(input.tool_input?.command);
  const mine = readBreaker().failures?.[runId];
  if (mine?.[cmd]) { delete mine[cmd]; writeBreaker(mine); }
  process.exit(0);
}

if (input.hook_event_name === "PreToolUse" && ["Bash", "PowerShell"].includes(input.tool_name)) {
  if (gatedRole && maxSameFailure > 0 && runId) {
    const cmd = commandKey(input.tool_input?.command);
    const failed = readBreaker().failures?.[runId]?.[cmd];
    if (failed?.times >= maxSameFailure) block(`\`${cmd.slice(0, 200)}\` failed ${failed.times} times in a row with the same output. Do not run it again: stop and report BLOCKED with that output and what you tried.`);
  }
  if (inSubagent && /-ComObject\s+["']?\w+\.Application\b/i.test(String(input.tool_input?.command ?? ""))) block("role agents never open the person's desktop programs: one stays running unseen. Say what a person must check there.");
  // Releasing a worktree hands another session's folder to this one: the human's call.
  if (/sessions\.mjs["']?\s+release\b/.test(String(input.tool_input?.command ?? ""))) {
    if (inSubagent) block("role agents never release a session's worktree. Report it to the orchestrator.");
    confirm("this releases a worktree another session may still work in. Confirm the human says that session is finished.");
  }
  const data = splitDataHeredocs(String(input.tool_input?.command ?? ""));
  // The body of a text heredoc is checked for its git lines only: the Write tool writes the same file unread.
  const cmds = [...commands(data.rest.replace(/\d*>&\d/g, " ")),
    ...commands(data.bodies).filter((c) => isGit(c[0]) || isGit(c[1] ?? "")).map((c) => Object.assign(c, { data: true }))];
  // Shell variables: `S=/tmp/x; ... > $S/log` writes to /tmp/x/log, not to a repo file named $S/log.
  // A command sees the assignments made before it on this line (`S=...` alone, or `export S=...`), then
  // the environment; ~ is the home folder and $PWD the folder the command runs in. What stays unresolved
  // goes to unresolvedPath. A name whose value is null is unresolved: it came from $(...), a backtick, or
  // an assignment the guard cannot place (a subshell, a pipeline), so neither the line nor the environment decides.
  const vars = {};
  const shellState = (name) => name === "PWD" ? (lostDir ? undefined : here) : name === "OLDPWD" ? undefined : process.env[name];
  const lookup = (name) => name in vars ? vars[name] ?? undefined : shellState(name);
  // ~ is HOME: the line's own when it sets one (unresolved if the guard cannot tell its value).
  const expand = (t) => t.replace(/^~(?=[\\/]|$)/, () => "HOME" in vars ? vars.HOME ?? "$HOME" : os.homedir())
    .replace(/\$(?:env:)?(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (m, a, b) => lookup(a ?? b) ?? m)
    .replace(/\x01/g, "$")
    // Git Bash mounts the temp folder at /tmp.
    .replace(/^\/tmp(?=\/|$)/, (m) => WIN && input.tool_name === "Bash" ? os.tmpdir() : m);
  const ASSIGN = /^(?:\$env:)?([A-Za-z_]\w*)=(.*)$/s;
  const line = String(input.tool_input?.command ?? "");
  // A name assigned inside $(...), a backtick, a subshell or a pipeline segment: the shell drops that value
  // when the segment ends, so the guard cannot tell which value a later command sees.
  const scoped = new Set();
  for (const m of line.matchAll(/(?:\$\(|`|\(|(?<!\|)\|(?!\|))\s*(?:export\s+|local\s+)?([A-Za-z_]\w*)=/g)) scoped.add(m[1]);
  for (const m of line.matchAll(/(?:^|[;&\n]|&&)\s*(?:export\s+)?([A-Za-z_]\w*)=[^;&|\n]*(?<!\|)\|(?!\|)/g)) scoped.add(m[1]);
  // Names the shell sets in ways the guard does not follow: loop variables, read, +=, printf -v.
  for (const m of line.matchAll(/\b(?:for|select)\s+([A-Za-z_]\w*)\s+in\b|([A-Za-z_]\w*)\+=|\bprintf\s+-v\s+([A-Za-z_]\w*)/g)) scoped.add(m[1] ?? m[2] ?? m[3]);
  for (const m of line.matchAll(/\bread\b((?:\s+-\w+(?:\s+\S+)?)*)((?:\s+[A-Za-z_]\w*)+)/g)) for (const n of m[2].trim().split(/\s+/)) scoped.add(n);
  for (const n of scoped) vars[n] = null;
  // Assignments are read from the bare tokens: `D="x"` arrives as `D=` and a quote placeholder, and
  // `F=$(cmd)` as a lone `F=`, because commands() splits at $( and backticks.
  const learn = (raw) => {
    let bare = [...(raw.bare ?? raw)];
    while (/^(do|then|else|elif|if|while|until|\{|!)$/.test(bare[0] ?? "")) bare = bare.slice(1);
    const joined = [];
    for (let i = 0; i < bare.length; i++) {
      if (/=$/.test(bare[i]) && /^__Q\d+__$/.test(bare[i + 1] ?? "")) { joined.push(bare[i] + bare[i + 1]); i++; } else joined.push(bare[i]);
    }
    const list = /^(export|declare|typeset|local|readonly)$/.test(joined[0] ?? "") ? joined.slice(1) : joined.length && joined.every((t) => ASSIGN.test(t)) ? joined : [];
    list.forEach((t, i) => {
      const m = ASSIGN.exec(t);
      if (!m) return;
      const value = raw.restore ? raw.restore(m[2]) : m[2];
      // Never trust an empty value (what is left of F=$(...)), a $(...) or backtick, a value with a quote
      // inside it (D=a/"b"), or one split from its next piece (export D="a"/b arrives as two tokens).
      const split = (/__Q\d+__/.test(m[2]) && !/^__Q\d+__$/.test(m[2])) || (i + 1 < list.length && !ASSIGN.test(list[i + 1]));
      vars[m[1]] = scoped.has(m[1]) || value === "" || /\$\(|`/.test(value) || split ? null : expand(value);
    });
  };
  // The branch check reads HEAD before the command runs, so a switch and a commit must not share a command.
  // Compare subcommands only: a commit message that mentions «switch» is not a branch change.
  const gitSubs = cmds.filter((c) => isGit(c[0]) || isGit(c[1] ?? "")).map(gitSubcommand);
  if (gitSubs.some((c) => c === "switch" || c === "checkout") && gitSubs.includes("commit")) {
    block("run the branch switch and the commit as separate commands.");
  }
  // The folder of each group: the line itself (0), and each script handed to a shell, which starts where its
  // parent group was and keeps its own cd to itself.
  const dirs = new Map([[0, { here: cwd, lost: false }]]);
  for (const raw of cmds) {
    const g = raw.group ?? 0;
    if (!dirs.has(g)) dirs.set(g, { ...(dirs.get(raw.parent ?? 0) ?? dirs.get(0)) });
    const dirState = dirs.get(g);
    ({ here, lost: lostDir } = dirState);
    if (!raw.data) learn(raw);
    // Strip wrappers, shell keywords and VAR=value prefixes: `HUSKY=0 git commit` is still a git commit,
    // and so is the body of a loop (`do rm $f`).
    // HUSKY=0 exported for the commands after it (export, declare, typeset, set). Read from the command's
    // own words, so a commit message or a heredoc that mentions it is text. (PowerShell's $env:HUSKY=0 and a
    // bare HUSKY=0 are assignments, caught below.)
    const words = raw.bare ?? raw;
    const k = words.findIndex((w) => !KEYWORD.test(w) && !/^(builtin|command)$/i.test(w));
    const exported = (i) => raw[i].slice(6) || (/^__Q\d+__$/.test(words[i + 1] ?? "") ? raw[i + 1] : "");
    // Any export-like word, so eval export HUSKY=0 and echo export HUSKY=0 | source count too.
    const ex = words.findIndex((w) => /^(export|declare|typeset|local|set|setenv)$/i.test(w));
    if (ex >= 0 && words.some((w, i) => i > ex && ((/^HUSKY=/i.test(w) && /^0$/.test(exported(i))) || /^HUSKY=0$/i.test(raw[i] ?? "")))) block("HUSKY=0 skips the commit hooks. Fix the failing hook instead.");
    // PowerShell: $env:HUSKY = "0", with spaces.
    if (/^\$env:HUSKY=?$/i.test(words[k] ?? "") && /^0$/.test((words[k + 1] === "=" ? raw[k + 2] : raw[k + 1]) ?? "")) block("HUSKY=0 skips the commit hooks. Fix the failing hook instead.");
    const s = programIndex(raw, (t) => { if (/^\$?(env:)?HUSKY=["']?0/i.test(t)) block("HUSKY=0 skips the commit hooks. Fix the failing hook instead."); }, raw.bare);
    let tokens = raw.slice(s);
    if (!tokens.length) continue;
    // xargs, find -exec, parallel and watch run the command after them: check that command.
    if (/^(xargs|find|parallel|watch|gxargs)(\.exe)?$/i.test(tokens[0].replace(/^.*[\\/]/, ""))) {
      const j = tokens.findIndex((t, i) => i > 0 && (isGit(t) || /(^|[\\/])gh(\.exe)?$/i.test(t)));
      if (j > 0) tokens = tokens.slice(j).filter((t) => !/^(\{\}|;|\;|\+)$/.test(t));
    }
    // The arguments with their variables filled in; the program name stays as written.
    const args = tokens.slice(1).map(expand);
    // A script run inline (node -e, python -c, a heredoc) can call git in shapes the checks here cannot read:
    // execFileSync('git', [...]), a cd before it, a quote the parser pairs wrongly. When it both mentions git
    // and starts a program, send it back. A script that only edits text mentioning git (the common case) passes.
    if (INTERPRETERS.test(tokens[0])) {
      const script = tokens.some((t) => t.includes("<<")) ? interpreterHeredocs(line) : tokens.slice(1).join(" ").replace(/\x01/g, "$");
      if (MENTIONS_GIT.test(script) && SPAWNS.test(script)) { if (inSubagent && /(^|[^\w-])gh(?![\w-])/.test(script)) block(`a role agent cannot run gh from a ${tokens[0]} script: role agents only read GitHub, through gh itself.`); rewrite(`this ${tokens[0]} script mentions git or gh, and calls inside a script are not checked. Run git and gh as commands of their own, outside the script.`); }
    }
    // Windows PowerShell 5 expands $1 and eats quotes inside an inline script (it deleted a story's
    // criteria), and its -Encoding utf8 writes a BOM (it broke lint and can break a story's frontmatter).
    if (input.tool_name === "PowerShell") {
      if (INTERPRETERS.test(tokens[0]) && /^(-e|--eval|-p|--print|-c)$/i.test(tokens[1] ?? "")) block(`PowerShell rewrites $ and quotes inside an inline ${tokens[0]} script. Write the script to a file in your scratchpad and run that file, or edit with Edit/Write.`);
      const enc = tokens.findIndex((t) => /^-encoding(:|$)/i.test(t));
      const encValue = enc < 0 ? "" : tokens[enc].includes(":") ? tokens[enc].split(":")[1] : tokens[enc + 1] ?? "";
      if (/^(set-content|add-content|out-file|sc|ac)$/i.test(tokens[0]) && /^utf-?8(bom)?$/i.test(encValue)) block(`${tokens[0]} -Encoding utf8 writes a byte-order mark in Windows PowerShell. Write the file with Edit/Write instead.`);
    }
    // Later relative paths on the line resolve from the folder a cd moved to.
    // A cd in a subshell, a pipeline or the background, cd -, popd and a folder the guard cannot resolve:
    // the folder after it is unknown.
    if (/^(cd|chdir|pushd|popd|set-location|sl|push-location|pop-location)$/i.test(tokens[0])) {
      const to = args.find((t) => !t.startsWith("-") || t === "-");
      const native = WIN && to ? to.replace(/^\/([a-z])(\/|$)/i, "$1:/") : to;
      if (raw.sub || /^(popd|pop-location)$/i.test(tokens[0]) || native === "-" || (native && /[$~%]/.test(native))) dirState.lost = true;
      else dirState.here = native ? path.resolve(here, native) : os.homedir();
      continue;
    }
    if (isGit(tokens[0])) {
      if (readOnlyRole && !gitOnlyReads(tokens.slice(1))) block(`${agentType} is read-only. It may only run git commands that read.`);
      checkGit(args);
      continue;
    }
    if (/(^|[\\/])gh(\.exe)?$/i.test(tokens[0])) checkGh(args);
    // Redirections write too: split "x>file" and "> file" into their own tokens.
    const split = (raw.bare?.slice(s) ?? tokens).flatMap((t) => t.split(/(>>?)/)).filter(Boolean);
    const redirTargets = split.filter((t, i) => i > 0 && /^>>?$/.test(split[i - 1])).map((t) => expand(raw.restore?.(t) ?? t));
    if (WRITERS.test(tokens[0]) && !sedPrints(tokens)) checkPaths(args, here);
    if (REMOVERS.test(tokens[0])) checkPaths(/^(mv|move|move-item|mi)$/i.test(tokens[0]) ? args.slice(0, -1) : args, here, true);
    if (redirTargets.length) checkPaths(redirTargets, here);
    if (roleRules) {
      // After a cd the guard could not follow, a relative path is in no known folder: unresolvedPath judges it.
      const placed = (t) => lostDir && t && !t.includes("$") && !path.isAbsolute(t) && !/^(\/dev\/null|\$null|nul)$/i.test(t) && !/^&?\d*$/.test(t) ? `$CWD/${t}` : t;
      const targets = [...(ROLE_WRITERS.test(tokens[0]) ? writeTargets([tokens[0], ...args]) : []), ...redirTargets].map(placed);
      if (ROLE_WRITERS.test(tokens[0]) && !WRITERS.test(tokens[0])) checkPaths(targets, here);
      checkShellWrites(targets);
    }
    if (readOnlyRole) {
      if (changesDependencies(tokens)) block(`${agentType} is read-only. It does not change dependencies or install tools. Report what you need installed.`);
      // A role set in .orchestrator.json → roles is held to the wider list (touch, mkdir, New-Item).
      const writes = roleEntry ? ROLE_WRITERS : WRITERS;
      const targets = [...(writes.test(tokens[0]) && !sedPrints(tokens) ? args.filter((t) => !t.startsWith("-")) : []), ...redirTargets]
        .filter((t) => !/^&?\d*$/.test(t) && !NULL_DEVICE.test(t));
      // A variable left unresolved could hold ../ and climb out of the temp folder; after a lost cd, so could a relative path.
      // A loop exemption was tried in 0.13.1 and dropped: each review found another way to set the variable
      // (select, a nameref, printf -v, mapfile). A read-only role writes each file's full path.
      const outside = targets.find((t) => t.includes("$") || (lostDir && !path.isAbsolute(t)) || readOnlyBlocks(path.resolve(here, t)));
      if (outside) block(`${agentType} is read-only. It writes only its report under .orchestrator/work/, and scratch files in the temp folder (not ${outside}${outside.includes("$") ? ": write the full path, not a variable the guard cannot resolve" : ""}).`);
    }
    // Every role: Edit or Write, never sed -i; no server or service of its own.
    if (inSubagent) {
      const at = tokens.findIndex((t, i) => /^g?sed$/.test(progName(t)) && (i === 0 || /^(xargs|gxargs|find|parallel)$/.test(progName(tokens[0]))));
      if (at >= 0 && tokens.slice(at + 1).some((t) => /^-[A-Za-z]*i/.test(t) || /^--in-place(=|$)/.test(t))) block("role agents edit files with Edit or Write, never with sed -i: GNU and BSD sed read -i differently.");
      if (startsService(tokens)) block(`role agents never start a server or service (\`${tokens.join(" ").slice(0, 80)}\`). Use the running server your prompt names; if it names none, report BLOCKED and say which one you need.`);
    }
  }
  if (rewriteReason) block(rewriteReason);
  if (confirmReason) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse",
    permissionDecision: "ask", permissionDecisionReason: confirmReason } }));
  process.exit(0);
}

// ---------- Stop and SubagentStop: the builder, and each role with verifyOnStop, does not stop on red
// SubagentStop fires for a Claude Code subagent. In the orchestrator's own session there is no role,
// so Stop exits at once.
// A workflow agent hands in its result through StructuredOutput, and Claude Code then lets it end even when a stop hook
// blocks. So the same checks run on that call. The agent gets out of a red check only by delivering a status other than DONE.

const delivering = input.hook_event_name === "PreToolUse" && input.tool_name === "StructuredOutput";
if (input.hook_event_name === "SubagentStop" || input.hook_event_name === "Stop" || (delivering && inSubagent)) {
  const status = delivering ? input.tool_input?.status : undefined;
  // The agent already heard the check once, or says itself that the work is not done.
  const released = delivering ? typeof status === "string" && status !== "DONE" : Boolean(input.stop_hook_active);
  const deliveredPath = path.join(root, STATE, "work", "delivered.json");
  // A stop that lets the agent go frees its place on the machine. A blocked stop keeps it at work.
  if (!delivering && inSubagent && input.agent_id) process.on("exit", (code) => { if (code === 0) forgetAgent(String(input.agent_id)); });
  // A clean stop ends the round: a resumed agent's next round starts from the HEAD it left.
  const finish = () => {
    if (delivering) { try { mkdirSync(path.dirname(deliveredPath), { recursive: true }); writeFileSync(deliveredPath, JSON.stringify({ [runId]: true })); } catch { /* the stop repeats the checks */ } }
    else recordRunStart(true);
    process.exit(0);
  };
  // A detached HEAD holds commits no branch carries: the merge of the branch would bring none of them.
  if (inSubagent && !readOnlyRole && !released && detached(root)) block("HEAD is detached: your commits are on no branch. Do not move HEAD yourself. Report BLOCKED with the output of `git log --oneline -3`.");
  if (!gatedRole && !roleRules) process.exit(0);
  // Its delivery passed these checks a moment ago.
  if (!delivering && runId) { try { if (JSON.parse(readFileSync(deliveredPath, "utf8"))[runId]) { unlinkSync(deliveredPath); finish(); } } catch { /* nothing delivered */ } }
  const spec = (list) => list.map((p) => (FOLD ? `:(icase)${p}` : p));
  const lockSet = spec([...lockedPaths, ...lockedReal, `${STATE}/locked-tests.txt`]);
  const run = (a) => { try { return execFileSync("git", a, { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return ""; } };
  const names = (a) => run(a).split(/\r?\n/).filter(Boolean);
  // A role held to its paths: by content, whatever tool wrote the file. Uncommitted files, and the commits this run
  // made since it started (a commit by path or through a script passes the commit check). Only the run's own commits
  // count, never the orchestrator's between rounds.
  if (roleRules && !released) {
    // Untrimmed: a porcelain line opens with a space when only the worktree changed.
    let status = "";
    try { status = execFileSync("git", ["-c", "core.quotepath=off", "status", "--porcelain", "--untracked-files=all"], { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString(); } catch { /* not a repository */ }
    const dirty = status.split(/\r?\n/).filter(Boolean).map((l) => key(l.slice(3).split(" -> ").pop().replace(/^"|"$/g, "")));
    // The ledger from before 0.16.0 may still sit in the checkout: its changes are the orchestrator's.
    const ledger = key(`${STATE}/state.md`);
    const committed = runStart ? names(["-c", "core.quotepath=off", "log", "--no-merges", "--format=", "--name-only", `${runStart}..HEAD`]).map(key) : [];
    const foreign = [...new Set([...dirty, ...committed])].filter((f) => f !== ledger).filter(outsideRole);
    if (foreign.length) block(`these files are outside ${agentType}'s paths: ${foreign.join(", ")}. Restore them with \`git restore <file>\`, or delete them if they are new. If you already committed them, report BLOCKED and name them with their commits. Report what you needed them for.`);
  }
  if (!gatedRole) finish();
  // Content, not command shape: whatever tool changed a locked file, the story files or the lock
  // list, the difference from HEAD shows it. This check ignores a release: the builder
  // restores the files (git restore <file>) or stops for good only by reporting BLOCKED.
  const changed = names(["diff", "--name-only", "HEAD", "--", ...lockSet, ...spec(storiesRel ? [storiesRel, mapRel] : [])]);
  if (changed.length) block(`these locked or orchestrator-owned files differ from HEAD: ${changed.join(", ")}. Restore them with \`git restore <file>\`, then report what you needed to change them for.`);
  // A commit made through an interpreter leaves the tree equal to HEAD. The orchestrator commits each
  // lock, so the last commit that touched the lock list is the base the locked files must still match.
  const base = run(["log", "-1", "--format=%H", "--", `${STATE}/locked-tests.txt`]);
  const committed = base ? names(["diff", "--name-only", base, "HEAD", "--", ...lockSet]) : [];
  if (committed.length && !released) block(`locked files were committed after the lock (${base.slice(0, 7)}): ${committed.join(", ")}. Do not undo it yourself. Report BLOCKED and name these files and the commit.`);
  // The next agent starts from the commit this one names: it must be the one that holds the work.
  if (delivering && !released && "commit" in (input.tool_input ?? {}) && run(["rev-parse", "--verify", "--quiet", `${String(input.tool_input.commit).replace(/[^0-9a-f]/gi, "") || "none"}^{commit}`]) !== run(["rev-parse", "HEAD"])) block(`commit must be HEAD (${run(["rev-parse", "HEAD"])}) once your work is committed. Commit it, then deliver that hash.`);
  if (released) finish(); // One retry for the verification commands; then the builder reports honestly.
  const deadline = Date.now() + 1000 * 1000; // Stay inside the hook timeout in hooks.json.
  const checks = config.verify?.onBuilderStop ?? [];
  // The checks wait for a free slot on this machine, and the test runner gets the worker cap (capacity.mjs).
  // (Up to 9 suites at once made timing tests fail.)
  const cap = capacity();
  if (checks.length && !acquireSlot(cap.heavyChecks, deadline - 120e3)) block(`other agents' checks held this machine's ${cap.heavyChecks} check slot${cap.heavyChecks === 1 ? "" : "s"} too long. Report the unchecked commands as ⚠️.`);
  const env = checkEnv(cap);
  for (const c of checks) {
    const left = deadline - Date.now();
    if (left <= 0) block("the verification checks ran out of time. Report the unchecked commands as ⚠️.");
    try { execSync(c, { cwd: root, stdio: ["ignore", "pipe", "pipe"], timeout: left, maxBuffer: 64 * 1024 * 1024, env }); }
    catch (e) {
      const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.split(/\r?\n/).slice(-40).join("\n");
      block(`\`${c}\` failed. Fix it, or ${delivering ? "deliver status BLOCKED" : "report it as ❌"} with this output:\n${out}`);
    }
  }
  finish();
}

process.exit(0);
