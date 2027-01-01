/**
 * The Host's plugin configuration schema, minus the retired `antigravity`
 * field. Override limits are supplied by the caller so this typed module does
 * not reach into hand-written plugin modules.
 */
import z from '@deepseek-ai/schemastery'

/** The thinking levels DSH's `llm-pi-ai` profile schema accepts. */
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function createConfigSchema(maxProviderOverrides: number, maxAgentProviderOverrides: number): any {
  return z.object({
    /** Third-party providers; accounts are tried in their configured order. */
    providers: z.array(z.object({
      /** pi-ai provider route id (`opencode-go`, a custom route, …). */
      id: z.string().required(),
      /** Display name shown by the page. */
      name: z.string(),
      /** `true` = installed pi-ai catalog route, which only needs `apiKeyEnv`. */
      catalog: z.boolean().default(true),
      /** Custom routes only: `'openai-completions' | 'openai-responses' | 'anthropic-messages'`. */
      api: z.string(),
      /** Custom routes only: endpoint base URL. */
      baseURL: z.string(),
      /** Default thinking level for every model of this route; omitted follows each model's default. */
      reasoning: z.union(THINKING_LEVELS),
      /** Custom routes only: models the route serves. */
      models: z.array(z.object({
        id: z.string().required(),
        name: z.string(),
        contextWindow: z.natural(),
        maxTokens: z.natural(),
        input: z.array(z.string()),
        /** `false` disables reasoning; a map declares the offered levels and their upstream wire values. */
        reasoningEfforts: z.union([
          z.const(false),
          z.dict(z.union([z.string(), z.const(null)]), z.union(THINKING_LEVELS)),
        ]),
        /** Protocol compatibility switches forwarded to `llm-pi-ai` unchanged. */
        compat: z.any(),
      })).default([]),
      /**
       * Optional balance/quota probe for this provider: `''` (none) or a known
       * adapter name implemented by this plugin (`opencode-zen`). Unknown names
       * are simply not probed.
       */
      balanceKind: z.string(),
      /** Session-sticky round-robin across this provider's accounts when true. */
      loadBalance: z.boolean().default(false),
      /** One provider's credentials; `ref` is a credential-store reference name. */
      accounts: z.array(z.object({
        id: z.string().required(),
        label: z.string().required(),
        /** Reference of a stored API key, e.g. `OPENCODE_GO_WORK_API_KEY`. */
        ref: z.string().required(),
      })).default([]),
    })).default([]).volatile(),
    /** Automatic failover policy; read live on every `llm/stream` call. */
    failover: z.object({
      enabled: z.boolean().default(true),
      /**
       * Failure codes that trigger a switch: "this account cannot serve the
       * request" signals from pi-ai. `RATE_LIMIT` is deliberately absent — the
       * retry middleware already backs off on it, and rotating there would burn
       * through accounts on a transient limit.
       */
      codes: z.array(z.string()).default(['QUOTA', 'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL']),
      /** Maximum account switches per model call. */
      maxHops: z.natural().default(2),
    }).default({}).volatile(),
    /**
     * Percentage-only automatic compaction thresholds. The global percentage
     * applies by default; each model provider may override it, and each external
     * Agent Provider has a separate optional percentage. Read live per pressure
     * check so page edits take effect without a restart.
     */
    compaction: z.object({
      /** Set by the hub's own editor on first save; until then an installed compact-control keeps its threshold. */
      configured: z.boolean().default(false),
      thresholdPercent: z.number().min(1).max(100).step(1).default(80),
      providerOverrides: z.array(z.object({
        provider: z.string().min(1).max(256).required(),
        thresholdPercent: z.number().min(1).max(100).step(1).required(),
      })).max(maxProviderOverrides).default([]),
      /** Providers whose external default is overridden; default off uses each vendor's own threshold. */
      agentProviderOverrideEnabled: z.array(z.union([z.const('google-ai-plan'), z.const('grok-build')])).max(maxAgentProviderOverrides).default([]),
      /** One external Agent Provider percentage each; used only when its switch above is on. Absent inherits the global rule. */
      agentProviderOverrides: z.array(z.object({
        provider: z.union([z.const('google-ai-plan'), z.const('grok-build')]).required(),
        thresholdPercent: z.number().min(1).max(100).step(1).required(),
      })).max(maxAgentProviderOverrides).default([]),
    }).volatile(),
  })
}
