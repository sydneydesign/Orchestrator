// Runs the workflow scripts with stand-in agents: no model, no tokens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const load = (f) => readFileSync(new URL(f, import.meta.url), "utf8").replace("export const meta", "const meta");
const AsyncFunction = (async () => {}).constructor;
const DONE = { status: "DONE", commit: "c1", testFiles: ["a.test.js"], criteria: [{ id: "ACC-001.1", state: "tested", proof: "x" }], riskTags: [], concerns: [] };
const bug = { severity: "Critical", title: "loses data", where: "a.js:1", evidence: "x", fix: "y" };

// answer(label, opts, prompt) gives each agent's result. Counts the agents of each kind at work at once.
async function run(args, answer, file = "./build-stories.js") {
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
  const out = await new AsyncFunction("args", "agent", "parallel", "log", "phase", load(file))(args, agent, parallel, () => {}, () => {});
  return { out, labels: calls.map((c) => c.label), calls, peak };
}
const s = (id, more = {}) => ({ id, file: `product/stories/${id}.md`, ...more });

test("a small story with no risk gets a builder and no reviewer", async () => {
  const { labels, out } = await run({ base: "b0", stories: [s("A-1")] }, () => DONE);
  assert.deepEqual(labels, ["build A-1"]);
  assert.equal(out.stories[0].status, "DONE");
  assert.equal(out.stories[0].reviewed, false);
});
test("a risk the builder names brings two judges, even when nobody asked for one", async () => {
  const { labels } = await run({ base: "b0", stories: [s("A-1")] }, (l) => l.startsWith("build") ? { ...DONE, riskTags: ["security"] } : { findings: [], unverified: [] });
  assert.deepEqual(labels, ["build A-1", "contract A-1", "attack A-1"]);
});
test("a blocking finding gets one fix and one check, never a second round", async () => {
  const { labels, out } = await run({ base: "b0", stories: [s("A-1", { review: true })] }, (l) => l.startsWith("build") ? DONE : l.startsWith("fix") ? { ...DONE, commit: "c2" }
    : l.startsWith("recheck") ? { open: [{ title: "loses data", reason: "still" }] } : { findings: [bug], unverified: [] });
  assert.deepEqual(labels, ["build A-1", "review A-1", "fix A-1", "recheck A-1"]);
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
  const { out, calls, peak } = await run({ base: "b0", parallel: true, lanes: 2, readers: 2, stories: ["A-1", "A-2", "A-3", "A-4", "A-5"].map((i) => s(i, { risk: true })) },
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

const risky = (contest) => (l) => /^(build|fix)/.test(l) ? DONE : l.startsWith("contest") ? contest : l.startsWith("recheck") ? { open: [] }
  : { findings: l.startsWith("attack") ? [bug, { ...bug, title: "second" }] : [], unverified: [] };
test("on a risky story, only what survives the contest is fixed", async () => {
  const { calls, out } = await run({ base: "b0", stories: [s("A-1", { risk: true })] }, risky({ verdicts: [{ n: 0, refuted: true, reason: "the story asks for it" }, { n: 1, refuted: false, reason: "seen" }] }));
  const fix = calls.find((c) => c.label === "fix A-1").prompt;
  assert.ok(fix.includes("second") && !fix.includes("loses data"));
  assert.deepEqual(out.stories[0].refuted, [{ title: "loses data", reason: "the story asks for it" }]);
});
test("a finding with no verdict stays, and so does everything when the contest dies", async () => {
  for (const c of [{ verdicts: [] }, null]) {
    const { calls } = await run({ base: "b0", stories: [s("A-1", { risk: true })] }, risky(c));
    assert.match(calls.find((x) => x.label === "fix A-1").prompt, /loses data[\s\S]*second/);
  }
});
test("when every finding is refuted, nothing is fixed", async () => {
  const { labels } = await run({ base: "b0", stories: [s("A-1", { risk: true })] }, risky({ verdicts: [0, 1].map((n) => ({ n, refuted: true, reason: "x" })) }));
  assert.ok(!labels.includes("fix A-1"));
});

const audit = (args, answer) => run({ base: "b0", commit: "c1", stories: ["a.md"], ...args }, answer, "./audit-block.js");
const seen = (title, severity = "Minor") => ({ ...bug, title, severity });
test("audit: without screens or copy only the fit is judged; screens need a way to open them", async () => {
  const { labels, out } = await audit({}, () => ({ findings: [], unverified: [] }));
  assert.deepEqual(labels, ["fit"]);
  assert.equal(out.complete, true);
  await assert.rejects(audit({ screens: [{ name: "x", url: "y" }] }, () => null), /browser/);
});
test("audit: refuted ones go, repeats join under the highest severity, product is apart", async () => {
  const full = { screens: [{ name: "x", url: "u" }], browser: "b", copy: true, readers: 1 };
  const { out, peak } = await audit(full, (l) => l === "fit" ? { findings: [seen("one"), seen("false alarm", "Critical")], unverified: [] }
    : l === "screens" ? { findings: [seen("one again", "Important"), seen("ask", "Product")], unverified: ["dark mode"] } : l === "texts" ? { findings: [], unverified: [] }
    : { verdicts: [{ n: 0, refuted: false, sameAs: -1, reason: "" }, { n: 1, refuted: true, sameAs: -1, reason: "no" }, { n: 2, refuted: false, sameAs: 0, reason: "" }] });
  assert.deepEqual(out.findings.map((f) => [f.title, f.severity]), [["one", "Important"]]);
  assert.deepEqual(out.product.map((f) => f.title), ["ask"]);
  assert.equal(out.refuted.length, 1);
  assert.deepEqual(out.unverified, ["dark mode"]);
  assert.equal(peak.r, 1);
});
test("audit: a judge or a contest that dies is reported and loses nothing", async () => {
  const { out } = await audit({ copy: true }, (l) => l === "fit" ? { findings: [seen("one", "Critical")], unverified: [] } : null);
  assert.equal(out.complete, false);
  assert.equal(out.findings.length, 1);
  assert.equal(out.unverified.length, 2);
});
test("audit: a loop of repeats loses nothing", async () => {
  const { out } = await audit({}, (l) => l === "fit" ? { findings: [seen("a"), seen("b")], unverified: [] } : { verdicts: [{ n: 0, refuted: false, sameAs: 1, reason: "" }, { n: 1, refuted: false, sameAs: 0, reason: "" }] });
  assert.equal(out.findings.length, 1);
});
