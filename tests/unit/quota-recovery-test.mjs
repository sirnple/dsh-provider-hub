// Host-level quota recovery: a fresh healthy probe clears only older,
// independently disproved quota/rate-limit markers.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-quota-recovery-'))
// Keep the host's own signed-in `agy` out of this fixture: the plugin's
// usage snapshot runs `agy login --status` through refreshGoogleSystemIdentity,
// and a signed-in host adds a google-host usage account whose unprobed balance
// starts another probe round on read, clearing the marker under test.
const EMPTY_PATH = join(ROOT, 'empty-path')
mkdirSync(EMPTY_PATH, { recursive: true })
const HOST_ENV_KEYS = ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'PATH']
const savedEnv = Object.fromEntries(HOST_ENV_KEYS.map((key) => [key, process.env[key]]))
process.env.HOME = ROOT
process.env.USERPROFILE = ROOT
process.env.LOCALAPPDATA = ROOT
process.env.PATH = EMPTY_PATH
const moduleUrl = new URL('../../dist/index.js', import.meta.url).href
let sequence = 0

async function makeHost(where) {
  process.env.DSH_HOME = where
  rmSync(where, { recursive: true, force: true })
  sequence += 1
  const { apply, Config } = await import(`${moduleUrl}?recovery=${sequence}`)
  const routes = new Map()
  const listeners = []
  const disposers = []
  const piEntry = {
    options: { id: 'llm-pi-ai', config: { providers: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY' } } } },
  }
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
    logger: { info() {}, warn() {} },
    get: (service) => {
      if (service === 'configEditor') return { entries: () => [piEntry], edit: async () => undefined }
      if (service === 'credentials') return { resolve: async () => ({ value: 'sk-not-real' }) }
      return undefined
    },
    effect,
    inject: (deps, callback) => callback(child),
    on: (event, listener) => { listeners.push({ event, listener }) },
    llm: { registerAdapter: () => () => {}, stream: () => { throw new Error('no failover expected') } },
  }
  apply(ctx, Config({
    providers: [{
      id: 'opencode-go',
      name: 'OpenCode Go',
      catalog: true,
      balanceKind: 'opencode-zen',
      accounts: [{ id: 'a1', label: '主账号', ref: 'OPENCODE_GO_API_KEY' }],
    }],
    failover: { enabled: false },
  }))
  const streamListeners = listeners.filter((row) => row.event === 'llm/stream')
  return { routes, streamListeners, disposers }
}

const KEY = 'opencode-go::OPENCODE_GO_API_KEY'
const healthyWindows = () => {
  const at = Date.now()
  return {
    rolling: { status: 'ok', percent: 4, resetsAt: new Date(at + 2 * 3_600_000).toISOString() },
    weekly: { status: 'ok', percent: 21, resetsAt: new Date(at + 3 * 86_400_000).toISOString() },
    monthly: { status: 'ok', percent: 62, resetsAt: new Date(at + 20 * 86_400_000).toISOString() },
  }
}
let mode = 'healthy'
let deferred = null
let entered = null
const deferredEntered = () => new Promise((resolve) => { entered = resolve })
const healthResponse = () => new Response(JSON.stringify({ usage: mode === 'unhealthy'
  ? { ...healthyWindows(), monthly: { status: 'rate-limited', percent: 100, resetsAt: new Date(Date.now() + 86_400_000).toISOString() } }
  : healthyWindows() }), { status: 200, headers: { 'content-type': 'application/json' } })

const realFetch = globalThis.fetch
globalThis.fetch = async (url) => {
  const target = String(url)
  if (target.includes('/zen/go/v1/usage')) {
    if (mode === 'fail') return new Response('refused', { status: 401 })
    if (mode === 'deferred') {
      const response = new Promise((resolve) => { deferred = resolve })
      entered()
      return await response
    }
    return healthResponse()
  }
  if (target.includes('/console/api/billing/status')) {
    return new Response(JSON.stringify({ availableMicroCents: 1230000000 }), { status: 200 })
  }
  return new Response('not found', { status: 404 })
}

async function readSnapshot(host) {
  const route = host.routes.get('/api/provider-accounts-usage')
  const response = await route.fetch(new Request('http://127.0.0.1:55099/api/provider-accounts-usage'))
  assert.equal(response.status, 200)
  return await response.json()
}
async function postBalance(host) {
  const route = host.routes.get('/api/provider-accounts-balance')
  const response = await route.fetch(new Request('http://127.0.0.1:55099/api/provider-accounts-balance', { method: 'POST' }))
  assert.equal(response.status, 200)
  return await response.json()
}
async function waitForBalance(host) {
  for (let turn = 0; turn < 100; turn += 1) {
    const snapshot = await readSnapshot(host)
    if (snapshot.balances[KEY] !== undefined) return snapshot
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error('initial balance probe did not settle')
}
async function runFailure(host, code) {
  const chunks = [
    { type: 'usage', usage: { inputTokens: 5, outputTokens: 0 } },
    { type: 'finish', reason: { kind: 'error', failure: { message: 'synthetic provider failure', code } } },
  ]
  const options = { provider: 'opencode-go', model: 'm', messages: [] }
  const downstream = () => (async function* () { for (const chunk of chunks) yield chunk })()
  for await (const chunk of host.streamListeners[0].listener(options, () => host.streamListeners[1].listener(options, downstream))) {
    assert.ok(chunk !== undefined)
  }
  const snapshot = await readSnapshot(host)
  assert.equal(snapshot.accounts[0].lastError.code, code)
}
function ledger(home) {
  return JSON.parse(readFileSync(`${home}/storages/provider-accounts/usage.json`, 'utf8'))
}
function cleanup(host) {
  host.disposers.forEach((dispose) => dispose())
}

try {
  // Old quota codes are cleared by a successful probe that starts after them.
  for (const code of ['QUOTA', 'RATE_LIMIT', 'RATE_LIMITED']) {
    const home = `${ROOT}/tmp-home-recovery-${code}`
    mode = 'healthy'
    const host = await makeHost(home)
    await waitForBalance(host)
    await runFailure(host, code)
    await new Promise((resolve) => setTimeout(resolve, 5))
    mode = 'healthy'
    const body = await postBalance(host)
    assert.equal(body.accounts[0].lastError, null, `${code} removed from projected account`)
    assert.equal(body.accounts[0].failures, 1, `${code} historical failure count retained`)
    assert.equal(ledger(home).accounts[KEY].lastError, undefined, `${code} cleared in the persisted ledger`)
    cleanup(host)
  }
  console.log('ok quota, rate-limit and rate-limited markers clear after a fresh healthy probe')

  // A still throttled or fully used window is not evidence of recovery.
  {
    const home = `${ROOT}/tmp-home-recovery-throttled`
    mode = 'healthy'
    const host = await makeHost(home)
    await waitForBalance(host)
    await runFailure(host, 'QUOTA')
    mode = 'unhealthy'
    const body = await postBalance(host)
    assert.equal(body.balances[KEY].ok, true)
    assert.equal(body.accounts[0].lastError.code, 'QUOTA')
    assert.equal(ledger(home).accounts[KEY].lastError.code, 'QUOTA')
    cleanup(host)
  }
  console.log('ok unhealthy or exhausted windows keep the quota marker')

  // A failed refresh carrying stale good meters does not clear anything.
  {
    const home = `${ROOT}/tmp-home-recovery-failed`
    mode = 'healthy'
    const host = await makeHost(home)
    const healthy = await waitForBalance(host)
    const healthyMeters = healthy.balances[KEY].meters.map(({ id, percent }) => ({ id, percent }))
    assert.deepEqual(
      healthyMeters,
      [{ id: 'fiveHour', percent: 4 }, { id: 'weekly', percent: 21 }, { id: 'monthly', percent: 62 }],
      'healthy probe records every window gauge id and percent',
    )
    await runFailure(host, 'QUOTA')
    mode = 'fail'
    const body = await postBalance(host)
    assert.equal(body.balances[KEY].ok, false)
    assert.equal(body.balances[KEY].stale, true)
    assert.deepEqual(
      body.balances[KEY].meters.map(({ id, percent }) => ({ id, percent })),
      healthyMeters,
      'failed refresh retains the healthy probe meters ids and percents',
    )
    assert.equal(body.accounts[0].lastError.code, 'QUOTA')
    assert.equal(ledger(home).accounts[KEY].lastError.code, 'QUOTA')
    cleanup(host)
  }
  console.log('ok a failed probe with cached meters keeps the quota marker')

  // Credential failures are not quota state and stay until another proof.
  {
    const home = `${ROOT}/tmp-home-recovery-auth`
    mode = 'healthy'
    const host = await makeHost(home)
    await waitForBalance(host)
    await runFailure(host, 'AUTH')
    mode = 'healthy'
    const body = await postBalance(host)
    assert.equal(body.balances[KEY].ok, true)
    assert.equal(body.accounts[0].lastError.code, 'AUTH')
    assert.equal(ledger(home).accounts[KEY].lastError.code, 'AUTH')
    cleanup(host)
  }
  console.log('ok credential failures are not cleared by a quota probe')

  // A failure arriving while a probe is in flight is newer than its evidence.
  {
    const home = `${ROOT}/tmp-home-recovery-race`
    mode = 'healthy'
    const host = await makeHost(home)
    await waitForBalance(host)
    mode = 'deferred'
    const pending = deferredEntered()
    const request = postBalance(host)
    await pending
    await runFailure(host, 'QUOTA')
    const finish = deferred
    assert.equal(typeof finish, 'function')
    finish(healthResponse())
    const body = await request
    assert.equal(body.balances[KEY].ok, true)
    assert.equal(body.accounts[0].lastError.code, 'QUOTA')
    assert.equal(ledger(home).accounts[KEY].lastError.code, 'QUOTA')
    mode = 'healthy'
    await new Promise((resolve) => setTimeout(resolve, 5))
    const after = await postBalance(host)
    assert.equal(after.accounts[0].lastError, null)
    assert.equal(ledger(home).accounts[KEY].lastError, undefined)
    cleanup(host)
  }
  console.log('ok a failure concurrent with an older probe survives; the next probe clears it')
} finally {
  globalThis.fetch = realFetch
  for (const key of HOST_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
}

console.log('\nALL QUOTA RECOVERY CHECKS PASSED')
