/**
 * Self-healing routes for page-managed providers: a managed provider with at
 * least one usable account always has a live llm-pi-ai route pointing at one
 * of its references. Healthy routes are never touched.
 */
import { usageKey, type UsageLedger } from '../usage/ledger.js'
import { PI_AI_ENTRY_ID, currentRouteProfile, optionalService, piAiEntry } from './config.js'

/** The thinking levels DSH's `llm-pi-ai` profile schema accepts, in escalation order. */
export const THINKING_LEVELS: readonly string[] = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/** A valid provider-level thinking level, or `undefined` for default/invalid input. */
export function normalizeReasoningLevel(raw: any): string | undefined {
  return typeof raw === 'string' && THINKING_LEVELS.includes(raw) ? raw : undefined
}

/**
 * Validate one model's `reasoningEfforts` against the exact `llm-pi-ai`
 * contract. `false` explicitly disables reasoning; an object maps a subset of
 * thinking levels to upstream wire values, only `off` may be `null`, and at
 * least one level above `off` is required. Invalid values become `undefined`
 * so they are omitted instead of being written to the live route.
 */
export function normalizeReasoningEfforts(raw: any): false | Record<string, string | null> | undefined {
  if (raw === undefined || raw === null) return undefined
  if (raw === false) return false
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const keys = Object.keys(raw)
  if (keys.some((key: string) => !THINKING_LEVELS.includes(key))) return undefined
  const next: Record<string, string | null> = {}
  let hasThinkingLevel = false
  for (const level of THINKING_LEVELS) {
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

function plainCompat(raw: any): Record<string, unknown> | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  return { ...raw }
}

function sameReasoningEfforts(left: any, right: any): boolean {
  const normalized = normalizeReasoningEfforts(left)
  if (right === false) return normalized === false
  if (normalized === undefined || normalized === false) return false
  const leftKeys = Object.keys(normalized)
  const rightKeys = Object.keys(right)
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => normalized[key] === right[key])
}

function sameCompat(left: any, right: Record<string, unknown>): boolean {
  const normalized = plainCompat(left)
  if (normalized === undefined) return false
  const leftKeys = Object.keys(normalized)
  const rightKeys = Object.keys(right)
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => normalized[key] === right[key])
}

/** One pi-ai model profile with its reasoning fields sanitized for strict validation. */
function routeModelProfile(model: any): Record<string, any> | undefined {
  if (model === null || typeof model !== 'object') return undefined
  if (typeof model.id !== 'string' || model.id.length === 0) return undefined
  const next: Record<string, any> = { id: model.id }
  if (typeof model.name === 'string') next.name = model.name
  if (typeof model.contextWindow === 'number') next.contextWindow = model.contextWindow
  if (typeof model.maxTokens === 'number') next.maxTokens = model.maxTokens
  if (Array.isArray(model.input)) next.input = model.input.filter((entry: any) => entry === 'text' || entry === 'image')
  const efforts = normalizeReasoningEfforts(model.reasoningEfforts)
  if (efforts !== undefined) next.reasoningEfforts = typeof efforts === 'object' ? { ...efforts } : efforts
  const compat = plainCompat(model.compat)
  if (compat !== undefined) next.compat = compat
  return next
}

/** Provider-level reasoning a live route is missing or disagrees on. */
export function providerReasoningPatch(provider: any, profile: any): Record<string, any> {
  const reasoning = normalizeReasoningLevel(provider?.reasoning)
  if (reasoning === undefined || profile?.reasoning === reasoning) return {}
  return { reasoning }
}

/**
 * Carry a provider's declared model `reasoningEfforts`/`compat` onto matching
 * models of an existing live route without touching any other route fields.
 */
export function mergeModelReasoning(provider: any, profile: any): any[] | undefined {
  const desiredModels = Array.isArray(provider?.models) ? provider.models : []
  if (desiredModels.length === 0 || !Array.isArray(profile?.models) || profile.models.length === 0) return undefined
  let changed = false
  const models = profile.models.map((existing: any) => {
    if (existing === null || typeof existing !== 'object') return existing
    const desired = desiredModels.find((model: any) => model?.id === existing.id)
    if (desired === undefined) return existing
    let next = existing
    const efforts = normalizeReasoningEfforts(desired.reasoningEfforts)
    if (efforts !== undefined && !sameReasoningEfforts(existing.reasoningEfforts, efforts)) {
      next = { ...next, reasoningEfforts: typeof efforts === 'object' ? { ...efforts } : efforts }
      changed = true
    }
    const compat = plainCompat(desired.compat)
    if (compat !== undefined && !sameCompat(existing.compat, compat)) {
      next = { ...next, compat }
      changed = true
    }
    return next
  })
  return changed ? models : undefined
}

/**
 * Display-name corrections for models already described by the installed
 * pi-ai catalog. `from` is the bundled name our earlier profiles inherited; a
 * different existing override is a user customization and is kept.
 */
