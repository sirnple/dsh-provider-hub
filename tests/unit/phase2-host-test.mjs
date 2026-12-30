// Phase 2 host refactor regressions: SSE tail/CRLF parsing, ChatGPT multi-account
// failover, per-instance usage ledgers, retired Gemini cleanup and refresh single-flight.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  Config,
  apply,
  name as pluginName,
  RETIRED_MODEL_PROVIDERS,
  CANONICAL_PROVIDER_NAMES,
  activeAccount,
  currentRouteProfile,
  MAX_MODELS_PER_ACCOUNT,
  normalizeModelId,
  modelLimitsFromInfo,
  retireModelProviderEntries,
} from '../../plugin/index.js'
import { parseSseFrames } from '../../plugin/lib/llm/sse.js'
import { createUsageLedger, usageKey } from '../../plugin/lib/usage/ledger.js'
import {
  CHATGPT_REF,
  CHATGPT_PROVIDER,
  bindChatGptAdapter,
  createChatGptAdapter,
  ensureChatGptTokens,
  readChatGptTokens,
} from '../../plugin/chatgpt.js'
import { getSessionBinding, resetSessionBindings } from '../../plugin/account-balancer.js'

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-phase2-'))
const savedDshHome = process.env.DSH_HOME
const realFetch = globalThis.fetch
// Keep the host's own Antigravity CLI out of the snapshot/probe path.
const HOST_ENV_KEYS = ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'PATH']
const savedHostEnv = Object.fromEntries(HOST_ENV_KEYS.map((key) => [key, process.env[key]]))
process.env.LOCALAPPDATA = join(ROOT, 'no-host-apps')
process.env.USERPROFILE = join(ROOT, 'no-host-home')
process.env.HOME = join(ROOT, 'no-host-home')
process.env.PATH = join(ROOT, 'no-host-path')

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json' },
})
const sseResponse = (body, status = 200) => new Response(body, {
  status,
  headers: { 'content-type': 'text/event-stream' },
})
const frame = (event, data, eol = '\n') => `event: ${event}${eol}data: ${JSON.stringify(data)}${eol}${eol}`

function freshDsh(label) {
  return mkdtempSync(join(ROOT, `${label}-`))
}
function ledgerPath(dsh) {
  return join(dsh, 'storages', 'provider-accounts', 'usage.json')
}
function readLedgerFile(dsh) {
  return JSON.parse(readFileSync(ledgerPath(dsh), 'utf8'))
}

// ---------------------------------------------------------------------------
// 1. SSE parsing: LF, CRLF, split CR/LF, EOF tail, multi-line data, chatgpt.js
// ---------------------------------------------------------------------------
function chunkStream(chunks) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      controller.close()
    },
  })
}
async function collectSse(chunks) {
  const out = []
  for await (const item of parseSseFrames(chunkStream(chunks))) out.push(item)
  return out
}

