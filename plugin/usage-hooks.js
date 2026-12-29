/**
 * Process-local hooks from the Agent Provider entry points into the usage
 * ledger owned by index.js. Agent providers and the ledger live in separate
 * Cordis entries, so a module bridge keeps their lifetimes independent.
 */
let hooks

export function installUsageHooks(value) {
  hooks = value
}

export function usageAttempt(providerId, ref, model) {
  try { hooks?.attempt?.(providerId, ref, model) } catch {}
}

export function usageOutcome(providerId, ref, outcome) {
  try { hooks?.outcome?.(providerId, ref, outcome) } catch {}
}

/** Read both snake_case (headless JSON) and camelCase (usage events) token counts. */
export function normalizedTokenUsage(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  const num = (...keys) => {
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
