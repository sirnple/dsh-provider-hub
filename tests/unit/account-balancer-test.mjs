#!/usr/bin/env node
/**
 * Regression suite for provider/account round-robin load balancing.
 *
 * Covers:
 *  - persistent per-provider cursors across processes
 *  - the cross-process file mutex (8 concurrent Node children)
 *  - 4096-entry LRU session affinity and sticky selection
 *  - excludeIds failover
 *  - Google, Grok and external Agent launch helpers
 *  - real child processes of all three ACP proxies
 *
 * All state and synthetic child processes live inside one mkdtemp directory.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  EXTERNAL_AGENT_PROVIDERS,
  GOOGLE_AGENT_PROVIDER,
  GROK_AGENT_PROVIDER,
  MAX_SESSION_BINDINGS,
  applyExternalLoadBalance,
  applyGoogleLoadBalance,
  applyGrokLoadBalance,
  balanceStatePath,
  clearSessionBinding,
  externalUsageRef,
  getSessionBinding,
  googleUsageRef,
  nextBalancedIndex,
  readExternalBalanceState,
  readGoogleBalanceState,
  readGrokBalanceState,
  resetSessionBindings,
  resolveDshHome,
  selectBalancedAccount,
  sessionBindingCount,
  setSessionBinding,
} from '../../dist/account-balancer.js'
import { USAGE_ENV } from '../../dist/usage-spool.js'

const here = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const moduleUrl = pathToFileURL(here('../../dist/account-balancer.js')).href
const AGY_PROXY = here('../../dist/agy-acp-proxy.js')
const GROK_PROXY = here('../../dist/grok-acp-proxy.js')
const EXTERNAL_PROXY = here('../../dist/external-acp-proxy.js')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let checks = 0
const sections = []
function eq(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message)
  checks += 1
}
function same(actual, expected, message) {
  assert.strictEqual(actual, expected, message)
  checks += 1
}
function ok(value, message) {
  assert.ok(value, message)
  checks += 1
}
function notOk(value, message) {
  assert.ok(!value, message)
  checks += 1
}
function deep(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message)
  checks += 1
}
async function runSection(name, fn) {
  const before = checks
  await fn()
  sections.push({ name, assertions: checks - before })
}

const ROOT = mkdtempSync(join(tmpdir(), 'provider-hub-account-balancer-'))
const previousNoBrowser = process.env.DSH_PROVIDER_HUB_NO_BROWSER
process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'

function makeDir(...parts) {
  const dir = join(...parts)
  mkdirSync(dir, { recursive: true })
  return dir
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function writeStore(home, fileName, value) {
  writeJson(join(home, fileName), value)
}

function residueIn(home) {
  try {
    return readdirSync(home).filter((name) => name.endsWith('.lock') || name.endsWith('.tmp'))
  } catch {
    return []
  }
}

/** Build a proxy environment with only the explicitly requested usage variables. */
function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra }
  for (const key of Object.values(USAGE_ENV)) {
    if (!Object.hasOwn(extra, key)) delete env[key]
  }
  return env
}

function runNodeCode(code, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
  })
}

function runProxy(proxyPath, args, env, label) {
  const result = spawnSync(process.execPath, [proxyPath, process.execPath, args.fakeCli, ...args.cliArgs], {
    cwd: ROOT,
    env,
    input: '{"jsonrpc":"2.0","id":1,"method":"ping"}\n',
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  })
  if (result.error !== undefined) throw result.error
  same(result.status, 0, `${label} exits 0 (stderr: ${String(result.stderr).slice(0, 400)})`)
}

function readCaptures(logFile) {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line))
}

