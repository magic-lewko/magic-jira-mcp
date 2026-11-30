import { test } from 'node:test'
import assert from 'node:assert/strict'

import { registerTools } from '../../plugins/jira-tools/src/server.mjs'
import { mapDecision, mapQuestion, queueOrder } from '../../plugins/jira-tools/src/registry/read.mjs'
import { editDistance, resolveArea } from '../../plugins/jira-tools/src/registry/areas.mjs'
import { pageNote } from '../../plugins/jira-tools/src/registry/format.mjs'

const CONFIG = {
  server: 'https://jira.example.pl',
  token: 't',
  projects: { PROJ: { epicLinkField: 'customfield_10008', epicNameField: 'customfield_10009' } },
}

const PROFILE = {
  issueTypes: { decision: '10500', question: '10501' },
  statuses: { proposed: '11400', in_force: '11401', superseded: '11403', partially_superseded: '11402', open: '1', resolved: '5' },
  fields: {
    level: 'customfield_12001', rationale: 'customfield_12002', not_included: 'customfield_12003',
    still_stands: 'customfield_12004', decision_date: 'customfield_12005', answer: 'customfield_12006',
    kind: 'customfield_12010', closes_when: 'customfield_12020', section: 'customfield_12021',
    recommendation: 'customfield_12022', recommended_level: 'customfield_12023',
  },
  linkTypes: {
    supersedes: { id: '10600', name: 'Supersedes', inward: 'is superseded by', outward: 'supersedes' },
    resolves: { id: '10601', name: 'Resolves', inward: 'is resolved by', outward: 'resolves' },
    concerns: { id: '10602', name: 'Concerns', inward: 'has a decision or question', outward: 'concerns' },
    concerns_area: { id: '10603', name: 'Concerns area', inward: 'area has a decision', outward: 'concerns area' },
  },
  sectionOptions: [{ id: '1', value: 'Blocking next steps' }, { id: '2', value: 'Client decision' }, { id: '3', value: 'Can wait' }],
  levelOptions: ['binding', 'implementation'],
  kindOptions: ['business', 'technical', 'process'],
}

const CTX = { profile: PROFILE, epicField: 'customfield_10008' }

/** A link as Jira reports it on an issue: inwardIssue = the source, outwardIssue = the target. */
function link(id, typeId, { source, target }) {
  return { id, type: { id: typeId }, ...(source ? { inwardIssue: { key: source, fields: { summary: `${source} title` } } } : {}), ...(target ? { outwardIssue: { key: target, fields: { summary: `${target} title` } } } : {}) }
}

const decision = (key, status, extra = {}, links = []) => ({
  key,
  fields: {
    summary: `${key} thesis`, issuetype: { id: '10500', name: 'Decision' }, status: { id: status },
    customfield_12001: { value: 'binding' }, customfield_12002: 'Because.', customfield_12005: '2026-11-20T12:00:00.000+0100',
    customfield_10008: 'PROJ-58', issuelinks: links, ...extra,
  },
})

const question = (key, status, extra = {}, links = []) => ({
  key,
  fields: {
    summary: `${key} question?`, issuetype: { id: '10501', name: 'Question' }, status: { id: status },
    customfield_12020: 'A client call.', customfield_10008: 'PROJ-58', issuelinks: links,
    created: '2026-11-01T10:00:00.000+0100', ...extra,
  },
})

const D_IN_FORCE = decision('PROJ-120', '11401', { customfield_12010: { value: 'business' } }, [
  link('1', '10603', { target: 'PROJ-60' }),
  link('2', '10602', { target: 'PROJ-200' }),
  link('3', '10601', { target: 'PROJ-77' }),
  link('4', '10600', { target: 'PROJ-110' }),
])
const D_PARTIAL = decision('PROJ-110', '11402', { customfield_12004: 'The logo stays.' }, [link('4', '10600', { source: 'PROJ-120' })])
const D_SUPERSEDED = decision('PROJ-100', '11403', {}, [link('5', '10600', { source: 'PROJ-130' })])
const Q_BY_DECISION = question('PROJ-77', '5', { customfield_12006: 'PDF only.' }, [link('3', '10601', { source: 'PROJ-120' })])
const Q_BY_QUESTION = question('PROJ-81', '5', {}, [link('6', '10600', { source: 'PROJ-82' })])
const Q_OPEN = question('PROJ-80', '1', {
  customfield_12021: { id: '2', value: 'Client decision' }, customfield_12022: 'Send a PDF.',
  customfield_12023: { value: 'binding' }, assignee: { name: 'pm.user', displayName: 'P. Manager' }, description: 'Asked in a call.',
})

