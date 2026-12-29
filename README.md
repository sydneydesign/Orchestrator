# Orchestrator

A Claude Code plugin for product work with agents. The main session plans, role agents build and review, user stories define "done", and a guard hook enforces the rules.

## What it does

- **Separates author and judge.** A builder writes the code. A fresh reviewer judges the diff against the story.
- **Asks for evidence.** Each acceptance criterion carries a marker: a passing test, a dated manual check, or `[unverified]`. A validator computes the story's status from them.
- **Locks acceptance tests.** The builder writes the tests first. Once they pass and are locked, the guard stops agents from changing them.
- **Enforces git and role rules in code.** The guard blocks force pushes, commits on protected branches and writes from read-only roles. It asks you before a merge.
- **Sizes parallel work to the machine.** The number of agents and heavy checks follows the available memory.
- **Asks you only what a person must decide:** product calls, irreversible actions, what tests cannot prove, and final acceptance.

The guard catches honest mistakes. It is not a sandbox.

## How it works

```mermaid
flowchart LR
    H[You] <--> O[Orchestrator<br/>main session]
    O --> B[builder]
    O --> R[reviewer]
    O --> X[researcher]
    O --> D[designer]
    O --> C[copywriter]
    B --> S[(Stories and<br/>locked tests)]
    R --> S
    G{{Guard hook}} -.checks every tool call.-> B
    G -.-> R
    G -.-> X
    G -.-> D
    G -.-> C
```

Every main session in a project with `.orchestrator.json` is an orchestrator. Role agents run as Claude Code subagents: each gets a written brief and returns a report file.

Each story follows one flow: ready check, branch, tests first, implementation, independent review, one fix round if needed, and your acceptance.

The plugin does nothing in a project without `.orchestrator.json`.

## Install

In Claude Code:

```
/plugin marketplace add sydneydesign/Orchestrator
/plugin install orchestrator@orchestrator-local
```

Or from a shell:

```
claude plugin marketplace add sydneydesign/Orchestrator
claude plugin install orchestrator@orchestrator-local --scope project
```

Use **project** or **user** scope: local scope does not reach the worktrees that stories run in. Restart Claude Code after you install.

## Quick start

1. Run `/orchestrator:install` in your project. It runs your verification commands, asks what it cannot measure, and writes `.orchestrator.json`, the story folder and a short `CLAUDE.md` block. Then it checks that each piece works.
2. Talk to the main session in plain language, for example "build the password reset story".
3. Check story status at any time with `node <storiesDir>/stories.mjs` (CI runs `--tests --check`).

## Roles

| Role | What it does | Writes |
|---|---|---|
| `builder` | Implements one story, test-first, until the verification commands pass | Code and tests |
| `reviewer` | Judges one diff: story compliance per criterion, then code quality | Its report only |
| `researcher` | Answers one question with sources and one recommendation | Its report only |
| `designer` | Compares the built UI against the design source. Enabled by `design` in `.orchestrator.json` | Its report only |
| `copywriter` | Writes and reviews user-facing text. Enabled by `copy` in `.orchestrator.json` | The copy master document |

Projects can add their own roles in `.claude/agents/`, following `skills/orchestrate/references/role-template.md`.

## Requirements

- Claude Code with plugin support.
- Node.js 20 or later on `PATH` (Node.js 21 or later to run the plugin's own tests).
- Git. The pull-request steps use the `gh` CLI.

Runs on macOS, Linux and Windows (Bash or PowerShell).

## Documentation

- Operating procedure: `skills/orchestrate/SKILL.md`
- Story format and markers: `skills/stories/SKILL.md`
- Delegation and the guard: `skills/orchestrate/references/harness.md` (full case list in `hooks/check-guard.mjs`)
- [Changelog](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE).
