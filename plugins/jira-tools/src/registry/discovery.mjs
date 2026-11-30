/**
 * @fileoverview Discovery of the register profile (SPEC §4.7, §5.3): reads the
 * project's catalogs and maps every register role to the instance's id.
 *
 * Matching order for a role: the user's pick in `names` (a name or an id),
 * else the English names of roles.mjs; a transition is first matched by its
 * target status, which needs no name at all. One exact match is taken; none or
 * several leave the role unmatched, reported with the instance's candidates —
 * the server never guesses.
 */

import { JiraError } from '../jira-client.mjs'
import {
  CREATE_FIELDS, ENGLISH_NAMES, ISSUE_TYPE_ROLES, LINK_ROLES, OPTION_FIELDS, STATUS_ROLES, STATUS_TYPE,
  SYSTEM_STATUS_IDS, TRANSITION_FIELDS,
} from './roles.mjs'

/** Most candidates listed for one unmatched role. */
const MAX_CANDIDATES = 20

/**
 * The transitions expected from each status, with the status they lead to.
 * Discovery matches a transition by that target first.
 */
export const TRANSITIONS_FROM = {
  proposed: { accept: 'in_force' },
  in_force: { supersede: 'superseded', supersede_partially: 'partially_superseded', revert_accept: 'proposed' },
  superseded: { revert_supersede: 'in_force' },
  partially_superseded: { revert_supersede: 'in_force' },
  open: { resolve: 'resolved' },
  resolved: { reopen: 'open' },
}

/**
 * Pick the one item matching the wanted names or ids (case-insensitive names).
 *
 * @param {{id: string, name: string}[]} items
 * @param {string[]} wanted
 * @returns {{match?: object, matches: object[]}}
 */
function pick(items, wanted) {
  const lower = wanted.map((w) => String(w).toLowerCase())
  const matches = items.filter((item) => wanted.includes(String(item.id)) || lower.includes(String(item.name).toLowerCase()))
  return { match: matches.length === 1 ? matches[0] : undefined, matches }
}

/**
 * Candidates shown for an unmatched role: the clashing matches, else every item.
 *
 * @param {object[]} matches
 * @param {object[]} items
 * @returns {{id: string, name: string}[]}
 */
function candidates(matches, items) {
  const source = matches.length > 1 ? matches : items
  return source.slice(0, MAX_CANDIDATES).map((item) => ({ id: String(item.id), name: String(item.name) }))
}

/**
 * Match every role of one section against a catalog.
 *
 * @param {object} ctx - {names, unmatched}
 * @param {string} section - profile section, e.g. "fields"
 * @param {string[]} roles
 * @param {object[]} items - catalog entries with id and name
 * @param {Record<string, string[]>} [fallbackIds] - ids tried when no name matched
 * @returns {Record<string, object>} role → matched catalog entry
 */
function matchSection(ctx, section, roles, items, fallbackIds = {}) {
  const out = {}
  for (const role of roles) {
    const path = `${section}.${role}`
    const override = ctx.names[path]
    const wanted = override ? [override] : ENGLISH_NAMES[section][role]
    let { match, matches } = pick(items, wanted)
    if (!match && !override && matches.length === 0 && fallbackIds[role]) {
      ({ match, matches } = pick(items, fallbackIds[role]))
    }
    if (match) out[role] = match
    else ctx.unmatched.push({ path, reason: matches.length > 1 ? 'several' : 'none', candidates: candidates(matches, items) })
  }
  return out
}

/**
 * The fields of each type's create screen: type id → [{id, name, allowedValues}].
 *
 * @param {object} meta - createmeta answer
 * @returns {Map<string, object[]>}
 */
function createFieldsByType(meta) {
  const byType = new Map()
  for (const type of meta?.projects?.[0]?.issuetypes ?? []) {
    const fields = Object.entries(type.fields ?? {}).map(([id, f]) => ({
      id, name: String(f?.name ?? id), allowedValues: f?.allowedValues ?? [],
    }))
    byType.set(String(type.id), fields)
  }
  return byType
}

/**
 * Discover the register profile of a project.
 *
 * @param {object} config
 * @param {object} client
 * @param {string} project - project key (uppercase)
 * @param {{samples?: string[], names?: Record<string, string>, stored?: object|null}} [opts]
 * @returns {Promise<{discovered: object, unmatched: object[], notes: string[]}>}
 */
