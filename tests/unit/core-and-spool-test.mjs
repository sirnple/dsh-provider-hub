// Phase 1 regression suite for the host core infrastructure, shared proxy
// runtime, usage spool hardening and account lock fixes.
// Run: node tests/unit/core-and-spool-test.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  acquireAccountLease,
  getInFlightCount,
  incrementInFlight,
  leaseDir,
  listActiveAccountLeases,
  resetInFlight,
} from '../../dist/account-leases.js'
import {
  balanceStatePath,
  nextBalancedIndex,
  resetSessionBindings,
  resolveDshHome,
} from '../../dist/account-balancer.js'
import { loadExternalAgentStore, usageRefForExternalAccount } from '../../dist/external-agents.js'
import {
  createAcpUsageTracker,
  drainUsageEvents,
  usageSpoolDir,
  USAGE_ENV,
  writeUsageEvent,
} from '../../dist/usage-spool.js'
import { installUsageHooks, uninstallUsageHooks, usageAttempt, usageOutcome } from '../../dist/usage-hooks.js'
import { atomicWriteFileSync, atomicWriteJsonSync, readJsonFileSafe, removeDirIfEmpty } from '../../dist/lib/core/fs-atomic.js'
import { JSON_HEADERS, jsonResponse, readJsonBody } from '../../dist/lib/core/http-route.js'
import { comparablePath, resolveHostDshHome, resolveHostHome } from '../../dist/lib/core/paths.js'
import {
  collectDescendantPids,
  isPidAlive,
  prepareCommandSpawn,
  resolveWindowsNpxCli,
  terminateChildTreeAsync,
} from '../../dist/lib/core/process.js'
import { resolveExternalLeaseAccountId, usageRefForExternalAccountLite } from '../../dist/lib/proxy/external-store-lite.js'

const here = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const DIST_DIR = here('../../dist')
const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-phase1-'))
const hostHome = resolveHostHome()
const hostUserHome = userInfo().homedir
const HOST_DSH_HOME = join(hostUserHome, '.dsh')

let checks = 0
const ok = (value, message) => { checks += 1; assert.ok(value, message) }
const eq = (actual, expected, message) => { checks += 1; assert.equal(actual, expected, message) }
const deep = (actual, expected, message) => { checks += 1; assert.deepEqual(actual, expected, message) }
const notOk = (value, message) => { checks += 1; assert.ok(!value, message) }
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

const moduleUrl = (relative) => pathToFileURL(here(relative)).href

function runNodeScript(args, { env = process.env, input, timeout = 20000 } = {}) {
  const argv = Array.isArray(args) ? args : [args]
  return spawnSync(process.execPath, argv, {
    env,
    input,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  })
}

function spawnNode(scriptPath, env, readyDir, gate, timeoutMs = 20000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [scriptPath], {
      env: { ...env, READY_DIR: readyDir, GATE: gate },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      rejectPromise(new Error(`child ${child.pid} timed out after ${timeoutMs}ms; stderr=${stderr.slice(0, 300)}`))
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', (error) => { clearTimeout(timer); rejectPromise(error) })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolvePromise({ code, signal, stdout, stderr })
    })
  })
}

