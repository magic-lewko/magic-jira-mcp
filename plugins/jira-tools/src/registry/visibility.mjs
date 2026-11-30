/**
 * @fileoverview Dynamic visibility of the register tools (SPEC §4.7). They are
 * registered disabled and enabled — the SDK then sends
 * `notifications/tools/list_changed` — when a project in scope has a register
 * profile. Scope: the default project plus every project of the local config.
 *
 * Triggers: once after connect, after a saved register profile, and when the
 * config changes between tool calls (so /jira-setup needs no restart). A
 * failed check never fails the server: the tools stay disabled and the reason
 * goes to stderr behind JIRA_DEBUG. Every register tool still refuses in a
 * project without a profile, for clients that ignore the notification.
 *
 * HARD RULE: nothing here writes to stdout.
 */

import { debug } from '../jira-client.mjs'
import { loadRegistryProfile } from './profile.mjs'

/**
 * Whether a registerTool return value is an SDK tool handle.
 *
 * @param {unknown} handle
 * @returns {boolean}
 */
export function isToolHandle(handle) {
  return typeof handle?.disable === 'function' && typeof handle?.enable === 'function'
}

/**
 * The projects whose profile decides the visibility.
 *
 * @param {object} config
 * @returns {string[]}
 */
export function projectsInScope(config) {
  const keys = [config?.defaultProject, ...Object.keys(config?.projects ?? {})]
    .filter(Boolean)
    .map((k) => String(k).trim().toUpperCase())
  return [...new Set(keys)]
}

/**
 * What a refresh depends on: the server and the projects in scope.
 *
 * @param {object|null} config
 * @returns {string}
 */
export function configFingerprint(config) {
  if (!config) return ''
  return JSON.stringify([config.server ?? '', config.defaultProject ?? '', Object.keys(config.projects ?? {}).sort()])
}

/**
 * The visibility controller of a set of register tool handles.
 *
 * @param {{handles: object[], getConfig: () => object|null, client: object}} deps
 * @returns {{refresh: (config?: object|null) => Promise<boolean>, refreshIfConfigChanged: (config: object|null) => void, active: boolean}}
 */
export function createRegistryVisibility({ handles, getConfig, client }) {
  const tools = handles.filter(isToolHandle)
  let lastFingerprint = null
  let enabled = null

  /** Change only the tools whose state differs: every change sends its own notification. */
  const setEnabled = (on) => {
    enabled = on
    for (const tool of tools) {
      if (tool.enabled === on) continue
      if (on) tool.enable()
      else tool.disable()
    }
  }

  /**
   * Check the projects in scope and enable or disable the register tools.
   *
   * @param {object|null} [config]
   * @returns {Promise<boolean>} whether the tools are enabled now
   */
  async function refresh(config = getConfig()) {
    if (!tools.length) return false
    lastFingerprint = configFingerprint(config)
    if (!config) {
      setEnabled(false)
      return false
    }
    for (const project of projectsInScope(config)) {
      try {
        const { profile } = await loadRegistryProfile(config, client, project)
        if (profile) {
          setEnabled(true)
          return true
        }
      } catch (err) {
        debug(`register profile of ${project} unavailable:`, err?.message ?? err)
      }
    }
    setEnabled(false)
    return false
  }

  /**
   * Start a refresh in the background when the config changed since the last one.
   *
   * @param {object|null} config
   */
  function refreshIfConfigChanged(config) {
    if (!tools.length || !config || configFingerprint(config) === lastFingerprint) return
    lastFingerprint = configFingerprint(config)
    refresh(config).catch((err) => debug('register visibility refresh failed:', err?.message ?? err))
  }

  if (tools.length) setEnabled(false)
  return {
    refresh,
    refreshIfConfigChanged,
    get active() { return tools.length > 0 },
    get enabled() { return enabled === true },
  }
}
