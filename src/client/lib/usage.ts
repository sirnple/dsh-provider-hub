/**
 * A window whose reset instant has passed no longer describes current
 * usage. Until the next probe lands, render that cached window as an empty
 * healthy bucket rather than carrying its pre-reset percentage or throttle
 * marker into the new period.
 */
import { BALANCE_FIELD_KEYS, CHART_DAYS, GAUGE_IDS, GAUGE_LABEL_KEYS, QUOTA_FAILURE_CODES, RECENT_DAYS, USAGE_MODELS_MAX } from '../constants.ts'
import { asString, copy, countOf, dayKey, dayKeyBefore, finiteNumber, formatDateTime } from './format.ts'
import { compareProviderNames } from './pinyin.ts'
export function effectiveUsageMeter(meter: any, at: any) {
	const reset = Date.parse(meter.resetsAt)
	if (!Number.isFinite(reset) || reset > at) return meter
	return { ...meter, percent: 0, usedUSD: undefined, status: 'ok', resetsAt: '' }
}

/**
 * Quota meters safe to render at timestamp `at`.
 * A fresh reading (`ok === true`) rolls past-reset windows to an empty `0%`
 * bucket until the next poll lands. A stale reading (`ok !== true`, `stale === true`)
 * drops windows whose reset instant already passed rather than drawing an
 * unverified `0%` bar.
 */
export function visibleUsageMeters(balance: any, at: any) {
	if (balance === undefined || !Array.isArray(balance.meters)) return []
	if (balance.ok === true) {
		return balance.meters.map((meter: any) => effectiveUsageMeter(meter, at))
	}
	if (balance.stale !== true) return []
	return balance.meters.filter((meter: any) => {
		const reset = Date.parse(meter.resetsAt)
		return !Number.isFinite(reset) || reset > at
	})
}

/** Whether normalized meters contain positive evidence that no window is exhausted. */
export function metersShowHealthyQuota(meters: any) {
	if (!Array.isArray(meters) || meters.length === 0) return false
	let known = 0
	for (const meter of meters) {
		if (meter === null || typeof meter !== 'object') return false
		const status = typeof meter.status === 'string' ? meter.status.trim().toLowerCase() : ''
		if (status.length > 0 && status !== 'ok') return false
		if (typeof meter.percent === 'number' && Number.isFinite(meter.percent)) {
			if (meter.percent >= 100) return false
			known += 1
		} else if (status !== 'ok') {
			return false
		}
	}
	return known > 0
}

/** Positive availability evidence from adapters that expose fields instead of meters. */
export function fieldsShowQuotaRecovery(balance: any) {
	if (balance?.ok !== true) return false
	const field = (key: any) => balance.fields.find((entry: any) => entry.key === key)?.value
	if (balance.kind === 'xai') return field('status') === 'active'
	if (balance.kind === 'deepseek') {
		const value = Number.parseFloat(String(field('balance') ?? ''))
		return field('status') !== 'unavailable' && Number.isFinite(value) && value > 0
	}
	return false
}

/**
 * A quota/rate-limit failure is historical once a newer successful probe
 * shows every window below its cap, or once every still-exhausted cached
 * window has crossed its scheduled reset. Credential failures and newer
 * request failures are never hidden by a balance reading.
 */
export function currentAccountError(account: any, balance: any, rawMeters: any, meters: any, at: any) {
	const error = account.lastError
	if (error === undefined) return undefined
	const code = error.code.trim().toUpperCase()
	if (!QUOTA_FAILURE_CODES.has(code)) return error
	if (metersShowHealthyQuota(meters)) {
		const fresh = balance !== undefined && balance.ok === true && balance.fetchedAt > error.at
		const resetCrossed = rawMeters.some((meter: any) => {
			const reset = Date.parse(meter.resetsAt)
			return Number.isFinite(reset) && reset > error.at && reset <= at
		})
		if (fresh || resetCrossed) return undefined
	}
	if (balance !== undefined && balance.fetchedAt > error.at && fieldsShowQuotaRecovery(balance)) return undefined
	return error
}

