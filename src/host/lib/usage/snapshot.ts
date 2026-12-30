/**
 * Read model behind the "用量与余额" page. Builds a JSON-safe snapshot of
 * providers, per-account usage and cached balances from one ledger instance.
 */
import { count, usageKey, type UsageLedger } from './ledger.js'

const CHATGPT_PROVIDER = 'chatgpt'

/**
 * The OAuth sign-in label is only a placeholder until the token's own email is
 * known. Keep a deliberately chosen custom label, but let the real identity
 * replace the fallback written by an early login or by either UI locale.
 */
export function nativeAccountLabel(ref: string, rawLabel: string, identity?: string): string {
  if (identity === undefined) return rawLabel
  const generic = rawLabel.length === 0
    || rawLabel === ref
    || rawLabel === 'Grok Build'
    || rawLabel === 'ChatGPT'
    || /^Grok Build(?: 账号| account)$/i.test(rawLabel)
    || /^ChatGPT(?: 账号| account)$/i.test(rawLabel)
    || /^Grok Build · [0-9a-f]{8}$/i.test(rawLabel)
    || /^ChatGPT · [0-9a-f]{8}$/i.test(rawLabel)
  return generic ? identity : rawLabel
}

/** Project one balance entry for the page without its raw probe exception. */
export function balanceSnapshot(entry: any): any {
  if (entry === null || typeof entry !== 'object') return entry
  const wire = { ...entry }
  delete wire.error
  return wire
}

/** Render one account row of the snapshot the page consumes. */
export function accountSnapshot(provider: any, account: any, entry: any, active: boolean, chatgptIdentities: Map<string, string | undefined>): any {
  const row = entry ?? {}
  const storedLabel = typeof account.label === 'string' && account.label.length > 0 ? account.label : account.ref
  // The ledger retains raw failure text for local diagnosis, but the page only
  // needs the stable failure class. Never send the raw exception to the UI.
  const lastError = row.lastError !== null && typeof row.lastError === 'object'
    ? { code: typeof row.lastError.code === 'string' ? row.lastError.code.slice(0, 80) : '', at: count(row.lastError.at) }
    : null
  return {
    providerId: provider.id,
    providerName: typeof provider.name === 'string' && provider.name.length > 0 ? provider.name : provider.id,
    ref: account.ref,
    label: nativeAccountLabel(
      account.ref,
      storedLabel,
      provider.id === CHATGPT_PROVIDER ? chatgptIdentities.get(account.ref) : undefined,
    ),
    active: active === true,
    requests: count(row.requests),
    failures: count(row.failures),
    switches: count(row.switches),
    input: count(row.input),
    output: count(row.output),
    cacheRead: count(row.cacheRead),
    cacheWrite: count(row.cacheWrite),
    reasoning: count(row.reasoning),
    lastUsedAt: count(row.lastUsedAt) || null,
    lastError,
    days: row.days ?? {},
    models: row.models ?? {},
  }
}

export interface UsageSnapshotDeps {
  ledger: UsageLedger
  configuredProviders(config: any): any[]
  usageProviders(config: any): any[]
  currentRef(ctx: any, provider: any): string | undefined
  balanceKindFor(provider: any): string
  /** Drain the ACP usage inbox into the ledger; returns how many events were applied. */
  drainAcpEvents(): number
  refreshGoogleSystemIdentity(): Promise<unknown>
  readChatGptTokens(ctx: any, ref: string): Promise<any>
  chatgptAccountIdentity(tokens: any): string | undefined
}

/**
 * The complete read model behind the "用量与余额" page.
 */
export function buildUsageSnapshot(ctx: any, config: any, chatgptIdentities: Map<string, string | undefined>, deps: UsageSnapshotDeps): any {
  deps.drainAcpEvents()
  const { accounts: ledgerAccounts, balances: ledgerBalances, updatedAt } = deps.ledger.getState()
  const providers: any[] = []
  const accounts: any[] = []
  for (const provider of deps.usageProviders(config)) {
    const activeRef = provider.activeRef ?? deps.currentRef(ctx, provider)
    providers.push({
      id: provider.id,
      name: typeof provider.name === 'string' && provider.name.length > 0 ? provider.name : provider.id,
      catalog: provider.catalog !== false,
      balanceKind: deps.balanceKindFor(provider),
      activeRef: activeRef ?? null,
    })
    for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
      if (typeof account?.ref !== 'string' || account.ref.length === 0) continue
      accounts.push(accountSnapshot(provider, account, ledgerAccounts[usageKey(provider.id, account.ref)], account.ref === activeRef, chatgptIdentities))
    }
  }
  return {
    updatedAt,
    providers,
    accounts,
    balances: Object.fromEntries(Object.entries(ledgerBalances).map(([key, entry]) => [key, balanceSnapshot(entry)])),
  }
}

/** Read-model snapshot with the verified OAuth email applied to placeholder labels. */
export async function buildUsageSnapshotLive(ctx: any, config: any, deps: UsageSnapshotDeps): Promise<any> {
  await deps.refreshGoogleSystemIdentity()
  const chatgptIdentities = new Map<string, string | undefined>()
  for (const provider of deps.configuredProviders(config)) {
    if (provider.id !== CHATGPT_PROVIDER) continue
    for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
      const ref = account?.ref
      if (typeof ref !== 'string' || ref.length === 0) continue
      try {
        chatgptIdentities.set(ref, deps.chatgptAccountIdentity(await deps.readChatGptTokens(ctx, ref)))
      } catch {
        // An unreadable credential leaves its configured label in place.
      }
    }
  }
  return buildUsageSnapshot(ctx, config, chatgptIdentities, deps)
}
