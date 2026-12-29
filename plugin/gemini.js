/**
 * Native Google Gemini account access through Google OAuth and the Gemini Code
 * Assist backend used by the official Gemini CLI. No API key or local gateway
 * is used. The only persisted state is the OAuth bundle in the Harness
 * credential store under `GEMINI_OAUTH`.
 *
 * The OAuth client is supplied by the Host environment and is never embedded in
 * this package. The authorization-code flow uses PKCE S256 and the official
 * manual redirect `codeassist.google.com/authcode`.
 *
 * @module dsh-provider-hub/gemini
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { classifyHttpFailure } from './failure-classification.js'

const CLIENT_ID_ENV = 'DSH_PROVIDER_HUB_GEMINI_CLIENT_ID'
const CLIENT_SECRET_ENV = 'DSH_PROVIDER_HUB_GEMINI_CLIENT_SECRET'

function geminiOAuthClient() {
  const clientId = process.env[CLIENT_ID_ENV]?.trim()
  const clientSecret = process.env[CLIENT_SECRET_ENV]?.trim()
  if (!clientId || !clientSecret) {
    throw new Error(`Gemini OAuth is not configured; set ${CLIENT_ID_ENV} and ${CLIENT_SECRET_ENV}`)
  }
  return { clientId, clientSecret }
}
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
const REDIRECT_URI = 'https://codeassist.google.com/authcode'
const SCOPE = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
].join(' ')

const CODE_ASSIST_BASE = 'https://cloudcode-pa.googleapis.com/v1internal'
const CLIENT_VERSION = '0.74.1'
const USER_AGENT = `GeminiCLI/${CLIENT_VERSION} (win32; x64)`
const CORE_METADATA = { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' }
const LOGIN_TTL_MS = 10 * 60_000
const REFRESH_SKEW_MS = 60_000
const ONBOARD_POLL_MS = 5_000
const ONBOARD_MAX_POLLS = 12

export const GEMINI_REF = 'GEMINI_OAUTH'
export const GEMINI_PROVIDER = 'gemini-oauth'

const DEFAULT_CONTEXT = 1_048_576
const DEFAULT_MAX_TOKENS = 65_536
const REASONING_EFFORTS = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
]

/**
 * Models exposed by the current official Gemini CLI. Accounts differ in which
 * previews they can use; a rejected model is reported by the upstream request.
 */
