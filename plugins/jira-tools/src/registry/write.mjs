/**
 * @fileoverview Write engine of the register (SPEC §4.7). A register write is
 * a planned list of operations — create, transition (with fields), link,
 * field update, link delete — run in order.
 *
 * - Before any write, the operations that start from an issue's CURRENT
 *   status are checked (the transition is offered and its screen has the
 *   fields to send; the fields are editable for an update). Jira reports
 *   transitions and editable fields only for the current status, so an
 *   operation after an earlier transition of the same issue (or on the issue
 *   this plan creates) is checked again right before it runs.
 * - A real run asserts the whole budget first and consumes one unit per
 *   operation just before it.
 * - After the first write nothing throws: a failure stops the operations
 *   after it, and the answer reports what was done, what was not, and every
 *   difference found when the touched issues are read back. Nothing is rolled
 *   back.
 *
 * The issue a plan creates is named "NEW" until it exists; the text "{NEW}"
 * inside a field value is replaced with its key.
 */

import { JiraError } from '../jira-client.mjs'
import { assertWriteBudget, consumeWriteBudget } from '../write-guard.mjs'
import { readFields, registerLinks, rolesOf } from './read.mjs'
import { requireRole } from './profile.mjs'
import { TRANSITIONS_FROM } from './discovery.mjs'

/** Placeholder of the issue a plan creates. */
export const NEW = 'NEW'

/**
 * A date-time as Jira Server takes it: yyyy-MM-dd'T'HH:mm:ss.SSSZ in the
 * server's local zone, e.g. 2026-11-30T07:21:00.000+0100.
 *
 * @param {Date} date
 * @returns {string}
 */
export function jiraDateTime(date) {
  const pad = (n, w = 2) => String(Math.abs(n)).padStart(w, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
    + `${sign}${pad(Math.trunc(offset / 60))}${pad(offset % 60)}`
}

/**
 * @param {any} value
 * @param {string} key
 * @returns {any}
 */
function substitute(value, key) {
  if (typeof value === 'string') return value.replaceAll(`{${NEW}}`, key)
  if (Array.isArray(value)) return value.map((v) => substitute(v, key))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, key)]))
  return value
}

/**
 * The operations of a plan as the dry-run text.
 *
 * @param {object[]} ops
 * @returns {string}
 */
export function formatPlan(ops) {
  return ['DRY RUN — nothing written. Planned:', ...ops.map((op, i) => `${i + 1}. ${op.text}`),
    'Call again with dry_run: false to write, after the user confirmed this plan.'].join('\n')
}

/**
 * Why an operation cannot run from the issue's current state, or null.
 *
 * @param {object} op
 * @param {object} meta - getIssueEditMeta answer
 * @param {string} key
 * @returns {string|null}
 */
export function operationRefusal(op, meta, key) {
  const status = meta?.fields?.status?.name ?? 'its current status'
  if (op.kind === 'transition') {
    const transition = (meta?.transitions ?? []).find((t) => String(t.id) === String(op.id))
    if (!transition) return `${key}: transition ${op.role} is not offered from ${status}.`
    const screen = Object.keys(transition.fields ?? {})
    const missing = Object.keys(op.fields ?? {}).filter((id) => !screen.includes(id))
    if (missing.length) return `${key}: the ${op.role} screen has no field ${missing.join(', ')}.`
  }
  if (op.kind === 'update') {
    const editable = Object.keys(meta?.editmeta?.fields ?? {})
    const missing = Object.keys(op.fields ?? {}).filter((id) => !editable.includes(id))
    if (missing.length) return `${key}: field ${missing.join(', ')} cannot be edited in ${status}.`
  }
  return null
}

/**
 * Whether a read-back value matches what was sent.
 *
 * @param {any} sent
 * @param {any} got
 * @param {boolean} isDate
 * @returns {boolean}
 */
export function sameValue(sent, got, isDate = false) {
  const empty = (v) => v === null || v === undefined || v === ''
  if (empty(sent)) return empty(got)
  if (empty(got)) return false
  if (typeof sent === 'object') {
    if (['value', 'id', 'name', 'key'].some((k) => k in sent && empty(sent[k]))) return empty(got) || empty(got?.name ?? got?.value ?? got?.id)
    if ('value' in sent) return String(got?.value ?? '').toLowerCase() === String(sent.value).toLowerCase()
    if ('id' in sent) return String(got?.id ?? '') === String(sent.id)
    if ('name' in sent) return String(got?.name ?? '') === String(sent.name)
    if ('key' in sent) return String(got?.key ?? got) === String(sent.key)
    return true
  }
  if (isDate) {
    const a = Date.parse(sent)
    const b = Date.parse(got)
    return !Number.isNaN(a) && a === b
  }
  const norm = (v) => String(typeof v === 'object' ? (v.key ?? v.value ?? v.name ?? '') : v).replaceAll('\r\n', '\n').trim()
  return norm(sent) === norm(got)
}

