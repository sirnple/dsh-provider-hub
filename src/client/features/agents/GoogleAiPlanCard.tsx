import { ProviderMark } from '../../assets/logos.ts'
import { LoadBalanceRow, Modal } from '../../components/shared.tsx'
import { ACCOUNTS_CHANGED_EVENT, AGENT_CLIENTS_CHANGED_EVENT } from '../../constants.ts'
import { AgentClientPanel } from './AgentClientPanel.tsx'
import { React, h } from '../../lib/react-env.ts'
import { agentsStore, notifyAccountsChanged } from '../../stores/agents-store.ts'
export function GoogleAiPlanCard({ t }: any) {
	const [load, setLoad] = React.useState(() => agentsStore.google.at > 0
		? { status: 'ready', accounts: agentsStore.google.accounts, auth: agentsStore.google.auth, loadBalance: agentsStore.google.loadBalance === true }
		: { status: 'loading', accounts: [], auth: null, loadBalance: false })
	const [open, setOpen] = React.useState(false)
	const [busy, setBusy] = React.useState(false)
	const [notice, setNotice] = React.useState(null)
	const [code, setCode] = React.useState('')
	const [testingId, setTestingId] = React.useState(null)
	const [renamingId, setRenamingId] = React.useState(null)
	const [renameValue, setRenameValue] = React.useState('')
	const [confirmRemoveId, setConfirmRemoveId] = React.useState(null)
	const [loginModalOpen, setLoginModalOpen] = React.useState(false)
	const googlePollRef = React.useRef(null)
	const googleMountedRef = React.useRef(true)
	const stopGooglePoll = React.useCallback(() => {
		if (googlePollRef.current !== null) { clearInterval(googlePollRef.current); googlePollRef.current = null }
	}, [])
	React.useEffect(() => {
		googleMountedRef.current = true
		return () => { googleMountedRef.current = false; stopGooglePoll() }
	}, [stopGooglePoll])
	const refresh = React.useCallback(async (force: any = false) => {
		if (!force && agentsStore.google.at > 0 && Date.now() - agentsStore.google.at < 5000) return
		try {
			const r = await fetch('/api/provider-google-accounts', { credentials: 'same-origin' })
			const b = await r.json(); if (!b.ok) throw new Error(b.error || `HTTP ${r.status}`)
			const next = { accounts: b.accounts || [], auth: b.auth || null, loadBalance: b.loadBalance === true }
			Object.assign(agentsStore.google, next, { at: Date.now() })
			setLoad({ status: 'ready', ...next })
		} catch (e: any) {
			if (agentsStore.google.at > 0) setLoad({ status: 'ready', accounts: agentsStore.google.accounts, auth: agentsStore.google.auth, loadBalance: agentsStore.google.loadBalance === true })
			else setLoad({ status: 'unavailable', accounts: [], auth: null, loadBalance: false })
			setNotice({ ok: false, text: String(e.message || e) })
		}
	}, [])
	React.useEffect(() => { void refresh() }, [refresh])
	React.useEffect(() => {
		const target = typeof window !== 'undefined' ? window : undefined
		const onClientsChanged = () => { void refresh(true) }
		if (typeof target?.addEventListener === 'function') target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
		return () => {
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
		}
	}, [refresh])
	React.useEffect(() => {
		const target = typeof window !== 'undefined' ? window : undefined
		const onOpenAccounts = (event: any) => {
			if (event?.detail?.providerId !== 'google-ai-plan') return
			setNotice(null)
			setOpen(true)
			void refresh(true)
		}
		if (typeof target?.addEventListener === 'function') target.addEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
		return () => {
			if (typeof target?.removeEventListener === 'function') target.removeEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
		}
	}, [refresh])
	React.useEffect(() => {
		const target = typeof window !== 'undefined' ? window : undefined
		const onAccountsChanged = (event: any) => {
			if (event?.detail?.provider !== 'google-ai-plan') return
			const detail = event.detail
			if (Array.isArray(detail.accounts)) {
				const nextLoadBalance = typeof detail.loadBalance === 'boolean' ? detail.loadBalance : agentsStore.google.loadBalance === true
				Object.assign(agentsStore.google, { at: Date.now(), accounts: detail.accounts, loadBalance: nextLoadBalance })
				setLoad((prev: any) => ({
					...prev,
					status: 'ready',
					accounts: detail.accounts,
					loadBalance: typeof detail.loadBalance === 'boolean' ? detail.loadBalance : prev.loadBalance === true,
				}))
			} else {
				void refresh(true)
			}
		}
		if (typeof target?.addEventListener === 'function') target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
		return () => {
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
		}
	}, [refresh])
	const act = async (input: any, okText?: any) => {
		if (busy) return undefined
		setBusy(true); setNotice(null)
		try {
			const r = await fetch('/api/provider-google-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
			const b = await r.json()
			if (r.status === 409 || b?.code === 'ACCOUNT_IN_USE') throw new Error(b?.error || b?.message || `HTTP ${r.status}`)
			let appliedAccounts = load.accounts
			let appliedLoadBalance = load.loadBalance === true
			const applyAccounts = (accounts: any, auth: any, nextLoadBalance: any) => {
				const loadBalance = typeof nextLoadBalance === 'boolean' ? nextLoadBalance : load.loadBalance === true
				const cachedAuth = (auth?.phase === 'duplicate' || auth?.phase === 'failed') ? null : auth
				Object.assign(agentsStore.google, { at: Date.now(), accounts, auth: cachedAuth, loadBalance })
				setLoad({ status: 'ready', accounts, auth, loadBalance })
				appliedAccounts = accounts
				appliedLoadBalance = loadBalance
			}
			if (b.auth) {
				applyAccounts(b.accounts || load.accounts, b.auth, b.loadBalance)
			} else if (b.accounts) {
				applyAccounts(b.accounts, null, b.loadBalance)
			} else if (typeof b.loadBalance === 'boolean') {
				applyAccounts(load.accounts, load.auth, b.loadBalance)
			}
			const googleLoginRejected = (input.action === 'login-submit' || input.action === 'login-start')
				&& (b.duplicate === true || b.auth?.phase === 'duplicate' || b.auth?.phase === 'failed')
			if (!b.ok || googleLoginRejected) {
				if (input.action === 'login-submit' || input.action === 'login-start') {
					const duplicate = b.duplicate === true || b.auth?.phase === 'duplicate'
					const message = b.auth?.message ?? b.error ?? b.message ?? (duplicate ? '该账号已添加过，无需重复添加。请在浏览器切换账号后重试。' : '登录未完成，请重试。')
					if (agentsStore.google.at > 0) agentsStore.google.auth = null
					if (!b.auth || (b.auth.phase !== 'duplicate' && b.auth.phase !== 'failed')) {
						const nextAuth = { ...(load.auth ?? {}), phase: duplicate ? 'duplicate' : 'failed', message }
						setLoad((prev: any) => ({ ...prev, auth: nextAuth }))
					}
				}
				throw new Error(b.error || b.message || `HTTP ${r.status}`)
			}
			if (input.action === 'remove' || input.action === 'activate' || input.action === 'rename' || input.action === 'sync-host' || input.action === 'load-balance' || input.action === 'login-submit') {
				notifyAccountsChanged({ provider: 'google-ai-plan', accounts: appliedAccounts, loadBalance: appliedLoadBalance })
			}
			if (okText) {
				const text = typeof okText === 'function' ? okText(b) : okText
				if (text) setNotice({ ok: true, text })
			}
			return b
		}
		catch (e: any) { setNotice({ ok: false, text: String(e.message || e) }); return undefined }
		finally { setBusy(false) }
	}
	const testAccount = async (a: any) => {
		if (busy) return
		setTestingId(a.id)
		try {
			await act({ action: 'test', id: a.id }, (b: any) => `连接成功：${b.email || a.email || a.label}${typeof b.elapsedMs === 'number' ? `（${b.elapsedMs} ms）` : ''}`)
		} finally {
			setTestingId(null)
		}
	}
	const saveRename = async (a: any) => {
		if (busy) return
		const trimmed = renameValue.trim()
		if (!trimmed) return
		const result = await act({ action: 'rename', id: a.id, label: trimmed }, '账号名称已更新')
		if (result !== undefined) {
			setRenamingId(null)
			setRenameValue('')
		}
	}
	const removeAccount = async (a: any) => {
		if (busy) return
		const result = await act({ action: 'remove', id: a.id }, '账号已移除')
		if (result !== undefined) {
			setConfirmRemoveId(null)
			if (renamingId === a.id) {
				setRenamingId(null)
				setRenameValue('')
			}
		}
	}
	const cancelGoogleLogin = async () => {
		stopGooglePoll()
		setLoginModalOpen(false)
		setCode('')
		await act({ action: 'login-cancel' })
	}
	const closeGoogleLoginModal = () => {
		stopGooglePoll()
		setLoginModalOpen(false)
		setCode('')
		setLoad((prev: any) => ({ ...prev, auth: null }))
		if (agentsStore.google.at > 0) agentsStore.google.auth = null
	}
	const pollGoogleLogin = async () => {
		try {
			const r = await fetch('/api/provider-google-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login-status' }) })
			const b = await r.json()
			if (!googleMountedRef.current) return
			const duplicate = b.duplicate === true || b.auth?.phase === 'duplicate'
			if (duplicate || b.auth?.phase === 'failed') {
				stopGooglePoll()
				const message = b.auth?.message ?? b.error ?? b.message ?? (duplicate ? '该账号已添加过，无需重复添加。请在浏览器切换账号后重试。' : '登录未完成，请重试。')
				const nextAuth = { ...(load.auth ?? {}), ...(b.auth && typeof b.auth === 'object' ? b.auth : {}), phase: duplicate ? 'duplicate' : 'failed', message }
				if (agentsStore.google.at > 0) agentsStore.google.auth = null
				setLoad((prev: any) => ({ ...prev, auth: nextAuth }))
				return
			}
			if (b.accounts) {
				const nextLoadBalance = typeof b.loadBalance === 'boolean' ? b.loadBalance : load.loadBalance === true
				Object.assign(agentsStore.google, { at: Date.now(), accounts: b.accounts, auth: b.auth || null, loadBalance: nextLoadBalance })
				setLoad({ status: 'ready', accounts: b.accounts, auth: b.auth || null, loadBalance: nextLoadBalance })
			} else if (b.auth) {
				setLoad((prev: any) => ({
					...prev,
					auth: b.auth,
					loadBalance: typeof b.loadBalance === 'boolean' ? b.loadBalance : prev.loadBalance === true,
				}))
			}
			const nextAccounts = Array.isArray(b.accounts) ? b.accounts : load.accounts
			const nextLoadBalance = typeof b.loadBalance === 'boolean' ? b.loadBalance : load.loadBalance === true
			if (b.ok === true && (b.authenticated === true || b.auth?.phase === 'authenticated')) {
				stopGooglePoll()
				setLoginModalOpen(false)
				setCode('')
				try { window.focus?.() } catch {}
				setNotice({ ok: true, text: b.auth?.message || '已完成登录并添加账号。' })
				notifyAccountsChanged({ provider: 'google-ai-plan', accounts: nextAccounts, loadBalance: nextLoadBalance })
				return
			}
			if (b.auth?.phase === 'waiting') return
			stopGooglePoll()
			if (b.auth?.phase === 'idle') { setLoginModalOpen(false); return }
			setNotice({ ok: false, text: b.error || b.auth?.message || `HTTP ${r.status}` })
		} catch (error: any) {
			if (!googleMountedRef.current) return
			stopGooglePoll()
			setNotice({ ok: false, text: String(error?.message || error) })
		}
	}
	const startGoogleLogin = async () => {
		if (busy) return
		stopGooglePoll()
		setLoginModalOpen(true)
		const result = await act({ action: 'login-start', mode: 'browser', alias: '' })
		if (!googleMountedRef.current) return
		if (result?.ok === true && result.auth?.phase === 'waiting') {
			if (result.auth.mode !== 'manual') {
				googlePollRef.current = setInterval(() => { void pollGoogleLogin() }, 600)
			}
		} else if (result === undefined || result?.ok !== true) {
			setLoginModalOpen(false)
		}
	}
	const setGoogleLoadBalance = async (enabled: any) => {
		if (busy) return
		await act(
			{ action: 'load-balance', enabled },
			enabled ? '已开启多账号负载均衡。' : '已关闭多账号负载均衡。',
		)
	}
	const accounts = load.accounts
	const accountName = (a: any) => a.alias || a.label || a.email || a.id
	const needsRemoveConfirm = (a: any) => a.active === true || accounts.length <= 1
	const removeConfirmText = (a: any) => {
		const name = accountName(a)
		if (accounts.length <= 1) return `这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「${name}」吗？`
		const next = accounts.find((item: any) => item.id !== a.id)
		return `「${name}」是当前默认账号，移除后将切换为「${next ? accountName(next) : ''}」，确认移除吗？`
	}
	const requestRemoveAccount = (a: any) => {
		if (busy) return
		if (a.inUse === true) {
			setConfirmRemoveId(null)
			void removeAccount(a)
			return
		}
		if (needsRemoveConfirm(a)) {
			setConfirmRemoveId(a.id)
			setRenamingId(null)
			setRenameValue('')
			return
		}
		setConfirmRemoveId(null)
		void removeAccount(a)
	}
	const waiting = load.auth?.phase === 'waiting'
	const googleLoginTerminal = load.auth?.phase === 'duplicate' || load.auth?.phase === 'failed'
	const row = h('div', { className: 'ps-row', 'data-provider-id': 'google-ai-plan' },
		h('div', { className: 'ps-identity' }, h(ProviderMark, { id: 'google-ai-plan', name: 'Antigravity' }), h('span', { className: 'ps-name' }, 'Antigravity'), h('span', { className: 'ps-tag' }, '智能体'), accounts.some((a: any) => a.ready) ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null, load.status === 'ready' ? h('span', { className: 'ps-count' }, `${accounts.length} 个账号`) : null),
		h('div', { className: 'ps-rowActions' }, h('button', { type: 'button', className: 'ps-textBtn accent', onClick: () => { setNotice(null); setOpen(true); void refresh(true) } }, '管理账号')))
	const rows = accounts.map((a: any) => {
		const displayName = a.alias || a.label || a.email || a.id
		const renaming = renamingId === a.id
		return h('div', { key: a.id, 'data-google-account': a.id, className: 'ps-row ps-accountRow', style: { display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: '8px' } },
			h('div', { key: 'row', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '6px 12px', minWidth: 0 } },
				h('div', { className: 'ps-accountIdentity' },
					h('span', { className: 'ps-accountName' }, displayName),
					a.alias && a.email && a.alias !== a.email ? h('span', { className: 'ps-count' }, a.email) : null,
					a.active ? h('span', { className: 'ps-tag ps-ok' }, '当前') : null,
					a.inUse === true ? h('span', { className: 'ps-tag', 'data-account-in-use': 'true' }, '使用中') : null,
					a.ready ? null : h('span', { className: 'ps-tag' }, '未登录')),
				h('div', { className: 'ps-rowActions' },
					!a.active ? h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, 'data-google-account-action': 'activate', onClick: () => { void act({ action: 'activate', id: a.id }, '已切换账号') } }, '设为当前') : null,
					h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-google-account-action': 'rename', onClick: () => { setNotice(null); setRenamingId(a.id); setRenameValue(a.alias || a.label || a.email || '') } }, '重命名'),
					h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-google-account-action': 'test', onClick: () => { void testAccount(a) } }, testingId === a.id ? '测试中…' : '测试'),
					h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-google-account-action': 'remove', onClick: () => { requestRemoveAccount(a) } }, '移除'))),
			renaming ? h('div', { key: 'rename', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
				h('input', {
					className: 'pa-input',
					value: renameValue,
					maxLength: 60,
					disabled: busy,
					autoFocus: true,
					'aria-label': '账号名称',
					style: { flex: '1 1 160px', minWidth: 0 },
					onChange: (e: any) => setRenameValue(e.target.value),
					onKeyDown: (e: any) => { if (e.key === 'Enter' && !busy && renameValue.trim().length > 0) { e.preventDefault(); void saveRename(a) } },
				}),
				h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy || renameValue.trim().length === 0, onClick: () => { void saveRename(a) } }, '保存'),
				h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, onClick: () => { setRenamingId(null); setRenameValue('') } }, '取消')) : null,
			confirmRemoveId === a.id ? h('div', { key: 'confirm-remove', 'data-confirm-remove': a.id, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
				h('p', { className: 'pa-hint', style: { margin: 0, flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' } }, removeConfirmText(a)),
				h('button', { type: 'button', className: 'ps-textBtn danger', disabled: busy, 'data-confirm-remove-submit': a.id, onClick: () => { setConfirmRemoveId(null); void removeAccount(a) } }, '确认移除'),
				h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-confirm-remove-cancel': a.id, onClick: () => setConfirmRemoveId(null) }, '取消')) : null)
	})
	const login = h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' } },
		h('button', { type: 'button', className: 'ps-add', disabled: busy, onClick: () => void startGoogleLogin() }, '添加账号'))
	const googleLoginModal = !loginModalOpen && !waiting && !googleLoginTerminal
		? null
		: h(Modal, { t, title: '登录 Antigravity', onClose: () => { if (googleLoginTerminal) closeGoogleLoginModal(); else void cancelGoogleLogin() }, busy: false },
			h('div', { className: 'pah-loginBox', 'data-google-login-modal': 'true' },
				googleLoginTerminal
					? h('p', { className: 'pa-error', role: 'alert', 'data-google-login-status': load.auth?.phase, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, load.auth?.message || '登录未完成，请重试。')
					: h('p', { className: 'pa-hint', role: 'status', ...(waiting ? { 'data-google-login-status': 'waiting' } : {}), style: { margin: 0, overflowWrap: 'anywhere' } }, load.auth?.message || '正在打开 Google 官方登录页…'),
				!googleLoginTerminal && load.auth?.mode === 'manual'
					? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', minWidth: 0 } },
						h('input', { className: 'pa-input', value: code, placeholder: '粘贴授权码', style: { flex: '1 1 180px', minWidth: 0 }, onChange: (e: any) => setCode(e.target.value) }),
						h('button', { type: 'button', className: 'ps-add', disabled: busy || !code.trim(), onClick: async () => { if (await act({ action: 'login-submit', code: code.trim(), alias: '' })) { setCode(''); setLoginModalOpen(false); await refresh(true) } } }, '提交授权码'))
					: null,
				h('div', { className: 'pah-loginFooter' },
					googleLoginTerminal
						? h(React.Fragment, null,
							h('button', { type: 'button', className: 'ps-textBtn', onClick: () => closeGoogleLoginModal() }, '关闭'),
							h('button', { type: 'button', className: 'ps-add', 'data-google-login-retry': 'true', onClick: () => { void startGoogleLogin() } }, '重试'))
						: h(React.Fragment, null,
							load.auth?.url ? h('a', { className: 'pah-loginFallback', style: { marginRight: 'auto' }, href: load.auth.url, target: '_blank', rel: 'noopener noreferrer' }, '未弹出？重新打开') : null,
							h('button', { type: 'button', className: 'ps-textBtn', onClick: () => { void cancelGoogleLogin() } }, '取消')))))
	const accountsArea = accounts.length === 0
		? h('p', { className: 'pa-hint', style: { margin: 0 } }, '暂无账号')
		: h('div', { className: 'ps-accountsDialog' }, rows)
	const body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 } },
		h(AgentClientPanel, { key: 'agent-client', providerId: 'google-ai-plan', onChanged: () => { void refresh(true) } }),
		accounts.length >= 2 || load.loadBalance === true
			? h(LoadBalanceRow, {
				testAttribute: 'data-google-load-balance',
				testValue: 'true',
				checked: load.loadBalance === true,
				disabled: busy,
				onToggle: (enabled: any) => { void setGoogleLoadBalance(enabled) },
			})
			: null,
		notice ? h('p', { className: notice.ok ? 'pa-hint' : 'pa-error', role: notice.ok ? 'status' : 'alert', style: { margin: 0, overflowWrap: 'anywhere' } }, notice.text) : null,
		login,
		accountsArea)
	return h(React.Fragment, null, row, open ? h(Modal, { t, title: 'Antigravity 账号', onClose: () => { if (!busy) { if (googleLoginTerminal) closeGoogleLoginModal(); else if (loginModalOpen || waiting) void cancelGoogleLogin(); setRenamingId(null); setRenameValue(''); setConfirmRemoveId(null); setOpen(false) } }, busy }, body) : null, googleLoginModal)
}
