// Usage aggregation for the selectable window (today / 7d / all). Pure by
// design: Node imports this module directly in unit tests. Token totals follow
// the DISJOINT contract: `input` = uncached input + cacheRead + cacheWrite, so
// cached prompt tokens are counted once and `tokens` = input + output.
import { dayKey, dayKeyBefore } from '../lib/format.ts'
import type { UsageAccount, UsageDayBucket, UsageModelCounters, UsageWindowId } from '../types.ts'

/** Rows shown before the remaining model rows collapse into one summary line. */
export const USAGE_MODEL_ROWS_VISIBLE = 6

export interface UsageTotals {
	input: number
	uncachedInput: number
	output: number
	tokens: number
	requests: number
	failures: number
	cacheRead: number
	cacheWrite: number
}

export interface UsageModelRow extends UsageTotals {
	model: string
}

export function usageCounter(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function usageTokenCount(value: unknown): number {
	return Math.max(0, Math.trunc(usageCounter(value)))
}

/** Disjoint token totals of one day bucket (or any `{input, output, cache*}` shape). */
export function usageDayTotals(bucket: Partial<UsageDayBucket> | null | undefined): UsageTotals {
	const uncachedInput = usageTokenCount(bucket?.input)
	const output = usageTokenCount(bucket?.output)
	const cacheRead = usageTokenCount(bucket?.cacheRead)
	const cacheWrite = usageTokenCount(bucket?.cacheWrite)
	const input = uncachedInput + cacheRead + cacheWrite
	return {
		input,
		uncachedInput,
		output,
		tokens: input + output,
		requests: usageCounter(bucket?.requests),
		failures: usageCounter(bucket?.failures),
		cacheRead,
		cacheWrite,
	}
}

function normalizeWindow(windowId: unknown): UsageWindowId {
	return windowId === '7d' || windowId === 'all' ? windowId : 'today'
}

/**
 * One account's usage over a selectable window. Token totals and request
 * counters always come from the same buckets, so they cannot disagree.
 */
export function accountUsageForWindow(account: Partial<UsageAccount> | null | undefined, at: number, windowId: unknown): UsageTotals {
	const selected = normalizeWindow(windowId)
	if (selected === 'all') {
		const uncachedInput = usageTokenCount(account?.input)
		const output = usageTokenCount(account?.output)
		const cacheRead = usageTokenCount(account?.cacheRead)
		const cacheWrite = usageTokenCount(account?.cacheWrite)
		const input = uncachedInput + cacheRead + cacheWrite
		return {
			input,
			uncachedInput,
			output,
			tokens: input + output,
			requests: usageCounter(account?.requests),
			failures: usageCounter(account?.failures),
			cacheRead,
			cacheWrite,
		}
	}
	const days: Record<string, UsageDayBucket> = account?.days !== null && typeof account?.days === 'object' ? account.days : {}
	if (selected === 'today') return usageDayTotals(days[dayKey(at)])
	let uncachedInput = 0
	let output = 0
	let requests = 0
	let failures = 0
	let cacheRead = 0
	let cacheWrite = 0
	for (let offset = 0; offset < 7; offset += 1) {
		const totals = usageDayTotals(days[dayKeyBefore(at, offset)])
		uncachedInput += totals.uncachedInput
		output += totals.output
		requests += totals.requests
		failures += totals.failures
		cacheRead += totals.cacheRead
		cacheWrite += totals.cacheWrite
	}
	const input = uncachedInput + cacheRead + cacheWrite
	return { input, uncachedInput, output, tokens: input + output, requests, failures, cacheRead, cacheWrite }
}

/**
 * Per-model usage over the selected window, computed with the same disjoint
 * token contract as {@link accountUsageForWindow}. Rows sort by tokens, then
 * requests, then model id; all-zero rows are dropped.
 */
export function accountModelsForWindow(account: Partial<UsageAccount> | null | undefined, at: number, windowId: unknown): UsageModelRow[] {
	const selected = normalizeWindow(windowId)
	const sources: Array<Record<string, UsageModelCounters> | undefined> = []
	if (selected === 'all') {
		sources.push(account?.models)
	} else {
		const days: Record<string, UsageDayBucket> | undefined = account?.days !== null && typeof account?.days === 'object' ? account.days : undefined
		if (selected === 'today') {
			sources.push(days?.[dayKey(at)]?.models)
		} else {
			for (let offset = 0; offset < 7; offset += 1) {
				sources.push(days?.[dayKeyBefore(at, offset)]?.models)
			}
		}
	}
	const totalsByModel = new Map<string, { uncachedInput: number; output: number; cacheRead: number; cacheWrite: number; requests: number; failures: number }>()
	for (const models of sources) {
		if (models === null || typeof models !== 'object' || Array.isArray(models)) continue
		for (const [model, entry] of Object.entries(models)) {
			if (typeof model !== 'string' || model.trim().length === 0) continue
			if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
			let totals = totalsByModel.get(model)
			if (totals === undefined) {
				totals = { uncachedInput: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, failures: 0 }
				totalsByModel.set(model, totals)
			}
			totals.uncachedInput += usageTokenCount(entry.input)
			totals.output += usageTokenCount(entry.output)
			totals.cacheRead += usageTokenCount(entry.cacheRead)
			totals.cacheWrite += usageTokenCount(entry.cacheWrite)
			totals.requests += usageCounter(entry.requests)
			totals.failures += usageCounter(entry.failures)
		}
	}
	const rows: UsageModelRow[] = []
	for (const [model, totals] of totalsByModel.entries()) {
		const input = totals.uncachedInput + totals.cacheRead + totals.cacheWrite
		const tokens = input + totals.output
		if (tokens === 0 && totals.requests === 0 && totals.failures === 0) continue
		rows.push({
			model,
			input,
			uncachedInput: totals.uncachedInput,
			output: totals.output,
			tokens,
			requests: totals.requests,
			failures: totals.failures,
			cacheRead: totals.cacheRead,
			cacheWrite: totals.cacheWrite,
		})
	}
	rows.sort((left: any, right: any) => right.tokens - left.tokens || right.requests - left.requests || (left.model < right.model ? -1 : left.model > right.model ? 1 : 0))
	return rows
}

/**
 * Split sorted model rows into the visible top rows and the folded remainder.
 * CompactRow shows the first {@link USAGE_MODEL_ROWS_VISIBLE} rows and folds
 * every later row into one summary row.
 */
export function partitionModelRows(rows: readonly UsageModelRow[], limit: number = USAGE_MODEL_ROWS_VISIBLE): { visible: UsageModelRow[]; rest: UsageModelRow[] } {
	const bound = Math.max(0, Math.trunc(limit))
	return { visible: rows.slice(0, bound), rest: rows.slice(bound) }
}
