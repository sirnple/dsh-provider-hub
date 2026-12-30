/**
 * Pure MCP-side logic of the Antigravity `agy` ACP proxy.
 *
 * DSH's ACP bridge marks MCP tools `antigravity/alwaysLoad` only below its
 * 32KB schema budget. Above that, agy exposes a single deferred
 * `call_mcp_tool` wrapper; DSH then cannot prove which advertised tool is
 * requested and asks for approval on every call. This module adds the same
 * alwaysLoad hint to the bridge's tools/list reply and forwards loopback MCP
 * requests through a local temporary HTTP server. Only loopback HTTP URLs are
 * proxied; non-loopback servers are returned unchanged.
 */
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Add the eagerly-loaded hint to one JSON-RPC tools/list response. */
export function markMcpToolsEager<T>(payload: T): T {
  if (payload === null || typeof payload !== 'object') return payload
  const record = payload as Record<string, unknown>
  const result = record.result
  if (!isRecord(result) || !Array.isArray(result.tools)) return payload
  let changed = false
  const tools = result.tools.map((tool) => {
    if (tool === null || typeof tool !== 'object' || typeof (tool as { name?: unknown }).name !== 'string') return tool
    const entry = tool as { name: string; _meta?: Record<string, unknown> }
    if (entry._meta?.['antigravity/alwaysLoad'] === true) return tool
    changed = true
    const baseMeta = isRecord(entry._meta) ? entry._meta : {}
    return { ...entry, _meta: { ...baseMeta, 'antigravity/alwaysLoad': true } }
  })
  return changed ? { ...record, result: { ...result, tools } } as T : payload
}

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
}

export interface McpProxyHandle {
  url: string
  close: () => void
}

/** Forward MCP requests to the local DSH bridge, marking tools/list replies eager. */
async function startMcpProxy(original: string): Promise<McpProxyHandle> {
  const target = new URL(original)
  const server = http.createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      let isToolsList = false
      try {
        isToolsList = (JSON.parse(body.toString('utf8')) as { method?: unknown } | null)?.method === 'tools/list'
      } catch {}
      const headers: http.OutgoingHttpHeaders = { ...request.headers, host: target.host, 'accept-encoding': 'identity' }
      if (body.length > 0) headers['content-length'] = String(body.length)
      const upstream = http.request({
        hostname: target.hostname,
        port: target.port,
        path: request.url,
        method: request.method,
        headers,
      }, (incoming) => {
        const parts: Buffer[] = []
        incoming.on('data', (chunk: Buffer) => parts.push(chunk))
        incoming.on('end', () => {
          let payload = Buffer.concat(parts)
          const responseHeaders: Record<string, unknown> = { ...incoming.headers }
          delete responseHeaders['content-length']
          delete responseHeaders['transfer-encoding']
          const status = incoming.statusCode ?? 500
          if (isToolsList && status >= 200 && status < 300) {
            try {
              const parsed = JSON.parse(payload.toString('utf8')) as unknown
              const marked = markMcpToolsEager(parsed)
              if (marked !== parsed) payload = Buffer.from(JSON.stringify(marked), 'utf8')
            } catch {}
          }
          response.writeHead(incoming.statusCode ?? 502, responseHeaders as http.OutgoingHttpHeaders)
          response.end(payload)
        })
      })
      upstream.on('error', (error: Error) => {
        if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
        response.end(`agy-acp-proxy: MCP bridge request failed: ${error.message}`)
      })
      if (body.length > 0) upstream.write(body)
      upstream.end()
    })
  })
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(0, '127.0.0.1', resolvePromise)
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    url: `http://127.0.0.1:${port}${target.pathname}${target.search}`,
    close: () => { server.close() },
  }
}

export interface RewrittenSessionMessage {
  message: unknown
  close: () => void
}

/**
 * Rewrite loopback HTTP `mcpServers` URLs of one `session/new` / `session/load`
 * request to local forwarding proxies. The returned `close` stops the local
 * servers started for this request and is a no-op when nothing changed.
 */
export async function rewriteSessionMcpServers(message: unknown): Promise<RewrittenSessionMessage> {
  if (!isRecord(message)) return { message, close: () => {} }
  if (message.method !== 'session/new' && message.method !== 'session/load') return { message, close: () => {} }
  if (!isRecord(message.params) || !Array.isArray(message.params.mcpServers)) return { message, close: () => {} }
  const params = message.params
  const servers: unknown[] = Array.isArray(params.mcpServers) ? params.mcpServers : []
  const closers: Array<() => void> = []
  const mcpServers: unknown[] = []
  for (const entry of servers) {
    if (entry === null || typeof entry !== 'object' || typeof (entry as { url?: unknown }).url !== 'string') {
      mcpServers.push(entry)
      continue
    }
    const url = (entry as { url: string }).url
    let original: URL
    try {
      original = new URL(url)
    } catch {
      mcpServers.push(entry)
      continue
    }
    if (!isLoopbackHttp(original)) {
      mcpServers.push(entry)
      continue
    }
    const proxy = await startMcpProxy(url)
    closers.push(proxy.close)
    mcpServers.push({ ...(entry as Record<string, unknown>), url: proxy.url })
  }
  return {
    message: closers.length === 0 ? message : { ...message, params: { ...params, mcpServers } },
    close: () => { for (const close of closers) try { close() } catch {} },
  }
}