const ISSUES = Object.fromEntries([D_IN_FORCE, D_PARTIAL, D_SUPERSEDED, Q_BY_DECISION, Q_BY_QUESTION, Q_OPEN].map((i) => [i.key, i]))

const EPICS = [
  { key: 'PROJ-58', fields: { summary: 'UC.9 offers', customfield_10009: 'Offers' } },
  { key: 'PROJ-59', fields: { summary: 'UC.10 products', customfield_10009: 'Products' } },
  { key: 'PROJ-60', fields: { summary: 'Notifications', customfield_10009: 'Notifications' } },
  { key: 'PROJ-61', fields: { summary: 'Twin', customfield_10009: 'Twin' } },
  { key: 'PROJ-62', fields: { summary: 'Twin', customfield_10009: 'Twin' } },
]

/** A client over the fixtures; register searches answer `found`. */
function client({ found = [], property = { registry: PROFILE }, epicChildren = [] } = {}) {
  const searches = []
  return {
    searches,
    getProjectProperty: async () => property,
    getProject: async () => ({ issueTypes: [{ id: '10000', name: 'Epic' }, { id: '10001', name: 'Story' }, { id: '10500', name: 'Decision' }] }),
    getIssue: async (_c, key) => {
      if (ISSUES[key]) return ISSUES[key]
      const epic = EPICS.find((e) => e.key === key)
      if (epic) return { ...epic, fields: { ...epic.fields, issuetype: { id: '10000', name: 'Epic' } } }
      const err = new Error(`${key} not found`)
      throw err
    },
    searchIssues: async (_c, { jql, startAt = 0, maxResults = 50 }) => {
      searches.push(jql)
      const list = jql.includes('issuetype = 10000') ? EPICS : found
      return { issues: list.slice(startAt, startAt + maxResults), total: list.length, startAt }
    },
    getEpicIssues: async () => ({ issues: epicChildren, total: epicChildren.length }),
  }
}

function setup(c) {
  const tools = new Map()
  const server = { registerTool: (name, cfg, handler) => tools.set(name, { cfg, handler }) }
  registerTools(server, { getConfig: () => CONFIG, client: c })
  return tools
}

const text = (result) => result.content[0].text

// --- mapper ---------------------------------------------------------------------

test('mapDecision: areas main first, concerns, links read with the Jira 8 direction', () => {
  const d = mapDecision(D_IN_FORCE, CTX)
  assert.equal(d.status, 'in_force')
  assert.equal(d.level, 'binding')
  assert.equal(d.decisionKind, 'business')
  assert.deepEqual(d.areas.map((a) => a.key), ['PROJ-58', 'PROJ-60'])
  assert.deepEqual(d.concerns.map((c) => c.key), ['PROJ-200'])
  assert.deepEqual(d.resolves.map((q) => q.key), ['PROJ-77'])
  assert.deepEqual(d.predecessors.map((p) => p.key), ['PROJ-110'])
  assert.deepEqual(d.successors, [])

  const partial = mapDecision(D_PARTIAL, CTX)
  assert.equal(partial.status, 'partially_superseded')
  assert.equal(partial.stillStands, 'The logo stays.')
  assert.deepEqual(partial.successors.map((s) => s.key), ['PROJ-120'])

  assert.deepEqual(mapDecision(D_SUPERSEDED, CTX).successors.map((s) => s.key), ['PROJ-130'])
})

test('mapQuestion: open with section and recommendation; closed by a decision or by a repeating question', () => {
  const now = Date.parse('2026-11-11T10:00:00.000+0100')
  const open = mapQuestion(Q_OPEN, CTX, now)
  assert.equal(open.status, 'open')
  assert.equal(open.section, 'Client decision')
  assert.equal(open.recommendation, 'Send a PDF.')
  assert.equal(open.recommendedLevel, 'binding')
  assert.equal(open.assignee, 'pm.user')
  assert.equal(open.context, 'Asked in a call.')
  assert.equal(open.waitingDays, 10)

  const byDecision = mapQuestion(Q_BY_DECISION, CTX)
  assert.equal(byDecision.closedBy.key, 'PROJ-120')
  assert.equal(byDecision.closedByKind, 'decision')
  assert.equal(byDecision.answer, 'PDF only.')

  const byQuestion = mapQuestion(Q_BY_QUESTION, CTX)
  assert.equal(byQuestion.closedBy.key, 'PROJ-82')
  assert.equal(byQuestion.closedByKind, 'question')
})

