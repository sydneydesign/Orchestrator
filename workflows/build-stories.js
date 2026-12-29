export const meta = {
  name: 'build-stories',
  description: 'Build user stories test-first, review the ones that need a second pair of eyes, and fix once',
  whenToUse: 'Launched by the orchestrator:build skill, which checks the stories and passes the arguments',
  phases: [
    { title: 'Build', detail: 'one builder per story, test-first' },
    { title: 'Review', detail: 'a fresh judge for risky or large stories, UI and copy' },
    { title: 'Fix', detail: 'one round, then a check of the fix' },
  ],
}

// args: { base, stories: [{ id, file, review?, ui?, copy?, notes? }], parallel?, lanes?, readers?, smells? }
// lanes and readers come from capacity.mjs. The guard refuses a launch above this machine's limits.
const input = typeof args === 'string' ? JSON.parse(args) : args
if (!input?.base || !input.stories?.length) throw new Error('build-stories needs { base, stories: [{ id, file }] }. Start it through the orchestrator:build skill.')
for (const s of input.stories) if (!s.id || !s.file) throw new Error(`every story needs an id and a file: ${JSON.stringify(s)}`)
const { base, stories, smells } = input
const isolated = input.parallel === true
const lanes = isolated ? Math.max(1, input.lanes ?? 1) : 1
// Each lane may hold several judges at once: split the machine's readers between the lanes.
const readers = Math.max(1, Math.floor((input.readers ?? 1) / lanes))

const text = { type: 'string' }
const list = (items) => ({ type: 'array', items })
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required })
const BUILD = obj({
  status: { type: 'string', enum: ['DONE', 'BLOCKED'] },
  commit: { ...text, description: 'full hash of your last commit; empty if you made none' },
  testFiles: list(text),
  criteria: list(obj({ id: text, state: { type: 'string', enum: ['tested', 'unverified', 'failing', 'unbuilt'] }, proof: { ...text, description: 'test file › title, or the exact manual step' } })),
  riskTags: { ...list(text), description: 'riskTags of .orchestrator.json your change touches' },
  concerns: { ...list(text), description: 'uncovered shared code, defects that predate the story, what blocked you' },
})
const FINDINGS = obj({
  findings: list(obj({ severity: { type: 'string', enum: ['Critical', 'Important', 'Minor', 'Product'] }, title: text, where: text, evidence: text, fix: text })),
  unverified: { ...list(text), description: 'what you could not judge, and what would settle it' },
})
const RECHECK = obj({ open: list(obj({ title: text, reason: text })) })

const start = (commit) => isolated
  ? `You are in a worktree of your own. First run \`git merge --ff-only ${commit}\` so you start from the right commit; if it fails, deliver BLOCKED.`
  : 'You work on the branch that is checked out. Nobody else writes here.'
const write = (prompt, label, phase) => agent(prompt, { agentType: 'orchestrator:builder', label, phase, schema: BUILD, ...(isolated ? { isolation: 'worktree' } : {}) })

function judges(s, built, from) {
  const diff = `Judge \`git diff ${from} ${built.commit}\` for story ${s.id} (${s.file}). Read files at that commit with \`git show ${built.commit}:<path>\` when your checkout differs.`
  const guide = smells ? ` Guide to generated-looking UI and copy: ${smells}.` : ''
  const out = []
  if (s.review || built.riskTags.length) out.push(['reviewer', `${diff}${built.riskTags.length ? ` It touches: ${built.riskTags.join(', ')}.` : ''}`])
  if (s.ui) out.push(['designer', `${diff}${guide}${s.notes ? ` Notes: ${s.notes}` : ''}`])
  if (s.copy) out.push(['copywriter', `Review mode: edit nothing. ${diff}${guide}`])
  return out
}

async function inBatches(items, size, run) {
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(...await parallel(items.slice(i, i + size).map((x) => () => run(x))))
  return out
}

