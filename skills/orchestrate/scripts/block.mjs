#!/usr/bin/env node
/**
 * Opens a block of work in Orca: a worktree that Orca shows as a child of the main checkout, set up with the
 * project's worktree key, and a terminal there running Claude, which orchestrates the block.
 *
 *   node <skill dir>/scripts/block.mjs --slug <slug> --mode <permission mode> --prompt "<first message>"
 *     [--branch <name>] [--base <ref>] [--dry-run]
 *
 * --branch defaults to block/<slug>; --base to the main checkout's main branch. The prompt is typed into the
 * terminal's shell, so it may not contain " $ or a backtick.
 * Exit 3: this session does not run inside Orca, or orca does not run. Use the git route (SKILL.md, Where you work).
 * Prints one JSON line: { worktree, branch, terminal }.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { listWorktrees, mainBranch, readConfig, setup } from "./worktree.mjs";

export const PERMISSION_MODES = ["default", "acceptEdits", "auto", "bypassPermissions", "dontAsk", "plan"];

/** What is wrong with the arguments, or null. Pure. */
export function argsProblem(a) {
  if (!a.slug || !a.mode || !a.prompt) return "needs --slug, --mode and --prompt";
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(a.slug)) return `slug "${a.slug}" may hold only letters, digits and -`;
  if (!PERMISSION_MODES.includes(a.mode)) return `"${a.mode}" is not a permission mode (${PERMISSION_MODES.join(", ")})`;
  // The global rule: Orca never starts Claude with permissions bypassed.
  if (a.mode === "bypassPermissions") return "bypassPermissions is not allowed for a session Orca opens";
  if (/["$`\r\n]/.test(a.prompt)) return 'the prompt may not contain " $ a backtick or a line break';
  return null;
}

/** The command Orca types into the new terminal. Pure. */
export const claudeCommand = (mode, prompt) => `claude --permission-mode ${mode} "${prompt}"`;

/** The selector of the main checkout in `orca worktree list --json`, or null. Pure. */
export function mainSelector(result, mainPath) {
  const norm = (p) => path.resolve(p).replace(/\\/g, "/").toLowerCase();
  const w = (result?.worktrees ?? []).find((x) => x.isMainWorktree && norm(x.path) === norm(mainPath));
  return w?.identity?.key ? `identity:${w.identity.key}` : null;
}

const fail = (message, code = 1) => { console.error(`orchestrator block: ${message}`); process.exit(code); };

function orca(args) {
  let out;
  try { out = execFileSync("orca", [...args, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { out = `${e.stdout ?? ""}`; if (!out) fail(`orca ${args.slice(0, 2).join(" ")} did not run: ${(e.stderr || e.message || "").toString().trim()}`, 3); }
  let data;
  try { data = JSON.parse(out); } catch { fail(`orca ${args.slice(0, 2).join(" ")} printed no JSON: ${out.slice(0, 300)}`); }
  if (!data.ok) fail(`orca ${args.slice(0, 2).join(" ")}: ${data.error?.message ?? JSON.stringify(data.error ?? data)}`);
  return data.result;
}

function main() {
  const argv = process.argv.slice(2);
  const a = { dryRun: argv.includes("--dry-run") };
  argv.forEach((v, i) => { if (v.startsWith("--") && v !== "--dry-run") a[v.slice(2)] = argv[i + 1]; });
  const problem = argsProblem(a);
  if (problem) fail(problem);
  if (!process.env.ORCA_TERMINAL_HANDLE) fail("this session does not run inside Orca", 3);

  const main = listWorktrees(process.cwd())[0].path;
  const branch = a.branch ?? `block/${a.slug}`;
  const base = a.base ?? mainBranch(main, readConfig(main));
  if (!base) fail("no main branch found: pass --base");
  const parent = mainSelector(orca(["worktree", "list", "--repo", `path:${main}`]), main);
  if (!parent) fail(`Orca does not list ${main} as a main checkout`);
  const create = ["worktree", "create", "--repo", `path:${main}`, "--name", a.slug, "--branch", branch,
    "--base-branch", base, "--parent-worktree", parent, "--setup", "skip"];
  const command = claudeCommand(a.mode, a.prompt);
  if (a.dryRun) { console.log(JSON.stringify({ create, setup: true, command })); return; }

  const made = orca(create);
  const worktree = made?.worktree?.path ?? made?.path;
  if (!worktree) fail(`orca worktree create returned no path: ${JSON.stringify(made).slice(0, 300)}`);
  setup(worktree, main);
  const term = orca(["terminal", "create", "--worktree", `path:${worktree}`, "--title", a.slug, "--command", command]);
  console.log(JSON.stringify({ worktree, branch, terminal: term?.terminal?.handle ?? null }));
}

const realArg = (() => { try { return realpathSync(path.resolve(process.argv[1] ?? "")); } catch { return null; } })();
if (realArg && realpathSync(fileURLToPath(import.meta.url)) === realArg) main();
