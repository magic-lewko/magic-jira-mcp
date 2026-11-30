import { z } from 'zod'
import { loadEntry } from '../registry/read.mjs'
import { refuseFirst } from '../registry/rules.mjs'
import { formatPlan, formatResult, runPlan, transitionOp } from '../registry/write.mjs'

/**
 * WRITE tool. Writes or corrects what still stands of a partially superseded
 * decision (SPEC §4.7). The workflow keeps that status not editable, so the
 * text travels through the supersede-partially screen again. Dry run by default.
 */
export default {
  name: 'set_still_stands',
  config: {
    title: 'Set what still stands (WRITE)',
    description: 'Write or replace the what-still-stands text of a decision that is already partially '
      + 'superseded. Only that text changes: the status, the successor link and both theses stay. The '
      + 'status is not editable by workflow, so the tool reverts the supersession and runs supersede '
      + 'partially again with the new text. Refused for any other decision, an empty text, or the text '
      + 'already stored. dry_run defaults to true: show the plan, and write with dry_run=false only after '
      + 'the user confirmed it.',
    inputSchema: {
      key: z.string().describe('The partially superseded decision, e.g. "PROJ-110"'),
      still_stands: z.string().describe('What still holds of it, readable on its own'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {{key: string, still_stands: string, dry_run?: boolean}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const text = String(args.still_stands ?? '').trim()
    refuseFirst([text ? null : 'still_stands is empty.'])
    const { ctx, view } = await loadEntry(config, client, args.key, 'decision')
    refuseFirst([
      view.status !== 'partially_superseded' ? `${view.key} is not partially superseded (${view.statusName ?? view.status}).` : null,
      (view.stillStands ?? '').trim() === text ? `${view.key} already holds this text.` : null,
    ])
    const ops = [
      transitionOp(ctx.profile, view.key, 'revert_supersede', 'partially_superseded'),
      transitionOp(ctx.profile, view.key, 'supersede_partially', 'in_force', { still_stands: text }),
    ]
    if (args.dry_run !== false) return formatPlan(ops)
    return formatResult(await runPlan(config, client, ctx, ops), { server: config.server, title: `Still stands of ${view.key} replaced` })
  },
}
