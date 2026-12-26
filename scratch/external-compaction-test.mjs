import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { buildUpstreamConfig } from '../plugin/agent-accounts.js'
import {
  AGY_COMPACTION_ENV, GROK_COMPACTION_ENV, antigravityCompactionValue,
  bindExternalCompactionPolicy, grokCompactionValue, normalizeAgentProviderOverrides,
  notifyExternalCompactionChanged, scheduleOutsideHotReload, subscribeExternalCompaction,
  withExternalCompaction,
} from '../plugin/external-compaction.js'

let checks = 0
const check = (condition, label, detail) => { assert.ok(condition, detail === undefined ? label : `${label}: ${String(detail)}`); checks += 1; console.log(`PASS  ${label}`) }

assert.equal(AGY_COMPACTION_ENV, 'AGY_CLI_AUTO_COMPACT_OVERRIDE')
assert.equal(GROK_COMPACTION_ENV, 'GROK_AUTO_COMPACT_THRESHOLD_PERCENT')
check(antigravityCompactionValue({}) === '100%', 'unconfigured Antigravity keeps its legacy 100% launch override')
check(grokCompactionValue({}) === undefined && withExternalCompaction({ GROK_HOME: 'home' }).GROK_HOME === 'home', 'unconfigured Grok adds no threshold environment')
check(antigravityCompactionValue({ configured: false, thresholdPercent: 40 }) === '100%' && grokCompactionValue({ configured: false, thresholdPercent: 40 }) === undefined, 'unsaved hub policy does not override either external CLI')

const percent = { configured: true, thresholdPercent: 40, providerOverrides: [{ provider: 'chatgpt', thresholdPercent: 55 }] }
check(antigravityCompactionValue(percent) === '40%', 'Antigravity uses the global percentage when it has no independent entry')
check(grokCompactionValue(percent) === '40', 'Grok uses the global percentage when it has no independent entry')
assert.deepEqual(withExternalCompaction({ GROK_HOME: 'home', GROK_SUBAGENTS: '0' }, percent), { GROK_HOME: 'home', GROK_SUBAGENTS: '0', GROK_AUTO_COMPACT_THRESHOLD_PERCENT: '40' })
check(true, 'Grok profile receives the percentage while preserving account environment')

const split = {
  ...percent,
  agentProviderOverrides: [
    { provider: 'google-ai-plan', percentText: 'ignored', thresholdPercent: 55 },
    { provider: 'grok-build', thresholdPercent: 65 },
  ],
}
check(antigravityCompactionValue(split) === '55%' && grokCompactionValue(split) === '65', 'Antigravity and Grok use different independently configured percentages')
check(antigravityCompactionValue({ ...split, providerOverrides: [{ provider: 'google-ai-plan', thresholdPercent: 99 }] }) === '55%', 'a model-provider override cannot change the external Agent Provider threshold')
check(grokCompactionValue({ ...split, agentProviderOverrides: [split.agentProviderOverrides[0]] }) === '40', 'Grok without its own entry falls back to the global percentage')
check(antigravityCompactionValue({ ...split, agentProviderOverrides: [split.agentProviderOverrides[1]] }) === '40%', 'Antigravity without its own entry falls back to the global percentage')

