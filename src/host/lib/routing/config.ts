/**
 * Shared provider configuration helpers: live/volatile reads, canonical
 * names, failover policy, OAuth account selection and retired-route cleanup.
 */

/** The one Loader entry failover reads and edits; no other row is ever touched. */
export const PI_AI_ENTRY_ID = 'llm-pi-ai'

/** Defensive mirror of the schema defaults, used only if `failover` resolves to nothing. */
export const DEFAULT_FAILOVER = Object.freeze({
  enabled: true,
  codes: Object.freeze(['QUOTA', 'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL']),
  maxHops: 2,
})

/** Model providers retired from the picker; historical references are migrated out of settings. */
export const RETIRED_MODEL_PROVIDERS = Object.freeze(['grok-build', 'antigravity-acp', 'gemini-oauth'])

/** Product display names that are kept canonical across stored settings. */
export const CANONICAL_PROVIDER_NAMES: Readonly<Record<string, string>> = Object.freeze({ google: 'Gemini API', chatgpt: 'ChatGPT Subscription' })

/**
 * Unwrap a possibly-volatile configuration field. The Loader pushes new
 * values into the same reference object, so reading through `.get()` per
 * request is what makes configuration live. Plain values pass through.
 */
export function liveValue(value: any, fallback: any): any {
  let resolved = value
  if (resolved !== null && typeof resolved === 'object' && typeof resolved.get === 'function') {
    try {
      resolved = resolved.get()
    } catch {
      return fallback
    }
  }
  return resolved === undefined || resolved === null ? fallback : resolved
}

/** Read an optional Cordis service without an inject requirement. */
export function optionalService(ctx: any, serviceName: string): any {
  try {
    return ctx.get(serviceName)
  } catch {
    return undefined
  }
}

/** Warn without ever letting diagnostics break a model call. */
export function warn(ctx: any, message: string, error: unknown): void {
  try {
    const detail = error instanceof Error ? error.message : String(error)
    ctx.logger?.warn?.(`provider-accounts: ${message}: ${detail}`)
  } catch {
    // Logging must never fail the request.
  }
}

/** One-line message of an unknown thrown value. */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}

/** Live list of configured providers, ignoring entries without a route id. */
export function configuredProviders(config: any): any[] {
  const value = liveValue(config?.providers, [])
  if (!Array.isArray(value)) return []
  return value.filter((provider: any) => typeof provider?.id === 'string'
    && provider.id.length > 0
    && !RETIRED_MODEL_PROVIDERS.includes(provider.id))
}

/**
 * The account this plugin's configuration designates as active for a provider:
 * the head of the account list, which is also the first one tried.
 */
export function activeAccount(provider: any): any {
  return Array.isArray(provider?.accounts) ? provider.accounts[0] : undefined
}

/**
 * Read the `llm-pi-ai` route profile currently configured for one provider.
 * Accepts a raw llm-pi-ai config or a resolved config whose `providers` is a
 * volatile reference.
 */
export function currentRouteProfile(config: any, provider: any): any {
  const id = typeof provider === 'string' ? provider : provider?.id
  if (typeof id !== 'string' || id.length === 0) return undefined
  const table = liveValue(config?.providers, undefined)
  if (table === null || typeof table !== 'object') return undefined
  return table[id]
}

/**
 * Live failover policy, normalized for the request path.
 */
export function failoverPolicy(config: any): { enabled: boolean; codes: Set<string>; maxHops: number } {
  const value = liveValue(config?.failover, DEFAULT_FAILOVER)
  const enabled = typeof value?.enabled === 'boolean' ? value.enabled : DEFAULT_FAILOVER.enabled
  const rawCodes = Array.isArray(value?.codes) ? value.codes : DEFAULT_FAILOVER.codes
  const codes = new Set<string>(rawCodes.filter((code: any) => typeof code === 'string' && code.length > 0))
  const hops = value?.maxHops
  const maxHops = typeof hops === 'number' && Number.isFinite(hops) && hops >= 0
    ? Math.floor(hops)
    : DEFAULT_FAILOVER.maxHops
  return { enabled, codes, maxHops }
}

/** The `llm-pi-ai` Loader entry, or `undefined` when the profile has none. */
export function piAiEntry(ctx: any): any {
  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.entries !== 'function') return undefined
  try {
    return editor.entries().find((row: any) => row?.options?.id === PI_AI_ENTRY_ID)
  } catch {
    return undefined
  }
}

export interface BalancedOAuthRefOptions {
  /** Account ids (or refs) the selector must skip, used by ChatGPT failover. */
  excludeIds?: Iterable<string | number> | string | number
  /** A per-attempt credential override; returned as-is when non-empty. */
  overrideRef?: string
  /** The Host's `selectBalancedAccount`; absent means the active account is kept. */
  selectBalancedAccount?: (input: any) => any
}

