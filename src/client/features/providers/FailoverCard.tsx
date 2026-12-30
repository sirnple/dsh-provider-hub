import { Switch } from '../../components/shared.tsx'
import { copy } from '../../lib/format.ts'
import { h } from '../../lib/react-env.ts'
export function FailoverCard({ t, state, disabled, busy, onToggle }: any) {
	const failover = state.failover ?? { enabled: false, codes: [], maxHops: undefined }
	return h('div', { className: 'pa-failoverCard' },
		h('div', { className: 'pa-switchRow' },
			h('p', { className: 'pa-cardTitle' }, t('failoverTitle')),
			h(Switch, {
				checked: failover.enabled === true,
				onChange: onToggle,
				label: t('failoverTitle'),
				disabled: disabled || busy,
			})),
		h('p', { className: 'pa-hint' }, t('failoverHint')),
		h('div', { className: 'pa-codeChips' },
			h('span', { className: 'pa-hint' }, t('failoverCodes')),
			failover.codes.length === 0
				? h('span', { className: 'pa-hint' }, t('failoverNoCodes'))
				: failover.codes.map((code: any) => h('span', { key: code, className: 'pa-code' }, code))),
		failover.maxHops === undefined ? null : h('p', { className: 'pa-hint' }, copy(t('failoverHops'), { hops: failover.maxHops })))
}
