// Settings-page snapshot store. One immutable snapshot is replaced on every
// load so `useSyncExternalStore` can compare by identity.
import { COMPACTION_DEFAULTS } from '../constants.ts'
import { messageOf } from '../lib/format.ts'
import { React } from '../lib/react-env.ts'
import type { PageSnapshot } from '../types.ts'

export type SnapshotLoader = () => Promise<any>

export class ProviderAccountsStore {
	loader: SnapshotLoader
	listeners: Set<() => void>
	pending: boolean
	reloadRequested: boolean
	/** Whether one read has succeeded; a failed first read may be retried on mount. */
	settled: boolean
	/** When the last successful read finished, so a remount can tell stale data. */
	lastLoadedAt: number
	/** Whether the page has mounted, which gates refresh-on-invalidation. */
	opened: boolean
	snapshot: PageSnapshot
	getSnapshot: () => PageSnapshot
	subscribe: (listener: () => void) => () => void

	constructor(loader: SnapshotLoader) {
		this.loader = loader
		this.listeners = new Set()
		this.pending = false
		this.reloadRequested = false
		this.settled = false
		this.lastLoadedAt = 0
		this.opened = false
		this.snapshot = {
			status: 'idle',
			error: null,
			missing: false,
			loading: false,
			writable: true,
			providers: [],
			routes: {},
			credentials: {},
			diagnostics: {},
			failover: { enabled: false, codes: [], maxHops: undefined },
			compaction: { configured: false, ...(COMPACTION_DEFAULTS as any) },
			modelCatalog: [],
			modelCatalogError: null,
			revisions: {},
			llmMounted: false,
		}
		this.getSnapshot = () => this.snapshot
		this.subscribe = (listener: () => void) => {
			this.listeners.add(listener)
			return () => {
				this.listeners.delete(listener)
			}
		}
	}
	/** Publish a replaced snapshot and wake every subscriber. */
	update(patch: Partial<PageSnapshot>): void {
		this.snapshot = Object.freeze({ ...this.snapshot, ...patch }) as PageSnapshot
		for (const listener of [...this.listeners]) {
			try {
				listener()
			} catch {
				// A subscriber that throws must not stop the others.
			}
		}
	}
	/** Load once, when the page first mounts (or retry a first read that failed). */
	ensureLoaded(): void {
		if (this.pending) return
		if (this.snapshot.status === 'idle' || (this.snapshot.status === 'error' && !this.settled)) void this.load()
	}
	/** The page is on screen: allow pushed invalidations and refresh data from an earlier visit. */
	markOpened(): void {
		this.opened = true
		if (this.snapshot.status === 'idle' || (this.snapshot.status === 'error' && !this.settled)) {
			this.ensureLoaded()
			return
		}
		// Data warmed at activation is reused; anything older is re-read on mount.
		if (this.lastLoadedAt === 0 || Date.now() - this.lastLoadedAt >= 1000) void this.load()
	}
	markClosed(): void {
		this.opened = false
	}
	async load(): Promise<void> {
		if (this.pending) {
			this.reloadRequested = true
			return
		}
		this.pending = true
		this.reloadRequested = false
		this.update({ loading: true })
		let result: any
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
	finishLoad(): void {
		if (!this.reloadRequested) return
		this.reloadRequested = false
		void this.load()
	}
}

/** Subscribe to a store snapshot (the hook the injected face names `hooks.snapshot`). */
export function useSnapshot(store: ProviderAccountsStore | { subscribe: any; getSnapshot: any }): any {
	return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
