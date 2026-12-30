/**
 * Account failover and per-attempt usage accounting for `llm/stream`.
 *
 * Non-ChatGPT providers (llm-pi-ai routes) rotate by rewriting the route's
 * `apiKeyEnv` through the config editor. Native ChatGPT accounts are served by
 * this plugin's own adapter, so failover passes the chosen account reference
 * to the retry through {@link FAILOVER_ACCOUNT_REF} and never edits llm-pi-ai.
 */
import { normalizeModelId, type UsageLedger } from '../usage/ledger.js'
import {
  PI_AI_ENTRY_ID,
  activeAccount,
  balancedOAuthRef,
  currentRouteProfile,
  liveValue,
  optionalService,
  warn,
} from './config.js'

/**
 * Private marker on the copied options of an internal retry. Its presence tells
 * the `llm/stream` listener that this call is driven by the outer failover loop,
 * so the listener must not start a second, nested account cycle.
 */
export const FAILOVER_STATE = Symbol('provider-accounts/failover')

/**
 * Credential reference override for one corrected retry attempt (native
 * ChatGPT failover). Read by the adapter's account resolver and the usage
 * listener, and stripped again only when the caller copies options.
 */
export const FAILOVER_ACCOUNT_REF = Symbol('provider-accounts/failover-account-ref')

/**
 * Chunk types that count as model output. An error is retryable only while none
 * of them has been emitted: after the first content chunk a retry would
 * duplicate work the caller has already observed.
 */
export const CONTENT_CHUNKS = new Set([
  'block-start',
  'text-delta',
  'reasoning-delta',
  'tool-call-delta',
  'block-end',
])

/** Whether one terminal chunk is a failure this policy wants to retry. */
export function isRetryableFinish(chunk: any, policy: { codes: Set<string> }): boolean {
  if (chunk?.type !== 'finish' || chunk.reason?.kind !== 'error') return false
  const code = chunk.reason.failure?.code
  return typeof code === 'string' && policy.codes.has(code)
}

/**
 * Point the llm-pi-ai route at its next untried account. The chosen reference
 * is written through `configEditor.edit`, which persists the patch and resolves
 * after Loader reconciliation, so the following retry resolves the new key.
 */
export async function switchPiAiAccount(deps: { ledger: UsageLedger }, ctx: any, provider: any, tried: Set<string>, maxHops: number, failure: any): Promise<any | undefined> {
  const accounts = (Array.isArray(provider?.accounts) ? provider.accounts : [])
    .filter((account: any) => typeof account?.ref === 'string' && account.ref.length > 0)
  if (accounts.length < 2) return undefined

  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return undefined
  const entry = editor.entries().find((row: any) => row?.options?.id === PI_AI_ENTRY_ID)
  if (entry === undefined) return undefined

  // The live route profile names the account this attempt used. Falling back to
  // the head of the list keeps the scan moving when the route has no apiKeyEnv
  // yet (custom route, first use).
  const route = currentRouteProfile(entry.options?.config, provider)
  const currentRef = typeof route?.apiKeyEnv === 'string' && route.apiKeyEnv.length > 0
    ? route.apiKeyEnv
    : accounts[0].ref

  // Each attempt contributes exactly one reference and `maxHops` counts
  // switches, so a budget of N allows N switches after the original attempt.
  tried.add(currentRef)
  if (tried.size > maxHops) return undefined

  const start = accounts.findIndex((account: any) => account.ref === currentRef)
  let candidate: any
  for (let step = 1; step <= accounts.length && candidate === undefined; step += 1) {
    // `start` may be -1 when the route points at a reference that is not a
    // stored account; the first probe then lands on accounts[0].
    const account = accounts[(start + step) % accounts.length]
    if (!tried.has(account.ref)) candidate = account
  }
  if (candidate === undefined) return undefined

  await editor.edit(entry, (current: any) => {
    const providers = current !== null && typeof current === 'object'
      && current.providers !== null && typeof current.providers === 'object'
      ? current.providers
      : {}
    const profile = providers[provider.id] !== null && typeof providers[provider.id] === 'object'
      ? providers[provider.id]
      : {}
    return { ...current, providers: { ...providers, [provider.id]: { ...profile, apiKeyEnv: candidate.ref } } }
  })
  deps.ledger.recordSwitch(provider.id, currentRef, candidate.ref, failure)
  return candidate
}

