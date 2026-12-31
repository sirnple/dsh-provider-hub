/**
 * Host half of the `dsh-provider-hub` bundle — "提供商".
 *
 * This file is the assembly entry: it declares the plugin configuration, then
 * per Host activation instantiates the usage ledger, route reconciler and
 * balance probe service from `./lib/` and wires them into the Host surfaces.
 * Failover and accounting live in `./lib/routing/`, the ledger/probes/snapshot
 * in `./lib/usage/`, and the shared SSE parser in `./lib/llm/`.
 *
 * @module dsh-provider-hub
 */

import {
  hasLegacyCompactionFields,
  installCompaction,
  MAX_PROVIDER_OVERRIDES,
  normalizeCompaction,
  normalizeExternalAgentOverrideEnabled,
} from './compaction.js'
import {
  MAX_AGENT_PROVIDER_OVERRIDES,
  bindExternalCompactionPolicy,
  normalizeAgentProviderOverrides,
  notifyExternalCompactionChanged,
  scheduleOutsideHotReload,
} from './external-compaction.js'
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
  startChatGptDevice,
} from './chatgpt.js'
import { openSystemBrowser } from './browser-open.js'
import { checkAccountInUse, decrementInFlight, incrementInFlight } from './account-leases.js'
import { selectBalancedAccount, setSessionBinding } from './account-balancer.js'
import { loadStore as loadGrokUsageStore } from './agent-accounts.js'
import {
  GOOGLE_AGENT_PROVIDER,
  listGoogleUsageAccounts,
  projectGoogleAcp,
  queryGoogleUsage,
  refreshGoogleSystemIdentity,
} from './google-agent.js'
import {
  listExternalAgentUsageProviders,
} from './external-agents.js'
import { installUsageHooks } from './usage-hooks.js'
import { dispatchAcpUsageEvent, drainUsageEvents } from './usage-spool.js'
import { installHandoffTitles } from './handoff-title.js'
import { installHandoffPermissions } from './handoff-permissions.js'
import { createUsageLedger } from './lib/usage/ledger.js'
import { createBalanceProbeService, balanceKindFor } from './lib/usage/balance-probes.js'
import { createUsageProviderCatalog } from './lib/usage/providers.js'
import { buildUsageSnapshotLive } from './lib/usage/snapshot.js'
import {
  optionalService,
  warn,
  messageOf,
  configuredProviders,
  failoverPolicy,
  balancedOAuthRef,
  retireModelProviderEntries,
} from './lib/routing/config.js'
import { createConfigSchema } from './lib/routing/schema.js'
import { createRouteReconciler } from './lib/routing/reconcile.js'
import { registerProviderHubRoutes } from './lib/routing/http.js'
import {
  FAILOVER_STATE,
  FAILOVER_ACCOUNT_REF,
  createFailoverStream,
  createUsageStream,
} from './lib/routing/failover.js'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'providerAccounts'

/** Retired model providers migrated out of persisted settings. */
export const RETIRED_MODEL_PROVIDERS = Object.freeze(['grok-build', 'antigravity-acp', 'gemini-oauth'])

/** The Host's plugin configuration; the page reads and writes this namespace. */
export const Config = createConfigSchema(MAX_PROVIDER_OVERRIDES, MAX_AGENT_PROVIDER_OVERRIDES)

export { CANONICAL_PROVIDER_NAMES, activeAccount, currentRouteProfile, modelLimitsFromInfo } from './lib/routing/config.js'
export { MAX_MODELS_PER_ACCOUNT, normalizeModelId } from './lib/usage/ledger.js'
export { retireModelProviderEntries } from './lib/routing/config.js'

/** How often a dirty ledger is flushed to disk. */
const USAGE_FLUSH_MS = 10_000
const ACP_USAGE_POLL_MS = 3_000

/**
 * Rewrite a policy saved by the retired token/mode editor into the percentage-only shape.
 * Numeric budgets cannot be converted into percentages and are intentionally dropped.
 */
async function migrateLegacyCompactionPolicy(ctx: any) {
  const editor = optionalService(ctx, 'configEditor')
  if (typeof editor?.edit !== 'function' || typeof editor.entries !== 'function') return false
  const entry = editor.entries().find((row: any) =>
    (row?.options?.id === 'provider-accounts' || row?.options?.id === 'include:provider-accounts')
    && row?.options?.config?.compaction !== null
    && typeof row?.options?.config?.compaction === 'object')
  if (!entry || !hasLegacyCompactionFields(entry.options.config.compaction)) return false
  let migrated = false
  await editor.edit(entry, (current: any) => {
    const raw = current?.compaction
    if (!hasLegacyCompactionFields(raw)) return current
    const policy = normalizeCompaction(raw)
    migrated = true
    return {
      ...current,
      compaction: {
        configured: raw.configured === true,
        thresholdPercent: policy.thresholdPercent,
        providerOverrides: policy.providerOverrides,
        agentProviderOverrideEnabled: normalizeExternalAgentOverrideEnabled(raw.agentProviderOverrideEnabled),
        agentProviderOverrides: normalizeAgentProviderOverrides(raw.agentProviderOverrides),
      },
    }
  })
  return migrated
}

