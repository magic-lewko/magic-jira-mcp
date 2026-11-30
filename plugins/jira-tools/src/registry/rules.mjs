/**
 * @fileoverview Rules of the register writes (SPEC §4.7): checks on inputs
 * and on the issues a write refers to. A check returns a refusal text or
 * null; the tools turn refusals into a JiraError before any write.
 */

import { JiraError } from '../jira-client.mjs'
import { resolveIssueType } from '../issue-fields.mjs'
import { jqlTextOperand, normalizeSummary } from '../write-guard.mjs'
import { projectOf, registerLinks, rolesOf, jqlString } from './read.mjs'

/** Jira's limit on a summary. */
export const SUMMARY_MAX = 255

/**
 * Throw the first refusal of a list, if any.
 *
 * @param {(string|null|undefined)[]} refusals
 */
export function refuseFirst(refusals) {
  const first = refusals.find(Boolean)
  if (first) throw new JiraError(`Not written — ${first}`)
}

/**
 * The option of a select field matching a value, ignoring case.
 *
 * @param {string[]|undefined} options
 * @param {string} value
 * @param {string} what - field name for the refusal
 * @returns {string} the option as Jira spells it
 */
export function pickOption(options, value, what) {
  const wanted = String(value ?? '').trim().toLowerCase()
  const match = (options ?? []).find((o) => o.toLowerCase() === wanted)
  if (match) return match
  if (!options?.length) return String(value).trim()
  throw new JiraError(`Not written — ${what} must be one of: ${options.join(', ')}.`)
}

/**
 * The Section option matching a value, ignoring case.
 *
 * @param {{id: string, value: string}[]|undefined} options
 * @param {string} value
 * @returns {{id: string, value: string}}
 */
export function pickSection(options, value) {
  const wanted = String(value ?? '').trim().toLowerCase()
  const match = (options ?? []).find((o) => o.value.toLowerCase() === wanted)
  if (match) return match
  throw new JiraError(
    `Not written — section must be one of: ${(options ?? []).map((o) => o.value).join(', ') || '(no sections in the register profile — run /jira-tools:registry-config)'}.`,
  )
}

/**
 * Refusal for a thesis or question summary.
 *
 * @param {string} text
 * @param {string} what
 * @returns {string|null}
 */
export function summaryRefusal(text, what) {
  const t = String(text ?? '').trim()
  if (!t) return `${what} is empty.`
  if (t.length > SUMMARY_MAX) {
    return `${what} has ${t.length} characters, more than Jira's ${SUMMARY_MAX}. Say it in one sentence; the reasoning goes elsewhere.`
  }
  return null
}

/**
 * Normalise a list of keys: trimmed, upper case, no repeats.
 *
 * @param {(string|undefined)[]} keys
 * @returns {string[]}
 */
export function cleanKeys(keys) {
  return [...new Set(keys.filter(Boolean).map((k) => String(k).trim().toUpperCase()))]
}

/**
 * Read the issues a write refers to, in one search. Every key must be in the
 * project; an unknown key is refused.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @param {string[]} keys
 * @returns {Promise<Map<string, object>>}
 */
export async function loadReferenced(config, client, project, keys) {
  const wanted = cleanKeys(keys)
  if (!wanted.length) return new Map()
  const foreign = wanted.filter((k) => projectOf(k) !== project)
  if (foreign.length) throw new JiraError(`Not written — every key must be in ${project}: ${foreign.join(', ')}.`)
  const page = await client.searchIssues(config, {
    jql: `key in (${wanted.join(', ')})`,
    fields: ['summary', 'status', 'issuetype', 'issuelinks', 'parent', 'created'],
    maxResults: wanted.length,
  })
  const found = new Map((page.issues ?? []).map((issue) => [issue.key, issue]))
  const missing = wanted.filter((k) => !found.has(k))
  if (missing.length) throw new JiraError(`Not written — not found: ${missing.join(', ')}.`)
  return found
}

/**
 * Refusal unless the issue is a decision in force with no successor.
 *
 * @param {object} issue
 * @param {object} profile
 * @param {string} what - e.g. "overturns"
 * @returns {string|null}
 */
