/**
 * Official-file downloader with manual redirect validation, timeout, byte cap
 * and SHA-256 / SHA-512 hashing. The User-Agent carries the real package
 * version read from the shipped package.json.
 */
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AgentClientError,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  MAX_DOWNLOAD_BYTES,
  MAX_REDIRECTS,
  fail,
} from './catalog.js'

function resolveAgentClientsUserAgent(): string {
  try {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8'))
    const version = typeof pkg?.version === 'string' ? pkg.version.trim() : ''
    if (version.length > 0) return `dsh-provider-hub-agent-clients/${version}`
  } catch {}
  return 'dsh-provider-hub-agent-clients/0.0.0'
}

/** `dsh-provider-hub-agent-clients/<package version>` for outgoing requests. */
export const AGENT_CLIENTS_USER_AGENT: string = resolveAgentClientsUserAgent()

const OFFICIAL_REDIRECT_HOSTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'github.com': Object.freeze([
    'release-assets.githubusercontent.com',
    'objects.githubusercontent.com',
    'github-releases.githubusercontent.com',
  ]),
  'www.github.com': Object.freeze([
    'release-assets.githubusercontent.com',
    'objects.githubusercontent.com',
    'github-releases.githubusercontent.com',
  ]),
})

function readHeader(headers: any, name: string): string {
  if (headers === undefined || headers === null) return ''
  if (typeof headers.get === 'function') {
    const value = headers.get(name)
    return value === null || value === undefined ? '' : String(value)
  }
  const wanted = String(name).toLowerCase()
  if (typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === wanted && value !== undefined && value !== null) return String(Array.isArray(value) ? value[0] : value)
    }
  }
  return ''
}

export function allowedDownloadHosts(archiveUrl: unknown): string[] {
  try {
    const host = new URL(String(archiveUrl)).hostname.toLowerCase()
    const hosts = new Set([host])
    for (const extra of OFFICIAL_REDIRECT_HOSTS[host] ?? []) hosts.add(extra)
    return [...hosts]
  } catch {
    return []
  }
}

/**
 * Enforce the production download policy: https: only and only hosts declared
 * by the registry entry (plus documented GitHub release redirect hosts).
 * `allowTestHttp` is a test-only escape hatch that still rejects non-HTTP(S).
 */
export function validateDownloadUrl(url: unknown, { allowTestHttp = false, allowedHosts = [] }: any = {}): string {
  let parsed: URL
  try { parsed = new URL(String(url)) } catch { throw fail(400, 'UNSAFE_DOWNLOAD_URL', `下载地址无效：${String(url)}`) }
  const protocol = parsed.protocol.toLowerCase()
  const host = parsed.hostname.toLowerCase()
  if (allowTestHttp) {
    if (protocol !== 'http:' && protocol !== 'https:') throw fail(400, 'UNSAFE_DOWNLOAD_URL', `测试模式仅允许 http:/https: 下载地址，收到：${protocol}`)
    return parsed.toString()
  }
  if (protocol !== 'https:') throw fail(400, 'UNSAFE_DOWNLOAD_URL', `下载地址必须使用 https:，收到：${protocol}//${host}`)
  if (parsed.username.length > 0 || parsed.password.length > 0) throw fail(400, 'UNSAFE_DOWNLOAD_URL', '下载地址不允许携带凭据。')
  const list = Array.isArray(allowedHosts) ? allowedHosts.map((item: any) => String(item).toLowerCase()) : []
  if (!list.includes(host)) throw fail(400, 'UNSAFE_DOWNLOAD_URL', `下载主机 ${host} 不在官方分发源白名单内（${list.join(', ') || '空'}）。`)
  return parsed.toString()
}

function raceWithAbort<T>(promise: Promise<T> | T, signal: AbortSignal, abortError: () => AgentClientError): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false
    const onAbort = (): void => { if (settled) return; settled = true; rejectPromise(abortError()) }
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then((value) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolvePromise(value)
    }, (error) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      rejectPromise(error)
    })
  })
}

