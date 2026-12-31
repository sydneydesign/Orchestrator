# Git and GitHub

## Local rules

- One branch per topic, `block/<slug>`, with one commit per story. A story on its own: `story/<ID>-<slug>`. Other work: `chore/<slug>` or `fix/<slug>`.
- Batch commits: one commit per story, or one per coherent block. Not one per edit.
- Commit message: `<ID>: <story title>` on the first line, then the criteria that changed status.
- While a writer works in your checkout, commit with `git commit -- <paths>`. The index holds what the writer staged, and a commit after `git add <names>` takes it too: one took a builder's `git rm`, and that commit did not build on its own.

## Push and remote

- Push only when the human asks. When the human says "commit and push", do both: a commit alone is half the request.
- Role agents never push; the guard blocks it. When the human asks, run the push yourself. With `git.allowPush: false` the guard makes Claude Code ask the human to confirm each push. Deleting a branch on the remote always asks.

## Merging into the main branch

- Merge accepted work into a protected branch once per block, at the close, not per story: small things ride along instead of each asking the human. In a project without pull requests, merge it yourself with `git merge --no-ff`. The guard makes Claude Code ask the human to confirm it, and so for every `gh pr merge`; that prompt is their consent. Run the command and let them approve it. With `git.confirmMerge: false` there is no prompt for `git merge`: their yes in the chat is the consent, so never merge without it, and quote it in the merge commit. Never hand the command back to the human to type. (the human typed every merge into main, even the smallest.)
- Merge earlier only when the human asks, or when someone else needs the work now.

## Pull requests

One PR per branch. `references/ship.md` covers the title, the body, the screenshots and the watch until the merge.

## Optional: shared repositories

Use these only when several people work in the repository. The human applies them, because they change a shared repository.

Before you propose any change to the repository's settings (these, the description, the topics), run `gh api repos/<owner>/<repo> -q .permissions`. Most settings need `admin`. A human with only `push` cannot apply them, so ask the owner instead.

- Branch protection on the default branch: PR required, status checks required.
- Required checks: the project's verification commands plus `node <storiesDir>/stories.mjs --tests --check`.
- `CODEOWNERS`: the acceptance-test paths and the stories folder go to the product owner or the named code owner.

### Reserving story IDs across machines

When several people or machines create stories, reserve the ID by pushing an empty branch `story/<ID>-<slug>` as soon as the story file exists. Check free IDs against the default branch, remote branches and open PRs. Only a pushed branch reserves an ID.
