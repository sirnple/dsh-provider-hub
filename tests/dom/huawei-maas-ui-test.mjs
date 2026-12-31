// Focused jsdom test for adding a provider when model probing is skipped or fails.
// Run with: node tests/dom/huawei-maas-ui-test.mjs [all|no-models|skip|failure|custom-failure|catalog-smoke|oauth-smoke|discover-list|edit-provider]
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from '../helpers/dsh-primitives-mock.mjs'

const SCENARIOS = ['skip', 'no-models', 'failure', 'custom-failure', 'catalog-smoke', 'oauth-smoke', 'discover-list', 'edit-provider']
const requestedScenario = process.argv[2] ?? 'all'
if (requestedScenario === 'all') {
  const results = []
  for (const name of SCENARIOS) {
    const started = Date.now()
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), name], { stdio: 'inherit', env: process.env })
    const elapsed = ((Date.now() - started) / 1000).toFixed(1)
    results.push({ name, status: result.status, signal: result.signal, elapsed })
  }
  console.log('\nHuawei MaaS UI scenario summary:')
  for (const row of results) {
    const outcome = row.status === 0 ? 'PASS' : `FAIL (exit ${row.status ?? row.signal})`
    console.log(`  ${outcome}  ${row.name}  (${row.elapsed}s)`)
  }
  const failed = results.filter((row) => row.status !== 0)
  console.log(`${results.length - failed.length}/${results.length} scenarios passed`)
  process.exit(failed.length > 0 ? 1 : 0)
}
if (!SCENARIOS.includes(requestedScenario)) {
  console.error(`unknown scenario: ${requestedScenario}`)
  console.error(`usage: node tests/dom/huawei-maas-ui-test.mjs [all|${SCENARIOS.join('|')}]`)
  process.exit(1)
}
const scenario = requestedScenario
const CLIENT = fileURLToPath(new URL('../../dist/client.js', import.meta.url))
const CATALOG = fileURLToPath(new URL('../../provider-catalog.json', import.meta.url))
const NS = 'provider-accounts'
const PI = 'llm-pi-ai'
const CHINA_ENDPOINT = 'https://api.modelarts-maas.com/openai/v1'
const INTL_ENDPOINT = 'https://api-ap-southeast-1.modelarts-maas.com/openai/v1'
const DISCOVERED_LIST_MODELS = [
  { id: 'glm-5.5-pro', name: 'GLM-5.5 Pro', contextWindow: 200000, maxTokens: 16384, inputModalities: ['text'] },
  { id: 'deepseek-v5', name: 'DeepSeek V5', contextWindow: 131072, maxTokens: 8192, inputModalities: ['text', 'image'] },
  { id: 'qwen-vision', name: 'Qwen Vision', contextWindow: 1000000, maxTokens: 32768, inputModalities: ['text', 'image'] },
]
const HUAWEI_INITIAL_MODELS = [
  { id: 'glm-5.4', name: 'GLM 5.4', contextWindow: 262144, maxTokens: 32768, input: ['text'] },
]

