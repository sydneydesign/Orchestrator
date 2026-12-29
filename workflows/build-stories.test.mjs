// Runs the workflow script with stand-in agents: no model, no tokens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./build-stories.js", import.meta.url), "utf8").replace("export const meta", "const meta");
const AsyncFunction = (async () => {}).constructor;
const DONE = { status: "DONE", commit: "c1", testFiles: ["a.test.js"], criteria: [{ id: "ACC-001.1", state: "tested", proof: "x" }], riskTags: [], concerns: [] };
const bug = { severity: "Critical", title: "loses data", where: "a.js:1", evidence: "x", fix: "y" };

// answer(label, opts, prompt) gives each agent's result. Counts the agents of each kind at work at once.
async function run(args, answer) {
  const calls = [], now = { w: 0, r: 0 }, peak = { w: 0, r: 0 };
  const agent = async (prompt, opts) => {
    const k = opts.agentType === "orchestrator:builder" ? "w" : "r";
    calls.push({ prompt, ...opts });
    peak[k] = Math.max(peak[k], ++now[k]);
    await new Promise((r) => setTimeout(r, 2));
    now[k]--;
    return answer(opts.label, opts, prompt);
  };
  const parallel = (fs) => Promise.all(fs.map((f) => f().catch(() => null)));
  const out = await new AsyncFunction("args", "agent", "parallel", "log", "phase", source)(args, agent, parallel, () => {}, () => {});
  return { out, labels: calls.map((c) => c.label), calls, peak };
}
const s = (id, more = {}) => ({ id, file: `product/stories/${id}.md`, ...more });

test("a small story with no risk gets a builder and no reviewer", async () => {
  const { labels, out } = await run({ base: "b0", stories: [s("A-1")] }, () => DONE);
  assert.deepEqual(labels, ["build A-1"]);
  assert.equal(out.stories[0].status, "DONE");
  assert.equal(out.stories[0].reviewed, false);
});
test("a risk the builder names brings the reviewer, even when nobody asked for one", async () => {
  const { labels } = await run({ base: "b0", stories: [s("A-1")] }, (l) => l.startsWith("build") ? { ...DONE, riskTags: ["security"] } : { findings: [], unverified: [] });
  assert.deepEqual(labels, ["build A-1", "reviewer A-1"]);
});
test("a blocking finding gets one fix and one check, never a second round", async () => {
  const { labels, out } = await run({ base: "b0", stories: [s("A-1", { review: true })] }, (l) => l.startsWith("build") ? DONE : l.startsWith("fix") ? { ...DONE, commit: "c2" }
    : l.startsWith("recheck") ? { open: [{ title: "loses data", reason: "still" }] } : { findings: [bug], unverified: [] });
  assert.deepEqual(labels, ["build A-1", "reviewer A-1", "fix A-1", "recheck A-1"]);
  assert.equal(out.stories[0].commit, "c2");
  assert.equal(out.stories[0].open.length, 1);
});
test("minor and product findings start no fix", async () => {
  const { labels, out } = await run({ base: "b0", stories: [s("A-1", { review: true })] }, (l) => l.startsWith("build") ? DONE : { findings: [{ ...bug, severity: "Minor" }, { ...bug, severity: "Product" }], unverified: [] });
  assert.equal(labels.length, 2);
  assert.equal(out.stories[0].minor.length, 1);
  assert.equal(out.stories[0].product.length, 1);
});
test("a reviewer that dies is reported, never counted as an approval", async () => {
  const { out } = await run({ base: "b0", stories: [s("A-1", { review: true })] }, (l) => l.startsWith("build") ? DONE : null);
  assert.equal(out.stories[0].reviewed, false);
  assert.match(out.stories[0].unverified[0], /ended without a result/);
});
test("a fix nobody checked leaves its findings open", async () => {
  const { out } = await run({ base: "b0", stories: [s("A-1", { review: true })] }, (l) => l.startsWith("recheck") ? null : /^(build|fix)/.test(l) ? DONE : { findings: [bug], unverified: [] });
  assert.match(out.stories[0].open[0].reason, /not checked/);
});
test("in sequence, each story starts from the one before, and a blocked one stops the rest", async () => {
  const { out, calls } = await run({ base: "b0", stories: [s("A-1"), s("A-2", { review: true }), s("A-3")] }, (l) => l === "build A-2" ? { ...DONE, status: "BLOCKED" } : DONE);
  assert.deepEqual(out.stories.map((r) => r.status), ["DONE", "BLOCKED", "NOT_STARTED"]);
  assert.ok(calls.every((c) => !c.isolation));
});
test("in sequence, the second review reads only the second story's diff", async () => {
  const { calls } = await run({ base: "b0", stories: [s("A-1"), s("A-2", { review: true })] }, (l) => l === "build A-1" ? DONE : l === "build A-2" ? { ...DONE, commit: "c9" } : { findings: [], unverified: [] });
  assert.match(calls.at(-1).prompt, /git diff c1 c9/);
});
test("in parallel, writers stay within the lanes, work in worktrees, and one failure does not stop the others", async () => {
  const { out, calls, peak } = await run({ base: "b0", parallel: true, lanes: 2, readers: 2, stories: ["A-1", "A-2", "A-3", "A-4", "A-5"].map((i) => s(i, { review: true, ui: true })) },
    (l) => { if (l === "build A-2") throw new Error("boom"); return l.startsWith("build") ? DONE : { findings: [], unverified: [] }; });
  assert.ok(peak.w <= 2, `writers ${peak.w}`);
  assert.ok(peak.r <= 2, `readers ${peak.r}`);
  assert.deepEqual(out.stories.map((r) => r.id), ["A-1", "A-2", "A-3", "A-4", "A-5"]);
  assert.equal(out.stories[1].status, "FAILED");
  assert.ok(calls.filter((c) => c.label.startsWith("build")).every((c) => c.isolation === "worktree" && /merge --ff-only b0/.test(c.prompt)));
});
test("without lanes it runs one writer at a time", async () => {
  const { peak } = await run({ base: "b0", parallel: true, stories: [s("A-1"), s("A-2"), s("A-3")] }, () => DONE);
  assert.equal(peak.w, 1);
});
test("arguments as a JSON string work; missing ones stop the run", async () => {
  const { out } = await run(JSON.stringify({ base: "b0", stories: [s("A-1")] }), () => DONE);
  assert.equal(out.stories[0].id, "A-1");
  await assert.rejects(run({ stories: [s("A-1")] }, () => DONE), /needs/);
  await assert.rejects(run({ base: "b0", stories: [{ id: "A-1" }] }, () => DONE), /id and a file/);
});