/** Fields a create sends that are not compared on read-back. */
const NOT_COMPARED = new Set(['project', 'issuetype', 'labels'])

/**
 * Run a plan for real.
 *
 * @param {object} config
 * @param {object} client
 * @param {{profile: object, epicField: string}} ctx
 * @param {object[]} ops
 * @returns {Promise<{newKey?: string, done: object[], notDone: object[], failures: string[], differences: string[]}>}
 */
export async function runPlan(config, client, ctx, ops) {
  // Checks before any write, from each issue's current status.
  const transitioned = new Set()
  const metaCache = new Map()
  const deferred = new Set()
  for (const op of ops) {
    if (op.kind === 'transition' || op.kind === 'update') {
      if (op.issue === NEW || transitioned.has(op.issue)) {
        deferred.add(op)
      } else {
        if (!metaCache.has(op.issue)) metaCache.set(op.issue, await client.getIssueEditMeta(config, op.issue))
        const refusal = operationRefusal(op, metaCache.get(op.issue), op.issue)
        if (refusal) throw new JiraError(`Not written — ${refusal}`)
      }
      if (op.kind === 'transition') transitioned.add(op.issue)
    }
  }
  const creates = ops.filter((op) => op.kind === 'create').length
  if (creates) assertWriteBudget(config, 'create', creates)
  assertWriteBudget(config, 'write', ops.length)

  let newKey
  const keyOf = (ref) => (ref === NEW ? newKey : ref)
  const done = []
  const failures = []
  let stoppedAt = ops.length
  for (const [index, op] of ops.entries()) {
    const issue = keyOf(op.issue)
    try {
      if (deferred.has(op)) {
        const refusal = operationRefusal(op, await client.getIssueEditMeta(config, issue), issue)
        if (refusal) throw new JiraError(refusal)
      }
      consumeWriteBudget(config, op.kind === 'create' ? 'create' : 'write')
      if (op.kind === 'create') {
        const created = await client.createIssue(config, op.fields)
        newKey = created.key
      } else if (op.kind === 'transition') {
        const fields = substitute(op.fields ?? {}, newKey)
        await client.doTransition(config, issue, op.id, Object.keys(fields).length ? { fields } : {})
      } else if (op.kind === 'link') {
        await client.linkIssues(config, { type: op.typeName, from: keyOf(op.from), to: keyOf(op.to) })
      } else if (op.kind === 'update') {
        await client.updateIssue(config, issue, substitute(op.fields, newKey))
      } else if (op.kind === 'deleteLink') {
        await client.deleteIssueLink(config, op.linkId)
      }
      done.push(op)
    } catch (err) {
      failures.push(`step ${index + 1} (${substitute(op.text, newKey ?? NEW)}): ${err?.message ?? err}`)
      stoppedAt = index + 1
      break
    }
  }
  const notDone = ops.slice(stoppedAt)

  return { newKey, done, notDone, failures, differences: await verify(config, client, ctx, done, keyOf) }
}

/**
 * Read every touched issue back and compare fields, links and statuses.
 *
 * @param {object} config
 * @param {object} client
 * @param {{profile: object, epicField: string}} ctx
 * @param {object[]} done
 * @param {(ref: string) => string} keyOf
 * @returns {Promise<string[]>}
 */
