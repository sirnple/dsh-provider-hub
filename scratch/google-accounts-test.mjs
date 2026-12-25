import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerGoogleAgent } from '../plugin/google-agent.js'

const temp = mkdtempSync(join(tmpdir(), 'dsh-google-accounts-test-'))
process.env.USERPROFILE = join(temp, 'home')
process.env.DSH_HOME = join(temp, 'dsh')
const separator = process.platform === 'win32' ? '\\' : '/'
  const fixture = join(process.cwd(), 'scratch', 'fixtures', 'fake-agy.mjs').split(separator).join(separator)
  const wrapper = join(process.cwd(), 'scratch', 'fixtures', 'fake-agy.exe')
  const proxy = join(process.cwd(), 'plugin', 'agy-acp-proxy.js')
process.env.FAKE_AGY_NODE = process.execPath
process.env.FAKE_AGY_SCRIPT = fixture
try {
  const routes = new Map(); const providers = new Map()
  let acp = { agents: { grok: { name: 'Grok Build · kept' } }, handoffHistoryTool: true }
  const editor = { entries: () => [{ options: { id: 'dsh-acp-adapter', config: acp } }], edit: async (_entry, change) => { const next = change(acp); if (next !== acp) acp = next } }
  const ctx = { get(name) { return name === 'configEditor' ? editor : undefined }, subagents: { registerProvider(p) { providers.set(p.name, p) } }, inject(_d, cb) { cb({ connection: { fetch: { register(r) { routes.set(r.path, r); return () => {} } } }, effect(f) { f() } }) } }
  registerGoogleAgent(ctx, { enabled: true, command: wrapper, model: '' })
  const route = routes.get('/api/provider-google-accounts'); assert.ok(route)
  const get = async () => route.fetch(new Request('http://local/api/provider-google-accounts', { method: 'GET' })).then(r => r.json())
  const post = async (body) => { const r = await route.fetch(new Request('http://local/api/provider-google-accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })); return { status: r.status, data: await r.json() } }
  let listed = await get(); assert.equal(listed.ok, true, JSON.stringify(listed)); assert.equal(listed.accounts.length, 1); assert.equal(listed.accounts[0].system, true); assert.equal(listed.accounts[0].ready, false)
  const provider = providers.get('google-ai-plan'); assert.ok(provider)
  const runFor = async () => { const run = await provider.start({ prompt: 'fixture', parent: { session: { header: { cwd: temp } } } }); const result = await run.result; await run.dispose(); return result }
  let result = await runFor(); assert.equal(result.stopReason, 'completed'); assert.equal(result.output[0].text, 'SYSTEM_AGY_ACCOUNT_OK')
  const started = await post({ action: 'login-start' }); assert.equal(started.status, 200); assert.equal(started.data.auth.phase, 'waiting', JSON.stringify(started)); assert.match(started.data.auth.url, /^https:\/\/accounts\.google\.com\//)
  const rejected = await post({ action: 'login-submit', code: 'wrong-code', alias: 'isolated fixture' }); assert.equal(rejected.data.ok, false); assert.match(rejected.data.error, /退出码 3/); assert.equal(rejected.data.auth.phase, 'failed'); assert.equal(readdirSync(join(temp, 'home', '.dsh-provider-google-accounts')).length, 0, 'failed sign-in removes its isolated directory')
  const start2 = await post({ action: 'login-start' }); assert.equal(start2.data.auth.phase, 'waiting', JSON.stringify(start2))
  const submitted = await post({ action: 'login-submit', code: 'fixture-code', alias: 'isolated fixture' }); assert.equal(submitted.data.ok, true, JSON.stringify(submitted)); assert.equal(submitted.data.accounts.length, 2)
  const added = submitted.data.accounts.find(a => !a.system); assert.equal(added.ready, true); assert.equal(added.email, 'isolated@example.test'); assert.equal(added.active, false)
  const store = JSON.parse(readFileSync(join(temp, 'dsh', 'provider-google-accounts.json'), 'utf8')); assert.equal(store.accounts.length, 1); assert.ok(lstatSync(join(temp, 'home', '.dsh-provider-google-accounts', added.id, '.app')).isDirectory())
  result = await runFor(); assert.equal(result.stopReason, 'completed'); assert.equal(result.output[0].text, 'SYSTEM_AGY_ACCOUNT_OK')
  const activated = await post({ action: 'activate', id: added.id }); assert.equal(activated.data.accounts.find(a => a.id === added.id).active, true); assert.equal(activated.data.accounts.find(a => a.system).active, false)
  const projected = acp.agents['google-ai-plan']; assert.ok(projected, 'activation projects Google AI Plan into ACP model menu'); assert.equal(projected.runtime, 'antigravity'); assert.equal(projected.command, process.execPath); assert.deepEqual(projected.args.slice(0, 2), [proxy, wrapper]); assert.equal(projected.env.USERPROFILE, join(temp, 'home', '.dsh-provider-google-accounts', added.id)); assert.ok(projected.args.includes('--gemini-dir')); assert.equal(projected.name, 'Google AI Plan · isolated@example.test'); assert.equal(acp.agents.grok.name, 'Grok Build · kept')
  result = await runFor(); assert.equal(result.stopReason, 'completed'); assert.equal(result.output[0].text, 'ISOLATED_AGY_ACCOUNT_OK')
  const accountDir = join(temp, 'home', '.dsh-provider-google-accounts', added.id)
  const removed = await post({ action: 'remove', id: added.id }); assert.equal(removed.data.ok, true); assert.equal(removed.data.accounts.length, 1); assert.equal(removed.data.accounts[0].active, true); assert.equal(existsSync(accountDir), false, 'removal deletes isolated credentials directory')
  assert.equal(acp.agents['google-ai-plan'].env.USERPROFILE, undefined); assert.deepEqual(acp.agents['google-ai-plan'].args, [proxy, wrapper, 'acp', '--disable-telemetry', '--include-default-customizations=false'])
  result = await runFor(); assert.equal(result.stopReason, 'completed'); assert.equal(result.output[0].text, 'SYSTEM_AGY_ACCOUNT_OK')
  console.log('google-accounts: isolated add/callback, wrong-code rejection, persistence, switch, per-account execution and remove passed')
} finally { rmSync(temp, { recursive: true, force: true }) }
