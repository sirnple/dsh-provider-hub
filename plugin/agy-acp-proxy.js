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
 */
import http from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { applyGoogleLoadBalance } from './account-balancer.js'
import { acquireAccountLease } from './account-leases.js'
import { AGY_COMPACTION_ENV, childCompactionEnv } from './external-compaction.js'
import { createAcpUsageTracker, USAGE_ENV, writeUsageEvent } from './usage-spool.js'

const GOOGLE_AGENT_PROVIDER = 'google-ai-plan'
const GOOGLE_SYSTEM_USAGE_REF = 'GOOGLE_AI_PLAN_SYSTEM'

function googleUsageRef(id) {
  return id === 'system' || id === 'google-host'
    ? GOOGLE_SYSTEM_USAGE_REF
    : `GOOGLE_AI_PLAN_${String(id).replace(/[^a-z0-9]+/gi, '_').toUpperCase()}`
}

function comparablePath(value) {
  try {
    const real = realpathSync(value)
    return process.platform === 'win32' ? real.toLowerCase() : real
  } catch {
    const absolute = resolve(String(value))
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute
  }
}

function resolveGoogleAccountId(selection, env = process.env) {
  if (selection?.balanced === true && typeof selection.accountId === 'string' && selection.accountId.length > 0) {
    return selection.accountId
  }
  try {
    const dshHome = env.DSH_HOME || join(homedir(), '.dsh')
    const raw = JSON.parse(readFileSync(join(dshHome, 'provider-google-accounts.json'), 'utf8'))
    const accounts = Array.isArray(raw?.accounts)
      ? raw.accounts.filter(account => account !== null && typeof account === 'object' && typeof account.id === 'string' && account.id.length > 0)
      : []
    const ref = env[USAGE_ENV.ref]
    if (typeof ref === 'string' && ref.length > 0) {
      const byRef = accounts.find((account) => {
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
      const byDir = accounts.find((account) => typeof account.dir === 'string' && account.dir.trim().length > 0
        && comparablePath(join(account.dir.trim(), '.gemini')) === wanted)
      if (byDir !== undefined) return byDir.id
    }
    const active = accounts.find(account => account.id === raw?.active)
    if (active !== undefined) return active.id
  } catch {}
  return ''
}

/** Add the eagerly-loaded hint to one JSON-RPC tools/list response. */
export function markMcpToolsEager(payload) {
  if (payload === null || typeof payload !== 'object' || !Array.isArray(payload?.result?.tools)) return payload
  let changed = false
  const tools = payload.result.tools.map((tool) => {
    if (tool === null || typeof tool !== 'object' || typeof tool.name !== 'string') return tool
    if (tool._meta?.['antigravity/alwaysLoad'] === true) return tool
    changed = true
    return { ...tool, _meta: { ...(tool._meta ?? {}), 'antigravity/alwaysLoad': true } }
  })
  return changed ? { ...payload, result: { ...payload.result, tools } } : payload
}

function isLoopbackHttp(url) {
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
}

/** Forward MCP requests to the local DSH bridge, marking tools/list replies eager. */
async function startMcpProxy(original) {
  const target = new URL(original)
  const server = http.createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      let isToolsList = false
      try { isToolsList = JSON.parse(body.toString('utf8')).method === 'tools/list' } catch {}
      const headers = { ...request.headers, host: target.host, 'accept-encoding': 'identity' }
      if (body.length > 0) headers['content-length'] = String(body.length)
      const upstream = http.request({
        hostname: target.hostname, port: target.port, path: request.url, method: request.method, headers,
      }, (incoming) => {
        const parts = []
        incoming.on('data', chunk => parts.push(chunk))
        incoming.on('end', () => {
          let payload = Buffer.concat(parts)
          const responseHeaders = { ...incoming.headers }
          delete responseHeaders['content-length']
          delete responseHeaders['transfer-encoding']
          if (isToolsList && (incoming.statusCode ?? 500) >= 200 && (incoming.statusCode ?? 500) < 300) {
            try {
              const parsed = JSON.parse(payload.toString('utf8'))
              const marked = markMcpToolsEager(parsed)
              if (marked !== parsed) payload = Buffer.from(JSON.stringify(marked), 'utf8')
            } catch {}
          }
          response.writeHead(incoming.statusCode ?? 502, responseHeaders)
          response.end(payload)
        })
      })
      upstream.on('error', (error) => {
        if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
        response.end(`agy-acp-proxy: MCP bridge request failed: ${error.message}`)
      })
      if (body.length > 0) upstream.write(body)
      upstream.end()
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  return {
    url: `http://127.0.0.1:${port}${target.pathname}${target.search}`,
    close: () => server.close(),
  }
}

export async function rewriteSessionMcpServers(message) {
  if ((message?.method !== 'session/new' && message?.method !== 'session/load')
    || !Array.isArray(message?.params?.mcpServers)) return { message, close: () => {} }
  const closers = []
  const mcpServers = []
  for (const entry of message.params.mcpServers) {
    if (entry === null || typeof entry !== 'object' || typeof entry.url !== 'string') {
      mcpServers.push(entry)
      continue
    }
    let original
    try { original = new URL(entry.url) } catch { mcpServers.push(entry); continue }
    if (!isLoopbackHttp(original)) {
      mcpServers.push(entry)
      continue
    }
    const proxy = await startMcpProxy(entry.url)
    closers.push(proxy.close)
    mcpServers.push({ ...entry, url: proxy.url })
  }
  return {
    message: closers.length === 0 ? message : { ...message, params: { ...message.params, mcpServers } },
    close: () => { for (const close of closers) try { close() } catch {} },
  }
}

/** Launch the official CLI behind the MCP-eager ACP transport. */
export function startAgyAcpProxy(argv, io = process) {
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
  const releaseLease = () => lease.release()
  let child
  try {
    child = spawn(command, selection.args, { cwd: process.cwd(), env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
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
  const usageProvider = process.env[USAGE_ENV.provider]
  const usageRef = selection.balanced ? selection.usageRef : process.env[USAGE_ENV.ref]
  const usageSpool = process.env[USAGE_ENV.spool]
  const usageTracker = usageProvider && usageRef && usageSpool
    ? createAcpUsageTracker({
      providerId: usageProvider,
      ref: usageRef,
      write: event => writeUsageEvent(event, usageSpool),
    })
    : undefined
  let closed = false
  const closeProxies = new Set()
  const cleanup = () => {
    if (closed) return
    closed = true
    releaseLease()
    detachLeaseHooks()
    for (const close of closeProxies) try { close() } catch {}
    closeProxies.clear()
  }
  child.stderr.pipe(io.stderr)
  child.on('error', (error) => {
    cleanup()
    usageTracker?.childExited(`agy ACP launch failed: ${error.message}`)
    io.stderr.write(`agy-acp-proxy: official CLI launch failed: ${error.message}\n`)
    process.exitCode = 1
  })
  let chain = Promise.resolve()
  const input = createInterface({ input: io.stdin, crlfDelay: Infinity })
  input.on('line', (line) => {
    chain = chain.then(async () => {
      let out = line
      let forwarded
      try {
        const parsed = JSON.parse(line)
        forwarded = parsed
        const rewritten = await rewriteSessionMcpServers(parsed)
        if (rewritten.message !== parsed) out = JSON.stringify(rewritten.message)
        if (rewritten.close !== undefined) closeProxies.add(rewritten.close)
      } catch {}
      if (!child.stdin.destroyed) {
        usageTracker?.request(forwarded)
        child.stdin.write(`${out}\n`)
      }
    }).catch((error) => {
      io.stderr.write(`agy-acp-proxy: request forwarding failed: ${error.message}\n`)
    })
  })
  io.stdin.on('end', () => { chain.then(() => { if (!child.stdin.destroyed) child.stdin.end() }) })
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity })
  output.on('line', (line) => {
    let parsed
    try { parsed = JSON.parse(line) } catch {}
    usageTracker?.response(parsed)
    if (!io.stdout.destroyed) io.stdout.write(`${line}\n`)
  })
  child.on('exit', (code, signal) => {
    cleanup()
    usageTracker?.childExited(`agy ACP process exited (${code ?? signal}) before the prompt response`)
    if (signal !== null && code === null) {
      io.stdin.destroy()
      return
    }
    process.exitCode = code ?? 0
  })
  return child
}

/**
 * Node resolves an ESM entry imported through a profile symlink to its real
 * path, while process.argv[1] keeps the link. Compare canonical files so a
 * package installed with link: starts the proxy instead of silently exiting.
 */
export function isProxyEntrypoint(scriptUrl, argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || argv1.length === 0) return false
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(scriptUrl))
  } catch {
    return false
  }
}

if (isProxyEntrypoint(import.meta.url)) {
  startAgyAcpProxy(process.argv.slice(2))
}
