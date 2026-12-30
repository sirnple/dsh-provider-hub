// Offline protocol tests for the native Google Gemini account adapter.
// All Google endpoints are local fetch fixtures; no real account or network is used.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  GEMINI_MODELS,
  GEMINI_PROVIDER,
  GEMINI_REF,
  bindGeminiAdapter,
  clearGeminiTokens,
  completeGeminiLogin,
  createGeminiAdapter,
  ensureGeminiTokens,
  geminiAccountIdentity,
  geminiStream,
  probeGemini,
  queryGeminiQuota,
  readGeminiTokens,
  refreshGeminiTokens,
  startGeminiLogin,
} from '../../plugin/gemini.js'

const testClientId = 'fixture-client.apps.googleusercontent.com'
const testClientSecret = 'fixture-client-secret'
process.env.DSH_PROVIDER_HUB_GEMINI_CLIENT_ID = testClientId
process.env.DSH_PROVIDER_HUB_GEMINI_CLIENT_SECRET = testClientSecret
const realFetch = globalThis.fetch
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const sse = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
const fresh = (extra = {}) => ({
  accessToken: 'ya29.fixture-access',
  refreshToken: 'fixture-refresh-original',
  expiresAt: Date.now() + 3600_000,
  email: 'gemini-fixture@example.test',
  userId: 'google-user-123456789',
  projectId: 'gemini-project-fixture',
  plan: 'Free tier',
  ...extra,
})

function host(initial) {
  const values = new Map(initial === undefined ? [] : [[GEMINI_REF, JSON.stringify(initial)]])
  const credentials = {
    async resolve(ref) { return values.has(ref) ? { value: values.get(ref) } : undefined },
    async set(ref, value) { values.set(ref, value) },
    async unset(ref) { values.delete(ref) },
  }
  return { values, ctx: { get: (name) => name === 'credentials' ? credentials : undefined } }
}