async function story(s, from) {
  const built = await write(`Build story ${s.id}: ${s.file}. ${start(from)}${s.notes ? `\nNotes: ${s.notes}` : ''}`, `build ${s.id}`, 'Build')
  if (!built) return { id: s.id, status: 'FAILED', reason: 'the builder ended without a result' }
  const result = { id: s.id, ...built, reviewed: false, open: [], minor: [], product: [], unverified: [] }
  if (built.status !== 'DONE') return result
  if (!built.commit) return { ...result, status: 'FAILED', reason: 'the builder reported DONE without a commit' }

  const panel = judges(s, built, from)
  if (!panel.length) return result
  const reviews = await inBatches(panel, readers, ([role, prompt]) => agent(prompt, { agentType: `orchestrator:${role}`, label: `${role} ${s.id}`, phase: 'Review', schema: FINDINGS }))
  const missing = panel.filter((_, i) => !reviews[i]).map(([role]) => role)
  const findings = reviews.filter(Boolean).flatMap((r) => r.findings)
  result.reviewed = missing.length === 0
  result.unverified = [...reviews.filter(Boolean).flatMap((r) => r.unverified), ...missing.map((r) => `the ${r} ended without a result`)]
  result.minor = findings.filter((f) => f.severity === 'Minor')
  result.product = findings.filter((f) => f.severity === 'Product')
  const blocking = findings.filter((f) => f.severity === 'Critical' || f.severity === 'Important')
  if (!blocking.length) return result

  const fixed = await write(`Fix these review findings on story ${s.id} (${s.file}). ${start(built.commit)} Change nothing else. Never weaken a test to make it pass. A finding that is wrong stays unfixed: say why under concerns.\n${JSON.stringify(blocking, null, 1)}`, `fix ${s.id}`, 'Fix')
  if (fixed?.status !== 'DONE' || !fixed.commit) return { ...result, open: blocking, concerns: [...result.concerns, ...(fixed?.concerns ?? ['the fix ended without a result'])] }
  const check = await agent(`Re-review story ${s.id} (${s.file}): judge only \`git diff ${built.commit} ${fixed.commit}\`. List under open each finding below that is not solved, and any acceptance test the fix weakened (${built.testFiles.join(', ')}). An empty list means all solved.\n${JSON.stringify(blocking, null, 1)}`, { agentType: 'orchestrator:reviewer', label: `recheck ${s.id}`, phase: 'Fix', schema: RECHECK })
  return { ...result, commit: fixed.commit, criteria: fixed.criteria.length ? fixed.criteria : built.criteria,
    testFiles: [...new Set([...built.testFiles, ...fixed.testFiles])], riskTags: [...new Set([...built.riskTags, ...fixed.riskTags])],
    concerns: [...built.concerns, ...fixed.concerns],
    open: check ? check.open : blocking.map((f) => ({ title: f.title, reason: 'the fix was not checked' })) }
}

const results = []
if (isolated) {
  // Lanes, not one big parallel(): a lane never holds more than one writer, so writers stay within the limit.
  const queue = [...stories]
  await parallel(Array.from({ length: Math.min(lanes, stories.length) }, () => async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      try { results.push(await story(s, base)) } catch (e) { results.push({ id: s.id, status: 'FAILED', reason: e.message }) }
    }
  }))
} else {
  let from = base
  for (const [i, s] of stories.entries()) {
    let r
    try { r = await story(s, from) } catch (e) { r = { id: s.id, status: 'FAILED', reason: e.message } }
    results.push(r)
    if (r.status !== 'DONE') {
      // The next builder would start on top of unfinished work.
      for (const rest of stories.slice(i + 1)) results.push({ id: rest.id, status: 'NOT_STARTED', reason: `${s.id} did not finish` })
      break
    }
    from = r.commit
  }
}
const order = stories.map((s) => s.id)
results.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
log(results.map((r) => `${r.id}: ${r.status}${r.open?.length ? `, ${r.open.length} open` : ''}`).join(' · '))
return { base, parallel: isolated, stories: results }
