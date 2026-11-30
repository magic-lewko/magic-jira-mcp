import { z } from 'zod'
import { loadRegistryProfile } from '../registry/profile.mjs'
import { excludeRegisterClause, formatProfile, missingRoles } from '../registry/profile-text.mjs'

/** The register profile of a project, stored in Jira (SPEC §5.3). */
export default {
  name: 'get_registry_profile',
  config: {
    title: 'Get register profile',
    description: 'Show the register profile of a project: the Jira ids of the decision and question '
      + 'register (issue types, statuses, fields, transitions, link types, Section options), the roles '
      + 'still missing, and a ready JQL clause that leaves register issues out (use it in project-wide '
      + 'searches). The profile is stored in Jira for the whole team. Create or refresh it with '
      + '/jira-tools:registry-config.',
    inputSchema: {
      project: z.string().describe('Project key, e.g. "PROJ"'),
    },
  },

  /**
   * @param {{project: string}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run({ project }, { config, client }) {
    const key = project.trim().toUpperCase()
    const { profile, warning } = await loadRegistryProfile(config, client, key)
    if (!profile) {
      return warning ?? `No register profile in ${key}. Set it up with /jira-tools:registry-config ${key}.`
    }
    const missing = missingRoles(profile)
    const clause = excludeRegisterClause(profile)
    return [
      `Register profile of ${key} (stored in Jira, shared by everyone who works on ${key} with jira-tools):`,
      ...formatProfile(profile),
      missing.length ? `Missing: ${missing.join(', ')}` : 'Missing: nothing.',
      ...(clause ? [`JQL clause to leave register issues out: ${clause}`] : []),
      ...(profile.updatedBy || profile.updatedAt
        ? [`Last change: ${profile.updatedBy ?? '?'}, ${profile.updatedAt?.slice(0, 10) ?? '?'}`]
        : []),
    ].join('\n')
  },
}
