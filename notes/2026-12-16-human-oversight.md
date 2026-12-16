# Rethinking how agents hand work to the human

A working note from 2026-12-16, for the next steps. It is not agent-facing text and not a plan yet: the goal below is a draft the human has not confirmed.

## The problem

The plugin has grown by adding rules for how agents behave. That controls the process, not what reaches the human. The human still reads reports, opens screenshots and catches visible defects by hand, and gets overwhelmed. Code can mostly be checked by machines; design consistency still needs a human eye.

## Draft goal (to agree on before building)

1. The human spends time only on what needs them: taste, contradictions, and anything that cannot be undone. Agents settle the rest.
2. When something needs them, they decide in seconds, because they see it instead of reading about it.
3. They can trust what agents call done without checking it, because agents show proof, not claims.
4. They are asked less over time, because their choices are remembered.

## Decided in this conversation

- **Two layers of roles.** The layer the human sees is organised by the purpose of the work (for product design: brief, direction, build, crit, sign-off), with personas they can relate to. Underneath, the machinery that protects quality (independent judge, measurements, tests, the guard) stays separate. A persona never vouches for anything; only evidence does. First-person doubt is welcome; reassurance is not. Each persona's track record is visible.
- **Which decisions reach the human.** An agent decides alone when the design source, the design system or an earlier choice of the human answers the question. It asks only when those are silent or contradict each other (two frames that draw the same component differently, a case nobody drew, overall feel). Code reaches the human only as its effect on users, irreversible actions, or a case the story does not settle, shown as screens, never as code.
- **No dependency on any terminal app or IDE.** Whatever the human looks at must work with the plugin alone and a browser, on macOS, Linux and Windows.
- **Nothing left behind.** No pile of generated files. A decision page lives only while the human answers it.
- **Remembering is the human's call each time.** Every decision offers a "remember for next time" tick box, off by default, and anything remembered can be forgotten.
- **Explain in what the human sees and does,** never in mechanisms (servers, files, processes), unless asked.

## What a decision page should look like

Learned from two clickable mock-ups the human tried:

- One question in a few words ("Which card is right?").
- The real screen, with the spot to look at outlined.
- A close-up of that spot, so a 2 px difference is visible at a glance.
- Flick between the options in place; the option on screen is the one being chosen.
- One confirm button ("Use 1 everywhere"), the remember tick box beside it, and a small "neither" or "both are on purpose" link.
- No explanatory paragraphs around the choice.

The first mock-up (a dropdown 2 px off the design source) was the wrong example: the design source already answered it. The second (the design source draws one card two ways, on 5 and 2 screens) is the kind of question that deserves the human's time.

## What the research says

A literature review (human factors, code review, reliance on AI, handoffs, design review, and review practice in other professions) gave these points. Several figures come from preprints or were recalled rather than re-checked; verify before quoting.

- Persuasive explanations raise acceptance whether the AI is right or wrong. What reduces overreliance is making the check cheap: point at the exact spot that may be wrong (Vasconcelos et al. 2023; Bansal et al. 2021).
- Agents report success they did not reach, and a second model is poor at spotting it. Evidence must come from the real state: tests run, measurements, captures.
- Reviewers of agent pull requests approve more and comment less as weeks pass (a 2026 preprint on 400 reviewers). Track the human's approval rate against comments; plant a known defect now and then.
- Monitoring degrades within 15 to 30 minutes. Keep review sittings short.
- Treat the human's attention like an alarm budget: few items, each needing an action; everything else to a log. Health measure: the share of pushed items the human acts on.
- Change is judged far better with the approved previous version beside the current one (radiology prior studies).
- Consistency belongs to the set: show the same component from every screen side by side. No shipped tool shows "the 3 button versions in production"; this is open ground.
- One reviewer finds about a third of usability problems, and experts miss what they are not told to look for. Give each pass a few named targets.
- Machines check values (tokens, contrast, measurements against the design source); vision models judge fine detail poorly unless candidates are marked first.
- Structured handoffs reduce errors when the receiver restates the decision (I-PASS). Ask at most about four decisions at once; give one recommendation, not a menu.

## Ideas not yet tried

- A census: every rendered element grouped by look, outliers shown for the human to call mistake or intended.
- Precedents: remembered choices cited by number; a note given twice becomes a precedent; a precedent a machine can check becomes a check.
- Earned autonomy per kind of work, revoked when a defect escapes.
- A provenance map: what was measured, interpreted or invented, with interpreted regions ticked before sign-off.
- A "since you last looked" state page instead of a stream of messages.

## Next steps

1. Agree the goal above.
2. Decide what the first real decision page is and build it into the plugin, following the rules above.
3. Try it on a real design decision and adjust.
