// Lightweight jsdom stand-ins for official @deepseek-ai/dsh-client-ui-primitives.
// They preserve role/disabled/change semantics for interaction tests; the real
// primitives and their CSS are rendered and checked in the desktop GUI.
export function mockDshPrimitives(React) {
  return {
    Button({ variant = 'ghost', size = 'md', icon, children, type, ...rest }) {
      return React.createElement('button', { type: type ?? 'button', 'data-dsh': 'Button', 'data-variant': variant, 'data-size': size, ...rest }, icon, children)
    },
    Input({ icon, className, ...rest }) {
      return React.createElement('span', { className, 'data-dsh': 'Input' }, icon, React.createElement('input', rest))
    },
    IconChevronDownOutlineRegular({ size = 16, className }) {
      return React.createElement('svg', { className, width: size, height: size, 'data-dsh': 'IconChevronDownOutlineRegular', 'aria-hidden': 'true' })
    },
    Tooltip({ label, children }) {
      return React.isValidElement(children) ? React.cloneElement(children, { 'data-dsh': 'Tooltip', 'data-dsh-tooltip': typeof label === 'string' ? label : '' }) : children
    },
    HoverCard({ anchor, content, grouped = false, side = 'end', gap, openDelayMs = 500, surface = 'dark', disabled = false }) {
      const details = content?.props ?? {}
      globalThis.__dshHoverCards ??= []
      globalThis.__dshHoverCards.push({
        title: details.title, caption: details.caption, status: details.status, tone: details.tone ?? 'info',
        description: details.description, rows: (details.rows ?? []).map(([label, value]) => [label, Array.isArray(value) ? value.join(' · ') : value, Array.isArray(value) ? value : undefined]), grouped, side, gap, openDelayMs, surface, disabled,
      })
      return React.isValidElement(anchor) ? React.cloneElement(anchor, {
        'data-dsh-hovercard': details.title ?? details.status ?? '',
        'data-dsh-hovercard-status': typeof details.status === 'string' ? details.status : '',
        'data-dsh-hovercard-description': typeof details.description === 'string' ? details.description : '',
        'data-dsh-hovercard-side': side,
        'data-dsh-hovercard-gap': gap,
        'data-dsh-hovercard-surface': surface,
        'data-dsh':'HoverCard',
      }) : anchor
    },
    HoverCardGroup({ children, className }) {
      return React.createElement('div', { className, 'data-dsh': 'HoverCardGroup' }, children)
    },
    Menu({ open, anchor, items = [], selectedId, onSelect, className, portal, align, autoFocus, minWidthFromAnchor, maxVisibleRows, onClose, search }) {
      return React.createElement('span', { className, 'data-dsh': 'Menu' },
        anchor,
        open ? React.createElement('div', { role: 'group', 'data-dsh-menu': 'true' },
          search ? React.createElement('input', {
            type: 'text', role: 'searchbox', 'aria-label': search.label, placeholder: search.label,
            value: search.value, onChange: (event) => search.onChange(event.target.value),
          }) : null,
          items.length === 0 && search?.emptyMessage ? React.createElement('div', { role: 'status' }, search.emptyMessage) : null,
          items.map((entry) => {
            if (entry.type === 'label') return React.createElement('div', { key: entry.id, role: 'presentation', 'data-menu-label': '' }, entry.text)
            if (entry.type === 'separator') return null
            return React.createElement('button', {
              key: entry.id, type: 'button', role: 'menuitemradio', 'aria-checked': entry.id === selectedId ? 'true' : 'false',
              disabled: entry.disabled, onClick: () => onSelect?.(entry.id),
            }, entry.label)
          })) : null)
    },
    SegmentedControl({ id, value, options, onChange, label, disabled = false }) {
      return React.createElement('div', { id, role: 'tablist', 'aria-label': label, 'data-dsh': 'SegmentedControl' },
        options.map((option) => React.createElement('button', {
          key: option.value, id: `${id}-${option.value}`, type: 'button', role: 'tab', 'data-value': option.value,
          'aria-selected': option.value === value ? 'true' : 'false', 'aria-controls': `${id}-${option.value}-panel`,
          tabIndex: option.value === value ? 0 : -1, disabled: disabled || option.disabled,
          onClick: () => { if (option.value !== value) onChange(option.value) },
        }, option.label)))
    },
  }
}
