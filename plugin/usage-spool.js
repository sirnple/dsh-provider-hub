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
/** ACP providers whose spooled attempt/outcome events are written to the usage ledger. */
export const ACP_USAGE_PROVIDERS = Object.freeze(['google-ai-plan', GROK_ACP_PROVIDER])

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

function failureFor(error) {
  const message = String(error?.message ?? error ?? '').slice(0, 300)
  return { code: /429|RESOURCE_EXHAUSTED|quota/i.test(message) ? 'QUOTA' : 'PROVIDER_ERROR', message }
}

/**
 * Convert one Grok ACP `result._meta.usage` reading into the ledger's disjoint
 * counters. Grok counts cached reads/writes inside inputTokens and reasoning
 * inside outputTokens, so only the non-cached input is stored as inputTokens.
 * Any negative, non-integer, overflowed or inconsistent reading returns
 * undefined: the outcome is still recorded, but without invented usage.
 */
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
  // reasoning is a subset of output; storing it separately must not inflate output.
  if (reasoning > output) return undefined
  // raw totalTokens = inputTokens + outputTokens (cached reads are already inside input).
  if (raw.totalTokens !== undefined && count('totalTokens') !== input + output) return undefined
  return {
    inputTokens: input - cacheRead - cacheWrite,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    reasoningTokens: reasoning,
  }
}

/**
 * Ledger counters from one ACP JSON-RPC result. Grok reports `_meta.usage`;
 * every other provider keeps the existing `result.usage` normalization.
 */
export function acpTokenUsage(result) {
  if (result === null || typeof result !== 'object') return undefined
  const metaUsage = result._meta?.usage
  if (metaUsage !== null && typeof metaUsage === 'object') return grokTokenUsage(metaUsage)
  if (result.usage !== null && typeof result.usage === 'object') return normalizedTokenUsage(result.usage)
  return undefined
}

/**
 * Apply one drained spool event to a ledger sink shaped like index.js
 * recordAttempt/recordOutcome. Returns true when the event was accepted.
 */
export function dispatchAcpUsageEvent(event, sink) {
  if (!ACP_USAGE_PROVIDERS.includes(event?.providerId) || typeof event.ref !== 'string' || event.ref.length === 0) return false
  if (event.kind === 'attempt') {
    sink.attempt(event.providerId, event.ref)
    return true
  }
  if (event.kind !== 'outcome') return false
  const failure = event.failure !== null && typeof event.failure === 'object'
    ? {
      code: typeof event.failure.code === 'string' ? event.failure.code.slice(0, 80) : '',
      message: String(event.failure.message ?? '').slice(0, 300),
    }
    : null
  sink.outcome(
    event.providerId,
    event.ref,
    event.usage !== null && typeof event.usage === 'object' ? normalizedTokenUsage(event.usage) : null,
    failure,
    event.completed === true,
  )
  return true
}

export function createAcpUsageTracker({ providerId, ref, write }) {
  const pending = new Set()
  const emit = (event) => {
    try { write({ providerId, ref, ...event, at: Date.now() }) } catch {}
  }

  return {
    request(message) {
      if (message?.method !== 'session/prompt') return
      const id = promptId(message.id)
      if (id === undefined || pending.has(id)) return
      pending.add(id)
      emit({ kind: 'attempt', requestId: id })
    },
    response(message) {
      if (message?.method !== undefined) return
      const id = promptId(message.id)
      if (id === undefined || !pending.delete(id)) return
      const result = message.result
      const failure = message.error === undefined ? undefined : failureFor(message.error)
      const stopReason = result?.stopReason
      const usage = acpTokenUsage(result)
      emit({
        kind: 'outcome',
        requestId: id,
        ...(usage === undefined ? {} : { usage }),
        ...(failure === undefined ? {} : { failure }),
        completed: failure === undefined && (stopReason === 'end_turn' || stopReason === 'max_tokens'),
      })
    },
    childExited(message) {
      for (const id of pending) {
        emit({ kind: 'outcome', requestId: id, failure: { code: 'PROVIDER_ERROR', message }, completed: false })
      }
      pending.clear()
    },
  }
}
