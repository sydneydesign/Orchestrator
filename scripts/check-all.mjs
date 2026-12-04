// Runs every check of the plugin: node scripts/check-all.mjs. CI runs the same command.
import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const walk = (d) => readdirSync(d).flatMap((n) => {
  const p = path.join(d, n);
  if (n === ".git" || n === "node_modules") return [];
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const tests = walk(root).filter((p) => p.endsWith(".test.mjs"));
const runs = [
  ["guard cases", ["hooks/check-guard.mjs"]],
  ["unit tests", ["--test", ...tests]],
  ["docs lint", ["scripts/check-docs.mjs"]],
];
let failed = 0;
for (const [name, args] of runs) {
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
  const out = (r.stdout + r.stderr).trim().split("\n");
  console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${name}`);
  if (r.status !== 0) {
    failed++;
    const bad = out.filter((l) => /^(FAIL|not ok|\s*✖)|failed|Error/.test(l));
    console.log((bad.length ? bad : out.slice(-40)).join("\n"));
  }
}
process.exit(failed ? 1 : 0);
