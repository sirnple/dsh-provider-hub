/**
 * Native ChatGPT subscription access through the Codex OAuth device flow and
 * the ChatGPT Codex Responses backend. No API key or local gateway is used.
 * The only persisted state is the OAuth bundle in the Harness credential store.
 *
 * @module dsh-provider-hub/chatgpt
 */

import { randomUUID } from 'node:crypto'
import { classifyHttpFailure } from './failure-classification.js'

const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const ISSUER = 'https://auth.openai.com'
const DEVICE_START_URL = `${ISSUER}/api/accounts/deviceauth/usercode`
const DEVICE_POLL_URL = `${ISSUER}/api/accounts/deviceauth/token`
const TOKEN_URL = `${ISSUER}/oauth/token`
const VERIFICATION_URL = `${ISSUER}/codex/device`
const REDIRECT_URI = `${ISSUER}/deviceauth/callback`
const SCOPE = 'openid profile email offline_access'
const BASE_URL = 'https://chatgpt.com/backend-api/codex'
const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
const CLIENT_VERSION = '0.179.0'
const ORIGINATOR = 'codex_cli_rs'

export const CHATGPT_REF = 'CHATGPT_OAUTH'
export const CHATGPT_PROVIDER = 'chatgpt'

const DEFAULT_CONTEXT = 400_000
const DEFAULT_MAX_TOKENS = 128_000
const DEVICE_TTL_MS = 15 * 60_000
const FALLBACK_MODELS = ['gpt-5.3-codex', 'gpt-5.2-codex', 'gpt-5.1-codex-max', 'gpt-5.1-codex-mini', 'gpt-5-codex']

function optionalService(ctx, name) {
  try { return ctx.get(name) } catch { return undefined }
}

/** Decode unverified JWT payload claims for identity and expiry hints only. */
function jwtClaims(token) {
  if (typeof token !== 'string') return {}
  const part = token.split('.')[1]
  if (part === undefined) return {}
  try {
    const parsed = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function authClaims(claims) {
  const nested = claims?.['https://api.openai.com/auth']
  return nested !== null && typeof nested === 'object' ? nested : {}
}

export async function readChatGptTokens(ctx, ref = CHATGPT_REF) {
  const credentials = optionalService(ctx, 'credentials')
  if (typeof credentials?.resolve !== 'function') return undefined
  try {
    const hit = await credentials.resolve(ref)
    const raw = typeof hit?.value === 'string' ? hit.value : ''
    if (raw.length === 0) return undefined
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

async function saveChatGptTokens(ctx, tokens, ref = CHATGPT_REF) {
  const credentials = optionalService(ctx, 'credentials')
  if (typeof credentials?.set !== 'function') throw new Error('the credential store is unavailable')
  await credentials.set(ref, JSON.stringify(tokens))
}

export async function clearChatGptTokens(ctx, ref = CHATGPT_REF) {
  const credentials = optionalService(ctx, 'credentials')
  if (typeof credentials?.unset === 'function') await credentials.unset(ref)
}

async function postJson(url, value) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(value),
  })
  const text = await response.text()
  let body
  try { body = text.length === 0 ? undefined : JSON.parse(text) } catch { body = undefined }
  return { ok: response.ok, status: response.status, body }
}

async function postForm(url, form) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  })
  const text = await response.text()
  let body
  try { body = text.length === 0 ? undefined : JSON.parse(text) } catch { body = undefined }
  return { ok: response.ok, status: response.status, body }
}

function describeAuthFailure(answer, fallback) {
  const body = answer?.body
  if (typeof body?.error_description === 'string' && body.error_description.length > 0) return body.error_description
  if (typeof body?.error === 'string' && body.error.length > 0) return body.error
  if (typeof body?.message === 'string' && body.message.length > 0) return body.message
  return `${fallback} ${answer?.status ?? ''}`.trim()
}

