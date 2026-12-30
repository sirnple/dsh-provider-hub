/** Add or edit one account of a provider. */
import { CheckRow, DialogActions, Field, KeyInput, Modal } from '../../components/shared.tsx'
import { CHATGPT_PROVIDER, CHATGPT_REF, CHATGPT_URL, GROK_REF, GROK_URL } from '../../constants.ts'
import { asString, copy, messageOf } from '../../lib/format.ts'
import { defaultAccountLabel, nextAccountRef, nextOAuthRef } from '../../lib/models.ts'
import { chatgptIdentityLabel, grokIdentityLabel } from '../../lib/providers.ts'
import { React, h } from '../../lib/react-env.ts'
export function AccountDialog({ t, state, operations, controller, request, onClose, onSaved }: any) {
	const editing = request.kind === 'account-edit'
	const provider = state.providers[request.providerIndex]
	const account = editing ? provider?.accounts[request.accountIndex] : undefined
	const fieldId = React.useId()
	const fallbackRef = editing ? account?.ref ?? '' : nextAccountRef(provider, state.routes[provider?.id ?? ''])
	const [label, setLabel] = React.useState(editing ? account?.label ?? '' : defaultAccountLabel(t, provider))
	const [ref, setRef] = React.useState(fallbackRef)
	const [key, setKey] = React.useState('')
	const [advanced, setAdvanced] = React.useState(false)
	const [busy, setBusy] = React.useState(false)
	const [error, setError] = React.useState(null)
	if (provider === undefined || (editing && account === undefined)) return null
	const routeMissing = asString(state.routes[provider.id]?.apiKeyEnv) === undefined
	const submit = async () => {
		if (busy) return
		if (state.status !== 'ready' || state.writable !== true) {
			setError('提供商列表仍在加载，请稍候再保存。')
			return
		}
		setBusy(true)
		setError(null)
		const result = editing
			? await operations.updateAccount({ providerIndex: request.providerIndex, accountIndex: request.accountIndex, provider, account, label, key })
			: await operations.addAccount({ providerIndex: request.providerIndex, provider, label, key, ref, activate: routeMissing })
		setBusy(false)
		if (result.kind === 'ok') {
			onSaved(t(editing ? 'accountSaved' : 'accountAdded'))
			return
		}
		if (result.kind === 'conflict') {
			setError(t('conflict'))
			await controller.load()
			return
		}
		setError(result.key === undefined ? result.message ?? '' : t(result.key))
	}
	return h(Modal, {
		t,
		title: t(editing ? 'editAccountTitle' : 'addAccountTitle'),
		description: `${provider.name} · ${provider.id}`,
		onClose,
		busy,
		footer: h(DialogActions, { t, busy, confirmLabel: 'saveAccount', onCancel: onClose, onConfirm: submit }),
	},
		h(Field, { id: `${fieldId}-label`, label: t('accountLabel') },
			h('input', {
				id: `${fieldId}-label`,
				className: 'pa-input',
				type: 'text',
				value: label,
				disabled: busy,
				placeholder: t('accountLabelPlaceholder'),
				'data-autofocus': '',
				onChange: (event: any) => setLabel(event.target.value),
			})),
		h(Field, { id: `${fieldId}-key`, label: t('accountKey'), hint: editing ? t('accountKeyKeep') : undefined },
			h(KeyInput, { id: `${fieldId}-key`, value: key, onChange: setKey, disabled: busy, t, placeholder: t('accountKeyPlaceholder') })),
		editing
			? h('p', { className: 'pa-hint' }, `${t('accountRef')}: ${account.ref}`)
			: h('div', null,
				h('button', {
					type: 'button',
					className: 'pa-disclosure',
					'aria-expanded': advanced,
					onClick: () => setAdvanced(!advanced),
				}, t('advanced')),
				advanced ? h('div', { className: 'pa-advanced' },
					h(Field, { id: `${fieldId}-ref`, label: t('accountRef'), hint: t('accountRefHint') },
						h('input', {
							id: `${fieldId}-ref`,
							className: 'pa-input',
							type: 'text',
							value: ref,
							disabled: busy,
							spellCheck: false,
							autoCapitalize: 'off',
							onChange: (event: any) => setRef(event.target.value),
						}))) : null),
		error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error))
}

