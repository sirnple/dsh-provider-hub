// Ledger/failover/ACP-poll regression against the real plugin/index.js host entry.
// Only fake ctx services and temp DSH_HOME stores are used; no network calls.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Config, MAX_MODELS_PER_ACCOUNT, apply } from '../../plugin/index.js'
import { writeUsageEvent } from '../../plugin/usage-spool.js'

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
function deep(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  check(a === b, label, `actual=${a} expected=${b}`)
}
const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-index-ledger-'))
const savedDshHome = process.env.DSH_HOME
const savedUsageSpool = process.env.DSH_PROVIDER_HUB_USAGE_SPOOL
delete process.env.DSH_PROVIDER_HUB_USAGE_SPOOL
const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
const intervals = []
const ledgerPath = (dsh) => join(dsh, 'storages', 'provider-accounts', 'usage.json')
const emptyLedger = () => JSON.stringify({ version: 1, accounts: {}, balances: {}, updatedAt: 0 })
function freshDsh(name) {
  const dsh = join(ROOT, `dsh-${name}`)
  mkdirSync(dirname(ledgerPath(dsh)), { recursive: true })
  writeFileSync(ledgerPath(dsh), emptyLedger(), 'utf8')
  return dsh
}
function readLedger(dsh) {
  return JSON.parse(readFileSync(ledgerPath(dsh), 'utf8'))
}
function localDay(offset = 0) {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
async function collect(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}
const SUCCESS = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'ok' },
  { type: 'block-end', index: 0 },
  { type: 'finish', reason: { kind: 'stop' } },
]
const QUOTA = [
  { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } },
  { type: 'finish', reason: { kind: 'error', failure: { message: 'quota exhausted', code: 'QUOTA' } } },
]

globalThis.setInterval = function (fn, ms, ...args) {
  const record = { fn, ms, args, cleared: false, unreffed: false, unref() { record.unreffed = true; return record } }
  intervals.push(record)
  return record
}
globalThis.clearInterval = function (handle) {
  if (handle !== null && typeof handle === 'object' && 'cleared' in handle) {
    handle.cleared = true
    return
  }
  return realClearInterval(handle)
}

function createHost({ dsh, providerId = 'p1', accounts = ['REF_A', 'REF_B'], routeRef, scripts = {}, failover = { enabled: true, codes: ['QUOTA'], maxHops: 2 } }) {
  process.env.DSH_HOME = dsh
  const config = Config({
    providers: [{
      id: providerId,
      name: 'Provider One',
      catalog: false,
      models: [],
      accounts: accounts.map((ref, index) => ({ id: `a${index}`, label: ref, ref })),
    }],
    failover,
  })
  let routeConfig = { providers: { [providerId]: { apiKeyEnv: routeRef ?? accounts[0] } } }
  const entry = { options: { id: 'llm-pi-ai', config: routeConfig } }
  const edits = []
  const editor = {
    entries: () => [entry],
    edit: async (target, change) => {
      const next = change(target.options.config, {})
      edits.push(JSON.parse(JSON.stringify(next)))
      target.options.config = next
      entry.options.config = next
    },
  }
  const listeners = []
  const disposers = []
  const ctx = {
    fiber: {},
    logger: { info() {}, warn() {}, error() {} },
    get(service) {
      if (service === 'configEditor') return editor
      return undefined
    },
    on(event, listener) {
      listeners.push({ event, listener })
      return () => {}
    },
    effect(fn, label) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push({ label, dispose })
      return () => {}
    },
    inject() {
      // configEditor/connection/settings injections are intentionally skipped:
      // this harness exercises the llm waterfall and the usage ledger directly.
    },
    llm: {
      registerAdapter() { return () => {} },
      stream(options) { return dispatchStream(options) },
    },
  }
  async function* backend(options) {
    const ref = entry.options.config?.providers?.[providerId]?.apiKeyEnv
    const scriptEntry = scripts[ref] ?? SUCCESS
    const script = typeof scriptEntry === 'function' ? scriptEntry(options) : scriptEntry
    for (const chunk of script) yield chunk
  }
  function dispatchStream(options) {
    const streamListeners = listeners.filter((row) => row.event === 'llm/stream')
    let index = 0
    const next = (nextOptions = options) => {
      if (index >= streamListeners.length) return backend(nextOptions)
      const listener = streamListeners[index].listener
      index += 1
      return listener(nextOptions, () => next(nextOptions))
    }
    return next(options)
  }
  apply(ctx, config)
  const dispose = () => {
    for (const record of [...disposers].reverse()) {
      try { record.dispose() } catch {}
    }
    disposers.length = 0
  }
  return { config, ctx, entry, editor, edits, listeners, disposers, dispose, providerId }
}

