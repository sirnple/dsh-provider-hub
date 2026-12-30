// Provider display names and native OAuth provider rules. Pure module (Node-safe).
import { CHATGPT_PROVIDER, GROK_PROVIDER } from '../constants.ts'
import { asString } from './format.ts'
import type { ProviderNameLike } from './pinyin.ts'

export const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
	openai: 'OpenAI API', anthropic: 'Claude Platform', deepseek: 'DeepSeek API',
	openrouter: 'OpenRouter API', google: 'Gemini API', groq: 'Groq API',
	mistral: 'Mistral AI Studio', xai: 'xAI API', chatgpt: 'ChatGPT Subscription',
	'google-ai-plan': 'Antigravity', zai: 'Z.AI API', moonshotai: 'Moonshot AI API',
	minimax: 'MiniMax API', cerebras: 'Cerebras Inference', together: 'Together AI',
	fireworks: 'Fireworks AI', nvidia: 'NVIDIA API Catalog', huggingface: 'Hugging Face Inference Providers',
}

export function displayProviderName(provider: ProviderNameLike | null | undefined): string {
	const id = asString(provider?.id)
	const name = asString(provider?.name)?.trim()
	const mapped = id === undefined ? undefined : PROVIDER_DISPLAY_NAMES[id]
	if (name !== undefined && name.length > 0 && name !== id) return name
	return mapped ?? (name !== undefined && name.length > 0 ? name : id ?? '')
}

/** Whether the plugin's own adapter serves this provider id. */
export function isNativeProvider(id: unknown): boolean {
	return id === GROK_PROVIDER || id === CHATGPT_PROVIDER
}

/** Credential reference rules for the plugin's native OAuth adapters. */
export function nativeOAuthSpec(id: unknown): { pattern: RegExp; name: string } | undefined {
	if (id === GROK_PROVIDER) return { pattern: /^GROK_BUILD_OAUTH(?:_\d+)?$/, name: 'Grok Build' }
	if (id === CHATGPT_PROVIDER) return { pattern: /^CHATGPT_OAUTH(?:_\d+)?$/, name: 'ChatGPT Subscription' }
	return undefined
}

/** Email when known, otherwise a short stable OAuth subject for display. */
export function grokIdentityLabel(email: unknown, userId: unknown): string | undefined {
	if (typeof email === 'string' && email.trim().length > 0) return email.trim()
	const compact = typeof userId === 'string' ? userId.replace(/[^0-9a-z]/gi, '') : ''
	return compact.length >= 8 ? `Grok Build · ${compact.slice(0, 8)}` : undefined
}

/** ChatGPT subscription display name, with a short stable OAuth subject fallback. */
export function chatgptIdentityLabel(email: unknown, userId: unknown): string | undefined {
	if (typeof email === 'string' && email.trim().length > 0) return email.trim()
	const compact = typeof userId === 'string' ? userId.replace(/[^0-9a-z]/gi, '') : ''
	return compact.length >= 8 ? `ChatGPT · ${compact.slice(0, 8)}` : undefined
}
