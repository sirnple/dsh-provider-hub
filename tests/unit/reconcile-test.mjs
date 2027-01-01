// Harness for the Host self-healing route repair: a provider that the
// page manages must always have a live llm-pi-ai route, even after another
// surface (the Models page) removed it.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-reconcile-'))
const moduleUrl = new URL('../../dist/index.js', import.meta.url).href
const reasoning = await import(new URL('../../dist/lib/routing/reconcile.js', import.meta.url).href)
let sequence = 0

async function freshModules() {
  sequence += 1
  return await import(`${moduleUrl}?reconcile=${sequence}`)
}

const NOW = Date.now()

/** Write a ledger file the plugin loads at activation. */
function seedLedger(home, balances) {
  mkdirSync(`${home}/storages/provider-accounts`, { recursive: true })
  writeFileSync(`${home}/storages/provider-accounts/usage.json`, JSON.stringify({ version: 1, accounts: {}, balances, updatedAt: NOW }))
}

/** A fake Cordis context whose configEditor mutates one in-memory lm-pi-ai entry. */
function makeHost({ home, route, credentials, providers }) {
  process.env.DSH_HOME = home
  const listeners = []
  const disposers = []
  const edits = []
  const entry = { options: { id: 'llm-pi-ai', config: route === undefined ? {} : { providers: structuredClone(route) } } }
  const ctx = {
    fiber: {},
    logger: { info() {}, warn() {} },
    get: (service) => {
      if (service === 'configEditor') {
        return {
          entries: () => [entry],
          edit: async (target, change) => {
            const next = change(structuredClone(target.options.config ?? {}), {})
            edits.push(structuredClone(next))
            target.options.config = next
          },
        }
      }
      if (service === 'credentials') {
        return {
          resolve: async (ref) => ({ value: 'sk-not-real' }),
          describe: async (ref) => ({ configured: credentials[ref] !== false, source: 'store', writable: true }),
        }
      }
      return undefined
    },
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    inject: (deps, callback) => {
      const services = {}
      if (deps.includes('settings')) services.settings = { configure: () => () => {} }
      if (deps.includes('connection')) {
        services.connection = { fetch: { register: () => () => {} } }
      }
      callback({ ...services, effect: ctx.effect, fiber: {} })
    },
    on: (event, listener) => { listeners.push({ event, listener }) },
    llm: { registerAdapter: () => () => {}, stream: () => { throw new Error('no model call in this harness') } },
  }
  return { ctx, listeners, disposers, edits, entry, providers }
}

async function activate(options) {
  const { apply, Config } = await freshModules()
  const host = makeHost(options)
  apply(host.ctx, Config({
    providers: options.providers,
    failover: { enabled: false },
  }))
  return host
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 350))
const dispose = (host) => host.disposers.forEach((fn) => fn())

const ACCOUNTS = [
  { id: 'a1', label: '主账号', ref: 'OPENCODE_GO_API_KEY_0' },
  { id: 'a2', label: '工作账号', ref: 'OPENCODE_GO_API_KEY_1' },
]
const PROVIDERS = [{ id: 'opencode-go', name: 'OpenCode Go', catalog: true, balanceKind: 'none', accounts: ACCOUNTS }]
const GO_NAMES = { 'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash 1214' } }

