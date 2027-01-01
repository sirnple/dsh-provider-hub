// Offline regression checks for r6.1 model-classification and AgentProvider wiring.
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { classifyHttpFailure, isAccountFailoverCode } from '../../dist/failure-classification.js'
import agentPlugin, { Config, apply, inject, name, resolveGrokCommand } from '../../dist/agent-entry.js'
import { RETIRED_MODEL_PROVIDERS, retireModelProviderEntries } from '../../dist/index.js'

let passed = 0
async function check(label, fn) {
  await fn()
  passed += 1
  console.log(`ok ${label}`)
}

const denied = '{"code":"permission-denied","error":"I\'m sorry, I can\'t help with that request."}'
await check('generic permission-denied 403 is refusal, not AUTH', () => {
  assert.equal(classifyHttpFailure(403, denied), 'UPSTREAM_REFUSAL')
  assert.equal(isAccountFailoverCode('UPSTREAM_REFUSAL'), false)
})
await check('empty or unexplained 403 stays authorization-unknown', () => {
  assert.equal(classifyHttpFailure(403, ''), 'UPSTREAM_AUTHZ_UNKNOWN')
  assert.equal(classifyHttpFailure(403, { error: 'forbidden' }), 'UPSTREAM_AUTHZ_UNKNOWN')
  assert.equal(classifyHttpFailure(403, '{"code":"permission-denied","error":"I am sorry"}'), 'UPSTREAM_REFUSAL')
})
await check('only explicit credential evidence makes a 403 AUTH', () => {
  for (const body of [
    { error: { code: 'invalid_token' } },
    { error: 'expired access token' },
    { error: { code: 'insufficient_scope' } },
    { error: 'Invalid API key' },
  ]) {
    assert.equal(classifyHttpFailure(403, body), 'AUTH')
    assert.equal(isAccountFailoverCode('AUTH'), true)
  }
})
await check('401 is AUTH and generic 429 remains RATE_LIMIT', () => {
  assert.equal(classifyHttpFailure(401, ''), 'AUTH')
  assert.equal(classifyHttpFailure(429, 'RESOURCE_EXHAUSTED: check quota'), 'RATE_LIMIT')
  assert.equal(isAccountFailoverCode('RATE_LIMIT'), false)
  assert.equal(classifyHttpFailure(418, ''), 'SERVER')
})
await check('QUOTA is failover-capable but is never synthesized from a status alone', () => {
  assert.equal(isAccountFailoverCode('QUOTA'), true)
  for (const status of [401, 403, 429]) assert.notEqual(classifyHttpFailure(status, 'quota exhausted'), 'QUOTA')
})

