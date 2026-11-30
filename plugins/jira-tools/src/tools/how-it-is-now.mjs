import { z } from 'zod'
import { requireRole } from '../registry/profile.mjs'
import {
  LIST_CAP, areaCondition, jqlField, mapDecision, mapQuestion, queueOrder, readFields, registerContext, searchAll,
} from '../registry/read.mjs'
import { resolveArea } from '../registry/areas.mjs'
import { formatQuestionLine } from '../registry/format.mjs'

/** The current state of one area of the register (SPEC §4.7). */
export default {
  name: 'how_it_is_now',
  config: {
    title: 'How it is now in an area',
    description: 'The current state of one area (an epic): the decisions in force, each as its current line — '
      + 'a partially superseded decision shows what still stands of it. Call it when you enter an area, '
      + 'instead of assembling the state from layers of decisions: a decision in force is an answer, not a '
      + 'topic. include adds "questions" (the area\'s open questions) and "stories" (its open stories and '
      + 'tasks). Deterministic: no model involved.',
    inputSchema: {
      project: z.string().describe('Project key, e.g. "PROJ"'),
      area: z.string().describe('Area: epic key or exact epic name'),
      include: z.array(z.enum(['questions', 'stories'])).optional().describe('Extra sections'),
    },
  },

  /**
   * @param {{project: string, area: string, include?: string[]}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run({ project, area, include = [] }, { config, client }) {
    const key = project.trim().toUpperCase()
    const ctx = await registerContext(config, client, key)
    const { profile } = ctx
    const epic = await resolveArea(config, client, key, area)

    const inForce = [requireRole(profile, 'statuses.in_force'), profile.statuses?.partially_superseded].filter(Boolean)
    const dateField = profile.fields?.decision_date ? jqlField(profile.fields.decision_date) : null
    const jql = `project = ${key} AND issuetype = ${requireRole(profile, 'issueTypes.decision')} `
      + `AND status in (${inForce.join(', ')}) AND ${areaCondition(ctx, epic.key)}`
      + (dateField ? ` ORDER BY ${dateField} ASC, key ASC` : ' ORDER BY key ASC')
    const { issues, total } = await searchAll(config, client, jql, readFields(ctx))
    const decisions = issues.map((issue) => mapDecision(issue, ctx))

    const lines = [`How it is now in ${epic.name} (${epic.key}):`]
    if (!decisions.length) lines.push('No decision in force in this area.')
    for (const d of decisions) {
      const tags = [d.level ?? '?', ...(d.decisionKind ? [d.decisionKind] : [])]
      if (d.status === 'partially_superseded') {
        lines.push(`- ${d.key} (${tags.join(', ')}, partially superseded): ${d.stillStands ?? `(still-stands text missing) ${d.summary}`}`)
      } else {
        lines.push(`- ${d.key} (${tags.join(', ')}): ${d.summary}`)
      }
    }
    if (total > LIST_CAP) lines.push(`(showing ${LIST_CAP} of ${total} decisions — the area is very large)`)

    if (include.includes('questions')) {
      const qJql = `project = ${key} AND issuetype = ${requireRole(profile, 'issueTypes.question')} `
        + `AND status = ${requireRole(profile, 'statuses.open')} AND ${areaCondition(ctx, epic.key)} ORDER BY created ASC`
      const { issues: qIssues } = await searchAll(config, client, qJql, readFields(ctx))
      const questions = queueOrder(qIssues.map((issue) => mapQuestion(issue, ctx)), profile.sectionOptions)
      lines.push('', `Open questions (${questions.length}):`, ...(questions.length ? questions.map((q) => `- ${formatQuestionLine(q)}`) : ['- none']))
    }

    if (include.includes('stories')) {
      const registerTypes = new Set(Object.values(profile.issueTypes ?? {}).map(String))
      const { issues: children } = await client.getEpicIssues(config, epic.key)
      const open = children.filter((issue) => !registerTypes.has(String(issue.fields?.issuetype?.id))
        && issue.fields?.status?.statusCategory?.key !== 'done')
      lines.push('', `Open stories and tasks (${open.length}):`,
        ...(open.length ? open.map((i) => `- ${i.key} [${i.fields?.status?.name ?? '?'}] ${i.fields?.issuetype?.name ?? '?'} — ${i.fields?.summary ?? ''}`) : ['- none']))
    }
    return lines.join('\n')
  },
}
