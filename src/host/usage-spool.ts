import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFileSync } from './lib/core/fs-atomic.js'
import { resolveHostDshHome } from './lib/core/paths.js'
import { normalizedTokenUsage } from './usage-hooks.js'

export const USAGE_ENV = Object.freeze({
  provider: 'DSH_PROVIDER_HUB_USAGE_PROVIDER',
  ref: 'DSH_PROVIDER_HUB_USAGE_REF',
  spool: 'DSH_PROVIDER_HUB_USAGE_SPOOL',
})

/** Provider id of the Grok Build ACP route (same as grok.js GROK_PROVIDER). */
export const GROK_ACP_PROVIDER = 'grok-build'
/** Ledger ref of the legacy first Grok account; also the fallback when no account matches. */
export const GROK_USAGE_REF = 'GROK_BUILD_OAUTH'
/** Additional non-Claude official Agent Providers supported via external-agents.js. */
export const EXTERNAL_ACP_USAGE_PROVIDERS = Object.freeze([
  'github-copilot',
  'codebuddy',
  'kiro',
  'devin',
  'qoder',
  'auggie',
  'amp',
  'factory-droid',
  'junie',
  'muse-code',
])
/** ACP providers whose spooled attempt/outcome events are written to the usage ledger. */
export const ACP_USAGE_PROVIDERS = Object.freeze(['google-ai-plan', GROK_ACP_PROVIDER, ...EXTERNAL_ACP_USAGE_PROVIDERS])

export function usageSpoolDir(env: any = process.env) {
  if (env[USAGE_ENV.spool]) return env[USAGE_ENV.spool]
  // An explicit DSH_HOME keeps its historical spelling (no path.resolve) so
  // callers that pass a custom path observe exactly that path; without one the
  // real host home is used even when HOME/USERPROFILE are redirected.
  const explicit = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  const dshHome = explicit.length > 0 ? explicit : resolveHostDshHome(env)
  return join(dshHome, 'storages', 'provider-accounts', 'acp-pending')
}

let sequence = 0

export function writeUsageEvent(event: any, dir: any = usageSpoolDir()) {
  const name = `${Date.now()}-${process.pid}-${String(++sequence).padStart(6, '0')}`
  atomicWriteFileSync(join(dir, `${name}.json`), JSON.stringify(event))
}

export function drainUsageEvents(dir: any = usageSpoolDir(), options: any = {}) {
  const readFile = typeof options?.readFile === 'function' ? options.readFile : readFileSync
  let names
  try { names = readdirSync(dir) } catch { return [] }
  const events = []
  for (const name of names.filter((name: any) => name.endsWith('.json')).sort()) {
    const file = join(dir, name)
    let raw
    try {
      raw = readFile(file, 'utf8')
    } catch {
      // ENOENT means another consumer drained the file first. Transient IO
      // errors (EBUSY/EPERM/EACCES from antivirus, indexers or Windows file
      // sharing) keep the file intact so the next drain can retry it.
      continue
    }
    let event
    try {
      event = JSON.parse(raw)
    } catch {
      // Only a successfully read but unparsable file is a corrupt poison file.
      try { rmSync(file, { force: true }) } catch {}
      continue
    }
    events.push(event)
    try { rmSync(file, { force: true }) } catch {}
  }
  return events
}

function promptId(id: any) {
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined
}

const MAX_MODEL_ID_LENGTH = 120

function normalizedModel(value: any) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length === 0 ? '' : trimmed.slice(0, MAX_MODEL_ID_LENGTH)
}

function modelFromConfigOptions(configOptions: any) {
  if (!Array.isArray(configOptions)) return ''
  for (const option of configOptions) {
    if (option === null || typeof option !== 'object') continue
    if (option.id !== 'model' && option.category !== 'model') continue
    const model = normalizedModel(option.currentValue)
    if (model.length > 0) return model
  }
  return ''
}

function modelFromResult(result: any) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return ''
  const fromModels = normalizedModel(result.models?.currentModelId)
  if (fromModels.length > 0) return fromModels
  const fromConfig = modelFromConfigOptions(result.configOptions)
  if (fromConfig.length > 0) return fromConfig
  return normalizedModel(result._meta?.['x.ai/sessionDetail']?.currentModelId)
}

