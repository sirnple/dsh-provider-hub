import assert from 'node:assert/strict'
import {
  COMPACTION_DEFAULTS, EXTERNAL_AGENT_PROVIDER_IDS, MAX_PROVIDER_OVERRIDES, attachCompaction, controlledConfig, detachCompaction,
  externalAgentKeyForProvider, externalAgentOverrideEnabled, hasLegacyCompactionFields, normalizeCompaction,
  normalizeExternalAgentOverrideEnabled, normalizeProviderOverrides, validatePercent,
} from '../../plugin/compaction.js'

let checks = 0
const check = (condition, label) => { assert.ok(condition, label); checks += 1; console.log(`PASS  ${label}`) }

// Defaults and normalization contain percentages only.
assert.deepEqual(normalizeCompaction(undefined), COMPACTION_DEFAULTS)
check(JSON.stringify(COMPACTION_DEFAULTS) === JSON.stringify({ thresholdPercent: 80, providerOverrides: [] }), 'defaults expose only the global percentage and empty provider overrides')
assert.deepEqual(normalizeCompaction({ get: () => ({ thresholdPercent: 55 }) }), { thresholdPercent: 55, providerOverrides: [] })
check(validatePercent(1) === 1 && validatePercent(100) === 100, '1 and 100 are valid percentages')
assert.throws(() => validatePercent(0), RangeError)
assert.throws(() => validatePercent(101), RangeError)
assert.throws(() => validatePercent(40.5), RangeError)
check(true, 'zero, above 100, and fractional percentages are rejected')

const legacy = normalizeCompaction({
  configured: true,
  mode: 'tokens',
  thresholdPercent: 40,
  thresholdTokens: 390000,
  modelOverrides: [{ provider: 'chatgpt', model: 'gpt-6.3-astra', thresholdTokens: 272000 }],
  providerOverrides: [
    { provider: ' chatgpt ', thresholdPercent: 55 },
    { provider: 'chatgpt', thresholdPercent: 66 },
    { provider: 'openai', thresholdPercent: 60, thresholdTokens: 333000 },
    { provider: 'gemini', thresholdPercent: 101 },
    { provider: 'empty', thresholdPercent: 20.5 },
    { provider: '', thresholdPercent: 50 },
  ],
})
assert.deepEqual(legacy, { thresholdPercent: 40, providerOverrides: [{ provider: 'chatgpt', thresholdPercent: 55 }, { provider: 'openai', thresholdPercent: 60 }] })
check(!JSON.stringify(legacy).includes('thresholdTokens') && !('modelOverrides' in legacy), 'legacy fixed-token mode and per-model overrides are ignored without becoming percentages')
check(normalizeProviderOverrides(Array.from({ length: 80 }, (_, n) => ({ provider: `p${n}`, thresholdPercent: 40 }))).length === MAX_PROVIDER_OVERRIDES, 'provider overrides are capped at 64 entries')
check(normalizeProviderOverrides(undefined).length === 0 && normalizeProviderOverrides('bad').length === 0, 'absent or malformed provider overrides normalize to an empty list')
assert.deepEqual(EXTERNAL_AGENT_PROVIDER_IDS, ['google-ai-plan', 'grok-build'])
assert.deepEqual(normalizeExternalAgentOverrideEnabled(undefined), [])
assert.deepEqual(normalizeExternalAgentOverrideEnabled([' grok-build ', 'unknown', 'grok-build', 'google-ai-plan', 42]), ['grok-build', 'google-ai-plan'])
check(!externalAgentOverrideEnabled({ configured: true, thresholdPercent: 40 }, 'google-ai-plan') && !externalAgentOverrideEnabled({ configured: false, agentProviderOverrideEnabled: ['google-ai-plan'] }, 'google-ai-plan'), 'external override switches default off and require a saved policy')
check(externalAgentOverrideEnabled({ configured: true, agentProviderOverrideEnabled: ['google-ai-plan'] }, 'google-ai-plan') && !externalAgentOverrideEnabled({ configured: true, agentProviderOverrideEnabled: ['google-ai-plan'] }, 'grok-build'), 'each external Agent has an independent opt-in')
check(externalAgentKeyForProvider('acp-google-ai-plan') === 'google-ai-plan' && externalAgentKeyForProvider('acp-grok') === 'grok-build' && externalAgentKeyForProvider('acp-grok-work') === 'grok-build' && externalAgentKeyForProvider('acp-codex') === undefined, 'only the controlled Antigravity and Grok ACP routes are classified as external')
check(hasLegacyCompactionFields({ mode: 'percent', thresholdPercent: 40 }), 'retired mode field is detected for migration')
check(hasLegacyCompactionFields({ thresholdPercent: 40, thresholdTokens: 200000 }), 'retired numeric global field is detected for migration')
check(hasLegacyCompactionFields({ thresholdPercent: 40, modelOverrides: [] }), 'retired per-model array is detected even when empty')
check(hasLegacyCompactionFields({ thresholdPercent: 40, agentProviderOverrides: [{ provider: 'google-ai-plan', thresholdPercent: 70, thresholdTokens: 12 }] }), 'retired external numeric field is detected for migration')
check(!hasLegacyCompactionFields({ configured: true, thresholdPercent: 40, providerOverrides: [{ provider: 'chatgpt', thresholdPercent: 55 }], agentProviderOverrides: [{ provider: 'grok-build', thresholdPercent: 65 }] }), 'percentage-only persisted policy needs no migration')

