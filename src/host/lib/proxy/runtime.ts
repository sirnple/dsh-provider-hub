/**
 * Shared child-process skeleton for the three ACP stdio proxies
 * (external-acp-proxy.js, agy-acp-proxy.js, grok-acp-proxy.js).
 *
 * One place owns the lease release hooks, signal handling, stderr relay,
 * NDJSON readline pipelines, usage tracking and the `exit` vs `close` split:
 * `childExited` is only reported on `close`, after stdout has drained, so a
 * prompt response written just before the child exits is recorded as a
 * completed outcome instead of a pending failure.
 */
import { createInterface } from 'node:readline'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { prepareCommandSpawn, spawnPipedChild } from '../core/process.js'

export interface AcpProxyIo {
  stdin: NodeJS.ReadableStream & { destroy?: () => void }
  stdout: NodeJS.WritableStream & { readonly destroyed?: boolean }
  stderr: NodeJS.WritableStream
}

/** Structural view of createAcpUsageTracker shared with the runtime. */
export interface AcpUsageTrackerLike {
  request?(message: unknown): void
  notification?(message: unknown): void
  response?(message: unknown): void
  childExited?(message: string): void
}

export interface AcpClientLineContext {
  line: string
  /** Parsed JSON value, or `undefined` when the line is not valid JSON. */
  parsed: unknown
  io: AcpProxyIo
  /** Register a closer (e.g. a local MCP proxy server) run on proxy cleanup. */
  onCleanup(close: () => void): void
}

export interface AcpClientLineOutcome {
  /** Line written to the child's stdin. Defaults to the original line; null drops it. */
  forwardLine?: string | null
  /** Local lines written to io.stdout (RPCs answered inside the proxy). */
  localLines?: readonly string[]
  /** Parsed message reported to usageTracker.request. Defaults to the parsed line. */
  request?: unknown
}

export type AcpClientLineHook = (context: AcpClientLineContext) => AcpClientLineOutcome | void | Promise<AcpClientLineOutcome | void>

export interface AcpChildLineContext {
  line: string
  /** Parsed JSON value, or `undefined` when the line is not valid JSON. */
  parsed: unknown
  io: AcpProxyIo
}

export interface AcpChildLineOutcome {
  /** Line written to io.stdout. Defaults to the original line; null drops it. */
  outputLine?: string | null
  /** When false, usageTracker.notification is skipped for this frame. Defaults to true. */
  trackNotification?: boolean
  /** When false, usageTracker.response is skipped for this frame. Defaults to true. */
  trackResponse?: boolean
  /** Parsed value handed to the usage tracker. Defaults to the parsed line. */
  tracked?: unknown
}

export type AcpChildLineHook = (context: AcpChildLineContext) => AcpChildLineOutcome | void

export interface RunAcpProxyOptions {
  /** Proxy name used as stderr prefix, e.g. 'grok-acp-proxy'. */
  name: string
  /** Human label used in usage failure messages, e.g. 'grok ACP'. */
  label: string
  /** Executable followed by its arguments. */
  argv: readonly string[]
  env?: NodeJS.ProcessEnv
  io?: AcpProxyIo
  usageTracker?: AcpUsageTrackerLike
  /** Releases the account lease; safe to call repeatedly. */
  releaseLease?: () => void
  /**
   * Permit launching `.cmd`/`.bat` shims on Windows. Batch targets run through
   * `cmd.exe /d /s /c` with explicit quoting instead of Node `shell: true`, so
   * shim paths and arguments with spaces stay intact. Only proxies whose CLI is
   * an npm `.cmd` shim should enable this.
   */
  allowWindowsCmdShell?: boolean
  onClientLine?: AcpClientLineHook
  onChildLine?: AcpChildLineHook
}

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Launch the CLI behind one ACP stdio proxy and wire every shared lifecycle
 * rule. Returns the live child so callers (or tests) can observe or end it.
 */