function requestedModel(value: any) {
  if (typeof value === 'string') return normalizedModel(value)
  if (value !== null && typeof value === 'object' && typeof value.value === 'string') {
    return normalizedModel(value.value)
  }
  return ''
}

function failureFor(error: any) {
  const message = String(error?.message ?? error ?? '').slice(0, 300)
  const code = /RESOURCE_EXHAUSTED|quota|insufficient_quota/i.test(message)
    ? 'QUOTA'
    : /\b429\b|rate[_ .-]?limit|too many requests/i.test(message)
      ? 'RATE_LIMIT'
      : 'PROVIDER_ERROR'
  return { code, message }
}

/** Convert `_meta.usage` to disjoint totals; invalid readings yield undefined. */
export function grokTokenUsage(raw: any) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const count = (key: any, fallback?: any) => {
    const value = raw[key]
    if (value === undefined && fallback !== undefined) return fallback
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
  }
  const input = count('inputTokens')
  const output = count('outputTokens')
  const cacheRead = count('cachedReadTokens', 0)
  const cacheWrite = count('cacheCreationTokens', 0)
  const reasoning = count('reasoningTokens', 0)
  if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined || reasoning === undefined) return undefined
  if (cacheRead + cacheWrite > input) return undefined
  if (reasoning > output) return undefined
  if (raw.totalTokens !== undefined && count('totalTokens') !== input + output) return undefined
  return {
    inputTokens: input - cacheRead - cacheWrite,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    reasoningTokens: reasoning,
  }
}

/** Prefer Grok's measured `_meta.usage`; other providers retain `result.usage`. */
export function acpTokenUsage(result: any) {
  if (result === null || typeof result !== 'object') return undefined
  const metaUsage = result._meta?.usage
  if (metaUsage !== null && typeof metaUsage === 'object') return grokTokenUsage(metaUsage)
  if (result.usage !== null && typeof result.usage === 'object') return normalizedTokenUsage(result.usage)
  return undefined
}

/** Forward one drained event to the ledger callbacks; true when accepted. */
export function dispatchAcpUsageEvent(event: any, sink: any) {
  if (!ACP_USAGE_PROVIDERS.includes(event?.providerId) || typeof event.ref !== 'string' || event.ref.length === 0) return false
  const model = normalizedModel(event.model)
  if (event.kind === 'attempt') {
    if (model.length > 0) sink.attempt(event.providerId, event.ref, model)
    else sink.attempt(event.providerId, event.ref)
    return true
  }
  if (event.kind !== 'outcome') return false
  const failure = event.failure !== null && typeof event.failure === 'object'
    ? {
      code: typeof event.failure.code === 'string' ? event.failure.code.slice(0, 80) : '',
      message: String(event.failure.message ?? '').slice(0, 300),
    }
    : null
  const usage = event.usage !== null && typeof event.usage === 'object' ? normalizedTokenUsage(event.usage) : null
  if (model.length > 0) sink.outcome(event.providerId, event.ref, usage, failure, event.completed === true, model)
  else sink.outcome(event.providerId, event.ref, usage, failure, event.completed === true)
  return true
}

