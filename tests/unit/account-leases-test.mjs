// Account lease / in-flight protections regression suite.
// Run: node scratch/account-leases-test.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  acquireAccountLease,
  checkAccountInUse,
  decrementInFlight,
  getInFlightCount,
  incrementInFlight,
  isPidAlive,
  leaseDir,
  listActiveAccountLeases,
} from '../../dist/account-leases.js'
import { registerGoogleAgent } from '../../dist/google-agent.js'
import { apply as applyGrokAgent } from '../../dist/grok-agent.js'
import {
  defaultExternalAgentStore,
  loadExternalAgentStore,
  registerExternalAgents,
  saveExternalAgentStore,
} from '../../dist/external-agents.js'
import { apply as applyProviderHub, Config as HubConfig } from '../../dist/index.js'
import { USAGE_ENV } from '../../dist/usage-spool.js'

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-account-leases-test-'))
const originalEnv = new Map(['HOME', 'USERPROFILE', 'DSH_HOME', 'FAKE_AGY_NODE', 'FAKE_AGY_SCRIPT', 'DSH_PROVIDER_HUB_NO_BROWSER'].map((key) => [key, process.env[key]]))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
let assertionCount = 0
const eq = (actual, expected, message) => {
  assertionCount += 1
  assert.equal(actual, expected, message)
}
const same = (actual, expected, message) => {
  assertionCount += 1
  assert.deepEqual(actual, expected, message)
}
const ok = (value, message) => {
  assertionCount += 1
  assert.ok(value, message)
}
const includes = (text, fragment, message) => {
  assertionCount += 1
  assert.ok(String(text).includes(fragment), `${message} (got: ${String(text).slice(0, 300)})`)
}
const until = async (predicate, timeoutMs = 5000, message = 'condition') => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return true
    } catch {}
    await sleep(30)
  }
  let last = false
  try { last = Boolean(await predicate()) } catch {}
  if (!last) throw new Error(`timed out waiting for ${message}`)
  return true
}
const mkdir = (base, ...parts) => {
  const dir = join(base, ...parts)
  mkdirSync(dir, { recursive: true })
  return dir
}
const writeJson = (file, value) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const activeChildren = new Set()
const cleanProxyEnv = (extra = {}) => {
  const env = { ...process.env, ...extra }
  for (const key of Object.values(USAGE_ENV)) if (!Object.hasOwn(extra, key)) delete env[key]
  return env
}
const waitChildClose = (child, timeoutMs = 6000) => new Promise((resolve, reject) => {
  if (child.exitCode !== null) { resolve({ code: child.exitCode, signal: child.signalCode }); return }
  const timer = setTimeout(() => reject(new Error(`child ${child.pid} did not close in ${timeoutMs}ms`)), timeoutMs)
  child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal }) })
})
const spawnProxy = async ({ proxyPath, env, providerId, expectedAccountId, label }) => {
  const child = spawn(process.execPath, [proxyPath, process.execPath, HOLD_SCRIPT], {
    cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  })
  activeChildren.add(child)
  let stderr = ''
  child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
  let stdout = ''
  child.stdout?.on('data', (chunk) => { stdout += String(chunk) })
  let exited = null
  child.once('exit', (code, signal) => { exited = { code, signal } })
  let leases = { count: 0, entries: [] }
  let ready = false
  const deadline = Date.now() + 6000
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`${label}: proxy exited early ${JSON.stringify(exited)} stderr=${stderr.slice(0, 500)}`)
    leases = listActiveAccountLeases({ providerId, accountId: expectedAccountId, env })
    // The lease file appears before the proxy finishes wiring its signal
    // handlers. The child's HOLD_READY line only reaches us through the
    // proxy's stdout forwarder, so waiting for both proves the proxy is in
    // its event loop before the caller ends stdin or sends SIGTERM.
    ready = stdout.includes('HOLD_READY')
    if (leases.count === 1 && ready) break
    await sleep(40)
  }
  eq(leases.count, 1, `${label}: proxy run leaves one active lease for ${providerId}/${expectedAccountId} (stderr=${stderr.slice(0, 300)})`)
  ok(ready, `${label}: proxy forwarded HOLD_READY from the child after startup (stdout=${JSON.stringify(stdout.slice(0, 300))} stderr=${JSON.stringify(stderr.slice(0, 300))})`)
  eq(leases.entries[0]?.accountId, expectedAccountId, `${label}: lease names selected account ${expectedAccountId}`)
  eq(leases.entries[0]?.providerId, providerId, `${label}: lease names provider ${providerId}`)
  eq(leases.entries[0]?.pid, child.pid, `${label}: lease pid equals proxy pid ${child.pid}`)
  ok(existsSync(leaseDir(env)), `${label}: provider-active-leases directory exists while proxy runs`)
  const usage = checkAccountInUse({ providerId, accountId: expectedAccountId, env })
  eq(usage.inUse, true, `${label}: checkAccountInUse is true while proxy runs`)
  eq(usage.count, 1, `${label}: active proxy contributes one lease`)
  eq(usage.leaseCount, 1, `${label}: active proxy leaseCount=1`)
  return { child, exited, providerId, expectedAccountId, env, label }
}

let HOLD_SCRIPT
const childCleanup = async (record, mode) => {
  const { child, env, providerId, expectedAccountId, label } = record
  if (mode === 'normal') {
    child.stdin.end()
  } else {
    child.kill('SIGTERM')
  }
  const closed = await waitChildClose(child)
  activeChildren.delete(child)
  if (mode === 'normal') eq(closed.code, 0, `${label}: proxy exits 0 after stdin end (signal=${closed.signal})`)
  else if (process.platform !== 'win32') eq(closed.code, 143, `${label}: SIGTERM handler exits 143`)
  if (process.platform !== 'win32' && mode === 'sigterm') {
    await until(() => !existsSync(leaseDir(env)), 2000, `${label}: lease dir removed by SIGTERM handler`)
  } else if (mode === 'normal') {
    await until(() => !existsSync(leaseDir(env)), 2500, `${label}: lease dir removed after normal exit`)
  }
  const result = listActiveAccountLeases({ providerId, env })
  eq(result.count, 0, `${label}: no active leases remain after ${mode} exit`)
  eq(existsSync(leaseDir(env)), false, `${label}: provider-active-leases directory is cleared after ${mode} exit`)
  eq(checkAccountInUse({ providerId, accountId: expectedAccountId, env }).inUse, false, `${label}: checkAccountInUse is false after ${mode} exit`)
}

