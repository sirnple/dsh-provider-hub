/**
 * Bind the page's Host round-trips to the plugin's own Remote namespaces.
 * Components receive these callbacks instead of a context, so every
 * failure the UI renders is already classified (written, conflict,
 * invalid, refused) and no Remote namespace leaks into React.
 *
 * Revisions are read from the live store snapshot at call time, so a
 * retry after a conflict uses the revision a fresh `describe()` returned.
 * @param ctx - the page plugin's context.
 * @param getSnapshot - reads the page store snapshot.
 */
import { ACCOUNT_REF_PATTERN, CREDENTIALS_CHUNK, CUSTOM_ID_PATTERN, LLM_NS, NS, PROTOCOLS, TEST_URL } from '../constants.ts'
import { asString, messageOf } from '../lib/format.ts'
import { apiKeyFailure, isHttpUrl, makeAccountId, normalizeModels, normalizeReasoningLevel, plainAccount, plainModel, refFromRoute } from '../lib/models.ts'
import { isNativeProvider, nativeOAuthSpec } from '../lib/providers.ts'
import { collectRefs, normalizeCompaction, normalizeFailover, normalizeProvider, normalizeRoutes, refUsedElsewhere, routeIdTaken, routeProfileFor } from '../lib/schema.ts'
import type { Operations, Translator } from '../types.ts'

/**
 * Bind the page's Host round-trips to the plugin's own Remote namespaces.
 * `t` is the page's locale reader; it is required by the two error fallbacks
 * (`compactionCatalogFailed`, `testKeyRejected`) and defaults to the identity
 * function so a caller that omits it never triggers `ReferenceError: t is not
 * defined`.
 */
