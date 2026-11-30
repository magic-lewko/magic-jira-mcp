import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { registerTools } from '../../plugins/jira-tools/src/server.mjs'
import { JiraError } from '../../plugins/jira-tools/src/jira-client.mjs'
import { resetWriteBudget, writeBudgetStatus } from '../../plugins/jira-tools/src/write-guard.mjs'
import { discoverProfile } from '../../plugins/jira-tools/src/registry/discovery.mjs'

const CONFIG = { server: 'https://jira.example.pl', token: 't', writeBudget: { creates: 10, total: 30 } }

beforeEach(() => resetWriteBudget())

// --- a neutral register instance ------------------------------------------------

const PROJECT = {
  key: 'PROJ',
  issueTypes: [
    { id: '10001', name: 'Story' },
    { id: '10500', name: 'Decision' },
    { id: '10501', name: 'Question' },
  ],
}

const STATUSES = [
  { id: '10001', statuses: [{ id: '3', name: 'In Progress' }] },
  {
    id: '10500',
    statuses: [
      { id: '11400', name: 'Proposed' }, { id: '11401', name: 'In force' },
      { id: '11403', name: 'Superseded' }, { id: '11402', name: 'Partially superseded' },
    ],
  },
  // Localised system statuses: matched by their fixed ids 1 and 5.
  { id: '10501', statuses: [{ id: '1', name: 'Offen' }, { id: '5', name: 'Erledigt' }] },
]

const select = (values) => values.map((value, i) => ({ id: String(13000 + i), value }))

const CREATE_META = {
  projects: [{
    issuetypes: [
      {
        id: '10500',
        fields: {
          summary: { name: 'Summary' },
          customfield_12001: { name: 'Level', allowedValues: select(['binding', 'implementation']) },
          customfield_12010: { name: 'Kind', allowedValues: select(['business', 'technical', 'process']) },
          customfield_12002: { name: 'Rationale' },
          customfield_12003: { name: 'Not included' },
          customfield_12005: { name: 'Decision date' },
        },
      },
      {
        id: '10501',
        fields: {
          customfield_12020: { name: 'Closes when' },
          customfield_12021: { name: 'Section', allowedValues: select(['Blocking next steps', 'Client decision', 'Can wait']) },
          customfield_12022: { name: 'Recommendation' },
          customfield_12023: { name: 'Recommended level', allowedValues: select(['binding', 'implementation']) },
        },
      },
    ],
  }],
}

/** The global field list holds every field, the create-screen ones included. */
const FIELDS = [
  { id: 'summary', name: 'Summary' },
  ...CREATE_META.projects[0].issuetypes.flatMap((t) => Object.entries(t.fields))
    .filter(([id]) => id.startsWith('customfield_'))
    .map(([id, f]) => ({ id, name: f.name })),
  { id: 'customfield_12004', name: 'Still stands' },
  { id: 'customfield_12006', name: 'Answer' },
  { id: 'customfield_99001', name: 'Level' }, // another "Level", outside the register create screen
]

const LINK_TYPES = {
  issueLinkTypes: [
    { id: '10000', name: 'Relates', inward: 'relates to', outward: 'relates to' },
    { id: '10600', name: 'Supersedes', inward: 'is superseded by', outward: 'supersedes' },
    { id: '10601', name: 'Resolves', inward: 'is resolved by', outward: 'resolves' },
    { id: '10602', name: 'Concerns', inward: 'has a decision or question', outward: 'concerns' },
    { id: '10603', name: 'Concerns area', inward: 'area has a decision', outward: 'concerns area' },
  ],
}

/** Sample issues with localised transition names: matched by target status. */
const SAMPLES = {
  'PROJ-11': {
    fields: { issuetype: { id: '10500' }, status: { id: '11401', name: 'In force' } },
    transitions: [
      { id: '21', name: 'Ersetzen', to: { id: '11403' } },
      { id: '31', name: 'Teilweise ersetzen', to: { id: '11402' } },
      { id: '41', name: 'Zurück', to: { id: '11400' } },
    ],
    editmeta: { fields: {} },
  },
  'PROJ-12': {
    fields: { issuetype: { id: '10500' }, status: { id: '11402', name: 'Partially superseded' } },
    transitions: [{ id: '61', name: 'Revert supersession', to: { id: '11401' } }],
    editmeta: { fields: {} },
  },
  'PROJ-13': {
    fields: { issuetype: { id: '10001' }, status: { id: '3', name: 'In Progress' } },
    transitions: [],
  },
}

