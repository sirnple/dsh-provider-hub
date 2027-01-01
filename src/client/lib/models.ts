/** Whether a typed API key is acceptable; `undefined` means allow. */
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, ENV_LINE, LEGAL_API_KEY, REASONING_EFFORT_PRESETS, THINKING_LEVELS } from '../constants.ts'
import { asString, copy, positiveInteger } from './format.ts'
export function apiKeyFailure(draft: any) {
	if (draft.length === 0) return undefined
	const value = draft.trim()
	if (value.length === 0) return 'keyBlank'
	if (ENV_LINE.test(value)) return 'keyIllegalCharacters'
	const first = value[0]
	if ((first === '"' || first === "'" || first === '`') && value.length > 1 && value.endsWith(first)) return 'keyIllegalCharacters'
	if (!LEGAL_API_KEY.test(value)) return 'keyIllegalCharacters'
	return undefined
}
/** The default credential reference name for a route id: `<ROUTE>_API_KEY`. */
export function refFromRoute(routeId: any) {
	return `${String(routeId).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}
/**
 * A credential reference for one more account of a provider. Accounts of the
 * same provider must not share a reference — that would silently make two
 * "accounts" read the same stored key — so a taken name takes the next free
 * numeric suffix: `OPENCODE_GO_API_KEY`, `OPENCODE_GO_2_API_KEY`, …
 * @param provider - the provider gaining an account.
 * @param route - the provider's current `llm-pi-ai` route profile, if any.
 * @returns {string} an unused reference name.
 */
export function nextAccountRef(provider: any, route: any) {
	const base = refFromRoute(provider?.id ?? '')
	const taken = new Set((provider?.accounts ?? []).map((account: any) => account.ref))
	const liveRef = asString(route?.apiKeyEnv)
	if (liveRef !== undefined) taken.add(liveRef)
	if (!taken.has(base)) return base
	const stem = base.replace(/_API_KEY$/, '')
	for (let index = 2; index < 1000; index += 1) {
		const candidate = `${stem}_${index}_API_KEY`
		if (!taken.has(candidate)) return candidate
	}
	return `${stem}_${Date.now()}_API_KEY`
}
/** Next unused OAuth credential reference for a native provider (base, base_2, …). */
export function nextOAuthRef(provider: any, base: any) {
	const taken = new Set((provider?.accounts ?? []).map((account: any) => account.ref))
	if (!taken.has(base)) return base
	for (let index = 2; index < 1000; index += 1) {
		const candidate = `${base}_${index}`
		if (!taken.has(candidate)) return candidate
	}
	return `${base}_${Date.now()}`
}
/** The suggested account label: the first account is primary, later ones are numbered. */
export function defaultAccountLabel(t: any, provider: any) {
	const count = provider?.accounts?.length ?? 0
	// `t()` returns the raw dictionary string; `copy` is what fills `{n}`.
	return count === 0 ? t('primaryAccountLabel') : copy(t('accountLabelN'), { n: count + 1 })
}
/** Whether an endpoint is an absolute http(s) URL. */
export function isHttpUrl(value: any) {
	if (!/^https?:\/\//i.test(value)) return false
	try {
		const url = new URL(value)
		return url.protocol === 'http:' || url.protocol === 'https:'
	} catch {
		return false
	}
}
/** A fresh account id that is unique inside its provider. */
export function makeAccountId(providerId: any, accounts: any) {
	const base = String(providerId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'account'
	const used = new Set(accounts.map((account: any) => account.id))
	let index = accounts.length + 1
	let candidate = `${base}-a${index}`
	while (used.has(candidate)) {
		index += 1
		candidate = `${base}-a${index}`
	}
	return candidate
}
/** One account row, keeping every field the config schema declares. */
export function plainAccount(account: any) {
	return { id: account.id, label: account.label, ref: account.ref }
}
/** A valid provider-level thinking level, or `undefined` for default/invalid. */
export function normalizeReasoningLevel(raw: any) {
	return typeof raw === 'string' && (THINKING_LEVELS as readonly string[]).includes(raw) ? raw : undefined
}
/**
 * Validate one model's `reasoningEfforts` against the llm-pi-ai contract:
 * `false` disables reasoning; an object maps a subset of thinking levels to
 * upstream wire values, only `off` may be `null`, and at least one level above
 * `off` is required. Invalid values become `undefined` (field omitted).
 */
export function normalizeReasoningEfforts(raw: any) {
	if (raw === undefined || raw === null) return undefined
	if (raw === false) return false
	if (typeof raw !== 'object' || Array.isArray(raw)) return undefined
	const keys = Object.keys(raw)
	if (keys.some((key: any) => !(THINKING_LEVELS as readonly string[]).includes(key))) return undefined
	const next: Record<string, string | null> = {}
	let hasThinkingLevel = false
	for (const level of THINKING_LEVELS as readonly string[]) {
		if (!Object.prototype.hasOwnProperty.call(raw, level)) continue
		const wire = raw[level]
		if (wire === null) {
			if (level !== 'off') return undefined
			next[level] = null
			continue
		}
		if (typeof wire !== 'string' || wire.length === 0) return undefined
		next[level] = wire
		if (level !== 'off') hasThinkingLevel = true
	}
	return hasThinkingLevel ? next : undefined
}
/** A plain compat record, shallow-copied so edits never mutate stored settings. */
function plainCompat(raw: any) {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
	return { ...raw }
}
function sameEfforts(left: any, right: any) {
	const a = normalizeReasoningEfforts(left)
	const b = normalizeReasoningEfforts(right)
	if (a === undefined || b === undefined) return false
	if (a === false || b === false) return a === b
	const aKeys = Object.keys(a)
	const bKeys = Object.keys(b)
	return aKeys.length === bKeys.length && aKeys.every((key: any) => b[key] === a[key])
}
/** Match a stored `reasoningEfforts` back to its preset key, or `'custom'`. */
export function reasoningPresetOf(efforts: any) {
	if (efforts === undefined || efforts === null) return ''
	const normalized = normalizeReasoningEfforts(efforts)
	if (normalized === undefined) return ''
	if (normalized === false) return 'off'
	for (const preset of REASONING_EFFORT_PRESETS) {
		if (typeof preset.efforts === 'object' && preset.efforts !== null && sameEfforts(normalized, preset.efforts)) return preset.value
	}
	return 'custom'
}
/**
 * Resolve a preset key to the exact value stored on a model. `''` omits the
 * field, `'off'` stores `false`, and `'custom'` keeps a valid pre-existing map
 * untouched (returned as a fresh copy).
 */
export function reasoningEffortsForPreset(preset: any, fallbackCustom?: any) {
	if (preset === '' || preset === undefined || preset === null) return undefined
	if (preset === 'off') return false
	const match = REASONING_EFFORT_PRESETS.find((entry: any) => entry.value === preset)
	if (match !== undefined && match.efforts !== undefined) {
		if (match.efforts === false) return false
		return { ...match.efforts }
	}
	if (preset === 'custom') {
		const custom = normalizeReasoningEfforts(fallbackCustom)
		return typeof custom === 'object' && custom !== null ? { ...custom } : custom
	}
	return undefined
}
/** One model row as pi-ai and this bundle's Host Config both declare it. */
export function plainModel(model: any) {
	const next: any = { id: model.id, name: model.name }
	if (model.contextWindow !== undefined) next.contextWindow = model.contextWindow
	if (model.maxTokens !== undefined) next.maxTokens = model.maxTokens
	if (model.input !== undefined) next.input = [...model.input]
	const efforts = normalizeReasoningEfforts(model.reasoningEfforts)
	if (efforts !== undefined) next.reasoningEfforts = typeof efforts === 'object' ? { ...efforts } : efforts
	const compat = plainCompat(model.compat)
	if (compat !== undefined) next.compat = compat
	return next
}
/** Read a stored model row back into the normalized shape the page edits. */
export function normalizeModel(raw: any) {
	if (raw === null || typeof raw !== 'object') return undefined
	const id = asString(raw.id)
	if (id === undefined) return undefined
	const model: any = { id, name: asString(raw.name) ?? id }
	const contextWindow = positiveInteger(raw.contextWindow)
	if (contextWindow !== undefined) model.contextWindow = contextWindow
	const maxTokens = positiveInteger(raw.maxTokens)
	if (maxTokens !== undefined) model.maxTokens = maxTokens
	const input = Array.isArray(raw.input) ? raw.input.filter((entry: any) => entry === 'text' || entry === 'image') : undefined
	if (input !== undefined && input.length > 0) model.input = input
	const efforts = normalizeReasoningEfforts(raw.reasoningEfforts)
	if (efforts !== undefined) model.reasoningEfforts = typeof efforts === 'object' ? { ...efforts } : efforts
	const compat = plainCompat(raw.compat)
	if (compat !== undefined) model.compat = compat
	return model
}
/** Read a stored model list; `undefined` when it holds nothing usable. */
export function normalizeModels(list: any) {
	if (!Array.isArray(list)) return undefined
	const models = list.map(normalizeModel).filter((model: any) => model !== undefined)
	return models.length > 0 ? models : undefined
}
/** Turn a discovery result into the stored model shape, defaulting capacities pi-ai would default too. */
export function discoveredModel(raw: any) {
	if (raw === null || typeof raw !== 'object') return undefined
	const id = asString(raw.id)
	if (id === undefined) return undefined
	const input = Array.isArray(raw.inputModalities) ? raw.inputModalities.filter((entry: any) => entry === 'text' || entry === 'image') : []
	const model: any = {
		id,
		name: asString(raw.name) ?? id,
		contextWindow: positiveInteger(raw.contextWindow) ?? DEFAULT_CONTEXT_WINDOW,
		maxTokens: positiveInteger(raw.maxTokens) ?? DEFAULT_MAX_TOKENS,
		input: input.length > 0 ? input : ['text'],
	}
	const efforts = normalizeReasoningEfforts(raw.reasoningEfforts)
	if (efforts !== undefined) model.reasoningEfforts = typeof efforts === 'object' ? { ...efforts } : efforts
	const compat = plainCompat(raw.compat)
	if (compat !== undefined) model.compat = compat
	return model
}
export function manualModelsFromText(text: any) {
	const ids = String(text ?? '').split(/[\s,，;；]+/u).map((id: any) => id.trim()).filter((id: any) => id.length > 0)
	const seen = new Set()
	const models = []
	for (const id of ids) {
		if (seen.has(id)) continue
		seen.add(id)
		const model = discoveredModel({ id })
		if (model !== undefined) models.push(model)
	}
	return models
}
export function modelIdsToText(models: any) {
	const seen = new Set()
	const ids = []
	for (const model of Array.isArray(models) ? models : []) {
		const id = typeof model === 'string' ? model : asString(model?.id)
		if (id === undefined || id.length === 0 || seen.has(id)) continue
		seen.add(id)
		ids.push(id)
	}
	return ids.join('\n')
}
export function mergeModelLists(...lists: any) {
	const seen = new Set()
	const models = []
	for (const list of lists) {
		for (const model of Array.isArray(list) ? list : []) {
			const id = asString(model?.id)
			if (id === undefined || id.length === 0 || seen.has(id)) continue
			seen.add(id)
			models.push(model)
		}
	}
	return models
}
/**
 * Merge discovered or manually supplied model metadata into checklist items
 * (`{ model, selected }`), de-duplicating by `model.id`. A model already in
 * the list receives the incoming metadata (richer fields win, missing ones
 * stay) and becomes selected; a new model takes `defaultSelected`.
 */
export function mergeModelItems(currentItems: any, incomingModels: any, defaultSelected: any = true) {
	const items: any[] = []
	const indexById = new Map<string, number>()
	const mergeModel = (existing: any, incoming: any): any => {
		const next = { ...existing }
		if (typeof incoming.name === 'string' && incoming.name.length > 0 && (incoming.name !== incoming.id || next.name === undefined || next.name === next.id)) next.name = incoming.name
		if (incoming.contextWindow !== undefined) next.contextWindow = incoming.contextWindow
		if (incoming.maxTokens !== undefined) next.maxTokens = incoming.maxTokens
		if (Array.isArray(incoming.input) && incoming.input.length > 0) next.input = [...incoming.input]
		// A thinking-level choice is user configuration: discovery or preset
		// metadata never overrides one already present on the item.
		if (incoming.reasoningEfforts !== undefined && next.reasoningEfforts === undefined) next.reasoningEfforts = incoming.reasoningEfforts
		if (incoming.compat !== undefined && next.compat === undefined) next.compat = incoming.compat
		if (next.name === undefined) next.name = next.id
		return next
	}
	for (const entry of Array.isArray(currentItems) ? currentItems : []) {
		if (entry === null || typeof entry !== 'object') continue
		const raw = entry.model !== undefined && entry.model !== null && typeof entry.model === 'object' ? entry.model : entry
		const model = normalizeModel(raw)
		if (model === undefined) continue
		const existingIndex = indexById.get(model.id)
		if (existingIndex === undefined) {
			indexById.set(model.id, items.length)
			items.push({ model, selected: entry.selected !== false })
			continue
		}
		const previous = items[existingIndex]
		items[existingIndex] = { model: mergeModel(previous.model, model), selected: previous.selected }
	}
	const incomingById = new Map<string, any>()
	const incomingOrder: any[] = []
	for (const raw of Array.isArray(incomingModels) ? incomingModels : []) {
		if (raw === null || typeof raw !== 'object') continue
		const model = normalizeModel(raw)
		if (model === undefined) continue
		if (incomingById.has(model.id)) incomingById.set(model.id, mergeModel(incomingById.get(model.id), model))
		else { incomingById.set(model.id, model); incomingOrder.push(model.id) }
	}
	for (const id of incomingOrder) {
		const incoming = incomingById.get(id)
		const existingIndex = indexById.get(id)
		if (existingIndex === undefined) {
			indexById.set(id, items.length)
			items.push({ model: incoming, selected: defaultSelected !== false })
			continue
		}
		const previous = items[existingIndex]
		items[existingIndex] = { model: mergeModel(previous.model, incoming), selected: true }
	}
	return items
}
/** Checked models plus any IDs still waiting in the add draft, de-duplicated by id. */
export function selectedModelsOf(items: any, pendingDraft: any = '') {
	const selected = (Array.isArray(items) ? items : [])
		.filter((entry: any) => entry !== null && typeof entry === 'object' && entry.selected === true)
		.map((entry: any) => entry.model)
	return mergeModelLists(selected, manualModelsFromText(pendingDraft))
}

/** Normalize preset-supplied model IDs/objects so the checklist can preselect them. */
export function presetModelValues(values: any) {
	const models = []
	for (const value of Array.isArray(values) ? values : []) {
		if (typeof value === 'string') {
			const id = value.trim()
			if (id.length === 0) continue
			const model = discoveredModel({ id })
			if (model !== undefined) models.push(model)
		} else if (value !== null && typeof value === 'object') {
			const id = asString(value.id)
			if (id === undefined || id.trim().length === 0) continue
			const model = discoveredModel({ id: id.trim(), name: asString(value.name), contextWindow: value.contextWindow, maxTokens: value.maxTokens, inputModalities: value.input, reasoningEfforts: value.reasoningEfforts, compat: value.compat })
			if (model !== undefined) models.push(model)
		}
	}
	return models
}
