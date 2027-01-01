// Regression for ACP route projection cleanup and the configEditor sub-context:
// - isExternalAgentProjectedProfile identifies only Provider Hub external proxy profiles
// - orphan external projections are removed when the store is missing/empty (no managedRouteKeys)
// - blank environments neither edit the config nor create an empty external state file
// - external/google/grok HTTP removals work when configEditor exists only in ctx.inject(['configEditor'], child)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildExternalAgentsUpstreamConfig,
  defaultExternalAgentStore,
  isExternalAgentProjectedProfile,
  loadExternalAgentStore,
  projectExternalAgentsAcp,
  registerExternalAgents,
} from '../../dist/external-agents.js'
import { registerGoogleAgent } from '../../dist/google-agent.js'
import { apply as applyGrokAgent } from '../../dist/grok-agent.js'

const PROXY_PATH = fileURLToPath(new URL('../../dist/external-acp-proxy.js', import.meta.url))
const USAGE_PROVIDER = 'DSH_PROVIDER_HUB_USAGE_PROVIDER'
let passed = 0
const failures = []
function check(ok, label, detail) {
  passed += 1
  if (!ok) failures.push(detail === undefined ? label : `${label}: ${detail}`)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : ` -> ${detail}`}`)
}
function same(actual, expected, label) {
  check(Object.is(actual, expected), label, `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`)
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  check(a === b, label, `actual=${a} expected=${b}`)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(predicate, timeoutMs = 3000, intervalMs = 30) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return true
    if (Date.now() >= deadline) return false
    await sleep(intervalMs)
  }
}

const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-acp-route-'))
const savedEnv = new Map()
for (const key of ['HOME', 'USERPROFILE', 'DSH_HOME', 'LOCALAPPDATA', 'APPDATA', 'DSH_PROVIDER_HUB_NO_BROWSER', 'GROK_BUILD_AGENT_COMMAND', 'GROK_HOME', 'COPILOT_HOME', 'CODEBUDDY_CONFIG_DIR']) {
  savedEnv.set(key, process.env[key])
}
const savedPath = process.env.PATH ?? process.env.Path
function setPath(value) {
  for (const key of Object.keys(process.env)) if (/^path$/i.test(key)) delete process.env[key]
  if (value !== undefined) process.env.PATH = value
}
let activeDisposers = []
function disposeAll() {
  for (const dispose of activeDisposers.splice(0).reverse()) {
    try { dispose() } catch {}
  }
}

function projectedProfile(provider) {
  return {
    name: `Projected ${provider}`,
    catalogId: provider,
    command: process.execPath,
    args: [PROXY_PATH, provider, '--acp'],
    env: { [USAGE_PROVIDER]: provider, DSH_PROVIDER_HUB_USAGE_REF: `${provider}_REF`, DSH_PROVIDER_HUB_USAGE_SPOOL: '/tmp/spool' },
    loginHint: `${provider} login`,
  }
}

function preservedAgents(provider) {
  return {
    grok: { name: 'Grok Build · Keep', catalogId: 'grok-build', runtime: 'grok', command: process.execPath, args: ['/keep/grok-acp-proxy.js', '--allow', 'x', 'agent'], env: { GROK_HOME: '/keep/grok' } },
    'grok-team': { name: 'Grok Team · Keep', catalogId: 'grok-build', runtime: 'grok', command: process.execPath, args: ['/keep/grok-acp-proxy.js'], env: { GROK_HOME: '/keep/team' } },
    'grok-backup': { name: 'Grok Backup · Keep', catalogId: 'grok-build', runtime: 'grok', command: process.execPath, args: ['/keep/grok-acp-proxy.js'], env: { GROK_HOME: '/keep/backup' } },
    'google-ai-plan': { name: 'Antigravity · Keep', catalogId: 'antigravity-acp', runtime: 'antigravity', command: process.execPath, args: ['/keep/agy-acp-proxy.js', 'agy'], env: { HOME: '/keep/google' } },
    'handwritten-acp': { name: 'Handwritten ACP', command: '/opt/my-acp/run', args: ['--stdio'], env: { MY_FLAG: '1' }, customField: { nested: true } },
    // Points at the external proxy but has no usage-provider marker: not a projected profile.
    'proxy-no-marker': { name: 'Proxy without marker', command: process.execPath, args: [PROXY_PATH, 'manual', '--acp'], env: { OTHER: '1' } },
  }
}

function baseConfig() {
  return {
    agents: {
      grok: preservedAgents().grok,
      'grok-team': preservedAgents()['grok-team'],
      'grok-backup': preservedAgents()['grok-backup'],
      'google-ai-plan': preservedAgents()['google-ai-plan'],
      'handwritten-acp': preservedAgents()['handwritten-acp'],
      'proxy-no-marker': preservedAgents()['proxy-no-marker'],
      codebuddy: projectedProfile('codebuddy'),
      'github-copilot': projectedProfile('github-copilot'),
      auggie: projectedProfile('auggie'),
    },
    aiApproval: true,
    createAgentSessionTool: true,
    handoffHistoryTool: false,
    highRiskAction: 'ask',
    someOtherSetting: { keep: 42 },
  }
}
const PRESERVED_KEYS = ['grok', 'grok-team', 'grok-backup', 'google-ai-plan', 'handwritten-acp', 'proxy-no-marker']
const ORPHAN_KEYS = ['codebuddy', 'github-copilot', 'auggie']

function makeEditor(initialConfig, id = 'include:dsh-acp-adapter') {
  const entry = { options: { id, config: structuredClone(initialConfig) } }
  const edits = []
  const editor = {
    entries() { return [entry] },
    async edit(target, change) {
      if (target !== entry) throw new Error('edit target is not the dsh-acp-adapter entry')
      const previous = target.options.config
      const next = change(previous, {})
      edits.push({ previous: structuredClone(previous), next: structuredClone(next) })
      entry.options.config = next
    },
  }
  return { entry, edits, editor }
}

function makeEditorChild(editor) {
  return {
    get(service) { return service === 'configEditor' ? editor : undefined },
    effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') activeDisposers.push(dispose); return () => {} },
    logger: { info() {}, warn() {}, error() {} },
  }
}

function makeConnectionChild(routes) {
  return {
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => { routes.delete(route.path) } } } },
    effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') activeDisposers.push(dispose); return () => {} },
    logger: { info() {}, warn() {}, error() {} },
  }
}

function makeOuterCtx(routes) {
  const calls = []
  const outer = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn, label) { const dispose = fn(); if (typeof dispose === 'function') activeDisposers.push(dispose); return () => {} },
    on() { return () => {} },
    // Deliberately no `configEditor` property and get('configEditor') === undefined.
    get(service) { calls.push(service); return undefined },
    inject(deps, callback) {
      if (!Array.isArray(deps)) return
      if (deps.includes('configEditor')) callback(outer.__editorChild)
      else if (deps.includes('connection')) callback(outer.__connectionChild)
    },
    subagents: { registerProvider() {} },
    __calls: calls,
  }
  return outer
}

function attachChildren(outer, editor) {
  const routes = new Map()
  const editorChild = makeEditorChild(editor)
  const connectionChild = makeConnectionChild(routes)
  outer.__editorChild = editorChild
  outer.__connectionChild = connectionChild
  return routes
}

const originalConfig = baseConfig()
const originalAgents = structuredClone(originalConfig.agents)

try {
  const home = join(ROOT, 'home')
  const emptyBin = join(ROOT, 'empty-bin')
  const localAppData = join(ROOT, 'localappdata')
  const appData = join(ROOT, 'appdata')
  for (const dir of [home, emptyBin, localAppData, appData]) mkdirSync(dir, { recursive: true })
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.LOCALAPPDATA = localAppData
  process.env.APPDATA = appData
  process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'
  delete process.env.GROK_BUILD_AGENT_COMMAND
  delete process.env.GROK_HOME
  delete process.env.COPILOT_HOME
  delete process.env.CODEBUDDY_CONFIG_DIR
  setPath(emptyBin)

  // ------------------------------------------------------------ 1. helper boundaries
  {
    const good = projectedProfile('codebuddy')
    check(isExternalAgentProjectedProfile(good) === true, 'projected profile with external-acp-proxy.js + usage provider marker returns true')
    check(isExternalAgentProjectedProfile({ ...good, args: ['C:\\plugin\\external-acp-proxy.js', 'codebuddy'] }) === true, 'Windows full proxy path returns true')
    check(isExternalAgentProjectedProfile({ ...good, args: ['/opt/dist/external-acp-proxy.js'] }) === true, 'POSIX full proxy path returns true')
    check(isExternalAgentProjectedProfile({ ...good, args: ['external-acp-proxy.js', 'codebuddy'] }) === true, 'bare external-acp-proxy.js args[0] returns true')
    check(isExternalAgentProjectedProfile({ ...good, args: ['/opt/plugin/EXTERNAL-ACP-PROXY.JS'] }) === true, 'proxy filename match is case-insensitive')

    check(isExternalAgentProjectedProfile(null) === false, 'null profile returns false')
    check(isExternalAgentProjectedProfile(undefined) === false, 'undefined profile returns false')
    check(isExternalAgentProjectedProfile([]) === false, 'array profile returns false')
    check(isExternalAgentProjectedProfile({}) === false, 'empty object profile returns false')
    check(isExternalAgentProjectedProfile({ ...good, args: undefined }) === false, 'missing args returns false')
    check(isExternalAgentProjectedProfile({ ...good, args: [] }) === false, 'empty args array returns false')
    check(isExternalAgentProjectedProfile({ ...good, args: [42] }) === false, 'non-string args[0] returns false')
    check(isExternalAgentProjectedProfile({ ...good, args: ['/opt/plugin/other-acp-proxy.js'] }) === false, 'other proxy script returns false')
    check(isExternalAgentProjectedProfile({ ...good, args: ['/opt/dist/external-acp-proxy.js.bak'] }) === false, 'proxy suffix with .bak returns false')
    check(isExternalAgentProjectedProfile({ ...good, args: ['/opt/plugin/mock-external-acp-proxy.js'] }) === false, 'mock-external-acp-proxy.js is not the external proxy')

    check(isExternalAgentProjectedProfile({ ...good, env: undefined }) === false, 'missing env returns false')
    check(isExternalAgentProjectedProfile({ ...good, env: {} }) === false, 'env without usage provider returns false')
    check(isExternalAgentProjectedProfile({ ...good, env: { [USAGE_PROVIDER]: '' } }) === false, 'empty usage provider string returns false')
    check(isExternalAgentProjectedProfile({ ...good, env: { [USAGE_PROVIDER]: '   ' } }) === false, 'whitespace usage provider string returns false')
    check(isExternalAgentProjectedProfile({ ...good, env: { [USAGE_PROVIDER]: null } }) === false, 'null usage provider returns false')
    check(isExternalAgentProjectedProfile({ ...good, env: { [USAGE_PROVIDER]: 12 } }) === false, 'non-string usage provider returns false')
    check(isExternalAgentProjectedProfile({ name: 'Hand ACP', command: 'node', args: ['/opt/hand-acp.js'], env: {} }) === false, 'normal handwritten ACP profile returns false')
    check(isExternalAgentProjectedProfile({ ...good, env: { OTHER: '1' } }) === false, 'proxy path without usage provider marker returns false')
  }

  // ----------------------------------- 2. pure cleanup with missing/empty store
  {
    const dsh = join(ROOT, 'pure-dsh')
    mkdirSync(dsh, { recursive: true })
    process.env.DSH_HOME = dsh
    const stateFile = join(dsh, 'provider-external-agents.json')
    rmSync(stateFile, { force: true })
    const missingStore = loadExternalAgentStore()
    eq(missingStore, defaultExternalAgentStore(), 'missing provider-external-agents.json loads default store')
    eq([missingStore.managedRouteKeys, missingStore.providers], [[], {}], 'missing store has no managedRouteKeys and no providers')
    const baseline = structuredClone(originalConfig)
    const builtMissing = buildExternalAgentsUpstreamConfig(originalConfig, missingStore, process.env, process.platform)
    eq(originalConfig, baseline, 'buildExternalAgentsUpstreamConfig does not mutate its input')
    eq(Object.keys(builtMissing.config.agents).sort(), [...PRESERVED_KEYS].sort(), 'missing-store build removes orphan codebuddy/github-copilot/auggie and keeps grok*/google-ai-plan/handwritten/proxy-no-marker')
    for (const key of ORPHAN_KEYS) check(!Object.hasOwn(builtMissing.config.agents, key), `missing-store build deletes orphan agents.${key}`)
    for (const key of PRESERVED_KEYS) eq(builtMissing.config.agents[key], originalAgents[key], `missing-store build preserves agents[${key}] verbatim`)
    eq(builtMissing.managedRouteKeys, [], 'missing-store build returns managedRouteKeys=[]')
    eq([builtMissing.config.aiApproval, builtMissing.config.createAgentSessionTool, builtMissing.config.handoffHistoryTool, builtMissing.config.highRiskAction, builtMissing.config.someOtherSetting], [true, true, true, 'ask', { keep: 42 }], 'build keeps user top-level ACP settings and sets handoffHistoryTool=true')

    writeFileSync(stateFile, JSON.stringify({ version: 1, providers: {}, managedRouteKeys: [] }), 'utf8')
    const emptyStore = loadExternalAgentStore()
    eq(emptyStore, defaultExternalAgentStore(), 'empty provider-external-agents.json loads default-shaped empty store')
    const builtEmpty = buildExternalAgentsUpstreamConfig(structuredClone(originalConfig), emptyStore, process.env, process.platform)
    eq(Object.keys(builtEmpty.config.agents).sort(), [...PRESERVED_KEYS].sort(), 'empty-store build removes external projected orphans while preserving protected/handwritten routes')
    for (const key of PRESERVED_KEYS) eq(builtEmpty.config.agents[key], originalAgents[key], `empty-store build preserves agents[${key}] verbatim`)
  }

  // --------------------------- 3. startup registerExternalAgents cleanup
  for (const seed of ['missing', 'empty']) {
    disposeAll()
    const dsh = join(ROOT, `startup-${seed}`)
    mkdirSync(dsh, { recursive: true })
    process.env.DSH_HOME = dsh
    const stateFile = join(dsh, 'provider-external-agents.json')
    if (seed === 'empty') writeFileSync(stateFile, JSON.stringify({ version: 1, providers: {}, managedRouteKeys: [] }), 'utf8')
    else rmSync(stateFile, { force: true })
    const { entry, edits, editor } = makeEditor(baseConfig())
    const outer = makeOuterCtx()
    attachChildren(outer, editor)
    check(!Object.hasOwn(outer, 'configEditor') && outer.get('configEditor') === undefined, `startup-${seed}: outer ctx has no configEditor and get() returns undefined`)
    registerExternalAgents(outer)
    const cleaned = await waitFor(() => Object.keys(entry.options.config.agents ?? {}).every((key) => !ORPHAN_KEYS.includes(key)), 3000, 30)
    check(cleaned, `startup-${seed}: registerExternalAgents startup projection removes orphan external profiles without managedRouteKeys`)
    check(edits.length >= 1, `startup-${seed}: startup cleanup edited dsh-acp-adapter via injected configEditor`, `edits=${edits.length}`)
    eq(Object.keys(entry.options.config.agents).sort(), [...PRESERVED_KEYS].sort(), `startup-${seed}: preserved grok*, google-ai-plan, handwritten and markerless proxy routes`)
    for (const key of PRESERVED_KEYS) eq(entry.options.config.agents[key], originalAgents[key], `startup-${seed}: startup preserves agents[${key}] verbatim`)
    if (edits.length >= 1) {
      const lastEdit = edits.at(-1)
      check(Object.hasOwn(lastEdit.next.agents, 'grok') && Object.hasOwn(lastEdit.next.agents, 'google-ai-plan'), `startup-${seed}: startup edit result still contains grok/google-ai-plan`)
    }
    disposeAll()
  }

  // ------------------- 4. blank environment: no editor.edit and no empty state file
  for (const [label, initial] of [
    ['empty-config', { agents: {} }],
    ['preserved-only-config', { agents: { grok: preservedAgents().grok, 'google-ai-plan': preservedAgents()['google-ai-plan'] }, aiApproval: true }],
  ]) {
    disposeAll()
    const dsh = join(ROOT, `blank-${label}`)
    mkdirSync(dsh, { recursive: true })
    process.env.DSH_HOME = dsh
    const stateFile = join(dsh, 'provider-external-agents.json')
    rmSync(stateFile, { force: true })
    const { edits, editor } = makeEditor(initial)
    const editorChild = makeEditorChild(editor)
    const result = await projectExternalAgentsAcp(editorChild, defaultExternalAgentStore())
    same(result, true, `blank-${label}: projectExternalAgentsAcp finds the injected configEditor and returns true`)
    same(edits.length, 0, `blank-${label}: projectExternalAgentsAcp calls editor.edit 0 times`)
    check(!existsSync(stateFile), `blank-${label}: projectExternalAgentsAcp does not create provider-external-agents.json`)
  }

  // ------- 5. external route removals with configEditor only on injected child
  for (const scenario of ['remove-account', 'remove-provider']) {
    disposeAll()
    const dsh = join(ROOT, `external-route-${scenario}`)
    mkdirSync(dsh, { recursive: true })
    process.env.DSH_HOME = dsh
    const providerId = scenario === 'remove-account' ? 'codebuddy' : 'kiro'
    const accountHome = join(dsh, 'provider-agent-auth', providerId, 'only')
    mkdirSync(accountHome, { recursive: true })
    writeFileSync(join(accountHome, 'marker.txt'), 'x')
    const initialConfig = baseConfig()
    initialConfig.agents[providerId] = projectedProfile(providerId)
    const { entry, edits, editor } = makeEditor(initialConfig)
    const outer = makeOuterCtx()
    const routes = attachChildren(outer, editor)
    check(!Object.hasOwn(outer, 'configEditor') && outer.get('configEditor') === undefined, `external ${scenario}: outer ctx has no configEditor and get() returns undefined`)
    writeFileSync(join(dsh, 'provider-external-agents.json'), JSON.stringify({
      version: 1,
      providers: { [providerId]: { enabled: true, command: '', active: 'only', accounts: [{ id: 'only', label: 'Only', home: accountHome }], dismissedHost: false, loadBalance: false } },
      managedRouteKeys: [providerId],
    }), 'utf8')
    registerExternalAgents(outer)
    const route = routes.get('/api/provider-external-agents')
    check(route !== undefined, `external ${scenario}: route registered`)
    const body = scenario === 'remove-account'
      ? { action: 'remove-account', provider: providerId, accountId: 'only' }
      : { action: 'remove-provider', provider: providerId }
    const response = await route.fetch(new Request('http://local/api/provider-external-agents', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    const result = await response.json()
    same(response.status, 200, `external ${scenario}: HTTP 200`)
    check(result.ok === true, `external ${scenario}: response ok=true`, JSON.stringify(result).slice(0, 300))
    check(edits.length >= 1, `external ${scenario}: route edited dsh-acp-adapter via injected child editor`, `edits=${edits.length}`)
    check(!Object.hasOwn(entry.options.config.agents, providerId), `external ${scenario}: removed agents.${providerId}`)
    for (const key of PRESERVED_KEYS) eq(entry.options.config.agents[key], originalAgents[key], `external ${scenario}: preserves agents[${key}] verbatim`)
    check(!existsSync(accountHome), `external ${scenario}: account home deleted when account/provider removed`)
    const savedStore = JSON.parse(readFileSync(join(dsh, 'provider-agents.json'), 'utf8'))
    if (scenario === 'remove-account') {
      eq(savedStore.providers[providerId].accounts, [], 'external remove-account: persisted store has accounts=[]')
      same(savedStore.providers[providerId].active, '', 'external remove-account: persisted active becomes empty')
      eq(savedStore.managedRouteKeys, [], 'external remove-account: persisted managedRouteKeys becomes []')
    } else {
      check(!Object.hasOwn(savedStore.providers, providerId), 'external remove-provider: persisted store no longer has provider entry')
      eq(savedStore.managedRouteKeys, [], 'external remove-provider: persisted managedRouteKeys becomes []')
    }
    disposeAll()
  }

  // --------------------------- 6. Google remove last account via injected child
  {
    disposeAll()
    const dsh = join(ROOT, 'google-dsh')
    mkdirSync(dsh, { recursive: true })
    process.env.DSH_HOME = dsh
    const accountDir = join(dsh, 'google-account-only')
    mkdirSync(accountDir, { recursive: true })
    writeFileSync(join(accountDir, 'marker.txt'), 'x')
    writeFileSync(join(dsh, 'provider-google-accounts.json'), JSON.stringify({
      version: 1,
      accounts: [{ id: 'g-only', dir: accountDir, source: 'isolated', email: 'g-only@example.test', alias: 'Only', label: 'Only', usageRef: 'GOOGLE_AI_PLAN_G_ONLY' }],
      active: 'g-only',
      dismissedHostEmails: [],
      loadBalance: false,
    }), 'utf8')
    const initialConfig = baseConfig()
    initialConfig.agents['google-ai-plan'] = preservedAgents()['google-ai-plan']
    const { entry, edits, editor } = makeEditor(initialConfig)
    const outer = makeOuterCtx()
    const routes = attachChildren(outer, editor)
    check(!Object.hasOwn(outer, 'configEditor') && outer.get('configEditor') === undefined, 'google: outer ctx has no configEditor and get() returns undefined')
    registerGoogleAgent(outer, { enabled: false, command: '', model: '' })
    const route = routes.get('/api/provider-google-accounts')
    check(route !== undefined, 'google: route registered')
    const response = await route.fetch(new Request('http://local/api/provider-google-accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'remove', id: 'g-only' }) }))
    const result = await response.json()
    same(response.status, 200, 'google remove: HTTP 200')
    check(result.ok === true, 'google remove: response ok=true', JSON.stringify(result).slice(0, 300))
    check(edits.length >= 1, 'google remove: route edited dsh-acp-adapter via injected child editor', `edits=${edits.length}`)
    check(!Object.hasOwn(entry.options.config.agents, 'google-ai-plan'), 'google remove: removed agents["google-ai-plan"] after last account deletion')
    for (const key of ['grok', 'grok-team', 'grok-backup', 'handwritten-acp']) eq(entry.options.config.agents[key], originalAgents[key], `google remove: preserves unrelated agents[${key}] verbatim`)
    check(!existsSync(accountDir), 'google remove: isolated account directory deleted')
    const savedUnified = JSON.parse(readFileSync(join(dsh, 'provider-agents.json'), 'utf8'))
    const savedStore = savedUnified.providers['google-ai-plan']
    eq(savedStore.accounts, [], 'google remove: persisted accounts=[]')
    same(savedStore.active, '', 'google remove: persisted active=""')
    disposeAll()
  }

  // ----------------------------- 7. Grok remove last account via injected child
  {
    disposeAll()
    const dsh = join(ROOT, 'grok-dsh')
    mkdirSync(dsh, { recursive: true })
    process.env.DSH_HOME = dsh
    const grokHome = join(dsh, 'grok-only-home')
    mkdirSync(grokHome, { recursive: true })
    writeFileSync(join(grokHome, 'auth.json'), '{"fixture":{"email":"grok-only@example.test"}}')
    writeFileSync(join(dsh, 'provider-agent-accounts.json'), JSON.stringify({
      version: 1,
      accounts: [{ id: 'grok-only', label: 'Grok Only', home: grokHome, active: true, usageRef: 'GROK_BUILD_OAUTH' }],
      loadBalance: false,
    }), 'utf8')
    const initialConfig = baseConfig()
    initialConfig.agents.grok = preservedAgents().grok
    initialConfig.agents['grok-team'] = preservedAgents()['grok-team']
    initialConfig.agents['grok-backup'] = preservedAgents()['grok-backup']
    const { entry, edits, editor } = makeEditor(initialConfig)
    const outer = makeOuterCtx()
    const routes = attachChildren(outer, editor)
    check(!Object.hasOwn(outer, 'configEditor') && outer.get('configEditor') === undefined, 'grok: outer ctx has no configEditor and get() returns undefined')
    applyGrokAgent(outer, { enabled: false, command: '' })
    const route = routes.get('/api/provider-agent-accounts')
    check(route !== undefined, 'grok: route registered')
    const response = await route.fetch(new Request('http://local/api/provider-agent-accounts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'remove', id: 'grok-only' }) }))
    const result = await response.json()
    same(response.status, 200, 'grok remove: HTTP 200')
    check(result.ok === true, 'grok remove: response ok=true', JSON.stringify(result).slice(0, 300))
    check(edits.length >= 1, 'grok remove: route edited dsh-acp-adapter via injected child editor', `edits=${edits.length}`)
    for (const key of ['grok', 'grok-team', 'grok-backup']) check(!Object.hasOwn(entry.options.config.agents, key), `grok remove: removed agents.${key} after last account deletion`)
    for (const key of ['google-ai-plan', 'handwritten-acp', 'proxy-no-marker', 'codebuddy']) eq(entry.options.config.agents[key], originalAgents[key], `grok remove: preserves unrelated agents[${key}] verbatim`)
    const savedUnified = JSON.parse(readFileSync(join(dsh, 'provider-agents.json'), 'utf8'))
    const savedStore = savedUnified.providers['grok-build']
    eq(savedStore?.accounts ?? [], [], 'grok remove: persisted accounts=[]')
    disposeAll()
  }
} catch (error) {
  failures.push(`unexpected exception: ${error?.stack ?? error}`)
  console.error(error?.stack ?? error)
} finally {
  disposeAll()
  for (const key of ['HOME', 'USERPROFILE', 'DSH_HOME', 'LOCALAPPDATA', 'APPDATA', 'DSH_PROVIDER_HUB_NO_BROWSER', 'GROK_BUILD_AGENT_COMMAND', 'GROK_HOME', 'COPILOT_HOME', 'CODEBUDDY_CONFIG_DIR']) {
    if (savedEnv.get(key) === undefined) delete process.env[key]
    else process.env[key] = savedEnv.get(key)
  }
  setPath(savedPath)
  try { if (existsSync(ROOT)) rmSync(ROOT, { recursive: true, force: true }) } catch {}
}

check(!existsSync(ROOT), 'temporary acp-route-cleanup root removed')
console.log(`\nacp route cleanup checks: ${passed}/${passed + failures.length} passed`)
for (const failure of failures) console.log(` - ${failure}`)
console.log(failures.length === 0 ? 'ACP ROUTE CLEANUP OK' : `ACP ROUTE CLEANUP FAILED (${failures.length})`)
process.exit(failures.length === 0 ? 0 : 1)
