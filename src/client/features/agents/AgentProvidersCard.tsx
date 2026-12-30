import { ProviderMark } from '../../assets/logos.ts'
import { LoadBalanceRow, Modal } from '../../components/shared.tsx'
import { ACCOUNTS_CHANGED_EVENT, AGENT_CLIENTS_CHANGED_EVENT, GROK_PROVIDER } from '../../constants.ts'
import { AgentClientPanel } from './AgentClientPanel.tsx'
import { copy, messageOf } from '../../lib/format.ts'
import { React, h } from '../../lib/react-env.ts'
import { agentsStore, notifyAccountsChanged } from '../../stores/agents-store.ts'
function AgentAccountsManager({ t }: any) {
	const [load, setLoad] = React.useState(() => agentsStore.grok.at > 0
		? { status: 'ready', agents: agentsStore.grok.agents, accounts: agentsStore.grok.accounts }
		: { status: 'loading', agents: [], accounts: [] })
	const [testing, setTesting] = React.useState(false)
	const [result, setResult] = React.useState(null)
	const [accountBusy, setAccountBusy] = React.useState(false)
	const [accountMessage, setAccountMessage] = React.useState(null)
	const [loadBalance, setLoadBalance] = React.useState(() => agentsStore.grok.at > 0 ? agentsStore.grok.loadBalance === true : false)
	const [renamingId, setRenamingId] = React.useState(null)
	const [renameValue, setRenameValue] = React.useState('')
	const [confirmRemoveId, setConfirmRemoveId] = React.useState(null)
	const [grokLogin, setGrokLogin] = React.useState(null)
	const [grokCopied, setGrokCopied] = React.useState(false)
	const mounted = React.useRef(true)
	const loginPoll = React.useRef(null)
	const grokOpenedUrl = React.useRef('')
	React.useEffect(() => {
		mounted.current = true
		return () => { mounted.current = false; if (loginPoll.current !== null) clearTimeout(loginPoll.current) }
	}, [])
	const refresh = React.useCallback(async () => {
		try {
			const response = await fetch('/api/provider-agents-status', { credentials: 'same-origin' })
			if (!response.ok) throw new Error(`HTTP ${response.status}`)
			const body = await response.json()
			if (body?.ok !== true || !Array.isArray(body.agents)) throw new Error('invalid Agent Provider status response')
			const nextAgents = body.agents
			const nextAccounts = Array.isArray(body.accounts) ? body.accounts : []
			const nextLoadBalance = body.loadBalance === true
			Object.assign(agentsStore.grok, { at: Date.now(), agents: nextAgents, accounts: nextAccounts, loadBalance: nextLoadBalance })
			if (mounted.current) {
				setLoadBalance(nextLoadBalance)
				setLoad({ status: 'ready', agents: nextAgents, accounts: nextAccounts })
			}
		} catch (error) {
			if (mounted.current) setLoad({ status: 'unavailable', agents: [], message: messageOf(error) })
		}
	}, [])
	React.useEffect(() => {
		void refresh()
		const target = typeof window !== 'undefined' ? window : undefined
		const onClientsChanged = () => { void refresh() }
		if (typeof target?.addEventListener === 'function') target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
		return () => {
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
		}
	}, [refresh])
	React.useEffect(() => {
		const target = typeof window !== 'undefined' ? window : undefined
		const onAccountsChanged = (event: any) => {
			if (event?.detail?.provider !== GROK_PROVIDER) return
			const detail = event.detail
			if (Array.isArray(detail.accounts)) {
				const cachedAgents = Array.isArray(agentsStore.grok.agents) ? agentsStore.grok.agents : []
				const nextLoadBalance = typeof detail.loadBalance === 'boolean' ? detail.loadBalance : agentsStore.grok.loadBalance === true
				Object.assign(agentsStore.grok, { at: Date.now(), agents: cachedAgents, accounts: detail.accounts, loadBalance: nextLoadBalance })
				setLoad((prev: any) => ({
					...prev,
					status: 'ready',
					agents: Array.isArray(prev.agents) && prev.agents.length > 0 ? prev.agents : cachedAgents,
					accounts: detail.accounts,
				}))
				setLoadBalance(nextLoadBalance)
			} else {
				void refresh()
			}
		}
		if (typeof target?.addEventListener === 'function') target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
		return () => {
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
		}
	}, [refresh])
	const runTest = async () => {
		if (testing) return
		setTesting(true)
		setResult(null)
		try {
			const response = await fetch('/api/provider-agents-test', {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: '{}',
			})
			const body = await response.json()
			if (body?.ok === true) {
				setResult({ ok: true, text: copy(t('agentProviderTestOk'), { ms: body.elapsedMs, text: body.output || 'OK' }) })
			} else {
				setResult({ ok: false, text: copy(t('agentProviderTestFailed'), { error: body?.error ?? body?.diagnostic ?? body?.stopReason ?? `HTTP ${response.status}` }) })
			}
		} catch (error) {
			setResult({ ok: false, text: copy(t('agentProviderTestFailed'), { error: messageOf(error) }) })
		} finally {
			if (mounted.current) setTesting(false)
		}
	}
	const agents = load.agents ?? []
	const agent = agents.find((candidate: any) => candidate.id === GROK_PROVIDER)
	const accounts = load.accounts ?? []
	const showLoadBalance = accounts.length >= 2 || loadBalance === true
	const accountRequest = async (input: any, successText: any) => {
		if (accountBusy) return
		setAccountBusy(true)
		setAccountMessage(null)
		try {
			const response = await fetch('/api/provider-agent-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
			const body = await response.json()
			if (body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
			const hasAccounts = Array.isArray(body.accounts)
			const hasLoadBalance = typeof body.loadBalance === 'boolean'
			const nextLoadBalance = hasLoadBalance ? body.loadBalance : loadBalance
			const nextAccounts = hasAccounts ? body.accounts : accounts
			if (hasLoadBalance) setLoadBalance(nextLoadBalance)
			if (hasAccounts) setLoad({ status: 'ready', agents, accounts: nextAccounts })
			if (hasAccounts || hasLoadBalance) {
				Object.assign(agentsStore.grok, { at: Date.now(), agents, accounts: nextAccounts, loadBalance: nextLoadBalance })
				notifyAccountsChanged({ provider: GROK_PROVIDER, accounts: body.accounts, loadBalance: nextLoadBalance })
			}
			setAccountMessage({ ok: true, text: successText ? successText(body) : '已保存' })
			return body
		} catch (error) { setAccountMessage({ ok: false, text: messageOf(error) }) }
		finally { if (mounted.current) setAccountBusy(false) }
	}
	const needsRemoveConfirm = (a: any) => a.active === true || accounts.length <= 1
	const removeConfirmText = (a: any) => {
		if (accounts.length <= 1) return `这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「${a.label}」吗？`
		const next = accounts.find((item: any) => item.id !== a.id)
		return `「${a.label}」是当前默认账号，移除后将切换为「${next ? next.label : ''}」，确认移除吗？`
	}
	const executeRemoveAccount = async (a: any) => {
		const body = await accountRequest({ action: 'remove', id: a.id }, () => '账号已移除。')
		if (body?.ok === true) {
			setConfirmRemoveId(null)
			if (renamingId === a.id) {
				setRenamingId(null)
				setRenameValue('')
			}
		}
	}
	const requestRemoveAccount = (a: any) => {
		if (accountBusy) return
		if (a.inUse === true) {
			setConfirmRemoveId(null)
			void executeRemoveAccount(a)
			return
		}
		if (needsRemoveConfirm(a)) {
			setConfirmRemoveId(a.id)
			setRenamingId(null)
			setRenameValue('')
			return
		}
		setConfirmRemoveId(null)
		void executeRemoveAccount(a)
	}
	const applyGrokLoginState = (login: any) => {
		if (!login) return
		if (login.authUrl && login.browserOpened !== true && grokOpenedUrl.current !== login.authUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
			grokOpenedUrl.current = login.authUrl
			try { window.open(login.authUrl, '_blank', 'noopener,noreferrer') } catch {}
		}
		if (login.deviceCode && typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
			navigator.clipboard.writeText(login.deviceCode).then(() => { if (mounted.current) setGrokCopied(true) }).catch(() => {})
		}
		setGrokLogin({
			status: login.status || 'waiting',
			authUrl: login.authUrl || '',
			deviceCode: login.deviceCode || '',
			message: login.message || '已在浏览器中打开 Grok 官方登录页，完成后将自动返回。',
		})
	}
	const cancelGrokLogin = async () => {
		if (loginPoll.current !== null) { clearTimeout(loginPoll.current); loginPoll.current = null }
		grokOpenedUrl.current = ''
		setGrokLogin(null)
		setGrokCopied(false)
		try {
			await fetch('/api/provider-agent-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login-cancel' }) })
		} catch {}
	}
	const closeGrokLogin = () => {
		if (loginPoll.current !== null) { clearTimeout(loginPoll.current); loginPoll.current = null }
		grokOpenedUrl.current = ''
		setGrokLogin(null)
		setGrokCopied(false)
	}
	const pollAccountLogin = async () => {
		if (!mounted.current) return
		try {
			const response = await fetch('/api/provider-agent-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login-status' }) })
			const body = await response.json()
			if (!mounted.current) return
			if (typeof body?.loadBalance === 'boolean') setLoadBalance(body.loadBalance === true)
			if (body?.ok === true && body.added === true) {
				const hasAccounts = Array.isArray(body.accounts)
				const nextAccounts = hasAccounts ? body.accounts : accounts
				const nextLoadBalance = typeof body.loadBalance === 'boolean' ? body.loadBalance : loadBalance
				if (hasAccounts) setLoad({ status: 'ready', agents, accounts: nextAccounts })
				Object.assign(agentsStore.grok, { at: Date.now(), agents, accounts: nextAccounts, loadBalance: nextLoadBalance })
				notifyAccountsChanged({ provider: GROK_PROVIDER, accounts: body.accounts, loadBalance: nextLoadBalance })
				setGrokLogin(null)
				grokOpenedUrl.current = ''
				try { window.focus?.() } catch {}
				setAccountMessage({ ok: true, text: body.login?.message ?? '登录成功，已自动添加账号。' })
				return
			}
			if (body?.ok === true && body.login?.status === 'waiting') {
				applyGrokLoginState(body.login)
				loginPoll.current = setTimeout(() => { void pollAccountLogin() }, 600)
				return
			}
			const duplicate = body?.duplicate === true || body?.login?.status === 'duplicate'
			const ended = !duplicate && (body?.login?.status === 'cancelled' || body?.login?.status === 'idle')
			if (!ended) {
				loginPoll.current = null
				grokOpenedUrl.current = ''
				const message = body?.error ?? body?.login?.message ?? (duplicate ? '该账号已添加过，无需重复添加。请在浏览器切换账号后重试。' : `HTTP ${response.status}`)
				if (mounted.current) {
					setGrokLogin({ status: duplicate ? 'duplicate' : 'failed', authUrl: '', deviceCode: '', message })
					setAccountMessage({ ok: false, text: message })
				}
				return
			}
			setGrokLogin(null)
			grokOpenedUrl.current = ''
			setAccountMessage({ ok: false, text: body?.error ?? body?.login?.message ?? `HTTP ${response.status}` })
		} catch (error) {
			grokOpenedUrl.current = ''
			if (mounted.current) {
				const message = `登录状态回调失败：${messageOf(error)}`
				setGrokLogin({ status: 'failed', authUrl: '', deviceCode: '', message })
				setAccountMessage({ ok: false, text: message })
			}
		}
	}
	const startAccountLogin = async () => {
		if (loginPoll.current !== null) { clearTimeout(loginPoll.current); loginPoll.current = null }
		grokOpenedUrl.current = ''
		setGrokCopied(false)
		const body = await accountRequest({ action: 'login-start' }, (b: any) => b.login?.message ?? '已在浏览器中打开 Grok 官方登录页，正在等待认证完成…')
		if (body?.ok === true && body.login?.status === 'waiting') {
			applyGrokLoginState(body.login)
			loginPoll.current = setTimeout(() => { void pollAccountLogin() }, 600)
		}
	}
	const toggleLoadBalance = (enabled: any) => {
		if (accountBusy) return
		void accountRequest(
			{ action: 'load-balance', enabled },
			() => enabled ? '已开启多账号负载均衡。' : '已关闭多账号负载均衡。',
		)
	}
	const statusText = load.status === 'loading'
		? t('agentProviderLoading')
		: load.status !== 'ready' || agent === undefined
			? t('agentProviderUnavailable')
			: !agent.registered
				? t('agentProviderInactive')
				: !agent.cliPresent
					? t('agentProviderNoCli')
					: agent.authFilePresent ? t('agentProviderReady') : t('agentProviderNoAuth')
		const grokLoginTerminal = grokLogin !== null && (grokLogin.status === 'duplicate' || grokLogin.status === 'failed')
		const grokLoginModal = grokLogin === null
			? null
			: h(Modal, { t, title: '登录 Grok Build', onClose: () => { if (grokLoginTerminal) closeGrokLogin(); else void cancelGrokLogin() }, busy: false },
				h('div', { className: 'pah-loginBox', 'data-grok-login-modal': 'true' },
					grokLoginTerminal
						? h('p', { className: 'pa-error', role: 'alert', 'data-grok-login-status': grokLogin.status, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, grokLogin.message)
						: h('p', { className: 'pa-hint', role: 'status', 'data-grok-login-status': grokLogin.status === 'waiting' ? 'waiting' : grokLogin.status, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, grokLogin.message),
					!grokLoginTerminal && grokLogin.deviceCode
						? h('div', { className: 'pah-loginCodeRow' },
							h('code', { className: 'pah-loginCode', 'data-grok-device-code': 'true' }, grokLogin.deviceCode),
							h('button', {
								type: 'button',
								className: 'ps-textBtn accent',
								onClick: () => {
									if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
										navigator.clipboard.writeText(grokLogin.deviceCode).then(() => { if (mounted.current) setGrokCopied(true) }).catch(() => {})
									}
								},
							}, grokCopied ? '已复制' : '复制设备码'))
						: null,
					h('div', { className: 'pah-loginFooter' },
						grokLoginTerminal
							? h(React.Fragment, null,
								h('button', { type: 'button', className: 'ps-textBtn', onClick: () => closeGrokLogin() }, '关闭'),
								h('button', { type: 'button', className: 'ps-add', 'data-grok-login-retry': 'true', onClick: () => { void startAccountLogin() } }, '重试'))
							: h(React.Fragment, null,
								grokLogin.authUrl ? h('a', { className: 'pah-loginFallback', style: { marginRight: 'auto' }, href: grokLogin.authUrl, target: '_blank', rel: 'noopener noreferrer' }, '未弹出？重新打开') : null,
								h('button', { type: 'button', className: 'ps-textBtn', onClick: () => { void cancelGrokLogin() } }, '取消')))))
		return h(React.Fragment, null,
			h('div', { 'data-agent-accounts': 'true', 'data-agent-provider-section': 'true', style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 } },
			h(AgentClientPanel, { key: 'agent-client', providerId: GROK_PROVIDER, onChanged: () => { void refresh() } }),
			showLoadBalance ? h(LoadBalanceRow, {
				key: 'load-balance',
				testAttribute: 'data-grok-load-balance',
				testValue: 'true',
				checked: loadBalance === true,
				disabled: accountBusy,
				onToggle: toggleLoadBalance,
			}) : null,
			h('div', { key: 'login-head', style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '16px' } },
				h('button', { type: 'button', className: 'ps-add', 'data-agent-add-account': 'true', style: { flexShrink: 0 }, disabled: accountBusy || load.status !== 'ready', onClick: () => void startAccountLogin() }, accountBusy ? '启动登录…' : '添加账号'),
				h('button', { type: 'button', className: 'ps-textBtn', 'data-agent-provider-test': 'true', disabled: testing || agent?.registered !== true, onClick: () => { void runTest() } }, t(testing ? 'agentProviderTesting' : 'agentProviderTest'))),
			result === null ? null : h('p', { className: result.ok ? 'pa-hint' : 'pa-error', role: result.ok ? 'status' : 'alert', 'data-agent-provider-test-result': result.ok ? 'ok' : 'error' }, result.text),
			load.status === 'loading' || load.status === 'unavailable' ? h('p', { className: 'pa-hint', role: 'status' }, statusText) : null,
			load.status === 'ready' && accounts.length === 0 ? h('p', { key: 'empty', className: 'pa-hint', style: { margin: 0 } }, '暂无账号') : null,
			...accounts.map((a: any) => h('div', { key: a.id, 'data-agent-account': a.id, className: 'ps-row ps-accountRow' }, [
				h('div', { key: 'row', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '6px 12px', minWidth: 0 } },
					h('div', { className: 'ps-accountIdentity' },
						h(React.Fragment, null, h('span', { className: 'ps-accountName' }, a.label), a.active ? h('span', { className: 'ps-tag ps-ok' }, '当前') : null),
						a.inUse === true ? h('span', { className: 'ps-tag', 'data-account-in-use': 'true' }, '使用中') : null,
						!a.authFilePresent ? h('p', { className: 'pa-error', style: { margin: 0 } }, '未检测到 auth.json') : null),
					h('div', { className: 'ps-rowActions' },
						!a.active ? h('button', { type: 'button', className: 'ps-textBtn accent', disabled: accountBusy, onClick: () => void accountRequest({ action: 'activate', id: a.id }, () => `已切换到 ${a.label}。`) }, '设为当前') : null,
						h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, onClick: () => { setRenamingId(a.id); setRenameValue(a.label) } }, '重命名'),
						h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, onClick: () => void accountRequest({ action: 'test', id: a.id }, (b: any) => `连接成功：${b.output}（${b.elapsedMs} ms）`) }, '测试'),
						h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, onClick: () => requestRemoveAccount(a) }, '移除'))),
				renamingId === a.id ? h('div', { key: 'rename', style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px', minWidth: 0 } },
					h('input', { className: 'pa-input', value: renameValue, maxLength: 60, disabled: accountBusy, autoFocus: true, 'aria-label': '账号名称', style: { flex: '1 1 160px', minWidth: 0 }, onChange: (e: any) => setRenameValue(e.target.value) }),
					h('button', { type: 'button', className: 'ps-textBtn accent', disabled: accountBusy || renameValue.trim().length === 0, onClick: () => void accountRequest({ action: 'rename', id: a.id, label: renameValue }, () => '账号名称已更新。').then((body: any) => { if (body?.ok === true) setRenamingId(null) }) }, '保存'),
					h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, onClick: () => setRenamingId(null) }, '取消')) : null,
				confirmRemoveId === a.id ? h('div', { key: 'confirm-remove', 'data-confirm-remove': a.id, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', marginTop: '8px', minWidth: 0 } },
					h('p', { className: 'pa-hint', style: { margin: 0, flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' } }, removeConfirmText(a)),
					h('button', { type: 'button', className: 'ps-textBtn danger', disabled: accountBusy, 'data-confirm-remove-submit': a.id, onClick: () => { setConfirmRemoveId(null); void executeRemoveAccount(a) } }, '确认移除'),
					h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, 'data-confirm-remove-cancel': a.id, onClick: () => setConfirmRemoveId(null) }, '取消')) : null,
			])),
			accountMessage === null ? null : h('p', { className: accountMessage.ok ? 'pa-hint' : 'pa-error', role: accountMessage.ok ? 'status' : 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, accountMessage.text)),
			grokLoginModal)
}
/**
 * Settings-page row for the built-in Grok Build Agent Provider. The row keeps
 * the account count and opens the account manager modal; when `manage` is true
 * the catalog toggle exposes the built-in provider notes. The manager itself is
 * a separate component, so this component no longer renders itself recursively.
 */
