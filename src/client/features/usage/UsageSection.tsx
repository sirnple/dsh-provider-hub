/**
 * The usage section of the built-in Session panel. The host supplies the
 * section title, surface, width, scroll container and show/hide logic; this
 * component only draws the per-provider compact account rows.
 * @param props - the dictionary and the usage store.
 */
import { DisclosureGlyph, MetricGlyph, RefreshGlyph, UsageTip } from '../../assets/glyphs.tsx'
import { ProviderMark } from '../../assets/logos.ts'
import { HintTooltip } from '../../components/shared.tsx'
import { ACCOUNTS_CHANGED_EVENT, BALANCE_STATUS_MS, EXTERNAL_AGENTS_CHANGED_EVENT, USAGE_POLL_MS } from '../../constants.ts'
import { CompactRow } from './CompactRow.tsx'
import { copy, relativeTime } from '../../lib/format.ts'
import { DshHoverCardGroup, React, h } from '../../lib/react-env.ts'
import { readUsageCollapse, readUsageWindow, saveUsageCollapse, saveUsageWindow } from '../../lib/storage.ts'
import { hasBalanceErrors, usageBalanceOf, usageErrorText, usageGroups } from '../../lib/usage.ts'
import { useSnapshot } from '../../stores/accounts-store.ts'
export function UsageSection({ t, controller }: any) {
	const state = useSnapshot(controller)
	const [balanceStatus, setBalanceStatus] = React.useState(null)
	const [collapsed, setCollapsed] = React.useState(readUsageCollapse)
	const [usageWindow, setUsageWindow] = React.useState(readUsageWindow)
	const panelId = React.useId()
	const at = Date.now()
	const toggleCollapsed = (kind: any, value: any) => {
		setCollapsed((previous: any) => {
			const values = previous[kind]
			const next = {
				...previous,
				[kind]: values.includes(value) ? values.filter((entry: any) => entry !== value) : [...values, value],
			}
			saveUsageCollapse(next)
			return next
		})
	}
	React.useEffect(() => {
		controller.markOpened()
		// Mounting the section (the built-in panel is shown) is an explicit "show me
		// now": read once even when the last snapshot is a second old.
		void controller.load({ silent: true })
	}, [controller])
	React.useEffect(() => {
		const target = typeof window !== 'undefined' ? window : undefined
		const onAccountsChanged = () => { void controller.load({ silent: true }) }
		if (typeof target?.addEventListener === 'function') {
			target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
			target.addEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onAccountsChanged)
		}
		return () => {
			if (typeof target?.removeEventListener === 'function') {
				target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
				target.removeEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onAccountsChanged)
			}
		}
	}, [controller])
	React.useEffect(() => {
		if (typeof document === 'undefined') return undefined
		const poll = () => {
			if (document.visibilityState === 'hidden') return
			if (!controller.shouldPoll()) return
			void controller.load({ silent: true })
		}
		const timer = setInterval(poll, USAGE_POLL_MS)
		const onVisibility = () => {
			if (document.visibilityState !== 'hidden') poll()
		}
		document.addEventListener('visibilitychange', onVisibility)
		return () => {
			clearInterval(timer)
			document.removeEventListener('visibilitychange', onVisibility)
		}
	}, [controller])
	React.useEffect(() => {
		if (balanceStatus === null) return undefined
		const timer = setTimeout(() => setBalanceStatus(null), BALANCE_STATUS_MS)
		return () => clearTimeout(timer)
	}, [balanceStatus])
	const refresh = () => {
		void controller.load()
	}
	const refreshBalances = async () => {
		if (state.balancePending) return
		setBalanceStatus(null)
		const result = await controller.refreshBalances()
		if (result.kind === 'busy') return
		if (result.kind === 'ok') {
			const anyError = hasBalanceErrors(result.data)
			setBalanceStatus(anyError === undefined
				? { kind: 'ok', text: t('balanceRefreshOk') }
				: { kind: 'warn', text: copy(t('balanceRefreshOkWithErrors'), { message: t('balanceUnavailable') }) })
			return
		}
		setBalanceStatus({
			kind: 'error',
			text: result.kind === 'unsupported' ? t('balanceRefreshUnsupported') : copy(t('balanceRefreshFailed'), { message: usageErrorText(t, result.error) }),
		})
	}
	const updatedAt = state.data !== null && state.data.updatedAt > 0 ? state.data.updatedAt : state.fetchedAt
	const groups = state.data === null ? [] : usageGroups(state.data)
	const retry = h('button', { type: 'button', className: 'pu-refresh', onClick: refresh },
		h(RefreshGlyph), t('retry'))
	let body
	if (state.status === 'unsupported') {
		body = h('div', { className: 'pu-state' },
			h(UsageTip, { tone: 'info', label: t('usageUnsupported') }),
			h('span', { className: 'pu-stateText' }, t('usageUnavailable')),
			retry)
	} else if (state.status === 'error') {
		body = h('div', { className: 'pu-state' },
			h(UsageTip, { tone: 'error', label: usageErrorText(t, state.error) }),
			h('span', { className: 'pu-stateText' }, t('usageUnavailable')),
			retry)
	} else if (state.data === null) {
		body = h('p', { className: 'pu-empty' }, t('loading'))
	} else if (groups.length === 0) {
		body = h('p', { className: 'pu-empty' }, t('usageEmptyDescription'))
	} else {
		body = h(DshHoverCardGroup, { className: 'pu-list' }, groups.map((group: any, groupIndex: any) => {
			const mark = h(ProviderMark, { id: group.id, name: group.name })
			const hasBalance = group.accounts.some((account: any) => usageBalanceOf(state.data, group.id, account.ref) !== undefined)
			const providerCollapsed = collapsed.providers.includes(group.id)
			const rowsId = `${panelId}-provider-${groupIndex}-rows`
			return h('section', { key: group.id, className: 'pu-block', 'data-provider': group.id, 'aria-label': group.name },
				h('div', { className: 'pu-blockHead' },
					h('button', {
						type: 'button',
						className: 'pu-blockToggle',
						'aria-expanded': !providerCollapsed,
						'aria-controls': rowsId,
						onClick: () => toggleCollapsed('providers', group.id),
					},
					mark,
					h('span', { className: 'pu-blockName' }, group.name),
					h('span', { className: 'pu-blockChevron' }, h(DisclosureGlyph))),
					hasBalance
						? null
						: h(UsageTip, { tone: 'info', label: t('noQuotaApi') + '\n' + t('noQuotaApiHint') })),
				h('div', { id: rowsId, className: 'pu-providerBody', hidden: providerCollapsed },
					group.accounts.length === 0
						? h('p', { className: 'pu-empty' }, t('usageNoAccounts'))
						: h('ul', { className: 'pu-rows' }, group.accounts.map((account: any, index: any) => {
							const accountKey = `${group.id}\u0000${account.ref}`
							const accountCollapsed = collapsed.accounts.includes(accountKey)
							return h(CompactRow, {
								key: account.ref + ':' + index,
								t,
								account,
								providerName: group.name,
								at,
								balance: usageBalanceOf(state.data, group.id, account.ref),
								id: `${rowsId}-account-${index}`,
								collapsed: accountCollapsed,
								onToggle: () => toggleCollapsed('accounts', accountKey),
								window: usageWindow,
							})
						}))))
		}))
	}
	const statusTone = balanceStatus === null ? null : balanceStatus.kind === 'ok' ? 'ok' : balanceStatus.kind === 'warn' ? 'warn' : 'error'
	const updatedTime = updatedAt === 0 ? '' : relativeTime(t, updatedAt)
	const updatedLabel = updatedAt === 0 ? '' : copy(t('updatedAt'), { time: updatedTime })
	const refreshLabel = t(state.balancePending ? 'refreshingBalances' : 'refreshBalances')
	const windowOptions = [
		{ id: 'today', label: t('usageWindowToday') },
		{ id: '7d', label: t('usageWindow7d') },
		{ id: 'all', label: t('usageWindowAll') },
	]
	return h('div', { className: 'pu-panel' },
		h('div', { className: 'pu-toolbar' },
			updatedAt === 0 ? h('span') : h('span', { className: 'pu-meta', 'aria-label': updatedLabel },
				h(MetricGlyph, { kind: 'clock' }), updatedTime),
			h('div', {
				className: 'pu-windowSeg',
				role: 'group',
				'aria-label': t('usageWindowLabel'),
				'data-usage-window-picker': 'true',
			}, windowOptions.map((option: any) => h('button', {
				key: option.id,
				type: 'button',
				className: 'pu-windowBtn',
				'data-usage-window': option.id,
				'aria-pressed': usageWindow === option.id,
				onClick: () => {
					setUsageWindow(option.id)
					saveUsageWindow(option.id)
				},
			}, option.label))),
			h('span', { className: 'pu-actions' },
				balanceStatus === null ? null : h('span', { className: 'pu-status', role: 'status', 'aria-live': 'polite' },
					h(UsageTip, { tone: statusTone, label: balanceStatus.text })),
				h(HintTooltip, { label: refreshLabel, side: 'bottom' }, h('button', {
					type: 'button',
					className: 'pu-refresh',
					'aria-label': refreshLabel,
					'aria-busy': state.balancePending ? 'true' : undefined,
					disabled: state.balancePending || state.status === 'unsupported',
					'data-busy': state.balancePending ? '' : undefined,
					onClick: () => { void refreshBalances() },
				}, h(RefreshGlyph))))),
		body)
}
