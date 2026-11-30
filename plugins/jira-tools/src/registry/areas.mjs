/**
 * @fileoverview Areas of the register (SPEC §4.7): an area is an epic of the
 * project, given by key or by exact name (Epic Name, else summary, ignoring
 * case). Two epics with the name are refused with their keys; no match is
 * refused with the three closest epic names.
 */

import { JiraError } from '../jira-client.mjs'
import { EPIC_NAME_FIELD, resolveField, resolveIssueType } from '../issue-fields.mjs'
import { projectOf, searchAll } from './read.mjs'

/** How many close names an unknown area lists. */
const CLOSEST = 3

/**
 * Edit distance between two strings (Levenshtein), case-insensitive.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function editDistance(a, b) {
  const s = a.toLowerCase()
  const t = b.toLowerCase()
  let prev = Array.from({ length: t.length + 1 }, (_, j) => j)
  for (let i = 1; i <= s.length; i++) {
    const cur = [i]
    for (let j = 1; j <= t.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[t.length]
}

/**
 * The epic issue type of a project, with its id.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @returns {Promise<{id: string, name: string}>}
 */
async function epicType(config, client, project) {
  const proj = await client.getProject(config, project)
  const types = (proj?.issueTypes ?? []).map((t) => ({ id: String(t.id), name: String(t.name), subtask: Boolean(t.subtask) }))
  const type = resolveIssueType(config, project, types, 'epic')
  if (!type) throw new JiraError(`Project ${project} has no epic issue type, so it has no areas.`)
  return type
}

/**
 * The Epic Name field id, or null when the instance has none.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @returns {Promise<string|null>}
 */
async function epicNameField(config, client, project) {
  try {
    return await resolveField(config, client, project, EPIC_NAME_FIELD)
  } catch {
    return null
  }
}

/**
 * The display name of an epic: Epic Name, else summary.
 *
 * @param {object} issue
 * @param {string|null} nameField
 * @returns {string}
 */
function epicName(issue, nameField) {
  return String((nameField && issue.fields?.[nameField]) || issue.fields?.summary || issue.key)
}

/**
 * Every epic of a project: key and name.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @returns {Promise<{key: string, name: string, summary: string}[]>}
 */
export async function listEpics(config, client, project) {
  const type = await epicType(config, client, project)
  const nameField = await epicNameField(config, client, project)
  const fields = ['summary', ...(nameField ? [nameField] : [])]
  const { issues } = await searchAll(config, client, `project = ${project} AND issuetype = ${type.id} ORDER BY key ASC`, fields)
  return issues.map((issue) => ({ key: issue.key, name: epicName(issue, nameField), summary: String(issue.fields?.summary ?? '') }))
}

/**
 * Resolve an area given by epic key or name to its epic.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @param {string} area
 * @returns {Promise<{key: string, name: string}>}
 */
export async function resolveArea(config, client, project, area) {
  const text = String(area ?? '').trim()
  if (!text) throw new JiraError('An area is required: an epic key or its exact name.')

  if (/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(text)) {
    const key = text.toUpperCase()
    if (projectOf(key) !== project) throw new JiraError(`Area ${key} is not an epic of ${project}.`)
    const type = await epicType(config, client, project)
    const nameField = await epicNameField(config, client, project)
    const issue = await client.getIssue(config, key, { fields: ['issuetype', 'summary', ...(nameField ? [nameField] : [])] })
    if (String(issue?.fields?.issuetype?.id) !== String(type.id)) {
      throw new JiraError(`Area ${key} is not an epic (it is a ${issue?.fields?.issuetype?.name ?? 'other issue'}).`)
    }
    return { key, name: epicName(issue, nameField) }
  }

  const epics = await listEpics(config, client, project)
  const lower = text.toLowerCase()
  let matches = epics.filter((e) => e.name.toLowerCase() === lower)
  if (!matches.length) matches = epics.filter((e) => e.summary.toLowerCase() === lower)
  if (matches.length === 1) return { key: matches[0].key, name: matches[0].name }
  if (matches.length > 1) {
    throw new JiraError(`Area "${text}" matches several epics: ${matches.map((e) => `${e.key} ("${e.name}")`).join(', ')}. Give the epic key.`)
  }
  const closest = [...epics]
    .sort((a, b) => editDistance(text, a.name) - editDistance(text, b.name))
    .slice(0, CLOSEST)
    .map((e) => `${e.key} ("${e.name}")`)
  throw new JiraError(
    `No epic named "${text}" in ${project}. Closest: ${closest.join(', ') || 'none — the project has no epics'}. `
    + 'Use one of them, or create the epic first with create_issue.',
  )
}