/** Start the Codex device authorization; the UI renders userCode and verificationUri. */
export async function startChatGptDevice() {
  const answer = await postJson(DEVICE_START_URL, { client_id: CLIENT_ID })
  if (!answer.ok) {
    if (answer.status === 404) {
      throw new Error('Device code authentication for Codex is disabled. Enable it in ChatGPT Settings → Security, then try again.')
    }
    throw new Error(describeAuthFailure(answer, 'device endpoint answered'))
  }
  const body = answer.body ?? {}
  const deviceAuthId = typeof body.device_auth_id === 'string' ? body.device_auth_id : ''
  const userCode = typeof body.user_code === 'string' ? body.user_code : typeof body.usercode === 'string' ? body.usercode : ''
  if (deviceAuthId.length === 0 || userCode.length === 0) throw new Error('the device endpoint returned no usable code')
  const intervalSeconds = Math.max(2, Number(body.interval) || 5)
  const opaque = Buffer.from(JSON.stringify({ deviceAuthId, userCode }), 'utf8').toString('base64url')
  return {
    deviceCode: opaque,
    userCode,
    verificationUri: VERIFICATION_URL,
    intervalMs: intervalSeconds * 1000,
    expiresInMs: DEVICE_TTL_MS,
  }
}

function tokenRecord(payload, previous) {
  const accessToken = typeof payload?.access_token === 'string' ? payload.access_token : ''
  if (accessToken.length === 0) throw new Error('the ChatGPT token endpoint returned no access_token')
  const claims = jwtClaims(payload.id_token)
  const access = jwtClaims(accessToken)
  const nested = { ...authClaims(access), ...authClaims(claims) }
  const expires = Number(payload.expires_in)
  return {
    accessToken,
    refreshToken: typeof payload.refresh_token === 'string' && payload.refresh_token.length > 0
      ? payload.refresh_token
      : previous?.refreshToken,
    expiresAt: Date.now() + (Number.isFinite(expires) && expires > 0 ? expires : 3600) * 1000,
    email: typeof claims.email === 'string' && claims.email.length > 0 ? claims.email : previous?.email,
    userId: typeof claims.sub === 'string' ? claims.sub : previous?.userId,
    accountId: typeof nested.chatgpt_account_id === 'string'
      ? nested.chatgpt_account_id
      : previous?.accountId,
    plan: typeof nested.chatgpt_plan_type === 'string' ? nested.chatgpt_plan_type : previous?.plan,
    clientId: CLIENT_ID,
  }
}

function decodeDeviceCode(opaque) {
  try {
    const parsed = JSON.parse(Buffer.from(String(opaque), 'base64url').toString('utf8'))
    if (typeof parsed?.deviceAuthId !== 'string' || typeof parsed?.userCode !== 'string') throw new Error('bad device state')
    return parsed
  } catch {
    throw new Error('invalid ChatGPT device login state')
  }
}

/**
 * Poll once. The device backend first returns an authorization code and its
 * PKCE pair; the CLI then exchanges those for tokens at /oauth/token.
 */
export async function pollChatGptDevice(ctx, opaque, ref = CHATGPT_REF) {
  const pressed = decodeDeviceCode(opaque)
  const answer = await postJson(DEVICE_POLL_URL, { device_auth_id: pressed.deviceAuthId, user_code: pressed.userCode })
  if (answer.status === 403 || answer.status === 404) return { status: 'pending' }
  if (!answer.ok) return { status: 'failed', message: describeAuthFailure(answer, 'device authorization failed with HTTP') }
  const code = answer.body?.authorization_code
  const verifier = answer.body?.code_verifier
  if (typeof code !== 'string' || typeof verifier !== 'string') return { status: 'failed', message: 'the device endpoint returned no authorization code' }
  let exchange
  try {
    exchange = await postForm(TOKEN_URL, {
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    })
  } catch (error) {
    return { status: 'failed', message: String(error?.message ?? error).slice(0, 300) }
  }
  if (!exchange.ok) return { status: 'failed', message: describeAuthFailure(exchange, 'token endpoint answered') }
  let stored
  try {
    stored = tokenRecord(exchange.body, await readChatGptTokens(ctx, ref))
    await saveChatGptTokens(ctx, stored, ref)
  } catch (error) {
    return { status: 'failed', message: String(error?.message ?? error).slice(0, 300) }
  }
  return { status: 'ok', tokens: publicIdentity(stored) }
}

