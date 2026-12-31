// Phase 5 unit checks: the pure TypeScript client modules import directly in
// Node, and the bundled dist/client.js honors the page module-loader contract.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mockDshPrimitives } from '../helpers/dsh-primitives-mock.mjs'
import {
  PINYIN_INITIAL_CACHE,
  PINYIN_INITIAL_CACHE_MAX,
  compareProviderNames,
  pinyinCacheSize,
  pinyinInitial,
  providerSearchBlob,
  providerSortKey,
  providerSortName,
  resetPinyinCache,
} from '../../src/client/lib/pinyin.ts'
import {
  asString,
  copy,
  cx,
  dayKey,
  dayKeyBefore,
  formatContextK,
  formatTokens,
  gaugeTone,
  messageOf,
  positiveInteger,
  splitMetricUnit,
} from '../../src/client/lib/format.ts'
import { apiRequest, fetchJson, readJsonRoute } from '../../src/client/lib/api.ts'
import { visibleUsageMeters } from '../../src/client/lib/usage.ts'
import {
  USAGE_MODEL_ROWS_VISIBLE,
  accountModelsForWindow,
  accountUsageForWindow,
  partitionModelRows,
  usageCounter,
  usageDayTotals,
  usageTokenCount,
} from '../../src/client/stores/usage-aggregation.ts'
import { createOperations } from '../../src/client/operations/index.ts'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const CLIENT_PATH = fileURLToPath(new URL('../../dist/client.js', import.meta.url))
const CLIENT_TEXT = readFileSync(CLIENT_PATH, 'utf8')
const realRequire = createRequire(import.meta.url)