await check('AgentProvider exports a loader-compatible default plugin and only injects subagents', () => {
  assert.equal(name, 'providerAgentsGrok')
  assert.equal(agentPlugin.name, name)
  assert.deepEqual(inject, ['subagents'])
  assert.equal(agentPlugin.apply, apply)
  assert.equal(agentPlugin.Config, Config)
})
await check('AgentProvider config uses grok-build route and official CLI auto-discovery', () => {
  assert.equal(new Config({}).providerName, 'grok-build')
  assert.equal(new Config({}).permissionMode, 'acceptEdits')
  assert.equal(new Config({}).alwaysApprove, false)
  const found = resolveGrokCommand('')
  assert.ok(found.toLowerCase().endsWith('grok.exe') || found.toLowerCase().endsWith('grok'))
  assert.equal(resolveGrokCommand('explicit-grok', {}), 'explicit-grok')
  assert.equal(resolveGrokCommand('', { GROK_BUILD_AGENT_COMMAND: 'from-env' }), 'from-env')
})
await check('AgentProvider registers only the subagent backend, with out-of-process zero capabilities', () => {
  const providers = new Map()
  const logs = []
  const ctx = {
    subagents: { registerProvider(provider) { providers.set(provider.name, provider); return () => providers.delete(provider.name) } },
    logger: { info: (line) => logs.push(line) },
  }
  apply(ctx, { providerName: 'grok-build', command: process.execPath })
  assert.deepEqual([...providers.keys()], ['google-ai-plan', 'grok-build'])
  const provider = providers.get('grok-build')
  assert.equal(provider.inheritsParentContext, false)
  assert.deepEqual(provider.capabilities, { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false })
  assert.ok(!Object.hasOwn(ctx, 'llm'))
  assert.ok(logs.some((line) => line.includes('Agent Provider "grok-build" 已注册')))
})
await check('disabled AgentProvider registers no provider', () => {
  const providers = new Map()
  apply({ subagents: { registerProvider: (provider) => providers.set(provider.name, provider) } }, { enabled: false })
  assert.equal(providers.size, 0)
})
await check('model Host no longer imports/registers Grok or Antigravity adapters', () => {
  const host = readFileSync(new URL('../../dist/index.js', import.meta.url), 'utf8')
  for (const forbidden of ['./grok.js', './antigravity.js', 'createGrokAdapter', 'bindGrokAdapter', 'createAntigravityRuntime', 'provider-accounts-grok']) {
    assert.equal(host.includes(forbidden), false, `stale Host reference: ${forbidden}`)
  }
  // Check the real runtime export contract rather than source quote style:
  // the compiled module may normalize single quotes to double quotes.
  assert.equal(Object.isFrozen(RETIRED_MODEL_PROVIDERS), true)
  assert.deepEqual([...RETIRED_MODEL_PROVIDERS], ['grok-build', 'antigravity-acp', 'gemini-oauth'])
  assert.equal(host.includes("CHATGPT_PROVIDER], bindChatGptAdapter"), true)
  assert.equal(host.includes("GEMINI_PROVIDER], bindGeminiAdapter"), false)
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/, `package.json version is valid SemVer: ${pkg.version}`)
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), ['@sirnple/dsh-acp-adapter'], 'plugin runtime depends only on the ACP adapter')
  assert.ok(!pkg.files.includes('grok.js'))
  assert.ok(!pkg.files.includes('antigravity.js'))
  assert.ok(pkg.files.includes('dist/**'), 'package.json files whitelist ships the whole compiled dist/ tree')
  assert.ok(pkg.files.includes('PLUGIN_GUIDE.md'), 'package.json files whitelist ships PLUGIN_GUIDE.md')
  assert.equal(pkg.exports?.['.'], './dist/index.js', 'package.json main export points at dist/index.js')
  assert.equal(pkg.exports?.['./agent'], './dist/agent-entry.js', 'package.json agent export points at dist/agent-entry.js')
  assert.ok(statSync(new URL('../../dist/grok-agent.js', import.meta.url)).isFile())
  assert.ok(statSync(new URL('../../dist/google-agent.js', import.meta.url)).isFile())
})
await check('bundle ships three enabled components and no obsolete subagent tool rows', () => {
  const patch = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  assert.equal((patch.match(/^\s+- id: /gm) ?? []).length, 3)
  for (const id of ['dsh-acp-adapter', 'provider-accounts', 'provider-agents']) assert.ok(patch.includes(`id: ${id}`), `missing bundle component: ${id}`)
  assert.ok(patch.includes('name: "@sirnple/dsh-provider-hub/agent"'))
  assert.equal((patch.match(/providerName: grok-build/g) ?? []).length, 1)
  assert.equal((patch.match(/disabled: true/g) ?? []).length, 0)
  for (const forbidden of ['tool-provider-agents-grok', 'tool-provider-agents-google', 'grok_subagent', 'google_ai_plan_subagent', '@deepseek-ai/dsh-tool-subagent']) {
    assert.equal(patch.includes(forbidden), false, `obsolete bundle reference: ${forbidden}`)
  }
})
await check('settings page renders an Agent provider catalog and status card with live test control', () => {
  const client = readFileSync(new URL('../../dist/client.js', import.meta.url), 'utf8')
  for (const marker of [
    'ExternalAgentProvidersList',
    'ExternalAgentAccountsHost',
    'ExternalAgentAccountsDialog',
    'ExternalAgentAddBox',
    '/api/provider-external-agents',
    '/api/provider-agents-catalog',
    'data-external-agent-provider',
  ]) assert.equal(client.includes(marker), true, `missing UI marker: ${marker}`)
})
await check('AgentProvider status and live-test routes work with the official tool contract', async () => {
  const routes = new Map()
  const providers = new Map()
  const ctx = {
    subagents: { registerProvider(provider) { providers.set(provider.name, provider); return () => providers.delete(provider.name) } },
    logger: { info() {}, warn() {} },
    inject(deps, callback) {
      callback({
        connection: { fetch: { register(def) { routes.set(def.path, def); return () => routes.delete(def.path) } } },
        effect(fn) { return fn() },
      })
    },
  }
  apply(ctx, { command: process.execPath, commandArgs: [fileURLToPath(new URL('../helpers/fixtures/fake-grok.mjs', import.meta.url))], env: { FAKE_GROK_ECHO_PROMPT: '1' } })
  assert.deepEqual([...providers.keys()], ['google-ai-plan', 'grok-build'])
  const statusRoute = routes.get('/api/provider-agents-status')
  assert.ok(statusRoute)
  const status = await (await statusRoute.fetch()).json()
  assert.equal(status.ok, true)
  assert.equal(status.agents[0].id, 'grok-build')
  assert.equal(status.agents[0].kind, 'cli-agent')
  assert.equal(status.agents[0].registered, true)
  assert.equal(status.agents[0].added, true)
  assert.equal(status.agents[0].toolName, undefined)
  assert.equal(status.agents[0].permissionMode, 'acceptEdits')
  const testRoute = routes.get('/api/provider-agents-test')
  assert.ok(testRoute)
  const tested = await (await testRoute.fetch()).json()
  assert.equal(tested.ok, true, JSON.stringify(tested))
  assert.equal(tested.stopReason, 'completed')
  assert.ok(tested.output.includes('GROK_AGENT_READY'))
  assert.equal(typeof tested.elapsedMs, 'number')
})
await check('settings migration removes retired routes while keeping other providers and credentials', async () => {
  const state = new Map([
    ['provider-accounts', { providers: [{ id: 'opencode-go', accounts: [{ ref: 'KEEP_ME' }] }, { id: 'grok-build', accounts: [{ ref: 'GROK_BUILD_OAUTH' }] }, { id: 'chatgpt', accounts: [{ ref: 'CHATGPT_OAUTH' }] }], failover: { enabled: true } }],
    ['llm-pi-ai', { providers: { google: { apiKeyEnv: 'GOOGLE_API_KEY', displayName: 'Google' }, 'opencode-go': { displayName: 'OpenCode Go' } } }],
    ['subagent-model-selection-settings', { enabled: true, allowedModels: [{ provider: 'opencode-go', model: 'good' }, { provider: 'grok-build', model: 'dead' }], defaultModel: { provider: 'opencode-go', model: 'good' } }],
  ])
  const entries = [...state.entries()].map(([id, config]) => ({ options: { id, config } }))
  const editor = {
    entries: () => entries,
    edit: async (entry, change) => {
      const id = entry.options.id
      const current = state.get(id)
      const next = change(current, {})
      assert.notEqual(next, current, `migration should change ${id}`)
      state.set(id, next)
    },
  }
  const removed = await retireModelProviderEntries({ get: (name) => name === 'configEditor' ? editor : undefined })
  assert.equal(removed, 2)
  assert.deepEqual(state.get('provider-accounts').providers.map((p) => p.id), ['opencode-go', 'chatgpt'])
  assert.equal(state.get('provider-accounts').providers.find((p) => p.id === 'chatgpt').name, 'ChatGPT Subscription')
  assert.equal(state.get('llm-pi-ai').providers.google.displayName, 'Gemini API')
  assert.equal(state.get('llm-pi-ai').providers.google.apiKeyEnv, 'GOOGLE_API_KEY')
  assert.equal(state.get('provider-accounts').failover.enabled, true)
  assert.deepEqual(state.get('subagent-model-selection-settings').allowedModels.map((m) => m.provider), ['opencode-go'])
  assert.equal(state.get('subagent-model-selection-settings').defaultModel.model, 'good')
})
console.log(`${passed} passed, 0 failed`)
