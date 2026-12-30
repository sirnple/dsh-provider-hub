// The usage page's immutable snapshot store. It owns both route reads, so the
// component never touches `fetch` itself and a failed refresh replaces one
// field instead of the tree.
import { readUsageSnapshot, refreshProviderBalances } from '../lib/api.ts'
import { messageOf } from '../lib/format.ts'
import type { UsageLoadResult, UsageSnapshot } from '../types.ts'

export type UsageLoader = () => Promise<UsageLoadResult>

export interface UsageStoreSnapshot {
	status: 'idle' | 'ready' | 'error' | 'unsupported'
	loading: boolean
	data: UsageSnapshot | null
	error: any
	fetchedAt: number
	balancePending: boolean
}

export interface UsageStoreFace {
	listeners: Set<() => void>
	opened: boolean
	getSnapshot(): UsageStoreSnapshot
	subscribe(listener: () => void): () => void
	markOpened(): void
	shouldPoll(): boolean
	load(options?: { silent?: boolean }): Promise<void>
	refreshBalances(): Promise<any>
}

export class UsageStore implements UsageStoreFace {
	loader: UsageLoader
	balanceLoader: UsageLoader
	listeners: Set<() => void>
	/** One in-flight read at a time: a poll never stacks behind a slow Host. */
	pending: boolean
	reloadQueued: boolean
	balancePending: boolean
	/** Whether the page has been on screen, which gates polling. */
	opened: boolean
	snapshot: UsageStoreSnapshot
	getSnapshot: () => UsageStoreSnapshot
	subscribe: (listener: () => void) => () => void

	constructor(loader: UsageLoader, balanceLoader: UsageLoader) {
		this.loader = loader
		this.balanceLoader = balanceLoader
		this.listeners = new Set()
		this.pending = false
		this.reloadQueued = false
		this.balancePending = false
		this.opened = false
		this.snapshot = Object.freeze({
			status: 'idle',
			loading: false,
			data: null,
			error: null,
			fetchedAt: 0,
			balancePending: false,
		}) as UsageStoreSnapshot
		this.getSnapshot = () => this.snapshot
		this.subscribe = (listener: () => void) => {
			this.listeners.add(listener)
			return () => {
				this.listeners.delete(listener)
			}
		}
	}
	/** Publish a replaced snapshot and wake every subscriber. */
	update(patch: Partial<UsageStoreSnapshot>): void {
		this.snapshot = Object.freeze({ ...this.snapshot, ...patch }) as UsageStoreSnapshot
		for (const listener of [...this.listeners]) {
			try {
				listener()
			} catch {
				// A subscriber that throws must not stop the others.
			}
		}
	}
	/** The page mounted: read once, or re-read when the last read is stale. */
	markOpened(): void {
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
	shouldPoll(): boolean {
		return this.snapshot.status !== 'unsupported'
	}
	/**
	 * Read the snapshot. A failure keeps the last good data and records the
	 * classified error next to it, so the page shows stale numbers plus one
	 * inline warning instead of blanking.
	 * @param options - `{ silent: true }` for a background poll (no spinner).
	 */
	async load(options?: { silent?: boolean }): Promise<void> {
		const silent = options !== null && typeof options === 'object' && options.silent === true
		if (this.pending) {
			this.reloadQueued = true
			return
		}
		this.pending = true
		if (!silent) this.update({ loading: true })
		try {
			let result: UsageLoadResult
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
					error: { kind: result.kind, status: (result as any).status, message: (result as any).message },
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
	 * @returns `{kind:'ok'|'unsupported'|'failed'|'busy'}`.
	 */
	async refreshBalances(): Promise<any> {
		if (this.balancePending) return { kind: 'busy' }
		this.balancePending = true
		this.update({ balancePending: true })
		let result: UsageLoadResult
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
		return { kind: 'failed', error: { kind: result.kind, status: (result as any).status, message: (result as any).message } }
	}
}

/** Build one usage page store bound to the Host's two routes. */
export function createUsageStore(): UsageStore {
	return new UsageStore(readUsageSnapshot, refreshProviderBalances)
}
