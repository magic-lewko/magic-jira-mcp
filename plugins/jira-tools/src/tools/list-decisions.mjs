import { z } from 'zod'
import { JiraError } from '../jira-client.mjs'
import { STATUS_TYPE } from '../registry/roles.mjs'
import { requireRole } from '../registry/profile.mjs'
import { areaCondition, concernsCondition, jqlField, jqlString, mapDecision, readFields, registerContext } from '../registry/read.mjs'
import { resolveArea } from '../registry/areas.mjs'
import { formatDecisionLine, pageNote } from '../registry/format.mjs'

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** The decision index of a project's register (SPEC §4.7). */
export default {
  name: 'list_decisions',
  config: {
    title: 'List decisions',
    description: 'An index of the register\'s decisions, newest decision date first: one line per decision '
      + '(key, status, level, kind, date, thesis). Read a decision whole with get_decision. Narrow it with '
      + 'status (proposed, in_force, superseded, partially_superseded), level, kind, area (epic key or name), '
      + 'concerns (a story key), from and to (YYYY-MM-DD). Before working in an area, prefer how_it_is_now.',
    inputSchema: {
      project: z.string().describe('Project key, e.g. "PROJ"'),
      status: z.enum(['proposed', 'in_force', 'superseded', 'partially_superseded']).optional(),
      level: z.string().optional().describe('e.g. "binding" or "implementation"'),
      kind: z.string().optional().describe('e.g. "business", "technical" or "process"'),
      area: z.string().optional().describe('Area: epic key or exact epic name'),
      concerns: z.string().optional().describe('Only decisions concerning this story or task key'),
      from: z.string().optional().describe('Decided on or after this day, YYYY-MM-DD'),
      to: z.string().optional().describe('Decided on or before this day, YYYY-MM-DD'),
      limit: z.number().int().min(1).max(100).optional().describe('Lines per page (default 50, max 100)'),
      offset: z.number().int().min(0).optional().describe('Decisions to skip (default 0)'),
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

    const where = [`project = ${project}`, `issuetype = ${requireRole(profile, 'issueTypes.decision')}`]
    if (args.status) {
      if (STATUS_TYPE[args.status] !== 'decision') throw new JiraError(`"${args.status}" is not a decision status.`)
      where.push(`status = ${requireRole(profile, `statuses.${args.status}`)}`)
    }
    for (const [arg, role, optionKey] of [['level', 'level', 'levelOptions'], ['kind', 'kind', 'kindOptions']]) {
      if (!args[arg]) continue
      const options = profile[optionKey] ?? []
      const value = options.find((o) => o.toLowerCase() === args[arg].trim().toLowerCase())
      if (options.length && !value) throw new JiraError(`${arg} must be one of: ${options.join(', ')}.`)
      where.push(`${jqlField(requireRole(profile, `fields.${role}`))} = ${jqlString(value ?? args[arg].trim())}`)
    }
    if (args.area) {
      const area = await resolveArea(config, client, project, args.area)
      where.push(areaCondition(ctx, area.key))
    }
    if (args.concerns) where.push(concernsCondition(ctx, args.concerns.trim().toUpperCase()))
    const dateField = profile.fields?.decision_date ? jqlField(profile.fields.decision_date) : null
    for (const [arg, op] of [['from', '>='], ['to', '<=']]) {
      if (!args[arg]) continue
      if (!DAY.test(args[arg])) throw new JiraError(`${arg} must be a day as YYYY-MM-DD.`)
      if (!dateField) throw new JiraError('Field decision_date is not in the register profile — run /jira-tools:registry-config.')
      where.push(`${dateField} ${op} ${jqlString(arg === 'to' ? `${args[arg]} 23:59` : args[arg])}`)
    }
    const order = dateField ? ` ORDER BY ${dateField} DESC, key DESC` : ' ORDER BY key DESC'

    const page = await client.searchIssues(config, {
      jql: where.join(' AND ') + order, fields: readFields(ctx), startAt: offset, maxResults: limit,
    })
    const views = (page.issues ?? []).map((issue) => mapDecision(issue, ctx))
    if (!views.length) return offset ? `No decisions from offset ${offset} (total ${page.total ?? 0}).` : 'No decisions match.'
    const note = pageNote({ from: offset, shown: views.length, total: page.total ?? views.length })
    return [...views.map(formatDecisionLine), ...(note ? [note] : [])].join('\n')
  },
}
