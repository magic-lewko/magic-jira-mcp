import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'

import {
  expandKeys, jiraFetch, searchIssues, getSprintIssues, listBoards, linkIssues, createSprint, JiraError,
  doTransition, deleteIssueLink, getIssueEditMeta, getCreateMeta, getProjectStatuses,
} from '../../plugins/jira-tools/src/jira-client.mjs'

const CONFIG = { server: 'https://jira.example.pl', token: 'secret-token' }

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

/** Install a fetch mock returning queued responses; records requests. */
function mockFetch(responses) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    const next = responses.shift()
    if (!next) throw new Error('mockFetch: no response queued')
    if (next instanceof Error) throw next
    return {
      ok: next.status < 400,
      status: next.status,
      json: async () => next.body,
      text: async () => (typeof next.body === 'string' ? next.body : JSON.stringify(next.body)),
    }
  }
  return calls
}

// --- expandKeys -------------------------------------------------------------

test('expandKeys: full and short ranges, singles, mixed, dedup', () => {
  assert.deepEqual(expandKeys(['PROJ-98..PROJ-101']), ['PROJ-98', 'PROJ-99', 'PROJ-100', 'PROJ-101'])
  assert.deepEqual(expandKeys(['PROJ-98..101']), ['PROJ-98', 'PROJ-99', 'PROJ-100', 'PROJ-101'])
  assert.deepEqual(expandKeys(['PROJ-1']), ['PROJ-1'])
  assert.deepEqual(expandKeys(['PROJ-1', 'PROJ-3..4', 'proj-1']), ['PROJ-1', 'PROJ-3', 'PROJ-4'])
  assert.deepEqual(expandKeys(['ABC2-7..8']), ['ABC2-7', 'ABC2-8'])
  assert.deepEqual(expandKeys([]), [])
})

// --- jiraFetch error mapping ------------------------------------------------

test('401 → PAT renewal instruction, without the token', async () => {
  mockFetch([{ status: 401, body: 'Unauthorized' }])
  await assert.rejects(
    () => jiraFetch(CONFIG, '/rest/api/2/myself', { what: 'test' }),
    (err) => {
      assert.ok(err instanceof JiraError)
      assert.match(err.message, /Personal Access Tokens/)
      assert.ok(!err.message.includes(CONFIG.token))
      return true
    },
  )
})

test('404 → "Not found" with resource name', async () => {
  mockFetch([{ status: 404, body: '' }])
  await assert.rejects(
    () => jiraFetch(CONFIG, '/rest/api/2/issue/PROJ-999', { what: 'PROJ-999' }),
    /Not found: PROJ-999 \(404\)/,
  )
})

test('500 → status + first 300 chars of body only', async () => {
  mockFetch([{ status: 500, body: 'X'.repeat(1000) }])
  await assert.rejects(
    () => jiraFetch(CONFIG, '/rest/api/2/search', { what: 'search' }),
    (err) => {
      assert.match(err.message, /error 500/)
      assert.ok(err.message.length < 400)
      return true
    },
  )
})

test('timeout → readable message, no token', async () => {
  const timeoutErr = new Error('The operation was aborted due to timeout')
  timeoutErr.name = 'TimeoutError'
  mockFetch([timeoutErr])
  await assert.rejects(
    () => jiraFetch(CONFIG, '/rest/api/2/search', { what: 'search' }),
    (err) => {
      assert.match(err.message, /timed out/)
      assert.ok(!err.message.includes(CONFIG.token))
      return true
    },
  )
})

test('network error → connection message, no token', async () => {
  mockFetch([Object.assign(new Error('getaddrinfo ENOTFOUND'), { name: 'TypeError' })])
  await assert.rejects(
    () => jiraFetch(CONFIG, '/rest/api/2/search'),
    (err) => {
      assert.match(err.message, /Could not connect/)
      assert.ok(!err.message.includes(CONFIG.token))
      return true
    },
  )
})

