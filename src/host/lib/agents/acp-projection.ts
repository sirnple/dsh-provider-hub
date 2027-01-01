/**
 * Shared ACP projection helpers: configEditor lookup/caching, editor-context
 * disposal and HMR-safe retry scheduling.
 */

export const ACP_ADAPTER_ENTRY_IDS = Object.freeze(['dsh-acp-adapter', 'include:dsh-acp-adapter'])

export function resolveConfigEditor(ctx: any): any {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') return undefined
  if (typeof ctx.get === 'function') {
    const resolved = ctx.get('configEditor')
    if (resolved !== undefined) return resolved
    // Only fall back to an own property on plain mock contexts; never trigger a
    // Cordis Context Proxy's getter for an uninjected service.
    return Object.prototype.hasOwnProperty.call(ctx, 'configEditor') ? ctx.configEditor : undefined
  }
  return typeof ctx.entries === 'function' ? ctx : ctx.configEditor
}

export function findAcpAdapterEntry(ctx: any): any {
  const editor = resolveConfigEditor(ctx)
  if (typeof editor?.entries !== 'function') return undefined
  return editor.entries().find((row: any) =>
    row?.options?.id === 'dsh-acp-adapter' || row?.options?.id === 'include:dsh-acp-adapter')
}

export interface EditorContextTracker {
  getCtx(): any
  attach(child: any, label?: string): any
}

/**
 * Cache the configEditor injection sub-context. The availability check keeps
 * compatibility with minimal mocks that expose either `get` or `configEditor`.
 * Disposal clears the cache only when the disposed child is still the cached
 * one, so a newer injection is never erased by an older cleanup callback.
 */
export function createEditorContextTracker(): EditorContextTracker {
  let editorCtx: any
  return {
    getCtx() {
      return editorCtx
    },
    attach(child, label = 'provider-agents: cache configEditor sub-context') {
      if (child && (typeof child.get === 'function' || child.configEditor !== undefined)) editorCtx = child
      if (typeof child?.effect === 'function') {
        child.effect(() => () => {
          if (editorCtx === child) editorCtx = undefined
        }, label)
      }
      return child
    },
  }
}

function scheduleOutsideHotReload(ctx: any, task: () => void, delay: number): any {
  const start = () => setTimeout(task, delay)
  const executing = ctx?.get?.('hmr')?.executing
  return typeof executing?.exit === 'function' ? executing.exit(start) : start()
}

export interface AcpProjectionRetryOptions {
  initialDelayMs?: number
  retryDelayMs?: number
  maxAttempts?: number
  onError?: (error: unknown) => void
  effectLabel?: string
}

export interface AcpProjectionScheduler {
  reschedule(): void
  dispose(): void
}

/**
 * Schedule one projection outside an active Hot Reload transaction and retry
 * when the Host reports nested HMR transactions (up to `maxAttempts` times).
 */
export function scheduleAcpProjectionWithRetry(
  child: any,
  task: (child: any) => void | Promise<void>,
  options: AcpProjectionRetryOptions = {},
): AcpProjectionScheduler {
  const initialDelayMs = options.initialDelayMs ?? 700
  const retryDelayMs = options.retryDelayMs ?? 1000
  const maxAttempts = options.maxAttempts ?? 20
  let attempts = 0
  let disposed = false
  let generation = 0
  let timer: any

  const schedule = (): void => {
    const current = ++generation
    timer = scheduleOutsideHotReload(child, () => {
      void (async () => {
        if (disposed || current !== generation) return
        try {
          await task(child)
        } catch (error) {
          if (!disposed
            && current === generation
            && /HMR transactions cannot be nested/i.test(String((error as any)?.message ?? error))
            && attempts < maxAttempts) {
            attempts += 1
            schedule()
            return
          }
          if (!disposed && current === generation) options.onError?.(error)
        }
      })()
    }, attempts === 0 ? initialDelayMs : retryDelayMs)
  }

  const dispose = (): void => {
    disposed = true
    generation += 1
    clearTimeout(timer)
  }

  schedule()
  if (typeof child?.effect === 'function') {
    child.effect(() => dispose, options.effectLabel ?? 'provider-agents: scheduled ACP projection')
  }
  return {
    reschedule() {
      if (disposed) return
      clearTimeout(timer)
      generation += 1
      schedule()
    },
    dispose,
  }
}

export interface ProjectAcpResult {
  found: boolean
  edited: boolean
}

/**
 * Apply one projection builder to the dsh-acp-adapter row. When the row already
 * carries a config object and the preview is JSON-identical, editor.edit is not
 * called at all.
 */
export async function projectAcpAgentsConfig(
  ctx: any,
  buildNext: (current: any) => any,
  options: { sameConfig?: (current: any, next: any) => boolean } = {},
): Promise<ProjectAcpResult> {
  const editor = resolveConfigEditor(ctx)
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') {
    return { found: false, edited: false }
  }
  const entry = findAcpAdapterEntry(editor)
  if (!entry) return { found: false, edited: false }
  const current = entry?.options?.config
  if (current !== null && typeof current === 'object') {
    const preview = buildNext(current)
    const unchanged = typeof options.sameConfig === 'function'
      ? options.sameConfig(current, preview)
      : JSON.stringify(preview) === JSON.stringify(current)
    if (unchanged) return { found: true, edited: false }
  }
  await editor.edit(entry, (value: any) => buildNext(value))
  return { found: true, edited: true }
}
