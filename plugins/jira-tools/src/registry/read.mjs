/**
 * @fileoverview Read model of the register (SPEC §4.7): maps a Jira issue
 * of a register type to a decision or question view, by the project's
 * profile. Pure mapping plus a few shared read helpers.
 *
 * Link direction (Jira Server 8.x, verified with linkIssues): on an issue's
 * `fields.issuelinks`, an entry carrying `inwardIssue` names the SOURCE of the
 * link (this issue is its target); an entry carrying `outwardIssue` names the
 * target (this issue is the source).
 */

import { JiraError } from '../jira-client.mjs'
import { EPIC_LINK_FIELD, resolveField } from '../issue-fields.mjs'
import { requireRegistryProfile } from './profile.mjs'

/** Most issues one list read collects (the truncation note says so). */
export const LIST_CAP = 500

/** System fields every register read asks for. */
const BASE_FIELDS = ['summary', 'status', 'issuetype', 'issuelinks', 'created', 'description', 'assignee']

/**
 * Everything a register read of one project needs: the profile, the Epic
 * Link field id and its JQL form.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @returns {Promise<{project: string, profile: object, epicField: string, epicCf: string}>}
 */
export async function registerContext(config, client, project) {
  const profile = await requireRegistryProfile(config, client, project)
  const epicField = await resolveField(config, client, project, EPIC_LINK_FIELD)
  return { project, profile, epicField, epicCf: jqlField(epicField) }
}

/**
 * JQL form of a field id: customfield_10008 → cf[10008]; system fields as they are.
 *
 * @param {string} fieldId
 * @returns {string}
 */
export function jqlField(fieldId) {
  const m = /^customfield_(\d+)$/.exec(String(fieldId))
  return m ? `cf[${m[1]}]` : String(fieldId)
}

/**
 * Quote a value for JQL.
 *
 * @param {string} value
 * @returns {string}
 */
export function jqlString(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

/**
 * Field ids a register read asks Jira for.
 *
 * @param {{profile: object, epicField: string}} ctx
 * @returns {string[]}
 */
export function readFields(ctx) {
  return [...new Set([...BASE_FIELDS, ctx.epicField, ...Object.values(ctx.profile.fields ?? {})])]
}

/**
 * The project of an issue key.
 *
 * @param {string} key
 * @returns {string}
 */
export function projectOf(key) {
  const m = /^([A-Z][A-Z0-9_]*)-\d+$/.exec(String(key).trim().toUpperCase())
  if (!m) throw new JiraError(`"${key}" is not an issue key (expected e.g. PROJ-42).`)
  return m[1]
}

/**
 * The register role of an issue's type and status.
 *
 * @param {object} issue
 * @param {object} profile
 * @returns {{type?: string, status?: string}}
 */
export function rolesOf(issue, profile) {
  const typeId = String(issue?.fields?.issuetype?.id ?? '')
  const statusId = String(issue?.fields?.status?.id ?? '')
  const type = Object.keys(profile.issueTypes ?? {}).find((role) => String(profile.issueTypes[role]) === typeId)
  const status = Object.keys(profile.statuses ?? {}).find((role) => String(profile.statuses[role]) === statusId)
  return { type, status }
}

/**
 * The register links of an issue, by link role and direction.
 *
 * @param {object} issue
 * @param {object} profile
 * @returns {{role: string, id: string, direction: 'from'|'to', other: {key: string, summary?: string, typeId?: string, statusId?: string}}[]}
 *   direction "to": this issue is the source and `other` the target; "from": `other` is the source.
 */
export function registerLinks(issue, profile) {
  const roleByTypeId = new Map(Object.entries(profile.linkTypes ?? {}).map(([role, t]) => [String(t.id), role]))
  const out = []
  for (const link of issue?.fields?.issuelinks ?? []) {
    const role = roleByTypeId.get(String(link.type?.id))
    if (!role) continue
    const otherIssue = link.inwardIssue ?? link.outwardIssue
    if (!otherIssue) continue
    out.push({
      role,
      id: String(link.id),
      direction: link.inwardIssue ? 'from' : 'to',
      other: {
        key: otherIssue.key,
        summary: otherIssue.fields?.summary,
        typeId: otherIssue.fields?.issuetype?.id ? String(otherIssue.fields.issuetype.id) : undefined,
        statusId: otherIssue.fields?.status?.id ? String(otherIssue.fields.status.id) : undefined,
      },
    })
  }
  return out
}

/**
 * The plain value of a field: a select gives its option value, text stays text.
 *
 * @param {object} issue
 * @param {string|undefined} fieldId
 * @returns {string|undefined}
 */
export function fieldValue(issue, fieldId) {
  if (!fieldId) return undefined
  const v = issue?.fields?.[fieldId]
  if (v === null || v === undefined || v === '') return undefined
  if (typeof v === 'object') return v.value ?? v.name ?? undefined
  return String(v)
}

/**
 * @param {object[]} links
 * @param {string} role
 * @param {'from'|'to'} direction
 * @returns {object[]}
 */
function others(links, role, direction) {
  return links.filter((l) => l.role === role && l.direction === direction).map((l) => l.other)
}

/**
 * Areas of a register issue: the Epic Link first, then the concerns-area targets.
 *
 * @param {object} issue
 * @param {object} links
 * @param {string} epicField
 * @returns {{key: string, summary?: string}[]}
 */
function areasOf(issue, links, epicField) {
  const main = issue?.fields?.[epicField]
  const out = main ? [{ key: String(main) }] : []
  for (const other of others(links, 'concerns_area', 'to')) {
    if (!out.some((a) => a.key === other.key)) out.push(other)
  }
  return out
}

/**
 * Days between an instant and now.
 *
 * @param {string|undefined} iso
 * @param {number} now
 * @returns {number|undefined}
 */
export function daysSince(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '')
  return Number.isNaN(t) ? undefined : Math.max(0, Math.floor((now - t) / 86_400_000))
}