/**
 * Pick the OAuth credential for one native provider request. With
 * `loadBalance === true` and two or more accounts, the injected selector
 * spreads new sessions round-robin and binds each session to its first
 * account; otherwise (and without a session id) the active account is kept.
 */
export function balancedOAuthRef(config: any, providerId: string, fallback: string, sessionId?: any, options: BalancedOAuthRefOptions = {}): string {
  if (typeof options.overrideRef === 'string' && options.overrideRef.length > 0) return options.overrideRef
  const provider = configuredProviders(config).find((candidate: any) => candidate.id === providerId)
  const accounts = Array.isArray(provider?.accounts)
    ? provider.accounts.filter((account: any) => typeof account?.ref === 'string' && account.ref.length > 0)
    : []
  const first = activeAccount(provider)
  const firstRef = typeof first?.ref === 'string' && first.ref.length > 0 ? first.ref : (accounts[0]?.ref ?? fallback)
  if (accounts.length === 0) return fallback
  const hasSession = (typeof sessionId === 'string' && sessionId.trim().length > 0) || typeof sessionId === 'number'
  const loadBalance = liveValue(provider?.loadBalance, false) === true
  if (!loadBalance || !hasSession || accounts.length < 2) return firstRef
  if (typeof options.selectBalancedAccount !== 'function') return firstRef
  try {
    const selection = options.selectBalancedAccount({
      providerId,
      accounts,
      activeId: first?.id ?? accounts[0]?.id,
      loadBalance: true,
      sessionId,
      excludeIds: options.excludeIds,
      env: process.env,
    })
    const ref = selection?.account?.ref
    const selectedId = selection?.account?.id
    if (typeof ref === 'string' && ref.length > 0) {
      const excluded = options.excludeIds
      if (excluded !== undefined) {
        const skip = new Set<string>()
        if (typeof excluded === 'string' || typeof excluded === 'number') skip.add(String(excluded))
        else for (const id of excluded) skip.add(String(id))
        if (skip.has(String(selectedId)) || skip.has(ref)) return firstRef
      }
      return ref
    }
    return firstRef
  } catch {
    return firstRef
  }
}

export const duplicateMessage = (display: string): string => `账号「${display}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`

/**
 * Find an already-configured OAuth account with the same non-sensitive
 * identity (userId or normalized email). Never reads or logs token secrets.
 */
export async function findDuplicateOAuthAccount(ctx: any, config: any, providerId: string, targetRef: string, identity: any, readTokensFn: (ctx: any, ref: string) => Promise<any>): Promise<any> {
  const provider = configuredProviders(config).find((candidate: any) => candidate.id === providerId)
  const accounts = Array.isArray(provider?.accounts) ? provider.accounts : []
  const targetUserId = typeof identity?.userId === 'string' ? identity.userId.trim() : ''
  const targetEmail = typeof identity?.email === 'string' ? identity.email.trim().toLowerCase() : ''
  if (!targetUserId && !targetEmail) return undefined
  for (const account of accounts) {
    const otherRef = typeof account?.ref === 'string' ? account.ref : ''
    if (!otherRef || otherRef === targetRef) continue
    let existing
    try { existing = await readTokensFn(ctx, otherRef) } catch { continue }
    if (!existing || typeof existing !== 'object') continue
    const existingUserId = typeof existing.userId === 'string' ? existing.userId.trim() : ''
    const existingEmail = typeof existing.email === 'string' ? existing.email.trim().toLowerCase() : ''
    const sameUser = targetUserId.length > 0 && existingUserId.length > 0 && targetUserId === existingUserId
    const sameEmail = targetEmail.length > 0 && existingEmail.length > 0 && targetEmail === existingEmail
    if (!sameUser && !sameEmail) continue
    return {
      ref: otherRef,
      label: account.label || existing.email || otherRef,
      email: existing.email || '',
    }
  }
  return undefined
}

/** Resolved native model limits used by the settings-time compaction budget check. */
export function modelLimitsFromInfo(provider: string, model: string, info: any): any {
  const contextWindow = info?.context?.contextWindow
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) return undefined
  const reportedOutput = info?.defaultMaxTokens
  const reservedOutputTokens = Number.isSafeInteger(reportedOutput) && reportedOutput > 0 ? Math.min(reportedOutput, contextWindow) : 0
  return {
    provider,
    model,
    contextWindow,
    reservedOutputTokens,
    inputCapacityTokens: Math.max(0, contextWindow - reservedOutputTokens),
  }
}

