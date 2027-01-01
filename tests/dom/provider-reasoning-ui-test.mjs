// DOM coverage for provider-level thinking levels and per-model reasoningEfforts:
// AddProviderDialog, EditProviderDialog and ModelListEditor persist exact
// llm-pi-ai-compliant values to both provider-accounts and llm-pi-ai, clear
// them back to defaults, and keep pre-existing custom maps during edits.
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from '../helpers/dsh-primitives-mock.mjs'

const CLIENT = fileURLToPath(new URL('../../dist/client.js', import.meta.url))
const CATALOG_FILE = fileURLToPath(new URL('../../provider-catalog.json', import.meta.url))
const NS = 'provider-accounts'
const PI = 'llm-pi-ai'
const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const STANDARD = { low: 'low', medium: 'medium', high: 'high' }
const EXTENDED = { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }
const FULL = { off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
const CUSTOM_EFFORTS = { low: 'LOW', high: 'H' }
const CUSTOM_COMPAT = { supportsReasoningEffort: true, supportsTemperature: false }

const failures = []
let passedChecks = 0
const check = (ok, label, detail) => {
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${detail}`)
  if (ok) passedChecks += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : detail === undefined ? '' : ` -> ${detail}`}`)
}
const sameJson = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected)

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:55099/' })
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'HTMLSelectElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  if (window[key] === undefined) continue
  try { globalThis[key] = window[key] } catch { /* read-only globals */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = window

const catalog = JSON.parse(readFileSync(CATALOG_FILE, 'utf8'))
const answer = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => JSON.stringify(value) })
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/api/provider-agents-catalog')) return answer(catalog)
  return answer({ ok: true })
}

const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { act } = require('react-dom/test-utils')