export function AgentProvidersCard({ t, manage = false }: any) {
	const [load, setLoad] = React.useState(() => agentsStore.grok.at > 0
		? { status: 'ready', agents: agentsStore.grok.agents, accounts: agentsStore.grok.accounts }
		: { status: 'loading', agents: [], accounts: [] })
	const [accountsOpen, setAccountsOpen] = React.useState(false)
	const [catalogOpen, setCatalogOpen] = React.useState(false)
	const mounted = React.useRef(true)
	React.useEffect(() => {
		mounted.current = true
		return () => { mounted.current = false }
	}, [])
	React.useEffect(() => {
		const target = typeof window !== 'undefined' ? window : undefined
		const onOpenAccounts = (event: any) => {
			if (event?.detail?.providerId !== GROK_PROVIDER) return
			setAccountsOpen(true)
		}
		if (typeof target?.addEventListener === 'function') target.addEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
		return () => {
			if (typeof target?.removeEventListener === 'function') target.removeEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
		}
	}, [])
	const refresh = React.useCallback(async () => {
		try {
			const response = await fetch('/api/provider-agents-status', { credentials: 'same-origin' })
			if (!response.ok) throw new Error(`HTTP ${response.status}`)
			const body = await response.json()
			if (body?.ok !== true || !Array.isArray(body.agents)) throw new Error('invalid Agent Provider status response')
			const nextAgents = body.agents
			const nextAccounts = Array.isArray(body.accounts) ? body.accounts : []
			const nextLoadBalance = body.loadBalance === true
			Object.assign(agentsStore.grok, { at: Date.now(), agents: nextAgents, accounts: nextAccounts, loadBalance: nextLoadBalance })
			if (mounted.current) setLoad({ status: 'ready', agents: nextAgents, accounts: nextAccounts })
		} catch (error) {
			if (mounted.current) setLoad({ status: 'unavailable', agents: [], message: messageOf(error) })
		}
	}, [])
	React.useEffect(() => {
		void refresh()
		const target = typeof window !== 'undefined' ? window : undefined
		const onClientsChanged = () => { void refresh() }
		if (typeof target?.addEventListener === 'function') target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
		return () => {
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
		}
	}, [refresh])
	React.useEffect(() => {
		const target = typeof window !== 'undefined' ? window : undefined
		const onAccountsChanged = (event: any) => {
			if (event?.detail?.provider !== GROK_PROVIDER) return
			const detail = event.detail
			if (Array.isArray(detail.accounts)) {
				Object.assign(agentsStore.grok, { accounts: detail.accounts, at: Date.now() })
				setLoad((prev: any) => ({ ...prev, status: 'ready', accounts: detail.accounts }))
			} else {
				void refresh()
			}
		}
		if (typeof target?.addEventListener === 'function') target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
		return () => {
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
		}
	}, [refresh])
	const agents = load.agents ?? []
	const agent = agents.find((candidate: any) => candidate.id === GROK_PROVIDER)
	const accounts = load.accounts ?? []
	return h(React.Fragment, null,
		h('div', { 'data-agent-provider-section': 'true', 'aria-label': t('agentProvidersTitle'), className: 'ps-row', style: { padding: '8px 0' } },
			h('div', { className: 'ps-identity' },
				h(ProviderMark, { id: GROK_PROVIDER, name: 'Grok Build' }),
				h('span', { className: 'ps-name' }, 'Grok Build'),
				h('span', { className: 'ps-tag' }, '智能体'),
				accounts.some((a: any) => a.authFilePresent) ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null,
				h('span', { className: 'ps-count' }, `${accounts.length} 个账号`)),
			h('div', { className: 'ps-rowActions' },
				h('button', { type: 'button', className: 'ps-textBtn accent', disabled: load.status !== 'ready', onClick: () => setAccountsOpen(true) }, '管理账号'),
				manage === true ? h('button', {
					type: 'button',
					className: 'ps-textBtn',
					'aria-expanded': catalogOpen,
					'data-agent-provider-catalog-toggle': 'true',
					onClick: () => setCatalogOpen((open: boolean) => !open),
				}, `+ ${t(catalogOpen ? 'agentProviderClose' : 'addAgentProvider')}`) : null)),
		manage === true && catalogOpen ? h('div', { className: 'pa-notice', 'data-agent-provider-catalog': 'true' },
			h('div', { className: 'pa-switchRow' },
				h('div', null,
					h('p', { className: 'pa-cardTitle' }, 'Grok Build'),
					h('p', { className: 'pa-hint' }, t('agentProviderGrokDescription'))),
				agents.length === 0
					? null
					: h('span', { className: 'pa-chip', 'data-agent-state': agent?.registered ? 'added' : 'inactive' }, t('agentProviderAdded'))),
			h('p', { className: 'pa-hint' }, t('agentProviderCatalogNote'))) : null,
		accountsOpen ? h(Modal, { t, title: 'Grok Build 账号', onClose: () => setAccountsOpen(false) },
			h(AgentAccountsManager, { t })) : null)
}
