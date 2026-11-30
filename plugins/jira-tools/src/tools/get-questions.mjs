import { z } from 'zod'
import { MAX_KEYS, readEntries } from '../registry/read.mjs'
import { formatQuestionFull } from '../registry/format.mjs'

/** Many questions of the register in one call (SPEC §4.7). */
export default {
  name: 'get_questions',
  config: {
    title: 'Get questions',
    description: `Many questions of the register in one call, each whole as get_question gives it (max ${MAX_KEYS}). `
      + 'A key that is unknown or not a question is listed as an error next to the questions found.',
    inputSchema: {
      keys: z.array(z.string()).min(1).max(MAX_KEYS).describe('Question keys, e.g. ["PROJ-77", "PROJ-80"]'),
    },
  },

  /**
   * @param {{keys: string[]}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run({ keys }, { config, client }) {
    const { views, errors } = await readEntries(config, client, keys, 'question')
    return [...views.map((v) => formatQuestionFull(v, { server: config.server })), ...(errors.length ? [errors.join('\n')] : [])]
      .join('\n\n')
  },
}
