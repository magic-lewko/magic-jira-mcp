import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { registerTools } from '../../plugins/jira-tools/src/server.mjs'
import { JiraError } from '../../plugins/jira-tools/src/jira-client.mjs'
import { resetWriteBudget, writeBudgetStatus } from '../../plugins/jira-tools/src/write-guard.mjs'
import { jiraDateTime, sameValue } from '../../plugins/jira-tools/src/registry/write.mjs'
import { PROFILE, S, WORKFLOW, fakeJira } from './fake-register-jira.mjs'

const CONFIG = {
  server: 'https://jira.example.pl',
  token: 't',
  projects: { PROJ: { epicLinkField: 'customfield_10008', epicNameField: 'customfield_10009' } },
  writeBudget: { creates: 10, total: 50 },
}

beforeEach(() => resetWriteBudget())

function setup(client, config = CONFIG) {
  const tools = new Map()
  const server = { registerTool: (name, cfg, handler) => tools.set(name, { cfg, handler }) }
  registerTools(server, { getConfig: () => config, client })
  return tools
}

const writes = (client) => client.calls.filter((c) => c.name !== 'search')
const text = (result) => result.content[0].text

const DECISION = {
  project: 'PROJ', thesis: 'Offers are sent as PDF only', rationale: 'Clients print them.', level: 'binding', area: 'Offers',
}

// --- dry run ------------------------------------------------------------------------

test('dry_run defaults to true on add_decision, add_question and close_question', async () => {
  const client = fakeJira()
  const tools = setup(client)
  const outs = [
    await tools.get('add_decision').handler(DECISION),
    await tools.get('add_question').handler({ project: 'PROJ', question: 'Logo on page 1?', closes_when: 'A client call.', section: 'Client decision', area: 'Offers' }),
    await tools.get('close_question').handler({ key: 'PROJ-77', decision: 'PROJ-110' }),
  ]
  for (const out of outs) {
    assert.equal(out.isError, undefined, text(out))
    assert.match(text(out), /^DRY RUN — nothing written/)
  }
  assert.deepEqual(writes(client), [])
  assert.equal(writeBudgetStatus(CONFIG).total.used, 0)
})

// --- refusals -----------------------------------------------------------------------

