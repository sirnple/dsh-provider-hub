/**
 * Grok ACP usage-ledger verification. Synthetic CLI children only: no real
 * Grok model traffic, and every ledger/spool/store write targets a temp dir.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  acpTokenUsage,
  ACP_USAGE_PROVIDERS,
  createAcpUsageTracker,
  dispatchAcpUsageEvent,
  drainUsageEvents,
  grokTokenUsage,
  GROK_ACP_PROVIDER,
  GROK_USAGE_REF,
  usageSpoolDir,
  USAGE_ENV,
  writeUsageEvent,
} from '../../dist/usage-spool.js'
import { normalizedTokenUsage } from '../../dist/usage-hooks.js'
import { buildUpstreamConfig, GROK_DSH_ALLOW_RULE, loadStore } from '../../dist/agent-accounts.js'
import { grokUsageRef, sanitizeAcpRequest } from '../../dist/grok-acp-proxy.js'
import { createUsageLedger, usageKey } from '../../dist/lib/usage/ledger.js'

let checks = 0
const ok = (value, message) => { checks += 1; assert.ok(value, message) }
const eq = (actual, expected, message) => { checks += 1; assert.equal(actual, expected, message) }
const deep = (actual, expected, message) => { checks += 1; assert.deepEqual(actual, expected, message) }

const root = mkdtempSync(join(tmpdir(), 'provider-hub-grok-usage-'))
const proxyPath = fileURLToPath(new URL('../../dist/grok-acp-proxy.js', import.meta.url))
const previousDshHome = process.env.DSH_HOME

// Observed raw Grok 1.0.116 readings, with the extra _meta/modelUsage fields.
const round1 = {
  inputTokens: 18396,
  outputTokens: 381,
  totalTokens: 18777,
  cachedReadTokens: 1536,
  cacheCreationTokens: 0,
  reasoningTokens: 380,
  modelCalls: 1,
  apiDurationMs: 3786,
  costUsdTicks: 125031600,
  numTurns: 1,
  modelUsage: { 'grok-4.7': { inputTokens: 18396, outputTokens: 381, totalTokens: 18777 } },
}
const round2 = {
  inputTokens: 18806,
  outputTokens: 28,
  totalTokens: 18834,
  cachedReadTokens: 18304,
  cacheCreationTokens: 0,
  reasoningTokens: 27,
  modelCalls: 1,
  apiDurationMs: 41,
  costUsdTicks: 1,
  numTurns: 1,
}
const expected1 = { inputTokens: 16860, outputTokens: 381, cacheReadTokens: 1536, cacheWriteTokens: 0, reasoningTokens: 380 }
const expected2 = { inputTokens: 502, outputTokens: 28, cacheReadTokens: 18304, cacheWriteTokens: 0, reasoningTokens: 27 }
const googleUsage = { inputTokens: 11732, outputTokens: 25, cachedReadTokens: 10, cachedWriteTokens: 2, thoughtTokens: 23, totalTokens: 11757 }
const googleNormalized = { inputTokens: 11732, outputTokens: 25, cacheReadTokens: 10, cacheWriteTokens: 2, reasoningTokens: 23 }

try {
  // ---- 1. Pure Grok conversion -------------------------------------------
  deep(grokTokenUsage(round1), expected1, 'round 1 becomes disjoint counters')
  deep(grokTokenUsage(round2), expected2, 'round 2 becomes disjoint counters')
  eq(expected1.inputTokens + expected1.cacheReadTokens + expected1.cacheWriteTokens + expected1.outputTokens, round1.totalTokens)
  eq(expected2.inputTokens + expected2.cacheReadTokens + expected2.cacheWriteTokens + expected2.outputTokens, round2.totalTokens)
  ok(grokTokenUsage({ ...round1, cachedReadTokens: undefined, cacheCreationTokens: undefined, reasoningTokens: undefined }).cacheReadTokens === 0, 'optional cache/reasoning fields default to zero')
  for (const [name, bad] of [
    ['negative input', { ...round1, inputTokens: -1 }],
    ['negative cache', { ...round1, cachedReadTokens: -1 }],
    ['cache read above input', { ...round1, cachedReadTokens: 18397 }],
    ['cache read + write above input', { ...round1, cacheCreationTokens: 18396 - 1536 + 1 }],
    ['reasoning above output', { ...round1, reasoningTokens: 382 }],
    ['total mismatch', { ...round1, totalTokens: 18778 }],
    ['missing usage.totalTokens null', { ...round1, totalTokens: null }],
    ['fractional input', { ...round1, inputTokens: 18396.5 }],
    ['string output', { ...round1, outputTokens: '381' }],
    ['null cache', { ...round1, cachedReadTokens: null }],
    ['missing output', { inputTokens: 10 }],
    ['non-finite', { ...round1, outputTokens: Number.POSITIVE_INFINITY }],
    ['unsafe integer', { ...round1, inputTokens: Number.MAX_SAFE_INTEGER + 2 }],
    ['null raw', null],
    ['array raw', [round1]],
    ['string raw', 'usage'],
  ]) eq(grokTokenUsage(bad), undefined, `invalid reading dropped: ${name}`)

  deep(acpTokenUsage({ stopReason: 'end_turn', usage: googleUsage }), googleNormalized, 'Google result.usage keeps normalizedTokenUsage shape')
  deep(normalizedTokenUsage(googleUsage), googleNormalized, 'normalizedTokenUsage unchanged for Google format')
  deep(acpTokenUsage({ stopReason: 'end_turn', usage: null, _meta: { usage: round1 } }), expected1, 'Grok _meta.usage read while result.usage is null')
  eq(acpTokenUsage({ usage: googleUsage, _meta: { usage: { ...round1, totalTokens: 1 } } }), undefined, 'invalid _meta.usage is not replaced by result.usage')
  eq(acpTokenUsage({ stopReason: 'end_turn', usage: null }), undefined, 'null usage yields no usage')
  eq(acpTokenUsage(undefined), undefined, 'missing result yields no usage')

  // ---- 2. Tracker contract -------------------------------------------------
  const trackerEvents = []
  const tracker = createAcpUsageTracker({
    providerId: GROK_ACP_PROVIDER,
    ref: 'GROK_BUILD_OAUTH_SECOND',
    write: event => { trackerEvents.push(event) },
  })
  tracker.request({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  eq(trackerEvents.length, 0, 'initialize is not an attempt')
  tracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
  tracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
  tracker.response({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1' } })
  eq(trackerEvents.length, 1, 'duplicate prompt id and notifications emit nothing')
  eq(trackerEvents[0].kind, 'attempt')
  tracker.response({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: null, _meta: { usage: round1 }, numTurns: 1 } })
  eq(trackerEvents.length, 2, 'response settles one attempt')
  deep(trackerEvents[1].usage, expected1, 'outcome carries non-cached Grok usage')
  eq(trackerEvents[1].completed, true)
  eq('failure' in trackerEvents[1], false)
  tracker.response({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', _meta: { usage: round1 } } })
  eq(trackerEvents.length, 2, 'late duplicate response ignored')

  tracker.request({ jsonrpc: '2.0', id: 3, method: 'session/prompt' })
  tracker.response({ jsonrpc: '2.0', id: 3, error: { code: -32000, message: 'HTTP 429 quota exhausted' } })
  eq(trackerEvents[3].failure.code, 'QUOTA')
  eq(trackerEvents[3].completed, false)
  eq('usage' in trackerEvents[3], false)

  tracker.request({ jsonrpc: '2.0', id: 4, method: 'session/prompt' })
  tracker.response({ jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn', usage: null, _meta: { usage: { ...round1, totalTokens: 1 } } } })
  eq(trackerEvents[5].kind, 'outcome')
  eq('usage' in trackerEvents[5], false, 'inconsistent Grok usage is not written')
  eq(trackerEvents[5].completed, true)

  tracker.request({ jsonrpc: '2.0', id: 5, method: 'session/prompt' })
  tracker.request({ jsonrpc: '2.0', id: 6, method: 'session/prompt' })
  tracker.childExited('grok ACP launch failed: spawn ENOENT')
  eq(trackerEvents.length, 10, 'two pending prompts each fail once')
  for (const event of trackerEvents.slice(8)) {
    eq(event.kind, 'outcome')
    eq(event.failure.code, 'PROVIDER_ERROR')
    eq(event.completed, false)
    ok(event.failure.message.includes('launch failed'))
  }
  tracker.childExited('grok ACP process exited (7) before the prompt response')
  eq(trackerEvents.length, 10, 'repeated childExited emits nothing after pending is cleared')

  const googleEventsFromTracker = []
  const googleTracker = createAcpUsageTracker({
    providerId: 'google-ai-plan',
    ref: 'GOOGLE_AI_PLAN_SYSTEM',
    write: event => { googleEventsFromTracker.push(event) },
  })
  googleTracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
  googleTracker.response({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: googleUsage } })
  deep(googleEventsFromTracker[1].usage, googleNormalized, 'Google tracker usage unchanged')

  // ---- 3. Drain whitelist / dispatch --------------------------------------
  deep(
    [...ACP_USAGE_PROVIDERS],
    [
      'google-ai-plan',
      'grok-build',
      'github-copilot',
      'codebuddy',
      'kiro',
      'devin',
      'qoder',
      'auggie',
      'amp',
      'factory-droid',
      'junie',
      'muse-code',
    ],
    'ACP_USAGE_PROVIDERS contains both built-ins and all 10 external Agent Providers',
  )
  eq(GROK_ACP_PROVIDER, 'grok-build')
  eq(GROK_USAGE_REF, 'GROK_BUILD_OAUTH')
  const dispatched = []
  const probeSink = {
    attempt: (...args) => { dispatched.push(['attempt', ...args]) },
    outcome: (...args) => { dispatched.push(['outcome', ...args]) },
  }
  eq(dispatchAcpUsageEvent({ providerId: 'grok-build', ref: 'R', kind: 'attempt' }, probeSink), true)
  eq(dispatchAcpUsageEvent({ providerId: 'google-ai-plan', ref: 'G', kind: 'attempt' }, probeSink), true)
  eq(dispatchAcpUsageEvent({ providerId: 'chatgpt', ref: 'C', kind: 'attempt' }, probeSink), false)
  eq(dispatchAcpUsageEvent({ providerId: 'grok-build', ref: '', kind: 'attempt' }, probeSink), false)
  eq(dispatchAcpUsageEvent({ providerId: 'grok-build', ref: 'R', kind: 'mystery' }, probeSink), false)
  eq(dispatchAcpUsageEvent(null, probeSink), false)
  eq(dispatchAcpUsageEvent({ providerId: 'grok-build', ref: 'R', kind: 'outcome', usage: expected1, completed: true }, probeSink), true)
  deep(dispatched[2], ['outcome', 'grok-build', 'R', expected1, null, true], 'outcome reaches sink with normalized usage, no failure')

  // ---- 4. Account ref resolution + unchanged profile env ------------------
  const dshHome = join(root, 'dsh-home')
  const home1 = join(root, 'grok-home-one')
  const home2 = join(root, 'grok-home-two')
  for (const dir of [dshHome, home1, home2]) mkdirSync(dir, { recursive: true })
  const storePath = join(dshHome, 'provider-agent-accounts.json')
  const activeStore = {
    version: 1,
    accounts: [
      { id: 'grok-main', label: 'Main', home: home1, active: true, usageRef: 'GROK_BUILD_OAUTH' },
      { id: 'grok-second', label: 'Second', home: home2, active: false, usageRef: 'GROK_BUILD_OAUTH_SECOND' },
    ],
  }
  writeFileSync(storePath, JSON.stringify(activeStore))

  process.env.DSH_HOME = dshHome
  const loaded = loadStore()
  eq(grokUsageRef({ GROK_HOME: home2 }, loaded), 'GROK_BUILD_OAUTH_SECOND', 'non-active account resolved from GROK_HOME')
  eq(grokUsageRef({ GROK_HOME: home1 + sep }, loaded), 'GROK_BUILD_OAUTH', 'trailing separator still matches')
  eq(grokUsageRef({ GROK_HOME: home2.toUpperCase() }, loaded), process.platform === 'win32' ? 'GROK_BUILD_OAUTH_SECOND' : GROK_USAGE_REF, 'case-folded match on Windows only')
  eq(grokUsageRef({ GROK_HOME: join(root, 'unknown-home') }, loaded), GROK_USAGE_REF, 'unknown home falls back to legacy ref')
  eq(grokUsageRef({}, loaded), GROK_USAGE_REF, 'missing GROK_HOME falls back to legacy ref')

  writeFileSync(storePath, JSON.stringify({
    version: 1,
    accounts: [
      { id: 'grok-main', label: 'Main', home: home1, active: true },
      { id: 'grok-second', label: 'Second', home: home2, active: false },
    ],
  }))
  const migrated = loadStore()
  eq(migrated.accounts[0].usageRef, 'GROK_BUILD_OAUTH', 'legacy first account keeps GROK_BUILD_OAUTH')
  eq(migrated.accounts[1].usageRef, 'GROK_BUILD_OAUTH_GROK_SECOND', 'legacy later account gets suffixed ref')
  eq(grokUsageRef({ GROK_HOME: home2 }, migrated), 'GROK_BUILD_OAUTH_GROK_SECOND', 'proxy resolves suffixed ref without store migration')
  writeFileSync(storePath, JSON.stringify(activeStore))

  const settings = { command: 'C:\\synthetic\\grok.exe' }
  const upstream = buildUpstreamConfig({}, settings, activeStore)
  deep(Object.keys(upstream.agents), ['grok'], 'only the active Grok account projects to the single acp-grok route')
  const profile = upstream.agents.grok
  deep(
    Object.keys(profile.env).sort(),
    ['GROK_AUTO_COMPACT_THRESHOLD_PERCENT', 'GROK_HOME', 'GROK_SUBAGENTS'],
    'grok profile env keys include the compaction marker',
  )
  eq(profile.env.GROK_HOME, home1, 'grok profile uses the active account home')
  eq(profile.env.GROK_SUBAGENTS, '0')
  eq(profile.env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT, '', 'compaction override defaults to an explicit empty marker')
  eq(profile.name, 'Grok Build · Main')
  eq(profile.command, process.execPath)
  eq(profile.args[0], proxyPath)
  deep(profile.args.slice(1), [settings.command, '--allow', GROK_DSH_ALLOW_RULE, 'agent', '--no-leader', 'stdio'], 'grok profile args unchanged')
  for (const key of Object.values(USAGE_ENV)) eq(key in profile.env, false, `grok profile adds no ${key}`)

  // ---- 5. Proxy end-to-end with a synthetic Grok child ---------------------
  const fakeGrok = join(root, 'fake-grok.mjs')
  writeFileSync(fakeGrok, [
    "import { appendFileSync } from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    'const rounds = ' + JSON.stringify([round1, round2]),
    'const input = createInterface({ input: process.stdin, crlfDelay: Infinity })',
    'let prompts = 0',
    'const emit = (payload) => {',
    "  const line = JSON.stringify(payload)",
    "  if (process.env.FAKE_GROK_OUT_LOG) appendFileSync(process.env.FAKE_GROK_OUT_LOG, line + '\\n')",
    "  process.stdout.write(line + '\\n')",
    '}',
    "input.on('line', (line) => {",
    "  if (process.env.FAKE_GROK_LOG) appendFileSync(process.env.FAKE_GROK_LOG, line + '\\n')",
    '  const message = JSON.parse(line)',
    "  if (message.method === 'initialize') { emit({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1 } }); return }",
    "  if (message.method !== 'session/prompt') return",
    '  prompts += 1',
    '  const usage = rounds[Math.min(prompts, rounds.length) - 1]',
    "  emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'synthetic' } } } })",
    '  emit({',
    "    jsonrpc: '2.0',",
    '    id: message.id,',
    '    result: {',
    "      stopReason: 'end_turn',",
    '      _meta: {',
    "        sessionId: 's1', requestId: 'req-1', promptId: 'prompt-1',",
    '        totalTokens: usage.totalTokens + 7, modelId: "grok-4.7",',
    '        inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,',
    '        cachedReadTokens: usage.cachedReadTokens, reasoningTokens: usage.reasoningTokens,',
    '        usage,',
    '      },',
    '      numTurns: 1,',
    '    },',
    '  })',
    '})',
  ].join('\n'))

  const baseEnv = { ...process.env }
  for (const key of Object.values(USAGE_ENV)) delete baseEnv[key]
  delete baseEnv.GROK_HOME
  const receivedLog = join(root, 'received.ndjson')
  const sentLog = join(root, 'sent.ndjson')
  const proxyEnv = {
    ...baseEnv,
    DSH_HOME: dshHome,
    GROK_HOME: home2,
    FAKE_GROK_LOG: receivedLog,
    FAKE_GROK_OUT_LOG: sentLog,
  }
  delete proxyEnv[USAGE_ENV.spool]

  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }
  const rawPrompt = {
    jsonrpc: '2.0',
    id: 2,
    method: 'session/prompt',
    params: {
      sessionId: 's1',
      prompt: [
        { type: 'text', text: 'Current DSH tools connection: MCP server dshteam_abc123. Continue.' },
        { type: 'text', text: 'user question stays verbatim' },
      ],
    },
  }
  const cancel = { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } }
  const secondPrompt = { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'second user question' }] } }
  const input = [init, rawPrompt, cancel, secondPrompt].map(value => JSON.stringify(value)).join('\n') + '\n'
  const proxy = spawnSync(process.execPath, [proxyPath, process.execPath, fakeGrok], {
    env: proxyEnv,
    input,
    encoding: 'utf8',
    timeout: 15000,
  })
  eq(proxy.status, 0, `proxy exits 0 (stderr: ${proxy.stderr})`)

  const expectedForwarded = sanitizeAcpRequest(rawPrompt)
  const received = readFileSync(receivedLog, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  eq(received.length, 4, 'every input line reaches the synthetic child')
  deep(received[0], init, 'initialize forwarded unchanged')
  deep(received[1], expectedForwarded, 'prompt forwarded with existing DSH transport rewrite only')
  ok(received[1].params.prompt[0].text.includes('dshteam_abc123'))
  ok(received[1].params.prompt[0].text.includes('DSH native runtime routing'))
  eq(received[1].params.prompt[1].text, 'user question stays verbatim', 'user text untouched')
  deep(received[2], cancel, 'cancel notification forwarded unchanged')
  deep(received[3], secondPrompt, 'plain prompt forwarded unchanged')
  eq(proxy.stdout, readFileSync(sentLog, 'utf8'), 'child stdout relayed byte-for-byte')

  const defaultSpool = join(dshHome, 'storages', 'provider-accounts', 'acp-pending')
  eq(usageSpoolDir(proxyEnv), defaultSpool, 'proxy uses DSH_HOME default spool dir')
  eq(readdirSync(defaultSpool).length, 4, 'two attempts + two outcomes spooled')
  const grokEvents = drainUsageEvents(defaultSpool)
  eq(readdirSync(defaultSpool).length, 0, 'drain removes spool files')
  eq(grokEvents.length, 4)
  deep(grokEvents.filter(event => event.kind === 'attempt').map(event => event.requestId).sort(), ['2', '3'], 'one attempt per prompt (both may be in flight before either response)')
  deep(grokEvents.filter(event => event.kind === 'outcome').map(event => event.requestId).sort(), ['2', '3'], 'one outcome per prompt')
  for (const event of grokEvents) {
    eq(event.providerId, 'grok-build')
    eq(event.ref, 'GROK_BUILD_OAUTH_SECOND', 'events attributed to the GROK_HOME-matched account')
    eq(typeof event.at, 'number')
  }
  const outcome2 = grokEvents.find(event => event.kind === 'outcome' && event.requestId === '2')
  const outcome3 = grokEvents.find(event => event.kind === 'outcome' && event.requestId === '3')
  deep(outcome2.usage, expected1, 'proxy outcome 2 carries round 1 ledger counters')
  deep(outcome3.usage, expected2, 'proxy outcome 3 carries round 2 ledger counters')
  eq(outcome2.completed, true)
  eq(outcome3.completed, true)
  eq('failure' in outcome2, false)
  for (const event of grokEvents.filter(event => event.kind === 'attempt')) eq('usage' in event, false)

  // ---- 6. Early child exit fails every pending prompt ----------------------
  const fakeExit = join(root, 'fake-grok-exit.mjs')
  writeFileSync(fakeExit, [
    "import { createInterface } from 'node:readline'",
    'const input = createInterface({ input: process.stdin, crlfDelay: Infinity })',
    'let seen = false',
    "input.on('line', () => {",
    '  if (seen) return',
    '  seen = true',
    "  process.stderr.write('synthetic Grok CLI early exit\\n')",
    '  process.exitCode = 7',
    '  process.stdin.destroy()',
    '})',
  ].join('\n'))
  const exitPrompt = { jsonrpc: '2.0', id: 9, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'will not be answered' }] } }
  const early = spawnSync(process.execPath, [proxyPath, process.execPath, fakeExit], {
    env: { ...proxyEnv, FAKE_GROK_LOG: '', FAKE_GROK_OUT_LOG: '' },
    input: JSON.stringify(exitPrompt) + '\n',
    encoding: 'utf8',
    timeout: 15000,
  })
  eq(early.status, 7, `proxy preserves child exit code 7 (stderr: ${early.stderr})`)
  eq(early.stdout, '', 'no response invented for an unanswered prompt')
  ok(early.stderr.includes('synthetic Grok CLI early exit'), 'child stderr still relayed')
  const earlyEvents = drainUsageEvents(defaultSpool)
  deep(earlyEvents.map(event => event.kind), ['attempt', 'outcome'], 'pending attempt settled on early exit')
  eq(earlyEvents[0].ref, 'GROK_BUILD_OAUTH_SECOND')
  eq(earlyEvents[1].failure.code, 'PROVIDER_ERROR')
  eq(earlyEvents[1].failure.message, 'grok ACP process exited (7) before the prompt response')
  eq(earlyEvents[1].completed, false)
  eq('usage' in earlyEvents[1], false)

  // ---- 7. Launch failure: exit code 1, no unanswered attempt left pending --
  const missingCli = join(root, 'missing-grok-cli.exe')
  const launch = spawnSync(process.execPath, [proxyPath, missingCli], {
    env: proxyEnv,
    input: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'session/prompt', params: { prompt: [] } }) + '\n',
    encoding: 'utf8',
    timeout: 15000,
  })
  eq(launch.status, 1, `failed spawn exits 1 (stderr: ${launch.stderr})`)
  eq(launch.stdout, '')
  ok(launch.stderr.includes('grok-acp-proxy: official CLI launch failed'), 'launch failure still reported on stderr')
  const launchEvents = drainUsageEvents(defaultSpool)
  ok(launchEvents.length === 0 || launchEvents.length === 2, 'launch failure emits either nothing or one settled attempt, never a dangling attempt')
  if (launchEvents.length === 2) {
    deep(launchEvents.map(event => event.kind), ['attempt', 'outcome'])
    eq(launchEvents[1].failure.code, 'PROVIDER_ERROR')
    ok(launchEvents[1].failure.message.startsWith('grok ACP launch failed:'))
    eq(launchEvents[1].completed, false)
    eq('usage' in launchEvents[1], false)
  }
  // Whether stdin reaches the proxy before or after the child emits 'error' is
  // a scheduling race. Drive the production tracker with the same launch
  // failure so the PROVIDER_ERROR outcome is asserted deterministically.
  {
    const launchTrackerEvents = []
    const launchTracker = createAcpUsageTracker({
      providerId: GROK_ACP_PROVIDER,
      ref: 'GROK_BUILD_OAUTH_SECOND',
      write: event => { launchTrackerEvents.push(event) },
    })
    launchTracker.request({ jsonrpc: '2.0', id: 12, method: 'session/prompt', params: { sessionId: 's1', prompt: [] } })
    launchTracker.childExited('grok ACP launch failed: spawn ENOENT')
    deep(launchTrackerEvents.map(event => event.kind), ['attempt', 'outcome'], 'launch failure settles the pending attempt')
    eq(launchTrackerEvents[1].failure.code, 'PROVIDER_ERROR', 'launch failure records PROVIDER_ERROR')
    eq(launchTrackerEvents[1].failure.message, 'grok ACP launch failed: spawn ENOENT')
    eq(launchTrackerEvents[1].completed, false, 'launch failure is not completed')
    eq('usage' in launchTrackerEvents[1], false, 'launch failure carries no usage')
  }

  // ---- 8. Drained events aggregate into a temp ledger ----------------------
  const googleSpool = join(root, 'google-spool')
  const googleSpoolTracker = createAcpUsageTracker({
    providerId: 'google-ai-plan',
    ref: 'GOOGLE_AI_PLAN_SYSTEM',
    write: event => writeUsageEvent(event, googleSpool),
  })
  googleSpoolTracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
  googleSpoolTracker.response({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: googleUsage } })
  const googleEvents = drainUsageEvents(googleSpool)
  eq(googleEvents.length, 2)

  // Drain the spooled ACP events through the real production ledger module.
  const ledgerHome = join(root, 'ledger-home')
  const ledgerEnv = { ...process.env, DSH_HOME: ledgerHome }
  const usageLedger = createUsageLedger({ env: ledgerEnv })
  const ledgerPath = usageLedger.usageFile()
  eq(ledgerPath, join(ledgerHome, 'storages', 'provider-accounts', 'usage.json'), 'real ledger persists under DSH_HOME')
  let drained = 0
  drained += usageLedger.drainAcpEvents(() => grokEvents, dispatchAcpUsageEvent)
  drained += usageLedger.drainAcpEvents(() => googleEvents, dispatchAcpUsageEvent)
  eq(drained, grokEvents.length + googleEvents.length, 'drainAcpEvents dispatches every spooled Grok and Google event')
  const grokKey = usageKey('grok-build', 'GROK_BUILD_OAUTH_SECOND')
  const googleKey = usageKey('google-ai-plan', 'GOOGLE_AI_PLAN_SYSTEM')
  const grokRow = usageLedger.accounts[grokKey]
  deep(
    { requests: grokRow.requests, failures: grokRow.failures, input: grokRow.input, output: grokRow.output, cacheRead: grokRow.cacheRead, cacheWrite: grokRow.cacheWrite, reasoning: grokRow.reasoning },
    { requests: 2, failures: 0, input: 17362, output: 409, cacheRead: 19840, cacheWrite: 0, reasoning: 407 },
    'two Grok turns aggregate without double counting in the real ledger',
  )
  eq(grokRow.input + grokRow.cacheRead + grokRow.cacheWrite + grokRow.output, round1.totalTokens + round2.totalTokens, 'ledger input+cache+output equals raw totalTokens sum')
  ok(grokRow.output >= grokRow.reasoning, 'reasoning is already included in output')
  eq(grokRow.output, round1.outputTokens + round2.outputTokens, 'output is not inflated by reasoning')
  eq(grokRow.output - grokRow.reasoning, (round1.outputTokens - round1.reasoningTokens) + (round2.outputTokens - round2.reasoningTokens), 'non-reasoning output = raw output minus reasoning')
  const googleRow = usageLedger.accounts[googleKey]
  deep(
    { requests: googleRow.requests, failures: googleRow.failures, input: googleRow.input, output: googleRow.output, cacheRead: googleRow.cacheRead, cacheWrite: googleRow.cacheWrite, reasoning: googleRow.reasoning },
    { requests: 1, failures: 0, input: 11732, output: 25, cacheRead: 10, cacheWrite: 2, reasoning: 23 },
    'Google row unchanged alongside Grok',
  )
  eq(usageLedger.drainAcpEvents(() => earlyEvents, dispatchAcpUsageEvent), earlyEvents.length, 'early-exit events drain into the real ledger')
  eq(grokRow.requests, 3, 'early exit increments requests by one')
  eq(grokRow.failures, 1, 'early exit increments failures by one')
  eq(grokRow.lastError.code, 'PROVIDER_ERROR')
  eq(grokRow.input + grokRow.output + grokRow.cacheRead + grokRow.cacheWrite, 37611, 'failed outcome adds no tokens')
  eq(usageLedger.save(), true, 'real ledger flushes to disk')
  eq(existsSync(ledgerPath), true, 'real ledger file exists after save')
  const persisted = JSON.parse(readFileSync(ledgerPath, 'utf8'))
  eq(persisted.version, 1, 'persisted ledger carries the version')
  ok(persisted.updatedAt > 0, 'persisted ledger records updatedAt')
  deep(
    {
      requests: persisted.accounts[grokKey].requests,
      failures: persisted.accounts[grokKey].failures,
      input: persisted.accounts[grokKey].input,
      output: persisted.accounts[grokKey].output,
      cacheRead: persisted.accounts[grokKey].cacheRead,
      cacheWrite: persisted.accounts[grokKey].cacheWrite,
      reasoning: persisted.accounts[grokKey].reasoning,
      lastError: persisted.accounts[grokKey].lastError,
    },
    {
      requests: 3, failures: 1, input: 17362, output: 409, cacheRead: 19840, cacheWrite: 0, reasoning: 407,
      lastError: { code: 'PROVIDER_ERROR', message: 'grok ACP process exited (7) before the prompt response', at: persisted.accounts[grokKey].lastError.at },
    },
    'persisted real ledger file carries the Grok totals and failure',
  )
  ok(typeof persisted.accounts[grokKey].lastError.at === 'number' && persisted.accounts[grokKey].lastError.at > 0, 'persisted failure records its timestamp')
  deep(
    {
      requests: persisted.accounts[googleKey].requests,
      failures: persisted.accounts[googleKey].failures,
      input: persisted.accounts[googleKey].input,
      output: persisted.accounts[googleKey].output,
      cacheRead: persisted.accounts[googleKey].cacheRead,
      cacheWrite: persisted.accounts[googleKey].cacheWrite,
      reasoning: persisted.accounts[googleKey].reasoning,
    },
    { requests: 1, failures: 0, input: 11732, output: 25, cacheRead: 10, cacheWrite: 2, reasoning: 23 },
    'persisted real ledger file carries the Google row',
  )
  // A fresh production ledger instance reloads the same persisted totals.
  const reloadedLedger = createUsageLedger({ env: ledgerEnv })
  reloadedLedger.load()
  eq(reloadedLedger.accounts[grokKey].input, 17362, 'reloaded real ledger keeps Grok input')
  eq(reloadedLedger.accounts[grokKey].cacheRead, 19840, 'reloaded real ledger keeps Grok cache reads')
  eq(reloadedLedger.accounts[grokKey].reasoning, 407, 'reloaded real ledger keeps Grok reasoning')
  eq(reloadedLedger.accounts[grokKey].requests, 3, 'reloaded real ledger keeps Grok request count')
  eq(reloadedLedger.accounts[googleKey].input, 11732, 'reloaded real ledger keeps Google input')

  // ---- 9. Read-only check against the real account store ------------------
  let realRef = 'not-checked'
  const realStoreDir = join(homedir(), '.dsh')
  if (existsSync(join(realStoreDir, 'provider-agent-accounts.json'))) {
    process.env.DSH_HOME = realStoreDir
    const realStore = loadStore()
    const realActive = realStore.accounts.find(account => account.active) ?? realStore.accounts[0]
    if (realActive !== undefined) {
      realRef = grokUsageRef({ GROK_HOME: realActive.home }, realStore)
      eq(realRef, realActive.usageRef, 'real active account home resolves to its usageRef')
    }
  }

  console.log(JSON.stringify({
    test: 'grok-acp-usage',
    checks,
    proxyEvents: grokEvents.length,
    grokRound1: expected1,
    grokRound2: expected2,
    grokTotals: { input: 17362, output: 409, cacheRead: 19840, cacheWrite: 0, reasoning: 407, requests: 2 },
    earlyExitEvents: earlyEvents.length,
    launchEvents: launchEvents.length,
    googleRow: { input: 11732, output: 25, cacheRead: 10, cacheWrite: 2, reasoning: 23 },
    realActiveRef: realRef,
  }, null, 2))
} finally {
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  rmSync(root, { recursive: true, force: true })
}