test('queueOrder: section option order, unknown section last, then the longest waiting first', () => {
  const q = (key, section, waitingDays) => ({ key, section, waitingDays })
  const ordered = queueOrder([q('A', 'Client decision', 30), q('B', undefined, 90), q('C', 'Blocking next steps', 2), q('D', 'Blocking next steps', 40)], PROFILE.sectionOptions)
  assert.deepEqual(ordered.map((x) => x.key), ['D', 'C', 'A', 'B'])
})

// --- areas ----------------------------------------------------------------------

test('resolveArea: name ignoring case, epic key, ambiguous name, unknown name with the 3 closest', async () => {
  const c = client()
  assert.deepEqual(await resolveArea(CONFIG, c, 'PROJ', 'offers'), { key: 'PROJ-58', name: 'Offers' })
  assert.deepEqual(await resolveArea(CONFIG, c, 'PROJ', 'proj-60'), { key: 'PROJ-60', name: 'Notifications' })
  await assert.rejects(() => resolveArea(CONFIG, c, 'PROJ', 'Twin'), /matches several epics: PROJ-61 .*PROJ-62/)
  await assert.rejects(() => resolveArea(CONFIG, c, 'PROJ', 'Offer'), (err) => {
    assert.match(err.message, /No epic named "Offer" in PROJ\. Closest: PROJ-58 \("Offers"\)/)
    assert.equal((err.message.match(/PROJ-\d+/g) ?? []).length, 3)
    return true
  })
  await assert.rejects(() => resolveArea(CONFIG, c, 'PROJ', 'PROJ-120'), /PROJ-120 is not an epic/)
  await assert.rejects(() => resolveArea(CONFIG, c, 'PROJ', 'OTHER-1'), /not an epic of PROJ/)
  assert.equal(editDistance('Offer', 'offers'), 1)
})

// --- tools ----------------------------------------------------------------------

test('get_decision: the whole decision; a partially superseded one leads with STILL STANDS', async () => {
  const tools = setup(client())
  const out = text(await tools.get('get_decision').handler({ key: 'PROJ-110' }))
  assert.match(out, /^PROJ-110 — PROJ-110 thesis/)
  assert.match(out, /partially superseded · level binding/)
  assert.match(out, /STILL STANDS: The logo stays\./)
  assert.match(out, /Superseded by: PROJ-120/)
  assert.match(out, /RATIONALE:\nBecause\./)
})

test('get_decision refuses a question; get_decisions lists bad keys next to the good ones', async () => {
  const tools = setup(client())
  const refused = await tools.get('get_decision').handler({ key: 'PROJ-77' })
  assert.equal(refused.isError, true)
  assert.match(text(refused), /PROJ-77 is not a decision/)

  const many = text(await tools.get('get_decisions').handler({ keys: ['PROJ-120', 'PROJ-80', 'PROJ-999'] }))
  assert.match(many, /^PROJ-120 — PROJ-120 thesis/)
  assert.match(many, /! PROJ-80: PROJ-80 is not a decision/)
  assert.match(many, /! PROJ-999: PROJ-999 not found/)
})

test('get_question: closed by a decision shows it and the answer', async () => {
  const out = text(await setup(client()).get('get_question').handler({ key: 'PROJ-77' }))
  assert.match(out, /Question · resolved/)
  assert.match(out, /Closed by: decision PROJ-120/)
  assert.match(out, /ANSWER:\nPDF only\./)
})

