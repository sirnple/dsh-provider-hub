// jsdom interaction test for provider-hub's integrated compaction threshold editor.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from './dsh-primitives-mock.mjs'

const CLIENT = 'C:\\Users\\Administrator\\repos\\dsh-provider-hub\\plugin\\client.js'
const NS = 'provider-accounts'
const PI = 'llm-pi-ai'
const failures = []
const checks = []
const check = (ok, label, detail) => {
  if (!ok) failures.push(label)
  checks.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : ` -> ${detail}`}`)
}

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:55099/' })
globalThis.__dshHoverCards = []
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) {
  if (window[key] === undefined) continue
  try { globalThis[key] = window[key] } catch { /* read-only global */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const modelLimitFixtures = new Map([
  ['chatgpt\u0000gpt-6.3-astra', { contextWindow: 500_000, reservedOutputTokens: 320_000, inputCapacityTokens: 180_000 }],
  ['chatgpt\u0000gpt-6.2-astra', { contextWindow: 400_000, reservedOutputTokens: 128_000, inputCapacityTokens: 272_000 }],
])
const modelLimitCalls = []
globalThis.fetch = async (url, init = {}) => {
  if (String(url) === '/api/provider-accounts-model-limits') {
    const { provider, model } = JSON.parse(init.body)
    modelLimitCalls.push(`${provider}/${model}`)
    const fixture = modelLimitFixtures.get(`${provider}\u0000${model}`)
    return { ok: true, status: 200, json: async () => fixture === undefined ? { ok: true, resolved: false, error: 'the provider returned no context window for this model' } : { ok: true, resolved: true, provider, model, ...fixture } }
  }
  return { ok: true, status: 200, json: async () => ({ ok: true, signedIn: false, updatedAt: 0, providers: [], accounts: [], balances: {} }) }
}
globalThis.window = window

const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { act } = require('react-dom/test-utils')
const dshPrimitives = mockDshPrimitives(React)
const view = (ns, value, revision) => ({ ns, autoGenerate: false, schema: { type: 'object' }, applies: 'live', revision, secrets: [], value })
// Deliberately omit compaction: existing provider-accounts documents must keep working.
const state = {
  own: {
    providers: [{ id: 'chatgpt', name: 'ChatGPT', catalog: false, accounts: [{ id: 'a1', label: 'Main', ref: 'CHATGPT_OAUTH' }], models: [{ id: 'gpt-6.3-astra' }] }],
    failover: { enabled: true, codes: ['QUOTA'], maxHops: 2 },
  },
  pi: { providers: {} }, ownRevision: 4, piRevision: 1, reject: undefined,
}
const calls = []
const ok = (value) => ({ ok: true, value })
function applyOps(target, ops) {
  for (const op of ops) {
    const path = op.path.slice()
    let node = target
    while (path.length > 1) { const head = path.shift(); if (node[head] === undefined) node[head] = {}; node = node[head] }
    if (op.op === 'set') node[path[0]] = structuredClone(op.value)
    else delete node[path[0]]
  }
}
const remote = {
  settings: {
    describe: async () => ok({ writable: true, hasDocument: true, namespaces: [view(NS, structuredClone(state.own), state.ownRevision), view(PI, structuredClone(state.pi), state.piRevision)] }),
    mutate: async (ns, ops, revision) => {
      calls.push({ ns, ops, revision })
      if (state.reject !== undefined) return { ok: false, error: { code: state.reject, message: `rejected:${state.reject}` } }
      applyOps(state.own, ops); state.ownRevision += 1
      return ok(view(NS, structuredClone(state.own), state.ownRevision))
    },
  },
  credentials: { describe: async (refs) => ok(Object.fromEntries(refs.map((ref) => [ref, { configured: true }]))), set: async () => ok(undefined), unset: async () => ok(undefined) },
  llm: { listConfigurableProviders: async () => ok([]), discoverModels: async () => ok([]) },
  models: {
    catalog: async () => ok({
      default: { provider: 'chatgpt', model: 'gpt-6.3-astra' },
      routableProviders: ['chatgpt', 'grok-build'],
      groups: [
        { id: 'opencode-go', name: 'OpenCode Go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }] },
        { id: 'chatgpt', name: 'ChatGPT', models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }, { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' }, { id: 'gpt-6.1-astra', name: 'GPT-6.1 Astra' }, { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' }] },
      ],
      failures: [],
    }),
  },
  $on: () => () => {},
}

let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?t=${Date.now()}`)
const disposers = []
let registered
const localeDicts = {}
const ctx = {
  effect(fn) { const dispose = fn(); disposers.push(typeof dispose === 'function' ? dispose : () => {}); return () => {} },
  on() { return () => {} }, inject(deps, cb) { return cb(this) }, get() { return undefined },
  logger: { info() {}, warn() {}, error() {} },
  slots: { inject(slot, cb) { return cb() }, register(declaration, component) { registered = { declaration, component }; return () => {} } },
  locale: { register(ns, dicts) { localeDicts[ns] = dicts }, bind(ns) { return (key, vars) => { let text = localeDicts[ns]?.en?.[key] ?? key; if (vars) for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value)); return text } } },
  remote,
}
const plugin = definition.factory((name) => {
  if (name === 'react') return React
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return dshPrimitives
  throw new Error(`unexpected module ${name}`)
})
plugin.apply(ctx)
const props = registered.declaration.inject()
const container = window.document.getElementById('root')
const root = ReactDOMClient.createRoot(container)
const flush = async (rounds = 8) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
await act(async () => { root.render(React.createElement(registered.component, props)) })
await flush(14)
const text = () => container.textContent ?? ''
const button = (label) => [...container.querySelectorAll('button')].find((element) => element.textContent.trim() === label)
const click = async (element, expectedLabel) => { check(element !== undefined, `control exists: ${expectedLabel ?? element?.textContent}`); if (element) { await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) }); await flush(8) } }
const setInput = async (element, value) => {
  check(element !== undefined, 'input exists')
  if (!element) return
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
    element.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await flush(4)
}
const input = (label) => container.querySelector(`input[aria-label="${label}"]`)
const save = () => button('Save threshold settings')
const displayBridge = () => globalThis[Symbol.for('dsh-context.compaction-policy')]
const legacyDisplayBridge = () => globalThis[Symbol.for('dsh-provider-hub.compaction.display')]
const providerRow = (id) => container.querySelector(`[data-model-provider-id="${id}"]`)
const providerSwitch = (id) => providerRow(id)?.querySelector('button[role="switch"]')
const agentRow = (id) => container.querySelector(`.pa-compactionCard [data-provider-id="${id}"]`)
const agentSwitch = (id) => agentRow(id)?.querySelector('button[role="switch"]')
const agentCustomSwitch = (id) => [...(agentRow(id)?.querySelectorAll('button[role="switch"]') ?? [])][1]

