/**
 * Managed client install/upgrade/conflict controls shared by the Grok and
 * external Agent surfaces. Renders nothing for non-managed clients or when
 * the Host does not expose /api/provider-agent-clients.
 */
import { AGENT_CLIENTS_CHANGED_EVENT } from '../../constants.ts'
import { messageOf } from '../../lib/format.ts'
import { React, h } from '../../lib/react-env.ts'
import { agentClientPhaseLabel, agentsStore, fetchAgentClients, notifyAgentClientsChanged, postAgentClientAction } from '../../stores/agents-store.ts'
export function AgentClientPanel({ providerId, customCommand, onChanged, compact = false, fallback = null }: any) {
	const [snapshot, setSnapshot] = React.useState(null)
	const [unavailable, setUnavailable] = React.useState(false)
	const [busyAction, setBusyAction] = React.useState(null)
	const [notice, setNotice] = React.useState(null)
	const [installConflict, setInstallConflict] = React.useState(null)
	const mounted = React.useRef(true)
	const pollTimer = React.useRef(null)
	const polling = React.useRef(false)
	const providerRef = React.useRef(undefined)
	const snapshotRef = React.useRef(snapshot)
	const onChangedRef = React.useRef(onChanged)
	const suppressOwnEvent = React.useRef(false)
	onChangedRef.current = onChanged
	snapshotRef.current = snapshot
	const stopPolling = React.useCallback(() => {
		if (pollTimer.current !== null) {
			clearInterval(pollTimer.current)
			pollTimer.current = null
		}
	}, [])
	const broadcast = React.useCallback(() => {
		suppressOwnEvent.current = true
		try {
			notifyAgentClientsChanged()
			if (typeof onChangedRef.current === 'function') onChangedRef.current()
		} finally {
			suppressOwnEvent.current = false
		}
	}, [])
	const applySnapshot = React.useCallback((data: any) => {
		if (data === null || typeof data !== 'object') return
		snapshotRef.current = data
		if (mounted.current) setSnapshot(data)
	}, [])
	const refreshSnapshot = React.useCallback(async () => {
		const data = await fetchAgentClients(true)
		if (!mounted.current) return data
		if (data === null) {
			setUnavailable(true)
			return null
		}
		setUnavailable(false)
		const previous = providerRef.current
		const next = Array.isArray(data.providers) ? data.providers.find((candidate: any) => candidate.id === providerId) : undefined
		applySnapshot(data)
		if (next?.managedInstalled === true) setInstallConflict(null)
		if (previous?.job?.status === 'running' && next?.job?.status !== 'running') {
			stopPolling()
			broadcast()
		}
		return data
	}, [providerId, applySnapshot, stopPolling, broadcast])
	const provider = snapshot !== null && Array.isArray(snapshot.providers) ? snapshot.providers.find((candidate: any) => candidate.id === providerId) : undefined
	providerRef.current = provider
	const runningJob = provider?.job?.status === 'running' ? provider.job : null
	const runningJobId = runningJob?.id ?? null
	const pollOnce = React.useCallback(async () => {
		if (!mounted.current || polling.current) return
		polling.current = true
		try {
			await refreshSnapshot()
		} finally {
			polling.current = false
		}
	}, [refreshSnapshot])
	React.useEffect(() => {
		mounted.current = true
		let alive = true
		const load = async () => {
			const data = await fetchAgentClients(true)
			if (!alive || !mounted.current) return
			if (data === null) {
				setUnavailable(true)
				return
			}
			setUnavailable(false)
			applySnapshot(data)
		}
		void load()
		const target = typeof window !== 'undefined' ? window : undefined
		const onClientsEvent = () => {
			if (!suppressOwnEvent.current) void refreshSnapshot()
		}
		if (typeof target?.addEventListener === 'function') target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsEvent)
		return () => {
			alive = false
			mounted.current = false
			if (pollTimer.current !== null) {
				clearInterval(pollTimer.current)
				pollTimer.current = null
			}
			if (typeof target?.removeEventListener === 'function') target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsEvent)
		}
	}, [providerId, applySnapshot, refreshSnapshot])
	React.useEffect(() => {
		if (runningJobId === null) return undefined
		stopPolling()
		pollTimer.current = setInterval(() => { void pollOnce() }, 1000)
		return () => { stopPolling() }
	}, [runningJobId, providerId, pollOnce, stopPolling])
	if (snapshot === null || unavailable || provider === undefined || provider.installKind !== 'managed') return fallback

	const hasCustomCommand = typeof customCommand === 'string' && customCommand.trim().length > 0
	const adoptedSystem = !hasCustomCommand && provider.managedInstalled !== true && provider.systemInstalled === true
	const manualSystem = !hasCustomCommand && provider.managedInstalled === true && provider.systemInstalled === true && provider.sourcePreference === 'system'
	const effectiveSource = hasCustomCommand
		? 'custom'
		: (adoptedSystem || manualSystem)
			? 'system'
			: (typeof provider.effectiveSource === 'string' && provider.effectiveSource.length > 0 ? provider.effectiveSource : 'missing')
	const managedVersion = provider.managedVersion || provider.managed?.version || ''
	const lockedVersion = provider.lockedVersion ?? ''
	const effectiveText = effectiveSource === 'custom'
		? '自定义路径'
		: effectiveSource === 'managed'
			? ((managedVersion || lockedVersion) ? `托管 v${managedVersion || lockedVersion}` : '托管')
			: effectiveSource === 'system'
				? (provider.systemVersion ? `本机 v${provider.systemVersion}` : '本机')
				: effectiveSource === 'npx'
					? 'npx'
					: effectiveSource === 'external'
						? '外部'
						: '未安装'
	const updateAvailable = provider.managedInstalled === true && Boolean(provider.lockedVersion) && provider.managedVersion !== provider.lockedVersion
	const platformSupported = provider.platformSupported !== false
	const jobRunning = runningJob !== null
	const busy = busyAction !== null
	const actionDisabled = busy || jobRunning
	const confirmTakeover = installConflict !== null
	const takeoverPath = installConflict?.systemPath || provider.systemPath || ''
	const takeoverVersion = installConflict?.systemVersion || provider.systemVersion || ''
	const mergeJobSnapshot = (job: any) => {
		const base = agentsStore.clients.data ?? snapshotRef.current
		if (job === undefined || base === null || base === undefined || !Array.isArray(base.providers)) return
		const next = {
			...base,
			providers: base.providers.map((candidate: any) => candidate.id === providerId ? { ...candidate, job } : candidate),
			jobs: Array.isArray(base.jobs)
				? [...base.jobs.filter((entry: any) => entry.id !== job?.id), ...(job ? [job] : [])]
				: (job ? [job] : []),
		}
		Object.assign(agentsStore.clients, { at: Date.now(), data: next })
		applySnapshot(next)
	}
	const runAction = async (actionName: any, payload: any) => {
		if (busyAction !== null || (runningJob !== null && actionName !== 'cancel')) return
		setBusyAction(actionName)
		setNotice(null)
		try {
			const { status, body } = await postAgentClientAction(payload)
			if (!mounted.current) return
			if (body.ok !== true) {
				if (status === 409 && body.code === 'SYSTEM_CONFLICT' && actionName === 'install') {
					setInstallConflict({
						systemPath: typeof body.systemPath === 'string' ? body.systemPath : '',
						systemVersion: typeof body.systemVersion === 'string' ? body.systemVersion : '',
						error: typeof body.error === 'string' ? body.error : '',
					})
				}
				const codeText = typeof body.code === 'string' && body.code.length > 0 ? `（错误码：${body.code}）` : ''
				setNotice({ ok: false, text: `${body.error ?? `HTTP ${status}`}${codeText}` })
				if (body.job !== undefined) {
					mergeJobSnapshot(body.job)
					if (body.job?.status !== 'running') stopPolling()
				}
				return
			}
			if (Array.isArray(body.providers)) {
				const base = agentsStore.clients.data ?? snapshotRef.current ?? {}
				const providersFromBody = body.pendingCleanup === true
					? body.providers.map((candidate: any) => candidate.id === providerId
						? {
							...candidate,
							pendingCleanup: true,
							pendingCleanupSlots: Array.isArray(body.pendingCleanupSlots) ? body.pendingCleanupSlots : (candidate.pendingCleanupSlots ?? []),
						}
						: candidate)
					: body.providers
				const next = { ...base, ...body, providers: providersFromBody }
				if (Array.isArray(body.jobs)) next.jobs = body.jobs
				Object.assign(agentsStore.clients, { at: Date.now(), data: next })
				applySnapshot(next)
				const nextProvider = providersFromBody.find((candidate: any) => candidate.id === providerId)
				if (nextProvider?.job?.status !== 'running') stopPolling()
			} else if (body.job !== undefined) {
				mergeJobSnapshot(body.job)
				if (body.job?.status !== 'running') stopPolling()
			}
			if (actionName === 'takeover' || actionName === 'install') {
				setInstallConflict(null)
				setNotice({
					ok: true,
					text: actionName === 'takeover'
						? (body.accepted === true ? '已开始安装托管版' : '已切换为托管版')
						: (body.accepted === true ? '已开始安装' : '已安装'),
				})
			} else if (actionName === 'upgrade') {
				setNotice({ ok: true, text: body.upToDate === true ? '已是最新版' : '已开始更新' })
			} else if (actionName === 'use-system') {
				setNotice({ ok: true, text: '已切回本机' })
			} else if (actionName === 'use-managed') {
				setNotice({ ok: true, text: '已切回托管版' })
			} else if (actionName === 'uninstall') {
				setNotice({
					ok: true,
					text: body.pendingCleanup === true
						? '已卸载托管版（旧版本将在空闲后清理）'
						: '已卸载托管版',
				})
			} else if (actionName === 'cancel') {
				setNotice({ ok: true, text: '已请求取消' })
			} else if (actionName === 'refresh') {
				setNotice({ ok: true, text: '已刷新' })
			}
			if (!Array.isArray(body.providers) && body.job === undefined) {
				await refreshSnapshot()
				if (!mounted.current) return
			}
			broadcast()
		} catch (error) {
			if (mounted.current) setNotice({ ok: false, text: messageOf(error) })
		} finally {
			if (mounted.current) setBusyAction(null)
		}
	}
	const actionButton = (action: any, label: any, payload: any, primary: any = false) => h('button', {
		key: action,
		type: 'button',
		className: primary ? 'ps-textBtn accent' : 'ps-textBtn',
		'data-client-action': action,
		disabled: actionDisabled,
		onClick: () => { void runAction(action, payload) },
	}, label)
	const actions = []
	if (platformSupported) {
		if (adoptedSystem && !confirmTakeover) {
			const takeoverLabel = lockedVersion && lockedVersion !== provider.systemVersion ? `改用托管版 v${lockedVersion}` : '改用托管版'
			actions.push(actionButton('takeover', takeoverLabel, { action: 'takeover', provider: providerId }, true))
		} else if (provider.managedInstalled === true) {
			if (provider.systemInstalled === true) {
				if (provider.sourcePreference === 'system') actions.push(actionButton('use-managed', '切回托管', { action: 'use-managed', provider: providerId }, true))
				else actions.push(actionButton('use-system', '切回本机', { action: 'use-system', provider: providerId }))
			}
			if (updateAvailable) actions.push(actionButton('upgrade', '更新', { action: 'upgrade', provider: providerId, target: 'locked' }, true))
			if (provider.distribution === 'npm') actions.push(actionButton('upgrade-latest', '升级最新', { action: 'upgrade', provider: providerId, target: 'latest' }))
			actions.push(actionButton('uninstall', '卸载', { action: 'uninstall', provider: providerId }))
			actions.push(actionButton('refresh', '刷新', { action: 'refresh', provider: providerId }))
		} else if (!adoptedSystem && !confirmTakeover && provider.systemInstalled !== true) {
			actions.push(actionButton('install', lockedVersion ? `安装 v${lockedVersion}` : '安装', { action: 'install', provider: providerId }, true))
			actions.push(actionButton('refresh', '刷新', { action: 'refresh', provider: providerId }))
		}
	}
	const customPath = typeof customCommand === 'string' ? customCommand.trim() : ''
	const sourceBadgeClass = (effectiveSource === 'system' || effectiveSource === 'managed') ? 'ps-tag ps-ok' : 'ps-tag'
	const head = h('div', { className: 'pah-clientHead' },
		h('div', { className: 'pah-clientStatusRow' },
			h('span', { className: 'pah-clientLabel' }, '客户端'),
			h('span', { className: sourceBadgeClass, 'data-client-effective-source': effectiveSource }, effectiveText),
			updateAvailable ? h('span', { className: 'ps-tag', 'data-client-update-hint': 'true' }, `可更新 v${lockedVersion}`) : null),
		actions.length > 0 ? h('div', { className: 'pah-clientActions' }, actions) : null)
	const pathLine = !confirmTakeover
		? (hasCustomCommand
			? h('div', { key: 'path', className: 'pah-clientPath', title: customPath }, customPath)
			: (effectiveSource === 'system' && provider.systemPath
				? h('div', { key: 'path', className: 'pah-clientPath', 'data-client-system-path': provider.systemPath, title: provider.systemPath }, provider.systemPath)
				: null))
		: null
	const unsupported = provider.platformSupported === false
		? h('p', { key: 'unsupported', className: 'pah-clientError pa-error', role: 'status', 'data-client-unsupported': 'true' }, provider.unsupportedReason || `当前平台不支持 ${provider.name ?? provider.id}`)
		: null
	const cleanupSlots = Array.isArray(provider.pendingCleanupSlots) && provider.pendingCleanupSlots.length > 0 ? `（${provider.pendingCleanupSlots.join(', ')}）` : ''
	const cleanupHint = provider.pendingCleanup === true
		? h('p', { key: 'cleanup-hint', className: 'pah-clientHint', 'data-client-pending-cleanup': 'true' }, `旧版本将在空闲后清理${cleanupSlots}`)
		: null
	const confirmTakeoverBlock = confirmTakeover
		? h('div', { key: 'confirm-takeover', className: 'pah-clientConfirm', 'data-client-confirm-takeover': 'true', 'data-client-conflict': 'system-installed', role: 'status' },
			h('div', { className: 'pah-clientConfirmInfo' },
				h('span', null, '检测到本机 CLI'),
				takeoverPath ? h('code', { 'data-client-system-path': takeoverPath }, takeoverPath) : null,
				takeoverVersion ? h('span', { 'data-client-system-version': takeoverVersion }, `v${takeoverVersion}`) : null),
			h('div', { className: 'pah-clientActions' },
				actionButton('takeover', lockedVersion ? `改用托管版 v${lockedVersion}` : '改用托管版', { action: 'takeover', provider: providerId }, true),
				h('button', { type: 'button', className: 'ps-textBtn', disabled: actionDisabled, onClick: () => setInstallConflict(null) }, '取消')))
		: null
	const job = provider.job
	let jobBlock = null
	if (job !== null && job !== undefined) {
		const isRunning = job.status === 'running'
		const logs = Array.isArray(job.logs) ? job.logs : []
		const tail = logs.slice(-40)
		const totalBytes = Number(job.totalBytes)
		const rawPercent = job.percent
		const showProgress = isRunning && ((Number.isFinite(totalBytes) && totalBytes > 0) || (rawPercent !== null && rawPercent !== undefined))
		let percent = typeof rawPercent === 'number' && Number.isFinite(rawPercent) ? rawPercent : 0
		if ((typeof rawPercent !== 'number' || !Number.isFinite(rawPercent)) && Number.isFinite(totalBytes) && totalBytes > 0) {
			percent = ((Number(job.bytesDownloaded) || 0) / totalBytes) * 100
		}
		percent = Math.max(0, Math.min(100, percent))
		const percentText = `${Number(percent.toFixed(1))}%`
		const phase = agentClientPhaseLabel(job.phase)
		const jobResult = isRunning
			? null
			: job.status === 'succeeded'
				? h('p', { className: 'pah-clientSuccess pa-savedNotice', role: 'status', 'data-client-job-result': 'succeeded' }, `已完成${job.result?.version ? ` v${job.result.version}` : ''}`)
				: job.status === 'cancelled'
					? h('p', { className: 'pah-clientError pa-error', role: 'alert', 'data-client-job-result': 'cancelled' }, `已取消${job.errorCode ? `（${job.errorCode}）` : ''}`)
					: h('p', { className: 'pah-clientError pa-error', role: 'alert', 'data-client-job-result': 'failed' }, `失败：${job.error || '未知错误'}${job.errorCode ? `（${job.errorCode}）` : ''}`)
		jobBlock = h('div', {
			className: 'pah-clientJob',
			'data-client-job': job.id ?? '',
			'data-client-job-status': job.status ?? '',
			'data-client-job-action': job.action ?? '',
		},
			h('div', { className: 'pah-clientJobHead' },
				h('span', { className: 'pah-clientJobTitle', 'data-client-phase': job.phase ?? '' }, isRunning ? `${phase}${showProgress ? ` ${percentText}` : ''}` : job.status === 'succeeded' ? '已完成' : job.status === 'cancelled' ? '已取消' : '失败'),
				isRunning ? h('button', {
					type: 'button',
					className: 'ps-textBtn',
					'data-client-action': 'cancel',
					disabled: busy || job.cancelRequested === true,
					onClick: () => { void runAction('cancel', { action: 'cancel', provider: providerId }) },
				}, job.cancelRequested === true || busyAction === 'cancel' ? '正在取消…' : '取消') : null),
			showProgress ? h('div', {
				className: 'pah-clientProgress',
				role: 'progressbar',
				'aria-valuemin': 0,
				'aria-valuemax': 100,
				'aria-valuenow': percent,
				'data-client-progress': percentText,
			}, h('div', { className: 'pah-clientProgressBar', style: { width: `${percent}%` } })) : null,
			jobResult,
			h('details', { className: 'pah-clientLogs', 'data-client-job-logs': 'true' },
				h('summary', null, `日志（${tail.length} 行）`),
				h('pre', null, tail.length > 0 ? tail.join('\n') : '暂无日志')))
	}
	return h('div', {
		className: compact ? 'pah-clientPanel pah-clientPanelCompact' : 'pah-clientPanel',
		'data-agent-client-panel': providerId,
		'data-agent-client-compact': compact ? 'true' : 'false',
		'data-client-locked-version': lockedVersion,
		'data-client-integrity-mode': provider.integrityMode ?? '',
		'data-client-adopted': adoptedSystem && !confirmTakeover ? 'system' : undefined,
	},
		head,
		pathLine,
		unsupported,
		cleanupHint,
		confirmTakeoverBlock,
		notice === null ? null : h('p', {
			className: notice.ok ? 'pah-clientHint' : 'pah-clientError pa-error',
			role: notice.ok ? 'status' : 'alert',
			'data-client-notice': notice.ok ? 'ok' : 'error',
			style: { margin: 0 },
		}, notice.text),
		jobBlock)
}
