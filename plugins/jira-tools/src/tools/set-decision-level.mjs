import { z } from 'zod'
import { requireRole } from '../registry/profile.mjs'
import { loadEntry } from '../registry/read.mjs'
import { editableDecisionRefusal, pickOption, refuseFirst } from '../registry/rules.mjs'
import { formatPlan, formatResult, runPlan } from '../registry/write.mjs'

/** WRITE tool. Changes the level of a decision (SPEC §4.7). Dry run by default. */
export default {
  name: 'set_decision_level',
  config: {
    title: 'Set decision level (WRITE)',
    description: 'Change the level of a decision: binding (product or architecture, holds for future work) '
      + 'or implementation (a detail of one story — the decision must concern one). Only a proposed or '
      + 'in-force decision can be changed; an unchanged level is refused. Call it after the user agreed. '
      + 'dry_run defaults to true: show the plan, and write with dry_run=false only after the user confirmed it.',
    inputSchema: {
      key: z.string().describe('The decision, e.g. "PROJ-120"'),
      level: z.string().describe('binding or implementation'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {{key: string, level: string, dry_run?: boolean}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const { ctx, view } = await loadEntry(config, client, args.key, 'decision')
    const level = pickOption(ctx.profile.levelOptions, args.level, 'level')
    refuseFirst([
      editableDecisionRefusal(view),
      (view.level ?? '').toLowerCase() === level.toLowerCase() ? `${view.key} is already ${level}.` : null,
      level.toLowerCase() === 'implementation' && !view.concerns.length
        ? `an implementation decision belongs to one story: link ${view.key} to it first (it concerns none).` : null,
    ])
    const ops = [{
      kind: 'update', issue: view.key, fields: { [requireRole(ctx.profile, 'fields.level')]: { value: level } },
      text: `${view.key}: level ${view.level ?? '(none)'} → ${level}`,
    }]
    if (args.dry_run !== false) return formatPlan(ops)
    return formatResult(await runPlan(config, client, ctx, ops), { server: config.server, title: `Level of ${view.key} set` })
  },
}
