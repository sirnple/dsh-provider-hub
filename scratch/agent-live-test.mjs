// Real Grok Build AgentProvider check. It invokes our owned Host module with a
// tiny ctx that captures the registered out-of-process provider, then runs the
// official CLI once. This does not print or inspect credentials.
import { apply } from '../plugin/agent-entry.js'

const registered = new Map()
const logs = []
const ctx = {
  subagents: {
    registerProvider(provider) {
      registered.set(provider.name, provider)
      return () => registered.delete(provider.name)
    },
  },
  logger: { info: (line) => logs.push(String(line)), warn: (line) => logs.push(String(line)) },
}
apply(ctx, {
  enabled: true,
  providerName: 'grok-build',
  command: '',
  permissionMode: 'plan',
  alwaysApprove: false,
  noSubagents: true,
  timeoutMs: 240000,
  teardownMs: 5000,
})
const provider = registered.get('grok-build')
if (!provider) throw new Error('owned AgentProvider did not register')
const controller = new AbortController()
const started = Date.now()
const run = await provider.start({
  label: 'owned agent provider live check',
  prompt: [{ type: 'text', text: 'This is a connectivity check. Do not use tools. Reply with exactly: AGENT_PROVIDER_OK' }],
  parent: { session: { header: { cwd: 'C:/Users/Administrator/repos/dsh-provider-hub' } } },
  signal: controller.signal,
})
const result = await run.result
const elapsedMs = Date.now() - started
await run.dispose()
const summary = {
  registeredProviders: [...registered.keys()],
  injected: ['subagents'],
  log: logs,
  elapsedMs,
  stopReason: result.stopReason,
  diagnostic: result.diagnostic ?? null,
  outputTypes: (result.output ?? []).map((block) => block.type),
  text: (result.output ?? []).filter((block) => block.type === 'text').map((block) => block.text).join(''),
  outputBytes: Buffer.byteLength((result.output ?? []).filter((block) => block.type === 'text').map((block) => block.text).join(''), 'utf8'),
  runIdKind: typeof run.id === 'string' && run.id.startsWith('grok-') ? 'grok-uuid' : typeof run.id,
  inheritedParentContext: provider.inheritsParentContext,
}
console.log(JSON.stringify(summary, null, 2))
if (result.stopReason !== 'completed' || !summary.text.includes('AGENT_PROVIDER_OK')) process.exitCode = 1
