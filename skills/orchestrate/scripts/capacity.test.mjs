// node --test skills/orchestrate/scripts/capacity.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "capacity-"));
process.env.ORCHESTRATOR_RUNTIME_DIR = dir;
delete process.env.ORCHESTRATOR_MEMORY_GB;
const { acquireSlot, addPending, capacity, forgetAgent, kindOf, liveCounts, LIVE_MS, PENDING_MS, touchAgent } = await import("./capacity.mjs");
after(() => rmSync(dir, { recursive: true, force: true }));

const at = (totalGB, freeGB, cpus = 12, platform = "linux") => capacity({ totalGB, freeGB, cpus, platform });

test("limits grow with the RAM", () => {
  assert.deepEqual([8, 16, 32, 64].map((g) => at(g, g * 0.75).writers), [1, 3, 6, 6]);
  assert.deepEqual([8, 16, 32, 64].map((g) => at(g, g * 0.75).readers), [1, 2, 4, 4]);
  assert.deepEqual([8, 16, 32, 64].map((g) => at(g, g * 0.75).heavyChecks), [1, 1, 2, 4]);
});

test("a 16 GB machine that reports 15.8 GB gets the 16 GB limits", () => {
  const c = at(15.8, 12);
  assert.deepEqual([c.writers, c.readers, c.heavyChecks], [3, 2, 1]);
});

test("under a quarter free halves the writers and allows one check", () => {
  const c = at(32, 6);
  assert.equal(c.tight, true);
  assert.equal(c.writers, 3);
  assert.equal(c.heavyChecks, 1);
  assert.equal(at(4, 0.5).writers, 1);
});

test("test workers fit the free memory and leave a core", () => {
  assert.equal(at(16, 2).testWorkers, 2);
  assert.equal(at(16, 12).testWorkers, 11);
  assert.equal(at(16, 12, 4).testWorkers, 3);
  assert.equal(at(8, 0.2).testWorkers, 1);
});

test("macOS ignores its free figure", () => {
  assert.equal(at(16, 0.5, 8, "darwin").tight, false);
});

test("built-in readers and read-only roles are readers", () => {
  assert.equal(kindOf("Explore"), "reader");
  assert.equal(kindOf("orchestrator:reviewer", true), "reader");
  assert.equal(kindOf("orchestrator:builder", false), "writer");
  assert.equal(kindOf("general-purpose"), "writer");
});

test("a launch counts until its agent starts, then the agent counts until it is forgotten", () => {
  const t = Date.now();
  addPending("writer", "orchestrator:builder", t);
  assert.equal(liveCounts(t).writer, 1);
  touchAgent("a1", "writer", "orchestrator:builder", t);
  assert.equal(liveCounts(t).writer, 1);
  assert.equal(liveCounts(t + LIVE_MS + 1).writer, 0);
  forgetAgent("a1");
  assert.equal(liveCounts(t).writer, 0);
  addPending("reader", "Explore", t);
  assert.equal(liveCounts(t + PENDING_MS + 1).reader, 0);
});

test("a slot is exclusive until released", () => {
  const release = acquireSlot(1, Date.now() + 5000);
  assert.ok(release);
  assert.equal(acquireSlot(1, Date.now() + 300, { poll: 100 }), null);
  release();
  const again = acquireSlot(1, Date.now() + 1000);
  assert.ok(again);
  again();
});
