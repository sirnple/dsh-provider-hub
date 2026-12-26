import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { buildUpstreamConfig } from '../plugin/agent-accounts.js'
import {
  AGY_COMPACTION_ENV,
  GROK_COMPACTION_ENV,
  antigravityCompactionValue,
  bindExternalCompactionPolicy,
  grokCompactionValue,
  notifyExternalCompactionChanged,
  normalizeAgentProviderOverrides,
  scheduleOutsideHotReload,
  subscribeExternalCompaction,
  withExternalCompaction,
} from '../plugin/external-compaction.js'

assert.equal(AGY_COMPACTION_ENV, 'AGY_CLI_AUTO_COMPACT_OVERRIDE')
assert.equal(GROK_COMPACTION_ENV, 'GROK_AUTO_COMPACT_THRESHOLD_PERCENT')
assert.equal(antigravityCompactionValue({}), '100%')
assert.equal(grokCompactionValue({}), undefined)
assert.deepEqual(withExternalCompaction({ GROK_HOME: 'home' }), { GROK_HOME: 'home' })
assert.equal(
  antigravityCompactionValue({ configured: false, mode: 'percent', thresholdPercent: 40 }),
  '100%',
)
assert.equal(grokCompactionValue({ configured: false, mode: 'percent', thresholdPercent: 40 }), undefined)

const percent = { configured: true, mode: 'percent', thresholdPercent: 40, thresholdTokens: 200000, modelOverrides: [] }
assert.equal(antigravityCompactionValue(percent), '40%')
assert.equal(grokCompactionValue(percent), '40')
assert.deepEqual(
  withExternalCompaction({ GROK_HOME: 'home', GROK_SUBAGENTS: '0' }, percent),
  { GROK_HOME: 'home', GROK_SUBAGENTS: '0', GROK_AUTO_COMPACT_THRESHOLD_PERCENT: '40' },
)

const tokens = { configured: true, mode: 'tokens', thresholdPercent: 40, thresholdTokens: 200000, modelOverrides: [] }
assert.equal(antigravityCompactionValue(tokens), '200000')
assert.equal(grokCompactionValue(tokens), undefined)
assert.equal('GROK_AUTO_COMPACT_THRESHOLD_PERCENT' in withExternalCompaction({ GROK_HOME: 'home' }, tokens), false)

const overrides = {
  configured: true,
  mode: 'percent',
  thresholdPercent: 55,
  thresholdTokens: 200000,
  modelOverrides: [{ provider: 'chatgpt', model: 'gpt-test', thresholdTokens: 272000 }],
}
assert.equal(antigravityCompactionValue(overrides), '55%')
assert.equal(grokCompactionValue(overrides), '55')
assert.equal(antigravityCompactionValue({ ...percent, thresholdPercent: 0 }), '100%')
assert.equal(grokCompactionValue({ ...percent, thresholdPercent: 101 }), undefined)

const split = {
  ...percent,
  thresholdPercent: 40,
  agentProviderOverrides: [
    { provider: 'google-ai-plan', mode: 'percent', thresholdPercent: 55, thresholdTokens: 200000 },
    { provider: 'grok-build', mode: 'percent', thresholdPercent: 65, thresholdTokens: 200000 },
  ],
}
assert.equal(antigravityCompactionValue(split), '55%', 'Antigravity uses its own Agent Provider percentage')
assert.equal(grokCompactionValue(split), '65', 'Grok uses its own Agent Provider percentage')
assert.equal(
  antigravityCompactionValue({ ...split, agentProviderOverrides: [split.agentProviderOverrides[0]] }),
  '55%',
)
assert.equal(
  grokCompactionValue({ ...split, agentProviderOverrides: [split.agentProviderOverrides[0]] }),
  '40',
  'Grok without its own entry inherits the global percentage',
)
assert.equal(
  antigravityCompactionValue({ ...split, agentProviderOverrides: [split.agentProviderOverrides[1]] }),
  '40%',
  'Antigravity without its own entry inherits the global percentage',
)
const antigravityTokens = {
  ...split,
  agentProviderOverrides: [
    { provider: 'google-ai-plan', mode: 'tokens', thresholdPercent: 55, thresholdTokens: 333000 },
  ],
}
assert.equal(antigravityCompactionValue(antigravityTokens), '333000', 'Antigravity supports a fixed Agent Provider budget')
assert.equal(grokCompactionValue(antigravityTokens), '40', 'Grok falls back to the global percentage when its separate entry is absent')
assert.equal(normalizeAgentProviderOverrides([{ provider: 'grok-build', mode: 'tokens', thresholdPercent: 65, thresholdTokens: 211000 }]).length, 0, 'Grok rejects an unsupported token override instead of converting it to a percentage')
assert.equal(grokCompactionValue({ ...tokens, agentProviderOverrides: [{ provider: 'grok-build', mode: 'tokens', thresholdPercent: 65, thresholdTokens: 211000 }] }), undefined, 'an unsupported Grok token entry cannot override a global token rule')
assert.equal(normalizeAgentProviderOverrides([{ provider: 'unknown', mode: 'percent', thresholdPercent: 50, thresholdTokens: 1 }]).length, 0)
assert.equal(normalizeAgentProviderOverrides([{ provider: 'grok-build', mode: 'percent', thresholdPercent: 0, thresholdTokens: 1 }]).length, 0)
assert.equal(normalizeAgentProviderOverrides(split.agentProviderOverrides).length, 2)