/**
 * Plugin entry point.
 *
 * Every configuration read happens per request through the volatile
 * references, so page edits and the failover toggle take effect without
 * reloading the plugin.
 *
 * @param {object} ctx - plugin context.
 * @param {object} config - validated {@link Config} value holding volatile references.
 */
export function apply(ctx: any, config: any) {
  bindExternalCompactionPolicy(config.compaction)
  ctx.on('loader/volatile-update', (paths: any) => {
    if (Array.isArray(paths) && paths.some((path: any) => Array.isArray(path) && path[0] === 'compaction')) {
      notifyExternalCompactionChanged()
    }
  })
  installHandoffTitles(ctx, (message: any, error: any) => warn(ctx, message, error))
  installHandoffPermissions(ctx, (message: any, error: any) => warn(ctx, message, error))

  // Per-activation state: ledger, route reconciler and balance probe service.
  const ledger = createUsageLedger()
  const providerCatalog = createUsageProviderCatalog({
    configuredProviders,
    listGoogleUsageAccounts,
    loadGrokUsageStore,
    listExternalAgentUsageProviders,
    googleAgentProvider: GOOGLE_AGENT_PROVIDER,
  })
  const reconciler = createRouteReconciler({ ledger, configuredProviders, chatgptProvider: CHATGPT_PROVIDER })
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
  })
  const snapshotDeps = {
    ledger,
    configuredProviders,
    usageProviders: providerCatalog.usageProviders,
    currentRef: reconciler.currentRef,
    balanceKindFor,
    drainAcpEvents: () => ledger.drainAcpEvents(drainUsageEvents, dispatchAcpUsageEvent),
    refreshGoogleSystemIdentity,
    readChatGptTokens,
    chatgptAccountIdentity,
  }
  const usageSnapshotLive = () => buildUsageSnapshotLive(ctx, config, snapshotDeps)
  const chatgptAccountRef = (sessionId: any, options: any) => {
    const override = options?.[FAILOVER_ACCOUNT_REF]
    if (typeof override === 'string' && override.length > 0) return override
    return balancedOAuthRef(config, CHATGPT_PROVIDER, CHATGPT_REF, sessionId, { selectBalancedAccount })
  }

  const disposeUsageHooks = installUsageHooks({
    attempt: (providerId: any, ref: any, model: any) => ledger.recordAttempt(providerId, ref, model),
    outcome: (providerId: any, ref: any, outcome: any) => ledger.recordOutcome(
      providerId, ref, outcome?.usage ?? null, outcome?.failure ?? null, outcome?.completed === true, outcome?.model,
    ),
  })
  // Release the module-level hooks when this plugin instance unloads so a
  // crashed/reloaded instance cannot keep forwarding into a stale ledger.
  if (typeof ctx.effect === 'function') ctx.effect(() => disposeUsageHooks, 'provider-accounts: usage hooks')
  const providers = configuredProviders(config)
  const accountCount = providers.reduce((total: any, provider: any) => total + (Array.isArray(provider.accounts) ? provider.accounts.length : 0), 0)
  ctx.logger?.info?.(
    `provider-accounts: ${providers.length} provider(s), ${accountCount} account(s); `
    + `automatic failover ${failoverPolicy(config).enabled ? 'enabled' : 'disabled'}`,
  )

  ctx.inject(['configEditor'], (child: any) => {
    let timer: any
    let attempts = 0
    let disposed = false
    const attempt = () => {
      timer = scheduleOutsideHotReload(child, async () => {
        if (disposed) return
        try {
          if (await migrateLegacyCompactionPolicy(child)) return
          await retireModelProviderEntries(child)
          await projectGoogleAcp(child, undefined, config.compaction)
        } catch (error: any) {
          if (!disposed && /HMR transactions cannot be nested/i.test(String(error?.message ?? error)) && attempts < 20) {
            attempts += 1
            attempt()
            return
          }
          warn(ctx, 'retired model provider settings cleanup failed', error)
        }
      }, attempts === 0 ? 250 : 1000)
    }
    attempt()
    child.effect(() => () => {
      disposed = true
      clearTimeout(timer)
    }, 'provider-accounts: retired model settings cleanup')
  })

  ctx.effect(() => installCompaction(ctx, config, (message: any, error: any) => {
    warn(ctx, `automatic compaction thresholds: ${message}`, error)
  }), 'provider-accounts: automatic compaction thresholds')

  ledger.load()
  if (ledger.purgeUnsupportedBalances((kind) => balanceService.hasAdapter(kind)) > 0) ledger.save()
  ledger.drainAcpEvents(drainUsageEvents, dispatchAcpUsageEvent)
  ctx.effect(() => {
    const timer = setInterval(() => {
      if (ledger.drainAcpEvents(drainUsageEvents, dispatchAcpUsageEvent) > 0) ledger.save()
    }, ACP_USAGE_POLL_MS)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      ledger.save()
    }
  }, 'provider-accounts: ACP usage inbox')
  ctx.effect(() => {
    const timer = setInterval(() => ledger.save(), USAGE_FLUSH_MS)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      ledger.save()
    }
  }, 'provider-accounts: usage ledger flush')

  // Self-healing routes: the page owns the provider list, so the routes it names
  // must exist even if another surface removed one. Repairs are debounced and a
  // healthy route is left untouched, so the loop settles after one pass.
  let reconcileTimer: any = null
  let reconcileRunning = false
  const runReconcile = () => {
    if (reconcileRunning) {
      reconcileTimer = setTimeout(runReconcile, 200)
      return
    }
    reconcileRunning = true
    void reconciler.ensureManagedRoutes(ctx, config)
      .catch((error: any) => warn(ctx, 'route repair failed', error))
      .finally(() => { reconcileRunning = false })
  }
  const scheduleReconcile = () => {
    if (reconcileTimer !== null) return
    reconcileTimer = setTimeout(() => {
      reconcileTimer = null
      runReconcile()
    }, 150)
  }
  ctx.effect(() => () => {
    if (reconcileTimer !== null) clearTimeout(reconcileTimer)
    reconcileTimer = null
  }, 'provider-accounts: route repair timer')

  // Native ChatGPT subscription: OAuth device login and the Codex backend are
  // also owned by this plugin, so no llm-pi-ai route is created for it.
  ctx.effect(() => {
    try {
      return ctx.llm.registerAdapter([CHATGPT_PROVIDER], bindChatGptAdapter(createChatGptAdapter(), ctx, chatgptAccountRef))
    } catch (error: any) {
      warn(ctx, 'chatgpt adapter registration failed', error)
      return () => {}
    }
  }, 'provider-accounts: chatgpt adapter')

  // Ten exact Fetch routes: model limits + five ChatGPT OAuth routes, then the
  // usage read surface (usage, in-use, test, balance).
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
    chatgptRef: CHATGPT_REF,
  })

  ctx.on('llm/adapters-updated', scheduleReconcile)
  ctx.on('loader/volatile-update', scheduleReconcile)
  scheduleReconcile()

  // The page owns this namespace, so the generic generated form stays hidden.
  // `settings` is an optional service outside the desktop profile.
  ctx.inject(['settings'], (child: any) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  const failoverStream = createFailoverStream({
    ledger,
    config,
    selectBalancedAccount,
    setSessionBinding,
    chatgptProvider: CHATGPT_PROVIDER,
    chatgptRef: CHATGPT_REF,
  })
  const usageStream = createUsageStream({ ledger, incrementInFlight, decrementInFlight })

  ctx.on('llm/stream', (options: any, next: any) => {
    try {
      // An internal retry re-enters the waterfall: the outer failover loop owns
      // the hop budget, so this pass is a plain pass-through.
      if (options?.[FAILOVER_STATE] !== undefined) return next()
      const providerId = options?.provider
      if (typeof providerId !== 'string' || providerId.length === 0) return next()
      // Common path: routes this plugin does not manage cost one list scan.
      const provider = configuredProviders(config).find((candidate: any) => candidate.id === providerId)
      if (provider === undefined) return next()
      const accounts = Array.isArray(provider.accounts) ? provider.accounts : []
      if (accounts.length < 2) return next()
      const policy = failoverPolicy(config)
      if (!policy.enabled) return next()
      return failoverStream(ctx, provider, policy, options, next)
    } catch (error: any) {
      warn(ctx, 'failover setup failed, forwarding the request untouched', error)
      return next()
    }
  })

  // Accounting is the innermost listener, so it sees every attempt's chunks.
  ctx.on('llm/stream', (options: any, next: any) => {
    try {
      const providerId = options?.provider
      if (typeof providerId !== 'string' || providerId.length === 0) return next()
      const provider = configuredProviders(config).find((candidate: any) => candidate.id === providerId)
      if (provider === undefined) return next()
      let ref
      if (providerId === CHATGPT_PROVIDER) {
        const override = options?.[FAILOVER_ACCOUNT_REF]
        ref = typeof override === 'string' && override.length > 0
          ? override
          : balancedOAuthRef(config, CHATGPT_PROVIDER, CHATGPT_REF, options?.sessionId, { selectBalancedAccount })
      } else {
        ref = reconciler.currentRef(ctx, provider)
      }
      if (typeof ref !== 'string' || ref.length === 0) return next()
      return usageStream(provider, ref, next, options?.model)
    } catch (error: any) {
      warn(ctx, 'usage accounting failed, forwarding the request untouched', error)
      return next()
    }
  })
}

/** Required: failover re-issues the call through `ctx.llm.stream`. */
export const inject = ['llm']
