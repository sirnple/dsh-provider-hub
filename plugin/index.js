import {
  hasLegacyCompactionFields,
  installCompaction,
  MAX_PROVIDER_OVERRIDES,
  normalizeCompaction,
  normalizeExternalAgentOverrideEnabled
} from "./compaction.js";
import {
  MAX_AGENT_PROVIDER_OVERRIDES,
  bindExternalCompactionPolicy,
  normalizeAgentProviderOverrides,
  notifyExternalCompactionChanged,
  scheduleOutsideHotReload
} from "./external-compaction.js";
import {
  CHATGPT_PROVIDER,
  CHATGPT_REF,
  bindChatGptAdapter,
  chatgptAccountIdentity,
  chatgptBillingFromBundle,
  clearChatGptTokens,
  createChatGptAdapter,
  ensureChatGptTokens,
  pollChatGptDevice,
  probeChatGpt,
  queryChatGptUsage,
  readChatGptTokens,
  startChatGptDevice
} from "./chatgpt.js";
import { openSystemBrowser } from "./browser-open.js";
import { checkAccountInUse, decrementInFlight, incrementInFlight } from "./account-leases.js";
import { selectBalancedAccount, setSessionBinding } from "./account-balancer.js";
import { loadStore as loadGrokUsageStore } from "./agent-accounts.js";
import {
  GOOGLE_AGENT_PROVIDER,
  listGoogleUsageAccounts,
  projectGoogleAcp,
  queryGoogleUsage,
  refreshGoogleSystemIdentity
} from "./google-agent.js";
import {
  EXTERNAL_AGENT_IDS,
  listExternalAgentUsageProviders
} from "./external-agents.js";
import { installUsageHooks } from "./usage-hooks.js";
import { dispatchAcpUsageEvent, drainUsageEvents } from "./usage-spool.js";
import { installHandoffTitles } from "./handoff-title.js";
import { installHandoffPermissions } from "./handoff-permissions.js";
import { createUsageLedger } from "./lib/usage/ledger.js";
import { createBalanceProbeService, balanceKindFor } from "./lib/usage/balance-probes.js";
import { createUsageProviderCatalog } from "./lib/usage/providers.js";
import { buildUsageSnapshotLive } from "./lib/usage/snapshot.js";
import {
  optionalService,
  warn,
  messageOf,
  configuredProviders,
  failoverPolicy,
  balancedOAuthRef,
  retireModelProviderEntries
} from "./lib/routing/config.js";
import { createConfigSchema } from "./lib/routing/schema.js";
import { createRouteReconciler } from "./lib/routing/reconcile.js";
import { registerProviderHubRoutes } from "./lib/routing/http.js";
import {
  FAILOVER_STATE,
  FAILOVER_ACCOUNT_REF,
  createFailoverStream,
  createUsageStream
} from "./lib/routing/failover.js";
const name = "providerAccounts";
const RETIRED_MODEL_PROVIDERS = Object.freeze(["grok-build", "antigravity-acp", "gemini-oauth"]);
const Config = createConfigSchema(MAX_PROVIDER_OVERRIDES, MAX_AGENT_PROVIDER_OVERRIDES);
import { CANONICAL_PROVIDER_NAMES, activeAccount, currentRouteProfile, modelLimitsFromInfo } from "./lib/routing/config.js";
import { MAX_MODELS_PER_ACCOUNT, normalizeModelId } from "./lib/usage/ledger.js";
import { retireModelProviderEntries as retireModelProviderEntries2 } from "./lib/routing/config.js";
const USAGE_FLUSH_MS = 1e4;
const ACP_USAGE_POLL_MS = 3e3;
async function migrateLegacyCompactionPolicy(ctx) {
  const editor = optionalService(ctx, "configEditor");
  if (typeof editor?.edit !== "function" || typeof editor.entries !== "function") return false;
  const entry = editor.entries().find((row) => (row?.options?.id === "provider-accounts" || row?.options?.id === "include:provider-accounts") && row?.options?.config?.compaction !== null && typeof row?.options?.config?.compaction === "object");
  if (!entry || !hasLegacyCompactionFields(entry.options.config.compaction)) return false;
  let migrated = false;
  await editor.edit(entry, (current) => {
    const raw = current?.compaction;
    if (!hasLegacyCompactionFields(raw)) return current;
    const policy = normalizeCompaction(raw);
    migrated = true;
    return {
      ...current,
      compaction: {
        configured: raw.configured === true,
        thresholdPercent: policy.thresholdPercent,
        providerOverrides: policy.providerOverrides,
        agentProviderOverrideEnabled: normalizeExternalAgentOverrideEnabled(raw.agentProviderOverrideEnabled),
        agentProviderOverrides: normalizeAgentProviderOverrides(raw.agentProviderOverrides)
      }
    };
  });
  return migrated;
}
function apply(ctx, config) {
  bindExternalCompactionPolicy(config.compaction);
  ctx.on("loader/volatile-update", (paths) => {
    if (Array.isArray(paths) && paths.some((path) => Array.isArray(path) && path[0] === "compaction")) {
      notifyExternalCompactionChanged();
    }
  });
  installHandoffTitles(ctx, (message, error) => warn(ctx, message, error));
  installHandoffPermissions(ctx, (message, error) => warn(ctx, message, error));
  const ledger = createUsageLedger();
  const providerCatalog = createUsageProviderCatalog({
    configuredProviders,
    listGoogleUsageAccounts,
    loadGrokUsageStore,
    listExternalAgentUsageProviders,
    googleAgentProvider: GOOGLE_AGENT_PROVIDER
  });
  const reconciler = createRouteReconciler({ ledger, configuredProviders, chatgptProvider: CHATGPT_PROVIDER });
  const balanceService = createBalanceProbeService({
    ledger,
    configuredProviders,
    usageProviders: providerCatalog.usageProviders,
    currentRef: reconciler.currentRef,
    optionalService,
    warn,
    messageOf,
    queryChatGptUsage,
    queryGoogleUsage,
    chatgptProvider: CHATGPT_PROVIDER,
    googleAgentProvider: GOOGLE_AGENT_PROVIDER,
    externalAgentIds: EXTERNAL_AGENT_IDS
  });
  const snapshotDeps = {
    ledger,
    configuredProviders,
    usageProviders: providerCatalog.usageProviders,
    currentRef: reconciler.currentRef,
    balanceKindFor,
    drainAcpEvents: () => ledger.drainAcpEvents(drainUsageEvents, dispatchAcpUsageEvent),
    refreshGoogleSystemIdentity,
    readChatGptTokens,
    chatgptAccountIdentity
  };
  const usageSnapshotLive = () => buildUsageSnapshotLive(ctx, config, snapshotDeps);
  const chatgptAccountRef = (sessionId, options) => {
    const override = options?.[FAILOVER_ACCOUNT_REF];
    if (typeof override === "string" && override.length > 0) return override;
    return balancedOAuthRef(config, CHATGPT_PROVIDER, CHATGPT_REF, sessionId, { selectBalancedAccount });
  };
  const disposeUsageHooks = installUsageHooks({
    attempt: (providerId, ref, model) => ledger.recordAttempt(providerId, ref, model),
    outcome: (providerId, ref, outcome) => ledger.recordOutcome(
      providerId,
      ref,
      outcome?.usage ?? null,
      outcome?.failure ?? null,
      outcome?.completed === true,
      outcome?.model
    )
  });
  if (typeof ctx.effect === "function") ctx.effect(() => disposeUsageHooks, "provider-accounts: usage hooks");
  const providers = configuredProviders(config);
  const accountCount = providers.reduce((total, provider) => total + (Array.isArray(provider.accounts) ? provider.accounts.length : 0), 0);
  ctx.logger?.info?.(
    `provider-accounts: ${providers.length} provider(s), ${accountCount} account(s); automatic failover ${failoverPolicy(config).enabled ? "enabled" : "disabled"}`
  );
  ctx.inject(["configEditor"], (child) => {
    let timer;
    let attempts = 0;
    let disposed = false;
    const attempt = () => {
      timer = scheduleOutsideHotReload(child, async () => {
        if (disposed) return;
        try {
          if (await migrateLegacyCompactionPolicy(child)) return;
          await retireModelProviderEntries(child);
          await projectGoogleAcp(child, void 0, config.compaction);
        } catch (error) {
          if (!disposed && /HMR transactions cannot be nested/i.test(String(error?.message ?? error)) && attempts < 20) {
            attempts += 1;
            attempt();
            return;
          }
          warn(ctx, "retired model provider settings cleanup failed", error);
        }
      }, attempts === 0 ? 250 : 1e3);
    };
    attempt();
    child.effect(() => () => {
      disposed = true;
      clearTimeout(timer);
    }, "provider-accounts: retired model settings cleanup");
  });
  ctx.effect(() => installCompaction(ctx, config, (message, error) => {
    warn(ctx, `automatic compaction thresholds: ${message}`, error);
  }), "provider-accounts: automatic compaction thresholds");
  ledger.load();
  ledger.drainAcpEvents(drainUsageEvents, dispatchAcpUsageEvent);
  ctx.effect(() => {
    const timer = setInterval(() => {
      if (ledger.drainAcpEvents(drainUsageEvents, dispatchAcpUsageEvent) > 0) ledger.save();
    }, ACP_USAGE_POLL_MS);
    timer.unref?.();
    return () => {
      clearInterval(timer);
      ledger.save();
    };
  }, "provider-accounts: ACP usage inbox");
  ctx.effect(() => {
    const timer = setInterval(() => ledger.save(), USAGE_FLUSH_MS);
    timer.unref?.();
    return () => {
      clearInterval(timer);
      ledger.save();
    };
  }, "provider-accounts: usage ledger flush");
  let reconcileTimer = null;
  let reconcileRunning = false;
  const runReconcile = () => {
    if (reconcileRunning) {
      reconcileTimer = setTimeout(runReconcile, 200);
      return;
    }
    reconcileRunning = true;
    void reconciler.ensureManagedRoutes(ctx, config).catch((error) => warn(ctx, "route repair failed", error)).finally(() => {
      reconcileRunning = false;
    });
  };
  const scheduleReconcile = () => {
    if (reconcileTimer !== null) return;
    reconcileTimer = setTimeout(() => {
      reconcileTimer = null;
      runReconcile();
    }, 150);
  };
  ctx.effect(() => () => {
    if (reconcileTimer !== null) clearTimeout(reconcileTimer);
    reconcileTimer = null;
  }, "provider-accounts: route repair timer");
  ctx.effect(() => {
    try {
      return ctx.llm.registerAdapter([CHATGPT_PROVIDER], bindChatGptAdapter(createChatGptAdapter(), ctx, chatgptAccountRef));
    } catch (error) {
      warn(ctx, "chatgpt adapter registration failed", error);
      return () => {
      };
    }
  }, "provider-accounts: chatgpt adapter");
  registerProviderHubRoutes({
    ctx,
    config,
    ledger,
    balanceService,
    usageSnapshotLive,
    startChatGptDevice,
    openSystemBrowser,
    pollChatGptDevice,
    readChatGptTokens,
    ensureChatGptTokens,
    chatgptBillingFromBundle,
    chatgptAccountIdentity,
    probeChatGpt,
    clearChatGptTokens,
    checkAccountInUse,
    chatgptProvider: CHATGPT_PROVIDER,
    chatgptRef: CHATGPT_REF
  });
  ctx.on("llm/adapters-updated", scheduleReconcile);
  ctx.on("loader/volatile-update", scheduleReconcile);
  scheduleReconcile();
  ctx.inject(["settings"], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
  const failoverStream = createFailoverStream({
    ledger,
    config,
    selectBalancedAccount,
    setSessionBinding,
    chatgptProvider: CHATGPT_PROVIDER,
    chatgptRef: CHATGPT_REF
  });
  const usageStream = createUsageStream({ ledger, incrementInFlight, decrementInFlight });
  ctx.on("llm/stream", (options, next) => {
    try {
      if (options?.[FAILOVER_STATE] !== void 0) return next();
      const providerId = options?.provider;
      if (typeof providerId !== "string" || providerId.length === 0) return next();
      const provider = configuredProviders(config).find((candidate) => candidate.id === providerId);
      if (provider === void 0) return next();
      const accounts = Array.isArray(provider.accounts) ? provider.accounts : [];
      if (accounts.length < 2) return next();
      const policy = failoverPolicy(config);
      if (!policy.enabled) return next();
      return failoverStream(ctx, provider, policy, options, next);
    } catch (error) {
      warn(ctx, "failover setup failed, forwarding the request untouched", error);
      return next();
    }
  });
  ctx.on("llm/stream", (options, next) => {
    try {
      const providerId = options?.provider;
      if (typeof providerId !== "string" || providerId.length === 0) return next();
      const provider = configuredProviders(config).find((candidate) => candidate.id === providerId);
      if (provider === void 0) return next();
      let ref;
      if (providerId === CHATGPT_PROVIDER) {
        const override = options?.[FAILOVER_ACCOUNT_REF];
        ref = typeof override === "string" && override.length > 0 ? override : balancedOAuthRef(config, CHATGPT_PROVIDER, CHATGPT_REF, options?.sessionId, { selectBalancedAccount });
      } else {
        ref = reconciler.currentRef(ctx, provider);
      }
      if (typeof ref !== "string" || ref.length === 0) return next();
      return usageStream(provider, ref, next, options?.model);
    } catch (error) {
      warn(ctx, "usage accounting failed, forwarding the request untouched", error);
      return next();
    }
  });
}
const inject = ["llm"];
export {
  CANONICAL_PROVIDER_NAMES,
  Config,
  MAX_MODELS_PER_ACCOUNT,
  RETIRED_MODEL_PROVIDERS,
  activeAccount,
  apply,
  currentRouteProfile,
  inject,
  modelLimitsFromInfo,
  name,
  normalizeModelId,
  retireModelProviderEntries2 as retireModelProviderEntries
};
