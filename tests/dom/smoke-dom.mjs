// DOM smoke test for the redesigned provider-accounts settings page: mounts
// dist/client.js in jsdom, lets its effects load fixture data, then drives
// the real rows and dialogs to prove the account write and OAuth flows.
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from '../helpers/dsh-primitives-mock.mjs'

const CLIENT = fileURLToPath(new URL('../../dist/client.js', import.meta.url))
const NS = 'provider-accounts'
const PI = 'llm-pi-ai'

const failures = []
const check = (ok, label, detail) => {
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${detail}`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : detail === undefined ? '' : ` -> ${detail}`}`)
}

// ------------------------------------------------------------------- jsdom
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:55099/' })
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLSelectElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) {
  if (window[key] === undefined) continue
  try { globalThis[key] = window[key] } catch { /* read-only globals */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
// The page talks to Host routes for agent cards and native OAuth; answer them
// from a deterministic stub that records every call.
const fetchCalls = []
let chatgptPollAnswer = { ok: true, status: 'ok', tokens: { email: 'subscription@example.test', userId: 'user-subscription' } }
const agentStatus = {
  ok: true,
  agents: [{ id: 'grok-build', name: 'Grok Build', kind: 'cli-agent', registered: true, cliPresent: true, authFilePresent: true, added: true, permissionMode: 'acceptEdits' }],
  accounts: [
    { id: 'grok-1', label: 'Grok Build account', authFilePresent: true, active: true, inUse: false },
    { id: 'grok-2', label: 'Grok second account', authFilePresent: true, active: false, inUse: false },
  ],
  loadBalance: false,
}
globalThis.fetch = async (url, init) => {
  const target = String(url)
  fetchCalls.push({ url: target, method: init?.method ?? 'GET', body: init?.body })
  const answer = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => JSON.stringify(value) })
  if (target.endsWith('/api/provider-agents-status')) return answer(agentStatus)
  if (target.endsWith('/api/provider-agents-catalog')) return answer({ ok: true, providers: [] })
  if (target.endsWith('/api/provider-external-agents')) return answer({
    ok: true,
    providers: [{
      id: 'grok-build',
      name: 'Grok Build',
      catalogId: 'grok-build',
      runtime: 'grok',
      enabled: true,
      cliPresent: true,
      loadBalance: false,
      command: '',
      resolvedCommand: 'grok',
      launchSource: 'binary',
      supportsIsolatedAccounts: true,
      accounts: [
        { id: 'grok-1', label: 'Grok Build account', rawLabel: 'Grok Build account', source: 'isolated', authPresent: true, active: true, inUse: false },
        { id: 'grok-2', label: 'Grok second account', rawLabel: 'Grok second account', source: 'isolated', authPresent: true, active: false, inUse: false },
      ],
    }],
  })
  if (target.endsWith('/api/provider-agent-clients')) return answer({ ok: true, providers: [] })
  if (target.endsWith('/api/provider-google-accounts')) return answer({ ok: true, accounts: [], auth: null, loadBalance: false })
  if (target.endsWith('/provider-accounts-chatgpt/status')) return answer({ ok: true, signedIn: false })
  if (target.endsWith('/provider-accounts-chatgpt/start')) {
    return answer({ ok: true, device: { deviceCode: 'opaque-chatgpt-device-2', userCode: 'WXYZ-1234', verificationUri: 'https://auth.openai.com/codex/device', intervalMs: 2000, expiresInMs: 900000 } })
  }
  if (target.endsWith('/provider-accounts-chatgpt/poll')) return answer(chatgptPollAnswer)
  if (target.endsWith('/provider-accounts-gemini/status')) return answer({ ok: true, signedIn: false })
  if (target.endsWith('/provider-accounts-grok/status')) return answer({ ok: true, signedIn: false })
  return answer({ ok: true })
}
globalThis.window = window

const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { act } = require('react-dom/test-utils')

