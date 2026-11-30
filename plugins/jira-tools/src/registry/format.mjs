/**
 * @fileoverview Text of the register views: one line per entry for indexes,
 * the whole entry for single reads (SPEC §4.7).
 */

/** Readable status of a role. */
const STATUS_TEXT = {
  proposed: 'proposed',
  in_force: 'in force',
  superseded: 'superseded',
  partially_superseded: 'partially superseded',
  open: 'open',
  resolved: 'resolved',
}

/**
 * @param {object} view
 * @returns {string}
 */
function statusText(view) {
  return STATUS_TEXT[view.status] ?? view.statusName ?? '?'
}

/**
 * @param {string|undefined} iso
 * @returns {string}
 */
function day(iso) {
  return iso ? String(iso).slice(0, 10) : '?'
}

/**
 * @param {{key: string, summary?: string}[]} list
 * @returns {string}
 */
function keys(list) {
  return list.map((i) => (i.summary ? `${i.key} (${i.summary})` : i.key)).join(', ')
}

/**
 * One index line of a decision.
 *
 * @param {object} d - decision view
 * @returns {string}
 */
export function formatDecisionLine(d) {
  const parts = [`${d.key} [${statusText(d)}]`, d.level ?? '?']
  if (d.decisionKind) parts.push(d.decisionKind)
  parts.push(day(d.date))
  return `${parts.join(' · ')} — ${d.summary}`
}

/**
 * The whole decision.
 *
 * @param {object} d - decision view
 * @param {{server?: string}} [opts]
 * @returns {string}
 */
export function formatDecisionFull(d, { server } = {}) {
  const lines = [
    `${d.key} — ${d.summary}`,
    `Decision · ${statusText(d)} · level ${d.level ?? '?'}${d.decisionKind ? ` · kind ${d.decisionKind}` : ''} · decided ${day(d.date)}`,
  ]
  if (d.areas.length) lines.push(`Areas: ${keys(d.areas)} (main first)`)
  if (d.concerns.length) lines.push(`Concerns: ${keys(d.concerns)}`)
  if (d.status === 'partially_superseded' && d.stillStands) lines.push(`STILL STANDS: ${d.stillStands}`)
  if (d.successors.length) lines.push(`Superseded by: ${keys(d.successors)}`)
  if (d.predecessors.length) lines.push(`Supersedes: ${keys(d.predecessors)}`)
  if (d.resolves.length) lines.push(`Resolved questions: ${keys(d.resolves)}`)
  lines.push(`RATIONALE:\n${d.rationale ?? '(none)'}`)
  if (d.notIncluded) lines.push(`NOT INCLUDED:\n${d.notIncluded}`)
  if (d.stillStands && d.status !== 'partially_superseded') lines.push(`Still stands (old text): ${d.stillStands}`)
  if (server) lines.push(`${server}/browse/${d.key}`)
  return lines.join('\n')
}

/**
 * One index line of a question.
 *
 * @param {object} q - question view
 * @returns {string}
 */
export function formatQuestionLine(q) {
  const parts = [`${q.key} [${q.section ?? 'no section'}]`]
  if (q.waitingDays !== undefined) parts.push(`waiting ${q.waitingDays}d`)
  parts.push(q.assigneeName ?? q.assignee ?? 'Unassigned')
  return `${parts.join(' · ')} — ${q.summary}`
}

/**
 * The whole question.
 *
 * @param {object} q - question view
 * @param {{server?: string}} [opts]
 * @returns {string}
 */
export function formatQuestionFull(q, { server } = {}) {
  const lines = [
    `${q.key} — ${q.summary}`,
    `Question · ${statusText(q)} · section ${q.section ?? '(none)'} · handed to ${q.assigneeName ?? q.assignee ?? 'nobody'}`
      + `${q.waitingDays !== undefined && q.status === 'open' ? ` · waiting ${q.waitingDays}d` : ''}`,
  ]
  if (q.areas.length) lines.push(`Areas: ${keys(q.areas)} (main first)`)
  if (q.concerns.length) lines.push(`Concerns: ${keys(q.concerns)}`)
  lines.push(`CLOSES WHEN:\n${q.closesWhen ?? '(none)'}`)
  if (q.recommendation) {
    lines.push(`RECOMMENDATION${q.recommendedLevel ? ` (would be ${q.recommendedLevel})` : ''}:\n${q.recommendation}`)
  }
  if (q.context) lines.push(`CONTEXT:\n${q.context}`)
  if (q.repeats.length) lines.push(`Repeats: ${keys(q.repeats)}`)
  if (q.status === 'resolved') {
    const by = q.closedBy ? `${q.closedByKind} ${q.closedBy.key}${q.closedBy.summary ? ` (${q.closedBy.summary})` : ''}` : '(unknown)'
    lines.push(`Closed by: ${by}`)
    if (q.answer) lines.push(`ANSWER:\n${q.answer}`)
  }
  if (server) lines.push(`${server}/browse/${q.key}`)
  return lines.join('\n')
}

/**
 * The truncation note of a register index (SPEC §4.3), or null when all is shown.
 *
 * @param {{from: number, shown: number, total: number, capped?: boolean}} page
 * @returns {string|null}
 */
export function pageNote({ from, shown, total, capped = false }) {
  const last = from + shown
  if (last >= total && !capped) return null
  const range = shown ? `${from + 1}–${last}` : 'none'
  return `(showing ${range} of ${total}${capped ? ', capped' : ''} — raise limit or use offset)`
}
