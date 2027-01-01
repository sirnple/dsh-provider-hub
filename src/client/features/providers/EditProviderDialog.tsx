/**
 * Edit a model provider's display name, endpoint, protocol and models.
 * Handles both the new `provider-edit` request and the legacy
 * `provider-models` request.
 */
import { DialogActions, Field, Modal, ModelListEditor } from '../../components/shared.tsx'
import { PROTOCOLS, THINKING_LEVELS, THINKING_LEVEL_LABEL_KEYS } from '../../constants.ts'
import { asString, copy, messageOf } from '../../lib/format.ts'
import { discoveredModel, mergeModelItems, normalizeModels, normalizeReasoningLevel, selectedModelsOf } from '../../lib/models.ts'
import { isNativeProvider } from '../../lib/providers.ts'
import { React, h } from '../../lib/react-env.ts'
export function EditProviderDialog({ t, state, operations, controller, request, onClose, onNext, onSaved }: any) {
	const provider = request?.provider
	const route = state?.routes?.[provider?.id]
	const native = isNativeProvider(provider?.id)
	const isCatalog = !native && provider?.catalog === true
	const isCustom = !native && !isCatalog
	const initialModels = normalizeModels(provider?.models) ?? normalizeModels(route?.models) ?? []
	const fieldId = React.useId()
	const [name, setName] = React.useState(() => provider?.name ?? '')
	const [baseURL, setBaseURL] = React.useState(() => asString(provider?.baseURL) ?? asString(route?.baseURL) ?? '')
	const [api, setApi] = React.useState(() => asString(provider?.api) ?? asString(route?.api) ?? PROTOCOLS[0].value)
	const [reasoning, setReasoning] = React.useState(() => normalizeReasoningLevel(provider?.reasoning) ?? normalizeReasoningLevel(route?.reasoning) ?? '')
	const [items, setItems] = React.useState(() => mergeModelItems([], initialModels, true))
	const [draft, setDraft] = React.useState('')
	const [modelsOverridden, setModelsOverridden] = React.useState(() => Array.isArray(initialModels) && initialModels.length > 0)
	const [busy, setBusy] = React.useState(false)
	const [discovering, setDiscovering] = React.useState(false)
	const [error, setError] = React.useState(null)
	const [probeError, setProbeError] = React.useState(null)
	if (provider === undefined) return null
	const effectiveModels = selectedModelsOf(items, draft)
	const willOverride = isCatalog ? modelsOverridden || effectiveModels.length > 0 : true
	const catalogInUse = isCatalog && !willOverride
	const handleItemsChange = (next: any) => {
		setItems(next)
		if (isCatalog && next.length > 0 && !modelsOverridden) setModelsOverridden(true)
	}
	const resetCatalog = () => {
		if (busy) return
		setItems([])
		setDraft('')
		setModelsOverridden(false)
		setProbeError(null)
	}
	const probe = async () => {
		if (busy || discovering) return
		setDiscovering(true)
		setProbeError(null)
		const trimmed = baseURL.trim()
		const target = {
			provider: provider.id,
			...(trimmed.length > 0 ? { baseURL: trimmed } : {}),
			...(isCustom ? { api } : {}),
		}
		let result
		try {
			result = await operations.discover(target)
		} catch (failure) {
			setDiscovering(false)
			setProbeError(messageOf(failure))
			return
		}
		setDiscovering(false)
		if (result.kind !== 'found') {
			setProbeError(copy(t('probeFailedOptional'), { error: result.message ?? t('testFailedLoad') }))
			return
		}
		const found = result.models.map(discoveredModel).filter((model: any) => model !== undefined)
		if (found.length === 0) {
			setProbeError(t('discoverEmptyOptional'))
			return
		}
		setItems((previous: any) => mergeModelItems(previous, found, true))
		setModelsOverridden(true)
	}
	const submit = async () => {
		if (busy) return
		setBusy(true)
		setError(null)
		const trimmedName = name.trim()
		const result = await operations.updateProvider({
			providerIndex: request.providerIndex,
			provider,
			name: trimmedName,
			baseURL: native ? undefined : baseURL,
			api: isCustom ? api : undefined,
			models: native ? [] : effectiveModels,
			modelsOverridden: native ? false : (isCatalog ? willOverride : true),
			reasoning: native ? undefined : reasoning,
		})
		setBusy(false)
		if (result.kind === 'ok') {
			onSaved(copy(t(result.routeActive === true ? 'modelsSaved' : 'modelsSavedInactive'), { provider: trimmedName }))
			return
		}
		if (result.kind === 'conflict') {
			setError(t('conflict'))
			await controller.load()
			return
		}
		setError(result.key === undefined ? result.message ?? '' : t(result.key))
	}
	const remove = () => {
		if (busy) return
		onClose()
		onNext({ kind: 'provider-delete', providerIndex: request.providerIndex, provider })
	}
	const nameField = h(Field, { key: 'name', id: `${fieldId}-name`, label: t('providerName') },
		h('input', {
			id: `${fieldId}-name`,
			className: 'pa-input',
			type: 'text',
			value: name,
			disabled: busy,
			spellCheck: false,
			'data-edit-provider-name': 'true',
			onChange: (event: any) => setName(event.target.value),
		}))
	const baseUrlField = native ? null : h(Field, { key: 'baseurl', id: `${fieldId}-baseurl`, label: t('baseUrl') },
		h('input', {
			id: `${fieldId}-baseurl`,
			className: 'pa-input',
			type: 'url',
			value: baseURL,
			disabled: busy,
			spellCheck: false,
			placeholder: isCatalog ? t('editProviderDefaultBaseUrl') : t('baseUrlPlaceholder'),
			'data-edit-provider-baseurl': 'true',
			onChange: (event: any) => setBaseURL(event.target.value),
		}))
	const apiField = isCustom ? h(Field, { key: 'api', id: `${fieldId}-api`, label: t('customApi') },
		h('select', {
			id: `${fieldId}-api`,
			className: 'pa-input',
			value: api,
			disabled: busy,
			'data-edit-provider-api': 'true',
			onChange: (event: any) => setApi(event.target.value),
		}, PROTOCOLS.map((option: any) => h('option', { key: option.value, value: option.value }, t(option.key))))) : null
	const reasoningField = native ? null : h(Field, { key: 'reasoning', id: `${fieldId}-reasoning`, label: t('providerReasoning'), hint: t('providerReasoningHint') },
		h('select', {
			id: `${fieldId}-reasoning`,
			className: 'pa-input',
			value: reasoning,
			disabled: busy,
			'data-edit-provider-reasoning': 'true',
			onChange: (event: any) => setReasoning(event.target.value),
		},
			h('option', { key: 'default', value: '' }, t('reasoningFollowModel')),
			THINKING_LEVELS.map((level: any) => h('option', { key: level, value: level }, t(THINKING_LEVEL_LABEL_KEYS[level])))))
	const description = native ? t('editProviderOauthDescription') : isCatalog ? t('editProviderCatalogDescription') : t('editModelsDescription')
	const countBadge = willOverride && effectiveModels.length > 0
		? h('span', { key: 'count', className: 'pa-chip', 'data-edit-provider-model-count': 'true' }, copy(t('modelsReady'), { count: effectiveModels.length }))
		: isCatalog && !willOverride
			? h('span', { key: 'catalog', className: 'pa-chip', 'data-model-catalog-badge': 'true' }, t('modelCatalogInUse'))
			: null
	const modelsSection = native ? null : h('div', { key: 'models', className: 'pah-modelsBlock' },
		h('div', { className: 'pah-sectionHead' },
			h('div', { className: 'pah-modelsHeading' },
				h('h3', { className: 'pah-sectionTitle' }, t('modelsSectionTitle')),
				countBadge),
			h('div', { className: 'pah-inlineActions' },
				isCatalog && modelsOverridden ? h('button', {
					type: 'button',
					className: 'pah-outlineButton',
					'data-model-reset-catalog': 'true',
					disabled: busy || discovering,
					onClick: resetCatalog,
				}, t('restoreBuiltinCatalog')) : null,
				h('button', {
					type: 'button',
					className: 'pah-outlineButton',
					'data-edit-provider-discover': 'true',
					disabled: busy || discovering,
					onClick: () => { void probe() },
				}, t(discovering ? 'discovering' : 'discover')))),
		probeError === null ? null : h('p', { className: 'pa-error', role: 'alert', 'data-edit-provider-probe-error': 'true' }, probeError),
		h(ModelListEditor, {
			key: 'edit-models',
			t,
			scope: 'edit',
			items,
			onChange: handleItemsChange,
			draft,
			onDraftChange: setDraft,
			disabled: busy,
			inputId: `${fieldId}-models`,
			emptyHint: catalogInUse ? t('modelCatalogEmptyHint') : undefined,
		}))
	const footer = h('div', { className: 'pah-editFooter' },
		h('button', {
			type: 'button',
			className: 'pa-btnDanger',
			'data-edit-provider-remove': 'true',
			disabled: busy,
			onClick: remove,
		}, t('removeProviderAction')),
		h('div', { className: 'pah-editFooterActions' },
			h(DialogActions, {
				t,
				busy,
				confirmLabel: 'saveModels',
				onCancel: onClose,
				onConfirm: () => { void submit() },
			})))
	return h(Modal, {
		t,
		title: copy(t('editProviderTitle'), { provider: provider.name }),
		description,
		onClose,
		busy,
		footer,
	},
		h('div', { className: 'pah-fieldsStack' },
			nameField,
			baseUrlField,
			apiField,
			reasoningField),
		modelsSection,
		error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error))
}