try {
  // =========================================================================
  // 1. Lease primitives, dead/corrupt cleanup and in-flight counters
  // =========================================================================
  HOLD_SCRIPT = join(ROOT, 'hold-cli.mjs')
  writeFileSync(HOLD_SCRIPT, [
    "process.stdout.write('HOLD_READY\\n')",
    'process.stdin.resume()',
    "process.stdin.on('end', () => process.exit(0))",
    "process.stdin.on('close', () => process.exit(0))",
    'const keep = setInterval(() => {}, 1000)',
    'setTimeout(() => { clearInterval(keep); process.exit(0) }, 20000).unref()',
    '',
  ].join('\n'), 'utf8')

  ok(isPidAlive(process.pid), 'isPidAlive(process.pid) is true')
  const exitedChild = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { windowsHide: true })
  ok(typeof exitedChild.pid === 'number' && exitedChild.pid > 0, 'spawned a child to obtain a dead PID')
  ok(!isPidAlive(exitedChild.pid), `isPidAlive(${exitedChild.pid}) is false for an exited process`)
  for (const bad of [0, -1, 1.5, '123', null, undefined, Number.NaN]) ok(!isPidAlive(bad), `isPidAlive(${String(bad)}) is false`)

  const unitEnv = { DSH_HOME: join(ROOT, 'unit-dsh') }
  const unitDir = leaseDir(unitEnv)
  eq(unitDir, join(unitEnv.DSH_HOME, 'provider-active-leases'), 'leaseDir uses DSH_HOME/provider-active-leases')
  const leaseA = acquireAccountLease({ providerId: 'unit-provider', accountId: 'acct-a', env: unitEnv })
  ok(leaseA.file.length > 0 && existsSync(leaseA.file), 'acquireAccountLease writes a lease file')
  includes(leaseA.file, 'unit-provider--acct-a--', 'lease filename contains provider and account')
  let listed = listActiveAccountLeases({ providerId: 'unit-provider', env: unitEnv })
  eq(listed.count, 1, 'listActiveAccountLeases finds one live lease')
  eq(listed.entries[0].providerId, 'unit-provider', 'lease entry providerId')
  eq(listed.entries[0].accountId, 'acct-a', 'lease entry accountId')
  eq(listed.entries[0].pid, process.pid, 'lease entry pid is the current live process')
  same(listed.pids, [process.pid], 'lease list returns pids')
  eq(listActiveAccountLeases({ providerId: 'unit-provider', accountId: 'acct-a', env: unitEnv }).count, 1, 'accountId filter matches')
  eq(listActiveAccountLeases({ providerId: 'unit-provider', accountId: 'acct-other', env: unitEnv }).count, 0, 'accountId filter excludes other account')
  const leaseB = acquireAccountLease({ providerId: 'unit-provider', accountId: 'acct-b', env: unitEnv })
  eq(listActiveAccountLeases({ providerId: 'unit-provider', env: unitEnv }).count, 2, 'two live leases counted for provider')
  eq(listActiveAccountLeases({ providerId: 'unit-other', env: unitEnv }).count, 0, 'other provider count is zero')
  let check = checkAccountInUse({ providerId: 'unit-provider', accountId: 'acct-a', env: unitEnv })
  eq(check.inUse, true, 'active lease hits checkAccountInUse.inUse=true')
  eq(check.count, 1, 'active lease hits checkAccountInUse.count=1')
  eq(check.leaseCount, 1, 'checkAccountInUse.leaseCount=1')
  eq(check.inFlightCount, 0, 'checkAccountInUse.inFlightCount=0')
  same(check.pids, [process.pid], 'checkAccountInUse.pids contains the active pid')
  includes(check.message, '1 个运行中进程/请求', 'checkAccountInUse message explains the count')
  eq(checkAccountInUse({ providerId: 'unit-provider', accountId: 'acct-b', env: unitEnv }).count, 1, 'second account independently in use')
  leaseA.release()
  ok(existsSync(unitDir), 'lease directory is retained while another lease exists')
  ok(!existsSync(leaseA.file), 'released lease file is removed')
  listed = listActiveAccountLeases({ providerId: 'unit-provider', env: unitEnv })
  eq(listed.count, 1, 'one lease remains after releasing the first')
  eq(listed.entries[0].accountId, 'acct-b', 'remaining lease is acct-b')
  leaseA.release()
  eq(listActiveAccountLeases({ providerId: 'unit-provider', env: unitEnv }).count, 1, 'double release is idempotent')
  leaseB.release()
  eq(existsSync(unitDir), false, 'lease directory is removed when the last lease is released')
  eq(listActiveAccountLeases({ providerId: 'unit-provider', env: unitEnv }).count, 0, 'zero active leases after last release')
  ok(!existsSync(leaseA.file) && !existsSync(leaseB.file), 'released lease files stay absent')

  // Dead PID and corrupt JSON lease cleanup must not block deletion.
  mkdirSync(unitDir, { recursive: true })
  const deadFile = join(unitDir, `unit-provider--dead--${exitedChild.pid}-deadbeef.json`)
  const brokenFile = join(unitDir, 'broken.json')
  writeFileSync(deadFile, JSON.stringify({ providerId: 'unit-provider', accountId: 'dead', pid: exitedChild.pid, startedAt: Date.now() }), 'utf8')
  writeFileSync(brokenFile, '{"providerId": "unit-provider", "pid":', 'utf8')
  check = checkAccountInUse({ providerId: 'unit-provider', accountId: 'dead', env: unitEnv })
  eq(check.inUse, false, 'dead PID and corrupt JSON leases do not block account removal')
  eq(check.count, 0, 'dead/corrupt leases count as zero')
  ok(!existsSync(deadFile), 'dead PID lease file is removed during scan')
  ok(!existsSync(brokenFile), 'corrupt JSON lease file is removed during scan')
  eq(existsSync(unitDir), false, 'empty lease directory is removed after dead/corrupt cleanup')
  mkdirSync(unitDir, { recursive: true })
  writeFileSync(join(unitDir, 'null.json'), 'null', 'utf8')
  writeFileSync(join(unitDir, 'array.json'), '[]', 'utf8')
  const invalidScan = listActiveAccountLeases({ providerId: 'unit-provider', env: unitEnv })
  eq(invalidScan.count, 0, 'null/array JSON leases are ignored as corrupt')
  eq(existsSync(unitDir), false, 'directory removed after null/array leases are cleaned')

  // In-flight counters are per provider/account and aggregate over the provider.
  const inflightProvider = 'unit-inflight'
  eq(getInFlightCount(inflightProvider), 0, 'in-flight count starts at 0')
  eq(incrementInFlight(inflightProvider, 'acct-a'), 1, 'first incrementInFlight returns 1')
  eq(incrementInFlight(inflightProvider, 'acct-a'), 2, 'second incrementInFlight returns 2')
  eq(incrementInFlight(inflightProvider, 'acct-b'), 1, 'other account starts at 1')
  eq(getInFlightCount(inflightProvider, 'acct-a'), 2, 'getInFlightCount per account returns 2')
  eq(getInFlightCount(inflightProvider, 'acct-b'), 1, 'getInFlightCount per account returns 1')
  eq(getInFlightCount(inflightProvider), 3, 'getInFlightCount without account aggregates to 3')
  eq(getInFlightCount(inflightProvider, ''), 3, 'empty account key aggregates to provider total')
  check = checkAccountInUse({ providerId: inflightProvider, accountId: 'acct-a', env: unitEnv })
  eq(check.inUse, true, 'in-flight request makes account in use')
  eq(check.count, 2, 'in-flight count participates in count')
  eq(check.inFlightCount, 2, 'inFlightCount reports 2')
  eq(check.leaseCount, 0, 'in-flight-only check has leaseCount=0')
  eq(checkAccountInUse({ providerId: inflightProvider, accountId: '', env: unitEnv }).count, 3, 'provider-wide check sums in-flight requests')
  eq(decrementInFlight(inflightProvider, 'acct-a'), 1, 'decrementInFlight returns remaining 1')
  eq(decrementInFlight(inflightProvider, 'acct-a'), 0, 'decrementInFlight to zero')
  eq(getInFlightCount(inflightProvider, 'acct-a'), 0, 'account count is 0 after decrements')
  eq(getInFlightCount(inflightProvider), 1, 'provider total still counts acct-b')
  eq(decrementInFlight(inflightProvider, 'acct-b'), 0, 'decrement other account to zero')
  eq(decrementInFlight(inflightProvider, 'acct-b'), 0, 'extra decrement stays 0')
  eq(getInFlightCount(inflightProvider), 0, 'provider aggregate returns 0')
  eq(incrementInFlight('', 'x'), 0, 'empty provider does not create in-flight state')
  eq(getInFlightCount(''), 0, 'empty provider count stays 0')
  eq(checkAccountInUse({ providerId: inflightProvider, accountId: 'acct-a', env: unitEnv }).inUse, false, 'account is not in use after all in-flight requests finish')

  // =========================================================================
  // 2. Real ACP proxy process lifecycles (normal active + balanced selection)
  // =========================================================================
  const AGY_PROXY = fileURLToPath(new URL('../../dist/agy-acp-proxy.js', import.meta.url))
  const GROK_PROXY = fileURLToPath(new URL('../../dist/grok-acp-proxy.js', import.meta.url))
  const EXTERNAL_PROXY = fileURLToPath(new URL('../../dist/external-acp-proxy.js', import.meta.url))

  // 2a. agy-acp-proxy.js
  const agyBase = mkdir(ROOT, 'proxy-agy')
  const agyOne = mkdir(agyBase, 'acct-one')
  const agyTwo = mkdir(agyBase, 'acct-two')
  const agyHome = mkdir(agyBase, 'dsh')
  writeJson(join(agyHome, 'provider-google-accounts.json'), {
    version: 1, loadBalance: false, active: 'g-two',
    accounts: [
      { id: 'g-one', dir: agyOne, source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_G_ONE' },
      { id: 'g-two', dir: agyTwo, source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_G_TWO' },
    ],
  })
  const agyEnv = cleanProxyEnv({ DSH_HOME: agyHome })
  let record = await spawnProxy({ proxyPath: AGY_PROXY, env: agyEnv, providerId: 'google-ai-plan', expectedAccountId: 'g-two', label: 'agy normal active account' })
  await childCleanup(record, 'normal')
  writeJson(join(agyHome, 'provider-google-accounts.json'), {
    version: 1, loadBalance: true, active: 'g-two',
    accounts: [
      { id: 'g-one', dir: agyOne, source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_G_ONE' },
      { id: 'g-two', dir: agyTwo, source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_G_TWO' },
    ],
  })
  rmSync(join(agyHome, 'provider-load-balance.json'), { force: true })
  record = await spawnProxy({ proxyPath: AGY_PROXY, env: agyEnv, providerId: 'google-ai-plan', expectedAccountId: 'g-one', label: 'agy balanced selected account' })
  await childCleanup(record, 'sigterm')

  // 2b. grok-acp-proxy.js
  const grokBase = mkdir(ROOT, 'proxy-grok')
  const grokOne = mkdir(grokBase, 'acct-one')
  const grokTwo = mkdir(grokBase, 'acct-two')
  writeFileSync(join(grokOne, 'auth.json'), '{"token":"one"}\n', 'utf8')
  writeFileSync(join(grokTwo, 'auth.json'), '{"token":"two"}\n', 'utf8')
  const grokHome = mkdir(grokBase, 'dsh')
  const writeGrokStore = (loadBalance) => writeJson(join(grokHome, 'provider-agent-accounts.json'), {
    version: 1, loadBalance,
    accounts: [
      { id: 'grok-one', label: 'One', home: grokOne, active: false, usageRef: 'GROK_BUILD_OAUTH_ONE' },
      { id: 'grok-two', label: 'Two', home: grokTwo, active: true, usageRef: 'GROK_BUILD_OAUTH_TWO' },
    ],
  })
  writeGrokStore(false)
  const grokEnv = cleanProxyEnv({ DSH_HOME: grokHome, GROK_HOME: grokTwo })
  record = await spawnProxy({ proxyPath: GROK_PROXY, env: grokEnv, providerId: 'grok-build', expectedAccountId: 'grok-two', label: 'grok normal active account' })
  await childCleanup(record, 'normal')
  writeGrokStore(true)
  rmSync(join(grokHome, 'provider-load-balance.json'), { force: true })
  record = await spawnProxy({ proxyPath: GROK_PROXY, env: grokEnv, providerId: 'grok-build', expectedAccountId: 'grok-one', label: 'grok balanced selected account' })
  await childCleanup(record, 'sigterm')

  // 2c. external-acp-proxy.js (CodeBuddy)
  const externalBase = mkdir(ROOT, 'proxy-external')
  const cbOne = mkdir(externalBase, 'cb-one')
  const cbTwo = mkdir(externalBase, 'cb-two')
  const authPath = (home, targetPlatform) => {
    if (targetPlatform === 'win32') return join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    if (targetPlatform === 'darwin') return join(home, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    return join(home, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  }
  for (const home of [cbOne, cbTwo]) {
    for (const targetPlatform of new Set([process.platform, 'win32'])) {
      const dir = authPath(home, targetPlatform)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'Tencent-Cloud.coding-copilot.info'), 'session\n', 'utf8')
    }
  }
  const externalHome = mkdir(externalBase, 'dsh')
  const writeExternalProxyStore = (loadBalance) => writeJson(join(externalHome, 'provider-external-agents.json'), {
    version: 1,
    providers: {
      codebuddy: {
        enabled: true, loadBalance, active: 'cb-two',
        accounts: [
          { id: 'cb-one', label: 'One', source: 'isolated', system: false, home: cbOne, usageRef: 'CODEBUDDY_AGENT_CB_ONE' },
          { id: 'cb-two', label: 'Two', source: 'isolated', system: false, home: cbTwo, usageRef: 'CODEBUDDY_AGENT_CB_TWO' },
        ],
      },
    },
  })
  writeExternalProxyStore(false)
  const externalEnv = cleanProxyEnv({
    DSH_HOME: externalHome,
    CODEBUDDY_CONFIG_DIR: cbTwo,
    HOME: cbTwo,
    USERPROFILE: cbTwo,
    ...(process.platform === 'win32'
      ? { LOCALAPPDATA: join(cbTwo, 'AppData', 'Local'), APPDATA: join(cbTwo, 'AppData', 'Roaming') }
      : {}),
    [USAGE_ENV.provider]: 'codebuddy',
  })
  record = await spawnProxy({ proxyPath: EXTERNAL_PROXY, env: externalEnv, providerId: 'codebuddy', expectedAccountId: 'cb-two', label: 'external normal active account' })
  await childCleanup(record, 'normal')
  writeExternalProxyStore(true)
  rmSync(join(externalHome, 'provider-load-balance.json'), { force: true })
  record = await spawnProxy({ proxyPath: EXTERNAL_PROXY, env: externalEnv, providerId: 'codebuddy', expectedAccountId: 'cb-one', label: 'external balanced selected account' })
  await childCleanup(record, 'sigterm')

  // =========================================================================
  // 3. HTTP 409 ACCOUNT_IN_USE hard blocks (Antigravity, Grok, external, model)
  // =========================================================================
  // Compile a temporary .exe wrapper around a Node script for agy child processes.
  const agyFixtureRoot = mkdir(ROOT, 'agy-fixture')
  const agyWrapper = join(agyFixtureRoot, process.platform === 'win32' ? 'fake-agy.exe' : 'fake-agy')
  if (process.platform === 'win32') {
    const csc = [
      'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
      'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
    ].find(existsSync)
    ok(csc !== undefined, 'C# compiler is available for temporary fake-agy wrapper')
    spawnSync(csc, ['/nologo', '/target:exe', `/out:${agyWrapper}`, fileURLToPath(new URL('../helpers/fixtures/fake-agy.cs', import.meta.url))], { stdio: 'pipe', windowsHide: true })
  } else {
    writeFileSync(agyWrapper, `#!/bin/sh\nexec "${process.execPath}" "$FAKE_AGY_SCRIPT" "$@"\n`, { mode: 0o755 })
  }
  const agySlowScript = join(agyFixtureRoot, 'slow-agy.mjs')
  const agyStarted = join(agyFixtureRoot, 'agy-print-started.txt')
  const agyRelease = join(agyFixtureRoot, 'agy-print-release.txt')
  writeFileSync(agySlowScript, [
    "import { existsSync, writeFileSync } from 'node:fs'",
    'const args = process.argv.slice(2)',
    "if (args[0] === 'login' && args[1] === '--status') { console.log('Not signed in'); process.exit(1) }",
    `if (args.includes('--print')) { writeFileSync(${JSON.stringify(agyStarted)}, '1'); while (!existsSync(${JSON.stringify(agyRelease)})) await new Promise((r) => setTimeout(r, 25)); console.log(JSON.stringify({ status: 'SUCCESS', response: 'LEASE_AGY_OK', usage: { input_tokens: 3, output_tokens: 2 } })); process.exit(0) }`,
    "console.error('unsupported slow-agy command'); process.exit(4)",
    '',
  ].join('\n'), 'utf8')

  // 3a. Antigravity: active lease and GoogleAiPlanProvider in-flight each return 409.
  const antBase = mkdir(ROOT, 'antigravity-409')
  const antHome = mkdir(antBase, 'home')
  const antDsh = mkdir(antBase, 'dsh')
  process.env.HOME = antHome
  process.env.USERPROFILE = antHome
  process.env.DSH_HOME = antDsh
  process.env.FAKE_AGY_NODE = process.execPath
  process.env.FAKE_AGY_SCRIPT = agySlowScript
  process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'
  const antRoot = join(antHome, '.dsh-provider-google-accounts')
  const antStorePath = join(antDsh, 'provider-agents.json')
  const antRoutes = new Map()
  const antProviders = new Map()
  const antDisposers = []
  const antEditor = {
    value: { agents: { grok: { name: 'kept' } } },
    entries() { return [{ options: { id: 'dsh-acp-adapter', config: this.value } }] },
    async edit(entry, change) { const next = change(this.value); if (next !== this.value) { this.value = next; entry.options.config = next; this.entries()[0].options.config = next } },
  }
  registerGoogleAgent({
    get(name) { return name === 'configEditor' ? antEditor : undefined },
    subagents: { registerProvider(provider) { antProviders.set(provider.name, provider) } },
    inject(_deps, callback) {
      callback({
        effect(fn) { const dispose = fn(); if (typeof dispose === 'function') antDisposers.push(dispose); return () => {} },
        connection: { fetch: { register(route) { antRoutes.set(route.path, route); return () => {} } } },
      })
    },
    logger: { info() {}, warn() {}, error() {} },
  }, { enabled: true, command: agyWrapper, model: '' })
  const antRoute = antRoutes.get('/api/provider-google-accounts')
  ok(antRoute !== undefined, 'Antigravity account route registered')
  const antGet = async () => (await antRoute.fetch(new Request('http://local/api/provider-google-accounts'))).json()
  const antPost = async (body) => {
    const response = await antRoute.fetch(new Request('http://local/api/provider-google-accounts', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
    return { status: response.status, body: await response.json() }
  }
  const seedGoogleAccount = (id, alias) => {
    const dir = join(antRoot, id)
    mkdirSync(join(dir, '.app'), { recursive: true })
    mkdirSync(join(dir, '.gemini'), { recursive: true })
    writeFileSync(join(dir, '.app', 'logged-in'), '1', 'utf8')
    writeJson(antStorePath, {
      version: 1,
      providers: {
        'google-ai-plan': {
          enabled: true,
          command: '',
          accounts: [{ id, dir, home: dir, source: 'isolated', email: `${id}@example.test`, alias, label: `${id}@example.test`, usageRef: `GOOGLE_AI_PLAN_${id.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}` }],
          active: id,
          dismissedHost: false,
          dismissedHostEmails: [],
          loadBalance: false,
        },
      },
      managedRouteKeys: [],
    })
    return dir
  }
  const antLeaseDir = seedGoogleAccount('g-lease', 'Google Lease')
  const antLease = acquireAccountLease({ providerId: 'google-ai-plan', accountId: 'g-lease', env: { DSH_HOME: antDsh } })
  ok(existsSync(antLeaseDir), 'Antigravity leased account directory exists')
  let response = await antPost({ action: 'remove', id: 'g-lease' })
  eq(response.status, 409, 'Antigravity remove with active lease returns HTTP 409')
  eq(response.body.code, 'ACCOUNT_IN_USE', 'Antigravity 409 code is ACCOUNT_IN_USE')
  eq(response.body.inUse, true, 'Antigravity 409 reports inUse=true')
  eq(response.body.count, 1, 'Antigravity 409 reports count=1')
  includes(response.body.error, '1 个运行中进程/请求', 'Antigravity 409 error carries activity count')
  ok(existsSync(antLeaseDir), 'Antigravity leased account directory preserved on 409')
  eq((await antGet()).accounts.some((account) => account.id === 'g-lease'), true, 'Antigravity leased account remains listed after 409')
  includes(readFileSync(antStorePath, 'utf8'), 'g-lease', 'Antigravity store still contains leased account after 409')
  antLease.release()
  response = await antPost({ action: 'remove', id: 'g-lease' })
  eq(response.status, 200, 'Antigravity remove succeeds after lease release')
  eq(response.body.ok, true, 'Antigravity remove after release returns ok')
  same(response.body.accounts, [], 'Antigravity remove after release leaves no accounts')
  ok(!existsSync(antLeaseDir), 'Antigravity remove after release deletes account directory')

  // GoogleAiPlanProvider in-flight protection.
  const antFlightDir = seedGoogleAccount('g-flight', 'Google Flight')
  rmSync(agyStarted, { force: true })
  rmSync(agyRelease, { force: true })
  const antProvider = antProviders.get('google-ai-plan')
  ok(antProvider !== undefined, 'GoogleAiPlanProvider registered')
  const antRun = await antProvider.start({ prompt: 'hold in flight', parent: { session: { header: { cwd: antBase } } } })
  await until(() => checkAccountInUse({ providerId: 'google-ai-plan', accountId: 'g-flight' }).inFlightCount === 1, 2500, 'GoogleAiPlanProvider in-flight count')
  let flightCheck = checkAccountInUse({ providerId: 'google-ai-plan', accountId: 'g-flight' })
  eq(flightCheck.inUse, true, 'GoogleAiPlanProvider in-flight makes account in use')
  eq(flightCheck.count, 1, 'GoogleAiPlanProvider in-flight count=1')
  eq(flightCheck.leaseCount, 0, 'GoogleAiPlanProvider in-flight has no proxy lease')
  eq(flightCheck.inFlightCount, 1, 'GoogleAiPlanProvider inFlightCount=1')
  response = await antPost({ action: 'remove', id: 'g-flight' })
  eq(response.status, 409, 'Antigravity remove while GoogleAiPlanProvider runs returns HTTP 409')
  eq(response.body.code, 'ACCOUNT_IN_USE', 'Antigravity provider in-flight 409 code')
  eq(response.body.count, 1, 'Antigravity provider in-flight 409 count=1')
  ok(existsSync(antFlightDir), 'Antigravity in-flight account directory preserved on 409')
  includes(readFileSync(antStorePath, 'utf8'), 'g-flight', 'Antigravity store still has in-flight account after 409')
  writeFileSync(agyRelease, 'go', 'utf8')
  const antResult = await antRun.result
  eq(antResult.stopReason, 'completed', 'GoogleAiPlanProvider run completes after release')
  await antRun.dispose()
  await until(() => checkAccountInUse({ providerId: 'google-ai-plan', accountId: 'g-flight' }).inUse === false, 2500, 'GoogleAiPlanProvider in-flight release')
  response = await antPost({ action: 'remove', id: 'g-flight' })
  eq(response.status, 200, 'Antigravity remove succeeds after in-flight run finishes')
  same(response.body.accounts, [], 'Antigravity in-flight account removed after release')
  ok(!existsSync(antFlightDir), 'Antigravity in-flight account directory removed after release')

  // 3b. Grok Build: active lease and GrokSubagentProvider in-flight each return 409.
  const grokBase2 = mkdir(ROOT, 'grok-409')
  const grokHome2 = mkdir(grokBase2, 'home')
  const grokDsh2 = mkdir(grokBase2, 'dsh')
  process.env.HOME = grokHome2
  process.env.USERPROFILE = grokHome2
  process.env.DSH_HOME = grokDsh2
  const grokStarted = join(grokBase2, 'grok-started.txt')
  const grokRelease = join(grokBase2, 'grok-release.txt')
  const grokSlowScript = join(grokBase2, 'slow-grok.mjs')
  writeFileSync(grokSlowScript, [
    "import { existsSync, writeFileSync } from 'node:fs'",
    `writeFileSync(${JSON.stringify(grokStarted)}, '1')`,
    `while (!existsSync(${JSON.stringify(grokRelease)})) await new Promise((r) => setTimeout(r, 25))`,
    'process.exit(0)',
    '',
  ].join('\n'), 'utf8')
  const grokAuthOne = mkdir(grokBase2, 'acct-one')
  const grokAuthTwo = mkdir(grokBase2, 'acct-two')
  writeFileSync(join(grokAuthOne, 'auth.json'), '{"token":"one"}\n', 'utf8')
  writeFileSync(join(grokAuthTwo, 'auth.json'), '{"token":"two"}\n', 'utf8')
  const grokStorePath = join(grokDsh2, 'provider-agents.json')
  const writeGrokStore2 = (id, home, label) => writeJson(grokStorePath, {
    version: 1,
    providers: {
      'grok-build': {
        enabled: true,
        command: '',
        active: id,
        loadBalance: false,
        dismissedHost: false,
        accounts: [{ id, label, home, source: 'isolated', system: false, usageRef: `GROK_BUILD_OAUTH_${id.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}` }],
      },
    },
    managedRouteKeys: [],
  })
  writeGrokStore2('grok-one', grokAuthOne, 'Grok One')
  const grokRoutes2 = new Map()
  const grokProviders2 = new Map()
  const grokDisposers = []
  const row = { options: { id: 'include:dsh-acp-adapter', config: { agents: { grok: { name: 'old' } } } } }
  const grokEditor = {
    entries: () => [row],
    edit: async (entry, change) => { const next = change(entry.options.config); if (next !== entry.options.config) { entry.options.config = next; row.options.config = next } },
  }
  const grokChild = {
    get(name) { return name === 'configEditor' ? grokEditor : undefined },
    configEditor: grokEditor,
    connection: { fetch: { register(route) { grokRoutes2.set(route.path, route); return () => {} } } },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') grokDisposers.push(dispose); return () => {} },
  }
  applyGrokAgent({
    get(name) { return name === 'configEditor' ? grokEditor : undefined },
    logger: { info() {}, warn() {}, error() {} },
    subagents: { registerProvider(provider) { grokProviders2.set(provider.name, provider); return () => {} } },
    inject(_deps, callback) { callback(grokChild); return () => {} },
  }, { command: process.execPath, commandArgs: [grokSlowScript], outputFormat: 'streaming-json', timeoutMs: 5000 })
  const grokRoute = grokRoutes2.get('/api/provider-agent-accounts')
  ok(grokRoute !== undefined, 'Grok account route registered')
  const grokPost = async (body) => {
    const res = await grokRoute.fetch(new Request('http://local/api/provider-agent-accounts', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
    return { status: res.status, body: await res.json() }
  }
  const grokStatusRoute = grokRoutes2.get('/api/provider-agents-status')
  const grokLease = acquireAccountLease({ providerId: 'grok-build', accountId: 'grok-one', env: { DSH_HOME: grokDsh2 } })
  const grokStatusBefore = await (await grokStatusRoute.fetch(new Request('http://local/api/provider-agents-status'))).json()
  const grokStatusRow = grokStatusBefore.accounts.find((account) => account.id === 'grok-one')
  eq(grokStatusRow?.inUse, true, 'Grok status accounts[].inUse=true with active lease')
  eq(grokStatusRow?.inUseCount, 1, 'Grok status accounts[].inUseCount=1 with active lease')
  response = await grokPost({ action: 'remove', id: 'grok-one' })
  eq(response.status, 409, 'Grok remove with active lease returns HTTP 409')
  eq(response.body.code, 'ACCOUNT_IN_USE', 'Grok 409 code is ACCOUNT_IN_USE')
  eq(response.body.inUse, true, 'Grok 409 inUse=true')
  eq(response.body.count, 1, 'Grok 409 count=1')
  includes(response.body.error, '1 个运行中进程/请求', 'Grok 409 error carries activity count')
  ok(existsSync(grokAuthOne), 'Grok account directory preserved on 409')
  includes(readFileSync(grokStorePath, 'utf8'), 'grok-one', 'Grok store still contains leased account after 409')
  grokLease.release()
  response = await grokPost({ action: 'remove', id: 'grok-one' })
  eq(response.status, 200, 'Grok remove succeeds after lease release')
  eq(response.body.ok, true, 'Grok remove after release returns ok')
  same(response.body.accounts, [], 'Grok remove after release leaves zero accounts')
  eq(readJson(grokStorePath).providers?.['grok-build']?.accounts?.length ?? 0, 0, 'Grok persisted store has zero accounts after remove')

  // GrokSubagentProvider in-flight protection.
  writeGrokStore2('grok-two', grokAuthTwo, 'Grok Two')
  rmSync(grokStarted, { force: true })
  rmSync(grokRelease, { force: true })
  const grokProvider = [...grokProviders2.values()].find((provider) => provider.name === 'grok-build' || provider.name.startsWith('provider-agents/grok-build'))
  ok(grokProvider !== undefined, 'GrokSubagentProvider registered')
  const grokRun = await grokProvider.start({
    label: 'grok lease flight',
    prompt: [{ type: 'text', text: 'hold in flight' }],
    parent: { session: { header: { cwd: grokBase2 } } },
    signal: new AbortController().signal,
  })
  await until(() => checkAccountInUse({ providerId: 'grok-build', accountId: 'grok-two' }).inFlightCount === 1, 2500, 'Grok provider in-flight count')
  flightCheck = checkAccountInUse({ providerId: 'grok-build', accountId: 'grok-two' })
  eq(flightCheck.inUse, true, 'Grok provider in-flight makes account in use')
  eq(flightCheck.count, 1, 'Grok provider in-flight count=1')
  eq(flightCheck.inFlightCount, 1, 'Grok provider inFlightCount=1')
  response = await grokPost({ action: 'remove', id: 'grok-two' })
  eq(response.status, 409, 'Grok remove while GrokSubagentProvider runs returns HTTP 409')
  eq(response.body.code, 'ACCOUNT_IN_USE', 'Grok provider in-flight 409 code')
  eq(response.body.count, 1, 'Grok provider in-flight 409 count=1')
  ok(existsSync(grokAuthTwo), 'Grok in-flight account directory preserved on 409')
  includes(readFileSync(grokStorePath, 'utf8'), 'grok-two', 'Grok store still contains in-flight account after 409')
  writeFileSync(grokRelease, 'go', 'utf8')
  await grokRun.result
  await grokRun.dispose()
  await until(() => checkAccountInUse({ providerId: 'grok-build', accountId: 'grok-two' }).inUse === false, 2500, 'Grok provider in-flight release')
  response = await grokPost({ action: 'remove', id: 'grok-two' })
  eq(response.status, 200, 'Grok remove succeeds after in-flight run finishes')
  eq(readJson(grokStorePath).providers?.['grok-build']?.accounts?.length ?? 0, 0, 'Grok in-flight account removed after release')
  for (const dispose of grokDisposers) { try { dispose() } catch {} }

  // 3c. External Agent: lease blocks remove-account, disable and remove-provider; release allows them.
  const extBase = mkdir(ROOT, 'external-409')
  const extHome = mkdir(extBase, 'home')
  const extDsh = mkdir(extBase, 'dsh')
  process.env.HOME = extHome
  process.env.USERPROFILE = extHome
  process.env.DSH_HOME = extDsh
  const extRoutes = new Map()
  const extDisposers = []
  registerExternalAgents({
    logger: { info() {}, warn() {}, error() {} },
    inject(deps, callback) {
      if (deps.includes('configEditor')) return
      if (deps.includes('connection')) callback({
        effect(fn) { const dispose = fn(); if (typeof dispose === 'function') extDisposers.push(dispose); return () => {} },
        connection: { fetch: { register(route) { extRoutes.set(route.path, route); return () => {} } } },
      })
    },
  })
  const extRoute = extRoutes.get('/api/provider-external-agents')
  ok(extRoute !== undefined, 'External agents route registered')
  const extGet = async () => (await extRoute.fetch(new Request('http://local/api/provider-external-agents'))).json()
  const extPost = async (body) => {
    const res = await extRoute.fetch(new Request('http://local/api/provider-external-agents', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
    return { status: res.status, body: await res.json() }
  }
  const extAccountHome = (id) => mkdir(extDsh, 'provider-agent-auth', 'github-copilot', id)
  const writeExtStore = (id, label) => {
    const home = extAccountHome(id)
    writeFileSync(join(home, 'config.json'), JSON.stringify({ last_logged_in_user: { login: label } }), 'utf8')
    const store = defaultExternalAgentStore()
    store.providers['github-copilot'] = {
      enabled: true, command: '', active: id,
      accounts: [{ id, label, source: 'isolated', system: false, home }],
      dismissedHost: false, loadBalance: false,
    }
    saveExternalAgentStore(store, process.env)
    return home
  }
  let extDir = writeExtStore('gh-one', 'GH One')
  const extLease = acquireAccountLease({ providerId: 'github-copilot', accountId: 'gh-one', env: { DSH_HOME: extDsh } })
  const extSnapLeased = await extGet()
  const extGhLeased = extSnapLeased.providers.find((provider) => provider.id === 'github-copilot')
  eq(extGhLeased?.accounts[0]?.inUse, true, 'External snapshot accounts[].inUse=true with active lease')
  eq(extGhLeased?.accounts[0]?.inUseCount, 1, 'External snapshot accounts[].inUseCount=1 with active lease')
  for (const [action, body, label] of [
    ['remove-account', { action: 'remove-account', provider: 'github-copilot', accountId: 'gh-one' }, 'remove-account'],
    ['disable', { action: 'disable', provider: 'github-copilot' }, 'disable'],
    ['remove-provider', { action: 'remove-provider', provider: 'github-copilot' }, 'remove-provider'],
  ]) {
    response = await extPost(body)
    eq(response.status, 409, `External ${label} with active lease returns HTTP 409`)
    eq(response.body.code, 'ACCOUNT_IN_USE', `External ${label} 409 code is ACCOUNT_IN_USE`)
    eq(response.body.inUse, true, `External ${label} 409 inUse=true`)
    eq(response.body.count, 1, `External ${label} 409 count=1`)
    includes(response.body.error, '1 个运行中进程/请求', `External ${label} 409 error carries activity count`)
    ok(existsSync(extDir), `External ${label} preserves account directory on 409`)
    const stored = loadExternalAgentStore(process.env).providers['github-copilot']
    eq(stored?.enabled, true, `External ${label} leaves provider enabled on 409`)
    eq(stored?.accounts?.length, 1, `External ${label} leaves account entry on 409`)
  }
  extLease.release()
  const extSnapReleased = await extGet()
  eq(extSnapReleased.providers.find((provider) => provider.id === 'github-copilot')?.accounts[0]?.inUse, false, 'External snapshot inUse=false after lease release')
  eq(extSnapReleased.providers.find((provider) => provider.id === 'github-copilot')?.accounts[0]?.inUseCount, 0, 'External snapshot inUseCount=0 after lease release')
  response = await extPost({ action: 'remove-account', provider: 'github-copilot', accountId: 'gh-one' })
  eq(response.status, 200, 'External remove-account succeeds after release')
  eq(response.body.ok, true, 'External remove-account after release returns ok')
  same(loadExternalAgentStore(process.env).providers['github-copilot']?.accounts, [], 'External store account removed after release')
  ok(!existsSync(extDir), 'External removed isolated account directory deleted after release')
  extDir = writeExtStore('gh-two', 'GH Two')
  response = await extPost({ action: 'disable', provider: 'github-copilot' })
  eq(response.status, 200, 'External disable succeeds after release')
  eq(response.body.ok, true, 'External disable after release returns ok')
  eq(loadExternalAgentStore(process.env).providers['github-copilot'], undefined, 'External disable removes provider entry after release')
  ok(!existsSync(extDir), 'External disable removes account directory after release')
  extDir = writeExtStore('gh-three', 'GH Three')
  response = await extPost({ action: 'remove-provider', provider: 'github-copilot' })
  eq(response.status, 200, 'External remove-provider succeeds after release')
  eq(response.body.ok, true, 'External remove-provider after release returns ok')
  eq(loadExternalAgentStore(process.env).providers['github-copilot'], undefined, 'External remove-provider removes provider entry after release')
  ok(!existsSync(extDir), 'External remove-provider removes account directory after release')
  for (const dispose of extDisposers) { try { dispose() } catch {} }

  // 3d. Model provider usageStream in-flight requests via /api/provider-accounts-in-use.
  const hubBase = mkdir(ROOT, 'hub-in-use')
  const hubDsh = mkdir(hubBase, 'dsh')
  process.env.DSH_HOME = hubDsh
  const hubListeners = []
  const hubRoutes = new Map()
  const hubDisposers = []
  const hubEffect = (fn) => { const dispose = fn(); if (typeof dispose === 'function') hubDisposers.push(dispose); return () => {} }
  const hubPiEntry = { options: { id: 'llm-pi-ai', config: { providers: { openai: { apiKeyEnv: 'OPENAI_API_KEY' } } } } }
  const hubEditor = {
    entries: () => [hubPiEntry],
    edit: async (_entry, change) => { const next = change(hubPiEntry.options.config); if (next !== hubPiEntry.options.config) hubPiEntry.options.config = next },
  }
  const hubChild = {
    effect: hubEffect,
    fiber: {},
    settings: { configure: () => () => {} },
    get(name) { return name === 'configEditor' ? hubEditor : undefined },
    configEditor: hubEditor,
    connection: { fetch: { register(route) { hubRoutes.set(route.path, route); hubDisposers.push(() => hubRoutes.delete(route.path)); return () => {} } } },
  }
  applyProviderHub({
    fiber: {},
    logger: { info() {}, warn() {}, error() {} },
    get(name) {
      if (name === 'configEditor') return hubEditor
      if (name === 'credentials') return { resolve: async () => ({ value: 'sk-test' }) }
      return undefined
    },
    effect: hubEffect,
    inject(_deps, callback) { callback(hubChild); return () => {} },
    on(event, listener) { hubListeners.push({ event, listener }); return () => {} },
    llm: { registerAdapter: () => () => {}, stream: () => { throw new Error('unexpected failover stream') } },
  }, HubConfig({
    providers: [{ id: 'openai', name: 'OpenAI API', catalog: true, accounts: [{ id: 'a1', label: 'Main', ref: 'OPENAI_API_KEY' }] }],
    failover: { enabled: false },
  }))
  const inUseRoute = hubRoutes.get('/api/provider-accounts-in-use')
  ok(inUseRoute !== undefined, 'provider-accounts-in-use route registered by dist/index.js')
  const streamListeners = hubListeners.filter((entry) => entry.event === 'llm/stream')
  ok(streamListeners.length >= 2, 'llm/stream accounting listener is registered')
  const probeInUse = async (providerId, ref) => {
    const query = `provider=${encodeURIComponent(providerId)}${ref === undefined ? '' : `&ref=${encodeURIComponent(ref)}`}`
    const res = await inUseRoute.fetch(new Request(`http://127.0.0.1:55099/api/provider-accounts-in-use?${query}`))
    eq(res.status, 200, `GET provider-accounts-in-use (${query}) returns 200`)
    return res.json()
  }
  const streamOptions = { provider: 'openai', model: 'gpt-test', messages: [] }
  const runStream = (downstream) => streamListeners[0].listener(streamOptions, () => streamListeners[1].listener(streamOptions, downstream))

  // Normal completion.
  const normalIterator = runStream(() => (async function* () {
    yield { type: 'text', text: 'hello' }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())[Symbol.asyncIterator]()
  let step = await normalIterator.next()
  eq(step.done, false, 'normal stream yields a first chunk while still open')
  let probe = await probeInUse('openai', 'OPENAI_API_KEY')
  eq(probe.ok, true, 'in-use probe ok=true during normal stream')
  eq(probe.inUse, true, 'in-use true during normal stream with ref')
  eq(probe.count, 1, 'in-use count=1 during normal stream')
  includes(probe.message, '1 个运行中进程/请求', 'in-use probe message carries count')
  let probeDefault = await probeInUse('openai')
  eq(probeDefault.inUse, true, 'in-use true during normal stream when ref is omitted')
  eq(probeDefault.count, 1, 'omitted ref still aggregates provider in-flight count=1')
  while (!(step = await normalIterator.next()).done) { /* drain */ }
  probe = await probeInUse('openai', 'OPENAI_API_KEY')
  eq(probe.ok, true, 'in-use probe ok=true after normal stream finishes')
  eq(probe.inUse, false, 'in-use false after normal stream finishes')
  eq(probe.count, 0, 'in-use count=0 after normal stream finishes')
  probeDefault = await probeInUse('openai')
  eq(probeDefault.inUse, false, 'omitted-ref probe false after normal stream finishes')

  // Thrown error path.
  const failStream = runStream(() => (async function* () {
    await new Promise((resolve) => setTimeout(resolve, 40))
    throw new Error('stream failure for lease test')
  })())
  let rejected = false
  try { for await (const _chunk of failStream) { /* should throw */ } } catch (error) { rejected = String(error?.message).includes('stream failure for lease test') }
  ok(rejected, 'failing downstream stream propagates its error')
  probe = await probeInUse('openai', 'OPENAI_API_KEY')
  eq(probe.inUse, false, 'in-use false after downstream stream throws')
  eq(probe.count, 0, 'in-use count=0 after downstream stream throws')

  // Early return path.
  const earlyGate = deferred()
  const earlyStream = runStream(() => (async function* () {
    yield { type: 'text', text: 'first' }
    await earlyGate.promise
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())
  const earlyIterator = earlyStream[Symbol.asyncIterator]()
  step = await earlyIterator.next()
  eq(step.done, false, 'early-return stream yields first chunk')
  probe = await probeInUse('openai', 'OPENAI_API_KEY')
  eq(probe.inUse, true, 'in-use true before early return')
  eq(probe.count, 1, 'in-use count=1 before early return')
  await earlyIterator.return()
  earlyGate.resolve()
  probe = await probeInUse('openai', 'OPENAI_API_KEY')
  eq(probe.inUse, false, 'in-use false after early iterator return')
  eq(probe.count, 0, 'in-use count=0 after early iterator return')
  probeDefault = await probeInUse('openai')
  eq(probeDefault.inUse, false, 'omitted-ref probe false after early return')
  for (const dispose of hubDisposers.reverse()) { try { dispose() } catch {} }

  console.log(`account-leases: ${assertionCount} assertions passed; lease primitives, dead/corrupt cleanup, in-flight counters, agy/grok/external proxy lifecycles (active + balanced; normal + SIGTERM), Antigravity/Grok/External 409 protections and model in-use route passed`)
} finally {
  for (const child of activeChildren) { try { child.kill('SIGKILL') } catch {} }
  await sleep(80)
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try { rmSync(ROOT, { recursive: true, force: true }); break } catch (error) {
      if (attempt === 3) {
        console.error(`WARN: temp cleanup failed for ${ROOT}: ${error?.message ?? error}`)
        process.exitCode = 1
      } else await sleep(150)
    }
  }
  if (existsSync(ROOT)) process.exitCode = 1
}
