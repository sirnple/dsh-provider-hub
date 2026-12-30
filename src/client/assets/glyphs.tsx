/** Refresh glyph shared by the balance action and retry control. */
import { h } from '../lib/react-env.ts'
export function RefreshGlyph() {
	return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true' },
		h('path', {
			d: 'M13 8a5 5 0 1 1-1.46-3.54M13 2.8v3.2H9.8',
			fill: 'none',
			stroke: 'currentColor',
			strokeWidth: 1.3,
			strokeLinecap: 'round',
			strokeLinejoin: 'round',
		}))
}

/** Outline status glyphs sized like the host panel's 16px row icons. */
export function StatusGlyph({ tone }: any) {
	if (tone === 'ok') {
		return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
			h('circle', { cx: 8, cy: 8, r: 6.25, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
			h('path', { d: 'm5.2 8.2 1.9 1.9 3.7-4.1', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round' }))
	}
	if (tone === 'info') {
		return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
			h('circle', { cx: 8, cy: 8, r: 6.25, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
			h('path', { d: 'M8 7.2v3.4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round' }),
			h('circle', { cx: 8, cy: 5.2, r: 0.7, fill: 'currentColor' }))
	}
	return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
		h('path', {
			d: 'M7.13 2.77a1 1 0 0 1 1.74 0l5.1 9.02a1 1 0 0 1-.87 1.5H2.9a1 1 0 0 1-.87-1.5z',
			fill: 'none',
			stroke: 'currentColor',
			strokeWidth: 1.2,
			strokeLinejoin: 'round',
		}),
		h('path', { d: 'M8 5.9v3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round' }),
		h('circle', { cx: 8, cy: 11.5, r: 0.72, fill: 'currentColor' }))
}

/** Status glyph; its localized label stays available to assistive technology. */
export function UsageTip({ tone = 'error', label, children }: any) {
	return h('span', {
		className: 'pu-statusIcon',
		'data-tone': tone,
		tabIndex: 0,
		role: 'img',
		'aria-label': label,
	}, children ?? h(StatusGlyph, { tone }))
}

/** Native `user-outline` regular artwork: one account in the row gutter. */
export function AccountGlyph() {
	return h('svg', {
		viewBox: '0 0 16 16',
		width: 16,
		height: 16,
		'aria-hidden': 'true',
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 1,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	},
	h('circle', { cx: 8, cy: 4.5, r: 2.75 }),
	h('path', { d: 'M1.5 14C1.5 10.75 4.75 9.5 8 9.5C11.25 9.5 14.5 10.75 14.5 14' }))
}

/** Native chevron-down-outline disclosure glyph; CSS rotates it when collapsed. */
export function DisclosureGlyph() {
	return h('svg', {
		viewBox: '1 1 14 14',
		width: 14,
		height: 14,
		'aria-hidden': 'true',
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 1.35,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	}, h('path', {
		d: 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6',
		vectorEffect: 'non-scaling-stroke',
	}))
}

export function PeriodGlyph({ kind }: any) {
	const base = {
		viewBox: '0 0 16 16',
		width: 12,
		height: 12,
		'aria-hidden': 'true',
		fill: 'none',
		stroke: 'currentColor',
		strokeWidth: 1,
		strokeLinecap: 'round',
		strokeLinejoin: 'round',
	}
	const period = typeof kind === 'string' && kind.includes(':') ? kind.slice(kind.lastIndexOf(':') + 1) : kind
	if (kind === 'clock' || period === 'fiveHour') {
		return h('svg', base,
			h('circle', { cx: 8, cy: 8, r: 6.5, vectorEffect: 'non-scaling-stroke' }),
			h('path', { d: 'M8 4V8.5L11 10', vectorEffect: 'non-scaling-stroke' }))
	}
	if (kind === 'credits') {
		return h('svg', base,
			h('path', { d: 'M3.4041 13.096C2.49514 12.187 1.87614 11.0288 1.62537 9.76798C1.37459 8.50716 1.50331 7.20028 1.99525 6.01261C2.48719 4.82494 3.32025 3.80981 4.3891 3.09557C5.45795 2.38134 6.71458 2.00008 8.0001 2C9.28563 2.00008 10.5423 2.38134 11.6111 3.09557C12.68 3.80981 13.513 4.82494 14.005 6.01261C14.4969 7.20028 14.6256 8.50716 14.3748 9.76798C14.1241 11.0288 13.5051 12.187 12.5961 13.096', vectorEffect: 'non-scaling-stroke' }),
			h('path', { d: 'M8 8.49994L11.6114 4.88855', vectorEffect: 'non-scaling-stroke' }),
			h('circle', { cx: 8, cy: 8.5, r: 1.25, fill: 'currentColor', stroke: 'none' }))
	}
	const calendar = [
		h('rect', { key: 'frame', x: 2.25, y: 3.25, width: 11.5, height: 10.5, rx: 1.75, vectorEffect: 'non-scaling-stroke' }),
		h('path', { key: 'header', d: 'M2.25 6.5h11.5', vectorEffect: 'non-scaling-stroke' }),
		h('path', { key: 'rings', d: 'M5.25 1.75v2.5M10.75 1.75v2.5', vectorEffect: 'non-scaling-stroke' }),
	]
	if (period === 'weekly') {
		return h('svg', base, calendar,
			h('path', { key: 'week', d: 'M5.1 10.1h5.8', strokeWidth: 1.4, vectorEffect: 'non-scaling-stroke' }))
	}
	if (period === 'monthly') {
		return h('svg', base, calendar,
			[8.95, 11.6].flatMap((y: any) => [5.35, 8, 10.65].map((x: any) =>
				h('circle', { key: `date-${x}-${y}`, cx: x, cy: y, r: 0.68, fill: 'currentColor', stroke: 'none' }))))
	}
	return h('svg', base,
		h('circle', { cx: 8, cy: 8, r: 6.5, vectorEffect: 'non-scaling-stroke' }),
		h('path', { d: 'M8 4V8.5L11 10', vectorEffect: 'non-scaling-stroke' }))
}

/**
 * Native conversation icon geometry for usage: the 16px panel database for
 * total tokens, its paper plane for requests, simple up/down arrows for the
 * input/output split, a circled cross for failures and the clock for age.
 */
export function MetricGlyph({ kind }: any) {
	const glyphs: Record<string, { viewBox?: string; strokeWidth: number; paths: string[] }> = {
		tokens: {
			strokeWidth: 1.15,
			paths: [
				'M13.1967 5.1869C13.7232 4.77378 14.0003 4.30517 14.0001 3.82819C14.0003 3.3512 13.7232 2.88259 13.1967 2.46947C12.6702 2.05635 11.9128 1.71328 11.0006 1.47475C10.0885 1.23621 9.05371 1.11062 8.00039 1.1106C6.94707 1.11057 5.9123 1.23612 5.00009 1.47461C4.08742 1.71301 3.32948 2.05604 2.80249 2.46919C2.2755 2.88235 1.99805 3.35106 1.99805 3.82819C1.99805 4.30531 2.2755 4.77402 2.80249 5.18718C3.32948 5.60033 4.08742 5.94336 5.00009 6.18176C5.9123 6.42025 6.94707 6.5458 8.00039 6.54578C9.05371 6.54575 10.0885 6.42016 11.0006 6.18163C11.9128 5.94309 12.6702 5.60002 13.1967 5.1869Z',
				'M2 3.80371V11.7848',
				'M14 3.80371V11.7848',
				'M2 7.81396C2 8.60524 2.63214 9.36411 3.75736 9.92363C4.88258 10.4832 6.4087 10.7975 8 10.7975C9.5913 10.7975 11.1174 10.4832 12.2426 9.92363C13.3679 9.36411 14 8.60524 14 7.81396',
				'M2 11.7847C2 12.6081 2.63214 13.3977 3.75736 13.98C4.88258 14.5622 6.4087 14.8893 8 14.8893C9.5913 14.8893 11.1174 14.5622 12.2426 13.98C13.3679 13.3977 14 12.6081 14 11.7847',
			],
		},
		input: { strokeWidth: 1.45, paths: ['M8 13V3.25M4.25 7 8 3.25 11.75 7'] },
		output: { strokeWidth: 1.45, paths: ['M8 3V12.75M4.25 9 8 12.75 11.75 9'] },
		requests: {
			viewBox: '0 .5 15 15',
			strokeWidth: 1.15,
			paths: [
				'M4.74024 9.11029L1.82882 7.79865C1.75022 7.76323 1.75026 7.65161 1.82889 7.61626L12.9665 2.60943C13.0354 2.57846 13.1125 2.63213 13.1073 2.70749L12.3914 13.1388C12.3864 13.2117 12.3073 13.2548 12.2433 13.2194L6.12677 9.83657',
				'M8.44336 11.0825L6.2832 13.2843C6.22048 13.3482 6.11182 13.3038 6.11182 13.2143V9.86772C6.11182 9.84165 6.122 9.8166 6.1402 9.79793L12.972 2.78748',
			],
		},
		failures: { strokeWidth: 1.35, paths: ['M13.4 8a5.4 5.4 0 1 1-10.8 0 5.4 5.4 0 0 1 10.8 0Z', 'm6.1 6.1 3.8 3.8m0-3.8-3.8 3.8'] },
		clock: { strokeWidth: 1.3, paths: ['M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Z', 'M8 4.9V8l2.2 1.4'] },
	}
	const glyph = glyphs[kind] ?? glyphs.clock
	return h('svg', { viewBox: glyph.viewBox ?? '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', strokeWidth: glyph.strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round' },
		glyph.paths.map((d: any, index: any) => h('path', { key: index, d })))
}
