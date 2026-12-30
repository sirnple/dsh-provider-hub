/**
 * Percentage-only automatic-compaction policy for DSH native model providers.
 *
 * The native BasicCompactionEngine remains the owner of measurement, pruning,
 * summaries, locks, retries and manual compaction. This module only supplies
 * a read-only native-shaped policy for each pressure check. The global
 * percentage applies by default; one optional percentage may be stored for
 * each provider. There is no fixed-token mode or per-model policy.
 */

export const COMPACTION_DEFAULTS = Object.freeze({
  thresholdPercent: 80,
  providerOverrides: Object.freeze([]),
})
export const MAX_PROVIDER_OVERRIDES = 64
/** External Agent Providers whose launch threshold this hub can project. */
export const EXTERNAL_AGENT_PROVIDER_IDS = Object.freeze(['google-ai-plan', 'grok-build'])
export const MAX_EXTERNAL_AGENT_OVERRIDES = EXTERNAL_AGENT_PROVIDER_IDS.length
const ENGINE_BASE = Symbol.for('dsh-provider-hub.compaction.base')
const ENGINE_NATIVE = Symbol.for('dsh-provider-hub.compaction.native')
const ENGINE_SETTINGS = Symbol.for('dsh-provider-hub.compaction.settings')

function read(value: any) {
  let current = value
  if (typeof current === 'function') return current()
  if (current !== null && typeof current === 'object' && typeof current.get === 'function') current = current.get()
  return current
}

export function validatePercent(percent: any) {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new RangeError('thresholdPercent must be an integer from 1 to 100')
  }
  return percent
}

/** Keep one trimmed provider identifier and one integer percentage per provider. */
export function normalizeProviderOverrides(raw: any) {
  const value = read(raw)
  if (!Array.isArray(value)) return COMPACTION_DEFAULTS.providerOverrides
  const seen = new Set()
  const rows = []
  for (const item of value) {
    if (rows.length >= MAX_PROVIDER_OVERRIDES) break
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const provider = typeof item.provider === 'string' ? item.provider.trim() : ''
    const thresholdPercent = item.thresholdPercent
    if (!provider || provider.length > 256 || seen.has(provider)) continue
    if (!Number.isInteger(thresholdPercent) || thresholdPercent < 1 || thresholdPercent > 100) continue
    seen.add(provider)
    rows.push(Object.freeze({ provider, thresholdPercent }))
  }
  return Object.freeze(rows)
}

/** Providers whose external default is explicitly overridden; absent means vendor default. */
export function normalizeExternalAgentOverrideEnabled(raw: any) {
  const value = read(raw)
  if (!Array.isArray(value)) return Object.freeze([])
  const seen = new Set()
  const rows = []
  for (const item of value) {
    if (rows.length >= MAX_EXTERNAL_AGENT_OVERRIDES) break
    if (typeof item !== 'string') continue
    const provider = item.trim()
    if (!EXTERNAL_AGENT_PROVIDER_IDS.includes(provider) || seen.has(provider)) continue
    seen.add(provider)
    rows.push(provider)
  }
  return Object.freeze(rows)
}

/** Whether this external Agent Provider uses the hub's percentage instead of its own default. */
export function externalAgentOverrideEnabled(raw: any, provider: any) {
  const value = read(raw)
  if (value === null || typeof value !== 'object' || value.configured !== true) return false
  return normalizeExternalAgentOverrideEnabled(value.agentProviderOverrideEnabled).includes(provider)
}

/** Map ACP route ids controlled by this hub to their external Agent configuration id. */
export function externalAgentKeyForProvider(provider: any) {
  if (provider === 'acp-google-ai-plan') return 'google-ai-plan'
  if (provider === 'acp-grok' || provider === 'acp-grok-build' || provider.startsWith('acp-grok-')) return 'grok-build'
  return undefined
}

/** Resolve volatile references into the complete percentage policy; legacy numeric fields are ignored. */
export function normalizeCompaction(raw: any) {
  const value = read(raw) ?? {}
  return Object.freeze({
    thresholdPercent: validatePercent(read(value.thresholdPercent) ?? COMPACTION_DEFAULTS.thresholdPercent),
    providerOverrides: normalizeProviderOverrides(value.providerOverrides),
  })
}

/** True when a persisted policy still contains any retired numeric or per-model field. */
export function hasLegacyCompactionFields(raw: any) {
  const value = read(raw)
  if (value === null || typeof value !== 'object') return false
  if ('mode' in value || 'thresholdTokens' in value || 'modelOverrides' in value) return true
  return Array.isArray(value.agentProviderOverrides) && value.agentProviderOverrides.some(
    (entry: any) => entry !== null && typeof entry === 'object' && ('mode' in entry || 'thresholdTokens' in entry),
  )
}

function withRatio(policy: any, inherited: any, ratio: any) {
  const next = { ...policy, thresholdRatio: ratio }
  const tailRatio = Math.min(policy.retainRatio ?? inherited.retainRatio ?? 0.16, ratio / 5)
  delete next.retainTokens
  next.retainRatio = tailRatio
  return next
}

/** Percentage mode keeps the shipped compact-control behavior and retention rule. */
export function controlledConfig(base: any, percent: any) {
  const ratio = validatePercent(percent) / 100
  return Object.freeze({
    ...withRatio(base, base, ratio),
    modelPolicies: Object.freeze(base.modelPolicies.map((policy: any) => Object.freeze(withRatio(policy, base, ratio)))),
  })
}

/**
 * Install a live, read-only policy view on one native engine instance. Existing
 * compact-control wrappers may already own `config`; their frozen policy is a
 * safe fallback base during a hot upgrade. Symbols preserve the true base and
 * native pressure function across reloads of this plugin module. Re-attaching
 * replaces the live settings reader so a hot reload does not leave the engine
 * bound to a disposed plugin instance.
 */
