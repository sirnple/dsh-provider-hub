import assert from 'node:assert/strict'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { GoogleAiPlanProvider, registerGoogleAgent, resolveAgy } from '../plugin/google-agent.js'

const command = resolveAgy('')
assert.ok(existsSync(command), 'official agy executable discovered')
const providers = new Map()
const routes = new Map()
const ctx = {
  subagents: { registerProvider(p) { providers.set(p.name, p) } },
  inject(_deps, callback) { callback({ connection: { fetch: { register(route) { routes.set(route.path, route); return () => {} } } }, effect(fn) { fn() } }) },
}
registerGoogleAgent(ctx, { enabled: true, command, model: '' })
assert.ok(providers.has('google-ai-plan'))
const provider = providers.get('google-ai-plan')
assert.equal(provider.name, 'google-ai-plan')
assert.equal(provider.inheritsParentContext, false)
const run = await provider.start({ prompt: 'Reply exactly GOOGLE_PLAN_TEST_OK', parent: { session: { header: { cwd: process.cwd() } } } })
const result = await run.result
await run.dispose()
assert.equal(result.stopReason, 'completed')
assert.equal(result.output[0].text.trim(), 'GOOGLE_PLAN_TEST_OK')

const route = routes.get('/api/provider-google-accounts')
assert.ok(route)
const get = async () => (await route.fetch(new Request('http://local/api/provider-google-accounts', { method: 'GET' }))).json()
const post = async (body) => { const res = await route.fetch(new Request('http://local/api/provider-google-accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })); return { status: res.status, body: await res.json() } }
const initial = await get()
assert.equal(initial.ok, true)
const system = initial.accounts.find(a => a.system)
assert.equal(system.ready, true, 'official system login is detected')
assert.equal(system.active, true)
assert.equal((await post({ action: 'remove', id: 'system' })).status, 400)
assert.equal((await post({ action: 'activate', id: 'missing' })).status, 404)

const root = join(homedir(), '.dsh-provider-google-accounts')
const before = new Set(existsSync(root) ? readdirSync(root) : [])
const started = await post({ action: 'login-start' })
assert.equal(started.body.ok, true, `login-start should publish Google URL: ${JSON.stringify(started.body)}`)
assert.match(started.body.auth.url, /^https:\/\/accounts\.google\.com\//)
assert.equal(started.body.auth.phase, 'waiting')
const cancelled = await post({ action: 'login-cancel' })
assert.equal(cancelled.body.ok, true)
assert.equal(cancelled.body.auth.phase, 'idle')
const leftovers = readdirSync(root).filter(name => !before.has(name))
assert.deepEqual(leftovers, [], 'cancelled login removes its temporary isolated directory')
console.log('google-agent: real agy call, system status, login URL, cancel, invalid mutations passed')