const refreshInFlight = new Map()

/** Refresh the access token close to expiry, sharing one rotating refresh with concurrent calls. */
export async function ensureChatGptTokens(ctx, ref = CHATGPT_REF) {
  const tokens = await readChatGptTokens(ctx, ref)
  if (tokens === undefined) return undefined
  if (typeof tokens.expiresAt === 'number' && tokens.expiresAt - Date.now() > 60_000) return tokens
  if (typeof tokens.refreshToken !== 'string' || tokens.refreshToken.length === 0) return tokens
  if (refreshInFlight.has(ref)) return await refreshInFlight.get(ref)
  const job = (async () => {
    const answer = await postForm(TOKEN_URL, {
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      refresh_token: tokens.refreshToken,
      scope: SCOPE,
    })
    if (!answer.ok) throw new Error(describeAuthFailure(answer, 'ChatGPT token refresh answered'))
    const stored = tokenRecord(answer.body, tokens)
    await saveChatGptTokens(ctx, stored, ref)
    return stored
  })()
  refreshInFlight.set(ref, job)
  try { return await job } finally { if (refreshInFlight.get(ref) === job) refreshInFlight.delete(ref) }
}

/** Never put access or refresh tokens in a route response. */
function publicIdentity(tokens) {
  return { email: tokens.email, userId: tokens.userId, accountId: tokens.accountId, plan: tokens.plan, expiresAt: tokens.expiresAt }
}

export function chatgptAccountIdentity(tokens) {
  if (tokens === undefined || tokens === null) return undefined
  if (typeof tokens.email === 'string' && tokens.email.trim().length > 0) return tokens.email.trim()
  const compact = typeof tokens.userId === 'string' ? tokens.userId.replace(/[^0-9a-z]/gi, '') : ''
  return compact.length >= 8 ? `ChatGPT · ${compact.slice(0, 8)}` : undefined
}

function storedBundle(raw) {
  let tokens
  try { tokens = JSON.parse(raw) } catch { throw new Error('the stored ChatGPT credential is not a token bundle') }
  if (tokens === null || typeof tokens !== 'object' || typeof tokens.accessToken !== 'string') {
    throw new Error('the stored ChatGPT credential has no access token')
  }
  return tokens
}

export function chatgptBillingFromBundle(raw) {
  const tokens = storedBundle(raw)
  return { plan: typeof tokens.plan === 'string' && tokens.plan.length > 0 ? tokens.plan : undefined }
}

/** Name a quota window by its actual duration, never by its primary/secondary position. */
function usageMeterId(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  if (seconds >= 4 * 3600 && seconds <= 6 * 3600) return 'fiveHour'
  if (seconds >= 6 * 86400 && seconds <= 8 * 86400) return 'weekly'
  if (seconds >= 27 * 86400 && seconds <= 32 * 86400) return 'monthly'
  return undefined
}

/**
 * Read the Codex subscription quota (the same source as Codex `/status`).
 * Only quota fields are returned; account ids, email and tokens stay private.
 */
