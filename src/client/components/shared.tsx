//#region shared UI
/** Render inside a body portal when the module registry offers react-dom. */
import { CUSTOM_AGENT_ENV_KEY_PATTERN, REASONING_EFFORT_PRESETS } from '../constants.ts'
import { copy, cx, formatContextK } from '../lib/format.ts'
import { manualModelsFromText, mergeModelItems, reasoningEffortsForPreset, reasoningPresetOf } from '../lib/models.ts'
import { DshTooltip, React, h, reactDom } from '../lib/react-env.ts'
export function portal(node: any) {
	if (reactDom !== undefined && typeof document !== 'undefined' && document.body !== null) return reactDom.createPortal(node, document.body)
	return node
}
/** Official compact DSH tooltip for a short, single-line hint. */
export function HintTooltip({ label, children, side = 'top', maxWidth = 320 }: any) {
	return h(DshTooltip, { label, side, portal: true, delayMs: 250, focusDelayMs: 0, maxWidth }, children)
}
/**
 * Break a long two-clause status at its first punctuation mark instead of
 * letting the narrow card split a Chinese word or leave a short orphan.
 */
export function cardStatusText(status: any) {
	const text = String(status)
	if (text.includes('\n')) return text
	const match = text.match(/^(.+?[.。，,;；])\s*(.+)$/)
	return match === null ? text : `${match[1]}\n${match[2]}`
}
/** A configured/missing key dot with a spoken label. */
export function StatusDot({ on, label }: any) {
	return h('span', { className: cx('pa-dot', on ? 'pa-dotOn' : 'pa-dotOff'), role: 'img', 'aria-label': label })
}
/** One labeled field; the label is bound to the control by id. */
export function Field({ id, label, hint, children }: any) {
	return h('div', { className: 'pa-field' },
		h('label', { className: 'pa-label', htmlFor: id }, label),
		children,
		hint === undefined ? null : h('p', { className: 'pa-hint' }, hint))
}
/** Write-only secret input with a reveal toggle. */
export function KeyInput({ id, value, onChange, disabled, t, placeholder, autoFocus }: any) {
	const [revealedValue, setRevealedValue] = React.useState(undefined)
	const revealed = value.length > 0 && revealedValue === value
	return h('div', { className: 'pa-keyWrap' },
		h('input', {
			id,
			className: cx('pa-input', value.length > 0 && 'pa-keyFilled'),
			type: revealed ? 'text' : 'password',
			autoComplete: 'new-password',
			autoCapitalize: 'off',
			autoCorrect: 'off',
			spellCheck: false,
			value,
			disabled,
			placeholder,
			'data-autofocus': autoFocus === true ? '' : undefined,
			onChange: (event: any) => {
				setRevealedValue(undefined)
				onChange(event.target.value)
			},
		}),
		value.length === 0 ? null : h('button', {
			type: 'button',
			className: 'pa-keyToggle',
			'aria-label': t(revealed ? 'keyHide' : 'keyReveal'),
			'aria-pressed': revealed,
			disabled,
			onClick: () => setRevealedValue(revealed ? undefined : value),
		}, h('svg', {
			width: 16,
			height: 16,
			viewBox: '0 0 16 16',
			fill: 'none',
			stroke: 'currentColor',
			strokeWidth: 1.3,
			strokeLinecap: 'round',
			'aria-hidden': 'true',
		}, h('path', { d: revealed ? 'M1.5 8C2.9 5.25 5.25 3.5 8 3.5C10.75 3.5 13.1 5.25 14.5 8C13.1 10.75 10.75 12.5 8 12.5C5.25 12.5 2.9 10.75 1.5 8ZM2.5 2.5L13.5 13.5' : 'M1.5 8C2.9 5.25 5.25 3.5 8 3.5C10.75 3.5 13.1 5.25 14.5 8C13.1 10.75 10.75 12.5 8 12.5C5.25 12.5 2.9 10.75 1.5 8ZM10 8C10 9.1 9.1 10 8 10C6.9 10 6 9.1 6 8C6 6.9 6.9 6 8 6C9.1 6 10 6.9 10 8Z' }))))
}
/** The host switch: a real button with role="switch". */
export function Switch({ checked, onChange, label, disabled }: any) {
	return h('button', {
		type: 'button',
		role: 'switch',
		'aria-checked': checked,
		'aria-label': label,
		disabled,
		className: 'pa-switch',
		onClick: () => onChange(!checked),
	}, h('span', { className: 'pa-thumb' }))
}
export const LOAD_BALANCE_TITLE = '多账号负载均衡'
export const LOAD_BALANCE_HINT = '新会话轮询使用不同账号，同会话保持绑定'
export function LoadBalanceRow({ testAttribute, testValue = 'true', checked = false, disabled = false, onToggle }: any) {
	const attrs: any = {
		style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', minWidth: 0 },
	}
	attrs[testAttribute] = testValue
	return h('div', attrs,
		h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 180px', minWidth: 0 } },
			h('p', { className: 'pa-cardTitle', style: { margin: 0, overflowWrap: 'anywhere' } }, LOAD_BALANCE_TITLE),
			h('p', { className: 'pa-hint', style: { margin: 0, overflowWrap: 'anywhere' } }, LOAD_BALANCE_HINT)),
		h(Switch, {
			checked: checked === true,
			onChange: (next: any) => { if (typeof onToggle === 'function') onToggle(next === true) },
			label: LOAD_BALANCE_TITLE,
			disabled: disabled === true,
		}))
}
/** A checkbox row for a destructive dialog's optional key deletion. */
export function CheckRow({ t, checked, onChange, disabled }: any) {
	const id = React.useId()
	return h('div', { className: 'pa-field' },
		h('label', { className: 'pa-check', htmlFor: id },
			h('input', { id, type: 'checkbox', checked, disabled, onChange: (event: any) => onChange(event.target.checked) }),
			h('span', null, t('removeCredential'))),
		h('p', { className: 'pa-hint' }, t('removeCredentialHint')))
}
/**
 * A self-contained modal: overlay, centered surface, title, body, footer.
 * Escape closes it (unless a write is in flight), Tab stays inside, focus
 * moves to the first marked control and returns to the opener on close.
 */