{
  const lf = await collectSse(['event: alpha\ndata: {"a":1}\n\nevent: beta\ndata: line1\ndata: line2\n\n'])
  assert.deepEqual(lf, [
    { event: 'alpha', data: '{"a":1}' },
    { event: 'beta', data: 'line1\nline2' },
  ], 'LF frames, multi-line data and event names parse')

  const crlf = await collectSse(['event: alpha\r\ndata: {"a":1}\r\n\r\nevent: beta\r\ndata: x\r\n\r\n'])
  assert.deepEqual(crlf, [
    { event: 'alpha', data: '{"a":1}' },
    { event: 'beta', data: 'x' },
  ], 'CRLF frames parse')

  const splitCrLf = await collectSse([
    'event: alpha\r',
    '\ndata: {"a":1}\r',
    '\n\r',
    '\nevent: beta\r\n',
    'data: x\r',
    '\n\r\n',
  ])
  assert.deepEqual(splitCrLf, [
    { event: 'alpha', data: '{"a":1}' },
    { event: 'beta', data: 'x' },
  ], 'a CR/LF pair split across chunks stays one line ending')

  const tail = await collectSse(['event: done\ndata: {"x":1}'])
  assert.deepEqual(tail, [{ event: 'done', data: '{"x":1}' }], 'EOF flushes a final frame without a blank line')

  const tailMulti = await collectSse(['event: head\ndata: 1\n\nevent: tail\ndata: one\ndata: two'])
  assert.deepEqual(tailMulti, [
    { event: 'head', data: '1' },
    { event: 'tail', data: 'one\ntwo' },
  ], 'complete frames plus a multi-line EOF tail all parse')

  // chatgpt.js must consume CRLF frames and a final frame without trailing EOL.
  const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`
  const token = {
    accessToken: jwt({ sub: 'user-sse' }),
    refreshToken: 'refresh-sse',
    expiresAt: Date.now() + 3_600_000,
    email: 'sse@example.test',
    userId: 'user-sse',
    accountId: 'acct-sse',
    plan: 'plus',
  }
  const values = new Map([[CHATGPT_REF, JSON.stringify(token)]])
  const ctx = {
    get: (service) => service === 'credentials' ? {
      resolve: async (ref) => values.has(ref) ? { value: values.get(ref) } : undefined,
      set: async (ref, value) => { values.set(ref, value) },
      unset: async (ref) => { values.delete(ref) },
    } : undefined,
  }
  const body = [
    frame('response.output_item.added', { type: 'response.output_item.added', item: { id: 'msg-1', type: 'message', role: 'assistant' } }, '\r\n'),
    frame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg-1', delta: 'hello' }, '\r\n'),
    // Final frame intentionally has no trailing blank line.
    `event: response.completed\r\ndata: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 3 } } } })}`,
  ].join('')
  globalThis.fetch = async () => sseResponse(body)
  try {
    const adapter = bindChatGptAdapter(createChatGptAdapter(), ctx)
    const chunks = []
    for await (const chunk of adapter.stream({ model: 'gpt-5.3-codex', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) chunks.push(chunk)
    assert.deepEqual(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text), ['hello'], 'CRLF text-delta survives')
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } }, 'EOF completed frame yields finish(stop)')
  } finally {
    globalThis.fetch = realFetch
  }
  console.log('ok 1 SSE LF/CRLF/split/EOF parsing and chatgpt.js streaming')
}

// ---------------------------------------------------------------------------
// Shared fake Host harness for the native ChatGPT adapter and listeners
// ---------------------------------------------------------------------------
function makeCredentials(entries) {
  const values = new Map(entries)
  return {
    values,
    resolve: async (ref) => values.has(ref) ? { value: values.get(ref) } : undefined,
    set: async (ref, value) => { values.set(ref, value) },
    unset: async (ref) => { values.delete(ref) },
  }
}
function tokenBundle(label, accessToken, email) {
  return {
    accessToken,
    refreshToken: `refresh-${label}`,
    expiresAt: Date.now() + 3_600_000,
    email,
    userId: `user-${label}`,
    accountId: `acct-${label}`,
    plan: 'plus',
    clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
  }
}

function createChatGptHost({ dsh, accounts, failover = { enabled: true, codes: ['QUOTA'], maxHops: 2 }, loadBalance = false, credentials, withConnection = false }) {
  process.env.DSH_HOME = dsh
  const config = Config({
    providers: [{
      id: 'chatgpt',
      name: 'ChatGPT',
      catalog: false,
      loadBalance,
      balanceKind: 'none',
      accounts,
    }],
    failover,
  })
  const state = { edits: 0 }
  const entry = { options: { id: 'llm-pi-ai', config: {} } }
  const editor = {
    entries: () => [entry],
    edit: async (target, change) => {
      state.edits += 1
      const next = change(target.options.config, {})
      target.options.config = next
      entry.options.config = next
    },
  }
  const listeners = []
  const disposers = []
  const adapters = new Map()
  const routes = new Map()
  const effect = (fn) => {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
    return () => {}
  }
  const ctx = {
    fiber: {},
    logger: { info() {}, warn() {} },
    get: (service) => {
      if (service === 'credentials') return credentials
      if (service === 'configEditor') return editor
      return undefined
    },
    effect,
    inject: (deps, callback) => {
      if (deps.includes('connection') && withConnection) {
        callback({
          effect,
          fiber: {},
          connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
        })
      } else if (deps.includes('settings')) {
        callback({ effect, fiber: {}, settings: { configure: () => () => {} } })
      }
    },
    on: (event, listener) => { listeners.push({ event, listener }) },
    llm: {
      registerAdapter(ids, adapter) {
        for (const id of ids) adapters.set(id, adapter)
        return () => {}
      },
      stream: (options) => dispatchStream(options),
    },
  }
  function dispatchStream(options) {
    const streamListeners = listeners.filter((row) => row.event === 'llm/stream')
    let index = 0
    const next = (nextOptions = options) => {
      if (index >= streamListeners.length) return backend(nextOptions)
      const listener = streamListeners[index].listener
      index += 1
      return listener(nextOptions, () => next(nextOptions))
    }
    return next(options)
  }
  function backend(options) {
    if (options.provider === CHATGPT_PROVIDER) return adapters.get(CHATGPT_PROVIDER).stream(options)
    return (async function* empty() {})()
  }
  apply(ctx, config)
  const adapter = adapters.get(CHATGPT_PROVIDER)
  assert.ok(adapter, 'native ChatGPT adapter registered')
  const originalAccountRef = adapter.accountRef
  const seenRefs = []
  adapter.accountRef = function accountRef(sessionId, options) {
    const ref = originalAccountRef.call(this, sessionId, options)
    seenRefs.push(ref)
    return ref
  }
  const dispose = () => {
    for (const fn of [...disposers].reverse()) {
      try { fn() } catch {}
    }
    disposers.length = 0
  }
  return { config, ctx, state, listeners, routes, seenRefs, adapter, dispose }
}

async function collect(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

const FAIL_EVENTS = frame('response.failed', {
  type: 'response.failed',
  response: { error: { code: 'QUOTA', message: 'quota exhausted' } },
})
const successEvents = (text) => [
  frame('response.output_item.added', { type: 'response.output_item.added', item: { id: 'msg-ok', type: 'message', role: 'assistant' } }),
  frame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg-ok', delta: text }),
  frame('response.output_item.done', { type: 'response.output_item.done', item: { id: 'msg-ok', type: 'message', content: [{ type: 'output_text', text }] } }),
  frame('response.completed', { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 5, input_tokens_details: { cached_tokens: 4 } } } }),
].join('')

const ACCOUNTS = [
  { id: 'chatgpt-a1', label: 'Primary', ref: 'CHATGPT_OAUTH' },
  { id: 'chatgpt-a2', label: 'Secondary', ref: 'CHATGPT_OAUTH_2' },
]
const CREDENTIALS = makeCredentials([
  ['CHATGPT_OAUTH', JSON.stringify(tokenBundle('primary', 'access-primary', 'primary@example.test'))],
  ['CHATGPT_OAUTH_2', JSON.stringify(tokenBundle('secondary', 'access-secondary', 'secondary@example.test'))],
])

// ---------------------------------------------------------------------------
// 2a. ChatGPT failover: no llm-pi-ai edit, retry pinned to the second account
// ---------------------------------------------------------------------------
{
  const dsh = freshDsh('chatgpt-failover')
  const auths = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.endsWith('/backend-api/codex/responses')) {
      const auth = init.headers.authorization
      auths.push(auth)
      if (auth === 'Bearer access-primary') return sseResponse(FAIL_EVENTS)
      if (auth === 'Bearer access-secondary') return sseResponse(successEvents('hello from secondary'))
      return new Response('unexpected token', { status: 401 })
    }
    if (target.endsWith('/backend-api/wham/usage')) return jsonResponse({ plan_type: 'plus', rate_limit: {} })
    return new Response('not found', { status: 404 })
  }
  const host = createChatGptHost({
    dsh,
    accounts: ACCOUNTS,
    credentials: CREDENTIALS,
    failover: { enabled: true, codes: ['QUOTA'], maxHops: 2 },
  })
  try {
    assert.equal(pluginName, 'providerAccounts')
    const options = {
      provider: CHATGPT_PROVIDER,
      model: 'gpt-5.3-codex',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      sessionId: 'session-failover-a',
    }
    const chunks = await collect(host.ctx.llm.stream(options))
    assert.deepEqual(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text), ['hello from secondary'])
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
    assert.deepEqual(auths, ['Bearer access-primary', 'Bearer access-secondary'], 'failover retries with the second account credential')
    assert.equal(host.state.edits, 0, 'native ChatGPT failover never edits llm-pi-ai')
    assert.deepEqual(host.seenRefs, ['CHATGPT_OAUTH', 'CHATGPT_OAUTH_2'], 'adapter resolves the retry account override')
    assert.equal(Object.getOwnPropertySymbols(options).length, 0, 'original options are not mutated')
    host.dispose()
    const ledger = readLedgerFile(dsh)
    const failed = ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH')]
    const healthy = ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH_2')]
    assert.equal(failed.requests, 1, 'failed account records one request')
    assert.equal(failed.failures, 1, 'failed account records one failure')
    assert.equal(failed.switches, 1, 'failed account records one switch')
    assert.equal(failed.lastError.code, 'QUOTA')
    assert.equal(healthy.requests, 1, 'second account records one request')
    assert.equal(healthy.failures, 0, 'second account records no failure')
    assert.equal(healthy.switches, 0, 'second account records no switch')
    assert.equal(healthy.input, 16, 'second account records input excluding cached tokens')
    assert.equal(healthy.output, 5, 'second account records output tokens')
    assert.equal(healthy.cacheRead, 4, 'second account records cached input tokens')
    assert.equal(healthy.models['gpt-5.3-codex'].requests, 1, 'second account records per-model stats')
    assert.ok(healthy.days[Object.keys(healthy.days)[0]].requests === 1, 'second account records a day bucket')
  } finally {
    globalThis.fetch = realFetch
  }
  console.log('ok 2a ChatGPT failover switches to the second account without editing llm-pi-ai')
}

// ---------------------------------------------------------------------------
// 2b. loadBalance + sessionId: failover rebinds the session and later calls stick
// ---------------------------------------------------------------------------
{
  const dsh = freshDsh('chatgpt-balanced')
  resetSessionBindings()
  const auths = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.endsWith('/backend-api/codex/responses')) {
      const auth = init.headers.authorization
      auths.push(auth)
      if (auth === 'Bearer access-primary') return sseResponse(FAIL_EVENTS)
      if (auth === 'Bearer access-secondary') return sseResponse(successEvents('balanced'))
      return new Response('unexpected token', { status: 401 })
    }
    if (target.endsWith('/backend-api/wham/usage')) return jsonResponse({ plan_type: 'plus', rate_limit: {} })
    return new Response('not found', { status: 404 })
  }
  const host = createChatGptHost({
    dsh,
    accounts: ACCOUNTS,
    credentials: CREDENTIALS,
    loadBalance: true,
    failover: { enabled: true, codes: ['QUOTA'], maxHops: 2 },
  })
  try {
    const options = {
      provider: CHATGPT_PROVIDER,
      model: 'gpt-5.3-codex',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      sessionId: 'session-balanced',
    }
    const first = await collect(host.ctx.llm.stream(options))
    assert.deepEqual(first.at(-1), { type: 'finish', reason: { kind: 'stop' } })
    assert.equal(getSessionBinding(CHATGPT_PROVIDER, 'session-balanced'), 'chatgpt-a2', 'failover rebinds the session to the next account')
    assert.deepEqual(auths, ['Bearer access-primary', 'Bearer access-secondary'], 'balanced failover skips the failed bound account')
    assert.equal(host.state.edits, 0, 'balanced failover never edits llm-pi-ai')

    const second = await collect(host.ctx.llm.stream(options))
    assert.deepEqual(second.at(-1), { type: 'finish', reason: { kind: 'stop' } })
    assert.deepEqual(auths, ['Bearer access-primary', 'Bearer access-secondary', 'Bearer access-secondary'], 'a later request in the same session sticks to the rebound account')
    assert.deepEqual(host.seenRefs, ['CHATGPT_OAUTH', 'CHATGPT_OAUTH_2', 'CHATGPT_OAUTH_2'])
    host.dispose()
    const ledger = readLedgerFile(dsh)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH')].requests, 1)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH')].failures, 1)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH')].switches, 1)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH_2')].requests, 2, 'rebound account accounts both successes')
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH_2')].failures, 0)
  } finally {
    globalThis.fetch = realFetch
    resetSessionBindings()
  }
  console.log('ok 2b load-balanced ChatGPT failover rebinds the session and stays sticky')
}

// ---------------------------------------------------------------------------
// 2c. Content already emitted -> no failover; maxHops 0 -> no failover
// ---------------------------------------------------------------------------
{
  const dsh = freshDsh('chatgpt-partial')
  const auths = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.endsWith('/backend-api/codex/responses')) {
      auths.push(init.headers.authorization)
      const body = [
        frame('response.output_item.added', { type: 'response.output_item.added', item: { id: 'msg-partial', type: 'message', role: 'assistant' } }),
        frame('response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg-partial', delta: 'partial' }),
        frame('response.failed', { type: 'response.failed', response: { error: { code: 'QUOTA', message: 'quota mid-stream' } } }),
      ].join('')
      return sseResponse(body)
    }
    if (target.endsWith('/backend-api/wham/usage')) return jsonResponse({ plan_type: 'plus', rate_limit: {} })
    return new Response('not found', { status: 404 })
  }
  const host = createChatGptHost({ dsh, accounts: ACCOUNTS, credentials: CREDENTIALS, failover: { enabled: true, codes: ['QUOTA'], maxHops: 2 } })
  try {
    const chunks = await collect(host.ctx.llm.stream({ provider: CHATGPT_PROVIDER, model: 'gpt-5.3-codex', messages: [], sessionId: 'session-partial' }))
    assert.deepEqual(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text), ['partial'])
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(chunks.at(-1).reason.failure.code, 'QUOTA')
    assert.deepEqual(auths, ['Bearer access-primary'], 'content already emitted prevents a retry')
    assert.deepEqual(host.seenRefs, ['CHATGPT_OAUTH'])
    assert.equal(host.state.edits, 0)
    host.dispose()
    const ledger = readLedgerFile(dsh)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH')].requests, 1)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH')].failures, 1)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH')].switches, 0)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH_2')], undefined, 'no second account attempt after partial output')
  } finally {
    globalThis.fetch = realFetch
  }
  console.log('ok 2c content before the error prevents ChatGPT failover')
}
{
  const dsh = freshDsh('chatgpt-maxhops-zero')
  const auths = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.endsWith('/backend-api/codex/responses')) {
      auths.push(init.headers.authorization)
      return sseResponse(FAIL_EVENTS)
    }
    if (target.endsWith('/backend-api/wham/usage')) return jsonResponse({ plan_type: 'plus', rate_limit: {} })
    return new Response('not found', { status: 404 })
  }
  const host = createChatGptHost({ dsh, accounts: ACCOUNTS, credentials: CREDENTIALS, failover: { enabled: true, codes: ['QUOTA'], maxHops: 0 } })
  try {
    const chunks = await collect(host.ctx.llm.stream({ provider: CHATGPT_PROVIDER, model: 'gpt-5.3-codex', messages: [], sessionId: 'session-zero' }))
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(chunks.at(-1).reason.failure.code, 'QUOTA')
    assert.deepEqual(auths, ['Bearer access-primary'], 'maxHops 0 performs no retry')
    assert.deepEqual(host.seenRefs, ['CHATGPT_OAUTH'])
    assert.equal(host.state.edits, 0)
    host.dispose()
    const ledger = readLedgerFile(dsh)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH')].switches, 0)
    assert.equal(ledger.accounts[usageKey('chatgpt', 'CHATGPT_OAUTH_2')], undefined)
  } finally {
    globalThis.fetch = realFetch
  }
  console.log('ok 2d maxHops 0 prevents ChatGPT failover')
}

// ---------------------------------------------------------------------------
// 3. createUsageLedger instance isolation, atomic save and restart reload
// ---------------------------------------------------------------------------
{
  const dirA = freshDsh('ledger-a')
  const dirB = freshDsh('ledger-b')
  const a = createUsageLedger()
  process.env.DSH_HOME = dirA
  a.load()
  const at = Date.now()
  a.recordAttempt('p', 'R', 'model-a')
  a.recordOutcome('p', 'R', { inputTokens: 5, outputTokens: 2, cacheReadTokens: 1 }, null, true, 'model-a')
  a.setBalance('p::R', { kind: 'demo', ok: true, version: 2, fetchedAt: at, fields: [{ key: 'balance', value: '$1' }], meters: [] })
  assert.equal(a.isDirty(), true, 'new ledger starts dirty after accounting')
  assert.equal(a.save(), true, 'atomic save succeeds')
  assert.equal(a.isDirty(), false, 'save clears the dirty flag')

  const b = createUsageLedger({ env: { DSH_HOME: dirB } })
  b.load()
  b.recordAttempt('p', 'R', 'model-b')
  b.recordOutcome('p', 'R', { inputTokens: 9, outputTokens: 4 }, null, true, 'model-b')
  b.setBalance('p::R', { kind: 'demo', ok: true, version: 2, fetchedAt: at, fields: [], meters: [] })
  assert.equal(b.save(), true, 'second ledger saves to its own DSH_HOME')

  const rowA = a.getState().accounts[usageKey('p', 'R')]
  const rowB = b.getState().accounts[usageKey('p', 'R')]
  assert.equal(rowA.requests, 1)
  assert.deepEqual(Object.keys(rowA.models), ['model-a'])
  assert.equal(rowA.input, 5)
  assert.equal(rowB.requests, 1)
  assert.deepEqual(Object.keys(rowB.models), ['model-b'])
  assert.equal(rowB.input, 9)
  assert.equal(a.getState().balances['p::R'].fields.length, 1)
  assert.equal(b.getState().balances['p::R'].fields.length, 0)

  const fileA = readLedgerFile(dirA)
  const fileB = readLedgerFile(dirB)
  assert.equal(fileA.accounts[usageKey('p', 'R')].requests, 1)
  assert.deepEqual(Object.keys(fileA.accounts[usageKey('p', 'R')].models), ['model-a'])
  assert.equal(fileA.balances['p::R'].kind, 'demo')
  assert.equal(fileB.accounts[usageKey('p', 'R')].requests, 1)
  assert.deepEqual(Object.keys(fileB.accounts[usageKey('p', 'R')].models), ['model-b'])
  assert.deepEqual(readdirSync(join(dirA, 'storages', 'provider-accounts')), ['usage.json'], 'save leaves no temp file behind')
  assert.deepEqual(readdirSync(join(dirB, 'storages', 'provider-accounts')), ['usage.json'], 'second ledger save leaves no temp file behind')

  // Restart against dirA and reload the persisted days/models/balances.
  process.env.DSH_HOME = dirA
  const a2 = createUsageLedger()
  a2.load()
  const reloaded = a2.getState().accounts[usageKey('p', 'R')]
  assert.equal(reloaded.requests, 1)
  assert.equal(reloaded.models['model-a'].requests, 1)
  assert.equal(reloaded.models['model-a'].input, 5)
  const day = Object.keys(reloaded.days)[0]
  assert.equal(reloaded.days[day].models['model-a'].requests, 1)
  assert.equal(a2.getState().balances['p::R'].kind, 'demo')
  assert.equal(a2.getState().balances['p::R'].fields[0].value, '$1')

  // The env is read live when no explicit env was passed.
  process.env.DSH_HOME = dirB
  const dynamic = createUsageLedger()
  assert.equal(dynamic.usageFile(), ledgerPath(dirB), 'usageFile follows a later DSH_HOME change when env was not pinned')
  dynamic.load()
  assert.deepEqual(Object.keys(dynamic.getState().accounts[usageKey('p', 'R')].models), ['model-b'])
  console.log('ok 3 usage ledger instances are isolated, save atomically and reload days/models/balances')
}

// ---------------------------------------------------------------------------
// 4. Retired Gemini cleanup and route surface
// ---------------------------------------------------------------------------
{
  assert.equal(existsSync(new URL('../../plugin/gemini.js', import.meta.url)), false, 'plugin/gemini.js is removed')
  assert.equal(existsSync(new URL('./gemini-test.mjs', import.meta.url)), false, 'gemini-test.mjs is removed')
  const pkg = JSON.parse(readFileSync(new URL('../../plugin/package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.files.includes('gemini.js'), false, 'plugin/package.json files no longer lists gemini.js')
  const config = Config({})
  assert.equal('antigravity' in config, false, 'Config no longer declares antigravity')
  assert.deepEqual([...RETIRED_MODEL_PROVIDERS], ['grok-build', 'antigravity-acp', 'gemini-oauth'], 'retired provider list stays intact')
  const indexSource = readFileSync(new URL('../../plugin/index.js', import.meta.url), 'utf8')
  for (const forbidden of ['./gemini.js', 'GEMINI_ROUTE', 'GEMINI_PROVIDER', 'geminiIdentities', 'activeOAuthRef']) {
    assert.equal(indexSource.includes(forbidden), false, `host index.js has no retired reference: ${forbidden}`)
  }
  assert.equal(indexSource.includes('CHATGPT_PROVIDER], bindChatGptAdapter'), true, 'ChatGPT adapter registration contract stays intact')

  const dsh = freshDsh('routes')
  globalThis.fetch = async () => new Response('not found', { status: 404 })
  const host = createChatGptHost({
    dsh,
    accounts: [{ id: 'go-a1', label: 'Go', ref: 'OPENCODE_GO_API_KEY' }],
    credentials: makeCredentials([['OPENCODE_GO_API_KEY', 'sk-test']]),
    failover: { enabled: false },
    withConnection: true,
  })
  try {
    // createChatGptHost always builds a chatgpt provider; route count is the point here.
    assert.equal(host.routes.size, 10, 'exactly 10 Fetch routes are registered')
    const paths = [...host.routes.keys()]
    assert.equal(paths.some((path) => path.includes('/api/provider-accounts-gemini')), false, 'no Gemini routes are registered')
    for (const suffix of ['/start', '/poll', '/status', '/probe', '/logout']) {
      assert.ok(paths.includes(`/api/provider-accounts-chatgpt${suffix}`), `ChatGPT route ${suffix}`)
    }
    for (const path of [
      '/api/provider-accounts-usage',
      '/api/provider-accounts-in-use',
      '/api/provider-accounts-balance',
      '/api/provider-accounts-test',
      '/api/provider-accounts-model-limits',
    ]) assert.ok(paths.includes(path), `route ${path}`)
    // The usage route keeps its no-store cache header.
    const usageRoute = host.routes.get('/api/provider-accounts-usage')
    assert.equal(usageRoute !== undefined, true)
    const usageResponse = await usageRoute.fetch(new Request('http://127.0.0.1/api/provider-accounts-usage'))
    assert.equal(usageResponse.status, 200)
    assert.equal(usageResponse.headers.get('cache-control'), 'no-store', 'usage response keeps cache-control: no-store')
  } finally {
    host.dispose()
    globalThis.fetch = realFetch
  }
  console.log('ok 4 retired Gemini module/config/routes are gone; 10 routes remain')
}

// ---------------------------------------------------------------------------
// 5. chatgpt.js token refresh single-flight
// ---------------------------------------------------------------------------
{
  const ref = 'CHATGPT_OAUTH_SINGLE_FLIGHT'
  const expired = { ...tokenBundle('single', 'old-access', 'single@example.test'), expiresAt: Date.now() - 1000 }
  const credentials = makeCredentials([[ref, JSON.stringify(expired)]])
  const ctx = { get: (service) => service === 'credentials' ? credentials : undefined }
  let tokenCalls = 0
  globalThis.fetch = async (url) => {
    assert.equal(String(url), 'https://auth.openai.com/oauth/token')
    tokenCalls += 1
    await new Promise((resolve) => setTimeout(resolve, 25))
    return jsonResponse({ access_token: 'new-access', expires_in: 3600 })
  }
  try {
    const pending = [ensureChatGptTokens(ctx, ref), ensureChatGptTokens(ctx, ref)]
    const [first, second] = await Promise.all(pending)
    assert.equal(tokenCalls, 1, 'two concurrent expired-token calls send one refresh request')
    assert.equal(first.accessToken, 'new-access')
    assert.equal(second.accessToken, 'new-access')
    assert.equal((await readChatGptTokens(ctx, ref)).accessToken, 'new-access')
    const settled = await ensureChatGptTokens(ctx, ref)
    assert.equal(settled.accessToken, 'new-access')
    assert.equal(tokenCalls, 1, 'a fresh rotated token skips another refresh')
  } finally {
    globalThis.fetch = realFetch
  }
  console.log('ok 5 concurrent ensureChatGptTokens refreshes once per ref')
}

// Keep the public export surface exercised so a refactor cannot silently drop it.
assert.equal(typeof apply, 'function')
assert.equal(typeof activeAccount, 'function')
assert.equal(typeof currentRouteProfile, 'function')
assert.equal(typeof normalizeModelId, 'function')
assert.equal(typeof modelLimitsFromInfo, 'function')
assert.equal(typeof retireModelProviderEntries, 'function')
assert.equal(MAX_MODELS_PER_ACCOUNT, 64)
assert.equal(CANONICAL_PROVIDER_NAMES.chatgpt, 'ChatGPT Subscription')
assert.equal(normalizeModelId('  m  '), 'm')

try {
  rmSync(ROOT, { recursive: true, force: true })
} catch {}
if (savedDshHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = savedDshHome
for (const key of HOST_ENV_KEYS) {
  if (savedHostEnv[key] === undefined) delete process.env[key]
  else process.env[key] = savedHostEnv[key]
}

console.log('\nALL PHASE 2 HOST CHECKS PASSED')
