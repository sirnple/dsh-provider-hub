/**
 * Host entry for the optional `provider-agents` component.
 *
 * This is an Agent Provider, not a model provider: it registers the official
 * Grok Build CLI as an out-of-process DSH subagent backend. The companion
 * `tool-provider-agents-grok` row in cordis.patch.yml exposes the model-facing
 * `grok_subagent` tool. No model route, model OAuth bundle or model usage ledger
 * is created here.
 */
export { name, inject, Config, apply, resolveGrokCommand } from './grok-agent.js'
export { default } from './grok-agent.js'