export function createOperations(ctx: any, getSnapshot: () => any, t: Translator = (key: any) => key): Operations {
	const settings = ctx.remote.settings
	const credentials = ctx.remote.credentials
	const llm = ctx.remote.llm
	const models = ctx.remote.models

	/** Map one settings mutate response onto the outcomes the page renders. */
	async function mutate(ns: any, ops: any) {
		const expected = getSnapshot()?.revisions?.[ns]
		const response = await settings.mutate(ns, ops, expected)
		if (response.ok) return { kind: 'written', view: response.value }
		const { code, message } = response.error
		return code === 'settings/conflict' ? { kind: 'conflict', message } : { kind: 'refused', message }
	}
	/** Store one key; a refusal names the Host message. */
	async function setKey(ref: any, key: any) {
		const response = await credentials.set(ref, key)
		return response.ok ? { kind: 'ok' } : { kind: 'refused', message: response.error.message }
	}
	/** Remove one stored key; a refusal is not fatal to a completed settings write. */
	async function removeKey(ref: any) {
		const response = await credentials.unset(ref)
		return response.ok ? { kind: 'ok' } : { kind: 'refused', message: response.error.message }
	}
	/** A field-level refusal whose message is a dictionary key. */
	function invalid(key: any) {
		return { kind: 'invalid', key }
	}
	/** Describe stored keys in chunks, since the Remote caps references per call. */
	async function describeKeys(refs: any) {
		const merged = {}
		for (let index = 0; index < refs.length; index += CREDENTIALS_CHUNK) {
			const chunk = refs.slice(index, index + CREDENTIALS_CHUNK)
			const response = await credentials.describe(chunk)
			if (response.ok) Object.assign(merged, response.value ?? {})
		}
		return merged
	}
	/** Route diagnostics from the adapter registry; a failure here is not fatal. */
	async function readDiagnostics() {
		const diagnostics: Record<string, any> = {}
		const response = await llm.listConfigurableProviders()
		if (!response.ok) return diagnostics
		for (const entry of response.value ?? []) {
			const provider = asString(entry?.provider)
			if (provider === undefined) continue
			diagnostics[provider] = {
				displayName: asString(entry.displayName),
				error: asString(entry.error),
			}
		}
		return diagnostics
	}
	/** Currently routable models grouped by provider; the compaction editor uses these as its only choices. */
	async function readModelCatalog() {
		if (typeof models?.catalog !== 'function') return { groups: [], error: null }
		try {
			const response = await models.catalog()
			if (!response?.ok) return { groups: [], error: response?.error?.message ?? t('compactionCatalogFailed') }
			const groups = Array.isArray(response.value?.groups) ? response.value.groups : []
			return {
				groups: groups
					.filter((group: any) => group !== null && typeof group === 'object' && typeof group.id === 'string' && group.id.length > 0)
					.map((group: any) => ({
						id: group.id,
						name: typeof group.name === 'string' && group.name.length > 0 ? group.name : group.id,
						models: (Array.isArray(group.models) ? group.models : [])
							.filter((model: any) => model !== null && typeof model === 'object' && typeof model.id === 'string' && model.id.length > 0)
							.map((model: any) => ({ id: model.id, name: typeof model.name === 'string' && model.name.length > 0 ? model.name : model.id })),
					}))
					.filter((group: any) => group.models.length > 0),
				error: null,
			}
		} catch (error) {
			return { groups: [], error: messageOf(error) }
		}
	}
	/** Point a provider's pi-ai route at one credential reference, creating the route when it is absent. */
	async function pointRouteAt(provider: any, ref: any) {
		const route = getSnapshot()?.routes?.[provider.id]
		if (route === undefined) return mutate(LLM_NS, [{ op: 'set', path: ['providers', provider.id], value: routeProfileFor(provider, ref) }])
		const ops: any[] = [{ op: 'set', path: ['providers', provider.id, 'apiKeyEnv'], value: ref }]
		const reasoning = normalizeReasoningLevel(provider?.reasoning)
		if (reasoning !== undefined && normalizeReasoningLevel(route.reasoning) !== reasoning) {
			ops.push({ op: 'set', path: ['providers', provider.id, 'reasoning'], value: reasoning })
		}
		return mutate(LLM_NS, ops)
	}
	/** Validate the fields every account form shares. */
	function accountFailure({ label, ref, key, provider, editing }: any) {
		if (label.trim().length === 0) return invalid('labelRequired')
		if (!ACCOUNT_REF_PATTERN.test(ref)) return invalid('refInvalid')
		if (!editing) {
			if (provider.accounts.some((account: any) => account.ref === ref)) return invalid('refDuplicate')
			if (key.trim().length === 0) return invalid('keyRequired')
		}
		const failure = apiKeyFailure(key.trim())
		if (failure !== undefined) return invalid(failure)
		return undefined
	}
	/** Guard every write flow so a transport throw becomes a rendered message. */
	function guarded(fn: any) {
		return async (input: any) => {
			try {
				return await fn(input)
			} catch (error) {
				return { kind: 'refused', message: messageOf(error) }
			}
		}
	}
	/**
	 * Update one provider entry and, when needed, its llm-pi-ai route.
	 * Native OAuth providers only rename their page entry; catalog providers
	 * keep using built-in defaults unless baseURL/models overrides remain;
	 * declarative providers create or remove their own route from the list.
	 */
	async function updateProviderRecord({ providerIndex, provider, name, baseURL, api, models, modelsOverridden, reasoning }: any) {
		const trimmedName = String(name ?? '').trim()
		if (trimmedName.length === 0) return invalid('displayNameRequired')
		const snapshot = getSnapshot()
		const live = snapshot.providers[providerIndex] ?? provider
		if (live === undefined) return invalid('modelsReadOnly')
		if (isNativeProvider(live.id)) {
			const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'name'], value: trimmedName }])
			return written.kind === 'written' ? { kind: 'ok', routeActive: true } : written
		}
		const route = snapshot.routes?.[live.id]
		const trimmedBaseURL = String(baseURL ?? '').trim()
		const index = String(providerIndex)
		// `reasoning === undefined` means a legacy caller did not manage the
		// field: keep whatever the provider already declares. An explicit ''
		// clears both copies back to the model default.
		const reasoningExplicit = reasoning !== undefined
		const providerReasoning = normalizeReasoningLevel(live.reasoning)
		const desiredReasoning = reasoningExplicit ? normalizeReasoningLevel(reasoning) : providerReasoning
		const routeReasoning = normalizeReasoningLevel(route?.reasoning)
		const reasoningSetOp = { op: 'set', path: ['providers', live.id, 'reasoning'], value: desiredReasoning }
		const reasoningUnsetOp = { op: 'unset', path: ['providers', live.id, 'reasoning'] }
		const collectModels = () => {
			const list = []
			for (const model of Array.isArray(models) ? models : []) {
				if (model === null || typeof model !== 'object' || typeof model.id !== 'string' || model.id.trim().length === 0) return undefined
				list.push(plainModel({ ...model, id: model.id.trim(), name: asString(model.name)?.trim() || model.id.trim() }))
			}
			return list
		}
		if (live.catalog === true) {
			if (trimmedBaseURL.length > 0 && !isHttpUrl(trimmedBaseURL)) return invalid('customBaseUrlInvalid')
			if (models !== undefined && models !== null && !Array.isArray(models)) return invalid('customModelsInvalid')
			const plainModels = collectModels()
			if (plainModels === undefined) return invalid('customModelsInvalid')
			const storedModels = plainModels.map((model: any) => ({ ...model, input: [...(model.input ?? ['text'])] }))
			const overridden = modelsOverridden === true && plainModels.length > 0
			const wantsReasoningSet = desiredReasoning !== undefined && routeReasoning !== desiredReasoning
			const wantsReasoningUnset = reasoningExplicit && desiredReasoning === undefined && route?.reasoning !== undefined
			const llmNeeded = route !== undefined || trimmedBaseURL.length > 0 || overridden || wantsReasoningSet
			if (llmNeeded) {
				const llmOps: any[] = [{ op: 'set', path: ['providers', live.id, 'displayName'], value: trimmedName }]
				if (trimmedBaseURL.length > 0) llmOps.push({ op: 'set', path: ['providers', live.id, 'baseURL'], value: trimmedBaseURL })
				else if (route?.baseURL !== undefined) llmOps.push({ op: 'unset', path: ['providers', live.id, 'baseURL'] })
				if (overridden) llmOps.push({ op: 'set', path: ['providers', live.id, 'models'], value: plainModels })
				else if (route?.models !== undefined) llmOps.push({ op: 'unset', path: ['providers', live.id, 'models'] })
				if (wantsReasoningSet) llmOps.push(reasoningSetOp)
				else if (wantsReasoningUnset) llmOps.push(reasoningUnsetOp)
				const routed = await mutate(LLM_NS, llmOps)
				if (routed.kind !== 'written') return routed
			}
			const ownOps: any[] = [{ op: 'set', path: ['providers', index, 'name'], value: trimmedName }]
			if (trimmedBaseURL.length > 0) ownOps.push({ op: 'set', path: ['providers', index, 'baseURL'], value: trimmedBaseURL })
			else if (live.baseURL !== undefined) ownOps.push({ op: 'unset', path: ['providers', index, 'baseURL'] })
			if (overridden) ownOps.push({ op: 'set', path: ['providers', index, 'models'], value: storedModels })
			else if (live.models !== undefined) ownOps.push({ op: 'unset', path: ['providers', index, 'models'] })
			if (reasoningExplicit) {
				if (desiredReasoning !== undefined) {
					if (normalizeReasoningLevel(live.reasoning) !== desiredReasoning) ownOps.push({ op: 'set', path: ['providers', index, 'reasoning'], value: desiredReasoning })
				} else if (live.reasoning !== undefined) {
					ownOps.push({ op: 'unset', path: ['providers', index, 'reasoning'] })
				}
			}
			const written = await mutate(NS, ownOps)
			return written.kind === 'written' ? { kind: 'ok', routeActive: true } : written
		}
		if (!PROTOCOLS.some((protocol: any) => protocol.value === api)) return invalid('customNeedsApi')
		if (trimmedBaseURL.length === 0) return invalid('customNeedsBaseUrl')
		if (!isHttpUrl(trimmedBaseURL)) return invalid('customBaseUrlInvalid')
		if (!Array.isArray(models)) return invalid('customModelsInvalid')
		const plainModels = collectModels()
		if (plainModels === undefined) return invalid('customModelsInvalid')
		const storedModels = plainModels.map((model: any) => ({ ...model, input: [...(model.input ?? ['text'])] }))
		const nextRouteReasoning = reasoningExplicit ? desiredReasoning : (providerReasoning ?? routeReasoning)
		if (plainModels.length > 0) {
			const ref = asString(route?.apiKeyEnv) ?? live.accounts?.find((account: any) => typeof account?.ref === 'string' && account.ref.length > 0)?.ref
			if (ref === undefined) return invalid('refInvalid')
			const profile: any = {
				...(route !== null && typeof route === 'object' ? route : {}),
				apiKeyEnv: ref,
				api,
				baseURL: trimmedBaseURL,
				displayName: trimmedName,
				models: plainModels,
			}
			if (nextRouteReasoning !== undefined) profile.reasoning = nextRouteReasoning
			else delete profile.reasoning
			const routed = await mutate(LLM_NS, [{ op: 'set', path: ['providers', live.id], value: profile }])
			if (routed.kind !== 'written') return routed
		} else if (route !== undefined) {
			const routed = await mutate(LLM_NS, [{ op: 'unset', path: ['providers', live.id] }])
			if (routed.kind !== 'written') return routed
		}
		const ownOps = []
		if (live.name !== trimmedName) ownOps.push({ op: 'set', path: ['providers', index, 'name'], value: trimmedName })
		if (live.api !== api) ownOps.push({ op: 'set', path: ['providers', index, 'api'], value: api })
		if ((live.baseURL ?? '') !== trimmedBaseURL) ownOps.push({ op: 'set', path: ['providers', index, 'baseURL'], value: trimmedBaseURL })
		ownOps.push({ op: 'set', path: ['providers', index, 'models'], value: storedModels })
		if (reasoningExplicit) {
			if (desiredReasoning !== undefined) {
				if (normalizeReasoningLevel(live.reasoning) !== desiredReasoning) ownOps.push({ op: 'set', path: ['providers', index, 'reasoning'], value: desiredReasoning })
			} else if (live.reasoning !== undefined) {
				ownOps.push({ op: 'unset', path: ['providers', index, 'reasoning'] })
			}
		}
		const written = await mutate(NS, ownOps)
		return written.kind === 'written' ? { kind: 'ok', routeActive: plainModels.length > 0 } : written
	}

	/** Check whether a model account is used by an active session; unsupported/failed probes never block deletion. */
	async function checkAccountInUse({ providerId, ref }: any = {}) {
		try {
			const query = `provider=${encodeURIComponent(providerId ?? '')}&ref=${encodeURIComponent(ref ?? '')}`
			const response = await fetch(`/api/provider-accounts-in-use?${query}`, { credentials: 'same-origin' })
			if (!response?.ok) return { inUse: false }
			const body = await response.json()
			if (body?.ok === true && body.inUse === true) {
				return { inUse: true, message: body.message || '该账号当前正被活跃会话使用中，请先关闭或切换相关会话后再移除。' }
			}
			return { inUse: false }
		} catch {
			return { inUse: false }
		}
	}

	return {
		checkAccountInUse,
		/**
		 * Read the page: both namespaces, the key states, and route
		 * diagnostics. A throw becomes the same `{ ok: false }` shape a
		 * refused Remote answer produces, which is what the store expects.
		 */
		read: async () => {
			try {
				const described = await settings.describe()
				if (!described.ok) return { ok: false, message: described.error.message }
				const views = Array.isArray(described.value?.namespaces) ? described.value.namespaces : []
				const own = views.find((view: any) => view.ns === NS)
				if (own === undefined) return { ok: false, missing: true, message: `settings namespace "${NS}" is not mounted` }
				const llmView = views.find((view: any) => view.ns === LLM_NS)
				const rawProviders = Array.isArray(own.value?.providers) ? own.value.providers : []
				const providers = rawProviders.map(normalizeProvider).filter((provider: any) => provider !== undefined)
				const routes = llmView === undefined ? {} : normalizeRoutes(llmView.value?.providers)
				const refs = collectRefs(providers)
				const [storedKeys, diagnostics, catalog] = await Promise.all([
					refs.length === 0 ? Promise.resolve({}) : describeKeys(refs),
					readDiagnostics(),
					readModelCatalog(),
				])
				return {
					ok: true,
					writable: described.value.writable === true,
					providers,
					routes,
					credentials: storedKeys,
					diagnostics,
					failover: normalizeFailover(own.value?.failover),
					compaction: normalizeCompaction(own.value?.compaction),
					modelCatalog: catalog.groups,
					modelCatalogError: catalog.error,
					revisions: { [NS]: own.revision, [LLM_NS]: llmView?.revision },
					llmMounted: llmView !== undefined,
				}
			} catch (error) {
				return { ok: false, message: messageOf(error) }
			}
		},

		/** Probe a configured route, or a draft endpoint with a typed key. */
		/** Verify one account's stored key against the provider; unsupported means no probe exists. */
		/** Record the signed-in Grok Build provider so its billing joins the quota surfaces. */
		ensureGrokProvider: guarded(async ({ index, label }: any) => {
			await mutate(NS, [{
				op: 'set',
				path: ['providers', String(index)],
				value: {
					id: 'grok-build',
					name: 'Grok Build',
					catalog: false,
					accounts: [{ id: 'grok-build-a1', label, ref: 'GROK_BUILD_OAUTH' }],
				},
			}])
			return { kind: 'ok' }
		}),

		/** Record the signed-in ChatGPT subscription so its plan and models appear. */
		ensureChatGptProvider: guarded(async ({ index, label }: any) => {
			await mutate(NS, [{
				op: 'set',
				path: ['providers', String(index)],
				value: {
					id: 'chatgpt',
					name: 'ChatGPT Subscription',
					catalog: false,
					accounts: [{ id: 'chatgpt-a1', label, ref: 'CHATGPT_OAUTH' }],
				},
			}])
			return { kind: 'ok' }
		}),

		testKey: guarded(async ({ providerId, ref }: any) => {
			let response
			try {
				response = await fetch(TEST_URL, {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(ref === undefined ? { providerId } : { providerId, ref }),
				})
			} catch (error) {
				return { kind: 'failed', message: messageOf(error) }
			}
			if (response.status === 404) return { kind: 'unsupported' }
			let body
			try {
				body = await response.json()
			} catch {
				return { kind: 'failed', message: 'the test route did not answer with JSON' }
			}
			if (body !== null && typeof body === 'object' && body.supported === false) return { kind: 'unsupported' }
			if (body !== null && typeof body === 'object' && body.ok === true) return { kind: 'valid' }
			const message = body !== null && typeof body === 'object' && typeof body.error === 'string' ? body.error : t('testKeyRejected')
			return { kind: 'invalid', message }
		}),

		discover: guarded(async (request: any) => {
			const response = await llm.discoverModels(LLM_NS, request)
			if (response.ok) return { kind: 'found', models: Array.isArray(response.value) ? response.value : [] }
			return { kind: 'refused', message: response.error.message }
		}),

		/** Add one account to an existing provider and store its key. */
		addAccount: guarded(async ({ providerIndex, provider, label, key, ref, activate }: any) => {
			const accountRef = ref.trim()
			const failure = accountFailure({ label, ref: accountRef, key, provider, editing: false })
			if (failure !== undefined) return failure
			const stored = await setKey(accountRef, key.trim())
			if (stored.kind !== 'ok') return stored
			const accounts = [...provider.accounts.map(plainAccount), plainAccount({ id: makeAccountId(provider.id, provider.accounts), label: label.trim(), ref: accountRef })]
			const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'accounts'], value: accounts }])
			if (written.kind !== 'written') return written
			if (activate) {
				const routed = await pointRouteAt(provider, accountRef)
				if (routed.kind !== 'written') return routed
			}
			return { kind: 'ok' }
		}),

		/** Add a native OAuth account whose token bundle was stored by the verified device flow. */
		addOAuthAccount: guarded(async ({ providerIndex, provider, label, ref }: any) => {
			const native = nativeOAuthSpec(provider.id)
			if (native === undefined) return invalid('refInvalid')
			if (label.trim().length === 0) return invalid('labelRequired')
			if (typeof ref !== 'string' || !native.pattern.test(ref)) return invalid('refInvalid')
			if (provider.accounts.some((account: any) => account.ref === ref)) return invalid('refDuplicate')
			const accounts = [...provider.accounts.map(plainAccount), plainAccount({ id: makeAccountId(provider.id, provider.accounts), label: label.trim(), ref })]
			const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'accounts'], value: accounts }])
			return written.kind === 'written' ? { kind: 'ok' } : written
		}),

		/** Persist one provider's session-sticky load-balancing switch. */
		setProviderLoadBalance: guarded(async ({ providerIndex, enabled }: any) => {
			const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'loadBalance'], value: enabled === true }])
			return written.kind === 'written' ? { kind: 'ok' } : written
		}),

		/** Point the provider's route at an existing account. */
		activateAccount: guarded(async ({ providerIndex, account, provider }: any) => {
			if (isNativeProvider(provider.id)) {
				const selected = provider.accounts.find((candidate: any) => candidate.ref === account.ref)
				if (selected === undefined) return invalid('refInvalid')
				const ordered = [selected, ...provider.accounts.filter((candidate: any) => candidate.ref !== account.ref)].map(plainAccount)
				const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'accounts'], value: ordered }])
				return written.kind === 'written' ? { kind: 'ok' } : written
			}
			const routed = await pointRouteAt(provider, account.ref)
			return routed.kind === 'written' ? { kind: 'ok' } : routed
		}),

		/** Rename an account and, when a new key was typed, replace its stored key. */
		updateAccount: guarded(async ({ providerIndex, accountIndex, provider, account, label, key }: any) => {
			const failure = accountFailure({ label, ref: account.ref, key, provider, editing: true })
			if (failure !== undefined) return failure
			const trimmed = key.trim()
			if (trimmed.length > 0) {
				const stored = await setKey(account.ref, trimmed)
				if (stored.kind !== 'ok') return stored
			}
			if (label.trim() === account.label) return { kind: 'ok' }
			const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'accounts', String(accountIndex), 'label'], value: label.trim() }])
			return written.kind === 'written' ? { kind: 'ok' } : written
		}),

		/** Remove one account, repointing or clearing the route when it was the active one. */
		removeAccount: guarded(async ({ providerIndex, accountIndex, provider, account, removeCredential }: any) => {
			const inUse = await checkAccountInUse({ providerId: provider.id, ref: account.ref })
			if (inUse.inUse === true) return { kind: 'in-use', message: inUse.message }
			const remaining = provider.accounts.filter((_: any, index: any) => index !== accountIndex)
			const written = await mutate(NS, [{ op: 'unset', path: ['providers', String(providerIndex), 'accounts', String(accountIndex)] }])
			if (written.kind !== 'written') return written
			const route = getSnapshot()?.routes?.[provider.id]
			if (route !== undefined && asString(route.apiKeyEnv) === account.ref) {
				const nextRef = remaining.length > 0 ? remaining[0].ref : undefined
				const llmOps = nextRef === undefined
					? [{ op: 'unset', path: ['providers', provider.id, 'apiKeyEnv'] }]
					: [{ op: 'set', path: ['providers', provider.id, 'apiKeyEnv'], value: nextRef }]
				const routed = await mutate(LLM_NS, llmOps)
				if (routed.kind !== 'written') return routed
			}
			if (removeCredential) {
				const providers = getSnapshot()?.providers ?? []
				if (!refUsedElsewhere(providers, account.ref, providerIndex, accountIndex)) await removeKey(account.ref)
			}
			return { kind: 'ok' }
		}),

		/** Create a catalog route and the page entry that fronts it. */
		addCatalogProvider: guarded(async ({ preset, name, label, key, ref, reasoning }: any) => {
			const providerName = name.trim()
			const accountRef = ref.trim()
			const providerReasoning = normalizeReasoningLevel(reasoning)
			if (providerName.length === 0) return invalid('displayNameRequired')
			const failure = accountFailure({ label, ref: accountRef, key, provider: { accounts: [] }, editing: false })
			if (failure !== undefined) return failure
			if (getSnapshot().providers.some((provider: any) => provider.id === preset.id)) return invalid('providerDuplicate')
			const stored = await setKey(accountRef, key.trim())
			if (stored.kind !== 'ok') return stored
			// A catalog route needs only the reference: pi-ai supplies api, endpoint, and models.
			const routeOps: any[] = [
				{ op: 'set', path: ['providers', preset.id, 'apiKeyEnv'], value: accountRef },
				{ op: 'set', path: ['providers', preset.id, 'displayName'], value: providerName },
			]
			if (providerReasoning !== undefined) routeOps.push({ op: 'set', path: ['providers', preset.id, 'reasoning'], value: providerReasoning })
			const routed = await mutate(LLM_NS, routeOps)
			if (routed.kind !== 'written') return routed
			const account = { id: makeAccountId(preset.id, []), label: label.trim(), ref: accountRef }
			const index = getSnapshot().providers.length
			const written = await mutate(NS, [{
				op: 'set',
				path: ['providers', String(index)],
				value: {
					id: preset.id,
					name: providerName,
					catalog: true,
					...(providerReasoning === undefined ? {} : { reasoning: providerReasoning }),
					...(preset.balanceKind === undefined ? {} : { balanceKind: preset.balanceKind }),
					accounts: [account],
				},
			}])
			return written.kind === 'written' ? { kind: 'ok' } : written
		}),

		/** Create a hand-declared route plus the page entry that fronts it. */
		addCustomProvider: guarded(async ({ id, name, api, baseURL, models, label, key, ref, reasoning }: any) => {
			const routeId = id.trim()
			const providerName = name.trim()
			const accountRef = ref.trim()
			const providerReasoning = normalizeReasoningLevel(reasoning)
			if (!CUSTOM_ID_PATTERN.test(routeId)) return invalid('customIdInvalid')
			if (routeIdTaken(getSnapshot().providers, getSnapshot().routes, routeId)) return invalid('customIdTaken')
			if (providerName.length === 0) return invalid('displayNameRequired')
			if (baseURL.trim().length === 0) return invalid('customNeedsBaseUrl')
			if (!isHttpUrl(baseURL.trim())) return invalid('customBaseUrlInvalid')
			if (!PROTOCOLS.some((protocol: any) => protocol.value === api)) return invalid('customNeedsApi')
			if (!Array.isArray(models)) return invalid('customModelsInvalid')
			const failure = accountFailure({ label, ref: accountRef, key, provider: { accounts: [] }, editing: false })
			if (failure !== undefined) return failure
			const endpoint = baseURL.trim()
			const plainModels = models.map(plainModel)
			const stored = await setKey(accountRef, key.trim())
			if (stored.kind !== 'ok') return stored
			// A model-less provider is a saved draft: DSH's llm-pi-ai strict
			// resolver refuses a custom route with zero models, so keep the
			// provider and key in this page's namespace until models are added.
			if (plainModels.length > 0) {
				const profile: any = { apiKeyEnv: accountRef, api, baseURL: endpoint, models: plainModels }
				if (providerReasoning !== undefined) profile.reasoning = providerReasoning
				const routed = await mutate(LLM_NS, [{ op: 'set', path: ['providers', routeId], value: profile }])
				if (routed.kind !== 'written') return routed
			}
			const account = { id: makeAccountId(routeId, []), label: label.trim(), ref: accountRef }
			const index = getSnapshot().providers.length
			const written = await mutate(NS, [{
				op: 'set',
				path: ['providers', String(index)],
				value: {
					id: routeId,
					name: providerName,
					catalog: false,
					api,
					baseURL: endpoint,
					models: plainModels.map((model: any) => ({ ...model, input: [...model.input ?? ['text']] })),
					...(providerReasoning === undefined ? {} : { reasoning: providerReasoning }),
					accounts: [account],
				},
			}])
			return written.kind === 'written' ? { kind: 'ok', needsModels: plainModels.length === 0 } : written
		}),

		/** Update the display name, endpoint, protocol and models of any model provider. */
		updateProvider: guarded(updateProviderRecord),

		/** Backwards-compatible custom-provider model-only update. */
		updateProviderModels: guarded(async ({ providerIndex, provider, models }: any) => {
			const snapshot = getSnapshot()
			const live = snapshot.providers[providerIndex] ?? provider
			if (live === undefined || live.catalog !== false || isNativeProvider(live.id)) return invalid('modelsReadOnly')
			const route = snapshot.routes?.[live.id]
			return updateProviderRecord({
				providerIndex,
				provider,
				name: live.name,
				baseURL: asString(live.baseURL) ?? asString(route?.baseURL) ?? '',
				api: asString(live.api) ?? asString(route?.api) ?? '',
				models,
				modelsOverridden: true,
				reasoning: normalizeReasoningLevel(live.reasoning),
			})
		}),

		/** Delete a provider: its route first, then the page entry, then its unused keys. */
		removeProvider: guarded(async ({ providerIndex, provider, removeCredential }: any) => {
			// The page entry goes first. If that write is refused the route stays,
			// so the provider keeps working; the reverse order could leave a route
			// deleted while the entry still claims the provider, which hides every
			// model of that route from the picker.
			const written = await mutate(NS, [{ op: 'unset', path: ['providers', String(providerIndex)] }])
			if (written.kind !== 'written') return written
			if (Object.hasOwn(getSnapshot().routes, provider.id)) {
				const routed = await mutate(LLM_NS, [{ op: 'unset', path: ['providers', provider.id] }])
				if (routed.kind !== 'written') return routed
			}
			if (removeCredential) {
				const providers = getSnapshot()?.providers ?? []
				for (const account of provider.accounts) {
					if (!providers.some((candidate: any, index: any) => index !== providerIndex && candidate.accounts.some((other: any) => other.ref === account.ref))) await removeKey(account.ref)
				}
			}
			return { kind: 'ok' }
		}),

		/** Copy detected llm-pi-ai routes into the page's provider list only. */
		importRoutes: guarded(async ({ entries, accountLabel }: any) => {
			if (!Array.isArray(entries) || entries.length === 0) return invalid('importEmpty')
			const base = getSnapshot().providers.length
			const ops = entries.map(({ id, route }: any, offset: any) => {
				const ref = asString(route?.apiKeyEnv) ?? refFromRoute(id)
				const entry: any = {
					id,
					name: asString(route?.displayName) ?? id,
					catalog: asString(route?.api) === undefined && asString(route?.baseURL) === undefined,
					accounts: [{ id: makeAccountId(id, []), label: accountLabel, ref }],
				}
				const api = asString(route?.api)
				if (api !== undefined) entry.api = api
				const baseURL = asString(route?.baseURL)
				if (baseURL !== undefined) entry.baseURL = baseURL
				const models = normalizeModels(route?.models)
				if (models !== undefined) entry.models = models
				const reasoning = normalizeReasoningLevel(route?.reasoning)
				if (reasoning !== undefined) entry.reasoning = reasoning
				return { op: 'set', path: ['providers', String(base + offset)], value: entry }
			})
			const written = await mutate(NS, ops)
			return written.kind === 'written' ? { kind: 'ok' } : written
		}),

		/** Toggle the failover block in the page's own namespace. */
		setFailover: guarded(async ({ enabled }: any) => {
			const written = await mutate(NS, [{ op: 'set', path: ['failover', 'enabled'], value: enabled === true }])
			return written.kind === 'written' ? { kind: 'ok' } : written
		}),

		/** Persist the complete validated compaction policy in one revision. */
		setCompaction: guarded(async (draft: any) => {
			const value = normalizeCompaction(draft)
			if (value.thresholdPercent !== draft?.thresholdPercent
				|| value.providerOverrides.length !== (draft.providerOverrides?.length ?? 0)
				|| value.agentProviderOverrideEnabled.length !== (draft.agentProviderOverrideEnabled?.length ?? 0)
				|| value.agentProviderOverrides.length !== (draft.agentProviderOverrides?.length ?? 0)) return invalid('compactionInvalid')
			const written = await mutate(NS, [{ op: 'set', path: ['compaction'], value: { ...value, configured: true } }])
			return written.kind === 'written' ? { kind: 'ok' } : written
		}),
	}
}