test('add_decision refusals write nothing', async () => {
  const cases = [
    [{ rationale: '  ' }, /needs its reason.*use add_question/],
    [{ thesis: 'x'.repeat(256) }, /256 characters, more than Jira's 255/],
    [{ overturns: 'PROJ-110', refines: 'PROJ-110', still_stands: 'x' }, /overturns or refines, not both/],
    [{ refines: 'PROJ-110' }, /refines needs still_stands/],
    [{ level: 'core' }, /level must be one of: binding, implementation/],
    [{ level: 'implementation' }, /implementation decision belongs to one story/],
    [{ kind: 'legal' }, /kind must be one of: business, technical, process/],
    [{ area: 'Offer' }, /No epic named "Offer".*Closest: PROJ-58/],
    [{ overturns: 'PROJ-111' }, /overturns must name a decision in force; PROJ-111/],
    [{ overturns: 'PROJ-112' }, /overturns must name a decision in force; PROJ-112/],
    [{ overturns: 'PROJ-77' }, /overturns must name a decision; PROJ-77 is a Question/],
    [{ answers: 'PROJ-78' }, /answers must name an open question; PROJ-78/],
    [{ concerns: ['PROJ-58'] }, /PROJ-58 is an epic/],
    [{ concerns: ['OTHER-1'] }, /every key must be in PROJ: OTHER-1/],
    [{ thesis: 'Offers are sent by mail' }, /PROJ-110 already says this/],
  ]
  for (const [extra, pattern] of cases) {
    const client = fakeJira()
    const result = await setup(client).get('add_decision').handler({ ...DECISION, ...extra, dry_run: false })
    assert.equal(result.isError, true, `${JSON.stringify(extra)} should be refused`)
    assert.match(text(result), pattern)
    assert.deepEqual(writes(client), [], `${JSON.stringify(extra)} wrote something`)
  }
})

test('an already superseded decision cannot be overturned', async () => {
  const client = fakeJira()
  client.issues.get('PROJ-111').status = S.in_force
  client.issues.get('PROJ-110').links = []
  // PROJ-111 is in force but already superseded by PROJ-110.
  client.issues.get('PROJ-111').links.push({ id: '1', type: { id: '10600' }, inwardIssue: { key: 'PROJ-110' } })
  const result = await setup(client).get('add_decision').handler({ ...DECISION, overturns: 'PROJ-111', dry_run: false })
  assert.match(text(result), /PROJ-111 is already superseded by PROJ-110/)
})

test('add_question refusals write nothing', async () => {
  const base = { project: 'PROJ', question: 'Logo on page 1?', closes_when: 'A client call.', section: 'Client decision', area: 'Offers', dry_run: false }
  const cases = [
    [{ closes_when: '' }, /needs what will close it/],
    [{ section: 'Soon' }, /section must be one of: Blocking next steps, Client decision/],
    [{ recommended_level: 'binding' }, /recommended_level needs a recommendation/],
    [{ recommendation: 'Yes.', recommended_level: 'core' }, /recommended_level must be one of/],
    [{ overturns: 'PROJ-78' }, /overturns must name an open question; PROJ-78/],
    [{ question: 'PDF or link?' }, /PROJ-77 already says this/],
  ]
  for (const [extra, pattern] of cases) {
    const client = fakeJira()
    const result = await setup(client).get('add_question').handler({ ...base, ...extra })
    assert.equal(result.isError, true, JSON.stringify(extra))
    assert.match(text(result), pattern)
    assert.deepEqual(writes(client), [])
  }
})

test('a missing profile role is refused with its name, before any write', async () => {
  const profile = structuredClone(PROFILE)
  delete profile.transitions.accept
  const client = fakeJira({ profile })
  const result = await setup(client).get('add_decision').handler({ ...DECISION, dry_run: false })
  assert.match(text(result), /Transition accept from proposed is not in the register profile/)
  assert.deepEqual(writes(client), [])
})

test('a transition screen without the field is refused before any write', async () => {
  const workflow = { ...WORKFLOW, [S.in_force]: WORKFLOW[S.in_force].map((t) => (t.id === '31' ? { ...t, fields: [] } : t)) }
  const client = fakeJira({ workflow })
  const result = await setup(client).get('add_decision').handler({ ...DECISION, refines: 'PROJ-110', still_stands: 'Mail stays for invoices.', dry_run: false })
  assert.match(text(result), /PROJ-110: the supersede_partially screen has no field customfield_12004/)
  assert.deepEqual(writes(client), [])
})

test('the budget is asserted for both kinds up front', async () => {
  const client = fakeJira()
  const result = await setup(client, { ...CONFIG, writeBudget: { creates: 0, total: 50 } }).get('add_decision').handler({ ...DECISION, dry_run: false })
  assert.match(text(result), /Session write limit/)
  assert.deepEqual(writes(client), [])
})

// --- writes -------------------------------------------------------------------------

test('add_decision: create body, accept, links from the new decision; read back clean', async () => {
  const client = fakeJira()
  const result = await setup(client).get('add_decision').handler({
    ...DECISION, kind: 'Business', areas: ['Notifications'], concerns: ['PROJ-201'], not_included: 'Invoices.', dry_run: false,
  })
  const out = text(result)
  assert.equal(result.isError, undefined, out)
  const [create, ...rest] = writes(client)
  const fields = create.args[0]
  assert.deepEqual(fields.project, { key: 'PROJ' })
  assert.deepEqual(fields.issuetype, { id: '10500' })
  assert.equal(fields.summary, 'Offers are sent as PDF only')
  assert.deepEqual(fields.customfield_12001, { value: 'binding' })
  assert.deepEqual(fields.customfield_12010, { value: 'business' })
  assert.equal(fields.customfield_12002, 'Clients print them.')
  assert.equal(fields.customfield_12003, 'Invoices.')
  assert.match(fields.customfield_12005, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d{4}$/)
  assert.equal(fields.customfield_10008, 'PROJ-58')
  assert.deepEqual(fields.labels, ['ai-generated'])
  assert.deepEqual(rest.map((c) => [c.name, ...c.args]), [
    ['doTransition', 'PROJ-500', '11', {}],
    ['linkIssues', { type: 'Concerns', from: 'PROJ-500', to: 'PROJ-200' }],
    ['linkIssues', { type: 'Concerns area', from: 'PROJ-500', to: 'PROJ-60' }],
  ])
  assert.match(out, /^Decision recorded — done\.\nPROJ-500 — https:\/\/jira\.example\.pl\/browse\/PROJ-500/)
  assert.match(out, /Read back: everything as written\./)
  assert.equal(writeBudgetStatus(CONFIG).creates.used, 1)
  assert.equal(writeBudgetStatus(CONFIG).total.used, 4)
})

test('add_decision overturns: supersedes link first, then supersede on the old decision', async () => {
  const client = fakeJira()
  const out = text(await setup(client).get('add_decision').handler({ ...DECISION, overturns: 'PROJ-110', dry_run: false }))
  const tail = writes(client).slice(-2).map((c) => [c.name, ...c.args])
  assert.deepEqual(tail, [
    ['linkIssues', { type: 'Supersedes', from: 'PROJ-500', to: 'PROJ-110' }],
    ['doTransition', 'PROJ-110', '21', {}],
  ])
  assert.equal(client.issues.get('PROJ-110').status, S.superseded)
  assert.match(out, /Read back: everything as written/)
})

test('add_decision refines: supersede partially carries Still stands on the transition screen', async () => {
  const client = fakeJira()
  await setup(client).get('add_decision').handler({ ...DECISION, refines: 'PROJ-110', still_stands: 'Invoices still go by mail.', dry_run: false })
  const last = writes(client).at(-1)
  assert.deepEqual([last.name, ...last.args], ['doTransition', 'PROJ-110', '31', { fields: { customfield_12004: 'Invoices still go by mail.' } }])
  assert.equal(client.issues.get('PROJ-110').status, S.partial)
})

test('add_decision answers: resolves link, then resolve with the thesis as the answer', async () => {
  const client = fakeJira()
  await setup(client).get('add_decision').handler({ ...DECISION, answers: 'PROJ-77', dry_run: false })
  const tail = writes(client).slice(-2).map((c) => [c.name, ...c.args])
  assert.deepEqual(tail, [
    ['linkIssues', { type: 'Resolves', from: 'PROJ-500', to: 'PROJ-77' }],
    ['doTransition', 'PROJ-77', '71', { fields: { customfield_12006: 'Offers are sent as PDF only' } }],
  ])
})

test('add_question overturns: link from the new question, then resolve the old one naming it', async () => {
  const client = fakeJira()
  const result = await setup(client).get('add_question').handler({
    project: 'PROJ', question: 'PDF, link or both?', closes_when: 'A client call.', section: 'blocking next steps', area: 'PROJ-58',
    assignee: 'pm.user', recommendation: 'Both.', recommended_level: 'binding', context: 'From the **call**.', overturns: 'PROJ-77', dry_run: false,
  })
  assert.equal(result.isError, undefined, text(result))
  const [create, link, transition] = writes(client)
  assert.deepEqual(create.args[0].customfield_12021, { id: '13001' })
  assert.deepEqual(create.args[0].assignee, { name: 'pm.user' })
  assert.deepEqual(create.args[0].customfield_12023, { value: 'binding' })
  assert.equal(create.args[0].description, 'From the *call*.')
  assert.deepEqual(link.args[0], { type: 'Supersedes', from: 'PROJ-500', to: 'PROJ-77' })
  assert.deepEqual([transition.name, ...transition.args], ['doTransition', 'PROJ-77', '71', { fields: { customfield_12006: 'Repeated by PROJ-500.' } }])
})

test('close_question accepts a partially superseded decision and refuses a proposed one', async () => {
  const client = fakeJira()
  const tools = setup(client)
  const refused = await tools.get('close_question').handler({ key: 'PROJ-77', decision: 'PROJ-111', dry_run: false })
  assert.match(text(refused), /PROJ-111 is not in force/)
  assert.deepEqual(writes(client), [])

  const ok = await tools.get('close_question').handler({ key: 'PROJ-77', decision: 'PROJ-112', dry_run: false })
  assert.equal(ok.isError, undefined, text(ok))
  assert.deepEqual(writes(client).map((c) => [c.name, ...c.args]), [
    ['linkIssues', { type: 'Resolves', from: 'PROJ-112', to: 'PROJ-77' }],
    ['doTransition', 'PROJ-77', '71', { fields: { customfield_12006: 'Partly replaced' } }],
  ])
})

// --- failures half-way ----------------------------------------------------------------

test('a later operation on the new issue is checked right before it and reported when missing', async () => {
  // This instance creates decisions directly in force, so Accept is not offered.
  const client = fakeJira({ initialStatus: { '10500': S.in_force } })
  const result = await setup(client).get('add_decision').handler({ ...DECISION, concerns: ['PROJ-200'], dry_run: false })
  const out = text(result)
  assert.equal(result.isError, undefined)
  assert.deepEqual(writes(client).map((c) => c.name), ['createIssue'])
  assert.match(out, /stopped after a failure/)
  assert.match(out, /FAILED: step 2 \(PROJ-500: accept → in force\): PROJ-500: transition accept is not offered/)
  assert.match(out, /not done: link PROJ-500 concerns PROJ-200/)
  assert.match(out, /Nothing was rolled back/)
})

test('a failure on the second link stops the later operations and is reported, not thrown', async () => {
  let links = 0
  const client = fakeJira()
  const realLink = client.linkIssues
  client.linkIssues = async (c, link) => {
    links += 1
    if (links === 2) throw new JiraError('Jira returned error 500')
    return realLink(c, link)
  }
  const result = await setup(client).get('add_decision').handler({
    ...DECISION, concerns: ['PROJ-200'], areas: ['PROJ-60'], overturns: 'PROJ-110', dry_run: false,
  })
  const out = text(result)
  assert.equal(result.isError, undefined)
  assert.match(out, /FAILED: step 4 \(link PROJ-500 concerns area PROJ-60\): Jira returned error 500/)
  assert.match(out, /not done: link PROJ-500 supersedes PROJ-110/)
  assert.match(out, /not done: PROJ-110: supersede → superseded/)
  assert.equal(client.issues.get('PROJ-110').status, S.in_force)
})

test('read-back differences are reported', async () => {
  const client = fakeJira()
  const realGet = client.getIssue
  client.getIssue = async (c, key, opts) => {
    const issue = await realGet(c, key, opts)
    if (key === 'PROJ-500') issue.fields.customfield_12002 = 'Something else'
    return issue
  }
  const out = text(await setup(client).get('add_decision').handler({ ...DECISION, dry_run: false }))
  assert.match(out, /Read-back differences \(1\):\n- PROJ-500: field customfield_12002 does not hold what was sent/)
})

// --- helpers ------------------------------------------------------------------------

test('sameValue: dates by instant, selects by value, text ignoring line endings', () => {
  assert.ok(sameValue('2026-11-30T07:21:00.000+0100', '2026-11-30T06:21:00.000+0000', true))
  assert.ok(!sameValue('2026-11-30T07:21:00.000+0100', '2026-11-30T07:21:00.000+0000', true))
  assert.ok(sameValue({ value: 'binding' }, { value: 'Binding', id: '1' }))
  assert.ok(sameValue({ id: '13001' }, { id: '13001', value: 'Blocking next steps' }))
  assert.ok(sameValue('a\nb', 'a\r\nb'))
  assert.ok(sameValue('PROJ-58', 'PROJ-58'))
  assert.match(jiraDateTime(new Date()), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d{4}$/)
})
