# Maintaining the plugin

Run `node scripts/check-all.mjs` before every commit. It runs the guard cases, the script tests, the validator tests and the docs lint.

## Changing the guard

The guard catches an agent's honest mistakes. It is not a sandbox against an agent that tries to get around it. The review and the human catch the rest.

- Fix a gap only when an agent hit it in real work. Name the project and the date in the CHANGELOG.
- Do not add a check for a bypass that only a review or a probe found: obfuscated globs, symlink tricks, quoting games, shells inside interpreters. List it under "Known, unchanged" in the CHANGELOG instead.
- A new check that needs more than a few lines of shell parsing goes to the human first.
- Do not add a case for an accepted gap.

## Agent-facing text

Skills, agents and references are prompts. A rule that code can check goes into the guard, `stories.mjs` or a script, with a test. Then delete the prose. Text that restates code drifts from it.
