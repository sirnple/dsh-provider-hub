// Regression for the Grok ACP permission_mode bridge:
// 1. pure createGrokPermissionBridge state-machine tests
// 2. optional real local grok.exe end-to-end through dist/grok-acp-proxy.js
//    (15s timeout, isolated temp DSH_HOME, skipped with a reason when unavailable)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createGrokPermissionBridge,
  GROK_PERMISSION_CONFIG_ID,
  GROK_PERMISSION_MODES,
  grokPermissionMetaForMode,
} from '../../dist/grok-acp-proxy.js'

let checks = 0
const ok = (value, message) => { checks += 1; assert.ok(value, message) }
const eq = (actual, expected, message) => { checks += 1; assert.equal(actual, expected, message) }
const deep = (actual, expected, message) => { checks += 1; assert.deepEqual(actual, expected, message) }

const proxyPath = fileURLToPath(new URL('../../dist/grok-acp-proxy.js', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-grok-perm-'))
const previousDshHome = process.env.DSH_HOME

const modelOption = (current = 'grok-4.7') => ({
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: current,
  options: [{ value: 'grok-4.7', name: 'Grok 4.7' }, { value: 'grok-4.6', name: 'Grok 4.6' }],
})
const reasoningOption = (current = 'high') => ({
  id: 'reasoning_effort',
  name: 'Reasoning Effort',
  category: 'reasoning',
  type: 'select',
  currentValue: current,
  options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
})
const permissionOption = (mode) => ({
  id: GROK_PERMISSION_CONFIG_ID,
  name: 'Permission Mode',
  description: 'Controls whether Grok asks for approval before running tools.',
  category: 'mode',
  type: 'select',
  currentValue: mode,
  options: GROK_PERMISSION_MODES,
})

function establish(bridge, {
  id,
  method = 'session/new',
  sessionId,
  cwd = '/repo/work',
  mcpServers = [],
  requestMeta,
  options = [modelOption(), reasoningOption()],
  extraResult = {},
}) {
  const params = { cwd, mcpServers }
  if (method !== 'session/new' && sessionId !== undefined) params.sessionId = sessionId
  if (requestMeta !== undefined) params._meta = requestMeta
  const request = { jsonrpc: '2.0', id, method, params }
  const routed = bridge.handleClientMessage(structuredClone(request))
  eq(routed.toClient, null, `${method} request is forwarded to the child`)
  deep(routed.toChild, request, `${method} request forwarded unchanged`)
  ok(bridge.pendingSessionInit.has(id), `${method} request recorded as pending session init`)
  const response = { jsonrpc: '2.0', id, result: { sessionId, configOptions: options, ...extraResult } }
  const upstream = bridge.handleUpstreamMessage(response)
  ok(!bridge.pendingSessionInit.has(id), `${method} response clears pending session init`)
  return { request, response, upstream, result: upstream.toClient }
}

function beginPermissionSwitch(bridge, { id, sessionId, value }) {
  const request = {
    jsonrpc: '2.0',
    id,
    method: 'session/set_config_option',
    params: { sessionId, configId: GROK_PERMISSION_CONFIG_ID, value },
  }
  const routed = bridge.handleClientMessage(structuredClone(request))
  eq(routed.toClient, null, `permission switch ${JSON.stringify(value)} is intercepted locally`)
  ok(routed.toChild !== null && typeof routed.toChild === 'object', `permission switch ${JSON.stringify(value)} creates a synthetic child request`)
  return { request, routed, synthetic: routed.toChild }
}

const sampleMcpServers = [{ type: 'stdio', name: 'dsh-tools', command: 'node', args: ['server.js'], env: [] }]
let realGrokResult = { status: 'not-run', reason: '' }

try {
  // ------------------------------------------------------------ constants/meta
  eq(GROK_PERMISSION_CONFIG_ID, 'permission_mode', 'permission config id is permission_mode')
  deep(GROK_PERMISSION_MODES.map(option => option.value), ['default', 'auto', 'bypassPermissions'], 'three permission modes in fixed order')
  ok(Object.isFrozen(GROK_PERMISSION_MODES) && GROK_PERMISSION_MODES.every(option => Object.isFrozen(option)), 'permission mode definitions are frozen')
  for (const option of GROK_PERMISSION_MODES) {
    ok(typeof option.name === 'string' && option.name.length > 0, `${option.value} mode has a display name`)
    ok(typeof option.description === 'string' && option.description.length > 0, `${option.value} mode has a description`)
  }
  deep(grokPermissionMetaForMode('default'), { yoloMode: false, autoMode: false }, 'default mode meta flags')
  deep(grokPermissionMetaForMode('auto'), { yoloMode: false, autoMode: true }, 'auto mode meta flags')
  deep(grokPermissionMetaForMode('bypassPermissions'), { yoloMode: true, autoMode: false }, 'bypassPermissions mode meta flags')
  deep(grokPermissionMetaForMode('unknown'), { yoloMode: false, autoMode: false }, 'unknown mode falls back to default meta flags')
  deep(grokPermissionMetaForMode(), { yoloMode: false, autoMode: false }, 'missing mode falls back to default meta flags')
  eq(createGrokPermissionBridge().initialMode, 'default', 'bridge defaults initialMode to default')
  eq(createGrokPermissionBridge({ initialMode: 'auto' }).initialMode, 'auto', 'bridge accepts initialMode auto')
  eq(createGrokPermissionBridge({ initialMode: 'bypassPermissions' }).initialMode, 'bypassPermissions', 'bridge accepts initialMode bypassPermissions')
  eq(createGrokPermissionBridge({ initialMode: 'invalid' }).initialMode, 'default', 'bridge normalizes invalid initialMode to default')

  // --------------------------- session/new / load / resume injection ---------
  {
    const bridge = createGrokPermissionBridge()
    const mcp = structuredClone(sampleMcpServers)
    const { result } = establish(bridge, {
      id: 1,
      method: 'session/new',
      sessionId: 'sess-new',
      cwd: '/repo/work',
      mcpServers: mcp,
      options: [modelOption('grok-4.7'), reasoningOption('high')],
      extraResult: { modes: { currentModeId: 'ask', availableModes: [] }, extraField: 42 },
    })
    deep(result.result.configOptions, [modelOption('grok-4.7'), reasoningOption('high'), permissionOption('default')], 'session/new injects default permission_mode after original model/reasoning options')
    eq(result.result.sessionId, 'sess-new', 'session/new preserves sessionId')
    eq(result.result.modes.currentModeId, 'ask', 'session/new preserves unrelated result fields')
    eq(result.result.extraField, 42, 'session/new preserves extension result fields')
    const session = bridge.sessions.get('sess-new')
    eq(session.mode, 'default', 'session/new stores initial mode default')
    eq(session.cwd, '/repo/work', 'session/new stores cwd')
    deep(session.mcpServers, mcp, 'session/new stores mcpServers')
    deep(session.lastConfigOptions, [modelOption('grok-4.7'), reasoningOption('high')], 'session/new stores upstream configOptions without synthetic permission entry')

    const bridgeAuto = createGrokPermissionBridge({ initialMode: 'auto' })
    const load = establish(bridgeAuto, {
      id: 2,
      method: 'session/load',
      sessionId: 'sess-load',
      cwd: '/repo/load',
      mcpServers: [],
      options: [modelOption('grok-4.6'), reasoningOption('medium')],
    })
    deep(load.result.result.configOptions, [modelOption('grok-4.6'), reasoningOption('medium'), permissionOption('auto')], 'session/load injects permission_mode currentValue=auto and preserves model/reasoning_effort')
    eq(bridgeAuto.sessions.get('sess-load').mode, 'auto', 'session/load stores mode auto')

    const bridgeBypass = createGrokPermissionBridge({ initialMode: 'bypassPermissions' })
    const resume = establish(bridgeBypass, {
      id: 3,
      method: 'session/resume',
      sessionId: 'sess-resume',
      cwd: '/repo/resume',
      mcpServers: [],
      options: [modelOption('grok-4.7'), reasoningOption('low')],
    })
    deep(resume.result.result.configOptions, [modelOption('grok-4.7'), reasoningOption('low'), permissionOption('bypassPermissions')], 'session/resume injects permission_mode currentValue=bypassPermissions and preserves model/reasoning_effort')
    eq(bridgeBypass.sessions.get('sess-resume').mode, 'bypassPermissions', 'session/resume stores mode bypassPermissions')

    const bridgeMeta = createGrokPermissionBridge()
    const yolo = establish(bridgeMeta, { id: 4, method: 'session/new', sessionId: 'sess-yolo', requestMeta: { yoloMode: true, autoMode: false } })
    deep(yolo.result.result.configOptions[2], permissionOption('bypassPermissions'), 'request _meta.yoloMode injects bypassPermissions')
    const auto = establish(bridgeMeta, { id: 5, method: 'session/load', sessionId: 'sess-auto-meta', requestMeta: { autoMode: true } })
    deep(auto.result.result.configOptions[2], permissionOption('auto'), 'request _meta.autoMode injects auto')
    const noMeta = establish(bridgeMeta, { id: 6, method: 'session/resume', sessionId: 'sess-default-meta', requestMeta: { yoloMode: false, autoMode: false } })
    deep(noMeta.result.result.configOptions[2], permissionOption('default'), 'request _meta false flags inject default')
    eq(bridgeMeta.sessions.get('sess-yolo').mode, 'bypassPermissions', 'meta-derived yolo session mode stored')
    eq(bridgeMeta.sessions.get('sess-auto-meta').mode, 'auto', 'meta-derived auto session mode stored')
    eq(bridgeMeta.sessions.get('sess-default-meta').mode, 'default', 'meta-derived default session mode stored')
  }

  // ---------------- permission switch, replay suppression, success ----------
  {
    const bridge = createGrokPermissionBridge()
    const mcp = structuredClone(sampleMcpServers)
    establish(bridge, { id: 10, sessionId: 's-switch', cwd: '/repo/switch', mcpServers: mcp, options: [modelOption('grok-4.7'), reasoningOption('high')] })
    const first = beginPermissionSwitch(bridge, { id: 11, sessionId: 's-switch', value: 'bypassPermissions' })
    const synthetic = first.synthetic
    eq(synthetic.jsonrpc, '2.0', 'synthetic load is JSON-RPC 2.0')
    ok(typeof synthetic.id === 'string' && synthetic.id.startsWith('__grok_proxy_perm_'), 'synthetic load uses an internal permission request id')
    eq(synthetic.method, 'session/load', 'permission switch is rewritten as session/load')
    deep(synthetic.params, { sessionId: 's-switch', cwd: '/repo/switch', mcpServers: mcp, _meta: { yoloMode: true, autoMode: false } }, 'synthetic session/load carries original cwd/mcpServers and mode _meta')
    ok(bridge.pendingSyntheticLoad.has(synthetic.id), 'synthetic load id is pending')
    eq(bridge.pendingSyntheticLoad.get(synthetic.id).clientReqId, 11, 'pending synthetic load remembers original client request id')
    eq(bridge.sessions.get('s-switch').suppressReplayCount, 1, 'permission switch arms one suppressed replay burst')

    const replayKinds = ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan', 'available_commands_update']
    for (const kind of replayKinds) {
      const notification = {
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's-switch', update: { sessionUpdate: kind, content: { type: 'text', text: `replayed ${kind}` } } },
      }
      const handled = bridge.handleUpstreamMessage(notification)
      eq(handled.toClient, null, `replay ${kind} is suppressed during permission switch`)
      eq(handled.suppressed, true, `replay ${kind} is marked suppressed`)
    }
    const otherSessionReplay = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'unrelated-session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'other session' } } },
    }
    const otherHandled = bridge.handleUpstreamMessage(otherSessionReplay)
    deep(otherHandled.toClient, otherSessionReplay, 'replay on another session is not suppressed')
    eq(otherHandled.suppressed, false, 'other-session notification is not marked suppressed')
    const sameSessionNonReplay = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's-switch', update: { sessionUpdate: 'session_info_update', title: 'kept' } },
    }
    const nonReplayHandled = bridge.handleUpstreamMessage(sameSessionNonReplay)
    deep(nonReplayHandled.toClient, sameSessionNonReplay, 'non-replay session/update is forwarded during replay suppression')
    eq(nonReplayHandled.suppressed, false, 'non-replay same-session notification is not marked suppressed')
    eq(bridge.sessions.get('s-switch').suppressReplayCount, 1, 'non-replay notifications do not consume the replay suppression count')

    const syntheticBase = [modelOption('grok-4.7'), reasoningOption('high')]
    const syntheticResponse = { jsonrpc: '2.0', id: synthetic.id, result: { configOptions: structuredClone(syntheticBase) } }
    const handledResponse = bridge.handleUpstreamMessage(syntheticResponse)
    eq(handledResponse.synthetic, true, 'synthetic load response is marked synthetic')
    eq(handledResponse.suppressed, false, 'synthetic load response is not suppressed')
    ok(handledResponse.toClient !== null, 'synthetic load response is converted into a client response')
    eq(handledResponse.toClient.jsonrpc, '2.0', 'converted response is JSON-RPC 2.0')
    eq(handledResponse.toClient.id, 11, 'converted response restores the original client request id')
    deep(handledResponse.toClient.result, { configOptions: [...syntheticBase, permissionOption('bypassPermissions')] }, 'converted SetSessionConfigOptionResponse has standard configOptions and updated currentValue')
    eq(bridge.pendingSyntheticLoad.size, 0, 'synthetic response clears pending synthetic load')
    eq(bridge.sessions.get('s-switch').mode, 'bypassPermissions', 'successful synthetic load updates session mode')
    eq(bridge.sessions.get('s-switch').suppressReplayCount, 0, 'successful synthetic load decrements replay suppression')
    deep(bridge.sessions.get('s-switch').lastConfigOptions, syntheticBase, 'successful synthetic load updates lastConfigOptions to upstream base')
    const afterSuccessReplay = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's-switch', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'live' } } },
    }
    deep(bridge.handleUpstreamMessage(afterSuccessReplay).toClient, afterSuccessReplay, 'replay updates pass through after a successful switch')

    // { value } object form is accepted exactly like the string form.
    const second = beginPermissionSwitch(bridge, { id: 12, sessionId: 's-switch', value: { value: 'auto' } })
    deep(second.synthetic.params._meta, { yoloMode: false, autoMode: true }, 'object-form switch sends auto _meta flags')
    eq(second.synthetic.id === synthetic.id, false, 'each synthetic load gets a fresh internal id')
    const secondBase = [modelOption('grok-4.6'), reasoningOption('medium')]
    const secondHandled = bridge.handleUpstreamMessage({ jsonrpc: '2.0', id: second.synthetic.id, result: { configOptions: structuredClone(secondBase) } })
    deep(secondHandled.toClient.result, { configOptions: [...secondBase, permissionOption('auto')] }, 'object-form switch returns updated auto currentValue')
    eq(secondHandled.toClient.id, 12, 'object-form switch restores request id 12')
    eq(bridge.sessions.get('s-switch').mode, 'auto', 'object-form switch stores mode auto')
    eq(bridge.sessions.get('s-switch').suppressReplayCount, 0, 'object-form switch clears replay suppression')
  }

  // ------------------------------ synthetic load error preserves mode ------
  {
    const bridge = createGrokPermissionBridge()
    establish(bridge, { id: 20, sessionId: 's-err', options: [modelOption('grok-4.7'), reasoningOption('high')] })
    const sw = beginPermissionSwitch(bridge, { id: 21, sessionId: 's-err', value: 'bypassPermissions' })
    const upstreamError = { code: -32000, message: 'session load failed', data: { source: 'child' } }
    const handledError = bridge.handleUpstreamMessage({ jsonrpc: '2.0', id: sw.synthetic.id, error: structuredClone(upstreamError) })
    eq(handledError.synthetic, true, 'synthetic error is marked synthetic')
    ok(handledError.toClient !== null, 'synthetic error is forwarded to the client')
    deep(handledError.toClient, { jsonrpc: '2.0', id: 21, error: upstreamError }, 'synthetic error forwards original error under the original client id')
    eq(bridge.sessions.get('s-err').mode, 'default', 'failed permission switch keeps original mode default')
    eq(bridge.sessions.get('s-err').suppressReplayCount, 0, 'failed permission switch ends replay suppression')
    eq(bridge.pendingSyntheticLoad.size, 0, 'failed permission switch clears pending synthetic load')
    const replay = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's-err', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1' } },
    }
    deep(bridge.handleUpstreamMessage(replay).toClient, replay, 'replay notification passes through after a failed switch')
    const modelReq = { jsonrpc: '2.0', id: 22, method: 'session/set_config_option', params: { sessionId: 's-err', configId: 'model', value: 'grok-4.6' } }
    const routed = bridge.handleClientMessage(modelReq)
    deep(routed.toChild, modelReq, 'model switch after failed permission change is forwarded')
    const modelResp = { jsonrpc: '2.0', id: 22, result: { configOptions: [modelOption('grok-4.6'), reasoningOption('high')] } }
    deep(
      bridge.handleUpstreamMessage(modelResp).toClient.result.configOptions,
      [modelOption('grok-4.6'), reasoningOption('high'), permissionOption('default')],
      'subsequent config write still reports unchanged permission currentValue default',
    )
  }

  // --------------------------------- invalid value / unknown session -------
  {
    const bridge = createGrokPermissionBridge()
    establish(bridge, { id: 30, sessionId: 's-valid', options: [modelOption(), reasoningOption()] })
    const invalidParams = [
      ['string admin', { value: 'admin' }],
      ['empty string', { value: '' }],
      ['null', { value: null }],
      ['number', { value: 42 }],
      ['object bogus', { value: { value: 'bogus' } }],
      ['empty object', { value: {} }],
      ['missing value', {}],
    ]
    let nextInvalidId = 31
    for (const [name, extra] of invalidParams) {
      const request = {
        jsonrpc: '2.0',
        id: nextInvalidId,
        method: 'session/set_config_option',
        params: { sessionId: 's-valid', configId: 'permission_mode', ...extra },
      }
      const routed = bridge.handleClientMessage(request)
      eq(routed.toChild, null, `invalid permission value (${name}) is not forwarded to the child`)
      ok(routed.toClient !== null && typeof routed.toClient === 'object', `invalid permission value (${name}) returns a local error response`)
      eq(routed.toClient.jsonrpc, '2.0', `invalid permission value (${name}) response is JSON-RPC 2.0`)
      eq(routed.toClient.id, nextInvalidId, `invalid permission value (${name}) preserves request id`)
      eq(routed.toClient.error?.code, -32602, `invalid permission value (${name}) uses JSON-RPC -32602`)
      ok(String(routed.toClient.error?.message ?? '').includes('Invalid permission_mode'), `invalid permission value (${name}) error mentions Invalid permission_mode`)
      nextInvalidId += 1
    }
    const unknownCases = [
      ['unknown sessionId', { sessionId: 'no-such-session', configId: 'permission_mode', value: 'auto' }],
      ['missing sessionId', { configId: 'permission_mode', value: 'auto' }],
    ]
    for (const [name, params] of unknownCases) {
      const request = { jsonrpc: '2.0', id: nextInvalidId, method: 'session/set_config_option', params }
      const routed = bridge.handleClientMessage(request)
      eq(routed.toChild, null, `${name} is not forwarded to the child`)
      eq(routed.toClient?.error?.code, -32602, `${name} uses JSON-RPC -32602`)
      ok(String(routed.toClient?.error?.message ?? '').includes('Unknown session'), `${name} error mentions Unknown session`)
      eq(routed.toClient?.id, nextInvalidId, `${name} preserves request id`)
      nextInvalidId += 1
    }
    eq(bridge.pendingSyntheticLoad.size, 0, 'rejected permission switches create no pending synthetic load')
    eq(bridge.pendingConfigWrite.size, 0, 'rejected permission switches create no pending config write')
    eq(bridge.sessions.get('s-valid').suppressReplayCount, 0, 'rejected permission switches do not arm replay suppression')
    eq(bridge.sessions.get('s-valid').mode, 'default', 'rejected permission switches do not change the session mode')
  }

  // ---------------- model/reasoning switches and config_option_update ------
  {
    const bridge = createGrokPermissionBridge()
    establish(bridge, { id: 40, sessionId: 's-keep', options: [modelOption('grok-4.7'), reasoningOption('high')] })
    const perm = beginPermissionSwitch(bridge, { id: 41, sessionId: 's-keep', value: 'auto' })
    bridge.handleUpstreamMessage({ jsonrpc: '2.0', id: perm.synthetic.id, result: { configOptions: [modelOption('grok-4.7'), reasoningOption('high')] } })
    eq(bridge.sessions.get('s-keep').mode, 'auto', 's-keep permission mode switched to auto')

    const modelRequest = { jsonrpc: '2.0', id: 42, method: 'session/set_config_option', params: { sessionId: 's-keep', configId: 'model', value: 'grok-4.6' } }
    const modelRouted = bridge.handleClientMessage(modelRequest)
    eq(modelRouted.toClient, null, 'model switch has no local response')
    deep(modelRouted.toChild, modelRequest, 'model switch is forwarded to the child unchanged')
    ok(bridge.pendingConfigWrite.has(42), 'model switch records pending config write')
    const modelResponse = { jsonrpc: '2.0', id: 42, result: { configOptions: [modelOption('grok-4.6'), reasoningOption('high')] } }
    const modelResult = bridge.handleUpstreamMessage(modelResponse).toClient.result.configOptions
    deep(modelResult, [modelOption('grok-4.6'), reasoningOption('high'), permissionOption('auto')], 'model switch response keeps permission_mode auto and updated model')
    eq(modelResult.length, 3, 'model switch response has exactly one permission_mode option')
    eq(bridge.sessions.get('s-keep').mode, 'auto', 'model switch preserves session mode auto')
    ok(!bridge.pendingConfigWrite.has(42), 'model switch clears pending config write')

    const reasoningRequest = { jsonrpc: '2.0', id: 43, method: 'session/set_config_option', params: { sessionId: 's-keep', configId: 'reasoning_effort', value: 'medium' } }
    const reasoningRouted = bridge.handleClientMessage(reasoningRequest)
    deep(reasoningRouted.toChild, reasoningRequest, 'reasoning_effort switch is forwarded unchanged')
    const reasoningResponse = { jsonrpc: '2.0', id: 43, result: { configOptions: [modelOption('grok-4.6'), reasoningOption('medium')] } }
    deep(
      bridge.handleUpstreamMessage(reasoningResponse).toClient.result.configOptions,
      [modelOption('grok-4.6'), reasoningOption('medium'), permissionOption('auto')],
      'reasoning_effort switch response keeps permission_mode auto and updated reasoning_effort',
    )
    eq(bridge.sessions.get('s-keep').mode, 'auto', 'reasoning_effort switch preserves session mode auto')

    const updateNotification = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's-keep',
        update: { sessionUpdate: 'config_option_update', configOptions: [modelOption('grok-4.6'), reasoningOption('medium')] },
      },
    }
    const updateHandled = bridge.handleUpstreamMessage(structuredClone(updateNotification))
    eq(updateHandled.suppressed, false, 'config_option_update is not treated as replay')
    const updateOptions = updateHandled.toClient.params.update.configOptions
    deep(updateOptions, [modelOption('grok-4.6'), reasoningOption('medium'), permissionOption('auto')], 'config_option_update notification gets permission_mode auto preserved')
    eq(updateOptions.length, 3, 'config_option_update does not duplicate permission_mode')
    eq(updateHandled.toClient.params.sessionId, 's-keep', 'config_option_update keeps sessionId')
    eq(updateHandled.toClient.params.update.sessionUpdate, 'config_option_update', 'config_option_update keeps update kind')
    eq(bridge.sessions.get('s-keep').mode, 'auto', 'config_option_update does not reset permission mode')

    const nextModelRequest = { jsonrpc: '2.0', id: 44, method: 'session/set_config_option', params: { sessionId: 's-keep', configId: 'model', value: 'grok-4.7' } }
    const nextModelRouted = bridge.handleClientMessage(nextModelRequest)
    deep(nextModelRouted.toChild, nextModelRequest, 'subsequent model switch after config_option_update is forwarded')
    const nextModelResponse = { jsonrpc: '2.0', id: 44, result: { configOptions: [modelOption('grok-4.7'), reasoningOption('medium')] } }
    deep(
      bridge.handleUpstreamMessage(nextModelResponse).toClient.result.configOptions,
      [modelOption('grok-4.7'), reasoningOption('medium'), permissionOption('auto')],
      'permission_mode currentValue auto survives config_option_update and the next model switch',
    )
    eq(bridge.sessions.get('s-keep').mode, 'auto', 'mode stays auto after config_option_update and next switch')
  }

  // --------------------------- native permission upstream pass-through ------
  {
    const nativeOption = {
      id: 'permission_mode',
      name: 'Native Permission',
      category: 'mode',
      type: 'select',
      currentValue: 'auto',
      options: [{ value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }],
    }
    const bridge = createGrokPermissionBridge()
    const mcp = structuredClone(sampleMcpServers)
    const created = establish(bridge, {
      id: 50,
      sessionId: 's-native',
      cwd: '/repo/native',
      mcpServers: mcp,
      options: [modelOption('grok-4.7'), reasoningOption('high'), structuredClone(nativeOption)],
    })
    deep(created.result, created.response, 'native permission_mode is passed through without injection')
    eq(created.result.result.configOptions.length, 3, 'native permission_mode is not duplicated on session/new')
    deep(created.result.result.configOptions[2], nativeOption, 'native permission_mode option preserved verbatim')
    eq(bridge.nativePermission, true, 'native permission_mode marks bridge nativePermission')
    eq(bridge.sessions.get('s-native').nativePermission, true, 'native permission_mode marks session nativePermission')

    const switchRequest = { jsonrpc: '2.0', id: 51, method: 'session/set_config_option', params: { sessionId: 's-native', configId: 'permission_mode', value: 'bypassPermissions' } }
    const switchRouted = bridge.handleClientMessage(structuredClone(switchRequest))
    eq(switchRouted.toClient, null, 'native permission switch is forwarded rather than intercepted')
    deep(switchRouted.toChild, switchRequest, 'native permission switch forwarded unchanged to child')
    ok(bridge.pendingConfigWrite.has(51), 'native permission switch is tracked as pending config write')
    eq(bridge.pendingSyntheticLoad.size, 0, 'native permission switch creates no synthetic load')
    const nativeSwitchResponse = { jsonrpc: '2.0', id: 51, result: { configOptions: [modelOption('grok-4.7'), reasoningOption('high'), { ...structuredClone(nativeOption), currentValue: 'bypassPermissions' }] } }
    deep(bridge.handleUpstreamMessage(nativeSwitchResponse).toClient, nativeSwitchResponse, 'native permission switch response passes through unmodified')
    ok(!bridge.pendingConfigWrite.has(51), 'native permission switch clears pending config write')

    const afterNative = establish(bridge, { id: 52, sessionId: 's-after-native', options: [modelOption('grok-4.7'), reasoningOption('high')] })
    deep(afterNative.result, afterNative.response, 'session created after native permission detection is not injected')
    eq(afterNative.result.result.configOptions.length, 2, 'post-native session keeps original two options')
    eq(bridge.sessions.get('s-after-native').nativePermission, true, 'post-native session inherits bridge nativePermission')
  }
  {
    const modeOnlyOption = {
      id: 'ask_mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'ask',
      options: [{ value: 'ask', name: 'Ask' }, { value: 'agent', name: 'Agent' }],
    }
    const bridge = createGrokPermissionBridge()
    const created = establish(bridge, {
      id: 60,
      sessionId: 's-mode-category',
      options: [modelOption('grok-4.7'), reasoningOption('high'), structuredClone(modeOnlyOption)],
    })
    deep(created.result, created.response, 'upstream category=mode option is passed through unchanged')
    eq(created.result.result.configOptions.length, 3, 'category=mode option prevents permission_mode injection')
    eq(created.result.result.configOptions.some(option => option.id === 'permission_mode'), false, 'no duplicate permission_mode id appears for category=mode')
    eq(bridge.nativePermission, true, 'category=mode marks bridge nativePermission')
    eq(bridge.sessions.get('s-mode-category').nativePermission, true, 'category=mode marks session nativePermission')

    const switchRequest = { jsonrpc: '2.0', id: 61, method: 'session/set_config_option', params: { sessionId: 's-mode-category', configId: 'permission_mode', value: 'auto' } }
    const routed = bridge.handleClientMessage(structuredClone(switchRequest))
    eq(routed.toClient, null, 'category=mode session permission switch is forwarded')
    deep(routed.toChild, switchRequest, 'category=mode session permission switch is unchanged')
    eq(bridge.pendingSyntheticLoad.size, 0, 'category=mode session permission switch creates no synthetic load')
    const response = { jsonrpc: '2.0', id: 61, result: { configOptions: [modelOption('grok-4.7'), reasoningOption('high'), { ...structuredClone(modeOnlyOption), currentValue: 'auto' }] } }
    deep(bridge.handleUpstreamMessage(response).toClient, response, 'category=mode session permission response passes through')
  }

  // ------------------------------- session/close cleanup --------------------
  {
    const bridge = createGrokPermissionBridge()
    establish(bridge, { id: 70, sessionId: 's-close', options: [modelOption(), reasoningOption()] })
    const pendingModel = { jsonrpc: '2.0', id: 71, method: 'session/set_config_option', params: { sessionId: 's-close', configId: 'model', value: 'grok-4.6' } }
    const pendingRouted = bridge.handleClientMessage(pendingModel)
    deep(pendingRouted.toChild, pendingModel, 'pre-close model switch is forwarded')
    ok(bridge.pendingConfigWrite.has(71), 'pre-close model switch is pending')
    const closeRequest = { jsonrpc: '2.0', id: 72, method: 'session/close', params: { sessionId: 's-close' } }
    const closeRouted = bridge.handleClientMessage(structuredClone(closeRequest))
    eq(closeRouted.toClient, null, 'session/close is forwarded to the child')
    deep(closeRouted.toChild, closeRequest, 'session/close request forwarded unchanged')
    ok(!bridge.sessions.has('s-close'), 'session/close deletes the bridge session state')
    ok(!bridge.pendingConfigWrite.has(71), 'session/close clears pending config writes for the session')
    const afterClose = { jsonrpc: '2.0', id: 73, method: 'session/set_config_option', params: { sessionId: 's-close', configId: 'permission_mode', value: 'auto' } }
    const afterRouted = bridge.handleClientMessage(afterClose)
    eq(afterRouted.toChild, null, 'permission switch after session/close is not forwarded')
    eq(afterRouted.toClient?.error?.code, -32602, 'permission switch after session/close returns -32602')
    ok(String(afterRouted.toClient?.error?.message ?? '').includes('Unknown session'), 'permission switch after session/close reports Unknown session')
    eq(bridge.pendingSyntheticLoad.size, 0, 'permission switch after close creates no synthetic load')
  }

  // ------------------------------------ real local grok.exe end-to-end ------
  const realGrokExe = process.env.GROK_EXE || join(homedir(), '.grok', 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok')
  const grokHome = (process.env.GROK_HOME && process.env.GROK_HOME.trim().length > 0)
    ? process.env.GROK_HOME.trim()
    : join(homedir(), '.grok')
  const authFile = join(grokHome, 'auth.json')
  const grokExists = existsSync(realGrokExe) && (() => { try { return statSync(realGrokExe).isFile() } catch { return false } })()
  let authReason = ''
  if (grokExists) {
    try {
      const authStat = statSync(authFile)
      if (!authStat.isFile() || authStat.size === 0) authReason = `auth.json missing or empty at ${authFile}`
      else {
        const parsed = JSON.parse(readFileSync(authFile, 'utf8'))
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) authReason = `auth.json has no account entries at ${authFile}`
      }
    } catch (error) {
      authReason = `auth.json unavailable at ${authFile}: ${error.message}`
    }
  } else {
    authReason = `missing executable ${realGrokExe}`
  }

  if (!grokExists || authReason.length > 0) {
    realGrokResult = { status: 'skipped', reason: authReason }
    console.log(`SKIP real grok.exe ACP e2e: ${authReason}`)
  } else {
    const e2eRoot = join(root, 'real-grok')
    const e2eCwd = join(e2eRoot, 'cwd')
    const e2eDshHome = join(e2eRoot, 'dsh-home')
    mkdirSync(e2eCwd, { recursive: true })
    mkdirSync(e2eDshHome, { recursive: true })
    const e2eEnv = { ...process.env, DSH_HOME: e2eDshHome, GROK_HOME: grokHome, GROK_SUBAGENTS: '0', GROK_NO_AUTO_UPDATE: '1' }
    for (const key of ['DSH_PROVIDER_HUB_USAGE_PROVIDER', 'DSH_PROVIDER_HUB_USAGE_REF', 'DSH_PROVIDER_HUB_USAGE_SPOOL']) delete e2eEnv[key]
    const spawnArgs = [proxyPath, realGrokExe, '--allow', 'MCPTool(dshteam_*__*)', 'agent', '--no-leader', 'stdio']
    const startedAt = Date.now()
    const deadline = startedAt + 15_000
    const child = spawn(process.execPath, spawnArgs, { cwd: e2eCwd, env: e2eEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let exited = false
    let exitInfo = null
    const exitPromise = new Promise((resolve) => {
      child.once('exit', (code, signal) => { exited = true; exitInfo = { code, signal }; resolve(exitInfo) })
    })
    const stderrChunks = []
    const rawStdout = []
    const notifications = []
    const agentRequests = []
    const pending = new Map()
    let buffer = ''
    let nextId = 0
    child.stderr.on('data', (chunk) => {
      stderrChunks.push(String(chunk))
      if (stderrChunks.join('').length > 8000) stderrChunks.splice(0, stderrChunks.length - 4)
    })
    child.once('error', (error) => {
      for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error) }
      pending.clear()
    })
    child.once('exit', () => {
      for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error(`proxy exited early: ${JSON.stringify(exitInfo)} stderr=${stderrChunks.join('').slice(-500)}`)) }
      pending.clear()
    })
    const send = (message) => {
      if (child.stdin.destroyed) throw new Error('proxy stdin is closed')
      child.stdin.write(`${JSON.stringify(message)}\n`)
    }
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk)
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line.length === 0) continue
        let message
        try { message = JSON.parse(line) } catch { rawStdout.push(line); continue }
        if (message !== null && typeof message === 'object' && message.id !== undefined && pending.has(message.id)) {
          const entry = pending.get(message.id)
          pending.delete(message.id)
          clearTimeout(entry.timer)
          entry.resolve(message)
          continue
        }
        if (message?.method === 'session/update') {
          notifications.push(message.params?.update ?? {})
          continue
        }
        if (message?.method !== undefined && message.id !== undefined) {
          agentRequests.push(message)
          try {
            if (message.method === 'session/request_permission') {
              send({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'cancelled' } } })
            } else {
              send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `unsupported agent request ${message.method}` } })
            }
          } catch {}
          continue
        }
        notifications.push(message)
      }
    })
    const request = (method, params) => new Promise((resolve, reject) => {
      const remaining = deadline - Date.now()
      if (remaining <= 0) { reject(new Error(`real grok e2e exceeded 15s before ${method}; stderr=${stderrChunks.join('').slice(-600)}`)); return }
      nextId += 1
      const id = nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`real grok e2e timeout (15s budget) waiting for ${method}; stderr=${stderrChunks.join('').slice(-600)}`))
      }, remaining)
      pending.set(id, { resolve, reject, timer })
      try { send({ jsonrpc: '2.0', id, method, params }) } catch (error) { pending.delete(id); clearTimeout(timer); reject(error) }
    })
    const configOption = (configOptions, id) => Array.isArray(configOptions) ? configOptions.find((option) => option?.id === id) : undefined
    try {
      const init = await request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'grok-acp-permission-test', version: '1.0.0' },
      })
      ok(init.error === undefined, `real grok initialize has no error: ${JSON.stringify(init.error)}`)
      ok(init.result !== undefined && typeof init.result === 'object', 'real grok initialize returns result')
      const created = await request('session/new', { cwd: e2eCwd, mcpServers: [] })
      ok(created.error === undefined, `real grok session/new has no error: ${JSON.stringify(created.error)}`)
      const sessionId = created.result?.sessionId
      ok(typeof sessionId === 'string' && sessionId.length > 0, 'real grok session/new returns sessionId')
      const initialOptions = created.result?.configOptions
      ok(Array.isArray(initialOptions), 'real grok session/new returns configOptions array')
      const initialIds = initialOptions.map((option) => option?.id)
      ok(initialIds.includes('permission_mode'), `real grok initial configOptions contain permission_mode: ${JSON.stringify(initialIds)}`)
      ok(initialIds.includes('model'), `real grok initial configOptions contain model: ${JSON.stringify(initialIds)}`)
      ok(initialIds.includes('reasoning_effort'), `real grok initial configOptions contain reasoning_effort: ${JSON.stringify(initialIds)}`)
      const initialPermission = configOption(initialOptions, 'permission_mode')
      eq(initialPermission?.category, 'mode', 'real grok permission_mode category is mode')
      eq(initialPermission?.type, 'select', 'real grok permission_mode type is select')
      eq(initialPermission?.currentValue, 'default', 'real grok initial permission_mode currentValue is default')

      const transitions = []
      for (const target of ['bypassPermissions', 'auto', 'default']) {
        const response = await request('session/set_config_option', { sessionId, configId: 'permission_mode', value: target })
        ok(response.error === undefined, `real grok permission switch to ${target} has no error: ${JSON.stringify(response.error)}`)
        const options = response.result?.configOptions
        ok(Array.isArray(options), `real grok permission switch to ${target} returns result.configOptions`)
        const permission = configOption(options, 'permission_mode')
        eq(permission?.currentValue, target, `real grok permission_mode currentValue strictly matches ${target}`)
        ok(configOption(options, 'model') !== undefined, `real grok permission switch to ${target} keeps model option`)
        ok(configOption(options, 'reasoning_effort') !== undefined, `real grok permission switch to ${target} keeps reasoning_effort option`)
        transitions.push({ target, currentValue: permission?.currentValue, optionIds: options.map((option) => option?.id) })
      }

      const reasoning = await request('session/set_config_option', { sessionId, configId: 'reasoning_effort', value: 'medium' })
      ok(reasoning.error === undefined, `real grok reasoning_effort switch has no error: ${JSON.stringify(reasoning.error)}`)
      const reasoningOptions = reasoning.result?.configOptions
      ok(Array.isArray(reasoningOptions), 'real grok reasoning_effort switch returns result.configOptions')
      eq(configOption(reasoningOptions, 'reasoning_effort')?.currentValue, 'medium', 'real grok reasoning_effort currentValue becomes medium')
      eq(configOption(reasoningOptions, 'permission_mode')?.currentValue, 'default', 'real grok keeps permission_mode currentValue=default after reasoning_effort switch')
      ok(configOption(reasoningOptions, 'model') !== undefined, 'real grok reasoning_effort switch keeps model option')

      const spoolDir = join(e2eDshHome, 'storages', 'provider-accounts', 'acp-pending')
      const spoolEntries = existsSync(spoolDir) ? readdirSync(spoolDir) : []
      deep(spoolEntries, [], 'real grok e2e leaves no usage event files in temp acp-pending')
      const elapsedMs = Date.now() - startedAt
      realGrokResult = {
        status: 'passed',
        elapsedMs,
        sessionIdPresent: typeof sessionId === 'string',
        initialOptionIds: initialIds,
        transitions,
        reasoningEffort: configOption(reasoningOptions, 'reasoning_effort')?.currentValue,
        permissionAfterReasoning: configOption(reasoningOptions, 'permission_mode')?.currentValue,
        spoolDirExists: existsSync(spoolDir),
        spoolEntryCount: spoolEntries.length,
        notifications: notifications.length,
        agentRequests: agentRequests.length,
      }
      console.log(`REAL GROK E2E OK elapsedMs=${elapsedMs} initialOptions=${JSON.stringify(initialIds)} transitions=${JSON.stringify(transitions)} spoolEntries=${spoolEntries.length}`)
    } finally {
      for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('cleanup')) }
      pending.clear()
      try { child.stdin.end() } catch {}
      const exitedGracefully = await Promise.race([
        exitPromise.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 1500)),
      ])
      if (!exitedGracefully) {
        if (process.platform === 'win32') {
          try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch {}
        } else {
          try { child.kill('SIGKILL') } catch {}
        }
        await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 1500))])
      }
      ok(exited && exitInfo !== null, `real grok proxy child process exited during cleanup (pid=${child.pid})`)
      try { if (child.stdin && !child.stdin.destroyed) child.stdin.destroy() } catch {}
      try { if (!exited) child.kill('SIGKILL') } catch {}
    }
  }

  // ------------- always-run synthetic ACP child end-to-end ----------------
  // No real grok binary is needed: a temporary Node script acts as the NDJSON
  // child behind the real dist/grok-acp-proxy.js stdio loop.
  {
    const fakeRoot = join(root, 'fake-acp-e2e')
    const fakeCwd = join(fakeRoot, 'cwd')
    const fakeDsh = join(fakeRoot, 'dsh-home')
    mkdirSync(fakeCwd, { recursive: true })
    mkdirSync(fakeDsh, { recursive: true })
    const fakePeer = join(fakeRoot, 'fake-grok-peer.mjs')
    const peerLog = join(fakeRoot, 'peer-received.ndjson')
    writeFileSync(fakePeer, [
      "import { appendFileSync } from 'node:fs'",
      "import { createInterface } from 'node:readline'",
      "const log = process.env.FAKE_GROK_PEER_LOG",
      "const model = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'grok-4.7', options: [{ value: 'grok-4.7', name: 'Grok 4.7' }] }",
      "const reasoning = { id: 'reasoning_effort', name: 'Reasoning Effort', category: 'reasoning', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }",
      "const emit = (payload) => { process.stdout.write(JSON.stringify(payload) + '\\n') }",
      "const input = createInterface({ input: process.stdin, crlfDelay: Infinity })",
      "input.on('line', (line) => {",
      "  if (log) appendFileSync(log, line + '\\n')",
      "  const message = JSON.parse(line)",
      "  if (message.method === 'initialize') { emit({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1 } }); return }",
      "  if (message.method === 'session/new') { emit({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'sess-e2e', configOptions: [model, reasoning] } }); return }",
      "  if (message.method === 'session/load') { emit({ jsonrpc: '2.0', id: message.id, result: { configOptions: [model, reasoning] } }); return }",
      "})",
      "input.on('close', () => process.exit(0))",
      '',
    ].join('\n'))
    const peerEnv = { ...process.env, DSH_HOME: fakeDsh, GROK_HOME: join(fakeRoot, 'grok-home'), FAKE_GROK_PEER_LOG: peerLog }
    for (const key of ['DSH_PROVIDER_HUB_USAGE_PROVIDER', 'DSH_PROVIDER_HUB_USAGE_REF', 'DSH_PROVIDER_HUB_USAGE_SPOOL']) delete peerEnv[key]
    const peerChild = spawn(process.execPath, [proxyPath, process.execPath, fakePeer], {
      cwd: fakeCwd, env: peerEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    })
    let peerExited = false
    let peerStderr = ''
    let peerBuffer = ''
    let peerNextId = 0
    const peerPending = new Map()
    const peerUnexpected = []
    const peerExit = new Promise((resolve) => {
      peerChild.once('exit', (code, signal) => {
        peerExited = true
        for (const entry of peerPending.values()) { clearTimeout(entry.timer); entry.reject(new Error(`fake grok proxy exited ${code ?? signal}; stderr=${peerStderr}`)) }
        peerPending.clear()
        resolve({ code, signal })
      })
    })
    peerChild.once('error', (error) => {
      for (const entry of peerPending.values()) { clearTimeout(entry.timer); entry.reject(error) }
      peerPending.clear()
    })
    peerChild.stderr.on('data', (chunk) => { peerStderr += String(chunk) })
    peerChild.stdout.on('data', (chunk) => {
      peerBuffer += String(chunk)
      let newline
      while ((newline = peerBuffer.indexOf('\n')) >= 0) {
        const line = peerBuffer.slice(0, newline).trim()
        peerBuffer = peerBuffer.slice(newline + 1)
        if (line.length === 0) continue
        const message = JSON.parse(line)
        if (message !== null && typeof message === 'object' && message.id !== undefined && peerPending.has(message.id)) {
          const entry = peerPending.get(message.id)
          peerPending.delete(message.id)
          clearTimeout(entry.timer)
          entry.resolve(message)
        } else {
          peerUnexpected.push(message)
        }
      }
    })
    const peerRequest = (method, params, timeoutMs = 8000) => new Promise((resolve, reject) => {
      peerNextId += 1
      const id = peerNextId
      const timer = setTimeout(() => {
        peerPending.delete(id)
        reject(new Error(`fake grok proxy e2e timed out waiting for ${method}; stderr=${peerStderr}`))
      }, timeoutMs)
      peerPending.set(id, { resolve, reject, timer })
      try {
        peerChild.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      } catch (error) {
        peerPending.delete(id)
        clearTimeout(timer)
        reject(error)
      }
    })
    try {
      const init = await peerRequest('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'grok-acp-permission-fake-e2e', version: '1.0.0' },
      })
      ok(init.error === undefined, `synthetic e2e initialize has no error: ${JSON.stringify(init.error)}`)
      eq(init.result?.protocolVersion, 1, 'synthetic e2e initialize result is relayed')

      const created = await peerRequest('session/new', { cwd: fakeCwd, mcpServers: [] })
      ok(created.error === undefined, `synthetic e2e session/new has no error: ${JSON.stringify(created.error)}`)
      deep(created.result?.configOptions?.map((option) => option.id), ['model', 'reasoning_effort', 'permission_mode'], 'real proxy stdio loop injects permission_mode after the child configOptions')
      const initialPermission = created.result.configOptions.find((option) => option.id === GROK_PERMISSION_CONFIG_ID)
      eq(initialPermission?.category, 'mode', 'injected permission_mode category is mode')
      eq(initialPermission?.type, 'select', 'injected permission_mode type is select')
      eq(initialPermission?.currentValue, 'default', 'injected permission_mode defaults to default')
      deep(initialPermission?.options?.map((option) => option.value), ['default', 'auto', 'bypassPermissions'], 'injected permission_mode offers all three modes')

      for (const target of ['auto', 'bypassPermissions', 'default']) {
        const switched = await peerRequest('session/set_config_option', { sessionId: 'sess-e2e', configId: GROK_PERMISSION_CONFIG_ID, value: target })
        ok(switched.error === undefined, `synthetic e2e permission switch to ${target} has no error: ${JSON.stringify(switched.error)}`)
        deep(switched.result?.configOptions?.map((option) => option.id), ['model', 'reasoning_effort', 'permission_mode'], `synthetic e2e permission switch to ${target} keeps model, reasoning and permission options`)
        eq(switched.result.configOptions.find((option) => option.id === GROK_PERMISSION_CONFIG_ID)?.currentValue, target, `synthetic e2e permission_mode currentValue is ${target}`)
        eq(switched.result.configOptions.find((option) => option.id === GROK_PERMISSION_CONFIG_ID)?.category, 'mode', `synthetic e2e permission switch to ${target} keeps category mode`)
      }
      eq(peerUnexpected.length, 0, `synthetic e2e emits no unsolicited child frames: ${JSON.stringify(peerUnexpected)}`)

      peerChild.stdin.end()
      let exitTimer
      const peerExitInfo = await Promise.race([
        peerExit,
        new Promise((resolve) => { exitTimer = setTimeout(() => resolve('timeout'), 5000); exitTimer.unref?.() }),
      ])
      if (exitTimer !== undefined) clearTimeout(exitTimer)
      ok(peerExitInfo !== 'timeout', `synthetic e2e proxy exits after stdin ends (stderr=${peerStderr})`)
      if (peerExitInfo !== 'timeout') eq(peerExitInfo.code, 0, `synthetic e2e proxy exits 0 (stderr=${peerStderr})`)

      const peerReceived = readFileSync(peerLog, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
      deep(peerReceived.map((message) => message.method), ['initialize', 'session/new', 'session/load', 'session/load', 'session/load'], 'child receives initialize, session/new and one synthetic session/load per permission switch')
      eq(peerReceived.filter((message) => message.method === 'session/set_config_option').length, 0, 'permission switches are handled locally and never forwarded to the child')
      const syntheticLoads = peerReceived.filter((message) => message.method === 'session/load')
      deep(
        syntheticLoads.map((message) => message.params._meta),
        [
          { yoloMode: false, autoMode: true },
          { yoloMode: true, autoMode: false },
          { yoloMode: false, autoMode: false },
        ],
        'synthetic session/load forwards _meta.autoMode / _meta.yoloMode for auto, bypassPermissions and default',
      )
      for (const load of syntheticLoads) {
        eq(load.params.sessionId, 'sess-e2e', 'synthetic session/load names the active session')
        eq(load.params.cwd, fakeCwd, 'synthetic session/load preserves the session cwd')
        deep(load.params.mcpServers, [], 'synthetic session/load preserves the session mcpServers')
        ok(typeof load.id === 'string' && load.id.startsWith('__grok_proxy_perm_'), `synthetic session/load uses a private proxy id (${load.id})`)
      }
      console.log(`fake grok ACP e2e passed: initialOptions=${JSON.stringify(created.result.configOptions.map((option) => option.id))} syntheticLoads=${syntheticLoads.length}`)
    } finally {
      for (const entry of peerPending.values()) { clearTimeout(entry.timer); entry.reject(new Error('cleanup')) }
      peerPending.clear()
      try { if (!peerChild.stdin.destroyed) peerChild.stdin.destroy() } catch {}
      if (!peerExited) {
        try { peerChild.kill('SIGKILL') } catch {}
        await Promise.race([peerExit, new Promise((resolve) => setTimeout(resolve, 1500))])
      }
    }
  }

} finally {
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
  try { rmSync(root, { recursive: true, force: true }) } catch {}
}

ok(!existsSync(root), 'temporary grok-acp-permission root removed')
console.log(JSON.stringify({ test: 'grok-acp-permission', checks, realGrok: realGrokResult }, null, 2))
console.log(`grok ACP permission checks: ${checks} passed`)
console.log('GROK ACP PERMISSION OK')
