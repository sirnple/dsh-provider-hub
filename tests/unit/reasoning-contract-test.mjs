// Pure client-side checks for the DSH llm-pi-ai thinking-level contract:
// normalization, preset matching, route/model persistence and exact ops.
import assert from 'node:assert/strict'
import {
  REASONING_EFFORT_PRESETS,
  THINKING_LEVELS,
  THINKING_LEVEL_LABEL_KEYS,
} from '../../src/client/constants.ts'
import {
  discoveredModel,
  mergeModelItems,
  normalizeModel,
  normalizeReasoningEfforts,
  normalizeReasoningLevel,
  plainModel,
  presetModelValues,
  reasoningEffortsForPreset,
  reasoningPresetOf,
} from '../../src/client/lib/models.ts'
import { normalizeProvider, routeProfileFor } from '../../src/client/lib/schema.ts'
import { createOperations } from '../../src/client/operations/index.ts'

let passed = 0
async function check(label, fn) {
  await fn()
  passed += 1
  console.log(`PASS  ${label}`)
}
const NS = 'provider-accounts'
const PI = 'llm-pi-ai'

await check('constants expose the seven thinking levels and selectable presets', () => {
  assert.deepEqual([...THINKING_LEVELS], ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(REASONING_EFFORT_PRESETS.map((preset) => preset.value), ['', 'off', 'standard', 'toggle-standard', 'extended', 'full'])
  for (const level of THINKING_LEVELS) assert.equal(typeof THINKING_LEVEL_LABEL_KEYS[level], 'string')
})

await check('normalizeReasoningLevel accepts only valid levels', () => {
  for (const level of THINKING_LEVELS) assert.equal(normalizeReasoningLevel(level), level)
  for (const invalid of ['', 'turbo', 'HIGH', null, undefined, 1, {}, []]) assert.equal(normalizeReasoningLevel(invalid), undefined)
})

await check('normalizeReasoningEfforts rejects every invalid llm-pi-ai shape', () => {
  for (const invalid of [{}, { off: null }, { off: 'none' }, { low: null }, { low: '' }, { low: 'low', high: null }, { low: 'low', bogus: 'x' }, { bogus: 'x' }, [], 'high', 3, null, undefined]) {
    assert.equal(normalizeReasoningEfforts(invalid), undefined, `expected invalid: ${JSON.stringify(invalid)}`)
  }
})

await check('normalizeReasoningEfforts accepts false and valid maps in canonical order', () => {
  assert.equal(normalizeReasoningEfforts(false), false)
  assert.deepEqual(normalizeReasoningEfforts({ low: 'low', medium: 'medium', high: 'high' }), { low: 'low', medium: 'medium', high: 'high' })
  assert.deepEqual(normalizeReasoningEfforts({ off: null, low: 'low', high: 'high' }), { off: null, low: 'low', high: 'high' })
  assert.deepEqual(normalizeReasoningEfforts({ max: 'MAX', high: 'H', off: 'OFF', minimal: 'm', low: 'l', medium: 'med', xhigh: 'xh' }), {
    off: 'OFF', minimal: 'm', low: 'l', medium: 'med', high: 'H', xhigh: 'xh', max: 'MAX',
  })
})

await check('reasoningPresetOf maps stored values back to presets or custom', () => {
  assert.equal(reasoningPresetOf(undefined), '')
  assert.equal(reasoningPresetOf(false), 'off')
  assert.equal(reasoningPresetOf({ low: 'low', medium: 'medium', high: 'high' }), 'standard')
  assert.equal(reasoningPresetOf({ off: null, low: 'low', medium: 'medium', high: 'high' }), 'toggle-standard')
  assert.equal(reasoningPresetOf({ off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }), 'extended')
  assert.equal(reasoningPresetOf({ off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }), 'full')
  assert.equal(reasoningPresetOf({ low: 'LOW', high: 'H' }), 'custom')
  assert.equal(reasoningPresetOf({ off: 'none', low: 'l' }), 'custom')
})

await check('reasoningEffortsForPreset yields exact values and preserves a custom map untouched', () => {
  assert.equal(reasoningEffortsForPreset(''), undefined)
  assert.equal(reasoningEffortsForPreset('off'), false)
  assert.deepEqual(reasoningEffortsForPreset('standard'), { low: 'low', medium: 'medium', high: 'high' })
  assert.deepEqual(reasoningEffortsForPreset('toggle-standard'), { off: null, low: 'low', medium: 'medium', high: 'high' })
  assert.deepEqual(reasoningEffortsForPreset('extended'), { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' })
  assert.deepEqual(reasoningEffortsForPreset('full'), { off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' })
  const custom = { low: 'LOW', high: 'H' }
  const kept = reasoningEffortsForPreset('custom', custom)
  assert.deepEqual(kept, custom)
  assert.notEqual(kept, custom, 'custom map is returned as a fresh copy')
  assert.equal(reasoningEffortsForPreset('custom', {}), undefined)
  const preset = reasoningEffortsForPreset('standard')
  preset.low = 'mutated'
  assert.deepEqual(reasoningEffortsForPreset('standard'), { low: 'low', medium: 'medium', high: 'high' }, 'shared preset values are never mutated')
})

await check('plainModel and normalizeModel preserve validated reasoningEfforts and compat', () => {
  const raw = {
    id: 'think', name: 'Think', contextWindow: 200000, maxTokens: 16000, input: ['text', 'image'],
    reasoningEfforts: { low: 'LOW', high: 'H' }, compat: { supportsReasoningEffort: true, supportsTemperature: false },
  }
  assert.deepEqual(plainModel(raw), {
    id: 'think', name: 'Think', contextWindow: 200000, maxTokens: 16000, input: ['text', 'image'],
    reasoningEfforts: { low: 'LOW', high: 'H' }, compat: { supportsReasoningEffort: true, supportsTemperature: false },
  })
  assert.deepEqual(normalizeModel(raw), {
    id: 'think', name: 'Think', contextWindow: 200000, maxTokens: 16000, input: ['text', 'image'],
    reasoningEfforts: { low: 'LOW', high: 'H' }, compat: { supportsReasoningEffort: true, supportsTemperature: false },
  })
  assert.equal(plainModel({ id: 'm', name: 'M', reasoningEfforts: { low: null } }).reasoningEfforts, undefined)
  assert.equal(plainModel({ id: 'm', name: 'M', reasoningEfforts: {} }).reasoningEfforts, undefined)
  assert.equal(plainModel({ id: 'm', name: 'M', reasoningEfforts: { off: null } }).reasoningEfforts, undefined)
  assert.equal(plainModel({ id: 'm', name: 'M', reasoningEfforts: false }).reasoningEfforts, false)
})

await check('normalizeProvider and routeProfileFor preserve provider reasoning, model efforts and compat', () => {
  const provider = normalizeProvider({
    id: 'acme-think', name: 'Acme Think', catalog: false, api: 'openai-completions', baseURL: 'https://think.example/v1', reasoning: 'high',
    models: [{ id: 'think', name: 'Think', input: ['text'], reasoningEfforts: { low: 'LOW', high: 'H' }, compat: { supportsStore: false } }],
    accounts: [{ id: 'a1', label: 'Primary', ref: 'ACME_THINK_API_KEY' }],
  })
  assert.equal(provider.reasoning, 'high')
  assert.deepEqual(provider.models[0].reasoningEfforts, { low: 'LOW', high: 'H' })
  assert.deepEqual(provider.models[0].compat, { supportsStore: false })
  const invalidProvider = normalizeProvider({ id: 'x', name: 'X', catalog: false, reasoning: 'turbo', models: [{ id: 'm', reasoningEfforts: { low: null } }] })
  assert.equal(Object.hasOwn(invalidProvider, 'reasoning'), false)
  assert.equal(Object.hasOwn(invalidProvider.models[0], 'reasoningEfforts'), false)
  const profile = routeProfileFor(provider, 'ACME_THINK_API_KEY')
  assert.equal(profile.reasoning, 'high')
  assert.deepEqual(profile.models[0].reasoningEfforts, { low: 'LOW', high: 'H' })
  assert.deepEqual(profile.models[0].compat, { supportsStore: false })
})

await check('discovery and checklist merging preserve configured reasoningEfforts', () => {
  const discovered = discoveredModel({ id: 'm', name: 'M', reasoningEfforts: { low: 'LOW', high: 'H' }, compat: { supportsStore: false } })
  assert.deepEqual(discovered.reasoningEfforts, { low: 'LOW', high: 'H' })
  assert.deepEqual(discovered.compat, { supportsStore: false })
  const preset = presetModelValues([{ id: 'p', name: 'Preset', reasoningEfforts: { low: 'l' }, compat: { supportsStore: false } }])
  assert.deepEqual(preset[0].reasoningEfforts, { low: 'l' })
  assert.deepEqual(preset[0].compat, { supportsStore: false })
  const items = mergeModelItems([{ model: { id: 'm', name: 'Old', reasoningEfforts: { low: 'CUSTOM', high: 'H' }, compat: { supportsStore: false } }, selected: true }], [{ id: 'm', name: 'New', contextWindow: 1000, reasoningEfforts: { low: 'low' }, compat: { supportsStore: true } }], true)
  assert.equal(items[0].model.name, 'New')
  assert.equal(items[0].model.contextWindow, 1000)
  assert.deepEqual(items[0].model.reasoningEfforts, { low: 'CUSTOM', high: 'H' }, 'configured model reasoning wins over incoming metadata')
  assert.deepEqual(items[0].model.compat, { supportsStore: false }, 'configured model compat wins over incoming metadata')
  const fresh = mergeModelItems([], [{ id: 'new', name: 'New', reasoningEfforts: { low: 'l' }, compat: { supportsStore: false } }], true)
  assert.deepEqual(fresh[0].model.reasoningEfforts, { low: 'l' })
  assert.deepEqual(fresh[0].model.compat, { supportsStore: false })
})

/** Build createOperations over a fixed snapshot and record every namespace mutate. */
function makeOperations({ providers, routes = {}, models = [] }) {
  const calls = []
  const ctx = {
    remote: {
      settings: {
        mutate: async (ns, ops) => {
          calls.push({ ns, ops })
          return { ok: true, value: {} }
        },
      },
      credentials: {
        describe: async () => ({ ok: true, value: {} }),
        set: async () => ({ ok: true }),
        unset: async () => ({ ok: true }),
      },
      llm: { listConfigurableProviders: async () => ({ ok: true, value: [] }), discoverModels: async () => ({ ok: true, value: [] }) },
      models: { catalog: async () => ({ ok: true, value: { groups: [] } }) },
    },
  }
  const snapshot = () => ({ providers, routes, revisions: { [NS]: 1, [PI]: 1 } })
  return { operations: createOperations(ctx, snapshot), calls, snapshot }
}
const opsFor = (calls, ns) => calls.filter((call) => call.ns === ns).flatMap((call) => call.ops)

await check('updateProvider without reasoning keeps legacy ops unchanged', async () => {
  const { operations, calls } = makeOperations({
    providers: [{ id: 'openai', name: 'OpenAI API', catalog: true, accounts: [] }],
    routes: { openai: { apiKeyEnv: 'OPENAI_API_KEY', displayName: 'OpenAI API' } },
  })
  const result = await operations.updateProvider({ providerIndex: 0, provider: { id: 'openai' }, name: 'Renamed', baseURL: '', models: [], modelsOverridden: false })
  assert.equal(result.kind, 'ok')
  assert.deepEqual(opsFor(calls, PI), [{ op: 'set', path: ['providers', 'openai', 'displayName'], value: 'Renamed' }])
  assert.deepEqual(opsFor(calls, NS), [{ op: 'set', path: ['providers', '0', 'name'], value: 'Renamed' }])
})

await check('updateProvider writes and clears provider reasoning in both namespaces', async () => {
  const live = { id: 'openai', name: 'OpenAI API', catalog: true, reasoning: undefined, accounts: [] }
  const first = makeOperations({
    providers: [live],
    routes: {},
  })
  const setResult = await first.operations.updateProvider({ providerIndex: 0, provider: live, name: 'OpenAI API', baseURL: '', models: [], modelsOverridden: false, reasoning: 'high' })
  assert.equal(setResult.kind, 'ok')
  assert.deepEqual(opsFor(first.calls, PI), [
    { op: 'set', path: ['providers', 'openai', 'displayName'], value: 'OpenAI API' },
    { op: 'set', path: ['providers', 'openai', 'reasoning'], value: 'high' },
  ], 'catalog route is created with provider reasoning')
  assert.deepEqual(opsFor(first.calls, NS), [
    { op: 'set', path: ['providers', '0', 'name'], value: 'OpenAI API' },
    { op: 'set', path: ['providers', '0', 'reasoning'], value: 'high' },
  ])

  const second = makeOperations({
    providers: [{ ...live, reasoning: 'high' }],
    routes: { openai: { apiKeyEnv: 'OPENAI_API_KEY', displayName: 'OpenAI API', reasoning: 'high' } },
  })
  const clearResult = await second.operations.updateProvider({ providerIndex: 0, provider: live, name: 'OpenAI API', baseURL: '', models: [], modelsOverridden: false, reasoning: '' })
  assert.equal(clearResult.kind, 'ok')
  assert.deepEqual(opsFor(second.calls, PI), [
    { op: 'set', path: ['providers', 'openai', 'displayName'], value: 'OpenAI API' },
    { op: 'unset', path: ['providers', 'openai', 'reasoning'] },
  ], 'clearing provider reasoning unsets the route field')
  assert.deepEqual(opsFor(second.calls, NS), [
    { op: 'set', path: ['providers', '0', 'name'], value: 'OpenAI API' },
    { op: 'unset', path: ['providers', '0', 'reasoning'] },
  ], 'clearing provider reasoning unsets the page entry field')
})

await check('updateProvider custom route carries reasoning and model reasoningEfforts/compat', async () => {
  const live = {
    id: 'acme', name: 'Acme', catalog: false, api: 'openai-completions', baseURL: 'https://acme.example/v1',
    reasoning: 'medium',
    models: [{ id: 'think', name: 'Think', input: ['text'], reasoningEfforts: { low: 'LOW', high: 'H' }, compat: { supportsStore: false } }],
    accounts: [{ id: 'a1', label: 'Primary', ref: 'ACME_API_KEY' }],
  }
  const { operations, calls } = makeOperations({ providers: [live], routes: { acme: { apiKeyEnv: 'ACME_API_KEY', displayName: 'Acme', reasoning: 'medium', models: live.models, headers: { 'x-keep': 'yes' } } } })
  const result = await operations.updateProvider({ providerIndex: 0, provider: live, name: 'Acme', baseURL: live.baseURL, api: live.api, models: live.models, modelsOverridden: true, reasoning: 'medium' })
  assert.equal(result.kind, 'ok')
  const profile = opsFor(calls, PI)[0].value
  assert.equal(profile.reasoning, 'medium')
  assert.deepEqual(profile.headers, { 'x-keep': 'yes' }, 'unrelated route fields survive a full route write')
  assert.deepEqual(profile.models, [{ id: 'think', name: 'Think', input: ['text'], reasoningEfforts: { low: 'LOW', high: 'H' }, compat: { supportsStore: false } }])
  const storedModels = opsFor(calls, NS).find((op) => op.path.join('.') === 'providers.0.models').value
  assert.deepEqual(storedModels[0].reasoningEfforts, { low: 'LOW', high: 'H' })
  assert.deepEqual(storedModels[0].compat, { supportsStore: false })
  assert.equal(opsFor(calls, NS).some((op) => op.path.join('.') === 'providers.0.reasoning'), false, 'unchanged provider reasoning emits no extra op')
})

await check('addCatalogProvider writes reasoning only when selected', async () => {
  const plain = makeOperations({ providers: [], routes: {} })
  const plainResult = await plain.operations.addCatalogProvider({ preset: { id: 'openai', env: 'OPENAI_API_KEY' }, name: 'OpenAI API', label: 'Primary', key: 'sk-test-123', ref: 'OPENAI_API_KEY' })
  assert.equal(plainResult.kind, 'ok')
  assert.deepEqual(opsFor(plain.calls, PI), [
    { op: 'set', path: ['providers', 'openai', 'apiKeyEnv'], value: 'OPENAI_API_KEY' },
    { op: 'set', path: ['providers', 'openai', 'displayName'], value: 'OpenAI API' },
  ], 'legacy catalog add emits exactly apiKeyEnv and displayName')
  assert.equal(Object.hasOwn(opsFor(plain.calls, NS)[0].value, 'reasoning'), false)

  const withReasoning = makeOperations({ providers: [], routes: {} })
  const result = await withReasoning.operations.addCatalogProvider({ preset: { id: 'openai', env: 'OPENAI_API_KEY' }, name: 'OpenAI API', label: 'Primary', key: 'sk-test-123', ref: 'OPENAI_API_KEY', reasoning: 'high' })
  assert.equal(result.kind, 'ok')
  assert.deepEqual(opsFor(withReasoning.calls, PI), [
    { op: 'set', path: ['providers', 'openai', 'apiKeyEnv'], value: 'OPENAI_API_KEY' },
    { op: 'set', path: ['providers', 'openai', 'displayName'], value: 'OpenAI API' },
    { op: 'set', path: ['providers', 'openai', 'reasoning'], value: 'high' },
  ])
  assert.equal(opsFor(withReasoning.calls, NS)[0].value.reasoning, 'high')
})

await check('addCustomProvider carries provider reasoning and model reasoningEfforts/compat', async () => {
  const models = [
    { id: 'think-1', name: 'Think One', contextWindow: 200000, maxTokens: 16000, input: ['text'], reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' }, compat: { supportsReasoningEffort: true } },
    { id: 'think-2', name: 'Think Two', contextWindow: 64000, maxTokens: 4096, input: ['text'], reasoningEfforts: false },
  ]
  const { operations, calls } = makeOperations({ providers: [], routes: {} })
  const result = await operations.addCustomProvider({ id: 'acme-think', name: 'Acme Think', api: 'openai-completions', baseURL: 'https://think.example/v1', models, label: 'Primary', key: 'sk-test-123', ref: 'ACME_THINK_API_KEY', reasoning: 'medium' })
  assert.equal(result.kind, 'ok')
  const profile = opsFor(calls, PI)[0].value
  assert.equal(profile.reasoning, 'medium')
  assert.deepEqual(profile.models[0].reasoningEfforts, { low: 'low', medium: 'medium', high: 'high' })
  assert.deepEqual(profile.models[0].compat, { supportsReasoningEffort: true })
  assert.equal(profile.models[1].reasoningEfforts, false)
  const entry = opsFor(calls, NS)[0].value
  assert.equal(entry.reasoning, 'medium')
  assert.deepEqual(entry.models[0].reasoningEfforts, { low: 'low', medium: 'medium', high: 'high' })
  assert.equal(entry.models[1].reasoningEfforts, false)
})

await check('updateProviderModels preserves an existing provider reasoning level', async () => {
  const live = {
    id: 'acme', name: 'Acme', catalog: false, api: 'openai-completions', baseURL: 'https://acme.example/v1', reasoning: 'high',
    models: [{ id: 'm1', name: 'M1', input: ['text'], reasoningEfforts: { low: 'l' } }],
    accounts: [{ id: 'a1', label: 'Primary', ref: 'ACME_API_KEY' }],
  }
  const { operations, calls } = makeOperations({ providers: [live], routes: { acme: { apiKeyEnv: 'ACME_API_KEY', displayName: 'Acme', api: 'openai-completions', baseURL: live.baseURL, models: [{ id: 'm1', name: 'M1' }] } } })
  const result = await operations.updateProviderModels({ providerIndex: 0, provider: live, models: live.models })
  assert.equal(result.kind, 'ok')
  const profile = opsFor(calls, PI)[0].value
  assert.equal(profile.reasoning, 'high')
  assert.deepEqual(profile.models[0].reasoningEfforts, { low: 'l' })
})

console.log(`\nALL REASONING CONTRACT CHECKS PASSED (${passed})`)
