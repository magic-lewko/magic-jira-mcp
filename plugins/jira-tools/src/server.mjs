/**
 * @fileoverview MCP server assembly: loads config, wires tools to the client,
 * enforces the read-only-by-default write gate.
 *
 * Config is re-read on EVERY tool call (the file is tiny) so /jira-setup can
 * write it and the very next call works without restarting the server.
 * The write-tool gate, however, is evaluated at startup — enabling
 * JIRA_ALLOW_WRITE requires /reload-plugins.
 *
 * HARD RULE: nothing here may write to stdout — stdout is the MCP transport.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { loadConfig } from './config.mjs'
import * as jiraClient from './jira-client.mjs'
import { JiraError } from './jira-client.mjs'
import { readTools, writeTools, registryTools } from './tools/index.mjs'
import { VERSION } from './version.mjs'
import { createRegistryVisibility } from './registry/visibility.mjs'

/** Shown by every tool until the user completes the setup. */
const NOT_CONFIGURED_MESSAGE =
  'Jira is not configured yet. In Claude Code run /jira-tools:jira-setup. In Claude Desktop '
  + 'fill the Jira URL and token in the extension or plugin settings. Alternatively create '
  + '~/.config/jira-tools/config.json with "server" and "token" fields (see the README).'

/**
 * Wrap a tool's run() into an MCP handler: config guard, error mapping,
 * text content envelope.
 *
 * @param {{run: (args: object, ctx: object) => Promise<string>}} tool
 * @param {{getConfig: () => object|null, client: object}} deps
 * @returns {(args: object) => Promise<object>}
 */
function toHandler(tool, { getConfig, client, visibility }) {
  return async (args) => {
    const config = getConfig()
    visibility?.refreshIfConfigChanged(config)
    if (!config && !tool.alwaysAvailable) {
      return { content: [{ type: 'text', text: NOT_CONFIGURED_MESSAGE }] }
    }
    try {
      const refreshRegistry = visibility ? () => visibility.refresh() : undefined
      const text = await tool.run(args ?? {}, { config, client, refreshRegistry })
      return { content: [{ type: 'text', text }] }
    } catch (err) {
      const text = err instanceof JiraError
        ? err.message
        : `Unexpected error: ${err?.message ?? err}`
      return { isError: true, content: [{ type: 'text', text }] }
    }
  }
}

/**
 * Register ALL tools (read + write). There is no write-mode: writes are
 * available by default. The remaining safety lives inside the write tools
 * (session budget against loops, duplicate guard) and in /create-task's
 * mandatory dry-run, plus Claude Code's own per-call permission prompts.
 *
 * @param {{registerTool: Function}} server - McpServer or a test stub
 * @param {{getConfig?: () => object|null, client?: object}} [deps]
 * @param {{read?: object[], write?: object[], registry?: object[]}} [tools] - injectable for tests
 * @returns {{registerTool: Function}} the same server
 */
export function registerTools(server, deps = {}, tools = {}) {
  registerAll(server, deps, tools)
  return server
}

/**
 * Register every tool and set up the visibility of the register tools: they
 * start disabled and are enabled when a project in scope has a register
 * profile (SPEC §4.7). A test stub that returns no SDK handle gets no
 * visibility handling at all.
 *
 * @param {{registerTool: Function}} server
 * @param {{getConfig?: () => object|null, client?: object}} deps
 * @param {{read?: object[], write?: object[], registry?: object[]}} tools
 * @returns {{refresh: Function, refreshIfConfigChanged: Function, active: boolean}}
 */
function registerAll(
  server,
  { getConfig = () => loadConfig(), client = jiraClient } = {},
  { read = readTools, write = writeTools, registry = registryTools } = {},
) {
  const deps = { getConfig, client, visibility: null }
  for (const tool of [...read, ...write]) {
    server.registerTool(tool.name, tool.config, toHandler(tool, deps))
  }
  const handles = registry.map((tool) => server.registerTool(tool.name, tool.config, toHandler(tool, deps)))
  const visibility = createRegistryVisibility({ handles, getConfig, client })
  if (visibility.active) deps.visibility = visibility
  return visibility
}

/**
 * Build the ready-to-connect MCP server (name "jira") and the refresh of the
 * register tools' visibility, which the entry point runs after connect.
 *
 * @param {{getConfig?: () => object|null, client?: object}} [deps]
 * @returns {{server: McpServer, refreshRegistry: () => Promise<boolean>}}
 */
export function createServer(deps = {}) {
  const server = new McpServer({ name: 'jira', version: VERSION })
  const visibility = registerAll(server, deps, {})
  return { server, refreshRegistry: () => visibility.refresh() }
}
