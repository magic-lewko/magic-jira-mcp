import { z } from 'zod'
import { JiraError } from '../jira-client.mjs'
import { projectOf, registerContext, rolesOf } from '../registry/read.mjs'
import { loadReferenced, openQuestionRefusal, refuseFirst } from '../registry/rules.mjs'
import { formatPlan, formatResult, linkOp, runPlan, transitionOp } from '../registry/write.mjs'

/**
 * WRITE tool. Closes an open question with a decision that already stands
 * (SPEC §4.7). Dry run by default.
 */
export default {
  name: 'close_question',
  config: {
    title: 'Close question (WRITE)',
    description: 'Close an open question with a decision of the register that already stands and answers '
      + 'it — for a question answered before it was asked, so no second decision is written. Call it only '
      + 'after the user agreed that this decision answers this question. The decision must be in force or '
      + 'partially superseded. answer defaults to the decision\'s thesis. To record a NEW decision that '
      + 'answers a question, use add_decision with answers instead. dry_run defaults to true: show the plan, '
      + 'and write with dry_run=false only after the user confirmed it.',
    inputSchema: {
      key: z.string().describe('The open question, e.g. "PROJ-77"'),
      decision: z.string().describe('The decision that answers it, e.g. "PROJ-120"'),
      answer: z.string().optional().describe('The answer text (default: the decision\'s thesis)'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {{key: string, decision: string, answer?: string, dry_run?: boolean}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const key = args.key.trim().toUpperCase()
    const decisionKey = args.decision.trim().toUpperCase()
    const project = projectOf(key)
    const ctx = await registerContext(config, client, project)
    const { profile } = ctx

    const referenced = await loadReferenced(config, client, project, [key, decisionKey])
    const decision = referenced.get(decisionKey)
    const roles = rolesOf(decision, profile)
    refuseFirst([
      openQuestionRefusal(referenced.get(key), profile, 'key'),
      roles.type !== 'decision' ? `decision must name a decision; ${decisionKey} is a ${decision.fields?.issuetype?.name ?? 'other issue'}.` : null,
      roles.type === 'decision' && !['in_force', 'partially_superseded'].includes(roles.status)
        ? `${decisionKey} is not in force (${decision.fields?.status?.name ?? roles.status ?? '?'}) — it cannot answer a question.` : null,
    ])
    const answer = args.answer?.trim() || String(decision.fields?.summary ?? '').trim()
    if (!answer) throw new JiraError('Not written — the answer is empty.')

    const ops = [
      linkOp(profile, 'resolves', decisionKey, key),
      transitionOp(profile, key, 'resolve', 'open', { answer }),
    ]
    if (args.dry_run !== false) return formatPlan(ops)
    const result = await runPlan(config, client, ctx, ops)
    return formatResult(result, { server: config.server, title: `${key} closed by ${decisionKey}` })
  },
}