export async function queryChatGptUsage(raw, ctx, ref = CHATGPT_REF) {
  let tokens = storedBundle(raw)
  if (ctx !== undefined) {
    try { tokens = (await ensureChatGptTokens(ctx, ref)) ?? tokens } catch { /* the stored token may still be usable briefly */ }
  }
  const headers = {
    authorization: `Bearer ${tokens.accessToken}`,
    accept: 'application/json',
    originator: ORIGINATOR,
    'user-agent': `codex_cli_rs/${CLIENT_VERSION} (Windows; x86_64)`,
  }
  if (typeof tokens.accountId === 'string' && tokens.accountId.length > 0) headers['chatgpt-account-id'] = tokens.accountId
  let response
  try {
    response = await fetch(USAGE_URL, { headers, signal: AbortSignal.timeout(15_000) })
  } catch (error) {
    throw new Error(`ChatGPT usage request failed: ${String(error?.message ?? error).slice(0, 160)}`)
  }
  if (!response.ok) throw new Error(`ChatGPT usage endpoint answered ${response.status}`)
  let body
  try { body = await response.json() } catch { throw new Error('ChatGPT usage endpoint returned invalid JSON') }
  if (body === null || typeof body !== 'object') throw new Error('ChatGPT usage endpoint returned no usage object')
  const plan = typeof body.plan_type === 'string' && body.plan_type.length > 0 ? body.plan_type : tokens.plan
  const limit = body.rate_limit
  const meters = []
  if (limit !== null && typeof limit === 'object') {
    const rateLimited = limit.limit_reached === true || limit.allowed === false
    const now = Date.now()
    for (const key of ['primary_window', 'secondary_window']) {
      const window = limit[key]
      if (window === null || typeof window !== 'object') continue
      const seconds = Number(window.limit_window_seconds)
      const id = usageMeterId(seconds)
      if (id === undefined || meters.some((meter) => meter.id === id)) continue
      const used = Number(window.used_percent)
      const percent = Number.isFinite(used) ? Math.min(100, Math.max(0, used)) : 0
      const resetAt = Number(window.reset_at)
      const resetAfter = Number(window.reset_after_seconds)
      const resetsAt = Number.isFinite(resetAt) && resetAt > 0
        ? new Date(resetAt * 1000).toISOString()
        : Number.isFinite(resetAfter) && resetAfter >= 0 ? new Date(now + resetAfter * 1000).toISOString() : undefined
      meters.push({
        id,
        percent,
        ...(resetsAt === undefined ? {} : { resetsAt }),
        status: rateLimited || percent >= 100 ? 'rate-limited' : 'ok',
      })
    }
  }
  return { plan, meters }
}

function codexHeaders(tokens, sessionId, stream) {
  const headers = {
    authorization: `Bearer ${tokens.accessToken}`,
    accept: stream ? 'text/event-stream' : 'application/json',
    originator: ORIGINATOR,
    'openai-beta': 'responses=experimental',
    'session_id': sessionId,
    'user-agent': `codex_cli_rs/${CLIENT_VERSION} (Windows; x86_64)`,
  }
  if (typeof tokens.accountId === 'string' && tokens.accountId.length > 0) headers['chatgpt-account-id'] = tokens.accountId
  return headers
}

async function codexJson(ctx, path, init = {}, ref = CHATGPT_REF) {
  const tokens = await ensureChatGptTokens(ctx, ref)
  if (tokens === undefined) throw new Error('ChatGPT is not signed in')
  const response = await fetch(`${BASE_URL}${path}`, { ...init, headers: { ...codexHeaders(tokens, randomUUID(), false), ...init.headers } })
  const text = await response.text()
  let body
  try { body = text.length === 0 ? undefined : JSON.parse(text) } catch { body = undefined }
  return { ok: response.ok, status: response.status, body, text }
}