check(text().includes('Automatic compaction thresholds'), 'compaction card renders inside provider settings page')
check(text().includes('Providers') && !text().includes('Model providers and accounts'), 'the settings item is named Providers rather than Model providers and accounts')
check(container.querySelectorAll('input[type="range"]').length === 1 && container.querySelector('input[type="range"]')?.value === '80', 'only the global percentage slider remains and defaults to 80')
check(container.querySelector('input[type="range"]')?.getAttribute('aria-label') === 'Global trigger ratio', 'global percentage uses the percentage-only label')
check(!text().includes('Fixed token budget') && !text().includes('Per-model overrides') && !text().includes('Add model override'), 'fixed-token mode and per-model controls are absent from the editor')
check(container.querySelector('input[aria-label="Global trigger input budget (tokens)"]') === null && container.querySelectorAll('.pa-compactionCard select').length === 0, 'no numeric budget input or native model selector is rendered')
check(typeof displayBridge()?.estimate === 'function' && displayBridge().resolve === displayBridge().estimate && legacyDisplayBridge() === displayBridge(), 'read-only percentage estimator keeps its compatibility hooks')

check(providerRow('chatgpt') !== null && providerRow('opencode-go') !== null && providerRow('grok-build') === null && providerRow('acp-grok') === null, 'model-provider rows list native providers and exclude external Agent routes')
check(providerSwitch('chatgpt')?.getAttribute('aria-checked') === 'false' && providerSwitch('opencode-go')?.getAttribute('aria-checked') === 'false', 'model-provider overrides start disabled')
check(agentRow('google-ai-plan') !== null && agentRow('grok-build') !== null && agentSwitch('google-ai-plan')?.getAttribute('aria-checked') === 'false' && agentSwitch('grok-build')?.getAttribute('aria-checked') === 'false', 'both external Agent Providers default to vendor threshold with their override switches off')
check(agentCustomSwitch('google-ai-plan') === undefined && agentCustomSwitch('grok-build') === undefined && agentRow('google-ai-plan')?.getAttribute('data-override-mode') === 'vendor-default' && agentRow('grok-build')?.getAttribute('data-override-mode') === 'vendor-default', 'vendor-default rows hide the provider-specific percentage controls')
check(text().includes('Using Google AI Plan / Antigravity\'s own default threshold.') && text().includes('Using Grok Build\'s own default threshold.'), 'off rows state that neither DSH percentage is sent')
const thresholdGroups = [...container.querySelectorAll('.pa-compactionOverrides [role="group"]')]
check(container.querySelectorAll('.pa-compactionOverrides').length === 1 && thresholdGroups.length === 4, 'all four providers render as one unified thresholds list')
check(thresholdGroups.slice(0, 2).every((group) => group.querySelector('button[role="switch"]')?.getAttribute('aria-label')?.startsWith('Custom threshold for ')) && agentSwitch('google-ai-plan')?.getAttribute('aria-label') === 'Override Google AI Plan / Antigravity\'s default threshold' && agentSwitch('grok-build')?.getAttribute('aria-label') === 'Override Grok Build\'s default threshold', 'native rows use custom threshold switches while external rows use explicit default-override switches')
check([...container.querySelectorAll('p')].filter((element) => element.textContent === 'Provider thresholds').length === 1 && text().includes('External Agent Providers default to their own threshold;') && !text().includes('Model provider overrides') && !text().includes('External Agent Providers have separate'), 'the card has one Provider thresholds heading and explains the external default-off rule')

