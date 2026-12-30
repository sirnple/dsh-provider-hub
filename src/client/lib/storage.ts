import { USAGE_COLLAPSE_KEY, USAGE_WINDOWS, USAGE_WINDOW_KEY } from '../constants.ts'

/** Provider ids and account keys the user folded; malformed storage reads as expanded. */
export function readUsageCollapse() {
	const empty = { providers: [], accounts: [] }
	try {
		const raw = globalThis.localStorage?.getItem(USAGE_COLLAPSE_KEY)
		if (typeof raw !== 'string' || raw.length === 0) return empty
		const parsed = JSON.parse(raw)
		const list = (value: any) => Array.isArray(value) ? value.filter((entry: any) => typeof entry === 'string').slice(0, 500) : []
		return { providers: list(parsed?.providers), accounts: list(parsed?.accounts) }
	} catch {
		return empty
	}
}

export function saveUsageCollapse(preference: any) {
	try {
		globalThis.localStorage?.setItem(USAGE_COLLAPSE_KEY, JSON.stringify(preference))
	} catch {
		// Storage may be unavailable; folding still works for this mount.
	}
}

/** Selected usage time window; malformed or unavailable storage falls back to today. */
export function readUsageWindow() {
	try {
		const raw = globalThis.localStorage?.getItem(USAGE_WINDOW_KEY)
		if (typeof raw !== 'string' || raw.length === 0) return 'today'
		if (USAGE_WINDOWS.includes(raw)) return raw
		try {
			const parsed = JSON.parse(raw)
			if (USAGE_WINDOWS.includes(parsed)) return parsed
		} catch {
			// Not JSON: an unknown value falls back to today below.
		}
		return 'today'
	} catch {
		return 'today'
	}
}

export function saveUsageWindow(windowId: any) {
	try {
		globalThis.localStorage?.setItem(USAGE_WINDOW_KEY, USAGE_WINDOWS.includes(windowId) ? windowId : 'today')
	} catch {
		// Storage may be unavailable; switching still works for this mount.
	}
}
