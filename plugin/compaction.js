/**
 * Automatic-compaction thresholds for the model provider hub.
 *
 * The native BasicCompactionEngine remains the owner of measurement, pruning,
 * summaries, locks, retries and manual compaction. This module only supplies a
 * read-only native-shaped policy for one pressure check. Configuration lives
 * in this plugin's own `provider-accounts` namespace and is read per call.
 */

export const COMPACTION_DEFAULTS = Object.freeze({
  mode: 'percent',
  thresholdPercent: 80,
  thresholdTokens: 200000,
  modelOverrides: Object.freeze([]),
})

export const MAX_MODEL_OVERRIDES = 64
const ENGINE_BASE = Symbol.for('dsh-provider-hub.compaction.base')
const ENGINE_NATIVE = Symbol.for('dsh-provider-hub.compaction.native')
const attachedEngines = new WeakSet()

function read(value) {
  let current = value
  if (typeof current === 'function') return current()
  if (current !== null && typeof current === 'object' && typeof current.get === 'function') current = current.get()
  return current
}

export function validateMode(mode) {
  if (mode !== 'percent' && mode !== 'tokens') throw new RangeError('compaction mode must be percent or tokens')
  return mode
}

export function validatePercent(percent) {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new RangeError('thresholdPercent must be an integer from 1 to 100')
  }
  return percent
}

export function validateThresholdTokens(tokens, label = 'thresholdTokens') {
  if (!Number.isSafeInteger(tokens) || tokens < 1) throw new RangeError(`${label} must be a positive safe integer`)
  return tokens
}

export function normalizeOverrides(raw) {
  const value = read(raw) ?? COMPACTION_DEFAULTS.modelOverrides
  if (!Array.isArray(value)) throw new TypeError('modelOverrides must be an array')
  if (value.length > MAX_MODEL_OVERRIDES) throw new RangeError(`modelOverrides allows at most ${MAX_MODEL_OVERRIDES} entries`)
  const seen = new Set()
  const rows = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') throw new TypeError('modelOverrides entries must be objects')
    const provider = typeof item.provider === 'string' ? item.provider.trim() : ''
    const model = typeof item.model === 'string' ? item.model.trim() : ''
    if (!provider || !model || provider.length > 256 || model.length > 256) {
      throw new RangeError('modelOverrides entries need non-empty provider and model (at most 256 characters)')
    }
    const thresholdTokens = validateThresholdTokens(read(item.thresholdTokens), 'modelOverrides[].thresholdTokens')
    const key = `${provider}\u0000${model}`
    if (seen.has(key)) throw new RangeError('modelOverrides cannot repeat the same provider and model')
    seen.add(key)
    rows.push(Object.freeze({ provider, model, thresholdTokens }))
  }
  return Object.freeze(rows)
}

/** Resolve volatile references into the complete, validated compaction policy. */
export function normalizeCompaction(raw) {
  const value = read(raw) ?? {}
  return Object.freeze({
    mode: validateMode(read(value.mode) ?? COMPACTION_DEFAULTS.mode),
    thresholdPercent: validatePercent(read(value.thresholdPercent) ?? COMPACTION_DEFAULTS.thresholdPercent),
    thresholdTokens: validateThresholdTokens(read(value.thresholdTokens) ?? COMPACTION_DEFAULTS.thresholdTokens),
    modelOverrides: normalizeOverrides(value.modelOverrides),
  })
}

function withRatio(policy, inherited, ratio) {
  const next = { ...policy, thresholdRatio: ratio }
  const tailRatio = Math.min(policy.retainRatio ?? inherited.retainRatio ?? 0.16, ratio / 5)
  delete next.retainTokens
  next.retainRatio = tailRatio
  return next
}

/** Percentage mode keeps the shipped compact-control behavior and retention rule. */
export function controlledConfig(base, percent) {
  const ratio = validatePercent(percent) / 100
  return Object.freeze({
    ...withRatio(base, base, ratio),
    modelPolicies: Object.freeze(base.modelPolicies.map(policy => Object.freeze(withRatio(policy, base, ratio)))),
  })
}

function withAbsoluteBudget(policy, threshold, capacity, inherited) {
  const next = { ...policy, thresholdRatio: 1, headroomTokens: Math.max(0, capacity - threshold) }
  const nativeTail = policy.retainTokens !== undefined
    ? policy.retainTokens
    : Math.floor(capacity * (policy.retainRatio ?? inherited.retainRatio ?? 0.16))
  if (nativeTail >= threshold) {
    delete next.retainRatio
    next.retainTokens = Math.floor(threshold / 5)
  }
  return Object.freeze(next)
}

/**
 * Convert an absolute input-token budget into the native ratio/headroom fields.
 * The result is clamped to the routed model's safe input capacity. A missing
 * context description returns undefined so the native capacity error remains.
 */
