// Focused settings-page DOM test for the Gemini Google OAuth account flow and
// model-specific quota meters. Google is represented by local fetch fixtures.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from './dsh-primitives-mock.mjs'

const CLIENT = 'C:\\Users\\Administrator\\repos\\dsh-provider-hub\\plugin\\client.js'
const NS = 'provider-accounts'
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:55099/' })
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) {
  if (window[key] === undefined) continue
  try { globalThis[key] = window[key] } catch { /* read-only browser globals */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = window
globalThis.__dshHoverCards = []
const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { act } = require('react-dom/test-utils')

const NOW = Date.now()
const calls = []
const ok = (value) => ({ ok: true, value })
const answer = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => JSON.stringify(value) })
const state = {
  providers: [{
    id: 'gemini-oauth',
    name: 'Gemini',
    catalog: false,
    accounts: [{ id: 'gemini-oauth-a1', label: 'primary@example.test', ref: 'GEMINI_OAUTH' }],
  }],
  failover: { enabled: false, codes: [], maxHops: 0 },
}
const usage = () => ({
  updatedAt: NOW,
  providers: [{ id: 'gemini-oauth', name: 'Gemini', catalog: false, balanceKind: 'gemini-oauth', activeRef: 'GEMINI_OAUTH' }],
  accounts: [{ providerId: 'gemini-oauth', providerName: 'Gemini', ref: 'GEMINI_OAUTH', label: 'primary@example.test', active: true, requests: 2, failures: 0, switches: 0, input: 100, output: 20, cacheRead: 0, cacheWrite: 0, reasoning: 0, lastUsedAt: NOW, lastError: null, days: {} }],
  balances: {
    'gemini-oauth::GEMINI_OAUTH': {
      kind: 'gemini-oauth', ok: true, version: 1, fetchedAt: NOW,
      fields: [{ key: 'plan', value: 'Google AI Pro' }],
      meters: [
        { id: 'gemini:gemini-2.5-pro', label: 'gemini-2.5-pro', percent: 75, resetsAt: '2026-12-22T00:00:00Z', status: 'ok' },
        { id: 'gemini:gemini-2.5-flash', label: 'gemini-2.5-flash', percent: 50, resetsAt: '2026-12-22T00:00:00Z', status: 'ok' },
      ],
    },
  },
})

