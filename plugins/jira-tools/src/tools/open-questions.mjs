import { z } from 'zod'
import { JiraError } from '../jira-client.mjs'
import { requireRole } from '../registry/profile.mjs'
import {
  LIST_CAP, areaCondition, concernsCondition, jqlField, jqlString, mapQuestion, queueOrder, readFields, registerContext,
  searchAll,
} from '../registry/read.mjs'
import { resolveArea } from '../registry/areas.mjs'
import { formatQuestionLine, pageNote } from '../registry/format.mjs'

/** The queue of a project's open questions (SPEC §4.7). */
export default {
  name: 'open_questions',
  config: {
    title: 'Open questions',
    description: 'The queue of the register\'s open questions: one line per question (key, section, how long '
      + 'it has waited, who it is handed to, the question), ordered by the section order, then the longest '
      + 'waiting first. Read a question whole with get_question. Use it to avoid answering, as if settled, '
      + 'something the project is deliberately holding open. Narrow it with section, area (epic key or name), '
      + 'concerns (a story key) and assignee.',
    inputSchema: {
      project: z.string().describe('Project key, e.g. "PROJ"'),
      section: z.string().optional().describe('One section, as the Section field offers it'),
      area: z.string().optional().describe('Area: epic key or exact epic name'),
      concerns: z.string().optional().describe('Only questions concerning this story or task key'),
      assignee: z.string().optional().describe('Only questions handed to this username'),
      limit: z.number().int().min(1).max(100).optional().describe('Lines per page (default 50, max 100)'),
      offset: z.number().int().min(0).optional().describe('Questions to skip (default 0)'),
    },
  },

  /**
   * @param {object} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run(args, { config, client }) {
    const project = args.project.trim().toUpperCase()
    const ctx = await registerContext(config, client, project)
    const { profile } = ctx
    const limit = args.limit ?? 50
    const offset = args.offset ?? 0

    const where = [
      `project = ${project}`,
      `issuetype = ${requireRole(profile, 'issueTypes.question')}`,
      `status = ${requireRole(profile, 'statuses.open')}`,
    ]
    if (args.section) {
      const options = profile.sectionOptions ?? []
      const option = options.find((o) => o.value.toLowerCase() === args.section.trim().toLowerCase())
      if (!option) throw new JiraError(`Section must be one of: ${options.map((o) => o.value).join(', ') || '(no sections in the profile)'}.`)
      where.push(`${jqlField(requireRole(profile, 'fields.section'))} = ${jqlString(option.value)}`)
    }
    if (args.area) {
      const area = await resolveArea(config, client, project, args.area)
      where.push(areaCondition(ctx, area.key))
    }
    if (args.concerns) where.push(concernsCondition(ctx, args.concerns.trim().toUpperCase()))
    if (args.assignee) where.push(`assignee = ${jqlString(args.assignee.trim())}`)

    const { issues, total } = await searchAll(config, client, `${where.join(' AND ')} ORDER BY created ASC`, readFields(ctx))
    const ordered = queueOrder(issues.map((issue) => mapQuestion(issue, ctx)), profile.sectionOptions)
    const page = ordered.slice(offset, offset + limit)
    if (!page.length) return offset ? `No open questions from offset ${offset} (total ${ordered.length}).` : 'No open questions match.'
    const note = pageNote({ from: offset, shown: page.length, total: Math.max(total, ordered.length), capped: total > LIST_CAP })
    return [...page.map(formatQuestionLine), ...(note ? [note] : [])].join('\n')
  },
}
