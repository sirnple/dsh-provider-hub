/**
 * 14 tiny bars of the account's daily tokens. No axes or labels: the accessible
 * name carries the window total, so the sparkline is a shape, not a chart page.
 */
import { copy, dayKeyBefore, formatTokens } from '../../lib/format.ts'
import { h } from '../../lib/react-env.ts'
import { usageDayTotals } from '../../stores/usage-aggregation.ts'
export function CompactSpark({ t, account, at }: any) {
	const values = []
	let total = 0
	for (let offset = 13; offset >= 0; offset -= 1) {
		const bucket = account.days[dayKeyBefore(at, offset)]
		const value = usageDayTotals(bucket).tokens
		values.push(value)
		total += value
	}
	const peak = Math.max(...values, 1)
	const label = copy(t('sparkLabel'), { tokens: formatTokens(total) })
	return h('svg', { className: 'pu-spark', viewBox: '0 0 56 16', role: 'img', 'aria-label': label },
		values.map((value: any, index: any) => {
			const height = value === 0 ? 1 : Math.max(2, Math.round((value / peak) * 14))
			return h('rect', {
				key: index,
				x: index * 4,
				y: 14 - height,
				width: 3,
				height,
				className: value === 0 ? 'pu-sparkEmpty' : 'pu-sparkBar',
			})
		}))
}