/** Live entitlement roster with a conservative fallback when discovery is unavailable. */
export async function listChatGptModels(ctx, options = {}, ref = CHATGPT_REF) {
  let answer
  try {
    answer = await codexJson(ctx, `/models?client_version=${encodeURIComponent(CLIENT_VERSION)}`, {}, ref)
  } catch (error) {
    if (options.fallback === true) return FALLBACK_MODELS.map((id) => ({ id, name: id, contextWindow: DEFAULT_CONTEXT, maxTokens: DEFAULT_MAX_TOKENS }))
    throw error
  }
  if (!answer.ok) {
    if (options.fallback === true && answer.status >= 500) {
      return FALLBACK_MODELS.map((id) => ({ id, name: id, contextWindow: DEFAULT_CONTEXT, maxTokens: DEFAULT_MAX_TOKENS }))
    }
    throw new Error(`ChatGPT models endpoint answered ${answer.status}`)
  }
  const data = Array.isArray(answer.body?.models) ? answer.body.models : Array.isArray(answer.body?.data) ? answer.body.data : []
  const models = []
  const seen = new Set()
  for (const entry of data) {
    const id = typeof entry?.slug === 'string' ? entry.slug : typeof entry?.id === 'string' ? entry.id : ''
    if (id.length === 0 || entry?.hidden === true || entry?.visibility === 'hide' || seen.has(id)) continue
    seen.add(id)
    models.push({
      id,
      name: typeof entry.display_name === 'string' ? entry.display_name : typeof entry.name === 'string' ? entry.name : id,
      contextWindow: Number(entry.context_window ?? entry.contextWindow) || DEFAULT_CONTEXT,
      maxTokens: Number(entry.max_output_tokens ?? entry.maxTokens) || DEFAULT_MAX_TOKENS,
    })
  }
  if (models.length === 0) throw new Error('ChatGPT models endpoint listed no usable model')
  return models
}

/** Convert harness message blocks into Responses input; system text becomes instructions. */
function toResponsesRequest(messages, system) {
  const instructions = []
  if (typeof system === 'string' && system.length > 0) instructions.push(system)
  const input = []
  for (const message of Array.isArray(messages) ? messages : []) {
    const blocks = Array.isArray(message?.content) ? message.content : []
    if (message?.role === 'tool') {
      const output = blocks.filter((block) => block?.type === 'text').map((block) => block.text).join('\n')
      input.push({ type: 'function_call_output', call_id: String(message.toolCallId ?? message.source?.callId ?? ''), output })
      continue
    }
    if (message?.role === 'assistant') {
      for (const block of blocks) {
        if (block?.type === 'text' && block.text.length > 0) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: block.text }] })
        else if (block?.type === 'tool-call') input.push({ type: 'function_call', call_id: String(block.id), name: block.name, arguments: block.arguments ?? '{}' })
      }
      continue
    }
    const text = blocks.filter((block) => block?.type === 'text').map((block) => block.text).join('\n')
    if (text.length === 0) continue
    if (message?.role === 'system' || message?.role === 'developer') instructions.push(text)
    else input.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
  }
  return { input, instructions: instructions.join('\n\n') || 'You are a helpful assistant.' }
}

async function* sseFrames(body) {
  const decoder = new TextDecoder()
  let buffer = ''
  const reader = body.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        let event = ''
        const data = []
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).trim())
        }
        if (data.length > 0) yield { event, data: data.join('\n') }
        boundary = buffer.indexOf('\n\n')
      }
    }
  } finally {
    reader.releaseLock?.()
  }
}

