import assert from 'node:assert/strict'
import { OPENCODE_AGENT_PROVIDER, openCodeAgentStatus, projectOpenCodeAcp, registerOpenCodeAgent, resolveOpenCodeCommand } from '../plugin/opencode-agent.js'

const editorFor = (initial, id = 'include:dsh-acp-adapter') => {
  let config = initial
  return {
    entries: () => [{ options: { id, config } }],
    edit: async (_entry, fn) => { config = fn(config) },
    read: () => config,
  }
}

assert.equal(await projectOpenCodeAcp({}), false, 'missing editor must be a no-op')
assert.equal(await projectOpenCodeAcp({ configEditor: editorFor({}, 'other') }), false, 'missing adapter row must be a no-op')

const editor = editorFor({ agents: { existing: { name: 'Keep', command: 'keep', args: [] } } })
assert.equal(await projectOpenCodeAcp({ configEditor: editor }, 'C:\\Tools\\opencode.exe'), true)
assert.deepEqual(editor.read().agents.existing, { name: 'Keep', command: 'keep', args: [] })
assert.deepEqual(editor.read().agents[OPENCODE_AGENT_PROVIDER], {
  catalogId: 'opencode', name: 'OpenCode · ACP', command: 'C:\\Tools\\opencode.exe', args: ['acp'], env: {}, loginHint: 'opencode auth login',
})

const manual = editorFor({ agents: { opencode: { name: 'My custom', command: 'custom', args: ['--custom'] } } })
await projectOpenCodeAcp({ configEditor: manual }, 'opencode')
assert.deepEqual(manual.read().agents.opencode, { name: 'My custom', command: 'custom', args: ['--custom'] }, 'manual profile must be preserved')

assert.equal(resolveOpenCodeCommand('  ', { OPENCODE_BIN: 'custom-opencode' }), 'custom-opencode')
assert.equal(resolveOpenCodeCommand('', {}), process.platform === 'win32' ? 'opencode.exe' : 'opencode')
assert.equal(resolveOpenCodeCommand('', { OPENCODE_BIN: 'custom-opencode' }), 'custom-opencode')
assert.equal(resolveOpenCodeCommand('literal', { OPENCODE_BIN: 'ignored' }), 'literal')

let route
let handler
const registered = []
const ctx = { inject(deps, cb) { assert.deepEqual(deps, ['connection']); cb({ connection: { fetch: { register(entry) { registered.push(entry); return () => {} } } }, effect(fn) { const d = fn(); return () => d?.() } }) } }
registerOpenCodeAgent(ctx, process.execPath)
assert.equal(registered.length, 1)
assert.equal(registered[0].path, '/api/provider-opencode-status')
const response = await registered[0].fetch()
const body = await response.json()
assert.equal(response.status, 200); assert.equal(body.ok, true); assert.equal(body.id, 'opencode')
const status = openCodeAgentStatus(process.execPath)
assert.equal(status.installed, true); assert.equal(status.kind, 'agent'); assert.ok(status.version)
console.log('opencode-agent: projection, manual-profile preservation, status and route passed')
