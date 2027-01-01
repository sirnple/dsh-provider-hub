/**
 * ACP stdio transport for the official Google Antigravity `agy` CLI.
 *
 * DSH's ACP bridge marks MCP tools `antigravity/alwaysLoad` only below its
 * 32KB schema budget. Above that, agy exposes a single deferred
 * `call_mcp_tool` wrapper; DSH then cannot prove which advertised tool is
 * requested and asks for approval on every call. This proxy preserves the ACP
 * stream and adds the same alwaysLoad hint to the bridge's tools/list reply,
 * so agy calls the direct `mcp_<server>_<tool>` names DSH recognizes.
 *
 * Loopback MCP URLs only; no model traffic, credentials or prompts are changed.
 * The growing logic lives in lib/proxy/agy-mcp-proxy.js (MCP rewrite) and
 * lib/proxy/runtime.js (shared ACP child skeleton); this file is the thin
 * CLI/account-selection facade.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyGoogleLoadBalance, googleUsageRef } from './account-balancer.js'
import { acquireAccountLease } from './account-leases.js'
import { AGY_COMPACTION_ENV, childCompactionEnv } from './external-compaction.js'
import { comparablePath, resolveHostDshHome } from './lib/core/paths.js'
import { isEntrypointModule } from './lib/core/process.js'
import { markMcpToolsEager, rewriteSessionMcpServers } from './lib/proxy/agy-mcp-proxy.js'
import { runAcpProxy } from './lib/proxy/runtime.js'
import { createAcpUsageTracker, USAGE_ENV, writeUsageEvent } from './usage-spool.js'

export { markMcpToolsEager, rewriteSessionMcpServers }

const GOOGLE_AGENT_PROVIDER = 'google-ai-plan'

function resolveGoogleAccountId(selection: any, env: any = process.env) {
  if (selection?.balanced === true && typeof selection.accountId === 'string' && selection.accountId.length > 0) {
    return selection.accountId
  }
  try {
    const dshHome = resolveHostDshHome(env)
    const unifiedPath = join(dshHome, 'provider-agents.json')
    let raw: any
    if (existsSync(unifiedPath)) {
      const unified = JSON.parse(readFileSync(unifiedPath, 'utf8'))
      raw = unified?.providers?.[GOOGLE_AGENT_PROVIDER]
    } else {
      raw = JSON.parse(readFileSync(join(dshHome, 'provider-google-accounts.json'), 'utf8'))
    }
    const accounts = Array.isArray(raw?.accounts)
      ? raw.accounts.filter((account: any) => account !== null && typeof account === 'object' && typeof account.id === 'string' && account.id.length > 0)
      : []
    const ref = env[USAGE_ENV.ref]
    if (typeof ref === 'string' && ref.length > 0) {
      const byRef = accounts.find((account: any) => {
        const accountRef = typeof account.usageRef === 'string' && account.usageRef.length > 0
          ? account.usageRef
          : googleUsageRef(account.id)
        return accountRef === ref
      })
      if (byRef !== undefined) return byRef.id
    }
    const geminiDir = typeof env.ANTIGRAVITY_GEMINI_DIR === 'string' ? env.ANTIGRAVITY_GEMINI_DIR.trim() : ''
    if (geminiDir.length > 0) {
      const wanted = comparablePath(geminiDir)
      const byDir = accounts.find((account: any) => typeof account.dir === 'string' && account.dir.trim().length > 0
        && comparablePath(join(account.dir.trim(), '.gemini')) === wanted)
      if (byDir !== undefined) return byDir.id
    }
    const active = accounts.find((account: any) => account.id === raw?.active)
    if (active !== undefined) return active.id
  } catch {}
  return ''
}

/** Launch the official CLI behind the MCP-eager ACP transport. */
export function startAgyAcpProxy(argv: any, io: any = process) {
  const [command, ...args] = argv
  if (typeof command !== 'string' || command.length === 0) throw new Error('agy-acp-proxy: missing official CLI executable')
  // One proxy process is one new agent session. With loadBalance on and two or
  // more ready accounts this advances the provider cursor and overrides the
  // child's isolation env, agy directory flags and usage ref; otherwise the
  // original env and args are used unchanged.
  const selection = applyGoogleLoadBalance({ args, env: process.env })
  const childEnv = childCompactionEnv(selection.env, AGY_COMPACTION_ENV)
  const accountId = resolveGoogleAccountId(selection, process.env)
  const lease = acquireAccountLease({ providerId: GOOGLE_AGENT_PROVIDER, accountId })
  const usageProvider = process.env[USAGE_ENV.provider]
  const usageRef = selection.balanced ? selection.usageRef : process.env[USAGE_ENV.ref]
  const usageSpool = process.env[USAGE_ENV.spool]
  const usageTracker = usageProvider && usageRef && usageSpool
    ? createAcpUsageTracker({
      providerId: usageProvider,
      ref: usageRef,
      write: (event: any) => writeUsageEvent(event, usageSpool),
    })
    : undefined
  return runAcpProxy({
    name: 'agy-acp-proxy',
    label: 'agy ACP',
    argv: [command, ...selection.args],
    env: childEnv,
    io,
    usageTracker,
    releaseLease: () => lease.release(),
    onClientLine: async ({ line, parsed, onCleanup }: any) => {
      let out = line
      let forwarded
      try {
        forwarded = parsed
        const rewritten = await rewriteSessionMcpServers(parsed)
        if (rewritten.message !== parsed) out = JSON.stringify(rewritten.message)
        onCleanup(rewritten.close)
      } catch {}
      return { forwardLine: out, request: forwarded }
    },
  })
}

/**
 * Node resolves an ESM entry imported through a profile symlink to its real
 * path, while process.argv[1] keeps the link. Compare canonical files so a
 * package installed with link: starts the proxy instead of silently exiting.
 */
export function isProxyEntrypoint(scriptUrl: any, argv1: any = process.argv[1]) {
  return isEntrypointModule(scriptUrl, argv1)
}

if (isProxyEntrypoint(import.meta.url)) {
  startAgyAcpProxy(process.argv.slice(2))
}