const retired = {
  configured: true,
  mode: 'tokens',
  thresholdPercent: 45,
  thresholdTokens: 390000,
  modelOverrides: [{ provider: 'acp-grok', model: 'grok-4.7', thresholdTokens: 123000 }],
  agentProviderOverrides: [
    { provider: 'google-ai-plan', mode: 'tokens', thresholdPercent: 70, thresholdTokens: 333000 },
    { provider: 'grok-build', mode: 'tokens', thresholdPercent: 75, thresholdTokens: 211000 },
  ],
}
check(antigravityCompactionValue(retired) === '45%' && grokCompactionValue(retired) === '45', 'retired fixed-token settings are ignored; both CLIs receive the global percentage')
check(normalizeAgentProviderOverrides(retired.agentProviderOverrides).length === 0, 'retired token-mode Agent Provider entries are discarded, never converted or used as numbers')
check(normalizeAgentProviderOverrides([{ provider: 'unknown', thresholdPercent: 50 }, { provider: 'grok-build', thresholdPercent: 0 }, { provider: 'google-ai-plan', thresholdPercent: 101 }, { provider: 'grok-build', thresholdPercent: 20.5 }]).length === 0, 'unknown and invalid percentages are ignored')
assert.deepEqual(normalizeAgentProviderOverrides([{ provider: ' grok-build ', thresholdPercent: 66 }, { provider: 'grok-build', thresholdPercent: 70 }, { provider: 'google-ai-plan', thresholdPercent: 55 }]), [{ provider: 'grok-build', thresholdPercent: 66 }, { provider: 'google-ai-plan', thresholdPercent: 55 }])
check(true, 'provider IDs are trimmed and duplicates keep the first percentage')

// Provider Hub exposes a live volatile ref shared with the separate Grok entry.
let current = { configured: true, thresholdPercent: 40, agentProviderOverrides: [] }
bindExternalCompactionPolicy({ get: () => current })
let notifications = 0
const unsubscribe = subscribeExternalCompaction(() => { notifications += 1 })
current = { configured: true, thresholdPercent: 40, agentProviderOverrides: [{ provider: 'google-ai-plan', thresholdPercent: 55 }, { provider: 'grok-build', thresholdPercent: 65 }] }
notifyExternalCompactionChanged()
assert.equal(notifications, 1)
check(antigravityCompactionValue() === '55%' && grokCompactionValue() === '65', 'volatile updates become visible without re-importing the module')
current = { configured: true, thresholdPercent: 50, agentProviderOverrides: [] }
check(antigravityCompactionValue() === '50%' && grokCompactionValue() === '50', 'clearing independent entries returns both to the updated global percentage')
unsubscribe()
notifyExternalCompactionChanged()
assert.equal(notifications, 1)

const execution = new AsyncLocalStorage()
let observedOutsideReload
const fakeContext = { get: (name) => name === 'hmr' ? { executing: execution } : undefined }
await execution.run(true, async () => {
  await new Promise((resolve) => {
    scheduleOutsideHotReload(fakeContext, () => { observedOutsideReload = execution.getStore(); resolve() }, 0)
  })
  assert.equal(execution.getStore(), true)
})
check(observedOutsideReload === undefined, 'projection timer runs outside inherited HMR transaction context')

const settings = { command: 'grok.exe' }
const store = {
  version: 1,
  accounts: [
    { id: 'grok', label: '主账号', home: 'C:\\grok-main', active: true },
    { id: 'grok-work', label: '工作号', home: 'C:\\grok-work', active: false },
  ],
}
bindExternalCompactionPolicy({ configured: true, thresholdPercent: 40, agentProviderOverrides: [{ provider: 'grok-build', thresholdPercent: 65 }] })
const upstream = buildUpstreamConfig({ agents: { google: { runtime: 'antigravity' } } }, settings, store)
for (const id of ['grok', 'grok-work']) assert.equal(upstream.agents[id].env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT, '65')
check(true, 'every Grok account profile receives the Agent Provider percentage')
bindExternalCompactionPolicy({ configured: true, thresholdPercent: 40, agentProviderOverrides: [] })
check(buildUpstreamConfig({}, settings, store).agents.grok.env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT === '40', 'Grok profiles inherit the global percentage when their entry is absent')
bindExternalCompactionPolicy(undefined)
check('GROK_AUTO_COMPACT_THRESHOLD_PERCENT' in buildUpstreamConfig({}, settings, store).agents.grok.env === false, 'an unbound unconfigured profile adds no Grok threshold environment')

console.log(`EXTERNAL COMPACTION OK (${checks} checks)`)
