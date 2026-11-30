/**
 * A stateful fake Jira with the register workflow, shared by the register
 * write tests: issues with statuses and links (seen from both sides, the
 * Jira 8.x way), transitions with their screen fields, calls recorded.
 */

import { JiraError } from '../../plugins/jira-tools/src/jira-client.mjs'

export const S = { proposed: '11400', in_force: '11401', superseded: '11403', partial: '11402', open: '1', resolved: '5' }

export const PROFILE = {
  issueTypes: { decision: '10500', question: '10501' },
  statuses: { proposed: S.proposed, in_force: S.in_force, superseded: S.superseded, partially_superseded: S.partial, open: S.open, resolved: S.resolved },
  fields: {
    level: 'customfield_12001', rationale: 'customfield_12002', not_included: 'customfield_12003',
    still_stands: 'customfield_12004', decision_date: 'customfield_12005', answer: 'customfield_12006',
    kind: 'customfield_12010', closes_when: 'customfield_12020', section: 'customfield_12021',
    recommendation: 'customfield_12022', recommended_level: 'customfield_12023',
  },
  transitions: {
    accept: { proposed: '11' },
    supersede: { in_force: '21' },
    supersede_partially: { in_force: '31' },
    revert_accept: { in_force: '41' },
    revert_supersede: { superseded: '51', partially_superseded: '61' },
    resolve: { open: '71' },
    reopen: { resolved: '81' },
  },
  linkTypes: {
    supersedes: { id: '10600', name: 'Supersedes', inward: 'is superseded by', outward: 'supersedes' },
    resolves: { id: '10601', name: 'Resolves', inward: 'is resolved by', outward: 'resolves' },
    concerns: { id: '10602', name: 'Concerns', inward: 'has a decision or question', outward: 'concerns' },
    concerns_area: { id: '10603', name: 'Concerns area', inward: 'area has a decision', outward: 'concerns area' },
  },
  sectionOptions: [{ id: '13001', value: 'Blocking next steps' }, { id: '13002', value: 'Client decision' }],
  levelOptions: ['binding', 'implementation'],
  kindOptions: ['business', 'technical', 'process'],
  recommendedLevelOptions: ['binding', 'implementation'],
}

/** Workflow of the fake instance: status id → transitions offered, with their screen fields. */
export const WORKFLOW = {
  [S.proposed]: [{ id: '11', to: S.in_force }],
  [S.in_force]: [{ id: '21', to: S.superseded }, { id: '31', to: S.partial, fields: ['customfield_12004'] }, { id: '41', to: S.proposed }],
  [S.superseded]: [{ id: '51', to: S.in_force }],
  [S.partial]: [{ id: '61', to: S.in_force }],
  [S.open]: [{ id: '71', to: S.resolved, fields: ['customfield_12006'] }],
  [S.resolved]: [{ id: '81', to: S.open }],
}

export const TYPES = {
  '10000': { id: '10000', name: 'Epic' },
  '10001': { id: '10001', name: 'Story' },
  '10002': { id: '10002', name: 'Sub-task', subtask: true },
  '10500': { id: '10500', name: 'Decision' },
  '10501': { id: '10501', name: 'Question' },
}

/**
 * A stateful fake Jira: issues with statuses and links, the workflow above,
 * calls recorded in order. `overrides` replace single client functions.
 */