/**
 * Add or re-authenticate one native OAuth account. The token bundle is written
 * directly by the verified device flow under this account's own credential ref;
 * the settings mutation stores only the account row and its display label.
 */
export function OAuthAccountDialog({ t, state, operations, controller, request, onClose, onSaved }: any) {
	const provider = state.providers[request.providerIndex]
	const existing = request.account
	const editing = existing !== undefined
	const isGpt = provider.id === CHATGPT_PROVIDER
	const baseRef = isGpt ? CHATGPT_REF : GROK_REF
	const credentialRef = existing?.ref ?? nextOAuthRef(provider, baseRef)
	const endpoint = isGpt ? CHATGPT_URL : GROK_URL
	const fieldId = React.useId()
	const [label, setLabel] = React.useState(existing?.label ?? '')
	const [status, setStatus] = React.useState('idle')
	const [device, setDevice] = React.useState(null)
	const [error, setError] = React.useState(null)
	const [busy, setBusy] = React.useState(false)
	const [copiedCode, setCopiedCode] = React.useState(false)
	const timer = React.useRef(null)
	const mounted = React.useRef(true)
	const autoStarted = React.useRef(false)
	const stopPolling = () => {
		if (timer.current !== null) clearInterval(timer.current)
		timer.current = null
	}
	React.useEffect(() => () => {
		mounted.current = false
		stopPolling()
	}, [])
	const start = async () => {
		if (busy || status === 'starting' || status === 'waiting') return
		stopPolling()
		setStatus('starting')
		setError(null)
		setDevice(null)
		setCopiedCode(false)
		const failedKey = isGpt ? 'chatgptLoginFailed' : 'grokLoginFailed'
		try {
			const response = await fetch(endpoint + '/start', { method: 'POST', credentials: 'same-origin' })
			const body = await response.json()
			const next = body?.device
			if (!response.ok || body?.ok !== true || next === null || typeof next !== 'object' || typeof next.deviceCode !== 'string') {
				if (mounted.current) {
					setStatus('failed')
					setError(body?.error ?? t(failedKey))
				}
				return
			}
			if (!mounted.current) return
			const targetUrl = next.verificationUriComplete ?? next.verificationUri
			if (next.browserOpened !== true && targetUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
				try { window.open(targetUrl, '_blank', 'noopener,noreferrer') } catch {}
			}
			if (next.userCode && typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
				navigator.clipboard.writeText(next.userCode).then(() => { if (mounted.current) setCopiedCode(true) }).catch(() => {})
			}
			setDevice(next)
			setStatus('waiting')
			const deadline = Date.now() + (Number(next.expiresInMs) > 0 ? Number(next.expiresInMs) : 900_000)
			const tick = async () => {
				if (Date.now() > deadline) {
					stopPolling()
					if (mounted.current) {
						setDevice(null)
						setStatus('failed')
						setError(t('grokCodeExpired'))
					}
					return
				}
				try {
					const poll = await fetch(endpoint + '/poll', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ deviceCode: next.deviceCode, ref: credentialRef }),
					})
					const result = await poll.json()
					if (result?.status === 'duplicate' || result?.duplicate === true) {
						stopPolling()
						if (mounted.current) {
							setDevice(null)
							setStatus('failed')
							setError(result.message ?? result.error ?? t(failedKey))
						}
						return
					}
					if (poll.ok && result?.ok === true && result.status === 'ok') {
						stopPolling()
						if (!mounted.current) return
						setDevice(null)
						setBusy(true)
						const tokens = result.tokens ?? {}
						const verified = isGpt ? chatgptIdentityLabel(tokens.email, tokens.userId) : grokIdentityLabel(tokens.email, tokens.userId)
						const typed = label.trim()
						const unchanged = editing && typed === existing.label
						const autoLabel = editing && /@|^(?:ChatGPT|Grok Build)(?: · | account| 账号)/i.test(existing.label)
						const savedLabel = unchanged
							? (verified !== undefined && autoLabel ? verified : existing.label)
							: (typed.length > 0 ? typed : (verified ?? existing?.label ?? (isGpt ? t('chatgptAccount') : t('grokAccount'))))
						const resultWrite = editing
							? await operations.updateAccount({
								providerIndex: request.providerIndex,
								accountIndex: request.accountIndex,
								provider,
								account: existing,
								label: savedLabel,
								key: '',
							})
							: await operations.addOAuthAccount({
								providerIndex: request.providerIndex,
								provider,
								label: savedLabel,
								ref: credentialRef,
							})
						if (!mounted.current) return
						setBusy(false)
						if (resultWrite.kind === 'ok') {
							onSaved(t(editing ? 'accountSaved' : 'accountAdded'))
							return
						}
						setStatus('failed')
						setError(resultWrite.kind === 'conflict' ? t('conflict') : (resultWrite.message ?? t(failedKey)))
						if (resultWrite.kind === 'conflict') await controller.load()
						return
					}
					if (result?.status === 'denied' || result?.status === 'failed' || result?.ok === false) {
						stopPolling()
						if (mounted.current) {
							setDevice(null)
							setStatus('failed')
							setError(result.message ?? result.error ?? t(failedKey))
						}
					}
				} catch {
					// Transient poll failures retry on the next interval until the deadline.
				}
			}
			timer.current = setInterval(() => { void tick() }, Math.max(2000, Number(next.intervalMs) || 5000))
		} catch (caught) {
			if (mounted.current) {
				setStatus('failed')
				setError(messageOf(caught))
			}
		}
	}
	React.useEffect(() => {
		if (autoStarted.current) return
		autoStarted.current = true
		void start()
	}, [])
	return h(Modal, {
		t,
		title: t(editing ? 'grokRelogin' : 'addAccountTitle'),
		description: editing
			? copy(t('oauthReauthDescription'), { provider: provider.name })
			: copy(t('oauthAddDescription'), { provider: provider.name }),
		onClose,
		busy,
		footer: h(React.Fragment, null,
			device === null ? null : h('a', {
				className: 'pah-loginFallback',
				style: { marginRight: 'auto' },
				href: device.verificationUriComplete ?? device.verificationUri,
				target: '_blank',
				rel: 'noreferrer',
			}, t('grokOpenLink')),
			h('button', { type: 'button', className: 'pa-btnSecondary', disabled: busy, onClick: onClose }, t('cancel')),
			status === 'failed' ? h('button', {
				type: 'button',
				className: 'pa-btnPrimary',
				disabled: busy,
				onClick: () => { void start() },
			}, t('retry')) : null),
	},
		h(Field, { id: `${fieldId}-label`, label: t('accountLabel') },
			h('input', {
				id: `${fieldId}-label`,
				className: 'pa-input',
				type: 'text',
				value: label,
				disabled: busy,
				placeholder: t(isGpt ? 'chatgptAccount' : 'grokAccount'),
				onChange: (event: any) => setLabel(event.target.value),
			})),
		device === null ? null : h('div', { className: 'pah-loginCodeRow' },
			h('code', { className: 'pah-loginCode' }, device.userCode),
			h('button', {
				type: 'button',
				className: 'ps-textBtn accent',
				onClick: () => {
					if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
						navigator.clipboard.writeText(device.userCode).then(() => { if (mounted.current) setCopiedCode(true) }).catch(() => {})
					}
				},
			}, copiedCode ? '已复制' : '复制设备码')),
		status === 'starting' ? h('p', { className: 'pa-hint', role: 'status' }, '正在打开官方登录页…') : null,
		status === 'waiting' ? h('p', { className: 'pa-hint', role: 'status' }, '已在浏览器中打开官方登录页，输入设备码完成授权后将自动返回。') : null,
		error === null ? null : h('p', { className: 'pa-error', role: 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, error))
}

