let hooks;
function installUsageHooks(value) {
  hooks = value;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (hooks === value) hooks = void 0;
  };
}
function uninstallUsageHooks(value) {
  if (arguments.length === 0 || hooks === value) hooks = void 0;
}
function usageAttempt(providerId, ref, model) {
  try {
    hooks?.attempt?.(providerId, ref, model);
  } catch {
  }
}
function usageOutcome(providerId, ref, outcome) {
  try {
    hooks?.outcome?.(providerId, ref, outcome);
  } catch {
  }
}
function normalizedTokenUsage(raw) {
  if (raw === null || typeof raw !== "object") return void 0;
  const num = (...keys) => {
    for (const key of keys) {
      const value = raw[key];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
    }
    return 0;
  };
  return {
    inputTokens: num("inputTokens", "input_tokens"),
    outputTokens: num("outputTokens", "output_tokens"),
    cacheReadTokens: num("cacheReadTokens", "cachedReadTokens", "cache_read_input_tokens", "cache_read_tokens"),
    cacheWriteTokens: num("cacheWriteTokens", "cachedWriteTokens", "cache_creation_input_tokens", "cache_write_tokens"),
    reasoningTokens: num("reasoningTokens", "reasoning_tokens", "thinkingTokens", "thinking_tokens", "thoughtTokens", "thought_tokens")
  };
}
export {
  installUsageHooks,
  normalizedTokenUsage,
  uninstallUsageHooks,
  usageAttempt,
  usageOutcome
};
