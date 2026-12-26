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
        { id: 'grok-build', name: 'Grok Build', models: [{ id: 'grok-4.7', name: 'grok-4.7' }] },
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
const contextClientPath = 'C:\\Users\\Administrator\\.dsh\\profiles\\desktop\\node_modules\\dsh-context\\lib\\client.js'
const contextSource = fs.readFileSync(contextClientPath, 'utf8')
const contextThresholdStart = contextSource.indexOf('function De(e,t,n)')
const contextThresholdEnd = contextSource.indexOf('function Oe(', contextThresholdStart)
const contextThreshold = contextThresholdStart >= 0 && contextThresholdEnd > contextThresholdStart
  ? new Function('Ee', `${contextSource.slice(contextThresholdStart, contextThresholdEnd)}; return De`)(65536)
  : undefined
const displayBridge = () => globalThis[Symbol.for('dsh-context.compaction-policy')]
const legacyDisplayBridge = () => globalThis[Symbol.for('dsh-provider-hub.compaction.display')]
const contextLine = (provider, model) => contextThreshold?.(1_000_000, 65536, { provider, model })
check(typeof displayBridge()?.estimate === 'function', 'provider-hub installs its read-only compaction display bridge')
check(displayBridge().resolve === displayBridge().estimate && legacyDisplayBridge() === displayBridge(), 'provider-hub publishes the neutral dsh-context policy hook and keeps the local patch alias')
check(contextLine('opencode-go', 'deepseek-v4.1-flash')?.threshold === 800000 && displayBridge().estimate({ contextWindow: 1_000_000 }) === undefined, 'unconfigured hub leaves the context plugin on its original 80 percent estimate')
const text = () => container.textContent ?? ''
const button = (label) => [...container.querySelectorAll('button')].find((element) => element.textContent.trim() === label)
const click = async (element) => { check(element !== undefined, `control exists: ${element?.textContent}`); if (element) { await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) }); await flush(8) } }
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
const modelTrigger = (number) => container.querySelector(`button[aria-label="Model ${number}"]`)
const menuItems = () => [...container.querySelectorAll('[role="menuitemradio"]')]
const chooseRowModel = async (number, label) => {
  await click(modelTrigger(number))
  await click(menuItems().find((item) => item.textContent.trim() === label))
}
const save = () => button('Save threshold settings')

check(text().includes('Automatic compaction thresholds'), 'compaction card renders inside provider settings page')
check(container.querySelector('input[type="range"]')?.value === '80', 'old provider-accounts document defaults to percent 80')
const modeControl = () => container.querySelector('[role="tablist"][aria-label="Threshold mode"]')
check(modeControl()?.getAttribute('data-dsh') === 'SegmentedControl', 'mode switch uses the DSH SegmentedControl primitive')
check([...modeControl().querySelectorAll('[role="tab"]')].map((tab) => `${tab.textContent}:${tab.getAttribute('aria-selected')}`).join('|') === 'Window percentage:true|Fixed token budget:false', 'DSH segmented control selects percent by default')
check(container.querySelector('[role="tabpanel"][aria-labelledby="pa-compaction-mode-percent"]')?.id === 'pa-compaction-mode-percent-panel', 'active mode panel is connected to the primitive tab')
await setInput(container.querySelector('input[type="range"]'), '40')
check(text().includes('40%'), 'percent slider updates its output')
await click(save())
check(state.own.compaction.mode === 'percent' && state.own.compaction.thresholdPercent === 40 && state.own.compaction.thresholdTokens === 200000, 'percent save writes the complete compaction block')
check(calls.at(-1).ops[0].path.join('.') === 'compaction', 'save writes compaction in one namespace operation')
check(text().includes('Compaction thresholds saved'), 'successful save announces next-pressure-check effect')
check(contextLine('opencode-go', 'deepseek-v4.1-flash')?.threshold === 400000 && contextLine('opencode-go', 'deepseek-v4.1-flash')?.headroom === 65536, 'context overview resolves the saved 40 percent policy to a 400k token line')

