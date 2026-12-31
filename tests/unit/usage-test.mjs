// Behavioral harness for the usage ledger + its two Fetch routes.
// Every scenario imports a fresh module instance (module-level ledger state) so
// assertions stay independent; persistence scenarios share one temporary home.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-usage-'))
// Isolate from any host-installed Antigravity CLI: these scenarios cover the
// configured model provider and must not pick up the machine's own login.
process.env.LOCALAPPDATA = join(ROOT, 'no-host-apps')
process.env.USERPROFILE = join(ROOT, 'no-host-home')
process.env.HOME = join(ROOT, 'no-host-home')
process.env.PATH = join(ROOT, 'no-host-path')
const moduleUrl = new URL('../../dist/index.js', import.meta.url).href
let sequence = 0

/** A fresh copy of the plugin module, so its in-memory ledger starts empty. */
async function freshModules() {
  sequence += 1
  return await import(`${moduleUrl}?case=${sequence}`)
}

/**
 * Apply the real plugin against a fake Cordis context.
 * @param where - temporary Harness home for this scenario.
 * @returns listeners, exact Fetch routes, disposers.
 */
async function makeHost(where, options = {}) {
  process.env.DSH_HOME = where
  if (options.clean !== false) rmSync(where, { recursive: true, force: true })
  const { apply, Config } = await freshModules()
  const listeners = []
  const routes = new Map()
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
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    },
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
    llm: { registerAdapter: () => () => {}, stream: () => { throw new Error('no failover expected in this harness') } },
  }
  apply(ctx, Config({
    providers: [{
      id: 'opencode-go',
      name: 'OpenCode Go',
      catalog: true,
      ...(options.balanceKind === undefined ? { balanceKind: 'none' } : { balanceKind: options.balanceKind }),
      accounts: [
        { id: 'a1', label: '主账号', ref: 'OPENCODE_GO_API_KEY' },
        { id: 'a2', label: '工作账号', ref: 'OPENCODE_GO_2_API_KEY' },
      ],
    }],
    failover: { enabled: false },
  }))
  const streamListeners = listeners.filter((row) => row.event === 'llm/stream')
  assert.equal(streamListeners.length, 2, 'two llm/stream listeners')
  assert.equal(routes.size, 10, 'usage, in-use, balance, test, model-limits and the ChatGPT OAuth route group are registered')
  return { listeners, streamListeners, routes, disposers }
}

const USAGE_CHUNKS = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'hello' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'hello' } },
  { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 7, reasoningTokens: 3 } },
  { type: 'finish', reason: { kind: 'stop' } },
]
const FAILURE_CHUNKS = [
  { type: 'usage', usage: { inputTokens: 5, outputTokens: 0 } },
  { type: 'finish', reason: { kind: 'error', failure: { message: 'quota exhausted', code: 'QUOTA' } } },
]

/** Run one chunk script through the real listener chain. */
async function runStream(host, chunks, provider = 'opencode-go') {
  const options = { provider, model: 'm', messages: [] }
  const downstream = () => (async function* () { for (const chunk of chunks) yield chunk })()
  const out = []
  for await (const chunk of host.streamListeners[0].listener(options, () => host.streamListeners[1].listener(options, downstream))) out.push(chunk)
  return out
}

/** Read the page's GET snapshot. */
async function readSnapshot(host) {
  const route = host.routes.get('/api/provider-accounts-usage')
  assert.equal(typeof route?.fetch, 'function', 'GET route registered')
  const response = await route.fetch(new Request('http://127.0.0.1:55099/api/provider-accounts-usage'))
  assert.equal(response.status, 200)
  return await response.json()
}

// --- 1. A successful stream is accounted to the active account ---------------
{
  const host = await makeHost(`${ROOT}/tmp-home-usage-1`)
  const out = await runStream(host, USAGE_CHUNKS)
  assert.deepEqual(out, USAGE_CHUNKS, 'chunks pass through unchanged')
  const snapshot = await readSnapshot(host)
  assert.equal(snapshot.accounts.length, 2, 'one row per configured account')
  const row = snapshot.accounts.find((account) => account.ref === 'OPENCODE_GO_API_KEY')
  assert.equal(row.active, true, 'route apiKeyEnv marks the active account')
  assert.equal(row.requests, 1)
  assert.equal(row.input, 100)
  assert.equal(row.output, 20)
  assert.equal(row.cacheRead, 7)
  assert.equal(row.reasoning, 3)
  assert.equal(row.failures, 0)
  assert.ok(row.lastUsedAt > 0)
  const today = Object.keys(row.days)[0]
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(row.days[today].requests, 1)
  assert.equal(row.days[today].input, 100)
  assert.equal(snapshot.providers[0].id, 'opencode-go')
  assert.equal(snapshot.providers[0].activeRef, 'OPENCODE_GO_API_KEY')
  assert.deepEqual(snapshot.balances, {})
  host.disposers.forEach((dispose) => dispose())
  console.log('ok 1 successful stream accounted to the active account')
}

