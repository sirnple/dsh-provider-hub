import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GoogleAiPlanProvider, registerGoogleAgent, resolveAgy } from '../../dist/google-agent.js'

const previousNoBrowser = process.env.DSH_PROVIDER_HUB_NO_BROWSER
process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'

const command = resolveAgy('')
const hasLiveAgy = Boolean(command && existsSync(command))
// Live integration test: it drives a real signed-in Antigravity `agy`. Clean CI
// runners have no `agy`, so only the live section is skipped there. The mock
// agy sections below always run on every platform.
if (!hasLiveAgy && process.env.DSH_PROVIDER_HUB_REQUIRE_LIVE_AGY === '1') {
  assert.ok(false, 'official agy executable discovered')
}

/**
 * Build a command that runs one temporary Node script as a CLI executable.
 * Windows has no shebang support: the repository's tiny C# launcher forwards
 * argv/stdin/stdout to node through FAKE_AGY_NODE and FAKE_AGY_SCRIPT. POSIX
 * uses an executable sh shim. Both behave identically for spawn(command, args).
 */
function buildAgyCommand(dir, scriptPath, baseName) {
  const wrapper = join(dir, process.platform === 'win32' ? `${baseName}.exe` : baseName)
  if (process.platform === 'win32') {
    const csc = [
      'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
      'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
    ].find(existsSync)
    assert.ok(csc, 'C# compiler is available to build the temporary mock agy wrapper')
    execFileSync(csc, ['/nologo', '/target:exe', `/out:${wrapper}`, fileURLToPath(new URL('../helpers/fixtures/fake-agy.cs', import.meta.url))], { stdio: 'pipe' })
  } else {
    writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 })
  }
  return wrapper
}

const realDshFiles = ['provider-google-accounts.json', 'provider-agents.json'].map((name) => join(homedir(), '.dsh', name))
const realStateBefore = new Map(realDshFiles.map((path) => [path, existsSync(path) ? readFileSync(path) : null]))
const temp = mkdtempSync(join(tmpdir(), 'dsh-google-agent-test-'))
const previousDshHome = process.env.DSH_HOME
process.env.DSH_HOME = join(temp, 'dsh')