async function main() {
  await runSection('1. persistent per-provider round-robin cursor and corrupted-state recovery', async () => {
    const home = makeDir(ROOT, 'cursor-home')
    const env = { DSH_HOME: home }
    eq(resolveDshHome(env), home, 'resolveDshHome honours DSH_HOME')
    eq(balanceStatePath(env), join(home, 'provider-load-balance.json'), 'balanceStatePath uses DSH_HOME')
    same(nextBalancedIndex('', 3, env), -1, 'empty provider returns -1')
    same(nextBalancedIndex('cursor-provider', 0, env), -1, 'non-positive count returns -1')

    const sequence = []
    for (let index = 0; index < 5; index += 1) sequence.push(nextBalancedIndex('cursor-provider', 3, env))
    deep(sequence, [0, 1, 2, 0, 1], 'five calls rotate 0,1,2,0,1')
    let state = JSON.parse(readFileSync(balanceStatePath(env), 'utf8'))
    same(state.version, 1, 'cursor store version is 1')
    same(state.cursors['cursor-provider'], 2, 'cursor persisted after five calls')
    ok(typeof state.updatedAt === 'number' && state.updatedAt > 0, 'cursor store records updatedAt')

    const continued = await runNodeCode(
      `import { nextBalancedIndex } from ${JSON.stringify(moduleUrl)}; process.stdout.write(String(nextBalancedIndex('cursor-provider', 3, process.env)))`,
      cleanEnv({ DSH_HOME: home }),
    )
    same(continued.code, 0, `cursor child exits 0 (${continued.stderr})`)
    same(continued.stdout.trim(), '2', 'a separate Node process continues from the persisted cursor')
    same(nextBalancedIndex('cursor-provider', 3, env), 0, 'next parent call wraps after the child process')
    state = JSON.parse(readFileSync(balanceStatePath(env), 'utf8'))
    same(state.cursors['cursor-provider'], 1, 'wrapped state persists from both processes')
    deep(residueIn(home), [], 'no .lock or .tmp residue after cursor rotation')

    const corruptHome = makeDir(ROOT, 'cursor-corrupt')
    writeFileSync(balanceStatePath({ DSH_HOME: corruptHome }), '{not json', 'utf8')
    same(nextBalancedIndex('recover', 2, { DSH_HOME: corruptHome }), 0, 'malformed state file recovers at index 0')
    same(nextBalancedIndex('recover', 2, { DSH_HOME: corruptHome }), 1, 'recovered state rotates to index 1')
  })

  await runSection('2. eight concurrent Node subprocesses serialize the cursor lock', async () => {
    const home = makeDir(ROOT, 'concurrent-home')
    const gate = join(ROOT, 'concurrent.gate')
    const readyDir = makeDir(ROOT, 'concurrent-ready')
    const childCode = [
      "import { existsSync, writeFileSync } from 'node:fs'",
      `const { nextBalancedIndex } = await import(${JSON.stringify(moduleUrl)})`,
      'const gate = process.env.BALANCE_GATE',
      "writeFileSync(process.env.BALANCE_READY_DIR + '/' + process.pid + '.ready', '1')",
      'while (!existsSync(gate)) await new Promise((resolve) => setTimeout(resolve, 2))',
      "process.stdout.write(JSON.stringify({ index: nextBalancedIndex('concurrent', 8, process.env) }))",
    ].join('\n')
    const jobs = Array.from({ length: 8 }, () =>
      runNodeCode(childCode, cleanEnv({ DSH_HOME: home, BALANCE_GATE: gate, BALANCE_READY_DIR: readyDir })),
    )
    const readyDeadline = Date.now() + 10000
    while (readdirSync(readyDir).length < 8 && Date.now() < readyDeadline) await sleep(10)
    same(readdirSync(readyDir).length, 8, 'all 8 children reached the start gate before any cursor call')
    writeFileSync(gate, 'go', 'utf8')
    const results = await Promise.all(jobs)
    for (const result of results) {
      same(result.code, 0, `concurrent child exits 0 (stderr: ${result.stderr.slice(0, 200)})`)
      notOk(result.signal !== null, 'concurrent child has no termination signal')
    }
    const indices = results.map((result) => JSON.parse(result.stdout).index)
    eq([...indices].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7], '8 concurrent children receive each index exactly once')
    const state = JSON.parse(readFileSync(balanceStatePath({ DSH_HOME: home }), 'utf8'))
    same(state.cursors.concurrent, 0, 'cursor returns to 0 after 8 serialized calls')
    deep(residueIn(home), [], 'no lock or temporary files remain after concurrent calls')
  })

  await runSection('3. 4096-entry LRU session map and sticky selection', async () => {
    resetSessionBindings()
    same(sessionBindingCount(), 0, 'reset starts with zero bindings')
    same(MAX_SESSION_BINDINGS, 4096, 'LRU cap is 4096 sessions')
    for (let index = 0; index < MAX_SESSION_BINDINGS; index += 1) {
      same(setSessionBinding('lru-provider', `session-${index}`, `account-${index}`), true, `bind session-${index}`)
    }
    same(sessionBindingCount(), MAX_SESSION_BINDINGS, 'LRU holds exactly 4096 sessions')
    same(getSessionBinding('lru-provider', 'session-0'), 'account-0', 'oldest session can be touched')
    same(setSessionBinding('lru-provider', 'session-4096', 'account-4096'), true, '4097th session binds')
    same(sessionBindingCount(), MAX_SESSION_BINDINGS, 'count stays capped at 4096')
    same(getSessionBinding('lru-provider', 'session-0'), 'account-0', 'touched session-0 survives eviction')
    same(getSessionBinding('lru-provider', 'session-1'), undefined, 'least-recently-used session-1 is evicted')
    same(getSessionBinding('lru-provider', 'session-4096'), 'account-4096', 'newest session remains bound')
    same(setSessionBinding('', 'session-x', 'account-x'), false, 'empty provider cannot bind')
    same(setSessionBinding('provider-x', '', 'account-x'), false, 'empty session cannot bind')
    same(setSessionBinding('provider-x', 'session-x', undefined), false, 'undefined account cannot bind')
    same(setSessionBinding('provider-b', 'session-4096', 'account-b'), true, 'a second provider stores its own binding')
    same(getSessionBinding('provider-b', 'session-4096'), 'account-b', 'second provider binding readable')
    same(getSessionBinding('lru-provider', 'session-4096'), 'account-4096', 'provider bindings are independent')
    same(clearSessionBinding('session-4096'), true, 'clear removes all providers of a session')
    same(getSessionBinding('provider-b', 'session-4096'), undefined, 'cleared provider binding is gone')
    same(sessionBindingCount(), MAX_SESSION_BINDINGS - 1, 'clear decrements session count')
    resetSessionBindings()
    same(sessionBindingCount(), 0, 'reset clears all bindings')

    const home = makeDir(ROOT, 'sticky-home')
    const env = { DSH_HOME: home }
    const accounts = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const first = selectBalancedAccount({ providerId: 'sticky', accounts, activeId: 'a', loadBalance: true, sessionId: 'session-one', env })
    deep(
      {
        accountId: first.accountId,
        index: first.index,
        mode: first.mode,
        reason: first.reason,
        balanced: first.balanced,
        sticky: first.sticky,
        cursor: first.cursor,
        availableIds: first.availableIds,
        availableCount: first.availableCount,
      },
      {
        accountId: 'a',
        index: 0,
        mode: 'balanced',
        reason: 'round-robin',
        balanced: true,
        sticky: false,
        cursor: 0,
        availableIds: ['a', 'b', 'c'],
        availableCount: 3,
      },
      'new session picks first ready account and persists binding',
    )
    same(first.account, accounts[0], 'result carries the account object reference')
    const again = selectBalancedAccount({ providerId: 'sticky', accounts, activeId: 'a', loadBalance: true, sessionId: 'session-one', env })
    deep(
      {
        accountId: again.accountId,
        index: again.index,
        mode: again.mode,
        reason: again.reason,
        balanced: again.balanced,
        sticky: again.sticky,
      },
      { accountId: 'a', index: 0, mode: 'sticky', reason: 'session-binding', balanced: true, sticky: true },
      'same session keeps its first account without advancing the cursor',
    )
    same(
      JSON.parse(readFileSync(balanceStatePath(env), 'utf8')).cursors.sticky,
      1,
      'sticky hit does not advance the cursor',
    )
    const otherSession = selectBalancedAccount({ providerId: 'sticky', accounts, activeId: 'a', loadBalance: true, sessionId: 'session-two', env })
    same(otherSession.accountId, 'b', 'new session advances round-robin to the next account')
    same(otherSession.index, 1, 'new session result index is the account array index')
    same(otherSession.cursor, 1, 'new session reports the persisted cursor')
    same(getSessionBinding('sticky', 'session-two'), 'b', 'new session stores its own binding')

    const legacy = selectBalancedAccount({ providerId: 'legacy', accounts, activeId: 'b', loadBalance: false, sessionId: 'legacy-session', env })
    deep(
      {
        accountId: legacy.accountId,
        mode: legacy.mode,
        reason: legacy.reason,
        balanced: legacy.balanced,
        sticky: legacy.sticky,
      },
      { accountId: 'b', mode: 'active', reason: 'load-balance-off', balanced: false, sticky: false },
      'loadBalance=false always returns the usable active account',
    )
    const singleReady = selectBalancedAccount({
      providerId: 'single',
      accounts: [{ id: 'a', ready: false }, { id: 'b' }, { id: 'c', ready: false }],
      activeId: 'b',
      loadBalance: true,
      sessionId: 'single-session',
      env,
    })
    same(singleReady.mode, 'active', 'only one ready account returns active mode')
    same(singleReady.reason, 'single-ready-account', 'only one ready account reports single-ready-account')
    same(singleReady.accountId, 'b', 'single ready account is active')
    same(singleReady.index, 1, 'single ready account keeps its original array index')
    deep(singleReady.availableIds, ['b'], 'available ids list only ready accounts')
    same(singleReady.balanced, false, 'single ready account is not marked balanced')
    const empty = selectBalancedAccount({ providerId: 'empty', accounts: [], loadBalance: true, env })
    same(empty.mode, 'none', 'empty account list reports mode none')
    same(empty.reason, 'no-accounts', 'empty account list reports no-accounts')
    same(empty.accountId, undefined, 'empty account list has no account id')
    same(empty.index, -1, 'empty account list index is -1')
  })

  await runSection('4. excludeIds failover skips bound and active failed accounts', async () => {
    resetSessionBindings()
    const home = makeDir(ROOT, 'failover-home')
    const env = { DSH_HOME: home }
    const accounts = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    same(setSessionBinding('failover', 'session-fail', 'a'), true, 'pre-bind session-fail to a')
    const failedOver = selectBalancedAccount({
      providerId: 'failover',
      accounts,
      activeId: 'a',
      loadBalance: true,
      sessionId: 'session-fail',
      excludeIds: ['a'],
      env,
    })
    same(failedOver.accountId, 'b', 'excluded bound account a fails over to next ready account b')
    same(failedOver.index, 1, 'failover keeps original accounts array index')
    same(failedOver.mode, 'balanced', 'failover uses balanced mode')
    same(failedOver.reason, 'round-robin', 'failover advances round-robin over remaining accounts')
    same(failedOver.sticky, false, 'excluded binding is not reported sticky')
    deep(failedOver.availableIds, ['b', 'c'], 'failed account is absent from availableIds')
    same(failedOver.availableCount, 2, 'failover availableCount excludes failed account')
    same(failedOver.cursor, 0, 'failover cursor selects first remaining account')
    same(getSessionBinding('failover', 'session-fail'), 'b', 'failover rebinds session to replacement account')
    const afterRecovery = selectBalancedAccount({
      providerId: 'failover',
      accounts,
      activeId: 'a',
      loadBalance: true,
      sessionId: 'session-fail',
      env,
    })
    same(afterRecovery.mode, 'sticky', 'subsequent call without exclude sticks to replacement')
    same(afterRecovery.accountId, 'b', 'replacement binding survives failover')

    const legacyFallback = selectBalancedAccount({
      providerId: 'failover-legacy',
      accounts,
      activeId: 'a',
      loadBalance: false,
      excludeIds: new Set(['a']),
      env,
    })
    same(legacyFallback.accountId, 'b', 'legacy mode skips excluded active and takes first ready')
    same(legacyFallback.mode, 'fallback', 'excluded active legacy selection uses fallback mode')
    same(legacyFallback.reason, 'active-excluded', 'excluded active reason is active-excluded')
    same(legacyFallback.index, 1, 'legacy fallback preserves array index')

    const allExcluded = selectBalancedAccount({
      providerId: 'failover-none',
      accounts,
      activeId: 'a',
      loadBalance: true,
      excludeIds: ['a', 'b', 'c'],
      env,
    })
    same(allExcluded.availableCount, 0, 'all excluded leaves zero available')
    same(allExcluded.mode, 'active', 'no ready account falls back to active account')
    same(allExcluded.accountId, 'a', 'all excluded returns active fallback')
    same(allExcluded.reason, 'no-ready-accounts', 'all excluded reports no-ready-accounts')
    deep(residueIn(home), [], 'failover leaves no lock or temp residue')
  })

  await runSection('5. Antigravity launch helper rotates and isolates ready accounts', async () => {
    same(googleUsageRef('system'), 'GOOGLE_AI_PLAN_SYSTEM', 'system usageRef')
    same(googleUsageRef('google-host'), 'GOOGLE_AI_PLAN_SYSTEM', 'synced host usageRef')
    same(googleUsageRef('Work-Account'), 'GOOGLE_AI_PLAN_WORK_ACCOUNT', 'isolated usageRef sanitization')
    const home = makeDir(ROOT, 'google-helper')
    const workDir = makeDir(home, 'work-profile')
    writeStore(home, 'provider-google-accounts.json', {
      version: 1,
      loadBalance: true,
      active: 'google-host',
      accounts: [
        { id: 'google-host', dir: '', source: 'synced', usageRef: 'GOOGLE_AI_PLAN_SYSTEM', ready: true },
        { id: 'google-work', dir: workDir, source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_WORK' },
        { id: 'google-missing', dir: join(home, 'missing-profile'), source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_MISSING' },
        { id: 'google-off', dir: '', source: 'synced', usageRef: 'GOOGLE_AI_PLAN_OFF', ready: false },
      ],
    })
    const env = { DSH_HOME: home, KEEP: '1' }
    const state = readGoogleBalanceState(env)
    same(state.exists, true, 'Google balance state exists')
    same(state.loadBalance, true, 'Google balance state loadBalance true')
    same(state.activeId, 'google-host', 'Google balance state activeId')
    same(state.accounts.length, 4, 'Google balance state lists all four accounts')
    const args = ['--model', 'gpt-x', '--gemini-dir', '/old', '--app-data-dir', 'old', '--app-data-dir=/also']
    const originalArgs = structuredClone(args)
    const first = applyGoogleLoadBalance({ args, env })
    same(first.providerId, GOOGLE_AGENT_PROVIDER, 'Google providerId')
    same(first.balanced, true, 'Google first selection balanced')
    same(first.accountId, 'google-host', 'first Google selection is synced host')
    same(first.index, 0, 'first Google index 0')
    same(first.readyCount, 2, 'only host and work are ready')
    same(first.usageRef, 'GOOGLE_AI_PLAN_SYSTEM', 'host usage ref')
    same(first.env[USAGE_ENV.ref], 'GOOGLE_AI_PLAN_SYSTEM', 'host env carries usage ref')
    same(first.env.KEEP, '1', 'Google selection preserves unrelated env')
    notOk(first.env === env, 'balanced Google selection returns copied env')
    deep(first.args, ['--model', 'gpt-x'], 'host selection strips stale agy directory flags')
    deep(args, originalArgs, 'Google input args are not mutated')

    const second = applyGoogleLoadBalance({ args, env })
    same(second.balanced, true, 'Google second selection balanced')
    same(second.accountId, 'google-work', 'second Google selection is work')
    same(second.index, 1, 'second Google index 1')
    same(second.readyCount, 2, 'second Google readyCount')
    same(second.usageRef, 'GOOGLE_AI_PLAN_WORK', 'work usage ref')
    same(second.env.HOME, workDir, 'work selection sets HOME')
    same(second.env.USERPROFILE, workDir, 'work selection sets USERPROFILE')
    same(second.env.ANTIGRAVITY_GEMINI_DIR, join(workDir, '.gemini'), 'work selection sets gemini dir')
    same(second.env.ANTIGRAVITY_APP_DATA_DIR, join(workDir, '.app'), 'work selection sets app data dir')
    same(second.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1', 'work selection forces file token storage')
    same(second.env[USAGE_ENV.ref], 'GOOGLE_AI_PLAN_WORK', 'work env carries usage ref')
    same(second.env.KEEP, '1', 'work selection preserves unrelated env')
    deep(
      second.args,
      ['--model', 'gpt-x', '--gemini-dir', join(workDir, '.gemini'), '--app-data-dir', 'antigravity-cli'],
      'work selection appends matching agy flags after stripping old flags',
    )
    const third = applyGoogleLoadBalance({ args, env })
    same(third.accountId, 'google-host', 'third Google selection wraps to host')
    same(third.index, 0, 'third Google index wraps to 0')
    deep(args, originalArgs, 'repeated Google selections never mutate args')

    const offHome = makeDir(ROOT, 'google-off-home')
    const offWork = makeDir(offHome, 'work-profile')
    writeStore(offHome, 'provider-google-accounts.json', {
      version: 1, loadBalance: false, active: 'host',
      accounts: [{ id: 'host', dir: '' }, { id: 'work', dir: offWork }],
    })
    const offEnv = { DSH_HOME: offHome }
    const offArgs = ['--model', 'x']
    const off = applyGoogleLoadBalance({ args: offArgs, env: offEnv })
    same(off.balanced, false, 'Google loadBalance=false is not balanced')
    same(off.env, offEnv, 'Google disabled keeps env reference')
    same(off.args, offArgs, 'Google disabled keeps args reference')
    same(off.readyCount, 0, 'Google disabled reports readyCount 0')
    same(readGoogleBalanceState(offEnv).loadBalance, false, 'Google loadBalance false readback')

    const singleHome = makeDir(ROOT, 'google-single-home')
    const singleWork = makeDir(singleHome, 'work-profile')
    writeStore(singleHome, 'provider-google-accounts.json', {
      version: 1, loadBalance: true, active: 'host',
      accounts: [{ id: 'host', dir: '' }, { id: 'work', dir: singleWork, ready: false }],
    })
    const singleEnv = { DSH_HOME: singleHome }
    const singleArgs = ['--model', 'x']
    const single = applyGoogleLoadBalance({ args: singleArgs, env: singleEnv })
    same(single.balanced, false, 'Google fewer than two ready accounts stays unbalanced')
    same(single.readyCount, 1, 'Google single ready reports readyCount 1')
    same(single.env, singleEnv, 'Google single ready keeps env reference')
    same(single.args, singleArgs, 'Google single ready keeps args reference')
  })

  await runSection('6. Grok launch helper rotates auth.json-ready homes', async () => {
    const home = makeDir(ROOT, 'grok-helper')
    const one = makeDir(home, 'home-one')
    const two = makeDir(home, 'home-two')
    const empty = makeDir(home, 'home-empty')
    writeFileSync(join(one, 'auth.json'), '{"token":"one"}\n', 'utf8')
    writeFileSync(join(two, 'auth.json'), '{"token":"two"}\n', 'utf8')
    writeStore(home, 'provider-agent-accounts.json', {
      version: 1,
      loadBalance: true,
      accounts: [
        { id: 'grok-one', label: 'One', home: one, active: true, usageRef: 'GROK_BUILD_OAUTH_ONE' },
        { id: 'grok-two', label: 'Two', home: two, active: false, usageRef: 'GROK_BUILD_OAUTH_TWO' },
        { id: 'grok-empty', label: 'Empty', home: empty, active: false, usageRef: 'GROK_BUILD_OAUTH_EMPTY' },
      ],
    })
    const env = { DSH_HOME: home, GROK_HOME: one, KEEP: 'keep' }
    const state = readGrokBalanceState(env)
    same(state.exists, true, 'Grok balance state exists')
    same(state.loadBalance, true, 'Grok balance state loadBalance true')
    same(state.accounts.length, 3, 'Grok state lists all accounts')
    const args = ['--allow', 'MCP(x)', 'agent', '--no-leader', 'stdio']
    const originalArgs = [...args]
    const first = applyGrokLoadBalance({ args, env })
    same(first.providerId, GROK_AGENT_PROVIDER, 'Grok providerId')
    same(first.balanced, true, 'Grok first selection balanced')
    same(first.accountId, 'grok-one', 'Grok first account')
    same(first.index, 0, 'Grok first index 0')
    same(first.readyCount, 2, 'Grok counts only non-empty auth.json homes')
    same(first.usageRef, 'GROK_BUILD_OAUTH_ONE', 'Grok first explicit usageRef')
    same(first.env.GROK_HOME, one, 'Grok first home env')
    same(first.env.KEEP, 'keep', 'Grok selection preserves base env')
    notOk(first.env === env, 'balanced Grok selection copies env')
    same(first.args, args, 'Grok selection preserves args reference')
    deep(args, originalArgs, 'Grok args untouched')
    const second = applyGrokLoadBalance({ args, env })
    same(second.accountId, 'grok-two', 'Grok second account')
    same(second.index, 1, 'Grok second index 1')
    same(second.usageRef, 'GROK_BUILD_OAUTH_TWO', 'Grok second explicit usageRef')
    same(second.env.GROK_HOME, two, 'Grok second home env')
    same(second.env.KEEP, 'keep', 'Grok second preserves base env')
    const third = applyGrokLoadBalance({ args, env })
    same(third.accountId, 'grok-one', 'Grok third selection wraps')
    same(third.index, 0, 'Grok third index wraps to 0')

    const offHome = makeDir(ROOT, 'grok-off-home')
    writeStore(offHome, 'provider-agent-accounts.json', {
      version: 1, loadBalance: false,
      accounts: [{ id: 'one', home: one, active: true }, { id: 'two', home: two }],
    })
    const offEnv = { DSH_HOME: offHome }
    const offArgs = ['agent']
    const off = applyGrokLoadBalance({ args: offArgs, env: offEnv })
    same(off.balanced, false, 'Grok loadBalance=false unbalanced')
    same(off.env, offEnv, 'Grok disabled env reference preserved')
    same(off.args, offArgs, 'Grok disabled args reference preserved')
    same(off.readyCount, 0, 'Grok disabled readyCount 0')
    same(readGrokBalanceState(offEnv).loadBalance, false, 'Grok loadBalance false readback')

    const singleHome = makeDir(ROOT, 'grok-single-home')
    writeStore(singleHome, 'provider-agent-accounts.json', {
      version: 1, loadBalance: true,
      accounts: [{ id: 'one', home: one, active: true }, { id: 'two', home: empty }],
    })
    const singleEnv = { DSH_HOME: singleHome }
    const singleArgs = ['agent']
    const single = applyGrokLoadBalance({ args: singleArgs, env: singleEnv })
    same(single.balanced, false, 'Grok fewer than two ready stays unbalanced')
    same(single.readyCount, 1, 'Grok single ready readyCount 1')
    same(single.env, singleEnv, 'Grok single ready env reference')
    same(single.args, singleArgs, 'Grok single ready args reference')
  })

  await runSection('7. external launch helper rotates GitHub Copilot and CodeBuddy accounts', async () => {
    deep(
      EXTERNAL_AGENT_PROVIDERS,
      ['github-copilot', 'codebuddy', 'kiro', 'devin', 'qoder', 'auggie', 'amp', 'factory-droid', 'junie', 'muse-code'],
      'external Agent Providers expose the exact ordered id list',
    )
    const extHome = makeDir(ROOT, 'external-helper')
    const ghOne = makeDir(extHome, 'gh-one')
    const ghTwo = makeDir(extHome, 'gh-two')
    writeJson(join(ghOne, 'config.json'), { last_logged_in_user: { login: 'one' } })
    writeJson(join(ghTwo, 'config.json'), { last_logged_in_user: { login: 'two' } })
    writeStore(extHome, 'provider-external-agents.json', {
      version: 1,
      providers: {
        'github-copilot': {
          enabled: true, loadBalance: true, active: 'gh-one',
          accounts: [
            { id: 'gh-one', label: 'One', source: 'isolated', system: false, home: ghOne },
            { id: 'gh-two', label: 'Two', source: 'isolated', system: false, home: ghTwo },
            { id: 'gh-missing', label: 'Missing', source: 'isolated', system: false, home: join(extHome, 'gh-missing') },
          ],
        },
      },
    })
    const ghEnv = { DSH_HOME: extHome, COPILOT_HOME: ghOne, KEEP: 'keep' }
    same(readExternalBalanceState('github-copilot', ghEnv).loadBalance, true, 'Copilot loadBalance true readback')
    same(readExternalBalanceState('github-copilot', ghEnv).enabled, true, 'Copilot enabled readback')
    const ghArgs = ['--acp', '--flag']
    const ghFirst = applyExternalLoadBalance({ providerId: 'github-copilot', args: ghArgs, env: ghEnv, platform: 'win32' })
    same(ghFirst.balanced, true, 'Copilot first balanced')
    same(ghFirst.accountId, 'gh-one', 'Copilot first account')
    same(ghFirst.index, 0, 'Copilot first index 0')
    same(ghFirst.readyCount, 2, 'Copilot readyCount ignores missing marker dir')
    same(
      ghFirst.usageRef,
      externalUsageRef('github-copilot', { id: 'gh-one', source: 'isolated', home: ghOne }),
      'Copilot usageRef helper matches selection',
    )
    same(
      externalUsageRef('github-copilot', { id: 'host', source: 'synced', home: '' }),
      'GITHUB_COPILOT_AGENT_SYSTEM',
      'Copilot synced account maps to system usageRef',
    )
    same(ghFirst.usageRef, 'GITHUB_COPILOT_AGENT_GH_ONE', 'Copilot first computed usageRef')
    same(ghFirst.env.COPILOT_HOME, ghOne, 'Copilot first COPILOT_HOME')
    same(ghFirst.env[USAGE_ENV.ref], 'GITHUB_COPILOT_AGENT_GH_ONE', 'Copilot first env usageRef')
    same(ghFirst.env.KEEP, 'keep', 'Copilot preserves base env')
    notOk(ghFirst.env === ghEnv, 'Copilot balanced env is a copy')
    same(ghFirst.args, ghArgs, 'Copilot args reference preserved')
    const ghSecond = applyExternalLoadBalance({ providerId: 'github-copilot', args: ghArgs, env: ghEnv, platform: 'win32' })
    same(ghSecond.accountId, 'gh-two', 'Copilot second account')
    same(ghSecond.index, 1, 'Copilot second index 1')
    same(ghSecond.usageRef, 'GITHUB_COPILOT_AGENT_GH_TWO', 'Copilot second computed usageRef')
    same(ghSecond.env.COPILOT_HOME, ghTwo, 'Copilot second COPILOT_HOME')
    same(ghSecond.env.KEEP, 'keep', 'Copilot second preserves base env')

    function codebuddyAuthPath(home, platform) {
      if (platform === 'win32') return join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
      if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
      return join(home, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    }
    function ensureCodebuddyAuth(home, platforms) {
      for (const platform of new Set(platforms)) mkdirSync(codebuddyAuthPath(home, platform), { recursive: true })
    }
    const cbHome = makeDir(ROOT, 'codebuddy-helper')
    const cbAccounts = {}
    for (const id of ['cb-one', 'cb-two', 'cb-backup', 'cb-logout']) cbAccounts[id] = makeDir(cbHome, id)
    for (const id of ['cb-one', 'cb-two']) {
      ensureCodebuddyAuth(cbAccounts[id], ['win32', process.platform])
      for (const platform of new Set(['win32', process.platform])) {
        writeFileSync(join(codebuddyAuthPath(cbAccounts[id], platform), 'Tencent-Cloud.coding-copilot.info'), 'session\n', 'utf8')
      }
    }
    ensureCodebuddyAuth(cbAccounts['cb-backup'], ['win32', process.platform])
    for (const platform of new Set(['win32', process.platform])) {
      writeFileSync(join(codebuddyAuthPath(cbAccounts['cb-backup'], platform), 'abc.2026-12-28.info'), 'backup\n', 'utf8')
    }
    ensureCodebuddyAuth(cbAccounts['cb-logout'], ['win32', process.platform])
    for (const platform of new Set(['win32', process.platform])) {
      writeFileSync(join(codebuddyAuthPath(cbAccounts['cb-logout'], platform), 'Tencent-Cloud.coding-copilot.info'), 'session\n', 'utf8')
      writeFileSync(join(codebuddyAuthPath(cbAccounts['cb-logout'], platform), 'Tencent-Cloud.coding-copilot.info.logout'), 'logout\n', 'utf8')
    }
    writeStore(cbHome, 'provider-external-agents.json', {
      version: 1,
      providers: {
        codebuddy: {
          enabled: true, loadBalance: true, active: 'cb-one',
          accounts: [
            { id: 'cb-one', label: 'One', source: 'isolated', system: false, home: cbAccounts['cb-one'] },
            { id: 'cb-two', label: 'Two', source: 'isolated', system: false, home: cbAccounts['cb-two'] },
            { id: 'cb-backup', label: 'Backup', source: 'isolated', system: false, home: cbAccounts['cb-backup'] },
            { id: 'cb-logout', label: 'Logout', source: 'isolated', system: false, home: cbAccounts['cb-logout'] },
          ],
        },
      },
    })
    const cbEnv = {
      DSH_HOME: cbHome,
      CODEBUDDY_CONFIG_DIR: cbAccounts['cb-one'],
      HOME: cbAccounts['cb-one'],
      USERPROFILE: cbAccounts['cb-one'],
      LOCALAPPDATA: join(cbAccounts['cb-one'], 'AppData', 'Local'),
      APPDATA: join(cbAccounts['cb-one'], 'AppData', 'Roaming'),
      EXTRA: 'e',
    }
    same(readExternalBalanceState('codebuddy', cbEnv).loadBalance, true, 'CodeBuddy loadBalance readback')
    const cbArgs = ['--acp']
    const cbFirst = applyExternalLoadBalance({ providerId: 'codebuddy', args: cbArgs, env: cbEnv, platform: 'win32' })
    same(cbFirst.balanced, true, 'CodeBuddy first balanced')
    same(cbFirst.accountId, 'cb-one', 'CodeBuddy first ready account')
    same(cbFirst.index, 0, 'CodeBuddy first index 0')
    same(cbFirst.readyCount, 2, 'CodeBuddy readyCount excludes backup and logged-out dotted auth')
    same(cbFirst.usageRef, 'CODEBUDDY_AGENT_CB_ONE', 'CodeBuddy first computed usageRef')
    same(cbFirst.env.CODEBUDDY_CONFIG_DIR, cbAccounts['cb-one'], 'CodeBuddy first config dir')
    same(cbFirst.env.HOME, cbAccounts['cb-one'], 'CodeBuddy first HOME')
    same(cbFirst.env.USERPROFILE, cbAccounts['cb-one'], 'CodeBuddy first USERPROFILE')
    same(cbFirst.env.LOCALAPPDATA, join(cbAccounts['cb-one'], 'AppData', 'Local'), 'CodeBuddy first LOCALAPPDATA')
    same(cbFirst.env.APPDATA, join(cbAccounts['cb-one'], 'AppData', 'Roaming'), 'CodeBuddy first APPDATA')
    same(cbFirst.env.EXTRA, 'e', 'CodeBuddy first preserves unrelated env')
    same(cbFirst.env[USAGE_ENV.ref], 'CODEBUDDY_AGENT_CB_ONE', 'CodeBuddy first env usageRef')
    same(cbFirst.args, cbArgs, 'CodeBuddy preserves args reference')
    notOk(cbFirst.env === cbEnv, 'CodeBuddy balanced env is a copy')

    const cbSecond = applyExternalLoadBalance({ providerId: 'codebuddy', args: cbArgs, env: cbEnv, platform: 'win32' })
    same(cbSecond.balanced, true, 'CodeBuddy second balanced')
    same(cbSecond.accountId, 'cb-two', 'CodeBuddy second ready account')
    same(cbSecond.index, 1, 'CodeBuddy second index 1')
    same(cbSecond.readyCount, 2, 'CodeBuddy second readyCount stays 2')
    same(cbSecond.usageRef, 'CODEBUDDY_AGENT_CB_TWO', 'CodeBuddy second computed usageRef')
    same(cbSecond.env.CODEBUDDY_CONFIG_DIR, cbAccounts['cb-two'], 'CodeBuddy second config dir')
    same(cbSecond.env.HOME, cbAccounts['cb-two'], 'CodeBuddy second HOME')
    same(cbSecond.env.USERPROFILE, cbAccounts['cb-two'], 'CodeBuddy second USERPROFILE')
    same(cbSecond.env.LOCALAPPDATA, join(cbAccounts['cb-two'], 'AppData', 'Local'), 'CodeBuddy second LOCALAPPDATA')
    same(cbSecond.env.APPDATA, join(cbAccounts['cb-two'], 'AppData', 'Roaming'), 'CodeBuddy second APPDATA')
    same(cbSecond.env.EXTRA, 'e', 'CodeBuddy second preserves unrelated env')
    same(cbSecond.env[USAGE_ENV.ref], 'CODEBUDDY_AGENT_CB_TWO', 'CodeBuddy second env usageRef')
    same(cbSecond.env.CODEBUDDY_CONFIG_DIR === cbAccounts['cb-one'], false, 'CodeBuddy second does not retain active config dir')

    const cbThird = applyExternalLoadBalance({ providerId: 'codebuddy', args: cbArgs, env: cbEnv, platform: 'win32' })
    same(cbThird.accountId, 'cb-one', 'CodeBuddy third selection wraps to first ready account')
    same(cbThird.index, 0, 'CodeBuddy third wraps to index 0')

    const cbBadHome = makeDir(ROOT, 'codebuddy-not-ready')
    const cbBadBackup = makeDir(cbBadHome, 'backup')
    const cbBadLogout = makeDir(cbBadHome, 'logout')
    ensureCodebuddyAuth(cbBadBackup, ['win32'])
    writeFileSync(join(codebuddyAuthPath(cbBadBackup, 'win32'), 'abc.2026-12-28.info'), 'backup\n', 'utf8')
    ensureCodebuddyAuth(cbBadLogout, ['win32'])
    writeFileSync(join(codebuddyAuthPath(cbBadLogout, 'win32'), 'Tencent-Cloud.coding-copilot.info'), 'session\n', 'utf8')
    writeFileSync(join(codebuddyAuthPath(cbBadLogout, 'win32'), 'Tencent-Cloud.coding-copilot.info.logout'), 'logout\n', 'utf8')
    writeStore(cbBadHome, 'provider-external-agents.json', {
      version: 1,
      providers: {
        codebuddy: {
          enabled: true, loadBalance: true, active: 'backup',
          accounts: [
            { id: 'backup', source: 'isolated', home: cbBadBackup },
            { id: 'logout', source: 'isolated', home: cbBadLogout },
          ],
        },
      },
    })
    const badEnv = { DSH_HOME: cbBadHome }
    const cbBad = applyExternalLoadBalance({ providerId: 'codebuddy', args: cbArgs, env: badEnv, platform: 'win32' })
    same(cbBad.balanced, false, 'CodeBuddy timestamp backup and .logout-only accounts are not balanced')
    same(cbBad.readyCount, 0, 'CodeBuddy backup and logout accounts count as zero ready')
    same(cbBad.env, badEnv, 'CodeBuddy not-ready keeps env reference')
    same(cbBad.args, cbArgs, 'CodeBuddy not-ready keeps args reference')
    const unknown = applyExternalLoadBalance({ providerId: 'not-a-provider', args: cbArgs, env: badEnv, platform: 'win32' })
    same(unknown.balanced, false, 'unknown external provider stays unbalanced')
    same(unknown.env, badEnv, 'unknown external provider env reference')
  })

  await runSection('7b. Copilot readiness ignores seeded config.json without a login', async () => {
    const home = makeDir(ROOT, 'copilot-seeded')
    const fresh = makeDir(home, 'fresh')
    const logged = makeDir(home, 'logged')
    const users = makeDir(home, 'users')
    const emptyUsers = makeDir(home, 'empty-users')
    const hosts = makeDir(home, 'hosts')
    const auth = makeDir(home, 'auth')
    const tokens = makeDir(home, 'tokens')
    // Every isolated home starts with the plaintext-storage flag seeded by
    // ensureExternalAccountHome(); it is a setting, not proof of login.
    for (const dir of [fresh, logged, users, emptyUsers, hosts, auth, tokens]) writeJson(join(dir, 'config.json'), { storeTokenPlaintext: true })
    writeJson(join(logged, 'config.json'), { storeTokenPlaintext: true, last_logged_in_user: { login: 'ready-user' } })
    writeJson(join(users, 'config.json'), { storeTokenPlaintext: true, logged_in_users: [{ login: 'second-user' }] })
    writeJson(join(emptyUsers, 'config.json'), { storeTokenPlaintext: true, logged_in_users: [], last_logged_in_user: { login: '   ' } })
    writeJson(join(hosts, 'hosts.json'), { 'github.com': { user: 'host-user' } })
    writeJson(join(auth, 'auth.json'), { token: 'present' })
    writeJson(join(tokens, 'config.json'), { storeTokenPlaintext: true, tokens: { 'github.com': { token: 'present' } } })
    const account = (id, dir) => ({ id, label: id, source: 'isolated', system: false, home: dir })
    const freshAccount = account('fresh', fresh)
    const loggedAccount = account('logged', logged)
    const balanceFor = (accounts) => {
      writeStore(home, 'provider-external-agents.json', {
        version: 1,
        providers: { 'github-copilot': { enabled: true, loadBalance: true, active: 'fresh', accounts } },
      })
      const env = { DSH_HOME: home, COPILOT_HOME: fresh, KEEP: 'keep' }
      const result = applyExternalLoadBalance({ providerId: 'github-copilot', args: ['--acp'], env, platform: 'win32' })
      return { result, env }
    }

    const seededOnly = balanceFor([freshAccount, loggedAccount])
    same(seededOnly.result.balanced, false, 'freshly seeded config.json is not a ready Copilot login')
    same(seededOnly.result.readyCount, 1, 'only the real logged-in Copilot account counts as ready')
    same(seededOnly.result.account, undefined, 'the seeded account is never selected')
    same(seededOnly.result.env, seededOnly.env, 'unbalanced selection keeps the env reference')

    const emptyUsersOnly = balanceFor([account('empty-users', emptyUsers), loggedAccount])
    same(emptyUsersOnly.result.balanced, false, 'empty logged_in_users and blank login do not count as ready')
    same(emptyUsersOnly.result.readyCount, 1, 'only the logged-in Copilot account is ready')

    const usersReady = balanceFor([account('users', users), loggedAccount])
    same(usersReady.result.balanced, true, 'logged_in_users[0].login makes a Copilot account ready')
    same(usersReady.result.readyCount, 2, 'logged_in_users account joins the ready set')

    const loggedReady = balanceFor([freshAccount, account('logged', logged), account('users', users)])
    same(loggedReady.result.balanced, true, 'two real logins are balanced while the seeded account is skipped')
    same(loggedReady.result.readyCount, 2, 'seeded account is excluded from readyCount')

    const hostsOnly = balanceFor([account('hosts', hosts), loggedAccount])
    same(hostsOnly.result.balanced, true, 'hosts.json alone proves a Copilot login')
    same(hostsOnly.result.readyCount, 2, 'hosts.json account is ready')

    const authOnly = balanceFor([account('auth', auth), loggedAccount])
    same(authOnly.result.balanced, true, 'auth.json alone proves a Copilot login')
    same(authOnly.result.readyCount, 2, 'auth.json account is ready')

    const seededAgainstHosts = balanceFor([freshAccount, account('hosts', hosts)])
    same(seededAgainstHosts.result.balanced, false, 'seed-only account is not ready even next to hosts.json')
    same(seededAgainstHosts.result.readyCount, 1, 'only the hosts.json account is ready')
    same(seededAgainstHosts.result.accountId, undefined, 'no account is selected when only one is ready')

    const tokensOnly = balanceFor([account('tokens', tokens), loggedAccount])
    same(tokensOnly.result.balanced, true, 'a non-empty tokens entry proves a Copilot login')
    same(tokensOnly.result.readyCount, 2, 'tokens account is ready')

    const seededAgainstTokens = balanceFor([freshAccount, account('tokens', tokens)])
    same(seededAgainstTokens.result.balanced, false, 'seed-only account stays unready next to a token-bearing config')
    same(seededAgainstTokens.result.readyCount, 1, 'only the token-bearing config is ready')
  })

  await runSection('8. real agy-acp-proxy.js child processes rotate accounts', async () => {
    const home = makeDir(ROOT, 'proxy-google')
    const one = makeDir(home, 'account-one')
    const two = makeDir(home, 'account-two')
    writeStore(home, 'provider-google-accounts.json', {
      version: 1, loadBalance: true, active: 'g-one',
      accounts: [
        { id: 'g-one', dir: one, source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_G_ONE' },
        { id: 'g-two', dir: two, source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_G_TWO' },
        { id: 'g-missing', dir: join(home, 'missing'), source: 'isolated', usageRef: 'GOOGLE_AI_PLAN_MISSING' },
      ],
    })
    const captureLog = join(home, 'captures.ndjson')
    writeFileSync(captureLog, '', 'utf8')
    const env = cleanEnv({
      DSH_HOME: home,
      BALANCE_CAPTURE_LOG: captureLog,
      DSH_PROVIDER_HUB_USAGE_PROVIDER: 'google-ai-plan',
      DSH_PROVIDER_HUB_USAGE_SPOOL: join(home, 'spool'),
    })
    for (let round = 1; round <= 3; round += 1) {
      runProxy(AGY_PROXY, { fakeCli, cliArgs: [] }, env, `agy proxy round ${round}`)
    }
    const captures = readCaptures(captureLog)
    same(captures.length, 3, 'three real agy proxy processes produced three captures')
    deep(captures.map((capture) => capture.env.HOME), [one, two, one], 'agy proxy rotates HOME one,two,one')
    deep(captures.map((capture) => capture.env.ANTIGRAVITY_GEMINI_DIR), [join(one, '.gemini'), join(two, '.gemini'), join(one, '.gemini')], 'agy proxy rotates gemini dirs')
    deep(captures.map((capture) => capture.env.ANTIGRAVITY_APP_DATA_DIR), [join(one, '.app'), join(two, '.app'), join(one, '.app')], 'agy proxy rotates app data dirs')
    deep(captures.map((capture) => capture.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE), ['1', '1', '1'], 'agy proxy forces file token storage for isolated accounts')
    deep(captures.map((capture) => capture.env.DSH_PROVIDER_HUB_USAGE_REF), ['GOOGLE_AI_PLAN_G_ONE', 'GOOGLE_AI_PLAN_G_TWO', 'GOOGLE_AI_PLAN_G_ONE'], 'agy proxy rotates usage refs')
    deep(captures.map((capture) => capture.argv), [
      ['--gemini-dir', join(one, '.gemini'), '--app-data-dir', 'antigravity-cli'],
      ['--gemini-dir', join(two, '.gemini'), '--app-data-dir', 'antigravity-cli'],
      ['--gemini-dir', join(one, '.gemini'), '--app-data-dir', 'antigravity-cli'],
    ], 'agy proxy passes matching directory flags to each child')
    deep(residueIn(home), [], 'agy proxy leaves no lock or temp residue')
  })

  await runSection('9. real grok-acp-proxy.js child processes rotate GROK_HOME', async () => {
    const home = makeDir(ROOT, 'proxy-grok')
    const one = makeDir(home, 'account-one')
    const two = makeDir(home, 'account-two')
    writeFileSync(join(one, 'auth.json'), '{"token":"one"}\n', 'utf8')
    writeFileSync(join(two, 'auth.json'), '{"token":"two"}\n', 'utf8')
    writeStore(home, 'provider-agent-accounts.json', {
      version: 1, loadBalance: true,
      accounts: [
        { id: 'grok-one', label: 'One', home: one, active: true, usageRef: 'GROK_BUILD_OAUTH_ONE' },
        { id: 'grok-two', label: 'Two', home: two, active: false, usageRef: 'GROK_BUILD_OAUTH_TWO' },
      ],
    })
    const captureLog = join(home, 'captures.ndjson')
    writeFileSync(captureLog, '', 'utf8')
    const env = cleanEnv({
      DSH_HOME: home,
      BALANCE_CAPTURE_LOG: captureLog,
      GROK_HOME: one,
      DSH_PROVIDER_HUB_USAGE_PROVIDER: 'grok-build',
      DSH_PROVIDER_HUB_USAGE_SPOOL: join(home, 'spool'),
    })
    for (let round = 1; round <= 3; round += 1) {
      runProxy(GROK_PROXY, { fakeCli, cliArgs: [] }, env, `grok proxy round ${round}`)
    }
    const captures = readCaptures(captureLog)
    same(captures.length, 3, 'three real grok proxy processes produced three captures')
    deep(captures.map((capture) => capture.env.GROK_HOME), [one, two, one], 'grok proxy rotates GROK_HOME one,two,one')
    deep(residueIn(home), [], 'grok proxy leaves no lock or temp residue')
  })

  await runSection('10. real external-acp-proxy.js child processes rotate CodeBuddy isolation env', async () => {
    const home = makeDir(ROOT, 'proxy-external')
    const cbAccounts = {}
    for (const id of ['cb-one', 'cb-two', 'cb-backup', 'cb-logout']) cbAccounts[id] = makeDir(home, id)
    const platform = process.platform
    function authPath(accountHome, targetPlatform) {
      if (targetPlatform === 'win32') return join(accountHome, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
      if (targetPlatform === 'darwin') return join(accountHome, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
      return join(accountHome, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    }
    for (const id of ['cb-one', 'cb-two']) {
      for (const targetPlatform of new Set([platform, 'win32'])) {
        mkdirSync(authPath(cbAccounts[id], targetPlatform), { recursive: true })
        writeFileSync(join(authPath(cbAccounts[id], targetPlatform), 'Tencent-Cloud.coding-copilot.info'), 'session\n', 'utf8')
      }
    }
    for (const targetPlatform of new Set([platform, 'win32'])) {
      mkdirSync(authPath(cbAccounts['cb-backup'], targetPlatform), { recursive: true })
      writeFileSync(join(authPath(cbAccounts['cb-backup'], targetPlatform), 'abc.2026-12-28.info'), 'backup\n', 'utf8')
      mkdirSync(authPath(cbAccounts['cb-logout'], targetPlatform), { recursive: true })
      writeFileSync(join(authPath(cbAccounts['cb-logout'], targetPlatform), 'Tencent-Cloud.coding-copilot.info'), 'session\n', 'utf8')
      writeFileSync(join(authPath(cbAccounts['cb-logout'], targetPlatform), 'Tencent-Cloud.coding-copilot.info.logout'), 'logout\n', 'utf8')
    }
    writeStore(home, 'provider-external-agents.json', {
      version: 1,
      providers: {
        codebuddy: {
          enabled: true, loadBalance: true, active: 'cb-one',
          accounts: [
            { id: 'cb-one', label: 'One', source: 'isolated', system: false, home: cbAccounts['cb-one'] },
            { id: 'cb-two', label: 'Two', source: 'isolated', system: false, home: cbAccounts['cb-two'] },
            { id: 'cb-backup', label: 'Backup', source: 'isolated', system: false, home: cbAccounts['cb-backup'] },
            { id: 'cb-logout', label: 'Logout', source: 'isolated', system: false, home: cbAccounts['cb-logout'] },
          ],
        },
      },
    })
    const captureLog = join(home, 'captures.ndjson')
    writeFileSync(captureLog, '', 'utf8')
    const env = cleanEnv({
      DSH_HOME: home,
      BALANCE_CAPTURE_LOG: captureLog,
      CODEBUDDY_CONFIG_DIR: cbAccounts['cb-one'],
      HOME: cbAccounts['cb-one'],
      USERPROFILE: cbAccounts['cb-one'],
      ...(platform === 'win32'
        ? {
          LOCALAPPDATA: join(cbAccounts['cb-one'], 'AppData', 'Local'),
          APPDATA: join(cbAccounts['cb-one'], 'AppData', 'Roaming'),
        }
        : {}),
      DSH_PROVIDER_HUB_USAGE_PROVIDER: 'codebuddy',
      DSH_PROVIDER_HUB_USAGE_SPOOL: join(home, 'spool'),
    })
    for (let round = 1; round <= 3; round += 1) {
      runProxy(EXTERNAL_PROXY, { fakeCli, cliArgs: [] }, env, `external proxy round ${round}`)
    }
    const captures = readCaptures(captureLog)
    same(captures.length, 3, 'three real external proxy processes produced three captures')
    deep(captures.map((capture) => capture.env.CODEBUDDY_CONFIG_DIR), [cbAccounts['cb-one'], cbAccounts['cb-two'], cbAccounts['cb-one']], 'external proxy rotates CODEBUDDY_CONFIG_DIR')
    deep(captures.map((capture) => capture.env.HOME), [cbAccounts['cb-one'], cbAccounts['cb-two'], cbAccounts['cb-one']], 'external proxy rotates HOME')
    deep(captures.map((capture) => capture.env.USERPROFILE), [cbAccounts['cb-one'], cbAccounts['cb-two'], cbAccounts['cb-one']], 'external proxy rotates USERPROFILE')
    deep(captures.map((capture) => capture.env.DSH_PROVIDER_HUB_USAGE_REF), ['CODEBUDDY_AGENT_CB_ONE', 'CODEBUDDY_AGENT_CB_TWO', 'CODEBUDDY_AGENT_CB_ONE'], 'external proxy rotates usage refs')
    if (platform === 'win32') {
      deep(captures.map((capture) => capture.env.LOCALAPPDATA), [join(cbAccounts['cb-one'], 'AppData', 'Local'), join(cbAccounts['cb-two'], 'AppData', 'Local'), join(cbAccounts['cb-one'], 'AppData', 'Local')], 'external proxy rotates win32 LOCALAPPDATA')
      deep(captures.map((capture) => capture.env.APPDATA), [join(cbAccounts['cb-one'], 'AppData', 'Roaming'), join(cbAccounts['cb-two'], 'AppData', 'Roaming'), join(cbAccounts['cb-one'], 'AppData', 'Roaming')], 'external proxy rotates win32 APPDATA')
    }
    deep(residueIn(home), [], 'external proxy leaves no lock or temp residue')
  })

  await runSection('11. custom ACP Agent balance helper and real external-acp-proxy.js rotation', async () => {
    const customAccounts = (homeOneValue, homeTwoValue, providerId) => {
      const prefix = providerId.replace(/[^a-z0-9]+/gi, '_').toUpperCase()
      return [
        { id: 'host', label: '默认环境', source: 'synced', system: false, home: '', usageRef: `${prefix}_AGENT_SYSTEM` },
        { id: 'acct-one', label: 'One', source: 'isolated', system: false, home: homeOneValue, usageRef: `${prefix}_AGENT_ACCT_ONE` },
        { id: 'acct-two', label: 'Two', source: 'isolated', system: false, home: homeTwoValue, usageRef: `${prefix}_AGENT_ACCT_TWO` },
      ]
    }
    const customProvider = (name, mode, envVar, homeOneValue, homeTwoValue, loadBalance = true) => ({
      'custom-acp': {
        custom: true,
        enabled: true,
        name,
        summary: '',
        command: 'fake-custom-acp',
        acpArgs: [],
        staticEnv: {},
        loginCommandText: '',
        isolation: { mode, envVar },
        active: 'acct-one',
        accounts: customAccounts(homeOneValue, homeTwoValue, 'custom-acp'),
        dismissedHost: false,
        loadBalance,
      },
    })

    // 11a. isolationMode=env: host + 2 isolated accounts rotate with env undo/inject and usage refs.
    const envHome = makeDir(ROOT, 'custom-balance-env')
    const envOne = makeDir(envHome, 'acct-one')
    const envTwo = makeDir(envHome, 'acct-two')
    writeStore(envHome, 'provider-external-agents.json', { version: 1, managedRouteKeys: [], providers: customProvider('Custom Env', 'env', 'MY_CUSTOM_HOME', envOne, envTwo) })
    const envBase = {
      DSH_HOME: envHome,
      MY_CUSTOM_HOME: envOne,
      CUSTOM_STATIC_FLAG: 'env-static',
      CUSTOM_STATIC_ONLY: 'keep',
      EXTRA: 'keep-env',
    }
    const customArgs = ['--acp', '--custom-agent']
    const e1 = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: envBase, platform: process.platform })
    same(e1.balanced, true, 'custom env first selection is balanced')
    same(e1.accountId, 'host', 'custom env first selection is host')
    same(e1.index, 0, 'custom env first index is 0')
    same(e1.readyCount, 3, 'custom env readyCount counts host plus two existing isolated homes')
    same(e1.usageRef, 'CUSTOM_ACP_AGENT_SYSTEM', 'custom env host usageRef')
    same(e1.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_SYSTEM', 'custom env host env usageRef')
    notOk(Object.prototype.hasOwnProperty.call(e1.env, 'MY_CUSTOM_HOME'), 'custom env host selection removes active MY_CUSTOM_HOME')
    same(e1.env.CUSTOM_STATIC_FLAG, 'env-static', 'custom env host selection keeps static flag')
    same(e1.env.CUSTOM_STATIC_ONLY, 'keep', 'custom env host selection keeps static only flag')
    same(e1.env.EXTRA, 'keep-env', 'custom env host selection keeps unrelated env')
    notOk(e1.env === envBase, 'custom env balanced env is a copy')
    same(e1.args, customArgs, 'custom env keeps args reference')

    const e2 = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: envBase, platform: process.platform })
    same(e2.balanced, true, 'custom env second selection is balanced')
    same(e2.accountId, 'acct-one', 'custom env second selection is acct-one')
    same(e2.index, 1, 'custom env second index is 1')
    same(e2.usageRef, 'CUSTOM_ACP_AGENT_ACCT_ONE', 'custom env acct-one usageRef')
    same(e2.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_ACCT_ONE', 'custom env acct-one env usageRef')
    same(e2.env.MY_CUSTOM_HOME, envOne, 'custom env injects acct-one custom env var')
    same(e2.env.CUSTOM_STATIC_FLAG, 'env-static', 'custom env acct-one keeps static flag')
    same(e2.env.EXTRA, 'keep-env', 'custom env acct-one keeps unrelated env')

    const e3 = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: envBase, platform: process.platform })
    same(e3.balanced, true, 'custom env third selection is balanced')
    same(e3.accountId, 'acct-two', 'custom env third selection is acct-two')
    same(e3.index, 2, 'custom env third index is 2')
    same(e3.usageRef, 'CUSTOM_ACP_AGENT_ACCT_TWO', 'custom env acct-two usageRef')
    same(e3.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_ACCT_TWO', 'custom env acct-two env usageRef')
    same(e3.env.MY_CUSTOM_HOME, envTwo, 'custom env injects acct-two custom env var')
    same(e3.env.CUSTOM_STATIC_FLAG, 'env-static', 'custom env acct-two keeps static flag')
    same(e3.env.EXTRA, 'keep-env', 'custom env acct-two keeps unrelated env')

    const e4 = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: envBase, platform: process.platform })
    same(e4.balanced, true, 'custom env fourth selection wraps')
    same(e4.accountId, 'host', 'custom env fourth selection wraps to host')
    same(e4.index, 0, 'custom env fourth index wraps to 0')
    notOk(Object.prototype.hasOwnProperty.call(e4.env, 'MY_CUSTOM_HOME'), 'custom env wrapped host selection removes MY_CUSTOM_HOME again')
    same(e4.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_SYSTEM', 'custom env wrapped host restores system usageRef')
    const envCursor = JSON.parse(readFileSync(balanceStatePath(envBase), 'utf8'))
    same(envCursor.cursors['custom-acp'], 1, 'custom env persistent cursor advances to 1 after four host/one/two/host calls')
    ok(typeof envCursor.updatedAt === 'number' && envCursor.updatedAt > 0, 'custom env cursor state records updatedAt')

    // 11b. isolationMode=home: HOME/USERPROFILE undo for host and inject for isolated accounts.
    const homeRoot = makeDir(ROOT, 'custom-balance-home')
    const homeOne = makeDir(homeRoot, 'home-one')
    const homeTwo = makeDir(homeRoot, 'home-two')
    writeStore(homeRoot, 'provider-external-agents.json', { version: 1, managedRouteKeys: [], providers: customProvider('Custom Home', 'home', '', homeOne, homeTwo) })
    const homeBase = {
      DSH_HOME: homeRoot,
      HOME: homeOne,
      USERPROFILE: homeOne,
      CUSTOM_STATIC_FLAG: 'home-static',
      EXTRA: 'keep-home',
    }
    const h1 = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: homeBase, platform: process.platform })
    same(h1.balanced, true, 'custom home first selection is balanced')
    same(h1.accountId, 'host', 'custom home first selection is host')
    same(h1.readyCount, 3, 'custom home readyCount counts host plus two existing isolated homes')
    same(h1.usageRef, 'CUSTOM_ACP_AGENT_SYSTEM', 'custom home host usageRef')
    ok(h1.env.HOME !== homeOne && h1.env.HOME !== homeTwo, 'custom home host selection undoes active HOME override')
    ok(h1.env.USERPROFILE !== homeOne && h1.env.USERPROFILE !== homeTwo, 'custom home host selection undoes active USERPROFILE override')
    same(h1.env.CUSTOM_STATIC_FLAG, 'home-static', 'custom home host selection keeps static flag')
    same(h1.env.EXTRA, 'keep-home', 'custom home host selection keeps unrelated env')
    notOk(h1.env === homeBase, 'custom home balanced env is a copy')
    same(h1.args, customArgs, 'custom home keeps args reference')

    const h2 = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: homeBase, platform: process.platform })
    same(h2.balanced, true, 'custom home second selection is balanced')
    same(h2.accountId, 'acct-one', 'custom home second selection is acct-one')
    same(h2.index, 1, 'custom home second index is 1')
    same(h2.usageRef, 'CUSTOM_ACP_AGENT_ACCT_ONE', 'custom home acct-one usageRef')
    same(h2.env.HOME, homeOne, 'custom home injects acct-one HOME')
    same(h2.env.USERPROFILE, homeOne, 'custom home injects acct-one USERPROFILE')
    same(h2.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_ACCT_ONE', 'custom home acct-one env usageRef')
    same(h2.env.CUSTOM_STATIC_FLAG, 'home-static', 'custom home acct-one keeps static flag')

    const h3 = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: homeBase, platform: process.platform })
    same(h3.balanced, true, 'custom home third selection is balanced')
    same(h3.accountId, 'acct-two', 'custom home third selection is acct-two')
    same(h3.index, 2, 'custom home third index is 2')
    same(h3.usageRef, 'CUSTOM_ACP_AGENT_ACCT_TWO', 'custom home acct-two usageRef')
    same(h3.env.HOME, homeTwo, 'custom home injects acct-two HOME')
    same(h3.env.USERPROFILE, homeTwo, 'custom home injects acct-two USERPROFILE')
    same(h3.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_ACCT_TWO', 'custom home acct-two env usageRef')
    same(h3.env.EXTRA, 'keep-home', 'custom home acct-two keeps unrelated env')

    const h4 = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: homeBase, platform: process.platform })
    same(h4.accountId, 'host', 'custom home fourth selection wraps to host')
    same(h4.index, 0, 'custom home fourth index wraps to 0')
    ok(h4.env.HOME !== homeOne && h4.env.HOME !== homeTwo, 'custom home wrapped host selection removes isolated HOME')
    same(h4.env.HOME, h1.env.HOME, 'custom home wrapped host restores same host HOME as first call')
    same(h4.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_SYSTEM', 'custom home wrapped host restores system usageRef')

    // 11c. isolationMode=none and loadBalance=false keep original env/args references and balanced=false.
    const noneRoot = makeDir(ROOT, 'custom-balance-none')
    const noneOne = makeDir(noneRoot, 'none-one')
    const noneTwo = makeDir(noneRoot, 'none-two')
    writeStore(noneRoot, 'provider-external-agents.json', { version: 1, managedRouteKeys: [], providers: customProvider('Custom None', 'none', '', noneOne, noneTwo, true) })
    const noneBase = { DSH_HOME: noneRoot, MY_CUSTOM_HOME: 'unchanged', EXTRA: 'keep-none' }
    const noneResult = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: noneBase, platform: process.platform })
    same(noneResult.balanced, false, 'custom isolationMode=none is never balanced')
    same(noneResult.env, noneBase, 'custom isolationMode=none keeps original env reference')
    same(noneResult.args, customArgs, 'custom isolationMode=none keeps args reference')
    same(noneResult.accountId, undefined, 'custom isolationMode=none returns no accountId')
    same(noneResult.usageRef, undefined, 'custom isolationMode=none returns no usageRef')

    const offRoot = makeDir(ROOT, 'custom-balance-off')
    const offOne = makeDir(offRoot, 'off-one')
    const offTwo = makeDir(offRoot, 'off-two')
    writeStore(offRoot, 'provider-external-agents.json', { version: 1, managedRouteKeys: [], providers: customProvider('Custom Off', 'env', 'MY_CUSTOM_HOME', offOne, offTwo, false) })
    const offBase = { DSH_HOME: offRoot, MY_CUSTOM_HOME: offOne, EXTRA: 'keep-off' }
    const offResult = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: offBase, platform: process.platform })
    same(offResult.balanced, false, 'custom provider with loadBalance=false is not balanced')
    same(offResult.env, offBase, 'custom loadBalance=false keeps original env reference')
    same(offResult.args, customArgs, 'custom loadBalance=false keeps args reference')
    same(offResult.accountId, undefined, 'custom loadBalance=false returns no accountId')
    same(offResult.readyCount, 0, 'custom loadBalance=false leaves readyCount zero')

    // 11d. Real external-acp-proxy.js children rotate a custom env-isolated Agent across 3 rounds.
    const proxyHome = makeDir(ROOT, 'custom-balance-proxy')
    const proxyOne = makeDir(proxyHome, 'proxy-one')
    const proxyTwo = makeDir(proxyHome, 'proxy-two')
    writeStore(proxyHome, 'provider-external-agents.json', {
      version: 1,
      managedRouteKeys: [],
      providers: customProvider('Custom Proxy', 'env', 'MY_CUSTOM_HOME', proxyOne, proxyTwo, true),
    })
    const captureLog = join(proxyHome, 'captures.ndjson')
    writeFileSync(captureLog, '', 'utf8')
    const proxyEnv = cleanEnv({
      DSH_HOME: proxyHome,
      BALANCE_CAPTURE_LOG: captureLog,
      MY_CUSTOM_HOME: proxyOne,
      CUSTOM_STATIC_FLAG: 'proxy-static',
      CUSTOM_STATIC_ONLY: 'proxy-only',
      [USAGE_ENV.provider]: 'custom-acp',
      [USAGE_ENV.spool]: join(proxyHome, 'spool'),
    })
    for (let round = 1; round <= 3; round += 1) {
      runProxy(EXTERNAL_PROXY, { fakeCli, cliArgs: ['--custom-agent'] }, proxyEnv, `custom external proxy round ${round}`)
    }
    const customCaptures = readCaptures(captureLog)
    same(customCaptures.length, 3, 'three real custom external proxy processes produced three captures')
    deep(customCaptures.map((capture) => capture.env[USAGE_ENV.ref]), [
      'CUSTOM_ACP_AGENT_SYSTEM',
      'CUSTOM_ACP_AGENT_ACCT_ONE',
      'CUSTOM_ACP_AGENT_ACCT_TWO',
    ], 'custom proxy rotates USAGE_ENV.ref through host, acct-one, acct-two')
    same('MY_CUSTOM_HOME' in customCaptures[0].env, false, 'custom proxy host round removes MY_CUSTOM_HOME')
    deep(customCaptures.slice(1).map((capture) => capture.env.MY_CUSTOM_HOME), [proxyOne, proxyTwo], 'custom proxy rotates MY_CUSTOM_HOME for isolated rounds')
    deep(customCaptures.map((capture) => capture.env.CUSTOM_STATIC_FLAG), ['proxy-static', 'proxy-static', 'proxy-static'], 'custom proxy preserves staticEnv CUSTOM_STATIC_FLAG')
    deep(customCaptures.map((capture) => capture.env.CUSTOM_STATIC_ONLY), ['proxy-only', 'proxy-only', 'proxy-only'], 'custom proxy preserves staticEnv CUSTOM_STATIC_ONLY')
    deep(customCaptures.map((capture) => capture.argv), [['--custom-agent'], ['--custom-agent'], ['--custom-agent']], 'custom proxy forwards launch args unchanged')
    deep(residueIn(proxyHome), [], 'custom proxy leaves no lock or temp residue')
    same(existsSync(join(proxyHome, 'provider-active-leases')), false, 'custom proxy releases active account leases on exit')

    // 11e. isolationMode=home-full: host restores host HOME/USERPROFILE/APPDATA/LOCALAPPDATA and clears XDG keys.
    const fullHome = makeDir(ROOT, 'custom-balance-full')
    const fullOne = makeDir(fullHome, 'full-one')
    const fullTwo = makeDir(fullHome, 'full-two')
    writeStore(fullHome, 'provider-external-agents.json', {
      version: 1, managedRouteKeys: [],
      providers: customProvider('Custom Full', 'home-full', '', fullOne, fullTwo, true),
    })
    const hostHome = userInfo().homedir
    const fullEnvFor = (home) => ({
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_CACHE_HOME: join(home, '.cache'),
      APPDATA: join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(home, 'AppData', 'Local'),
    })
    const hostAppData = join(hostHome, 'AppData', 'Roaming')
    const hostLocalAppData = join(hostHome, 'AppData', 'Local')
    const fullBase = {
      DSH_HOME: fullHome,
      ...fullEnvFor(fullOne),
      CUSTOM_STATIC_FLAG: 'full-static',
      EXTRA: 'keep-full',
    }
    const fullFirst = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: fullBase, platform: 'win32' })
    same(fullFirst.balanced, true, 'home-full host first selection is balanced')
    same(fullFirst.accountId, 'host', 'home-full first selection is host')
    same(fullFirst.index, 0, 'home-full first index is 0')
    same(fullFirst.readyCount, 3, 'home-full readyCount counts host plus two isolated accounts')
    same(fullFirst.usageRef, 'CUSTOM_ACP_AGENT_SYSTEM', 'home-full host usageRef')
    same(fullFirst.env.HOME, hostHome, 'home-full host selection restores host HOME')
    same(fullFirst.env.USERPROFILE, hostHome, 'home-full host selection restores host USERPROFILE')
    same(fullFirst.env.APPDATA, hostAppData, 'home-full host selection restores host APPDATA')
    same(fullFirst.env.LOCALAPPDATA, hostLocalAppData, 'home-full host selection restores host LOCALAPPDATA')
    for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
      notOk(Object.prototype.hasOwnProperty.call(fullFirst.env, key), `home-full host selection removes ${key}`)
    }
    same(fullFirst.env.CUSTOM_STATIC_FLAG, 'full-static', 'home-full host selection keeps static flag')
    same(fullFirst.env.EXTRA, 'keep-full', 'home-full host selection keeps unrelated env')
    same(fullFirst.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_SYSTEM', 'home-full host selection sets system usageRef')
    notOk(fullFirst.env === fullBase, 'home-full balanced env is a copy')

    const fullSecond = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: fullBase, platform: 'win32' })
    same(fullSecond.balanced, true, 'home-full second selection is balanced')
    same(fullSecond.accountId, 'acct-one', 'home-full second selection is acct-one')
    same(fullSecond.index, 1, 'home-full second index is 1')
    same(fullSecond.usageRef, 'CUSTOM_ACP_AGENT_ACCT_ONE', 'home-full acct-one usageRef')
    deep(Object.fromEntries(Object.keys(fullEnvFor(fullOne)).map((key) => [key, fullSecond.env[key]])), fullEnvFor(fullOne), 'home-full acct-one injects all 7 isolation env keys')
    same(fullSecond.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_ACCT_ONE', 'home-full acct-one USAGE_ENV.ref')
    same(fullSecond.env.CUSTOM_STATIC_FLAG, 'full-static', 'home-full acct-one keeps static flag')
    same(fullSecond.env.EXTRA, 'keep-full', 'home-full acct-one keeps unrelated env')

    const fullThird = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: fullBase, platform: 'win32' })
    same(fullThird.balanced, true, 'home-full third selection is balanced')
    same(fullThird.accountId, 'acct-two', 'home-full third selection is acct-two')
    same(fullThird.index, 2, 'home-full third index is 2')
    same(fullThird.usageRef, 'CUSTOM_ACP_AGENT_ACCT_TWO', 'home-full acct-two usageRef')
    deep(Object.fromEntries(Object.keys(fullEnvFor(fullTwo)).map((key) => [key, fullThird.env[key]])), fullEnvFor(fullTwo), 'home-full acct-two injects all 7 isolation env keys')
    same(fullThird.env[USAGE_ENV.ref], 'CUSTOM_ACP_AGENT_ACCT_TWO', 'home-full acct-two USAGE_ENV.ref')
    same(fullThird.env.CUSTOM_STATIC_ONLY, undefined, 'home-full acct-two does not invent missing static keys')

    const fullFourth = applyExternalLoadBalance({ providerId: 'custom-acp', args: customArgs, env: fullBase, platform: 'win32' })
    same(fullFourth.balanced, true, 'home-full fourth selection wraps')
    same(fullFourth.accountId, 'host', 'home-full fourth selection wraps to host')
    same(fullFourth.index, 0, 'home-full fourth index wraps to 0')
    same(fullFourth.usageRef, 'CUSTOM_ACP_AGENT_SYSTEM', 'home-full wrapped host usageRef')
    same(fullFourth.env.HOME, hostHome, 'home-full wrapped host restores HOME again')
    same(fullFourth.env.USERPROFILE, hostHome, 'home-full wrapped host restores USERPROFILE again')
    same(fullFourth.env.APPDATA, hostAppData, 'home-full wrapped host restores APPDATA again')
    same(fullFourth.env.LOCALAPPDATA, hostLocalAppData, 'home-full wrapped host restores LOCALAPPDATA again')
    for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
      notOk(Object.prototype.hasOwnProperty.call(fullFourth.env, key), `home-full wrapped host removes ${key}`)
    }
    const fullCursor = JSON.parse(readFileSync(balanceStatePath(fullBase), 'utf8'))
    same(fullCursor.cursors['custom-acp'], 1, 'home-full cursor persists after host/acct-one/acct-two/host cycle')

    // 11f. Real external-acp-proxy.js children rotate a home-full custom Agent through 4 rounds and clean up.
    const fullProxyHome = makeDir(ROOT, 'custom-balance-full-proxy')
    const fullProxyOne = makeDir(fullProxyHome, 'proxy-one')
    const fullProxyTwo = makeDir(fullProxyHome, 'proxy-two')
    writeStore(fullProxyHome, 'provider-external-agents.json', {
      version: 1, managedRouteKeys: [],
      providers: customProvider('Custom Full Proxy', 'home-full', '', fullProxyOne, fullProxyTwo, true),
    })
    const fullCaptureLog = join(fullProxyHome, 'captures.ndjson')
    writeFileSync(fullCaptureLog, '', 'utf8')
    const fullProxyEnv = cleanEnv({
      DSH_HOME: fullProxyHome,
      BALANCE_CAPTURE_LOG: fullCaptureLog,
      ...fullEnvFor(fullProxyOne),
      CUSTOM_STATIC_FLAG: 'full-proxy-static',
      CUSTOM_STATIC_ONLY: 'full-proxy-only',
      [USAGE_ENV.provider]: 'custom-acp',
      [USAGE_ENV.spool]: join(fullProxyHome, 'spool'),
    })
    // home-full only isolates APPDATA/LOCALAPPDATA on win32; this real proxy
    // runs on the host platform, so seed and assert those two only there.
    if (process.platform !== 'win32') {
      delete fullProxyEnv.APPDATA
      delete fullProxyEnv.LOCALAPPDATA
    }
    for (let round = 1; round <= 4; round += 1) {
      runProxy(EXTERNAL_PROXY, { fakeCli, cliArgs: ['--home-full'] }, fullProxyEnv, `home-full external proxy round ${round}`)
    }
    const fullCaptures = readCaptures(fullCaptureLog)
    same(fullCaptures.length, 4, 'four real home-full external proxy processes produced four captures')
    deep(fullCaptures.map((capture) => capture.env[USAGE_ENV.ref]), [
      'CUSTOM_ACP_AGENT_SYSTEM',
      'CUSTOM_ACP_AGENT_ACCT_ONE',
      'CUSTOM_ACP_AGENT_ACCT_TWO',
      'CUSTOM_ACP_AGENT_SYSTEM',
    ], 'home-full real proxy rotates USAGE_ENV.ref host/acct-one/acct-two/host')
    deep(fullCaptures.map((capture) => capture.env.HOME), [hostHome, fullProxyOne, fullProxyTwo, hostHome], 'home-full real proxy rotates HOME and restores host on rounds 1/4')
    deep(fullCaptures.map((capture) => capture.env.USERPROFILE), [hostHome, fullProxyOne, fullProxyTwo, hostHome], 'home-full real proxy rotates USERPROFILE and restores host on rounds 1/4')
    if (process.platform === 'win32') {
      deep(fullCaptures.map((capture) => capture.env.APPDATA), [
        hostAppData,
        join(fullProxyOne, 'AppData', 'Roaming'),
        join(fullProxyTwo, 'AppData', 'Roaming'),
        hostAppData,
      ], 'home-full real proxy rotates APPDATA and restores host on rounds 1/4')
      deep(fullCaptures.map((capture) => capture.env.LOCALAPPDATA), [
        hostLocalAppData,
        join(fullProxyOne, 'AppData', 'Local'),
        join(fullProxyTwo, 'AppData', 'Local'),
        hostLocalAppData,
      ], 'home-full real proxy rotates LOCALAPPDATA and restores host on rounds 1/4')
    } else {
      deep(fullCaptures.map((capture) => capture.env.APPDATA ?? null), [null, null, null, null], 'home-full real proxy on non-Windows never injects APPDATA')
      deep(fullCaptures.map((capture) => capture.env.LOCALAPPDATA ?? null), [null, null, null, null], 'home-full real proxy on non-Windows never injects LOCALAPPDATA')
    }
    deep(fullCaptures.map((capture) => capture.env.XDG_CONFIG_HOME ?? null), [
      null,
      join(fullProxyOne, '.config'),
      join(fullProxyTwo, '.config'),
      null,
    ], 'home-full real proxy sets XDG_CONFIG_HOME for isolated rounds and clears it for host rounds')
    deep(fullCaptures.map((capture) => capture.env.XDG_DATA_HOME ?? null), [
      null,
      join(fullProxyOne, '.local', 'share'),
      join(fullProxyTwo, '.local', 'share'),
      null,
    ], 'home-full real proxy sets XDG_DATA_HOME for isolated rounds and clears it for host rounds')
    deep(fullCaptures.map((capture) => capture.env.XDG_CACHE_HOME ?? null), [
      null,
      join(fullProxyOne, '.cache'),
      join(fullProxyTwo, '.cache'),
      null,
    ], 'home-full real proxy sets XDG_CACHE_HOME for isolated rounds and clears it for host rounds')
    for (const hostIndex of [0, 3]) {
      for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
        notOk(key in fullCaptures[hostIndex].env, `home-full real proxy host round ${hostIndex + 1} omits ${key} from child env`)
      }
    }
    deep(fullCaptures.map((capture) => capture.env.CUSTOM_STATIC_FLAG), Array(4).fill('full-proxy-static'), 'home-full real proxy preserves staticEnv across all rounds')
    deep(fullCaptures.map((capture) => capture.env.CUSTOM_STATIC_ONLY), Array(4).fill('full-proxy-only'), 'home-full real proxy preserves secondary staticEnv across all rounds')
    deep(fullCaptures.map((capture) => capture.argv), Array(4).fill(['--home-full']), 'home-full real proxy forwards launch args unchanged')
    deep(residueIn(fullProxyHome), [], 'home-full real proxy leaves no lock or temp residue')
    same(existsSync(join(fullProxyHome, 'provider-active-leases')), false, 'home-full real proxy releases active account leases on exit')
  })
}