const initialModel = {
  id: 'think-pro', name: 'Think Pro', contextWindow: 131072, maxTokens: 16384, input: ['text'],
  reasoningEfforts: { ...CUSTOM_EFFORTS }, compat: { ...CUSTOM_COMPAT },
}
const state = {
  own: {
    providers: [{
      id: 'acme-think', name: 'Acme Think', catalog: false, api: 'openai-completions', baseURL: 'https://think.example/v1',
      reasoning: 'high', models: [structuredClone(initialModel)],
      accounts: [{ id: 'acme-think-a1', label: 'Primary', ref: 'ACME_THINK_API_KEY' }],
    }],
    failover: { enabled: false, codes: ['QUOTA'], maxHops: 1 },
  },
  pi: {
    providers: {
      'acme-think': {
        apiKeyEnv: 'ACME_THINK_API_KEY', api: 'openai-completions', baseURL: 'https://think.example/v1',
        displayName: 'Acme Think', reasoning: 'high', models: [structuredClone(initialModel)],
      },
    },
  },
  ownRevision: 1,
  piRevision: 2,
}
const calls = []
const ok = (value) => ({ ok: true, value })
const view = (ns, value, revision) => ({ ns, autoGenerate: false, schema: { type: 'object' }, applies: 'live', revision, secrets: [], value })
const applyOps = (target, ops) => {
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
const remote = {
  settings: {
    describe: async () => ok({ writable: true, hasDocument: true, namespaces: [view(NS, structuredClone(state.own), state.ownRevision), view(PI, structuredClone(state.pi), state.piRevision)] }),
    mutate: async (ns, ops, revision) => {
      calls.push({ kind: 'mutate', ns, ops: structuredClone(ops), revision })
      if (ns === NS) {
        applyOps(state.own, ops)
        state.ownRevision += 1
        return ok(view(NS, structuredClone(state.own), state.ownRevision))
      }
      applyOps(state.pi, ops)
      state.piRevision += 1
      return ok(view(PI, structuredClone(state.pi), state.piRevision))
    },
  },
  credentials: {
    describe: async (refs) => { calls.push({ kind: 'credentials.describe', refs }); return ok(Object.fromEntries(refs.map((ref) => [ref, { configured: true, writable: true }]))) },
    set: async (ref, value) => { calls.push({ kind: 'credentials.set', ref, value }); return ok(undefined) },
    unset: async (ref) => { calls.push({ kind: 'credentials.unset', ref }); return ok(undefined) },
  },
  llm: {
    discoverModels: async () => ok([]),
    listConfigurableProviders: async () => ok([]),
  },
  models: { catalog: async () => ok({ groups: [] }) },
  $on: () => () => {},
}

const pending = []
const localeDicts = {}
let registered
let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?t=${Date.now()}`)
check(definition !== undefined, 'client module registered')
const ctx = {
  effect(fn) { const dispose = fn(); pending.push(typeof dispose === 'function' ? dispose : () => {}); return () => {} },
  on() { return () => {} },
  inject(deps, callback) { const value = callback(this); return () => { if (typeof value === 'function') value() } },
  get() { return undefined },
  logger: { info() {}, warn() {}, error() {} },
  slots: {
    inject(slot, callback) { const dispose = callback(); pending.push(typeof dispose === 'function' ? dispose : () => {}); return () => {} },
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
const plugin = definition.factory((name) => {
  if (name === 'react') return React
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return mockDshPrimitives(React)
  throw new Error(`unexpected module: ${name}`)
})
plugin.apply(ctx)
check(registered?.declaration?.id === 'provider-accounts', 'settings page registered')

const props = registered.declaration.inject()
const container = window.document.getElementById('root')
const root = ReactDOMClient.createRoot(container)
const flush = async (rounds = 10) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
await act(async () => { root.render(React.createElement(registered.component, props)) })
await flush(16)

const dialog = () => container.querySelector('[role="dialog"]')
const addPanel = () => container.querySelector('[data-add-provider-panel="true"]')
const buttonIn = (scope, label) => [...(scope?.querySelectorAll('button') ?? [])].find((element) => (element.textContent ?? '').trim() === label)
const click = async (element, label) => {
  check(element !== undefined && element !== null, `control present: ${label}`)
  if (element === undefined || element === null) return
  await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await flush(12)
}
const setInputValue = (element, value) => {
  const prototype = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value)
  element.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const fill = async (element, value, label) => {
  check(element !== undefined && element !== null, `field present: ${label}`)
  if (element === undefined || element === null) return
  await act(async () => { setInputValue(element, value) })
  await flush(3)
}
const choose = async (select, value, label) => {
  check(select !== undefined && select !== null && [...select.options].some((option) => option.value === value), `option present: ${label ?? value}`, select === null || select === undefined ? 'missing select' : JSON.stringify([...select.options].map((option) => option.value)))
  if (select === undefined || select === null) return
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set?.call(select, value)
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await flush(12)
}
const lastOps = (ns) => calls.filter((call) => call.kind === 'mutate' && call.ns === ns).at(-1)?.ops ?? []
const optionValues = (select) => [...(select?.options ?? [])].map((option) => option.value)
const ownProvider = (id) => state.own.providers.find((provider) => provider.id === id)
const piProvider = (id) => state.pi.providers[id]
const providerReasoningField = (scope, attribute) => scope?.querySelector(`[${attribute}="true"]`) ?? null

// ------------------------------------------------- A. Edit a pre-existing custom provider
check(container.querySelector('[data-edit-provider="acme-think"]') !== null, 'seeded custom provider row renders')

await click(container.querySelector('[data-edit-provider="acme-think"]'), 'Edit acme-think provider')
let edit = dialog()
let editReasoning = providerReasoningField(edit, 'data-edit-provider-reasoning')
check(editReasoning !== null, 'EditProviderDialog renders [data-edit-provider-reasoning] for custom providers')
check(editReasoning?.value === 'high', 'edit dialog echoes the stored provider reasoning', editReasoning?.value)
check(sameJson(optionValues(editReasoning), ['', ...LEVELS]), 'edit provider reasoning offers model default plus all seven thinking levels', JSON.stringify(optionValues(editReasoning)))
let modelSelect = edit?.querySelector('[data-model-reasoning="think-pro"]') ?? null
check(modelSelect !== null, 'ModelListEditor renders [data-model-reasoning="think-pro"] on the model row')
check(modelSelect?.value === 'custom', 'pre-existing custom reasoningEfforts maps to the custom option', modelSelect?.value)
check(optionValues(modelSelect).includes('custom'), 'custom effort map exposes a custom option')
check(sameJson(optionValues(modelSelect).filter((value) => value !== 'custom'), ['', 'off', 'standard', 'toggle-standard', 'extended', 'full']), 'model reasoning selector lists every preset', JSON.stringify(optionValues(modelSelect)))

// Unrelated edit: rename, then confirm the custom map and compat survive.
calls.length = 0
await fill(edit.querySelector('[data-edit-provider-name]'), 'Acme Think 2', 'edit provider name')
await click(buttonIn(edit, 'Save models'), 'Save custom provider rename')
check(dialog() === null, 'edit dialog closes after save')
check(ownProvider('acme-think')?.name === 'Acme Think 2' && piProvider('acme-think')?.displayName === 'Acme Think 2', 'rename persists to both namespaces')
check(sameJson(ownProvider('acme-think')?.models?.[0]?.reasoningEfforts, CUSTOM_EFFORTS), 'unrelated edit preserves the custom reasoningEfforts map in provider-accounts', JSON.stringify(ownProvider('acme-think')?.models?.[0]))
check(sameJson(piProvider('acme-think')?.models?.[0]?.reasoningEfforts, CUSTOM_EFFORTS), 'unrelated edit preserves the custom reasoningEfforts map in llm-pi-ai', JSON.stringify(piProvider('acme-think')?.models?.[0]))
check(sameJson(ownProvider('acme-think')?.models?.[0]?.compat, CUSTOM_COMPAT) && sameJson(piProvider('acme-think')?.models?.[0]?.compat, CUSTOM_COMPAT), 'model compat survives the unrelated edit in both namespaces')
check(ownProvider('acme-think')?.reasoning === 'high' && piProvider('acme-think')?.reasoning === 'high', 'provider reasoning survives the unrelated edit')
const renameProfile = lastOps(PI).find((op) => op.op === 'set' && sameJson(op.path, ['providers', 'acme-think']))?.value
check(sameJson(renameProfile?.models?.[0]?.reasoningEfforts, CUSTOM_EFFORTS) && renameProfile?.models?.[0]?.compat?.supportsReasoningEffort === true, 'llm-pi-ai route write carries the preserved custom map and compat', JSON.stringify(renameProfile?.models?.[0]))
check(lastOps(NS).some((op) => op.path?.join('.') === 'providers.0.reasoning') === false, 'an unchanged provider reasoning emits no spurious op', JSON.stringify(lastOps(NS)))

// Preset -> extended, then off, then default.
await click(container.querySelector('[data-edit-provider="acme-think"]'), 'Reopen Edit acme-think')
edit = dialog()
modelSelect = edit?.querySelector('[data-model-reasoning="think-pro"]') ?? null
await choose(modelSelect, 'extended', 'model extended preset')
await click(buttonIn(edit, 'Save models'), 'Save extended model reasoning')
check(sameJson(ownProvider('acme-think')?.models?.[0]?.reasoningEfforts, EXTENDED), 'extended preset persists exact reasoningEfforts to provider-accounts', JSON.stringify(ownProvider('acme-think')?.models?.[0]?.reasoningEfforts))
check(sameJson(piProvider('acme-think')?.models?.[0]?.reasoningEfforts, EXTENDED), 'extended preset persists exact reasoningEfforts to llm-pi-ai', JSON.stringify(piProvider('acme-think')?.models?.[0]?.reasoningEfforts))
check(sameJson(ownProvider('acme-think')?.models?.[0]?.compat, CUSTOM_COMPAT) && sameJson(piProvider('acme-think')?.models?.[0]?.compat, CUSTOM_COMPAT), 'compat survives changing the reasoning preset')

await click(container.querySelector('[data-edit-provider="acme-think"]'), 'Reopen Edit acme-think for off')
edit = dialog()
modelSelect = edit?.querySelector('[data-model-reasoning="think-pro"]') ?? null
check(modelSelect?.value === 'extended', 'reopened editor matches the saved extended preset', modelSelect?.value)
await choose(modelSelect, 'off', 'model off preset')
await click(buttonIn(edit, 'Save models'), 'Save off model reasoning')
check(ownProvider('acme-think')?.models?.[0]?.reasoningEfforts === false, 'off preset persists explicit false to provider-accounts', JSON.stringify(ownProvider('acme-think')?.models?.[0]?.reasoningEfforts))
check(piProvider('acme-think')?.models?.[0]?.reasoningEfforts === false, 'off preset persists explicit false to llm-pi-ai', JSON.stringify(piProvider('acme-think')?.models?.[0]?.reasoningEfforts))

await click(container.querySelector('[data-edit-provider="acme-think"]'), 'Reopen Edit acme-think for default')
edit = dialog()
modelSelect = edit?.querySelector('[data-model-reasoning="think-pro"]') ?? null
check(modelSelect?.value === 'off', 'reopened editor matches the saved off preset', modelSelect?.value)
await choose(modelSelect, '', 'model default preset')
await click(buttonIn(edit, 'Save models'), 'Save default model reasoning')
check(Object.hasOwn(ownProvider('acme-think')?.models?.[0] ?? {}, 'reasoningEfforts') === false, 'default preset omits reasoningEfforts from provider-accounts', JSON.stringify(ownProvider('acme-think')?.models?.[0]))
check(Object.hasOwn(piProvider('acme-think')?.models?.[0] ?? {}, 'reasoningEfforts') === false, 'default preset omits reasoningEfforts from llm-pi-ai', JSON.stringify(piProvider('acme-think')?.models?.[0]))
check(sameJson(ownProvider('acme-think')?.models?.[0]?.compat, CUSTOM_COMPAT) && sameJson(piProvider('acme-think')?.models?.[0]?.compat, CUSTOM_COMPAT), 'compat survives clearing reasoningEfforts')

// Clear provider-level reasoning back to model default.
calls.length = 0
await click(container.querySelector('[data-edit-provider="acme-think"]'), 'Reopen Edit acme-think for provider default')
edit = dialog()
editReasoning = providerReasoningField(edit, 'data-edit-provider-reasoning')
check(editReasoning?.value === 'high', 'reopened editor still shows stored provider reasoning', editReasoning?.value)
await choose(editReasoning, '', 'provider reasoning default')
await click(buttonIn(edit, 'Save models'), 'Save provider reasoning default')
check(Object.hasOwn(ownProvider('acme-think') ?? {}, 'reasoning') === false, 'clearing provider reasoning unsets it from provider-accounts', JSON.stringify(ownProvider('acme-think')))
check(Object.hasOwn(piProvider('acme-think') ?? {}, 'reasoning') === false, 'clearing provider reasoning unsets it from llm-pi-ai', JSON.stringify(piProvider('acme-think')))
const clearOwnOps = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).flatMap((call) => call.ops)
const clearPiOps = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).flatMap((call) => call.ops)
check(clearOwnOps.some((op) => op.op === 'unset' && sameJson(op.path, ['providers', '0', 'reasoning'])), 'provider-accounts receives an explicit unset for cleared reasoning', JSON.stringify(clearOwnOps))
const clearedCustomRoute = clearPiOps.find((op) => op.op === 'set' && sameJson(op.path, ['providers', 'acme-think']))
check(
  clearPiOps.some((op) => op.op === 'unset' && sameJson(op.path, ['providers', 'acme-think', 'reasoning']))
    || (clearedCustomRoute !== undefined && Object.hasOwn(clearedCustomRoute.value ?? {}, 'reasoning') === false),
  'llm-pi-ai drops the cleared reasoning field (explicit unset or a clean wholesale route write)',
  JSON.stringify(clearPiOps),
)
check(sameJson(ownProvider('acme-think')?.models?.[0]?.compat, CUSTOM_COMPAT) && sameJson(piProvider('acme-think')?.models?.[0]?.compat, CUSTOM_COMPAT), 'compat survives clearing provider reasoning')

// ------------------------------------------------- B. Add a catalog provider with a provider default
calls.length = 0
await click(container.querySelector('[data-add-provider-trigger="true"]'), 'Open add provider panel for catalog')
let panel = addPanel()
check(panel !== null, 'add provider panel opens')
await choose(panel.querySelector('select[data-provider-preset="true"]'), 'openai', 'openai catalog preset')
panel = addPanel()
let addReasoning = providerReasoningField(panel, 'data-add-provider-reasoning')
check(addReasoning !== null, 'AddProviderDialog renders [data-add-provider-reasoning] for catalog model providers')
check(addReasoning?.value === '', 'add dialog provider reasoning starts on model default', addReasoning?.value)
check(sameJson(optionValues(addReasoning), ['', ...LEVELS]), 'add provider reasoning offers model default plus all seven thinking levels', JSON.stringify(optionValues(addReasoning)))
await choose(addReasoning, 'high', 'catalog provider reasoning high')
await fill(panel.querySelector('input[type="password"]'), 'sk-openai-123456', 'openai key')
await flush(2)
await click(buttonIn(panel, 'Add provider'), 'Submit catalog provider with reasoning')
check(addPanel() === null, 'add panel closes after catalog provider save')
check(ownProvider('openai')?.reasoning === 'high', 'catalog provider reasoning persists to provider-accounts', JSON.stringify(ownProvider('openai')))
check(piProvider('openai')?.reasoning === 'high', 'catalog provider reasoning persists to llm-pi-ai', JSON.stringify(piProvider('openai')))
const catalogPiOps = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).flatMap((call) => call.ops)
check(catalogPiOps.some((op) => op.op === 'set' && sameJson(op.path, ['providers', 'openai', 'reasoning']) && op.value === 'high'), 'catalog route receives the reasoning set op', JSON.stringify(catalogPiOps))

// Edit the catalog provider's reasoning through EditProviderDialog and clear it.
await click(container.querySelector('[data-edit-provider="openai"]'), 'Edit openai catalog provider')
edit = dialog()
editReasoning = providerReasoningField(edit, 'data-edit-provider-reasoning')
check(editReasoning !== null && editReasoning.value === 'high', 'catalog edit dialog echoes provider reasoning', editReasoning?.value)
await choose(editReasoning, 'low', 'catalog provider reasoning low')
await click(buttonIn(edit, 'Save models'), 'Save catalog reasoning low')
check(ownProvider('openai')?.reasoning === 'low' && piProvider('openai')?.reasoning === 'low', 'edited catalog reasoning persists to both namespaces', JSON.stringify({ own: ownProvider('openai')?.reasoning, pi: piProvider('openai')?.reasoning }))
await click(container.querySelector('[data-edit-provider="openai"]'), 'Reopen openai catalog provider')
edit = dialog()
editReasoning = providerReasoningField(edit, 'data-edit-provider-reasoning')
await choose(editReasoning, '', 'catalog provider reasoning default')
await click(buttonIn(edit, 'Save models'), 'Save catalog reasoning default')
check(Object.hasOwn(ownProvider('openai') ?? {}, 'reasoning') === false && Object.hasOwn(piProvider('openai') ?? {}, 'reasoning') === false, 'cleared catalog reasoning is unset from both namespaces', JSON.stringify({ own: ownProvider('openai'), pi: piProvider('openai') }))

// ------------------------------------------------- C. Add a custom API provider with model presets
calls.length = 0
await click(container.querySelector('[data-add-provider-trigger="true"]'), 'Open add provider panel for custom')
panel = addPanel()
await click(buttonIn(panel, 'Custom model API'), 'Switch to Custom model API tab')
panel = addPanel()
check(panel?.querySelector('[data-add-mode="custom"]') !== null, 'custom model API panel renders')
addReasoning = providerReasoningField(panel, 'data-add-provider-reasoning')
check(addReasoning !== null, 'AddProviderDialog renders [data-add-provider-reasoning] for custom API providers')
await fill(panel.querySelector('input[id$="-cid"]'), 'acme-added', 'custom provider id')
await fill(panel.querySelector('input[id$="-cname"]'), 'Acme Added', 'custom provider display name')
await fill(panel.querySelector('input[type="url"]'), 'https://added.example/v1', 'custom provider base URL')
await fill(panel.querySelector('input[type="password"]'), 'sk-added-123456', 'custom provider key')
await choose(addReasoning, 'medium', 'custom provider reasoning medium')
await fill(panel.querySelector('[data-model-add-input]'), 'added-think', 'first custom model id')
await click(panel.querySelector('[data-model-add-btn]'), 'Add first custom model')
let addedSelect = panel.querySelector('[data-model-reasoning="added-think"]')
check(addedSelect !== null && addedSelect.value === '', 'newly added model starts on the default reasoning preset', addedSelect?.value)
await choose(addedSelect, 'standard', 'first model standard preset')
await fill(panel.querySelector('[data-model-add-input]'), 'added-plain', 'second custom model id')
await click(panel.querySelector('[data-model-add-btn]'), 'Add second custom model')
let plainSelect = panel.querySelector('[data-model-reasoning="added-plain"]')
await choose(plainSelect, 'off', 'second model off preset')
await click(buttonIn(panel, 'Add provider'), 'Submit custom provider with reasoning presets')
check(addPanel() === null, 'add panel closes after custom provider save')
const addedOwn = ownProvider('acme-added')
const addedPi = piProvider('acme-added')
check(addedOwn?.reasoning === 'medium', 'custom provider reasoning persists to provider-accounts', JSON.stringify(addedOwn))
check(addedPi?.reasoning === 'medium', 'custom provider reasoning persists to llm-pi-ai', JSON.stringify(addedPi))
check(sameJson(addedOwn?.models?.[0]?.reasoningEfforts, STANDARD), 'custom provider model standard preset persists to provider-accounts', JSON.stringify(addedOwn?.models?.[0]?.reasoningEfforts))
check(sameJson(addedPi?.models?.[0]?.reasoningEfforts, STANDARD), 'custom provider model standard preset persists to llm-pi-ai', JSON.stringify(addedPi?.models?.[0]?.reasoningEfforts))
check(addedOwn?.models?.[1]?.reasoningEfforts === false && addedPi?.models?.[1]?.reasoningEfforts === false, 'custom provider model off preset persists explicit false to both namespaces', JSON.stringify({ own: addedOwn?.models?.[1], pi: addedPi?.models?.[1] }))

// ------------------------------------------------- D. Add a declared preset (Huawei MaaS) with reasoning
calls.length = 0
await click(container.querySelector('[data-add-provider-trigger="true"]'), 'Open add provider panel for declared preset')
panel = addPanel()
await choose(panel.querySelector('select[data-provider-preset="true"]'), 'huawei-maas', 'Huawei MaaS declared preset')
panel = addPanel()
addReasoning = providerReasoningField(panel, 'data-add-provider-reasoning')
check(addReasoning !== null, 'declared Huawei MaaS preset renders [data-add-provider-reasoning]')
check(panel.querySelector('[data-declared-endpoint]')?.value === 'https://api.modelarts-maas.com/openai/v1', 'declared Huawei endpoint is prefilled', panel.querySelector('[data-declared-endpoint]')?.value)
await choose(addReasoning, 'low', 'Huawei provider reasoning low')
await fill(panel.querySelector('input[type="password"]'), 'sk-huawei-123456', 'Huawei key')
const declaredEditor = panel.querySelector('[data-model-list-editor="declared"]')
await fill(declaredEditor.querySelector('[data-model-add-input]'), 'glm-think', 'Huawei model id')
await click(declaredEditor.querySelector('[data-model-add-btn]'), 'Add Huawei model')
checked: {
  const huaweiModelSelect = panel.querySelector('[data-model-reasoning="glm-think"]')
  check(huaweiModelSelect !== null, 'declared preset model row exposes [data-model-reasoning="glm-think"]')
  await choose(huaweiModelSelect, 'full', 'Huawei model full preset')
}
await click(buttonIn(panel, 'Add provider'), 'Submit Huawei MaaS with reasoning')
check(addPanel() === null, 'add panel closes after Huawei provider save')
const huaweiOwn = ownProvider('huawei-maas')
const huaweiPi = piProvider('huawei-maas')
check(huaweiOwn?.reasoning === 'low', 'declared provider reasoning persists to provider-accounts', JSON.stringify(huaweiOwn))
check(huaweiPi?.reasoning === 'low', 'declared provider reasoning persists to llm-pi-ai', JSON.stringify(huaweiPi))
check(sameJson(huaweiOwn?.models?.[0]?.reasoningEfforts, FULL) && sameJson(huaweiPi?.models?.[0]?.reasoningEfforts, FULL), 'declared provider model full preset persists exact map to both namespaces', JSON.stringify({ own: huaweiOwn?.models?.[0]?.reasoningEfforts, pi: huaweiPi?.models?.[0]?.reasoningEfforts }))
const huaweiRouteOps = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).flatMap((call) => call.ops)
const huaweiProfileWrite = huaweiRouteOps.find((op) => op.op === 'set' && sameJson(op.path, ['providers', 'huawei-maas']))
check(huaweiProfileWrite?.value?.reasoning === 'low' && sameJson(huaweiProfileWrite?.value?.models?.[0]?.reasoningEfforts, FULL), 'declared provider route write carries reasoning and model reasoningEfforts', JSON.stringify(huaweiProfileWrite?.value))

console.log(`\n${failures.length === 0 ? 'PROVIDER REASONING UI OK' : `PROVIDER REASONING UI FAILED (${failures.length})`} (${passedChecks} checks)`)
for (const failure of failures) console.log(` - ${failure}`)
await act(async () => { root.unmount() })
for (const dispose of pending.reverse()) dispose()
process.exit(failures.length === 0 ? 0 : 1)
