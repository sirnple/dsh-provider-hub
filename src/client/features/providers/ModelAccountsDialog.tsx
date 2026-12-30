import { LoadBalanceRow, Modal } from '../../components/shared.tsx'
import { asString, messageOf } from '../../lib/format.ts'
import { displayProviderName, isNativeProvider } from '../../lib/providers.ts'
import { React, h } from '../../lib/react-env.ts'
import { credentialConfigured } from '../../lib/schema.ts'
import { notifyAccountsChanged } from '../../stores/agents-store.ts'
export function ModelAccountsDialog({ t, state, operations, controller, request, onClose, onNext }: any) {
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
	const active = accounts.find((account: any) => account.ref === activeRef) ?? accounts[0]
	const native = isNativeProvider(provider.id)
	const activate = async (account: any, accountIndex: any) => {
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
	const setModelLoadBalance = async (enabled: any) => {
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
	const openNext = (next: any) => { onClose(); onNext(next) }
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
					onToggle: (enabled: any) => { void setModelLoadBalance(enabled) },
				})
				: null,
			error === null ? null : h('p', { className: 'pa-error', role: 'alert', style: { margin: 0 } }, error),
			accounts.length === 0 ? h('p', { className: 'pa-hint', style: { margin: '4px 0' } }, native ? '暂无登录账号' : '暂无账号') : null,
			h('div', { className: 'ps-accountsDialog' }, accounts.map((account: any, accountIndex: any) => {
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
