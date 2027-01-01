/**
 * Unified Settings-page 「智能体」 list for all enabled Agent Providers (all 12
 * official CLIs including Grok Build and Antigravity, plus custom ACP Agents),
 * and a filter-independent Account Modal host so opening account management
 * never depends on whether the 「智能体」 list rows are currently visible.
 */
import { ProviderMark } from '../../assets/logos.ts'
import { AGENT_CLIENTS_CHANGED_EVENT, EXTERNAL_AGENTS_CHANGED_EVENT } from '../../constants.ts'
import { ExternalAgentAccountsDialog } from './ExternalAgentAccountsDialog.tsx'
import { messageOf } from '../../lib/format.ts'
import { React, h } from '../../lib/react-env.ts'
import { agentsStore, fetchExternalAgentProviders } from '../../stores/agents-store.ts'

/**
 * Filter-independent modal host for Agent account management. Mount this once
 * at the top level of ProviderAccountsSection so opening account management
 * works regardless of which filter tab (全部 / 模型 / 智能体) is active.
 */
export function ExternalAgentAccountsHost({ t, manageId, onOpen, onClose }: any) {
	const [providers, setProviders] = React.useState(() => agentsStore.external.at > 0 ? agentsStore.external.providers : [])
	const [localManageId, setLocalManageId] = React.useState(null)
	const mounted = React.useRef(true)
	const effectiveManageId = manageId !== undefined ? manageId : localManageId

	const refresh = React.useCallback(async (force: any = false) => {
		try {
			const next = await fetchExternalAgentProviders(force)
			if (mounted.current) setProviders(next)
		} catch {
			if (mounted.current && agentsStore.external.at > 0) setProviders(agentsStore.external.providers)
		}
	}, [])

	React.useEffect(() => {
		mounted.current = true
		const target = typeof window !== 'undefined' ? window : undefined
		const onChanged = () => { void refresh(true) }
		const onOpenAccounts = (event: any) => {
			const id = typeof event?.detail?.providerId === 'string' ? event.detail.providerId : ''
			if (!id) return
			if (typeof onOpen === 'function') onOpen(id)
			else setLocalManageId(id)
			void refresh(true)
		}
		if (typeof target?.addEventListener === 'function') {
			target.addEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onChanged)
			target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onChanged)
			target.addEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
		}
		return () => {
			mounted.current = false
			if (typeof target?.removeEventListener === 'function') {
				target.removeEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onChanged)
				target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onChanged)
				target.removeEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
			}
		}
	}, [onOpen, refresh])

	React.useEffect(() => {
		if (!effectiveManageId) return
		const list = Array.isArray(agentsStore.external.providers) ? agentsStore.external.providers : []
		if (list.length > 0) setProviders(list)
		if (!list.some((candidate: any) => candidate?.id === effectiveManageId)) {
			void refresh(true)
		}
	}, [effectiveManageId, refresh])

	const applyProviders = React.useCallback((next: any) => {
		if (!Array.isArray(next)) return
		Object.assign(agentsStore.external, { at: Date.now(), providers: next })
		if (mounted.current) setProviders(next)
	}, [])

	const handleClose = () => {
		if (typeof onClose === 'function') onClose()
		else setLocalManageId(null)
	}

	if (!effectiveManageId) return null
	const list = Array.isArray(providers) ? providers : []
	const managed = list.find((candidate: any) => candidate !== null && typeof candidate === 'object' && candidate.id === effectiveManageId && candidate.enabled === true)
	if (managed === undefined) return null
	return h(ExternalAgentAccountsDialog, { key: managed.id, t, provider: managed, onClose: handleClose, onProviders: applyProviders })
}

export function ExternalAgentProvidersList({ t, onManage, showEmpty = false }: any) {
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
		if (typeof target?.addEventListener === 'function') {
			target.addEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onChanged)
			target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onChanged)
		}
		return () => {
			mounted.current = false
			if (typeof target?.removeEventListener === 'function') {
				target.removeEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onChanged)
				target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onChanged)
			}
		}
	}, [refresh])
	const applyProviders = React.useCallback((providers: any) => {
		if (!Array.isArray(providers)) return
		Object.assign(agentsStore.external, { at: Date.now(), providers })
		if (mounted.current) setLoad({ status: 'ready', providers })
	}, [])
	const providers = Array.isArray(load.providers) ? load.providers : []
	const enabled = providers.filter((candidate: any) => candidate !== null && typeof candidate === 'object' && candidate.enabled === true)
	const managed = typeof onManage === 'function' || manageId === null
		? undefined
		: enabled.find((candidate: any) => candidate.id === manageId)
	const openManage = (id: string) => {
		if (typeof onManage === 'function') onManage(id)
		else setManageId(id)
	}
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
				h('button', { type: 'button', className: 'ps-textBtn accent', 'data-external-agent-manage': p.id, onClick: () => { openManage(p.id) } },
					p.custom === true
						? t('customAgentManageAccounts')
						: '管理账号')))
	})
	const dialog = managed === undefined ? null : h(ExternalAgentAccountsDialog, { key: managed.id, t, provider: managed, onClose: () => { setManageId(null) }, onProviders: applyProviders })
	if (rows.length === 0) {
		if (load.status === 'unavailable') {
			return h('p', { className: 'pa-hint', role: 'status', 'data-external-agents-unavailable': 'true', style: { margin: 0, padding: '8px 0' } }, `智能体提供商状态暂不可用：${load.message ?? '未知错误'}`)
		}
		if (showEmpty && load.status === 'ready') {
			return h('div', { className: 'ps-empty', 'data-agents-empty': 'true' }, '还没有智能体提供商')
		}
		return null
	}
	return h(React.Fragment, null, rows, dialog)
}