try {
  if (hasLiveAgy) {
  const providers = new Map()
  const routes = new Map()
  const ctx = {
    subagents: { registerProvider(p) { providers.set(p.name, p) } },
    inject(_deps, callback) { callback({ connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } }, effect(fn) { fn() } }) },
  }
  registerGoogleAgent(ctx, { enabled: true, command, model: '' })
  assert.ok(providers.has('google-ai-plan'))
  const provider = providers.get('google-ai-plan')
  assert.ok(provider instanceof GoogleAiPlanProvider)
  assert.equal(provider.name, 'google-ai-plan')
  assert.equal(provider.inheritsParentContext, false)

  const run = await provider.start({ prompt: 'Reply exactly GOOGLE_PLAN_TEST_OK', parent: { session: { header: { cwd: process.cwd() } } } })
  const result = await run.result
  await run.dispose()
  assert.equal(result.stopReason, 'completed', `first real agy call: ${JSON.stringify(result).slice(0, 2000)}`)
  assert.equal(result.output[0].text.trim(), 'GOOGLE_PLAN_TEST_OK')

  const route = routes.get('/api/provider-google-accounts')
  assert.ok(route)
  const get = async () => (await route.fetch(new Request('http://local/api/provider-google-accounts', { method: 'GET' }))).json()
  const post = async (body) => {
    const res = await route.fetch(new Request('http://local/api/provider-google-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
    return { status: res.status, body: await res.json() }
  }

  // A fresh temporary DSH_HOME starts with google-ai-plan disabled: GET does
  // not mirror the real signed-in host `agy` account until the provider is enabled.
  const disabled = await get()
  assert.equal(disabled.ok, true)
  assert.equal(disabled.registered, true)
  assert.equal(disabled.enabled, false, 'fresh unified store starts disabled')
  assert.deepEqual(disabled.accounts, [], 'disabled google-ai-plan does not auto-sync host agy')
  assert.equal(disabled.active, '')
  assert.equal(disabled.hostSyncAvailable, false)
  assert.equal(disabled.hostEmail, '')

  const enabling = await post({ action: 'enable' })
  assert.equal(enabling.status, 200)
  assert.equal(enabling.body.ok, true)
  assert.equal(enabling.body.enabled, true)

  // Once enabled, GET mirrors the real signed-in host `agy` account.
  const initial = await get()
  assert.equal(initial.ok, true)
  assert.equal(initial.registered, true)
  assert.equal(initial.enabled, true)
  assert.equal(initial.accounts.length, 1, JSON.stringify(initial))
  const synced = initial.accounts[0]
  assert.equal(synced.id, 'google-host')
  assert.equal(synced.system, false)
  assert.equal(synced.source, 'synced')
  assert.equal(synced.ready, true)
  assert.equal(synced.inUse, false, 'idle Google account reports inUse=false')
  assert.equal(synced.inUseCount, 0, 'idle Google account reports inUseCount=0')
  assert.equal(synced.active, true)
  assert.match(synced.email, /@/, 'host email is exposed for the synced account')
  assert.equal(synced.label, synced.email)
  assert.equal(synced.rawLabel, synced.email)
  assert.equal(synced.alias, '')
  assert.equal(initial.active, 'google-host')
  assert.equal(initial.hostSyncAvailable, false)
  assert.equal(initial.hostEmail, synced.email)
  const hostEmail = synced.email

  // Legacy system ids and missing targets are ordinary 404s; rename enforces 1-80 trimmed characters.
  assert.equal((await post({ action: 'remove', id: 'system' })).status, 404)
  assert.equal((await post({ action: 'activate', id: 'missing' })).status, 404)
  assert.equal((await post({ action: 'rename', id: 'missing', label: 'x' })).status, 404)
  assert.equal((await post({ action: 'rename', id: 'google-host', label: '   ' })).status, 400)
  assert.equal((await post({ action: 'rename', id: 'google-host', label: 'x'.repeat(81) })).status, 400)

  const renamed = await post({ action: 'rename', id: 'google-host', label: '  Work Host  ' })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.ok, true)
  const renamedRow = renamed.body.accounts.find((account) => account.id === 'google-host')
  assert.equal(renamedRow.alias, 'Work Host')
  assert.equal(renamedRow.label, 'Work Host')
  assert.equal(renamedRow.rawLabel, 'Work Host')
  assert.equal(renamedRow.email, hostEmail)

  const refreshed = await get()
  const refreshedRow = refreshed.accounts.find((account) => account.id === 'google-host')
  assert.equal(refreshedRow.alias, 'Work Host', 'alias survives a host resync refresh')
  assert.equal(refreshedRow.label, 'Work Host')
  assert.equal(refreshedRow.email, hostEmail)
  const storeAfterRename = JSON.parse(readFileSync(join(temp, 'dsh', 'provider-agents.json'), 'utf8'))
  assert.equal(storeAfterRename.providers['google-ai-plan'].accounts[0].alias, 'Work Host')

  const tested = await post({ action: 'test', id: 'google-host' })
  assert.equal(tested.status, 200)
  assert.equal(tested.body.ok, true)
  assert.equal(tested.body.id, 'google-host')
  assert.equal(tested.body.email, hostEmail)
  assert.equal(typeof tested.body.elapsedMs, 'number')
  assert.ok(tested.body.elapsedMs >= 0)
  assert.equal((await post({ action: 'test', id: 'missing' })).status, 404)

  // Removing the synced row dismisses the host email without deleting the real agy login.
  const removed = await post({ action: 'remove', id: 'google-host' })
  assert.equal(removed.status, 200)
  assert.equal(removed.body.ok, true)
  assert.equal(removed.body.accounts.length, 0)
  assert.equal(removed.body.active, '')
  assert.equal(removed.body.hostSyncAvailable, true)
  assert.equal(removed.body.hostEmail, hostEmail)
  assert.equal((await post({ action: 'remove', id: 'google-host' })).status, 404)

  const afterRemove = await get()
  assert.equal(afterRemove.accounts.length, 0, 'GET does not immediately re-add a dismissed host account')
  assert.equal(afterRemove.active, '')
  assert.equal(afterRemove.hostSyncAvailable, true)
  assert.equal(afterRemove.hostEmail, hostEmail)
  const storeAfterRemove = JSON.parse(readFileSync(join(temp, 'dsh', 'provider-agents.json'), 'utf8'))
  assert.deepEqual(storeAfterRemove.providers['google-ai-plan'].accounts, [])
  assert.ok(storeAfterRemove.providers['google-ai-plan'].dismissedHostEmails.includes(hostEmail.toLowerCase()))

  const resynced = await post({ action: 'sync-host' })
  assert.equal(resynced.status, 200)
  assert.equal(resynced.body.ok, true)
  assert.equal(resynced.body.synced, true)
  assert.equal(resynced.body.accounts.length, 1)
  const restored = resynced.body.accounts[0]
  assert.equal(restored.id, 'google-host')
  assert.equal(restored.source, 'synced')
  assert.equal(restored.ready, true)
  assert.equal(restored.active, true)
  assert.equal(restored.email, hostEmail)
  assert.equal(resynced.body.active, 'google-host')
  assert.equal(resynced.body.hostSyncAvailable, false)
  const storeAfterSync = JSON.parse(readFileSync(join(temp, 'dsh', 'provider-agents.json'), 'utf8'))
  assert.deepEqual(storeAfterSync.providers['google-ai-plan'].dismissedHostEmails, [])

  const root = join(homedir(), '.dsh-provider-google-accounts')
  const before = new Set(existsSync(root) ? readdirSync(root) : [])
  const started = await post({ action: 'login-start' })
  assert.equal(started.body.ok, true, `login-start should publish Google URL: ${JSON.stringify(started.body)}`)
  assert.match(started.body.auth.url, /^https:\/\/accounts\.google\.com\//)
  assert.equal(started.body.auth.phase, 'waiting')
  const cancelled = await post({ action: 'login-cancel' })
  assert.equal(cancelled.body.ok, true)
  assert.equal(cancelled.body.auth.phase, 'idle')
  const leftovers = existsSync(root) ? readdirSync(root).filter((name) => !before.has(name)) : []
  assert.deepEqual(leftovers, [], 'cancelled login removes its temporary isolated directory')
  if (before.size === 0) assert.equal(existsSync(root), false, 'cancelled login removes the now-empty .dsh-provider-google-accounts root')
  else assert.equal(existsSync(root), true, 'cancelled login keeps the root when a sibling account directory exists')
  console.log('live agy section passed: real call, host auto-sync, rename/test/remove/sync-host, login URL and cancel cleanup')
  } else {
    console.log('SKIP: live agy section skipped (official agy not installed)')
  }

  // Isolated mock agy duplicate-account checks (login-status and login-submit).
  const mockRoot = join(temp, 'google-duplicate-mock')
  const mockHome = join(mockRoot, 'home')
  const mockDsh = join(mockRoot, 'dsh')
  mkdirSync(mockHome, { recursive: true })
  mkdirSync(mockDsh, { recursive: true })
  const mockScript = join(mockRoot, 'mock-agy.mjs')
  writeFileSync(
    mockScript,
    [
      "import { existsSync, mkdirSync, writeFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "import readline from 'node:readline'",
      'const args = process.argv.slice(2)',
      "const appData = process.env.ANTIGRAVITY_APP_DATA_DIR || ''",
      "const isolated = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === '1'",
      "if (args[0] === 'login' && args[1] === '--status') {",
      "  const statusMarker = process.env.MOCK_AGY_STATUS_MARKER || ''",
      "  if (statusMarker) writeFileSync(statusMarker, '1')",
      "  const delay = Number(process.env.MOCK_AGY_STATUS_DELAY_MS || 0)",
      '  const answer = () => {',
      "    if (isolated && appData && existsSync(join(appData, 'logged-in'))) { console.log('Signed in as existing@example.test'); process.exit(0) }",
      "    console.log('Not signed in'); process.exit(1)",
      '  }',
      '  if (delay > 0) setTimeout(answer, delay); else answer()',
      '}',
      "if (args[0] === 'login' && args[1] === '--no-browser') {",
      "  console.log('Open https://accounts.google.com/o/oauth2/v2/auth?client_id=dup-fixture&scope=openid')",
      "  const mode = process.env.MOCK_AGY_DUP_MODE || 'manual'",
      "  const mark = () => { if (!isolated || !appData) process.exit(2); mkdirSync(appData, { recursive: true }); writeFileSync(join(appData, 'logged-in'), '1') }",
      "  if (mode === 'auto-exit') { setTimeout(() => { mark(); process.exit(0) }, 40) } else {",
      '    const rl = readline.createInterface({ input: process.stdin })',
      "    rl.once('line', () => { if (mode === 'fail') process.exit(3); mark(); process.exit(0) })",
      '  }',
      '  process.stdin.on(\'end\', () => {})',
      '} else if (args[0] !== \'login\') { process.exit(4) }',
      '',
    ].join('\n'),
  )
  const mockWrapper = buildAgyCommand(mockRoot, mockScript, 'mock-agy')
  const existingEmail = 'Existing@Example.Test'
  const existingAlias = 'Existing Google'
  const existingDir = join(mockHome, '.dsh-provider-google-accounts', 'existing-google')
  mkdirSync(join(existingDir, '.app'), { recursive: true })
  mkdirSync(join(existingDir, '.gemini'), { recursive: true })
  writeFileSync(join(existingDir, '.app', 'logged-in'), '1')
  writeFileSync(
    join(mockDsh, 'provider-agents.json'),
    JSON.stringify({
      version: 1,
      providers: {
        'google-ai-plan': {
          enabled: true,
          command: '',
          accounts: [{
            id: 'existing-google',
            dir: existingDir,
            source: 'isolated',
            email: existingEmail,
            alias: existingAlias,
            label: existingEmail,
            usageRef: 'GOOGLE_AI_PLAN_EXISTING_GOOGLE',
          }],
          active: 'existing-google',
          dismissedHost: false,
          dismissedHostEmails: [],
          loadBalance: false,
        },
      },
      managedRouteKeys: [],
    }),
  )
  const savedMockEnv = new Map(['HOME', 'USERPROFILE', 'DSH_HOME', 'FAKE_AGY_NODE', 'FAKE_AGY_SCRIPT', 'MOCK_AGY_DUP_MODE', 'MOCK_AGY_STATUS_MARKER', 'MOCK_AGY_STATUS_DELAY_MS', 'DSH_PROVIDER_HUB_NO_BROWSER'].map((key) => [key, process.env[key]]))
  Object.assign(process.env, {
    HOME: mockHome,
    USERPROFILE: mockHome,
    DSH_HOME: mockDsh,
    FAKE_AGY_NODE: process.execPath,
    FAKE_AGY_SCRIPT: mockScript,
    DSH_PROVIDER_HUB_NO_BROWSER: '1',
  })
  delete process.env.MOCK_AGY_DUP_MODE
  const mockRoutes = new Map()
  const mockProviders = new Map()
  registerGoogleAgent({
    subagents: { registerProvider(p) { mockProviders.set(p.name, p) } },
    inject(_deps, callback) { callback({ connection: { fetch: { register(route) { mockRoutes.set(route.path, route); return () => {} } } }, effect(fn) { fn() } }) },
  }, { enabled: true, command: mockWrapper, model: '' })
  const mockRoute = mockRoutes.get('/api/provider-google-accounts')
  assert.ok(mockRoute)
  const mockGet = async () => (await mockRoute.fetch(new Request('http://local/api/provider-google-accounts', { method: 'GET' }))).json()
  const mockPost = async (body) => {
    const res = await mockRoute.fetch(new Request('http://local/api/provider-google-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
    return { status: res.status, body: await res.json() }
  }
  const dupRoot = join(mockHome, '.dsh-provider-google-accounts')
  const accountStorePath = join(mockDsh, 'provider-agents.json')
  const accountsInStore = () => JSON.parse(readFileSync(accountStorePath, 'utf8')).providers['google-ai-plan'].accounts
  const duplicateText = `账号「${existingAlias}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`
  try {
    const listed = await mockGet()
    assert.equal(listed.ok, true, JSON.stringify(listed))
    assert.equal(listed.accounts.length, 1)
    assert.equal(listed.accounts[0].id, 'existing-google')
    assert.equal(listed.accounts[0].ready, true)
    assert.equal(listed.accounts[0].email, 'existing@example.test')

    // login-status completes an auto-exiting browser login and detects the duplicate email.
    process.env.MOCK_AGY_DUP_MODE = 'auto-exit'
    const beforeBrowser = new Set(readdirSync(dupRoot))
    const browserStart = await mockPost({ action: 'login-start', mode: 'browser', alias: 'Duplicate Browser' })
    assert.equal(browserStart.body.ok, true, JSON.stringify(browserStart.body))
    assert.equal(browserStart.body.auth.phase, 'waiting')
    assert.equal(browserStart.body.auth.mode, 'browser')
    assert.match(browserStart.body.auth.url, /^https:\/\/accounts\.google\.com\//)
    const browserNewDirs = readdirSync(dupRoot).filter((name) => !beforeBrowser.has(name))
    assert.equal(browserNewDirs.length, 1, JSON.stringify(browserNewDirs))
    assert.ok(existsSync(join(dupRoot, browserNewDirs[0])), 'login-start creates a temporary isolated dir')
    let browserStatus
    const browserDeadline = Date.now() + 4000
    do {
      await new Promise((resolve) => setTimeout(resolve, 60))
      browserStatus = await mockPost({ action: 'login-status' })
    } while (browserStatus.body.auth?.phase === 'waiting' && Date.now() < browserDeadline)
    assert.equal(browserStatus.body.ok, false, JSON.stringify(browserStatus.body))
    assert.equal(browserStatus.body.duplicate, true)
    assert.equal(browserStatus.body.code, 'ACCOUNT_ALREADY_EXISTS')
    assert.equal(browserStatus.body.auth.phase, 'duplicate')
    assert.equal(browserStatus.body.auth.duplicate, true)
    assert.equal(browserStatus.body.auth.mode, 'browser')
    assert.equal(browserStatus.body.error, duplicateText)
    assert.equal(browserStatus.body.auth.message, duplicateText)
    assert.deepEqual(browserStatus.body.existingAccount, { id: 'existing-google', label: existingAlias, email: 'existing@example.test' })
    assert.equal(browserStatus.body.accounts.length, 1, 'login-status duplicate does not add a second account')
    assert.equal(browserStatus.body.accounts[0].email, 'existing@example.test')
    assert.equal(accountsInStore().length, 1)
    assert.deepEqual(readdirSync(dupRoot).filter((name) => !beforeBrowser.has(name)), [], 'login-status duplicate removes its temporary dir')
    assert.equal(existsSync(join(dupRoot, browserNewDirs[0])), false)
    assert.equal(existsSync(dupRoot), true, 'login-status duplicate keeps the root while sibling existing-google exists')
    assert.deepEqual(readdirSync(dupRoot), ['existing-google'], 'login-status duplicate leaves only the sibling account directory')

    // login-submit: manual authorization code exits 0, then duplicate email is rejected with cleanup.
    process.env.MOCK_AGY_DUP_MODE = 'manual'
    const beforeManual = new Set(readdirSync(dupRoot))
    const manualStart = await mockPost({ action: 'login-start', mode: 'manual', alias: 'Duplicate Manual' })
    assert.equal(manualStart.body.ok, true, JSON.stringify(manualStart.body))
    assert.equal(manualStart.body.auth.phase, 'waiting')
    assert.equal(manualStart.body.auth.mode, 'manual')
    assert.match(manualStart.body.auth.url, /^https:\/\/accounts\.google\.com\//)
    const manualNewDirs = readdirSync(dupRoot).filter((name) => !beforeManual.has(name))
    assert.equal(manualNewDirs.length, 1, JSON.stringify(manualNewDirs))
    const manualDir = join(dupRoot, manualNewDirs[0])
    assert.ok(existsSync(manualDir), 'manual login-start creates a temporary isolated dir')
    const submitted = await mockPost({ action: 'login-submit', code: 'fixture-auth-code', alias: 'Duplicate Manual' })
    assert.equal(submitted.body.ok, false, JSON.stringify(submitted.body))
    assert.equal(submitted.body.duplicate, true)
    assert.equal(submitted.body.code, 'ACCOUNT_ALREADY_EXISTS')
    assert.equal(submitted.body.auth.phase, 'duplicate')
    assert.equal(submitted.body.auth.duplicate, true)
    assert.equal(submitted.body.auth.mode, 'manual')
    assert.equal(submitted.body.error, duplicateText)
    assert.equal(submitted.body.auth.message, duplicateText)
    assert.deepEqual(submitted.body.existingAccount, { id: 'existing-google', label: existingAlias, email: 'existing@example.test' })
    assert.equal(submitted.body.accounts.length, 1, 'login-submit duplicate does not add a second account')
    assert.equal(accountsInStore().length, 1)
    assert.deepEqual(readdirSync(dupRoot).filter((name) => !beforeManual.has(name)), [], 'login-submit duplicate removes its temporary dir')
    assert.equal(existsSync(manualDir), false)
    assert.equal(existsSync(dupRoot), true, 'login-submit duplicate keeps the root while sibling existing-google exists')
    assert.deepEqual(readdirSync(dupRoot), ['existing-google'], 'login-submit duplicate leaves only the sibling account directory')

    // Failed login with a sibling account directory retains the parent root.
    process.env.MOCK_AGY_DUP_MODE = 'fail'
    const failedSiblingStart = await mockPost({ action: 'login-start', mode: 'manual', alias: 'Fail Sibling' })
    assert.equal(failedSiblingStart.body.ok, true, JSON.stringify(failedSiblingStart.body))
    assert.equal(failedSiblingStart.body.auth.phase, 'waiting')
    const failedSibling = await mockPost({ action: 'login-submit', code: 'bad-code', alias: 'Fail Sibling' })
    assert.equal(failedSibling.body.ok, false)
    assert.equal(failedSibling.body.auth.phase, 'failed')
    assert.match(failedSibling.body.error, /退出码 3/)
    assert.equal(existsSync(dupRoot), true, 'failed login keeps the root while sibling existing-google exists')
    assert.deepEqual(readdirSync(dupRoot), ['existing-google'], 'failed login removes only its temporary dir when a sibling exists')

    // Cancelled login with a sibling account directory retains the parent root.
    process.env.MOCK_AGY_DUP_MODE = 'manual'
    const cancelSiblingStart = await mockPost({ action: 'login-start', mode: 'manual', alias: 'Cancel Sibling' })
    assert.equal(cancelSiblingStart.body.ok, true, JSON.stringify(cancelSiblingStart.body))
    assert.equal(cancelSiblingStart.body.auth.phase, 'waiting')
    const cancelSibling = await mockPost({ action: 'login-cancel' })
    assert.equal(cancelSibling.body.ok, true)
    assert.equal(cancelSibling.body.auth.phase, 'idle')
    assert.equal(existsSync(dupRoot), true, 'cancelled login keeps the root while sibling existing-google exists')
    assert.deepEqual(readdirSync(dupRoot), ['existing-google'], 'cancelled login removes only its temporary dir when a sibling exists')

    const switchMockHome = (name, googleEntry) => {
      const home = join(mockRoot, name)
      const dsh = join(mockRoot, `${name}-dsh`)
      mkdirSync(home, { recursive: true })
      mkdirSync(dsh, { recursive: true })
      if (googleEntry !== undefined) {
        writeFileSync(join(dsh, 'provider-agents.json'), JSON.stringify({
          version: 1,
          providers: { 'google-ai-plan': googleEntry },
          managedRouteKeys: [],
        }))
      }
      process.env.HOME = home
      process.env.USERPROFILE = home
      process.env.DSH_HOME = dsh
      return { home, dsh, root: join(home, '.dsh-provider-google-accounts') }
    }

    // Duplicate cleanup with no sibling account directory removes the now-empty parent root.
    process.env.MOCK_AGY_DUP_MODE = 'auto-exit'
    const emptyDup = switchMockHome('empty-dup-home', {
      version: 1,
      accounts: [{
        id: 'existing-synced',
        dir: '',
        source: 'synced',
        email: existingEmail,
        alias: existingAlias,
        label: existingEmail,
        usageRef: 'GOOGLE_AI_PLAN_SYSTEM',
      }],
      active: 'existing-synced',
      dismissedHostEmails: [],
      loadBalance: false,
    })
    assert.equal(existsSync(emptyDup.root), false, 'empty duplicate home starts without .dsh-provider-google-accounts')
    const emptyDupStart = await mockPost({ action: 'login-start', mode: 'browser', alias: 'Duplicate Empty Root' })
    assert.equal(emptyDupStart.body.ok, true, JSON.stringify(emptyDupStart.body))
    assert.equal(emptyDupStart.body.auth.phase, 'waiting')
    assert.equal(existsSync(emptyDup.root), true, 'login-start creates the .dsh-provider-google-accounts root')
    assert.equal(readdirSync(emptyDup.root).length, 1)
    let emptyDupStatus
    const emptyDupDeadline = Date.now() + 4000
    do {
      await new Promise((resolve) => setTimeout(resolve, 60))
      emptyDupStatus = await mockPost({ action: 'login-status' })
    } while (emptyDupStatus.body.auth?.phase === 'waiting' && Date.now() < emptyDupDeadline)
    assert.equal(emptyDupStatus.body.ok, false, JSON.stringify(emptyDupStatus.body))
    assert.equal(emptyDupStatus.body.duplicate, true)
    assert.equal(emptyDupStatus.body.auth.phase, 'duplicate')
    assert.equal(existsSync(emptyDup.root), false, 'duplicate cleanup removes the now-empty .dsh-provider-google-accounts root')

    // Failed login with no sibling account directory removes the now-empty parent root.
    const emptyFail = switchMockHome('empty-fail-home', undefined)
    process.env.MOCK_AGY_DUP_MODE = 'fail'
    const emptyFailStart = await mockPost({ action: 'login-start', mode: 'manual', alias: 'Fail Empty Root' })
    assert.equal(emptyFailStart.body.ok, true, JSON.stringify(emptyFailStart.body))
    assert.equal(emptyFailStart.body.auth.phase, 'waiting')
    assert.equal(existsSync(emptyFail.root), true, 'failed login starts with a temporary root')
    const emptyFailSubmit = await mockPost({ action: 'login-submit', code: 'bad-code', alias: 'Fail Empty Root' })
    assert.equal(emptyFailSubmit.body.ok, false)
    assert.equal(emptyFailSubmit.body.auth.phase, 'failed')
    assert.match(emptyFailSubmit.body.error, /退出码 3/)
    assert.equal(existsSync(emptyFail.root), false, 'failed login cleanup removes the now-empty .dsh-provider-google-accounts root')

    // Cancel with no sibling account directory removes the now-empty parent root.
    const emptyCancel = switchMockHome('empty-cancel-home', undefined)
    process.env.MOCK_AGY_DUP_MODE = 'manual'
    const emptyCancelStart = await mockPost({ action: 'login-start', mode: 'manual', alias: 'Cancel Empty Root' })
    assert.equal(emptyCancelStart.body.ok, true, JSON.stringify(emptyCancelStart.body))
    assert.equal(emptyCancelStart.body.auth.phase, 'waiting')
    assert.equal(existsSync(emptyCancel.root), true, 'cancel starts with a temporary root')
    const emptyCancelResult = await mockPost({ action: 'login-cancel' })
    assert.equal(emptyCancelResult.body.ok, true)
    assert.equal(emptyCancelResult.body.auth.phase, 'idle')
    assert.equal(existsSync(emptyCancel.root), false, 'cancel cleanup removes the now-empty .dsh-provider-google-accounts root')

    // login-submit detaches the job before the delayed status/save, so a
    // concurrent login-cancel must not delete the directory being committed.
    {
      const race = switchMockHome('race-submit-home', { version: 1, accounts: [], active: '', dismissedHostEmails: [], loadBalance: false })
      process.env.MOCK_AGY_DUP_MODE = 'manual'
      const statusMarker = join(mockRoot, 'race-submit-status.marker')
      process.env.MOCK_AGY_STATUS_MARKER = statusMarker
      process.env.MOCK_AGY_STATUS_DELAY_MS = '700'
      const raceStart = await mockPost({ action: 'login-start', mode: 'manual', alias: 'Race Submit' })
      assert.equal(raceStart.body.ok, true, JSON.stringify(raceStart.body))
      assert.equal(raceStart.body.auth.phase, 'waiting')
      const raceDirs = readdirSync(race.root)
      assert.equal(raceDirs.length, 1)
      const raceDir = join(race.root, raceDirs[0])
      const submitPromise = mockPost({ action: 'login-submit', code: 'race-auth-code', alias: 'Race Submit' })
      const markerDeadline = Date.now() + 5000
      while (!existsSync(statusMarker) && Date.now() < markerDeadline) await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(existsSync(statusMarker), true, 'login-submit race: submit reached the delayed status check')
      const cancelDuringSubmit = await mockPost({ action: 'login-cancel' })
      assert.equal(cancelDuringSubmit.body.ok, true, JSON.stringify(cancelDuringSubmit.body))
      assert.equal(cancelDuringSubmit.body.auth.phase, 'idle', 'login-submit race: cancel finds no job once submit detached it')
      assert.equal(existsSync(raceDir), true, 'login-submit race: login-cancel does not delete the submit-in-flight directory')
      const submittedRace = await submitPromise
      assert.equal(submittedRace.body.ok, true, JSON.stringify(submittedRace.body))
      assert.equal(submittedRace.body.accounts.length, 1)
      const raceAccount = submittedRace.body.accounts[0]
      assert.equal(raceAccount.alias, 'Race Submit')
      assert.equal(raceAccount.email, 'existing@example.test')
      assert.equal(raceAccount.id, raceDirs[0])
      assert.equal(existsSync(raceDir), true, 'login-submit race: submitted account directory survives the concurrent cancel')
      const raceStore = JSON.parse(readFileSync(join(race.dsh, 'provider-agents.json'), 'utf8')).providers['google-ai-plan']
      assert.equal(raceStore.accounts.length, 1)
      assert.equal(raceStore.accounts[0].dir, raceDir)
      assert.deepEqual(readdirSync(race.root), [raceDirs[0]], 'login-submit race: only the committed account directory remains')
      const cancelAfterCommit = await mockPost({ action: 'login-cancel' })
      assert.equal(cancelAfterCommit.body.ok, true)
      assert.equal(existsSync(raceDir), true, 'login-submit race: login-cancel after commit never deletes a committed directory')
      delete process.env.MOCK_AGY_STATUS_MARKER
      delete process.env.MOCK_AGY_STATUS_DELAY_MS
    }

    // login-status detaches the job before the delayed finalizing status/save,
    // so a concurrent login-cancel must not delete the directory being committed.
    {
      const race = switchMockHome('race-status-home', { version: 1, accounts: [], active: '', dismissedHostEmails: [], loadBalance: false })
      process.env.MOCK_AGY_DUP_MODE = 'auto-exit'
      const statusMarker = join(mockRoot, 'race-status-status.marker')
      process.env.MOCK_AGY_STATUS_MARKER = statusMarker
      process.env.MOCK_AGY_STATUS_DELAY_MS = '700'
      const raceStart = await mockPost({ action: 'login-start', mode: 'browser', alias: 'Race Status' })
      assert.equal(raceStart.body.ok, true, JSON.stringify(raceStart.body))
      assert.equal(raceStart.body.auth.phase, 'waiting')
      const raceDirs = readdirSync(race.root)
      assert.equal(raceDirs.length, 1)
      const raceDir = join(race.root, raceDirs[0])
      const statusPromises = []
      const pollDeadline = Date.now() + 5000
      while (!existsSync(statusMarker) && Date.now() < pollDeadline) {
        statusPromises.push(mockPost({ action: 'login-status' }))
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      assert.equal(existsSync(statusMarker), true, 'login-status race: finalizing reached the delayed status check')
      const cancelDuringStatus = await mockPost({ action: 'login-cancel' })
      assert.equal(cancelDuringStatus.body.ok, true, JSON.stringify(cancelDuringStatus.body))
      assert.equal(existsSync(raceDir), true, 'login-status race: login-cancel does not delete the finalizing directory')
      const results = await Promise.all(statusPromises)
      const authenticated = results.find((entry) => entry.body.ok === true && entry.body.authenticated === true)
      assert.ok(authenticated, `login-status race: one status call commits the account: ${JSON.stringify(results.map((entry) => entry.body))}`)
      assert.equal(authenticated.body.accounts.length, 1)
      assert.equal(authenticated.body.accounts[0].id, raceDirs[0])
      assert.equal(existsSync(raceDir), true, 'login-status race: committed directory survives the concurrent cancel')
      const raceStore = JSON.parse(readFileSync(join(race.dsh, 'provider-agents.json'), 'utf8')).providers['google-ai-plan']
      assert.equal(raceStore.accounts.length, 1)
      assert.equal(raceStore.accounts[0].dir, raceDir)
      delete process.env.MOCK_AGY_STATUS_MARKER
      delete process.env.MOCK_AGY_STATUS_DELAY_MS
    }
  } finally {
    try { await mockPost({ action: 'login-cancel' }) } catch {}
    for (const [key, value] of savedMockEnv) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }

  // Cross-platform mock agy contract. Always runs: a temporary Node script
  // behind a native launcher (Windows) or sh shim (POSIX) answers login status
  // and print prompts without needing a real agy installation.
  {
    const unitRoot = join(temp, 'mock-agy-unit')
    const unitHome = join(unitRoot, 'home')
    const unitDsh = join(unitRoot, 'dsh')
    mkdirSync(unitHome, { recursive: true })
    mkdirSync(unitDsh, { recursive: true })
    const unitScript = join(unitRoot, 'mock-agy-unit.mjs')
    writeFileSync(unitScript, [
      "const args = process.argv.slice(2)",
      "if (args[0] === 'login' && args[1] === '--status') { console.log('Signed in as mock-host@example.com'); process.exit(0) }",
      "if (args.includes('--print') || args.includes('-p')) { console.log(JSON.stringify({ status: 'SUCCESS', response: 'GOOGLE_PLAN_TEST_OK', num_turns: 1 })); process.exit(0) }",
      "console.error('unsupported mock agy args: ' + args.join(' '))",
      "process.exit(4)",
      '',
    ].join('\n'))
    const unitCommand = buildAgyCommand(unitRoot, unitScript, 'mock-agy-unit')
    const unitSaved = new Map(['HOME', 'USERPROFILE', 'DSH_HOME', 'FAKE_AGY_NODE', 'FAKE_AGY_SCRIPT'].map((key) => [key, process.env[key]]))
    Object.assign(process.env, {
      HOME: unitHome,
      USERPROFILE: unitHome,
      DSH_HOME: unitDsh,
      FAKE_AGY_NODE: process.execPath,
      FAKE_AGY_SCRIPT: unitScript,
    })
    try {
      const unitProviders = new Map()
      const unitRoutes = new Map()
      registerGoogleAgent({
        subagents: { registerProvider(p) { unitProviders.set(p.name, p) } },
        inject(_deps, callback) { callback({ connection: { fetch: { register(route) { unitRoutes.set(route.path, route); return () => {} } } }, effect(fn) { fn() } }) },
      }, { enabled: true, command: unitCommand, model: '' })
      assert.ok(unitProviders.has('google-ai-plan'), 'mock-agy unit registers the provider')
      const provider = unitProviders.get('google-ai-plan')
      assert.ok(provider instanceof GoogleAiPlanProvider, 'mock-agy unit provider is a GoogleAiPlanProvider')
      assert.equal(provider.name, 'google-ai-plan')
      assert.equal(provider.inheritsParentContext, false, 'mock-agy unit provider does not inherit parent context')

      const run = await provider.start({ prompt: 'Reply exactly GOOGLE_PLAN_TEST_OK', parent: { session: { header: { cwd: process.cwd() } } } })
      const result = await run.result
      await run.dispose()
      assert.equal(result.stopReason, 'completed', `mock-agy unit first call: ${JSON.stringify(result).slice(0, 2000)}`)
      assert.equal(result.output[0].text.trim(), 'GOOGLE_PLAN_TEST_OK', 'mock-agy unit provider.start returns GOOGLE_PLAN_TEST_OK')

      const route = unitRoutes.get('/api/provider-google-accounts')
      assert.ok(route, 'mock-agy unit registers the account route')
      const get = async () => (await route.fetch(new Request('http://local/api/provider-google-accounts', { method: 'GET' }))).json()
      const post = async (body) => {
        const res = await route.fetch(new Request('http://local/api/provider-google-accounts', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }))
        return { status: res.status, body: await res.json() }
      }

      const disabled = await get()
      assert.equal(disabled.ok, true)
      assert.equal(disabled.registered, true)
      assert.equal(disabled.enabled, false, 'mock-agy unit fresh unified store starts disabled')
      assert.deepEqual(disabled.accounts, [], 'mock-agy unit disabled google-ai-plan does not auto-sync host agy')
      assert.equal(disabled.active, '')
      assert.equal(disabled.hostSyncAvailable, false)
      assert.equal(disabled.hostEmail, '')

      const enabling = await post({ action: 'enable' })
      assert.equal(enabling.status, 200)
      assert.equal(enabling.body.ok, true)
      assert.equal(enabling.body.enabled, true)

      const initial = await get()
      assert.equal(initial.ok, true)
      assert.equal(initial.registered, true)
      assert.equal(initial.enabled, true)
      assert.equal(initial.accounts.length, 1)
      const synced = initial.accounts[0]
      assert.equal(synced.id, 'google-host')
      assert.equal(synced.system, false)
      assert.equal(synced.source, 'synced')
      assert.equal(synced.ready, true)
      assert.equal(synced.inUse, false, 'idle mock Google account reports inUse=false')
      assert.equal(synced.inUseCount, 0, 'idle mock Google account reports inUseCount=0')
      assert.equal(synced.active, true)
      assert.equal(synced.email, 'mock-host@example.com')
      assert.equal(synced.label, 'mock-host@example.com')
      assert.equal(synced.rawLabel, 'mock-host@example.com')
      assert.equal(synced.alias, '')
      assert.equal(initial.active, 'google-host')
      assert.equal(initial.hostSyncAvailable, false)
      assert.equal(initial.hostEmail, 'mock-host@example.com')
      const hostEmail = synced.email

      assert.equal((await post({ action: 'rename', id: 'missing', label: 'x' })).status, 404, 'mock-agy unit rename of missing id is 404')
      assert.equal((await post({ action: 'rename', id: 'google-host', label: '   ' })).status, 400, 'mock-agy unit blank rename is 400')
      assert.equal((await post({ action: 'rename', id: 'google-host', label: 'x'.repeat(81) })).status, 400, 'mock-agy unit 81-character rename is 400')

      const renamed = await post({ action: 'rename', id: 'google-host', label: '  Work Host  ' })
      assert.equal(renamed.status, 200)
      assert.equal(renamed.body.ok, true)
      const renamedRow = renamed.body.accounts.find((account) => account.id === 'google-host')
      assert.equal(renamedRow.alias, 'Work Host')
      assert.equal(renamedRow.label, 'Work Host')
      assert.equal(renamedRow.rawLabel, 'Work Host')
      assert.equal(renamedRow.email, hostEmail)

      const refreshed = await get()
      const refreshedRow = refreshed.accounts.find((account) => account.id === 'google-host')
      assert.equal(refreshedRow.alias, 'Work Host', 'mock-agy unit trimmed alias persists across GET')
      assert.equal(refreshedRow.label, 'Work Host')
      assert.equal(refreshedRow.email, hostEmail)
      const storeAfterRename = JSON.parse(readFileSync(join(unitDsh, 'provider-agents.json'), 'utf8'))
      assert.equal(storeAfterRename.providers['google-ai-plan'].accounts[0].alias, 'Work Host')

      const tested = await post({ action: 'test', id: 'google-host' })
      assert.equal(tested.status, 200)
      assert.equal(tested.body.ok, true)
      assert.equal(tested.body.id, 'google-host')
      assert.equal(tested.body.email, hostEmail)
      assert.equal(typeof tested.body.elapsedMs, 'number')
      assert.ok(tested.body.elapsedMs >= 0)
      assert.equal((await post({ action: 'test', id: 'missing' })).status, 404, 'mock-agy unit test of missing id is 404')

      const removed = await post({ action: 'remove', id: 'google-host' })
      assert.equal(removed.status, 200)
      assert.equal(removed.body.ok, true)
      assert.equal(removed.body.accounts.length, 0)
      assert.equal(removed.body.active, '')
      assert.equal(removed.body.hostSyncAvailable, true)
      assert.equal(removed.body.hostEmail, hostEmail)
      const afterRemove = await get()
      assert.equal(afterRemove.accounts.length, 0, 'mock-agy unit GET does not re-add the dismissed host account')
      const storeAfterRemove = JSON.parse(readFileSync(join(unitDsh, 'provider-agents.json'), 'utf8'))
      assert.deepEqual(storeAfterRemove.providers['google-ai-plan'].accounts, [])
      assert.deepEqual(storeAfterRemove.providers['google-ai-plan'].dismissedHostEmails, [hostEmail.toLowerCase()], 'mock-agy unit remove dismisses the host email')

      const resynced = await post({ action: 'sync-host' })
      assert.equal(resynced.status, 200)
      assert.equal(resynced.body.ok, true)
      assert.equal(resynced.body.synced, true)
      assert.equal(resynced.body.accounts.length, 1)
      const restored = resynced.body.accounts[0]
      assert.equal(restored.id, 'google-host')
      assert.equal(restored.source, 'synced')
      assert.equal(restored.ready, true)
      assert.equal(restored.active, true)
      assert.equal(restored.email, hostEmail)
      assert.equal(resynced.body.active, 'google-host')
      assert.equal(resynced.body.hostSyncAvailable, false)
      const storeAfterSync = JSON.parse(readFileSync(join(unitDsh, 'provider-agents.json'), 'utf8'))
      assert.deepEqual(storeAfterSync.providers['google-ai-plan'].dismissedHostEmails, [])
      console.log('mock agy unit section passed: provider.start, host auto-sync, rename/test/remove/sync-host')
    } finally {
      for (const [key, value] of unitSaved) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }

  for (const path of realDshFiles) {
    const before = realStateBefore.get(path)
    const after = existsSync(path) ? readFileSync(path) : null
    if (before === null) assert.equal(after, null, `test must not create the real DSH state file ${path}`)
    else assert.deepEqual(after, before, `test must not modify the real DSH state file ${path}`)
  }

  console.log(`google-agent: ${hasLiveAgy ? 'live agy section' : 'live agy section skipped (official agy not installed)'}; mock agy unit contract and isolated mock agy duplicate login-status/login-submit, empty-root cleanup/sibling retention passed`)
} finally {
  if (previousNoBrowser === undefined) delete process.env.DSH_PROVIDER_HUB_NO_BROWSER
  else process.env.DSH_PROVIDER_HUB_NO_BROWSER = previousNoBrowser
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  rmSync(temp, { recursive: true, force: true })
}
