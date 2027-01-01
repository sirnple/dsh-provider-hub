/** Account management modal for one enabled external Agent Provider. */
import { EnvVarListEditor, Field, LoadBalanceRow, Modal, formatAcpArgsInput, parseAcpArgsInput, rowsToCustomStaticEnv, staticEnvToRows } from '../../components/shared.tsx'
import { AgentClientPanel } from './AgentClientPanel.tsx'
import { messageOf } from '../../lib/format.ts'
import { React, h } from '../../lib/react-env.ts'
import { externalAgentCliStatusText, fetchExternalAgentProviders, notifyAccountsChanged, notifyExternalAgentsChanged, postExternalAgentAction } from '../../stores/agents-store.ts'
export function ExternalAgentAccountsDialog({ t, provider, onClose, onProviders }: any) {
	const loginMethods = Array.isArray(provider.loginMethods) && provider.loginMethods.length > 0
		? provider.loginMethods
		: (Array.isArray(provider.acpAuthMethods) ? provider.acpAuthMethods : [])
	const isCustomAgent = provider.custom === true
	const customFieldId = React.useId()
	const [command, setCommand] = React.useState(provider.command ?? '')
	const [editingCommand, setEditingCommand] = React.useState(false)
	const [newLabel, setNewLabel] = React.useState('')
	const [busy, setBusy] = React.useState(false)
	const [notice, setNotice] = React.useState(null)
	const [renamingId, setRenamingId] = React.useState(null)
	const [renameValue, setRenameValue] = React.useState('')
	const [confirmRemoveId, setConfirmRemoveId] = React.useState(null)
	const [confirmRemoveProvider, setConfirmRemoveProvider] = React.useState(null)
	const [manualCode, setManualCode] = React.useState('')
	const [testingId, setTestingId] = React.useState(null)
	const [testResults, setTestResults] = React.useState({})
	const [loginFlow, setLoginFlow] = React.useState(null)
	const [copiedHint, setCopiedHint] = React.useState('')
	const [loadBalance, setLoadBalance] = React.useState(provider.loadBalance === true)
	const [agentEditing, setAgentEditing] = React.useState(false)
	const [agentEditName, setAgentEditName] = React.useState('')
	const [agentEditCommand, setAgentEditCommand] = React.useState('')
	const [agentEditArgs, setAgentEditArgs] = React.useState('')
	const [agentEditEnvRows, setAgentEditEnvRows] = React.useState([])
	const [agentEditError, setAgentEditError] = React.useState(null)
	const [agentAddOpen, setAgentAddOpen] = React.useState(false)
	const [agentAddLabel, setAgentAddLabel] = React.useState('')
	const mounted = React.useRef(true)
	const flowPoll = React.useRef(null)
	const flowToken = React.useRef(0)
	const flowPolling = React.useRef(false)
	const openedUrlRef = React.useRef('')
	const popupRef = React.useRef(null)
	const clearFlowTimer = () => {
		if (flowPoll.current !== null) { clearInterval(flowPoll.current); flowPoll.current = null }
	}
	const stopFlowPoll = () => {
		clearFlowTimer()
		flowPolling.current = false
	}
	const closeAuthPopup = () => {
		try { popupRef.current?.close?.() } catch {}
		popupRef.current = null
		openedUrlRef.current = ''
	}
	const maybeOpenAuthPopup = (url: any, autoOpensBrowser: any, browserOpened: any) => {
		if (!url || autoOpensBrowser === true || browserOpened === true || openedUrlRef.current === url) return
		openedUrlRef.current = url
		try {
			if (typeof window !== 'undefined' && typeof window.open === 'function') {
				popupRef.current = window.open(url, '_blank', 'noopener,noreferrer')
			}
		} catch {}
	}
	const autoCopyDeviceCode = (code: any) => {
		if (!code || typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') return
		navigator.clipboard.writeText(code).then(() => { if (mounted.current) setCopiedHint('code') }).catch(() => {})
	}
	React.useEffect(() => {
		mounted.current = true
		return () => {
			mounted.current = false
			flowToken.current += 1
			if (flowPoll.current !== null) { clearInterval(flowPoll.current); flowPoll.current = null }
			closeAuthPopup()
		}
	}, [])
	React.useEffect(() => {
		setLoadBalance(provider.loadBalance === true)
	}, [provider.id, provider.loadBalance])
	const adopt = (body: any) => {
		if (Array.isArray(body?.providers) && typeof onProviders === 'function') onProviders(body.providers)
		return Array.isArray(body?.providers) ? body.providers.find((candidate: any) => candidate.id === provider.id) : undefined
	}
	const refreshExternalProvider = React.useCallback(async () => {
		try {
			const providers = await fetchExternalAgentProviders(true)
			if (!mounted.current) return
			if (typeof onProviders === 'function') onProviders(providers)
		} catch {
			// Keep the current provider snapshot; the client panel reports its own errors.
		}
	}, [onProviders])
	const runAction = async (input: any, successText: any) => {
		if (busy) return undefined
		setBusy(true)
		setNotice(null)
		try {
			const { status, body } = await postExternalAgentAction(input)
			if (body.ok !== true) throw new Error(body.error ?? `HTTP ${status}`)
			const next = adopt(body)
			notifyExternalAgentsChanged()
			notifyAccountsChanged({ provider: provider.id })
			if (mounted.current) {
				if (successText !== undefined) setNotice({ ok: true, text: typeof successText === 'function' ? successText(body, next) : successText })
			}
			return { body, next }
		} catch (error) {
			if (mounted.current) setNotice({ ok: false, text: messageOf(error) })
			return undefined
		} finally {
			if (mounted.current) setBusy(false)
		}
	}
	const saveCommand = async () => {
		if (busy) return
		const trimmed = command.trim()
		const result = await runAction({ action: 'set-command', provider: provider.id, command: trimmed },
			trimmed.length > 0 ? `已保存自定义命令路径：${trimmed}` : '已清空自定义命令，恢复自动检测官方 CLI。')
		if (result !== undefined) {
			setCommand(result.next !== undefined ? (result.next.command ?? '') : trimmed)
			setEditingCommand(false)
		}
	}
	const finishAuthenticated = (info: any, isNew: any) => {
		clearFlowTimer()
		closeAuthPopup()
		try { window.focus?.() } catch {}
		setLoginFlow(null)
		setCopiedHint('')
		setNewLabel('')
		setManualCode('')
		setConfirmRemoveProvider(null)
		setNotice({ ok: true, text: info.message ?? '已完成官方登录并添加账号。' })
		notifyExternalAgentsChanged()
		notifyAccountsChanged({ provider: provider.id })
	}
	const pollLoginFlow = async (token: any, fallbackIsNew: any) => {
		if (!mounted.current || token !== flowToken.current) return
		if (flowPolling.current) return
		flowPolling.current = true
		try {
			const { status, body } = await postExternalAgentAction({ action: 'login-flow-status', provider: provider.id })
			if (!mounted.current || token !== flowToken.current) return
			adopt(body)
			const info = body.login !== null && typeof body.login === 'object' ? body.login : {}
			if (body.duplicate === true || info.status === 'duplicate') {
				clearFlowTimer()
				closeAuthPopup()
				const message = body.error ?? info.error ?? info.message ?? '该账号已添加过，无需重复添加。'
				setLoginFlow((prev: any) => ({
					...(prev ?? {}),
					phase: 'duplicate',
					authUrl: '',
					deviceCode: '',
					loginCommand: '',
					error: message,
					message,
				}))
				return
			}
			if (body.ok === true && info.status === 'waiting') {
				maybeOpenAuthPopup(info.authUrl, info.autoOpensBrowser, info.browserOpened)
				if (info.deviceCode) autoCopyDeviceCode(info.deviceCode)
				setLoginFlow((prev: any) => ({
					...(prev ?? {}),
					phase: 'waiting',
					strategy: info.strategy ?? prev?.strategy ?? provider.loginStrategy ?? 'cli-browser',
					mode: info.mode ?? prev?.mode ?? '',
					autoOpensBrowser: info.autoOpensBrowser ?? prev?.autoOpensBrowser ?? provider.loginAutoOpensBrowser === true,
					browserOpened: info.browserOpened ?? prev?.browserOpened ?? false,
					accountId: info.accountId ?? prev?.accountId ?? '',
					isNew: info.isNew ?? prev?.isNew ?? fallbackIsNew,
					methodId: info.methodId ?? prev?.methodId ?? '',
					methodLabel: info.methodLabel ?? prev?.methodLabel ?? '',
					authUrl: info.authUrl || prev?.authUrl || '',
					deviceCode: info.deviceCode || prev?.deviceCode || '',
					loginCommand: info.loginCommand || prev?.loginCommand || '',
					inputPlaceholder: info.inputPlaceholder ?? prev?.inputPlaceholder ?? '',
					submitLabel: info.submitLabel ?? prev?.submitLabel ?? '',
					message: info.message ?? '已在浏览器中打开官方登录页，完成后将自动返回。',
					error: '',
				}))
				return
			}
			clearFlowTimer()
			if (info.status === 'authenticated' || body.authenticated === true) {
				finishAuthenticated(info, info.isNew ?? fallbackIsNew)
				return
			}
			if (info.status === 'cancelled' || info.status === 'idle') {
				closeAuthPopup()
				setLoginFlow(null)
				setNewLabel('')
				return
			}
			closeAuthPopup()
			setLoginFlow((prev: any) => ({
				...(prev ?? {}),
				phase: 'failed',
				error: body.error ?? info.error ?? info.message ?? `HTTP ${status}`,
			}))
		} catch (error) {
			if (!mounted.current || token !== flowToken.current) return
			clearFlowTimer()
			closeAuthPopup()
			setLoginFlow((prev: any) => ({
				...(prev ?? {}),
				phase: 'failed',
				error: `登录状态查询失败：${messageOf(error)}`,
			}))
		} finally {
			flowPolling.current = false
		}
	}
	const startLoginFlow = async ({ accountId = '', label = '', methodId = '' }: any = {}) => {
		if (busy) return
		stopFlowPoll()
		closeAuthPopup()
		const token = flowToken.current + 1
		flowToken.current = token
		const isNew = accountId.length === 0
		const chosen = methodId ? loginMethods.find((m: any) => m.id === methodId) : loginMethods[0]
		setNotice(null)
		setCopiedHint('')
		setLoginFlow({
			phase: 'starting',
			strategy: chosen?.strategy ?? provider.loginStrategy ?? 'cli-browser',
			autoOpensBrowser: chosen?.autoOpensBrowser ?? provider.loginAutoOpensBrowser === true,
			accountId,
			isNew,
			label,
			methodId: chosen?.id ?? methodId,
			methodLabel: chosen?.label ?? '',
			authUrl: '',
			deviceCode: '',
			loginCommand: '',
			inputPlaceholder: '',
			submitLabel: '',
			message: '正在启动官方登录…',
			error: '',
		})
		try {
			const payload: any = { action: 'login-flow-start', provider: provider.id }
			if (accountId.length > 0) payload.accountId = accountId
			if (label.length > 0) payload.label = label
			if (chosen?.id || methodId) payload.methodId = chosen?.id || methodId
			const { status, body } = await postExternalAgentAction(payload)
			if (!mounted.current || token !== flowToken.current) return
			adopt(body)
			const info = body.login !== null && typeof body.login === 'object' ? body.login : {}
			if (body.duplicate === true || info.status === 'duplicate') {
				stopFlowPoll()
				closeAuthPopup()
				const message = body.error ?? info.error ?? info.message ?? '该账号已添加过，无需重复添加。'
				setLoginFlow((prev: any) => ({
					...(prev ?? {}),
					phase: 'duplicate',
					authUrl: '',
					deviceCode: '',
					loginCommand: '',
					error: message,
					message,
				}))
				return
			}
			if (body.ok !== true || info.status === 'failed') {
				setLoginFlow((prev: any) => ({
					...(prev ?? {}),
					phase: 'failed',
					error: body.error ?? info.error ?? info.message ?? `HTTP ${status}`,
				}))
				return
			}
			if (info.status === 'authenticated') {
				finishAuthenticated(info, info.isNew ?? isNew)
				return
			}
			maybeOpenAuthPopup(info.authUrl, info.autoOpensBrowser, info.browserOpened)
			if (info.deviceCode) autoCopyDeviceCode(info.deviceCode)
			setLoginFlow({
				phase: 'waiting',
				strategy: info.strategy ?? chosen?.strategy ?? provider.loginStrategy ?? 'cli-browser',
				mode: info.mode ?? '',
				autoOpensBrowser: info.autoOpensBrowser ?? chosen?.autoOpensBrowser ?? provider.loginAutoOpensBrowser === true,
				browserOpened: info.browserOpened ?? false,
				accountId: info.accountId ?? accountId,
				isNew: info.isNew ?? isNew,
				label,
				methodId: info.methodId ?? chosen?.id ?? methodId,
				methodLabel: info.methodLabel ?? chosen?.label ?? '',
				authUrl: info.authUrl ?? '',
				deviceCode: info.deviceCode ?? '',
				loginCommand: info.loginCommand ?? '',
				inputPlaceholder: info.inputPlaceholder ?? '',
				submitLabel: info.submitLabel ?? '',
				message: info.message ?? '已在浏览器中打开官方登录页，完成后将自动返回。',
				error: '',
			})
			if (info.mode !== 'manual') {
				flowPoll.current = setInterval(() => { void pollLoginFlow(token, isNew) }, 600)
			}
		} catch (error) {
			if (mounted.current && token === flowToken.current) {
				setLoginFlow((prev: any) => ({
					...(prev ?? {}),
					phase: 'failed',
					error: messageOf(error),
				}))
			}
		}
	}
	const submitManualAuthCode = async () => {
		const trimmed = manualCode.trim()
		if (busy || !trimmed) return
		setBusy(true)
		try {
			const { status, body } = await postExternalAgentAction({
				action: 'login-flow-submit',
				provider: provider.id,
				code: trimmed,
				label: loginFlow?.label || '',
			})
			if (!mounted.current) return
			adopt(body)
			const info = body.login !== null && typeof body.login === 'object' ? body.login : {}
			if (body.duplicate === true || info.status === 'duplicate') {
				const message = body.error ?? info.error ?? info.message ?? '该账号已添加过，无需重复添加。'
				setManualCode('')
				setLoginFlow((prev: any) => ({ ...(prev ?? {}), phase: 'duplicate', error: message, message }))
				return
			}
			if (body.ok === true) {
				finishAuthenticated(info, loginFlow?.isNew ?? true)
				return
			}
			setManualCode('')
			setLoginFlow((prev: any) => ({
				...(prev ?? {}),
				phase: 'failed',
				error: body.error ?? info.error ?? info.message ?? `HTTP ${status}`,
			}))
		} catch (error) {
			if (mounted.current) {
				setManualCode('')
				setLoginFlow((prev: any) => ({ ...(prev ?? {}), phase: 'failed', error: messageOf(error) }))
			}
		} finally {
			if (mounted.current) setBusy(false)
		}
	}
	const cancelLoginFlow = async () => {
		const wasActive = loginFlow !== null && (loginFlow.phase === 'starting' || loginFlow.phase === 'waiting')
		stopFlowPoll()
		flowToken.current += 1
		closeAuthPopup()
		setLoginFlow(null)
		setCopiedHint('')
		setNewLabel('')
		setManualCode('')
		setConfirmRemoveProvider(null)
		if (wasActive) {
			try {
				const { body } = await postExternalAgentAction({ action: 'login-flow-cancel', provider: provider.id })
				adopt(body)
			} catch {}
		}
	}
	const openLoginPopup = ({ accountId = '', label = '' }: any = {}) => {
		if (busy) return
		setNotice(null)
		setCopiedHint('')
		if (loginMethods.length > 1) {
			setLoginFlow({
				phase: 'choose',
				strategy: provider.loginStrategy ?? 'cli-browser',
				autoOpensBrowser: provider.loginAutoOpensBrowser === true,
				accountId,
				isNew: accountId.length === 0,
				label,
				methodId: loginMethods[0]?.id ?? '',
				methodLabel: loginMethods[0]?.label ?? '',
				authUrl: '',
				deviceCode: '',
				loginCommand: '',
				inputPlaceholder: '',
				submitLabel: '',
				message: '',
				error: '',
			})
			return
		}
		void startLoginFlow({ accountId, label, methodId: loginMethods[0]?.id ?? '' })
	}
	const addAccount = () => {
		if (busy) return
		setNewLabel('')
		openLoginPopup({ accountId: '', label: '' })
	}
	const copyLoginText = async (text: any, kind: any) => {
		if (!text) return
		try {
			if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
				await navigator.clipboard.writeText(text)
			}
			if (mounted.current) setCopiedHint(kind)
		} catch {}
	}
	const activateAccount = async (a: any) => {
		await runAction({ action: 'activate', provider: provider.id, accountId: a.id }, `已将「${a.label}」设为当前账号。`)
	}
	const beginRename = (a: any) => {
		setRenamingId(a.id)
		setRenameValue(a.rawLabel ?? a.label)
	}
	const saveRename = async (a: any) => {
		const label = renameValue.trim()
		if (label.length === 0) {
			setNotice({ ok: false, text: '账号名称不能为空。' })
			return
		}
		const result = await runAction({ action: 'rename', provider: provider.id, accountId: a.id, label }, `账号已重命名为「${label}」。`)
		if (result !== undefined) { setRenamingId(null); setRenameValue('') }
	}
	const removeAccount = async (a: any) => {
		const result = await runAction({ action: 'remove-account', provider: provider.id, accountId: a.id }, `已移除账号「${a.label}」。`)
		if (result === undefined) return
		setConfirmRemoveId(null)
		if (renamingId === a.id) { setRenamingId(null); setRenameValue('') }
		if (loginFlow !== null && loginFlow.accountId === a.id) {
			void cancelLoginFlow()
		}
		setTestResults((previous: any) => {
			if (!Object.hasOwn(previous, a.id)) return previous
			const next = { ...previous }
			delete next[a.id]
			return next
		})
	}
	const setExternalLoadBalance = async (enabled: any) => {
		if (busy) return
		const result = await runAction(
			{ action: 'set-load-balance', provider: provider.id, enabled },
			enabled ? '已开启多账号负载均衡。' : '已关闭多账号负载均衡。',
		)
		if (result !== undefined) setLoadBalance(enabled === true)
	}
	const testAccount = async (a: any) => {
		if (busy) return
		setBusy(true)
		setTestingId(a.id)
		setNotice(null)
		setTestResults((previous: any) => ({ ...previous, [a.id]: { status: 'running', ok: true, text: '正在执行 ACP initialize 握手…' } }))
		try {
			const { status, body } = await postExternalAgentAction({ action: 'test', provider: provider.id, accountId: a.id })
			adopt(body)
			if (!mounted.current) return
			if (body.ok === true) {
				const name = typeof body.agentName === 'string' && body.agentName.length > 0 ? body.agentName : provider.name
				const version = typeof body.agentVersion === 'string' && body.agentVersion.length > 0 ? `（版本 ${body.agentVersion}）` : ''
				const elapsed = typeof body.elapsedMs === 'number' ? body.elapsedMs : '未知'
				const usedCommand = typeof body.command === 'string' && body.command.length > 0 ? `，命令 ${body.command}` : ''
				setTestResults((previous: any) => ({ ...previous, [a.id]: { status: 'ok', ok: true, text: `握手成功：${name}${version} · ${elapsed} ms${usedCommand}` } }))
			} else {
				setTestResults((previous: any) => ({ ...previous, [a.id]: { status: 'error', ok: false, text: `握手失败：${body.error ?? `HTTP ${status}`}` } }))
			}
		} catch (error) {
			if (mounted.current) setTestResults((previous: any) => ({ ...previous, [a.id]: { status: 'error', ok: false, text: `握手失败：${messageOf(error)}` } }))
		} finally {
			if (mounted.current) { setBusy(false); setTestingId(null) }
		}
	}
	const removeProvider = async ({ force = false }: { force?: boolean } = {}) => {
		if (busy) return
		const activeLogin = loginFlow !== null && (loginFlow.phase === 'starting' || loginFlow.phase === 'waiting')
		if (activeLogin && !force) {
			setConfirmRemoveProvider({
				message: `${provider.name} 当前有登录流程正在进行中，确认移除将取消登录并删除该提供商。`,
			})
			return
		}
		setBusy(true)
		setNotice(null)
		try {
			const payload: any = { action: 'remove-provider', provider: provider.id }
			if (force) payload.force = true
			const { status, body } = await postExternalAgentAction(payload)
			if (status === 409 && body?.code === 'LOGIN_IN_PROGRESS' && !force) {
				if (mounted.current) {
					setConfirmRemoveProvider({
						message: body.error ?? `${provider.name} 当前有登录流程正在进行中，确认移除将取消登录并删除该提供商。`,
					})
					setBusy(false)
				}
				return
			}
			if (body.ok !== true) throw new Error(body.error ?? `HTTP ${status}`)
			adopt(body)
			setConfirmRemoveProvider(null)
			stopFlowPoll()
			flowToken.current += 1
			closeAuthPopup()
			setLoginFlow(null)
			notifyExternalAgentsChanged()
			notifyAccountsChanged({ provider: provider.id })
			if (typeof onClose === 'function') onClose()
		} catch (error) {
			if (mounted.current) { setNotice({ ok: false, text: messageOf(error) }); setBusy(false) }
		}
	}
	const openCustomEditor = () => {
		if (busy) return
		if (agentEditing) {
			setAgentEditing(false)
			setAgentEditError(null)
			return
		}
		setAgentEditName(provider.name ?? '')
		setAgentEditCommand(provider.command ?? '')
		setAgentEditArgs(formatAcpArgsInput(provider.acpArgs))
		setAgentEditEnvRows(staticEnvToRows(provider.staticEnv))
		setAgentEditError(null)
		setAgentEditing(true)
	}
	const saveCustomAgentConfig = async () => {
		if (busy) return
		const envResult = rowsToCustomStaticEnv(agentEditEnvRows, t)
		if (!envResult.ok) {
			setAgentEditError(envResult.message)
			return
		}
		const argsResult = parseAcpArgsInput(agentEditArgs)
		if (!argsResult.ok) {
			setAgentEditError(t('customAgentArgsInvalid'))
			return
		}
		const name = agentEditName.trim()
		const command = agentEditCommand.trim()
		if (command.length === 0) {
			setAgentEditError(t('customAgentCommandRequired'))
			return
		}
		setAgentEditError(null)
		const result = await runAction({
			action: 'update-custom-provider',
			provider: provider.id,
			name,
			command,
			acpArgs: argsResult.args,
			staticEnv: envResult.env,
		}, t('customAgentSaved'))
		if (result !== undefined) setAgentEditing(false)
	}
	const submitCustomAddAccount = async () => {
		if (busy) return
		const result = await runAction({ action: 'add-account', provider: provider.id, label: agentAddLabel.trim() }, t('accountAdded'))
		if (result !== undefined) {
			setAgentAddOpen(false)
			setAgentAddLabel('')
		}
	}
	const accounts = Array.isArray(provider.accounts) ? provider.accounts : []
	const needsRemoveConfirm = (a: any) => a.active === true || accounts.length <= 1
	const removeConfirmText = (a: any) => {
		if (accounts.length <= 1) return `这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「${a.label}」吗？`
		const next = accounts.find((item: any) => item.id !== a.id)
		return `「${a.label}」是当前默认账号，移除后将切换为「${next ? next.label : ''}」，确认移除吗？`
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
	const loginFlowActive = loginFlow !== null && (loginFlow.phase === 'starting' || loginFlow.phase === 'waiting')
	const rows = accounts.map((a: any) => {
		const testResult = testResults[a.id]
		return h('div', {
			key: a.id,
			className: 'ps-row ps-accountRow',
			'data-external-agent-account': a.id,
			style: { flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', gap: '6px', minHeight: 0, padding: '10px 0' },
		},
			h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
				h('div', { className: 'ps-accountIdentity' },
					h('span', { className: 'ps-accountName' }, a.label),
					a.alias && a.email && a.alias !== a.email ? h('span', { className: 'ps-count' }, a.email) : null,
					a.active ? h('span', { className: 'ps-tag ps-ok' }, '当前') : null,
					a.inUse === true ? h('span', { className: 'ps-tag', 'data-account-in-use': 'true' }, '使用中') : null,
					a.authPresent ? h('span', { className: 'ps-tag ps-ok' }, '已登录') : h('span', { className: 'ps-tag' }, '未登录'),
					a.route ? h('span', { className: 'ps-count', 'data-external-agent-route': a.id }, a.route) : null),
				h('div', { className: 'ps-rowActions', style: { flexWrap: 'wrap' } },
					!a.active ? h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, 'data-external-agent-action': 'activate', onClick: () => { void activateAccount(a) } }, '设为当前') : null,
					provider.custom === true
						? null
						: h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy || loginFlowActive, 'data-external-agent-action': 'login', onClick: () => openLoginPopup({ accountId: a.id, label: a.rawLabel ?? a.label }) }, a.authPresent ? '重新登录' : '登录'),
					h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-external-agent-action': 'rename', onClick: () => beginRename(a) }, '重命名'),
					h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-external-agent-action': 'test', onClick: () => { void testAccount(a) } }, testingId === a.id ? '测试中…' : '测试连接'),
					h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-external-agent-action': 'remove-account', onClick: () => { requestRemoveAccount(a) } }, '移除'))),
			renamingId === a.id ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
				h('input', {
					className: 'pa-input',
					type: 'text',
					value: renameValue,
					maxLength: 80,
					disabled: busy,
					autoFocus: true,
					'aria-label': '账号名称',
					placeholder: '账号名称',
					style: { flex: 1, minWidth: 0 },
					onChange: (event: any) => setRenameValue(event.target.value),
					onKeyDown: (event: any) => {
						if (event.key === 'Enter' && !busy && renameValue.trim().length > 0) { event.preventDefault(); void saveRename(a) }
					},
				}),
				h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy || renameValue.trim().length === 0, onClick: () => { void saveRename(a) } }, '保存'),
				h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, onClick: () => { setRenamingId(null); setRenameValue('') } }, '取消')) : null,
			confirmRemoveId === a.id ? h('div', { key: 'confirm-remove', 'data-confirm-remove': a.id, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
				h('p', { className: 'pa-hint', style: { margin: 0, flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' } }, removeConfirmText(a)),
				h('button', { type: 'button', className: 'ps-textBtn danger', disabled: busy, 'data-confirm-remove-submit': a.id, onClick: () => { setConfirmRemoveId(null); void removeAccount(a) } }, '确认移除'),
				h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-confirm-remove-cancel': a.id, onClick: () => setConfirmRemoveId(null) }, '取消')) : null,
			testResult === undefined ? null : h('p', { className: testResult.ok ? 'pa-hint' : 'pa-error', role: testResult.ok ? 'status' : 'alert', 'data-external-agent-test-result': testResult.status, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, testResult.text),
			a.home ? h('p', { className: 'pa-hint', style: { margin: 0, overflowWrap: 'anywhere', userSelect: 'all' } }, a.home) : null)
	})
	const cliStatus = h('p', { className: 'pa-hint', role: 'status', 'data-external-agent-cli': provider.launchSource, style: { margin: 0, overflowWrap: 'anywhere' } }, externalAgentCliStatusText(provider))
	const commandActionBar = h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' } },
		h('button', {
			type: 'button',
			className: 'ps-textBtn',
			disabled: busy,
			'data-external-agent-toggle-command': 'true',
			onClick: () => {
				if (editingCommand) {
					setCommand(provider.command ?? '')
					setEditingCommand(false)
					return
				}
				setCommand(provider.command ?? '')
				setEditingCommand(true)
			},
		}, provider.command ? '修改路径' : '自定义路径'),
		provider.supportsIsolatedAccounts !== true
			? null
			: h('button', { type: 'button', className: 'ps-add', disabled: busy, 'data-external-agent-add-account': 'true', onClick: () => addAccount() }, '添加账号'))
	const commandEditor = editingCommand
		? h('div', { key: 'command-editor', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
			h('input', {
				className: 'pa-input',
				type: 'text',
				value: command,
				disabled: busy,
				spellCheck: false,
				autoFocus: true,
				placeholder: '自定义命令路径（留空恢复自动检测）',
				'aria-label': '自定义命令路径',
				'data-external-agent-command': 'true',
				style: { flex: 1, minWidth: 0 },
				onChange: (event: any) => setCommand(event.target.value),
				onKeyDown: (event: any) => { if (event.key === 'Enter' && !busy) { event.preventDefault(); void saveCommand() } },
			}),
			h('button', {
				type: 'button',
				className: 'ps-textBtn accent',
				disabled: busy,
				'data-external-agent-save-command': 'true',
				onClick: () => { void saveCommand() },
			}, '保存'),
			h('button', {
				type: 'button',
				className: 'ps-textBtn',
				disabled: busy,
				'data-external-agent-cancel-command': 'true',
				onClick: () => {
					setCommand(provider.command ?? '')
					setEditingCommand(false)
				},
			}, '取消'))
		: null
	const loginCliHints = []
	if (provider.loginSharesCli === false && provider.loginCliPresent !== true) {
		loginCliHints.push(h('p', {
			key: 'login-cli-separate',
			className: 'pa-hint',
			'data-external-agent-login-cli-hint': 'separate',
			style: { margin: 0, overflowWrap: 'anywhere' },
		}, `登录需本机安装官方 ${(String(provider.loginCommandText || '').trim().split(/\s+/)[0] || 'CLI')} CLI 并加入 PATH（托管包与自定义命令路径仅用于运行入口）。`))
	}
	if (provider.loginViaNpx === true) {
		loginCliHints.push(h('p', {
			key: 'login-cli-npx',
			className: 'pa-hint',
			'data-external-agent-login-cli-hint': 'npx',
			style: { margin: 0, overflowWrap: 'anywhere' },
		}, '当前仅检测到 npx，建议先点上方「安装」获取托管版以获得更稳定的登录体验。'))
	}
	const editField = (key: any, id: any, label: any, control: any, hint?: any) => h(Field, { key, id, label, ...(hint === undefined ? {} : { hint }) }, control)
	const customAcpSummary = [provider.command, ...(Array.isArray(provider.acpArgs) ? provider.acpArgs : [])]
		.filter((part: any) => typeof part === 'string' && part.length > 0)
		.join(' ')
	const customHeader = isCustomAgent
		? h('div', { key: 'custom-agent-header', 'data-custom-agent-header': 'true', style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
			h('div', { key: 'summary', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px', minWidth: 0 } },
				h('code', {
					'data-custom-agent-command-summary': 'true',
					style: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0, userSelect: 'all' },
				}, customAcpSummary || '—'),
				h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
					h('button', {
						type: 'button',
						className: 'ps-textBtn accent',
						disabled: busy,
						'data-custom-agent-edit': 'true',
						'aria-expanded': agentEditing,
						onClick: openCustomEditor,
					}, t('customAgentEdit')),
					provider.supportsIsolatedAccounts !== false
						? h('button', {
							type: 'button',
							className: 'ps-add',
							disabled: busy,
							'data-custom-agent-add-account': 'true',
							'aria-expanded': agentAddOpen,
							onClick: () => {
								if (busy) return
								setAgentAddOpen((open: any) => !open)
								setAgentAddLabel('')
							},
						}, t('customAgentAddAccount'))
						: null)),
			typeof provider.summary === 'string' && provider.summary.trim().length > 0
				? h('p', { key: 'summary-text', className: 'pa-hint', 'data-custom-agent-provider-summary': 'true', style: { margin: 0, overflowWrap: 'anywhere' } }, provider.summary)
				: null,
			agentAddOpen
				? h('div', { key: 'add-account', 'data-custom-agent-add-form': 'true', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
					h('input', {
						className: 'pa-input',
						type: 'text',
						value: agentAddLabel,
						maxLength: 80,
						disabled: busy,
						placeholder: t('customAgentAccountLabelPlaceholder'),
						'aria-label': t('customAgentAccountLabelPlaceholder'),
						'data-custom-agent-account-label': 'true',
						style: { flex: '1 1 180px', minWidth: 0 },
						onChange: (event: any) => setAgentAddLabel(event.target.value),
						onKeyDown: (event: any) => { if (event.key === 'Enter' && !busy) { event.preventDefault(); void submitCustomAddAccount() } },
					}),
					h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, 'data-custom-agent-add-account-submit': 'true', onClick: () => { void submitCustomAddAccount() } }, t('customAgentConfirm')),
					h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-custom-agent-add-account-cancel': 'true', onClick: () => { setAgentAddOpen(false); setAgentAddLabel('') } }, t('cancel')))
				: null,
			agentEditing
				? h('div', { key: 'editor', 'data-custom-agent-editor': 'true', style: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px', border: '1px solid var(--dsw-alias-border-l2, #eef0f3)', borderRadius: '8px', minWidth: 0 } },
					h('div', { className: 'pah-grid' },
						editField('name', `${customFieldId}-name`, t('customAgentName'), h('input', {
							id: `${customFieldId}-name`,
							className: 'pa-input',
							type: 'text',
							value: agentEditName,
							disabled: busy,
							placeholder: t('customAgentNamePlaceholder'),
							'data-custom-agent-name': 'true',
							'data-custom-agent-edit-name': 'true',
							onChange: (event: any) => setAgentEditName(event.target.value),
						})),
						editField('command', `${customFieldId}-command`, t('customAgentCommand'), h('input', {
							id: `${customFieldId}-command`,
							className: 'pa-input',
							type: 'text',
							value: agentEditCommand,
							disabled: busy,
							spellCheck: false,
							placeholder: t('customAgentCommandPlaceholder'),
							'data-custom-agent-command': 'true',
							'data-custom-agent-edit-command': 'true',
							onChange: (event: any) => setAgentEditCommand(event.target.value),
						}), t('customAgentCommandHint')),
						editField('args', `${customFieldId}-args`, t('customAgentArgs'), h('input', {
							id: `${customFieldId}-args`,
							className: 'pa-input',
							type: 'text',
							value: agentEditArgs,
							disabled: busy,
							spellCheck: false,
							placeholder: t('customAgentArgsPlaceholder'),
							'data-custom-agent-args': 'true',
							'data-custom-agent-edit-args': 'true',
							onChange: (event: any) => setAgentEditArgs(event.target.value),
						}), t('customAgentArgsHint')),
				h('div', { key: 'env', style: { gridColumn: '1 / -1', minWidth: 0 } },
					editField('env', `${customFieldId}-env`, t('customAgentEnv'), h(EnvVarListEditor, {
						t,
						rows: agentEditEnvRows,
						onChange: setAgentEditEnvRows,
						disabled: busy,
						edit: true,
					}), t('customAgentEnvHint')))),
					agentEditError === null
						? null
						: h('p', { key: 'edit-error', className: 'pa-error', role: 'alert', 'data-custom-agent-edit-error': 'true', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, agentEditError),
					h('div', { key: 'edit-actions', style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '8px' } },
						h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-custom-agent-cancel': 'true', onClick: () => { setAgentEditing(false); setAgentEditError(null) } }, t('cancel')),
						h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, 'data-custom-agent-save': 'true', onClick: () => { void saveCustomAgentConfig() } }, t('customAgentSave'))))
				: null)
		: null
	const body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
		isCustomAgent ? customHeader : h(AgentClientPanel, { key: 'agent-client', providerId: provider.id, customCommand: command, onChanged: () => { void refreshExternalProvider() }, fallback: cliStatus }),
		...(isCustomAgent ? [] : loginCliHints),
		accounts.length >= 2 || loadBalance === true
			? h(LoadBalanceRow, {
				testAttribute: 'data-external-agent-load-balance',
				testValue: provider.id,
				checked: loadBalance === true,
				disabled: busy,
				onToggle: (enabled: any) => { void setExternalLoadBalance(enabled) },
			})
			: null,
		notice === null ? null : h('p', { className: notice.ok ? 'pa-hint' : 'pa-error', role: notice.ok ? 'status' : 'alert', 'data-external-agent-notice': notice.ok ? 'ok' : 'error', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, notice.text),
		isCustomAgent ? null : commandActionBar,
		isCustomAgent ? null : commandEditor,
		accounts.length === 0
			? h('p', { className: 'pa-hint', style: { margin: 0 } }, '暂无账号')
			: h('div', { className: 'ps-accountsDialog' }, rows),
		confirmRemoveProvider !== null
			? h('div', {
				key: 'confirm-remove-provider',
				'data-confirm-remove-provider': provider.id,
				style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l2, #eef0f3)', minWidth: 0 },
			},
				h('p', { className: 'pa-error', role: 'alert', style: { margin: 0, flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' } }, confirmRemoveProvider.message),
				h('button', { type: 'button', className: 'ps-textBtn danger', disabled: busy, 'data-confirm-remove-provider-submit': provider.id, onClick: () => { void removeProvider({ force: true }) } }, '确认移除'),
				h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-confirm-remove-provider-cancel': provider.id, onClick: () => setConfirmRemoveProvider(null) }, '取消'))
			: h('div', { style: { display: 'flex', justifyContent: 'flex-end', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l2, #eef0f3)' } },
				h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-external-agent-remove-provider': provider.id, style: { color: 'var(--dsw-alias-state-error-primary)' }, onClick: () => { void removeProvider() } }, '移除提供商')))
	const handleClose = () => {
		if (busy) return
		setConfirmRemoveId(null)
		if (loginFlow !== null) void cancelLoginFlow()
		onClose()
	}
	const loginModal = loginFlow === null
		? null
		: h(Modal, {
			t,
			title: loginFlow.phase !== 'choose' && loginFlow.methodLabel ? `登录 ${provider.name} · ${loginFlow.methodLabel}` : `登录 ${provider.name}`,
			onClose: () => { void cancelLoginFlow() },
			busy: false,
		},
		h('div', { className: 'pah-loginBox', 'data-external-agent-login-modal': provider.id },
			loginFlow.phase === 'choose'
				? h(React.Fragment, null,
					h('p', { className: 'pa-hint', style: { margin: 0 } }, '选择官方登录方式：'),
					loginFlow.isNew === true
						? h('input', {
							className: 'pa-input',
							type: 'text',
							value: newLabel,
							maxLength: 80,
							disabled: busy,
							placeholder: '账号备注（可选）',
							'aria-label': '账号备注',
							'data-external-agent-new-label': 'true',
							style: { minWidth: 0 },
							onChange: (event: any) => setNewLabel(event.target.value),
						})
						: null,
					h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
						loginMethods.map((method: any) => h('button', {
							key: method.id,
							type: 'button',
							className: 'ps-add',
							'data-external-agent-login-method': method.id,
							style: { width: '100%' },
							onClick: () => {
								const label = loginFlow.isNew === true ? newLabel.trim() : loginFlow.label
								void startLoginFlow({ accountId: loginFlow.accountId, label, methodId: method.id })
							},
						}, method.label))))
				: null,
			loginFlow.phase === 'starting' || loginFlow.phase === 'waiting'
				? h(React.Fragment, null,
					h('p', { className: 'pa-hint', role: 'status', 'data-external-agent-login-status': loginFlow.phase, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, loginFlow.message),
					loginFlow.deviceCode
						? h('div', { className: 'pah-loginCodeRow' },
							h('code', { className: 'pah-loginCode', 'data-external-agent-device-code': 'true' }, loginFlow.deviceCode),
							h('button', { type: 'button', className: 'ps-textBtn accent', 'data-external-agent-copy-code': 'true', onClick: () => { void copyLoginText(loginFlow.deviceCode, 'code') } }, copiedHint === 'code' ? '已复制' : '复制设备码'))
						: null,
					loginFlow.loginCommand
						? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
							h('code', { className: 'pah-loginCmd', 'data-external-agent-login-command': 'true' }, loginFlow.loginCommand),
							h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
								h('button', { type: 'button', className: 'ps-textBtn accent', 'data-external-agent-copy-command': 'true', onClick: () => { void copyLoginText(loginFlow.loginCommand, 'command') } }, copiedHint === 'command' ? '已复制' : '复制命令')))
						: null,
					loginFlow.mode === 'manual'
						? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', minWidth: 0 } },
							h('input', {
								className: 'pa-input',
								type: loginFlow.strategy === 'cli-stdin-secret' ? 'password' : 'text',
								value: manualCode,
								disabled: busy,
								placeholder: loginFlow.inputPlaceholder || '粘贴授权码',
								'aria-label': loginFlow.inputPlaceholder || '粘贴授权码',
								'data-external-agent-manual-code': 'true',
								style: { flex: '1 1 180px', minWidth: 0 },
								onChange: (event: any) => setManualCode(event.target.value),
								onKeyDown: (event: any) => { if (event.key === 'Enter' && !busy && manualCode.trim()) { event.preventDefault(); void submitManualAuthCode() } },
							}),
							h('button', {
								type: 'button',
								className: 'ps-add',
								disabled: busy || !manualCode.trim(),
								'data-external-agent-manual-submit': 'true',
								onClick: () => { void submitManualAuthCode() },
							}, loginFlow.submitLabel || '提交授权码'))
						: null,
					h('div', { className: 'pah-loginFooter' },
						loginFlow.authUrl
							? h('a', { href: loginFlow.authUrl, target: '_blank', rel: 'noopener noreferrer', className: 'pah-loginFallback', 'data-external-agent-auth-url': 'true', style: { marginRight: 'auto' } }, loginFlow.strategy === 'cli-stdin-secret' ? '前往获取 API Key' : '未弹出？重新打开')
							: null,
						h('button', { type: 'button', className: 'ps-textBtn', 'data-external-agent-login-cancel': 'true', onClick: () => { void cancelLoginFlow() } }, '取消')))
				: null,
			loginFlow.phase === 'failed' || loginFlow.phase === 'duplicate'
				? h(React.Fragment, null,
					h('p', { className: 'pa-error', role: 'alert', 'data-external-agent-login-status': loginFlow.phase, 'data-external-agent-login-error': 'true', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, loginFlow.error || loginFlow.message || '官方登录未完成'),
					h('div', { className: 'pah-loginFooter' },
						h('button', { type: 'button', className: 'ps-add', 'data-external-agent-login-retry': 'true', onClick: () => { void startLoginFlow({ accountId: loginFlow.isNew ? '' : loginFlow.accountId, label: loginFlow.label, methodId: loginFlow.methodId }) } }, '重试'),
						h('button', { type: 'button', className: 'ps-textBtn', 'data-external-agent-login-cancel': 'true', onClick: () => { void cancelLoginFlow() } }, '关闭')))
				: null))
	return h(React.Fragment, null, h(Modal, { t, title: `${provider.name} 账号`, onClose: handleClose, busy }, body), loginModal)
}