export function attachCompaction(engine: any, getSettings: any) {
  if (engine === null || typeof engine !== 'object') return false
  const descriptor = Object.getOwnPropertyDescriptor(engine, 'config')
  if (!descriptor?.configurable) return false
  let base = engine[ENGINE_BASE] ?? descriptor.value
  if (base === undefined && typeof descriptor.get === 'function') {
    try { base = descriptor.get.call(engine) } catch { return false }
  }
  const native = engine[ENGINE_NATIVE] ?? engine.compactPressure
  if (!base || !Object.isFrozen(base) || !Number.isFinite(base.thresholdRatio)
    || !Array.isArray(base.modelPolicies) || typeof native !== 'function') return false
  if (engine[ENGINE_BASE] === undefined)
    Object.defineProperty(engine, ENGINE_BASE, { value: base, configurable: false, enumerable: false, writable: false })
  if (engine[ENGINE_NATIVE] === undefined)
    Object.defineProperty(engine, ENGINE_NATIVE, { value: native, configurable: false, enumerable: false, writable: false })
  let settingsBox = engine[ENGINE_SETTINGS]
  if (settingsBox === undefined) {
    settingsBox = { read: getSettings }
    Object.defineProperty(engine, ENGINE_SETTINGS, { value: settingsBox, configurable: false, enumerable: false, writable: false })
  } else {
    settingsBox.read = getSettings
  }
  const resolved = new Map()
  const configFor = (percent: any) => {
    let value = resolved.get(percent)
    if (value === undefined) {
      value = controlledConfig(base, percent)
      resolved.set(percent, value)
    }
    return value
  }
  const settingsOf = () => {
    try {
      const ownRaw = read(settingsBox.read?.())
      if (ownRaw !== undefined && ownRaw !== null && ownRaw.configured === true) return normalizeCompaction(ownRaw)
      // Until this hub's own policy is saved, keep an installed
      // dsh-compact-control setting in charge so upgrading does not silently
      // reset the user's current threshold. Saving the hub card overtakes it.
      const external = engine.ctx?.get?.('compactControl')
      const percent = typeof external?.percent === 'function' ? external.percent() : undefined
      if (percent !== undefined) return normalizeCompaction({ thresholdPercent: percent })
    } catch { /* malformed policy falls through to the native engine config */ }
    return undefined
  }
  Object.defineProperty(engine, 'config', {
    configurable: descriptor.configurable,
    enumerable: descriptor.enumerable,
    get() {
      const settings = settingsOf()
      return settings === undefined ? base : configFor(settings.thresholdPercent)
    },
  })
  engine.compactPressure = async function compactPressureWithProviderPercent(agent: any, header: any, signal: any, force: any) {
    const provider = typeof header?.config?.provider === 'string' ? header.config.provider.trim() : ''
    const externalAgent = externalAgentKeyForProvider(provider)
    if (externalAgent !== undefined) {
      let ownRaw
      try { ownRaw = read(settingsBox.read?.()) } catch { ownRaw = undefined }
      // With the switch off the external CLI owns compaction at its own default.
      // Never let this hub's native wrapper apply the DSH global percentage there.
      if (!externalAgentOverrideEnabled(ownRaw, externalAgent)) return null
    }
    const settings = settingsOf()
    if (settings === undefined) return native.call(engine, agent, header, signal, force)
    const override = settings.providerOverrides.find((entry: any) => entry.provider === provider)
    if (override === undefined) return native.call(engine, agent, header, signal, force)
    const scoped = Object.create(engine)
    Object.defineProperty(scoped, 'config', { value: configFor(override.thresholdPercent), enumerable: true, configurable: true })
    return native.call(scoped, agent, header, signal, force)
  }
  return true
}

/** Disable this attachment only when a later hot reload has not already replaced it. */
export function detachCompaction(engine: any, getSettings: any) {
  const settingsBox = engine?.[ENGINE_SETTINGS]
  if (settingsBox?.read === getSettings) settingsBox.read = () => undefined
}

/**
 * Bind every BasicCompactionEngine in the current and future isolated scopes.
 * Dynamic import keeps pure policy tests and older Hosts without the engine
 * package usable; a duck-typed listener still covers future engines when the
 * package is absent.
 */
export function installCompaction(ctx: any, config: any, warn: any = () => {}) {
  let active = true
  let EngineClass: any
  const attachments = new Map()
  const attach = (engine: any) => {
    const getSettings = () => active ? config?.compaction : undefined
    if (!attachCompaction(engine, getSettings)) {
      warn('the native compaction engine does not expose a configurable pressure policy')
    } else attachments.set(engine, getSettings)
  }
  const disposeListener = ctx.on('internal/service', (name: any, engine: any) => {
    if (!active || name !== 'compaction') return
    if (EngineClass === undefined ? typeof engine?.compactPressure === 'function' : engine instanceof EngineClass) attach(engine)
  }, { global: true })
  void import('@deepseek-ai/dsh-compaction-basic').then((module: any) => {
    if (!active) return
    EngineClass = module.default
    if (typeof EngineClass !== 'function') return
    for (const fiber of ctx.registry?.get?.(EngineClass)?.fibers ?? []) {
      for (const service of fiber.provisions) {
        if (service.name === 'compaction' && service.value instanceof EngineClass) attach(service.value)
      }
    }
  }).catch((error: any) => warn('compaction threshold integration is unavailable', error))
  return () => {
    active = false
    for (const [engine, getSettings] of attachments) detachCompaction(engine, getSettings)
    attachments.clear()
    try { disposeListener?.() } catch { /* effect disposal is best effort */ }
  }
}