export function createAcpUsageTracker({ providerId, ref, write }: any) {
  const pending = new Set()
  const pendingModels = new Map()
  // Per-request usage reported by `usage_update` notifications. Notifications
  // usually carry no requestId, so the target is resolved from the explicit
  // requestId, the session's latest prompt, or the latest active prompt.
  const pendingUsage = new Map()
  const pendingSessions = new Map()
  let currentModel = ''
  let latestPromptId: any
  const emit = (event: any) => {
    try { write({ providerId, ref, ...event, at: Date.now() }) } catch {}
  }
  const resolveUsageTarget = (message: any, update: any) => {
    const candidates = [update?.requestId, message?.params?.requestId]
    for (const candidate of candidates) {
      const explicit = promptId(candidate)
      if (explicit !== undefined && pending.has(explicit)) return explicit
    }
    const sessionId = typeof message?.params?.sessionId === 'string' && message.params.sessionId.length > 0
      ? message.params.sessionId
      : undefined
    if (sessionId !== undefined) {
      const fromSession = pendingSessions.get(sessionId)
      if (fromSession !== undefined && pending.has(fromSession)) return fromSession
    }
    if (pending.size === 1) return pending.values().next().value
    if (latestPromptId !== undefined && pending.has(latestPromptId)) return latestPromptId
    return undefined
  }
  const forgetPending = (id: any) => {
    pending.delete(id)
    pendingModels.delete(id)
    pendingUsage.delete(id)
    for (const [sessionId, requestId] of pendingSessions) {
      if (requestId === id) pendingSessions.delete(sessionId)
    }
  }

  return {
    get currentModel() { return currentModel },
    get pendingModels() { return pendingModels },
    request(message: any) {
      if (message?.method === 'session/set_config_option' && message?.params?.configId === 'model') {
        const model = requestedModel(message.params.value)
        if (model.length > 0) currentModel = model
        return
      }
      if (message?.method !== 'session/prompt') return
      const id = promptId(message.id)
      if (id === undefined || pending.has(id)) return
      pending.add(id)
      latestPromptId = id
      pendingUsage.delete(id)
      const sessionId = typeof message?.params?.sessionId === 'string' && message.params.sessionId.length > 0
        ? message.params.sessionId
        : undefined
      if (sessionId !== undefined) pendingSessions.set(sessionId, id)
      const model = normalizedModel(currentModel)
      if (model.length > 0) pendingModels.set(id, model)
      emit({ kind: 'attempt', requestId: id, ...(model.length > 0 ? { model } : {}) })
    },
    notification(message: any) {
      if (message?.method !== 'session/update') return
      const update = message?.params?.update
      if (update?.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
        const model = modelFromConfigOptions(update.configOptions)
        if (model.length > 0) currentModel = model
        return
      }
      if (update?.sessionUpdate !== 'usage_update') return
      let usage
      const parsed = normalizedTokenUsage(update.usage ?? update)
      if (parsed && (parsed.inputTokens > 0 || parsed.outputTokens > 0)) {
        usage = parsed
      } else if (typeof update.used === 'number' && Number.isSafeInteger(update.used) && update.used > 0) {
        usage = { inputTokens: update.used, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
      }
      if (usage === undefined) return
      const target = resolveUsageTarget(message, update)
      if (target !== undefined) pendingUsage.set(target, usage)
    },
    response(message: any) {
      if (message === null || typeof message !== 'object' || message.method !== undefined) return
      const result = message?.result
      const resultModel = modelFromResult(result)
      if (resultModel.length > 0) currentModel = resultModel
      const id = promptId(message.id)
      if (id === undefined || !pending.delete(id)) return
      const pendingModel = normalizedModel(pendingModels.get(id))
      const updateUsage = pendingUsage.get(id)
      forgetPending(id)
      const model = pendingModel.length > 0 ? pendingModel : normalizedModel(currentModel)
      const failure = message.error === undefined ? undefined : failureFor(message.error)
      const stopReason = result?.stopReason
      const usage = acpTokenUsage(result) ?? updateUsage
      emit({
        kind: 'outcome',
        requestId: id,
        ...(usage === undefined ? {} : { usage }),
        ...(model.length > 0 ? { model } : {}),
        ...(failure === undefined ? {} : { failure }),
        completed: failure === undefined && (stopReason === 'end_turn' || stopReason === 'max_tokens'),
      })
    },
    childExited(message: any) {
      for (const id of pending) {
        const pendingModel = normalizedModel(pendingModels.get(id))
        const model = pendingModel.length > 0 ? pendingModel : normalizedModel(currentModel)
        emit({
          kind: 'outcome',
          requestId: id,
          ...(model.length > 0 ? { model } : {}),
          failure: { code: 'PROVIDER_ERROR', message },
          completed: false,
        })
      }
      pending.clear()
      pendingModels.clear()
      pendingUsage.clear()
      pendingSessions.clear()
    },
  }
}
