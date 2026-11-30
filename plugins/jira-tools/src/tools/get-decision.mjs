import { z } from 'zod'
import { JiraError } from '../jira-client.mjs'
import { readEntries } from '../registry/read.mjs'
import { formatDecisionFull } from '../registry/format.mjs'

/** One decision of the register, whole (SPEC §4.7). */
export default {
  name: 'get_decision',
  config: {
    title: 'Get decision',
    description: 'One decision of the register, whole: thesis, status, level, kind, decision date, '
      + 'rationale, what it does not include, its areas (main first), the stories it concerns, what '
      + 'superseded it or what it supersedes, and the questions it resolved. A decision in force is an '
      + 'answer, not a topic: work within it. A partially superseded one is read through its STILL '
      + 'STANDS line.',
    inputSchema: {
      key: z.string().describe('Decision key, e.g. "PROJ-120"'),
    },
  },

  /**
   * @param {{key: string}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run({ key }, { config, client }) {
    const { views, errors } = await readEntries(config, client, [key], 'decision')
    if (!views.length) throw new JiraError(errors[0].replace(/^! [^:]+: /, ''))
    return formatDecisionFull(views[0], { server: config.server })
  },
}
