/**
 * @fileoverview Tool registry. One file = one MCP tool (SPEC §3).
 *
 * Read and write tools are ALWAYS registered — there is no write-mode gate.
 * Write safety lives inside the tools (session budget, duplicate guard) and
 * in the skills' mandatory dry-run (see write-guard.mjs, SPEC §4.2).
 */

import addAttachment from './add-attachment.mjs'
import addComment from './add-comment.mjs'
import assignToEpic from './assign-to-epic.mjs'
import createIssue from './create-issue.mjs'
import createIssues from './create-issues.mjs'
import createSprint from './create-sprint.mjs'
import linkIssues from './link-issues.mjs'
import searchIssues from './search-issues.mjs'
import transitionIssue from './transition-issue.mjs'
import updateIssue from './update-issue.mjs'
import getIssue from './get-issue.mjs'
import listBoards from './list-boards.mjs'
import getActiveSprint from './get-active-sprint.mjs'
import getSprintIssues from './get-sprint-issues.mjs'
import getEpicStatus from './get-epic-status.mjs'
import getIssueChangelog from './get-issue-changelog.mjs'
import getCurrentUser from './get-current-user.mjs'
import getProjectConfig from './get-project-config.mjs'
import getProjectRules from './get-project-rules.mjs'
import setProjectRules from './set-project-rules.mjs'
import getVersion from './get-version.mjs'
import downloadUpdate from './download-update.mjs'
import listTestCycles from './list-test-cycles.mjs'
import searchTestExecutions from './search-test-executions.mjs'
import getTestCase from './get-test-case.mjs'
import createTestCases from './create-test-cases.mjs'
import addTestSteps from './add-test-steps.mjs'
import createTestCycle from './create-test-cycle.mjs'
import addTestsToCycle from './add-tests-to-cycle.mjs'
import setExecutionStatus from './set-execution-status.mjs'
import getRegistryProfile from './get-registry-profile.mjs'
import setRegistryProfile from './set-registry-profile.mjs'
import checkRegistryProfile from './check-registry-profile.mjs'
import listDecisions from './list-decisions.mjs'
import getDecision from './get-decision.mjs'
import getDecisions from './get-decisions.mjs'
import openQuestions from './open-questions.mjs'
import getQuestion from './get-question.mjs'
import getQuestions from './get-questions.mjs'
import howItIsNow from './how-it-is-now.mjs'
import addDecision from './add-decision.mjs'
import addQuestion from './add-question.mjs'
import closeQuestion from './close-question.mjs'
import markPartlyOverturned from './mark-partly-overturned.mjs'
import setStillStands from './set-still-stands.mjs'
import undoSupersession from './undo-supersession.mjs'
import setDecisionLevel from './set-decision-level.mjs'
import setDecisionKind from './set-decision-kind.mjs'
import setDecisionAreas from './set-decision-areas.mjs'
import editQuestion from './edit-question.mjs'

/** Read-only tools. */
export const readTools = [
  searchIssues,
  getIssue,
  listBoards,
  getActiveSprint,
  getSprintIssues,
  getEpicStatus,
  getIssueChangelog,
  getCurrentUser,
  getProjectConfig,
  getProjectRules,
  getVersion,
  downloadUpdate,
  listTestCycles,
  searchTestExecutions,
  getTestCase,
  getRegistryProfile,
  checkRegistryProfile,
]

/** Write tools — guarded in code by the session budget and the duplicate guard. */
export const writeTools = [
  createIssue,
  createIssues,
  updateIssue,
  addComment,
  addAttachment,
  transitionIssue,
  assignToEpic,
  linkIssues,
  createSprint,
  setProjectRules,
  createTestCases,
  addTestSteps,
  createTestCycle,
  addTestsToCycle,
  setExecutionStatus,
  setRegistryProfile,
]

/**
 * Tools of the decision and question register (SPEC §4.7). They work only in a
 * project with a register profile; the profile tools themselves stay in the
 * read and write lists so a project can be set up first.
 */
export const registryTools = [
  listDecisions,
  getDecision,
  getDecisions,
  openQuestions,
  getQuestion,
  getQuestions,
  howItIsNow,
  addDecision,
  addQuestion,
  closeQuestion,
  markPartlyOverturned,
  setStillStands,
  undoSupersession,
  setDecisionLevel,
  setDecisionKind,
  setDecisionAreas,
  editQuestion,
]