export async function discoverProfile(config, client, project, { samples = [], names = {}, stored = null } = {}) {
  const ctx = { names, unmatched: [] }
  const notes = []
  const discovered = {}
  if (Object.keys(names).length) discovered.names = { ...names }

  // Issue types.
  const proj = await client.getProject(config, project)
  const types = (proj?.issueTypes ?? []).map((t) => ({ id: String(t.id), name: String(t.name) }))
  const typeMatch = matchSection(ctx, 'issueTypes', ISSUE_TYPE_ROLES, types)
  discovered.issueTypes = Object.fromEntries(Object.entries(typeMatch).map(([role, t]) => [role, t.id]))
  const typeIds = { ...stored?.issueTypes, ...discovered.issueTypes }

  // Statuses, per register type.
  const perType = await client.getProjectStatuses(config, project)
  const statusesOf = (typeRole) => {
    const entry = (perType ?? []).find((t) => String(t.id) === String(typeIds[typeRole]))
    return (entry?.statuses ?? []).map((s) => ({ id: String(s.id), name: String(s.name) }))
  }
  discovered.statuses = {}
  for (const typeRole of ISSUE_TYPE_ROLES) {
    if (!typeIds[typeRole]) continue
    const roles = STATUS_ROLES.filter((role) => STATUS_TYPE[role] === typeRole)
    const fallback = Object.fromEntries(Object.entries(SYSTEM_STATUS_IDS).map(([role, id]) => [role, [id]]))
    const found = matchSection(ctx, 'statuses', roles, statusesOf(typeRole), fallback)
    for (const [role, s] of Object.entries(found)) discovered.statuses[role] = s.id
  }

  // Fields: create-screen fields per type, transition-screen fields from the global list.
  discovered.fields = {}
  const presentTypeIds = ISSUE_TYPE_ROLES.map((r) => typeIds[r]).filter(Boolean)
  if (presentTypeIds.length) {
    const byType = createFieldsByType(await client.getCreateMeta(config, project, presentTypeIds))
    for (const typeRole of ISSUE_TYPE_ROLES) {
      if (!typeIds[typeRole]) continue
      const fields = byType.get(String(typeIds[typeRole])) ?? []
      const found = matchSection(ctx, 'fields', CREATE_FIELDS[typeRole], fields)
      for (const [role, field] of Object.entries(found)) {
        discovered.fields[role] = field.id
        const optionKey = OPTION_FIELDS[role]
        if (!optionKey || !field.allowedValues.length) continue
        discovered[optionKey] = role === 'section'
          ? field.allowedValues.map((v) => ({ id: String(v.id), value: String(v.value) }))
          : field.allowedValues.map((v) => String(v.value))
      }
    }
  }
  const allFields = (await client.listFields(config)).map((f) => ({ id: String(f.id), name: String(f.name) }))
  const transitionFields = matchSection(ctx, 'fields', TRANSITION_FIELDS, allFields)
  for (const [role, field] of Object.entries(transitionFields)) discovered.fields[role] = field.id

  // Link types.
  const { issueLinkTypes = [] } = await client.listIssueLinkTypes(config)
  const links = issueLinkTypes.map((t) => ({ ...t, id: String(t.id), name: String(t.name) }))
  discovered.linkTypes = Object.fromEntries(Object.entries(matchSection(ctx, 'linkTypes', LINK_ROLES, links))
    .map(([role, t]) => [role, { id: t.id, name: t.name, inward: t.inward, outward: t.outward }]))

  // Transitions, learned from the samples in their current status.
  const statusIds = { ...stored?.statuses, ...discovered.statuses }
  discovered.transitions = {}
  for (const sample of samples) {
    const key = sample.trim().toUpperCase()
    const meta = await client.getIssueEditMeta(config, key)
    const typeId = String(meta?.fields?.issuetype?.id ?? '')
    if (!Object.values(typeIds).includes(typeId)) {
      throw new JiraError(`${key} is not a register issue (decision or question) of ${project} — give samples of the register types.`)
    }
    const statusId = String(meta?.fields?.status?.id ?? '')
    const fromStatus = Object.keys(statusIds).find((role) => statusIds[role] === statusId)
    if (!fromStatus) {
      notes.push(`${key}: its status "${meta?.fields?.status?.name ?? statusId}" is not a known register status, so nothing was learned from it.`)
      continue
    }
    const offered = (meta.transitions ?? []).map((t) => ({ id: String(t.id), name: String(t.name), to: String(t.to?.id ?? '') }))
    for (const [role, targetRole] of Object.entries(TRANSITIONS_FROM[fromStatus])) {
      const path = `transitions.${role}`
      const override = names[path]
      let found
      if (override) {
        found = pick(offered, [override])
      } else {
        const byTarget = offered.filter((t) => statusIds[targetRole] && t.to === statusIds[targetRole])
        found = byTarget.length === 1 ? { match: byTarget[0], matches: byTarget } : pick(offered, ENGLISH_NAMES.transitions[role])
      }
      if (found.match) {
        discovered.transitions[role] = { ...discovered.transitions[role], [fromStatus]: found.match.id }
      } else {
        ctx.unmatched.push({
          path, from: fromStatus, sample: key, reason: found.matches.length > 1 ? 'several' : 'none',
          candidates: candidates(found.matches, offered),
        })
      }
    }
  }

  return { discovered, unmatched: ctx.unmatched, notes }
}

/**
 * The (role, from-status) pairs a complete profile has: every transition the
 * register tools may run.
 *
 * @returns {{role: string, from: string}[]}
 */
export function expectedTransitions() {
  const out = []
  for (const [from, roles] of Object.entries(TRANSITIONS_FROM)) {
    for (const role of Object.keys(roles)) out.push({ role, from })
  }
  return out
}