// 1. A missing route is recreated at activation, preferring the account whose
//    last balance probe succeeded.
{
  const home = `${ROOT}/tmp-reconcile-1`
  rmSync(home, { recursive: true, force: true })
  seedLedger(home, {
    'opencode-go::OPENCODE_GO_API_KEY_0': { kind: 'opencode-zen', ok: false, fetchedAt: NOW, fields: [], meters: [], error: '403' },
    'opencode-go::OPENCODE_GO_API_KEY_1': { kind: 'opencode-zen', ok: true, fetchedAt: NOW, fields: [], meters: [] },
  })
  const host = await activate({ home, route: undefined, credentials: {}, providers: PROVIDERS })
  await settle()
  assert.equal(host.edits.length, 1, 'one repair edit')
  assert.deepEqual(host.edits[0].providers['opencode-go'], {
    apiKeyEnv: 'OPENCODE_GO_API_KEY_1', displayName: 'OpenCode Go', modelOverrides: GO_NAMES,
  }, 'route created with the healthy account, display name and current OpenCode Go model name')
  assert.ok(host.listeners.some((row) => row.event === 'llm/adapters-updated'), 'adapter updates are observed')
  assert.ok(host.listeners.some((row) => row.event === 'loader/volatile-update'), 'volatile updates are observed')
  dispose(host)
  console.log('ok 1 missing route recreated, healthy account preferred')
}

// 2. A keyless route is pointed at an account without losing its other fields.
{
  const home = `${ROOT}/tmp-reconcile-2`
  rmSync(home, { recursive: true, force: true })
  const host = await activate({
    home,
    route: { 'opencode-go': { displayName: 'Custom label', models: [{ id: 'm1' }] } },
    credentials: {},
    providers: PROVIDERS,
  })
  await settle()
  assert.equal(host.edits.length, 1, 'one repair edit')
  assert.deepEqual(host.edits[0].providers['opencode-go'], {
    displayName: 'Custom label', models: [{ id: 'm1' }], apiKeyEnv: 'OPENCODE_GO_API_KEY_0',
  }, 'keyless route is pointed at the first account, its own label and models survive')
  dispose(host)
  console.log('ok 2 keyless route pointed at an account')
}

// 3. A route whose reference no longer resolves is repointed.
{
  const home = `${ROOT}/tmp-reconcile-3`
  rmSync(home, { recursive: true, force: true })
  const host = await activate({
    home,
    route: { 'opencode-go': { apiKeyEnv: 'GONE_API_KEY' } },
    credentials: { GONE_API_KEY: false },
    providers: PROVIDERS,
  })
  await settle()
  assert.equal(host.edits.length, 1, 'one repair edit')
  assert.equal(host.edits[0].providers['opencode-go'].apiKeyEnv, 'OPENCODE_GO_API_KEY_0', 'unresolved reference replaced')
  assert.equal(host.edits[0].providers['opencode-go'].displayName, 'OpenCode Go', 'the repointed route gains the provider name')
  dispose(host)
  console.log('ok 3 unresolved reference repointed')
}

// 4. A healthy, already-labelled route is left alone.
{
  const home = `${ROOT}/tmp-reconcile-4`
  rmSync(home, { recursive: true, force: true })
  const host = await activate({
    home,
    route: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY_1', displayName: 'OpenCode Go', modelOverrides: GO_NAMES } },
    credentials: {},
    providers: PROVIDERS,
  })
  await settle()
  assert.equal(host.edits.length, 0, 'no edit for a healthy route')
  dispose(host)
  console.log('ok 4 healthy route untouched')
}

// 4b. A healthy but nameless route gains the provider's display name once.
{
  const home = `${ROOT}/tmp-reconcile-4b`
  rmSync(home, { recursive: true, force: true })
  const host = await activate({
    home,
    route: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY_1' } },
    credentials: {},
    providers: PROVIDERS,
  })
  await settle()
  assert.equal(host.edits.length, 1, 'one label edit')
  assert.deepEqual(host.edits[0].providers['opencode-go'], {
    apiKeyEnv: 'OPENCODE_GO_API_KEY_1', displayName: 'OpenCode Go', modelOverrides: GO_NAMES,
  }, 'only the missing label and model name were added')
  dispose(host)
  console.log('ok 4b nameless healthy route labelled once')
}