/** One ChatGPT Codex call translated to the Harness chunk protocol. */
async function* chatgptStream(ctx, options, ref = CHATGPT_REF) {
  let tokens
  try { tokens = await ensureChatGptTokens(ctx, ref) } catch (error) {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: String(error?.message ?? error).slice(0, 300), code: 'AUTH' } } }
    return
  }
  if (tokens === undefined) {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: 'ChatGPT is not signed in', code: 'AUTH' } } }
    return
  }
  const sessionId = typeof options.sessionId === 'string' && options.sessionId.length > 0 ? options.sessionId : randomUUID()
  const converted = toResponsesRequest(options.messages, options.system)
  const body = {
    model: options.model,
    instructions: converted.instructions,
    input: converted.input,
    stream: true,
    store: false,
    prompt_cache_key: sessionId,
    include: ['reasoning.encrypted_content'],
  }
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.parameters ?? { type: 'object', properties: {} },
      strict: false,
    }))
    body.tool_choice = 'auto'
    body.parallel_tool_calls = true
  }
  if (typeof options.reasoningEffort === 'string') body.reasoning = { effort: options.reasoningEffort, summary: 'auto' }
  if (typeof options.maxTokens === 'number') body.max_output_tokens = options.maxTokens

  let response
  try {
    response = await fetch(`${BASE_URL}/responses`, {
      method: 'POST',
      headers: { ...codexHeaders(tokens, sessionId, true), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: options.signal,
    })
  } catch (error) {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: String(error?.message ?? error).slice(0, 300), code: 'TRANSPORT' } } }
    return
  }
  if (!response.ok || response.body === null) {
    const text = await response.text().catch(() => '')
    const code = classifyHttpFailure(response.status, text)
    yield { type: 'finish', reason: { kind: 'error', failure: { message: text.slice(0, 400) || `ChatGPT responses endpoint answered ${response.status}`, code, status: response.status } } }
    return
  }

  let nextIndex = 0
  const indexByItem = new Map()
  let sawToolCall = false
  const openBlock = (item) => {
    const existing = indexByItem.get(item)
    if (existing !== undefined) return existing
    const index = nextIndex
    nextIndex += 1
    indexByItem.set(item, index)
    return index
  }
  for await (const frame of sseFrames(response.body)) {
    if (frame.data === '[DONE]') continue
    let event
    try { event = JSON.parse(frame.data) } catch { continue }
    const type = frame.event || event.type || ''
    if (type === 'response.output_item.added') {
      const item = event.item ?? {}
      if (item.id === undefined) continue
      if (item.type === 'function_call') {
        sawToolCall = true
        const index = openBlock(item.id)
        yield { type: 'block-start', index, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index, id: String(item.call_id ?? item.id), name: String(item.name ?? '').replace(/^.*\./, ''), argumentsDelta: '' }
      } else if (item.type === 'message') {
        const index = openBlock(item.id)
        yield { type: 'block-start', index, blockType: 'text' }
      }
      continue
    }
    if (type === 'response.output_text.delta') {
      const index = indexByItem.get(event.item_id ?? '')
      if (index !== undefined && typeof event.delta === 'string' && event.delta.length > 0) yield { type: 'text-delta', index, text: event.delta }
      continue
    }
    if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      const key = event.item_id ?? 'reasoning'
      if (!indexByItem.has(key)) {
        const index = openBlock(key)
        yield { type: 'block-start', index, blockType: 'reasoning' }
      }
      if (typeof event.delta === 'string' && event.delta.length > 0) yield { type: 'reasoning-delta', index: indexByItem.get(key), text: event.delta }
      continue
    }
    if (type === 'response.function_call_arguments.delta') {
      const index = indexByItem.get(event.item_id ?? '')
      if (index !== undefined && typeof event.delta === 'string' && event.delta.length > 0) {
        yield { type: 'tool-call-delta', index, id: String(event.call_id ?? ''), argumentsDelta: event.delta }
      }
      continue
    }
    if (type === 'response.output_item.done') {
      const item = event.item ?? {}
      const index = indexByItem.get(item.id ?? '')
      if (index === undefined) continue
      if (item.type === 'function_call') {
        yield { type: 'block-end', index, block: { type: 'tool-call', id: String(item.call_id ?? item.id), name: String(item.name ?? '').replace(/^.*\./, ''), arguments: typeof item.arguments === 'string' ? item.arguments : '{}' } }
      } else if (item.type === 'message') {
        const text = Array.isArray(item.content) ? item.content.filter((part) => part?.type === 'output_text' || part?.type === 'text').map((part) => part.text ?? '').join('') : ''
        yield { type: 'block-end', index, block: { type: 'text', text } }
      }
      continue
    }
    if (type === 'response.completed' || type === 'response.incomplete') {
      const payload = event.response ?? {}
      if (payload.usage !== null && typeof payload.usage === 'object') {
        const rawInput = Number(payload.usage.input_tokens) || 0
        const cacheRead = Number(payload.usage.input_tokens_details?.cached_tokens) || 0
        const output = Number(payload.usage.output_tokens) || 0
        yield {
          type: 'usage',
          usage: {
            inputTokens: Math.max(0, rawInput - cacheRead),
            outputTokens: output,
            cacheReadTokens: cacheRead,
            totalTokens: rawInput + output,
          },
        }
      }
      yield { type: 'finish', reason: type === 'response.incomplete' ? { kind: 'max-tokens' } : sawToolCall ? { kind: 'tool-calls' } : { kind: 'stop' } }
      return
    }
    if (type === 'response.failed' || type === 'error') {
      const failure = event.response?.error ?? event.error ?? event
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: String(failure?.message ?? 'the ChatGPT request failed').slice(0, 400),
            code: typeof failure?.code === 'string' && failure.code.length > 0 ? failure.code.toUpperCase() : 'PI_AI_ERROR',
          },
        },
      }
      return
    }
  }
  yield { type: 'finish', reason: { kind: 'error', failure: { message: 'ChatGPT stream ended without response.completed', code: 'TRANSPORT' } } }
}

