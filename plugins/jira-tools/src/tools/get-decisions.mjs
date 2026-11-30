import { z } from 'zod'
import { MAX_KEYS, readEntries } from '../registry/read.mjs'
import { formatDecisionFull } from '../registry/format.mjs'

/** Many decisions of the register in one call (SPEC §4.7). */
export default {
  name: 'get_decisions',
  config: {
    title: 'Get decisions',
    description: `Many decisions of the register in one call, each whole as get_decision gives it (max ${MAX_KEYS}). `
      + 'A key that is unknown or not a decision is listed as an error next to the decisions found.',
    inputSchema: {
      keys: z.array(z.string()).min(1).max(MAX_KEYS).describe('Decision keys, e.g. ["PROJ-120", "PROJ-311"]'),
    },
  },

  /**
   * @param {{keys: string[]}} args
   * @param {{config: object, client: object}} ctx
   * @returns {Promise<string>}
   */
  async run({ keys }, { config, client }) {
    const { views, errors } = await readEntries(config, client, keys, 'decision')
    return [...views.map((v) => formatDecisionFull(v, { server: config.server })), ...(errors.length ? [errors.join('\n')] : [])]
      .join('\n\n')
  },
}
