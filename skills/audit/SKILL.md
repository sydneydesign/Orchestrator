---
name: audit
description: Judge a finished block of work as a whole with a workflow - how its stories fit together, its real screens against the design source, and its texts against the copy document. Use before the close of a block built with /orchestrator:build, before a block with several screens is shown to the human, or when they type /orchestrator:audit.
argument-hint: "[base commit or branch]"
---

# Audit a block

This skill starts the `orchestrator:audit-block` workflow, on work that is joined on one branch and committed. The request to build or audit the block is the consent to run it. It reports and changes nothing.

## Before

1. `base` is `$ARGUMENTS`, or the commit where this branch left the main branch. `commit` is `git rev-parse HEAD`.
2. When the block changes screens and `.orchestrator.json` has `design` and `ui`: start the server yourself, once, on this commit. List each screen and state the stories changed, with a URL that opens it directly. A state that needs steps (an error, an empty list) needs a URL too, or a line in `browser` that says how to reach it.
3. Find how an agent opens a page here, and try it: the project's Playwright, a browser tool of this session, or an installed browser's own command line (`--headless --screenshot=<file> --window-size=<w>,<h> <url>`). Without one, leave `screens` out and tell the human that nobody looked.
4. Take `readers` from `node <the orchestrate skill's directory>/scripts/capacity.mjs`. Use 1 when the browser is a single shared window.

## Run

Call the Workflow tool with `name: "orchestrator:audit-block"` and these `args`, as an object:

```json
{
  "base": "<full commit>",
  "commit": "<full commit>",
  "stories": ["product/stories/account/ACC-002-reset-password.md"],
  "screens": [{ "name": "Reset, expired link", "url": "http://localhost:3000/reset?state=expired" }],
  "widths": [1440, 390],
  "browser": "<the exact command or tool, with the temp folder's path written out>",
  "copy": true,
  "smells": "<absolute path of the orchestrate skill's references/ai-smells.md>",
  "readers": 1
}
```

`copy` is true only when `.orchestrator.json` has `copy`.

## After

1. Fix the Critical and Important `findings` yourself, with a test where a test can see it. Look at each screen you changed. Do not run the audit again for them.
2. `minor` ones: fix what is quick, note the rest in the ledger. `product` goes to the human with your recommendation.
3. Read `refuted` once: put back what was refuted wrongly.
4. `unverified`, and `complete: false`, go in the list of what nobody checked.
5. Stop the server you started.