export function runAcpProxy(options: RunAcpProxyOptions): ChildProcessWithoutNullStreams {
  const { name, label } = options
  const argv = options.argv
  const command = argv[0]
  if (typeof command !== 'string' || command.length === 0) {
    throw new Error(`${name}: missing official CLI executable`)
  }
  const args = argv.slice(1)
  const io: AcpProxyIo = options.io ?? process
  const usageTracker = options.usageTracker
  const releaseLease = options.releaseLease ?? (() => {})
  const spawnPlan: { command: string; args: string[]; shell: boolean; windowsVerbatimArguments?: boolean } = options.allowWindowsCmdShell === true
    ? prepareCommandSpawn(command, args)
    : { command, args: [...args], shell: false }

  // The lease file is written before runAcpProxy() starts, so an owner that
  // watches it can signal this process while spawnPipedChild() is still
  // running. Install the lifecycle hooks first: without a SIGTERM listener
  // Node applies the default disposition and exits without releasing it.
  let child: ChildProcessWithoutNullStreams | undefined
  let cleaned = false
  const cleanups = new Set<() => void>()
  const runCleanup = (): void => {
    if (cleaned) return
    cleaned = true
    releaseLease()
    detachLeaseHooks()
    for (const close of cleanups) {
      try { close() } catch {}
    }
    cleanups.clear()
  }
  const onCleanup = (close: () => void): void => {
    if (typeof close !== 'function') return
    if (cleaned) {
      try { close() } catch {}
      return
    }
    cleanups.add(close)
  }

  const onSigint = (): void => {
    runCleanup()
    try { child?.kill('SIGINT') } catch {}
    process.exit(130)
  }
  const onSigterm = (): void => {
    runCleanup()
    try { child?.kill('SIGTERM') } catch {}
    process.exit(143)
  }
  const onProcessExit = (): void => {
    releaseLease()
  }
  const detachLeaseHooks = (): void => {
    process.removeListener('exit', onProcessExit)
    process.removeListener('SIGINT', onSigint)
    process.removeListener('SIGTERM', onSigterm)
  }
  process.on('exit', onProcessExit)
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)

  try {
    child = spawnPipedChild(spawnPlan.command, spawnPlan.args, {
      cwd: process.cwd(),
      env: options.env ?? process.env,
      shell: spawnPlan.shell,
      windowsVerbatimArguments: spawnPlan.windowsVerbatimArguments,
    })
  } catch (error) {
    runCleanup()
    throw error
  }

  child.stderr.pipe(io.stderr)
  // A failed child or early exit can close stdin while a forwarded frame is
  // still being written; swallow EPIPE here so it never becomes an uncaught error.
  child.stdin.on('error', () => {})

  child.on('error', (error: Error) => {
    runCleanup()
    usageTracker?.childExited?.(`${label} launch failed: ${error.message}`)
    io.stderr.write(`${name}: official CLI launch failed: ${error.message}\n`)
    process.exitCode = 1
  })

  child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    runCleanup()
    if (signal !== null && code === null) {
      // Preserve a graceful piped-EOF shutdown; the owner terminates the tree
      // on cancellation and does not need the wrapper to invent another exit.
      io.stdin.destroy?.()
      return
    }
    process.exitCode = code ?? 0
  })

  // 'close' follows stdout drain, so recorded responses precede pending failures.
  child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
    runCleanup()
    usageTracker?.childExited?.(`${label} process exited (${code ?? signal}) before the prompt response`)
  })

  let clientChain: Promise<void> = Promise.resolve()
  const input = createInterface({ input: io.stdin, crlfDelay: Infinity })
  input.on('line', (line: string) => {
    clientChain = clientChain.then(async () => {
      const parsed = parseJsonLine(line)
      const outcome = options.onClientLine === undefined
        ? undefined
        : await options.onClientLine({ line, parsed, io, onCleanup })
      if (outcome?.localLines !== undefined) {
        for (const local of outcome.localLines) {
          if (!io.stdout.destroyed) io.stdout.write(`${local}\n`)
        }
      }
      const forwardLine = outcome?.forwardLine === undefined ? line : outcome.forwardLine
      if (forwardLine === null) return
      if (child.stdin.destroyed) return
      usageTracker?.request?.(outcome?.request !== undefined ? outcome.request : parsed)
      child.stdin.write(`${forwardLine}\n`)
    }).catch((error: unknown) => {
      io.stderr.write(`${name}: request forwarding failed: ${errorMessage(error)}\n`)
    })
  })
  io.stdin.on('end', () => {
    clientChain.then(() => {
      if (!child.stdin.destroyed) child.stdin.end()
    }).catch(() => {})
  })

  const output = createInterface({ input: child.stdout, crlfDelay: Infinity })
  output.on('line', (line: string) => {
    const parsed = parseJsonLine(line)
    let outcome: AcpChildLineOutcome | void
    try {
      outcome = options.onChildLine?.({ line, parsed, io })
    } catch (error) {
      io.stderr.write(`${name}: child line hook failed: ${errorMessage(error)}\n`)
      outcome = undefined
    }
    const outputLine = outcome?.outputLine === undefined ? line : outcome.outputLine
    const tracked = outcome?.tracked !== undefined ? outcome.tracked : parsed
    if (tracked !== undefined) {
      if (outcome?.trackNotification !== false) usageTracker?.notification?.(tracked)
      if (outcome?.trackResponse !== false) usageTracker?.response?.(tracked)
    }
    if (outputLine !== null && !io.stdout.destroyed) io.stdout.write(`${outputLine}\n`)
  })

  return child
}
