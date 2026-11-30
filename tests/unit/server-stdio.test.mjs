import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { registryTools } from '../../plugins/jira-tools/src/tools/index.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SRC_ENTRY = join(root, 'plugins', 'jira-tools', 'src', 'main.mjs')
const BUNDLE = join(root, 'plugins', 'jira-tools', 'servers', 'jira-mcp.mjs')

/**
 * The environment of a spawned server: no inherited JIRA_* variable (a
 * JIRA_DEFAULT_PROJECT would bring a project into scope and a network call)
 * and a temporary HOME, so the developer's own config is never read.
 *
 * @param {Record<string, string>} jira - JIRA_* variables to set
 * @returns {{env: object, home: string}}
 */
function isolatedEnv(jira) {
  const home = mkdtempSync(join(tmpdir(), 'jira-tools-stdio-'))
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('JIRA_')))
  return { env: { ...env, HOME: home, USERPROFILE: home, ...jira }, home }
}

/**
 * Spawn the server, run the MCP initialize handshake + tools/list over stdio
 * and assert stdout carries ONLY protocol JSON (a stray console.log breaks
 * this test — by design). Returns the listed tool names.
 */
async function handshake(entry, jira = { JIRA_SERVER: 'https://jira.example.pl', JIRA_TOKEN: 'test-token' }) {
  const { env, home } = isolatedEnv(jira)
  const child = spawn(process.execPath, [entry], { env, stdio: ['pipe', 'pipe', 'pipe'] })

  const messages = []
  let buffer = ''
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString()
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      messages.push(JSON.parse(line)) // throws on non-protocol stdout noise
    }
  })

  const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`)
  const waitFor = (id, timeoutMs = 5000) => new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = () => {
      const found = messages.find((m) => m.id === id)
      if (found) return resolve(found)
      if (Date.now() - started > timeoutMs) return reject(new Error(`timeout waiting for response id=${id}`))
      setTimeout(tick, 25)
    }
    tick()
  })

  try {
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'smoke-test', version: '0.0.0' },
      },
    })
    const init = await waitFor(1)
    assert.equal(init.result.serverInfo.name, 'jira')

    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const list = await waitFor(2)
    const names = list.result.tools.map((t) => t.name)
    assert.ok(names.includes('search_issues'), `tools/list should include search_issues, got: ${names}`)
    assert.ok(names.includes('get_issue'), 'tools/list should include get_issue')
    assert.ok(names.includes('create_issue'), 'write tools are always registered (no write-mode)')
    assert.ok(names.includes('get_registry_profile'), 'the register profile tools are always visible')
    for (const tool of registryTools) {
      assert.ok(!names.includes(tool.name), `${tool.name} must stay hidden without a register profile`)
    }
    return names
  } finally {
    child.kill()
    rmSync(home, { recursive: true, force: true })
  }
}

test('stdio smoke: source entry answers initialize + tools/list with clean stdout', async () => {
  await handshake(SRC_ENTRY)
})

test('stdio smoke: without any config the server answers and hides the register tools', async () => {
  await handshake(SRC_ENTRY, {})
})

test('stdio smoke: bundled server behaves identically', { skip: !existsSync(BUNDLE) && 'run npm run build first' }, async () => {
  await handshake(BUNDLE)
})