export interface ChatGptSelectionDeps {
  selectBalancedAccount?: (input: any) => any
  setSessionBinding?: (providerId: string, sessionId: any, accountId: any) => any
}

/**
 * Pick the next untried native ChatGPT account. With load balancing on and a
 * session id, the Host balancer picks (and rebinds) the session's account while
 * skipping already-tried accounts; otherwise the list order after `currentRef`
 * wraps around. Session affinity is always updated to the chosen account.
 */
export function selectNextChatGptAccount(deps: ChatGptSelectionDeps, provider: any, tried: Set<string>, currentRef: string | undefined, options: any): any {
  const accounts = (Array.isArray(provider?.accounts) ? provider.accounts : [])
    .filter((account: any) => typeof account?.ref === 'string' && account.ref.length > 0)
  const hasSession = (typeof options?.sessionId === 'string' && options.sessionId.trim().length > 0) || typeof options?.sessionId === 'number'
  const loadBalance = liveValue(provider?.loadBalance, false) === true
  let candidate: any
  if (loadBalance && hasSession && typeof deps.selectBalancedAccount === 'function') {
    try {
      const excludeIds = accounts.filter((account: any) => tried.has(account.ref)).map((account: any) => account.id)
      const selection = deps.selectBalancedAccount({
        providerId: provider.id,
        accounts,
        activeId: activeAccount(provider)?.id ?? accounts[0]?.id,
        loadBalance: true,
        sessionId: options.sessionId,
        excludeIds,
        env: process.env,
      })
      const selected = selection?.account
      if (selected !== undefined && selected !== null && typeof selected.ref === 'string' && selected.ref.length > 0 && !tried.has(selected.ref)) {
        candidate = selected
      }
    } catch {
      candidate = undefined
    }
  }
  if (candidate === undefined) {
    const start = typeof currentRef === 'string' ? accounts.findIndex((account: any) => account.ref === currentRef) : -1
    for (let step = 1; step <= accounts.length; step += 1) {
      const account = accounts[(start + step) % accounts.length]
      if (!tried.has(account.ref)) {
        candidate = account
        break
      }
    }
  }
  if (candidate === undefined) return undefined
  if (loadBalance && hasSession && typeof deps.setSessionBinding === 'function') {
    try { deps.setSessionBinding(provider.id, options.sessionId, candidate.id) } catch {}
  }
  return candidate
}

export interface FailoverRuntimeDeps extends ChatGptSelectionDeps {
  ledger: UsageLedger
  /** This plugin's live configuration, used to resolve the native ChatGPT account. */
  config: any
  chatgptProvider?: string
  chatgptRef?: string
}

/**
 * Create the failover wrapper for one Host activation. The returned function
 * wraps a model call in the account failover loop.
 */