// The provider-accounts entry exposes a live volatile ref; updates are visible without re-import.
let current = { configured: true, mode: 'percent', thresholdPercent: 40 }
const ref = { get: () => current }
bindExternalCompactionPolicy(ref)
assert.equal(antigravityCompactionValue(), '40%')
assert.equal(grokCompactionValue(), '40')
let notifications = 0
const unsubscribe = subscribeExternalCompaction(() => { notifications += 1 })
current = { configured: true, mode: 'tokens', thresholdTokens: 180000 }
notifyExternalCompactionChanged()
assert.equal(notifications, 1)
assert.equal(antigravityCompactionValue(), '180000')
assert.equal(grokCompactionValue(), undefined)
unsubscribe()
notifyExternalCompactionChanged()
assert.equal(notifications, 1)
bindExternalCompactionPolicy(split)
assert.equal(antigravityCompactionValue(), '55%')
assert.equal(grokCompactionValue(), '65')
assert.equal(withExternalCompaction({ GROK_HOME: 'home' }).GROK_AUTO_COMPACT_THRESHOLD_PERCENT, '65')

const execution = new AsyncLocalStorage()
let observedOutsideReload
const fakeContext = { get: (name) => name === 'hmr' ? { executing: execution } : undefined }
await execution.run(true, async () => {
  await new Promise((resolve) => {
    scheduleOutsideHotReload(fakeContext, () => { observedOutsideReload = execution.getStore(); resolve() }, 0)
  })
  assert.equal(execution.getStore(), true, 'scheduling restores the caller reload context')
})
assert.equal(observedOutsideReload, undefined, 'projection timer runs outside the reload context')

const settings = { command: 'grok.exe' }
const store = {
  version: 1,
  accounts: [
    { id: 'grok', label: '主账号', home: 'C:\\grok-main', active: true },
    { id: 'grok-work', label: '工作号', home: 'C:\\grok-work', active: false },
  ],
}
bindExternalCompactionPolicy(percent)
const upstream = buildUpstreamConfig({ agents: { google: { runtime: 'antigravity' } } }, settings, store)
for (const id of ['grok', 'grok-work']) {
  assert.equal(upstream.agents[id].env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT, '40')
  assert.equal(upstream.agents[id].env.GROK_SUBAGENTS, '0')
}
bindExternalCompactionPolicy(tokens)
const tokenUpstream = buildUpstreamConfig({}, settings, store)
assert.equal('GROK_AUTO_COMPACT_THRESHOLD_PERCENT' in tokenUpstream.agents.grok.env, false)
assert.equal('GROK_AUTO_COMPACT_THRESHOLD_PERCENT' in tokenUpstream.agents['grok-work'].env, false)
bindExternalCompactionPolicy(undefined)
assert.equal('GROK_AUTO_COMPACT_THRESHOLD_PERCENT' in buildUpstreamConfig({}, settings, store).agents.grok.env, false)

console.log('external-compaction: Antigravity percent/token values, Grok percent and legacy fallback passed')
