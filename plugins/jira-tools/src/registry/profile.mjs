/**
 * @fileoverview The register profile of a project (SPEC §5.3): the ids the
 * Jira instance uses for each register role, kept in Jira as the key
 * `registry` of the `jira-tools` project property, next to the shared
 * component rules. Every role is optional, so a partial profile is valid; a
 * tool that needs a missing role refuses before any write and names it.
 */

import { z } from 'zod'
import { JiraError } from '../jira-client.mjs'
import { RULES_PROPERTY, isPlainObject, readPropertyObject } from '../project-rules.mjs'
import { FIELD_ROLES, ISSUE_TYPE_ROLES, LINK_ROLES, STATUS_ROLES, TRANSITION_ROLES } from './roles.mjs'

/** Key of the profile inside the `jira-tools` project property. */
export const REGISTRY_KEY = 'registry'

const ID = z.string().min(1)

/**
 * @param {string[]} roles
 * @param {z.ZodTypeAny} value
 * @returns {z.ZodTypeAny}
 */
function roleMap(roles, value) {
  return z.object(Object.fromEntries(roles.map((role) => [role, value.optional()]))).passthrough()
}

const LINK_TYPE = z.object({
  id: ID,
  name: z.string().min(1),
  inward: z.string().optional(),
  outward: z.string().optional(),
})

/** One transition role: from-status role → transition id (Jira lists transitions per status). */
const TRANSITION = z.record(z.string(), ID)

const OPTION = z.object({ id: ID, value: z.string() })

/** The whole profile. Unknown keys are kept for later versions. */
export const REGISTRY_PROFILE = z.object({
  issueTypes: roleMap(ISSUE_TYPE_ROLES, ID).optional(),
  fields: roleMap(FIELD_ROLES, ID).optional(),
  statuses: roleMap(STATUS_ROLES, ID).optional(),
  transitions: roleMap(TRANSITION_ROLES, TRANSITION).optional(),
  linkTypes: roleMap(LINK_ROLES, LINK_TYPE).optional(),
  sectionOptions: z.array(OPTION).optional(),
  levelOptions: z.array(z.string()).optional(),
  kindOptions: z.array(z.string()).optional(),
  recommendedLevelOptions: z.array(z.string()).optional(),
  names: z.record(z.string(), z.string()).optional(),
  updatedBy: z.string().optional(),
  updatedAt: z.string().optional(),
}).passthrough()

/** Sections of the profile that map a role to an id or a value. */
const MAP_SECTIONS = ['issueTypes', 'fields', 'statuses', 'linkTypes', 'names']

/** Sections replaced as a whole when discovery finds them again. */
const LIST_SECTIONS = ['sectionOptions', 'levelOptions', 'kindOptions', 'recommendedLevelOptions']

/**
 * Parse the value of the `jira-tools` property already read. No `registry`
 * key means no register. A value that fails the schema is never applied
 * half-way: it is ignored and reported.
 *
 * @param {unknown} rawPropertyValue
 * @param {string} [project] - for the warning text
 * @returns {{profile: object|null, warning?: string}}
 */
export function parseRegistryProfile(rawPropertyValue, project = 'the project') {
  if (!isPlainObject(rawPropertyValue)) return { profile: null }
  const raw = rawPropertyValue[REGISTRY_KEY]
  if (raw === undefined || raw === null) return { profile: null }
  const parsed = REGISTRY_PROFILE.safeParse(raw)
  if (!parsed.success) {
    return {
      profile: null,
      warning: `The register profile of ${project} is not valid, so it was ignored. Save it again with /jira-tools:registry-config.`,
    }
  }
  return { profile: parsed.data }
}

/**
 * Read and parse the register profile of a project.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @returns {Promise<{profile: object|null, warning?: string}>}
 */
export async function loadRegistryProfile(config, client, project) {
  const raw = await client.getProjectProperty(config, project, RULES_PROPERTY)
  return parseRegistryProfile(raw, project)
}

/**
 * The profile of a project, or a refusal that says how to create it.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @returns {Promise<object>}
 */
export async function requireRegistryProfile(config, client, project) {
  const { profile, warning } = await loadRegistryProfile(config, client, project)
  if (!profile) {
    throw new JiraError(warning ?? `Project ${project} has no register profile — run /jira-tools:registry-config ${project}.`)
  }
  return profile
}

/**
 * Merge a discovery result into the stored profile, role by role: a role
 * found again replaces the stored one, a stored role not found again stays.
 * Transitions merge per from-status. Option lists found again replace the
 * stored lists.
 *
 * @param {object|null} stored
 * @param {object} discovered
 * @returns {object}
 */
export function mergeProfile(stored, discovered) {
  const base = stored ?? {}
  const out = { ...base }
  for (const section of MAP_SECTIONS) {
    if (base[section] || discovered[section]) out[section] = { ...base[section], ...discovered[section] }
  }
  if (base.transitions || discovered.transitions) {
    const transitions = { ...base.transitions }
    for (const [role, byStatus] of Object.entries(discovered.transitions ?? {})) {
      transitions[role] = { ...transitions[role], ...byStatus }
    }
    out.transitions = transitions
  }
  for (const section of LIST_SECTIONS) {
    if (discovered[section]) out[section] = discovered[section]
  }
  for (const key of ['updatedBy', 'updatedAt']) {
    if (discovered[key]) out[key] = discovered[key]
  }
  return out
}

/**
 * Write the profile into the `jira-tools` property, keeping every other key
 * (the component rules). Budget and permission messages belong to the caller.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project
 * @param {object} profile
 * @returns {Promise<object>} the property value written
 */
export async function saveRegistryProfile(config, client, project, profile) {
  const base = await readPropertyObject(config, client, project)
  const value = { ...base, [REGISTRY_KEY]: profile }
  await client.setProjectProperty(config, project, RULES_PROPERTY, value)
  return value
}

/**
 * The value of one role, or a refusal naming the missing role and what to do.
 * Paths: `issueTypes.decision`, `fields.level`, `statuses.in_force`,
 * `linkTypes.supersedes`, `transitions.accept` (with `fromStatus`).
 *
 * @param {object} profile
 * @param {string} path
 * @param {string} [fromStatus] - status role, required for transitions
 * @returns {any}
 */
export function requireRole(profile, path, fromStatus) {
  const [section, role] = path.split('.')
  if (section === 'transitions') {
    const id = profile?.transitions?.[role]?.[fromStatus]
    if (id) return id
    throw new JiraError(
      `Transition ${role} from ${fromStatus} is not in the register profile — run /jira-tools:registry-config `
      + `with a sample issue in that status.`,
    )
  }
  const value = profile?.[section]?.[role]
  if (value) return value
  throw new JiraError(`${describeRole(section)} ${role} is not in the register profile — run /jira-tools:registry-config.`)
}

/**
 * @param {string} section
 * @returns {string}
 */
function describeRole(section) {
  switch (section) {
    case 'issueTypes': return 'Issue type'
    case 'fields': return 'Field'
    case 'statuses': return 'Status'
    case 'linkTypes': return 'Link type'
    default: return 'Role'
  }
}
