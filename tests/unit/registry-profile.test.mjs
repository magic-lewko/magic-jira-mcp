import { test } from 'node:test'
import assert from 'node:assert/strict'

import { JiraError } from '../../plugins/jira-tools/src/jira-client.mjs'
import {
  loadRegistryProfile, mergeProfile, parseRegistryProfile, requireRegistryProfile, requireRole, saveRegistryProfile,
} from '../../plugins/jira-tools/src/registry/profile.mjs'

const CONFIG = { server: 'https://jira.example.pl', token: 't' }

/** A full-enough profile, with neutral ids. */
const PROFILE = {
  issueTypes: { decision: '10500', question: '10501' },
  fields: { level: 'customfield_12001', rationale: 'customfield_12002' },
  statuses: { in_force: '11401', partially_superseded: '11402', open: '1' },
  transitions: { supersede_partially: { in_force: '31' }, revert_supersede: { partially_superseded: '61' } },
  linkTypes: { supersedes: { id: '10600', name: 'Supersedes', inward: 'is superseded by', outward: 'supersedes' } },
  sectionOptions: [{ id: '13001', value: 'Blocking next steps' }, { id: '13002', value: 'Can wait' }],
  levelOptions: ['binding', 'implementation'],
  names: { 'fields.level': 'Level' },
}

/** A client keeping one property value in memory. */
function propertyClient(initial) {
  const state = { value: initial, writes: [] }
  return {
    state,
    getProjectProperty: async (_c, project, key) => {
      assert.equal(project, 'PROJ')
      assert.equal(key, 'jira-tools')
      return state.value
    },
    setProjectProperty: async (_c, project, key, value) => {
      state.writes.push({ project, key, value })
      state.value = value
    },
  }
}

test('profile round-trips through save and load, keeping the component rules', async () => {
  const rules = [{ component: 'Frontend', assignees: ['anowak'] }]
  const client = propertyClient({ componentRules: rules })
  await saveRegistryProfile(CONFIG, client, 'PROJ', PROFILE)
  assert.equal(client.state.writes.length, 1)
  assert.deepEqual(client.state.value.componentRules, rules)
  const { profile, warning } = await loadRegistryProfile(CONFIG, client, 'PROJ')
  assert.equal(warning, undefined)
  assert.deepEqual(profile, PROFILE)
})

test('saving over a property that is not an object starts from an empty object', async () => {
  const client = propertyClient('garbage')
  await saveRegistryProfile(CONFIG, client, 'PROJ', PROFILE)
  assert.deepEqual(client.state.value, { registry: PROFILE })
})

test('no registry key means no register; an invalid one is ignored with a warning', () => {
  assert.deepEqual(parseRegistryProfile(null), { profile: null })
  assert.deepEqual(parseRegistryProfile({ componentRules: [] }), { profile: null })
  const broken = parseRegistryProfile({ registry: { issueTypes: { decision: 42 } } }, 'PROJ')
  assert.equal(broken.profile, null)
  assert.match(broken.warning, /register profile of PROJ is not valid/)
})

test('a partial profile is valid', () => {
  const { profile } = parseRegistryProfile({ registry: { issueTypes: { decision: '10500' } } })
  assert.deepEqual(profile, { issueTypes: { decision: '10500' } })
})

test('requireRegistryProfile refuses a project without a profile and says how to create it', async () => {
  const client = propertyClient(null)
  await assert.rejects(
    () => requireRegistryProfile(CONFIG, client, 'PROJ'),
    (err) => err instanceof JiraError && /PROJ has no register profile/.test(err.message) && /registry-config/.test(err.message),
  )
})

test('mergeProfile keeps stored roles, replaces rediscovered ones and merges transitions per status', () => {
  const discovered = {
    fields: { level: 'customfield_99999', kind: 'customfield_12010' },
    transitions: { revert_supersede: { superseded: '51' }, accept: { proposed: '11' } },
    sectionOptions: [{ id: '13003', value: 'Client decision' }],
    names: { 'fields.kind': 'Kind' },
    updatedBy: 'pm.user',
  }
  const merged = mergeProfile(PROFILE, discovered)
  assert.equal(merged.fields.level, 'customfield_99999')
  assert.equal(merged.fields.rationale, 'customfield_12002')
  assert.equal(merged.fields.kind, 'customfield_12010')
  assert.deepEqual(merged.transitions.revert_supersede, { partially_superseded: '61', superseded: '51' })
  assert.deepEqual(merged.transitions.accept, { proposed: '11' })
  assert.deepEqual(merged.transitions.supersede_partially, { in_force: '31' })
  assert.deepEqual(merged.sectionOptions, [{ id: '13003', value: 'Client decision' }])
  assert.deepEqual(merged.levelOptions, ['binding', 'implementation'])
  assert.deepEqual(merged.names, { 'fields.level': 'Level', 'fields.kind': 'Kind' })
  assert.equal(merged.updatedBy, 'pm.user')
  assert.deepEqual(mergeProfile(null, { fields: { level: 'x' } }), { fields: { level: 'x' } })
})

test('requireRole returns ids and names a missing role, with the from-status for transitions', () => {
  assert.equal(requireRole(PROFILE, 'fields.level'), 'customfield_12001')
  assert.equal(requireRole(PROFILE, 'transitions.revert_supersede', 'partially_superseded'), '61')
  assert.equal(requireRole(PROFILE, 'linkTypes.supersedes').name, 'Supersedes')
  assert.throws(() => requireRole(PROFILE, 'fields.answer'), /Field answer is not in the register profile/)
  assert.throws(
    () => requireRole(PROFILE, 'transitions.revert_supersede', 'superseded'),
    /Transition revert_supersede from superseded is not in the register profile.*sample issue in that status/,
  )
})