async function verify(config, client, ctx, done, keyOf) {
  const expected = new Map()
  const expect = (key) => {
    if (!expected.has(key)) expected.set(key, { fields: {}, links: [], noLinks: [], status: undefined })
    return expected.get(key)
  }
  for (const op of done) {
    if (op.kind === 'create') {
      const e = expect(keyOf(NEW))
      for (const [id, value] of Object.entries(op.fields)) if (!NOT_COMPARED.has(id)) e.fields[id] = value
      if (op.status) e.status = op.status
    } else if (op.kind === 'transition') {
      const e = expect(keyOf(op.issue))
      e.status = op.to
      for (const [id, value] of Object.entries(op.fields ?? {})) e.fields[id] = substitute(value, keyOf(NEW))
    } else if (op.kind === 'update') {
      Object.assign(expect(keyOf(op.issue)).fields, substitute(op.fields, keyOf(NEW)))
    } else if (op.kind === 'link') {
      expect(keyOf(op.from)).links.push({ role: op.role, to: keyOf(op.to) })
    } else if (op.kind === 'deleteLink') {
      expect(keyOf(op.issue)).noLinks.push(String(op.linkId))
    }
  }

  const dateField = ctx.profile.fields?.decision_date
  const differences = []
  for (const [key, e] of expected) {
    let issue
    try {
      issue = await client.getIssue(config, key, { fields: readFields(ctx) })
    } catch (err) {
      differences.push(`${key}: could not be read back (${err?.message ?? err})`)
      continue
    }
    for (const [id, sent] of Object.entries(e.fields)) {
      if (!sameValue(sent, issue.fields?.[id], id === dateField)) differences.push(`${key}: field ${id} does not hold what was sent`)
    }
    const links = registerLinks(issue, ctx.profile)
    for (const l of e.links) {
      if (!links.some((x) => x.role === l.role && x.direction === 'to' && x.other.key === l.to)) {
        differences.push(`${key}: link ${l.role} → ${l.to} not found`)
      }
    }
    for (const id of e.noLinks) {
      if ((issue.fields?.issuelinks ?? []).some((x) => String(x.id) === id)) differences.push(`${key}: link ${id} still there`)
    }
    if (e.status && rolesOf(issue, ctx.profile).status !== e.status) {
      differences.push(`${key}: status is ${issue.fields?.status?.name ?? '?'}, expected ${e.status.replaceAll('_', ' ')}`)
    }
  }
  return differences
}

/**
 * The answer of a real run as text.
 *
 * @param {{newKey?: string, done: object[], notDone: object[], failures: string[], differences: string[]}} result
 * @param {{server: string, title: string}} opts
 * @returns {string}
 */
export function formatResult(result, { server, title }) {
  const sub = (text) => substitute(text, result.newKey ?? NEW)
  const lines = [result.failures.length ? `${title} — stopped after a failure.` : `${title} — done.`]
  if (result.newKey) lines.push(`${result.newKey} — ${server}/browse/${result.newKey}`)
  for (const op of result.done) lines.push(`ok: ${sub(op.text)}`)
  for (const failure of result.failures) lines.push(`FAILED: ${failure}`)
  for (const op of result.notDone) lines.push(`not done: ${sub(op.text)}`)
  lines.push(result.differences.length
    ? `Read-back differences (${result.differences.length}):\n${result.differences.map((d) => `- ${d}`).join('\n')}`
    : 'Read back: everything as written.')
  if (result.failures.length) lines.push('Nothing was rolled back. Finish or correct the rest with the register tools.')
  return lines.join('\n')
}

/**
 * A transition operation, with its id taken from the profile for the status
 * the issue will be in.
 *
 * @param {object} profile
 * @param {string} issue - key or NEW
 * @param {string} role - transition role
 * @param {string} from - status role the issue is in when it runs
 * @param {Record<string, string>} [fieldsByRole] - field role → value sent on the transition screen
 * @returns {object}
 */
export function transitionOp(profile, issue, role, from, fieldsByRole = {}) {
  const to = TRANSITIONS_FROM[from]?.[role]
  if (!to) throw new JiraError(`Transition ${role} does not start from ${from}.`)
  const fields = Object.fromEntries(Object.entries(fieldsByRole)
    .map(([fieldRole, value]) => [requireRole(profile, `fields.${fieldRole}`), value]))
  const extra = Object.keys(fieldsByRole).length ? ` with ${Object.keys(fieldsByRole).join(', ').replaceAll('_', ' ')}` : ''
  return {
    kind: 'transition', issue, role, from, to, id: requireRole(profile, `transitions.${role}`, from), fields,
    text: `${issue === NEW ? `{${NEW}}` : issue}: ${role.replaceAll('_', ' ')} → ${to.replaceAll('_', ' ')}${extra}`,
  }
}

/**
 * A link operation; `from` is the source of the link.
 *
 * @param {object} profile
 * @param {string} role - link role
 * @param {string} from - key or NEW
 * @param {string} to - key or NEW
 * @returns {object}
 */
export function linkOp(profile, role, from, to) {
  const type = requireRole(profile, `linkTypes.${role}`)
  const name = (ref) => (ref === NEW ? `{${NEW}}` : ref)
  return {
    kind: 'link', role, typeName: type.name, typeId: type.id, from, to,
    text: `link ${name(from)} ${type.outward ?? role.replaceAll('_', ' ')} ${name(to)}`,
  }
}