const restoreEnv = new Map(['HOME', 'USERPROFILE', 'DSH_HOME', ...Object.values(USAGE_ENV)].map((key) => [key, process.env[key]]))
function restoreProcessEnv() {
  for (const [key, value] of restoreEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

try {
  // =========================================================================
  // 1. resolveHostDshHome ignores redirected HOME/USERPROFILE
  // =========================================================================
  {
    const isolatedHome = join(ROOT, 'isolated-home')
    mkdirSync(isolatedHome, { recursive: true })
    const isolatedEnv = { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome }
    delete isolatedEnv.DSH_HOME
    delete isolatedEnv[USAGE_ENV.spool]
    eq(resolveHostDshHome(isolatedEnv), HOST_DSH_HOME, 'HOME/USERPROFILE redirect does not move the default DSH_HOME')
    eq(resolveHostHome(), hostUserHome, 'resolveHostHome returns the OS account home')

    const explicit = join(ROOT, 'explicit-dsh')
    eq(resolveHostDshHome({ ...isolatedEnv, DSH_HOME: explicit }), resolve(explicit), 'explicit DSH_HOME is resolved and used')
    eq(resolveHostDshHome({ ...isolatedEnv, DSH_HOME: `  ${explicit}  ` }), resolve(explicit), 'explicit DSH_HOME is trimmed')
    eq(resolveHostDshHome({ ...isolatedEnv, DSH_HOME: '   ' }), HOST_DSH_HOME, 'blank DSH_HOME falls back to the host home')

    const pathsUrl = moduleUrl('../../dist/lib/core/paths.js')
    const probe = spawnSync(process.execPath, [
      '--input-type=module',
      '-e',
      `import { resolveHostDshHome } from ${JSON.stringify(pathsUrl)}; process.stdout.write(resolveHostDshHome(process.env))`,
    ], { env: isolatedEnv, encoding: 'utf8', windowsHide: true })
    eq(probe.status, 0, `helper probe exits 0 (stderr=${probe.stderr})`)
    eq(probe.stdout, HOST_DSH_HOME, 'a real child process with redirected HOME resolves the host DSH_HOME')
    eq(usageSpoolDir(isolatedEnv), join(HOST_DSH_HOME, 'storages', 'provider-accounts', 'acp-pending'), 'usageSpoolDir uses the host DSH_HOME')
    eq(resolveDshHome(isolatedEnv), HOST_DSH_HOME, 'account-balancer resolveDshHome uses the host DSH_HOME')
    eq(leaseDir(isolatedEnv), join(HOST_DSH_HOME, 'provider-active-leases'), 'leaseDir uses the host DSH_HOME')
    eq(comparablePath(isolatedHome), comparablePath(join(isolatedHome, '.')), 'comparablePath equates a directory with its dot-segment spelling')
    eq(comparablePath(isolatedHome), comparablePath(isolatedHome + sep), 'comparablePath equates a directory with a trailing separator')
    if (process.platform === 'win32') {
      eq(comparablePath(isolatedHome.toUpperCase()), comparablePath(isolatedHome.toLowerCase()), 'comparablePath case-folds Windows paths')
    }
    ok(comparablePath(isolatedHome).length > 0, 'comparablePath returns a non-empty canonical path')
    notOk(comparablePath(isolatedHome) === comparablePath(ROOT), 'comparablePath distinguishes a child directory from its parent')
  }

  // =========================================================================
  // 2. atomicWriteFileSync / atomicWriteJsonSync
  // =========================================================================
  {
    const dir = join(ROOT, 'atomic')
    mkdirSync(dir, { recursive: true })
    const jsonFile = join(dir, 'one.json')
    eq(atomicWriteJsonSync(jsonFile, { a: 1 }), true, 'atomicWriteJsonSync returns true on success')
    eq(readFileSync(jsonFile, 'utf8'), `${JSON.stringify({ a: 1 }, null, 2)}\n`, 'default indent=2 and trailing newline')
    eq(atomicWriteJsonSync(join(dir, 'flat.json'), { a: 1 }, { indent: 0, trailingNewline: false }), true, 'custom JSON options succeed')
    eq(readFileSync(join(dir, 'flat.json'), 'utf8'), '{"a":1}', 'indent=0 and trailingNewline=false are honored')
    const bytes = new Uint8Array([0, 1, 2, 255])
    atomicWriteFileSync(join(dir, 'bytes.bin'), bytes, { mode: 0o600 })
    deep([...readFileSync(join(dir, 'bytes.bin'))], [...bytes], 'atomicWriteFileSync writes Uint8Array content verbatim')
    eq(readJsonFileSafe(jsonFile)?.a, 1, 'readJsonFileSafe parses JSON')
    eq(readJsonFileSafe(join(dir, 'missing.json')), undefined, 'readJsonFileSafe returns undefined for a missing file')
    writeFileSync(join(dir, 'corrupt.json'), '{broken', 'utf8')
    eq(readJsonFileSafe(join(dir, 'corrupt.json')), undefined, 'readJsonFileSafe returns undefined for corrupt JSON')

    // Invalid destination: parent path is a regular file.
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'not a directory', 'utf8')
    eq(atomicWriteJsonSync(join(blocker, 'child.json'), { a: 1 }), false, 'default atomicWriteJsonSync returns false for an invalid path')
    assert.throws(() => atomicWriteJsonSync(join(blocker, 'child.json'), { a: 1 }, { throwOnError: true }), 'throwOnError:true rethrows')
    checks += 1
    assert.throws(() => atomicWriteFileSync(join(blocker, 'child.bin'), 'x'), 'atomicWriteFileSync throws for an invalid destination')
    checks += 1
    eq(readdirSync(dir).filter((name) => name.endsWith('.tmp')).length, 0, 'failed writes leave no .tmp files')

    // Concurrent writers from separate processes: every rename is atomic and
    // the unique temp names never collide; no .tmp survives.
    const writerScript = join(dir, 'writer.mjs')
    writeFileSync(writerScript, [
      `import { atomicWriteJsonSync, atomicWriteFileSync } from ${JSON.stringify(moduleUrl('../../dist/lib/core/fs-atomic.js'))}`,
      'const target = process.env.ATOMIC_TARGET',
      'const writer = process.env.ATOMIC_WRITER',
      'for (let i = 0; i < 25; i += 1) {',
      "  atomicWriteJsonSync(target, { writer, i }, { throwOnError: true })",
      "  atomicWriteFileSync(target + '.raw', `w${writer}:${i}`)",
      '}',
      '',
    ].join('\n'), 'utf8')
    const shared = join(dir, 'shared.json')
    const writers = await Promise.all(Array.from({ length: 6 }, (_, index) => new Promise((resolvePromise) => {
      const child = spawn(process.execPath, [writerScript], {
        env: { ...process.env, ATOMIC_TARGET: shared, ATOMIC_WRITER: String(index) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += String(chunk) })
      child.on('close', (code) => resolvePromise({ code, stderr }))
      child.on('error', (error) => resolvePromise({ code: -1, stderr: String(error) }))
    })))
    for (const writer of writers) eq(writer.code, 0, `concurrent atomic writer exits 0 (stderr=${writer.stderr.slice(0, 200)})`)
    const final = readJsonFileSafe(shared)
    ok(final !== null && typeof final === 'object' && Number.isInteger(final.i), 'shared JSON target stays valid JSON under concurrency')
    ok(Number(final.writer) >= 0 && Number(final.writer) < 6, 'shared JSON target holds one complete writer record')
    ok(/^w[0-5]:\d+$/.test(readFileSync(`${shared}.raw`, 'utf8')), 'shared raw target holds one complete writer record')
    eq(readdirSync(dir).filter((name) => name.endsWith('.tmp')).length, 0, 'concurrent writers leave no .tmp files')

    // removeDirIfEmpty removes only empty directories.
    const emptyDir = join(dir, 'empty-dir')
    const fullDir = join(dir, 'full-dir')
    mkdirSync(emptyDir)
    mkdirSync(fullDir)
    writeFileSync(join(fullDir, 'keep.txt'), 'x', 'utf8')
    removeDirIfEmpty(emptyDir)
    removeDirIfEmpty(fullDir)
    removeDirIfEmpty(join(dir, 'does-not-exist'))
    eq(existsSync(emptyDir), false, 'removeDirIfEmpty removes an empty directory')
    eq(existsSync(fullDir), true, 'removeDirIfEmpty keeps a non-empty directory')
  }

  // =========================================================================
  // 3. drainUsageEvents removes corrupt files instead of retrying forever
  // =========================================================================
  {
    const spool = join(ROOT, 'poison-spool')
    mkdirSync(spool, { recursive: true })
    writeUsageEvent({ kind: 'attempt', requestId: 'a', at: 1 }, spool)
    writeUsageEvent({ kind: 'outcome', requestId: 'a', at: 2 }, spool)
    writeFileSync(join(spool, '000-corrupt.json'), '{"kind": "attempt", "requestId":', 'utf8')
    const events = drainUsageEvents(spool)
    eq(events.length, 2, 'drainUsageEvents returns only the two valid events')
    deep(events.map((event) => event.kind).sort(), ['attempt', 'outcome'], 'valid events keep their payloads')
    deep(readdirSync(spool), [], 'the corrupt .json file is deleted together with the drained files')
    deep(drainUsageEvents(spool), [], 'a second drain has nothing left to retry')
    deep(drainUsageEvents(join(ROOT, 'missing-spool')), [], 'a missing spool directory returns []')

    // A transient read failure (EBUSY/EPERM/EACCES) must keep the spool file so
    // the next drain can consume it instead of losing valid usage events.
    const busySpool = join(ROOT, 'busy-spool')
    mkdirSync(busySpool, { recursive: true })
    writeUsageEvent({ kind: 'attempt', requestId: 'busy', at: 3 }, busySpool)
    const busyFiles = readdirSync(busySpool)
    eq(busyFiles.length, 1, 'the busy-spool fixture has one event file')
    let transientReadFailures = 0
    const flakyRead = (file, encoding) => {
      if (transientReadFailures === 0) {
        transientReadFailures += 1
        const error = new Error('resource busy or locked')
        error.code = 'EBUSY'
        throw error
      }
      return readFileSync(file, encoding)
    }
    const skipped = drainUsageEvents(busySpool, { readFile: flakyRead })
    eq(skipped.length, 0, 'a transient EBUSY read failure returns no events')
    eq(transientReadFailures, 1, 'the injected read failure was exercised once')
    eq(existsSync(join(busySpool, busyFiles[0])), true, 'the spool file is kept after a transient read failure')
    const retried = drainUsageEvents(busySpool)
    eq(retried.length, 1, 'the next drain reads the kept event')
    eq(retried[0].requestId, 'busy', 'the retried drain preserves the event payload')
    deep(readdirSync(busySpool), [], 'the successful drain removes the file')
  }

  // =========================================================================
  // 4. Usage tracker failure classification and concurrent pending usage
  // =========================================================================
  {
    const recorded = []
    const tracker = createAcpUsageTracker({
      providerId: 'google-ai-plan',
      ref: 'GOOGLE_AI_PLAN_SYSTEM',
      write: (event) => recorded.push(event),
    })
    const failWith = (id, message) => {
      tracker.request({ jsonrpc: '2.0', id, method: 'session/prompt' })
      tracker.response({ jsonrpc: '2.0', id, error: { code: -32000, message } })
      return recorded.at(-1)
    }
    const rateLimited = failWith('rate', 'HTTP 429 Too Many Requests')
    eq(rateLimited.failure.code, 'RATE_LIMIT', 'a pure HTTP 429 is classified as RATE_LIMIT')
    eq(rateLimited.completed, false, 'a rate-limited outcome is not completed')
    const quota = failWith('quota', 'HTTP 429 quota exhausted')
    eq(quota.failure.code, 'QUOTA', 'explicit quota evidence under HTTP 429 stays QUOTA')
    const resourceExhausted = failWith('resource', 'RESOURCE_EXHAUSTED: insufficient_quota')
    eq(resourceExhausted.failure.code, 'QUOTA', 'RESOURCE_EXHAUSTED / insufficient_quota is QUOTA')
    const ratePhrase = failWith('phrase', 'rate limit exceeded, please retry')
    eq(ratePhrase.failure.code, 'RATE_LIMIT', 'a rate-limit phrase without 429 is RATE_LIMIT')
    const generic = failWith('generic', 'boom')
    eq(generic.failure.code, 'PROVIDER_ERROR', 'generic errors stay PROVIDER_ERROR')
    eq(generic.failure.message, 'boom', 'failure message is preserved')

    // Prompt A gets a usage_update while it is the only pending prompt; prompt B
    // starts and receives its own update. Finishing B first must not clear A's
    // cached usage and each outcome keeps its own counters.
    recorded.length = 0
    const usageUpdate = (sessionId, used) => ({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'usage_update', used } },
    })
    tracker.request({ jsonrpc: '2.0', id: 101, method: 'session/prompt', params: { sessionId: 's1' } })
    tracker.notification(usageUpdate('s1', 11))
    tracker.request({ jsonrpc: '2.0', id: 102, method: 'session/prompt', params: { sessionId: 's2' } })
    tracker.notification(usageUpdate('s2', 22))
    tracker.response({ jsonrpc: '2.0', id: 101, result: { stopReason: 'end_turn' } })
    const outcome101 = recorded.at(-1)
    eq(outcome101.requestId, '101', 'first concurrent prompt outcome carries its request id')
    eq(outcome101.usage?.inputTokens, 11, 'first concurrent prompt keeps its own usage_update counters')
    eq(outcome101.completed, true, 'first concurrent prompt completes with end_turn')
    tracker.response({ jsonrpc: '2.0', id: 102, result: { stopReason: 'end_turn' } })
    const outcome102 = recorded.at(-1)
    eq(outcome102.requestId, '102', 'second concurrent prompt outcome carries its request id')
    eq(outcome102.usage?.inputTokens, 22, 'second concurrent prompt keeps its own usage_update counters')

    // Finishing the later prompt first must not wipe the earlier prompt's cache.
    recorded.length = 0
    tracker.request({ jsonrpc: '2.0', id: 201, method: 'session/prompt', params: { sessionId: 'sA' } })
    tracker.notification(usageUpdate('sA', 33))
    tracker.request({ jsonrpc: '2.0', id: 202, method: 'session/prompt', params: { sessionId: 'sB' } })
    tracker.response({ jsonrpc: '2.0', id: 202, result: { stopReason: 'end_turn' } })
    eq(recorded.at(-1).usage, undefined, 'a prompt without any usage keeps usage undefined')
    tracker.response({ jsonrpc: '2.0', id: 201, result: { stopReason: 'end_turn' } })
    eq(recorded.at(-1).requestId, '201', 'earlier prompt outcome is emitted last')
    eq(recorded.at(-1).usage?.inputTokens, 33, 'ending the later prompt does not clear the earlier cached usage')

    // A result-level usage always wins over the notification cache.
    recorded.length = 0
    tracker.request({ jsonrpc: '2.0', id: 301, method: 'session/prompt' })
    tracker.notification(usageUpdate('s', 44))
    tracker.response({ jsonrpc: '2.0', id: 301, result: { stopReason: 'end_turn', usage: { inputTokens: 55, outputTokens: 5 } } })
    eq(recorded.at(-1).usage?.inputTokens, 55, 'result.usage overrides the usage_update cache')
  }

  // =========================================================================
  // 5. installUsageHooks disposer identity guard
  // =========================================================================
  {
    const calls = []
    const disposeA = installUsageHooks({ attempt: (providerId) => calls.push(`A:${providerId}`) })
    eq(typeof disposeA, 'function', 'installUsageHooks returns a disposer function')
    usageAttempt('p1', 'r1')
    const disposeB = installUsageHooks({ attempt: (providerId) => calls.push(`B:${providerId}`) })
    disposeA()
    disposeA()
    usageAttempt('p2', 'r2')
    deep(calls, ['A:p1', 'B:p2'], 'a stale disposer does not clear the newer hooks')
    const disposeC = installUsageHooks({ attempt: (providerId) => calls.push(`C:${providerId}`), outcome: () => calls.push('C:outcome') })
    disposeB()
    usageAttempt('p3', 'r3')
    usageOutcome('p3', 'r3', { completed: true })
    deep(calls, ['A:p1', 'B:p2', 'C:p3', 'C:outcome'], 'disposing B cannot clear C')
    disposeC()
    usageAttempt('p4', 'r4')
    usageOutcome('p4', 'r4', { completed: true })
    deep(calls, ['A:p1', 'B:p2', 'C:p3', 'C:outcome'], 'disposing the current hooks clears the module reference')
    const disposeD = installUsageHooks({ attempt: (providerId) => calls.push(`D:${providerId}`) })
    uninstallUsageHooks({ attempt: () => calls.push('unrelated') })
    usageAttempt('p5', 'r5')
    deep(calls, ['A:p1', 'B:p2', 'C:p3', 'C:outcome', 'D:p5'], 'uninstallUsageHooks(value) ignores a non-current value')
    uninstallUsageHooks()
    usageAttempt('p6', 'r6')
    deep(calls, ['A:p1', 'B:p2', 'C:p3', 'C:outcome', 'D:p5'], 'uninstallUsageHooks() clears the current hooks')
    disposeD()
    eq(calls.length, 5, 'disposing after a manual uninstall is a no-op')
  }

  // =========================================================================
  // 6. account-leases resetInFlight, non-destructive empty scan, host lease dir
  // =========================================================================
  {
    resetInFlight()
    incrementInFlight('inflight-provider', 'acct-a')
    incrementInFlight('inflight-provider', 'acct-a')
    eq(getInFlightCount('inflight-provider'), 2, 'in-flight counters accumulate before reset')
    resetInFlight()
    eq(getInFlightCount('inflight-provider'), 0, 'resetInFlight clears every counter')
    eq(getInFlightCount('inflight-provider', 'acct-a'), 0, 'per-account count is cleared as well')

    const leaseEnv = { DSH_HOME: join(ROOT, 'lease-home') }
    const dir = leaseDir(leaseEnv)
    mkdirSync(dir, { recursive: true })
    const scan = listActiveAccountLeases({ providerId: 'nobody', env: leaseEnv })
    eq(scan.count, 0, 'scanning an empty lease directory finds nothing')
    eq(existsSync(dir), true, 'listActiveAccountLeases does not delete a directory it merely scanned')
    const lease = acquireAccountLease({ providerId: 'p', accountId: 'a', env: leaseEnv })
    ok(lease.file.length > 0, 'acquireAccountLease writes a lease after an empty scan')
    lease.release()
    eq(existsSync(dir), false, 'releasing the last lease removes the empty lease directory')

    const isolatedHome = join(ROOT, 'lease-isolated-home')
    mkdirSync(isolatedHome, { recursive: true })
    eq(
      leaseDir({ HOME: isolatedHome, USERPROFILE: isolatedHome }),
      join(HOST_DSH_HOME, 'provider-active-leases'),
      'redirected HOME/USERPROFILE does not move the lease directory',
    )
  }

  // =========================================================================
  // 7. external-acp-proxy.js lightweight import closure
  // =========================================================================
  {
    const entry = join(DIST_DIR, 'external-acp-proxy.js')
    const closure = new Set()
    const visit = (file) => {
      if (closure.has(file)) return
      closure.add(file)
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)) {
        visit(resolve(join(file, '..', match[1])))
      }
    }
    visit(entry)
    const names = [...closure].map((file) => file.replaceAll('\\', '/').split('/').pop())
    notOk(names.includes('external-agents.js'), 'external-acp-proxy.js closure must not include external-agents.js')
    notOk(names.includes('agent-clients.js'), 'external-acp-proxy.js closure must not include agent-clients.js')
    ok(names.includes('external-store-lite.js'), 'closure includes the lightweight store reader')
    ok(names.includes('runtime.js'), 'closure includes the shared proxy runtime')
    ok(closure.size > 3, `closure was actually traversed (${closure.size} modules)`)
    const entrySource = readFileSync(entry, 'utf8')
    notOk(/from\s+['"]\.\/external-agents\.js['"]/.test(entrySource), 'the entry no longer imports external-agents.js')
    notOk(/agent-clients\.js/.test(entrySource), 'the entry source never mentions agent-clients.js')
  }

  // =========================================================================
  // 8. agy-acp-proxy.js close ordering and child.stdin EPIPE safety
  // =========================================================================
  {
    const agyProxy = join(DIST_DIR, 'agy-acp-proxy.js')
    const agyDir = join(ROOT, 'agy')
    mkdirSync(agyDir, { recursive: true })
    const baseEnv = { ...process.env }
    for (const key of Object.values(USAGE_ENV)) delete baseEnv[key]
    delete baseEnv.DSH_HOME

    // 8a. The child writes a prompt response and exits in the same turn.
    const responder = join(agyDir, 'respond-then-exit.mjs')
    writeFileSync(responder, [
      "import { writeSync } from 'node:fs'",
      "import { createInterface } from 'node:readline'",
      "const input = createInterface({ input: process.stdin, crlfDelay: Infinity })",
      'let answered = false',
      "input.on('line', (line) => {",
      '  if (answered) return',
      '  let message',
      '  try { message = JSON.parse(line) } catch { return }',
      "  if (message.method !== 'session/prompt') return",
      '  answered = true',
      "  writeSync(1, JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn', usage: { inputTokens: 42, outputTokens: 8 } } }) + '\\n')",
      '  process.exit(0)',
      '})',
      '',
    ].join('\n'), 'utf8')
    const spool = join(agyDir, 'spool')
    const agyEnv = {
      ...baseEnv,
      DSH_HOME: join(agyDir, 'dsh'),
      [USAGE_ENV.provider]: 'google-ai-plan',
      [USAGE_ENV.ref]: 'GOOGLE_AI_PLAN_SYSTEM',
      [USAGE_ENV.spool]: spool,
    }
    const promptLine = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's', prompt: [{ type: 'text', text: 'hi' }] } })
    const closeResult = runNodeScript([agyProxy, process.execPath, responder], { env: agyEnv, input: `${promptLine}\n` })
    eq(closeResult.status, 0, `proxy relays the responder child and exits 0 (stderr=${closeResult.stderr})`)
    const forwarded = closeResult.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
    eq(forwarded.length, 1, 'proxy relays the prompt response frame')
    eq(forwarded[0].id, 2, 'relayed response keeps its request id')
    const events = drainUsageEvents(spool)
    deep(events.map((event) => event.kind), ['attempt', 'outcome'], 'close-time flush emits attempt + outcome in order')
    eq(events[1].requestId, '2', 'outcome belongs to the answered prompt')
    eq(events[1].completed, true, 'close happens after stdout drain so the answered prompt counts as completed')
    eq(events[1].failure, undefined, 'a prompt response followed by immediate exit is not recorded as a failure')
    eq(events[1].usage?.inputTokens, 42, 'outcome keeps the response usage')
    eq(events[1].usage?.outputTokens, 8, 'outcome keeps the response output tokens')

    // 8b. The child exits before reading stdin; a large forwarded frame hits
    // EPIPE on child.stdin, which must be swallowed instead of crashing.
    const impatient = join(agyDir, 'exit-immediately.mjs')
    writeFileSync(impatient, 'process.exit(0)\n', 'utf8')
    const hugeLine = JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/prompt',
      params: { sessionId: 's', prompt: [{ type: 'text', text: 'x'.repeat(512 * 1024) }] },
    })
    const epipeResult = runNodeScript([agyProxy, process.execPath, impatient], { env: agyEnv, input: `${hugeLine}\n` })
    eq(epipeResult.error, undefined, `large EPIPE probe has no spawn error (${epipeResult.error?.message})`)
    eq(epipeResult.status, 0, `child.stdin EPIPE does not cause an uncaught exception (stderr=${epipeResult.stderr.slice(0, 400)})`)
    notOk(/EPIPE/.test(epipeResult.stderr), 'no EPIPE text is printed to the proxy stderr')
    notOk(/Emitted 'error' event|Unhandled 'error' event|node:events/.test(epipeResult.stderr), 'no unhandled error event is reported')
  }

  // =========================================================================
  // 9. terminateChildTreeAsync kills a real child without blocking
  // =========================================================================
  {
    // 9a. Pure POSIX process-tree walk: collectDescendantPids parses `ps -eo pid=,ppid=`.
    const psTree = [
      '  PID  PPID',
      '  100     1',
      '  200   100',
      '  300   200',
      '  400   200',
      '  500   300',
      '  600     1',
      '  700   600',
      '  800   700',
      '',
    ].join('\n')
    deep(collectDescendantPids(100, psTree), [500, 300, 400, 200], 'collectDescendantPids walks a multi-level tree deepest first')
    deep(collectDescendantPids(200, psTree), [500, 300, 400], 'collectDescendantPids starts at any root and keeps bottom-up order')
    deep(collectDescendantPids(600, psTree), [800, 700], 'collectDescendantPids walks a second unrelated subtree only when it is the root')
    deep(collectDescendantPids(500, psTree), [], 'a leaf has no descendants')
    deep(collectDescendantPids(999, psTree), [], 'an unknown root has no descendants')
    const psMany = ['  11    10', '  12    10', '  13    10', '  14    12', '  15    12'].join('\r\n')
    deep(collectDescendantPids(10, psMany), [11, 14, 15, 12, 13], 'collectDescendantPids keeps every child of a wide tree, each parent after its own children')
    const psMalformed = ['', 'not a row', '  abc   100', '  120', '  121   122   123', '  -5    10', '   0    10', '  130     0', '  140   140', '  141    10', '  141    10', '  '].join('\n')
    deep(collectDescendantPids(10, psMalformed), [141], 'collectDescendantPids ignores malformed, zero, negative, self-parented and duplicate rows')
    const psCycle = ['  20    10', '  30    20', '  10    20', '  40    30'].join('\n')
    deep(collectDescendantPids(10, psCycle), [40, 30, 20], 'collectDescendantPids terminates on a parent cycle without repeating the root')
    deep(collectDescendantPids(0, psTree), [], 'a non-positive root pid collects nothing')
    deep(collectDescendantPids(100, ''), [], 'empty ps output collects nothing')

    const childScript = join(ROOT, 'long-child.mjs')
    writeFileSync(childScript, [
      "process.stdout.write('ready\\n')",
      'setInterval(() => {}, 1000)',
      '',
    ].join('\n'), 'utf8')
    const child = spawn(process.execPath, [childScript], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    await new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error('long-child did not become ready')), 8000)
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('ready')) { clearTimeout(timer); resolvePromise() }
      })
      child.once('error', (error) => { clearTimeout(timer); rejectPromise(error) })
      child.once('exit', () => { clearTimeout(timer); rejectPromise(new Error('long-child exited before termination')) })
    })
    const exitPromise = new Promise((resolvePromise) => {
      if (child.exitCode !== null || child.signalCode !== null) resolvePromise({ code: child.exitCode, signal: child.signalCode })
      else child.once('exit', (code, signal) => resolvePromise({ code, signal }))
    })
    ok(isPidAlive(child.pid), 'the long-running child is alive before termination')
    let timerFired = false
    const startedAt = Date.now()
    const pending = terminateChildTreeAsync(child)
    const callElapsed = Date.now() - startedAt
    ok(pending !== null && typeof pending.then === 'function', 'terminateChildTreeAsync returns a promise')
    const returnedBeforeExit = child.exitCode === null && child.signalCode === null
    ok(returnedBeforeExit, 'terminateChildTreeAsync returns before waiting for the child to exit')
    ok(callElapsed < 1000, `terminateChildTreeAsync returns promptly (${callElapsed}ms, no synchronous wait)`)
    await Promise.all([
      pending,
      new Promise((resolvePromise) => setTimeout(() => { timerFired = true; resolvePromise() }, 10)),
    ])
    ok(timerFired, 'the event loop keeps running timers while the tree is terminated')
    const exit = await Promise.race([exitPromise, sleep(8000).then(() => 'timeout')])
    notOk(exit === 'timeout', 'the child process exits after terminateChildTreeAsync')
    const aliveDeadline = Date.now() + 3000
    while (Date.now() < aliveDeadline && isPidAlive(child.pid)) await sleep(25)
    notOk(isPidAlive(child.pid), `the child pid ${child.pid} is no longer alive`)
    await terminateChildTreeAsync(null)
    await terminateChildTreeAsync(child)
    checks += 2

    // 9b. Parent + grandchild tree: taskkill must run before the direct child is
    // killed so the grandchild pid is included in the tree walk.
    const treeDir = join(ROOT, 'tree')
    mkdirSync(treeDir, { recursive: true })
    const grandchildScript = join(treeDir, 'grandchild.mjs')
    writeFileSync(grandchildScript, 'setInterval(() => {}, 1000)\n', 'utf8')
    const treeParentScript = join(treeDir, 'parent.mjs')
    writeFileSync(treeParentScript, [
      "import { spawn } from 'node:child_process'",
      'const grandchild = spawn(process.execPath, [process.env.GRANDCHILD_SCRIPT], { stdio: \'ignore\', windowsHide: true })',
      "process.stdout.write(JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }) + '\\n')",
      'setInterval(() => {}, 1000)',
      '',
    ].join('\n'), 'utf8')
    const treeParent = spawn(process.execPath, [treeParentScript], {
      env: { ...process.env, GRANDCHILD_SCRIPT: grandchildScript },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let grandchildPid
    await new Promise((resolvePromise, rejectPromise) => {
      let buffered = ''
      const timer = setTimeout(() => rejectPromise(new Error('tree parent did not report its grandchild pid')), 8000)
      treeParent.stdout.on('data', (chunk) => {
        buffered += String(chunk)
        if (!buffered.includes('\n')) return
        clearTimeout(timer)
        try {
          grandchildPid = JSON.parse(buffered.trim().split('\n')[0]).grandchild
          resolvePromise()
        } catch (error) {
          rejectPromise(error)
        }
      })
      treeParent.once('error', (error) => { clearTimeout(timer); rejectPromise(error) })
      treeParent.once('exit', () => { clearTimeout(timer); rejectPromise(new Error('tree parent exited before termination')) })
    })
    ok(isPidAlive(treeParent.pid), `the tree parent pid ${treeParent.pid} is alive before termination`)
    ok(Number.isInteger(grandchildPid) && isPidAlive(grandchildPid), `the grandchild pid ${grandchildPid} is alive before termination`)
    let treeTimerFired = false
    const pendingTree = terminateChildTreeAsync(treeParent)
    ok(pendingTree !== null && typeof pendingTree.then === 'function', 'terminateChildTreeAsync returns a promise for a process tree')
    await Promise.all([
      pendingTree,
      new Promise((resolvePromise) => setTimeout(() => { treeTimerFired = true; resolvePromise() }, 10)),
    ])
    ok(treeTimerFired, 'the event loop keeps running timers while the process tree is terminated')
    const treeDeadline = Date.now() + 5000
    while (Date.now() < treeDeadline && (isPidAlive(treeParent.pid) || isPidAlive(grandchildPid))) await sleep(50)
    notOk(isPidAlive(treeParent.pid), `the tree parent pid ${treeParent.pid} is no longer alive`)
    notOk(isPidAlive(grandchildPid), `the grandchild pid ${grandchildPid} is no longer alive`)
  }

  // =========================================================================
  // 10. account-balancer fallback isolation and multi-process lock rounds
  // =========================================================================
  {
    resetSessionBindings()
    const blockerA = join(ROOT, 'balancer-home-is-a-file-a')
    const blockerB = join(ROOT, 'balancer-home-is-a-file-b')
    writeFileSync(blockerA, 'not a directory', 'utf8')
    writeFileSync(blockerB, 'not a directory', 'utf8')
    const envA = { DSH_HOME: blockerA }
    const envB = { DSH_HOME: blockerB }
    eq(nextBalancedIndex('fallback', 3, envA), 0, 'unwritable home A starts at index 0')
    eq(nextBalancedIndex('fallback', 3, envA), 1, 'unwritable home A rotates in memory')
    eq(nextBalancedIndex('fallback', 3, envB), 0, 'a different state file has its own fallback cursor')
    eq(nextBalancedIndex('other-provider', 3, envA), 0, 'a different provider in home A starts at index 0')
    resetSessionBindings()
    eq(nextBalancedIndex('fallback', 3, envA), 0, 'resetSessionBindings clears the in-memory fallback cursors')
    eq(nextBalancedIndex('fallback', 3, envB), 0, 'resetSessionBindings clears fallback cursors for every state file')

    // Real lock concurrency: 8 processes x 3 rounds, each round must produce
    // every index exactly once and leave no lock/temp residue.
    const home = join(ROOT, 'balancer-lock-home')
    mkdirSync(home, { recursive: true })
    const worker = join(ROOT, 'balancer-worker.mjs')
    writeFileSync(worker, [
      "import { existsSync, writeFileSync } from 'node:fs'",
      'const { nextBalancedIndex } = await import(process.env.BALANCER_URL)',
      "writeFileSync(process.env.READY_DIR + '/' + process.pid + '.ready', '1')",
      'const gate = process.env.GATE',
      'while (!existsSync(gate)) await new Promise((resolvePromise) => setTimeout(resolvePromise, 2))',
      "process.stdout.write(JSON.stringify({ index: nextBalancedIndex('concurrent', 8, process.env) }))",
      '',
    ].join('\n'), 'utf8')
    for (let round = 1; round <= 3; round += 1) {
      const readyDir = join(ROOT, `balancer-ready-${round}`)
      const gate = join(ROOT, `balancer-gate-${round}`)
      mkdirSync(readyDir, { recursive: true })
      const env = {
        ...process.env,
        DSH_HOME: home,
        BALANCER_URL: moduleUrl('../../dist/account-balancer.js'),
      }
      const jobs = Array.from({ length: 8 }, () => spawnNode(worker, env, readyDir, gate))
      const readyDeadline = Date.now() + 10000
      while (readdirSync(readyDir).length < 8 && Date.now() < readyDeadline) await sleep(10)
      eq(readdirSync(readyDir).length, 8, `round ${round}: all 8 workers reached the gate`)
      writeFileSync(gate, 'go', 'utf8')
      const results = await Promise.all(jobs)
      for (const result of results) eq(result.code, 0, `round ${round}: worker exits 0 (stderr=${result.stderr.slice(0, 200)})`)
      const indices = results.map((result) => JSON.parse(result.stdout).index)
      deep([...indices].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7], `round ${round}: every worker receives a distinct index`)
      const state = JSON.parse(readFileSync(balanceStatePath({ DSH_HOME: home }), 'utf8'))
      eq(state.cursors.concurrent, 0, `round ${round}: cursor returns to 0 after 8 serialized calls`)
      eq(readdirSync(home).filter((name) => name.endsWith('.lock') || name.endsWith('.tmp')).length, 0, `round ${round}: no lock or temp residue remains`)
    }

    // A live holder pid with a stale mtime must never be reclaimed: the waiter
    // times out to the in-memory fallback cursor and the lock file stays intact.
    resetSessionBindings()
    const heldHome = join(ROOT, 'balancer-held-home')
    mkdirSync(heldHome, { recursive: true })
    const heldEnv = { DSH_HOME: heldHome }
    const heldStateFile = balanceStatePath(heldEnv)
    const heldLockFile = `${heldStateFile}.lock`
    const heldRaw = JSON.stringify({ pid: process.pid, token: 'live-holder', at: Date.now() - 10000 })
    writeFileSync(heldLockFile, heldRaw, 'utf8')
    const tenSecondsAgo = new Date(Date.now() - 10000)
    utimesSync(heldLockFile, tenSecondsAgo, tenSecondsAgo)
    const heldStartedAt = Date.now()
    const heldIndex = nextBalancedIndex('held', 3, heldEnv)
    const heldElapsed = Date.now() - heldStartedAt
    eq(heldIndex, 0, 'a live lock holder forces the fallback cursor to start at 0')
    ok(heldElapsed >= 4500, `the live lock holder is waited on until the lock timeout (${heldElapsed}ms)`)
    eq(existsSync(heldLockFile), true, 'the lock owned by a live pid is not deleted even with a stale mtime')
    eq(readFileSync(heldLockFile, 'utf8'), heldRaw, 'the live holder lock content is untouched')
    eq(existsSync(heldStateFile), false, 'the timeout fallback does not persist state while the lock is held')
    eq(readdirSync(heldHome).filter((name) => name.endsWith('.tmp')).length, 0, 'the lock timeout leaves no temp files')

    // A dead holder pid is reclaimed right away: rotation succeeds on the first
    // call and leaves no lock file behind.
    resetSessionBindings()
    const deadHome = join(ROOT, 'balancer-dead-home')
    mkdirSync(deadHome, { recursive: true })
    const deadEnv = { DSH_HOME: deadHome }
    const deadStateFile = balanceStatePath(deadEnv)
    const deadLockFile = `${deadStateFile}.lock`
    const shortLived = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { windowsHide: true })
    const deadPid = shortLived.pid
    ok(Number.isInteger(deadPid) && deadPid > 0, 'a short-lived helper process supplied the dead-pid fixture')
    const deadFixtureDeadline = Date.now() + 3000
    while (Date.now() < deadFixtureDeadline && isPidAlive(deadPid)) await sleep(20)
    notOk(isPidAlive(deadPid), `the dead-pid fixture ${deadPid} is no longer alive`)
    writeFileSync(deadLockFile, JSON.stringify({ pid: deadPid, token: 'dead-holder', at: Date.now() }), 'utf8')
    const deadStartedAt = Date.now()
    const deadFirst = nextBalancedIndex('deadlock', 2, deadEnv)
    const deadElapsed = Date.now() - deadStartedAt
    eq(deadFirst, 0, 'a dead-pid lock is reclaimed immediately and starts round-robin at 0')
    ok(deadElapsed < 1500, `the dead-pid lock is reclaimed without waiting for LOCK_WAIT_MS (${deadElapsed}ms)`)
    eq(existsSync(deadLockFile), false, 'the dead-pid lock file is removed after the round')
    eq(nextBalancedIndex('deadlock', 2, deadEnv), 1, 'rotation continues normally after reclaiming the dead-pid lock')
    eq(existsSync(deadLockFile), false, 'no lock residue remains after rotation')
    eq(JSON.parse(readFileSync(deadStateFile, 'utf8')).cursors.deadlock, 0, 'persisted cursor records both rotations')
  }

  // =========================================================================
  // 11. New pure helpers: http-route and external-store-lite
  // =========================================================================
  {
    const response = jsonResponse(201, { ok: true }, { 'x-test': '1' })
    eq(response.status, 201, 'jsonResponse status is forwarded')
    eq(response.headers.get('content-type'), 'application/json; charset=utf-8', 'jsonResponse sets the JSON content type')
    eq(response.headers.get('x-test'), '1', 'jsonResponse merges extra headers')
    deep(await response.json(), { ok: true }, 'jsonResponse serializes the body')
    ok(typeof JSON_HEADERS['content-type'] === 'string', 'JSON_HEADERS exports the JSON content type')

    deep(await readJsonBody(new Request('http://local/x', { method: 'POST', body: '{"a":1}' })), { a: 1 }, 'readJsonBody reads a Fetch Request')
    deep(await readJsonBody(new Request('http://local/x', { method: 'POST' })), {}, 'readJsonBody returns {} for an empty body')
    await assert.rejects(() => readJsonBody(new Request('http://local/x', { method: 'POST', body: 'not json' })), SyntaxError, 'readJsonBody rejects invalid JSON with SyntaxError')
    checks += 1
    await assert.rejects(() => readJsonBody(new Request('http://local/x', { method: 'POST', body: '[1,2]' })), TypeError, 'readJsonBody rejects non-object JSON with TypeError')
    checks += 1
    deep(await readJsonBody({ json: async () => ({ b: 2 }) }), { b: 2 }, 'readJsonBody accepts a json()-only object')
    await assert.rejects(() => readJsonBody({ json: async () => null }), TypeError, 'readJsonBody rejects a null JSON value')
    checks += 1
    const chunks = async function* () { yield Buffer.from('{"c":'); yield '3}' }
    deep(await readJsonBody(chunks()), { c: 3 }, 'readJsonBody accepts an async chunk iterable')
    const emptyChunks = async function* () {}
    deep(await readJsonBody(emptyChunks()), {}, 'readJsonBody returns {} for an empty chunk iterable')

    for (const [providerId, accountId, expected] of [
      ['github-copilot', 'system', 'GITHUB_COPILOT_AGENT_SYSTEM'],
      ['github-copilot', 'work', 'GITHUB_COPILOT_AGENT_WORK'],
      ['codebuddy', '', 'CODEBUDDY_AGENT_SYSTEM'],
      ['factory-droid', 'a-b.c', 'FACTORY_DROID_AGENT_A_B_C'],
    ]) {
      eq(usageRefForExternalAccountLite(providerId, accountId), expected, `lite usage ref ${providerId}/${accountId}`)
      eq(usageRefForExternalAccountLite(providerId, accountId), usageRefForExternalAccount(providerId, accountId), `lite usage ref matches external-agents.js for ${providerId}/${accountId}`)
    }

    const externalHome = join(ROOT, 'external-lite-home')
    mkdirSync(externalHome, { recursive: true })
    writeFileSync(join(externalHome, 'provider-external-agents.json'), JSON.stringify({
      version: 1,
      providers: {
        'github-copilot': {
          active: 'work',
          accounts: [
            { id: 'host', source: 'synced', home: '', usageRef: 'CUSTOM_HOST_REF' },
            { id: 'work', source: 'isolated', home: join(ROOT, 'work-home'), usageRef: 'CUSTOM_WORK_REF' },
          ],
        },
      },
    }), 'utf8')
    const liteEnv = { DSH_HOME: externalHome }
    eq(resolveExternalLeaseAccountId('github-copilot', { balanced: true, accountId: 'selected' }, liteEnv), 'selected', 'balanced selection names the lease account')
    eq(resolveExternalLeaseAccountId('github-copilot', undefined, { ...liteEnv, [USAGE_ENV.ref]: 'CUSTOM_HOST_REF' }), 'host', 'usage ref matches the synced host account')
    eq(resolveExternalLeaseAccountId('github-copilot', undefined, { ...liteEnv, [USAGE_ENV.ref]: 'CUSTOM_WORK_REF' }), 'work', 'usage ref matches the isolated account')
    eq(resolveExternalLeaseAccountId('github-copilot', undefined, liteEnv), 'work', 'no matching ref falls back to the active account')
    eq(resolveExternalLeaseAccountId('unknown-provider', undefined, liteEnv), '', 'an unknown provider has no lease account')
    eq(resolveExternalLeaseAccountId('', undefined, liteEnv), '', 'an empty provider id has no lease account')
    eq(resolveExternalLeaseAccountId('github-copilot', undefined, { DSH_HOME: join(ROOT, 'missing-external-home') }), '', 'a missing store yields an empty lease account')
    const staleExternalHome = join(ROOT, 'external-lite-stale')
    mkdirSync(staleExternalHome, { recursive: true })
    writeFileSync(join(staleExternalHome, 'provider-external-agents.json'), JSON.stringify({
      version: 2,
      providers: { 'github-copilot': { active: 'work', accounts: [{ id: 'work', source: 'isolated', home: join(ROOT, 'work-home') }] } },
    }), 'utf8')
    eq(resolveExternalLeaseAccountId('github-copilot', undefined, { DSH_HOME: staleExternalHome }), '', 'a store with an unknown version is treated as empty')

    // Legacy `{ id: 'system', system: true, label: '系统登录' }` placeholder and
    // non-string ids must normalize exactly like loadExternalAgentStore.
    const legacyHome = join(ROOT, 'external-legacy-home')
    mkdirSync(legacyHome, { recursive: true })
    writeFileSync(join(legacyHome, 'provider-external-agents.json'), JSON.stringify({
      version: 1,
      providers: {
        'github-copilot': {
          active: 'system',
          accounts: [
            { id: 'system', system: true, label: '系统登录' },
            { id: 123, source: 'isolated', home: join(ROOT, 'bogus-account-1') },
            null,
          ],
        },
      },
    }), 'utf8')
    const copilotHome = join(ROOT, 'copilot-auth')
    mkdirSync(copilotHome, { recursive: true })
    writeFileSync(join(copilotHome, 'config.json'), JSON.stringify({ last_logged_in_user: { login: 'tester' } }), 'utf8')
    const legacyEnv = { ...process.env, DSH_HOME: legacyHome, COPILOT_HOME: copilotHome }
    const loadedLegacyStore = loadExternalAgentStore(legacyEnv)
    const legacyAccounts = loadedLegacyStore.providers['github-copilot']?.accounts ?? []
    deep(legacyAccounts.map((account) => account.id), ['host'], 'loadExternalAgentStore normalizes the legacy placeholder and drops invalid ids')
    eq(loadedLegacyStore.providers['github-copilot']?.active, 'host', 'loadExternalAgentStore maps legacy active system to host')
    eq(resolveExternalLeaseAccountId('github-copilot', undefined, legacyEnv), 'host', 'lite reader returns host for the legacy placeholder')
    eq(resolveExternalLeaseAccountId('github-copilot', undefined, legacyEnv), legacyAccounts[0]?.id, 'lite reader returns the same account id as loadExternalAgentStore')
    eq(
      resolveExternalLeaseAccountId('github-copilot', undefined, { ...legacyEnv, [USAGE_ENV.ref]: 'GITHUB_COPILOT_AGENT_SYSTEM' }),
      'host',
      'usageRef matching resolves the normalized host placeholder',
    )
  }

  // =========================================================================
  // 12. runtime.ts onChildLine hook exceptions are contained
  // =========================================================================
  {
    const { PassThrough } = await import('node:stream')
    const { runAcpProxy } = await import(moduleUrl('../../dist/lib/proxy/runtime.js'))
    const hookDir = join(ROOT, 'child-hook')
    mkdirSync(hookDir, { recursive: true })
    const lineChild = join(hookDir, 'line-child.mjs')
    writeFileSync(lineChild, [
      "process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'ping' }) + '\\n')",
      'process.stdin.resume()',
      "process.stdin.on('end', () => process.exit(0))",
      '',
    ].join('\n'), 'utf8')
    const input = new PassThrough()
    const output = new PassThrough()
    const errorStream = new PassThrough()
    let outText = ''
    let errText = ''
    output.on('data', (chunk) => { outText += String(chunk) })
    errorStream.on('data', (chunk) => { errText += String(chunk) })
    const hookChild = runAcpProxy({
      name: 'test-proxy',
      label: 'test',
      argv: [process.execPath, lineChild],
      io: { stdin: input, stdout: output, stderr: errorStream },
      onChildLine: () => { throw new Error('hook exploded') },
    })
    const lineDeadline = Date.now() + 8000
    while (Date.now() < lineDeadline && !outText.includes('"method":"ping"')) await sleep(20)
    ok(outText.includes('"method":"ping"'), 'a throwing onChildLine still forwards the child line')
    ok(errText.includes('child line hook failed: hook exploded'), 'a throwing onChildLine writes the failure to stderr')
    const closed = new Promise((resolvePromise) => hookChild.once('close', (code, signal) => resolvePromise({ code, signal })))
    input.end()
    const outcome = await Promise.race([closed, sleep(5000).then(() => 'timeout')])
    try { hookChild.kill() } catch {}
    ok(outcome !== 'timeout', 'hook child closes after stdin ends instead of hanging the suite')
    eq(outcome.code, 0, 'hook child exits cleanly with code 0')
  }

  // =========================================================================
  // 13. Windows .cmd/.bat spawn helpers: spaces in paths and args stay intact
  // =========================================================================
  {
    const npxWin = 'C:\\Program Files\\nodejs\\npx.cmd'
    const comspec = 'C:\\Windows\\System32\\cmd.exe'

    // Non-win32 platforms never wrap batch-looking names in cmd.exe.
    deep(
      prepareCommandSpawn(npxWin, ['-y', 'pkg'], 'linux', { ComSpec: comspec }),
      { command: npxWin, args: ['-y', 'pkg'], shell: false },
      'non-win32 keeps the direct command with shell:false',
    )
    deep(
      prepareCommandSpawn('C:\\Program Files\\nodejs\\node.exe', ['--version'], 'win32', { ComSpec: comspec }),
      { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['--version'], shell: false },
      'win32 non-batch executables run directly without a shell',
    )

    deep(
      prepareCommandSpawn(npxWin, ['-y', '@scope/pkg', '--note', 'two words'], 'win32', { ComSpec: comspec }),
      {
        command: comspec,
        args: [
          '/d',
          '/s',
          '/c',
          '""C:\\Program Files\\nodejs\\npx.cmd" "-y" "@scope/pkg" "--note" "two words""',
        ],
        shell: false,
        windowsVerbatimArguments: true,
      },
      'win32 batch target uses cmd.exe /d /s /c with outer quotes, explicit shim quoting and shell:false',
    )

    deep(
      prepareCommandSpawn('C:\\tools\\run.CMD', [], 'win32', {}),
      {
        command: 'cmd.exe',
        args: ['/d', '/s', '/c', '""C:\\tools\\run.CMD""'],
        shell: false,
        windowsVerbatimArguments: true,
      },
      'win32 batch detection is case-insensitive and falls back to cmd.exe without ComSpec',
    )
    deep(
      prepareCommandSpawn('C:\\tools\\my tool.Bat', ['one arg'], 'win32', { ComSpec: comspec }),
      {
        command: comspec,
        args: ['/d', '/s', '/c', '""C:\\tools\\my tool.Bat" "one arg""'],
        shell: false,
        windowsVerbatimArguments: true,
      },
      'win32 .Bat targets are quoted like .cmd targets',
    )
    deep(
      prepareCommandSpawn('C:\\tools\\my tool.bat', ['a "quoted" b', 'trail\\', '100% done'], 'win32', { ComSpec: comspec }),
      {
        command: comspec,
        args: [
          '/d',
          '/s',
          '/c',
          '""C:\\tools\\my tool.bat" "a ""quoted"" b" "trail\\\\" "100%%cd:~,% done""',
        ],
        shell: false,
        windowsVerbatimArguments: true,
      },
      'embedded quotes are doubled and trailing backslashes / percent signs are escaped for cmd.exe',
    )
    assert.throws(
      () => prepareCommandSpawn('C:\\tools\\x.cmd', ['bad\narg'], 'win32', { ComSpec: comspec }),
      TypeError,
      'cmd.exe targets reject line breaks in arguments',
    )
    checks += 1
    assert.throws(
      () => prepareCommandSpawn('C:\\tools\\bad\r.cmd', [], 'win32', { ComSpec: comspec }),
      TypeError,
      'cmd.exe targets reject line breaks in the command path',
    )
    checks += 1

    // resolveWindowsNpxCli: sibling npm CLI next to npx.cmd wins, case-insensitive.
    const npxShimDir = join(ROOT, 'npx shim with space')
    const npxShimCli = join(npxShimDir, 'node_modules', 'npm', 'bin', 'npx-cli.js')
    mkdirSync(join(npxShimDir, 'node_modules', 'npm', 'bin'), { recursive: true })
    writeFileSync(npxShimCli, [
      "process.stdout.write(JSON.stringify(process.argv.slice(2)))",
      '',
    ].join('\n'), 'utf8')
    const fakeNpxCmd = join(npxShimDir, 'npx.cmd')
    writeFileSync(fakeNpxCmd, '@echo off\r\n', 'utf8')
    const fakeNodeExe = join(npxShimDir, 'node.exe')
    deep(
      resolveWindowsNpxCli(fakeNpxCmd, fakeNodeExe),
      { command: fakeNodeExe, argsPrefix: [npxShimCli] },
      'resolveWindowsNpxCli resolves the sibling node_modules/npm/bin/npx-cli.js to node.exe',
    )
    deep(
      resolveWindowsNpxCli(join(npxShimDir, 'NPX.BAT'), fakeNodeExe),
      { command: fakeNodeExe, argsPrefix: [npxShimCli] },
      'resolveWindowsNpxCli matches npx.cmd / npx.bat case-insensitively',
    )
    eq(
      resolveWindowsNpxCli(join(npxShimDir, 'npm.cmd'), fakeNodeExe),
      undefined,
      'resolveWindowsNpxCli ignores non-npx shims',
    )
    eq(resolveWindowsNpxCli(join(npxShimDir, 'npx'), fakeNodeExe), undefined, 'resolveWindowsNpxCli requires a .cmd/.bat shim')
    eq(resolveWindowsNpxCli(join(npxShimDir, 'npx.exe'), fakeNodeExe), undefined, 'resolveWindowsNpxCli ignores native npx.exe')

    // No sibling next to the shim: fall back to the Node install's own npm CLI.
    const bareShimDir = join(ROOT, 'npx shim without npm')
    mkdirSync(bareShimDir, { recursive: true })
    const bareShim = join(bareShimDir, 'npx.cmd')
    const nodeInstallDir = join(ROOT, 'node install with space')
    const nodeInstallCli = join(nodeInstallDir, 'node_modules', 'npm', 'bin', 'npx-cli.js')
    mkdirSync(join(nodeInstallDir, 'node_modules', 'npm', 'bin'), { recursive: true })
    writeFileSync(nodeInstallCli, '// node bundled npm cli\n', 'utf8')
    const nodeInstallExe = join(nodeInstallDir, 'node.exe')
    deep(
      resolveWindowsNpxCli(bareShim, nodeInstallExe),
      { command: nodeInstallExe, argsPrefix: [nodeInstallCli] },
      'resolveWindowsNpxCli falls back to the running Node binary sibling npm CLI',
    )
    eq(
      resolveWindowsNpxCli(join(ROOT, 'nowhere', 'npx.cmd'), join(ROOT, 'nowhere', 'node.exe')),
      undefined,
      'resolveWindowsNpxCli returns undefined when neither sibling npm CLI exists',
    )

    // Resolved invocation runs through Node directly with shell:false.
    const resolvedForRun = resolveWindowsNpxCli(fakeNpxCmd, process.execPath)
    ok(resolvedForRun !== undefined, 'resolveWindowsNpxCli resolves a runnable Node entry')
    const nodePlan = prepareCommandSpawn(resolvedForRun.command, [...resolvedForRun.argsPrefix, '-y', 'pkg with space'], 'win32', { ComSpec: comspec })
    eq(nodePlan.command, process.execPath, 'resolved npx command is the Node executable')
    eq(nodePlan.shell, false, 'resolved npx invocation never enables a shell')
    eq(nodePlan.windowsVerbatimArguments, undefined, 'resolved npx invocation is not routed through cmd.exe')
    deep(nodePlan.args.slice(0, 1), [npxShimCli], 'resolved npx invocation passes npx-cli.js as argv[1]')
    const nodeRun = spawnSync(nodePlan.command, nodePlan.args, {
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
      shell: nodePlan.shell,
    })
    eq(nodeRun.status, 0, `resolved npx-cli.js runs through node; stderr=${nodeRun.stderr}`)
    deep(JSON.parse(nodeRun.stdout), ['-y', 'pkg with space'], 'resolved npx-cli.js receives arguments with spaces intact')

    if (process.platform === 'win32') {
      // Real cmd.exe: a .cmd file inside a directory whose name contains a
      // space must spawn through prepareCommandSpawn and echo every argument
      // back unchanged, including spaces, quotes, trailing backslashes, %,
      // ampersands and pipes.
      const spacedDir = join(ROOT, 'dir with space')
      mkdirSync(spacedDir, { recursive: true })
      const printerPath = join(spacedDir, 'print argv.mjs')
      writeFileSync(printerPath, "process.stdout.write(JSON.stringify(process.argv.slice(2)))\n", 'utf8')
      const batchPath = join(spacedDir, 'echo test.cmd')
      writeFileSync(batchPath, `@echo off\r\n"${process.execPath}" "${printerPath}" %*\r\n`, 'utf8')
      const args = [
        'hello world',
        '--flag=two words',
        'C:\\Program Files\\nodejs\\npx.cmd',
        'trailing\\',
        '100% done',
        'a&b|c',
        'quoted "inner" value',
      ]
      const plan = prepareCommandSpawn(batchPath, args, 'win32', process.env)
      eq(plan.shell, false, 'real .cmd spawn does not use Node shell:true (no DEP0190 / unquoted path)')
      eq(plan.windowsVerbatimArguments, true, 'real .cmd spawn passes the pre-quoted command line verbatim')
      eq(plan.args.slice(0, 3).join(' '), '/d /s /c', 'real .cmd spawn uses cmd.exe /d /s /c')
      const spawned = spawnSync(plan.command, plan.args, {
        encoding: 'utf8',
        timeout: 20000,
        windowsHide: true,
        shell: plan.shell,
        windowsVerbatimArguments: plan.windowsVerbatimArguments,
      })
      eq(spawned.status, 0, `real .cmd in a directory with spaces exits 0; stderr=${spawned.stderr}`)
      deep(JSON.parse(spawned.stdout), args, 'real .cmd receives spaced and quoted arguments verbatim')

      // runtime.ts allowWindowsCmdShell uses the same quoted cmd.exe handoff,
      // so a proxy backed by an npm .cmd shim in a spaced directory starts.
      const { PassThrough } = await import('node:stream')
      const { runAcpProxy } = await import(moduleUrl('../../dist/lib/proxy/runtime.js'))
      const runtimeDir = join(ROOT, 'runtime dir with space')
      mkdirSync(runtimeDir, { recursive: true })
      const runtimeChild = join(runtimeDir, 'acp child.mjs')
      writeFileSync(runtimeChild, [
        "process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'ready', params: { argv: process.argv.slice(2) } }) + '\\n')",
        'process.stdin.resume()',
        "process.stdin.on('end', () => process.exit(0))",
        '',
      ].join('\n'), 'utf8')
      const runtimeBatch = join(runtimeDir, 'acp proxy.cmd')
      writeFileSync(runtimeBatch, `@echo off\r\n"${process.execPath}" "${runtimeChild}" %*\r\n`, 'utf8')
      const runtimeInput = new PassThrough()
      const runtimeOutput = new PassThrough()
      const runtimeError = new PassThrough()
      let runtimeOut = ''
      let runtimeErr = ''
      runtimeOutput.on('data', (chunk) => { runtimeOut += String(chunk) })
      runtimeError.on('data', (chunk) => { runtimeErr += String(chunk) })
      const runtimeChildProcess = runAcpProxy({
        name: 'cmd-proxy-test',
        label: 'cmd proxy test',
        argv: [runtimeBatch, 'arg with space'],
        io: { stdin: runtimeInput, stdout: runtimeOutput, stderr: runtimeError },
        allowWindowsCmdShell: true,
      })
      const runtimeDeadline = Date.now() + 8000
      while (Date.now() < runtimeDeadline && !runtimeOut.includes('"method":"ready"') && runtimeChildProcess.exitCode === null) await sleep(20)
      ok(runtimeOut.includes('"method":"ready"'), `allowWindowsCmdShell starts a .cmd shim in a spaced directory; out=${runtimeOut.slice(0, 200)} err=${runtimeErr.slice(0, 200)}`)
      ok(runtimeOut.includes('"arg with space"'), 'allowWindowsCmdShell preserves spaced arguments for the .cmd child')
      const runtimeClosed = new Promise((resolvePromise) => runtimeChildProcess.once('close', () => resolvePromise('closed')))
      runtimeInput.end()
      const runtimeOutcome = await Promise.race([runtimeClosed, sleep(5000).then(() => 'timeout')])
      try { runtimeChildProcess.kill() } catch {}
      ok(runtimeOutcome !== 'timeout', 'allowWindowsCmdShell child exits after stdin ends instead of hanging')
    }
  }

  console.log(`core-and-spool: ${checks} checks passed`)
  console.log('CORE AND SPOOL OK')
} finally {
  restoreProcessEnv()
  try { rmSync(ROOT, { recursive: true, force: true }) } catch {}
}
