// Pure policy tests for provider-hub's native compaction threshold adapter.
import assert from 'node:assert/strict'
import {
  COMPACTION_DEFAULTS, absoluteConfig, attachCompaction, controlledConfig,
  normalizeCompaction, normalizeOverrides, validateMode, validatePercent, validateThresholdTokens,
} from '../plugin/compaction.js'

let passed = 0
const test = (name, fn) => { fn(); passed += 1; console.log(`PASS  ${name}`) }

const base = Object.freeze({
  thresholdRatio: 0.8,
  headroomTokens: 65536,
  maxTokens: 128000,
  retainRatio: 0.16,
  modelPolicies: Object.freeze([
    Object.freeze({ provider: 'chatgpt', model: 'gpt-6.3-astra', maxTokens: 128000, headroomTokens: 2048, retainRatio: 0.16 }),
  ]),
})

test('defaults preserve percent mode and validated plain/volatile inputs', () => {
  assert.deepEqual(normalizeCompaction(undefined), COMPACTION_DEFAULTS)
  assert.deepEqual(normalizeCompaction({ get: () => ({ mode: 'tokens', thresholdPercentage: 1, thresholdTokens: 123456, modelOverrides: [{ provider: ' a ', model: ' b ', thresholdTokens: 5000 }] }) }), {
    mode: 'tokens', thresholdPercent: 80, thresholdTokens: 123456,
    modelOverrides: [{ provider: 'a', model: 'b', thresholdTokens: 5000 }],
  })
})

test('invalid modes, percents, token budgets and overrides are rejected', () => {
  for (const value of ['', 'fixed', null, 80]) assert.throws(() => validateMode(value), RangeError)
  for (const value of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => validatePercent(value), RangeError)
  for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '200']) assert.throws(() => validateThresholdTokens(value), RangeError)
  assert.throws(() => normalizeOverrides({}), TypeError)
  assert.throws(() => normalizeOverrides([{ provider: 'a', model: '', thresholdTokens: 1 }]), RangeError)
  assert.throws(() => normalizeOverrides([{ provider: 'a', model: 'b', thresholdTokens: 0 }]), RangeError)
  assert.throws(() => normalizeOverrides([{ provider: 'a', model: 'b', thresholdTokens: 1 }, { provider: ' a ', model: 'b', thresholdTokens: 2 }]), /repeat/)
  assert.throws(() => normalizeOverrides(Array.from({ length: 65 }, (_, i) => ({ provider: 'a', model: `m${i}`, thresholdTokens: 1 }))), /at most 64/)
})

test('overrides are normalized, frozen, and exact on trimmed provider plus model', () => {
  const rows = normalizeOverrides([{ provider: ' chatgpt ', model: ' gpt-6.3-astra ', thresholdTokens: 190000 }])
  assert.equal(Object.isFrozen(rows), true)
  assert.equal(Object.isFrozen(rows[0]), true)
  assert.deepEqual(rows[0], { provider: 'chatgpt', model: 'gpt-6.3-astra', thresholdTokens: 190000 })
})

test('percent mode keeps the upstream ratio and conservative retained tail', () => {
  const c = controlledConfig(base, 40)
  assert.equal(c.thresholdRatio, 0.4)
  assert.equal(c.retainRatio, 0.08)
  assert.equal(c.modelPolicies[0].thresholdRatio, 0.4)
  assert.equal(base.thresholdRatio, 0.8)
  assert.equal(Object.isFrozen(c.modelPolicies[0]), true)
})

test('absolute budget converts to ratio/headroom and leaves nonmatching models in percent mode', () => {
  const settings = normalizeCompaction({ mode: 'percent', modelOverrides: [{ provider: 'chatgpt', model: 'gpt-6.3-astra', thresholdTokens: 150000 }] })
  const header = { config: { provider: 'chatgpt', model: 'gpt-6.3-astra', maxTokens: 128000 } }
  const info = { context: { contextWindow: 400000 }, defaultMaxTokens: 128000 }
  const c = absoluteConfig(base, settings, header.config, header, info)
  assert.equal(c.thresholdRatio, 1)
  assert.equal(c.headroomTokens, 122000)
  assert.equal(c.retainRatio, 0.16)
  assert.equal(c.modelPolicies[0].thresholdRatio, 1)
  assert.equal(c.modelPolicies[0].headroomTokens, 122000)
  assert.equal(c.modelPolicies[0].maxTokens, 128000)
  assert.equal(absoluteConfig(base, settings, { provider: 'chatgpt', model: 'other' }, header, info), undefined)
})

test('global token mode applies globally and clamps above model input capacity', () => {
  const settings = normalizeCompaction({ mode: 'tokens', thresholdTokens: 999999 })
  const header = { config: { provider: 'other', model: 'm', maxTokens: 128000 } }
  const info = { context: { contextWindow: 400000 }, defaultMaxTokens: 128000 }
  const c = absoluteConfig(base, settings, header.config, header, info)
  assert.equal(c.thresholdRatio, 1)
  assert.equal(c.headroomTokens, 0)
  const ordinary = absoluteConfig(base, normalizeCompaction({ mode: 'tokens', thresholdTokens: 200000 }), header.config, header, info)
  assert.equal(ordinary.headroomTokens, 72000)
})