export function Modal({ t, title, description, onClose, busy, children, footer }: any) {
	const titleId = React.useId()
	const dialogRef = React.useRef(null)
	/**
	 * Keep the latest close/busy handlers in a ref: they change identity on
	 * every keystroke in a dialog, and re-running the focus effect would
	 * steal focus from the field being typed into.
	 */
	const handlers = React.useRef({ onClose, busy })
	handlers.current = { onClose, busy }
	React.useEffect(() => {
		const opener = document.activeElement
		const dialog = dialogRef.current
		const initial = dialog?.querySelector('[data-autofocus]') ?? dialog
		if (initial !== null && typeof initial?.focus === 'function') initial.focus()
		const onKeyDown = (event: any) => {
			const current = dialogRef.current
			if (current === null) return
			if (event.key === 'Escape' && !event.shiftKey) {
				event.preventDefault()
				if (!handlers.current.busy) handlers.current.onClose()
				return
			}
			if (event.key !== 'Tab') return
			const focusable = [...current.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
				.filter((element: any) => element.closest('[hidden]') === null)
			if (focusable.length === 0) {
				event.preventDefault()
				current.focus()
				return
			}
			const first = focusable[0]
			const last = focusable[focusable.length - 1]
			if (!current.contains(document.activeElement)) {
				event.preventDefault()
				first.focus()
				return
			}
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault()
				last.focus()
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault()
				first.focus()
			}
		}
		document.addEventListener('keydown', onKeyDown, true)
		return () => {
			document.removeEventListener('keydown', onKeyDown, true)
			if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
		}
	}, [])
	return portal(h('div', { className: 'pa-overlay' },
		h('div', { className: 'pa-mask', 'aria-hidden': 'true', onClick: () => { if (!busy) onClose() } }),
		h('div', { ref: dialogRef, className: 'pa-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabIndex: -1 },
			h('div', { className: 'pa-dialogContent' },
				h('div', { className: 'pa-dialogHead' },
					h('h2', { className: 'pa-dialogTitle', id: titleId }, title),
					h('button', { type: 'button', className: 'pa-close', 'aria-label': t('close'), disabled: busy, onClick: onClose },
						h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', 'aria-hidden': 'true' },
							h('path', { d: 'M3 3l8 8M11 3l-8 8' })))),
				description === undefined ? null : h('p', { className: 'pa-dialogDesc' }, description),
				h('div', { className: 'pa-dialogBody' }, children)),
			footer === undefined ? null : h('div', { className: 'pa-dialogActions' }, footer))))
}
/** Cancel and confirm pair shared by every dialog. */
export function DialogActions({ t, busy, confirmLabel, busyLabel, onCancel, onConfirm, danger, confirmDisabled }: any) {
	return h(React.Fragment, null,
		h('button', { type: 'button', className: 'pa-btnSecondary', disabled: busy, onClick: onCancel }, t('cancel')),
		h('button', {
			type: 'button',
			className: danger ? 'pa-btnDanger' : 'pa-btnPrimary',
			disabled: busy || confirmDisabled === true,
			onClick: onConfirm,
		}, busy ? t(busyLabel ?? 'saving') : t(confirmLabel)))
}