export function fakeJira({ workflow = WORKFLOW, overrides = {}, profile = PROFILE, initialStatus = {} } = {}) {
  const issues = new Map()
  const calls = []
  let next = 500
  let linkId = 9000

  const put = (key, typeId, status, fields = {}) => issues.set(key, { key, typeId, status, fields: { ...fields }, links: [] })
  put('PROJ-58', '10000', '3', { summary: 'UC.9 offers', customfield_10009: 'Offers' })
  put('PROJ-60', '10000', '3', { summary: 'Notifications', customfield_10009: 'Notifications' })
  put('PROJ-200', '10001', '3', { summary: 'Offer PDF' })
  put('PROJ-201', '10002', '3', { summary: 'Offer PDF backend', parent: { key: 'PROJ-200' } })
  put('PROJ-110', '10500', S.in_force, { summary: 'Offers are sent by mail', created: '2026-10-01T10:00:00.000+0200' })
  put('PROJ-111', '10500', S.proposed, { summary: 'A proposal', created: '2026-10-05T10:00:00.000+0200' })
  put('PROJ-112', '10500', S.partial, { summary: 'Partly replaced', customfield_12004: 'Old', created: '2026-09-01T10:00:00.000+0200' })
  put('PROJ-77', '10501', S.open, { summary: 'PDF or link?' })
  put('PROJ-78', '10501', S.resolved, { summary: 'Closed one' })

  const addLink = (typeName, from, to) => {
    const type = Object.values(profile.linkTypes).find((t) => t.name === typeName) ?? { id: '10000', name: typeName }
    const id = String(linkId++)
    issues.get(from).links.push({ id, type: { id: type.id }, outwardIssue: { key: to, fields: { summary: issues.get(to).fields.summary } } })
    issues.get(to).links.push({ id, type: { id: type.id }, inwardIssue: { key: from, fields: { summary: issues.get(from).fields.summary } } })
  }
  // PROJ-112 is partially superseded by PROJ-110.
  addLink('Supersedes', 'PROJ-110', 'PROJ-112')

  const view = (issue) => ({
    key: issue.key,
    fields: {
      ...issue.fields,
      issuetype: { ...TYPES[issue.typeId] },
      status: { id: issue.status, name: `status ${issue.status}` },
      issuelinks: issue.links,
    },
  })
  const record = (name, ...args) => calls.push({ name, args })

  const client = {
    calls,
    issues,
    getProjectProperty: async () => ({ registry: profile }),
    getProject: async () => ({ issueTypes: Object.values(TYPES) }),
    getIssue: async (_c, key) => {
      if (!issues.has(key)) throw new JiraError(`${key} not found`, { status: 404 })
      return view(issues.get(key))
    },
    getIssueEditMeta: async (_c, key) => {
      const issue = issues.get(key)
      const editable = [S.proposed, S.in_force, S.open, S.resolved].includes(issue.status)
      return {
        ...view(issue),
        // The register edit screens: the profile fields plus the system fields on them.
        editmeta: {
          fields: editable
            ? Object.fromEntries([...Object.values(profile.fields), 'summary', 'description', 'assignee', 'customfield_10008'].map((id) => [id, {}]))
            : {},
        },
        transitions: (workflow[issue.status] ?? []).map((t) => ({
          id: t.id, to: { id: t.to }, fields: Object.fromEntries((t.fields ?? []).map((f) => [f, {}])),
        })),
      }
    },
    searchIssues: async (_c, { jql }) => {
      record('search', jql)
      const keyList = /^key in \((.+)\)$/.exec(jql)
      if (keyList) {
        const keys = keyList[1].split(', ')
        const found = keys.filter((k) => issues.has(k)).map((k) => view(issues.get(k)))
        return { issues: found, total: found.length, startAt: 0 }
      }
      if (jql.includes('issuetype = 10000')) {
        const epics = [...issues.values()].filter((i) => i.typeId === '10000').map(view)
        return { issues: epics, total: epics.length, startAt: 0 }
      }
      const summary = /summary ~ "(.+)"/.exec(jql)
      if (summary) {
        const typeId = /issuetype = (\d+)/.exec(jql)[1]
        const statuses = /status in \(([^)]+)\)/.exec(jql)[1].split(', ')
        const found = [...issues.values()]
          .filter((i) => i.typeId === typeId && statuses.includes(i.status) && i.fields.summary.toLowerCase().includes(summary[1].toLowerCase()))
          .map(view)
        return { issues: found, total: found.length, startAt: 0 }
      }
      return { issues: [], total: 0, startAt: 0 }
    },
    createIssue: async (_c, fields) => {
      record('createIssue', fields)
      const key = `PROJ-${next++}`
      const typeId = fields.issuetype.id
      const status = initialStatus[typeId] ?? (typeId === '10501' ? S.open : S.proposed)
      const { project, issuetype, ...rest } = fields
      put(key, typeId, status, { created: new Date().toISOString(), ...rest })
      return { key }
    },
    doTransition: async (_c, key, id, opts = {}) => {
      record('doTransition', key, id, opts)
      const issue = issues.get(key)
      const t = (workflow[issue.status] ?? []).find((x) => x.id === String(id))
      if (!t) throw new JiraError(`transition ${id} not allowed`, { status: 400 })
      issue.status = t.to
      Object.assign(issue.fields, opts.fields ?? {})
    },
    linkIssues: async (_c, { type, from, to }) => {
      record('linkIssues', { type, from, to })
      addLink(type, from, to)
    },
    updateIssue: async (_c, key, fields) => { record('updateIssue', key, fields); Object.assign(issues.get(key).fields, fields) },
    deleteIssueLink: async (_c, id) => {
      record('deleteIssueLink', id)
      for (const issue of issues.values()) issue.links = issue.links.filter((l) => l.id !== String(id))
    },
    ...overrides,
  }
  return client
}