test('low fixed budgets shrink an otherwise invalid retained tail', () => {
  const settings = normalizeCompaction({ mode: 'tokens', thresholdTokens: 10000 })
  const header = { config: { provider: 'chatgpt', model: 'gpt-6.3-astra', maxTokens: 128000 } }
  const info = { context: { contextWindow: 400000 }, defaultMaxTokens: 128000 }
  const c = absoluteConfig(base, settings, header.config, header, info)
  assert.equal(c.retainRatio, undefined)
  assert.equal(c.retainTokens, 2000)
  assert.ok(c.retainTokens < 10000)
})

test('missing or unusable capacity defers to the native path', () => {
  const settings = normalizeCompaction({ mode: 'tokens', thresholdTokens: 100000 })
  const header = { config: { provider: 'x', model: 'y', maxTokens: 128000 } }
  assert.equal(absoluteConfig(base, settings, header.config, header, {}), undefined)
  const oversized = { config: { ...header.config, maxTokens: 400000 } }
  assert.equal(absoluteConfig(base, settings, oversized.config, oversized, { context: { contextWindow: 400000 }, defaultMaxTokens: 128000 }), undefined)
})

test('live attached engine reads edits without replacing native pressure behavior when disabled', async () => {
  let active = true
  let policy = normalizeCompaction({ mode: 'percent', thresholdPercent: 40 })
  let calls = 0
  class Engine {
    constructor() {
      this.config = base
      this.ctx = { llm: { resolveModelInfo: async () => ({ context: { contextWindow: 400000 }, defaultMaxTokens: 128000 }) } }
    }
    async compactPressure(agent, header) {
      calls += 1
      return { ratio: this.config.thresholdRatio, headroom: this.config.headroomTokens, agent, header }
    }
  }
  const engine = new Engine()
  assert.equal(attachCompaction(engine, () => active ? { ...policy, configured: true } : undefined), true)
  assert.equal(engine.config.thresholdRatio, 0.4)
  policy = normalizeCompaction({ mode: 'tokens', thresholdTokens: 200000 })
  assert.equal(engine.config.thresholdRatio, 0.8, 'token mode keeps the native base config')
  const header = { config: { provider: 'chatgpt', model: 'gpt-6.3-astra', maxTokens: 128000 } }
  const result = await engine.compactPressure({ id: 'agent' }, header)
  assert.deepEqual({ ratio: result.ratio, headroom: result.headroom }, { ratio: 1, headroom: 72000 })
  assert.equal(result.agent.id, 'agent')
  assert.equal(engine.config.thresholdRatio, 0.8, 'one special check never mutates the shared engine config')
  active = false
  const native = await engine.compactPressure({ id: 'agent' }, header)
  assert.deepEqual({ ratio: native.ratio, headroom: native.headroom }, { ratio: 0.8, headroom: 65536 })
  assert.equal(calls, 2, 'only actual pressure calls reach the native method')
})

test('attach takes over an engine wrapped by compact-control without losing native base', async () => {
  const earlier = controlledConfig(base, 40)
  class Engine {
    constructor() {
      this.config = earlier
      this.ctx = { llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1000000 }, defaultMaxTokens: 32000 }) } }
    }
    async compactPressure() { return this.config.thresholdRatio }
  }
  const engine = new Engine()
  let settings = normalizeCompaction({ mode: 'percent', thresholdPercent: 80 })
  assert.equal(attachCompaction(engine, () => ({ ...settings, configured: true })), true)
  assert.equal(engine.config.thresholdRatio, 0.8)
  settings = normalizeCompaction({ mode: 'tokens', thresholdTokens: 200000 })
  assert.equal(await engine.compactPressure({ id: 'agent' }, { config: { provider: 'x', model: 'y', maxTokens: 32000 } }), 1)
  assert.equal(earlier.thresholdRatio, 0.4)
})

test('unconfigured hub policy preserves an installed compact-control percentage until the hub is saved', async () => {
  let externalPercent = 40
  class Engine {
    constructor() {
      this.config = base
      this.ctx = {
        get: (name) => name === 'compactControl' ? { percent: () => externalPercent } : undefined,
        llm: { resolveModelInfo: async () => ({ context: { contextWindow: 1000000 }, defaultMaxTokens: 32000 }) },
      }
    }
    async compactPressure() { return this.config.thresholdRatio }
  }
  const engine = new Engine()
  let own
  assert.equal(attachCompaction(engine, () => own), true)
  assert.equal(engine.config.thresholdRatio, 0.4, 'legacy compact-control percentage remains effective')
  assert.equal(await engine.compactPressure({ id: 'agent' }, { config: { provider: 'x', model: 'y', maxTokens: 32000 } }), 0.4)
  externalPercent = 50
  assert.equal(engine.config.thresholdRatio, 0.5, 'external setting is read live')
  own = { ...normalizeCompaction({ mode: 'tokens', thresholdTokens: 200000 }), configured: true }
  assert.equal(await engine.compactPressure({ id: 'agent' }, { config: { provider: 'x', model: 'y', maxTokens: 32000 } }), 1, 'saving the hub policy takes over')
  own = { ...own, configured: false }
  assert.equal(engine.config.thresholdRatio, 0.5, 'defaults alone do not take over')
})

console.log(`COMPACTION POLICY OK (${passed} groups)`)