async function consumeResponseBody(
  response: any,
  writeChunk: (chunk: any) => void,
  signal: AbortSignal,
  abortError: () => AgentClientError,
): Promise<void> {
  const body = response?.body
  if (body === undefined || body === null) {
    if (typeof response?.arrayBuffer === 'function') { writeChunk(new Uint8Array(await response.arrayBuffer())); return }
    if (typeof response?.text === 'function') { writeChunk(Buffer.from(await response.text(), 'utf8')); return }
    return
  }
  if (typeof body.getReader === 'function') {
    const reader = body.getReader()
    const onAbort = (): void => { try { reader.cancel().catch(() => {}) } catch {} }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      for (;;) {
        if (signal.aborted) throw abortError()
        const { done, value } = await raceWithAbort(reader.read() as Promise<any>, signal, abortError)
        if (done) break
        if (value !== undefined) writeChunk(value)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      try { reader.releaseLock?.() } catch {}
    }
    return
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const iterator = body[Symbol.asyncIterator]()
    const onAbort = (): void => { try { iterator.return?.() } catch {} }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      for (;;) {
        if (signal.aborted) throw abortError()
        const { done, value } = await raceWithAbort(iterator.next() as Promise<any>, signal, abortError)
        if (done) break
        if (value !== undefined) writeChunk(value)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    return
  }
  if (typeof body.on === 'function') {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      let settled = false
      const failOnce = (error: any): void => { if (settled) return; settled = true; signal.removeEventListener('abort', onAbort); rejectPromise(error) }
      const onAbort = (): void => { try { body.destroy?.() } catch {}; failOnce(abortError()) }
      signal.addEventListener('abort', onAbort, { once: true })
      body.on('data', (chunk: any) => {
        if (settled) return
        if (signal.aborted) { failOnce(abortError()); return }
        try { writeChunk(chunk) } catch (error) { failOnce(error) }
      })
      body.on('end', () => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolvePromise()
      })
      body.on('error', (error: any) => failOnce(error))
      if (signal.aborted) onAbort()
    })
    return
  }
  if (typeof body.arrayBuffer === 'function') { writeChunk(new Uint8Array(await body.arrayBuffer())); return }
  if (body instanceof Uint8Array) { writeChunk(body); return }
  throw fail(502, 'DOWNLOAD_FAILED', '无法读取下载响应流。')
}

/**
 * Download one official file to destPath. Follows at most `maxRedirects`
 * redirects manually, re-validating every hop, streams into a SHA-256 hash,
 * enforces a hard timeout / byte cap and removes the partial file on failure.
 */
