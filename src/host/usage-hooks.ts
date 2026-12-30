/**
 * Process-local hooks from the Agent Provider entry points into the usage
 * ledger owned by index.js. Agent providers and the ledger live in separate
 * Cordis entries, so a module bridge keeps their lifetimes independent.
 */
let hooks: any

/**
 * Install the process-local usage hooks and return an idempotent disposer.
 * The disposer only clears the module-level reference while it still points at
 * this value, so a stale disposer can never detach a newer installation.
 */
export function installUsageHooks(value: any) {
  hooks = value
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    if (hooks === value) hooks = undefined
  }
}

/** Clear the installed hooks; with an argument only when it is the current value. */
export function uninstallUsageHooks(value: any) {
  if (arguments.length === 0 || hooks === value) hooks = undefined
}

export function usageAttempt(providerId: any, ref: any, model: any) {
  try { hooks?.attempt?.(providerId, ref, model) } catch {}
}

export function usageOutcome(providerId: any, ref: any, outcome: any) {
  try { hooks?.outcome?.(providerId, ref, outcome) } catch {}
}

/** Read both snake_case (headless JSON) and camelCase (usage events) token counts. */
export function normalizedTokenUsage(raw: any) {
  if (raw === null || typeof raw !== 'object') return undefined
  const num = (...keys: any) => {
    for (const key of keys) {
      const value = raw[key]
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
    }
    return 0
  }
  return {
    inputTokens: num('inputTokens', 'input_tokens'),
    outputTokens: num('outputTokens', 'output_tokens'),
    cacheReadTokens: num('cacheReadTokens', 'cachedReadTokens', 'cache_read_input_tokens', 'cache_read_tokens'),
    cacheWriteTokens: num('cacheWriteTokens', 'cachedWriteTokens', 'cache_creation_input_tokens', 'cache_write_tokens'),
    reasoningTokens: num('reasoningTokens', 'reasoning_tokens', 'thinkingTokens', 'thinking_tokens', 'thoughtTokens', 'thought_tokens'),
  }
}