await setInput(container.querySelector('input[type="range"]'), '40')
check(text().includes('40%'), 'global slider updates its output')
await click(save())
let saved = state.own.compaction
check(saved.configured === true && saved.thresholdPercent === 40 && JSON.stringify(saved.providerOverrides) === '[]' && JSON.stringify(saved.agentProviderOverrideEnabled) === '[]' && JSON.stringify(saved.agentProviderOverrides) === '[]', 'saving global 40 alone persists both external switches off with empty override lists', JSON.stringify(saved))
check(!('mode' in saved) && !('thresholdTokens' in saved) && !('modelOverrides' in saved), 'saved payload contains no fixed-token mode, numeric budget, or per-model array')
check(calls.at(-1).ops[0].path.join('.') === 'compaction', 'save writes compaction in one namespace operation')
check(text().includes('Compaction percentages saved'), 'successful save announces percentage-only behavior')
check(displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'opencode-go', model: 'any-model' })?.threshold === 400000, 'DSH native estimator applies the global 40 percent to an unconfigured provider')
check(displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'acp-google-ai-plan', model: 'gemini-4-neon' }) === null && displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'acp-grok', model: 'grok-4.7' }) === null, 'external default-off routes explicitly suppress the DSH threshold instead of falling back to stock 80 percent')

await click(providerSwitch('chatgpt'), 'ChatGPT model-provider switch')
await setInput(input('ChatGPT trigger ratio'), '55')
check(input('ChatGPT trigger ratio')?.closest('[data-dsh="Input"]') !== null, 'provider override uses the DSH Input primitive')
await click(providerSwitch('opencode-go'), 'OpenCode Go model-provider switch')
await setInput(input('OpenCode Go trigger ratio'), '30')
await setInput(input('OpenCode Go trigger ratio'), '101')
check(save()?.disabled === true && text().includes('The provider percentage must be an integer from 1 to 100.'), 'out-of-range provider percentage is rejected inline')
await setInput(input('OpenCode Go trigger ratio'), '30.5')
check(save()?.disabled === true && text().includes('The provider percentage must be an integer from 1 to 100.'), 'fractional provider percentage is rejected')
await setInput(input('OpenCode Go trigger ratio'), '30')
await click(save())
saved = state.own.compaction
check(saved.thresholdPercent === 40 && saved.providerOverrides.length === 2
  && saved.providerOverrides.find((item) => item.provider === 'chatgpt')?.thresholdPercent === 55
  && saved.providerOverrides.find((item) => item.provider === 'opencode-go')?.thresholdPercent === 30, 'different percentages persist independently for ChatGPT and OpenCode Go', JSON.stringify(saved.providerOverrides))
check(saved.providerOverrides.every((item) => Object.keys(item).sort().join(',') === 'provider,thresholdPercent') && !('modelOverrides' in saved) && !('thresholdTokens' in saved), 'provider overrides persist identifiers and percentages only')

const chatgptLine = displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'chatgpt', model: 'gpt-6.2-astra' })
const chatgptOther = displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'chatgpt', model: 'another-chatgpt-model' })
const opencodeLine = displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
check(chatgptLine?.threshold === 550000 && chatgptOther?.threshold === 550000 && opencodeLine?.threshold === 300000, 'native estimator resolves provider overrides by provider across every routed model, independent of model ID', JSON.stringify({ chatgpt: chatgptLine, other: chatgptOther, opencode: opencodeLine }))
check(displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'google', model: 'gemini-any' })?.threshold === 400000, 'an unconfigured native provider keeps the global percentage')