// 4c. A healthy existing route with the bundled stale model name receives the
//     current official name once, preserving unrelated route fields.
{
  const home = `${ROOT}/tmp-reconcile-4c`
  rmSync(home, { recursive: true, force: true })
  const host = await activate({
    home,
    route: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY_1', displayName: 'OpenCode Go', headers: { 'x-test': 'keep' } } },
    credentials: {},
    providers: PROVIDERS,
  })
  await settle()
  assert.equal(host.edits.length, 1, 'one catalog-name edit')
  assert.deepEqual(host.edits[0].providers['opencode-go'], {
    apiKeyEnv: 'OPENCODE_GO_API_KEY_1', displayName: 'OpenCode Go', headers: { 'x-test': 'keep' }, modelOverrides: GO_NAMES,
  }, 'only the missing model display name was added')
  host.listeners.find((row) => row.event === 'llm/adapters-updated').listener()
  await settle()
  assert.equal(host.edits.length, 1, 'the installed model name settles after one repair')
  dispose(host)
  console.log('ok 4c bundled stale catalog name refreshed once')
}

// 4d. A user-selected display name for that model survives reconciliation.
{
  const home = `${ROOT}/tmp-reconcile-4d`
  rmSync(home, { recursive: true, force: true })
  const custom = { 'deepseek-v4.1-flash': { name: 'My DeepSeek', reasoningEfforts: false } }
  const host = await activate({
    home,
    route: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY_1', displayName: 'OpenCode Go', modelOverrides: custom } },
    credentials: {},
    providers: PROVIDERS,
  })
  await settle()
  assert.equal(host.edits.length, 0, 'manual model customization is left alone')
  dispose(host)
  console.log('ok 4d manual model override preserved')
}

// 5. A provider with no accounts is never materialized.
{
  const home = `${ROOT}/tmp-reconcile-5`
  rmSync(home, { recursive: true, force: true })
  const host = await activate({ home, route: undefined, credentials: {}, providers: [{ ...PROVIDERS[0], accounts: [] }] })
  await settle()
  assert.equal(host.edits.length, 0, 'no route without an account')
  dispose(host)
  console.log('ok 5 account-less provider creates nothing')
}

// 6. A hand-declared (custom) provider is materialized with its endpoint fields.
{
  const home = `${ROOT}/tmp-reconcile-6`
  rmSync(home, { recursive: true, force: true })
  const host = await activate({
    home,
    route: undefined,
    credentials: {},
    providers: [{
      id: 'acme',
      name: 'Acme',
      catalog: false,
      api: 'openai-completions',
      baseURL: 'https://gateway.acme.example/v1',
      models: [{ id: 'acme-think', name: 'Acme Think', contextWindow: 262144, maxTokens: 32768, input: ['text'] }],
      balanceKind: 'none',
      accounts: [{ id: 'a1', label: '主账号', ref: 'ACME_API_KEY' }],
    }],
  })
  await settle()
  assert.equal(host.edits.length, 1, 'one repair edit')
  const profile = host.edits[0].providers.acme
  assert.equal(profile.apiKeyEnv, 'ACME_API_KEY')
  assert.equal(profile.displayName, 'Acme')
  assert.equal(profile.api, 'openai-completions')
  assert.equal(profile.baseURL, 'https://gateway.acme.example/v1')
  assert.deepEqual(profile.models, [{ id: 'acme-think', name: 'Acme Think', contextWindow: 262144, maxTokens: 32768, input: ['text'] }], 'custom model keeps every declared field')
  dispose(host)
  console.log('ok 6 custom route carries api, endpoint and models')
}