globalThis.fetch = async (url, init) => {
  const target = String(url)
  const method = init?.method ?? 'GET'
  calls.push({ target, method, body: init?.body })
  if (target.endsWith('/api/provider-accounts-gemini/start')) {
    return answer({ ok: true, login: { flowId: 'flow-fixture-1', authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=flow-fixture-1&client_id=fixture', expiresInMs: 600000 } })
  }
  if (target.endsWith('/api/provider-accounts-gemini/complete')) {
    const ref = JSON.parse(init.body).ref
    return answer({ ok: true, tokens: ref === 'GEMINI_OAUTH'
      ? { email: 'primary@example.test', userId: 'primary-user-123', expiresAt: NOW + 3600_000 }
      : { email: 'second@example.test', userId: 'second-user-123', expiresAt: NOW + 3600_000 } })
  }
  if (target.endsWith('/api/provider-accounts-gemini/status')) return answer({ ok: true, signedIn: true, email: 'primary@example.test', userId: 'primary-user-123', plan: 'Google AI Pro', expiresAt: NOW + 3600_000 })
  if (target.endsWith('/api/provider-accounts-gemini/probe')) return answer({ ok: true, probe: { ok: true, stage: 'ok', model: 'gemini-2.5-flash', models: 9, sample: 'pong' } })
  if (target.endsWith('/api/provider-accounts-antigravity/status')) return answer({ ok: true, status: { ok: true, installed: true, signedIn: false, version: '1.6.1', error: 'Authentication required' } })
  if (target.endsWith('/api/provider-accounts-usage')) return answer(usage())
  if (target.endsWith('/api/provider-accounts-balance')) return answer(usage())
  throw new Error(`unexpected client fetch ${method} ${target}`)
}

function applyOps(target, ops) {
  for (const op of ops) {
    const path = op.path.slice()
    let node = target
    while (path.length > 1) {
      const head = path.shift()
      if (node[head] === undefined || node[head] === null) node[head] = /^\d+$/.test(path[0]) ? [] : {}
      node = node[head]
    }
    if (op.op === 'set') node[path[0]] = structuredClone(op.value)
    else if (Array.isArray(node)) node.splice(Number(path[0]), 1)
    else delete node[path[0]]
  }
}
let revision = 1
let holdNextDescribe = false
let releaseHeldDescribe
const remoteEvents = new Map()
const view = (ns, value) => ({ ns, autoGenerate: false, schema: { type: 'object' }, applies: 'live', revision, secrets: [], value })
const remote = {
  settings: {
    describe: async () => {
      if (holdNextDescribe) {
        holdNextDescribe = false
        // An invalidation read started before the save finishes, carrying the old snapshot.
        const stale = structuredClone(state)
        return await new Promise((resolve) => {
          releaseHeldDescribe = () => resolve(ok({ writable: true, hasDocument: true, namespaces: [view(NS, stale), view('llm-pi-ai', { providers: {} })] }))
        })
      }
      return ok({ writable: true, hasDocument: true, namespaces: [view(NS, structuredClone(state)), view('llm-pi-ai', { providers: {} })] })
    },
    mutate: async (ns, ops) => {
      calls.push({ target: 'settings.mutate', ns, ops })
      if (ns !== NS) return ok(view(ns, {}))
      applyOps(state, ops)
      revision += 1
      return ok(view(NS, structuredClone(state)))
    },
  },
  credentials: {
    describe: async (refs) => ok(Object.fromEntries(refs.map((ref) => [ref, { configured: true, writable: true }]))),
    set: async () => ok(undefined),
    unset: async () => ok(undefined),
  },
  llm: {
    discoverModels: async () => ok([]),
    listConfigurableProviders: async () => ok([]),
  },
  $on: (event, listener) => {
    const list = remoteEvents.get(event) ?? []
    list.push(listener)
    remoteEvents.set(event, list)
    return () => list.splice(list.indexOf(listener), 1)
  },
}
const emitRemote = (event) => { for (const listener of remoteEvents.get(event) ?? []) listener() }

let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?gemini=${Date.now()}`)
assert(definition !== undefined, 'client module registered')
const localeDicts = {}
let registered
const ctx = {
  effect(fn) { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
  on() { return () => {} },
  inject(_deps, callback) { return callback(this) },
  get() { return undefined },
  logger: { info() {}, warn() {}, error() {} },
  slots: {
    inject(_slot, callback) { return callback() },
    register(declaration, component) { registered = { declaration, component }; return () => {} },
  },
  locale: {
    register(ns, dicts) { localeDicts[ns] = dicts },
    bind(ns) {
      return (key, vars) => {
        let text = localeDicts[ns]?.en?.[key] ?? key
        if (vars !== undefined) for (const [name, value] of Object.entries(vars)) text = String(text).replaceAll(`{${name}}`, String(value))
        return text
      }
    },
  },
  remote,
}
function assert(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`)
  console.log(`PASS  ${message}`)
}
const plugin = definition.factory((name) => {
  if (name === 'react') return React
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return mockDshPrimitives(React)
  throw new Error(`unexpected module ${name}`)
})
plugin.apply(ctx)
const componentName = registered.component?.name ?? registered.declaration.id
console.log(`mounted ${componentName}`)
const container = window.document.getElementById('root')
const root = ReactDOMClient.createRoot(container)
const flush = async (rounds = 10) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
try {
  await act(async () => { root.render(React.createElement(registered.component, registered.declaration.inject())) })
  await flush(16)

  const text = () => container.textContent ?? ''
  const buttons = (scope = container) => [...scope.querySelectorAll('button')]
  const byText = (label, scope = container) => buttons(scope).find((button) => (button.textContent ?? '').trim() === label)
  const click = async (element, label) => {
    assert(element !== undefined, `found control ${label}`)
    await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    await flush(12)
  }
  const type = (element, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
  }

  assert(text().includes("built-in Gemini adapter through Google OAuth"), 'Gemini native hint names its own Google OAuth adapter')
  assert(text().includes('primary@example.test'), 'first Gemini account identity renders')
  const meters = [...container.querySelectorAll('.pa-accountUsage [role="progressbar"]')]
  assert(meters.length === 2, 'both model-specific Gemini quota meters render')
  assert(meters.map((meter) => meter.getAttribute('aria-label')).join(',') === 'gemini-2.5-pro,gemini-2.5-flash', 'quota meters keep upstream model labels')
  assert(meters.map((meter) => meter.getAttribute('aria-valuenow')).join(',') === '75,50', 'remaining fractions become consumed percentages')
  const card = [...container.querySelectorAll('.pa-card')].find((entry) => entry.querySelector('.pa-chip[data-provider-id="gemini-oauth"]') !== null)
  assert(card !== undefined, 'Gemini provider card renders')
  assert(globalThis.__dshHoverCards.some((hover) => hover.title === 'primary@example.test' && hover.rows.some(([label, value]) => label === 'gemini-2.5-pro' && String(value).startsWith('75%'))), 'account details list the model-specific quota row')

  await click(byText('Test', card), 'Test on Gemini account')
  assert(text().includes('Works: gemini-2.5-flash · 9 models · reply “pong”'), 'Gemini probe result uses existing stage and model fields')

  await click(byText('Sign in again', card), 'Sign in again on existing Gemini account')
  const reauth = container.querySelector('.pa-dialog')
  assert(reauth?.textContent.includes('Sign in again'), 'existing account opens the re-authentication dialog')
  await click(byText('Sign in', reauth), 're-authenticate with Google')
  const reauthCode = container.querySelector('.pa-dialog input[placeholder="Paste the verification code shown by Google"]')
  await act(async () => { type(reauthCode, '4/primary-refresh-code') })
  await flush(2)
  await click(byText('Complete sign-in', container.querySelector('.pa-dialog')), 'complete existing account re-authentication')
  const reauthCall = calls.filter((call) => String(call.target).endsWith('gemini/complete')).at(-1)
  assert(JSON.parse(reauthCall.body).ref === 'GEMINI_OAUTH', 're-authentication reuses only the edited account ref')
  assert(state.providers[0].accounts.length === 1 && state.providers[0].accounts[0].label === 'primary@example.test', 're-authentication updates the existing account without adding a duplicate')

  const add = card.querySelector('.pa-cardActions button')
  await click(add, 'Add account on Gemini card')
  const dialog = container.querySelector('.pa-dialog')
  assert(dialog !== null, 'Gemini account dialog opens')
  assert(dialog.textContent.includes('Google now rejects this OAuth client for individual Gemini Code Assist accounts') && dialog.textContent.includes('verification code in Gemini Code Assist or the Gemini CLI') && dialog.textContent.includes('no separate Gemini Code Assist or Gemini CLI installation'), 'dialog warns about retired individual OAuth and explains that this DSH dialog receives the code')
  await click(byText('Sign in', dialog), 'Sign in with Google')
  const afterStart = container.querySelector('.pa-dialog')
  const startCall = calls.find((call) => String(call.target).endsWith('gemini/start'))
  assert(startCall?.method === 'POST', 'dialog POSTs the Gemini start route')
  const link = afterStart.querySelector('a.pa-btnLink')
  assert(link?.getAttribute('href') === 'https://accounts.google.com/o/oauth2/v2/auth?state=flow-fixture-1&client_id=fixture', 'dialog opens the Host-generated Google authorization URL')
  assert(link?.getAttribute('target') === '_blank' && link?.getAttribute('rel') === 'noreferrer', 'authorization link opens in a protected new tab')
  const codeInput = afterStart.querySelector('input[placeholder="Paste the verification code shown by Google"]')
  assert(codeInput !== undefined && codeInput.disabled === false, 'authorization-code input is available after start')
  const complete = byText('Complete sign-in', afterStart)
  assert(complete?.disabled === true, 'completion stays disabled while the code field is empty')
  await act(async () => { type(codeInput, ' 4/fixture-second-code ') })
  await flush(2)
  assert(byText('Complete sign-in', afterStart)?.disabled === false, 'completion enables after pasting a code')
  holdNextDescribe = true
  emitRemote('credentials/record-updated')
  assert(typeof releaseHeldDescribe === 'function', 'a pushed invalidation read is held in flight')
  await click(byText('Complete sign-in', afterStart), 'Complete sign-in')
  const completeCall = calls.filter((call) => String(call.target).endsWith('gemini/complete')).at(-1)
  assert(completeCall?.method === 'POST', 'dialog POSTs the Gemini complete route')
  assert(JSON.stringify(JSON.parse(completeCall.body)) === JSON.stringify({ flowId: 'flow-fixture-1', code: '4/fixture-second-code', ref: 'GEMINI_OAUTH_2' }), 'pasted code and the next isolated account ref reach the Host; PKCE verifier stays there')
  assert(container.querySelector('.pa-dialog') === null, 'dialog closes after saving the account')
  const added = state.providers[0].accounts[1]
  assert(added?.ref === 'GEMINI_OAUTH_2' && added?.label === 'second@example.test', 'new Google account is saved under its own ref with verified email label')
  assert(text().includes('second@example.test') === false, 'the older in-flight snapshot is stale until it settles')
  await act(async () => { releaseHeldDescribe(); await new Promise((resolve) => setTimeout(resolve, 0)) })
  await flush(14)
  assert(text().includes('second@example.test'), 'new second Gemini account renders beside the first')
  assert(text().includes('Account added.'), 'account-added notice renders')
  assert(window.document.body.innerHTML.includes('ya29.') === false && window.document.body.innerHTML.includes('refresh_token') === false, 'token material never enters the page markup')
} finally {
  await act(async () => { root.unmount() })
}

// Second mount: add Gemini from the provider catalog with no providers configured.
state.providers = []
revision += 1
plugin.apply(ctx)
const root2 = ReactDOMClient.createRoot(container)
try {
  await act(async () => { root2.render(React.createElement(registered.component, registered.declaration.inject())) })
  await flush(16)
  const text = () => container.textContent ?? ''
  const buttons = (scope = container) => [...scope.querySelectorAll('button')]
  const byText = (label, scope = container) => buttons(scope).find((button) => (button.textContent ?? '').trim() === label)
  const click = async (element, label) => {
    assert(element !== undefined, `found control ${label}`)
    await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    await flush(12)
  }
  const type = (element, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  assert(text().includes('No providers configured yet') || buttons().some((button) => button.textContent.trim() === 'Add provider'), 'empty settings page offers provider creation')
  await click(byText('Add provider'), 'Add provider from empty state')
  const catalog = container.querySelector('.pa-dialog')
  const geminiCandidate = buttons(catalog).find((button) => button.textContent.includes('Gemini (Google OAuth)') && button.textContent.includes('GEMINI_OAUTH'))
  await click(geminiCandidate, 'Gemini (Google OAuth) catalog candidate')
  const selected = container.querySelector('.pa-dialog')
  assert(text().includes('Gemini (Google OAuth)'), 'Gemini OAuth preset is selectable beside the API-key Google preset')
  const startsBefore = calls.filter((call) => String(call.target).endsWith('gemini/start')).length
  await click(byText('Sign in', selected), 'catalog Sign in with Google')
  assert(calls.filter((call) => String(call.target).endsWith('gemini/start')).length === startsBefore + 1, 'catalog preset requests a Host-generated Google login')
  const codeInput = container.querySelector('.pa-dialog input[placeholder="Paste the verification code shown by Google"]')
  assert(codeInput !== undefined, 'catalog preset shows the authorization-code field without device polling')
  await act(async () => { type(codeInput, '4/catalog-fixture-code') })
  await flush(2)
  await click(byText('Complete sign-in', container.querySelector('.pa-dialog')), 'catalog Complete sign-in')
  assert(state.providers.length === 1 && state.providers[0].id === 'gemini-oauth' && state.providers[0].name === 'Gemini', 'catalog completion stores one native Gemini provider')
  assert(state.providers[0].accounts[0].ref === 'GEMINI_OAUTH' && state.providers[0].accounts[0].label === 'second@example.test', 'catalog completion stores the verified Google account under its native ref')
  assert(text().includes('Gemini added.'), 'catalog completion announces the new Gemini provider')
} finally {
  await act(async () => { root2.unmount() })
}
console.log('GEMINI CLIENT DOM OK')
