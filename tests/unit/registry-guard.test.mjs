import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { registerTools } from '../../plugins/jira-tools/src/server.mjs'
import { JiraError } from '../../plugins/jira-tools/src/jira-client.mjs'
import { resetWriteBudget } from '../../plugins/jira-tools/src/write-guard.mjs'

const CONFIG = {
  server: 'https://jira.example.pl',
  token: 't',
  projects: { PROJ: { epicLinkField: 'customfield_10008' } },
  writeBudget: { creates: 10, total: 30 },
}

beforeEach(() => resetWriteBudget())

const PROFILE = {
  issueTypes: { decision: '10500', question: '10501' },
  linkTypes: {
    supersedes: { id: '10600', name: 'Supersedes' },
    resolves: { id: '10601', name: 'Resolves' },
    concerns: { id: '10602', name: 'Concerns' },
    concerns_area: { id: '10603', name: 'Concerns area' },
  },
}

const TYPES = [
  { id: '10001', name: 'Story' }, { id: '10002', name: 'Task' }, { id: '10003', name: 'Bug' },
  { id: '10500', name: 'Decision' }, { id: '10501', name: 'Question' },
]

const ISSUE_TYPES = {
  'PROJ-120': '10500', 'PROJ-77': '10501', 'PROJ-5': '10002', 'PROJ-6': '10002', 'PROJ-200': '10001', 'OTHER-1': '10002',
}

/** A client: PROJ has a register profile, OTHER has none. */
function client(overrides = {}) {
  const calls = []
  const c = {
    calls,
    getProjectProperty: async (_c, project) => (project === 'PROJ' ? { registry: PROFILE } : null),
    getProject: async () => ({ issueTypes: TYPES }),
    searchIssues: async (_c, { jql }) => {
      calls.push(['search', jql])
      const keys = /^key in \((.+)\)$/.exec(jql)?.[1].split(', ') ?? []
      return { issues: keys.map((key) => ({ key, fields: { issuetype: { id: ISSUE_TYPES[key] } } })), total: keys.length, startAt: 0 }
    },
    createIssue: async (_c, fields) => { calls.push(['createIssue', fields.issuetype]); return { key: 'PROJ-300' } },
    createIssuesBulk: async (_c, list) => { calls.push(['createIssuesBulk', list.length]); return { issues: list.map((_, n) => ({ key: `PROJ-${n + 1}` })), errors: [] } },
    listTransitions: async () => ({ transitions: [{ id: '5', name: 'Done', to: { name: 'Done' } }] }),
    doTransition: async (_c, key) => { calls.push(['doTransition', key]) },
    updateIssue: async (_c, key) => { calls.push(['updateIssue', key]) },
    listIssueLinkTypes: async () => ({
      issueLinkTypes: [{ id: '10000', name: 'Relates' }, { id: '10600', name: 'Supersedes' }, { id: '10602', name: 'Concerns' }],
    }),
    linkIssues: async (_c, link) => { calls.push(['linkIssues', link]) },
    addIssuesToEpic: async (_c, epic, keys) => { calls.push(['addIssuesToEpic', epic, keys]) },
    ...overrides,
  }
  return c
}

function setup(c) {
  const tools = new Map()
  const server = { registerTool: (name, cfg, handler) => tools.set(name, { cfg, handler }) }
  registerTools(server, { getConfig: () => CONFIG, client: c })
  return tools
}

const writeCalls = (c) => c.calls.filter(([name]) => name !== 'search')
const text = (r) => r.content[0].text

test('create_issue refuses the register types and points to add_decision / add_question; a Task passes', async () => {
  const c = client()
  const tools = setup(c)
  for (const type of ['Decision', 'question']) {
    const result = await tools.get('create_issue').handler({ project: 'PROJ', issue_type: type, summary: 'Use PDF for offers', backlog: true })
    assert.equal(result.isError, true, type)
    assert.match(text(result), /created with add_decision or add_question/)
  }
  assert.deepEqual(writeCalls(c), [])

  const ok = await tools.get('create_issue').handler({ project: 'PROJ', issue_type: 'Task', summary: 'Plain task here', backlog: true })
  assert.equal(ok.isError, undefined, text(ok))
  assert.deepEqual(writeCalls(c), [['createIssue', { name: 'Task' }]])
})

