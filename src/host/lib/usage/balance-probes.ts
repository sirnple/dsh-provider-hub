/**
 * Provider balance/quota probes and their per-instance refresh state.
 *
 * The probe adapters talk to each provider's own console (or official CLI)
 * and return rendered fields plus structured meters. Probe throttling lives on
 * the service instance, so two Host activations never share timers/flags.
 */
import { usageKey, type UsageLedger } from './ledger.js'

/** Version of the balance shape this Host writes. */
export const BALANCE_SHAPE_VERSION = 2
/** How stale a balance snapshot may get before a read refreshes it in the background. */
export const BALANCE_STALE_MS = 5 * 60_000
/** Retry a failed round sooner than the normal five-minute staleness window. */
export const BALANCE_RETRY_MS = 30_000

/**
 * Balance adapters inferred from a route id when the provider entry predates the
 * `balanceKind` field (or omits it). An explicit configured kind always wins.
 */
export const BALANCE_KIND_BY_ROUTE = new Map<string, string>([
  ['opencode-go', 'opencode-zen'],
  ['opencode', 'opencode-zen'],
  ['deepseek', 'deepseek'],
  ['openrouter', 'openrouter'],
  ['xai', 'xai'],
  ['chatgpt', 'chatgpt'],
])

/**
 * The balance adapter a provider uses: its configured `balanceKind`, else one
 * inferred from the route id, else none.
 */
export function balanceKindFor(provider: any): string {
  const configured = typeof provider?.balanceKind === 'string' ? provider.balanceKind.trim() : ''
  if (configured.length > 0) return configured
  return BALANCE_KIND_BY_ROUTE.get(provider?.id) ?? ''
}

/** A failed probe keeps the previous good reading, clearly marked stale. */
export function cachedBalanceReading(previous: any, kind: string): any {
  if (previous === null || typeof previous !== 'object') return undefined
  if (previous.kind !== kind || previous.version !== BALANCE_SHAPE_VERSION) return undefined
  if (previous.ok !== true && previous.stale !== true) return undefined
  const lastOkAt = typeof previous.lastOkAt === 'number' && Number.isFinite(previous.lastOkAt)
    ? previous.lastOkAt
    : previous.ok === true && typeof previous.fetchedAt === 'number' && Number.isFinite(previous.fetchedAt)
      ? previous.fetchedAt
      : undefined
  return {
    fields: Array.isArray(previous.fields) ? previous.fields : [],
    meters: Array.isArray(previous.meters) ? previous.meters : [],
    ...(lastOkAt === undefined ? {} : { lastOkAt }),
  }
}

/** A failed probe keeps the previous good reading, clearly marked stale. */
export function failedBalanceRecord(kind: string, previous: any, error: unknown): Record<string, any> {
  const cached = cachedBalanceReading(previous, kind)
  return {
    kind,
    ok: false,
    version: BALANCE_SHAPE_VERSION,
    fetchedAt: Date.now(),
    fields: cached === undefined ? [] : cached.fields,
    meters: cached === undefined ? [] : cached.meters,
    error: String(error ?? '').slice(0, 300),
    ...(cached === undefined ? {} : { stale: true, ...(cached.lastOkAt === undefined ? {} : { lastOkAt: cached.lastOkAt }) }),
  }
}

/**
 * Whether one successful probe carries positive evidence that no quota window
 * is throttled. Missing windows or an unrecognized status are not evidence.
 */
