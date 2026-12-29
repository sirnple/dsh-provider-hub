import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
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

export function usageSpoolDir(env = process.env) {
  return env[USAGE_ENV.spool]
    || join(env.DSH_HOME || join(homedir(), '.dsh'), 'storages', 'provider-accounts', 'acp-pending')
}

let sequence = 0

export function writeUsageEvent(event, dir = usageSpoolDir()) {
  mkdirSync(dir, { recursive: true })
  const name = `${Date.now()}-${process.pid}-${String(++sequence).padStart(6, '0')}`
  const temporary = join(dir, `${name}.tmp`)
  writeFileSync(temporary, JSON.stringify(event), 'utf8')
  renameSync(temporary, join(dir, `${name}.json`))
}

export function drainUsageEvents(dir = usageSpoolDir()) {
  let names
  try { names = readdirSync(dir) } catch { return [] }
  const events = []
  for (const name of names.filter(name => name.endsWith('.json')).sort()) {
    const file = join(dir, name)
    try {
      const event = JSON.parse(readFileSync(file, 'utf8'))
      events.push(event)
      rmSync(file, { force: true })
    } catch {}
  }
  return events
}

function promptId(id) {
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined
}

const MAX_MODEL_ID_LENGTH = 120

function normalizedModel(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length === 0 ? '' : trimmed.slice(0, MAX_MODEL_ID_LENGTH)
}

function modelFromConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return ''
  for (const option of configOptions) {
    if (option === null || typeof option !== 'object') continue
    if (option.id !== 'model' && option.category !== 'model') continue
    const model = normalizedModel(option.currentValue)
    if (model.length > 0) return model
  }
  return ''
}

function modelFromResult(result) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return ''
  const fromModels = normalizedModel(result.models?.currentModelId)
  if (fromModels.length > 0) return fromModels
  const fromConfig = modelFromConfigOptions(result.configOptions)
  if (fromConfig.length > 0) return fromConfig
  return normalizedModel(result._meta?.['x.ai/sessionDetail']?.currentModelId)
}

function requestedModel(value) {
  if (typeof value === 'string') return normalizedModel(value)
  if (value !== null && typeof value === 'object' && typeof value.value === 'string') {
    return normalizedModel(value.value)
  }
  return ''
}

function failureFor(error) {
  const message = String(error?.message ?? error ?? '').slice(0, 300)
  return { code: /429|RESOURCE_EXHAUSTED|quota/i.test(message) ? 'QUOTA' : 'PROVIDER_ERROR', message }
}

/** Convert `_meta.usage` to disjoint totals; invalid readings yield undefined. */
export function grokTokenUsage(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const count = (key, fallback) => {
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
export function acpTokenUsage(result) {
  if (result === null || typeof result !== 'object') return undefined
  const metaUsage = result._meta?.usage
  if (metaUsage !== null && typeof metaUsage === 'object') return grokTokenUsage(metaUsage)
  if (result.usage !== null && typeof result.usage === 'object') return normalizedTokenUsage(result.usage)
  return undefined
}

/** Forward one drained event to the ledger callbacks; true when accepted. */
export function dispatchAcpUsageEvent(event, sink) {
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

export function createAcpUsageTracker({ providerId, ref, write }) {
  const pending = new Set()
  const pendingModels = new Map()
  let currentModel = ''
  let latestUpdateUsage
  const emit = (event) => {
    try { write({ providerId, ref, ...event, at: Date.now() }) } catch {}
  }

  return {
    get currentModel() { return currentModel },
    get pendingModels() { return pendingModels },
    request(message) {
      if (message?.method === 'session/set_config_option' && message?.params?.configId === 'model') {
        const model = requestedModel(message.params.value)
        if (model.length > 0) currentModel = model
        return
      }
      if (message?.method !== 'session/prompt') return
      const id = promptId(message.id)
      if (id === undefined || pending.has(id)) return
      pending.add(id)
      latestUpdateUsage = undefined
      const model = normalizedModel(currentModel)
      if (model.length > 0) pendingModels.set(id, model)
      emit({ kind: 'attempt', requestId: id, ...(model.length > 0 ? { model } : {}) })
    },
    notification(message) {
      if (message?.method !== 'session/update') return
      const update = message?.params?.update
      if (update?.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
        const model = modelFromConfigOptions(update.configOptions)
        if (model.length > 0) currentModel = model
        return
      }
      if (update?.sessionUpdate !== 'usage_update') return
      const parsed = normalizedTokenUsage(update.usage ?? update)
      if (parsed && (parsed.inputTokens > 0 || parsed.outputTokens > 0)) {
        latestUpdateUsage = parsed
      } else if (typeof update.used === 'number' && Number.isSafeInteger(update.used) && update.used > 0) {
        latestUpdateUsage = { inputTokens: update.used, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
      }
    },
    response(message) {
      if (message?.method !== undefined) return
      const result = message?.result
      const resultModel = modelFromResult(result)
      if (resultModel.length > 0) currentModel = resultModel
      const id = promptId(message.id)
      if (id === undefined || !pending.delete(id)) return
      const pendingModel = normalizedModel(pendingModels.get(id))
      pendingModels.delete(id)
      const model = pendingModel.length > 0 ? pendingModel : normalizedModel(currentModel)
      const failure = message.error === undefined ? undefined : failureFor(message.error)
      const stopReason = result?.stopReason
      const usage = acpTokenUsage(result) ?? latestUpdateUsage
      latestUpdateUsage = undefined
      emit({
        kind: 'outcome',
        requestId: id,
        ...(usage === undefined ? {} : { usage }),
        ...(model.length > 0 ? { model } : {}),
        ...(failure === undefined ? {} : { failure }),
        completed: failure === undefined && (stopReason === 'end_turn' || stopReason === 'max_tokens'),
      })
    },
    childExited(message) {
      latestUpdateUsage = undefined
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
    },
  }
}
