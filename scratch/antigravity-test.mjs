import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  ANTIGRAVITY_PROVIDER,
  ANTIGRAVITY_REFERENCE,
  createAntigravityRuntime,
  discoverAgyBinary,
  probeAntigravity,
  resolveAntigravityOptions,
} from '../plugin/antigravity.js'

assert.equal(ANTIGRAVITY_PROVIDER, 'antigravity-acp')
assert.equal(ANTIGRAVITY_REFERENCE, 'AGY_CLI_LOGIN')
const root = mkdtempSync(join(tmpdir(), 'provider-hub-agy-'))
try {
  const explicit = join(root, 'custom-agy.exe')
  writeFileSync(explicit, 'fixture; never executed')
  assert.equal(discoverAgyBinary(explicit, { PATH: '' }), resolve(explicit), 'explicit agyPath wins')
  assert.throws(() => discoverAgyBinary(join(root, 'missing.exe'), { PATH: '' }), /not found or is not executable/)

  const local = join(root, 'local')
  const official = join(local, 'agy', 'bin')
  mkdirSync(official, { recursive: true })
  writeFileSync(join(official, 'agy.exe'), 'fixture; never executed')
  assert.equal(discoverAgyBinary('', { LOCALAPPDATA: local, PATH: '' }), join(official, 'agy.exe'), 'current official Windows installer directory is discovered even when the running DSH PATH predates installation')

  const onPath = join(root, 'bin')
  mkdirSync(onPath, { recursive: true })
  writeFileSync(join(onPath, 'agy.exe'), 'fixture; never executed')
  assert.equal(discoverAgyBinary('', { LOCALAPPDATA: join(root, 'empty'), PATH: onPath }), join(onPath, 'agy.exe'), 'PATH fallback finds agy.exe')

  const config = { antigravity: { agyPath: explicit, workingDirectory: root, startupTimeoutMs: 12_000, batchWindowMs: 10, maxToolOutputBytes: 65_536, idleMinutes: 15, resumeSessions: false } }
  const options = resolveAntigravityOptions(config, { PATH: '' })
  assert.equal(options.providerId, 'antigravity-acp')
  assert.equal(options.agyPath, resolve(explicit))
  assert.equal(options.workingDirectory, root)
  assert.equal(options.startupTimeoutMs, 12_000)
  assert.equal(options.batchWindowMs, 10)
  assert.equal(options.maxToolOutputBytes, 65_536)
  assert.equal(options.idleTtlMs, 15 * 60_000)
  assert.equal(options.resumeSessions, false)
  assert.match(options.cacheDir, /storages[\\/]provider-accounts$/)

  let warnings = 0
  const runtime = createAntigravityRuntime({ get: () => undefined }, config, () => { warnings += 1 })
  assert(runtime.adapter, 'native LlmAdapter is constructed with an explicit CLI')
  assert.equal(runtime.adapter.providerInfo('antigravity-acp').id, 'antigravity-acp')
  assert.equal(typeof runtime.adapter.listModels, 'function')
  assert.equal(typeof runtime.adapter.resolveModel, 'function')
  assert.equal(typeof runtime.adapter.stream, 'function')
  await runtime.adapter.dispose()

  const absent = await probeAntigravity(undefined, { antigravity: { agyPath: join(root, 'missing.exe') } })
  assert.equal(absent.ok, false)
  assert.equal(absent.installed, false)
  assert.equal(absent.signedIn, false)
  assert.match(absent.error, /not found or is not executable/)
  assert.equal(warnings, 0, 'missing binary is reported without noisy runtime warnings')
  console.log('ANTIGRAVITY HOST OK')
} finally {
  rmSync(root, { recursive: true, force: true })
}