export function probeShowsQuotaRecovery(outcome: any): boolean {
  if (outcome?.ok !== true || outcome.stale === true) return false
  const meters = Array.isArray(outcome.meters) ? outcome.meters : []
  if (meters.length > 0) {
    for (const meter of meters) {
      if (meter === null || typeof meter !== 'object') return false
      const status = typeof meter.status === 'string' ? meter.status.trim().toLowerCase() : ''
      if (status.length > 0 && status !== 'ok') return false
      const percent = typeof meter.percent === 'number' && Number.isFinite(meter.percent) ? meter.percent : undefined
      if (percent !== undefined) {
        if (percent < 0 || percent >= 100) return false
      } else if (status !== 'ok') {
        return false
      }
    }
    return true
  }
  // These adapters have no window meters, but a successful answer from their
  // availability/balance endpoint is still positive proof of service.
  const fields = Array.isArray(outcome.fields) ? outcome.fields : []
  const field = (key: string): any => fields.find((entry: any) => entry?.key === key)?.value
  if (outcome.kind === 'xai') return field('status') === 'active'
  if (outcome.kind === 'deepseek') {
    const balance = Number.parseFloat(String(field('balance') ?? ''))
    return field('status') !== 'unavailable' && Number.isFinite(balance) && balance > 0
  }
  return false
}

/** Fetch JSON with a hard timeout; never logs the request or its credential. */
async function fetchJson(url: string, init: any, timeoutMs: number = 8000): Promise<{ status: number; ok: boolean; body: any; text: string }> {
  if (typeof fetch !== 'function') throw new Error('this Host has no fetch implementation')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    const text = await response.text()
    let body: any
    try {
      body = text.length === 0 ? undefined : JSON.parse(text)
    } catch {
      body = undefined
    }
    return { status: response.status, ok: response.ok, body, text: text.slice(0, 4000) }
  } finally {
    clearTimeout(timer)
  }
}

/** Format one number as a currency-ish string without assuming the currency. */
function money(value: any, currency?: string): string | undefined {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return undefined
  const amount = Math.abs(numeric) >= 100 ? numeric.toFixed(2) : numeric.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
  return typeof currency === 'string' && currency.length > 0 ? `${amount} ${currency}` : amount
}

/** Read the first defined number from a list of candidate paths. */
function pickNumber(source: any, paths: readonly string[]): number | undefined {
  for (const path of paths) {
    let node = source
    for (const segment of path.split('.')) {
      node = node !== null && typeof node === 'object' ? node[segment] : undefined
    }
    if (typeof node === 'number' && Number.isFinite(node)) return node
    if (typeof node === 'string' && node.trim().length > 0 && Number.isFinite(Number(node))) return Number(node)
  }
  return undefined
}

/** Known console URLs of the OpenCode Go / Zen subscriptions. */
const OPENCODE_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'
const OPENCODE_GO_STATUS_URL = 'https://opencode.ai/console/api/go/status'
const OPENCODE_BILLING_URL = 'https://opencode.ai/console/api/billing/status'

/** A US-dollar number from the provider's integer micro-cent amount (1e-8 USD). */
function microCentsToUSD(value: any): number | undefined {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return undefined
  return Math.round((numeric / 1e8) * 100) / 100
}

/** A US-dollar string from the provider's integer micro-cent amount (1e-8 USD). */
function dollarsFromMicroCents(value: any): string | undefined {
  const numeric = microCentsToUSD(value)
  if (numeric === undefined) return undefined
  return `$${numeric.toFixed(2)}`
}

export interface BalanceProbeDeps {
  ledger: UsageLedger
  configuredProviders(config: any): any[]
  usageProviders(config: any): any[]
  currentRef(ctx: any, provider: any): string | undefined
  optionalService(ctx: any, name: string): any
  warn(ctx: any, message: string, error: unknown): void
  messageOf(error: unknown): string
  queryChatGptUsage(key: any, ctx: any, ref: any): Promise<any>
  queryGoogleUsage(input: any, ref: any): Promise<any>
  chatgptProvider?: string
  googleAgentProvider?: string
  externalAgentIds?: readonly string[]
}

export interface BalanceProbeService {
  hasAdapter(kind: string): boolean
  testAccountKey(ctx: any, config: any, providerId: string, ref?: string): Promise<any>
  hasUnprobedAccount(config: any): boolean
  maybeRefreshBalances(ctx: any, config: any): Promise<any> | undefined
  refreshBalances(ctx: any, config: any): Promise<number>
}

