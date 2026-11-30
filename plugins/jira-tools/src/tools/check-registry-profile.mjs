import { z } from 'zod'
import { JiraError } from '../jira-client.mjs'
import { requireRegistryProfile } from '../registry/profile.mjs'
import { CREATE_FIELDS, EDITABLE_STATUS_ROLES, ISSUE_TYPE_ROLES, STATUS_TYPE } from '../registry/roles.mjs'
import { missingRoles } from '../registry/profile-text.mjs'

/** Most sample issues per call. */
const MAX_SAMPLES = 10

/**
 * Read tool. Checks the stored register profile against the project's Jira
 * (SPEC §4.7). Never writes.
 */
export default {
  name: 'check_registry_profile',
  config: {
    title: 'Check register profile',
    description: 'Check a project\'s register profile against its Jira: the stored ids still exist, the '
      + 'create screens offer the fields the register tools set, and — for each sample issue — the stored '
      + 'transitions are offered from its status and, in editable statuses, its fields are on the edit '
      + 'screen. Superseded and partially superseded samples are not editable by workflow: only their '
      + 'transitions are checked. Without samples, transitions and edit screens are unverifiable. '
      + 'Never writes.',
    inputSchema: {
      project: z.string().describe('Project key, e.g. "PROJ"'),
      samples: z.array(z.string()).max(MAX_SAMPLES).optional()
        .describe('Register issue keys to check transitions and edit screens on, e.g. ["PROJ-12"]'),
    },
  },

  /**
   * @param {{project: string, samples?: string[]}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run({ project, samples = [] }, { config, client }) {
    const key = project.trim().toUpperCase()
    const profile = await requireRegistryProfile(config, client, key)
    const problems = []
    const lines = []

    // Ids still exist.
    const proj = await client.getProject(config, key)
    const typeIds = new Set((proj?.issueTypes ?? []).map((t) => String(t.id)))
    for (const [role, id] of Object.entries(profile.issueTypes ?? {})) {
      if (!typeIds.has(String(id))) problems.push(`issue type ${role} (${id}) not found in ${key}`)
    }
    const perType = await client.getProjectStatuses(config, key)
    const statusIds = new Set((perType ?? []).flatMap((t) => (t.statuses ?? []).map((s) => String(s.id))))
    for (const [role, id] of Object.entries(profile.statuses ?? {})) {
      if (!statusIds.has(String(id))) problems.push(`status ${role} (${id}) not used by ${key}`)
    }
    const fieldIds = new Set((await client.listFields(config)).map((f) => String(f.id)))
    for (const [role, id] of Object.entries(profile.fields ?? {})) {
      if (!fieldIds.has(String(id))) problems.push(`field ${role} (${id}) not found`)
    }
    const { issueLinkTypes = [] } = await client.listIssueLinkTypes(config)
    const linkIds = new Set(issueLinkTypes.map((t) => String(t.id)))
    for (const [role, t] of Object.entries(profile.linkTypes ?? {})) {
      if (!linkIds.has(String(t.id))) problems.push(`link type ${role} (${t.id}) not found`)
    }

    // Create screens.
    const presentTypes = ISSUE_TYPE_ROLES.filter((role) => profile.issueTypes?.[role])
    if (presentTypes.length) {
      const meta = await client.getCreateMeta(config, key, presentTypes.map((role) => profile.issueTypes[role]))
      for (const typeRole of presentTypes) {
        const type = (meta?.projects?.[0]?.issuetypes ?? []).find((t) => String(t.id) === String(profile.issueTypes[typeRole]))
        const offered = new Set(Object.keys(type?.fields ?? {}))
        for (const role of CREATE_FIELDS[typeRole]) {
          const id = profile.fields?.[role]
          if (id && !offered.has(id)) problems.push(`field ${role} is not on the ${typeRole} create screen`)
        }
      }
    }

    // Samples: transitions from their status, edit screens in editable statuses.
    if (!samples.length) {
      lines.push('Transitions and edit screens: unverifiable (no sample issues given).')
    }
    for (const sample of samples) {
      const issueKey = sample.trim().toUpperCase()
      const meta = await client.getIssueEditMeta(config, issueKey)
      const typeId = String(meta?.fields?.issuetype?.id ?? '')
      const typeRole = ISSUE_TYPE_ROLES.find((role) => String(profile.issueTypes?.[role]) === typeId)
      if (!issueKey.startsWith(`${key}-`) || !typeRole) {
        throw new JiraError(`${issueKey} is not a register issue (decision or question) of ${key}.`)
      }
      const statusId = String(meta?.fields?.status?.id ?? '')
      const statusRole = Object.keys(profile.statuses ?? {}).find((role) => String(profile.statuses[role]) === statusId)
      if (!statusRole || STATUS_TYPE[statusRole] !== typeRole) {
        problems.push(`${issueKey}: status "${meta?.fields?.status?.name ?? statusId}" is not in the profile`)
        continue
      }
      const offered = new Set((meta.transitions ?? []).map((t) => String(t.id)))
      for (const [role, byStatus] of Object.entries(profile.transitions ?? {})) {
        const id = byStatus?.[statusRole]
        if (id && !offered.has(String(id))) problems.push(`${issueKey}: transition ${role} (${id}) is not offered from ${statusRole}`)
      }
      if (EDITABLE_STATUS_ROLES.includes(statusRole)) {
        const editable = new Set(Object.keys(meta.editmeta?.fields ?? {}))
        for (const role of CREATE_FIELDS[typeRole]) {
          const id = profile.fields?.[role]
          if (id && !editable.has(id)) problems.push(`${issueKey}: field ${role} is not on the edit screen`)
        }
        lines.push(`${issueKey} (${statusRole}): transitions and edit screen checked.`)
      } else {
        lines.push(`${issueKey} (${statusRole}): not editable by workflow (expected); transitions checked.`)
      }
    }

    const missing = missingRoles(profile)
    return [
      `Register profile check of ${key}:`,
      ...lines,
      ...(missing.length ? [`Missing roles: ${missing.join(', ')}`] : []),
      ...(problems.length ? [`Problems (${problems.length}):`, ...problems.map((p) => `- ${p}`)] : ['No problems found.']),
    ].join('\n')
  },
}