export async function downloadOfficialFile({
  url, destPath, allowedHosts = [], fetchImpl = globalThis.fetch, allowTestHttp = false,
  maxBytes = MAX_DOWNLOAD_BYTES, timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS, maxRedirects = MAX_REDIRECTS,
  signal, onProgress, headers,
}: any = {}): Promise<{ sha256: string; sha512: string; bytes: number; totalBytes: number; finalUrl: string }> {
  if (typeof fetchImpl !== 'function') throw fail(500, 'FETCH_UNAVAILABLE', '当前运行环境没有可用的 fetch 实现，无法下载官方客户端。')
  let currentUrl = validateDownloadUrl(url, { allowTestHttp, allowedHosts })
  const controller = new AbortController()
  const externalAbort = (): void => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', externalAbort, { once: true })
  }
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, Math.max(1, Number(timeoutMs) || DEFAULT_DOWNLOAD_TIMEOUT_MS))
  const abortError = () => (timedOut
    ? fail(504, 'DOWNLOAD_TIMEOUT', `下载超时（${timeoutMs} ms）：${currentUrl}`)
    : fail(499, 'CANCELLED', '任务已取消'))
  let fd: number | undefined
  try {
    let response: any
    for (let hop = 0; ; hop += 1) {
      if (controller.signal.aborted) throw abortError()
      let pending: any
      try {
        pending = fetchImpl(currentUrl, {
          redirect: 'manual',
          signal: controller.signal,
          headers: { 'user-agent': AGENT_CLIENTS_USER_AGENT, ...(headers ?? {}) },
        })
      } catch (error: any) {
        if (controller.signal.aborted) throw abortError()
        throw fail(502, 'DOWNLOAD_FAILED', `下载失败：${String(error?.message ?? error).slice(0, 300)}`)
      }
      try {
        response = await raceWithAbort(Promise.resolve(pending), controller.signal, abortError)
      } catch (error: any) {
        if (error instanceof AgentClientError) throw error
        if (controller.signal.aborted) throw abortError()
        throw fail(502, 'DOWNLOAD_FAILED', `下载失败：${String(error?.message ?? error).slice(0, 300)}`)
      }
      const status = Number(response?.status ?? 0)
      if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
        const location = readHeader(response?.headers, 'location')
        if (location.length === 0) throw fail(502, 'BAD_REDIRECT', `HTTP ${status} 重定向缺少 Location：${currentUrl}`)
        if (hop >= maxRedirects) throw fail(502, 'TOO_MANY_REDIRECTS', `下载重定向次数超过上限 ${maxRedirects}：${currentUrl}`)
        let next: string
        try { next = new URL(location, currentUrl).toString() } catch { throw fail(502, 'BAD_REDIRECT', `重定向地址无效：${location}`) }
        currentUrl = validateDownloadUrl(next, { allowTestHttp, allowedHosts })
        continue
      }
      break
    }
    const status = Number(response?.status ?? 0)
    if (status < 200 || status >= 300) throw fail(502, 'DOWNLOAD_HTTP_ERROR', `下载失败：HTTP ${status} ${currentUrl}`)
    const contentLength = Number(readHeader(response?.headers, 'content-length'))
    const declaredTotal = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0
    if (declaredTotal > maxBytes) throw fail(413, 'DOWNLOAD_TOO_LARGE', `下载体积 ${declaredTotal} 字节超过上限 ${maxBytes} 字节：${currentUrl}`)
    const hash = createHash('sha256')
    const hash512 = createHash('sha512')
    let bytes = 0
    if (typeof destPath === 'string' && destPath.length > 0) {
      mkdirSync(dirname(destPath), { recursive: true })
      fd = openSync(destPath, 'w')
    }
    const writeChunk = (chunk: any): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += buffer.length
      if (bytes > maxBytes) throw fail(413, 'DOWNLOAD_TOO_LARGE', `下载体积超过上限 ${maxBytes} 字节：${currentUrl}`)
      hash.update(buffer)
      hash512.update(buffer)
      if (fd !== undefined) writeSync(fd, buffer)
      if (typeof onProgress === 'function') {
        onProgress({
          bytesDownloaded: bytes,
          totalBytes: declaredTotal,
          percent: declaredTotal > 0 ? Math.min(100, Math.round((bytes / declaredTotal) * 10000) / 100) : 0,
        })
      }
    }
    try {
      await consumeResponseBody(response, writeChunk, controller.signal, abortError)
    } catch (error: any) {
      if (error instanceof AgentClientError) throw error
      if (controller.signal.aborted) throw abortError()
      throw fail(502, 'DOWNLOAD_FAILED', `读取下载数据失败：${String(error?.message ?? error).slice(0, 300)}`)
    }
    if (fd !== undefined) { closeSync(fd); fd = undefined }
    if (typeof onProgress === 'function') {
      onProgress({ bytesDownloaded: bytes, totalBytes: declaredTotal > 0 ? declaredTotal : bytes, percent: 100 })
    }
    return { sha256: hash.digest('hex'), sha512: hash512.digest('hex'), bytes, totalBytes: declaredTotal > 0 ? declaredTotal : bytes, finalUrl: currentUrl }
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd) } catch {} }
    if (typeof destPath === 'string' && destPath.length > 0) { try { rmSync(destPath, { force: true }) } catch {} }
    if (error instanceof AgentClientError) throw error
    if (controller.signal.aborted) throw abortError()
    throw fail(502, 'DOWNLOAD_FAILED', `下载失败：${String((error as any)?.message ?? error).slice(0, 300)}`)
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', externalAbort)
  }
}