const fakeCli = join(ROOT, 'fake-balance-cli.mjs')
writeFileSync(fakeCli, [
  "import { appendFileSync } from 'node:fs'",
  "const keys = ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'CODEBUDDY_CONFIG_DIR', 'GROK_HOME', 'GROK_AUTO_COMPACT_THRESHOLD_PERCENT', 'ANTIGRAVITY_GEMINI_DIR', 'ANTIGRAVITY_APP_DATA_DIR', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', 'MY_CUSTOM_HOME', 'CUSTOM_STATIC_FLAG', 'CUSTOM_STATIC_ONLY', 'DSH_PROVIDER_HUB_USAGE_REF']",
  'const env = {}',
  'for (const key of keys) if (key in process.env) env[key] = process.env[key]',
  "appendFileSync(process.env.BALANCE_CAPTURE_LOG, JSON.stringify({ argv: process.argv.slice(2), env }) + '\\n')",
  'process.stdin.resume()',
  "process.stdin.on('end', () => process.exit(0))",
  'setTimeout(() => process.exit(0), 5000).unref()',
].join('\n'), 'utf8')

try {
  await main()
} catch (error) {
  console.error('')
  console.error(`FAILED after ${checks} passed assertions (${sections.length} completed sections)`)
  console.error(error?.stack ?? error)
  process.exitCode = 1
} finally {
  await sleep(100)
  try {
    rmSync(ROOT, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  } catch (error) {
    console.error(`WARN: temp dir cleanup failed: ${ROOT}: ${error?.message ?? error}`)
    process.exitCode = 1
  }
  if (previousNoBrowser === undefined) delete process.env.DSH_PROVIDER_HUB_NO_BROWSER
  else process.env.DSH_PROVIDER_HUB_NO_BROWSER = previousNoBrowser
}

if (process.exitCode !== 1) {
  console.log('')
  for (const section of sections) console.log(`PASS  ${section.name} (${section.assertions} assertions)`)
  console.log(`Sections passed: ${sections.length}/${sections.length}`)
  console.log(`Assertions passed: ${checks}`)
  console.log('ACCOUNT-BALANCER REGRESSION TESTS PASSED')
}
