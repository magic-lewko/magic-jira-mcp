import { z } from 'zod'
import { JiraError } from '../jira-client.mjs'
import { readEntries } from '../registry/read.mjs'
import { formatQuestionFull } from '../registry/format.mjs'

/** One question of the register, open or closed (SPEC §4.7). */
export default {
  name: 'get_question',
  config: {
    title: 'Get question',
    description: 'One question of the register, open or closed: its words, context, what closes it, its '
      + 'section, who it is handed to, the recommendation with the level it would have, and for a closed '
      + 'one the decision (or the newer question) that closed it and the answer. A closed question is '
      + 'settled: read the decision that closed it with get_decision and work within it.',
    inputSchema: {
      key: z.string().describe('Question key, e.g. "PROJ-77"'),
    },
  },

  /**
   * @param {{key: string}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run({ key }, { config, client }) {
    const { views, errors } = await readEntries(config, client, [key], 'question')
    if (!views.length) throw new JiraError(errors[0].replace(/^! [^:]+: /, ''))
    return formatQuestionFull(views[0], { server: config.server })
  },
}
