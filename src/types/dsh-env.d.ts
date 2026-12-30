// Phase 0 minimal ambient declarations.
//
// Runtime modules still live under plugin/ and are progressively moved into
// src/ in later phases. Until then this file only declares the external
// runtime packages that the future typed modules import, so `tsc --noEmit`
// has a non-empty, valid compilation unit.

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

export {}
