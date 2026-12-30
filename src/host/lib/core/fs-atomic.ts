/**
 * Small synchronous file helpers shared by the usage spool, account leases and
 * account balancer. Every write goes through a unique sibling temp file and an
 * atomic rename; Windows transient rename errors are retried with backoff.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'])
const ATOMIC_WRITE_RETRIES = 6

let sleepBuffer: Int32Array | undefined
try {
  sleepBuffer = new Int32Array(new SharedArrayBuffer(4))
} catch {
  sleepBuffer = undefined
}

/** Block the current thread for `ms` without a busy loop when Atomics.wait works. */
export function sleepSync(ms: number): void {
  const delay = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0
  if (delay === 0) return
  try {
    if (sleepBuffer !== undefined) {
      Atomics.wait(sleepBuffer, 0, 0, delay)
      return
    }
  } catch {}
  const until = Date.now() + delay
  while (Date.now() < until) { /* bounded fallback when Atomics.wait is unavailable */ }
}

export interface AtomicWriteOptions {
  mode?: number
}

/**
 * Write `content` to a unique sibling temp file and rename it over `file`.
 * Parent directories are created on demand. Transient Windows rename errors
 * (EPERM / EBUSY / EACCES / ENOTEMPTY) are retried up to six times; any final
 * failure removes the temp file and rethrows the original error.
 */
export function atomicWriteFileSync(file: string, content: string | Uint8Array, options: AtomicWriteOptions = {}): void {
  const target = String(file)
  mkdirSync(dirname(target), { recursive: true })
  const temp = `${target}.${process.pid}.${Date.now().toString(36)}.${randomUUID().slice(0, 8)}.tmp`
  try {
    if (options.mode === undefined) writeFileSync(temp, content)
    else writeFileSync(temp, content, { mode: options.mode })
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(temp, target)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        if (code === undefined || !TRANSIENT_RENAME_CODES.has(code) || attempt >= ATOMIC_WRITE_RETRIES) throw error
        sleepSync(6 * (attempt + 1))
      }
    }
  } catch (error) {
    try { rmSync(temp, { force: true }) } catch {}
    throw error
  }
}

export interface AtomicJsonOptions {
  indent?: number
  trailingNewline?: boolean
  throwOnError?: boolean
}

/**
 * Serialize `value` as JSON and write it atomically. Returns `true` on success;
 * with the default `throwOnError: false` every failure is reported as `false`.
 */
export function atomicWriteJsonSync(file: string, value: unknown, options: AtomicJsonOptions = {}): boolean {
  const indent = options.indent ?? 2
  const trailingNewline = options.trailingNewline ?? true
  const throwOnError = options.throwOnError ?? false
  try {
    const json = JSON.stringify(value, null, indent)
    if (json === undefined) throw new TypeError('atomicWriteJsonSync: value is not JSON-serializable')
    atomicWriteFileSync(file, trailingNewline ? `${json}\n` : json)
    return true
  } catch (error) {
    if (throwOnError) throw error
    return false
  }
}

/** Parse one JSON file; a missing, unreadable or corrupt file yields `undefined`. */
export function readJsonFileSafe<T = unknown>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

/** Remove `dir` only when it exists and is empty; every error is ignored. */
export function removeDirIfEmpty(dir: string): void {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir)
  } catch {}
}