/** A client over the instance above, keeping the property in memory. */
function instance({ property = null, overrides = {} } = {}) {
  const state = { property, writes: 0 }
  const client = {
    state,
    getProject: async () => PROJECT,
    getProjectStatuses: async () => STATUSES,
    getCreateMeta: async () => CREATE_META,
    listFields: async () => FIELDS,
    listIssueLinkTypes: async () => LINK_TYPES,
    getIssueEditMeta: async (_c, key) => {
      if (!SAMPLES[key]) throw new JiraError(`${key} not found`, { status: 404 })
      return SAMPLES[key]
    },
    getProjectProperty: async () => state.property,
    setProjectProperty: async (_c, _p, _k, value) => { state.writes += 1; state.property = value },
    getMyself: async () => ({ name: 'pm.user' }),
    searchIssues: async () => ({ issues: [], total: 0, startAt: 0 }),
    ...overrides,
  }
  return client
}

function setup(client) {
  const tools = new Map()
  const server = { registerTool: (name, cfg, handler) => tools.set(name, { cfg, handler }) }
  registerTools(server, { getConfig: () => CONFIG, client })
  return tools
}

// --- discovery ------------------------------------------------------------------

test('discovery fills every role from the catalogs, with options in order', async () => {
  const { discovered, unmatched } = await discoverProfile(CONFIG, instance(), 'PROJ', { samples: ['PROJ-11', 'PROJ-12'] })
  assert.deepEqual(discovered.issueTypes, { decision: '10500', question: '10501' })
  assert.deepEqual(discovered.statuses, {
    proposed: '11400', in_force: '11401', superseded: '11403', partially_superseded: '11402', open: '1', resolved: '5',
  })
  assert.equal(discovered.fields.level, 'customfield_12001', 'Level comes from the decision create screen, not the global list')
  assert.equal(discovered.fields.still_stands, 'customfield_12004')
  assert.equal(discovered.fields.answer, 'customfield_12006')
  assert.deepEqual(discovered.sectionOptions.map((o) => o.value), ['Blocking next steps', 'Client decision', 'Can wait'])
  assert.deepEqual(discovered.levelOptions, ['binding', 'implementation'])
  assert.deepEqual(discovered.kindOptions, ['business', 'technical', 'process'])
  assert.deepEqual(discovered.recommendedLevelOptions, ['binding', 'implementation'])
  assert.deepEqual(discovered.linkTypes.concerns_area, {
    id: '10603', name: 'Concerns area', inward: 'area has a decision', outward: 'concerns area',
  })
  assert.deepEqual(discovered.transitions, {
    supersede: { in_force: '21' },
    supersede_partially: { in_force: '31' },
    revert_accept: { in_force: '41' },
    revert_supersede: { partially_superseded: '61' },
  })
  assert.deepEqual(unmatched, [])
})

test('an unmatched field is listed with candidates, and a names override matches it', async () => {
  const meta = structuredClone(CREATE_META)
  const decision = meta.projects[0].issuetypes[0]
  decision.fields.customfield_12002 = { name: 'Why' }
  const client = instance({ overrides: { getCreateMeta: async () => meta } })

  const first = await discoverProfile(CONFIG, client, 'PROJ')
  const miss = first.unmatched.find((u) => u.path === 'fields.rationale')
  assert.equal(miss.reason, 'none')
  assert.ok(miss.candidates.some((c) => c.name === 'Why' && c.id === 'customfield_12002'))

  const second = await discoverProfile(CONFIG, client, 'PROJ', { names: { 'fields.rationale': 'Why' } })
  assert.equal(second.discovered.fields.rationale, 'customfield_12002')
  assert.deepEqual(second.discovered.names, { 'fields.rationale': 'Why' })
})

test('two fields with the same name leave the role unmatched; a field-id override resolves it', async () => {
  const fields = [...FIELDS, { id: 'customfield_99002', name: 'Answer' }]
  const client = instance({ overrides: { listFields: async () => fields } })
  const first = await discoverProfile(CONFIG, client, 'PROJ')
  const miss = first.unmatched.find((u) => u.path === 'fields.answer')
  assert.equal(miss.reason, 'several')
  assert.deepEqual(miss.candidates.map((c) => c.id).sort(), ['customfield_12006', 'customfield_99002'])

  const second = await discoverProfile(CONFIG, client, 'PROJ', { names: { 'fields.answer': 'customfield_99002' } })
  assert.equal(second.discovered.fields.answer, 'customfield_99002')
})

test('a sample that is not a register issue is refused', async () => {
  await assert.rejects(
    () => discoverProfile(CONFIG, instance(), 'PROJ', { samples: ['PROJ-13'] }),
    /PROJ-13 is not a register issue/,
  )
})

// --- set_registry_profile ---------------------------------------------------------