export const GEMINI_MODELS = Object.freeze([
  Object.freeze({ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoning: false }),
  Object.freeze({ id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', reasoning: false }),
  Object.freeze({ id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', reasoning: false }),
  Object.freeze({ id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro (Preview)', reasoning: true }),
  Object.freeze({ id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash (Preview)', reasoning: true }),
  Object.freeze({ id: 'gemini-3-pro-preview', name: 'Gemini 3 Pro (Preview)', reasoning: true }),
  Object.freeze({ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', reasoning: false }),
  Object.freeze({ id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', reasoning: false }),
  Object.freeze({ id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite', reasoning: false }),
])

/** Pending authorization-code sessions, keyed by the OAuth state. */
const pendingLogins = new Map()

function optionalService(ctx, name) {
  try { return ctx.get(name) } catch { return undefined }
}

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

function storedBundle(raw) {
  let tokens
  try { tokens = JSON.parse(raw) } catch { throw new Error('the stored Gemini credential is not a token bundle') }
  if (tokens === null || typeof tokens !== 'object' || typeof tokens.accessToken !== 'string') {
    throw new Error('the stored Gemini credential has no access token')
  }
  return tokens
}

/** Read the stored token bundle; undefined when nobody signed in yet. */
export async function readGeminiTokens(ctx, ref = GEMINI_REF) {
  const credentials = optionalService(ctx, 'credentials')
  if (typeof credentials?.resolve !== 'function') return undefined
  try {
    const hit = await credentials.resolve(ref)
    const raw = typeof hit?.value === 'string' ? hit.value : ''
    return raw.length === 0 ? undefined : storedBundle(raw)
  } catch {
    return undefined
  }
}

async function saveGeminiTokens(ctx, tokens, ref = GEMINI_REF) {
  const credentials = optionalService(ctx, 'credentials')
  if (typeof credentials?.set !== 'function') throw new Error('the credential store is unavailable')
  await credentials.set(ref, JSON.stringify(tokens))
}

/** Drop the local bundle. Tokens are account credentials and never enter the ledger. */
export async function clearGeminiTokens(ctx, ref = GEMINI_REF) {
  const credentials = optionalService(ctx, 'credentials')
  if (typeof credentials?.unset === 'function') await credentials.unset(ref)
  pendingLogins.clear()
}

function publicIdentity(tokens) {
  return {
    email: tokens?.email,
    userId: tokens?.userId,
    expiresAt: tokens?.expiresAt,
    plan: tokens?.plan,
  }
}

export function geminiAccountIdentity(tokens) {
  if (tokens === undefined || tokens === null) return undefined
  if (typeof tokens.email === 'string' && tokens.email.trim().length > 0) return tokens.email.trim()
  const compact = typeof tokens.userId === 'string' ? tokens.userId.replace(/[^0-9a-z]/gi, '') : ''
  return compact.length >= 8 ? `Gemini · ${compact.slice(0, 8)}` : undefined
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
  return { ok: response.ok, status: response.status, body, text }
}

function oauthError(answer) {
  const code = typeof answer.body?.error === 'string' ? answer.body.error : ''
  const detail = typeof answer.body?.error_description === 'string' ? answer.body.error_description : ''
  return detail || code || `token endpoint answered ${answer.status}`
}

/** Start the official manual authorization-code flow; the verifier stays in the Host. */
export function startGeminiLogin() {
  const client = geminiOAuthClient()
  const now = Date.now()
  for (const [key, pending] of pendingLogins) {
    if (now - pending.createdAt > LOGIN_TTL_MS) pendingLogins.delete(key)
  }
  const state = randomBytes(32).toString('hex')
  const verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  pendingLogins.set(state, { verifier, redirectUri: REDIRECT_URI, createdAt: now, ...client })
  const query = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'select_account consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  return { flowId: state, authUrl: `${AUTHORIZE_URL}?${query.toString()}`, expiresInMs: LOGIN_TTL_MS }
}

async function storeTokenPayload(ctx, payload, previous, ref = GEMINI_REF, clientId = geminiOAuthClient().clientId) {
  const accessToken = typeof payload?.access_token === 'string' ? payload.access_token : ''
  if (accessToken.length === 0) throw new Error('the token endpoint returned no access_token')
  const refreshToken = typeof payload.refresh_token === 'string' && payload.refresh_token.length > 0
    ? payload.refresh_token
    : previous?.refreshToken
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
    throw new Error('the token endpoint returned no refresh_token; approve offline access and try again')
  }
  const claims = jwtClaims(payload.id_token ?? accessToken)
  const expiresIn = Number(payload.expires_in)
  const tokens = {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000,
    email: typeof claims.email === 'string' && claims.email.length > 0 ? claims.email : previous?.email,
    userId: typeof claims.sub === 'string' && claims.sub.length > 0 ? claims.sub : previous?.userId,
    projectId: previous?.projectId,
    plan: previous?.plan,
    clientId,
  }
  await saveGeminiTokens(ctx, tokens, ref)
  return tokens
}

/** Complete the authorization-code exchange with the pending PKCE verifier. */
export async function completeGeminiLogin(ctx, flowId, code, ref = GEMINI_REF) {
  const pending = pendingLogins.get(String(flowId ?? ''))
  if (pending === undefined || Date.now() - pending.createdAt > LOGIN_TTL_MS) {
    if (pending !== undefined) pendingLogins.delete(String(flowId))
    throw new Error('Gemini authorization session expired; start sign-in again')
  }
  const authorizationCode = String(code ?? '').replace(/\s+/g, '')
  if (authorizationCode.length === 0) throw new Error('paste the authorization code shown by Google')
  const client = geminiOAuthClient()
  if (pending.clientId !== client.clientId || pending.clientSecret !== client.clientSecret) {
    throw new Error('Gemini OAuth client changed; start sign-in again')
  }
  const answer = await postForm(TOKEN_URL, {
    grant_type: 'authorization_code',
    code: authorizationCode,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
  })
  if (!answer.ok) throw new Error(oauthError(answer))
  const stored = await storeTokenPayload(ctx, answer.body, await readGeminiTokens(ctx, ref), ref, client.clientId)
  pendingLogins.delete(String(flowId))
  return enrichGeminiIdentity(ctx, stored, ref)
}

/** Fetch the profile email through Google userinfo when the bundle has none. */
export async function enrichGeminiIdentity(ctx, tokens, ref = GEMINI_REF) {
  if (typeof tokens?.email === 'string' && tokens.email.length > 0 && typeof tokens.userId === 'string') return tokens
  try {
    const response = await fetch(USERINFO_URL, {
      headers: { authorization: `Bearer ${tokens.accessToken}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return tokens
    const info = await response.json()
    const email = typeof info?.email === 'string' && info.email.length > 0 ? info.email : tokens.email
    const userId = typeof info?.id === 'string' && info.id.length > 0
      ? info.id
      : typeof info?.sub === 'string' && info.sub.length > 0 ? info.sub : tokens.userId
    if (email === tokens.email && userId === tokens.userId) return tokens
    const next = { ...tokens, email, userId }
    await saveGeminiTokens(ctx, next, ref)
    return next
  } catch {
    return tokens
  }
}

/** Refresh an expired access token; a rotated refresh token replaces the stored one. */
export async function refreshGeminiTokens(ctx, tokens, ref = GEMINI_REF) {
  if (Number(tokens?.expiresAt) > Date.now() + REFRESH_SKEW_MS && typeof tokens.accessToken === 'string') return tokens
  if (typeof tokens?.refreshToken !== 'string' || tokens.refreshToken.length === 0) {
    throw new Error('Gemini sign-in has expired and has no refresh token')
  }
  const client = geminiOAuthClient()
  const answer = await postForm(TOKEN_URL, {
    grant_type: 'refresh_token',
    refresh_token: tokens.refreshToken,
    client_id: client.clientId,
    client_secret: client.clientSecret,
  })
  if (!answer.ok) throw new Error(oauthError(answer))
  return storeTokenPayload(ctx, answer.body, tokens, ref, client.clientId)
}

/** Return a usable bundle, refreshing it when it is at or near expiry. */
export async function ensureGeminiTokens(ctx, ref = GEMINI_REF) {
  const stored = await readGeminiTokens(ctx, ref)
  if (stored === undefined) return undefined
  return refreshGeminiTokens(ctx, stored, ref)
}

function codeAssistError(status, text) {
  let message = ''
  try {
    const parsed = JSON.parse(text)
    message = parsed?.error?.message ?? parsed?.message ?? ''
  } catch {
    message = text
  }
  const error = new Error(String(message || `Code Assist endpoint answered ${status}`).slice(0, 400))
  error.status = status
  return error
}

async function codeAssistPost(tokens, method, body, signal) {
  const response = await fetch(`${CODE_ASSIST_BASE}:${method}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokens.accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': USER_AGENT,
    },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
  const text = await response.text()
  if (!response.ok) throw codeAssistError(response.status, text)
  if (text.length === 0) return {}
  try { return JSON.parse(text) } catch { throw new Error(`${method} returned invalid JSON`) }
}

function projectFrom(value) {
  if (typeof value === 'string' && value.length > 0) return value
  if (value !== null && typeof value === 'object' && typeof value.id === 'string' && value.id.length > 0) return value.id
  return undefined
}

function planFrom(load, tier) {
  return (typeof load?.paidTier?.name === 'string' && load.paidTier.name)
    || (typeof load?.currentTier?.name === 'string' && load.currentTier.name)
    || (typeof tier?.name === 'string' && tier.name)
    || (typeof tier?.id === 'string' && tier.id)
    || undefined
}

async function ensureGeminiProject(ctx, tokens, ref = GEMINI_REF) {
  if (typeof tokens.projectId === 'string' && tokens.projectId.length > 0) return tokens
  const requestedProject = process.env.GOOGLE_CLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT_ID || undefined
  const metadata = { ...CORE_METADATA, ...(requestedProject === undefined ? {} : { duetProject: requestedProject }) }
  const load = await codeAssistPost(tokens, 'loadCodeAssist', {
    ...(requestedProject === undefined ? {} : { cloudaicompanionProject: requestedProject }),
    metadata,
  })
  let projectId = projectFrom(load?.cloudaicompanionProject) ?? requestedProject
  let tier = load?.paidTier ?? load?.currentTier ?? undefined
  if (projectId === undefined) {
    if (load?.currentTier !== undefined) throw new Error('Gemini account has no Code Assist project; set GOOGLE_CLOUD_PROJECT for this account')
    tier = Array.isArray(load?.allowedTiers) ? load.allowedTiers.find((item) => item?.isDefault === true) : undefined
    if (tier === undefined) tier = { id: 'legacy-tier', name: '' }
    const free = tier.id === 'free-tier'
    if (!free && requestedProject === undefined) {
      const reasons = Array.isArray(load?.ineligibleTiers)
        ? load.ineligibleTiers.map((item) => item?.reasonMessage).filter((item) => typeof item === 'string').join('; ')
        : ''
      throw new Error(reasons || 'Gemini account needs GOOGLE_CLOUD_PROJECT for its Code Assist tier')
    }
    const operation = await codeAssistPost(tokens, 'onboardUser', {
      tierId: tier.id ?? 'legacy-tier',
      ...(free || requestedProject === undefined ? {} : { cloudaicompanionProject: requestedProject }),
      metadata: free ? CORE_METADATA : { ...CORE_METADATA, duetProject: requestedProject },
    })
    let current = operation
    let polls = 0
    while (current?.done !== true && typeof current?.name === 'string' && current.name.length > 0 && polls < ONBOARD_MAX_POLLS) {
      await new Promise((resolve) => setTimeout(resolve, ONBOARD_POLL_MS))
      current = await codeAssistGet(tokens, current.name)
      polls += 1
    }
    projectId = projectFrom(current?.response?.cloudaicompanionProject)
      ?? projectFrom(current?.response?.cloudaicompanionProject?.id)
      ?? projectFrom(current?.cloudaicompanionProject)
      ?? requestedProject
    if (projectId === undefined) throw new Error('Gemini onboarding returned no Code Assist project')
  }
  const next = { ...tokens, projectId, ...(planFrom(load, tier) === undefined ? {} : { plan: planFrom(load, tier) }) }
  await saveGeminiTokens(ctx, next, ref)
  return next
}

async function codeAssistGet(tokens, operationName) {
  const url = `${CODE_ASSIST_BASE}/${String(operationName).replace(/^\/+/, '')}`
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${tokens.accessToken}`, accept: 'application/json', 'user-agent': USER_AGENT },
  })
  const text = await response.text()
  if (!response.ok) throw codeAssistError(response.status, text)
  try { return text.length === 0 ? {} : JSON.parse(text) } catch { throw new Error('onboarding operation returned invalid JSON') }
}

async function geminiAccount(ctx, ref) {
  const tokens = await ensureGeminiTokens(ctx, ref)
  if (tokens === undefined) return undefined
  return ensureGeminiProject(ctx, tokens, ref)
}

function toolNameTables(tools) {
  const toUpstream = new Map()
  const toLocal = new Map()
  for (const tool of Array.isArray(tools) ? tools : []) {
    const original = String(tool?.name ?? '')
    if (original.length === 0 || toUpstream.has(original)) continue
    let base = original.replace(/[^A-Za-z0-9_.-]/g, '_')
    if (!/^[A-Za-z_]/.test(base)) base = `_${base}`
    base = base.slice(0, 64)
    let name = base
    for (let suffix = 2; toLocal.has(name) && toLocal.get(name) !== original; suffix += 1) {
      const tail = `_${suffix}`
      name = `${base.slice(0, 64 - tail.length)}${tail}`
    }
    toUpstream.set(original, name)
    toLocal.set(name, original)
  }
  return { toUpstream, toLocal }
}

function cleanSchema(value) {
  if (Array.isArray(value)) return value.map(cleanSchema)
  if (value === null || typeof value !== 'object') return value
  const allowed = new Set(['type', 'description', 'title', 'enum', 'items', 'properties', 'required', 'anyOf', 'minimum', 'maximum', 'minItems', 'maxItems', 'nullable', 'format', 'minLength', 'maxLength', 'pattern'])
  const out = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'const') {
      out.enum = [raw]
      continue
    }
    if (!allowed.has(key)) continue
    if (key === 'type' && Array.isArray(raw)) {
      const first = raw.find((item) => typeof item === 'string' && item !== 'null')
      if (first !== undefined) out.type = first
      if (raw.includes('null')) out.nullable = true
    } else if (key === 'properties' && raw !== null && typeof raw === 'object') {
      out.properties = Object.fromEntries(Object.entries(raw).map(([name, schema]) => [name, cleanSchema(schema)]))
    } else if (key === 'items' || key === 'anyOf') {
      out[key] = cleanSchema(raw)
    } else if (key === 'required' && Array.isArray(raw)) {
      out.required = raw.filter((item) => typeof item === 'string')
    } else if (raw !== undefined) {
      out[key] = raw
    }
  }
  return out
}

function replaySignature(block, index) {
  const replay = block?.replay
  if (replay === null || typeof replay !== 'object') return undefined
  const entry = replay.blocks?.[index] ?? replay.signatures?.[String(index)]
  if (entry === null || typeof entry !== 'object') return undefined
  if (entry.type !== block.type || typeof entry.signature !== 'string' || entry.signature.length === 0) return undefined
  return entry.signature
}

function toGeminiContents(messages, system, names) {
  const instructions = []
  if (typeof system === 'string' && system.trim().length > 0) instructions.push(system)
  const contents = []
  const append = (role, parts, merge = false) => {
    if (parts.length === 0) return
    const last = contents[contents.length - 1]
    if (merge && last?.role === role) last.parts.push(...parts)
    else contents.push({ role, parts })
  }
  const idNames = new Map()
  for (const message of Array.isArray(messages) ? messages : []) {
    const blocks = Array.isArray(message?.content) ? message.content : []
    if (message?.role === 'system' || message?.role === 'developer') {
      const text = blocks.map((block) => typeof block?.text === 'string' ? block.text : '').filter(Boolean).join('\n')
      if (text.length > 0) instructions.push(text)
      continue
    }
    if (message?.role === 'tool') {
      const callId = String(message.toolCallId ?? message.source?.callId ?? '')
      const name = idNames.get(callId) ?? '_tool'
      const output = blocks.map((block) => typeof block?.text === 'string' ? block.text : '').filter(Boolean).join('\n')
      append('user', [{ functionResponse: { name, response: message.isError === true ? { error: output || 'Tool failed' } : { result: output } } }], true)
      continue
    }
    if (message?.role === 'assistant') {
      const parts = []
      const replay = message.source?.replayState
      for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index]
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
          const signature = replaySignature({ type: 'text', replay }, index)
          parts.push({ text: block.text, ...(signature === undefined ? {} : { thoughtSignature: signature }) })
        } else if (block?.type === 'reasoning' && typeof block.text === 'string' && block.text.length > 0) {
          const signature = replaySignature({ type: 'reasoning', replay }, index)
          if (signature !== undefined) parts.push({ text: block.text, thought: true, thoughtSignature: signature })
        } else if (block?.type === 'tool-call') {
          const name = names.toUpstream.get(String(block.name)) ?? toolNameForHistory(block.name)
          let args = {}
          try {
            const parsed = JSON.parse(String(block.arguments ?? '{}'))
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed
          } catch {}
          const signature = replaySignature({ type: 'tool-call', replay }, index)
          parts.push({ functionCall: { name, args }, ...(signature === undefined ? {} : { thoughtSignature: signature }) })
          if (typeof block.id === 'string' && block.id.length > 0) idNames.set(block.id, name)
        }
      }
      append('model', parts)
      continue
    }
    const parts = blocks
      .filter((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0)
      .map((block) => ({ text: block.text }))
    append('user', parts)
  }
  return { contents, systemInstruction: instructions.length === 0 ? undefined : { parts: [{ text: instructions.join('\n\n') }] } }
}

function toolNameForHistory(name) {
  let base = String(name ?? 'tool').replace(/[^A-Za-z0-9_.-]/g, '_')
  if (!/^[A-Za-z_]/.test(base)) base = `_${base}`
  return base.slice(0, 64)
}

function generationConfig(options) {
  const config = {}
  if (typeof options.temperature === 'number' && Number.isFinite(options.temperature)) config.temperature = options.temperature
  if (typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens) && options.maxTokens > 0) {
    config.maxOutputTokens = Math.floor(options.maxTokens)
  }
  if (typeof options.reasoningEffort === 'string' && /^gemini-3(?:\.|-|$)/.test(String(options.model))) {
    const level = options.reasoningEffort === 'low' ? 'LOW' : 'HIGH'
    config.thinkingConfig = { includeThoughts: true, thinkingLevel: level }
  }
  return Object.keys(config).length === 0 ? undefined : config
}

async function* sseFrames(body) {
  const decoder = new TextDecoder()
  let buffer = ''
  const reader = body.getReader()
  const parse = (frame) => {
    let event = ''
    const data = []
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trim())
    }
    return data.length === 0 ? undefined : { event, data: data.join('\n') }
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        buffer += decoder.decode()
        buffer = buffer.replace(/\r\n/g, '\n')
        break
      }
      buffer += decoder.decode(value, { stream: true })
      // Normalize the accumulated buffer, not only the newest chunk: a CRLF
      // pair may straddle two network reads.
      buffer = buffer.replace(/\r\n/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const frame = parse(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + 2)
        if (frame !== undefined) yield frame
        boundary = buffer.indexOf('\n\n')
      }
    }
    const tail = parse(buffer.replace(/\r\n/g, '\n'))
    if (tail !== undefined) yield tail
  } finally {
    reader.releaseLock?.()
  }
}

function failureForStatus(status, body) {
  return classifyHttpFailure(status, body)
}

function summarise(text, status) {
  try {
    const parsed = JSON.parse(text)
    const message = parsed?.error?.message ?? parsed?.error ?? parsed?.message
    if (typeof message === 'string' && message.length > 0) return message.slice(0, 300)
  } catch {}
  return text.length > 0 ? text.slice(0, 300) : `Code Assist answered ${status}`
}

/** One Gemini account call translated into the DSH streaming chunk protocol. */
export async function* geminiStream(ctx, options, ref = GEMINI_REF) {
  let tokens
  try {
    tokens = await geminiAccount(ctx, ref)
  } catch (error) {
    yield {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: {
          message: String(error?.message ?? error).slice(0, 300),
  code: Number.isFinite(error?.status) ? classifyHttpFailure(error.status, error?.body ?? error?.message) : 'SERVER',
          ...(typeof error?.status === 'number' ? { status: error.status } : {}),
        },
      },
    }
    return
  }
  if (tokens === undefined) {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: 'Gemini is not signed in', code: 'AUTH' } } }
    return
  }
  const names = toolNameTables(options.tools)
  const converted = toGeminiContents(options.messages, options.system, names)
  const request = {
    ...(converted.systemInstruction === undefined ? {} : { systemInstruction: converted.systemInstruction }),
    contents: converted.contents,
  }
  const generation = generationConfig(options)
  if (generation !== undefined) request.generationConfig = generation
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    request.tools = [{
      functionDeclarations: options.tools
        .filter((tool) => typeof tool?.name === 'string' && tool.name.length > 0)
        .map((tool) => ({
          name: names.toUpstream.get(tool.name),
          description: String(tool.description ?? ''),
          parameters: cleanSchema(tool.parameters ?? { type: 'object', properties: {} }),
        })),
    }]
    request.toolConfig = { functionCallingConfig: { mode: 'AUTO' } }
  }
  if (typeof options.sessionId === 'string' && options.sessionId.length > 0) request.session_id = options.sessionId
  const body = { model: String(options.model), project: tokens.projectId, user_prompt_id: randomUUID(), request }

  let response
  try {
    response = await fetch(`${CODE_ASSIST_BASE}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokens.accessToken}`,
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify(body),
      signal: options.signal,
    })
  } catch (error) {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: String(error?.message ?? error).slice(0, 400), code: 'TRANSPORT' } } }
    return
  }
  if (!response.ok || response.body === null) {
    const text = await response.text().catch(() => '')
    yield {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: { message: text.slice(0, 400) || `Gemini endpoint answered ${response.status}`, code: failureForStatus(response.status, text), status: response.status },
      },
    }
    return
  }

  let nextIndex = 0
  let active
  let sawToolCall = false
  let finishReason = ''
  let usage
  let pendingSignature
  const signatures = {}
  const blockTypes = {}
  const closeActive = () => {
    if (active === undefined) return []
    const closed = active
    active = undefined
    return [{ type: 'block-end', index: closed.index, block: { type: closed.type, text: closed.text } }]
  }
  const ensureActive = (type) => {
    if (active?.type === type) return []
    const events = closeActive()
    const block = { type, text: '', index: nextIndex }
    nextIndex += 1
    active = block
    if (pendingSignature !== undefined) {
      signatures[String(block.index)] = { type, signature: pendingSignature }
      pendingSignature = undefined
    }
    blockTypes[String(block.index)] = type
    events.push({ type: 'block-start', index: block.index, blockType: type })
    return events
  }
  const rememberSignature = (part, index) => {
    if (typeof part?.thoughtSignature === 'string' && part.thoughtSignature.length > 0) {
      signatures[String(index)] = { type: signatures[String(index)]?.type ?? (part.thought === true ? 'reasoning' : part.functionCall !== undefined ? 'tool-call' : 'text'), signature: part.thoughtSignature }
    }
  }
  try {
    for await (const frame of sseFrames(response.body)) {
      if (frame.data === '[DONE]') break
      let event
      try { event = JSON.parse(frame.data) } catch { continue }
      if (event?.error !== undefined) {
        const status = Number(event.error.code)
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              message: String(event.error.message ?? 'Gemini stream failed').slice(0, 400),
              code: Number.isFinite(status) && status > 0 ? failureForStatus(status, event.error) : 'SERVER',
              ...(Number.isFinite(status) && status > 0 ? { status } : {}),
            },
          },
        }
        return
      }
      const payload = event?.response ?? event
      const candidate = Array.isArray(payload?.candidates) ? payload.candidates[0] : undefined
      const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []
      for (const part of parts) {
        if (typeof part?.text === 'string' && part.text.length > 0) {
          const kind = part.thought === true ? 'reasoning' : 'text'
          for (const chunk of ensureActive(kind)) yield chunk
          if (active === undefined) continue
          active.text += part.text
          rememberSignature(part, active.index)
          yield { type: kind === 'reasoning' ? 'reasoning-delta' : 'text-delta', index: active.index, text: part.text }
          continue
        }
        if (part?.functionCall !== undefined && part.functionCall !== null) {
          for (const chunk of closeActive()) yield chunk
          const index = nextIndex
          nextIndex += 1
          blockTypes[String(index)] = 'tool-call'
          const call = part.functionCall
          const upstreamName = String(call.name ?? 'tool')
          const name = names.toLocal.get(upstreamName) ?? upstreamName
          const id = typeof call.id === 'string' && call.id.length > 0 ? call.id : `call_${randomUUID().replace(/-/g, '')}`
          const serialized = JSON.stringify(call.args !== null && typeof call.args === 'object' ? call.args : {})
          rememberSignature(part, index)
          sawToolCall = true
          yield { type: 'block-start', index, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index, id, name, argumentsDelta: serialized }
          yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: serialized } }
          continue
        }
        if (typeof part?.thoughtSignature === 'string' && part.thoughtSignature.length > 0) {
          if (active !== undefined) signatures[String(active.index)] = { type: active.type, signature: part.thoughtSignature }
          else pendingSignature = part.thoughtSignature
        }
      }
      if (typeof candidate?.finishReason === 'string' && candidate.finishReason.length > 0) finishReason = candidate.finishReason
      const meta = payload?.usageMetadata
      if (meta !== null && typeof meta === 'object') {
        const thoughts = Number(meta.thoughtsTokenCount) || 0
        const candidates = Number(meta.candidatesTokenCount) || 0
        const rawInput = Number(meta.promptTokenCount) || 0
        const cacheRead = Number(meta.cachedContentTokenCount) || 0
        usage = {
          inputTokens: Math.max(0, rawInput - cacheRead),
          outputTokens: candidates + thoughts,
          cacheReadTokens: cacheRead,
          totalTokens: Number(meta.totalTokenCount) || rawInput + candidates + thoughts,
        }
      }
    }
  } catch (error) {
    for (const chunk of closeActive()) yield chunk
    yield { type: 'finish', reason: { kind: 'error', failure: { message: String(error?.message ?? error).slice(0, 400), code: 'TRANSPORT' } } }
    return
  }
  for (const chunk of closeActive()) yield chunk
  if (usage !== undefined) yield { type: 'usage', usage }
  let reason
  if (finishReason === 'MAX_TOKENS') reason = { kind: 'max-tokens' }
  else if (finishReason === '' || finishReason === 'STOP' || finishReason === 'FINISH_REASON_STOP') reason = { kind: sawToolCall ? 'tool-calls' : 'stop' }
  else {
    reason = {
      kind: 'error',
      failure: {
        message: ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(finishReason)
          ? `Gemini stopped this response: ${finishReason}`
          : `Gemini finished with ${finishReason}`,
        code: ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(finishReason) ? 'CONTENT_FILTER' : 'SERVER',
      },
    }
  }
  // Include one entry per emitted block so the DSH BlockAssembler can drop the
  // matching entry when MAX_TOKENS discards a tool-call block from history.
  const replayBlocks = Array.from({ length: nextIndex }, (_, index) => signatures[String(index)] ?? { type: blockTypes[String(index)] })
  const replayState = Object.keys(signatures).length === 0
    ? undefined
    : { version: 1, kind: 'gemini-thought-signatures', signatures, blocks: replayBlocks }
  yield { type: 'finish', reason, ...(replayState === undefined ? {} : { replayState }) }
}

/**
 * Gemini Code Assist quota buckets. The response reports remaining fractions
 * per model; DSH displays consumed percentages, so each bucket becomes
 * `100 * (1 - remainingFraction)` with its own reset and model label.
 */
export async function queryGeminiQuota(raw, ctx, ref = GEMINI_REF) {
  let tokens = storedBundle(raw)
  if (ctx !== undefined) {
    try { tokens = (await geminiAccount(ctx, ref)) ?? tokens } catch {}
  }
  if (typeof tokens.projectId !== 'string' || tokens.projectId.length === 0) throw new Error('Gemini account has no Code Assist project')
  const response = await fetch(`${CODE_ASSIST_BASE}:retrieveUserQuota`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokens.accessToken}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'user-agent': USER_AGENT,
    },
    body: JSON.stringify({ project: tokens.projectId }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Gemini quota endpoint answered ${response.status}`)
  let answer
  try { answer = await response.json() } catch { throw new Error('Gemini quota endpoint returned invalid JSON') }
  if (answer === null || typeof answer !== 'object') throw new Error('Gemini quota endpoint returned no quota object')
  const meters = []
  const seen = new Map()
  for (const bucket of Array.isArray(answer.buckets) ? answer.buckets : []) {
    const modelId = typeof bucket?.modelId === 'string' ? bucket.modelId.trim() : ''
    if (modelId.length === 0) continue
    let fraction = Number(bucket.remainingFraction)
    if (!Number.isFinite(fraction) && Number(bucket.remainingAmount) <= 0) fraction = 0
    if (!Number.isFinite(fraction)) continue
    fraction = Math.min(1, Math.max(0, fraction))
    const tokenType = typeof bucket.tokenType === 'string' && bucket.tokenType.length > 0 ? bucket.tokenType : ''
    const id = `gemini:${modelId}${tokenType.length > 0 && tokenType !== 'REQUESTS' ? `:${tokenType}` : ''}`
    const percent = Math.round((1 - fraction) * 10_000) / 100
    const reset = typeof bucket.resetTime === 'string' && Number.isFinite(Date.parse(bucket.resetTime))
      ? new Date(bucket.resetTime).toISOString()
      : undefined
    const meter = {
      id,
      label: `${modelId}${tokenType.length > 0 && tokenType !== 'REQUESTS' ? ` · ${tokenType}` : ''}`,
      percent,
      ...(reset === undefined ? {} : { resetsAt: reset }),
      status: fraction <= 0 ? 'rate-limited' : 'ok',
    }
    if (seen.has(id)) {
      const position = seen.get(id)
      if (meters[position].percent < meter.percent) meters[position] = meter
    } else if (meters.length < 8) {
      seen.set(id, meters.length)
      meters.push(meter)
    }
  }
  return { plan: tokens.plan, meters }
}

/** Verify sign-in, project setup, and one tiny streamed completion. */
export async function probeGemini(ctx, ref = GEMINI_REF) {
  let tokens
  try { tokens = await geminiAccount(ctx, ref) } catch (error) {
    const message = String(error?.message ?? error).slice(0, 300)
    return { ok: false, stage: error?.status === 401 || error?.status === 403 ? 'token' : 'project', error: message }
  }
  if (tokens === undefined) return { ok: false, stage: 'auth', error: 'Gemini is not signed in' }
  const model = 'gemini-2.5-flash'
  let sample = ''
  let finish
  try {
    for await (const chunk of geminiStream(ctx, {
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
  if (finish?.kind === 'error') {
    return {
      ok: false,
      stage: 'inference',
      model,
      ...(typeof finish.failure?.status === 'number' ? { status: finish.failure.status } : {}),
      error: String(finish.failure?.message ?? 'request failed').slice(0, 300),
    }
  }
  return { ok: true, stage: 'ok', model, models: GEMINI_MODELS.length, sample: sample.slice(0, 80), finish: finish?.kind }
}

/** The `llm` adapter object (duck-typed LlmAdapter). */
export function createGeminiAdapter(resolveRef = () => GEMINI_REF) {
  const providerInfo = (provider) => ({ id: provider, name: 'Gemini' })
  const resolveModel = async (provider, model) => {
    const known = GEMINI_MODELS.find((item) => item.id === model)
    return {
      provider,
      id: model,
      name: known?.name ?? model,
      context: { contextWindow: DEFAULT_CONTEXT },
      defaultMaxTokens: DEFAULT_MAX_TOKENS,
      ...(known?.reasoning === true
        ? { reasoning: { efforts: REASONING_EFFORTS, defaultEffort: 'high' } }
        : {}),
    }
  }
  return {
    providerInfo,
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_provider, _model, image) => ({ width: image.width, height: image.height, maxBytes: 1024 * 1024 }),
    async listModels(provider) {
      return GEMINI_MODELS.map((model) => ({ provider, id: model.id, name: model.name, inputModalities: ['text'] }))
    },
    resolveModel,
    async prepareCall(provider, model) {
      return { model: await resolveModel(provider, model), stream: (options) => this.stream(options) }
    },
    async *stream(options) { yield* geminiStream(this.ctx, options, this.accountRef()) },
    accountRef: resolveRef,
  }
}

/** Bind the adapter to one plugin context. */
export function bindGeminiAdapter(adapter, ctx, resolveRef) {
  adapter.ctx = ctx
  if (typeof resolveRef === 'function') adapter.accountRef = resolveRef
  return adapter
}

/** Public identity fields safe for route responses. */
export { publicIdentity as geminiPublicIdentity }
