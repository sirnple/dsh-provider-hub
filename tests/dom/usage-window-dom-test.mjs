// DOM regression for the Session usage panel's time-window picker
// (Today / 7d / All): cross-day totals, hover details, persistence, zero states
// and sparse day buckets. Self-contained: only dist/client.js is loaded.
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from '../helpers/dsh-primitives-mock.mjs'
import {
  PINYIN_INITIAL_CACHE,
  PINYIN_INITIAL_CACHE_MAX,
  pinyinCacheSize,
  pinyinInitial,
  resetPinyinCache,
} from '../../src/client/lib/pinyin.ts'

const CLIENT = fileURLToPath(new URL('../../dist/client.js', import.meta.url))
const WINDOW_KEY = 'dsh-provider-hub:usage-window'
const USAGE = '/api/provider-accounts-usage'

const failures = []
let checks = 0
const check = (ok, label, detail) => {
  checks += 1
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${detail}`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : ` -> ${detail}`}`)
}

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:55100/' })
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) {
  if (window[key] === undefined) continue
  try { globalThis[key] = window[key] } catch { /* read-only globals */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = window
const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { act } = require('react-dom/test-utils')

const NOW = Date.now()
const day = (at = NOW) => {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const dayBefore = (offset) => {
  const date = new Date(NOW)
  date.setDate(date.getDate() - offset)
  return day(date.getTime())
}

const PROVIDER = { id: 'acme', name: 'Acme Cloud', catalog: true, activeRef: 'ACME_KEY' }
const BASE_ACCOUNT = {
  providerId: 'acme', providerName: 'Acme Cloud', ref: 'ACME_KEY', label: 'Primary', active: true,
  requests: 0, failures: 0, switches: 0, input: 0, output: 0,
  cacheRead: 0, cacheWrite: 0, reasoning: 0, lastUsedAt: NOW - 60_000, lastError: null,
}
function account(label, days, totals = {}) {
  const value = {
    ...BASE_ACCOUNT,
    label,
    ref: `ACME_${label.toUpperCase().replace(/[^a-z0-9]+/gi, '_')}_KEY`,
    requests: totals.requests ?? 0,
    failures: totals.failures ?? 0,
    input: totals.input ?? 0,
    output: totals.output ?? 0,
    cacheRead: totals.cacheRead ?? 0,
    cacheWrite: totals.cacheWrite ?? 0,
    days,
  }
  if (totals.models !== undefined) value.models = totals.models
  return value
}
function snapshot(accounts) {
  return { updatedAt: NOW - 60_000, providers: [PROVIDER], accounts, balances: {} }
}

const fetchCalls = []
let usageBody = snapshot([])
globalThis.fetch = async (url, init) => {
  const call = { url: String(url), method: init?.method ?? 'GET', credentials: init?.credentials, at: Date.now() }
  fetchCalls.push(call)
  const body = structuredClone(usageBody)
  return {
    ok: true,
    status: 200,
    json: async () => structuredClone(body),
    text: async () => JSON.stringify(body),
  }
}

const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
globalThis.setInterval = (fn, ms, ...rest) => realSetInterval(fn, ms, ...rest)
globalThis.clearInterval = (id) => realClearInterval(id)

let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?t=${Date.now()}`)

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const flush = async (rounds = 12) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await tick() }) }

function makeRemote() {
  const view = (ns, value, revision) => ({ ns, autoGenerate: false, schema: { type: 'object' }, applies: 'live', revision, secrets: [], value })
  return {
    settings: {
      describe: async () => ({
        ok: true,
        value: {
          writable: true,
          hasDocument: true,
          namespaces: [
            view('provider-accounts', { providers: [], failover: { enabled: true, codes: [], maxHops: 2 } }, 1),
            view('llm-pi-ai', { providers: {} }, 2),
          ],
        },
      }),
      mutate: async () => ({ ok: true, value: view('provider-accounts', {}, 2) }),
    },
    credentials: {
      describe: async () => ({ ok: true, value: {} }),
      set: async () => ({ ok: true, value: undefined }),
      unset: async () => ({ ok: true, value: undefined }),
    },
    llm: {
      discoverModels: async () => ({ ok: true, value: [] }),
      listConfigurableProviders: async () => ({ ok: true, value: [] }),
    },
    $on: () => () => {},
  }
}

function setup(locale = 'en') {
  const registrations = []
  const dicts = {}
  const disposers = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    on() { return () => {} },
    inject(deps, callback) { const value = callback(this); return () => { if (typeof value === 'function') value() } },
    get() { return undefined },
    logger: { info() {}, warn() {}, error() {} },
    slots: {
      inject(slot, callback) { const dispose = callback(); if (typeof dispose === 'function') disposers.push(dispose); return () => {} },
      register(declaration, component) { registrations.push({ declaration, component }); return () => {} },
    },
    locale: {
      register(ns, dictionaries) { dicts[ns] = dictionaries },
      bind(ns) {
        return (key, vars) => {
          let text = dicts[ns]?.[locale]?.[key] ?? key
          if (vars !== undefined) for (const [name, value] of Object.entries(vars)) text = String(text).replaceAll(`{${name}}`, String(value))
          return text
        }
      },
    },
    remote: makeRemote(),
  }
  definition.factory((name) => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return mockDshPrimitives(React)
    throw new Error(`unexpected module: ${name}`)
  }).apply(ctx)
  return { registrations, dicts, disposers }
}

let mountCount = 0
async function mount(locale = 'zh') {
  mountCount += 1
  globalThis.__dshHoverCards = []
  const { registrations, dicts } = setup(locale)
  const registration = registrations.find((entry) => entry.declaration?.id === 'provider-usage')
  if (registration === undefined) throw new Error('provider-usage registration not found')
  const host = window.document.createElement('div')
  host.setAttribute('data-usage-window-host', String(mountCount))
  window.document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  const props = registration.declaration.inject()
  await act(async () => { root.render(React.createElement(registration.component, props)) })
  await flush(14)
  return {
    registration,
    dicts,
    registrations,
    host,
    container: host,
    text: () => host.textContent ?? '',
    unmount: async () => {
      await act(async () => { root.unmount() })
      host.remove()
    },
  }
}

const WINDOW_IDS = ['today', '7d', 'all']
const KINDS = ['tokens', 'input', 'output', 'requests', 'failures']

function localeCopy(locale) {
  return locale === 'zh'
    ? {
      pickerLabel: '用量时间窗口',
      buttons: { today: '今日', '7d': '近 7 天', all: '累计' },
      captionSuffix: { today: '', '7d': '近 7 天', all: '累计' },
      detailLabels: ['总 Token 数', '输入 Token 数', '输出 Token 数', '请求数', '失败次数'],
      cacheReadLabel: '缓存读取',
      cacheWriteLabel: '缓存写入',
      uncachedInputLabel: '未缓存输入',
      aria(windowId, values) {
        const [tokens, input, output, requests, failures] = values
        if (windowId === 'today') return [`今日 tokens 总量：${tokens}`, `今日输入 tokens：${input}`, `今日输出 tokens：${output}`, `今日请求：${requests}`, `今日失败：${failures}`]
        if (windowId === '7d') return [`近 7 天 tokens 总量：${tokens}`, `近 7 天输入 tokens：${input}`, `近 7 天输出 tokens：${output}`, `近 7 天请求：${requests}`, `近 7 天失败：${failures}`]
        return [`累计 tokens 总量：${tokens}`, `累计输入 tokens：${input}`, `累计输出 tokens：${output}`, `累计请求：${requests}`, `累计失败：${failures}`]
      },
    }
    : {
      pickerLabel: 'Usage time window',
      buttons: { today: 'Today', '7d': '7d', all: 'All' },
      captionSuffix: { today: '', '7d': '7d', all: 'All' },
      detailLabels: ['Total tokens', 'Input tokens', 'Output tokens', 'Requests', 'Failures'],
      cacheReadLabel: 'Cache read',
      cacheWriteLabel: 'Cache write',
      uncachedInputLabel: 'Uncached input',
      aria(windowId, values) {
        const [tokens, input, output, requests, failures] = values
        if (windowId === 'today') return [`Total tokens today: ${tokens}`, `Input tokens today: ${input}`, `Output tokens today: ${output}`, `Requests today: ${requests}`, `Failures today: ${failures}`]
        if (windowId === '7d') return [`Total tokens in the last 7 days: ${tokens}`, `Input tokens in the last 7 days: ${input}`, `Output tokens in the last 7 days: ${output}`, `Requests in the last 7 days: ${requests}`, `Failures in the last 7 days: ${failures}`]
        return [`All-time total tokens: ${tokens}`, `All-time input tokens: ${input}`, `All-time output tokens: ${output}`, `All-time requests: ${requests}`, `All-time failures: ${failures}`]
      },
    }
}

function metricsOf(page) {
  return [...page.container.querySelectorAll('.pu-row .pu-metric')]
}
function formatModelRowValue(locale, tokens, requests) {
  return `${formatTokensForLabel(tokens)} · ${new Intl.NumberFormat(undefined).format(requests)} ${locale === 'zh' ? '次' : 'req'}`
}
function otherModelsLabel(locale, count) {
  return locale === 'zh' ? `其他模型（${count}）` : `Other models (${count})`
}
function latestCard(label) {
  return globalThis.__dshHoverCards?.findLast((card) => card.title === label)
}

function assertPicker(page, locale, activeId, context) {
  const copy = localeCopy(locale)
  const toolbar = page.container.querySelector('.pu-toolbar')
  const picker = toolbar?.querySelector('[data-usage-window-picker="true"]') ?? null
  check(toolbar !== null && picker !== null, `${context}: .pu-toolbar renders [data-usage-window-picker="true"]`)
  check(picker?.getAttribute('role') === 'group' && picker?.getAttribute('aria-label') === copy.pickerLabel, `${context}: picker is role=group with aria-label ${copy.pickerLabel}`, picker?.getAttribute('aria-label'))
  const buttons = [...(picker?.querySelectorAll('[data-usage-window]') ?? [])]
  check(buttons.length === 3 && buttons.map((button) => button.getAttribute('data-usage-window')).join(',') === WINDOW_IDS.join(','), `${context}: picker renders three buttons today,7d,all`, buttons.map((button) => button.getAttribute('data-usage-window')).join(','))
  const labels = buttons.map((button) => (button.textContent ?? '').trim())
  check(JSON.stringify(labels) === JSON.stringify(WINDOW_IDS.map((id) => copy.buttons[id])), `${context}: button labels are ${WINDOW_IDS.map((id) => copy.buttons[id]).join(' / ')}`, JSON.stringify(labels))
  const pressed = buttons.map((button) => button.getAttribute('aria-pressed'))
  const expectedPressed = WINDOW_IDS.map((id) => (id === activeId ? 'true' : 'false'))
  check(JSON.stringify(pressed) === JSON.stringify(expectedPressed), `${context}: aria-pressed marks only ${activeId} active`, JSON.stringify(pressed))
  check(buttons.every((button) => button.type === 'button'), `${context}: window buttons are type=button`)
}

function assertWindow(page, locale, windowId, expectedValues, accountLabel, context, cache = { read: 0, write: 0 }, modelRows = []) {
  const copy = localeCopy(locale)
  const cacheRead = cache.read ?? 0
  const cacheWrite = cache.write ?? 0
  const numeric = (text) => Number(String(text).replaceAll(',', ''))
  const expectedUncached = numeric(expectedValues[1]) - cacheRead - cacheWrite
  const expectedInput = expectedUncached + cacheRead + cacheWrite
  const metrics = metricsOf(page)
  const actual = metrics.map((node) => node.querySelector('.pu-metricValue')?.textContent ?? '')
  check(JSON.stringify(actual) === JSON.stringify(expectedValues), `${context} ${windowId}: five displayed metrics are ${expectedValues.join(' / ')}`, JSON.stringify(actual))
  check(metrics.map((node) => node.getAttribute('data-kind')).join(',') === KINDS.join(','), `${context} ${windowId}: metric kinds stay tokens,input,output,requests,failures`, metrics.map((node) => node.getAttribute('data-kind')).join(','))
  check(expectedUncached >= 0 && (cache.uncachedInput === undefined || cache.uncachedInput === expectedUncached), `${context} ${windowId}: uncached input is ${expectedUncached}`, JSON.stringify({ expectedUncached, supplied: cache.uncachedInput }))
  check(actual[0] === expectedValues[0] && numeric(actual[0]) === numeric(actual[1]) + numeric(actual[2]) && numeric(actual[1]) === expectedInput && numeric(actual[2]) === numeric(expectedValues[2]), `${context} ${windowId}: rendered main tokens = input(uncached+cache) + output and output stays unchanged`)
  const expectedAria = copy.aria(windowId, expectedValues)
  const actualAria = metrics.map((node) => node.getAttribute('aria-label'))
  check(JSON.stringify(actualAria) === JSON.stringify(expectedAria), `${context} ${windowId}: five aria-labels match the window totals`, JSON.stringify(actualAria))
  const expectedZero = expectedValues.map((value) => value === '0')
  const actualZero = metrics.map((node) => node.hasAttribute('data-zero'))
  check(JSON.stringify(actualZero) === JSON.stringify(expectedZero), `${context} ${windowId}: data-zero marks exactly the zero-valued metrics`, JSON.stringify({ actualZero, expectedZero }))
  const card = latestCard(accountLabel)
  const caption = copy.captionSuffix[windowId].length === 0 ? 'Acme Cloud' : `Acme Cloud · ${copy.captionSuffix[windowId]}`
  check(card?.caption === caption, `${context} ${windowId}: HoverDetails caption is ${caption}`, card?.caption)
  const hasCache = cacheRead > 0 || cacheWrite > 0
  const formatCountValue = (value) => new Intl.NumberFormat(undefined).format(value)
  const expectedLabels = []
  const expectedDetailValues = []
  if (hasCache) {
    // DISJOINT cache-bearing order: total -> uncached input -> positive cache rows -> output -> requests -> failures.
    expectedLabels.push(copy.detailLabels[0], copy.uncachedInputLabel)
    expectedDetailValues.push(expectedValues[0], formatCountValue(expectedUncached))
    if (cacheRead > 0) {
      expectedLabels.push(copy.cacheReadLabel)
      expectedDetailValues.push(formatCountValue(cacheRead))
    }
    if (cacheWrite > 0) {
      expectedLabels.push(copy.cacheWriteLabel)
      expectedDetailValues.push(formatCountValue(cacheWrite))
    }
    expectedLabels.push(copy.detailLabels[2], copy.detailLabels[3], copy.detailLabels[4])
    expectedDetailValues.push(expectedValues[2], expectedValues[3], expectedValues[4])
  } else {
    // No cache keeps the original five rows: total -> input -> output -> requests -> failures.
    expectedLabels.push(...copy.detailLabels)
    expectedDetailValues.push(...expectedValues)
  }
  const baseRowCount = expectedLabels.length
  for (const [label, value] of modelRows) {
    expectedLabels.push(label)
    expectedDetailValues.push(value)
  }
  const rows = card?.rows ?? []
  const labels = rows.map(([label]) => label)
  check(JSON.stringify(labels) === JSON.stringify(expectedLabels), `${context} ${windowId}: HoverDetails labels are ${expectedLabels.join(' / ')}`, JSON.stringify(labels))
  check(JSON.stringify(rows.map(([, value]) => value)) === JSON.stringify(expectedDetailValues), `${context} ${windowId}: HoverDetails values are ${expectedDetailValues.join(' / ')}`, JSON.stringify(rows.map(([, value]) => value)))
  if (modelRows.length > 0) {
    const modelLabels = modelRows.map(([label]) => label)
    check(JSON.stringify(labels.slice(baseRowCount)) === JSON.stringify(modelLabels), `${context} ${windowId}: model distribution rows follow the base metrics`, JSON.stringify(labels.slice(baseRowCount)))
    check(rows.length === baseRowCount + modelRows.length, `${context} ${windowId}: row count = base metrics + model distribution rows`)
  } else {
    check(rows.length === baseRowCount, `${context} ${windowId}: no model distribution rows render without model data`, JSON.stringify(labels))
  }
  if (hasCache) {
    const rowMap = Object.fromEntries(rows)
    const rowTokens = numeric(rowMap[copy.detailLabels[0]])
    const rowUncached = numeric(rowMap[copy.uncachedInputLabel])
    const rowCacheRead = cacheRead > 0 ? numeric(rowMap[copy.cacheReadLabel]) : 0
    const rowCacheWrite = cacheWrite > 0 ? numeric(rowMap[copy.cacheWriteLabel]) : 0
    const rowOutput = numeric(rowMap[copy.detailLabels[2]])
    check(rowTokens === numeric(expectedValues[0]) && rowTokens === numeric(expectedValues[1]) + rowOutput, `${context} ${windowId}: HoverDetails Total tokens equals main tokens = main input + output`, JSON.stringify(rows))
    check(rowUncached === expectedUncached && rowCacheRead === cacheRead && rowCacheWrite === cacheWrite && rowOutput === numeric(expectedValues[2]), `${context} ${windowId}: HoverDetails token rows hold uncached/cacheRead/cacheWrite/output values`, JSON.stringify({ rowUncached, rowCacheRead, rowCacheWrite, rowOutput }))
    check(rowUncached + rowCacheRead + rowCacheWrite + rowOutput === rowTokens, `${context} ${windowId}: HoverDetails four token rows sum to Total tokens (${rowUncached}+${rowCacheRead}+${rowCacheWrite}+${rowOutput}=${rowTokens})`)
    const uncachedIndex = labels.indexOf(copy.uncachedInputLabel)
    const outputIndex = labels.indexOf(copy.detailLabels[2])
    check(labels[0] === copy.detailLabels[0] && uncachedIndex === 1, `${context} ${windowId}: HoverDetails starts Total tokens then Uncached input`, JSON.stringify(labels))
    check(labels.indexOf(copy.cacheReadLabel) === (cacheRead > 0 ? 2 : -1), `${context} ${windowId}: positive Cache read row sits immediately after Uncached input`, JSON.stringify(labels))
    check(labels.indexOf(copy.cacheWriteLabel) === (cacheWrite > 0 ? uncachedIndex + 1 + (cacheRead > 0 ? 1 : 0) : -1), `${context} ${windowId}: positive Cache write row follows Cache read (if any)`, JSON.stringify(labels))
    check(outputIndex === baseRowCount - 3 && labels[baseRowCount - 2] === copy.detailLabels[3] && labels[baseRowCount - 1] === copy.detailLabels[4], `${context} ${windowId}: base HoverDetails ends Output tokens, Requests, Failures`, JSON.stringify(labels.slice(0, baseRowCount)))
    if (cacheRead === 0) check(!labels.includes(copy.cacheReadLabel), `${context} ${windowId}: zero cacheRead hides ${copy.cacheReadLabel}`)
    if (cacheWrite === 0) check(!labels.includes(copy.cacheWriteLabel), `${context} ${windowId}: zero cacheWrite hides ${copy.cacheWriteLabel}`)
  } else {
    check(rows.length === 5 + modelRows.length && !labels.includes(copy.cacheReadLabel) && !labels.includes(copy.cacheWriteLabel) && !labels.includes(copy.uncachedInputLabel), `${context} ${windowId}: zero cache keeps exactly five legacy HoverDetails rows plus any model rows`)
    check(labels[0] === copy.detailLabels[0] && labels[1] === copy.detailLabels[1] && labels[2] === copy.detailLabels[2] && labels[3] === copy.detailLabels[3] && labels[4] === copy.detailLabels[4], `${context} ${windowId}: no-cache row order is Total tokens, Input tokens, Output tokens, Requests, Failures`)
  }
  check(!page.container.innerHTML.includes('NaN'), `${context} ${windowId}: rendered DOM and aria labels contain no NaN`)
}

async function clickWindow(page, id, context) {
  const button = page.container.querySelector(`[data-usage-window-picker="true"] [data-usage-window="${id}"]`)
  check(button !== null, `${context}: [data-usage-window="${id}"] exists before click`)
  if (button === null) return false
  await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })) })
  await flush(4)
  return true
}

function tokenUsageForDay(bucket) {
  const count = (value) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0
  const uncachedInput = count(bucket?.input)
  const cacheRead = count(bucket?.cacheRead)
  const cacheWrite = count(bucket?.cacheWrite)
  const output = count(bucket?.output)
  const input = uncachedInput + cacheRead + cacheWrite
  return { input, uncachedInput, output, cacheRead, cacheWrite, tokens: input + output }
}

function formatTokensForLabel(value) {
  if (value < 10_000) return new Intl.NumberFormat(undefined).format(value)
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}

function assertSpark(page, locale, days, context, expectedTotal) {
  const spark = page.container.querySelector('.pu-row .pu-spark')
  check(spark !== null, `${context}: CompactSpark renders a 14-day trend svg`)
  if (spark === null) return
  const values = []
  for (let offset = 13; offset >= 0; offset -= 1) {
    values.push(tokenUsageForDay(days[dayBefore(offset)]).tokens)
  }
  const total = values.reduce((sum, value) => sum + value, 0)
  if (expectedTotal !== undefined) check(total === expectedTotal, `${context}: CompactSpark expected 14-day token total including cache is ${expectedTotal}`, String(total))
  const label = locale === 'zh' ? `近 14 天 tokens · ${formatTokensForLabel(total)}` : `Daily tokens, last 14 days · ${formatTokensForLabel(total)}`
  check(spark.getAttribute('aria-label') === label, `${context}: CompactSpark aria-label uses cache-inclusive 14-day token total (${label})`, spark.getAttribute('aria-label'))
  const peak = Math.max(...values, 1)
  const expectedBars = values.map((value, index) => {
    const height = value === 0 ? 1 : Math.max(2, Math.round((value / peak) * 14))
    return { x: String(index * 4), y: String(14 - height), width: '3', height: String(height), class: value === 0 ? 'pu-sparkEmpty' : 'pu-sparkBar' }
  })
  const actualBars = [...spark.querySelectorAll('rect')].map((rect) => ({
    x: rect.getAttribute('x'), y: rect.getAttribute('y'), width: rect.getAttribute('width'), height: rect.getAttribute('height'), class: rect.getAttribute('class'),
  }))
  check(JSON.stringify(actualBars) === JSON.stringify(expectedBars), `${context}: CompactSpark 14 bar heights/classes derive from cache-inclusive usageDayTotals(day).tokens`, JSON.stringify({ actualBars, expectedBars }))
}

const CROSS_DAYS = {
  [dayBefore(0)]: { requests: 2, failures: 1, input: 300, output: 100 },
  [dayBefore(3)]: { requests: 5, failures: 0, input: 1000, output: 200 },
  [dayBefore(10)]: { requests: 20, failures: 3, input: 5000, output: 1000 },
}
const CROSS_TOTALS = { requests: 27, failures: 4, input: 6300, output: 1300 }
const CROSS_VALUES = {
  today: ['400', '300', '100', '2', '1'],
  '7d': ['1,600', '1,300', '300', '7', '1'],
  all: ['7,600', '6,300', '1,300', '27', '4'],
}

// ------------------------------------------------- 1. cross-day consistency
async function runCrossDay(locale) {
  const context = `cross-day ${locale}`
  window.localStorage.removeItem(WINDOW_KEY)
  usageBody = snapshot([account('Primary', structuredClone(CROSS_DAYS), CROSS_TOTALS)])
  const page = await mount(locale)
  assertPicker(page, locale, 'today', context)
  assertWindow(page, locale, 'today', CROSS_VALUES.today, 'Primary', context)
  assertSpark(page, locale, CROSS_DAYS, context, 7600)
  check(CROSS_VALUES.today[3] === '2' && CROSS_VALUES.today[4] === '1' && metricsOf(page)[3]?.textContent.includes('27') === false && metricsOf(page)[4]?.textContent.includes('4') === false, `${context} today: snapshot requests 2/failures 1, not lifetime 27/4`, metricsOf(page).map((node) => node.textContent).join(','))
  check(window.localStorage.getItem(WINDOW_KEY) === null, `${context} today: no storage value is written merely by mounting`)

  const before7d = fetchCalls.length
  await clickWindow(page, '7d', context)
  check(fetchCalls.length === before7d, `${context}: switching to 7d triggers no extra network request`, String(fetchCalls.length - before7d))
  check(window.localStorage.getItem(WINDOW_KEY) === '7d', `${context}: localStorage "${WINDOW_KEY}" is "7d" after click`, window.localStorage.getItem(WINDOW_KEY))
  assertPicker(page, locale, '7d', context)
  assertWindow(page, locale, '7d', CROSS_VALUES['7d'], 'Primary', context)

  const beforeAll = fetchCalls.length
  await clickWindow(page, 'all', context)
  check(fetchCalls.length === beforeAll, `${context}: switching to all triggers no extra network request`, String(fetchCalls.length - beforeAll))
  check(window.localStorage.getItem(WINDOW_KEY) === 'all', `${context}: localStorage "${WINDOW_KEY}" is "all" after click`, window.localStorage.getItem(WINDOW_KEY))
  assertPicker(page, locale, 'all', context)
  assertWindow(page, locale, 'all', CROSS_VALUES.all, 'Primary', context)
  await page.unmount()
  window.localStorage.removeItem(WINDOW_KEY)
}

await runCrossDay('zh')
await runCrossDay('en')

// ----------------------------- 1b. cache token detail rows per window
async function runCacheDetails(locale) {
  const context = `cache-details ${locale}`
  window.localStorage.removeItem(WINDOW_KEY)
  const cacheDays = {
    [dayBefore(0)]: { requests: 2, failures: 1, input: 300, output: 100, cacheRead: 40, cacheWrite: 10 },
    [dayBefore(3)]: { requests: 5, failures: 0, input: 1000, output: 200, cacheRead: 200, cacheWrite: 50 },
    [dayBefore(10)]: { requests: 20, failures: 3, input: 5000, output: 1000, cacheRead: 500, cacheWrite: 100 },
  }
  // Top-level cache totals deliberately differ from the three buckets' sum
  // (740/160) to prove 'all' reads account-level cumulative fields.
  const cacheTotals = { requests: 27, failures: 4, input: 6300, output: 1300, cacheRead: 900, cacheWrite: 333 }
  usageBody = snapshot([account('Cached', cacheDays, cacheTotals)])
  const page = await mount(locale)
  assertPicker(page, locale, 'today', context)
  // DISJOINT semantics: bucket/account input is uncached input; displayed input adds cacheRead/cacheWrite.
  // today: uncached 300 + cacheRead 40 + cacheWrite 10 = displayed input 350; tokens 450.
  // 7d: uncached 1300 + cacheRead 240 + cacheWrite 60 = displayed input 1600; tokens 1900.
  // all: uncached 6300 + top-level cacheRead 900 + cacheWrite 333 = displayed input 7533; tokens 8833.
  assertWindow(page, locale, 'today', ['450', '350', '100', '2', '1'], 'Cached', context, { read: 40, write: 10, uncachedInput: 300 })
  assertSpark(page, locale, cacheDays, context, 8500)
  await clickWindow(page, '7d', context)
  assertPicker(page, locale, '7d', context)
  assertWindow(page, locale, '7d', ['1,900', '1,600', '300', '7', '1'], 'Cached', context, { read: 240, write: 60, uncachedInput: 1300 })
  await clickWindow(page, 'all', context)
  assertPicker(page, locale, 'all', context)
  assertWindow(page, locale, 'all', ['8,833', '7,533', '1,300', '27', '4'], 'Cached', context, { read: 900, write: 333, uncachedInput: 6300 })
  assertSpark(page, locale, cacheDays, `${context} all`, 8500)
  await page.unmount()
  window.localStorage.removeItem(WINDOW_KEY)
}

await runCacheDetails('zh')
await runCacheDetails('en')

// Partial cache values: only the positive counter renders its detail row.
{
  window.localStorage.removeItem(WINDOW_KEY)
  const readOnlyDays = { [dayBefore(0)]: { requests: 1, failures: 0, input: 100, output: 20, cacheRead: 7, cacheWrite: 0 } }
  usageBody = snapshot([account('ReadOnly', readOnlyDays, { requests: 1, failures: 0, input: 100, output: 20, cacheRead: 7, cacheWrite: 0 })])
  let page = await mount('zh')
  assertWindow(page, 'zh', 'today', ['127', '107', '20', '1', '0'], 'ReadOnly', 'partial-cache zh read-only', { read: 7, write: 0, uncachedInput: 100 })
  await page.unmount()

  const writeOnlyDays = { [dayBefore(0)]: { requests: 1, failures: 0, input: 100, output: 20, cacheRead: 0, cacheWrite: 5 } }
  usageBody = snapshot([account('WriteOnly', writeOnlyDays, { requests: 1, failures: 0, input: 100, output: 20, cacheRead: 0, cacheWrite: 5 })])
  page = await mount('zh')
  assertWindow(page, 'zh', 'today', ['125', '105', '20', '1', '0'], 'WriteOnly', 'partial-cache zh write-only', { read: 0, write: 5, uncachedInput: 100 })
  await page.unmount()
  window.localStorage.removeItem(WINDOW_KEY)
}

// --------------------------------------- 2. only history older than 7 days
{
  const context = 'old-only zh'
  window.localStorage.removeItem(WINDOW_KEY)
  const oldDays = { [dayBefore(10)]: { requests: 5, failures: 1, input: 700, output: 300 } }
  usageBody = snapshot([account('Historical', oldDays, { requests: 5, failures: 1, input: 700, output: 300 })])
  const page = await mount('zh')
  assertPicker(page, 'zh', 'today', context)
  assertWindow(page, 'zh', 'today', ['0', '0', '0', '0', '0'], 'Historical', context)
  check(metricsOf(page).every((node) => node.hasAttribute('data-zero')), `${context} today: all five metrics carry data-zero`, metricsOf(page).map((node) => node.outerHTML.slice(0, 90)).join(' / '))
  await clickWindow(page, '7d', context)
  assertPicker(page, 'zh', '7d', context)
  assertWindow(page, 'zh', '7d', ['0', '0', '0', '0', '0'], 'Historical', context)
  check(metricsOf(page).every((node) => node.hasAttribute('data-zero')), `${context} 7d: all five metrics still carry data-zero`)
  check(window.localStorage.getItem(WINDOW_KEY) === '7d', `${context}: switching to 7d persists "7d"`)
  await clickWindow(page, 'all', context)
  assertPicker(page, 'zh', 'all', context)
  assertWindow(page, 'zh', 'all', ['1,000', '700', '300', '5', '1'], 'Historical', context)
  check(metricsOf(page).every((node) => !node.hasAttribute('data-zero')), `${context} all: non-zero metrics lose data-zero`)
  check(window.localStorage.getItem(WINDOW_KEY) === 'all', `${context}: switching to all persists "all"`)
  await page.unmount()
  window.localStorage.removeItem(WINDOW_KEY)
}

// --------------------------- 3. persistence, remount restore and invalid value
{
  const context = 'persistence zh'
  window.localStorage.removeItem(WINDOW_KEY)
  usageBody = snapshot([account('Primary', structuredClone(CROSS_DAYS), CROSS_TOTALS)])

  let page = await mount('zh')
  assertPicker(page, 'zh', 'today', `${context} first mount`)
  await clickWindow(page, '7d', context)
  check(window.localStorage.getItem(WINDOW_KEY) === '7d', `${context}: first mount writes "7d"`)
  await page.unmount()

  page = await mount('zh')
  assertPicker(page, 'zh', '7d', `${context} remount after 7d`)
  assertWindow(page, 'zh', '7d', CROSS_VALUES['7d'], 'Primary', `${context} remount after 7d`)
  check(window.localStorage.getItem(WINDOW_KEY) === '7d', `${context}: remount keeps stored "7d"`)
  await clickWindow(page, 'all', context)
  check(window.localStorage.getItem(WINDOW_KEY) === 'all', `${context}: switching from restored 7d writes "all"`)
  await page.unmount()

  page = await mount('zh')
  assertPicker(page, 'zh', 'all', `${context} remount after all`)
  assertWindow(page, 'zh', 'all', CROSS_VALUES.all, 'Primary', `${context} remount after all`)
  check(window.localStorage.getItem(WINDOW_KEY) === 'all', `${context}: remount keeps stored "all"`)
  await page.unmount()

  for (const invalid of ['9d', '7D', '{"window":"7d"}', 'not-a-window']) {
    window.localStorage.setItem(WINDOW_KEY, invalid)
    page = await mount('zh')
    assertPicker(page, 'zh', 'today', `${context} invalid "${invalid}"`)
    assertWindow(page, 'zh', 'today', CROSS_VALUES.today, 'Primary', `${context} invalid "${invalid}"`)
    await page.unmount()
  }
  window.localStorage.removeItem(WINDOW_KEY)
}

// -------------------- 4. sparse day buckets: missing fields zero, no NaN
{
  const context = 'sparse zh'
  window.localStorage.removeItem(WINDOW_KEY)
  const sparseDays = {
    [dayBefore(0)]: { input: 50 },
    [dayBefore(1)]: { output: 25, requests: 2 },
    [dayBefore(6)]: { failures: 1 },
    [dayBefore(7)]: { input: 999, output: 999, requests: 9, failures: 9 },
    [dayBefore(10)]: { input: 100, output: 50, requests: 4 },
  }
  usageBody = snapshot([account('Sparse', sparseDays, { requests: 20, failures: 3, input: 500, output: 250 })])
  const page = await mount('zh')
  assertPicker(page, 'zh', 'today', context)
  assertWindow(page, 'zh', 'today', ['50', '50', '0', '0', '0'], 'Sparse', context)
  assertSpark(page, 'zh', sparseDays, context, 2223)
  check(metricsOf(page).map((node) => node.hasAttribute('data-zero')).join(',') === 'false,false,true,true,true', `${context} today: missing output/requests/failures become zero metrics with data-zero`)
  await clickWindow(page, '7d', context)
  assertPicker(page, 'zh', '7d', context)
  assertWindow(page, 'zh', '7d', ['75', '50', '25', '2', '1'], 'Sparse', context)
  check(metricsOf(page).every((node) => !node.hasAttribute('data-zero')), `${context} 7d: sparse buckets sum offsets 0..6 and omit the t-7 bucket`)
  await clickWindow(page, 'all', context)
  assertPicker(page, 'zh', 'all', context)
  assertWindow(page, 'zh', 'all', ['750', '500', '250', '20', '3'], 'Sparse', context)
  check(!page.text().includes('NaN') && !page.container.innerHTML.includes('NaN') && !JSON.stringify(globalThis.__dshHoverCards).includes('NaN'), `${context}: no NaN in visible text, HTML or hover details`)
  await page.unmount()
  window.localStorage.removeItem(WINDOW_KEY)
}

// Also verify the picker is present in English while every window is zero-free
// and renders the documented 7d/All captions on a sparse account.
{
  const context = 'sparse en'
  window.localStorage.removeItem(WINDOW_KEY)
  usageBody = snapshot([account('Sparse', { [dayBefore(0)]: { input: 50 } }, { requests: 1, failures: 0, input: 50, output: 0 })])
  const page = await mount('en')
  assertPicker(page, 'en', 'today', context)
  assertWindow(page, 'en', 'today', ['50', '50', '0', '0', '0'], 'Sparse', context)
  await clickWindow(page, '7d', context)
  assertPicker(page, 'en', '7d', context)
  assertWindow(page, 'en', '7d', ['50', '50', '0', '0', '0'], 'Sparse', context)
  await clickWindow(page, 'all', context)
  assertPicker(page, 'en', 'all', context)
  assertWindow(page, 'en', 'all', ['50', '50', '0', '1', '0'], 'Sparse', context)
  await page.unmount()
  window.localStorage.removeItem(WINDOW_KEY)
}

// ---------------------- 5. per-model rows in HoverDetails across windows
{
  const modelRow = (locale, label, tokens, requests) => [label, formatModelRowValue(locale, tokens, requests)]

  const modelDays = {
    [dayBefore(0)]: {
      requests: 28, failures: 2, input: 5400, output: 1900, cacheRead: 0, cacheWrite: 0,
      models: {
        // Deliberately not in display order: tokens -> requests -> model ID decides.
        'm-tie-b': { requests: 4, failures: 1, input: 450, output: 250, cacheRead: 0, cacheWrite: 0 },
        'm-high': { requests: 5, failures: 1, input: 1100, output: 500, cacheRead: 0, cacheWrite: 0 },
        'm-same-aa': { requests: 2, failures: 0, input: 400, output: 100, cacheRead: 0, cacheWrite: 0 },
        'm-huge': { requests: 2, failures: 0, input: 2400, output: 600, cacheRead: 0, cacheWrite: 0 },
        'm-low': { requests: 1, failures: 0, input: 150, output: 50, cacheRead: 0, cacheWrite: 0 },
        'm-tie-a': { requests: 4, failures: 0, input: 450, output: 250, cacheRead: 0, cacheWrite: 0 },
        'm-other': { requests: 3, failures: 0, input: 100, output: 0, cacheRead: 0, cacheWrite: 0 },
        'm-same-zz': { requests: 7, failures: 0, input: 350, output: 150, cacheRead: 0, cacheWrite: 0 },
      },
    },
    [dayBefore(1)]: {
      requests: 6, failures: 0, input: 370, output: 180, cacheRead: 0, cacheWrite: 0,
      models: {
        'm-week': { requests: 3, failures: 0, input: 200, output: 100, cacheRead: 0, cacheWrite: 0 },
        'm-tie-b': { requests: 2, failures: 0, input: 60, output: 40, cacheRead: 0, cacheWrite: 0 },
        'm-high': { requests: 1, failures: 0, input: 110, output: 40, cacheRead: 0, cacheWrite: 0 },
      },
    },
    [dayBefore(2)]: {
      requests: 4, failures: 0, input: 150, output: 0, cacheRead: 0, cacheWrite: 0,
      models: {
        'm-week': { requests: 1, failures: 0, input: 100, output: 0, cacheRead: 0, cacheWrite: 0 },
        'm-same-aa': { requests: 3, failures: 0, input: 50, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    },
    // Outside the 7d window: must not influence today or 7d rows.
    [dayBefore(7)]: {
      requests: 1, failures: 0, input: 9000, output: 1000, cacheRead: 0, cacheWrite: 0,
      models: {
        'm-old': { requests: 1, failures: 0, input: 9000, output: 1000, cacheRead: 0, cacheWrite: 0 },
      },
    },
  }

  const modelTotals = {
    requests: 40, failures: 4, input: 5000, output: 1800, cacheRead: 500, cacheWrite: 200,
    // The All window reads only top-level account.models, independently of daily buckets.
    models: {
      'm-all-2': { requests: 10, failures: 0, input: 800, output: 300, cacheRead: 200, cacheWrite: 50, reasoning: 2, lastUsedAt: NOW - 2000 },
      'm-all-1': { requests: 10, failures: 1, input: 800, output: 300, cacheRead: 200, cacheWrite: 50, reasoning: 5, lastUsedAt: NOW - 1000 },
      'm-all-0': { requests: 20, failures: 3, input: 500, output: 200, cacheRead: 0, cacheWrite: 0, reasoning: 1, lastUsedAt: NOW - 3000 },
    },
  }

  const todayModelRows = (locale) => [
    modelRow(locale, 'm-huge', 3000, 2),
    modelRow(locale, 'm-high', 1600, 5),
    modelRow(locale, 'm-tie-a', 700, 4),
    modelRow(locale, 'm-tie-b', 700, 4),
    modelRow(locale, 'm-same-zz', 500, 7),
    modelRow(locale, 'm-same-aa', 500, 2),
    [otherModelsLabel(locale, 2), formatModelRowValue(locale, 300, 4)],
  ]
  const weekModelRows = (locale) => [
    modelRow(locale, 'm-huge', 3000, 2),
    modelRow(locale, 'm-high', 1750, 6),
    modelRow(locale, 'm-tie-b', 800, 6),
    modelRow(locale, 'm-tie-a', 700, 4),
    modelRow(locale, 'm-same-aa', 550, 5),
    modelRow(locale, 'm-same-zz', 500, 7),
    [otherModelsLabel(locale, 3), formatModelRowValue(locale, 700, 8)],
  ]
  const allModelRows = (locale) => [
    modelRow(locale, 'm-all-1', 1350, 10),
    modelRow(locale, 'm-all-2', 1350, 10),
    modelRow(locale, 'm-all-0', 700, 20),
  ]

  async function runModelRows(locale) {
    const context = `model rows ${locale}`
    window.localStorage.removeItem(WINDOW_KEY)
    usageBody = snapshot([account('Modeler', structuredClone(modelDays), structuredClone(modelTotals))])
    const page = await mount(locale)

    assertPicker(page, locale, 'today', context)
    assertWindow(page, locale, 'today', ['7,300', '5,400', '1,900', '28', '2'], 'Modeler', context, { read: 0, write: 0 }, todayModelRows(locale))
    check(metricsOf(page).length === 5, `${context} today: main row still renders five metrics alongside model rows`)

    await clickWindow(page, '7d', context)
    assertPicker(page, locale, '7d', context)
    assertWindow(page, locale, '7d', ['8,000', '5,920', '2,080', '38', '2'], 'Modeler', context, { read: 0, write: 0 }, weekModelRows(locale))
    check(metricsOf(page).length === 5, `${context} 7d: main row still renders five metrics alongside model rows`)

    await clickWindow(page, 'all', context)
    assertPicker(page, locale, 'all', context)
    assertWindow(page, locale, 'all', ['7,500', '5,700', '1,800', '40', '4'], 'Modeler', context, { read: 500, write: 200, uncachedInput: 5000 }, allModelRows(locale))
    check(metricsOf(page).length === 5, `${context} all: main row still renders five metrics alongside model rows`)
    check(!page.container.innerHTML.includes('NaN') && !JSON.stringify(globalThis.__dshHoverCards).includes('NaN'), `${context}: no NaN in rendered metrics, HTML, or hover rows`)

    await page.unmount()
    window.localStorage.removeItem(WINDOW_KEY)
  }

  await runModelRows('zh')
  await runModelRows('en')

  // Empty model maps and missing model fields render no extra rows.
  for (const locale of ['zh', 'en']) {
    const context = `empty models ${locale}`
    window.localStorage.removeItem(WINDOW_KEY)
    usageBody = snapshot([account(
      'Plain',
      { [dayBefore(0)]: { requests: 1, failures: 0, input: 100, output: 20, models: {} } },
      { requests: 1, failures: 0, input: 100, output: 20, models: {} },
    )])
    const page = await mount(locale)
    assertWindow(page, locale, 'today', ['120', '100', '20', '1', '0'], 'Plain', context, { read: 0, write: 0 }, [])
    check(metricsOf(page).length === 5, `${context}: main layout remains five metrics with empty model maps`)
    await page.unmount()
    window.localStorage.removeItem(WINDOW_KEY)
  }
}

// --------------------------- 6. PINYIN_INITIAL_CACHE_MAX and oldest eviction
{
  resetPinyinCache()
  check(PINYIN_INITIAL_CACHE_MAX === 512, 'PINYIN_INITIAL_CACHE_MAX is 512', String(PINYIN_INITIAL_CACHE_MAX))
  check(PINYIN_INITIAL_CACHE.size === 0 && pinyinCacheSize() === 0, 'pinyin cache starts empty after resetPinyinCache()')
  const firstKey = String.fromCodePoint(0x4e00)
  const secondKey = String.fromCodePoint(0x4e01)
  pinyinInitial(firstKey)
  pinyinInitial(secondKey)
  check(
    PINYIN_INITIAL_CACHE.size === 2 && [...PINYIN_INITIAL_CACHE.keys()][0] === firstKey && [...PINYIN_INITIAL_CACHE.keys()][1] === secondKey,
    'pinyin initial cache records keys in insertion order',
    [...PINYIN_INITIAL_CACHE.keys()].map((key) => key.codePointAt(0).toString(16)).join(','),
  )
  resetPinyinCache()
  check(pinyinInitial('阿') === 'a', "pinyinInitial('阿') resolves to 'a'", pinyinInitial('阿'))
  check(pinyinInitial('智') === 'z', "pinyinInitial('智') resolves to 'z'", pinyinInitial('智'))
  check(
    PINYIN_INITIAL_CACHE.get('阿') === 'a' && PINYIN_INITIAL_CACHE.get('智') === 'z' && pinyinCacheSize() === 2,
    'known-character initials are cached under their own characters',
    JSON.stringify([...PINYIN_INITIAL_CACHE.entries()]),
  )
  resetPinyinCache()
  check(pinyinCacheSize() === 0, 'resetPinyinCache clears the cache after known-character lookups', String(pinyinCacheSize()))
  for (let index = 0; index < 512; index += 1) pinyinInitial(String.fromCodePoint(0x4e00 + index))
  check(pinyinCacheSize() === 512, 'pinyin cache holds exactly 512 entries after 512 distinct Han characters', String(pinyinCacheSize()))
  check(PINYIN_INITIAL_CACHE.keys().next().value === firstKey, 'the earliest inserted key is still the first Map key before overflow')
  const overflowKey = String.fromCodePoint(0x4e00 + 512)
  const overflowInitial = pinyinInitial(overflowKey)
  check(pinyinCacheSize() === 512, 'pinyin cache stays at 512 entries after inserting the 513th distinct character', String(pinyinCacheSize()))
  check(
    !PINYIN_INITIAL_CACHE.has(firstKey) && PINYIN_INITIAL_CACHE.has(secondKey) && PINYIN_INITIAL_CACHE.has(overflowKey),
    'pinyin cache evicts the earliest inserted key and retains the second and newest keys',
  )
  check(
    pinyinInitial('智') === 'z' && PINYIN_INITIAL_CACHE.get('智') === 'z' && !PINYIN_INITIAL_CACHE.has(secondKey)
      && PINYIN_INITIAL_CACHE.get(overflowKey) === overflowInitial && pinyinCacheSize() === 512,
    "inserting known character '智' into the full cache returns 'z', evicts the then-oldest key and keeps size 512",
    JSON.stringify({ initial: pinyinInitial('智'), zhi: PINYIN_INITIAL_CACHE.get('智'), secondRetained: PINYIN_INITIAL_CACHE.has(secondKey), overflowRetained: PINYIN_INITIAL_CACHE.get(overflowKey) === overflowInitial, size: pinyinCacheSize() }),
  )
  const oldestAfterKnownInsert = PINYIN_INITIAL_CACHE.keys().next().value
  check(
    pinyinInitial('智') === 'z' && PINYIN_INITIAL_CACHE.keys().next().value === oldestAfterKnownInsert && pinyinCacheSize() === 512,
    "memoized lookup of '智' returns 'z' without inserting again or evicting another key",
    JSON.stringify({ initial: pinyinInitial('智'), oldestBefore: oldestAfterKnownInsert, oldestAfter: PINYIN_INITIAL_CACHE.keys().next().value, size: pinyinCacheSize() }),
  )
  resetPinyinCache()
  check(pinyinCacheSize() === 0, 'resetPinyinCache clears the cache', String(pinyinCacheSize()))
}

globalThis.setInterval = realSetInterval
globalThis.clearInterval = realClearInterval

console.log(`\nusage-window DOM checks: ${checks - failures.length}/${checks} passed`)
for (const failure of failures) console.log(` - ${failure}`)
console.log(failures.length === 0 ? 'USAGE-WINDOW DOM OK' : `USAGE-WINDOW DOM FAILED (${failures.length})`)
process.exit(failures.length === 0 ? 0 : 1)