/** Normalize per-model usage entries, keeping at most 64 non-empty model ids. */
export function normalizeUsageModels(raw: any) {
	const models: Record<string, any> = {}
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return models
	let kept = 0
	for (const [modelId, entry] of Object.entries(raw as Record<string, any>)) {
		if (kept >= USAGE_MODELS_MAX) break
		if (typeof modelId !== 'string' || modelId.trim().length === 0) continue
		if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
		const normalized: any = {
			requests: countOf(entry.requests),
			failures: countOf(entry.failures),
			input: countOf(entry.input),
			output: countOf(entry.output),
			cacheRead: countOf(entry.cacheRead),
			cacheWrite: countOf(entry.cacheWrite),
		}
		if (entry.reasoning !== undefined) normalized.reasoning = countOf(entry.reasoning)
		if (entry.lastUsedAt !== undefined) normalized.lastUsedAt = countOf(entry.lastUsedAt)
		Object.defineProperty(models, modelId, { value: normalized, enumerable: true, configurable: true, writable: true })
		kept += 1
	}
	return models
}

/**
 * One account's day buckets, defaulted field by field. Keys that are not
 * `YYYY-MM-DD` and buckets that are not objects are dropped, so the chart
 * and the "today" sums never see a malformed date.
 * @param raw - the `days` value of one account.
 * @returns {Object<string, {requests:number, failures:number, input:number, output:number, cacheRead:number, cacheWrite:number}>}
 */
export function normalizeUsageDays(raw: any) {
	const days: Record<string, any> = {}
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return days
	for (const [key, bucket] of Object.entries(raw as Record<string, any>)) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue
		if (bucket === null || typeof bucket !== 'object' || Array.isArray(bucket)) continue
		const normalizedBucket: any = {
			requests: countOf(bucket.requests),
			failures: countOf(bucket.failures),
			input: countOf(bucket.input),
			output: countOf(bucket.output),
			cacheRead: countOf(bucket.cacheRead),
			cacheWrite: countOf(bucket.cacheWrite),
		}
		if (bucket.models !== null && typeof bucket.models === 'object' && !Array.isArray(bucket.models) && Object.keys(bucket.models).length > 0) {
			normalizedBucket.models = normalizeUsageModels(bucket.models)
		}
		days[key] = normalizedBucket
	}
	return days
}

/** One account row of the snapshot, with every metric defaulted. */
export function normalizeUsageAccount(raw: any) {
	if (raw === null || typeof raw !== 'object') return undefined
	const ref = asString(raw.ref)
	const providerId = asString(raw.providerId)
	if (ref === undefined || ref.length === 0) return undefined
	if (providerId === undefined || providerId.length === 0) return undefined
	const lastUsedAt = countOf(raw.lastUsedAt)
	const lastError = raw.lastError !== null && typeof raw.lastError === 'object'
		? { code: asString(raw.lastError.code) ?? '', at: countOf(raw.lastError.at) }
		: undefined
	return {
		providerId,
		providerName: asString(raw.providerName) ?? providerId,
		ref,
		label: asString(raw.label) ?? ref,
		active: raw.active === true,
		requests: countOf(raw.requests),
		failures: countOf(raw.failures),
		switches: countOf(raw.switches),
		input: countOf(raw.input),
		output: countOf(raw.output),
		cacheRead: countOf(raw.cacheRead),
		cacheWrite: countOf(raw.cacheWrite),
		reasoning: countOf(raw.reasoning),
		lastUsedAt: lastUsedAt > 0 ? lastUsedAt : undefined,
		lastError,
		days: normalizeUsageDays(raw.days),
		models: normalizeUsageModels(raw.models),
	}
}

/**
 * One quota meter of a balance entry: the percentage the page draws as a
 * bar, plus the dollars and the reset time it can also show. The percentage
 * may be absent on the wire, so it is derived from the dollar pair; a meter
 * carrying neither is dropped rather than drawn as an empty, meaningless bar.
 * @param raw - one `meters[]` entry of the Host's wire shape.
 * @returns {object|undefined} a normalized meter, or undefined.
 */
