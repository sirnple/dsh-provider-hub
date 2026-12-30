// Ambient declarations for the DSH runtime packages the typed sources import.
// React and the browser UI primitives are supplied by the DSH page module
// registry at runtime and are not installed in this repository's node_modules,
// so their public surface is declared as `any` here.
//
// This file intentionally has no top-level import or export so TypeScript
// treats it as a script: the module declarations and globals below are ambient.

declare module '@deepseek-ai/schemastery' {
  const Schema: any
  export default Schema
}

declare module '@deepseek-ai/dsh-compaction-basic' {
  const mod: any
  export default mod
}

declare module '@sirnple/dsh-acp-adapter' {
  const mod: any
  export default mod
}

declare module 'react' {
  const React: any
  export default React
  export const createElement: any
  export const Fragment: any
}

declare module 'react-dom' {
  const ReactDom: any
  export default ReactDom
  export const createPortal: any
}

declare module '@deepseek-ai/dsh-client-ui-primitives' {
  export const Button: any
  export const Input: any
  export const Menu: any
  export const SegmentedControl: any
  export const HoverCard: any
  export const HoverCardGroup: any
  export const Tooltip: any
  export const IconChevronDownOutlineRegular: any
}

/** CommonJS `require` supplied by the DSH client module loader. */
declare const require: (id: string) => any

/** DSH web page globals used by the client bundle. */
interface Window {
  __ModuleLoader__?: {
    load(definition: {
      id: string
      factory(require: (id: string) => any): { inject: string[]; apply(ctx: any): void }
    }): void
  }
  __dshHoverCards?: any[]
}
