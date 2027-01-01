/**
 * Shared login-job lifecycle primitives for all 12 official Agent Providers.
 * Timers are always unref'ed and cleared on replacement, terminal state and
 * connection disposal.
 */
import { spawn } from 'node:child_process'

export const LOGIN_JOB_TTL_MS = 15 * 60_000

/**
 * Spawn one CLI login child process safely: any synchronous throw (invalid
 * path, EACCES, EINVAL) runs `onSyncError` cleanup before rethrowing a
 * formatted Error so callers never leak uncommitted isolated directories.
 */
export function spawnLoginProcess(
  command: string,
  args: string[],
  options: Record<string, any>,
  onSyncError?: (error: unknown) => void,
): any {
  try {
    return spawn(command, args, options)
  } catch (error: any) {
    try { onSyncError?.(error) } catch {}
    throw new Error(`启动登录进程失败：${error?.message ?? error}`)
  }
}

export function stripAnsi(text: any): string {
  return String(text ?? '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
}

/** Extract the first HTTP(S) URL from CLI or ACP output. */
export function extractUrlFromText(text: any): string {
  const match = /https?:\/\/[^\s"'<>]+/i.exec(stripAnsi(text))
  return match ? match[0] : ''
}

/** Extract a one-time OAuth device code (e.g. `ABCD-1234`) from CLI output. */
export function extractDeviceCodeFromText(text: any): string {
  const clean = stripAnsi(text)
  const explicit = /(?:one[- ]time\s+|user\s+|verification\s+|device\s+)?code[:\s]+["'`]?([A-Z0-9]{4,5}-[A-Z0-9]{4,5})["'`]?/i.exec(clean)
  if (explicit) return (explicit[1] as string).toUpperCase()
  const standalone = /(?<![A-Z0-9-])([A-Z0-9]{4}-[A-Z0-9]{4})(?![A-Z0-9-])/g
  for (const match of clean.matchAll(standalone)) {
    const candidate = match[1] as string
    if (/[A-Z]/.test(candidate) && /[0-9]/.test(candidate)) return candidate
    if (/^[A-Z]{4}-[A-Z]{4}$/.test(candidate)) return candidate
  }
  return ''
}

/**
 * Strip ANSI escapes, append one chunk and keep only the trailing `maxChars`.
 * Callers extract URLs / device codes from the full pre-truncation output first
 * so long-running CLI output cannot erase an early auth URL.
 */
export function appendBoundedOutput(current: any, chunk: any, maxChars = 2500): string {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 2500
  const combined = stripAnsi(`${String(current ?? '')}${String(chunk ?? '')}`)
  return combined.length > limit ? combined.slice(-limit) : combined
}

export function clearLoginTimeout(job: any): void {
  if (job && job.timeoutTimer !== undefined) {
    clearTimeout(job.timeoutTimer)
    job.timeoutTimer = undefined
  }
}

export function scheduleLoginTimeout(job: any, ttlMs: number, onExpire: () => void): any {
  if (!job) return undefined
  clearLoginTimeout(job)
  const delay = Number.isFinite(ttlMs) && ttlMs > 0 ? Math.floor(ttlMs) : LOGIN_JOB_TTL_MS
  const timer = setTimeout(() => {
    if (job.timeoutTimer === timer) job.timeoutTimer = undefined
    onExpire()
  }, delay)
  timer.unref?.()
  job.timeoutTimer = timer
  return timer
}

export interface LoginJobRegistryOptions {
  ttlMs?: number
  terminate?: (job: any) => void
  cleanup?: (job: any) => void
  onExpire?: (key: string, job: any) => void
}

export interface LoginJobRegistry {
  readonly jobs: Map<string, any>
  set(key: string, job: any, options?: { ttlMs?: number; onExpire?: (key: string, job: any) => void }): any
  get(key: string): any
  values(): IterableIterator<any>
  remove(key: string, options?: { terminate?: boolean; cleanup?: boolean }): boolean
  disposeAll(): void
}

/**
 * Manage login jobs keyed by provider or job key. Replacing an existing key
 * clears its timer, terminates its child and removes any uncommitted directory
 * through the configured callbacks before installing the new job.
 */
export function createLoginJobRegistry(options: LoginJobRegistryOptions = {}): LoginJobRegistry {
  const jobs = new Map<string, any>()
  const defaultTtlMs = options.ttlMs ?? LOGIN_JOB_TTL_MS
  const terminate = typeof options.terminate === 'function' ? options.terminate : () => {}
  const cleanup = typeof options.cleanup === 'function' ? options.cleanup : () => {}

  const removeJob = (key: string, { terminate: runTerminate = true, cleanup: runCleanup = true } = {}): boolean => {
    const job = jobs.get(key)
    if (job === undefined) return false
    clearLoginTimeout(job)
    jobs.delete(key)
    if (runTerminate) terminate(job)
    if (runCleanup) cleanup(job)
    return true
  }

  const registry: LoginJobRegistry = {
    jobs,
    set(key, job, setOptions = {}) {
      if (jobs.has(key)) removeJob(key)
      jobs.set(key, job)
      scheduleLoginTimeout(job, setOptions.ttlMs ?? defaultTtlMs, () => {
        if (jobs.get(key) !== job) return
        jobs.delete(key)
        if (typeof setOptions.onExpire === 'function') {
          setOptions.onExpire(key, job)
          return
        }
        if (typeof options.onExpire === 'function') {
          options.onExpire(key, job)
          return
        }
        terminate(job)
        cleanup(job)
      })
      return job
    },
    get(key) {
      return jobs.get(key)
    },
    values() {
      return jobs.values()
    },
    remove(key, removeOptions = {}) {
      return removeJob(key, removeOptions)
    },
    disposeAll() {
      for (const [key, job] of [...jobs.entries()]) {
        clearLoginTimeout(job)
        jobs.delete(key)
        terminate(job)
        cleanup(job)
      }
    },
  }
  return registry
}