// --- 2. A terminal failure is recorded with its code -------------------------
{
  const host = await makeHost(`${ROOT}/tmp-home-usage-2`)
  await runStream(host, FAILURE_CHUNKS)
  const snapshot = await readSnapshot(host)
  const row = snapshot.accounts.find((account) => account.ref === 'OPENCODE_GO_API_KEY')
  assert.equal(row.requests, 1)
  assert.equal(row.failures, 1)
  assert.equal(row.lastError.code, 'QUOTA')
  assert.deepEqual(Object.keys(row.lastError).sort(), ['at', 'code'])
  assert.equal(row.lastError.message, undefined)
  assert.equal(row.input, 5)
  // No terminal finish (cancel/disconnect) leaves the sticky failure visible.
  await runStream(host, [{ type: 'block-start', index: 0, blockType: 'text' }])
  const partial = (await readSnapshot(host)).accounts.find((account) => account.ref === 'OPENCODE_GO_API_KEY')
  assert.equal(partial.lastError.code, 'QUOTA', 'an attempt without a terminal finish keeps the request error marker')
  // A later non-error finish proves the account answered and clears the marker.
  await runStream(host, USAGE_CHUNKS)
  const recovered = (await readSnapshot(host)).accounts.find((account) => account.ref === 'OPENCODE_GO_API_KEY')
  assert.equal(recovered.lastError, null, 'a successful terminal finish clears the sticky request error')
  assert.equal(recovered.failures, 1, 'clearing the marker retains historical failure counts')
  assert.equal(recovered.requests, 3, 'the partial and successful attempts are both counted')
  host.disposers.forEach((dispose) => dispose())
  console.log('ok 2 terminal failure recorded with its code; a successful finish clears the sticky marker')
}

// --- 3. Unmanaged providers are not counted ---------------------------------
{
  const host = await makeHost(`${ROOT}/tmp-home-usage-3`)
  await runStream(host, USAGE_CHUNKS, 'deepseek-official')
  const snapshot = await readSnapshot(host)
  assert.equal(snapshot.accounts.length, 2, 'unmanaged route still exposes both configured account rows')
  assert.deepEqual(snapshot.accounts.map((account) => account.ref), ['OPENCODE_GO_API_KEY', 'OPENCODE_GO_2_API_KEY'], 'unmanaged route keeps the exact account refs')
  const total = snapshot.accounts.reduce((sum, account) => sum + account.requests, 0)
  assert.equal(total, 0, 'unmanaged route leaves the ledger alone')
  host.disposers.forEach((dispose) => dispose())
  console.log('ok 3 unmanaged providers are not counted')
}

// --- 4. The ledger persists to the Harness home ------------------------------
{
  const home = `${ROOT}/tmp-home-usage-4`
  const host = await makeHost(home)
  await runStream(host, USAGE_CHUNKS)
  host.disposers.forEach((dispose) => dispose())
  const parsed = JSON.parse(readFileSync(`${home}/storages/provider-accounts/usage.json`, 'utf8'))
  assert.equal(parsed.version, 1)
  const key = 'opencode-go::OPENCODE_GO_API_KEY'
  assert.ok(parsed.accounts[key], 'row persisted')
  assert.equal(parsed.accounts[key].input, 100)
  assert.ok(parsed.updatedAt > 0)
  console.log('ok 4 ledger persisted to $DSH_HOME/storages/provider-accounts/usage.json')
}

// --- 5. A fresh activation reloads the persisted rows ------------------------
{
  const home = `${ROOT}/tmp-home-usage-5`
  const first = await makeHost(home)
  await runStream(first, USAGE_CHUNKS)
  first.disposers.forEach((dispose) => dispose())

  const second = await makeHost(home, { clean: false }) // new module instance, same home
  const snapshot = await readSnapshot(second)
  const row = snapshot.accounts.find((account) => account.ref === 'OPENCODE_GO_API_KEY')
  assert.equal(row.requests, 1, 'persisted requests reloaded')
  assert.equal(row.input, 100, 'persisted tokens reloaded')
  second.disposers.forEach((dispose) => dispose())
  console.log('ok 5 a fresh activation reloads persisted usage')
}

