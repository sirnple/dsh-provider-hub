// Host integration for native Gemini accounts: routes, credential isolation,
// adapter registration, label snapshot, quota meters, and local sign-out.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'

const ROOT = 'C:/Users/Administrator/repos/dsh-provider-hub/scratch'
process.env.DSH_HOME = `${ROOT}/tmp-gemini-host`
rmSync(process.env.DSH_HOME, { recursive: true, force: true })
const moduleUrl = new URL('index.testable.mjs', import.meta.url).href
const { apply, Config } = await import(`${moduleUrl}?gemini-host=${Date.now()}`)
const realFetch = globalThis.fetch
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const sse = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
const BASE = 'http://127.0.0.1:55099'

function makeHost() {
  const routes = new Map()
  const adapters = new Map()
  const disposers = []
  const credentials = new Map()
  const listeners = []
  const piEntry = { options: { id: 'llm-pi-ai', config: { providers: {} } } }
  const effect = (fn) => {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
    return () => {}
  }
  const child = {
    effect,
    fiber: {},
    settings: { configure: () => () => {} },
    connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
  }
  const ctx = {
    fiber: {},
    logger: { info() {}, warn() {}, error() {} },
    get: (service) => {
      if (service === 'configEditor') return { entries: () => [piEntry], edit: async () => undefined }
      if (service === 'credentials') return {
        resolve: async (ref) => credentials.has(ref) ? { value: credentials.get(ref), configured: true } : undefined,
        set: async (ref, value) => credentials.set(ref, value),
        unset: async (ref) => credentials.delete(ref),
        describe: async (ref) => ({ configured: credentials.has(ref), writable: true }),
      }
      return undefined
    },
    effect,
    inject: (_deps, callback) => callback(child),
    on: (event, listener) => listeners.push({ event, listener }),
    llm: {
      registerAdapter: (providers, adapter) => { for (const provider of providers) adapters.set(provider, adapter); return () => {} },
      stream: () => { throw new Error('adapter stream should be invoked directly in this test') },
    },
  }
  return { ctx, credentials, routes, adapters, disposers, listeners }
}

async function request(host, path, method = 'GET', body) {
  return host.routes.get(path.split('?')[0]).fetch(new Request(BASE + path, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }))
}