test('sends Bearer auth header and JSON accept', async () => {
  const calls = mockFetch([{ status: 200, body: {} }])
  await jiraFetch(CONFIG, '/rest/api/2/myself')
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${CONFIG.token}`)
  assert.equal(calls[0].init.headers.Accept, 'application/json')
})

// --- searchIssues -----------------------------------------------------------

test('searchIssues: builds query, caps maxResults at 100, returns page meta', async () => {
  const calls = mockFetch([{ status: 200, body: { issues: [{ key: 'PROJ-1' }], total: 250, startAt: 0 } }])
  const result = await searchIssues(CONFIG, { jql: 'project = PROJ', maxResults: 500 })
  const url = new URL(calls[0].url)
  assert.equal(url.searchParams.get('jql'), 'project = PROJ')
  assert.equal(url.searchParams.get('maxResults'), '100')
  assert.equal(result.total, 250)
  assert.deepEqual(result.issues.map((i) => i.key), ['PROJ-1'])
})

// --- pagination -------------------------------------------------------------

test('getSprintIssues: collects all pages of {issues,total}', async () => {
  const page = (keys, total) => ({ status: 200, body: { issues: keys.map((k) => ({ key: k })), total } })
  mockFetch([page(['A-1', 'A-2'], 3), page(['A-3'], 3)])
  const { issues, total } = await getSprintIssues(CONFIG, 42)
  assert.equal(total, 3)
  assert.deepEqual(issues.map((i) => i.key), ['A-1', 'A-2', 'A-3'])
})

test('listBoards: collects {values,isLast} pages and passes project filter', async () => {
  const calls = mockFetch([
    { status: 200, body: { values: [{ id: 1 }], isLast: false } },
    { status: 200, body: { values: [{ id: 2 }], isLast: true } },
  ])
  const boards = await listBoards(CONFIG, { project: 'PROJ' })
  assert.deepEqual(boards.map((b) => b.id), [1, 2])
  assert.equal(new URL(calls[0].url).searchParams.get('projectKeyOrId'), 'PROJ')
})

// --- issue links ------------------------------------------------------------

test('linkIssues: `from` is the source — sent as inwardIssue (Jira Server semantics)', async () => {
  // Verified live on Jira Server 8.21.0: POST {inwardIssue: A, outwardIssue: B, type: Blocks}
  // records "A blocks B". Sending `from` as outwardIssue (<= 0.6.0) reversed every link.
  const calls = mockFetch([{ status: 201, body: '' }])
  const result = await linkIssues(CONFIG, { type: 'Blocks', from: 'PROJ-1', to: 'PROJ-2' })
  assert.equal(result, null)
  assert.equal(calls[0].url, 'https://jira.example.pl/rest/api/2/issueLink')
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    type: { name: 'Blocks' },
    inwardIssue: { key: 'PROJ-1' },
    outwardIssue: { key: 'PROJ-2' },
  })
})

// --- sprints ----------------------------------------------------------------

test('createSprint: POSTs name + originBoardId, adds goal and dates only when given', async () => {
  const calls = mockFetch([
    { status: 201, body: { id: 99, name: 'Sprint 13', state: 'future' } },
    { status: 201, body: { id: 100, name: 'Sprint 14', state: 'future' } },
  ])
  const sprint = await createSprint(CONFIG, { boardId: 7, name: 'Sprint 13' })
  assert.equal(sprint.id, 99)
  assert.equal(calls[0].url, 'https://jira.example.pl/rest/agile/1.0/sprint')
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init.body), { name: 'Sprint 13', originBoardId: 7 })

  const start = '2026-10-06T09:00:00.000+02:00'
  const end = '2026-10-20T17:00:00.000+02:00'
  await createSprint(CONFIG, { boardId: 7, name: 'Sprint 14', goal: 'Ship', startDate: start, endDate: end })
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    name: 'Sprint 14', originBoardId: 7, goal: 'Ship', startDate: start, endDate: end,
  })
})

// --- register additions -----------------------------------------------------

test('doTransition: sends fields only when given', async () => {
  const calls = mockFetch([{ status: 204, body: '' }, { status: 204, body: '' }])
  await doTransition(CONFIG, 'PROJ-1', 31)
  assert.equal(calls[0].url, 'https://jira.example.pl/rest/api/2/issue/PROJ-1/transitions')
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init.body), { transition: { id: '31' } })

  await doTransition(CONFIG, 'PROJ-1', '31', { fields: { customfield_12004: 'The logo stays.' } })
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    transition: { id: '31' }, fields: { customfield_12004: 'The logo stays.' },
  })
})

test('deleteIssueLink: DELETE on the link id, empty answer is null', async () => {
  const calls = mockFetch([{ status: 204, body: '' }])
  assert.equal(await deleteIssueLink(CONFIG, '20345'), null)
  assert.equal(calls[0].url, 'https://jira.example.pl/rest/api/2/issueLink/20345')
  assert.equal(calls[0].init.method, 'DELETE')
})

test('getIssueEditMeta: asks for type, status, links, editmeta and transition fields', async () => {
  const calls = mockFetch([{ status: 200, body: { key: 'PROJ-7' } }])
  await getIssueEditMeta(CONFIG, 'PROJ-7')
  const url = new URL(calls[0].url)
  assert.equal(url.pathname, '/rest/api/2/issue/PROJ-7')
  assert.equal(url.searchParams.get('fields'), 'issuetype,status,issuelinks')
  assert.equal(url.searchParams.get('expand'), 'editmeta,transitions.fields')
})

test('getCreateMeta: one project, the given types, fields expanded', async () => {
  const calls = mockFetch([{ status: 200, body: { projects: [] } }])
  await getCreateMeta(CONFIG, 'PROJ', ['10500', '10501'])
  const url = new URL(calls[0].url)
  assert.equal(url.pathname, '/rest/api/2/issue/createmeta')
  assert.equal(url.searchParams.get('projectKeys'), 'PROJ')
  assert.equal(url.searchParams.get('issuetypeIds'), '10500,10501')
  assert.equal(url.searchParams.get('expand'), 'projects.issuetypes.fields')
})

test('getProjectStatuses: statuses per issue type of one project', async () => {
  const calls = mockFetch([{ status: 200, body: [{ id: '10500', statuses: [] }] }])
  const types = await getProjectStatuses(CONFIG, 'PROJ')
  assert.equal(types[0].id, '10500')
  assert.equal(calls[0].url, 'https://jira.example.pl/rest/api/2/project/PROJ/statuses')
})
