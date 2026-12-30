/**
 * Cross-process account activity leases and in-process in-flight counters.
 *
 * A lease is a small JSON file under DSH_HOME/provider-active-leases. Only
 * liveness metadata is stored; dead-pid and unreadable leases are removed when
 * the directory is scanned. Model/subagent requests use the in-memory counters
 * in the Host process. This module has no third-party dependencies.
 */
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFileSync, removeDirIfEmpty } from './lib/core/fs-atomic.js'
import { resolveHostDshHome } from './lib/core/paths.js'
import { isPidAlive } from './lib/core/process.js'

export { isPidAlive }

export function leaseDir(env: any = process.env) {
  // Resolve against the real host home, never the profile HOME/USERPROFILE an
  // isolated ACP proxy inherited; otherwise leases land in the account dir.
  return join(resolveHostDshHome(env), 'provider-active-leases')
}

function safeNamePart(value: any, fallback: any) {
  const cleaned = String(value ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48)
  return cleaned.length > 0 ? cleaned : fallback
}

export function acquireAccountLease({ providerId, accountId, pid = process.pid, env = process.env }: any = {}) {
  const provider = typeof providerId === 'string' ? providerId.trim() : ''
  const account = typeof accountId === 'string' ? accountId.trim() : ''
  if (provider.length === 0 || account.length === 0) return { file: '', release() {} }
  const dir = leaseDir(env)
  const file = join(
    dir,
    `${safeNamePart(provider, 'provider')}--${safeNamePart(account, 'account')}--${pid}-${randomUUID().slice(0, 8)}.json`,
  )
  try {
    atomicWriteFileSync(file, JSON.stringify({ providerId: provider, accountId: account, pid, startedAt: Date.now() }))
  } catch {
    return { file: '', release() {} }
  }
  let released = false
  return {
    file,
    release() {
      if (released) return
      released = true
      try { unlinkSync(file) } catch {}
      removeDirIfEmpty(dir)
    },
  }
}

export function listActiveAccountLeases({
  providerId,
  accountId = '',
  env = process.env,
  isPidAliveImpl = isPidAlive,
}: any = {}) {
  const dir = leaseDir(env)
  let files = []
  try { files = readdirSync(dir).filter((name: any) => name.endsWith('.json')) } catch { return { count: 0, pids: [], entries: [] } }
  const entries = []
  let removed = false
  for (const name of files) {
    const file = join(dir, name)
    let entry
    try {
      entry = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      try { unlinkSync(file); removed = true } catch {}
      continue
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || !isPidAliveImpl(entry.pid)) {
      try { unlinkSync(file); removed = true } catch {}
      continue
    }
    if (entry.providerId !== providerId) continue
    if (accountId && entry.accountId !== accountId) continue
    entries.push(entry)
  }
  // A plain scan of an empty or unrelated directory must not remove it: that
  // raced with a concurrent acquireAccountLease. Only a scan that actually
  // deleted dead or corrupt lease files may tidy up the now-empty directory.
  if (removed) removeDirIfEmpty(dir)
  return {
    count: entries.length,
    pids: entries.map((entry: any) => entry.pid),
    entries,
  }
}

const inFlight = new Map()

/** Clear every in-flight counter (tests / plugin reload). */
export function resetInFlight() {
  inFlight.clear()
}

export function incrementInFlight(providerId: any, accountKey: any) {
  const provider = String(providerId ?? '')
  if (provider.length === 0) return 0
  const key = String(accountKey ?? '')
  let accounts = inFlight.get(provider)
  if (accounts === undefined) {
    accounts = new Map()
    inFlight.set(provider, accounts)
  }
  const next = (accounts.get(key) ?? 0) + 1
  accounts.set(key, next)
  return next
}

export function decrementInFlight(providerId: any, accountKey: any) {
  const provider = String(providerId ?? '')
  const key = String(accountKey ?? '')
  const accounts = inFlight.get(provider)
  if (accounts === undefined) return 0
  const current = accounts.get(key) ?? 0
  if (current <= 1) {
    accounts.delete(key)
    if (accounts.size === 0) inFlight.delete(provider)
    return 0
  }
  const next = current - 1
  accounts.set(key, next)
  return next
}

export function getInFlightCount(providerId: any, accountKey: any) {
  const accounts = inFlight.get(String(providerId ?? ''))
  if (accounts === undefined) return 0
  if (accountKey === undefined || accountKey === null || accountKey === '') {
    let total = 0
    for (const count of accounts.values()) total += count
    return total
  }
  return accounts.get(String(accountKey)) ?? 0
}

export function checkAccountInUse({
  providerId,
  accountId = '',
  env = process.env,
  isPidAliveImpl = isPidAlive,
}: any = {}) {
  const leases = listActiveAccountLeases({ providerId, accountId, env, isPidAliveImpl })
  const leaseCount = leases.count
  const inFlightCount = getInFlightCount(providerId, accountId)
  const count = leaseCount + inFlightCount
  const inUse = count > 0
  return {
    inUse,
    count,
    leaseCount,
    inFlightCount,
    pids: leases.pids,
    message: inUse
      ? `该账号当前正被活跃会话使用中（${count} 个运行中进程/请求），请先关闭或切换相关会话后再移除。`
      : '',
  }
}
