/** Add a provider: catalog preset or hand-declared endpoint. */
import { DialogActions, EnvVarListEditor, Field, KeyInput, ModelListEditor, deriveCustomAgentName, parseAcpArgsInput, rowsToCustomStaticEnv } from '../../components/shared.tsx'
import { CHATGPT_PROVIDER, CHATGPT_URL, GROK_URL, PRESETS, PROTOCOLS, THINKING_LEVELS, THINKING_LEVEL_LABEL_KEYS } from '../../constants.ts'
import { ExternalAgentAddBox } from '../agents/ExternalAgentAddBoxes.tsx'
import { asString, copy, messageOf } from '../../lib/format.ts'
import { apiKeyFailure, discoveredModel, isHttpUrl, mergeModelItems, presetModelValues, refFromRoute, selectedModelsOf } from '../../lib/models.ts'
import { compareProviderNames } from '../../lib/pinyin.ts'
import { chatgptIdentityLabel, grokIdentityLabel } from '../../lib/providers.ts'
import { React, h } from '../../lib/react-env.ts'
import { agentsStore, isExternalAgentUiId, notifyAccountsChanged, notifyExternalAgentsChanged } from '../../stores/agents-store.ts'
export function AddProviderDialog({ t, state, operations, controller, onClose, onSaved }: any) {
	const fieldId = React.useId()
	const [mode, setMode] = React.useState('catalog')
	const [providerPresets, setProviderPresets] = React.useState(() => PRESETS.map((candidate: any) => ({ ...candidate, kind: 'model' })))
	React.useEffect(() => {
		let live = true
		fetch('/api/provider-agents-catalog', { credentials: 'same-origin' }).then((response: any) => response.json()).then((body: any) => {
			const entries = Array.isArray(body?.providers) ? body.providers.filter((item: any) => item && typeof item.id === 'string' && (item.kind === 'model' || item.kind === 'agent')) : []
			if (live && entries.length > 0) setProviderPresets(entries)
		}).catch(() => {})
		return () => { live = false }
	}, [])
	const [busy, setBusy] = React.useState(false)
	const [error, setError] = React.useState(null)
	// Catalog mode draft.
	const [presetId, setPresetId] = React.useState(undefined)
	const [name, setName] = React.useState('')
	const [label, setLabel] = React.useState(t('primaryAccountLabel'))
	const [key, setKey] = React.useState('')
	const [ref, setRef] = React.useState('')
	const [catalogReasoning, setCatalogReasoning] = React.useState('')
	// Custom mode draft.
	const [customId, setCustomId] = React.useState('')
	const [customName, setCustomName] = React.useState('')
	const [protocol, setProtocol] = React.useState(PROTOCOLS[0].value)
	const [baseUrl, setBaseUrl] = React.useState('')
	const [customKey, setCustomKey] = React.useState('')
	const [customLabel, setCustomLabel] = React.useState(t('primaryAccountLabel'))
	const [customRef, setCustomRef] = React.useState('')
	const [customItems, setCustomItems] = React.useState([])
	const [customDraft, setCustomDraft] = React.useState('')
	const [customReasoning, setCustomReasoning] = React.useState('')
	// Custom Agent (ACP) mode draft.
	const [acpAgentName, setAcpAgentName] = React.useState('')
	const [acpCommand, setAcpCommand] = React.useState('')
	const [acpArgsText, setAcpArgsText] = React.useState('')
	const [acpEnvRows, setAcpEnvRows] = React.useState([])
	const [acpTestState, setAcpTestState] = React.useState(null)
	const [acpTesting, setAcpTesting] = React.useState(false)
	// OAuth preset (Grok Build): the sign-in runs inside the dialog.
	const [oauthStatus, setOauthStatus] = React.useState('idle')
	const [oauthDevice, setOauthDevice] = React.useState(null)
	const [oauthEmail, setOauthEmail] = React.useState(undefined)
	const [oauthError, setOauthError] = React.useState(null)
	// A declared preset carries its own endpoint, so the catalog form has to
	// discover its models before the provider can be created.
	const [declaredItems, setDeclaredItems] = React.useState([])
	const [declaredBusy, setDeclaredBusy] = React.useState(false)
	const [declaredError, setDeclaredError] = React.useState(null)
	const [declaredBaseURL, setDeclaredBaseURL] = React.useState('')
	const [declaredDraft, setDeclaredDraft] = React.useState('')
	const oauthPollRef = React.useRef(null)
	React.useEffect(() => () => {
		if (oauthPollRef.current !== null) clearInterval(oauthPollRef.current)
	}, [])
	const [discovering, setDiscovering] = React.useState(false)
	const preset = providerPresets.find((candidate: any) => candidate.id === presetId)
	const effectiveDeclaredModels = selectedModelsOf(declaredItems, declaredDraft)
	const effectiveCustomModels = selectedModelsOf(customItems, customDraft)
	const choose = (candidate: any) => {
		setPresetId(candidate.id)
		setName(candidate.name)
		setRef(refFromRoute(candidate.id))
		setError(null)
		setOauthStatus('idle')
		setOauthDevice(null)
		setOauthEmail(undefined)
		setOauthError(null)
		setDeclaredBaseURL(asString(candidate.baseURL) ?? '')
		setDeclaredDraft('')
		setDeclaredItems(mergeModelItems([], presetModelValues(candidate.models), true))
		setDeclaredBusy(false)
		setDeclaredError(null)
		setCatalogReasoning('')
	}
	const discover = async () => {
		if (discovering) return
		const endpoint = baseUrl.trim()
		if (endpoint.length === 0) {
			setError(t('customNeedsBaseUrl'))
			return
		}
		if (!isHttpUrl(endpoint)) {
			setError(t('customBaseUrlInvalid'))
			return
		}
		const failure = apiKeyFailure(customKey.trim())
		if (failure !== undefined) {
			setError(t(failure))
			return
		}
		setDiscovering(true)
		setError(null)
		const result = await operations.discover({ baseURL: endpoint, api: protocol, apiKey: customKey.trim() })
		setDiscovering(false)
		if (result.kind !== 'found') {
			setError(copy(t('probeFailedOptional'), { error: result.message ?? t('testFailedLoad') }))
			return
		}
		const found = result.models.map(discoveredModel).filter((model: any) => model !== undefined)
		if (found.length === 0) {
			setError(t('discoverEmptyOptional'))
			return
		}
		setCustomItems((previous: any) => mergeModelItems(previous, found, true))
	}
	/**
	 * The custom endpoint's credential reference: the typed name once there
	 * is one, otherwise the route-derived default shown in the same field.
	 */
	/**
	 * The custom endpoint's credential reference: the typed name once there
	 * is one, otherwise the route-derived default shown in the same field.
	 */
	const effectiveCustomRef = customRef.trim().length > 0 ? customRef.trim() : refFromRoute(customId.trim())
	/** Device sign-in used by the OAuth preset. */
	const startOauth = async () => {
		if (state.writable !== true) return
		if (oauthStatus === 'starting' || oauthStatus === 'waiting' || oauthStatus === 'exchanging') return
		const isChatGpt = preset?.id === CHATGPT_PROVIDER
		const oauthUrl = isChatGpt ? CHATGPT_URL : GROK_URL
		const loginFailedKey = isChatGpt ? 'chatgptLoginFailed' : 'grokLoginFailed'
		setOauthStatus('starting')
		setOauthError(null)
		try {
			const response = await fetch(oauthUrl + '/start', { method: 'POST', credentials: 'same-origin' })
			const body = await response.json()
			if (body?.ok !== true) {
				setOauthStatus('failed')
				setOauthError(body?.error ?? t(loginFailedKey))
				return
			}
			const device = body.device
			setOauthDevice(device)
			setOauthStatus('waiting')
			const deadline = Date.now() + (device.expiresInMs ?? 600000)
			oauthPollRef.current = setInterval(async () => {
				if (Date.now() > deadline) {
					clearInterval(oauthPollRef.current)
					setOauthStatus('failed')
					setOauthError(t('grokCodeExpired'))
					return
				}
				try {
					const poll = await fetch(oauthUrl + '/poll', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ deviceCode: device.deviceCode }),
					})
					const result = await poll.json()
					if (result?.status === 'duplicate' || result?.duplicate === true) {
						clearInterval(oauthPollRef.current)
						oauthPollRef.current = null
						setOauthStatus('failed')
						setOauthError(result.message ?? result.error ?? t(loginFailedKey))
						setOauthDevice(null)
						return
					}
					if (result?.status === 'ok') {
						clearInterval(oauthPollRef.current)
						oauthPollRef.current = null
						setOauthStatus('ok')
						setOauthDevice(null)
						setOauthEmail(isChatGpt
							? chatgptIdentityLabel(result.tokens?.email, result.tokens?.userId)
							: grokIdentityLabel(result.tokens?.email, result.tokens?.userId))
						if (typeof result.tokens?.email === 'string' && result.tokens.email.length > 0) setLabel(result.tokens.email)
						if (isChatGpt) {
							// The verified subscription is ready to use: register its native
							// provider immediately instead of waiting for another save click.
							try {
								const added = await operations.ensureChatGptProvider({
									index: state.providers?.length ?? 0,
									label: chatgptIdentityLabel(result.tokens?.email, result.tokens?.userId) ?? t('chatgptAccount'),
								})
								if (added.kind === 'ok') {
									onSaved(copy(t('providerAdded'), { provider: 'ChatGPT' }))
								} else {
									setOauthError(added.key === undefined ? (added.message ?? '') : t(added.key))
								}
							} catch (error) {
								setOauthError(messageOf(error))
							}
						}
						return
					}
					if (result?.status === 'denied' || result?.status === 'failed') {
						clearInterval(oauthPollRef.current)
						oauthPollRef.current = null
						setOauthStatus('failed')
						setOauthError(result.message ?? t(loginFailedKey))
						setOauthDevice(null)
					}
					if (result?.ok === false && typeof result.error === 'string') {
						clearInterval(oauthPollRef.current)
						oauthPollRef.current = null
						setOauthStatus('failed')
						setOauthError(result.error)
						setOauthDevice(null)
					}
				} catch {
					// Retry on the next tick.
				}
			}, Math.max(2000, device.intervalMs ?? 5000))
		} catch (error) {
			setOauthStatus('failed')
			setOauthError(messageOf(error))
		}
	}
	/** Discover models for a declared preset, from the catalog form. */
	const discoverDeclared = async () => {
		if (preset === undefined || preset.baseURL === undefined || declaredBusy) return
		const endpoint = declaredBaseURL.trim()
		if (endpoint.length === 0) {
			setDeclaredError(t('customNeedsBaseUrl'))
			return
		}
		if (!isHttpUrl(endpoint)) {
			setDeclaredError(t('customBaseUrlInvalid'))
			return
		}
		const failure = apiKeyFailure(key.trim())
		if (failure !== undefined) {
			setDeclaredError(t(failure))
			return
		}
		setDeclaredBusy(true)
		setDeclaredError(null)
		const result = await operations.discover({ baseURL: endpoint, api: preset.api, apiKey: key.trim() })
		setDeclaredBusy(false)
		if (result.kind !== 'found') {
			setDeclaredError(copy(t('probeFailedOptional'), { error: result.message ?? t('testFailedLoad') }))
			return
		}
		const found = result.models.map(discoveredModel).filter((model: any) => model !== undefined)
		if (found.length === 0) {
			setDeclaredError(t('discoverEmptyOptional'))
			return
		}
		setDeclaredItems((previous: any) => mergeModelItems(previous, found, true))
	}
	const readAcpDraft = (): any => {
		const envResult = rowsToCustomStaticEnv(acpEnvRows, t)
		if (!envResult.ok) return envResult
		const argsResult = parseAcpArgsInput(acpArgsText)
		if (!argsResult.ok) return { ok: false, message: t('customAgentArgsInvalid') }
		const name = acpAgentName.trim()
		const command = acpCommand.trim()
		if (command.length === 0) return { ok: false, message: t('customAgentCommandRequired') }
		return {
			ok: true,
			name,
			command,
			acpArgs: argsResult.args,
			staticEnv: envResult.env,
		}
	}
	const testCustomAgent = async () => {
		if (busy || acpTesting) return
		setError(null)
		const draft = readAcpDraft()
		if (!draft.ok) {
			setAcpTestState({ ok: false, text: draft.message })
			return
		}
		setAcpTesting(true)
		setAcpTestState(null)
		try {
			const response = await fetch('/api/provider-external-agents', {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'test-custom',
					name: draft.name,
					command: draft.command,
					acpArgs: draft.acpArgs,
					staticEnv: draft.staticEnv,
				}),
			})
			let body = null
			try { body = await response.json() } catch { body = null }
			if (response.ok === false || body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
			const agent = typeof body.agentName === 'string' && body.agentName.length > 0 ? body.agentName : (draft.name || deriveCustomAgentName(draft.command))
			const elapsed = typeof body.elapsedMs === 'number' ? body.elapsedMs : '—'
			setAcpTestState({ ok: true, text: copy(t('customAgentTestOk'), { agent, elapsedMs: elapsed }) })
		} catch (caught) {
			setAcpTestState({ ok: false, text: messageOf(caught) })
		} finally {
			setAcpTesting(false)
		}
	}
	const submitCustomAgent = async () => {
		if (busy) return
		const draft = readAcpDraft()
		if (!draft.ok) {
			setError(draft.message)
			return
		}
		setBusy(true)
		setError(null)
		try {
			const response = await fetch('/api/provider-external-agents', {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'add-custom-provider',
					name: draft.name,
					command: draft.command,
					acpArgs: draft.acpArgs,
					staticEnv: draft.staticEnv,
				}),
			})
			let body = null
			try { body = await response.json() } catch { body = null }
			if (response.ok === false || body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
			const providers = Array.isArray(body.providers) ? body.providers : []
			const responseProvider = body.provider
			const createdId = typeof responseProvider === 'string'
				? responseProvider.trim()
				: (typeof responseProvider?.id === 'string' ? responseProvider.id : '')
			const createdProvider = (responseProvider !== null && typeof responseProvider === 'object' ? responseProvider : undefined)
				?? (createdId.length > 0 ? providers.find((provider: any) => provider?.id === createdId) : undefined)
			const createdName = (typeof createdProvider?.name === 'string' && createdProvider.name.trim().length > 0 ? createdProvider.name : '')
				|| draft.name
				|| deriveCustomAgentName(draft.command)
			const cached = Array.isArray(agentsStore.external.providers) ? agentsStore.external.providers : []
			const nextProviders = Array.isArray(body.providers)
				? body.providers
				: createdProvider !== undefined && typeof createdProvider.id === 'string'
					? [...cached.filter((provider: any) => provider.id !== createdProvider.id), createdProvider]
					: cached
			Object.assign(agentsStore.external, { at: Date.now(), providers: nextProviders })
			notifyExternalAgentsChanged()
			notifyAccountsChanged({ provider: createdId })
			setBusy(false)
			if (typeof onSaved === 'function') onSaved(copy(t('providerAdded'), { provider: createdName }))
		} catch (caught) {
			setBusy(false)
			setError(messageOf(caught))
		}
	}
	const submit = async () => {
		if (mode === 'custom-agent') {
			await submitCustomAgent()
			return
		}
		if (busy) return
		setBusy(true)
		setError(null)
		const result = mode === 'catalog'
			? (preset === undefined
				? { kind: 'invalid', key: 'presetRequired' }
				: preset.oauth === true
					? (oauthStatus !== 'ok'
						? { kind: 'invalid', key: preset.id === CHATGPT_PROVIDER ? 'chatgptLoginRequired' : 'grokLoginRequired' }
						: preset.id === CHATGPT_PROVIDER
							? await operations.ensureChatGptProvider({ index: state.providers.length, label: label.trim().length > 0 ? label.trim() : oauthEmail ?? t('chatgptAccount') })
							: await operations.ensureGrokProvider({ index: state.providers.length, label: label.trim().length > 0 ? label.trim() : oauthEmail ?? t('grokAccount') }))
					: preset.baseURL !== undefined
						? await operations.addCustomProvider({
							id: preset.id,
							name,
							api: preset.api,
							baseURL: declaredBaseURL.trim(),
							models: effectiveDeclaredModels,
							label,
							key,
							ref: ref.trim(),
							reasoning: catalogReasoning,
						})
						: await operations.addCatalogProvider({ preset, name, label, key, ref: ref.trim(), reasoning: catalogReasoning }))
			: await operations.addCustomProvider({
				id: customId,
				name: customName,
				api: protocol,
				baseURL: baseUrl,
				models: effectiveCustomModels,
				label: customLabel,
				key: customKey,
				ref: effectiveCustomRef,
				reasoning: customReasoning,
			})
		setBusy(false)
		if (result.kind === 'ok') {
			const added = mode === 'catalog' ? name.trim() : customName.trim()
			onSaved(copy(t(result.needsModels === true ? 'providerSavedInactive' : 'providerAdded'), { provider: added }))
			return
		}
		if (result.kind === 'conflict') {
			setError(t('conflict'))
			await controller.load()
			return
		}
		setError(result.key === undefined ? result.message ?? '' : t(result.key))
	}
	const panelRef = React.useRef(null)
	React.useEffect(() => {
		const root = panelRef.current
		if (root === null) return
		if (typeof root.scrollIntoView === 'function') root.scrollIntoView({ block: 'nearest' })
		if (typeof root.focus === 'function') root.focus({ preventScroll: true })
	}, [])
	const visible = [...providerPresets].sort(compareProviderNames)
	const providerGroups = [
		{ kind: 'model', label: t('providerGroupModels') },
		{ kind: 'agent', label: t('providerGroupAgents') },
	]
	const providerField = h(Field, { key: 'provider', id: `${fieldId}-preset`, label: t('providerField') },
		h('select', {
			id: `${fieldId}-preset`,
			className: 'pa-input',
			value: presetId ?? '',
			disabled: busy,
			'data-provider-preset': 'true',
			'data-autofocus': '',
			onChange: (event: any) => {
				const next = providerPresets.find((candidate: any) => candidate.id === event.target.value)
				if (next !== undefined) choose(next)
			},
		},
		h('option', { value: '' }, t('providerSelectPlaceholder')),
		providerGroups.map(({ kind, label }: any) => {
			const group = visible.filter((candidate: any) => candidate.kind === kind)
			return group.length === 0 ? null : h('optgroup', { key: kind, label },
				group.map((candidate: any) => h('option', { key: candidate.id, value: candidate.id }, candidate.name)))
		})))
	const presetHint = preset?.hintKey === undefined ? null : h('p', { key: 'presetHint', className: 'pah-sectionSub' }, t(preset.hintKey))
	const nameField = (key: any, id: any, value: any, onChange: any) => h(Field, { key, id, label: t('providerName') },
		h('input', {
			id,
			className: 'pa-input',
			type: 'text',
			value,
			disabled: busy,
			placeholder: t('providerNamePlaceholder'),
			onChange: (event: any) => onChange(event.target.value),
		}))
	const labelField = (key: any, id: any, value: any, onChange: any) => h(Field, { key, id, label: t('accountLabel') },
		h('input', {
			id,
			className: 'pa-input',
			type: 'text',
			value,
			disabled: busy,
			placeholder: t('accountLabelPlaceholder'),
			onChange: (event: any) => onChange(event.target.value),
		}))
	const modelCount = (count: any, key: any) => count === 0 ? null : h('span', { key, className: 'pa-chip' }, copy(t('modelsReady'), { count }))
	const reasoningField = (key: any, id: any, attribute: any, value: any, onChange: any) => h(Field, { key, id, label: t('providerReasoning'), hint: t('providerReasoningHint') },
		h('select', {
			id,
			className: 'pa-input',
			value,
			disabled: busy,
			[attribute]: 'true',
			onChange: (event: any) => onChange(event.target.value),
		},
			h('option', { key: 'default', value: '' }, t('reasoningFollowModel')),
			THINKING_LEVELS.map((level: any) => h('option', { key: level, value: level }, t(THINKING_LEVEL_LABEL_KEYS[level])))))
	const declaredEndpoint = preset?.baseURL === undefined ? null : h(Field, { key: 'declared-endpoint', id: `${fieldId}-declared-url`, label: t('baseUrl'), hint: t('declaredEndpointHint') },
			h('input', {
				id: `${fieldId}-declared-url`,
				className: 'pa-input',
				type: 'url',
				value: declaredBaseURL,
				disabled: busy,
				spellCheck: false,
				'data-declared-endpoint': 'true',
				onChange: (event: any) => setDeclaredBaseURL(event.target.value),
			}))
	const declaredModelsSection = preset?.baseURL === undefined ? null : h('div', { key: 'declared-models', className: 'pah-modelsBlock' },
			h('div', { className: 'pah-sectionHead' },
				h('div', { className: 'pah-modelsHeading' },
					h('h3', { className: 'pah-sectionTitle' }, t('modelsSectionTitle')),
					modelCount(effectiveDeclaredModels.length, 'declared-count')),
				h('button', {
					type: 'button',
					className: 'pah-outlineButton',
					disabled: busy || declaredBusy,
					onClick: () => { void discoverDeclared() },
				}, t(declaredBusy ? 'discovering' : 'discover'))),
			declaredError === null ? null : h('p', { className: 'pah-error', role: 'alert' }, declaredError),
			h(Field, { key: 'manual', id: `${fieldId}-declared-models`, label: t('manualModels'), hint: t('manualModelsHint') },
				h(ModelListEditor, { key: preset?.id, t, scope: 'declared', items: declaredItems, onChange: setDeclaredItems, draft: declaredDraft, onDraftChange: setDeclaredDraft, disabled: busy, inputId: `${fieldId}-declared-models` })))
	const catalogAdvanced = h('details', { key: 'advanced', className: 'pah-details' },
		h('summary', null, t('advanced')),
		h('div', { className: 'pah-grid' },
			nameField('name', `${fieldId}-name`, name, setName),
			labelField('label', `${fieldId}-label`, label, setLabel),
			preset?.oauth === true ? null : h(Field, { key: 'ref', id: `${fieldId}-ref`, label: t('accountRef'), hint: t('accountRefHint') },
				h('input', {
					id: `${fieldId}-ref`,
					className: 'pa-input',
					type: 'text',
					value: ref,
					disabled: busy,
					spellCheck: false,
					autoCapitalize: 'off',
					onChange: (event: any) => setRef(event.target.value),
				}))))
	const oauthSection = preset?.oauth !== true ? null : h('div', { key: 'oauth', className: 'pah-oauthBox' },
		h('p', { className: 'pa-hint' }, t(preset.id === CHATGPT_PROVIDER ? 'chatgptOauthExplain' : 'grokOauthExplain')),
		h('div', { className: 'pah-inlineActions' },
			h('button', {
				type: 'button',
				className: 'pa-btnPrimary',
				disabled: busy || state.writable !== true || oauthStatus === 'waiting' || oauthStatus === 'starting' || oauthStatus === 'exchanging',
				onClick: () => { void startOauth() },
			}, t(oauthStatus === 'ok' ? 'grokRelogin' : oauthStatus === 'failed' ? 'retry' : oauthStatus === 'waiting' ? 'grokWaitingShort' : 'grokLogin'))),
		oauthDevice === null ? null : h('div', { className: 'pa-grokCode' },
			h('span', { className: 'pa-grokCodeValue' }, oauthDevice.userCode),
			h('a', {
				className: 'pa-btnLink',
				href: oauthDevice.verificationUriComplete ?? oauthDevice.verificationUri,
				target: '_blank',
				rel: 'noreferrer',
			}, t('grokOpenLink'))),
		oauthStatus === 'ok'
			? h('p', { className: 'pa-hint pa-testOk' }, copy(t(preset.id === CHATGPT_PROVIDER ? 'chatgptSignedIn' : 'grokSignedIn'), { account: oauthEmail ?? t(preset.id === CHATGPT_PROVIDER ? 'chatgptAccount' : 'grokAccount') }))
			: null,
		oauthError === null ? null : h('p', { className: 'pa-hint pa-error', role: 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, oauthError))
	const catalogPanel = h('div', { key: 'panel', id: `${fieldId}-panel`, role: 'tabpanel', className: 'pah-addPanel', 'data-add-mode': 'catalog' },
		providerField,
		presetHint,
		preset?.kind === 'agent'
			? (isExternalAgentUiId(preset.id)
				? h('div', { key: 'agent-provider-login', 'data-provider-kind': 'agent', className: 'pah-agentSection' },
					h(ExternalAgentAddBox, { key: preset.id, t, preset, onSaved, onClose }))
				: h('div', { key: 'agent-provider-login', 'data-provider-kind': 'agent', className: 'pah-agentSection' },
					h('span', { className: 'ps-count' }, '该智能体提供商暂未接入。')))
			: h(React.Fragment, null,
				oauthSection,
				declaredEndpoint,
				preset?.oauth === true ? null : h(Field, { key: 'key', id: `${fieldId}-key`, label: t('accountKey'), hint: preset === undefined ? undefined : copy(t('presetEnvHint'), { env: preset.env }) },
					h(KeyInput, { id: `${fieldId}-key`, value: key, onChange: setKey, disabled: busy, t, placeholder: t('accountKeyPlaceholder') })),
				preset === undefined || preset.oauth === true ? null : reasoningField('catalog-reasoning', `${fieldId}-reasoning`, 'data-add-provider-reasoning', catalogReasoning, setCatalogReasoning),
				declaredModelsSection,
				preset === undefined || preset.oauth === true || preset.baseURL !== undefined ? null : h('div', { key: 'catalog-models', className: 'pah-modelsBlock' },
					h('h3', { className: 'pah-sectionTitle' }, t('modelsSectionTitle')),
					h('p', { className: 'pah-sectionSub' }, t('chooseProviderHint'))),
				catalogAdvanced))
	const customAdvanced = h('details', { key: 'advanced', className: 'pah-details' },
		h('summary', null, t('advanced')),
		h('div', { className: 'pah-grid' },
			labelField('clabel', `${fieldId}-clabel`, customLabel, setCustomLabel),
			h(Field, { key: 'cref', id: `${fieldId}-cref`, label: t('accountRef'), hint: t('accountRefHint') },
				h('input', {
					id: `${fieldId}-cref`,
					className: 'pa-input',
					type: 'text',
					value: customRef.length === 0 ? refFromRoute(customId.trim()) : customRef,
					disabled: busy,
					spellCheck: false,
					autoCapitalize: 'off',
					onChange: (event: any) => setCustomRef(event.target.value),
				}))))
	const customPanel = h('div', { key: 'panel', id: `${fieldId}-panel`, role: 'tabpanel', className: 'pah-addPanel', 'data-add-mode': 'custom' },
		h('div', { key: 'identity', className: 'pah-grid' },
			h(Field, { key: 'id', id: `${fieldId}-cid`, label: t('customId'), hint: t('customIdHint') },
				h('input', {
					id: `${fieldId}-cid`,
					className: 'pa-input',
					type: 'text',
					value: customId,
					disabled: busy,
					spellCheck: false,
					autoCapitalize: 'off',
					placeholder: t('customIdPlaceholder'),
					'data-autofocus': '',
					onChange: (event: any) => setCustomId(event.target.value),
				})),
			nameField('name', `${fieldId}-cname`, customName, setCustomName)),
		h('div', { key: 'endpoint', className: 'pah-grid' },
			h(Field, { key: 'api', id: `${fieldId}-api`, label: t('customApi') },
				h('select', {
					id: `${fieldId}-api`,
					className: 'pa-input',
					value: protocol,
					disabled: busy,
					onChange: (event: any) => setProtocol(event.target.value),
				}, PROTOCOLS.map((option: any) => h('option', { key: option.value, value: option.value }, t(option.key))))),
			h(Field, { key: 'url', id: `${fieldId}-url`, label: t('baseUrl') },
				h('input', {
					id: `${fieldId}-url`,
					className: 'pa-input',
					type: 'url',
					value: baseUrl,
					disabled: busy,
					placeholder: t('baseUrlPlaceholder'),
					spellCheck: false,
					onChange: (event: any) => setBaseUrl(event.target.value),
				}))),
		h(Field, { key: 'ckey', id: `${fieldId}-ckey`, label: t('accountKey') },
			h(KeyInput, { id: `${fieldId}-ckey`, value: customKey, onChange: setCustomKey, disabled: busy, t, placeholder: t('accountKeyPlaceholder') })),
		reasoningField('custom-reasoning', `${fieldId}-creasoning`, 'data-add-provider-reasoning', customReasoning, setCustomReasoning),
		h('div', { key: 'models', className: 'pah-modelsBlock' },
			h('div', { className: 'pah-sectionHead' },
				h('div', { className: 'pah-modelsHeading' },
					h('h3', { className: 'pah-sectionTitle' }, t('modelsSectionTitle')),
					modelCount(effectiveCustomModels.length, 'custom-count')),
				h('button', {
					type: 'button',
					className: 'pah-outlineButton',
					disabled: busy || discovering,
					onClick: () => { void discover() },
				}, t(discovering ? 'discovering' : 'discover'))),
			h(Field, { key: 'manual', id: `${fieldId}-manual-models`, label: t('manualModels'), hint: t('manualModelsHint') },
				h(ModelListEditor, { t, scope: 'custom', items: customItems, onChange: setCustomItems, draft: customDraft, onDraftChange: setCustomDraft, disabled: busy, inputId: `${fieldId}-manual-models` }))),
		customAdvanced)
	const acpField = (key: any, id: any, label: any, control: any, hint: any) => h(Field, { key, id, label, ...(hint === undefined ? {} : { hint }) }, control)
	const acpPanel = h('div', { key: 'panel', id: `${fieldId}-panel`, role: 'tabpanel', className: 'pah-addPanel', 'data-add-mode': 'custom-agent' },
		h('div', { key: 'main', className: 'pah-grid' },
			h(Field, { key: 'command', id: `${fieldId}-acp-command`, label: t('customAgentCommand'), hint: t('customAgentCommandHint') },
				h('input', {
					id: `${fieldId}-acp-command`,
					className: 'pa-input',
					type: 'text',
					value: acpCommand,
					disabled: busy,
					spellCheck: false,
					placeholder: t('customAgentCommandPlaceholder'),
					'data-custom-agent-command': 'true',
					'data-autofocus': '',
					onChange: (event: any) => setAcpCommand(event.target.value),
				})),
			h(Field, { key: 'args', id: `${fieldId}-acp-args`, label: t('customAgentArgs'), hint: t('customAgentArgsHint') },
				h('input', {
					id: `${fieldId}-acp-args`,
					className: 'pa-input',
					type: 'text',
					value: acpArgsText,
					disabled: busy,
					spellCheck: false,
					placeholder: t('customAgentArgsPlaceholder'),
					'data-custom-agent-args': 'true',
					onChange: (event: any) => setAcpArgsText(event.target.value),
				})),
			h(Field, { key: 'name', id: `${fieldId}-acp-name`, label: t('customAgentName') },
				h('input', {
					id: `${fieldId}-acp-name`,
					className: 'pa-input',
					type: 'text',
					value: acpAgentName,
					disabled: busy,
					placeholder: t('customAgentNamePlaceholder'),
					'data-custom-agent-name': 'true',
					onChange: (event: any) => setAcpAgentName(event.target.value),
				}))),
		h('div', { key: 'test', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
			h('button', {
				type: 'button',
				className: 'pah-outlineButton',
				disabled: busy || acpTesting,
				'data-custom-agent-test': 'true',
				onClick: () => { void testCustomAgent() },
			}, acpTesting ? t('customAgentTesting') : t('customAgentTest')),
			acpTestState === null
				? null
				: h('p', {
					key: 'result',
					className: acpTestState.ok ? 'pa-hint pa-testOk' : 'pah-error',
					role: acpTestState.ok ? 'status' : 'alert',
					'data-custom-agent-test-result': acpTestState.ok ? 'ok' : 'error',
					style: { margin: 0, flex: '1 1 240px', minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
				}, acpTestState.text)),
		h('details', { key: 'advanced', className: 'pah-details' },
			h('summary', null, t('advanced')),
			h('div', { className: 'pah-grid' },
				h('div', { key: 'env', style: { gridColumn: '1 / -1', minWidth: 0 } },
					acpField('env', `${fieldId}-acp-env`, t('customAgentEnv'), h(EnvVarListEditor, {
						t,
						rows: acpEnvRows,
						onChange: setAcpEnvRows,
						disabled: busy,
					}), t('customAgentEnvHint'))))))
	const isAgentAdd = mode === 'catalog' && preset?.kind === 'agent'
	return h('div', {
		ref: panelRef,
		className: 'pah-addCard',
		'data-add-provider-panel': 'true',
		role: 'region',
		'aria-label': t('addProviderTitle'),
		tabIndex: -1,
		onKeyDown: (event: any) => {
			if (event.key === 'Escape' && !busy) {
				event.stopPropagation()
				onClose()
			}
		},
	},
		h('div', { className: 'pah-addModes' },
			h('div', { className: 'pah-seg', role: 'tablist', 'aria-label': t('addProvider') },
				h('button', {
					type: 'button',
					role: 'tab',
					className: 'pah-segButton',
					'aria-selected': mode === 'catalog',
					disabled: busy,
					onClick: () => { setMode('catalog'); setError(null) },
				}, t('modeCatalog')),
				h('button', {
					type: 'button',
					role: 'tab',
					className: 'pah-segButton',
					'aria-selected': mode === 'custom',
					disabled: busy,
					onClick: () => { setMode('custom'); setError(null) },
				}, t('modeCustom')),
				h('button', {
					type: 'button',
					role: 'tab',
					className: 'pah-segButton',
					'aria-selected': mode === 'custom-agent',
					'data-add-tab': 'custom-agent',
					disabled: busy,
					onClick: () => { setMode('custom-agent'); setError(null) },
				}, t('modeCustomAgent'))),
			h('p', { className: 'pah-addHint' }, mode === 'catalog' ? t('addCatalogHint') : mode === 'custom' ? t('addCustomHint') : t('addCustomAgentHint'))),
		[mode === 'catalog' ? catalogPanel : mode === 'custom' ? customPanel : acpPanel, error === null ? null : h('p', { key: 'error', className: 'pah-error', role: 'alert' }, error)],
		h('div', { className: 'pah-editorFooter' },
			isAgentAdd
				? h('button', { type: 'button', className: 'pa-btnSecondary', disabled: busy, onClick: onClose }, t('cancel'))
				: h(DialogActions, {
					t,
					busy,
					confirmLabel: 'createProvider',
					busyLabel: 'creating',
					onCancel: onClose,
					onConfirm: submit,
					confirmDisabled: mode === 'custom-agent' ? false : (state.status !== 'ready' || state.writable !== true),
				})))
}
