import { z } from 'zod'
import { requireRole } from '../registry/profile.mjs'
import { loadEntry, registerLinks } from '../registry/read.mjs'
import { refuseFirst } from '../registry/rules.mjs'
import { formatPlan, formatResult, runPlan, transitionOp } from '../registry/write.mjs'

/**
 * WRITE tool. Undoes a mistaken supersession (SPEC §4.7) — a correction of a
 * recording error, not a change of mind. Dry run by default.
 */
export default {
  name: 'undo_supersession',
  config: {
    title: 'Undo supersession (WRITE)',
    description: 'Correct a recording error: undo an accidental supersession of one decision by another. '
      + 'The older decision returns to in force, the supersedes link from the newer one is deleted, and a '
      + 'what-still-stands text is cleared; neither thesis changes. Refused unless the older decision is '
      + 'superseded or partially superseded by exactly the named newer one. A change of mind is NOT this: '
      + 'it is a new decision through add_decision (overturns or refines). dry_run defaults to true: show '
      + 'the plan, and write with dry_run=false only after the user confirmed it.',
    inputSchema: {
      key: z.string().describe('The older decision mistakenly superseded, e.g. "PROJ-110"'),
      by: z.string().describe('The newer decision its supersedes link comes from, e.g. "PROJ-130"'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {{key: string, by: string, dry_run?: boolean}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const by = args.by.trim().toUpperCase()
    const { ctx, issue, view } = await loadEntry(config, client, args.key, 'decision')
    const link = registerLinks(issue, ctx.profile).find((l) => l.role === 'supersedes' && l.direction === 'from' && l.other.key === by)
    refuseFirst([
      ['superseded', 'partially_superseded'].includes(view.status) ? null : `${view.key} is not superseded (${view.statusName ?? view.status}).`,
      link ? null : `${view.key} has no supersedes link from ${by}.`,
    ])

    const ops = [
      transitionOp(ctx.profile, view.key, 'revert_supersede', view.status),
      { kind: 'deleteLink', issue: view.key, linkId: link.id, text: `delete the link ${by} supersedes ${view.key}` },
    ]
    if (view.status === 'partially_superseded') {
      ops.push({
        kind: 'update', issue: view.key, fields: { [requireRole(ctx.profile, 'fields.still_stands')]: null },
        text: `${view.key}: clear still stands`,
      })
    }
    if (args.dry_run !== false) return formatPlan(ops)
    return formatResult(await runPlan(config, client, ctx, ops), { server: config.server, title: `Supersession of ${view.key} by ${by} undone` })
  },
}