/**
 * A decision view of an issue.
 *
 * @param {object} issue
 * @param {{profile: object, epicField: string}} ctx
 * @returns {object}
 */
export function mapDecision(issue, { profile, epicField }) {
  const f = profile.fields ?? {}
  const links = registerLinks(issue, profile)
  return {
    kind: 'decision',
    key: issue.key,
    summary: issue.fields?.summary ?? '',
    status: rolesOf(issue, profile).status,
    statusName: issue.fields?.status?.name,
    level: fieldValue(issue, f.level),
    decisionKind: fieldValue(issue, f.kind),
    date: fieldValue(issue, f.decision_date),
    rationale: fieldValue(issue, f.rationale),
    notIncluded: fieldValue(issue, f.not_included),
    stillStands: fieldValue(issue, f.still_stands),
    areas: areasOf(issue, links, epicField),
    concerns: others(links, 'concerns', 'to'),
    successors: others(links, 'supersedes', 'from'),
    predecessors: others(links, 'supersedes', 'to'),
    resolves: others(links, 'resolves', 'to'),
  }
}

/**
 * A question view of an issue. A closed question names what closed it: the
 * decision of a resolves link, or the newer question of a supersedes link.
 *
 * @param {object} issue
 * @param {{profile: object, epicField: string}} ctx
 * @param {number} [now]
 * @returns {object}
 */
export function mapQuestion(issue, { profile, epicField }, now = Date.now()) {
  const f = profile.fields ?? {}
  const links = registerLinks(issue, profile)
  const byDecision = others(links, 'resolves', 'from')
  const byQuestion = others(links, 'supersedes', 'from')
  return {
    kind: 'question',
    key: issue.key,
    summary: issue.fields?.summary ?? '',
    status: rolesOf(issue, profile).status,
    statusName: issue.fields?.status?.name,
    context: issue.fields?.description || undefined,
    closesWhen: fieldValue(issue, f.closes_when),
    section: fieldValue(issue, f.section),
    assignee: issue.fields?.assignee?.name ?? undefined,
    assigneeName: issue.fields?.assignee?.displayName ?? undefined,
    recommendation: fieldValue(issue, f.recommendation),
    recommendedLevel: fieldValue(issue, f.recommended_level),
    answer: fieldValue(issue, f.answer),
    closedBy: byDecision[0] ?? byQuestion[0],
    closedByKind: byDecision[0] ? 'decision' : (byQuestion[0] ? 'question' : undefined),
    repeats: others(links, 'supersedes', 'to'),
    areas: areasOf(issue, links, epicField),
    concerns: others(links, 'concerns', 'to'),
    created: issue.fields?.created,
    waitingDays: daysSince(issue.fields?.created, now),
  }
}

/**
 * Collect every page of a JQL search, up to a cap.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} jql
 * @param {string[]} fields
 * @param {number} [cap]
 * @returns {Promise<{issues: object[], total: number}>}
 */
