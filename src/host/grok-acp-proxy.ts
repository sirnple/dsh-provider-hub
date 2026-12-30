/**
 * Transparent NDJSON proxy around the official Grok Build CLI.
 *
 * Pure request/response logic (DSH transport-instruction rewriting and the
 * permission_mode -> `_meta.yoloMode` / `_meta.autoMode` bridge) lives in
 * lib/proxy/grok-permission-bridge.js; the shared ACP child skeleton lives in
 * lib/proxy/runtime.js. This file keeps the CLI/account-selection facade and
 * re-exports every historical named export.
 */
import { applyGrokLoadBalance } from './account-balancer.js'
import { acquireAccountLease } from './account-leases.js'
import { loadStore } from './agent-accounts.js'
import { childCompactionEnv, GROK_COMPACTION_ENV } from './external-compaction.js'
import { comparablePath } from './lib/core/paths.js'
import { isEntrypointModule } from './lib/core/process.js'
import { createGrokPermissionBridge, sanitizeAcpRequest } from './lib/proxy/grok-permission-bridge.js'
import { runAcpProxy } from './lib/proxy/runtime.js'
import {
  createAcpUsageTracker,
  GROK_ACP_PROVIDER,
  GROK_USAGE_REF,
  usageSpoolDir,
  writeUsageEvent,
} from './usage-spool.js'

export {
  createGrokPermissionBridge,
  dshNativeDelegationPolicy,
  GROK_PERMISSION_CONFIG_ID,
  GROK_PERMISSION_MODES,
  grokPermissionMetaForMode,
  isDshTransportInstruction,
  rewriteDshTransportText,
  sanitizeAcpRequest,
} from './lib/proxy/grok-permission-bridge.js'

const GROK_AGENT_PROVIDER = 'grok-build'

function resolveGrokAccountId(selection: any, env: any = process.env) {
  if (selection?.balanced === true && typeof selection.accountId === 'string' && selection.accountId.length > 0) {
    return selection.accountId
  }
  try {
    const accounts = loadStore()?.accounts
    if (!Array.isArray(accounts)) return ''
    const grokHome = typeof env?.GROK_HOME === 'string' ? env.GROK_HOME.trim() : ''
    if (grokHome.length > 0) {
      const wanted = comparablePath(grokHome)
      const byHome = accounts.find((account: any) => typeof account?.home === 'string' && account.home.length > 0
        && comparablePath(account.home) === wanted)
      if (byHome !== undefined) return byHome.id
    }
    const active = accounts.find((account: any) => account?.active === true) ?? accounts[0]
    return typeof active?.id === 'string' ? active.id : ''
  } catch {
    return ''
  }
}

/** Resolve the ledger ref from GROK_HOME without adding profile environment keys. */
export function grokUsageRef(env: any = process.env, store?: any) {
  if (typeof env?.GROK_HOME !== 'string' || env.GROK_HOME.length === 0) return GROK_USAGE_REF
  const accounts = (store === undefined ? loadStore() : store)?.accounts
  if (!Array.isArray(accounts)) return GROK_USAGE_REF
  const wanted = comparablePath(env.GROK_HOME)
  const account = accounts.find(
    (entry: any) => typeof entry?.home === 'string' && entry.home.length > 0 && comparablePath(entry.home) === wanted,
  )
  return typeof account?.usageRef === 'string' && account.usageRef.length > 0 ? account.usageRef : GROK_USAGE_REF
}

/**
 * Launch a transparent NDJSON proxy around the real official CLI.
 * @param {string[]} argv executable followed by official agent arguments
 * @param {{ stdin: NodeJS.ReadableStream, stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream }} io
 */
export function startGrokAcpProxy(argv: any, io: any = process) {
  const [command, ...args] = argv
  if (typeof command !== 'string' || command.length === 0) throw new Error('grok-acp-proxy: missing official CLI executable')
  // One proxy process is one new agent session. With loadBalance on and two or
  // more ready accounts the selected account's GROK_HOME and ledger ref replace
  // the active account's ones; otherwise the legacy env and usage ref are kept.
  const selection = applyGrokLoadBalance({ args, env: process.env })
  const usageTracker = createAcpUsageTracker({
    providerId: GROK_ACP_PROVIDER,
    ref: selection.balanced ? selection.usageRef : grokUsageRef(process.env),
    write: (event: any) => writeUsageEvent(event, usageSpoolDir(process.env)),
  })
  const permissionBridge = createGrokPermissionBridge({
    initialMode: args.includes('--always-approve') || args.includes('--yolo') ? 'bypassPermissions' : 'default',
  })
  const childEnv = childCompactionEnv(selection.env, GROK_COMPACTION_ENV)
  const accountId = resolveGrokAccountId(selection, process.env)
  const lease = acquireAccountLease({ providerId: GROK_AGENT_PROVIDER, accountId })
  return runAcpProxy({
    name: 'grok-acp-proxy',
    label: 'grok ACP',
    argv: [command, ...args],
    env: childEnv,
    io,
    usageTracker,
    releaseLease: () => lease.release(),
    onClientLine: ({ line, parsed }: any) => {
      if (parsed === undefined) {
        // ACP requires NDJSON object frames. Forward unparseable text so the
        // official process or upstream client reports the protocol error.
        return { forwardLine: line, request: undefined }
      }
      let out = line
      let current = sanitizeAcpRequest(parsed)
      if (current !== parsed) out = JSON.stringify(current)
      if (current === null || typeof current !== 'object' || Array.isArray(current)) {
        return { forwardLine: out, request: current }
      }
      const handled = permissionBridge.handleClientMessage(current)
      if (handled.toClient !== null && handled.toClient !== undefined) {
        return { forwardLine: null, localLines: [JSON.stringify(handled.toClient)] }
      }
      const forward = handled.toChild
      if (forward === null || forward === undefined) return { forwardLine: null }
      if (forward !== current) out = JSON.stringify(forward)
      return { forwardLine: out, request: forward }
    },
    onChildLine: ({ line, parsed }: any) => {
      if (parsed === undefined) return { outputLine: line, trackNotification: false, trackResponse: false }
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const handled = permissionBridge.handleUpstreamMessage(parsed)
        const trackResponse = !handled.synthetic && !handled.suppressed
        const trackNotification = !handled.suppressed
        if (handled.toClient === null || handled.toClient === undefined) {
          return { outputLine: null, trackNotification, trackResponse }
        }
        return {
          outputLine: handled.toClient === parsed ? line : JSON.stringify(handled.toClient),
          trackNotification,
          trackResponse,
        }
      }
      return { outputLine: line, trackNotification: true, trackResponse: true }
    },
  })
}

/** Compare canonical files: linked profile paths differ from import.meta.url. */
export function isProxyEntrypoint(scriptUrl: any, argv1: any = process.argv[1]) {
  return isEntrypointModule(scriptUrl, argv1)
}

if (isProxyEntrypoint(import.meta.url)) {
  startGrokAcpProxy(process.argv.slice(2))
}
