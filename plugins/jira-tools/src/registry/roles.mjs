/**
 * @fileoverview Fixed role names of the decision and question register
 * (SPEC §4.7, §5.3). A role is what the server needs ("the field that holds
 * the rationale"); the register profile maps each role to the id the Jira
 * instance uses. Code knows only these English names: an instance whose
 * objects carry other names maps them through the profile's `names`, picked
 * by the user in /registry-config, never through names written here.
 */

/** Issue types of the register. */
export const ISSUE_TYPE_ROLES = ['decision', 'question']

/** Custom fields of the register. */
export const FIELD_ROLES = [
  'level',
  'rationale',
  'not_included',
  'still_stands',
  'decision_date',
  'kind',
  'answer',
  'closes_when',
  'section',
  'recommendation',
  'recommended_level',
]

/** Statuses of the two register workflows. */
export const STATUS_ROLES = ['proposed', 'in_force', 'superseded', 'partially_superseded', 'open', 'resolved']

/** Workflow transitions the register tools run. */
export const TRANSITION_ROLES = [
  'accept',
  'supersede',
  'supersede_partially',
  'revert_accept',
  'revert_supersede',
  'resolve',
  'reopen',
]

/** Issue link types of the register. */
export const LINK_ROLES = ['supersedes', 'resolves', 'concerns', 'concerns_area']

/** Fields each issue type's create screen must offer (the fields the create operations set). */
export const CREATE_FIELDS = {
  decision: ['level', 'kind', 'rationale', 'not_included', 'decision_date'],
  question: ['closes_when', 'section', 'recommendation', 'recommended_level'],
}

/** Fields written on a transition screen, never on the create screen. */
export const TRANSITION_FIELDS = ['still_stands', 'answer']

/** Select fields and the profile key that keeps their options, in order. */
export const OPTION_FIELDS = {
  section: 'sectionOptions',
  level: 'levelOptions',
  kind: 'kindOptions',
  recommended_level: 'recommendedLevelOptions',
}

/** English names discovery tries for each role, matched ignoring case. */
export const ENGLISH_NAMES = {
  issueTypes: {
    decision: ['Decision'],
    question: ['Question'],
  },
  fields: {
    level: ['Level'],
    rationale: ['Rationale'],
    not_included: ['Not included'],
    still_stands: ['Still stands'],
    decision_date: ['Decision date'],
    kind: ['Kind'],
    answer: ['Answer'],
    closes_when: ['Closes when'],
    section: ['Section'],
    recommendation: ['Recommendation'],
    recommended_level: ['Recommended level'],
  },
  statuses: {
    proposed: ['Proposed'],
    in_force: ['In force'],
    superseded: ['Superseded'],
    partially_superseded: ['Partially superseded'],
    open: ['Open'],
    resolved: ['Resolved'],
  },
  transitions: {
    accept: ['Accept'],
    supersede: ['Supersede'],
    supersede_partially: ['Supersede partially'],
    revert_accept: ['Revert to proposed'],
    revert_supersede: ['Revert supersession'],
    resolve: ['Resolve'],
    reopen: ['Reopen'],
  },
  linkTypes: {
    supersedes: ['Supersedes'],
    resolves: ['Resolves'],
    concerns: ['Concerns'],
    concerns_area: ['Concerns area'],
  },
}

/**
 * Jira's system statuses keep the same ids on every instance: Open = 1,
 * Resolved = 5. Discovery falls back to them when no name matches.
 */
export const SYSTEM_STATUS_IDS = { open: '1', resolved: '5' }

/** Statuses whose issues the workflow keeps editable (the others have jira.issue.editable=false). */
export const EDITABLE_STATUS_ROLES = ['proposed', 'in_force', 'open', 'resolved']

/** The register types each status belongs to. */
export const STATUS_TYPE = {
  proposed: 'decision',
  in_force: 'decision',
  superseded: 'decision',
  partially_superseded: 'decision',
  open: 'question',
  resolved: 'question',
}