await click([...modeControl().querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === 'Fixed token budget'))
check(container.querySelector('input[type="range"]') === null && input('Global trigger input budget (tokens)')?.value === '200000', 'token mode shows its global budget')
check(input('Global trigger input budget (tokens)')?.closest('[data-dsh="Input"]') !== null, 'global token budget uses the DSH Input primitive')
await setInput(input('Global trigger input budget (tokens)'), 'abc')
check(save()?.disabled === true && save()?.getAttribute('data-dsh') === 'Button' && save()?.getAttribute('data-variant') === 'primary', 'non-numeric global budget disables the DSH primary Button')
check(text().includes('global token budget must be a positive integer'), 'non-numeric global budget shows validation')
await setInput(input('Global trigger input budget (tokens)'), '210000')
await click(button('Add model override'))
check(modelTrigger(1)?.classList.contains('pa-modelTrigger') && container.querySelectorAll('.pa-compactionCard select').length === 0 && input('Provider ID 1') === null && input('Model ID 1') === null, 'override uses the custom DSH trigger, with no native select or manual text inputs')
check(modelTrigger(1)?.textContent === 'Choose a model' && modelTrigger(1)?.getAttribute('data-placeholder') === 'true' && modelTrigger(1)?.getAttribute('aria-expanded') === 'false', 'new override trigger shows placeholder and is collapsed')
check(modelTrigger(1)?.querySelector('[data-dsh="IconChevronDownOutlineRegular"]')?.getAttribute('width') === '12', 'trigger renders the official 12px DSH chevron icon')
await click(modelTrigger(1))
check(modelTrigger(1)?.getAttribute('aria-expanded') === 'true' && container.querySelector('[data-dsh="Menu"] [data-dsh-menu="true"]') !== null, 'clicking trigger opens the official DSH Menu primitive')
check([...container.querySelectorAll('[data-menu-label]')].map((node) => node.textContent).join(',') === 'Grok Build,ChatGPT', 'menu headings group choices by provider from the live catalog')
check(menuItems().map((item) => item.textContent).join('|') === 'Choose a model|grok-4.7|GPT-6.3 Astra|GPT-6.2 Astra|GPT-6.1 Astra|GPT-5.6 Luna', 'menu rows show clean catalog model names')
check(input('Search models') !== null, 'large model catalog enables the DSH menu search field')
await setInput(input('Search models'), '6.2')
check([...container.querySelectorAll('[data-menu-label]')].map((node) => node.textContent).join(',') === 'ChatGPT' && menuItems().map((item) => item.textContent).join('|') === 'GPT-6.2 Astra', 'search filters models and provider headings live')
await setInput(input('Search models'), 'no-such-model')
check(menuItems().length === 0 && text().includes('No matching models'), 'search shows the localized empty result')
await setInput(input('Search models'), '')
check(menuItems().length === 6, 'clearing search restores all model choices')
await click(menuItems().find((item) => item.textContent.trim() === 'GPT-6.2 Astra'))
check(container.querySelector('.pa-compactionRow .pa-compactionCapacity')?.textContent === 'Detected limits: 400,000 context window · 128,000 output reserve · 272,000 usable input.' && container.querySelector('.pa-compactionWarning') === null, 'choosing GPT-6.2 detects the native 400k window, 128k output reserve, and 272k usable input before save')
check(modelTrigger(1)?.getAttribute('title') === null && modelTrigger(1)?.getAttribute('data-dsh-hovercard') === null && globalThis.__dshHoverCards.findLast((card) => card.title === 'GPT-6.2 Astra · ChatGPT') === undefined, 'the model trigger has neither a native title nor a popup covering the settings card; its detected limits stay inline')
await click(modelTrigger(1))
await click(menuItems().find((item) => item.textContent.trim() === 'GPT-6.1 Astra'))
check(container.querySelector('.pa-compactionRow .pa-compactionCapacity')?.textContent === 'Model limits were not detected: the provider returned no context window for this model. Saving remains available.', 'missing provider metadata is reported without disabling the budget input')
check(globalThis.__dshHoverCards.findLast((card) => card.title === 'GPT-6.1 Astra · ChatGPT') === undefined, 'unavailable model metadata stays in its inline status without inventing a popup or limit rows')
await click(modelTrigger(1))
await click(menuItems().find((item) => item.textContent.trim() === 'GPT-6.3 Astra'))
check(modelTrigger(1)?.textContent === 'GPT-6.3 Astra · ChatGPT' && modelTrigger(1)?.getAttribute('data-placeholder') === 'false' && modelTrigger(1)?.getAttribute('aria-expanded') === 'false', 'choosing a row displays its model and provider on the trigger and closes the menu')
check(menuItems().length === 0, 'dropdown list unmounts after selection')
check(container.querySelector('.pa-compactionRow .pa-compactionCapacity')?.textContent.includes('500,000 context window · 320,000 output reserve · 180,000 usable input') === true, 'the selected model displays its detected context window, output reserve, and usable input')
check(modelTrigger(1)?.getAttribute('data-dsh-hovercard') === null && globalThis.__dshHoverCards.findLast((card) => card.title === 'GPT-6.3 Astra · ChatGPT') === undefined, 'the selected model keeps its clamped limit inline without an overlaid HoverCard')
const clamped = [...container.querySelectorAll('.pa-compactionRow .pa-compactionWarning')]
check(clamped.length === 1 && clamped[0].textContent === 'Budget 210,000 exceeds usable input capacity; the effective trigger is clamped to 180,000.', 'a budget above the detected input capacity warns with the effective trigger before save', JSON.stringify(clamped.map((node) => node.textContent)))
check(modelLimitCalls.length === 3 && modelLimitCalls.join(',') === 'chatgpt/gpt-6.2-astra,chatgpt/gpt-6.1-astra,chatgpt/gpt-6.3-astra', 'each selected model is resolved once without querying while its budget is edited')
await setInput(input('Trigger input budget (tokens) 1'), '190000')
await click(save())
const saved = state.own.compaction
check(saved.mode === 'tokens' && saved.thresholdTokens === 210000 && saved.modelOverrides.length === 1 && saved.modelOverrides[0].thresholdTokens === 190000, 'token mode and model override persist together')
check(saved.modelOverrides[0].provider === 'chatgpt' && saved.modelOverrides[0].model === 'gpt-6.3-astra', 'override identifiers persist trimmed')
check(modeControl()?.querySelector('[role="tab"][aria-selected="true"]')?.textContent === 'Fixed token budget', 'mode remains token after reload')
check(contextLine('opencode-go', 'deepseek-v4.1-flash')?.threshold === 210000, 'token mode exposes the global input budget as the context trigger')
check(contextLine('chatgpt', 'gpt-6.3-astra')?.threshold === 190000 && contextLine('chatgpt', 'gpt-6.3-astra')?.headroom === 744464, 'exact provider/model override exposes its 190k threshold and matching headroom mask')
await click(modelTrigger(1))
check(menuItems().find((item) => item.textContent === 'GPT-6.3 Astra')?.getAttribute('aria-checked') === 'true', 'reopened modern menu marks the saved model with its selected check state')
await click(modelTrigger(1))
check(menuItems().length === 0, 'activating the trigger again closes the menu')

