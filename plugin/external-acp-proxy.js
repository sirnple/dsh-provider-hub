/**
 * Transparent ACP stdio proxy shared by Provider Hub's external official
 * and custom ACP Agent Providers.
 *
 * Forwards every NDJSON frame verbatim between `dsh-acp-adapter` and the
 * target CLI without mutating prompts, credentials, or model traffic, while
 * spooling prompt attempt/outcome and reported ACP token usage into Provider
 * Hub's local usage ledger.
 */
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { applyExternalLoadBalance } from './account-balancer.js'
import { acquireAccountLease } from './account-leases.js'
import { loadExternalAgentStore, usageRefForExternalAccount } from './external-agents.js'
import { createAcpUsageTracker, USAGE_ENV, writeUsageEvent } from './usage-spool.js'

function resolveExternalAccountId(providerId, selection, env) {
  if (selection?.balanced === true && typeof selection.accountId === 'string' && selection.accountId.length > 0) {
    return selection.accountId
  }
  if (typeof providerId !== 'string' || providerId.length === 0) return ''
  try {
    const store = loadExternalAgentStore(env)
    const entry = store?.providers?.[providerId]
    const accounts = Array.isArray(entry?.accounts) ? entry.accounts : []
    if (accounts.length === 0) return ''
    const ref = env?.[USAGE_ENV.ref]
    if (typeof ref === 'string' && ref.length > 0) {
      const byRef = accounts.find((account) => {
        if (account === null || typeof account !== 'object') return false
        const synced = account.source === 'synced' || account.system === true || !account.home
        const accountRef = typeof account.usageRef === 'string' && account.usageRef.length > 0
          ? account.usageRef
          : usageRefForExternalAccount(providerId, synced ? 'system' : account.id)
        return accountRef === ref
      })
      if (byRef !== undefined) return byRef.id
    }
    const active = accounts.find(account => account?.id === entry?.active) ?? accounts[0]
    return typeof active?.id === 'string' ? active.id : ''
  } catch {
    return ''
  }
}

export function startExternalAcpProxy(argv, io = process, env = process.env) {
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
  const leaseAccountId = resolveExternalAccountId(leaseProviderId, selection, baseEnv)
  const lease = acquireAccountLease({ providerId: leaseProviderId, accountId: leaseAccountId, env: baseEnv })
  const releaseLease = () => lease.release()
  const usageSpool = effectiveEnv[USAGE_ENV.spool]
  const usageTracker = usageProvider && usageRef && usageSpool
    ? createAcpUsageTracker({
      providerId: usageProvider,
      ref: usageRef,
      write: (event) => writeUsageEvent(event, usageSpool),
    })
    : undefined

  const useShell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)
  let child
  try {
    child = spawn(command, args, {
      cwd: process.cwd(),
      env: effectiveEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: useShell,
    })
  } catch (error) {
    releaseLease()
    throw error
  }
  const onSigint = () => {
    releaseLease()
    try { child.kill('SIGINT') } catch {}
    process.exit(130)
  }
  const onSigterm = () => {
    releaseLease()
    try { child.kill('SIGTERM') } catch {}
    process.exit(143)
  }
  const detachLeaseHooks = () => {
    process.removeListener('exit', releaseLease)
    process.removeListener('SIGINT', onSigint)
    process.removeListener('SIGTERM', onSigterm)
  }
  process.on('exit', releaseLease)
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
  child.stderr.pipe(io.stderr)
  child.stdin.on('error', () => {})
  child.on('error', (error) => {
    releaseLease()
    detachLeaseHooks()
    usageTracker?.childExited(`external ACP launch failed: ${error.message}`)
    io.stderr.write(`external-acp-proxy: official CLI launch failed: ${error.message}\n`)
    process.exitCode = 1
  })

  const input = createInterface({ input: io.stdin, crlfDelay: Infinity })
  input.on('line', (line) => {
    let parsed
    try { parsed = JSON.parse(line) } catch {}
    if (!child.stdin.destroyed) {
      usageTracker?.request(parsed)
      child.stdin.write(`${line}\n`)
    }
  })
  io.stdin.on('end', () => {
    if (!child.stdin.destroyed) child.stdin.end()
  })

  const output = createInterface({ input: child.stdout, crlfDelay: Infinity })
  output.on('line', (line) => {
    let parsed
    try { parsed = JSON.parse(line) } catch {}
    usageTracker?.notification?.(parsed)
    usageTracker?.response(parsed)
    if (!io.stdout.destroyed) io.stdout.write(`${line}\n`)
  })

  child.on('exit', (code, signal) => {
    releaseLease()
    detachLeaseHooks()
    if (signal !== null && code === null) {
      io.stdin.destroy()
      return
    }
    process.exitCode = code ?? 0
  })
  child.on('close', (code, signal) => {
    releaseLease()
    detachLeaseHooks()
    usageTracker?.childExited(`external ACP process exited (${code ?? signal}) before the prompt response`)
  })
  return child
}

export function isProxyEntrypoint(scriptUrl, argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || argv1.length === 0) return false
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(scriptUrl))
  } catch {
    return false
  }
}

if (isProxyEntrypoint(import.meta.url)) {
  startExternalAcpProxy(process.argv.slice(2))
}
