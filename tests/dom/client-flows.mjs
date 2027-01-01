// Flow test for the redesigned provider-accounts settings page: add a catalog
// provider, add a custom endpoint with discovery, manage accounts (add,
// activate, edit, remove), edit a provider, delete it with its keys, failover
// conflict reporting and the read-only state. Mounts dist/client.js in jsdom
// with the official primitives replaced by their role-preserving mock.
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

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:55099/' })
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLSelectElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
	if (window[key] === undefined) continue
	try { globalThis[key] = window[key] } catch { /* read-only globals */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = window

const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOMClient = require('react-dom/client')
const { act } = require('react-dom/test-utils')

function view(ns, value, revision) {
	return { ns, autoGenerate: false, schema: { type: 'object' }, applies: 'live', revision, secrets: [], value }
}
const state = {
	own: {
		providers: [],
		failover: { enabled: false, codes: ['QUOTA'], maxHops: 1 },
	},
	pi: {
		providers: {
			'legacy-x': { apiKeyEnv: 'LEGACY_X_API_KEY', api: 'openai-completions', baseURL: 'https://legacy.example/v1', models: [{ id: 'legacy-1', name: 'Legacy 1' }] },
		},
	},
	ownRevision: 1,
	piRevision: 2,
	writable: true,
	conflictNext: false,
}
const calls = []
const ok = (value) => ({ ok: true, value })
const fail = (code, message) => ({ ok: false, error: { code, message } })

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
		describe: async () => ok({
			writable: state.writable,
			hasDocument: true,
			namespaces: [view(NS, structuredClone(state.own), state.ownRevision), view(PI, structuredClone(state.pi), state.piRevision)],
		}),
		mutate: async (ns, ops, revision) => {
			calls.push({ kind: 'mutate', ns, ops, revision })
			if (state.conflictNext) {
				state.conflictNext = false
				return fail('settings/conflict', 'settings namespace changed since it was read')
			}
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
		describe: async (refs) => {
			calls.push({ kind: 'credentials.describe', refs })
			return ok(Object.fromEntries(refs.map((ref) => [ref, { configured: true, writable: true }])))
		},
		set: async (ref, value) => { calls.push({ kind: 'credentials.set', ref, value }); return ok(undefined) },
		unset: async (ref) => { calls.push({ kind: 'credentials.unset', ref }); return ok(undefined) },
	},
	llm: {
		discoverModels: async (ns, request) => {
			calls.push({ kind: 'discover', ns, request })
			return ok([{ id: 'probe-model', name: 'Probe Model', contextWindow: 64000, maxTokens: 4096, inputModalities: ['text', 'image'] }])
		},
		listConfigurableProviders: async () => ok([]),
	},
	$on: (event, listener) => { listeners.set(event, listener); return () => { listeners.delete(event) } },
}

