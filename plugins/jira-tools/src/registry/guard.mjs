/**
 * @fileoverview Guards of the general write tools (SPEC §4.7): in a project
 * with a register profile, create_issue(s), transition_issue, link_issues,
 * update_issue and assign_to_epic refuse to touch register issues, so the
 * register rules cannot be bypassed. A failed profile read never blocks
 * ordinary work: the tool proceeds and appends a warning.
 */

import { JiraError } from '../jira-client.mjs'
import { readProjectProperty } from '../project-rules.mjs'
import { parseRegistryProfile } from './profile.mjs'
import { ENGLISH_NAMES, ISSUE_TYPE_ROLES } from './roles.mjs'
import { projectOf } from './read.mjs'

/** The register tools to use instead, per general tool. */
export const INSTEAD = {
  create: 'add_decision or add_question',
  transition: 'add_decision (overturns, refines, answers), close_question, mark_partly_overturned or undo_supersession',
  update: 'set_decision_level, set_decision_kind, set_decision_areas or edit_question',
  link: 'add_decision, add_question, close_question, mark_partly_overturned or set_decision_areas',
  epic: 'set_decision_areas',
}

/**
 * The register profile for a guard, from a property value already read (or
 * read now). Never throws.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @param {{value: any}|{error: Error}} [preRead]
 * @returns {Promise<{profile: object|null, warning?: string, read: {value: any}|{error: Error}}>}
 */
export async function guardProfile(config, client, project, preRead) {
  const read = preRead ?? await readProjectProperty(config, client, project)
  if ('error' in read) {
    return {
      profile: null,
      read,
      warning: `The register profile of ${project} could not be read (${read.error?.message ?? read.error}), so the register guard was skipped.`,
    }
  }
  const { profile, warning } = parseRegistryProfile(read.value, project)
  return { profile, warning, read }
}

/**
 * The register type role of an issue type id, or undefined.
 *
 * @param {object|null} profile
 * @param {string|undefined} typeId
 * @returns {string|undefined}
 */
export function registerTypeOf(profile, typeId) {
  if (!profile || typeId === undefined) return undefined
  return ISSUE_TYPE_ROLES.find((role) => String(profile.issueTypes?.[role]) === String(typeId))
}

/**
 * Whether a requested issue type (resolved entry or raw name) is a register type.
 *
 * @param {object|null} profile
 * @param {{id?: string, name: string}|null} resolved
 * @param {string} requested
 * @returns {string|undefined} the register type role
 */
export function requestedRegisterType(profile, resolved, requested) {
  if (!profile) return undefined
  if (resolved?.id) return registerTypeOf(profile, resolved.id)
  const wanted = String(resolved?.name ?? requested ?? '').trim().toLowerCase()
  return ISSUE_TYPE_ROLES.find((role) => {
    const names = [...ENGLISH_NAMES.issueTypes[role], profile.names?.[`issueTypes.${role}`]].filter(Boolean)
    return names.some((n) => n.toLowerCase() === wanted)
  })
}

/**
 * Throw when any of the keys is a register issue of a project with a profile.
 * Keys may span projects; one profile read per project. Returns the warnings
 * of profile reads that failed.
 *
 * @param {object} config
 * @param {object} client
 * @param {string[]} keys
 * @param {{action: string, instead: string}} what
 * @returns {Promise<string[]>}
 */
export async function refuseRegisterIssues(config, client, keys, { action, instead }) {
  const byProject = new Map()
  for (const key of keys) {
    const project = projectOf(key)
    if (!byProject.has(project)) byProject.set(project, [])
    byProject.get(project).push(key)
  }
  const warnings = []
  for (const [project, projectKeys] of byProject) {
    const { profile, warning } = await guardProfile(config, client, project)
    if (warning) warnings.push(warning)
    if (!profile) continue
    const page = await client.searchIssues(config, {
      jql: `key in (${projectKeys.join(', ')})`, fields: ['issuetype'], maxResults: projectKeys.length,
    })
    for (const issue of page.issues ?? []) {
      const role = registerTypeOf(profile, issue.fields?.issuetype?.id)
      if (role) {
        throw new JiraError(`Not changed — ${issue.key} is a register ${role}; ${action} would bypass the register rules. Use ${instead} instead.`)
      }
    }
  }
  return warnings
}
