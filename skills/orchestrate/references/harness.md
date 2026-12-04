# Harness

The harness decides **how** you delegate, not whether. Every judgement in the `orchestrate` skill stays the same; only the mechanism changes. The plugin runs on plain Claude Code. The Agent tool is its delegation mechanism.

## The mechanism

| | Claude Code subagent (Agent tool) |
|---|---|
| Where it runs | inside your turn, in your checkout or in its own worktree (`isolation: worktree`) |
| The human | sees the agent's name and summary, not its steps |
| Survives your compaction | no; it dies with your turn. The brief and the report files are the durable record |
| Blocking question | `NEEDS_CONTEXT` in its report → `SendMessage` to the agent id |
| Role rules in the guard | from `agent_type` |

Separate sessions run only if the human starts them. They carry no role, so each one is an orchestrator, in the main checkout or in any worktree (skill §1.1). Coordinate with them through the shared ledger, `.orchestrator/work/` and cross-session messages. A message lasts as long as its session; the branch and the files are the durable record.

## Two profiles

Pick a profile for each block of work. The work decides. Write the profile and its reason on the ledger's second line, and keep it for the whole block.

| Profile | When | Writers | Readers |
|---|---|---|---|
| **Live** | The human watches the result on localhost as it lands, or the block's stories share files | One subagent at a time, in the block's worktree, which your session entered | Subagents, in parallel |
| **Isolated** | Stories with disjoint files and parallel writers | A subagent each, with `isolation: worktree`, on its story's branch | Subagents, in your checkout |

When in doubt, choose live. A new worktree starts without dependencies or ignored files (`.env`, build output) unless `.orchestrator.json` → `worktree` sets them up, never with a dev server, and the human cannot see the work on localhost before the merge. A block of coupled UI stories ran faster live than isolated.

## Placement

- **Writers** (`builder`, a writing `copywriter`, a project role with `readOnly: false`) follow the block's profile. The branch rules of `references/git.md` apply in both.
- **Read-only roles** (`reviewer`, `researcher`, `designer`, a reviewing `copywriter`) run in your checkout. They judge what is there and write only their report.
- **A folder workspace** has no worktrees and no branches: `git.md` does not apply, and the verification commands are the only evidence. Say so in the close report.
- Pass a model only when the human named one.
- Never place a writer in a workspace whose root has no `.orchestrator.json`: it is unguarded.

## Browser

The UI check needs a browser tool. Check that one is available before you promise a UI check. Without one, skip the UI check and say so in the close report.

- **You** use the browser tool of your session (for example Claude in Chrome, or a Playwright MCP server).
- **A builder subagent** has no MCP tools. It runs the UI check only through a command-line browser the project has, such as Playwright through Bash. Otherwise you run the UI check yourself after the builder reports DONE.

Only one agent drives the browser at a time. Screenshots are the evidence, not the page snapshot.

## The guard

The guard reads a subagent's role from `agent_type`. `.orchestrator.json` → `roles.<name>.readOnly` decides whether a role writes; the plugin's roles have defaults.

The guard explains each block and each question to the human in its own message. Its full coverage is the case list in the plugin's `hooks/check-guard.mjs`. When a lesson's failure is now a case there, delete the lesson.

## Avoid

- Orca's `orchestration` skill in Claude's skills (`~/.claude/skills`). It launches workers in Orca terminals, a second way to delegate that clashes with this one (retired in 0.9.0). The plugin alone decides roles, briefs and safety; Orca is at most the place a role runs, started by the plugin's own steps. The `orca-cli` skill is fine: it only operates Orca.
- Experimental agent teams as the backbone: their plan approvals bypass the human, and teammates do not survive a resume.
- Two writers on the same files. A finding or a correction on files a writer still holds goes to that writer as an extra item (skill §6.7).
- Leaving shared services to a role: the guard blocks them in its shell. Start them yourself.
- Editing files inside a builder's worktree while it works: its `Stop` check refuses the stop until the locked files match their commit. Edit stories in your own checkout, after the builder reports. In the live profile the builder shares your worktree: leave its files alone and commit only with `git commit -- <paths>` (`references/git.md`).
- Opening a browser unless the brief or the human allows it. The `ui` key in `.orchestrator.json` is the human's permission for the UI check, and only for it.
