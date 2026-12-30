// Regression for login-job lifecycle cleanup across the three official CLI surfaces:
// google Agent, Grok Agent and external legacy login. All processes, stores and
// temporary home directories are isolated under one mkdtemp root.
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LOGIN_JOB_TTL_MS as GOOGLE_LOGIN_JOB_TTL_MS,
  registerGoogleAgent,
} from '../../plugin/google-agent.js'
import { LOGIN_JOB_TTL_MS as GROK_LOGIN_JOB_TTL_MS, apply as applyGrokAgent } from '../../plugin/grok-agent.js'
import { loadStore as loadGrokAccountStore } from '../../plugin/agent-accounts.js'
import { LOGIN_JOB_TTL_MS as EXTERNAL_LOGIN_JOB_TTL_MS, registerExternalAgents } from '../../plugin/external-agents.js'

let passed = 0
const failures = []
function check(ok, label, detail) {
  if (ok) passed += 1
  else failures.push(detail === undefined ? label : `${label}: ${detail}`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : ` -> ${detail}`}`)
}
function same(actual, expected, label) {
  check(Object.is(actual, expected), label, `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(predicate, timeoutMs = 4000, intervalMs = 35) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return true
    if (Date.now() >= deadline) return false
    await sleep(intervalMs)
  }
}
function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}
async function inDir(dir, fn) {
  const previous = process.cwd()
  process.chdir(dir)
  try { return await fn() } finally { process.chdir(previous) }
}

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-cleanup-'))
const ENV_KEYS = ['HOME', 'USERPROFILE', 'DSH_HOME', 'PATH', 'Path', 'LOCALAPPDATA', 'APPDATA', 'DSH_PROVIDER_HUB_NO_BROWSER', 'FAKE_LOGIN_PID_FILE', 'FAKE_LOGIN_FLOOD_MARKER', 'FAKE_LOGIN_EXIT_FILE']
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]))
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout
const trackedTtlTimers = []