const fetchLog = []
let streamCount = 0
try {
  globalThis.fetch = async (target, init = {}) => {
    const href = String(target)
    const bearer = String(init.headers?.authorization ?? init.headers?.Authorization ?? '')
    fetchLog.push({ href, bearer, body: typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : undefined })
    if (href === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init.body))
      assert.equal(form.get('grant_type'), 'authorization_code')
      assert.equal(form.get('code'), 'second-code')
      return json({ access_token: 'ya29.second-access', refresh_token: 'second-refresh', expires_in: 3600 })
    }
    if (href === 'https://www.googleapis.com/oauth2/v2/userinfo') {
      if (bearer === 'Bearer ya29.second-access') return json({ email: 'second@example.test', id: 'google-second-id-123' })
      return json({ email: 'primary@example.test', id: 'google-primary-id-123' })
    }
    if (href === 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist') {
      assert.equal(bearer, 'Bearer ya29.second-access')
      return json({ allowedTiers: [{ id: 'free-tier', name: 'Free tier', isDefault: true }] })
    }
    if (href === 'https://cloudcode-pa.googleapis.com/v1internal:onboardUser') {
      assert.equal(bearer, 'Bearer ya29.second-access')
      assert.equal(JSON.parse(init.body).tierId, 'free-tier')
      return json({ done: true, response: { cloudaicompanionProject: { id: 'second-managed-project' } } })
    }
    if (href === 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota') {
      const body = JSON.parse(init.body)
      if (bearer === 'Bearer ya29.second-access') {
        assert.equal(body.project, 'second-managed-project')
        return json({ buckets: [{ modelId: 'gemini-3.5-flash', remainingFraction: 0.6, resetTime: '2026-12-22T02:00:00Z' }] })
      }
      assert.equal(bearer, 'Bearer ya29.primary-access')
      assert.equal(body.project, 'primary-project')
      return json({ buckets: [
        { modelId: 'gemini-2.5-pro', remainingFraction: 0.25, resetTime: '2026-12-22T00:00:00Z' },
        { modelId: 'gemini-2.5-flash', remainingFraction: 0.5, resetTime: '2026-12-22T00:00:00Z' },
      ] })
    }
    if (href === 'https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse') {
      streamCount += 1
      const body = JSON.parse(init.body)
      assert.equal(body.project, 'primary-project')
      assert.equal(bearer, 'Bearer ya29.primary-access')
      if (streamCount === 1) {
        return new Response(sse([{ response: { candidates: [{ content: { role: 'model', parts: [{ text: 'pong' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 1, totalTokenCount: 9 } } }]), { status: 200 })
      }
      return new Response(sse([
        { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'Host ' }, { text: 'Gemini' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, totalTokenCount: 9 } } },
      ]), { status: 200 })
    }
    throw new Error(`unexpected fetch ${href} bearer=${bearer}`)
  }

  const host = makeHost()
  host.credentials.set('GEMINI_OAUTH', JSON.stringify({
    accessToken: 'ya29.primary-access',
    refreshToken: 'primary-refresh',
    expiresAt: Date.now() + 3600_000,
    email: 'primary@example.test',
    userId: 'google-primary-id-123',
    projectId: 'primary-project',
    plan: 'Google AI Pro',
    clientId: 'fixture',
  }))
  apply(host.ctx, Config({
    providers: [{
      id: 'gemini-oauth',
      name: 'Gemini',
      catalog: false,
      accounts: [
        { id: 'g1', label: 'Gemini', ref: 'GEMINI_OAUTH' },
        { id: 'g2', label: 'Work Gemini', ref: 'GEMINI_OAUTH_2' },
      ],
    }],
    failover: { enabled: false },
  }))
  await new Promise((resolve) => setTimeout(resolve, 80))

  const adapter = host.adapters.get('gemini-oauth')
  assert.ok(adapter, 'native gemini-oauth adapter is registered')
  assert.equal(adapter.accountRef(), 'GEMINI_OAUTH', 'the first configured account is active')
  for (const action of ['start', 'complete', 'status', 'probe', 'logout']) {
    assert.ok(host.routes.has(`/api/provider-accounts-gemini/${action}`), `Gemini route ${action} exists`)
  }
  const models = await adapter.listModels('gemini-oauth')
  assert.equal(models.length, 9)
  assert.equal(models[0].id, 'gemini-3.8-flash')

  const beforeStart = fetchLog.length
  const started = await (await request(host, '/api/provider-accounts-gemini/start', 'POST')).json()
  assert.equal(started.ok, true)
  assert.equal(started.login.expiresInMs, 600_000)
  assert.equal(new URL(started.login.authUrl).searchParams.get('code_challenge_method'), 'S256')
  assert.equal(fetchLog.length, beforeStart)

  const completedResponse = await request(host, '/api/provider-accounts-gemini/complete', 'POST', { flowId: started.login.flowId, code: 'second-code', ref: 'GEMINI_OAUTH_2' })
  assert.equal(completedResponse.status, 200)
  const completed = await completedResponse.json()
  assert.equal(completed.ok, true)
  assert.deepEqual(Object.keys(completed.tokens).sort(), ['email', 'expiresAt', 'userId'])
  assert.equal(completed.tokens.email, 'second@example.test')
  assert.equal(completed.tokens.userId, 'google-second-id-123')
  assert.equal(JSON.stringify(completed).includes('ya29.'), false)
  assert.equal(JSON.stringify(completed).includes('second-refresh'), false)
  const secondStored = JSON.parse(host.credentials.get('GEMINI_OAUTH_2'))
  assert.equal(secondStored.accessToken, 'ya29.second-access')
  assert.equal(secondStored.refreshToken, 'second-refresh')
  assert.equal(JSON.parse(host.credentials.get('GEMINI_OAUTH')).accessToken, 'ya29.primary-access', 'primary account is unchanged')

  const primaryStatus = await (await request(host, '/api/provider-accounts-gemini/status')).json()
  assert.equal(primaryStatus.signedIn, true)
  assert.equal(primaryStatus.email, 'primary@example.test')
  assert.equal(primaryStatus.plan, 'Google AI Pro')
  assert.equal(JSON.stringify(primaryStatus).includes('ya29.'), false)
  assert.equal(JSON.stringify(primaryStatus).includes('refresh'), false)
  const secondStatus = await (await request(host, '/api/provider-accounts-gemini/status?ref=GEMINI_OAUTH_2')).json()
  assert.equal(secondStatus.signedIn, true)
  assert.equal(secondStatus.email, 'second@example.test')

  const probe = await (await request(host, '/api/provider-accounts-gemini/probe', 'POST', { ref: 'GEMINI_OAUTH' })).json()
  assert.equal(probe.ok, true)
  assert.equal(probe.probe.ok, true)
  assert.equal(probe.probe.model, 'gemini-2.5-flash')
  assert.equal(probe.probe.sample, 'pong')
  assert.equal(probe.probe.finish, 'stop')
  assert.equal(streamCount, 1)

  const chunks = []
  for await (const chunk of adapter.stream({ model: 'gemini-3.8-flash', messages: [{ role: 'user', content: [{ type: 'text', text: 'Who are you?' }] }] })) chunks.push(chunk)
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text), ['Host ', 'Gemini'])
  assert.equal(chunks.find((chunk) => chunk.type === 'usage').usage.inputTokens, 7)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(streamCount, 2)

  const balance = await (await request(host, '/api/provider-accounts-balance', 'POST')).json()
  const primary = balance.balances['gemini-oauth::GEMINI_OAUTH']
  const second = balance.balances['gemini-oauth::GEMINI_OAUTH_2']
  assert.equal(primary.ok, true)
  assert.deepEqual(primary.fields, [{ key: 'plan', value: 'Google AI Pro' }])
  assert.deepEqual(primary.meters, [
    { id: 'gemini:gemini-2.5-pro', label: 'gemini-2.5-pro', percent: 75, resetsAt: '2026-12-22T00:00:00.000Z', status: 'ok' },
    { id: 'gemini:gemini-2.5-flash', label: 'gemini-2.5-flash', percent: 50, resetsAt: '2026-12-22T00:00:00.000Z', status: 'ok' },
  ])
  assert.equal(second.ok, true)
  assert.equal(second.meters[0].id, 'gemini:gemini-3.5-flash')
  assert.equal(second.meters[0].label, 'gemini-3.5-flash')
  assert.equal(second.meters[0].percent, 40)
  assert.equal(second.meters[0].resetsAt, '2026-12-22T02:00:00.000Z')
  const afterOnboard = JSON.parse(host.credentials.get('GEMINI_OAUTH_2'))
  assert.equal(afterOnboard.projectId, 'second-managed-project')
  assert.equal(afterOnboard.plan, 'Free tier')
  assert.ok(fetchLog.some((call) => call.href.endsWith(':onboardUser') && call.bearer === 'Bearer ya29.second-access'))
  assert.ok(fetchLog.some((call) => call.href.endsWith(':retrieveUserQuota') && call.bearer === 'Bearer ya29.second-access'))

  const snapshot = await (await request(host, '/api/provider-accounts-usage')).json()
  assert.equal(snapshot.providers[0].id, 'gemini-oauth')
  assert.equal(snapshot.providers[0].balanceKind, 'gemini-oauth')
  assert.equal(snapshot.accounts[0].label, 'primary@example.test')
  assert.equal(snapshot.accounts[1].label, 'Work Gemini')
  assert.equal(snapshot.balances['gemini-oauth::GEMINI_OAUTH'].meters[0].label, 'gemini-2.5-pro')

  const loggedOut = await (await request(host, '/api/provider-accounts-gemini/logout', 'POST', { ref: 'GEMINI_OAUTH_2' })).json()
  assert.equal(loggedOut.ok, true)
  assert.equal(host.credentials.has('GEMINI_OAUTH_2'), false)
  assert.equal(host.credentials.has('GEMINI_OAUTH'), true)
  const signedOut = await (await request(host, '/api/provider-accounts-gemini/status?ref=GEMINI_OAUTH_2')).json()
  assert.deepEqual(signedOut, { ok: true, signedIn: false })

  host.disposers.forEach((dispose) => dispose())
  rmSync(process.env.DSH_HOME, { recursive: true, force: true })
  console.log('Gemini Host tests passed: routes, account isolation, registered adapter, project onboarding, quota snapshot, logout.')
} finally {
  globalThis.fetch = realFetch
}
