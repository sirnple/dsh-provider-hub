/**
 * Native Antigravity subscription route.
 *
 * The official `agy acp --stdio` process authenticates and talks to Google.
 * This module never reads its token store. The MIT `dsh-agy-native` adapter
 * exposes that process as a DSH LlmAdapter and routes DSH tool declarations
 * back through an authenticated loopback MCP bridge.
 */

import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, extname, join, resolve } from 'node:path'
import { AgyAcpAdapter, resolveAgyAcpConfig } from 'dsh-agy-native'
import { runAgyDoctor } from 'dsh-agy-native/core'

export const ANTIGRAVITY_PROVIDER = 'antigravity-acp'
/** Display-only reference; the login itself is owned by the official CLI. */
export const ANTIGRAVITY_REFERENCE = 'AGY_CLI_LOGIN'

function liveValue(value, fallback) {
  let current = value
  if (current !== null && typeof current === 'object' && typeof current.get === 'function') {
    try { current = current.get() } catch { return fallback }
  }
  return current === undefined || current === null ? fallback : current
}

function executable(candidate) {
  try {
    if (!statSync(candidate).isFile()) return false
    if (process.platform !== 'win32') accessSync(candidate, constants.X_OK)
    return true
  } catch { return false }
}

export function discoverAgyBinary(explicitPath, env = process.env) {
  const configured = (typeof explicitPath === 'string' && explicitPath.trim()) || (typeof env.AGY_BIN === 'string' && env.AGY_BIN.trim())
  if (configured) {
    const candidate = resolve(configured.startsWith('~') ? join(homedir(), configured.slice(1)) : configured)
    if (executable(candidate)) return candidate
    throw new Error(`Configured Antigravity CLI binary was not found or is not executable: ${candidate}`)
  }
  const local = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const names = process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy']
  const dirs = [
    join(local, 'agy', 'bin'),
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.antigravity', 'bin'),
    join(local, 'Programs', 'Antigravity', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
  ]
  for (const dir of dirs) for (const name of names) {
    const candidate = join(dir, name)
    if (executable(candidate)) return candidate
  }
  const suffixes = process.platform === 'win32'
    ? ['', '.exe', '.cmd', '.bat']
    : ['']
  for (const dir of String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const name of names) for (const suffix of suffixes) {
      const candidate = join(dir, name + suffix)
      if (executable(candidate)) return candidate
    }
  }
  return undefined
}

/** Volatile hub settings -> options consumed by the MIT adapter. */
export function resolveAntigravityOptions(config, env = process.env) {
  const source = liveValue(config?.antigravity, {})
  const binary = discoverAgyBinary(typeof source.agyPath === 'string' ? source.agyPath : '', env)
  const resolved = resolveAgyAcpConfig({
    providerId: ANTIGRAVITY_PROVIDER,
    agyPath: binary ?? '',
    workingDirectory: typeof source.workingDirectory === 'string' ? source.workingDirectory : '',
    idleMinutes: source.idleMinutes ?? 60,
    batchWindowMs: source.batchWindowMs ?? 25,
    startupTimeoutMs: source.startupTimeoutMs ?? 30_000,
    maxToolOutputBytes: source.maxToolOutputBytes ?? 180_000,
    resumeSessions: source.resumeSessions !== false,
    forwardContextUpdates: source.forwardContextUpdates !== false,
    cacheDir: join(homedir(), '.dsh', 'storages', 'provider-accounts'),
  })
  return { ...resolved, binary }
}

/**
 * Build the native route. A missing CLI leaves the route unpublished; no fake
 * account appears and no credential is synthesized in DSH's store.
 */
export function createAntigravityRuntime(ctx, config, report) {
  const initial = resolveAntigravityOptions(config)
  if (!initial.binary) return { adapter: undefined, error: 'Official Antigravity CLI (agy) was not found', options: initial }
  const runtime = { adapter: undefined, error: undefined, tier: undefined, options: initial }
  const attachments = () => {
    try { return ctx.get?.('attachments', false) } catch { return undefined }
  }
  runtime.adapter = new AgyAcpAdapter({
    getConfig: () => resolveAntigravityOptions(config),
    loadImage: async (ref, signal) => {
      const store = attachments()
      if (typeof store?.readImage !== 'function') return undefined
      const stored = await store.readImage(ref, signal)
      return { base64: Buffer.from(stored.data).toString('base64'), mimeType: stored.ref.mediaType }
    },
    onCatalogError: (error) => {
      runtime.error = error
      if (error) report('Antigravity ACP catalog unavailable', error)
    },
    onTierUpdated: (tier) => { runtime.tier = tier },
  })
  runtime.tier = runtime.adapter.catalog?.tier?.name
  return runtime
}

/**
 * Zero-model-token diagnosis: runs the official ACP initialize + session/new
 * exchange and returns only public subscription/model metadata.
 */
export async function probeAntigravity(runtime, config) {
  let options
  try { options = resolveAntigravityOptions(config) } catch (error) {
    return { ok: false, installed: false, signedIn: false, error: String(error?.message ?? error).slice(0, 500) }
  }
  if (!options.binary) {
    return { ok: false, installed: false, signedIn: false, error: 'Official Antigravity CLI (agy) was not found', installUrl: 'https://antigravity.google/docs/cli/getting-started?tab=cli' }
  }
  const result = await runAgyDoctor({ agyPath: options.binary, startupTimeoutMs: options.startupTimeoutMs })
  // A successful diagnostic also refreshes the adapter's public model catalog.
  if (result.ok && runtime?.adapter) {
    try { await runtime.adapter.listModels(ANTIGRAVITY_PROVIDER) } catch { /* reported by the diagnostic below */ }
  }
  return {
    ok: result.ok === true,
    installed: true,
    signedIn: result.ok === true && result.rawModelCount > 0,
    binary: result.agyPath ?? options.binary,
    version: result.agyVersion,
    protocolVersion: result.protocolVersion,
    capabilities: result.capabilities,
    tier: result.tier?.name,
    rawModelCount: result.rawModelCount,
    models: result.familyModels.map((model) => ({ id: model.id, name: model.name, efforts: model.efforts })),
    stateDirWritable: result.stateDirWritable,
    error: result.error,
  }
}
