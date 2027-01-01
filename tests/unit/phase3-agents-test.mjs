// Phase 3 refactor regression:
// - pure specs module stays free of plugin runtime dependencies
// - public export surface and shared login constants stay stable
// - login-runner owns TTL timers, cleanup callbacks and registry disposal
// - acp-projection owns editor-context tracking, HMR retry and no-op detection
// - external profiles point at the real dist/external-acp-proxy.js
// - index.js no longer performs the duplicate external startup projection
// - Grok managed Node mode mutations project one active route with Node args
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import * as externalAgents from '../../dist/external-agents.js'
import * as googleAgent from '../../dist/google-agent.js'
import * as grokAgent from '../../dist/grok-agent.js'
import { apply as applyGrokAgent } from '../../dist/grok-agent.js'
import {
  EXTERNAL_AGENT_PROVIDERS,
  applyExternalLoadBalance,
  balanceStatePath,
  externalUsageRef,
  readExternalBalanceState,
} from '../../dist/account-balancer.js'
import { GROK_DSH_ALLOW_RULE } from '../../dist/agent-accounts.js'
import { resolveManagedClientLaunch } from '../../dist/agent-clients.js'
import { leaseDir } from '../../dist/account-leases.js'
import { USAGE_ENV, usageSpoolDir } from '../../dist/usage-spool.js'
import {
  externalAgentStatePath,
  loadExternalAgentStore,
  saveExternalAgentStore,
} from '../../dist/lib/agents/external-store.js'
import { resolveExternalLeaseAccountId } from '../../dist/lib/proxy/external-store-lite.js'
import { resolveHostDshHome } from '../../dist/lib/core/paths.js'
import {
  LOGIN_JOB_TTL_MS as RUNNER_LOGIN_JOB_TTL_MS,
  appendBoundedOutput,
  createLoginJobRegistry,
  extractDeviceCodeFromText,
  extractUrlFromText,
  stripAnsi,
} from '../../dist/lib/agents/login-runner.js'
import {
  createEditorContextTracker,
  findAcpAdapterEntry,
  projectAcpAgentsConfig,
  resolveConfigEditor,
  scheduleAcpProjectionWithRetry,
} from '../../dist/lib/agents/acp-projection.js'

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
function deepSame(actual, expected, label) {
  try {
    assert.deepEqual(actual, expected)
    check(true, label)
  } catch (error) {
    check(false, label, error?.message ?? String(error))
  }
}
function includes(text, needle, label) {
  check(String(text).includes(needle), label, `missing=${JSON.stringify(needle)} in ${JSON.stringify(String(text).slice(0, 400))}`)
}
const flushMicrotasks = async () => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-phase3-agents-'))
const savedEnv = new Map()
for (const key of ['DSH_HOME', 'HOME', 'USERPROFILE', 'GROK_HOME', 'GROK_BUILD_AGENT_COMMAND']) {
  savedEnv.set(key, process.env[key])
}
const restorers = []

