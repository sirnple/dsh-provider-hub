import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { buildUpstreamConfig } from '../../plugin/agent-accounts.js'
import {
  AGY_COMPACTION_ENV, GROK_COMPACTION_ENV, antigravityCompactionValue,
  bindExternalCompactionPolicy, childCompactionEnv, grokCompactionValue,
  normalizeAgentProviderOverrides, notifyExternalCompactionChanged,
  scheduleOutsideHotReload, subscribeExternalCompaction, withExternalCompaction,
} from '../../plugin/external-compaction.js'

let checks = 0
const check = (condition, label, detail) => { assert.ok(condition, detail === undefined ? label : `${label}: ${String(detail)}`); checks += 1; console.log(`PASS  ${label}`) }

assert.equal(AGY_COMPACTION_ENV, 'AGY_CLI_AUTO_COMPACT_OVERRIDE')
assert.equal(GROK_COMPACTION_ENV, 'GROK_AUTO_COMPACT_THRESHOLD_PERCENT')
check(antigravityCompactionValue({}) === '', 'unconfigured Antigravity uses its vendor default, not a legacy 100% override')
check(grokCompactionValue({}) === undefined && withExternalCompaction({ GROK_HOME: 'home' }).GROK_HOME === 'home', 'unconfigured Grok uses its vendor default and keeps account environment')
assert.equal(withExternalCompaction({ GROK_HOME: 'home' }, {}).GROK_AUTO_COMPACT_THRESHOLD_PERCENT, '')
check(true, 'off state writes an empty marker so the proxy can remove an inherited threshold')
check(antigravityCompactionValue({ configured: false, thresholdPercent: 40, agentProviderOverrideEnabled: ['google-ai-plan'] }) === '' && grokCompactionValue({ configured: false, thresholdPercent: 40, agentProviderOverrideEnabled: ['grok-build'] }) === undefined, 'unsaved policy never overrides an external CLI even if the switch is on')

const percent = { configured: true, thresholdPercent: 40, providerOverrides: [{ provider: 'chatgpt', thresholdPercent: 55 }] }
check(antigravityCompactionValue(percent) === '' && grokCompactionValue(percent) === undefined, 'configured global policy alone leaves both external defaults untouched')
assert.deepEqual(withExternalCompaction({ GROK_HOME: 'home', GROK_SUBAGENTS: '0' }, percent), { GROK_HOME: 'home', GROK_SUBAGENTS: '0', GROK_AUTO_COMPACT_THRESHOLD_PERCENT: '' })
check(true, 'Grok switch off carries an explicit empty marker without losing account environment')

const agyOnly = { ...percent, agentProviderOverrideEnabled: ['google-ai-plan'] }
check(antigravityCompactionValue(agyOnly) === '40%' && grokCompactionValue(agyOnly) === undefined, 'enabling only Antigravity projects global 40% there and leaves Grok on its default')
const grokOnly = { ...percent, agentProviderOverrideEnabled: ['grok-build'] }
check(antigravityCompactionValue(grokOnly) === '' && grokCompactionValue(grokOnly) === '40', 'enabling only Grok projects global 40 there and leaves Antigravity on its default')
assert.deepEqual(withExternalCompaction({ GROK_HOME: 'home' }, grokOnly), { GROK_HOME: 'home', GROK_AUTO_COMPACT_THRESHOLD_PERCENT: '40' })
check(true, 'enabled Grok receives the global percentage')

const split = {
  ...percent,
  agentProviderOverrideEnabled: ['google-ai-plan', 'grok-build'],
  agentProviderOverrides: [
    { provider: 'google-ai-plan', percentText: 'ignored', thresholdPercent: 55 },
    { provider: 'grok-build', thresholdPercent: 65 },
  ],
}
check(antigravityCompactionValue(split) === '55%' && grokCompactionValue(split) === '65', 'enabled external Agents use different independently configured provider percentages')
check(antigravityCompactionValue({ ...split, providerOverrides: [{ provider: 'google-ai-plan', thresholdPercent: 99 }] }) === '55%', 'a model-provider override cannot change the external Agent Provider threshold')
check(grokCompactionValue({ ...split, agentProviderOverrides: [split.agentProviderOverrides[0]] }) === '40', 'enabled Grok without its own entry falls back to the global percentage')
check(antigravityCompactionValue({ ...split, agentProviderOverrides: [split.agentProviderOverrides[1]] }) === '40%', 'enabled Antigravity without its own entry falls back to the global percentage')
check(antigravityCompactionValue({ ...split, agentProviderOverrideEnabled: ['grok-build'] }) === '' && grokCompactionValue({ ...split, agentProviderOverrideEnabled: ['google-ai-plan'] }) === undefined, 'switching one Agent off ignores its saved custom percentage while the other remains enabled')
check(antigravityCompactionValue({ configured: true, thresholdPercent: 40, agentProviderOverrideEnabled: ['unknown', 'grok-build', 'grok-build'] }) === '', 'unknown and duplicate switch entries cannot enable Antigravity')

