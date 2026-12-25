import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizedTokenUsage } from './usage-hooks.js'

export const USAGE_ENV = Object.freeze({
  provider: 'DSH_PROVIDER_HUB_USAGE_PROVIDER',
  ref: 'DSH_PROVIDER_HUB_USAGE_REF',
  spool: 'DSH_PROVIDER_HUB_USAGE_SPOOL',
})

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
      emit({
        kind: 'outcome',
        requestId: id,
        ...(result?.usage && typeof result.usage === 'object'
          ? { usage: normalizedTokenUsage(result.usage) }
          : {}),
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
