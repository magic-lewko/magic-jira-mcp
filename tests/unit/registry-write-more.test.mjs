import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { registerTools } from '../../plugins/jira-tools/src/server.mjs'
import { resetWriteBudget } from '../../plugins/jira-tools/src/write-guard.mjs'
import { S, WORKFLOW, fakeJira } from './fake-register-jira.mjs'

const CONFIG = {
  server: 'https://jira.example.pl',
  token: 't',
  projects: { PROJ: { epicLinkField: 'customfield_10008', epicNameField: 'customfield_10009' } },
  writeBudget: { creates: 10, total: 50 },
}

beforeEach(() => resetWriteBudget())

function setup(client) {
  const tools = new Map()
  const server = { registerTool: (name, cfg, handler) => tools.set(name, { cfg, handler }) }
  registerTools(server, { getConfig: () => CONFIG, client })
  return tools
}

const writes = (client) => client.calls.filter((c) => c.name !== 'search').map((c) => [c.name, ...c.args])
const text = (result) => result.content[0].text

/** Run one tool for real and return [result, client]. */
async function real(name, args, client = fakeJira()) {
  const result = await setup(client).get(name).handler({ ...args, dry_run: false })
  return [result, client]
}

/** Assert a refusal that wrote nothing. */
async function refused(name, args, pattern, client = fakeJira()) {
  const [result] = await real(name, args, client)
  assert.equal(result.isError, true, `${name} ${JSON.stringify(args)} should be refused`)
  assert.match(text(result), pattern)
  assert.deepEqual(writes(client), [], `${name} ${JSON.stringify(args)} wrote something`)
}

test('dry_run defaults to true on all seven tools', async () => {
  const client = fakeJira()
  client.issues.get('PROJ-111').status = S.in_force
  const tools = setup(client)
  const calls = [
    ['mark_partly_overturned', { key: 'PROJ-110', by: 'PROJ-111', still_stands: 'Invoices still by mail.' }],
    ['set_still_stands', { key: 'PROJ-112', still_stands: 'New text.' }],
    ['undo_supersession', { key: 'PROJ-112', by: 'PROJ-110' }],
    ['set_decision_level', { key: 'PROJ-111', level: 'binding' }],
    ['set_decision_kind', { key: 'PROJ-110', kind: 'technical' }],
    ['set_decision_areas', { key: 'PROJ-110', areas: ['Offers'] }],
    ['edit_question', { key: 'PROJ-77', recommendation: 'PDF.' }],
  ]
  for (const [name, args] of calls) {
    const result = await tools.get(name).handler(args)
    assert.equal(result.isError, undefined, `${name}: ${text(result)}`)
    assert.match(text(result), /^DRY RUN — nothing written/, name)
  }
  assert.deepEqual(writes(client), [])
})

// --- mark_partly_overturned -------------------------------------------------------

test('mark_partly_overturned: link from the later decision, then supersede partially with Still stands', async () => {
  const client = fakeJira()
  client.issues.get('PROJ-111').status = S.in_force
  const [result] = await real('mark_partly_overturned', { key: 'PROJ-110', by: 'PROJ-111', still_stands: 'Invoices still by mail.' }, client)
  assert.equal(result.isError, undefined, text(result))
  assert.deepEqual(writes(client), [
    ['linkIssues', { type: 'Supersedes', from: 'PROJ-111', to: 'PROJ-110' }],
    ['doTransition', 'PROJ-110', '31', { fields: { customfield_12004: 'Invoices still by mail.' } }],
  ])
  assert.match(text(result), /Read back: everything as written/)
})

test('mark_partly_overturned refusals', async () => {
  const later = () => { const c = fakeJira(); c.issues.get('PROJ-111').status = S.in_force; return c }
  await refused('mark_partly_overturned', { key: 'PROJ-111', by: 'PROJ-110', still_stands: 'x' }, /PROJ-110 is not later than PROJ-111/, later())
  await refused('mark_partly_overturned', { key: 'PROJ-110', by: 'PROJ-111', still_stands: 'x' }, /by must be in force; PROJ-111/)
  await refused('mark_partly_overturned', { key: 'PROJ-112', by: 'PROJ-111', still_stands: 'x' }, /key must name a decision in force; PROJ-112/, later())
  await refused('mark_partly_overturned', { key: 'PROJ-110', by: 'PROJ-111', still_stands: '  ' }, /still_stands is empty/, later())
})

