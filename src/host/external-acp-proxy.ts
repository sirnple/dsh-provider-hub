/**
 * Transparent ACP stdio proxy shared by Provider Hub's external official
 * and custom ACP Agent Providers.
 *
 * Forwards every NDJSON frame verbatim between `dsh-acp-adapter` and the
 * target CLI without mutating prompts, credentials, or model traffic, while
 * spooling prompt attempt/outcome and reported ACP token usage into Provider
 * Hub's local usage ledger.
 *
 * This file is a thin entry facade: the shared child-process runtime lives in
 * lib/proxy/runtime.js and the store lookup in lib/proxy/external-store-lite.js
 * so starting the proxy never loads the full external-agent registry.
 */
import { applyExternalLoadBalance } from './account-balancer.js'
import { acquireAccountLease } from './account-leases.js'
import { isEntrypointModule } from './lib/core/process.js'
import { resolveExternalLeaseAccountId } from './lib/proxy/external-store-lite.js'
import { runAcpProxy } from './lib/proxy/runtime.js'
import { createAcpUsageTracker, USAGE_ENV, writeUsageEvent } from './usage-spool.js'

export function startExternalAcpProxy(argv: any, io: any = process, env: any = process.env) {
  const [command, ...args] = argv
  if (typeof command !== 'string' || command.length === 0) {
    throw new Error('external-acp-proxy: missing official CLI executable')
  }
  const baseEnv = env ?? process.env
  const usageProvider = baseEnv[USAGE_ENV.provider]
  // One proxy process is one new agent session. With the provider's
  // loadBalance on and two or more ready accounts, the selected account's
  // isolation env and usage ref replace the active account's ones; otherwise
  // the original env is forwarded untouched.
  const selection = usageProvider === undefined ? undefined : applyExternalLoadBalance({ providerId: usageProvider, env: baseEnv })
  const effectiveEnv = selection?.balanced === true ? selection.env : baseEnv
  const usageRef = selection?.balanced === true ? selection.usageRef : effectiveEnv[USAGE_ENV.ref]
  const leaseProviderId = selection?.balanced === true && typeof selection.providerId === 'string' && selection.providerId.length > 0
    ? selection.providerId
    : (typeof usageProvider === 'string' ? usageProvider.trim().toLowerCase() : '')
  const leaseAccountId = resolveExternalLeaseAccountId(leaseProviderId, selection, baseEnv)
  const lease = acquireAccountLease({ providerId: leaseProviderId, accountId: leaseAccountId, env: baseEnv })
  const usageSpool = effectiveEnv[USAGE_ENV.spool]
  const usageTracker = usageProvider && usageRef && usageSpool
    ? createAcpUsageTracker({
      providerId: usageProvider,
      ref: usageRef,
      write: (event: any) => writeUsageEvent(event, usageSpool),
    })
    : undefined
  return runAcpProxy({
    name: 'external-acp-proxy',
    label: 'external ACP',
    argv: [command, ...args],
    env: effectiveEnv,
    io,
    usageTracker,
    releaseLease: () => lease.release(),
    allowWindowsCmdShell: true,
  })
}

export function isProxyEntrypoint(scriptUrl: any, argv1: any = process.argv[1]) {
  return isEntrypointModule(scriptUrl, argv1)
}

if (isProxyEntrypoint(import.meta.url)) {
  startExternalAcpProxy(process.argv.slice(2))
}