// 7. Removing the route later (e.g. from the Models page) is repaired on the
//    adapter-update signal.
{
  const home = `${ROOT}/tmp-reconcile-7`
  rmSync(home, { recursive: true, force: true })
  const host = await activate({
    home,
    route: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY_1', displayName: 'OpenCode Go', modelOverrides: GO_NAMES } },
    credentials: {},
    providers: PROVIDERS,
  })
  await settle()
  assert.equal(host.edits.length, 0, 'starts healthy')
  host.entry.options.config = { providers: {} } // what a delete on another surface leaves
  const listener = host.listeners.find((row) => row.event === 'llm/adapters-updated')
  listener.listener()
  await settle()
  assert.equal(host.edits.length, 1, 'the removal triggers one repair')
  assert.ok(host.entry.options.config.providers['opencode-go'], 'route is back')
  assert.equal(host.entry.options.config.providers['opencode-go'].apiKeyEnv, 'OPENCODE_GO_API_KEY_1')
  assert.deepEqual(host.entry.options.config.providers['opencode-go'].modelOverrides, GO_NAMES, 'recreated route keeps the current model name')
  dispose(host)
  console.log('ok 7 a later removal is repaired on the adapter update')
}

// 8. The pure sanitizer enforces the exact llm-pi-ai reasoning contract.
{
  const { THINKING_LEVELS, normalizeReasoningEfforts, normalizeReasoningLevel } = reasoning
  assert.deepEqual([...THINKING_LEVELS], ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(normalizeReasoningLevel('high'), 'high')
  assert.equal(normalizeReasoningLevel('xhigh'), 'xhigh')
  assert.equal(normalizeReasoningLevel('max'), 'max')
  assert.equal(normalizeReasoningLevel('turbo'), undefined)
  assert.equal(normalizeReasoningLevel(''), undefined)
  assert.equal(normalizeReasoningLevel(null), undefined)
  for (const invalid of [{}, { off: null }, { low: null }, { low: '' }, { low: 'low', high: null }, { low: 'low', bogus: 'x' }, [], 'high', 3, null]) {
    assert.equal(normalizeReasoningEfforts(invalid), undefined, `invalid reasoningEfforts rejected: ${JSON.stringify(invalid)}`)
  }
  assert.equal(normalizeReasoningEfforts(false), false, 'false explicitly disables reasoning')
  assert.deepEqual(normalizeReasoningEfforts({ low: 'low', medium: 'medium', high: 'high' }), { low: 'low', medium: 'medium', high: 'high' })
  assert.deepEqual(normalizeReasoningEfforts({ off: null, low: 'low', high: 'high' }), { off: null, low: 'low', high: 'high' })
  assert.deepEqual(normalizeReasoningEfforts({ high: 'H', off: 'none', minimal: 'm', low: 'l', medium: 'med', xhigh: 'xh', max: 'max' }), {
    off: 'none', minimal: 'm', low: 'l', medium: 'med', high: 'H', xhigh: 'xh', max: 'max',
  })
  console.log('ok 8 reasoning sanitizer enforces the llm-pi-ai contract')
}

// 9. Host Config validates provider reasoning, model reasoningEfforts and compat.
{
  const { Config } = await freshModules()
  const resolvedProviders = (config) => {
    const providers = config.providers
    return typeof providers?.get === 'function' ? providers.get() : providers
  }
  const omitted = resolvedProviders(Config({ providers: [{ id: 'acme', models: [{ id: 'm1' }] }] }))
  assert.equal(omitted[0].reasoning, undefined, 'omitted provider reasoning stays omitted')
  assert.equal(omitted[0].models[0].reasoningEfforts, undefined, 'omitted model reasoningEfforts stays omitted')
  assert.equal(omitted[0].models[0].compat, undefined, 'omitted model compat stays omitted')
  const valid = resolvedProviders(Config({
    providers: [{
      id: 'acme',
      reasoning: 'high',
      models: [
        { id: 'm1', name: 'Think', reasoningEfforts: { off: null, low: 'low', high: 'high' }, compat: { supportsReasoningEffort: true, supportsTemperature: false } },
        { id: 'm2', reasoningEfforts: false },
      ],
    }],
  }))
  assert.equal(valid[0].reasoning, 'high', 'provider reasoning survives Config validation')
  assert.deepEqual(valid[0].models[0].reasoningEfforts, { off: null, low: 'low', high: 'high' }, 'valid efforts map survives Config validation')
  assert.deepEqual(valid[0].models[0].compat, { supportsReasoningEffort: true, supportsTemperature: false }, 'model compat survives Config validation')
  assert.equal(valid[0].models[1].reasoningEfforts, false, 'explicit false survives Config validation')
  assert.throws(() => Config({ providers: [{ id: 'acme', reasoning: 'turbo' }] }), 'unknown provider reasoning is rejected by the schema')
  assert.throws(() => Config({ providers: [{ id: 'acme', models: [{ id: 'm1', reasoningEfforts: { bogus: 'x' } }] }] }), 'unknown effort keys are rejected by the schema')
  console.log('ok 9 Config schema validates reasoning, reasoningEfforts and compat')
}

// 10. routeProfileForProvider materializes reasoning and sanitized models for
//     custom and explicitly overridden catalog routes.
{
  const { routeProfileForProvider } = reasoning
  const custom = routeProfileForProvider({
    id: 'acme',
    name: 'Acme',
    catalog: false,
    api: 'openai-completions',
    baseURL: 'https://gateway.acme.example/v1',
    reasoning: 'high',
    models: [
      {
        id: 'think', name: 'Think', contextWindow: 200000, maxTokens: 16000, input: ['text'],
        reasoningEfforts: { high: 'HIGH', low: 'LOW', off: null }, compat: { supportsReasoningEffort: true, supportsTemperature: false },
      },
      { id: 'plain', name: 'Plain', input: ['text'], reasoningEfforts: false },
      { id: 'bad', reasoningEfforts: { low: null } },
    ],
  }, 'ACME_API_KEY')
  assert.equal(custom.apiKeyEnv, 'ACME_API_KEY')
  assert.equal(custom.reasoning, 'high', 'custom route carries provider reasoning')
  assert.deepEqual(custom.models[0], {
    id: 'think', name: 'Think', contextWindow: 200000, maxTokens: 16000, input: ['text'],
    reasoningEfforts: { off: null, low: 'LOW', high: 'HIGH' },
    compat: { supportsReasoningEffort: true, supportsTemperature: false },
  }, 'custom model keeps sanitized efforts and compat')
  assert.deepEqual(custom.models[1], { id: 'plain', name: 'Plain', input: ['text'], reasoningEfforts: false }, 'explicit false is preserved on a custom model')
  assert.equal(Object.hasOwn(custom.models[2], 'reasoningEfforts'), false, 'invalid model efforts are omitted instead of written')

  const catalog = routeProfileForProvider({
    id: 'opencode-go', name: 'OpenCode Go', catalog: true, reasoning: 'medium',
    models: [{ id: 'private-model', name: 'Private', input: ['text'], reasoningEfforts: { low: 'l', high: 'h' }, compat: { supportsStore: false } }],
  }, 'OPENCODE_API_KEY')
  assert.equal(catalog.reasoning, 'medium', 'catalog route carries provider reasoning')
  assert.deepEqual(catalog.models[0].reasoningEfforts, { low: 'l', high: 'h' }, 'catalog explicit model carries reasoningEfforts')
  assert.deepEqual(catalog.models[0].compat, { supportsStore: false }, 'catalog explicit model carries compat')
  assert.equal(Object.hasOwn(catalog, 'modelOverrides'), false, 'explicit catalog models replace the bundled name overrides')

  const invalid = routeProfileForProvider({ id: 'bad', catalog: false, reasoning: 'turbo', models: [{ id: 'm', reasoningEfforts: { off: null } }] }, 'BAD_API_KEY')
  assert.equal(Object.hasOwn(invalid, 'reasoning'), false, 'invalid provider reasoning is omitted')
  assert.equal(Object.hasOwn(invalid.models[0], 'reasoningEfforts'), false, 'off-only efforts are omitted instead of written')
  console.log('ok 10 routeProfileForProvider carries provider reasoning and model reasoningEfforts/compat')
}

// 11. ensureManagedRoutes creates a custom route with reasoning and model efforts.
{
  const home = `${ROOT}/tmp-reconcile-8`
  rmSync(home, { recursive: true, force: true })
  const acme = {
    id: 'acme-think', name: 'Acme Think', catalog: false,
    api: 'openai-completions', baseURL: 'https://think.acme.example/v1',
    reasoning: 'high',
    models: [
      { id: 'think-1', name: 'Think One', contextWindow: 200000, maxTokens: 32000, input: ['text'], reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high' }, compat: { supportsReasoningEffort: true } },
      { id: 'think-2', name: 'Think Two', contextWindow: 64000, maxTokens: 4096, input: ['text'], reasoningEfforts: false },
    ],
    balanceKind: 'none',
    accounts: [{ id: 'a1', label: 'Primary', ref: 'ACME_THINK_API_KEY' }],
  }
  const host = await activate({ home, route: undefined, credentials: {}, providers: [acme] })
  await settle()
  assert.equal(host.edits.length, 1, 'one create edit')
  const profile = host.edits[0].providers['acme-think']
  assert.equal(profile.apiKeyEnv, 'ACME_THINK_API_KEY')
  assert.equal(profile.reasoning, 'high', 'created route carries provider reasoning')
  assert.deepEqual(profile.models, [
    { id: 'think-1', name: 'Think One', contextWindow: 200000, maxTokens: 32000, input: ['text'], reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high' }, compat: { supportsReasoningEffort: true } },
    { id: 'think-2', name: 'Think Two', contextWindow: 64000, maxTokens: 4096, input: ['text'], reasoningEfforts: false },
  ], 'created route carries every model reasoningEfforts/compat')
  dispose(host)
  console.log('ok 11 created custom route carries reasoning and model reasoningEfforts')
}

// 12. ensureManagedRoutes heals a live route missing provider reasoning and
//     declared model reasoning fields, keeping its unrelated fields.
{
  const home = `${ROOT}/tmp-reconcile-9`
  rmSync(home, { recursive: true, force: true })
  const acme = {
    id: 'acme-think', name: 'Acme Think', catalog: false,
    api: 'openai-completions', baseURL: 'https://think.acme.example/v1',
    reasoning: 'high',
    models: [
      { id: 'think-1', name: 'Think One', contextWindow: 200000, maxTokens: 32000, input: ['text'], reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' }, compat: { supportsReasoningEffort: true } },
    ],
    balanceKind: 'none',
    accounts: [{ id: 'a1', label: 'Primary', ref: 'ACME_THINK_API_KEY' }],
  }
  const host = await activate({
    home,
    route: { 'acme-think': { apiKeyEnv: 'ACME_THINK_API_KEY', displayName: 'Acme Think', api: 'openai-completions', baseURL: 'https://think.acme.example/v1', headers: { 'x-keep': 'yes' }, models: [{ id: 'think-1', name: 'Think One', contextWindow: 200000, maxTokens: 32000, input: ['text'] }] } },
    credentials: {},
    providers: [acme],
  })
  await settle()
  assert.equal(host.edits.length, 1, 'one reasoning repair edit')
  const profile = host.edits[0].providers['acme-think']
  assert.equal(profile.reasoning, 'high', 'live route gains provider reasoning')
  assert.deepEqual(profile.headers, { 'x-keep': 'yes' }, 'unrelated route fields survive the repair')
  assert.deepEqual(profile.models[0].reasoningEfforts, { low: 'low', medium: 'medium', high: 'high' }, 'live model gains declared reasoningEfforts')
  assert.deepEqual(profile.models[0].compat, { supportsReasoningEffort: true }, 'live model gains declared compat')
  assert.equal(profile.models[0].name, 'Think One', 'existing model fields survive the repair')
  dispose(host)
  console.log('ok 12 live route repairs missing reasoning and model capabilities')
}

console.log('\nALL RECONCILE CHECKS PASSED')
