# A role of the project's own

Create one only when the work needs an independent judge (legal, accessibility, security), other tools or permissions, or its own deliverable with its own standard (translations, release notes). Otherwise put the knowledge in a skill or in `CLAUDE.md`.

Write `.claude/agents/<role>.md`:

```
---
name: <role: a lowercase noun, e.g. legal-reviewer>
description: <what it does, and when to use it>
tools: <only what it needs; a judge gets no Edit or Write>
model: inherit
maxTurns: 60
---

<What it owns or judges, and against which source. The standard, as checks. When to stop and ask.>
```

Then set `.orchestrator.json` → `roles.<role>`. `readOnly: true` for a judge: the guard treats a role it does not know as a writer. `mayEditOnly` and `mayNotEdit` hold a writer to its files, and `branches` to its branches. Tell the human at the close which roles you created or removed.