// --- 6. The balance route answers even with no adapter -----------------------
{
  const host = await makeHost(`${ROOT}/tmp-home-usage-6`)
  const route = host.routes.get('/api/provider-accounts-balance')
  assert.equal(typeof route?.fetch, 'function', 'POST route registered')
  const response = await route.fetch(new Request('http://127.0.0.1:55099/api/provider-accounts-balance', { method: 'POST' }))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.accounts.length, 2, 'balance route returns both configured accounts')
  assert.deepEqual(body.accounts.map((account) => account.ref), ['OPENCODE_GO_API_KEY', 'OPENCODE_GO_2_API_KEY'], 'balance route keeps the exact account refs')
  assert.deepEqual(body.balances, {})
  host.disposers.forEach((dispose) => dispose())
  console.log('ok 6 balance route answers without a provider adapter')
}

// --- 7. The OpenCode adapter turns the provider payload into balance fields --
{
  const realFetch = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    seen.push({ target, authorization: init?.headers?.authorization })
    if (target.includes('/zen/go/v1/usage')) {
      return new Response(JSON.stringify({
        usage: {
          rolling: { status: 'ok', percent: 0, resetsAt: '2026-10-20T06:41:32.000Z' },
          weekly: { status: 'ok', percent: 12.5, resetsAt: '2026-10-27T00:00:00.000Z' },
          monthly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-20T17:36:16.000Z' },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (target.includes('/console/api/billing/status')) {
      return new Response(JSON.stringify({ availableMicroCents: 1230000000, mode: 'prepaid' }), { status: 200 })
    }
    if (target.includes('/console/api/go/status')) {
      return new Response(JSON.stringify({
        access: {
          meters: {
            fiveHour: { usedMicroCents: 405, limitMicroCents: 1200000000, resetsAt: '2026-10-20T06:41:32Z' },
            week: { usedMicroCents: 405, limitMicroCents: 3000000000 },
            month: { usedMicroCents: 405, limitMicroCents: 6000000000 },
          },
        },
      }), { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }
  try {
    const host = await makeHost(`${ROOT}/tmp-home-usage-7`, { balanceKind: 'opencode-zen' })
    const route = host.routes.get('/api/provider-accounts-balance')
    const response = await route.fetch(new Request('http://127.0.0.1:55099/api/provider-accounts-balance', { method: 'POST' }))
    assert.equal(response.status, 200)
    const body = await response.json()
    const key = 'opencode-go::OPENCODE_GO_API_KEY'
    const balance = body.balances[key]
    assert.ok(balance, 'balance row exists for the active account')
    assert.equal(balance.ok, true, 'adapter succeeded')
    assert.equal(balance.kind, 'opencode-zen')
    const fields = Object.fromEntries(balance.fields.map((field) => [field.key, field.value]))
    assert.equal(fields.rolling, '0%')
    assert.equal(fields.weekly, '12.5%')
    assert.equal(fields.monthly, '100%')
    assert.equal(fields.balance, '$12.30')
    assert.equal(fields.fiveHourSpend, '$0.00 / $12.00')
    assert.equal(fields.weeklySpend, '$0.00 / $30.00')
    assert.equal(fields.monthlyStatus, 'rate-limited')
    assert.equal(fields.weeklyReset, '2026-10-27T00:00:00.000Z')
    // Structured gauges: the page draws these as progress bars.
    assert.ok(Array.isArray(balance.meters), 'balance carries structured meters')
    const gauge = Object.fromEntries(balance.meters.map((meter) => [meter.id, meter]))
    assert.deepEqual(Object.keys(gauge).sort(), ['fiveHour', 'monthly', 'weekly'])
    assert.equal(gauge.fiveHour.percent, 0, 'gauge fiveHour percent')
    assert.equal(gauge.weekly.percent, 12.5, 'gauge weekly percent')
    assert.equal(gauge.monthly.percent, 100, 'gauge monthly percent')
    assert.equal(gauge.monthly.status, 'rate-limited', 'gauge monthly status')
    assert.equal(gauge.weekly.resetsAt, '2026-10-27T00:00:00.000Z', 'gauge weekly reset')
    assert.equal(gauge.fiveHour.usedUSD, 0, 'gauge fiveHour used dollars')
    assert.equal(gauge.fiveHour.limitUSD, 12, 'gauge fiveHour limit dollars')
    assert.equal(gauge.weekly.limitUSD, 30, 'gauge weekly limit dollars')
    assert.equal(gauge.monthly.limitUSD, 60, 'gauge monthly limit dollars')
    const usageCalls = seen.filter((call) => call.target.includes('/zen/go/v1/usage'))
    assert.ok(usageCalls.length >= 1, 'usage endpoint probed')
    assert.equal(usageCalls[0].authorization, 'Bearer sk-not-real', 'credential forwarded as a bearer token')
    // The shape version is what lets a newer Host repair an old entry exactly
    // once; pruning must not drop it.
    const ledger = JSON.parse(readFileSync(`${ROOT}/tmp-home-usage-7/storages/provider-accounts/usage.json`, 'utf8'))
    assert.equal(ledger.balances[key].version, 2, 'the probe stores the balance shape version')

    // A later failed refresh keeps the last good meters locally and on the
    // page, marks them stale, and withholds the raw probe exception.
    let failProbe = false
    const healthyFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      if (failProbe) throw new Error('TypeError: upstream socket reset at /srv/provider/stream.js:42 token=sk-secret')
      return healthyFetch(url, init)
    }
    try {
      failProbe = true
      const failedResponse = await route.fetch(new Request('http://127.0.0.1:55099/api/provider-accounts-balance', { method: 'POST' }))
      assert.equal(failedResponse.status, 200)
      const failedBody = await failedResponse.json()
      const stale = failedBody.balances[key]
      assert.equal(stale.ok, false, 'failed refresh remains an explicit failure')
      assert.equal(stale.stale, true, 'failed refresh is marked stale')
      assert.equal(typeof stale.lastOkAt, 'number', 'last successful timestamp survives a failed refresh')
      assert.deepEqual(stale.meters.map((meter) => meter.id).sort(), ['fiveHour', 'monthly', 'weekly'], 'failed refresh keeps all cached meters')
      assert.equal(stale.fields.find((field) => field.key === 'balance').value, '$12.30', 'failed refresh keeps cached dollar fields')
      assert.equal(stale.error, undefined, 'page balance projection omits the raw probe exception')
      assert.equal(JSON.stringify(failedBody).includes('sk-secret'), false, 'page snapshot contains no raw exception or token fragment')
      assert.equal(JSON.stringify(failedBody).includes('/srv/provider'), false, 'page snapshot contains no exception path')
      const rawLedger = JSON.parse(readFileSync(`${ROOT}/tmp-home-usage-7/storages/provider-accounts/usage.json`, 'utf8'))
      assert.equal(rawLedger.balances[key].stale, true, 'local ledger records the stale marker')
      assert.match(rawLedger.balances[key].error, /TypeError/, 'raw probe error remains local for diagnosis')
      assert.equal(rawLedger.balances[key].meters.length, 3, 'local ledger keeps cached meters for restart recovery')
    } finally {
      globalThis.fetch = healthyFetch
      host.disposers.forEach((dispose) => dispose())
    }

    // Re-reading through a fresh module (a restart) keeps the version and the
    // stale cached meters, so the snapshot does not look outdated or blank.
    const offlineFetch = async () => { throw new Error('offline during reload') }
    globalThis.fetch = offlineFetch
    const reloaded = await makeHost(`${ROOT}/tmp-home-usage-7`, { clean: false, balanceKind: 'opencode-zen' })
    const snapshot = await readSnapshot(reloaded)
    await new Promise((resolve) => setTimeout(resolve, 100))
    globalThis.fetch = healthyFetch
    assert.equal(snapshot.balances[key].version, 2, 'a reload keeps the balance shape version')
    assert.equal(snapshot.balances[key].stale, true, 'a reload keeps the stale marker')
    assert.equal(snapshot.balances[key].meters.length, 3, 'a reload keeps cached meters')
    assert.equal(snapshot.balances[key].error, undefined, 'a reload still withholds raw probe errors')
    reloaded.disposers.forEach((dispose) => dispose())
    console.log('ok 7 OpenCode adapter maps usage, dollars and balance, retaining cached meters across failed refreshes and reloads')
  } finally {
    globalThis.fetch = realFetch
  }
}

// --- 8. A refused probe is recorded, not thrown ------------------------------
{
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('unauthorized', { status: 401 })
  try {
    const host = await makeHost(`${ROOT}/tmp-home-usage-8`, { balanceKind: 'opencode-zen' })
    const route = host.routes.get('/api/provider-accounts-balance')
    const response = await route.fetch(new Request('http://127.0.0.1:55099/api/provider-accounts-balance', { method: 'POST' }))
    assert.equal(response.status, 200, 'route still answers')
    const body = await response.json()
    const key = 'opencode-go::OPENCODE_GO_API_KEY'
    assert.equal(body.balances[key].ok, false)
    assert.equal(body.balances[key].stale, undefined, 'a first failure has no cached reading to mark stale')
    assert.equal(body.balances[key].error, undefined, 'the page projection omits the raw refused-probe text')
    const ledger = JSON.parse(readFileSync(`${ROOT}/tmp-home-usage-8/storages/provider-accounts/usage.json`, 'utf8'))
    assert.match(ledger.balances[key].error, /401/, 'the local ledger retains probe diagnostics')
    host.disposers.forEach((dispose) => dispose())
    console.log('ok 8 a refused probe is recorded locally, projected without raw text, and not thrown')
  } finally {
    globalThis.fetch = realFetch
  }
}

// --- 9. Retired CLI quota probes are purged without touching local accounting -
{
  const home = `${ROOT}/tmp-home-usage-9`
  const grokKey = 'grok-build::GROK_BUILD_OAUTH'
  const copilotKey = 'github-copilot::GITHUB_COPILOT_AGENT_SYSTEM'
  const opencodeKey = 'opencode-go::OPENCODE_GO_API_KEY'
  rmSync(home, { recursive: true, force: true })
  mkdirSync(join(home, 'storages', 'provider-accounts'), { recursive: true })
  const now = Date.now()
  const todayStamp = new Date(now)
  const today = `${todayStamp.getFullYear()}-${String(todayStamp.getMonth() + 1).padStart(2, '0')}-${String(todayStamp.getDate()).padStart(2, '0')}`
  // A Grok Build account that has been serving requests locally for a while.
  writeFileSync(join(home, 'provider-agent-accounts.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'grok-1',
      label: 'grok@example.test',
      home: join(home, 'grok-home'),
      active: true,
      usageRef: 'GROK_BUILD_OAUTH',
    }],
    loadBalance: false,
  }, null, 2))
  // The ledger from the previous release still carries fake cached readings for
  // Grok Build and an orphaned external agent whose probe never existed.
  writeFileSync(join(home, 'storages', 'provider-accounts', 'usage.json'), JSON.stringify({
    version: 1,
    updatedAt: now - 60_000,
    accounts: {
      [grokKey]: {
        providerId: 'grok-build',
        ref: 'GROK_BUILD_OAUTH',
        requests: 12,
        failures: 1,
        switches: 0,
        input: 5000,
        output: 1200,
        cacheRead: 20000,
        cacheWrite: 0,
        reasoning: 300,
        lastUsedAt: now - 60_000,
        days: {
          [today]: { requests: 4, failures: 1, input: 900, output: 300, cacheRead: 4000, cacheWrite: 0 },
        },
        models: {},
      },
    },
    balances: {
      [grokKey]: {
        kind: 'grok-build',
        ok: false,
        version: 2,
        fetchedAt: now,
        fields: [
          { key: 'plan', value: 'GrokPro' },
          { key: 'weeklyReset', value: '2026-12-29T15:54:34Z' },
        ],
        meters: [{ id: 'weekly', percent: 5, resetsAt: '2026-12-29T15:54:34Z', status: 'ok' }],
        stale: true,
        lastOkAt: now - 86_400_000,
        error: 'grok usage: this CLI route cannot read the plan limit; retained the last cached reading',
      },
      [copilotKey]: {
        kind: 'github-copilot',
        ok: false,
        version: 2,
        fetchedAt: now,
        fields: [],
        meters: [],
        error: 'github-copilot usage: this CLI route cannot read the plan limit; local prompt/token accounting remains active',
      },
    },
  }, null, 2))

  const realFetch = globalThis.fetch
  const probedUrls = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    probedUrls.push(target)
    if (target.includes('/zen/go/v1/usage')) {
      return new Response(JSON.stringify({
        usage: {
          rolling: { status: 'ok', percent: 0, resetsAt: '2026-10-20T06:41:32.000Z' },
          weekly: { status: 'ok', percent: 12.5, resetsAt: '2026-10-27T00:00:00.000Z' },
          monthly: { status: 'ok', percent: 40, resetsAt: '2026-11-20T17:36:16.000Z' },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (target.includes('/console/api/billing/status')) {
      return new Response(JSON.stringify({ availableMicroCents: 1230000000, mode: 'prepaid' }), { status: 200 })
    }
    if (target.includes('/console/api/go/status')) {
      return new Response(JSON.stringify({
        access: {
          meters: {
            fiveHour: { usedMicroCents: 405, limitMicroCents: 1200000000, resetsAt: '2026-10-20T06:41:32Z' },
            week: { usedMicroCents: 405, limitMicroCents: 3000000000 },
            month: { usedMicroCents: 405, limitMicroCents: 6000000000 },
          },
        },
      }), { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }
  let host
  try {
    host = await makeHost(home, { clean: false, balanceKind: 'opencode-zen' })

    const snapshot = await readSnapshot(host)
    assert.equal(snapshot.balances[grokKey], undefined, 'the cached grok-build balance is not exposed to the page')
    assert.equal(snapshot.balances[copilotKey], undefined, 'the orphaned github-copilot balance is not exposed to the page')
    const grokRow = snapshot.accounts.find((account) => account.providerId === 'grok-build' && account.ref === 'GROK_BUILD_OAUTH')
    assert.ok(grokRow, 'the grok-build account row stays visible')
    assert.equal(grokRow.requests, 12, 'grok-build request count survives the purge')
    assert.equal(grokRow.input, 5000, 'grok-build input tokens survive the purge')
    assert.equal(grokRow.output, 1200, 'grok-build output tokens survive the purge')
    assert.equal(grokRow.cacheRead, 20000, 'grok-build cache reads survive the purge')
    assert.equal(grokRow.reasoning, 300, 'grok-build reasoning tokens survive the purge')
    assert.equal(grokRow.days[today]?.requests, 4, 'the today bucket survives the purge')

    const onDisk = JSON.parse(readFileSync(join(home, 'storages', 'provider-accounts', 'usage.json'), 'utf8'))
    assert.equal(onDisk.balances[grokKey], undefined, 'the purged grok-build balance is removed from the persisted ledger')
    assert.equal(onDisk.balances[copilotKey], undefined, 'the purged orphaned balance is removed from the persisted ledger')
    assert.ok(onDisk.accounts[grokKey], 'the local grok-build accounting row stays persisted')

    const route = host.routes.get('/api/provider-accounts-balance')
    assert.equal(typeof route?.fetch, 'function', 'POST balance route registered')
    const response = await route.fetch(new Request('http://127.0.0.1:55099/api/provider-accounts-balance', { method: 'POST' }))
    assert.equal(response.status, 200, 'balance refresh route answers')
    const refreshed = await response.json()
    assert.equal(refreshed.balances[grokKey], undefined, 'a balance refresh does not recreate a grok-build entry')
    assert.equal(refreshed.balances[copilotKey], undefined, 'a balance refresh does not recreate the orphaned entry')
    assert.ok(refreshed.balances[opencodeKey], 'the supported opencode-go account is refreshed')
    assert.equal(refreshed.balances[opencodeKey].ok, true, 'the opencode-go reading is a real successful probe')
    assert.ok(Object.keys(refreshed.balances).length > 0, 'the refresh produced at least one balance entry')
    assert.ok(Object.values(refreshed.balances).every((entry) => entry.ok === true), 'every surviving balance entry is a successful live reading')
    assert.ok(probedUrls.some((target) => target.includes('/zen/go/v1/usage')), 'the supported provider probe actually ran')

    const afterRefresh = JSON.parse(readFileSync(join(home, 'storages', 'provider-accounts', 'usage.json'), 'utf8'))
    assert.equal(afterRefresh.balances[grokKey], undefined, 'the refresh never persists a grok-build balance')
    assert.equal(afterRefresh.balances[copilotKey], undefined, 'the refresh never persists the orphaned balance')
    assert.ok(afterRefresh.accounts[grokKey], 'the refresh keeps local grok-build accounting on disk')
    console.log('ok 9 retired CLI quota probes are purged and never recreated while local accounting is retained')
  } finally {
    // Let the cold-start balance refresh settle against the mock before restoring fetch.
    await new Promise((resolve) => setTimeout(resolve, 100))
    host?.disposers.forEach((dispose) => dispose())
    globalThis.fetch = realFetch
  }
}

console.log('\nALL USAGE CHECKS PASSED')
