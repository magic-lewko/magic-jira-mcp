import { test } from 'node:test'
import assert from 'node:assert/strict'

import { registerTools } from '../../plugins/jira-tools/src/server.mjs'
import { registryTools } from '../../plugins/jira-tools/src/tools/index.mjs'
import {
  configFingerprint, createRegistryVisibility, isToolHandle, projectsInScope,
} from '../../plugins/jira-tools/src/registry/visibility.mjs'

const CONFIG = { server: 'https://jira.example.pl', token: 't', defaultProject: 'PROJ', projects: { OTHER: {} } }

/** An SDK-like tool handle that records state changes. */
function handle() {
  const h = { enabled: true, changes: [] }
  h.enable = () => { h.enabled = true; h.changes.push('enable') }
  h.disable = () => { h.enabled = false; h.changes.push('disable') }
  return h
}

/** A client whose property read answers per project. */
function client(byProject) {
  const reads = []
  return {
    reads,
    getProjectProperty: async (_c, project) => {
      reads.push(project)
      const value = byProject[project]
      if (value instanceof Error) throw value
      return value ?? null
    },
  }
}

const REGISTRY = { registry: { issueTypes: { decision: '10500' } } }

test('projectsInScope: the default project plus the local config projects, once each', () => {
  assert.deepEqual(projectsInScope({ defaultProject: 'proj', projects: { PROJ: {}, OTHER: {} } }), ['PROJ', 'OTHER'])
  assert.deepEqual(projectsInScope({}), [])
})

test('the register tools are disabled at start and enabled after a refresh that finds a profile', async () => {
  const handles = [handle(), handle()]
  const c = client({ OTHER: REGISTRY })
  const visibility = createRegistryVisibility({ handles, getConfig: () => CONFIG, client: c })
  assert.deepEqual(handles.map((h) => h.enabled), [false, false])

  assert.equal(await visibility.refresh(), true)
  assert.deepEqual(handles.map((h) => h.enabled), [true, true])
  assert.deepEqual(c.reads, ['PROJ', 'OTHER'])

  // Only tools whose state differs change: a second refresh sends nothing new.
  await visibility.refresh()
  assert.deepEqual(handles[0].changes, ['disable', 'enable'])
})

test('a failing profile read keeps the tools disabled', async () => {
  const handles = [handle()]
  const c = client({ PROJ: new Error('Jira returned error 500'), OTHER: null })
  const visibility = createRegistryVisibility({ handles, getConfig: () => CONFIG, client: c })
  assert.equal(await visibility.refresh(), false)
  assert.equal(handles[0].enabled, false)
})

test('no config keeps the tools disabled without any read', async () => {
  const handles = [handle()]
  const c = client({})
  const visibility = createRegistryVisibility({ handles, getConfig: () => null, client: c })
  assert.equal(await visibility.refresh(), false)
  assert.deepEqual(c.reads, [])
})

test('a refresh runs again when the config changes, and not when it does not', async () => {
  const handles = [handle()]
  const c = client({ NEW: REGISTRY })
  const visibility = createRegistryVisibility({ handles, getConfig: () => CONFIG, client: c })
  await visibility.refresh(CONFIG)
  assert.equal(handles[0].enabled, false)
  const readsAfterFirst = c.reads.length

  visibility.refreshIfConfigChanged(CONFIG)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(c.reads.length, readsAfterFirst, 'same config: no refresh')

  visibility.refreshIfConfigChanged({ ...CONFIG, defaultProject: 'NEW' })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(handles[0].enabled, true)
  assert.notEqual(configFingerprint(CONFIG), configFingerprint({ ...CONFIG, defaultProject: 'NEW' }))
})

test('a stub without handles (nothing or a Map) is tolerated and never refreshes', async () => {
  assert.equal(isToolHandle(undefined), false)
  assert.equal(isToolHandle(new Map()), false)
  for (const returned of [undefined, new Map()]) {
    const c = client({ PROJ: REGISTRY })
    const visibility = createRegistryVisibility({ handles: [returned], getConfig: () => CONFIG, client: c })
    assert.equal(visibility.active, false)
    assert.equal(await visibility.refresh(), false)
    visibility.refreshIfConfigChanged(CONFIG)
    assert.deepEqual(c.reads, [])
  }
})

test('registerTools disables exactly the register tools on a server that returns handles', () => {
  const handles = new Map()
  const server = {
    registerTool: (name) => {
      const h = handle()
      handles.set(name, h)
      return h
    },
  }
  registerTools(server, { getConfig: () => null, client: client({}) })
  for (const tool of registryTools) assert.equal(handles.get(tool.name).enabled, false, tool.name)
  for (const name of ['search_issues', 'create_issue', 'get_registry_profile', 'set_registry_profile', 'check_registry_profile']) {
    assert.equal(handles.get(name).enabled, true, name)
  }
  assert.equal(registryTools.length, 17)
})
