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
    try { child.kill(signal) } catch {}
    return Promise.resolve()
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