export function absoluteConfig(baseConfig, settings, target, header, info) {
  if (target === null || typeof target !== 'object' || !baseConfig || !Array.isArray(baseConfig.modelPolicies)) return undefined
  const provider = typeof target.provider === 'string' ? target.provider.trim() : ''
  const model = typeof target.model === 'string' ? target.model.trim() : ''
  const override = settings.modelOverrides.find(entry => entry.provider === provider && entry.model === model)
  const requested = override?.thresholdTokens ?? (settings.mode === 'tokens' ? settings.thresholdTokens : undefined)
  if (requested === undefined) return undefined
  const contextWindow = info?.context?.contextWindow
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) return undefined
  const reserved = header?.config?.maxTokens ?? info?.defaultMaxTokens ?? 0
  if (!Number.isSafeInteger(reserved) || reserved < 0) return undefined
  const capacity = contextWindow - reserved
  if (capacity <= 0) return undefined
  const threshold = Math.min(requested, capacity)
  const isAbsolute = entry => override !== undefined
    ? entry.provider === override.provider && entry.model === override.model
    : settings.mode === 'tokens'
  return Object.freeze({
    ...withAbsoluteBudget(baseConfig, threshold, capacity, baseConfig),
    modelPolicies: Object.freeze(baseConfig.modelPolicies.map(policy => isAbsolute(policy)
      ? withAbsoluteBudget(policy, threshold, capacity, baseConfig)
      : policy)),
  })
}

/**
 * Install a live, read-only policy view on one native engine instance. Existing
 * compact-control wrappers may already own `config`; their frozen policy is a
 * safe fallback base during a hot upgrade. Symbols preserve the true base and
 * native pressure function across reloads of this plugin module.
 */
export function attachCompaction(engine, getSettings) {
  if (engine === null || typeof engine !== 'object' || attachedEngines.has(engine)) return attachedEngines.has(engine)
  const descriptor = Object.getOwnPropertyDescriptor(engine, 'config')
  if (!descriptor?.configurable) return false
  let base = engine[ENGINE_BASE] ?? descriptor.value
  if (base === undefined && typeof descriptor.get === 'function') {
    try { base = descriptor.get.call(engine) } catch { return false }
  }
  const native = engine[ENGINE_NATIVE] ?? engine.compactPressure
  if (!base || !Object.isFrozen(base) || !Number.isFinite(base.thresholdRatio)
    || !Array.isArray(base.modelPolicies) || typeof native !== 'function') return false
  Object.defineProperty(engine, ENGINE_BASE, { value: base, configurable: false, enumerable: false, writable: false })
  Object.defineProperty(engine, ENGINE_NATIVE, { value: native, configurable: false, enumerable: false, writable: false })
  let lastPercent
  let resolvedPercent
  const settingsOf = () => {
    try {
      const ownRaw = read(getSettings?.())
      if (ownRaw !== undefined && ownRaw !== null && ownRaw.configured === true) return normalizeCompaction(ownRaw)
      // Until this hub's own policy is saved, keep an installed
      // dsh-compact-control setting in charge so upgrading does not silently
      // reset the user's current threshold. Saving the hub card overtakes it.
      const external = engine.ctx?.get?.('compactControl')
      const percent = typeof external?.percent === 'function' ? external.percent() : undefined
      if (percent !== undefined) return normalizeCompaction({ mode: 'percent', thresholdPercent: percent })
    } catch { /* malformed policy falls through to the native engine config */ }
    return undefined
  }
  Object.defineProperty(engine, 'config', {
    configurable: descriptor.configurable,
    enumerable: descriptor.enumerable,
    get() {
      const settings = settingsOf()
      if (settings === undefined || settings.mode === 'tokens') return base
      if (settings.thresholdPercent !== lastPercent) {
        lastPercent = settings.thresholdPercent
        resolvedPercent = controlledConfig(base, settings.thresholdPercent)
      }
      return resolvedPercent
    },
  })
  engine.compactPressure = async function compactPressureWithBudget(agent, header, signal, force) {
    const settings = settingsOf()
    if (settings === undefined) return native.call(engine, agent, header, signal, force)
    const target = header?.config
    let info
    try {
      info = target?.provider && target?.model
        ? await engine.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
        : undefined
    } catch {
      // Native compactPressure resolves the same model description and reports
      // capacity/configuration errors through its own path.
      return native.call(engine, agent, header, signal, force)
    }
    const specialized = absoluteConfig(base, settings, target, header, info)
    if (specialized === undefined) return native.call(engine, agent, header, signal, force)
    const scoped = Object.create(engine)
    Object.defineProperty(scoped, 'config', { value: specialized, enumerable: true, configurable: true })
    return native.call(scoped, agent, header, signal, force)
  }
  attachedEngines.add(engine)
  return true
}

/**
 * Bind every BasicCompactionEngine in the current and future isolated scopes.
 * Dynamic import keeps pure policy tests and older Hosts without the engine
 * package usable; a duck-typed listener still covers future engines when the
 * package is absent.
 */
export function installCompaction(ctx, config, warn = () => {}) {
  let active = true
  let EngineClass
  const attach = engine => {
    if (!attachCompaction(engine, () => active ? config?.compaction : undefined)) {
      warn('the native compaction engine does not expose a configurable pressure policy')
    }
  }
  const disposeListener = ctx.on('internal/service', (name, engine) => {
    if (!active || name !== 'compaction') return
    if (EngineClass === undefined ? typeof engine?.compactPressure === 'function' : engine instanceof EngineClass) attach(engine)
  }, { global: true })
  void import('@deepseek-ai/dsh-compaction-basic').then(module => {
    if (!active) return
    EngineClass = module.default
    if (typeof EngineClass !== 'function') return
    for (const fiber of ctx.registry?.get?.(EngineClass)?.fibers ?? []) {
      for (const service of fiber.provisions) {
        if (service.name === 'compaction' && service.value instanceof EngineClass) attach(service.value)
      }
    }
  }).catch(error => warn('compaction threshold integration is unavailable', error))
  return () => {
    active = false
    try { disposeListener?.() } catch { /* effect disposal is best effort */ }
  }
}
