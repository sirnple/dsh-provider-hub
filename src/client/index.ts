// Cordis plugin entry for the browser half of Provider Hub. The build wraps the
// bundled output in the DSH `window.__ModuleLoader__.load` factory (see
// scripts/build.mjs); this module only exports the plugin face.
import { LOCALE_NS } from './constants.ts'
import { ProviderAccountsSection } from './features/providers/ProviderAccountsSection.tsx'
import { UsageSection } from './features/usage/UsageSection.tsx'
import { en } from './locales/en.ts'
import { zh } from './locales/zh.ts'
import { createOperations } from './operations/index.ts'
import { ProviderAccountsStore } from './stores/accounts-store.ts'
import { createUsageStore } from './stores/usage-store.ts'
import { ensureStyles } from './styles/index.ts'

/** Required services (cordis fiber inject); the target slot arrives through `slots.inject`. */
export const inject = ['slots', 'locale', 'remote', 'remote.settings', 'remote.credentials', 'remote.llm', 'remote.models']

/**
 * Register the settings section on `settings.section` (the provider/account
 * editor) and the usage section on the built-in Session panel's
 * `conversation.session.panel.section` list. The stores are exposed as inject
 * faces, so no card ever sees a Remote namespace.
 */
export function apply(ctx: any): void {
	ensureStyles()
	const t = ctx.locale.bind(LOCALE_NS)
	let store: ProviderAccountsStore
	const operations = createOperations(ctx, () => store.getSnapshot(), t)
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
