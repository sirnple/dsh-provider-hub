// Formatting and value-coercion helpers shared by the whole client bundle.
// This module is intentionally free of React, DOM and other client-module
// imports so Node can import it directly for unit tests.
import type { Translator } from '../types.ts'

/** Compose class names, dropping falsy entries. */
export function cx(...values: unknown[]): string {
	return values.filter((value: any): value is string => typeof value === 'string' && value.length > 0).join(' ')
}

/** A string or undefined, for values read out of untyped settings JSON. */
export function asString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined
}

/** A positive integer or undefined. */
export function positiveInteger(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** The message of a thrown value, as text a Host error card may show. */
export function messageOf(error: unknown): string {
	if (error instanceof Error && error.message.length > 0) return error.message
	return String(error)
}

/** Fill `{placeholder}` slots in an already-translated template. */
export function copy(template: unknown, values: Record<string, unknown>): string {
	return String(template).replace(/\{(\w+)\}/g, (match: any, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : match))
}

/** Compact context-window label: 128000/131072 → 128K, 262144 → 256K, 1000000 → 1M. */
export function formatContextK(value: unknown): string | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
	if (value >= 1_000_000) {
		const binaryM = value / 1_048_576
		if (Math.abs(binaryM * 2 - Math.round(binaryM * 2)) < 0.02) return `${Number(binaryM.toFixed(1))}M`
		return `${Number((value / 1_000_000).toFixed(1))}M`
	}
	const decimalK = value / 1000
	if (Math.abs(decimalK - Math.round(decimalK)) < 0.05) return `${Math.round(decimalK)}K`
	const binaryK = value / 1024
	if (Math.abs(binaryK - Math.round(binaryK)) < 0.05) return `${Math.round(binaryK)}K`
	return `${Math.round(decimalK)}K`
}

/** Reused formatters: built on first use and then shared by every cell. */
export let countFormatter: Intl.NumberFormat | undefined
export let tokenFormatter: Intl.NumberFormat | undefined
export let dateFormatter: Intl.DateTimeFormat | undefined

/**
 * A non-negative whole number from an untrusted value. Every count and
 * timestamp arriving from the Host passes through here before the page does
 * arithmetic on it, so a missing or malformed field reads as 0.
 */
export function countOf(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

/** A finite number from an untrusted value, or undefined (dollars, percentages). */
export function finiteNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * The local calendar day (`YYYY-MM-DD`) of one timestamp. The Host buckets
 * usage by this same local day, so both sides agree on what "today" means.
 */
export function dayKey(at: number): string {
	const date = new Date(at)
	const month = String(date.getMonth() + 1).padStart(2, '0')
	const day = String(date.getDate()).padStart(2, '0')
	return `${date.getFullYear()}-${month}-${day}`
}

/** The local day `offset` days before `at`; `0` is today. */
export function dayKeyBefore(at: number, offset: number): string {
	const date = new Date(at)
	date.setDate(date.getDate() - offset)
	return dayKey(date.getTime())
}

/** A grouped integer (`12,345`). */
export function formatCount(value: number): string {
	countFormatter ??= new Intl.NumberFormat(undefined)
	return countFormatter.format(value)
}

/** A token count: exact below ten thousand, compact above (`12.3K`). */
export function formatTokens(value: number): string {
	if (value < 10_000) return formatCount(value)
	tokenFormatter ??= new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
	return tokenFormatter.format(value)
}

/** Keep compact units out of the major-total weight so every 万/K/M glyph matches. */
export function splitMetricUnit(value: string): { number: string; unit: string } {
	const match = /^([\d.,\s]*)(.*)$/u.exec(value)!
	return { number: match[1], unit: match[2] }
}

/** A local date and time for a tooltip; empty when the value is not a timestamp. */
export function formatDateTime(at: unknown): string {
	if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return ''
	dateFormatter ??= new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
	return dateFormatter.format(at)
}

/** Render a stored ISO instant in the browser's local time zone; unreadable text stays verbatim. */
export function localDateTimeText(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length === 0) return undefined
	const at = Date.parse(value)
	return Number.isFinite(at) ? formatDateTime(at) || value : value
}

/**
 * How long ago a moment was, in the page's own words (`just now`, `3 min ago`).
 * `undefined` or `0` reads as "never".
 */
export function relativeTime(t: Translator, at: unknown): string {
	if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return t('never')
	const elapsed = Date.now() - at
	if (elapsed < 45_000) return t('justNow')
	const minutes = Math.round(elapsed / 60_000)
	if (minutes < 60) return copy(t('minutesAgo'), { n: minutes })
	const hours = Math.round(elapsed / 3_600_000)
	if (hours < 24) return copy(t('hoursAgo'), { n: hours })
	return copy(t('daysAgo'), { n: Math.round(elapsed / 86_400_000) })
}

/**
 * How long until a quota window resets, as a short localized countdown
 * (`resets in 2 h`, `2 小时后重置`), or the "due" phrase once that moment has
 * passed. A missing or unreadable timestamp yields no countdown at all.
 */
export function gaugeResetText(t: Translator, resetsAt: unknown): string | undefined {
	if (typeof resetsAt !== 'string' || resetsAt.length === 0) return undefined
	const at = Date.parse(resetsAt)
	if (!Number.isFinite(at)) return undefined
	const delta = at - Date.now()
	if (delta <= 0) return t('gaugeResetsDue')
	const minutes = Math.round(delta / 60_000)
	if (minutes < 60) return copy(t('gaugeResetsIn'), { when: copy(t('untilMinutes'), { n: Math.max(1, minutes) }) })
	const hours = Math.round(delta / 3_600_000)
	if (hours < 24) return copy(t('gaugeResetsIn'), { when: copy(t('untilHours'), { n: hours }) })
	return copy(t('gaugeResetsIn'), { when: copy(t('untilDays'), { n: Math.round(delta / 86_400_000) }) })
}

/** A dollar amount with two decimals (`$12.30`); undefined when there is no number. */
export function dollarText(value: unknown): string | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? `$${value.toFixed(2)}` : undefined
}

/** The `$used / $limit` pair of one meter, when it carries both dollar amounts. */
export function meterDollars(meter: any): string | undefined {
	const used = dollarText(meter.usedUSD)
	const limit = dollarText(meter.limitUSD)
	return used === undefined || limit === undefined ? undefined : `${used} / ${limit}`
}

/**
 * Quota facts stay on intentional lines inside the narrow theme HoverCard:
 * usage, countdown, throttled state and local reset time never break in the middle
 * of an amount, date or time.
 */
export function meterDetailSegments(t: Translator, meter: any): string[] {
	const usage = [Math.round(meter.percent) + '%', meterDollars(meter)].filter((part: any) => part !== undefined).join(' · ')
	return [
		usage,
		gaugeResetText(t, meter.resetsAt),
		meter.status === 'rate-limited' ? t('gaugeRateLimited') : undefined,
		localDateTimeText(meter.resetsAt),
	].filter((part: any): part is string => part !== undefined && part !== '')
}

/**
 * The visual tone of one gauge: danger when the provider throttled that
 * window or it is nearly used up, warning from 70 %, and the healthy tone
 * below that. The colors are stylesheet tokens; this only names the tone.
 */
export function gaugeTone(percent: number, status?: string): 'ok' | 'warn' | 'danger' {
	if (status === 'rate-limited' || percent >= 90) return 'danger'
	return percent >= 70 ? 'warn' : 'ok'
}