/** Verify sign-in, model discovery and one tiny streamed completion. */
export async function probeChatGpt(ctx, ref = CHATGPT_REF) {
  let tokens
  try { tokens = await ensureChatGptTokens(ctx, ref) } catch (error) {
    return { ok: false, stage: 'token', error: String(error?.message ?? error).slice(0, 300) }
  }
  if (tokens === undefined) return { ok: false, stage: 'auth', error: 'ChatGPT is not signed in' }
  let models
  try { models = await listChatGptModels(ctx, {}, ref) } catch (error) {
    return { ok: false, stage: 'models', error: String(error?.message ?? error).slice(0, 300) }
  }
  const model = models[0]?.id
  if (model === undefined) return { ok: false, stage: 'models', error: 'the account lists no usable model' }
  let sample = ''
  let finish
  try {
    for await (const chunk of chatgptStream(ctx, {
      model,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with pong.' }] }],
      maxTokens: 64,
    }, ref)) {
      if (chunk.type === 'text-delta') sample += chunk.text
      else if (chunk.type === 'finish') finish = chunk.reason
    }
  } catch (error) {
    return { ok: false, stage: 'transport', model, error: String(error?.message ?? error).slice(0, 300) }
  }
  if (finish?.kind === 'error') return { ok: false, stage: 'inference', model, error: String(finish.failure?.message ?? 'request failed').slice(0, 300) }
  return { ok: true, stage: 'ok', model, models: models.length, sample: sample.slice(0, 80), finish: finish?.kind }
}

export function createChatGptAdapter(resolveRef = () => CHATGPT_REF) {
  const providerInfo = (provider) => ({ id: provider, name: 'ChatGPT Subscription' })
  const resolveModel = async (provider, model) => ({
    provider,
    id: model,
    name: model,
    context: { contextWindow: DEFAULT_CONTEXT },
    defaultMaxTokens: DEFAULT_MAX_TOKENS,
    reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }], defaultEffort: 'medium' },
  })
  return {
    providerInfo,
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_provider, _model, image) => ({ width: image.width, height: image.height, maxBytes: 1024 * 1024 }),
    async listModels(provider) {
      const models = await listChatGptModels(this.ctx, { fallback: true }, this.accountRef())
      return models.map((model) => ({ provider, id: model.id, name: model.name, inputModalities: ['text', 'image'] }))
    },
    resolveModel,
    async prepareCall(provider, model) {
      return { model: await resolveModel(provider, model), stream: (options) => this.stream(options) }
    },
    async *stream(options) { yield* chatgptStream(this.ctx, options, this.accountRef(options?.sessionId)) },
    accountRef: resolveRef,
  }
}

export function bindChatGptAdapter(adapter, ctx, resolveRef) {
  adapter.ctx = ctx
  if (typeof resolveRef === 'function') adapter.accountRef = resolveRef
  return adapter
}
