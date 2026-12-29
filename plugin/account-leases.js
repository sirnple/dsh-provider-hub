/**
 * Cross-process account activity leases and in-process in-flight counters.
 *
 * A lease is a small JSON file under DSH_HOME/provider-active-leases. Only
 * liveness metadata is stored; dead-pid and unreadable leases are removed when
 * the directory is scanned. Model/subagent requests use the in-memory counters
 * in the Host process. This module has no third-party dependencies.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function leaseDir(env = process.env) {
  return join(env?.DSH_HOME || join(homedir(), '.dsh'), 'provider-active-leases')
}

export function isPidAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function removeDirIfEmpty(dir) {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir)
  } catch {}
}

function safeNamePart(value, fallback) {
  const cleaned = String(value ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48)
  return cleaned.length > 0 ? cleaned : fallback
}

export function acquireAccountLease({ providerId, accountId, pid = process.pid, env = process.env } = {}) {
  const provider = typeof providerId === 'string' ? providerId.trim() : ''
  const account = typeof accountId === 'string' ? accountId.trim() : ''
  if (provider.length === 0 || account.length === 0) return { file: '', release() {} }
  const dir = leaseDir(env)
  const file = join(
    dir,
    `${safeNamePart(provider, 'provider')}--${safeNamePart(account, 'account')}--${pid}-${randomUUID().slice(0, 8)}.json`,
  )
  const temp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(temp, JSON.stringify({ providerId: provider, accountId: account, pid, startedAt: Date.now() }), 'utf8')
    renameSync(temp, file)
  } catch {
    try { unlinkSync(temp) } catch {}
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
} = {}) {
  const dir = leaseDir(env)
  let files = []
  try { files = readdirSync(dir).filter((name) => name.endsWith('.json')) } catch { return { count: 0, pids: [], entries: [] } }
  const entries = []
  for (const name of files) {
    const file = join(dir, name)
    let entry
    try {
      entry = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      try { unlinkSync(file) } catch {}
      continue
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || !isPidAliveImpl(entry.pid)) {
      try { unlinkSync(file) } catch {}
      continue
    }
    if (entry.providerId !== providerId) continue
    if (accountId && entry.accountId !== accountId) continue
    entries.push(entry)
  }
  removeDirIfEmpty(dir)
  return {
    count: entries.length,
    pids: entries.map((entry) => entry.pid),
    entries,
  }
}

const inFlight = new Map()

export function incrementInFlight(providerId, accountKey) {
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

export function decrementInFlight(providerId, accountKey) {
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

export function getInFlightCount(providerId, accountKey) {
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
} = {}) {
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