// Native engine shape: global ratio and retention, then exact provider scope at pressure time.
const base = Object.freeze({
  thresholdRatio: 0.8,
  retainRatio: 0.16,
  headroomTokens: 65536,
  modelPolicies: Object.freeze([Object.freeze({ provider: 'chatgpt', thresholdRatio: 0.8, retainRatio: 0.16 })]),
})
const globalConfig = controlledConfig(base, 40)
check(globalConfig.thresholdRatio === 0.4 && globalConfig.retainRatio === 0.08 && globalConfig.modelPolicies[0].thresholdRatio === 0.4 && globalConfig.modelPolicies[0].retainRatio === 0.08, 'global percentage sets thresholdRatio and retention ratio on base and model policies')
const calls = []
const engine = {
  config: base,
  async compactPressure(_agent, header) {
    calls.push({ provider: header.config.provider, ratio: this.config.thresholdRatio, retain: this.config.retainRatio, scoped: this !== engine, original: this.config === base })
  },
}
let settings
const firstReader = () => settings
check(attachCompaction(engine, firstReader) === true, 'percentage policy attaches to a native-shaped engine')
await engine.compactPressure(null, { config: { provider: 'chatgpt' } })
assert.equal(calls.at(-1).ratio, 0.8)
check(calls.at(-1).scoped === false && calls.at(-1).original === true, 'unconfigured hub keeps the native engine config')
settings = { configured: true, thresholdPercent: 40, providerOverrides: [{ provider: 'chatgpt', thresholdPercent: 60 }] }
check(engine.config.thresholdRatio === 0.4 && engine.config.retainRatio === 0.08, 'configured global policy is read live through the native config getter')
await engine.compactPressure(null, { config: { provider: 'chatgpt' } })
assert.deepEqual({ ratio: calls.at(-1).ratio, retain: calls.at(-1).retain, scoped: calls.at(-1).scoped }, { ratio: 0.6, retain: 0.12, scoped: true })
check(true, 'ChatGPT pressure check receives its provider percentage and derived retention tail')
await engine.compactPressure(null, { config: { provider: 'opencode-go' } })
assert.deepEqual({ ratio: calls.at(-1).ratio, retain: calls.at(-1).retain, scoped: calls.at(-1).scoped }, { ratio: 0.4, retain: 0.08, scoped: false })
check(true, 'a model provider without an override uses the global percentage')
await engine.compactPressure(null, { config: { provider: 'chatgpt', model: 'gpt-6.2-astra' } })
assert.equal(calls.at(-1).ratio, 0.6)
check(true, 'switching ChatGPT models keeps the model-provider percentage')
settings = { configured: true, thresholdPercent: 40, providerOverrides: [] }
await engine.compactPressure(null, { config: { provider: 'chatgpt' } })
assert.equal(calls.at(-1).ratio, 0.4)
check(true, 'removing the provider override returns that route to the global percentage')

