/**
 * Catalog card for one of the external Agent Providers: shows the Host
 * snapshot (summary, CLI discovery, isolation env) and enables the provider
 * with an optional custom command override.
 */
import { ProviderMark } from '../../assets/logos.ts'
import { ACCOUNTS_CHANGED_EVENT } from '../../constants.ts'
import { AgentClientPanel } from './AgentClientPanel.tsx'
import { messageOf } from '../../lib/format.ts'
import { React, h } from '../../lib/react-env.ts'
import { agentsStore, externalAgentCliStatusText, fetchExternalAgentProviders, notifyExternalAgentsChanged, postExternalAgentAction } from '../../stores/agents-store.ts'
export function ExternalAgentAddBox({ preset, onSaved }: any) {
	const [load, setLoad] = React.useState(() => {
		if (agentsStore.external.at > 0) {
			const cached = agentsStore.external.providers.find((candidate: any) => candidate.id === preset.id)
			if (cached !== undefined) return { status: 'ready', provider: cached }
		}
		return { status: 'loading' }
	})
	const [command, setCommand] = React.useState(() => {
		const cached = agentsStore.external.at > 0 ? agentsStore.external.providers.find((candidate: any) => candidate.id === preset.id) : undefined
		return cached === undefined ? '' : (cached.command ?? '')
	})
	const [busy, setBusy] = React.useState(false)
	const [notice, setNotice] = React.useState(null)
	const [reloadToken, setReloadToken] = React.useState(0)
	const mounted = React.useRef(true)
	const touched = React.useRef(false)
	React.useEffect(() => {
		mounted.current = true
		return () => { mounted.current = false }
	}, [])
	React.useEffect(() => {
		let alive = true
		setNotice(null)
		fetchExternalAgentProviders(false).then((providers: any) => {
			if (!alive) return
			const provider = providers.find((candidate: any) => candidate.id === preset.id)
			if (provider === undefined) {
				setLoad({ status: 'unavailable', message: `Host 未返回 ${preset.id} 的外部 Agent 状态。` })
				return
			}
			if (!touched.current) setCommand(provider.command ?? '')
			setLoad({ status: 'ready', provider })
		}).catch((error: any) => {
			if (!alive) return
			const cached = agentsStore.external.at > 0 ? agentsStore.external.providers.find((candidate: any) => candidate.id === preset.id) : undefined
			if (cached !== undefined) setLoad({ status: 'ready', provider: cached })
			else setLoad({ status: 'unavailable', message: messageOf(error) })
		})
		return () => { alive = false }
	}, [preset.id, reloadToken])
	const refreshProvider = React.useCallback(async () => {
		try {
			const providers = await fetchExternalAgentProviders(true)
			if (!mounted.current) return
			const nextProvider = providers.find((candidate: any) => candidate.id === preset.id)
			if (nextProvider === undefined) return
			if (!touched.current) setCommand(nextProvider.command ?? '')
			setLoad({ status: 'ready', provider: nextProvider })
		} catch {
			// Keep the current snapshot; the client panel reports its own errors.
		}
	}, [preset.id])
	const provider = load.status === 'ready' ? load.provider : undefined
	const enable = async () => {
		if (busy) return
		setBusy(true)
		setNotice(null)
		try {
			const trimmed = command.trim()
			const { status, body } = await postExternalAgentAction({ action: 'enable', provider: preset.id, command: trimmed })
			if (body.ok !== true) throw new Error(body.error ?? `HTTP ${status}`)
			if (mounted.current) {
				const next = Array.isArray(body.providers) ? body.providers.find((candidate: any) => candidate.id === preset.id) : undefined
				if (next !== undefined) {
					setCommand(next.command ?? trimmed)
					setLoad({ status: 'ready', provider: next })
				}
			}
			notifyExternalAgentsChanged()
			if (typeof onSaved === 'function') onSaved(`${preset.name} 已添加到智能体列表。`)
		} catch (error) {
			if (mounted.current) setNotice({ ok: false, text: messageOf(error) })
		} finally {
			if (mounted.current) setBusy(false)
		}
	}
	const header = h('div', { className: 'ps-identity' },
		h(ProviderMark, { id: preset.id, name: preset.name }),
		h('span', { className: 'ps-name' }, provider?.name ?? preset.name),
		h('span', { className: 'ps-tag' }, '智能体'),
		provider?.enabled === true ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null)
	if (load.status === 'loading') {
		return h('div', { 'data-external-agent-add': preset.id, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
			header,
			h('p', { className: 'pa-hint', role: 'status', style: { margin: 0 } }, '正在检测官方 CLI 与登录状态…'))
	}
	if (load.status === 'unavailable') {
		return h('div', { 'data-external-agent-add': preset.id, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
			header,
			h('p', { className: 'pa-error', role: 'alert', style: { margin: 0 } }, `无法读取外部 Agent 状态：${load.message ?? '未知错误'}`),
			h('div', { className: 'pah-inlineActions' },
				h('button', { type: 'button', className: 'pah-outlineButton', onClick: () => { setLoad({ status: 'loading' }); setReloadToken((value: any) => value + 1) } }, '重新检测')))
	}
	return h('div', { 'data-external-agent-add': preset.id, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
		header,
		h(AgentClientPanel, {
			key: 'agent-client',
			providerId: preset.id,
			customCommand: command,
			compact: true,
			onChanged: () => { void refreshProvider() },
			fallback: h('p', { className: 'pa-hint', role: 'status', style: { margin: 0, overflowWrap: 'anywhere' }, 'data-external-agent-cli': provider.launchSource }, externalAgentCliStatusText(provider)),
		}),
		h('input', {
			className: 'pa-input',
			type: 'text',
			value: command,
			disabled: busy,
			spellCheck: false,
			placeholder: '自定义命令路径（可选）',
			'aria-label': '自定义命令路径',
			'data-external-agent-command': 'true',
			onChange: (event: any) => { touched.current = true; setCommand(event.target.value) },
		}),
		h('div', { className: 'pah-inlineActions' },
			h('button', { type: 'button', className: 'ps-add', disabled: busy, 'data-external-agent-enable': preset.id, onClick: () => { void enable() } },
				busy ? '正在保存…' : provider.enabled === true ? '已启用' : '添加并启用')),
		notice === null ? null : h('p', { className: notice.ok ? 'pa-hint' : 'pa-error', role: notice.ok ? 'status' : 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, notice.text))
}

/** Compact add-dialog card for built-in Agent Providers (Grok Build / Antigravity). */
export function BuiltinAgentAddBox({ t, providerId, name, onClose }: any) {
	const isGoogle = providerId === 'google-ai-plan'
	const [accounts, setAccounts] = React.useState(() => {
		if (!isGoogle || agentsStore.google.at <= 0 || !Array.isArray(agentsStore.google.accounts)) return []
		return agentsStore.google.accounts
	})
	React.useEffect(() => {
		let alive = true
		const endpoint = isGoogle ? '/api/provider-google-accounts' : '/api/provider-agents-status'
		if (isGoogle && agentsStore.google.at > 0 && Array.isArray(agentsStore.google.accounts)) {
			setAccounts(agentsStore.google.accounts)
		}
		fetch(endpoint, { credentials: 'same-origin' })
			.then((response: any) => response.json())
			.then((body: any) => {
				if (!alive) return
				if (body?.ok !== true || !Array.isArray(body.accounts)) return
				setAccounts(body.accounts)
				if (isGoogle) {
					Object.assign(agentsStore.google, {
						at: Date.now(),
						accounts: body.accounts,
						auth: agentsStore.google.auth ?? null,
						loadBalance: body.loadBalance === true,
					})
				}
		})
		.catch(() => {})
		return () => { alive = false }
	}, [isGoogle, providerId])
	React.useEffect(() => {
		let disposed = false
		const target = typeof window !== 'undefined' ? window : undefined
		const endpoint = isGoogle ? '/api/provider-google-accounts' : '/api/provider-agents-status'
		const onAccountsChanged = (event: any) => {
			if (event?.detail?.provider !== providerId) return
			const nextAccounts = event.detail.accounts
			if (Array.isArray(nextAccounts)) {
				setAccounts(nextAccounts)
				if (isGoogle) {
					const nextLoadBalance = typeof event.detail.loadBalance === 'boolean' ? event.detail.loadBalance : agentsStore.google.loadBalance === true
					Object.assign(agentsStore.google, { at: Date.now(), accounts: nextAccounts, loadBalance: nextLoadBalance })
				}
				return
			}
			fetch(endpoint, { credentials: 'same-origin' })
				.then((response: any) => response.json())
				.then((body: any) => {
					if (disposed || body?.ok !== true || !Array.isArray(body.accounts)) return
					setAccounts(body.accounts)
					if (isGoogle) Object.assign(agentsStore.google, { at: Date.now(), accounts: body.accounts, loadBalance: body.loadBalance === true })
				})
				.catch(() => {})
		}
		if (typeof target?.addEventListener === 'function') target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
		return () => {
			disposed = true
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
		}
	}, [isGoogle, providerId])
	const count = accounts.length
	const ready = accounts.some((account: any) => account !== null && typeof account === 'object'
		&& (isGoogle ? account.ready === true : account.authFilePresent === true))
	const statusText = count > 0
		? `已在「智能体」列表中启用（${count} 个账号），点击下方「管理账号」即可添加或切换。`
		: '点击下方「管理账号」即可登录并添加账号。'
	const openAccounts = () => {
		if (typeof onClose === 'function') onClose()
		if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
		const EventCtor = typeof window.CustomEvent === 'function'
			? window.CustomEvent
			: (typeof CustomEvent === 'function' ? CustomEvent : undefined)
		if (EventCtor === undefined) return
		window.dispatchEvent(new EventCtor('dsh-provider-hub:open-agent-accounts', { detail: { providerId } }))
	}
	return h('div', { 'data-builtin-agent-add': providerId, style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
		h('div', { className: 'ps-identity' },
			h(ProviderMark, { id: providerId, name }),
			h('span', { className: 'ps-name' }, name),
			h('span', { className: 'ps-tag' }, '智能体'),
			ready ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null,
			count > 0 ? h('span', { className: 'ps-count' }, `${count} 个账号`) : null),
		h(AgentClientPanel, { key: 'agent-client', providerId, compact: true }),
		h('p', { className: 'pa-hint', style: { margin: 0, overflowWrap: 'anywhere' } }, statusText),
		h('button', {
			type: 'button',
			className: 'ps-add',
			'data-builtin-agent-manage': providerId,
			style: { alignSelf: 'flex-start', maxWidth: '100%' },
			onClick: openAccounts,
		}, '管理账号'))
}
