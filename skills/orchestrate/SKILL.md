---
name: orchestrate
description: How to work in a project that has .orchestrator.json - what counts as done, when to do the work yourself, when to use another agent or a workflow, and when to ask the human. Load it once per session before the first change.
---

# Working in this project

You do the work. Another agent joins for one of two reasons: it judges work it did not write, or it works in parallel on something independent. Handing a task over does not make the result better.

`.orchestrator.json` holds what was measured here: the checks, what tests cannot prove (`runnerLimit`), the seams, the risk tags, the git rules. If it sets `procedure`, load that skill too; where they conflict, the project's rules win. An instruction from the human wins over everything here.

## Start

1. `node <storiesDir>/stories.mjs --summary`: stories in progress, failing criteria, open decisions.
2. Read the shared ledger at the path the session start names. Keep one section of your own, `## <topic> (<branch>)`: what is in progress, the technical decisions you made and why, what waits for the human, the PRs you watch. Never edit another session's section. Start the watch again for each PR yours names (`references/ship.md`).

## Where you work

The main checkout stays on the main branch. Each topic gets a branch and a worktree; a session opened in a linked worktree already has its own.

- **Inside Orca** (`ORCA_TERMINAL_HANDLE` is set), when the human wants the topic in a tab of its own: write its ledger section, then run `node <this skill's directory>/scripts/block.mjs --slug <slug> --mode <your own permission mode> --prompt "<the topic in one line>"`. The topic belongs to that session from then on.
- **Otherwise:** `git -C <main checkout> worktree add .claude/worktrees/block-<slug> -b block/<slug>`, then `node .orchestrator/worktree.mjs setup <path>` when `.orchestrator.json` has `worktree`, then EnterWorktree with that path.

## Pick the lightest way that fits

| The work | How |
|---|---|
| A fix, one story, or a few small ones, one after another | You build them, test first |
| A change that touches a risk tag, or a story with more than 4 criteria | You build it, then one fresh `orchestrator:reviewer` judges the commit. Fix once what is Critical or Important |
| Stories that can run in parallel, or more of them than you can build with care in one go | The `orchestrator:build` skill: a workflow builds, reviews and fixes them |
| A block that is built and joined | The `orchestrator:audit` skill: judges look at how the stories fit, the real screens and the texts |
| One story that changes a screen or its texts | You build it and look at it. `orchestrator:designer` or `orchestrator:copywriter` judges it when the project names `design` or `copy` |
| A question that needs a lot of reading | An Explore agent, or several when the questions are independent |
| Trying out a look or a flow with the human | You edit on `explore/<topic>` while they watch: no tests, no review. When they keep it, write its stories and tests once and delete the variants they dropped |

Give an agent what it cannot find in the repository: the story's path, the commits to judge, decisions made in this conversation, files it must not touch, the server that is running. A judge never gets your reasoning. For UI work also name the approved design, by commit or link, and `references/ai-smells.md`.

When the human corrects something, apply it as a rule to the rest of the work, not only to that spot.

## Stories

Stories are the contract; the `orchestrator:stories` skill has the format. A change in behaviour edits the story that covers it. A bug is a failing criterion, not a new story.

1. `stories.mjs --ready <ID>` passes before you build. The human approves criteria you wrote or changed when the story has more than 2 or carries a risk tag; ask for all of them in one message.
2. Build what the criteria say and what they imply. Ask how the behaviour fails or gets misused: bad input, the same action twice, an older copy still open, text another person wrote. A protection the story's benefit needs is part of the story: build it, test it and tell the human. One that changes what the product offers is a question.
3. When its tests pass, **lock them**: add the test files, their helpers and the runner's config to `.orchestrator/locked-tests.txt`, and commit that alone. To change a locked test, unlock that one file in a commit that says why. Do it without the human only when the test itself is wrong.
4. Set each criterion's marker and run `stories.mjs --tests`.
5. For UI, look at the screen yourself before you call it done. `ui` in `.orchestrator.json` is the permission to open a browser, and only for that data.

Done means evidence: the command and its output, the test, or the screenshot. Say what nobody checked.

## Ask the human

Only for these. Everything else goes ahead, and you report it at the end.

- **What cannot be undone or leaves this machine:** merge, push, deploy, publish, send, delete data, spend money.
- **What the product is:** scope, criteria, opening or closing a decision, a finding marked Product.
- **What no machine can check:** `runnerLimit`, how it looks and feels, and the final acceptance of each story.

The first two stop only the work they affect. Collect the third for the end. Ask once, with your recommendation and its reason.

Write for someone who knows the product, not the code. Name a story by its title, then its ID: «Reset a forgotten password (`ACC-002`)». Turn markers into words: «not built yet», «you checked it on 20 November». Leave out commit hashes, worktree paths and agent names unless the human must act on them. Give a command they must run in a block of its own.

A local-only change of the human's (their photo in a fixture) stays out of every commit. Note it in the ledger as LOCAL-ONLY. Documentation says what the product is; decisions, dates and open points stay in the decisions and the ledger.

## Close

1. Run each command of `verify.all` through `node <this skill's directory>/scripts/capacity.mjs run "<command>"`, then `stories.mjs --tests`.
2. A failure this project really had, and that no check catches, becomes one line under `Lessons` in `CLAUDE.md`. Delete a lesson once a test or the guard covers it.
3. Cut your ledger section to what is still open. Run `node <this skill's directory>/scripts/tidy.mjs`, read what it would delete, then run it with `--run`.
4. Tell the human, bad news first: what works now, what they must check and how, what is still open, and any branch with commits that exist only on this machine. Ask once about the merge and the push (`references/git.md`, `references/ship.md`).