// --- set_still_stands ----------------------------------------------------------------

test('set_still_stands: revert, then supersede partially with the new text; the link stays', async () => {
  const [result, client] = await real('set_still_stands', { key: 'PROJ-112', still_stands: 'Only the logo stays.' })
  assert.equal(result.isError, undefined, text(result))
  assert.deepEqual(writes(client), [
    ['doTransition', 'PROJ-112', '61', {}],
    ['doTransition', 'PROJ-112', '31', { fields: { customfield_12004: 'Only the logo stays.' } }],
  ])
  const issue = client.issues.get('PROJ-112')
  assert.equal(issue.status, S.partial)
  assert.equal(issue.fields.customfield_12004, 'Only the logo stays.')
  assert.equal(issue.links.length, 1, 'no new link')
})

test('set_still_stands: the second screen is checked after the revert; a missing field stops there', async () => {
  const workflow = { ...WORKFLOW, [S.in_force]: WORKFLOW[S.in_force].map((t) => (t.id === '31' ? { ...t, fields: [] } : t)) }
  const [result, client] = await real('set_still_stands', { key: 'PROJ-112', still_stands: 'Only the logo stays.' }, fakeJira({ workflow }))
  assert.equal(result.isError, undefined)
  assert.deepEqual(writes(client), [['doTransition', 'PROJ-112', '61', {}]])
  assert.match(text(result), /FAILED: step 2 .*the supersede_partially screen has no field customfield_12004/)
  assert.match(text(result), /Read back: everything as written/, 'the revert that was done reads back as in force')
  assert.equal(client.issues.get('PROJ-112').status, S.in_force)
})

test('set_still_stands refusals', async () => {
  await refused('set_still_stands', { key: 'PROJ-110', still_stands: 'x' }, /PROJ-110 is not partially superseded/)
  await refused('set_still_stands', { key: 'PROJ-112', still_stands: 'Old' }, /already holds this text/)
  await refused('set_still_stands', { key: 'PROJ-77', still_stands: 'x' }, /PROJ-77 is not a decision/)
})

// --- undo_supersession ---------------------------------------------------------------

test('undo_supersession from partially superseded: revert, delete the link, clear Still stands', async () => {
  const client = fakeJira()
  const linkId = client.issues.get('PROJ-112').links[0].id
  const [result] = await real('undo_supersession', { key: 'PROJ-112', by: 'PROJ-110' }, client)
  assert.equal(result.isError, undefined, text(result))
  assert.deepEqual(writes(client), [
    ['doTransition', 'PROJ-112', '61', {}],
    ['deleteIssueLink', linkId],
    ['updateIssue', 'PROJ-112', { customfield_12004: null }],
  ])
  assert.equal(client.issues.get('PROJ-112').status, S.in_force)
  assert.match(text(result), /Read back: everything as written/)
})

test('undo_supersession refusals', async () => {
  await refused('undo_supersession', { key: 'PROJ-112', by: 'PROJ-111' }, /PROJ-112 has no supersedes link from PROJ-111/)
  await refused('undo_supersession', { key: 'PROJ-110', by: 'PROJ-111' }, /PROJ-110 is not superseded/)
})

// --- level, kind, areas --------------------------------------------------------------

test('set_decision_level: implementation needs a concerns link; unchanged and not editable are refused', async () => {
  await refused('set_decision_level', { key: 'PROJ-110', level: 'implementation' }, /link PROJ-110 to it first/)
  await refused('set_decision_level', { key: 'PROJ-110', level: 'core' }, /level must be one of: binding, implementation/)
  const partial = fakeJira()
  partial.issues.get('PROJ-112').fields.customfield_12001 = { value: 'binding' }
  await refused('set_decision_level', { key: 'PROJ-112', level: 'implementation' }, /only a proposed or in-force decision can be changed/, partial)
  const same = fakeJira()
  same.issues.get('PROJ-110').fields.customfield_12001 = { value: 'binding' }
  await refused('set_decision_level', { key: 'PROJ-110', level: 'Binding' }, /PROJ-110 is already binding/, same)

  const client = fakeJira()
  await client.linkIssues(null, { type: 'Concerns', from: 'PROJ-110', to: 'PROJ-200' })
  client.calls.length = 0
  const [result] = await real('set_decision_level', { key: 'PROJ-110', level: 'implementation' }, client)
  assert.equal(result.isError, undefined, text(result))
  assert.deepEqual(writes(client), [['updateIssue', 'PROJ-110', { customfield_12001: { value: 'implementation' } }]])
})

