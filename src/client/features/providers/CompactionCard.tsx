/** Percentage-only compaction editor; dirty drafts stay local until Save. */
import { Switch } from '../../components/shared.tsx'
import { COMPACTION_DEFAULTS, EXTERNAL_AGENT_COMPACTION } from '../../constants.ts'
import { compactionAgentUiRows, compactionProviderUiRows, isAgentRouteProvider, positiveCompactionPercent, validateCompactionDraft } from '../../lib/compaction.ts'
import { copy } from '../../lib/format.ts'
import { DshButton, DshInput, React, h } from '../../lib/react-env.ts'
import { normalizeCompaction } from '../../lib/schema.ts'
export function CompactionCard({ t, state, controller, operations, disabled, onSaved }: any) {
	const accepted = normalizeCompaction(state.compaction)
	const acceptedKey = JSON.stringify({ thresholdPercent: accepted.thresholdPercent, providerOverrides: accepted.providerOverrides, agentProviderOverrideEnabled: accepted.agentProviderOverrideEnabled, agentProviderOverrides: accepted.agentProviderOverrides })
	const [percent, setPercent] = React.useState(accepted.thresholdPercent)
	const [providerRows, setProviderRows] = React.useState(() => compactionProviderUiRows(accepted))
	const [agentRows, setAgentRows] = React.useState(() => compactionAgentUiRows(accepted))
	const [saving, setSaving] = React.useState(false)
	const [error, setError] = React.useState(null)
	React.useEffect(() => {
		setPercent(accepted.thresholdPercent)
		setProviderRows(compactionProviderUiRows(accepted))
		setAgentRows(compactionAgentUiRows(accepted))
		setError(null)
	}, [acceptedKey])
	const validation = validateCompactionDraft(t, percent, providerRows, agentRows)
	const draft = validation.draft === undefined ? undefined : { ...validation.draft }
	const dirty = draft === undefined || JSON.stringify(draft) !== acceptedKey
	const isDefault = accepted.thresholdPercent === COMPACTION_DEFAULTS.thresholdPercent
		&& accepted.providerOverrides.length === 0 && accepted.agentProviderOverrideEnabled.length === 0 && accepted.agentProviderOverrides.length === 0
	const unavailable = disabled || saving
	const canSave = !unavailable && draft !== undefined && dirty
	const percentValue = (value: any) => copy(t('compactionPercentValue'), { n: value })
	const save = async (target: any) => {
		if (saving) return
		setSaving(true)
		setError(null)
		const result = await operations.setCompaction(target)
		setSaving(false)
		if (result.kind === 'ok') {
			setPercent(target.thresholdPercent)
			setProviderRows(compactionProviderUiRows(target))
			setAgentRows(compactionAgentUiRows(target))
			onSaved()
			return
		}
		if (result.kind === 'conflict') {
			setError(t('conflict'))
			void controller.load()
			return
		}
		setError(result.kind === 'invalid' ? t(result.key ?? 'compactionInvalid') : result.message ?? '')
	}
	const reset = () => {
		if (!isDefault) {
			void save({ thresholdPercent: COMPACTION_DEFAULTS.thresholdPercent, providerOverrides: [], agentProviderOverrideEnabled: [], agentProviderOverrides: [] })
			return
		}
		setPercent(COMPACTION_DEFAULTS.thresholdPercent)
		setProviderRows([])
		setAgentRows(compactionAgentUiRows(COMPACTION_DEFAULTS))
		setError(null)
	}
	const updateProvider = (provider: any, value: any) => {
		setProviderRows((current: any) => current.map((row: any) => row.provider === provider ? { ...row, percentText: value } : row))
		setError(null)
	}
	const toggleProvider = (provider: any, enabled: any) => {
		setProviderRows((current: any) => {
			if (!enabled) return current.filter((row: any) => row.provider !== provider)
			if (current.some((row: any) => row.provider === provider)) return current
			return [...current, { provider, percentText: String(positiveCompactionPercent(percent) ?? accepted.thresholdPercent) }]
		})
		setError(null)
	}
	const updateAgent = (provider: any, value: any) => {
		setAgentRows((current: any) => current.map((row: any) => row.provider === provider ? { ...row, percentText: value } : row))
		setError(null)
	}
	const toggleAgent = (provider: any, enabled: any) => {
		setAgentRows((current: any) => current.map((row: any) => row.provider === provider
			? { ...row, enabled, percentText: String(positiveCompactionPercent(percent) ?? accepted.thresholdPercent) }
			: row))
		setError(null)
	}
	const toggleAgentOverride = (provider: any, override: any) => {
		setAgentRows((current: any) => current.map((row: any) => row.provider === provider ? { ...row, override } : row))
		setError(null)
	}
	const catalog = Array.isArray(state.modelCatalog) ? state.modelCatalog : []
	const availableProviders = []
	const seenProviders = new Set()
	for (const group of catalog) {
		const id = typeof group?.id === 'string' ? group.id.trim() : ''
		if (!id || isAgentRouteProvider(id) || seenProviders.has(id)) continue
		seenProviders.add(id)
		availableProviders.push({ id, name: typeof group.name === 'string' && group.name.length > 0 ? group.name : id })
	}
	for (const row of providerRows) {
		if (!row.provider || seenProviders.has(row.provider)) continue
		seenProviders.add(row.provider)
		availableProviders.push({ id: row.provider, name: row.provider })
	}
	const titleId = 'pa-compaction-title'
	return h('section', { className: 'pa-compactionCard', 'aria-labelledby': titleId },
		h('p', { className: 'pa-cardTitle', id: titleId }, t('compactionTitle')),
		h('p', { className: 'pa-hint' }, t('compactionHint')),
		h('div', { className: 'pa-field' },
			h('label', { htmlFor: 'pa-compaction-percent', className: 'pa-hint' }, t('compactionPercent')),
			h('div', { className: 'pa-compactionPercent' },
				h('input', { id: 'pa-compaction-percent', type: 'range', min: 1, max: 100, step: 1, value: percent, disabled: unavailable, 'aria-label': t('compactionPercent'), 'aria-valuetext': percentValue(percent), onChange: (event: any) => { setPercent(Number(event.target.value)); setError(null) } }),
				h('output', { htmlFor: 'pa-compaction-percent' }, percentValue(percent))),
			h('p', { className: 'pa-hint' }, t('compactionPercentHint'))),
		h('div', { className: 'pa-compactionOverrides pa-providerCompaction' },
			h('p', { className: 'pa-cardTitle' }, t('compactionProviderOverrides')),
			h('p', { className: 'pa-hint' }, t('compactionProviderOverridesHint')),
			state.modelCatalogError === null || state.modelCatalogError === undefined
				? null
				: h('p', { className: 'pa-error', role: 'alert' }, copy(t('compactionCatalogFailed'), { message: state.modelCatalogError })),
			h('div', { className: 'pa-compactionRows' },
				availableProviders.length === 0 ? h('p', { className: 'pa-hint' }, t('compactionCatalogEmpty')) : null,
				availableProviders.map((provider: any) => {
					const draftRow = providerRows.find((row: any) => row.provider === provider.id)
					const enabled = draftRow !== undefined
					const checked = enabled ? validation.checkedProviders[providerRows.findIndex((row: any) => row.provider === provider.id)] : undefined
					const invalid = enabled && checked?.thresholdPercent === undefined
					const label = copy(t('compactionProviderPercentLabel'), { provider: provider.name })
					return h('div', { className: 'pa-compactionRow pa-agentCompactionRow', role: 'group', 'aria-label': provider.name, 'data-model-provider-id': provider.id, key: provider.id },
						h('div', { className: 'pa-agentCompactionHead' },
							h('span', { className: 'pa-cardTitle' }, provider.name),
							h(Switch, { checked: enabled, disabled: unavailable, label: copy(t('compactionProviderUse'), { provider: provider.name }), onChange: (next: any) => toggleProvider(provider.id, next) })),
						enabled
							? h('label', { className: 'pa-field' },
								h('span', { className: 'pa-hint' }, label),
								h(DshInput, {
									id: `pa-provider-percent-${provider.id}`, className: 'pa-compactionNumberInput',
									type: 'text', inputMode: 'numeric', pattern: '[0-9]*', value: draftRow.percentText, disabled: unavailable,
									'aria-label': label, 'aria-invalid': invalid ? 'true' : 'false',
									onChange: (event: any) => updateProvider(provider.id, event.target.value),
								}),
								h('p', { className: 'pa-hint' }, t('compactionProviderPercentHint')))
							: h('p', { className: 'pa-hint' }, copy(t('compactionProviderInherit'), { value: `${accepted.thresholdPercent}%` })),
						invalid ? h('p', { className: 'pa-error pa-compactionRowError', role: 'alert' }, checked.rowErrors.join(' ')) : null)
				}),
				agentRows.map((row: any, index: any) => {
					const definition = EXTERNAL_AGENT_COMPACTION.find((item: any) => item.id === row.provider) ?? EXTERNAL_AGENT_COMPACTION[0]
					const checked = validation.checkedAgents[index]
					const label = t(definition.labelKey)
					const invalid = row.enabled && checked.thresholdPercent === undefined
					const inputLabel = copy(t('compactionProviderPercentLabel'), { provider: label })
					return h('div', { className: 'pa-compactionRow pa-agentCompactionRow', role: 'group', 'aria-label': label, 'data-provider-id': row.provider, 'data-override-mode': row.override ? 'dsh-threshold' : 'vendor-default', key: row.provider },
						h('div', { className: 'pa-agentCompactionHead' },
							h('span', { className: 'pa-cardTitle' }, label),
							h(Switch, { checked: row.override, disabled: unavailable, label: copy(t('compactionAgentOverrideUse'), { provider: label }), onChange: (next: any) => toggleAgentOverride(row.provider, next) })),
						row.override
							? h('div', { className: 'pa-agentCompactionDetail' },
								h('div', { className: 'pa-agentCompactionHead' },
									h('span', { className: 'pa-hint' }, copy(t('compactionAgentProviderUse'), { provider: label })),
									h(Switch, { checked: row.enabled, disabled: unavailable, label: copy(t('compactionProviderUse'), { provider: label }), onChange: (next: any) => toggleAgent(row.provider, next) })),
								row.enabled
									? h('label', { className: 'pa-field' },
										h('span', { className: 'pa-hint' }, inputLabel),
										h(DshInput, {
											id: `pa-agent-percent-${row.provider}`, className: 'pa-compactionNumberInput',
											type: 'text', inputMode: 'numeric', pattern: '[0-9]*', value: row.percentText, disabled: unavailable,
											'aria-label': inputLabel, 'aria-invalid': invalid ? 'true' : 'false',
											onChange: (event: any) => updateAgent(row.provider, event.target.value),
										}),
										h('p', { className: 'pa-hint' }, t('compactionProviderPercentHint')))
									: h('p', { className: 'pa-hint' }, copy(t('compactionProviderInherit'), { value: `${accepted.thresholdPercent}%` })),
								h('p', { className: 'pa-hint' }, t('compactionAgentOverrideTiming')))
							: h('p', { className: 'pa-hint' }, copy(t('compactionAgentVendorDefault'), { provider: label })),
						invalid ? h('p', { className: 'pa-error pa-compactionRowError', role: 'alert' }, checked.rowErrors.join(' ')) : null)
				}))),
		validation.errors.length === 0 ? null : h('div', { className: 'pa-compactionErrors' }, validation.errors.map((message: any) => h('p', { className: 'pa-error', role: 'alert', key: message }, message))),
		error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error),
		h('div', { className: 'pa-compactionFooter' },
			h(DshButton, { type: 'button', variant: 'primary', disabled: !canSave, onClick: () => { if (draft !== undefined) void save(draft) } }, t(saving ? 'compactionSaving' : 'compactionSave')),
			h(DshButton, { type: 'button', variant: 'outline', disabled: unavailable || (isDefault && !dirty), onClick: reset }, t('compactionReset')),
			!unavailable && dirty && validation.valid ? h('span', { className: 'pa-compactionMuted', role: 'status' }, t('compactionUnsaved')) : null))
}