export function createFailoverStream(deps: FailoverRuntimeDeps): (ctx: any, provider: any, policy: { codes: Set<string>; maxHops: number }, options: any, next: () => AsyncIterable<any>) => AsyncIterable<any> {
  const chatgptProvider = deps.chatgptProvider ?? 'chatgpt'
  const chatgptRef = deps.chatgptRef ?? 'CHATGPT_OAUTH'

  /** The account ref the current attempt resolves: retry override first, else the live balancer. */
  const resolveChatGptRef = (options: any): string | undefined => {
    const override = options?.[FAILOVER_ACCOUNT_REF]
    if (typeof override === 'string' && override.length > 0) return override
    return balancedOAuthRef(deps.config, chatgptProvider, chatgptRef, options?.sessionId, {
      selectBalancedAccount: deps.selectBalancedAccount,
    })
  }

  return function failoverStream(ctx: any, provider: any, policy: { codes: Set<string>; maxHops: number }, options: any, next: () => AsyncIterable<any>): AsyncIterable<any> {
    return (async function* failover() {
      const carried = options?.[FAILOVER_STATE]
      const tried: Set<string> = carried instanceof Set ? carried : new Set()
      let attempt = next
      let attemptOptions = options

      for (;;) {
        let emittedContent = false
        let terminal: any

        for await (const chunk of attempt()) {
          if (chunk !== null && typeof chunk === 'object' && CONTENT_CHUNKS.has(chunk.type)) {
            emittedContent = true
          }
          // `finish` is terminal: decide about it before the caller observes it,
          // and never forward chunks that follow it.
          if (chunk?.type === 'finish') {
            terminal = chunk
            break
          }
          yield chunk
        }

        if (terminal === undefined) return

        if (!emittedContent && options?.signal?.aborted !== true && isRetryableFinish(terminal, policy)) {
          try {
            const failure = terminal.reason?.failure
            if (provider.id === chatgptProvider) {
              // Native ChatGPT: never touch llm-pi-ai. Carry the chosen account
              // ref to the adapter and the usage listener via the retry options.
              const current = resolveChatGptRef(attemptOptions)
              if (typeof current === 'string' && current.length > 0) tried.add(current)
              if (tried.size <= policy.maxHops) {
                const candidate = selectNextChatGptAccount(deps, provider, tried, current, attemptOptions)
                if (candidate !== undefined) {
                  deps.ledger.recordSwitch(provider.id, current, candidate.ref, failure)
                  const retryOptions = {
                    ...attemptOptions,
                    [FAILOVER_STATE]: tried,
                    [FAILOVER_ACCOUNT_REF]: candidate.ref,
                  }
                  const retryStream = ctx.llm.stream(retryOptions)
                  attempt = () => retryStream
                  attemptOptions = retryOptions
                  continue
                }
              }
            } else {
              const account = await switchPiAiAccount({ ledger: deps.ledger }, ctx, provider, tried, policy.maxHops, failure)
              if (account !== undefined) {
                const retryOptions = { ...attemptOptions, [FAILOVER_STATE]: tried }
                const retryStream = ctx.llm.stream(retryOptions)
                attempt = () => retryStream
                attemptOptions = retryOptions
                continue
              }
            }
          } catch (error) {
            // A failed switch (concurrent edit, Loader refusal, …) must surface as
            // the model error the caller expected, not as a plugin crash.
            warn(ctx, 'account switch failed, forwarding the model error', error)
          }
        }

        yield terminal
        return
      }
    })()
  }
}

export interface UsageStreamDeps {
  ledger: UsageLedger
  incrementInFlight(providerId: string, ref: string): any
  decrementInFlight(providerId: string, ref: string): any
}

/**
 * Create the innermost usage wrapper for one Host activation. It observes every
 * attempt — including the failure the outer loop is about to retry — and
 * attributes it to the account reference passed for that attempt.
 */
export function createUsageStream(deps: UsageStreamDeps): (provider: any, ref: string, next: () => AsyncIterable<any>, model?: string) => AsyncIterable<any> {
  return function usageStream(provider: any, ref: string, next: () => AsyncIterable<any>, model?: string): AsyncIterable<any> {
    return (async function* accounting() {
      const modelId = normalizeModelId(model)
      let tokenUsage: any
      let failure: any
      let completed = false
      deps.incrementInFlight(provider.id, ref)
      try {
        deps.ledger.recordAttempt(provider.id, ref, modelId)
        for await (const chunk of next()) {
          if (chunk !== null && typeof chunk === 'object') {
            if (chunk.type === 'usage' && chunk.usage !== undefined) tokenUsage = chunk.usage
            else if (chunk.type === 'finish') {
              if (chunk.reason?.kind === 'error') failure = chunk.reason.failure
              else completed = true
            }
          }
          yield chunk
        }
      } finally {
        // The failure wrapper breaks at the terminal chunk, which closes this
        // iterator: only a finally block can still account the attempt.
        try { deps.ledger.recordOutcome(provider.id, ref, tokenUsage, failure, completed, modelId) }
        finally { deps.decrementInFlight(provider.id, ref) }
      }
    })()
  }
}
