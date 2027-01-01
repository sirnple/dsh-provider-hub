/** One account row from stored settings, or `undefined` when it names no reference. */
import { COMPACTION_DEFAULTS, EXTERNAL_AGENT_COMPACTION, MAX_PROVIDER_OVERRIDES } from '../constants.ts'
import { asString, positiveInteger } from './format.ts'
import { normalizeModels, normalizeReasoningLevel, plainModel } from './models.ts'
export function normalizeAccount(raw: any) {
	if (raw === null || typeof raw !== 'object') return undefined
	const ref = asString(raw.ref)
	if (ref === undefined || ref.length === 0) return undefined
	return { id: asString(raw.id) ?? ref, label: asString(raw.label) ?? ref, ref }
}
/** One provider card from stored settings. Malformed entries degrade instead of throwing. */
export function normalizeProvider(raw: any) {
	if (raw === null || typeof raw !== 'object') return undefined
	const id = asString(raw.id)
	if (id === undefined || id.length === 0) return undefined
	const provider: any = { id, name: asString(raw.name) ?? id, catalog: raw.catalog === true, loadBalance: raw.loadBalance === true, accounts: [] }
	const api = asString(raw.api)
	if (api !== undefined && api.length > 0) provider.api = api
	const baseURL = asString(raw.baseURL)
	if (baseURL !== undefined && baseURL.length > 0) provider.baseURL = baseURL
	const reasoning = normalizeReasoningLevel(raw.reasoning)
	if (reasoning !== undefined) provider.reasoning = reasoning
	const models = normalizeModels(raw.models)
	if (models !== undefined) provider.models = models
	if (Array.isArray(raw.accounts)) provider.accounts = raw.accounts.map(normalizeAccount).filter((account: any) => account !== undefined)
	return provider
}
/** The pi-ai route table, as a plain dict. */
export function normalizeRoutes(value: any) {
	const routes: Record<string, any> = {}
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return routes
	for (const [id, profile] of Object.entries(value)) {
		routes[id] = profile !== null && typeof profile === 'object' && !Array.isArray(profile) ? profile : {}
	}
	return routes
}
export function normalizeFailover(raw: any) {
	const value = raw !== null && typeof raw === 'object' ? raw : {}
	return {
		enabled: value.enabled === true,
		codes: Array.isArray(value.codes) ? value.codes.filter((code: any) => typeof code === 'string') : [],
		maxHops: typeof value.maxHops === 'number' && Number.isFinite(value.maxHops) ? value.maxHops : undefined,
	}
}
/** Normalize the own-namespace compaction policy; malformed entries fall back safely. */
export function normalizeCompaction(raw: any) {
	const value = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
	const thresholdPercent = positiveInteger(value.thresholdPercent)
	const providerOverrides = Array.isArray(value.providerOverrides) ? value.providerOverrides : []
	const agentProviderOverrideEnabled = Array.isArray(value.agentProviderOverrideEnabled) ? value.agentProviderOverrideEnabled : []
	const agentProviderOverrides = Array.isArray(value.agentProviderOverrides) ? value.agentProviderOverrides : []
	return {
		configured: value.configured === true,
		thresholdPercent: thresholdPercent !== undefined && thresholdPercent <= 100 ? thresholdPercent : COMPACTION_DEFAULTS.thresholdPercent,
		providerOverrides: (providerOverrides as any[]).flatMap((entry: any) => {
			if (entry === null || typeof entry !== 'object' || typeof entry.provider !== 'string' || entry.provider.trim().length === 0) return []
			const percent = positiveInteger(entry.thresholdPercent)
			if (percent === undefined || percent > 100) return []
			return [{ provider: entry.provider.trim(), thresholdPercent: percent }]
		}).slice(0, MAX_PROVIDER_OVERRIDES),
		agentProviderOverrideEnabled: (EXTERNAL_AGENT_COMPACTION as readonly any[])
			.filter((definition: any) => agentProviderOverrideEnabled.includes(definition.id))
			.map((definition: any) => definition.id),
		agentProviderOverrides: (agentProviderOverrides as any[]).flatMap((entry: any) => {
			if (entry === null || typeof entry !== 'object' || !(EXTERNAL_AGENT_COMPACTION as readonly any[]).some((definition: any) => definition.id === entry.provider)) return []
			if (entry.mode === 'tokens') return []
			const percent = positiveInteger(entry.thresholdPercent)
			if (percent === undefined || percent > 100) return []
			return [{ provider: entry.provider, thresholdPercent: percent }]
		}).slice(0, EXTERNAL_AGENT_COMPACTION.length),
	}
}
/** Every distinct credential reference a provider list mentions. */
export function collectRefs(providers: any) {
	const seen = new Set()
	for (const provider of providers) for (const account of provider.accounts) if (!seen.has(account.ref)) seen.add(account.ref)
	return [...seen]
}
/** Whether a reference is still used by an account other than the one being changed. */
export function refUsedElsewhere(providers: any, ref: any, skipProviderIndex: any, skipAccountIndex: any) {
	return providers.some((provider: any, providerIndex: any) => provider.accounts.some((account: any, accountIndex: any) => account.ref === ref && !(providerIndex === skipProviderIndex && accountIndex === skipAccountIndex)))
}
/** Whether a credential reference currently resolves to a key. */
export function credentialConfigured(credentials: any, ref: any) {
	return credentials !== null && typeof credentials === 'object' && credentials[ref]?.configured === true
}
/** The route profile written when a page-created route has no `llm-pi-ai` entry yet. */
export function routeProfileFor(provider: any, ref: any) {
	const profile: any = { apiKeyEnv: ref }
	if (typeof provider?.name === 'string' && provider.name.length > 0) profile.displayName = provider.name
	const reasoning = normalizeReasoningLevel(provider?.reasoning)
	if (reasoning !== undefined) profile.reasoning = reasoning
	if (provider.api !== undefined) profile.api = provider.api
	if (provider.baseURL !== undefined) profile.baseURL = provider.baseURL
	if (provider.models !== undefined) profile.models = provider.models.map(plainModel)
	return profile
}
/** A router route id for a new custom provider is unique across both namespaces. */
export function routeIdTaken(providers: any, routes: any, id: any) {
	return providers.some((provider: any) => provider.id === id) || Object.hasOwn(routes, id)
}