const usageChunks = (usage) => [{ type: 'usage', usage }, { type: 'finish', reason: { kind: 'stop' } }]

try {
  // ----------------------------------------- 1. cache tokens per day bucket
  {
    const dsh = freshDsh('cache')
    const host = createHost({ dsh, scripts: { REF_A: usageChunks({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 10, reasoningTokens: 5 }) } })
    const options = { provider: 'p1', model: 'm', messages: [] }
    const first = await collect(host.ctx.llm.stream(options))
    same(first.at(-1)?.reason?.kind, 'stop', 'cache ledger host1 first stream stops normally')
    host.dispose()
    const day = localDay(0)
    let ledger = readLedger(dsh)
    let row = ledger.accounts['p1::REF_A']
    check(row !== undefined, 'usage ledger persists p1::REF_A row')
    deep([row.requests, row.failures, row.input, row.output, row.cacheRead, row.cacheWrite], [1, 0, 100, 20, 30, 10], 'host1 top-level totals persist requests/input/output/cacheRead/cacheWrite')
    deep(
      row.days[day],
      {
        requests: 1, failures: 0, input: 100, output: 20, cacheRead: 30, cacheWrite: 10,
        models: { m: { requests: 1, failures: 0, input: 100, output: 20, cacheRead: 30, cacheWrite: 10 } },
      },
      'host1 days[today] persists cacheRead/cacheWrite with tokens and models.m',
    )

    // Add a historical bucket without cache fields (older schema) and restart.
    const legacyDay = localDay(-20)
    row.days[legacyDay] = { requests: 4, failures: 1, input: 80, output: 20 }
    writeFileSync(ledgerPath(dsh), JSON.stringify(ledger), 'utf8')

    const host2 = createHost({ dsh, scripts: { REF_A: usageChunks({ inputTokens: 50, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 2 }) } })
    const second = await collect(host2.ctx.llm.stream(options))
    same(second.at(-1)?.reason?.kind, 'stop', 'cache ledger host2 restarted stream stops normally')
    host2.dispose()
    ledger = readLedger(dsh)
    row = ledger.accounts['p1::REF_A']
    deep([row.requests, row.input, row.output, row.cacheRead, row.cacheWrite], [2, 150, 30, 35, 12], 'restart accumulates top-level cacheRead/cacheWrite and tokens')
    deep(
      row.days[day],
      {
        requests: 2, failures: 0, input: 150, output: 30, cacheRead: 35, cacheWrite: 12,
        models: { m: { requests: 2, failures: 0, input: 150, output: 30, cacheRead: 35, cacheWrite: 12 } },
      },
      'restart accumulates days[today] cacheRead/cacheWrite and models.m',
    )
    deep(row.days[legacyDay], { requests: 4, failures: 1, input: 80, output: 20, cacheRead: 0, cacheWrite: 0 }, 'restart normalizes legacy bucket missing cache fields to 0 and keeps counters')

    // A third boot proves the persisted cache fields survive another load+save cycle.
    const host3 = createHost({ dsh, scripts: { REF_A: usageChunks({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }) } })
    const third = await collect(host3.ctx.llm.stream(options))
    same(third.at(-1)?.reason?.kind, 'stop', 'cache ledger host3 second restart stream stops normally')
    host3.dispose()
    ledger = readLedger(dsh)
    row = ledger.accounts['p1::REF_A']
    deep([row.requests, row.input, row.output, row.cacheRead, row.cacheWrite], [3, 160, 32, 35, 12], 'second restart preserves cacheRead/cacheWrite and adds zero-cache outcome')
    deep(
      row.days[day],
      {
        requests: 3, failures: 0, input: 160, output: 32, cacheRead: 35, cacheWrite: 12,
        models: { m: { requests: 3, failures: 0, input: 160, output: 32, cacheRead: 35, cacheWrite: 12 } },
      },
      'second restart keeps days[today] cache totals and models.m',
    )
    deep(row.days[legacyDay], { requests: 4, failures: 1, input: 80, output: 20, cacheRead: 0, cacheWrite: 0 }, 'second restart keeps legacy bucket compatible')
  }

  // ------------------------- 2. failover counts failure once and switch once
  {
    const dsh = freshDsh('failover')
    const host = createHost({ dsh, scripts: { REF_A: QUOTA, REF_B: SUCCESS }, routeRef: 'REF_A' })
    const options = { provider: 'p1', model: 'm', messages: [] }
    const got = await collect(host.ctx.llm.stream(options))
    same(got.at(-1)?.reason?.kind, 'stop', 'failover stream succeeds after switching A to B')
    same(host.entry.options.config.providers.p1.apiKeyEnv, 'REF_B', 'failover edits route apiKeyEnv to REF_B')
    host.dispose()
    const ledger = readLedger(dsh)
    const day = localDay(0)
    const failed = ledger.accounts['p1::REF_A']
    const healthy = ledger.accounts['p1::REF_B']
    check(failed !== undefined && healthy !== undefined, 'failover ledger persists both REF_A and REF_B rows')
    deep([failed.requests, failed.failures, failed.switches], [1, 1, 1], 'failover original account failures increments once (not twice) and switches once')
    deep(
      failed.days[day],
      {
        requests: 1, failures: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
        models: { m: { requests: 1, failures: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      },
      'failover original day bucket records one failure in models.m',
    )
    deep([healthy.requests, healthy.failures, healthy.switches], [1, 0, 0], 'failover target account counts its own successful request only')
    deep(
      healthy.days[day],
      {
        requests: 1, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
        models: { m: { requests: 1, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      },
      'failover target day bucket records one request in models.m',
    )
  }

  // -------------------- 3. ACP usage spool poll interval and ledger callback
  {
    const dsh = freshDsh('acp-poll')
    const mark = intervals.length
    const host = createHost({ dsh, accounts: ['REF_A'] })
    const hostIntervals = intervals.slice(mark)
    const acpPoll = hostIntervals.find((record) => record.ms === 3000)
    check(acpPoll !== undefined && typeof acpPoll.fn === 'function', 'index apply registers a 3000ms ACP usage poll interval')
    check(!hostIntervals.some((record) => record.ms === 500), 'index apply registers no 500ms interval')
    const flushTimer = hostIntervals.find((record) => record.ms === 10_000)
    check(flushTimer !== undefined, 'index apply registers the 10000ms usage flush interval')
    check(acpPoll?.unreffed === true, '3000ms ACP poll interval calls unref()')
    check(flushTimer?.unreffed === true, '10000ms usage flush interval calls unref()')
    const spoolDir = join(dsh, 'storages', 'provider-accounts', 'acp-pending')
    writeUsageEvent({ providerId: 'github-copilot', ref: 'ACP_POLL_REF', kind: 'attempt', at: Date.now() }, spoolDir)
    writeUsageEvent({ providerId: 'github-copilot', ref: 'ACP_POLL_REF', kind: 'outcome', completed: true, at: Date.now(), usage: { inputTokens: 11, outputTokens: 7, cacheReadTokens: 4, cacheWriteTokens: 2 } }, spoolDir)
    acpPoll.fn()
    const ledger = readLedger(dsh)
    const row = ledger.accounts['github-copilot::ACP_POLL_REF']
    check(row !== undefined, '3000ms ACP poll callback drains spool into persisted ledger')
    deep([row.requests, row.failures, row.input, row.output, row.cacheRead, row.cacheWrite], [1, 0, 11, 7, 4, 2], 'ACP poll ledger row accumulates cache tokens from spooled outcome')
    deep(row.days[localDay(0)], { requests: 1, failures: 0, input: 11, output: 7, cacheRead: 4, cacheWrite: 2 }, 'ACP poll ledger day bucket stores cache tokens')
    check(!Object.hasOwn(row.days[localDay(0)], 'models'), 'ACP poll day bucket without a model has no models property')
    deep(row.models, {}, 'ACP poll row without a model keeps normalized empty models map')
    host.dispose()
    check(hostIntervals.every((record) => record.cleared === true), 'dispose clears every interval registered by the host')
  }

  // ------------------------- 4. per-model ledger counters and restart
  {
    const dsh = freshDsh('models')
    const usageA = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2, reasoningTokens: 1 }
    const usageB = { inputTokens: 20, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 2 }
    const failure = [
      { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } },
      { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER_ERROR', message: 'upstream failed' } } },
    ]
    let aCalls = 0
    const host = createHost({
      dsh,
      accounts: ['REF_A'],
      scripts: {
        REF_A: (options) => {
          if (options.model === 'model-a') {
            aCalls += 1
            return aCalls === 1 ? usageChunks(usageA) : failure
          }
          if (options.model === 'model-b') return usageChunks(usageB)
          return SUCCESS
        },
      },
    })
    const a1 = await collect(host.ctx.llm.stream({ provider: 'p1', model: 'model-a', messages: [] }))
    same(a1.at(-1)?.reason?.kind, 'stop', 'multi-model first model-a stream stops normally')
    const b1 = await collect(host.ctx.llm.stream({ provider: 'p1', model: 'model-b', messages: [] }))
    same(b1.at(-1)?.reason?.kind, 'stop', 'multi-model model-b stream stops normally')
    const a2 = await collect(host.ctx.llm.stream({ provider: 'p1', model: 'model-a', messages: [] }))
    same(a2.at(-1)?.reason?.kind, 'error', 'multi-model second model-a stream reports terminal failure')
    same(a2.at(-1)?.reason?.failure?.code, 'SERVER_ERROR', 'multi-model second model-a failure keeps SERVER_ERROR')
    host.dispose()

    const day = localDay(0)
    const ledger = readLedger(dsh)
    const row = ledger.accounts['p1::REF_A']
    check(row !== undefined, 'multi-model ledger persists p1::REF_A row')
    if (row !== undefined) {
      deep(Object.keys(row.models).sort(), ['model-a', 'model-b'], 'account.models holds independent model-a and model-b entries')
      deep(Object.keys(row.days[day].models).sort(), ['model-a', 'model-b'], 'days[today].models holds independent model-a and model-b entries')
      const accountA = row.models['model-a']
      const accountB = row.models['model-b']
      const dayA = row.days[day].models['model-a']
      const dayB = row.days[day].models['model-b']
      deep(
        Object.keys(accountA).sort(),
        ['cacheRead', 'cacheWrite', 'failures', 'input', 'lastUsedAt', 'output', 'reasoning', 'requests'],
        'account model stats carry requests/failures/input/output/cacheRead/cacheWrite/reasoning/lastUsedAt',
      )
      deep(
        Object.keys(dayA).sort(),
        ['cacheRead', 'cacheWrite', 'failures', 'input', 'output', 'requests'],
        'day model stats carry requests/failures/input/output/cacheRead/cacheWrite only',
      )
      check(!Object.hasOwn(dayA, 'reasoning') && !Object.hasOwn(dayA, 'lastUsedAt'), 'day model stats omit reasoning and lastUsedAt')
      check(typeof accountA.lastUsedAt === 'number' && Number.isFinite(accountA.lastUsedAt) && accountA.lastUsedAt > 0, 'account.models[model-a].lastUsedAt is a positive timestamp')
      check(typeof accountB.lastUsedAt === 'number' && Number.isFinite(accountB.lastUsedAt) && accountB.lastUsedAt > 0, 'account.models[model-b].lastUsedAt is a positive timestamp')
      deep(
        { ...accountA, lastUsedAt: accountA.lastUsedAt > 0 },
        { requests: 2, failures: 1, input: 10, output: 5, cacheRead: 3, cacheWrite: 2, reasoning: 1, lastUsedAt: true },
        'account.models[model-a] counts its own success and failure',
      )
      deep(
        { ...accountB, lastUsedAt: accountB.lastUsedAt > 0 },
        { requests: 1, failures: 0, input: 20, output: 8, cacheRead: 0, cacheWrite: 0, reasoning: 2, lastUsedAt: true },
        'account.models[model-b] counts only its own success',
      )
      deep(dayA, { requests: 2, failures: 1, input: 10, output: 5, cacheRead: 3, cacheWrite: 2 }, 'days[today].models[model-a] counts its own success and failure')
      deep(dayB, { requests: 1, failures: 0, input: 20, output: 8, cacheRead: 0, cacheWrite: 0 }, 'days[today].models[model-b] counts only its own success')
      deep(
        row.days[day],
        {
          requests: 3, failures: 1, input: 30, output: 13, cacheRead: 3, cacheWrite: 2,
          models: {
            'model-a': { requests: 2, failures: 1, input: 10, output: 5, cacheRead: 3, cacheWrite: 2 },
            'model-b': { requests: 1, failures: 0, input: 20, output: 8, cacheRead: 0, cacheWrite: 0 },
          },
        },
        'days[today] keeps aggregate counters alongside per-model maps',
      )
      deep([row.requests, row.failures, row.input, row.output, row.cacheRead, row.cacheWrite, row.reasoning], [3, 1, 30, 13, 3, 2, 3], 'account aggregate counters stay the sum of model outcomes')

      const priorModels = structuredClone(row.models)
      const priorDayModels = structuredClone(row.days[day].models)
      const host2 = createHost({
        dsh,
        accounts: ['REF_A'],
        scripts: {
          REF_A: (options) => options.model === 'model-c'
            ? usageChunks({ inputTokens: 7, outputTokens: 3, cacheReadTokens: 1, cacheWriteTokens: 1, reasoningTokens: 1 })
            : SUCCESS,
        },
      })
      const c1 = await collect(host2.ctx.llm.stream({ provider: 'p1', model: 'model-c', messages: [] }))
      same(c1.at(-1)?.reason?.kind, 'stop', 'restarted host model-c stream stops normally')
      host2.dispose()
      const restarted = readLedger(dsh)
      const restartedRow = restarted.accounts['p1::REF_A']
      const restartedDay = localDay(0)
      deep(restartedRow.models['model-a'], priorModels['model-a'], 'restart preserves account.models[model-a] complete stats')
      deep(restartedRow.models['model-b'], priorModels['model-b'], 'restart preserves account.models[model-b] complete stats')
      deep(restartedRow.days[restartedDay].models['model-a'], priorDayModels['model-a'], 'restart preserves days[today].models[model-a] stats')
      deep(restartedRow.days[restartedDay].models['model-b'], priorDayModels['model-b'], 'restart preserves days[today].models[model-b] stats')
      deep(
        { ...restartedRow.models['model-c'], lastUsedAt: restartedRow.models['model-c'].lastUsedAt > 0 },
        { requests: 1, failures: 0, input: 7, output: 3, cacheRead: 1, cacheWrite: 1, reasoning: 1, lastUsedAt: true },
        'restart adds model-c to account.models with complete stats',
      )
      deep(
        restartedRow.days[restartedDay].models['model-c'],
        { requests: 1, failures: 0, input: 7, output: 3, cacheRead: 1, cacheWrite: 1 },
        'restart adds model-c to days[today].models without reasoning/lastUsedAt',
      )
      deep(Object.keys(restartedRow.models).sort(), ['model-a', 'model-b', 'model-c'], 'restart keeps all previously tracked account models')
      deep(Object.keys(restartedRow.days[restartedDay].models).sort(), ['model-a', 'model-b', 'model-c'], 'restart keeps all previously tracked day models')
    }
  }

  // ------------------------- 5. legacy ledger without models fields
  {
    const dsh = freshDsh('legacy-models')
    const legacyDay = localDay(-1)
    writeFileSync(ledgerPath(dsh), JSON.stringify({
      version: 1,
      updatedAt: Date.now(),
      balances: {},
      accounts: {
        'p1::OLD_REF': {
          providerId: 'p1',
          ref: 'OLD_REF',
          requests: 2,
          failures: 1,
          switches: 0,
          input: 30,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          lastUsedAt: Date.now() - 1000,
          days: {
            [legacyDay]: { requests: 2, failures: 1, input: 30, output: 10 },
          },
        },
      },
    }), 'utf8')
    const host = createHost({ dsh, accounts: ['OLD_REF'] })
    // No model on this request: it must not create empty models maps on day buckets.
    const got = await collect(host.ctx.llm.stream({ provider: 'p1', messages: [] }))
    same(got.at(-1)?.reason?.kind, 'stop', 'legacy models ledger model-less stream stops normally')
    host.dispose()

    const ledger = readLedger(dsh)
    const row = ledger.accounts['p1::OLD_REF']
    const day = localDay(0)
    check(row !== undefined, 'legacy ledger row survives load and save')
    if (row !== undefined) {
      check(Object.hasOwn(row, 'models'), 'legacy row gains a normalized models field')
      deep(row.models, {}, 'legacy row missing models normalizes to {}')
      check(row.days[legacyDay] !== undefined && row.days[day] !== undefined, 'legacy and newly touched day buckets both exist')
      check(!Object.hasOwn(row.days[legacyDay], 'models'), 'legacy day bucket keeps no models property')
      check(!Object.hasOwn(row.days[day], 'models'), 'model-less new day bucket keeps no models property')
      deep(row.days[legacyDay], { requests: 2, failures: 1, input: 30, output: 10, cacheRead: 0, cacheWrite: 0 }, 'legacy day bucket normalizes missing cache counters without adding models')
      deep(row.days[day], { requests: 1, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, 'model-less request updates day totals without adding models')
    }
  }

  // ------------------------- 6. model map capped at MAX_MODELS_PER_ACCOUNT
  {
    const dsh = freshDsh('model-cap')
    const host = createHost({ dsh, accounts: ['REF_A'] })
    same(MAX_MODELS_PER_ACCOUNT, 64, 'MAX_MODELS_PER_ACCOUNT is 64')
    const totalModels = MAX_MODELS_PER_ACCOUNT + 1
    for (let index = 0; index < totalModels; index += 1) {
      const model = `model-${String(index).padStart(2, '0')}`
      const got = await collect(host.ctx.llm.stream({ provider: 'p1', model, messages: [] }))
      same(got.at(-1)?.reason?.kind, 'stop', `model-cap stream ${model} stops normally`)
    }
    host.dispose()
    const ledger = readLedger(dsh)
    const row = ledger.accounts['p1::REF_A']
    const day = localDay(0)
    const accountModels = row?.models
    const dayModels = row?.days?.[day]?.models
    check(accountModels !== undefined && dayModels !== undefined, 'model-cap ledger retains account and day model maps')
    if (accountModels !== undefined && dayModels !== undefined) {
      same(Object.keys(accountModels).length, MAX_MODELS_PER_ACCOUNT, 'account.models trims to MAX_MODELS_PER_ACCOUNT after 65 distinct models')
      same(Object.keys(dayModels).length, MAX_MODELS_PER_ACCOUNT, 'days[today].models trims to MAX_MODELS_PER_ACCOUNT after 65 distinct models')
      check(!Object.hasOwn(accountModels, 'model-00') && Object.hasOwn(accountModels, 'model-64'), 'account.models evicts oldest model-00 and retains newest model-64')
      check(!Object.hasOwn(dayModels, 'model-00') && Object.hasOwn(dayModels, 'model-64'), 'days[today].models evicts oldest model-00 and retains newest model-64')
      check(Object.hasOwn(accountModels, 'model-01') && Object.hasOwn(dayModels, 'model-01'), 'trimmed maps retain the other 63 models starting at model-01')
      deep(Object.keys(accountModels).sort(), Array.from({ length: MAX_MODELS_PER_ACCOUNT }, (_, index) => `model-${String(index + 1).padStart(2, '0')}`), 'account.models contains exactly model-01 through model-64')
      deep(Object.keys(dayModels).sort(), Array.from({ length: MAX_MODELS_PER_ACCOUNT }, (_, index) => `model-${String(index + 1).padStart(2, '0')}`), 'days[today].models contains exactly model-01 through model-64')
    }
  }

  // ------------------------- 7. ACP spool events with a model field
  {
    const dsh = freshDsh('acp-model-poll')
    const mark = intervals.length
    const host = createHost({ dsh, accounts: ['REF_A'] })
    const acpPoll = intervals.slice(mark).find((record) => record.ms === 3000)
    check(acpPoll !== undefined, 'ACP model poll host registers the 3000ms interval')
    const spoolDir = join(dsh, 'storages', 'provider-accounts', 'acp-pending')
    const acpModel = 'grok-code-fast-acp'
    writeUsageEvent({ providerId: 'github-copilot', ref: 'ACP_MODEL_REF', kind: 'attempt', model: acpModel, at: Date.now() }, spoolDir)
    writeUsageEvent({
      providerId: 'github-copilot',
      ref: 'ACP_MODEL_REF',
      kind: 'outcome',
      model: acpModel,
      completed: true,
      at: Date.now(),
      usage: { inputTokens: 13, outputTokens: 9, cacheReadTokens: 4, cacheWriteTokens: 2, reasoningTokens: 1 },
    }, spoolDir)
    acpPoll.fn()
    const ledger = readLedger(dsh)
    const row = ledger.accounts['github-copilot::ACP_MODEL_REF']
    check(row !== undefined, 'ACP model poll drains spooled model events into the ledger')
    if (row !== undefined) {
      const day = localDay(0)
      deep(Object.keys(row.models), [acpModel], 'ACP spool model lands in account.models')
      deep(Object.keys(row.days[day].models), [acpModel], 'ACP spool model lands in days[today].models')
      deep(
        Object.keys(row.models[acpModel]).sort(),
        ['cacheRead', 'cacheWrite', 'failures', 'input', 'lastUsedAt', 'output', 'reasoning', 'requests'],
        'ACP account model stats include reasoning and lastUsedAt',
      )
      deep(
        Object.keys(row.days[day].models[acpModel]).sort(),
        ['cacheRead', 'cacheWrite', 'failures', 'input', 'output', 'requests'],
        'ACP day model stats omit reasoning and lastUsedAt',
      )
      const accountModel = row.models[acpModel]
      check(typeof accountModel.lastUsedAt === 'number' && accountModel.lastUsedAt > 0, 'ACP account model lastUsedAt is a positive timestamp')
      deep(
        { ...accountModel, lastUsedAt: accountModel.lastUsedAt > 0 },
        { requests: 1, failures: 0, input: 13, output: 9, cacheRead: 4, cacheWrite: 2, reasoning: 1, lastUsedAt: true },
        'ACP account model counts requests and reasoning from spool events',
      )
      deep(row.days[day].models[acpModel], { requests: 1, failures: 0, input: 13, output: 9, cacheRead: 4, cacheWrite: 2 }, 'ACP day model counts requests and tokens from spool events')
      deep(row.days[day], { requests: 1, failures: 0, input: 13, output: 9, cacheRead: 4, cacheWrite: 2, models: { [acpModel]: { requests: 1, failures: 0, input: 13, output: 9, cacheRead: 4, cacheWrite: 2 } } }, 'ACP day bucket keeps totals and models map')
    }
    host.dispose()
  }
} catch (error) {
  failures.push(`unexpected exception: ${error?.stack ?? error}`)
  console.error(error?.stack ?? error)
} finally {
  globalThis.setInterval = realSetInterval
  globalThis.clearInterval = realClearInterval
  if (savedDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = savedDshHome
  if (savedUsageSpool === undefined) delete process.env.DSH_PROVIDER_HUB_USAGE_SPOOL
  else process.env.DSH_PROVIDER_HUB_USAGE_SPOOL = savedUsageSpool
  try { if (existsSync(ROOT)) rmSync(ROOT, { recursive: true, force: true }) } catch {}
}

check(!existsSync(ROOT), 'temporary index-ledger root removed', ROOT)
console.log(`\nindex ledger checks: ${passed}/${passed + failures.length} passed`)
if (failures.length > 0) console.log(failures.map((failure) => ` - ${failure}`).join('\n'))
console.log(failures.length === 0 ? 'INDEX LEDGER OK' : `INDEX LEDGER FAILED (${failures.length})`)
process.exit(failures.length === 0 ? 0 : 1)
