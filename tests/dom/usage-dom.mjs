// Usage panel section harness: usage is a custom section of the built-in
// Session panel, below Environment, with one row per account (meters + usage
// line + sparkline) and no separate header pill or body portal.
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from '../helpers/dsh-primitives-mock.mjs'

const CLIENT = fileURLToPath(new URL('../../dist/client.js', import.meta.url))
const USAGE = '/api/provider-accounts-usage'
const BALANCE = '/api/provider-accounts-balance'
const POLL_MS = 15_000
const DOLLAR = String.fromCharCode(36)
const RAW_REQUEST_ERROR = 'TypeError: upstream socket reset at /srv/provider/stream.js:42 token=sk-secret'
const FRIENDLY_QUOTA = 'Quota exhausted. Wait for the reset or switch accounts.'

const failures = []
const check = (ok, label, detail) => {
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${detail}`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : detail === undefined ? '' : ` -> ${detail}`}`)
}

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:55099/' })
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) {
  if (window[key] === undefined) continue
  try { globalThis[key] = window[key] } catch { /* read-only globals */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = window
const require = createRequire(import.meta.url)
const SOURCE = require('node:fs').readFileSync(CLIENT, 'utf8')
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { act } = require('react-dom/test-utils')

const NOW = Date.now()
const localStamp = (iso) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse(iso))
const exact = (value) => new Intl.NumberFormat(undefined).format(value)
// formatTokens() uses the runtime default locale for compact notation (15K on
// en-US, 1.5万 on zh-CN), so expectations follow the same formatter.
const compact = (value) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
const splitCompact = (value) => {
  const text = compact(value)
  const match = /^([\d.,\s]*)(.*)$/u.exec(text)
  return { text, number: match[1], unit: match[2] }
}
const day = (at = NOW) => {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const METERS = [
  { id: 'fiveHour', percent: 4, usedUSD: 0, limitUSD: 12, resetsAt: new Date(NOW + 2 * 3_600_000).toISOString(), status: 'ok' },
  { id: 'weekly', percent: 21, usedUSD: 0, limitUSD: 30, resetsAt: new Date(NOW + 3 * 86_400_000).toISOString(), status: 'ok' },
  { id: 'monthly', percent: 100, usedUSD: 40, limitUSD: 60, resetsAt: new Date(NOW + 20 * 86_400_000).toISOString(), status: 'rate-limited' },
]
function snapshot(overrides = {}) {
  return {
    updatedAt: NOW - 60_000,
    providers: [
      { id: 'opencode-go', name: 'OpenCode Go', catalog: true, balanceKind: 'opencode-zen', activeRef: 'OPENCODE_GO_API_KEY' },
      { id: 'deepseek', name: 'DeepSeek', catalog: true, balanceKind: 'deepseek', activeRef: 'DEEPSEEK_API_KEY' },
    ],
    accounts: [
      {
        providerId: 'opencode-go', providerName: 'OpenCode Go', ref: 'OPENCODE_GO_API_KEY', label: '主账号', active: true,
        requests: 12, failures: 1, switches: 0, input: 12_000, output: 3_000, cacheRead: 0, cacheWrite: 0, reasoning: 0,
        lastUsedAt: NOW - 180_000, lastError: { code: 'QUOTA', message: RAW_REQUEST_ERROR, at: NOW - 240_000 },
        days: { [day()]: { requests: 12, failures: 1, input: 12_000, output: 3_000 } },
      },
      {
        providerId: 'opencode-go', providerName: 'OpenCode Go', ref: 'OPENCODE_GO_2_API_KEY', label: '工作账号', active: false,
        requests: 0, failures: 0, switches: 2, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
        lastUsedAt: null, lastError: null, days: {},
      },
      {
        providerId: 'deepseek', providerName: 'DeepSeek', ref: 'DEEPSEEK_API_KEY', label: 'DeepSeek', active: true,
        requests: 3, failures: 0, switches: 0, input: 100, output: 20, cacheRead: 0, cacheWrite: 0, reasoning: 0,
        lastUsedAt: NOW - 60_000, lastError: null, days: { [day()]: { requests: 3, failures: 0, input: 100, output: 20 } },
      },
    ],
    balances: {
      'opencode-go::OPENCODE_GO_API_KEY': {
        kind: 'opencode-zen', ok: true, fetchedAt: NOW - 120_000,
        fields: [{ key: 'balance', value: `${DOLLAR}12.34` }, { key: 'weeklySpend', value: `${DOLLAR}0.00 / ${DOLLAR}30.00` }],
        meters: structuredClone(METERS), error: null,
      },
      'deepseek::DEEPSEEK_API_KEY': {
        kind: 'deepseek', ok: true, fetchedAt: NOW - 120_000,
        fields: [{ key: 'balance', value: `${DOLLAR}5.00 CNY` }, { key: 'granted', value: `${DOLLAR}1.00 CNY` }],
        meters: [], error: null,
      },
    },
    ...overrides,
  }
}

const fetchCalls = []
let usageResponder = () => jsonResponse(200, snapshot())
let balanceResponder = () => jsonResponse(200, snapshot())
function jsonResponse(status, body) {
  return { status, ok: status >= 200 && status < 300, body, text: JSON.stringify(body) }
}
globalThis.fetch = async (url, init) => {
  const call = { url: String(url), method: init?.method ?? 'GET', credentials: init?.credentials, at: Date.now() }
  fetchCalls.push(call)
  const answer = call.method === 'POST' ? balanceResponder() : usageResponder()
  return {
    ok: answer.ok,
    status: answer.status,
    json: async () => {
      if (typeof answer.body === 'string') throw new SyntaxError('not json')
      return answer.body
    },
    text: async () => (typeof answer.text === 'string' ? answer.text : JSON.stringify(answer.body)),
  }
}

const intervals = []
const cleared = []
const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
globalThis.setInterval = (fn, ms, ...rest) => {
  const id = realSetInterval(fn, ms, ...rest)
  intervals.push({ id, ms })
  return id
}
globalThis.clearInterval = (id) => {
  cleared.push(id)
  return realClearInterval(id)
}

let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?t=${Date.now()}`)

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const flush = async (rounds = 10) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await tick() }) }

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
async function mount(locale = 'en', options = {}) {
  mountCount += 1
  globalThis.__dshHoverCards = []
  if (options.keepCollapse !== true) window.localStorage.removeItem('dsh-provider-accounts.usage.collapsed.v1')
  const { registrations, dicts } = setup(locale)
  const registration = registrations.find((entry) => entry.declaration?.id === 'provider-usage')
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  const props = registration.declaration.inject()
  await act(async () => { root.render(React.createElement(registration.component, props)) })
  await flush(14)
  const container = window.document.body
  return {
    registration,
    registrations,
    dicts,
    host,
    container,
    text: () => container.textContent ?? '',
    unmount: async () => {
      await act(async () => { root.unmount() })
      host.remove()
    },
  }
}

// ------------------------------------------------------- 1. registration shape
{
  const { registrations, dicts } = setup()
  const usage = registrations.find((entry) => entry.declaration?.id === 'provider-usage')
  const accounts = registrations.find((entry) => entry.declaration?.id === 'provider-accounts')
  check(registrations.length === 2, 'both surfaces register', String(registrations.length))
  check(usage?.declaration?.name === 'conversation.session.panel.section', 'usage registers as a built-in Session panel section', usage?.declaration?.name)
  check(usage?.declaration?.order === 50, 'usage sits below Environment (0) and above Change requests (100)', String(usage?.declaration?.order))
  check(usage?.declaration?.label() === 'Usage & balance', 'section label comes from the dictionary', usage?.declaration?.label())
  check(accounts?.declaration?.name === 'settings.section', 'the providers page stays a settings section', accounts?.declaration?.name)
  check(registrations.every((entry) => entry.declaration?.id !== 'provider-usage' || (entry.declaration?.name !== 'settings.section' && entry.declaration?.name !== 'conversation.session.header.utilities')), 'usage has no settings or separate header utility entry')
  const en = dicts['provider-accounts']?.en ?? {}
  const zh = dicts['provider-accounts']?.zh ?? {}
  check(Object.keys(en).length === Object.keys(zh).length && Object.keys(en).every((key) => key in zh), 'dictionaries stay at key parity', `${Object.keys(en).length} en / ${Object.keys(zh).length} zh`)
  check(typeof en.usageWindowLabel === 'string' && typeof zh.usageWindowLabel === 'string', 'the compact usage window label is localized', en.usageWindowLabel)
  check(typeof en.sparkLabel === 'string' && typeof zh.sparkLabel === 'string', 'the sparkline label is localized', en.sparkLabel)
}

// ------------------------------------------------------------ 2. section body
{
  const page = await mount()
  const text = page.text()
  check(page.host.querySelector('.pu-panel') !== null, 'the usage section renders in its slot host')
  check(page.host.querySelector('.pa-hud') === null && page.host.querySelector('.pa-hudPanel') === null, 'no separate header pill or portal panel remains')
  check(page.host.querySelector('.pu-panel')?.closest('[role="dialog"]') === null, 'the section body is not its own dialog; the built-in panel owns width, style and show/hide')
  const meta = page.container.querySelector('.pu-meta')
  check(meta?.getAttribute('aria-label') === 'Updated 1 min ago' && meta?.textContent === '1 min ago', 'the snapshot age is a clock icon plus relative time', meta?.textContent)
  check(meta?.querySelector('svg') !== null && !text.includes('Updated 1 min ago'), 'the snapshot age hides its prefix behind an icon and accessible label')
  const blocks = [...page.container.querySelectorAll('.pu-block')]
  check(blocks.length === 2, 'one block per provider', String(blocks.length))
  check(page.container.querySelector('.pu-list')?.children.length === 2, 'provider cards live in one gapped list')
  check(blocks.every((node) => node.tagName === 'SECTION') && blocks[0]?.getAttribute('data-provider') === 'deepseek' && blocks[0]?.getAttribute('aria-label') === 'DeepSeek' && blocks[1]?.getAttribute('data-provider') === 'opencode-go' && blocks[1]?.getAttribute('aria-label') === 'OpenCode Go', 'provider groups render in alphabetical display-name order', blocks.map((node) => node.getAttribute('data-provider')).join(','))
  const markNodes = blocks.map((node) => node.querySelector('.pu-providerMark'))
  const markHtml = markNodes.map((node) => node?.innerHTML ?? '')
  check(markNodes.every((node) => node?.getAttribute('data-logo') !== null && node?.querySelector('svg') !== null && (node?.textContent ?? '') === ''), 'known providers carry inline official vector logos, not monogram letters', markNodes.map((node) => node?.textContent).join(','))
  check(markHtml[0] !== markHtml[1] && markHtml[0]?.includes('#4d6bfe') && markHtml[1]?.includes('#1F1F1F'), 'each provider logo keeps its own official artwork and fill', markHtml.map((html) => html.slice(0, 60)).join(' / '))
  check(markNodes.every((node) => node?.getAttribute('style') === null), 'official logo tiles do not reuse fallback monogram tint variables')
  const providerCss = SOURCE.match(/\.pu-providerMark\{[^}]+\}/)?.[0] ?? ''
  check(providerCss.includes('width:16px') && providerCss.includes('height:16px') && SOURCE.includes('.pu-providerMark[data-logo]{padding:1px;'), 'provider logo tiles match the native 16px icon box while keeping a 14px official mark', providerCss.slice(0, 180))
  check(blocks[1]?.querySelector('.pu-blockName')?.textContent === 'OpenCode Go' && blocks[1]?.querySelector('.pu-blockId') === null && blocks[1]?.querySelector('.pu-blockHead')?.textContent === 'OpenCode Go', 'the provider header prints its name once and keeps the id out of view', blocks[1]?.querySelector('.pu-blockHead')?.textContent)
  const rows = [...page.container.querySelectorAll('.pu-row')]
  check(rows.length === 3, 'one row per account', String(rows.length))
  check(page.container.querySelectorAll('.pu-current').length === 0 && page.container.querySelectorAll('.pu-rowHead > .pu-statusIcon').length === 0, 'account labels have no trailing active dots or inline status glyphs', String(page.container.querySelectorAll('.pu-rowHead > .pu-statusIcon').length))
  check([...page.container.querySelectorAll('.pu-rowLabel')].map((node) => node.textContent).join(',') === 'DeepSeek,主账号,工作账号', 'alphabetical provider groups keep each provider account order', [...page.container.querySelectorAll('.pu-rowLabel')].map((node) => node.textContent).join(','))

  const metered = rows[1]
  const rowsCss = SOURCE.match(/\.pu-rows\{[^}]+\}/)?.[0] ?? ''
  const metricIconCss = SOURCE.match(/\.pu-metricIcon\{[^}]+\}/)?.[0] ?? ''
  const usageLinesCss = SOURCE.match(/\.pu-usageLines\{[^}]+\}/)?.[0] ?? ''
  const metricCss = SOURCE.match(/\.pu-metric\{[^}]+\}/)?.[0] ?? ''
  const sparkCss = SOURCE.match(/\.pu-spark\{[^}]+\}/)?.[0] ?? ''
  const headCss = SOURCE.match(/\.pu-blockHead\{[^}]+\}/)?.[0] ?? ''
  const accountIconCss = SOURCE.match(/\.pu-accountIcon\{[^}]+\}/)?.[0] ?? ''
  check(headCss.includes('padding:0 6px') && headCss.includes('gap:8px') && rowsCss.includes('padding:0 8px 6px 6px') && accountIconCss.includes('width:16px') && accountIconCss.includes('height:16px') && accountIconCss.includes('margin-right:2px') && SOURCE.includes('.pu-usage{display:flex;align-items:stretch;gap:0;min-width:0;margin-left:24px}'), 'provider and account glyphs occupy the same 16px gutter slot and keep both names on the 30px title column', headCss + ' / ' + rowsCss + ' / ' + accountIconCss)
  check(SOURCE.includes('.pu-quota{display:flex;align-items:center;gap:8px;min-width:0;margin-left:24px}') && SOURCE.includes('.pu-fields{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 12px;min-width:0;margin-left:24px}'), 'quota and balance-only blocks also keep their 24px offset beneath the account label')
  check(usageLinesCss.includes('flex-direction:column') && usageLinesCss.includes('gap:3px') && usageLinesCss.includes('flex:1 1 auto') && metricIconCss.includes('width:14px') && metricIconCss.includes('height:14px'), 'usage lines use the same 3px inter-row gap as .pu-row with native-scale 14px icons', usageLinesCss + ' / ' + metricIconCss)
  check(metricCss.includes('gap:3px') && SOURCE.includes('.pu-metric[data-major] .pu-metricValue{font-weight:600}') && SOURCE.includes('.pu-metricUnit{font-weight:500}') && SOURCE.includes('.pu-metric[data-zero] .pu-metricValue{color:var(--dsw-alias-label-tertiary);font-weight:400}') && SOURCE.includes('.pu-metric[data-zero] .pu-metricUnit{font-weight:400}'), 'major totals stay stronger while compact units and zero values keep their own matching weight')
  check(sparkCss.includes('width:40px') && sparkCss.includes('align-self:center') && sparkCss.includes('margin-left:auto'), 'the sparkline is anchored to the right inside the token-usage line', sparkCss)
  check(page.container.querySelectorAll('.pu-current').length === 0 && !SOURCE.includes('.pu-current') && page.container.querySelectorAll('.pu-rowHead > .pu-statusIcon').length === 0, 'account rows have no active green dot or inline status glyph after the label')
  const accountIcons = [...page.container.querySelectorAll('.pu-accountIcon')]
  check(accountIcons.length === 3 && accountIcons.every((node) => node === node.parentElement?.firstElementChild && node.querySelector('svg')?.getAttribute('viewBox') === '0 0 16 16' && node.querySelector('svg')?.getAttribute('width') === '16' && node.querySelector('svg')?.getAttribute('aria-hidden') === 'true' && (node.textContent ?? '') === ''), 'every account row starts with the hidden decorative 16px user glyph', accountIcons.map((node) => node.outerHTML.slice(0, 110)).join(' / '))
  const userGlyph = accountIcons[0]?.querySelector('svg')
  check(userGlyph?.querySelector('circle')?.getAttribute('r') === '2.75' && userGlyph?.querySelector('path')?.getAttribute('d') === 'M1.5 14C1.5 10.75 4.75 9.5 8 9.5C11.25 9.5 14.5 10.75 14.5 14', 'the account glyph uses the native user-outline head and shoulder artwork', userGlyph?.innerHTML.slice(0, 220))
  const availableIcons = [rows[0], rows[2]].map((row) => row?.querySelector('.pu-rowStatus > .pu-statusIcon'))
  check(availableIcons.every((icon) => icon?.getAttribute('data-tone') === 'ok' && icon?.getAttribute('aria-label') === 'Available' && (icon?.textContent ?? '') === '' && icon?.querySelector('svg circle')?.getAttribute('r') === '6.25' && icon?.querySelector('svg path')?.getAttribute('d') === 'm5.2 8.2 1.9 1.9 3.7-4.1') && [rows[0], rows[2]].every((row) => row?.querySelector('.pu-rowStatus')?.lastElementChild === row?.querySelector('.pu-rowStatus > .pu-statusIcon')), 'each usable account ends with the green circled-check status icon and localized Available tooltip', availableIcons.map((icon) => icon?.outerHTML.slice(0, 150)).join(' / '))
  const meters = [...metered.querySelectorAll('[role="progressbar"]')]
  check(meters.length === 3, 'the metered row carries three progress bars', String(meters.length))
  check(meters.map((node) => node.getAttribute('aria-valuenow')).join(',') === '4,21,100', 'each bar reports its window', meters.map((node) => node.getAttribute('aria-valuenow')).join(','))
  check(meters.map((node) => node.querySelector('.pu-fill')?.style.width).join(',') === '4%,21%,100%', 'each fill matches its percentage', meters.map((node) => node.querySelector('.pu-fill')?.style.width).join(','))
  check(metered.querySelectorAll('.pu-pct').length === 0 && [...metered.querySelectorAll('.pu-meter')].every((node) => (node.textContent ?? '') === ''), 'quota meters omit visible percentages and period abbreviations, leaving only icons and bars', metered.querySelector('.pu-quotaMeters')?.textContent)
  const quotaMetersCss = SOURCE.match(/\.pu-quotaMeters\{[^}]+\}/)?.[0] ?? ''
  const quotaSummaryCss = SOURCE.match(/\.pu-quotaSummary\{[^}]+\}/)?.[0] ?? ''
  check(quotaMetersCss.includes('max-width:196px') && quotaSummaryCss.includes('margin-left:auto') && quotaSummaryCss.includes('flex:none') && SOURCE.includes(".pu-line > .pu-metric[data-kind='failures']{margin-left:auto}"), 'quota bars stay in a bounded left group while quota reset and failures anchor right', quotaMetersCss + ' / ' + quotaSummaryCss)
  const limitedSummary = metered.querySelector('.pu-quotaSummary')
  check(limitedSummary?.getAttribute('data-tone') === 'danger' && limitedSummary?.textContent === 'Rate limited', 'a rate-limited window owns the quota row right side', limitedSummary?.outerHTML)
  const accountCard = globalThis.__dshHoverCards.findLast((card) => card.title === '主账号' && card.caption === 'OpenCode Go')
  const monthlyDetail = accountCard?.rows.find(([label]) => label === 'Monthly')?.[1] ?? ''
  check(limitedSummary?.getAttribute('title') === null && metered?.getAttribute('data-dsh') === 'HoverCard' && accountCard?.tone === 'error' && accountCard?.status === FRIENDLY_QUOTA && accountCard?.rows.length === 9 && monthlyDetail.includes('100%') && monthlyDetail.includes(`${DOLLAR}40.00 / ${DOLLAR}60.00`) && monthlyDetail.includes('Rate limited') && monthlyDetail.includes(localStamp(METERS[2].resetsAt)) && !monthlyDetail.includes(METERS[2].resetsAt), 'one full-row official HoverCard names every quota window and shows the rate-limited month with local reset time', JSON.stringify(accountCard))
  check(meters[2]?.querySelector('.pu-fill')?.getAttribute('class')?.includes('pu-gaugeFillDanger'), 'a fully used, rate-limited window fills with the danger tone', meters[2]?.querySelector('.pu-fill')?.getAttribute('class'))
  check((meters[0]?.getAttribute('aria-valuetext') ?? '') === `4% · ${DOLLAR}0.00 / ${DOLLAR}12.00`, 'the accessible value carries the dollars', meters[0]?.getAttribute('aria-valuetext'))
  const fiveHourDetail = accountCard?.rows.find(([label]) => label === '5-hour')?.[1] ?? ''
  check(fiveHourDetail.includes('4%') && fiveHourDetail.includes(`${DOLLAR}0.00 / ${DOLLAR}12.00`) && fiveHourDetail.includes('resets in 2 h') && fiveHourDetail.includes(localStamp(METERS[0].resetsAt)) && !fiveHourDetail.includes(METERS[0].resetsAt), 'the row rich card shows each quota window, dollars and reset time converted to local time', fiveHourDetail)
  const fiveHourSegments = accountCard?.rows.find(([label]) => label === '5-hour')?.[2] ?? []
  const monthlySegments = accountCard?.rows.find(([label]) => label === 'Monthly')?.[2] ?? []
  check(JSON.stringify(fiveHourSegments) === JSON.stringify(['4% · $0.00 / $12.00', 'resets in 2 h', localStamp(METERS[0].resetsAt)]) && JSON.stringify(monthlySegments) === JSON.stringify(['100% · $40.00 / $60.00', 'resets in 20 d', 'Rate limited', localStamp(METERS[2].resetsAt)]) && SOURCE.includes('.ph-rowLine{display:block;white-space:normal;overflow-wrap:anywhere}') && /\.ph-statusText\{[^}]*text-wrap:balance/.test(SOURCE), 'quota usage, countdown, throttled state and local reset time occupy intentional block lines that wrap across lines with white-space:normal and break a value mid-token only when overflow-wrap:anywhere requires it while status copy balances without an orphan', JSON.stringify({ fiveHourSegments, monthlySegments }))
  check([...metered.querySelectorAll('.pu-meterTag')].every((node) => (node.textContent ?? '') === '') && [...metered.querySelectorAll('.pu-quotaMeters [role="progressbar"]')].map((node) => node.getAttribute('aria-label')).join(',') === '5-hour,Weekly,Monthly', 'quota tags are icon-only while progressbars retain the full localized window names', [...metered.querySelectorAll('.pu-quotaMeters [role="progressbar"]')].map((node) => node.getAttribute('aria-label')).join(','))
  const periodTags = [...metered.querySelectorAll('.pu-meterTag')]
  const periodGlyphs = periodTags.map((node) => node.firstElementChild)
  check(periodGlyphs.every((svg) => svg?.tagName.toLowerCase() === 'svg' && svg.getAttribute('width') === '12' && svg.getAttribute('height') === '12' && svg.getAttribute('aria-hidden') === 'true' && svg.getAttribute('viewBox') === '0 0 16 16'), 'each quota tag is a hidden 12px outline period glyph with no text', periodGlyphs.map((svg) => svg?.outerHTML.slice(0, 100)).join(' / '))
  check(periodGlyphs[0]?.querySelector('circle')?.getAttribute('r') === '6.5' && periodGlyphs[0]?.querySelector('path')?.getAttribute('d') === 'M8 4V8.5L11 10', 'the 5-hour window uses the native clock-outline artwork')
  check(periodGlyphs[1]?.querySelector('rect') !== null && periodGlyphs[1]?.querySelector('path[d="M5.1 10.1h5.8"]') !== null && (periodGlyphs[1]?.innerHTML ?? '').includes('M2.25 6.5h11.5'), 'the weekly window uses a matching calendar with one range bar')
  check(periodGlyphs[2]?.querySelectorAll('circle').length === 6 && periodGlyphs[2]?.querySelector('rect') !== null && (periodGlyphs[2]?.innerHTML ?? '').includes('M2.25 6.5h11.5'), 'the monthly window uses a matching calendar with a six-dot date grid')
  check(metered.querySelector('.pu-balance')?.textContent === `${DOLLAR}12.34`, 'the account keeps its prepaid balance', metered.querySelector('.pu-balance')?.textContent)

  const usage = metered.querySelector('.pu-usage')
  const usageLines = [...metered.querySelectorAll('.pu-usageLines > .pu-line')]
  const metrics = [...metered.querySelectorAll('.pu-metric')]
  check(usageLines.length === 2 && usageLines.map((line) => [...line.querySelectorAll('.pu-metric')].map((node) => node.getAttribute('data-kind')).join(',')).join('|') === 'tokens,input,output|requests,failures', 'tokens and requests occupy separate lines; input/output sit with total tokens', usageLines.map((line) => line.textContent).join(' / '))
  check(metrics.length === 5 && metrics.every((node) => node.querySelector('.pu-metricIcon svg') !== null && node.querySelector('.pu-metricValue') !== null && node.querySelector('.pu-metricIcon svg').getAttribute('width') === '14' && (node.querySelector('.pu-metricValue')?.textContent ?? '').length > 0), 'five icon-value metrics use native-scale 14px glyphs and visible numeric values')
  const metricShapes = metrics.map((node) => node.querySelector('.pu-metricIcon svg')?.innerHTML ?? '')
  check(metricShapes[0]?.includes('M13.1967 5.1869') && metricShapes[3]?.includes('M4.74024 9.11029'), 'total tokens uses the conversation database glyph and requests uses the native paper plane')
  const leadingGlyphs = [metrics[0], metrics[3]].map((node) => node.querySelector('.pu-metricIcon svg'))
  check(leadingGlyphs.every((svg) => svg?.getAttribute('width') === '14' && svg?.getAttribute('height') === '14') && leadingGlyphs[1]?.getAttribute('viewBox') === '0 .5 15 15', 'token and request rows align their leading glyphs in identical 14px slots using the native paper-plane viewBox', leadingGlyphs.map((svg) => `${svg?.getAttribute('viewBox')} ${svg?.getAttribute('width')}x${svg?.getAttribute('height')}`).join(' / '))
  check(metricShapes[1]?.includes('M8 13V3.25') && metricShapes[2]?.includes('M8 3V12.75'), 'input and output tokens use up and down arrows respectively')
  const totalCompact = splitCompact(15_000)
  const inputCompact = splitCompact(12_000)
  const exactOutput = exact(3_000)
  check(metrics.map((node) => node.querySelector('.pu-metricValue')?.textContent).join(',') === [totalCompact.text, inputCompact.text, exactOutput, '12', '1'].join(','), 'total, input, output, requests and failures keep their own numeric values', metrics.map((node) => node.querySelector('.pu-metricValue')?.textContent).join(','))
  const compactUnits = metrics.map((node) => node.querySelector('.pu-metricUnit')).filter(Boolean)
  check(compactUnits.length === 2 && totalCompact.unit.length > 0 && compactUnits.every((node) => node.textContent === totalCompact.unit) && metrics.map((node) => node.querySelector('.pu-metricNumber')?.textContent).join(',') === [totalCompact.number, inputCompact.number, exactOutput, '12', '1'].join(','), 'each compact unit is a separate span so its weight does not inherit the major-total weight', compactUnits.map((node) => node.textContent).join(','))
  check(metrics.filter((node) => node.hasAttribute('data-major')).map((node) => node.getAttribute('data-kind')).join(',') === 'tokens,requests', 'total tokens and requests are the two primary metrics')
  check(metrics[4]?.parentElement === usageLines[1] && metrics[4] === usageLines[1]?.lastElementChild, 'failures sit at the right end of the request row', usageLines[1]?.textContent)
  check((usage?.textContent ?? '') === `${totalCompact.text}${inputCompact.text}${exactOutput}121` && !(usage?.textContent ?? '').includes('Tokens today') && !(usage?.textContent ?? '').includes('Requests') && metered.querySelector('.pu-statLabel') === null, 'the two-line block shows only icons and values, with no visible prose captions', usage?.textContent)
  check(metrics.map((node) => node.getAttribute('aria-label')).join('|') === `Total tokens today: ${totalCompact.text}|Input tokens today: ${inputCompact.text}|Output tokens today: ${exactOutput}|Requests today: 12|Failures today: 1` && metrics.every((node) => node.getAttribute('title') === null), 'every icon metric keeps a full accessible label without a native browser title', metrics.map((node) => node.getAttribute('aria-label')).join(' | '))
  check(usage?.getAttribute('title') === null && accountCard?.rows.slice(-5).map(([label, value]) => `${label}=${value}`).join('|') === `Total tokens=${exact(15000)}|Input tokens=${exact(12000)}|Output tokens=${exact(3000)}|Requests=12|Failures=1` && page.container.querySelectorAll('[data-dsh="HoverCard"]').length === 3, 'each account has one full-row official rich card exposing exact token, request and failure counts', JSON.stringify(accountCard))
  check(rows[2]?.querySelectorAll('.pu-metric[data-zero]').length === 5, 'an idle account recedes all five zero-valued metrics')
  const spark = metered.querySelector('.pu-spark')
  check(spark?.querySelectorAll('rect').length === 14, 'the sparkline draws 14 bars', String(spark?.querySelectorAll('rect').length))
  check(usageLines[0]?.lastElementChild === spark && usageLines[1]?.querySelector('.pu-spark') === null, 'the token sparkline shares the token-usage row instead of floating between the two rows', usageLines.map((line) => line.lastElementChild?.getAttribute('class')).join(' / '))
  check((spark?.getAttribute('aria-label') ?? '').includes('Daily tokens'), 'the sparkline is described for assistive tech', spark?.getAttribute('aria-label'))
  const errorIcon = metered.querySelector('.pu-rowStatus > .pu-statusIcon')
  check(errorIcon?.getAttribute('data-tone') === 'error' && metered.querySelector('.pu-rowStatus')?.lastElementChild === errorIcon, 'an unavailable account ends its row with the red error status icon, not a paragraph', errorIcon?.getAttribute('data-tone'))
  const errorLabel = errorIcon?.getAttribute('aria-label') ?? ''
  check(errorLabel === FRIENDLY_QUOTA && !errorLabel.includes('QUOTA') && !errorLabel.includes('TypeError') && !errorLabel.includes('sk-secret') && !errorLabel.includes('/srv/'), 'the error icon carries a friendly localized quota message instead of the raw exception or code', errorLabel)
  check(!(metered.textContent ?? '').includes('TypeError') && !(metered.textContent ?? '').includes('socket') && !(metered.textContent ?? '').includes('sk-secret'), 'raw exception text and secrets stay out of the visible row layout')
  check(errorIcon?.getAttribute('data-dsh-hovercard') === null && errorIcon?.getAttribute('title') === null && metered?.getAttribute('data-dsh-hovercard') === '主账号' && accountCard?.grouped === true && accountCard?.side === 'start' && accountCard?.gap === 16 && accountCard?.surface === 'theme' && accountCard?.openDelayMs === 220 && accountCard?.rows.length === 9 && !JSON.stringify(accountCard).includes('TypeError') && !JSON.stringify(accountCard).includes('sk-secret'), 'the full account row owns the official theme HoverCard with the same 16px gap as Forge; its status and metrics stay sanitized and the icon keeps only its aria-label', JSON.stringify(accountCard))
  check(SOURCE.includes('.pu-rows>span{margin-left:-6px;margin-right:-8px}') && rowsCss.includes('padding:0 8px 6px 6px') && SOURCE.includes('.pu-row{position:relative;display:flex;flex-direction:column;gap:3px;min-width:0;padding:4px 8px 6px 6px}') && SOURCE.includes(".pu-rows>span + span>.pu-row::before{content:'';position:absolute;top:0;left:6px;right:8px;height:.5px;background:var(--dsw-alias-border-l1)}"), 'like Forge, the HoverCard wrapper spans the filled provider block edge-to-edge so gap 16 is measured from that visible block edge; matching li padding restores every row child to its original column and the divider keeps its original inset')
  check(page.container.querySelector('.pu-tooltip') === null && !SOURCE.includes('.pu-tooltip') && !SOURCE.includes('@keyframes pu-tooltip-in'), 'the legacy hand-built tooltip and its per-element mouse state are removed')
  check(rows[2]?.querySelector('.pu-spark') === null, 'an account without day buckets draws no sparkline')
  check(rows[2]?.querySelector('[role="progressbar"]') === null, 'an account without a probe draws no meters')

  const fallback = rows[0]?.querySelector('.pu-fields')
  check(fallback !== null && fallback.querySelectorAll('[role="progressbar"]').length === 0, 'a balance-only account draws labelled fields, not bars')
  check((fallback?.textContent ?? '').includes(`${DOLLAR}5.00 CNY`) && (fallback?.textContent ?? '').includes(`${DOLLAR}1.00 CNY`), 'the fields carry the balances', fallback?.textContent)
  await page.unmount()
}

// ------------------------------------------- 2b. healthy quota right-side reset
{
  const healthy = snapshot()
  const healthyMeters = structuredClone(METERS)
  healthyMeters[2].percent = 62
  healthyMeters[2].status = 'ok'
  healthy.balances['opencode-go::OPENCODE_GO_API_KEY'].meters = healthyMeters
  usageResponder = () => jsonResponse(200, healthy)
  const page = await mount('en')
  const row = page.container.querySelectorAll('.pu-row')[1]
  const summary = row?.querySelector('.pu-quotaSummary')
  check(summary?.getAttribute('data-tone') === 'neutral' && (summary?.textContent ?? '') === 'resets in 2 h', 'a healthy quota row uses its right side for the nearest reset countdown', summary?.textContent)
  const healthyCard = globalThis.__dshHoverCards.findLast((card) => card.title === '主账号' && card.caption === 'OpenCode Go')
  const healthyFiveHour = healthyCard?.rows.find(([label]) => label === '5-hour')?.[1] ?? ''
  check(summary?.querySelector('.pu-quotaSummaryIcon svg path')?.getAttribute('d') === 'M8 4V8.5L11 10' && summary?.getAttribute('title') === null && healthyCard?.tone === 'ok' && healthyCard?.status === 'Available' && row?.querySelector('.pu-rowStatus > .pu-statusIcon')?.getAttribute('data-tone') === 'ok' && healthyFiveHour.includes('4%') && healthyFiveHour.includes('resets in 2 h') && healthyFiveHour.includes(localStamp(METERS[0].resetsAt)) && !healthyFiveHour.includes(METERS[0].resetsAt), 'a newer healthy probe clears the older quota error while keeping the reset clock, healthy window usage and local reset time', JSON.stringify(healthyCard))
  check(row?.querySelectorAll('.pu-pct').length === 0 && row?.querySelectorAll('[role="progressbar"]').length === 3, 'healthy bars keep their accessible progress values without visible percentages', row?.querySelector('.pu-quota')?.textContent)
  await page.unmount()
  const zh = await mount('zh')
  const zhHealthyRow = zh.container.querySelectorAll('.pu-row')[1]
  const zhHealthySummary = zhHealthyRow?.querySelector('.pu-quotaSummary')
  const zhCard = globalThis.__dshHoverCards.findLast((card) => card.title === '主账号' && card.caption === 'OpenCode Go')
  const zhFiveHour = zhCard?.rows.find(([label]) => label === '5 小时')?.[1] ?? ''
  check([...zhHealthyRow.querySelectorAll('.pu-meterTag')].every((node) => (node.textContent ?? '') === '') && [...zhHealthyRow.querySelectorAll('.pu-quotaMeters [role="progressbar"]')].map((node) => node.getAttribute('aria-label')).join(',') === '5 小时,每周,每月' && zhHealthySummary?.textContent === '2 小时后重置' && zhHealthySummary?.getAttribute('title') === null && zhCard?.tone === 'ok' && zhCard?.status === '可用' && zhFiveHour.includes('4%') && zhFiveHour.includes('2 小时后重置'), 'recovered quota rows keep icon-only tags and localize the available status, window names and countdown through the Chinese dictionary', JSON.stringify(zhCard))
  await zh.unmount()
}

// ------------------------------------------- 2b2. recovery requires newer, complete evidence
{
  const older = snapshot()
  const olderMeters = structuredClone(METERS)
  olderMeters[2].percent = 62
  olderMeters[2].status = 'ok'
  older.balances['opencode-go::OPENCODE_GO_API_KEY'].meters = olderMeters
  older.balances['opencode-go::OPENCODE_GO_API_KEY'].fetchedAt = NOW - 600_000
  usageResponder = () => jsonResponse(200, older)
  const page = await mount('en')
  const label = page.container.querySelectorAll('.pu-row')[1]?.querySelector('.pu-rowStatus > .pu-statusIcon')?.getAttribute('aria-label')
  check(label === FRIENDLY_QUOTA, 'a healthy cached probe older than the quota failure does not clear that failure', label)
  await page.unmount()
}
{
  const newerFailure = snapshot()
  const healthyMeters = structuredClone(METERS)
  healthyMeters[2].percent = 62
  healthyMeters[2].status = 'ok'
  newerFailure.balances['opencode-go::OPENCODE_GO_API_KEY'].meters = healthyMeters
  newerFailure.accounts[0].lastError.at = NOW - 60_000
  usageResponder = () => jsonResponse(200, newerFailure)
  const page = await mount('en')
  const label = page.container.querySelectorAll('.pu-row')[1]?.querySelector('.pu-rowStatus > .pu-statusIcon')?.getAttribute('aria-label')
  check(label === FRIENDLY_QUOTA, 'a quota failure newer than the cached healthy reading stays visible', label)
  await page.unmount()
}
{
  const reset = snapshot()
  const windowMeters = structuredClone(METERS)
  windowMeters[0] = { ...windowMeters[0], percent: 100, status: 'rate-limited', resetsAt: new Date(NOW - 1_000).toISOString() }
  windowMeters[2].percent = 62
  windowMeters[2].status = 'ok'
  const reading = reset.balances['opencode-go::OPENCODE_GO_API_KEY']
  reading.meters = windowMeters
  reading.fetchedAt = NOW - 7_200_000
  reset.accounts[0].lastError = { code: 'RATE_LIMITED', message: RAW_REQUEST_ERROR, at: NOW - 3_600_000 }
  usageResponder = () => jsonResponse(200, reset)
  const page = await mount('en')
  const row = page.container.querySelectorAll('.pu-row')[1]
  const first = row?.querySelector('[role="progressbar"]')
  const summary = row?.querySelector('.pu-quotaSummary')
  const card = globalThis.__dshHoverCards.findLast((entry) => entry.title === '主账号' && entry.caption === 'OpenCode Go')
  const fiveHour = card?.rows.find(([label]) => label === '5-hour')?.[1] ?? ''
  check(row?.querySelector('.pu-rowStatus > .pu-statusIcon')?.getAttribute('data-tone') === 'ok' && card?.tone === 'ok' && card?.status === 'Available' && first?.getAttribute('aria-valuenow') === '0' && first?.getAttribute('aria-valuetext') === '0%' && summary?.textContent === 'resets in 3 d' && fiveHour === '0%' && !JSON.stringify(card).includes('Rate limited'), 'a cached throttled window past its scheduled reset renders empty and recovers the stale rate-limit marker before the next probe', JSON.stringify(card))
  await page.unmount()
}

// ------------------------------------------- 2c. amber availability when balance is unknown
{
  const warned = snapshot()
  warned.accounts[0].lastError = null
  warned.balances['opencode-go::OPENCODE_GO_API_KEY'].ok = false
  warned.balances['opencode-go::OPENCODE_GO_API_KEY'].error = 'HTTP 503'
  usageResponder = () => jsonResponse(200, warned)
  const page = await mount('en')
  const row = page.container.querySelectorAll('.pu-row')[1]
  const status = row?.querySelector('.pu-rowStatus')
  const icon = status?.querySelector(':scope > .pu-statusIcon')
  const warnedLabel = icon?.getAttribute('aria-label') ?? ''
  check(icon?.getAttribute('data-tone') === 'warn' && warnedLabel === 'Balance unavailable' && !warnedLabel.includes('HTTP') && status?.lastElementChild === icon && page.container.querySelector('.pu-current') === null, 'without a request error the trailing icon turns amber with only the localized balance-unavailable phrase', warnedLabel)
  await page.unmount()
}

// ------------------------------------------- 2c2. stale cached reading keeps the quota row
{
  const stale = snapshot()
  stale.accounts[0].lastError = null
  const reading = stale.balances['opencode-go::OPENCODE_GO_API_KEY']
  reading.ok = false
  reading.stale = true
  reading.lastOkAt = NOW - 600_000
  reading.error = 'TypeError: upstream socket reset at /srv/provider/stream.js:42'
  usageResponder = () => jsonResponse(200, stale)
  const page = await mount('en')
  const row = page.container.querySelectorAll('.pu-row')[1]
  const meters = [...row.querySelectorAll('.pu-quotaMeters [role="progressbar"]')]
  const status = row.querySelector('.pu-rowStatus > .pu-statusIcon')
  check(meters.length === 3 && meters.map((node) => node.getAttribute('aria-valuenow')).join(',') === '4,21,100' && row.querySelectorAll('.pu-meterTag svg').length === 3, 'a failed refresh marked stale keeps the cached three quota meters instead of blanking the row', meters.map((node) => node.getAttribute('aria-valuenow')).join(','))
  check(status?.getAttribute('data-tone') === 'warn' && status?.getAttribute('aria-label') === 'Balance unavailable' && !(row.textContent ?? '').includes('TypeError') && !(row.textContent ?? '').includes('/srv/'), 'stale cached meters remain visibly distinct through the amber availability icon without showing the probe exception', status?.outerHTML.slice(0, 180))
  await page.unmount()
}

// ------------------------------------------- 2c3. expired stale meters never render as 0%
{
  // Case A: every cached meter crossed its reset before the refresh failed.
  // The stale account is the only row on the page so the zero counts below are page-wide.
  const base = snapshot()
  const stale = snapshot({ providers: [base.providers[0]], accounts: [base.accounts[0]], balances: { 'opencode-go::OPENCODE_GO_API_KEY': base.balances['opencode-go::OPENCODE_GO_API_KEY'] } })
  stale.accounts[0].lastError = null
  const reading = stale.balances['opencode-go::OPENCODE_GO_API_KEY']
  reading.ok = false
  reading.stale = true
  reading.lastOkAt = NOW - 86_400_000
  reading.error = 'grok usage: this CLI route cannot read the plan limit; retained the last cached reading'
  reading.fields = [
    { key: 'plan', value: 'GrokPro' },
    { key: 'weeklyReset', value: new Date(NOW - 86_400_000).toISOString() },
  ]
  reading.meters = structuredClone(METERS).map((meter) => ({ ...meter, resetsAt: new Date(NOW - 86_400_000).toISOString() }))
  usageResponder = () => jsonResponse(200, stale)
  const page = await mount('en')
  const row = page.container.querySelector('.pu-block[data-provider="opencode-go"] .pu-row')
  const card = globalThis.__dshHoverCards.findLast((entry) => entry.title === '主账号' && entry.caption === 'OpenCode Go')
  check(row !== null && page.container.querySelectorAll('[role="progressbar"]').length === 0, 'a stale reading whose windows all expired draws no quota bars at all', String(page.container.querySelectorAll('[role="progressbar"]').length))
  check(row?.querySelectorAll('.pu-fields').length === 0 && page.container.querySelectorAll('.pu-fields').length === 0, 'expired stale meters suppress the cached field fallback instead of printing stale plan fields', page.container.querySelector('.pu-fields')?.textContent)
  const status = row?.querySelector('.pu-rowStatus > .pu-statusIcon')
  check(status?.getAttribute('data-tone') === 'warn' && status?.getAttribute('aria-label') === 'Balance unavailable', 'only the amber balance-unavailable status icon remains for an all-expired stale reading', status?.outerHTML.slice(0, 160))
  const labels = (card?.rows ?? []).map(([label]) => label)
  const values = (card?.rows ?? []).map(([, value]) => String(value))
  check(card !== undefined && card.tone === 'warn' && card.status === 'Balance unavailable' && labels.every((label) => label !== '5-hour' && label !== 'Weekly' && label !== 'Monthly') && values.every((value) => !value.includes('0%')), 'the account HoverCard shows no 0% weekly or 5-hour row for an expired stale reading', JSON.stringify(card))
  await page.unmount()
}
{
  // Case B: only the 5-hour window expired; weekly and monthly are still in the future.
  const stale = snapshot()
  stale.accounts[0].lastError = null
  const reading = stale.balances['opencode-go::OPENCODE_GO_API_KEY']
  reading.ok = false
  reading.stale = true
  reading.lastOkAt = NOW - 60_000
  reading.error = 'TypeError: upstream socket reset at /srv/provider/stream.js:42'
  const meters = structuredClone(METERS)
  meters[0].resetsAt = new Date(NOW - 1_000).toISOString()
  meters[1].resetsAt = new Date(NOW + 3 * 86_400_000).toISOString()
  meters[2].resetsAt = new Date(NOW + 20 * 86_400_000).toISOString()
  reading.meters = meters
  usageResponder = () => jsonResponse(200, stale)
  const page = await mount('en')
  const row = page.container.querySelectorAll('.pu-row')[1]
  const bars = [...page.container.querySelectorAll('[role="progressbar"]')]
  check(bars.length === 2 && bars.map((node) => node.getAttribute('aria-valuenow')).join(',') === '21,100', 'a stale reading drops only its expired 5-hour window and keeps the two unexpired bars at 21 and 100', bars.map((node) => node.getAttribute('aria-valuenow')).join(','))
  check(bars.map((node) => node.getAttribute('aria-label')).join(',') === 'Weekly,Monthly' && row?.querySelector('.pu-quotaSummary')?.textContent === 'Rate limited' && row?.querySelector('.pu-quotaSummary')?.getAttribute('data-tone') === 'danger', 'the surviving stale meters keep their original window identity, percent and throttled status', JSON.stringify({ labels: bars.map((node) => node.getAttribute('aria-label')), summary: row?.querySelector('.pu-quotaSummary')?.textContent }))
  await page.unmount()
}
{
  // Case C: Grok Build has no quota probe; local token and request counts still show.
  const grok = snapshot({
    providers: [{ id: 'grok-build', name: 'Grok Build', catalog: false, balanceKind: 'grok-build', activeRef: 'GROK_BUILD_OAUTH' }],
    accounts: [{
      providerId: 'grok-build', providerName: 'Grok Build', ref: 'GROK_BUILD_OAUTH', label: 'grok@example.test', active: true,
      requests: 12, failures: 1, switches: 0, input: 5000, output: 1200, cacheRead: 20000, cacheWrite: 0, reasoning: 300,
      lastUsedAt: NOW - 60_000, lastError: null,
      days: { [day()]: { requests: 4, failures: 0, input: 1000, output: 250, cacheRead: 2000, cacheWrite: 0 } },
    }],
    balances: {},
  })
  usageResponder = () => jsonResponse(200, grok)
  const page = await mount('en')
  const block = page.container.querySelector('.pu-block[data-provider="grok-build"]')
  const info = block?.querySelector('.pu-blockHead .pu-statusIcon')
  check(info?.getAttribute('data-tone') === 'info' && (info?.getAttribute('aria-label') ?? '').includes('No quota API'), 'a grok-build provider without a quota probe shows the blue info no-quota hint in its header', info?.outerHTML.slice(0, 200))
  check(page.container.querySelectorAll('[role="progressbar"]').length === 0 && page.container.querySelector('.pu-fields') === null, 'grok-build draws no quota bars and no fallback balance fields', page.container.querySelector('.pu-quota')?.textContent)
  const row = block?.querySelector('.pu-row')
  const status = row?.querySelector('.pu-rowStatus > .pu-statusIcon')
  check(row !== null && status?.getAttribute('data-tone') === 'ok' && status?.getAttribute('aria-label') === 'Available' && status?.querySelector('svg path')?.getAttribute('d') === 'm5.2 8.2 1.9 1.9 3.7-4.1', 'the grok-build account keeps the green Available check icon without a balance reading', status?.outerHTML.slice(0, 180))
  const metrics = [...(row?.querySelectorAll('.pu-metric') ?? [])]
  const metricValues = metrics.map((node) => node.querySelector('.pu-metricValue')?.textContent)
  check(metrics.length === 5 && metricValues.join(',') === [exact(3250), exact(3000), exact(250), exact(4), '0'].join(','), 'the grok-build row renders real today token and request metrics (3250 tokens, 3000 input, 250 output, 4 requests)', metricValues.join(','))
  check(metrics.filter((node) => !node.hasAttribute('data-zero')).map((node) => node.getAttribute('data-kind')).join(',') === 'tokens,input,output,requests' && metrics[3]?.getAttribute('aria-label') === 'Requests today: 4' && metrics.every((node) => (node.querySelector('.pu-metricValue')?.textContent ?? '').length > 0), 'the non-zero token and request metrics stay visible and accessible', metrics.map((node) => node.getAttribute('aria-label')).join(' | '))
  await page.unmount()
}

// ------------------------------------------- 2d. every request failure class is sanitized
{
  const cases = [
    ['AUTH', 'Credentials were rejected. Check the key or sign in again.'],
    ['RATE_LIMITED', 'Too many requests. Retry later or switch accounts.'],
    ['MISSING_CREDENTIAL', 'Credentials are missing. Configure a valid key or switch accounts.'],
    ['EUPSTREAM_INTERNAL', 'The request failed. Retry later or switch accounts.'],
  ]
  for (const [code, expected] of cases) {
    const broken = snapshot()
    broken.accounts[0].lastError = { code, message: RAW_REQUEST_ERROR, at: NOW }
    usageResponder = () => jsonResponse(200, broken)
    const page = await mount('en')
    const label = page.container.querySelectorAll('.pu-row')[1]?.querySelector('.pu-rowStatus > .pu-statusIcon')?.getAttribute('aria-label') ?? ''
    check(label === expected && !label.includes('TypeError') && !label.includes('/srv/') && !label.includes('sk-secret') && !label.includes(code), `request failure ${code} becomes its localized friendly message without code or exception`, label)
    await page.unmount()
  }
}

// --------------------------------------------------------- 3. empty and errors
{
  usageResponder = () => jsonResponse(200, { updatedAt: 0, providers: [], accounts: [], balances: {} })
  const empty = await mount()
  check(empty.container.querySelectorAll('.pu-block').length === 0, 'an empty snapshot draws no blocks')
  check((empty.container.querySelector('.pu-empty')?.textContent ?? '').length > 0, 'an empty snapshot explains itself', empty.container.querySelector('.pu-empty')?.textContent)
  await empty.unmount()
}
{
  usageResponder = () => jsonResponse(404, {})
  const unsupported = await mount()
  const unsupportedState = unsupported.container.querySelector('.pu-state')
  const unsupportedIcon = unsupportedState?.querySelector('.pu-statusIcon')
  check((unsupportedState?.textContent ?? '').includes('Usage unavailable'), 'a 404 shows a short unavailable state', unsupportedState?.textContent)
  check((unsupportedIcon?.getAttribute('aria-label') ?? '').includes('does not provide the usage service'), 'the unsupported tooltip explains the Host has no usage service', unsupportedIcon?.getAttribute('aria-label'))
  check(unsupportedIcon?.getAttribute('data-tone') === 'info', 'the unsupported state uses an info icon', unsupportedIcon?.getAttribute('data-tone'))
  check([...unsupported.container.querySelectorAll('button')].some((node) => (node.textContent ?? '').trim() === 'Retry'), 'the unsupported state offers retry')
  await unsupported.unmount()
}
{
  usageResponder = () => jsonResponse(200, '<html>not json</html>')
  const broken = await mount()
  const state = broken.container.querySelector('.pu-state')
  const icon = state?.querySelector('.pu-statusIcon')
  check((state?.textContent ?? '').includes('Usage unavailable'), 'a non-JSON body shows a short unavailable state', state?.textContent)
  check((icon?.getAttribute('aria-label') ?? '').includes('not JSON'), 'the error icon aria-label carries the parse failure', icon?.getAttribute('aria-label'))
  check(!(state?.textContent ?? '').includes('not JSON'), 'the verbose parse failure stays out of the visible layout')
  check(icon?.getAttribute('data-dsh-hovercard') === null && icon?.getAttribute('title') === null && globalThis.__dshHoverCards.length === 0, 'load failures show the plain error icon and Retry action without a dangling row HoverCard')
  await broken.unmount()
}

// ------------------------------------------------------------ 4. refresh flows
{
  usageResponder = () => jsonResponse(200, snapshot())
  const page = await mount()
  const before = fetchCalls.filter((call) => call.url === USAGE).length
  // The local snapshot refresh is gone by design: opening the panel reads once and
  // a slow poll keeps it fresh, so only the balance action stays in the header.
  const localRefresh = [...page.container.querySelectorAll('button')].find((node) => (node.textContent ?? '').trim() === 'Refresh')
  check(localRefresh === undefined, 'the panel no longer offers a local refresh')
  check(before >= 1, 'mounting the panel read the snapshot once', String(before))
  balanceResponder = () => jsonResponse(200, snapshot())
  const balanceButton = [...page.container.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === 'Refresh balances')
  check(balanceButton?.querySelector('svg') !== null && (balanceButton?.textContent ?? '').trim() === '' && balanceButton?.getAttribute('title') === null && balanceButton?.getAttribute('data-dsh-tooltip') === 'Refresh balances', 'the balance action is an icon-only 24px button with an accessible label and the official Tooltip', balanceButton?.outerHTML.slice(0, 240))
  await act(async () => { balanceButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await flush(8)
  const posted = fetchCalls.find((call) => call.method === 'POST')
  check(posted?.url === BALANCE, 'the balance button posts to the balance route', posted?.url)
  const statusIcon = page.container.querySelector('[role="status"] .pu-statusIcon')
  check((statusIcon?.getAttribute('aria-label') ?? '').toLowerCase().includes('refreshed'), 'a balance refresh reports success through a status icon', statusIcon?.getAttribute('aria-label'))
  check(statusIcon?.getAttribute('data-tone') === 'ok', 'the successful balance refresh uses a check tone', statusIcon?.getAttribute('data-tone'))
  await page.unmount()
}

// ------------------------------------------------------------ 5. poll lifecycle
{
  usageResponder = () => jsonResponse(200, snapshot())
  const page = await mount()
  const pollers = intervals.filter((timer) => timer.ms === POLL_MS)
  check(pollers.length === mountCount, 'every mounted panel starts one 20 s poll', String(pollers.length))
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  const before = fetchCalls.length
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, POLL_MS + 40)) })
  check(fetchCalls.length === before, 'a hidden document is not polled', String(fetchCalls.length - before))
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, get: () => 'visible' })
  await act(async () => { window.document.dispatchEvent(new window.Event('visibilitychange')) })
  await flush(6)
  check(fetchCalls.length > before, 'becoming visible refreshes once', String(fetchCalls.length - before))
  const pollId = pollers[pollers.length - 1]?.id
  await page.unmount()
  check(cleared.includes(pollId), 'the poll is cleared on unmount', `${pollId} not in [${cleared.join(',')}]`)
}

// --------------------------------------------------------------- 6. zh render
{
  usageResponder = () => jsonResponse(200, snapshot())
  const page = await mount('zh')
  const text = page.text()
  check(page.registration.declaration.label() === '用量与余额', 'the section title is translated', page.registration.declaration.label())
  const zhRow = page.container.querySelectorAll('.pu-row')[1]
  check([...zhRow.querySelectorAll('.pu-meterTag')].length === 3 && [...zhRow.querySelectorAll('.pu-meterTag')].every((node) => (node.textContent ?? '') === '') && [...zhRow.querySelectorAll('.pu-quotaMeters [role="progressbar"]')].map((node) => node.getAttribute('aria-label')).join(',') === '5 小时,每周,每月', 'the Chinese quota tags are icon-only and progressbars carry localized window names', [...zhRow.querySelectorAll('.pu-quotaMeters [role="progressbar"]')].map((node) => node.getAttribute('aria-label')).join(','))
  check(zhRow.querySelector('.pu-quotaSummary')?.textContent === '已限流' && zhRow.querySelectorAll('.pu-pct').length === 0, 'the Chinese quota row shows the right-side status without percentages', zhRow.querySelector('.pu-quota')?.textContent)
  const zhStats = [...zhRow.querySelectorAll('.pu-metric')]
  const zhTotalCompact = splitCompact(15_000)
  const zhInputCompact = splitCompact(12_000)
  check(zhStats.map((node) => node.getAttribute('aria-label')).join('|') === `今日 tokens 总量：${zhTotalCompact.text}|今日输入 tokens：${zhInputCompact.text}|今日输出 tokens：${exact(3_000)}|今日请求：12|今日失败：1`, 'the Chinese metric labels compose', zhStats.map((node) => node.getAttribute('aria-label')).join('|'))
  check(zhStats.length === 5 && zhRow.querySelectorAll('.pu-usageLines > .pu-line').length === 2 && zhRow.querySelectorAll('.pu-metricIcon svg').length === 5, 'the Chinese usage row keeps the same two-line five-metric icon structure')
  const zhAvailable = page.container.querySelectorAll('.pu-row')[2]?.querySelector('.pu-rowStatus > .pu-statusIcon')
  check(zhAvailable?.getAttribute('data-tone') === 'ok' && zhAvailable?.getAttribute('aria-label') === '可用' && page.container.querySelector('.pu-current') === null, 'the Chinese available-state tooltip is localized and replaces the removed active dot', zhAvailable?.getAttribute('aria-label'))
  const zhErrorLabel = zhRow.querySelector('.pu-rowStatus > .pu-statusIcon')?.getAttribute('aria-label') ?? ''
  check(zhErrorLabel === '额度已用尽，请等待重置或切换账号。' && !text.includes('TypeError') && !text.includes('sk-secret'), 'the Chinese request-error tooltip uses the localized friendly quota phrase without raw exception text', zhErrorLabel)
  await page.unmount()
}

// ------------------------------------------- 7. provider without a quota probe
{
  usageResponder = () => jsonResponse(200, snapshot({
    providers: [{ id: 'xai', name: 'xAI', catalog: true, activeRef: 'XAI_API_KEY' }],
    accounts: [{
      providerId: 'xai', providerName: 'xAI', ref: 'XAI_API_KEY', label: 'Grok', active: true,
      requests: 2, failures: 0, switches: 0, input: 40, output: 9, cacheRead: 0, cacheWrite: 0, reasoning: 0,
      lastUsedAt: NOW - 60_000, lastError: null, days: {},
    }],
    balances: {},
  }))
  const page = await mount()
  const xaiMark = page.container.querySelector('.pu-block[data-provider="xai"] .pu-providerMark')
  check(xaiMark?.getAttribute('data-logo') === 'xai' && xaiMark?.querySelector('svg') !== null && (xaiMark?.innerHTML ?? '').includes('fill="#fff"'), 'xAI provider carries its official white-on-black vector mark')
  const info = page.container.querySelector('.pu-blockHead .pu-statusIcon')
  check((info?.getAttribute('aria-label') ?? '').includes('No quota API'), 'a provider without a probe says so through an info tooltip', info?.getAttribute('aria-label'))
  check(info?.getAttribute('data-tone') === 'info', 'the no-quota hint uses a muted info icon', info?.getAttribute('data-tone'))
  check(page.container.querySelector('[role="progressbar"]') === null, 'no meters are invented for it')
  const xaiStats = [...page.container.querySelectorAll('.pu-metric')]
  check(xaiStats.length === 5 && xaiStats.map((node) => node.querySelector('.pu-metricValue')?.textContent).join(',') === '0,0,0,0,0' && xaiStats[3]?.getAttribute('aria-label') === 'Requests today: 0', 'today usage counts only day buckets: empty days with account.requests 2 renders today requests 0', xaiStats.map((node) => node.textContent).join(','))
  const xaiAllButton = page.container.querySelector('[data-usage-window="all"]')
  await act(async () => { xaiAllButton?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await flush(6)
  const xaiAllStats = [...page.container.querySelectorAll('.pu-metric')]
  check(xaiAllStats.length === 5 && xaiAllStats.map((node) => node.querySelector('.pu-metricValue')?.textContent).join(',') === '49,40,9,2,0' && xaiAllStats[0]?.getAttribute('aria-label') === 'All-time total tokens: 49' && xaiAllStats[3]?.getAttribute('aria-label') === 'All-time requests: 2', 'switching to all renders lifetime account totals 49/40/9/2/0', xaiAllStats.map((node) => node.textContent).join(','))
  window.localStorage.removeItem('dsh-provider-hub:usage-window')
  await page.unmount()
}

// ------------------------------------------- 8. provider and account folding
{
  usageResponder = () => jsonResponse(200, snapshot())
  const press = async (node) => { await act(async () => { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) }) }
  const stored = () => JSON.parse(window.localStorage.getItem('dsh-provider-accounts.usage.collapsed.v1') ?? '{}')
  const page = await mount('en')
  const providerButtons = () => [...page.container.querySelectorAll('.pu-blockToggle')]
  const accountButtons = () => [...page.container.querySelectorAll('.pu-rowToggle')]
  check(providerButtons().length === 2 && providerButtons().every((button) => button.getAttribute('aria-expanded') === 'true' && button.querySelector('.pu-blockChevron svg path')?.getAttribute('d')?.startsWith('M4 6L7.29289 9.29289') === true && button.querySelector('.pu-blockChevron svg')?.getAttribute('aria-hidden') === 'true'), 'every provider starts expanded with a native disclosure chevron', providerButtons().map((button) => button.getAttribute('aria-expanded')).join(','))
  check(accountButtons().length === 3 && accountButtons().every((button) => button.getAttribute('aria-expanded') === 'true' && button.querySelector('.pu-rowChevron svg path') !== null), 'every account starts expanded with its own disclosure button', accountButtons().map((button) => button.getAttribute('aria-expanded')).join(','))
  check(providerButtons().every((button) => { const body = window.document.getElementById(button.getAttribute('aria-controls')); return body?.classList.contains('pu-providerBody') && body.hidden === false }), 'provider aria-controls points to the visible account group')
  check(accountButtons().every((button) => { const body = window.document.getElementById(button.getAttribute('aria-controls')); return body?.classList.contains('pu-rowBody') && body.hidden === false && body.querySelector('.pu-usage') !== null }), 'account aria-controls points to the visible quota and usage details')

  const opencode = () => page.container.querySelector('.pu-block[data-provider="opencode-go"]')
  const deepseek = () => page.container.querySelector('.pu-block[data-provider="deepseek"]')
  await press(opencode().querySelector('.pu-blockToggle'))
  check(opencode()?.querySelector('.pu-blockToggle')?.getAttribute('aria-expanded') === 'false' && opencode()?.querySelector('.pu-providerBody')?.hidden === true && deepseek()?.querySelector('.pu-providerBody')?.hidden === false, 'collapsing OpenCode Go hides only that provider group while DeepSeek stays open', String(stored().providers))
  check(stored().providers?.join(',') === 'opencode-go' && stored().accounts?.length === 0, 'provider fold state is persisted independently', JSON.stringify(stored()))
  check(opencode()?.querySelectorAll('.pu-row').length === 2 && opencode()?.querySelector('.pu-rowToggle')?.getAttribute('aria-expanded') === 'true', 'a provider fold keeps the accounts’ own expanded state intact')

  await press(opencode().querySelector('.pu-blockToggle'))
  check(opencode()?.querySelector('.pu-blockToggle')?.getAttribute('aria-expanded') === 'true' && opencode()?.querySelector('.pu-providerBody')?.hidden === false, 'expanding the provider restores its account rows')

  await press(opencode().querySelector('.pu-rowToggle'))
  const firstRow = () => opencode()?.querySelectorAll('.pu-row')[0]
  const firstBody = () => firstRow()?.querySelector('.pu-rowBody')
  check(firstRow()?.querySelector('.pu-rowToggle')?.getAttribute('aria-expanded') === 'false' && firstBody()?.hidden === true && firstRow()?.getAttribute('data-collapsed') === '', 'collapsing an account hides its details through the row toggle', firstRow()?.outerHTML.slice(0, 180))
  check(firstRow()?.querySelector('.pu-rowLabel')?.textContent === '主账号' && firstRow()?.querySelector('.pu-balance')?.textContent === `${DOLLAR}12.34` && firstRow()?.querySelector('.pu-rowStatus')?.lastElementChild?.classList.contains('pu-statusIcon') && firstBody()?.querySelectorAll('[role="progressbar"]').length === 3, 'a collapsed account keeps its identity, prepaid balance and availability icon while its meter data stays in the hidden body')
  check(opencode()?.querySelectorAll('.pu-row')[1]?.querySelector('.pu-rowToggle')?.getAttribute('aria-expanded') === 'true' && opencode()?.querySelectorAll('.pu-row')[1]?.querySelector('.pu-rowBody')?.hidden === false, 'collapsing one account leaves sibling accounts expanded')
  check(stored().accounts?.includes('opencode-go\u0000OPENCODE_GO_API_KEY') && stored().providers?.length === 0, 'account fold state persists independently of provider state', JSON.stringify(stored()))

  // Fold the provider while one account is folded, then reopen: the account fold survives.
  await press(opencode().querySelector('.pu-blockToggle'))
  check(opencode()?.querySelector('.pu-providerBody')?.hidden === true, 'a provider with a folded account itself folds')
  await press(opencode().querySelector('.pu-blockToggle'))
  check(firstRow()?.querySelector('.pu-rowToggle')?.getAttribute('aria-expanded') === 'false' && firstBody()?.hidden === true && opencode()?.querySelectorAll('.pu-row')[1]?.querySelector('.pu-rowBody')?.hidden === false, 'reopening the provider preserves each account’s previous fold state')

  await press(deepseek()?.querySelector('.pu-blockToggle'))
  check(deepseek()?.querySelector('.pu-blockToggle')?.getAttribute('aria-expanded') === 'false' && deepseek()?.querySelector('.pu-providerBody')?.hidden === true && firstBody()?.hidden === true, 'provider and account folds can coexist', JSON.stringify(stored()))
  await page.unmount()

  const again = await mount('en', { keepCollapse: true })
  const againStates = [...again.container.querySelectorAll('.pu-block')].map((block) => ({
    provider: block.getAttribute('data-provider'),
    providerExpanded: block.querySelector('.pu-blockToggle')?.getAttribute('aria-expanded'),
    accounts: [...block.querySelectorAll('.pu-rowToggle')].map((button) => button.getAttribute('aria-expanded')),
  }))
  check(againStates[0]?.provider === 'deepseek' && againStates[0]?.providerExpanded === 'false' && againStates[0]?.accounts.join(',') === 'true' && againStates[1]?.provider === 'opencode-go' && againStates[1]?.providerExpanded === 'true' && againStates[1]?.accounts.join(',') === 'false,true', 'stored provider and account folds survive an unmount/remount cycle in alphabetical order', JSON.stringify(againStates))

  // Both directions work again and clearing one does not clear the other.
  await press(again.container.querySelector('.pu-block[data-provider="deepseek"] .pu-blockToggle'))
  await press(again.container.querySelector('.pu-block[data-provider="opencode-go"] .pu-rowToggle'))
  const reopened = again.container.querySelector('.pu-block[data-provider="opencode-go"] .pu-rowBody')
  check(reopened?.hidden === false && reopened?.querySelector('[role="progressbar"]') !== null && again.container.querySelector('.pu-block[data-provider="deepseek"] .pu-providerBody')?.hidden === false, 'previously collapsed rows and providers expand again on click', JSON.stringify(stored()))
  await again.unmount()

  check(SOURCE.includes(".pu-blockToggle[aria-expanded='false'] .pu-blockChevron svg,.pu-rowToggle[aria-expanded='false'] .pu-rowChevron svg{transform:rotate(-90deg)}") && SOURCE.includes('.pu-providerBody[hidden],.pu-rowBody[hidden]{display:none}') && SOURCE.includes('.pu-blockChevron svg,.pu-rowChevron svg{display:block;flex:none;width:14px;height:14px;transition:transform .15s ease}'), 'collapsed chevrons rotate and hidden bodies carry an explicit display:none rule')
}

globalThis.setInterval = realSetInterval
globalThis.clearInterval = realClearInterval

console.log(`\n${failures.length === 0 ? 'USAGE DOM OK' : `USAGE DOM FAILED (${failures.length})`}`)
for (const failure of failures) console.log(` - ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