const retired = {
  configured: true,
  mode: 'tokens',
  thresholdPercent: 45,
  thresholdTokens: 390000,
  modelOverrides: [{ provider: 'acp-grok', model: 'grok-4.7', thresholdTokens: 123000 }],
  agentProviderOverrideEnabled: ['google-ai-plan', 'grok-build'],
  agentProviderOverrides: [
    { provider: 'google-ai-plan', mode: 'tokens', thresholdPercent: 70, thresholdTokens: 333000 },
    { provider: 'grok-build', mode: 'tokens', thresholdPercent: 75, thresholdTokens: 211000 },
  ],
}
check(antigravityCompactionValue(retired) === '45%' && grokCompactionValue(retired) === '45', 'retired fixed-token rows are ignored when enabled; both CLIs receive the global percentage')
check(normalizeAgentProviderOverrides(retired.agentProviderOverrides).length === 0, 'retired token-mode Agent Provider entries are discarded, never converted or used as numbers')
check(normalizeAgentProviderOverrides([{ provider: 'unknown', thresholdPercent: 50 }, { provider: 'grok-build', thresholdPercent: 0 }, { provider: 'google-ai-plan', thresholdPercent: 101 }, { provider: 'grok-build', thresholdPercent: 20.5 }]).length === 0, 'unknown and invalid percentages are ignored')
assert.deepEqual(normalizeAgentProviderOverrides([{ provider: ' grok-build ', thresholdPercent: 66 }, { provider: 'grok-build', thresholdPercent: 70 }, { provider: 'google-ai-plan', thresholdPercent: 55 }]), [{ provider: 'grok-build', thresholdPercent: 66 }, { provider: 'google-ai-plan', thresholdPercent: 55 }])
check(true, 'provider IDs are trimmed and duplicates keep the first percentage')

const inherited = { GROK_HOME: 'home', [GROK_COMPACTION_ENV]: '97', [AGY_COMPACTION_ENV]: '96' }
const markedOff = childCompactionEnv({ ...inherited, [GROK_COMPACTION_ENV]: '', [AGY_COMPACTION_ENV]: '' }, GROK_COMPACTION_ENV)
check(!(GROK_COMPACTION_ENV in markedOff) && AGY_COMPACTION_ENV in markedOff && markedOff.GROK_HOME === 'home', 'proxy removes only the switched-off external threshold and preserves unrelated environment')
const markedOn = childCompactionEnv({ ...inherited, [GROK_COMPACTION_ENV]: '40' }, GROK_COMPACTION_ENV)
check(markedOn[GROK_COMPACTION_ENV] === '40', 'proxy passes the enabled override percentage to the official CLI')
const unmarked = childCompactionEnv(inherited, GROK_COMPACTION_ENV)
check(unmarked[GROK_COMPACTION_ENV] === '97', 'an operator-supplied non-empty variable is left intact when the hub did not mark the key off')

// Provider Hub exposes a live volatile ref shared with the separate Grok entry.
let current = { configured: true, thresholdPercent: 40, agentProviderOverrideEnabled: ['google-ai-plan', 'grok-build'], agentProviderOverrides: [] }
bindExternalCompactionPolicy({ get: () => current })
let notifications = 0
const unsubscribe = subscribeExternalCompaction(() => { notifications += 1 })
current = { configured: true, thresholdPercent: 40, agentProviderOverrideEnabled: ['google-ai-plan', 'grok-build'], agentProviderOverrides: [{ provider: 'google-ai-plan', thresholdPercent: 55 }, { provider: 'grok-build', thresholdPercent: 65 }] }
notifyExternalCompactionChanged()
assert.equal(notifications, 1)
check(antigravityCompactionValue() === '55%' && grokCompactionValue() === '65', 'volatile updates become visible without re-importing the module')
current = { configured: true, thresholdPercent: 50, agentProviderOverrideEnabled: ['google-ai-plan', 'grok-build'], agentProviderOverrides: [] }
check(antigravityCompactionValue() === '50%' && grokCompactionValue() === '50', 'clearing independent entries returns both enabled Agents to the updated global percentage')
current = { ...current, agentProviderOverrideEnabled: [] }
check(antigravityCompactionValue() === '' && grokCompactionValue() === undefined, 'volatile switch-off removes both overrides without re-importing the module')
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
bindExternalCompactionPolicy({ configured: true, thresholdPercent: 40, agentProviderOverrideEnabled: ['grok-build'], agentProviderOverrides: [{ provider: 'grok-build', thresholdPercent: 65 }] })
const upstream = buildUpstreamConfig({ agents: { google: { runtime: 'antigravity' } } }, settings, store)
assert.equal(upstream.agents.grok.env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT, '65')
assert.equal('grok-work' in upstream.agents, false)
check(true, 'active Grok account profile receives the Agent Provider percentage while Grok is enabled')
bindExternalCompactionPolicy({ configured: true, thresholdPercent: 40, agentProviderOverrideEnabled: ['grok-build'], agentProviderOverrides: [] })
check(buildUpstreamConfig({}, settings, store).agents.grok.env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT === '40', 'enabled Grok profiles inherit the global percentage when their entry is absent')
bindExternalCompactionPolicy({ configured: true, thresholdPercent: 40, agentProviderOverrideEnabled: [], agentProviderOverrides: [{ provider: 'grok-build', thresholdPercent: 65 }] })
check(buildUpstreamConfig({}, settings, store).agents.grok.env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT === '', 'switch off ignores a saved Grok custom percentage and overrides any inherited Host value')
bindExternalCompactionPolicy(undefined)
check(buildUpstreamConfig({}, settings, store).agents.grok.env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT === '', 'an unbound unconfigured profile carries the off marker instead of a threshold')

console.log(`EXTERNAL COMPACTION OK (${checks} checks)`)
