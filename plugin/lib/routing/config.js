const PI_AI_ENTRY_ID = "llm-pi-ai";
const DEFAULT_FAILOVER = Object.freeze({
  enabled: true,
  codes: Object.freeze(["QUOTA", "AUTH", "INVALID_CREDENTIAL", "MISSING_CREDENTIAL"]),
  maxHops: 2
});
const RETIRED_MODEL_PROVIDERS = Object.freeze(["grok-build", "antigravity-acp", "gemini-oauth"]);
const CANONICAL_PROVIDER_NAMES = Object.freeze({ google: "Gemini API", chatgpt: "ChatGPT Subscription" });
function liveValue(value, fallback) {
  let resolved = value;
  if (resolved !== null && typeof resolved === "object" && typeof resolved.get === "function") {
    try {
      resolved = resolved.get();
    } catch {
      return fallback;
    }
  }
  return resolved === void 0 || resolved === null ? fallback : resolved;
}
function optionalService(ctx, serviceName) {
  try {
    return ctx.get(serviceName);
  } catch {
    return void 0;
  }
}
function warn(ctx, message, error) {
  try {
    const detail = error instanceof Error ? error.message : String(error);
    ctx.logger?.warn?.(`provider-accounts: ${message}: ${detail}`);
  } catch {
  }
}
function messageOf(error) {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return "unknown error";
  }
}
function configuredProviders(config) {
  const value = liveValue(config?.providers, []);
  if (!Array.isArray(value)) return [];
  return value.filter((provider) => typeof provider?.id === "string" && provider.id.length > 0 && !RETIRED_MODEL_PROVIDERS.includes(provider.id));
}
function activeAccount(provider) {
  return Array.isArray(provider?.accounts) ? provider.accounts[0] : void 0;
}
function currentRouteProfile(config, provider) {
  const id = typeof provider === "string" ? provider : provider?.id;
  if (typeof id !== "string" || id.length === 0) return void 0;
  const table = liveValue(config?.providers, void 0);
  if (table === null || typeof table !== "object") return void 0;
  return table[id];
}
function failoverPolicy(config) {
  const value = liveValue(config?.failover, DEFAULT_FAILOVER);
  const enabled = typeof value?.enabled === "boolean" ? value.enabled : DEFAULT_FAILOVER.enabled;
  const rawCodes = Array.isArray(value?.codes) ? value.codes : DEFAULT_FAILOVER.codes;
  const codes = new Set(rawCodes.filter((code) => typeof code === "string" && code.length > 0));
  const hops = value?.maxHops;
  const maxHops = typeof hops === "number" && Number.isFinite(hops) && hops >= 0 ? Math.floor(hops) : DEFAULT_FAILOVER.maxHops;
  return { enabled, codes, maxHops };
}
function piAiEntry(ctx) {
  const editor = optionalService(ctx, "configEditor");
  if (typeof editor?.entries !== "function") return void 0;
  try {
    return editor.entries().find((row) => row?.options?.id === PI_AI_ENTRY_ID);
  } catch {
    return void 0;
  }
}
function balancedOAuthRef(config, providerId, fallback, sessionId, options = {}) {
  if (typeof options.overrideRef === "string" && options.overrideRef.length > 0) return options.overrideRef;
  const provider = configuredProviders(config).find((candidate) => candidate.id === providerId);
  const accounts = Array.isArray(provider?.accounts) ? provider.accounts.filter((account) => typeof account?.ref === "string" && account.ref.length > 0) : [];
  const first = activeAccount(provider);
  const firstRef = typeof first?.ref === "string" && first.ref.length > 0 ? first.ref : accounts[0]?.ref ?? fallback;
  if (accounts.length === 0) return fallback;
  const hasSession = typeof sessionId === "string" && sessionId.trim().length > 0 || typeof sessionId === "number";
  const loadBalance = liveValue(provider?.loadBalance, false) === true;
  if (!loadBalance || !hasSession || accounts.length < 2) return firstRef;
  if (typeof options.selectBalancedAccount !== "function") return firstRef;
  try {
    const selection = options.selectBalancedAccount({
      providerId,
      accounts,
      activeId: first?.id ?? accounts[0]?.id,
      loadBalance: true,
      sessionId,
      excludeIds: options.excludeIds,
      env: process.env
    });
    const ref = selection?.account?.ref;
    const selectedId = selection?.account?.id;
    if (typeof ref === "string" && ref.length > 0) {
      const excluded = options.excludeIds;
      if (excluded !== void 0) {
        const skip = /* @__PURE__ */ new Set();
        if (typeof excluded === "string" || typeof excluded === "number") skip.add(String(excluded));
        else for (const id of excluded) skip.add(String(id));
        if (skip.has(String(selectedId)) || skip.has(ref)) return firstRef;
      }
      return ref;
    }
    return firstRef;
  } catch {
    return firstRef;
  }
}
const duplicateMessage = (display) => `\u8D26\u53F7\u300C${display}\u300D\u5DF2\u6DFB\u52A0\u8FC7\uFF0C\u65E0\u9700\u91CD\u590D\u6DFB\u52A0\u3002\u5982\u9700\u6DFB\u52A0\u5176\u4ED6\u8D26\u53F7\uFF0C\u8BF7\u5728\u6D4F\u89C8\u5668\u5207\u6362\u8D26\u53F7\u540E\u91CD\u8BD5\u3002`;
async function findDuplicateOAuthAccount(ctx, config, providerId, targetRef, identity, readTokensFn) {
  const provider = configuredProviders(config).find((candidate) => candidate.id === providerId);
  const accounts = Array.isArray(provider?.accounts) ? provider.accounts : [];
  const targetUserId = typeof identity?.userId === "string" ? identity.userId.trim() : "";
  const targetEmail = typeof identity?.email === "string" ? identity.email.trim().toLowerCase() : "";
  if (!targetUserId && !targetEmail) return void 0;
  for (const account of accounts) {
    const otherRef = typeof account?.ref === "string" ? account.ref : "";
    if (!otherRef || otherRef === targetRef) continue;
    let existing;
    try {
      existing = await readTokensFn(ctx, otherRef);
    } catch {
      continue;
    }
    if (!existing || typeof existing !== "object") continue;
    const existingUserId = typeof existing.userId === "string" ? existing.userId.trim() : "";
    const existingEmail = typeof existing.email === "string" ? existing.email.trim().toLowerCase() : "";
    const sameUser = targetUserId.length > 0 && existingUserId.length > 0 && targetUserId === existingUserId;
    const sameEmail = targetEmail.length > 0 && existingEmail.length > 0 && targetEmail === existingEmail;
    if (!sameUser && !sameEmail) continue;
    return {
      ref: otherRef,
      label: account.label || existing.email || otherRef,
      email: existing.email || ""
    };
  }
  return void 0;
}
function modelLimitsFromInfo(provider, model, info) {
  const contextWindow = info?.context?.contextWindow;
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) return void 0;
  const reportedOutput = info?.defaultMaxTokens;
  const reservedOutputTokens = Number.isSafeInteger(reportedOutput) && reportedOutput > 0 ? Math.min(reportedOutput, contextWindow) : 0;
  return {
    provider,
    model,
    contextWindow,
    reservedOutputTokens,
    inputCapacityTokens: Math.max(0, contextWindow - reservedOutputTokens)
  };
}
async function retireModelProviderEntries(ctx) {
  const editor = optionalService(ctx, "configEditor");
  if (typeof editor?.edit !== "function" || typeof editor?.entries !== "function") return 0;
  const rows = editor.entries();
  const findRow = (id) => rows.find((row) => row?.options?.id === id || row?.options?.id === `include:${id}`);
  const entry = findRow("provider-accounts");
  let removed = 0;
  const ownProviders = liveValue(entry?.options?.config?.providers, []);
  if (entry !== void 0 && Array.isArray(ownProviders) && ownProviders.some((provider) => RETIRED_MODEL_PROVIDERS.includes(provider?.id))) {
    await editor.edit(entry, (current) => {
      const list = Array.isArray(current?.providers) ? current.providers : [];
      const kept = list.filter((provider) => !RETIRED_MODEL_PROVIDERS.includes(provider?.id)).map((provider) => CANONICAL_PROVIDER_NAMES[provider?.id] && provider.name !== CANONICAL_PROVIDER_NAMES[provider.id] ? { ...provider, name: CANONICAL_PROVIDER_NAMES[provider.id] } : provider);
      removed = list.length - kept.length;
      return removed === 0 ? current : { ...current, providers: kept };
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  let renamed = 0;
  const llmRow = findRow("llm-pi-ai");
  const llmProviders = liveValue(llmRow?.options?.config?.providers, {});
  if (llmRow !== void 0 && llmProviders !== null && typeof llmProviders === "object" && Object.entries(CANONICAL_PROVIDER_NAMES).some(([id, name]) => llmProviders[id] !== void 0 && llmProviders[id]?.displayName !== name)) {
    await editor.edit(llmRow, (current) => {
      const providers = { ...current?.providers ?? {} };
      for (const [id, name] of Object.entries(CANONICAL_PROVIDER_NAMES)) {
        const provider = providers[id];
        if (provider !== void 0 && typeof provider === "object" && provider.displayName !== name) {
          providers[id] = { ...provider, displayName: name };
          renamed += 1;
        }
      }
      return { ...current, providers };
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const latestEntry = findRow("provider-accounts");
  const latestOwn = liveValue(latestEntry?.options?.config?.providers, []);
  if (latestEntry !== void 0 && Array.isArray(latestOwn) && latestOwn.some((provider) => CANONICAL_PROVIDER_NAMES[provider?.id] && provider.name !== CANONICAL_PROVIDER_NAMES[provider.id])) {
    await editor.edit(latestEntry, (current) => {
      const providers = (Array.isArray(current?.providers) ? current.providers : []).map((provider) => {
        const name = CANONICAL_PROVIDER_NAMES[provider?.id];
        if (!name || provider.name === name) return provider;
        renamed += 1;
        return { ...provider, name };
      });
      return { ...current, providers };
    });
  }
  if (renamed > 0) ctx.logger?.info?.(`provider-accounts: normalized ${renamed} persisted provider display name(s)`);
  let selectorCleaned = 0;
  const selector = findRow("subagent-model-selection-settings");
  const selectorConfig = selector?.options?.config;
  const hasRetiredChoice = Array.isArray(selectorConfig?.allowedModels) && selectorConfig.allowedModels.some((choice) => RETIRED_MODEL_PROVIDERS.includes(choice?.provider));
  if (selector !== void 0 && (hasRetiredChoice || RETIRED_MODEL_PROVIDERS.includes(selectorConfig?.defaultModel?.provider))) {
    await editor.edit(selector, (current) => {
      const allowed = Array.isArray(current?.allowedModels) ? current.allowedModels : [];
      const kept = allowed.filter((choice) => !RETIRED_MODEL_PROVIDERS.includes(choice?.provider));
      const oldDefault = current?.defaultModel;
      const defaultModel = RETIRED_MODEL_PROVIDERS.includes(oldDefault?.provider) ? kept[0] : oldDefault;
      selectorCleaned = allowed.length - kept.length;
      return selectorCleaned === 0 && defaultModel === oldDefault ? current : { ...current, allowedModels: kept, ...defaultModel === void 0 ? {} : { defaultModel } };
    });
  }
  const total = removed + selectorCleaned;
  if (total > 0) ctx.logger?.info?.(`provider-accounts: retired ${total} model reference(s) from settings; stored credentials and historical usage were kept`);
  return total;
}
export {
  CANONICAL_PROVIDER_NAMES,
  DEFAULT_FAILOVER,
  PI_AI_ENTRY_ID,
  RETIRED_MODEL_PROVIDERS,
  activeAccount,
  balancedOAuthRef,
  configuredProviders,
  currentRouteProfile,
  duplicateMessage,
  failoverPolicy,
  findDuplicateOAuthAccount,
  liveValue,
  messageOf,
  modelLimitsFromInfo,
  optionalService,
  piAiEntry,
  retireModelProviderEntries,
  warn
};
