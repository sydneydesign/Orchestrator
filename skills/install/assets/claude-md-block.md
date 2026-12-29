<!-- ORCHESTRATOR:START -->
## Orchestrated work (orchestrator)

This project uses the orchestrator plugin. In the main session, load the `orchestrator:orchestrate` skill before you change anything. Stories follow `orchestrator:stories`; `/orchestrator:build` builds several.

- **Product state:** `{{STORIES_DIR}}/map.md` (generated). Stories: `{{STORIES_DIR}}/stories/`. Decisions: `{{STORIES_DIR}}/decisions/`.
- **Plugs:** `.orchestrator.json`. **Ledger:** shared by every session, outside git; the session start names its path. **Locked tests:** `.orchestrator/locked-tests.txt`.
- **Done means:** `{{FULL_VERIFICATION_COMMANDS}}` all pass, and `node {{STORIES_DIR}}/stories.mjs --tests --check` passes.
- **Tests cannot prove:** {{RUNNER_LIMIT}} The human reviews these.
- **Test naming:** {{TEST_NAMING_CONVENTION}}
- **Seams:** {{SEAMS_ONE_LINE_EACH}}
- **Hooks on this machine:** {{HOOKS_STATUS}}
<!-- ORCHESTRATOR:END -->

### Lessons

_(none yet: only real failures in this project add lessons here)_
