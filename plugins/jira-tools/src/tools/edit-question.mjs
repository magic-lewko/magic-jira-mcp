import { z } from 'zod'
import { requireRole } from '../registry/profile.mjs'
import { loadEntry } from '../registry/read.mjs'
import { pickOption, refuseFirst } from '../registry/rules.mjs'
import { formatPlan, formatResult, runPlan } from '../registry/write.mjs'

/**
 * WRITE tool. Hands an open question to someone, or changes its
 * recommendation (SPEC §4.7). Dry run by default.
 */
export default {
  name: 'edit_question',
  config: {
    title: 'Edit question (WRITE)',
    description: 'Say who an open question is handed to for a decision (a Jira username) and what the author '
      + 'recommends, with the level that decision would have. Leave out what stays as it is; an empty string '
      + 'takes it away (clearing the recommendation also clears its level). Refused for a closed question, '
      + 'a level without a recommendation, and an edit that changes nothing. dry_run defaults to true: show '
      + 'the plan, and write with dry_run=false only after the user confirmed it.',
    inputSchema: {
      key: z.string().describe('The open question, e.g. "PROJ-77"'),
      assignee: z.string().optional().describe('Username it is handed to; "" to take it away'),
      recommendation: z.string().optional().describe('Recommended answer; "" to take it away'),
      recommended_level: z.string().optional().describe('binding or implementation; "" to take it away'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {{key: string, assignee?: string, recommendation?: string, recommended_level?: string, dry_run?: boolean}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const { ctx, view } = await loadEntry(config, client, args.key, 'question')
    const { profile } = ctx
    refuseFirst([view.status === 'open' ? null : `${view.key} is closed: a closed question is not handed to anyone.`])

    const given = (v) => v !== undefined
    const next = {
      assignee: given(args.assignee) ? args.assignee.trim() || null : view.assignee ?? null,
      recommendation: given(args.recommendation) ? args.recommendation.trim() || null : view.recommendation ?? null,
      level: given(args.recommended_level) ? args.recommended_level.trim() || null : view.recommendedLevel ?? null,
    }
    if (given(args.recommendation) && !next.recommendation) next.level = null
    if (next.level) next.level = pickOption(profile.recommendedLevelOptions, next.level, 'recommended_level')
    refuseFirst([next.level && !next.recommendation ? 'a recommended level needs a recommendation.' : null])

    const fields = {}
    const changes = []
    if ((next.assignee ?? null) !== (view.assignee ?? null)) {
      fields.assignee = { name: next.assignee }
      changes.push(`handed to ${next.assignee ?? 'nobody'}`)
    }
    if ((next.recommendation ?? null) !== (view.recommendation ?? null)) {
      fields[requireRole(profile, 'fields.recommendation')] = next.recommendation
      changes.push(next.recommendation ? 'recommendation replaced' : 'recommendation removed')
    }
    if ((next.level ?? '').toLowerCase() !== (view.recommendedLevel ?? '').toLowerCase()) {
      fields[requireRole(profile, 'fields.recommended_level')] = next.level ? { value: next.level } : null
      changes.push(next.level ? `recommended level ${next.level}` : 'recommended level removed')
    }
    refuseFirst([changes.length ? null : `this edit changes nothing on ${view.key}.`])

    const ops = [{ kind: 'update', issue: view.key, fields, text: `${view.key}: ${changes.join(', ')}` }]
    if (args.dry_run !== false) return formatPlan(ops)
    return formatResult(await runPlan(config, client, ctx, ops), { server: config.server, title: `${view.key} edited` })
  },
}
