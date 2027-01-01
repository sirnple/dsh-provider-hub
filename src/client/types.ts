// Shared client-side data shapes. These mirror the JSON the Host serves over
// the Remote namespaces and the /api routes; every field is optional where the
// Host may omit it or an older Host may not send it.

/** Locale reader bound by Cordis for the `provider-accounts` dictionary namespace. */
export type Translator = (key: string, vars?: Record<string, unknown>) => string

export interface ProviderAccount {
	id: string
	label: string
	ref: string
}

export interface ProviderModel {
	id: string
	name?: string
	contextWindow?: number
	maxTokens?: number
	reasoning?: boolean
	reasoningEfforts?: false | Record<string, string | null>
	compat?: Record<string, unknown>
	input?: string[]
	[key: string]: unknown
}

export interface RouteProfile {
	apiKeyEnv?: string
	api?: string
	baseURL?: string
	displayName?: string
	reasoning?: string
	models?: ProviderModel[]
	[key: string]: unknown
}

export interface ProviderRecord {
	id: string
	name: string
	catalog?: boolean
	api?: string
	baseURL?: string
	models?: ProviderModel[]
	reasoning?: string
	accounts: ProviderAccount[]
	balanceKind?: string
	loadBalance?: boolean
	[key: string]: unknown
}

export interface FailoverPolicy {
	enabled: boolean
	codes: string[]
	maxHops?: number
}

export interface CompactionOverride {
	provider: string
	thresholdPercent: number
}

export interface CompactionPolicy {
	configured: boolean
	thresholdPercent: number
	providerOverrides: CompactionOverride[]
	agentProviderOverrideEnabled: string[]
	agentProviderOverrides: CompactionOverride[]
}

export interface PageSnapshot {
	status: 'idle' | 'ready' | 'error'
	error: string | null
	missing: boolean
	loading: boolean
	writable: boolean
	providers: ProviderRecord[]
	routes: Record<string, RouteProfile>
	credentials: Record<string, { configured?: boolean; writable?: boolean }>
	diagnostics: Record<string, { displayName?: string; error?: string }>
	failover: FailoverPolicy
	compaction: CompactionPolicy
	modelCatalog: ModelCatalogGroup[]
	modelCatalogError: string | null
	revisions: Record<string, number | undefined>
	llmMounted: boolean
}

export interface ModelCatalogGroup {
	id: string
	name: string
	models: { id: string; name: string }[]
}

export type OperationResult =
	| { kind: 'ok'; routeActive?: boolean; needsModels?: boolean }
	| { kind: 'written'; view?: unknown }
	| { kind: 'conflict'; message?: string }
	| { kind: 'refused'; message?: string }
	| { kind: 'invalid'; key?: string; message?: string }
	| { kind: 'failed'; message?: string }
	| { kind: 'unsupported' }
	| { kind: 'valid' }
	| { kind: 'found'; models: unknown[] }
	| { kind: 'in-use'; message?: string }

/** Every callback the settings page receives instead of the Cordis context. */
export interface Operations {
	checkAccountInUse(input?: { providerId?: string; ref?: string }): Promise<{ inUse: boolean; message?: string }>
	read(): Promise<any>
	ensureGrokProvider(input: { index: number; label: string }): Promise<OperationResult>
	ensureChatGptProvider(input: { index: number; label: string }): Promise<OperationResult>
	testKey(input: { providerId: string; ref?: string }): Promise<OperationResult>
	discover(input: any): Promise<OperationResult>
	addAccount(input: any): Promise<OperationResult>
	addOAuthAccount(input: any): Promise<OperationResult>
	setProviderLoadBalance(input: { providerIndex: number; enabled: boolean }): Promise<OperationResult>
	activateAccount(input: any): Promise<OperationResult>
	updateAccount(input: any): Promise<OperationResult>
	removeAccount(input: any): Promise<OperationResult>
	addCatalogProvider(input: any): Promise<OperationResult>
	addCustomProvider(input: any): Promise<OperationResult>
	updateProvider(input: any): Promise<OperationResult>
	updateProviderModels(input: any): Promise<OperationResult>
	removeProvider(input: any): Promise<OperationResult>
	importRoutes(input: { entries: { id: string; route: any }[]; accountLabel: string }): Promise<OperationResult>
	setFailover(input: { enabled: boolean }): Promise<OperationResult>
	setCompaction(input: any): Promise<OperationResult>
}

export interface UsageModelCounters {
	requests: number
	failures: number
	input: number
	output: number
	cacheRead: number
	cacheWrite: number
	reasoning?: number
	lastUsedAt?: number
}

export interface UsageDayBucket {
	requests: number
	failures: number
	input: number
	output: number
	cacheRead: number
	cacheWrite: number
	models?: Record<string, UsageModelCounters>
}

export interface UsageAccountError {
	code: string
	at: number
}

export interface UsageAccount {
	providerId: string
	providerName: string
	ref: string
	label: string
	active: boolean
	requests: number
	failures: number
	switches: number
	input: number
	output: number
	cacheRead: number
	cacheWrite: number
	reasoning: number
	lastUsedAt?: number
	lastError?: UsageAccountError
	days: Record<string, UsageDayBucket>
	models: Record<string, UsageModelCounters>
}

export interface UsageBalanceField {
	key: string
	value: string
}

export interface UsageBalance {
	ok: boolean
	kind?: string
	fetchedAt: number
	error?: string
	fields: UsageBalanceField[]
	meters?: any[]
}

export interface UsageProviderRow {
	id: string
	name: string
	catalog: boolean
	activeRef: string
}

export interface UsageSnapshot {
	updatedAt: number
	providers: UsageProviderRow[]
	accounts: UsageAccount[]
	balances: Record<string, UsageBalance>
}

export type UsageWindowId = 'today' | '7d' | 'all'

export type UsageLoadResult =
	| { kind: 'ok'; data: UsageSnapshot }
	| { kind: 'unsupported' }
	| { kind: 'http'; status: number }
	| { kind: 'body' }
	| { kind: 'network'; message: string }

/** One usage account row after the time-window aggregation. */
export interface UsageWindowModelRow {
	id: string
	requests: number
	input: number
	output: number
	read: number
	write: number
}

export interface UsageWindowTotals {
	requests: number
	failures: number
	input: number
	output: number
	read: number
	write: number
	tokens: number
	uncachedInput: number
}