const failures = []
let passedChecks = 0
const check = (ok, label, detail) => {
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${detail}`)
  if (ok) passedChecks += 1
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

const state = {
  own: {
    providers: scenario === 'edit-provider'
      ? [
          { id: 'openai', name: 'OpenAI API', catalog: true, accounts: [{ id: 'openai-primary', label: 'Primary', ref: 'OPENAI_API_KEY' }] },
          { id: 'chatgpt', name: 'ChatGPT Subscription', catalog: true, accounts: [{ id: 'chatgpt-primary', label: 'ChatGPT', ref: 'CHATGPT_OAUTH' }] },
          {
            id: 'huawei-maas',
            name: '华为云 MaaS',
            catalog: false,
            api: 'openai-completions',
            baseURL: CHINA_ENDPOINT,
            models: HUAWEI_INITIAL_MODELS,
            accounts: [{ id: 'huawei-primary', label: 'Primary', ref: 'HUAWEI_MAAS_API_KEY' }],
          },
        ]
      : [],
    failover: { enabled: false, codes: ['QUOTA'], maxHops: 1 },
  },
  pi: {
    providers: scenario === 'edit-provider'
      ? {
          'huawei-maas': {
            apiKeyEnv: 'HUAWEI_MAAS_API_KEY',
            api: 'openai-completions',
            baseURL: CHINA_ENDPOINT,
            displayName: '华为云 MaaS',
            models: HUAWEI_INITIAL_MODELS,
          },
        }
      : {},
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
      if (scenario === 'discover-list' || scenario === 'edit-provider') return ok(DISCOVERED_LIST_MODELS.map((model) => ({ ...model, inputModalities: [...model.inputModalities] })))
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

// --- ModelListEditor helpers (new checklist DOM, replacing the removed textareas) ---
const modelEditor = (scope, dialogElement = dialog()) => dialogElement?.querySelector(`[data-model-list-editor="${scope}"]`) ?? null
const modelRowElements = (editor) => [...(editor?.querySelectorAll('[data-model-list] [data-model-id]') ?? [])]
const modelRowIds = (editor) => modelRowElements(editor).map((row) => row.getAttribute('data-model-id'))
const modelSelection = (editor) => Object.fromEntries(modelRowElements(editor).map((row) => [row.getAttribute('data-model-id'), row.getAttribute('data-selected')]))
const hasSaveCount = (root, count) => new RegExp(`Models to save: ${count}(?!\\d)|将保存 ${count} 个模型`).test(root?.textContent ?? '')
const hasAnySaveCount = (root) => /Models to save:\s*\d+|将保存 \d+ 个模型/.test(root?.textContent ?? '')
const checkListReplacesTextarea = (root, scope, label) => {
  check(root?.querySelector('textarea[data-declared-models], textarea[data-custom-models], textarea[data-edit-models]') === null, `${label}: legacy model textarea selectors are gone`)
  check(root?.querySelectorAll('textarea').length === 0, `${label}: ModelListEditor renders no textarea`)
  const editor = root?.querySelector(`[data-model-list-editor="${scope}"]`) ?? null
  check(editor !== null, `${label}: uses [data-model-list-editor="${scope}"]`)
  return editor
}
const addModels = async (scope, text, label) => {
  let editor = modelEditor(scope)
  check(editor !== null, `add models (${scope}): editor present`)
  if (editor === null) return null
  const input = editor.querySelector('[data-model-add-input]')
  check(input !== null && input.value === '', `add models (${scope}): [data-model-add-input] starts empty before typing`, input?.value)
  await fill(input, text)
  editor = modelEditor(scope)
  const addButton = editor?.querySelector('[data-model-add-btn]') ?? null
  check(addButton !== null && addButton.disabled === false, `add models (${scope}): [data-model-add-btn] enabled for entered text`)
  await click(addButton, label)
  return modelEditor(scope)
}
const toggleModelSelected = async (scope, id) => {
  const row = modelEditor(scope)?.querySelector(`[data-model-id="${id}"]`) ?? null
  const checkbox = row?.querySelector('input[type="checkbox"]') ?? null
  check(checkbox !== null, `toggle ${id}: row checkbox present`)
  if (checkbox === null) return
  await act(async () => { checkbox.click() })
  await flush(5)
}

if (scenario === 'edit-provider') {
  const modelRowFor = (id) => container.querySelector(`.ps-row[data-provider-id="${id}"]`)
  const rowIds = ['openai', 'chatgpt', 'huawei-maas']
  check(rowIds.every((id) => modelRowFor(id) !== null), 'edit-provider preset renders openai, chatgpt and huawei-maas model rows')
  for (const id of rowIds) {
    const editButton = modelRowFor(id)?.querySelector(`[data-edit-provider="${id}"]`) ?? null
    check(editButton !== null && /^(?:Edit|编辑)$/.test((editButton.textContent ?? '').trim()), `模型提供商 ${id} 行渲染 [data-edit-provider="${id}"] 按钮`, editButton?.outerHTML?.slice(0, 180))
  }
  check(/OpenAI API/.test(modelRowFor('openai')?.textContent ?? '') && /ChatGPT Subscription/.test(modelRowFor('chatgpt')?.textContent ?? '') && /华为云 MaaS/.test(modelRowFor('huawei-maas')?.textContent ?? ''), '三类模型提供商行展示各自初始名称', rowIds.map((id) => modelRowFor(id)?.textContent).join(' | '))

  // --- 1. Catalog provider: openai -> custom name/baseURL + discovered model override ---
  const openaiEditButton = modelRowFor('openai')?.querySelector('[data-edit-provider="openai"]') ?? undefined
  await click(openaiEditButton, 'Edit openai provider')
  let editDialog = dialog()
  check(editDialog !== null && editDialog.getAttribute('role') === 'dialog', 'openai 编辑按钮打开 role=dialog 的 EditProviderDialog', editDialog?.outerHTML?.slice(0, 200))
  let nameInput = editDialog?.querySelector('[data-edit-provider-name]') ?? null
  let baseUrlInput = editDialog?.querySelector('[data-edit-provider-baseurl]') ?? null
  check(nameInput !== null && nameInput.value === 'OpenAI API', 'openai 编辑窗存在 [data-edit-provider-name] 且初始值 OpenAI API', nameInput?.value)
  check(baseUrlInput !== null && baseUrlInput.value === '', 'openai 编辑窗存在 [data-edit-provider-baseurl] 且初始为空', baseUrlInput?.value)
  check(editDialog?.querySelector('[data-edit-provider-api]') === null, '目录提供商 openai 编辑窗不存在 [data-edit-provider-api] 协议选择框')
  check(editDialog?.querySelector('[data-model-catalog-badge="true"]') !== null && /Using built-in catalog|使用内置目录/.test(editDialog.textContent ?? ''), 'openai 编辑窗模型区显示「使用内置目录」', editDialog?.textContent?.slice(-300))
  let editEditor = checkListReplacesTextarea(editDialog, 'edit', 'EditProviderDialog (openai built-in catalog)')
  check(editEditor?.querySelector('[data-model-empty="true"]') !== null && editEditor?.querySelector('[data-model-list]') === null && editEditor?.querySelector('[data-model-add-input]')?.value === '', 'openai 目录模式模型列表初始为空', editEditor?.outerHTML?.slice(0, 260))
  check(editDialog?.querySelector('[data-model-reset-catalog="true"]') === null && editDialog?.querySelector('[data-edit-provider-discover="true"]') !== null, 'openai 未覆盖目录时不显示恢复按钮且提供探测按钮')

  await fill(nameInput, 'OpenAI 中转')
  await fill(baseUrlInput, 'https://proxy.example.test/v1')
  editDialog = dialog()
  check(editDialog?.querySelector('[data-edit-provider-name]')?.value === 'OpenAI 中转' && editDialog?.querySelector('[data-edit-provider-baseurl]')?.value === 'https://proxy.example.test/v1', 'openai 编辑窗接受名称与 baseURL 覆盖输入', JSON.stringify({ name: editDialog?.querySelector('[data-edit-provider-name]')?.value, baseURL: editDialog?.querySelector('[data-edit-provider-baseurl]')?.value }))
  await click(editDialog.querySelector('[data-edit-provider-discover="true"]'), 'Discover models in openai EditProviderDialog')
  editDialog = dialog()
  editEditor = modelEditor('edit', editDialog)
  const editProbe = calls.filter((call) => call.kind === 'discover').at(-1)
  check(editProbe?.ns === PI && JSON.stringify(editProbe?.request) === JSON.stringify({ provider: 'openai', baseURL: 'https://proxy.example.test/v1' }), 'openai 编辑窗探测发送 provider 与 baseURL 覆盖（目录提供商不带 api）', JSON.stringify(editProbe))
  check(JSON.stringify(modelRowIds(editEditor)) === JSON.stringify(DISCOVERED_LIST_MODELS.map((model) => model.id)), 'openai 编辑窗探测后展示 3 条 [data-model-id] 行', JSON.stringify(modelRowIds(editEditor)))
  check(JSON.stringify(modelSelection(editEditor)) === JSON.stringify({ 'glm-5.5-pro': 'true', 'deepseek-v5': 'true', 'qwen-vision': 'true' }), 'openai 探测到的模型默认全选', JSON.stringify(modelSelection(editEditor)))
  check(editDialog?.querySelector('[data-edit-provider-model-count="true"]')?.textContent === 'Models to save: 3' && editDialog?.querySelector('[data-model-reset-catalog="true"]') !== null, '探测后显示 Models to save: 3 与恢复内置目录按钮', editDialog?.querySelector('[data-edit-provider-model-count="true"]')?.textContent)
  check(editDialog?.querySelector('[data-model-catalog-badge="true"]') === null, '探测覆盖后不再显示「使用内置目录」徽标')

  await toggleModelSelected('edit', 'deepseek-v5')
  editDialog = dialog()
  editEditor = modelEditor('edit', editDialog)
  check(JSON.stringify(modelSelection(editEditor)) === JSON.stringify({ 'glm-5.5-pro': 'true', 'deepseek-v5': 'false', 'qwen-vision': 'true' }), 'openai 编辑窗取消勾选 deepseek-v5 后仅该行 data-selected=false', JSON.stringify(modelSelection(editEditor)))
  check(editDialog?.querySelector('[data-edit-provider-model-count="true"]')?.textContent === 'Models to save: 2', 'openai 编辑窗取消 1 项后计数徽标变为 Models to save: 2', editDialog?.querySelector('[data-edit-provider-model-count="true"]')?.textContent)

  const expectedOverrideModels = [
    { id: 'glm-5.5-pro', name: 'GLM-5.5 Pro', contextWindow: 200000, maxTokens: 16384, input: ['text'] },
    { id: 'qwen-vision', name: 'Qwen Vision', contextWindow: 1000000, maxTokens: 32768, input: ['text', 'image'] },
  ]
  const expectedOwnOverrideOps = [
    { op: 'set', path: ['providers', '0', 'name'], value: 'OpenAI 中转' },
    { op: 'set', path: ['providers', '0', 'baseURL'], value: 'https://proxy.example.test/v1' },
    { op: 'set', path: ['providers', '0', 'models'], value: expectedOverrideModels },
  ]
  const expectedLlmOverrideOps = [
    { op: 'set', path: ['providers', 'openai', 'displayName'], value: 'OpenAI 中转' },
    { op: 'set', path: ['providers', 'openai', 'baseURL'], value: 'https://proxy.example.test/v1' },
    { op: 'set', path: ['providers', 'openai', 'models'], value: expectedOverrideModels },
  ]
  await click(button(/^(?:Save models|保存模型)$/, editDialog), 'Save openai provider overrides')
  await flush(12)
  const llmWritesAfterOverride = calls.filter((call) => call.kind === 'mutate' && call.ns === PI)
  const ownWritesAfterOverride = calls.filter((call) => call.kind === 'mutate' && call.ns === NS)
  const lastLlmOverride = llmWritesAfterOverride.at(-1)
  const lastOwnOverride = ownWritesAfterOverride.at(-1)
  check(JSON.stringify(lastLlmOverride?.ops) === JSON.stringify(expectedLlmOverrideOps), 'LLM_NS 写入 displayName、baseURL 与仅勾选的两个模型（含元数据）', JSON.stringify(lastLlmOverride?.ops))
  check(JSON.stringify(lastOwnOverride?.ops) === JSON.stringify(expectedOwnOverrideOps), 'NS 写入 name、baseURL 与勾选后的 models', JSON.stringify(lastOwnOverride?.ops))
  check(JSON.stringify(state.pi.providers.openai) === JSON.stringify({ displayName: 'OpenAI 中转', baseURL: 'https://proxy.example.test/v1', models: expectedOverrideModels }), 'LLM_NS state 中 openai 路由更新为覆盖名称、端点与模型', JSON.stringify(state.pi.providers.openai))
  check(state.own.providers[0]?.id === 'openai' && state.own.providers[0]?.name === 'OpenAI 中转' && state.own.providers[0]?.baseURL === 'https://proxy.example.test/v1' && JSON.stringify(state.own.providers[0]?.models) === JSON.stringify(expectedOverrideModels), 'NS state 中 openai 条目保存新名称、baseURL 与模型', JSON.stringify(state.own.providers[0]))
  check(dialog() === null, 'openai 覆盖保存后编辑弹窗关闭')
  check(modelRowFor('openai')?.querySelector('.ps-name')?.textContent === 'OpenAI 中转', '设置页 openai 行显示新名称「OpenAI 中转」', modelRowFor('openai')?.textContent)

  // --- 2. Reopen openai, reset built-in catalog, clear baseURL, save unsets ---
  const openaiRowAfterOverride = modelRowFor('openai')?.querySelector('[data-edit-provider="openai"]') ?? undefined
  await click(openaiRowAfterOverride, 'Reopen openai editor to restore built-in catalog')
  editDialog = dialog()
  editEditor = checkListReplacesTextarea(editDialog, 'edit', 'EditProviderDialog (openai after override)')
  check(editDialog?.querySelector('[data-edit-provider-name]')?.value === 'OpenAI 中转' && editDialog?.querySelector('[data-edit-provider-baseurl]')?.value === 'https://proxy.example.test/v1', '再次打开 openai 编辑窗回显覆盖名称与 baseURL', JSON.stringify({ name: editDialog?.querySelector('[data-edit-provider-name]')?.value, baseURL: editDialog?.querySelector('[data-edit-provider-baseurl]')?.value }))
  check(JSON.stringify(modelRowIds(editEditor)) === JSON.stringify(['glm-5.5-pro', 'qwen-vision']) && editDialog?.querySelector('[data-edit-provider-model-count="true"]')?.textContent === 'Models to save: 2', '再次打开 openai 编辑窗展示已保存的两个勾选模型', JSON.stringify(modelRowIds(editEditor)))
  check(editDialog?.querySelector('[data-model-reset-catalog="true"]') !== null, '再次打开覆盖状态编辑窗提供 [data-model-reset-catalog] 恢复内置目录按钮')
  await click(editDialog.querySelector('[data-model-reset-catalog="true"]'), 'Restore built-in catalog')
  editDialog = dialog()
  editEditor = modelEditor('edit', editDialog)
  check(modelRowIds(editEditor).length === 0 && editEditor?.querySelector('[data-model-empty="true"]') !== null && editEditor?.querySelector('[data-model-list]') === null, '恢复内置目录后模型列表清空并显示 empty hint', editEditor?.outerHTML?.slice(0, 260))
  check(editDialog?.querySelector('[data-model-reset-catalog="true"]') === null && editDialog?.querySelector('[data-model-catalog-badge="true"]') !== null && /Using built-in catalog|使用内置目录/.test(editDialog?.textContent ?? ''), '恢复内置目录后重新显示「使用内置目录」并隐藏恢复按钮')
  check(editDialog?.querySelector('[data-edit-provider-baseurl]')?.value === 'https://proxy.example.test/v1', '恢复内置目录仅重置模型，baseURL 覆盖仍保留待清空', editDialog?.querySelector('[data-edit-provider-baseurl]')?.value)
  await fill(editDialog.querySelector('[data-edit-provider-baseurl]'), '')
  check(dialog()?.querySelector('[data-edit-provider-baseurl]')?.value === '', 'openai 编辑窗 baseURL 覆盖已清空')

  const llmWritesBeforeReset = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).length
  const ownWritesBeforeReset = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).length
  const expectedLlmResetOps = [
    { op: 'set', path: ['providers', 'openai', 'displayName'], value: 'OpenAI 中转' },
    { op: 'unset', path: ['providers', 'openai', 'baseURL'] },
    { op: 'unset', path: ['providers', 'openai', 'models'] },
  ]
  const expectedOwnResetOps = [
    { op: 'set', path: ['providers', '0', 'name'], value: 'OpenAI 中转' },
    { op: 'unset', path: ['providers', '0', 'baseURL'] },
    { op: 'unset', path: ['providers', '0', 'models'] },
  ]
  await click(button(/^(?:Save models|保存模型)$/, dialog()), 'Save restored built-in catalog')
  await flush(12)
  const llmWritesAfterReset = calls.filter((call) => call.kind === 'mutate' && call.ns === PI)
  const ownWritesAfterReset = calls.filter((call) => call.kind === 'mutate' && call.ns === NS)
  check(llmWritesAfterReset.length === llmWritesBeforeReset + 1 && ownWritesAfterReset.length === ownWritesBeforeReset + 1, '恢复内置目录保存各写入 LLM_NS 与 NS 一次', JSON.stringify({ llm: llmWritesAfterReset.length - llmWritesBeforeReset, own: ownWritesAfterReset.length - ownWritesBeforeReset }))
  check(JSON.stringify(llmWritesAfterReset.at(-1)?.ops) === JSON.stringify(expectedLlmResetOps), 'LLM_NS 对 openai baseURL 与 models 执行 unset 并保留 displayName', JSON.stringify(llmWritesAfterReset.at(-1)?.ops))
  check(JSON.stringify(ownWritesAfterReset.at(-1)?.ops) === JSON.stringify(expectedOwnResetOps), 'NS 对 openai baseURL 与 models 执行 unset 并保留 name', JSON.stringify(ownWritesAfterReset.at(-1)?.ops))
  check(state.pi.providers.openai?.displayName === 'OpenAI 中转' && state.pi.providers.openai?.baseURL === undefined && state.pi.providers.openai?.models === undefined, '恢复默认后 LLM_NS openai 不再含 baseURL/models 覆盖', JSON.stringify(state.pi.providers.openai))
  check(state.own.providers[0]?.name === 'OpenAI 中转' && state.own.providers[0]?.baseURL === undefined && state.own.providers[0]?.models === undefined && state.own.providers[0]?.id === 'openai', '恢复默认后 NS openai 不再含 baseURL/models 覆盖', JSON.stringify(state.own.providers[0]))
  check(dialog() === null && modelRowFor('openai')?.querySelector('.ps-name')?.textContent === 'OpenAI 中转', '恢复内置目录保存后弹窗关闭且设置页行仍显示覆盖名称', modelRowFor('openai')?.textContent)

  // --- 3. Native OAuth provider: chatgpt name-only update writes NS only ---
  const chatgptEditButton = modelRowFor('chatgpt')?.querySelector('[data-edit-provider="chatgpt"]') ?? undefined
  await click(chatgptEditButton, 'Edit chatgpt native OAuth provider')
  editDialog = dialog()
  nameInput = editDialog?.querySelector('[data-edit-provider-name]') ?? null
  check(editDialog !== null && editDialog.getAttribute('role') === 'dialog' && nameInput?.value === 'ChatGPT Subscription', 'chatgpt 编辑窗打开且回显当前名称', nameInput?.value)
  check(editDialog?.querySelector('[data-edit-provider-baseurl]') === null && editDialog?.querySelector('[data-edit-provider-api]') === null && editDialog?.querySelector('[data-model-list-editor]') === null, 'chatgpt 原生 OAuth 编辑窗只提供名称编辑，无 baseURL/API/模型列表')
  check(/Sign-in and routing stay unchanged|登录状态与路由保持不变/.test(editDialog?.textContent ?? ''), 'chatgpt 编辑窗说明登录状态与路由保持不变')
  await fill(nameInput, 'ChatGPT 团队')
  check(dialog()?.querySelector('[data-edit-provider-name]')?.value === 'ChatGPT 团队', 'chatgpt 编辑窗接受新名称 ChatGPT 团队')
  const llmWritesBeforeChatGpt = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).length
  const ownWritesBeforeChatGpt = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).length
  await click(button(/^(?:Save models|保存模型)$/, dialog()), 'Save chatgpt display name only')
  await flush(12)
  const llmWritesAfterChatGpt = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).length
  const ownWritesListAfterChatGpt = calls.filter((call) => call.kind === 'mutate' && call.ns === NS)
  check(llmWritesAfterChatGpt === llmWritesBeforeChatGpt, 'chatgpt 保存名称不写 LLM_NS', JSON.stringify({ before: llmWritesBeforeChatGpt, after: llmWritesAfterChatGpt }))
  check(ownWritesListAfterChatGpt.length === ownWritesBeforeChatGpt + 1, 'chatgpt 保存名称只写 NS 一次', JSON.stringify({ before: ownWritesBeforeChatGpt, after: ownWritesListAfterChatGpt.length }))
  check(JSON.stringify(ownWritesListAfterChatGpt.at(-1)?.ops) === JSON.stringify([{ op: 'set', path: ['providers', '1', 'name'], value: 'ChatGPT 团队' }]), 'chatgpt 的 NS 写入仅为 providers.1.name', JSON.stringify(ownWritesListAfterChatGpt.at(-1)?.ops))
  check(state.own.providers[1]?.id === 'chatgpt' && state.own.providers[1]?.name === 'ChatGPT 团队' && state.own.providers[1]?.baseURL === undefined && state.own.providers[1]?.models === undefined, 'NS state 中 chatgpt 仅名称变化，无 baseURL/models 字段', JSON.stringify(state.own.providers[1]))
  check(dialog() === null && modelRowFor('chatgpt')?.querySelector('.ps-name')?.textContent === 'ChatGPT 团队', 'chatgpt 保存后弹窗关闭且设置页行显示 ChatGPT 团队', modelRowFor('chatgpt')?.textContent)

  // --- 4. Declarative custom provider: huawei-maas remove button switches to DeleteProviderDialog ---
  const huaweiEditButton = modelRowFor('huawei-maas')?.querySelector('[data-edit-provider="huawei-maas"]') ?? undefined
  await click(huaweiEditButton, 'Edit huawei-maas declarative provider')
  editDialog = dialog()
  editEditor = checkListReplacesTextarea(editDialog, 'edit', 'EditProviderDialog (huawei-maas custom)')
  check(editDialog?.querySelector('[data-edit-provider-name]')?.value === '华为云 MaaS' && editDialog?.querySelector('[data-edit-provider-baseurl]')?.value === CHINA_ENDPOINT && editDialog?.querySelector('[data-edit-provider-api]')?.value === 'openai-completions', 'huawei-maas 编辑窗回显名称、baseURL 与 API 协议', JSON.stringify({ name: editDialog?.querySelector('[data-edit-provider-name]')?.value, baseURL: editDialog?.querySelector('[data-edit-provider-baseurl]')?.value, api: editDialog?.querySelector('[data-edit-provider-api]')?.value }))
  check(JSON.stringify(modelRowIds(editEditor)) === JSON.stringify(['glm-5.4']) && JSON.stringify(modelSelection(editEditor)) === JSON.stringify({ 'glm-5.4': 'true' }), 'huawei-maas 编辑窗列出已保存的 glm-5.4 模型行', JSON.stringify(modelRowIds(editEditor)))
  check(editDialog?.querySelector('[data-model-reset-catalog="true"]') === null && editDialog?.querySelector('[data-edit-provider-remove="true"]') !== null && /^(?:Remove provider|移除提供商)$/.test((editDialog.querySelector('[data-edit-provider-remove="true"]').textContent ?? '').trim()), '自定义提供商编辑窗提供底部危险按钮 [data-edit-provider-remove] 且无恢复目录按钮')
  const editDialogBeforeRemove = editDialog
  await click(editDialog.querySelector('[data-edit-provider-remove="true"]'), 'Open DeleteProviderDialog from edit dialog')
  const deleteDialog = dialog()
  check(deleteDialog !== null && deleteDialog !== editDialogBeforeRemove && /Delete 华为云 MaaS\?|删除 华为云 MaaS？/.test(deleteDialog.textContent ?? ''), '点击移除按钮切换到 DeleteProviderDialog 二次确认弹窗', deleteDialog?.textContent?.slice(0, 300))
  check(deleteDialog?.querySelector('[data-edit-provider-name]') === null && deleteDialog?.querySelector('[data-edit-provider-remove]') === null, '切换到确认弹窗后不再显示编辑窗字段')
  const confirmDeleteButton = deleteDialog === null ? undefined : button(/^(?:Delete provider|删除提供商)$/, deleteDialog)
  check(confirmDeleteButton !== undefined, 'DeleteProviderDialog 提供确认删除按钮', deleteDialog?.textContent?.slice(0, 220))
  const llmWritesBeforeRemove = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).length
  const ownWritesBeforeRemove = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).length
  await click(confirmDeleteButton, 'Confirm removing huawei-maas provider')
  await flush(12)
  const llmWritesAfterRemove = calls.filter((call) => call.kind === 'mutate' && call.ns === PI)
  const ownWritesAfterRemove = calls.filter((call) => call.kind === 'mutate' && call.ns === NS)
  check(llmWritesAfterRemove.length === llmWritesBeforeRemove + 1 && ownWritesAfterRemove.length === ownWritesBeforeRemove + 1, '确认移除写入 NS 与 LLM_NS 各一次', JSON.stringify({ llm: llmWritesAfterRemove.length - llmWritesBeforeRemove, own: ownWritesAfterRemove.length - ownWritesBeforeRemove }))
  check(JSON.stringify(ownWritesAfterRemove.at(-1)?.ops) === JSON.stringify([{ op: 'unset', path: ['providers', '2'] }]), '确认移除写入 NS unset providers.2', JSON.stringify(ownWritesAfterRemove.at(-1)?.ops))
  check(JSON.stringify(llmWritesAfterRemove.at(-1)?.ops) === JSON.stringify([{ op: 'unset', path: ['providers', 'huawei-maas'] }]), '确认移除写入 LLM_NS unset providers.huawei-maas', JSON.stringify(llmWritesAfterRemove.at(-1)?.ops))
  check(state.own.providers.map((provider) => provider.id).join(',') === 'openai,chatgpt' && state.pi.providers['huawei-maas'] === undefined, '移除后 NS 不再有 huawei-maas 条目且 LLM_NS 路由被删除', JSON.stringify({ own: state.own.providers.map((provider) => provider.id), routes: Object.keys(state.pi.providers) }))
  check(dialog() === null && modelRowFor('huawei-maas') === null && modelRowFor('openai') !== null && modelRowFor('chatgpt') !== null, '确认删除后弹窗关闭，设置页移除 huawei-maas 行并保留 openai/chatgpt', text().slice(0, 700))
  check(modelRowFor('openai')?.querySelector('.ps-name')?.textContent === 'OpenAI 中转' && modelRowFor('chatgpt')?.querySelector('.ps-name')?.textContent === 'ChatGPT 团队', '删除其他提供商后 openai 与 chatgpt 仍显示编辑后的名称')
} else {
await click(button(ADD_PROVIDER), 'Add provider')
const modal = dialog()
check(modal !== null && modal.hasAttribute('data-add-provider-panel') && container.querySelector('[role="dialog"]') === null, 'add-provider composer opens inline instead of as a modal', modal?.outerHTML?.slice(0, 220))
const selectedMode = modal?.querySelector('[role="tab"][aria-selected="true"]')
check(modal?.previousElementSibling?.classList.contains('ps-surface') && modal?.querySelectorAll('[role="tab"]').length === 3 && modal?.querySelector('[data-add-tab="custom-agent"]') !== null && selectedMode?.getAttribute('aria-selected') === 'true' && /^(?:Third-party providers|第三方提供商)$/.test(selectedMode?.textContent ?? ''), 'composer sits under provider list and exposes native segmented modes including the custom-agent tab', modal?.outerHTML?.slice(0, 500))

if (scenario === 'catalog-smoke') {
  const providerSelect = modal.querySelector('[data-provider-preset="true"]')
  check([...providerSelect.querySelectorAll('optgroup')].length === 2 && /^(?:Models|模型)$/.test(providerSelect.querySelector('optgroup')?.getAttribute('label') ?? ''), 'catalog groups model and agent providers behind a native select', providerSelect.outerHTML.slice(0, 300))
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
  await click(button(/^(?:Third-party providers|第三方提供商)$/, current), 'Back to catalog tab')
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
  let current = dialog()
  let editor = checkListReplacesTextarea(current, 'custom', 'custom model API')
  check(editor?.querySelector('[data-model-empty="true"]') !== null && editor?.querySelector('[data-model-list]') === null && !hasAnySaveCount(current), 'custom model list starts empty without a save-count chip', editor?.outerHTML?.slice(0, 200))
  const protocolSelect = current.querySelector('select')
  check([...protocolSelect?.options ?? []].map((option) => option.textContent).join('|') === 'OpenAI Chat Completions|OpenAI Responses|Anthropic Messages', 'API protocol options show readable native names, not translation keys', [...protocolSelect?.options ?? []].map((option) => option.textContent).join('|'))
  const textInputs = [...current.querySelectorAll('input[type="text"]')]
  await fill(textInputs[0], 'acme-gateway')
  await fill(textInputs[1], 'Acme Gateway')
  await fill(current.querySelector('input[type="url"]'), 'https://gateway.example.test/v1')
  await fill(current.querySelector('input[type="password"]'), 'sk-acme-manual')
  await addModels('custom', 'acme-chat-1, acme-chat-2, acme-chat-1', 'Add deduped custom models')
  current = dialog()
  editor = modelEditor('custom', current)
  check(JSON.stringify(modelRowIds(editor)) === JSON.stringify(['acme-chat-1', 'acme-chat-2']), 'manual custom model batch renders deduped [data-model-id] rows', JSON.stringify(modelRowIds(editor)))
  check(JSON.stringify(modelSelection(editor)) === JSON.stringify({ 'acme-chat-1': 'true', 'acme-chat-2': 'true' }), 'manually added custom models are checked by default', JSON.stringify(modelSelection(editor)))
  check(editor?.querySelector('[data-model-add-input]')?.value === '' && hasSaveCount(current, 2) && current.querySelectorAll('textarea').length === 0, 'adding custom models clears the draft, updates the count chip and keeps list markup textarea-free', current.textContent?.slice(-400))
  await click(button(DISCOVER, current), 'Discover models (custom, fails)')
  const after = dialog()
  check(calls.some((call) => call.kind === 'discover' && call.request?.baseURL === 'https://gateway.example.test/v1' && call.request?.apiKey === 'sk-acme-manual'), 'custom discovery probes the entered draft')
  check(hasProbeFailure(after?.textContent ?? ''), 'custom 401 is shown as a non-blocking probe failure', after?.textContent?.slice(-500))
  check(JSON.stringify(modelRowIds(modelEditor('custom', after))) === JSON.stringify(['acme-chat-1', 'acme-chat-2']) && hasSaveCount(after, 2), 'failed custom discovery keeps the manual model rows and selection', JSON.stringify(modelRowIds(modelEditor('custom', after))))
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
  const key = current.querySelector('input[type="password"]')
  check(endpoint?.value === CHINA_ENDPOINT, 'Huawei defaults to the China-site /openai/v1 endpoint', endpoint?.value)
  let editor = checkListReplacesTextarea(current, 'declared', 'Huawei declared provider')
  check(editor !== null && editor.querySelector('[data-model-empty="true"]') !== null && editor.querySelector('[data-model-list]') === null, 'Huawei model list starts empty ([data-model-empty="true"])', editor?.outerHTML?.slice(0, 240))
  check(editor?.querySelector('[data-model-add-input]')?.value === '' && editor?.querySelector('[data-model-add-btn]')?.disabled === true && !hasAnySaveCount(current), 'Huawei empty list has an empty add input, disabled add button and no save-count chip', editor?.outerHTML?.slice(0, 320))
  check(/You can skip probing|skip probing|探测是可选项/.test(current.textContent ?? ''), 'Huawei dialog states that probing is optional', current.textContent?.slice(-500))
  await fill(key, 'sk-huawei-test')

  if (scenario === 'no-models') {
    current = dialog()
    editor = modelEditor('declared', current)
    check(modelRowIds(editor).length === 0 && editor?.querySelector('[data-model-empty="true"]') !== null && current.querySelectorAll('textarea').length === 0 && !hasAnySaveCount(current), 'no-models scenario keeps the empty model list before saving', current.textContent?.slice(-500))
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
    let editDialog = dialog()
    let editEditor = checkListReplacesTextarea(editDialog, 'edit', 'EditModelsDialog (empty draft)')
    check(editEditor !== null && editEditor.querySelector('[data-model-empty="true"]') !== null && editEditor.querySelector('[data-model-list]') === null && !hasAnySaveCount(editDialog), 'EditModelsDialog opens with an empty [data-model-empty="true"] list', editEditor?.outerHTML?.slice(0, 240))
    await addModels('edit', 'glm-5.4, custom-model-2, glm-5.4', 'Add deduped models in EditModelsDialog')
    editDialog = dialog()
    editEditor = modelEditor('edit', editDialog)
    check(JSON.stringify(modelRowIds(editEditor)) === JSON.stringify(['glm-5.4', 'custom-model-2']), 'EditModelsDialog batch add renders deduped [data-model-id] rows', JSON.stringify(modelRowIds(editEditor)))
    check(JSON.stringify(modelSelection(editEditor)) === JSON.stringify({ 'glm-5.4': 'true', 'custom-model-2': 'true' }), 'EditModelsDialog added model rows default to checked', JSON.stringify(modelSelection(editEditor)))
    await click(button(/^(?:Save models|保存模型)$/, dialog()), 'Save models to activate route')
    const addedRoute = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]?.value
    check(addedRoute?.apiKeyEnv === 'HUAWEI_MAAS_API_KEY' && addedRoute?.api === 'openai-completions' && addedRoute?.baseURL === CHINA_ENDPOINT && addedRoute?.models?.map((model) => model.id).join(',') === 'glm-5.4,custom-model-2', 'editing models creates the llm-pi-ai route with deduped IDs', JSON.stringify(addedRoute))
    const addedEntryModels = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]
    check(addedEntryModels?.path?.join('.') === 'providers.0.models' && addedEntryModels?.value?.map((model) => model.id).join(',') === 'glm-5.4,custom-model-2', 'provider card entry persists the edited models', JSON.stringify(addedEntryModels))
    check(dialog() === null && Object.hasOwn(state.pi.providers, 'huawei-maas') && state.own.providers[0].models?.length === 2 && /Models for 华为云 MaaS saved|已保存 华为云 MaaS 的模型/.test(text()), 'model editor saves, closes, and activates the route')
    edit = container.querySelector('[data-edit-provider-models="true"]')
    check(edit !== null && /已启用/.test(container.querySelector('.ps-row[data-provider-id="huawei-maas"]')?.textContent ?? '') && !/待填模型/.test(container.querySelector('.ps-row[data-provider-id="huawei-maas"]')?.textContent ?? ''), 'active custom provider card keeps its Edit models action without draft warning', text().slice(0, 800))
    await click(edit, 'Edit active models')
    editDialog = dialog()
    editEditor = checkListReplacesTextarea(editDialog, 'edit', 'EditModelsDialog (saved models)')
    check(JSON.stringify(modelRowIds(editEditor)) === JSON.stringify(['glm-5.4', 'custom-model-2']), 'EditModelsDialog opens populated with the saved [data-model-id] rows', JSON.stringify(modelRowIds(editEditor)))
    check(JSON.stringify(modelSelection(editEditor)) === JSON.stringify({ 'glm-5.4': 'true', 'custom-model-2': 'true' }), 'saved models open checked in EditModelsDialog', JSON.stringify(modelSelection(editEditor)))
    check(editEditor?.querySelector('[data-model-clear="true"]') !== null && editEditor?.querySelector('[data-model-add-input]')?.value === '' && editDialog?.querySelectorAll('textarea').length === 0, 'EditModelsDialog offers list toolbar and add input without any textarea', editEditor?.outerHTML?.slice(0, 280))
    await click(editEditor.querySelector('[data-model-clear="true"]'), 'Clear models in EditModelsDialog')
    editEditor = modelEditor('edit', dialog())
    check(modelRowIds(editEditor).length === 0 && editEditor?.querySelector('[data-model-empty="true"]') !== null && editEditor?.querySelector('[data-model-list]') === null, 'clear button empties the EditModelsDialog list and shows the empty state', editEditor?.outerHTML?.slice(0, 240))
    await click(button(/^(?:Save models|保存模型)$/, dialog()), 'Clear models and remove live route')
    const removal = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]
    check(removal?.op === 'unset' && removal?.path?.join('.') === 'providers.huawei-maas', 'clearing models removes the live llm-pi-ai route', JSON.stringify(removal))
    const clearedModels = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]?.value
    check(Array.isArray(clearedModels) && clearedModels.length === 0 && state.own.providers.length === 1 && state.own.providers[0].accounts[0].ref === 'HUAWEI_MAAS_API_KEY', 'clearing models keeps the provider, account and key', JSON.stringify(state.own.providers))
    check(Object.hasOwn(state.pi.providers, 'huawei-maas') === false && /Saved 华为云 MaaS without models|已保存 华为云 MaaS，未配置模型/.test(text()) && container.querySelector('[data-edit-provider-models="true"]') !== null, 'cleared provider returns to draft state and can be edited again')
  } else if (scenario === 'skip') {
    check(calls.filter((call) => call.kind === 'discover').length === 0, 'no probe request was issued')
    await addModels('declared', 'glm-5.4, glm-5.3', 'Add manual Huawei models without probing')
    current = dialog()
    editor = modelEditor('declared', current)
    check(JSON.stringify(modelRowIds(editor)) === JSON.stringify(['glm-5.4', 'glm-5.3']), 'manually added Huawei models render as [data-model-id] rows', JSON.stringify(modelRowIds(editor)))
    check(JSON.stringify(modelSelection(editor)) === JSON.stringify({ 'glm-5.4': 'true', 'glm-5.3': 'true' }), 'manually added Huawei rows are checked by default', JSON.stringify(modelSelection(editor)))
    check(editor?.querySelector('[data-model-add-input]')?.value === '' && hasSaveCount(current, 2) && current.querySelectorAll('textarea').length === 0, 'manual Huawei model entry clears the draft, updates the save-count chip to 2 and keeps the list', current.textContent?.slice(-500))
    check(calls.filter((call) => call.kind === 'discover').length === 0, 'no probe request was issued after manual model entry')
    await click(button(ADD_PROVIDER, current), 'Add provider without probing')
    const keyWrite = calls.filter((call) => call.kind === 'credentials.set').at(-1)
    check(keyWrite?.ref === 'HUAWEI_MAAS_API_KEY' && keyWrite?.value === 'sk-huawei-test', 'key is stored without probing', JSON.stringify(keyWrite))
    const route = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]?.value
    check(route?.baseURL === CHINA_ENDPOINT && route?.api === 'openai-completions', 'route uses the current China-site OpenAI-compatible endpoint', JSON.stringify(route))
    check(route?.models?.map((model) => model.id).join(',') === 'glm-5.4,glm-5.3', 'route saves the manually entered Huawei model IDs', JSON.stringify(route?.models))
    check(route?.models?.every((model) => model.contextWindow > 0 && model.maxTokens > 0 && model.input?.join(',') === 'text'), 'saved Huawei models carry capacities and input modalities', JSON.stringify(route?.models))
    const entry = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]?.value
    check(entry?.id === 'huawei-maas' && entry?.catalog === false && entry?.baseURL === CHINA_ENDPOINT, 'page entry records the Huawei custom endpoint', JSON.stringify(entry))
    check(dialog() === null && /华为云 MaaS added\.|已添加 华为云 MaaS。/.test(text()), 'Huawei provider is added without probing and the dialog closes')
  } else if (scenario === 'discover-list') {
    await click(button(DISCOVER, current), 'Discover models (Huawei, returns list)')
    current = dialog()
    editor = modelEditor('declared', current)
    const probe = calls.filter((call) => call.kind === 'discover').at(-1)
    check(probe?.request?.baseURL === CHINA_ENDPOINT && probe?.request?.api === 'openai-completions' && probe?.request?.apiKey === 'sk-huawei-test', 'successful Huawei discovery probes the China-site endpoint with the typed key', JSON.stringify(probe))
    check(current.querySelector('textarea[data-declared-models], textarea[data-custom-models], textarea[data-edit-models]') === null && current.querySelectorAll('textarea').length === 0, 'discovered model list renders without any legacy textarea')
    check(JSON.stringify(modelRowIds(editor)) === JSON.stringify(DISCOVERED_LIST_MODELS.map((model) => model.id)), 'discovered models render as [data-model-id] rows in returned order', JSON.stringify(modelRowIds(editor)))
    check(JSON.stringify(modelSelection(editor)) === JSON.stringify({ 'glm-5.5-pro': 'true', 'deepseek-v5': 'true', 'qwen-vision': 'true' }), 'all discovered model rows are checked by default', JSON.stringify(modelSelection(editor)))
    check(hasSaveCount(current, 3) && !/Probe failed|探测失败/.test(current.textContent ?? ''), 'successful discovery shows a Models to save: 3 badge with no probe error', current.textContent?.slice(-600))
    check(editor?.querySelector('[data-model-deselect-all="true"]') !== null && editor?.querySelector('[data-model-select-all="true"]') === null, 'toolbar shows deselect-all while every discovered row is checked')
    const discoveredRows = modelRowElements(editor)
    check(discoveredRows[0]?.textContent.includes('GLM-5.5 Pro') && discoveredRows[0]?.textContent.includes('200K') && !discoveredRows[0]?.textContent.includes('vision'), 'first discovered row shows its name, 200K context tag and no vision tag', discoveredRows[0]?.textContent)
    check(discoveredRows[1]?.textContent.includes('DeepSeek V5') && discoveredRows[1]?.textContent.includes('128K') && discoveredRows[1]?.textContent.includes('vision'), 'second discovered row shows its name, 128K context and vision tags', discoveredRows[1]?.textContent)
    check(discoveredRows[2]?.textContent.includes('Qwen Vision') && discoveredRows[2]?.textContent.includes('1M') && discoveredRows[2]?.textContent.includes('vision'), 'third discovered row shows its name, 1M context and vision tags', discoveredRows[2]?.textContent)

    await toggleModelSelected('declared', 'deepseek-v5')
    current = dialog()
    editor = modelEditor('declared', current)
    check(JSON.stringify(modelSelection(editor)) === JSON.stringify({ 'glm-5.5-pro': 'true', 'deepseek-v5': 'false', 'qwen-vision': 'true' }), 'unchecking deepseek-v5 flips only its data-selected to false', JSON.stringify(modelSelection(editor)))
    check(editor?.querySelector('[data-model-id="deepseek-v5"] input[type="checkbox"]')?.checked === false && editor?.querySelector('[data-model-id="glm-5.5-pro"] input[type="checkbox"]')?.checked === true && editor?.querySelector('[data-model-id="qwen-vision"] input[type="checkbox"]')?.checked === true, 'checkbox checked state matches data-selected after toggling')
    check(hasSaveCount(current, 2) && !hasSaveCount(current, 3) && editor?.querySelector('[data-model-select-all="true"]') !== null && editor?.querySelector('[data-model-deselect-all="true"]') === null, 'unchecking one model lowers the badge from 3 to 2 and swaps to select-all')
    await click(button(ADD_PROVIDER, current), 'Add provider with only checked discovered models')
    const keyWrite = calls.filter((call) => call.kind === 'credentials.set').at(-1)
    check(keyWrite?.ref === 'HUAWEI_MAAS_API_KEY' && keyWrite?.value === 'sk-huawei-test', 'discovered provider stores the typed key', JSON.stringify(keyWrite))
    const expectedSelectedModels = [
      { id: 'glm-5.5-pro', name: 'GLM-5.5 Pro', contextWindow: 200000, maxTokens: 16384, input: ['text'] },
      { id: 'qwen-vision', name: 'Qwen Vision', contextWindow: 1000000, maxTokens: 32768, input: ['text', 'image'] },
    ]
    const route = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]?.value
    check(route?.baseURL === CHINA_ENDPOINT && route?.api === 'openai-completions' && route?.apiKeyEnv === 'HUAWEI_MAAS_API_KEY', 'discovered route targets the China-site endpoint with the stored key reference', JSON.stringify(route))
    check(JSON.stringify(route?.models) === JSON.stringify(expectedSelectedModels), 'route saves only checked models and preserves discovered contextWindow/maxTokens/input metadata', JSON.stringify(route?.models))
    check(Array.isArray(route?.models) && route.models.length === 2 && !route.models.some((model) => model.id === 'deepseek-v5'), 'unchecked discovered model is not persisted anywhere in the route', JSON.stringify(route?.models))
    const entry = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]?.value
    check(entry?.id === 'huawei-maas' && entry?.catalog === false && entry?.baseURL === CHINA_ENDPOINT && JSON.stringify(entry?.models?.map((model) => model.id)) === JSON.stringify(['glm-5.5-pro', 'qwen-vision']), 'provider entry records only the two checked discovered models', JSON.stringify(entry?.models))
    check(dialog() === null && /华为云 MaaS added\.|已添加 华为云 MaaS。/.test(text()) && Object.hasOwn(state.pi.providers, 'huawei-maas'), 'Huawei provider is added after successful discovery and the dialog closes')
    check(JSON.stringify(state.own.providers[0]?.models) === JSON.stringify(expectedSelectedModels) && !state.pi.providers['huawei-maas']?.models?.some((model) => model.id === 'deepseek-v5'), 'saved page state carries only checked discovered models with metadata', JSON.stringify(state.own.providers[0]?.models))

    const editButton = container.querySelector('[data-edit-provider-models="true"]')
    check(editButton !== null && /已启用/.test(container.querySelector('.ps-row[data-provider-id="huawei-maas"]')?.textContent ?? ''), 'saved discovered-model provider shows active card with Edit models')
    await click(editButton, 'Edit models on saved discovered provider')
    let editDialog = dialog()
    let editEditor = checkListReplacesTextarea(editDialog, 'edit', 'EditModelsDialog (saved discovered models)')
    check(JSON.stringify(modelRowIds(editEditor)) === JSON.stringify(['glm-5.5-pro', 'qwen-vision']), 'EditModelsDialog opens displaying the saved discovered model rows', JSON.stringify(modelRowIds(editEditor)))
    check(JSON.stringify(modelSelection(editEditor)) === JSON.stringify({ 'glm-5.5-pro': 'true', 'qwen-vision': 'true' }), 'EditModelsDialog opens with the saved discovered rows checked', JSON.stringify(modelSelection(editEditor)))
    check(editEditor?.querySelector('[data-model-add-input]')?.value === '' && editEditor?.querySelector('[data-model-clear="true"]') !== null && editDialog?.querySelectorAll('textarea').length === 0, 'EditModelsDialog uses list add input, clear control and no textarea', editEditor?.outerHTML?.slice(0, 320))
    await click(editEditor.querySelector('[data-model-clear="true"]'), 'Clear discovered model list in EditModelsDialog')
    editEditor = modelEditor('edit', dialog())
    check(modelRowIds(editEditor).length === 0 && editEditor?.querySelector('[data-model-empty="true"]') !== null && editEditor?.querySelector('[data-model-list]') === null, 'clear button empties the discovered model list in EditModelsDialog', editEditor?.outerHTML?.slice(0, 240))
    await click(button(/^(?:Save models|保存模型)$/, dialog()), 'Save cleared discovered models')
    const removal = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]
    check(removal?.op === 'unset' && removal?.path?.join('.') === 'providers.huawei-maas', 'saving the cleared list removes the live discovered-model route', JSON.stringify(removal))
    const clearedEntry = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]
    check(clearedEntry?.path?.join('.') === 'providers.0.models' && Array.isArray(clearedEntry?.value) && clearedEntry.value.length === 0 && state.own.providers[0]?.models?.length === 0, 'clearing discovered models keeps the provider entry and its account', JSON.stringify(clearedEntry))
    check(dialog() === null && Object.hasOwn(state.pi.providers, 'huawei-maas') === false && /Saved 华为云 MaaS without models|已保存 华为云 MaaS，未配置模型/.test(text()) && container.querySelector('[data-edit-provider-models="true"]') !== null, 'cleared discovered-model provider returns to draft state and remains editable')
  } else {
    await fill(endpoint, INTL_ENDPOINT)
    await addModels('declared', 'glm-5.4, glm-5.3, glm-5.3', 'Add deduped Huawei models')
    current = dialog()
    editor = modelEditor('declared', current)
    check(JSON.stringify(modelRowIds(editor)) === JSON.stringify(['glm-5.4', 'glm-5.3']), 'edited manual Huawei model list dedupes into [data-model-id] rows', JSON.stringify(modelRowIds(editor)))
    check(JSON.stringify(modelSelection(editor)) === JSON.stringify({ 'glm-5.4': 'true', 'glm-5.3': 'true' }), 'manually added Huawei model rows are checked by default', JSON.stringify(modelSelection(editor)))
    check(editor?.querySelector('[data-model-add-input]')?.value === '' && hasSaveCount(current, 2) && current.querySelectorAll('textarea').length === 0, 'manual Huawei entry clears the draft, updates the count chip to 2 and keeps the list', current.textContent?.slice(-500))
    await addModels('declared', 'temp-remove-me', 'Add temporary Huawei model for removal')
    current = dialog()
    editor = modelEditor('declared', current)
    check(JSON.stringify(modelRowIds(editor)) === JSON.stringify(['glm-5.4', 'glm-5.3', 'temp-remove-me']) && hasSaveCount(current, 3), 'temporary manually added model joins the list and raises the count badge to 3', JSON.stringify(modelRowIds(editor)))
    const removeButton = editor?.querySelector('[data-model-remove="temp-remove-me"]') ?? null
    check(removeButton !== null, 'temporary model row exposes [data-model-remove="temp-remove-me"]')
    await click(removeButton, 'Remove temporary Huawei model')
    current = dialog()
    editor = modelEditor('declared', current)
    check(JSON.stringify(modelRowIds(editor)) === JSON.stringify(['glm-5.4', 'glm-5.3']) && hasSaveCount(current, 2), 'remove button deletes only the temporary row and lowers the badge back to 2', JSON.stringify(modelRowIds(editor)))
    check(editor?.querySelector('[data-model-remove="temp-remove-me"]') === null && modelSelection(editor)['glm-5.4'] === 'true' && modelSelection(editor)['glm-5.3'] === 'true', 'remove button keeps the remaining manually added Huawei rows checked')
    await click(button(DISCOVER, current), 'Discover models (Huawei, fails)')
    current = dialog()
    editor = modelEditor('declared', current)
    const probe = calls.filter((call) => call.kind === 'discover').at(-1)
    check(probe?.request?.baseURL === INTL_ENDPOINT && probe?.request?.api === 'openai-completions' && probe?.request?.apiKey === 'sk-huawei-test', 'probe sends the edited international /openai/v1 endpoint and typed key', JSON.stringify(probe))
    check(hasProbeFailure(current.textContent ?? ''), 'Huawei 401 is shown without blocking save', current.textContent?.slice(-600))
    check(button(ADD_PROVIDER, current)?.disabled !== true, 'Add provider remains enabled after Huawei 401')
    check(JSON.stringify(modelRowIds(editor)) === JSON.stringify(['glm-5.4', 'glm-5.3']) && hasSaveCount(current, 2) && JSON.stringify(modelSelection(editor)) === JSON.stringify({ 'glm-5.4': 'true', 'glm-5.3': 'true' }), 'failed Huawei discovery preserves the manual model rows and selection', JSON.stringify(modelRowIds(editor)))
    await click(button(ADD_PROVIDER, current), 'Add provider after failed Huawei probe')
    const keyWrite = calls.filter((call) => call.kind === 'credentials.set').at(-1)
    check(keyWrite?.ref === 'HUAWEI_MAAS_API_KEY' && keyWrite?.value === 'sk-huawei-test', 'key is stored after the failed probe', JSON.stringify(keyWrite))
    const route = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)?.ops?.[0]?.value
    check(route?.baseURL === INTL_ENDPOINT && route?.api === 'openai-completions', 'route saves the edited international endpoint', JSON.stringify(route))
    check(route?.models?.map((model) => model.id).join(',') === 'glm-5.4,glm-5.3', 'route saves the edited manual models after failed discovery', JSON.stringify(route?.models))
    check(dialog() === null && /华为云 MaaS added\.|已添加 华为云 MaaS。/.test(text()), 'Huawei provider is added after failed probing and the dialog closes')
  }
}
}

await act(async () => { root.unmount() })
for (const dispose of pending.reverse()) dispose()
console.log(`\n${failures.length === 0 ? `HUAWEI UI OK (${passedChecks} checks)` : `HUAWEI UI FAILED (${failures.length} failed, ${passedChecks} passed)`}`)
for (const failure of failures) console.log(` - ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
