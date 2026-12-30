// Same-origin JSON route helpers. The classified `readJsonRoute` shape is what
// the usage store renders; `apiRequest` / `fetchJson` are the shared wrappers
// the agent stores and dialogs use so JSON headers, credentials and parse
// failures are handled in one place. Pure enough for Node: nothing touches the
// DOM, and `fetch` is resolved at call time.
import { BALANCE_URL, USAGE_URL } from '../constants.ts'
import { messageOf } from './format.ts'
import { normalizeUsageSnapshot } from './usage.ts'
import type { UsageLoadResult } from '../types.ts'

export type JsonInit = {
	method?: string
	headers?: Record<string, string>
	body?: string
	credentials?: RequestCredentials
	[key: string]: unknown
}

export type RouteResult =
	| { kind: 'ok'; body: any }
	| { kind: 'unsupported' }
	| { kind: 'http'; status: number }
	| { kind: 'body' }
	| { kind: 'network'; message: string }

/** Result of `fetchJson`: transport or HTTP failures never throw. */
export type FetchJsonResult<T = any> =
	| { ok: true; status: number; body: T }
	| { ok: false; status: number; error: string; body?: unknown }

/**
 * One same-origin JSON request. Adds `credentials: 'same-origin'`, an `accept`
 * header and, when a body is present, a JSON content type without overriding
 * headers the caller supplied. Rejects only when fetch itself is unavailable
 * or rejects.
 */
export async function apiRequest(url: string, init: JsonInit = {}): Promise<Response> {
	if (typeof fetch !== 'function') throw new Error('fetch is unavailable')
	const headers: Record<string, string> = {
		accept: 'application/json',
		...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
		...(init.headers ?? {}),
	}
	return fetch(url, { credentials: 'same-origin', ...init, headers })
}

/**
 * Fetch and parse one JSON route. A network rejection, a non-2xx status or a
 * non-JSON body becomes `{ ok: false, status, error }`; the caller decides
 * whether that is an alert or a silent fallback.
 */
export async function fetchJson<T = any>(url: string, init: JsonInit = {}): Promise<FetchJsonResult<T>> {
	let response: Response
	try {
		response = await apiRequest(url, init)
	} catch (error) {
		return { ok: false, status: 0, error: messageOf(error) }
	}
	let body: unknown
	try {
		body = await response.json()
	} catch {
		return { ok: false, status: typeof response.status === 'number' ? response.status : 0, error: 'the route did not answer with JSON' }
	}
	if (response.ok !== true) {
		const message = body !== null && typeof body === 'object' && typeof (body as any).error === 'string'
			? (body as any).error
			: `HTTP ${response.status}`
		return { ok: false, status: typeof response.status === 'number' ? response.status : 0, error: message, body }
	}
	return { ok: true, status: typeof response.status === 'number' ? response.status : 0, body: body as T }
}

/**
 * Read one exact Fetch route as JSON, classifying every failure the page can
 * render instead of throwing: `unsupported` for a 404 (a Host without the
 * route), `http` for any other non-2xx answer, `body` for a non-JSON body,
 * and `network` for a rejected fetch.
 */
export async function readJsonRoute(url: string, init?: JsonInit): Promise<RouteResult> {
	if (typeof fetch !== 'function') return { kind: 'network', message: 'fetch is unavailable' }
	let response
	try {
		response = await fetch(url, init)
	} catch (error) {
		return { kind: 'network', message: messageOf(error) }
	}
	if (response === null || typeof response !== 'object') return { kind: 'network', message: 'fetch is unavailable' }
	if (response.status === 404) return { kind: 'unsupported' }
	if (response.ok !== true) return { kind: 'http', status: typeof response.status === 'number' ? response.status : 0 }
	try {
		return { kind: 'ok', body: await response.json() }
	} catch {
		return { kind: 'body' }
	}
}

/** GET the usage snapshot the Host serves on this page's origin. */
export async function readUsageSnapshot(): Promise<UsageLoadResult> {
	const result = await readJsonRoute(USAGE_URL, { method: 'GET', headers: { accept: 'application/json' }, credentials: 'same-origin' })
	return result.kind === 'ok' ? { kind: 'ok', data: normalizeUsageSnapshot(result.body) } : result
}

/** POST to re-probe provider balances; the Host answers with a fresh snapshot. */
export async function refreshProviderBalances(): Promise<UsageLoadResult> {
	const result = await readJsonRoute(BALANCE_URL, { method: 'POST', headers: { accept: 'application/json' }, credentials: 'same-origin' })
	return result.kind === 'ok' ? { kind: 'ok', data: normalizeUsageSnapshot(result.body) } : result
}
