import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyAccountStore,
  buildUpstreamConfig,
  defaultStore,
  grokIdentityKey,
  listAccounts,
  loadStore,
  mutateAccounts,
  readAuthIdentity,
  saveStore,
} from '../../dist/agent-accounts.js'
import { apply as applyGrokAgent } from '../../dist/grok-agent.js'

const settings = { command: '/opt/grok/bin/grok' }
const originalHome = process.env.DSH_HOME
const tempDirs = []
// Absolute account homes that pass path.isAbsolute() on every platform.
const groakWork = join(tmpdir(), 'groak-work')
const groakHome = join(tmpdir(), 'groak-home')
const groakX = join(tmpdir(), 'groak-x')
const makeTemp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

let s = defaultStore()
assert.equal(s.accounts.length, 0)
const empty = buildUpstreamConfig({ agents: { other: { name: 'Other' }, grok: { name: 'old' } }, handoffHistoryTool: false }, settings, s)
assert.equal('grok' in empty.agents, false)
assert.ok(empty.agents.other)
assert.equal(empty.handoffHistoryTool, true)

s = mutateAccounts(s, { action: 'add', label: '工作号', id: 'work', home: groakWork })
assert.equal(s.accounts.length, 1)
assert.equal(s.accounts[0].id, 'grok-work')
assert.equal(s.accounts[0].active, true)
s = mutateAccounts(s, { action: 'add', label: '个人号', id: 'home', home: groakHome })
assert.equal(s.accounts.length, 2)
assert.equal(s.accounts[1].active, false)
assert.equal(listAccounts(s)[0].route, 'acp-grok')
assert.equal(listAccounts(s)[1].route, '')
assert.equal(listAccounts(s)[0].inUse, false, 'idle Grok account reports inUse=false')
assert.equal(listAccounts(s)[0].inUseCount, 0, 'idle Grok account reports inUseCount=0')
assert.throws(() => mutateAccounts(s, { action: 'add', label: 'dup', id: 'grok-work', home: groakX }), /已存在/)
assert.throws(() => mutateAccounts(s, { action: 'add', label: 'rel', home: 'relative' }), /绝对路径/)

let c = buildUpstreamConfig({ agents: { other: { name: 'Other' }, grok: { name: 'old' }, 'grok-stale': { name: 'stale' } }, handoffHistoryTool: false }, settings, s)
assert.ok(c.agents.other)
assert.ok(c.agents.grok)
assert.equal('grok-work' in c.agents, false)
assert.equal('grok-home' in c.agents, false)
assert.equal('grok-stale' in c.agents, false)
assert.equal(c.agents.grok.env.GROK_HOME, groakWork)
assert.equal(c.agents.grok.runtime, 'grok')
assert.equal('accountGroup' in c.agents.grok, false)
assert.equal(c.agents.grok.name, 'Grok Build · 工作号')
assert.ok(c.agents.grok.args.includes('--allow'))
assert.equal(c.agents.grok.args[c.agents.grok.args.indexOf('--allow') + 1], 'MCPTool(dshteam_*__*)')
assert.ok(c.agents.grok.args.includes('--no-leader'))
assert.equal(c.agents.grok.args.includes('--always-approve'), false)
assert.equal('DSH_GROK_AGENT_ROUTE' in c.agents.grok.env, false)
assert.equal('DSH_GROK_AGENT_MODEL' in c.agents.grok.env, false)
assert.equal(c.agents.grok.env.GROK_SUBAGENTS, '0')

s = mutateAccounts(s, { action: 'activate', id: 'grok-home' })
const a = buildUpstreamConfig(c, settings, s)
assert.equal(a.agents.grok.name, 'Grok Build · 个人号')
assert.equal(a.agents.grok.env.GROK_HOME, groakHome)
assert.equal('grok-work' in a.agents, false)
assert.equal('grok-home' in a.agents, false)
s = mutateAccounts(s, { action: 'remove', id: 'grok-home' })
assert.equal(s.accounts.length, 1)
assert.equal(s.accounts[0].id, 'grok-work')
assert.equal(s.accounts[0].active, true)
s = mutateAccounts(s, { action: 'remove', id: 'grok-work' })
assert.equal(s.accounts.length, 0)
assert.equal('grok' in buildUpstreamConfig(a, settings, s).agents, false)