export async function searchAll(config, client, jql, fields, cap = LIST_CAP) {
  const issues = []
  let total = Infinity
  while (issues.length < Math.min(total, cap)) {
    const page = await client.searchIssues(config, {
      jql, fields, startAt: issues.length, maxResults: Math.min(100, cap - issues.length),
    })
    total = page.total ?? 0
    if (!page.issues?.length) break
    issues.push(...page.issues)
  }
  return { issues: issues.slice(0, cap), total: Number.isFinite(total) ? total : issues.length }
}

/**
 * JQL condition "belongs to area KEY": the Epic Link, or a concerns-area link.
 *
 * @param {{profile: object, epicCf: string}} ctx
 * @param {string} epicKey
 * @returns {string}
 */
export function areaCondition(ctx, epicKey) {
  const inward = ctx.profile.linkTypes?.concerns_area?.inward
  const byEpic = `${ctx.epicCf} = ${epicKey}`
  return inward ? `(${byEpic} OR issue in linkedIssues(${epicKey}, ${jqlString(inward)}))` : byEpic
}

/**
 * JQL condition "concerns story KEY".
 *
 * @param {{profile: object}} ctx
 * @param {string} storyKey
 * @returns {string}
 */
export function concernsCondition(ctx, storyKey) {
  const inward = ctx.profile.linkTypes?.concerns?.inward
  if (!inward) throw new JiraError('Link type concerns is not in the register profile — run /jira-tools:registry-config.')
  return `issue in linkedIssues(${storyKey}, ${jqlString(inward)})`
}

/** Most keys one bulk read takes. */
export const MAX_KEYS = 20

/**
 * Read register entries of one type by key, one profile per project. A key
 * that fails or has another type becomes an error line, not a failed call.
 *
 * @param {object} config
 * @param {object} client
 * @param {string[]} keys
 * @param {'decision'|'question'} typeRole
 * @returns {Promise<{views: object[], errors: string[]}>}
 */
export async function readEntries(config, client, keys, typeRole) {
  const wanted = [...new Set(keys.map((k) => String(k).trim().toUpperCase()).filter(Boolean))]
  if (!wanted.length) throw new JiraError(`Give at least one ${typeRole} key.`)
  if (wanted.length > MAX_KEYS) throw new JiraError(`Too many keys at once (${wanted.length}, limit ${MAX_KEYS}).`)
  const contexts = new Map()
  const views = []
  const errors = []
  for (const key of wanted) {
    try {
      const project = projectOf(key)
      if (!contexts.has(project)) contexts.set(project, await registerContext(config, client, project))
      const ctx = contexts.get(project)
      const issue = await client.getIssue(config, key, { fields: readFields(ctx) })
      const roles = rolesOf(issue, ctx.profile)
      if (roles.type !== typeRole) {
        throw new JiraError(`${key} is not a ${typeRole} (it is a ${issue?.fields?.issuetype?.name ?? 'other issue'}).`)
      }
      views.push(typeRole === 'decision' ? mapDecision(issue, ctx) : mapQuestion(issue, ctx))
    } catch (err) {
      errors.push(`! ${key}: ${err?.message ?? err}`)
    }
  }
  return { views, errors }
}

/**
 * Order questions by the Section option order (unknown or no section last),
 * then the longest waiting first.
 *
 * @param {object[]} views
 * @param {{value: string}[]} sectionOptions
 * @returns {object[]}
 */
export function queueOrder(views, sectionOptions = []) {
  const rank = (q) => {
    const i = sectionOptions.findIndex((o) => o.value === q.section)
    return i === -1 ? sectionOptions.length : i
  }
  return [...views].sort((a, b) => rank(a) - rank(b) || (b.waitingDays ?? 0) - (a.waitingDays ?? 0) || a.key.localeCompare(b.key))
}

/**
 * One register entry with everything a write needs: the project's context,
 * the raw issue and its view. Refuses a key of another register type.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} key
 * @param {'decision'|'question'} typeRole
 * @returns {Promise<{ctx: object, issue: object, view: object}>}
 */
export async function loadEntry(config, client, key, typeRole) {
  const issueKey = String(key).trim().toUpperCase()
  const ctx = await registerContext(config, client, projectOf(issueKey))
  const issue = await client.getIssue(config, issueKey, { fields: readFields(ctx) })
  if (rolesOf(issue, ctx.profile).type !== typeRole) {
    throw new JiraError(`Not written — ${issueKey} is not a ${typeRole} (it is a ${issue?.fields?.issuetype?.name ?? 'other issue'}).`)
  }
  return { ctx, issue, view: typeRole === 'decision' ? mapDecision(issue, ctx) : mapQuestion(issue, ctx) }
}
