/** A model-specific Gemini quota keeps its upstream label; fixed windows use localized names. */
import { PeriodGlyph } from '../../assets/glyphs.tsx'
import { GAUGE_LABEL_KEYS, GAUGE_TONE_CLASS } from '../../constants.ts'
import { cx, gaugeResetText, gaugeTone, meterDollars } from '../../lib/format.ts'
import { h } from '../../lib/react-env.ts'
export function gaugeLabel(t: any, meter: any) {
	const googleKeys: Record<string, string> = {
		'google:gemini:weekly': 'gaugeGoogleGeminiWeekly',
		'google:gemini:fiveHour': 'gaugeGoogleGeminiFiveHour',
		'google:thirdparty:weekly': 'gaugeGoogleThirdPartyWeekly',
		'google:thirdparty:fiveHour': 'gaugeGoogleThirdPartyFiveHour',
	}
	const googleKey = googleKeys[meter.id]
	if (googleKey !== undefined) return t(googleKey)
	const labelKeys = GAUGE_LABEL_KEYS as Record<string, string>
	return typeof meter.label === 'string' && meter.label.length > 0 ? meter.label : t(labelKeys[meter.id])
}

/** One quota window as a compact inline meter (period icon + tone-filled bar). */
export function CompactMeter({ t, meter }: any) {
	const percent = Math.round(meter.percent)
	const dollars = meterDollars(meter)
	return h('span', { className: 'pu-meter' },
		h('span', { className: 'pu-meterTag' }, h(PeriodGlyph, { kind: meter.id })),
		h('span', {
			className: 'pu-track',
			role: 'progressbar',
			'aria-valuemin': '0',
			'aria-valuemax': '100',
			'aria-valuenow': String(percent),
			'aria-label': gaugeLabel(t, meter),
			'aria-valuetext': dollars === undefined ? percent + '%' : percent + '% · ' + dollars,
		},
			h('span', {
				className: cx('pu-fill', GAUGE_TONE_CLASS[gaugeTone(meter.percent, meter.status)]),
				style: { width: percent + '%' },
			})))
}

/**
 * The right side of the quota row: a rate-limited window takes priority;
 * otherwise show the countdown to the next window reset. Percent remains
 * on the native progressbar's aria-valuenow and the full dollars/reset
 * tooltips, leaving this side for the one status worth acting on.
 */
export function quotaSummary(t: any, meters: any) {
	const limited = meters.filter((meter: any) => meter.status === 'rate-limited' || meter.percent >= 100)
	if (limited.length > 0) {
		return {
			tone: 'danger',
			icon: 'warning',
			text: t('gaugeRateLimited'),
		}
	}
	const resets = meters
		.map((meter: any) => ({ meter, at: Date.parse(meter.resetsAt), text: gaugeResetText(t, meter.resetsAt) }))
		.filter((reset: any) => Number.isFinite(reset.at) && reset.text !== undefined)
		.sort((left: any, right: any) => left.at - right.at)
	if (resets.length === 0) return undefined
	const next = resets[0]
	return {
		tone: 'neutral',
		icon: 'clock',
		text: next.text,
	}
}
