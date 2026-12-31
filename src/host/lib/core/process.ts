/**
 * Process helpers shared by the ACP proxies and the agent client manager.
 */
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptionsWithStdioTuple, type StdioPipe } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** True only for a positive integer pid that currently exists (EPERM still counts). */
export function isPidAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === 'EPERM'
  }
}

/**
 * Compare canonical files so a profile entry imported through a symlink starts
 * the proxy even though process.argv[1] keeps the link path.
 */
export function isEntrypointModule(scriptUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (typeof argv1 !== 'string' || argv1.length === 0) return false
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(scriptUrl))
  } catch {
    return false
  }
}

export interface TerminateChildTreeOptions {
  platform?: NodeJS.Platform
  timeoutMs?: number
}

/** Upper bound on the `ps` snapshot kept in memory while walking a POSIX tree. */
const PS_SNAPSHOT_MAX_CHARS = 1024 * 1024

/**
 * Collect every descendant of `rootPid` from `ps -eo pid=,ppid=` output, deepest
 * first. Each line is whitespace-separated `<pid> <ppid>`; malformed lines and
 * self-parented rows are ignored, and a visited set stops cycles from looping.
 * The root pid itself is never returned.
 */
export function collectDescendantPids(rootPid: number, psOutput: string): number[] {
  if (typeof rootPid !== 'number' || !Number.isInteger(rootPid) || rootPid <= 0) return []
  const childrenOf = new Map<number, number[]>()
  for (const line of String(psOutput ?? '').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (match === null) continue
    const pid = Number(match[1])
    const ppid = Number(match[2])
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || pid <= 0 || pid === ppid) continue
    const siblings = childrenOf.get(ppid)
    if (siblings === undefined) childrenOf.set(ppid, [pid])
    else if (!siblings.includes(pid)) siblings.push(pid)
  }
  const ordered: number[] = []
  const seen = new Set<number>([rootPid])
  const visit = (pid: number): void => {
    const children = childrenOf.get(pid)
    if (children === undefined) return
    for (const child of children) {
      if (seen.has(child)) continue
      seen.add(child)
      visit(child)
      ordered.push(child)
    }
  }
  visit(rootPid)
  return ordered
}

/**
 * Terminate a child process tree without blocking the event loop.
 *
 * On Windows the direct child is left alive while `taskkill /T /F` walks the
 * tree asynchronously; killing the direct child first would make taskkill miss
 * the grandchildren. The returned promise settles when taskkill closes or
 * errors, or after `timeoutMs` (default 3000 ms). When taskkill hangs the
 * timeout branch kills the killer first. Only after taskkill ends (or times
 * out) is a still-alive direct child asked to exit as a fallback. Other
 * platforms send `signal`.
 *
 * On POSIX the child is not a process-group leader, so grandchildren are found
 * from one asynchronous `ps -eo pid=,ppid=` snapshot and signalled deepest
 * first before the direct child. `process.kill(-pid, ...)` is never used: a
 * non-detached child shares our own process group, so the negative pid would
 * hit the caller. The snapshot is bounded and guarded by the same `timeoutMs`.
 */
export function terminateChildTreeAsync(
  child: ChildProcess | null | undefined,
  signal: NodeJS.Signals = 'SIGTERM',
  options: TerminateChildTreeOptions = {},
): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  const platform = options.platform ?? process.platform
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : 3000
  if (platform !== 'win32') {
    return new Promise<void>((resolvePromise) => {
      let settled = false
      let timer: NodeJS.Timeout | undefined
      let helper: ChildProcess | undefined
      let snapshot = ''
      const rawPid = child.pid
      const pid = typeof rawPid === 'number' && Number.isInteger(rawPid) && rawPid > 0 ? rawPid : 0
      const finish = (): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        // The helper is only still running on timeout or after the cap was hit.
        if (helper !== undefined) {
          try { helper.kill() } catch {}
        }
        for (const descendantPid of collectDescendantPids(pid, snapshot)) {
          try { process.kill(descendantPid, signal) } catch {}
        }
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill(signal) } catch {}
        }
        resolvePromise()
      }
      if (pid === 0) {
        finish()
        return
      }
      try {
        helper = spawn('ps', ['-eo', 'pid=,ppid='], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      } catch {
        finish()
        return
      }
      timer = setTimeout(finish, timeoutMs)
      timer.unref()
      helper.stdout?.on('data', (chunk: Buffer | string) => {
        if (snapshot.length >= PS_SNAPSHOT_MAX_CHARS) return
        snapshot += String(chunk)
        if (snapshot.length > PS_SNAPSHOT_MAX_CHARS) {
          snapshot = snapshot.slice(0, PS_SNAPSHOT_MAX_CHARS)
          try { helper?.kill() } catch {}
        }
      })
      helper.once('close', finish)
      helper.once('error', finish)
    })
  }
  return new Promise<void>((resolvePromise) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = (): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      // fallback only: never kill the direct child before taskkill traversed the tree
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill() } catch {}
      }
      resolvePromise()
    }
    const pid = child.pid
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
      finish()
      return
    }
    let killer: ChildProcess
    try {
      killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      finish()
      return
    }
    timer = setTimeout(() => {
      try { killer.kill() } catch {}
      finish()
    }, timeoutMs)
    timer.unref()
    killer.once('close', finish)
    killer.once('error', finish)
  })
}

/** Spawn a child with piped stdio and hidden Windows window. */
export function spawnPipedChild(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; shell?: boolean } = {},
): ChildProcessWithoutNullStreams {
  const spawnOptions: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe> = {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: options.shell ?? false,
  }
  return spawn(command, args, spawnOptions)
}