// ---------------------------------------------------------------- fixtures
function view(ns, value, revision) {
  return { ns, autoGenerate: false, schema: { type: 'object' }, applies: 'live', revision, secrets: [], value }
}
const state = {
  own: {
    providers: [
      {
        id: 'opencode-go',
        name: 'OpenCode Go',
        catalog: true,
        accounts: [
          { id: 'main', label: 'Main account', ref: 'OPENCODE_GO_MAIN_API_KEY' },
          { id: 'work', label: 'Work account', ref: 'OPENCODE_GO_WORK_API_KEY' },
        ],
      },
      {
        id: 'chatgpt',
        name: 'ChatGPT',
        catalog: false,
        accounts: [{ id: 'chatgpt-a1', label: 'ChatGPT account', ref: 'CHATGPT_OAUTH' }],
      },
    ],
    failover: { enabled: true, codes: ['QUOTA', 'AUTH'], maxHops: 2 },
  },
  pi: { providers: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_MAIN_API_KEY', models: [{ id: 'm1' }] } } },
  ownRevision: 4,
  piRevision: 9,
}
const calls = []
const ok = (value) => ({ ok: true, value })

// apply settings.mutate path ops to the fixture so the store stays consistent
function applyOps(target, ops) {
  for (const op of ops) {
    let node = target
    for (const part of op.path.slice(0, -1)) {
      node[part] ??= /^\d+$/.test(op.path[op.path.indexOf(part) + 1]) ? [] : {}
      node = node[part]
    }
    const last = op.path[op.path.length - 1]
    if (op.op === 'set') node[last] = structuredClone(op.value)
    else {
      if (Array.isArray(node)) node.splice(Number(last), 1)
      else delete node[last]
    }
  }
}

const remote = {
  settings: {
    describe: async () => ok({ writable: true, hasDocument: true, namespaces: [view(NS, structuredClone(state.own), state.ownRevision), view(PI, structuredClone(state.pi), state.piRevision)] }),
    mutate: async (ns, ops, revision) => {
      calls.push({ kind: 'mutate', ns, ops, revision })
      if (ns === NS) { applyOps(state.own, ops); state.ownRevision += 1; return ok(view(NS, structuredClone(state.own), state.ownRevision)) }
      applyOps(state.pi, ops); state.piRevision += 1
      return ok(view(PI, structuredClone(state.pi), state.piRevision))
    },
  },
  credentials: {
    describe: async (refs) => { calls.push({ kind: 'credentials.describe', refs }); return ok(Object.fromEntries(refs.map((ref) => [ref, { configured: true, writable: true }]))) },
    set: async (ref, value) => { calls.push({ kind: 'credentials.set', ref, value }); return ok(undefined) },
    unset: async (ref) => { calls.push({ kind: 'credentials.unset', ref }); return ok(undefined) },
  },
  llm: {
    discoverModels: async (ns, request) => { calls.push({ kind: 'discover', ns, request }); return ok([{ id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' }]) },
    listConfigurableProviders: async () => ok([{ provider: 'opencode-go', displayName: 'OpenCode Go', settingsNs: PI, settingsPath: ['providers', 'opencode-go'] }]),
  },
  $on: () => () => {},
}

// ------------------------------------------------------- module loader stub
let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?t=${Date.now()}`)
check(definition !== undefined, 'client module registered')

const pending = []
const localeDicts = {}
let registered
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
check(registered?.declaration?.id === 'provider-accounts', 'settings.section registered')

// ------------------------------------------------------------------- mount
const props = registered.declaration.inject()
const container = window.document.getElementById('root')
const doc = window.document
const root = ReactDOMClient.createRoot(container)
const flush = async (rounds = 8) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

await act(async () => { root.render(React.createElement(registered.component, props)) })
await flush(14)

const text = () => container.textContent ?? ''
const dialog = () => doc.querySelector('[role="dialog"]')
const providerRow = (id) => container.querySelector(`.ps-row[data-provider-id="${id}"]`)
const buttonIn = (scope, label) => [...(scope?.querySelectorAll('button') ?? [])].find((element) => (element.textContent ?? '').trim() === label)
const click = async (element, label) => {
  check(element !== undefined, `found control ${label}`)
  if (element === undefined) return
  await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await flush(10)
}
const input = (element, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const tagText = (row) => [...(row?.querySelectorAll('.ps-tag') ?? [])].map((node) => (node.textContent ?? '').trim()).join(',')

// ------------------------------------------------------------------- rows
check(text().includes('提供商'), 'redesigned settings header renders')
check(providerRow('opencode-go')?.querySelector('.ps-name')?.textContent === 'OpenCode Go' && providerRow('opencode-go')?.textContent?.includes('2 个账号') && providerRow('opencode-go')?.textContent?.includes('已启用'), 'model provider row shows its name, account count and enabled tag', providerRow('opencode-go')?.textContent)
check(providerRow('chatgpt')?.querySelector('.ps-name')?.textContent === 'ChatGPT' && providerRow('chatgpt')?.textContent?.includes('1 个账号'), 'native provider row shows its name and account count', providerRow('chatgpt')?.textContent)
{
  const modelRows = [...container.querySelectorAll('.ps-row[data-provider-id]')].filter((row) => tagText(row).split(',').includes('模型'))
  check(modelRows.map((row) => row.getAttribute('data-provider-id')).join(',') === 'chatgpt,opencode-go', 'model provider rows are sorted alphabetically by display name', modelRows.map((row) => row.getAttribute('data-provider-id')).join(','))
}
check(container.querySelectorAll('.ps-surface [title]').length === 0, 'provider rows carry no native browser titles')
check(container.querySelector('[role="switch"]') !== null, 'failover switch renders inside the advanced section')
{
  const agentRow = providerRow('grok-build')
  check(agentRow !== null && (agentRow.textContent ?? '').includes('Grok Build') && (agentRow.textContent ?? '').includes('智能体') && (agentRow.textContent ?? '').includes('2 个账号'), 'agent section shows the Grok Build row with its account count', agentRow?.textContent)
  check(buttonIn(agentRow, '管理账号')?.disabled === false, 'the Grok Build agent row offers an enabled manage-accounts control', String(buttonIn(agentRow, '管理账号')?.disabled))
  check(agentRow?.textContent?.includes('已启用') === true, 'the Grok Build agent row reports its enabled state', agentRow?.textContent)
}

// ------------------------------------------------------------------- activate second account
calls.length = 0
await click(buttonIn(providerRow('opencode-go'), '管理账号'), 'Manage accounts (opencode-go)')
let accountsDialog = dialog()
check(accountsDialog !== null && accountsDialog.textContent.includes('OpenCode Go 账号'), 'manage dialog opens for OpenCode Go', accountsDialog?.textContent?.slice(0, 160))
let rows = [...accountsDialog.querySelectorAll('.ps-accountRow')]
check(rows.length === 2 && rows[0].textContent.includes('Main account') && rows[1].textContent.includes('Work account'), 'manage dialog lists both account labels', rows.map((row) => row.textContent.slice(0, 60)).join(' | '))
check(tagText(rows[0]).split(',').includes('当前') && buttonIn(rows[0], '设为当前') === undefined, 'the active account shows Current and no switch control')
check(tagText(rows[1]).split(',').includes('当前') === false && buttonIn(rows[1], '设为当前') !== undefined, 'the inactive account offers a switch control')
await click(buttonIn(rows[1], '设为当前'), 'Use (Work account)')
const activation = calls.find((call) => call.kind === 'mutate' && call.ns === PI)
check(activation !== undefined, 'activation wrote llm-pi-ai')
check(JSON.stringify(activation?.ops) === JSON.stringify([{ op: 'set', path: ['providers', 'opencode-go', 'apiKeyEnv'], value: 'OPENCODE_GO_WORK_API_KEY' }]), 'activation targets the route apiKeyEnv', JSON.stringify(activation?.ops))
check(state.pi.providers['opencode-go'].apiKeyEnv === 'OPENCODE_GO_WORK_API_KEY', 'fixture route now points at Work')
rows = [...dialog().querySelectorAll('.ps-accountRow')]
check(tagText(rows[0]).split(',').includes('当前') === false && tagText(rows[1]).split(',').includes('当前') === true, 'the Current tag follows the activated account', rows.map((row) => tagText(row)).join(' | '))
await click(dialog()?.querySelector('.pa-close'), 'close manage dialog')
check(dialog() === null, 'manage dialog closes from its close button')

// ------------------------------------------------------------------- add account through the dialog
calls.length = 0
await click(buttonIn(providerRow('opencode-go'), '管理账号'), 'Manage accounts (opencode-go, add)')
accountsDialog = dialog()
await click(buttonIn(accountsDialog, '添加账号'), 'Add account')
const addDialog = dialog()
check(addDialog !== null && (addDialog.textContent ?? '').includes('Add an account'), 'account dialog opened', addDialog?.textContent?.slice(0, 120))
const addInputs = [...(addDialog?.querySelectorAll('input') ?? [])]
const labelInput = addInputs.find((element) => element.type === 'text')
const keyInput = addInputs.find((element) => element.type === 'password')
check(labelInput !== undefined && keyInput !== undefined, 'account dialog has label and key fields')
await act(async () => { input(labelInput, 'Backup account') })
await act(async () => { input(keyInput, 'sk-test-1234567890') })
await flush(4)
await click(buttonIn(addDialog, 'Save account'), 'Save account')
const storedKey = calls.find((call) => call.kind === 'credentials.set')
check(storedKey !== undefined, 'account dialog stored a credential', JSON.stringify(calls.map((call) => call.kind)))
check(storedKey?.ref === 'OPENCODE_GO_API_KEY' && storedKey?.value === 'sk-test-1234567890', 'the free base credential reference is used for the new account', storedKey?.ref)
const accountWrite = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(accountWrite?.ops?.[0]?.path?.join('.') === 'providers.0.accounts', 'account dialog rewrites the provider account list', JSON.stringify(accountWrite?.ops?.[0]?.path))
const writtenAccounts = accountWrite?.ops?.[0]?.value
check(Array.isArray(writtenAccounts) && writtenAccounts.length === 3 && writtenAccounts[2].label === 'Backup account' && writtenAccounts[2].ref === 'OPENCODE_GO_API_KEY', 'account label and reference are written', JSON.stringify(writtenAccounts))
check(!calls.some((call) => call.kind === 'mutate' && call.ns === PI), 'adding a non-active account does not repoint the route')
check(state.own.providers[0].accounts.length === 3 && dialog() === null, 'fixture gained a third account and the dialog closed')

// ------------------------------------------------------------------- edit an account
calls.length = 0
await click(buttonIn(providerRow('opencode-go'), '管理账号'), 'Manage accounts (opencode-go, edit)')
accountsDialog = dialog()
rows = [...accountsDialog.querySelectorAll('.ps-accountRow')]
const workRow = rows.find((row) => row.textContent.includes('Work account'))
await click(buttonIn(workRow, '编辑'), 'Edit (Work account)')
const editDialog = dialog()
check(editDialog !== null && (editDialog.textContent ?? '').includes('Edit the account'), 'edit account dialog opened')
const editInputs = [...(editDialog?.querySelectorAll('input') ?? [])]
const editLabel = editInputs.find((element) => element.type === 'text')
const editKey = editInputs.find((element) => element.type === 'password')
check(editLabel?.value === 'Work account' && editKey?.value === '', 'edit form echoes the label and starts with an empty key')
await act(async () => { input(editLabel, 'Work account 2') })
await act(async () => { input(editKey, 'sk-work-rotated') })
await flush(2)
await click(buttonIn(editDialog, 'Save account'), 'Save edited account')
check(calls.some((call) => call.kind === 'credentials.set' && call.ref === 'OPENCODE_GO_WORK_API_KEY' && call.value === 'sk-work-rotated'), 'editing stores a replacement key', JSON.stringify(calls.filter((call) => call.kind === 'credentials.set')))
const labelWrite = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(JSON.stringify(labelWrite?.ops) === JSON.stringify([{ op: 'set', path: ['providers', '0', 'accounts', '1', 'label'], value: 'Work account 2' }]), 'editing writes only the label path', JSON.stringify(labelWrite?.ops))
check(state.own.providers[0].accounts[1].label === 'Work account 2', 'fixture label updated')

// ------------------------------------------------------------------- delete an account with its key
calls.length = 0
await click(buttonIn(providerRow('opencode-go'), '管理账号'), 'Manage accounts (opencode-go, delete)')
accountsDialog = dialog()
rows = [...accountsDialog.querySelectorAll('.ps-accountRow')]
const backupRow = rows.find((row) => row.textContent.includes('Backup account'))
await click(buttonIn(backupRow, '移除'), 'Remove (Backup account)')
const deleteAccountDialog = dialog()
check(deleteAccountDialog !== null && (deleteAccountDialog.textContent ?? '').includes('Delete this account?'), 'account removal opens its confirmation dialog', deleteAccountDialog?.textContent?.slice(0, 160))
const deleteAccountCheckbox = deleteAccountDialog?.querySelector('input[type="checkbox"]')
check(deleteAccountCheckbox !== null && deleteAccountCheckbox !== undefined, 'account removal offers key deletion')
if (deleteAccountCheckbox !== null && deleteAccountCheckbox !== undefined) {
  await act(async () => { deleteAccountCheckbox.click() })
  await flush(2)
}
await click(buttonIn(deleteAccountDialog, 'Delete account'), 'confirm delete account')
const removeWrite = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(JSON.stringify(removeWrite?.ops) === JSON.stringify([{ op: 'unset', path: ['providers', '0', 'accounts', '2'] }]), 'removing an account unsets its index', JSON.stringify(removeWrite?.ops))
check(!calls.some((call) => call.kind === 'mutate' && call.ns === PI), 'removing a non-active account leaves the route alone')
check(calls.some((call) => call.kind === 'credentials.unset' && call.ref === 'OPENCODE_GO_API_KEY'), 'key deletion unsets the removed account credential', JSON.stringify(calls.filter((call) => call.kind === 'credentials.unset')))
check(state.own.providers[0].accounts.length === 2 && state.own.providers[0].accounts.map((account) => account.ref).join(',') === 'OPENCODE_GO_MAIN_API_KEY,OPENCODE_GO_WORK_API_KEY', 'remaining accounts keep their own references', JSON.stringify(state.own.providers[0].accounts))
check(dialog() === null, 'account removal dialog closes')

// ------------------------------------------------------------------- native ChatGPT OAuth
calls.length = 0
await click(buttonIn(providerRow('chatgpt'), '管理账号'), 'Manage accounts (chatgpt)')
accountsDialog = dialog()
rows = [...accountsDialog.querySelectorAll('.ps-accountRow')]
check(rows.length === 1 && rows[0].textContent.includes('ChatGPT account') && tagText(rows[0]).split(',').includes('当前'), 'native ChatGPT account row shows its label and Current tag', rows.map((row) => row.textContent.slice(0, 60)).join(' | '))
check(buttonIn(rows[0], '重新登录') !== undefined && buttonIn(rows[0], '设为当前') === undefined, 'the signed-in native account offers re-login and no switch control')
await click(buttonIn(accountsDialog, '添加账号'), 'Add ChatGPT OAuth account')
const oauthDialog = dialog()
check(oauthDialog !== null && (oauthDialog.textContent ?? '').includes('official OAuth device sign-in'), 'native Add account opens the OAuth device dialog', oauthDialog?.textContent?.slice(0, 200))
check(oauthDialog?.querySelector('input[type="password"]') === null && oauthDialog?.querySelector('input[type="text"]') !== null, 'the OAuth dialog has a label field and no API-key field')
await flush(4)
check(fetchCalls.some((call) => call.url.endsWith('/provider-accounts-chatgpt/start') && call.method === 'POST'), 'ChatGPT sign-in starts the Host device route')
check((dialog()?.textContent ?? '').includes('WXYZ-1234'), 'the ChatGPT user code is shown in the OAuth dialog', dialog()?.textContent?.slice(0, 300))
const verificationLink = dialog()?.querySelector('a[href="https://auth.openai.com/codex/device"]')
check(verificationLink !== null && verificationLink !== undefined, 'the ChatGPT verification link points to OpenAI')
await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2150)) })
await flush(10)
const chatgptProvider = () => state.own.providers.find((provider) => provider.id === 'chatgpt')
check(chatgptProvider().accounts.length === 2 && chatgptProvider().accounts[1].ref === 'CHATGPT_OAUTH_2' && chatgptProvider().accounts[1].label === 'subscription@example.test', 'OAuth authorization adds a second ChatGPT account with its own reference and verified-email label', JSON.stringify(chatgptProvider().accounts))
const oauthWrite = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(oauthWrite?.ops?.[0]?.path?.join('.') === 'providers.1.accounts' && oauthWrite?.ops?.[0]?.value?.length === 2, 'OAuth account creation rewrites the native account list', JSON.stringify(oauthWrite?.ops?.[0]?.path))
check(!calls.some((call) => call.kind === 'credentials.set'), 'OAuth account creation never writes the API-key credential path')
check(dialog() === null, 'the OAuth dialog closes after saving the account')
await flush(6)
check(providerRow('chatgpt')?.textContent?.includes('2 个账号') === true, 'native provider row reports the new account count', providerRow('chatgpt')?.textContent)

// ------------------------------------------------------------------- native activation reorders accounts
calls.length = 0
await click(buttonIn(providerRow('chatgpt'), '管理账号'), 'Manage accounts (chatgpt, activate)')
accountsDialog = dialog()
rows = [...accountsDialog.querySelectorAll('.ps-accountRow')]
check(rows.length === 2 && rows[1].textContent.includes('subscription@example.test'), 'both ChatGPT accounts render in the manage dialog', rows.map((row) => row.textContent.slice(0, 60)).join(' | '))
await click(buttonIn(rows[1], '设为当前'), 'activate second ChatGPT OAuth account')
const reorder = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(reorder?.ops?.[0]?.path?.join('.') === 'providers.1.accounts' && reorder?.ops?.[0]?.value?.[0]?.ref === 'CHATGPT_OAUTH_2' && reorder?.ops?.[0]?.value?.length === 2, 'native activation moves the chosen OAuth account first without dropping the original', JSON.stringify(reorder?.ops))
check(chatgptProvider().accounts[0].ref === 'CHATGPT_OAUTH_2' && chatgptProvider().accounts.length === 2, 'fixture order follows native activation', JSON.stringify(chatgptProvider().accounts))
await flush(6)
rows = [...dialog().querySelectorAll('.ps-accountRow')]
check(rows[0].textContent.includes('subscription@example.test') && tagText(rows[0]).split(',').includes('当前') && tagText(rows[1]).split(',').includes('当前') === false, 'the Current tag follows the activated native account', rows.map((row) => row.textContent.slice(0, 60)).join(' | '))

calls.length = 0
await click(buttonIn(rows[1], '移除'), 'delete original ChatGPT OAuth account')
const deleteOriginal = dialog()
check(deleteOriginal !== null && (deleteOriginal.textContent ?? '').includes('Delete this account?'), 'native account removal opens its confirmation dialog')
await click(buttonIn(deleteOriginal, 'Delete account'), 'confirm OAuth account deletion')
await flush(6)
check(chatgptProvider().accounts.length === 1 && chatgptProvider().accounts[0].ref === 'CHATGPT_OAUTH_2', 'deleting one OAuth account leaves the other account intact', JSON.stringify(chatgptProvider().accounts))
check(!calls.some((call) => call.kind === 'credentials.unset'), 'native account removal does not touch the API-key credential path')

// ------------------------------------------------------------------- failover toggle
const failoverSwitch = container.querySelector('[role="switch"]')
check(failoverSwitch !== undefined && failoverSwitch !== null, 'failover switch renders')
calls.length = 0
await click(failoverSwitch, 'failover switch')
const toggle = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(toggle !== undefined, 'failover toggle wrote settings', JSON.stringify(calls.map((call) => call.kind)))
check(JSON.stringify(toggle?.ops ?? '') === JSON.stringify([{ op: 'set', path: ['failover', 'enabled'], value: false }]), 'failover op targets the failover field', JSON.stringify(toggle?.ops))
check(state.own.failover.enabled === false, 'fixture failover disabled', JSON.stringify(state.own.failover))

console.log('\nfinal text sample:', text().slice(0, 300).replace(/\s+/g, ' '))

await act(async () => { root.unmount() })
for (const dispose of pending.reverse()) dispose()

console.log(`\n${failures.length === 0 ? 'DOM SMOKE OK' : `DOM SMOKE FAILED (${failures.length})`}`)
for (const failure of failures) console.log(` - ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