test('list_decisions: status, area and dates become JQL with profile ids, newest first', async () => {
  const c = client({ found: [D_IN_FORCE] })
  const out = text(await setup(c).get('list_decisions').handler({
    project: 'proj', status: 'in_force', level: 'Binding', area: 'Offers', from: '2026-11-01', to: '2026-11-30',
  }))
  const jql = c.searches.at(-1)
  assert.match(jql, /^project = PROJ AND issuetype = 10500 AND status = 11401/)
  assert.match(jql, /cf\[12001\] = "binding"/)
  assert.match(jql, /\(cf\[10008\] = PROJ-58 OR issue in linkedIssues\(PROJ-58, "area has a decision"\)\)/)
  assert.match(jql, /cf\[12005\] >= "2026-11-01" AND cf\[12005\] <= "2026-11-30 23:59"/)
  assert.match(jql, /ORDER BY cf\[12005\] DESC, key DESC$/)
  assert.equal(out, 'PROJ-120 [in force] · binding · business · 2026-11-20 — PROJ-120 thesis')
})

test('list_decisions refuses a level outside the options and a bad date', async () => {
  const tools = setup(client())
  assert.match(text(await tools.get('list_decisions').handler({ project: 'PROJ', level: 'core' })), /level must be one of: binding, implementation/)
  assert.match(text(await tools.get('list_decisions').handler({ project: 'PROJ', from: '1.11.2026' })), /from must be a day as YYYY-MM-DD/)
})

test('open_questions: queue order and the section filter', async () => {
  const blockingOld = question('PROJ-90', '1', { customfield_12021: { value: 'Blocking next steps' }, created: '2026-10-01T10:00:00.000+0100' })
  const noSection = question('PROJ-91', '1', { created: '2026-09-01T10:00:00.000+0100' })
  const c = client({ found: [Q_OPEN, noSection, blockingOld] })
  const out = text(await setup(c).get('open_questions').handler({ project: 'PROJ' }))
  assert.deepEqual(out.split('\n').map((l) => l.split(' ')[0]), ['PROJ-90', 'PROJ-80', 'PROJ-91'])
  assert.match(c.searches.at(-1), /issuetype = 10501 AND status = 1 ORDER BY created ASC$/)

  await setup(c).get('open_questions').handler({ project: 'PROJ', section: 'client decision' })
  assert.match(c.searches.at(-1), /cf\[12021\] = "Client decision"/)
  assert.match(text(await setup(c).get('open_questions').handler({ project: 'PROJ', section: 'Soon' })), /Section must be one of: Blocking next steps, Client decision, Can wait/)
})

test('how_it_is_now: in force and partially superseded only, the latter as its still-stands line; stories filtered', async () => {
  const story = { key: 'PROJ-200', fields: { summary: 'Offer PDF', issuetype: { id: '10001', name: 'Story' }, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } }
  const done = { key: 'PROJ-201', fields: { summary: 'Old', issuetype: { id: '10001', name: 'Story' }, status: { name: 'Done', statusCategory: { key: 'done' } } } }
  const c = client({ found: [D_IN_FORCE, D_PARTIAL], epicChildren: [story, done, D_IN_FORCE] })
  const out = text(await setup(c).get('how_it_is_now').handler({ project: 'PROJ', area: 'PROJ-58', include: ['stories'] }))
  assert.match(c.searches.at(-1), /status in \(11401, 11402\)/)
  assert.match(out, /^How it is now in Offers \(PROJ-58\):/)
  assert.match(out, /- PROJ-120 \(binding, business\): PROJ-120 thesis/)
  assert.match(out, /- PROJ-110 \(binding, partially superseded\): The logo stays\./)
  assert.match(out, /Open stories and tasks \(1\):\n- PROJ-200 \[In Progress\] Story — Offer PDF/)
})

test('every register read refuses in a project without a profile', async () => {
  const tools = setup(client({ property: null }))
  for (const [name, args] of [
    ['list_decisions', { project: 'PROJ' }], ['open_questions', { project: 'PROJ' }],
    ['how_it_is_now', { project: 'PROJ', area: 'Offers' }], ['get_decision', { key: 'PROJ-120' }], ['get_question', { key: 'PROJ-77' }],
  ]) {
    const result = await tools.get(name).handler(args)
    assert.equal(result.isError, true, name)
    assert.match(text(result), /PROJ has no register profile/, name)
  }
})

test('pageNote: nothing when all is shown, a range otherwise', () => {
  assert.equal(pageNote({ from: 0, shown: 3, total: 3 }), null)
  assert.equal(pageNote({ from: 50, shown: 50, total: 120 }), '(showing 51–100 of 120 — raise limit or use offset)')
})
