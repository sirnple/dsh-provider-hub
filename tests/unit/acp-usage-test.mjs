import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createAcpUsageTracker,
  drainUsageEvents,
  USAGE_ENV,
  usageSpoolDir,
  writeUsageEvent,
} from '../../plugin/usage-spool.js'
import { normalizedTokenUsage } from '../../plugin/usage-hooks.js'

const dir = mkdtempSync(join(tmpdir(), 'provider-hub-acp-usage-'))
try {
  const events = []
  const tracker = createAcpUsageTracker({
    providerId: 'google-ai-plan',
    ref: 'GOOGLE_AI_PLAN_SYSTEM',
    write: event => {
      events.push(event)
      writeUsageEvent(event, dir)
    },
  })

  tracker.request({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  tracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
  tracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'attempt')

  tracker.response({
    jsonrpc: '2.0',
    id: 2,
    result: {
      stopReason: 'end_turn',
      usage: {
        inputTokens: 11732,
        outputTokens: 25,
        cachedReadTokens: 10,
        cachedWriteTokens: 2,
        thoughtTokens: 23,
        totalTokens: 11757,
      },
    },
  })
  tracker.response({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn', usage: { inputTokens: 1 } } })
  assert.equal(events.length, 2)
  assert.deepEqual(events[1].usage, {
    inputTokens: 11732,
    outputTokens: 25,
    cacheReadTokens: 10,
    cacheWriteTokens: 2,
    reasoningTokens: 23,
  })
  assert.equal(events[1].completed, true)
  assert.equal(events[1].failure, undefined)

  tracker.request({ jsonrpc: '2.0', id: 3, method: 'session/prompt' })
  tracker.response({ jsonrpc: '2.0', id: 3, error: { code: -32000, message: 'HTTP 429 quota exhausted' } })
  assert.equal(events[3].failure.code, 'QUOTA')
  assert.equal(events[3].completed, false)

  tracker.request({ jsonrpc: '2.0', id: 4, method: 'session/prompt' })
  tracker.childExited('child crashed')
  assert.equal(events[5].failure.code, 'PROVIDER_ERROR')
  assert.equal(events[5].completed, false)

  assert.equal(drainUsageEvents(dir).length, 6)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(USAGE_ENV.provider, 'DSH_PROVIDER_HUB_USAGE_PROVIDER')
  assert.equal(usageSpoolDir({ DSH_HOME: '/tmp/hub-home' }), join('/tmp/hub-home', 'storages', 'provider-accounts', 'acp-pending'))
  assert.equal(normalizedTokenUsage({ inputTokens: 5, cachedReadTokens: 3, cachedWriteTokens: 2, thoughtTokens: 1 }).cacheReadTokens, 3)

  // ------------------- per-model tracking on ACP usage events
  {
    const makeTracker = () => {
      const recorded = []
      const tracker = createAcpUsageTracker({
        providerId: 'grok-build',
        ref: 'GROK_BUILD_OAUTH',
        write: event => recorded.push(event),
      })
      return { tracker, recorded }
    }
    const permissionOption = {
      id: 'permission_mode',
      name: 'Permission Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'default',
      options: [],
    }
    const freshModelCases = [
      ['session/new models.currentModelId', { models: { currentModelId: 'grok-models-current' } }, 'grok-models-current'],
      ['session/new configOptions id=model', {
        configOptions: [
          permissionOption,
          { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'grok-config-option', options: [] },
        ],
      }, 'grok-config-option'],
      ['session/new configOptions category=model', {
        configOptions: [
          permissionOption,
          { id: 'x-model', name: 'Model', category: 'model', type: 'select', currentValue: 'grok-category-option', options: [] },
        ],
      }, 'grok-category-option'],
      ['session/new _meta x.ai/sessionDetail', {
        _meta: { 'x.ai/sessionDetail': { currentModelId: 'grok-session-detail' } },
      }, 'grok-session-detail'],
    ]
    for (const [label, result, expected] of freshModelCases) {
      const { tracker, recorded } = makeTracker()
      tracker.response({ jsonrpc: '2.0', id: 'session-new-1', result })
      assert.equal(tracker.currentModel, expected, `${label} updates currentModel`)
      assert.equal(recorded.length, 0, `${label} emits no usage event by itself`)
      tracker.request({ jsonrpc: '2.0', id: 1, method: 'session/prompt' })
      assert.equal(recorded.length, 1, `${label} prompt emits one attempt`)
      assert.equal(recorded[0].kind, 'attempt')
      assert.equal(recorded[0].requestId, '1')
      assert.equal(recorded[0].model, expected, `${label} attempt carries the tracked model`)
      tracker.response({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
      assert.equal(recorded.length, 2, `${label} prompt emits one outcome`)
      assert.equal(recorded[1].kind, 'outcome')
      assert.equal(recorded[1].requestId, '1')
      assert.equal(recorded[1].model, expected, `${label} outcome carries the tracked model`)
      assert.equal(recorded[1].completed, true)
      assert.equal(tracker.pendingModels.size, 0, `${label} prompt cleanup clears pending model state`)
    }

    // Switching model while a prompt is in flight must isolate each prompt's model.
    {
      const { tracker, recorded } = makeTracker()
      tracker.response({ jsonrpc: '2.0', id: 'new-old', result: { models: { currentModelId: 'model-old' } } })
      tracker.request({ jsonrpc: '2.0', id: 10, method: 'session/prompt' })
      assert.equal(recorded.length, 1)
      assert.equal(recorded[0].kind, 'attempt')
      assert.equal(recorded[0].requestId, '10')
      assert.equal(recorded[0].model, 'model-old')
      assert.deepEqual([...tracker.pendingModels.entries()], [['10', 'model-old']])
      const beforeConfig = recorded.length
      tracker.request({
        jsonrpc: '2.0',
        id: 100,
        method: 'session/set_config_option',
        params: { sessionId: 's', configId: 'model', value: { value: 'model-new' } },
      })
      assert.equal(tracker.currentModel, 'model-new', 'set_config_option object-form model updates currentModel')
      assert.equal(recorded.length, beforeConfig, 'set_config_option model emits no prompt attempt or outcome')
      tracker.request({ jsonrpc: '2.0', id: 11, method: 'session/prompt' })
      assert.equal(recorded.length, beforeConfig + 1)
      assert.equal(recorded.at(-1).kind, 'attempt')
      assert.equal(recorded.at(-1).requestId, '11')
      assert.equal(recorded.at(-1).model, 'model-new')
      assert.deepEqual([...tracker.pendingModels.entries()], [['10', 'model-old'], ['11', 'model-new']], 'in-flight prompts keep distinct pending models')
      tracker.request({
        jsonrpc: '2.0',
        id: 101,
        method: 'session/set_config_option',
        params: { sessionId: 's', configId: 'model', value: 'model-string' },
      })
      assert.equal(tracker.currentModel, 'model-string', 'set_config_option string model updates currentModel')
      assert.equal(recorded.length, beforeConfig + 1, 'string model switch emits no prompt event')

      tracker.response({ jsonrpc: '2.0', id: 10, result: { stopReason: 'end_turn', usage: { inputTokens: 2, outputTokens: 1 } } })
      const outcome10 = recorded.at(-1)
      assert.equal(outcome10.kind, 'outcome')
      assert.equal(outcome10.requestId, '10')
      assert.equal(outcome10.model, 'model-old', 'first prompt outcome stays on its original model after switching')
      assert.equal(tracker.currentModel, 'model-string', 'finishing the old prompt does not reset currentModel')
      assert.deepEqual([...tracker.pendingModels.keys()], ['11'], 'finished prompt removes only its own pending model')

      tracker.response({ jsonrpc: '2.0', id: 11, result: { stopReason: 'end_turn', models: { currentModelId: 'model-from-result' } } })
      const outcome11 = recorded.at(-1)
      assert.equal(outcome11.kind, 'outcome')
      assert.equal(outcome11.requestId, '11')
      assert.equal(outcome11.model, 'model-new', 'in-flight prompt keeps its pending model even when its response reports another model')
      assert.equal(tracker.currentModel, 'model-from-result', 'prompt response result model updates currentModel for later prompts')
      assert.equal(tracker.pendingModels.size, 0)

      tracker.request({ jsonrpc: '2.0', id: 12, method: 'session/prompt' })
      assert.equal(recorded.at(-1).kind, 'attempt')
      assert.equal(recorded.at(-1).model, 'model-from-result', 'later prompt uses the model reported by the previous response')
      tracker.response({ jsonrpc: '2.0', id: 12, error: { code: -32000, message: 'HTTP 429 quota exhausted' } })
      const outcome12 = recorded.at(-1)
      assert.equal(outcome12.kind, 'outcome')
      assert.equal(outcome12.requestId, '12')
      assert.equal(outcome12.model, 'model-from-result', 'error outcome carries the pending model')
      assert.equal(outcome12.failure.code, 'QUOTA')
      assert.equal(outcome12.completed, false)
    }

    // config_option_update notifications update the model used by subsequent prompts.
    {
      const { tracker, recorded } = makeTracker()
      tracker.response({ jsonrpc: '2.0', id: 'new-update', result: { models: { currentModelId: 'model-before-update' } } })
      const beforeUpdate = recorded.length
      tracker.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 's',
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: [
              permissionOption,
              { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'model-notified', options: [] },
            ],
          },
        },
      })
      assert.equal(tracker.currentModel, 'model-notified', 'config_option_update id=model updates currentModel')
      assert.equal(recorded.length, beforeUpdate, 'config_option_update emits no usage event')
      tracker.request({ jsonrpc: '2.0', id: 13, method: 'session/prompt' })
      assert.equal(recorded.at(-1).kind, 'attempt')
      assert.equal(recorded.at(-1).model, 'model-notified')
      assert.equal(tracker.pendingModels.get('13'), 'model-notified')

      tracker.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 's',
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: [
              permissionOption,
              { id: 'custom-model', category: 'model', type: 'select', currentValue: 'model-category-update', options: [] },
            ],
          },
        },
      })
      assert.equal(tracker.currentModel, 'model-category-update', 'config_option_update category=model updates currentModel')
      assert.equal(tracker.pendingModels.get('13'), 'model-notified', 'in-flight prompt model stays isolated after config_option_update')
      tracker.response({ jsonrpc: '2.0', id: 13, result: { stopReason: 'end_turn' } })
      const outcome13 = recorded.at(-1)
      assert.equal(outcome13.kind, 'outcome')
      assert.equal(outcome13.requestId, '13')
      assert.equal(outcome13.model, 'model-notified', 'prompt started before update reports its original model')
      tracker.request({ jsonrpc: '2.0', id: 14, method: 'session/prompt' })
      assert.equal(recorded.at(-1).kind, 'attempt')
      assert.equal(recorded.at(-1).model, 'model-category-update', 'prompt after update uses the updated model')
      tracker.response({ jsonrpc: '2.0', id: 14, result: { stopReason: 'end_turn' } })
      assert.equal(recorded.at(-1).kind, 'outcome')
      assert.equal(recorded.at(-1).model, 'model-category-update')

      tracker.notification({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's', update: { sessionUpdate: 'config_option_update', configOptions: [permissionOption] } },
      })
      assert.equal(tracker.currentModel, 'model-category-update', 'config_option_update without a model leaves currentModel unchanged')
    }

    // childExited flushes pending prompts with their own models.
    {
      const { tracker, recorded } = makeTracker()
      tracker.response({ jsonrpc: '2.0', id: 'new-child', result: { models: { currentModelId: 'child-model-a' } } })
      tracker.request({ jsonrpc: '2.0', id: 20, method: 'session/prompt' })
      tracker.request({
        jsonrpc: '2.0',
        id: 102,
        method: 'session/set_config_option',
        params: { sessionId: 's', configId: 'model', value: 'child-model-b' },
      })
      tracker.request({ jsonrpc: '2.0', id: 21, method: 'session/prompt' })
      assert.deepEqual([...tracker.pendingModels.entries()], [['20', 'child-model-a'], ['21', 'child-model-b']])
      assert.deepEqual(
        recorded.filter(event => event.kind === 'attempt').map(event => event.model),
        ['child-model-a', 'child-model-b'],
        'prompts before and after model switch emit attempts with distinct models',
      )
      tracker.childExited('child gone')
      assert.equal(tracker.pendingModels.size, 0, 'childExited clears pendingModels')
      const outcomes = recorded.filter(event => event.kind === 'outcome')
      assert.equal(outcomes.length, 2, 'childExited emits one outcome per pending prompt')
      const byId = new Map(outcomes.map(event => [event.requestId, event]))
      assert.equal(byId.get('20').model, 'child-model-a', 'childExited preserves first pending prompt model')
      assert.equal(byId.get('21').model, 'child-model-b', 'childExited preserves second pending prompt model')
      for (const requestId of ['20', '21']) {
        assert.equal(byId.get(requestId).failure.code, 'PROVIDER_ERROR')
        assert.equal(byId.get(requestId).failure.message, 'child gone')
        assert.equal(byId.get(requestId).completed, false)
        assert.equal(byId.get(requestId).usage, undefined)
      }
      const flushedCount = recorded.length
      tracker.childExited('again')
      assert.equal(recorded.length, flushedCount, 'second childExited with no pending prompts emits nothing')
      assert.equal(tracker.currentModel, 'child-model-b', 'childExited keeps currentModel for a possible restart')
    }
  }

  const fake = join(dir, 'fake-acp.mjs')
  writeFileSync(fake, [
    "import { createInterface } from 'node:readline'",
    'const input = createInterface({ input: process.stdin })',
    "input.on('line', line => {",
    '  const message = JSON.parse(line)',
    "  const result = message.method === 'session/prompt'",
    "    ? { stopReason: 'end_turn', usage: { inputTokens: 42, outputTokens: 8, cachedReadTokens: 5, thoughtTokens: 3, totalTokens: 50 } }",
    '    : { protocolVersion: 1 }',
    "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n')",
    '})',
  ].join('\n'))
  const spool = join(dir, 'live')
  const proxyPath = fileURLToPath(new URL('../../plugin/agy-acp-proxy.js', import.meta.url))
  const proxy = spawnSync(process.execPath, [proxyPath, process.execPath, fake], {
    env: {
      ...process.env,
      [USAGE_ENV.provider]: 'google-ai-plan',
      [USAGE_ENV.ref]: 'GOOGLE_AI_PLAN_SYSTEM',
      [USAGE_ENV.spool]: spool,
    },
    input: [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's', prompt: [] } }),
      '',
    ].join('\n'),
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal(proxy.status, 0, proxy.stderr)
  assert.equal(proxy.stdout.trim().split('\n').length, 2)
  const recorded = drainUsageEvents(spool)
  assert.deepEqual(recorded.map(event => event.kind), ['attempt', 'outcome'])
  assert.equal(recorded[1].usage.inputTokens, 42)
  assert.equal(recorded[1].usage.outputTokens, 8)
  assert.equal(recorded[1].usage.cacheReadTokens, 5)
  assert.equal(recorded[1].usage.reasoningTokens, 3)
  console.log('acp-usage: prompt attempts, per-turn tokens, failures, spool drain, proxy relay, and per-model tracking passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
