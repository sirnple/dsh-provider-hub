const ACP_ADAPTER_ENTRY_IDS = Object.freeze(["dsh-acp-adapter", "include:dsh-acp-adapter"]);
function resolveConfigEditor(ctx) {
  return typeof ctx?.get === "function" ? ctx.get("configEditor") ?? ctx.configEditor : ctx?.configEditor;
}
function findAcpAdapterEntry(ctx) {
  const editor = typeof ctx?.entries === "function" ? ctx : resolveConfigEditor(ctx);
  if (typeof editor?.entries !== "function") return void 0;
  return editor.entries().find((row) => row?.options?.id === "dsh-acp-adapter" || row?.options?.id === "include:dsh-acp-adapter");
}
function createEditorContextTracker() {
  let editorCtx;
  return {
    getCtx() {
      return editorCtx;
    },
    attach(child, label = "provider-agents: cache configEditor sub-context") {
      if (child && (typeof child.get === "function" || child.configEditor !== void 0)) editorCtx = child;
      if (typeof child?.effect === "function") {
        child.effect(() => () => {
          if (editorCtx === child) editorCtx = void 0;
        }, label);
      }
      return child;
    }
  };
}
function scheduleOutsideHotReload(ctx, task, delay) {
  const start = () => setTimeout(task, delay);
  const executing = ctx?.get?.("hmr")?.executing;
  return typeof executing?.exit === "function" ? executing.exit(start) : start();
}
function scheduleAcpProjectionWithRetry(child, task, options = {}) {
  const initialDelayMs = options.initialDelayMs ?? 700;
  const retryDelayMs = options.retryDelayMs ?? 1e3;
  const maxAttempts = options.maxAttempts ?? 20;
  let attempts = 0;
  let disposed = false;
  let generation = 0;
  let timer;
  const schedule = () => {
    const current = ++generation;
    timer = scheduleOutsideHotReload(child, () => {
      void (async () => {
        if (disposed || current !== generation) return;
        try {
          await task(child);
        } catch (error) {
          if (!disposed && current === generation && /HMR transactions cannot be nested/i.test(String(error?.message ?? error)) && attempts < maxAttempts) {
            attempts += 1;
            schedule();
            return;
          }
          if (!disposed && current === generation) options.onError?.(error);
        }
      })();
    }, attempts === 0 ? initialDelayMs : retryDelayMs);
  };
  const dispose = () => {
    disposed = true;
    generation += 1;
    clearTimeout(timer);
  };
  schedule();
  if (typeof child?.effect === "function") {
    child.effect(() => dispose, options.effectLabel ?? "provider-agents: scheduled ACP projection");
  }
  return {
    reschedule() {
      if (disposed) return;
      clearTimeout(timer);
      generation += 1;
      schedule();
    },
    dispose
  };
}
async function projectAcpAgentsConfig(ctx, buildNext, options = {}) {
  const editor = typeof ctx?.entries === "function" ? ctx : resolveConfigEditor(ctx);
  if (typeof editor?.edit !== "function" || typeof editor?.entries !== "function") {
    return { found: false, edited: false };
  }
  const entry = findAcpAdapterEntry(editor);
  if (!entry) return { found: false, edited: false };
  const current = entry?.options?.config;
  if (current !== null && typeof current === "object") {
    const preview = buildNext(current);
    const unchanged = typeof options.sameConfig === "function" ? options.sameConfig(current, preview) : JSON.stringify(preview) === JSON.stringify(current);
    if (unchanged) return { found: true, edited: false };
  }
  await editor.edit(entry, (value) => buildNext(value));
  return { found: true, edited: true };
}
export {
  ACP_ADAPTER_ENTRY_IDS,
  createEditorContextTracker,
  findAcpAdapterEntry,
  projectAcpAgentsConfig,
  resolveConfigEditor,
  scheduleAcpProjectionWithRetry
};
