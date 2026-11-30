import { z } from 'zod'
import { requireRole } from '../registry/profile.mjs'
import { loadEntry } from '../registry/read.mjs'
import { editableDecisionRefusal, pickOption, refuseFirst } from '../registry/rules.mjs'
import { formatPlan, formatResult, runPlan } from '../registry/write.mjs'

/** WRITE tool. Sets or changes the kind of a decision (SPEC §4.7). Dry run by default. */
export default {
  name: 'set_decision_kind',
  config: {
    title: 'Set decision kind (WRITE)',
    description: 'Set the kind of a decision: business (a rule of the product or the domain — who sees what, '
      + 'what the system allows or requires), technical (how the system is built — architecture, libraries, '
      + 'data) or process (how the project is run — agreements with the client, releases, acceptance, tests). '
      + 'Only a proposed or in-force decision can be changed; an unchanged kind is refused. Call it after the '
      + 'user agreed. dry_run defaults to true: show the plan, and write with dry_run=false only after the '
      + 'user confirmed it.',
    inputSchema: {
      key: z.string().describe('The decision, e.g. "PROJ-120"'),
      kind: z.string().describe('business, technical or process'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {{key: string, kind: string, dry_run?: boolean}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const { ctx, view } = await loadEntry(config, client, args.key, 'decision')
    const kind = pickOption(ctx.profile.kindOptions, args.kind, 'kind')
    refuseFirst([
      editableDecisionRefusal(view),
      (view.decisionKind ?? '').toLowerCase() === kind.toLowerCase() ? `${view.key} is already ${kind}.` : null,
    ])
    const ops = [{
      kind: 'update', issue: view.key, fields: { [requireRole(ctx.profile, 'fields.kind')]: { value: kind } },
      text: `${view.key}: kind ${view.decisionKind ?? '(none)'} → ${kind}`,
    }]
    if (args.dry_run !== false) return formatPlan(ops)
    return formatResult(await runPlan(config, client, ctx, ops), { server: config.server, title: `Kind of ${view.key} set` })
  },
}
