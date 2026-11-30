/**
 * @fileoverview Text of the register profile for the profile tools: the
 * roles with their ids, what is still missing, and the JQL clause skills use
 * to leave register issues out.
 */

import { CREATE_FIELDS, FIELD_ROLES, ISSUE_TYPE_ROLES, LINK_ROLES, OPTION_FIELDS, STATUS_ROLES, TRANSITION_FIELDS } from './roles.mjs'
import { expectedTransitions } from './discovery.mjs'

/** Field roles a complete profile has (create-screen and transition-screen fields). */
const EXPECTED_FIELDS = [...CREATE_FIELDS.decision, ...CREATE_FIELDS.question, ...TRANSITION_FIELDS]

/**
 * Role paths a complete profile has but this one lacks.
 *
 * @param {object|null} profile
 * @returns {string[]} e.g. ["fields.answer", "transitions.accept from proposed"]
 */
export function missingRoles(profile) {
  const p = profile ?? {}
  const missing = []
  for (const role of ISSUE_TYPE_ROLES) if (!p.issueTypes?.[role]) missing.push(`issueTypes.${role}`)
  for (const role of STATUS_ROLES) if (!p.statuses?.[role]) missing.push(`statuses.${role}`)
  for (const role of FIELD_ROLES.filter((r) => EXPECTED_FIELDS.includes(r))) {
    if (!p.fields?.[role]) missing.push(`fields.${role}`)
  }
  for (const role of LINK_ROLES) if (!p.linkTypes?.[role]) missing.push(`linkTypes.${role}`)
  for (const { role, from } of expectedTransitions()) {
    if (!p.transitions?.[role]?.[from]) missing.push(`transitions.${role} from ${from}`)
  }
  for (const [role, key] of Object.entries(OPTION_FIELDS)) {
    if (p.fields?.[role] && !p[key]?.length) missing.push(`${key} (options of ${role})`)
  }
  return missing
}

/**
 * JQL clause that leaves the register issues out, or null without any type id.
 *
 * @param {object|null} profile
 * @returns {string|null}
 */
export function excludeRegisterClause(profile) {
  const ids = ISSUE_TYPE_ROLES.map((role) => profile?.issueTypes?.[role]).filter(Boolean)
  return ids.length ? `issuetype not in (${ids.join(', ')})` : null
}

/**
 * @param {Record<string, string>|undefined} map
 * @returns {string}
 */
function idList(map) {
  const entries = Object.entries(map ?? {})
  return entries.length ? entries.map(([role, id]) => `${role} ${id}`).join(', ') : '(none)'
}

/**
 * The profile as text, one line per section.
 *
 * @param {object} profile
 * @returns {string[]}
 */
export function formatProfile(profile) {
  const transitions = Object.entries(profile.transitions ?? {}).map(([role, byStatus]) => {
    const parts = Object.entries(byStatus).map(([from, id]) => `from ${from} ${id}`)
    return `${role} (${parts.join(', ')})`
  })
  const links = Object.entries(profile.linkTypes ?? {}).map(([role, t]) => `${role} "${t.name}" ${t.id}`)
  const lines = [
    `Issue types: ${idList(profile.issueTypes)}`,
    `Statuses: ${idList(profile.statuses)}`,
    `Fields: ${idList(profile.fields)}`,
    `Transitions: ${transitions.length ? transitions.join('; ') : '(none)'}`,
    `Link types: ${links.length ? links.join(', ') : '(none)'}`,
  ]
  if (profile.sectionOptions?.length) {
    lines.push(`Section options (queue order): ${profile.sectionOptions.map((o) => o.value).join(', ')}`)
  }
  if (profile.levelOptions?.length) lines.push(`Level options: ${profile.levelOptions.join(', ')}`)
  if (profile.kindOptions?.length) lines.push(`Kind options: ${profile.kindOptions.join(', ')}`)
  if (profile.recommendedLevelOptions?.length) {
    lines.push(`Recommended level options: ${profile.recommendedLevelOptions.join(', ')}`)
  }
  const names = Object.entries(profile.names ?? {})
  if (names.length) lines.push(`Names picked on this instance: ${names.map(([path, n]) => `${path} = "${n}"`).join(', ')}`)
  return lines
}

/**
 * Unmatched roles of a discovery as text, with their candidates.
 *
 * @param {object[]} unmatched
 * @returns {string[]}
 */
export function formatUnmatched(unmatched) {
  return unmatched.map((u) => {
    const where = u.from ? ` from ${u.from} (sample ${u.sample})` : ''
    const why = u.reason === 'several' ? 'several match' : 'no match'
    const list = u.candidates.map((c) => `"${c.name}" (${c.id})`).join(', ') || '(no candidates)'
    return `- ${u.path}${where}: ${why}. Candidates: ${list}`
  })
}
