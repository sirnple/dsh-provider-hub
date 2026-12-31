/**
 * Host entry for the `provider-agents` component.
 *
 * This is an Agent Provider, not a model provider: it projects official and
 * custom ACP Agents into `dsh-acp-adapter` and provides the account and client
 * management plus connectivity-test routes behind the settings UI. No model
 * route, model OAuth bundle or model usage ledger is created here.
 */
export { name, inject, Config, apply, resolveGrokCommand } from './grok-agent.js'
export { default } from './grok-agent.js'