// External ACP routes stay on their vendor's compaction unless the per-Agent switch stores an opt-in.
settings = { configured: true, thresholdPercent: 40, providerOverrides: [], agentProviderOverrideEnabled: [], agentProviderOverrides: [{ provider: 'google-ai-plan', thresholdPercent: 55 }] }
let nativeCalls = calls.length
let pressureResult = await engine.compactPressure(null, { config: { provider: 'acp-google-ai-plan' } })
check(pressureResult === null && calls.length === nativeCalls, 'switch off bypasses DSH native compaction for Antigravity even when a custom percentage is saved')
pressureResult = await engine.compactPressure(null, { config: { provider: 'acp-grok-work' } })
check(pressureResult === null && calls.length === nativeCalls, 'switch off bypasses DSH native compaction for generated Grok account routes')
settings = { ...settings, agentProviderOverrideEnabled: ['google-ai-plan'] }
await engine.compactPressure(null, { config: { provider: 'acp-google-ai-plan' } })
assert.equal(calls.length, nativeCalls + 1)
assert.equal(calls.at(-1).ratio, 0.4)
check(calls.at(-1).provider === 'acp-google-ai-plan', 'enabled Antigravity route re-enters the existing native pressure wrapper')
settings = { ...settings, agentProviderOverrideEnabled: ['grok-build'] }
nativeCalls = calls.length
await engine.compactPressure(null, { config: { provider: 'acp-grok' } })
await engine.compactPressure(null, { config: { provider: 'acp-grok-account-2' } })
assert.equal(calls.length, nativeCalls + 2)
check(calls.slice(-2).every(call => call.ratio === 0.4), 'enabled Grok routes use the global percentage when no provider-specific native override exists')
nativeCalls = calls.length
await engine.compactPressure(null, { config: { provider: 'acp-codex' } })
assert.equal(calls.length, nativeCalls + 1)
check(calls.at(-1).ratio === 0.4, 'uncontrolled external routes keep the existing native wrapper behavior')

// A hot reload reuses the engine object; its replacement observer must take over from the disposed one.
let reloadedSettings = { configured: true, thresholdPercent: 55, providerOverrides: [{ provider: 'opencode-go', thresholdPercent: 30 }] }
const reloadedReader = () => reloadedSettings
check(attachCompaction(engine, reloadedReader) === true, 'a second attachment updates the existing engine after a hot reload')
check(engine.config.thresholdRatio === 0.55, 'the reattached engine reads the replacement plugin policy instead of the disposed observer')
await engine.compactPressure(null, { config: { provider: 'opencode-go' } })
assert.deepEqual({ ratio: calls.at(-1).ratio, retain: calls.at(-1).retain, scoped: calls.at(-1).scoped }, { ratio: 0.3, retain: 0.06, scoped: true })
check(true, 'the reattached engine applies provider overrides from the replacement policy')
detachCompaction(engine, firstReader)
check(engine.config.thresholdRatio === 0.55, 'disposing the old plugin instance does not clear the replacement observer')
detachCompaction(engine, reloadedReader)
check(engine.config.thresholdRatio === 0.8, 'disposing the active attachment falls back to the native engine config')

// Previously installed compact-control remains authoritative until this hub saves a policy.
const externalEngine = { config: base, ctx: { get: (name) => name === 'compactControl' ? { percent: () => 70 } : undefined }, async compactPressure() {} }
attachCompaction(externalEngine, () => ({ configured: false }))
check(externalEngine.config.thresholdRatio === 0.7, 'unconfigured hub preserves compact-control percentage fallback')
check(await externalEngine.compactPressure(null, { config: { provider: 'acp-google-ai-plan' } }) === null, 'unconfigured hub does not let compact-control force native pressure on an external default-off route')

console.log(`COMPACTION POLICY OK (${checks} checks)`)
