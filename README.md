# Orchestrator

A Claude Code plugin for product work with agents. User stories define "done", your session does the work, a workflow builds several stories at once, and a guard hook enforces the rules.

## What it does

- **Separates author and judge.** A fresh reviewer judges risky or large changes against the story. Small ones need only their tests.
- **Builds several stories in one run.** A script holds the plan: build test-first, review, try to refute the findings, fix once, check the fix.
- **Audits the joined work.** Judges look at how the stories fit together, the real screens against the design, and the texts against the copy document.
- **Asks for evidence.** Each acceptance criterion carries a marker: a passing test, a dated manual check, or `[unverified]`. A validator computes the story's status from them.
- **Locks acceptance tests.** Tests come first. Once they pass and are locked, the guard stops agents from changing them.
- **Enforces git and role rules in code.** The guard blocks force pushes, commits on protected branches and writes from read-only roles. It asks you before a merge, unless the project sets `git.confirmMerge` to `false`.
- **Sizes parallel work to the machine.** The number of agents and heavy checks follows the available memory.
- **Asks you only what a person must decide:** product calls, irreversible actions, what tests cannot prove, and final acceptance.

The guard catches honest mistakes. It is not a sandbox.

## How it works

```mermaid
flowchart LR
    H[You] <--> S[Your session]
    S -->|a few stories| C[Code and tests]
    S -->|many, or in parallel| W[build-stories workflow]
    W --> B[builder] --> R[judges] -->|one fix| B
    B --> C
    C --> A[audit-block workflow] --> S
    G{{Guard hook}} -.checks every tool call.-> S
    G -.-> W
```

Your session builds small work itself. For many stories, or stories that can run in parallel, it starts the workflow, which runs in the background and returns one result per story: commit, tests, findings still open and what nobody checked.

The workflow never asks you anything while it runs. Questions come before it starts, and your acceptance comes after.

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
2. Talk to Claude in plain language, for example "build the password reset story". For several, type `/orchestrator:build ACC-002 ACC-003`.
3. Check story status at any time with `node <storiesDir>/stories.mjs` (CI runs `--tests --check`).

## Roles

| Role | What it does | Writes |
|---|---|---|
| `builder` | Implements one story, test-first, until the checks pass | Code and tests |
| `reviewer` | Judges a change against its story, then its code | Nothing |
| `designer` | Compares the built UI with the design source. Needs `design` in `.orchestrator.json` | Nothing |
| `copywriter` | Judges user-facing texts against the copy document. Needs `copy` in `.orchestrator.json` | Nothing |

Projects can add their own roles in `.claude/agents/`, following `skills/orchestrate/references/role-template.md`.

## Requirements

- Claude Code 2.1.248 or later, with dynamic workflows turned on (on the Pro plan, in `/config`).
- Node.js 20 or later on `PATH` (Node.js 21 or later to run the plugin's own tests).
- Git. The pull-request steps use the `gh` CLI.

Runs on macOS, Linux and Windows (Bash or PowerShell).

## Documentation

- How a session works: `skills/orchestrate/SKILL.md`
- The workflows: `skills/build/SKILL.md`, `skills/audit/SKILL.md` and `workflows/`
- Story format and markers: `skills/stories/SKILL.md`
- What the guard checks: the cases in `hooks/check-guard.mjs`
- [Changelog](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE).