await click(agentSwitch('grok-build'), 'Grok Build switch')
check(agentRow('grok-build')?.getAttribute('data-override-mode') === 'dsh-threshold' && agentCustomSwitch('grok-build')?.getAttribute('aria-checked') === 'false' && input('Grok Build trigger ratio') === null && agentRow('grok-build')?.textContent.includes('Following the global rule (40%).'), 'enabling Grok override first follows the saved global percentage with no provider-specific value')
await click(agentCustomSwitch('grok-build'), 'Grok Build provider-specific switch')
const grokInput = input('Grok Build trigger ratio')
check(grokInput?.value === '40' && !('value' in (agentRow('grok-build')?.querySelector('input[type="checkbox"]') ?? {})), 'enabling Grok creates a percentage input seeded from the current global value')
check(agentRow('grok-build')?.querySelectorAll('[role="tablist"]').length === 0 && !text().includes('Fixed token budget'), 'Grok exposes no numeric-mode or token-budget control')
await setInput(grokInput, '65')
await click(agentSwitch('google-ai-plan'), 'Google AI Plan / Antigravity switch')
await click(agentCustomSwitch('google-ai-plan'), 'Antigravity provider-specific switch')
await setInput(input('Google AI Plan / Antigravity trigger ratio'), '55')
check(agentRow('google-ai-plan')?.querySelectorAll('[role="tablist"]').length === 0, 'Antigravity also exposes percentage only')
await setInput(input('Grok Build trigger ratio'), '0')
check(save()?.disabled === true && text().includes('The provider percentage must be an integer from 1 to 100.'), 'invalid external provider percentage uses the same inline validation')
await setInput(input('Grok Build trigger ratio'), '65')
await click(save())
saved = state.own.compaction
check(saved.thresholdPercent === 40 && saved.providerOverrides.length === 2
  && JSON.stringify(saved.agentProviderOverrideEnabled) === '["google-ai-plan","grok-build"]'
  && saved.agentProviderOverrides.length === 2
  && saved.agentProviderOverrides.find((item) => item.provider === 'google-ai-plan')?.thresholdPercent === 55
  && saved.agentProviderOverrides.find((item) => item.provider === 'grok-build')?.thresholdPercent === 65, 'model-provider and Agent Provider percentages persist independently in one revision', JSON.stringify(saved))
check(saved.agentProviderOverrides.every((item) => Object.keys(item).sort().join(',') === 'provider,thresholdPercent'), 'Agent Provider entries persist only provider and percentage')
check(displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'acp-google-ai-plan', model: 'gemini-4-neon' })?.threshold === 550000 && displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'acp-grok-work', model: 'grok-4.7' })?.threshold === 650000, 'enabled external routes advertise their provider-specific percentages, including generated Grok account routes')

await click(agentSwitch('grok-build'), 'Grok default-override switch')
check(agentRow('grok-build')?.getAttribute('data-override-mode') === 'vendor-default' && agentCustomSwitch('grok-build') === undefined && input('Grok Build trigger ratio') === null, 'turning the master switch off hides saved custom controls')
await click(save())
saved = state.own.compaction
check(JSON.stringify(saved.agentProviderOverrideEnabled) === '["google-ai-plan"]' && saved.agentProviderOverrides.length === 2, 'turning Grok off persists only Antigravity in the enabled list while retaining the saved Grok percentage for later opt-in', JSON.stringify(saved))
check(displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'acp-grok', model: 'grok-4.7' }) === null && displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'acp-google-ai-plan', model: 'gemini-4-neon' })?.threshold === 550000, 'Grok default-off suppresses its DSH threshold while enabled Antigravity keeps 55 percent')

state.reject = 'settings/conflict'
await setInput(container.querySelector('input[type="range"]'), '43')
await click(save())
check(text().includes('These settings were changed elsewhere'), 'conflict response is shown inline')
state.reject = undefined
await flush(8)

await click(button('Restore defaults'))
saved = state.own.compaction
check(saved.thresholdPercent === 80 && saved.providerOverrides.length === 0 && saved.agentProviderOverrideEnabled.length === 0 && saved.agentProviderOverrides.length === 0, 'restore defaults clears all provider percentages and switches and returns global to 80', JSON.stringify(saved))
check(container.querySelector('input[type="range"]')?.value === '80' && providerSwitch('chatgpt')?.getAttribute('aria-checked') === 'false' && agentSwitch('grok-build')?.getAttribute('aria-checked') === 'false', 'restored editor shows 80 with every provider override disabled')
check(button('Restore defaults')?.disabled === true, 'restore defaults is disabled when already default')
check(displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'chatgpt', model: 'gpt-6.2-astra' })?.threshold === 800000, 'restoring defaults returns ChatGPT to the global 80 percent')
check(displayBridge().estimate({ contextWindow: 1_000_000, maxOutputTokens: 0, provider: 'acp-google-ai-plan', model: 'gemini-4-neon' }) === null, 'restoring defaults returns external routes to vendor-default suppression mode')

await act(async () => { root.unmount() })
for (const dispose of disposers.reverse()) dispose()
check(displayBridge() === undefined && legacyDisplayBridge() === undefined, 'unmounting provider-hub removes both shared display hooks')
console.log(checks.length - failures.length + '/' + checks.length + ' checks passed')
if (failures.length > 0) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1) }
console.log('COMPACTION DOM OK')
