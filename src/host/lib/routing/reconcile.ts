/**
 * Self-healing routes for page-managed providers: a managed provider with at
 * least one usable account always has a live llm-pi-ai route pointing at one
 * of its references. Healthy routes are never touched.
 */
import { usageKey, type UsageLedger } from '../usage/ledger.js'
import { PI_AI_ENTRY_ID, currentRouteProfile, optionalService, piAiEntry } from './config.js'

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
  const catalogNames = catalogNameOverridesFor(provider, undefined)
  if (Object.keys(catalogNames).length > 0) profile.modelOverrides = catalogNames
  if (provider?.catalog === false) {
    if (typeof provider.api === 'string' && provider.api.length > 0) profile.api = provider.api
    if (typeof provider.baseURL === 'string' && provider.baseURL.length > 0) profile.baseURL = provider.baseURL
    if (Array.isArray(provider.models) && provider.models.length > 0) {
      profile.models = provider.models.filter((model: any) => typeof model?.id === 'string' && model.id.length > 0)
    }
  }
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
        if (unlabelled || Object.keys(catalogNames).length > 0) {
          repairs.push({ provider, action: unlabelled ? 'label' : 'catalog-names', ref, catalogNames })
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
        next[provider.id] = action === 'label'
          ? { ...profile, ...labeled, ...names }
          : { ...profile, ...labeled, ...names, apiKeyEnv: ref }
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