/** Confirm deleting one account, optionally with its stored key. */
export function DeleteAccountDialog({ t, state, operations, controller, request, onClose, onSaved }: any) {
	const [busy, setBusy] = React.useState(false)
	const [removeCredential, setRemoveCredential] = React.useState(false)
	const [error, setError] = React.useState(null)
	const liveProvider = state?.providers?.[request.providerIndex] ?? request.provider
	const accounts = Array.isArray(liveProvider?.accounts) ? liveProvider.accounts : []
	const route = state?.routes?.[liveProvider?.id ?? request.provider?.id]
	const activeRef = asString(route?.apiKeyEnv)
	const active = accounts.find((account: any) => account.ref === activeRef) ?? accounts[0]
	const removed = request.account
	const isActive = active !== undefined && removed !== undefined && (active === removed || active.ref === removed.ref)
	const next = accounts.find((account: any) => account !== removed && account.ref !== removed?.ref) ?? accounts.find((account: any) => account.id !== removed?.id)
	const impact = accounts.length <= 1
		? '这是最后一个账号，移除后该提供商将无可用账号。'
		: isActive
			? `该账号为当前默认账号，移除后将自动切换为「${next?.label || next?.ref || ''}」。`
			: null
	const submit = async () => {
		if (busy) return
		setBusy(true)
		setError(null)
		const result = await operations.removeAccount({
			providerIndex: request.providerIndex,
			accountIndex: request.accountIndex,
			provider: request.provider,
			account: request.account,
			removeCredential,
		})
		setBusy(false)
		if (result.kind === 'ok') {
			onSaved(t('accountSaved'))
			return
		}
		if (result.kind === 'in-use') {
			setError(result.message)
			return
		}
		if (result.kind === 'conflict') {
			setError(t('conflict'))
			await controller.load()
			return
		}
		setError(result.message ?? '')
	}
	return h(Modal, {
		t,
		title: t('removeAccountTitle'),
		description: copy(t('removeAccountDescription'), { provider: request.provider.name }),
		onClose,
		busy,
		footer: h(DialogActions, {
			t,
			busy,
			confirmLabel: 'removeAccountConfirm',
			onCancel: onClose,
			onConfirm: submit,
			danger: true,
		}),
	},
		h('p', { className: 'pa-hint' }, `${request.account.label} · ${request.account.ref}`),
		impact === null ? null : h('p', { className: 'pa-hint', 'data-delete-account-impact': 'true', style: { margin: 0, overflowWrap: 'anywhere' } }, impact),
		h(CheckRow, { t, checked: removeCredential, onChange: setRemoveCredential, disabled: busy }),
		error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error))
}

