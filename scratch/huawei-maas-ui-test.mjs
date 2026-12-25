// Focused jsdom test for adding a provider when model probing is skipped or fails.
// Run with: node scratch/huawei-maas-ui-test.mjs no-models|skip|failure|custom-failure|catalog-smoke|oauth-smoke
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from './dsh-primitives-mock.mjs'

const scenario = process.argv[2] ?? 'skip'
const CLIENT = 'C:\\Users\\Administrator\\repos\\dsh-provider-hub\\plugin\\client.js'
const CATALOG = 'C:\\Users\\Administrator\\repos\\dsh-provider-hub\\plugin\\provider-catalog.json'
const NS = 'provider-accounts'
const PI = 'llm-pi-ai'
const CHINA_ENDPOINT = 'https://api.modelarts-maas.com/openai/v1'
const INTL_ENDPOINT = 'https://api-ap-southeast-1.modelarts-maas.com/openai/v1'

const failures = []
const check = (ok, label, detail) => {
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${detail}`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${scenario}] ${label}${ok ? '' : detail === undefined ? '' : ` -> ${detail}`}`)
}

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:55099/' })
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  if (window[key] === undefined) continue
  try { globalThis[key] = window[key] } catch { /* read-only globals */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = window

const answer = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => JSON.stringify(value) })
const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'))
globalThis.fetch = async (url) => {
  const target = String(url)
  if (target.endsWith('/api/provider-agents-catalog')) return answer(catalog)
  return answer({ ok: true })
}

const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { act } = require('react-dom/test-utils')

const state = { own: { providers: [], failover: { enabled: false, codes: ['QUOTA'], maxHops: 1 } }, pi: { providers: {} }, ownRevision: 1, piRevision: 2 }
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
      calls.push({ kind: 'mutate', ns, ops, revision })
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
    discoverModels: async (ns, request) => {
      calls.push({ kind: 'discover', ns, request })
      if (scenario === 'skip') throw new Error('discovery must not be called when it is skipped')
      return { ok: false, error: { code: 'discovery-failed', message: 'HTTP 401 Unauthorized' } }
    },
    listConfigurableProviders: async () => ok([]),
  },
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

