import { z } from 'zod'
import { markdownToWiki } from '../wiki-markup.mjs'
import { requireRole } from '../registry/profile.mjs'
import { registerContext } from '../registry/read.mjs'
import { resolveArea } from '../registry/areas.mjs'
import {
  cleanKeys, concernTargets, decisionInForceRefusal, duplicateRefusal, findRegisterDuplicate, loadReferenced,
  openQuestionRefusal, pickOption, refuseFirst, summaryRefusal,
} from '../registry/rules.mjs'
import { NEW, formatPlan, formatResult, jiraDateTime, linkOp, runPlan, transitionOp } from '../registry/write.mjs'

/**
 * WRITE tool. Records a decision in the register (SPEC §4.7): a new decision
 * is in force at once; it may supersede an older one in full or in part and
 * may answer an open question. Dry run by default.
 */
export default {
  name: 'add_decision',
  config: {
    title: 'Add decision (WRITE)',
    description: 'Record something that has been settled as a decision of the register, in force at once. '
      + 'Give the thesis in one sentence and the reason — a decision with no reason is refused: what you '
      + 'have is an open question, so use add_question. Give its level: binding (product or architecture, '
      + 'holds for future work) or implementation (a detail of one story, which must be named in concerns). '
      + 'You propose the level and the kind — say which you chose and why in your reply. Give the area (epic '
      + 'key or name) it belongs to. A change of mind is a new decision: overturns supersedes an older '
      + 'decision in full; refines supersedes it in part and needs still_stands — what of it still holds. '
      + 'answers closes an open question with this decision. A decision in force is an answer, not a topic: '
      + 'read how_it_is_now for the area first. dry_run defaults to true: show the plan, and write with '
      + 'dry_run=false only after the user confirmed it.',
    inputSchema: {
      project: z.string().describe('Project key, e.g. "PROJ"'),
      thesis: z.string().describe('What was settled, in one sentence (max 255 characters)'),
      rationale: z.string().describe('Why this way and not otherwise. Refused when empty'),
      level: z.string().describe('binding or implementation'),
      area: z.string().describe('Main area: epic key or exact epic name'),
      areas: z.array(z.string()).optional().describe('Further areas (epic keys or names)'),
      kind: z.string().optional().describe('Optional: business, technical or process. Leave it out when unsure'),
      concerns: z.array(z.string()).optional().describe('Story or task keys it concerns (a sub-task counts as its parent)'),
      not_included: z.string().optional().describe('What it deliberately does not settle'),
      overturns: z.string().optional().describe('Key of the decision in force this one replaces in full'),
      refines: z.string().optional().describe('Key of the decision in force this one replaces in part'),
      still_stands: z.string().optional().describe('With refines: what still holds of that decision, readable on its own'),
      answers: z.string().optional().describe('Key of the open question this decision answers (closes it)'),
      allow_duplicate: z.boolean().optional().describe('true only after the user confirmed a second decision with the same thesis'),
      dry_run: z.boolean().optional().describe('Default true: show the plan only. false = write.'),
    },
  },

  /**
   * @param {object} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const project = args.project.trim().toUpperCase()
    const thesis = String(args.thesis ?? '').trim()
    const overturns = args.overturns?.trim().toUpperCase()
    const refines = args.refines?.trim().toUpperCase()
    const answers = args.answers?.trim().toUpperCase()
    const concerns = cleanKeys(args.concerns ?? [])

    refuseFirst([
      String(args.rationale ?? '').trim() ? null : 'a decision needs its reason. With no reason, what you have is an open question — use add_question.',
      summaryRefusal(thesis, 'The thesis'),
      overturns && refines ? 'give overturns or refines, not both.' : null,
      refines && !String(args.still_stands ?? '').trim() ? 'refines needs still_stands: what of the older decision still holds.' : null,
    ])

    const ctx = await registerContext(config, client, project)
    const { profile } = ctx
    const level = pickOption(profile.levelOptions, args.level, 'level')
    const kind = args.kind ? pickOption(profile.kindOptions, args.kind, 'kind') : undefined
    refuseFirst([level.toLowerCase() === 'implementation' && !concerns.length
      ? 'an implementation decision belongs to one story: name it in concerns.' : null])

    const main = await resolveArea(config, client, project, args.area)
    const extra = []
    for (const a of args.areas ?? []) {
      const resolved = await resolveArea(config, client, project, a)
      if (resolved.key !== main.key && !extra.some((e) => e.key === resolved.key)) extra.push(resolved)
    }

    const referenced = await loadReferenced(config, client, project, [...concerns, overturns, refines, answers])
    refuseFirst([
      overturns ? decisionInForceRefusal(referenced.get(overturns), profile, 'overturns') : null,
      refines ? decisionInForceRefusal(referenced.get(refines), profile, 'refines') : null,
      answers ? openQuestionRefusal(referenced.get(answers), profile, 'answers') : null,
    ])
    const targets = await concernTargets(config, client, project, profile, concerns, referenced)

    const typeId = requireRole(profile, 'issueTypes.decision')
    if (!args.allow_duplicate) {
      const statuses = [profile.statuses?.proposed, profile.statuses?.in_force].filter(Boolean)
      refuseFirst([duplicateRefusal(await findRegisterDuplicate(config, client, project, typeId, statuses, thesis))])
    }

    const fields = {
      project: { key: project },
      issuetype: { id: typeId },
      summary: thesis,
      [requireRole(profile, 'fields.level')]: { value: level },
      [requireRole(profile, 'fields.rationale')]: markdownToWiki(args.rationale.trim()),
      [requireRole(profile, 'fields.decision_date')]: jiraDateTime(new Date()),
      [ctx.epicField]: main.key,
      labels: ['ai-generated'],
    }
    if (kind) fields[requireRole(profile, 'fields.kind')] = { value: kind }
    if (args.not_included?.trim()) fields[requireRole(profile, 'fields.not_included')] = markdownToWiki(args.not_included.trim())

    const ops = [
      { kind: 'create', issue: NEW, fields, text: `Create decision "${thesis}" (${level}${kind ? `, ${kind}` : ''}, area ${main.key})` },
      transitionOp(profile, NEW, 'accept', 'proposed'),
      ...targets.map((key) => linkOp(profile, 'concerns', NEW, key)),
      ...extra.map((a) => linkOp(profile, 'concerns_area', NEW, a.key)),
    ]
    if (overturns) ops.push(linkOp(profile, 'supersedes', NEW, overturns), transitionOp(profile, overturns, 'supersede', 'in_force'))
    if (refines) {
      ops.push(linkOp(profile, 'supersedes', NEW, refines),
        transitionOp(profile, refines, 'supersede_partially', 'in_force', { still_stands: args.still_stands.trim() }))
    }
    if (answers) {
      ops.push(linkOp(profile, 'resolves', NEW, answers), transitionOp(profile, answers, 'resolve', 'open', { answer: thesis }))
    }

    if (args.dry_run !== false) return formatPlan(ops)
    const result = await runPlan(config, client, ctx, ops)
    return formatResult(result, { server: config.server, title: 'Decision recorded' })
  },
}