export function normalizeUsageMeter(raw: any) {
	if (raw === null || typeof raw !== 'object') return undefined
	const id = asString(raw.id)
	const modelQuota = id?.startsWith('gemini:') === true
	const agentQuota = id?.startsWith('google:') === true
	if (id === undefined || (!modelQuota && !agentQuota && !Object.hasOwn(GAUGE_LABEL_KEYS, id))) return undefined
	const usedUSD = finiteNumber(raw.usedUSD)
	const limitUSD = finiteNumber(raw.limitUSD)
	const reported = finiteNumber(raw.percent)
	const derived = usedUSD === undefined || limitUSD === undefined || limitUSD <= 0 ? undefined : (usedUSD / limitUSD) * 100
	const percent = reported ?? derived
	if (percent === undefined) return undefined
	const label = asString(raw.label)
	return {
		id,
		...((modelQuota || agentQuota) && label !== undefined ? { label: label.slice(0, 120) } : {}),
		percent: Math.min(100, Math.max(0, percent)),
		usedUSD,
		limitUSD,
		resetsAt: asString(raw.resetsAt) ?? '',
		status: asString(raw.status) ?? '',
	}
}

/** One provider's balance probe result: fields, meters, when it was fetched, or its error. */
export function normalizeUsageBalance(raw: any) {
	if (raw === null || typeof raw !== 'object') return undefined
	const ok = raw.ok === true
	const stale = !ok && raw.stale === true
	const fields = Array.isArray(raw.fields)
		? raw.fields
			.filter((field: any) => field !== null && typeof field === 'object')
			.slice(0, 12)
			.map((field: any) => ({ key: asString(field.key) ?? '', value: asString(field.value) ?? '' }))
			.filter((field: any) => field.key.length > 0)
		: []
	// A failed refresh may carry the last good reading marked stale; keep
	// drawing those meters while the availability icon reports the warning.
	const meters = (ok || stale) && Array.isArray(raw.meters)
		? raw.meters
			.map(normalizeUsageMeter)
			.filter((meter: any) => meter !== undefined)
			.sort((left: any, right: any) => {
				const rank = (id: any) => GAUGE_IDS.indexOf(id) < 0 ? GAUGE_IDS.length : GAUGE_IDS.indexOf(id)
				return rank(left.id) - rank(right.id)
			})
			.slice(0, 8)
		: []
	return {
		kind: asString(raw.kind) ?? '',
		ok,
		stale,
		fetchedAt: countOf(raw.fetchedAt),
		lastOkAt: countOf(raw.lastOkAt),
		fields,
		meters,
	}
}

/** One provider row of the snapshot. */
export function normalizeUsageProvider(raw: any) {
	if (raw === null || typeof raw !== 'object') return undefined
	const id = asString(raw.id)
	if (id === undefined || id.length === 0) return undefined
	return {
		id,
		name: asString(raw.name) ?? id,
		catalog: raw.catalog === true,
		balanceKind: asString(raw.balanceKind) ?? '',
		activeRef: asString(raw.activeRef) ?? '',
	}
}

/**
 * The whole snapshot: providers, accounts, balances, and its own update time.
 * Any array or object may be missing and reads as empty, and a balance entry
 * keyed by a route the page does not show simply never gets looked up.
 * @param raw - the JSON body the Host answered with.
 * @returns {object} a normalized snapshot.
 */
export function normalizeUsageSnapshot(raw: any) {
	const value = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
	const providers = Array.isArray(value.providers)
		? value.providers.map(normalizeUsageProvider).filter((provider: any) => provider !== undefined)
		: []
	const accounts = Array.isArray(value.accounts)
		? value.accounts.map(normalizeUsageAccount).filter((account: any) => account !== undefined)
		: []
	const balances: Record<string, any> = {}
	if (value.balances !== null && typeof value.balances === 'object' && !Array.isArray(value.balances)) {
		for (const [rawKey, entry] of Object.entries(value.balances)) {
			const balance = normalizeUsageBalance(entry)
			if (balance === undefined) continue
			// The wire contract keys a balance `<providerId>::<ref>`; a Host that
			// serves its ledger keys verbatim separates them with a NUL byte
			// instead, so both spellings resolve to the same lookup below.
			balances[rawKey.replace('\u0000', '::')] = balance
		}
	}
	return { updatedAt: countOf(value.updatedAt), providers, accounts, balances }
}

/** The balance entry of one provider's active account, keyed as the snapshot normalizes it. */
export function usageBalanceOf(data: any, providerId: any, ref: any) {
	return ref.length === 0 ? undefined : data.balances[`${providerId}::${ref}`]
}

/**
 * Group providers with their accounts, then sort groups by display name.
 * An account whose provider row is missing (an older Host, or a route added
 * mid-request) gets a group of its own instead of disappearing from the page.
 * @param data - a normalized snapshot.
 * @returns {Array<object>} one entry per provider, each carrying `accounts`.
 */