test('set_registry_profile: the dry run writes nothing and shows what is still missing', async () => {
  const client = instance()
  const result = await setup(client).get('set_registry_profile').handler({ project: 'proj', samples: ['PROJ-11'] })
  const text = result.content[0].text
  assert.equal(result.isError, undefined)
  assert.match(text, /^Preview, nothing saved/)
  assert.match(text, /transitions\.accept from proposed/)
  assert.equal(client.state.writes, 0)
  assert.equal(writeBudgetStatus(CONFIG).total.used, 0)
})

test('set_registry_profile: a real run writes once, keeps other keys, and a second run merges', async () => {
  const rules = [{ component: 'Frontend', assignees: ['anowak'] }]
  const client = instance({ property: { componentRules: rules } })
  const tools = setup(client)

  await tools.get('set_registry_profile').handler({ project: 'PROJ', samples: ['PROJ-11'], dry_run: false })
  assert.equal(client.state.writes, 1)
  assert.deepEqual(client.state.property.componentRules, rules)
  assert.equal(client.state.property.registry.updatedBy, 'pm.user')
  assert.deepEqual(client.state.property.registry.transitions.supersede, { in_force: '21' })

  await tools.get('set_registry_profile').handler({
    project: 'PROJ', samples: ['PROJ-12'], names: { 'fields.kind': 'Kind' }, dry_run: false,
  })
  const registry = client.state.property.registry
  assert.deepEqual(registry.transitions.supersede, { in_force: '21' }, 'kept from the first run')
  assert.deepEqual(registry.transitions.revert_supersede, { partially_superseded: '61' })
  assert.deepEqual(registry.names, { 'fields.kind': 'Kind' })
  assert.equal(writeBudgetStatus(CONFIG).total.used, 2)
})

test('set_registry_profile: samples from another project are refused before any call', async () => {
  const result = await setup(instance()).get('set_registry_profile').handler({ project: 'PROJ', samples: ['OTHER-1'] })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /Samples must be issues of PROJ: OTHER-1/)
})

test('set_registry_profile: no permission gives a clear message', async () => {
  const client = instance({
    overrides: { setProjectProperty: async () => { throw new JiraError('Jira returned error 403', { status: 403 }) } },
  })
  const result = await setup(client).get('set_registry_profile').handler({ project: 'PROJ', dry_run: false })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /Administer Projects/)
})

// --- get_registry_profile / check_registry_profile -------------------------------

test('get_registry_profile: no profile says how to set it up; a profile shows the JQL clause', async () => {
  const empty = await setup(instance()).get('get_registry_profile').handler({ project: 'PROJ' })
  assert.match(empty.content[0].text, /No register profile in PROJ.*registry-config/)

  const client = instance({ property: { registry: { issueTypes: { decision: '10500', question: '10501' } } } })
  const text = (await setup(client).get('get_registry_profile').handler({ project: 'PROJ' })).content[0].text
  assert.match(text, /issuetype not in \(10500, 10501\)/)
  assert.match(text, /Missing: .*fields\.level/)
})

test('check_registry_profile: without samples, transitions and edit screens are unverifiable', async () => {
  const { discovered } = await discoverProfile(CONFIG, instance(), 'PROJ')
  const client = instance({ property: { registry: discovered } })
  const text = (await setup(client).get('check_registry_profile').handler({ project: 'PROJ' })).content[0].text
  assert.match(text, /unverifiable \(no sample issues given\)/)
  assert.match(text, /No problems found/)
})

test('check_registry_profile: a partially superseded sample gives no edit-screen failure; its transition is checked', async () => {
  const { discovered } = await discoverProfile(CONFIG, instance(), 'PROJ', { samples: ['PROJ-11', 'PROJ-12'] })
  const profile = { ...discovered, transitions: { ...discovered.transitions, revert_supersede: { partially_superseded: '99' } } }
  const client = instance({ property: { registry: profile } })
  const text = (await setup(client).get('check_registry_profile').handler({ project: 'PROJ', samples: ['PROJ-12'] })).content[0].text
  assert.match(text, /PROJ-12 \(partially_superseded\): not editable by workflow \(expected\)/)
  assert.match(text, /transition revert_supersede \(99\) is not offered from partially_superseded/)
  assert.doesNotMatch(text, /edit screen/)
})

test('check_registry_profile: an editable sample missing a field on its edit screen is a problem', async () => {
  const { discovered } = await discoverProfile(CONFIG, instance(), 'PROJ', { samples: ['PROJ-11'] })
  const client = instance({ property: { registry: discovered } })
  const text = (await setup(client).get('check_registry_profile').handler({ project: 'PROJ', samples: ['PROJ-11'] })).content[0].text
  assert.match(text, /PROJ-11: field level is not on the edit screen/)
})