export function decisionInForceRefusal(issue, profile, what) {
  const { type, status } = rolesOf(issue, profile)
  if (type !== 'decision') return `${what} must name a decision; ${issue.key} is a ${issue.fields?.issuetype?.name ?? 'other issue'}.`
  if (status !== 'in_force') return `${what} must name a decision in force; ${issue.key} is ${issue.fields?.status?.name ?? status ?? 'in another status'}.`
  const successor = registerLinks(issue, profile).find((l) => l.role === 'supersedes' && l.direction === 'from')
  if (successor) return `${issue.key} is already superseded by ${successor.other.key}.`
  return null
}

/**
 * Refusal unless the issue is an open question.
 *
 * @param {object} issue
 * @param {object} profile
 * @param {string} what
 * @returns {string|null}
 */
export function openQuestionRefusal(issue, profile, what) {
  const { type, status } = rolesOf(issue, profile)
  if (type !== 'question') return `${what} must name a question; ${issue.key} is a ${issue.fields?.issuetype?.name ?? 'other issue'}.`
  if (status !== 'open') return `${what} must name an open question; ${issue.key} is ${issue.fields?.status?.name ?? status ?? 'closed'}.`
  return null
}

/**
 * The stories or tasks a register entry concerns: a sub-task is replaced by
 * its parent; register issues and epics are refused.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @param {object} profile
 * @param {string[]} keys
 * @param {Map<string, object>} referenced - from loadReferenced
 * @returns {Promise<string[]>}
 */
export async function concernTargets(config, client, project, profile, keys, referenced) {
  if (!keys.length) return []
  const proj = await client.getProject(config, project)
  const types = (proj?.issueTypes ?? []).map((t) => ({ id: String(t.id), name: String(t.name), subtask: Boolean(t.subtask) }))
  const epic = resolveIssueType(config, project, types, 'epic')
  const out = []
  for (const key of cleanKeys(keys)) {
    const issue = referenced.get(key)
    if (rolesOf(issue, profile).type) throw new JiraError(`Not written — concerns must name stories or tasks; ${key} is a register issue.`)
    if (epic && String(issue.fields?.issuetype?.id) === String(epic.id)) {
      throw new JiraError(`Not written — concerns must name stories or tasks; ${key} is an epic (give it as an area).`)
    }
    const target = issue.fields?.issuetype?.subtask && issue.fields?.parent?.key ? issue.fields.parent.key : key
    if (!out.includes(target)) out.push(target)
  }
  return out
}

/**
 * An existing register entry with the same summary, or null.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @param {string} typeId
 * @param {string[]} statusIds - statuses that count
 * @param {string} summary
 * @returns {Promise<object|null>}
 */
export async function findRegisterDuplicate(config, client, project, typeId, statusIds, summary) {
  const operand = jqlTextOperand(summary)
  if (!operand || !statusIds.length) return null
  const jql = `project = ${project} AND issuetype = ${typeId} AND status in (${statusIds.join(', ')}) AND summary ~ ${jqlString(operand)}`
  const page = await client.searchIssues(config, { jql, fields: ['summary', 'status'], maxResults: 20 })
  const wanted = normalizeSummary(summary)
  return (page.issues ?? []).find((issue) => normalizeSummary(issue.fields?.summary) === wanted) ?? null
}

/**
 * Refusal text for a duplicate found.
 *
 * @param {object|null} duplicate
 * @returns {string|null}
 */
export function duplicateRefusal(duplicate) {
  if (!duplicate) return null
  return `${duplicate.key} already says this („${duplicate.fields?.summary}", ${duplicate.fields?.status?.name ?? '?'}). `
    + 'If the user confirmed a second entry, call again with allow_duplicate=true.'
}

/**
 * Refusal unless a decision is proposed or in force: the workflow keeps
 * superseded and partially superseded decisions not editable.
 *
 * @param {{key: string, status?: string, statusName?: string}} view
 * @returns {string|null}
 */
export function editableDecisionRefusal(view) {
  if (['proposed', 'in_force'].includes(view.status)) return null
  return `${view.key} is ${view.statusName ?? view.status ?? 'in another status'}: only a proposed or in-force decision can be changed (the workflow keeps superseded ones as they are).`
}
