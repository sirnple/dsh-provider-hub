/** Settings-page 「智能体」 rows for every enabled external Agent Provider, with account management. */
import { ProviderMark } from '../../assets/logos.ts'
import { EXTERNAL_AGENTS_CHANGED_EVENT } from '../../constants.ts'
import { ExternalAgentAccountsDialog } from './ExternalAgentAccountsDialog.tsx'
import { messageOf } from '../../lib/format.ts'
import { React, h } from '../../lib/react-env.ts'
import { agentsStore, fetchExternalAgentProviders } from '../../stores/agents-store.ts'
export function ExternalAgentProvidersList({ t }: any) {
	const [load, setLoad] = React.useState(() => agentsStore.external.at > 0
		? { status: 'ready', providers: agentsStore.external.providers }
		: { status: 'loading', providers: [] })
	const [manageId, setManageId] = React.useState(null)
	const mounted = React.useRef(true)
	const refresh = React.useCallback(async (force: any = false) => {
		try {
			const providers = await fetchExternalAgentProviders(force)
			if (mounted.current) setLoad({ status: 'ready', providers })
		} catch (error) {
			if (!mounted.current) return
			if (agentsStore.external.at > 0) setLoad({ status: 'ready', providers: agentsStore.external.providers })
			else setLoad({ status: 'unavailable', providers: [], message: messageOf(error) })
		}
	}, [])
	React.useEffect(() => {
		mounted.current = true
		void refresh(false)
		const target = typeof window !== 'undefined' ? window : undefined
		const onChanged = () => { void refresh(true) }
		if (typeof target?.addEventListener === 'function') target.addEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onChanged)
		return () => {
			mounted.current = false
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onChanged)
		}
	}, [refresh])
	const applyProviders = React.useCallback((providers: any) => {
		if (!Array.isArray(providers)) return
		Object.assign(agentsStore.external, { at: Date.now(), providers })
		if (mounted.current) setLoad({ status: 'ready', providers })
	}, [])
	const providers = Array.isArray(load.providers) ? load.providers : []
	const enabled = providers.filter((candidate: any) => candidate !== null && typeof candidate === 'object' && candidate.enabled === true)
	const managed = manageId === null ? undefined : enabled.find((candidate: any) => candidate.id === manageId)
	const rows = enabled.map((p: any) => {
		const accounts = Array.isArray(p.accounts) ? p.accounts : []
		const ready = p.cliPresent === true || accounts.some((a: any) => a !== null && typeof a === 'object' && a.authPresent === true)
		return h('div', { key: p.id, className: 'ps-row', 'data-provider-id': p.id, 'data-external-agent-provider': 'true' },
			h('div', { className: 'ps-identity' },
				h(ProviderMark, { id: p.id, name: p.name }),
				h('span', { className: 'ps-name' }, p.name),
				h('span', { className: 'ps-tag' }, '智能体'),
				p.custom === true ? h('span', { className: 'ps-tag', 'data-custom-agent-badge': 'true' }, t('customAgentBadge')) : null,
				ready ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null,
				h('span', { className: 'ps-count' }, `${accounts.length} 个账号`)),
			h('div', { className: 'ps-rowActions' },
				h('button', { type: 'button', className: 'ps-textBtn accent', 'data-external-agent-manage': p.id, onClick: () => { setManageId(p.id) } },
					p.custom === true
						? t('customAgentManageAccounts')
						: '管理账号')))
	})
	const dialog = managed === undefined ? null : h(ExternalAgentAccountsDialog, { key: managed.id, t, provider: managed, onClose: () => { setManageId(null) }, onProviders: applyProviders })
	if (rows.length === 0) {
		if (load.status === 'unavailable') {
			return h('p', { className: 'pa-hint', role: 'status', 'data-external-agents-unavailable': 'true', style: { margin: 0, padding: '8px 0' } }, `外部 Agent 提供商状态暂不可用：${load.message ?? '未知错误'}`)
		}
		return null
	}
	return h(React.Fragment, null, rows, dialog)
}
