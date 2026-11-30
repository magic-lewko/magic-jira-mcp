import { z } from 'zod'
import { projectOf, registerContext, rolesOf } from '../registry/read.mjs'
import { decisionInForceRefusal, loadReferenced, refuseFirst } from '../registry/rules.mjs'
import { formatPlan, formatResult, linkOp, runPlan, transitionOp } from '../registry/write.mjs'

/**
 * WRITE tool. Points an existing decision at a later one that overturns part
 * of it (SPEC §4.7). Dry run by default.
 */
export default {
  name: 'mark_partly_overturned',
  config: {
    title: 'Mark decision partly overturned (WRITE)',
    description: 'Point an existing decision at a later decision that overturns part of it, when the later '
      + 'one is already recorded — add_decision with refines does the same at the moment of writing. The '
      + 'older decision becomes partially superseded; its text is not touched. Say what still stands of it: '
      + 'how_it_is_now shows that as its current version. Refused when the older one already has a successor '
      + 'or is not in force, or the later one is not in force or not later. dry_run defaults to true: show '
      + 'the plan, and write with dry_run=false only after the user confirmed it.',
    inputSchema: {
      key: z.string().describe('The older decision, part of which no longer holds, e.g. "PROJ-110"'),
      by: z.string().describe('The later decision that overturns that part, e.g. "PROJ-130"'),
      still_stands: z.string().describe('What still holds of the older decision, readable on its own'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {{key: string, by: string, still_stands: string, dry_run?: boolean}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const key = args.key.trim().toUpperCase()
    const by = args.by.trim().toUpperCase()
    const stillStands = String(args.still_stands ?? '').trim()
    refuseFirst([
      stillStands ? null : 'still_stands is empty: say what still holds of the older decision.',
      key === by ? 'key and by are the same decision.' : null,
    ])
    const ctx = await registerContext(config, client, projectOf(key))
    const { profile } = ctx
    const referenced = await loadReferenced(config, client, ctx.project, [key, by])
    const older = referenced.get(key)
    const later = referenced.get(by)
    const laterRoles = rolesOf(later, profile)
    refuseFirst([
      decisionInForceRefusal(older, profile, 'key'),
      laterRoles.type !== 'decision' ? `by must name a decision; ${by} is a ${later.fields?.issuetype?.name ?? 'other issue'}.` : null,
      laterRoles.type === 'decision' && laterRoles.status !== 'in_force' ? `by must be in force; ${by} is ${later.fields?.status?.name ?? '?'}.` : null,
      Date.parse(later.fields?.created ?? '') <= Date.parse(older.fields?.created ?? '')
        ? `${by} is not later than ${key}: a decision is overturned only by a later one.` : null,
    ])

    const ops = [
      linkOp(profile, 'supersedes', by, key),
      transitionOp(profile, key, 'supersede_partially', 'in_force', { still_stands: stillStands }),
    ]
    if (args.dry_run !== false) return formatPlan(ops)
    return formatResult(await runPlan(config, client, ctx, ops), { server: config.server, title: `${key} partly overturned by ${by}` })
  },
}