test('set_decision_kind writes the option and refuses one outside the options', async () => {
  const [result, client] = await real('set_decision_kind', { key: 'PROJ-110', kind: 'Technical' })
  assert.equal(result.isError, undefined, text(result))
  assert.deepEqual(writes(client), [['updateIssue', 'PROJ-110', { customfield_12010: { value: 'technical' } }]])
  await refused('set_decision_kind', { key: 'PROJ-110', kind: 'legal' }, /kind must be one of: business, technical, process/)
})

test('set_decision_areas: only the differing links change; empty and unchanged lists are refused', async () => {
  const fresh = async () => {
    const c = fakeJira()
    c.issues.get('PROJ-110').fields.customfield_10008 = 'PROJ-58'
    await c.linkIssues(null, { type: 'Concerns area', from: 'PROJ-110', to: 'PROJ-60' })
    c.calls.length = 0
    return c
  }
  const dropExtra = await fresh()
  const areaLink = dropExtra.issues.get('PROJ-110').links.find((l) => l.outwardIssue?.key === 'PROJ-60').id
  const [r1] = await real('set_decision_areas', { key: 'PROJ-110', areas: ['Offers'] }, dropExtra)
  assert.equal(r1.isError, undefined, text(r1))
  assert.deepEqual(writes(dropExtra), [['deleteIssueLink', areaLink]])

  const swap = await fresh()
  const [r2] = await real('set_decision_areas', { key: 'PROJ-110', areas: ['PROJ-60', 'offers'] }, swap)
  assert.equal(r2.isError, undefined, text(r2))
  assert.deepEqual(writes(swap).map(([name, ...rest]) => (name === 'deleteIssueLink' ? [name] : [name, ...rest])), [
    ['updateIssue', 'PROJ-110', { customfield_10008: 'PROJ-60' }],
    ['deleteIssueLink'],
    ['linkIssues', { type: 'Concerns area', from: 'PROJ-110', to: 'PROJ-58' }],
  ])

  await refused('set_decision_areas', { key: 'PROJ-110', areas: ['Offers', 'Notifications'] }, /already has these areas/, await fresh())
  await refused('set_decision_areas', { key: 'PROJ-110', areas: [] }, /give at least one area/)
})

// --- edit_question -------------------------------------------------------------------

test('edit_question: clearing the recommendation clears its level; the assignee clears with null', async () => {
  const client = fakeJira()
  Object.assign(client.issues.get('PROJ-77').fields, {
    customfield_12022: 'Both.', customfield_12023: { value: 'binding' }, assignee: { name: 'pm.user' },
  })
  const [result] = await real('edit_question', { key: 'PROJ-77', recommendation: '', assignee: '' }, client)
  assert.equal(result.isError, undefined, text(result))
  assert.deepEqual(writes(client), [['updateIssue', 'PROJ-77', { assignee: { name: null }, customfield_12022: null, customfield_12023: null }]])
  assert.match(text(result), /handed to nobody, recommendation removed, recommended level removed/)
  assert.match(text(result), /Read back: everything as written/)
})

test('edit_question refusals', async () => {
  await refused('edit_question', { key: 'PROJ-77', recommended_level: 'binding' }, /a recommended level needs a recommendation/)
  await refused('edit_question', { key: 'PROJ-77', recommendation: 'Yes.', recommended_level: 'core' }, /recommended_level must be one of/)
  await refused('edit_question', { key: 'PROJ-78', recommendation: 'Yes.' }, /PROJ-78 is closed/)
  await refused('edit_question', { key: 'PROJ-77' }, /this edit changes nothing on PROJ-77/)
})
