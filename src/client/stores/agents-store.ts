// Unified Agent state cache and event hub. The four Agent-related snapshots
// (external Agent providers, managed Agent clients, Grok accounts, Antigravity
// accounts) share one store with one listener set. DOM events keep their exact
// names and detail shapes so every existing component and DOM test still sees
// `dsh-provider-hub:accounts-changed`, `dsh-provider-hub:open-agent-accounts`
// and the agents/client change events.
import { ACCOUNTS_CHANGED_EVENT, AGENT_CLIENTS_API, AGENT_CLIENTS_CACHE_MS, AGENT_CLIENTS_CHANGED_EVENT, AGENT_CLIENT_PHASE_LABELS, EXTERNAL_AGENTS_API, EXTERNAL_AGENTS_CACHE_MS, EXTERNAL_AGENTS_CHANGED_EVENT, EXTERNAL_AGENT_UI_IDS } from '../constants.ts'
import { apiRequest } from '../lib/api.ts'
import { messageOf } from '../lib/format.ts'

export interface ExternalAgentCache {
	at: number
	providers: any[]
}

export interface AgentClientsCache {
	at: number
	data: any
}

export interface GrokAccountsCache {
	at: number
	agents: any[]
	accounts: any[]
	loadBalance: boolean
}

export interface GoogleAccountsCache {
	at: number
	accounts: any[]
	auth: any
	loadBalance: boolean
}

type AgentsEventName =
	| typeof EXTERNAL_AGENTS_CHANGED_EVENT
	| typeof AGENT_CLIENTS_CHANGED_EVENT
	| typeof ACCOUNTS_CHANGED_EVENT
	| (string & {})

export interface AgentsStore {
	external: ExternalAgentCache
	clients: AgentClientsCache
	grok: GrokAccountsCache
	google: GoogleAccountsCache
	listeners: Set<{ event: string; listener: (detail?: any) => void }>
	/** Subscribe in-process to store emissions; returns the unsubscribe function. */
	on(event: AgentsEventName, listener: (detail?: any) => void): () => void
	/** Emit one change event to in-process listeners and to the page DOM. */
	emit(event: AgentsEventName, detail?: any): void
	/** Drop every cached snapshot (used by tests and by a full reset). */
	reset(): void
}

export function createAgentsStore(): AgentsStore {
	const store: AgentsStore = {
		external: { at: 0, providers: [] },
		clients: { at: 0, data: null },
		grok: { at: 0, agents: [], accounts: [], loadBalance: false },
		google: { at: 0, accounts: [], auth: null, loadBalance: false },
		listeners: new Set(),
		on(event: any, listener: any) {
			const entry = { event, listener }
			store.listeners.add(entry)
			return () => {
				store.listeners.delete(entry)
			}
		},
		emit(event: any, detail: any) {
			dispatchDomEvent(event, detail)
			for (const entry of [...store.listeners]) {
				if (entry.event !== event) continue
				try {
					entry.listener(detail)
				} catch {
					// One failing subscriber must not block the others.
				}
			}
		},
		reset() {
			Object.assign(store.external, { at: 0, providers: [] })
			Object.assign(store.clients, { at: 0, data: null })
			Object.assign(store.grok, { at: 0, agents: [], accounts: [], loadBalance: false })
			Object.assign(store.google, { at: 0, accounts: [], auth: null, loadBalance: false })
		},
	}
	return store
}

/** The single Agent state cache shared by the settings page and its dialogs. */
export const agentsStore: AgentsStore = createAgentsStore()

/** Test hook: clear cached snapshots without touching subscribed listeners. */
export function resetAgentsStore(): void {
	agentsStore.reset()
}

/** Dispatch one page DOM event, with the CustomEvent→Event fallback the old notifier had. */
function dispatchDomEvent(eventName: string, detail?: any): void {
	if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
	if (detail === undefined) {
		if (typeof Event !== 'function') return
		try {
			window.dispatchEvent(new Event(eventName))
		} catch {}
		return
	}
	let event: Event | undefined
	const CustomCtor = typeof window.CustomEvent === 'function'
		? window.CustomEvent
		: (typeof CustomEvent === 'function' ? CustomEvent : undefined)
	if (typeof CustomCtor === 'function') {
		try { event = new CustomCtor(eventName, { detail }) } catch {}
	}
	if (event !== undefined) {
		try {
			window.dispatchEvent(event)
			return
		} catch {}
	}
	const EventCtor = typeof window.Event === 'function'
		? window.Event
		: (typeof Event === 'function' ? Event : undefined)
	if (typeof EventCtor !== 'function') return
	try {
		const fallback = new EventCtor(eventName)
		try { Object.defineProperty(fallback, 'detail', { value: detail, enumerable: true, configurable: true }) } catch {}
		window.dispatchEvent(fallback)
	} catch {}
}