await click(button('Add model override'))
check(modelTrigger(2)?.textContent === 'Choose a model', 'a new override starts with the choose-a-model placeholder')
await chooseRowModel(2, 'GPT-6.3 Astra')
await setInput(input('Trigger input budget (tokens) 2'), '195000')
check(save()?.disabled === true, 'duplicate provider/model disables save')
check([...container.querySelectorAll('[role="alert"]')].filter((node) => node.textContent.includes('only once')).length === 2, 'duplicate provider/model is reported on both rows')
await click(container.querySelector('button[aria-label="Delete 2"]'))
await setInput(input('Trigger input budget (tokens) 1'), '0')
check(save()?.disabled === true && text().includes('Each override budget must be a positive integer'), 'zero model budget is rejected inline')
await setInput(input('Trigger input budget (tokens) 1'), '190000')
check(save()?.disabled === true, 'returning to the accepted draft disables save again')

state.reject = 'settings/conflict'
await setInput(input('Global trigger input budget (tokens)'), '220000')
await click(save())
check(text().includes('These settings were changed elsewhere'), 'conflict response is shown inline')
state.reject = undefined
await flush(8)

await click(button('Restore defaults'))
check(state.own.compaction.mode === 'percent' && state.own.compaction.thresholdPercent === 80 && state.own.compaction.thresholdTokens === 200000 && state.own.compaction.modelOverrides.length === 0, 'restore defaults clears token mode and overrides')
check(container.querySelector('input[type="range"]')?.value === '80', 'restored editor shows percent 80')
check(modeControl()?.querySelector('[role="tab"][aria-selected="true"]')?.textContent === 'Window percentage', 'restored mode switch shows percent')
check(button('Restore defaults')?.disabled === true, 'restore defaults is disabled when already default')
check(contextLine('opencode-go', 'deepseek-v4.1-flash')?.threshold === 800000, 'restoring defaults returns the shared trigger line to 80 percent')