const text = () => container.textContent ?? ''
const dialog = () => container.querySelector('[data-add-provider-panel], [role="dialog"]')
const button = (label, scope = container) => [...scope.querySelectorAll('button')].find((element) => {
  const value = (element.textContent ?? '').trim()
  return typeof label === 'string' ? value === label : label.test(value)
})
const ADD_PROVIDER = /^(?:＋\s*)?(?:Add provider|添加提供商)$/
const DISCOVER = /^(?:Discover models|探测模型)$/
const CUSTOM_TAB = /^(?:Custom model API|自定义模型 API)$/
const hasProbeFailure = (value) => /Probe failed: HTTP 401 Unauthorized|探测失败：HTTP 401 Unauthorized/.test(value) && /Probing is optional|探测是可选项/.test(value)
const click = async (element, label) => {
  check(element !== undefined, `control present: ${label}`)
  if (element === undefined) return
  await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await flush(12)
}
const setValue = (element, value) => {
  check(element !== undefined, 'input present')
  if (element === undefined) return
  const prototype = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const fill = async (element, value) => {
  await act(async () => { setValue(element, value) })
  await flush(3)
}
const choose = async (select, value) => {
  check(select !== undefined && [...select.options].some((option) => option.value === value), `option present: ${value}`)
  if (select === undefined) return
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(select, value)
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await flush(12)
}

await click(button(ADD_PROVIDER), 'Add provider')
const modal = dialog()
check(modal !== null && modal.hasAttribute('data-add-provider-panel') && container.querySelector('[role="dialog"]') === null, 'add-provider composer opens inline instead of as a modal', modal?.outerHTML?.slice(0, 220))
const selectedMode = modal?.querySelector('[role="tab"][aria-selected="true"]')
check(modal?.previousElementSibling?.classList.contains('ps-surface') && modal?.querySelectorAll('[role="tab"]').length === 2 && selectedMode?.getAttribute('aria-selected') === 'true' && /^(?:Third-party model providers|第三方模型提供商)$/.test(selectedMode?.textContent ?? ''), 'composer sits under provider list and exposes native segmented modes', modal?.outerHTML?.slice(0, 500))

if (scenario === 'catalog-smoke') {
  const providerSelect = modal.querySelector('[data-provider-preset="true"]')
  check([...providerSelect.querySelectorAll('optgroup')].length === 2 && /^(?:Third-party model providers|第三方模型提供商)$/.test(providerSelect.querySelector('optgroup')?.getAttribute('label') ?? ''), 'catalog groups model and agent providers behind a native select', providerSelect.outerHTML.slice(0, 300))
  await choose(providerSelect, 'openai')
  let current = dialog()
  const keyInput = current.querySelector('input[type="password"]')
  check(keyInput?.placeholder === (keyInput.placeholder.includes('输入') ? '输入 API 密钥' : 'Enter your API key') && current.querySelectorAll('.pah-grid').length === 1, 'built-in provider shows one compact API-key form and collapsed advanced fields', current.outerHTML.slice(0, 300))
  const keyField = keyInput.closest('.pa-field')
  const modelsHeading = [...current.querySelectorAll('.pah-sectionTitle')].find((node) => node.textContent === (keyInput.placeholder.includes('输入') ? '模型' : 'Models'))
  check(keyField !== null && modelsHeading !== undefined && (keyField.compareDocumentPosition(modelsHeading) & window.Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && current.querySelector('.pah-details:not([open])') !== null, 'API key precedes catalog model note, while name and reference stay in Advanced', current.textContent.slice(-450))
  await fill(keyInput, 'sk-render-smoke')
  await click(button(CUSTOM_TAB, current), 'Custom model API tab')
  current = dialog()
  check(current.querySelector('[data-provider-preset]') === null && current.querySelectorAll('.pah-grid').length === 3 && current.querySelector('input[type="password"]')?.value === '', 'custom mode uses two-column identity/endpoint grids and keeps separate draft state')
  await click(button(/^(?:Third-party model providers|第三方模型提供商)$/, current), 'Back to catalog tab')
  current = dialog()
  check(current.querySelector('[data-provider-preset="true"]')?.value === 'openai' && current.querySelector('input[type="password"]')?.value === 'sk-render-smoke', 'switching modes preserves the catalog provider and key draft')
  await click(button(/^(?:Cancel|取消)$/, current), 'Cancel inline composer')
  check(dialog() === null && container.querySelector('[data-add-provider-trigger="true"]') !== null, 'Cancel closes the inline composer and restores the dashed entry')
} else if (scenario === 'oauth-smoke') {
  await choose(modal.querySelector('[data-provider-preset="true"]'), 'chatgpt')
  const current = dialog()
  check(current.querySelector('input[type="password"]') === null && /OAuth|sign-in|登录|Sign in/.test(current.textContent ?? '') && button(/^(?:Sign in|登录)$/, current) !== undefined, 'OAuth provider keeps its sign-in block without API-key fields')
  await click(button(/^(?:Cancel|取消)$/, current), 'Cancel OAuth composer')
  check(dialog() === null, 'OAuth composer closes without changing settings')
} else if (scenario === 'custom-failure') {
  await click(button(CUSTOM_TAB, modal), 'Custom endpoint tab')
  const current = dialog()
  const protocolSelect = current.querySelector('select')
  check([...protocolSelect?.options ?? []].map((option) => option.textContent).join('|') === 'OpenAI Chat Completions|OpenAI Responses|Anthropic Messages', 'API protocol options show readable native names, not translation keys', [...protocolSelect?.options ?? []].map((option) => option.textContent).join('|'))
  const textInputs = [...current.querySelectorAll('input[type="text"]')]
  await fill(textInputs[0], 'acme-gateway')
  await fill(textInputs[1], 'Acme Gateway')
  await fill(current.querySelector('input[type="url"]'), 'https://gateway.example.test/v1')
  await fill(current.querySelector('input[type="password"]'), 'sk-acme-manual')
  await fill(current.querySelector('[data-custom-models="true"]'), 'acme-chat-1, acme-chat-2\nacme-chat-1')
  check(/Models to save: 2|将保存 2 个模型/.test(current.textContent ?? ''), 'manual custom model IDs render before probing', current.textContent?.slice(-400))
  await click(button(DISCOVER, current), 'Discover models (custom, fails)')
  const after = dialog()
  check(calls.some((call) => call.kind === 'discover' && call.request?.baseURL === 'https://gateway.example.test/v1' && call.request?.apiKey === 'sk-acme-manual'), 'custom discovery probes the entered draft')
  check(hasProbeFailure(after?.textContent ?? ''), 'custom 401 is shown as a non-blocking probe failure', after?.textContent?.slice(-500))
  check(button(ADD_PROVIDER, after)?.disabled !== true, 'Add provider stays enabled after failed custom probe')
  await click(button(ADD_PROVIDER, after), 'Add provider after failed custom probe')
  const keyWrite = calls.filter((call) => call.kind === 'credentials.set').at(-1)
  check(keyWrite?.ref === 'ACME_GATEWAY_API_KEY' && keyWrite?.value === 'sk-acme-manual', 'custom provider stores key without a successful probe', JSON.stringify(keyWrite))
  const route = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]?.value
  check(route?.baseURL === 'https://gateway.example.test/v1' && route?.models?.map((model) => model.id).join(',') === 'acme-chat-1,acme-chat-2', 'custom route saves exactly the deduped manual models', JSON.stringify(route))
  check(route?.models?.every((model) => model.contextWindow === 262144 && model.maxTokens === 32768 && model.input?.join(',') === 'text'), 'manual models receive the default capacities once', JSON.stringify(route?.models))
  check(dialog() === null && /Acme Gateway added\.|已添加 Acme Gateway。/.test(text()), 'custom provider is added and the dialog closes')
} else {
  const providerSelect = modal.querySelector('[data-provider-preset="true"]')
  const huaweiOption = [...providerSelect?.options ?? []].find((option) => option.value === 'huawei-maas')
  check(huaweiOption !== undefined && huaweiOption.textContent.includes('华为云 MaaS'), 'Huawei MaaS catalog entry present in native provider select', huaweiOption?.textContent)
  await choose(providerSelect, 'huawei-maas')
  let current = dialog()
  const endpoint = current.querySelector('[data-declared-endpoint="true"]')
  const manual = current.querySelector('[data-declared-models="true"]')
  const key = current.querySelector('input[type="password"]')
  check(endpoint?.value === CHINA_ENDPOINT, 'Huawei defaults to the China-site /openai/v1 endpoint', endpoint?.value)
  check(manual?.value.split('\n').join(',') === 'glm-5.3,deepseek-v4.1-flash-1017,DeepSeek-V4.1-Flash-1214', 'Huawei prefills official model IDs for probing-free save', manual?.value)
  check(/Models to save: 3|将保存 3 个模型/.test(current.textContent ?? '') && /Probing is optional|探测是可选项/.test(current.textContent ?? ''), 'Huawei dialog states that probing is optional', current.textContent?.slice(-500))
  await fill(key, 'sk-huawei-test')

  if (scenario === 'no-models') {
    await fill(manual, '')
    current = dialog()
    check(!/Models to save:|将保存 \d+ 个模型/.test(current.textContent ?? ''), 'cleared model IDs remove the save-count chip', current.textContent?.slice(-500))
    await click(button(ADD_PROVIDER, current), 'Add provider with no model IDs')
    const keyWrite = calls.filter((call) => call.kind === 'credentials.set').at(-1)
    check(keyWrite?.ref === 'HUAWEI_MAAS_API_KEY' && keyWrite?.value === 'sk-huawei-test', 'provider key is stored even with zero model IDs', JSON.stringify(keyWrite))
    check(calls.filter((call) => call.kind === 'mutate' && call.ns === PI).length === 0, 'saving without models does not write an invalid empty llm-pi-ai route')
    const entry = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]?.value
    check(entry?.id === 'huawei-maas' && Array.isArray(entry?.models) && entry.models.length === 0 && entry?.accounts?.[0]?.ref === 'HUAWEI_MAAS_API_KEY', 'provider entry and account remain saved without models', JSON.stringify(entry))
    check(dialog() === null && /added without models|尚未配置模型/.test(text()) && state.own.providers.length === 1 && Object.hasOwn(state.pi.providers, 'huawei-maas') === false, 'draft provider is added and the dialog closes without a route')
    let edit = container.querySelector('[data-edit-provider-models="true"]')
    check(edit !== null && /待填模型/.test(container.querySelector('.ps-row[data-provider-id="huawei-maas"]')?.textContent ?? '') && /密钥已保存，未启用路由/.test(text()) && !/已启用/.test(container.querySelector('.ps-row[data-provider-id="huawei-maas"]')?.textContent ?? ''), 'saved draft card offers Edit models and shows that no route is active', text().slice(0, 800))
    await click(edit, 'Edit models on saved draft')
    check(dialog()?.querySelector('[data-edit-models="true"]')?.value === '', 'model editor opens with an empty list')
    await fill(dialog().querySelector('[data-edit-models="true"]'), 'glm-5.4, custom-model-2\nglm-5.4')
    await click(button(/^(?:Save models|保存模型)$/, dialog()), 'Save models to activate route')
    const addedRoute = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]?.value
    check(addedRoute?.apiKeyEnv === 'HUAWEI_MAAS_API_KEY' && addedRoute?.api === 'openai-completions' && addedRoute?.baseURL === CHINA_ENDPOINT && addedRoute?.models?.map((model) => model.id).join(',') === 'glm-5.4,custom-model-2', 'editing models creates the llm-pi-ai route with deduped IDs', JSON.stringify(addedRoute))
    const addedEntryModels = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]
    check(addedEntryModels?.path?.join('.') === 'providers.0.models' && addedEntryModels?.value?.map((model) => model.id).join(',') === 'glm-5.4,custom-model-2', 'provider card entry persists the edited models', JSON.stringify(addedEntryModels))
    check(dialog() === null && Object.hasOwn(state.pi.providers, 'huawei-maas') && state.own.providers[0].models?.length === 2 && /Models for 华为云 MaaS saved|已保存 华为云 MaaS 的模型/.test(text()), 'model editor saves, closes, and activates the route')
    edit = container.querySelector('[data-edit-provider-models="true"]')
    check(edit !== null && /已启用/.test(container.querySelector('.ps-row[data-provider-id="huawei-maas"]')?.textContent ?? '') && !/待填模型/.test(container.querySelector('.ps-row[data-provider-id="huawei-maas"]')?.textContent ?? ''), 'active custom provider card keeps its Edit models action without draft warning', text().slice(0, 800))
    await click(edit, 'Edit active models')
    const activeEditor = dialog()?.querySelector('[data-edit-models="true"]')
    check(activeEditor?.value === 'glm-5.4\ncustom-model-2', 'model editor opens populated from the saved IDs', activeEditor?.value)
    await fill(activeEditor, '')
    await click(button(/^(?:Save models|保存模型)$/, dialog()), 'Clear models and remove live route')
    const removal = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]
    check(removal?.op === 'unset' && removal?.path?.join('.') === 'providers.huawei-maas', 'clearing models removes the live llm-pi-ai route', JSON.stringify(removal))
    const clearedModels = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]?.value
    check(Array.isArray(clearedModels) && clearedModels.length === 0 && state.own.providers.length === 1 && state.own.providers[0].accounts[0].ref === 'HUAWEI_MAAS_API_KEY', 'clearing models keeps the provider, account and key', JSON.stringify(state.own.providers))
    check(Object.hasOwn(state.pi.providers, 'huawei-maas') === false && /Saved 华为云 MaaS without models|已保存 华为云 MaaS，未配置模型/.test(text()) && container.querySelector('[data-edit-provider-models="true"]') !== null, 'cleared provider returns to draft state and can be edited again')
  } else if (scenario === 'skip') {
    check(calls.filter((call) => call.kind === 'discover').length === 0, 'no probe request was issued')
    await click(button(ADD_PROVIDER, current), 'Add provider without probing')
    const keyWrite = calls.filter((call) => call.kind === 'credentials.set').at(-1)
    check(keyWrite?.ref === 'HUAWEI_MAAS_API_KEY' && keyWrite?.value === 'sk-huawei-test', 'key is stored without probing', JSON.stringify(keyWrite))
    const route = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]?.value
    check(route?.baseURL === CHINA_ENDPOINT && route?.api === 'openai-completions', 'route uses the current China-site OpenAI-compatible endpoint', JSON.stringify(route))
    check(route?.models?.map((model) => model.id).join(',') === 'glm-5.3,deepseek-v4.1-flash-1017,DeepSeek-V4.1-Flash-1214', 'route saves the three prefilled Huawei models', JSON.stringify(route?.models))
    check(route?.models?.every((model) => model.contextWindow > 0 && model.maxTokens > 0 && model.input?.join(',') === 'text'), 'saved Huawei models carry capacities and input modalities', JSON.stringify(route?.models))
    const entry = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]?.value
    check(entry?.id === 'huawei-maas' && entry?.catalog === false && entry?.baseURL === CHINA_ENDPOINT, 'page entry records the Huawei custom endpoint', JSON.stringify(entry))
    check(dialog() === null && /华为云 MaaS added\.|已添加 华为云 MaaS。/.test(text()), 'Huawei provider is added without probing and the dialog closes')
  } else {
    await fill(endpoint, INTL_ENDPOINT)
    await fill(manual, 'glm-5.4\nglm-5.3, glm-5.3')
    current = dialog()
    check(/Models to save: 2|将保存 2 个模型/.test(current.textContent ?? ''), 'edited manual model list dedupes and updates the count', current.textContent?.slice(-500))
    await click(button(DISCOVER, current), 'Discover models (Huawei, fails)')
    current = dialog()
    const probe = calls.filter((call) => call.kind === 'discover').at(-1)
    check(probe?.request?.baseURL === INTL_ENDPOINT && probe?.request?.api === 'openai-completions' && probe?.request?.apiKey === 'sk-huawei-test', 'probe sends the edited international /openai/v1 endpoint and typed key', JSON.stringify(probe))
    check(hasProbeFailure(current.textContent ?? ''), 'Huawei 401 is shown without blocking save', current.textContent?.slice(-600))
    check(button(ADD_PROVIDER, current)?.disabled !== true, 'Add provider remains enabled after Huawei 401')
    await click(button(ADD_PROVIDER, current), 'Add provider after failed Huawei probe')
    const keyWrite = calls.filter((call) => call.kind === 'credentials.set').at(-1)
    check(keyWrite?.ref === 'HUAWEI_MAAS_API_KEY' && keyWrite?.value === 'sk-huawei-test', 'key is stored after the failed probe', JSON.stringify(keyWrite))
    const route = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]?.value
    check(route?.baseURL === INTL_ENDPOINT && route?.api === 'openai-completions', 'route saves the edited international endpoint', JSON.stringify(route))
    check(route?.models?.map((model) => model.id).join(',') === 'glm-5.4,glm-5.3', 'route saves the edited manual models after failed discovery', JSON.stringify(route?.models))
    check(dialog() === null && /华为云 MaaS added\.|已添加 华为云 MaaS。/.test(text()), 'Huawei provider is added after failed probing and the dialog closes')
  }
}

await act(async () => { root.unmount() })
for (const dispose of pending.reverse()) dispose()
console.log(`\n${failures.length === 0 ? 'HUAWEI UI OK' : `HUAWEI UI FAILED (${failures.length})`}`)
for (const failure of failures) console.log(` - ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
