export const meta = {
  name: 'audit-block',
  description: 'Judge a finished block as a whole: how its stories fit together, its screens and its texts',
  whenToUse: 'Launched by the orchestrator:audit skill, which starts the server and passes the arguments',
  phases: [
    { title: 'Look', detail: 'one judge per view, on the joined work' },
    { title: 'Contest', detail: 'another agent tries to refute what they found' },
  ],
}

// args: { base, commit, stories: [file], screens?: [{ name, url }], widths?, browser?, copy?, smells?, readers? }
// It changes nothing: the session that asked for the audit fixes what survives.
const input = typeof args === 'string' ? JSON.parse(args) : args
if (!input?.base || !input.commit || !input.stories?.length) throw new Error('audit-block needs { base, commit, stories: [file] }. Start it through the orchestrator:audit skill.')
const { base, commit, stories, screens = [], widths = [1440, 390], browser, copy, smells } = input
if (screens.length && !browser) throw new Error('screens need browser: how an agent opens them, for example a command line')
const readers = Math.max(1, input.readers ?? 1)

const text = { type: 'string' }
const list = (items) => ({ type: 'array', items })
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties) })
const FINDINGS = obj({
  findings: list(obj({ severity: { type: 'string', enum: ['Critical', 'Important', 'Minor', 'Product'] }, title: text, where: text, evidence: text, fix: text })),
  unverified: { ...list(text), description: 'what you could not judge, and what would settle it' },
})
const VERDICTS = obj({ verdicts: list(obj({ n: { type: 'integer' }, refuted: { type: 'boolean' }, sameAs: { type: 'integer', description: 'number of an earlier finding with the same cause, or -1' }, reason: text })) })

const work = `The block is \`git diff ${base} ${commit}\`. Its stories: ${stories.join(', ')}.`
const guide = smells ? ` Guide to generated-looking UI and copy: ${smells}.` : ''
const open = screens.length ? ` Screens: ${screens.map((s) => `${s.name} ${s.url}`).join('; ')}. Widths: ${widths.join(', ')} px. How to open them: ${browser} Save captures in your temp folder.` : ''
const views = [
  ['fit', 'reviewer', `${work} Each story was judged alone. Judge only what appears when they are together: data one writes and another reads, a rule applied in one place and not in its twin, two ways to do one thing, a total that goes stale.`],
  ...(screens.length ? [['screens', 'designer', `${work}${open}${guide}${copy ? ' Another judge checks the texts: leave the wording to them.' : ''}`]] : []),
  ...(copy ? [['texts', 'copywriter', `${work}${open}${guide}`]] : []),
]

async function inBatches(items, size, run) {
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(...await parallel(items.slice(i, i + size).map((x) => () => run(x))))
  return out
}

phase('Look')
const looks = await inBatches(views, readers, ([label, role, prompt]) => agent(prompt, { agentType: `orchestrator:${role}`, label, phase: 'Look', schema: FINDINGS }))
const unverified = views.flatMap(([label], i) => looks[i] ? looks[i].unverified : [`the ${label} judge ended without a result`])
// All together: two views often report one cause.
const found = views.flatMap(([view], i) => (looks[i]?.findings ?? []).map((f) => ({ view, ...f })))
if (!found.length) return { findings: [], product: [], refuted: [], unverified, complete: looks.every(Boolean) }

phase('Contest')
const v = await agent(`Several judges reported these findings. ${work}${open} Try to refute each one: look at the real screen, text or code, and at the source it cites. refuted is true only when you can show that it is not so, or that the design source, the copy document or a story asks for it. In doubt, false. Give sameAs when an earlier finding has the same cause. Return one verdict per finding, by its number.\n${JSON.stringify(found.map((f, n) => ({ n, ...f })), null, 1)}`,
  { agentType: 'orchestrator:reviewer', label: 'contest', phase: 'Contest', schema: VERDICTS })
const verdict = new Map((v?.verdicts ?? []).map((x) => [x.n, x]))
if (!v) unverified.push('nobody contested the findings')
const refuted = found.flatMap((f, n) => verdict.get(n)?.refuted ? [{ title: f.title, view: f.view, reason: verdict.get(n).reason }] : [])
// Follows a chain of repeats to its first finding. Only an earlier number counts, so it always ends.
const first = (n) => { const s = verdict.get(n)?.sameAs; return Number.isInteger(s) && s >= 0 && s < n ? first(s) : n }
const rank = ['Critical', 'Important', 'Minor'], all = ['Critical', 'Important', 'Product', 'Minor']
const kept = found.map((f, n) => ({ n, ...f })).filter((f) => !verdict.get(f.n)?.refuted && (first(f.n) === f.n || verdict.get(first(f.n))?.refuted))
  // A repeat may have seen it as worse: the highest severity stays.
  .map(({ n, ...f }) => ({ ...f, severity: found.filter((g, m) => first(m) === n && !verdict.get(m)?.refuted).map((g) => g.severity).sort((x, y) => all.indexOf(x) - all.indexOf(y))[0] ?? f.severity }))
log(`${found.length} found, ${refuted.length} refuted, ${kept.length} left`)
return {
  findings: kept.filter((f) => f.severity !== 'Product').sort((a, b) => rank.indexOf(a.severity) - rank.indexOf(b.severity)),
  product: kept.filter((f) => f.severity === 'Product'), refuted, unverified, complete: looks.every(Boolean),
}