let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?t=${Date.now()}`)

const listeners = new Map()
const pending = []
const localeDicts = {}
let registered
const ctx = {
	effect(fn) { const dispose = fn(); pending.push(typeof dispose === 'function' ? dispose : () => {}); return () => {} },
	on(event, listener) { listeners.set(event, listener); return () => { listeners.delete(event) } },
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
			return (key) => localeDicts[ns]?.en?.[key] ?? key
		},
	},
	remote,
}
const plugin = definition.factory((name) => {
	if (name === 'react') return React
	if (name === '@deepseek-ai/dsh-client-ui-primitives') return mockDshPrimitives(React)
	return require(name)
})
plugin.apply(ctx)
check(registered?.declaration?.id === 'provider-accounts', 'page registered')

const props = registered.declaration.inject()
const container = window.document.getElementById('root')
const root = ReactDOMClient.createRoot(container)
const flush = async (rounds = 10) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

await act(async () => { root.render(React.createElement(registered.component, props)) })
await flush(14)

const doc = window.document
const text = () => container.textContent ?? ''
const dialog = () => doc.querySelector('[role="dialog"]')
const buttonIn = (scope, label) => [...(scope?.querySelectorAll('button') ?? [])].find((element) => (element.textContent ?? '').trim() === label)
const buttonsIn = (scope, label) => [...(scope?.querySelectorAll('button') ?? [])].filter((element) => (element.textContent ?? '').trim() === label)
const click = async (element, label) => {
	check(element !== undefined, `found ${label}`)
	if (element === undefined) return
	await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
	await flush(10)
}
const setValue = (element, value) => {
	const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
	setter?.call(element, value)
	element.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const choose = async (element, value) => {
	const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
	setter?.call(element, value)
	element.dispatchEvent(new window.Event('change', { bubbles: true }))
	await flush(4)
}
const providerRow = (id) => container.querySelector(`.ps-row[data-provider-id="${id}"]`)

// ---------------------------------------------------------------- empty state
check(text().includes('提供商'), 'redesigned settings header renders')
check(text().includes('还没有模型提供商'), 'empty model-provider list renders its empty hint')

// ---------------------------------------------------------------- catalog add
calls.length = 0
await click(container.querySelector('[data-add-provider-trigger="true"]'), 'Add provider trigger')
const panel = container.querySelector('[data-add-provider-panel="true"]')
check(panel !== null, 'inline add-provider composer opened')
check(panel?.querySelectorAll('[role="tab"]').length === 3 && panel?.querySelector('[data-add-tab="custom-agent"]') !== null, 'composer exposes catalog, custom and custom-agent tabs')
const presetSelect = panel.querySelector('select[data-provider-preset="true"]')
check(presetSelect !== null && presetSelect.querySelectorAll('option').length > 2 && [...presetSelect.options].some((option) => option.value === 'openai'), 'catalog preset select lists providers including OpenAI')
await choose(presetSelect, 'openai')
const keyInput = panel.querySelector('input[type="password"]')
const nameField = panel.querySelector('input[id$="-name"]')
const labelField = panel.querySelector('input[id$="-label"]')
check(nameField?.value === 'OpenAI API', 'provider name defaults to the preset display name', nameField?.value)
check(labelField?.value === 'Primary account', 'account label defaults to the primary label', labelField?.value)
await act(async () => { setValue(labelField, 'Team key') })
await act(async () => { setValue(keyInput, 'sk-openai-abcdef') })
await flush(4)
await click(buttonIn(panel, 'Add provider'), 'submit catalog provider')
const keyWrite = calls.find((call) => call.kind === 'credentials.set')
check(keyWrite?.ref === 'OPENAI_API_KEY', 'catalog credential ref derives from the route id', keyWrite?.ref)
const routeWrite = calls.find((call) => call.kind === 'mutate' && call.ns === PI)
check(JSON.stringify(routeWrite?.ops) === JSON.stringify([
	{ op: 'set', path: ['providers', 'openai', 'apiKeyEnv'], value: 'OPENAI_API_KEY' },
	{ op: 'set', path: ['providers', 'openai', 'displayName'], value: 'OpenAI API' },
]), 'catalog route writes apiKeyEnv and displayName', JSON.stringify(routeWrite?.ops))
const entryWrite = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(entryWrite?.ops?.[0]?.path?.join('.') === 'providers.0' && entryWrite?.ops?.[0]?.value?.catalog === true && entryWrite?.ops?.[0]?.value?.name === 'OpenAI API', 'catalog provider entry is appended and marked catalog', JSON.stringify(entryWrite?.ops))
check(entryWrite?.ops?.[0]?.value?.accounts?.[0]?.label === 'Team key' && entryWrite?.ops?.[0]?.value?.accounts?.[0]?.ref === 'OPENAI_API_KEY', 'catalog entry stores the account label and reference', JSON.stringify(entryWrite?.ops?.[0]?.value?.accounts))
check(providerRow('openai')?.querySelector('.ps-name')?.textContent === 'OpenAI API', 'catalog provider row renders')
check(container.querySelector('[data-add-provider-panel="true"]') === null, 'composer closes after the provider is added')

// ---------------------------------------------------------------- custom endpoint
calls.length = 0
await click(container.querySelector('[data-add-provider-trigger="true"]'), 'Add provider trigger (custom)')
const customPanel0 = container.querySelector('[data-add-provider-panel="true"]')
await click(buttonIn(customPanel0, 'Custom model API'), 'custom model API tab')
const customPanel = container.querySelector('[data-add-provider-panel="true"]')
check(customPanel?.querySelector('[data-add-mode="custom"]') !== null, 'custom tab renders its own panel')
const idField = customPanel.querySelector('input[id$="-cid"]')
const customName = customPanel.querySelector('input[id$="-cname"]')
const urlField = customPanel.querySelector('input[type="url"]')
const customKey = customPanel.querySelector('input[type="password"]')
await act(async () => { setValue(idField, 'acme-gateway') })
await act(async () => { setValue(customName, 'Acme Gateway') })
await act(async () => { setValue(urlField, 'https://acme.example/v1') })
await act(async () => { setValue(customKey, 'sk-acme-123456') })
await flush(2)
await click(buttonIn(customPanel, 'Discover models'), 'Discover models')
check(calls.some((call) => call.kind === 'discover' && call.request?.baseURL === 'https://acme.example/v1' && call.request?.apiKey === 'sk-acme-123456'), 'discovery probed the draft endpoint', JSON.stringify(calls.filter((call) => call.kind === 'discover')))
check(customPanel.querySelector('[data-model-id="probe-model"]') !== null && text().includes('Probe Model'), 'discovered model list renders', text().slice(-400))
await click(buttonIn(customPanel, 'Add provider'), 'submit custom provider')
const customKeyWrite = calls.filter((call) => call.kind === 'credentials.set').at(-1)
check(customKeyWrite?.ref === 'ACME_GATEWAY_API_KEY', 'custom credential ref derives from the id', customKeyWrite?.ref)
const customRoute = calls.filter((call) => call.kind === 'mutate' && call.ns === PI).at(-1)
check(customRoute?.ops?.[0]?.path?.join('.') === 'providers.acme-gateway', 'custom route created wholesale', JSON.stringify(customRoute?.ops?.[0]?.path))
const customProfile = customRoute?.ops?.[0]?.value
check(customProfile?.baseURL === 'https://acme.example/v1' && customProfile?.api === 'openai-completions', 'custom route carries endpoint and protocol', JSON.stringify(customProfile))
check(customProfile?.models?.[0]?.id === 'probe-model' && customProfile?.models?.[0]?.contextWindow === 64000, 'custom route carries discovered models', JSON.stringify(customProfile?.models))
const customEntry = calls.filter((call) => call.kind === 'mutate' && call.ns === NS).at(-1)?.ops?.[0]?.value
check(customEntry?.catalog === false && customEntry?.models?.[0]?.input?.join(',') === 'text,image', 'custom entry copies models with input modalities', JSON.stringify(customEntry?.models))
check(providerRow('acme-gateway')?.textContent?.includes('待填模型') === false && providerRow('acme-gateway') !== null, 'custom provider row renders with its model count', providerRow('acme-gateway')?.textContent)

// ---------------------------------------------------------------- add account through manage dialog
calls.length = 0
await click(buttonIn(providerRow('acme-gateway'), '管理账号'), 'Manage accounts (acme-gateway)')
let accountsDialog = dialog()
check(accountsDialog !== null && accountsDialog.textContent.includes('Acme Gateway 账号'), 'manage-accounts dialog opens with the provider name', accountsDialog?.textContent?.slice(0, 120))
check(accountsDialog.querySelectorAll('.ps-accountRow').length === 1 && accountsDialog.textContent.includes('当前'), 'manage dialog lists the active account')
await click(buttonIn(accountsDialog, '添加账号'), 'Add account')
let accountDialog = dialog()
check(accountDialog !== null && accountDialog.textContent.includes('Add an account'), 'account form opens from the manage dialog', accountDialog?.textContent?.slice(0, 120))
const accountInputs = [...accountDialog.querySelectorAll('input')]
await act(async () => { setValue(accountInputs.find((element) => element.type === 'text'), 'Acme main') })
await act(async () => { setValue(accountInputs.find((element) => element.type === 'password'), 'sk-acme-second') })
await flush(2)
await click(buttonIn(accountDialog, 'Save account'), 'Save account')
const addWrite = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
const addedAccounts = addWrite?.ops?.[0]?.value
check(addWrite?.ops?.[0]?.path?.join('.') === 'providers.1.accounts', 'adding an account rewrites the account list only', JSON.stringify(addWrite?.ops?.[0]?.path))
check(addedAccounts?.length === 2 && addedAccounts[1]?.ref === 'ACME_GATEWAY_2_API_KEY' && addedAccounts[1]?.label === 'Acme main', 'a second account gets a free reference and the typed label', JSON.stringify(addedAccounts))
check(calls.some((call) => call.kind === 'credentials.set' && call.ref === 'ACME_GATEWAY_2_API_KEY' && call.value === 'sk-acme-second'), 'the second account key is stored under its own reference', JSON.stringify(calls.filter((call) => call.kind === 'credentials.set')))
check(dialog() === null, 'account dialog closes after save')

// ---------------------------------------------------------------- activate, edit and remove an account
calls.length = 0
await click(buttonIn(providerRow('acme-gateway'), '管理账号'), 'Manage accounts (acme-gateway, second pass)')
accountsDialog = dialog()
const accountRows = [...accountsDialog.querySelectorAll('.ps-accountRow')]
check(accountRows.length === 2, 'manage dialog lists both accounts', String(accountRows.length))
check(accountRows[0].textContent.includes('当前') && buttonIn(accountRows[0], '设为当前') === undefined, 'the active account has no switch control')
await click(buttonIn(accountRows[1], '设为当前'), 'Use second account')
const activation = calls.find((call) => call.kind === 'mutate' && call.ns === PI)
check(JSON.stringify(activation?.ops) === JSON.stringify([{ op: 'set', path: ['providers', 'acme-gateway', 'apiKeyEnv'], value: 'ACME_GATEWAY_2_API_KEY' }]), 'activation points the route at the selected account', JSON.stringify(activation?.ops))
check(dialog()?.textContent?.includes('当前') === true, 'manage dialog stays open after activation')
await flush(30)
const activeRows = [...dialog().querySelectorAll('.ps-accountRow')]
const tagText = (row) => [...row.querySelectorAll('.ps-tag')].map((node) => (node.textContent ?? '').trim()).join(',')
check(tagText(activeRows[0]).split(',').includes('当前') === false && buttonIn(activeRows[0], '设为当前') !== undefined && tagText(activeRows[1]).split(',').includes('当前') === true && buttonIn(activeRows[1], '设为当前') === undefined, 'the Current tag follows the activated account', activeRows.map((row) => `${tagText(row)}|${row.textContent.slice(0, 40)}`).join(' | '))

calls.length = 0
await click(buttonIn(activeRows[1], '编辑'), 'Edit second account')
accountDialog = dialog()
check(accountDialog?.textContent?.includes('Edit the account') === true, 'edit form opens from the manage dialog')
const editInputs = [...accountDialog.querySelectorAll('input')]
check(editInputs.find((element) => element.type === 'text')?.value === 'Acme main', 'edit form echoes the account label')
await act(async () => { setValue(editInputs.find((element) => element.type === 'text'), 'Acme main 2') })
await act(async () => { setValue(editInputs.find((element) => element.type === 'password'), 'sk-acme-rotated') })
await flush(2)
await click(buttonIn(accountDialog, 'Save account'), 'save edited account')
check(calls.some((call) => call.kind === 'credentials.set' && call.ref === 'ACME_GATEWAY_2_API_KEY' && call.value === 'sk-acme-rotated'), 'editing stores a replacement key', JSON.stringify(calls.filter((call) => call.kind === 'credentials.set')))
const labelWrite = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(JSON.stringify(labelWrite?.ops) === JSON.stringify([{ op: 'set', path: ['providers', '1', 'accounts', '1', 'label'], value: 'Acme main 2' }]), 'editing writes only the label path', JSON.stringify(labelWrite?.ops))

calls.length = 0
await click(buttonIn(providerRow('acme-gateway'), '管理账号'), 'Manage accounts (before removal)')
accountsDialog = dialog()
const removalRow = [...accountsDialog.querySelectorAll('.ps-accountRow')][1]
await click(buttonIn(removalRow, '移除'), 'Remove second account')
const removeDialog = dialog()
check(removeDialog?.textContent?.includes('Delete this account?') === true, 'account removal opens its confirmation dialog', removeDialog?.textContent?.slice(0, 160))
const checkbox = removeDialog.querySelector('input[type="checkbox"]')
check(checkbox !== null, 'account removal offers key deletion')
if (checkbox !== null) {
	await act(async () => { checkbox.click() })
	await flush(2)
}
await click(buttonIn(removeDialog, 'Delete account'), 'confirm delete account')
const removeWrite = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(JSON.stringify(removeWrite?.ops) === JSON.stringify([{ op: 'unset', path: ['providers', '1', 'accounts', '1'] }]), 'removing an account unsets its index', JSON.stringify(removeWrite?.ops))
const repoint = calls.find((call) => call.kind === 'mutate' && call.ns === PI)
check(JSON.stringify(repoint?.ops) === JSON.stringify([{ op: 'set', path: ['providers', 'acme-gateway', 'apiKeyEnv'], value: 'ACME_GATEWAY_API_KEY' }]), 'removing the active account repoints the route', JSON.stringify(repoint?.ops))
check(calls.some((call) => call.kind === 'credentials.unset' && call.ref === 'ACME_GATEWAY_2_API_KEY'), 'removing an account with key deletion unsets its credential', JSON.stringify(calls.filter((call) => call.kind === 'credentials.unset')))
check(state.own.providers[1].accounts.length === 1, 'provider keeps only the remaining account')

// ---------------------------------------------------------------- edit provider
calls.length = 0
await click(container.querySelector('[data-edit-provider="acme-gateway"]'), 'Edit acme-gateway provider')
const editDialog = dialog()
check(editDialog?.querySelector('[data-edit-provider-name]')?.value === 'Acme Gateway', 'provider edit dialog echoes the display name')
await act(async () => { const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set; setter?.call(editDialog.querySelector('[data-edit-provider-name]'), 'Acme Gateway 2'); editDialog.querySelector('[data-edit-provider-name]').dispatchEvent(new window.Event('input', { bubbles: true })) })
await flush(2)
await click(buttonIn(editDialog, 'Save models'), 'save provider edit')
const renameLl = calls.find((call) => call.kind === 'mutate' && call.ns === PI)
const renameOwn = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(renameLl?.ops?.some((op) => op.path?.join('.') === 'providers.acme-gateway' && op.value?.displayName === 'Acme Gateway 2' && op.value?.baseURL === 'https://acme.example/v1' && op.value?.api === 'openai-completions' && op.value?.apiKeyEnv === 'ACME_GATEWAY_API_KEY') === true, 'renaming a custom provider rewrites its llm-pi-ai route with the new displayName', JSON.stringify(renameLl?.ops))
check(renameOwn?.ops?.some((op) => op.path?.join('.') === 'providers.1.name' && op.value === 'Acme Gateway 2') === true, 'renaming a custom provider updates the page entry name', JSON.stringify(renameOwn?.ops))
await flush(6)
check(providerRow('acme-gateway')?.querySelector('.ps-name')?.textContent === 'Acme Gateway 2', 'renamed provider row shows the new name', providerRow('acme-gateway')?.querySelector('.ps-name')?.textContent)

// ---------------------------------------------------------------- delete provider with keys
calls.length = 0
await click(container.querySelector('[data-edit-provider="openai"]'), 'Edit openai provider')
const openaiEdit = dialog()
await click(openaiEdit.querySelector('[data-edit-provider-remove="true"]'), 'Remove openai provider')
const deleteDialog = dialog()
check(deleteDialog?.textContent?.includes('Also delete the saved keys') === true, 'delete confirmation offers key deletion')
const deleteCheckbox = deleteDialog?.querySelector('input[type="checkbox"]')
check(deleteCheckbox !== null && deleteCheckbox !== undefined, 'delete confirmation has a checkbox')
if (deleteCheckbox !== null && deleteCheckbox !== undefined) {
	await act(async () => { deleteCheckbox.click() })
	await flush(2)
}
await click(buttonIn(deleteDialog, 'Delete provider'), 'confirm delete provider')
const unsetEntry = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
const unsetRoute = calls.find((call) => call.kind === 'mutate' && call.ns === PI)
check(JSON.stringify(unsetEntry?.ops) === JSON.stringify([{ op: 'unset', path: ['providers', '0'] }]), 'delete unsets the provider entry', JSON.stringify(unsetEntry?.ops))
check(JSON.stringify(unsetRoute?.ops) === JSON.stringify([{ op: 'unset', path: ['providers', 'openai'] }]), 'delete unsets the pi-ai route', JSON.stringify(unsetRoute?.ops))
check(calls.some((call) => call.kind === 'credentials.unset' && call.ref === 'OPENAI_API_KEY'), 'delete removed the saved key', JSON.stringify(calls.filter((call) => call.kind === 'credentials.unset')))
check(providerRow('openai') === null, 'deleted provider row is gone')
check(state.own.providers.map((provider) => provider.id).join(',') === 'acme-gateway', 'remaining provider stays after deletion', JSON.stringify(state.own.providers.map((provider) => provider.id)))

// ---------------------------------------------------------------- conflict handling
calls.length = 0
state.conflictNext = true
const failoverSwitch = container.querySelector('[role="switch"]')
await click(failoverSwitch, 'failover switch during conflict')
const conflictNotice = [...container.querySelectorAll('[role="alert"]')].map((element) => element.textContent).join(' | ')
check(conflictNotice.includes('changed elsewhere'), 'conflict is reported inline', conflictNotice)
check(calls.some((call) => call.kind === 'mutate'), 'conflict attempt reached the host')
await flush(6)

calls.length = 0
await click(container.querySelector('[role="switch"]'), 'failover switch')
const toggle = calls.find((call) => call.kind === 'mutate' && call.ns === NS)
check(toggle !== undefined && JSON.stringify(toggle.ops) === JSON.stringify([{ op: 'set', path: ['failover', 'enabled'], value: true }]), 'failover toggle writes the enabled flag', JSON.stringify(toggle?.ops))
check(state.own.failover.enabled === true, 'fixture failover enabled after the toggle', JSON.stringify(state.own.failover))

// ---------------------------------------------------------------- read-only deployment
state.writable = false
await act(async () => { listeners.get('settings/document-updated')?.() })
await flush(12)
const readOnlyText = text()
check(readOnlyText.includes('read-only'), 'read-only notice renders', readOnlyText.slice(0, 300))
const addTrigger = container.querySelector('[data-add-provider-trigger="true"]')
check(addTrigger?.disabled === false, 'add-provider trigger stays enabled while read-only', String(addTrigger?.disabled))
check(container.querySelector('[role="switch"]')?.disabled === true, 'failover switch is disabled while read-only')
check([...container.querySelectorAll('[data-edit-provider]')].every((element) => element.disabled === true), 'provider edit controls are disabled while read-only')

// Agent Providers and Custom ACP write $DSH_HOME/provider-agents.json, not the
// read-only DSH model settings. Model creation stays locked while their cards
// and tab remain usable.
const originalFetch = globalThis.fetch
globalThis.fetch = async (url) => {
	const target = String(url)
	if (target === '/api/provider-agents-catalog') {
		return { ok: true, status: 200, json: async () => ({ providers: [
			{ id: 'openai', name: 'OpenAI API', kind: 'model', env: 'OPENAI_API_KEY' },
			{ id: 'chatgpt', name: 'ChatGPT Subscription', kind: 'model', env: 'CHATGPT_OAUTH', oauth: true },
			{ id: 'codebuddy', name: 'CodeBuddy / WorkBuddy Code', kind: 'agent', runtime: 'codebuddy' },
		] }) }
	}
	if (target === '/api/provider-external-agents') {
		return { ok: true, status: 200, json: async () => ({ ok: true, providers: [{ id: 'codebuddy', name: 'CodeBuddy / WorkBuddy Code', enabled: false, command: '', cliPresent: false, launchSource: 'missing' }] }) }
	}
	return { ok: false, status: 404, json: async () => ({ ok: false, error: 'not found' }) }
}
const readOnlyPanel = () => container.querySelector('[data-add-provider-panel="true"]')
await click(addTrigger, 'Add provider trigger while read-only')
check(readOnlyPanel() !== null, 'add-provider composer opens while read-only')
const readOnlyPresetSelect = readOnlyPanel().querySelector('select[data-provider-preset="true"]')
check(readOnlyPresetSelect?.disabled === false, 'provider preset select stays usable while read-only')
check(buttonIn(readOnlyPanel(), 'Add provider')?.disabled === true, 'catalog model submission is disabled before a preset is chosen while read-only')
await choose(readOnlyPresetSelect, 'openai')
check(buttonIn(readOnlyPanel(), 'Add provider')?.disabled === true, 'catalog model preset cannot be submitted while read-only')
await choose(readOnlyPanel().querySelector('select[data-provider-preset="true"]'), 'chatgpt')
check(buttonIn(readOnlyPanel(), 'Sign in')?.disabled === true, 'OAuth model login stays disabled while read-only')
await choose(readOnlyPanel().querySelector('select[data-provider-preset="true"]'), 'codebuddy')
await flush(12)
check(readOnlyPanel()?.querySelector('[data-provider-kind="agent"]') !== null, 'official Agent preset renders its add card while read-only')
check(readOnlyPanel()?.querySelector('input[id$="-key"]') === null, 'Agent preset does not render model key fields while read-only')
check(buttonIn(readOnlyPanel(), 'Add provider') === undefined, 'Agent preset uses its own add action instead of the locked model submit')
const readOnlyAgentEnable = readOnlyPanel()?.querySelector('[data-external-agent-enable="codebuddy"]')
check(readOnlyAgentEnable !== null && readOnlyAgentEnable?.disabled === false, 'Agent preset enable action stays usable while read-only', String(readOnlyAgentEnable?.disabled))
await click(readOnlyPanel()?.querySelector('[data-add-tab="custom-agent"]'), 'Custom Agent (ACP) tab while read-only')
check(readOnlyPanel()?.querySelector('[data-add-mode="custom-agent"]') !== null, 'Custom ACP tab switches to its panel while read-only')
check(readOnlyPanel()?.querySelector('[data-custom-agent-command="true"]')?.disabled === false, 'Custom ACP command input stays editable while read-only')
check(buttonIn(readOnlyPanel(), 'Add provider')?.disabled === false, 'Custom ACP submission stays enabled while read-only')
globalThis.fetch = originalFetch

console.log('\n' + (failures.length === 0 ? 'FLOWS OK' : `FLOWS FAILED (${failures.length})`))
for (const failure of failures) console.log(` - ${failure}`)
await act(async () => { root.unmount() })
for (const dispose of pending.reverse()) dispose()
process.exit(failures.length === 0 ? 0 : 1)
