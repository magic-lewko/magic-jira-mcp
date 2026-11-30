import { z } from 'zod'
import { loadEntry, registerLinks } from '../registry/read.mjs'
import { resolveArea } from '../registry/areas.mjs'
import { editableDecisionRefusal, refuseFirst } from '../registry/rules.mjs'
import { formatPlan, formatResult, linkOp, runPlan } from '../registry/write.mjs'

/** WRITE tool. Sets the areas of a decision (SPEC §4.7). Dry run by default. */
export default {
  name: 'set_decision_areas',
  config: {
    title: 'Set decision areas (WRITE)',
    description: 'Set the areas of a decision, replacing its current ones. The first area is the main one '
      + '(the Epic Link); the others become concerns-area links, added and deleted to match. Areas are epics, '
      + 'given by key or exact name. Only a proposed or in-force decision can be changed; an empty or '
      + 'unchanged list is refused. Call it after the user agreed. dry_run defaults to true: show the plan, '
      + 'and write with dry_run=false only after the user confirmed it.',
    inputSchema: {
      key: z.string().describe('The decision, e.g. "PROJ-120"'),
      areas: z.array(z.string()).describe('The areas it is to have, the main one first (epic keys or names)'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {{key: string, areas: string[], dry_run?: boolean}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    refuseFirst([(args.areas ?? []).some((a) => String(a).trim()) ? null : 'give at least one area; a decision always has its main area.'])
    const { ctx, issue, view } = await loadEntry(config, client, args.key, 'decision')
    refuseFirst([editableDecisionRefusal(view)])

    const wanted = []
    for (const area of args.areas.filter((a) => String(a).trim())) {
      const resolved = await resolveArea(config, client, ctx.project, area)
      if (!wanted.some((w) => w.key === resolved.key)) wanted.push(resolved)
    }
    const [main, ...extra] = wanted
    const currentMain = issue.fields?.[ctx.epicField] ? String(issue.fields[ctx.epicField]) : undefined
    const currentExtra = registerLinks(issue, ctx.profile).filter((l) => l.role === 'concerns_area' && l.direction === 'to')
    const wantedExtra = new Set(extra.map((e) => e.key))
    const toDelete = currentExtra.filter((l) => !wantedExtra.has(l.other.key))
    const toAdd = extra.filter((e) => !currentExtra.some((l) => l.other.key === e.key))
    refuseFirst([main.key === currentMain && !toDelete.length && !toAdd.length ? `${view.key} already has these areas.` : null])

    const ops = []
    if (main.key !== currentMain) {
      ops.push({ kind: 'update', issue: view.key, fields: { [ctx.epicField]: main.key }, text: `${view.key}: main area ${currentMain ?? '(none)'} → ${main.key}` })
    }
    for (const l of toDelete) ops.push({ kind: 'deleteLink', issue: view.key, linkId: l.id, text: `delete the link ${view.key} concerns area ${l.other.key}` })
    for (const e of toAdd) ops.push(linkOp(ctx.profile, 'concerns_area', view.key, e.key))

    if (args.dry_run !== false) return formatPlan(ops)
    return formatResult(await runPlan(config, client, ctx, ops), { server: config.server, title: `Areas of ${view.key} set` })
  },
}