// External Agent Provider thresholds are independent from native model overrides.
const agentSwitch = (provider) => container.querySelector(`button[role="switch"][aria-label="Custom threshold for ${provider}"]`)
const grokSwitch = agentSwitch('Grok Build')
const googleSwitch = agentSwitch('Google AI Plan / Antigravity')
check(grokSwitch?.getAttribute('aria-checked') === 'false' && googleSwitch?.getAttribute('aria-checked') === 'false', 'external Agent Provider controls start disabled and inherit the global rule')
check(text().includes('Following the global rule (80%).'), 'disabled Agent Provider rows display the inherited global value')
await click(grokSwitch)
check(agentSwitch('Grok Build')?.getAttribute('aria-checked') === 'true', 'Grok Build can enable its own threshold')
const grokPercent = input('Grok Build trigger ratio')
check(grokPercent?.value === '80' && container.querySelector('#pa-agent-compaction-mode-grok-build') === null, 'Grok receives a percentage input without token-mode controls', JSON.stringify({ value: grokPercent?.value }))
await setInput(grokPercent, '65')
await click(googleSwitch)
await setInput(input('Google AI Plan / Antigravity trigger ratio'), '55')
check(text().includes('Grok Build accepts a percentage only'), 'Grok row explains its percentage-only boundary')
await click(save())
const independent = state.own.compaction.agentProviderOverrides
check(independent.length === 2
  && independent.find((item) => item.provider === 'google-ai-plan')?.mode === 'percent'
  && independent.find((item) => item.provider === 'google-ai-plan')?.thresholdPercent === 55
  && independent.find((item) => item.provider === 'grok-build')?.mode === 'percent'
  && independent.find((item) => item.provider === 'grok-build')?.thresholdPercent === 65, 'save persists different percentages for Antigravity and Grok in one compaction revision', JSON.stringify(independent))
check(state.own.compaction.thresholdPercent === 80 && state.own.compaction.modelOverrides.length === 0, 'Agent Provider thresholds do not change the native global rule or create model overrides')
check(text().includes('external Agents at their next launch'), 'save notice distinguishes native pressure checks from external Agent launches')
await setInput(input('Grok Build trigger ratio'), '101')
check(save()?.disabled === true && text().includes('The Agent Provider percentage must be an integer from 1 to 100.'), 'invalid Agent Provider percentage is shown inline and disables save')
await setInput(input('Grok Build trigger ratio'), '65')
const googleModes = container.querySelector('[role="tablist"][aria-label="Google AI Plan / Antigravity Threshold mode"]')
check(googleModes !== null, 'Antigravity exposes its own percentage/token mode selector')
await click([...googleModes.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === 'Fixed token budget'))
await setInput(input('Google AI Plan / Antigravity fixed input budget (tokens)'), 'abc')
check(save()?.disabled === true && text().includes('The Agent Provider token budget must be a positive integer.'), 'invalid Antigravity token budget is shown inline')
await setInput(input('Google AI Plan / Antigravity fixed input budget (tokens)'), '333000')
await click(save())
const tokenProvider = state.own.compaction.agentProviderOverrides.find((item) => item.provider === 'google-ai-plan')
const percentProvider = state.own.compaction.agentProviderOverrides.find((item) => item.provider === 'grok-build')
check(tokenProvider?.mode === 'tokens' && tokenProvider?.thresholdTokens === 333000 && percentProvider?.thresholdPercent === 65, 'Antigravity token budget and Grok percentage persist independently', JSON.stringify(state.own.compaction.agentProviderOverrides))
await click(button('Restore defaults'))
check(state.own.compaction.agentProviderOverrides.length === 0, 'restore defaults removes external Agent Provider overrides')
check(agentSwitch('Grok Build')?.getAttribute('aria-checked') === 'false' && agentSwitch('Google AI Plan / Antigravity')?.getAttribute('aria-checked') === 'false', 'restored editor returns both Agent Providers to inherit global')

await act(async () => { root.unmount() })
for (const dispose of disposers.reverse()) dispose()
check(displayBridge() === undefined, 'unmounting provider-hub removes its shared display bridge')
check(legacyDisplayBridge() === undefined, 'unmounting provider-hub also removes the legacy local patch alias')
check(contextLine('opencode-go', 'deepseek-v4.1-flash')?.threshold === 800000, 'after bridge removal the context estimator falls back to its original calculation')
console.log(checks.length - failures.length + '/' + checks.length + ' checks passed')
if (failures.length > 0) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1) }
console.log('COMPACTION DOM OK')