let passed = 0
const failures = []
async function check(label, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS  ${label}`)
  } catch (error) {
    failures.push({ label, error })
    console.error(`FAIL  ${label}\n${error?.stack ?? error}`)
  }
}

// ------------------------------------------------------------------ pinyin
await check('pinyin module exports cache limit, cache map and sort helpers', () => {
  assert.equal(PINYIN_INITIAL_CACHE_MAX, 512)
  assert.equal(typeof pinyinInitial, 'function')
  resetPinyinCache()
  assert.equal(pinyinCacheSize(), 0)
  assert.equal(PINYIN_INITIAL_CACHE.size, 0)
  assert.equal(typeof providerSortName({ id: 'x', name: 'DeepSeek' }), 'string')
  assert.equal(providerSortName({ id: 'x', name: '  ' }), 'x')
  assert.equal(providerSortName({ id: '', name: '  ' }), '')
  assert.equal(providerSortName(null), '')
})

await check('pinyin cache evicts the oldest entry at 512 distinct characters', () => {
  resetPinyinCache()
  for (let index = 0; index < 512; index += 1) pinyinInitial(String.fromCodePoint(0x4e00 + index))
  assert.equal(pinyinCacheSize(), 512)
  const firstKey = String.fromCodePoint(0x4e00)
  const secondKey = String.fromCodePoint(0x4e01)
  assert.equal(PINYIN_INITIAL_CACHE.keys().next().value, firstKey)
  const overflowKey = String.fromCodePoint(0x4e00 + 512)
  const initial = pinyinInitial(overflowKey)
  assert.equal(initial, 'c', 'pinyinInitial returns the real pinyin initial of the overflow Han character 倀')
  assert.equal(pinyinCacheSize(), 512)
  assert.equal(PINYIN_INITIAL_CACHE.has(firstKey), false)
  assert.equal(PINYIN_INITIAL_CACHE.has(secondKey), true)
  assert.equal(PINYIN_INITIAL_CACHE.has(overflowKey), true)
  assert.equal(pinyinInitial(overflowKey), initial)
  resetPinyinCache()
  assert.equal(pinyinCacheSize(), 0)
})

await check('provider sort keys and search blob normalize names consistently', () => {
  const latin = providerSortKey({ id: 'deepseek', name: 'DeepSeek' })
  assert.deepEqual(latin, { initial: 'd', chinese: false, text: 'DeepSeek' })
  const digit = providerSortKey({ id: 'x', name: '360 AI' })
  assert.equal(digit.initial, '0')
  const chinese = providerSortKey({ id: 'zhipu', name: '智谱' })
  assert.equal(chinese.chinese, true)
  assert.equal(chinese.initial, 'z', 'providerSortKey uses the real pinyin initial of 智')
  assert.equal(pinyinInitial('阿'), 'a', 'pinyinInitial maps the first anchor 阿 to a')
  assert.equal(pinyinInitial('智'), 'z', 'pinyinInitial maps 智 to z')
  assert.equal(pinyinInitial('谱'), 'p', 'pinyinInitial maps 谱 to p')
  assert.equal(pinyinInitial('!'), '{', 'a non-Chinese character before the first anchor falls back to {')
  assert.equal(pinyinInitial('0'), '{', 'a digit before the first anchor falls back to {')
  const other = providerSortKey({ id: 'x', name: '---' })
  assert.equal(other.initial, '{')
  const providers = [
    { id: 'zhipu', name: '智谱' },
    { id: 'deepseek', name: 'DeepSeek' },
    { id: 'anthropic', name: 'Anthropic' },
  ]
  const sorted = [...providers].sort(compareProviderNames).map((provider) => provider.id)
  assert.deepEqual(sorted.slice(0, 2), ['anthropic', 'deepseek'])
  assert.equal(sorted[2], 'zhipu')
  const blob = providerSearchBlob({ id: 'OpenCode-Go', name: 'OpenCode Go' })
  assert.equal(blob.includes('opencode-go'), true)
  assert.equal(blob.includes('opencode go'), true)
  assert.equal(blob, blob.toLowerCase())
})

// ------------------------------------------------------------------ format
await check('format helpers return expected typed values', () => {
  assert.equal(cx('a', '', null, undefined, 'b'), 'a b')
  assert.equal(asString('x'), 'x')
  assert.equal(asString(1), undefined)
  assert.equal(positiveInteger(3), 3)
  assert.equal(positiveInteger(0), undefined)
  assert.equal(positiveInteger(2.5), undefined)
  assert.equal(positiveInteger('3'), undefined)
  assert.equal(messageOf(new Error('boom')), 'boom')
  assert.equal(messageOf('raw'), 'raw')
  assert.equal(copy('Key accepted · {count} models', { count: 3 }), 'Key accepted · 3 models')
  assert.equal(copy('A {missing} B', { other: 1 }), 'A {missing} B')
  assert.equal(formatContextK(128000), '128K')
  assert.equal(formatContextK(131072), '128K')
  assert.equal(formatContextK(262144), '256K')
  assert.equal(formatContextK(1000000), '1M')
  assert.equal(formatContextK(0), undefined)
  assert.equal(formatContextK('128000'), undefined)
  assert.deepEqual(splitMetricUnit('12.5K'), { number: '12.5', unit: 'K' })
  assert.deepEqual(splitMetricUnit('1,234'), { number: '1,234', unit: '' })
  assert.equal(formatTokens(0), '0')
  assert.equal(formatTokens(9999), new Intl.NumberFormat(undefined).format(9999), 'below ten thousand uses the grouped integer format')
  assert.equal(formatTokens(12345), new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(12345), 'ten thousand and above uses the compact one-decimal format')
  assert.equal(gaugeTone(10), 'ok')
  assert.equal(gaugeTone(70), 'warn')
  assert.equal(gaugeTone(90), 'danger')
  assert.equal(gaugeTone(10, 'rate-limited'), 'danger')
})

await check('day keys use local calendar dates', () => {
  const at = new Date(2026, 4, 15, 12, 0, 0).getTime()
  assert.equal(dayKey(at), '2026-05-15')
  assert.equal(dayKeyBefore(at, 0), '2026-05-15')
  assert.equal(dayKeyBefore(at, 1), '2026-05-14')
  assert.equal(dayKeyBefore(at, 7), '2026-05-08')
})

// --------------------------------------------------------------------- api
const originalFetch = globalThis.fetch
const fetchCalls = []
const jsonResponse = (status, payload) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => payload,
})
function installFetch(handler) {
  fetchCalls.length = 0
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url, init })
    return handler(url, init)
  }
}

await check('apiRequest adds same-origin credentials, accept and JSON content type', async () => {
  try {
    installFetch(async () => jsonResponse(200, { ok: true }))
    const response = await apiRequest('/api/demo', { method: 'POST', body: '{"a":1}', headers: { 'x-test': '1' } })
    assert.equal(response.status, 200)
    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0].url, '/api/demo')
    const init = fetchCalls[0].init
    assert.equal(init.method, 'POST')
    assert.equal(init.body, '{"a":1}')
    assert.equal(init.credentials, 'same-origin')
    assert.deepEqual(init.headers, { accept: 'application/json', 'content-type': 'application/json', 'x-test': '1' })

    installFetch(async () => jsonResponse(200, {}))
    await apiRequest('/api/get', { headers: { accept: 'text/plain' } })
    const getInit = fetchCalls[0].init
    assert.equal(getInit.method, undefined)
    assert.equal(getInit.credentials, 'same-origin')
    assert.deepEqual(getInit.headers, { accept: 'text/plain' })
    assert.equal('content-type' in getInit.headers, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('fetchJson classifies success, HTTP errors, non-JSON bodies and network rejection', async () => {
  try {
    installFetch(async () => jsonResponse(200, { ok: true, value: 7 }))
    assert.deepEqual(await fetchJson('/api/ok'), { ok: true, status: 200, body: { ok: true, value: 7 } })

    installFetch(async () => jsonResponse(409, { error: 'revision conflict' }))
    assert.deepEqual(await fetchJson('/api/conflict'), { ok: false, status: 409, error: 'revision conflict', body: { error: 'revision conflict' } })

    installFetch(async () => jsonResponse(500, { detail: 'x' }))
    assert.deepEqual(await fetchJson('/api/500'), { ok: false, status: 500, error: 'HTTP 500', body: { detail: 'x' } })

    installFetch(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token') } }))
    assert.deepEqual(await fetchJson('/api/html'), { ok: false, status: 200, error: 'the route did not answer with JSON' })

    installFetch(async () => { throw new Error('offline') })
    assert.deepEqual(await fetchJson('/api/offline'), { ok: false, status: 0, error: 'offline' })

    const requested = fetchCalls[0]
    assert.equal(requested.url, '/api/offline')
  } finally {
    globalThis.fetch = originalFetch
  }
})

await check('readJsonRoute classifies 404, HTTP failures, bodies, network errors and success', async () => {
  try {
    installFetch(async () => ({ ok: false, status: 404, json: async () => ({}) }))
    assert.deepEqual(await readJsonRoute('/api/missing'), { kind: 'unsupported' })

    installFetch(async () => ({ ok: false, status: 503, json: async () => ({}) }))
    assert.deepEqual(await readJsonRoute('/api/busy'), { kind: 'http', status: 503 })

    installFetch(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json') } }))
    assert.deepEqual(await readJsonRoute('/api/html'), { kind: 'body' })

    installFetch(async () => { throw new Error('offline') })
    assert.deepEqual(await readJsonRoute('/api/offline'), { kind: 'network', message: 'offline' })

    installFetch(async () => jsonResponse(200, { hello: 'world' }))
    assert.deepEqual(await readJsonRoute('/api/good'), { kind: 'ok', body: { hello: 'world' } })
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ------------------------------------------------------- usage aggregation
const AT = new Date(2026, 4, 15, 12, 0, 0).getTime()
const todayKey = dayKey(AT)
const yesterdayKey = dayKeyBefore(AT, 1)
const outsideKey = dayKeyBefore(AT, 7)

const usageAccount = {
  input: 1000,
  output: 200,
  cacheRead: 100,
  cacheWrite: 50,
  requests: 10,
  failures: 1,
  models: {
    'b-tie': { input: 50, output: 50, requests: 1 },
    'a-tie': { input: 60, output: 40, requests: 1 },
    'high-req': { input: 50, output: 50, requests: 5 },
    big: { input: 200, output: 100, requests: 1 },
  },
  days: {
    [todayKey]: {
      input: 100, output: 20, cacheRead: 30, cacheWrite: 10, requests: 2, failures: 1,
      models: {
        'model-a': { input: 100, output: 20, cacheRead: 30, cacheWrite: 10, requests: 2, failures: 1 },
        'model-b': { input: 10, output: 5, requests: 1 },
        'model-zero': { input: 0, output: 0, requests: 0, failures: 0 },
      },
    },
    [yesterdayKey]: {
      input: 200, output: 40, cacheRead: 5, cacheWrite: 0, requests: 3, failures: 0,
      models: {
        'model-a': { input: 50, output: 10, requests: 1 },
        'model-c': { input: 10, output: 0, requests: 1, failures: 2 },
      },
    },
    [outsideKey]: {
      input: 900, output: 300, cacheRead: 40, cacheWrite: 2, requests: 9, failures: 9,
      models: { 'model-outside': { input: 900, output: 300, requests: 9 } },
    },
  },
}

await check('usageDayTotals follows the disjoint token contract', () => {
  const totals = usageDayTotals({ input: 100, output: 20, cacheRead: 30, cacheWrite: 10, requests: 2, failures: 1 })
  assert.deepEqual(totals, {
    input: 140, uncachedInput: 100, output: 20, tokens: 160, requests: 2, failures: 1, cacheRead: 30, cacheWrite: 10,
  })
  assert.equal(totals.tokens, totals.input + totals.output)
  assert.equal(totals.input, totals.uncachedInput + totals.cacheRead + totals.cacheWrite)
  assert.equal(usageDayTotals({ input: -5, output: 3.9, cacheRead: Number.NaN, requests: 2 }).input, 0)
  assert.equal(usageTokenCount(3.9), 3)
  assert.equal(usageCounter(Number.POSITIVE_INFINITY), 0)
  assert.equal(usageCounter('4'), 0)
})

await check('accountUsageForWindow computes today, 7d and all totals from the same buckets', () => {
  const today = accountUsageForWindow(usageAccount, AT, 'today')
  assert.deepEqual(today, {
    input: 140, uncachedInput: 100, output: 20, tokens: 160, requests: 2, failures: 1, cacheRead: 30, cacheWrite: 10,
  })
  const week = accountUsageForWindow(usageAccount, AT, '7d')
  assert.deepEqual(week, {
    input: 345, uncachedInput: 300, output: 60, tokens: 405, requests: 5, failures: 1, cacheRead: 35, cacheWrite: 10,
  })
  const all = accountUsageForWindow(usageAccount, AT, 'all')
  assert.deepEqual(all, {
    input: 1150, uncachedInput: 1000, output: 200, tokens: 1350, requests: 10, failures: 1, cacheRead: 100, cacheWrite: 50,
  })
  assert.deepEqual(accountUsageForWindow(usageAccount, AT, 'bogus-window'), today)
  assert.equal(accountUsageForWindow(null, AT, 'today').tokens, 0)
})

await check('accountModelsForWindow filters windows, drops all-zero rows and sorts deterministically', () => {
  const today = accountModelsForWindow(usageAccount, AT, 'today')
  assert.deepEqual(today.map((row) => row.model), ['model-a', 'model-b'])
  const modelA = today[0]
  assert.equal(modelA.input, 140)
  assert.equal(modelA.uncachedInput, 100)
  assert.equal(modelA.tokens, 160)
  assert.equal(modelA.cacheRead, 30)
  assert.equal(modelA.cacheWrite, 10)
  assert.equal(modelA.requests, 2)
  assert.equal(modelA.failures, 1)

  const week = accountModelsForWindow(usageAccount, AT, '7d')
  assert.deepEqual(week.map((row) => [row.model, row.tokens, row.requests]), [
    ['model-a', 220, 3],
    ['model-b', 15, 1],
    ['model-c', 10, 1],
  ])
  assert.equal(week.some((row) => row.model === 'model-outside'), false)
  assert.equal(week.some((row) => row.model === 'model-zero'), false)

  const all = accountModelsForWindow(usageAccount, AT, 'all')
  assert.deepEqual(all.map((row) => row.model), ['big', 'high-req', 'a-tie', 'b-tie'])
  assert.deepEqual(all.map((row) => row.tokens), [300, 100, 100, 100])
  assert.deepEqual(all.map((row) => row.requests), [1, 5, 1, 1])
  assert.equal(accountModelsForWindow(null, AT, '7d').length, 0)
})

await check('partitionModelRows folds rows after the visible limit', () => {
  assert.equal(USAGE_MODEL_ROWS_VISIBLE, 6)
  const rows = Array.from({ length: 8 }, (_, index) => ({ model: `m${index}`, tokens: 8 - index, requests: 1, failures: 0, input: 0, uncachedInput: 0, output: 0, cacheRead: 0, cacheWrite: 0 }))
  const folded = partitionModelRows(rows)
  assert.equal(folded.visible.length, 6)
  assert.equal(folded.rest.length, 2)
  assert.deepEqual(folded.rest.map((row) => row.model), ['m6', 'm7'])
  const small = partitionModelRows(rows, 2)
  assert.deepEqual([small.visible.length, small.rest.length], [2, 6])
  const none = partitionModelRows(rows, 0)
  assert.deepEqual([none.visible.length, none.rest.length], [0, 8])
  const negative = partitionModelRows(rows, -3)
  assert.deepEqual([negative.visible.length, negative.rest.length], [0, 8])
})

// ------------------------------------------------- visible usage meters
const meterPast = new Date(AT - 86_400_000).toISOString()
const meterFuture = new Date(AT + 3 * 86_400_000).toISOString()

await check('visibleUsageMeters rolls an expired window of a fresh reading to an empty 0% bucket', () => {
  const expired = { id: 'weekly', percent: 87, usedUSD: 3, limitUSD: 10, resetsAt: meterPast, status: 'rate-limited' }
  const fresh = { id: 'monthly', percent: 21, usedUSD: 1, limitUSD: 20, resetsAt: meterFuture, status: 'ok' }
  const meters = visibleUsageMeters({ ok: true, stale: false, meters: [expired, fresh] }, AT)
  assert.equal(meters.length, 2)
  assert.deepEqual(meters[0], { ...expired, percent: 0, usedUSD: undefined, status: 'ok', resetsAt: '' })
  assert.deepEqual(meters[1], fresh)
  assert.equal(expired.percent, 87, 'the stored meter is not mutated')
})

await check('visibleUsageMeters drops every expired window of a stale reading', () => {
  const reading = {
    ok: false,
    stale: true,
    meters: [
      { id: 'fiveHour', percent: 4, resetsAt: new Date(AT - 3_600_000).toISOString(), status: 'ok' },
      { id: 'weekly', percent: 21, resetsAt: new Date(AT - 1_000).toISOString(), status: 'ok' },
    ],
  }
  assert.deepEqual(visibleUsageMeters(reading, AT), [])
})

await check('visibleUsageMeters keeps only unexpired windows of a stale reading unchanged', () => {
  const expired = { id: 'fiveHour', percent: 4, resetsAt: new Date(AT - 1_000).toISOString(), status: 'ok' }
  const weekly = { id: 'weekly', percent: 21, usedUSD: 0, limitUSD: 30, resetsAt: new Date(AT + 3 * 86_400_000).toISOString(), status: 'ok' }
  const monthly = { id: 'monthly', percent: 100, usedUSD: 40, limitUSD: 60, resetsAt: new Date(AT + 20 * 86_400_000).toISOString(), status: 'rate-limited' }
  const meters = visibleUsageMeters({ ok: false, stale: true, meters: [expired, weekly, monthly] }, AT)
  assert.deepEqual(meters, [weekly, monthly])
  assert.equal(meters[0].percent, 21, 'unexpired percent is unchanged')
  assert.equal(meters[0].status, 'ok', 'unexpired status is unchanged')
  assert.equal(meters[1].percent, 100, 'a throttled unexpired window keeps its percent')
  assert.equal(meters[1].status, 'rate-limited', 'a throttled unexpired window keeps its status')
})

await check('visibleUsageMeters hides a failed reading that is not marked stale', () => {
  const reading = {
    ok: false,
    stale: false,
    meters: [{ id: 'weekly', percent: 5, resetsAt: meterFuture, status: 'ok' }],
  }
  assert.deepEqual(visibleUsageMeters(reading, AT), [])
  assert.deepEqual(visibleUsageMeters({ ok: false, meters: [{ id: 'weekly', percent: 5, resetsAt: meterFuture, status: 'ok' }] }, AT), [])
})

// ------------------------------------------------------------ operations t()
const makeReadCtx = (catalogResult) => ({
  remote: {
    settings: {
      describe: async () => ({
        ok: true,
        value: {
          writable: true,
          namespaces: [
            { ns: 'provider-accounts', revision: 3, value: { providers: [], failover: {}, compaction: {} } },
            { ns: 'llm-pi-ai', revision: 4, value: { providers: {} } },
          ],
        },
      }),
      mutate: async () => ({ ok: false, error: { code: 'x', message: 'unused' } }),
    },
    credentials: { describe: async () => ({ ok: true, value: {} }), set: async () => ({ ok: true }), unset: async () => ({ ok: true }) },
    llm: { listConfigurableProviders: async () => ({ ok: true, value: [] }), discoverModels: async () => ({ ok: true, value: [] }) },
    models: { catalog: async () => catalogResult },
  },
})

await check('createOperations.read uses the injected t for compactionCatalogFailed', async () => {
  const snapshot = () => ({ revisions: {} })
  const translated = await createOperations(makeReadCtx({ ok: false }), snapshot, (key) => `T(${key})`).read()
  assert.equal(translated.ok, true)
  assert.equal(translated.modelCatalogError, 'T(compactionCatalogFailed)')
  assert.deepEqual(translated.modelCatalog, [])

  const identity = await createOperations(makeReadCtx({ ok: false }), snapshot).read()
  assert.equal(identity.ok, true)
  assert.equal(identity.modelCatalogError, 'compactionCatalogFailed')

  const explicit = await createOperations(makeReadCtx({ ok: false, error: { message: 'catalog down' } }), snapshot).read()
  assert.equal(explicit.modelCatalogError, 'catalog down')

  const groups = await createOperations(makeReadCtx({
    ok: true,
    value: { groups: [{ id: 'g1', name: 'Group 1', models: [{ id: 'm1' }, { id: 'm2', name: 'Model 2' }] }, { id: 'empty', models: [] }] },
  }), snapshot).read()
  assert.equal(groups.modelCatalogError, null)
  assert.deepEqual(groups.modelCatalog, [{ id: 'g1', name: 'Group 1', models: [{ id: 'm1', name: 'm1' }, { id: 'm2', name: 'Model 2' }] }])
})

await check('createOperations.testKey returns the rejected-key message through injected t', async () => {
  try {
    installFetch(async () => jsonResponse(200, { ok: false }))
    const ops = createOperations(makeReadCtx({ ok: true, value: {} }), () => ({ revisions: {} }), (key) => `T(${key})`)
    const rejected = await ops.testKey({ providerId: 'deepseek', ref: 'DEEPSEEK_API_KEY' })
    assert.deepEqual(rejected, { kind: 'invalid', message: 'T(testKeyRejected)' })
    assert.equal(fetchCalls[0].url, '/api/provider-accounts-test')
    assert.equal(fetchCalls[0].init.method, 'POST')
    assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { providerId: 'deepseek', ref: 'DEEPSEEK_API_KEY' })

    const identityOps = createOperations(makeReadCtx({ ok: true, value: {} }), () => ({ revisions: {} }))
    assert.deepEqual(await identityOps.testKey({ providerId: 'deepseek' }), { kind: 'invalid', message: 'testKeyRejected' })

    installFetch(async () => jsonResponse(200, { ok: false, error: 'bad key from host' }))
    assert.deepEqual(await ops.testKey({ providerId: 'deepseek' }), { kind: 'invalid', message: 'bad key from host' })

    installFetch(async () => jsonResponse(200, { ok: true }))
    assert.deepEqual(await ops.testKey({ providerId: 'deepseek' }), { kind: 'valid' })

    installFetch(async () => jsonResponse(200, { supported: false }))
    assert.deepEqual(await ops.testKey({ providerId: 'deepseek' }), { kind: 'unsupported' })

    installFetch(async () => { throw new Error('offline') })
    assert.deepEqual(await ops.testKey({ providerId: 'deepseek' }), { kind: 'failed', message: 'offline' })
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ----------------------------------------------------------- built bundle
await check('dist/client.js carries the module loader wrapper and only allowed externals', () => {
  assert.equal(CLIENT_TEXT.includes('window.__ModuleLoader__.load({'), true)
  assert.equal(CLIENT_TEXT.includes("id: '@sirnple/dsh-provider-hub'"), true)
  assert.equal(CLIENT_TEXT.includes('factory(require)'), true)
  assert.equal(CLIENT_TEXT.includes('const module = { exports: {} }'), true)
  assert.equal(CLIENT_TEXT.includes('const exports = module.exports'), true)
  assert.equal(CLIENT_TEXT.includes('return { inject: module.exports.inject, apply: module.exports.apply }'), true)
  assert.equal(CLIENT_TEXT.trimEnd().endsWith('})'), true)

  const literalRequires = new Set([...CLIENT_TEXT.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]))
  assert.deepEqual([...literalRequires].sort(), [
    '@deepseek-ai/dsh-client-ui-primitives',
    'react',
    'react-dom',
  ])
  assert.equal(/require\(\s*["']\./.test(CLIENT_TEXT), false, 'no relative require may appear in the bundle')
  assert.equal(/^\s*(?:import|export)\s.+from\s+["']/m.test(CLIENT_TEXT), false, 'no ESM import/export statements may remain')
  assert.equal(CLIENT_TEXT.includes('__require('), false, 'no dynamic require helper calls')
  assert.equal(/__toESM\(require\("react-dom"\)/.test(CLIENT_TEXT), false, 'react-dom must stay inside the guarded IIFE')
  assert.match(CLIENT_TEXT, /try\s*\{\s*const module2 = require\("react-dom"\)/)
  const guarded = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('var reactDom = (() => {'), CLIENT_TEXT.indexOf('})();', CLIENT_TEXT.indexOf('var reactDom = (() => {')) + 5)
  assert.equal(guarded.includes('try {'), true)
  assert.equal(guarded.includes('catch {'), true)
  assert.equal(guarded.includes('return void 0'), true)
  assert.equal(guarded.includes('require("react-dom")'), true)
})

await check('dist/client.js omits retired Gemini and dead legacy client code', () => {
  for (const marker of [
    'function AccountRow', 'function ProviderCard', 'function EmptyState', 'MODEL_LIMITS_URL',
    'GEMINI_URL', 'GEMINI_PROVIDER', 'GEMINI_REF', 'geminiAccount', 'geminiOauthExplain', 'geminiLoginFailed',
    '/api/provider-accounts-gemini', 'ensureGeminiProvider', 'loadChatGpt()', 'loadGemini()',
    'usageSlice', 'usageData', 'importDetected', 'onAction(', 'function GeminiAccountDialog', 'provider-accounts-gemini',
  ]) {
    assert.equal(CLIENT_TEXT.includes(marker), false, `retired marker still present: ${marker}`)
  }
  for (const marker of ['function AgentProvidersCard', 'function AgentAccountsManager', 'data-agent-provider-section', 'data-agent-provider-catalog', 'data-agent-provider-test', 'data-provider-hub']) {
    assert.equal(CLIENT_TEXT.includes(marker), true, `expected marker missing: ${marker}`)
  }
})

await check('bundled factory runs without react-dom and returns the plugin faces', () => {
  let definition
  const fakeWindow = { __ModuleLoader__: { load(def) { definition = def } } }
  new Function('window', CLIENT_TEXT)(fakeWindow)
  assert.notEqual(definition, undefined)
  assert.equal(definition.id, '@sirnple/dsh-provider-hub')
  assert.equal(typeof definition.factory, 'function')

  const React = realRequire('react')
  const primitives = mockDshPrimitives(React)
  const requested = []
  const requireMock = (name) => {
    requested.push(name)
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    if (name === 'react-dom') throw new Error('react-dom is not registered in this page')
    throw new Error(`unexpected external: ${name}`)
  }
  const faces = definition.factory(requireMock)
  assert.deepEqual(requested, ['react', '@deepseek-ai/dsh-client-ui-primitives', 'react-dom'])
  assert.equal(typeof faces, 'object')
  assert.deepEqual(faces.inject, ['slots', 'locale', 'remote', 'remote.settings', 'remote.credentials', 'remote.llm', 'remote.models'])
  assert.equal(typeof faces.apply, 'function')
  assert.equal(faces.apply.length, 1)
})

await check('bundled factory also loads when react-dom exposes createPortal', () => {
  let definition
  new Function('window', CLIENT_TEXT)({ __ModuleLoader__: { load(def) { definition = def } } })
  const React = realRequire('react')
  const primitives = mockDshPrimitives(React)
  const portalStub = { createPortal: (children) => children }
  const requireMock = (name) => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    if (name === 'react-dom') return portalStub
    throw new Error(`unexpected external: ${name}`)
  }
  const faces = definition.factory(requireMock)
  assert.equal(typeof faces.apply, 'function')
  assert.equal(faces.inject.length, 7)
})

await check('every modular client source file exists', () => {
  const expected = [
    'src/client/index.ts', 'src/client/types.ts', 'src/client/constants.ts',
    'src/client/assets/glyphs.tsx', 'src/client/assets/logos.ts', 'src/client/components/shared.tsx',
    'src/client/features/agents/AgentClientPanel.tsx', 'src/client/features/agents/AgentProvidersCard.tsx',
    'src/client/features/agents/ExternalAgentAccountsDialog.tsx', 'src/client/features/agents/ExternalAgentAddBoxes.tsx',
    'src/client/features/agents/ExternalAgentProvidersList.tsx', 'src/client/features/agents/GoogleAiPlanCard.tsx',
    'src/client/features/providers/AccountDialogs.tsx', 'src/client/features/providers/AddProviderDialog.tsx',
    'src/client/features/providers/CompactionCard.tsx', 'src/client/features/providers/EditProviderDialog.tsx',
    'src/client/features/providers/FailoverCard.tsx', 'src/client/features/providers/ModelAccountsDialog.tsx',
    'src/client/features/providers/ProviderAccountsSection.tsx',
    'src/client/features/usage/CompactMeter.tsx', 'src/client/features/usage/CompactRow.tsx',
    'src/client/features/usage/CompactSpark.tsx', 'src/client/features/usage/HoverDetails.tsx',
    'src/client/features/usage/UsageSection.tsx',
    'src/client/lib/api.ts', 'src/client/lib/compaction.ts', 'src/client/lib/format.ts', 'src/client/lib/models.ts',
    'src/client/lib/pinyin.ts', 'src/client/lib/providers.ts', 'src/client/lib/react-env.ts', 'src/client/lib/schema.ts',
    'src/client/lib/storage.ts', 'src/client/lib/usage.ts',
    'src/client/locales/en.ts', 'src/client/locales/zh.ts',
    'src/client/operations/index.ts',
    'src/client/stores/accounts-store.ts', 'src/client/stores/agents-store.ts',
    'src/client/stores/usage-aggregation.ts', 'src/client/stores/usage-store.ts',
    'src/client/styles/index.ts',
  ]
  for (const relativePath of expected) {
    assert.equal(existsSync(`${REPO_ROOT}${relativePath}`), true, `missing source file: ${relativePath}`)
  }
})

console.log(`\nphase5 client checks: ${passed}/${passed + failures.length} passed`)
if (failures.length > 0) {
  for (const failure of failures) console.log(` - ${failure.label}`)
  console.log(`PHASE5 CLIENT FAILED (${failures.length})`)
  process.exit(1)
}
console.log('PHASE5 CLIENT OK')