/** One catalog panel row. */
export function PresetCandidate({ preset, active, disabled, onSelect }: any) {
	return h('li', null,
		h('button', {
			type: 'button',
			className: 'pa-candidate',
			'data-active': active ? 'true' : undefined,
			'aria-pressed': active,
			disabled,
			onClick: onSelect,
		},
			h('span', { className: 'pa-candidateName' }, preset.name),
			h('span', { className: 'pa-candidateMeta' }, preset.kind === 'agent' ? `Agent · ${preset.runtime}` : preset.env)))
}

/**
 * Checklist editor shared by the declared endpoint form, the custom API
 * form and the model edit dialog. Rows keep their own checked state until
 * toggled, removed or cleared; discovery only merges into the list.
 */
export function ModelListEditor({ t, scope, items, onChange, draft, onDraftChange, disabled = false, inputId, emptyHint }: any) {
	const [search, setSearch] = React.useState('')
	const list = Array.isArray(items) ? items : []
	React.useEffect(() => {
		if (list.length === 0 && search !== '') setSearch('')
	}, [list.length, search])
	const text = typeof draft === 'string' ? draft : ''
	const query = search.trim().toLowerCase()
	const visible = query.length === 0 ? list : list.filter((item: any) => {
		const id = String(item.model.id ?? '').toLowerCase()
		const name = String(item.model.name ?? '').toLowerCase()
		return id.includes(query) || name.includes(query)
	})
	const allVisibleSelected = visible.length > 0 && visible.every((item: any) => item.selected === true)
	const update = (next: any) => { if (typeof onChange === 'function') onChange(next) }
	const setDraft = (value: any) => { if (typeof onDraftChange === 'function') onDraftChange(value) }
	const toggleItem = (id: any, selected: any) => {
		update(list.map((item: any) => item.model.id === id ? { ...item, selected } : item))
	}
	const removeItem = (id: any) => {
		const next = list.filter((item: any) => item.model.id !== id)
		update(next)
		if (next.length === 0) setSearch('')
	}
	const setModelReasoning = (id: any, preset: any) => {
		update(list.map((item: any) => {
			if (item.model.id !== id) return item
			const model = { ...item.model }
			const efforts = reasoningEffortsForPreset(preset, item.model.reasoningEfforts)
			if (efforts === undefined) delete model.reasoningEfforts
			else model.reasoningEfforts = efforts
			return { ...item, model }
		}))
	}
	const setVisibleSelected = (selected: any) => {
		const ids = new Set(visible.map((item: any) => item.model.id))
		update(list.map((item: any) => ids.has(item.model.id) ? { ...item, selected } : item))
	}
	const clearAll = () => {
		update([])
		setSearch('')
	}
	const addDraft = () => {
		if (disabled || text.trim().length === 0) return
		const parsed = manualModelsFromText(text)
		if (parsed.length === 0) { setDraft(''); return }
		const incomingIds = new Set(parsed.map((model: any) => model.id))
		const knownIds = new Set(list.map((item: any) => item.model.id))
		const additions = parsed.filter((model: any) => !knownIds.has(model.id))
		const reselected = list.map((item: any) => incomingIds.has(item.model.id) && item.selected !== true ? { ...item, selected: true } : item)
		update(mergeModelItems(reselected, additions, true))
		setDraft('')
	}
	const contextTag = (model: any) => {
		const label = formatContextK(model.contextWindow)
		return label === undefined ? null : h('span', { key: 'ctx', className: 'pah-modelTag' }, label)
	}
	const visionTag = (model: any) => Array.isArray(model.input) && model.input.includes('image')
		? h('span', { key: 'vision', className: 'pah-modelTag' }, 'vision')
		: null
	const rows = visible.map((item: any) => {
		const context = contextTag(item.model)
		const vision = visionTag(item.model)
		const meta = context === null && vision === null ? null : h('span', { className: 'pah-modelMeta' }, context, vision)
		const reasoningPreset = reasoningPresetOf(item.model.reasoningEfforts)
		return h('li', {
			key: item.model.id,
			className: 'pah-modelRow',
			'data-model-id': item.model.id,
			'data-selected': item.selected === true ? 'true' : 'false',
		},
			h('label', { className: 'pah-modelCheck' },
				h('input', {
					type: 'checkbox',
					checked: item.selected === true,
					disabled,
					onChange: (event: any) => toggleItem(item.model.id, event.target.checked),
				}),
				h('span', { className: 'pah-modelId' }, item.model.id),
				typeof item.model.name === 'string' && item.model.name.length > 0 && item.model.name !== item.model.id
					? h('span', { className: 'pah-modelName' }, item.model.name)
					: null),
			meta,
			h('select', {
				className: 'pa-input pah-modelReasoning',
				'data-model-reasoning': item.model.id,
				'aria-label': copy(t('modelReasoningAria'), { model: item.model.id }),
				value: reasoningPreset,
				disabled,
				onChange: (event: any) => setModelReasoning(item.model.id, event.target.value),
			},
				REASONING_EFFORT_PRESETS.map((preset: any) => h('option', { key: preset.value, value: preset.value }, t(preset.labelKey))),
				reasoningPreset === 'custom' ? h('option', { key: 'custom', value: 'custom' }, t('modelReasoningCustom')) : null),
			h('button', {
				type: 'button',
				className: 'ps-textBtn pah-modelRemove',
				'data-model-remove': item.model.id,
				'aria-label': copy(t('modelRemoveAria'), { model: item.model.id }),
				title: copy(t('modelRemoveAria'), { model: item.model.id }),
				disabled,
				onClick: () => removeItem(item.model.id),
			}, '×'))
	})
	const toolbar = list.length === 0 ? null : h('div', { className: 'pah-modelToolbar' },
		list.length > 6 ? h('input', {
			type: 'search',
			className: 'pa-input pah-modelSearch',
			'data-model-search': 'true',
			value: search,
			disabled,
			spellCheck: false,
			placeholder: t('modelSearchPlaceholder'),
			'aria-label': t('modelSearchPlaceholder'),
			onChange: (event: any) => setSearch(event.target.value),
		}) : null,
		allVisibleSelected
			? h('button', { type: 'button', className: 'ps-textBtn accent', 'data-model-deselect-all': 'true', disabled, onClick: () => setVisibleSelected(false) }, t('modelDeselectAll'))
			: h('button', { type: 'button', className: 'ps-textBtn accent', 'data-model-select-all': 'true', disabled, onClick: () => setVisibleSelected(true) }, t('modelSelectAll')),
		h('button', { type: 'button', className: 'ps-textBtn', 'data-model-clear': 'true', disabled, onClick: clearAll }, t('modelClearAll')))
	const listBody = list.length === 0
		? h('p', { className: 'pa-hint pah-modelEmpty', 'data-model-empty': 'true' }, emptyHint ?? t('modelListEmpty'))
		: h(React.Fragment, null,
			h('ul', { className: 'pah-modelList', 'data-model-list': 'true', role: 'list' }, rows),
			visible.length === 0 ? h('p', { className: 'pah-modelNoMatch', 'data-model-no-match': 'true', role: 'status' }, t('modelNoMatch')) : null)
	const addRow = h('div', { className: 'pah-modelAddRow' },
		h('input', {
			id: inputId,
			type: 'text',
			className: 'pa-input',
			'data-model-add-input': 'true',
			value: text,
			disabled,
			spellCheck: false,
			autoComplete: 'off',
			placeholder: t('modelAddPlaceholder'),
			'aria-label': t('modelAddInputLabel'),
			onPaste: (event: any) => {
				const clipboard = event.clipboardData
				if (disabled || clipboard === undefined || clipboard === null || typeof clipboard.getData !== 'function') return
				const pasted = clipboard.getData('text/plain')
				if (typeof pasted !== 'string' || !/[\r\n]/.test(pasted)) return
				event.preventDefault()
				const normalized = pasted.replace(/[\r\n]+/g, ' ')
				const target = event.currentTarget
				const start = typeof target.selectionStart === 'number' ? target.selectionStart : text.length
				const end = typeof target.selectionEnd === 'number' ? target.selectionEnd : text.length
				setDraft(text.slice(0, start) + normalized + text.slice(end))
			},
			onChange: (event: any) => setDraft(event.target.value),
			onKeyDown: (event: any) => {
				if (event.key === 'Enter') {
					event.preventDefault()
					addDraft()
				}
			},
		}),
		h('button', {
			type: 'button',
			className: 'pah-outlineButton',
			'data-model-add-btn': 'true',
			disabled: disabled || text.trim().length === 0,
			onClick: addDraft,
		}, t('addModelAction')))
	return h('div', { className: 'pah-modelEditor', 'data-model-list-editor': scope }, toolbar, listBody, addRow)
}

