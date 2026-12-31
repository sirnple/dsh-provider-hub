// Offline protocol tests for the native ChatGPT subscription adapter.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CHATGPT_REF,
  bindChatGptAdapter,
  chatgptAccountIdentity,
  chatgptBillingFromBundle,
  createChatGptAdapter,
  ensureChatGptTokens,
  listChatGptModels,
  pollChatGptDevice,
  probeChatGpt,
  queryChatGptUsage,
  readChatGptTokens,
  startChatGptDevice,
} from '../../dist/chatgpt.js'

const realFetch = globalThis.fetch
const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`
const ACCESS = jwt({
  sub: 'user-123456789',
  'https://api.openai.com/auth': { chatgpt_account_id: 'acct-abc', chatgpt_plan_type: 'plus' },
})
const ID = jwt({ email: 'chatgpt-fixture@example.test', sub: 'user-123456789' })
const stored = {
  accessToken: ACCESS,
  refreshToken: 'refresh-original',
  expiresAt: Date.now() + 3600_000,
  email: 'chatgpt-fixture@example.test',
  userId: 'user-123456789',
  accountId: 'acct-abc',
  plan: 'plus',
  clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
}

function makeCtx(initial) {
  const values = new Map(initial === undefined ? [] : [[CHATGPT_REF, JSON.stringify(initial)]])
  const credentials = {
    async resolve(ref) { return values.has(ref) ? { value: values.get(ref) } : undefined },
    async set(ref, value) { values.set(ref, value) },
    async unset(ref) { values.delete(ref) },
  }
  return { values, ctx: { get: (name) => name === 'credentials' ? credentials : undefined } }
}

function sse(events) {
  return events.map(([event, data]) => `event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`).join('')
}

try {
  // 1. Device start uses the public Codex client and opaque poll state.
  {
    let captured
    globalThis.fetch = async (url, init) => {
      captured = { url: String(url), init, body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ device_auth_id: 'device-auth-id', user_code: 'ABCD-EFGH', interval: '5' }), { status: 200 })
    }
    const device = await startChatGptDevice()
    assert.equal(captured.url, 'https://auth.openai.com/api/accounts/deviceauth/usercode')
    assert.equal(captured.init.method, 'POST')
    assert.equal(captured.body.client_id, 'app_EMoamEEZ73f0CkXaXp7hrann')
    assert.equal(device.userCode, 'ABCD-EFGH')
    assert.equal(device.verificationUri, 'https://auth.openai.com/codex/device')
    assert.equal(device.intervalMs, 5000)
    assert.equal(device.expiresInMs, 900000)
    assert.deepEqual(JSON.parse(Buffer.from(device.deviceCode, 'base64url').toString()), { deviceAuthId: 'device-auth-id', userCode: 'ABCD-EFGH' })
    console.log('ok 1 device authorization start')
  }

  // 2. Pending poll returns no error and no token.
  {
    const { ctx } = makeCtx()
    globalThis.fetch = async () => new Response('', { status: 403 })
    const device = Buffer.from(JSON.stringify({ deviceAuthId: 'id', userCode: 'CODE' })).toString('base64url')
    assert.deepEqual(await pollChatGptDevice(ctx, device), { status: 'pending' })
    console.log('ok 2 pending device authorization')
  }

  // 3. Success polls an auth code, exchanges its server PKCE pair, and stores tokens write-only.
  {
    const { ctx, values } = makeCtx()
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), body: init.body })
      if (String(url).endsWith('/deviceauth/token')) {
        return new Response(JSON.stringify({ authorization_code: 'one-time-code', code_challenge: 'challenge', code_verifier: 'server-verifier' }), { status: 200 })
      }
      return new Response(JSON.stringify({ access_token: ACCESS, refresh_token: 'refresh-new', id_token: ID, expires_in: 3600 }), { status: 200 })
    }
    const opaque = Buffer.from(JSON.stringify({ deviceAuthId: 'dev-1', userCode: 'ABCD-EFGH' })).toString('base64url')
    const result = await pollChatGptDevice(ctx, opaque)
    assert.equal(result.status, 'ok')
    assert.equal(result.tokens.email, 'chatgpt-fixture@example.test')
    assert.equal(result.tokens.accountId, 'acct-abc')
    assert.equal(result.tokens.plan, 'plus')
    assert.equal(result.tokens.accessToken, undefined)
    assert.equal(result.tokens.refreshToken, undefined)
    assert.deepEqual(JSON.parse(calls[0].body), { device_auth_id: 'dev-1', user_code: 'ABCD-EFGH' })
    assert.equal(calls[1].url, 'https://auth.openai.com/oauth/token')
    const form = new URLSearchParams(calls[1].body)
    assert.equal(form.get('grant_type'), 'authorization_code')
    assert.equal(form.get('code'), 'one-time-code')
    assert.equal(form.get('code_verifier'), 'server-verifier')
    assert.equal(form.get('redirect_uri'), 'https://auth.openai.com/deviceauth/callback')
    assert.equal(form.get('client_id'), 'app_EMoamEEZ73f0CkXaXp7hrann')
    assert.equal((await readChatGptTokens(ctx)).refreshToken, 'refresh-new')
    assert.equal(values.size, 1)
    console.log('ok 3 device poll and PKCE token exchange')
  }

  // 4. Expiry refreshes once, persists rotation, and retains an omitted refresh token.
  {
    const expired = { ...stored, expiresAt: Date.now() - 1000 }
    const { ctx, values } = makeCtx(expired)
    let calls = 0
    globalThis.fetch = async (url, init) => {
      calls += 1
      assert.equal(String(url), 'https://auth.openai.com/oauth/token')
      const form = new URLSearchParams(init.body)
      assert.equal(form.get('grant_type'), 'refresh_token')
      assert.equal(form.get('refresh_token'), 'refresh-original')
      assert.equal(form.get('scope'), 'openid profile email offline_access')
      return new Response(JSON.stringify({ access_token: `${ACCESS}.rotated`, expires_in: 7200 }), { status: 200 })
    }
    const fresh = await ensureChatGptTokens(ctx)
    assert.equal(calls, 1)
    assert.match(fresh.accessToken, /\.rotated$/)
    assert.equal(fresh.refreshToken, 'refresh-original')
    assert.ok(fresh.expiresAt > Date.now() + 7000_000)
    assert.equal(JSON.parse(values.get(CHATGPT_REF)).accessToken, fresh.accessToken)
    await ensureChatGptTokens(ctx)
    assert.equal(calls, 1, 'a fresh access token skips refresh')
    console.log('ok 4 refresh and rotated bundle persistence')
  }

  // 5. Stream request wire shape and event translation.
  {
    const { ctx } = makeCtx(stored)
    let captured
    const events = sse([
      ['response.output_item.added', { type: 'response.output_item.added', item: { id: 'msg-1', type: 'message', role: 'assistant' } }],
      ['response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg-1', delta: 'hello' }],
      ['response.output_text.delta', { type: 'response.output_text.delta', item_id: 'msg-1', delta: ' world' }],
      ['response.output_item.done', { type: 'response.output_item.done', item: { id: 'msg-1', type: 'message', content: [{ type: 'output_text', text: 'hello world' }] } }],
      ['response.completed', { type: 'response.completed', response: { usage: { input_tokens: 12, output_tokens: 3, input_tokens_details: { cached_tokens: 4 } } } }],
    ])
    globalThis.fetch = async (url, init) => {
      captured = { url: String(url), headers: init.headers, body: JSON.parse(init.body) }
      return new Response(events, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    const adapter = bindChatGptAdapter(createChatGptAdapter(), ctx)
    const chunks = []
    for await (const chunk of adapter.stream({
      model: 'gpt-5.3-codex',
      system: 'Follow the system instruction.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      reasoningEffort: 'high',
      maxTokens: 512,
      sessionId: 'session-fixture',
    })) chunks.push(chunk)
    assert.equal(captured.url, 'https://chatgpt.com/backend-api/codex/responses')
    assert.equal(captured.headers.authorization, `Bearer ${ACCESS}`)
    assert.equal(captured.headers['chatgpt-account-id'], 'acct-abc')
    assert.equal(captured.headers.originator, 'codex_cli_rs')
    assert.equal(captured.headers['openai-beta'], 'responses=experimental')
    assert.equal(captured.headers.session_id, 'session-fixture')
    assert.equal(captured.headers.accept, 'text/event-stream')
    assert.equal(captured.body.store, false)
    assert.equal(captured.body.stream, true)
    assert.equal(captured.body.prompt_cache_key, 'session-fixture')
    assert.equal(captured.body.instructions, 'Follow the system instruction.')
    assert.deepEqual(captured.body.input, [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }])
    assert.deepEqual(captured.body.reasoning, { effort: 'high', summary: 'auto' })
    assert.equal(captured.body.max_output_tokens, 512)
    assert.deepEqual(captured.body.include, ['reasoning.encrypted_content'])
    assert.deepEqual(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text), ['hello', ' world'])
    assert.deepEqual(chunks.find((chunk) => chunk.type === 'block-end').block, { type: 'text', text: 'hello world' })
    assert.deepEqual(chunks.find((chunk) => chunk.type === 'usage').usage, { inputTokens: 8, outputTokens: 3, cacheReadTokens: 4, totalTokens: 15 })
    assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
    console.log('ok 5 ChatGPT stream wire shape, text and usage')
  }

  // 5b. DISJOINT TokenUsage: cached input is removed from inputTokens while totalTokens stays rawInput + output.
  {
    const { ctx } = makeCtx(stored)
    const adapter = bindChatGptAdapter(createChatGptAdapter(), ctx)
    const cases = [
      { name: 'cached === 0', cached: 0, expected: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 0, totalTokens: 15 } },
      { name: '0 < cached < rawInput', cached: 4, expected: { inputTokens: 8, outputTokens: 3, cacheReadTokens: 4, totalTokens: 15 } },
      { name: 'cached === rawInput', cached: 12, expected: { inputTokens: 0, outputTokens: 3, cacheReadTokens: 12, totalTokens: 15 } },
      { name: 'cached > rawInput clamps inputTokens to 0', cached: 20, expected: { inputTokens: 0, outputTokens: 3, cacheReadTokens: 20, totalTokens: 15 } },
    ]
    for (const item of cases) {
      const events = sse([
        ['response.completed', {
          type: 'response.completed',
          response: { usage: { input_tokens: 12, output_tokens: 3, input_tokens_details: { cached_tokens: item.cached } } },
        }],
      ])
      globalThis.fetch = async () => new Response(events, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      const chunks = []
      for await (const chunk of adapter.stream({ model: 'gpt-5.3-codex', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) chunks.push(chunk)
      const usage = chunks.find((chunk) => chunk.type === 'usage')?.usage
      assert.deepEqual(usage, item.expected, `ChatGPT usage ${item.name}`)
      if (item.cached <= 12) {
        assert.equal(usage.inputTokens + usage.cacheReadTokens + usage.outputTokens, usage.totalTokens, `ChatGPT disjoint invariant ${item.name}`)
      } else {
        assert.equal(usage.inputTokens, 0, 'ChatGPT inputTokens clamps to 0 when cached > rawInput')
      }
    }
    console.log('ok 5b ChatGPT DISJOINT usage boundaries: cached 0 / less / equal / greater than rawInput')
  }

  // 6. Tool call, premature EOF, upstream error and HTTP auth classification.
  {
    const { ctx } = makeCtx(stored)
    const adapter = bindChatGptAdapter(createChatGptAdapter(), ctx)
    const collect = async (response) => {
      globalThis.fetch = async () => response
      const chunks = []
      for await (const chunk of adapter.stream({ model: 'gpt-5.3-codex', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) chunks.push(chunk)
      return chunks
    }
    const tool = await collect(new Response(sse([
      ['response.output_item.added', { item: { id: 'fc-1', type: 'function_call', call_id: 'call-1', name: 'shell', arguments: '' } }],
      ['response.function_call_arguments.delta', { item_id: 'fc-1', call_id: 'call-1', delta: '{"command":' }],
      ['response.function_call_arguments.delta', { item_id: 'fc-1', call_id: 'call-1', delta: '"pwd"}' }],
      ['response.output_item.done', { item: { id: 'fc-1', type: 'function_call', call_id: 'call-1', name: 'shell', arguments: '{"command":"pwd"}' } }],
      ['response.completed', { response: {} }],
    ]), { status: 200 }))
    assert.equal(tool[0].blockType, 'tool-call')
    assert.equal(tool.filter((chunk) => chunk.type === 'tool-call-delta').map((chunk) => chunk.argumentsDelta).join(''), '{"command":"pwd"}')
    assert.deepEqual(tool.find((chunk) => chunk.type === 'block-end').block, { type: 'tool-call', id: 'call-1', name: 'shell', arguments: '{"command":"pwd"}' })
    assert.deepEqual(tool.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })
    const truncated = await collect(new Response(sse([['response.output_text.delta', { item_id: 'm', delta: 'partial' }]]), { status: 200 }))
    assert.equal(truncated.at(-1).reason.kind, 'error')
    assert.equal(truncated.at(-1).reason.failure.code, 'TRANSPORT')
    const failed = await collect(new Response(sse([['response.failed', { response: { error: { code: 'rate_limit_exceeded', message: 'slow down' } } }]]), { status: 200 }))
    assert.equal(failed.at(-1).reason.kind, 'error')
    assert.equal(failed.at(-1).reason.failure.code, 'RATE_LIMIT_EXCEEDED')
    const denied = await collect(new Response('{"error":{"message":"not entitled"}}', { status: 403 }))
    assert.equal(denied.at(-1).reason.failure.code, 'UPSTREAM_AUTHZ_UNKNOWN')
    assert.equal(denied.at(-1).reason.failure.status, 403)
    console.log('ok 6 tool calls, truncated stream and error classification')
  }

  // 7. Entitlement models, fallback and account identity/billing.
  {
    const { ctx } = makeCtx(stored)
    let captured
    globalThis.fetch = async (url, init) => {
      captured = { url: String(url), init }
      return new Response(JSON.stringify({ models: [{ slug: 'gpt-visible', display_name: 'GPT Visible', visibility: 'list', context_window: 300000 }, { slug: 'gpt-hidden', visibility: 'hide' }] }), { status: 200 })
    }
    const models = await listChatGptModels(ctx)
    assert.match(captured.url, /\/backend-api\/codex\/models\?client_version=0\.179\.0$/)
    assert.equal(captured.init.headers['chatgpt-account-id'], 'acct-abc')
    assert.deepEqual(models, [{ id: 'gpt-visible', name: 'GPT Visible', contextWindow: 300000, maxTokens: 128000 }])
    globalThis.fetch = async () => new Response('', { status: 503 })
    const adapter = bindChatGptAdapter(createChatGptAdapter(), ctx)
    const fallback = await adapter.listModels('chatgpt')
    assert.equal(fallback[0].provider, 'chatgpt')
    assert.deepEqual(
      fallback.map((model) => model.id),
      ['gpt-5.3-codex', 'gpt-5.2-codex', 'gpt-5.1-codex-max', 'gpt-5.1-codex-mini', 'gpt-5-codex'],
      '503 fallback lists the static catalog model ids',
    )
    assert.equal(fallback.some((model) => model.id === 'gpt-visible'), false, '503 fallback excludes the gpt-visible entitlement model')
    assert.equal(fallback.every((model) => model.provider === 'chatgpt'), true, '503 fallback models belong to the chatgpt provider')
    assert.equal(chatgptAccountIdentity(stored), 'chatgpt-fixture@example.test')
    assert.equal(chatgptAccountIdentity({ userId: 'user-123456789' }), 'ChatGPT · user1234')
    assert.deepEqual(chatgptBillingFromBundle(JSON.stringify(stored)), { plan: 'plus' })
    console.log('ok 7 models, fallback, identity and plan')
  }

  // 8. Probe uses models plus a real tiny streamed completion.
  {
    const { ctx } = makeCtx(stored)
    const seen = []
    globalThis.fetch = async (url, init) => {
      seen.push(String(url))
      if (String(url).includes('/models?')) return new Response(JSON.stringify({ models: [{ slug: 'gpt-probe' }] }), { status: 200 })
      const body = JSON.parse(init.body)
      assert.equal(body.model, 'gpt-probe')
      assert.equal(body.max_output_tokens, 64)
      return new Response(sse([
        ['response.output_item.added', { item: { id: 'm', type: 'message', role: 'assistant' } }],
        ['response.output_text.delta', { item_id: 'm', delta: 'pong' }],
        ['response.completed', { response: {} }],
      ]), { status: 200 })
    }
    const result = await probeChatGpt(ctx)
    assert.deepEqual(result, { ok: true, stage: 'ok', model: 'gpt-probe', models: 1, sample: 'pong', finish: 'stop' })
    assert.equal(seen.length, 2)
    console.log('ok 8 signed-in model and inference probe')
  }

  // 9. Subscription usage maps windows by duration and status without exposing account identity.
  {
    let captured
    const expires = 1798368773
    globalThis.fetch = async (url, init) => {
      captured = { url: String(url), headers: init.headers, signal: init.signal }
      return new Response(JSON.stringify({
        user_id: 'private-user', account_id: 'private-account', email: 'private@example.test', plan_type: 'plus',
        rate_limit: { allowed: true, limit_reached: false,
          primary_window: { used_percent: 22, limit_window_seconds: 18000, reset_after_seconds: 17627, reset_at: 1797781973 },
          secondary_window: { used_percent: 41, limit_window_seconds: 604800, reset_after_seconds: 604427, reset_at: expires } },
      }), { status: 200 })
    }
    const usage = await queryChatGptUsage(JSON.stringify(stored))
    assert.equal(captured.url, 'https://chatgpt.com/backend-api/wham/usage')
    assert.equal(captured.headers.authorization, `Bearer ${ACCESS}`)
    assert.equal(captured.headers['chatgpt-account-id'], 'acct-abc')
    assert.equal(captured.headers.originator, 'codex_cli_rs')
    assert.ok(captured.signal instanceof AbortSignal)
    assert.deepEqual(usage, { plan: 'plus', meters: [
      { id: 'fiveHour', percent: 22, resetsAt: new Date(1797781973 * 1000).toISOString(), status: 'ok' },
      { id: 'weekly', percent: 41, resetsAt: new Date(expires * 1000).toISOString(), status: 'ok' },
    ] })
    assert.equal(JSON.stringify(usage).includes('private'), false)
    globalThis.fetch = async () => new Response(JSON.stringify({ plan_type: 'pro', rate_limit: { allowed: false, limit_reached: true, primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_after_seconds: 30 }, secondary_window: null } }), { status: 200 })
    const beforeProbe = Date.now()
    const pro = await queryChatGptUsage(JSON.stringify(stored))
    const afterProbe = Date.now()
    assert.equal(pro.meters[0].id, 'weekly', 'a weekly primary window is not mislabeled as 5-hour')
    assert.equal(pro.meters[0].status, 'rate-limited')
    const weeklyReset = Date.parse(pro.meters[0].resetsAt)
    assert.ok(weeklyReset >= beforeProbe + 20_000, `weekly resetsAt uses reset_after_seconds=30 (got ${pro.meters[0].resetsAt})`)
    assert.ok(weeklyReset <= afterProbe + 40_000, `weekly resetsAt stays within the 30s reset window (got ${pro.meters[0].resetsAt})`)
    globalThis.fetch = async () => new Response('private upstream detail', { status: 401 })
    await assert.rejects(() => queryChatGptUsage(JSON.stringify(stored)), /answered 401/)
    console.log('ok 9 live usage mapping, window durations, reset time and rate-limit status')
  }

  // 10. Host registers the native adapter and authenticated OAuth routes without a pi-ai route.
  {
    const home = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-chatgpt-'))
    rmSync(home, { recursive: true, force: true })
    process.env.DSH_HOME = home
    const { apply, Config } = await import(`../../dist/index.js?chatgpt=${Date.now()}`)
    const { readFileSync } = await import('node:fs')
    let usageGets = 0
    globalThis.fetch = async (url) => {
      if (String(url) === 'https://chatgpt.com/backend-api/wham/usage') {
        usageGets += 1
        return new Response(JSON.stringify({ plan_type: 'plus', rate_limit: { allowed: true, limit_reached: false,
          primary_window: { used_percent: 7, limit_window_seconds: 18000, reset_at: 1797781973 },
          secondary_window: { used_percent: 19, limit_window_seconds: 604800, reset_at: 1798368773 } } }), { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    }
    const routes = new Map()
    const adapters = new Map()
    const disposers = []
    let edits = 0
    const credentials = makeCtx(stored).ctx.get('credentials')
    const effect = (fn) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return () => {} }
    const child = {
      effect,
      fiber: {},
      settings: { configure: () => () => {} },
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
    }
    const ctx = {
      fiber: {},
      logger: { info() {}, warn() {} },
      get: (name) => name === 'credentials' ? credentials : name === 'configEditor' ? { entries: () => [{ options: { id: 'llm-pi-ai', config: {} } }], edit: async () => { edits += 1 } } : undefined,
      effect,
      inject: (_deps, callback) => callback(child),
      on: () => {},
      llm: { registerAdapter: (ids, adapter) => { for (const id of ids) adapters.set(id, adapter); return () => {} }, stream: () => { throw new Error('unexpected pi-ai stream') } },
    }
    const hostConfig = Config({
      providers: [{ id: 'chatgpt', name: 'ChatGPT', catalog: false, accounts: [{ id: 'chatgpt-a1', label: 'ChatGPT', ref: CHATGPT_REF }] }],
      failover: { enabled: false },
    })
    apply(ctx, hostConfig)
    assert.ok(adapters.has('chatgpt'), 'native ChatGPT adapter is registered')
    assert.equal(adapters.has('grok-build'), false, 'retired native Grok adapter is not registered')
    assert.equal(edits, 0, 'native ChatGPT never receives a pi-ai route')
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(usageGets, 1, 'cold start queries the ChatGPT usage endpoint once')
    const ledger = JSON.parse(readFileSync(`${home}/storages/provider-accounts/usage.json`, 'utf8'))
    const recorded = ledger.balances['chatgpt::CHATGPT_OAUTH']
    assert.equal(recorded.ok, true)
    assert.deepEqual(recorded.fields, [{ key: 'plan', value: 'plus' }])
    assert.deepEqual(recorded.meters.map((meter) => [meter.id, meter.percent, meter.status]), [['fiveHour', 7, 'ok'], ['weekly', 19, 'ok']])
    for (const suffix of ['/start', '/poll', '/status', '/probe', '/logout']) assert.ok(routes.has(`/api/provider-accounts-chatgpt${suffix}`), `route ${suffix}`)
    const statusResponse = await routes.get('/api/provider-accounts-chatgpt/status').fetch(new Request('http://127.0.0.1/api/provider-accounts-chatgpt/status'))
    const status = await statusResponse.json()
    assert.equal(status.signedIn, true)
    assert.equal(status.email, 'chatgpt-fixture@example.test')
    assert.equal(status.plan, 'plus')
    assert.equal(status.accessToken, undefined)
    assert.equal(status.refreshToken, undefined)
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/models?')) return new Response(JSON.stringify({ models: [{ slug: 'gpt-probe' }] }), { status: 200 })
      assert.equal(JSON.parse(init.body).model, 'gpt-probe')
      return new Response(sse([
        ['response.output_item.added', { item: { id: 'm', type: 'message', role: 'assistant' } }],
        ['response.output_text.delta', { item_id: 'm', delta: 'pong' }],
        ['response.completed', { response: {} }],
      ]), { status: 200 })
    }
    const probeResponse = await routes.get('/api/provider-accounts-chatgpt/probe').fetch(new Request('http://127.0.0.1/api/provider-accounts-chatgpt/probe', { method: 'POST' }))
    const probe = await probeResponse.json()
    assert.equal(probe.ok, true)
    assert.equal(probe.probe.ok, true)
    assert.equal(probe.probe.sample, 'pong')
    await routes.get('/api/provider-accounts-chatgpt/logout').fetch(new Request('http://127.0.0.1/api/provider-accounts-chatgpt/logout', { method: 'POST' }))
    const signedOut = await (await routes.get('/api/provider-accounts-chatgpt/status').fetch(new Request('http://127.0.0.1/api/provider-accounts-chatgpt/status'))).json()
    assert.deepEqual(signedOut, { ok: true, signedIn: false })
    assert.equal(await readChatGptTokens({ get: () => credentials }), undefined)
    const secondRef = 'CHATGPT_OAUTH_2'
    await credentials.set(secondRef, JSON.stringify({ ...stored, accessToken: 'secondary-access', email: 'secondary@example.test' }))
    const volatileWrite = Object.getOwnPropertySymbols(hostConfig.providers).find((symbol) => symbol.description === 'cosmokit.volatile.write')
    hostConfig.providers[volatileWrite]([{
      id: 'chatgpt',
      name: 'ChatGPT',
      catalog: false,
      accounts: [
        { id: 'chatgpt-a2', label: 'Second ChatGPT', ref: secondRef },
        { id: 'chatgpt-a1', label: 'ChatGPT', ref: CHATGPT_REF },
      ],
    }])
    const secondaryStatus = await (await routes.get('/api/provider-accounts-chatgpt/status').fetch(new Request(`http://127.0.0.1/api/provider-accounts-chatgpt/status?ref=${secondRef}`))).json()
    assert.equal(secondaryStatus.signedIn, true)
    assert.equal(secondaryStatus.email, 'secondary@example.test')
    assert.equal((await readChatGptTokens({ get: () => credentials }, CHATGPT_REF)), undefined, 'logout of the original ref leaves another ref untouched')
    let routedAuth
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/models?')) {
        routedAuth = init.headers.authorization
        return new Response(JSON.stringify({ models: [{ slug: 'gpt-secondary' }] }), { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    }
    const routedModels = await adapters.get('chatgpt').listModels('chatgpt')
    assert.equal(routedModels.length, 1)
    assert.equal(routedAuth, 'Bearer secondary-access', 'native adapter uses the first configured OAuth account')
    await routes.get('/api/provider-accounts-chatgpt/logout').fetch(new Request('http://127.0.0.1/api/provider-accounts-chatgpt/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: secondRef }) }))
    assert.equal(await readChatGptTokens({ get: () => credentials }, secondRef), undefined)
    for (const dispose of disposers) dispose()
    rmSync(home, { recursive: true, force: true })
    console.log('ok 10 Host adapter registration, live usage storage, status, probe and logout routes')
  }
  console.log('\nALL CHATGPT CHECKS PASSED')
} finally {
  globalThis.fetch = realFetch
}
