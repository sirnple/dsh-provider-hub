/** The settings page itself. */
import { ProviderMark } from '../../assets/logos.ts'
import { AgentProvidersCard } from '../agents/AgentProvidersCard.tsx'
import { ExternalAgentProvidersList } from '../agents/ExternalAgentProvidersList.tsx'
import { GoogleAiPlanCard } from '../agents/GoogleAiPlanCard.tsx'
import { AccountDialog, DeleteAccountDialog, DeleteProviderDialog, OAuthAccountDialog } from './AccountDialogs.tsx'
import { AddProviderDialog } from './AddProviderDialog.tsx'
import { CompactionCard } from './CompactionCard.tsx'
import { EditProviderDialog } from './EditProviderDialog.tsx'
import { FailoverCard } from './FailoverCard.tsx'
import { ModelAccountsDialog } from './ModelAccountsDialog.tsx'
import { compareProviderNames } from '../../lib/pinyin.ts'
import { displayProviderName, isNativeProvider } from '../../lib/providers.ts'
import { React, h } from '../../lib/react-env.ts'
import { credentialConfigured } from '../../lib/schema.ts'
import { useSnapshot } from '../../stores/accounts-store.ts'
import { notifyAccountsChanged } from '../../stores/agents-store.ts'
export function ProviderAccountsSection(props: any) {
	const { t, controller, operations, usage } = props
	const state = useSnapshot(controller)
	const [notice, setNotice] = React.useState(null)
	const [dialog, setDialog] = React.useState(null)
	const [providerFilter, setProviderFilter] = React.useState('all')
	const [savingFailover, setSavingFailover] = React.useState(false)
	/** The account whose activation write is in flight, if any. */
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
	const announce = (kind: any, text: any) => setNotice({ kind, text })
const saved = (message: any) => {
	setDialog(null)
	announce('success', message ?? t('saved'))
	void controller.load()
	notifyAccountsChanged()
	void usage?.load({ silent: true })
}
	const openDialog = (request: any) => {
		setNotice(null)
		setDialog(request)
	}
	const toggleFailover = async (enabled: any) => {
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
	const header = h('div', { className: 'ps-top' },
		h('h2', { className: 'ps-title' }, '提供商'))
	if (state.status !== 'ready') return null
	const readOnly = state.writable !== true
	const disabled = readOnly
	const modelEntries = (state.providers ?? [])
		.map((provider: any, providerIndex: any) => ({ provider, providerIndex }))
		.filter(({ provider }: any) => !['grok-build', 'antigravity-acp', 'gemini-oauth'].includes(provider.id))
		.sort((a: any, b: any) => compareProviderNames(a.provider, b.provider))
	const visibleModels = providerFilter === 'agent' ? [] : modelEntries
	const filterButton = (value: any, label: any) => h('button', {
		key: value,
		type: 'button',
		role: 'tab',
		'aria-selected': providerFilter === value,
		onClick: () => setProviderFilter(value),
	}, label)
	const modelRows = visibleModels.map(({ provider, providerIndex }: any) => {
		const route = state.routes?.[provider.id]
		const native = isNativeProvider(provider.id)
		const anyConfigured = provider.accounts.some((account: any) => credentialConfigured(state.credentials, account.ref))
		const customDraft = !native && provider.catalog === false
		const modelCount = Array.isArray(provider.models) ? provider.models.length : 0
		const enabled = anyConfigured && (!customDraft || (modelCount > 0 && route !== undefined))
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
	/** Render whichever dialog is open; each owns its own draft and busy state. */
	function renderDialog() {
		const request = dialog
		if (request === null) return null
		const shared = { t, state, operations, controller, request, onClose: () => setDialog(null), onSaved: saved }
		if (request.kind === 'account-add' || request.kind === 'account-edit') return h(AccountDialog, { key: 'account', ...shared })
		if (request.kind === 'oauth-account') return h(OAuthAccountDialog, { key: 'oauth-account', ...shared })
		if (request.kind === 'account-delete') return h(DeleteAccountDialog, { key: 'account-delete', t, state, operations, controller, request, onClose: shared.onClose, onSaved: saved })
		if (request.kind === 'provider-accounts') return h(ModelAccountsDialog, { key: 'provider-accounts', ...shared, onNext: (next: any) => setDialog(next) })
		if (request.kind === 'provider-add') return h(AddProviderDialog, { key: 'provider-add', ...shared })
		if (request.kind === 'provider-edit' || request.kind === 'provider-models') return h(EditProviderDialog, { key: 'provider-edit', ...shared, onNext: (next: any) => setDialog(next) })
		return h(DeleteProviderDialog, { key: 'provider-delete', t, operations, controller, request, onClose: shared.onClose, onSaved: saved })
	}

}