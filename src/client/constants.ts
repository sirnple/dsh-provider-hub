// Compile-time constants shared by every client module. This file has no
// imports and no browser access, so Node imports it directly in unit tests.
/** Settings namespace owned by this bundle's Host half (the profile entry id). */
export const NS = 'provider-accounts'
export const COMPACTION_DEFAULTS = Object.freeze({
	thresholdPercent: 80, providerOverrides: Object.freeze([]), agentProviderOverrideEnabled: Object.freeze([]), agentProviderOverrides: Object.freeze([]),
})
export const MAX_PROVIDER_OVERRIDES = 64
export const EXTERNAL_AGENT_COMPACTION = Object.freeze([
	{ id: 'google-ai-plan', labelKey: 'compactionAgentGoogle' },
	{ id: 'grok-build', labelKey: 'compactionAgentGrok' },
])
/** Locale dictionary namespace owned by this plugin. */
export const LOCALE_NS = 'provider-accounts'
/** Settings namespace holding the pi-ai route table. */
export const LLM_NS = 'llm-pi-ai'
/** Credential references are POSIX shell identifiers, as the Host resolver requires. */
export const ACCOUNT_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Lowercase slug for a hand-declared route id. */
export const CUSTOM_ID_PATTERN = /^[a-z][a-z0-9-]*$/
/** Printable ASCII, space excluded (twin of the Models page rule). */
export const LEGAL_API_KEY = /^[\x21-\x7E]+$/
/**
 * A pasted `NAME=value` environment line. Two narrowings keep real keys
 * clear of it: the name must be upper-case, so `sk-` forms break at the
 * hyphen, and the `=` must be followed by something other than another
 * `=`, so base64 padding is not mistaken for an assignment.
 */