try {
  const home = join(ROOT, 'home')
  const dsh = join(ROOT, 'dsh')
  mkdirSync(home, { recursive: true })
  mkdirSync(dsh, { recursive: true })
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.DSH_HOME = dsh
  process.env.LOCALAPPDATA = join(ROOT, 'localappdata')
  process.env.APPDATA = join(ROOT, 'appdata')
  process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'
  mkdirSync(process.env.LOCALAPPDATA, { recursive: true })
  mkdirSync(process.env.APPDATA, { recursive: true })

  // A copied Node executable used as a tiny fake login CLI. Running it with
  // `login ...` executes the per-test `login` script in the child cwd.
  const fakeNodeExe = join(ROOT, process.platform === 'win32' ? 'fake-node.exe' : 'fake-node')
  copyFileSync(process.execPath, fakeNodeExe)
  if (process.platform !== 'win32') chmodSync(fakeNodeExe, 0o755)

  globalThis.setTimeout = function (fn, ms, ...args) {
    const handle = realSetTimeout(fn, ms, ...args)
    if (ms === GOOGLE_LOGIN_JOB_TTL_MS) trackedTtlTimers.push({ handle, ms, cleared: false })
    return handle
  }
  globalThis.clearTimeout = function (handle) {
    for (const record of trackedTtlTimers) if (record.handle === handle) record.cleared = true
    return realClearTimeout(handle)
  }

  function writeScript(dir, lines) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'commonjs' }))
    writeFileSync(join(dir, 'login'), `${lines.join('\n')}\n`)
  }

  // --------------------------------------------------------------- Google
  {
    const cwd = join(ROOT, 'google-cwd')
    const pidFile = join(ROOT, 'google-login.pid')
    const floodMarker = join(ROOT, 'google-flood.marker')
    const expectedUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&state=cleanup'
    writeScript(cwd, [
      "const fs = require('node:fs')",
      'const args = process.argv.slice(2)',
      "if (args[0] === '--status') { console.log('Not signed in'); process.exit(1) }",
      "if (args[0] !== '--no-browser') process.exit(4)",
      "fs.writeFileSync(process.env.FAKE_LOGIN_PID_FILE, String(process.pid))",
      `console.log('Open ${expectedUrl}')`,
      'setTimeout(() => {',
      "  process.stdout.write('X'.repeat(12000))",
      "  fs.writeFileSync(process.env.FAKE_LOGIN_FLOOD_MARKER, 'done')",
      "  process.stdout.write('\\n')",
      '}, 80)',
      'setInterval(() => {}, 1000)',
    ])
    process.env.FAKE_LOGIN_PID_FILE = pidFile
    process.env.FAKE_LOGIN_FLOOD_MARKER = floodMarker
    const routes = new Map()
    const disposers = []
    const child = {
      connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
      effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') disposers.push({ label, dispose }); return () => {} },
    }
    const ctx = {
      subagents: { registerProvider() {} },
      logger: { info() {}, warn() {}, error() {} },
      effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push({ label: 'ctx.effect', dispose }); return () => {} },
      inject(deps, cb) { if (Array.isArray(deps) && deps.includes('connection')) cb(child) },
    }
    const timerMark = trackedTtlTimers.length
    registerGoogleAgent(ctx, { enabled: true, command: fakeNodeExe, model: '' })
    const route = routes.get('/api/provider-google-accounts')
    check(route !== undefined, 'Google registration publishes /api/provider-google-accounts')
    const post = async (body) => {
      const response = await route.fetch(new Request('http://local/api/provider-google-accounts', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }))
      return { status: response.status, body: await response.json() }
    }
    const root = join(home, '.dsh-provider-google-accounts')
    const dirsBefore = existsSync(root) ? readdirSync(root) : []
    try {
      const started = await inDir(cwd, () => post({ action: 'login-start', mode: 'manual', alias: 'Cleanup Google' }))
      same(started.status, 200, 'Google login-start HTTP 200')
      same(started.body.ok, true, 'Google login-start ok=true')
      same(started.body.auth?.phase, 'waiting', 'Google login-start reaches waiting')
      same(started.body.auth?.url, expectedUrl, 'Google login-start publishes accounts.google.com URL')
      check(existsSync(pidFile), 'Google fake login child writes pid file')
      check(await waitFor(() => existsSync(floodMarker), 3000), 'Google fake login child floods more than 8000 output chars')
      const pid = Number(readFileSync(pidFile, 'utf8'))
      check(pid > 0 && pidAlive(pid), 'Google login child alive before dispose', `pid=${pid}`)
      const newDirs = existsSync(root) ? readdirSync(root).filter((name) => !dirsBefore.includes(name)) : []
      same(newDirs.length, 1, 'Google login-start creates exactly one temporary isolated dir')
      const tempDir = join(root, newDirs[0])
      check(existsSync(tempDir), 'Google temporary login dir exists before dispose')
      const status = await post({ action: 'login-status' })
      same(status.body.ok, true, 'Google login-status waiting ok=true after long output')
      same(status.body.auth?.phase, 'waiting', 'Google login-status remains waiting after long output')
      same(status.body.auth?.url, expectedUrl, 'Google job.url is preserved after job.output truncates to last 8000 chars')
      const googleTimers = trackedTtlTimers.slice(timerMark)
      check(googleTimers.length >= 1 && googleTimers.some((record) => record.ms === GOOGLE_LOGIN_JOB_TTL_MS && record.cleared === false), 'Google login job armed an uncleared TTL timer')
      for (const entry of [...disposers].reverse()) { try { entry.dispose() } catch {} }
      check(await waitFor(() => !pidAlive(pid), 4000, 40), 'Google connection dispose terminates login child process')
      check(!existsSync(tempDir), 'Google connection dispose deletes uncommitted temporary login dir')
      check(googleTimers.every((record) => record.cleared === true), 'Google connection dispose clears the login TTL timer')
      const after = await post({ action: 'login-status' })
      same(after.body.auth?.phase, 'idle', 'Google login-status is idle after dispose cleared loginJobs')
    } finally {
      for (const entry of [...disposers].reverse()) { try { entry.dispose() } catch {} }
      if (existsSync(root)) rmSync(root, { recursive: true, force: true })
      delete process.env.FAKE_LOGIN_PID_FILE
      delete process.env.FAKE_LOGIN_FLOOD_MARKER
    }
  }

  // ------------------------------------------------------------------ Grok
  {
    const cwd = join(ROOT, 'grok-cwd')
    const pidFile = join(ROOT, 'grok-login.pid')
    writeScript(cwd, [
      "const fs = require('node:fs')",
      'const args = process.argv.slice(2)',
      "if (args[0] !== '--device-auth') process.exit(4)",
      "fs.writeFileSync(process.env.FAKE_LOGIN_PID_FILE, String(process.pid))",
      "console.log('! First copy your one-time code: ABCD-1234')",
      "console.log('Open https://grok.test/device-auth')",
      'setInterval(() => {}, 1000)',
    ])
    process.env.FAKE_LOGIN_PID_FILE = pidFile
    const routes = new Map()
    const disposers = []
    const providers = []
    const editorEntry = { options: { id: 'include:dsh-acp-adapter', config: {} } }
    const editor = {
      entries: () => [editorEntry],
      edit: async (entry, change) => { entry.options.config = change(entry.options.config) },
    }
    const child = {
      connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
      effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') disposers.push({ label, dispose }); return () => {} },
      logger: { info() {}, warn() {}, error() {} },
    }
    const ctx = {
      subagents: { registerProvider(provider) { providers.push(provider) } },
      get(service) { return service === 'configEditor' ? editor : undefined },
      configEditor: editor,
      logger: { info() {}, warn() {}, error() {} },
      effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') disposers.push({ label, dispose }); return () => {} },
      inject(deps, cb) { if (Array.isArray(deps) && deps.includes('connection')) cb(child) },
    }
    const timerMark = trackedTtlTimers.length
    try {
      applyGrokAgent(ctx, { enabled: true, command: fakeNodeExe })
      const route = routes.get('/api/provider-agent-accounts')
      check(route !== undefined, 'Grok apply publishes /api/provider-agent-accounts')
      const post = async (body) => {
        const response = await route.fetch(new Request('http://local/api/provider-agent-accounts', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        }))
        return { status: response.status, body: await response.json() }
      }
      const started = await inDir(cwd, () => post({ action: 'login-start' }))
      same(started.status, 200, 'Grok login-start HTTP 200')
      same(started.body.ok, true, 'Grok login-start ok=true')
      same(started.body.login?.status, 'waiting', 'Grok login-start reaches waiting')
      same(started.body.login?.authUrl, 'https://grok.test/device-auth', 'Grok login-start captures authUrl')
      same(started.body.login?.deviceCode, 'ABCD-1234', 'Grok login-start captures deviceCode')
      check(existsSync(pidFile), 'Grok fake login child writes pid file')
      const pid = Number(readFileSync(pidFile, 'utf8'))
      check(pid > 0 && pidAlive(pid), 'Grok login child alive before dispose', `pid=${pid}`)
      const loginId = started.body.login?.id
      check(typeof loginId === 'string' && loginId.startsWith('grok-login-'), 'Grok login-start returns temporary login id', String(loginId))
      const tempHome = join(dsh, 'provider-agent-auth', String(loginId))
      check(existsSync(tempHome), 'Grok login-start creates temporary isolated home', tempHome)
      const grokTimers = trackedTtlTimers.slice(timerMark)
      check(grokTimers.length >= 1 && grokTimers.some((record) => record.ms === GROK_LOGIN_JOB_TTL_MS && record.cleared === false), 'Grok login job armed an uncleared TTL timer')
      for (const entry of [...disposers].reverse()) { try { entry.dispose() } catch {} }
      check(await waitFor(() => !pidAlive(pid), 4000, 40), 'Grok connection dispose terminates login child process')
      check(!existsSync(tempHome), 'Grok connection dispose deletes uncommitted temporary home')
      check(grokTimers.every((record) => record.cleared === true), 'Grok connection dispose clears the login TTL timer')
      const after = await post({ action: 'login-status' })
      same(after.body.login?.status, 'idle', 'Grok login-status is idle after dispose cleared loginJobs')
    } finally {
      for (const entry of [...disposers].reverse()) { try { entry.dispose() } catch {} }
      delete process.env.FAKE_LOGIN_PID_FILE
    }
  }

  // ---------------- Grok commit failure: projection throws after auth exists
  {
    const cwd = join(ROOT, 'grok-projection-fail-cwd')
    writeScript(cwd, [
      "const fs = require('node:fs')",
      "const path = require('node:path')",
      'const args = process.argv.slice(2)',
      "if (args[0] !== '--device-auth') process.exit(4)",
      "fs.mkdirSync(process.env.GROK_HOME, { recursive: true })",
      "fs.writeFileSync(path.join(process.env.GROK_HOME, 'auth.json'), JSON.stringify({ account: { email: 'grok-projection-fail@example.test', user_id: 'grok-projection-fail-uid' } }))",
      "console.log('Open https://grok.test/device-auth')",
      'setTimeout(() => process.exit(0), 80)',
    ])
    const routes = new Map()
    const disposers = []
    const editorEntry = { options: { id: 'include:dsh-acp-adapter', config: {} } }
    let projectionFails = true
    const failingEditor = {
      entries: () => [editorEntry],
      edit: async (entry, change) => {
        if (projectionFails) throw new Error('projection boom')
        entry.options.config = change(entry.options.config)
      },
    }
    const child = {
      connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
      effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') disposers.push({ label, dispose }); return () => {} },
      logger: { info() {}, warn() {}, error() {} },
    }
    const ctx = {
      subagents: { registerProvider() {} },
      get(service) { return service === 'configEditor' ? failingEditor : undefined },
      configEditor: failingEditor,
      logger: { info() {}, warn() {}, error() {} },
      effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') disposers.push({ label, dispose }); return () => {} },
      inject(deps, cb) { if (Array.isArray(deps) && deps.includes('connection')) cb(child) },
    }
    try {
      applyGrokAgent(ctx, { enabled: true, command: fakeNodeExe })
      const route = routes.get('/api/provider-agent-accounts')
      const post = async (body) => {
        const response = await route.fetch(new Request('http://local/api/provider-agent-accounts', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        }))
        return { status: response.status, body: await response.json() }
      }
      const timerMark = trackedTtlTimers.length
      const started = await inDir(cwd, () => post({ action: 'login-start' }))
      same(started.status, 200, 'Grok projection-failure login-start HTTP 200')
      same(started.body.ok, true, 'Grok projection-failure login-start ok=true')
      const loginId = started.body.login?.id
      const tempHome = join(dsh, 'provider-agent-auth', String(loginId))
      check(existsSync(tempHome), 'Grok projection-failure login-start creates temporary home')
      let failedStatus
      const deadline = Date.now() + 5000
      do {
        await sleep(60)
        failedStatus = await post({ action: 'login-status' })
      } while (failedStatus.body.ok === true && Date.now() < deadline)
      same(failedStatus.body.ok, false, 'Grok projection failure reports ok=false')
      check(String(failedStatus.body.error ?? '').includes('projection boom'), 'Grok projection failure surfaces the projection error', JSON.stringify(failedStatus.body))
      check(!existsSync(tempHome), 'Grok projection failure deletes the uncommitted temporary home')
      const accountStateFile = join(dsh, 'provider-agent-accounts.json')
      const persistedAccounts = existsSync(accountStateFile)
        ? JSON.parse(readFileSync(accountStateFile, 'utf8')).accounts
        : []
      same(persistedAccounts.length, 0, 'Grok projection failure leaves no ghost account in provider-agent-accounts.json')
      same(loadGrokAccountStore().accounts.length, 0, 'Grok projection failure leaves loadStore().accounts empty')
      const timers = trackedTtlTimers.slice(timerMark)
      check(timers.length >= 1 && timers.every((record) => record.cleared === true), 'Grok projection failure clears the login TTL timer')
      const afterFailure = await post({ action: 'login-status' })
      same(afterFailure.body.login?.status, 'idle', 'Grok projection failure removes the job from loginJobs')

      // The projection editor recovers; the same identity must be addable again
      // instead of being rejected as a duplicate of a never-committed account.
      projectionFails = false
      const restarted = await inDir(cwd, () => post({ action: 'login-start' }))
      same(restarted.status, 200, 'Grok retry login-start HTTP 200')
      same(restarted.body.ok, true, 'Grok retry login-start ok=true')
      let retried
      const retryDeadline = Date.now() + 5000
      do {
        await sleep(60)
        retried = await post({ action: 'login-status' })
      } while (retried.body.ok === true && retried.body.added !== true && Date.now() < retryDeadline)
      same(retried.body.ok, true, 'Grok retry after projection failure succeeds', JSON.stringify(retried.body))
      same(retried.body.added, true, 'Grok retry adds the account instead of reporting duplicate')
      same(retried.body.duplicate, undefined, 'Grok retry does not report duplicate=true')
      same(retried.body.accounts?.length, 1, 'Grok retry leaves exactly one account')
      const addedHome = retried.body.accounts?.[0]?.home
      check(typeof addedHome === 'string' && existsSync(addedHome), 'Grok retry keeps the committed account home directory', String(addedHome))
      same(loadGrokAccountStore().accounts.length, 1, 'Grok retry persists exactly one account in loadStore()')
    } finally {
      for (const entry of [...disposers].reverse()) { try { entry.dispose() } catch {} }
    }
  }

  // ------------------------------------------ External legacy login job
  {
    const cwd = join(ROOT, 'external-cwd')
    const binDir = join(ROOT, 'external-bin')
    mkdirSync(binDir, { recursive: true })
    const fakeCopilot = join(binDir, process.platform === 'win32' ? 'copilot.exe' : 'copilot')
    copyFileSync(process.execPath, fakeCopilot)
    if (process.platform !== 'win32') chmodSync(fakeCopilot, 0o755)
    const pidFile = join(ROOT, 'external-login.pid')
    const exitFile = join(ROOT, 'external-login.exit')
    writeScript(cwd, [
      "const fs = require('node:fs')",
      'const args = process.argv.slice(2)',
      "if (args[0] !== '--device-code') process.exit(4)",
      "fs.writeFileSync(process.env.FAKE_LOGIN_PID_FILE, String(process.pid))",
      "console.log('Waiting for official GitHub device login...')",
      'setInterval(() => {',
      '  if (process.env.FAKE_LOGIN_EXIT_FILE && fs.existsSync(process.env.FAKE_LOGIN_EXIT_FILE)) {',
      "    const code = Number(fs.readFileSync(process.env.FAKE_LOGIN_EXIT_FILE, 'utf8').trim())",
      '    process.exit(Number.isFinite(code) ? code : 7)',
      '  }',
      '}, 25)',
    ])
    const savedPath = process.env.PATH
    const savedPathCase = process.env.Path
    for (const key of Object.keys(process.env)) if (/^path$/i.test(key)) delete process.env[key]
    process.env.PATH = binDir
    process.env.FAKE_LOGIN_PID_FILE = pidFile
    process.env.FAKE_LOGIN_EXIT_FILE = exitFile
    const routes = new Map()
    const disposers = []
    const child = {
      connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } },
      effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') disposers.push({ label, dispose }); return () => {} },
    }
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') disposers.push({ label, dispose }); return () => {} },
      inject(deps, cb) { if (Array.isArray(deps) && deps.includes('connection')) cb(child) },
    }
    try {
      registerExternalAgents(ctx)
      const route = routes.get('/api/provider-external-agents')
      check(route !== undefined, 'registerExternalAgents publishes /api/provider-external-agents')
      const post = async (body) => {
        const response = await route.fetch(new Request('http://local/api/provider-external-agents', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        }))
        return { status: response.status, body: await response.json() }
      }
      // Terminal non-zero exit: login-status removes the job and clears the TTL timer.
      const timerMark = trackedTtlTimers.length
      const started = await inDir(cwd, () => post({ action: 'login-start', provider: 'github-copilot' }))
      same(started.status, 200, 'external legacy login-start HTTP 200')
      check(started.body.ok === true, 'external legacy login-start ok=true', JSON.stringify(started.body).slice(0, 300))
      same(started.body.login?.status, 'waiting', 'external legacy login-start waiting')
      check(await waitFor(() => existsSync(pidFile), 2000), 'external fake login writes pid file')
      const firstPid = Number(readFileSync(pidFile, 'utf8'))
      check(firstPid > 0 && pidAlive(firstPid), 'external legacy login child alive before terminal exit')
      const beforeExitTimers = trackedTtlTimers.slice(timerMark)
      check(beforeExitTimers.length >= 1 && beforeExitTimers.some((record) => record.cleared === false), 'external legacy login job armed an uncleared TTL timer')
      writeFileSync(exitFile, '7')
      let terminal
      const gotTerminal = await waitFor(async () => {
        terminal = await post({ action: 'login-status', provider: 'github-copilot' })
        return terminal.body.ok === false && String(terminal.body.error ?? '').includes('exit 7')
      }, 5000, 80)
      check(gotTerminal, 'external legacy login-status reports terminal exit 7', JSON.stringify(terminal?.body))
      check(await waitFor(() => !pidAlive(firstPid), 2000), 'external legacy login child exited on terminal path')
      check(beforeExitTimers.every((record) => record.cleared === true), 'external legacy login-status clears TTL timer after terminal exit')
      const afterTerminal = await post({ action: 'login-status', provider: 'github-copilot' })
      same(afterTerminal.body.ok, true, 'external login-status after terminal cleanup ok=true')
      same(afterTerminal.body.login?.status, 'idle', 'external login-status after terminal cleanup is idle (job deleted from loginJobs)')

      // Dispose while another legacy login is still running.
      if (existsSync(exitFile)) rmSync(exitFile, { force: true })
      if (existsSync(pidFile)) rmSync(pidFile, { force: true })
      const timerMark2 = trackedTtlTimers.length
      const second = await inDir(cwd, () => post({ action: 'login-start', provider: 'github-copilot' }))
      same(second.body.login?.status, 'waiting', 'second external legacy login-start waiting')
      check(await waitFor(() => existsSync(pidFile), 2000), 'second external fake login writes pid file')
      const secondPid = Number(readFileSync(pidFile, 'utf8'))
      check(secondPid > 0 && secondPid !== firstPid && pidAlive(secondPid), 'second external legacy login child alive before dispose')
      const secondTimers = trackedTtlTimers.slice(timerMark2)
      check(secondTimers.length >= 1 && secondTimers.some((record) => record.cleared === false), 'second external legacy login job armed an uncleared TTL timer')
      for (const entry of [...disposers].reverse()) { try { entry.dispose() } catch {} }
      check(await waitFor(() => !pidAlive(secondPid), 4000, 40), 'external connection dispose terminates legacy login child')
      check(secondTimers.every((record) => record.cleared === true), 'external connection dispose clears legacy login TTL timer')
      const afterDispose = await post({ action: 'login-status', provider: 'github-copilot' })
      same(afterDispose.body.ok, true, 'external login-status after dispose ok=true')
      same(afterDispose.body.login?.status, 'idle', 'external login-status after dispose is idle (loginJobs cleared)')
    } finally {
      for (const entry of [...disposers].reverse()) { try { entry.dispose() } catch {} }
      process.env.PATH = savedPath
      if (savedPathCase === undefined) delete process.env.Path
      else process.env.Path = savedPathCase
      delete process.env.FAKE_LOGIN_PID_FILE
      delete process.env.FAKE_LOGIN_EXIT_FILE
    }
  }
} catch (error) {
  failures.push(`unexpected exception: ${error?.stack ?? error}`)
  console.error(error?.stack ?? error)
} finally {
  globalThis.setTimeout = realSetTimeout
  globalThis.clearTimeout = realClearTimeout
  for (const key of ENV_KEYS) {
    if (savedEnv.get(key) === undefined) delete process.env[key]
    else process.env[key] = savedEnv.get(key)
  }
  try { if (existsSync(ROOT)) rmSync(ROOT, { recursive: true, force: true }) } catch {}
}

same(GOOGLE_LOGIN_JOB_TTL_MS, GROK_LOGIN_JOB_TTL_MS, 'Google and Grok login job TTL constants agree')
same(GOOGLE_LOGIN_JOB_TTL_MS, EXTERNAL_LOGIN_JOB_TTL_MS, 'Google and external legacy login job TTL constants agree')
check(!existsSync(ROOT), 'temporary login-cleanup root removed', ROOT)
console.log(`\nlogin cleanup checks: ${passed}/${passed + failures.length} passed`)
if (failures.length > 0) console.log(failures.map((failure) => ` - ${failure}`).join('\n'))
console.log(failures.length === 0 ? 'LOGIN CLEANUP OK' : `LOGIN CLEANUP FAILED (${failures.length})`)
process.exit(failures.length === 0 ? 0 : 1)
