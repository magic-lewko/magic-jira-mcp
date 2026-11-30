import { z } from 'zod'
import { markdownToWiki } from '../wiki-markup.mjs'
import { requireRole } from '../registry/profile.mjs'
import { registerContext } from '../registry/read.mjs'
import { resolveArea } from '../registry/areas.mjs'
import {
  cleanKeys, concernTargets, duplicateRefusal, findRegisterDuplicate, loadReferenced, openQuestionRefusal,
  pickOption, pickSection, refuseFirst, summaryRefusal,
} from '../registry/rules.mjs'
import { NEW, formatPlan, formatResult, linkOp, runPlan, transitionOp } from '../registry/write.mjs'

/**
 * WRITE tool. Records an open question in the register (SPEC §4.7). Dry run
 * by default.
 */
export default {
  name: 'add_question',
  config: {
    title: 'Add question (WRITE)',
    description: 'Record something that is not settled yet as an open question of the register. It needs '
      + 'what would close it — a measurement, a check, a specific step or whose decision — because a '
      + 'question with no closing condition is procrastination with a number. Use this when a decision was '
      + 'refused for having no reason: that is what it actually was. section says how urgent it is or how it '
      + 'gets settled (one of the Section options), not what it is about; the area is the epic it is about. '
      + 'assignee is who it is handed to for a decision; recommendation is your recommended answer, with the '
      + 'level that decision would have. overturns: this question repeats an older open one and closes it. '
      + 'dry_run defaults to true: show the plan, and write with dry_run=false only after the user confirmed it.',
    inputSchema: {
      project: z.string().describe('Project key, e.g. "PROJ"'),
      question: z.string().describe('The question itself, in one sentence (max 255 characters)'),
      closes_when: z.string().describe('What will close it. Refused when empty'),
      section: z.string().describe('Queue section, one of the Section options'),
      area: z.string().describe('Main area: epic key or exact epic name'),
      areas: z.array(z.string()).optional().describe('Further areas (epic keys or names)'),
      concerns: z.array(z.string()).optional().describe('Story or task keys it concerns or blocks'),
      context: z.string().optional().describe('Background, written to the description'),
      assignee: z.string().optional().describe('Username it is handed to for a decision'),
      recommendation: z.string().optional().describe('Your recommended answer'),
      recommended_level: z.string().optional().describe('With a recommendation: binding or implementation'),
      overturns: z.string().optional().describe('Key of an older open question this one repeats and closes'),
      allow_duplicate: z.boolean().optional().describe('true only after the user confirmed a second question with the same words'),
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
    const text = String(args.question ?? '').trim()
    const overturns = args.overturns?.trim().toUpperCase()
    const concerns = cleanKeys(args.concerns ?? [])
    const recommendation = args.recommendation?.trim()

    refuseFirst([
      summaryRefusal(text, 'The question'),
      String(args.closes_when ?? '').trim() ? null : 'a question needs what will close it (closes_when).',
      args.recommended_level && !recommendation ? 'recommended_level needs a recommendation.' : null,
    ])

    const ctx = await registerContext(config, client, project)
    const { profile } = ctx
    const section = pickSection(profile.sectionOptions, args.section)
    const recommendedLevel = args.recommended_level
      ? pickOption(profile.recommendedLevelOptions, args.recommended_level, 'recommended_level') : undefined

    const main = await resolveArea(config, client, project, args.area)
    const extra = []
    for (const a of args.areas ?? []) {
      const resolved = await resolveArea(config, client, project, a)
      if (resolved.key !== main.key && !extra.some((e) => e.key === resolved.key)) extra.push(resolved)
    }

    const referenced = await loadReferenced(config, client, project, [...concerns, overturns])
    refuseFirst([overturns ? openQuestionRefusal(referenced.get(overturns), profile, 'overturns') : null])
    const targets = await concernTargets(config, client, project, profile, concerns, referenced)

    const typeId = requireRole(profile, 'issueTypes.question')
    if (!args.allow_duplicate) {
      const statuses = [profile.statuses?.open].filter(Boolean)
      refuseFirst([duplicateRefusal(await findRegisterDuplicate(config, client, project, typeId, statuses, text))])
    }

    const fields = {
      project: { key: project },
      issuetype: { id: typeId },
      summary: text,
      [requireRole(profile, 'fields.closes_when')]: args.closes_when.trim(),
      [requireRole(profile, 'fields.section')]: { id: section.id },
      [ctx.epicField]: main.key,
      labels: ['ai-generated'],
    }
    if (args.context?.trim()) fields.description = markdownToWiki(args.context.trim())
    if (args.assignee?.trim()) fields.assignee = { name: args.assignee.trim() }
    if (recommendation) fields[requireRole(profile, 'fields.recommendation')] = recommendation
    if (recommendedLevel) fields[requireRole(profile, 'fields.recommended_level')] = { value: recommendedLevel }

    const ops = [
      { kind: 'create', issue: NEW, fields, text: `Create question "${text}" (section ${section.value}, area ${main.key})` },
      ...targets.map((key) => linkOp(profile, 'concerns', NEW, key)),
      ...extra.map((a) => linkOp(profile, 'concerns_area', NEW, a.key)),
    ]
    if (overturns) {
      ops.push(linkOp(profile, 'supersedes', NEW, overturns),
        transitionOp(profile, overturns, 'resolve', 'open', { answer: `Repeated by {${NEW}}.` }))
    }

    if (args.dry_run !== false) return formatPlan(ops)
    const result = await runPlan(config, client, ctx, ops)
    return formatResult(result, { server: config.server, title: 'Question recorded' })
  },
}
