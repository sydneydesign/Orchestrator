# Maintaining the plugin

Run `node scripts/check-all.mjs` before every commit. It runs the guard cases, the script tests, the validator tests and the docs lint.

## Changing the guard

The guard catches an agent's honest mistakes. It is not a sandbox against an agent that tries to get around it. The review and the human catch the rest.

- Fix a gap only when an agent hit it in real work. Say in the CHANGELOG what the agent did and the date, never in which project.
- Do not add a check for a bypass that only a review or a probe found: obfuscated globs, symlink tricks, quoting games, shells inside interpreters. List it under "Known, unchanged" in the CHANGELOG instead.
- A new check that needs more than a few lines of shell parsing goes to the human first.
- Do not add a case for an accepted gap.

## The plugin is neutral

The plugin serves any project, so it names none. Lessons, bug reports and requests often come from a real project: keep the failure and the rule, and drop where they came from. This holds for every file, test fixture, code comment, commit message, branch name and pull request. No project's name, folder, branch, story ID, commit hash, repository or private tool appears, and neither does an integration built for one project. Use neutral examples in tests: `app.example`, `my-app`, `blk-001`.

## Agent-facing text

Skills, agents and references are prompts. A rule that code can check goes into the guard, `stories.mjs` or a script, with a test. Then delete the prose. Text that restates code drifts from it.
