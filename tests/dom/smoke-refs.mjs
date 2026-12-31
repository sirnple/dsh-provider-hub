// Second DOM smoke pass: prove extra accounts never reuse a credential reference.
// Drives the redesigned settings page: provider row -> "管理账号" dialog ->
// "添加账号" account form.
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from '../helpers/dsh-primitives-mock.mjs'

const CLIENT = fileURLToPath(new URL('../../dist/client.js', import.meta.url))
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:55099/' })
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

const failures = []
const check = (ok, label, detail) => {
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${detail}`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : detail === undefined ? '' : ` -> ${detail}`}`)
}
const ok = (value) => ({ ok: true, value })
const view = (ns, value, revision) => ({ ns, autoGenerate: false, schema: { type: 'object' }, applies: 'live', revision, secrets: [], value })
const state = {
  own: { providers: [{ id: 'opencode-go', name: 'OpenCode Go', catalog: true, accounts: [{ id: 'opencode-go-a1', label: 'Primary account', ref: 'OPENCODE_GO_API_KEY' }] }], failover: { enabled: true, codes: ['QUOTA', 'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL'], maxHops: 2 } },
  pi: { providers: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY' } } },
  ownRevision: 3,
  piRevision: 5,
}
const calls = []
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
const remote = {
  settings: {
    describe: async () => ok({ writable: true, hasDocument: true, namespaces: [view('provider-accounts', structuredClone(state.own), state.ownRevision), view('llm-pi-ai', structuredClone(state.pi), state.piRevision)] }),
    mutate: async (ns, ops, revision) => {
      calls.push({ kind: 'mutate', ns, ops, revision })
      if (ns === 'provider-accounts') { applyOps(state.own, ops); state.ownRevision += 1; return ok(view(ns, structuredClone(state.own), state.ownRevision)) }
      applyOps(state.pi, ops); state.piRevision += 1
      return ok(view(ns, structuredClone(state.pi), state.piRevision))
    },
  },
  credentials: {
    describe: async (refs) => ok(Object.fromEntries(refs.map((ref) => [ref, { configured: true, writable: true }]))),
    set: async (ref, value) => { calls.push({ kind: 'credentials.set', ref, value }); return ok(undefined) },
    unset: async (ref) => { calls.push({ kind: 'credentials.unset', ref }); return ok(undefined) },
  },
  llm: { discoverModels: async () => ok([]), listConfigurableProviders: async () => ok([]) },
  $on: () => () => {},
}
let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?t=${Date.now()}`)
const dicts = {}
let registered
const ctx = {
  effect(fn) { fn(); return () => {} },
  on() { return () => {} },
  inject(deps, callback) { callback(this); return () => {} },
  get() {},
  logger: { info() {}, warn() {}, error() {} },
  slots: { inject(slot, callback) { callback(); return () => {} }, register(declaration, component) { registered = { declaration, component }; return () => {} } },
  locale: {
    register(ns, d) { dicts[ns] = d },
    bind(ns) { return (key, vars) => { let text = dicts[ns]?.en?.[key] ?? key; if (vars) for (const [name, value] of Object.entries(vars)) text = String(text).replaceAll(`{${name}}`, String(value)); return text } },
  },
  remote,
}
definition.factory((name) => { if (name === 'react') return React; if (name === '@deepseek-ai/dsh-client-ui-primitives') return mockDshPrimitives(React); throw new Error(name) }).apply(ctx)
const props = registered.declaration.inject()
const container = window.document.getElementById('root')
const root = ReactDOMClient.createRoot(container)
const flush = async (rounds = 10) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
await act(async () => { root.render(React.createElement(registered.component, props)) })
await flush(14)

const doc = window.document
const providerRow = () => container.querySelector('.ps-row[data-provider-id="opencode-go"]')
const dialog = () => doc.querySelector('[role="dialog"]')
const buttonIn = (scope, label) => [...(scope?.querySelectorAll('button') ?? [])].find((element) => (element.textContent ?? '').trim() === label)
const click = async (element, label) => {
  check(element !== undefined, `found control ${label}`)
  if (element === undefined) return
  await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await flush(10)
}
const typeInto = async (element, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new window.Event('input', { bubbles: true }))
  await flush(3)
}
async function addAccount(label, key) {
  const row = providerRow()
  await click(buttonIn(row, '管理账号'), `Manage accounts (${label})`)
  const accountsDialog = dialog()
  check(accountsDialog !== null, `accounts dialog opened (${label})`)
  await click(buttonIn(accountsDialog, '添加账号'), `Add account button (${label})`)
  const accountDialog = dialog()
  check(accountDialog !== null, `account form opened (${label})`)
  const inputs = [...(accountDialog?.querySelectorAll('input') ?? [])]
  await typeInto(inputs.find((element) => element.type === 'text'), label)
  await typeInto(inputs.find((element) => element.type === 'password'), key)
  await click(buttonIn(accountDialog, 'Save account'), `Save account (${label})`)
  check(dialog() === null, `account form closed after save (${label})`)
}

calls.length = 0
await addAccount('Backup account', 'sk-test-aaaaaaaaaaaa')
const firstWrites = calls.filter((call) => call.kind === 'credentials.set')
check(firstWrites.length === 1 && firstWrites[0].ref === 'OPENCODE_GO_2_API_KEY' && firstWrites[0].value === 'sk-test-aaaaaaaaaaaa', 'first added account writes the submitted key under the next free reference', JSON.stringify(firstWrites))

calls.length = 0
await addAccount('Third account', 'sk-test-bbbbbbbbbbbb')
const secondWrites = calls.filter((call) => call.kind === 'credentials.set')
check(secondWrites.length === 1, 'second added account stored exactly one key', JSON.stringify(secondWrites))
check(secondWrites[0]?.ref === 'OPENCODE_GO_3_API_KEY' && secondWrites[0]?.value === 'sk-test-bbbbbbbbbbbb', 'second added account writes its submitted key under the next free reference', JSON.stringify(secondWrites))
check(new Set(state.own.providers[0].accounts.map((account) => account.ref)).size === state.own.providers[0].accounts.length, 'provider accounts all have distinct references', JSON.stringify(state.own.providers[0].accounts.map((account) => account.ref)))
check(state.own.providers[0].accounts[2]?.label === 'Third account', 'label saved', JSON.stringify(state.own.providers[0].accounts.map((account) => account.label)))
check(providerRow()?.textContent?.includes('3 个账号') === true, 'provider row reports the new account count', providerRow()?.textContent)

await act(async () => { root.unmount() })

console.log(`\n${failures.length === 0 ? 'REF SMOKE OK' : `REF SMOKE FAILED (${failures.length})`}`)
for (const failure of failures) console.log(` - ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
