/**
 * Browser half of the "Providers" settings page.
 *
 * The first page is a `settings.section` list entry: it reads the profile
 * settings namespaces `provider-accounts` (this bundle's own Host Config) and
 * `llm-pi-ai` (the live pi-ai route table), plus write-only credentials, and
 * writes both namespaces through `ctx.remote.settings.mutate`.
 *
 * The second page, "用量与余额 / Usage & balance", is the read-only sibling: it
 * fetches the Host's usage ledger and provider balances over two same-origin
 * HTTP routes on the `/api` bridge, polls while mounted, and holds no Remote
 * namespace at all.
 *
 * Nothing here imports a bundler artifact: React comes from the page's static
 * module registry, and the stylesheet is injected as one tagged <style> tag
 * with every class prefixed `pa-` (the providers page) or `pu-` (usage).
 */
window.__ModuleLoader__.load({
	id: '@sirnple/dsh-provider-hub',
	factory(require) {
		const React = require('react')
		const h = React.createElement
		// Shared DSH controls: these bring the host's own geometry, focus, hover
		// and theme behavior instead of a plugin-local approximation.
		const {
			Button: DshButton, Input: DshInput, Menu: DshMenu, SegmentedControl: DshSegmentedControl,
			HoverCard: DshHoverCard, HoverCardGroup: DshHoverCardGroup, Tooltip: DshTooltip,
			IconChevronDownOutlineRegular: DshChevronDown,
		} = require('@deepseek-ai/dsh-client-ui-primitives')

		/**
		 * react-dom is offered by the page's static module registry so a dialog
		 * can escape the settings panel's stacking and overflow context. It is
		 * optional: without it the overlay still renders in place.
		 */
		const reactDom = (() => {
			try {
				const module = require('react-dom')
				if (module !== null && typeof module === 'object' && typeof module.createPortal === 'function') return module
				const fallback = module?.default
				return fallback !== null && typeof fallback === 'object' && typeof fallback.createPortal === 'function' ? fallback : undefined
			} catch {
				return undefined
			}
		})()

		/** Settings namespace owned by this bundle's Host half (the profile entry id). */
		const NS = 'provider-accounts'
		const COMPACTION_DEFAULTS = Object.freeze({
			thresholdPercent: 80, providerOverrides: Object.freeze([]), agentProviderOverrideEnabled: Object.freeze([]), agentProviderOverrides: Object.freeze([]),
		})
		const MAX_PROVIDER_OVERRIDES = 64
		const EXTERNAL_AGENT_COMPACTION = Object.freeze([
			{ id: 'google-ai-plan', labelKey: 'compactionAgentGoogle' },
			{ id: 'grok-build', labelKey: 'compactionAgentGrok' },
		])
		/** Locale dictionary namespace owned by this plugin. */
		const LOCALE_NS = 'provider-accounts'
		/** Settings namespace holding the pi-ai route table. */
		const LLM_NS = 'llm-pi-ai'
		/** Credential references are POSIX shell identifiers, as the Host resolver requires. */
		const ACCOUNT_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
		/** Lowercase slug for a hand-declared route id. */
		const CUSTOM_ID_PATTERN = /^[a-z][a-z0-9-]*$/
		/** Printable ASCII, space excluded (twin of the Models page rule). */
		const LEGAL_API_KEY = /^[\x21-\x7E]+$/
		/**
		 * A pasted `NAME=value` environment line. Two narrowings keep real keys
		 * clear of it: the name must be upper-case, so `sk-` forms break at the
		 * hyphen, and the `=` must be followed by something other than another
		 * `=`, so base64 padding is not mistaken for an assignment.
		 */
		const ENV_LINE = /^[A-Z][A-Z0-9_]*=[^=]/
		/** pi-ai route ids offered by the add-provider catalog. Verified against pi-ai's provider modules. */
		const PRESETS = [
			{ id: 'opencode-go', name: 'OpenCode Go', env: 'OPENCODE_API_KEY', balanceKind: 'opencode-zen' },
			{ id: 'openai', name: 'OpenAI API', env: 'OPENAI_API_KEY' },
			{ id: 'anthropic', name: 'Claude Platform', env: 'ANTHROPIC_API_KEY' },
			{ id: 'deepseek', name: 'DeepSeek API', env: 'DEEPSEEK_API_KEY', balanceKind: 'deepseek' },
			{ id: 'openrouter', name: 'OpenRouter API', env: 'OPENROUTER_API_KEY', balanceKind: 'openrouter' },
			{ id: 'google', name: 'Gemini API', env: 'GEMINI_API_KEY' },
			{ id: 'groq', name: 'Groq API', env: 'GROQ_API_KEY' },
			{ id: 'mistral', name: 'Mistral AI Studio', env: 'MISTRAL_API_KEY' },
			{ id: 'xai', name: 'xAI API', env: 'XAI_API_KEY' },
			{ id: 'chatgpt', name: 'ChatGPT Subscription', env: 'CHATGPT_OAUTH', oauth: true },
			{ id: 'huawei-maas', name: '华为云 MaaS', env: 'HUAWEI_MAAS_API_KEY', baseURL: 'https://api.modelarts-maas.com/openai/v1', api: 'openai-completions', hintKey: 'presetHuaweiMaasHint' },
			{ id: 'workbuddy', name: 'WorkBuddy（网关）', env: 'WORKBUDDY_API_KEY', baseURL: 'http://127.0.0.1:8000/v1', api: 'openai-completions', hintKey: 'presetWorkbuddyHint' },
			{ id: 'zai', name: 'Z.AI API', env: 'ZAI_API_KEY' },
			{ id: 'zai-coding-cn', name: 'Z.AI Coding CN', env: 'ZAI_CODING_CN_API_KEY' },
			{ id: 'moonshotai', name: 'Moonshot AI API', env: 'MOONSHOT_API_KEY' },
			{ id: 'kimi-coding', name: 'Kimi For Coding', env: 'KIMI_API_KEY' },
			{ id: 'qwen-token-plan', name: 'Qwen Token Plan', env: 'QWEN_TOKEN_PLAN_API_KEY' },
			{ id: 'minimax', name: 'MiniMax API', env: 'MINIMAX_API_KEY' },
			{ id: 'cerebras', name: 'Cerebras Inference', env: 'CEREBRAS_API_KEY' },
			{ id: 'together', name: 'Together AI', env: 'TOGETHER_API_KEY' },
			{ id: 'fireworks', name: 'Fireworks AI', env: 'FIREWORKS_API_KEY' },
			{ id: 'nvidia', name: 'NVIDIA API Catalog', env: 'NVIDIA_API_KEY' },
			{ id: 'huggingface', name: 'Hugging Face Inference Providers', env: 'HF_TOKEN' },
		]

		/** Case-insensitive display-name order shared by every provider list. */
		const PROVIDER_NAME_COLLATOR = new Intl.Collator('zh-CN', { sensitivity: 'base', numeric: true })
		const PROVIDER_DISPLAY_NAMES = {
			openai: 'OpenAI API', anthropic: 'Claude Platform', deepseek: 'DeepSeek API',
			openrouter: 'OpenRouter API', google: 'Gemini API', groq: 'Groq API',
			mistral: 'Mistral AI Studio', xai: 'xAI API', chatgpt: 'ChatGPT Subscription',
			'google-ai-plan': 'Antigravity', zai: 'Z.AI API', moonshotai: 'Moonshot AI API',
			minimax: 'MiniMax API', cerebras: 'Cerebras Inference', together: 'Together AI',
			fireworks: 'Fireworks AI', nvidia: 'NVIDIA API Catalog', huggingface: 'Hugging Face Inference Providers',
		}
		function displayProviderName(provider) {
			const id = asString(provider?.id)
			const name = asString(provider?.name)?.trim()
			const mapped = id === undefined ? undefined : PROVIDER_DISPLAY_NAMES[id]
			if (name !== undefined && name.length > 0 && name !== id) return name
			return mapped ?? (name !== undefined && name.length > 0 ? name : id ?? '')
		}
		const LATIN_NAME_COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: true })
		/** Pinyin initial anchors let Chinese names join the same A–Z groups as Latin names. */
		const PINYIN_INITIAL_ANCHORS = [
			['a', '阿'], ['b', '八'], ['c', '擦'], ['d', '搭'], ['e', '蛾'], ['f', '发'],
			['g', '噶'], ['h', '哈'], ['j', '击'], ['k', '喀'], ['l', '垃'], ['m', '妈'],
			['n', '拿'], ['o', '哦'], ['p', '趴'], ['q', '七'], ['r', '然'], ['s', '撒'],
			['t', '他'], ['w', '挖'], ['x', '夕'], ['y', '压'], ['z', '匝'],
		]
		const PINYIN_INITIAL_CACHE_MAX = 512
		const PINYIN_INITIAL_CACHE = new Map()
		function providerSortName(provider) {
			const name = typeof provider?.name === 'string' ? provider.name.trim() : ''
			const id = typeof provider?.id === 'string' ? provider.id : ''
			return name.length > 0 ? name : id
		}
		function pinyinInitial(character) {
			if (PINYIN_INITIAL_CACHE.has(character)) return PINYIN_INITIAL_CACHE.get(character)
			let initial = '{'
			for (const [letter, anchor] of PINYIN_INITIAL_ANCHORS) {
				if (PROVIDER_NAME_COLLATOR.compare(anchor, character) > 0) break
				initial = letter
			}
			if (PINYIN_INITIAL_CACHE.size >= PINYIN_INITIAL_CACHE_MAX) {
				PINYIN_INITIAL_CACHE.delete(PINYIN_INITIAL_CACHE.keys().next().value)
			}
			PINYIN_INITIAL_CACHE.set(character, initial)
			return initial
		}
		function providerSortKey(provider) {
			const text = providerSortName(provider)
			for (const character of text) {
				if (/[A-Za-z]/.test(character)) return { initial: character.toLowerCase(), chinese: false, text }
				if (/[0-9]/.test(character)) return { initial: '0', chinese: false, text }
				if (/\p{Script=Han}/u.test(character)) return { initial: pinyinInitial(character), chinese: true, text }
			}
			return { initial: '{', chinese: false, text }
		}
		function compareProviderNames(a, b) {
			const left = providerSortKey(a)
			const right = providerSortKey(b)
			if (left.initial !== right.initial) return left.initial < right.initial ? -1 : 1
			if (left.chinese !== right.chinese) return left.chinese ? 1 : -1
			const collator = left.chinese ? PROVIDER_NAME_COLLATOR : LATIN_NAME_COLLATOR
			return collator.compare(left.text, right.text)
				|| LATIN_NAME_COLLATOR.compare(String(a?.id ?? ''), String(b?.id ?? ''))
		}

		/** The three API protocols pi-ai accepts for a hand-declared route. */
		const PROTOCOLS = [
			{ value: 'openai-completions', key: 'protocolOpenAiCompletions' },
			{ value: 'openai-responses', key: 'protocolOpenAiResponses' },
			{ value: 'anthropic-messages', key: 'protocolAnthropicMessages' },
		]
		/** Capacity defaults pi-ai applies to a hand-declared model with no numbers of its own. */
		const DEFAULT_CONTEXT_WINDOW = 262144
		const DEFAULT_MAX_TOKENS = 32768
		/** Credentials describe accepts at most this many references per call. */
		const CREDENTIALS_CHUNK = 64
		/** Exact Fetch route serving the usage ledger snapshot; authenticated and same-origin. */
		const USAGE_URL = '/api/provider-accounts-usage'
		/** Exact Fetch route that re-probes provider balances and answers with a fresh snapshot. */
		const BALANCE_URL = '/api/provider-accounts-balance'
		const TEST_URL = '/api/provider-accounts-test'
		const GROK_URL = '/api/provider-accounts-grok'
		const CHATGPT_URL = '/api/provider-accounts-chatgpt'
		const GEMINI_URL = '/api/provider-accounts-gemini'
		const MODEL_LIMITS_URL = '/api/provider-accounts-model-limits'
		/** Provider id the plugin's own adapter serves. */
		const GROK_PROVIDER = 'grok-build'
		/** Credential reference holding the OAuth bundle. */
		const GROK_REF = 'GROK_BUILD_OAUTH'
		/** Provider id and credential reference for the ChatGPT subscription adapter. */
		const CHATGPT_PROVIDER = 'chatgpt'
		const CHATGPT_REF = 'CHATGPT_OAUTH'
		/** Provider id and credential reference for the native Google Gemini adapter. */
		const GEMINI_PROVIDER = 'gemini-oauth'
		const GEMINI_REF = 'GEMINI_OAUTH'
		function geminiIdentityLabel(email, userId) {
			if (typeof email === 'string' && email.trim().length > 0) return email.trim()
			const compact = typeof userId === 'string' ? userId.replace(/[^0-9a-z]/gi, '') : ''
			return compact.length >= 8 ? `Gemini · ${compact.slice(0, 8)}` : undefined
		}
		function isNativeProvider(id) {
			return id === GROK_PROVIDER || id === CHATGPT_PROVIDER || id === GEMINI_PROVIDER
		}
		function nativeOAuthSpec(id) {
			if (id === GROK_PROVIDER) return { pattern: /^GROK_BUILD_OAUTH(?:_\d+)?$/, name: 'Grok Build' }
			if (id === CHATGPT_PROVIDER) return { pattern: /^CHATGPT_OAUTH(?:_\d+)?$/, name: 'ChatGPT Subscription' }
			if (id === GEMINI_PROVIDER) return { pattern: /^GEMINI_OAUTH(?:_\d+)?$/, name: 'Gemini' }
			return undefined
		}
		/** Email when known, otherwise a short stable OAuth subject for display. */
		function grokIdentityLabel(email, userId) {
			if (typeof email === 'string' && email.trim().length > 0) return email.trim()
			const compact = typeof userId === 'string' ? userId.replace(/[^0-9a-z]/gi, '') : ''
			return compact.length >= 8 ? `Grok Build · ${compact.slice(0, 8)}` : undefined
		}
		/** ChatGPT subscription display name, with a short stable OAuth subject fallback. */
		function chatgptIdentityLabel(email, userId) {
			if (typeof email === 'string' && email.trim().length > 0) return email.trim()
			const compact = typeof userId === 'string' ? userId.replace(/[^0-9a-z]/gi, '') : ''
			return compact.length >= 8 ? `ChatGPT · ${compact.slice(0, 8)}` : undefined
		}
		/** How often a mounted usage page re-reads the snapshot. */
		const USAGE_POLL_MS = 15_000
		/** How long a balance-refresh status line stays on screen. */
		const BALANCE_STATUS_MS = 8_000
		/** Days drawn by one account's inline bar chart. */
		const CHART_DAYS = 14
		/** Trailing days summed into the "last 7 days" metric. */
		const RECENT_DAYS = 7
		/** Balance field keys the page localizes; any other key is shown verbatim. */
		const BALANCE_FIELD_KEYS = {
			balance: 'balanceFieldBalance',
			plan: 'balanceFieldPlan',
			granted: 'balanceFieldGranted',
			toppedUp: 'balanceFieldToppedUp',
			status: 'balanceFieldStatus',
			rolling: 'balanceFieldRolling',
			weekly: 'balanceFieldWeekly',
			monthly: 'balanceFieldMonthly',
			rollingReset: 'balanceFieldRollingReset',
			weeklyReset: 'balanceFieldWeeklyReset',
			monthlyReset: 'balanceFieldMonthlyReset',
			rollingStatus: 'balanceFieldRollingStatus',
			weeklyStatus: 'balanceFieldWeeklyStatus',
			monthlyStatus: 'balanceFieldMonthlyStatus',
			fiveHourSpend: 'balanceFieldFiveHourSpend',
			weeklySpend: 'balanceFieldWeeklySpend',
			monthlySpend: 'balanceFieldMonthlySpend',
			used: 'balanceFieldUsed',
			limit: 'balanceFieldLimit',
			remaining: 'balanceFieldRemaining',
			resetAt: 'balanceFieldResetAt',
			expiresAt: 'balanceFieldExpiresAt',
		}
		/**
		 * The quota meter ids the page draws, in the order one account lists them,
		 * and the dictionary key naming each one. A meter with any other id is
		 * dropped: the textual `fields` of the same entry still carry it.
		 */
		const GAUGE_IDS = ['fiveHour', 'weekly', 'monthly', 'credits']
		const GAUGE_LABEL_KEYS = {
			fiveHour: 'gaugeFiveHour',
			weekly: 'gaugeWeekly',
			monthly: 'gaugeMonthly',
			credits: 'gaugeCredits',
		}
		/** The fill class of one gauge tone; the tone itself comes from {@link gaugeTone}. */
		const GAUGE_TONE_CLASS = {
			ok: 'pu-gaugeFillOk',
			warn: 'pu-gaugeFillWarn',
			danger: 'pu-gaugeFillDanger',
		}

		//#region stylesheet
		const CSS = `
.pa-section{max-width:760px;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:12px}
.pa-head{display:flex;align-items:flex-start;gap:12px}
.pa-headText{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.pa-title{margin:0;color:var(--dsw-alias-label-primary);font-size:16px;font-weight:500;line-height:24px}
.pa-intro{margin:0;color:var(--dsw-alias-label-tertiary);font-size:14px;line-height:22px}
.pa-notice{margin:0;color:var(--dsw-alias-state-warn-label);font-size:12px;line-height:18px}
.pa-savedNotice{margin:0;color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:18px}
.pa-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.pa-routeError{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.pa-list{display:flex;flex-direction:column;gap:8px;margin:12px 0 0;padding:0;list-style:none}
.pa-card{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.pa-cardHead{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.pa-name{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}
.pa-chip{flex:none;padding:1px 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code);font-size:11px;line-height:16px}
.pa-dot{box-sizing:border-box;display:inline-block;flex:none;width:8px;height:8px;border-radius:50%}
.pa-dotOn{background:var(--dsw-alias-state-success-primary)}
.pa-dotOff{background:var(--dsw-alias-state-error-primary)}
.pa-badge{flex:none;padding:0 5px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-state-business-primary);font-size:11px;line-height:16px}
.pa-accountList{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.pa-account{display:flex;align-items:center;gap:8px;min-width:0;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg)}
.pa-accountIdentity{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.pa-accountLabel{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.pa-ref{overflow:hidden;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code);font-size:11px;line-height:16px;text-overflow:ellipsis;white-space:nowrap}
.pa-rowActions{display:inline-flex;align-items:center;gap:4px;flex:none;margin-left:auto}
.pa-cardActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pa-btnPrimary,.pa-btnSecondary,.pa-btnDanger,.pa-btnLink{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);font:inherit;font-size:14px;line-height:22px;cursor:pointer}
.pa-btnPrimary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.pa-btnPrimary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.pa-btnSecondary{border:.5px solid var(--dsw-alias-border-l3);background:0 0;color:var(--dsw-alias-label-primary)}
.pa-btnSecondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid)}
.pa-btnDanger{background:0 0;color:var(--dsw-alias-state-error-primary)}
.pa-btnDanger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.pa-btnLink{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pa-btnLink:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.pa-btnPrimary:disabled,.pa-btnSecondary:disabled,.pa-btnDanger:disabled,.pa-btnLink:disabled{opacity:.4;cursor:default}
.pa-btnPrimary:focus-visible,.pa-btnSecondary:focus-visible,.pa-btnDanger:focus-visible,.pa-btnLink:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pa-btnSmall{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px}
.pa-field{display:flex;flex-direction:column;gap:6px}
.pa-label{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px}
.pa-hint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pa-input{box-sizing:border-box;width:100%;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px}
select.pa-input{cursor:pointer;max-width:240px}
.pa-input:focus{border-color:var(--dsw-alias-state-business-primary);outline:none}
.pa-input::placeholder{color:var(--dsw-alias-label-dimmed)}
.pa-input:disabled{opacity:.6;cursor:default}
.pa-keyWrap{position:relative}
.pa-keyFilled{padding-right:40px}
.pa-keyToggle{position:absolute;inset:1px 1px 1px auto;display:inline-flex;align-items:center;justify-content:center;width:32px;padding:0;border:none;border-radius:var(--dsw-radius-md);background:0 0;color:var(--dsw-alias-label-secondary);cursor:pointer}
.pa-keyToggle:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.pa-keyToggle:disabled{opacity:.6;cursor:default}
.pa-keyToggle:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.pa-advanced{display:flex;flex-direction:column;gap:10px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pa-disclosure{display:inline-flex;align-items:center;gap:6px;width:fit-content;padding:2px 4px;border:none;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:500;line-height:18px;cursor:pointer}
.pa-disclosure:hover{color:var(--dsw-alias-label-primary)}
.pa-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px}
.pa-mask{position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur)}
.pa-dialog{position:relative;z-index:1;box-sizing:border-box;display:flex;flex-direction:column;gap:16px;width:min(560px,calc(100vw - 32px));max-width:100%;max-height:calc(100dvh - 32px);overflow:hidden;border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent)}
.pa-dialog:focus{outline:none}
.pa-dialogContent{display:flex;flex-direction:column;gap:16px;min-height:0;min-width:0;overflow-y:auto;overscroll-behavior:contain}
.pa-dialogHead{display:flex;flex:none;align-items:center;justify-content:space-between;gap:8px;padding:22px 14px 0 24px}
.pa-dialogTitle{margin:0;min-width:0;color:var(--dsw-alias-label-primary);font-size:16px;font-weight:500;line-height:24px;overflow-wrap:anywhere}
.pa-close{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-secondary);cursor:pointer}
.pa-close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pa-close:disabled{opacity:.5;cursor:default}
.pa-dialogDesc{margin:0;padding:0 24px;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:22px;overflow-wrap:anywhere}
.pa-dialogBody{display:flex;flex-direction:column;gap:14px;min-width:0;padding:0 24px 4px}
.pa-dialogContent:last-child .pa-dialogBody{padding-bottom:24px}
.pa-dialogActions{display:flex;flex:none;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding:0 24px 24px}
.pa-tabs{display:inline-flex;align-self:flex-start;gap:4px;padding:2px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform)}
.pa-tab{padding:5px 10px;border:none;border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.pa-tab[data-active=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.pa-tab:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.pa-candidateList{display:flex;flex-direction:column;gap:2px;max-height:240px;margin:0;padding:0;overflow-y:auto;list-style:none;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg)}
.pa-candidate{display:flex;align-items:center;gap:8px;width:100%;padding:7px 8px;border:none;border-radius:var(--dsw-radius-md);background:0 0;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}
.pa-candidate:hover{background:var(--dsw-alias-interactive-bg-hover)}
.pa-candidate[data-active=true]{background:var(--dsw-alias-interactive-bg-active)}
.pa-candidateName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pa-candidateMeta{flex:none;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code);font-size:11px;line-height:16px}
.pa-modelList{display:flex;flex-direction:column;gap:4px;max-height:180px;margin:0;padding:8px 10px;overflow-y:auto;list-style:none;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}
.pa-modelRow{display:flex;align-items:baseline;gap:8px;min-width:0}
.pa-modelId{overflow:hidden;color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.pa-modelMeta{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.pa-emptyCard{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg)}
.pa-cardTitle{margin:0;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:20px}
		.pa-failoverCard{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
		.pa-compactionCard{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
		.pa-compactionPercent{display:flex;align-items:center;gap:12px}
		.pa-compactionPercent input{flex:1;min-width:0;accent-color:var(--dsw-alias-state-business-primary)}
		.pa-compactionPercent output{min-width:46px;text-align:right;font-variant-numeric:tabular-nums;font-weight:500}
		.pa-compactionNumberInput{display:flex;width:100%;min-width:0}
		.pa-compactionNumberInput:has(input[aria-invalid=true]){border-color:var(--dsw-alias-state-error-primary)}
		.pa-compactionOverrides{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform)}
		.pa-compactionRows{display:flex;flex-direction:column;gap:12px}
		.pa-compactionRow{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(120px,.75fr) auto;gap:10px;align-items:end;padding:8px 8px 8px 12px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg)}
		.pa-compactionRow .pa-field{min-width:0}
		.pa-compactionRowError{grid-column:1/-1;margin:0}
		.pa-agentCompactionRow{grid-template-columns:minmax(0,1fr);align-items:stretch;gap:12px}
		.pa-agentCompactionHead{display:flex;align-items:center;justify-content:space-between;gap:12px}
		.pa-agentCompactionDetail{display:flex;flex-direction:column;gap:8px}
		.pa-agentCompactionRow>.pa-hint,.pa-agentCompactionRow>.pa-error{margin:0}
		.ph-details{display:flex;flex-direction:column;gap:6px;min-width:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;text-align:left;white-space:normal}
		.ph-title{font-weight:600;overflow-wrap:anywhere}
		.ph-caption{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
		.ph-status{display:flex;align-items:flex-start;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
		.ph-statusText{min-width:0;overflow-wrap:anywhere;white-space:pre-line;text-wrap:balance}
		.ph-dot{flex:none;width:6px;height:6px;margin-top:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}
		.ph-status[data-tone='ok'] .ph-dot{background:var(--dsw-alias-state-success-primary)}
		.ph-status[data-tone='ok']{color:var(--dsw-alias-state-success-primary)}
		.ph-status[data-tone='warn'] .ph-dot{background:var(--dsw-alias-state-warn-primary)}
		.ph-status[data-tone='error'] .ph-dot{background:var(--dsw-alias-state-error-primary)}
		.ph-status[data-tone='error']{color:var(--dsw-alias-state-error-primary)}
		.ph-description{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere;white-space:pre-line;text-wrap:pretty}
		.ph-rows{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,auto);gap:4px 12px;margin:4px 0 0;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2);font-size:12px;line-height:18px}
		.ph-rows dt{min-width:0;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;white-space:normal}
		.ph-rows dd{min-width:0;max-width:100%;margin:0;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;text-align:right;overflow-wrap:anywhere;white-space:normal}
		.ph-rowLine{display:block;white-space:normal;overflow-wrap:anywhere}
		.pa-compactionErrors{display:flex;flex-direction:column;gap:4px}
		.pa-compactionFooter{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
		.pa-compactionMuted{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0}
		@media(max-width:640px){.pa-compactionRow{grid-template-columns:1fr}}
.pa-switchRow{display:flex;align-items:center;justify-content:space-between;gap:12px}
.pa-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer}
.pa-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary)}
.pa-switch:disabled{cursor:default;opacity:.5}
.pa-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pa-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground);transition:transform .12s ease}
.pa-switch[aria-checked=false] .pa-thumb{background:var(--dsw-alias-switch-thumb)}
.pa-switch[aria-checked=true] .pa-thumb{transform:translate(16px)}
.pa-codeChips{display:flex;flex-wrap:wrap;gap:4px}
.pa-code{padding:1px 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code);font-size:11px;line-height:16px}
.pa-importList{display:flex;flex-direction:column;gap:4px;margin:0;padding:0;list-style:none}
.pa-importRow{display:flex;align-items:center;gap:8px;min-width:0}
.pa-check{display:flex;align-items:flex-start;gap:8px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;cursor:pointer}
.pa-check input{margin:3px 0 0;accent-color:var(--dsw-alias-brand-primary)}
.pa-testLine{display:flex;align-items:center;gap:6px;margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pa-testOk{color:var(--dsw-alias-state-success-primary)}
.pa-testError{color:var(--dsw-alias-state-error-primary)}
/* Usage is a section inside the built-in Session panel: it inherits the panel's width,
   radius, surface, shadow and hide/dock logic. Type and spacing follow the host's
   rows: 13px primary labels, 12px secondary metadata, 6px row inset, 16px status glyphs. */
.pu-panel{display:flex;flex-direction:column;min-width:0;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13)}
.pu-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;min-width:0;min-height:24px;padding:0 6px 2px}
.pu-windowSeg{display:inline-flex;flex-wrap:wrap;align-items:center;gap:2px;min-width:0;max-width:100%;padding:2px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover,#e9ebef);flex:0 1 auto}
.pu-windowBtn{appearance:none;border:0;border-radius:var(--dsw-radius-xs);height:22px;padding:0 6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;font-weight:400;white-space:nowrap;cursor:pointer;flex:none}
.pu-windowBtn:hover:not([aria-pressed='true']){color:var(--dsw-alias-label-primary)}
.pu-windowBtn[aria-pressed='true']{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:var(--dsw-elevation-soft,0 1px 2px rgba(20,30,45,.12))}
.pu-windowBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-1px}
.pu-windowBtn:disabled{opacity:.4;cursor:default}
.pu-meta{display:inline-flex;align-items:center;gap:4px;margin:0;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:18px}
.pu-meta svg{display:block;flex:none;width:12px;height:12px}
.pu-actions{display:flex;align-items:center;gap:4px;min-width:0;margin-left:auto}
.pu-actions>span:last-of-type{display:flex;flex:none;min-width:0}
.pu-status{display:inline-flex;align-items:center;flex:none}
.pu-refresh{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;margin:0;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.pu-refresh:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.pu-refresh:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.pu-refresh:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.pu-refresh:disabled{opacity:.4;cursor:default}
.pu-refresh svg{flex:none;width:14px;height:14px}
.pu-refresh[data-busy] svg{animation:pu-spin .9s linear infinite}
@keyframes pu-spin{to{transform:rotate(360deg)}}
.pu-statusIcon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-state-error-primary);cursor:default;outline:0}
.pu-statusIcon svg{display:block;width:16px;height:16px}
.pu-statusIcon[data-tone='warn']{color:var(--dsw-alias-state-warn-label)}
.pu-statusIcon[data-tone='ok']{color:var(--dsw-alias-state-success-primary)}
.pu-statusIcon[data-tone='info']{color:var(--dsw-alias-label-tertiary)}
.pu-statusIcon:hover[data-tone='info']{color:var(--dsw-alias-label-secondary)}
.pu-statusIcon:hover{opacity:.82}
.pu-statusIcon:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.pu-list{display:flex;flex-direction:column;gap:4px;min-width:0}
.pu-block{display:flex;flex-direction:column;min-width:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-module-platform)}
.pu-blockHead{display:flex;align-items:center;gap:8px;min-width:0;min-height:36px;padding:0 6px}
.pu-blockToggle{display:inline-flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer}
.pu-blockToggle:focus-visible,.pu-rowToggle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.pu-blockChevron,.pu-rowChevron{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:14px;color:var(--dsw-alias-label-tertiary)}
.pu-blockChevron{margin-left:auto}
.pu-blockChevron svg,.pu-rowChevron svg{display:block;flex:none;width:14px;height:14px;transition:transform .15s ease}
.pu-blockToggle:hover .pu-blockChevron,.pu-rowToggle:hover .pu-rowChevron{color:var(--dsw-alias-label-secondary)}
.pu-blockToggle[aria-expanded='false'] .pu-blockChevron svg,.pu-rowToggle[aria-expanded='false'] .pu-rowChevron svg{transform:rotate(-90deg)}
.pu-providerBody[hidden],.pu-rowBody[hidden]{display:none}
.pu-providerMark{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;box-sizing:border-box;overflow:hidden;border-radius:4px;background:color-mix(in srgb,var(--pu-mark-color,#64748b) 16%,transparent);color:color-mix(in srgb,var(--pu-mark-color,#64748b) 70%,var(--dsw-alias-label-primary));font-size:8px;font-weight:700;line-height:1;letter-spacing:0}
.pu-providerMark[data-logo]{padding:1px;background:#fff;color:#111;box-shadow:inset 0 0 0 .5px rgba(0,0,0,.08)}
.pu-providerMark[data-logo] > svg{display:block;width:100%;height:100%}
.pu-providerMark[data-logo='xai']{padding:1px;background:#050505;box-shadow:none}
.pu-providerMark[data-logo='groq']{padding:0;background:#f43e01;box-shadow:none}
.pu-providerMark[data-logo='workbuddy'],.pu-providerMark[data-logo='codebuddy'],.pu-providerMark[data-logo='zai'],.pu-providerMark[data-logo='zai-coding-cn'],.pu-providerMark[data-logo='amp']{padding:0;background:transparent;box-shadow:none}
.pu-blockName{flex:0 1 auto;min-width:0;overflow:hidden;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);font-weight:600;line-height:20px;text-overflow:ellipsis;white-space:nowrap}
.pu-blockHead > .pu-statusIcon{flex:none;margin-left:auto}
.pu-rows{display:flex;flex-direction:column;gap:0;min-width:0;margin:0;padding:0 8px 6px 6px;list-style:none}
.pu-rows>span{margin-left:-6px;margin-right:-8px}
.pu-row{position:relative;display:flex;flex-direction:column;gap:3px;min-width:0;padding:4px 8px 6px 6px}
.pu-rows>span + span>.pu-row{padding-top:8px}
.pu-rows>span + span>.pu-row::before{content:'';position:absolute;top:0;left:6px;right:8px;height:.5px;background:var(--dsw-alias-border-l1)}
.pu-rowHead{display:flex;align-items:center;gap:6px;min-width:0;min-height:20px}
.pu-rowToggle{display:inline-flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;max-width:100%;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer}
.pu-rowChevron{margin-left:1px}
.pu-rowBody{display:flex;flex-direction:column;gap:3px;min-width:0}
.pu-accountIcon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;margin-right:2px;color:var(--dsw-alias-label-tertiary)}
.pu-accountIcon svg{display:block;width:16px;height:16px}
.pu-rowLabel{flex:0 1 auto;min-width:0;overflow:hidden;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);text-overflow:ellipsis;white-space:nowrap}
		.pu-rowStatus{display:inline-flex;align-items:center;gap:6px;flex:none;min-width:0;margin-left:auto}
.pu-balance{color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap}
.pu-fields{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 12px;min-width:0;margin-left:24px}
.pu-field{display:inline-flex;align-items:baseline;gap:4px;min-width:0}
.pu-fieldLabel{flex:none;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:18px;white-space:nowrap}
.pu-fieldValue{min-width:0;overflow:hidden;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);line-height:18px;font-variant-numeric:tabular-nums;text-overflow:ellipsis;white-space:nowrap}
.pu-quota{display:flex;align-items:center;gap:8px;min-width:0;margin-left:24px}
		.pu-quotaMeters{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;max-width:196px}
.pu-meter{display:inline-flex;align-items:center;gap:4px;flex:1 1 0;min-width:0}
.pu-meterTag{display:inline-flex;align-items:center;justify-content:center;flex:none;width:12px;height:12px;color:var(--dsw-alias-label-tertiary)}
.pu-meterTag svg{display:block;flex:none;width:12px;height:12px}
.pu-track{display:block;flex:1 1 20px;min-width:16px;height:4px;overflow:hidden;border-radius:999px;background:var(--dsw-alias-border-l2)}
.pu-fill{display:block;height:100%;border-radius:inherit;transition:width .2s ease}
		.pu-quotaSummary{display:inline-flex;align-items:center;gap:3px;flex:none;margin-left:auto;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:18px;white-space:nowrap}
.pu-quotaSummary[data-tone='danger']{color:var(--dsw-alias-state-error-primary)}
.pu-quotaSummaryIcon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:12px;height:12px}
.pu-quotaSummaryIcon svg{display:block;width:12px;height:12px}
.pu-usage{display:flex;align-items:stretch;gap:0;min-width:0;margin-left:24px}
.pu-usageLines{display:flex;flex-direction:column;gap:3px;flex:1 1 auto;min-width:0}
.pu-line{display:flex;align-items:center;min-width:0;width:100%;white-space:nowrap}
.pu-flows{display:inline-flex;align-items:center;gap:6px;margin-left:8px}
.pu-metric{display:inline-flex;align-items:center;gap:3px;flex:none;min-width:0}
.pu-line > .pu-metric + .pu-metric{margin-left:12px}
.pu-line > .pu-metric[data-kind='failures']{margin-left:auto}
.pu-metricIcon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:14px;color:var(--dsw-alias-label-tertiary)}
.pu-metricIcon svg{display:block;width:14px;height:14px}
.pu-metricValue{color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);font-weight:500;line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap}
.pu-metric[data-major] .pu-metricValue{font-weight:600}
.pu-metricNumber{font-weight:inherit}
.pu-metricUnit{font-weight:500}
.pu-metric[data-major] .pu-metricIcon{color:var(--dsw-alias-label-secondary)}
.pu-metric[data-zero] .pu-metricValue{color:var(--dsw-alias-label-tertiary);font-weight:400}
.pu-metric[data-zero] .pu-metricUnit{font-weight:400}
.pu-metric[data-major][data-zero] .pu-metricIcon{color:var(--dsw-alias-label-tertiary)}
.pu-spark{display:block;flex:none;align-self:center;width:40px;height:16px;margin-left:auto}
.pu-sparkBar{fill:var(--dsw-alias-state-business-primary)}
.pu-sparkEmpty{fill:var(--dsw-alias-border-l2)}
.pu-state{display:flex;align-items:center;gap:6px;min-width:0;padding:4px 6px}
.pu-stateText{min-width:0;overflow:hidden;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.pu-state > .pu-refresh{margin-left:auto}
.pu-empty{margin:0;padding:4px 6px;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:18px}
@media (prefers-reduced-motion:reduce){.pa-thumb{transition:none}.pu-fill{transition:none}.pu-refresh[data-busy] svg{animation:none}}
.pa-grokDetail{display:flex;flex-direction:column;gap:4px;min-width:0;max-width:100%}
.pa-grokStatus{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pa-accountUsage{display:flex;flex-direction:column;gap:2px;min-width:0;max-width:100%}
.pa-usageMeters{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;min-width:0}
.pa-usageMeters .pu-track{width:88px}
.pa-usageText{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pa-usageWarn{color:var(--dsw-alias-label-warning);font-size:12px;line-height:18px}
.pa-grokCode{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;min-width:0}
.pa-grokCodeValue{padding:2px 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-primary);font-family:var(--ds-font-family-code);font-size:15px;letter-spacing:1px}
.pa-switcher{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;min-width:0}
.pa-switcherLabel,.pa-switcherHint{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.pa-switcherButtons{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.pa-switchBtn{max-width:220px;overflow:hidden;padding:2px 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
.pa-switchBtn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.pa-switchActive{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.pa-switchBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.pa-switchBtn:disabled{cursor:default;opacity:.6}
.pa-routeRepair{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.pa-section{max-width:840px;gap:14px}
.ps-top{display:flex;align-items:center;justify-content:space-between;gap:20px}
.ps-title{margin:0;font-size:26px;line-height:34px;font-weight:600;letter-spacing:-.02em;color:var(--dsw-alias-label-primary)}
.ps-add{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;gap:6px;height:34px;padding:0 14px;border:0;border-radius:9px;background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,#fff);font:inherit;font-size:13px;font-weight:550;line-height:1;white-space:nowrap;text-decoration:none;cursor:pointer}
.ps-add:hover:not(:disabled){filter:brightness(1.08)}
.ps-add:disabled{opacity:.45;cursor:default}
.ps-surface{border:1px solid var(--dsw-alias-border-l2,#e3e6eb);border-radius:14px;background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1));box-shadow:0 1px 2px rgba(20,30,45,.035);overflow:hidden}
.ps-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:7px 14px}
.ps-seg{display:inline-flex;gap:2px;padding:3px;border-radius:9px;background:var(--dsw-alias-bg-module-platform,#eef0f3)}
.ps-seg button{border:0;background:transparent;border-radius:7px;height:28px;padding:0 13px;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;font-weight:550;cursor:pointer}
.ps-seg button[aria-selected=true]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgba(20,30,45,.1)}
.ps-count{font-size:12px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ps-label{padding:7px 14px 1px;color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:650;letter-spacing:.04em}
.ps-rows{padding:0 14px}
.ps-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px;min-height:58px;min-width:0;padding:8px 0}
.ps-row+.ps-row{border-top:1px solid var(--dsw-alias-border-l2,#eef0f3)}
.ps-accountRow{flex-direction:column;align-items:stretch;gap:8px;min-width:0}
.ps-provider+.ps-provider{border-top:1px solid var(--dsw-alias-border-l2,#eef0f3)}
.ps-providerHead{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:38px;padding:2px 0}
.ps-accounts{display:flex;flex-direction:column;margin:0 0 4px 8px;padding-left:12px;border-left:1px solid var(--dsw-alias-border-l2,#e8ebef)}
.ps-provider .ps-accountRow{display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px;min-height:30px;padding:0}
.ps-accountIdentity{display:flex;align-items:center;gap:7px;min-width:0;max-width:100%;flex:1 1 180px;flex-wrap:wrap}
.ps-accountName{max-width:100%;font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ps-accountsDialog{display:flex;flex-direction:column;min-width:0}
.ps-accountsDialog .ps-accountRow{display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;min-height:40px;min-width:0;padding:8px 0}
.ps-accountsDialog .ps-accountRow+.ps-accountRow{border-top:1px solid var(--dsw-alias-border-l2,#eef0f3)}
.ps-identity{display:flex;align-items:center;gap:8px;min-width:0;max-width:100%;flex:1 1 200px;flex-wrap:wrap}
.ps-name{max-width:100%;font-size:14px;font-weight:570;letter-spacing:-.005em;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ps-tag{flex:none;font-size:10px;line-height:19px;font-weight:600;border-radius:5px;padding:0 6px;background:var(--dsw-alias-bg-module-platform,#f0f2f5);color:var(--dsw-alias-label-tertiary)}
.ps-ok{background:var(--dsw-alias-state-success-bg,#eaf6ef);color:var(--dsw-alias-state-success-primary,#24734a)}
.ps-rowActions{display:flex;align-items:center;gap:4px 8px;flex:0 1 auto;flex-wrap:wrap;max-width:100%;margin-left:auto}
		.ps-textBtn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:7px;height:28px;padding:0 8px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
		.ps-textBtn.danger{color:var(--dsw-alias-state-error-primary)}
.ps-textBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid,#f2f4f7);color:var(--dsw-alias-label-primary)}
.ps-textBtn.accent{color:var(--dsw-alias-state-business-primary,#245dba);font-weight:560}
.ps-textBtn:disabled{opacity:.4;cursor:default}
.ps-advanced{margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12px}
.ps-advanced>summary{cursor:pointer;padding:4px 0;user-select:none;color:var(--dsw-alias-label-tertiary)}
.ps-advanced[open]>summary{margin-bottom:10px}
.ps-empty{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0 18px;color:var(--dsw-alias-label-tertiary);font-size:13px}
@media(max-width:520px){.ps-title{font-size:24px}.ps-toolbar{align-items:flex-start;flex-direction:column;gap:10px}.ps-row{gap:8px}.ps-rowActions{gap:2px}}
.pah-addBlock{display:flex;flex-direction:column;gap:12px;margin-top:12px}
.pah-addTrigger{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:44px;padding:0 14px;border:1px dashed var(--dsw-alias-border-l3,#d1d5db);border-radius:var(--dsw-radius-xl,14px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;font-weight:450;cursor:pointer}
.pah-addTrigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pah-addTrigger:disabled{opacity:.4;cursor:not-allowed}
.pah-addTrigger:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pah-addCard{box-sizing:border-box;display:flex;flex-direction:column;gap:14px;min-width:0;padding:14px 16px;border-radius:var(--dsw-radius-xl,14px);background:var(--dsw-alias-bg-module-platform,#f3f4f6);color:var(--dsw-alias-label-primary);overflow:clip}
.pah-addCard:focus{outline:none}
.pah-addModes{display:flex;flex-direction:column;align-items:flex-start;gap:8px}
.pah-seg{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:4px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover,#e9ebef)}
.pah-segButton{height:28px;padding:0 16px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;transition:color 120ms ease}
.pah-segButton[aria-selected=true]{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-soft,0 1px 3px rgba(20,30,45,.12))}
.pah-segButton:hover:not(:disabled):not([aria-selected=true]){color:var(--dsw-alias-label-primary)}
.pah-segButton:disabled{opacity:.4;cursor:default}
.pah-segButton:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.pah-addHint{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}
.pah-addPanel{display:flex;flex-direction:column;gap:14px;min-width:0}
		.pah-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px 16px;align-items:start}
		.pah-envEditor{display:flex;flex-direction:column;gap:8px;min-width:0}
		.pah-envRow{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
		.pah-envRow input.pa-input{flex:1 1 120px;width:auto;max-width:100%;min-width:0;box-sizing:border-box}
		.pah-envRow [data-env-key]{flex:0 1 140px}
		.pah-envRow .ps-textBtn{flex:0 0 auto}
		.pah-envEditor>.pah-outlineButton{align-self:flex-start;max-width:100%}
		.pah-span2{grid-column:1/-1;min-width:0}
.pah-fieldsStack,.pah-modelsBlock{display:flex;flex-direction:column;gap:12px;min-width:0}
.pah-modelsHeading{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.pah-inlineActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pah-addCard .pa-field{min-width:0;gap:6px}
.pah-addCard .pa-label{font-size:12px;line-height:18px;font-weight:500}
.pah-addCard select.pa-input{width:100%;max-width:none;appearance:none;padding-right:32px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 12px center;background-size:12px 12px}
.pah-addCard textarea.pa-input{height:auto;min-height:92px;padding:8px 10px;line-height:22px;resize:vertical}
.pah-addCard .pa-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.pah-sectionHead{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:14px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pah-sectionTitle{margin:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;font-weight:500}
.pah-sectionSub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pah-outlineButton{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;font-weight:500;white-space:nowrap;cursor:pointer}
.pah-outlineButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pah-outlineButton:disabled{opacity:.4;cursor:not-allowed}
.pah-outlineButton:focus-visible,.pah-addCard .pa-btnPrimary:focus-visible,.pah-addCard .pa-btnSecondary:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.pah-addCard .pa-btnPrimary{min-width:112px;height:36px}
.pah-editorFooter{display:flex;justify-content:flex-end;gap:8px;padding-top:14px;border-top:.5px solid var(--dsw-alias-border-l2)}
.pah-editorFooter .pa-btnSecondary,.pah-editorFooter .pa-btnPrimary{min-width:84px;height:36px;padding:0 16px}
.pah-details{display:flex;flex-direction:column;gap:12px;min-width:0}
.pah-details>summary{display:flex;align-items:center;gap:6px;width:fit-content;padding:2px 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-weight:500;cursor:pointer;list-style:none;user-select:none}
.pah-details>summary::-webkit-details-marker{display:none}
.pah-details>summary::before{content:'';width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);transition:transform 120ms ease}
.pah-details[open]>summary::before{transform:rotate(45deg)}
.pah-details>summary:hover{color:var(--dsw-alias-label-primary)}
.pah-oauthBox{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1)}
		.pah-agentSection{display:flex;flex-direction:column;gap:10px;min-width:0;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l2,#e3e6eb)}
		.pah-agentSection>.ps-identity,.pah-agentSection [data-external-agent-add]>.ps-identity,.pah-agentSection [data-builtin-agent-add]>.ps-identity{flex:none}
.pah-modelEditor{display:flex;flex-direction:column;gap:8px;min-width:0}
.pah-modelToolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.pah-modelToolbar .ps-textBtn{height:26px;padding:0 7px}
.pah-modelSearch{flex:1 1 150px;width:auto;min-width:0;height:28px;padding:0 8px;font-size:12px;line-height:18px}
.pah-modelList{display:flex;flex-direction:column;gap:0;margin:0;padding:0;list-style:none;max-height:220px;overflow-y:auto;overflow-x:hidden;border:.5px solid var(--dsw-alias-border-l2,#e3e6eb);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1,#fff);box-sizing:border-box}
.pah-modelRow{display:flex;align-items:center;gap:8px;box-sizing:border-box;min-height:34px;padding:4px 8px;min-width:0;border-bottom:.5px solid var(--dsw-alias-border-l2,#e3e6eb)}
.pah-modelRow:last-child{border-bottom:0}
.pah-modelCheck{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;cursor:pointer;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
.pah-modelCheck input{flex:none;width:14px;height:14px;margin:0;accent-color:var(--dsw-alias-state-business-primary,#245dba)}
.pah-modelId{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.pah-modelName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.pah-modelMeta{display:inline-flex;align-items:center;gap:4px;flex:none;min-width:0}
.pah-modelTag{display:inline-flex;align-items:center;flex:none;padding:0 5px;height:18px;border:.5px solid var(--dsw-alias-border-l2,#e3e6eb);border-radius:999px;color:var(--dsw-alias-label-secondary);font-size:10px;line-height:17px;font-variant-numeric:tabular-nums;white-space:nowrap}
.pah-modelRemove{flex:none;width:24px;height:24px;min-width:24px;padding:0;font-size:15px;line-height:1}
.pah-modelEmpty{margin:0}
.pah-modelNoMatch{margin:0;padding:4px 2px 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.pah-modelAddRow{display:flex;align-items:center;gap:8px;min-width:0}
.pah-modelAddRow .pa-input{flex:1 1 auto;width:auto;min-width:0;height:32px;padding:0 10px;font-size:12px;line-height:18px}
.pah-modelAddRow .pah-outlineButton{flex:none;height:32px}
.pah-editFooter{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;flex-wrap:wrap}
.pah-editFooterActions{display:flex;align-items:center;gap:8px;margin-left:auto}
.pah-clientPanel{display:flex;flex-direction:column;gap:5px;min-width:0;padding:0 0 12px;border-bottom:1px solid var(--dsw-alias-border-l2,#eef0f3);box-sizing:border-box}
.pah-clientPanelCompact{padding:8px 0;border-top:.5px solid var(--dsw-alias-border-l2,#eef0f3);border-bottom:.5px solid var(--dsw-alias-border-l2,#eef0f3)}
.pah-clientHead{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0}
.pah-clientStatusRow{display:flex;align-items:center;gap:6px;flex:1 1 180px;flex-wrap:wrap;min-width:0;max-width:100%}
.pah-clientLabel{color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;font-weight:500;white-space:nowrap}
.pah-clientPath{margin:0;color:var(--dsw-alias-label-tertiary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;line-height:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:all}
.pah-clientHint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pah-clientConfirm{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;padding-top:4px}
.pah-clientConfirmInfo{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.pah-clientConfirmInfo code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;user-select:all}
.pah-clientActions{display:flex;align-items:center;gap:4px;flex-wrap:wrap;flex:0 1 auto;max-width:100%}
.pah-loginBox{display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%}
.pah-loginCodeRow{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0;padding:10px 12px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-module-platform,#f3f4f6)}
.pah-loginCode{font-size:18px;font-weight:600;letter-spacing:.08em;user-select:all;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.pah-loginCmd{padding:8px 10px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-module-platform,#f3f4f6);user-select:all;overflow-wrap:anywhere;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.pah-loginFooter{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;min-width:0}
.pah-loginFallback{display:inline-flex;align-items:center;height:28px;padding:0 8px;border-radius:7px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;text-decoration:none;white-space:nowrap}
.pah-loginFallback:hover{background:var(--dsw-alias-interactive-bg-hover-solid,#f2f4f7);color:var(--dsw-alias-label-primary)}
.pah-clientJob{display:flex;flex-direction:column;gap:5px;min-width:0;padding-top:4px}
.pah-clientJobHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.pah-clientJobTitle{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-weight:500}
.pah-clientProgress{height:4px;width:100%;overflow:hidden;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#e8ebef)}
.pah-clientProgressBar{height:100%;border-radius:inherit;background:var(--dsw-alias-state-business-primary,#245dba);transition:width 160ms ease}
.pah-clientLogs{min-width:0}
.pah-clientLogs>summary{cursor:pointer;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;user-select:none}
.pah-clientLogs pre{margin:4px 0 0;padding:6px 8px;max-height:140px;overflow:auto;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2,#f7f8fa);color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;line-height:16px;white-space:pre-wrap;overflow-wrap:anywhere}
.pah-clientSuccess{margin:0;color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pah-clientError{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.pah-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
@media(max-width:640px){.pah-grid{grid-template-columns:minmax(0,1fr)}.pah-span2{grid-column:auto}.pah-seg{max-width:100%}.pah-segButton{padding:0 12px}}
.pu-gaugeFillOk{background:var(--dsw-alias-state-success-primary)}
.pu-gaugeFillWarn{background:var(--dsw-alias-state-warn-label)}
.pu-gaugeFillDanger{background:var(--dsw-alias-state-error-primary)}
`
		const CSS_TAG_ID = '@sirnple/dsh-provider-hub/client.css'
		if (typeof document !== 'undefined') {
			const selector = 'style[data-plugin-css=' + JSON.stringify(CSS_TAG_ID) + ']'
			const tag = document.querySelector(selector) ?? document.createElement('style')
			tag.dataset.plugin = '@sirnple/dsh-provider-hub'
			tag.dataset.pluginCss = CSS_TAG_ID
			tag.textContent = CSS
			if (!tag.isConnected) document.head.appendChild(tag)
		}
		//#endregion

		//#region small helpers
		/** Compose class names, dropping falsy entries. */
		function cx(...values) {
			return values.filter((value) => typeof value === 'string' && value.length > 0).join(' ')
		}
		/** A string or undefined, for values read out of untyped settings JSON. */
		function asString(value) {
			return typeof value === 'string' ? value : undefined
		}
		/** A positive integer or undefined. */
		function positiveInteger(value) {
			return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
		}
		/** The message of a thrown value, as text a Host error card may show. */
		function messageOf(error) {
			if (error instanceof Error && error.message.length > 0) return error.message
			return String(error)
		}
		/** Fill `{placeholder}` slots in an already-translated template. */
		function copy(template, values) {
			return String(template).replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(values, key) ? String(values[key]) : match))
		}
		/** Whether a typed API key is acceptable; `undefined` means allow. */
		function apiKeyFailure(draft) {
			if (draft.length === 0) return undefined
			const value = draft.trim()
			if (value.length === 0) return 'keyBlank'
			if (ENV_LINE.test(value)) return 'keyIllegalCharacters'
			const first = value[0]
			if ((first === '"' || first === "'" || first === '`') && value.length > 1 && value.endsWith(first)) return 'keyIllegalCharacters'
			if (!LEGAL_API_KEY.test(value)) return 'keyIllegalCharacters'
			return undefined
		}
		/** The default credential reference name for a route id: `<ROUTE>_API_KEY`. */
		function refFromRoute(routeId) {
			return `${String(routeId).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
		}
		/**
		 * A credential reference for one more account of a provider. Accounts of the
		 * same provider must not share a reference — that would silently make two
		 * "accounts" read the same stored key — so a taken name takes the next free
		 * numeric suffix: `OPENCODE_GO_API_KEY`, `OPENCODE_GO_2_API_KEY`, …
		 * @param provider - the provider gaining an account.
		 * @param route - the provider's current `llm-pi-ai` route profile, if any.
		 * @returns {string} an unused reference name.
		 */
		function nextAccountRef(provider, route) {
			const base = refFromRoute(provider?.id ?? '')
			const taken = new Set((provider?.accounts ?? []).map((account) => account.ref))
			const liveRef = asString(route?.apiKeyEnv)
			if (liveRef !== undefined) taken.add(liveRef)
			if (!taken.has(base)) return base
			const stem = base.replace(/_API_KEY$/, '')
			for (let index = 2; index < 1000; index += 1) {
				const candidate = `${stem}_${index}_API_KEY`
				if (!taken.has(candidate)) return candidate
			}
			return `${stem}_${Date.now()}_API_KEY`
		}
		/** Next unused OAuth credential reference for a native provider (base, base_2, …). */
		function nextOAuthRef(provider, base) {
			const taken = new Set((provider?.accounts ?? []).map((account) => account.ref))
			if (!taken.has(base)) return base
			for (let index = 2; index < 1000; index += 1) {
				const candidate = `${base}_${index}`
				if (!taken.has(candidate)) return candidate
			}
			return `${base}_${Date.now()}`
		}
		/** The suggested account label: the first account is primary, later ones are numbered. */
		function defaultAccountLabel(t, provider) {
			const count = provider?.accounts?.length ?? 0
			// `t()` returns the raw dictionary string; `copy` is what fills `{n}`.
			return count === 0 ? t('primaryAccountLabel') : copy(t('accountLabelN'), { n: count + 1 })
		}
		/** Whether an endpoint is an absolute http(s) URL. */
		function isHttpUrl(value) {
			if (!/^https?:\/\//i.test(value)) return false
			try {
				const url = new URL(value)
				return url.protocol === 'http:' || url.protocol === 'https:'
			} catch {
				return false
			}
		}
		/** A fresh account id that is unique inside its provider. */
		function makeAccountId(providerId, accounts) {
			const base = String(providerId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'account'
			const used = new Set(accounts.map((account) => account.id))
			let index = accounts.length + 1
			let candidate = `${base}-a${index}`
			while (used.has(candidate)) {
				index += 1
				candidate = `${base}-a${index}`
			}
			return candidate
		}
		/** One account row, keeping every field the config schema declares. */
		function plainAccount(account) {
			return { id: account.id, label: account.label, ref: account.ref }
		}
		/** One model row as pi-ai and this bundle's Host Config both declare it. */
		function plainModel(model) {
			const next = { id: model.id, name: model.name }
			if (model.contextWindow !== undefined) next.contextWindow = model.contextWindow
			if (model.maxTokens !== undefined) next.maxTokens = model.maxTokens
			if (model.input !== undefined) next.input = [...model.input]
			return next
		}
		/** Read a stored model row back into the normalized shape the page edits. */
		function normalizeModel(raw) {
			if (raw === null || typeof raw !== 'object') return undefined
			const id = asString(raw.id)
			if (id === undefined) return undefined
			const model = { id, name: asString(raw.name) ?? id }
			const contextWindow = positiveInteger(raw.contextWindow)
			if (contextWindow !== undefined) model.contextWindow = contextWindow
			const maxTokens = positiveInteger(raw.maxTokens)
			if (maxTokens !== undefined) model.maxTokens = maxTokens
			const input = Array.isArray(raw.input) ? raw.input.filter((entry) => entry === 'text' || entry === 'image') : undefined
			if (input !== undefined && input.length > 0) model.input = input
			return model
		}
		/** Read a stored model list; `undefined` when it holds nothing usable. */
		function normalizeModels(list) {
			if (!Array.isArray(list)) return undefined
			const models = list.map(normalizeModel).filter((model) => model !== undefined)
			return models.length > 0 ? models : undefined
		}
		/** Turn a discovery result into the stored model shape, defaulting capacities pi-ai would default too. */
		function discoveredModel(raw) {
			if (raw === null || typeof raw !== 'object') return undefined
			const id = asString(raw.id)
			if (id === undefined) return undefined
			const input = Array.isArray(raw.inputModalities) ? raw.inputModalities.filter((entry) => entry === 'text' || entry === 'image') : []
			return {
				id,
				name: asString(raw.name) ?? id,
				contextWindow: positiveInteger(raw.contextWindow) ?? DEFAULT_CONTEXT_WINDOW,
				maxTokens: positiveInteger(raw.maxTokens) ?? DEFAULT_MAX_TOKENS,
				input: input.length > 0 ? input : ['text'],
			}
		}
		function manualModelsFromText(text) {
			const ids = String(text ?? '').split(/[\s,，;；]+/u).map((id) => id.trim()).filter((id) => id.length > 0)
			const seen = new Set()
			const models = []
			for (const id of ids) {
				if (seen.has(id)) continue
				seen.add(id)
				const model = discoveredModel({ id })
				if (model !== undefined) models.push(model)
			}
			return models
		}
		function modelIdsToText(models) {
			const seen = new Set()
			const ids = []
			for (const model of Array.isArray(models) ? models : []) {
				const id = typeof model === 'string' ? model : asString(model?.id)
				if (id === undefined || id.length === 0 || seen.has(id)) continue
				seen.add(id)
				ids.push(id)
			}
			return ids.join('\n')
		}
		function mergeModelLists(...lists) {
			const seen = new Set()
			const models = []
			for (const list of lists) {
				for (const model of Array.isArray(list) ? list : []) {
					const id = asString(model?.id)
					if (id === undefined || id.length === 0 || seen.has(id)) continue
					seen.add(id)
					models.push(model)
				}
			}
			return models
		}
		/**
		 * Merge discovered or manually supplied model metadata into checklist items
		 * (`{ model, selected }`), de-duplicating by `model.id`. A model already in
		 * the list receives the incoming metadata (richer fields win, missing ones
		 * stay) and becomes selected; a new model takes `defaultSelected`.
		 */
		function mergeModelItems(currentItems, incomingModels, defaultSelected = true) {
			const items = []
			const indexById = new Map()
			const mergeModel = (existing, incoming) => {
				const next = { ...existing }
				if (typeof incoming.name === 'string' && incoming.name.length > 0 && (incoming.name !== incoming.id || next.name === undefined || next.name === next.id)) next.name = incoming.name
				if (incoming.contextWindow !== undefined) next.contextWindow = incoming.contextWindow
				if (incoming.maxTokens !== undefined) next.maxTokens = incoming.maxTokens
				if (Array.isArray(incoming.input) && incoming.input.length > 0) next.input = [...incoming.input]
				if (next.name === undefined) next.name = next.id
				return next
			}
			for (const entry of Array.isArray(currentItems) ? currentItems : []) {
				if (entry === null || typeof entry !== 'object') continue
				const raw = entry.model !== undefined && entry.model !== null && typeof entry.model === 'object' ? entry.model : entry
				const model = normalizeModel(raw)
				if (model === undefined) continue
				const existingIndex = indexById.get(model.id)
				if (existingIndex === undefined) {
					indexById.set(model.id, items.length)
					items.push({ model, selected: entry.selected !== false })
					continue
				}
				const previous = items[existingIndex]
				items[existingIndex] = { model: mergeModel(previous.model, model), selected: previous.selected }
			}
			const incomingById = new Map()
			const incomingOrder = []
			for (const raw of Array.isArray(incomingModels) ? incomingModels : []) {
				if (raw === null || typeof raw !== 'object') continue
				const model = normalizeModel(raw)
				if (model === undefined) continue
				if (incomingById.has(model.id)) incomingById.set(model.id, mergeModel(incomingById.get(model.id), model))
				else { incomingById.set(model.id, model); incomingOrder.push(model.id) }
			}
			for (const id of incomingOrder) {
				const incoming = incomingById.get(id)
				const existingIndex = indexById.get(id)
				if (existingIndex === undefined) {
					indexById.set(id, items.length)
					items.push({ model: incoming, selected: defaultSelected !== false })
					continue
				}
				const previous = items[existingIndex]
				items[existingIndex] = { model: mergeModel(previous.model, incoming), selected: true }
			}
			return items
		}
		/** Checked models plus any IDs still waiting in the add draft, de-duplicated by id. */
		function selectedModelsOf(items, pendingDraft = '') {
			const selected = (Array.isArray(items) ? items : [])
				.filter((entry) => entry !== null && typeof entry === 'object' && entry.selected === true)
				.map((entry) => entry.model)
			return mergeModelLists(selected, manualModelsFromText(pendingDraft))
		}
		/** Compact context-window label: 128000/131072 → 128K, 262144 → 256K, 1000000 → 1M. */
		function formatContextK(value) {
			if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
			if (value >= 1_000_000) {
				const binaryM = value / 1_048_576
				if (Math.abs(binaryM * 2 - Math.round(binaryM * 2)) < 0.02) return `${Number(binaryM.toFixed(1))}M`
				return `${Number((value / 1_000_000).toFixed(1))}M`
			}
			const decimalK = value / 1000
			if (Math.abs(decimalK - Math.round(decimalK)) < 0.05) return `${Math.round(decimalK)}K`
			const binaryK = value / 1024
			if (Math.abs(binaryK - Math.round(binaryK)) < 0.05) return `${Math.round(binaryK)}K`
			return `${Math.round(decimalK)}K`
		}
		/** Normalize preset-supplied model IDs/objects so the checklist can preselect them. */
		function presetModelValues(values) {
			const models = []
			for (const value of Array.isArray(values) ? values : []) {
				if (typeof value === 'string') {
					const id = value.trim()
					if (id.length === 0) continue
					const model = discoveredModel({ id })
					if (model !== undefined) models.push(model)
				} else if (value !== null && typeof value === 'object') {
					const id = asString(value.id)
					if (id === undefined || id.trim().length === 0) continue
					const model = discoveredModel({ id: id.trim(), name: asString(value.name), contextWindow: value.contextWindow, maxTokens: value.maxTokens, inputModalities: value.input })
					if (model !== undefined) models.push(model)
				}
			}
			return models
		}
		/** One account row from stored settings, or `undefined` when it names no reference. */
		function normalizeAccount(raw) {
			if (raw === null || typeof raw !== 'object') return undefined
			const ref = asString(raw.ref)
			if (ref === undefined || ref.length === 0) return undefined
			return { id: asString(raw.id) ?? ref, label: asString(raw.label) ?? ref, ref }
		}
		/** One provider card from stored settings. Malformed entries degrade instead of throwing. */
		function normalizeProvider(raw) {
			if (raw === null || typeof raw !== 'object') return undefined
			const id = asString(raw.id)
			if (id === undefined || id.length === 0) return undefined
			const provider = { id, name: asString(raw.name) ?? id, catalog: raw.catalog === true, loadBalance: raw.loadBalance === true, accounts: [] }
			const api = asString(raw.api)
			if (api !== undefined && api.length > 0) provider.api = api
			const baseURL = asString(raw.baseURL)
			if (baseURL !== undefined && baseURL.length > 0) provider.baseURL = baseURL
			const models = normalizeModels(raw.models)
			if (models !== undefined) provider.models = models
			if (Array.isArray(raw.accounts)) provider.accounts = raw.accounts.map(normalizeAccount).filter((account) => account !== undefined)
			return provider
		}
		/** The pi-ai route table, as a plain dict. */
		function normalizeRoutes(value) {
			const routes = {}
			if (value === null || typeof value !== 'object' || Array.isArray(value)) return routes
			for (const [id, profile] of Object.entries(value)) {
				routes[id] = profile !== null && typeof profile === 'object' && !Array.isArray(profile) ? profile : {}
			}
			return routes
		}
		function normalizeFailover(raw) {
			const value = raw !== null && typeof raw === 'object' ? raw : {}
			return {
				enabled: value.enabled === true,
				codes: Array.isArray(value.codes) ? value.codes.filter((code) => typeof code === 'string') : [],
				maxHops: typeof value.maxHops === 'number' && Number.isFinite(value.maxHops) ? value.maxHops : undefined,
			}
		}
		/** Normalize the own-namespace compaction policy; malformed entries fall back safely. */
		function normalizeCompaction(raw) {
			const value = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
			const thresholdPercent = positiveInteger(value.thresholdPercent)
			const providerOverrides = Array.isArray(value.providerOverrides) ? value.providerOverrides : []
			const agentProviderOverrideEnabled = Array.isArray(value.agentProviderOverrideEnabled) ? value.agentProviderOverrideEnabled : []
			const agentProviderOverrides = Array.isArray(value.agentProviderOverrides) ? value.agentProviderOverrides : []
			return {
				configured: value.configured === true,
				thresholdPercent: thresholdPercent !== undefined && thresholdPercent <= 100 ? thresholdPercent : COMPACTION_DEFAULTS.thresholdPercent,
				providerOverrides: providerOverrides
					.filter((entry) => entry !== null && typeof entry === 'object'
						&& typeof entry.provider === 'string' && entry.provider.trim().length > 0
						&& positiveInteger(entry.thresholdPercent) !== undefined && positiveInteger(entry.thresholdPercent) <= 100)
					.slice(0, MAX_PROVIDER_OVERRIDES)
					.map((entry) => ({ provider: entry.provider.trim(), thresholdPercent: positiveInteger(entry.thresholdPercent) })),
				agentProviderOverrideEnabled: EXTERNAL_AGENT_COMPACTION
					.filter((definition) => agentProviderOverrideEnabled.includes(definition.id))
					.map((definition) => definition.id),
				agentProviderOverrides: agentProviderOverrides
					.filter((entry) => entry !== null && typeof entry === 'object'
						&& EXTERNAL_AGENT_COMPACTION.some((definition) => definition.id === entry.provider)
						&& entry.mode !== 'tokens'
						&& positiveInteger(entry.thresholdPercent) !== undefined && positiveInteger(entry.thresholdPercent) <= 100)
					.slice(0, EXTERNAL_AGENT_COMPACTION.length)
					.map((entry) => ({
						provider: entry.provider,
						thresholdPercent: positiveInteger(entry.thresholdPercent),
					})),
			}
		}
		/** Every distinct credential reference a provider list mentions. */
		function collectRefs(providers) {
			const seen = new Set()
			for (const provider of providers) for (const account of provider.accounts) if (!seen.has(account.ref)) seen.add(account.ref)
			return [...seen]
		}
		/** Whether a reference is still used by an account other than the one being changed. */
		function refUsedElsewhere(providers, ref, skipProviderIndex, skipAccountIndex) {
			return providers.some((provider, providerIndex) => provider.accounts.some((account, accountIndex) => account.ref === ref && !(providerIndex === skipProviderIndex && accountIndex === skipAccountIndex)))
		}
		/** Whether a credential reference currently resolves to a key. */
		function credentialConfigured(credentials, ref) {
			return credentials !== null && typeof credentials === 'object' && credentials[ref]?.configured === true
		}
		/** The route profile written when a page-created route has no `llm-pi-ai` entry yet. */
		function routeProfileFor(provider, ref) {
			const profile = { apiKeyEnv: ref }
			if (typeof provider?.name === 'string' && provider.name.length > 0) profile.displayName = provider.name
			if (provider.api !== undefined) profile.api = provider.api
			if (provider.baseURL !== undefined) profile.baseURL = provider.baseURL
			if (provider.models !== undefined) profile.models = provider.models.map(plainModel)
			return profile
		}
		/** A router route id for a new custom provider is unique across both namespaces. */
		function routeIdTaken(providers, routes, id) {
			return providers.some((provider) => provider.id === id) || Object.hasOwn(routes, id)
		}
		//#endregion

		//#region locales
		/** English strings (the key-set source of truth for this pair). */
		const en = {
			nav: 'Providers',
			title: 'Providers',
			intro: 'Manage the providers this profile can use, store one API key per account, and choose the account in use.',
			refresh: 'Refresh',
			refreshing: 'Refreshing…',
			loading: 'Loading…',
			loadFailed: 'Loading the provider settings failed',
			retry: 'Retry',
			readOnly: 'The settings document is read-only in this deployment.',
			namespaceMissing: 'This page needs the provider-accounts settings entry, which the Host half of this bundle declares. It is not mounted, so nothing can be read or written here yet.',
			saved: 'Saved',
			conflict: 'These settings were changed elsewhere. Please try again.',
			close: 'Close',
			cancel: 'Cancel',
			saving: 'Saving…',
			credentialConfigured: 'API key configured',
			credentialMissing: 'API key missing',
			activeAccount: 'Current',
			accountAvailable: 'Available',
			requestErrorQuota: 'Quota exhausted. Wait for the reset or switch accounts.',
			requestErrorRateLimit: 'Too many requests. Retry later or switch accounts.',
			requestErrorAuth: 'Credentials were rejected. Check the key or sign in again.',
			requestErrorMissing: 'Credentials are missing. Configure a valid key or switch accounts.',
			requestErrorUnknown: 'The request failed. Retry later or switch accounts.',
			switchAccount: 'Switch account',
			switchGroupLabel: 'Accounts of {provider}',
			switchHint: 'takes effect on the next model request',
			switchedTo: 'Switched to {account}.',
			switchFailed: 'Failed to switch accounts. Please try again.',
			activate: 'Use',
			test: 'Test',
			testing: 'Testing…',
			edit: 'Edit',
			remove: 'Delete',
			addAccount: 'Add account',
			addOAuthAccount: 'Sign in with OAuth',
			oauthAddDescription: 'Complete the official OAuth device sign-in to add an account to {provider}. No API key is stored.',
			oauthReauthDescription: 'Complete OAuth sign-in again to refresh this {provider} account credential.',
			addAccountTitle: 'Add an account',
			editAccountTitle: 'Edit the account',
			accountLabel: 'Account name',
			accountLabelPlaceholder: 'e.g. Personal, Team shared',
			accountKey: 'API key',
			accountKeyPlaceholder: 'Enter your API key',
			accountKeyKeep: 'Leave blank to keep the stored key',
			accountRef: 'Credential reference name',
			accountRefHint: 'Only letters, digits, and underscores; it must start with a letter or an underscore.',
			advanced: 'Advanced options',
			labelRequired: 'An account name is required.',
			refInvalid: 'The credential reference name must match [A-Za-z_][A-Za-z0-9_]*, like OPENCODE_GO_API_KEY.',
			refDuplicate: 'Another account of this provider already uses that reference name.',
			keyRequired: 'Enter the API key.',
			keyBlank: 'Enter the API key.',
			keyIllegalCharacters: 'This API key is not in a valid format. Please check it.',
			keyReveal: 'Show secret',
			keyHide: 'Hide secret',
			saveAccount: 'Save account',
			accountAdded: 'Account added.',
			accountSaved: 'Account saved.',
			removeAccountTitle: 'Delete this account?',
			removeAccountDescription: 'The account is removed from {provider}. Its saved key stays unless you also delete it.',
			removeAccountConfirm: 'Delete account',
			removeProvider: 'Delete provider',
			removeProviderTitle: 'Delete {provider}?',
			removeProviderDescription: 'Deleting {provider} removes its provider entry and its llm-pi-ai route, so its models stop being offered. Saved keys stay unless you also delete them.',
			removeProviderConfirm: 'Delete provider',
			providerRemoved: 'Provider deleted.',
			removeCredential: 'Also delete the saved keys',
			removeCredentialHint: 'A key still used by another account is kept.',
			testOk: 'Connected · {count} models available',
			testKeyOk: 'Key accepted · {count} models available',
			testKeyRejected: 'The provider rejected this key.',
			testUnverified: '(catalogue models only, key not verified)',
			testInactiveNote: 'This test used the current account’s key.',
			primaryAccountLabel: 'Primary account',
			accountLabelN: 'Account {n}',
			addProvider: 'Add provider',
			addProviderTitle: 'Add a provider',
			modeCatalog: 'Third-party providers',
			modeCustom: 'Custom model API',
			modeCustomAgent: 'Custom Agent (ACP)',
			addCatalogHint: 'Choose a provider from the built-in catalog to configure its credentials or official CLI.',
			addCustomHint: 'Connect a relay, self-hosted service, or another OpenAI / Anthropic compatible API. Enter its address, protocol, and models.',
			addCustomAgentHint: 'Launch any ACP-speaking CLI over stdio. Only the launch command is required; environment variables are optional.',
			customAgentName: 'Display name (optional)',
			customAgentNamePlaceholder: 'Optional (defaults to command name)',
			customAgentCommand: 'Launch command',
			customAgentCommandHint: 'A command name on PATH or an absolute path to an executable file.',
			customAgentCommandPlaceholder: 'my-agent or /absolute/path/to/my-agent',
			customAgentArgs: 'ACP launch arguments',
			customAgentArgsHint: 'Space-separated; single or double quotes keep arguments containing spaces together.',
			customAgentArgsPlaceholder: '--acp --stdio',
			customAgentEnv: 'Static environment variables',
			customAgentEnvHint: 'Set static variables for every launch. Names may contain letters, digits, and underscores, and cannot start with a digit.',
			customAgentEnvValuePlaceholder: 'Value',
			customAgentEnvRemove: 'Remove',
			customAgentEnvAdd: '+ Add variable',
			customAgentEnvEmpty: 'No environment variables yet.',
			customAgentEnvKey: 'Variable name',
			customAgentEnvValue: 'Value',
			customAgentEnvKeyRequired: 'Variable name cannot be empty',
			customAgentEnvKeyInvalid: 'Invalid environment variable name',
			customAgentEnvDuplicate: 'Duplicate environment variable name',
			customAgentTest: 'Test ACP handshake',
			customAgentTesting: 'Testing ACP handshake…',
			customAgentTestOk: 'Handshake succeeded: {agent} · {elapsedMs} ms',
			customAgentArgsInvalid: 'ACP launch arguments have an unclosed quote.',
			customAgentCommandRequired: 'Enter a launch command.',
			customAgentEdit: 'Edit ACP config',
			customAgentSave: 'Save',
			customAgentSaved: 'ACP configuration saved.',
			customAgentBadge: 'Custom ACP',
			customAgentManageAccounts: 'Manage accounts',
			customAgentAddAccount: 'Add account',
			customAgentAccountLabelPlaceholder: 'Account label (optional)',
			customAgentConfirm: 'Confirm',
			providerField: 'Provider',
			providerSelectPlaceholder: 'Choose a provider',
			providerGroupModels: 'Models',
			providerGroupAgents: 'Agents',
			providerName: 'Display name',
			providerNamePlaceholder: 'Shown in this list',
			chooseProviderHint: 'Pick a provider from the built-in pi-ai catalog. Its models come from the catalog itself.',
			presetSearch: 'Search providers',
			presetEmpty: 'No provider matches that search.',
			presetRequired: 'Choose a provider from the catalog.',
			presetEnvHint: 'Environment fallback: {env}',
			providerDuplicate: 'This provider is already on the page.',
			customId: 'Provider ID',
			customIdHint: 'A lowercase identifier that names this provider in requests and in the route table, like acme-gateway.',
			customIdPlaceholder: 'acme-gateway',
			customIdInvalid: 'Start with a lowercase letter; then lowercase letters, digits, and dashes.',
			customIdTaken: 'Another provider already uses this ID.',
			displayNameRequired: 'A provider name is required.',
			customApi: 'API protocol',
			customNeedsApi: 'Choose an API protocol.',
			baseUrl: 'API address',
			baseUrlPlaceholder: 'https://gateway.example/v1',
			protocolOpenAiCompletions: 'OpenAI Chat Completions',
			protocolOpenAiResponses: 'OpenAI Responses',
			protocolAnthropicMessages: 'Anthropic Messages',
			customNeedsBaseUrl: 'Enter the endpoint URL first.',
			grokTitle: 'Grok Build',
			grokAccount: 'Grok Build account',
			grokOauthExplain: 'Grok Build signs in with your xAI account (SuperGrok) — there is no API key. Finish the device sign-in, then save.',
			grokLoginRequired: 'Finish the sign-in first.',
			grokOauthTag: 'OAuth',
			grokLogin: 'Sign in',
			grokRelogin: 'Sign in again',
			grokLogout: 'Sign out',
			grokWaiting: 'Waiting for the browser to finish signing in…',
			grokWaitingShort: 'Waiting…',
			grokSignedOut: 'Not signed in. Signing in uses your xAI account (SuperGrok), not API credits.',
			grokSignedIn: 'Signed in as {account}.',
			grokLoginFailed: 'Sign-in failed.',
			grokCodeExpired: 'The device code expired; start again.',
			grokOpenLink: 'Reopen sign-in page',
			grokQuota: 'Monthly quota',
			grokProbe: 'Test connection',
			grokProbing: 'Testing…',
			grokProbeOk: 'Works: {model} · {count} models · reply “{sample}”',
			grokProbeFailed: 'Failed at {stage}: {error}',
			grokUnavailable: 'The Host does not offer the Grok Build routes in this version.',
			chatgptTitle: 'ChatGPT',
			chatgptAccount: 'ChatGPT account',
			chatgptOauthExplain: 'ChatGPT signs in with your subscription through OpenAI device authorization — no API key or API credits are used. Enable Device code authentication for Codex in ChatGPT Settings → Security, finish sign-in, then save.',
			chatgptLoginRequired: 'Finish the ChatGPT sign-in first.',
			chatgptSignedOut: 'Not signed in. Signing in uses your ChatGPT subscription, not an OpenAI API key.',
			chatgptSignedIn: 'Signed in as {account}.',
			chatgptLoginFailed: 'Sign-in failed.',
			chatgptUnavailable: 'The Host does not offer the ChatGPT subscription routes in this version.',
			chatgptNativeHint: 'Served by the plugin\'s built-in adapter through ChatGPT subscription OAuth. Add account starts OAuth device sign-in and stores a separate token bundle for every account; API keys and llm-pi-ai routes are not used here.',
			geminiAccount: 'Gemini account',
			geminiOauthExplain: 'Important: Google now rejects this OAuth client for individual Google AI Plan accounts. Use this sign-in only with an organization or Google Workspace account that has an eligible Code Assist Standard/Enterprise license and project; for a personal Google account, remove this provider and use the Google API key preset instead. Eligible users: open the Google page and approve access. Google may say “Enter the following verification code in Google AI Plan or the Gemini CLI” and show a string. Paste that string into this DSH dialog and choose Complete sign-in; no separate Google AI Plan or Gemini CLI installation is needed.',
			geminiLoginRequired: 'Finish the Gemini sign-in first.',
			geminiSignedOut: 'Not signed in. Signing in uses your Google account for Google AI Plan, not a Gemini API key.',
			geminiSignedIn: 'Signed in as {account}.',
			geminiLoginFailed: 'Gemini sign-in failed.',
			geminiOpenLink: 'Reopen Google sign-in page',
			geminiCodeLabel: 'Google verification code (authorization code)',
			geminiCodePlaceholder: 'Paste the verification code shown by Google',
			geminiWaiting: 'Google may call this a “verification code” or “authorization code”. Paste the string shown on the Google page here; this DSH dialog completes the exchange.',
			geminiComplete: 'Complete sign-in',
			geminiCompleting: 'Completing sign-in…',
			geminiNativeHint: 'Served by the plugin\'s built-in Gemini adapter through Google OAuth and Google AI Plan. Google rejects this OAuth client for individual accounts; it requires an eligible organization Code Assist license and project. Personal Google accounts should use the separate Google API key preset. Each saved account has its own token bundle; API keys and llm-pi-ai routes are not used here.',
			antigravityTitle: 'Antigravity subscription · official agy ACP',
			antigravityIntro: 'Built into this plugin as a native main-model backend. The official Antigravity CLI owns Google sign-in and subscription requests; DSH keeps the main agent loop, tools and approvals. This route does not reuse the retired Google AI Plan OAuth.',
			antigravityChecking: 'Checking the official Antigravity CLI…',
			antigravityRefresh: 'Check subscription',
			antigravityInstallLink: 'Installation guide',
			antigravityInstalledVersion: 'Official agy {version} detected.',
			antigravityNotInstalled: 'Official agy was not detected. Install Antigravity CLI, then refresh this card and reload the plugin.',
			antigravitySignedOut: 'No Antigravity subscription session is active. Run `agy acp --login` in a terminal, finish Google sign-in, then check this card again.',
			antigravitySignedIn: 'Subscription ready: {tier} · {count} model families. Select Antigravity in the main model picker; tool calls return to DSH through its authenticated loopback MCP bridge.',
			antigravityUnavailable: 'The subscription check did not return models: {error}',
			unknownError: 'Unknown error',
			customBaseUrlInvalid: 'Enter a valid HTTP or HTTPS URL.',
			customNeedsModels: 'Enter at least one model ID, or use Discover models first.',
			discover: 'Discover models',
			discovering: 'Asking the endpoint…',
			discoverEmptyOptional: 'The endpoint listed no models. You can still save by entering model IDs below.',
			probeFailedOptional: 'Probe failed: {error}. Probing is optional; enter model IDs below and save anyway.',
			modelsFound: 'Models found: {count}',
			modelsReady: 'Models to save: {count}',
			modelsSectionTitle: 'Models',
			manualModels: 'Model IDs',
			manualModelsHint: 'Tick the models to save, or remove a row with ×. Add model IDs below with Enter or the Add button; several IDs can be separated by commas, spaces, or new lines. Discovery adds the models it finds to this list. You can skip probing and even leave it empty to save the provider and key now; add models later from its card.',
			manualModelsPlaceholder: 'e.g. gpt-4.1-mini',
			addModelAction: 'Add',
			modelAddPlaceholder: 'Add a model ID, or paste several separated by commas',
			modelAddInputLabel: 'Model ID to add',
			modelListEmpty: 'No models yet. Click "Discover models" to fetch them automatically, or add model IDs below (you can also save empty for now).',
			modelSearchPlaceholder: 'Search models',
			modelSelectAll: 'Select all',
			modelDeselectAll: 'Deselect all',
			modelClearAll: 'Clear',
			modelNoMatch: 'No models match your search.',
			modelRemoveAria: 'Remove model {model}',
			catalogTag: 'Catalog',
			createProvider: 'Add provider',
			creating: 'Adding…',
			providerAdded: '{provider} added.',
			emptyTitle: 'No provider is configured yet',
			emptyDescription: 'Add a provider from the catalog or by endpoint, then store one API key per account. A provider whose keys are missing still shows up here so you can fix it.',
			importTitle: 'Import existing providers',
			importDescription: 'These routes are already configured in llm-pi-ai. Importing copies them into this page; only the provider list is written, so their keys and routes stay as they are.',
			importAction: 'Import detected providers',
			importing: 'Importing…',
			importAccountLabel: 'Primary account',
			importRefSet: 'Key reference {ref}',
			importRefUnset: 'No key reference',
			importEmpty: 'Nothing detected to import.',
			importDone: 'Imported {count} providers.',
			failoverTitle: 'Automatic account failover',
			failoverHint: 'When a request fails because the account cannot serve it — quota exhausted, key rejected, or credential missing — the next account is used instead. The account in use is the one whose key the route points at.',
			failoverCodes: 'Failing codes:',
			failoverNoCodes: 'No failing codes are configured.',
			failoverHops: 'At most {hops} account switches per request.',
			failoverSaved: 'Failover setting saved.',
			testFailedLoad: 'Test failed',
			noAccounts: 'No account yet. Add one to store its key.',
			providerRouteMissing: 'This provider has no llm-pi-ai route yet, so models are not offered until an account is used.',
			createRoute: 'Create route',
			providerNeedsModels: 'No model IDs are configured yet. The provider and its API key are saved, but it has no active llm-pi-ai route. Add model IDs here when you are ready.',
			editModels: 'Edit models',
			editModelsTitle: 'Edit models for {provider}',
			editModelsDescription: 'Tick the models to save, or remove rows with ×; add model IDs below with Enter or the Add button (several IDs can be separated by commas, spaces, or new lines). Saving at least one checked model creates or updates the provider route. Saving an empty list removes the live route but keeps the provider, accounts and keys.',
			editProviderTitle: 'Edit {provider}',
			editProviderAction: 'Edit',
			editProviderOauthDescription: 'Change the display name shown in this list. Sign-in and routing stay unchanged.',
			editProviderCatalogDescription: 'Edit the display name and endpoint override. The provider keeps using its built-in catalog until you discover or add models to override it.',
			editProviderDefaultBaseUrl: 'Leave empty to use the default endpoint',
			modelCatalogInUse: 'Using built-in catalog',
			modelCatalogEmptyHint: 'Using the built-in model catalog. Discover models or add one below to override it.',
			restoreBuiltinCatalog: 'Restore built-in catalog',
			removeProviderAction: 'Remove provider',
			saveModels: 'Save models',
			modelsSaved: 'Models for {provider} saved. The route is active.',
			modelsSavedInactive: 'Saved {provider} without models. The provider and key are kept; no route is active.',
			providerSavedInactive: '{provider} added without models. The provider and key are saved; add model IDs from its card when ready.',
			providerCardModels: 'Models',
			presetHuaweiMaasHint: 'Huawei Cloud MaaS. API keys are region-bound and can take a few minutes to activate. International site endpoint: https://api-ap-southeast-1.modelarts-maas.com/openai/v1. Probing is optional; edit the endpoint and model IDs as needed.',
			presetWorkbuddyHint: 'WorkBuddy has no public API: run the workbuddy2api gateway locally and paste a key created in its /admin panel.',
			declaredEndpoint: 'This preset declares its own endpoint: {url}',
			declaredEndpointHint: 'Edit this to match the console region and API Key. The endpoint must include /openai/v1.',
			declaredNeedsModels: 'Enter at least one model ID, or discover models first.',
			discoverFound: '{count} models found',
			nativeProviderHint: 'Served by the plugin\'s built-in adapter (OAuth). Add account starts OAuth device sign-in and stores a separate token bundle for every account; API keys and llm-pi-ai routes are not used here.',
			usageNav: 'Usage & balance',
			usageLine: 'Today {tokens} · {requests} req · {failures} fail',
			usageTokens: 'Total tokens today: {tokens}',
			usageTokensInput: 'Input tokens today: {tokens}',
			usageTokensOutput: 'Output tokens today: {tokens}',
			usageRequests: 'Requests today: {requests}',
			usageFailures: 'Failures today: {failures}',
			usageWindowLabel: 'Usage time window',
			usageWindowToday: 'Today',
			usageWindow7d: '7d',
			usageWindowAll: 'All',
			usageTokens7d: 'Total tokens in the last 7 days: {tokens}',
			usageTokensInput7d: 'Input tokens in the last 7 days: {tokens}',
			usageTokensOutput7d: 'Output tokens in the last 7 days: {tokens}',
			usageRequests7d: 'Requests in the last 7 days: {requests}',
			usageFailures7d: 'Failures in the last 7 days: {failures}',
			usageTokensAll: 'All-time total tokens: {tokens}',
			usageTokensInputAll: 'All-time input tokens: {tokens}',
			usageTokensOutputAll: 'All-time output tokens: {tokens}',
			usageRequestsAll: 'All-time requests: {requests}',
			usageFailuresAll: 'All-time failures: {failures}',
			sparkLabel: 'Daily tokens, last 14 days · {tokens}',
			updatedAt: 'Updated {time}',
			never: 'never',
			justNow: 'just now',
			minutesAgo: '{n} min ago',
			hoursAgo: '{n} h ago',
			daysAgo: '{n} d ago',
			untilMinutes: '{n} min',
			untilHours: '{n} h',
			untilDays: '{n} d',
			refreshBalances: 'Refresh balances',
			refreshingBalances: 'Refreshing balances…',
			balanceRefreshOk: 'Provider balances refreshed.',
			balanceRefreshOkWithErrors: 'Balances refreshed, but a provider reported an error · {message}',
			balanceRefreshFailed: 'Refreshing balances failed · {message}',
			balanceRefreshUnsupported: 'This Host version does not provide the balance service.',
			usageUnsupported: 'This Host version does not provide the usage service, so usage and balance cannot be shown here. Update the Host half of this bundle to enable it.',
			usageUnavailable: 'Usage unavailable',
			usageHttpError: 'The usage service answered HTTP {status}.',
			usageNetworkError: 'Could not reach the usage service ({message}).',
			usageInvalidBody: 'The usage service answered with something that is not JSON.',
			balanceUnavailable: 'Balance unavailable',
			balanceFieldBalance: 'Balance',
			balanceFieldGranted: 'Granted',
			balanceFieldToppedUp: 'Topped up',
			balanceFieldStatus: 'Status',
			balanceFieldKeyName: 'Key name',
			balanceFieldModelCount: 'Models',
			balanceFieldCreated: 'Key created',
			balanceFieldPlan: 'Plan',
			noQuotaApi: 'No quota API',
			noQuotaApiHint: 'This provider publishes no usage or balance endpoint; only the local accounting below is available.',
			balanceFieldRolling: '5-hour usage',
			balanceFieldWeekly: 'Weekly usage',
			balanceFieldMonthly: 'Monthly usage',
			balanceFieldRollingReset: '5-hour resets',
			balanceFieldWeeklyReset: 'Weekly resets',
			balanceFieldMonthlyReset: 'Monthly resets',
			balanceFieldRollingStatus: '5-hour status',
			balanceFieldWeeklyStatus: 'Weekly status',
			balanceFieldMonthlyStatus: 'Monthly status',
			balanceFieldFiveHourSpend: '5-hour spend',
			balanceFieldWeeklySpend: 'Weekly spend',
			balanceFieldMonthlySpend: 'Monthly spend',
			balanceFieldUsed: 'Used',
			balanceFieldLimit: 'Limit',
			balanceFieldRemaining: 'Remaining',
			balanceFieldResetAt: 'Resets at',
			balanceFieldExpiresAt: 'Expires at',
			gaugeFiveHour: '5-hour',
			gaugeWeekly: 'Weekly',
			gaugeMonthly: 'Monthly',
			gaugeCredits: 'Credits',
			gaugeGoogleGeminiWeekly: 'Gemini · Weekly',
			gaugeGoogleGeminiFiveHour: 'Gemini · 5-hour',
			gaugeGoogleThirdPartyWeekly: 'Claude/GPT · Weekly',
			gaugeGoogleThirdPartyFiveHour: 'Claude/GPT · 5-hour',
			gaugeResetsIn: 'resets in {when}',
			gaugeResetsDue: 'reset due',
			gaugeRateLimited: 'Rate limited',
			gaugeGroupLabel: 'Quota · {account}',
			balanceChip: 'Prepaid balance',
			usageNoAccounts: 'No account data for this provider.',
			usageEmptyDescription: 'Usage is counted only for the providers managed on the "Providers" page. Requests made before this plugin was installed are not counted.',
			agentProvidersTitle: 'Agent providers',
			agentProvidersHint: 'External agents use the official CLI as their execution backend. They are separate from model routes and do not appear in the model picker.',
			addAgentProvider: 'Add Agent provider',
			agentProviderClose: 'Close',
			agentProviderGrokDescription: 'Official Grok Build CLI · one-shot delegated task',
			agentProviderAdded: 'Added',
			agentProviderCatalogNote: 'Bundled with this plugin. Enable provider-agents and tool-provider-agents-grok together in the plugin components list.',
			agentProviderLoading: 'Checking Agent Provider status…',
			agentProviderUnavailable: 'The provider-agents Host component is not active. Enable both Agent rows in the plugin components list.',
			agentProviderReady: 'Registered · official CLI found · login file detected',
			agentProviderNoAuth: 'Registered · official CLI found · login file not detected; check the official CLI login',
			agentProviderNoCli: 'Registered · official CLI executable not found',
			agentProviderInactive: 'Host component loaded · Agent backend is disabled in its configuration',
			agentProviderTest: 'Test Grok Build',
			agentProviderTesting: 'Testing Grok Build…',
			agentProviderTestOk: 'Completed in {ms} ms: {text}',
			agentProviderTestFailed: 'Check failed: {error}',
			compactionTitle: 'Automatic compaction thresholds',
			compactionHint: 'Set the global trigger percentage of the model context window. Override it for any native provider in the list below; disabled rows inherit the global rule. External Agent Providers use their own default threshold unless their separate override switch is on. Every threshold is a percentage; fixed token budgets and per-model overrides are not supported.',
			compactionPercent: 'Global trigger ratio',
			compactionPercentHint: '1–100%, default 80%. Lower values trigger compaction sooner and also reduce the retained history tail.',
			compactionErrorPercent: 'The percentage must be an integer from 1 to 100.',
			compactionProviderOverrides: 'Provider thresholds',
			compactionProviderOverridesHint: 'Native DSH providers use their custom percentage or inherit the global rule. External Agent Providers default to their own threshold; turning on their override switch sends the custom or global percentage when a new session or resumed process starts.',
			compactionProviderUse: 'Custom threshold for {provider}',
			compactionAgentOverrideUse: 'Override {provider}\'s default threshold',
			compactionAgentProviderUse: 'Use a provider-specific percentage instead of the global value',
			compactionAgentVendorDefault: 'Using {provider}\'s own default threshold. Neither the global nor the provider-specific percentage is sent while this switch is off.',
			compactionAgentOverrideTiming: 'Takes effect when this external Agent starts a new session or launches a resumed process. An already-running process keeps its previous environment until it restarts.',
			compactionProviderInherit: 'Following the global rule ({value}).',
			compactionProviderPercentLabel: '{provider} trigger ratio',
			compactionProviderPercentHint: '1–100%. Applies to the whole provider, not to individual models.',
			compactionProviderErrorPercent: 'The provider percentage must be an integer from 1 to 100.',
			compactionErrorDuplicateProvider: 'Each provider may appear only once.',
			compactionErrorMaxProviders: 'At most 64 provider overrides are allowed.',
			compactionCatalogFailed: 'The provider catalog is unavailable: {message}',
			compactionCatalogEmpty: 'No additional providers are listed in the catalog.',
			compactionSave: 'Save threshold settings',
			compactionSaving: 'Saving…',
			compactionReset: 'Restore defaults',
			compactionSaved: 'Compaction percentages saved. Native checks use them from the next pressure check; external Agents at their next launch.',
			compactionAgentGoogle: 'Antigravity',
			compactionAgentGrok: 'Grok Build',
			compactionInvalid: 'Fix the highlighted fields before saving.',
			compactionUnsaved: 'Unsaved changes',
			compactionPercentValue: '{n}%',
			compactionCapacityChecking: 'Checking model limits…',
			compactionCapacityDetected: 'Detected limits: {window} context window · {output} output reserve · {capacity} usable input.',
			compactionCapacityClamped: 'Budget {requested} exceeds usable input capacity; the effective trigger is clamped to {effective}.',
			compactionCapacityUnknown: 'Model limits were not detected: {message}. Saving remains available.',
			compactionCapacityUnavailable: 'provider metadata unavailable',
			detailsTokensToday: 'Total tokens',
			detailsInputToday: 'Input tokens',
			detailsOutputToday: 'Output tokens',
			detailsCacheRead: 'Cache read',
			detailsCacheWrite: 'Cache write',
			detailsUncachedInput: 'Uncached input',
			detailsRequestsToday: 'Requests',
			detailsFailuresToday: 'Failures',
			detailsModelRow: '{tokens} · {requests} req',
			detailsOtherModels: 'Other models ({count})',
			accountStatusReady: 'Account configured',
			accountStatusMissing: 'Account not configured',
			accountCardSignedIn: 'Signed in',
			accountCardSignedOut: 'Not signed in',
			accountCardManage: 'Use the buttons on the provider card to sign in, switch, test, edit or remove this account.',
			providerStatusNoAccount: 'No active account',
			providerKindCatalog: 'Catalog provider',
			providerKindCustom: 'Custom endpoint',
			providerKindOAuth: 'Built-in OAuth adapter',
			providerCardAccounts: 'Accounts',
			providerCardKind: 'Provider type',
			providerCardActive: 'Active account',
			providerCardManage: 'Use the buttons on this card to add or sign in an account, test, edit or remove the provider.',
		}
		/** Simplified Chinese strings (same keys as {@link en}). */
		const zh = {
			nav: '提供商',
			title: '提供商',
			intro: '管理此配置可使用的提供商，为每个账号保存一个 API 密钥，并选择当前使用的账号。',
			refresh: '刷新',
			refreshing: '刷新中…',
			loading: '载入中…',
			loadFailed: '加载提供商设置失败',
			retry: '重试',
			readOnly: '当前部署的设置文档为只读。',
			namespaceMissing: '本页依赖 provider-accounts 设置项（由本插件包的 Host 半声明）。该设置项未挂载，因此暂时无法读取或写入。',
			saved: '已保存',
			conflict: '设置已在别处被修改，请重试。',
			close: '关闭',
			cancel: '取消',
			saving: '保存中…',
			credentialConfigured: 'API 密钥已配置',
			credentialMissing: 'API 密钥缺失',
			activeAccount: '当前',
			accountAvailable: '可用',
			requestErrorQuota: '额度已用尽，请等待重置或切换账号。',
			requestErrorRateLimit: '请求过于频繁，请稍后重试或切换账号。',
			requestErrorAuth: '凭据被拒绝，请检查密钥或重新登录。',
			requestErrorMissing: '缺少凭据，请配置有效密钥或切换账号。',
			requestErrorUnknown: '请求失败，请稍后重试或切换账号。',
			switchAccount: '切换账号',
			switchGroupLabel: '{provider} 的账号',
			switchHint: '下一次模型请求生效',
			switchedTo: '已切换到 {account}。',
			switchFailed: '切换账号失败，请重试。',
			activate: '使用',
			test: '测试',
			testing: '测试中…',
			edit: '编辑',
			remove: '删除',
			addAccount: '添加账号',
			addOAuthAccount: '使用 OAuth 登录',
			oauthAddDescription: '完成 {provider} 官方 OAuth 设备码登录以添加账号；不保存 API Key。',
			oauthReauthDescription: '重新完成 {provider} 的 OAuth 登录以刷新该账号凭据。',
			addAccountTitle: '添加账号',
			editAccountTitle: '编辑账号',
			accountLabel: '账号名称',
			accountLabelPlaceholder: '例如：个人、团队共用',
			accountKey: 'API 密钥',
			accountKeyPlaceholder: '输入 API 密钥',
			accountKeyKeep: '留空则保持已存储的密钥',
			accountRef: '凭据引用名',
			accountRefHint: '只能包含字母、数字和下划线，且需以字母或下划线开头。',
			advanced: '高级选项',
			labelRequired: '账号名称不能为空。',
			refInvalid: '凭据引用名需匹配 [A-Za-z_][A-Za-z0-9_]*，例如 OPENCODE_GO_API_KEY。',
			refDuplicate: '该提供商的另一个账号已使用这个引用名。',
			keyRequired: '请输入 API 密钥。',
			keyBlank: '请输入 API 密钥。',
			keyIllegalCharacters: '该 API 密钥格式错误，请检查。',
			keyReveal: '显示密钥',
			keyHide: '隐藏密钥',
			saveAccount: '保存账号',
			accountAdded: '账号已添加。',
			accountSaved: '账号已保存。',
			removeAccountTitle: '删除这个账号？',
			removeAccountDescription: '该账号将从 {provider} 中移除；除非同时删除密钥，否则已保存的密钥会保留。',
			removeAccountConfirm: '删除账号',
			removeProvider: '删除提供商',
			removeProviderTitle: '删除 {provider}？',
			removeProviderDescription: '删除 {provider} 会移除其提供商条目和 llm-pi-ai 路由，其模型将不再可用。除非同时删除密钥，否则已保存的密钥会保留。',
			removeProviderConfirm: '删除提供商',
			providerRemoved: '提供商已删除。',
			removeCredential: '同时删除已保存的密钥',
			removeCredentialHint: '仍被其他账号使用的密钥会保留。',
			testOk: '连接正常 · 可用模型 {count} 个',
			testKeyOk: '密钥有效 · 可用模型 {count} 个',
			testKeyRejected: '提供商拒绝了这个密钥。',
			testUnverified: '（以上为目录模型，未验证密钥）',
			testInactiveNote: '本次测试使用的是当前账号的密钥。',
			primaryAccountLabel: '主账号',
			accountLabelN: '账号 {n}',
			addProvider: '添加提供商',
			addProviderTitle: '添加提供商',
			modeCatalog: '第三方提供商',
			modeCustom: '自定义模型 API',
			modeCustomAgent: '自定义 Agent（ACP）',
			addCatalogHint: '从内置目录中选择提供商，配置凭据或官方 CLI 后即可使用。',
			addCustomHint: '连接中转站、自部署服务或其他兼容 OpenAI / Anthropic 协议的接口，需填写 API 地址、协议和模型。',
			addCustomAgentHint: '通过标准输入输出启动任意支持 ACP 的 CLI。只有启动命令必填，环境变量可选。',
			customAgentName: '显示名称（可选）',
			customAgentNamePlaceholder: '可选（留空默认使用命令名）',
			customAgentCommand: '启动命令',
			customAgentCommandHint: 'PATH 中的命令名，或可执行文件的绝对路径。',
			customAgentCommandPlaceholder: 'my-agent 或 /可执行文件/绝对路径',
			customAgentArgs: 'ACP 启动参数',
			customAgentArgsHint: '空格分词，支持用单引号或双引号包裹含空格的参数。',
			customAgentArgsPlaceholder: '--acp --stdio',
			customAgentEnv: '静态环境变量',
			customAgentEnvHint: '为每次启动设置静态变量。变量名只能包含字母、数字和下划线，且不能以数字开头。',
			customAgentEnvValuePlaceholder: '变量值',
			customAgentEnvRemove: '删除',
			customAgentEnvAdd: '＋ 添加环境变量',
			customAgentEnvEmpty: '暂未添加环境变量。',
			customAgentEnvKey: '变量名',
			customAgentEnvValue: '变量值',
			customAgentEnvKeyRequired: '变量名不能为空',
			customAgentEnvKeyInvalid: '非法环境变量名',
			customAgentEnvDuplicate: '环境变量名重复',
			customAgentTest: '测试 ACP 握手',
			customAgentTesting: '正在测试 ACP 握手…',
			customAgentTestOk: '握手成功：{agent} · {elapsedMs} ms',
			customAgentArgsInvalid: 'ACP 启动参数格式错误：存在未闭合的引号。',
			customAgentCommandRequired: '请填写启动命令。',
			customAgentEdit: '编辑 ACP 配置',
			customAgentSave: '保存',
			customAgentSaved: 'ACP 配置已保存。',
			customAgentBadge: '自定义 ACP',
			customAgentManageAccounts: '管理账号',
			customAgentAddAccount: '添加账号',
			customAgentAccountLabelPlaceholder: '账号备注（可选）',
			customAgentConfirm: '确认',
			providerField: '提供商',
			providerSelectPlaceholder: '选择一个提供商',
			providerGroupModels: '模型',
			providerGroupAgents: '智能体',
			providerName: '显示名称',
			providerNamePlaceholder: '在此列表中显示',
			chooseProviderHint: '从内置 pi-ai 目录中选择提供商，其模型来自目录本身。',
			presetSearch: '搜索提供商',
			presetEmpty: '没有匹配的提供商。',
			presetRequired: '请从目录中选择一个提供商。',
			presetEnvHint: '环境变量后备：{env}',
			providerDuplicate: '该提供商已在页面中。',
			customId: '提供商 ID',
			customIdHint: '以小写字母开头的标识，在请求和路由表中唯一标识该提供商，例如 acme-gateway。',
			customIdPlaceholder: 'acme-gateway',
			customIdInvalid: '需以小写字母开头，之后可用小写字母、数字和短横线。',
			customIdTaken: '已有提供商使用了这个 ID。',
			displayNameRequired: '提供商名称不能为空。',
			customApi: 'API 协议',
			customNeedsApi: '请选择 API 协议。',
			baseUrl: 'API 地址',
			baseUrlPlaceholder: 'https://gateway.example/v1',
			protocolOpenAiCompletions: 'OpenAI Chat Completions',
			protocolOpenAiResponses: 'OpenAI Responses',
			protocolAnthropicMessages: 'Anthropic Messages',
			customNeedsBaseUrl: '请先填写端点地址。',
			grokTitle: 'Grok Build',
			grokAccount: 'Grok Build 账号',
			grokOauthExplain: 'Grok Build 用你的 xAI 账号（SuperGrok）登录，不用 API 密钥。完成设备码登录后再保存。',
			grokLoginRequired: '请先完成登录。',
			grokOauthTag: 'OAuth',
			grokLogin: '登录',
			grokRelogin: '重新登录',
			grokLogout: '退出登录',
			grokWaiting: '等待浏览器完成登录…',
			grokWaitingShort: '等待中…',
			grokSignedOut: '未登录。登录使用你的 xAI 账号（SuperGrok），不消耗 API credits。',
			grokSignedIn: '已登录：{account}。',
			grokLoginFailed: '登录失败。',
			grokCodeExpired: '设备码已过期，请重新开始。',
			grokOpenLink: '未弹出？重新打开',
			grokQuota: '月度配额',
			grokProbe: '测试连接',
			grokProbing: '测试中…',
			grokProbeOk: '通了：{model} · 共 {count} 个模型 · 回复“{sample}”',
			grokProbeFailed: '失败（{stage}）：{error}',
			grokUnavailable: '当前版本 Host 未提供 Grok Build 路由。',
			chatgptTitle: 'ChatGPT',
			chatgptAccount: 'ChatGPT 账号',
			chatgptOauthExplain: 'ChatGPT 使用订阅账号通过 OpenAI 设备码授权登录，不用 API Key，也不消耗 API credits。请先在 ChatGPT 设置 → 安全 中启用“Codex 的设备码认证”，完成登录后再保存。',
			chatgptLoginRequired: '请先完成 ChatGPT 登录。',
			chatgptSignedOut: '未登录。登录使用你的 ChatGPT 订阅账号，不使用 OpenAI API Key。',
			chatgptSignedIn: '已登录：{account}。',
			chatgptLoginFailed: '登录失败。',
			chatgptUnavailable: '当前版本 Host 未提供 ChatGPT 订阅路由。',
			chatgptNativeHint: '该提供商由插件内置适配器通过 ChatGPT 订阅 OAuth 提供。点击“添加账号”会启动 OAuth 设备码登录，每个账号保存独立 token bundle；这里不使用 API Key 或 llm-pi-ai 路由。',
			geminiAccount: 'Gemini 账号',
			geminiOauthExplain: '重要：Google 现已拒绝个人 Google AI Plan 账号使用此 OAuth 客户端。本登录仅适用于拥有受支持的 Code Assist Standard/Enterprise 许可和项目的组织或 Google Workspace 账号；个人 Google 账号请删除此提供商，改用 Google API Key 预设。符合条件的用户：打开 Google 登录页并同意授权。Google 可能提示“在 Google AI Plan 或 Gemini CLI 中输入以下验证码”并显示一串字符，请把这串字符粘贴到本 DSH 对话框并点击“完成登录”，不需要另外安装 Google AI Plan 或 Gemini CLI。',
			geminiLoginRequired: '请先完成 Gemini 登录。',
			geminiSignedOut: '未登录。登录使用你的 Google 账号访问 Google AI Plan，不使用 Gemini API Key。',
			geminiSignedIn: '已登录：{account}。',
			geminiLoginFailed: 'Gemini 登录失败。',
			geminiOpenLink: '未弹出？重新打开',
			geminiCodeLabel: 'Google 验证码（授权码）',
			geminiCodePlaceholder: '粘贴 Google 显示的验证码',
			geminiWaiting: 'Google 可能把这一步叫作“验证码”或“授权码”。请把 Google 页面显示的那串字符粘贴到这里，由本 DSH 对话框完成交换。',
			geminiComplete: '完成登录',
			geminiCompleting: '正在完成登录…',
			geminiNativeHint: '该提供商由插件内置 Gemini 适配器通过 Google OAuth 和 Google AI Plan 提供。Google 已拒绝个人账号使用此 OAuth 客户端；这里需要受支持的组织 Code Assist 许可及项目。个人 Google 账号请使用单独的 Google API Key 预设。每个账号保存独立 token bundle；这里不使用 API Key 或 llm-pi-ai 路由。',
			antigravityTitle: 'Antigravity 订阅 · 官方 agy ACP',
			antigravityIntro: '已内置于本插件，作为原生主模型后端。Google 登录与订阅请求由官方 Antigravity CLI 负责；DSH 保留主 Agent Loop、工具与审批。这条通道不复用已停用的 Google AI Plan OAuth。',
			antigravityChecking: '正在检查官方 Antigravity CLI…',
			antigravityRefresh: '检查订阅',
			antigravityInstallLink: '安装文档',
			antigravityInstalledVersion: '已检测到官方 agy {version}。',
			antigravityNotInstalled: '未检测到官方 agy。请先安装 Antigravity CLI，然后刷新此卡片并重新加载插件。',
			antigravitySignedOut: '当前没有生效的 Antigravity 订阅会话。请在终端运行 `agy acp --login` 并完成 Google 登录，再回来检查。',
			antigravitySignedIn: '订阅已就绪：{tier} · {count} 个模型族。可在主模型选择器中选 Antigravity；工具调用经带鉴权的本机回环 MCP 桥交回 DSH 执行。',
			antigravityUnavailable: '订阅检查未返回模型：{error}',
			unknownError: '未知错误',
			customBaseUrlInvalid: '请输入有效的 HTTP 或 HTTPS 地址。',
			customNeedsModels: '请至少填写一个模型 ID，或先探测模型。',
			discover: '探测模型',
			discovering: '正在询问端点…',
			discoverEmptyOptional: '探测未返回模型。仍可填写下方模型 ID 后直接保存。',
			probeFailedOptional: '探测失败：{error}。探测是可选项，可填写下方模型 ID 后直接保存。',
			modelsFound: '已探测到 {count} 个模型',
			modelsReady: '将保存 {count} 个模型',
			modelsSectionTitle: '模型',
			manualModels: '模型 ID',
			manualModelsHint: '勾选要保存的模型，点 × 可移除行。可在下方输入模型 ID 后按回车或点「添加」；也可一次输入或粘贴多个 ID，用逗号、空格或换行分隔。探测成功会把发现的模型加入此列表；也可以完全不探测，甚至留空先保存提供商和密钥，稍后在卡片上填写模型 ID。',
			manualModelsPlaceholder: '例如 gpt-4.1-mini',
			addModelAction: '添加',
			modelAddPlaceholder: '输入模型 ID，多个可用逗号或空格分隔',
			modelAddInputLabel: '要添加的模型 ID',
			modelListEmpty: '暂无模型。可点击「探测模型」自动获取，或在下方手动添加模型 ID（也可以先留空保存）。',
			modelSearchPlaceholder: '搜索模型',
			modelSelectAll: '全选',
			modelDeselectAll: '取消全选',
			modelClearAll: '清空',
			modelNoMatch: '没有匹配的模型',
			modelRemoveAria: '移除模型 {model}',
			catalogTag: '目录',
			createProvider: '添加提供商',
			creating: '添加中…',
			providerAdded: '已添加 {provider}。',
			emptyTitle: '尚未配置任何提供商',
			emptyDescription: '可以从目录或端点添加提供商，然后为每个账号保存一个 API 密钥。缺少密钥的提供商也会显示在此页，便于修正。',
			importTitle: '导入现有提供商',
			importDescription: '以下路由已在 llm-pi-ai 中配置。导入会把它们复制到本页；只写入提供商列表，密钥与路由保持原样。',
			importAction: '导入检测到的提供商',
			importing: '导入中…',
			importAccountLabel: '主账号',
			importRefSet: '密钥引用 {ref}',
			importRefUnset: '没有密钥引用',
			importEmpty: '没有检测到可导入的内容。',
			importDone: '已导入 {count} 个提供商。',
			failoverTitle: '账号自动切换',
			failoverHint: '当请求因账号无法服务而失败（配额耗尽、密钥被拒或凭据缺失）时，自动改用下一个账号。当前使用的账号即路由所指向密钥对应的账号。',
			failoverCodes: '触发错误码：',
			failoverNoCodes: '尚未配置触发错误码。',
			failoverHops: '每个请求最多切换 {hops} 次账号。',
			failoverSaved: '自动切换设置已保存。',
			testFailedLoad: '测试失败',
			noAccounts: '还没有账号，添加一个以保存密钥。',
			providerRouteMissing: '该提供商尚无 llm-pi-ai 路由，使用账号后才会提供模型。',
			createRoute: '创建路由',
			providerNeedsModels: '尚未填写模型 ID。提供商和 API Key 已保存，但当前没有生效的 llm-pi-ai 路由；需要时在这里补填模型即可。',
			editModels: '编辑模型',
			editModelsTitle: '编辑 {provider} 的模型',
			editModelsDescription: '勾选要保存的模型，或点 × 移除行；可在下方输入模型 ID 后按回车或点「添加」（多个 ID 可用逗号、空格或换行分隔）。保存至少一个已勾选模型后会创建或更新提供商路由；清空并保存会移除生效路由，但保留提供商、账号和密钥。',
			editProviderTitle: '编辑 {provider}',
			editProviderAction: '编辑',
			editProviderOauthDescription: '修改列表中显示的提供商名称；登录状态与路由保持不变。',
			editProviderCatalogDescription: '可修改显示名称与端点覆盖。未探测或手动添加模型前，此提供商使用内置模型目录。',
			editProviderDefaultBaseUrl: '留空使用默认端点',
			modelCatalogInUse: '使用内置目录',
			modelCatalogEmptyHint: '当前使用内置模型目录，可探测或手动添加模型以覆盖。',
			restoreBuiltinCatalog: '恢复内置目录',
			removeProviderAction: '移除提供商',
			saveModels: '保存模型',
			modelsSaved: '已保存 {provider} 的模型，路由已生效。',
			modelsSavedInactive: '已保存 {provider}，未配置模型。提供商与密钥保留，当前没有生效路由。',
			providerSavedInactive: '已添加 {provider}，尚未配置模型。提供商与密钥已保存，稍后可在卡片上填写模型 ID。',
			providerCardModels: '模型数',
			presetHuaweiMaasHint: '华为云 MaaS。API Key 仅限创建它的区域，新建后可能需几分钟生效。国际站端点：https://api-ap-southeast-1.modelarts-maas.com/openai/v1。探测是可选项，端点与模型 ID 都可直接修改。',
			presetWorkbuddyHint: 'WorkBuddy 没有公开 API：本地跑 workbuddy2api 网关，把该网关 /admin 面板里创建的密钥填在这里。',
			declaredEndpoint: '该预设自带端点：{url}',
			declaredEndpointHint: '可改成控制台对应的区域端点；路径必须包含 /openai/v1。',
			declaredNeedsModels: '请至少填写一个模型 ID，或先探测模型。',
			discoverFound: '找到 {count} 个模型',
			nativeProviderHint: '该提供商由插件内置适配器（OAuth）提供。点击“添加账号”会启动 OAuth 设备码登录，每个账号保存独立 token bundle；这里不使用 API Key 或 llm-pi-ai 路由。',
			usageNav: '用量与余额',
			usageLine: '今日 {tokens} · 请求 {requests} · 失败 {failures}',
			usageTokens: '今日 tokens 总量：{tokens}',
			usageTokensInput: '今日输入 tokens：{tokens}',
			usageTokensOutput: '今日输出 tokens：{tokens}',
			usageRequests: '今日请求：{requests}',
			usageFailures: '今日失败：{failures}',
			usageWindowLabel: '用量时间窗口',
			usageWindowToday: '今日',
			usageWindow7d: '近 7 天',
			usageWindowAll: '累计',
			usageTokens7d: '近 7 天 tokens 总量：{tokens}',
			usageTokensInput7d: '近 7 天输入 tokens：{tokens}',
			usageTokensOutput7d: '近 7 天输出 tokens：{tokens}',
			usageRequests7d: '近 7 天请求：{requests}',
			usageFailures7d: '近 7 天失败：{failures}',
			usageTokensAll: '累计 tokens 总量：{tokens}',
			usageTokensInputAll: '累计输入 tokens：{tokens}',
			usageTokensOutputAll: '累计输出 tokens：{tokens}',
			usageRequestsAll: '累计请求：{requests}',
			usageFailuresAll: '累计失败：{failures}',
			sparkLabel: '近 14 天 tokens · {tokens}',
			updatedAt: '更新于 {time}',
			never: '从未',
			justNow: '刚刚',
			minutesAgo: '{n} 分钟前',
			hoursAgo: '{n} 小时前',
			daysAgo: '{n} 天前',
			untilMinutes: '{n} 分钟',
			untilHours: '{n} 小时',
			untilDays: '{n} 天',
			refreshBalances: '刷新余额',
			refreshingBalances: '正在刷新余额…',
			balanceRefreshOk: '提供商余额已刷新。',
			balanceRefreshOkWithErrors: '余额已刷新，但有提供商报错 · {message}',
			balanceRefreshFailed: '刷新余额失败 · {message}',
			balanceRefreshUnsupported: '本版本未提供余额服务。',
			usageUnsupported: '当前 Host 版本未提供用量服务，本页无法显示用量与余额。请更新本插件包的 Host 半以启用。',
			usageUnavailable: '用量不可用',
			usageHttpError: '用量服务返回 HTTP {status}。',
			usageNetworkError: '无法连接用量服务（{message}）。',
			usageInvalidBody: '用量服务返回的内容不是 JSON。',
			balanceUnavailable: '余额不可用',
			balanceFieldBalance: '余额',
			balanceFieldGranted: '赠送额度',
			balanceFieldToppedUp: '充值余额',
			balanceFieldStatus: '状态',
			balanceFieldKeyName: '密钥名称',
			balanceFieldModelCount: '可用模型',
			balanceFieldCreated: '创建时间',
			balanceFieldPlan: '计划',
			noQuotaApi: '无配额接口',
			noQuotaApiHint: '该提供商未公开用量或余额接口，只能查看下方本地统计。',
			balanceFieldRolling: '5 小时用量',
			balanceFieldWeekly: '每周用量',
			balanceFieldMonthly: '每月用量',
			balanceFieldRollingReset: '5 小时重置',
			balanceFieldWeeklyReset: '每周重置',
			balanceFieldMonthlyReset: '每月重置',
			balanceFieldRollingStatus: '5 小时状态',
			balanceFieldWeeklyStatus: '每周状态',
			balanceFieldMonthlyStatus: '每月状态',
			balanceFieldFiveHourSpend: '5 小时消费',
			balanceFieldWeeklySpend: '每周消费',
			balanceFieldMonthlySpend: '每月消费',
			balanceFieldUsed: '已用',
			balanceFieldLimit: '额度上限',
			balanceFieldRemaining: '剩余',
			balanceFieldResetAt: '重置时间',
			balanceFieldExpiresAt: '到期时间',
			gaugeFiveHour: '5 小时',
			gaugeWeekly: '每周',
			gaugeMonthly: '每月',
			gaugeCredits: '额度',
			gaugeGoogleGeminiWeekly: 'Gemini · 每周额度',
			gaugeGoogleGeminiFiveHour: 'Gemini · 5 小时额度',
			gaugeGoogleThirdPartyWeekly: 'Claude/GPT · 每周额度',
			gaugeGoogleThirdPartyFiveHour: 'Claude/GPT · 5 小时额度',
			gaugeResetsIn: '{when}后重置',
			gaugeResetsDue: '待重置',
			gaugeRateLimited: '已限流',
			gaugeGroupLabel: '额度 · {account}',
			balanceChip: '预付余额',
			usageNoAccounts: '该提供商暂无账号数据。',
			usageEmptyDescription: '用量仅统计「提供商」页中管理的提供商。安装本插件之前的请求不会被计入。',
			agentProvidersTitle: 'Agent 提供商',
			agentProvidersHint: '外部 Agent 由官方 CLI 自己执行推理与自带工具；它不属于普通模型路由，不会出现在模型选择器。',
			addAgentProvider: '添加 Agent 提供商',
			agentProviderClose: '收起',
			agentProviderGrokDescription: '官方 Grok Build CLI · 一次性委派任务',
			agentProviderAdded: '已添加',
			agentProviderCatalogNote: '本插件已内置并随包提供。请在插件的包含组件列表中同时启用 provider-agents 与 tool-provider-agents-grok。',
			agentProviderLoading: '正在检查 Agent 提供商状态…',
			agentProviderUnavailable: 'provider-agents Host 组件未激活。请在插件包含组件列表中启用两条 Agent 行。',
			agentProviderReady: '已注册 · 已找到官方 CLI · 已检测到登录文件',
			agentProviderNoAuth: '已注册 · 已找到官方 CLI · 未检测到登录文件，请检查官方 CLI 登录状态',
			agentProviderNoCli: '已注册 · 未找到官方 CLI 可执行文件',
			agentProviderInactive: 'Host 组件已加载 · Agent 后端在其配置中处于停用状态',
			agentProviderTest: '测试 Grok Build',
			agentProviderTesting: '正在测试 Grok Build…',
			agentProviderTestOk: '耗时 {ms} ms，返回：{text}',
			agentProviderTestFailed: '检测未通过：{error}',
			compactionTitle: '自动压缩阈值',
			compactionHint: '按模型上下文窗口设置全局触发百分比。可在下方为任意原生提供商单独覆盖；关闭的行继承全局规则。外部 Agent Provider 默认使用自身的压缩阈值，只有打开独立的覆盖开关后才会接收全局或提供商百分比。所有阈值均为百分比，不支持固定 token 预算或按模型覆盖。',
			compactionPercent: '全局触发比例',
			compactionPercentHint: '范围 1–100%，默认 80%。阈值越低，压缩触发越早，同时会相应缩小最近历史的保留尾部。',
			compactionErrorPercent: '百分比必须是 1 至 100 的整数。',
			compactionProviderOverrides: '提供商阈值',
			compactionProviderOverridesHint: 'DSH 原生提供商使用自定义百分比或继承全局规则。外部 Agent Provider 默认使用自己的阈值；打开覆盖开关后，新会话启动或恢复新进程时才接收自定义百分比或全局百分比。',
			compactionProviderUse: '为 {provider} 设置独立百分比',
			compactionAgentOverrideUse: '覆盖 {provider} 的默认阈值',
			compactionAgentProviderUse: '使用提供商单独百分比，不跟随全局值',
			compactionAgentVendorDefault: '当前使用 {provider} 自身的默认压缩阈值；开关关闭时不发送全局百分比，也不发送提供商单独百分比。',
			compactionAgentOverrideTiming: '在该外部 Agent 下一次新会话启动或恢复新进程时生效；已经运行的进程保留原环境，重启后才改变。',
			compactionProviderInherit: '当前跟随全局规则（{value}）。',
			compactionProviderPercentLabel: '{provider} 触发比例',
			compactionProviderPercentHint: '范围 1–100%，作用于整个提供商，不按单个模型分别配置。',
			compactionProviderErrorPercent: '提供商百分比必须是 1 至 100 的整数。',
			compactionErrorDuplicateProvider: '每个提供商只能配置一次。',
			compactionErrorMaxProviders: '提供商覆盖最多允许 64 条。',
			compactionCatalogFailed: '提供商目录暂不可用：{message}',
			compactionCatalogEmpty: '目录中暂未列出其他提供商。',
			compactionSave: '保存阈值设置',
			compactionSaving: '正在保存…',
			compactionReset: '恢复默认设置',
			compactionSaved: '自动压缩百分比已保存：DSH 原生压缩从下一次压力检查起生效，外部 Agent 从下一次启动或恢复会话起生效。',
			compactionAgentGoogle: 'Antigravity',
			compactionAgentGrok: 'Grok Build',
			compactionInvalid: '请修正标出的输入后再保存。',
			compactionUnsaved: '有未保存的修改',
			compactionPercentValue: '{n}%',
			compactionCapacityChecking: '正在检测模型限制…',
			compactionCapacityDetected: '检测到模型限制：上下文窗口 {window} · 输出预留 {output} · 可用输入 {capacity}。',
			compactionCapacityClamped: '预算 {requested} 超过可用输入容量，实际触发阈值会截到 {effective}。',
			compactionCapacityUnknown: '未能检测到模型限制：{message}。仍可保存设置。',
			compactionCapacityUnavailable: '提供商元数据不可用',
			detailsTokensToday: '总 Token 数',
			detailsInputToday: '输入 Token 数',
			detailsOutputToday: '输出 Token 数',
			detailsCacheRead: '缓存读取',
			detailsCacheWrite: '缓存写入',
			detailsUncachedInput: '未缓存输入',
			detailsRequestsToday: '请求数',
			detailsFailuresToday: '失败次数',
			detailsModelRow: '{tokens} · {requests} 次',
			detailsOtherModels: '其他模型（{count}）',
			accountStatusReady: '账号已配置',
			accountStatusMissing: '账号未配置',
			accountCardSignedIn: '已登录',
			accountCardSignedOut: '未登录',
			accountCardManage: '登录、切换账号、测试或编辑请使用提供商卡片上的按钮。',
			providerStatusNoAccount: '尚无可用账号',
			providerKindCatalog: '目录提供商',
			providerKindCustom: '自定义端点',
			providerKindOAuth: '内置 OAuth 适配器',
			providerCardAccounts: '账号数',
			providerCardKind: '提供商类型',
			providerCardActive: '当前账号',
			providerCardManage: '添加或登录账号、测试、编辑或移除提供商请使用卡片上的按钮。',
		}
		//#endregion

		//#region operations
		/**
		 * Bind the page's Host round-trips to the plugin's own Remote namespaces.
		 * Components receive these callbacks instead of a context, so every
		 * failure the UI renders is already classified (written, conflict,
		 * invalid, refused) and no Remote namespace leaks into React.
		 *
		 * Revisions are read from the live store snapshot at call time, so a
		 * retry after a conflict uses the revision a fresh `describe()` returned.
		 * @param ctx - the page plugin's context.
		 * @param getSnapshot - reads the page store snapshot.
		 */
		function createOperations(ctx, getSnapshot) {
			const settings = ctx.remote.settings
			const credentials = ctx.remote.credentials
			const llm = ctx.remote.llm
			const models = ctx.remote.models

			/** Map one settings mutate response onto the outcomes the page renders. */
			async function mutate(ns, ops) {
				const expected = getSnapshot()?.revisions?.[ns]
				const response = await settings.mutate(ns, ops, expected)
				if (response.ok) return { kind: 'written', view: response.value }
				const { code, message } = response.error
				return code === 'settings/conflict' ? { kind: 'conflict', message } : { kind: 'refused', message }
			}
			/** Store one key; a refusal names the Host message. */
			async function setKey(ref, key) {
				const response = await credentials.set(ref, key)
				return response.ok ? { kind: 'ok' } : { kind: 'refused', message: response.error.message }
			}
			/** Remove one stored key; a refusal is not fatal to a completed settings write. */
			async function removeKey(ref) {
				const response = await credentials.unset(ref)
				return response.ok ? { kind: 'ok' } : { kind: 'refused', message: response.error.message }
			}
			/** A field-level refusal whose message is a dictionary key. */
			function invalid(key) {
				return { kind: 'invalid', key }
			}
			/** Describe stored keys in chunks, since the Remote caps references per call. */
			async function describeKeys(refs) {
				const merged = {}
				for (let index = 0; index < refs.length; index += CREDENTIALS_CHUNK) {
					const chunk = refs.slice(index, index + CREDENTIALS_CHUNK)
					const response = await credentials.describe(chunk)
					if (response.ok) Object.assign(merged, response.value ?? {})
				}
				return merged
			}
			/** Route diagnostics from the adapter registry; a failure here is not fatal. */
			async function readDiagnostics() {
				const diagnostics = {}
				const response = await llm.listConfigurableProviders()
				if (!response.ok) return diagnostics
				for (const entry of response.value ?? []) {
					const provider = asString(entry?.provider)
					if (provider === undefined) continue
					diagnostics[provider] = {
						displayName: asString(entry.displayName),
						error: asString(entry.error),
					}
				}
				return diagnostics
			}
			/** Currently routable models grouped by provider; the compaction editor uses these as its only choices. */
			async function readModelCatalog() {
				if (typeof models?.catalog !== 'function') return { groups: [], error: null }
				try {
					const response = await models.catalog()
					if (!response?.ok) return { groups: [], error: response?.error?.message ?? t('compactionCatalogFailed') }
					const groups = Array.isArray(response.value?.groups) ? response.value.groups : []
					return {
						groups: groups
							.filter((group) => group !== null && typeof group === 'object' && typeof group.id === 'string' && group.id.length > 0)
							.map((group) => ({
								id: group.id,
								name: typeof group.name === 'string' && group.name.length > 0 ? group.name : group.id,
								models: (Array.isArray(group.models) ? group.models : [])
									.filter((model) => model !== null && typeof model === 'object' && typeof model.id === 'string' && model.id.length > 0)
									.map((model) => ({ id: model.id, name: typeof model.name === 'string' && model.name.length > 0 ? model.name : model.id })),
							}))
							.filter((group) => group.models.length > 0),
						error: null,
					}
				} catch (error) {
					return { groups: [], error: messageOf(error) }
				}
			}
			/** Point a provider's pi-ai route at one credential reference, creating the route when it is absent. */
			async function pointRouteAt(provider, ref) {
				const route = getSnapshot()?.routes?.[provider.id]
				const ops = route === undefined
					? [{ op: 'set', path: ['providers', provider.id], value: routeProfileFor(provider, ref) }]
					: [{ op: 'set', path: ['providers', provider.id, 'apiKeyEnv'], value: ref }]
				return mutate(LLM_NS, ops)
			}
			/** Validate the fields every account form shares. */
			function accountFailure({ label, ref, key, provider, editing }) {
				if (label.trim().length === 0) return invalid('labelRequired')
				if (!ACCOUNT_REF_PATTERN.test(ref)) return invalid('refInvalid')
				if (!editing) {
					if (provider.accounts.some((account) => account.ref === ref)) return invalid('refDuplicate')
					if (key.trim().length === 0) return invalid('keyRequired')
				}
				const failure = apiKeyFailure(key.trim())
				if (failure !== undefined) return invalid(failure)
				return undefined
			}
			/** Guard every write flow so a transport throw becomes a rendered message. */
			function guarded(fn) {
				return async (input) => {
					try {
						return await fn(input)
					} catch (error) {
						return { kind: 'refused', message: messageOf(error) }
					}
				}
			}
			/**
			 * Update one provider entry and, when needed, its llm-pi-ai route.
			 * Native OAuth providers only rename their page entry; catalog providers
			 * keep using built-in defaults unless baseURL/models overrides remain;
			 * declarative providers create or remove their own route from the list.
			 */
			async function updateProviderRecord({ providerIndex, provider, name, baseURL, api, models, modelsOverridden }) {
				const trimmedName = String(name ?? '').trim()
				if (trimmedName.length === 0) return invalid('displayNameRequired')
				const snapshot = getSnapshot()
				const live = snapshot.providers[providerIndex] ?? provider
				if (live === undefined) return invalid('modelsReadOnly')
				if (isNativeProvider(live.id)) {
					const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'name'], value: trimmedName }])
					return written.kind === 'written' ? { kind: 'ok', routeActive: true } : written
				}
				const route = snapshot.routes?.[live.id]
				const trimmedBaseURL = String(baseURL ?? '').trim()
				const index = String(providerIndex)
				const collectModels = () => {
					const list = []
					for (const model of Array.isArray(models) ? models : []) {
						if (model === null || typeof model !== 'object' || typeof model.id !== 'string' || model.id.trim().length === 0) return undefined
						list.push(plainModel({ ...model, id: model.id.trim(), name: asString(model.name)?.trim() || model.id.trim() }))
					}
					return list
				}
				if (live.catalog === true) {
					if (trimmedBaseURL.length > 0 && !isHttpUrl(trimmedBaseURL)) return invalid('customBaseUrlInvalid')
					if (models !== undefined && models !== null && !Array.isArray(models)) return invalid('customModelsInvalid')
					const plainModels = collectModels()
					if (plainModels === undefined) return invalid('customModelsInvalid')
					const storedModels = plainModels.map((model) => ({ ...model, input: [...(model.input ?? ['text'])] }))
					const overridden = modelsOverridden === true && plainModels.length > 0
					const llmNeeded = route !== undefined || trimmedBaseURL.length > 0 || overridden
					if (llmNeeded) {
						const llmOps = [{ op: 'set', path: ['providers', live.id, 'displayName'], value: trimmedName }]
						if (trimmedBaseURL.length > 0) llmOps.push({ op: 'set', path: ['providers', live.id, 'baseURL'], value: trimmedBaseURL })
						else if (route?.baseURL !== undefined) llmOps.push({ op: 'unset', path: ['providers', live.id, 'baseURL'] })
						if (overridden) llmOps.push({ op: 'set', path: ['providers', live.id, 'models'], value: plainModels })
						else if (route?.models !== undefined) llmOps.push({ op: 'unset', path: ['providers', live.id, 'models'] })
						const routed = await mutate(LLM_NS, llmOps)
						if (routed.kind !== 'written') return routed
					}
					const ownOps = [{ op: 'set', path: ['providers', index, 'name'], value: trimmedName }]
					if (trimmedBaseURL.length > 0) ownOps.push({ op: 'set', path: ['providers', index, 'baseURL'], value: trimmedBaseURL })
					else if (live.baseURL !== undefined) ownOps.push({ op: 'unset', path: ['providers', index, 'baseURL'] })
					if (overridden) ownOps.push({ op: 'set', path: ['providers', index, 'models'], value: storedModels })
					else if (live.models !== undefined) ownOps.push({ op: 'unset', path: ['providers', index, 'models'] })
					const written = await mutate(NS, ownOps)
					return written.kind === 'written' ? { kind: 'ok', routeActive: true } : written
				}
				if (!PROTOCOLS.some((protocol) => protocol.value === api)) return invalid('customNeedsApi')
				if (trimmedBaseURL.length === 0) return invalid('customNeedsBaseUrl')
				if (!isHttpUrl(trimmedBaseURL)) return invalid('customBaseUrlInvalid')
				if (!Array.isArray(models)) return invalid('customModelsInvalid')
				const plainModels = collectModels()
				if (plainModels === undefined) return invalid('customModelsInvalid')
				const storedModels = plainModels.map((model) => ({ ...model, input: [...(model.input ?? ['text'])] }))
				if (plainModels.length > 0) {
					const ref = asString(route?.apiKeyEnv) ?? live.accounts?.find((account) => typeof account?.ref === 'string' && account.ref.length > 0)?.ref
					if (ref === undefined) return invalid('refInvalid')
					const routed = await mutate(LLM_NS, [{ op: 'set', path: ['providers', live.id], value: { apiKeyEnv: ref, api, baseURL: trimmedBaseURL, displayName: trimmedName, models: plainModels } }])
					if (routed.kind !== 'written') return routed
				} else if (route !== undefined) {
					const routed = await mutate(LLM_NS, [{ op: 'unset', path: ['providers', live.id] }])
					if (routed.kind !== 'written') return routed
				}
				const ownOps = []
				if (live.name !== trimmedName) ownOps.push({ op: 'set', path: ['providers', index, 'name'], value: trimmedName })
				if (live.api !== api) ownOps.push({ op: 'set', path: ['providers', index, 'api'], value: api })
				if ((live.baseURL ?? '') !== trimmedBaseURL) ownOps.push({ op: 'set', path: ['providers', index, 'baseURL'], value: trimmedBaseURL })
				ownOps.push({ op: 'set', path: ['providers', index, 'models'], value: storedModels })
				const written = await mutate(NS, ownOps)
				return written.kind === 'written' ? { kind: 'ok', routeActive: plainModels.length > 0 } : written
			}

			/** Check whether a model account is used by an active session; unsupported/failed probes never block deletion. */
			async function checkAccountInUse({ providerId, ref } = {}) {
				try {
					const query = `provider=${encodeURIComponent(providerId ?? '')}&ref=${encodeURIComponent(ref ?? '')}`
					const response = await fetch(`/api/provider-accounts-in-use?${query}`, { credentials: 'same-origin' })
					if (!response?.ok) return { inUse: false }
					const body = await response.json()
					if (body?.ok === true && body.inUse === true) {
						return { inUse: true, message: body.message || '该账号当前正被活跃会话使用中，请先关闭或切换相关会话后再移除。' }
					}
					return { inUse: false }
				} catch {
					return { inUse: false }
				}
			}

			return {
				checkAccountInUse,
				/**
				 * Read the page: both namespaces, the key states, and route
				 * diagnostics. A throw becomes the same `{ ok: false }` shape a
				 * refused Remote answer produces, which is what the store expects.
				 */
				read: async () => {
					try {
						const described = await settings.describe()
						if (!described.ok) return { ok: false, message: described.error.message }
						const views = Array.isArray(described.value?.namespaces) ? described.value.namespaces : []
						const own = views.find((view) => view.ns === NS)
						if (own === undefined) return { ok: false, missing: true, message: `settings namespace "${NS}" is not mounted` }
						const llmView = views.find((view) => view.ns === LLM_NS)
						const rawProviders = Array.isArray(own.value?.providers) ? own.value.providers : []
						const providers = rawProviders.map(normalizeProvider).filter((provider) => provider !== undefined)
						const routes = llmView === undefined ? {} : normalizeRoutes(llmView.value?.providers)
						const refs = collectRefs(providers)
						const [storedKeys, diagnostics, catalog] = await Promise.all([
							refs.length === 0 ? Promise.resolve({}) : describeKeys(refs),
							readDiagnostics(),
							readModelCatalog(),
						])
						return {
							ok: true,
							writable: described.value.writable === true,
							providers,
							routes,
							credentials: storedKeys,
							diagnostics,
							failover: normalizeFailover(own.value?.failover),
							compaction: normalizeCompaction(own.value?.compaction),
							modelCatalog: catalog.groups,
							modelCatalogError: catalog.error,
							revisions: { [NS]: own.revision, [LLM_NS]: llmView?.revision },
							llmMounted: llmView !== undefined,
						}
					} catch (error) {
						return { ok: false, message: messageOf(error) }
					}
				},

				/** Probe a configured route, or a draft endpoint with a typed key. */
				/** Verify one account's stored key against the provider; unsupported means no probe exists. */
				/** Record the signed-in Grok Build provider so its billing joins the quota surfaces. */
				ensureGrokProvider: guarded(async ({ index, label }) => {
					await mutate(NS, [{
						op: 'set',
						path: ['providers', String(index)],
						value: {
							id: 'grok-build',
							name: 'Grok Build',
							catalog: false,
							accounts: [{ id: 'grok-build-a1', label, ref: 'GROK_BUILD_OAUTH' }],
						},
					}])
					return { kind: 'ok' }
				}),

				/** Record the signed-in ChatGPT subscription so its plan and models appear. */
				ensureChatGptProvider: guarded(async ({ index, label }) => {
					await mutate(NS, [{
						op: 'set',
						path: ['providers', String(index)],
						value: {
							id: 'chatgpt',
							name: 'ChatGPT Subscription',
							catalog: false,
							accounts: [{ id: 'chatgpt-a1', label, ref: 'CHATGPT_OAUTH' }],
						},
					}])
					return { kind: 'ok' }
				}),

				ensureGeminiProvider: guarded(async ({ index, label }) => {
					await mutate(NS, [{
						op: 'set',
						path: ['providers', String(index)],
						value: {
							id: GEMINI_PROVIDER,
							name: 'Gemini',
							catalog: false,
							accounts: [{ id: 'gemini-oauth-a1', label, ref: GEMINI_REF }],
						},
					}])
					return { kind: 'ok' }
				}),

				testKey: guarded(async ({ providerId, ref }) => {
					let response
					try {
						response = await fetch(TEST_URL, {
							method: 'POST',
							credentials: 'same-origin',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify(ref === undefined ? { providerId } : { providerId, ref }),
						})
					} catch (error) {
						return { kind: 'failed', message: messageOf(error) }
					}
					if (response.status === 404) return { kind: 'unsupported' }
					let body
					try {
						body = await response.json()
					} catch {
						return { kind: 'failed', message: 'the test route did not answer with JSON' }
					}
					if (body !== null && typeof body === 'object' && body.supported === false) return { kind: 'unsupported' }
					if (body !== null && typeof body === 'object' && body.ok === true) return { kind: 'valid' }
					const message = body !== null && typeof body === 'object' && typeof body.error === 'string' ? body.error : t('testKeyRejected')
					return { kind: 'invalid', message }
				}),

				discover: guarded(async (request) => {
					const response = await llm.discoverModels(LLM_NS, request)
					if (response.ok) return { kind: 'found', models: Array.isArray(response.value) ? response.value : [] }
					return { kind: 'refused', message: response.error.message }
				}),

				/** Add one account to an existing provider and store its key. */
				addAccount: guarded(async ({ providerIndex, provider, label, key, ref, activate }) => {
					const accountRef = ref.trim()
					const failure = accountFailure({ label, ref: accountRef, key, provider, editing: false })
					if (failure !== undefined) return failure
					const stored = await setKey(accountRef, key.trim())
					if (stored.kind !== 'ok') return stored
					const accounts = [...provider.accounts.map(plainAccount), plainAccount({ id: makeAccountId(provider.id, provider.accounts), label: label.trim(), ref: accountRef })]
					const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'accounts'], value: accounts }])
					if (written.kind !== 'written') return written
					if (activate) {
						const routed = await pointRouteAt(provider, accountRef)
						if (routed.kind !== 'written') return routed
					}
					return { kind: 'ok' }
				}),

				/** Add a native OAuth account whose token bundle was stored by the verified device flow. */
				addOAuthAccount: guarded(async ({ providerIndex, provider, label, ref }) => {
					const native = nativeOAuthSpec(provider.id)
					if (native === undefined) return invalid('refInvalid')
					if (label.trim().length === 0) return invalid('labelRequired')
					if (typeof ref !== 'string' || !native.pattern.test(ref)) return invalid('refInvalid')
					if (provider.accounts.some((account) => account.ref === ref)) return invalid('refDuplicate')
					const accounts = [...provider.accounts.map(plainAccount), plainAccount({ id: makeAccountId(provider.id, provider.accounts), label: label.trim(), ref })]
					const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'accounts'], value: accounts }])
					return written.kind === 'written' ? { kind: 'ok' } : written
				}),

				/** Persist one provider's session-sticky load-balancing switch. */
				setProviderLoadBalance: guarded(async ({ providerIndex, enabled }) => {
					const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'loadBalance'], value: enabled === true }])
					return written.kind === 'written' ? { kind: 'ok' } : written
				}),

				/** Point the provider's route at an existing account. */
				activateAccount: guarded(async ({ providerIndex, account, provider }) => {
					if (isNativeProvider(provider.id)) {
						const selected = provider.accounts.find((candidate) => candidate.ref === account.ref)
						if (selected === undefined) return invalid('refInvalid')
						const ordered = [selected, ...provider.accounts.filter((candidate) => candidate.ref !== account.ref)].map(plainAccount)
						const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'accounts'], value: ordered }])
						return written.kind === 'written' ? { kind: 'ok' } : written
					}
					const routed = await pointRouteAt(provider, account.ref)
					return routed.kind === 'written' ? { kind: 'ok' } : routed
				}),

				/** Rename an account and, when a new key was typed, replace its stored key. */
				updateAccount: guarded(async ({ providerIndex, accountIndex, provider, account, label, key }) => {
					const failure = accountFailure({ label, ref: account.ref, key, provider, editing: true })
					if (failure !== undefined) return failure
					const trimmed = key.trim()
					if (trimmed.length > 0) {
						const stored = await setKey(account.ref, trimmed)
						if (stored.kind !== 'ok') return stored
					}
					if (label.trim() === account.label) return { kind: 'ok' }
					const written = await mutate(NS, [{ op: 'set', path: ['providers', String(providerIndex), 'accounts', String(accountIndex), 'label'], value: label.trim() }])
					return written.kind === 'written' ? { kind: 'ok' } : written
				}),

				/** Remove one account, repointing or clearing the route when it was the active one. */
				removeAccount: guarded(async ({ providerIndex, accountIndex, provider, account, removeCredential }) => {
					const inUse = await checkAccountInUse({ providerId: provider.id, ref: account.ref })
					if (inUse.inUse === true) return { kind: 'in-use', message: inUse.message }
					const remaining = provider.accounts.filter((_, index) => index !== accountIndex)
					const written = await mutate(NS, [{ op: 'unset', path: ['providers', String(providerIndex), 'accounts', String(accountIndex)] }])
					if (written.kind !== 'written') return written
					const route = getSnapshot()?.routes?.[provider.id]
					if (route !== undefined && asString(route.apiKeyEnv) === account.ref) {
						const nextRef = remaining.length > 0 ? remaining[0].ref : undefined
						const llmOps = nextRef === undefined
							? [{ op: 'unset', path: ['providers', provider.id, 'apiKeyEnv'] }]
							: [{ op: 'set', path: ['providers', provider.id, 'apiKeyEnv'], value: nextRef }]
						const routed = await mutate(LLM_NS, llmOps)
						if (routed.kind !== 'written') return routed
					}
					if (removeCredential) {
						const providers = getSnapshot()?.providers ?? []
						if (!refUsedElsewhere(providers, account.ref, providerIndex, accountIndex)) await removeKey(account.ref)
					}
					return { kind: 'ok' }
				}),

				/** Create a catalog route and the page entry that fronts it. */
				addCatalogProvider: guarded(async ({ preset, name, label, key, ref }) => {
					const providerName = name.trim()
					const accountRef = ref.trim()
					if (providerName.length === 0) return invalid('displayNameRequired')
					const failure = accountFailure({ label, ref: accountRef, key, provider: { accounts: [] }, editing: false })
					if (failure !== undefined) return failure
					if (getSnapshot().providers.some((provider) => provider.id === preset.id)) return invalid('providerDuplicate')
					const stored = await setKey(accountRef, key.trim())
					if (stored.kind !== 'ok') return stored
					// A catalog route needs only the reference: pi-ai supplies api, endpoint, and models.
					const routed = await mutate(LLM_NS, [
						{ op: 'set', path: ['providers', preset.id, 'apiKeyEnv'], value: accountRef },
						{ op: 'set', path: ['providers', preset.id, 'displayName'], value: providerName },
					])
					if (routed.kind !== 'written') return routed
					const account = { id: makeAccountId(preset.id, []), label: label.trim(), ref: accountRef }
					const index = getSnapshot().providers.length
					const written = await mutate(NS, [{
						op: 'set',
						path: ['providers', String(index)],
						value: {
							id: preset.id,
							name: providerName,
							catalog: true,
							...(preset.balanceKind === undefined ? {} : { balanceKind: preset.balanceKind }),
							accounts: [account],
						},
					}])
					return written.kind === 'written' ? { kind: 'ok' } : written
				}),

				/** Create a hand-declared route plus the page entry that fronts it. */
				addCustomProvider: guarded(async ({ id, name, api, baseURL, models, label, key, ref }) => {
					const routeId = id.trim()
					const providerName = name.trim()
					const accountRef = ref.trim()
					if (!CUSTOM_ID_PATTERN.test(routeId)) return invalid('customIdInvalid')
					if (routeIdTaken(getSnapshot().providers, getSnapshot().routes, routeId)) return invalid('customIdTaken')
					if (providerName.length === 0) return invalid('displayNameRequired')
					if (baseURL.trim().length === 0) return invalid('customNeedsBaseUrl')
					if (!isHttpUrl(baseURL.trim())) return invalid('customBaseUrlInvalid')
					if (!PROTOCOLS.some((protocol) => protocol.value === api)) return invalid('customNeedsApi')
					if (!Array.isArray(models)) return invalid('customModelsInvalid')
					const failure = accountFailure({ label, ref: accountRef, key, provider: { accounts: [] }, editing: false })
					if (failure !== undefined) return failure
					const endpoint = baseURL.trim()
					const plainModels = models.map(plainModel)
					const stored = await setKey(accountRef, key.trim())
					if (stored.kind !== 'ok') return stored
					// A model-less provider is a saved draft: DSH's llm-pi-ai strict
					// resolver refuses a custom route with zero models, so keep the
					// provider and key in this page's namespace until models are added.
					if (plainModels.length > 0) {
						const routed = await mutate(LLM_NS, [{ op: 'set', path: ['providers', routeId], value: { apiKeyEnv: accountRef, api, baseURL: endpoint, models: plainModels } }])
						if (routed.kind !== 'written') return routed
					}
					const account = { id: makeAccountId(routeId, []), label: label.trim(), ref: accountRef }
					const index = getSnapshot().providers.length
					const written = await mutate(NS, [{
						op: 'set',
						path: ['providers', String(index)],
						value: { id: routeId, name: providerName, catalog: false, api, baseURL: endpoint, models: plainModels.map((model) => ({ ...model, input: [...model.input ?? ['text']] })), accounts: [account] },
					}])
					return written.kind === 'written' ? { kind: 'ok', needsModels: plainModels.length === 0 } : written
				}),

				/** Update the display name, endpoint, protocol and models of any model provider. */
				updateProvider: guarded(updateProviderRecord),

				/** Backwards-compatible custom-provider model-only update. */
				updateProviderModels: guarded(async ({ providerIndex, provider, models }) => {
					const snapshot = getSnapshot()
					const live = snapshot.providers[providerIndex] ?? provider
					if (live === undefined || live.catalog !== false || isNativeProvider(live.id)) return invalid('modelsReadOnly')
					const route = snapshot.routes?.[live.id]
					return updateProviderRecord({
						providerIndex,
						provider,
						name: live.name,
						baseURL: asString(live.baseURL) ?? asString(route?.baseURL) ?? '',
						api: asString(live.api) ?? asString(route?.api) ?? '',
						models,
						modelsOverridden: true,
					})
				}),

				/** Delete a provider: its route first, then the page entry, then its unused keys. */
				removeProvider: guarded(async ({ providerIndex, provider, removeCredential }) => {
					// The page entry goes first. If that write is refused the route stays,
					// so the provider keeps working; the reverse order could leave a route
					// deleted while the entry still claims the provider, which hides every
					// model of that route from the picker.
					const written = await mutate(NS, [{ op: 'unset', path: ['providers', String(providerIndex)] }])
					if (written.kind !== 'written') return written
					if (Object.hasOwn(getSnapshot().routes, provider.id)) {
						const routed = await mutate(LLM_NS, [{ op: 'unset', path: ['providers', provider.id] }])
						if (routed.kind !== 'written') return routed
					}
					if (removeCredential) {
						const providers = getSnapshot()?.providers ?? []
						for (const account of provider.accounts) {
							if (!providers.some((candidate, index) => index !== providerIndex && candidate.accounts.some((other) => other.ref === account.ref))) await removeKey(account.ref)
						}
					}
					return { kind: 'ok' }
				}),

				/** Copy detected llm-pi-ai routes into the page's provider list only. */
				importRoutes: guarded(async ({ entries, accountLabel }) => {
					if (!Array.isArray(entries) || entries.length === 0) return invalid('importEmpty')
					const base = getSnapshot().providers.length
					const ops = entries.map(({ id, route }, offset) => {
						const ref = asString(route?.apiKeyEnv) ?? refFromRoute(id)
						const entry = {
							id,
							name: asString(route?.displayName) ?? id,
							catalog: asString(route?.api) === undefined && asString(route?.baseURL) === undefined,
							accounts: [{ id: makeAccountId(id, []), label: accountLabel, ref }],
						}
						const api = asString(route?.api)
						if (api !== undefined) entry.api = api
						const baseURL = asString(route?.baseURL)
						if (baseURL !== undefined) entry.baseURL = baseURL
						const models = normalizeModels(route?.models)
						if (models !== undefined) entry.models = models
						return { op: 'set', path: ['providers', String(base + offset)], value: entry }
					})
					const written = await mutate(NS, ops)
					return written.kind === 'written' ? { kind: 'ok' } : written
				}),

				/** Toggle the failover block in the page's own namespace. */
				setFailover: guarded(async ({ enabled }) => {
					const written = await mutate(NS, [{ op: 'set', path: ['failover', 'enabled'], value: enabled === true }])
					return written.kind === 'written' ? { kind: 'ok' } : written
				}),

				/** Persist the complete validated compaction policy in one revision. */
				setCompaction: guarded(async (draft) => {
					const value = normalizeCompaction(draft)
					if (value.thresholdPercent !== draft?.thresholdPercent
						|| value.providerOverrides.length !== (draft.providerOverrides?.length ?? 0)
						|| value.agentProviderOverrideEnabled.length !== (draft.agentProviderOverrideEnabled?.length ?? 0)
						|| value.agentProviderOverrides.length !== (draft.agentProviderOverrides?.length ?? 0)) return invalid('compactionInvalid')
					const written = await mutate(NS, [{ op: 'set', path: ['compaction'], value: { ...value, configured: true } }])
					return written.kind === 'written' ? { kind: 'ok' } : written
				}),
			}
		}
		//#endregion

		//#region store
		/**
		 * The page's single immutable snapshot. Every field is replaced, never
		 * mutated, so `useSyncExternalStore` can compare by identity.
		 */
		class ProviderAccountsStore {
			constructor(loader) {
				this.loader = loader
				this.listeners = new Set()
				this.pending = false
				this.reloadRequested = false
				/** Whether one read has succeeded; a failed first read may be retried on mount. */
				this.settled = false
				/** When the last successful read finished, so a remount can tell stale data. */
				this.lastLoadedAt = 0
				/** Whether the page has mounted, which gates refresh-on-invalidation. */
				this.opened = false
				this.snapshot = Object.freeze({
					status: 'idle',
					error: null,
					missing: false,
					loading: false,
					writable: true,
					providers: Object.freeze([]),
					routes: Object.freeze({}),
					credentials: Object.freeze({}),
					diagnostics: Object.freeze({}),
					failover: Object.freeze({ enabled: false, codes: Object.freeze([]), maxHops: undefined }),
					compaction: Object.freeze({ configured: false, ...COMPACTION_DEFAULTS }),
					modelCatalog: Object.freeze([]),
					modelCatalogError: null,
					revisions: Object.freeze({}),
					llmMounted: false,
				})
				this.getSnapshot = () => this.snapshot
				this.subscribe = (listener) => {
					this.listeners.add(listener)
					return () => {
						this.listeners.delete(listener)
					}
				}
			}
			/** Publish a replaced snapshot and wake every subscriber. */
			update(patch) {
				this.snapshot = Object.freeze({ ...this.snapshot, ...patch })
				for (const listener of [...this.listeners]) {
					try {
						listener()
					} catch {
						// A subscriber that throws must not stop the others.
					}
				}
			}
			/** Load once, when the page first mounts (or retry a first read that failed). */
			ensureLoaded() {
				if (this.pending) return
				if (this.snapshot.status === 'idle' || (this.snapshot.status === 'error' && !this.settled)) void this.load()
			}
			/** The page is on screen: allow pushed invalidations and refresh data from an earlier visit. */
			markOpened() {
				this.opened = true
				if (this.snapshot.status === 'idle' || (this.snapshot.status === 'error' && !this.settled)) {
					this.ensureLoaded()
					return
				}
				// Data warmed at activation is reused; anything older is re-read on mount.
				if (this.lastLoadedAt === 0 || Date.now() - this.lastLoadedAt >= 1000) void this.load()
			}
			markClosed() {
				this.opened = false
			}
			async load() {
				if (this.pending) {
					this.reloadRequested = true
					return
				}
				this.pending = true
				this.reloadRequested = false
				this.update({ loading: true })
				let result
				try {
					result = await this.loader()
				} catch (error) {
					result = { ok: false, message: messageOf(error) }
				}
				this.pending = false
				if (!result.ok) {
					this.update({
						loading: false,
						status: this.snapshot.status === 'ready' ? 'ready' : 'error',
						error: result.message ?? '',
						missing: result.missing === true,
					})
					this.finishLoad()
					return
				}
				this.settled = true
				this.lastLoadedAt = Date.now()
				this.update({
					loading: false,
					status: 'ready',
					error: null,
					missing: false,
					writable: result.writable,
					providers: result.providers,
					routes: result.routes,
					credentials: result.credentials,
					diagnostics: result.diagnostics,
					failover: result.failover,
					compaction: result.compaction,
					modelCatalog: result.modelCatalog,
					modelCatalogError: result.modelCatalogError,
					revisions: result.revisions,
					llmMounted: result.llmMounted,
				})
				this.finishLoad()
			}
			finishLoad() {
				if (!this.reloadRequested) return
				this.reloadRequested = false
				void this.load()
			}
		}
		/** Subscribe to a store snapshot (the hook the injected face names `hooks.snapshot`). */
		function useSnapshot(store) {
			return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
		}
		//#endregion

		//#region usage data
		/** Reused formatters: built on first use and then shared by every cell. */
		let countFormatter
		let tokenFormatter
		let dateFormatter

		/**
		 * A non-negative whole number from an untrusted value. Every count and
		 * timestamp arriving from the Host passes through here before the page does
		 * arithmetic on it, so a missing or malformed field reads as 0.
		 * @param value - a raw JSON value.
		 * @returns {number} the count: never negative, fractional, or NaN.
		 */
		function countOf(value) {
			return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
		}

		/** A finite number from an untrusted value, or undefined (dollars, percentages). */
		function finiteNumber(value) {
			return typeof value === 'number' && Number.isFinite(value) ? value : undefined
		}

		/**
		 * The local calendar day (`YYYY-MM-DD`) of one timestamp. The Host buckets
		 * usage by this same local day, so both sides agree on what "today" means.
		 * @param at - epoch milliseconds.
		 * @returns {string} the day key.
		 */
		function dayKey(at) {
			const date = new Date(at)
			const month = String(date.getMonth() + 1).padStart(2, '0')
			const day = String(date.getDate()).padStart(2, '0')
			return `${date.getFullYear()}-${month}-${day}`
		}

		/**
		 * The local day `offset` days before `at`; `0` is today.
		 * @param at - epoch milliseconds to count back from.
		 * @param offset - whole days back.
		 * @returns {string} the day key.
		 */
		function dayKeyBefore(at, offset) {
			const date = new Date(at)
			date.setDate(date.getDate() - offset)
			return dayKey(date.getTime())
		}

		/** A grouped integer (`12,345`). */
		function formatCount(value) {
			countFormatter ??= new Intl.NumberFormat(undefined)
			return countFormatter.format(value)
		}

		/** A token count: exact below ten thousand, compact above (`12.3K`). */
		function formatTokens(value) {
			if (value < 10_000) return formatCount(value)
			tokenFormatter ??= new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
			return tokenFormatter.format(value)
		}

		/** Keep compact units out of the major-total weight so every 万/K/M glyph matches. */
		function splitMetricUnit(value) {
			const match = /^([\d.,\s]*)(.*)$/u.exec(value)
			return { number: match[1], unit: match[2] }
		}

		/** A local date and time for a tooltip; empty when the value is not a timestamp. */
		function formatDateTime(at) {
			if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return ''
			dateFormatter ??= new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
			return dateFormatter.format(at)
		}

		/** Render a stored ISO instant in the browser's local time zone; unreadable text stays verbatim. */
		function localDateTimeText(value) {
			if (typeof value !== 'string' || value.length === 0) return undefined
			const at = Date.parse(value)
			return Number.isFinite(at) ? formatDateTime(at) || value : value
		}

		/**
		 * How long ago a moment was, in the page's own words (`just now`, `3 min ago`).
		 * @param t - the page's locale reader.
		 * @param at - epoch milliseconds; `undefined` or 0 reads as "never".
		 * @returns {string} the localized phrase.
		 */
		function relativeTime(t, at) {
			if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return t('never')
			const elapsed = Date.now() - at
			if (elapsed < 45_000) return t('justNow')
			const minutes = Math.round(elapsed / 60_000)
			if (minutes < 60) return copy(t('minutesAgo'), { n: minutes })
			const hours = Math.round(elapsed / 3_600_000)
			if (hours < 24) return copy(t('hoursAgo'), { n: hours })
			return copy(t('daysAgo'), { n: Math.round(elapsed / 86_400_000) })
		}

		/**
		 * How long until a quota window resets, as a short localized countdown
		 * (`resets in 2 h`, `2 小时后重置`), or the "due" phrase once that moment has
		 * passed. A missing or unreadable timestamp yields no countdown at all.
		 * @param t - the page's locale reader.
		 * @param resetsAt - the ISO timestamp the Host reported, if any.
		 * @returns {string|undefined} the countdown text.
		 */
		function gaugeResetText(t, resetsAt) {
			if (typeof resetsAt !== 'string' || resetsAt.length === 0) return undefined
			const at = Date.parse(resetsAt)
			if (!Number.isFinite(at)) return undefined
			const delta = at - Date.now()
			if (delta <= 0) return t('gaugeResetsDue')
			const minutes = Math.round(delta / 60_000)
			if (minutes < 60) return copy(t('gaugeResetsIn'), { when: copy(t('untilMinutes'), { n: Math.max(1, minutes) }) })
			const hours = Math.round(delta / 3_600_000)
			if (hours < 24) return copy(t('gaugeResetsIn'), { when: copy(t('untilHours'), { n: hours }) })
			return copy(t('gaugeResetsIn'), { when: copy(t('untilDays'), { n: Math.round(delta / 86_400_000) }) })
		}

		const QUOTA_FAILURE_CODES = new Set(['QUOTA', 'RATE_LIMIT', 'RATE_LIMITED'])

		/**
		 * A window whose reset instant has passed no longer describes current
		 * usage. Until the next probe lands, render that cached window as an empty
		 * healthy bucket rather than carrying its pre-reset percentage or throttle
		 * marker into the new period.
		 */
		function effectiveUsageMeter(meter, at) {
			const reset = Date.parse(meter.resetsAt)
			if (!Number.isFinite(reset) || reset > at) return meter
			return { ...meter, percent: 0, usedUSD: undefined, status: 'ok', resetsAt: '' }
		}

		/** Whether normalized meters contain positive evidence that no window is exhausted. */
		function metersShowHealthyQuota(meters) {
			if (!Array.isArray(meters) || meters.length === 0) return false
			let known = 0
			for (const meter of meters) {
				if (meter === null || typeof meter !== 'object') return false
				const status = typeof meter.status === 'string' ? meter.status.trim().toLowerCase() : ''
				if (status.length > 0 && status !== 'ok') return false
				if (typeof meter.percent === 'number' && Number.isFinite(meter.percent)) {
					if (meter.percent >= 100) return false
					known += 1
				} else if (status !== 'ok') {
					return false
				}
			}
			return known > 0
		}

		/** Positive availability evidence from adapters that expose fields instead of meters. */
		function fieldsShowQuotaRecovery(balance) {
			if (balance?.ok !== true) return false
			const field = (key) => balance.fields.find((entry) => entry.key === key)?.value
			if (balance.kind === 'xai') return field('status') === 'active'
			if (balance.kind === 'deepseek') {
				const value = Number.parseFloat(String(field('balance') ?? ''))
				return field('status') !== 'unavailable' && Number.isFinite(value) && value > 0
			}
			return false
		}

		/**
		 * A quota/rate-limit failure is historical once a newer successful probe
		 * shows every window below its cap, or once every still-exhausted cached
		 * window has crossed its scheduled reset. Credential failures and newer
		 * request failures are never hidden by a balance reading.
		 */
		function currentAccountError(account, balance, rawMeters, meters, at) {
			const error = account.lastError
			if (error === undefined) return undefined
			const code = error.code.trim().toUpperCase()
			if (!QUOTA_FAILURE_CODES.has(code)) return error
			if (metersShowHealthyQuota(meters)) {
				const fresh = balance !== undefined && balance.ok === true && balance.fetchedAt > error.at
				const resetCrossed = rawMeters.some((meter) => {
					const reset = Date.parse(meter.resetsAt)
					return Number.isFinite(reset) && reset > error.at && reset <= at
				})
				if (fresh || resetCrossed) return undefined
			}
			if (balance !== undefined && balance.fetchedAt > error.at && fieldsShowQuotaRecovery(balance)) return undefined
			return error
		}

		/** A dollar amount with two decimals (`$12.30`); undefined when there is no number. */
		function dollarText(value) {
			return typeof value === 'number' && Number.isFinite(value) ? `$${value.toFixed(2)}` : undefined
		}

		/** The `$used / $limit` pair of one meter, when it carries both dollar amounts. */
		function meterDollars(meter) {
			const used = dollarText(meter.usedUSD)
			const limit = dollarText(meter.limitUSD)
			return used === undefined || limit === undefined ? undefined : `${used} / ${limit}`
		}

		/**
		 * Quota facts stay on intentional lines inside the narrow theme HoverCard:
		 * usage, countdown, throttled state and local reset time never break in the middle
		 * of an amount, date or time.
		 */
		function meterDetailSegments(t, meter) {
			const usage = [Math.round(meter.percent) + '%', meterDollars(meter)].filter((part) => part !== undefined).join(' · ')
			return [
				usage,
				gaugeResetText(t, meter.resetsAt),
				meter.status === 'rate-limited' ? t('gaugeRateLimited') : undefined,
				localDateTimeText(meter.resetsAt),
			].filter((part) => part !== undefined && part !== '')
		}

		/**
		 * The visual tone of one gauge: danger when the provider throttled that
		 * window or it is nearly used up, warning from 70 %, and the healthy tone
		 * below that. The colors are stylesheet tokens; this only names the tone.
		 * @param percent - the meter's 0…100 percentage.
		 * @param status - the Host's meter status (`ok`, `rate-limited`, or absent).
		 * @returns {'ok'|'warn'|'danger'} the tone name.
		 */
		function gaugeTone(percent, status) {
			if (status === 'rate-limited' || percent >= 90) return 'danger'
			return percent >= 70 ? 'warn' : 'ok'
		}

		const USAGE_MODELS_MAX = 64

		/** Normalize per-model usage entries, keeping at most 64 non-empty model ids. */
		function normalizeUsageModels(raw) {
			const models = {}
			if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return models
			let kept = 0
			for (const [modelId, entry] of Object.entries(raw)) {
				if (kept >= USAGE_MODELS_MAX) break
				if (typeof modelId !== 'string' || modelId.trim().length === 0) continue
				if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
				const normalized = {
					requests: countOf(entry.requests),
					failures: countOf(entry.failures),
					input: countOf(entry.input),
					output: countOf(entry.output),
					cacheRead: countOf(entry.cacheRead),
					cacheWrite: countOf(entry.cacheWrite),
				}
				if (entry.reasoning !== undefined) normalized.reasoning = countOf(entry.reasoning)
				if (entry.lastUsedAt !== undefined) normalized.lastUsedAt = countOf(entry.lastUsedAt)
				Object.defineProperty(models, modelId, { value: normalized, enumerable: true, configurable: true, writable: true })
				kept += 1
			}
			return models
		}

		/**
		 * One account's day buckets, defaulted field by field. Keys that are not
		 * `YYYY-MM-DD` and buckets that are not objects are dropped, so the chart
		 * and the "today" sums never see a malformed date.
		 * @param raw - the `days` value of one account.
		 * @returns {Object<string, {requests:number, failures:number, input:number, output:number, cacheRead:number, cacheWrite:number}>}
		 */
		function normalizeUsageDays(raw) {
			const days = {}
			if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return days
			for (const [key, bucket] of Object.entries(raw)) {
				if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue
				if (bucket === null || typeof bucket !== 'object' || Array.isArray(bucket)) continue
				const normalizedBucket = {
					requests: countOf(bucket.requests),
					failures: countOf(bucket.failures),
					input: countOf(bucket.input),
					output: countOf(bucket.output),
					cacheRead: countOf(bucket.cacheRead),
					cacheWrite: countOf(bucket.cacheWrite),
				}
				if (bucket.models !== null && typeof bucket.models === 'object' && !Array.isArray(bucket.models) && Object.keys(bucket.models).length > 0) {
					normalizedBucket.models = normalizeUsageModels(bucket.models)
				}
				days[key] = normalizedBucket
			}
			return days
		}

		/** One account row of the snapshot, with every metric defaulted. */
		function normalizeUsageAccount(raw) {
			if (raw === null || typeof raw !== 'object') return undefined
			const ref = asString(raw.ref)
			const providerId = asString(raw.providerId)
			if (ref === undefined || ref.length === 0) return undefined
			if (providerId === undefined || providerId.length === 0) return undefined
			const lastUsedAt = countOf(raw.lastUsedAt)
			const lastError = raw.lastError !== null && typeof raw.lastError === 'object'
				? { code: asString(raw.lastError.code) ?? '', at: countOf(raw.lastError.at) }
				: undefined
			return {
				providerId,
				providerName: asString(raw.providerName) ?? providerId,
				ref,
				label: asString(raw.label) ?? ref,
				active: raw.active === true,
				requests: countOf(raw.requests),
				failures: countOf(raw.failures),
				switches: countOf(raw.switches),
				input: countOf(raw.input),
				output: countOf(raw.output),
				cacheRead: countOf(raw.cacheRead),
				cacheWrite: countOf(raw.cacheWrite),
				reasoning: countOf(raw.reasoning),
				lastUsedAt: lastUsedAt > 0 ? lastUsedAt : undefined,
				lastError,
				days: normalizeUsageDays(raw.days),
				models: normalizeUsageModels(raw.models),
			}
		}

		/**
		 * One quota meter of a balance entry: the percentage the page draws as a
		 * bar, plus the dollars and the reset time it can also show. The percentage
		 * may be absent on the wire, so it is derived from the dollar pair; a meter
		 * carrying neither is dropped rather than drawn as an empty, meaningless bar.
		 * @param raw - one `meters[]` entry of the Host's wire shape.
		 * @returns {object|undefined} a normalized meter, or undefined.
		 */
		function normalizeUsageMeter(raw) {
			if (raw === null || typeof raw !== 'object') return undefined
			const id = asString(raw.id)
			const modelQuota = id?.startsWith('gemini:') === true
			const agentQuota = id?.startsWith('google:') === true
			if (id === undefined || (!modelQuota && !agentQuota && !Object.hasOwn(GAUGE_LABEL_KEYS, id))) return undefined
			const usedUSD = finiteNumber(raw.usedUSD)
			const limitUSD = finiteNumber(raw.limitUSD)
			const reported = finiteNumber(raw.percent)
			const derived = usedUSD === undefined || limitUSD === undefined || limitUSD <= 0 ? undefined : (usedUSD / limitUSD) * 100
			const percent = reported ?? derived
			if (percent === undefined) return undefined
			return {
				id,
				...((modelQuota || agentQuota) && asString(raw.label) !== undefined ? { label: asString(raw.label).slice(0, 120) } : {}),
				percent: Math.min(100, Math.max(0, percent)),
				usedUSD,
				limitUSD,
				resetsAt: asString(raw.resetsAt) ?? '',
				status: asString(raw.status) ?? '',
			}
		}

		/** One provider's balance probe result: fields, meters, when it was fetched, or its error. */
		function normalizeUsageBalance(raw) {
			if (raw === null || typeof raw !== 'object') return undefined
			const ok = raw.ok === true
			const stale = !ok && raw.stale === true
			const fields = Array.isArray(raw.fields)
				? raw.fields
					.filter((field) => field !== null && typeof field === 'object')
					.slice(0, 12)
					.map((field) => ({ key: asString(field.key) ?? '', value: asString(field.value) ?? '' }))
					.filter((field) => field.key.length > 0)
				: []
			// A failed refresh may carry the last good reading marked stale; keep
			// drawing those meters while the availability icon reports the warning.
			const meters = (ok || stale) && Array.isArray(raw.meters)
				? raw.meters
					.map(normalizeUsageMeter)
					.filter((meter) => meter !== undefined)
					.sort((left, right) => {
						const rank = (id) => GAUGE_IDS.indexOf(id) < 0 ? GAUGE_IDS.length : GAUGE_IDS.indexOf(id)
						return rank(left.id) - rank(right.id)
					})
					.slice(0, 8)
				: []
			return {
				kind: asString(raw.kind) ?? '',
				ok,
				stale,
				fetchedAt: countOf(raw.fetchedAt),
				lastOkAt: countOf(raw.lastOkAt),
				fields,
				meters,
			}
		}

		/** One provider row of the snapshot. */
		function normalizeUsageProvider(raw) {
			if (raw === null || typeof raw !== 'object') return undefined
			const id = asString(raw.id)
			if (id === undefined || id.length === 0) return undefined
			return {
				id,
				name: asString(raw.name) ?? id,
				catalog: raw.catalog === true,
				balanceKind: asString(raw.balanceKind) ?? '',
				activeRef: asString(raw.activeRef) ?? '',
			}
		}

		/**
		 * The whole snapshot: providers, accounts, balances, and its own update time.
		 * Any array or object may be missing and reads as empty, and a balance entry
		 * keyed by a route the page does not show simply never gets looked up.
		 * @param raw - the JSON body the Host answered with.
		 * @returns {object} a normalized snapshot.
		 */
		function normalizeUsageSnapshot(raw) {
			const value = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
			const providers = Array.isArray(value.providers)
				? value.providers.map(normalizeUsageProvider).filter((provider) => provider !== undefined)
				: []
			const accounts = Array.isArray(value.accounts)
				? value.accounts.map(normalizeUsageAccount).filter((account) => account !== undefined)
				: []
			const balances = {}
			if (value.balances !== null && typeof value.balances === 'object' && !Array.isArray(value.balances)) {
				for (const [rawKey, entry] of Object.entries(value.balances)) {
					const balance = normalizeUsageBalance(entry)
					if (balance === undefined) continue
					// The wire contract keys a balance `<providerId>::<ref>`; a Host that
					// serves its ledger keys verbatim separates them with a NUL byte
					// instead, so both spellings resolve to the same lookup below.
					balances[rawKey.replace('\u0000', '::')] = balance
				}
			}
			return { updatedAt: countOf(value.updatedAt), providers, accounts, balances }
		}

		/**
 * One account's ledger slice for the settings page: its today totals and its
 * balance entry, looked up by `(providerId, ref)` in the normalized snapshot.
 * @param data - a normalized snapshot, or null before the first read.
 * @param providerId - the provider row the account belongs to.
 * @param account - the configured account.
 * @returns {object|undefined} `{ totals, balance }`, or undefined without data.
 */
function usageSlice(data, providerId, account) {
  if (data === null || data === undefined) return undefined
  const entry = data.accounts.find((candidate) => candidate.providerId === providerId && candidate.ref === account.ref)
  return {
    totals: entry === undefined ? undefined : usageTotals([entry], Date.now()),
    balance: usageBalanceOf(data, providerId, account.ref),
  }
}

/** The balance entry of one provider's active account, keyed as the snapshot normalizes it. */
		function usageBalanceOf(data, providerId, ref) {
			return ref.length === 0 ? undefined : data.balances[`${providerId}::${ref}`]
		}

		/**
		 * Group providers with their accounts, then sort groups by display name.
		 * An account whose provider row is missing (an older Host, or a route added
		 * mid-request) gets a group of its own instead of disappearing from the page.
		 * @param data - a normalized snapshot.
		 * @returns {Array<object>} one entry per provider, each carrying `accounts`.
		 */
		function usageGroups(data) {
			const groups = []
			const byId = new Map()
			for (const provider of data.providers) {
				const group = { id: provider.id, name: provider.name, catalog: provider.catalog, activeRef: provider.activeRef, accounts: [] }
				byId.set(group.id, group)
				groups.push(group)
			}
			for (const account of data.accounts) {
				let group = byId.get(account.providerId)
				if (group === undefined) {
					group = { id: account.providerId, name: account.providerName, catalog: false, activeRef: '', accounts: [] }
					byId.set(group.id, group)
					groups.push(group)
				}
				group.accounts.push(account)
				if (group.activeRef.length === 0 && account.active) group.activeRef = account.ref
				// A provider row that never named itself takes the account's own name.
				if (group.name === group.id && account.providerName !== account.providerId) group.name = account.providerName
			}
			return groups.sort(compareProviderNames)
		}

		/**
		 * Today's requests, tokens (input + output), and failures, summed across
		 * every managed account. Only day buckets count: an account's lifetime
		 * totals are not today's numbers.
		 * @param accounts - every normalized account row.
		 * @param at - the moment "today" is measured from.
		 */
		function usageTotals(accounts, at) {
			const key = dayKey(at)
			const totals = { requests: 0, tokens: 0, failures: 0 }
			for (const account of accounts) {
				const bucket = account.days[key]
				if (bucket === undefined) continue
				totals.requests += bucket.requests
				totals.tokens += bucket.input + bucket.output
				totals.failures += bucket.failures
			}
			return totals
		}

		/** Tokens (input + output) one account used over the trailing `days` days. */
		function recentTokens(account, at, days = RECENT_DAYS) {
			let tokens = 0
			for (let offset = 0; offset < days; offset += 1) {
				const bucket = account.days[dayKeyBefore(at, offset)]
				if (bucket !== undefined) tokens += bucket.input + bucket.output
			}
			return tokens
		}

		/** One bucket per chart day, oldest first, with the date the bar stands for. */
		function chartBuckets(account, at, days = CHART_DAYS) {
			const buckets = []
			for (let offset = days - 1; offset >= 0; offset -= 1) {
				const date = dayKeyBefore(at, offset)
				const bucket = account.days[date]
				buckets.push({ date, tokens: bucket === undefined ? 0 : bucket.input + bucket.output })
			}
			return buckets
		}

		/** The localized label of one balance field key; an unknown key stays verbatim. */
		function balanceFieldLabel(t, key) {
			return Object.hasOwn(BALANCE_FIELD_KEYS, key) ? t(BALANCE_FIELD_KEYS[key]) : key
		}

		/** A balance value: an epoch or ISO timestamp of a date-like key becomes local time. */
		function balanceFieldValue(key, value) {
			const dateLike = key === 'resetAt' || key === 'expiresAt' || /Reset$/.test(key)
			if (dateLike && /^\d{12,}$/.test(value)) {
				const formatted = formatDateTime(Number(value))
				if (formatted.length > 0) return formatted
			}
			if (dateLike && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
				const parsed = Date.parse(value)
				if (Number.isFinite(parsed)) {
					const formatted = formatDateTime(parsed)
					if (formatted.length > 0) return formatted
				}
			}
			return value
		}

		/** Whether any balance probe in this snapshot failed, for the transient status line. */
		function hasBalanceErrors(data) {
			if (data === null || data === undefined) return undefined
			for (const balance of Object.values(data.balances)) {
				if (balance.ok !== true) return true
			}
			return undefined
		}

		/**
		 * One inline message for a failed route call: the store classifies, the page
		 * localizes. Never throws, whatever the store recorded.
		 * @param t - the page's locale reader.
		 * @param error - the store's classified error.
		 * @returns {string} the text of the error line.
		 */
		function usageErrorText(t, error) {
			if (error === null || error === undefined) return ''
			if (error.kind === 'http') return copy(t('usageHttpError'), { status: error.status })
			if (error.kind === 'network') return copy(t('usageNetworkError'), { message: error.message === undefined ? '' : error.message })
			return t('usageInvalidBody')
		}

		/**
		 * Read one exact Fetch route as JSON, classifying every failure the page can
		 * render instead of throwing: `unsupported` for a 404 (a Host without the
		 * route), `http` for any other non-2xx answer, `body` for a non-JSON body,
		 * and `network` for a rejected fetch.
		 * @param url - same-origin route path.
		 * @param init - fetch init (method, headers).
		 * @returns {Promise<object>} `{ kind: 'ok', body }` or one classified failure.
		 */
		async function readJsonRoute(url, init) {
			if (typeof fetch !== 'function') return { kind: 'network', message: 'fetch is unavailable' }
			let response
			try {
				response = await fetch(url, init)
			} catch (error) {
				return { kind: 'network', message: messageOf(error) }
			}
			if (response === null || typeof response !== 'object') return { kind: 'network', message: 'fetch is unavailable' }
			if (response.status === 404) return { kind: 'unsupported' }
			if (response.ok !== true) return { kind: 'http', status: typeof response.status === 'number' ? response.status : 0 }
			try {
				return { kind: 'ok', body: await response.json() }
			} catch {
				return { kind: 'body' }
			}
		}

		/** GET the usage snapshot the Host serves on this page's origin. */
		async function readUsageSnapshot() {
			const result = await readJsonRoute(USAGE_URL, { method: 'GET', headers: { accept: 'application/json' }, credentials: 'same-origin' })
			return result.kind === 'ok' ? { kind: 'ok', data: normalizeUsageSnapshot(result.body) } : result
		}

		/** POST to re-probe provider balances; the Host answers with a fresh snapshot. */
		async function refreshProviderBalances() {
			const result = await readJsonRoute(BALANCE_URL, { method: 'POST', headers: { accept: 'application/json' }, credentials: 'same-origin' })
			return result.kind === 'ok' ? { kind: 'ok', data: normalizeUsageSnapshot(result.body) } : result
		}

		/**
		 * The usage page's single immutable snapshot. It owns both route reads, so
		 * the component never touches `fetch` itself and a failed refresh replaces
		 * one field instead of the tree.
		 */
		class UsageStore {
			constructor(loader, balanceLoader) {
				this.loader = loader
				this.balanceLoader = balanceLoader
				this.listeners = new Set()
				/** One in-flight read at a time: a poll never stacks behind a slow Host. */
				this.pending = false
				this.reloadQueued = false
				this.balancePending = false
				/** Whether the page has been on screen, which gates polling. */
				this.opened = false
				this.snapshot = Object.freeze({
					status: 'idle',
					loading: false,
					data: null,
					error: null,
					fetchedAt: 0,
					balancePending: false,
				})
				this.getSnapshot = () => this.snapshot
				this.subscribe = (listener) => {
					this.listeners.add(listener)
					return () => {
						this.listeners.delete(listener)
					}
				}
			}
			/** Publish a replaced snapshot and wake every subscriber. */
			update(patch) {
				this.snapshot = Object.freeze({ ...this.snapshot, ...patch })
				for (const listener of [...this.listeners]) {
					try {
						listener()
					} catch {
						// A subscriber that throws must not stop the others.
					}
				}
			}
			/** The page mounted: read once, or re-read when the last read is stale. */
			markOpened() {
				this.opened = true
				if (this.pending) return
				if (this.snapshot.status === 'idle' || this.snapshot.status === 'unsupported') {
					void this.load()
					return
				}
				// A snapshot the poll just wrote is reused when the page reopens at once.
				if (this.snapshot.fetchedAt === 0 || Date.now() - this.snapshot.fetchedAt >= 1000) void this.load()
			}
			/** Whether the poll may ask again: a Host without the route is not retried on a timer. */
			shouldPoll() {
				return this.snapshot.status !== 'unsupported'
			}
			/**
			 * Read the snapshot. A failure keeps the last good data and records the
			 * classified error next to it, so the page shows stale numbers plus one
			 * inline warning instead of blanking.
			 * @param options - `{ silent: true }` for a background poll (no spinner).
			 */
			async load(options) {
				const silent = options !== null && typeof options === 'object' && options.silent === true
				if (this.pending) {
					this.reloadQueued = true
					return
				}
				this.pending = true
				if (!silent) this.update({ loading: true })
				try {
					let result
					try {
						result = await this.loader()
					} catch (error) {
						result = { kind: 'network', message: messageOf(error) }
					}
					if (result.kind === 'ok') {
						this.update({ loading: false, status: 'ready', data: result.data, error: null, fetchedAt: Date.now() })
					} else if (result.kind === 'unsupported') {
						this.update({ loading: false, status: 'unsupported', error: null, fetchedAt: Date.now() })
					} else {
						this.update({
							loading: false,
							status: this.snapshot.data === null ? 'error' : 'ready',
							error: { kind: result.kind, status: result.status, message: result.message },
						})
					}
				} finally {
					this.pending = false
					if (this.reloadQueued) {
						this.reloadQueued = false
						void this.load({ silent: true })
					}
				}
			}
			/**
			 * Ask the Host to re-probe provider balances, then adopt the snapshot it
			 * answers with. The caller renders the outcome; a refusal is not a throw.
			 * @returns {Promise<object>} `{kind:'ok'|'unsupported'|'failed'|'busy'}`.
			 */
			async refreshBalances() {
				if (this.balancePending) return { kind: 'busy' }
				this.balancePending = true
				this.update({ balancePending: true })
				let result
				try {
					result = await this.balanceLoader()
				} catch (error) {
					result = { kind: 'network', message: messageOf(error) }
				}
				this.balancePending = false
				if (result.kind === 'ok') {
					this.update({ balancePending: false, status: 'ready', loading: false, data: result.data, error: null, fetchedAt: Date.now() })
					return { kind: 'ok', data: result.data }
				}
				this.update({ balancePending: false })
				if (result.kind === 'unsupported') return { kind: 'unsupported' }
				return { kind: 'failed', error: { kind: result.kind, status: result.status, message: result.message } }
			}
		}

		/** Build one usage page store bound to the Host's two routes. */
		function createUsageStore() {
			return new UsageStore(readUsageSnapshot, refreshProviderBalances)
		}
		//#endregion

		//#region shared UI
		/** Render inside a body portal when the module registry offers react-dom. */
		function portal(node) {
			if (reactDom !== undefined && typeof document !== 'undefined' && document.body !== null) return reactDom.createPortal(node, document.body)
			return node
		}
		/** Official compact DSH tooltip for a short, single-line hint. */
		function HintTooltip({ label, children, side = 'top', maxWidth = 320 }) {
			return h(DshTooltip, { label, side, portal: true, delayMs: 250, focusDelayMs: 0, maxWidth }, children)
		}
		/**
		 * Break a long two-clause status at its first punctuation mark instead of
		 * letting the narrow card split a Chinese word or leave a short orphan.
		 */
		function cardStatusText(status) {
			const text = String(status)
			if (text.includes('\n')) return text
			const match = text.match(/^(.+?[.。，,;；])\s*(.+)$/)
			return match === null ? text : `${match[1]}\n${match[2]}`
		}
		/** Theme-surface rich content shared by the official HoverCard instances. */
		function HoverDetails({ title, caption, status, tone = 'info', description, rows = [] }) {
			return h('div', { className: 'ph-details' },
				title === undefined ? null : h('div', { className: 'ph-title' }, title),
				caption === undefined ? null : h('div', { className: 'ph-caption' }, caption),
				status === undefined ? null : h('div', { className: 'ph-status', 'data-tone': tone },
					h('span', { className: 'ph-dot', 'aria-hidden': 'true' }), h('span', { className: 'ph-statusText' }, cardStatusText(status))),
				description === undefined ? null : h('p', { className: 'ph-description' }, description),
				rows.length === 0 ? null : h('dl', { className: 'ph-rows' }, rows.filter((row) => row[1] !== undefined && row[1] !== '').map(([label, value]) => h(React.Fragment, { key: label },
					h('dt', null, label),
					h('dd', null, Array.isArray(value)
						? value.filter((part) => part !== undefined && part !== '').map((part, index) => h('span', { key: index, className: 'ph-rowLine' }, part))
						: value)))))
		}
		/** A configured/missing key dot with a spoken label. */
		function StatusDot({ on, label }) {
			return h('span', { className: cx('pa-dot', on ? 'pa-dotOn' : 'pa-dotOff'), role: 'img', 'aria-label': label })
		}
		/** One labeled field; the label is bound to the control by id. */
		function Field({ id, label, hint, children }) {
			return h('div', { className: 'pa-field' },
				h('label', { className: 'pa-label', htmlFor: id }, label),
				children,
				hint === undefined ? null : h('p', { className: 'pa-hint' }, hint))
		}
		/** Write-only secret input with a reveal toggle. */
		function KeyInput({ id, value, onChange, disabled, t, placeholder, autoFocus }) {
			const [revealedValue, setRevealedValue] = React.useState(undefined)
			const revealed = value.length > 0 && revealedValue === value
			return h('div', { className: 'pa-keyWrap' },
				h('input', {
					id,
					className: cx('pa-input', value.length > 0 && 'pa-keyFilled'),
					type: revealed ? 'text' : 'password',
					autoComplete: 'new-password',
					autoCapitalize: 'off',
					autoCorrect: 'off',
					spellCheck: false,
					value,
					disabled,
					placeholder,
					'data-autofocus': autoFocus === true ? '' : undefined,
					onChange: (event) => {
						setRevealedValue(undefined)
						onChange(event.target.value)
					},
				}),
				value.length === 0 ? null : h('button', {
					type: 'button',
					className: 'pa-keyToggle',
					'aria-label': t(revealed ? 'keyHide' : 'keyReveal'),
					'aria-pressed': revealed,
					disabled,
					onClick: () => setRevealedValue(revealed ? undefined : value),
				}, h('svg', {
					width: 16,
					height: 16,
					viewBox: '0 0 16 16',
					fill: 'none',
					stroke: 'currentColor',
					strokeWidth: 1.3,
					strokeLinecap: 'round',
					'aria-hidden': 'true',
				}, h('path', { d: revealed ? 'M1.5 8C2.9 5.25 5.25 3.5 8 3.5C10.75 3.5 13.1 5.25 14.5 8C13.1 10.75 10.75 12.5 8 12.5C5.25 12.5 2.9 10.75 1.5 8ZM2.5 2.5L13.5 13.5' : 'M1.5 8C2.9 5.25 5.25 3.5 8 3.5C10.75 3.5 13.1 5.25 14.5 8C13.1 10.75 10.75 12.5 8 12.5C5.25 12.5 2.9 10.75 1.5 8ZM10 8C10 9.1 9.1 10 8 10C6.9 10 6 9.1 6 8C6 6.9 6.9 6 8 6C9.1 6 10 6.9 10 8Z' }))))
		}
		/** The host switch: a real button with role="switch". */
		function Switch({ checked, onChange, label, disabled }) {
			return h('button', {
				type: 'button',
				role: 'switch',
				'aria-checked': checked,
				'aria-label': label,
				disabled,
				className: 'pa-switch',
				onClick: () => onChange(!checked),
			}, h('span', { className: 'pa-thumb' }))
		}
		const LOAD_BALANCE_TITLE = '多账号负载均衡'
		const LOAD_BALANCE_HINT = '新会话轮询使用不同账号，同会话保持绑定'
		function LoadBalanceRow({ testAttribute, testValue = 'true', checked = false, disabled = false, onToggle }) {
			const attrs = {
				style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', minWidth: 0 },
			}
			attrs[testAttribute] = testValue
			return h('div', attrs,
				h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 180px', minWidth: 0 } },
					h('p', { className: 'pa-cardTitle', style: { margin: 0, overflowWrap: 'anywhere' } }, LOAD_BALANCE_TITLE),
					h('p', { className: 'pa-hint', style: { margin: 0, overflowWrap: 'anywhere' } }, LOAD_BALANCE_HINT)),
				h(Switch, {
					checked: checked === true,
					onChange: (next) => { if (typeof onToggle === 'function') onToggle(next === true) },
					label: LOAD_BALANCE_TITLE,
					disabled: disabled === true,
				}))
		}
		/** A checkbox row for a destructive dialog's optional key deletion. */
		function CheckRow({ t, checked, onChange, disabled }) {
			const id = React.useId()
			return h('div', { className: 'pa-field' },
				h('label', { className: 'pa-check', htmlFor: id },
					h('input', { id, type: 'checkbox', checked, disabled, onChange: (event) => onChange(event.target.checked) }),
					h('span', null, t('removeCredential'))),
				h('p', { className: 'pa-hint' }, t('removeCredentialHint')))
		}
		/**
		 * A self-contained modal: overlay, centered surface, title, body, footer.
		 * Escape closes it (unless a write is in flight), Tab stays inside, focus
		 * moves to the first marked control and returns to the opener on close.
		 */
		function Modal({ t, title, description, onClose, busy, children, footer }) {
			const titleId = React.useId()
			const dialogRef = React.useRef(null)
			/**
			 * Keep the latest close/busy handlers in a ref: they change identity on
			 * every keystroke in a dialog, and re-running the focus effect would
			 * steal focus from the field being typed into.
			 */
			const handlers = React.useRef({ onClose, busy })
			handlers.current = { onClose, busy }
			React.useEffect(() => {
				const opener = document.activeElement
				const dialog = dialogRef.current
				const initial = dialog?.querySelector('[data-autofocus]') ?? dialog
				if (initial !== null && typeof initial?.focus === 'function') initial.focus()
				const onKeyDown = (event) => {
					const current = dialogRef.current
					if (current === null) return
					if (event.key === 'Escape' && !event.shiftKey) {
						event.preventDefault()
						if (!handlers.current.busy) handlers.current.onClose()
						return
					}
					if (event.key !== 'Tab') return
					const focusable = [...current.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
						.filter((element) => element.closest('[hidden]') === null)
					if (focusable.length === 0) {
						event.preventDefault()
						current.focus()
						return
					}
					const first = focusable[0]
					const last = focusable[focusable.length - 1]
					if (!current.contains(document.activeElement)) {
						event.preventDefault()
						first.focus()
						return
					}
					if (event.shiftKey && document.activeElement === first) {
						event.preventDefault()
						last.focus()
					} else if (!event.shiftKey && document.activeElement === last) {
						event.preventDefault()
						first.focus()
					}
				}
				document.addEventListener('keydown', onKeyDown, true)
				return () => {
					document.removeEventListener('keydown', onKeyDown, true)
					if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
				}
			}, [])
			return portal(h('div', { className: 'pa-overlay' },
				h('div', { className: 'pa-mask', 'aria-hidden': 'true', onClick: () => { if (!busy) onClose() } }),
				h('div', { ref: dialogRef, className: 'pa-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabIndex: -1 },
					h('div', { className: 'pa-dialogContent' },
						h('div', { className: 'pa-dialogHead' },
							h('h2', { className: 'pa-dialogTitle', id: titleId }, title),
							h('button', { type: 'button', className: 'pa-close', 'aria-label': t('close'), disabled: busy, onClick: onClose },
								h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', 'aria-hidden': 'true' },
									h('path', { d: 'M3 3l8 8M11 3l-8 8' })))),
						description === undefined ? null : h('p', { className: 'pa-dialogDesc' }, description),
						h('div', { className: 'pa-dialogBody' }, children)),
					footer === undefined ? null : h('div', { className: 'pa-dialogActions' }, footer))))
		}
		/** Cancel and confirm pair shared by every dialog. */
		function DialogActions({ t, busy, confirmLabel, busyLabel, onCancel, onConfirm, danger, confirmDisabled }) {
			return h(React.Fragment, null,
				h('button', { type: 'button', className: 'pa-btnSecondary', disabled: busy, onClick: onCancel }, t('cancel')),
				h('button', {
					type: 'button',
					className: danger ? 'pa-btnDanger' : 'pa-btnPrimary',
					disabled: busy || confirmDisabled === true,
					onClick: onConfirm,
				}, busy ? t(busyLabel ?? 'saving') : t(confirmLabel)))
		}
		//#endregion

		//#region dialogs
		/** Add or edit one account of a provider. */
		function AccountDialog({ t, state, operations, controller, request, onClose, onSaved }) {
			const editing = request.kind === 'account-edit'
			const provider = state.providers[request.providerIndex]
			const account = editing ? provider?.accounts[request.accountIndex] : undefined
			const fieldId = React.useId()
			const fallbackRef = editing ? account?.ref ?? '' : nextAccountRef(provider, state.routes[provider?.id ?? ''])
			const [label, setLabel] = React.useState(editing ? account?.label ?? '' : defaultAccountLabel(t, provider))
			const [ref, setRef] = React.useState(fallbackRef)
			const [key, setKey] = React.useState('')
			const [advanced, setAdvanced] = React.useState(false)
			const [busy, setBusy] = React.useState(false)
			const [error, setError] = React.useState(null)
			if (provider === undefined || (editing && account === undefined)) return null
			const routeMissing = asString(state.routes[provider.id]?.apiKeyEnv) === undefined
			const submit = async () => {
				if (busy) return
				if (state.status !== 'ready' || state.writable !== true) {
					setError('提供商列表仍在加载，请稍候再保存。')
					return
				}
				setBusy(true)
				setError(null)
				const result = editing
					? await operations.updateAccount({ providerIndex: request.providerIndex, accountIndex: request.accountIndex, provider, account, label, key })
					: await operations.addAccount({ providerIndex: request.providerIndex, provider, label, key, ref, activate: routeMissing })
				setBusy(false)
				if (result.kind === 'ok') {
					onSaved(t(editing ? 'accountSaved' : 'accountAdded'))
					return
				}
				if (result.kind === 'conflict') {
					setError(t('conflict'))
					await controller.load()
					return
				}
				setError(result.key === undefined ? result.message ?? '' : t(result.key))
			}
			return h(Modal, {
				t,
				title: t(editing ? 'editAccountTitle' : 'addAccountTitle'),
				description: `${provider.name} · ${provider.id}`,
				onClose,
				busy,
				footer: h(DialogActions, { t, busy, confirmLabel: 'saveAccount', onCancel: onClose, onConfirm: submit }),
			},
				h(Field, { id: `${fieldId}-label`, label: t('accountLabel') },
					h('input', {
						id: `${fieldId}-label`,
						className: 'pa-input',
						type: 'text',
						value: label,
						disabled: busy,
						placeholder: t('accountLabelPlaceholder'),
						'data-autofocus': '',
						onChange: (event) => setLabel(event.target.value),
					})),
				h(Field, { id: `${fieldId}-key`, label: t('accountKey'), hint: editing ? t('accountKeyKeep') : undefined },
					h(KeyInput, { id: `${fieldId}-key`, value: key, onChange: setKey, disabled: busy, t, placeholder: t('accountKeyPlaceholder') })),
				editing
					? h('p', { className: 'pa-hint' }, `${t('accountRef')}: ${account.ref}`)
					: h('div', null,
						h('button', {
							type: 'button',
							className: 'pa-disclosure',
							'aria-expanded': advanced,
							onClick: () => setAdvanced(!advanced),
						}, t('advanced')),
						advanced ? h('div', { className: 'pa-advanced' },
							h(Field, { id: `${fieldId}-ref`, label: t('accountRef'), hint: t('accountRefHint') },
								h('input', {
									id: `${fieldId}-ref`,
									className: 'pa-input',
									type: 'text',
									value: ref,
									disabled: busy,
									spellCheck: false,
									autoCapitalize: 'off',
									onChange: (event) => setRef(event.target.value),
								}))) : null),
				error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error))
		}

		/**
		 * Add or re-authenticate a Google Gemini account. Google returns a code to
		 * the official redirect page; the Host keeps the PKCE verifier and exchanges
		 * the pasted code for tokens stored under this account's own credential ref.
		 */
		function GeminiAccountDialog({ t, state, operations, controller, request, onClose, onSaved }) {
			const provider = state.providers[request.providerIndex]
			const existing = request.account
			const editing = existing !== undefined
			const credentialRef = existing?.ref ?? nextOAuthRef(provider, GEMINI_REF)
			const fieldId = React.useId()
			const [label, setLabel] = React.useState(existing?.label ?? '')
			const [status, setStatus] = React.useState('idle')
			const [login, setLogin] = React.useState(null)
			const [code, setCode] = React.useState('')
			const [error, setError] = React.useState(null)
			const [busy, setBusy] = React.useState(false)
			const mounted = React.useRef(true)
			const autoStarted = React.useRef(false)
			React.useEffect(() => () => { mounted.current = false }, [])
			const start = async () => {
				if (busy || status === 'starting' || status === 'exchanging') return
				setStatus('starting')
				setError(null)
				setCode('')
				try {
					const response = await fetch(GEMINI_URL + '/start', { method: 'POST', credentials: 'same-origin' })
					const body = await response.json()
					const next = body?.login
					if (!mounted.current) return
					if (!response.ok || body?.ok !== true || next === null || typeof next !== 'object' || typeof next.authUrl !== 'string' || typeof next.flowId !== 'string') {
						setStatus('failed')
						setError(body?.error ?? t('geminiLoginFailed'))
						return
					}
					if (next.browserOpened !== true && typeof window !== 'undefined' && typeof window.open === 'function') {
						try { window.open(next.authUrl, '_blank', 'noopener,noreferrer') } catch {}
					}
					setLogin(next)
					setStatus('waiting')
				} catch (caught) {
					if (!mounted.current) return
					setStatus('failed')
					setError(messageOf(caught))
				}
			}
			React.useEffect(() => {
				if (autoStarted.current) return
				autoStarted.current = true
				void start()
			}, [])
			const complete = async () => {
				if (busy || login === null || code.trim().length === 0) return
				setBusy(true)
				setStatus('exchanging')
				setError(null)
				const failedKey = 'geminiLoginFailed'
				try {
					const response = await fetch(GEMINI_URL + '/complete', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ flowId: login.flowId, code: code.trim(), ref: credentialRef }),
					})
					const result = await response.json()
					if (!mounted.current) return
					if (result?.duplicate === true || !response.ok || result?.ok !== true) {
						setBusy(false)
						setStatus('waiting')
						setError(result?.error ?? result?.message ?? t(failedKey))
						return
					}
					const tokens = result.tokens ?? {}
					const verified = geminiIdentityLabel(tokens.email, tokens.userId)
					const typed = label.trim()
					const unchanged = editing && typed === existing.label
					const autoLabel = editing && /@|^Gemini(?: · | account| 账号)/i.test(existing.label)
					const savedLabel = unchanged
						? (verified !== undefined && autoLabel ? verified : existing.label)
						: (typed.length > 0 ? typed : (verified ?? existing?.label ?? t('geminiAccount')))
					const written = editing
						? await operations.updateAccount({
							providerIndex: request.providerIndex,
							accountIndex: request.accountIndex,
							provider,
							account: existing,
							label: savedLabel,
							key: '',
						})
						: await operations.addOAuthAccount({ providerIndex: request.providerIndex, provider, label: savedLabel, ref: credentialRef })
					if (!mounted.current) return
					setBusy(false)
					if (written.kind === 'ok') {
						onSaved(t(editing ? 'accountSaved' : 'accountAdded'))
						return
					}
					setStatus('failed')
					setError(written.kind === 'conflict' ? t('conflict') : (written.message ?? t(failedKey)))
					if (written.kind === 'conflict') await controller.load()
				} catch (caught) {
					if (!mounted.current) return
					setBusy(false)
					setStatus('waiting')
					setError(messageOf(caught))
				}
			}
			const waiting = status === 'starting' || status === 'waiting' || status === 'exchanging'
			const signInLabel = busy ? t('geminiCompleting') : (login === null ? t('grokLogin') : t('geminiComplete'))
			return h(Modal, {
				t,
				title: t(editing ? 'grokRelogin' : 'addAccountTitle'),
				description: editing
					? copy(t('oauthReauthDescription'), { provider: provider.name })
					: copy(t('oauthAddDescription'), { provider: provider.name }),
				onClose,
				busy,
				footer: h(React.Fragment, null,
					h('button', { type: 'button', className: 'pa-btnSecondary', disabled: busy, onClick: onClose }, t('cancel')),
					login !== null && busy ? null : h('button', {
						type: 'button',
						className: 'pa-btnSecondary',
						disabled: busy || status === 'starting',
						onClick: () => { void start() },
					}, login === null ? t('grokLogin') : t('grokRelogin')),
					login === null ? null : h('button', {
						type: 'button',
						className: 'pa-btnPrimary',
						disabled: busy || code.trim().length === 0,
						onClick: () => { void complete() },
					}, signInLabel)),
			},
				h('p', { className: 'pa-hint' }, t('geminiOauthExplain')),
				h(Field, { id: `${fieldId}-label`, label: t('accountLabel') },
					h('input', {
						id: `${fieldId}-label`,
						className: 'pa-input',
						type: 'text',
						value: label,
						disabled: waiting,
						placeholder: t('geminiAccount'),
						'data-autofocus': '',
						onChange: (event) => setLabel(event.target.value),
					})),
				login === null ? null : h(React.Fragment, null,
					h('p', { className: 'pa-hint' }, t('geminiWaiting')),
					h(Field, { id: `${fieldId}-code`, label: t('geminiCodeLabel') },
						h('input', {
							id: `${fieldId}-code`,
							className: 'pa-input',
							type: 'text',
							value: code,
							disabled: busy,
							spellCheck: false,
							autoCapitalize: 'off',
							autoComplete: 'off',
							placeholder: t('geminiCodePlaceholder'),
							onChange: (event) => setCode(event.target.value),
						})),
					h('div', { className: 'pah-loginFooter', style: { justifyContent: 'flex-start' } },
						h('a', { className: 'pah-loginFallback', href: login.authUrl, target: '_blank', rel: 'noreferrer' }, t('geminiOpenLink')))),
				error === null ? null : h('p', { className: 'pa-error', role: 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, error))
		}

		/**
		 * Add or re-authenticate one native OAuth account. The token bundle is written
		 * directly by the verified device flow under this account's own credential ref;
		 * the settings mutation stores only the account row and its display label.
		 */
		function OAuthAccountDialog({ t, state, operations, controller, request, onClose, onSaved }) {
			const provider = state.providers[request.providerIndex]
			const existing = request.account
			const editing = existing !== undefined
			const isGpt = provider.id === CHATGPT_PROVIDER
			const baseRef = isGpt ? CHATGPT_REF : GROK_REF
			const credentialRef = existing?.ref ?? nextOAuthRef(provider, baseRef)
			const endpoint = isGpt ? CHATGPT_URL : GROK_URL
			const fieldId = React.useId()
			const [label, setLabel] = React.useState(existing?.label ?? '')
			const [status, setStatus] = React.useState('idle')
			const [device, setDevice] = React.useState(null)
			const [error, setError] = React.useState(null)
			const [busy, setBusy] = React.useState(false)
			const [copiedCode, setCopiedCode] = React.useState(false)
			const timer = React.useRef(null)
			const mounted = React.useRef(true)
			const autoStarted = React.useRef(false)
			const stopPolling = () => {
				if (timer.current !== null) clearInterval(timer.current)
				timer.current = null
			}
			React.useEffect(() => () => {
				mounted.current = false
				stopPolling()
			}, [])
			const start = async () => {
				if (busy || status === 'starting' || status === 'waiting') return
				stopPolling()
				setStatus('starting')
				setError(null)
				setDevice(null)
				setCopiedCode(false)
				const failedKey = isGpt ? 'chatgptLoginFailed' : 'grokLoginFailed'
				try {
					const response = await fetch(endpoint + '/start', { method: 'POST', credentials: 'same-origin' })
					const body = await response.json()
					const next = body?.device
					if (!response.ok || body?.ok !== true || next === null || typeof next !== 'object' || typeof next.deviceCode !== 'string') {
						if (mounted.current) {
							setStatus('failed')
							setError(body?.error ?? t(failedKey))
						}
						return
					}
					if (!mounted.current) return
					const targetUrl = next.verificationUriComplete ?? next.verificationUri
					if (next.browserOpened !== true && targetUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
						try { window.open(targetUrl, '_blank', 'noopener,noreferrer') } catch {}
					}
					if (next.userCode && typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
						navigator.clipboard.writeText(next.userCode).then(() => { if (mounted.current) setCopiedCode(true) }).catch(() => {})
					}
					setDevice(next)
					setStatus('waiting')
					const deadline = Date.now() + (Number(next.expiresInMs) > 0 ? Number(next.expiresInMs) : 900_000)
					const tick = async () => {
						if (Date.now() > deadline) {
							stopPolling()
							if (mounted.current) {
								setDevice(null)
								setStatus('failed')
								setError(t('grokCodeExpired'))
							}
							return
						}
						try {
							const poll = await fetch(endpoint + '/poll', {
								method: 'POST',
								credentials: 'same-origin',
								headers: { 'content-type': 'application/json' },
								body: JSON.stringify({ deviceCode: next.deviceCode, ref: credentialRef }),
							})
							const result = await poll.json()
							if (result?.status === 'duplicate' || result?.duplicate === true) {
								stopPolling()
								if (mounted.current) {
									setDevice(null)
									setStatus('failed')
									setError(result.message ?? result.error ?? t(failedKey))
								}
								return
							}
							if (poll.ok && result?.ok === true && result.status === 'ok') {
								stopPolling()
								if (!mounted.current) return
								setDevice(null)
								setBusy(true)
								const tokens = result.tokens ?? {}
								const verified = isGpt ? chatgptIdentityLabel(tokens.email, tokens.userId) : grokIdentityLabel(tokens.email, tokens.userId)
								const typed = label.trim()
								const unchanged = editing && typed === existing.label
								const autoLabel = editing && /@|^(?:ChatGPT|Grok Build)(?: · | account| 账号)/i.test(existing.label)
								const savedLabel = unchanged
									? (verified !== undefined && autoLabel ? verified : existing.label)
									: (typed.length > 0 ? typed : (verified ?? existing?.label ?? (isGpt ? t('chatgptAccount') : t('grokAccount'))))
								const resultWrite = editing
									? await operations.updateAccount({
										providerIndex: request.providerIndex,
										accountIndex: request.accountIndex,
										provider,
										account: existing,
										label: savedLabel,
										key: '',
									})
									: await operations.addOAuthAccount({
										providerIndex: request.providerIndex,
										provider,
										label: savedLabel,
										ref: credentialRef,
									})
								if (!mounted.current) return
								setBusy(false)
								if (resultWrite.kind === 'ok') {
									onSaved(t(editing ? 'accountSaved' : 'accountAdded'))
									return
								}
								setStatus('failed')
								setError(resultWrite.kind === 'conflict' ? t('conflict') : (resultWrite.message ?? t(failedKey)))
								if (resultWrite.kind === 'conflict') await controller.load()
								return
							}
							if (result?.status === 'denied' || result?.status === 'failed' || result?.ok === false) {
								stopPolling()
								if (mounted.current) {
									setDevice(null)
									setStatus('failed')
									setError(result.message ?? result.error ?? t(failedKey))
								}
							}
						} catch {
							// Transient poll failures retry on the next interval until the deadline.
						}
					}
					timer.current = setInterval(() => { void tick() }, Math.max(2000, Number(next.intervalMs) || 5000))
				} catch (caught) {
					if (mounted.current) {
						setStatus('failed')
						setError(messageOf(caught))
					}
				}
			}
			React.useEffect(() => {
				if (autoStarted.current) return
				autoStarted.current = true
				void start()
			}, [])
			const waiting = status === 'starting' || status === 'waiting'
			const confirmLabel = status === 'failed' ? 'retry' : (editing ? 'grokRelogin' : 'addOAuthAccount')
			return h(Modal, {
				t,
				title: t(editing ? 'grokRelogin' : 'addAccountTitle'),
				description: editing
					? copy(t('oauthReauthDescription'), { provider: provider.name })
					: copy(t('oauthAddDescription'), { provider: provider.name }),
				onClose,
				busy,
				footer: h(React.Fragment, null,
					device === null ? null : h('a', {
						className: 'pah-loginFallback',
						style: { marginRight: 'auto' },
						href: device.verificationUriComplete ?? device.verificationUri,
						target: '_blank',
						rel: 'noreferrer',
					}, t('grokOpenLink')),
					h('button', { type: 'button', className: 'pa-btnSecondary', disabled: busy, onClick: onClose }, t('cancel')),
					status === 'failed' ? h('button', {
						type: 'button',
						className: 'pa-btnPrimary',
						disabled: busy,
						onClick: () => { void start() },
					}, t('retry')) : null),
			},
				h(Field, { id: `${fieldId}-label`, label: t('accountLabel') },
					h('input', {
						id: `${fieldId}-label`,
						className: 'pa-input',
						type: 'text',
						value: label,
						disabled: busy,
						placeholder: t(isGpt ? 'chatgptAccount' : 'grokAccount'),
						onChange: (event) => setLabel(event.target.value),
					})),
				device === null ? null : h('div', { className: 'pah-loginCodeRow' },
					h('code', { className: 'pah-loginCode' }, device.userCode),
					h('button', {
						type: 'button',
						className: 'ps-textBtn accent',
						onClick: () => {
							if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
								navigator.clipboard.writeText(device.userCode).then(() => { if (mounted.current) setCopiedCode(true) }).catch(() => {})
							}
						},
					}, copiedCode ? '已复制' : '复制设备码')),
				status === 'starting' ? h('p', { className: 'pa-hint', role: 'status' }, '正在打开官方登录页…') : null,
				status === 'waiting' ? h('p', { className: 'pa-hint', role: 'status' }, '已在浏览器中打开官方登录页，输入设备码完成授权后将自动返回。') : null,
				error === null ? null : h('p', { className: 'pa-error', role: 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, error))
		}

		/** Confirm deleting one account, optionally with its stored key. */
		function DeleteAccountDialog({ t, state, operations, controller, request, onClose, onSaved }) {
			const [busy, setBusy] = React.useState(false)
			const [removeCredential, setRemoveCredential] = React.useState(false)
			const [error, setError] = React.useState(null)
			const liveProvider = state?.providers?.[request.providerIndex] ?? request.provider
			const accounts = Array.isArray(liveProvider?.accounts) ? liveProvider.accounts : []
			const route = state?.routes?.[liveProvider?.id ?? request.provider?.id]
			const activeRef = asString(route?.apiKeyEnv)
			const active = accounts.find((account) => account.ref === activeRef) ?? accounts[0]
			const removed = request.account
			const isActive = active !== undefined && removed !== undefined && (active === removed || active.ref === removed.ref)
			const next = accounts.find((account) => account !== removed && account.ref !== removed?.ref) ?? accounts.find((account) => account.id !== removed?.id)
			const impact = accounts.length <= 1
				? '这是最后一个账号，移除后该提供商将无可用账号。'
				: isActive
					? `该账号为当前默认账号，移除后将自动切换为「${next?.label || next?.ref || ''}」。`
					: null
			const submit = async () => {
				if (busy) return
				setBusy(true)
				setError(null)
				const result = await operations.removeAccount({
					providerIndex: request.providerIndex,
					accountIndex: request.accountIndex,
					provider: request.provider,
					account: request.account,
					removeCredential,
				})
				setBusy(false)
				if (result.kind === 'ok') {
					onSaved(t('accountSaved'))
					return
				}
				if (result.kind === 'in-use') {
					setError(result.message)
					return
				}
				if (result.kind === 'conflict') {
					setError(t('conflict'))
					await controller.load()
					return
				}
				setError(result.message ?? '')
			}
			return h(Modal, {
				t,
				title: t('removeAccountTitle'),
				description: copy(t('removeAccountDescription'), { provider: request.provider.name }),
				onClose,
				busy,
				footer: h(DialogActions, {
					t,
					busy,
					confirmLabel: 'removeAccountConfirm',
					onCancel: onClose,
					onConfirm: submit,
					danger: true,
				}),
			},
				h('p', { className: 'pa-hint' }, `${request.account.label} · ${request.account.ref}`),
				impact === null ? null : h('p', { className: 'pa-hint', 'data-delete-account-impact': 'true', style: { margin: 0, overflowWrap: 'anywhere' } }, impact),
				h(CheckRow, { t, checked: removeCredential, onChange: setRemoveCredential, disabled: busy }),
				error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error))
		}

		/** Confirm deleting a provider, its route, and optionally its keys. */
		function DeleteProviderDialog({ t, operations, controller, request, onClose, onSaved }) {
			const [busy, setBusy] = React.useState(false)
			const [removeCredential, setRemoveCredential] = React.useState(false)
			const [error, setError] = React.useState(null)
			const submit = async () => {
				if (busy) return
				setBusy(true)
				setError(null)
				const result = await operations.removeProvider({
					providerIndex: request.providerIndex,
					provider: request.provider,
					removeCredential,
				})
				setBusy(false)
				if (result.kind === 'ok') {
					onSaved(t('providerRemoved'))
					return
				}
				if (result.kind === 'conflict') {
					setError(t('conflict'))
					await controller.load()
					return
				}
				setError(result.message ?? '')
			}
			return h(Modal, {
				t,
				title: copy(t('removeProviderTitle'), { provider: request.provider.name }),
				description: copy(t('removeProviderDescription'), { provider: request.provider.name }),
				onClose,
				busy,
				footer: h(DialogActions, {
					t,
					busy,
					confirmLabel: 'removeProviderConfirm',
					onCancel: onClose,
					onConfirm: submit,
					danger: true,
				}),
			},
				h(CheckRow, { t, checked: removeCredential, onChange: setRemoveCredential, disabled: busy }),
				error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error))
		}

		/** One catalog panel row. */
		function PresetCandidate({ preset, active, disabled, onSelect }) {
			return h('li', null,
				h('button', {
					type: 'button',
					className: 'pa-candidate',
					'data-active': active ? 'true' : undefined,
					'aria-pressed': active,
					disabled,
					onClick: onSelect,
				},
					h('span', { className: 'pa-candidateName' }, preset.name),
					h('span', { className: 'pa-candidateMeta' }, preset.kind === 'agent' ? `Agent · ${preset.runtime}` : preset.env)))
		}

		/**
		 * Checklist editor shared by the declared endpoint form, the custom API
		 * form and the model edit dialog. Rows keep their own checked state until
		 * toggled, removed or cleared; discovery only merges into the list.
		 */
		function ModelListEditor({ t, scope, items, onChange, draft, onDraftChange, disabled = false, inputId, emptyHint }) {
			const [search, setSearch] = React.useState('')
			const list = Array.isArray(items) ? items : []
			React.useEffect(() => {
				if (list.length === 0 && search !== '') setSearch('')
			}, [list.length, search])
			const text = typeof draft === 'string' ? draft : ''
			const query = search.trim().toLowerCase()
			const visible = query.length === 0 ? list : list.filter((item) => {
				const id = String(item.model.id ?? '').toLowerCase()
				const name = String(item.model.name ?? '').toLowerCase()
				return id.includes(query) || name.includes(query)
			})
			const allVisibleSelected = visible.length > 0 && visible.every((item) => item.selected === true)
			const update = (next) => { if (typeof onChange === 'function') onChange(next) }
			const setDraft = (value) => { if (typeof onDraftChange === 'function') onDraftChange(value) }
			const toggleItem = (id, selected) => {
				update(list.map((item) => item.model.id === id ? { ...item, selected } : item))
			}
			const removeItem = (id) => {
				const next = list.filter((item) => item.model.id !== id)
				update(next)
				if (next.length === 0) setSearch('')
			}
			const setVisibleSelected = (selected) => {
				const ids = new Set(visible.map((item) => item.model.id))
				update(list.map((item) => ids.has(item.model.id) ? { ...item, selected } : item))
			}
			const clearAll = () => {
				update([])
				setSearch('')
			}
			const addDraft = () => {
				if (disabled || text.trim().length === 0) return
				const parsed = manualModelsFromText(text)
				if (parsed.length === 0) { setDraft(''); return }
				const incomingIds = new Set(parsed.map((model) => model.id))
				const knownIds = new Set(list.map((item) => item.model.id))
				const additions = parsed.filter((model) => !knownIds.has(model.id))
				const reselected = list.map((item) => incomingIds.has(item.model.id) && item.selected !== true ? { ...item, selected: true } : item)
				update(mergeModelItems(reselected, additions, true))
				setDraft('')
			}
			const contextTag = (model) => {
				const label = formatContextK(model.contextWindow)
				return label === undefined ? null : h('span', { key: 'ctx', className: 'pah-modelTag' }, label)
			}
			const visionTag = (model) => Array.isArray(model.input) && model.input.includes('image')
				? h('span', { key: 'vision', className: 'pah-modelTag' }, 'vision')
				: null
			const rows = visible.map((item) => {
				const context = contextTag(item.model)
				const vision = visionTag(item.model)
				const meta = context === null && vision === null ? null : h('span', { className: 'pah-modelMeta' }, context, vision)
				return h('li', {
					key: item.model.id,
					className: 'pah-modelRow',
					'data-model-id': item.model.id,
					'data-selected': item.selected === true ? 'true' : 'false',
				},
					h('label', { className: 'pah-modelCheck' },
						h('input', {
							type: 'checkbox',
							checked: item.selected === true,
							disabled,
							onChange: (event) => toggleItem(item.model.id, event.target.checked),
						}),
						h('span', { className: 'pah-modelId' }, item.model.id),
						typeof item.model.name === 'string' && item.model.name.length > 0 && item.model.name !== item.model.id
							? h('span', { className: 'pah-modelName' }, item.model.name)
							: null),
					meta,
					h('button', {
						type: 'button',
						className: 'ps-textBtn pah-modelRemove',
						'data-model-remove': item.model.id,
						'aria-label': copy(t('modelRemoveAria'), { model: item.model.id }),
						title: copy(t('modelRemoveAria'), { model: item.model.id }),
						disabled,
						onClick: () => removeItem(item.model.id),
					}, '×'))
			})
			const toolbar = list.length === 0 ? null : h('div', { className: 'pah-modelToolbar' },
				list.length > 6 ? h('input', {
					type: 'search',
					className: 'pa-input pah-modelSearch',
					'data-model-search': 'true',
					value: search,
					disabled,
					spellCheck: false,
					placeholder: t('modelSearchPlaceholder'),
					'aria-label': t('modelSearchPlaceholder'),
					onChange: (event) => setSearch(event.target.value),
				}) : null,
				allVisibleSelected
					? h('button', { type: 'button', className: 'ps-textBtn accent', 'data-model-deselect-all': 'true', disabled, onClick: () => setVisibleSelected(false) }, t('modelDeselectAll'))
					: h('button', { type: 'button', className: 'ps-textBtn accent', 'data-model-select-all': 'true', disabled, onClick: () => setVisibleSelected(true) }, t('modelSelectAll')),
				h('button', { type: 'button', className: 'ps-textBtn', 'data-model-clear': 'true', disabled, onClick: clearAll }, t('modelClearAll')))
			const listBody = list.length === 0
				? h('p', { className: 'pa-hint pah-modelEmpty', 'data-model-empty': 'true' }, emptyHint ?? t('modelListEmpty'))
				: h(React.Fragment, null,
					h('ul', { className: 'pah-modelList', 'data-model-list': 'true', role: 'list' }, rows),
					visible.length === 0 ? h('p', { className: 'pah-modelNoMatch', 'data-model-no-match': 'true', role: 'status' }, t('modelNoMatch')) : null)
			const addRow = h('div', { className: 'pah-modelAddRow' },
				h('input', {
					id: inputId,
					type: 'text',
					className: 'pa-input',
					'data-model-add-input': 'true',
					value: text,
					disabled,
					spellCheck: false,
					autoComplete: 'off',
					placeholder: t('modelAddPlaceholder'),
					'aria-label': t('modelAddInputLabel'),
					onPaste: (event) => {
						const clipboard = event.clipboardData
						if (disabled || clipboard === undefined || clipboard === null || typeof clipboard.getData !== 'function') return
						const pasted = clipboard.getData('text/plain')
						if (typeof pasted !== 'string' || !/[\r\n]/.test(pasted)) return
						event.preventDefault()
						const normalized = pasted.replace(/[\r\n]+/g, ' ')
						const target = event.currentTarget
						const start = typeof target.selectionStart === 'number' ? target.selectionStart : text.length
						const end = typeof target.selectionEnd === 'number' ? target.selectionEnd : text.length
						setDraft(text.slice(0, start) + normalized + text.slice(end))
					},
					onChange: (event) => setDraft(event.target.value),
					onKeyDown: (event) => {
						if (event.key === 'Enter') {
							event.preventDefault()
							addDraft()
						}
					},
				}),
				h('button', {
					type: 'button',
					className: 'pah-outlineButton',
					'data-model-add-btn': 'true',
					disabled: disabled || text.trim().length === 0,
					onClick: addDraft,
				}, t('addModelAction')))
			return h('div', { className: 'pah-modelEditor', 'data-model-list-editor': scope }, toolbar, listBody, addRow)
		}

		/**
		 * Edit a model provider's display name, endpoint, protocol and models.
		 * Handles both the new `provider-edit` request and the legacy
		 * `provider-models` request.
		 */
		function EditProviderDialog({ t, state, operations, controller, request, onClose, onNext, onSaved }) {
			const provider = request?.provider
			const route = state?.routes?.[provider?.id]
			const native = isNativeProvider(provider?.id)
			const isCatalog = !native && provider?.catalog === true
			const isCustom = !native && !isCatalog
			const initialModels = normalizeModels(provider?.models) ?? normalizeModels(route?.models) ?? []
			const fieldId = React.useId()
			const [name, setName] = React.useState(() => provider?.name ?? '')
			const [baseURL, setBaseURL] = React.useState(() => asString(provider?.baseURL) ?? asString(route?.baseURL) ?? '')
			const [api, setApi] = React.useState(() => asString(provider?.api) ?? asString(route?.api) ?? PROTOCOLS[0].value)
			const [items, setItems] = React.useState(() => mergeModelItems([], initialModels, true))
			const [draft, setDraft] = React.useState('')
			const [modelsOverridden, setModelsOverridden] = React.useState(() => Array.isArray(initialModels) && initialModels.length > 0)
			const [busy, setBusy] = React.useState(false)
			const [discovering, setDiscovering] = React.useState(false)
			const [error, setError] = React.useState(null)
			const [probeError, setProbeError] = React.useState(null)
			if (provider === undefined) return null
			const effectiveModels = selectedModelsOf(items, draft)
			const willOverride = isCatalog ? modelsOverridden || effectiveModels.length > 0 : true
			const catalogInUse = isCatalog && !willOverride
			const handleItemsChange = (next) => {
				setItems(next)
				if (isCatalog && next.length > 0 && !modelsOverridden) setModelsOverridden(true)
			}
			const resetCatalog = () => {
				if (busy) return
				setItems([])
				setDraft('')
				setModelsOverridden(false)
				setProbeError(null)
			}
			const probe = async () => {
				if (busy || discovering) return
				setDiscovering(true)
				setProbeError(null)
				const trimmed = baseURL.trim()
				const target = {
					provider: provider.id,
					...(trimmed.length > 0 ? { baseURL: trimmed } : {}),
					...(isCustom ? { api } : {}),
				}
				let result
				try {
					result = await operations.discover(target)
				} catch (failure) {
					setDiscovering(false)
					setProbeError(messageOf(failure))
					return
				}
				setDiscovering(false)
				if (result.kind !== 'found') {
					setProbeError(copy(t('probeFailedOptional'), { error: result.message ?? t('testFailedLoad') }))
					return
				}
				const found = result.models.map(discoveredModel).filter((model) => model !== undefined)
				if (found.length === 0) {
					setProbeError(t('discoverEmptyOptional'))
					return
				}
				setItems((previous) => mergeModelItems(previous, found, true))
				setModelsOverridden(true)
			}
			const submit = async () => {
				if (busy) return
				setBusy(true)
				setError(null)
				const trimmedName = name.trim()
				const result = await operations.updateProvider({
					providerIndex: request.providerIndex,
					provider,
					name: trimmedName,
					baseURL: native ? undefined : baseURL,
					api: isCustom ? api : undefined,
					models: native ? [] : effectiveModels,
					modelsOverridden: native ? false : (isCatalog ? willOverride : true),
				})
				setBusy(false)
				if (result.kind === 'ok') {
					onSaved(copy(t(result.routeActive === true ? 'modelsSaved' : 'modelsSavedInactive'), { provider: trimmedName }))
					return
				}
				if (result.kind === 'conflict') {
					setError(t('conflict'))
					await controller.load()
					return
				}
				setError(result.key === undefined ? result.message ?? '' : t(result.key))
			}
			const remove = () => {
				if (busy) return
				onClose()
				onNext({ kind: 'provider-delete', providerIndex: request.providerIndex, provider })
			}
			const nameField = h(Field, { key: 'name', id: `${fieldId}-name`, label: t('providerName') },
				h('input', {
					id: `${fieldId}-name`,
					className: 'pa-input',
					type: 'text',
					value: name,
					disabled: busy,
					spellCheck: false,
					'data-edit-provider-name': 'true',
					onChange: (event) => setName(event.target.value),
				}))
			const baseUrlField = native ? null : h(Field, { key: 'baseurl', id: `${fieldId}-baseurl`, label: t('baseUrl') },
				h('input', {
					id: `${fieldId}-baseurl`,
					className: 'pa-input',
					type: 'url',
					value: baseURL,
					disabled: busy,
					spellCheck: false,
					placeholder: isCatalog ? t('editProviderDefaultBaseUrl') : t('baseUrlPlaceholder'),
					'data-edit-provider-baseurl': 'true',
					onChange: (event) => setBaseURL(event.target.value),
				}))
			const apiField = isCustom ? h(Field, { key: 'api', id: `${fieldId}-api`, label: t('customApi') },
				h('select', {
					id: `${fieldId}-api`,
					className: 'pa-input',
					value: api,
					disabled: busy,
					'data-edit-provider-api': 'true',
					onChange: (event) => setApi(event.target.value),
				}, PROTOCOLS.map((option) => h('option', { key: option.value, value: option.value }, t(option.key))))) : null
			const description = native ? t('editProviderOauthDescription') : isCatalog ? t('editProviderCatalogDescription') : t('editModelsDescription')
			const countBadge = willOverride && effectiveModels.length > 0
				? h('span', { key: 'count', className: 'pa-chip', 'data-edit-provider-model-count': 'true' }, copy(t('modelsReady'), { count: effectiveModels.length }))
				: isCatalog && !willOverride
					? h('span', { key: 'catalog', className: 'pa-chip', 'data-model-catalog-badge': 'true' }, t('modelCatalogInUse'))
					: null
			const modelsSection = native ? null : h('div', { key: 'models', className: 'pah-modelsBlock' },
				h('div', { className: 'pah-sectionHead' },
					h('div', { className: 'pah-modelsHeading' },
						h('h3', { className: 'pah-sectionTitle' }, t('modelsSectionTitle')),
						countBadge),
					h('div', { className: 'pah-inlineActions' },
						isCatalog && modelsOverridden ? h('button', {
							type: 'button',
							className: 'pah-outlineButton',
							'data-model-reset-catalog': 'true',
							disabled: busy || discovering,
							onClick: resetCatalog,
						}, t('restoreBuiltinCatalog')) : null,
						h('button', {
							type: 'button',
							className: 'pah-outlineButton',
							'data-edit-provider-discover': 'true',
							disabled: busy || discovering,
							onClick: () => { void probe() },
						}, t(discovering ? 'discovering' : 'discover')))),
				probeError === null ? null : h('p', { className: 'pa-error', role: 'alert', 'data-edit-provider-probe-error': 'true' }, probeError),
				h(ModelListEditor, {
					key: 'edit-models',
					t,
					scope: 'edit',
					items,
					onChange: handleItemsChange,
					draft,
					onDraftChange: setDraft,
					disabled: busy,
					inputId: `${fieldId}-models`,
					emptyHint: catalogInUse ? t('modelCatalogEmptyHint') : undefined,
				}))
			const footer = h('div', { className: 'pah-editFooter' },
				h('button', {
					type: 'button',
					className: 'pa-btnDanger',
					'data-edit-provider-remove': 'true',
					disabled: busy,
					onClick: remove,
				}, t('removeProviderAction')),
				h('div', { className: 'pah-editFooterActions' },
					h(DialogActions, {
						t,
						busy,
						confirmLabel: 'saveModels',
						onCancel: onClose,
						onConfirm: () => { void submit() },
					})))
			return h(Modal, {
				t,
				title: copy(t('editProviderTitle'), { provider: provider.name }),
				description,
				onClose,
				busy,
				footer,
			},
				h('div', { className: 'pah-fieldsStack' },
					nameField,
					baseUrlField,
					apiField),
				modelsSection,
				error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error))
		}

		/** Split an ACP launch-argument line into argv entries, honoring quotes. */
		function parseAcpArgsInput(text) {
			const source = String(text ?? '')
			const args = []
			let current = ''
			let token = false
			let quote = null
			for (let index = 0; index < source.length; index += 1) {
				const ch = source[index]
				if (quote !== null) {
					if (ch === quote) { quote = null; continue }
					if (ch === '\\' && quote === '"' && index + 1 < source.length) {
						current += source[index + 1]
						index += 1
						continue
					}
					current += ch
					token = true
					continue
				}
				if (ch === '"' || ch === "'") { quote = ch; token = true; continue }
				if (ch === '\\' && index + 1 < source.length) {
					current += source[index + 1]
					index += 1
					token = true
					continue
				}
				if (/\s/.test(ch)) {
					if (token) { args.push(current); current = ''; token = false }
					continue
				}
				current += ch
				token = true
			}
			if (quote !== null) return { ok: false }
			if (token) args.push(current)
			return { ok: true, args }
		}

		/** Format argv entries for the inline editor without losing spaces inside an argument. */
		function formatAcpArgsInput(args) {
			return (Array.isArray(args) ? args : []).map((arg) => {
				const value = String(arg)
				return /[\s"'\\]/.test(value) ? JSON.stringify(value) : value
			}).join(' ')
		}

		const CUSTOM_AGENT_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
		let customEnvRowSequence = 0
		function nextCustomEnvRowId() {
			customEnvRowSequence += 1
			return `env-row-${customEnvRowSequence}`
		}

		/** Build editable env rows from a provider snapshot's staticEnv map. */
		function staticEnvToRows(env) {
			if (env === null || typeof env !== 'object') return []
			return Object.entries(env).map(([key, value]) => ({
				id: nextCustomEnvRowId(),
				key,
				value: value === null || value === undefined ? '' : String(value),
			}))
		}

		/** Validate structured env rows and fold them into the staticEnv record. */
		function rowsToCustomStaticEnv(rows, t) {
			const env = {}
			const seen = new Set()
			const list = Array.isArray(rows) ? rows : []
			for (const row of list) {
				const key = String(row?.key ?? '').trim()
				const value = String(row?.value ?? '')
				if (key.length === 0 && value === '') continue
				if (key.length === 0) return { ok: false, message: t('customAgentEnvKeyRequired') }
				if (!CUSTOM_AGENT_ENV_KEY_PATTERN.test(key)) return { ok: false, message: t('customAgentEnvKeyInvalid') }
				if (seen.has(key)) return { ok: false, message: t('customAgentEnvDuplicate') }
				seen.add(key)
				Object.defineProperty(env, key, { value, enumerable: true, configurable: true, writable: true })
			}
			return { ok: true, env }
		}

		/** Structured key/value editor shared by the add form and the ACP config editor. */
		function EnvVarListEditor({ t, rows, onChange, disabled = false, edit = false }) {
			const list = Array.isArray(rows) ? rows : []
			const patchRow = (index, field, value) => onChange(list.map((row, at) => at === index ? { ...row, [field]: value } : row))
			const addRow = () => onChange([...list, { id: nextCustomEnvRowId(), key: '', value: '' }])
			const removeRow = (index) => onChange(list.filter((_, at) => at !== index))
			return h('div', {
				className: 'pah-envEditor',
				'data-custom-agent-env-editor': 'true',
				...(edit ? { 'data-custom-agent-edit-env-editor': 'true' } : {}),
			},
				list.length === 0 ? h('p', { key: 'env-empty', className: 'pa-hint', style: { margin: 0, overflowWrap: 'anywhere' } }, t('customAgentEnvEmpty')) : null,
				...list.map((row, index) => h('div', { key: row.id ?? index, className: 'pah-envRow', 'data-env-row': index },
					h('input', {
						className: 'pa-input',
						type: 'text',
						value: row.key ?? '',
						disabled,
						spellCheck: false,
						autoCapitalize: 'off',
						placeholder: 'API_BASE_URL',
						'aria-label': t('customAgentEnvKey'),
						'data-env-key': 'true',
						onChange: (event) => patchRow(index, 'key', event.target.value),
					}),
					h('input', {
						className: 'pa-input',
						type: 'text',
						value: row.value ?? '',
						disabled,
						spellCheck: false,
						placeholder: t('customAgentEnvValuePlaceholder'),
						'aria-label': t('customAgentEnvValue'),
						'data-env-value': 'true',
						onChange: (event) => patchRow(index, 'value', event.target.value),
					}),
					h('button', {
						type: 'button',
						className: 'ps-textBtn',
						disabled,
						'data-env-remove': 'true',
						onClick: () => removeRow(index),
					}, t('customAgentEnvRemove')))),
				h('button', {
					key: 'env-add',
					type: 'button',
					className: 'pah-outlineButton',
					disabled,
					'data-env-add': 'true',
					onClick: addRow,
				}, t('customAgentEnvAdd')))
		}

		/** Derive a readable display name from the launch command basename. */
		function deriveCustomAgentName(command) {
			const raw = String(command ?? '').trim()
			if (raw.length === 0) return ''
			const unquoted = raw.replace(/^['"]|['"]$/g, '')
			const basename = unquoted.split(/[\\/]/).filter((part) => part.length > 0).pop() ?? unquoted
			return basename.replace(/\.(?:exe|cmd|bat|com|ps1|sh|mjs|cjs|js)$/i, '') || basename
		}

		/** Add a provider: catalog preset or hand-declared endpoint. */
		function AddProviderDialog({ t, state, operations, controller, onClose, onSaved }) {
			const fieldId = React.useId()
			const [mode, setMode] = React.useState('catalog')
			const [providerPresets, setProviderPresets] = React.useState(() => PRESETS.map((candidate) => ({ ...candidate, kind: 'model' })))
			React.useEffect(() => {
				let live = true
				fetch('/api/provider-agents-catalog', { credentials: 'same-origin' }).then((response) => response.json()).then((body) => {
					const entries = Array.isArray(body?.providers) ? body.providers.filter((item) => item && typeof item.id === 'string' && (item.kind === 'model' || item.kind === 'agent')) : []
					if (live && entries.length > 0) setProviderPresets(entries)
				}).catch(() => {})
				return () => { live = false }
			}, [])
			const [busy, setBusy] = React.useState(false)
			const [error, setError] = React.useState(null)
			// Catalog mode draft.
			const [presetId, setPresetId] = React.useState(undefined)
			const [name, setName] = React.useState('')
			const [label, setLabel] = React.useState(t('primaryAccountLabel'))
			const [key, setKey] = React.useState('')
			const [ref, setRef] = React.useState('')
			// Custom mode draft.
			const [customId, setCustomId] = React.useState('')
			const [customName, setCustomName] = React.useState('')
			const [protocol, setProtocol] = React.useState(PROTOCOLS[0].value)
			const [baseUrl, setBaseUrl] = React.useState('')
			const [customKey, setCustomKey] = React.useState('')
			const [customLabel, setCustomLabel] = React.useState(t('primaryAccountLabel'))
			const [customRef, setCustomRef] = React.useState('')
			const [customItems, setCustomItems] = React.useState([])
			const [customDraft, setCustomDraft] = React.useState('')
			// Custom Agent (ACP) mode draft.
			const [acpAgentName, setAcpAgentName] = React.useState('')
			const [acpCommand, setAcpCommand] = React.useState('')
			const [acpArgsText, setAcpArgsText] = React.useState('')
			const [acpEnvRows, setAcpEnvRows] = React.useState([])
			const [acpTestState, setAcpTestState] = React.useState(null)
			const [acpTesting, setAcpTesting] = React.useState(false)
			// OAuth preset (Grok Build): the sign-in runs inside the dialog.
			const [oauthStatus, setOauthStatus] = React.useState('idle')
			const [oauthDevice, setOauthDevice] = React.useState(null)
			const [oauthEmail, setOauthEmail] = React.useState(undefined)
			const [oauthError, setOauthError] = React.useState(null)
			const [oauthCode, setOauthCode] = React.useState('')
			// A declared preset carries its own endpoint, so the catalog form has to
			// discover its models before the provider can be created.
			const [declaredItems, setDeclaredItems] = React.useState([])
			const [declaredBusy, setDeclaredBusy] = React.useState(false)
			const [declaredError, setDeclaredError] = React.useState(null)
			const [declaredBaseURL, setDeclaredBaseURL] = React.useState('')
			const [declaredDraft, setDeclaredDraft] = React.useState('')
			const oauthPollRef = React.useRef(null)
			React.useEffect(() => () => {
				if (oauthPollRef.current !== null) clearInterval(oauthPollRef.current)
			}, [])
			const [discovering, setDiscovering] = React.useState(false)
			const preset = providerPresets.find((candidate) => candidate.id === presetId)
			const effectiveDeclaredModels = selectedModelsOf(declaredItems, declaredDraft)
			const effectiveCustomModels = selectedModelsOf(customItems, customDraft)
			const choose = (candidate) => {
				setPresetId(candidate.id)
				setName(candidate.name)
				setRef(refFromRoute(candidate.id))
				setError(null)
				setOauthStatus('idle')
				setOauthDevice(null)
				setOauthCode('')
				setOauthEmail(undefined)
				setOauthError(null)
				setDeclaredBaseURL(asString(candidate.baseURL) ?? '')
				setDeclaredDraft('')
				setDeclaredItems(mergeModelItems([], presetModelValues(candidate.models), true))
				setDeclaredBusy(false)
				setDeclaredError(null)
			}
			const discover = async () => {
				if (discovering) return
				const endpoint = baseUrl.trim()
				if (endpoint.length === 0) {
					setError(t('customNeedsBaseUrl'))
					return
				}
				if (!isHttpUrl(endpoint)) {
					setError(t('customBaseUrlInvalid'))
					return
				}
				const failure = apiKeyFailure(customKey.trim())
				if (failure !== undefined) {
					setError(t(failure))
					return
				}
				setDiscovering(true)
				setError(null)
				const result = await operations.discover({ baseURL: endpoint, api: protocol, apiKey: customKey.trim() })
				setDiscovering(false)
				if (result.kind !== 'found') {
					setError(copy(t('probeFailedOptional'), { error: result.message ?? t('testFailedLoad') }))
					return
				}
				const found = result.models.map(discoveredModel).filter((model) => model !== undefined)
				if (found.length === 0) {
					setError(t('discoverEmptyOptional'))
					return
				}
				setCustomItems((previous) => mergeModelItems(previous, found, true))
			}
			/**
			 * The custom endpoint's credential reference: the typed name once there
			 * is one, otherwise the route-derived default shown in the same field.
			 */
			/**
			 * The custom endpoint's credential reference: the typed name once there
			 * is one, otherwise the route-derived default shown in the same field.
			 */
			const effectiveCustomRef = customRef.trim().length > 0 ? customRef.trim() : refFromRoute(customId.trim())
			/** Device sign-in used by the OAuth preset. */
			const startOauth = async () => {
				if (oauthStatus === 'starting' || oauthStatus === 'waiting' || oauthStatus === 'exchanging') return
				const isChatGpt = preset?.id === CHATGPT_PROVIDER
				const isGemini = preset?.id === GEMINI_PROVIDER
				const oauthUrl = isGemini ? GEMINI_URL : isChatGpt ? CHATGPT_URL : GROK_URL
				const loginFailedKey = isGemini ? 'geminiLoginFailed' : isChatGpt ? 'chatgptLoginFailed' : 'grokLoginFailed'
				setOauthStatus('starting')
				setOauthError(null)
				setOauthCode('')
				try {
					const response = await fetch(oauthUrl + '/start', { method: 'POST', credentials: 'same-origin' })
					const body = await response.json()
					if (body?.ok !== true) {
						setOauthStatus('failed')
						setOauthError(body?.error ?? t(loginFailedKey))
						return
					}
					if (isGemini) {
						const login = body.login
						if (login === null || typeof login !== 'object' || typeof login.authUrl !== 'string' || typeof login.flowId !== 'string') {
							setOauthStatus('failed')
							setOauthError(t(loginFailedKey))
							return
						}
						setOauthDevice(login)
						setOauthStatus('waiting')
						return
					}
					const device = body.device
					setOauthDevice(device)
					setOauthStatus('waiting')
					const deadline = Date.now() + (device.expiresInMs ?? 600000)
					oauthPollRef.current = setInterval(async () => {
						if (Date.now() > deadline) {
							clearInterval(oauthPollRef.current)
							setOauthStatus('failed')
							setOauthError(t('grokCodeExpired'))
							return
						}
						try {
							const poll = await fetch(oauthUrl + '/poll', {
								method: 'POST',
								credentials: 'same-origin',
								headers: { 'content-type': 'application/json' },
								body: JSON.stringify({ deviceCode: device.deviceCode }),
							})
							const result = await poll.json()
							if (result?.status === 'duplicate' || result?.duplicate === true) {
								clearInterval(oauthPollRef.current)
								oauthPollRef.current = null
								setOauthStatus('failed')
								setOauthError(result.message ?? result.error ?? t(loginFailedKey))
								setOauthDevice(null)
								return
							}
							if (result?.status === 'ok') {
								clearInterval(oauthPollRef.current)
								oauthPollRef.current = null
								setOauthStatus('ok')
								setOauthDevice(null)
								setOauthEmail(isChatGpt
									? chatgptIdentityLabel(result.tokens?.email, result.tokens?.userId)
									: grokIdentityLabel(result.tokens?.email, result.tokens?.userId))
								if (typeof result.tokens?.email === 'string' && result.tokens.email.length > 0) setLabel(result.tokens.email)
								if (isChatGpt) {
									// The verified subscription is ready to use: register its native
									// provider immediately instead of waiting for another save click.
									try {
										const added = await operations.ensureChatGptProvider({
											index: state.providers?.length ?? 0,
											label: chatgptIdentityLabel(result.tokens?.email, result.tokens?.userId) ?? t('chatgptAccount'),
										})
										if (added.kind === 'ok') {
											onSaved(copy(t('providerAdded'), { provider: 'ChatGPT' }))
										} else {
											setOauthError(added.key === undefined ? (added.message ?? '') : t(added.key))
										}
									} catch (error) {
										setOauthError(messageOf(error))
									}
								}
								return
							}
							if (result?.status === 'denied' || result?.status === 'failed') {
								clearInterval(oauthPollRef.current)
								oauthPollRef.current = null
								setOauthStatus('failed')
								setOauthError(result.message ?? t(loginFailedKey))
								setOauthDevice(null)
							}
							if (result?.ok === false && typeof result.error === 'string') {
								clearInterval(oauthPollRef.current)
								oauthPollRef.current = null
								setOauthStatus('failed')
								setOauthError(result.error)
								setOauthDevice(null)
							}
						} catch {
							// Retry on the next tick.
						}
					}, Math.max(2000, device.intervalMs ?? 5000))
				} catch (error) {
					setOauthStatus('failed')
					setOauthError(messageOf(error))
				}
			}
			const completeOauth = async () => {
				if (preset?.id !== GEMINI_PROVIDER || oauthDevice === null || oauthCode.trim().length === 0 || oauthStatus === 'exchanging' || busy) return
				setOauthStatus('exchanging')
				setOauthError(null)
				try {
					const response = await fetch(GEMINI_URL + '/complete', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ flowId: oauthDevice.flowId, code: oauthCode.trim() }),
					})
					const result = await response.json()
					if (result?.duplicate === true || !result?.ok || !response.ok) {
						setOauthStatus('waiting')
						setOauthError(result?.error ?? result?.message ?? t('geminiLoginFailed'))
						return
					}
					const verified = geminiIdentityLabel(result.tokens?.email, result.tokens?.userId)
					const email = typeof result.tokens?.email === 'string' && result.tokens.email.length > 0 ? result.tokens.email : undefined
					setOauthEmail(verified)
					if (email !== undefined) setLabel(email)
					setOauthCode('')
					setOauthStatus('ok')
					setOauthDevice(null)
					try {
						const added = await operations.ensureGeminiProvider({
							index: state.providers?.length ?? 0,
							label: email ?? verified ?? t('geminiAccount'),
						})
						if (added.kind === 'ok') onSaved(copy(t('providerAdded'), { provider: 'Gemini' }))
						else setOauthError(added.key === undefined ? (added.message ?? '') : t(added.key))
					} catch (caught) {
						setOauthError(messageOf(caught))
					}
				} catch (caught) {
					setOauthStatus('waiting')
					setOauthError(messageOf(caught))
				}
			}
			/** Discover models for a declared preset, from the catalog form. */
			const discoverDeclared = async () => {
				if (preset === undefined || preset.baseURL === undefined || declaredBusy) return
				const endpoint = declaredBaseURL.trim()
				if (endpoint.length === 0) {
					setDeclaredError(t('customNeedsBaseUrl'))
					return
				}
				if (!isHttpUrl(endpoint)) {
					setDeclaredError(t('customBaseUrlInvalid'))
					return
				}
				const failure = apiKeyFailure(key.trim())
				if (failure !== undefined) {
					setDeclaredError(t(failure))
					return
				}
				setDeclaredBusy(true)
				setDeclaredError(null)
				const result = await operations.discover({ baseURL: endpoint, api: preset.api, apiKey: key.trim() })
				setDeclaredBusy(false)
				if (result.kind !== 'found') {
					setDeclaredError(copy(t('probeFailedOptional'), { error: result.message ?? t('testFailedLoad') }))
					return
				}
				const found = result.models.map(discoveredModel).filter((model) => model !== undefined)
				if (found.length === 0) {
					setDeclaredError(t('discoverEmptyOptional'))
					return
				}
				setDeclaredItems((previous) => mergeModelItems(previous, found, true))
			}
			const readAcpDraft = () => {
				const envResult = rowsToCustomStaticEnv(acpEnvRows, t)
				if (!envResult.ok) return envResult
				const argsResult = parseAcpArgsInput(acpArgsText)
				if (!argsResult.ok) return { ok: false, message: t('customAgentArgsInvalid') }
				const name = acpAgentName.trim()
				const command = acpCommand.trim()
				if (command.length === 0) return { ok: false, message: t('customAgentCommandRequired') }
				return {
					ok: true,
					name,
					command,
					acpArgs: argsResult.args,
					staticEnv: envResult.env,
				}
			}
			const testCustomAgent = async () => {
				if (busy || acpTesting) return
				setError(null)
				const draft = readAcpDraft()
				if (!draft.ok) {
					setAcpTestState({ ok: false, text: draft.message })
					return
				}
				setAcpTesting(true)
				setAcpTestState(null)
				try {
					const response = await fetch('/api/provider-external-agents', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							action: 'test-custom',
							name: draft.name,
							command: draft.command,
							acpArgs: draft.acpArgs,
							staticEnv: draft.staticEnv,
						}),
					})
					let body = null
					try { body = await response.json() } catch { body = null }
					if (response.ok === false || body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
					const agent = typeof body.agentName === 'string' && body.agentName.length > 0 ? body.agentName : (draft.name || deriveCustomAgentName(draft.command))
					const elapsed = typeof body.elapsedMs === 'number' ? body.elapsedMs : '—'
					setAcpTestState({ ok: true, text: copy(t('customAgentTestOk'), { agent, elapsedMs: elapsed }) })
				} catch (caught) {
					setAcpTestState({ ok: false, text: messageOf(caught) })
				} finally {
					setAcpTesting(false)
				}
			}
			const submitCustomAgent = async () => {
				if (busy) return
				const draft = readAcpDraft()
				if (!draft.ok) {
					setError(draft.message)
					return
				}
				setBusy(true)
				setError(null)
				try {
					const response = await fetch('/api/provider-external-agents', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							action: 'add-custom-provider',
							name: draft.name,
							command: draft.command,
							acpArgs: draft.acpArgs,
							staticEnv: draft.staticEnv,
						}),
					})
					let body = null
					try { body = await response.json() } catch { body = null }
					if (response.ok === false || body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
					const providers = Array.isArray(body.providers) ? body.providers : []
					const responseProvider = body.provider
					const createdId = typeof responseProvider === 'string'
						? responseProvider.trim()
						: (typeof responseProvider?.id === 'string' ? responseProvider.id : '')
					const createdProvider = (responseProvider !== null && typeof responseProvider === 'object' ? responseProvider : undefined)
						?? (createdId.length > 0 ? providers.find((provider) => provider?.id === createdId) : undefined)
					const createdName = (typeof createdProvider?.name === 'string' && createdProvider.name.trim().length > 0 ? createdProvider.name : '')
						|| draft.name
						|| deriveCustomAgentName(draft.command)
					const cached = Array.isArray(externalAgentsUiCache.providers) ? externalAgentsUiCache.providers : []
					const nextProviders = Array.isArray(body.providers)
						? body.providers
						: createdProvider !== undefined && typeof createdProvider.id === 'string'
							? [...cached.filter((provider) => provider.id !== createdProvider.id), createdProvider]
							: cached
					Object.assign(externalAgentsUiCache, { at: Date.now(), providers: nextProviders })
					notifyExternalAgentsChanged()
					notifyAccountsChanged({ provider: createdId })
					setBusy(false)
					if (typeof onSaved === 'function') onSaved(copy(t('providerAdded'), { provider: createdName }))
				} catch (caught) {
					setBusy(false)
					setError(messageOf(caught))
				}
			}
			const submit = async () => {
				if (mode === 'custom-agent') {
					await submitCustomAgent()
					return
				}
				if (busy) return
				setBusy(true)
				setError(null)
				const result = mode === 'catalog'
					? (preset === undefined
						? { kind: 'invalid', key: 'presetRequired' }
						: preset.oauth === true
							? (oauthStatus !== 'ok'
								? { kind: 'invalid', key: preset.id === CHATGPT_PROVIDER ? 'chatgptLoginRequired' : preset.id === GEMINI_PROVIDER ? 'geminiLoginRequired' : 'grokLoginRequired' }
								: preset.id === CHATGPT_PROVIDER
									? await operations.ensureChatGptProvider({ index: state.providers.length, label: label.trim().length > 0 ? label.trim() : oauthEmail ?? t('chatgptAccount') })
									: preset.id === GEMINI_PROVIDER
										? await operations.ensureGeminiProvider({ index: state.providers.length, label: label.trim().length > 0 ? label.trim() : oauthEmail ?? t('geminiAccount') })
									: await operations.ensureGrokProvider({ index: state.providers.length, label: label.trim().length > 0 ? label.trim() : oauthEmail ?? t('grokAccount') }))
							: preset.baseURL !== undefined
								? await operations.addCustomProvider({
									id: preset.id,
									name,
									api: preset.api,
									baseURL: declaredBaseURL.trim(),
									models: effectiveDeclaredModels,
									label,
									key,
									ref: ref.trim(),
								})
								: await operations.addCatalogProvider({ preset, name, label, key, ref: ref.trim() }))
					: await operations.addCustomProvider({
						id: customId,
						name: customName,
						api: protocol,
						baseURL: baseUrl,
						models: effectiveCustomModels,
						label: customLabel,
						key: customKey,
						ref: effectiveCustomRef,
					})
				setBusy(false)
				if (result.kind === 'ok') {
					const added = mode === 'catalog' ? name.trim() : customName.trim()
					onSaved(copy(t(result.needsModels === true ? 'providerSavedInactive' : 'providerAdded'), { provider: added }))
					return
				}
				if (result.kind === 'conflict') {
					setError(t('conflict'))
					await controller.load()
					return
				}
				setError(result.key === undefined ? result.message ?? '' : t(result.key))
			}
			const panelRef = React.useRef(null)
			React.useEffect(() => {
				const root = panelRef.current
				if (root === null) return
				if (typeof root.scrollIntoView === 'function') root.scrollIntoView({ block: 'nearest' })
				if (typeof root.focus === 'function') root.focus({ preventScroll: true })
			}, [])
			const visible = [...providerPresets].sort(compareProviderNames)
			const providerGroups = [
				{ kind: 'model', label: t('providerGroupModels') },
				{ kind: 'agent', label: t('providerGroupAgents') },
			]
			const providerField = h(Field, { key: 'provider', id: `${fieldId}-preset`, label: t('providerField') },
				h('select', {
					id: `${fieldId}-preset`,
					className: 'pa-input',
					value: presetId ?? '',
					disabled: busy,
					'data-provider-preset': 'true',
					'data-autofocus': '',
					onChange: (event) => {
						const next = providerPresets.find((candidate) => candidate.id === event.target.value)
						if (next !== undefined) choose(next)
					},
				},
				h('option', { value: '' }, t('providerSelectPlaceholder')),
				providerGroups.map(({ kind, label }) => {
					const group = visible.filter((candidate) => candidate.kind === kind)
					return group.length === 0 ? null : h('optgroup', { key: kind, label },
						group.map((candidate) => h('option', { key: candidate.id, value: candidate.id }, candidate.name)))
				})))
			const presetHint = preset?.hintKey === undefined ? null : h('p', { key: 'presetHint', className: 'pah-sectionSub' }, t(preset.hintKey))
			const nameField = (key, id, value, onChange) => h(Field, { key, id, label: t('providerName') },
				h('input', {
					id,
					className: 'pa-input',
					type: 'text',
					value,
					disabled: busy,
					placeholder: t('providerNamePlaceholder'),
					onChange: (event) => onChange(event.target.value),
				}))
			const labelField = (key, id, value, onChange) => h(Field, { key, id, label: t('accountLabel') },
				h('input', {
					id,
					className: 'pa-input',
					type: 'text',
					value,
					disabled: busy,
					placeholder: t('accountLabelPlaceholder'),
					onChange: (event) => onChange(event.target.value),
				}))
			const modelCount = (count, key) => count === 0 ? null : h('span', { key, className: 'pa-chip' }, copy(t('modelsReady'), { count }))
			const declaredEndpoint = preset?.baseURL === undefined ? null : h(Field, { key: 'declared-endpoint', id: `${fieldId}-declared-url`, label: t('baseUrl'), hint: t('declaredEndpointHint') },
					h('input', {
						id: `${fieldId}-declared-url`,
						className: 'pa-input',
						type: 'url',
						value: declaredBaseURL,
						disabled: busy,
						spellCheck: false,
						'data-declared-endpoint': 'true',
						onChange: (event) => setDeclaredBaseURL(event.target.value),
					}))
			const declaredModelsSection = preset?.baseURL === undefined ? null : h('div', { key: 'declared-models', className: 'pah-modelsBlock' },
					h('div', { className: 'pah-sectionHead' },
						h('div', { className: 'pah-modelsHeading' },
							h('h3', { className: 'pah-sectionTitle' }, t('modelsSectionTitle')),
							modelCount(effectiveDeclaredModels.length, 'declared-count')),
						h('button', {
							type: 'button',
							className: 'pah-outlineButton',
							disabled: busy || declaredBusy,
							onClick: () => { void discoverDeclared() },
						}, t(declaredBusy ? 'discovering' : 'discover'))),
					declaredError === null ? null : h('p', { className: 'pah-error', role: 'alert' }, declaredError),
					h(Field, { key: 'manual', id: `${fieldId}-declared-models`, label: t('manualModels'), hint: t('manualModelsHint') },
						h(ModelListEditor, { key: preset?.id, t, scope: 'declared', items: declaredItems, onChange: setDeclaredItems, draft: declaredDraft, onDraftChange: setDeclaredDraft, disabled: busy, inputId: `${fieldId}-declared-models` })))
			const catalogAdvanced = h('details', { key: 'advanced', className: 'pah-details' },
				h('summary', null, t('advanced')),
				h('div', { className: 'pah-grid' },
					nameField('name', `${fieldId}-name`, name, setName),
					labelField('label', `${fieldId}-label`, label, setLabel),
					preset?.oauth === true ? null : h(Field, { key: 'ref', id: `${fieldId}-ref`, label: t('accountRef'), hint: t('accountRefHint') },
						h('input', {
							id: `${fieldId}-ref`,
							className: 'pa-input',
							type: 'text',
							value: ref,
							disabled: busy,
							spellCheck: false,
							autoCapitalize: 'off',
							onChange: (event) => setRef(event.target.value),
						}))))
			const oauthSection = preset?.oauth !== true ? null : h('div', { key: 'oauth', className: 'pah-oauthBox' },
				h('p', { className: 'pa-hint' }, t(preset.id === GEMINI_PROVIDER ? 'geminiOauthExplain' : preset.id === CHATGPT_PROVIDER ? 'chatgptOauthExplain' : 'grokOauthExplain')),
				h('div', { className: 'pah-inlineActions' },
					h('button', {
						type: 'button',
						className: 'pa-btnPrimary',
						disabled: busy || oauthStatus === 'waiting' || oauthStatus === 'starting' || oauthStatus === 'exchanging',
						onClick: () => { void startOauth() },
					}, t(oauthStatus === 'ok' ? 'grokRelogin' : oauthStatus === 'failed' ? 'retry' : oauthStatus === 'waiting' ? 'grokWaitingShort' : 'grokLogin'))),
				oauthDevice === null ? null : preset.id === GEMINI_PROVIDER ? h('div', { className: 'pah-fieldsStack' },
					h('p', { className: 'pa-hint' }, t('geminiWaiting')),
					h('a', { className: 'pa-btnLink', href: oauthDevice.authUrl, target: '_blank', rel: 'noreferrer' }, t('geminiOpenLink')),
					h(Field, { id: `${fieldId}-gcode`, label: t('geminiCodeLabel') },
						h('input', {
							id: `${fieldId}-gcode`,
							className: 'pa-input',
							type: 'text',
							value: oauthCode,
							disabled: oauthStatus === 'exchanging',
							spellCheck: false,
							autoCapitalize: 'off',
							autoComplete: 'off',
							placeholder: t('geminiCodePlaceholder'),
							onChange: (event) => setOauthCode(event.target.value),
						})),
					h('div', { className: 'pah-inlineActions' },
						h('button', {
							type: 'button',
							className: 'pa-btnPrimary',
							disabled: busy || oauthStatus === 'exchanging' || oauthCode.trim().length === 0,
							onClick: () => { void completeOauth() },
						}, t(oauthStatus === 'exchanging' ? 'geminiCompleting' : 'geminiComplete')))) : h('div', { className: 'pa-grokCode' },
					h('span', { className: 'pa-grokCodeValue' }, oauthDevice.userCode),
					h('a', {
						className: 'pa-btnLink',
						href: oauthDevice.verificationUriComplete ?? oauthDevice.verificationUri,
						target: '_blank',
						rel: 'noreferrer',
					}, t('grokOpenLink'))),
				oauthStatus === 'ok'
					? h('p', { className: 'pa-hint pa-testOk' }, copy(t(preset.id === GEMINI_PROVIDER ? 'geminiSignedIn' : preset.id === CHATGPT_PROVIDER ? 'chatgptSignedIn' : 'grokSignedIn'), { account: oauthEmail ?? t(preset.id === GEMINI_PROVIDER ? 'geminiAccount' : preset.id === CHATGPT_PROVIDER ? 'chatgptAccount' : 'grokAccount') }))
					: null,
				oauthError === null ? null : h('p', { className: 'pa-hint pa-error', role: 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, oauthError))
			const catalogPanel = h('div', { key: 'panel', id: `${fieldId}-panel`, role: 'tabpanel', className: 'pah-addPanel', 'data-add-mode': 'catalog' },
				providerField,
				presetHint,
				preset?.kind === 'agent'
				? (preset.id === 'grok-build' || preset.id === 'google-ai-plan'
					? h('div', { key: 'agent-provider-login', 'data-provider-kind': 'agent', className: 'pah-agentSection' },
						h(BuiltinAgentAddBox, {
							key: preset.id,
							t,
							providerId: preset.id,
							name: preset.id === 'grok-build' ? 'Grok Build' : 'Antigravity',
							onClose,
						}))
					: isExternalAgentUiId(preset.id)
						? h('div', { key: 'agent-provider-login', 'data-provider-kind': 'agent', className: 'pah-agentSection' },
							h(ExternalAgentAddBox, { key: preset.id, t, preset, onSaved, onClose }))
						: h('div', { key: 'agent-provider-login', 'data-provider-kind': 'agent', className: 'pah-agentSection' },
							h('span', { className: 'ps-count' }, '该智能体提供商暂未接入。')))
					: h(React.Fragment, null,
						oauthSection,
						declaredEndpoint,
						preset?.oauth === true ? null : h(Field, { key: 'key', id: `${fieldId}-key`, label: t('accountKey'), hint: preset === undefined ? undefined : copy(t('presetEnvHint'), { env: preset.env }) },
							h(KeyInput, { id: `${fieldId}-key`, value: key, onChange: setKey, disabled: busy, t, placeholder: t('accountKeyPlaceholder') })),
						declaredModelsSection,
						preset === undefined || preset.oauth === true || preset.baseURL !== undefined ? null : h('div', { key: 'catalog-models', className: 'pah-modelsBlock' },
							h('h3', { className: 'pah-sectionTitle' }, t('modelsSectionTitle')),
							h('p', { className: 'pah-sectionSub' }, t('chooseProviderHint'))),
						catalogAdvanced))
			const customAdvanced = h('details', { key: 'advanced', className: 'pah-details' },
				h('summary', null, t('advanced')),
				h('div', { className: 'pah-grid' },
					labelField('clabel', `${fieldId}-clabel`, customLabel, setCustomLabel),
					h(Field, { key: 'cref', id: `${fieldId}-cref`, label: t('accountRef'), hint: t('accountRefHint') },
						h('input', {
							id: `${fieldId}-cref`,
							className: 'pa-input',
							type: 'text',
							value: customRef.length === 0 ? refFromRoute(customId.trim()) : customRef,
							disabled: busy,
							spellCheck: false,
							autoCapitalize: 'off',
							onChange: (event) => setCustomRef(event.target.value),
						}))))
			const customPanel = h('div', { key: 'panel', id: `${fieldId}-panel`, role: 'tabpanel', className: 'pah-addPanel', 'data-add-mode': 'custom' },
				h('div', { key: 'identity', className: 'pah-grid' },
					h(Field, { key: 'id', id: `${fieldId}-cid`, label: t('customId'), hint: t('customIdHint') },
						h('input', {
							id: `${fieldId}-cid`,
							className: 'pa-input',
							type: 'text',
							value: customId,
							disabled: busy,
							spellCheck: false,
							autoCapitalize: 'off',
							placeholder: t('customIdPlaceholder'),
							'data-autofocus': '',
							onChange: (event) => setCustomId(event.target.value),
						})),
					nameField('name', `${fieldId}-cname`, customName, setCustomName)),
				h('div', { key: 'endpoint', className: 'pah-grid' },
					h(Field, { key: 'api', id: `${fieldId}-api`, label: t('customApi') },
						h('select', {
							id: `${fieldId}-api`,
							className: 'pa-input',
							value: protocol,
							disabled: busy,
							onChange: (event) => setProtocol(event.target.value),
						}, PROTOCOLS.map((option) => h('option', { key: option.value, value: option.value }, t(option.key))))),
					h(Field, { key: 'url', id: `${fieldId}-url`, label: t('baseUrl') },
						h('input', {
							id: `${fieldId}-url`,
							className: 'pa-input',
							type: 'url',
							value: baseUrl,
							disabled: busy,
							placeholder: t('baseUrlPlaceholder'),
							spellCheck: false,
							onChange: (event) => setBaseUrl(event.target.value),
						}))),
				h(Field, { key: 'ckey', id: `${fieldId}-ckey`, label: t('accountKey') },
					h(KeyInput, { id: `${fieldId}-ckey`, value: customKey, onChange: setCustomKey, disabled: busy, t, placeholder: t('accountKeyPlaceholder') })),
				h('div', { key: 'models', className: 'pah-modelsBlock' },
					h('div', { className: 'pah-sectionHead' },
						h('div', { className: 'pah-modelsHeading' },
							h('h3', { className: 'pah-sectionTitle' }, t('modelsSectionTitle')),
							modelCount(effectiveCustomModels.length, 'custom-count')),
						h('button', {
							type: 'button',
							className: 'pah-outlineButton',
							disabled: busy || discovering,
							onClick: () => { void discover() },
						}, t(discovering ? 'discovering' : 'discover'))),
					h(Field, { key: 'manual', id: `${fieldId}-manual-models`, label: t('manualModels'), hint: t('manualModelsHint') },
						h(ModelListEditor, { t, scope: 'custom', items: customItems, onChange: setCustomItems, draft: customDraft, onDraftChange: setCustomDraft, disabled: busy, inputId: `${fieldId}-manual-models` }))),
				customAdvanced)
			const acpField = (key, id, label, control, hint) => h(Field, { key, id, label, ...(hint === undefined ? {} : { hint }) }, control)
			const acpPanel = h('div', { key: 'panel', id: `${fieldId}-panel`, role: 'tabpanel', className: 'pah-addPanel', 'data-add-mode': 'custom-agent' },
				h('div', { key: 'main', className: 'pah-grid' },
					h(Field, { key: 'command', id: `${fieldId}-acp-command`, label: t('customAgentCommand'), hint: t('customAgentCommandHint') },
						h('input', {
							id: `${fieldId}-acp-command`,
							className: 'pa-input',
							type: 'text',
							value: acpCommand,
							disabled: busy,
							spellCheck: false,
							placeholder: t('customAgentCommandPlaceholder'),
							'data-custom-agent-command': 'true',
							'data-autofocus': '',
							onChange: (event) => setAcpCommand(event.target.value),
						})),
					h(Field, { key: 'args', id: `${fieldId}-acp-args`, label: t('customAgentArgs'), hint: t('customAgentArgsHint') },
						h('input', {
							id: `${fieldId}-acp-args`,
							className: 'pa-input',
							type: 'text',
							value: acpArgsText,
							disabled: busy,
							spellCheck: false,
							placeholder: t('customAgentArgsPlaceholder'),
							'data-custom-agent-args': 'true',
							onChange: (event) => setAcpArgsText(event.target.value),
						})),
					h(Field, { key: 'name', id: `${fieldId}-acp-name`, label: t('customAgentName') },
						h('input', {
							id: `${fieldId}-acp-name`,
							className: 'pa-input',
							type: 'text',
							value: acpAgentName,
							disabled: busy,
							placeholder: t('customAgentNamePlaceholder'),
							'data-custom-agent-name': 'true',
							onChange: (event) => setAcpAgentName(event.target.value),
						}))),
				h('div', { key: 'test', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
					h('button', {
						type: 'button',
						className: 'pah-outlineButton',
						disabled: busy || acpTesting,
						'data-custom-agent-test': 'true',
						onClick: () => { void testCustomAgent() },
					}, acpTesting ? t('customAgentTesting') : t('customAgentTest')),
					acpTestState === null
						? null
						: h('p', {
							key: 'result',
							className: acpTestState.ok ? 'pa-hint pa-testOk' : 'pah-error',
							role: acpTestState.ok ? 'status' : 'alert',
							'data-custom-agent-test-result': acpTestState.ok ? 'ok' : 'error',
							style: { margin: 0, flex: '1 1 240px', minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
						}, acpTestState.text)),
				h('details', { key: 'advanced', className: 'pah-details' },
					h('summary', null, t('advanced')),
					h('div', { className: 'pah-grid' },
						h('div', { key: 'env', style: { gridColumn: '1 / -1', minWidth: 0 } },
							acpField('env', `${fieldId}-acp-env`, t('customAgentEnv'), h(EnvVarListEditor, {
								t,
								rows: acpEnvRows,
								onChange: setAcpEnvRows,
								disabled: busy,
							}), t('customAgentEnvHint'))))))
			const isAgentAdd = mode === 'catalog' && preset?.kind === 'agent'
			return h('div', {
				ref: panelRef,
				className: 'pah-addCard',
				'data-add-provider-panel': 'true',
				role: 'region',
				'aria-label': t('addProviderTitle'),
				tabIndex: -1,
				onKeyDown: (event) => {
					if (event.key === 'Escape' && !busy) {
						event.stopPropagation()
						onClose()
					}
				},
			},
				h('div', { className: 'pah-addModes' },
					h('div', { className: 'pah-seg', role: 'tablist', 'aria-label': t('addProvider') },
						h('button', {
							type: 'button',
							role: 'tab',
							className: 'pah-segButton',
							'aria-selected': mode === 'catalog',
							disabled: busy,
							onClick: () => { setMode('catalog'); setError(null) },
						}, t('modeCatalog')),
						h('button', {
							type: 'button',
							role: 'tab',
							className: 'pah-segButton',
							'aria-selected': mode === 'custom',
							disabled: busy,
							onClick: () => { setMode('custom'); setError(null) },
						}, t('modeCustom')),
						h('button', {
							type: 'button',
							role: 'tab',
							className: 'pah-segButton',
							'aria-selected': mode === 'custom-agent',
							'data-add-tab': 'custom-agent',
							disabled: busy,
							onClick: () => { setMode('custom-agent'); setError(null) },
						}, t('modeCustomAgent'))),
					h('p', { className: 'pah-addHint' }, mode === 'catalog' ? t('addCatalogHint') : mode === 'custom' ? t('addCustomHint') : t('addCustomAgentHint'))),
				[mode === 'catalog' ? catalogPanel : mode === 'custom' ? customPanel : acpPanel, error === null ? null : h('p', { key: 'error', className: 'pah-error', role: 'alert' }, error)],
				h('div', { className: 'pah-editorFooter' },
					isAgentAdd
						? h('button', { type: 'button', className: 'pa-btnSecondary', disabled: busy, onClick: onClose }, t('cancel'))
						: h(DialogActions, {
							t,
							busy,
							confirmLabel: 'createProvider',
							busyLabel: 'creating',
							onCancel: onClose,
							onConfirm: submit,
							confirmDisabled: mode === 'custom-agent' ? false : (state.status !== 'ready' || state.writable !== true),
						})))
		}
		//#endregion

		//#region page pieces
		/** One account row with its activate/test/edit/delete actions. */
		function AccountRow({ t, provider, providerIndex, account, accountIndex, active, configured, disabled, testState, onAction, onTest, onProbe, native, grok, onGrokLogin, onGrokLogout, usage }) {
			const key = `account:${providerIndex}:${accountIndex}`
			const chatgptNative = native === true && provider.id === CHATGPT_PROVIDER
			const geminiNative = native === true && provider.id === GEMINI_PROVIDER
			const nativeAccountKey = geminiNative ? 'geminiAccount' : chatgptNative ? 'chatgptAccount' : 'grokAccount'
			const nativeSignedInKey = geminiNative ? 'geminiSignedIn' : chatgptNative ? 'chatgptSignedIn' : 'grokSignedIn'
			const nativeSignedOutKey = geminiNative ? 'geminiSignedOut' : chatgptNative ? 'chatgptSignedOut' : 'grokSignedOut'
			const nativeLoginFailedKey = geminiNative ? 'geminiLoginFailed' : chatgptNative ? 'chatgptLoginFailed' : 'grokLoginFailed'
			const meters = usage?.balance === undefined || (usage.balance.ok !== true && usage.balance.stale !== true) ? [] : usage.balance.meters
			const totals = usage?.totals
			const balanceFailure = usage?.balance !== undefined && usage.balance.ok !== true ? usage.balance : undefined
			const usageDetail = meters.length === 0 && totals === undefined && balanceFailure === undefined
				? null
				: h('span', { className: 'pa-accountUsage' },
					meters.length === 0 ? null : h('span', {
						className: 'pa-usageMeters',
						role: 'group',
						'aria-label': copy(t('gaugeGroupLabel'), { account: account.label }),
					}, meters.map((meter) => h(CompactMeter, { key: meter.id, t, meter }))),
					totals === undefined ? null : h('span', { className: 'pa-usageText' }, copy(t('usageLine'), {
						tokens: formatTokens(totals.tokens),
						requests: formatCount(totals.requests),
						failures: formatCount(totals.failures),
					})),
					balanceFailure === undefined ? null : h('span', { className: 'pa-usageWarn' }, t('balanceUnavailable')))
			const grokDetail = native === true
				? h('span', { className: 'pa-grokDetail' },
					h('span', { className: cx('pa-grokStatus', grok?.status === 'failed' && 'pa-error') }, grok?.status === 'signedIn'
						? copy(t(nativeSignedInKey), { account: grok.email ?? grok.displayLabel ?? t(nativeAccountKey) })
						: grok?.status === 'waiting'
							? t('grokWaiting')
							: grok?.status === 'failed'
								? grok.message ?? t(nativeLoginFailedKey)
								: t(nativeSignedOutKey)),
					grok?.device === null || grok?.device === undefined ? null : h('span', { className: 'pa-grokCode' },
						h('span', { className: 'pa-grokCodeValue' }, grok.device.userCode),
						h('a', {
							className: 'pa-btnLink',
							href: grok.device.verificationUriComplete ?? grok.device.verificationUri,
							target: '_blank',
							rel: 'noreferrer',
						}, t('grokOpenLink'))),
					)
				: null
			const testMessage = testState === undefined ? null : h('p', {
				className: cx('pa-testLine', testState.status === 'ok' ? 'pa-testOk' : testState.status === 'error' ? 'pa-testError' : undefined),
				role: 'status',
			}, testState.message)
			const accountStatus = native === true
				? t(configured ? 'accountCardSignedIn' : 'accountCardSignedOut')
				: t(configured ? 'accountStatusReady' : 'accountStatusMissing')
			const accountRows = [[t('accountRef'), account.ref]]
			for (const meter of meters) accountRows.push([gaugeLabel(t, meter), meterDetailSegments(t, meter)])
			if (totals !== undefined) {
				accountRows.push(
					[t('detailsTokensToday'), formatCount(totals.tokens)],
					[t('detailsRequestsToday'), formatCount(totals.requests)],
					[t('detailsFailuresToday'), formatCount(totals.failures)],
				)
			}
			const row = h('li', { className: 'pa-account' },
				h(StatusDot, { on: configured, label: t(configured ? 'credentialConfigured' : 'credentialMissing') }),
				h('div', { className: 'pa-accountIdentity' },
					h('span', { className: 'pa-accountLabel' },
						account.label,
						active ? h('span', { className: 'pa-badge' }, t('activeAccount')) : null),
					h('span', { className: 'pa-ref' }, account.ref),
					grokDetail,
					usageDetail,
					testMessage),
				h('span', { className: 'pa-rowActions' },
					native === true ? h('button', {
						type: 'button',
						className: 'pa-btnPrimary pa-btnSmall',
						disabled,
						onClick: () => { void onGrokLogin() },
					}, t(configured ? 'grokRelogin' : 'grokLogin')) : null,
					active ? null : h('button', {
						type: 'button',
						className: 'pa-btnSecondary pa-btnSmall',
						disabled,
						onClick: () => onAction({ kind: 'activate', providerIndex, provider, account }),
					}, t('activate')),
					h('button', {
						type: 'button',
						className: 'pa-btnSecondary pa-btnSmall',
						disabled: disabled || testState?.status === 'running',
						onClick: () => (native
							? onProbe(key)
							: onTest(key, { provider: provider.id, ref: account.ref }, active ? undefined : t('testInactiveNote'))),
					}, t(testState?.status === 'running' ? 'testing' : 'test')),
					native === true ? null : h('button', {
						type: 'button',
						className: 'pa-btnSecondary pa-btnSmall',
						disabled,
						onClick: () => onAction({ kind: 'account-edit', providerIndex, provider, accountIndex, account }),
					}, t('edit')),
					native === true ? h('button', {
						type: 'button',
						className: 'pa-btnSecondary pa-btnSmall',
						disabled: disabled || !configured,
						onClick: () => { void onGrokLogout() },
					}, t('grokLogout')) : null,
					h('button', {
						type: 'button',
						className: 'pa-btnDanger pa-btnSmall',
						disabled,
						onClick: () => onAction({ kind: 'account-delete', providerIndex, provider, accountIndex, account }),
					}, t('remove'))))
			return h(DshHoverCard, {
				grouped: true,
				side: 'end',
				gap: 16,
				openDelayMs: 300,
				surface: 'theme',
				anchor: row,
				content: h(HoverDetails, {
					title: account.label,
					caption: `${provider.name} · ${provider.id}`,
					status: accountStatus,
					tone: configured ? 'ok' : 'error',
					description: t('accountCardManage'),
					rows: accountRows,
				}),
			})
		}

		/** One provider card: identity, status, accounts, and card-level actions. */
		function ProviderCard({ t, state, provider, providerIndex, disabled, testState, onAction, onTest, onProbe, onAddAccount, grok, onGrokLogin, onGrokLogout, usageData }) {
			const route = state.routes[provider.id]
			// Providers this plugin serves itself have no pi-ai route by design.
			const native = isNativeProvider(provider.id)
			const activeRef = asString(route?.apiKeyEnv)
			const active = provider.accounts.find((account) => account.ref === activeRef) ?? provider.accounts[0]
			const activeConfigured = active === undefined ? false : credentialConfigured(state.credentials, active.ref)
			const diagnostic = asString(state.diagnostics?.[provider.id]?.error)
			const providerTest = testState(`provider:${providerIndex}`)
			const providerStatus = active === undefined
				? t('providerStatusNoAccount')
				: t(activeConfigured ? 'accountStatusReady' : 'accountStatusMissing')
			const providerRows = [
				[t('providerCardKind'), native ? t('providerKindOAuth') : provider.catalog ? t('providerKindCatalog') : t('providerKindCustom')],
				[t('providerCardAccounts'), formatCount(provider.accounts.length)],
				[t('providerCardActive'), active === undefined ? t('providerStatusNoAccount') : active.label],
			]
			const customDraft = !native && provider.catalog === false
			const customModelCount = Array.isArray(provider.models) ? provider.models.length : 0
			if (customDraft) providerRows.push([t('providerCardModels'), formatCount(customModelCount)])
			if (active !== undefined) providerRows.push([t('accountRef'), active.ref])
			const head = h('div', { className: 'pa-cardHead' },
					h('span', { className: 'pa-name' }, provider.name),
					h('span', { className: 'pa-chip', 'data-provider-id': provider.id }, provider.id),
					active === undefined ? null : h(StatusDot, { on: activeConfigured, label: t(activeConfigured ? 'credentialConfigured' : 'credentialMissing') }),
					provider.catalog ? h('span', { className: 'pa-chip' }, t('catalogTag')) : null,
					h('span', { className: 'pa-rowActions' },
						h('button', {
							type: 'button',
							className: 'pa-btnSecondary pa-btnSmall',
							disabled: disabled || providerTest?.status === 'running',
							onClick: () => (native
								? onProbe(`provider:${providerIndex}`, active?.ref)
								: onTest(`provider:${providerIndex}`, { provider: provider.id }, undefined)),
						}, t(providerTest?.status === 'running' ? 'testing' : 'test')),
						h('button', {
							type: 'button',
							className: 'pa-btnDanger pa-btnSmall',
							disabled,
							onClick: () => onAction({ kind: 'provider-delete', providerIndex, provider }),
						}, t('removeProvider'))))
			return h('li', { className: 'pa-card' },
				h(DshHoverCard, {
					grouped: true,
					side: 'end',
					gap: 16,
					openDelayMs: 300,
					surface: 'theme',
					anchor: head,
					content: h(HoverDetails, {
						title: provider.name,
						caption: provider.id,
						status: providerStatus,
						tone: active === undefined ? 'warn' : activeConfigured ? 'ok' : 'error',
						description: t('providerCardManage'),
						rows: providerRows,
					}),
				}),
				diagnostic === undefined ? null : h('p', { className: 'pa-routeError', role: 'alert' }, diagnostic),
				provider.accounts.length === 0
					? null
					: h('div', { className: 'pa-switcher' },
						h('span', { className: 'pa-switcherLabel' }, t('switchAccount')),
						h('div', {
							className: 'pa-switcherButtons',
							role: 'group',
							'aria-label': copy(t('switchGroupLabel'), { provider: provider.name }),
						},
							provider.accounts.map((candidate, accountIndex) => {
								const isActive = candidate === active
								return h('button', {
									key: `${candidate.id}:${accountIndex}`,
									type: 'button',
									className: cx('pa-switchBtn', isActive && 'pa-switchActive'),
									'aria-pressed': isActive ? 'true' : 'false',
									disabled,
									onClick: () => {
										if (!isActive) onAction({ kind: 'activate', providerIndex, provider, account: candidate, accountIndex })
									},
								}, candidate.label)
							})),
						h('span', { className: 'pa-switcherHint' }, t('switchHint'))),
				native
					? h('div', { className: 'pa-routeRepair' },
						h('p', { className: 'pa-hint' }, t(native && provider.id === CHATGPT_PROVIDER ? 'chatgptNativeHint' : native && provider.id === GEMINI_PROVIDER ? 'geminiNativeHint' : 'nativeProviderHint')))
					: route === undefined
					? h('div', { className: 'pa-routeRepair' },
						h('p', { className: 'pa-hint' }, t(customDraft && customModelCount === 0 ? 'providerNeedsModels' : 'providerRouteMissing')),
						h('div', { className: 'pa-rowActions' },
							customDraft ? h('button', {
								type: 'button',
								className: 'pa-btnSecondary pa-btnSmall',
								disabled,
								'data-edit-provider-models': 'true',
								onClick: () => onAction({ kind: 'provider-models', providerIndex, provider }),
							}, t('editModels')) : null,
							provider.accounts.length === 0 || disabled || (customDraft && customModelCount === 0)
								? null
								: h('button', {
								type: 'button',
								className: 'pa-btnSecondary pa-btnSmall',
								onClick: () => onAction({ kind: 'activate', providerIndex, provider, account: provider.accounts[0] }),
							}, t('createRoute'))))
					: customDraft
					? h('div', { className: 'pa-routeRepair' },
						customModelCount === 0
							? h('p', { className: 'pa-hint' }, t('providerNeedsModels'))
							: h('span', { className: 'pa-hint' }, `${t('providerCardModels')} · ${formatCount(customModelCount)}`),
						h('button', {
							type: 'button',
							className: 'pa-btnSecondary pa-btnSmall',
							disabled,
							'data-edit-provider-models': 'true',
							onClick: () => onAction({ kind: 'provider-models', providerIndex, provider }),
						}, t('editModels')))
					: null,
				provider.accounts.length === 0
					? h('p', { className: 'pa-hint' }, t('noAccounts'))
					: h('ul', { className: 'pa-accountList' },
						provider.accounts.map((account, accountIndex) => h(AccountRow, {
							key: `${account.ref}:${accountIndex}`,
							t,
							provider,
							providerIndex,
							account,
							accountIndex,
							native,
							onProbe: (key) => onProbe(key, account.ref),
							usage: usageSlice(usageData, provider.id, account),
							grok: native
								? { status: credentialConfigured(state.credentials, account.ref) ? 'signedIn' : 'signedOut', email: account.label }
								: grok,
							onGrokLogin: () => onGrokLogin(account, accountIndex),
							onGrokLogout: () => onGrokLogout(account),
							active: account === active,
							configured: credentialConfigured(state.credentials, account.ref),
							disabled,
							testState: testState(`account:${providerIndex}:${accountIndex}`),
							onAction,
							onTest,
						}))),
				providerTest?.message === undefined ? null : h('p', {
					className: cx('pa-testLine', providerTest.status === 'ok' ? 'pa-testOk' : 'pa-testError'),
					role: 'status',
				}, providerTest.message),
				h('div', { className: 'pa-cardActions' },
					h('button', {
						type: 'button',
						className: 'pa-btnSecondary pa-btnSmall',
						disabled,
						onClick: () => onAddAccount(providerIndex, provider),
					}, t('addAccount'))))
		}

		/** First-run empty state plus the llm-pi-ai import card. */
		function EmptyState({ t, state, disabled, importing, onAdd, onImport, importError }) {
			const routes = Object.entries(state.routes ?? {})
			return h(React.Fragment, null,
				h('div', { className: 'pa-emptyCard' },
					h('p', { className: 'pa-cardTitle' }, t('emptyTitle')),
					h('p', { className: 'pa-hint' }, t('emptyDescription')),
					h('div', { className: 'pa-cardActions' },
						h('button', { type: 'button', className: 'pa-btnPrimary', disabled, onClick: onAdd }, t('addProvider')))),
				routes.length === 0 ? null : h('div', { className: 'pa-emptyCard' },
					h('p', { className: 'pa-cardTitle' }, t('importTitle')),
					h('p', { className: 'pa-hint' }, t('importDescription')),
					h('ul', { className: 'pa-importList' },
						routes.map(([id, route]) => h('li', { key: id, className: 'pa-importRow' },
							h('span', { className: 'pa-chip' }, id),
							h('span', { className: 'pa-hint' }, asString(route?.apiKeyEnv) === undefined ? t('importRefUnset') : copy(t('importRefSet'), { ref: asString(route.apiKeyEnv) }))))),
					importError === null ? null : h('p', { className: 'pa-error', role: 'alert' }, importError),
					h('div', { className: 'pa-cardActions' },
						h('button', { type: 'button', className: 'pa-btnSecondary', disabled: disabled || importing, onClick: onImport }, t(importing ? 'importing' : 'importAction')))))
		}

		function FailoverCard({ t, state, disabled, busy, onToggle }) {
			const failover = state.failover ?? { enabled: false, codes: [], maxHops: undefined }
			return h('div', { className: 'pa-failoverCard' },
				h('div', { className: 'pa-switchRow' },
					h('p', { className: 'pa-cardTitle' }, t('failoverTitle')),
					h(Switch, {
						checked: failover.enabled === true,
						onChange: onToggle,
						label: t('failoverTitle'),
						disabled: disabled || busy,
					})),
				h('p', { className: 'pa-hint' }, t('failoverHint')),
				h('div', { className: 'pa-codeChips' },
					h('span', { className: 'pa-hint' }, t('failoverCodes')),
					failover.codes.length === 0
						? h('span', { className: 'pa-hint' }, t('failoverNoCodes'))
						: failover.codes.map((code) => h('span', { key: code, className: 'pa-code' }, code))),
				failover.maxHops === undefined ? null : h('p', { className: 'pa-hint' }, copy(t('failoverHops'), { hops: failover.maxHops })))
		}

		/** Parse one integer percentage from an input string. */
		function positiveCompactionPercent(value) {
			const text = String(value).trim()
			if (!/^[0-9]+$/.test(text)) return undefined
			const number = Number(text)
			return Number.isInteger(number) && number >= 1 && number <= 100 ? number : undefined
		}
		/** Enabled native model-provider overrides, each with one percentage. */
		function compactionProviderUiRows(policy) {
			return (policy?.providerOverrides ?? []).map((entry) => ({ provider: entry.provider, percentText: String(entry.thresholdPercent) }))
		}
		/** Both external Agent Provider rows; the master switch defaults off (vendor default). */
		function compactionAgentUiRows(policy) {
			const active = normalizeCompaction(policy).agentProviderOverrideEnabled
			return EXTERNAL_AGENT_COMPACTION.map((definition) => {
				const entry = Array.isArray(policy?.agentProviderOverrides)
					? policy.agentProviderOverrides.find((item) => item.provider === definition.id)
					: undefined
				return {
					provider: definition.id,
					override: active.includes(definition.id),
					enabled: entry !== undefined,
					percentText: String(entry?.thresholdPercent ?? policy?.thresholdPercent ?? COMPACTION_DEFAULTS.thresholdPercent),
				}
			})
		}
		/** External ACP Agent routes are configured in their own Agent Provider section. */
		function isAgentRouteProvider(id) {
			return typeof id === 'string' && (id.startsWith('acp-') || id === 'google-ai-plan' || id === 'grok-build')
		}
		function validateCompactionDraft(t, percent, providerRows, agentRows) {
			const errors = []
			const globalPercent = positiveCompactionPercent(percent)
			if (globalPercent === undefined) errors.push(t('compactionErrorPercent'))
			if (providerRows.length > MAX_PROVIDER_OVERRIDES) errors.push(t('compactionErrorMaxProviders'))
			const providerCounts = new Map()
			const checkedProviders = providerRows.map((row) => {
				const provider = String(row.provider ?? '').trim()
				const thresholdPercent = positiveCompactionPercent(row.percentText)
				const rowErrors = []
				if (thresholdPercent === undefined) rowErrors.push(t('compactionProviderErrorPercent'))
				if (provider.length > 0) providerCounts.set(provider, (providerCounts.get(provider) ?? 0) + 1)
				return { row, provider, thresholdPercent, rowErrors }
			})
			for (const item of checkedProviders) {
				if (item.provider.length > 0 && providerCounts.get(item.provider) > 1) item.rowErrors.push(t('compactionErrorDuplicateProvider'))
			}
			const checkedAgents = (agentRows ?? []).map((row) => {
				const definition = EXTERNAL_AGENT_COMPACTION.find((item) => item.id === row.provider)
				const override = row.override === true && definition !== undefined
				const enabled = row.enabled === true && definition !== undefined
				const thresholdPercent = positiveCompactionPercent(row.percentText)
				const rowErrors = enabled && thresholdPercent === undefined ? [t('compactionProviderErrorPercent')] : []
				return { row, provider: row.provider, override, enabled, thresholdPercent, rowErrors }
			})
			const valid = errors.length === 0 && checkedProviders.every((item) => item.rowErrors.length === 0)
				&& checkedAgents.every((item) => item.rowErrors.length === 0)
			return {
				valid,
				errors,
				checkedProviders,
				checkedAgents,
				draft: valid ? {
					thresholdPercent: globalPercent,
					providerOverrides: checkedProviders.map((item) => ({ provider: item.provider, thresholdPercent: item.thresholdPercent })),
					agentProviderOverrideEnabled: checkedAgents.filter((item) => item.override).map((item) => item.provider),
					agentProviderOverrides: checkedAgents.filter((item) => item.enabled).map((item) => ({ provider: item.provider, thresholdPercent: item.thresholdPercent })),
				} : undefined,
			}
		}
		/**
		 * The official external Agent Providers share one Host snapshot endpoint.
		 * A short module cache avoids a loading flicker when the settings page, the
		 * add dialog, or the account dialog remounts.
		 */
		const EXTERNAL_AGENTS_API = '/api/provider-external-agents'
		const EXTERNAL_AGENTS_CHANGED_EVENT = 'dsh-external-agents-changed'
		const ACCOUNTS_CHANGED_EVENT = 'dsh-provider-hub:accounts-changed'
		const EXTERNAL_AGENTS_CACHE_MS = 5000
		const EXTERNAL_AGENT_UI_IDS = Object.freeze([
			'github-copilot', 'codebuddy', 'kiro', 'devin', 'qoder',
			'auggie', 'amp', 'factory-droid', 'junie', 'muse-code',
		])
		const externalAgentsUiCache = { at: 0, providers: [] }
		function isExternalAgentUiId(id) {
			return EXTERNAL_AGENT_UI_IDS.includes(id)
		}
		/** Tell every mounted external-Agent surface to re-read the Host snapshot. */
		function notifyExternalAgentsChanged() {
			if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
				window.dispatchEvent(new Event(EXTERNAL_AGENTS_CHANGED_EVENT))
			}
		}
		/** Broadcast any account/config mutation to every mounted view and the usage store. */
		function notifyAccountsChanged(detail = {}) {
			if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
			let event
			const CustomCtor = typeof window.CustomEvent === 'function'
				? window.CustomEvent
				: (typeof CustomEvent === 'function' ? CustomEvent : undefined)
			if (typeof CustomCtor === 'function') {
				try { event = new CustomCtor(ACCOUNTS_CHANGED_EVENT, { detail }) } catch {}
			}
			if (event !== undefined) {
				try {
					window.dispatchEvent(event)
					return
				} catch {}
			}
			const EventCtor = typeof window.Event === 'function'
				? window.Event
				: (typeof Event === 'function' ? Event : undefined)
			if (typeof EventCtor !== 'function') return
			try {
				const fallback = new EventCtor(ACCOUNTS_CHANGED_EVENT)
				try { Object.defineProperty(fallback, 'detail', { value: detail, enumerable: true, configurable: true }) } catch {}
				window.dispatchEvent(fallback)
			} catch {}
		}
		/** Read the external Agent snapshot, reusing a response younger than EXTERNAL_AGENTS_CACHE_MS. */
		async function fetchExternalAgentProviders(force = false) {
			if (!force && externalAgentsUiCache.at > 0 && Date.now() - externalAgentsUiCache.at < EXTERNAL_AGENTS_CACHE_MS) return externalAgentsUiCache.providers
			const response = await fetch(EXTERNAL_AGENTS_API, { credentials: 'same-origin' })
			let body
			try { body = await response.json() } catch { body = undefined }
			if (body?.ok !== true || !Array.isArray(body.providers)) throw new Error(body?.error ?? `HTTP ${response.status}`)
			Object.assign(externalAgentsUiCache, { at: Date.now(), providers: body.providers })
			return body.providers
		}
		/** POST one external Agent action and refresh the cached snapshot from its reply. */
		async function postExternalAgentAction(input) {
			const response = await fetch(EXTERNAL_AGENTS_API, {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(input),
			})
			let body
			try { body = await response.json() } catch { body = undefined }
			if (Array.isArray(body?.providers)) Object.assign(externalAgentsUiCache, { at: Date.now(), providers: body.providers })
			return { status: response.status, body: body !== null && typeof body === 'object' ? body : { ok: false, error: `HTTP ${response.status}` } }
		}
		/**
		 * Managed Agent client status, cached briefly across the settings page and
		 * dialogs. A Host without these routes (404) degrades silently to `null`.
		 */
		const AGENT_CLIENTS_API = '/api/provider-agent-clients'
		const AGENT_CLIENTS_CHANGED_EVENT = 'dsh-agent-clients-changed'
		const AGENT_CLIENTS_CACHE_MS = 5000
		const agentClientsUiCache = { at: 0, data: null }
		const AGENT_CLIENT_PHASE_LABELS = Object.freeze({
			prepare: '准备',
			install: '安装 npm 包',
			download: '下载中',
			verify: '校验完整性',
			extract: '解压中',
			'verify-install': '验收安装',
			activate: '切换槽位',
			cleanup: '清理旧版本',
			done: '完成',
		})
		function agentClientPhaseLabel(phase) {
			return AGENT_CLIENT_PHASE_LABELS[phase] ?? (typeof phase === 'string' && phase.length > 0 ? phase : '准备')
		}
		/** Broadcast that a managed client changed and wake the external-Agent/Grok snapshots. */
		function notifyAgentClientsChanged() {
			if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
				window.dispatchEvent(new Event(AGENT_CLIENTS_CHANGED_EVENT))
			}
			notifyExternalAgentsChanged()
		}
		/** Read the managed-client snapshot, reusing a response younger than AGENT_CLIENTS_CACHE_MS. */
		async function fetchAgentClients(force = false) {
			if (!force && agentClientsUiCache.data !== null && Date.now() - agentClientsUiCache.at < AGENT_CLIENTS_CACHE_MS) return agentClientsUiCache.data
			try {
				const response = await fetch(AGENT_CLIENTS_API, { credentials: 'same-origin' })
				if (!response || response.ok !== true) return null
				let body
				try { body = await response.json() } catch { return null }
				if (body === null || typeof body !== 'object' || body.ok === false || !Array.isArray(body.providers)) return null
				const data = { ...body }
				Object.assign(agentClientsUiCache, { at: Date.now(), data })
				return data
			} catch {
				return null
			}
		}
		/** POST one managed-client action; never throws, and folds full snapshots into the cache. */
		async function postAgentClientAction(payload) {
			let response
			try {
				response = await fetch(AGENT_CLIENTS_API, {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(payload),
				})
			} catch (error) {
				return { status: 0, body: { ok: false, error: messageOf(error) } }
			}
			let body
			try { body = await response.json() } catch { body = undefined }
			const normalized = body !== null && typeof body === 'object' ? body : { ok: false, error: `HTTP ${response.status}` }
			if (normalized.ok === true && Array.isArray(normalized.providers)) {
				const base = agentClientsUiCache.data ?? {}
				const next = { ...base, ...normalized, providers: normalized.providers }
				if (Array.isArray(normalized.jobs)) next.jobs = normalized.jobs
				Object.assign(agentClientsUiCache, { at: Date.now(), data: next })
			}
			return { status: response.status, body: normalized }
		}
		/** One-line CLI discovery state for a snapshot entry. */
		function externalAgentCliStatusText(p) {
			const resolved = p.resolvedCommand || p.command || ''
			if (p.launchSource === 'custom') return p.cliPresent === true ? `自定义：${resolved}` : `自定义路径不可用：${resolved || '空'}`
			if (p.launchSource === 'npx') return p.cliPresent === true ? `npx：${resolved}` : '未检测到 npx'
			if (p.launchSource === 'binary' || p.cliPresent === true) return `CLI：${resolved}`
			return `未检测到 CLI${resolved ? `（${resolved}）` : ''}`
		}
		const grokAccountsUiCache = { at: 0, agents: [], accounts: [], loadBalance: false }
		const googleAccountsUiCache = { at: 0, accounts: [], auth: null, loadBalance: false }
		function GoogleAiPlanCard({ t }) {
			const [load, setLoad] = React.useState(() => googleAccountsUiCache.at > 0
				? { status: 'ready', accounts: googleAccountsUiCache.accounts, auth: googleAccountsUiCache.auth, loadBalance: googleAccountsUiCache.loadBalance === true }
				: { status: 'loading', accounts: [], auth: null, loadBalance: false })
			const [open, setOpen] = React.useState(false)
			const [busy, setBusy] = React.useState(false)
			const [notice, setNotice] = React.useState(null)
			const [code, setCode] = React.useState('')
			const [testingId, setTestingId] = React.useState(null)
			const [renamingId, setRenamingId] = React.useState(null)
			const [renameValue, setRenameValue] = React.useState('')
			const [confirmRemoveId, setConfirmRemoveId] = React.useState(null)
			const [loginModalOpen, setLoginModalOpen] = React.useState(false)
			const googlePollRef = React.useRef(null)
			const googleMountedRef = React.useRef(true)
			const stopGooglePoll = React.useCallback(() => {
				if (googlePollRef.current !== null) { clearInterval(googlePollRef.current); googlePollRef.current = null }
			}, [])
			React.useEffect(() => {
				googleMountedRef.current = true
				return () => { googleMountedRef.current = false; stopGooglePoll() }
			}, [stopGooglePoll])
			const refresh = React.useCallback(async (force = false) => {
				if (!force && googleAccountsUiCache.at > 0 && Date.now() - googleAccountsUiCache.at < 5000) return
				try {
					const r = await fetch('/api/provider-google-accounts', { credentials: 'same-origin' })
					const b = await r.json(); if (!b.ok) throw new Error(b.error || `HTTP ${r.status}`)
					const next = { accounts: b.accounts || [], auth: b.auth || null, loadBalance: b.loadBalance === true }
					Object.assign(googleAccountsUiCache, next, { at: Date.now() })
					setLoad({ status: 'ready', ...next })
				} catch (e) {
					if (googleAccountsUiCache.at > 0) setLoad({ status: 'ready', accounts: googleAccountsUiCache.accounts, auth: googleAccountsUiCache.auth, loadBalance: googleAccountsUiCache.loadBalance === true })
					else setLoad({ status: 'unavailable', accounts: [], auth: null, loadBalance: false })
					setNotice({ ok: false, text: String(e.message || e) })
				}
			}, [])
			React.useEffect(() => { void refresh() }, [refresh])
			React.useEffect(() => {
				const target = typeof window !== 'undefined' ? window : undefined
				const onClientsChanged = () => { void refresh(true) }
				if (typeof target?.addEventListener === 'function') target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
				return () => {
					if (typeof target?.removeEventListener === 'function') target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
				}
			}, [refresh])
			React.useEffect(() => {
				const target = typeof window !== 'undefined' ? window : undefined
				const onOpenAccounts = (event) => {
					if (event?.detail?.providerId !== 'google-ai-plan') return
					setNotice(null)
					setOpen(true)
					void refresh(true)
				}
				if (typeof target?.addEventListener === 'function') target.addEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
				return () => {
					if (typeof target?.removeEventListener === 'function') target.removeEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
				}
			}, [refresh])
			React.useEffect(() => {
				const target = typeof window !== 'undefined' ? window : undefined
				const onAccountsChanged = (event) => {
					if (event?.detail?.provider !== 'google-ai-plan') return
					const detail = event.detail
					if (Array.isArray(detail.accounts)) {
						const nextLoadBalance = typeof detail.loadBalance === 'boolean' ? detail.loadBalance : googleAccountsUiCache.loadBalance === true
						Object.assign(googleAccountsUiCache, { at: Date.now(), accounts: detail.accounts, loadBalance: nextLoadBalance })
						setLoad((prev) => ({
							...prev,
							status: 'ready',
							accounts: detail.accounts,
							loadBalance: typeof detail.loadBalance === 'boolean' ? detail.loadBalance : prev.loadBalance === true,
						}))
					} else {
						void refresh(true)
					}
				}
				if (typeof target?.addEventListener === 'function') target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
				return () => {
					if (typeof target?.removeEventListener === 'function') target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
				}
			}, [refresh])
			const act = async (input, okText) => {
				if (busy) return undefined
				setBusy(true); setNotice(null)
				try {
					const r = await fetch('/api/provider-google-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
					const b = await r.json()
					if (r.status === 409 || b?.code === 'ACCOUNT_IN_USE') throw new Error(b?.error || b?.message || `HTTP ${r.status}`)
					let appliedAccounts = load.accounts
					let appliedLoadBalance = load.loadBalance === true
					const applyAccounts = (accounts, auth, nextLoadBalance) => {
						const loadBalance = typeof nextLoadBalance === 'boolean' ? nextLoadBalance : load.loadBalance === true
						const cachedAuth = (auth?.phase === 'duplicate' || auth?.phase === 'failed') ? null : auth
						Object.assign(googleAccountsUiCache, { at: Date.now(), accounts, auth: cachedAuth, loadBalance })
						setLoad({ status: 'ready', accounts, auth, loadBalance })
						appliedAccounts = accounts
						appliedLoadBalance = loadBalance
					}
					if (b.auth) {
						applyAccounts(b.accounts || load.accounts, b.auth, b.loadBalance)
					} else if (b.accounts) {
						applyAccounts(b.accounts, null, b.loadBalance)
					} else if (typeof b.loadBalance === 'boolean') {
						applyAccounts(load.accounts, load.auth, b.loadBalance)
					}
					const googleLoginRejected = (input.action === 'login-submit' || input.action === 'login-start')
						&& (b.duplicate === true || b.auth?.phase === 'duplicate' || b.auth?.phase === 'failed')
					if (!b.ok || googleLoginRejected) {
						if (input.action === 'login-submit' || input.action === 'login-start') {
							const duplicate = b.duplicate === true || b.auth?.phase === 'duplicate'
							const message = b.auth?.message ?? b.error ?? b.message ?? (duplicate ? '该账号已添加过，无需重复添加。请在浏览器切换账号后重试。' : '登录未完成，请重试。')
							if (googleAccountsUiCache.at > 0) googleAccountsUiCache.auth = null
							if (!b.auth || (b.auth.phase !== 'duplicate' && b.auth.phase !== 'failed')) {
								const nextAuth = { ...(load.auth ?? {}), phase: duplicate ? 'duplicate' : 'failed', message }
								setLoad((prev) => ({ ...prev, auth: nextAuth }))
							}
						}
						throw new Error(b.error || b.message || `HTTP ${r.status}`)
					}
					if (input.action === 'remove' || input.action === 'activate' || input.action === 'rename' || input.action === 'sync-host' || input.action === 'load-balance' || input.action === 'login-submit') {
						notifyAccountsChanged({ provider: 'google-ai-plan', accounts: appliedAccounts, loadBalance: appliedLoadBalance })
					}
					if (okText) {
						const text = typeof okText === 'function' ? okText(b) : okText
						if (text) setNotice({ ok: true, text })
					}
					return b
				}
				catch (e) { setNotice({ ok: false, text: String(e.message || e) }); return undefined }
				finally { setBusy(false) }
			}
			const testAccount = async (a) => {
				if (busy) return
				setTestingId(a.id)
				try {
					await act({ action: 'test', id: a.id }, (b) => `连接成功：${b.email || a.email || a.label}${typeof b.elapsedMs === 'number' ? `（${b.elapsedMs} ms）` : ''}`)
				} finally {
					setTestingId(null)
				}
			}
			const saveRename = async (a) => {
				if (busy) return
				const trimmed = renameValue.trim()
				if (!trimmed) return
				const result = await act({ action: 'rename', id: a.id, label: trimmed }, '账号名称已更新')
				if (result !== undefined) {
					setRenamingId(null)
					setRenameValue('')
				}
			}
			const removeAccount = async (a) => {
				if (busy) return
				const result = await act({ action: 'remove', id: a.id }, '账号已移除')
				if (result !== undefined) {
					setConfirmRemoveId(null)
					if (renamingId === a.id) {
						setRenamingId(null)
						setRenameValue('')
					}
				}
			}
			const cancelGoogleLogin = async () => {
				stopGooglePoll()
				setLoginModalOpen(false)
				setCode('')
				await act({ action: 'login-cancel' })
			}
			const closeGoogleLoginModal = () => {
				stopGooglePoll()
				setLoginModalOpen(false)
				setCode('')
				setLoad((prev) => ({ ...prev, auth: null }))
				if (googleAccountsUiCache.at > 0) googleAccountsUiCache.auth = null
			}
			const pollGoogleLogin = async () => {
				try {
					const r = await fetch('/api/provider-google-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login-status' }) })
					const b = await r.json()
					if (!googleMountedRef.current) return
					const duplicate = b.duplicate === true || b.auth?.phase === 'duplicate'
					if (duplicate || b.auth?.phase === 'failed') {
						stopGooglePoll()
						const message = b.auth?.message ?? b.error ?? b.message ?? (duplicate ? '该账号已添加过，无需重复添加。请在浏览器切换账号后重试。' : '登录未完成，请重试。')
						const nextAuth = { ...(load.auth ?? {}), ...(b.auth && typeof b.auth === 'object' ? b.auth : {}), phase: duplicate ? 'duplicate' : 'failed', message }
						if (googleAccountsUiCache.at > 0) googleAccountsUiCache.auth = null
						setLoad((prev) => ({ ...prev, auth: nextAuth }))
						return
					}
					if (b.accounts) {
						const nextLoadBalance = typeof b.loadBalance === 'boolean' ? b.loadBalance : load.loadBalance === true
						Object.assign(googleAccountsUiCache, { at: Date.now(), accounts: b.accounts, auth: b.auth || null, loadBalance: nextLoadBalance })
						setLoad({ status: 'ready', accounts: b.accounts, auth: b.auth || null, loadBalance: nextLoadBalance })
					} else if (b.auth) {
						setLoad((prev) => ({
							...prev,
							auth: b.auth,
							loadBalance: typeof b.loadBalance === 'boolean' ? b.loadBalance : prev.loadBalance === true,
						}))
					}
					const nextAccounts = Array.isArray(b.accounts) ? b.accounts : load.accounts
					const nextLoadBalance = typeof b.loadBalance === 'boolean' ? b.loadBalance : load.loadBalance === true
					if (b.ok === true && (b.authenticated === true || b.auth?.phase === 'authenticated')) {
						stopGooglePoll()
						setLoginModalOpen(false)
						setCode('')
						try { window.focus?.() } catch {}
						setNotice({ ok: true, text: b.auth?.message || '已完成登录并添加账号。' })
						notifyAccountsChanged({ provider: 'google-ai-plan', accounts: nextAccounts, loadBalance: nextLoadBalance })
						return
					}
					if (b.auth?.phase === 'waiting') return
					stopGooglePoll()
					if (b.auth?.phase === 'idle') { setLoginModalOpen(false); return }
					setNotice({ ok: false, text: b.error || b.auth?.message || `HTTP ${r.status}` })
				} catch (error) {
					if (!googleMountedRef.current) return
					stopGooglePoll()
					setNotice({ ok: false, text: String(error?.message || error) })
				}
			}
			const startGoogleLogin = async () => {
				if (busy) return
				stopGooglePoll()
				setLoginModalOpen(true)
				const result = await act({ action: 'login-start', mode: 'browser', alias: '' })
				if (!googleMountedRef.current) return
				if (result?.ok === true && result.auth?.phase === 'waiting') {
					if (result.auth.mode !== 'manual') {
						googlePollRef.current = setInterval(() => { void pollGoogleLogin() }, 600)
					}
				} else if (result === undefined || result?.ok !== true) {
					setLoginModalOpen(false)
				}
			}
			const setGoogleLoadBalance = async (enabled) => {
				if (busy) return
				await act(
					{ action: 'load-balance', enabled },
					enabled ? '已开启多账号负载均衡。' : '已关闭多账号负载均衡。',
				)
			}
			const accounts = load.accounts
			const accountName = (a) => a.alias || a.label || a.email || a.id
			const needsRemoveConfirm = (a) => a.active === true || accounts.length <= 1
			const removeConfirmText = (a) => {
				const name = accountName(a)
				if (accounts.length <= 1) return `这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「${name}」吗？`
				const next = accounts.find((item) => item.id !== a.id)
				return `「${name}」是当前默认账号，移除后将切换为「${next ? accountName(next) : ''}」，确认移除吗？`
			}
			const requestRemoveAccount = (a) => {
				if (busy) return
				if (a.inUse === true) {
					setConfirmRemoveId(null)
					void removeAccount(a)
					return
				}
				if (needsRemoveConfirm(a)) {
					setConfirmRemoveId(a.id)
					setRenamingId(null)
					setRenameValue('')
					return
				}
				setConfirmRemoveId(null)
				void removeAccount(a)
			}
			const waiting = load.auth?.phase === 'waiting'
			const googleLoginTerminal = load.auth?.phase === 'duplicate' || load.auth?.phase === 'failed'
			const row = h('div', { className: 'ps-row', 'data-provider-id': 'google-ai-plan' },
				h('div', { className: 'ps-identity' }, h(ProviderMark, { id: 'google-ai-plan', name: 'Antigravity' }), h('span', { className: 'ps-name' }, 'Antigravity'), h('span', { className: 'ps-tag' }, '智能体'), accounts.some(a => a.ready) ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null, load.status === 'ready' ? h('span', { className: 'ps-count' }, `${accounts.length} 个账号`) : null),
				h('div', { className: 'ps-rowActions' }, h('button', { type: 'button', className: 'ps-textBtn accent', onClick: () => { setNotice(null); setOpen(true); void refresh(true) } }, '管理账号')))
			const rows = accounts.map(a => {
				const displayName = a.alias || a.label || a.email || a.id
				const renaming = renamingId === a.id
				return h('div', { key: a.id, 'data-google-account': a.id, className: 'ps-row ps-accountRow', style: { display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: '8px' } },
					h('div', { key: 'row', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '6px 12px', minWidth: 0 } },
						h('div', { className: 'ps-accountIdentity' },
							h('span', { className: 'ps-accountName' }, displayName),
							a.alias && a.email && a.alias !== a.email ? h('span', { className: 'ps-count' }, a.email) : null,
							a.active ? h('span', { className: 'ps-tag ps-ok' }, '当前') : null,
							a.inUse === true ? h('span', { className: 'ps-tag', 'data-account-in-use': 'true' }, '使用中') : null,
							a.ready ? null : h('span', { className: 'ps-tag' }, '未登录')),
						h('div', { className: 'ps-rowActions' },
							!a.active ? h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, 'data-google-account-action': 'activate', onClick: () => { void act({ action: 'activate', id: a.id }, '已切换账号') } }, '设为当前') : null,
							h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-google-account-action': 'rename', onClick: () => { setNotice(null); setRenamingId(a.id); setRenameValue(a.alias || a.label || a.email || '') } }, '重命名'),
							h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-google-account-action': 'test', onClick: () => { void testAccount(a) } }, testingId === a.id ? '测试中…' : '测试'),
							h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-google-account-action': 'remove', onClick: () => { requestRemoveAccount(a) } }, '移除'))),
					renaming ? h('div', { key: 'rename', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
						h('input', {
							className: 'pa-input',
							value: renameValue,
							maxLength: 60,
							disabled: busy,
							autoFocus: true,
							'aria-label': '账号名称',
							style: { flex: '1 1 160px', minWidth: 0 },
							onChange: e => setRenameValue(e.target.value),
							onKeyDown: e => { if (e.key === 'Enter' && !busy && renameValue.trim().length > 0) { e.preventDefault(); void saveRename(a) } },
						}),
						h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy || renameValue.trim().length === 0, onClick: () => { void saveRename(a) } }, '保存'),
						h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, onClick: () => { setRenamingId(null); setRenameValue('') } }, '取消')) : null,
					confirmRemoveId === a.id ? h('div', { key: 'confirm-remove', 'data-confirm-remove': a.id, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
						h('p', { className: 'pa-hint', style: { margin: 0, flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' } }, removeConfirmText(a)),
						h('button', { type: 'button', className: 'ps-textBtn danger', disabled: busy, 'data-confirm-remove-submit': a.id, onClick: () => { setConfirmRemoveId(null); void removeAccount(a) } }, '确认移除'),
						h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-confirm-remove-cancel': a.id, onClick: () => setConfirmRemoveId(null) }, '取消')) : null)
			})
			const login = h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' } },
				h('button', { type: 'button', className: 'ps-add', disabled: busy, onClick: () => void startGoogleLogin() }, '添加账号'))
			const googleLoginModal = !loginModalOpen && !waiting && !googleLoginTerminal
				? null
				: h(Modal, { t, title: '登录 Antigravity', onClose: () => { if (googleLoginTerminal) closeGoogleLoginModal(); else void cancelGoogleLogin() }, busy: false },
					h('div', { className: 'pah-loginBox', 'data-google-login-modal': 'true' },
						googleLoginTerminal
							? h('p', { className: 'pa-error', role: 'alert', 'data-google-login-status': load.auth?.phase, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, load.auth?.message || '登录未完成，请重试。')
							: h('p', { className: 'pa-hint', role: 'status', ...(waiting ? { 'data-google-login-status': 'waiting' } : {}), style: { margin: 0, overflowWrap: 'anywhere' } }, load.auth?.message || '正在打开 Google 官方登录页…'),
						!googleLoginTerminal && load.auth?.mode === 'manual'
							? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', minWidth: 0 } },
								h('input', { className: 'pa-input', value: code, placeholder: '粘贴授权码', style: { flex: '1 1 180px', minWidth: 0 }, onChange: e => setCode(e.target.value) }),
								h('button', { type: 'button', className: 'ps-add', disabled: busy || !code.trim(), onClick: async () => { if (await act({ action: 'login-submit', code: code.trim(), alias: '' })) { setCode(''); setLoginModalOpen(false); await refresh(true) } } }, '提交授权码'))
							: null,
						h('div', { className: 'pah-loginFooter' },
							googleLoginTerminal
								? h(React.Fragment, null,
									h('button', { type: 'button', className: 'ps-textBtn', onClick: () => closeGoogleLoginModal() }, '关闭'),
									h('button', { type: 'button', className: 'ps-add', 'data-google-login-retry': 'true', onClick: () => { void startGoogleLogin() } }, '重试'))
								: h(React.Fragment, null,
									load.auth?.url ? h('a', { className: 'pah-loginFallback', style: { marginRight: 'auto' }, href: load.auth.url, target: '_blank', rel: 'noopener noreferrer' }, '未弹出？重新打开') : null,
									h('button', { type: 'button', className: 'ps-textBtn', onClick: () => { void cancelGoogleLogin() } }, '取消')))))
			const accountsArea = accounts.length === 0
				? h('p', { className: 'pa-hint', style: { margin: 0 } }, '暂无账号')
				: h('div', { className: 'ps-accountsDialog' }, rows)
			const body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 } },
				h(AgentClientPanel, { key: 'agent-client', providerId: 'google-ai-plan', onChanged: () => { void refresh(true) } }),
				accounts.length >= 2 || load.loadBalance === true
					? h(LoadBalanceRow, {
						testAttribute: 'data-google-load-balance',
						testValue: 'true',
						checked: load.loadBalance === true,
						disabled: busy,
						onToggle: (enabled) => { void setGoogleLoadBalance(enabled) },
					})
					: null,
				notice ? h('p', { className: notice.ok ? 'pa-hint' : 'pa-error', role: notice.ok ? 'status' : 'alert', style: { margin: 0, overflowWrap: 'anywhere' } }, notice.text) : null,
				login,
				accountsArea)
			return h(React.Fragment, null, row, open ? h(Modal, { t, title: 'Antigravity 账号', onClose: () => { if (!busy) { if (googleLoginTerminal) closeGoogleLoginModal(); else if (loginModalOpen || waiting) void cancelGoogleLogin(); setRenamingId(null); setRenameValue(''); setConfirmRemoveId(null); setOpen(false) } }, busy }, body) : null, googleLoginModal)
		}

		/**
		 * Managed client install/upgrade/conflict controls shared by the Grok and
		 * external Agent surfaces. Renders nothing for non-managed clients or when
		 * the Host does not expose /api/provider-agent-clients.
		 */
		function AgentClientPanel({ providerId, customCommand, onChanged, compact = false, fallback = null }) {
			const [snapshot, setSnapshot] = React.useState(null)
			const [unavailable, setUnavailable] = React.useState(false)
			const [busyAction, setBusyAction] = React.useState(null)
			const [notice, setNotice] = React.useState(null)
			const [installConflict, setInstallConflict] = React.useState(null)
			const mounted = React.useRef(true)
			const pollTimer = React.useRef(null)
			const polling = React.useRef(false)
			const providerRef = React.useRef(undefined)
			const snapshotRef = React.useRef(snapshot)
			const onChangedRef = React.useRef(onChanged)
			const suppressOwnEvent = React.useRef(false)
			onChangedRef.current = onChanged
			snapshotRef.current = snapshot
			const stopPolling = React.useCallback(() => {
				if (pollTimer.current !== null) {
					clearInterval(pollTimer.current)
					pollTimer.current = null
				}
			}, [])
			const broadcast = React.useCallback(() => {
				suppressOwnEvent.current = true
				try {
					notifyAgentClientsChanged()
					if (typeof onChangedRef.current === 'function') onChangedRef.current()
				} finally {
					suppressOwnEvent.current = false
				}
			}, [])
			const applySnapshot = React.useCallback((data) => {
				if (data === null || typeof data !== 'object') return
				snapshotRef.current = data
				if (mounted.current) setSnapshot(data)
			}, [])
			const refreshSnapshot = React.useCallback(async () => {
				const data = await fetchAgentClients(true)
				if (!mounted.current) return data
				if (data === null) {
					setUnavailable(true)
					return null
				}
				setUnavailable(false)
				const previous = providerRef.current
				const next = Array.isArray(data.providers) ? data.providers.find((candidate) => candidate.id === providerId) : undefined
				applySnapshot(data)
				if (next?.managedInstalled === true) setInstallConflict(null)
				if (previous?.job?.status === 'running' && next?.job?.status !== 'running') {
					stopPolling()
					broadcast()
				}
				return data
			}, [providerId, applySnapshot, stopPolling, broadcast])
			const provider = snapshot !== null && Array.isArray(snapshot.providers) ? snapshot.providers.find((candidate) => candidate.id === providerId) : undefined
			providerRef.current = provider
			const runningJob = provider?.job?.status === 'running' ? provider.job : null
			const runningJobId = runningJob?.id ?? null
			const pollOnce = React.useCallback(async () => {
				if (!mounted.current || polling.current) return
				polling.current = true
				try {
					await refreshSnapshot()
				} finally {
					polling.current = false
				}
			}, [refreshSnapshot])
			React.useEffect(() => {
				mounted.current = true
				let alive = true
				const load = async () => {
					const data = await fetchAgentClients(true)
					if (!alive || !mounted.current) return
					if (data === null) {
						setUnavailable(true)
						return
					}
					setUnavailable(false)
					applySnapshot(data)
				}
				void load()
				const target = typeof window !== 'undefined' ? window : undefined
				const onClientsEvent = () => {
					if (!suppressOwnEvent.current) void refreshSnapshot()
				}
				if (typeof target?.addEventListener === 'function') target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsEvent)
				return () => {
					alive = false
					mounted.current = false
					if (pollTimer.current !== null) {
						clearInterval(pollTimer.current)
						pollTimer.current = null
					}
					if (typeof target?.removeEventListener === 'function') target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsEvent)
				}
			}, [providerId, applySnapshot, refreshSnapshot])
			React.useEffect(() => {
				if (runningJobId === null) return undefined
				stopPolling()
				pollTimer.current = setInterval(() => { void pollOnce() }, 1000)
				return () => { stopPolling() }
			}, [runningJobId, providerId, pollOnce, stopPolling])
			if (snapshot === null || unavailable || provider === undefined || provider.installKind !== 'managed') return fallback

			const hasCustomCommand = typeof customCommand === 'string' && customCommand.trim().length > 0
			const adoptedSystem = !hasCustomCommand && provider.managedInstalled !== true && provider.systemInstalled === true
			const manualSystem = !hasCustomCommand && provider.managedInstalled === true && provider.systemInstalled === true && provider.sourcePreference === 'system'
			const effectiveSource = hasCustomCommand
				? 'custom'
				: (adoptedSystem || manualSystem)
					? 'system'
					: (typeof provider.effectiveSource === 'string' && provider.effectiveSource.length > 0 ? provider.effectiveSource : 'missing')
			const managedVersion = provider.managedVersion || provider.managed?.version || ''
			const lockedVersion = provider.lockedVersion ?? ''
			const effectiveText = effectiveSource === 'custom'
				? '自定义路径'
				: effectiveSource === 'managed'
					? ((managedVersion || lockedVersion) ? `托管 v${managedVersion || lockedVersion}` : '托管')
					: effectiveSource === 'system'
						? (provider.systemVersion ? `本机 v${provider.systemVersion}` : '本机')
						: effectiveSource === 'npx'
							? 'npx'
							: effectiveSource === 'external'
								? '外部'
								: '未安装'
			const updateAvailable = provider.managedInstalled === true && Boolean(provider.lockedVersion) && provider.managedVersion !== provider.lockedVersion
			const platformSupported = provider.platformSupported !== false
			const jobRunning = runningJob !== null
			const busy = busyAction !== null
			const actionDisabled = busy || jobRunning
			const confirmTakeover = installConflict !== null
			const takeoverPath = installConflict?.systemPath || provider.systemPath || ''
			const takeoverVersion = installConflict?.systemVersion || provider.systemVersion || ''
			const mergeJobSnapshot = (job) => {
				const base = agentClientsUiCache.data ?? snapshotRef.current
				if (job === undefined || base === null || base === undefined || !Array.isArray(base.providers)) return
				const next = {
					...base,
					providers: base.providers.map((candidate) => candidate.id === providerId ? { ...candidate, job } : candidate),
					jobs: Array.isArray(base.jobs)
						? [...base.jobs.filter((entry) => entry.id !== job?.id), ...(job ? [job] : [])]
						: (job ? [job] : []),
				}
				Object.assign(agentClientsUiCache, { at: Date.now(), data: next })
				applySnapshot(next)
			}
			const runAction = async (actionName, payload) => {
				if (busyAction !== null || (runningJob !== null && actionName !== 'cancel')) return
				setBusyAction(actionName)
				setNotice(null)
				try {
					const { status, body } = await postAgentClientAction(payload)
					if (!mounted.current) return
					if (body.ok !== true) {
						if (status === 409 && body.code === 'SYSTEM_CONFLICT' && actionName === 'install') {
							setInstallConflict({
								systemPath: typeof body.systemPath === 'string' ? body.systemPath : '',
								systemVersion: typeof body.systemVersion === 'string' ? body.systemVersion : '',
								error: typeof body.error === 'string' ? body.error : '',
							})
						}
						const codeText = typeof body.code === 'string' && body.code.length > 0 ? `（错误码：${body.code}）` : ''
						setNotice({ ok: false, text: `${body.error ?? `HTTP ${status}`}${codeText}` })
						if (body.job !== undefined) {
							mergeJobSnapshot(body.job)
							if (body.job?.status !== 'running') stopPolling()
						}
						return
					}
					if (Array.isArray(body.providers)) {
						const base = agentClientsUiCache.data ?? snapshotRef.current ?? {}
						const providersFromBody = body.pendingCleanup === true
							? body.providers.map((candidate) => candidate.id === providerId
								? {
									...candidate,
									pendingCleanup: true,
									pendingCleanupSlots: Array.isArray(body.pendingCleanupSlots) ? body.pendingCleanupSlots : (candidate.pendingCleanupSlots ?? []),
								}
								: candidate)
							: body.providers
						const next = { ...base, ...body, providers: providersFromBody }
						if (Array.isArray(body.jobs)) next.jobs = body.jobs
						Object.assign(agentClientsUiCache, { at: Date.now(), data: next })
						applySnapshot(next)
						const nextProvider = providersFromBody.find((candidate) => candidate.id === providerId)
						if (nextProvider?.job?.status !== 'running') stopPolling()
					} else if (body.job !== undefined) {
						mergeJobSnapshot(body.job)
						if (body.job?.status !== 'running') stopPolling()
					}
					if (actionName === 'takeover' || actionName === 'install') {
						setInstallConflict(null)
						setNotice({
							ok: true,
							text: actionName === 'takeover'
								? (body.accepted === true ? '已开始安装托管版' : '已切换为托管版')
								: (body.accepted === true ? '已开始安装' : '已安装'),
						})
					} else if (actionName === 'upgrade') {
						setNotice({ ok: true, text: body.upToDate === true ? '已是最新版' : '已开始更新' })
					} else if (actionName === 'use-system') {
						setNotice({ ok: true, text: '已切回本机' })
					} else if (actionName === 'use-managed') {
						setNotice({ ok: true, text: '已切回托管版' })
					} else if (actionName === 'uninstall') {
						setNotice({
							ok: true,
							text: body.pendingCleanup === true
								? '已卸载托管版（旧版本将在空闲后清理）'
								: '已卸载托管版',
						})
					} else if (actionName === 'cancel') {
						setNotice({ ok: true, text: '已请求取消' })
					} else if (actionName === 'refresh') {
						setNotice({ ok: true, text: '已刷新' })
					}
					if (!Array.isArray(body.providers) && body.job === undefined) {
						await refreshSnapshot()
						if (!mounted.current) return
					}
					broadcast()
				} catch (error) {
					if (mounted.current) setNotice({ ok: false, text: messageOf(error) })
				} finally {
					if (mounted.current) setBusyAction(null)
				}
			}
			const actionButton = (action, label, payload, primary = false) => h('button', {
				key: action,
				type: 'button',
				className: primary ? 'ps-textBtn accent' : 'ps-textBtn',
				'data-client-action': action,
				disabled: actionDisabled,
				onClick: () => { void runAction(action, payload) },
			}, label)
			const actions = []
			if (platformSupported) {
				if (adoptedSystem && !confirmTakeover) {
					const takeoverLabel = lockedVersion && lockedVersion !== provider.systemVersion ? `改用托管版 v${lockedVersion}` : '改用托管版'
					actions.push(actionButton('takeover', takeoverLabel, { action: 'takeover', provider: providerId }, true))
				} else if (provider.managedInstalled === true) {
					if (provider.systemInstalled === true) {
						if (provider.sourcePreference === 'system') actions.push(actionButton('use-managed', '切回托管', { action: 'use-managed', provider: providerId }, true))
						else actions.push(actionButton('use-system', '切回本机', { action: 'use-system', provider: providerId }))
					}
					if (updateAvailable) actions.push(actionButton('upgrade', '更新', { action: 'upgrade', provider: providerId, target: 'locked' }, true))
					if (provider.distribution === 'npm') actions.push(actionButton('upgrade-latest', '升级最新', { action: 'upgrade', provider: providerId, target: 'latest' }))
					actions.push(actionButton('uninstall', '卸载', { action: 'uninstall', provider: providerId }))
					actions.push(actionButton('refresh', '刷新', { action: 'refresh', provider: providerId }))
				} else if (!adoptedSystem && !confirmTakeover && provider.systemInstalled !== true) {
					actions.push(actionButton('install', lockedVersion ? `安装 v${lockedVersion}` : '安装', { action: 'install', provider: providerId }, true))
					actions.push(actionButton('refresh', '刷新', { action: 'refresh', provider: providerId }))
				}
			}
			const customPath = typeof customCommand === 'string' ? customCommand.trim() : ''
			const sourceBadgeClass = (effectiveSource === 'system' || effectiveSource === 'managed') ? 'ps-tag ps-ok' : 'ps-tag'
			const head = h('div', { className: 'pah-clientHead' },
				h('div', { className: 'pah-clientStatusRow' },
					h('span', { className: 'pah-clientLabel' }, '客户端'),
					h('span', { className: sourceBadgeClass, 'data-client-effective-source': effectiveSource }, effectiveText),
					updateAvailable ? h('span', { className: 'ps-tag', 'data-client-update-hint': 'true' }, `可更新 v${lockedVersion}`) : null),
				actions.length > 0 ? h('div', { className: 'pah-clientActions' }, actions) : null)
			const pathLine = !confirmTakeover
				? (hasCustomCommand
					? h('div', { key: 'path', className: 'pah-clientPath', title: customPath }, customPath)
					: (effectiveSource === 'system' && provider.systemPath
						? h('div', { key: 'path', className: 'pah-clientPath', 'data-client-system-path': provider.systemPath, title: provider.systemPath }, provider.systemPath)
						: null))
				: null
			const unsupported = provider.platformSupported === false
				? h('p', { key: 'unsupported', className: 'pah-clientError pa-error', role: 'status', 'data-client-unsupported': 'true' }, provider.unsupportedReason || `当前平台不支持 ${provider.name ?? provider.id}`)
				: null
			const cleanupSlots = Array.isArray(provider.pendingCleanupSlots) && provider.pendingCleanupSlots.length > 0 ? `（${provider.pendingCleanupSlots.join(', ')}）` : ''
			const cleanupHint = provider.pendingCleanup === true
				? h('p', { key: 'cleanup-hint', className: 'pah-clientHint', 'data-client-pending-cleanup': 'true' }, `旧版本将在空闲后清理${cleanupSlots}`)
				: null
			const confirmTakeoverBlock = confirmTakeover
				? h('div', { key: 'confirm-takeover', className: 'pah-clientConfirm', 'data-client-confirm-takeover': 'true', 'data-client-conflict': 'system-installed', role: 'status' },
					h('div', { className: 'pah-clientConfirmInfo' },
						h('span', null, '检测到本机 CLI'),
						takeoverPath ? h('code', { 'data-client-system-path': takeoverPath }, takeoverPath) : null,
						takeoverVersion ? h('span', { 'data-client-system-version': takeoverVersion }, `v${takeoverVersion}`) : null),
					h('div', { className: 'pah-clientActions' },
						actionButton('takeover', lockedVersion ? `改用托管版 v${lockedVersion}` : '改用托管版', { action: 'takeover', provider: providerId }, true),
						h('button', { type: 'button', className: 'ps-textBtn', disabled: actionDisabled, onClick: () => setInstallConflict(null) }, '取消')))
				: null
			const job = provider.job
			let jobBlock = null
			if (job !== null && job !== undefined) {
				const isRunning = job.status === 'running'
				const logs = Array.isArray(job.logs) ? job.logs : []
				const tail = logs.slice(-40)
				const totalBytes = Number(job.totalBytes)
				const rawPercent = job.percent
				const showProgress = isRunning && ((Number.isFinite(totalBytes) && totalBytes > 0) || (rawPercent !== null && rawPercent !== undefined))
				let percent = typeof rawPercent === 'number' && Number.isFinite(rawPercent) ? rawPercent : 0
				if ((typeof rawPercent !== 'number' || !Number.isFinite(rawPercent)) && Number.isFinite(totalBytes) && totalBytes > 0) {
					percent = ((Number(job.bytesDownloaded) || 0) / totalBytes) * 100
				}
				percent = Math.max(0, Math.min(100, percent))
				const percentText = `${Number(percent.toFixed(1))}%`
				const phase = agentClientPhaseLabel(job.phase)
				const jobResult = isRunning
					? null
					: job.status === 'succeeded'
						? h('p', { className: 'pah-clientSuccess pa-savedNotice', role: 'status', 'data-client-job-result': 'succeeded' }, `已完成${job.result?.version ? ` v${job.result.version}` : ''}`)
						: job.status === 'cancelled'
							? h('p', { className: 'pah-clientError pa-error', role: 'alert', 'data-client-job-result': 'cancelled' }, `已取消${job.errorCode ? `（${job.errorCode}）` : ''}`)
							: h('p', { className: 'pah-clientError pa-error', role: 'alert', 'data-client-job-result': 'failed' }, `失败：${job.error || '未知错误'}${job.errorCode ? `（${job.errorCode}）` : ''}`)
				jobBlock = h('div', {
					className: 'pah-clientJob',
					'data-client-job': job.id ?? '',
					'data-client-job-status': job.status ?? '',
					'data-client-job-action': job.action ?? '',
				},
					h('div', { className: 'pah-clientJobHead' },
						h('span', { className: 'pah-clientJobTitle', 'data-client-phase': job.phase ?? '' }, isRunning ? `${phase}${showProgress ? ` ${percentText}` : ''}` : job.status === 'succeeded' ? '已完成' : job.status === 'cancelled' ? '已取消' : '失败'),
						isRunning ? h('button', {
							type: 'button',
							className: 'ps-textBtn',
							'data-client-action': 'cancel',
							disabled: busy || job.cancelRequested === true,
							onClick: () => { void runAction('cancel', { action: 'cancel', provider: providerId }) },
						}, job.cancelRequested === true || busyAction === 'cancel' ? '正在取消…' : '取消') : null),
					showProgress ? h('div', {
						className: 'pah-clientProgress',
						role: 'progressbar',
						'aria-valuemin': 0,
						'aria-valuemax': 100,
						'aria-valuenow': percent,
						'data-client-progress': percentText,
					}, h('div', { className: 'pah-clientProgressBar', style: { width: `${percent}%` } })) : null,
					jobResult,
					h('details', { className: 'pah-clientLogs', 'data-client-job-logs': 'true' },
						h('summary', null, `日志（${tail.length} 行）`),
						h('pre', null, tail.length > 0 ? tail.join('\n') : '暂无日志')))
			}
			return h('div', {
				className: compact ? 'pah-clientPanel pah-clientPanelCompact' : 'pah-clientPanel',
				'data-agent-client-panel': providerId,
				'data-agent-client-compact': compact ? 'true' : 'false',
				'data-client-locked-version': lockedVersion,
				'data-client-integrity-mode': provider.integrityMode ?? '',
				'data-client-adopted': adoptedSystem && !confirmTakeover ? 'system' : undefined,
			},
				head,
				pathLine,
				unsupported,
				cleanupHint,
				confirmTakeoverBlock,
				notice === null ? null : h('p', {
					className: notice.ok ? 'pah-clientHint' : 'pah-clientError pa-error',
					role: notice.ok ? 'status' : 'alert',
					'data-client-notice': notice.ok ? 'ok' : 'error',
					style: { margin: 0 },
				}, notice.text),
				jobBlock)
		}

		/**
		 * Catalog card for one of the external Agent Providers: shows the Host
		 * snapshot (summary, CLI discovery, isolation env) and enables the provider
		 * with an optional custom command override.
		 */
		function ExternalAgentAddBox({ preset, onSaved }) {
			const [load, setLoad] = React.useState(() => {
				if (externalAgentsUiCache.at > 0) {
					const cached = externalAgentsUiCache.providers.find((candidate) => candidate.id === preset.id)
					if (cached !== undefined) return { status: 'ready', provider: cached }
				}
				return { status: 'loading' }
			})
			const [command, setCommand] = React.useState(() => {
				const cached = externalAgentsUiCache.at > 0 ? externalAgentsUiCache.providers.find((candidate) => candidate.id === preset.id) : undefined
				return cached === undefined ? '' : (cached.command ?? '')
			})
			const [busy, setBusy] = React.useState(false)
			const [notice, setNotice] = React.useState(null)
			const [reloadToken, setReloadToken] = React.useState(0)
			const mounted = React.useRef(true)
			const touched = React.useRef(false)
			React.useEffect(() => {
				mounted.current = true
				return () => { mounted.current = false }
			}, [])
			React.useEffect(() => {
				let alive = true
				setNotice(null)
				fetchExternalAgentProviders(false).then((providers) => {
					if (!alive) return
					const provider = providers.find((candidate) => candidate.id === preset.id)
					if (provider === undefined) {
						setLoad({ status: 'unavailable', message: `Host 未返回 ${preset.id} 的外部 Agent 状态。` })
						return
					}
					if (!touched.current) setCommand(provider.command ?? '')
					setLoad({ status: 'ready', provider })
				}).catch((error) => {
					if (!alive) return
					const cached = externalAgentsUiCache.at > 0 ? externalAgentsUiCache.providers.find((candidate) => candidate.id === preset.id) : undefined
					if (cached !== undefined) setLoad({ status: 'ready', provider: cached })
					else setLoad({ status: 'unavailable', message: messageOf(error) })
				})
				return () => { alive = false }
			}, [preset.id, reloadToken])
			const refreshProvider = React.useCallback(async () => {
				try {
					const providers = await fetchExternalAgentProviders(true)
					if (!mounted.current) return
					const nextProvider = providers.find((candidate) => candidate.id === preset.id)
					if (nextProvider === undefined) return
					if (!touched.current) setCommand(nextProvider.command ?? '')
					setLoad({ status: 'ready', provider: nextProvider })
				} catch {
					// Keep the current snapshot; the client panel reports its own errors.
				}
			}, [preset.id])
			const provider = load.status === 'ready' ? load.provider : undefined
			const enable = async () => {
				if (busy) return
				setBusy(true)
				setNotice(null)
				try {
					const trimmed = command.trim()
					const { status, body } = await postExternalAgentAction({ action: 'enable', provider: preset.id, command: trimmed })
					if (body.ok !== true) throw new Error(body.error ?? `HTTP ${status}`)
					if (mounted.current) {
						const next = Array.isArray(body.providers) ? body.providers.find((candidate) => candidate.id === preset.id) : undefined
						if (next !== undefined) {
							setCommand(next.command ?? trimmed)
							setLoad({ status: 'ready', provider: next })
						}
					}
					notifyExternalAgentsChanged()
					if (typeof onSaved === 'function') onSaved(`${preset.name} 已添加到智能体列表。`)
				} catch (error) {
					if (mounted.current) setNotice({ ok: false, text: messageOf(error) })
				} finally {
					if (mounted.current) setBusy(false)
				}
			}
			const header = h('div', { className: 'ps-identity' },
				h(ProviderMark, { id: preset.id, name: preset.name }),
				h('span', { className: 'ps-name' }, provider?.name ?? preset.name),
				h('span', { className: 'ps-tag' }, '智能体'),
				provider?.enabled === true ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null)
			if (load.status === 'loading') {
				return h('div', { 'data-external-agent-add': preset.id, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
					header,
					h('p', { className: 'pa-hint', role: 'status', style: { margin: 0 } }, '正在检测官方 CLI 与登录状态…'))
			}
			if (load.status === 'unavailable') {
				return h('div', { 'data-external-agent-add': preset.id, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
					header,
					h('p', { className: 'pa-error', role: 'alert', style: { margin: 0 } }, `无法读取外部 Agent 状态：${load.message ?? '未知错误'}`),
					h('div', { className: 'pah-inlineActions' },
						h('button', { type: 'button', className: 'pah-outlineButton', onClick: () => { setLoad({ status: 'loading' }); setReloadToken((value) => value + 1) } }, '重新检测')))
			}
			return h('div', { 'data-external-agent-add': preset.id, style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
				header,
				h(AgentClientPanel, {
					key: 'agent-client',
					providerId: preset.id,
					customCommand: command,
					compact: true,
					onChanged: () => { void refreshProvider() },
					fallback: h('p', { className: 'pa-hint', role: 'status', style: { margin: 0, overflowWrap: 'anywhere' }, 'data-external-agent-cli': provider.launchSource }, externalAgentCliStatusText(provider)),
				}),
				h('input', {
					className: 'pa-input',
					type: 'text',
					value: command,
					disabled: busy,
					spellCheck: false,
					placeholder: '自定义命令路径（可选）',
					'aria-label': '自定义命令路径',
					'data-external-agent-command': 'true',
					onChange: (event) => { touched.current = true; setCommand(event.target.value) },
				}),
				h('div', { className: 'pah-inlineActions' },
					h('button', { type: 'button', className: 'ps-add', disabled: busy, 'data-external-agent-enable': preset.id, onClick: () => { void enable() } },
						busy ? '正在保存…' : provider.enabled === true ? '已启用' : '添加并启用')),
				notice === null ? null : h('p', { className: notice.ok ? 'pa-hint' : 'pa-error', role: notice.ok ? 'status' : 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, notice.text))
		}

		/** Compact add-dialog card for built-in Agent Providers (Grok Build / Antigravity). */
		function BuiltinAgentAddBox({ t, providerId, name, onClose }) {
			const isGoogle = providerId === 'google-ai-plan'
			const [accounts, setAccounts] = React.useState(() => {
				if (!isGoogle || googleAccountsUiCache.at <= 0 || !Array.isArray(googleAccountsUiCache.accounts)) return []
				return googleAccountsUiCache.accounts
			})
			React.useEffect(() => {
				let alive = true
				const endpoint = isGoogle ? '/api/provider-google-accounts' : '/api/provider-agents-status'
				if (isGoogle && googleAccountsUiCache.at > 0 && Array.isArray(googleAccountsUiCache.accounts)) {
					setAccounts(googleAccountsUiCache.accounts)
				}
				fetch(endpoint, { credentials: 'same-origin' })
					.then((response) => response.json())
					.then((body) => {
						if (!alive) return
						if (body?.ok !== true || !Array.isArray(body.accounts)) return
						setAccounts(body.accounts)
						if (isGoogle) {
							Object.assign(googleAccountsUiCache, {
								at: Date.now(),
								accounts: body.accounts,
								auth: googleAccountsUiCache.auth ?? null,
								loadBalance: body.loadBalance === true,
							})
						}
				})
				.catch(() => {})
				return () => { alive = false }
			}, [isGoogle, providerId])
			React.useEffect(() => {
				let disposed = false
				const target = typeof window !== 'undefined' ? window : undefined
				const endpoint = isGoogle ? '/api/provider-google-accounts' : '/api/provider-agents-status'
				const onAccountsChanged = (event) => {
					if (event?.detail?.provider !== providerId) return
					const nextAccounts = event.detail.accounts
					if (Array.isArray(nextAccounts)) {
						setAccounts(nextAccounts)
						if (isGoogle) {
							const nextLoadBalance = typeof event.detail.loadBalance === 'boolean' ? event.detail.loadBalance : googleAccountsUiCache.loadBalance === true
							Object.assign(googleAccountsUiCache, { at: Date.now(), accounts: nextAccounts, loadBalance: nextLoadBalance })
						}
						return
					}
					fetch(endpoint, { credentials: 'same-origin' })
						.then((response) => response.json())
						.then((body) => {
							if (disposed || body?.ok !== true || !Array.isArray(body.accounts)) return
							setAccounts(body.accounts)
							if (isGoogle) Object.assign(googleAccountsUiCache, { at: Date.now(), accounts: body.accounts, loadBalance: body.loadBalance === true })
						})
						.catch(() => {})
				}
				if (typeof target?.addEventListener === 'function') target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
				return () => {
					disposed = true
					if (typeof target?.removeEventListener === 'function') target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
				}
			}, [isGoogle, providerId])
			const count = accounts.length
			const ready = accounts.some((account) => account !== null && typeof account === 'object'
				&& (isGoogle ? account.ready === true : account.authFilePresent === true))
			const statusText = count > 0
				? `已在「智能体」列表中启用（${count} 个账号），点击下方「管理账号」即可添加或切换。`
				: '点击下方「管理账号」即可登录并添加账号。'
			const openAccounts = () => {
				if (typeof onClose === 'function') onClose()
				if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
				const EventCtor = typeof window.CustomEvent === 'function'
					? window.CustomEvent
					: (typeof CustomEvent === 'function' ? CustomEvent : undefined)
				if (EventCtor === undefined) return
				window.dispatchEvent(new EventCtor('dsh-provider-hub:open-agent-accounts', { detail: { providerId } }))
			}
			return h('div', { 'data-builtin-agent-add': providerId, style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
				h('div', { className: 'ps-identity' },
					h(ProviderMark, { id: providerId, name }),
					h('span', { className: 'ps-name' }, name),
					h('span', { className: 'ps-tag' }, '智能体'),
					ready ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null,
					count > 0 ? h('span', { className: 'ps-count' }, `${count} 个账号`) : null),
				h(AgentClientPanel, { key: 'agent-client', providerId, compact: true }),
				h('p', { className: 'pa-hint', style: { margin: 0, overflowWrap: 'anywhere' } }, statusText),
				h('button', {
					type: 'button',
					className: 'ps-add',
					'data-builtin-agent-manage': providerId,
					style: { alignSelf: 'flex-start', maxWidth: '100%' },
					onClick: openAccounts,
				}, '管理账号'))
		}

		/** Account management modal for one enabled external Agent Provider. */
		function ExternalAgentAccountsDialog({ t, provider, onClose, onProviders }) {
			const loginMethods = Array.isArray(provider.loginMethods) && provider.loginMethods.length > 0
				? provider.loginMethods
				: (Array.isArray(provider.acpAuthMethods) ? provider.acpAuthMethods : [])
			const isCustomAgent = provider.custom === true
			const customFieldId = React.useId()
			const [command, setCommand] = React.useState(provider.command ?? '')
			const [editingCommand, setEditingCommand] = React.useState(false)
			const [newLabel, setNewLabel] = React.useState('')
			const [busy, setBusy] = React.useState(false)
			const [notice, setNotice] = React.useState(null)
			const [renamingId, setRenamingId] = React.useState(null)
			const [renameValue, setRenameValue] = React.useState('')
			const [confirmRemoveId, setConfirmRemoveId] = React.useState(null)
			const [testingId, setTestingId] = React.useState(null)
			const [testResults, setTestResults] = React.useState({})
			const [loginFlow, setLoginFlow] = React.useState(null)
			const [copiedHint, setCopiedHint] = React.useState('')
			const [loadBalance, setLoadBalance] = React.useState(provider.loadBalance === true)
			const [agentEditing, setAgentEditing] = React.useState(false)
			const [agentEditName, setAgentEditName] = React.useState('')
			const [agentEditCommand, setAgentEditCommand] = React.useState('')
			const [agentEditArgs, setAgentEditArgs] = React.useState('')
			const [agentEditEnvRows, setAgentEditEnvRows] = React.useState([])
			const [agentEditError, setAgentEditError] = React.useState(null)
			const [agentAddOpen, setAgentAddOpen] = React.useState(false)
			const [agentAddLabel, setAgentAddLabel] = React.useState('')
			const mounted = React.useRef(true)
			const flowPoll = React.useRef(null)
			const flowToken = React.useRef(0)
			const flowPolling = React.useRef(false)
			const openedUrlRef = React.useRef('')
			const popupRef = React.useRef(null)
			const clearFlowTimer = () => {
				if (flowPoll.current !== null) { clearInterval(flowPoll.current); flowPoll.current = null }
			}
			const stopFlowPoll = () => {
				clearFlowTimer()
				flowPolling.current = false
			}
			const closeAuthPopup = () => {
				try { popupRef.current?.close?.() } catch {}
				popupRef.current = null
				openedUrlRef.current = ''
			}
			const maybeOpenAuthPopup = (url, autoOpensBrowser, browserOpened) => {
				if (!url || autoOpensBrowser === true || browserOpened === true || openedUrlRef.current === url) return
				openedUrlRef.current = url
				try {
					if (typeof window !== 'undefined' && typeof window.open === 'function') {
						popupRef.current = window.open(url, '_blank', 'noopener,noreferrer')
					}
				} catch {}
			}
			const autoCopyDeviceCode = (code) => {
				if (!code || typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') return
				navigator.clipboard.writeText(code).then(() => { if (mounted.current) setCopiedHint('code') }).catch(() => {})
			}
			React.useEffect(() => {
				mounted.current = true
				return () => {
					mounted.current = false
					flowToken.current += 1
					if (flowPoll.current !== null) { clearInterval(flowPoll.current); flowPoll.current = null }
					closeAuthPopup()
				}
			}, [])
			React.useEffect(() => {
				setLoadBalance(provider.loadBalance === true)
			}, [provider.id, provider.loadBalance])
			const adopt = (body) => {
				if (Array.isArray(body?.providers) && typeof onProviders === 'function') onProviders(body.providers)
				return Array.isArray(body?.providers) ? body.providers.find((candidate) => candidate.id === provider.id) : undefined
			}
			const refreshExternalProvider = React.useCallback(async () => {
				try {
					const providers = await fetchExternalAgentProviders(true)
					if (!mounted.current) return
					if (typeof onProviders === 'function') onProviders(providers)
				} catch {
					// Keep the current provider snapshot; the client panel reports its own errors.
				}
			}, [onProviders])
			const runAction = async (input, successText) => {
				if (busy) return undefined
				setBusy(true)
				setNotice(null)
				try {
					const { status, body } = await postExternalAgentAction(input)
					if (body.ok !== true) throw new Error(body.error ?? `HTTP ${status}`)
					const next = adopt(body)
					notifyExternalAgentsChanged()
					notifyAccountsChanged({ provider: provider.id })
					if (mounted.current) {
						if (successText !== undefined) setNotice({ ok: true, text: typeof successText === 'function' ? successText(body, next) : successText })
					}
					return { body, next }
				} catch (error) {
					if (mounted.current) setNotice({ ok: false, text: messageOf(error) })
					return undefined
				} finally {
					if (mounted.current) setBusy(false)
				}
			}
			const saveCommand = async () => {
				if (busy) return
				const trimmed = command.trim()
				const result = await runAction({ action: 'set-command', provider: provider.id, command: trimmed },
					trimmed.length > 0 ? `已保存自定义命令路径：${trimmed}` : '已清空自定义命令，恢复自动检测官方 CLI。')
				if (result !== undefined) {
					setCommand(result.next !== undefined ? (result.next.command ?? '') : trimmed)
					setEditingCommand(false)
				}
			}
			const finishAuthenticated = (info, isNew) => {
				clearFlowTimer()
				closeAuthPopup()
				try { window.focus?.() } catch {}
				setLoginFlow(null)
				setCopiedHint('')
				setNewLabel('')
				setNotice({ ok: true, text: info.message ?? '已完成官方登录并添加账号。' })
				notifyExternalAgentsChanged()
				notifyAccountsChanged({ provider: provider.id })
			}
			const pollLoginFlow = async (token, fallbackIsNew) => {
				if (!mounted.current || token !== flowToken.current) return
				if (flowPolling.current) return
				flowPolling.current = true
				try {
					const { status, body } = await postExternalAgentAction({ action: 'login-flow-status', provider: provider.id })
					if (!mounted.current || token !== flowToken.current) return
					adopt(body)
					const info = body.login !== null && typeof body.login === 'object' ? body.login : {}
					if (body.duplicate === true || info.status === 'duplicate') {
						clearFlowTimer()
						closeAuthPopup()
						const message = body.error ?? info.error ?? info.message ?? '该账号已添加过，无需重复添加。'
						setLoginFlow((prev) => ({
							...(prev ?? {}),
							phase: 'duplicate',
							authUrl: '',
							deviceCode: '',
							loginCommand: '',
							error: message,
							message,
						}))
						return
					}
					if (body.ok === true && info.status === 'waiting') {
						maybeOpenAuthPopup(info.authUrl, info.autoOpensBrowser, info.browserOpened)
						if (info.deviceCode) autoCopyDeviceCode(info.deviceCode)
						setLoginFlow((prev) => ({
							...(prev ?? {}),
							phase: 'waiting',
							strategy: info.strategy ?? prev?.strategy ?? provider.loginStrategy ?? 'cli-browser',
							autoOpensBrowser: info.autoOpensBrowser ?? prev?.autoOpensBrowser ?? provider.loginAutoOpensBrowser === true,
							browserOpened: info.browserOpened ?? prev?.browserOpened ?? false,
							accountId: info.accountId ?? prev?.accountId ?? '',
							isNew: info.isNew ?? prev?.isNew ?? fallbackIsNew,
							methodId: info.methodId ?? prev?.methodId ?? '',
							methodLabel: info.methodLabel ?? prev?.methodLabel ?? '',
							authUrl: info.authUrl || prev?.authUrl || '',
							deviceCode: info.deviceCode || prev?.deviceCode || '',
							loginCommand: info.loginCommand || prev?.loginCommand || '',
							message: info.message ?? '已在浏览器中打开官方登录页，完成后将自动返回。',
							error: '',
						}))
						return
					}
					clearFlowTimer()
					if (info.status === 'authenticated' || body.authenticated === true) {
						finishAuthenticated(info, info.isNew ?? fallbackIsNew)
						return
					}
					if (info.status === 'cancelled' || info.status === 'idle') {
						closeAuthPopup()
						setLoginFlow(null)
						setNewLabel('')
						return
					}
					closeAuthPopup()
					setLoginFlow((prev) => ({
						...(prev ?? {}),
						phase: 'failed',
						error: body.error ?? info.error ?? info.message ?? `HTTP ${status}`,
					}))
				} catch (error) {
					if (!mounted.current || token !== flowToken.current) return
					clearFlowTimer()
					closeAuthPopup()
					setLoginFlow((prev) => ({
						...(prev ?? {}),
						phase: 'failed',
						error: `登录状态查询失败：${messageOf(error)}`,
					}))
				} finally {
					flowPolling.current = false
				}
			}
			const startLoginFlow = async ({ accountId = '', label = '', methodId = '' } = {}) => {
				if (busy) return
				stopFlowPoll()
				closeAuthPopup()
				const token = flowToken.current + 1
				flowToken.current = token
				const isNew = accountId.length === 0
				const chosen = methodId ? loginMethods.find((m) => m.id === methodId) : loginMethods[0]
				setNotice(null)
				setCopiedHint('')
				setLoginFlow({
					phase: 'starting',
					strategy: chosen?.strategy ?? provider.loginStrategy ?? 'cli-browser',
					autoOpensBrowser: chosen?.autoOpensBrowser ?? provider.loginAutoOpensBrowser === true,
					accountId,
					isNew,
					label,
					methodId: chosen?.id ?? methodId,
					methodLabel: chosen?.label ?? '',
					authUrl: '',
					deviceCode: '',
					loginCommand: '',
					message: '正在启动官方登录…',
					error: '',
				})
				try {
					const payload = { action: 'login-flow-start', provider: provider.id }
					if (accountId.length > 0) payload.accountId = accountId
					if (label.length > 0) payload.label = label
					if (chosen?.id || methodId) payload.methodId = chosen?.id || methodId
					const { status, body } = await postExternalAgentAction(payload)
					if (!mounted.current || token !== flowToken.current) return
					adopt(body)
					const info = body.login !== null && typeof body.login === 'object' ? body.login : {}
					if (body.duplicate === true || info.status === 'duplicate') {
						stopFlowPoll()
						closeAuthPopup()
						const message = body.error ?? info.error ?? info.message ?? '该账号已添加过，无需重复添加。'
						setLoginFlow((prev) => ({
							...(prev ?? {}),
							phase: 'duplicate',
							authUrl: '',
							deviceCode: '',
							loginCommand: '',
							error: message,
							message,
						}))
						return
					}
					if (body.ok !== true || info.status === 'failed') {
						setLoginFlow((prev) => ({
							...(prev ?? {}),
							phase: 'failed',
							error: body.error ?? info.error ?? info.message ?? `HTTP ${status}`,
						}))
						return
					}
					if (info.status === 'authenticated') {
						finishAuthenticated(info, info.isNew ?? isNew)
						return
					}
					maybeOpenAuthPopup(info.authUrl, info.autoOpensBrowser, info.browserOpened)
					if (info.deviceCode) autoCopyDeviceCode(info.deviceCode)
					setLoginFlow({
						phase: 'waiting',
						strategy: info.strategy ?? chosen?.strategy ?? provider.loginStrategy ?? 'cli-browser',
						autoOpensBrowser: info.autoOpensBrowser ?? chosen?.autoOpensBrowser ?? provider.loginAutoOpensBrowser === true,
						browserOpened: info.browserOpened ?? false,
						accountId: info.accountId ?? accountId,
						isNew: info.isNew ?? isNew,
						label,
						methodId: info.methodId ?? chosen?.id ?? methodId,
						methodLabel: info.methodLabel ?? chosen?.label ?? '',
						authUrl: info.authUrl ?? '',
						deviceCode: info.deviceCode ?? '',
						loginCommand: info.loginCommand ?? '',
						message: info.message ?? '已在浏览器中打开官方登录页，完成后将自动返回。',
						error: '',
					})
					flowPoll.current = setInterval(() => { void pollLoginFlow(token, isNew) }, 600)
				} catch (error) {
					if (mounted.current && token === flowToken.current) {
						setLoginFlow((prev) => ({
							...(prev ?? {}),
							phase: 'failed',
							error: messageOf(error),
						}))
					}
				}
			}
			const cancelLoginFlow = async () => {
				const wasActive = loginFlow !== null && (loginFlow.phase === 'starting' || loginFlow.phase === 'waiting')
				stopFlowPoll()
				flowToken.current += 1
				closeAuthPopup()
				setLoginFlow(null)
				setCopiedHint('')
				setNewLabel('')
				if (wasActive) {
					try {
						const { body } = await postExternalAgentAction({ action: 'login-flow-cancel', provider: provider.id })
						adopt(body)
					} catch {}
				}
			}
			const openLoginPopup = ({ accountId = '', label = '' } = {}) => {
				if (busy) return
				setNotice(null)
				setCopiedHint('')
				if (loginMethods.length > 1) {
					setLoginFlow({
						phase: 'choose',
						strategy: provider.loginStrategy ?? 'cli-browser',
						autoOpensBrowser: provider.loginAutoOpensBrowser === true,
						accountId,
						isNew: accountId.length === 0,
						label,
						methodId: loginMethods[0]?.id ?? '',
						methodLabel: loginMethods[0]?.label ?? '',
						authUrl: '',
						deviceCode: '',
						loginCommand: '',
						message: '',
						error: '',
					})
					return
				}
				void startLoginFlow({ accountId, label, methodId: loginMethods[0]?.id ?? '' })
			}
			const addAccount = () => {
				if (busy) return
				setNewLabel('')
				openLoginPopup({ accountId: '', label: '' })
			}
			const copyLoginText = async (text, kind) => {
				if (!text) return
				try {
					if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
						await navigator.clipboard.writeText(text)
					}
					if (mounted.current) setCopiedHint(kind)
				} catch {}
			}
			const activateAccount = async (a) => {
				await runAction({ action: 'activate', provider: provider.id, accountId: a.id }, `已将「${a.label}」设为当前账号。`)
			}
			const beginRename = (a) => {
				setRenamingId(a.id)
				setRenameValue(a.rawLabel ?? a.label)
			}
			const saveRename = async (a) => {
				const label = renameValue.trim()
				if (label.length === 0) {
					setNotice({ ok: false, text: '账号名称不能为空。' })
					return
				}
				const result = await runAction({ action: 'rename', provider: provider.id, accountId: a.id, label }, `账号已重命名为「${label}」。`)
				if (result !== undefined) { setRenamingId(null); setRenameValue('') }
			}
			const removeAccount = async (a) => {
				const result = await runAction({ action: 'remove-account', provider: provider.id, accountId: a.id }, `已移除账号「${a.label}」。`)
				if (result === undefined) return
				setConfirmRemoveId(null)
				if (renamingId === a.id) { setRenamingId(null); setRenameValue('') }
				if (loginFlow !== null && loginFlow.accountId === a.id) {
					void cancelLoginFlow()
				}
				setTestResults((previous) => {
					if (!Object.hasOwn(previous, a.id)) return previous
					const next = { ...previous }
					delete next[a.id]
					return next
				})
			}
			const setExternalLoadBalance = async (enabled) => {
				if (busy) return
				const result = await runAction(
					{ action: 'set-load-balance', provider: provider.id, enabled },
					enabled ? '已开启多账号负载均衡。' : '已关闭多账号负载均衡。',
				)
				if (result !== undefined) setLoadBalance(enabled === true)
			}
			const testAccount = async (a) => {
				if (busy) return
				setBusy(true)
				setTestingId(a.id)
				setNotice(null)
				setTestResults((previous) => ({ ...previous, [a.id]: { status: 'running', ok: true, text: '正在执行 ACP initialize 握手…' } }))
				try {
					const { status, body } = await postExternalAgentAction({ action: 'test', provider: provider.id, accountId: a.id })
					adopt(body)
					if (!mounted.current) return
					if (body.ok === true) {
						const name = typeof body.agentName === 'string' && body.agentName.length > 0 ? body.agentName : provider.name
						const version = typeof body.agentVersion === 'string' && body.agentVersion.length > 0 ? `（版本 ${body.agentVersion}）` : ''
						const elapsed = typeof body.elapsedMs === 'number' ? body.elapsedMs : '未知'
						const usedCommand = typeof body.command === 'string' && body.command.length > 0 ? `，命令 ${body.command}` : ''
						setTestResults((previous) => ({ ...previous, [a.id]: { status: 'ok', ok: true, text: `握手成功：${name}${version} · ${elapsed} ms${usedCommand}` } }))
					} else {
						setTestResults((previous) => ({ ...previous, [a.id]: { status: 'error', ok: false, text: `握手失败：${body.error ?? `HTTP ${status}`}` } }))
					}
				} catch (error) {
					if (mounted.current) setTestResults((previous) => ({ ...previous, [a.id]: { status: 'error', ok: false, text: `握手失败：${messageOf(error)}` } }))
				} finally {
					if (mounted.current) { setBusy(false); setTestingId(null) }
				}
			}
			const removeProvider = async () => {
				if (busy) return
				setBusy(true)
				setNotice(null)
				try {
					const { status, body } = await postExternalAgentAction({ action: 'remove-provider', provider: provider.id })
					if (body.ok !== true) throw new Error(body.error ?? `HTTP ${status}`)
					adopt(body)
					stopFlowPoll()
					flowToken.current += 1
					closeAuthPopup()
					notifyExternalAgentsChanged()
					notifyAccountsChanged({ provider: provider.id })
					if (typeof onClose === 'function') onClose()
				} catch (error) {
					if (mounted.current) { setNotice({ ok: false, text: messageOf(error) }); setBusy(false) }
				}
			}
			const openCustomEditor = () => {
				if (busy) return
				if (agentEditing) {
					setAgentEditing(false)
					setAgentEditError(null)
					return
				}
				setAgentEditName(provider.name ?? '')
				setAgentEditCommand(provider.command ?? '')
				setAgentEditArgs(formatAcpArgsInput(provider.acpArgs))
				setAgentEditEnvRows(staticEnvToRows(provider.staticEnv))
				setAgentEditError(null)
				setAgentEditing(true)
			}
			const saveCustomAgentConfig = async () => {
				if (busy) return
				const envResult = rowsToCustomStaticEnv(agentEditEnvRows, t)
				if (!envResult.ok) {
					setAgentEditError(envResult.message)
					return
				}
				const argsResult = parseAcpArgsInput(agentEditArgs)
				if (!argsResult.ok) {
					setAgentEditError(t('customAgentArgsInvalid'))
					return
				}
				const name = agentEditName.trim()
				const command = agentEditCommand.trim()
				if (command.length === 0) {
					setAgentEditError(t('customAgentCommandRequired'))
					return
				}
				setAgentEditError(null)
				const result = await runAction({
					action: 'update-custom-provider',
					provider: provider.id,
					name,
					command,
					acpArgs: argsResult.args,
					staticEnv: envResult.env,
				}, t('customAgentSaved'))
				if (result !== undefined) setAgentEditing(false)
			}
			const submitCustomAddAccount = async () => {
				if (busy) return
				const result = await runAction({ action: 'add-account', provider: provider.id, label: agentAddLabel.trim() }, t('accountAdded'))
				if (result !== undefined) {
					setAgentAddOpen(false)
					setAgentAddLabel('')
				}
			}
			const accounts = Array.isArray(provider.accounts) ? provider.accounts : []
			const needsRemoveConfirm = (a) => a.active === true || accounts.length <= 1
			const removeConfirmText = (a) => {
				if (accounts.length <= 1) return `这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「${a.label}」吗？`
				const next = accounts.find((item) => item.id !== a.id)
				return `「${a.label}」是当前默认账号，移除后将切换为「${next ? next.label : ''}」，确认移除吗？`
			}
			const requestRemoveAccount = (a) => {
				if (busy) return
				if (a.inUse === true) {
					setConfirmRemoveId(null)
					void removeAccount(a)
					return
				}
				if (needsRemoveConfirm(a)) {
					setConfirmRemoveId(a.id)
					setRenamingId(null)
					setRenameValue('')
					return
				}
				setConfirmRemoveId(null)
				void removeAccount(a)
			}
			const loginFlowActive = loginFlow !== null && (loginFlow.phase === 'starting' || loginFlow.phase === 'waiting')
			const rows = accounts.map((a) => {
				const testResult = testResults[a.id]
				return h('div', {
					key: a.id,
					className: 'ps-row ps-accountRow',
					'data-external-agent-account': a.id,
					style: { flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', gap: '6px', minHeight: 0, padding: '10px 0' },
				},
					h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
						h('div', { className: 'ps-accountIdentity' },
							h('span', { className: 'ps-accountName' }, a.label),
							a.active ? h('span', { className: 'ps-tag ps-ok' }, '当前') : null,
							a.inUse === true ? h('span', { className: 'ps-tag', 'data-account-in-use': 'true' }, '使用中') : null,
							a.authPresent ? h('span', { className: 'ps-tag ps-ok' }, '已登录') : h('span', { className: 'ps-tag' }, '未登录'),
							a.route ? h('span', { className: 'ps-count', 'data-external-agent-route': a.id }, a.route) : null),
						h('div', { className: 'ps-rowActions', style: { flexWrap: 'wrap' } },
							!a.active ? h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, 'data-external-agent-action': 'activate', onClick: () => { void activateAccount(a) } }, '设为当前') : null,
							provider.custom === true
								? null
								: h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy || loginFlowActive, 'data-external-agent-action': 'login', onClick: () => openLoginPopup({ accountId: a.id, label: a.rawLabel ?? a.label }) }, a.authPresent ? '重新登录' : '登录'),
							h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-external-agent-action': 'rename', onClick: () => beginRename(a) }, '重命名'),
							h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-external-agent-action': 'test', onClick: () => { void testAccount(a) } }, testingId === a.id ? '测试中…' : '测试连接'),
							h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-external-agent-action': 'remove-account', onClick: () => { requestRemoveAccount(a) } }, '移除'))),
					renamingId === a.id ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
						h('input', {
							className: 'pa-input',
							type: 'text',
							value: renameValue,
							maxLength: 80,
							disabled: busy,
							autoFocus: true,
							'aria-label': '账号名称',
							placeholder: '账号名称',
							style: { flex: 1, minWidth: 0 },
							onChange: (event) => setRenameValue(event.target.value),
							onKeyDown: (event) => {
								if (event.key === 'Enter' && !busy && renameValue.trim().length > 0) { event.preventDefault(); void saveRename(a) }
							},
						}),
						h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy || renameValue.trim().length === 0, onClick: () => { void saveRename(a) } }, '保存'),
						h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, onClick: () => { setRenamingId(null); setRenameValue('') } }, '取消')) : null,
					confirmRemoveId === a.id ? h('div', { key: 'confirm-remove', 'data-confirm-remove': a.id, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
						h('p', { className: 'pa-hint', style: { margin: 0, flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' } }, removeConfirmText(a)),
						h('button', { type: 'button', className: 'ps-textBtn danger', disabled: busy, 'data-confirm-remove-submit': a.id, onClick: () => { setConfirmRemoveId(null); void removeAccount(a) } }, '确认移除'),
						h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-confirm-remove-cancel': a.id, onClick: () => setConfirmRemoveId(null) }, '取消')) : null,
					testResult === undefined ? null : h('p', { className: testResult.ok ? 'pa-hint' : 'pa-error', role: testResult.ok ? 'status' : 'alert', 'data-external-agent-test-result': testResult.status, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, testResult.text),
					a.home ? h('p', { className: 'pa-hint', style: { margin: 0, overflowWrap: 'anywhere', userSelect: 'all' } }, a.home) : null)
			})
			const cliStatus = h('p', { className: 'pa-hint', role: 'status', 'data-external-agent-cli': provider.launchSource, style: { margin: 0, overflowWrap: 'anywhere' } }, externalAgentCliStatusText(provider))
			const commandActionBar = h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: '8px' } },
				h('button', {
					type: 'button',
					className: 'ps-textBtn',
					disabled: busy,
					'data-external-agent-toggle-command': 'true',
					onClick: () => {
						if (editingCommand) {
							setCommand(provider.command ?? '')
							setEditingCommand(false)
							return
						}
						setCommand(provider.command ?? '')
						setEditingCommand(true)
					},
				}, provider.command ? '修改路径' : '自定义路径'),
				provider.supportsIsolatedAccounts !== true
					? null
					: h('button', { type: 'button', className: 'ps-add', disabled: busy, 'data-external-agent-add-account': 'true', onClick: () => addAccount() }, '添加账号'))
			const commandEditor = editingCommand
				? h('div', { key: 'command-editor', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
					h('input', {
						className: 'pa-input',
						type: 'text',
						value: command,
						disabled: busy,
						spellCheck: false,
						autoFocus: true,
						placeholder: '自定义命令路径（留空恢复自动检测）',
						'aria-label': '自定义命令路径',
						'data-external-agent-command': 'true',
						style: { flex: 1, minWidth: 0 },
						onChange: (event) => setCommand(event.target.value),
						onKeyDown: (event) => { if (event.key === 'Enter' && !busy) { event.preventDefault(); void saveCommand() } },
					}),
					h('button', {
						type: 'button',
						className: 'ps-textBtn accent',
						disabled: busy,
						'data-external-agent-save-command': 'true',
						onClick: () => { void saveCommand() },
					}, '保存'),
					h('button', {
						type: 'button',
						className: 'ps-textBtn',
						disabled: busy,
						'data-external-agent-cancel-command': 'true',
						onClick: () => {
							setCommand(provider.command ?? '')
							setEditingCommand(false)
						},
					}, '取消'))
				: null
			const loginCliHints = []
			if (provider.loginSharesCli === false && provider.loginCliPresent !== true) {
				loginCliHints.push(h('p', {
					key: 'login-cli-separate',
					className: 'pa-hint',
					'data-external-agent-login-cli-hint': 'separate',
					style: { margin: 0, overflowWrap: 'anywhere' },
				}, `登录需本机安装官方 ${(String(provider.loginCommandText || '').trim().split(/\s+/)[0] || 'CLI')} CLI 并加入 PATH（托管包与自定义命令路径仅用于运行入口）。`))
			}
			if (provider.loginViaNpx === true) {
				loginCliHints.push(h('p', {
					key: 'login-cli-npx',
					className: 'pa-hint',
					'data-external-agent-login-cli-hint': 'npx',
					style: { margin: 0, overflowWrap: 'anywhere' },
				}, '当前仅检测到 npx，建议先点上方「安装」获取托管版以获得更稳定的登录体验。'))
			}
			const editField = (key, id, label, control, hint) => h(Field, { key, id, label, ...(hint === undefined ? {} : { hint }) }, control)
			const customAcpSummary = [provider.command, ...(Array.isArray(provider.acpArgs) ? provider.acpArgs : [])]
				.filter((part) => typeof part === 'string' && part.length > 0)
				.join(' ')
			const customHeader = isCustomAgent
				? h('div', { key: 'custom-agent-header', 'data-custom-agent-header': 'true', style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
					h('div', { key: 'summary', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px', minWidth: 0 } },
						h('code', {
							'data-custom-agent-command-summary': 'true',
							style: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0, userSelect: 'all' },
						}, customAcpSummary || '—'),
						h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
							h('button', {
								type: 'button',
								className: 'ps-textBtn accent',
								disabled: busy,
								'data-custom-agent-edit': 'true',
								'aria-expanded': agentEditing,
								onClick: openCustomEditor,
							}, t('customAgentEdit')),
							provider.supportsIsolatedAccounts !== false
								? h('button', {
									type: 'button',
									className: 'ps-add',
									disabled: busy,
									'data-custom-agent-add-account': 'true',
									'aria-expanded': agentAddOpen,
									onClick: () => {
										if (busy) return
										setAgentAddOpen((open) => !open)
										setAgentAddLabel('')
									},
								}, t('customAgentAddAccount'))
								: null)),
					typeof provider.summary === 'string' && provider.summary.trim().length > 0
						? h('p', { key: 'summary-text', className: 'pa-hint', 'data-custom-agent-provider-summary': 'true', style: { margin: 0, overflowWrap: 'anywhere' } }, provider.summary)
						: null,
					agentAddOpen
						? h('div', { key: 'add-account', 'data-custom-agent-add-form': 'true', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 } },
							h('input', {
								className: 'pa-input',
								type: 'text',
								value: agentAddLabel,
								maxLength: 80,
								disabled: busy,
								placeholder: t('customAgentAccountLabelPlaceholder'),
								'aria-label': t('customAgentAccountLabelPlaceholder'),
								'data-custom-agent-account-label': 'true',
								style: { flex: '1 1 180px', minWidth: 0 },
								onChange: (event) => setAgentAddLabel(event.target.value),
								onKeyDown: (event) => { if (event.key === 'Enter' && !busy) { event.preventDefault(); void submitCustomAddAccount() } },
							}),
							h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, 'data-custom-agent-add-account-submit': 'true', onClick: () => { void submitCustomAddAccount() } }, t('customAgentConfirm')),
							h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-custom-agent-add-account-cancel': 'true', onClick: () => { setAgentAddOpen(false); setAgentAddLabel('') } }, t('cancel')))
						: null,
					agentEditing
						? h('div', { key: 'editor', 'data-custom-agent-editor': 'true', style: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px', border: '1px solid var(--dsw-alias-border-l2, #eef0f3)', borderRadius: '8px', minWidth: 0 } },
							h('div', { className: 'pah-grid' },
								editField('name', `${customFieldId}-name`, t('customAgentName'), h('input', {
									id: `${customFieldId}-name`,
									className: 'pa-input',
									type: 'text',
									value: agentEditName,
									disabled: busy,
									placeholder: t('customAgentNamePlaceholder'),
									'data-custom-agent-name': 'true',
									'data-custom-agent-edit-name': 'true',
									onChange: (event) => setAgentEditName(event.target.value),
								})),
								editField('command', `${customFieldId}-command`, t('customAgentCommand'), h('input', {
									id: `${customFieldId}-command`,
									className: 'pa-input',
									type: 'text',
									value: agentEditCommand,
									disabled: busy,
									spellCheck: false,
									placeholder: t('customAgentCommandPlaceholder'),
									'data-custom-agent-command': 'true',
									'data-custom-agent-edit-command': 'true',
									onChange: (event) => setAgentEditCommand(event.target.value),
								}), t('customAgentCommandHint')),
								editField('args', `${customFieldId}-args`, t('customAgentArgs'), h('input', {
									id: `${customFieldId}-args`,
									className: 'pa-input',
									type: 'text',
									value: agentEditArgs,
									disabled: busy,
									spellCheck: false,
									placeholder: t('customAgentArgsPlaceholder'),
									'data-custom-agent-args': 'true',
									'data-custom-agent-edit-args': 'true',
									onChange: (event) => setAgentEditArgs(event.target.value),
								}), t('customAgentArgsHint')),
						h('div', { key: 'env', style: { gridColumn: '1 / -1', minWidth: 0 } },
							editField('env', `${customFieldId}-env`, t('customAgentEnv'), h(EnvVarListEditor, {
								t,
								rows: agentEditEnvRows,
								onChange: setAgentEditEnvRows,
								disabled: busy,
								edit: true,
							}), t('customAgentEnvHint')))),
							agentEditError === null
								? null
								: h('p', { key: 'edit-error', className: 'pa-error', role: 'alert', 'data-custom-agent-edit-error': 'true', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, agentEditError),
							h('div', { key: 'edit-actions', style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '8px' } },
								h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-custom-agent-cancel': 'true', onClick: () => { setAgentEditing(false); setAgentEditError(null) } }, t('cancel')),
								h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, 'data-custom-agent-save': 'true', onClick: () => { void saveCustomAgentConfig() } }, t('customAgentSave'))))
						: null)
				: null
			const body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
				isCustomAgent ? customHeader : h(AgentClientPanel, { key: 'agent-client', providerId: provider.id, customCommand: command, onChanged: () => { void refreshExternalProvider() }, fallback: cliStatus }),
				...(isCustomAgent ? [] : loginCliHints),
				accounts.length >= 2 || loadBalance === true
					? h(LoadBalanceRow, {
						testAttribute: 'data-external-agent-load-balance',
						testValue: provider.id,
						checked: loadBalance === true,
						disabled: busy,
						onToggle: (enabled) => { void setExternalLoadBalance(enabled) },
					})
					: null,
				notice === null ? null : h('p', { className: notice.ok ? 'pa-hint' : 'pa-error', role: notice.ok ? 'status' : 'alert', 'data-external-agent-notice': notice.ok ? 'ok' : 'error', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, notice.text),
				isCustomAgent ? null : commandActionBar,
				isCustomAgent ? null : commandEditor,
				accounts.length === 0
					? h('p', { className: 'pa-hint', style: { margin: 0 } }, '暂无账号')
					: h('div', { className: 'ps-accountsDialog' }, rows),
				h('div', { style: { display: 'flex', justifyContent: 'flex-end', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l2, #eef0f3)' } },
					h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, 'data-external-agent-remove-provider': provider.id, style: { color: 'var(--dsw-alias-state-error-primary)' }, onClick: () => { void removeProvider() } }, '移除提供商')))
			const handleClose = () => {
				if (busy) return
				setConfirmRemoveId(null)
				if (loginFlow !== null) void cancelLoginFlow()
				onClose()
			}
			const loginModal = loginFlow === null
				? null
				: h(Modal, {
					t,
					title: loginFlow.phase !== 'choose' && loginFlow.methodLabel ? `登录 ${provider.name} · ${loginFlow.methodLabel}` : `登录 ${provider.name}`,
					onClose: () => { void cancelLoginFlow() },
					busy: false,
				},
				h('div', { className: 'pah-loginBox', 'data-external-agent-login-modal': provider.id },
					loginFlow.phase === 'choose'
						? h(React.Fragment, null,
							h('p', { className: 'pa-hint', style: { margin: 0 } }, '选择官方登录方式：'),
							loginFlow.isNew === true
								? h('input', {
									className: 'pa-input',
									type: 'text',
									value: newLabel,
									maxLength: 80,
									disabled: busy,
									placeholder: '账号备注（可选）',
									'aria-label': '账号备注',
									'data-external-agent-new-label': 'true',
									style: { minWidth: 0 },
									onChange: (event) => setNewLabel(event.target.value),
								})
								: null,
							h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
								loginMethods.map((method) => h('button', {
									key: method.id,
									type: 'button',
									className: 'ps-add',
									'data-external-agent-login-method': method.id,
									style: { width: '100%' },
									onClick: () => {
										const label = loginFlow.isNew === true ? newLabel.trim() : loginFlow.label
										void startLoginFlow({ accountId: loginFlow.accountId, label, methodId: method.id })
									},
								}, method.label))))
						: null,
					loginFlow.phase === 'starting' || loginFlow.phase === 'waiting'
						? h(React.Fragment, null,
							h('p', { className: 'pa-hint', role: 'status', 'data-external-agent-login-status': loginFlow.phase, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, loginFlow.message),
							loginFlow.deviceCode
								? h('div', { className: 'pah-loginCodeRow' },
									h('code', { className: 'pah-loginCode', 'data-external-agent-device-code': 'true' }, loginFlow.deviceCode),
									h('button', { type: 'button', className: 'ps-textBtn accent', 'data-external-agent-copy-code': 'true', onClick: () => { void copyLoginText(loginFlow.deviceCode, 'code') } }, copiedHint === 'code' ? '已复制' : '复制设备码'))
								: null,
							loginFlow.loginCommand
								? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } },
									h('code', { className: 'pah-loginCmd', 'data-external-agent-login-command': 'true' }, loginFlow.loginCommand),
									h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
										h('button', { type: 'button', className: 'ps-textBtn accent', 'data-external-agent-copy-command': 'true', onClick: () => { void copyLoginText(loginFlow.loginCommand, 'command') } }, copiedHint === 'command' ? '已复制' : '复制命令')))
								: null,
							h('div', { className: 'pah-loginFooter' },
								loginFlow.authUrl
									? h('a', { href: loginFlow.authUrl, target: '_blank', rel: 'noopener noreferrer', className: 'pah-loginFallback', 'data-external-agent-auth-url': 'true', style: { marginRight: 'auto' } }, '未弹出？重新打开')
									: null,
								h('button', { type: 'button', className: 'ps-textBtn', 'data-external-agent-login-cancel': 'true', onClick: () => { void cancelLoginFlow() } }, '取消')))
						: null,
					loginFlow.phase === 'failed' || loginFlow.phase === 'duplicate'
						? h(React.Fragment, null,
							h('p', { className: 'pa-error', role: 'alert', 'data-external-agent-login-status': loginFlow.phase, 'data-external-agent-login-error': 'true', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, loginFlow.error || loginFlow.message || '官方登录未完成'),
							h('div', { className: 'pah-loginFooter' },
								h('button', { type: 'button', className: 'ps-add', 'data-external-agent-login-retry': 'true', onClick: () => { void startLoginFlow({ accountId: loginFlow.isNew ? '' : loginFlow.accountId, label: loginFlow.label, methodId: loginFlow.methodId }) } }, '重试'),
								h('button', { type: 'button', className: 'ps-textBtn', 'data-external-agent-login-cancel': 'true', onClick: () => { void cancelLoginFlow() } }, '关闭')))
						: null))
			return h(React.Fragment, null, h(Modal, { t, title: `${provider.name} 账号`, onClose: handleClose, busy }, body), loginModal)
		}

		/** Settings-page 「智能体」 rows for every enabled external Agent Provider, with account management. */
		function ExternalAgentProvidersList({ t }) {
			const [load, setLoad] = React.useState(() => externalAgentsUiCache.at > 0
				? { status: 'ready', providers: externalAgentsUiCache.providers }
				: { status: 'loading', providers: [] })
			const [manageId, setManageId] = React.useState(null)
			const mounted = React.useRef(true)
			const refresh = React.useCallback(async (force = false) => {
				try {
					const providers = await fetchExternalAgentProviders(force)
					if (mounted.current) setLoad({ status: 'ready', providers })
				} catch (error) {
					if (!mounted.current) return
					if (externalAgentsUiCache.at > 0) setLoad({ status: 'ready', providers: externalAgentsUiCache.providers })
					else setLoad({ status: 'unavailable', providers: [], message: messageOf(error) })
				}
			}, [])
			React.useEffect(() => {
				mounted.current = true
				void refresh(false)
				const target = typeof window !== 'undefined' ? window : undefined
				const onChanged = () => { void refresh(true) }
				if (typeof target?.addEventListener === 'function') target.addEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onChanged)
				return () => {
					mounted.current = false
					if (typeof target?.removeEventListener === 'function') target.removeEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onChanged)
				}
			}, [refresh])
			const applyProviders = React.useCallback((providers) => {
				if (!Array.isArray(providers)) return
				Object.assign(externalAgentsUiCache, { at: Date.now(), providers })
				if (mounted.current) setLoad({ status: 'ready', providers })
			}, [])
			const providers = Array.isArray(load.providers) ? load.providers : []
			const enabled = providers.filter((candidate) => candidate !== null && typeof candidate === 'object' && candidate.enabled === true)
			const managed = manageId === null ? undefined : enabled.find((candidate) => candidate.id === manageId)
			const rows = enabled.map((p) => {
				const accounts = Array.isArray(p.accounts) ? p.accounts : []
				const ready = p.cliPresent === true || accounts.some((a) => a !== null && typeof a === 'object' && a.authPresent === true)
				return h('div', { key: p.id, className: 'ps-row', 'data-provider-id': p.id, 'data-external-agent-provider': 'true' },
					h('div', { className: 'ps-identity' },
						h(ProviderMark, { id: p.id, name: p.name }),
						h('span', { className: 'ps-name' }, p.name),
						h('span', { className: 'ps-tag' }, '智能体'),
						p.custom === true ? h('span', { className: 'ps-tag', 'data-custom-agent-badge': 'true' }, t('customAgentBadge')) : null,
						ready ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null,
						h('span', { className: 'ps-count' }, `${accounts.length} 个账号`)),
					h('div', { className: 'ps-rowActions' },
						h('button', { type: 'button', className: 'ps-textBtn accent', 'data-external-agent-manage': p.id, onClick: () => { setManageId(p.id) } },
							p.custom === true
								? t('customAgentManageAccounts')
								: '管理账号')))
			})
			const dialog = managed === undefined ? null : h(ExternalAgentAccountsDialog, { key: managed.id, t, provider: managed, onClose: () => { setManageId(null) }, onProviders: applyProviders })
			if (rows.length === 0) {
				if (load.status === 'unavailable') {
					return h('p', { className: 'pa-hint', role: 'status', 'data-external-agents-unavailable': 'true', style: { margin: 0, padding: '8px 0' } }, `外部 Agent 提供商状态暂不可用：${load.message ?? '未知错误'}`)
				}
				return null
			}
			return h(React.Fragment, null, rows, dialog)
		}

		function AgentProvidersCard({ t, embedded = false, manage = true }) {
			const [load, setLoad] = React.useState(() => grokAccountsUiCache.at > 0
				? { status: 'ready', agents: grokAccountsUiCache.agents, accounts: grokAccountsUiCache.accounts }
				: { status: 'loading', agents: [], accounts: [] })
			const [catalogOpen, setCatalogOpen] = React.useState(false)
			const [testing, setTesting] = React.useState(false)
			const [result, setResult] = React.useState(null)
			const [accountBusy, setAccountBusy] = React.useState(false)
			const [accountMessage, setAccountMessage] = React.useState(null)
			const [loadBalance, setLoadBalance] = React.useState(() => grokAccountsUiCache.at > 0 ? grokAccountsUiCache.loadBalance === true : false)
			const [renamingId, setRenamingId] = React.useState(null)
			const [renameValue, setRenameValue] = React.useState('')
			const [confirmRemoveId, setConfirmRemoveId] = React.useState(null)
			const [accountsOpen, setAccountsOpen] = React.useState(false)
			const [accountFormOpen, setAccountFormOpen] = React.useState(false)
			const [newAccountLabel, setNewAccountLabel] = React.useState('')
			const [newAccountId, setNewAccountId] = React.useState('')
			const [newAccountHome, setNewAccountHome] = React.useState('')
			const [grokLogin, setGrokLogin] = React.useState(null)
			const [grokCopied, setGrokCopied] = React.useState(false)
			const mounted = React.useRef(true)
			const loginPoll = React.useRef(null)
			const grokOpenedUrl = React.useRef('')
			React.useEffect(() => {
				mounted.current = true
				return () => { mounted.current = false; if (loginPoll.current !== null) clearTimeout(loginPoll.current) }
			}, [])
			const refresh = React.useCallback(async () => {
				try {
					const response = await fetch('/api/provider-agents-status', { credentials: 'same-origin' })
					if (!response.ok) throw new Error(`HTTP ${response.status}`)
					const body = await response.json()
					if (body?.ok !== true || !Array.isArray(body.agents)) throw new Error('invalid Agent Provider status response')
					const nextAgents = body.agents
					const nextAccounts = Array.isArray(body.accounts) ? body.accounts : []
					const nextLoadBalance = body.loadBalance === true
					Object.assign(grokAccountsUiCache, { at: Date.now(), agents: nextAgents, accounts: nextAccounts, loadBalance: nextLoadBalance })
					if (mounted.current) {
						setLoadBalance(nextLoadBalance)
						setLoad({ status: 'ready', agents: nextAgents, accounts: nextAccounts })
					}
				} catch (error) {
					if (mounted.current) setLoad({ status: 'unavailable', agents: [], message: messageOf(error) })
				}
			}, [])
			React.useEffect(() => {
				void refresh()
				const target = typeof window !== 'undefined' ? window : undefined
				const onClientsChanged = () => { void refresh() }
				if (typeof target?.addEventListener === 'function') target.addEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
				return () => {
					if (typeof target?.removeEventListener === 'function') target.removeEventListener(AGENT_CLIENTS_CHANGED_EVENT, onClientsChanged)
				}
			}, [refresh])
			React.useEffect(() => {
				if (!(embedded && !manage)) return undefined
				const target = typeof window !== 'undefined' ? window : undefined
				const onOpenAccounts = (event) => {
					if (event?.detail?.providerId !== GROK_PROVIDER) return
					setAccountsOpen(true)
				}
				if (typeof target?.addEventListener === 'function') target.addEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
				return () => {
					if (typeof target?.removeEventListener === 'function') target.removeEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)
				}
			}, [embedded, manage])
			React.useEffect(() => {
				const target = typeof window !== 'undefined' ? window : undefined
				const onAccountsChanged = (event) => {
					if (event?.detail?.provider !== GROK_PROVIDER) return
					const detail = event.detail
					if (Array.isArray(detail.accounts)) {
						const cachedAgents = Array.isArray(grokAccountsUiCache.agents) ? grokAccountsUiCache.agents : []
						const nextLoadBalance = typeof detail.loadBalance === 'boolean' ? detail.loadBalance : grokAccountsUiCache.loadBalance === true
						Object.assign(grokAccountsUiCache, { at: Date.now(), agents: cachedAgents, accounts: detail.accounts, loadBalance: nextLoadBalance })
						setLoad((prev) => ({
							...prev,
							status: 'ready',
							agents: Array.isArray(prev.agents) && prev.agents.length > 0 ? prev.agents : cachedAgents,
							accounts: detail.accounts,
						}))
						setLoadBalance(nextLoadBalance)
					} else {
						void refresh()
					}
				}
				if (typeof target?.addEventListener === 'function') target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
				return () => {
					if (typeof target?.removeEventListener === 'function') target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
				}
			}, [refresh])
			const runTest = async () => {
				if (testing) return
				setTesting(true)
				setResult(null)
				try {
					const response = await fetch('/api/provider-agents-test', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: '{}',
					})
					const body = await response.json()
					if (body?.ok === true) {
						setResult({ ok: true, text: copy(t('agentProviderTestOk'), { ms: body.elapsedMs, text: body.output || 'OK' }) })
					} else {
						setResult({ ok: false, text: copy(t('agentProviderTestFailed'), { error: body?.error ?? body?.diagnostic ?? body?.stopReason ?? `HTTP ${response.status}` }) })
					}
				} catch (error) {
					setResult({ ok: false, text: copy(t('agentProviderTestFailed'), { error: messageOf(error) }) })
				} finally {
					if (mounted.current) setTesting(false)
				}
			}
			const agents = load.agents ?? []
			const agent = agents.find((candidate) => candidate.id === GROK_PROVIDER)
			const accounts = load.accounts ?? []
			const showLoadBalance = accounts.length >= 2 || loadBalance === true
			const accountRequest = async (input, successText) => {
				if (accountBusy) return
				setAccountBusy(true)
				setAccountMessage(null)
				try {
					const response = await fetch('/api/provider-agent-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })
					const body = await response.json()
					if (body?.ok !== true) throw new Error(body?.error ?? `HTTP ${response.status}`)
					const hasAccounts = Array.isArray(body.accounts)
					const hasLoadBalance = typeof body.loadBalance === 'boolean'
					const nextLoadBalance = hasLoadBalance ? body.loadBalance : loadBalance
					const nextAccounts = hasAccounts ? body.accounts : accounts
					if (hasLoadBalance) setLoadBalance(nextLoadBalance)
					if (hasAccounts) setLoad({ status: 'ready', agents, accounts: nextAccounts })
					if (hasAccounts || hasLoadBalance) {
						Object.assign(grokAccountsUiCache, { at: Date.now(), agents, accounts: nextAccounts, loadBalance: nextLoadBalance })
						notifyAccountsChanged({ provider: GROK_PROVIDER, accounts: body.accounts, loadBalance: nextLoadBalance })
					}
					setAccountMessage({ ok: true, text: successText ? successText(body) : '已保存' })
					return body
				} catch (error) { setAccountMessage({ ok: false, text: messageOf(error) }) }
				finally { if (mounted.current) setAccountBusy(false) }
			}
			const needsRemoveConfirm = (a) => a.active === true || accounts.length <= 1
			const removeConfirmText = (a) => {
				if (accounts.length <= 1) return `这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「${a.label}」吗？`
				const next = accounts.find((item) => item.id !== a.id)
				return `「${a.label}」是当前默认账号，移除后将切换为「${next ? next.label : ''}」，确认移除吗？`
			}
			const executeRemoveAccount = async (a) => {
				const body = await accountRequest({ action: 'remove', id: a.id }, () => '账号已移除。')
				if (body?.ok === true) {
					setConfirmRemoveId(null)
					if (renamingId === a.id) {
						setRenamingId(null)
						setRenameValue('')
					}
				}
			}
			const requestRemoveAccount = (a) => {
				if (accountBusy) return
				if (a.inUse === true) {
					setConfirmRemoveId(null)
					void executeRemoveAccount(a)
					return
				}
				if (needsRemoveConfirm(a)) {
					setConfirmRemoveId(a.id)
					setRenamingId(null)
					setRenameValue('')
					return
				}
				setConfirmRemoveId(null)
				void executeRemoveAccount(a)
			}
			const applyGrokLoginState = (login) => {
				if (!login) return
				if (login.authUrl && login.browserOpened !== true && grokOpenedUrl.current !== login.authUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
					grokOpenedUrl.current = login.authUrl
					try { window.open(login.authUrl, '_blank', 'noopener,noreferrer') } catch {}
				}
				if (login.deviceCode && typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
					navigator.clipboard.writeText(login.deviceCode).then(() => { if (mounted.current) setGrokCopied(true) }).catch(() => {})
				}
				setGrokLogin({
					status: login.status || 'waiting',
					authUrl: login.authUrl || '',
					deviceCode: login.deviceCode || '',
					message: login.message || '已在浏览器中打开 Grok 官方登录页，完成后将自动返回。',
				})
			}
			const cancelGrokLogin = async () => {
				if (loginPoll.current !== null) { clearTimeout(loginPoll.current); loginPoll.current = null }
				grokOpenedUrl.current = ''
				setGrokLogin(null)
				setGrokCopied(false)
				try {
					await fetch('/api/provider-agent-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login-cancel' }) })
				} catch {}
			}
			const closeGrokLogin = () => {
				if (loginPoll.current !== null) { clearTimeout(loginPoll.current); loginPoll.current = null }
				grokOpenedUrl.current = ''
				setGrokLogin(null)
				setGrokCopied(false)
			}
			const pollAccountLogin = async () => {
				if (!mounted.current) return
				try {
					const response = await fetch('/api/provider-agent-accounts', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login-status' }) })
					const body = await response.json()
					if (!mounted.current) return
					if (typeof body?.loadBalance === 'boolean') setLoadBalance(body.loadBalance === true)
					if (body?.ok === true && body.added === true) {
						const hasAccounts = Array.isArray(body.accounts)
						const nextAccounts = hasAccounts ? body.accounts : accounts
						const nextLoadBalance = typeof body.loadBalance === 'boolean' ? body.loadBalance : loadBalance
						if (hasAccounts) setLoad({ status: 'ready', agents, accounts: nextAccounts })
						Object.assign(grokAccountsUiCache, { at: Date.now(), agents, accounts: nextAccounts, loadBalance: nextLoadBalance })
						notifyAccountsChanged({ provider: GROK_PROVIDER, accounts: body.accounts, loadBalance: nextLoadBalance })
						setGrokLogin(null)
						grokOpenedUrl.current = ''
						try { window.focus?.() } catch {}
						setAccountMessage({ ok: true, text: body.login?.message ?? '登录成功，已自动添加账号。' })
						return
					}
					if (body?.ok === true && body.login?.status === 'waiting') {
						applyGrokLoginState(body.login)
						loginPoll.current = setTimeout(() => { void pollAccountLogin() }, 600)
						return
					}
					const duplicate = body?.duplicate === true || body?.login?.status === 'duplicate'
					const ended = !duplicate && (body?.login?.status === 'cancelled' || body?.login?.status === 'idle')
					if (!ended) {
						loginPoll.current = null
						grokOpenedUrl.current = ''
						const message = body?.error ?? body?.login?.message ?? (duplicate ? '该账号已添加过，无需重复添加。请在浏览器切换账号后重试。' : `HTTP ${response.status}`)
						if (mounted.current) {
							setGrokLogin({ status: duplicate ? 'duplicate' : 'failed', authUrl: '', deviceCode: '', message })
							setAccountMessage({ ok: false, text: message })
						}
						return
					}
					setGrokLogin(null)
					grokOpenedUrl.current = ''
					setAccountMessage({ ok: false, text: body?.error ?? body?.login?.message ?? `HTTP ${response.status}` })
				} catch (error) {
					grokOpenedUrl.current = ''
					if (mounted.current) {
						const message = `登录状态回调失败：${messageOf(error)}`
						setGrokLogin({ status: 'failed', authUrl: '', deviceCode: '', message })
						setAccountMessage({ ok: false, text: message })
					}
				}
			}
			const startAccountLogin = async () => {
				if (loginPoll.current !== null) { clearTimeout(loginPoll.current); loginPoll.current = null }
				grokOpenedUrl.current = ''
				setGrokCopied(false)
				const body = await accountRequest({ action: 'login-start' }, b => b.login?.message ?? '已在浏览器中打开 Grok 官方登录页，正在等待认证完成…')
				if (body?.ok === true && body.login?.status === 'waiting') {
					applyGrokLoginState(body.login)
					loginPoll.current = setTimeout(() => { void pollAccountLogin() }, 600)
				}
			}
			const toggleLoadBalance = (enabled) => {
				if (accountBusy) return
				void accountRequest(
					{ action: 'load-balance', enabled },
					() => enabled ? '已开启多账号负载均衡。' : '已关闭多账号负载均衡。',
				)
			}
			const statusText = load.status === 'loading'
				? t('agentProviderLoading')
				: load.status !== 'ready' || agent === undefined
					? t('agentProviderUnavailable')
					: !agent.registered
						? t('agentProviderInactive')
						: !agent.cliPresent
							? t('agentProviderNoCli')
							: agent.authFilePresent ? t('agentProviderReady') : t('agentProviderNoAuth')
			if (embedded && !manage) {
				return h(React.Fragment, null,
					h('div', { 'data-agent-provider-section': 'true', className: 'ps-row', style: { padding: '8px 0' } },
						h('div', { className: 'ps-identity' },
							h(ProviderMark, { id: GROK_PROVIDER, name: 'Grok Build' }),
							h('span', { className: 'ps-name' }, 'Grok Build'),
							h('span', { className: 'ps-tag' }, '智能体'),
							accounts.some(a => a.authFilePresent) ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null,
							h('span', { className: 'ps-count' }, `${accounts.length} 个账号`)),
						h('div', { className: 'ps-rowActions' },
							h('button', { type: 'button', className: 'ps-textBtn accent', disabled: load.status !== 'ready', onClick: () => setAccountsOpen(true) }, '管理账号'))),
					accountsOpen ? h(Modal, { t, title: 'Grok Build 账号', onClose: () => setAccountsOpen(false) },
						h(AgentProvidersCard, { t, embedded: true, manage: true })) : null)
			}
			if (embedded) {
				const grokLoginTerminal = grokLogin !== null && (grokLogin.status === 'duplicate' || grokLogin.status === 'failed')
				const grokLoginModal = grokLogin === null
					? null
					: h(Modal, { t, title: '登录 Grok Build', onClose: () => { if (grokLoginTerminal) closeGrokLogin(); else void cancelGrokLogin() }, busy: false },
						h('div', { className: 'pah-loginBox', 'data-grok-login-modal': 'true' },
							grokLoginTerminal
								? h('p', { className: 'pa-error', role: 'alert', 'data-grok-login-status': grokLogin.status, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, grokLogin.message)
								: h('p', { className: 'pa-hint', role: 'status', 'data-grok-login-status': grokLogin.status === 'waiting' ? 'waiting' : grokLogin.status, style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, grokLogin.message),
							!grokLoginTerminal && grokLogin.deviceCode
								? h('div', { className: 'pah-loginCodeRow' },
									h('code', { className: 'pah-loginCode', 'data-grok-device-code': 'true' }, grokLogin.deviceCode),
									h('button', {
										type: 'button',
										className: 'ps-textBtn accent',
										onClick: () => {
											if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
												navigator.clipboard.writeText(grokLogin.deviceCode).then(() => { if (mounted.current) setGrokCopied(true) }).catch(() => {})
											}
										},
									}, grokCopied ? '已复制' : '复制设备码'))
								: null,
							h('div', { className: 'pah-loginFooter' },
								grokLoginTerminal
									? h(React.Fragment, null,
										h('button', { type: 'button', className: 'ps-textBtn', onClick: () => closeGrokLogin() }, '关闭'),
										h('button', { type: 'button', className: 'ps-add', 'data-grok-login-retry': 'true', onClick: () => { void startAccountLogin() } }, '重试'))
									: h(React.Fragment, null,
										grokLogin.authUrl ? h('a', { className: 'pah-loginFallback', style: { marginRight: 'auto' }, href: grokLogin.authUrl, target: '_blank', rel: 'noopener noreferrer' }, '未弹出？重新打开') : null,
										h('button', { type: 'button', className: 'ps-textBtn', onClick: () => { void cancelGrokLogin() } }, '取消')))))
				return h(React.Fragment, null,
					h('div', { 'data-agent-accounts': 'true', 'data-agent-provider-section': 'true', style: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 } },
					h(AgentClientPanel, { key: 'agent-client', providerId: GROK_PROVIDER, onChanged: () => { void refresh() } }),
					showLoadBalance ? h(LoadBalanceRow, {
						key: 'load-balance',
						testAttribute: 'data-grok-load-balance',
						testValue: 'true',
						checked: loadBalance === true,
						disabled: accountBusy,
						onToggle: toggleLoadBalance,
					}) : null,
					manage ? h('div', { key: 'login-head', style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '16px' } },
						h('button', { type: 'button', className: 'ps-add', style: { flexShrink: 0 }, disabled: accountBusy || load.status !== 'ready', onClick: () => void startAccountLogin() }, accountBusy ? '启动登录…' : '添加账号')) : null,
					load.status === 'loading' || load.status === 'unavailable' ? h('p', { className: 'pa-hint', role: 'status' }, statusText) : null,
					load.status === 'ready' && accounts.length === 0 ? h('p', { key: 'empty', className: 'pa-hint', style: { margin: 0 } }, '暂无账号') : null,
					...accounts.map(a => h('div', { key: a.id, 'data-agent-account': a.id, className: 'ps-row ps-accountRow' }, [
						h('div', { key: 'row', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '6px 12px', minWidth: 0 } },
							h('div', { className: 'ps-accountIdentity' },
								manage
									? h(React.Fragment, null, h('span', { className: 'ps-accountName' }, a.label), a.active ? h('span', { className: 'ps-tag ps-ok' }, '当前') : null)
									: h(React.Fragment, null,
										h(ProviderMark, { id: GROK_PROVIDER, name: 'Grok Build' }),
										h('span', { className: 'ps-name' }, 'Grok Build'),
										h('span', { className: 'ps-tag' }, '智能体'),
										a.active ? h('span', { className: 'ps-tag ps-ok' }, '当前') : null,
										h('span', { className: 'ps-count' }, a.label)),
								a.inUse === true ? h('span', { className: 'ps-tag', 'data-account-in-use': 'true' }, '使用中') : null,
								!a.authFilePresent ? h('p', { className: 'pa-error', style: { margin: 0 } }, '未检测到 auth.json') : null),
							h('div', { className: 'ps-rowActions' },
								!a.active ? h('button', { type: 'button', className: 'ps-textBtn accent', disabled: accountBusy, onClick: () => void accountRequest({ action: 'activate', id: a.id }, () => `已切换到 ${a.label}。`) }, '设为当前') : null,
								h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, onClick: () => { setRenamingId(a.id); setRenameValue(a.label) } }, '重命名'),
								h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, onClick: () => void accountRequest({ action: 'test', id: a.id }, b => `连接成功：${b.output}（${b.elapsedMs} ms）`) }, '测试'),
								h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, onClick: () => requestRemoveAccount(a) }, '移除'))),
						renamingId === a.id ? h('div', { key: 'rename', style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px', minWidth: 0 } },
							h('input', { className: 'pa-input', value: renameValue, maxLength: 60, disabled: accountBusy, autoFocus: true, 'aria-label': '账号名称', style: { flex: '1 1 160px', minWidth: 0 }, onChange: e => setRenameValue(e.target.value) }),
							h('button', { type: 'button', className: 'ps-textBtn accent', disabled: accountBusy || renameValue.trim().length === 0, onClick: () => void accountRequest({ action: 'rename', id: a.id, label: renameValue }, () => '账号名称已更新。').then((body) => { if (body?.ok === true) setRenamingId(null) }) }, '保存'),
							h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, onClick: () => setRenamingId(null) }, '取消')) : null,
						confirmRemoveId === a.id ? h('div', { key: 'confirm-remove', 'data-confirm-remove': a.id, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', marginTop: '8px', minWidth: 0 } },
							h('p', { className: 'pa-hint', style: { margin: 0, flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' } }, removeConfirmText(a)),
							h('button', { type: 'button', className: 'ps-textBtn danger', disabled: accountBusy, 'data-confirm-remove-submit': a.id, onClick: () => { setConfirmRemoveId(null); void executeRemoveAccount(a) } }, '确认移除'),
							h('button', { type: 'button', className: 'ps-textBtn', disabled: accountBusy, 'data-confirm-remove-cancel': a.id, onClick: () => setConfirmRemoveId(null) }, '取消')) : null,
					])),
					accountMessage === null ? null : h('p', { className: accountMessage.ok ? 'pa-hint' : 'pa-error', role: accountMessage.ok ? 'status' : 'alert', style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, accountMessage.text)),
					grokLoginModal)
			}
			return h('div', { className: 'pa-failoverCard', 'data-agent-provider-section': 'true' },
				h('div', { className: 'pa-switchRow' },
					h('div', null,
						h('p', { className: 'pa-cardTitle' }, embedded ? 'Grok Build 登录账号' : t('agentProvidersTitle')),
						h('p', { className: 'pa-hint' }, t('agentProvidersHint'))),
					embedded ? null : h('button', {
						type: 'button',
						className: 'pa-btnSecondary pa-btnSmall',
						'aria-expanded': catalogOpen,
						onClick: () => setCatalogOpen((open) => !open),
					}, `+ ${t(catalogOpen ? 'agentProviderClose' : 'addAgentProvider')}`)),
				catalogOpen ? h('div', { className: 'pa-notice', 'data-agent-provider-catalog': 'true' },
					h('div', { className: 'pa-switchRow' },
						h('div', null,
							h('p', { className: 'pa-cardTitle' }, 'Grok Build'),
							h('p', { className: 'pa-hint' }, t('agentProviderGrokDescription'))),
						agents.length === 0
							? null
							: h('span', { className: 'pa-chip', 'data-agent-state': agent?.registered ? 'added' : 'inactive' }, t('agentProviderAdded'))),
					h('p', { className: 'pa-hint' }, t('agentProviderCatalogNote'))) : null,
				load.status === 'ready' && agent !== undefined ? h('div', { 'data-agent-provider': agent.id, 'data-agent-registered': agent.registered ? 'true' : 'false' },
					h('div', { className: 'pa-switchRow' },
						h('div', null,
							h('span', { className: 'pa-name' }, 'Grok Build'),
							' ',
							h('span', { className: 'pa-chip' }, agent.id)),
						h('button', {
							type: 'button',
							className: 'pa-btnSecondary pa-btnSmall',
							disabled: !agent.registered || testing,
							onClick: () => { void runTest() },
						}, t(testing ? 'agentProviderTesting' : 'agentProviderTest'))),
					h('p', { className: 'pa-hint', role: 'status' }, statusText),
					h('p', { className: 'pa-hint' }, `${agent.level} · ${agent.permissionMode} · ${agent.toolName}`),
					result === null ? null : h('p', { className: result.ok ? 'pa-hint' : 'pa-error', role: result.ok ? 'status' : 'alert' }, result.text)) : null,
				load.status === 'ready' ? h('div', { 'data-agent-accounts': 'true', style: { marginTop: '12px' } }, [
					h('div', { key: 'head', className: 'pa-switchRow' },
						h('div', null, h('p', { className: 'pa-cardTitle' }, 'Grok Agent 账号'), h('p', { className: 'pa-hint' }, '每个账号使用独立 GROK_HOME。acp-grok 为活动账号路由。')),
						h('button', { key: 'login', type: 'button', className: 'pa-btnSecondary pa-btnSmall', disabled: accountBusy, onClick: () => void startAccountLogin() }, accountBusy ? '启动登录…' : '添加账号')),
					showLoadBalance ? h(LoadBalanceRow, {
						key: 'load-balance',
						testAttribute: 'data-grok-load-balance',
						testValue: 'true',
						checked: loadBalance === true,
						disabled: accountBusy,
						onToggle: toggleLoadBalance,
					}) : null,
					accounts.length === 0 ? h('p', { key: 'empty', className: 'pa-hint' }, '尚未登录 Grok 账号。点击「添加账号」完成官方认证；检测到 auth.json 后会自动添加账号并刷新列表，无需手工检查或保存。') : null,
					...accounts.map(a => h('div', { key: a.id, 'data-agent-account': a.id, style: { padding: '8px 0', borderTop: '.5px solid var(--dsw-alias-border-l2)' } }, [
						h('div', { key: 'row', className: 'pa-switchRow' },
							h('div', null, h('span', { className: 'pa-name' }, a.label), ' ', a.active ? h('span', { className: 'pa-chip' }, '活动') : null, a.route ? h('p', { className: 'pa-hint' }, a.route) : null,
								renamingId === a.id ? h('div', { key: 'rename', className: 'pa-notice' },
									h('input', { value: renameValue, maxLength: 60, disabled: accountBusy, 'aria-label': '账号名称', onChange: e => setRenameValue(e.target.value) }), ' ',
									h('button', { type: 'button', className: 'pa-btnPrimary pa-btnSmall', disabled: accountBusy || renameValue.trim().length === 0, onClick: () => void accountRequest({ action: 'rename', id: a.id, label: renameValue }, () => '账号名称已更新。').then((body) => { if (body?.ok === true) setRenamingId(null) }) }, '保存名称'), ' ',
									h('button', { type: 'button', className: 'pa-btnSecondary pa-btnSmall', disabled: accountBusy, onClick: () => setRenamingId(null) }, '取消')) : null),
							h('div', null,
								!a.active ? h('button', { type: 'button', className: 'pa-btnSecondary pa-btnSmall', disabled: accountBusy, onClick: () => void accountRequest({ action: 'activate', id: a.id }, () => `已将 ${a.label} 设为活动账号；新会话选择 acp-grok 即可使用。`) }, '设为活动') : null, ' ',
								h('button', { type: 'button', className: 'pa-btnSecondary pa-btnSmall', disabled: accountBusy, onClick: () => void accountRequest({ action: 'test', id: a.id }, b => `连接成功：${b.route} 返回 ${b.output}（${b.elapsedMs} ms）`) }, '测试'), ' ',
								h('button', { type: 'button', className: 'pa-btnSecondary pa-btnSmall', disabled: accountBusy, onClick: () => { setRenamingId(a.id); setRenameValue(a.label) } }, '重命名'), ' ',
								h('button', { type: 'button', className: 'pa-btnSecondary pa-btnSmall', disabled: accountBusy, onClick: () => void accountRequest({ action: 'remove', id: a.id }, () => '账号条目已移除，官方登录目录保留。') }, '移除'))),
						h('p', { key: 'hint', className: 'pa-hint' }, `${a.home} · ${a.authFilePresent ? '检测到 auth.json' : '未检测到 auth.json'}`),
						!a.authFilePresent ? h('p', { key: 'login', className: 'pa-hint', style: { userSelect: 'all' } }, a.loginHint) : null,
					])),
					accountMessage === null ? null : h('p', { key: 'msg', className: accountMessage.ok ? 'pa-hint' : 'pa-error', role: accountMessage.ok ? 'status' : 'alert' }, accountMessage.text),
				]) : null,
				load.status === 'loading' ? h('p', { className: 'pa-hint', role: 'status' }, statusText) : null,
				load.status === 'unavailable' ? h('p', { className: 'pa-hint', role: 'alert' }, statusText) : null)
		}

		function ModelAccountsDialog({ t, state, operations, controller, request, onClose, onNext }) {
			const { providerIndex } = request
			const provider = state.providers?.[providerIndex] ?? request.provider
			const [busy, setBusy] = React.useState(false)
			const [error, setError] = React.useState(null)
			const [loadBalance, setLoadBalance] = React.useState(provider.loadBalance === true)
			React.useEffect(() => {
				setLoadBalance(provider.loadBalance === true)
			}, [providerIndex, provider.id, provider.loadBalance])
			const accounts = provider.accounts ?? []
			const route = state.routes?.[provider.id]
			const activeRef = asString(route?.apiKeyEnv)
			const active = accounts.find(account => account.ref === activeRef) ?? accounts[0]
			const native = isNativeProvider(provider.id)
			const activate = async (account, accountIndex) => {
				if (busy) return
				setBusy(true)
				setError(null)
				try {
					const result = await operations.activateAccount({ providerIndex, provider, account })
					if (result.kind === 'ok') {
						await controller.load()
						notifyAccountsChanged({ provider: provider.id })
					} else setError(result.kind === 'conflict' ? t('conflict') : result.message ?? t('switchFailed'))
				} catch (failure) { setError(messageOf(failure)) }
				finally { if (typeof document !== 'undefined') setBusy(false) }
			}
			const setModelLoadBalance = async (enabled) => {
				if (busy) return
				setBusy(true)
				setError(null)
				try {
					const result = await operations.setProviderLoadBalance({ providerIndex, enabled: enabled === true })
					if (result.kind === 'ok') {
						await controller.load()
						setLoadBalance(enabled === true)
						notifyAccountsChanged({ provider: provider.id })
					} else {
						setError(result.kind === 'conflict' ? t('conflict') : result.message ?? t('switchFailed'))
					}
				} catch (failure) { setError(messageOf(failure)) }
				finally { if (typeof document !== 'undefined') setBusy(false) }
			}
			const openNext = (next) => { onClose(); onNext(next) }
			return h(Modal, { t, title: `${displayProviderName(provider)} 账号`, onClose, busy: busy || false },
				h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
					h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' } },
						h('span', { className: 'ps-count' }, `${accounts.length} 个账号`),
						h('button', { type: 'button', className: 'ps-add', style: { height: '30px', fontSize: '12px' }, disabled: busy, onClick: () => openNext(native ? { kind: 'oauth-account', providerIndex, provider } : { kind: 'account-add', providerIndex, provider }) }, '添加账号')),
					provider.id === 'chatgpt' && (accounts.length >= 2 || loadBalance === true)
						? h(LoadBalanceRow, {
							testAttribute: 'data-model-load-balance',
							testValue: 'chatgpt',
							checked: loadBalance === true,
							disabled: busy,
							onToggle: (enabled) => { void setModelLoadBalance(enabled) },
						})
						: null,
					error === null ? null : h('p', { className: 'pa-error', role: 'alert', style: { margin: 0 } }, error),
					accounts.length === 0 ? h('p', { className: 'pa-hint', style: { margin: '4px 0' } }, native ? '暂无登录账号' : '暂无账号') : null,
					h('div', { className: 'ps-accountsDialog' }, accounts.map((account, accountIndex) => {
						const isActive = account === active
						const ready = credentialConfigured(state.credentials, account.ref)
						return h('div', { key: `${account.ref}:${accountIndex}`, className: 'ps-accountRow' },
							h('div', { className: 'ps-accountIdentity' },
								h('span', { className: 'ps-accountName' }, account.label || account.ref),
								isActive ? h('span', { className: 'ps-tag ps-ok' }, '当前') : null,
								ready ? null : h('span', { className: 'ps-tag' }, native ? '未登录' : '缺少密钥')),
							h('div', { className: 'ps-rowActions' },
								!isActive ? h('button', { type: 'button', className: 'ps-textBtn accent', disabled: busy, onClick: () => void activate(account, accountIndex) }, '设为当前') : null,
								native
									? h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, onClick: () => openNext({ kind: 'oauth-account', providerIndex, provider, account, accountIndex }) }, ready ? '重新登录' : '登录')
									: h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, onClick: () => openNext({ kind: 'account-edit', providerIndex, provider, accountIndex, account }) }, '编辑'),
								h('button', { type: 'button', className: 'ps-textBtn', disabled: busy, onClick: () => openNext({ kind: 'account-delete', providerIndex, provider, accountIndex, account }) }, '移除')))
					}))))
		}

		/** Percentage-only compaction editor; dirty drafts stay local until Save. */
		function CompactionCard({ t, state, controller, operations, disabled, onSaved }) {
			const accepted = normalizeCompaction(state.compaction)
			const acceptedKey = JSON.stringify({ thresholdPercent: accepted.thresholdPercent, providerOverrides: accepted.providerOverrides, agentProviderOverrideEnabled: accepted.agentProviderOverrideEnabled, agentProviderOverrides: accepted.agentProviderOverrides })
			const [percent, setPercent] = React.useState(accepted.thresholdPercent)
			const [providerRows, setProviderRows] = React.useState(() => compactionProviderUiRows(accepted))
			const [agentRows, setAgentRows] = React.useState(() => compactionAgentUiRows(accepted))
			const [saving, setSaving] = React.useState(false)
			const [error, setError] = React.useState(null)
			React.useEffect(() => {
				setPercent(accepted.thresholdPercent)
				setProviderRows(compactionProviderUiRows(accepted))
				setAgentRows(compactionAgentUiRows(accepted))
				setError(null)
			}, [acceptedKey])
			const validation = validateCompactionDraft(t, percent, providerRows, agentRows)
			const draft = validation.draft === undefined ? undefined : { ...validation.draft }
			const dirty = draft === undefined || JSON.stringify(draft) !== acceptedKey
			const isDefault = accepted.thresholdPercent === COMPACTION_DEFAULTS.thresholdPercent
				&& accepted.providerOverrides.length === 0 && accepted.agentProviderOverrideEnabled.length === 0 && accepted.agentProviderOverrides.length === 0
			const unavailable = disabled || saving
			const canSave = !unavailable && draft !== undefined && dirty
			const percentValue = (value) => copy(t('compactionPercentValue'), { n: value })
			const save = async (target) => {
				if (saving) return
				setSaving(true)
				setError(null)
				const result = await operations.setCompaction(target)
				setSaving(false)
				if (result.kind === 'ok') {
					setPercent(target.thresholdPercent)
					setProviderRows(compactionProviderUiRows(target))
					setAgentRows(compactionAgentUiRows(target))
					onSaved()
					return
				}
				if (result.kind === 'conflict') {
					setError(t('conflict'))
					void controller.load()
					return
				}
				setError(result.kind === 'invalid' ? t(result.key ?? 'compactionInvalid') : result.message ?? '')
			}
			const reset = () => {
				if (!isDefault) {
					void save({ thresholdPercent: COMPACTION_DEFAULTS.thresholdPercent, providerOverrides: [], agentProviderOverrideEnabled: [], agentProviderOverrides: [] })
					return
				}
				setPercent(COMPACTION_DEFAULTS.thresholdPercent)
				setProviderRows([])
				setAgentRows(compactionAgentUiRows(COMPACTION_DEFAULTS))
				setError(null)
			}
			const updateProvider = (provider, value) => {
				setProviderRows((current) => current.map((row) => row.provider === provider ? { ...row, percentText: value } : row))
				setError(null)
			}
			const toggleProvider = (provider, enabled) => {
				setProviderRows((current) => {
					if (!enabled) return current.filter((row) => row.provider !== provider)
					if (current.some((row) => row.provider === provider)) return current
					return [...current, { provider, percentText: String(positiveCompactionPercent(percent) ?? accepted.thresholdPercent) }]
				})
				setError(null)
			}
			const updateAgent = (provider, value) => {
				setAgentRows((current) => current.map((row) => row.provider === provider ? { ...row, percentText: value } : row))
				setError(null)
			}
			const toggleAgent = (provider, enabled) => {
				setAgentRows((current) => current.map((row) => row.provider === provider
					? { ...row, enabled, percentText: String(positiveCompactionPercent(percent) ?? accepted.thresholdPercent) }
					: row))
				setError(null)
			}
			const toggleAgentOverride = (provider, override) => {
				setAgentRows((current) => current.map((row) => row.provider === provider ? { ...row, override } : row))
				setError(null)
			}
			const catalog = Array.isArray(state.modelCatalog) ? state.modelCatalog : []
			const availableProviders = []
			const seenProviders = new Set()
			for (const group of catalog) {
				const id = typeof group?.id === 'string' ? group.id.trim() : ''
				if (!id || isAgentRouteProvider(id) || seenProviders.has(id)) continue
				seenProviders.add(id)
				availableProviders.push({ id, name: typeof group.name === 'string' && group.name.length > 0 ? group.name : id })
			}
			for (const row of providerRows) {
				if (!row.provider || seenProviders.has(row.provider)) continue
				seenProviders.add(row.provider)
				availableProviders.push({ id: row.provider, name: row.provider })
			}
			const titleId = 'pa-compaction-title'
			return h('section', { className: 'pa-compactionCard', 'aria-labelledby': titleId },
				h('p', { className: 'pa-cardTitle', id: titleId }, t('compactionTitle')),
				h('p', { className: 'pa-hint' }, t('compactionHint')),
				h('div', { className: 'pa-field' },
					h('label', { htmlFor: 'pa-compaction-percent', className: 'pa-hint' }, t('compactionPercent')),
					h('div', { className: 'pa-compactionPercent' },
						h('input', { id: 'pa-compaction-percent', type: 'range', min: 1, max: 100, step: 1, value: percent, disabled: unavailable, 'aria-label': t('compactionPercent'), 'aria-valuetext': percentValue(percent), onChange: (event) => { setPercent(Number(event.target.value)); setError(null) } }),
						h('output', { htmlFor: 'pa-compaction-percent' }, percentValue(percent))),
					h('p', { className: 'pa-hint' }, t('compactionPercentHint'))),
				h('div', { className: 'pa-compactionOverrides pa-providerCompaction' },
					h('p', { className: 'pa-cardTitle' }, t('compactionProviderOverrides')),
					h('p', { className: 'pa-hint' }, t('compactionProviderOverridesHint')),
					state.modelCatalogError === null || state.modelCatalogError === undefined
						? null
						: h('p', { className: 'pa-error', role: 'alert' }, copy(t('compactionCatalogFailed'), { message: state.modelCatalogError })),
					h('div', { className: 'pa-compactionRows' },
						availableProviders.length === 0 ? h('p', { className: 'pa-hint' }, t('compactionCatalogEmpty')) : null,
						availableProviders.map((provider) => {
							const draftRow = providerRows.find((row) => row.provider === provider.id)
							const enabled = draftRow !== undefined
							const checked = enabled ? validation.checkedProviders[providerRows.findIndex((row) => row.provider === provider.id)] : undefined
							const invalid = enabled && checked?.thresholdPercent === undefined
							const label = copy(t('compactionProviderPercentLabel'), { provider: provider.name })
							return h('div', { className: 'pa-compactionRow pa-agentCompactionRow', role: 'group', 'aria-label': provider.name, 'data-model-provider-id': provider.id, key: provider.id },
								h('div', { className: 'pa-agentCompactionHead' },
									h('span', { className: 'pa-cardTitle' }, provider.name),
									h(Switch, { checked: enabled, disabled: unavailable, label: copy(t('compactionProviderUse'), { provider: provider.name }), onChange: (next) => toggleProvider(provider.id, next) })),
								enabled
									? h('label', { className: 'pa-field' },
										h('span', { className: 'pa-hint' }, label),
										h(DshInput, {
											id: `pa-provider-percent-${provider.id}`, className: 'pa-compactionNumberInput',
											type: 'text', inputMode: 'numeric', pattern: '[0-9]*', value: draftRow.percentText, disabled: unavailable,
											'aria-label': label, 'aria-invalid': invalid ? 'true' : 'false',
											onChange: (event) => updateProvider(provider.id, event.target.value),
										}),
										h('p', { className: 'pa-hint' }, t('compactionProviderPercentHint')))
									: h('p', { className: 'pa-hint' }, copy(t('compactionProviderInherit'), { value: `${accepted.thresholdPercent}%` })),
								invalid ? h('p', { className: 'pa-error pa-compactionRowError', role: 'alert' }, checked.rowErrors.join(' ')) : null)
						}),
						agentRows.map((row, index) => {
							const definition = EXTERNAL_AGENT_COMPACTION.find((item) => item.id === row.provider)
							const checked = validation.checkedAgents[index]
							const label = t(definition.labelKey)
							const invalid = row.enabled && checked.thresholdPercent === undefined
							const inputLabel = copy(t('compactionProviderPercentLabel'), { provider: label })
							return h('div', { className: 'pa-compactionRow pa-agentCompactionRow', role: 'group', 'aria-label': label, 'data-provider-id': row.provider, 'data-override-mode': row.override ? 'dsh-threshold' : 'vendor-default', key: row.provider },
								h('div', { className: 'pa-agentCompactionHead' },
									h('span', { className: 'pa-cardTitle' }, label),
									h(Switch, { checked: row.override, disabled: unavailable, label: copy(t('compactionAgentOverrideUse'), { provider: label }), onChange: (next) => toggleAgentOverride(row.provider, next) })),
								row.override
									? h('div', { className: 'pa-agentCompactionDetail' },
										h('div', { className: 'pa-agentCompactionHead' },
											h('span', { className: 'pa-hint' }, copy(t('compactionAgentProviderUse'), { provider: label })),
											h(Switch, { checked: row.enabled, disabled: unavailable, label: copy(t('compactionProviderUse'), { provider: label }), onChange: (next) => toggleAgent(row.provider, next) })),
										row.enabled
											? h('label', { className: 'pa-field' },
												h('span', { className: 'pa-hint' }, inputLabel),
												h(DshInput, {
													id: `pa-agent-percent-${row.provider}`, className: 'pa-compactionNumberInput',
													type: 'text', inputMode: 'numeric', pattern: '[0-9]*', value: row.percentText, disabled: unavailable,
													'aria-label': inputLabel, 'aria-invalid': invalid ? 'true' : 'false',
													onChange: (event) => updateAgent(row.provider, event.target.value),
												}),
												h('p', { className: 'pa-hint' }, t('compactionProviderPercentHint')))
											: h('p', { className: 'pa-hint' }, copy(t('compactionProviderInherit'), { value: `${accepted.thresholdPercent}%` })),
										h('p', { className: 'pa-hint' }, t('compactionAgentOverrideTiming')))
									: h('p', { className: 'pa-hint' }, copy(t('compactionAgentVendorDefault'), { provider: label })),
								invalid ? h('p', { className: 'pa-error pa-compactionRowError', role: 'alert' }, checked.rowErrors.join(' ')) : null)
						}))),
				validation.errors.length === 0 ? null : h('div', { className: 'pa-compactionErrors' }, validation.errors.map((message) => h('p', { className: 'pa-error', role: 'alert', key: message }, message))),
				error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, error),
				h('div', { className: 'pa-compactionFooter' },
					h(DshButton, { type: 'button', variant: 'primary', disabled: !canSave, onClick: () => { if (draft !== undefined) void save(draft) } }, t(saving ? 'compactionSaving' : 'compactionSave')),
					h(DshButton, { type: 'button', variant: 'outline', disabled: unavailable || (isDefault && !dirty), onClick: reset }, t('compactionReset')),
					!unavailable && dirty && validation.valid ? h('span', { className: 'pa-compactionMuted', role: 'status' }, t('compactionUnsaved')) : null))
		}

		/** The settings page itself. */
		function ProviderAccountsSection(props) {
			const { t, controller, operations, usage } = props
			const state = useSnapshot(controller)
			// The same ledger the quota pill reads: one row per account, so the settings
			// page and the header never disagree about what an account has used.
			const usageState = useSnapshot(usage)
			const usageData = usageState?.data ?? null
			const [notice, setNotice] = React.useState(null)
			const [dialog, setDialog] = React.useState(null)
			const [tests, setTests] = React.useState({})
			const [providerFilter, setProviderFilter] = React.useState('all')
			const [importing, setImporting] = React.useState(false)
			const [importError, setImportError] = React.useState(null)
			const [savingFailover, setSavingFailover] = React.useState(false)
			/** The account whose activation write is in flight, if any. */
			const [activating, setActivating] = React.useState(undefined)
			// Native Grok Build sign-in state.
			const [grok, setGrok] = React.useState({ status: 'idle' })
			const [grokDevice, setGrokDevice] = React.useState(null)
			const [grokBusy, setGrokBusy] = React.useState(false)
			const [grokProbe, setGrokProbe] = React.useState(null)
			const grokPollRef = React.useRef(null)
			const loadGrok = React.useCallback(async () => {
				const next = { status: 'unavailable' }
				setGrok(next)
				return next
			}, [])
			React.useEffect(() => {
				void loadGrok()
				return () => {
					if (grokPollRef.current !== null) clearInterval(grokPollRef.current)
				}
			}, [loadGrok])
			// Early sign-ins could persist the localized fallback before the token
			// email was read. Once the status confirms the identity, repair only
			// that placeholder; a custom account label remains untouched.
			React.useEffect(() => {
				if (grok.status !== 'signedIn') return undefined
				const label = typeof grok.email === 'string' && grok.email.length > 0 ? grok.email : grok.displayLabel
				if (typeof label !== 'string' || label.length === 0) return undefined
				const providers = state.providers ?? []
				const providerIndex = providers.findIndex((provider) => provider.id === GROK_PROVIDER)
				if (providerIndex < 0) return undefined
				const provider = providers[providerIndex]
				const accountIndex = provider.accounts.findIndex((account) => account.ref === GROK_REF)
				if (accountIndex < 0) return undefined
				const account = provider.accounts[accountIndex]
				const placeholder = account.label.length === 0 || account.label === GROK_REF || account.label === 'Grok Build'
					|| /^Grok Build(?: 账号| account| · [0-9a-f]{8})$/i.test(account.label)
				if (!placeholder) return undefined
				let cancelled = false
				void operations.updateAccount({ providerIndex, accountIndex, provider, account, label, key: '' }).then((result) => {
					if (!cancelled && result?.kind === 'ok') return controller.load()
					return undefined
				}).catch(() => {})
				return () => { cancelled = true }
			}, [grok.status, grok.email, grok.displayLabel, state.providers, operations, controller])
			const stopGrokPolling = () => {
				if (grokPollRef.current !== null) clearInterval(grokPollRef.current)
				grokPollRef.current = null
			}
			const finishGrokLogin = async () => {
				stopGrokPolling()
				setGrokDevice(null)
				setGrokBusy(false)
				const status = await loadGrok()
				const email = status.status === 'signedIn' && typeof status.email === 'string' && status.email.length > 0 ? status.email : undefined
				// Link the verified OAuth bundle even when the provider card already exists
				// with no account (for example after its last account was removed).
				const providers = state.providers ?? []
				const providerIndex = providers.findIndex((provider) => provider.id === GROK_PROVIDER)
				const linked = providerIndex >= 0 && (providers[providerIndex].accounts ?? []).some((account) => account.ref === GROK_REF)
				if (!linked) {
					await operations.ensureGrokProvider({ index: providerIndex >= 0 ? providerIndex : providers.length, label: email ?? status.displayLabel ?? t('grokAccount') })
					await controller.load()
				}
			}
			const startGrokLogin = async () => {
				if (grokBusy) return
				setGrokBusy(true)
				setGrok({ status: 'starting' })
				try {
					const response = await fetch(GROK_URL + '/start', { method: 'POST', credentials: 'same-origin' })
					const body = await response.json()
					if (body === null || typeof body !== 'object' || body.ok !== true) {
						setGrok({ status: 'failed', message: body?.error ?? t('grokLoginFailed') })
						setGrokBusy(false)
						return
					}
					const device = body.device
					setGrokDevice(device)
					setGrok({ status: 'waiting' })
					const deadline = Date.now() + (device.expiresInMs ?? 600000)
					grokPollRef.current = setInterval(async () => {
						if (Date.now() > deadline) {
							stopGrokPolling()
							setGrok({ status: 'failed', message: t('grokCodeExpired') })
							setGrokBusy(false)
							return
						}
						try {
							const poll = await fetch(GROK_URL + '/poll', {
								method: 'POST',
								credentials: 'same-origin',
								headers: { 'content-type': 'application/json' },
								body: JSON.stringify({ deviceCode: device.deviceCode }),
							})
							const result = await poll.json()
							if (result?.status === 'duplicate' || result?.duplicate === true) {
								stopGrokPolling()
								setGrok({ status: 'failed', message: result.message ?? result.error ?? t('grokLoginFailed') })
								setGrokDevice(null)
								setGrokBusy(false)
								return
							}
							if (result?.status === 'ok') {
								await finishGrokLogin()
								return
							}
							if (result?.status === 'denied' || result?.status === 'failed' || result?.ok === false) {
								stopGrokPolling()
								setGrok({ status: 'failed', message: result.message ?? result.error ?? t('grokLoginFailed') })
								setGrokDevice(null)
								setGrokBusy(false)
							}
						} catch {
							// A transient poll failure is retried on the next tick.
						}
					}, Math.max(2000, device.intervalMs ?? 5000))
				} catch (error) {
					setGrok({ status: 'failed', message: messageOf(error) })
					setGrokBusy(false)
				}
			}
			/** Run the Grok probe and record it under the same key shape the key test uses. */
			const runGrokProbeFor = async (key, ref) => {
				setTests((previous) => ({ ...previous, [key]: { status: 'running', message: t('grokProbing') } }))
				try {
					const response = await fetch(GROK_URL + '/probe', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(ref === undefined ? {} : { ref }),
					})
					const body = await response.json()
					const probe = body?.probe
					const message = probe?.ok === true
						? copy(t('grokProbeOk'), { model: probe.model, count: probe.models, sample: probe.sample.length > 0 ? probe.sample : '—' })
						: copy(t('grokProbeFailed'), { stage: probe?.stage ?? 'http', error: probe?.error ?? body?.error ?? '' })
					setTests((previous) => ({ ...previous, [key]: { status: probe?.ok === true ? 'ok' : 'error', message } }))
				} catch (error) {
					setTests((previous) => ({ ...previous, [key]: { status: 'error', message: messageOf(error) } }))
				}
			}
			const runGrokProbe = async () => {
				setGrokProbe({ status: 'running' })
				try {
					const response = await fetch(GROK_URL + '/probe', { method: 'POST', credentials: 'same-origin' })
					const body = await response.json()
					const probe = body?.probe
					if (probe?.ok === true) {
						setGrokProbe({ status: 'ok', text: copy(t('grokProbeOk'), { model: probe.model, count: probe.models, sample: probe.sample.length > 0 ? probe.sample : '—' }) })
					} else {
						setGrokProbe({ status: 'error', text: copy(t('grokProbeFailed'), { stage: probe?.stage ?? 'http', error: probe?.error ?? body?.error ?? '' }) })
					}
				} catch (error) {
					setGrokProbe({ status: 'error', text: messageOf(error) })
				}
			}
			const logoutGrok = async () => {
				if (grokBusy) return
				setGrokBusy(true)
				try {
					await fetch(GROK_URL + '/logout', { method: 'POST', credentials: 'same-origin' })
				} catch {
					// Signing out locally is best effort.
				}
				setGrokBusy(false)
				await loadGrok()
			}
			// Native ChatGPT subscription sign-in state and actions.
			const [chatgpt, setChatgpt] = React.useState({ status: 'idle' })
			const [chatgptDevice, setChatgptDevice] = React.useState(null)
			const [chatgptBusy, setChatgptBusy] = React.useState(false)
			const chatgptPollRef = React.useRef(null)
			const stopChatGptPolling = () => {
				if (chatgptPollRef.current !== null) clearInterval(chatgptPollRef.current)
				chatgptPollRef.current = null
			}
			const loadChatGpt = React.useCallback(async () => {
				try {
					const response = await fetch(CHATGPT_URL + '/status', { credentials: 'same-origin' })
					const body = await response.json()
					const next = body !== null && typeof body === 'object' && body.signedIn === true
						? {
							status: 'signedIn',
							email: body.email,
							userId: body.userId,
							displayLabel: chatgptIdentityLabel(body.email, body.userId) ?? body.displayLabel,
							plan: body.plan,
							expiresAt: body.expiresAt,
						}
						: { status: 'signedOut' }
					setChatgpt(next)
					return next
				} catch {
					const next = { status: 'unavailable' }
					setChatgpt(next)
					return next
				}
			}, [])
			React.useEffect(() => {
				void loadChatGpt()
				return () => {
					if (chatgptPollRef.current !== null) clearInterval(chatgptPollRef.current)
				}
			}, [loadChatGpt])
			const finishChatGptLogin = async () => {
				stopChatGptPolling()
				setChatgptDevice(null)
				setChatgptBusy(false)
				const status = await loadChatGpt()
				const email = status.status === 'signedIn' && typeof status.email === 'string' && status.email.length > 0 ? status.email : undefined
				const providers = state.providers ?? []
				const providerIndex = providers.findIndex((provider) => provider.id === CHATGPT_PROVIDER)
				const linked = providerIndex >= 0 && (providers[providerIndex].accounts ?? []).some((account) => account.ref === CHATGPT_REF)
				if (status.status === 'signedIn' && !linked) {
					await operations.ensureChatGptProvider({ index: providerIndex >= 0 ? providerIndex : providers.length, label: email ?? status.displayLabel ?? t('chatgptAccount') })
					await controller.load()
				}
			}
			const startChatGptLogin = async () => {
				if (chatgptBusy) return
				setChatgptBusy(true)
				setChatgpt({ status: 'starting' })
				try {
					const response = await fetch(CHATGPT_URL + '/start', { method: 'POST', credentials: 'same-origin' })
					const body = await response.json()
					if (body === null || typeof body !== 'object' || body.ok !== true) {
						setChatgpt({ status: 'failed', message: body?.error ?? t('chatgptLoginFailed') })
						setChatgptBusy(false)
						return
					}
					const device = body.device
					setChatgptDevice(device)
					setChatgpt({ status: 'waiting' })
					const deadline = Date.now() + (device.expiresInMs ?? 900000)
					chatgptPollRef.current = setInterval(async () => {
						if (Date.now() > deadline) {
							stopChatGptPolling()
							setChatgpt({ status: 'failed', message: t('grokCodeExpired') })
							setChatgptBusy(false)
							return
						}
						try {
							const poll = await fetch(CHATGPT_URL + '/poll', {
								method: 'POST',
								credentials: 'same-origin',
								headers: { 'content-type': 'application/json' },
								body: JSON.stringify({ deviceCode: device.deviceCode }),
							})
							const result = await poll.json()
							if (result?.status === 'duplicate' || result?.duplicate === true) {
								stopChatGptPolling()
								setChatgpt({ status: 'failed', message: result.message ?? result.error ?? t('chatgptLoginFailed') })
								setChatgptDevice(null)
								setChatgptBusy(false)
								return
							}
							if (result?.status === 'ok') {
								await finishChatGptLogin()
								return
							}
							if (result?.status === 'denied' || result?.status === 'failed' || result?.ok === false) {
								stopChatGptPolling()
								setChatgpt({ status: 'failed', message: result.message ?? result.error ?? t('chatgptLoginFailed') })
								setChatgptDevice(null)
								setChatgptBusy(false)
							}
						} catch {
							// A transient poll failure is retried on the next tick.
						}
					}, Math.max(2000, device.intervalMs ?? 5000))
				} catch (error) {
					setChatgpt({ status: 'failed', message: messageOf(error) })
					setChatgptBusy(false)
				}
			}
			const runChatGptProbeFor = async (key, ref) => {
				setTests((previous) => ({ ...previous, [key]: { status: 'running', message: t('grokProbing') } }))
				try {
					const response = await fetch(CHATGPT_URL + '/probe', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(ref === undefined ? {} : { ref }),
					})
					const body = await response.json()
					const probe = body?.probe
					const message = probe?.ok === true
						? copy(t('grokProbeOk'), { model: probe.model, count: probe.models, sample: probe.sample.length > 0 ? probe.sample : '—' })
						: copy(t('grokProbeFailed'), { stage: probe?.stage ?? 'http', error: probe?.error ?? body?.error ?? '' })
					setTests((previous) => ({ ...previous, [key]: { status: probe?.ok === true ? 'ok' : 'error', message } }))
				} catch (error) {
					setTests((previous) => ({ ...previous, [key]: { status: 'error', message: messageOf(error) } }))
				}
			}
			const logoutChatGpt = async () => {
				if (chatgptBusy) return
				setChatgptBusy(true)
				try { await fetch(CHATGPT_URL + '/logout', { method: 'POST', credentials: 'same-origin' }) } catch { /* local sign-out is best effort */ }
				setChatgptBusy(false)
				await loadChatGpt()
			}
			const [gemini, setGemini] = React.useState({ status: 'idle' })
			const loadGemini = React.useCallback(async () => {
				try {
					const response = await fetch(GEMINI_URL + '/status', { credentials: 'same-origin' })
					const body = await response.json()
					const next = body !== null && typeof body === 'object' && body.signedIn === true
						? {
							status: 'signedIn',
							email: body.email,
							userId: body.userId,
							displayLabel: geminiIdentityLabel(body.email, body.userId) ?? body.displayLabel,
							plan: body.plan,
							expiresAt: body.expiresAt,
						}
						: { status: 'signedOut' }
					setGemini(next)
					return next
				} catch {
					const next = { status: 'unavailable' }
					setGemini(next)
					return next
				}
			}, [])
			React.useEffect(() => { void loadGemini() }, [loadGemini])
			const runGeminiProbeFor = async (key, ref) => {
				setTests((previous) => ({ ...previous, [key]: { status: 'running', message: t('grokProbing') } }))
				try {
					const response = await fetch(GEMINI_URL + '/probe', {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(ref === undefined ? {} : { ref }),
					})
					const body = await response.json()
					const probe = body?.probe
					const message = probe?.ok === true
						? copy(t('grokProbeOk'), { model: probe.model, count: probe.models, sample: probe.sample.length > 0 ? probe.sample : '—' })
						: copy(t('grokProbeFailed'), { stage: probe?.stage ?? 'http', error: probe?.error ?? body?.error ?? '' })
					setTests((previous) => ({ ...previous, [key]: { status: probe?.ok === true ? 'ok' : 'error', message } }))
				} catch (error) {
					setTests((previous) => ({ ...previous, [key]: { status: 'error', message: messageOf(error) } }))
				}
			}
			React.useEffect(() => {
				controller.markOpened()
				return () => controller.markClosed()
			}, [controller])
			React.useEffect(() => {
				if (usage === undefined) return undefined
				usage.markOpened()
				const timer = setInterval(() => {
					if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
					if (!usage.shouldPoll()) return
					void usage.load({ silent: true })
				}, 30_000)
				return () => clearInterval(timer)
			}, [usage])
			const announce = (kind, text) => setNotice({ kind, text })
		const saved = (message) => {
			setDialog(null)
			announce('success', message ?? t('saved'))
			void controller.load()
			notifyAccountsChanged()
			void usage?.load({ silent: true })
			void loadChatGpt()
			void loadGemini()
		}
			const openDialog = (request) => {
				setNotice(null)
				setDialog(request)
			}
			const runTest = async (key, request, suffix) => {
				setTests((previous) => ({ ...previous, [key]: { status: 'running', message: t('testing') } }))
				// A catalogue-backed route answers discovery without any network call, so it
				// cannot vouch for the key. Ask the Host to verify the credential first.
				const probe = await operations.testKey({ providerId: request.provider, ref: request.ref })
				if (probe.kind === 'invalid') {
					setTests((previous) => ({ ...previous, [key]: { status: 'error', message: probe.message } }))
					return
				}
				const result = await operations.discover(request)
				if (result.kind === 'found') {
					const verified = probe.kind === 'valid'
					const message = (verified
						? copy(t('testKeyOk'), { count: result.models.length })
						: copy(t('testOk'), { count: result.models.length }) + ' ' + t('testUnverified')) + (suffix === undefined ? '' : ` ${suffix}`)
					setTests((previous) => ({ ...previous, [key]: { status: 'ok', message } }))
					return
				}
				setTests((previous) => ({ ...previous, [key]: { status: 'error', message: result.message ?? t('testFailedLoad') } }))
			}
			const onAction = async (request) => {
				if (request.kind === 'activate') {
					if (activating !== undefined) return
					setActivating(`${request.providerIndex}:${request.accountIndex}`)
					setNotice(null)
					const result = await operations.activateAccount({ providerIndex: request.providerIndex, provider: request.provider, account: request.account })
					setActivating(undefined)
				if (result.kind === 'ok') {
					announce('success', copy(t('switchedTo'), { account: request.account.label }))
					void controller.load()
					notifyAccountsChanged()
					void usage?.load({ silent: true })
					void loadChatGpt()
					void loadGemini()
					return
				}
					announce('error', result.kind === 'conflict' ? t('conflict') : result.message ?? '')
					if (result.kind === 'conflict') void controller.load()
					return
				}
				openDialog(request)
			}
			const toggleFailover = async (enabled) => {
				if (savingFailover) return
				setSavingFailover(true)
				setNotice(null)
				const result = await operations.setFailover({ enabled })
				setSavingFailover(false)
				if (result.kind === 'ok') {
					announce('success', t('failoverSaved'))
					void controller.load()
					return
				}
				announce('error', result.kind === 'conflict' ? t('conflict') : result.message ?? '')
				if (result.kind === 'conflict') void controller.load()
			}
			const importDetected = async () => {
				if (importing) return
				setImporting(true)
				setImportError(null)
				const entries = Object.entries(state.routes ?? {}).map(([id, route]) => ({ id, route }))
				const result = await operations.importRoutes({ entries, accountLabel: t('importAccountLabel') })
				setImporting(false)
				if (result.kind === 'ok') {
					announce('success', copy(t('importDone'), { count: entries.length }))
					void controller.load()
					return
				}
				if (result.kind === 'conflict') {
					setImportError(t('conflict'))
					void controller.load()
					return
				}
				setImportError(result.key === undefined ? result.message ?? '' : t(result.key))
			}
			const header = h('div', { className: 'ps-top' },
				h('h2', { className: 'ps-title' }, '提供商'))
			let body
			if (state.status === 'error') {
				body = h('div', { className: 'pa-emptyCard' },
					h('p', { className: 'pa-cardTitle' }, t('loadFailed')),
					state.missing ? h('p', { className: 'pa-hint' }, t('namespaceMissing')) : null,
					h('p', { className: 'pa-error', role: 'alert' }, state.error ?? ''),
					h('div', { className: 'pa-cardActions' },
						h('button', { type: 'button', className: 'pa-btnSecondary', onClick: () => { void controller.load() } }, t('retry'))))
			} else if (state.status !== 'ready') {
				body = h('p', { className: 'pa-hint' }, t('loading'))
			} else {
				const readOnly = state.writable !== true
				const disabled = readOnly
				const modelEntries = state.providers
					.map((provider, providerIndex) => ({ provider, providerIndex }))
					.filter(({ provider }) => !['grok-build', 'antigravity-acp', 'gemini-oauth'].includes(provider.id))
					.sort((a, b) => compareProviderNames(a.provider, b.provider))
				const visibleModels = providerFilter === 'agent' ? [] : modelEntries
				const filterButton = (value, label) => h('button', {
					key: value,
					type: 'button',
					role: 'tab',
					'aria-selected': providerFilter === value,
					onClick: () => setProviderFilter(value),
				}, label)
				const modelRows = visibleModels.map(({ provider, providerIndex }) => {
					const route = state.routes?.[provider.id]
					const activeRef = asString(route?.apiKeyEnv)
					const active = provider.accounts.find(account => account.ref === activeRef) ?? provider.accounts[0]
					const native = isNativeProvider(provider.id)
					const anyConfigured = provider.accounts.some(account => credentialConfigured(state.credentials, account.ref))
					const customDraft = !native && provider.catalog === false
					const modelCount = Array.isArray(provider.models) ? provider.models.length : 0
					const enabled = anyConfigured && (!customDraft || (modelCount > 0 && route !== undefined))
					const addAccount = () => {
						if (native) openDialog({ kind: 'oauth-account', providerIndex, provider })
						else onAction({ kind: 'account-add', providerIndex, provider })
					}
					return h('div', { key: `${provider.id}:${providerIndex}`, className: 'ps-row', 'data-provider-id': provider.id },
						h('div', { className: 'ps-identity' },
							h(ProviderMark, { id: provider.id, name: displayProviderName(provider) }),
							h('span', { className: 'ps-name' }, displayProviderName(provider)),
							h('span', { className: 'ps-tag' }, customDraft && modelCount === 0 ? '待填模型' : '模型'),
							enabled ? h('span', { className: 'ps-tag ps-ok' }, '已启用') : null,
							customDraft ? h('span', { className: 'ps-count' }, `${modelCount} 个模型`) : null,
							h('span', { className: 'ps-count' }, `${provider.accounts.length} 个账号`),
							customDraft && modelCount === 0 ? h('span', { className: 'ps-count' }, '密钥已保存，未启用路由') : null),
						h('div', { className: 'ps-rowActions' },
							h('button', {
								type: 'button',
								className: 'ps-textBtn accent',
								disabled,
								'data-edit-provider': provider.id,
								...(customDraft ? { 'data-edit-provider-models': 'true' } : {}),
								onClick: () => openDialog({ kind: 'provider-edit', providerIndex, provider }),
							}, t('editProviderAction')),
							h('button', { type: 'button', className: 'ps-textBtn accent', disabled, onClick: () => openDialog({ kind: 'provider-accounts', providerIndex, provider }) }, '管理账号')))
				})
				const redesignedBody = h(React.Fragment, null,
					readOnly ? h('p', { className: 'pa-notice' }, t('readOnly')) : null,
					state.error === null ? null : h('p', { className: 'pa-error', role: 'alert' }, state.error),
					notice === null ? null : h('p', { role: notice.kind === 'success' ? 'status' : 'alert', className: notice.kind === 'success' ? 'pa-savedNotice' : 'pa-error', 'aria-live': 'polite' }, notice.text),
					h('div', { className: 'ps-surface' },
						h('div', { className: 'ps-toolbar' },
							h('div', { className: 'ps-seg', role: 'tablist', 'aria-label': '提供商类型' },
								filterButton('all', '全部'), filterButton('model', '模型'), filterButton('agent', '智能体')),
							h('span', { className: 'ps-count' }, providerFilter === 'agent' ? '智能体' : providerFilter === 'model' ? `${modelRows.length} 个模型` : `${modelRows.length} 个模型`)),
						providerFilter !== 'agent' ? h('div', { key: 'models' },
							h('div', { className: 'ps-label' }, '模型'),
							modelRows.length === 0 ? h('div', { className: 'ps-rows ps-empty' }, '还没有模型提供商') : h('div', { className: 'ps-rows' }, modelRows)) : null,
						providerFilter !== 'model' ? h('div', { key: 'agents' },
							h('div', { className: 'ps-label' }, '智能体'),
							h('div', { className: 'ps-rows' }, [
								h(AgentProvidersCard, { key: 'grok', t, embedded: true, manage: false }),
								h(GoogleAiPlanCard, { key: 'google-ai-plan', t, operations }),
								h(ExternalAgentProvidersList, { key: 'external-agents', t }),
							])) : null),
					dialog?.kind === 'provider-add'
						? renderDialog()
						: dialog === null
							? h('div', { key: 'add-block', className: 'pah-addBlock' },
								h('button', {
									type: 'button',
									className: 'pah-addTrigger',
									'data-add-provider-trigger': 'true',
									disabled: state.writable !== true,
									onClick: () => openDialog({ kind: 'provider-add' }),
								}, `＋ ${t('addProvider')}`))
							: null,
					h('details', { className: 'ps-advanced' },
						h('summary', null, '高级设置'),
						h(FailoverCard, { t, state, disabled, busy: savingFailover, onToggle: toggleFailover }),
						h(CompactionCard, { t, state, controller, operations, disabled: readOnly, onSaved: () => saved(t('compactionSaved')) })),
					dialog === null || dialog.kind === 'provider-add' ? null : renderDialog())
				return h('div', { className: 'pa-section', 'data-provider-hub': 'redesigned' }, header, redesignedBody)
			}
			/** Render whichever dialog is open; each owns its own draft and busy state. */
			function renderDialog() {
				const request = dialog
				if (request === null) return null
				const shared = { t, state, operations, controller, request, onClose: () => setDialog(null), onSaved: saved }
				if (request.kind === 'account-add' || request.kind === 'account-edit') return h(AccountDialog, { key: 'account', ...shared })
				if (request.kind === 'oauth-account') {
					const target = state.providers?.[request.providerIndex]
					if (target?.id === GEMINI_PROVIDER) return h(GeminiAccountDialog, { key: 'gemini-account', ...shared })
					return h(OAuthAccountDialog, { key: 'oauth-account', ...shared })
				}
			if (request.kind === 'account-delete') return h(DeleteAccountDialog, { key: 'account-delete', t, state, operations, controller, request, onClose: shared.onClose, onSaved: saved })
				if (request.kind === 'provider-accounts') return h(ModelAccountsDialog, { key: 'provider-accounts', ...shared, onNext: (next) => setDialog(next) })
				if (request.kind === 'provider-add') return h(AddProviderDialog, { key: 'provider-add', ...shared })
				if (request.kind === 'provider-edit' || request.kind === 'provider-models') return h(EditProviderDialog, { key: 'provider-edit', ...shared, onNext: (next) => setDialog(next) })
				return h(DeleteProviderDialog, { key: 'provider-delete', t, operations, controller, request, onClose: shared.onClose, onSaved: saved })
			}

		}
		//#endregion

		//#region usage panel section
		/** Refresh glyph shared by the balance action and retry control. */
		function RefreshGlyph() {
			return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true' },
				h('path', {
					d: 'M13 8a5 5 0 1 1-1.46-3.54M13 2.8v3.2H9.8',
					fill: 'none',
					stroke: 'currentColor',
					strokeWidth: 1.3,
					strokeLinecap: 'round',
					strokeLinejoin: 'round',
				}))
		}

		/** Known provider monograms and brand hues; unknown providers derive both from their id. */
/**
 * Official provider marks fetched from Iconify Logos (the SVG Logos collection),
 * with Groq from groq.com/favicon.svg, OpenCode from opencode.ai/brand, WorkBuddy
 * from thesvg.org, and Huawei/NVIDIA from Simple Icons. Inline vectors keep the
 * standalone client offline and theme-safe; monogram fallback covers custom ids.
 */
const PROVIDER_LOGOS = {
	'opencode-go': '<svg viewBox="0 0 240 300" fill="none" xmlns="http://www.w3.org/2000/svg"><g clip-path="url(#clip0_1401_86274)"><mask id="mask0_1401_86274" style="mask-type:luminance" maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="300"><path d="M240 0H0V300H240V0Z" fill="white"/></mask><g mask="url(#mask0_1401_86274)"><path d="M180 240H60V120H180V240Z" fill="#D2D2D2"/><path d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z" fill="#1F1F1F"/></g></g><defs><clipPath id="clip0_1401_86274"><rect width="240" height="300" fill="white"/></clipPath></defs></svg>',
	'opencode-zen': '<svg viewBox="0 0 240 300" fill="none" xmlns="http://www.w3.org/2000/svg"><g clip-path="url(#clip0_1401_86274)"><mask id="mask0_1401_86274" style="mask-type:luminance" maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="300"><path d="M240 0H0V300H240V0Z" fill="white"/></mask><g mask="url(#mask0_1401_86274)"><path d="M180 240H60V120H180V240Z" fill="#D2D2D2"/><path d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z" fill="#1F1F1F"/></g></g><defs><clipPath id="clip0_1401_86274"><rect width="240" height="300" fill="white"/></clipPath></defs></svg>',
	openai: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 260"><path d="M239.184 106.203a64.72 64.72 0 0 0-5.576-53.103C219.452 28.459 191 15.784 163.213 21.74A65.586 65.586 0 0 0 52.096 45.22a64.72 64.72 0 0 0-43.23 31.36c-14.31 24.602-11.061 55.634 8.033 76.74a64.67 64.67 0 0 0 5.525 53.102c14.174 24.65 42.644 37.324 70.446 31.36a64.72 64.72 0 0 0 48.754 21.744c28.481.025 53.714-18.361 62.414-45.481a64.77 64.77 0 0 0 43.229-31.36c14.137-24.558 10.875-55.423-8.083-76.483m-97.56 136.338a48.4 48.4 0 0 1-31.105-11.255l1.535-.87l51.67-29.825a8.6 8.6 0 0 0 4.247-7.367v-72.85l21.845 12.636c.218.111.37.32.409.563v60.367c-.056 26.818-21.783 48.545-48.601 48.601M37.158 197.93a48.35 48.35 0 0 1-5.781-32.589l1.534.921l51.722 29.826a8.34 8.34 0 0 0 8.441 0l63.181-36.425v25.221a.87.87 0 0 1-.358.665l-52.335 30.184c-23.257 13.398-52.97 5.431-66.404-17.803M23.549 85.38a48.5 48.5 0 0 1 25.58-21.333v61.39a8.29 8.29 0 0 0 4.195 7.316l62.874 36.272l-21.845 12.636a.82.82 0 0 1-.767 0L41.353 151.53c-23.211-13.454-31.171-43.144-17.804-66.405zm179.466 41.695l-63.08-36.63L161.73 77.86a.82.82 0 0 1 .768 0l52.233 30.184a48.6 48.6 0 0 1-7.316 87.635v-61.391a8.54 8.54 0 0 0-4.4-7.213m21.742-32.69l-1.535-.922l-51.619-30.081a8.39 8.39 0 0 0-8.492 0L99.98 99.808V74.587a.72.72 0 0 1 .307-.665l52.233-30.133a48.652 48.652 0 0 1 72.236 50.391zM88.061 139.097l-21.845-12.585a.87.87 0 0 1-.41-.614V65.685a48.652 48.652 0 0 1 79.757-37.346l-1.535.87l-51.67 29.825a8.6 8.6 0 0 0-4.246 7.367zm11.868-25.58L128.067 97.3l28.188 16.218v32.434l-28.086 16.218l-28.188-16.218z"/></svg>',
	anthropic: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 176"><path fill="#181818" d="m147.487 0l70.081 175.78H256L185.919 0zM66.183 106.221l23.98-61.774l23.98 61.774zM70.07 0L0 175.78h39.18l14.33-36.914h73.308l14.328 36.914h39.179L110.255 0z"/></svg>',
	deepseek: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 189"><path fill="#4d6bfe" d="M253.314 15.812c-2.711-1.329-3.88 1.203-5.465 2.49c-.542.414-1.001.954-1.46 1.452c-3.963 4.232-8.594 7.013-14.643 6.68c-8.845-.497-16.396 2.284-23.071 9.048c-1.419-8.341-6.133-13.322-13.309-16.517c-3.754-1.66-7.55-3.32-10.179-6.931c-1.836-2.572-2.336-5.436-3.254-8.258c-.584-1.702-1.168-3.445-3.13-3.736c-2.127-.331-2.961 1.452-3.796 2.947c-3.337 6.101-4.63 12.824-4.506 19.63c.292 15.315 6.759 27.515 19.608 36.19c1.46.995 1.836 1.99 1.377 3.444c-.876 2.988-1.92 5.893-2.837 8.88c-.584 1.91-1.46 2.325-3.504 1.494c-7.051-2.945-13.142-7.304-18.524-12.574c-9.136-8.84-17.397-18.592-27.701-26.228a121 121 0 0 0-7.343-5.022c-10.513-10.209 1.377-18.593 4.13-19.588c2.879-1.038 1.002-4.607-8.302-4.565s-17.814 3.154-28.66 7.304c-1.586.623-3.255 1.079-4.966 1.452c-9.845-1.867-20.066-2.283-30.747-1.079c-20.108 2.241-36.17 11.745-47.976 27.972C.872 59.802-2.466 81.963 1.623 105.079c4.297 24.36 16.729 44.53 35.837 60.301c19.816 16.35 42.637 24.36 68.67 22.825c15.81-.913 33.416-3.029 53.275-19.837c5.005 2.49 10.262 3.486 18.982 4.233c6.717.623 13.183-.332 18.19-1.369c7.842-1.66 7.3-8.923 4.464-10.25c-22.988-10.708-17.94-6.35-22.529-9.878c11.681-13.82 29.287-28.18 36.17-74.702c.543-3.693.084-6.018 0-9.006c-.041-1.825.376-2.53 2.462-2.739c5.757-.664 11.348-2.24 16.48-5.062c14.893-8.134 20.9-21.498 22.318-37.517c.21-2.449-.041-4.98-2.628-6.266M123.526 159.985c-22.278-17.513-33.083-23.282-37.547-23.033c-4.172.25-3.42 5.022-2.503 8.135c.96 3.07 2.211 5.187 3.963 7.884c1.21 1.785 2.045 4.44-1.21 6.433c-7.175 4.44-19.65-1.494-20.234-1.784c-14.518-8.55-26.658-19.839-35.21-35.276c-8.261-14.858-13.058-30.794-13.851-47.81c-.21-4.107 1-5.56 5.09-6.307c5.38-.996 10.93-1.204 16.311-.416C61.073 71.131 80.43 81.3 96.66 97.401c9.261 9.172 16.27 20.129 23.488 30.836c7.676 11.37 15.936 22.203 26.45 31.084c3.712 3.112 6.674 5.478 9.511 7.221c-8.552.955-22.82 1.163-32.582-6.557m10.68-68.684a3.27 3.27 0 0 1 3.296-3.278c.418 0 .793.082 1.127.206c.46.167.876.416 1.21.789c.584.581.918 1.41.918 2.283a3.267 3.267 0 0 1-3.296 3.278c-1.835 0-3.254-1.452-3.254-3.278m33.167 17.016c-2.128.872-4.255 1.618-6.3 1.701c-3.17.166-6.633-1.121-8.51-2.698c-2.92-2.449-5.006-3.817-5.882-8.092c-.376-1.826-.167-4.649.167-6.267c.75-3.486-.084-5.726-2.545-7.76c-2.003-1.661-4.548-2.117-7.343-2.117c-1.043 0-2.002-.457-2.712-.83c-1.168-.581-2.127-2.034-1.21-3.818c.293-.58 1.711-1.992 2.045-2.24c3.797-2.16 8.177-1.453 12.224.165c3.755 1.535 6.592 4.358 10.68 8.341c4.172 4.814 4.923 6.143 7.3 9.753c1.879 2.822 3.59 5.727 4.757 9.048c.71 2.075-.209 3.776-2.67 4.814z"/></svg>',
	openrouter: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 181"><path fill="#7624f4" d="M198.973 0c29.97 0 54.265 24.296 54.265 54.265s-24.294 54.266-54.265 54.266l53.826 53.826c6.838 6.837 1.995 18.528-7.673 18.528H90.442C40.492 180.885 0 140.392 0 90.442S40.492 0 90.442 0zM90.443 36.177c-29.97 0-54.266 24.295-54.266 54.265s24.295 54.265 54.265 54.265s54.265-24.295 54.265-54.265s-24.295-54.265-54.265-54.265"/></svg>',
	google: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 262"><path fill="#4285f4" d="M255.878 133.451c0-10.734-.871-18.567-2.756-26.69H130.55v48.448h71.947c-1.45 12.04-9.283 30.172-26.69 42.356l-.244 1.622l38.755 30.023l2.685.268c24.659-22.774 38.875-56.282 38.875-96.027"/><path fill="#34a853" d="M130.55 261.1c35.248 0 64.839-11.605 86.453-31.622l-41.196-31.913c-11.024 7.688-25.82 13.055-45.257 13.055c-34.523 0-63.824-22.773-74.269-54.25l-1.531.13l-40.298 31.187l-.527 1.465C35.393 231.798 79.49 261.1 130.55 261.1"/><path fill="#fbbc05" d="M56.281 156.37c-2.756-8.123-4.351-16.827-4.351-25.82c0-8.994 1.595-17.697 4.206-25.82l-.073-1.73L15.26 71.312l-1.335.635C5.077 89.644 0 109.517 0 130.55s5.077 40.905 13.925 58.602z"/><path fill="#eb4335" d="M130.55 50.479c24.514 0 41.05 10.589 50.479 19.438l36.844-35.974C195.245 12.91 165.798 0 130.55 0C79.49 0 35.393 29.301 13.925 71.947l42.211 32.783c10.59-31.477 39.891-54.251 74.414-54.251"/></svg>',
	groq: '<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 33 33"><g clip-path="url(#a)"><path fill="#F43E01" d="M.54.39h32v32h-32z"/><path fill="#fff" d="m18.445 4.406-9.468 13.74 7.341.665-1.69 9.578 9.469-13.74-7.342-.664 1.69-9.579Z"/></g><defs><clipPath id="a"><path fill="#fff" d="M.54.39h32v32h-32z"/></clipPath></defs></svg>',
	mistral: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 233"><path d="M186.182 0h46.545v46.545h-46.545z"/><path fill="#f7d046" d="M209.455 0H256v46.545h-46.545z"/><path d="M0 0h46.545v46.545H0zm0 46.545h46.545V93.09H0zm0 46.546h46.545v46.545H0zm0 46.545h46.545v46.545H0zm0 46.546h46.545v46.545H0z"/><path fill="#f7d046" d="M23.273 0h46.545v46.545H23.273z"/><path fill="#f2a73b" d="M209.455 46.545H256V93.09h-46.545zm-186.182 0h46.545V93.09H23.273z"/><path d="M139.636 46.545h46.545V93.09h-46.545z"/><path fill="#f2a73b" d="M162.909 46.545h46.545V93.09h-46.545zm-93.091 0h46.545V93.09H69.818z"/><path fill="#ee792f" d="M116.364 93.091h46.545v46.545h-46.545zm46.545 0h46.545v46.545h-46.545zm-93.091 0h46.545v46.545H69.818z"/><path d="M93.091 139.636h46.545v46.545H93.091z"/><path fill="#eb5829" d="M116.364 139.636h46.545v46.545h-46.545z"/><path fill="#ee792f" d="M209.455 93.091H256v46.545h-46.545zm-186.182 0h46.545v46.545H23.273z"/><path d="M186.182 139.636h46.545v46.545h-46.545z"/><path fill="#eb5829" d="M209.455 139.636H256v46.545h-46.545z"/><path d="M186.182 186.182h46.545v46.545h-46.545z"/><path fill="#eb5829" d="M23.273 139.636h46.545v46.545H23.273z"/><path fill="#ea3326" d="M209.455 186.182H256v46.545h-46.545zm-186.182 0h46.545v46.545H23.273z"/></svg>',
	xai: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#fff" fill-rule="evenodd" d="M6.469 8.776L16.512 23h-4.464L2.005 8.776zm-.004 7.9l2.233 3.164L6.467 23H2zM22 2.582V23h-3.659V7.764zM22 1l-9.952 14.095l-2.233-3.163L17.533 1z"/></svg>',
	'grok-build': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 246"><path d="M63.83 56.843c27.469-27.48 67.635-34.865 101.712-21.87l2.314.917c7.645 2.844 14.309 6.89 19.507 10.651l-28.857 13.342c-26.869-11.286-57.649-3.609-76.435 15.2c-25.405 25.414-30.539 69.484-.764 97.96L0 245.764c4.296-5.923 9.457-11.573 14.75-17.178l5.815-6.13l2.608-2.774c15.53-16.655 28.81-33.77 20.496-56.709l-.766-1.98c-14.592-35.497-6.094-77.096 20.928-104.15m156.956-21.587L256 0l-10.128 14.069c-21.094 29.716-30.456 48.424-21.11 88.659l-.065-.065c7.23 30.728-.503 64.803-25.472 89.802c-31.478 31.538-81.852 38.558-123.336 10.17l28.923-13.407c26.476 10.41 55.442 5.839 76.26-15.003c20.818-20.844 25.493-51.2 15.03-76.462c-1.989-4.79-7.952-5.992-12.125-2.909L98.87 157.755L220.786 35.147z"/></svg>',
	'huawei-maas': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#e60012" d="M3.67 6.14S1.82 7.91 1.72 9.78v.35c.08 1.51 1.22 2.4 1.22 2.4c1.83 1.79 6.26 4.04 7.3 4.55c0 0 .06.03.1-.01l.02-.04v-.04C7.52 10.8 3.67 6.14 3.67 6.14M9.65 18.6c-.02-.08-.1-.08-.1-.08l-7.38.26c.8 1.43 2.15 2.53 3.56 2.2c.96-.25 3.16-1.78 3.88-2.3c.06-.05.04-.09.04-.09zm.08-.78C6.49 15.63.21 12.28.21 12.28c-.15.46-.2.9-.21 1.3v.07c0 1.07.4 1.82.4 1.82c.8 1.69 2.34 2.2 2.34 2.2c.7.3 1.4.31 1.4.31c.12.02 4.4 0 5.54 0c.05 0 .08-.05.08-.05v-.06c0-.03-.03-.05-.03-.05M9.06 3.19a3.42 3.42 0 0 0-2.57 3.15v.41c.03.6.16 1.05.16 1.05c.66 2.9 3.86 7.65 4.55 8.65c.05.05.1.03.1.03a.1.1 0 0 0 .06-.1c1.06-10.6-1.11-13.42-1.11-13.42c-.32.02-1.19.23-1.19.23m8.299 2.27s-.49-1.8-2.44-2.28c0 0-.57-.14-1.17-.22c0 0-2.18 2.81-1.12 13.43c.01.07.06.08.06.08c.07.03.1-.03.1-.03c.72-1.03 3.9-5.76 4.55-8.64c0 0 .36-1.4.02-2.34m-2.92 13.07s-.07 0-.09.05c0 0-.01.07.03.1c.7.51 2.85 2 3.88 2.3c0 0 .16.05.43.06h.14c.69-.02 1.9-.37 3-2.26l-7.4-.25zm7.83-8.41c.14-2.06-1.94-3.97-1.94-3.98c0 0-3.85 4.66-6.67 10.8c0 0-.03.08.02.13l.04.01h.06c1.06-.53 5.46-2.77 7.28-4.54c0 0 1.15-.93 1.21-2.42m1.52 2.14s-6.28 3.37-9.52 5.55c0 0-.05.04-.03.11c0 0 .03.06.07.06c1.16 0 5.56 0 5.67-.02c0 0 .57-.02 1.27-.29c0 0 1.56-.5 2.37-2.27c0 0 .73-1.45.17-3.14"/></svg>',
	workbuddy: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 280"><g fill="none"><g clip-path="url(#SVGlmbeLd1A)"><rect width="280" height="280" fill="url(#SVGA1Npkd1r)" rx="60.421"/><g filter="url(#SVG1OG3AbNG)"><circle cx="88.25" cy="244.86" r="98.567" fill="#32e6b9" fill-opacity=".4"/></g><g filter="url(#SVG2jOUydHg)"><circle cx="223.384" cy="290.328" r="90.093" fill="#ffe355" fill-opacity=".49"/></g><path fill="url(#SVGYRtF9d8a)" fill-rule="evenodd" d="M204.15 6.894c2.746-2.463 2.911-2.558 4.924-2.679c3.262-.238 6.25 1.327 11.336 5.958c11.881 10.796 28.424 32.992 38.709 51.948l3.974 7.356l5.614 2.79c5.419 2.739 14.308 8.353 18.021 11.364c1.679 1.388 1.914 1.417 3.66.738c7.879-3.068 19.165.999 29.12 10.549c8.962 8.589 17.544 23.263 20.832 35.511c.48 1.971 1.118 6.209 1.35 9.365c.75 11.082-2.804 19.932-9.648 23.939c-1.398.807-1.491 1.026-1.452 4.512c.315 16.596-4.158 33.161-13.145 49.316c-10.144 18.139-28.207 36.903-52.654 54.581c-13.128 9.553-44.187 27.65-58.23 34.003c-33.641 15.145-60.609 20.955-84.034 18.085c-13.973-1.693-29.787-7.147-39.145-13.478c-2.464-1.703-2.853-1.808-4.736-1.269c-10.017 2.877-23.137-3.036-34.283-15.408c-4.446-4.946-11.62-17.089-13.946-23.587c-5.38-15.207-4.31-28.93 2.856-37.125c1.851-2.111 1.91-2.2 1.506-5.749c-.668-5.81-.971-14.408-.666-19.958l.241-5.184l-7.783-13.766c-12.052-21.444-19.706-39.451-22.66-53.209c-1.559-7.543-1.462-10.89.453-13.366c1.165-1.496 4.988-3.044 9.596-3.895c11.6-2.037 36.9-.193 65.046 4.776l2.924.505l6.424-5.683c10.665-9.448 17.751-14.745 30.814-22.89c13.615-8.519 28.98-15.526 46.284-21.075l5.552-1.779l3.05-8.013c10.927-28.844 22.118-50.11 30.096-57.183m-91.525 147.808c-12.35 7.13-18.525 10.695-23.062 14.691c-18.374 16.179-25.24 41.805-17.418 65.003c1.932 5.729 5.497 11.904 12.627 24.254c7.13 12.349 10.695 18.523 14.69 23.061c16.179 18.373 41.805 25.239 65.004 17.417c5.728-1.931 11.903-5.497 24.253-12.627l71.041-41.015c12.349-7.13 18.524-10.695 23.061-14.69c18.373-16.179 25.24-41.806 17.418-65.004c-1.932-5.729-5.497-11.903-12.627-24.252c-7.13-12.35-10.695-18.525-14.69-23.062c-16.179-18.374-41.806-25.24-65.004-17.418c-5.728 1.932-11.903 5.497-24.252 12.627z" clip-rule="evenodd"/><rect width="28.063" height="58.285" x="119.473" y="204.341" fill="#fff" rx="14.032" transform="rotate(-30 119.473 204.341)"/><rect width="28.063" height="58.285" x="195.186" y="160.627" fill="#fff" rx="14.032" transform="rotate(-30 195.186 160.627)"/></g><defs><linearGradient id="SVGA1Npkd1r" x1="140" x2="140" y1="0" y2="280" gradientUnits="userSpaceOnUse"><stop stop-color="#0ec8a9"/><stop offset="1" stop-color="#01c886"/></linearGradient><linearGradient id="SVGYRtF9d8a" x1="106.647" x2="237.632" y1="62.548" y2="289.42" gradientUnits="userSpaceOnUse"><stop stop-color="#fff" stop-opacity=".8"/><stop offset=".438" stop-color="#fff"/></linearGradient><filter id="SVG1OG3AbNG" width="385.327" height="385.328" x="-104.414" y="52.196" color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur result="effect1_foregroundBlur_744_3208" stdDeviation="47.049"/></filter><filter id="SVG2jOUydHg" width="334.191" height="334.192" x="56.288" y="123.233" color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"/><feGaussianBlur result="effect1_foregroundBlur_744_3208" stdDeviation="38.501"/></filter><clipPath id="SVGlmbeLd1A"><rect width="280" height="280" fill="#fff" rx="60.421"/></clipPath></defs></g></svg>',
	zai: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path fill="#fff" d="M256 39.956V216.15c-.1 22.005-18 39.85-40.034 39.85H39.942C17.875 256 0 238.119 0 216.044V39.956C0 17.881 17.875 0 39.942 0h176.116C238.125 0 256 17.881 256 39.956"/><path fill="#2d2d2d" d="M215.966 253.073H39.942c-20.453 0-37.019-16.572-37.019-37.032V39.955c0-20.46 16.566-37.032 37.019-37.032h176.116c20.453 0 37.019 16.572 37.019 37.032v176.179c-.093 20.367-16.659 36.94-37.111 36.94"/><path fill="#fff" d="M214.022 54.842L110.74 201.158H41.885L145.167 54.842zm-4.35 124.753v21.563h-86.068l12.124-17.213c1.85-2.684 4.997-4.35 8.329-4.35zM46.235 76.313V54.749l.443.012c6.641.08 85.625.08 85.625.08l-12.03 17.122c-1.852 2.684-4.998 4.35-8.33 4.35z"/></svg>',
	'zai-coding-cn': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path fill="#fff" d="M256 39.956V216.15c-.1 22.005-18 39.85-40.034 39.85H39.942C17.875 256 0 238.119 0 216.044V39.956C0 17.881 17.875 0 39.942 0h176.116C238.125 0 256 17.881 256 39.956"/><path fill="#2d2d2d" d="M215.966 253.073H39.942c-20.453 0-37.019-16.572-37.019-37.032V39.955c0-20.46 16.566-37.032 37.019-37.032h176.116c20.453 0 37.019 16.572 37.019 37.032v176.179c-.093 20.367-16.659 36.94-37.111 36.94"/><path fill="#fff" d="M214.022 54.842L110.74 201.158H41.885L145.167 54.842zm-4.35 124.753v21.563h-86.068l12.124-17.213c1.85-2.684 4.997-4.35 8.329-4.35zM46.235 76.313V54.749l.443.012c6.641.08 85.625.08 85.625.08l-12.03 17.122c-1.852 2.684-4.998 4.35-8.33 4.35z"/></svg>',
	moonshotai: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path d="m11.222 180.43l101.75 27.218a224 224 0 0 0 .64 21.683l63.53 16.99a128 128 0 0 1-59.584 9.226l-1.92-.17l-.47-.044l-.896-.095l-1.002-.107q-.838-.101-1.675-.213l-1.141-.15l-1.174-.17q-1.71-.25-3.413-.544l-.448-.086l-.8-.138l-1.141-.214l-.747-.16l-.992-.202l-.8-.17l-1.013-.214l-1.035-.246l-1.003-.234l-.725-.182l-.939-.234l-.96-.256l-1.013-.267l-.874-.245l-1.163-.32l-.661-.213l-.896-.267l-.992-.299l-1.12-.362l-.62-.203l-.852-.277l-.96-.33l-.704-.257l-.47-.16l-.725-.266l-1.077-.395l-.608-.235l-.854-.32l-.928-.373l-.938-.373l-.843-.342l-1.013-.426l-.672-.299l-.672-.288l-.438-.192l-.704-.32l-1.098-.501l-.555-.256l-1.024-.49l-.661-.32l-.896-.427l-.918-.47l-.992-.5l-.554-.289l-1.1-.586l-.607-.32l-.619-.342l-.49-.277l-1.003-.565l-.64-.363l-.544-.32l-.768-.437l-.875-.533l-.992-.598l-.554-.34l-.896-.566l-.651-.416l-.843-.533l-.746-.502l-.566-.373l-.576-.384l-.469-.32l-.47-.32l-.426-.299l-.608-.426l-.81-.576l-.737-.533l-.789-.576l-.597-.448l-.811-.608l-.81-.63l-.918-.714l-.48-.373l-.683-.555l-.789-.64l-.95-.778l-.49-.416l-.49-.416l-.46-.395l-.48-.427l-.65-.565l-.747-.661l-.725-.64l-.661-.619l-.715-.661l-.565-.533l-.939-.896q-.531-.514-1.056-1.035l-.31-.298l-.437-.448l-.736-.747l-.533-.544l-.533-.565a69 69 0 0 1-1.792-1.91l-.854-.938l-.661-.746l-.757-.854l-.448-.522l-.566-.662l-.618-.725l-.491-.597l-.288-.352l-.48-.587l-.704-.874l-.437-.555l-.534-.682l-.213-.267a128 128 0 0 1-15.36-25.619M.342 118.632l121.098 32.391a218 218 0 0 0-5.002 21.449l115.38 30.866a128.8 128.8 0 0 1-19.68 21.384L7.009 169.838l-.17-.49l-.373-1.11q-.273-.813-.534-1.631l-.074-.246a127 127 0 0 1-2.208-7.903l-.32-1.344l-.192-.853l-.224-1.034l-.192-.864l-.192-.96l-.182-.896l-.192-1.003a126 126 0 0 1-.757-4.543l-.181-1.259l-.118-.885l-.138-1.088a128 128 0 0 1-.203-1.717l-.053-.501c-.797-7.6-.919-15.256-.363-22.878m16.992-54.928L144.78 97.793a218 218 0 0 0-10.773 19.997l120.48 32.232a126.4 126.4 0 0 1-7.126 25.224l-123.2-32.957L1.323 109.44l.16-1.066l.086-.523l.106-.714l.16-.928l.192-1.046c.278-1.578.598-3.146.94-4.714l.298-1.322l.213-.907l.256-1.034c.235-.96.48-1.92.747-2.859l.298-1.088l.246-.885l.32-1.066l.266-.875l.32-1.024l.278-.875l.33-1.013a127 127 0 0 1 10.774-23.805zm47.381-46.928l120.373 32.189a222 222 0 0 0-18.005 18.355l83.445 22.323A127.8 127.8 0 0 1 256 118.068L22.465 55.61l.48-.693l.288-.427l.426-.586l.491-.694l.587-.81l.576-.768l.682-.917l.534-.694l.608-.778l.586-.747l.64-.789l.587-.736l.693-.821l.576-.704l.704-.821l.566-.64l.768-.875l.565-.64l.715-.789l.576-.619l.778-.832l.619-.64l.672-.714l1.792-1.813l1.067-1.045l.629-.598l.81-.757a129 129 0 0 1 24.235-17.886M128.182.01h1.034l.875.01l.736.011l.576.021l.725.022l.491.01l.81.032l.502.022l.64.032l.576.021l.928.053l1.12.075l1.536.117l.939.075l.469.043l.821.085l.875.085l.501.054l1.088.128l.534.064l1.152.149l.864.107l.448.064l.693.106l2.208.341l.747.128l.693.118l1.493.277l.982.192l1.173.235l.49.106l.8.171l.438.107l.661.138l.448.107l.694.16l.522.128l.758.181l1.024.256l1.194.32l1.206.32l1.205.341l.533.16l.747.214l.832.256l.779.245l.533.17l.533.171l.81.267l1.057.352l1.088.384l.512.181l.683.246l.992.362l1.173.437l1.237.48l1.067.427l.501.213l.64.256l.438.192l.672.278l.426.192l.608.266l1.174.512l1.066.49l.79.374l.8.384l.64.299l.98.49l.972.48l1.088.555l.565.298l.523.278l.49.256l.64.352l.438.234l.554.31l.939.533l1.13.64l.929.544l.608.362l.565.342l1.024.629l.939.587l1.045.66l.384.257l.683.437l.896.597l.426.288l.662.448l.66.459l.246.181c.576.395 1.152.8 1.717 1.216l.886.64l.693.512l.597.459l.918.693l.874.683l.427.32l.533.437l.918.736l.842.693l.907.757a129 129 0 0 1 20.363 21.662L77.035 10.612l.662-.288l.693-.298l.864-.363l.917-.373c1.206-.48 2.422-.96 3.638-1.397l1.024-.374l.992-.352l.896-.32l1.024-.33c.928-.32 1.877-.619 2.816-.907l.97-.288l.918-.267l1.088-.32l.906-.245l1.067-.277l.917-.256l.96-.245l.97-.235l1.014-.235l.96-.213l1.045-.224l.971-.213l1.013-.192l.982-.192l1.066-.192l.971-.17l1.045-.182l.982-.15l1.034-.16l.982-.138l1.088-.139l.97-.128l1.12-.128l.96-.106l1.12-.107a69 69 0 0 1 2.987-.256l1.13-.085l.96-.054l1.174-.064l.992-.042l1.067-.043l1.034-.021L126.08.02l2.102-.02z"/></svg>',
	'kimi-coding': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path d="m11.222 180.43l101.75 27.218a224 224 0 0 0 .64 21.683l63.53 16.99a128 128 0 0 1-59.584 9.226l-1.92-.17l-.47-.044l-.896-.095l-1.002-.107q-.838-.101-1.675-.213l-1.141-.15l-1.174-.17q-1.71-.25-3.413-.544l-.448-.086l-.8-.138l-1.141-.214l-.747-.16l-.992-.202l-.8-.17l-1.013-.214l-1.035-.246l-1.003-.234l-.725-.182l-.939-.234l-.96-.256l-1.013-.267l-.874-.245l-1.163-.32l-.661-.213l-.896-.267l-.992-.299l-1.12-.362l-.62-.203l-.852-.277l-.96-.33l-.704-.257l-.47-.16l-.725-.266l-1.077-.395l-.608-.235l-.854-.32l-.928-.373l-.938-.373l-.843-.342l-1.013-.426l-.672-.299l-.672-.288l-.438-.192l-.704-.32l-1.098-.501l-.555-.256l-1.024-.49l-.661-.32l-.896-.427l-.918-.47l-.992-.5l-.554-.289l-1.1-.586l-.607-.32l-.619-.342l-.49-.277l-1.003-.565l-.64-.363l-.544-.32l-.768-.437l-.875-.533l-.992-.598l-.554-.34l-.896-.566l-.651-.416l-.843-.533l-.746-.502l-.566-.373l-.576-.384l-.469-.32l-.47-.32l-.426-.299l-.608-.426l-.81-.576l-.737-.533l-.789-.576l-.597-.448l-.811-.608l-.81-.63l-.918-.714l-.48-.373l-.683-.555l-.789-.64l-.95-.778l-.49-.416l-.49-.416l-.46-.395l-.48-.427l-.65-.565l-.747-.661l-.725-.64l-.661-.619l-.715-.661l-.565-.533l-.939-.896q-.531-.514-1.056-1.035l-.31-.298l-.437-.448l-.736-.747l-.533-.544l-.533-.565a69 69 0 0 1-1.792-1.91l-.854-.938l-.661-.746l-.757-.854l-.448-.522l-.566-.662l-.618-.725l-.491-.597l-.288-.352l-.48-.587l-.704-.874l-.437-.555l-.534-.682l-.213-.267a128 128 0 0 1-15.36-25.619M.342 118.632l121.098 32.391a218 218 0 0 0-5.002 21.449l115.38 30.866a128.8 128.8 0 0 1-19.68 21.384L7.009 169.838l-.17-.49l-.373-1.11q-.273-.813-.534-1.631l-.074-.246a127 127 0 0 1-2.208-7.903l-.32-1.344l-.192-.853l-.224-1.034l-.192-.864l-.192-.96l-.182-.896l-.192-1.003a126 126 0 0 1-.757-4.543l-.181-1.259l-.118-.885l-.138-1.088a128 128 0 0 1-.203-1.717l-.053-.501c-.797-7.6-.919-15.256-.363-22.878m16.992-54.928L144.78 97.793a218 218 0 0 0-10.773 19.997l120.48 32.232a126.4 126.4 0 0 1-7.126 25.224l-123.2-32.957L1.323 109.44l.16-1.066l.086-.523l.106-.714l.16-.928l.192-1.046c.278-1.578.598-3.146.94-4.714l.298-1.322l.213-.907l.256-1.034c.235-.96.48-1.92.747-2.859l.298-1.088l.246-.885l.32-1.066l.266-.875l.32-1.024l.278-.875l.33-1.013a127 127 0 0 1 10.774-23.805zm47.381-46.928l120.373 32.189a222 222 0 0 0-18.005 18.355l83.445 22.323A127.8 127.8 0 0 1 256 118.068L22.465 55.61l.48-.693l.288-.427l.426-.586l.491-.694l.587-.81l.576-.768l.682-.917l.534-.694l.608-.778l.586-.747l.64-.789l.587-.736l.693-.821l.576-.704l.704-.821l.566-.64l.768-.875l.565-.64l.715-.789l.576-.619l.778-.832l.619-.64l.672-.714l1.792-1.813l1.067-1.045l.629-.598l.81-.757a129 129 0 0 1 24.235-17.886M128.182.01h1.034l.875.01l.736.011l.576.021l.725.022l.491.01l.81.032l.502.022l.64.032l.576.021l.928.053l1.12.075l1.536.117l.939.075l.469.043l.821.085l.875.085l.501.054l1.088.128l.534.064l1.152.149l.864.107l.448.064l.693.106l2.208.341l.747.128l.693.118l1.493.277l.982.192l1.173.235l.49.106l.8.171l.438.107l.661.138l.448.107l.694.16l.522.128l.758.181l1.024.256l1.194.32l1.206.32l1.205.341l.533.16l.747.214l.832.256l.779.245l.533.17l.533.171l.81.267l1.057.352l1.088.384l.512.181l.683.246l.992.362l1.173.437l1.237.48l1.067.427l.501.213l.64.256l.438.192l.672.278l.426.192l.608.266l1.174.512l1.066.49l.79.374l.8.384l.64.299l.98.49l.972.48l1.088.555l.565.298l.523.278l.49.256l.64.352l.438.234l.554.31l.939.533l1.13.64l.929.544l.608.362l.565.342l1.024.629l.939.587l1.045.66l.384.257l.683.437l.896.597l.426.288l.662.448l.66.459l.246.181c.576.395 1.152.8 1.717 1.216l.886.64l.693.512l.597.459l.918.693l.874.683l.427.32l.533.437l.918.736l.842.693l.907.757a129 129 0 0 1 20.363 21.662L77.035 10.612l.662-.288l.693-.298l.864-.363l.917-.373c1.206-.48 2.422-.96 3.638-1.397l1.024-.374l.992-.352l.896-.32l1.024-.33c.928-.32 1.877-.619 2.816-.907l.97-.288l.918-.267l1.088-.32l.906-.245l1.067-.277l.917-.256l.96-.245l.97-.235l1.014-.235l.96-.213l1.045-.224l.971-.213l1.013-.192l.982-.192l1.066-.192l.971-.17l1.045-.182l.982-.15l1.034-.16l.982-.138l1.088-.139l.97-.128l1.12-.128l.96-.106l1.12-.107a69 69 0 0 1 2.987-.256l1.13-.085l.96-.054l1.174-.064l.992-.042l1.067-.043l1.034-.021L126.08.02l2.102-.02z"/></svg>',
	'qwen-token-plan': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 253"><path fill="#623ae7" d="M129.263 0a6.75 6.75 0 0 1 5.88 3.374l15.256 26.424l65.258-.482a6.75 6.75 0 0 1 5.892 3.373l16.843 29.172a6.75 6.75 0 0 1-.038 6.811l-15.569 26.29a6.7 6.7 0 0 1-.887 1.182l33.195 56.28a6.75 6.75 0 0 1 .021 6.72l-16.94 29.706a6.75 6.75 0 0 1-5.86 3.405h-30.513l-32.21 56.756a6.75 6.75 0 0 1-5.868 3.417h-33.686a6.75 6.75 0 0 1-5.88-3.438l-15.022-26.7l-67.31.06a6.75 6.75 0 0 1-5.831-3.343l-17.256-29.523a6.75 6.75 0 0 1-.018-6.777l15.256-26.425L.929 100.008a6.75 6.75 0 0 1-.025-6.79l16.843-29.172a6.75 6.75 0 0 1 5.917-3.374l30.553.339a6.7 6.7 0 0 1 1.789.262L89.258 3.562a6.75 6.75 0 0 1 5.81-3.379z"/><path fill="#fff" d="m180.679 97.445l36.108.025l33.198 58.74h-34.51l-17.266-30.239l-68.54 119.948l-17.218-29.263zM57.85 66.893l69.028 118.902l-17.872 30.86l-67.905-.622l17.255-29.887l34.82.166L23.567 66.981zm37.24-60.8l17.256 29.887l-17.554 30.07l138.147-.616l-17.064 29.733l-137.896.33L59.917 66.05z"/></svg>',
	minimax: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 214"><defs><linearGradient id="SVGmtumkb6N" x1="0%" x2="100.182%" y1="50.057%" y2="50.057%"><stop offset="0%" stop-color="#e2167e"/><stop offset="100%" stop-color="#fe603c"/></linearGradient></defs><path fill="url(#SVGmtumkb6N)" d="M173.632 0c12.33 0 22.325 9.888 22.325 22.08v133.344a7.893 7.893 0 0 0 7.936 7.562a7.893 7.893 0 0 0 7.926-7.562V75.722a21.973 21.973 0 0 1 22.09-21.855A21.973 21.973 0 0 1 256 75.733v69.984a6.923 6.923 0 0 1-6.955 6.88a6.923 6.923 0 0 1-6.965-6.88V75.733a8.13 8.13 0 0 0-8.17-8.085a8.13 8.13 0 0 0-8.171 8.085v79.701a21.73 21.73 0 0 1-21.846 21.61a21.73 21.73 0 0 1-21.845-21.61V22.101a8.373 8.373 0 0 0-8.405-8.032a8.373 8.373 0 0 0-8.416 8.022l-.011 169.642c-.07 11.996-9.85 21.665-21.845 21.6a21.73 21.73 0 0 1-21.846-21.61v-20.63c0-3.798 3.115-6.88 6.955-6.88s6.955 3.082 6.955 6.88v20.63c0 2.804 1.514 5.396 3.968 6.804a8.04 8.04 0 0 0 7.936 0a7.83 7.83 0 0 0 3.968-6.805V22.08C151.307 9.888 161.3 0 173.632 0m-60.523 0c12.331 0 22.326 9.888 22.326 22.08v122.912a6.91 6.91 0 0 1-6.955 6.88a6.91 6.91 0 0 1-6.955-6.88V22.08a8.373 8.373 0 0 0-8.416-8.32a8.373 8.373 0 0 0-8.416 8.32v149.47c-.07 12.128-9.952 21.905-22.08 21.846c-12.131.065-22.02-9.714-22.09-21.846V75.733a8.13 8.13 0 0 0-8.171-8.085a8.13 8.13 0 0 0-8.17 8.085v40.533a21.973 21.973 0 0 1-22.091 21.856A21.973 21.973 0 0 1 0 116.266v-14.698c0-3.808 3.115-6.891 6.955-6.891s6.965 3.093 6.965 6.89v14.7c0 4.458 3.659 8.074 8.17 8.074c4.513 0 8.171-3.616 8.171-8.075V75.722c.07-12.127 9.953-21.904 22.08-21.845c12.132-.065 22.02 9.714 22.091 21.845v95.83c0 4.469 3.659 8.085 8.181 8.085c4.512 0 8.171-3.616 8.171-8.086V22.08C90.784 9.888 100.779 0 113.109 0"/></svg>',
	cerebras: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 336"><path fill="#f15a29" d="M167.511 21.95c-80.389 0-145.56 65.172-145.56 145.561s65.171 145.561 145.56 145.561v21.95C75 335.023 0 260.024 0 167.513C0 74.998 75 0 167.511 0zM256 62.692l-14.109 16.816c-48.702-40.86-121.299-34.51-162.156 14.186c-40.86 48.702-34.511 121.292 14.186 162.15L79.813 272.66C21.827 224.01 14.267 137.574 62.919 79.586C111.57 21.6 198.011 14.039 256 62.69m-39.165 10.613l-10.247 19.412C165.243 70.89 114.05 86.707 92.225 128.05c-21.817 41.33-5.995 92.538 35.335 114.355l-10.248 19.412c-52.05-27.477-71.976-91.964-44.499-144.015C100.297 65.74 164.77 45.82 216.835 73.304m-49.324 40.035c-29.92 0-54.175 24.256-54.175 54.176s24.255 54.176 54.175 54.176v21.95c-42.043 0-76.126-34.083-76.126-76.126s34.083-76.126 76.126-76.126z"/><path d="M187.64 149.296a35.1 35.1 0 0 0-7.983-6.403a17 17 0 0 0-8.524-2.384c-3.985 0-7.556.733-10.694 2.191c-3.152 1.473-5.835 3.416-8.076 5.863a24.7 24.7 0 0 0-5.087 8.418a28.9 28.9 0 0 0-1.722 9.876c0 3.415.576 6.717 1.722 9.883c1.16 3.173 2.846 5.977 5.087 8.417s4.93 4.39 8.076 5.863c3.138 1.459 6.71 2.192 10.694 2.192c3.387 0 6.532-.712 9.435-2.106a20.54 20.54 0 0 0 7.435-6.134l14.516 15.74c-2.178 2.19-4.697 4.09-7.536 5.677a52.7 52.7 0 0 1-16.955 5.941q-3.992.64-6.895.64a51.9 51.9 0 0 1-18.5-3.286a44.2 44.2 0 0 1-15.048-9.343a44 44 0 0 1-10.069-14.543c-2.483-5.678-3.728-11.983-3.728-18.941c0-6.945 1.245-13.263 3.728-18.934a44 44 0 0 1 10.069-14.55a44.4 44.4 0 0 1 15.048-9.336a51.9 51.9 0 0 1 18.5-3.295c5.557 0 11.157 1.075 16.778 3.203a38.14 38.14 0 0 1 14.785 10.16z"/></svg>',
	together: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 239"><path fill="#ef2cc1" d="M247.415 31.93C229.747 1.414 190.61-9.04 160.005 8.575c-19.689 11.335-31.05 31.376-31.943 52.463l63.95.082l-.008 5.467h-63.946c.412 9.967 3.175 19.898 8.523 29.136c17.668 30.515 56.806 40.97 87.413 23.351c30.607-17.616 41.093-56.637 23.421-87.152z"/><path fill="#caaef5" d="M8.583 31.91c-17.669 30.515-7.183 69.532 23.42 87.152c19.69 11.334 42.78 11.12 61.544 1.352l-31.9-55.257L66.4 62.43l31.97 55.21c8.45-5.34 15.699-12.69 21.046-21.927c17.669-30.516 7.183-69.533-23.42-87.153C65.386-9.06 26.251 1.395 8.583 31.91"/><path fill="#fc4c02" d="M127.986 238.15c35.34 0 63.988-28.562 63.988-63.797c0-22.668-11.73-42.497-29.596-53.816l-32.049 55.176l-4.745-2.74l31.97-55.21c-8.86-4.627-18.872-7.207-29.572-7.207c-35.341 0-63.989 28.562-63.989 63.797s28.648 63.797 63.989 63.797z"/></svg>',
	fireworks: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 127"><path fill="#6720ff" d="m157.863 0l-29.877 71.595L98.081 0H78.897l32.777 78.266c2.719 6.53 9.095 10.748 16.2 10.748s13.467-4.218 16.2-10.72L177.048 0zm12.766 109.082l54.653-55.256l-7.455-17.587l-59.698 60.469c-4.989 5.059-6.418 12.514-3.657 19.044c2.746 6.474 9.095 10.664 16.171 10.664l.028.029l85.329-.21l-7.455-17.588l-77.902.435zM30.718 53.784l7.455-17.587L97.87 96.666c4.989 5.045 6.432 12.528 3.657 19.044c-2.746 6.489-9.122 10.664-16.171 10.664l-85.329-.196l-.028.028l7.455-17.587l77.902.435z"/></svg>',
	nvidia: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#76b900" d="M8.948 8.798v-1.43a7 7 0 0 1 .424-.018c3.922-.124 6.493 3.374 6.493 3.374s-2.774 3.851-5.75 3.851a3.7 3.7 0 0 1-1.158-.185v-4.346c1.528.185 1.837.857 2.747 2.385l2.04-1.714s-1.492-1.952-4-1.952a6 6 0 0 0-.796.035m0-4.735v2.138l.424-.027c5.45-.185 9.01 4.47 9.01 4.47s-4.08 4.964-8.33 4.964a6.5 6.5 0 0 1-1.095-.097v1.325c.3.035.61.062.91.062c3.957 0 6.82-2.023 9.593-4.408c.459.371 2.34 1.263 2.73 1.652c-2.633 2.208-8.772 3.984-12.253 3.984c-.335 0-.653-.018-.971-.053v1.864H24V4.063zm0 10.326v1.131c-3.657-.654-4.673-4.46-4.673-4.46s1.758-1.944 4.673-2.262v1.237H8.94c-1.528-.186-2.73 1.245-2.73 1.245s.68 2.412 2.739 3.11M2.456 10.9s2.164-3.197 6.5-3.533V6.201C4.153 6.59 0 10.653 0 10.653s2.35 6.802 8.948 7.42v-1.237c-4.84-.6-6.492-5.936-6.492-5.936"/></svg>',
	huggingface: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 238"><path fill="#fff" d="M255.138 174.711a23.6 23.6 0 0 0-3.2-7.075q.468-1.713.707-3.47c1.029-7.428-1.545-14.232-6.4-19.49c-2.629-2.874-5.446-4.771-8.431-5.936a112.6 112.6 0 0 0 2.956-25.57c0-3.93-.223-7.78-.595-11.574a136 136 0 0 0-.705-5.67a113 113 0 0 0-3.794-16.42a114 114 0 0 0-3.795-10.41a114 114 0 0 0-7.51-14.605a102 102 0 0 0-6.1-9.026a86 86 0 0 0-3.361-4.283a112 112 0 0 0-11.229-11.793a86 86 0 0 0-4.119-3.556a102 102 0 0 0-4.256-3.363a120 120 0 0 0-9.028-6.1C169.148 5.968 149.06 0 127.582 0C65.069 0 14.403 50.666 14.403 113.178a112.6 112.6 0 0 0 3.01 25.88c-2.685 1.166-5.26 2.982-7.645 5.611c-4.853 5.26-7.428 12.037-6.398 19.466c.155 1.181.392 2.35.705 3.498a23.6 23.6 0 0 0-3.2 7.078c-1.491 5.67-1 10.782.895 15.265c-2.06 5.856-1.545 12.09 1.139 17.514c1.951 3.959 4.745 7.02 8.187 9.759c4.093 3.253 9.217 6.019 15.4 8.67c7.374 3.145 16.372 6.1 20.461 7.184c10.573 2.738 20.71 4.473 30.989 4.557c14.643.136 27.247-3.307 36.272-12.116c4.434.543 8.896.815 13.362.814c4.72-.01 9.435-.308 14.121-.89c9.005 8.865 21.654 12.34 36.347 12.2c10.273-.082 20.41-1.817 30.951-4.56c4.12-1.083 13.114-4.038 20.498-7.181c6.181-2.658 11.304-5.422 15.426-8.672c3.416-2.737 6.206-5.8 8.16-9.759c2.71-5.42 3.199-11.656 1.165-17.514c1.878-4.479 2.366-9.603.875-15.265zm-10.49 14.88c2.077 3.94 2.21 8.395.377 12.541c-2.78 6.288-9.683 11.239-23.096 16.558c-8.337 3.307-15.973 5.42-16.035 5.44c-11.028 2.86-21.007 4.313-29.634 4.313c-14.295 0-24.935-3.945-31.685-11.736a106.3 106.3 0 0 1-34.494.195c-6.755 7.662-17.328 11.54-31.511 11.54c-8.635 0-18.608-1.451-29.634-4.312c-.068-.02-7.7-2.133-16.035-5.44c-13.412-5.317-20.311-10.265-23.096-16.558c-1.833-4.148-1.7-8.601.377-12.542q.289-.549.618-1.068a15.9 15.9 0 0 1-2.148-12.855c.825-3.135 2.53-5.743 4.845-7.616a15.9 15.9 0 0 1-2.15-5.994c-.666-4.617.865-9.227 4.313-12.99c2.684-2.925 6.479-4.534 10.682-4.534h.111a105 105 0 0 1-4.764-31.375C21.689 55.146 68.725 8.11 126.738 8.11c58.025 0 105.049 47.036 105.049 105.048a105 105 0 0 1-4.797 31.45q.76-.076 1.492-.077c4.201 0 7.997 1.609 10.68 4.534c3.447 3.755 4.982 8.37 4.314 12.99a15.9 15.9 0 0 1-2.15 5.995c2.314 1.872 4.02 4.48 4.845 7.616a15.94 15.94 0 0 1-2.148 12.855c.22.34.428.699.618 1.064z"/><path fill="#ff9d00" d="M243.95 188.509a15.94 15.94 0 0 0 2.149-12.856c-.826-3.135-2.531-5.743-4.846-7.616a15.9 15.9 0 0 0 2.15-5.994c.667-4.616-.864-9.227-4.312-12.99c-2.684-2.924-6.48-4.534-10.682-4.534q-.731 0-1.491.076a105 105 0 0 0 4.788-31.449c0-58.012-47.037-105.049-105.05-105.049S21.609 55.121 21.609 113.146a105 105 0 0 0 4.764 31.374h-.111c-4.202 0-7.997 1.61-10.68 4.535c-3.446 3.755-4.98 8.368-4.314 12.99a15.9 15.9 0 0 0 2.15 5.993c-2.314 1.874-4.02 4.482-4.844 7.618a15.92 15.92 0 0 0 2.15 12.857a14 14 0 0 0-.617 1.067c-2.076 3.942-2.21 8.396-.377 12.543c2.778 6.286 9.683 11.239 23.096 16.557c8.337 3.307 15.973 5.42 16.035 5.44c11.028 2.86 21.007 4.314 29.634 4.314c14.183 0 24.761-3.878 31.51-11.542a106.3 106.3 0 0 0 34.495-.195c6.746 7.791 17.39 11.737 31.685 11.737c8.634 0 18.608-1.453 29.634-4.313c.067-.02 7.7-2.134 16.035-5.441c13.413-5.315 20.311-10.269 23.096-16.557c1.833-4.148 1.7-8.602-.377-12.543q-.287-.554-.619-1.067zm-138.722 16.383a42 42 0 0 1-1.868 2.977c-1.747 2.557-4.044 4.51-6.709 5.963c-5.098 2.778-11.548 3.75-18.098 3.75c-10.352 0-20.97-2.423-26.912-3.966c-.292-.076-36.458-10.293-31.884-18.994c.77-1.462 2.04-2.046 3.636-2.046c6.448 0 18.185 9.601 23.232 9.601c1.126 0 1.922-.48 2.246-1.65c2.15-7.714-32.679-10.955-29.745-22.127c.518-1.976 1.921-2.778 3.896-2.778c8.524-.001 27.658 14.991 31.66 14.991c.308 0 .528-.09.647-.278l.052-.086c1.877-3.101.8-5.356-12.067-13.238l-1.236-.752c-14.158-8.571-24.102-13.723-18.446-19.876c.65-.711 1.57-1.026 2.69-1.026c1.33 0 2.937.445 4.707 1.19c7.478 3.153 17.837 11.754 22.176 15.5a168 168 0 0 1 2.028 1.79s5.482 5.7 8.797 5.7c.763 0 1.41-.299 1.849-1.043c2.351-3.963-21.828-22.288-23.195-29.846c-.924-5.123.648-7.718 3.558-7.718c1.383 0 3.07.588 4.934 1.77c5.78 3.67 16.943 22.847 21.032 30.306c1.37 2.5 3.708 3.557 5.815 3.557c4.18 0 7.448-4.155.383-9.436c-10.62-7.946-6.893-20.932-1.825-21.728q.325-.05.653-.052c4.609 0 6.642 7.943 6.642 7.943s5.958 14.966 16.197 25.196c9.29 9.284 10.586 16.905 5.175 26.402zm33.102 1.753l-.53.063l-.907.104q-.714.074-1.43.14l-.468.043l-.425.036l-.605.049q-.334.025-.668.047l-.666.045l-.147.008l-.524.031l-.223.012l-.621.03l-.723.03l-.656.023l-.438.012h-.22c-.138 0-.273.008-.41.01h-.217q-.204-.002-.41.007l-.555.006h-.778q-.915 0-1.826-.018l-.492-.01c-.14 0-.28-.008-.42-.012l-.52-.016l-.649-.025l-.583-.025l-.151-.006l-.556-.03q-.231-.012-.461-.026l-.36-.021a99 99 0 0 1-1.353-.096l-.473-.037l-.596-.051l-.698-.065q-.584-.054-1.167-.12h-.018c5.68-12.678 2.808-24.512-8.672-35.973c-7.528-7.517-12.542-18.62-13.574-21.057c-2.103-7.215-7.67-15.24-16.917-15.24q-1.174.003-2.334.186c-4.05.636-7.59 2.968-10.117 6.476c-2.728-3.394-5.382-6.093-7.781-7.618c-3.617-2.292-7.226-3.456-10.744-3.456c-4.388 0-8.312 1.802-11.047 5.072l-.068.083l-.154-.648l-.006-.027a92 92 0 0 1-1.31-6.727c0-.017 0-.031-.008-.046l-.077-.511l-.122-.83q-.049-.346-.094-.688q-.046-.344-.09-.689a70 70 0 0 1-.16-1.347l-.007-.056a97 97 0 0 1-.289-3.032l-.043-.585q-.02-.24-.034-.485c0-.037-.005-.076-.007-.11l-.041-.65q-.022-.352-.039-.704l-.035-.705l-.025-.615l-.007-.187l-.019-.57l-.013-.481c0-.193-.01-.387-.013-.58l-.01-.608c-.002-.202 0-.404-.005-.606c-.006-.204 0-.407 0-.61c0-52.022 42.176-94.198 94.21-94.198s94.21 42.176 94.21 94.197v1.217q-.001.306-.01.608c0 .17-.007.335-.012.504q-.001.226-.012.445c0 .19-.011.379-.017.569v.016l-.051 1.238l-.008.137l-.032.616l-.03.489a98 98 0 0 1-.271 3.47v.015q-.03.326-.066.65l-.166 1.51l-.064.507l-.078.594q-.042.326-.088.65l-.105.725l-.087.57l-.102.645q-.051.323-.11.644c-.043.214-.075.428-.112.643q-.111.641-.235 1.28q-.248 1.274-.521 2.541q-.069.315-.142.632c-2.651-2.577-6.161-3.98-10.035-3.98c-3.514 0-7.126 1.162-10.742 3.455c-2.4 1.524-5.052 4.224-7.783 7.619c-2.53-3.51-6.07-5.84-10.116-6.478a15 15 0 0 0-2.334-.184c-9.247 0-14.817 8.021-16.918 15.24c-1.043 2.437-6.052 13.536-13.586 21.07c-11.47 11.433-14.37 23.22-8.773 35.836zm97.255-25.37l-.037.11q-.038.106-.08.211a6.5 6.5 0 0 1-.55 1.026q-.311.465-.683.884c-.057.064-.112.128-.176.191q-.132.143-.272.282c-1.675 1.66-4.226 3.113-7.11 4.448q-.489.222-.993.444l-.333.147a66 66 0 0 1-1.362.58l-.694.287c-1.622.667-3.284 1.303-4.906 1.932l-.692.268l-.686.268q-.682.267-1.35.534l-.66.266l-.647.266l-.32.133q-.316.133-.626.266c-4.77 2.046-8.201 4.128-7.48 6.712q.03.11.067.21q.097.288.262.542q.098.154.223.285c.847.88 2.39.74 4.335.042q.238-.085.483-.183q.166-.064.334-.131l.168-.071c.445-.19.916-.4 1.398-.63c.12-.055.243-.11.364-.174c2.378-1.163 5.074-2.73 7.75-4.156q.616-.331 1.23-.646a57 57 0 0 1 2.025-1c2.533-1.192 4.914-2.037 6.83-2.037c.897 0 1.691.184 2.351.607l.11.073a3.6 3.6 0 0 1 1.023 1.101q.08.129.15.264c.946 1.795.154 3.656-1.698 5.48c-1.779 1.75-4.546 3.466-7.692 5.056q-.349.178-.704.35c-9.36 4.597-21.616 8.059-21.79 8.102c-3.267.847-7.938 1.96-13.201 2.791l-.78.12l-.126.02q-1.79.267-3.59.473l-.11.011a84 84 0 0 1-6.66.505h-.034q-1.208.044-2.416.043h-.927a59 59 0 0 1-3.68-.166q-.042.002-.088-.007a47 47 0 0 1-3.56-.42l-.9-.151q-.206-.037-.409-.077l-.032-.007a35 35 0 0 1-1.288-.27c-.247-.057-.496-.113-.74-.178l-.147-.039q-.182-.046-.36-.094l-.067-.018l-.384-.11l-.416-.122l-.05-.015l-.362-.11l-.407-.131q-.167-.058-.335-.112l-.245-.086q-.354-.124-.703-.259l-.221-.085l-.183-.074q-.528-.212-1.05-.445l-.23-.11l-.039-.018q-.123-.058-.245-.112a21 21 0 0 1-.477-.237l-.047-.024l-.23-.12a19 19 0 0 1-1.195-.679l-.214-.13c-.11-.068-.211-.136-.317-.204l-.278-.185a10 10 0 0 1-.3-.207l-.179-.127a17 17 0 0 1-.557-.416q-.145-.114-.288-.223q-.318-.255-.625-.525l-.009-.008q-.3-.26-.585-.534l-.01-.013q-.15-.14-.294-.287t-.286-.293q-.142-.149-.28-.304q-.134-.145-.264-.294l-.03-.034a19 19 0 0 1-1.258-1.634l-.154-.228q-.153-.226-.302-.453l-.293-.452a38 38 0 0 1-.712-1.145q-.122-.204-.24-.406q-.064-.11-.125-.222c-.04-.078-.09-.156-.133-.234l-.07-.123l-.043-.081a13 13 0 0 1-.246-.451q-.053-.1-.11-.2l-.113-.213l-.11-.212l-.214-.432l-.102-.212q-.109-.23-.212-.454q-.043-.092-.081-.183a14 14 0 0 1-.273-.63c-.058-.14-.111-.28-.169-.419q-.24-.615-.448-1.243q-.063-.185-.118-.372q-.134-.423-.243-.854a16 16 0 0 1-.232-1.011q-.064-.3-.11-.605q-.051-.3-.087-.599a16 16 0 0 1-.108-1.193c0-.066-.006-.133-.007-.199q-.01-.197-.011-.395c-.07-5.31 2.619-10.418 8.365-16.16c10.235-10.226 16.197-25.196 16.197-25.196s.16-.628.495-1.53q.167-.45.351-.893q.21-.5.453-.985l.047-.095q.311-.619.678-1.206c.056-.09.11-.181.175-.27q.272-.407.577-.789q.235-.293.498-.563c.594-.611 1.272-1.111 2.039-1.378l.097-.031q.096-.031.194-.06q.116-.03.23-.055l.036-.006a4 4 0 0 1 .49-.066h.015c.086 0 .172-.009.26-.009q.33.003.657.053c.922.145 1.8.695 2.557 1.542l.101.12q.37.433.67.92q.222.36.422.756c.053.112.104.214.155.324q.038.083.074.167q.074.166.141.34c.26.666.461 1.354.603 2.055q.226 1.137.262 2.297q.015.509 0 1.03q-.008.198-.022.398a14.9 14.9 0 0 1-.956 4.316c-.053.137-.112.276-.166.415a15 15 0 0 1-.929 1.855q-.3.51-.648 1.014l-.141.201a17 17 0 0 1-1.829 2.148q-.99.99-2.112 1.829a17 17 0 0 0-2.1 1.834c-1.869 1.962-2.304 3.691-1.884 5.002q.075.223.176.434c.155.305.356.584.598.828l.065.066q.103.1.214.19l.075.061a4.3 4.3 0 0 0 .573.372c.057.03.11.062.176.092q.413.204.858.33l.082.02l.11.03l.098.024l.103.022l.103.021l.098.016q.111.02.221.035l.073.01l.128.014l.08.007l.13.01h.077l.136.006h.432l.123-.006l.142-.009l.172-.016l.162-.02c.036 0 .073-.01.11-.016a6.3 6.3 0 0 0 1.973-.631a6.5 6.5 0 0 0 1.44-.993l.176-.167q.043-.04.082-.082a6 6 0 0 0 .484-.543a7.5 7.5 0 0 0 .707-1.068a283 283 0 0 1 7.646-13.064l.365-.586l.37-.586q.278-.445.555-.88l.188-.291l.374-.583q.753-1.165 1.513-2.306l.379-.567a134 134 0 0 1 2.271-3.265l.375-.515a68 68 0 0 1 2.552-3.308l.352-.42c.057-.07.11-.14.174-.208l.345-.399c.057-.065.111-.13.171-.193l.333-.377l.168-.182q.243-.262.492-.52c.112-.11.215-.222.323-.325a13 13 0 0 1 2.075-1.724l.173-.11l.175-.112q.168-.105.34-.2c2.94-1.667 5.373-1.79 6.773-.39c.849.848 1.317 2.254 1.293 4.21q.002.128-.008.262v.097q-.002.133-.014.27c0 .11-.013.222-.024.332c-.012.112-.017.197-.028.295q-.002.043-.01.086l-.03.262c0 .027 0 .053-.012.08q-.019.179-.051.354a5 5 0 0 1-.052.324l-.031.186a5 5 0 0 1-.126.523q-.143.481-.35.94q-.09.202-.188.397q-.202.404-.453.832q-.124.212-.26.431l-.14.222q-.212.333-.444.674q-.23.342-.497.695q-.345.471-.728.956l-.194.245a67 67 0 0 1-1.684 2.014l-.457.516l-.232.26q-.475.532-.956 1.056l-.246.266c-.163.177-.333.356-.496.533q-.251.27-.505.539l-.512.539l-.518.54q-.26.273-.522.544l-1.056 1.088c-5.04 5.17-10.352 10.322-12.149 13.536q-.18.315-.326.645c-.255.585-.361 1.084-.29 1.488q.037.201.14.377q.153.264.367.481q.097.098.208.18c.37.264.817.4 1.27.386h.143l.145-.01l.147-.018l.12-.017q.024-.002.049-.009l.11-.021l.03-.007l.122-.027l.174-.044l.155-.046q.152-.047.309-.105q.337-.12.66-.274q.082-.038.164-.08l.165-.082q.323-.164.648-.356q.258-.151.516-.316l.166-.111q.083-.052.165-.112l.166-.11l.087-.062l.238-.166c.223-.154.43-.312.642-.472l.019-.014l.333-.259c.456-.36.89-.723 1.281-1.065l.261-.23l.025-.022l.136-.12c.32-.288.606-.556.845-.779l.097-.094l.235-.223l.14-.137l.049-.05l.013-.013l.239-.24l.01-.01l.045-.04q.02-.022.053-.048l.018-.016l.047-.043l.252-.222l.142-.128q.106-.09.222-.202l.17-.149q.045-.038.091-.08l.178-.156l.262-.229l.138-.12c.541-.471 1.2-1.04 1.954-1.68l.31-.26l.512-.43l.522-.437c.684-.567 1.42-1.17 2.198-1.796l.51-.41q.655-.52 1.336-1.056q.272-.215.555-.427a143 143 0 0 1 4.677-3.466l.478-.332q.5-.347 1-.686l.303-.205q.896-.605 1.809-1.182l.302-.19l.3-.187q.45-.279.894-.547l.297-.176l.596-.347q.292-.17.583-.333l.117-.066l.462-.252q.288-.157.574-.304l.286-.146l.276-.14q.948-.477 1.928-.88q.135-.055.266-.112q.263-.11.522-.2q.26-.088.511-.179q.228-.075.445-.143l.048-.015q.117-.035.232-.065l.022-.007q.235-.066.471-.123h.013q.348-.084.68-.14q.113-.02.222-.035q.323-.048.648-.07q.205-.014.411-.013h.105q.207 0 .406.022c.06 0 .122.011.181.02h.025q.09.01.18.029c.058.012.117.02.175.034h.02c.057.013.11.029.17.045c.475.128.91.37 1.273.703l.032.032l.063.062l.063.066a6.9 6.9 0 0 1 1.221 1.779l.049.11q.16.374.247.77c.162.734.118 1.5-.127 2.211q-.157.465-.387.899l-.102.184a10.3 10.3 0 0 1-1.366 1.805l-.112.118q-.368.39-.762.754q-.126.118-.256.235l-.132.12q-.411.363-.837.71q-.075.059-.149.121q-.295.24-.613.482a53 53 0 0 1-2.226 1.613q-.667.455-1.38.923q-1.327.87-2.676 1.706q-.388.241-.787.484c-2.445 1.505-5.156 3.113-8.047 4.862l-.748.455q-1.23.75-2.32 1.43l-.367.232l-.693.445q-.412.26-.802.514q-.294.189-.576.373l-.37.244q-.27.176-.538.357l-.174.11q-.276.184-.537.363l-.285.194l-.334.233l-.309.215q-.73.512-1.445 1.046l-.167.127q-.281.214-.544.422l-.229.182q-.578.465-1.05.89l-.154.142q-.134.121-.258.241l-.17.165l-.08.08q-.268.267-.52.548l-.081.095a8 8 0 0 0-.482.611l-.063.09a5.3 5.3 0 0 0-.426.746l-.042.09l-.026.064l-.022.054l-.028.076c-.009.026-.026.072-.036.112a3 3 0 0 0-.113.456l-.013.084l-.01.075l-.006.074v.39q-.002.049.008.1q0 .03.006.06c0 .031.009.064.012.097l.024.137v.006q.012.066.028.13q.017.068.037.139q.06.211.144.415c0 .01.008.021.012.031l.045.102q.091.213.204.415l.078.14l.082.142l.086.142l.05.066l.028.03l.03.027l.034.026q.034.024.07.044q.038.017.08.033q.045.015.09.026c.717.162 2.19-.432 4.149-1.466l.352-.187l.595-.324l.292-.162c.206-.112.419-.236.634-.36l.394-.222c2.59-1.49 5.683-3.406 8.88-5.275q.45-.263.9-.523l.604-.386q.453-.26.905-.514a99 99 0 0 1 3.905-2.106l.59-.3q.59-.29 1.166-.566a52 52 0 0 1 2.256-1.005l.417-.169l.05-.02c2.206-.874 4.206-1.414 5.824-1.414q.526-.004 1.046.085h.01c.111.02.212.043.314.069h.019q.224.054.437.139q.17.062.328.147a3.1 3.1 0 0 1 1.227 1.12q.165.25.281.527q.069.157.128.333c.04.12.075.234.11.357a4.86 4.86 0 0 1-.074 2.866z"/><path fill="#ffd21e" d="M220.83 113.728v-.61c0-52.02-42.163-94.197-94.197-94.197c-52.02 0-94.21 42.177-94.21 94.198l-.002.204v.405q.01.303.008.608l.007.447l.002.162l.007.221q.005.179.006.357l.012.483l.02.568l.006.187l.025.588v.027l.035.687v.018q.019.353.04.703q.019.326.04.65l.005.04q.016.276.037.556l.004.048q.019.27.04.537l.003.035l.025.311q.111 1.344.261 2.686l.006.056l.075.656l.086.692a85 85 0 0 0 .304 2.206l.006.034q.14.937.301 1.87q.464 2.706 1.09 5.38l.005.029l.04.168l.114.478l.069-.083c2.734-3.27 6.657-5.072 11.047-5.072c3.517 0 7.127 1.163 10.743 3.456c2.4 1.524 5.052 4.224 7.782 7.618c2.525-3.509 6.066-5.84 10.115-6.476a15 15 0 0 1 2.335-.185c9.244 0 14.817 8.023 16.918 15.24c1.037 2.438 6.047 13.536 13.598 21.057c11.48 11.47 14.357 23.307 8.672 35.973h.018q.582.064 1.168.118q.349.035.697.065l.082.007q.256.024.513.044l.473.038q.674.052 1.355.096l.358.021l.284.016l.178.01l.554.03l.152.006l.584.025l.648.025l.522.015l.087.004q.165.006.332.008l.118.003q1.1.026 2.199.026h.778l.557-.006q.204-.01.409-.008h.216l.188-.003q.11-.005.221-.005h.223l.436-.013l.656-.022l.724-.031l.621-.03l.223-.013l.33-.018l.194-.011l.146-.01l.667-.044q.334-.02.668-.048l.604-.048l.426-.036l.466-.042q.719-.067 1.431-.142q.454-.05.906-.103l.531-.063c-5.592-12.617-2.697-24.4 8.736-35.824c7.535-7.53 12.542-18.633 13.587-21.07c2.104-7.216 7.667-15.24 16.917-15.24q1.175.002 2.335.186c4.046.636 7.587 2.968 10.117 6.476c2.73-3.395 5.382-6.095 7.781-7.619c3.616-2.293 7.228-3.455 10.742-3.455c3.874 0 7.385 1.404 10.037 3.98q.218-.973.42-1.95q.123-.609.242-1.222q.147-.754.274-1.512q.033-.205.072-.411q.06-.321.11-.644l.014-.082l.088-.563l.087-.57l.002-.007l.103-.718q.038-.272.074-.546l.015-.105l.077-.594l.064-.506q.058-.5.112-1q.024-.2.043-.402l.013-.108q.034-.333.064-.666l.05-.517q.154-1.718.251-3.441v-.008l.034-.609l.006-.136l.025-.578q.014-.327.026-.66v-.017l.006-.16a9 9 0 0 0 .011-.409l.003-.056q.009-.191.01-.389l.003-.112q.007-.195.008-.39l.002-.11q.007-.25.008-.5zm-117.553 94.11c7.459-10.941 6.93-19.155-3.306-29.385s-16.196-25.197-16.196-25.197s-2.224-8.691-7.296-7.892c-5.071.798-8.792 13.786 1.826 21.729c10.618 7.949-2.112 13.337-6.199 5.88c-4.088-7.462-15.24-26.64-21.032-30.306c-5.785-3.668-9.854-1.612-8.49 5.948c.678 3.753 6.977 10.157 12.866 16.134c5.971 6.073 11.516 11.71 10.332 13.699c-2.353 3.962-10.64-4.656-10.64-4.656s-25.955-23.617-31.599-17.464c-5.207 5.672 2.823 10.494 15.203 17.924q1.58.949 3.246 1.956c14.159 8.572 15.265 10.833 13.251 14.07c-.742 1.2-5.482-1.646-11.311-5.147c-9.939-5.966-23.046-13.835-24.898-6.791c-1.603 6.094 8.038 9.828 16.78 13.213c7.285 2.822 13.947 5.402 12.965 8.905c-1.015 3.631-6.52.603-12.542-2.708c-6.756-3.718-14.158-7.792-16.582-3.195c-4.58 8.689 31.586 18.919 31.884 18.993c11.684 3.031 41.356 9.453 51.735-5.746zm48.055 0c-7.46-10.941-6.93-19.155 3.306-29.385s16.196-25.197 16.196-25.197s2.223-8.691 7.294-7.892c5.072.798 8.794 13.786-1.826 21.729c-10.619 7.943 2.112 13.337 6.2 5.88c4.088-7.462 15.24-26.64 21.02-30.306s9.855-1.612 8.492 5.948c-.678 3.753-6.978 10.158-12.866 16.147c-5.97 6.07-11.515 11.708-10.33 13.698c2.351 3.963 10.646-4.66 10.646-4.66s25.954-23.618 31.598-17.465c5.207 5.672-2.824 10.495-15.203 17.925a847 847 0 0 0-3.245 1.954c-14.158 8.57-15.265 10.833-13.25 14.071c.741 1.198 5.481-1.647 11.31-5.146c9.939-5.967 23.045-13.835 24.898-6.793c1.602 6.094-8.04 9.83-16.781 13.213c-7.285 2.822-13.947 5.401-12.965 8.905c1.015 3.631 6.518.602 12.53-2.71c6.755-3.717 14.158-7.792 16.582-3.194c4.579 8.695-31.586 18.919-31.884 18.993c-11.685 3.04-41.356 9.461-51.723-5.737z"/><path fill="#32343d" d="M157.311 87.475c1.468.52 2.56 2.102 3.6 3.606c1.405 2.035 2.712 3.927 4.719 2.86a13.545 13.545 0 0 0 7.128-13.266a13.55 13.55 0 0 0-5.935-9.956a13.56 13.56 0 0 0-18.015 2.634a13.57 13.57 0 0 0-3.028 7.262a13.56 13.56 0 0 0 1.517 7.721c.93 1.75 2.994.925 5.171.054c1.708-.683 3.486-1.394 4.843-.915m-63.867.001c-1.468.52-2.562 2.102-3.6 3.606c-1.406 2.034-2.713 3.927-4.72 2.86a13.55 13.55 0 0 1-6.92-9.295a13.56 13.56 0 0 1 2.789-11.248a13.557 13.557 0 0 1 23.986 7.216a13.55 13.55 0 0 1-1.52 7.721c-.932 1.75-2.995.924-5.173.053c-1.707-.683-3.484-1.394-4.842-.914zm53.985 58.112c10.122-7.975 13.835-20.995 13.835-29.012c0-6.34-4.266-4.345-11.094-.965l-.384.191c-6.269 3.104-14.618 7.236-23.767 7.236c-9.16 0-17.502-4.133-23.767-7.237c-7.049-3.492-11.47-5.682-11.47.776c0 8.272 3.955 21.852 14.817 29.746a23.55 23.55 0 0 1 14.386-12.165c1.084-.323 2.2 1.543 3.344 3.452c1.103 1.844 2.229 3.728 3.376 3.728c1.22 0 2.422-1.857 3.594-3.67c1.224-1.895 2.418-3.742 3.572-3.373a23.57 23.57 0 0 1 13.562 11.29z"/><path fill="#ff323d" d="M147.367 145.624c-5.272 4.154-12.279 6.94-21.405 6.94c-8.573 0-15.277-2.459-20.423-6.202a23.58 23.58 0 0 1 14.387-12.164c2.13-.635 4.384 7.18 6.718 7.18c2.5 0 4.908-7.765 7.168-7.043a23.6 23.6 0 0 1 13.561 11.29z"/><path fill="#ffad03" d="M69.217 98.762a8.8 8.8 0 0 1-6.623 1.335a8.81 8.81 0 0 1-6.939-6.931a8.82 8.82 0 0 1 1.328-6.626a8.812 8.812 0 0 1 15.96 6.615a8.8 8.8 0 0 1-3.726 5.607m126.044 0a8.8 8.8 0 0 1-6.623 1.335a8.81 8.81 0 0 1-6.939-6.931a8.812 8.812 0 1 1 13.562 5.596"/></svg>',
	// Official Agent Provider artwork from dsh-acp-adapter (assets/agent-icons/icons.json).
	'google-ai-plan': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><mask height="23" id="ph-ag-0" maskUnits="userSpaceOnUse" width="24" x="0" y="1"><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z" fill="#fff"></path></mask><g mask="url(#ph-ag-0)"><g filter="url(#ph-ag-1)"><path d="M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z" fill="#FFE432"></path></g><g filter="url(#ph-ag-2)"><path d="M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z" fill="#FC413D"></path></g><g filter="url(#ph-ag-3)"><path d="M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z" fill="#00B95C"></path></g><g filter="url(#ph-ag-4)"><path d="M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z" fill="#00B95C"></path></g><g filter="url(#ph-ag-5)"><path d="M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z" fill="#00B95C"></path></g><g filter="url(#ph-ag-6)"><path d="M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z" fill="#3186FF"></path></g><g filter="url(#ph-ag-7)"><path d="M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z" fill="#FBBC04"></path></g><g filter="url(#ph-ag-8)"><path d="M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z" fill="#3186FF"></path></g><g filter="url(#ph-ag-9)"><path d="M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z" fill="#749BFF"></path></g><g filter="url(#ph-ag-10)"><path d="M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z" fill="#FC413D"></path></g><g filter="url(#ph-ag-11)"><path d="M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z" fill="#FFEE48"></path></g></g><defs><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="17.587" id="ph-ag-1" width="19.838" x="-3.288" y="-11.917"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="1.117"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="38.565" id="ph-ag-2" width="38.9" x="4.251" y="-13.493"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="5.4"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="36.517" id="ph-ag-3" width="40.955" x="-21.889" y="-10.592"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="4.591"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="36.517" id="ph-ag-4" width="40.955" x="-21.889" y="-10.592"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="4.591"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="36.595" id="ph-ag-5" width="36.632" x="-19.099" y="-10.278"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="4.591"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="34.087" id="ph-ag-6" width="33.533" x=".981" y="8.758"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="4.363"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="35.276" id="ph-ag-7" width="35.978" x="-6.143" y="-21.659"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="3.954"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="46.523" id="ph-ag-8" width="45.114" x="-11.96" y="-.46"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="3.531"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="24.054" id="ph-ag-9" width="25.094" x="10.485" y=".58"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="3.159"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="30.007" id="ph-ag-10" width="33.508" x="5.833" y="-12.467"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="2.669"></feGaussianBlur></filter><filter color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" height="26.151" id="ph-ag-11" width="22.194" x="-8.355" y="-8.876"><feFlood flood-opacity="0" result="BackgroundImageFix"></feFlood><feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape"></feBlend><feGaussianBlur result="effect1_foregroundBlur_977_115" stdDeviation="3.303"></feGaussianBlur></filter></defs></svg>',
	'github-copilot': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M7.99816 14.2779C12.0678 14.2779 14.9997 11.6274 14.9997 10.9574V9.3189C14.939 8.77306 14.4165 7.82349 13.6074 7.48636C13.5959 7.42498 13.5859 7.36153 13.5756 7.29542C13.5506 7.13548 13.5231 6.95977 13.4649 6.75954C13.6409 6.31508 13.6873 5.81187 13.6873 5.31135C13.6873 4.54947 13.5757 3.76321 13.0811 3.13712C12.5745 2.4959 11.7737 2.15372 10.6972 2.03411C9.64215 1.91688 8.71828 2.06409 8.12157 2.70342C8.07827 2.74981 8.0345 2.79812 7.99655 2.84746C7.95861 2.79812 7.91805 2.74981 7.87475 2.70342C7.27804 2.06409 6.35416 1.91688 5.29908 2.03411C4.22263 2.15372 3.42181 2.4959 2.91521 3.13712C2.42057 3.76321 2.30905 4.54947 2.30905 5.31135C2.30905 5.81187 2.35539 6.31508 2.53142 6.75954C2.47323 6.95977 2.44574 7.13542 2.42072 7.29536C2.41037 7.3615 2.40044 7.42496 2.38893 7.48636C1.57983 7.82349 1.05728 8.77306 0.996582 9.3189V10.9574C0.996582 11.6274 3.92849 14.2779 7.99816 14.2779ZM10.5523 3.33859C9.63863 3.23707 9.25001 3.41798 9.0811 3.59896C8.90273 3.79007 8.76738 4.19254 8.86971 5.0112C8.94909 5.64627 9.13423 6.08757 9.41018 6.36929C9.67188 6.63645 10.0966 6.8426 10.8435 6.8426C11.6506 6.8426 11.9631 6.66867 12.1051 6.51046C12.2619 6.33577 12.3748 6.00462 12.3748 5.31135C12.3748 4.64141 12.2675 4.22455 12.0513 3.95077C11.8469 3.69214 11.4446 3.43773 10.5523 3.33859ZM6.91639 3.59896C6.74748 3.41798 6.35886 3.23707 5.44518 3.33859C4.55289 3.43773 4.15058 3.69214 3.94624 3.95077C3.72994 4.22455 3.62271 4.64141 3.62271 5.31135C3.62271 6.00462 3.73563 6.33577 3.89239 6.51046C4.03436 6.66867 4.34693 6.8426 5.15396 6.8426C5.90092 6.8426 6.32561 6.63645 6.58731 6.36929C6.86326 6.08757 7.0484 5.64627 7.12778 5.0112C7.23011 4.19254 7.09476 3.79007 6.91639 3.59896ZM7.99818 12.9788C9.99307 12.9788 12.0088 12.0076 12.3748 11.7248V8.00133L12.3546 7.90026C11.9257 8.08369 11.4142 8.1551 10.8435 8.1551C9.84049 8.1551 9.04148 7.86851 8.47257 7.28773C8.28092 7.09208 8.12536 6.87308 7.99978 6.6378C7.8742 6.87308 7.71544 7.09208 7.52378 7.28773C6.95488 7.86851 6.15587 8.1551 5.15283 8.1551C4.58212 8.1551 4.07068 8.08369 3.6418 7.90026L3.62158 8.00133V11.7248C3.98755 12.0076 6.00329 12.9788 7.99818 12.9788Z" fill="currentColor"/><path d="M6.46854 9.0301C6.83097 9.0301 7.12479 9.32391 7.12479 9.68635V10.9988C7.12479 11.3613 6.83097 11.6551 6.46854 11.6551C6.1061 11.6551 5.81229 11.3613 5.81229 10.9988V9.68635C5.81229 9.32391 6.1061 9.0301 6.46854 9.0301Z" fill="currentColor"/><path d="M10.1873 9.68635C10.1873 9.32391 9.89347 9.0301 9.53104 9.0301C9.1686 9.0301 8.87479 9.32391 8.87479 9.68635V10.9988C8.87479 11.3613 9.1686 11.6551 9.53104 11.6551C9.89347 11.6551 10.1873 11.3613 10.1873 10.9988V9.68635Z" fill="currentColor"/></svg>',
	kiro: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="currentColor" fill-rule="evenodd" d="M17.383 5.422a7.556 7.556 0 0 1 6.008 3.805c.148.257.406.796.52 1.085.394 1 .632 2.157.769 3.75.035.38.05 1.965.023 2.407-.125 2.168-.625 4.183-1.515 6.078a9.77 9.77 0 0 1-.801 1.437c-.93 1.305-2.320 2.332-3.480 2.570-.895.184-1.602-.1-2.048-.827a3.420 3.420 0 0 1-.25-.528c-.035-.097-.062-.129-.086-.09-.003.008-.09.075-.191.153-.95.722-2.02 1.175-3.059 1.293-.273.03-.859.023-1.085-.016-.715-.121-1.286-.441-1.649-.93a2.563 2.563 0 0 1-.328-.632c-.117-.36-.156-.813-.117-1.227.054-.55.226-1.184.484-1.766a.48.48 0 0 0 .043-.117 2.11 2.11 0 0 0-.137.055c-.363.16-.898.305-1.308.351-.844.098-1.426-.14-1.715-.699-.106-.203-.149-.39-.16-.676-.008-.261.008-.43.066-.656.059-.23.121-.367.403-.89.382-.72.492-.946.636-1.348.328-.899.48-1.723.688-3.754.148-1.469.254-2.14.433-2.766.028-.09.078-.277.114-.414.796-3.074 3.113-5.183 6.148-5.601.129-.016.309-.04.399-.047.238-.016.96-.02 1.195 0ZM16.754 11.336a.815.815 0 0 0-.375.219c-.176.18-.293.441-.356.804-.039.235-.058.602-.039.868.028.406.082.64.204.894.128.262.304.426.546.496.106.031.383.031.5 0 .422-.113.703-.531.801-1.191a4.822 4.822 0 0 0-.012-.95c-.062-.378-.183-.675-.359-.863a.808.808 0 0 0-.648-.293.804.804 0 0 0-.262.016ZM20.375 11.328a1.01 1.01 0 0 0-.363.188c-.164.144-.293.402-.364.718-.05.23-.07.426-.07.743 0 .32.02.511.07.742.11.496.352.808.688.898.121.031.379.031.5 0 .402-.105.68-.5.781-1.11.035-.198.047-.648.024-.87-.063-.63-.293-1.059-.649-1.23a1.513 1.513 0 0 0-.219-.079 1.362 1.362 0 0 0-.398 0Z"/></svg>',
	devin: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 263 300"><path fill="currentColor" d="M1.84577e-10 100.797V38.6224C1.88813e-05 35.8899 1.45777 33.365 3.82414 31.9988L57.6539 0.920185C60.0203 -0.446051 62.9358 -0.446051 65.3022 0.920185L119.132 31.9988C121.498 33.3651 122.956 35.8899 122.956 38.6224V70.375C123.192 80.9262 128.769 91.103 138.577 96.7655C148.384 102.428 159.986 102.169 169.242 97.0979L196.74 81.2217C199.107 79.8554 202.022 79.8554 204.388 81.2217L258.218 112.3C260.585 113.667 262.042 116.191 262.042 118.924V181.081C262.042 183.814 260.585 186.339 258.218 187.705L204.388 218.783C202.022 220.15 199.107 220.15 196.74 218.783L169.464 203.036C160.173 197.847 148.465 197.536 138.579 203.244C128.772 208.906 123.195 219.083 122.959 229.634V261.378C122.959 264.111 121.501 266.635 119.135 268.002L65.3048 299.08C62.9384 300.447 60.0229 300.447 57.6566 299.08L3.82673 268.002C1.46036 266.635 0.00260562 264.111 0.00260562 261.378V199.221C0.0026245 196.488 1.46038 193.963 3.82675 192.597L57.6565 161.519C60.0229 160.152 62.9384 160.152 65.3048 161.519L92.8656 177.431C102.11 182.467 113.679 182.711 123.463 177.062C133.349 171.355 138.934 161.06 139.086 150.419C138.85 139.868 133.274 128.601 123.466 122.938C113.658 117.276 102.056 117.534 92.8007 122.606L65.1758 138.645C62.7991 140.025 59.8649 140.024 57.4894 138.642L3.80216 107.407C1.44816 106.038 -1.88809e-05 103.52 1.84577e-10 100.797Z"/></svg>',
	qoder: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path d="M376.91904 130.12992c-66.9696 17.45408-106.24 40.54528-153.5744 89.41056-49.21856 51.01568-80.41984 111.69792-91.17696 176.9472-5.376 33.82784-5.64736 179.35872-0.26624 209.16224 9.41056 51.28192 36.57728 97.46944 73.69216 124.31872 19.6352 14.49984 297.99936 159.75936 320.59392 167.54688 16.13824 5.63712 26.624 7.24992 53.79072 8.32 29.58336 1.0752 37.11488 0.27136 62.39744-5.90336 28.50816-6.71232 62.1312-18.52928 79.88224-28.19584l9.14432-4.83328 25.81504 12.0832c22.3232 10.4704 28.77952 12.34944 47.87712 13.42464 20.1728 1.0752 23.3984 0.5376 39.26528-6.97856 20.1728-9.40032 36.57728-24.704 45.45536-42.96192L896 829.8496V427.09504l-6.18496-21.4784c-12.91264-45.1072-36.31104-80.55296-67.77856-104.18176-21.7856-16.37888-301.76768-163.7888-325.43232-171.5712-13.45024-4.3008-26.09152-5.90848-53.79072-6.71744-33.35168-0.80384-38.7328-0.26624-65.8944 6.98368z m99.51232 69.00736c11.29472 3.75808 142.54592 71.69024 147.38432 75.9808 1.08032 1.0752-3.2256 3.49184-9.41056 5.376-22.3232 6.7072-69.12 33.024-93.06112 52.62336-64.54784 53.16608-110.26944 132.9152-121.2928 211.85024-3.23072 23.6288-3.76832 176.4096-0.54272 195.47136 1.0752 7.24992 1.6128 12.88704 1.0752 12.88704-0.80384 0-33.88416-17.18272-73.9584-38.39488-80.41984-42.15296-94.94528-52.62848-109.19936-79.2064-15.05792-27.92448-16.67584-41.08288-16.67584-133.9904 0-92.89728 1.34656-104.71424 16.13824-142.30528 34.42688-89.41056 110.27456-151.16288 203.0592-165.66272 13.184-1.87904 43.30496 0.80384 56.48384 5.37088z m260.88448 139.35104c45.45536 11.81184 75.84768 45.37856 84.992 93.70624 2.95936 15.3088 3.2256 377.51808 0.26624 381.81376-1.0752 1.6128-4.57216 4.29568-7.79776 6.17472-5.10976 2.41664-11.02848 0.5376-41.4208-13.15328-20.43904-9.40032-39.26528-16.11264-44.37504-16.11264-5.64736 0-19.0976 5.37088-36.57728 14.49984-28.24192 14.76608-64.8192 26.58304-93.59872 29.80352-33.88928 4.02944-73.15456-10.20416-96.55296-34.90304-15.06304-15.8464-21.7856-28.73344-28.50816-53.70368-7.26528-28.72832-6.72768-30.06976 18.0224-48.32768 49.4848-36.52096 94.6688-98.81088 115.10784-159.49312 11.83232-35.1744 13.71648-50.74944 15.32928-118.94784l1.34656-66.31936 16.94208-5.64224c40.3456-13.42464 69.92896-16.37376 96.82432-9.3952z m-187.72992 110.08512c-1.6128 40.00768-6.99392 62.29504-23.3984 96.6656-10.75712 22.5536-36.31104 59.06944-49.75616 71.15264l-7.26016 6.71232 1.0752-40.27904c1.34144-34.36544 2.41664-43.4944 8.87296-63.09376 12.6464-38.66624 32.54272-74.37824 58.09664-103.10656 9.50272-10.74176 13.62432-0.09216 12.36992 31.9488z" fill="currentColor"></path></svg>',
	auggie: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><path fill="currentColor" d="M9.972 13.193h2.577q.187 0 .277-.09t.091-.294V10.47q0-.324.133-.59.135-.27.36-.424a1 1 0 0 1 .099-.06 1 1 0 0 1-.1-.058 1.1 1.1 0 0 1-.359-.424 1.3 1.3 0 0 1-.133-.59v-2.33q0-.202-.091-.293t-.277-.089H9.972a.38.38 0 0 1-.294-.124.4.4 0 0 1-.108-.281q.002-.176.131-.293a.46.46 0 0 1 .313-.111h2.775c.36 0 .642.097.836.288q.293.29.294.832V8.24q0 .39.152.562.148.168.555.178a.4.4 0 0 1 .27.128.41.41 0 0 1 .104.287.44.44 0 0 1-.1.282.34.34 0 0 1-.277.132c-.266.006-.452.066-.55.177q-.151.174-.152.573v2.318c0 .235-.043.44-.128.607a.85.85 0 0 1-.389.387 1.3 1.3 0 0 1-.534.124V14h-2.854a.45.45 0 0 1-.315-.118.38.38 0 0 1-.129-.286q0-.164.109-.282a.38.38 0 0 1 .293-.123zM1.103 9.108a.4.4 0 0 1 .276-.128q.4-.008.55-.177.15-.173.151-.562V5.923q.002-.543.294-.832c.195-.191.477-.288.836-.288h2.775q.188 0 .313.111a.37.37 0 0 1 .131.293.4.4 0 0 1-.108.281.38.38 0 0 1-.293.123H3.45q-.186 0-.277.09t-.092.292v2.33c0 .213-.044.413-.133.59a1.1 1.1 0 0 1-.359.424 1 1 0 0 1-.1.059 1 1 0 0 1 .1.059q.225.156.359.423t.133.59v2.34q0 .203.092.293.088.09.277.089h2.577a.38.38 0 0 1 .294.123q.108.12.108.281a.38.38 0 0 1-.13.286.45.45 0 0 1-.314.118l-2.775-.003a1.4 1.4 0 0 1-.613-.126.87.87 0 0 1-.388-.387 1.34 1.34 0 0 1-.129-.608v-2.318q0-.4-.151-.572-.151-.168-.55-.177a.35.35 0 0 1-.278-.132.42.42 0 0 1-.102-.28q0-.173.103-.287"/><path fill="currentColor" d="M5.437 10.36a.986.986 0 0 1-.994-.975c0-.538.446-.976.994-.976s.994.438.994.976a.986.986 0 0 1-.994.976M10.562 8.41c.548 0 .994.437.994.975a.986.986 0 0 1-.994.976.986.986 0 0 1-.994-.976c0-.538.446-.976.994-.976M8.74 2c.37 0 .446.15.446.275v.034q0 .034-.009.201-.01.162-.017.549-.018.378-.044 1.06c0 .106-.065.233-.375.233-.311 0-.376-.126-.376-.23l-.07-1.835v-.003c0-.13.078-.284.446-.284M7.256 2c.369 0 .446.15.446.275v.034q0 .034-.01.201-.007.162-.017.549-.017.378-.043 1.06c0 .106-.065.233-.376.233-.31 0-.375-.126-.375-.23l-.07-1.835v-.003C6.81 2.154 6.887 2 7.256 2"/></svg>',
	amp: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" fill="none"><defs><linearGradient id="ph-amp-background" x1="512" y1="0" x2="512" y2="1024" gradientUnits="userSpaceOnUse"><stop stop-color="#2C3A2A"/><stop offset="0.38" stop-color="#13261C"/><stop offset="0.68" stop-color="#071C17"/><stop offset="1" stop-color="#061615"/></linearGradient><radialGradient id="ph-amp-right-side" cx="0" cy="0" r="1" gradientTransform="translate(980 300) scale(420 260)" gradientUnits="userSpaceOnUse"><stop stop-color="#526044" stop-opacity="0.45"/><stop offset="1" stop-color="#48503A" stop-opacity="0"/></radialGradient><radialGradient id="ph-amp-below-p" cx="0" cy="0" r="1" gradientTransform="translate(675 690) rotate(2) scale(250 160)" gradientUnits="userSpaceOnUse"><stop stop-color="#504829" stop-opacity="0.2"/><stop offset="1" stop-color="#504829" stop-opacity="0"/></radialGradient><radialGradient id="ph-amp-lower-center" cx="0" cy="0" r="1" gradientTransform="translate(692 900) rotate(-4) scale(235 190)" gradientUnits="userSpaceOnUse"><stop stop-color="#364F28" stop-opacity="0.16"/><stop offset="1" stop-color="#364F28" stop-opacity="0"/></radialGradient><filter id="ph-amp-wordmark-shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="11" stdDeviation="8" flood-color="#000000" flood-opacity="0.5"/></filter></defs><g><rect width="1024" height="1024" fill="url(#ph-amp-background)"/><rect width="1024" height="1024" fill="url(#ph-amp-right-side)"/><rect width="1024" height="1024" fill="url(#ph-amp-below-p)"/><rect width="1024" height="1024" fill="url(#ph-amp-lower-center)"/></g><g filter="url(#ph-amp-wordmark-shadow)"><path transform="translate(113 302.27) scale(2.8362989324)" d="M236.014 20C260.431 20.0001 280.602 37.4115 280.603 64.7432C280.602 93.5337 260.065 114.166 233.52 114.166C224.158 114.166 215.639 112.422 208.63 108.49C202.886 105.27 198.203 100.605 194.919 94.3379L188.115 141.822L187.946 143.016H174.214L174.448 141.423L191.772 22.4941H205.372L203.937 31.3369C212.143 23.8608 223.2 20.0002 236.014 20ZM47.082 20.1543C56.4435 20.1543 65.0012 21.8991 72.0488 25.8486C77.8222 29.0831 82.5323 33.7713 85.8271 40.085L88.1201 23.6924L88.2861 22.4932H101.863L89.1611 110.633L88.9873 111.826H75.4092L76.7227 102.855C68.5854 110.456 57.3981 114.323 44.5889 114.323C20.1709 114.323 0.000167223 96.9087 0 69.5771C0.000149745 40.7854 20.54 20.1549 47.082 20.1543ZM116.234 110.636L116.061 111.827H102.485L115.351 23.6855L115.521 22.4941H129.083L116.234 110.636ZM140.673 110.636L140.499 111.827H126.924L139.789 23.6855L139.96 22.4941H153.521L140.673 110.636ZM177.958 22.4941L165.108 110.636L164.935 111.827H151.36L164.225 23.6855L164.396 22.4941H177.958ZM48.4854 31.9844C27.8638 31.985 14.0133 48.3799 14.0127 68.9521C14.0127 77.7907 16.8094 86.1771 22.3145 92.334C27.7973 98.4657 36.0631 102.493 47.2402 102.493C67.8534 102.493 81.7122 85.9487 81.7129 65.3682C81.7129 55.4076 78.2493 47.0792 72.4131 41.2441C66.5794 35.4088 58.2871 31.9844 48.4854 31.9844ZM233.362 31.8291C212.749 31.8297 198.89 48.3716 198.89 68.9521C198.89 78.9123 202.356 87.2403 208.189 93.0742C214.023 98.9107 222.315 102.336 232.116 102.336C252.738 102.335 266.589 85.9407 266.59 65.3682C266.59 56.5296 263.795 48.1424 258.29 41.9863C252.807 35.8551 244.542 31.8291 233.362 31.8291Z" fill="#DFDFC1"/></g></svg>',
	'factory-droid': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 900" fill="none"><path fill="currentColor" d="M622.037 192.524a10.58 10.58 0 0 1-4.056-2.001 10.573 10.573 0 0 1-3.98-7.89 10.595 10.595 0 0 1 .804-4.452c20.214-49.194 29.134-88.555 14.74-105.033-38.123-43.716-191.004 43.219-239.75 72.663a10.596 10.596 0 0 1-10.841.041 10.576 10.576 0 0 1-4.396-5.07c-20.491-49.089-42.031-83.233-63.865-84.714-57.871-3.96-104.516 165.624-118.17 220.895a10.574 10.574 0 0 1-1.993 4.057 10.572 10.572 0 0 1-7.884 3.977 10.586 10.586 0 0 1-4.447-.802c-49.194-20.215-88.572-29.134-105.033-14.74-43.717 38.123 43.202 191.005 72.644 239.75a10.553 10.553 0 0 1 1.454 4.279 10.573 10.573 0 0 1-6.481 10.958c-49.072 20.491-83.216 42.031-84.715 63.864-3.944 57.871 165.624 104.516 220.913 118.171a10.566 10.566 0 0 1 5.658 3.601 10.57 10.57 0 0 1 2.355 6.281 10.58 10.58 0 0 1-.799 4.442c-20.214 49.194-29.134 88.572-14.739 105.033 38.121 43.717 191.021-43.202 239.767-72.644a10.566 10.566 0 0 1 15.238 5.027c20.489 49.072 42.013 83.216 63.862 84.715 57.871 3.944 104.516-165.624 118.153-220.913a10.603 10.603 0 0 1 9.895-8.021 10.566 10.566 0 0 1 4.449.808c49.193 20.214 88.553 29.116 105.032 14.738 43.718-38.121-43.219-191.022-72.663-239.767a10.602 10.602 0 0 1 1.326-12.655 10.604 10.604 0 0 1 3.703-2.582c49.089-20.49 83.233-42.031 84.714-63.863 3.96-57.871-165.624-104.516-220.895-118.153Zm-66.394-55.478c11.123 19.938-46.196 152.797-88.83 245.724a8.36 8.36 0 0 1-8.239 4.855 8.374 8.374 0 0 1-7.412-6.043c-17.219-60.42-36.899-131.411-57.957-191.675a10.557 10.557 0 0 1 4.924-12.759c52.586-28.721 142.568-66.86 157.514-40.102ZM303.635 153.49c21.953 6.233 75.365 140.709 110.92 236.564a8.364 8.364 0 0 1-2.394 9.249 8.364 8.364 0 0 1-9.504.978c-54.943-30.493-119.013-66.824-176.522-94.546a10.565 10.565 0 0 1-5.528-12.501c16.926-57.44 53.532-148.095 83.028-139.744ZM137.064 343.322c19.921-11.123 152.795 46.197 245.707 88.83a8.369 8.369 0 0 1-1.189 15.652c-60.401 17.219-131.411 36.899-191.675 57.957a10.552 10.552 0 0 1-12.742-4.925c-28.668-52.584-66.876-142.568-40.101-157.514Zm16.443 252.009c6.217-21.953 140.709-75.365 236.564-110.921a8.368 8.368 0 0 1 10.227 11.898c-30.511 54.945-66.842 119.014-94.563 176.507a10.548 10.548 0 0 1-5.229 5.075 10.544 10.544 0 0 1-7.271.468c-57.441-16.822-148.095-53.531-139.728-83.027ZM343.34 761.902c-11.14-19.922 46.197-152.796 88.829-245.707a8.383 8.383 0 0 1 5.713-4.66 8.38 8.38 0 0 1 7.182 1.664 8.371 8.371 0 0 1 2.758 4.184c17.217 60.403 36.898 131.412 57.957 191.675a10.558 10.558 0 0 1-4.942 12.743c-52.568 28.668-142.568 66.875-157.445 40.101h-.052Zm252.009-16.443c-21.971-6.216-75.383-140.709-110.939-236.564a8.37 8.37 0 0 1 11.916-10.228c54.926 30.494 119.014 66.842 176.506 94.563a10.538 10.538 0 0 1 5.527 12.502c-16.909 57.526-53.515 148.094-83.01 139.727Zm166.57-189.834c-19.938 11.141-152.796-46.197-245.724-88.83a8.367 8.367 0 0 1-2.993-12.892 8.378 8.378 0 0 1 4.182-2.759c60.419-17.218 131.41-36.899 191.675-57.958a10.577 10.577 0 0 1 12.758 4.943c28.652 52.568 66.86 142.569 40.102 157.496Zm-16.444-252.009c-6.232 21.971-140.709 75.383-236.562 110.94a8.371 8.371 0 0 1-10.229-11.917c30.495-54.926 66.825-119.012 94.547-176.505a10.555 10.555 0 0 1 12.5-5.528c57.441 16.909 148.096 53.516 139.744 83.01Z"/></svg>',
	junie: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" fill="none"><path d="M25 15H35V16.75C35 29 30.5001 35 16.5001 35H15V25H16.5001C22.6251 25 25 22.875 25 16.75V15Z" fill="currentColor"/><rect x="5" y="15" width="10" height="10" fill="currentColor"/><rect x="15" y="5" width="10" height="10" fill="currentColor"/></svg>',
	'muse-code': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M9.12 5.39C9.87 5.39 10.39 5.85 10.39 6.72C10.39 7.59 10.23 8.77 10.02 10.34C9.88 11.54 9.65 13.08 9.54 13.76C9.77 13.32 10.3 12.31 10.39 12.11C11.5 9.87 12.67 7.87 13.01 7.33C13.45 6.6 13.9 6.32 14.47 6.32C15.21 6.32 15.62 6.91 15.62 7.87C15.62 8.62 15.51 9.95 15.36 11.34C15.29 11.95 15.18 13.21 15.1 14.05C15.82 12.77 17.15 10.41 17.69 9.59C18.15 8.87 18.62 8.41 19.29 8.41C19.88 8.41 20.46 8.78 20.43 9.8C20.36 11.31 20.15 14.53 20.05 16.01C20.85 14.83 21.55 13.7 21.9 13.12C22.23 12.57 22.55 12.11 23.15 12.11C23.66 12.11 24 12.45 24 13.02C24 13.59 23.59 14.29 23.23 14.92C22.87 15.55 22.16 16.59 21.73 17.13C21.32 17.65 21.03 17.97 20.75 18.18C20.41 18.46 20.06 18.61 19.54 18.61C19.08 18.61 18.7 18.46 18.44 18.18C18.16 17.89 18.03 17.46 18.01 16.94C18 16.41 18.06 15.44 18.15 14.58C18.23 13.57 18.33 12.61 18.4 11.96C17.68 13.28 16.17 16 15.49 17.07C14.83 18.12 14.52 18.48 13.82 18.48C13.11 18.48 12.82 17.99 12.8 17.23C12.79 16.41 13.39 11.58 13.61 9.88C13.24 10.64 12.43 12.34 11.93 13.36C11.42 14.41 10.55 16.17 9.94 17.2C9.5 17.94 8.98 18.48 8.24 18.48C7.5 18.48 7.16 17.9 7.16 17.08C7.16 16.26 7.3 15.05 7.57 13.39C7.66 12.79 8.17 9.58 8.4 8.16C8.08 8.66 7.6 9.42 7.27 9.87C6.9 10.37 6.6 10.57 6.18 10.57C5.93 10.57 5.72 10.45 5.57 10.31C5.39 10.14 5.28 9.9 5.28 9.64C5.28 9.27 5.38 8.95 5.87 8.29C6.37 7.58 6.95 6.82 7.45 6.3C8.02 5.71 8.51 5.39 9.12 5.39Z"/><path fill="currentColor" d="M0.98 6.3C1.54 6.3 1.85 6.63 2.31 7.32C2.76 8.01 4.16 10.1 4.62 10.82C5.04 11.49 5.22 11.81 5.22 12.29C5.22 12.76 4.97 13.23 4.51 14.03C4.05 14.74 2.76 16.77 2.31 17.46C1.85 18.15 1.53 18.48 0.97 18.48C0.35 18.48 0 18.01 0 17.54C0 17.08 0.27 16.76 0.59 16.28C1.22 15.35 2.71 13.06 3.18 12.39C2.69 11.66 1.08 9.29 0.61 8.58C0.29 8.1 0 7.72 0 7.24C0 6.76 0.35 6.3 0.98 6.3Z"/></svg>',
}
PROVIDER_LOGOS.chatgpt = PROVIDER_LOGOS.openai
// External Agent Providers reuse the vendor artwork already inlined above.
PROVIDER_LOGOS.codebuddy = PROVIDER_LOGOS.workbuddy
const PROVIDER_MARKS = {
	'opencode-go': { mark: 'OC', hue: 158 },
	'opencode-zen': { mark: 'OZ', hue: 172 },
	deepseek: { mark: 'DS', hue: 224 },
	openrouter: { mark: 'OR', hue: 270 },
	openai: { mark: 'OA', hue: 165 },
	anthropic: { mark: 'AN', hue: 24 },
	google: { mark: 'G', hue: 217 },
	groq: { mark: 'GQ', hue: 6 },
	mistral: { mark: 'MI', hue: 36 },
	xai: { mark: 'XA', hue: 206 },
	'grok-build': { mark: 'GB', hue: 250 },
	chatgpt: { mark: 'CG', hue: 165 },
	'huawei-maas': { mark: 'HW', hue: 352 },
	workbuddy: { mark: 'WB', hue: 195 },
	zai: { mark: 'ZA', hue: 232 },
	'zai-coding-cn': { mark: 'ZC', hue: 242 },
	moonshotai: { mark: 'MS', hue: 278 },
	'kimi-coding': { mark: 'KM', hue: 284 },
	'qwen-token-plan': { mark: 'QW', hue: 265 },
	minimax: { mark: 'MM', hue: 340 },
	cerebras: { mark: 'CE', hue: 18 },
	together: { mark: 'TO', hue: 136 },
	fireworks: { mark: 'FW', hue: 298 },
	nvidia: { mark: 'NV', hue: 108 },
	huggingface: { mark: 'HF', hue: 44 },
	'google-ai-plan': { mark: 'AG', hue: 217 },
	'github-copilot': { mark: 'GH', hue: 212 },
	codebuddy: { mark: 'CB', hue: 195 },
	kiro: { mark: 'KI', hue: 286 },
	devin: { mark: 'DV', hue: 236 },
	qoder: { mark: 'QD', hue: 188 },
	auggie: { mark: 'AG', hue: 142 },
	amp: { mark: 'AM', hue: 16 },
	'factory-droid': { mark: 'FD', hue: 28 },
	junie: { mark: 'JN', hue: 128 },
	'muse-code': { mark: 'MC', hue: 300 },
}

/**
 * A stable two-letter mark and hue for one provider card. Known presets carry their
 * own entry; custom ids hash into the remaining hue circle so the same id looks the
 * same across reloads without storing extra settings.
 */
function providerIdentity(id, name) {
	const known = PROVIDER_MARKS[id]
	if (known !== undefined) return known
	const words = String(id).split(/[^A-Za-z0-9]+/).filter((word) => word.length > 0)
	let mark = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '').slice(0, 2)
	if (mark.length === 0) mark = String(name ?? '').trim().slice(0, 1)
	if (mark.length === 0) mark = '?'
	let hash = 2166136261
	for (const char of String(id)) {
		hash ^= char.codePointAt(0)
		hash = Math.imul(hash, 16777619)
	}
	return { mark: mark.toUpperCase(), hue: (hash >>> 0) % 360 }
}
/** Brand logo (official inline SVG) or stable monogram for any provider or Agent Provider. */
function ProviderMark({ id, name }) {
	const identity = providerIdentity(id, name)
	const logo = PROVIDER_LOGOS[id]
	return logo === undefined
		? h('span', { className: 'pu-providerMark', 'aria-hidden': 'true', style: { '--pu-mark-color': 'hsl(' + identity.hue + ' 68% 48%)' } }, identity.mark)
		: h('span', { className: 'pu-providerMark', 'data-logo': id, 'aria-hidden': 'true', dangerouslySetInnerHTML: { __html: logo } })
}
/** Outline status glyphs sized like the host panel's 16px row icons. */
		function StatusGlyph({ tone }) {
			if (tone === 'ok') {
				return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
					h('circle', { cx: 8, cy: 8, r: 6.25, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
					h('path', { d: 'm5.2 8.2 1.9 1.9 3.7-4.1', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round' }))
			}
			if (tone === 'info') {
				return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
					h('circle', { cx: 8, cy: 8, r: 6.25, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25 }),
					h('path', { d: 'M8 7.2v3.4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round' }),
					h('circle', { cx: 8, cy: 5.2, r: 0.7, fill: 'currentColor' }))
			}
			return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
				h('path', {
					d: 'M7.13 2.77a1 1 0 0 1 1.74 0l5.1 9.02a1 1 0 0 1-.87 1.5H2.9a1 1 0 0 1-.87-1.5z',
					fill: 'none',
					stroke: 'currentColor',
					strokeWidth: 1.2,
					strokeLinejoin: 'round',
				}),
				h('path', { d: 'M8 5.9v3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round' }),
				h('circle', { cx: 8, cy: 11.5, r: 0.72, fill: 'currentColor' }))
		}

		/** Status glyph; its localized label stays available to assistive technology. */
		function UsageTip({ tone = 'error', label, children }) {
			return h('span', {
				className: 'pu-statusIcon',
				'data-tone': tone,
				tabIndex: 0,
				role: 'img',
				'aria-label': label,
			}, children ?? h(StatusGlyph, { tone }))
		}

		/** Native `user-outline` regular artwork: one account in the row gutter. */
		function AccountGlyph() {
			return h('svg', {
				viewBox: '0 0 16 16',
				width: 16,
				height: 16,
				'aria-hidden': 'true',
				fill: 'none',
				stroke: 'currentColor',
				strokeWidth: 1,
				strokeLinecap: 'round',
				strokeLinejoin: 'round',
			},
			h('circle', { cx: 8, cy: 4.5, r: 2.75 }),
			h('path', { d: 'M1.5 14C1.5 10.75 4.75 9.5 8 9.5C11.25 9.5 14.5 10.75 14.5 14' }))
		}

		/** Native chevron-down-outline disclosure glyph; CSS rotates it when collapsed. */
		function DisclosureGlyph() {
			return h('svg', {
				viewBox: '1 1 14 14',
				width: 14,
				height: 14,
				'aria-hidden': 'true',
				fill: 'none',
				stroke: 'currentColor',
				strokeWidth: 1.35,
				strokeLinecap: 'round',
				strokeLinejoin: 'round',
			}, h('path', {
				d: 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6',
				vectorEffect: 'non-scaling-stroke',
			}))
		}

		const USAGE_COLLAPSE_KEY = 'dsh-provider-accounts.usage.collapsed.v1'
		const USAGE_WINDOWS = ['today', '7d', 'all']
		const USAGE_WINDOW_KEY = 'dsh-provider-hub:usage-window'

		/** Provider ids and account keys the user folded; malformed storage reads as expanded. */
		function readUsageCollapse() {
			const empty = { providers: [], accounts: [] }
			try {
				const raw = globalThis.localStorage?.getItem(USAGE_COLLAPSE_KEY)
				if (typeof raw !== 'string' || raw.length === 0) return empty
				const parsed = JSON.parse(raw)
				const list = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === 'string').slice(0, 500) : []
				return { providers: list(parsed?.providers), accounts: list(parsed?.accounts) }
			} catch {
				return empty
			}
		}

		function saveUsageCollapse(preference) {
			try {
				globalThis.localStorage?.setItem(USAGE_COLLAPSE_KEY, JSON.stringify(preference))
			} catch {
				// Storage may be unavailable; folding still works for this mount.
			}
		}

		/** Selected usage time window; malformed or unavailable storage falls back to today. */
		function readUsageWindow() {
			try {
				const raw = globalThis.localStorage?.getItem(USAGE_WINDOW_KEY)
				if (typeof raw !== 'string' || raw.length === 0) return 'today'
				if (USAGE_WINDOWS.includes(raw)) return raw
				try {
					const parsed = JSON.parse(raw)
					if (USAGE_WINDOWS.includes(parsed)) return parsed
				} catch {
					// Not JSON: an unknown value falls back to today below.
				}
				return 'today'
			} catch {
				return 'today'
			}
		}

		function saveUsageWindow(windowId) {
			try {
				globalThis.localStorage?.setItem(USAGE_WINDOW_KEY, USAGE_WINDOWS.includes(windowId) ? windowId : 'today')
			} catch {
				// Storage may be unavailable; switching still works for this mount.
			}
		}

		function usageCounter(value) {
			return typeof value === 'number' && Number.isFinite(value) ? value : 0
		}

		function usageTokenCount(value) {
			return Math.max(0, Math.trunc(usageCounter(value)))
		}

		function usageDayTotals(bucket) {
			const uncachedInput = usageTokenCount(bucket?.input)
			const output = usageTokenCount(bucket?.output)
			const cacheRead = usageTokenCount(bucket?.cacheRead)
			const cacheWrite = usageTokenCount(bucket?.cacheWrite)
			const input = uncachedInput + cacheRead + cacheWrite
			return {
				input,
				uncachedInput,
				output,
				tokens: input + output,
				requests: usageCounter(bucket?.requests),
				failures: usageCounter(bucket?.failures),
				cacheRead,
				cacheWrite,
			}
		}

		/**
		 * One account's usage over a selectable window. Token totals and request
		 * counters always come from the same buckets, so they cannot disagree.
		 */
		function accountUsageForWindow(account, at, windowId) {
			const selected = windowId === '7d' || windowId === 'all' ? windowId : 'today'
			if (selected === 'all') {
				const uncachedInput = usageTokenCount(account?.input)
				const output = usageTokenCount(account?.output)
				const cacheRead = usageTokenCount(account?.cacheRead)
				const cacheWrite = usageTokenCount(account?.cacheWrite)
				const input = uncachedInput + cacheRead + cacheWrite
				return {
					input,
					uncachedInput,
					output,
					tokens: input + output,
					requests: usageCounter(account?.requests),
					failures: usageCounter(account?.failures),
					cacheRead,
					cacheWrite,
				}
			}
			const days = account?.days !== null && typeof account?.days === 'object' ? account.days : {}
			if (selected === 'today') return usageDayTotals(days[dayKey(at)])
			let uncachedInput = 0
			let output = 0
			let requests = 0
			let failures = 0
			let cacheRead = 0
			let cacheWrite = 0
			for (let offset = 0; offset < 7; offset += 1) {
				const totals = usageDayTotals(days[dayKeyBefore(at, offset)])
				uncachedInput += totals.uncachedInput
				output += totals.output
				requests += totals.requests
				failures += totals.failures
				cacheRead += totals.cacheRead
				cacheWrite += totals.cacheWrite
			}
			const input = uncachedInput + cacheRead + cacheWrite
			return { input, uncachedInput, output, tokens: input + output, requests, failures, cacheRead, cacheWrite }
		}

		/**
		 * Per-model usage over the selected window, computed with the same
		 * disjoint token contract as accountUsageForWindow.
		 */
		function accountModelsForWindow(account, at, windowId) {
			const selected = windowId === '7d' || windowId === 'all' ? windowId : 'today'
			const sources = []
			if (selected === 'all') {
				sources.push(account?.models)
			} else {
				const days = account?.days !== null && typeof account?.days === 'object' ? account.days : undefined
				if (selected === 'today') {
					sources.push(days?.[dayKey(at)]?.models)
				} else {
					for (let offset = 0; offset < 7; offset += 1) {
						sources.push(days?.[dayKeyBefore(at, offset)]?.models)
					}
				}
			}
			const totalsByModel = new Map()
			for (const models of sources) {
				if (models === null || typeof models !== 'object' || Array.isArray(models)) continue
				for (const [model, entry] of Object.entries(models)) {
					if (typeof model !== 'string' || model.trim().length === 0) continue
					if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
					let totals = totalsByModel.get(model)
					if (totals === undefined) {
						totals = { uncachedInput: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, failures: 0 }
						totalsByModel.set(model, totals)
					}
					totals.uncachedInput += usageTokenCount(entry.input)
					totals.output += usageTokenCount(entry.output)
					totals.cacheRead += usageTokenCount(entry.cacheRead)
					totals.cacheWrite += usageTokenCount(entry.cacheWrite)
					totals.requests += usageCounter(entry.requests)
					totals.failures += usageCounter(entry.failures)
				}
			}
			const rows = []
			for (const [model, totals] of totalsByModel.entries()) {
				const input = totals.uncachedInput + totals.cacheRead + totals.cacheWrite
				const tokens = input + totals.output
				if (tokens === 0 && totals.requests === 0 && totals.failures === 0) continue
				rows.push({
					model,
					input,
					uncachedInput: totals.uncachedInput,
					output: totals.output,
					tokens,
					requests: totals.requests,
					failures: totals.failures,
					cacheRead: totals.cacheRead,
					cacheWrite: totals.cacheWrite,
				})
			}
			rows.sort((left, right) => right.tokens - left.tokens || right.requests - left.requests || (left.model < right.model ? -1 : left.model > right.model ? 1 : 0))
			return rows
		}

		/**
		 * Period glyphs for quota windows, drawn at 12px in the native 16px
		 * outline style. The 5-hour glyph is Harness's own `clock-outline`;
		 * the native library has no calendar, so weekly (one range bar) and
		 * monthly (date grid) use matching 1px artwork. Credits use the native
		 * `gauge-outline`. The glyph is the whole visible tag; the meter's
		 * progressbar label and tooltip carry the localized window name.
		 */
		function PeriodGlyph({ kind }) {
			const base = {
				viewBox: '0 0 16 16',
				width: 12,
				height: 12,
				'aria-hidden': 'true',
				fill: 'none',
				stroke: 'currentColor',
				strokeWidth: 1,
				strokeLinecap: 'round',
				strokeLinejoin: 'round',
			}
			const period = typeof kind === 'string' && kind.includes(':') ? kind.slice(kind.lastIndexOf(':') + 1) : kind
			if (kind === 'clock' || period === 'fiveHour') {
				return h('svg', base,
					h('circle', { cx: 8, cy: 8, r: 6.5, vectorEffect: 'non-scaling-stroke' }),
					h('path', { d: 'M8 4V8.5L11 10', vectorEffect: 'non-scaling-stroke' }))
			}
			if (kind === 'credits') {
				return h('svg', base,
					h('path', { d: 'M3.4041 13.096C2.49514 12.187 1.87614 11.0288 1.62537 9.76798C1.37459 8.50716 1.50331 7.20028 1.99525 6.01261C2.48719 4.82494 3.32025 3.80981 4.3891 3.09557C5.45795 2.38134 6.71458 2.00008 8.0001 2C9.28563 2.00008 10.5423 2.38134 11.6111 3.09557C12.68 3.80981 13.513 4.82494 14.005 6.01261C14.4969 7.20028 14.6256 8.50716 14.3748 9.76798C14.1241 11.0288 13.5051 12.187 12.5961 13.096', vectorEffect: 'non-scaling-stroke' }),
					h('path', { d: 'M8 8.49994L11.6114 4.88855', vectorEffect: 'non-scaling-stroke' }),
					h('circle', { cx: 8, cy: 8.5, r: 1.25, fill: 'currentColor', stroke: 'none' }))
			}
			const calendar = [
				h('rect', { key: 'frame', x: 2.25, y: 3.25, width: 11.5, height: 10.5, rx: 1.75, vectorEffect: 'non-scaling-stroke' }),
				h('path', { key: 'header', d: 'M2.25 6.5h11.5', vectorEffect: 'non-scaling-stroke' }),
				h('path', { key: 'rings', d: 'M5.25 1.75v2.5M10.75 1.75v2.5', vectorEffect: 'non-scaling-stroke' }),
			]
			if (period === 'weekly') {
				return h('svg', base, calendar,
					h('path', { key: 'week', d: 'M5.1 10.1h5.8', strokeWidth: 1.4, vectorEffect: 'non-scaling-stroke' }))
			}
			if (period === 'monthly') {
				return h('svg', base, calendar,
					[8.95, 11.6].flatMap((y) => [5.35, 8, 10.65].map((x) =>
						h('circle', { key: `date-${x}-${y}`, cx: x, cy: y, r: 0.68, fill: 'currentColor', stroke: 'none' }))))
			}
			return h('svg', base,
				h('circle', { cx: 8, cy: 8, r: 6.5, vectorEffect: 'non-scaling-stroke' }),
				h('path', { d: 'M8 4V8.5L11 10', vectorEffect: 'non-scaling-stroke' }))
		}

		/**
		 * Native conversation icon geometry for usage: the 16px panel database for
		 * total tokens, its paper plane for requests, simple up/down arrows for the
		 * input/output split, a circled cross for failures and the clock for age.
		 */
		function MetricGlyph({ kind }) {
			const glyphs = {
				tokens: {
					strokeWidth: 1.15,
					paths: [
						'M13.1967 5.1869C13.7232 4.77378 14.0003 4.30517 14.0001 3.82819C14.0003 3.3512 13.7232 2.88259 13.1967 2.46947C12.6702 2.05635 11.9128 1.71328 11.0006 1.47475C10.0885 1.23621 9.05371 1.11062 8.00039 1.1106C6.94707 1.11057 5.9123 1.23612 5.00009 1.47461C4.08742 1.71301 3.32948 2.05604 2.80249 2.46919C2.2755 2.88235 1.99805 3.35106 1.99805 3.82819C1.99805 4.30531 2.2755 4.77402 2.80249 5.18718C3.32948 5.60033 4.08742 5.94336 5.00009 6.18176C5.9123 6.42025 6.94707 6.5458 8.00039 6.54578C9.05371 6.54575 10.0885 6.42016 11.0006 6.18163C11.9128 5.94309 12.6702 5.60002 13.1967 5.1869Z',
						'M2 3.80371V11.7848',
						'M14 3.80371V11.7848',
						'M2 7.81396C2 8.60524 2.63214 9.36411 3.75736 9.92363C4.88258 10.4832 6.4087 10.7975 8 10.7975C9.5913 10.7975 11.1174 10.4832 12.2426 9.92363C13.3679 9.36411 14 8.60524 14 7.81396',
						'M2 11.7847C2 12.6081 2.63214 13.3977 3.75736 13.98C4.88258 14.5622 6.4087 14.8893 8 14.8893C9.5913 14.8893 11.1174 14.5622 12.2426 13.98C13.3679 13.3977 14 12.6081 14 11.7847',
					],
				},
				input: { strokeWidth: 1.45, paths: ['M8 13V3.25M4.25 7 8 3.25 11.75 7'] },
				output: { strokeWidth: 1.45, paths: ['M8 3V12.75M4.25 9 8 12.75 11.75 9'] },
				requests: {
					viewBox: '0 .5 15 15',
					strokeWidth: 1.15,
					paths: [
						'M4.74024 9.11029L1.82882 7.79865C1.75022 7.76323 1.75026 7.65161 1.82889 7.61626L12.9665 2.60943C13.0354 2.57846 13.1125 2.63213 13.1073 2.70749L12.3914 13.1388C12.3864 13.2117 12.3073 13.2548 12.2433 13.2194L6.12677 9.83657',
						'M8.44336 11.0825L6.2832 13.2843C6.22048 13.3482 6.11182 13.3038 6.11182 13.2143V9.86772C6.11182 9.84165 6.122 9.8166 6.1402 9.79793L12.972 2.78748',
					],
				},
				failures: { strokeWidth: 1.35, paths: ['M13.4 8a5.4 5.4 0 1 1-10.8 0 5.4 5.4 0 0 1 10.8 0Z', 'm6.1 6.1 3.8 3.8m0-3.8-3.8 3.8'] },
				clock: { strokeWidth: 1.3, paths: ['M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Z', 'M8 4.9V8l2.2 1.4'] },
			}
			const glyph = glyphs[kind] ?? glyphs.clock
			return h('svg', { viewBox: glyph.viewBox ?? '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', strokeWidth: glyph.strokeWidth, strokeLinecap: 'round', strokeLinejoin: 'round' },
				glyph.paths.map((d, index) => h('path', { key: index, d })))
		}

		/** A model-specific Gemini quota keeps its upstream label; fixed windows use localized names. */
		function gaugeLabel(t, meter) {
			const googleKey = {
				'google:gemini:weekly': 'gaugeGoogleGeminiWeekly',
				'google:gemini:fiveHour': 'gaugeGoogleGeminiFiveHour',
				'google:thirdparty:weekly': 'gaugeGoogleThirdPartyWeekly',
				'google:thirdparty:fiveHour': 'gaugeGoogleThirdPartyFiveHour',
			}[meter.id]
			if (googleKey !== undefined) return t(googleKey)
			return typeof meter.label === 'string' && meter.label.length > 0 ? meter.label : t(GAUGE_LABEL_KEYS[meter.id])
		}

		/** One quota window as a compact inline meter (period icon + tone-filled bar). */
		function CompactMeter({ t, meter }) {
			const percent = Math.round(meter.percent)
			const dollars = meterDollars(meter)
			return h('span', { className: 'pu-meter' },
				h('span', { className: 'pu-meterTag' }, h(PeriodGlyph, { kind: meter.id })),
				h('span', {
					className: 'pu-track',
					role: 'progressbar',
					'aria-valuemin': '0',
					'aria-valuemax': '100',
					'aria-valuenow': String(percent),
					'aria-label': gaugeLabel(t, meter),
					'aria-valuetext': dollars === undefined ? percent + '%' : percent + '% · ' + dollars,
				},
					h('span', {
						className: cx('pu-fill', GAUGE_TONE_CLASS[gaugeTone(meter.percent, meter.status)]),
						style: { width: percent + '%' },
					})))
		}

		/**
		 * The right side of the quota row: a rate-limited window takes priority;
		 * otherwise show the countdown to the next window reset. Percent remains
		 * on the native progressbar's aria-valuenow and the full dollars/reset
		 * tooltips, leaving this side for the one status worth acting on.
		 */
		function quotaSummary(t, meters) {
			const limited = meters.filter((meter) => meter.status === 'rate-limited' || meter.percent >= 100)
			if (limited.length > 0) {
				return {
					tone: 'danger',
					icon: 'warning',
					text: t('gaugeRateLimited'),
				}
			}
			const resets = meters
				.map((meter) => ({ meter, at: Date.parse(meter.resetsAt), text: gaugeResetText(t, meter.resetsAt) }))
				.filter((reset) => Number.isFinite(reset.at) && reset.text !== undefined)
				.sort((left, right) => left.at - right.at)
			if (resets.length === 0) return undefined
			const next = resets[0]
			return {
				tone: 'neutral',
				icon: 'clock',
				text: next.text,
			}
		}

		/**
		 * 14 tiny bars of the account's daily tokens. No axes or labels: the accessible
		 * name carries the window total, so the sparkline is a shape, not a chart page.
		 */
		function CompactSpark({ t, account, at }) {
			const values = []
			let total = 0
			for (let offset = 13; offset >= 0; offset -= 1) {
				const bucket = account.days[dayKeyBefore(at, offset)]
				const value = usageDayTotals(bucket).tokens
				values.push(value)
				total += value
			}
			const peak = Math.max(...values, 1)
			const label = copy(t('sparkLabel'), { tokens: formatTokens(total) })
			return h('svg', { className: 'pu-spark', viewBox: '0 0 56 16', role: 'img', 'aria-label': label },
				values.map((value, index) => {
					const height = value === 0 ? 1 : Math.max(2, Math.round((value / peak) * 14))
					return h('rect', {
						key: index,
						x: index * 4,
						y: 14 - height,
						width: 3,
						height,
						className: value === 0 ? 'pu-sparkEmpty' : 'pu-sparkBar',
					})
				}))
		}

		/**
		 * Turn the stable request failure class into a user-facing phrase. Raw
		 * exception text from a provider is never rendered or sent to the page.
		 */
		function requestErrorText(t, error) {
			const code = typeof error?.code === 'string' ? error.code.trim().toUpperCase() : ''
			if (code === 'QUOTA') return t('requestErrorQuota')
			if (code === 'RATE_LIMIT' || code === 'RATE_LIMITED') return t('requestErrorRateLimit')
			if (code === 'AUTH' || code === 'INVALID_CREDENTIAL') return t('requestErrorAuth')
			if (code === 'MISSING_CREDENTIAL') return t('requestErrorMissing')
			return t('requestErrorUnknown')
		}

		/** Compose one account's inline tooltip from balance and sanitized request failures. */
		function accountErrorText(t, account, balance, error) {
			const lines = []
			if (balance !== undefined && balance.ok !== true) {
				lines.push(t('balanceUnavailable'))
			}
			if (error !== undefined) {
				lines.push(requestErrorText(t, error))
			}
			return lines.join('\n')
		}

		/**
		 * One account: identity and status icon on the first line, quota meters on the
		 * second, and today's usage with the sparkline on the third. Failure details
		 * stay out of the layout and live in the icon's tooltip.
		 */
		function CompactRow({ t, account, providerName, at, balance, id, collapsed, onToggle, window = 'today' }) {
			const activeWindow = USAGE_WINDOWS.includes(window) ? window : 'today'
			const usage = accountUsageForWindow(account, at, activeWindow)
			const inputValue = usage.input
			const outputValue = usage.output
			const tokensValue = usage.tokens
			const requestsValue = usage.requests
			const failuresValue = usage.failures
			const hasCache = usage.cacheRead > 0 || usage.cacheWrite > 0
			const modelRows = accountModelsForWindow(account, at, activeWindow)
			const restModelRows = modelRows.length > 6 ? modelRows.slice(6) : []
			const restModelTokens = restModelRows.reduce((sum, entry) => sum + entry.tokens, 0)
			const restModelRequests = restModelRows.reduce((sum, entry) => sum + entry.requests, 0)
			const windowLabel = activeWindow === '7d' ? t('usageWindow7d') : activeWindow === 'all' ? t('usageWindowAll') : t('usageWindowToday')
			const rawMeters = balance === undefined ? [] : balance.meters
			const meters = rawMeters.map((meter) => effectiveUsageMeter(meter, at))
			const quota = meters.length === 0 ? undefined : quotaSummary(t, meters)
			const prepaid = balance === undefined ? undefined : balance.fields.find((field) => field.key === 'balance' && field.value.length > 0)
			const fields = balance === undefined || meters.length > 0 ? [] : balance.fields.slice(0, 3)
			const error = currentAccountError(account, balance, rawMeters, meters, at)
			const problem = accountErrorText(t, account, balance, error)
			// The trailing icon is always present and states whether this account
			// is usable: green check, amber when balance is unknown, red on the
			// last request error. The row-level rich card carries the details.
			const problemTone = error !== undefined ? 'error' : problem.length > 0 ? 'warn' : 'ok'
			const availabilityLabel = problem.length > 0 ? problem : t('accountAvailable')
			const tokensText = formatTokens(tokensValue)
			const inputText = formatTokens(inputValue)
			const outputText = formatTokens(outputValue)
			const requestsText = formatCount(requestsValue)
			const failuresText = formatCount(failuresValue)
			const metricLabels = activeWindow === '7d'
				? {
					tokens: copy(t('usageTokens7d'), { tokens: tokensText }),
					input: copy(t('usageTokensInput7d'), { tokens: inputText }),
					output: copy(t('usageTokensOutput7d'), { tokens: outputText }),
					requests: copy(t('usageRequests7d'), { requests: requestsText }),
					failures: copy(t('usageFailures7d'), { failures: failuresText }),
				}
				: activeWindow === 'all'
					? {
						tokens: copy(t('usageTokensAll'), { tokens: tokensText }),
						input: copy(t('usageTokensInputAll'), { tokens: inputText }),
						output: copy(t('usageTokensOutputAll'), { tokens: outputText }),
						requests: copy(t('usageRequestsAll'), { requests: requestsText }),
						failures: copy(t('usageFailuresAll'), { failures: failuresText }),
					}
					: {
						tokens: copy(t('usageTokens'), { tokens: tokensText }),
						input: copy(t('usageTokensInput'), { tokens: inputText }),
						output: copy(t('usageTokensOutput'), { tokens: outputText }),
						requests: copy(t('usageRequests'), { requests: requestsText }),
						failures: copy(t('usageFailures'), { failures: failuresText }),
					}
			const metric = (kind, value, label, zero, major) => {
				const parts = splitMetricUnit(value)
				return h('span', {
					key: kind,
					className: 'pu-metric',
					'data-kind': kind,
					'data-major': major ? '' : undefined,
					'data-zero': zero ? '' : undefined,
					role: 'img',
					'aria-label': label,
				},
				h('span', { className: 'pu-metricIcon' }, h(MetricGlyph, { kind })),
				h('span', { className: 'pu-metricValue' },
					h('span', { className: 'pu-metricNumber' }, parts.number),
					parts.unit === '' ? null : h('span', { className: 'pu-metricUnit' }, parts.unit)))
			}
			const detailRows = [
				...(prepaid === undefined ? [] : [[t('balanceChip'), prepaid.value]]),
				...meters.map((meter) => [gaugeLabel(t, meter), meterDetailSegments(t, meter)]),
				...(hasCache
					? [
						[t('detailsTokensToday'), formatCount(tokensValue)],
						[t('detailsUncachedInput'), formatCount(usage.uncachedInput)],
						...(usage.cacheRead > 0 ? [[t('detailsCacheRead'), formatCount(usage.cacheRead)]] : []),
						...(usage.cacheWrite > 0 ? [[t('detailsCacheWrite'), formatCount(usage.cacheWrite)]] : []),
						[t('detailsOutputToday'), formatCount(outputValue)],
						[t('detailsRequestsToday'), formatCount(requestsValue)],
						[t('detailsFailuresToday'), formatCount(failuresValue)],
					]
					: [
						[t('detailsTokensToday'), formatCount(tokensValue)],
						[t('detailsInputToday'), formatCount(inputValue)],
						[t('detailsOutputToday'), formatCount(outputValue)],
						[t('detailsRequestsToday'), formatCount(requestsValue)],
						[t('detailsFailuresToday'), formatCount(failuresValue)],
					]),
				...modelRows.slice(0, 6).map((entry) => [
					entry.model,
					copy(t('detailsModelRow'), { tokens: formatTokens(entry.tokens), requests: formatCount(entry.requests) }),
				]),
				...(restModelRows.length === 0 ? [] : [[
					copy(t('detailsOtherModels'), { count: restModelRows.length }),
					copy(t('detailsModelRow'), { tokens: formatTokens(restModelTokens), requests: formatCount(restModelRequests) }),
				]]),
			]
			const row = h('li', { className: 'pu-row', 'data-collapsed': collapsed ? '' : undefined },
				h('div', { className: 'pu-rowHead' },
					h('button', {
						type: 'button',
						className: 'pu-rowToggle',
						'aria-expanded': !collapsed,
						'aria-controls': id,
						onClick: onToggle,
					},
					h('span', { className: 'pu-accountIcon' }, h(AccountGlyph)),
					h('span', { className: 'pu-rowLabel' }, account.label),
					h('span', { className: 'pu-rowChevron' }, h(DisclosureGlyph))),
					h('span', { className: 'pu-rowStatus' },
						prepaid === undefined ? null : h('span', { className: 'pu-balance' }, prepaid.value),
						h(UsageTip, { tone: problemTone, label: availabilityLabel }))),
				h('div', { id, className: 'pu-rowBody', hidden: collapsed },
					meters.length === 0
						? fields.length === 0 ? null : h('div', { className: 'pu-fields' },
							fields.map((field, index) => h('span', { key: field.key + ':' + index, className: 'pu-field' },
								h('span', { className: 'pu-fieldLabel' }, balanceFieldLabel(t, field.key)),
								h('span', { className: 'pu-fieldValue' }, balanceFieldValue(field.key, field.value)))))
						: h('div', { className: 'pu-quota', role: 'group', 'aria-label': copy(t('gaugeGroupLabel'), { account: account.label }) },
							h('span', { className: 'pu-quotaMeters' }, meters.map((meter) => h(CompactMeter, { key: meter.id, t, meter }))),
							quota === undefined ? null : h('span', { className: 'pu-quotaSummary', 'data-tone': quota.tone },
								h('span', { className: 'pu-quotaSummaryIcon' },
									quota.icon === 'warning' ? h(StatusGlyph, { tone: 'error' }) : h(PeriodGlyph, { kind: 'clock' })),
								quota.text)),
					h('div', { className: 'pu-usage' },
						h('div', { className: 'pu-usageLines' },
							h('div', { className: 'pu-line' },
								metric('tokens', tokensText, metricLabels.tokens, tokensValue === 0, true),
								h('span', { className: 'pu-flows' },
									metric('input', inputText, metricLabels.input, inputValue === 0, false),
									metric('output', outputText, metricLabels.output, outputValue === 0, false)),
								account.days !== null && typeof account.days === 'object' && Object.keys(account.days).length > 0 ? h(CompactSpark, { t, account, at }) : null),
							h('div', { className: 'pu-line' },
								metric('requests', requestsText, metricLabels.requests, requestsValue === 0, true),
								metric('failures', failuresText, metricLabels.failures, failuresValue === 0, false))))))
			return h(DshHoverCard, {
				grouped: true,
				side: 'start',
				gap: 16,
				openDelayMs: 220,
				surface: 'theme',
				anchor: row,
				content: h(HoverDetails, {
					title: account.label,
					caption: activeWindow === 'today' ? providerName : `${providerName} · ${windowLabel}`,
					status: availabilityLabel,
					tone: problemTone,
					rows: detailRows,
				}),
			})
		}

		/**
		 * The usage section of the built-in Session panel. The host supplies the
		 * section title, surface, width, scroll container and show/hide logic; this
		 * component only draws the per-provider compact account rows.
		 * @param props - the dictionary and the usage store.
		 */
		function UsageSection({ t, controller }) {
			const state = useSnapshot(controller)
			const [balanceStatus, setBalanceStatus] = React.useState(null)
			const [collapsed, setCollapsed] = React.useState(readUsageCollapse)
			const [usageWindow, setUsageWindow] = React.useState(readUsageWindow)
			const panelId = React.useId()
			const at = Date.now()
			const toggleCollapsed = (kind, value) => {
				setCollapsed((previous) => {
					const values = previous[kind]
					const next = {
						...previous,
						[kind]: values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value],
					}
					saveUsageCollapse(next)
					return next
				})
			}
			React.useEffect(() => {
				controller.markOpened()
				// Mounting the section (the built-in panel is shown) is an explicit "show me
				// now": read once even when the last snapshot is a second old.
				void controller.load({ silent: true })
			}, [controller])
			React.useEffect(() => {
				const target = typeof window !== 'undefined' ? window : undefined
				const onAccountsChanged = () => { void controller.load({ silent: true }) }
				if (typeof target?.addEventListener === 'function') {
					target.addEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
					target.addEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onAccountsChanged)
				}
				return () => {
					if (typeof target?.removeEventListener === 'function') {
						target.removeEventListener(ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
						target.removeEventListener(EXTERNAL_AGENTS_CHANGED_EVENT, onAccountsChanged)
					}
				}
			}, [controller])
			React.useEffect(() => {
				if (typeof document === 'undefined') return undefined
				const poll = () => {
					if (document.visibilityState === 'hidden') return
					if (!controller.shouldPoll()) return
					void controller.load({ silent: true })
				}
				const timer = setInterval(poll, USAGE_POLL_MS)
				const onVisibility = () => {
					if (document.visibilityState !== 'hidden') poll()
				}
				document.addEventListener('visibilitychange', onVisibility)
				return () => {
					clearInterval(timer)
					document.removeEventListener('visibilitychange', onVisibility)
				}
			}, [controller])
			React.useEffect(() => {
				if (balanceStatus === null) return undefined
				const timer = setTimeout(() => setBalanceStatus(null), BALANCE_STATUS_MS)
				return () => clearTimeout(timer)
			}, [balanceStatus])
			const refresh = () => {
				void controller.load()
			}
			const refreshBalances = async () => {
				if (state.balancePending) return
				setBalanceStatus(null)
				const result = await controller.refreshBalances()
				if (result.kind === 'busy') return
				if (result.kind === 'ok') {
					const anyError = hasBalanceErrors(result.data)
					setBalanceStatus(anyError === undefined
						? { kind: 'ok', text: t('balanceRefreshOk') }
						: { kind: 'warn', text: copy(t('balanceRefreshOkWithErrors'), { message: t('balanceUnavailable') }) })
					return
				}
				setBalanceStatus({
					kind: 'error',
					text: result.kind === 'unsupported' ? t('balanceRefreshUnsupported') : copy(t('balanceRefreshFailed'), { message: usageErrorText(t, result.error) }),
				})
			}
			const updatedAt = state.data !== null && state.data.updatedAt > 0 ? state.data.updatedAt : state.fetchedAt
			const groups = state.data === null ? [] : usageGroups(state.data)
			const retry = h('button', { type: 'button', className: 'pu-refresh', onClick: refresh },
				h(RefreshGlyph), t('retry'))
			let body
			if (state.status === 'unsupported') {
				body = h('div', { className: 'pu-state' },
					h(UsageTip, { tone: 'info', label: t('usageUnsupported') }),
					h('span', { className: 'pu-stateText' }, t('usageUnavailable')),
					retry)
			} else if (state.status === 'error') {
				body = h('div', { className: 'pu-state' },
					h(UsageTip, { tone: 'error', label: usageErrorText(t, state.error) }),
					h('span', { className: 'pu-stateText' }, t('usageUnavailable')),
					retry)
			} else if (state.data === null) {
				body = h('p', { className: 'pu-empty' }, t('loading'))
			} else if (groups.length === 0) {
				body = h('p', { className: 'pu-empty' }, t('usageEmptyDescription'))
			} else {
				body = h(DshHoverCardGroup, { className: 'pu-list' }, groups.map((group, groupIndex) => {
					const mark = h(ProviderMark, { id: group.id, name: group.name })
					const hasBalance = group.accounts.some((account) => usageBalanceOf(state.data, group.id, account.ref) !== undefined)
					const providerCollapsed = collapsed.providers.includes(group.id)
					const rowsId = `${panelId}-provider-${groupIndex}-rows`
					return h('section', { key: group.id, className: 'pu-block', 'data-provider': group.id, 'aria-label': group.name },
						h('div', { className: 'pu-blockHead' },
							h('button', {
								type: 'button',
								className: 'pu-blockToggle',
								'aria-expanded': !providerCollapsed,
								'aria-controls': rowsId,
								onClick: () => toggleCollapsed('providers', group.id),
							},
							mark,
							h('span', { className: 'pu-blockName' }, group.name),
							h('span', { className: 'pu-blockChevron' }, h(DisclosureGlyph))),
							hasBalance
								? null
								: h(UsageTip, { tone: 'info', label: t('noQuotaApi') + '\n' + t('noQuotaApiHint') })),
						h('div', { id: rowsId, className: 'pu-providerBody', hidden: providerCollapsed },
							group.accounts.length === 0
								? h('p', { className: 'pu-empty' }, t('usageNoAccounts'))
								: h('ul', { className: 'pu-rows' }, group.accounts.map((account, index) => {
									const accountKey = `${group.id}\u0000${account.ref}`
									const accountCollapsed = collapsed.accounts.includes(accountKey)
									return h(CompactRow, {
										key: account.ref + ':' + index,
										t,
										account,
										providerName: group.name,
										at,
										balance: usageBalanceOf(state.data, group.id, account.ref),
										id: `${rowsId}-account-${index}`,
										collapsed: accountCollapsed,
										onToggle: () => toggleCollapsed('accounts', accountKey),
										window: usageWindow,
									})
								}))))
				}))
			}
			const statusTone = balanceStatus === null ? null : balanceStatus.kind === 'ok' ? 'ok' : balanceStatus.kind === 'warn' ? 'warn' : 'error'
			const updatedTime = updatedAt === 0 ? '' : relativeTime(t, updatedAt)
			const updatedLabel = updatedAt === 0 ? '' : copy(t('updatedAt'), { time: updatedTime })
			const refreshLabel = t(state.balancePending ? 'refreshingBalances' : 'refreshBalances')
			const windowOptions = [
				{ id: 'today', label: t('usageWindowToday') },
				{ id: '7d', label: t('usageWindow7d') },
				{ id: 'all', label: t('usageWindowAll') },
			]
			return h('div', { className: 'pu-panel' },
				h('div', { className: 'pu-toolbar' },
					updatedAt === 0 ? h('span') : h('span', { className: 'pu-meta', 'aria-label': updatedLabel },
						h(MetricGlyph, { kind: 'clock' }), updatedTime),
					h('div', {
						className: 'pu-windowSeg',
						role: 'group',
						'aria-label': t('usageWindowLabel'),
						'data-usage-window-picker': 'true',
					}, windowOptions.map((option) => h('button', {
						key: option.id,
						type: 'button',
						className: 'pu-windowBtn',
						'data-usage-window': option.id,
						'aria-pressed': usageWindow === option.id,
						onClick: () => {
							setUsageWindow(option.id)
							saveUsageWindow(option.id)
						},
					}, option.label))),
					h('span', { className: 'pu-actions' },
						balanceStatus === null ? null : h('span', { className: 'pu-status', role: 'status', 'aria-live': 'polite' },
							h(UsageTip, { tone: statusTone, label: balanceStatus.text })),
						h(HintTooltip, { label: refreshLabel, side: 'bottom' }, h('button', {
							type: 'button',
							className: 'pu-refresh',
							'aria-label': refreshLabel,
							'aria-busy': state.balancePending ? 'true' : undefined,
							disabled: state.balancePending || state.status === 'unsupported',
							'data-busy': state.balancePending ? '' : undefined,
							onClick: () => { void refreshBalances() },
						}, h(RefreshGlyph))))),
				body)
		}
		//#endregion

		//#region plugin body
		/** Required services (cordis fiber inject); the target slot arrives through `slots.inject`. */
		const inject = ['slots', 'locale', 'remote', 'remote.settings', 'remote.credentials', 'remote.llm', 'remote.models']

		/**
		 * Register the settings section on `settings.section` (the provider/account
		 * editor) and the usage section on the built-in Session panel's
		 * `conversation.session.panel.section` list. The stores are exposed as inject
		 * faces, so no card ever sees a Remote namespace.
		 * @param ctx - the browser plugin context.
		 */
		function apply(ctx) {
			let store
			const operations = createOperations(ctx, () => store.getSnapshot())
			store = new ProviderAccountsStore(() => operations.read())
			/** The usage page's store is inert until its page mounts, so nothing is fetched on activation. */
			const usage = createUsageStore()
			/**
			 * One read at activation warms the page, so opening it shows data
			 * instead of starting from zero. Pushed invalidations refresh it only
			 * once the page has been on screen, so a plugin whose page nobody opens
			 * does not chase every settings write.
			 */
			store.ensureLoaded()
			const t = ctx.locale.bind(LOCALE_NS)
			ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'provider-accounts: page dictionaries')
			ctx.effect(() => {
				const refresh = () => {
					if (store.opened && store.getSnapshot().status !== 'idle') void store.load()
					if (usage.opened || usage.listeners.size > 0) void usage.load({ silent: true })
				}
				const disposers = [
					ctx.remote.$on('settings/document-updated', refresh),
					ctx.remote.$on('credentials/record-updated', refresh),
					ctx.remote.$on('credentials/reference-updated', refresh),
					ctx.remote.$on('llm/adapters-updated', refresh),
					ctx.on('connection/reset', refresh),
				]
				return () => {
					for (const dispose of disposers) dispose()
				}
			}, 'provider-accounts: pushed invalidations')
			// Usage is a custom section of the built-in Session panel (the toggle the
			// host calls "Environment"). Registering through the section slot means it
			// shares that panel's show/hide logic, docking, overlay fallback, width and
			// surface style; order 50 puts it right below the built-in Environment
			// section (order 0) and above Change requests (order 100).
			ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
				name: 'conversation.session.panel.section',
				id: 'provider-usage',
				order: 50,
				locale: LOCALE_NS,
				label: () => t('usageNav'),
				inject: () => ({
					t,
					controller: usage,
				}),
			}, UsageSection))
			ctx.slots.inject('settings.section', () => ctx.slots.register({
				name: 'settings.section',
				id: 'provider-accounts',
				order: 20,
				locale: LOCALE_NS,
				label: () => t('nav'),
				inject: () => ({
					t,
					controller: store,
					operations,
					usage,
					hooks: { snapshot: store },
				}),
			}, ProviderAccountsSection))
		}

		return { inject, apply }
	},
})
