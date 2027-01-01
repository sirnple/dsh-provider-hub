import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerGoogleAgent } from '../../dist/google-agent.js'

const previousNoBrowser = process.env.DSH_PROVIDER_HUB_NO_BROWSER
process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'

const temp = mkdtempSync(join(tmpdir(), 'dsh-google-accounts-test-'))
process.env.USERPROFILE = join(temp, 'home')
process.env.HOME = join(temp, 'home')
process.env.DSH_HOME = join(temp, 'dsh')
const fixture = fileURLToPath(new URL('../helpers/fixtures/fake-agy.mjs', import.meta.url))
const wrapper = join(temp, process.platform === 'win32' ? 'fake-agy.exe' : 'fake-agy')
if (process.platform === 'win32') {
  const csc = [
    'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
    'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
  ].find(existsSync)
  assert.ok(csc, 'C# compiler is available to build the temporary fake agy wrapper')
  execFileSync(csc, ['/nologo', '/target:exe', `/out:${wrapper}`, fileURLToPath(new URL('../helpers/fixtures/fake-agy.cs', import.meta.url))], { stdio: 'pipe' })
} else {
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 })
}
const proxy = fileURLToPath(new URL('../../dist/agy-acp-proxy.js', import.meta.url))
process.env.FAKE_AGY_NODE = process.execPath
process.env.FAKE_AGY_SCRIPT = fixture
try {
  const routes = new Map()
  const providers = new Map()
  let acp = { agents: { grok: { name: 'Grok Build · kept' } }, handoffHistoryTool: true }
  const editor = {
    entries: () => [{ options: { id: 'dsh-acp-adapter', config: acp } }],
    edit: async (_entry, change) => { const next = change(acp); if (next !== acp) acp = next },
  }
  const ctx = {
    get(name) { return name === 'configEditor' ? editor : undefined },
    subagents: { registerProvider(p) { providers.set(p.name, p) } },
    inject(_d, cb) { cb({ connection: { fetch: { register(r) { routes.set(r.path, r); return () => {} } } }, effect(f) { f() } }) },
  }
  registerGoogleAgent(ctx, { enabled: true, command: wrapper, model: '' })
  const route = routes.get('/api/provider-google-accounts')
  assert.ok(route)
  const get = async () => route.fetch(new Request('http://local/api/provider-google-accounts', { method: 'GET' })).then((r) => r.json())
  const post = async (body) => {
    const r = await route.fetch(new Request('http://local/api/provider-google-accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
    return { status: r.status, data: await r.json() }
  }

  // The fake host has no host agy login, so the unified account list starts empty (no read-only system row).
  const listed = await get()
  assert.equal(listed.ok, true, JSON.stringify(listed))
  assert.equal(listed.registered, true)
  assert.deepEqual(listed.accounts, [])
  assert.equal(listed.active, '')
  assert.equal(listed.hostSyncAvailable, false)
  assert.equal(listed.hostEmail, '')
  assert.equal((await post({ action: 'remove', id: 'system' })).status, 404)

  const provider = providers.get('google-ai-plan')
  assert.ok(provider)
  const runFor = async () => {
    const run = await provider.start({ prompt: 'fixture', parent: { session: { header: { cwd: temp } } } })
    const result = await run.result
    await run.dispose()
    return result
  }
  let result = await runFor()
  assert.equal(result.stopReason, 'completed')
  assert.equal(result.output[0].text, 'SYSTEM_AGY_ACCOUNT_OK')

  const started = await post({ action: 'login-start' })
  assert.equal(started.status, 200)
  assert.equal(started.data.auth.phase, 'waiting', JSON.stringify(started))
  assert.match(started.data.auth.url, /^https:\/\/accounts\.google\.com\//)
  const rejected = await post({ action: 'login-submit', code: 'wrong-code', alias: 'isolated fixture' })
  assert.equal(rejected.data.ok, false)
  assert.match(rejected.data.error, /退出码 3/)
  assert.equal(rejected.data.auth.phase, 'failed')
  assert.equal(existsSync(join(temp, 'home', '.dsh-provider-google-accounts')), false, 'failed sign-in removes its isolated directory and now-empty root')

  const start2 = await post({ action: 'login-start' })
  assert.equal(start2.data.auth.phase, 'waiting', JSON.stringify(start2))
  const submitted = await post({ action: 'login-submit', code: 'fixture-code', alias: 'isolated fixture' })
  assert.equal(submitted.data.ok, true, JSON.stringify(submitted))
  assert.equal(submitted.data.accounts.length, 1)
  const added = submitted.data.accounts[0]
  assert.equal(added.system, false)
  assert.equal(added.source, 'isolated')
  assert.equal(added.ready, true)
  assert.equal(added.email, 'isolated@example.test')
  assert.equal(added.alias, 'isolated fixture')
  assert.equal(added.label, 'isolated fixture')
  assert.equal(added.rawLabel, 'isolated fixture')
  assert.equal(added.active, true, 'first isolated login becomes the active account')
  assert.equal(submitted.data.active, added.id)
  const unified = JSON.parse(readFileSync(join(temp, 'dsh', 'provider-agents.json'), 'utf8'))
  const store = unified.providers['google-ai-plan']
  assert.equal(unified.version, 1)
  assert.equal(store.enabled, true)
  assert.equal(store.accounts.length, 1)
  assert.equal(store.accounts[0].id, added.id)
  assert.equal(store.accounts[0].source, 'isolated')
  assert.equal(store.active, added.id)
  assert.deepEqual(store.dismissedHostEmails, [])
  const accountDir = join(temp, 'home', '.dsh-provider-google-accounts', added.id)
  assert.ok(lstatSync(join(accountDir, '.app')).isDirectory())

  const googleAccountsRoot = join(temp, 'home', '.dsh-provider-google-accounts')
  const entriesWithSibling = readdirSync(googleAccountsRoot)
  const cancelStart = await post({ action: 'login-start' })
  assert.equal(cancelStart.data.auth.phase, 'waiting', JSON.stringify(cancelStart))
  const cancelWithSibling = await post({ action: 'login-cancel' })
  assert.equal(cancelWithSibling.data.ok, true)
  assert.equal(existsSync(googleAccountsRoot), true, 'cancelled sign-in keeps the root while a sibling account directory exists')
  assert.deepEqual(readdirSync(googleAccountsRoot), entriesWithSibling, 'cancel removes only its temporary dir and preserves the sibling account dir')

  result = await runFor()
  assert.equal(result.stopReason, 'completed')
  assert.equal(result.output[0].text, 'ISOLATED_AGY_ACCOUNT_OK')
  const activated = await post({ action: 'activate', id: added.id })
  assert.equal(activated.status, 200)
  assert.equal(activated.data.ok, true)
  assert.equal(activated.data.accounts.find((a) => a.id === added.id).active, true)
  assert.equal((await post({ action: 'activate', id: 'missing' })).status, 404)

  const projected = acp.agents['google-ai-plan']
  assert.ok(projected, 'activation projects Antigravity into ACP model menu')
  assert.equal(projected.runtime, 'antigravity')
  assert.equal(projected.command, process.execPath)
  assert.deepEqual(projected.args.slice(0, 2), [proxy, wrapper])
  assert.equal(projected.env.USERPROFILE, accountDir)
  assert.ok(projected.args.includes('--gemini-dir'))
  assert.equal(projected.name, 'Antigravity · isolated fixture', 'account alias is preferred in the projected name')
  assert.equal(acp.agents.grok.name, 'Grok Build · kept')

  result = await runFor()
  assert.equal(result.stopReason, 'completed')
  assert.equal(result.output[0].text, 'ISOLATED_AGY_ACCOUNT_OK')

  const removed = await post({ action: 'remove', id: added.id })
  assert.equal(removed.status, 200)
  assert.equal(removed.data.ok, true)
  assert.deepEqual(removed.data.accounts, [])
  assert.equal(removed.data.active, '')
  assert.equal(removed.data.hostSyncAvailable, false)
  assert.equal(existsSync(accountDir), false, 'removal deletes isolated credentials directory')
  assert.equal(acp.agents['google-ai-plan'], undefined, 'removing the last isolated account clears its ACP projection')
  assert.equal(acp.agents.grok.name, 'Grok Build · kept')

  result = await runFor()
  assert.equal(result.stopReason, 'completed')
  assert.equal(result.output[0].text, 'SYSTEM_AGY_ACCOUNT_OK')
  console.log('google-accounts: empty host list, isolated add/callback, wrong-code rejection, alias projection, persistence, first-active switch, per-account execution and remove passed')
} finally {
  if (previousNoBrowser === undefined) delete process.env.DSH_PROVIDER_HUB_NO_BROWSER
  else process.env.DSH_PROVIDER_HUB_NO_BROWSER = previousNoBrowser
  rmSync(temp, { recursive: true, force: true })
}