export const CATALOG_MODEL_NAME_UPDATES: Readonly<Record<string, Readonly<Record<string, { from: string; name: string }>>>> = Object.freeze({
  'opencode-go': Object.freeze({
    'deepseek-v4.1-flash': Object.freeze({ from: 'DeepSeek V4.1 Flash 1017', name: 'DeepSeek V4.1 Flash 1214' }),
  }),
})

/**
 * The `modelOverrides` fields a catalog route still needs for current names.
 * Custom model lists replace the installed catalog, so they receive none.
 */
export function catalogNameOverridesFor(provider: any, profile: any): Record<string, any> {
  if (provider?.catalog === false || Array.isArray(profile?.models) && profile.models.length > 0) return {}
  const updates = CATALOG_MODEL_NAME_UPDATES[provider?.id]
  if (updates === undefined) return {}
  const current = profile?.modelOverrides !== null && typeof profile?.modelOverrides === 'object'
    ? profile.modelOverrides
    : {}
  const needed: Record<string, any> = {}
  for (const [id, update] of Object.entries(updates)) {
    const existing = current[id]
    if (existing !== null && typeof existing === 'object' && 'name' in existing
      && existing.name !== update.from && existing.name !== update.name) continue
    if (existing?.name === update.name) continue
    needed[id] = { ...(existing !== null && typeof existing === 'object' ? existing : {}), name: update.name }
  }
  return needed
}

/**
 * The pi-ai profile a page-managed provider materializes as.
 */
export function routeProfileForProvider(provider: any, ref: string): Record<string, any> {
  const profile: Record<string, any> = { apiKeyEnv: ref }
  if (typeof provider?.name === 'string' && provider.name.length > 0) profile.displayName = provider.name
  const reasoning = normalizeReasoningLevel(provider?.reasoning)
  if (reasoning !== undefined) profile.reasoning = reasoning
  if (provider?.catalog === false) {
    if (typeof provider.api === 'string' && provider.api.length > 0) profile.api = provider.api
    if (typeof provider.baseURL === 'string' && provider.baseURL.length > 0) profile.baseURL = provider.baseURL
  }
  if (Array.isArray(provider?.models)) {
    const models = provider.models.map(routeModelProfile).filter((model: any) => model !== undefined)
    if (models.length > 0) profile.models = models
  }
  const catalogNames = catalogNameOverridesFor(provider, profile)
  if (Object.keys(catalogNames).length > 0) profile.modelOverrides = catalogNames
  return profile
}

export interface RouteReconcilerDeps {
  ledger: UsageLedger
  configuredProviders(config: any): any[]
  chatgptProvider?: string
}

export interface RouteReconciler {
  currentRef(ctx: any, provider: any): string | undefined
  preferredAccount(provider: any): any
  restoreAccount(provider: any): any
  ensureManagedRoutes(ctx: any, config: any): Promise<number>
}

/** Whether the credential service says one reference currently resolves to a value. */
async function refResolves(ctx: any, ref: string): Promise<boolean> {
  const credentials = optionalService(ctx, 'credentials')
  if (typeof credentials?.describe !== 'function') return true
  try {
    const info = await credentials.describe(ref)
    return info === undefined || info.configured !== false
  } catch {
    return true
  }
}

