import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createAcpUsageTracker,
  drainUsageEvents,
  USAGE_ENV,
  usageSpoolDir,
  writeUsageEvent,
} from '../plugin/usage-spool.js'
import { normalizedTokenUsage } from '../plugin/usage-hooks.js'

const dir = mkdtempSync(join(tmpdir(), 'provider-hub-acp-usage-'))
try {
  const events = []
  const tracker = createAcpUsageTracker({
    providerId: 'google-ai-plan',
    ref: 'GOOGLE_AI_PLAN_SYSTEM',
    write: event => {
      events.push(event)
      writeUsageEvent(event, dir)
    },
  })

  tracker.request({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  tracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
  tracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'attempt')

  tracker.response({
    jsonrpc: '2.0',
    id: 2,
    result: {
      stopReason: 'end_turn',
      usage: {
        inputTokens: 11732,
        outputTokens: 25,
        cachedReadTokens: 10,
        cachedWriteTokens: 2,
        thoughtTokens: 23,
        totalTokens: 11757,
      },
    },
  })
  tracker.response({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: { inputTokens: 1 } } })
  assert.equal(events.length, 2)
  assert.deepEqual(events[1].usage, {
    inputTokens: 11732,
    outputTokens: 25,
    cacheReadTokens: 10,
    cacheWriteTokens: 2,
    reasoningTokens: 23,
  })
  assert.equal(events[1].completed, true)
  assert.equal(events[1].failure, undefined)

  tracker.request({ jsonrpc: '2.0', id: 3, method: 'session/prompt' })
  tracker.response({ jsonrpc: '2.0', id: 3, error: { code: -32000, message: 'HTTP 429 quota exhausted' } })
  assert.equal(events[3].failure.code, 'QUOTA')
  assert.equal(events[3].completed, false)

  tracker.request({ jsonrpc: '2.0', id: 4, method: 'session/prompt' })
  tracker.childExited('child crashed')
  assert.equal(events[5].failure.code, 'PROVIDER_ERROR')
  assert.equal(events[5].completed, false)

  assert.equal(drainUsageEvents(dir).length, 6)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(USAGE_ENV.provider, 'DSH_PROVIDER_HUB_USAGE_PROVIDER')
  assert.equal(usageSpoolDir({ DSH_HOME: '/tmp/hub-home' }), join('/tmp/hub-home', 'storages', 'provider-accounts', 'acp-pending'))
  assert.equal(normalizedTokenUsage({ inputTokens: 5, cachedReadTokens: 3, cachedWriteTokens: 2, thoughtTokens: 1 }).cacheReadTokens, 3)

  const fake = join(dir, 'fake-acp.mjs')
  writeFileSync(fake, [
    "import { createInterface } from 'node:readline'",
    'const input = createInterface({ input: process.stdin })',
    "input.on('line', line => {",
    '  const message = JSON.parse(line)',
    "  const result = message.method === 'session/prompt'",
    "    ? { stopReason: 'end_turn', usage: { inputTokens: 42, outputTokens: 8, cachedReadTokens: 5, thoughtTokens: 3, totalTokens: 50 } }",
    '    : { protocolVersion: 1 }',
    "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n')",
    '})',
  ].join('\n'))
  const spool = join(dir, 'live')
  const proxyPath = fileURLToPath(new URL('../plugin/agy-acp-proxy.js', import.meta.url))
  const proxy = spawnSync(process.execPath, [proxyPath, process.execPath, fake], {
    env: {
      ...process.env,
      [USAGE_ENV.provider]: 'google-ai-plan',
      [USAGE_ENV.ref]: 'GOOGLE_AI_PLAN_SYSTEM',
      [USAGE_ENV.spool]: spool,
    },
    input: [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's', prompt: [] } }),
      '',
    ].join('\n'),
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal(proxy.status, 0, proxy.stderr)
  assert.equal(proxy.stdout.trim().split('\n').length, 2)
  const recorded = drainUsageEvents(spool)
  assert.deepEqual(recorded.map(event => event.kind), ['attempt', 'outcome'])
  assert.equal(recorded[1].usage.inputTokens, 42)
  assert.equal(recorded[1].usage.outputTokens, 8)
  assert.equal(recorded[1].usage.cacheReadTokens, 5)
  assert.equal(recorded[1].usage.reasoningTokens, 3)
  console.log('acp-usage: prompt attempts, per-turn tokens, failures, spool drain, and proxy relay passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
