import { test } from "node:test";
import assert from "node:assert/strict";
import { argsProblem, claudeCommand, mainSelector } from "./block.mjs";

const ok = { slug: "blk-001", mode: "auto", prompt: "Lleva el bloque blk-001" };

test("accepts a plain block", () => assert.equal(argsProblem(ok), null));
test("refuses missing arguments", () => assert.match(argsProblem({ slug: "x" }), /needs/));
test("refuses a slug with a slash", () => assert.match(argsProblem({ ...ok, slug: "a/b" }), /slug/));
test("refuses bypassed permissions", () => assert.match(argsProblem({ ...ok, mode: "bypassPermissions" }), /not allowed/));
test("refuses an unknown mode", () => assert.match(argsProblem({ ...ok, mode: "yolo" }), /not a permission mode/));
for (const bad of ['di "hola"', "cuesta $5", "usa `x`", "dos\nlíneas"]) {
  test(`refuses a prompt the shell would change: ${JSON.stringify(bad)}`, () => assert.match(argsProblem({ ...ok, prompt: bad }), /prompt/));
}
test("quotes the prompt once", () => assert.equal(claudeCommand("auto", "Hola, bloque"), 'claude --permission-mode auto "Hola, bloque"'));

test("finds the main checkout's identity, whatever the slashes and case", () => {
  const result = { worktrees: [
    { isMainWorktree: false, path: "C:/x/child", identity: { key: "wt2:local:child" } },
    { isMainWorktree: true, path: "C:/Users/S/a project", identity: { key: "wt2:local:main" } },
  ] };
  assert.equal(mainSelector(result, "c:\\Users\\S\\a project"), "identity:wt2:local:main");
  assert.equal(mainSelector(result, "C:/other"), null);
  assert.equal(mainSelector({}, "C:/x"), null);
});