test('create_issues refuses a batch with a register type and creates nothing', async () => {
  const c = client()
  const result = await setup(c).get('create_issues').handler({
    project: 'PROJ',
    items: [
      { issue_type: 'Task', summary: 'Plain task here', backlog: true },
      { issue_type: 'Decision', summary: 'Use PDF for offers', backlog: true },
    ],
  })
  assert.equal(result.isError, true)
  assert.match(text(result), /item 2 \("Use PDF for offers"\): decisions of the register/)
  assert.deepEqual(writeCalls(c), [])
})

test('transition_issue and update_issue refuse register issues and work unchanged on a Task', async () => {
  const c = client()
  const tools = setup(c)
  const transition = await tools.get('transition_issue').handler({ key: 'PROJ-120', transition_name: 'Done' })
  assert.match(text(transition), /PROJ-120 is a register decision.*Use add_decision \(overturns, refines, answers\), close_question/)
  const update = await tools.get('update_issue').handler({ key: 'proj-77', summary: 'Other words' })
  assert.match(text(update), /PROJ-77 is a register question.*Use set_decision_level, set_decision_kind, set_decision_areas or edit_question/)
  assert.deepEqual(writeCalls(c), [])

  assert.equal((await tools.get('transition_issue').handler({ key: 'PROJ-5', transition_name: 'Done' })).isError, undefined)
  assert.equal((await tools.get('update_issue').handler({ key: 'PROJ-5', summary: 'Other words' })).isError, undefined)
  assert.deepEqual(writeCalls(c), [['doTransition', 'PROJ-5'], ['updateIssue', 'PROJ-5']])
})

test('link_issues: a register link type on a register issue is refused; Relates and plain issues pass', async () => {
  const c = client()
  const tools = setup(c)
  const refused = await tools.get('link_issues').handler({ from: 'PROJ-120', to: ['PROJ-200'], type: 'Supersedes' })
  assert.equal(refused.isError, true)
  assert.match(text(refused), /"Supersedes" between register issues \(PROJ-120\)/)
  assert.deepEqual(writeCalls(c), [])

  assert.equal((await tools.get('link_issues').handler({ from: 'PROJ-120', to: ['PROJ-200'], type: 'Relates' })).isError, undefined)
  assert.equal((await tools.get('link_issues').handler({ from: 'PROJ-120', to: ['PROJ-200'], type: 'Concerns' })).isError, undefined)
  assert.equal((await tools.get('link_issues').handler({ from: 'PROJ-5', to: ['PROJ-6'], type: 'Supersedes' })).isError, undefined)
  assert.equal(writeCalls(c).length, 3)
})

test('assign_to_epic refuses register issues in the list', async () => {
  const c = client()
  const result = await setup(c).get('assign_to_epic').handler({ epic_key: 'PROJ-58', keys: ['PROJ-5', 'PROJ-77'] })
  assert.match(text(result), /PROJ-77 is a register question.*Use set_decision_areas/)
  assert.deepEqual(writeCalls(c), [])
})

test('a project without a profile is not affected and gets no extra issue read', async () => {
  const c = client()
  const tools = setup(c)
  assert.equal((await tools.get('transition_issue').handler({ key: 'OTHER-1', transition_name: 'Done' })).isError, undefined)
  assert.deepEqual(c.calls.filter(([name, jql]) => name === 'search' && jql.startsWith('key in')), [])
})

test('a failing profile read lets the call through with a warning', async () => {
  const c = client({ getProjectProperty: async () => { throw new JiraError('Jira returned error 500') } })
  const result = await setup(c).get('transition_issue').handler({ key: 'PROJ-120', transition_name: 'Done' })
  assert.equal(result.isError, undefined)
  assert.match(text(result), /transitioned to "Done"/)
  assert.match(text(result), /register profile of PROJ could not be read.*register guard was skipped/)
})