/** Create the route reconciler bound to one ledger instance. */
export function createRouteReconciler(deps: RouteReconcilerDeps): RouteReconciler {
  const chatgptProvider = deps.chatgptProvider ?? 'chatgpt'
  /**
   * The credential reference each provider last served, learned from the live
   * route. A repair after the route disappears keeps the account the user chose
   * instead of falling back to the first configured one.
   */
  const lastRefByProvider = new Map<string, string>()

  const currentRef = (ctx: any, provider: any): string | undefined => {
    const route = currentRouteProfile(piAiEntry(ctx)?.options?.config, provider)
    const ref = typeof route?.apiKeyEnv === 'string' && route.apiKeyEnv.length > 0 ? route.apiKeyEnv : undefined
    const resolved = ref ?? (Array.isArray(provider?.accounts) ? provider.accounts[0]?.ref : undefined)
    if (typeof provider?.id === 'string' && typeof resolved === 'string' && resolved.length > 0) {
      lastRefByProvider.set(provider.id, resolved)
    }
    return resolved
  }

  /**
   * The account a provider should serve when its route has to be (re)created:
   * the first account whose last balance probe succeeded, else the first
   * account that has a reference.
   */
  const preferredAccount = (provider: any): any => {
    const accounts = Array.isArray(provider?.accounts) ? provider.accounts : []
    const usable = accounts.filter((account: any) => typeof account?.ref === 'string' && account.ref.length > 0)
    for (const account of usable) {
      const balance = deps.ledger.getBalance(usageKey(provider.id, account.ref))
      if (balance !== undefined && balance.ok === true) return account
    }
    return usable[0]
  }

  /**
   * The account to restore when a route must be (re)created: the reference the
   * route last served when it is still one of the provider's accounts, else the
   * account whose balance probe succeeded, else the first usable account.
   */
  const restoreAccount = (provider: any): any => {
    const accounts = (Array.isArray(provider?.accounts) ? provider.accounts : [])
      .filter((account: any) => typeof account?.ref === 'string' && account.ref.length > 0)
    const remembered = lastRefByProvider.get(provider?.id)
    if (typeof remembered === 'string') {
      const match = accounts.find((account: any) => account.ref === remembered)
      if (match !== undefined) return match
    }
    return preferredAccount(provider)
  }

  /**
   * Ensure every managed provider with at least one usable account has a live
   * llm-pi-ai route pointing at one of its references.
   */
  const ensureManagedRoutes = async (ctx: any, config: any): Promise<number> => {
    const editor = optionalService(ctx, 'configEditor')
    if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return 0
    const entry = editor.entries().find((row: any) => row?.options?.id === PI_AI_ENTRY_ID)
    if (entry === undefined) return 0

    const repairs: Array<{ provider: any; action: string; ref: string; catalogNames?: Record<string, any> }> = []
    for (const provider of deps.configuredProviders(config)) {
      // This provider is served by our own adapter, so it must not gain a
      // pi-ai route: registering both would be a DUPLICATE_ADAPTER conflict.
      if (provider.id === chatgptProvider) continue
      const accounts = (Array.isArray(provider.accounts) ? provider.accounts : [])
        .filter((account: any) => typeof account?.ref === 'string' && account.ref.length > 0)
      if (accounts.length === 0) continue
      // A hand-declared provider saved without model IDs is a deliberate draft:
      // llm-pi-ai strict validation refuses a custom route that resolves no
      // models, so do not attempt to recreate one until models are added.
      if (provider.catalog === false && (!Array.isArray(provider.models) || provider.models.length === 0)) continue
      const route = currentRouteProfile(entry.options?.config, provider)
      const ref = typeof route?.apiKeyEnv === 'string' && route.apiKeyEnv.length > 0 ? route.apiKeyEnv : undefined
      if (route === undefined) {
        const account = restoreAccount(provider)
        if (account !== undefined) repairs.push({ provider, action: 'create', ref: account.ref })
        continue
      }
      if (ref === undefined) {
        const account = restoreAccount(provider)
        if (account !== undefined) repairs.push({ provider, action: 'point', ref: account.ref })
        continue
      }
      if (await refResolves(ctx, ref)) {
        lastRefByProvider.set(provider.id, ref)
        const unlabelled = typeof provider.name === 'string' && provider.name.length > 0
          && (typeof route.displayName !== 'string' || route.displayName.length === 0)
        const catalogNames = catalogNameOverridesFor(provider, route)
        const reasoning = providerReasoningPatch(provider, route)
        const modelReasoning = mergeModelReasoning(provider, route) !== undefined
        if (unlabelled || Object.keys(catalogNames).length > 0 || Object.keys(reasoning).length > 0 || modelReasoning) {
          const action = unlabelled
            ? 'label'
            : Object.keys(catalogNames).length > 0
              ? 'catalog-names'
              : Object.keys(reasoning).length > 0 ? 'reasoning' : 'model-reasoning'
          repairs.push({ provider, action, ref, catalogNames })
        }
        continue
      }
      const account = restoreAccount(provider) ?? accounts[0]
      if (account.ref !== ref) {
        repairs.push({ provider, action: 'repoint', ref: account.ref, catalogNames: catalogNameOverridesFor(provider, route) })
      }
    }
    if (repairs.length === 0) return 0

    await editor.edit(entry, (current: any) => {
      const providers = current !== null && typeof current === 'object'
        && current.providers !== null && typeof current.providers === 'object'
        ? current.providers
        : {}
      const next = { ...providers }
      for (const { provider, action, ref, catalogNames } of repairs) {
        if (action === 'create') {
          next[provider.id] = routeProfileForProvider(provider, ref)
          continue
        }
        const profile = providers[provider.id] !== null && typeof providers[provider.id] === 'object'
          ? providers[provider.id]
          : {}
        const labeled = typeof provider.name === 'string' && provider.name.length > 0
          && (typeof profile.displayName !== 'string' || profile.displayName.length === 0)
          ? { displayName: provider.name }
          : {}
        const names = catalogNames !== undefined && Object.keys(catalogNames).length > 0
          ? { modelOverrides: { ...(profile.modelOverrides !== null && typeof profile.modelOverrides === 'object' ? profile.modelOverrides : {}), ...catalogNames } }
          : {}
        const reasoning = providerReasoningPatch(provider, profile)
        const models = mergeModelReasoning(provider, profile)
        next[provider.id] = action === 'label'
          ? { ...profile, ...labeled, ...names, ...reasoning, ...(models === undefined ? {} : { models }) }
          : { ...profile, ...labeled, ...names, ...reasoning, ...(models === undefined ? {} : { models }), apiKeyEnv: ref }
      }
      return { ...current, providers: next }
    })
    for (const { provider, ref } of repairs) lastRefByProvider.set(provider.id, ref)
    ctx.logger?.warn?.('provider-accounts: repaired ' + repairs.length + ' llm-pi-ai route(s): '
      + repairs.map(({ provider, action, ref }) => provider.id + ' ' + action + ' -> ' + ref).join(', '))
    return repairs.length
  }

  return { currentRef, preferredAccount, restoreAccount, ensureManagedRoutes }
}