export function usageGroups(data: any) {
	const groups = []
	const byId = new Map()
	for (const provider of data.providers) {
		const group = { id: provider.id, name: provider.name, catalog: provider.catalog, activeRef: provider.activeRef, accounts: [] }
		byId.set(group.id, group)
		groups.push(group)
	}
	for (const account of data.accounts) {
		let group = byId.get(account.providerId)
		if (group === undefined) {
			group = { id: account.providerId, name: account.providerName, catalog: false, activeRef: '', accounts: [] }
			byId.set(group.id, group)
			groups.push(group)
		}
		group.accounts.push(account)
		if (group.activeRef.length === 0 && account.active) group.activeRef = account.ref
		// A provider row that never named itself takes the account's own name.
		if (group.name === group.id && account.providerName !== account.providerId) group.name = account.providerName
	}
	return groups.sort(compareProviderNames)
}

/**
 * Today's requests, tokens (input + output), and failures, summed across
 * every managed account. Only day buckets count: an account's lifetime
 * totals are not today's numbers.
 * @param accounts - every normalized account row.
 * @param at - the moment "today" is measured from.
 */
export function usageTotals(accounts: any, at: any) {
	const key = dayKey(at)
	const totals = { requests: 0, tokens: 0, failures: 0 }
	for (const account of accounts) {
		const bucket = account.days[key]
		if (bucket === undefined) continue
		totals.requests += bucket.requests
		totals.tokens += bucket.input + bucket.output
		totals.failures += bucket.failures
	}
	return totals
}

/** Tokens (input + output) one account used over the trailing `days` days. */
export function recentTokens(account: any, at: any, days: any = RECENT_DAYS) {
	let tokens = 0
	for (let offset = 0; offset < days; offset += 1) {
		const bucket = account.days[dayKeyBefore(at, offset)]
		if (bucket !== undefined) tokens += bucket.input + bucket.output
	}
	return tokens
}

/** One bucket per chart day, oldest first, with the date the bar stands for. */
export function chartBuckets(account: any, at: any, days: any = CHART_DAYS) {
	const buckets = []
	for (let offset = days - 1; offset >= 0; offset -= 1) {
		const date = dayKeyBefore(at, offset)
		const bucket = account.days[date]
		buckets.push({ date, tokens: bucket === undefined ? 0 : bucket.input + bucket.output })
	}
	return buckets
}

/** The localized label of one balance field key; an unknown key stays verbatim. */
export function balanceFieldLabel(t: any, key: any) {
	const fieldKeys = BALANCE_FIELD_KEYS as Record<string, string>
	return Object.hasOwn(fieldKeys, key) ? t(fieldKeys[key]) : key
}

/** A balance value: an epoch or ISO timestamp of a date-like key becomes local time. */
export function balanceFieldValue(key: any, value: any) {
	const dateLike = key === 'resetAt' || key === 'expiresAt' || /Reset$/.test(key)
	if (dateLike && /^\d{12,}$/.test(value)) {
		const formatted = formatDateTime(Number(value))
		if (formatted.length > 0) return formatted
	}
	if (dateLike && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
		const parsed = Date.parse(value)
		if (Number.isFinite(parsed)) {
			const formatted = formatDateTime(parsed)
			if (formatted.length > 0) return formatted
		}
	}
	return value
}

/** Whether any balance probe in this snapshot failed, for the transient status line. */
export function hasBalanceErrors(data: any) {
	if (data === null || data === undefined) return undefined
	for (const balance of Object.values(data.balances) as any[]) {
		if (balance.ok !== true) return true
	}
	return undefined
}

/**
 * One inline message for a failed route call: the store classifies, the page
 * localizes. Never throws, whatever the store recorded.
 * @param t - the page's locale reader.
 * @param error - the store's classified error.
 * @returns {string} the text of the error line.
 */
export function usageErrorText(t: any, error: any) {
	if (error === null || error === undefined) return ''
	if (error.kind === 'http') return copy(t('usageHttpError'), { status: error.status })
	if (error.kind === 'network') return copy(t('usageNetworkError'), { message: error.message === undefined ? '' : error.message })
	return t('usageInvalidBody')
}
