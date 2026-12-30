/** Theme-surface rich content shared by the official HoverCard instances. */
import { cardStatusText } from '../../components/shared.tsx'
import { React, h } from '../../lib/react-env.ts'
export function HoverDetails({ title, caption, status, tone = 'info', description, rows = [] }: any) {
	return h('div', { className: 'ph-details' },
		title === undefined ? null : h('div', { className: 'ph-title' }, title),
		caption === undefined ? null : h('div', { className: 'ph-caption' }, caption),
		status === undefined ? null : h('div', { className: 'ph-status', 'data-tone': tone },
			h('span', { className: 'ph-dot', 'aria-hidden': 'true' }), h('span', { className: 'ph-statusText' }, cardStatusText(status))),
		description === undefined ? null : h('p', { className: 'ph-description' }, description),
		rows.length === 0 ? null : h('dl', { className: 'ph-rows' }, rows.filter((row: any) => row[1] !== undefined && row[1] !== '').map(([label, value]: any) => h(React.Fragment, { key: label },
			h('dt', null, label),
			h('dd', null, Array.isArray(value)
				? value.filter((part: any) => part !== undefined && part !== '').map((part: any, index: any) => h('span', { key: index, className: 'ph-rowLine' }, part))
				: value)))))
}
