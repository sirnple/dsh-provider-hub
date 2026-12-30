/** Parse one integer percentage from an input string. */
import { COMPACTION_DEFAULTS, EXTERNAL_AGENT_COMPACTION, MAX_PROVIDER_OVERRIDES } from '../constants.ts'
import { normalizeCompaction } from './schema.ts'
export function positiveCompactionPercent(value: any) {
	const text = String(value).trim()
	if (!/^[0-9]+$/.test(text)) return undefined
	const number = Number(text)
	return Number.isInteger(number) && number >= 1 && number <= 100 ? number : undefined
}
/** Enabled native model-provider overrides, each with one percentage. */
export function compactionProviderUiRows(policy: any) {
	return (policy?.providerOverrides ?? []).map((entry: any) => ({ provider: entry.provider, percentText: String(entry.thresholdPercent) }))
}
/** Both external Agent Provider rows; the master switch defaults off (vendor default). */
export function compactionAgentUiRows(policy: any) {
	const active = normalizeCompaction(policy).agentProviderOverrideEnabled
	return EXTERNAL_AGENT_COMPACTION.map((definition: any) => {
		const entry = Array.isArray(policy?.agentProviderOverrides)
			? policy.agentProviderOverrides.find((item: any) => item.provider === definition.id)
			: undefined
		return {
			provider: definition.id,
			override: active.includes(definition.id),
			enabled: entry !== undefined,
			percentText: String(entry?.thresholdPercent ?? policy?.thresholdPercent ?? COMPACTION_DEFAULTS.thresholdPercent),
		}
	})
}
/** External ACP Agent routes are configured in their own Agent Provider section. */
export function isAgentRouteProvider(id: any) {
	return typeof id === 'string' && (id.startsWith('acp-') || id === 'google-ai-plan' || id === 'grok-build')
}
export function validateCompactionDraft(t: any, percent: any, providerRows: any, agentRows: any) {
	const errors = []
	const globalPercent = positiveCompactionPercent(percent)
	if (globalPercent === undefined) errors.push(t('compactionErrorPercent'))
	if (providerRows.length > MAX_PROVIDER_OVERRIDES) errors.push(t('compactionErrorMaxProviders'))
	const providerCounts = new Map()
	const checkedProviders = providerRows.map((row: any) => {
		const provider = String(row.provider ?? '').trim()
		const thresholdPercent = positiveCompactionPercent(row.percentText)
		const rowErrors = []
		if (thresholdPercent === undefined) rowErrors.push(t('compactionProviderErrorPercent'))
		if (provider.length > 0) providerCounts.set(provider, (providerCounts.get(provider) ?? 0) + 1)
		return { row, provider, thresholdPercent, rowErrors }
	})
	for (const item of checkedProviders) {
		if (item.provider.length > 0 && providerCounts.get(item.provider) > 1) item.rowErrors.push(t('compactionErrorDuplicateProvider'))
	}
	const checkedAgents = (agentRows ?? []).map((row: any) => {
		const definition = EXTERNAL_AGENT_COMPACTION.find((item: any) => item.id === row.provider)
		const override = row.override === true && definition !== undefined
		const enabled = row.enabled === true && definition !== undefined
		const thresholdPercent = positiveCompactionPercent(row.percentText)
		const rowErrors = enabled && thresholdPercent === undefined ? [t('compactionProviderErrorPercent')] : []
		return { row, provider: row.provider, override, enabled, thresholdPercent, rowErrors }
	})
	const valid = errors.length === 0 && checkedProviders.every((item: any) => item.rowErrors.length === 0)
		&& checkedAgents.every((item: any) => item.rowErrors.length === 0)
	return {
		valid,
		errors,
		checkedProviders,
		checkedAgents,
		draft: valid ? {
			thresholdPercent: globalPercent,
			providerOverrides: checkedProviders.map((item: any) => ({ provider: item.provider, thresholdPercent: item.thresholdPercent })),
			agentProviderOverrideEnabled: checkedAgents.filter((item: any) => item.override).map((item: any) => item.provider),
			agentProviderOverrides: checkedAgents.filter((item: any) => item.enabled).map((item: any) => ({ provider: item.provider, thresholdPercent: item.thresholdPercent })),
		} : undefined,
	}
}
