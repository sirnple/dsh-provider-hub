import assert from 'node:assert/strict'
import {
  carryPermissionMode,
  handoffSourceForStep,
  installHandoffPermissions,
  permissionKnobsFromEvents,
} from '../plugin/handoff-permissions.js'

function fakeSession(id, events = []) {
  return {
    id,
    events,
    async readEvents() { return this.events },
    append(type, data) {
      const event = { type, data, seq: this.events.length }
      this.events.push(event)
      return [event]
    },
  }
}

const sourceDefaults = [
  { type: 'permission/preset', data: { preset: 'workspace-write' } },
  { type: 'sandbox/mode', data: { mode: 'workspace-write' } },
  { type: 'approval/policy', data: { policy: 'ask' } },
]
assert.deepEqual(permissionKnobsFromEvents(sourceDefaults), { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' })
assert.deepEqual(permissionKnobsFromEvents([{ type: 'sandbox/mode', data: { mode: 'invalid' } }, { type: 'approval/policy', data: { policy: 'maybe' } }]), { preset: null, sandbox: null, approval: null })

const source = fakeSession('source', [...sourceDefaults])
const target = fakeSession('target', [...sourceDefaults])
const state = new Map([[source, 'danger-full-access'], [target, 'workspace-write']])
const calls = []
const presets = {
  names: ['workspace-write', 'danger-full-access', 'auto'],
  current: session => state.get(session) ?? 'custom',
  set: (session, name) => {
    calls.push([session.id, name])
    state.set(session, name)
    if (name === 'danger-full-access') {
      session.append('permission/preset', { preset: name })
      session.append('sandbox/mode', { mode: 'danger-full-access' })
      session.append('approval/policy', { policy: 'never' })
    }
  },
}
assert.deepEqual(await carryPermissionMode(source, target, presets), { changed: true, full: true })
assert.deepEqual(calls, [['target', 'danger-full-access']])
assert.deepEqual(state.get(target), 'danger-full-access')
assert.equal(target.events.at(-1).data.policy, 'never')

const standardSource = fakeSession('standard-source', [...sourceDefaults])
const standardTarget = fakeSession('standard-target', [...sourceDefaults])
state.set(standardSource, 'workspace-write')
state.set(standardTarget, 'workspace-write')
presets.set = (session, name) => {
  calls.push([session.id, name])
  state.set(session, name)
}
assert.deepEqual(await carryPermissionMode(standardSource, standardTarget, presets), { changed: true, full: false })
assert.equal(standardTarget.events.length, 3)

const customSource = fakeSession('custom-source', [
  { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
  { type: 'approval/policy', data: { policy: 'never' } },
])
const customTarget = fakeSession('custom-target', [...sourceDefaults])
state.set(customSource, 'custom')
assert.deepEqual(await carryPermissionMode(customSource, customTarget, presets), { changed: true, full: true })
assert.deepEqual(customTarget.events.slice(3), [
  { type: 'sandbox/mode', data: { mode: 'danger-full-access' }, seq: 3 },
  { type: 'approval/policy', data: { policy: 'never' }, seq: 4 },
])
const partialCustom = fakeSession('partial-source', [
  { type: 'sandbox/mode', data: { mode: 'danger-full-access' } },
  { type: 'approval/policy', data: { policy: 'ask' } },
])
assert.equal((await carryPermissionMode(partialCustom, fakeSession('partial-target', [...sourceDefaults]), presets)).full, false)

const delivery = { source: { kind: 'acp-handoff', part: 'delivery', operationId: 'handoff-1' } }
const record = { sourceSessionId: 'source', destinationSessionId: 'target' }
const boundStore = {
  marker: 'bound',
  readHandoff(targetId, operationId) {
    assert.equal(this.marker, 'bound')
    assert.equal(operationId, 'handoff-1')
    return targetId === 'target' ? record : undefined
  },
}
assert.equal(handoffSourceForStep([delivery], { store: boundStore }).operationId, 'handoff-1')
assert.equal(handoffSourceForStep([delivery], { store: boundStore }).read('target', 'handoff-1'), record)
assert.equal(handoffSourceForStep([{ source: { kind: 'user' } }], { store: { readHandoff: () => record } }), undefined)

let handler
const eventHandlers = new Map()
let cleanup
const live = new Map([['source', source], ['target', target]])
const warnings = []
const applied = []
const child = {
  permissionPresets: {
    names: ['workspace-write', 'danger-full-access'],
    current: session => state.get(session) ?? 'custom',
    set: (session, name) => { applied.push([session.id, name]); state.set(session, name) },
  },
  sessions: { get: id => live.get(id) },
  acpHandoffs: { store: { readHandoff: (id, op) => op === 'handoff-1' && id === 'target' ? record : undefined } },
  on: (name, fn, options) => {
    if (name === 'agent/pre-step') {
      assert.deepEqual(options, { prepend: true })
      handler = fn
    } else if (name === 'approval/request') {
      assert.deepEqual(options, { prepend: true })
      eventHandlers.set(name, fn)
    } else {
      assert.ok(name === 'dsh-acp/binary-permission-policy' || name === 'dsh-acp/permission-policy')
      eventHandlers.set(name, fn)
    }
    return () => { if (name === 'agent/pre-step') handler = undefined; else eventHandlers.delete(name) }
  },
  effect: fn => { cleanup = fn() },
}
installHandoffPermissions({ inject: (deps, fn) => { assert.deepEqual(deps, ['permissionPresets', 'sessions', 'acpHandoffs']); fn(child) } }, (message, error) => warnings.push([message, error]))
const decision = { kind: 'enter', messages: [delivery] }
assert.equal(await handler({ agent: { id: 'target', session: target } }, async () => decision), decision)
assert.deepEqual(applied, [['target', 'danger-full-access']])
for (const policyEvent of ['dsh-acp/binary-permission-policy', 'dsh-acp/permission-policy']) {
  const allow = eventHandlers.get(policyEvent)
  assert.ok(allow)
  assert.deepEqual(await allow({ agent: { id: 'target', session: target } }, () => 'not-applicable'), { decision: 'allow-once' })
  assert.equal(await allow({ agent: { id: 'other', session: standardTarget } }, () => 'not-applicable'), 'not-applicable')
}
const approval = eventHandlers.get('approval/request')
assert.ok(approval)
assert.equal(await approval({ agent: { id: 'target', session: target } }, () => 'unavailable'), 'allowed-once')
assert.equal(await approval({ agent: { id: 'other', session: standardTarget } }, () => 'unavailable'), 'unavailable')
assert.equal(await handler({ agent: { id: 'target', session: target } }, async () => decision), decision)
assert.deepEqual(applied, [['target', 'danger-full-access']], 'second step must not overwrite later target permission changes')
assert.match(warnings[0][0], /source -> target applied \(danger-full-access, native allow-once\)/)
state.set(target, 'workspace-write')
assert.equal(await approval({ agent: { id: 'target', session: target } }, () => 'unavailable'), 'unavailable')
for (const policyEvent of ['dsh-acp/binary-permission-policy', 'dsh-acp/permission-policy']) {
  assert.equal(await eventHandlers.get(policyEvent)({ agent: { id: 'target', session: target } }, () => 'not-applicable'), 'not-applicable')
}
state.set(target, 'danger-full-access')
assert.equal(await approval({ agent: { id: 'target', session: target } }, () => 'unavailable'), 'unavailable', 'manual re-enable must not be treated as inherited full access')
const rejected = { kind: 'reject' }
assert.equal(await handler({ agent: { id: 'target', session: target } }, async () => rejected), rejected)
cleanup()
assert.equal(handler, undefined)
assert.equal(eventHandlers.size, 0)
console.log('handoff-permissions: named/custom knobs, delivery lookup, one-time application and inherited full-access ACP policy passed')
