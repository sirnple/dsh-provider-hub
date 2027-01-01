/**
 * Process helpers shared by the ACP proxies and the agent client manager.
 */
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptionsWithStdioTuple, type StdioPipe } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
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
  options: { cwd?: string; env?: NodeJS.ProcessEnv; shell?: boolean; windowsVerbatimArguments?: boolean } = {},
): ChildProcessWithoutNullStreams {
  const spawnOptions: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe> = {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: options.shell ?? false,
    windowsVerbatimArguments: options.windowsVerbatimArguments ?? false,
  }
  return spawn(command, args, spawnOptions)
}

/**
 * Resolve an npm `npx.cmd` / `npx.bat` shim to the Node entry it wraps.
 *
 * Running `npx-cli.js` through the current Node binary avoids cmd.exe
 * entirely, so a shim in a directory with spaces (for example
 * `C:\Program Files\nodejs\npx.cmd`) can never be split on the space and no
 * `shell: true` is needed. Returns `undefined` when the shim is not a batch
 * wrapper or no sibling npm CLI exists.
 */
export function resolveWindowsNpxCli(
  npxPath: string,
  execPath: string = process.execPath,
  exists: (path: string) => boolean = existsSync,
): { command: string; argsPrefix: string[] } | undefined {
  if (typeof npxPath !== 'string' || !/npx\.(?:cmd|bat)$/i.test(npxPath)) return undefined
  const candidates = [
    join(dirname(npxPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    join(dirname(execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ]
  for (const candidate of new Set(candidates)) {
    try {
      if (exists(candidate)) return { command: execPath, argsPrefix: [candidate] }
    } catch {}
  }
  return undefined
}

function assertNoCmdLineBreaks(value: string): void {
  // cmd.exe treats CR/LF as command separators; they cannot be escaped safely.
  if (/[\r\n]/.test(value)) throw new TypeError('cmd.exe commands and arguments cannot contain line breaks')
}

/**
 * Quote one argument for cmd.exe and the Microsoft C runtime. Backslashes are
 * only special before a double quote, so runs of them are doubled when they
 * precede a quote or the closing quote; embedded quotes are emitted through
 * `escapedQuote` (doubled for batch files, whose `%*` / `%~1` re-parses them).
 */
function quoteCmdArgument(arg: string, escapedQuote: string): string {
  let quoted = '"'
  let backslashes = 0
  for (const char of arg) {
    if (char === '\\') {
      backslashes += 1
      continue
    }
    if (char === '"') quoted += '\\'.repeat(backslashes * 2) + escapedQuote
    else quoted += '\\'.repeat(backslashes) + char
    backslashes = 0
  }
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`
}

// %VAR% expands even inside double quotes and after ^ escapes. Replacing `%`
// with an empty substring of the %cd% dynamic variable interrupts expansion.
function escapeCmdPercent(value: string): string {
  return value.replace(/%/g, '%%cd:~,%')
}

function quoteWindowsBatchCommand(command: string): string {
  assertNoCmdLineBreaks(command)
  // Command names cannot contain double quotes, so quoting keeps spaces and
  // cmd.exe meta characters literal for both the initial and batch re-parse.
  return `"${escapeCmdPercent(command)}"`
}

function quoteWindowsBatchArgument(arg: string): string {
  assertNoCmdLineBreaks(arg)
  // Batch shims proxy arguments through %* or %~1, which makes cmd.exe parse
  // them a second time after ^ escapes are already gone. Relying on balanced
  // double quotes (the BatBadBut mitigation) keeps meta characters literal in
  // both parses.
  return escapeCmdPercent(quoteCmdArgument(arg, '""'))
}

/**
 * Build argv for spawning a command without a shell. On Windows a `.cmd` /
 * `.bat` target is batch, which CreateProcess cannot start directly, so run it
 * through `cmd.exe /d /s /c` with the whole command line explicitly quoted and
 * passed verbatim. Paths and arguments with spaces stay intact and no
 * Node `shell: true` quoting hazard (DEP0190) is involved.
 */
export function prepareCommandSpawn(
  command: string,
  args: readonly string[] = [],
  platform: string = process.platform,
  env: any = process.env,
): { command: string; args: string[]; shell: boolean; windowsVerbatimArguments?: boolean } {
  if (platform !== 'win32' || typeof command !== 'string' || !/\.(?:cmd|bat)$/i.test(command)) {
    return { command, args: [...args], shell: false }
  }
  const shellCommand = [
    quoteWindowsBatchCommand(command),
    ...args.map((arg) => quoteWindowsBatchArgument(String(arg))),
  ].join(' ')
  return {
    command: env?.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${shellCommand}"`],
    shell: false,
    windowsVerbatimArguments: true,
  }
}