/** Confirm deleting a provider, its route, and optionally its keys. */
export function DeleteProviderDialog({ t, operations, controller, request, onClose, onSaved }: any) {
	const [busy, setBusy] = React.useState(false)
	const [removeCredential, setRemoveCredential] = React.useState(false)
	const [error, setError] = React.useState(null)
	const submit = async () => {
		if (busy) return
		setBusy(true)
		setError(null)
		const result = await operations.removeProvider({
			providerIndex: request.providerIndex,
			provider: request.provider,
			removeCredential,
		})
		setBusy(false)
		if (result.kind === 'ok') {
			onSaved(t('providerRemoved'))
			return
		}
		if (result.kind === 'conflict') {
			setError(t('conflict'))
			await controller.load()
			return
		}
		setError(result.message ?? '')
	}
	return h(Modal, {
		t,
		title: copy(t('removeProviderTitle'), { provider: request.provider.name }),
		description: copy(t('removeProviderDescription'), { provider: request.provider.name }),
		onClose,
		busy,
		footer: h(DialogActions, {
			t,
			busy,
			confirmLabel: 'removeProviderConfirm',
			onCancel: onClose,
			onConfirm: submit,
			danger: true,
		}),
	},
		h(CheckRow, { t, checked: removeCredential, onChange: setRemoveCredential, disabled: busy }),
		error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error))
}