export const ENV_LINE = /^[A-Z][A-Z0-9_]*=[^=]/
/** pi-ai route ids offered by the add-provider catalog. Verified against pi-ai's provider modules. */
export const PRESETS = [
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


/** The three API protocols pi-ai accepts for a hand-declared route. */
export const PROTOCOLS = [
	{ value: 'openai-completions', key: 'protocolOpenAiCompletions' },
	{ value: 'openai-responses', key: 'protocolOpenAiResponses' },
	{ value: 'anthropic-messages', key: 'protocolAnthropicMessages' },
]

/** Every thinking level DSH's llm-pi-ai profile accepts, in escalation order. */
export const THINKING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/**
 * Per-model reasoningEfforts presets. `''` inherits the model/catalog default
 * (the field is omitted); `'off'` explicitly disables reasoning (`false`); the
 * rest map thinking levels to their upstream wire spellings. Only `off` may be
 * valueless, and every object needs at least one level above `off`.
 */
export const REASONING_EFFORT_PRESETS = Object.freeze([
	Object.freeze({ value: '', labelKey: 'modelReasoningDefault', efforts: undefined }),
	Object.freeze({ value: 'off', labelKey: 'modelReasoningOff', efforts: false }),
	Object.freeze({ value: 'standard', labelKey: 'modelReasoningStandard', efforts: Object.freeze({ low: 'low', medium: 'medium', high: 'high' }) }),
	Object.freeze({ value: 'toggle-standard', labelKey: 'modelReasoningToggleStandard', efforts: Object.freeze({ off: null, low: 'low', medium: 'medium', high: 'high' }) }),
	Object.freeze({ value: 'extended', labelKey: 'modelReasoningExtended', efforts: Object.freeze({ off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' }) }),
	Object.freeze({ value: 'full', labelKey: 'modelReasoningFull', efforts: Object.freeze({ off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }) }),
])

/** Dictionary keys naming each provider-level thinking level. */
export const THINKING_LEVEL_LABEL_KEYS: Readonly<Record<string, string>> = Object.freeze({
	off: 'reasoningLevelOff',
	minimal: 'reasoningLevelMinimal',
	low: 'reasoningLevelLow',
	medium: 'reasoningLevelMedium',
	high: 'reasoningLevelHigh',
	xhigh: 'reasoningLevelXHigh',
	max: 'reasoningLevelMax',
})
/** Capacity defaults pi-ai applies to a hand-declared model with no numbers of its own. */
export const DEFAULT_CONTEXT_WINDOW = 262144
export const DEFAULT_MAX_TOKENS = 32768
/** Credentials describe accepts at most this many references per call. */
export const CREDENTIALS_CHUNK = 64
/** Exact Fetch route serving the usage ledger snapshot; authenticated and same-origin. */
export const USAGE_URL = '/api/provider-accounts-usage'
/** Exact Fetch route that re-probes provider balances and answers with a fresh snapshot. */
export const BALANCE_URL = '/api/provider-accounts-balance'
export const TEST_URL = '/api/provider-accounts-test'
export const GROK_URL = '/api/provider-accounts-grok'
export const CHATGPT_URL = '/api/provider-accounts-chatgpt'

/** Provider id the plugin's own adapter serves. */
export const GROK_PROVIDER = 'grok-build'
/** Credential reference holding the OAuth bundle. */
export const GROK_REF = 'GROK_BUILD_OAUTH'
/** Provider id and credential reference for the ChatGPT subscription adapter. */
export const CHATGPT_PROVIDER = 'chatgpt'
export const CHATGPT_REF = 'CHATGPT_OAUTH'

/** How often a mounted usage page re-reads the snapshot. */
export const USAGE_POLL_MS = 15_000
/** How long a balance-refresh status line stays on screen. */
export const BALANCE_STATUS_MS = 8_000
/** Days drawn by one account's inline bar chart. */
export const CHART_DAYS = 14
/** Trailing days summed into the "last 7 days" metric. */
export const RECENT_DAYS = 7
/** Balance field keys the page localizes; any other key is shown verbatim. */
export const BALANCE_FIELD_KEYS = {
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
export const GAUGE_IDS = ['fiveHour', 'weekly', 'monthly', 'credits']
export const GAUGE_LABEL_KEYS = {
	fiveHour: 'gaugeFiveHour',
	weekly: 'gaugeWeekly',
	monthly: 'gaugeMonthly',
	credits: 'gaugeCredits',
}
/** The fill class of one gauge tone; the tone itself comes from {@link gaugeTone}. */
export const GAUGE_TONE_CLASS = {
	ok: 'pu-gaugeFillOk',
	warn: 'pu-gaugeFillWarn',
	danger: 'pu-gaugeFillDanger',
}

export const QUOTA_FAILURE_CODES = new Set(['QUOTA', 'RATE_LIMIT', 'RATE_LIMITED'])

export const USAGE_MODELS_MAX = 64

export const CUSTOM_AGENT_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

export const EXTERNAL_AGENTS_API = '/api/provider-external-agents'
export const EXTERNAL_AGENTS_CHANGED_EVENT = 'dsh-external-agents-changed'
export const ACCOUNTS_CHANGED_EVENT = 'dsh-provider-hub:accounts-changed'
export const EXTERNAL_AGENTS_CACHE_MS = 5000
export const EXTERNAL_AGENT_UI_IDS = Object.freeze([
	'grok-build', 'google-ai-plan',
	'github-copilot', 'codebuddy', 'kiro', 'devin', 'qoder',
	'auggie', 'amp', 'factory-droid', 'junie', 'muse-code',
])

export const AGENT_CLIENTS_API = '/api/provider-agent-clients'
export const AGENT_CLIENTS_CHANGED_EVENT = 'dsh-agent-clients-changed'
export const AGENT_CLIENTS_CACHE_MS = 5000
export const AGENT_CLIENT_PHASE_LABELS: Readonly<Record<string, string>> = Object.freeze({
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

export const USAGE_COLLAPSE_KEY = 'dsh-provider-accounts.usage.collapsed.v1'
export const USAGE_WINDOWS = ['today', '7d', 'all']
export const USAGE_WINDOW_KEY = 'dsh-provider-hub:usage-window'
