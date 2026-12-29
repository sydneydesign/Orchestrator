---
name: build
description: Build many ready user stories with a workflow that writes tests first, reviews what is risky and fixes once. Use when the stories can run in parallel, when there are more than you can build with care in one go, or when the human types /orchestrator:build. For a few small stories build them yourself: it costs the same and comes out better.
argument-hint: "[story IDs]"
---

# Build stories

This skill starts the `orchestrator:build-stories` workflow. The human's request to build is the consent to run it. It cannot ask anything while it runs, so settle every question first.

## Before

1. Take the IDs from `$ARGUMENTS`, or propose the ready stories of the current release.
2. Run `stories.mjs --ready <ID>` for each. Fix what you can. Ask the human everything else in one message, with the criteria that need their approval. A story with an open question stays out.
3. Work from the topic's worktree, on its branch, with the stories committed. `base` is `git rev-parse HEAD`.
4. **In parallel or in sequence.** In parallel, each builder has a worktree of its own: for stories that share no file and no seam, when a fresh worktree passes the checks. In sequence, one builder follows another on this branch: for stories that touch the same files.
5. Run `node <the orchestrate skill's directory>/scripts/capacity.mjs`. Its last line has `writers` and `readers`.

## Run

Call the Workflow tool with `name: "orchestrator:build-stories"` and these `args`, as an object:

```json
{
  "base": "<full commit>",
  "parallel": false,
  "lanes": 1,
  "readers": 1,
  "stories": [
    { "id": "ACC-002", "file": "product/stories/account/ACC-002-reset-password.md", "review": true, "risk": true, "notes": "<what the repository does not say>" }
  ]
}
```

- `lanes`: `writers` in parallel. `readers`: as printed. The guard refuses more.
- `review`: true with more than 4 criteria: one judge.
- `risk`: true with a risk tag. Two judges look from different sides, and another agent tries to refute what they find. The script does the same when the builder names a risk itself.
- In sequence, touch nothing in this worktree until the run ends.

## After

The result has one entry per story. Trust its commits, not its claims.

1. `BLOCKED`, `FAILED` or `NOT_STARTED`: read `concerns` or `reason`. Solve it, or take it to the human. Never start the same run again unchanged.
2. In parallel, merge each story's `commit` into this branch, one by one, and run `verify.onBuilderStop` after each. Remove its worktree when its commit is in.
3. `open` holds findings the one fix did not solve: decide each one, fix it yourself, or ask. `product` goes to the human. `minor` goes in the ledger. `unverified` goes in the list of what nobody checked. Read `refuted` once: put back what was refuted wrongly. `reviewed: false` is not an approval: it says that nobody else looked.
4. Run the `orchestrator:audit` skill on the joined work when the stories share data, or change screens or texts. Stories with nothing in common need no audit.
5. Lock the `testFiles`, set the markers and close, as the `orchestrator:orchestrate` skill says.
