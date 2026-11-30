import { z } from 'zod'
import { JiraError } from '../jira-client.mjs'
import { assertWriteBudget, consumeWriteBudget } from '../write-guard.mjs'
import { discoverProfile } from '../registry/discovery.mjs'
import { loadRegistryProfile, mergeProfile, saveRegistryProfile } from '../registry/profile.mjs'
import { formatProfile, formatUnmatched, missingRoles } from '../registry/profile-text.mjs'

/** Most sample issues per call. */
const MAX_SAMPLES = 10

/**
 * WRITE tool. Discovers the register ids of a project and merges them into the
 * stored profile (SPEC §4.7, §5.3). Dry run by default.
 */
export default {
  name: 'set_registry_profile',
  config: {
    title: 'Set register profile (WRITE)',
    description: 'Discover the Jira ids of a project\'s decision and question register and merge them '
      + 'into the profile stored in Jira (a role found again replaces the stored one; stored roles not '
      + 'found again stay). Roles it cannot match are listed with the instance\'s candidate names: pass '
      + 'the user\'s pick in `names` (role path → name or field id, e.g. {"fields.level": "Decision level"}). '
      + 'Transitions are learned only from sample issues, per their current status — give samples in '
      + 'the statuses whose transitions are missing. dry_run defaults to true: show the preview, and '
      + 'save with dry_run=false only after the user confirmed it. Saving needs the Administer Projects '
      + 'permission. Use through /jira-tools:registry-config.',
    inputSchema: {
      project: z.string().describe('Project key, e.g. "PROJ"'),
      samples: z.array(z.string()).max(MAX_SAMPLES).optional()
        .describe('Register issue keys to learn transitions from, e.g. ["PROJ-12", "PROJ-40"]'),
      names: z.record(z.string(), z.string()).optional()
        .describe('The user\'s picks for unmatched roles: role path → name or id, e.g. {"issueTypes.decision": "ADR"}'),
      dry_run: z.boolean().optional().describe('Default true: preview only. false = save.'),
    },
  },

  /**
   * @param {{project: string, samples?: string[], names?: Record<string, string>, dry_run?: boolean}} args
   * @param {{config: object, client: object, refreshRegistry?: () => Promise<boolean>}} ctx
   * @returns {Promise<string>}
   */
  async run({ project, samples = [], names = {}, dry_run = true }, { config, client, refreshRegistry }) {
    const key = project.trim().toUpperCase()
    const foreign = samples.map((s) => s.trim().toUpperCase()).filter((s) => !s.startsWith(`${key}-`))
    if (foreign.length) {
      throw new JiraError(`Samples must be issues of ${key}: ${foreign.join(', ')}.`)
    }
    if (!dry_run) assertWriteBudget(config, 'write', 1)

    const { profile: stored, warning } = await loadRegistryProfile(config, client, key)
    const { discovered, unmatched, notes } = await discoverProfile(config, client, key, { samples, names, stored })
    const merged = mergeProfile(stored, discovered)
    const missing = missingRoles(merged)
    const report = [
      ...formatProfile(merged),
      ...(unmatched.length ? ['Not matched (pick one and pass it in `names`):', ...formatUnmatched(unmatched)] : []),
      ...notes,
      missing.length ? `Still missing: ${missing.join(', ')}` : 'Still missing: nothing.',
      ...(warning ? [`Note: ${warning}`] : []),
    ]

    if (dry_run) {
      return [`Preview, nothing saved. The register profile of ${key} would be:`, ...report,
        'Save with dry_run=false after the user confirmed it.'].join('\n')
    }

    const me = await client.getMyself(config)
    const profile = { ...merged, updatedBy: me?.name ?? '?', updatedAt: new Date().toISOString() }
    consumeWriteBudget(config, 'write')
    try {
      await saveRegistryProfile(config, client, key, profile)
    } catch (err) {
      if (err instanceof JiraError && err.status === 403) {
        throw new JiraError(
          `Not saved — changing the register profile of ${key} needs the Administer Projects permission. `
          + 'Ask a project admin to save it or to give you the permission.',
        )
      }
      throw err
    }
    // The register tools show up now if they were hidden.
    await refreshRegistry?.().catch(() => false)
    return [`Saved the register profile of ${key} in Jira. Everyone who works on ${key} with jira-tools gets it:`,
      ...report].join('\n')
  },
}