/** Split an ACP launch-argument line into argv entries, honoring quotes. */
export function parseAcpArgsInput(text: any) {
	const source = String(text ?? '')
	const args = []
	let current = ''
	let token = false
	let quote = null
	for (let index = 0; index < source.length; index += 1) {
		const ch = source[index]
		if (quote !== null) {
			if (ch === quote) { quote = null; continue }
			if (ch === '\\' && quote === '"' && index + 1 < source.length) {
				current += source[index + 1]
				index += 1
				continue
			}
			current += ch
			token = true
			continue
		}
		if (ch === '"' || ch === "'") { quote = ch; token = true; continue }
		if (ch === '\\' && index + 1 < source.length) {
			current += source[index + 1]
			index += 1
			token = true
			continue
		}
		if (/\s/.test(ch)) {
			if (token) { args.push(current); current = ''; token = false }
			continue
		}
		current += ch
		token = true
	}
	if (quote !== null) return { ok: false }
	if (token) args.push(current)
	return { ok: true, args }
}

/** Format argv entries for the inline editor without losing spaces inside an argument. */
export function formatAcpArgsInput(args: any) {
	return (Array.isArray(args) ? args : []).map((arg: any) => {
		const value = String(arg)
		return /[\s"'\\]/.test(value) ? JSON.stringify(value) : value
	}).join(' ')
}

export let customEnvRowSequence = 0
export function nextCustomEnvRowId() {
	customEnvRowSequence += 1
	return `env-row-${customEnvRowSequence}`
}

/** Build editable env rows from a provider snapshot's staticEnv map. */
export function staticEnvToRows(env: any) {
	if (env === null || typeof env !== 'object') return []
	return Object.entries(env).map(([key, value]: any) => ({
		id: nextCustomEnvRowId(),
		key,
		value: value === null || value === undefined ? '' : String(value),
	}))
}

/** Validate structured env rows and fold them into the staticEnv record. */
export function rowsToCustomStaticEnv(rows: any, t: any) {
	const env = {}
	const seen = new Set()
	const list = Array.isArray(rows) ? rows : []
	for (const row of list) {
		const key = String(row?.key ?? '').trim()
		const value = String(row?.value ?? '')
		if (key.length === 0 && value === '') continue
		if (key.length === 0) return { ok: false, message: t('customAgentEnvKeyRequired') }
		if (!CUSTOM_AGENT_ENV_KEY_PATTERN.test(key)) return { ok: false, message: t('customAgentEnvKeyInvalid') }
		if (seen.has(key)) return { ok: false, message: t('customAgentEnvDuplicate') }
		seen.add(key)
		Object.defineProperty(env, key, { value, enumerable: true, configurable: true, writable: true })
	}
	return { ok: true, env }
}

/** Structured key/value editor shared by the add form and the ACP config editor. */
export function EnvVarListEditor({ t, rows, onChange, disabled = false, edit = false }: any) {
	const list = Array.isArray(rows) ? rows : []
	const patchRow = (index: any, field: any, value: any) => onChange(list.map((row: any, at: any) => at === index ? { ...row, [field]: value } : row))
	const addRow = () => onChange([...list, { id: nextCustomEnvRowId(), key: '', value: '' }])
	const removeRow = (index: any) => onChange(list.filter((_: any, at: any) => at !== index))
	return h('div', {
		className: 'pah-envEditor',
		'data-custom-agent-env-editor': 'true',
		...(edit ? { 'data-custom-agent-edit-env-editor': 'true' } : {}),
	},
		list.length === 0 ? h('p', { key: 'env-empty', className: 'pa-hint', style: { margin: 0, overflowWrap: 'anywhere' } }, t('customAgentEnvEmpty')) : null,
		...list.map((row: any, index: any) => h('div', { key: row.id ?? index, className: 'pah-envRow', 'data-env-row': index },
			h('input', {
				className: 'pa-input',
				type: 'text',
				value: row.key ?? '',
				disabled,
				spellCheck: false,
				autoCapitalize: 'off',
				placeholder: 'API_BASE_URL',
				'aria-label': t('customAgentEnvKey'),
				'data-env-key': 'true',
				onChange: (event: any) => patchRow(index, 'key', event.target.value),
			}),
			h('input', {
				className: 'pa-input',
				type: 'text',
				value: row.value ?? '',
				disabled,
				spellCheck: false,
				placeholder: t('customAgentEnvValuePlaceholder'),
				'aria-label': t('customAgentEnvValue'),
				'data-env-value': 'true',
				onChange: (event: any) => patchRow(index, 'value', event.target.value),
			}),
			h('button', {
				type: 'button',
				className: 'ps-textBtn',
				disabled,
				'data-env-remove': 'true',
				onClick: () => removeRow(index),
			}, t('customAgentEnvRemove')))),
		h('button', {
			key: 'env-add',
			type: 'button',
			className: 'pah-outlineButton',
			disabled,
			'data-env-add': 'true',
			onClick: addRow,
		}, t('customAgentEnvAdd')))
}

/** Derive a readable display name from the launch command basename. */
export function deriveCustomAgentName(command: any) {
	const raw = String(command ?? '').trim()
	if (raw.length === 0) return ''
	const unquoted = raw.replace(/^['"]|['"]$/g, '')
	const basename = unquoted.split(/[\\/]/).filter((part: any) => part.length > 0).pop() ?? unquoted
	return basename.replace(/\.(?:exe|cmd|bat|com|ps1|sh|mjs|cjs|js)$/i, '') || basename
}