try {
  process.env.DSH_HOME = makeTemp('dsh-agent-accounts-')
  const row = { options: { id: 'include:dsh-acp-adapter', config: { agents: { other: { name: 'Other' }, grok: { name: 'old' } } } } }
  const ctx = { get(name) { if (name === 'configEditor') return { entries: () => [row], edit(entry, fn) { row.options.config = fn(entry.options.config) } } } }
  const one = mutateAccounts(defaultStore(), { action: 'add', label: '工作号', id: 'work', home: groakWork })
  await applyAccountStore(ctx, settings, one)
  assert.equal(loadStore().accounts.length, 1)
  assert.equal(loadStore().accounts[0].active, true)
  assert.equal(row.options.config.agents.grok.env.GROK_HOME, groakWork)
  assert.equal('grok-work' in row.options.config.agents, false)
  const persisted = JSON.parse(readFileSync(join(process.env.DSH_HOME, 'provider-agents.json'), 'utf8'))
  assert.equal(persisted.providers['grok-build'].active, 'grok-work')
  assert.equal(persisted.providers['grok-build'].accounts[0].id, 'grok-work')
  await applyAccountStore(ctx, settings, defaultStore())
  assert.equal(loadStore().accounts.length, 0)
  assert.equal('grok' in row.options.config.agents, false)
  assert.ok(row.options.config.agents.other)

  // readAuthIdentity exposes only public userId/name/email and drops credential fields.
  const fakeHome = join(process.env.DSH_HOME, 'fake-auth-home')
  mkdirSync(fakeHome)
  writeFileSync(join(fakeHome, 'auth.json'), JSON.stringify({
    cookie: {
      key: 'DO_NOT_EXPOSE_SECRET',
      refresh_token: 'DO_NOT_EXPOSE_REFRESH',
      email: 'person@example.com',
      first_name: 'Ada',
      last_name: 'Lovelace',
      user_id: 'grok-user-42',
    },
  }))
  const identity = readAuthIdentity(fakeHome)
  assert.deepEqual(identity, {
    name: 'person@example.com',
    email: 'person@example.com',
    fullName: 'Ada Lovelace',
    userId: 'grok-user-42',
  })
  assert.equal(JSON.stringify(identity).includes('DO_NOT_EXPOSE'), false)
  assert.equal('key' in identity || 'refresh_token' in identity, false)

  // Numeric user_id becomes a public string userId; secrets stay out even without an email.
  const userIdHome = join(process.env.DSH_HOME, 'user-id-auth-home')
  mkdirSync(userIdHome)
  writeFileSync(join(userIdHome, 'auth.json'), JSON.stringify({
    account: {
      user_id: 98765,
      first_name: 'Grace',
      last_name: 'Hopper',
      access_token: 'DO_NOT_EXPOSE_ACCESS',
      refresh_token: 'DO_NOT_EXPOSE_REFRESH',
    },
  }))
  const userIdIdentity = readAuthIdentity(userIdHome)
  assert.deepEqual(userIdIdentity, {
    name: 'Grace Hopper',
    email: '',
    fullName: 'Grace Hopper',
    userId: '98765',
  })
  assert.equal(JSON.stringify(userIdIdentity).includes('DO_NOT_EXPOSE'), false)
  assert.equal(readAuthIdentity(join(process.env.DSH_HOME, 'missing-home')), undefined)

  // grokIdentityKey priority: email > uid > name, with trim/lowercase normalization.
  assert.equal(grokIdentityKey({ email: 'User@Example.com', userId: 'UID-1', name: 'Fallback Name' }), 'email:user@example.com')
  assert.equal(grokIdentityKey({ email: '  ', userId: ' UID-1 ', name: 'Fallback Name' }), 'uid:uid-1')
  assert.equal(grokIdentityKey({ email: '', userId: 42, name: 'Fallback Name' }), 'uid:42')
  assert.equal(grokIdentityKey({ email: '', userId: '', name: ' Fallback Name ' }), 'name:fallback name')
  assert.equal(grokIdentityKey({ email: '', userId: '', name: '   ' }), '')
  assert.equal(grokIdentityKey({}), '')
  assert.equal(grokIdentityKey(undefined), '')
  assert.equal(grokIdentityKey(null), '')

  // listAccounts reports authFilePresent only for a non-empty auth.json.
  const missingAuthHome = join(process.env.DSH_HOME, 'missing-auth-home')
  const zeroAuthHome = join(process.env.DSH_HOME, 'zero-byte-auth-home')
  const nonEmptyAuthHome = join(process.env.DSH_HOME, 'non-empty-auth-home')
  mkdirSync(missingAuthHome)
  mkdirSync(zeroAuthHome)
  mkdirSync(nonEmptyAuthHome)
  writeFileSync(join(zeroAuthHome, 'auth.json'), '')
  writeFileSync(join(nonEmptyAuthHome, 'auth.json'), JSON.stringify({ email: 'person@example.com' }))
  const authPresence = listAccounts({
    version: 1,
    accounts: [
      { id: 'grok-missing-auth', label: 'Missing auth', home: missingAuthHome, active: true },
      { id: 'grok-zero-auth', label: 'Zero auth', home: zeroAuthHome, active: false },
      { id: 'grok-full-auth', label: 'Full auth', home: nonEmptyAuthHome, active: false },
    ],
  })
  assert.equal(authPresence.length, 3)
  assert.equal(authPresence.find((account) => account.id === 'grok-missing-auth')?.authFilePresent, false, 'missing auth.json reports authFilePresent=false')
  assert.equal(authPresence.find((account) => account.id === 'grok-zero-auth')?.authFilePresent, false, '0-byte auth.json reports authFilePresent=false')
  assert.equal(authPresence.find((account) => account.id === 'grok-full-auth')?.authFilePresent, true, 'non-empty auth.json reports authFilePresent=true')

  saveStore({ version: 1, accounts: [{ id: 'grok-work', label: 'Grok 账号 1', home: fakeHome, active: true, autoLabel: true }] })
  assert.equal(loadStore().accounts[0].label, 'person@example.com')
  assert.throws(() => mutateAccounts(loadStore(), { action: 'rename', id: 'grok-work', label: '   ' }), /不能为空/)
  const renamed = mutateAccounts(loadStore(), { action: 'rename', id: 'grok-work', label: '我的工作号' })
  assert.equal(renamed.accounts[0].label, '我的工作号')
  assert.equal(renamed.accounts[0].autoLabel, false)
  saveStore(renamed)
  assert.equal(loadStore().accounts[0].label, '我的工作号')

  // A plugin reload/restart re-projects saved native Grok accounts through the
  // Host configEditor, upgrading old --always-approve profiles automatically.
  process.env.DSH_HOME = makeTemp('dsh-agent-startup-')
  const savedHome = join(process.env.DSH_HOME, 'grok-saved')
  mkdirSync(savedHome)
  saveStore({ version: 1, accounts: [{ id: 'grok-saved', label: 'Saved', home: savedHome, active: true }] })
  const startupRow = { options: { id: 'include:dsh-acp-adapter', config: { agents: { other: { name: 'Other' } } } } }
  let startupEdits = 0
  const startupEditor = {
    entries: () => [startupRow],
    edit: async (entry, fn) => { startupRow.options.config = fn(entry.options.config); startupEdits += 1 },
  }
  const startupChild = {
    get(name) { return name === 'configEditor' ? startupEditor : undefined },
    configEditor: startupEditor,
    effect(fn) { const dispose = fn(); return () => dispose?.() },
  }
  applyGrokAgent({
    subagents: { registerProvider() { return () => {} } },
    logger: { info() {}, warn(message) { throw new Error(String(message)) } },
    inject(_deps, callback) { callback(startupChild) },
  }, { command: 'C:\\test\\grok.exe' })
  await new Promise((resolve) => setTimeout(resolve, 900))
  const projected = startupRow.options.config.agents.grok
  assert.equal(startupEdits, 1)
  assert.equal(projected.runtime, 'grok')
  assert.equal(projected.args[projected.args.indexOf('--allow') + 1], 'MCPTool(dshteam_*__*)')
  assert.equal(projected.args.includes('--always-approve'), false)
} finally {
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
  const leftovers = tempDirs.filter((dir) => existsSync(dir))
  if (leftovers.length > 0) throw new Error(`temp dirs left behind: ${leftovers.join(', ')}`)
}

console.log('agent-accounts: no implicit default; empty/add/activate/remove/persistence; readAuthIdentity userId without secrets; grokIdentityKey email>uid>name precedence; temp cleanup passed')