try {
  // -------------------------------------------------------------------------
  // 1. Shared pure specs, exports and rule ownership
  // -------------------------------------------------------------------------
  {
    const expectedExports = [
      'ACCOUNT_ID_PATTERN', 'CUSTOM_AGENT_ID_PATTERN', 'EXTERNAL_AGENT_IDS', 'EXTERNAL_AGENT_SPECS',
      'FORBIDDEN_AGENT_PROVIDER_IDS', 'LOGIN_JOB_TTL_MS', 'accountIsolationEnv', 'accountLoginHint',
      'assertAllowedExternalAgent', 'buildExternalAgentProfile', 'buildExternalAgentsUpstreamConfig',
      'buildInteractiveLoginCommand', 'customSpecFromEntry', 'defaultExternalAgentStore', 'deriveCustomAgentId',
      'deriveCustomAgentName', 'externalAgentSpec', 'extractDeviceCodeFromText', 'extractPublicAcpIdentity',
      'findExecutableOnHost', 'inspectExternalAccountAuth', 'isExternalAgentProjectedProfile',
      'listAllExternalAgentSpecs', 'listExternalAgentUsageProviders', 'loadExternalAgentStore',
      'mutateExternalAgentStore', 'probeExternalAgentHandshake', 'projectExternalAgentsAcp',
      'registerExternalAgents', 'resolveExternalAgentLaunch', 'routeKeyForExternalAccount',
      'saveExternalAgentStore', 'snapshotExternalAgents', 'startExternalAcpLoginJob', 'startExternalLoginFlowJob',
      'syncAllHostExternalAccounts', 'syncHostExternalAccount', 'usageRefForExternalAccount',
    ].sort()
    deepSame(Object.keys(externalAgents).sort(), expectedExports, 'external-agents preserves all 38 public exports')

    const specsSource = readFileSync(new URL('../../src/host/lib/agents/specs.ts', import.meta.url), 'utf8')
    const specifiers = [...specsSource.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((match) => match[1])
    deepSame([...new Set(specifiers)], ['node:path'], 'specs.ts imports only node:path')
    check(!/\bimport\s*\(/.test(specsSource), 'specs.ts has no dynamic import')
    check(!/\brequire\s*\(/.test(specsSource), 'specs.ts has no CommonJS require()')
    check(!/\bimport\s+['"]/.test(specsSource), 'specs.ts has no side-effect import')
    const compiledSpecs = readFileSync(new URL('../../dist/lib/agents/specs.js', import.meta.url), 'utf8')
    const compiledSpecifiers = [...compiledSpecs.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((match) => match[1])
    check(compiledSpecifiers.length > 0, 'compiled specs.js has at least one static import')
    check(compiledSpecifiers.every((specifier) => specifier.startsWith('node:')), 'compiled specs.js imports only node:*')
    check(!/\brequire\s*\(/.test(compiledSpecs), 'compiled specs.js has no CommonJS require()')
    check(!/\bimport\s+['"]/.test(compiledSpecs), 'compiled specs.js has no side-effect import')

    // Structural checks target the editable TypeScript source (the compiled
    // dist/*.js output may normalize quote style); the export contract below
    // proves the balancer shares the same frozen spec list and lookup.
    const balancerSource = readFileSync(new URL('../../src/host/account-balancer.ts', import.meta.url), 'utf8')
    check(!balancerSource.includes('EXTERNAL_SPEC_RULES'), 'account-balancer no longer mirrors external specs')
    includes(balancerSource, 'accountIsolationEnv', 'account-balancer uses shared isolation env')
    includes(balancerSource, 'externalAgentSpec', 'account-balancer uses shared spec lookup')
    same(EXTERNAL_AGENT_PROVIDERS, externalAgents.EXTERNAL_AGENT_IDS, 'balancer provider list is the shared frozen spec id list')
    same(Object.isFrozen(EXTERNAL_AGENT_PROVIDERS), true, 'shared external provider list stays frozen')
    for (const id of externalAgents.EXTERNAL_AGENT_IDS) {
      same(externalAgents.externalAgentSpec(id)?.id, id, `shared spec lookup returns ${id}`)
    }

    same(RUNNER_LOGIN_JOB_TTL_MS, 900000, 'login-runner TTL is 15 minutes')
    same(googleAgent.LOGIN_JOB_TTL_MS, RUNNER_LOGIN_JOB_TTL_MS, 'Google login TTL comes from login-runner')
    same(grokAgent.LOGIN_JOB_TTL_MS, RUNNER_LOGIN_JOB_TTL_MS, 'Grok login TTL comes from login-runner')
    same(externalAgents.LOGIN_JOB_TTL_MS, RUNNER_LOGIN_JOB_TTL_MS, 'external login TTL comes from login-runner')
  }

  // -------------------------------------------------------------------------
  // 2. login-runner primitives
  // -------------------------------------------------------------------------
  {
    same(stripAnsi('\u001b[31mred\u001b[0m plain'), 'red plain', 'stripAnsi removes CSI escapes')
    same(extractUrlFromText('open \u001b[36mhttps://example.test/login?x=1\u001b[0m now'), 'https://example.test/login?x=1', 'extractUrlFromText reads ANSI output')
    same(extractDeviceCodeFromText('Enter code: abcd-1234'), 'ABCD-1234', 'extractDeviceCodeFromText parses explicit code')
    same(extractDeviceCodeFromText('visit https://example.test/device and enter WXYZ-9876.'), 'WXYZ-9876', 'extractDeviceCodeFromText parses standalone code')
    same(extractDeviceCodeFromText('a normal line'), '', 'extractDeviceCodeFromText returns empty for plain text')
    const bounded = appendBoundedOutput('prefix-', '\u001b[32m0123456789\u001b[0m', 6)
    same(bounded, '456789', 'appendBoundedOutput strips ANSI and keeps the trailing chars')
    const unchanged = appendBoundedOutput('keep', 'me', 0)
    same(unchanged, 'keepme', 'appendBoundedOutput falls back to 2500 for non-positive limit')
    const capped = appendBoundedOutput('a'.repeat(2000), 'b'.repeat(1000), 0)
    same(capped.length, 2500, 'appendBoundedOutput with limit 0 caps the combined 3000 characters at the 2500 fallback')
    same(capped, 'a'.repeat(1500) + 'b'.repeat(1000), 'appendBoundedOutput keeps the trailing 2500 characters (last 1500 a plus 1000 b)')

    const originalSetTimeout = globalThis.setTimeout
    const originalClearTimeout = globalThis.clearTimeout
    const timers = []
    globalThis.setTimeout = (fn, ms) => {
      const timer = {
        fn, ms, cleared: false, unrefed: false,
        unref() { this.unrefed = true },
      }
      timers.push(timer)
      return timer
    }
    globalThis.clearTimeout = (timer) => { if (timer) timer.cleared = true }
    try {
      const events = []
      const registry = createLoginJobRegistry({
        ttlMs: 900000,
        terminate: (job) => { events.push(`terminate:${job.id}`) },
        cleanup: (job) => { events.push(`cleanup:${job.id}`) },
      })
      const first = { id: 'first' }
      registry.set('slot', first)
      same(registry.get('slot'), first, 'registry.set stores the job')
      same(first.timeoutTimer?.ms, 900000, 'registry.set arms the configured TTL')
      same(first.timeoutTimer?.unrefed, true, 'registry TTL timer is unref()ed')
      same(first.timeoutTimer?.cleared, false, 'registry TTL timer starts uncleared')
      const firstTimer = first.timeoutTimer
      const replacement = { id: 'replacement' }
      registry.set('slot', replacement)
      same(firstTimer.cleared, true, 'replacing a job clears its TTL timer')
      deepSame(events, ['terminate:first', 'cleanup:first'], 'replacing a job terminates and cleans the previous job')
      same(registry.get('slot'), replacement, 'registry.set installs the replacement job')
      same(replacement.timeoutTimer?.unrefed, true, 'replacement TTL timer is unref()ed')
      const replacementTimer = replacement.timeoutTimer
      replacementTimer.fn()
      same(registry.get('slot'), undefined, 'TTL expiry removes the job from the registry')
      deepSame(events, ['terminate:first', 'cleanup:first', 'terminate:replacement', 'cleanup:replacement'], 'TTL expiry runs terminate then cleanup')

      const noCallbacks = { id: 'no-callbacks' }
      registry.set('no-callbacks', noCallbacks)
      const noCallbacksTimer = noCallbacks.timeoutTimer
      same(registry.remove('no-callbacks', { terminate: false, cleanup: false }), true, 'registry.remove can skip callbacks')
      same(noCallbacksTimer?.cleared, true, 'registry.remove clears the TTL timer')
      same(registry.remove('no-callbacks'), false, 'registry.remove returns false for a missing key')

      const disposable = { id: 'disposable' }
      registry.set('disposable', disposable)
      const disposableTimer = disposable.timeoutTimer
      registry.disposeAll()
      same(disposableTimer.cleared, true, 'disposeAll clears each TTL timer')
      same(registry.get('disposable'), undefined, 'disposeAll removes each job')
      deepSame(events.slice(-2), ['terminate:disposable', 'cleanup:disposable'], 'disposeAll terminates and cleans each job')
      same([...registry.values()].length, 0, 'registry.values is empty after disposeAll')
    } finally {
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
    }
  }

  // -------------------------------------------------------------------------
  // 3. acp-projection helpers
  // -------------------------------------------------------------------------
  {
    const makeChild = () => {
      const disposers = []
      return {
        get() { return undefined },
        effect(fn) {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
          return () => {}
        },
        dispose() {
          while (disposers.length > 0) disposers.pop()()
        },
      }
    }
    const tracker = createEditorContextTracker()
    same(tracker.getCtx(), undefined, 'editor tracker starts without a cached context')
    const first = makeChild()
    tracker.attach(first)
    same(tracker.getCtx(), first, 'editor tracker caches the injected child')
    const second = makeChild()
    tracker.attach(second)
    same(tracker.getCtx(), second, 'editor tracker replaces the cached child')
    first.dispose()
    same(tracker.getCtx(), second, 'disposing an older child does not clear the newer context')
    second.dispose()
    same(tracker.getCtx(), undefined, 'disposing the current child clears the cached context')

    const editorA = { entries() { return [] }, edit() {} }
    const editorB = { entries() { return [] }, edit() {} }
    const editorC = { entries() { return [] }, edit() {} }
    same(resolveConfigEditor({ get: (name) => (name === 'configEditor' ? editorA : undefined) }), editorA, 'resolveConfigEditor reads ctx.get(configEditor)')
    same(resolveConfigEditor({ get: () => undefined, configEditor: editorB }), editorB, 'resolveConfigEditor falls back to ctx.configEditor')
    same(resolveConfigEditor({ configEditor: editorC }), editorC, 'resolveConfigEditor reads a direct configEditor property')
    const row = { options: { id: 'include:dsh-acp-adapter', config: {} } }
    const editor = { entries: () => [row] }
    same(findAcpAdapterEntry({ configEditor: editor }), row, 'findAcpAdapterEntry reads rows from the resolved editor')
    same(findAcpAdapterEntry({ entries: () => [row] }), row, 'findAcpAdapterEntry accepts a direct entries() object')

    const entry = { options: { id: 'dsh-acp-adapter', config: { agents: { keep: { name: 'Keep' } } } } }
    const edits = []
    const editEditor = {
      entries: () => [entry],
      async edit(target, updater) {
        const next = await updater(structuredClone(target.options.config))
        edits.push(next)
        target.options.config = next
        return next
      },
    }
    const unchangedResult = await projectAcpAgentsConfig({ configEditor: editEditor }, (current) => structuredClone(current))
    deepSame(unchangedResult, { found: true, edited: false }, 'projectAcpAgentsConfig skips edit for an identical preview')
    same(edits.length, 0, 'identical preview calls editor.edit zero times')
    const changedResult = await projectAcpAgentsConfig({ configEditor: editEditor }, (current) => ({ ...current, agents: { ...current.agents, added: { name: 'Added' } } }))
    deepSame(changedResult, { found: true, edited: true }, 'projectAcpAgentsConfig edits a changed preview')
    same(edits.length, 1, 'changed preview calls editor.edit once')
    same(entry.options.config.agents.added.name, 'Added', 'projectAcpAgentsConfig applies the edited config')
    const customResult = await projectAcpAgentsConfig(
      { configEditor: editEditor },
      (current) => ({ ...current, unrelatedTopLevel: true }),
      { sameConfig: (current, next) => JSON.stringify(current.agents) === JSON.stringify(next.agents) },
    )
    deepSame(customResult, { found: true, edited: false }, 'projectAcpAgentsConfig honors a custom unchanged comparison')
    same(edits.length, 1, 'custom unchanged comparison adds no edit')
    const missingResult = await projectAcpAgentsConfig({ configEditor: { entries: () => [], edit() {} } }, (current) => current)
    deepSame(missingResult, { found: false, edited: false }, 'projectAcpAgentsConfig reports a missing adapter row')

    // Cordis 4 Context Proxy throws `cannot get property "<name>" without inject`
    // for any uninjected property access (including `.entries` and uninjected `.configEditor`).
    const makeCordisProxy = (injected = {}) => new Proxy({}, {
      get(_target, prop) {
        if (prop === 'get') return (name) => injected[name]
        if (prop === 'inject' || prop === 'effect' || prop === 'logger') return undefined
        if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(injected, prop)) {
          return injected[prop]
        }
        if (typeof prop === 'symbol') return undefined
        throw new Error(`cannot get property "${String(prop)}" without inject`)
      },
    })
    const strictInjectedCtx = makeCordisProxy({ configEditor: editEditor })
    const strictUninjectedCtx = makeCordisProxy({})
    same(resolveConfigEditor(strictInjectedCtx), editEditor, 'resolveConfigEditor resolves configEditor from a strict Cordis Proxy')
    same(resolveConfigEditor(strictUninjectedCtx), undefined, 'resolveConfigEditor returns undefined without throwing on an uninjected Cordis Proxy')
    same(findAcpAdapterEntry(strictInjectedCtx), entry, 'findAcpAdapterEntry resolves the adapter row from a strict Cordis Proxy without reading ctx.entries')
    same(findAcpAdapterEntry(strictUninjectedCtx), undefined, 'findAcpAdapterEntry returns undefined on an uninjected Cordis Proxy')
    const strictProjectResult = await projectAcpAgentsConfig(
      strictInjectedCtx,
      (current) => ({ ...current, agents: { ...current.agents, codebuddy: { name: 'CodeBuddy' } } }),
    )
    deepSame(strictProjectResult, { found: true, edited: true }, 'projectAcpAgentsConfig edits via a strict Cordis Proxy without reading ctx.entries')
    same(entry.options.config.agents.codebuddy?.name, 'CodeBuddy', 'projectAcpAgentsConfig writes projected agent through a strict Cordis Proxy')
    const strictMissingResult = await projectAcpAgentsConfig(strictUninjectedCtx, (current) => current)
    deepSame(strictMissingResult, { found: false, edited: false }, 'projectAcpAgentsConfig returns found=false on an uninjected Cordis Proxy')

    const originalSetTimeout = globalThis.setTimeout
    const originalClearTimeout = globalThis.clearTimeout
    const timers = []
    globalThis.setTimeout = (fn, ms) => {
      const timer = {
        fn, ms, cleared: false, unrefed: false,
        unref() { this.unrefed = true },
      }
      timers.push(timer)
      return timer
    }
    globalThis.clearTimeout = (timer) => { if (timer) timer.cleared = true }
    try {
      const disposers = []
      let hmrExitCalls = 0
      const child = {
        effect(fn) {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
        },
        get(name) {
          if (name !== 'hmr') return undefined
          return {
            executing: {
              exit(start) {
                hmrExitCalls += 1
                return start()
              },
            },
          }
        },
      }
      let calls = 0
      const errors = []
      const scheduler = scheduleAcpProjectionWithRetry(child, async () => {
        calls += 1
        if (calls === 1) throw new Error('HMR transactions cannot be nested')
      }, {
        initialDelayMs: 700,
        retryDelayMs: 1000,
        maxAttempts: 3,
        onError: (error) => { errors.push(error) },
      })
      same(hmrExitCalls, 1, 'ACP scheduler runs its timer through hmr.executing.exit')
      same(timers.length, 1, 'ACP scheduler arms one initial timer')
      same(timers[0].ms, 700, 'ACP scheduler uses its initial delay')
      timers[0].fn()
      await flushMicrotasks()
      same(calls, 1, 'first ACP projection attempt ran')
      same(timers.length, 2, 'nested HMR error schedules a retry')
      same(timers[1].ms, 1000, 'ACP retry uses the retry delay')
      timers[1].fn()
      await flushMicrotasks()
      same(calls, 2, 'second ACP projection attempt ran')
      same(errors.length, 0, 'successful retry reports no error')
      scheduler.reschedule()
      same(timers.length, 3, 'reschedule arms another projection timer')
      same(timers[2].ms, 1000, 'reschedule keeps the retry delay')
      scheduler.dispose()
      same(timers[2].cleared, true, 'dispose clears the pending projection timer')
      for (const dispose of disposers.reverse()) dispose()
    } finally {
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
    }
  }

  // -------------------------------------------------------------------------
  // 4. External ACP profiles and index startup ownership
  // -------------------------------------------------------------------------
  {
    const proxyPath = fileURLToPath(new URL('../../dist/external-acp-proxy.js', import.meta.url))
    const env = {
      DSH_HOME: join(ROOT, 'external-dsh'),
      HOME: join(ROOT, 'external-home'),
      USERPROFILE: join(ROOT, 'external-home'),
    }
    const accountHome = join(ROOT, 'external-copilot-home')
    const store = {
      version: 1,
      providers: {
        'github-copilot': {
          enabled: true,
          command: '',
          active: 'work',
          accounts: [{ id: 'work', label: 'Work', home: accountHome, source: 'isolated', system: false }],
        },
      },
      managedRouteKeys: [],
    }
    const built = externalAgents.buildExternalAgentsUpstreamConfig({ agents: { handwritten: { name: 'Handwritten' } } }, store, env, process.platform)
    const profile = built.config.agents['github-copilot']
    same(profile?.args?.[0], proxyPath, 'external profile args[0] is the real dist/external-acp-proxy.js')
    same(externalAgents.isExternalAgentProjectedProfile(profile), true, 'external profile is recognized as projected')
    same(built.config.agents.handwritten.name, 'Handwritten', 'external projection preserves hand-written routes')
    deepSame(built.managedRouteKeys, ['github-copilot'], 'external projection records the managed route key')

    const indexSource = readFileSync(new URL('../../dist/index.js', import.meta.url), 'utf8')
    check(!indexSource.includes('projectExternalAgentsAcp'), 'index.js does not import or call projectExternalAgentsAcp')
    check(indexSource.includes('projectGoogleAcp(child'), 'index.js keeps its Google startup projection')
    const externalSource = readFileSync(new URL('../../dist/external-agents.js', import.meta.url), 'utf8')
    includes(externalSource, 'scheduleAcpProjectionWithRetry(child', 'external registration owns startup projection scheduling')
  }

  // -------------------------------------------------------------------------
  // 5. Grok managed Node mode mutation routes project exactly one active route
  // -------------------------------------------------------------------------
  {
    const dsh = join(ROOT, 'dsh')
    mkdirSync(dsh, { recursive: true })
    mkdirSync(join(ROOT, 'home'), { recursive: true })
    mkdirSync(join(ROOT, 'grok-system'), { recursive: true })
    process.env.DSH_HOME = dsh
    process.env.HOME = join(ROOT, 'home')
    process.env.USERPROFILE = join(ROOT, 'home')
    process.env.GROK_HOME = join(ROOT, 'grok-system')
    process.env.GROK_BUILD_AGENT_COMMAND = ''

    const providerDir = join(dsh, 'provider-agent-clients', 'grok-build')
    const slotDir = join(providerDir, 'versions', '1.0.0')
    mkdirSync(join(slotDir, 'bin'), { recursive: true })
    writeFileSync(join(slotDir, 'bin', 'grok.js'), '// fake managed grok node entry\n')
    writeFileSync(join(providerDir, 'active.json'), JSON.stringify({
      version: 1,
      providerId: 'grok-build',
      slotId: '1.0.0',
      command: 'bin/grok.js',
      launchMode: 'node',
      version: '1.0.0',
      distribution: 'npm',
    }))

    const homeOne = join(ROOT, 'grok-acct-one')
    const homeTwo = join(ROOT, 'grok-acct-two')
    const homeThree = join(ROOT, 'grok-acct-three')
    mkdirSync(homeOne, { recursive: true })
    mkdirSync(homeTwo, { recursive: true })
    mkdirSync(homeThree, { recursive: true })
    writeFileSync(join(dsh, 'provider-agent-accounts.json'), JSON.stringify({
      version: 1,
      accounts: [
        { id: 'acct-one', label: 'Account One', home: homeOne, active: false, usageRef: 'GROK_BUILD_OAUTH_ACCT_ONE' },
        { id: 'acct-two', label: 'Account Two', home: homeTwo, active: true, usageRef: 'GROK_BUILD_OAUTH_ACCT_TWO' },
      ],
      loadBalance: false,
    }))

    const launch = resolveManagedClientLaunch('grok-build', { env: process.env })
    same(launch.installed, true, 'managed Grok client resolves as installed')
    same(launch.launchMode, 'node', 'managed Grok client resolves in node mode')
    const entryPath = launch.argsPrefix[0]

    const baseConfig = {
      agents: {
        grok: {
          name: 'stale grok profile',
          defaultReasoningEffort: 'high',
          modelDefaultReasoningEfforts: { 'grok-code-fast-1': 'high' },
        },
        'grok-old': { name: 'stale old grok profile' },
        other: { name: 'keep-other', command: 'other-bin' },
      },
      aiApproval: true,
      createAgentSessionTool: true,
      highRiskAction: 'ask',
      customField: 'preserved',
    }
    const adapterEntry = { options: { id: 'dsh-acp-adapter', config: structuredClone(baseConfig) } }
    const editorEdits = []
    const editor = {
      entries: () => [adapterEntry],
      async edit(target, updater) {
        const next = await updater(structuredClone(target.options.config))
        editorEdits.push(next)
        target.options.config = next
        return next
      },
    }
    const disposers = []
    const routes = new Map()
    const connectionChild = {
      connection: {
        fetch: {
          register(route) {
            routes.set(route.path, route)
            return () => {}
          },
        },
      },
      effect(fn) {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
        return () => {}
      },
    }
    const ctx = {
      get(name) {
        if (name === 'configEditor') return editor
        return undefined
      },
      configEditor: editor,
      inject(deps, callback) {
        if (deps.includes('connection')) callback(connectionChild)
      },
      subagents: { registerProvider() {} },
      logger: { info() {}, warn() {} },
    }

    applyGrokAgent(ctx, { command: '' })
    const route = routes.get('/api/provider-agent-accounts')
    check(typeof route?.fetch === 'function', 'Grok account route is registered through connection injection')
    const post = async (input) => {
      const response = await route.fetch(new Request('http://local.test/api/provider-agent-accounts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }))
      return { status: response.status, body: await response.json() }
    }
    const expectSingleRoute = (config, label, active) => {
      deepSame(Object.keys(config.agents).sort(), ['grok', 'other'], `${label}: only agents.grok and unrelated agents remain`)
      same('acct-one' in config.agents, false, `${label}: inactive account is not a route`)
      same('grok-old' in config.agents, false, `${label}: stale grok-* route is removed`)
      same('grok-acct-three' in config.agents, false, `${label}: added account id is not a route`)
      same(config.agents.other.command, 'other-bin', `${label}: unrelated route is preserved`)
      same(config.agents.grok.name, `Grok Build · ${active.label}`, `${label}: active account label drives the route name`)
      same(config.agents.grok.catalogId, 'grok-build', `${label}: catalogId is grok-build`)
      same(config.agents.grok.runtime, 'grok', `${label}: runtime is grok`)
      same(config.agents.grok.command, process.execPath, `${label}: node mode uses the current node executable`)
      deepSame(config.agents.grok.args, [
        fileURLToPath(new URL('../../dist/grok-acp-proxy.js', import.meta.url)),
        process.execPath,
        entryPath,
        '--allow',
        GROK_DSH_ALLOW_RULE,
        'agent',
        '--no-leader',
        'stdio',
      ], `${label}: node mode args carry the managed entry path and proxy`)
      same(config.agents.grok.env.GROK_HOME, active.home, `${label}: GROK_HOME matches the active account`)
      same(config.agents.grok.env.GROK_SUBAGENTS, '0', `${label}: subagents stay disabled`)
      same(config.agents.grok.defaultReasoningEffort, 'high', `${label}: defaultReasoningEffort survives re-projection`)
      deepSame(config.agents.grok.modelDefaultReasoningEfforts, { 'grok-code-fast-1': 'high' }, `${label}: modelDefaultReasoningEfforts survives re-projection`)
      same(config.aiApproval, true, `${label}: aiApproval is preserved`)
      same(config.createAgentSessionTool, true, `${label}: createAgentSessionTool is preserved`)
      same(config.highRiskAction, 'ask', `${label}: highRiskAction is preserved`)
      same(config.customField, 'preserved', `${label}: unknown top-level fields are preserved`)
    }
    const savedStore = () => JSON.parse(readFileSync(join(dsh, 'provider-agents.json'), 'utf8')).providers['grok-build']

    same(editorEdits.length, 0, 'Grok apply alone does not edit before startup projection fires')

    let result = await post({ action: 'activate', id: 'acct-one' })
    same(result.status, 200, 'activate acct-one returns HTTP 200')
    same(result.body.ok, true, 'activate acct-one returns ok=true')
    same(editorEdits.length, 1, 'activate acct-one triggers one projection edit')
    expectSingleRoute(adapterEntry.options.config, 'after activate acct-one', { label: 'Account One', home: homeOne })
    same(savedStore().active, 'acct-one', 'activate persists acct-one as the active account')

    result = await post({ action: 'rename', id: 'acct-one', label: 'Renamed One' })
    same(result.status, 200, 'rename acct-one returns HTTP 200')
    same(result.body.ok, true, 'rename acct-one returns ok=true')
    same(editorEdits.length, 2, 'rename acct-one triggers one projection edit')
    expectSingleRoute(adapterEntry.options.config, 'after rename acct-one', { label: 'Renamed One', home: homeOne })

    result = await post({ action: 'add', id: 'acct-three', label: 'Account Three', home: homeThree })
    same(result.status, 200, 'add acct-three returns HTTP 200')
    same(result.body.ok, true, 'add acct-three returns ok=true')
    same(editorEdits.length, 3, 'add acct-three triggers one projection edit')
    expectSingleRoute(adapterEntry.options.config, 'after add acct-three', { label: 'Renamed One', home: homeOne })
    const added = savedStore().accounts.find((account) => account.id === 'grok-acct-three')
    same(savedStore().active === 'grok-acct-three', false, 'added account starts inactive')
    same(added?.home, homeThree, 'added account persists its home')

    result = await post({ action: 'activate', id: 'grok-acct-three' })
    same(result.status, 200, 'activate grok-acct-three returns HTTP 200')
    same(result.body.ok, true, 'activate grok-acct-three returns ok=true')
    same(editorEdits.length, 4, 'activate grok-acct-three triggers one projection edit')
    expectSingleRoute(adapterEntry.options.config, 'after activate grok-acct-three', { label: 'Account Three', home: homeThree })

    result = await post({ action: 'remove', id: 'grok-acct-three' })
    same(result.status, 200, 'remove grok-acct-three returns HTTP 200')
    same(result.body.ok, true, 'remove grok-acct-three returns ok=true')
    same(editorEdits.length, 5, 'remove grok-acct-three triggers one projection edit')
    expectSingleRoute(adapterEntry.options.config, 'after remove grok-acct-three', { label: 'Renamed One', home: homeOne })
    same(savedStore().accounts.some((account) => account.id === 'grok-acct-three'), false, 'removed account leaves the stored catalog')
    same(savedStore().active, 'acct-one', 'remove promotes the first remaining account as active')

    result = await post({ action: 'remove', id: 'acct-one' })
    same(result.status, 200, 'remove acct-one returns HTTP 200')
    same(result.body.ok, true, 'remove acct-one returns ok=true')
    same(editorEdits.length, 6, 'remove acct-one triggers one projection edit')
    expectSingleRoute(adapterEntry.options.config, 'after remove acct-one', { label: 'Account Two', home: homeTwo })
    same(savedStore().active, 'acct-two', 'remove acct-one promotes acct-two as active')

    for (const dispose of disposers.reverse()) {
      try { dispose() } catch {}
    }
  }

  // -------------------------------------------------------------------------
  // 6. No runtime bridge: static dist-root imports, no dynamic import()
  // -------------------------------------------------------------------------
  {
    const libRoot = fileURLToPath(new URL('../../dist/lib/', import.meta.url))
    const srcRoot = fileURLToPath(new URL('../../src/host/lib/', import.meta.url))
    same(existsSync(join(libRoot, 'core', 'plugin-runtime.js')), false, 'dist/lib/core/plugin-runtime.js no longer exists after build')
    const collect = (root, extension) => {
      const files = []
      const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name)
          if (entry.isDirectory()) walk(full)
          else if (entry.isFile() && extension.test(entry.name)) files.push(full)
        }
      }
      walk(root)
      return files.sort()
    }
    const libJsFiles = collect(libRoot, /\.(?:js|mjs|cjs)$/)
    check(libJsFiles.length > 0, 'dist/lib contains compiled JS modules')
    const dynamicImportFiles = libJsFiles
      .filter((file) => /\bimport\s*\(/.test(readFileSync(file, 'utf8')))
      .map((file) => file.slice(libRoot.length))
    deepSame(dynamicImportFiles, [], 'no dist/lib/**/*.js file contains dynamic import()')
    const srcFiles = collect(srcRoot, /\.ts$/)
    const bridgeUsers = srcFiles
      .filter((file) => readFileSync(file, 'utf8').includes('plugin-runtime'))
      .map((file) => file.slice(srcRoot.length))
    deepSame(bridgeUsers, [], 'no src/host/lib/**/*.ts file references plugin-runtime')

    const storeJs = readFileSync(join(libRoot, 'agents', 'external-store.js'), 'utf8')
    includes(storeJs, 'from "../../account-leases.js"', 'compiled external-store.js statically imports ../../account-leases.js')
    includes(storeJs, 'from "../../agent-clients.js"', 'compiled external-store.js statically imports ../../agent-clients.js')
    includes(storeJs, 'from "../core/paths.js"', 'compiled external-store.js imports shared paths module')
    const acpJs = readFileSync(join(libRoot, 'agents', 'external-acp.js'), 'utf8')
    includes(acpJs, 'from "../../agent-clients.js"', 'compiled external-acp.js statically imports ../../agent-clients.js')
    includes(acpJs, 'from "../../browser-open.js"', 'compiled external-acp.js statically imports ../../browser-open.js')
    includes(acpJs, 'from "../../usage-spool.js"', 'compiled external-acp.js statically imports ../../usage-spool.js')
  }

  // -------------------------------------------------------------------------
  // 7. One DSH home resolution across external store / lite reader / balancer
  // -------------------------------------------------------------------------
  {
    const homeOnly = { HOME: join(ROOT, 'home-only-a'), USERPROFILE: join(ROOT, 'home-only-b') }
    const hostBase = resolveHostDshHome(homeOnly)
    same(hostBase, resolveHostDshHome({}), 'resolveHostDshHome ignores HOME/USERPROFILE without DSH_HOME')
    same(externalAgentStatePath(homeOnly), join(hostBase, 'provider-agents.json'), 'external-store path is <host base>/provider-agents.json when only HOME is set')
    same(balanceStatePath(homeOnly), join(hostBase, 'provider-load-balance.json'), 'account-balancer path is <host base>/provider-load-balance.json when only HOME is set')
    same(dirname(externalAgentStatePath(homeOnly)), dirname(balanceStatePath(homeOnly)), 'external-store and account-balancer share the same base directory')
    same(dirname(leaseDir(homeOnly)), hostBase, 'account-leases uses the same host base directory')
    same(usageSpoolDir(homeOnly), join(hostBase, 'storages', 'provider-accounts', 'acp-pending'), 'usage-spool uses the same host base directory')
    same(externalAgentStatePath({ DSH_HOME: '   ', ...homeOnly }), join(hostBase, 'provider-agents.json'), 'blank DSH_HOME falls back to the host base, not HOME')

    const liteSource = readFileSync(new URL('../../dist/lib/proxy/external-store-lite.js', import.meta.url), 'utf8')
    includes(liteSource, 'resolveHostDshHome(env)', 'external-store-lite reads provider-agents.json via resolveHostDshHome')
    includes(liteSource, '"provider-agents.json"', 'external-store-lite targets provider-agents.json')

    const isoHome = join(ROOT, 'iso-dsh')
    mkdirSync(isoHome, { recursive: true })
    const isoEnv = { DSH_HOME: isoHome }
    const accountHome = join(ROOT, 'iso-work-home')
    const store = {
      version: 1,
      providers: {
        'github-copilot': {
          enabled: true,
          command: '',
          active: 'work',
          accounts: [{
            id: 'work',
            label: 'Work',
            home: accountHome,
            source: 'isolated',
            system: false,
            usageRef: 'GITHUB_COPILOT_AGENT_WORK',
          }],
          dismissedHost: false,
          loadBalance: true,
        },
      },
      managedRouteKeys: ['github-copilot'],
    }
    saveExternalAgentStore(store, isoEnv)
    same(externalAgentStatePath(isoEnv), join(isoHome, 'provider-agents.json'), 'saveExternalAgentStore writes <DSH_HOME>/provider-agents.json')
    same(existsSync(externalAgentStatePath(isoEnv)), true, 'external state file exists at the shared DSH_HOME path')
    deepSame(loadExternalAgentStore(isoEnv).providers['github-copilot'].active, 'work', 'external-store reloads the same file')
    same(resolveExternalLeaseAccountId('github-copilot', undefined, isoEnv), 'work', 'external-store-lite resolves the active account from the same file')
    same(resolveExternalLeaseAccountId('github-copilot', undefined, { ...isoEnv, [USAGE_ENV.ref]: 'GITHUB_COPILOT_AGENT_WORK' }), 'work', 'external-store-lite resolves accounts by usage ref from the same file')
    same(readExternalBalanceState('github-copilot', isoEnv).activeId, 'work', 'account-balancer reads activeId from the same file')
    same(readExternalBalanceState('github-copilot', isoEnv).accounts.length, 1, 'account-balancer reads one account from the same file')
  }

  // -------------------------------------------------------------------------
  // 8. All 10 official external Agents: isolation env, CodeBuddy auth dir,
  //    usage refs and load-balancer readiness
  // -------------------------------------------------------------------------
  {
    const ids = [...externalAgents.EXTERNAL_AGENT_IDS]
    deepSame(ids, [
      'github-copilot', 'codebuddy', 'kiro', 'devin', 'qoder',
      'auggie', 'amp', 'factory-droid', 'junie', 'muse-code',
    ], 'the 10 official external Agent ids stay stable')

    const isoExpectations = {
      'github-copilot': (home) => ({ COPILOT_HOME: home }),
      'codebuddy': (home, platform) => ({
        CODEBUDDY_CONFIG_DIR: home,
        HOME: home,
        USERPROFILE: home,
        ...(platform === 'win32'
          ? { LOCALAPPDATA: join(home, 'AppData', 'Local'), APPDATA: join(home, 'AppData', 'Roaming') }
          : {}),
      }),
      'kiro': (home) => ({ KIRO_HOME: home }),
      'devin': (home, platform) => ({
        XDG_DATA_HOME: home,
        ...(platform === 'win32' ? { APPDATA: home } : {}),
      }),
      'qoder': (home) => ({ HOME: home, USERPROFILE: home }),
      'auggie': (home) => ({ HOME: home, USERPROFILE: home }),
      'amp': (home, platform) => ({
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        XDG_DATA_HOME: join(home, '.local', 'share'),
        XDG_CACHE_HOME: join(home, '.cache'),
        ...(platform === 'win32'
          ? { APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') }
          : {}),
      }),
      'factory-droid': (home) => ({ HOME: home, USERPROFILE: home, FACTORY_DISABLE_KEYRING: '1' }),
      'junie': (home) => ({ HOME: home, USERPROFILE: home, JAVA_TOOL_OPTIONS: `-Duser.home=${home}` }),
      'muse-code': (home) => ({ HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config') }),
    }
    deepSame(Object.keys(isoExpectations).sort(), [...ids].sort(), 'isolation expectations cover exactly the 10 official Agents')
    for (const id of ids) {
      const spec = externalAgents.externalAgentSpec(id)
      const home = join(ROOT, 'isolation-home', id)
      const account = { id: 'work', label: 'Work', home, source: 'isolated', system: false }
      for (const platform of ['linux', 'win32']) {
        deepSame(
          externalAgents.accountIsolationEnv(spec, account, platform),
          isoExpectations[id](home, platform),
          `${id}: accountIsolationEnv for an isolated account on ${platform}`,
        )
      }
      deepSame(externalAgents.accountIsolationEnv(spec, { id: 'host', label: 'Host', home: '', source: 'synced', system: false }, 'linux'), {}, `${id}: synced account keeps the host environment`)
      deepSame(externalAgents.accountIsolationEnv(spec, { id: 'host', label: 'Host', home: '', source: 'synced', system: false }, 'win32'), {}, `${id}: synced account keeps the host environment on win32`)
    }

    const cbSpec = externalAgents.externalAgentSpec('codebuddy')
    const cbAuthLayouts = {
      win32: (home) => join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth'),
      darwin: (home) => join(home, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth'),
      linux: (home) => join(home, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth'),
    }
    for (const platform of ['win32', 'darwin', 'linux']) {
      const isolatedHome = join(ROOT, 'codebuddy-auth', platform, 'isolated')
      const authDir = cbAuthLayouts[platform](isolatedHome)
      mkdirSync(authDir, { recursive: true })
      writeFileSync(join(authDir, 'Tencent-Cloud.coding-copilot.info'), JSON.stringify({
        userInfo: { userId: 'cb-uid', nickname: 'CodeBuddy User', email: 'cb@example.test' },
      }))
      const auth = externalAgents.inspectExternalAccountAuth(
        cbSpec,
        { id: 'work', label: 'Work', home: isolatedHome, source: 'isolated', system: false },
        {},
        platform,
      )
      same(auth.authPresent, true, `codebuddy: ${platform} auth directory rule finds the .info login file`)
      same(auth.identityKey, 'uid:cb-uid', `codebuddy: ${platform} auth directory extracts the public identity key`)
      same(auth.publicLabel, 'CodeBuddy User', `codebuddy: ${platform} auth directory extracts the public label`)

      const wrongPlatform = platform === 'win32' ? 'linux' : 'win32'
      const wrongHome = join(ROOT, 'codebuddy-auth', platform, 'wrong-layout')
      const wrongDir = cbAuthLayouts[wrongPlatform](wrongHome)
      mkdirSync(wrongDir, { recursive: true })
      writeFileSync(join(wrongDir, 'Tencent-Cloud.coding-copilot.info'), '{"userInfo":{"userId":"wrong"}}')
      same(
        externalAgents.inspectExternalAccountAuth(cbSpec, { id: 'work', label: 'Work', home: wrongHome, source: 'isolated', system: false }, {}, platform).authPresent,
        false,
        `codebuddy: ${wrongPlatform} auth directory is not consulted on ${platform}`,
      )

      const syncedHome = join(ROOT, 'codebuddy-auth', platform, 'synced')
      const syncedDir = cbAuthLayouts[platform](syncedHome)
      mkdirSync(syncedDir, { recursive: true })
      writeFileSync(join(syncedDir, 'Tencent-Cloud.coding-copilot.info'), '{"userInfo":{"userId":"synced-uid","nickname":"Synced CB"}}')
      const syncedAuth = externalAgents.inspectExternalAccountAuth(
        cbSpec,
        { id: 'host', label: 'Host', home: '', source: 'synced', system: false },
        { USERPROFILE: syncedHome },
        platform,
      )
      same(syncedAuth.authPresent, true, `codebuddy: ${platform} synced account uses USERPROFILE for the auth directory`)
      same(syncedAuth.identityKey, 'uid:synced-uid', `codebuddy: ${platform} synced account reads identity from USERPROFILE auth dir`)
    }

    for (const id of ids) {
      const prefix = id.replace(/[^a-z0-9]+/gi, '_').toUpperCase()
      same(externalUsageRef(id, { id: 'work', home: join(ROOT, 'usage-work'), source: 'isolated' }), `${prefix}_AGENT_WORK`, `${id}: externalUsageRef for an isolated account`)
      same(externalUsageRef(id, { id: 'host', home: '', source: 'synced' }), `${prefix}_AGENT_SYSTEM`, `${id}: externalUsageRef for a synced account`)
      same(externalUsageRef(id, { id: 'host', home: '', source: 'synced', usageRef: 'PINNED_REF' }), 'PINNED_REF', `${id}: externalUsageRef keeps an explicit stored ref`)
      same(externalAgents.usageRefForExternalAccount(id, 'work'), `${prefix}_AGENT_WORK`, `${id}: shared usageRefForExternalAccount agrees`)
    }

    const markerFor = {
      'github-copilot': (home) => join(home, 'hosts.json'),
      'codebuddy': (home) => join(home, 'settings.json'),
      'kiro': (home) => join(home, 'auth.db'),
      'devin': (home) => join(home, 'devin', 'credentials.toml'),
      'qoder': (home) => join(home, '.qoder', '.auth', 'user'),
      'auggie': (home) => join(home, '.augment', 'session.json'),
      'amp': (home) => join(home, '.config', 'amp-acp', 'credentials.json'),
      'factory-droid': (home) => join(home, '.factory', 'auth.json'),
      'junie': (home) => join(home, '.junie', '.dsh-auth-ok'),
      'muse-code': (home) => join(home, '.config', 'muse', 'auth.json'),
    }
    deepSame(Object.keys(markerFor).sort(), [...ids].sort(), 'readiness fixtures cover exactly the 10 official Agents')
    for (const id of ids) {
      const base = join(ROOT, 'balance-readiness', id)
      const dsh = join(base, 'dsh')
      mkdirSync(dsh, { recursive: true })
      const env = { DSH_HOME: dsh }
      const homes = [join(base, 'work-one'), join(base, 'work-two')]
      const accounts = homes.map((home, index) => {
        const marker = markerFor[id](home)
        mkdirSync(dirname(marker), { recursive: true })
        writeFileSync(marker, 'auth-fixture\n')
        const accountId = `work-${index + 1}`
        return {
          id: accountId,
          label: `Work ${index + 1}`,
          home,
          source: 'isolated',
          system: false,
          usageRef: externalAgents.usageRefForExternalAccount(id, accountId),
        }
      })
      saveExternalAgentStore({
        version: 1,
        providers: {
          [id]: {
            enabled: true,
            command: '',
            active: 'work-1',
            accounts,
            dismissedHost: false,
            loadBalance: true,
          },
        },
        managedRouteKeys: [],
      }, env)
      const balanced = applyExternalLoadBalance({ providerId: id, args: ['--acp'], env, platform: process.platform })
      same(balanced.readyCount, 2, `${id}: applyExternalLoadBalance reports readyCount=2 with two ready accounts`)
      same(balanced.balanced, true, `${id}: applyExternalLoadBalance selects an account when two are ready`)
      check(['work-1', 'work-2'].includes(balanced.accountId), `${id}: balanced accountId is one of the ready accounts`, `accountId=${JSON.stringify(balanced.accountId)}`)
      deepSame(balanced.args, ['--acp'], `${id}: applyExternalLoadBalance preserves args`)
      rmSync(markerFor[id](homes[0]), { force: true })
      const single = applyExternalLoadBalance({ providerId: id, args: ['--acp'], env, platform: process.platform })
      same(single.readyCount, 1, `${id}: applyExternalLoadBalance reports readyCount=1 after one marker disappears`)
      same(single.balanced, false, `${id}: applyExternalLoadBalance does not balance with one ready account`)
      same(single.accountId, undefined, `${id}: unbalanced result carries no selected accountId`)
    }
  }

  // -------------------------------------------------------------------------
  // 9. Real-timer cancellation of the scheduled ACP projection
  // -------------------------------------------------------------------------
  {
    let fired = 0
    const scheduler = scheduleAcpProjectionWithRetry({}, () => { fired += 1 }, {
      initialDelayMs: 20,
      retryDelayMs: 20,
      maxAttempts: 1,
      onError: () => { fired += 1 },
    })
    scheduler.dispose()
    await new Promise((resolve) => setTimeout(resolve, 100))
    same(fired, 0, 'dispose() clears a real pending projection timer before its callback fires')
  }

  // -------------------------------------------------------------------------
  // 10. Real CLI regressions: Auggie headless auth, Factory Droid ACP
  //     device-pairing / keyring isolation, Copilot isolated plaintext homes
  // -------------------------------------------------------------------------
  {
    const auggie = externalAgents.externalAgentSpec('auggie')
    deepSame([...auggie.loginArgs], ['auth', 'login', '--headless'], 'auggie loginArgs keeps the CLI headless so it exits after auth')
    same(auggie.loginCommandText, 'auggie auth login --headless', 'auggie login command hint includes --headless')
    deepSame([...auggie.loginFlow.args], ['auth', 'login', '--headless'], 'auggie loginFlow args include --headless')
    same(auggie.loginFlow.strategy, 'cli-browser', 'auggie stays a browser OAuth CLI flow')

    const droid = externalAgents.externalAgentSpec('factory-droid')
    deepSame([...droid.loginArgs], [], 'factory-droid no longer passes a nonexistent login subcommand')
    same(droid.loginCommandText, 'droid', 'factory-droid command hint is the bare droid CLI')
    same(droid.loginFlow.strategy, 'acp-auth', 'factory-droid authenticates through native ACP authenticate')
    same(droid.loginFlow.autoOpensBrowser, false, 'factory-droid acp-auth leaves browser opening to the Host')
    deepSame([...droid.loginFlow.args], [], 'factory-droid acp-auth has no CLI args')
    deepSame(droid.acpAuthMethods.map((method) => method.id), ['device-pairing'], 'factory-droid exposes the device-pairing ACP auth method')
    deepSame([...droid.loginFlow.methods], [{
      id: 'device-pairing',
      label: 'Factory 浏览器设备码登录',
      strategy: 'acp-auth',
      autoOpensBrowser: false,
    }], 'factory-droid login flow method mirrors the ACP device-pairing method')
    deepSame([...droid.authMarkers], [
      '.factory/.dsh-auth-ok',
      '.factory/auth.v2.file',
      '.factory/auth.encrypted',
      '.factory/auth.json',
      '.factory/config.json',
    ], 'factory-droid recognizes the ACP receipt and v2 auth files')
    for (const marker of ['.factory/.dsh-auth-ok', '.factory/auth.v2.file', '.factory/auth.encrypted']) {
      const markerHome = join(ROOT, 'droid-markers', marker.replace(/[^a-z0-9]+/gi, '-'))
      mkdirSync(join(markerHome, '.factory'), { recursive: true })
      writeFileSync(join(markerHome, marker), 'opaque-auth-marker', 'utf8')
      same(
        externalAgents.inspectExternalAccountAuth(droid, { id: 'work', home: markerHome, source: 'isolated', system: false }, {}, process.platform).authPresent,
        true,
        `factory-droid: ${marker} marks auth present`,
      )
    }

    const copilot = externalAgents.externalAgentSpec('github-copilot')
    const copilotEnv = { ...process.env, DSH_HOME: join(ROOT, 'copilot-seed-dsh') }
    const seededStore = externalAgents.mutateExternalAgentStore(
      externalAgents.defaultExternalAgentStore(),
      { action: 'add-account', provider: 'github-copilot', label: 'Seed Work' },
      copilotEnv,
      process.platform,
    )
    const copilotAccount = seededStore.providers['github-copilot'].accounts[0]
    const copilotConfig = join(copilotAccount.home, 'config.json')
    check(existsSync(copilotConfig), 'Copilot isolated account creation seeds config.json')
    deepSame(JSON.parse(readFileSync(copilotConfig, 'utf8')), { storeTokenPlaintext: true }, 'Copilot isolated home seeds per-home plaintext token storage')
    same(
      externalAgents.inspectExternalAccountAuth(copilot, copilotAccount, copilotEnv, process.platform).authPresent,
      false,
      'Copilot seeded config.json with only storeTokenPlaintext is not reported as logged in',
    )
    writeFileSync(copilotConfig, JSON.stringify({ storeTokenPlaintext: true, logged_in_users: [{ login: 'work-octo' }] }), 'utf8')
    deepSame(
      externalAgents.inspectExternalAccountAuth(copilot, copilotAccount, copilotEnv, process.platform),
      { authPresent: true, publicLabel: 'work-octo', identityKey: 'copilot:work-octo' },
      'Copilot config.json logged_in_users marks auth present with public identity',
    )
    writeFileSync(copilotConfig, JSON.stringify({ storeTokenPlaintext: true, token: 'opaque-token-must-not-leak' }), 'utf8')
    const tokenAuth = externalAgents.inspectExternalAccountAuth(copilot, copilotAccount, copilotEnv, process.platform)
    same(tokenAuth.authPresent, true, 'Copilot config.json token entry marks auth present')
    check(!JSON.stringify(tokenAuth).includes('opaque-token-must-not-leak'), 'Copilot token value is never returned')
    writeFileSync(copilotConfig, JSON.stringify({ storeTokenPlaintext: true }), 'utf8')
    same(
      externalAgents.inspectExternalAccountAuth(copilot, copilotAccount, copilotEnv, process.platform).authPresent,
      false,
      'Copilot config.json without a login or token returns to authPresent=false',
    )
  }
} catch (error) {
  failures.push(`unexpected exception: ${error?.stack ?? error}`)
} finally {
  for (const key of [...savedEnv.keys()]) {
    const value = savedEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(ROOT, { recursive: true, force: true })
}

console.log(`\nphase3 agents checks: ${passed}/${passed + failures.length} passed`)
if (failures.length > 0) console.log(failures.map((failure) => ` - ${failure}`).join('\n'))
console.log(failures.length === 0 ? 'PHASE3 AGENTS OK' : `PHASE3 AGENTS FAILED (${failures.length})`)
process.exit(failures.length === 0 ? 0 : 1)
