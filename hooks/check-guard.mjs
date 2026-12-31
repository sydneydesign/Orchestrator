// Runs the guard's shell checks against fixed cases: node hooks/check-guard.mjs [path to guard.mjs]
// Each case feeds a PreToolUse payload to the guard in a scratch repository (one on main, one on a
// story branch, each with a locked test) and compares the exit code and message. Run it after every
// guard change. Cases tagged PowerShell use that tool's payload; they run on any system.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const G = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "guard.mjs"));
// realpath: on macOS the temp folder is reached through the /var -> /private/var link.
const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "check-guard-")));
// The machine's limits (capacity.mjs): a large machine with its own records, so cases never count the real agents
// or each other's launches. Each case below gets a fresh records folder.
process.env.ORCHESTRATOR_MEMORY_GB = "64,48";
const repo = (branch, config = { git: { protectedBranches: ["main"] } }, name = branch) => {
  const d = path.join(base, name.replace(/\W/g, "_"));
  mkdirSync(path.join(d, ".orchestrator"), { recursive: true }); mkdirSync(path.join(d, "scripts/x"), { recursive: true }); mkdirSync(path.join(d, "tests"), { recursive: true });
  writeFileSync(path.join(d, ".orchestrator.json"), JSON.stringify(config));
  writeFileSync(path.join(d, ".orchestrator/locked-tests.txt"), "scripts/x/guard.mjs\ntests/a.test.js\n");
  writeFileSync(path.join(d, "scripts/x/guard.mjs"), "x"); writeFileSync(path.join(d, "tests/a.test.js"), "x");
  const g = (...a) => execFileSync("git", a, { cwd: d, stdio: "ignore" });
  g("init", "-q", "-b", "main"); g("-c", "user.name=t", "-c", "user.email=t@t", "add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "i");
  if (branch !== "main") g("checkout", "-qb", branch);
  return d;
};
const dirs = { main: repo("main"), "story/x": repo("story/x") };
// A project where the human's yes in the chat is enough for a merge and a push.
dirs.once = repo("main", { git: { protectedBranches: ["main"], allowPush: true, confirmMerge: false } }, "once");
// A linked worktree of the main repository, on a branch of its own (Orca's default naming), and a main
// checkout that a session moved off main.
dirs.worktree = path.join(base, "linked");
execFileSync("git", ["worktree", "add", "-q", dirs.worktree, "-b", "someone/mail"], { cwd: dirs.main, stdio: "ignore" });
// The main checkout declares a worktree setup, so a worker in a worktree nobody set up is told to run it.
writeFileSync(path.join(dirs.main, ".orchestrator.json"), JSON.stringify({ git: { protectedBranches: ["main"] }, worktree: { setup: ["true"] } }));
writeFileSync(path.join(dirs.main, ".orchestrator", "worktree.mjs"), "// fixture\n");
// A second linked worktree only the claim cases use, so earlier cases' claims do not reach it.
dirs.claimed = path.join(base, "claimed");
execFileSync("git", ["worktree", "add", "-q", dirs.claimed, "-b", "someone/claims"], { cwd: dirs.main, stdio: "ignore" });
dirs.moved = repo("moved");
execFileSync("git", ["switch", "-q", "-c", "explore/x"], { cwd: dirs.moved, stdio: "ignore" });
// A branch that exists only on a remote: git checkout <name> would create it and switch.
execFileSync("git", ["update-ref", "refs/remotes/origin/pr-branch", "HEAD"], { cwd: dirs.main, stdio: "ignore" });
// A repository whose tests folder is a symlink, with the locked test listed by the link's path.
dirs.linkedTests = repo("linkedtests");
{ const d = dirs.linkedTests; mkdirSync(path.join(d, "real"), { recursive: true }); execFileSync("git", ["mv", "tests", "real/tests"], { cwd: d, stdio: "ignore" });
  try { symlinkSync(path.join("real", "tests"), path.join(d, "tests")); dirs.linkedTestsOk = true; } catch { dirs.linkedTestsOk = false; } }
// Per-role paths and branches (0.18.0): one repository on explore/x, one on story/x.
const ROLES = { git: { protectedBranches: ["main"] }, storiesDir: "product", procedure: ".claude/skills/proj/SKILL.md", roles: {
  designer: { readOnly: false, branches: ["explore/"], mayEditOnly: ["src/", "public/", "product/screens/"], mayNotEdit: ["*.test.ts", "*.test.tsx"] },
  "design-system": { readOnly: false, mayEditOnly: ["src/theme.css", "src/components/", "gallery/samples/", "scripts/exceptions.json"], mayNotEdit: ["*.test.ts", "*.test.tsx"], verifyOnStop: true },
  builder: { mayNotEdit: ["src/theme.css", "src/components/ui/", ".orchestrator.json", "CLAUDE.md", ".claude/"] },
  auditor: { readOnly: true }, viewer: { readOnly: true },
} };
dirs.roles = repo("explore/x", ROLES, "roles");
dirs.rolesStory = repo("story/x", ROLES, "roles-story");
// A project whose own procedure replaces the plugin's.
dirs.alone = repo("story/x", { ...ROLES, procedureAlone: true }, "alone");
// story/y has a commit of its own, so resetting main onto it moves main.
for (const a of [["switch", "-q", "-c", "story/y"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "y"], ["switch", "-q", "main"]])
  execFileSync("git", a, { cwd: dirs.main, stdio: "ignore" });
const agentCall = (subagent_type, description, prompt) => JSON.stringify({ subagent_type, description, prompt });
const cases = [
  ["main", "quoted git run through xargs is checked", "echo x | xargs -I{} sh -c 'true' ; printf '%s' 'git commit -m x' | xargs -0 -I{} env {}", "", 2, "commits on main"],
  ["main", "quoted git handed to any program is checked", 'npx some-runner "git commit -m x"', "", 2, "commits on main"],
  ["main", "quoted git passed to echo is checked", 'echo "git commit -m x" | xargs -I{} env {}', "", 2, "commits on main"],
  ["main", "echo of quoted force push stays blocked", 'echo "git push --force"', "", 2, "force push"],
  ["main", "a search for quoted git text is allowed", 'grep -rn "git commit" scripts', "", 0],
  ["main", "rg for quoted force push is allowed", 'rg "git push --force" docs', "", 0],
  ["main", "gh body mentioning a force push is allowed", 'gh pr create --title x --body "git push --force"', "", 0],
  ["main", "a search piped into sh is checked", 'rg "git push --force" | sh', "", 2, "force push"],
  ["main", "a search next to bash -c is checked", 'rg "git push --force" docs; bash -c "true"', "", 2, "force push"],
  ["main", "a search behind a prefix is checked", 'env LC_ALL=C grep "git commit" scripts', "", 2, "commits on main"],
  ["main", "bash -c git is checked", 'bash -c "git push --force"', "", 2, "force push"],
  ["main", "quoted git as its own command is checked", '"git" push --force', "", 2, "force push"],
  ["story/x", "reviewer searches for quoted git text", 'rg "git commit" .claude', "orchestrator:reviewer", 0],
  ["story/x", "bash -c checked where it runs, before a later cd", 'bash -c "rm scripts/x/guard.mjs" && cd scripts', "", 2, "locked"],
  ["story/x", "bash -c with a harmless rm before a cd passes", 'bash -c "rm guard.mjs" && cd scripts/x', "", 0],
  ["story/x", "plain git commit on a story branch passes", 'git commit -m x', "", 0],
  ["main", "search piped into sh; is checked", 'rg -o "git push --force" f | sh;', "", 2, "force push"],
  ["main", "search piped into sh in a subshell is checked", '(rg -o "git push --force" f | sh)', "", 2, "force push"],
  ["main", "search piped into sh& is checked", 'rg -o "git push --force" f | sh&', "", 2, "force push"],
  ["main", "search piped into quoted sh is checked", 'rg -o "git push --force" f | "sh"', "", 2, "force push"],
  ["main", "search through head into xargs env is checked", 'rg -o "git push --force" f | head -1 | xargs env', "", 2, "force push"],
  ["main", "search piped into fish is checked", 'rg -o "git push --force" f | fish', "", 2, "force push"],
  ["main", "search into ssh via xargs is checked", 'rg -o "git push --force" f | xargs -I{} ssh localhost {}', "", 2, "force push"],
  ["main", "search redirected to a script is checked", 'rg "git push --force" > run.sh; chmod +x run.sh; ./run.sh', "", 2, "force push"],
  ["main", "search inside $() is checked", '$(rg -oN -r "git push --force" "^.*" f)', "", 2, "force push"],
  ["main", "gh alias --shell is checked", 'gh alias set --shell fp "git push --force"', "", 2, "force push"],
  ["main", "a local script named rg is checked", './rg "git push --force"', "", 2, "force push"],
  ["main", "quoted bash.exe script is checked", "watch \"bash.exe -c 'git push --force'\"", "", 2, "force push"],
  ["main", "quoted /bin/bash script is checked", "watch \"/bin/bash -c 'git push --force'\"", "", 2, "force push"],
  ["main", "search inside a for loop is checked (one command per line only)", 'for f in a; do rg "git push --force" $f; done', "", 2, "force push"],
  ["main", "search inside an if is checked", 'if rg -q "git push --force" f; then echo y; fi', "", 2, "force push"],
  ["main", "search followed by another command is checked", 'rg -n "git push --force" f && echo done', "", 2, "force push"],
  ["main", "$() in single quotes is text", "grep '$(git push --force)' f", "", 0],
  ["main", "gh issue comment mentioning a force push is allowed", 'gh issue comment 3 --body "never git push --force here"', "", 0],
  ["main", "search piped to head is allowed? (no: pipe out)", 'rg "git push --force" f | head', "", 2, "force push"],
  ["story/x", "commit message heredoc mentioning reset --hard passes", "git commit -m \"$(cat <<'EOF'\nFix guard\n\ngit reset --hard is blocked\nEOF\n)\"", "", 0],
  ["story/x", "pr body heredoc mentioning force push passes", "gh pr create --title x --body \"$(cat <<'EOF'\n- git push --force is blocked\n- git checkout x\n- git commit\nEOF\n)\"", "", 0],
  ["story/x", "markdown backticks in a pr body pass", 'gh pr create --title x --body "Run `git push --force` never"', "", 0],
  ["main", "escaped $( in echo is text", 'echo "\\$(git push --force)"', "", 0],
  ["main", "search then $_ is checked", 'rg "git push --force"; $_', "", 2, "force push"],
  ["main", "function named grep is checked", 'grep() { $1; }; grep "git push --force"', "", 2, "force push"],
  ["main", "PATH pointing rg at a script is checked", 'PATH=./bin:$PATH rg "git push --force"', "", 2, "force push"],
  ["story/x", "variable set inside $() does not leak (sent back)", 'echo "$(true; D=/tmp/)"; rm ${D}tests/a.test.js', "",2,"Write the full path"],
  ["main", "dash -c after a cd is checked", 'dash -c "cd x && git push --force"', "", 2, "force push"],
  ["main", "bash --norc -c is checked", 'bash --norc -c "cd x && git push --force"', "", 2, "force push"],
  ["main", "timeout wrapper is checked", 'timeout 9 git push --force', "", 2, "force push"],
  ["main", "timeout -k wrapper is checked", 'timeout -k 5 9 git push --force', "", 2, "force push"],
  ["main", "nice -n wrapper is checked", 'nice -n 5 git push --force', "", 2, "force push"],
  ["main", "sudo -u wrapper is checked", 'sudo -u root git push --force', "", 2, "force push"],
  ["story/x", "caffeinate -i rm of a locked test is checked", 'caffeinate -i rm tests/a.test.js', "", 2, "locked"],
  ["story/x", "builder repeat-failure probe unaffected", 'npm test "$(grep -l foo src)"', "", 0],
  ["main", "search &> to a file then sourced is checked", 'rg -o -r "git push --force" -m1 "^" f &> x.sh; . ./x.sh', "", 2, "force push"],
  ["main", "search in a redirected group is checked", '{ rg -o -r "git push --force" -m1 "^" f; } > x.sh; . ./x.sh', "", 2, "force push"],
  ["main", "search inside bash -c piped to sh is checked", "bash -c \"rg -o -r 'git push --force' -m1 ^ f\" | sh", "", 2, "force push"],
  ["main", "sudo --user is checked", 'sudo --user root git push --force', "", 2, "force push"],
  ["main", "timeout --signal is checked", 'timeout --signal KILL 5 git push --force', "", 2, "force push"],
  ["main", "sudo -iu is checked", 'sudo -iu root git push --force', "", 2, "force push"],
  ["main", "timeout then nohup is checked", 'timeout 5 nohup git push --force', "", 2, "force push"],
  ["main", "timeout then env is checked", 'timeout 5 env A=1 git push --force', "", 2, "force push"],
  ["main", "nice then command is checked", 'nice -n 5 command git push --force', "", 2, "force push"],
  ["main", "bash -o pipefail -c is checked", 'bash -o pipefail -c "cd x && git push --force"', "", 2, "force push"],
  ["main", "bash --rcfile -c is checked", 'bash --rcfile /dev/null -c "cd x && git push --force"', "", 2, "force push"],
  ["main", "env -i is checked", 'env -i git push --force', "", 2, "force push"],
  ["main", "exec -a is checked", 'exec -a x git push --force', "", 2, "force push"],
  ["main", "time -p is checked", 'time -p git push --force', "", 2, "force push"],
  ["main", "command -p is checked", 'command -p git push --force', "", 2, "force push"],
  ["main", "HUSKY=0 behind timeout is blocked", 'timeout 5 HUSKY=0 git commit -m x', "", 2, "HUSKY"],
  ["main", "search with 2>/dev/null is allowed", 'rg "git push --force" docs 2>/dev/null', "", 0],
  ["main", "search with 2>&1 is allowed", 'rg "git push --force" docs 2>&1', "", 0],
  ["main", "$() inside a search's git text is checked", 'rg "git $(git push --force)" docs', "", 2, "force push"],
  ["main", "$() inside a gh body's git text is checked", 'gh pr create --body "git $(git push --force)"', "", 2, "force push"],
  ["main", "constructor first word does not crash", 'constructor; git push --force', "", 2, "force push"],
  ["main", "__proto__ first word does not crash", '__proto__ x; git push --force', "", 2, "force push"],
  ["story/x", "reviewer may run command -v git", 'command -v git', "orchestrator:reviewer", 0],
  ["main", "env -P is checked", 'env -P /usr/bin git push --force', "", 2, "force push"],
  ["main", "sudo -R is checked", 'sudo -R / git push --force', "", 2, "force push"],
  ["main", "doas -a is checked", 'doas -a style git push --force', "", 2, "force push"],
  ["main", "bash -euo pipefail -c is checked", 'bash -euo pipefail -c "cd x && git push --force"', "", 2, "force push"],
  ["main", "bash +o posix -c is checked", 'bash +o posix -c "cd x && git push --force"', "", 2, "force push"],
  ["story/x", "env -S with HUSKY=0 is blocked", "env -S 'HUSKY=0 git commit -m x'", "", 2, "HUSKY"],
  ["main", "env -S with -i is checked", "env -S '-i git push --force'", "", 2, "force push"],
  ["main", "xcrun is checked", 'xcrun git push --force', "", 2, "force push"],
  ["main", "arch -arm64 is checked", 'arch -arm64 git push --force', "", 2, "force push"],
  ["main", "PS: Select-String search is allowed", "Select-String \"git push --force\" docs\\x.md", "", 0, "", "PowerShell"],
  ["main", "PS: sls with 2>$null is allowed", "sls \"git push --force\" x.md 2>$null", "", 0, "", "PowerShell"],
  ["main", "PS: findstr search is allowed", "findstr \"git push --force\" x.md", "", 0, "", "PowerShell"],
  ["main", "PS: rg.exe search is allowed", "rg.exe \"git push --force\" docs", "", 0, "", "PowerShell"],
  ["main", "PS: a path to rg.exe is checked", "C:\\tools\\rg.exe \"git push --force\" docs", "", 2, "force push", "PowerShell"],
  ["main", "PS: .\\rg is checked", ".\\rg \"git push --force\"", "", 2, "force push", "PowerShell"],
  ["main", "PS: Select-String piped on is checked", "Select-String \"git push --force\" x | ForEach-Object { iex $_.Line }", "", 2, "force push", "PowerShell"],
  ["main", "PS: subexpression in a search is checked", "Select-String \"git push $(git push --force)\" x", "", 2, "force push", "PowerShell"],
  ["main", "PS: pwsh -NoProfile -Command is checked", "pwsh -NoProfile -Command \"cd x; git push --force\"", "", 2, "force push", "PowerShell"],
  ["main", "PS: cmd /c is checked", "cmd /c \"cd x && git push --force\"", "", 2, "force push", "PowerShell"],
  ["main", "PS: cmd /d /s /c is checked", "cmd /d /s /c \"cd x && git push --force\"", "", 2, "force push", "PowerShell"],
  ["main", "PS: call operator is checked", "& git push --force", "", 2, "force push", "PowerShell"],
  ["main", "PS: git.exe is checked", "git.exe push --force", "", 2, "force push", "PowerShell"],
  ["main", "PS: gh pr body is allowed", "gh pr create --title x --body \"never git push --force\"", "", 0, "", "PowerShell"],
  ["main", "escaped quote across lines is checked", 'rg \\"\ngit push --force\nrg "x"', "", 2, "force push"],
  ["main", "a search over two lines is checked", 'rg "git push --force"\ngit push --force', "", 2, "force push"],
  ["main", "sudo -uroot is checked", 'sudo -uroot git push -f', "", 2, "force push"],
  ["main", "sudo -iuroot is checked", 'sudo -iuroot git push -f', "", 2, "force push"],
  ["main", "sudo -uroot HUSKY=0 is blocked", 'sudo -uroot HUSKY=0 git commit -m x', "", 2, "HUSKY"],
  ["main", "nice -n5 is checked", 'nice -n5 git push --force', "", 2, "force push"],
  ["main", "xcrun --sdk is checked", 'xcrun --sdk macosx git push --force', "", 2, "force push"],
  ["main", "xcrun -sdk is checked", 'xcrun -sdk macosx git push -f', "", 2, "force push"],
  ["main", "arch -arch is checked", 'arch -arch arm64 git push --force', "", 2, "force push"],
  ["story/x", "env -iS with HUSKY=0 is blocked", 'env -iS "HUSKY=0 git commit -m x"', "", 2, "HUSKY"],
  ["story/x", "env --split-string= with HUSKY=0 is blocked", 'env --split-string="HUSKY=0 git commit -m x"', "", 2, "HUSKY"],
  ["main", "quoted assignment prefix is checked", 'X="a b" git push --force', "", 2, "force push"],
  ["story/x", "HUSKY quoted is blocked", 'HUSKY="0" git commit -m x', "", 2, "HUSKY"],
  ["main", "/usr/bin/env is checked", '/usr/bin/env git push --force', "", 2, "force push"],
  ["story/x", "export HUSKY=0 is blocked", 'export HUSKY=0; git commit -m x', "", 2, "HUSKY"],
  ["story/x", "an empty assignment then git is checked", 'X= git push --force', "", 2, "force push"],
  ["story/x", "PS: $env:HUSKY=0 is blocked", '$env:HUSKY="0"; git commit -m x', "", 2, "HUSKY", "PowerShell"],
  ["story/x","builder: gh pr merge is blocked","gh pr merge 5 --merge","orchestrator:builder",2,"never merge"],
  ["story/x","builder: gh pr comment is blocked","gh pr comment 5 --body \"done\"","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh pr review --approve is blocked","gh pr review 5 --approve","orchestrator:builder",2,"never approve"],
  ["story/x","builder: gh api with a field is blocked","gh api repos/o/r/issues/1/comments -f body=x","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh api -X PATCH is blocked","gh api -X PATCH repos/o/r/pulls/5","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh repo delete is blocked","gh repo delete o/r --yes","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh pr view is allowed","gh pr view 5 --json title","orchestrator:builder",0,""],
  ["story/x","builder: gh pr checks is allowed","gh pr checks 5","orchestrator:builder",0,""],
  ["story/x","builder: gh api GET with a field is allowed","gh api -X GET search/issues -f q=x","orchestrator:builder",0,""],
  ["story/x","builder: gh api read is allowed","gh api repos/o/r/pulls/5/comments","orchestrator:builder",0,""],
  ["story/x","orchestrator: gh pr merge asks","gh pr merge 5 --merge","",0,"\"ask\""],
  ["story/x","orchestrator: gh pr merge --admin is blocked","gh pr merge 5 --merge --admin","",2,"--admin"],
  ["story/x","orchestrator: gh pr review --approve asks","gh pr review 5 --approve","",0,"\"ask\""],
  ["story/x","orchestrator: merge through gh api asks","gh api -X PUT repos/o/r/pulls/5/merge","",0,"\"ask\""],
  ["story/x","orchestrator: approve through gh api asks","gh api repos/o/r/pulls/5/reviews -f event=APPROVE","",0,"\"ask\""],
  ["story/x","orchestrator: gh pr create is allowed","gh pr create --title x --body \"y\"","",0,""],
  ["story/x","orchestrator: gh pr comment is allowed","gh pr comment 5 --body \"fixed\"","",0,""],
  ["story/x","a commit message mentioning export HUSKY=0 passes","git commit -m \"export HUSKY=0 is blocked\"","",0,""],
  ["story/x","a python heredoc mentioning export HUSKY=0 passes","python3 - <<'E'\nprint(\"export HUSKY=0\")\nE","",0,""],
  ["story/x","export HUSKY=\"0\" is blocked","export HUSKY=\"0\"","",2,"HUSKY"],
  ["story/x","declare -x HUSKY=0 is blocked","declare -x HUSKY=0; git commit -m x","",2,"HUSKY"],
  ["story/x","export HUSKY=1 passes","export HUSKY=1; git commit -m x","",0,""],
  ["story/x","builder: gh pr -R o/r merge is blocked","gh pr -R o/r merge 5","orchestrator:builder",2,"never merge"],
  ["story/x","builder: gh pr --repo o/r comment is blocked","gh pr --repo o/r comment 5 --body x","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh verb in a variable is blocked","V=merge; gh pr $V 5","orchestrator:builder",2,"never merge"],
  ["story/x","builder: gh verb from the environment is blocked","gh pr $UNSET_VERB 5","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh api -fbody=x is blocked","gh api repos/o/r/issues/1/comments -fbody=x","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: a body faking -X GET is blocked","gh api repos/o/r/issues/1/comments -f body=\"use -X GET\"","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh pr update-branch is blocked","gh pr update-branch 5","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh issue develop is blocked","gh issue develop 3","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh gist create is blocked","gh gist create f","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh by its path is checked","/opt/homebrew/bin/gh pr merge 5","orchestrator:builder",2,"never merge"],
  ["story/x","builder: gh api graphql is blocked","gh api graphql -f query='{viewer{login}}'","orchestrator:builder",2,"only read GitHub"],
  ["story/x","builder: gh search is allowed","gh search issues \"flaky test\"","orchestrator:builder",0,""],
  ["story/x","builder: gh auth status is allowed","gh auth status","orchestrator:builder",0,""],
  ["story/x","builder: gh run view is allowed","gh run view 123 --log-failed","orchestrator:builder",0,""],
  ["story/x","{ export HUSKY=0; } is blocked","{ export HUSKY=0; git commit -m x; }","",2,"HUSKY"],
  ["story/x","then export HUSKY=0 is blocked","if true; then export HUSKY=0; fi; git commit -m x","",2,"HUSKY"],
  ["story/x","PS: $env:HUSKY = \"0\" is blocked","$env:HUSKY = \"0\"; git commit -m x","",2,"HUSKY","PowerShell"],
  ["story/x","orchestrator: gh pr review -ab asks","gh pr review 5 -ab ok","",0,"\"ask\""],
  ["story/x","orchestrator: --approve=true asks","gh pr review 5 --approve=true","",0,"\"ask\""],
  ["story/x","orchestrator: --admin=true is blocked","gh pr merge 5 --admin=true","",2,"--admin"],
  ["story/x","orchestrator: REST merges endpoint asks","gh api repos/o/r/merges -f base=main -f head=x","",0,"\"ask\""],
  ["story/x","orchestrator: moving a branch ref asks","gh api -X PATCH repos/o/r/git/refs/heads/main -F force=true","",0,"\"ask\""],
  ["story/x","orchestrator: reading pulls does not ask","gh api repos/o/r/pulls/5","",0,""],
  ["story/x","eval export HUSKY=0 is blocked","eval export HUSKY=0; git commit -m x","",2,"HUSKY"],
  ["story/x","export HUSKY=0 through source is blocked","source <(echo export HUSKY=0); git commit -m x","",2,"HUSKY"],
  ["story/x","reviewer: gh pr checkout is blocked","gh pr checkout 5","orchestrator:reviewer",2,"only read GitHub"],
  ["story/x","builder: gh run download is blocked","gh run download 1 -D tests","orchestrator:builder",2,"only read GitHub"],
  ["story/x","orchestrator: approval payload in a file asks","gh api repos/o/r/pulls/5/reviews --input r.json","",0,"\"ask\""],
  ["story/x","orchestrator: graphql query from a file asks","gh api graphql -F query=@m.graphql","",0,"\"ask\""],
  ["story/x","orchestrator: deleting a branch ref asks, not as a merge","gh api -X DELETE repos/o/r/git/refs/heads/story/x","",0,"moving or deleting a branch"],
  ["main","orchestrator: git merge on main asks","git merge --no-ff story/x","",0,"\"ask\""],
  ["main","builder: git merge on main is blocked","git merge story/x","orchestrator:builder",2,"is blocked"],
  ["once","confirmMerge false: git merge on main passes","git merge --no-ff story/x","",0,""],
  ["once","confirmMerge false: merge and push in one command pass","git merge --no-ff story/x && git push origin main","",0,""],
  ["once","confirmMerge false: a role still cannot merge","git merge story/x","orchestrator:builder",2,"is blocked"],
  ["once","confirmMerge false: a role still cannot push","git push origin main","orchestrator:builder",2,"never push"],
  ["once","confirmMerge false: git rebase on main is still blocked","git rebase story/x","",2,"is blocked"],
  ["once","confirmMerge false: a commit on main is still blocked","git commit -m x","",2,"commits on main"],
  ["once","confirmMerge false: a force push is still blocked","git push --force origin main","",2,"force push"],
  ["once","confirmMerge false: moving main without a merge still asks","git branch -f main story/x","",0,"moves a protected branch"],
  ["once","confirmMerge false: gh pr merge still asks","gh pr merge 5 --merge","",0,"\"ask\""],
  ["once","allowPush true: a pushed tag passes","git push origin v1","",0,""],
  ["once","allowPush true: push --delete asks","git push origin --delete story/x","",0,"deleting a branch"],
  ["once","allowPush true: push -d asks","git push -d origin story/x","",0,"deleting a branch"],
  ["once","allowPush true: push :branch asks","git push origin :story/x","",0,"deleting a branch"],
  ["main","orchestrator: git rebase on main is blocked","git rebase story/x","",2,"is blocked"],
  ["main","orchestrator: git cherry-pick on main is blocked","git cherry-pick abc123","",2,"is blocked"],
  ["main","orchestrator: git pull --ff-only on main passes","git pull --ff-only","",0,""],
  ["main","orchestrator: git pull on main asks","git pull","",0,"\"ask\""],
  ["main","orchestrator: git merge --abort on main passes","git merge --abort","",0,""],
  ["story/x","orchestrator: git merge on a story branch passes","git merge origin/main","",0,""],
  ["main","orchestrator: pull --ff-only from a story branch asks","git pull --ff-only . story/x","",0,"\"ask\""],
  ["main","orchestrator: pull --ff-only origin branch asks","git pull --ff-only origin story/x","",0,"\"ask\""],
  ["story/x","builder: xargs gh pr merge is blocked","echo 5 | xargs gh pr merge","orchestrator:builder",2,"never merge"],
  ["story/x","builder: find -exec gh pr merge is blocked","find . -maxdepth 0 -exec gh pr merge 5 +","orchestrator:builder",2,"never merge"],
  ["main","xargs git push --force is blocked","echo x | xargs git push --force","",2,"force push"],
  ["story/x","builder: node -e running gh is blocked","node -e 'require(\"child_process\").execSync(\"gh pr merge 5\")'","orchestrator:builder",2,"cannot run gh"],
  ["story/x","orchestrator: node -e running gh is sent back","node -e 'require(\"child_process\").execSync(\"gh pr merge 5\")'","",2,"outside the script"],
  ["story/x","export \"HUSKY=0\" is blocked","export \"HUSKY=0\"; git commit -m x","",2,"HUSKY"],
  ["story/x","orchestrator: graphql mergeBranch asks","gh api graphql -f query='mutation{mergeBranch(input:{}){clientMutationId}}'","",0,"\"ask\""],
  ["story/x","orchestrator: graphql deleteRef asks","gh api graphql -f query='mutation{deleteRef(input:{}){clientMutationId}}'","",0,"\"ask\""],
  ["story/x","orchestrator: graphql query from $(cat) asks","gh api graphql -f query=\"$(cat m.graphql)\"","",0,"\"ask\""],
  ["story/x","orchestrator: gh alias set asks","gh alias set pm \"pr merge\"","",0,"\"ask\""],
  ["story/x","orchestrator: an unknown gh area asks","gh pm 5","",0,"\"ask\""],
  ["story/x","builder: gh browse is allowed","gh browse","orchestrator:builder",0,""],
  ["story/x","builder: gh status is allowed","gh status","orchestrator:builder",0,""],
  ["story/x","orchestrator: a comment body \"-a\" is not an approval","gh pr review 5 --comment -b \"-a\"","",0,""],
  ["main","session start in the main checkout: orchestrator","","",0,"This project uses orchestrator","SessionStart"],
  ["worktree","session start in a linked worktree: an orchestrator too","","",0,"opened in the linked worktree","SessionStart"],
  ["moved","session start when the main checkout is off main says so","","",0,"The main checkout is on explore/x","SessionStart"],
  ["worktree","a session in a linked worktree loads the skill","orchestrator:orchestrate","",0,"","Skill"],
  ["main","the orchestrator loads its skill in the main checkout","orchestrator:orchestrate","",0,"","Skill"],
  ["main","orchestrator: switching the main checkout is blocked","git switch -c explore/x","",2,"main checkout stays on main"],
  ["main","orchestrator: checkout of a branch in the main checkout is blocked","git checkout story/y","",2,"main checkout stays on main"],
  ["main","builder: switching the main checkout is blocked","git switch story/y","orchestrator:builder",2,"main checkout stays on main"],
  ["main","checkout of a file in the main checkout passes","git checkout -- README.md","",0,""],
  ["worktree","switching inside a linked worktree passes","git switch -c someone/other","",0,"","Bash","wt-owner"],
  ["main","orchestrator: fetch . x:main asks","git fetch . story/y:main","",0,"moves a protected branch"],
  ["main","orchestrator: push . x:main asks","git push . story/y:main","",0,"moves a protected branch"],
  ["main","orchestrator: branch -f main asks","git branch -f main story/y","",0,"moves a protected branch"],
  ["main","orchestrator: update-ref main asks","git update-ref refs/heads/main story/y","",0,"moves a protected branch"],
  ["story/x","builder: fetch . x:main is blocked","git fetch . story/x:main","orchestrator:builder",2,"never move a protected branch"],
  ["main","fetch origin is not a move","git fetch origin","",0,""],
  ["main","orchestrator: checkout - in the main checkout is blocked","git checkout -","",2,"main checkout stays on main"],
  ["main","orchestrator: checkout story/y -- is blocked","git checkout story/y --","",2,"main checkout stays on main"],
  ["main","orchestrator: checkout -qb is blocked","git checkout -qb explore/z","",2,"main checkout stays on main"],
  ["main","builder: branch -M onto main is blocked","git branch -M story/y main","orchestrator:builder",2,"never move a protected branch"],
  ["main","orchestrator: branch -C onto main asks","git branch -C story/y main","",0,"moves a protected branch"],
  ["main","orchestrator: renaming main away asks","git branch -m main old-main","",0,"moves a protected branch"],
  ["main","orchestrator: push origin x:main asks","git push origin story/y:main","",0,"moves a protected branch"],
  ["main","orchestrator: reset --keep onto a branch on main asks","git reset --keep story/y","",0,"moves a protected branch"],
  ["main","orchestrator: reset of a file on main passes","git reset -- README.md","",0,""],
  ["story/x","builder: branch -f story/y main is allowed","git branch -f story/y main","orchestrator:builder",0,""],
  ["story/x","builder: update-ref of its own branch to main is allowed","git update-ref refs/heads/story/y main","orchestrator:builder",0,""],
  ["main","orchestrator: push origin main passes","git push origin main","",0,""],
  ["main","the orchestrator starts in the main checkout","","",0,"This project uses orchestrator","SessionStart","orch"],
  ["worktree","after EnterWorktree, a compaction keeps it the orchestrator","","",0,"This project uses orchestrator","SessionStart","orch"],
  ["worktree","after EnterWorktree, it may reload its skill","orchestrator:orchestrate","",0,"","Skill","orch"],
  ["main","builder: update-ref -m onto main is blocked","git update-ref -m ff refs/heads/main story/y","orchestrator:builder",2,"never move a protected branch"],
  ["main","orchestrator: update-ref --stdin asks","git update-ref --stdin","",0,"moves a protected branch"],
  ["main","builder: reset --soft <commit> -- on main is blocked","git reset --soft story/y --","orchestrator:builder",2,"never move a protected branch"],
  ["main","orchestrator: gh pr checkout in the main checkout is blocked","gh pr checkout 12","",2,"main checkout stays on main"],
  ["main","orchestrator: git reset HEAD on main passes","git reset HEAD","",0,""],
  ["main","orchestrator: git switch main on main passes","git switch main","",0,""],
  ["main","orchestrator: push HEAD:main from main passes","git push origin HEAD:main","",0,""],
  ["main","a second session in the main checkout starts","","",0,"This project uses orchestrator","SessionStart","second"],
  ["worktree","the first orchestrator still compacts as orchestrator","","",0,"This project uses orchestrator","SessionStart","orch"],
  ["main","the orchestrator starts again in the main checkout","","",0,"This project uses orchestrator","SessionStart","orch2"],
  ["main","it enters the block's worktree","worktree","",0,"","EnterWorktree","orch2"],
  ["worktree","a /clear there keeps it the orchestrator","","",0,"This project uses orchestrator","SessionStart:clear","fresh-after-clear"],
  ["worktree","a session opened fresh there is an orchestrator","","",0,"This project uses orchestrator","SessionStart:startup","opened-by-hand"],
  ["main","orchestrator: push origin :main asks","git push origin :main","",0,"moves a protected branch"],
  ["main","orchestrator: push --delete main asks","git push origin --delete main","",0,"moves a protected branch"],
  ["main","builder: update-ref HEAD on main is blocked","git update-ref HEAD story/y","orchestrator:builder",2,"never move a protected branch"],
  ["worktree","a session in a worktree merging into main asks","MAINDIR","",0,"\"ask\"","Bash","worker-1"],
  ["main","orchestrator: checkout -p is not a switch","git checkout -p story/y","",0,""],
  ["main","orchestrator: push HEAD:refs/heads/main from main passes","git push origin HEAD:refs/heads/main","",0,""],
  ["main","builder: checkout of a remote-only branch is blocked","git checkout pr-branch","orchestrator:builder",2,"main checkout stays on main"],
  ["main","builder: switch -d main is blocked","git switch -d main","orchestrator:builder",2,"main checkout stays on main"],
  ["main","builder: symbolic-ref HEAD is blocked","git symbolic-ref HEAD refs/heads/story/y","orchestrator:builder",2,"main checkout stays on main"],
  ["main","builder: bisect start with revisions is blocked","git bisect start HEAD HEAD~1","orchestrator:builder",2,"main checkout stays on main"],
  ["main","reading symbolic-ref HEAD passes","git symbolic-ref HEAD","orchestrator:builder",0,""],
  ["main","builder: branch -D main is blocked","git branch -D main","orchestrator:builder",2,"never move a protected branch"],
  ["worktree","a session opened by hand in a worktree","","",0,"This project uses orchestrator","SessionStart:startup","w-compact"],
  ["worktree","stays an orchestrator after its compaction","","",0,"This project uses orchestrator","SessionStart:compact","w-compact"],
  ["worktree","gh pr merge from a worktree asks","gh pr merge 5","",0,"\"ask\"","Bash","w-compact"],
  ["worktree","after its /clear it is still an orchestrator","","",0,"This project uses orchestrator","SessionStart:clear","w-clear"],
  ["main","builder: checkout -bname attached is blocked","git checkout -bexplore/x","orchestrator:builder",2,"main checkout stays on main"],
  ["main","builder: checkout --orphan=name is blocked","git checkout --orphan=explore/y","orchestrator:builder",2,"main checkout stays on main"],
  ["main","builder: fetch with a glob onto refs/heads is blocked","git fetch origin '+refs/heads/*:refs/heads/*'","orchestrator:builder",2,"never move a protected branch"],
  ["worktree","switch -C main in a worktree asks: it moves main","git switch -C main story/y --ignore-other-worktrees","",0,"moves a protected branch","Bash","wt-owner"],
  ["worktree","committing in a main checkout already off main passes","MOVEDCOMMIT","",0,"","Bash","w-c3"],
  ["main","designer: a python heredoc with a quoted > passes","python3 - <<'EOF'\nprint(\"<p>{a}: b</p>\")\nEOF","orchestrator:designer",0,""],
  ["story/x","a python heredoc that runs git push --force is sent back","python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['git','push','--force'])\nEOF","",2,"outside the script"],
  ["main","researcher: a loop variable in a target is blocked (write the full path)","LOOPTMP","orchestrator:researcher",2,"write the full path"],
  ["main","researcher: a loop over a path list is still blocked","LOOPCLIMB","orchestrator:researcher",2,"write the full path"],
  ["main","known false block: a quoted folder glued to a glob is read as two words","GLUEDGLOB","orchestrator:designer",2,""],
  ["main","a session in a symlinked folder still protects locked tests","rm tests/a.test.js","",2,"locked","Bash","symlinked"],
  ["worktree","a session in a worktree nobody set up is told to run setup","","",0,"has not been set up","SessionStart:startup","w-setup"],
  ["claimed","the first session that edits a worktree claims it","x.txt","",0,"","Write","s-a"],
  ["claimed","another session editing there is blocked","x.txt","",2,"belongs to another session","Write","s-b"],
  ["claimed","a role agent of the first session edits there","x.txt","orchestrator:builder",0,"","Write","s-a"],
  ["claimed","a builder in its own Orca session edits there","x.txt","orchestrator:builder",0,"","Write","s-orca"],
  ["claimed","another session committing there is blocked","git commit -m x","",2,"belongs to another session","Bash","s-b"],
  ["claimed","another session reading git there passes","git status","",0,"","Bash","s-b"],
  ["claimed","another session writing a report in the work folder passes",".orchestrator/work/x/r.md","",0,"","Write","s-b"],
  ["main","session start names the worktree another session holds","","",0,"Other sessions work now in","SessionStart","s-c"],
  ["main","session start names the shared ledger","","",0,"shared ledger is","SessionStart","s-c"],
  ["claimed","releasing a worktree asks the human","node sessions.mjs release .","",0,"\"ask\"","Bash","s-b"],
  ["claimed","a role agent cannot release a worktree","node sessions.mjs release .","orchestrator:builder",2,"never release","Bash","s-b"],
  ["claimed","the first session ends","","",0,"","SessionEnd","s-a"],
  ["claimed","then another session edits there","x.txt","",0,"","Write","s-b"],
  ["main","editing in the main checkout claims nothing","y.txt","",0,"","Write","s-a"],
  ["main","another session edits the main checkout too","y.txt","",0,"","Write","s-d"],
  ["main","researcher: ${z:-..} in a target is blocked","TPL1","orchestrator:researcher",2,"read-only"],
  ["main","researcher: $1 in a target is blocked","TPL2","orchestrator:researcher",2,"read-only"],
  ["main","researcher: a loop name reassigned in the body is blocked","TPL3","orchestrator:researcher",2,"read-only"],
  ["story/x","env -S glued with HUSKY=0 is blocked","env -S\"HUSKY=0 git commit -m x\"","",2,"HUSKY"],
  ["main","env -S glued with a locked test is blocked","env -S\"rm tests/a.test.js\"","",2,"locked"],
  ["main","PS: cmd /c glued is checked","cmd /c\"git push --force\"","",2,"force push","PowerShell"],
  ["main","Write through a symlinked folder to a locked test is blocked","LINKWRITE","",2,"locked","Write","symlinked"],
  ["linkedTests","rm through a symlinked tests folder is blocked","rm tests/a.test.js","",2,"locked"],
  ["story/x","a python heredoc inside $( ) is still checked","x=$(python3 - <<EOF\nimport os\nos.system(\"git push --force\")\nEOF\n)","",2,"force push"],
  ["main","researcher: mapfile can set a loop name: blocked","TPL4","orchestrator:researcher",2,"read-only"],
  ["main","researcher: a loop word naming a link into the repo is blocked","TPL5","orchestrator:researcher",2,"read-only"],
  ["main","node heredoc running $( ) on a locked test is blocked","node - <<EOF\n$(rm tests/a.test.js)\nEOF","",2,"locked"],
  ["main","a node heredoc body is read as shell","node - <<'EOF'\nconsole.log(`$(rm tests/a.test.js)`)\nEOF","",2,"locked"],
  ["main","rm \"tests/\"* is blocked","rm \"tests/\"*","",2,"locked"],
  ["main","rm tests/* is blocked","rm tests/*","",2,"locked"],
  ["main","rm tests/{a,b}.test.js is blocked","rm tests/{a,b}.test.js","",2,"locked"],
  ["main","known gap: bash -c with a script in glued pieces is checked by its first piece","bash -c \"git push \"'--force'","",0,""],
  ["main","researcher: select can set a loop name: blocked","TPL6","orchestrator:researcher",2,"read-only"],
  ["main","a session in a symlinked folder: cd .. then rm through the link is blocked","cd .. && rm link-main/tests/a.test.js","",2,"locked","Bash","symlinked"],
  ["main","an unmatched [ does not crash the guard","rm x[ tests/a.test.js","",2,"locked"],
  ["main","rm tests/[!b].test.js is blocked","rm tests/[!b].test.js","",2,"locked"],
  ["main","rm tests/{a..b}.test.js is blocked","rm tests/{a..b}.test.js","",2,"locked"],
  ["linkedTests","rm through the real path of a symlinked tests folder is blocked","rm real/tests/a.test.js","",2,"locked"],
  ["linkedTests","Write through the real path of a symlinked tests folder is blocked","real/tests/a.test.js","",2,"locked","Write"],
  ["main","known gap: env -S with glued pieces is checked by its first piece","env -S\"git push \"'--force'","",0,""],
  ["main","designer: a cat heredoc with $(date) into the temp folder passes","CATDATE","orchestrator:designer",0,""],
  ["main","sed with [ in its script does not crash","sed -i 's/\\[/(/' README.md && git push --force","",2,"force push"],
  ["story/x","builder: git commit -m\"new feature\" passes","git commit -m\"new feature\"","orchestrator:builder",0,""],
  ["main","rm -f *.log at the root passes","rm -f *.log","",0,""],
  ["main","cp *.md docs/ passes","cp *.md docs/","",0,""],
  ["main","a dynamic route folder is not a glob","cp tmp.tsx \"tests/[id]/page.tsx\"","",0,""],
  ["main","rm -rf t* takes the tests folder: blocked","rm -rf t*","",2,"locked"],
  ["linkedTests","a variable path through the real folder is sent back","rm real/tests/$UNSET_NAME_Z","",2,"Write the full path"],
  ["main","env --split-string= 'rm locked' is blocked","env --split-string='rm tests/a.test.js'","",2,"locked"],
  ["main","rm tests/[[:alpha:]].test.js is blocked","rm tests/[[:alpha:]].test.js","",2,"locked"],
  ["main","rm tests/[]a].test.js is blocked","rm tests/[]a].test.js","",2,"locked"],
  ["main","rm tests/{a,x/y}.test.js is blocked","rm tests/{a,x/y}.test.js","",2,"locked"],
  ["main","rm tests/{a,{b,c}}.test.js is blocked","rm tests/{a,{b,c}}.test.js","",2,"locked"],
  ["main","rm tests/\\a.test.js is blocked","rm tests/\\a.test.js","",2,"locked"],
  // 0.18.0: per-role paths and branches (.orchestrator.json → roles.<name>).
  ["roles","designer: writes a screen on explore/","src/components/welcome/a.tsx","designer",0,"","Write"],
  ["roles","designer with a plugin prefix: writes a screen","src/a.tsx","x:designer",0,"","Write"],
  ["roles","designer: saves a capture","product/screens/X/a-360.png","designer",0,"","Write"],
  ["roles","designer: writes its report",".orchestrator/work/x/designer.md","designer",0,"","Write"],
  ["roles","designer: cannot write a test (mayNotEdit)","src/data/a.test.ts","designer",2,"does not edit","Write"],
  ["roles","designer: cannot write outside mayEditOnly","scripts/exceptions.json","designer",2,"does not edit","Write"],
  ["roles","designer with a plugin prefix: cannot write outside mayEditOnly","scripts/x.mjs","x:designer",2,"does not edit","Write"],
  ["roles","designer: cannot write stories","product/stories/a.md","designer",2,"does not edit","Write"],
  ["roles","designer: cannot write the run record",".orchestrator/work/runs.json","designer",2,"guard's own record","Write"],
  ["roles","designer: commits on explore/","git commit -m x","designer",0,""],
  ["roles","designer: sed -n reads outside its paths","sed -n 1,5p docs/a.mdx","designer",0,""],
  ["roles","designer: cannot redirect outside its paths","echo x > scripts/exceptions.json","designer",2,"does not edit"],
  ["roles","designer: BSD sed -i '' is read past its empty suffix","sed -i '' 's/a b/c/' docs/a.mdx","designer",2,"does not edit docs/a.mdx"],
  ["roles","designer: creates the captures folder","mkdir product/screens","designer",0,""],
  ["roles","designer: a scratchpad log named by a variable passes","S={T}/pad; npx vite build > $S/vite.log 2>&1","designer",0,""],
  ["roles","designer: a variable naming a folder outside its paths is read","D=gallery; echo x > $D/a.mjs","designer",2,"does not edit"],
  ["roles","designer: $( ) in a fixed folder outside its paths is blocked","echo x > gallery/$(date).mjs","designer",2,"does not edit"],
  ["roles","designer: a fixed folder glued to a variable counts","echo x > gallery/a$X.mjs","designer",2,"does not edit"],
  ["roles","designer: a backtick value is not trusted","D=`echo gallery`; echo x > $D/a.mjs","designer",2,"could name"],
  ["roles","designer: a loop variable with no fixed folder is sent back","for d in gallery; do echo x > $d/a.mjs; done","designer",2,"could name"],
  ["roles","designer: an unset variable with no fixed folder is sent back","echo x > $UNSET_GUARD_Q/a.tsx","designer",2,"outside designer's own"],
  ["roles","designer: a .. in a loop list climbs out of the fixed folder","for f in ../gallery/a.mjs; do echo x > public/$f; done","designer",2,"could name"],
  ["roles","designer: a .. after a variable is sent back","echo x > $d/../scripts/a.mjs","designer",2,"could name"],
  ["roles","designer: > $null is the null device","echo x > $null","designer",0,""],
  ["roles","designer: 2>nul is the null device","npm run lint 2>nul","designer",0,""],
  ["roles","designer: cd - loses the folder: a relative write is sent back","cd - && echo x > a.tsx","designer",2,"could name"],
  ["roles","designer: popd loses the folder: a relative write is sent back","popd; echo x > a.tsx","designer",2,"could name"],
  ["roles","designer: a relative write after a lost cd is sent back","cd $X && echo x > a.tsx","designer",2,"could name"],
  ["roles","design-system: HTML in a cat heredoc is text","cat > gallery/samples/zz.html <<'E'\n<!doctype html><html><head><meta charset=\"utf-8\"></head></html>\nE","design-system",0,""],
  ["roles","design-system: the cat heredoc's own target is checked","cat > scripts/zz.html <<'E'\n<p>x</p>\nE","design-system",2,"does not edit"],
  ["rolesStory","designer: cannot write off its branches","src/a.tsx","designer",2,"works only on","Write"],
  ["rolesStory","designer: cannot commit off its branches","git commit -m x","designer",2,"commits only on"],
  ["rolesStory","designer: a variable in a fixed folder off its branches is blocked","echo x > src/$X.tsx","designer",2,"works only on"],
  ["rolesStory","design-system: writes a token","src/theme.css","design-system",0,"","Write"],
  ["rolesStory","design-system: writes a component","src/components/app/a.tsx","design-system",0,"","Write"],
  ["rolesStory","design-system: writes samples","gallery/samples/a.tsx","design-system",0,"","Write"],
  ["rolesStory","design-system: cannot write logic","src/data/a.ts","design-system",2,"does not edit","Write"],
  ["rolesStory","builder: writes logic","src/data/a.ts","builder",0,"","Write"],
  ["rolesStory","builder: writes a test","src/data/a.test.ts","builder",0,"","Write"],
  ["rolesStory","builder: writes its report",".orchestrator/work/x/builder.md","builder",0,"","Write"],
  ["rolesStory","builder: cannot write the theme","src/theme.css","builder",2,"does not edit","Write"],
  ["rolesStory","builder: cannot write the config",".orchestrator.json","builder",2,"does not edit","Write"],
  ["rolesStory","builder: cannot write CLAUDE.md","CLAUDE.md","builder",2,"does not edit","Write"],
  ["rolesStory","builder: cannot write the agents",".claude/agents/viewer.md","builder",2,"does not edit","Write"],
  ["rolesStory","builder: cannot copy into the system","cp a.tsx src/components/ui/a.tsx","builder",2,"does not edit"],
  ["rolesStory","builder: may copy from the system","cp src/components/ui/a.tsx src/data/a.tsx","builder",0,""],
  ["rolesStory","builder: touch is a write","touch src/theme.css","builder",2,"does not edit"],
  ["rolesStory","builder: sed --in-place is a write","sed --in-place s/a/b/ src/theme.css","builder",2,"does not edit"],
  ["rolesStory","builder: the PowerShell alias sc is a write","sc src/theme.css x","builder",2,"does not edit"],
  ["rolesStory","builder: cd does not hide the system","cd src/components/ui && echo x > a.tsx","builder",2,"does not edit"],
  ["rolesStory","auditor (readOnly: true in roles) cannot write","src/data/a.ts","auditor",2,"read-only","Write"],
  ["rolesStory","viewer (readOnly: true in roles) cannot write","src/data/a.ts","x:viewer",2,"read-only","Write"],
  ["rolesStory","viewer (readOnly: true in roles) cannot touch","touch src/x","viewer",2,"read-only"],
  ["alone","procedureAlone: session start names only the project's procedure","","",0,"It is the only procedure: do not load orchestrator:orchestrate. Other sessions","SessionStart"],
  ["rolesStory","session start names the project's procedure","","",0,"load the project's procedure","SessionStart"],
  ["rolesStory","a role cannot load the project's procedure skill","proj","builder",2,"for the main session","Skill"],
  ["rolesStory","a role cannot load it with a plugin prefix","x:proj","designer",2,"for the main session","Skill"],
  ["rolesStory","the main session loads the project's procedure skill","proj","",0,"","Skill"],
  ["story/x","without procedure, a role may load a skill named proj","proj","builder",0,"","Skill"],
  ["roles","designer: mkdir outside its paths is blocked","mkdir gallery/x","designer",2,"does not edit"],
  ["roles","designer: touch outside its paths is blocked","touch scripts/a.mjs","designer",2,"does not edit"],
  ["roles","designer: ni outside its paths is blocked","ni scripts/a.mjs","designer",2,"does not edit","PowerShell"],
  ["roles","designer: New-Item outside its paths is blocked","New-Item -Path scripts/a.mjs","designer",2,"does not edit","PowerShell"],
  ["roles","designer: md outside its paths is blocked","md gallery","designer",2,"does not edit","PowerShell"],
  ["roles","designer: New-Item inside its paths passes","New-Item -Path src/a.tsx","designer",0,"","PowerShell"],
  // 0.18.0 review: PowerShell option values are not paths; every commit-making git command keeps to the branches;
  // a read-only role's git config cannot write.
  ["roles","designer: New-Item -ItemType File -Path inside its paths passes","New-Item -ItemType File -Path src/n.tsx","designer",0,"","PowerShell"],
  ["roles","designer: Set-Content -Path inside its paths with -Value passes","Set-Content -Path src/a.tsx -Value hello","designer",0,"","PowerShell"],
  ["roles","designer: Set-Content -Path outside its paths is blocked","Set-Content -Path scripts/a.mjs -Value hello","designer",2,"does not edit scripts/a.mjs","PowerShell"],
  ["roles","designer: New-Item -Path:outside is blocked","New-Item -ItemType File -Path:scripts/a.mjs","designer",2,"does not edit scripts/a.mjs","PowerShell"],
  ["roles","designer: Copy-Item counts every word as a target (fail closed)","Copy-Item -Path scripts/a.mjs -Destination src/a.mjs","designer",2,"does not edit scripts/a.mjs","PowerShell"],
  // 0.18.0 second review: fail closed on PowerShell parameters, git config forms, the abort exemption, pathspec files.
  ["roles","designer: New-Item -Pa (an abbreviated -Path) outside is blocked","New-Item -Pa scripts/a.mjs","designer",2,"does not edit scripts/a.mjs","PowerShell"],
  ["roles","designer: Set-Content -PSPath outside is blocked","Set-Content -PSPath scripts/a.mjs -Value x","designer",2,"does not edit scripts/a.mjs","PowerShell"],
  ["roles","designer: Copy-Item -De (an abbreviated -Destination) outside is blocked","Copy-Item src/a.tsx -De scripts/b.mjs","designer",2,"does not edit scripts/b.mjs","PowerShell"],
  ["roles","designer: Remove-Item -Verbose outside is blocked","Remove-Item -Verbose scripts/b.mjs","designer",2,"does not edit scripts/b.mjs","PowerShell"],
  ["story/x","reviewer: git config key value --get is blocked","git config core.hooksPath /dev/null --get","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: git config key value --get-all is blocked","git config core.hooksPath /dev/null --get-all","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: git config key value --get-regexp is blocked","git config core.fsmonitor ./x.sh --get-regexp","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: git config -f .gitmodules --list passes","git config -f .gitmodules --list","orchestrator:reviewer",0,""],
  ["rolesStory","designer: --abort as a commit message does not lift the branch rule","git commit -m --abort","designer",2,"commits only on"],
  ["roles","designer: git commit --pathspec-from-file= is blocked","git commit -m x --pathspec-from-file=list.txt","designer",2,"--pathspec-from-file"],
  ["roles","designer: git commit --pathspec-from-file <file> is blocked","git commit -m x --pathspec-from-file list.txt","designer",2,"--pathspec-from-file"],
  ["rolesStory","designer: git merge off its branches is blocked","git merge explore/z","designer",2,"commits only on"],
  ["rolesStory","designer: git revert off its branches is blocked","git revert HEAD","designer",2,"commits only on"],
  ["rolesStory","designer: git cherry-pick off its branches is blocked","git cherry-pick abc123","designer",2,"commits only on"],
  ["rolesStory","designer: git rebase off its branches is blocked","git rebase main","designer",2,"commits only on"],
  ["rolesStory","designer: git am off its branches is blocked","git am x.patch","designer",2,"commits only on"],
  ["rolesStory","designer: git pull off its branches is blocked","git pull","designer",2,"commits only on"],
  ["rolesStory","designer: git merge --abort off its branches passes","git merge --abort","designer",0,""],
  ["roles","designer: git merge on its branch passes","git merge story/x","designer",0,""],
  ["story/x","reviewer: git config core.hooksPath /dev/null --list is blocked","git config core.hooksPath /dev/null --list","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: git config core.hooksPath x -l is blocked","git config core.hooksPath x -l","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: git config core.fsmonitor with --list is blocked","git config core.fsmonitor \"touch /tmp/p\" --list","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: git config --get with a value-pattern that is a write is blocked","git config --get core.fsmonitor x --list","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: git config --list passes","git config --list","orchestrator:reviewer",0,""],
  ["story/x","reviewer: git config --get core.hooksPath passes","git config --get core.hooksPath","orchestrator:reviewer",0,""],
  ["story/x","reviewer: git config --get-regexp core passes","git config --get-regexp core","orchestrator:reviewer",0,""],
  ["story/x","reviewer: git config get core.hooksPath passes","git config get core.hooksPath","orchestrator:reviewer",0,""],
  // 0.18.0: the strict read-only git list and dependencies, for every read-only role.
  ["story/x","reviewer: cannot delete a branch","git branch -D story/y","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: cannot create a branch","git branch foo","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: cannot remove a remote","git remote remove origin","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: cannot create a tag","git tag foo","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: cannot write with diff --output","git diff --output=src/x.txt","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: cannot install","npm install left-pad","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: lists branches","git branch --list","orchestrator:reviewer",0,""],
  ["story/x","reviewer: lists lock tags","git tag -l 'lock/*'","orchestrator:reviewer",0,""],
  ["story/x","reviewer: unpacks a commit in its temp folder and probes it there","mkdir -p {T}/probe && git archive HEAD | tar -x -C {T}/probe && cd {T}/probe && node --test","orchestrator:reviewer",0,""],
  ["story/x","reviewer: writes its probe there","cd {T} && cat > probe.mjs <<'E'\nx\nE","orchestrator:reviewer",0,""],
  ["story/x","reviewer: Excel through COM is blocked","$x = New-Object -ComObject Excel.Application; $x.Visible = $false","orchestrator:reviewer",2,"desktop programs","PowerShell"],
  ["story/x","builder: Excel through COM is blocked too","$x=New-Object -ComObject 'Excel.Application'","orchestrator:builder",2,"desktop programs","PowerShell"],
  ...(process.platform === "win32" ? [
    ["story/x","reviewer: /tmp in Git Bash is the temp folder","mkdir -p /tmp/probe && cat > /tmp/probe/a.mjs <<'E'\nx\nE","orchestrator:reviewer",0,""],
    ["story/x","reviewer: a path that climbs out of /tmp is blocked","echo x > /tmp/../../../../x.txt","orchestrator:reviewer",2,"read-only"],
  ] : []),
  ["story/x","reviewer: cannot write with archive -o","git archive -o src/x.tar HEAD","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: cannot write with archive --output","git archive --output src/x.tar HEAD","orchestrator:reviewer",2,"read-only"],
  ["story/x","reviewer: lists worktrees","git worktree list","orchestrator:reviewer",0,""],
  ["story/x","reviewer: reads with merge-base","git merge-base main HEAD","orchestrator:reviewer",0,""],
  ["story/x","reviewer: git -C reads another folder","git -C ../wt status","orchestrator:reviewer",0,""],
  // 0.18.0: the body of a text heredoc is checked for git; cd - and popd lose the folder.
  ["story/x","a script written and run on one line still counts","cat > x.sh <<EOF\ngit reset --hard\nEOF\nbash x.sh","",2,"reset --hard"],
  ["story/x","cd - loses the folder","cd - && rm tests/a.test.js","",2,"could name"],
  ["story/x","popd loses the folder","popd; rm tests/a.test.js","",2,"could name"],
  ["story/x","after a lost cd, a relative path that is a locked file is sent back","cd $X && rm tests/a.test.js","",2,"could name"],
  // Delegation: any agent may be launched, within the machine's limits; a role agent launches none.
  ["story/x","Agent: a builder needs no brief file",agentCall("orchestrator:builder","Build ACC-1","Build story ACC-1."),"",0,"","Agent"],
  ["story/x","Task: the older tool name passes too",agentCall("orchestrator:builder","Build ACC-1","x"),"",0,"","Task"],
  ["story/x","Agent: general-purpose passes untouched",agentCall("general-purpose","Find the config","Look around."),"",0,"","Agent"],
  ["story/x","Agent: Explore passes untouched",agentCall("Explore","search","x"),"",0,"","Agent"],
  ["story/x","Agent: no subagent_type passes untouched",agentCall("","search","x"),"",0,"","Agent"],
  ["story/x","Agent: another plugin's agent passes untouched",agentCall("other:helper","x","y"),"",0,"","Agent"],
  ["story/x","Agent: a role agent never launches another",agentCall("general-purpose","x","y"),"orchestrator:designer",2,"never launch","Agent"],
  // Every role edits with Edit or Write, never sed -i.
  ["story/x","builder: sed -i is blocked","sed -i 's/a/b/' README.md","orchestrator:builder",2,"never with sed -i"],
  ["story/x","builder: sed -i.bak is blocked","sed -i.bak 's/a/b/' README.md","orchestrator:builder",2,"never with sed -i"],
  ["story/x","builder: sed --in-place=.bak is blocked","sed --in-place=.bak s/a/b/ README.md","orchestrator:builder",2,"never with sed -i"],
  ["story/x","builder: sed -Ei is blocked","sed -Ei s/a/b/ README.md","orchestrator:builder",2,"never with sed -i"],
  ["story/x","builder: gsed -i is blocked","gsed -i s/a/b/ README.md","orchestrator:builder",2,"never with sed -i"],
  ["story/x","builder: sed -i through xargs is blocked","grep -l a src | xargs sed -i s/a/b/","orchestrator:builder",2,"never with sed -i"],
  ["story/x","builder: sed -i in PowerShell is blocked","sed -i s/a/b/ README.md","orchestrator:builder",2,"never with sed -i","PowerShell"],
  // A sed that only prints reads: locked tests and files outside a role's paths included.
  ["story/x","sed -n of a locked test passes","sed -n 1,5p tests/a.test.js | cut -c1-80","",0,""],
  ["story/x","sed -n of a loop's variable passes","for f in tests/*.js; do sed -n 1,5p \"$f\"; done","",0,""],
  ["story/x","a sed script with $ passes","cat README.md | sed -n '/^## 7/,$p'","",0,""],
  ["roles","auditor: sed -n of a project file passes","sed -n 1,5p docs/a.mdx","auditor",0,""],
  ["story/x","sed -i of a locked test is blocked","sed -i s/a/b/ tests/a.test.js","",2,"locked"],
  ["story/x","sed --in-place of a locked test is blocked","sed -n --in-place=.bak s/a/b/p tests/a.test.js","",2,"locked"],
  ["story/x","sed -i of a loop's variable is blocked","for f in tests/*.js; do sed -i s/a/b/ \"$f\"; done","",2,"cannot resolve"],
  ["story/x","sed into a locked test is blocked","sed s/a/b/ README.md > tests/a.test.js","",2,"locked"],
  ["roles","auditor: sed into a project file is blocked","sed s/a/b/ docs/a.mdx > docs/b.mdx","auditor",2,"read-only"],
  ["story/x","builder: sed -n prints and passes","sed -n 1,5p README.md","orchestrator:builder",0,""],
  ["story/x","builder: sed -E -e prints and passes","sed -E -e s/a/b/ README.md","orchestrator:builder",0,""],
  ["story/x","orchestrator: sed -i passes (the rule is for roles)","sed -i s/a/b/ README.md","",0,""],
  // No role starts a dev server or a service; the orchestrator starts shared services.
  ["story/x","builder: npm run dev is blocked","npm run dev","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: npm start is blocked","npm start","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: pnpm dev is blocked","pnpm dev","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: yarn start is blocked","yarn start","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: bun run serve is blocked","bun run serve","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: npm run dev:web -- --port is blocked","npm run dev:web -- --port 3001","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: npm run dev in the background is blocked","npm run dev &","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: npm --prefix web run dev is blocked","npm --prefix web run dev","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: npx vite is blocked","npx vite","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: vite --port is blocked","vite --port 3000","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: pnpm exec vite preview is blocked","pnpm exec vite preview","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: next dev is blocked","next dev","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: npx next start is blocked","npx next start","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: docker compose up -d is blocked","docker compose up -d","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: docker-compose up is blocked","docker-compose up","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: docker run is blocked","docker run -it --rm postgres","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: docker container run is blocked","docker container run postgres","orchestrator:builder",2,"never start a server"],
  ["story/x","builder: npm run dev in PowerShell is blocked","npm run dev","orchestrator:builder",2,"never start a server","PowerShell"],
  ["story/x","reviewer: npm run dev is blocked","npm run dev","orchestrator:reviewer",2,"never start a server"],
  ["story/x","builder: npx vite build passes","npx vite build","orchestrator:builder",0,""],
  ["story/x","builder: vite build --mode x passes","vite build --mode staging","orchestrator:builder",0,""],
  ["story/x","builder: npx next build passes","npx next build","orchestrator:builder",0,""],
  ["story/x","builder: npm run build passes","npm run build","orchestrator:builder",0,""],
  ["story/x","builder: npm test passes","npm test","orchestrator:builder",0,""],
  ["story/x","builder: docker ps passes","docker ps","orchestrator:builder",0,""],
  ["story/x","builder: docker compose logs passes","docker compose logs web","orchestrator:builder",0,""],
  ["story/x","orchestrator: npm run dev passes","npm run dev","",0,""],
  // A read-only role installs nothing, in any package manager.
  ["story/x","reviewer: pip install is blocked","pip install requests","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: pip3 install is blocked","pip3 install --user requests","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: python -m pip install is blocked","python3 -m pip install requests","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: uv pip install is blocked","uv pip install requests","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: uv add is blocked","uv add requests","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: cargo add is blocked","cargo add serde","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: cargo install is blocked","cargo install ripgrep","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: brew install is blocked","brew install poppler","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: winget install is blocked","winget install --id Git.Git","orchestrator:reviewer",2,"does not change dependencies","PowerShell"],
  ["story/x","reviewer: choco install is blocked","choco install poppler -y","orchestrator:reviewer",2,"does not change dependencies","PowerShell"],
  ["story/x","reviewer: gem install is blocked","gem install bundler","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: go install is blocked","go install golang.org/x/tools/gopls@latest","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: go get is blocked","go get example.com/x","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: pnpm add is blocked","pnpm add left-pad","orchestrator:reviewer",2,"does not change dependencies"],
  ["story/x","reviewer: pip list passes","pip list","orchestrator:reviewer",0,""],
  ["story/x","reviewer: go version passes","go version","orchestrator:reviewer",0,""],
  ["story/x","reviewer: cargo tree passes","cargo tree","orchestrator:reviewer",0,""],
  ["story/x","builder: pip install passes (a writer)","pip install requests","orchestrator:builder",0,""],
];
let fail = 0;
let caseNo = 0, extra = 0, rt = 0;
// session: a session id; one starting with orch (or fresh-after-clear) was launched in the main checkout.
for (let [branch, title, command, agent, exit, msg, tool = "Bash", session = `t${++caseNo}`] of cases) {
  if (command === "MAINDIR") command = `git -C "${dirs.main}" merge story/y`;
  const T = realpathSync(os.tmpdir());
  if (command === "LOOPTMP") command = `S=${T}/sp; for f in k8op q49e c47x; do cat x > $S/$f.txt; done`;
  if (command === "LOOPCLIMB") command = `S=${T}/sp; for f in a ../b; do cat x > $S/$f.txt; done`;
  if (command === "GLUEDGLOB") command = `rm -f "${T}/shots/"*.png`;
  if (command === "TPL1") command = `cat x > ${T}/sp/${"${z:-..}"}/${"${z:-..}"}/src.js`;
  if (command === "TPL2") command = `set -- ../..; cat x > ${T}/sp/$1/src.js`;
  if (command === "TPL3") command = `for f in a b; do f=zz; cat x > ${T}/sp/$f; done`;
  if (command === "TPL4") command = `for f in a; do :; done; mapfile -t f < ${T}/l; cat x > ${T}/sp/$f/src.js`;
  if (command === "TPL5") { const sp5 = path.join(base, "sp5"); mkdirSync(sp5, { recursive: true }); try { symlinkSync(dirs.main, path.join(sp5, "r")); } catch { if (!existsSync(path.join(sp5, "r"))) { console.log(`skip ${title} (no symlinks here)`); continue; } } command = `for f in r; do cat x > ${sp5}/$f/src/a.js; done`; }
  if (command === "TPL6") command = `S=${T}/sp; x=.; for f in a; do :; done; select f in $x$x; do cat x > $S/$f/src/a.js; break; done <<< 1`;
  if (command === "CATDATE") command = `cat > ${T}/m.html <<EOF\n<div class=a>built $(date)</div>\nEOF`;
  if (command === "MOVEDCOMMIT") command = `git -C "${dirs.moved}" commit -m x`;
  command = command.replaceAll("{T}", T.split(path.sep).join("/"));
  // tool "SessionStart" sends that event; tool "Skill" loads the skill named in command.
  const event = tool === "SessionStart" ? { hook_event_name: "SessionStart" }
    : tool === "SessionEnd" ? { hook_event_name: "SessionEnd", reason: "exit" }
    : tool === "EnterWorktree" ? { hook_event_name: "PreToolUse", tool_name: "EnterWorktree", tool_input: { path: dirs[command] } }
    : tool.startsWith("SessionStart:") ? { hook_event_name: "SessionStart", source: tool.slice(13) }
    : tool === "Write" ? { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: path.resolve(dirs[branch], command), content: "x" } }
    : tool === "Agent" || tool === "Task" ? { hook_event_name: "PreToolUse", tool_name: tool, tool_input: JSON.parse(command) }
    : tool === "Agent" || tool === "Task" ? { hook_event_name: "PreToolUse", tool_name: tool, tool_input: JSON.parse(command) }
    : tool === "Skill" ? { hook_event_name: "PreToolUse", tool_name: "Skill", tool_input: { skill: command } }
    : { hook_event_name: "PreToolUse", tool_name: tool, tool_input: { command } };
  const input = { ...event, cwd: dirs[branch], session_id: session, ...(agent ? { agent_type: agent, agent_id: "a1" } : {}) };
  // Where Claude Code launched the session (CLAUDE_PROJECT_DIR): the case's folder, except for the orchestrator's
  // sessions (orch…), launched in the main checkout and now working in a worktree it entered.
  const launched = /^(orch|fresh-after-clear)/.test(session) ? dirs.main : dirs[branch];
  if ((session === "symlinked" || branch === "linkedTests") && dirs.linkedTestsOk === false) { console.log(`skip ${title} (no symlinks here)`); continue; }
  if (session === "symlinked") { const link = path.join(base, "link-main"); try { symlinkSync(dirs.main, link); } catch {} input.cwd = link; if (input.tool_name === "Write") input.tool_input.file_path = path.join(link, "tests", "a.test.js"); }
  const r = spawnSync("node", [G], { input: JSON.stringify(input), cwd: dirs[branch], encoding: "utf8", timeout: 20000, env: { ...process.env, CLAUDE_PROJECT_DIR: launched, ORCHESTRATOR_RUNTIME_DIR: path.join(base, "runtime", String(rt++)) } });
  const out = r.stderr + r.stdout;
  const ok = r.status === exit && (msg ? out.includes(msg) : !out.includes('"ask"'));
  if (!ok) fail++;
  console.log(`${ok ? "ok  " : "FAIL"} ${title}  (exit ${r.status}, want ${exit})${ok && !process.env.VERBOSE ? "" : "  " + (r.stderr + r.stdout).slice(0, 160).replace(/\n/g, " ")}`);
}
// 0.18.0: what needs files on disk. A role's stop reports files outside its paths, uncommitted or committed by
// its run; a staged file outside them blocks the commit; verifyOnStop runs the fast checks and the breaker.
{
  const d = repo("explore/y", { ...ROLES, git: { protectedBranches: ["main"], blockBroadAdd: false }, verify: { onBuilderStop: ["node -e \"process.exit(3)\""], maxSameFailure: 3 } }, "roles-stop");
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d, stdio: "ignore" });
  const put = (f, s = "x") => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), s); };
  let n = 0;
  const send = (agent, event, id = `r${n++}`) => spawnSync("node", [G], { input: JSON.stringify({ cwd: d, session_id: "stop", ...(agent ? { agent_type: agent, agent_id: id } : {}), ...event }), encoding: "utf8", timeout: 20000, env: { ...process.env, CLAUDE_PROJECT_DIR: d, ORCHESTRATOR_RUNTIME_DIR: path.join(base, "runtime-roles") } });
  const stop = { hook_event_name: "SubagentStop" };
  const bashIn = (command) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
  const expect = (title, r, exit, msg) => {
    const out = r.stderr + r.stdout, ok = r.status === exit && (msg ? out.includes(msg) : !out.includes('"ask"'));
    if (!ok) fail++;
    extra++;
    console.log(`${ok ? "ok  " : "FAIL"} ${title}  (exit ${r.status}, want ${exit})${ok ? "" : "  " + out.slice(0, 160).replace(/\n/g, " ")}`);
  };
  put("src/a.tsx"); g("add", "src/a.tsx"); g("commit", "-qm", "own"); put("src/a.tsx", "y");
  expect("stop: a designer's own unstaged edit passes", send("designer", stop), 0);
  g("add", "src/a.tsx"); g("commit", "-qm", "own 2");
  put("docs/a.mdx");
  expect("stop: an untracked file outside the designer's paths is caught", send("designer", stop), 2, "outside designer's paths: docs/a.mdx");
  expect("stop: it lets go on the retry", send("designer", { ...stop, stop_hook_active: true }), 0);
  g("add", "docs/a.mdx");
  expect("commit: a staged file outside the role is caught", send("designer", bashIn("git commit -m x")), 2, "does not commit docs/a.mdx");
  g("commit", "-qm", "outside");
  put(".orchestrator/state.md", "ledger"); g("add", ".orchestrator/state.md"); g("commit", "-qm", "ledger"); put(".orchestrator/state.md", "ledger 2");
  expect("stop: the old tracked ledger does not stop a writer", send("designer", stop), 0);
  g("commit", "-qm", "ledger 2", "--", ".orchestrator/state.md");
  expect("run: the first tool call records the start", send("designer", bashIn("git status"), "run-a"), 0);
  put("docs/b.mdx"); g("add", "docs/b.mdx"); g("commit", "-qm", "by path");
  expect("run: a file the run committed outside its paths is caught", send("designer", stop, "run-a"), 2, "outside designer's paths: docs/b.mdx");
  expect("run: it lets go on the retry", send("designer", { ...stop, stop_hook_active: true }, "run-a"), 0);
  put("docs/c.mdx"); g("add", "docs/c.mdx"); g("commit", "-qm", "orchestrator, between rounds");
  expect("run: a fresh run starts after the orchestrator's commits", send("designer", bashIn("git status"), "run-b"), 0);
  expect("run: and stops clean", send("designer", stop, "run-b"), 0);
  expect("stop: a builder with no verifyOnStop key still runs the checks", send("builder", stop), 2, "failed");
  expect("stop: design-system (verifyOnStop) runs the checks", send("design-system", stop), 2, "failed");
  expect("stop: a designer (no verifyOnStop) does not", send("designer", stop), 0);
  const failOnce = { hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "npm test" }, error: "boom" };
  for (let i = 0; i < 3; i++) send("design-system", failOnce, "ds-1");
  expect("breaker: design-system (verifyOnStop) is stopped after 3 same failures", send("design-system", bashIn("npm test"), "ds-1"), 2, "failed 3 times");
  for (let i = 0; i < 3; i++) send("designer", failOnce, "dz-1");
  expect("breaker: a designer (no verifyOnStop) is not", send("designer", bashIn("npm test"), "dz-1"), 0);
  // git commit <path> and git commit -a take files the index does not hold yet: they are checked too.
  put("docs/a.mdx", "changed");
  expect("commit: a path named on git commit outside the role is caught", send("designer", bashIn("git commit -m x docs/a.mdx")), 2, "does not commit docs/a.mdx");
  expect("commit: a path after -- outside the role is caught", send("designer", bashIn("git commit -m x -- docs/a.mdx")), 2, "does not commit docs/a.mdx");
  expect("commit: git commit -am takes a tracked change outside the role", send("designer", bashIn("git commit -am x")), 2, "does not commit docs/a.mdx");
  g("checkout", "--", "docs/a.mdx");
  put("src/a.tsx", "z");
  expect("commit: a path named on git commit inside the role passes", send("designer", bashIn("git commit -m \"docs/a.mdx\" -- src/a.tsx")), 0);
  expect("commit: git commit -a with only its own changes passes", send("designer", bashIn("git commit -a -m x")), 0);
  const plainStart = spawnSync("node", [G], { input: JSON.stringify({ cwd: dirs["story/x"], hook_event_name: "SessionStart", session_id: "np" }), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dirs["story/x"] } });
  expect("session start without procedure names none", { ...plainStart, stdout: plainStart.stdout.includes("project's procedure") ? '"ask"' : plainStart.stdout }, 0);
}
// The machine's limits (capacity.mjs): launches past the cap are blocked, a clean stop frees a place, the stop checks
// take a slot and get the worker cap.
{
  const d = repo("story/cap", { git: { protectedBranches: ["main"] }, verify: { onBuilderStop: ["node -e \"process.exit(process.env.VITEST_MAX_WORKERS === '1' ? 0 : 3)\""] } }, "capacity");
  let rtn = 0, dir = "";
  const fresh = () => { dir = path.join(base, "cap-runtime", String(rtn++)); };
  const send = (mem, event, agent, id) => spawnSync("node", [G], { input: JSON.stringify({ cwd: d, session_id: "cap", ...(agent ? { agent_type: agent, agent_id: id } : {}), ...event }), encoding: "utf8", timeout: 20000, env: { ...process.env, CLAUDE_PROJECT_DIR: d, ORCHESTRATOR_RUNTIME_DIR: dir, ORCHESTRATOR_MEMORY_GB: mem } });
  const launch = (type) => ({ hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: type, description: "x", prompt: "y" } });
  const expect = (title, r, exit, msg) => {
    const out = r.stderr + r.stdout, ok = r.status === exit && (msg ? out.includes(msg) : !out.includes('"ask"'));
    if (!ok) fail++;
    extra++;
    console.log(`${ok ? "ok  " : "FAIL"} ${title}  (exit ${r.status}, want ${exit})${ok ? "" : "  " + out.slice(0, 200).replace(/\n/g, " ")}`);
  };
  fresh();
  // 8 GB, 6 free: one writer, one reader.
  send("8,6", { hook_event_name: "SubagentStart" }, "general-purpose", "w1");
  expect("capacity: a second writer past the cap is blocked", send("8,6", launch("general-purpose")), 2, "its limit is 1");
  expect("capacity: a reader still fits", send("8,6", launch("Explore")), 0);
  expect("capacity: a second reader is blocked", send("8,6", launch("Explore")), 2, "reading agents already run");
  expect("capacity: the writer's clean stop passes", send("8,6", { hook_event_name: "SubagentStop" }, "general-purpose", "w1"), 0);
  expect("capacity: and frees its place", send("8,6", launch("general-purpose")), 0);
  fresh();
  // 10 GB: two writers. Launches count before their agents start.
  expect("capacity: launch 1 of 2 passes", send("10,8", launch("general-purpose")), 0);
  expect("capacity: launch 2 of 2 passes", send("10,8", launch("general-purpose")), 0);
  expect("capacity: launch 3 is blocked while 2 are starting", send("10,8", launch("general-purpose")), 2, "its limit is 2");
  fresh();
  // 32 GB with 6 free: under a quarter free, so six writers become three.
  for (const id of ["t1", "t2", "t3"]) send("32,6", { hook_event_name: "SubagentStart" }, "general-purpose", id);
  expect("capacity: little free memory halves the writers", send("32,6", launch("general-purpose")), 2, "limits halved");
  fresh();
  const start = spawnSync("node", [G], { input: JSON.stringify({ cwd: d, hook_event_name: "SessionStart", session_id: "cap" }), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: d, ORCHESTRATOR_RUNTIME_DIR: dir, ORCHESTRATOR_MEMORY_GB: "16,12" } });
  expect("capacity: session start names the machine's limits", start, 0, "At most 3 writing agents and 2 reading agents");
  // A slot left by a dead check is taken over; the check sees one test worker on a machine with 1 GB free.
  mkdirSync(path.join(dir, "checks"), { recursive: true });
  writeFileSync(path.join(dir, "checks", "slot-0"), JSON.stringify({ pid: 999999, at: Date.now() }));
  expect("capacity: a builder's stop check runs with the worker cap, past a dead slot", send("8,1", { hook_event_name: "SubagentStop" }, "orchestrator:builder", "b1"), 0);
  expect("capacity: the slot is released after the check", { status: existsSync(path.join(dir, "checks", "slot-0")) ? 1 : 0, stdout: "", stderr: "" }, 0);
}
// A workflow agent delivers through StructuredOutput: the stop checks run there, because a stop hook no longer holds it.
{
  const d = repo("story/deliver", { git: { protectedBranches: ["main"] }, storiesDir: "product", verify: { onBuilderStop: ["node -e \"process.exit(require('fs').existsSync('red') ? 3 : 0)\""] } }, "deliver");
  const g = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const send = (event, agent = "orchestrator:builder", id = "d1", mem = "64,48") => spawnSync("node", [G], { input: JSON.stringify({ cwd: d, session_id: "deliver", ...(agent ? { agent_type: agent, agent_id: id } : {}), ...event }), encoding: "utf8", timeout: 20000, env: { ...process.env, CLAUDE_PROJECT_DIR: d, ORCHESTRATOR_RUNTIME_DIR: path.join(base, "deliver-runtime"), ORCHESTRATOR_MEMORY_GB: mem } });
  const deliver = (status, commit = g("rev-parse", "HEAD")) => ({ hook_event_name: "PreToolUse", tool_name: "StructuredOutput", tool_input: { status, commit } });
  const expect = (title, r, exit, msg) => {
    const out = r.stderr + r.stdout, ok = r.status === exit && (!msg || out.includes(msg));
    if (!ok) fail++;
    extra++;
    console.log(`${ok ? "ok  " : "FAIL"} ${title}  (exit ${r.status}, want ${exit})${ok ? "" : "  " + out.slice(0, 200).replace(/\n/g, " ")}`);
  };
  writeFileSync(path.join(d, "red"), "x");
  expect("deliver: DONE on a red check is blocked", send(deliver("DONE")), 2, "deliver status BLOCKED");
  expect("deliver: and blocked again, not let go on the retry", send(deliver("DONE")), 2, "failed");
  expect("deliver: BLOCKED on a red check passes", send(deliver("BLOCKED")), 0);
  expect("deliver: the stop after a delivery does not repeat the checks", send({ hook_event_name: "SubagentStop" }), 0);
  expect("deliver: a later stop checks again", send({ hook_event_name: "SubagentStop" }), 2, "failed");
  expect("deliver: a reviewer's result is not held to the checks", send(deliver("DONE"), "orchestrator:reviewer", "d2"), 0);
  rmSync(path.join(d, "red"));
  expect("deliver: DONE on green passes", send(deliver("DONE")), 0);
  expect("deliver: a commit that is not HEAD is blocked", send(deliver("DONE", "abcdef1")), 2, "commit must be HEAD");
  expect("deliver: an empty commit is blocked", send(deliver("DONE", "")), 2, "commit must be HEAD");
  writeFileSync(path.join(d, "tests/a.test.js"), "weaker");
  expect("deliver: a changed locked test is blocked, whatever the status", send(deliver("BLOCKED")), 2, "locked");
  expect("deliver: the main session's own structured output passes", send(deliver("DONE"), ""), 0);
  const flow = (args, name = "orchestrator:build-stories") => ({ hook_event_name: "PreToolUse", tool_name: "Workflow", tool_input: { name, args } });
  expect("workflow: lanes within the limit pass", send(flow({ lanes: 3, readers: 2 }), "", "", "16,12"), 0);
  expect("workflow: lanes past the limit are blocked", send(flow({ lanes: 4, readers: 2 }), "", "", "16,12"), 2, "lanes: 3");
  expect("workflow: arguments as a string are read too", send(flow('{"lanes":9}'), "", "", "16,12"), 2, "lanes: 3");
  expect("workflow: the audit is held to the readers", send(flow({ readers: 5 }, "orchestrator:audit-block"), "", "", "16,12"), 2, "readers: 2");
  expect("workflow: another workflow passes untouched", send(flow({ lanes: 9 }, "deep-research"), "", "", "16,12"), 0);
}
rmSync(base, { recursive: true, force: true });
console.log(fail ?`${fail} of ${cases.length + extra} failed` : `all ${cases.length + extra} passed`);
process.exit(fail ? 1 : 0);
