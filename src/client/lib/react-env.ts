// React and DSH primitive bindings. `react` and the UI primitives are provided
// by the DSH page module registry; `react-dom` is optional and reached inside a
// try/catch so an environment without it still loads this bundle.
import React from 'react'
import {
	Button as DshButton,
	Input as DshInput,
	Menu as DshMenu,
	SegmentedControl as DshSegmentedControl,
	HoverCard as DshHoverCard,
	HoverCardGroup as DshHoverCardGroup,
	Tooltip as DshTooltip,
	IconChevronDownOutlineRegular as DshChevronDown,
} from '@deepseek-ai/dsh-client-ui-primitives'

export {
	React,
	DshButton,
	DshInput,
	DshMenu,
	DshSegmentedControl,
	DshHoverCard,
	DshHoverCardGroup,
	DshTooltip,
	DshChevronDown,
}

/** Shorthand for `React.createElement`; also the tsconfig `jsxFactory`. */
export const h: any = React.createElement
/** Shorthand for `React.Fragment`; also the tsconfig `jsxFragmentFactory`. */
export const Fragment: any = React.Fragment

/**
 * react-dom is offered by the page's static module registry so a dialog can
 * escape the settings panel's stacking and overflow context. It is optional:
 * without it the overlay still renders in place.
 */
export const reactDom: any = (() => {
	try {
		const module = require('react-dom')
		if (module !== null && typeof module === 'object' && typeof module.createPortal === 'function') return module
		const fallback = module?.default
		return fallback !== null && typeof fallback === 'object' && typeof fallback.createPortal === 'function' ? fallback : undefined
	} catch {
		return undefined
	}
})()