/**
 * Migrate persisted settings that still name retired model providers.
 * Stored credentials and historical usage are intentionally kept.
 */
export async function retireModelProviderEntries(ctx: any): Promise<number> {
  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return 0
  const rows = editor.entries()
  const findRow = (id: string): any => rows.find((row: any) => row?.options?.id === id || row?.options?.id === `include:${id}`)
  const entry = findRow('provider-accounts')
  let removed = 0
  const ownProviders = liveValue(entry?.options?.config?.providers, [])
  if (entry !== undefined && Array.isArray(ownProviders) && ownProviders.some((provider: any) => RETIRED_MODEL_PROVIDERS.includes(provider?.id))) {
    await editor.edit(entry, (current: any) => {
      const list = Array.isArray(current?.providers) ? current.providers : []
      const kept = list.filter((provider: any) => !RETIRED_MODEL_PROVIDERS.includes(provider?.id)).map((provider: any) => CANONICAL_PROVIDER_NAMES[provider?.id] && provider.name !== CANONICAL_PROVIDER_NAMES[provider.id] ? { ...provider, name: CANONICAL_PROVIDER_NAMES[provider.id] } : provider)
      removed = list.length - kept.length
      return removed === 0 ? current : { ...current, providers: kept }
    })
    await new Promise((resolve) => setTimeout(resolve, 250))
  }

  // The chat model picker reads llm-pi-ai's persisted displayName and our own
  // settings rows retain provider.name. Rename both product labels in place;
  // provider ids, credential references and accounts stay unchanged.
  let renamed = 0
  const llmRow = findRow('llm-pi-ai')
  const llmProviders = liveValue(llmRow?.options?.config?.providers, {})
  if (llmRow !== undefined && llmProviders !== null && typeof llmProviders === 'object' && Object.entries(CANONICAL_PROVIDER_NAMES).some(([id, name]) => llmProviders[id] !== undefined && llmProviders[id]?.displayName !== name)) {
    await editor.edit(llmRow, (current: any) => {
      const providers = { ...(current?.providers ?? {}) }
      for (const [id, name] of Object.entries(CANONICAL_PROVIDER_NAMES)) {
        const provider = providers[id]
        if (provider !== undefined && typeof provider === 'object' && provider.displayName !== name) {
          providers[id] = { ...provider, displayName: name }
          renamed += 1
        }
      }
      return { ...current, providers }
    })
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  const latestEntry = findRow('provider-accounts')
  const latestOwn = liveValue(latestEntry?.options?.config?.providers, [])
  if (latestEntry !== undefined && Array.isArray(latestOwn) && latestOwn.some((provider: any) => CANONICAL_PROVIDER_NAMES[provider?.id] && provider.name !== CANONICAL_PROVIDER_NAMES[provider.id])) {
    await editor.edit(latestEntry, (current: any) => {
      const providers = (Array.isArray(current?.providers) ? current.providers : []).map((provider: any) => {
        const name = CANONICAL_PROVIDER_NAMES[provider?.id]
        if (!name || provider.name === name) return provider
        renamed += 1
        return { ...provider, name }
      })
      return { ...current, providers }
    })
  }
  if (renamed > 0) ctx.logger?.info?.(`provider-accounts: normalized ${renamed} persisted provider display name(s)`)

  let selectorCleaned = 0
  const selector = findRow('subagent-model-selection-settings')
  const selectorConfig = selector?.options?.config
  const hasRetiredChoice = Array.isArray(selectorConfig?.allowedModels)
    && selectorConfig.allowedModels.some((choice: any) => RETIRED_MODEL_PROVIDERS.includes(choice?.provider))
  if (selector !== undefined && (hasRetiredChoice || RETIRED_MODEL_PROVIDERS.includes(selectorConfig?.defaultModel?.provider))) {
    await editor.edit(selector, (current: any) => {
      const allowed = Array.isArray(current?.allowedModels) ? current.allowedModels : []
      const kept = allowed.filter((choice: any) => !RETIRED_MODEL_PROVIDERS.includes(choice?.provider))
      const oldDefault = current?.defaultModel
      const defaultModel = RETIRED_MODEL_PROVIDERS.includes(oldDefault?.provider) ? kept[0] : oldDefault
      selectorCleaned = allowed.length - kept.length
      return selectorCleaned === 0 && defaultModel === oldDefault
        ? current
        : { ...current, allowedModels: kept, ...(defaultModel === undefined ? {} : { defaultModel }) }
    })
  }
  const total = removed + selectorCleaned
  if (total > 0) ctx.logger?.info?.(`provider-accounts: retired ${total} model reference(s) from settings; stored credentials and historical usage were kept`)
  return total
}
