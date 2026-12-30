import { normalizeModelId } from "../usage/ledger.js";
import {
  PI_AI_ENTRY_ID,
  activeAccount,
  balancedOAuthRef,
  currentRouteProfile,
  liveValue,
  optionalService,
  warn
} from "./config.js";
const FAILOVER_STATE = Symbol("provider-accounts/failover");
const FAILOVER_ACCOUNT_REF = Symbol("provider-accounts/failover-account-ref");
const CONTENT_CHUNKS = /* @__PURE__ */ new Set([
  "block-start",
  "text-delta",
  "reasoning-delta",
  "tool-call-delta",
  "block-end"
]);
function isRetryableFinish(chunk, policy) {
  if (chunk?.type !== "finish" || chunk.reason?.kind !== "error") return false;
  const code = chunk.reason.failure?.code;
  return typeof code === "string" && policy.codes.has(code);
}
async function switchPiAiAccount(deps, ctx, provider, tried, maxHops, failure) {
  const accounts = (Array.isArray(provider?.accounts) ? provider.accounts : []).filter((account) => typeof account?.ref === "string" && account.ref.length > 0);
  if (accounts.length < 2) return void 0;
  const editor = optionalService(ctx, "configEditor");
  if (typeof editor?.edit !== "function" || typeof editor?.entries !== "function") return void 0;
  const entry = editor.entries().find((row) => row?.options?.id === PI_AI_ENTRY_ID);
  if (entry === void 0) return void 0;
  const route = currentRouteProfile(entry.options?.config, provider);
  const currentRef = typeof route?.apiKeyEnv === "string" && route.apiKeyEnv.length > 0 ? route.apiKeyEnv : accounts[0].ref;
  tried.add(currentRef);
  if (tried.size > maxHops) return void 0;
  const start = accounts.findIndex((account) => account.ref === currentRef);
  let candidate;
  for (let step = 1; step <= accounts.length && candidate === void 0; step += 1) {
    const account = accounts[(start + step) % accounts.length];
    if (!tried.has(account.ref)) candidate = account;
  }
  if (candidate === void 0) return void 0;
  await editor.edit(entry, (current) => {
    const providers = current !== null && typeof current === "object" && current.providers !== null && typeof current.providers === "object" ? current.providers : {};
    const profile = providers[provider.id] !== null && typeof providers[provider.id] === "object" ? providers[provider.id] : {};
    return { ...current, providers: { ...providers, [provider.id]: { ...profile, apiKeyEnv: candidate.ref } } };
  });
  deps.ledger.recordSwitch(provider.id, currentRef, candidate.ref, failure);
  return candidate;
}
function selectNextChatGptAccount(deps, provider, tried, currentRef, options) {
  const accounts = (Array.isArray(provider?.accounts) ? provider.accounts : []).filter((account) => typeof account?.ref === "string" && account.ref.length > 0);
  const hasSession = typeof options?.sessionId === "string" && options.sessionId.trim().length > 0 || typeof options?.sessionId === "number";
  const loadBalance = liveValue(provider?.loadBalance, false) === true;
  let candidate;
  if (loadBalance && hasSession && typeof deps.selectBalancedAccount === "function") {
    try {
      const excludeIds = accounts.filter((account) => tried.has(account.ref)).map((account) => account.id);
      const selection = deps.selectBalancedAccount({
        providerId: provider.id,
        accounts,
        activeId: activeAccount(provider)?.id ?? accounts[0]?.id,
        loadBalance: true,
        sessionId: options.sessionId,
        excludeIds,
        env: process.env
      });
      const selected = selection?.account;
      if (selected !== void 0 && selected !== null && typeof selected.ref === "string" && selected.ref.length > 0 && !tried.has(selected.ref)) {
        candidate = selected;
      }
    } catch {
      candidate = void 0;
    }
  }
  if (candidate === void 0) {
    const start = typeof currentRef === "string" ? accounts.findIndex((account) => account.ref === currentRef) : -1;
    for (let step = 1; step <= accounts.length; step += 1) {
      const account = accounts[(start + step) % accounts.length];
      if (!tried.has(account.ref)) {
        candidate = account;
        break;
      }
    }
  }
  if (candidate === void 0) return void 0;
  if (loadBalance && hasSession && typeof deps.setSessionBinding === "function") {
    try {
      deps.setSessionBinding(provider.id, options.sessionId, candidate.id);
    } catch {
    }
  }
  return candidate;
}
function createFailoverStream(deps) {
  const chatgptProvider = deps.chatgptProvider ?? "chatgpt";
  const chatgptRef = deps.chatgptRef ?? "CHATGPT_OAUTH";
  const resolveChatGptRef = (options) => {
    const override = options?.[FAILOVER_ACCOUNT_REF];
    if (typeof override === "string" && override.length > 0) return override;
    return balancedOAuthRef(deps.config, chatgptProvider, chatgptRef, options?.sessionId, {
      selectBalancedAccount: deps.selectBalancedAccount
    });
  };
  return function failoverStream(ctx, provider, policy, options, next) {
    return (async function* failover() {
      const carried = options?.[FAILOVER_STATE];
      const tried = carried instanceof Set ? carried : /* @__PURE__ */ new Set();
      let attempt = next;
      let attemptOptions = options;
      for (; ; ) {
        let emittedContent = false;
        let terminal;
        for await (const chunk of attempt()) {
          if (chunk !== null && typeof chunk === "object" && CONTENT_CHUNKS.has(chunk.type)) {
            emittedContent = true;
          }
          if (chunk?.type === "finish") {
            terminal = chunk;
            break;
          }
          yield chunk;
        }
        if (terminal === void 0) return;
        if (!emittedContent && options?.signal?.aborted !== true && isRetryableFinish(terminal, policy)) {
          try {
            const failure = terminal.reason?.failure;
            if (provider.id === chatgptProvider) {
              const current = resolveChatGptRef(attemptOptions);
              if (typeof current === "string" && current.length > 0) tried.add(current);
              if (tried.size <= policy.maxHops) {
                const candidate = selectNextChatGptAccount(deps, provider, tried, current, attemptOptions);
                if (candidate !== void 0) {
                  deps.ledger.recordSwitch(provider.id, current, candidate.ref, failure);
                  const retryOptions = {
                    ...attemptOptions,
                    [FAILOVER_STATE]: tried,
                    [FAILOVER_ACCOUNT_REF]: candidate.ref
                  };
                  const retryStream = ctx.llm.stream(retryOptions);
                  attempt = () => retryStream;
                  attemptOptions = retryOptions;
                  continue;
                }
              }
            } else {
              const account = await switchPiAiAccount({ ledger: deps.ledger }, ctx, provider, tried, policy.maxHops, failure);
              if (account !== void 0) {
                const retryOptions = { ...attemptOptions, [FAILOVER_STATE]: tried };
                const retryStream = ctx.llm.stream(retryOptions);
                attempt = () => retryStream;
                attemptOptions = retryOptions;
                continue;
              }
            }
          } catch (error) {
            warn(ctx, "account switch failed, forwarding the model error", error);
          }
        }
        yield terminal;
        return;
      }
    })();
  };
}
function createUsageStream(deps) {
  return function usageStream(provider, ref, next, model) {
    return (async function* accounting() {
      const modelId = normalizeModelId(model);
      let tokenUsage;
      let failure;
      let completed = false;
      deps.incrementInFlight(provider.id, ref);
      try {
        deps.ledger.recordAttempt(provider.id, ref, modelId);
        for await (const chunk of next()) {
          if (chunk !== null && typeof chunk === "object") {
            if (chunk.type === "usage" && chunk.usage !== void 0) tokenUsage = chunk.usage;
            else if (chunk.type === "finish") {
              if (chunk.reason?.kind === "error") failure = chunk.reason.failure;
              else completed = true;
            }
          }
          yield chunk;
        }
      } finally {
        try {
          deps.ledger.recordOutcome(provider.id, ref, tokenUsage, failure, completed, modelId);
        } finally {
          deps.decrementInFlight(provider.id, ref);
        }
      }
    })();
  };
}
export {
  CONTENT_CHUNKS,
  FAILOVER_ACCOUNT_REF,
  FAILOVER_STATE,
  createFailoverStream,
  createUsageStream,
  isRetryableFinish,
  selectNextChatGptAccount,
  switchPiAiAccount
};