async function collect(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

try {
  {
    const { ctx, values } = host()
    const started = startGeminiLogin()
    const url = new URL(started.authUrl)
    assert.equal(`${url.origin}${url.pathname}`, 'https://accounts.google.com/o/oauth2/v2/auth')
    assert.equal(url.searchParams.get('client_id'), testClientId)
    assert.equal(url.searchParams.get('redirect_uri'), 'https://codeassist.google.com/authcode')
    assert.equal(url.searchParams.get('response_type'), 'code')
    assert.equal(url.searchParams.get('access_type'), 'offline')
    assert.equal(url.searchParams.get('prompt'), 'select_account consent')
    assert.equal(url.searchParams.get('state'), started.flowId)
    assert.equal(started.flowId.length, 64)
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(url.searchParams.get('code_challenge').length, 43)
    assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile')
    assert.equal(started.authUrl.includes('code_verifier'), false)
    assert.equal(started.expiresInMs, 600_000)

    const requests = []
    globalThis.fetch = async (target, init) => {
      const href = String(target)
      requests.push({ href, init })
      if (href === 'https://oauth2.googleapis.com/token') {
        const form = new URLSearchParams(String(init.body))
        assert.equal(form.get('grant_type'), 'authorization_code')
        assert.equal(form.get('code'), '4/fixture-code')
        assert.equal(form.get('redirect_uri'), 'https://codeassist.google.com/authcode')
        assert.equal(form.get('client_id'), url.searchParams.get('client_id'))
        assert.equal(form.get('client_secret'), testClientSecret)
        const verifier = form.get('code_verifier')
        assert.equal(verifier.length, 64)
        assert.equal(createHash('sha256').update(verifier).digest('base64url'), url.searchParams.get('code_challenge'))
        return json({ access_token: 'ya29.first', expires_in: 3599, refresh_token: 'refresh-first', token_type: 'Bearer', scope: url.searchParams.get('scope') })
      }
      if (href === 'https://www.googleapis.com/oauth2/v2/userinfo') {
        assert.equal(init.headers.authorization, 'Bearer ya29.first')
        return json({ email: 'Gemini.Person@Example.Test', id: '108765432109876543210' })
      }
      throw new Error(`unexpected fetch ${href}`)
    }
    const profile = await completeGeminiLogin(ctx, started.flowId, '  4/ fixture-code\n')
    assert.equal(profile.email, 'Gemini.Person@Example.Test')
    assert.equal(profile.userId, '108765432109876543210')
    assert.equal(requests.length, 2)
    assert.equal(requests[0].init.method, 'POST')
    assert.equal(requests[0].init.headers['content-type'], 'application/x-www-form-urlencoded')
    const stored = await readGeminiTokens(ctx)
    assert.equal(stored.accessToken, 'ya29.first')
    assert.equal(stored.refreshToken, 'refresh-first')
    assert.equal(stored.email, 'Gemini.Person@Example.Test')
    assert.ok(stored.expiresAt > Date.now() + 3500_000)
    assert.equal(geminiAccountIdentity(stored), 'Gemini.Person@Example.Test')
    assert.equal(geminiAccountIdentity({ userId: 'not-an-id' }), undefined)
    await assert.rejects(() => completeGeminiLogin(ctx, started.flowId, '4/replay'), /expired/)
    assert.equal(JSON.parse(values.get(GEMINI_REF)).accessToken, 'ya29.first')
  }

  {
    const { ctx } = host()
    const started = startGeminiLogin()
    let attempts = 0
    globalThis.fetch = async (target) => {
      const href = String(target)
      if (href === 'https://oauth2.googleapis.com/token') {
        attempts += 1
        return attempts === 1
          ? json({ error: 'invalid_grant', error_description: 'Bad Request: malformed authorization code' }, 400)
          : json({ access_token: 'ya29.retry', expires_in: 3600, refresh_token: 'refresh-retry' })
      }
      if (href.endsWith('/userinfo')) return json({ email: 'retry@example.test', id: 'user-retry' })
      throw new Error(`unexpected fetch ${href}`)
    }
    await assert.rejects(() => completeGeminiLogin(ctx, started.flowId, 'bad-code'), /malformed authorization code/)
    const ok = await completeGeminiLogin(ctx, started.flowId, 'good-code')
    assert.equal(ok.email, 'retry@example.test')
    assert.equal(attempts, 2)
    await assert.rejects(() => completeGeminiLogin(ctx, 'unknown-flow', 'code'), /expired/)
  }

  {
    const initial = fresh({ accessToken: 'ya29.stale', expiresAt: Date.now() - 5, refreshToken: 'refresh-old' })
    const { ctx, values } = host(initial)
    const seen = []
    globalThis.fetch = async (target, init) => {
      assert.equal(String(target), 'https://oauth2.googleapis.com/token')
      const form = new URLSearchParams(String(init.body))
      seen.push(form)
      if (seen.length === 1) return json({ access_token: 'ya29.rotated', expires_in: 3600, refresh_token: 'refresh-rotated' })
      return json({ access_token: 'ya29.rotated-again', expires_in: 7200 })
    }
    const refreshed = await ensureGeminiTokens(ctx)
    assert.equal(refreshed.accessToken, 'ya29.rotated')
    assert.equal(refreshed.refreshToken, 'refresh-rotated')
    assert.equal(refreshed.email, initial.email)
    assert.equal(refreshed.projectId, initial.projectId)
    assert.equal(refreshed.plan, initial.plan)
    assert.equal(seen[0].get('grant_type'), 'refresh_token')
    assert.equal(seen[0].get('refresh_token'), 'refresh-old')
    const preserved = await refreshGeminiTokens(ctx, { ...refreshed, expiresAt: 0 }, GEMINI_REF)
    assert.equal(preserved.accessToken, 'ya29.rotated-again')
    assert.equal(preserved.refreshToken, 'refresh-rotated')
    assert.equal(seen[1].get('refresh_token'), 'refresh-rotated')
    assert.equal(JSON.parse(values.get(GEMINI_REF)).refreshToken, 'refresh-rotated')
    await assert.rejects(() => refreshGeminiTokens(ctx, { ...preserved, expiresAt: 0, refreshToken: '' }), /no refresh token/)
    await clearGeminiTokens(ctx)
    assert.equal(await readGeminiTokens(ctx), undefined)
  }

  {
    const { ctx } = host({ accessToken: 'ya29.onboard', refreshToken: 'r-onboard', expiresAt: Date.now() + 3600_000 })
    const calls = []
    globalThis.fetch = async (target, init) => {
      const href = String(target)
      calls.push({ href, init })
      if (href === 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist') {
        const body = JSON.parse(init.body)
        assert.equal(body.metadata.ideType, 'IDE_UNSPECIFIED')
        assert.equal(body.metadata.pluginType, 'GEMINI')
        assert.equal(body.cloudaicompanionProject, undefined)
        return json({ allowedTiers: [{ id: 'free-tier', name: 'Free', isDefault: true }], ineligibleTiers: [] })
      }
      if (href === 'https://cloudcode-pa.googleapis.com/v1internal:onboardUser') {
        const body = JSON.parse(init.body)
        assert.equal(body.tierId, 'free-tier')
        assert.equal(body.cloudaicompanionProject, undefined)
        assert.equal(body.metadata.pluginType, 'GEMINI')
        return json({ name: 'operations/onboard-fixture', done: true, response: { cloudaicompanionProject: { id: 'managed-free-project' } } })
      }
      if (href === 'https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse') {
        assert.equal(init.headers.authorization, 'Bearer ya29.onboard')
        const body = JSON.parse(init.body)
        assert.equal(body.project, 'managed-free-project')
        assert.equal(body.model, 'gemini-2.5-flash')
        assert.equal(body.request.contents[0].parts[0].text, 'Reply with pong.')
        assert.equal(body.request.generationConfig.maxOutputTokens, 64)
        return new Response(sse([
          { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'pong' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 } } },
        ]), { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      throw new Error(`unexpected fetch ${href}`)
    }
    const result = await probeGemini(ctx)
    assert.deepEqual(result, { ok: true, stage: 'ok', model: 'gemini-2.5-flash', models: GEMINI_MODELS.length, sample: 'pong', finish: 'stop' })
    assert.deepEqual(calls.map((call) => call.href.split(':').pop()), ['loadCodeAssist', 'onboardUser', 'streamGenerateContent?alt=sse'])
    const stored = await readGeminiTokens(ctx)
    assert.equal(stored.projectId, 'managed-free-project')
    assert.equal(stored.plan, 'Free')

    const adapter = bindGeminiAdapter(createGeminiAdapter(), ctx, () => GEMINI_REF)
    assert.equal(GEMINI_PROVIDER, 'gemini-oauth')
    assert.deepEqual(adapter.providerInfo(GEMINI_PROVIDER), { id: GEMINI_PROVIDER, name: 'Gemini' })
    const listed = await adapter.listModels(GEMINI_PROVIDER)
    assert.equal(listed.length, GEMINI_MODELS.length)
    assert.ok(listed.every((model) => model.provider === GEMINI_PROVIDER && model.inputModalities[0] === 'text'))
    const pro = await adapter.resolveModel(GEMINI_PROVIDER, 'gemini-3.1-pro-preview')
    assert.equal(pro.context.contextWindow, 1_048_576)
    assert.equal(pro.defaultMaxTokens, 65_536)
    assert.deepEqual(pro.reasoning.efforts.map((effort) => effort.id), ['low', 'medium', 'high'])
    assert.equal((await adapter.resolveModel(GEMINI_PROVIDER, 'gemini-2.5-flash')).reasoning, undefined)
    const prepared = await adapter.prepareCall(GEMINI_PROVIDER, 'gemini-2.5-flash')
    const fromAdapter = await collect(prepared.stream({ model: 'gemini-2.5-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with pong.' }] }], maxTokens: 64 }))
    assert.equal(fromAdapter.find((chunk) => chunk.type === 'text-delta').text, 'pong')
    assert.equal(fromAdapter.at(-1).reason.kind, 'stop')
  }

  {
    const { ctx } = host({ accessToken: 'ya29.existing', refreshToken: 'r', expiresAt: Date.now() + 3600_000 })
    const methods = []
    globalThis.fetch = async (target, init) => {
      const href = String(target)
      methods.push(href.split(':').pop())
      if (href.endsWith(':loadCodeAssist')) {
        return json({ cloudaicompanionProject: 'existing-project-42', paidTier: { id: 'standard-tier', name: 'Google AI Pro' }, currentTier: { id: 'standard-tier', name: 'Standard' } })
      }
      if (href.endsWith(':streamGenerateContent?alt=sse')) {
        const body = JSON.parse(init.body)
        assert.equal(body.project, 'existing-project-42')
        return new Response(sse([{ response: { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] } }]), { status: 200 })
      }
      throw new Error(`unexpected fetch ${href}`)
    }
    const chunks = await collect(geminiStream(ctx, { model: 'gemini-2.5-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }] }))
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.deepEqual(methods, ['loadCodeAssist', 'streamGenerateContent?alt=sse'])
    const stored = await readGeminiTokens(ctx)
    assert.equal(stored.projectId, 'existing-project-42')
    assert.equal(stored.plan, 'Google AI Pro')
  }

  {
    const { ctx } = host(fresh())
    let captured
    globalThis.fetch = async (target, init) => {
      assert.equal(String(target), 'https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse')
      captured = { init, body: JSON.parse(init.body) }
      return new Response(sse([
        { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'Think', thought: true, thoughtSignature: 'sig-think' }, { text: 'Hel' }] } }] } },
        { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'lo', thoughtSignature: 'sig-text' }] } }] } },
        { response: { candidates: [{ content: { role: 'model', parts: [{ text: ' more' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5, thoughtsTokenCount: 3, cachedContentTokenCount: 2, totalTokenCount: 28 } } },
      ]), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    const chunks = await collect(geminiStream(ctx, {
      model: 'gemini-3.1-pro-preview',
      system: 'You are concise.',
      messages: [
        { role: 'developer', content: [{ type: 'text', text: 'Use tools carefully.' }] },
        { role: 'user', content: [{ type: 'text', text: 'Say hello.' }] },
      ],
      tools: [{
        name: 'mcp__fs/read',
        description: 'Read a file',
        parameters: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: ['string', 'null'] },
            mode: { const: 'text' },
          },
          required: ['path'],
        },
      }],
      maxTokens: 256,
      temperature: 0.2,
      reasoningEffort: 'medium',
      sessionId: 'session-fixture',
    }))
    assert.equal(captured.init.method, 'POST')
    assert.equal(captured.init.headers.authorization, 'Bearer ya29.fixture-access')
    assert.equal(captured.body.model, 'gemini-3.1-pro-preview')
    assert.equal(captured.body.project, 'gemini-project-fixture')
    assert.match(captured.body.user_prompt_id, /^[0-9a-f-]{36}$/)
    const request = captured.body.request
    assert.equal(request.session_id, 'session-fixture')
    assert.equal(request.systemInstruction.parts[0].text, 'You are concise.\n\nUse tools carefully.')
    assert.deepEqual(request.contents, [{ role: 'user', parts: [{ text: 'Say hello.' }] }])
    assert.deepEqual(request.generationConfig, { maxOutputTokens: 256, temperature: 0.2, thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' } })
    assert.deepEqual(request.tools, [{
      functionDeclarations: [{
        name: 'mcp__fs_read',
        description: 'Read a file',
        parameters: { type: 'object', properties: { path: { type: 'string', nullable: true }, mode: { enum: ['text'] } }, required: ['path'] },
      }],
    }])
    assert.deepEqual(request.toolConfig, { functionCallingConfig: { mode: 'AUTO' } })
    assert.deepEqual(chunks, [
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'Think' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Think' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'Hel' },
      { type: 'text-delta', index: 1, text: 'lo' },
      { type: 'text-delta', index: 1, text: ' more' },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'Hello more' } },
      { type: 'usage', usage: { inputTokens: 18, outputTokens: 8, cacheReadTokens: 2, totalTokens: 28 } },
      { type: 'finish', reason: { kind: 'stop' }, replayState: { version: 1, kind: 'gemini-thought-signatures', signatures: { 0: { type: 'reasoning', signature: 'sig-think' }, 1: { type: 'text', signature: 'sig-text' } }, blocks: [{ type: 'reasoning', signature: 'sig-think' }, { type: 'text', signature: 'sig-text' }] } },
    ])
  }

  {
    const { ctx } = host(fresh())
    let callCount = 0
    let secondBody
    globalThis.fetch = async (_target, init) => {
      callCount += 1
      const body = JSON.parse(init.body)
      if (callCount === 1) {
        return new Response(sse([
          { response: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'mcp__fs_read', args: { path: 'a.txt' } }, thoughtSignature: 'sig-call' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 } } },
        ]), { status: 200 })
      }
      secondBody = body
      return new Response(sse([{ response: { candidates: [{ content: { role: 'model', parts: [{ text: 'Done' }] }, finishReason: 'STOP' }] } }]), { status: 200 })
    }
    const tools = [{ name: 'mcp__fs/read', description: 'Read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]
    const first = await collect(geminiStream(ctx, { model: 'gemini-3.1-pro-preview', messages: [{ role: 'user', content: [{ type: 'text', text: 'Read a.txt' }] }], tools }))
    const start = first.find((chunk) => chunk.type === 'block-start' && chunk.blockType === 'tool-call')
    const delta = first.find((chunk) => chunk.type === 'tool-call-delta')
    const end = first.find((chunk) => chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    assert.equal(delta.name, 'mcp__fs/read')
    assert.equal(delta.argumentsDelta, '{"path":"a.txt"}')
    assert.equal(end.block.id, delta.id)
    assert.ok(delta.id.startsWith('call_'))
    assert.equal(start.index, end.index)
    const finish = first.at(-1)
    assert.deepEqual(finish.reason, { kind: 'tool-calls' })
    assert.deepEqual(finish.replayState.signatures, { 0: { type: 'tool-call', signature: 'sig-call' } })
    assert.deepEqual(finish.replayState.blocks, [{ type: 'tool-call', signature: 'sig-call' }])
    assert.deepEqual(first.find((chunk) => chunk.type === 'usage').usage, { inputTokens: 10, outputTokens: 4, cacheReadTokens: 0, totalTokens: 14 })

    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'Read a.txt' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: delta.id, name: 'mcp__fs/read', arguments: '{"path":"a.txt"}' }], source: { kind: 'model', provider: GEMINI_PROVIDER, model: 'gemini-3.1-pro-preview', replayState: finish.replayState } },
      { role: 'tool', toolCallId: delta.id, content: [{ type: 'text', text: 'file contents' }] },
      { role: 'user', content: [{ type: 'text', text: 'Summarize it.' }] },
    ]
    const second = await collect(geminiStream(ctx, { model: 'gemini-3.1-pro-preview', messages, tools }))
    assert.equal(second.at(-1).reason.kind, 'stop')
    assert.deepEqual(secondBody.request.contents, [
      { role: 'user', parts: [{ text: 'Read a.txt' }] },
      { role: 'model', parts: [{ functionCall: { name: 'mcp__fs_read', args: { path: 'a.txt' } }, thoughtSignature: 'sig-call' }] },
      { role: 'user', parts: [{ functionResponse: { name: 'mcp__fs_read', response: { result: 'file contents' } } }] },
      { role: 'user', parts: [{ text: 'Summarize it.' }] },
    ])
  }

  {
    const { ctx } = host(fresh())
    const run = async (answer) => {
      globalThis.fetch = typeof answer === 'function' ? answer : async () => answer
      const chunks = await collect(geminiStream(ctx, { model: 'gemini-3.5-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }] }))
      return chunks.at(-1)
    }
    let result = await run(new Response(sse([{ response: { candidates: [{ content: { parts: [{ text: 'cut' }] }, finishReason: 'MAX_TOKENS' }] } }]), { status: 200 }))
    assert.deepEqual(result.reason, { kind: 'max-tokens' })
    result = await run(new Response(sse([{ response: { candidates: [{ content: { parts: [{ text: 'blocked' }] }, finishReason: 'SAFETY' }] } }]), { status: 200 }))
    assert.equal(result.reason.kind, 'error')
    assert.equal(result.reason.failure.code, 'CONTENT_FILTER')
    result = await run(new Response(JSON.stringify({ error: { code: 429, message: 'Resource exhausted: quota' } }), { status: 429 }))
    assert.equal(result.reason.failure.code, 'RATE_LIMIT')
    assert.equal(result.reason.failure.status, 429)
    assert.match(result.reason.failure.message, /Resource exhausted/)
    result = await run(new Response('{"error":{"message":"forbidden"}}', { status: 403 }))
    assert.equal(result.reason.failure.code, 'UPSTREAM_AUTHZ_UNKNOWN')
    result = await run(new Response('{"error":{"message":"backend unavailable"}}', { status: 503 }))
    assert.equal(result.reason.failure.code, 'SERVER')
    result = await run(new Response(sse([{ error: { code: 401, message: 'stream token rejected' } }]), { status: 200 }))
    assert.equal(result.reason.failure.code, 'AUTH')
    result = await run(async () => { throw new TypeError('fetch failed') })
    assert.equal(result.reason.failure.code, 'TRANSPORT')
    assert.equal(result.reason.failure.message, 'fetch failed')
  }

  {
    const raw = JSON.stringify(fresh())
    let captured
    globalThis.fetch = async (target, init) => {
      captured = { target: String(target), init, body: JSON.parse(init.body) }
      return json({
        buckets: [
          { modelId: 'gemini-2.5-pro', remainingFraction: 0.25, remainingAmount: '25', tokenType: 'REQUESTS', resetTime: '2026-12-22T00:00:00Z' },
          { modelId: 'gemini-3.5-flash', remainingFraction: 0, remainingAmount: '0', resetTime: '2026-12-22T01:00:00.000Z' },
          { modelId: 'gemini-2.5-pro', remainingFraction: 0.1, remainingAmount: '10', resetTime: '2026-12-22T00:00:00Z' },
          { modelId: '', remainingFraction: 1 },
          { modelId: 'gemini-2.5-flash', remainingFraction: 'not-a-number' },
        ],
      })
    }
    const billing = await queryGeminiQuota(raw, undefined)
    assert.equal(captured.target, 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota')
    assert.equal(captured.init.method, 'POST')
    assert.equal(captured.init.headers.authorization, 'Bearer ya29.fixture-access')
    assert.deepEqual(captured.body, { project: 'gemini-project-fixture' })
    assert.equal(billing.plan, 'Free tier')
    assert.deepEqual(billing.meters, [
      { id: 'gemini:gemini-2.5-pro', label: 'gemini-2.5-pro', percent: 90, resetsAt: '2026-12-22T00:00:00.000Z', status: 'ok' },
      { id: 'gemini:gemini-3.5-flash', label: 'gemini-3.5-flash', percent: 100, resetsAt: '2026-12-22T01:00:00.000Z', status: 'rate-limited' },
    ])
    globalThis.fetch = async () => new Response('{"error":"nope"}', { status: 429 })
    await assert.rejects(() => queryGeminiQuota(raw, undefined), /answered 429/)
    await assert.rejects(() => queryGeminiQuota(JSON.stringify(fresh({ projectId: undefined })), undefined), /no Code Assist project/)
  }

  {
    const { ctx } = host()
    assert.deepEqual(await probeGemini(ctx), { ok: false, stage: 'auth', error: 'Gemini is not signed in' })
    const cold = await collect(geminiStream(ctx, { model: 'gemini-2.5-flash', messages: [] }))
    assert.equal(cold.at(-1).reason.failure.code, 'AUTH')
    const { ctx: limited } = host(fresh())
    globalThis.fetch = async () => new Response('{"error":{"message":"quota depleted"}}', { status: 429 })
    const probed = await probeGemini(limited)
    assert.equal(probed.ok, false)
    assert.equal(probed.stage, 'inference')
    assert.equal(probed.status, 429)
    assert.match(probed.error, /quota depleted/)
    assert.equal(JSON.stringify(probed).includes('ya29.fixture-access'), false)
  }

  // DISJOINT TokenUsage boundaries: promptTokenCount includes cachedContentTokenCount;
  // inputTokens subtracts cacheReadTokens while totalTokens stays the provider total.
  {
    const { ctx } = host(fresh())
    const cases = [
      { name: 'cached === 0', cached: 0, expected: { inputTokens: 20, outputTokens: 8, cacheReadTokens: 0, totalTokens: 28 } },
      { name: '0 < cached < rawInput', cached: 2, expected: { inputTokens: 18, outputTokens: 8, cacheReadTokens: 2, totalTokens: 28 } },
      { name: 'cached === rawInput', cached: 20, expected: { inputTokens: 0, outputTokens: 8, cacheReadTokens: 20, totalTokens: 28 } },
      { name: 'cached > rawInput clamps inputTokens to 0', cached: 25, expected: { inputTokens: 0, outputTokens: 8, cacheReadTokens: 25, totalTokens: 28 } },
    ]
    for (const item of cases) {
      globalThis.fetch = async () => new Response(sse([{
        response: {
          candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
          usageMetadata: {
            promptTokenCount: 20,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 3,
            cachedContentTokenCount: item.cached,
            totalTokenCount: 28,
          },
        },
      }]), { status: 200, headers: { 'content-type': 'text/event-stream' } })
      const chunks = await collect(geminiStream(ctx, { model: 'gemini-2.5-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }] }))
      const usage = chunks.find((chunk) => chunk.type === 'usage')?.usage
      assert.deepEqual(usage, item.expected, `Gemini usage ${item.name}`)
      if (item.cached <= 20) {
        assert.equal(usage.inputTokens + usage.cacheReadTokens + usage.outputTokens, usage.totalTokens, `Gemini disjoint invariant ${item.name}`)
      } else {
        assert.equal(usage.inputTokens, 0, 'Gemini inputTokens clamps to 0 when cached > rawInput')
      }
    }
    console.log('Gemini DISJOINT usage boundaries passed: cached 0 / less / equal / greater than rawInput')
  }

  console.log('Gemini protocol tests passed: PKCE login, refresh, onboarding, adapter stream, tool replay, errors, quota, probe.')
} finally {
  globalThis.fetch = realFetch
}