export function isExternalAgentUiId(id: unknown): boolean {
	return (EXTERNAL_AGENT_UI_IDS as readonly string[]).includes(id as string)
}

/** Tell every mounted external-Agent surface to re-read the Host snapshot. */
export function notifyExternalAgentsChanged(): void {
	agentsStore.emit(EXTERNAL_AGENTS_CHANGED_EVENT)
}

/** Broadcast any account/config mutation to every mounted view and the usage store. */
export function notifyAccountsChanged(detail: Record<string, unknown> = {}): void {
	agentsStore.emit(ACCOUNTS_CHANGED_EVENT, detail)
}

/** Read the external Agent snapshot, reusing a response younger than EXTERNAL_AGENTS_CACHE_MS. */
export async function fetchExternalAgentProviders(force: any = false): Promise<any[]> {
	const cache = agentsStore.external
	if (!force && cache.at > 0 && Date.now() - cache.at < EXTERNAL_AGENTS_CACHE_MS) return cache.providers
	const response = await apiRequest(EXTERNAL_AGENTS_API)
	let body: any
	try { body = await response.json() } catch { body = undefined }
	if (body?.ok !== true || !Array.isArray(body.providers)) throw new Error(body?.error ?? `HTTP ${response.status}`)
	Object.assign(cache, { at: Date.now(), providers: body.providers })
	return body.providers
}

/** POST one external Agent action and refresh the cached snapshot from its reply. */
export async function postExternalAgentAction(input: unknown): Promise<{ status: number; body: any }> {
	const response = await apiRequest(EXTERNAL_AGENTS_API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
	let body: any
	try { body = await response.json() } catch { body = undefined }
	if (Array.isArray(body?.providers)) Object.assign(agentsStore.external, { at: Date.now(), providers: body.providers })
	return { status: response.status, body: body !== null && typeof body === 'object' ? body : { ok: false, error: `HTTP ${response.status}` } }
}

/** Localized label for one managed-client install phase. */
export function agentClientPhaseLabel(phase: unknown): string {
	const label = typeof phase === 'string' ? (AGENT_CLIENT_PHASE_LABELS as Record<string, string>)[phase] : undefined
	return label ?? (typeof phase === 'string' && phase.length > 0 ? phase : '准备')
}

/** Broadcast that a managed client changed and wake the external-Agent/Grok snapshots. */
export function notifyAgentClientsChanged(): void {
	agentsStore.emit(AGENT_CLIENTS_CHANGED_EVENT)
	notifyExternalAgentsChanged()
}

/** Read the managed-client snapshot, reusing a response younger than AGENT_CLIENTS_CACHE_MS. */
export async function fetchAgentClients(force: any = false): Promise<any> {
	const cache = agentsStore.clients
	if (!force && cache.data !== null && Date.now() - cache.at < AGENT_CLIENTS_CACHE_MS) return cache.data
	try {
		const response = await apiRequest(AGENT_CLIENTS_API)
		if (!response || response.ok !== true) return null
		let body: any
		try { body = await response.json() } catch { return null }
		if (body === null || typeof body !== 'object' || body.ok === false || !Array.isArray(body.providers)) return null
		const data = { ...body }
		Object.assign(cache, { at: Date.now(), data })
		return data
	} catch {
		return null
	}
}

/** POST one managed-client action; never throws, and folds full snapshots into the cache. */
export async function postAgentClientAction(payload: unknown): Promise<{ status: number; body: any }> {
	let response: Response
	try {
		response = await apiRequest(AGENT_CLIENTS_API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
	} catch (error) {
		return { status: 0, body: { ok: false, error: messageOf(error) } }
	}
	let body: any
	try { body = await response.json() } catch { body = undefined }
	const normalized: any = body !== null && typeof body === 'object' ? body : { ok: false, error: `HTTP ${response.status}` }
	if (normalized.ok === true && Array.isArray(normalized.providers)) {
		const base = agentsStore.clients.data ?? {}
		const next: any = { ...base, ...normalized, providers: normalized.providers }
		if (Array.isArray(normalized.jobs)) next.jobs = normalized.jobs
		Object.assign(agentsStore.clients, { at: Date.now(), data: next })
	}
	return { status: response.status, body: normalized }
}

/** One-line CLI discovery state for a snapshot entry. */
export function externalAgentCliStatusText(p: any): string {
	const resolved = p.resolvedCommand || p.command || ''
	if (p.launchSource === 'custom') return p.cliPresent === true ? `自定义：${resolved}` : `自定义路径不可用：${resolved || '空'}`
	if (p.launchSource === 'npx') return p.cliPresent === true ? `npx：${resolved}` : '未检测到 npx'
	if (p.launchSource === 'binary' || p.cliPresent === true) return `CLI：${resolved}`
	return `未检测到 CLI${resolved ? `（${resolved}）` : ''}`
}