/** Create the balance probe service bound to one ledger and probe-throttle state. */
export function createBalanceProbeService(deps: BalanceProbeDeps): BalanceProbeService {
  const chatgptProvider = deps.chatgptProvider ?? 'chatgpt'
  const googleAgentProvider = deps.googleAgentProvider ?? 'google-ai-plan'
  const externalAgentIds = deps.externalAgentIds ?? []
  const adapters = new Map<string, (input: any) => Promise<any>>()

  adapters.set('opencode-zen', async ({ key }: any) => {
    const headers = { authorization: `Bearer ${key}`, accept: 'application/json' }
    const fields: any[] = []
    /** One gauge per usage window; the console adds exact dollars when it answers. */
    const gauges = new Map<string, any>()
    const gauge = (id: string) => {
      let found = gauges.get(id)
      if (found === undefined) {
        found = { id, percent: undefined, usedUSD: undefined, limitUSD: undefined, resetsAt: undefined, status: undefined }
        gauges.set(id, found)
      }
      return found
    }
    const usage = await fetchJson(OPENCODE_USAGE_URL, { headers }, 15_000)
    if (!usage.ok) throw new Error(`usage endpoint answered ${usage.status}`)
    const windows = usage.body?.usage
    if (windows === null || typeof windows !== 'object') throw new Error('usage response carried no windows')
    for (const [name, id] of [['rolling', 'fiveHour'], ['weekly', 'weekly'], ['monthly', 'monthly']] as const) {
      const window = windows[name]
      if (window === null || typeof window !== 'object') continue
      if (typeof window.percent === 'number' && Number.isFinite(window.percent)) gauge(id).percent = window.percent
      if (typeof window.resetsAt === 'string') gauge(id).resetsAt = window.resetsAt
      if (typeof window.status === 'string') gauge(id).status = window.status
      // Textual mirror, for accessibility and for a client that only renders fields.
      if (typeof window.percent === 'number') fields.push({ key: name, value: `${Math.round(window.percent * 100) / 100}%` })
      if (typeof window.resetsAt === 'string') fields.push({ key: `${name}Reset`, value: window.resetsAt })
      if (typeof window.status === 'string' && window.status !== 'ok') fields.push({ key: `${name}Status`, value: window.status })
    }

    // Undocumented console endpoints: dollars per window and the prepaid balance.
    try {
      const billing = await fetchJson(OPENCODE_BILLING_URL, { headers })
      if (billing.ok) {
        const balance = dollarsFromMicroCents(pickNumber(billing.body, ['availableMicroCents', 'balanceMicroCents']))
        if (balance !== undefined) fields.push({ key: 'balance', value: balance })
      }
    } catch {
      // Console is optional.
    }
    try {
      const status = await fetchJson(OPENCODE_GO_STATUS_URL, { headers })
      if (status.ok && status.body !== null && typeof status.body === 'object') {
        const meters = status.body.access?.meters
        for (const [meter, id] of [['fiveHour', 'fiveHour'], ['week', 'weekly'], ['month', 'monthly']] as const) {
          const entry = meters?.[meter]
          if (entry === null || typeof entry !== 'object') continue
          const used = microCentsToUSD(entry.usedMicroCents)
          const limit = microCentsToUSD(entry.limitMicroCents)
          if (used !== undefined && limit !== undefined) {
            const found = gauge(id)
            found.usedUSD = used
            found.limitUSD = limit
            const formattedUsed = dollarsFromMicroCents(entry.usedMicroCents)
            const formattedLimit = dollarsFromMicroCents(entry.limitMicroCents)
            if (formattedUsed !== undefined && formattedLimit !== undefined) {
              fields.push({ key: `${id}Spend`, value: `${formattedUsed} / ${formattedLimit}` })
            }
          }
          if (typeof entry.resetsAt === 'string' && gauge(id).resetsAt === undefined) gauge(id).resetsAt = entry.resetsAt
        }
      }
    } catch {
      // Console is optional.
    }
    return { fields, meters: [...gauges.values()] }
  })

  // DeepSeek's documented balance endpoint.
  adapters.set('deepseek', async ({ key }: any) => {
    const response = await fetchJson('https://api.deepseek.com/user/balance', {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
    })
    if (!response.ok) throw new Error(`balance endpoint answered ${response.status}`)
    const info = Array.isArray(response.body?.balance_infos) ? response.body.balance_infos[0] : undefined
    if (info === null || typeof info !== 'object') throw new Error('balance response carried no balance_infos')
    const currency = typeof info.currency === 'string' ? info.currency : ''
    const fields: any[] = []
    for (const [field, source] of [['balance', 'total_balance'], ['granted', 'granted_balance'], ['toppedUp', 'topped_up_balance']] as const) {
      const value = info[source]
      if (typeof value === 'string' || typeof value === 'number') {
        fields.push({ key: field, value: currency.length > 0 ? `${value} ${currency}` : String(value) })
      }
    }
    if (response.body.is_available === false) fields.push({ key: 'status', value: 'unavailable' })
    return { fields }
  })

  // OpenRouter's credits endpoint: purchased credits and lifetime usage.
  adapters.set('openrouter', async ({ key }: any) => {
    const response = await fetchJson('https://openrouter.ai/api/v1/credits', {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
    })
    if (!response.ok) throw new Error(`credits endpoint answered ${response.status}`)
    const total = pickNumber(response.body, ['data.total_credits'])
    const used = pickNumber(response.body, ['data.total_usage'])
    const fields: any[] = []
    if (total !== undefined) fields.push({ key: 'limit', value: money(total) ?? String(total) })
    if (used !== undefined) fields.push({ key: 'used', value: money(used) ?? String(used) })
    if (total !== undefined && used !== undefined) fields.push({ key: 'balance', value: money(total - used) ?? String(total - used) })
    const meters: any[] = []
    if (total !== undefined && total > 0 && used !== undefined) {
      meters.push({
        id: 'credits',
        percent: Math.min(100, Math.max(0, (used / total) * 100)),
        usedUSD: used,
        limitUSD: total,
        resetsAt: undefined,
        status: undefined,
      })
    }
    return { fields, meters }
  })

  // xAI publishes no usage/quota endpoint; the probe checks key usability and
  // reports why `/v1/models` refused when it did.
  adapters.set('xai', async ({ key }: any) => {
    const headers = { authorization: `Bearer ${key}`, accept: 'application/json' }
    const models = await fetchJson('https://api.x.ai/v1/models', { headers })
    if (!models.ok) {
      const detail = models.body !== null && typeof models.body === 'object' && typeof models.body.error === 'string'
        ? models.body.error
        : `endpoint answered ${models.status}`
      let flag = ''
      try {
        const info = await fetchJson('https://api.x.ai/v1/api-key', { headers })
        const body = info.body !== null && typeof info.body === 'object' ? info.body : {}
        if (info.ok && body.team_blocked === true) flag = 'team_blocked · '
        else if (info.ok && body.api_key_blocked === true) flag = 'api_key_blocked · '
      } catch {
        // Keep the models message; the flag is extra context.
      }
      throw new Error(flag + detail)
    }
    const fields: any[] = [{ key: 'status', value: 'active' }]
    const listed = models.body !== null && typeof models.body === 'object' && Array.isArray(models.body.data)
      ? models.body.data.length
      : undefined
    if (listed !== undefined) fields.push({ key: 'modelCount', value: String(listed) })
    try {
      const info = await fetchJson('https://api.x.ai/v1/api-key', { headers })
      const body = info.body !== null && typeof info.body === 'object' ? info.body : {}
      if (info.ok && typeof body.name === 'string' && body.name.length > 0) fields.push({ key: 'keyName', value: body.name })
    } catch {
      // The key name is decoration; the models call already decided usability.
    }
    return { fields, meters: [] }
  })

  // ChatGPT subscription quota: the Codex usage endpoint supplies rolling and weekly windows.
  adapters.set(chatgptProvider, async ({ key, ctx, account }: any) => {
    const billing = await deps.queryChatGptUsage(key, ctx, account?.ref)
    const fields = billing.plan === undefined ? [] : [{ key: 'plan', value: billing.plan }]
    return { fields, meters: billing.meters }
  })

  // Google AI Plan subscription quota: official `agy usage --json`, no API key required.
  adapters.set(googleAgentProvider, async ({ account }: any) => deps.queryGoogleUsage(undefined, account?.ref))

  adapters.set('grok-build', async () => {
    throw new Error('grok usage: this CLI route cannot read the plan limit; retained the last cached reading')
  })
  for (const agentId of externalAgentIds) {
    adapters.set(agentId, async () => {
      throw new Error(`${agentId} usage: this CLI route cannot read the plan limit; local prompt/token accounting remains active`)
    })
  }

  /** Agent adapters authenticate through their own official CLI, not a stored key. */
  const KEYLESS_BALANCE_KINDS = new Set<string>([googleAgentProvider, 'grok-build', ...externalAgentIds])

  const probeProviderBalance = async (input: { key: string; provider: any; account: any; ctx: any }): Promise<any> => {
    const adapter = adapters.get(balanceKindFor(input.provider))
    if (adapter === undefined) throw new Error(`no balance probe for route "${input.provider?.id ?? ''}"`)
    return adapter(input)
  }

  // Per-instance probe throttling state.
  let lastBalanceProbeAt = 0
  let lastBalanceProbeFailed = false
  let balanceProbeRunning = false

  const hasAdapter = (kind: string): boolean => adapters.has(kind)

  const hasUnprobedAccount = (config: any): boolean => {
    for (const provider of deps.usageProviders(config)) {
      if (!adapters.has(balanceKindFor(provider))) continue
      for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
        if (typeof account?.ref !== 'string' || account.ref.length === 0) continue
        const entry = deps.ledger.getBalance(usageKey(provider.id, account.ref))
        if (entry === undefined || entry.version !== BALANCE_SHAPE_VERSION) return true
      }
    }
    return false
  }

  const refreshBalances = async (ctx: any, config: any): Promise<number> => {
    const credentials = deps.optionalService(ctx, 'credentials')
    let probed = 0
    lastBalanceProbeFailed = false
    for (const provider of deps.usageProviders(config)) {
      const kind = balanceKindFor(provider)
      if (!adapters.has(kind)) continue
      for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
        if (typeof account?.ref !== 'string' || account.ref.length === 0) continue
        const key = usageKey(provider.id, account.ref)
        const startedAt = Date.now()
        let outcome: any
        try {
          let value = ''
          if (!KEYLESS_BALANCE_KINDS.has(kind)) {
            const resolved = credentials !== undefined && typeof credentials.resolve === 'function'
              ? await credentials.resolve(account.ref)
              : undefined
            value = typeof resolved?.value === 'string' ? resolved.value : ''
            if (value.length === 0) throw new Error(`credential "${account.ref}" is not configured`)
          }
          const result = await probeProviderBalance({ key: value, provider, account, ctx })
          outcome = { kind, ok: true, version: BALANCE_SHAPE_VERSION, fetchedAt: Date.now(), fields: result.fields ?? [], meters: result.meters ?? [], error: undefined }
        } catch (error) {
          lastBalanceProbeFailed = true
          outcome = failedBalanceRecord(kind, deps.ledger.getBalance(key), deps.messageOf(error))
        }
        deps.ledger.setBalance(key, outcome)
        if (outcome.ok) deps.ledger.clearRecoveredQuotaError(provider.id, account.ref, startedAt, outcome, probeShowsQuotaRecovery)
        probed += 1
      }
    }
    deps.ledger.markDirty()
    lastBalanceProbeAt = Date.now()
    return probed
  }

  const maybeRefreshBalances = (ctx: any, config: any): Promise<any> | undefined => {
    if (balanceProbeRunning) return undefined
    const missing = hasUnprobedAccount(config)
    // A missing (or outdated) entry means the provider, the account or this Host's
    // parsing is new; staleness alone must not hide a quota for five minutes.
    const wait = lastBalanceProbeFailed ? BALANCE_RETRY_MS : BALANCE_STALE_MS
    if (Date.now() - lastBalanceProbeAt < wait && !missing) return undefined
    balanceProbeRunning = true
    const round = refreshBalances(ctx, config)
      .then(() => {
        lastBalanceProbeAt = Date.now()
        deps.ledger.save()
      })
      .catch((error) => deps.warn(ctx, 'balance probe failed', error))
      .finally(() => { balanceProbeRunning = false })
    // Only a repair is worth waiting for; a plain staleness refresh stays in the
    // background so the snapshot answers immediately.
    return missing ? round : undefined
  }

  const testAccountKey = async (ctx: any, config: any, providerId: string, ref?: string): Promise<any> => {
    const provider = deps.configuredProviders(config).find((candidate: any) => candidate.id === providerId)
    if (provider === undefined) return { supported: false, reason: 'unknown-provider' }
    const accounts = (Array.isArray(provider.accounts) ? provider.accounts : [])
      .filter((candidate: any) => typeof candidate?.ref === 'string' && candidate.ref.length > 0)
    const wanted = ref ?? deps.currentRef(ctx, provider)
    const account = accounts.find((candidate: any) => candidate.ref === wanted) ?? accounts[0]
    if (account === undefined) return { supported: false, reason: 'unknown-account' }
    const kind = balanceKindFor(provider)
    if (!adapters.has(kind)) return { supported: false, reason: 'no-probe', kind }

    const key = usageKey(provider.id, account.ref)
    const startedAt = Date.now()
    const record = (ok: boolean, fields: any[], meters: any[], error?: unknown): void => {
      const outcome = ok
        ? { kind, ok: true, version: BALANCE_SHAPE_VERSION, fetchedAt: Date.now(), fields, meters, error }
        : failedBalanceRecord(kind, deps.ledger.getBalance(key), error)
      deps.ledger.setBalance(key, outcome)
      if (ok) deps.ledger.clearRecoveredQuotaError(provider.id, account.ref, startedAt, outcome, probeShowsQuotaRecovery)
      deps.ledger.markDirty()
      deps.ledger.save()
    }
    const credentials = deps.optionalService(ctx, 'credentials')
    let value = ''
    try {
      const resolved = typeof credentials?.resolve === 'function' ? await credentials.resolve(account.ref) : undefined
      value = typeof resolved?.value === 'string' ? resolved.value : ''
    } catch {
      value = ''
    }
    if (value.length === 0) {
      const error = `credential "${account.ref}" is not configured`
      record(false, [], [], error)
      return { supported: true, ok: false, ref: account.ref, error }
    }
    try {
      const result = await probeProviderBalance({ key: value, provider, account, ctx })
      record(true, result.fields ?? [], result.meters ?? [], undefined)
      return { supported: true, ok: true, ref: account.ref }
    } catch (error) {
      const message = deps.messageOf(error).slice(0, 300)
      record(false, [], [], message)
      return { supported: true, ok: false, ref: account.ref, error: message }
    }
  }

  return { hasAdapter, testAccountKey, hasUnprobedAccount, maybeRefreshBalances, refreshBalances }
}
