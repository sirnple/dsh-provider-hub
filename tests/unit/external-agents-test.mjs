#!/usr/bin/env node
/**
 * Independent, repeatable regression suite for Provider Hub's external official
 * Agent Providers (final scope: 10 external Agent Providers, plus built-in
 * Grok Build and Antigravity / google-ai-plan = 12 Agent Providers):
 *   - dist/external-agents.js
 *   - dist/external-acp-proxy.js
 *   - dist/usage-spool.js
 *   - provider-catalog.json
 *
 * Run: node scratch/external-agents-test.mjs
 *
 * Every filesystem effect happens under one mkdtemp() directory in os.tmpdir().
 * Before any module function runs, DSH_HOME, HOME/USERPROFILE, APPDATA,
 * LOCALAPPDATA and the vendor isolation variables in process.env are redirected
 * into that temp directory, so os.homedir() and every store path stay inside
 * the sandbox. The temp tree is removed in finally.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as externalAgentsModule from '../../dist/external-agents.js'
import {
  EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_SPECS,
  FORBIDDEN_AGENT_PROVIDER_IDS,
  accountIsolationEnv,
  accountLoginHint,
  assertAllowedExternalAgent,
  buildInteractiveLoginCommand,
  buildExternalAgentsUpstreamConfig,
  defaultExternalAgentStore,
  deriveCustomAgentId,
  deriveCustomAgentName,
  externalAgentSpec,
  extractDeviceCodeFromText,
  extractPublicAcpIdentity,
  inspectExternalAccountAuth,
  listExternalAgentUsageProviders,
  loadExternalAgentStore,
  mutateExternalAgentStore,
  probeExternalAgentHandshake,
  resolveExternalAgentLaunch,
  routeKeyForExternalAccount,
  saveExternalAgentStore,
  snapshotExternalAgents,
  startExternalAcpLoginJob,
  startExternalLoginFlowJob,
  syncAllHostExternalAccounts,
  usageRefForExternalAccount,
} from '../../dist/external-agents.js'
import { openSystemBrowser } from '../../dist/browser-open.js'
import { acquireAccountLease } from '../../dist/account-leases.js'
import { buildUpstreamConfig } from '../../dist/agent-accounts.js'
import { projectGoogleAcp } from '../../dist/google-agent.js'
import { ensureExternalAccountHome } from '../../dist/lib/agents/external-store.js'
import {
  ACP_USAGE_PROVIDERS,
  EXTERNAL_ACP_USAGE_PROVIDERS,
  GROK_ACP_PROVIDER,
  USAGE_ENV,
  acpTokenUsage,
  createAcpUsageTracker,
  dispatchAcpUsageEvent,
  drainUsageEvents,
  grokTokenUsage,
  usageSpoolDir,
} from '../../dist/usage-spool.js'

const here = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const PROXY_PATH = here('../../dist/external-acp-proxy.js')
const CATALOG_PATH = here('../../provider-catalog.json')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let passed = 0
let failed = 0
const sections = []
const evidence = {}

function eq(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message)
  passed += 1
}
function same(actual, expected, message) {
  assert.strictEqual(actual, expected, message)
  passed += 1
}
function ok(value, message) {
  assert.ok(value, message)
  passed += 1
}
function notOk(value, message) {
  assert.ok(!value, message)
  passed += 1
}
function throws(fn, expected, message) {
  assert.throws(fn, expected, message)
  passed += 1
}
function includes(haystack, needle, message) {
  const text = String(haystack)
  assert.ok(
    text.includes(needle),
    message ?? `expected ${JSON.stringify(text.slice(0, 300))} to include ${JSON.stringify(needle)}`,
  )
  passed += 1
}
function excludes(haystack, needle, message) {
  const text = String(haystack)
  assert.ok(
    !text.includes(needle),
    message ?? `expected output not to contain ${JSON.stringify(needle)}; got ${JSON.stringify(text.slice(0, 300))}`,
  )
  passed += 1
}

async function runSection(name, fn) {
  const before = passed
  try {
    await fn()
  } catch (error) {
    failed += 1
    console.error(`FAIL  ${name} (after ${passed - before} assertions in this section)`)
    throw error
  }
  const count = passed - before
  sections.push({ name, count })
  console.log(`PASS  ${name} (${count} assertions)`)
}

// ---------------------------------------------------------------------------
// Temp sandbox + environment redirection
// ---------------------------------------------------------------------------
const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-external-agents-'))
const dirs = {
  dshHome: join(ROOT, 'dsh-home'),
  fakeUserHome: join(ROOT, 'user-home'),
  appData: join(ROOT, 'appdata'),
  localAppData: join(ROOT, 'localappdata'),
  xdgData: join(ROOT, 'xdg-data'),
  emptyBin: join(ROOT, 'empty-bin'),
  sandboxDefaults: join(ROOT, 'sandbox-defaults'),
}
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true })

const sandboxOverrides = {
  DSH_HOME: join(dirs.sandboxDefaults, 'dsh'),
  COPILOT_HOME: join(dirs.sandboxDefaults, 'copilot'),
  CODEBUDDY_CONFIG_DIR: join(dirs.sandboxDefaults, 'codebuddy'),
  KIRO_HOME: join(dirs.sandboxDefaults, 'kiro'),
  XDG_DATA_HOME: dirs.xdgData,
  HOME: dirs.fakeUserHome,
  USERPROFILE: dirs.fakeUserHome,
  APPDATA: dirs.appData,
  LOCALAPPDATA: dirs.localAppData,
}
for (const dir of Object.values(sandboxOverrides)) mkdirSync(dir, { recursive: true })
const originalEnv = new Map()
for (const [key, value] of Object.entries(sandboxOverrides)) {
  originalEnv.set(key, process.env[key])
  process.env[key] = value
}
originalEnv.set('DSH_PROVIDER_HUB_NO_BROWSER', process.env.DSH_PROVIDER_HUB_NO_BROWSER)
process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'
// Never inherit an outer ACP/usage hook's provider/ref/spool settings: usageSpoolDir()
// reads these from process.env, which must resolve inside the temp sandbox only.
const clearedUsageEnvKeys = [USAGE_ENV.provider, USAGE_ENV.ref, USAGE_ENV.spool]
for (const key of clearedUsageEnvKeys) {
  originalEnv.set(key, process.env[key])
  delete process.env[key]
}

/** Minimal, deterministic environment for CLI discovery: only temp dirs on PATH. */
function launchEnv(extra = {}) {
  return {
    PATH: dirs.emptyBin,
    LOCALAPPDATA: dirs.localAppData,
    APPDATA: dirs.appData,
    HOME: dirs.fakeUserHome,
    USERPROFILE: dirs.fakeUserHome,
    XDG_DATA_HOME: dirs.xdgData,
    ...extra,
  }
}

const EXPECTED_AGENT_IDS = [
  'github-copilot',
  'codebuddy',
  'kiro',
  'devin',
  'qoder',
  'auggie',
  'amp',
  'factory-droid',
  'junie',
  'muse-code',
]
const REMOVED_AGENT_IDS = ['codex', 'gemini-cli', 'cursor', 'qwen-code']
const FORBIDDEN_IDS = ['claude', 'claude-acp', 'claude-code', 'anthropic-claude']
const SYSTEM_ACCOUNT_LABEL = '系统登录'

function systemAccountFor(spec) {
  return {
    id: 'system',
    label: SYSTEM_ACCOUNT_LABEL,
    system: true,
    home: '',
    usageRef: usageRefForExternalAccount(spec.id, 'system'),
  }
}

async function main() {
  // =========================================================================
  // 1. Registry / catalog / usage provider alignment (10 + 2 = 12 agents)
  // =========================================================================
  await runSection('1. Registry, usage whitelist and provider-catalog.json alignment (10 external + 2 built-in)', async () => {
    same(EXTERNAL_AGENT_SPECS.length, 10, 'EXTERNAL_AGENT_SPECS must contain exactly 10 external providers')
    eq([...EXTERNAL_AGENT_IDS], EXPECTED_AGENT_IDS, 'EXTERNAL_AGENT_IDS must list the final 10 providers in order')
    eq(EXTERNAL_AGENT_SPECS.map((spec) => spec.id), EXPECTED_AGENT_IDS, 'EXTERNAL_AGENT_SPECS ids must match EXTERNAL_AGENT_IDS')
    same(new Set(EXTERNAL_AGENT_IDS).size, 10, 'provider ids must be unique')
    ok(Object.isFrozen(EXTERNAL_AGENT_SPECS), 'EXTERNAL_AGENT_SPECS frozen')
    ok(Object.isFrozen(EXTERNAL_AGENT_IDS), 'EXTERNAL_AGENT_IDS frozen')

    for (const spec of EXTERNAL_AGENT_SPECS) {
      ok(spec.name.length > 0, `${spec.id}: name`)
      ok(spec.catalogId.length > 0, `${spec.id}: catalogId`)
      ok(Array.isArray(spec.executables) && spec.executables.length > 0, `${spec.id}: executables`)
      ok(Array.isArray(spec.acpArgs), `${spec.id}: acpArgs`)
      ok(Array.isArray(spec.loginCli) && spec.loginCli.length > 0, `${spec.id}: loginCli`)
      ok(typeof spec.loginCommandText === 'string' && spec.loginCommandText.length > 0, `${spec.id}: loginCommandText`)
      ok(Array.isArray(spec.authMarkers) && spec.authMarkers.length > 0, `${spec.id}: authMarkers`)
      same(spec.isolation?.supportsIsolatedAccounts, true, `${spec.id}: supportsIsolatedAccounts`)
      ok(typeof spec.summary === 'string' && spec.summary.length > 0, `${spec.id}: summary`)
      ok(['acp-auth', 'cli-device', 'cli-browser', 'cli-interactive', 'cli-stdin-secret'].includes(spec.loginFlow?.strategy), `${spec.id}: valid loginFlow.strategy`)
      ok(typeof spec.loginFlow?.autoOpensBrowser === 'boolean', `${spec.id}: boolean loginFlow.autoOpensBrowser`)
      ok(Array.isArray(spec.loginFlow?.methods), `${spec.id}: loginFlow.methods array`)
      ok(Object.isFrozen(spec), `${spec.id}: spec frozen`)
    }

    // Key per-provider metadata in the final registry.
    const gh = externalAgentSpec('github-copilot')
    same(gh.name, 'GitHub Copilot')
    same(gh.catalogId, 'github-copilot-cli')
    same(gh.runtime, undefined, 'github-copilot has no isolated runtime override')
    eq([...gh.executables], ['copilot'])
    eq([...gh.acpArgs], ['--acp', '--stdio'])
    same(gh.npxPackage, '@github/copilot')
    eq([...gh.npxArgs], ['--acp', '--stdio'])
    eq([...gh.loginArgs], ['login', '--device-code'])
    same(gh.loginCommandText, 'copilot login --device-code')
    same(gh.isolation.envVar, 'COPILOT_HOME')
    eq([...gh.authMarkers], ['config.json', 'hosts.json', 'auth.json'])
    same(gh.identityKind, 'copilot')

    const cb = externalAgentSpec('codebuddy')
    same(cb.name, 'CodeBuddy / WorkBuddy Code')
    same(cb.catalogId, 'codebuddy-code')
    same(cb.runtime, 'codebuddy')
    eq([...cb.executables], ['codebuddy', 'codebuddy-code'])
    eq([...cb.acpArgs], ['--acp'])
    same(cb.npxPackage, '@tencent-ai/codebuddy-code')
    same(cb.loginCommandText, 'codebuddy')
    same(cb.isolation.envVar, 'CODEBUDDY_CONFIG_DIR')
    includes(cb.summary, 'WorkBuddy Code CLI 与 CodeBuddy 共用 codebuddy --acp 入口')

    const kiro = externalAgentSpec('kiro')
    same(kiro.name, 'Kiro CLI')
    eq([...kiro.executables], ['kiro-cli', 'kiro'])
    eq([...kiro.acpArgs], ['acp', '--agent-engine=v3'])
    same(kiro.npxPackage, undefined, 'kiro is binary-only (no npxPackage)')
    same(kiro.isolation.envVar, 'KIRO_HOME')

    const devin = externalAgentSpec('devin')
    same(devin.name, 'Devin CLI')
    same(devin.runtime, 'devin')
    same(devin.npxPackage, undefined, 'devin is binary-only (no npxPackage)')
    same(devin.isolation.mode, 'xdg-data')
    same(devin.isolation.envVar, 'XDG_DATA_HOME')
    same(devin.isolation.winEnvVar, 'APPDATA')
    same(devin.loginCommandText, 'devin auth login')

    const amp = externalAgentSpec('amp')
    same(amp.isolation.mode, 'home-full')
    same(amp.isolation.defaultSubdir, '.config/amp-acp')
    same(amp.isolation.supportsIsolatedAccounts, true)
    eq([...amp.loginCli], ['amp-acp'], 'amp login shares the managed amp-acp executable')
    eq([...amp.loginArgs], ['--setup'])
    same(amp.loginCommandText, 'amp-acp --setup')
    same(amp.loginFlow.strategy, 'cli-stdin-secret')
    same(amp.loginFlow.autoOpensBrowser, false)
    eq([...amp.loginFlow.args], ['--setup'])
    same(amp.loginFlow.authUrl, 'https://ampcode.com/settings')
    eq([...amp.loginFlow.methods], [])
    eq([...amp.authMarkers], [
      'AppData/Roaming/amp-acp/credentials.json',
      '.config/amp-acp/credentials.json',
      'amp-acp/credentials.json',
      'credentials.json',
      'secrets.json',
    ])
    includes(amp.summary, 'amp-acp --setup')
    includes(amp.summary, 'API Key')
    includes(amp.summary, '隔离')

    const junie = externalAgentSpec('junie')
    same(junie.loginFlow.strategy, 'acp-auth')
    same(junie.loginFlow.autoOpensBrowser, false)
    eq([...junie.loginFlow.args], [])
    eq([...junie.acpAuthMethods], [{ id: 'jetbrains-account', label: 'JetBrains 账号浏览器登录' }])
    eq([...junie.loginFlow.methods], [{
      id: 'jetbrains-account',
      label: 'JetBrains 账号浏览器登录',
      strategy: 'acp-auth',
      autoOpensBrowser: false,
    }])
    eq([...junie.authMarkers], ['.junie/.dsh-auth-ok', '.junie/auth.json', '.junie/config.json'])

    const qoder = externalAgentSpec('qoder')
    eq([...qoder.authMarkers], ['.qoder/.auth/user', '.qoder/auth.json', 'auth.json'])

    // EXTERNAL_ACP_USAGE_PROVIDERS <-> EXTERNAL_AGENT_IDS one-to-one, 10 external + 2 built-in = 12.
    same(EXTERNAL_ACP_USAGE_PROVIDERS.length, 10, 'EXTERNAL_ACP_USAGE_PROVIDERS length')
    same(new Set(EXTERNAL_ACP_USAGE_PROVIDERS).size, 10, 'EXTERNAL_ACP_USAGE_PROVIDERS unique')
    eq([...EXTERNAL_ACP_USAGE_PROVIDERS], [...EXTERNAL_AGENT_IDS], 'EXTERNAL_ACP_USAGE_PROVIDERS must match EXTERNAL_AGENT_IDS one-to-one')
    for (const id of EXPECTED_AGENT_IDS) {
      ok(EXTERNAL_ACP_USAGE_PROVIDERS.includes(id), `EXTERNAL_ACP_USAGE_PROVIDERS includes ${id}`)
      ok(ACP_USAGE_PROVIDERS.includes(id), `ACP_USAGE_PROVIDERS includes ${id}`)
    }
    same(GROK_ACP_PROVIDER, 'grok-build')
    eq(
      [...ACP_USAGE_PROVIDERS],
      ['google-ai-plan', GROK_ACP_PROVIDER, ...EXPECTED_AGENT_IDS],
      'ACP_USAGE_PROVIDERS = google-ai-plan + grok-build + 10 external providers',
    )
    same(ACP_USAGE_PROVIDERS.length, 12, 'ACP_USAGE_PROVIDERS length 12')
    same(new Set(ACP_USAGE_PROVIDERS).size, 12, 'ACP_USAGE_PROVIDERS unique')
    ok(Object.isFrozen(ACP_USAGE_PROVIDERS), 'ACP_USAGE_PROVIDERS frozen')
    same(USAGE_ENV.provider, 'DSH_PROVIDER_HUB_USAGE_PROVIDER')
    same(USAGE_ENV.ref, 'DSH_PROVIDER_HUB_USAGE_REF')
    same(USAGE_ENV.spool, 'DSH_PROVIDER_HUB_USAGE_SPOOL')

    // provider-catalog.json
    const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
    same(catalog.schema, 1, 'provider catalog schema')
    ok(Array.isArray(catalog.providers), 'catalog.providers array')
    const catalogIds = catalog.providers.map((provider) => provider.id)
    same(new Set(catalogIds).size, catalogIds.length, 'catalog provider ids unique')
    const agentEntries = catalog.providers.filter((provider) => provider.kind === 'agent')
    same(agentEntries.length, 12, 'catalog must contain exactly 12 kind="agent" entries (2 built-in + 10 external)')
    const agentCatalogIds = agentEntries.map((entry) => entry.id)
    same(new Set(agentCatalogIds).size, 12, 'catalog agent ids unique')
    const expectedCatalogAgentIds = ['grok-build', 'google-ai-plan', ...EXPECTED_AGENT_IDS]
    eq([...agentCatalogIds].sort(), [...expectedCatalogAgentIds].sort(), 'catalog agent ids = grok-build + google-ai-plan + 10 external providers')

    const googleEntry = agentEntries.find((entry) => entry.id === 'google-ai-plan')
    same(googleEntry.name, 'Antigravity', 'google-ai-plan catalog display name is Antigravity')
    same(googleEntry.runtime, 'agy-acp')
    const grokEntry = agentEntries.find((entry) => entry.id === 'grok-build')
    same(grokEntry.name, 'Grok Build')
    same(grokEntry.runtime, 'grok-acp')

    const codebuddyEntry = agentEntries.find((entry) => entry.id === 'codebuddy')
    same(codebuddyEntry.name, 'CodeBuddy / WorkBuddy Code')
    same(codebuddyEntry.catalogId, 'codebuddy-code')
    same(codebuddyEntry.runtime, 'codebuddy-acp')
    same(codebuddyEntry.login, 'official-cli')

    const ghEntry = agentEntries.find((entry) => entry.id === 'github-copilot')
    same(ghEntry.name, 'GitHub Copilot')
    same(ghEntry.catalogId, 'github-copilot-cli')
    same(ghEntry.runtime, 'copilot-acp')

    for (const spec of EXTERNAL_AGENT_SPECS) {
      const entry = agentEntries.find((item) => item.id === spec.id)
      ok(entry !== undefined, `catalog agent entry ${spec.id} exists`)
      same(entry.kind, 'agent', `${spec.id}: kind`)
      same(entry.catalogId, spec.catalogId, `${spec.id}: catalogId matches registry spec`)
      ok(typeof entry.runtime === 'string' && entry.runtime.length > 0, `${spec.id}: catalog runtime non-empty`)
      ok(typeof entry.name === 'string' && entry.name.length > 0, `${spec.id}: catalog name non-empty`)
      same(entry.login, 'official-cli', `${spec.id}: catalog login`)
    }

    // Removed providers never appear as providers or agent entries.
    for (const removed of REMOVED_AGENT_IDS) {
      notOk(catalogIds.includes(removed), `${removed} must not be a provider id in provider-catalog.json`)
      notOk(agentCatalogIds.includes(removed), `${removed} must not be an agent entry in provider-catalog.json`)
      notOk(agentEntries.some((entry) => entry.catalogId === removed || entry.runtime === removed), `${removed} must not be a catalogId/runtime of an agent entry`)
    }
  })

  // =========================================================================
  // 2. Permanent anti-Claude guard + removed 4 providers rejected
  // =========================================================================
  await runSection('2. Permanent anti-Claude guard and removed codex/gemini-cli/cursor/qwen-code rejection', async () => {
    const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
    eq([...FORBIDDEN_AGENT_PROVIDER_IDS], FORBIDDEN_IDS, 'FORBIDDEN_AGENT_PROVIDER_IDS exact list')
    ok(Object.isFrozen(FORBIDDEN_AGENT_PROVIDER_IDS), 'FORBIDDEN_AGENT_PROVIDER_IDS frozen')
    same('decodePublicJwtIdentity' in externalAgentsModule, false, 'removed decodePublicJwtIdentity export is gone')
    same('decodePublicJwtIdentity' in externalAgentsModule, false)

    const guardHome = join(ROOT, 'anti-claude-home')
    const guardEnv = { DSH_HOME: guardHome }

    for (const forbidden of FORBIDDEN_IDS) {
      notOk(EXTERNAL_AGENT_IDS.includes(forbidden), `${forbidden} not in EXTERNAL_AGENT_IDS`)
      notOk(EXTERNAL_AGENT_SPECS.some((spec) => spec.id === forbidden), `${forbidden} not in EXTERNAL_AGENT_SPECS`)
      notOk(EXTERNAL_ACP_USAGE_PROVIDERS.includes(forbidden), `${forbidden} not in EXTERNAL_ACP_USAGE_PROVIDERS`)
      notOk(ACP_USAGE_PROVIDERS.includes(forbidden), `${forbidden} not in ACP_USAGE_PROVIDERS`)
      notOk(catalog.providers.some((provider) => provider.id === forbidden), `${forbidden} not a catalog provider id`)
      notOk(catalog.providers.some((provider) => provider.catalogId === forbidden || provider.runtime === forbidden), `${forbidden} not a catalog catalogId/runtime`)
      same(externalAgentSpec(forbidden), undefined, `externalAgentSpec(${forbidden})`)
      same(externalAgentSpec(`  ${forbidden.toUpperCase()}  `), undefined, `externalAgentSpec(${forbidden.toUpperCase()}) with whitespace`)
      throws(() => assertAllowedExternalAgent(forbidden), /permanently unsupported/, `assertAllowedExternalAgent(${forbidden})`)
      throws(
        () => mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'enable', provider: forbidden }, guardEnv),
        /permanently unsupported/,
        `mutate enable ${forbidden}`,
      )
      throws(
        () => mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-account', provider: forbidden, label: 'x' }, guardEnv),
        /permanently unsupported/,
        `mutate add-account ${forbidden}`,
      )
    }
    same(externalAgentSpec('claude'), undefined)
    same(externalAgentSpec('claude-acp'), undefined)

    // Removed 4 providers: codex, gemini-cli, cursor, qwen-code.
    for (const removed of REMOVED_AGENT_IDS) {
      notOk(EXTERNAL_AGENT_IDS.includes(removed), `${removed} must not be in EXTERNAL_AGENT_IDS`)
      notOk(EXTERNAL_AGENT_SPECS.some((spec) => spec.id === removed), `${removed} must not be in EXTERNAL_AGENT_SPECS`)
      notOk(EXTERNAL_ACP_USAGE_PROVIDERS.includes(removed), `${removed} must not be in EXTERNAL_ACP_USAGE_PROVIDERS`)
      notOk(ACP_USAGE_PROVIDERS.includes(removed), `${removed} must not be in ACP_USAGE_PROVIDERS`)
      notOk(catalog.providers.some((provider) => provider.id === removed), `${removed} not a provider-catalog.json provider`)
      notOk(catalog.providers.some((provider) => provider.kind === 'agent' && provider.id === removed), `${removed} not a provider-catalog.json kind="agent" entry`)
      same(externalAgentSpec(removed), undefined, `externalAgentSpec(${removed})`)
      same(externalAgentSpec(` ${removed.toUpperCase()} `), undefined, `externalAgentSpec(${removed.toUpperCase()}) with whitespace`)
      throws(() => assertAllowedExternalAgent(removed), /未知外部 Agent 提供商/, `assertAllowedExternalAgent(${removed})`)
      throws(
        () => mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'enable', provider: removed }, guardEnv),
        /未知外部 Agent 提供商/,
        `mutate enable ${removed}`,
      )
      throws(
        () => mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-account', provider: removed, label: 'x' }, guardEnv),
        /未知外部 Agent 提供商/,
        `mutate add-account ${removed}`,
      )
    }
    same(assertAllowedExternalAgent('github-copilot').id, 'github-copilot', 'positive control: github-copilot allowed')
    same(assertAllowedExternalAgent('codebuddy').id, 'codebuddy', 'positive control: codebuddy allowed')
    throws(() => assertAllowedExternalAgent('definitely-not-real'), /未知外部 Agent 提供商/, 'unknown provider rejected')
    notOk(existsSync(guardHome), 'rejected mutations must not create state or directories')

    // Defense in depth: forged on-disk store cannot re-introduce forbidden/removed providers.
    const forgedHome = join(ROOT, 'forged-home')
    mkdirSync(forgedHome, { recursive: true })
    writeFileSync(
      join(forgedHome, 'provider-external-agents.json'),
      JSON.stringify({
        version: 1,
        providers: {
          claude: { enabled: true, command: 'claude', active: 'system', accounts: [{ id: 'system', system: true, home: '' }] },
          'claude-acp': { enabled: true, command: 'claude-acp', active: 'system', accounts: [{ id: 'system', system: true, home: '' }] },
          codex: { enabled: true, command: 'codex-acp', active: 'system', accounts: [{ id: 'system', system: true, home: '' }] },
          'gemini-cli': { enabled: true, command: 'gemini', active: 'system', accounts: [{ id: 'system', system: true, home: '' }] },
          cursor: { enabled: true, command: 'cursor-agent', active: 'system', accounts: [{ id: 'system', system: true, home: '' }] },
          'qwen-code': { enabled: true, command: 'qwen', active: 'system', accounts: [{ id: 'system', system: true, home: '' }] },
          'github-copilot': { enabled: true, command: '', active: 'system', accounts: [{ id: 'system', system: true, home: '' }] },
          codebuddy: { enabled: true, command: '', active: 'system', accounts: [{ id: 'system', system: true, home: '' }] },
        },
        managedRouteKeys: ['claude', 'claude-acp', 'claude-code', 'anthropic-claude', 'github-copilot', 'cursor'],
      }),
    )
    const sanitized = loadExternalAgentStore({ DSH_HOME: forgedHome })
    eq(Object.keys(sanitized.providers), ['github-copilot', 'codebuddy'], 'loadExternalAgentStore drops Claude and removed providers from disk')
    eq(sanitized.managedRouteKeys, ['github-copilot', 'cursor'], 'loadExternalAgentStore drops forbidden managedRouteKeys')
  })

  // =========================================================================
  // 3. CLI discovery and launch resolution (10 external providers)
  // =========================================================================
  await runSection('3. CLI discovery and resolveExternalAgentLaunch (10 providers)', async () => {
    const platform = process.platform
    const ghSpec = externalAgentSpec('github-copilot')
    const cbSpec = externalAgentSpec('codebuddy')

    // 3a. Custom absolute command (github-copilot keeps --acp --stdio args).
    const customDir = join(ROOT, 'custom-cli')
    mkdirSync(customDir, { recursive: true })
    const customExe = join(customDir, platform === 'win32' ? 'my-copilot-acp.exe' : 'my-copilot-acp')
    writeFileSync(customExe, 'fake custom copilot executable\n')
    eq(resolveExternalAgentLaunch(ghSpec, customExe, launchEnv(), platform), {
      command: customExe,
      args: ['--acp', '--stdio'],
      source: 'custom',
      cliPresent: true,
    })
    eq(
      resolveExternalAgentLaunch(ghSpec, `  ${customExe}  `, launchEnv(), platform),
      { command: customExe, args: ['--acp', '--stdio'], source: 'custom', cliPresent: true },
      'custom command is trimmed',
    )
    const missingCustom = join(customDir, 'not-installed-copilot.exe')
    eq(resolveExternalAgentLaunch(ghSpec, missingCustom, launchEnv(), platform), {
      command: missingCustom,
      args: ['--acp', '--stdio'],
      source: 'custom',
      cliPresent: false,
    })
    eq(resolveExternalAgentLaunch(cbSpec, customExe, launchEnv(), platform), {
      command: customExe,
      args: ['--acp'],
      source: 'custom',
      cliPresent: true,
    })

    // Bare custom command resolved through temp PATH.
    const binCustom = join(ROOT, 'bin-custom')
    mkdirSync(binCustom, { recursive: true })
    const bareName = platform === 'win32' ? 'my-own-copilot.exe' : 'my-own-copilot'
    writeFileSync(join(binCustom, bareName), 'fake bare custom executable\n')
    eq(resolveExternalAgentLaunch(ghSpec, 'my-own-copilot', launchEnv({ PATH: binCustom }), platform), {
      command: 'my-own-copilot',
      args: ['--acp', '--stdio'],
      source: 'custom',
      cliPresent: true,
    })
    eq(resolveExternalAgentLaunch(ghSpec, 'absent-copilot-cli', launchEnv({ PATH: binCustom }), platform), {
      command: 'absent-copilot-cli',
      args: ['--acp', '--stdio'],
      source: 'custom',
      cliPresent: false,
    })

    // 3b. Direct binary discovery on a temp PATH directory for all 10 providers.
    const directBin = join(ROOT, 'bin-direct')
    mkdirSync(directBin, { recursive: true })
    const exeSuffix = platform === 'win32' ? '.exe' : ''
    for (const spec of EXTERNAL_AGENT_SPECS) {
      const file = join(directBin, `${spec.executables[0]}${exeSuffix}`)
      writeFileSync(file, 'fake direct executable\n')
      eq(
        resolveExternalAgentLaunch(spec, '', launchEnv({ PATH: directBin }), platform),
        { command: file, args: [...spec.acpArgs], source: 'binary', cliPresent: true },
        `direct binary discovery for ${spec.id}`,
      )
    }
    same(resolveExternalAgentLaunch(externalAgentSpec('github-copilot'), '', launchEnv({ PATH: directBin }), platform).command, join(directBin, `copilot${exeSuffix}`))
    same(resolveExternalAgentLaunch(externalAgentSpec('codebuddy'), '', launchEnv({ PATH: directBin }), platform).command, join(directBin, `codebuddy${exeSuffix}`))

    // Secondary executable names.
    const altBin = join(ROOT, 'bin-alt')
    mkdirSync(altBin, { recursive: true })
    const altCases = [
      { id: 'kiro', name: 'kiro' },
      { id: 'codebuddy', name: 'codebuddy-code' },
      { id: 'qoder', name: 'qoderclicn' },
      { id: 'muse-code', name: 'muse-code' },
    ]
    for (const alt of altCases) {
      const file = join(altBin, `${alt.name}${exeSuffix}`)
      writeFileSync(file, 'fake alternate executable\n')
      const spec = externalAgentSpec(alt.id)
      eq(
        resolveExternalAgentLaunch(spec, '', launchEnv({ PATH: altBin }), platform),
        { command: file, args: [...spec.acpArgs], source: 'binary', cliPresent: true },
        `${alt.id} secondary executable ${alt.name}`,
      )
    }

    // 3c. npx fallback when no direct binary exists (with npxPackage providers).
    const npxProviders = EXTERNAL_AGENT_SPECS.filter((spec) => typeof spec.npxPackage === 'string' && spec.npxPackage.length > 0)
    eq(
      npxProviders.map((spec) => spec.id),
      ['github-copilot', 'codebuddy', 'qoder', 'auggie', 'factory-droid'],
      'providers carrying an npxPackage',
    )
    const defaultNpxCommand = platform === 'win32' ? 'npx.cmd' : 'npx'
    // POSIX discovery also searches fixed system dirs (/opt/homebrew/bin,
    // /usr/local/bin); some runners ship /usr/local/bin/npx.
    const hostSystemNpx = platform === 'win32' ? undefined : ['/opt/homebrew/bin/npx', '/usr/local/bin/npx'].find((candidate) => existsSync(candidate))
    for (const spec of npxProviders) {
      const launch = resolveExternalAgentLaunch(spec, '', launchEnv(), platform)
      same(launch.source, 'npx', `${spec.id}: npx fallback source`)
      if (hostSystemNpx === undefined) {
        same(launch.cliPresent, false, `${spec.id}: cliPresent false when npx is not on temp PATH`)
        same(launch.command, defaultNpxCommand, `${spec.id}: npx command name when npx is absent`)
      } else {
        same(launch.cliPresent, true, `${spec.id}: fixed POSIX system dir npx is discovered when temp PATH has none`)
        same(launch.command, hostSystemNpx, `${spec.id}: fixed POSIX system dir npx path`)
      }
      eq(launch.args, ['-y', spec.npxPackage, ...spec.npxArgs], `${spec.id}: npx args`)
    }
    // The absent-npx fallback branch stays strictly verified on every host:
    // win32 searches only the isolated temp LOCALAPPDATA/APPDATA/HOME, never
    // the POSIX system dirs.
    for (const spec of npxProviders) {
      eq(
        resolveExternalAgentLaunch(spec, '', launchEnv({ DSH_HOME: dirs.dshHome }), 'win32'),
        { command: 'npx.cmd', args: ['-y', spec.npxPackage, ...spec.npxArgs], source: 'npx', cliPresent: false },
        `${spec.id}: win32 with isolated temp dirs reports npx absent`,
      )
    }
    eq(resolveExternalAgentLaunch(ghSpec, '', launchEnv(), platform).args, ['-y', '@github/copilot', '--acp', '--stdio'])
    eq(resolveExternalAgentLaunch(cbSpec, '', launchEnv(), platform).args, ['-y', '@tencent-ai/codebuddy-code', '--acp'])
    eq(resolveExternalAgentLaunch(externalAgentSpec('qoder'), '', launchEnv(), platform).args, ['-y', '@qoder-ai/qodercli', '--acp'])
    eq(resolveExternalAgentLaunch(externalAgentSpec('auggie'), '', launchEnv(), platform).args, ['-y', '@augmentcode/auggie', '--acp'])
    eq(resolveExternalAgentLaunch(externalAgentSpec('factory-droid'), '', launchEnv(), platform).args, ['-y', 'droid', 'exec', '--output-format', 'acp-daemon'])

    // npx present on PATH -> cliPresent true with the resolved npx path.
    const binNpx = join(ROOT, 'bin-npx')
    mkdirSync(binNpx, { recursive: true })
    const npxFile = join(binNpx, `npx${exeSuffix}`)
    writeFileSync(npxFile, 'fake npx executable\n')
    for (const spec of npxProviders) {
      eq(
        resolveExternalAgentLaunch(spec, '', launchEnv({ PATH: binNpx }), platform),
        { command: npxFile, args: ['-y', spec.npxPackage, ...spec.npxArgs], source: 'npx', cliPresent: true },
        `${spec.id}: npx found on temp PATH`,
      )
    }

    // 3d. Binary-only providers without npxPackage -> missing (kiro is the named case).
    const missingProviders = EXTERNAL_AGENT_SPECS.filter((spec) => !(typeof spec.npxPackage === 'string' && spec.npxPackage.length > 0))
    eq(
      missingProviders.map((spec) => spec.id),
      ['kiro', 'devin', 'amp', 'junie', 'muse-code'],
      'binary-only providers without npxPackage',
    )
    for (const spec of missingProviders) {
      const expectedCommand = platform === 'win32' ? `${spec.executables[0]}.exe` : spec.executables[0]
      eq(
        resolveExternalAgentLaunch(spec, '', launchEnv(), platform),
        { command: expectedCommand, args: [...spec.acpArgs], source: 'missing', cliPresent: false },
        `${spec.id}: missing launch`,
      )
    }
    eq(resolveExternalAgentLaunch(externalAgentSpec('kiro'), '', launchEnv(), platform), {
      command: platform === 'win32' ? 'kiro-cli.exe' : 'kiro-cli',
      args: ['acp', '--agent-engine=v3'],
      source: 'missing',
      cliPresent: false,
    })
    same(resolveExternalAgentLaunch(externalAgentSpec('devin'), '', launchEnv(), platform).command, platform === 'win32' ? 'devin.exe' : 'devin')
    same(resolveExternalAgentLaunch(externalAgentSpec('amp'), '', launchEnv(), platform).command, platform === 'win32' ? 'amp-acp.exe' : 'amp-acp')
    same(resolveExternalAgentLaunch(externalAgentSpec('junie'), '', launchEnv(), platform).command, platform === 'win32' ? 'junie.exe' : 'junie')
    same(resolveExternalAgentLaunch(externalAgentSpec('muse-code'), '', launchEnv(), platform).command, platform === 'win32' ? 'muse.exe' : 'muse')

    evidence.cli = { direct: EXTERNAL_AGENT_SPECS.length, npxFallback: npxProviders.length, missing: missingProviders.length }
  })

  // =========================================================================
  // 4. Isolation environment and login hints (10 providers)
  // =========================================================================
  await runSection('4. accountIsolationEnv and accountLoginHint (10 providers)', async () => {
    const homeOnly = (home) => ({ HOME: home, USERPROFILE: home })
    const junieHome = (home) => ({ HOME: home, USERPROFILE: home, JAVA_TOOL_OPTIONS: `-Duser.home=${home}` })
    const homeXdgConfig = (home) => ({ HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config') })
    const homeFull = (home, platform) => ({
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_CACHE_HOME: join(home, '.cache'),
      ...(platform === 'win32'
        ? { APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local') }
        : {}),
    })
    const expectations = {
      'github-copilot': (home) => ({ COPILOT_HOME: home }),
      codebuddy: (home, platform) => ({
        CODEBUDDY_CONFIG_DIR: home,
        HOME: home,
        USERPROFILE: home,
        ...(platform === 'win32'
          ? { LOCALAPPDATA: join(home, 'AppData', 'Local'), APPDATA: join(home, 'AppData', 'Roaming') }
          : {}),
      }),
      kiro: (home) => ({ KIRO_HOME: home }),
      devin: (home, platform) => (platform === 'win32' ? { XDG_DATA_HOME: home, APPDATA: home } : { XDG_DATA_HOME: home }),
      amp: homeFull,
      qoder: homeOnly,
      auggie: homeOnly,
      'factory-droid': (home) => ({ HOME: home, USERPROFILE: home, FACTORY_DISABLE_KEYRING: '1' }),
      junie: junieHome,
      'muse-code': homeXdgConfig,
    }
    eq(Object.keys(expectations).sort(), [...EXTERNAL_AGENT_IDS].sort(), 'isolation expectations cover exactly the 10 providers')

    for (const spec of EXTERNAL_AGENT_SPECS) {
      const home = join(ROOT, 'isolation', spec.id, 'work')
      const account = { id: 'work', label: 'Work', system: false, home }
      for (const platform of ['win32', 'linux', 'darwin']) {
        eq(accountIsolationEnv(spec, account, platform), expectations[spec.id](home, platform), `${spec.id} isolated env on ${platform}`)
      }
      eq(accountIsolationEnv(spec, { id: 'system', system: true, home }, 'win32'), {}, `${spec.id} system account env on win32`)
      eq(accountIsolationEnv(spec, { id: 'system', system: true, home }, 'linux'), {}, `${spec.id} system account env on linux`)
      eq(accountIsolationEnv(spec, { id: 'work', system: false, home: '' }, 'win32'), {}, `${spec.id} empty home -> {}`)
      eq(accountIsolationEnv(spec, undefined, 'win32'), {}, `${spec.id} undefined account -> {}`)
    }

    // Explicit named cases.
    eq(accountIsolationEnv(externalAgentSpec('github-copilot'), { system: false, home: 'C:\\copilot-home' }, 'win32'), { COPILOT_HOME: 'C:\\copilot-home' })
    eq(accountIsolationEnv(externalAgentSpec('codebuddy'), { system: false, home: 'C:\\codebuddy-home' }, 'win32'), {
      CODEBUDDY_CONFIG_DIR: 'C:\\codebuddy-home',
      HOME: 'C:\\codebuddy-home',
      USERPROFILE: 'C:\\codebuddy-home',
      // accountIsolationEnv joins with the host path flavour, so the expected
      // values follow join() too: backslashes on Windows, mixed on POSIX CI.
      LOCALAPPDATA: join('C:\\codebuddy-home', 'AppData', 'Local'),
      APPDATA: join('C:\\codebuddy-home', 'AppData', 'Roaming'),
    })
    eq(accountIsolationEnv(externalAgentSpec('kiro'), { system: false, home: 'C:\\kiro-home' }, 'win32'), { KIRO_HOME: 'C:\\kiro-home' })
    eq(accountIsolationEnv(externalAgentSpec('devin'), { system: false, home: 'C:\\devin-home' }, 'win32'), { XDG_DATA_HOME: 'C:\\devin-home', APPDATA: 'C:\\devin-home' })
    eq(accountIsolationEnv(externalAgentSpec('devin'), { system: false, home: '/devin-home' }, 'linux'), { XDG_DATA_HOME: '/devin-home' })
    eq(accountIsolationEnv(externalAgentSpec('amp'), { system: false, home: 'C:\\amp-home' }, 'win32'), {
      HOME: 'C:\\amp-home',
      USERPROFILE: 'C:\\amp-home',
      XDG_CONFIG_HOME: join('C:\\amp-home', '.config'),
      XDG_DATA_HOME: join('C:\\amp-home', '.local', 'share'),
      XDG_CACHE_HOME: join('C:\\amp-home', '.cache'),
      APPDATA: join('C:\\amp-home', 'AppData', 'Roaming'),
      LOCALAPPDATA: join('C:\\amp-home', 'AppData', 'Local'),
    })
    eq(accountIsolationEnv(externalAgentSpec('amp'), { system: false, home: '/amp-home' }, 'linux'), {
      HOME: '/amp-home',
      USERPROFILE: '/amp-home',
      XDG_CONFIG_HOME: join('/amp-home', '.config'),
      XDG_DATA_HOME: join('/amp-home', '.local', 'share'),
      XDG_CACHE_HOME: join('/amp-home', '.cache'),
    })
    eq(accountIsolationEnv(externalAgentSpec('qoder'), { system: false, home: '/qoder-home' }, 'win32'), { HOME: '/qoder-home', USERPROFILE: '/qoder-home' })
    eq(accountIsolationEnv(externalAgentSpec('auggie'), { system: false, home: '/auggie-home' }, 'linux'), { HOME: '/auggie-home', USERPROFILE: '/auggie-home' })
    eq(accountIsolationEnv(externalAgentSpec('factory-droid'), { system: false, home: '/droid-home' }, 'linux'), { HOME: '/droid-home', USERPROFILE: '/droid-home', FACTORY_DISABLE_KEYRING: '1' })
    eq(accountIsolationEnv(externalAgentSpec('junie'), { system: false, home: '/junie-home' }, 'linux'), { HOME: '/junie-home', USERPROFILE: '/junie-home', JAVA_TOOL_OPTIONS: '-Duser.home=/junie-home' })
    eq(accountIsolationEnv(externalAgentSpec('junie'), { system: false, home: '/junie-home' }, 'win32'), { HOME: '/junie-home', USERPROFILE: '/junie-home', JAVA_TOOL_OPTIONS: '-Duser.home=/junie-home' })
    eq(accountIsolationEnv(externalAgentSpec('junie'), { system: false, home: '/junie-home' }, 'darwin'), { HOME: '/junie-home', USERPROFILE: '/junie-home', JAVA_TOOL_OPTIONS: '-Duser.home=/junie-home' })
    notOk('JAVA_TOOL_OPTIONS' in accountIsolationEnv(externalAgentSpec('junie'), { system: false, home: '/we"ird\\nname' }, 'win32'), 'junie omits JAVA_TOOL_OPTIONS when home contains a double quote')
    notOk('JAVA_TOOL_OPTIONS' in accountIsolationEnv(externalAgentSpec('junie'), { system: false, home: '/line\nbreak' }, 'linux'), 'junie omits JAVA_TOOL_OPTIONS when home contains a newline')
    notOk('JAVA_TOOL_OPTIONS' in accountIsolationEnv(externalAgentSpec('auggie'), { system: false, home: '/auggie-home' }, 'win32'), 'other home-isolated providers do not get JAVA_TOOL_OPTIONS')
    eq(accountIsolationEnv(externalAgentSpec('muse-code'), { system: false, home: '/muse-home' }, 'linux'), { HOME: '/muse-home', USERPROFILE: '/muse-home', XDG_CONFIG_HOME: join('/muse-home', '.config') })

    // Login hints: exact win32 (`set "K=V" && ...`) and POSIX (`K="V" ...`) formats.
    const systemAccount = { id: 'system', label: SYSTEM_ACCOUNT_LABEL, system: true, home: '' }
    for (const spec of EXTERNAL_AGENT_SPECS) {
      const base = spec.loginCommandText
      same(accountLoginHint(spec, systemAccount, 'win32'), base, `${spec.id}: system login hint win32 is bare login command`)
      same(accountLoginHint(spec, systemAccount, 'linux'), base, `${spec.id}: system login hint POSIX is bare login command`)
      same(accountLoginHint(spec, { system: false, home: '' }, 'linux'), base, `${spec.id}: account without home -> bare login command`)

      const isolated = { id: 'work', label: 'Work', system: false, home: '' }
      const posixHome = `/home/dev/.dsh/provider-agent-auth/${spec.id}/work`
      const winHome = `C:\\Users\\dev\\.dsh\\provider-agent-auth\\${spec.id}\\work`
      const posixEnv = accountIsolationEnv(spec, { ...isolated, home: posixHome }, 'linux')
      const winEnv = accountIsolationEnv(spec, { ...isolated, home: winHome }, 'win32')
      const posixHint = accountLoginHint(spec, { ...isolated, home: posixHome }, 'linux')
      const winHint = accountLoginHint(spec, { ...isolated, home: winHome }, 'win32')
      const expectedPosix = `${Object.entries(posixEnv).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' ')} ${base}`
      const expectedWin = `${Object.entries(winEnv).map(([key, value]) => `set "${key}=${value}"`).join(' && ')} && ${base}`
      same(posixHint, expectedPosix, `${spec.id}: POSIX login hint format`)
      same(winHint, expectedWin, `${spec.id}: Windows login hint format`)
    }

    // Hard-coded format examples.
    same(
      accountLoginHint(externalAgentSpec('github-copilot'), { system: false, home: 'C:\\Users\\dev\\copilot' }, 'win32'),
      'set "COPILOT_HOME=C:\\Users\\dev\\copilot" && copilot login --device-code',
    )
    same(
      accountLoginHint(externalAgentSpec('github-copilot'), { system: false, home: '/home/dev/copilot' }, 'linux'),
      'COPILOT_HOME="/home/dev/copilot" copilot login --device-code',
    )
    same(
      accountLoginHint(externalAgentSpec('codebuddy'), { system: false, home: 'C:\\Users\\dev\\codebuddy' }, 'win32'),
      `set "CODEBUDDY_CONFIG_DIR=C:\\Users\\dev\\codebuddy" && set "HOME=C:\\Users\\dev\\codebuddy" && set "USERPROFILE=C:\\Users\\dev\\codebuddy" && set "LOCALAPPDATA=${join('C:\\Users\\dev\\codebuddy', 'AppData', 'Local')}" && set "APPDATA=${join('C:\\Users\\dev\\codebuddy', 'AppData', 'Roaming')}" && codebuddy`,
    )
    same(
      accountLoginHint(externalAgentSpec('codebuddy'), { system: false, home: '/home/dev/codebuddy' }, 'linux'),
      'CODEBUDDY_CONFIG_DIR="/home/dev/codebuddy" HOME="/home/dev/codebuddy" USERPROFILE="/home/dev/codebuddy" codebuddy',
    )
    same(
      accountLoginHint(externalAgentSpec('kiro'), { system: false, home: 'C:\\Users\\dev\\kiro' }, 'win32'),
      'set "KIRO_HOME=C:\\Users\\dev\\kiro" && kiro-cli login',
    )
    same(
      accountLoginHint(externalAgentSpec('kiro'), { system: false, home: '/home/dev/kiro' }, 'linux'),
      'KIRO_HOME="/home/dev/kiro" kiro-cli login',
    )
    same(
      accountLoginHint(externalAgentSpec('devin'), { system: false, home: 'C:\\Users\\dev\\devin' }, 'win32'),
      'set "XDG_DATA_HOME=C:\\Users\\dev\\devin" && set "APPDATA=C:\\Users\\dev\\devin" && devin auth login',
    )
    same(
      accountLoginHint(externalAgentSpec('devin'), { system: false, home: '/home/dev/devin' }, 'linux'),
      'XDG_DATA_HOME="/home/dev/devin" devin auth login',
    )
    same(
      accountLoginHint(externalAgentSpec('amp'), { system: false, home: '/home/dev/amp' }, 'linux'),
      `HOME="/home/dev/amp" USERPROFILE="/home/dev/amp" XDG_CONFIG_HOME=${JSON.stringify(join('/home/dev/amp', '.config'))} XDG_DATA_HOME=${JSON.stringify(join('/home/dev/amp', '.local', 'share'))} XDG_CACHE_HOME=${JSON.stringify(join('/home/dev/amp', '.cache'))} amp-acp --setup`,
    )
    same(
      accountLoginHint(externalAgentSpec('qoder'), { system: false, home: 'C:\\Users\\dev\\qoder' }, 'win32'),
      'set "HOME=C:\\Users\\dev\\qoder" && set "USERPROFILE=C:\\Users\\dev\\qoder" && qodercli login',
    )
    same(
      accountLoginHint(externalAgentSpec('auggie'), { system: false, home: '/home/dev/auggie' }, 'linux'),
      'HOME="/home/dev/auggie" USERPROFILE="/home/dev/auggie" auggie auth login --headless',
    )
    same(
      accountLoginHint(externalAgentSpec('junie'), { system: false, home: '/home/dev/junie' }, 'linux'),
      'HOME="/home/dev/junie" USERPROFILE="/home/dev/junie" JAVA_TOOL_OPTIONS="-Duser.home=/home/dev/junie" junie',
    )
    same(
      accountLoginHint(externalAgentSpec('factory-droid'), { system: false, home: '/home/dev/droid' }, 'linux'),
      'HOME="/home/dev/droid" USERPROFILE="/home/dev/droid" FACTORY_DISABLE_KEYRING="1" droid',
    )
    same(
      accountLoginHint(externalAgentSpec('muse-code'), { system: false, home: '/home/dev/muse' }, 'linux'),
      `HOME="/home/dev/muse" USERPROFILE="/home/dev/muse" XDG_CONFIG_HOME=${JSON.stringify(join('/home/dev/muse', '.config'))} muse login`,
    )
  })

  // =========================================================================
  // 5. Non-sensitive public identity reads (github-copilot config.json only)
  // =========================================================================
  await runSection('5. inspectExternalAccountAuth public Copilot username without leaking secrets', async () => {
    const copilotSpec = externalAgentSpec('github-copilot')
    const identityRoot = join(ROOT, 'identities')

    // 5a. last_logged_in_user.login + secrets in the same config.json.
    const copilotHome = join(identityRoot, 'copilot')
    mkdirSync(copilotHome, { recursive: true })
    writeFileSync(
      join(copilotHome, 'config.json'),
      JSON.stringify({
        last_logged_in_user: { login: 'octocat', host: 'https://github.com' },
        copilot_tokens: { secret: 'copilot-secret-must-not-leak' },
        access_token: 'copilot-access-secret-must-not-leak',
      }),
    )
    const copilotResult = inspectExternalAccountAuth(copilotSpec, { id: 'work', label: 'Work', system: false, home: copilotHome }, launchEnv(), process.platform)
    eq(copilotResult, { authPresent: true, publicLabel: 'octocat', identityKey: 'copilot:octocat' })
    eq(Object.keys(copilotResult).sort(), ['authPresent', 'identityKey', 'publicLabel'])
    notOk('email' in copilotResult, 'Copilot returns no email field')
    notOk('token' in copilotResult && 'access_token' in copilotResult, 'no token fields returned')
    excludes(JSON.stringify(copilotResult), 'copilot-secret-must-not-leak')
    excludes(JSON.stringify(copilotResult), 'copilot-access-secret-must-not-leak')

    // 5b. logged_in_users[0].login fallback with trimming.
    const copilotLegacyHome = join(identityRoot, 'copilot-legacy')
    mkdirSync(copilotLegacyHome, { recursive: true })
    writeFileSync(join(copilotLegacyHome, 'config.json'), JSON.stringify({ logged_in_users: [{ login: '  hubot  ' }], refresh_token: 'refresh-secret-must-not-leak' }))
    const legacyResult = inspectExternalAccountAuth(copilotSpec, { id: 'legacy', system: false, home: copilotLegacyHome }, launchEnv(), process.platform)
    eq(legacyResult, { authPresent: true, publicLabel: 'hubot', identityKey: 'copilot:hubot' })
    excludes(JSON.stringify(legacyResult), 'refresh-secret-must-not-leak')

    const trimmedHome = join(identityRoot, 'copilot-trimmed')
    mkdirSync(trimmedHome, { recursive: true })
    writeFileSync(join(trimmedHome, 'config.json'), JSON.stringify({ last_logged_in_user: { login: '  octocat  ' } }))
    eq(inspectExternalAccountAuth(copilotSpec, { id: 'trim', system: false, home: trimmedHome }, launchEnv(), process.platform), { authPresent: true, publicLabel: 'octocat', identityKey: 'copilot:octocat' })

    // 5c. Absent / zero-byte / non-identity markers for the 10-provider auth markers.
    const emptyHome = join(identityRoot, 'empty')
    mkdirSync(emptyHome, { recursive: true })
    for (const spec of EXTERNAL_AGENT_SPECS) {
      eq(
        inspectExternalAccountAuth(spec, { id: 'work', system: false, home: emptyHome }, launchEnv(), process.platform),
        { authPresent: false },
        `${spec.id}: empty directory has no auth`,
      )
    }
    const zeroByteHome = join(identityRoot, 'zero-byte')
    mkdirSync(zeroByteHome, { recursive: true })
    writeFileSync(join(zeroByteHome, 'config.json'), '')
    eq(inspectExternalAccountAuth(copilotSpec, { id: 'zero', system: false, home: zeroByteHome }, launchEnv(), process.platform), { authPresent: false })

    const copilotHostsOnly = join(identityRoot, 'copilot-hosts-only')
    mkdirSync(copilotHostsOnly, { recursive: true })
    writeFileSync(join(copilotHostsOnly, 'hosts.json'), JSON.stringify({ github: { token: 'hosts-secret-must-not-leak' } }))
    const hostsResult = inspectExternalAccountAuth(copilotSpec, { id: 'hosts', system: false, home: copilotHostsOnly }, launchEnv(), process.platform)
    eq(hostsResult, { authPresent: true }, 'non-empty hosts.json marks auth present without public identity')
    excludes(JSON.stringify(hostsResult), 'hosts-secret-must-not-leak')

    const invalidJsonHome = join(identityRoot, 'copilot-invalid-json')
    mkdirSync(invalidJsonHome, { recursive: true })
    writeFileSync(join(invalidJsonHome, 'config.json'), '{ not valid json')
    eq(
      inspectExternalAccountAuth(copilotSpec, { id: 'bad', system: false, home: invalidJsonHome }, launchEnv(), process.platform),
      { authPresent: false },
      'Copilot config.json only counts as auth when it carries a logged-in user or token entry',
    )

    const codebuddyHome = join(identityRoot, 'codebuddy-settings')
    mkdirSync(codebuddyHome, { recursive: true })
    writeFileSync(join(codebuddyHome, 'settings.json'), JSON.stringify({ apiKey: 'codebuddy-secret-must-not-leak' }))
    const codebuddyResult = inspectExternalAccountAuth(externalAgentSpec('codebuddy'), { id: 'work', system: false, home: codebuddyHome }, launchEnv(), process.platform)
    eq(codebuddyResult, { authPresent: true }, 'codebuddy settings.json only reports auth present, no identity')
    excludes(JSON.stringify(codebuddyResult), 'codebuddy-secret-must-not-leak')

    // CodeBuddy 2.x real auth session file in CodeBuddyExtension/Data/Public/auth/<hash>.info.
    const cbExtHome = join(identityRoot, 'codebuddy-extension-auth')
    const cbWinAuthDir = join(cbExtHome, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    mkdirSync(cbWinAuthDir, { recursive: true })
    // Backup file with multiple dots is ignored.
    writeFileSync(join(cbWinAuthDir, 'abc123.2026-12-28.info'), 'backup-only')
    eq(inspectExternalAccountAuth(externalAgentSpec('codebuddy'), { id: 'work', system: false, home: cbExtHome }, launchEnv(), 'win32'), { authPresent: false })
    // Active <hash>.info file marks auth present.
    writeFileSync(join(cbWinAuthDir, 'abc123.info'), 'encrypted-session-placeholder')
    eq(inspectExternalAccountAuth(externalAgentSpec('codebuddy'), { id: 'work', system: false, home: cbExtHome }, launchEnv(), 'win32'), { authPresent: true })
    // Matching .logout marker marks logged out again.
    writeFileSync(join(cbWinAuthDir, 'abc123.info.logout'), '2026-12-28T00:00:00Z')
    eq(inspectExternalAccountAuth(externalAgentSpec('codebuddy'), { id: 'work', system: false, home: cbExtHome }, launchEnv(), 'win32'), { authPresent: false })

    // CodeBuddy 2.x can use a dotted product stem for the auth file; only timestamp backups are ignored.
    const cbDottedHome = join(identityRoot, 'codebuddy-dotted-auth')
    const cbDottedDir = join(cbDottedHome, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    mkdirSync(cbDottedDir, { recursive: true })
    writeFileSync(join(cbDottedDir, 'abc.2026-12-28.info'), 'backup-only')
    eq(
      inspectExternalAccountAuth(externalAgentSpec('codebuddy'), { id: 'work', system: false, home: cbDottedHome }, launchEnv(), 'win32'),
      { authPresent: false },
      'codebuddy timestamp backup abc.2026-12-28.info is not auth',
    )
    writeFileSync(join(cbDottedDir, 'Tencent-Cloud.coding-copilot.info'), 'encrypted-session-placeholder')
    eq(
      inspectExternalAccountAuth(externalAgentSpec('codebuddy'), { id: 'work', system: false, home: cbDottedHome }, launchEnv(), 'win32'),
      { authPresent: true },
      'codebuddy dotted Tencent-Cloud.coding-copilot.info marks auth present',
    )
    writeFileSync(join(cbDottedDir, 'Tencent-Cloud.coding-copilot.info.logout'), '2026-12-28T00:00:00Z')
    eq(
      inspectExternalAccountAuth(externalAgentSpec('codebuddy'), { id: 'work', system: false, home: cbDottedHome }, launchEnv(), 'win32'),
      { authPresent: false },
      'codebuddy dotted Tencent-Cloud.coding-copilot.info with .info.logout marks logged out',
    )

    const kiroHome = join(identityRoot, 'kiro-auth-db')
    mkdirSync(kiroHome, { recursive: true })
    writeFileSync(join(kiroHome, 'auth.db'), 'sqlite-placeholder-secret-must-not-leak')
    eq(inspectExternalAccountAuth(externalAgentSpec('kiro'), { id: 'work', system: false, home: kiroHome }, launchEnv(), process.platform), { authPresent: true })

    // devin markerPrefix 'devin' is applied to isolated homes.
    const devinHome = join(identityRoot, 'devin')
    mkdirSync(join(devinHome, 'devin'), { recursive: true })
    writeFileSync(join(devinHome, 'devin', 'credentials.toml'), 'token = "devin-secret-must-not-leak"')
    const devinResult = inspectExternalAccountAuth(externalAgentSpec('devin'), { id: 'work', system: false, home: devinHome }, launchEnv(), process.platform)
    eq(devinResult, { authPresent: true })
    excludes(JSON.stringify(devinResult), 'devin-secret-must-not-leak')
  })

  // =========================================================================
  // 6. Store CRUD and persistence (main provider: github-copilot)
  // =========================================================================
  await runSection('6. Store CRUD, persistence and isolated directory cleanup (github-copilot)', async () => {
    const crudHome = join(ROOT, 'crud-home')
    const crudCopilotHost = join(ROOT, 'crud-copilot-host')
    mkdirSync(crudHome, { recursive: true })
    mkdirSync(crudCopilotHost, { recursive: true })
    const crudEnvEmpty = launchEnv({ DSH_HOME: crudHome, COPILOT_HOME: join(ROOT, 'crud-copilot-empty') })
    const crudEnv = launchEnv({ DSH_HOME: crudHome, COPILOT_HOME: crudCopilotHost })
    const stateFile = join(crudHome, 'provider-agents.json')
    const authRoot = join(crudHome, 'provider-agent-auth')

    // Helper contracts used by the projection.
    same(usageRefForExternalAccount('github-copilot', 'system'), 'GITHUB_COPILOT_AGENT_SYSTEM')
    same(usageRefForExternalAccount('github-copilot', 'work'), 'GITHUB_COPILOT_AGENT_WORK')
    same(usageRefForExternalAccount('codebuddy', 'work'), 'CODEBUDDY_AGENT_WORK')
    same(usageRefForExternalAccount('kiro', ''), 'KIRO_AGENT_SYSTEM')
    same(routeKeyForExternalAccount('github-copilot', 'work', true), 'github-copilot')
    same(routeKeyForExternalAccount('github-copilot', 'work', false), 'github-copilot-work')
    same(routeKeyForExternalAccount('github-copilot', 'github-copilot-work', false), 'github-copilot-work')
    same(routeKeyForExternalAccount('codebuddy', 'My Work', false), 'codebuddy-my-work')

    eq(loadExternalAgentStore(crudEnv), { version: 1, providers: {}, managedRouteKeys: [] })
    eq(loadExternalAgentStore({ DSH_HOME: join(ROOT, 'missing-home') }), defaultExternalAgentStore())
    eq(defaultExternalAgentStore(), { version: 1, providers: {}, managedRouteKeys: [] })
    notOk(existsSync(stateFile), 'loading must not create a state file')

    // Enabling a provider without host login starts with 0 accounts (no forced default).
    let store = loadExternalAgentStore(crudEnvEmpty)
    const enabledEmpty = mutateExternalAgentStore(store, { action: 'enable', provider: 'github-copilot' }, crudEnvEmpty)
    eq(enabledEmpty.providers['github-copilot'], {
      enabled: true,
      command: '',
      active: '',
      accounts: [],
      dismissedHost: false,
      loadBalance: false,
    })
    const enabledEmptySnapshot = snapshotExternalAgents(enabledEmpty, crudEnvEmpty, process.platform)
    same(
      enabledEmptySnapshot.find((row) => row.id === 'github-copilot')?.loadBalance,
      false,
      'snapshot exposes loadBalance:false for a newly enabled provider',
    )
    ok(
      enabledEmptySnapshot.every((row) => row.loadBalance === false),
      'snapshot defaults every provider loadBalance field to false',
    )
    same(store.providers['github-copilot'], undefined, 'mutateExternalAgentStore does not mutate input store')

    // Adding the first isolated account when accounts is empty automatically activates it;
    // omitting label uses clean acct-1 id instead of mangling the provider name.
    const firstEmptyLabel = mutateExternalAgentStore(enabledEmpty, { action: 'add-account', provider: 'github-copilot' }, crudEnvEmpty)
    same(firstEmptyLabel.providers['github-copilot'].accounts.length, 1)
    same(firstEmptyLabel.providers['github-copilot'].accounts[0].id, 'acct-1')
    same(firstEmptyLabel.providers['github-copilot'].accounts[0].source, 'isolated')
    same(firstEmptyLabel.providers['github-copilot'].accounts[0].system, false)
    same(firstEmptyLabel.providers['github-copilot'].active, 'acct-1')
    const firstEmptySnapshot = snapshotExternalAgents(firstEmptyLabel, crudEnvEmpty, process.platform).find((row) => row.id === 'github-copilot')
    same(firstEmptySnapshot?.accounts?.[0]?.inUse, false, 'snapshot account inUse is false without an active lease or request')
    same(firstEmptySnapshot?.accounts?.[0]?.inUseCount, 0, 'snapshot account inUseCount is 0 without activity')

    // Enabling when the host CLI is signed in automatically mirrors the host login.
    const hostConfigFile = join(crudCopilotHost, 'config.json')
    writeFileSync(hostConfigFile, JSON.stringify({ last_logged_in_user: { login: 'octocat-crud' } }))
    const enabled = mutateExternalAgentStore(store, { action: 'enable', provider: 'github-copilot' }, crudEnv)
    eq(enabled.providers['github-copilot'], {
      enabled: true,
      command: '',
      active: 'host',
      dismissedHost: false,
      loadBalance: false,
      accounts: [{
        id: 'host',
        label: 'octocat-crud',
        source: 'synced',
        system: false,
        home: '',
        usageRef: 'GITHUB_COPILOT_AGENT_SYSTEM',
      }],
    })

    const commanded = mutateExternalAgentStore(enabled, { action: 'set-command', provider: 'github-copilot', command: '  /opt/copilot/bin/copilot-acp  ' }, crudEnv)
    same(commanded.providers['github-copilot'].command, '/opt/copilot/bin/copilot-acp')
    same(enabled.providers['github-copilot'].command, '', 'input store untouched after set-command')

    const workHome = join(authRoot, 'github-copilot', 'work')
    const withWork = mutateExternalAgentStore(commanded, { action: 'add-account', provider: 'github-copilot', id: 'work', label: 'Work Laptop' }, crudEnv)
    same(withWork.providers['github-copilot'].accounts.length, 2)
    eq(withWork.providers['github-copilot'].accounts[1], {
      id: 'work',
      label: 'Work Laptop',
      source: 'isolated',
      system: false,
      home: workHome,
      usageRef: 'GITHUB_COPILOT_AGENT_WORK',
    })
    ok(existsSync(workHome) && statSync(workHome).isDirectory(), 'add-account creates the isolated home directory')
    same(withWork.providers['github-copilot'].active, 'host')

    const travelHome = join(authRoot, 'github-copilot', 'travel')
    const withTravel = mutateExternalAgentStore(withWork, { action: 'add-account', provider: 'github-copilot', label: 'Travel' }, crudEnv)
    eq(withTravel.providers['github-copilot'].accounts[2], {
      id: 'travel',
      label: 'Travel',
      source: 'isolated',
      system: false,
      home: travelHome,
      usageRef: 'GITHUB_COPILOT_AGENT_TRAVEL',
    })
    ok(existsSync(travelHome))

    const activated = mutateExternalAgentStore(withTravel, { action: 'activate', provider: 'github-copilot', accountId: 'work' }, crudEnv)
    same(activated.providers['github-copilot'].active, 'work')
    same(withTravel.providers['github-copilot'].active, 'host', 'input store untouched after activate')

    const renamed = mutateExternalAgentStore(activated, { action: 'rename', provider: 'github-copilot', accountId: 'work', label: '  Work Primary  ' }, crudEnv)
    eq(renamed.providers['github-copilot'].accounts.map((account) => account.label), ['octocat-crud', 'Work Primary', 'Travel'])
    same(renamed.providers['github-copilot'].active, 'work')

    saveExternalAgentStore(renamed, crudEnv)
    ok(existsSync(stateFile), 'saveExternalAgentStore writes DSH_HOME/provider-agents.json')
    eq(JSON.parse(readFileSync(stateFile, 'utf8')), renamed)
    const loaded = loadExternalAgentStore(crudEnv)
    eq(loaded, renamed, 'loadExternalAgentStore round-trips the saved store')
    same(loaded.providers['github-copilot'].accounts.find((account) => account.id === 'work').label, 'Work Primary')
    same(loaded.providers['github-copilot'].command, '/opt/copilot/bin/copilot-acp')
    same(loaded.providers['github-copilot'].loadBalance, false, 'loadBalance defaults to false after round-trip')

    // Load balancing persists through both action names and is opt-in only for boolean true.
    const balanceOn = mutateExternalAgentStore(loaded, { action: 'load-balance', provider: 'github-copilot', enabled: true }, crudEnv)
    same(balanceOn.providers['github-copilot'].loadBalance, true, 'load-balance enables the provider switch')
    same(loaded.providers['github-copilot'].loadBalance, false, 'load-balance does not mutate the input store')
    same(balanceOn.providers['github-copilot'].active, 'work', 'load-balance keeps the active account')
    same(
      snapshotExternalAgents(balanceOn, crudEnv, process.platform).find((row) => row.id === 'github-copilot')?.loadBalance,
      true,
      'snapshot reflects enabled loadBalance on the provider row',
    )
    saveExternalAgentStore(balanceOn, crudEnv)
    same(loadExternalAgentStore(crudEnv).providers['github-copilot'].loadBalance, true, 'loadBalance=true persists')
    const balanceOff = mutateExternalAgentStore(balanceOn, { action: 'set-load-balance', provider: 'github-copilot', enabled: false }, crudEnv)
    same(balanceOff.providers['github-copilot'].loadBalance, false, 'set-load-balance disables the provider switch')
    same(
      snapshotExternalAgents(balanceOff, crudEnv, process.platform).find((row) => row.id === 'github-copilot')?.loadBalance,
      false,
      'snapshot reflects disabled loadBalance on the provider row',
    )
    saveExternalAgentStore(balanceOff, crudEnv)
    same(loadExternalAgentStore(crudEnv).providers['github-copilot'].loadBalance, false, 'loadBalance=false persists')
    const balanceLoose = mutateExternalAgentStore(balanceOff, { action: 'load-balance', provider: 'github-copilot', enabled: 'true' }, crudEnv)
    same(balanceLoose.providers['github-copilot'].loadBalance, false, 'only boolean true enables load balancing')
    saveExternalAgentStore(balanceLoose, crudEnv)
    const reloadedAfterBalance = loadExternalAgentStore(crudEnv)
    eq(reloadedAfterBalance, renamed, 'load-balance round-trips without altering the rest of the store')

    // Host-synced account is removable: sets dismissedHost=true without deleting host files.
    const withoutHost = mutateExternalAgentStore(reloadedAfterBalance, { action: 'remove-account', provider: 'github-copilot', accountId: 'host' }, crudEnv)
    same(withoutHost.providers['github-copilot'].dismissedHost, true, 'removing synced host account marks dismissedHost')
    eq(withoutHost.providers['github-copilot'].accounts.map((account) => account.id), ['work', 'travel'])
    ok(existsSync(hostConfigFile), 'removing synced host account keeps host CLI credentials intact')
    // Passive sync respects dismissedHost.
    const passiveSync = syncAllHostExternalAccounts(structuredClone(withoutHost), { env: crudEnv })
    same(passiveSync.changed, false, 'dismissed host login is not re-added automatically')
    same(passiveSync.store.providers['github-copilot'].accounts.length, 2)
    // Explicit sync-host restores the host account and clears dismissedHost.
    const resynced = mutateExternalAgentStore(withoutHost, { action: 'sync-host', provider: 'github-copilot' }, crudEnv)
    same(resynced.providers['github-copilot'].dismissedHost, false)
    ok(resynced.providers['github-copilot'].accounts.some((account) => account.id === 'host' && account.source === 'synced'))
    throws(
      () => mutateExternalAgentStore(enabledEmpty, { action: 'sync-host', provider: 'github-copilot' }, crudEnvEmpty),
      /未检测到本机官方 CLI 登录态/,
      'sync-host fails clearly when host CLI is not signed in',
    )

    const withoutWork = mutateExternalAgentStore(loaded, { action: 'remove-account', provider: 'github-copilot', accountId: 'work' }, crudEnv)
    notOk(existsSync(workHome), 'remove-account deletes the hub-managed isolated directory')
    eq(withoutWork.providers['github-copilot'].accounts.map((account) => account.id), ['host', 'travel'])
    same(withoutWork.providers['github-copilot'].active, 'host')
    ok(existsSync(travelHome), 'other isolated accounts keep their directories')
    saveExternalAgentStore(withoutWork, crudEnv)
    eq(loadExternalAgentStore(crudEnv), withoutWork)

    // Removing the last remaining accounts leaves accounts=[] and active=''.
    const withoutTravel = mutateExternalAgentStore(withoutWork, { action: 'remove-account', provider: 'github-copilot', accountId: 'travel' }, crudEnv)
    const emptyAfterAllRemoved = mutateExternalAgentStore(withoutTravel, { action: 'remove-account', provider: 'github-copilot', accountId: 'host' }, crudEnv)
    eq(emptyAfterAllRemoved.providers['github-copilot'].accounts, [])
    same(emptyAfterAllRemoved.providers['github-copilot'].active, '')
    same(emptyAfterAllRemoved.providers['github-copilot'].dismissedHost, true)

    // Legacy store migration: unauthenticated forced system placeholder is dropped on load;
    // authenticated legacy placeholder migrates to removable synced host account.
    const migrateHome = join(ROOT, 'migrate-home')
    mkdirSync(migrateHome, { recursive: true })
    writeFileSync(
      join(migrateHome, 'provider-external-agents.json'),
      JSON.stringify({
        version: 1,
        providers: {
          codebuddy: { enabled: true, command: '', active: 'system', accounts: [{ id: 'system', label: SYSTEM_ACCOUNT_LABEL, system: true, home: '' }] },
          'github-copilot': { enabled: true, command: '', active: 'system', accounts: [{ id: 'system', label: SYSTEM_ACCOUNT_LABEL, system: true, home: '' }] },
        },
        managedRouteKeys: ['codebuddy', 'github-copilot'],
      }),
    )
    const migrated = loadExternalAgentStore(launchEnv({ DSH_HOME: migrateHome, COPILOT_HOME: crudCopilotHost }))
    eq(migrated.providers.codebuddy.accounts, [], 'unauthenticated legacy system placeholder dropped on load')
    same(migrated.providers.codebuddy.active, '')
    eq(migrated.providers['github-copilot'].accounts.map((a) => ({ id: a.id, label: a.label, source: a.source, system: a.system })), [
      { id: 'host', label: 'octocat-crud', source: 'synced', system: false },
    ], 'authenticated legacy system placeholder migrated to removable synced host account')
    same(migrated.providers['github-copilot'].active, 'host')

    const withoutProvider = mutateExternalAgentStore(withoutWork, { action: 'remove-provider', provider: 'github-copilot' }, crudEnv)
    notOk(existsSync(travelHome), 'remove-provider deletes each hub-managed isolated account directory')
    notOk('github-copilot' in withoutProvider.providers)
    eq(Object.keys(withoutProvider.providers), [])
    saveExternalAgentStore(withoutProvider, crudEnv)
    eq(loadExternalAgentStore(crudEnv), { version: 1, providers: {}, managedRouteKeys: [] })

    // Custom homes outside DSH_HOME/provider-agent-auth are never deleted.
    const customHome = join(ROOT, 'crud-custom-home', 'codebuddy')
    mkdirSync(customHome, { recursive: true })
    writeFileSync(join(customHome, 'keep.txt'), 'keep')
    let customStore = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'enable', provider: 'codebuddy' }, crudEnvEmpty)
    customStore = mutateExternalAgentStore(customStore, { action: 'add-account', provider: 'codebuddy', id: 'outside', label: 'Outside', home: customHome }, crudEnvEmpty)
    ok(existsSync(join(customHome, 'keep.txt')))
    const customRemoved = mutateExternalAgentStore(customStore, { action: 'remove-account', provider: 'codebuddy', accountId: 'outside' }, crudEnvEmpty)
    ok(existsSync(join(customHome, 'keep.txt')), 'remove-account must not delete a custom directory outside authRoot')
    eq(customRemoved.providers.codebuddy.accounts, [])

    const customHome2 = join(ROOT, 'crud-custom-home', 'codebuddy2')
    const customStore2 = mutateExternalAgentStore(customRemoved, { action: 'add-account', provider: 'codebuddy', id: 'outside2', label: 'Outside2', home: customHome2 }, crudEnvEmpty)
    ok(existsSync(customHome2))
    mutateExternalAgentStore(customStore2, { action: 'remove-provider', provider: 'codebuddy' }, crudEnvEmpty)
    ok(existsSync(customHome2), 'remove-provider must not delete a custom directory outside authRoot')

    // Validation errors.
    throws(() => mutateExternalAgentStore(loaded, { action: 'add-account', provider: 'github-copilot', id: 'system' }, crudEnv), /账号 id 必须使用/, 'id "system" rejected')
    throws(() => mutateExternalAgentStore(loaded, { action: 'add-account', provider: 'github-copilot', id: 'work' }, crudEnv), /已存在/, 'duplicate id rejected')
    throws(() => mutateExternalAgentStore(loaded, { action: 'add-account', provider: 'github-copilot', id: 'relative', home: 'relative/path' }, crudEnv), /隔离目录必须是绝对路径/, 'relative home rejected')
    throws(() => mutateExternalAgentStore(loaded, { action: 'rename', provider: 'github-copilot', accountId: 'work', label: '   ' }, crudEnv), /账号名称不能为空/, 'empty rename rejected')
    throws(() => mutateExternalAgentStore(loaded, { action: 'activate', provider: 'github-copilot', accountId: 'ghost' }, crudEnv), /账号 ghost 不存在/, 'unknown account rejected')
    throws(() => mutateExternalAgentStore(loaded, { action: 'explode', provider: 'github-copilot', accountId: 'host' }, crudEnv), /未知外部 Agent 操作/, 'unknown action rejected')

    evidence.store = { isolatedDirsCreated: 2, isolatedDirsDeleted: 2, syncedHostRemovable: true }
  })

  // =========================================================================
  // 7. dsh-acp-adapter config projection isolation
  //    github-copilot (2 accounts, active work), codebuddy (runtime codebuddy),
  //    devin (runtime devin)
  // =========================================================================
  await runSection('7. buildExternalAgentsUpstreamConfig projection isolation (github-copilot / codebuddy / devin)', async () => {
    const projHome = join(ROOT, 'projection-home')
    const projCopilotHost = join(ROOT, 'projection-copilot-host')
    const projCodebuddyHost = join(ROOT, 'projection-codebuddy-host')
    const projDevinHost = join(ROOT, 'projection-devin-host')
    mkdirSync(projHome, { recursive: true })
    mkdirSync(projCopilotHost, { recursive: true })
    mkdirSync(projCodebuddyHost, { recursive: true })
    mkdirSync(join(projDevinHost, 'devin'), { recursive: true })
    writeFileSync(join(projCopilotHost, 'config.json'), JSON.stringify({ last_logged_in_user: { login: 'octocat-proj' } }))
    writeFileSync(join(projCodebuddyHost, 'auth.json'), '{"ok":true}')
    writeFileSync(join(projDevinHost, 'devin', 'credentials.toml'), 'token = "proj-devin"')
    const projEnv = launchEnv({
      DSH_HOME: projHome,
      PATH: dirs.emptyBin,
      LOCALAPPDATA: dirs.localAppData,
      APPDATA: projDevinHost,
      XDG_DATA_HOME: projDevinHost,
      COPILOT_HOME: projCopilotHost,
      CODEBUDDY_CONFIG_DIR: projCodebuddyHost,
      HOME: dirs.fakeUserHome,
      USERPROFILE: dirs.fakeUserHome,
    })
    const platform = process.platform
    const spoolDir = join(projHome, 'storages', 'provider-accounts', 'acp-pending')

    let projStore = defaultExternalAgentStore()
    projStore = mutateExternalAgentStore(projStore, { action: 'enable', provider: 'github-copilot' }, projEnv)
    projStore = mutateExternalAgentStore(projStore, { action: 'add-account', provider: 'github-copilot', id: 'work', label: 'Work' }, projEnv)
    projStore = mutateExternalAgentStore(projStore, { action: 'activate', provider: 'github-copilot', accountId: 'work' }, projEnv)
    projStore = mutateExternalAgentStore(projStore, { action: 'enable', provider: 'codebuddy' }, projEnv)
    projStore = mutateExternalAgentStore(projStore, { action: 'add-account', provider: 'codebuddy', id: 'alt', label: 'Alt' }, projEnv)
    projStore = mutateExternalAgentStore(projStore, { action: 'enable', provider: 'devin' }, projEnv)
    projStore = mutateExternalAgentStore(projStore, { action: 'add-account', provider: 'devin', id: 'team', label: 'Team' }, projEnv)
    // Provider enabled with 0 accounts projects 0 routes.
    projStore = mutateExternalAgentStore(projStore, { action: 'enable', provider: 'kiro' }, projEnv)
    eq(Object.keys(projStore.providers), ['github-copilot', 'codebuddy', 'devin', 'kiro'])
    eq(projStore.providers['github-copilot'].accounts.map((account) => account.id), ['host', 'work'])
    eq(projStore.providers.codebuddy.accounts.map((account) => account.id), ['host', 'alt'])
    eq(projStore.providers.devin.accounts.map((account) => account.id), ['host', 'team'])
    eq(projStore.providers.kiro.accounts, [])
    same(projStore.providers['github-copilot'].active, 'work')
    same(projStore.providers.codebuddy.active, 'host')
    same(projStore.providers.devin.active, 'host')
    same(projStore.providers.kiro.active, '')
    eq(projStore.managedRouteKeys, [])

    const current = {
      agents: {
        grok: {
          name: 'Grok Build',
          command: '/opt/grok/bin/grok',
          args: ['--acp'],
          catalogId: 'grok-build',
          runtime: 'grok-acp',
          env: { GROK_AUTO_COMPACT_THRESHOLD_PERCENT: '80' },
        },
        'grok-work': {
          name: 'Grok Build Work',
          command: '/opt/grok/bin/grok-work',
          args: ['--acp', '--work'],
          catalogId: 'grok-build',
          env: { GROK_AUTO_COMPACT_THRESHOLD_PERCENT: '' },
        },
        'google-ai-plan': {
          name: 'Antigravity',
          command: '/opt/agy/agy',
          args: ['--acp'],
          catalogId: 'antigravity',
          runtime: 'agy-acp',
        },
        'my-custom-agent': {
          name: 'My Custom Agent',
          command: '/opt/my-agent/run',
          args: ['--stdio'],
          env: { MY_FLAG: '1' },
          runtime: 'custom-runtime',
          catalogId: 'my-custom-catalog',
          customField: { nested: true },
        },
      },
      aiApproval: true,
      createAgentSessionTool: true,
      handoffHistoryTool: false,
      highRiskAction: 'ask',
      someOtherSetting: { keep: 42 },
    }
    const baseline = structuredClone(current)
    const baseKeys = Object.keys(current.agents)
    eq(baseKeys, ['grok', 'grok-work', 'google-ai-plan', 'my-custom-agent'])

    eq(buildExternalAgentsUpstreamConfig({}, defaultExternalAgentStore(), projEnv, platform), {
      config: {
        agents: {},
        aiApproval: false,
        createAgentSessionTool: false,
        handoffHistoryTool: true,
        highRiskAction: 'deny',
      },
      managedRouteKeys: [],
    })
    eq(buildExternalAgentsUpstreamConfig(null, defaultExternalAgentStore(), projEnv, platform).config.agents, {})
    eq(buildExternalAgentsUpstreamConfig(null, defaultExternalAgentStore(), projEnv, platform).managedRouteKeys, [])

    const first = buildExternalAgentsUpstreamConfig(current, projStore, projEnv, platform)
    const firstConfigSnapshot = structuredClone(first.config)
    const firstManagedSnapshot = [...first.managedRouteKeys]

    eq(current, baseline, 'input upstream config must not be mutated')
    for (const key of baseKeys) {
      eq(first.config.agents[key], baseline.agents[key], `existing agents[${key}] preserved verbatim`)
    }
    eq(first.config.someOtherSetting, { keep: 42 })
    same(first.config.aiApproval, true)
    same(first.config.createAgentSessionTool, true)
    same(first.config.handoffHistoryTool, true)
    same(first.config.highRiskAction, 'ask')

    const ghSpec = externalAgentSpec('github-copilot')
    const cbSpec = externalAgentSpec('codebuddy')
    const devinSpec = externalAgentSpec('devin')
    const ghLaunch = resolveExternalAgentLaunch(ghSpec, '', projEnv, platform)
    const cbLaunch = resolveExternalAgentLaunch(cbSpec, '', projEnv, platform)
    const devLaunch = resolveExternalAgentLaunch(devinSpec, '', projEnv, platform)
    const ghWorkHome = join(projHome, 'provider-agent-auth', 'github-copilot', 'work')

    eq(
      Object.keys(first.config.agents).sort(),
      ['codebuddy', 'devin', 'github-copilot', 'google-ai-plan', 'grok', 'grok-work', 'my-custom-agent'],
      'projected agents map contains 4 existing entries + single active route per enabled provider with accounts (and 0 for empty kiro)',
    )
    eq([...first.managedRouteKeys].sort(), ['codebuddy', 'devin', 'github-copilot'])
    same(first.managedRouteKeys.length, 3, 'managedRouteKeys unique')

    // github-copilot active work account -> agents['github-copilot'] (npx fallback, no runtime override).
    const ghActive = first.config.agents['github-copilot']
    same(ghActive.name, 'GitHub Copilot · Work')
    same(ghActive.catalogId, 'github-copilot-cli')
    notOk(Object.prototype.hasOwnProperty.call(ghActive, 'runtime'), 'github-copilot profile has no runtime field')
    same(ghActive.command, process.execPath)
    eq(ghActive.args, [PROXY_PATH, ghLaunch.command, ...ghLaunch.args])
    eq(ghActive.args.slice(2), ['-y', '@github/copilot', '--acp', '--stdio'], 'github-copilot profile uses npx fallback args')
    same(ghActive.args[0], PROXY_PATH)
    ok(existsSync(ghActive.args[0]), 'first proxy arg points to dist/external-acp-proxy.js')
    same(ghLaunch.source, 'npx', 'github-copilot resolves through npx fallback in empty temp PATH')
    eq(ghActive.loginHint, platform === 'win32'
      ? `set "COPILOT_HOME=${ghWorkHome}" && copilot login --device-code`
      : `COPILOT_HOME=${JSON.stringify(ghWorkHome)} copilot login --device-code`)
    eq(ghActive.env, {
      COPILOT_HOME: ghWorkHome,
      [USAGE_ENV.provider]: 'github-copilot',
      [USAGE_ENV.ref]: 'GITHUB_COPILOT_AGENT_WORK',
      [USAGE_ENV.spool]: spoolDir,
    })
    // Inactive account is NOT projected to a secondary route (matches Antigravity).
    notOk(Object.prototype.hasOwnProperty.call(first.config.agents, 'github-copilot-host'))

    // codebuddy -> single active route with runtime 'codebuddy', catalogId 'codebuddy-code'.
    const cbProfile = first.config.agents.codebuddy
    same(cbProfile.name, 'CodeBuddy / WorkBuddy Code · 本机登录')
    same(cbProfile.catalogId, 'codebuddy-code')
    same(cbProfile.runtime, 'codebuddy')
    notOk(Object.prototype.hasOwnProperty.call(cbProfile, 'accountGroup'))
    notOk(Object.prototype.hasOwnProperty.call(first.config.agents, 'codebuddy-alt'))
    same(cbProfile.command, process.execPath)
    eq(cbProfile.args, [PROXY_PATH, cbLaunch.command, ...cbLaunch.args])
    eq(cbProfile.args.slice(2), ['-y', '@tencent-ai/codebuddy-code', '--acp'])
    same(cbLaunch.source, 'npx')
    same(cbProfile.loginHint, 'codebuddy')
    eq(cbProfile.env, {
      [USAGE_ENV.provider]: 'codebuddy',
      [USAGE_ENV.ref]: 'CODEBUDDY_AGENT_SYSTEM',
      [USAGE_ENV.spool]: spoolDir,
    })

    // devin -> single active route with runtime 'devin', catalogId 'devin'.
    const devProfile = first.config.agents.devin
    same(devProfile.name, 'Devin CLI · 本机登录')
    same(devProfile.catalogId, 'devin')
    same(devProfile.runtime, 'devin')
    notOk(Object.prototype.hasOwnProperty.call(devProfile, 'accountGroup'))
    notOk(Object.prototype.hasOwnProperty.call(first.config.agents, 'devin-team'))
    same(devProfile.command, process.execPath)
    eq(devProfile.args, [PROXY_PATH, devLaunch.command, ...devLaunch.args])
    same(devLaunch.source, 'missing', 'devin has no npxPackage and resolves as missing in empty temp PATH')
    same(devProfile.args[1], platform === 'win32' ? 'devin.exe' : 'devin')
    eq(devProfile.args.slice(2), ['acp'])
    same(devProfile.loginHint, 'devin auth login')
    eq(devProfile.env, {
      [USAGE_ENV.provider]: 'devin',
      [USAGE_ENV.ref]: 'DEVIN_AGENT_SYSTEM',
      [USAGE_ENV.spool]: spoolDir,
    })

    // Switching active account updates the single provider route in place.
    const switchedCb = mutateExternalAgentStore(projStore, { action: 'activate', provider: 'codebuddy', accountId: 'alt' }, projEnv)
    const switched = buildExternalAgentsUpstreamConfig(first.config, { ...switchedCb, managedRouteKeys: [...first.managedRouteKeys] }, projEnv, platform)
    same(switched.config.agents.codebuddy.name, 'CodeBuddy / WorkBuddy Code · Alt')
    same(switched.config.agents.codebuddy.runtime, 'codebuddy')
    same(switched.config.agents.codebuddy.env.CODEBUDDY_CONFIG_DIR, join(projHome, 'provider-agent-auth', 'codebuddy', 'alt'))
    notOk(Object.prototype.hasOwnProperty.call(switched.config.agents, 'codebuddy-host'))

    const profiles = [
      ['github-copilot', ghActive],
      ['codebuddy', cbProfile],
      ['devin', devProfile],
    ]
    for (const [key, profile] of profiles) {
      ok(typeof profile.env[USAGE_ENV.provider] === 'string' && profile.env[USAGE_ENV.provider].length > 0, `${key}: env carries USAGE_ENV.provider`)
      ok(typeof profile.env[USAGE_ENV.ref] === 'string' && profile.env[USAGE_ENV.ref].length > 0, `${key}: env carries USAGE_ENV.ref`)
      same(profile.env[USAGE_ENV.spool], spoolDir, `${key}: env carries USAGE_ENV.spool`)
    }

    // Remove github-copilot and project again with the previous managedRouteKeys.
    ok(existsSync(ghWorkHome), 'github-copilot work isolated home exists before remove-provider')
    const removedStore = mutateExternalAgentStore(projStore, { action: 'remove-provider', provider: 'github-copilot' }, projEnv)
    notOk(existsSync(ghWorkHome), 'remove-provider removes the isolated github-copilot account home')
    eq(Object.keys(removedStore.providers), ['codebuddy', 'devin', 'kiro'])
    const store2 = { ...removedStore, managedRouteKeys: [...first.managedRouteKeys] }
    eq(store2.managedRouteKeys, first.managedRouteKeys)

    const second = buildExternalAgentsUpstreamConfig(first.config, store2, projEnv, platform)
    eq([...second.managedRouteKeys].sort(), ['codebuddy', 'devin'], 'second projection manages codebuddy + devin')
    eq(
      Object.keys(second.config.agents).sort(),
      ['codebuddy', 'devin', 'google-ai-plan', 'grok', 'grok-work', 'my-custom-agent'],
      'github-copilot removed; grok, grok-work, google-ai-plan, my-custom-agent, codebuddy, devin remain',
    )
    notOk(Object.prototype.hasOwnProperty.call(second.config.agents, 'github-copilot'), 'agents["github-copilot"] removed')
    notOk(Object.prototype.hasOwnProperty.call(second.config.agents, 'github-copilot-host'), 'agents["github-copilot-host"] absent')
    for (const key of ['grok', 'grok-work', 'google-ai-plan', 'my-custom-agent']) {
      eq(second.config.agents[key], baseline.agents[key], `second projection preserves agents[${key}] verbatim`)
    }
    eq(second.config.agents.codebuddy, first.config.agents.codebuddy, 'codebuddy is re-projected identically')
    eq(second.config.agents.devin, first.config.agents.devin, 'devin is re-projected identically')
    eq(first.config, firstConfigSnapshot, 'first projection config not mutated by second projection')
    eq(first.managedRouteKeys, firstManagedSnapshot, 'first projection managedRouteKeys not mutated by second projection')
    same(second.config.handoffHistoryTool, true)
    eq(second.config.someOtherSetting, { keep: 42 })

    // Built-in Grok / Antigravity keys listed in managedRouteKeys are never deleted.
    const shielded = buildExternalAgentsUpstreamConfig(
      baseline,
      { version: 1, providers: {}, managedRouteKeys: ['grok', 'grok-work', 'google-ai-plan', 'my-custom-agent'] },
      projEnv,
      platform,
    )
    eq(Object.keys(shielded.config.agents).sort(), ['google-ai-plan', 'grok', 'grok-work'], 'grok*, google-ai-plan protected from managed-key removal')
    eq(shielded.managedRouteKeys, [])

    evidence.projection = {
      firstKeys: Object.keys(first.config.agents).sort(),
      secondKeys: Object.keys(second.config.agents).sort(),
      runtimes: { codebuddy: cbProfile.runtime, devin: devProfile.runtime, githubCopilot: 'runtime' in ghActive ? ghActive.runtime : null },
      managedAfterRemoval: second.managedRouteKeys,
    }
  })

  // =========================================================================
  // 8. Real external-acp-proxy.js child + usage spool + dispatch
  // =========================================================================
  await runSection('8. Real external-acp-proxy.js child process, usage spool and dispatchAcpUsageEvent (github-copilot)', async () => {
    // --- 8a. usage-spool pure helper checks ---------------------------------
    same(usageSpoolDir({ DSH_HOME: join(ROOT, 'spool-home') }), join(ROOT, 'spool-home', 'storages', 'provider-accounts', 'acp-pending'))
    same(usageSpoolDir({ DSH_HOME: join(ROOT, 'spool-home'), [USAGE_ENV.spool]: join(ROOT, 'explicit-spool') }), join(ROOT, 'explicit-spool'))
    eq(grokTokenUsage({ inputTokens: 100, outputTokens: 20, cachedReadTokens: 30, cacheCreationTokens: 5, reasoningTokens: 7, totalTokens: 120 }), {
      inputTokens: 65,
      outputTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: 5,
      reasoningTokens: 7,
    })
    eq(grokTokenUsage({ inputTokens: 10, outputTokens: 3 }), {
      inputTokens: 10,
      outputTokens: 3,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    })
    same(grokTokenUsage({ inputTokens: 10, outputTokens: 3, totalTokens: 99 }), undefined)
    same(grokTokenUsage({ inputTokens: 10, outputTokens: 3, cachedReadTokens: 8, cacheCreationTokens: 5 }), undefined)
    same(grokTokenUsage({ inputTokens: 10, outputTokens: 3, reasoningTokens: 4 }), undefined)
    same(grokTokenUsage({ inputTokens: -1, outputTokens: 3 }), undefined)
    same(grokTokenUsage({ inputTokens: 1.5, outputTokens: 3 }), undefined)
    same(grokTokenUsage(null), undefined)
    same(grokTokenUsage([]), undefined)

    eq(acpTokenUsage({ _meta: { usage: { inputTokens: 10, outputTokens: 4 } }, usage: { inputTokens: 999, outputTokens: 1 } }), {
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    })
    eq(
      acpTokenUsage({ usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 1, cache_creation_input_tokens: 0, reasoning_tokens: 3 } }),
      { inputTokens: 5, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0, reasoningTokens: 3 },
    )
    same(acpTokenUsage(null), undefined)
    same(acpTokenUsage({}), undefined)

    const unitEvents = []
    const tracker = createAcpUsageTracker({ providerId: 'github-copilot', ref: 'GITHUB_COPILOT_AGENT_SYSTEM', write: (event) => unitEvents.push(event) })
    tracker.request({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    tracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
    tracker.request({ jsonrpc: '2.0', id: 2, method: 'session/prompt' })
    eq(unitEvents.map((event) => event.kind), ['attempt'])
    tracker.response({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'HTTP 429 RESOURCE_EXHAUSTED: quota exceeded' } })
    same(unitEvents[1].kind, 'outcome')
    eq(unitEvents[1].failure, { code: 'QUOTA', message: 'HTTP 429 RESOURCE_EXHAUSTED: quota exceeded' })
    same(unitEvents[1].completed, false)
    notOk('usage' in unitEvents[1])
    tracker.request({ jsonrpc: '2.0', id: 3, method: 'session/prompt' })
    tracker.notification({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'usage_update', used: 77 } } })
    tracker.response({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    eq(unitEvents[3].usage, { inputTokens: 77, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 })
    same(unitEvents[3].completed, true)
    tracker.request({ jsonrpc: '2.0', id: 4, method: 'session/prompt' })
    tracker.childExited('unit-test child exit')
    same(unitEvents[5].failure.code, 'PROVIDER_ERROR')
    includes(unitEvents[5].failure.message, 'unit-test child exit')
    same(unitEvents[5].completed, false)
    tracker.response({ jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } })
    same(unitEvents.length, 6, 'late response after childExited emits nothing')

    // --- 8b. Real child process: node external-acp-proxy.js node mock-acp.mjs
    const mockAcpPath = join(ROOT, 'mock-acp.mjs')
    writeFileSync(
      mockAcpPath,
      [
        "import { appendFileSync } from 'node:fs'",
        "import { createInterface } from 'node:readline'",
        'const framesFile = process.env.MOCK_FRAMES_FILE',
        'function emit(value) {',
        '  const line = JSON.stringify(value)',
        "  appendFileSync(framesFile, line + '\\n')",
        "  process.stdout.write(line + '\\n')",
        '}',
        "const input = createInterface({ input: process.stdin, crlfDelay: Infinity })",
        "input.on('line', (line) => {",
        '  if (!line.trim()) return',
        '  const msg = JSON.parse(line)',
        "  if (msg.method === 'initialize') {",
        "    emit({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'MockCopilotACP', version: '1.2.3' }, agentCapabilities: { promptCapabilities: { image: false } } } })",
        '    return',
        '  }',
        "  if (msg.method === 'session/prompt') {",
        '    if (msg.id === 2) {',
        "      emit({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 30, cachedReadTokens: 20, cachedWriteTokens: 4, thoughtTokens: 5, totalTokens: 150 } } })",
        '      return',
        '    }',
        "    emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-mock', update: { sessionUpdate: 'usage_update', usage: { inputTokens: 80, outputTokens: 12, cachedReadTokens: 6, cachedWriteTokens: 2, thoughtTokens: 3, totalTokens: 92 } } } })",
        "    emit({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })",
        '  }',
        '})',
        '',
      ].join('\n'),
    )
    const proxyHome = join(ROOT, 'proxy-home')
    mkdirSync(proxyHome, { recursive: true })
    const framesLogPath = join(ROOT, 'proxy-frames.log')
    const spool = join(ROOT, 'proxy-spool')
    const requestLines = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'dsh-acp-adapter-test', version: '1.0.0' } } },
      { jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 'session-mock', prompt: [{ type: 'text', text: 'first turn' }] } },
      { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 'session-mock', prompt: [{ type: 'text', text: 'second turn' }] } },
    ].map((frame) => JSON.stringify(frame))
    const proxyEnv = {
      ...process.env,
      DSH_HOME: proxyHome,
      [USAGE_ENV.provider]: 'github-copilot',
      [USAGE_ENV.ref]: 'GITHUB_COPILOT_AGENT_SYSTEM',
      [USAGE_ENV.spool]: spool,
      MOCK_FRAMES_FILE: framesLogPath,
    }
    const proxyResult = spawnSync(process.execPath, [PROXY_PATH, process.execPath, mockAcpPath], {
      cwd: ROOT,
      env: proxyEnv,
      input: `${requestLines.join('\n')}\n`,
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    })
    same(proxyResult.error, undefined, `proxy spawn error: ${proxyResult.error?.message ?? ''} stderr=${proxyResult.stderr ?? ''}`)
    same(proxyResult.status, 0, `proxy exit status (stderr=${proxyResult.stderr ?? ''})`)
    same(proxyResult.signal, null, 'proxy exits normally, not by signal')

    ok(existsSync(framesLogPath), 'mock ACP server wrote its emitted frames log')
    const framesLog = readFileSync(framesLogPath, 'utf8')
    same(proxyResult.stdout, framesLog, 'proxy stdout reproduces every mock ACP frame verbatim, in order')
    const stdoutLines = proxyResult.stdout.split(/\r?\n/).filter((line) => line.length > 0)
    same(stdoutLines.length, 4, 'proxy forwards 4 JSON-RPC frames')
    const forwarded = stdoutLines.map((line) => JSON.parse(line))
    same(forwarded[0].id, 1)
    eq(forwarded[0].result.agentInfo, { name: 'MockCopilotACP', version: '1.2.3' })
    same(forwarded[1].id, 2)
    eq(forwarded[1].result.usage, { inputTokens: 120, outputTokens: 30, cachedReadTokens: 20, cachedWriteTokens: 4, thoughtTokens: 5, totalTokens: 150 })
    same(forwarded[2].method, 'session/update')
    same(forwarded[2].params.update.sessionUpdate, 'usage_update')
    same(forwarded[3].id, 3)
    eq(forwarded[3].result, { stopReason: 'end_turn' }, 'second prompt response omits usage')
    same(forwarded.every((frame) => frame.jsonrpc === '2.0'), true)

    const events = drainUsageEvents(spool)
    same(events.length, 4, 'two prompts emit attempt + outcome each')
    const attemptEvents = events.filter((event) => event.kind === 'attempt')
    const outcomeEvents = events.filter((event) => event.kind === 'outcome')
    same(attemptEvents.length, 2, '2 attempt events spooled')
    same(outcomeEvents.length, 2, '2 outcome events spooled')
    eq(
      events.map((event) => `${event.kind}:${event.requestId}`).sort(),
      ['attempt:2', 'attempt:3', 'outcome:2', 'outcome:3'],
      'spooled events cover attempt/outcome for request ids 2 and 3',
    )
    same(
      events.every((event) => event.providerId === 'github-copilot' && event.ref === 'GITHUB_COPILOT_AGENT_SYSTEM' && typeof event.at === 'number'),
      true,
      'every event carries providerId=github-copilot, ref=GITHUB_COPILOT_AGENT_SYSTEM and at timestamp',
    )
    const attempt2 = attemptEvents.find((event) => event.requestId === '2')
    const attempt3 = attemptEvents.find((event) => event.requestId === '3')
    const outcome2 = outcomeEvents.find((event) => event.requestId === '2')
    const outcome3 = outcomeEvents.find((event) => event.requestId === '3')
    ok(attempt2 !== undefined && attempt3 !== undefined, 'attempts for requests 2 and 3 exist')
    ok(outcome2 !== undefined && outcome3 !== undefined, 'outcomes for requests 2 and 3 exist')
    notOk('usage' in attempt2, 'attempt event has no usage')
    notOk('failure' in attempt2, 'attempt event has no failure')
    notOk('usage' in attempt3, 'attempt event has no usage')
    notOk('failure' in attempt3, 'attempt event has no failure')
    eq(outcome2.usage, { inputTokens: 120, outputTokens: 30, cacheReadTokens: 20, cacheWriteTokens: 4, reasoningTokens: 5 }, 'outcome #2 uses result.usage')
    same(outcome2.completed, true)
    notOk('failure' in outcome2)
    eq(outcome3.usage, { inputTokens: 80, outputTokens: 12, cacheReadTokens: 6, cacheWriteTokens: 2, reasoningTokens: 3 }, 'outcome #3 uses usage_update when response omits usage')
    same(outcome3.completed, true)
    notOk('failure' in outcome3)
    eq(readdirSync(spool), [], 'drainUsageEvents removes every drained .json event')
    eq(drainUsageEvents(spool), [], 'a second drain returns no events')
    eq(drainUsageEvents(join(ROOT, 'never-created-spool')), [], 'draining a nonexistent spool returns []')

    const sink = {
      attempts: [],
      outcomes: [],
      attempt(providerId, ref) {
        this.attempts.push({ providerId, ref })
      },
      outcome(providerId, ref, usage, failure, completed) {
        this.outcomes.push({ providerId, ref, usage, failure, completed })
      },
    }
    const accepted = events.map((event) => dispatchAcpUsageEvent(event, sink))
    eq(accepted, [true, true, true, true], 'all 2 attempts and 2 outcomes accepted by dispatchAcpUsageEvent')
    same(sink.attempts.length, 2)
    same(sink.outcomes.length, 2)
    eq(sink.attempts[0], { providerId: 'github-copilot', ref: 'GITHUB_COPILOT_AGENT_SYSTEM' })
    eq(sink.attempts[1], { providerId: 'github-copilot', ref: 'GITHUB_COPILOT_AGENT_SYSTEM' })
    eq(sink.outcomes[0], {
      providerId: 'github-copilot',
      ref: 'GITHUB_COPILOT_AGENT_SYSTEM',
      usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 20, cacheWriteTokens: 4, reasoningTokens: 5 },
      failure: null,
      completed: true,
    })
    eq(sink.outcomes[1], {
      providerId: 'github-copilot',
      ref: 'GITHUB_COPILOT_AGENT_SYSTEM',
      usage: { inputTokens: 80, outputTokens: 12, cacheReadTokens: 6, cacheWriteTokens: 2, reasoningTokens: 3 },
      failure: null,
      completed: true,
    })
    const totals = sink.outcomes.reduce(
      (sum, outcome) => {
        for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) sum[key] += outcome.usage[key]
        return sum
      },
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
    )
    eq(totals, { inputTokens: 200, outputTokens: 42, cacheReadTokens: 26, cacheWriteTokens: 6, reasoningTokens: 8 })

    const rejectingSink = {
      attempt() { throw new Error('sink.attempt must not be called for a rejected event') },
      outcome() { throw new Error('sink.outcome must not be called for a rejected event') },
    }
    same(dispatchAcpUsageEvent({ providerId: 'claude', ref: 'CLAUDE_AGENT_SYSTEM', kind: 'attempt', requestId: '9' }, rejectingSink), false, 'Claude usage events rejected')
    same(dispatchAcpUsageEvent({ providerId: 'codex', ref: 'CODEX_AGENT_SYSTEM', kind: 'attempt', requestId: '9' }, rejectingSink), false, 'removed codex usage events rejected')
    same(dispatchAcpUsageEvent({ providerId: 'gemini-cli', ref: 'GEMINI_AGENT_SYSTEM', kind: 'outcome', requestId: '9' }, rejectingSink), false, 'removed gemini-cli usage events rejected')
    same(dispatchAcpUsageEvent({ providerId: 'github-copilot', ref: '', kind: 'attempt', requestId: '9' }, rejectingSink), false, 'empty ref rejected')
    same(dispatchAcpUsageEvent({ providerId: 'github-copilot', ref: 'GITHUB_COPILOT_AGENT_SYSTEM', kind: 'telemetry', requestId: '9' }, rejectingSink), false, 'unknown kind rejected')
    same(dispatchAcpUsageEvent(null, rejectingSink), false, 'null event rejected')

    evidence.proxy = {
      exitStatus: proxyResult.status,
      forwardedFrames: stdoutLines.length,
      events: events.map((event) => `${event.kind}:${event.requestId}`).join(','),
      accepted,
      totals,
    }
  })

  // =========================================================================
  // 9. Real probeExternalAgentHandshake probes (github-copilot / codebuddy / kiro)
  // =========================================================================
  await runSection('9. Real probeExternalAgentHandshake success, failure, timeout and kiro missing-CLI paths', async () => {
    const ghSpec = externalAgentSpec('github-copilot')
    const cbSpec = externalAgentSpec('codebuddy')
    const kiroSpec = externalAgentSpec('kiro')
    const ghSystemAccount = systemAccountFor(ghSpec)
    const probeHome = join(ROOT, 'probe-home')
    mkdirSync(probeHome, { recursive: true })

    // 9a. Successful initialize handshake (github-copilot + codebuddy specs).
    const probeMockPath = join(ROOT, 'mock-probe-acp.mjs')
    writeFileSync(
      probeMockPath,
      [
        "import { appendFileSync } from 'node:fs'",
        "import { createInterface } from 'node:readline'",
        "const input = createInterface({ input: process.stdin, crlfDelay: Infinity })",
        "input.on('line', (line) => {",
        '  let msg',
        '  try { msg = JSON.parse(line) } catch { return }',
        "  if (typeof process.env.MOCK_INIT_LOG === 'string' && process.env.MOCK_INIT_LOG.length > 0) appendFileSync(process.env.MOCK_INIT_LOG, line + '\\n')",
        "  if (msg.method !== 'initialize') return",
        "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'MockCopilotACP', version: '1.2.3' } } }) + '\\n')",
        '})',
        '',
      ].join('\n'),
    )
    const initLog = join(ROOT, 'probe-initialize.log')
    const probeEnv = { ...process.env, DSH_HOME: probeHome, MOCK_INIT_LOG: initLog }
    const successEntry = { command: process.execPath, accounts: [ghSystemAccount], active: 'system' }
    const success = await probeExternalAgentHandshake(
      { ...ghSpec, acpArgs: [probeMockPath] },
      successEntry,
      ghSystemAccount,
      { env: probeEnv, platform: process.platform, timeoutMs: 15000 },
    )
    same(success.ok, true, `probe should succeed; got ${JSON.stringify(success)}`)
    same(success.agentName, 'MockCopilotACP')
    same(success.agentVersion, '1.2.3')
    same(typeof success.elapsedMs, 'number')
    ok(Number.isFinite(success.elapsedMs) && success.elapsedMs >= 0, `elapsedMs >= 0; got ${success.elapsedMs}`)
    same(success.protocolVersion, 1)
    same(success.command, process.execPath)
    same(success.source, 'custom')
    notOk('error' in success)
    ok(existsSync(initLog), 'probe sent an initialize frame to child')
    const initLines = readFileSync(initLog, 'utf8').split(/\r?\n/).filter((line) => line.length > 0)
    same(initLines.length, 1, 'probe sends exactly one initialize request')
    const initMsg = JSON.parse(initLines[0])
    same(initMsg.jsonrpc, '2.0')
    same(initMsg.id, 1)
    same(initMsg.method, 'initialize')
    same(initMsg.params.protocolVersion, 1)
    eq(initMsg.params.clientCapabilities, {})
    same(initMsg.params.clientInfo.name, 'dsh-provider-hub')

    // codebuddy spec also completes the real handshake.
    const cbInitLog = join(ROOT, 'probe-codebuddy-initialize.log')
    const cbSuccess = await probeExternalAgentHandshake(
      { ...cbSpec, acpArgs: [probeMockPath] },
      successEntry,
      ghSystemAccount,
      { env: { ...probeEnv, MOCK_INIT_LOG: cbInitLog }, platform: process.platform, timeoutMs: 15000 },
    )
    same(cbSuccess.ok, true, `codebuddy probe should succeed; got ${JSON.stringify(cbSuccess)}`)
    same(cbSuccess.agentName, 'MockCopilotACP')
    same(cbSuccess.agentVersion, '1.2.3')
    ok(cbSuccess.elapsedMs >= 0)
    same(cbSuccess.source, 'custom')

    evidence.probe = {
      ok: success.ok,
      agentName: success.agentName,
      agentVersion: success.agentVersion,
      elapsedMs: success.elapsedMs,
      protocolVersion: success.protocolVersion,
    }

    // 9b. Script exits immediately with non-zero code.
    const failProbePath = join(ROOT, 'fail-probe-acp.mjs')
    writeFileSync(failProbePath, ["process.stderr.write('mock probe refused to start: missing credentials\\n')", 'process.exit(7)', ''].join('\n'))
    const failed = await probeExternalAgentHandshake(
      { ...ghSpec, acpArgs: [failProbePath] },
      successEntry,
      ghSystemAccount,
      { env: { ...probeEnv, MOCK_INIT_LOG: '' }, platform: process.platform, timeoutMs: 15000 },
    )
    same(failed.ok, false)
    same(typeof failed.error, 'string')
    includes(failed.error, 'exit 7', 'failure error reports child exit code 7')
    includes(failed.error, 'mock probe refused', 'failure error includes child stderr')
    ok(Number.isFinite(failed.elapsedMs) && failed.elapsedMs >= 0)
    same(failed.source, 'custom')
    same(failed.command, process.execPath)

    // 9c. JSON-RPC error response to initialize.
    const rpcErrorPath = join(ROOT, 'rpc-error-probe-acp.mjs')
    writeFileSync(
      rpcErrorPath,
      [
        "import { createInterface } from 'node:readline'",
        "const input = createInterface({ input: process.stdin, crlfDelay: Infinity })",
        "input.on('line', (line) => {",
        '  const msg = JSON.parse(line)',
        "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'mock init failure' } }) + '\\n')",
        '})',
        '',
      ].join('\n'),
    )
    const rpcFailure = await probeExternalAgentHandshake(
      { ...ghSpec, acpArgs: [rpcErrorPath] },
      successEntry,
      ghSystemAccount,
      { env: probeEnv, platform: process.platform, timeoutMs: 15000 },
    )
    same(rpcFailure.ok, false)
    includes(rpcFailure.error, 'ACP 错误 -32603')
    includes(rpcFailure.error, 'mock init failure')
    ok(rpcFailure.elapsedMs >= 0)

    // 9d. kiro binary-only missing -> immediate ok:false without spawning.
    const kiroMissing = await probeExternalAgentHandshake(
      kiroSpec,
      { command: '', accounts: [systemAccountFor(kiroSpec)], active: 'system' },
      systemAccountFor(kiroSpec),
      { env: launchEnv(), platform: process.platform, timeoutMs: 1000 },
    )
    same(kiroMissing.ok, false)
    same(kiroMissing.source, 'missing')
    same(kiroMissing.elapsedMs, 0)
    same(kiroMissing.command, process.platform === 'win32' ? 'kiro-cli.exe' : 'kiro-cli')
    includes(kiroMissing.error, '未检测到')
    includes(kiroMissing.error, 'kiro-cli / kiro')

    // 9e. Timeout when the child never answers initialize.
    const hangProbePath = join(ROOT, 'hang-probe-acp.mjs')
    writeFileSync(
      hangProbePath,
      [
        "import { createInterface } from 'node:readline'",
        "const input = createInterface({ input: process.stdin, crlfDelay: Infinity })",
        "input.on('line', () => {})",
        'setInterval(() => {}, 1000)',
        '',
      ].join('\n'),
    )
    const timeoutStarted = Date.now()
    const timedOut = await probeExternalAgentHandshake(
      { ...ghSpec, acpArgs: [hangProbePath] },
      successEntry,
      ghSystemAccount,
      { env: probeEnv, platform: process.platform, timeoutMs: 400 },
    )
    const elapsedLimit = Date.now() - timeoutStarted
    same(timedOut.ok, false)
    includes(timedOut.error, 'ACP initialize 握手超时（400 ms）')
    ok(timedOut.elapsedMs >= 300, `timeout probe elapsedMs reflects ~400 ms; got ${timedOut.elapsedMs}`)
    ok(elapsedLimit >= 350, `timeout probe wall time >= ~350 ms; got ${elapsedLimit}`)
    await sleep(150)
  })

  // =========================================================================
  // 10. listExternalAgentUsageProviders
  // =========================================================================
  await runSection('10. listExternalAgentUsageProviders lists only enabled external Agent Providers', async () => {
    const listHome = join(ROOT, 'list-home')
    const listCopilotHome = join(ROOT, 'list-auth', 'copilot')
    mkdirSync(listHome, { recursive: true })
    mkdirSync(listCopilotHome, { recursive: true })
    writeFileSync(
      join(listCopilotHome, 'config.json'),
      JSON.stringify({
        last_logged_in_user: { login: 'octocat-list' },
        copilot_tokens: { secret: 'list-secret-must-not-leak' },
      }),
    )
    const listEnv = launchEnv({
      DSH_HOME: listHome,
      COPILOT_HOME: listCopilotHome,
      CODEBUDDY_CONFIG_DIR: join(listHome, 'codebuddy-config'),
      KIRO_HOME: join(listHome, 'kiro-home'),
      XDG_DATA_HOME: join(listHome, 'xdg-data'),
    })
    const platform = process.platform

    eq(listExternalAgentUsageProviders(defaultExternalAgentStore(), listEnv, platform), [], 'empty store lists nothing')

    let listStore = defaultExternalAgentStore()
    listStore = mutateExternalAgentStore(listStore, { action: 'enable', provider: 'github-copilot' }, listEnv)
    listStore = mutateExternalAgentStore(listStore, { action: 'add-account', provider: 'github-copilot', id: 'work', label: 'Work' }, listEnv)
    listStore = mutateExternalAgentStore(listStore, { action: 'activate', provider: 'github-copilot', accountId: 'work' }, listEnv)
    listStore = mutateExternalAgentStore(listStore, { action: 'enable', provider: 'codebuddy' }, listEnv)
    listStore = mutateExternalAgentStore(listStore, { action: 'add-account', provider: 'codebuddy', id: 'main', label: 'Main' }, listEnv)
    listStore = mutateExternalAgentStore(listStore, { action: 'enable', provider: 'auggie' }, listEnv)
    listStore = mutateExternalAgentStore(listStore, { action: 'add-account', provider: 'auggie', id: 'primary', label: 'Primary' }, listEnv)
    // Enabled provider with 0 accounts is omitted from usage rows.
    listStore = mutateExternalAgentStore(listStore, { action: 'enable', provider: 'devin' }, listEnv)

    const rowsAll = listExternalAgentUsageProviders(listStore, listEnv, platform)
    eq(rowsAll.map((row) => row.id), ['github-copilot', 'codebuddy', 'auggie'], 'only enabled providers with accounts listed, in registry order')
    const ghRow = rowsAll.find((row) => row.id === 'github-copilot')
    eq(ghRow, {
      id: 'github-copilot',
      name: 'GitHub Copilot',
      catalog: false,
      balanceKind: 'github-copilot',
      activeRef: 'GITHUB_COPILOT_AGENT_WORK',
      accounts: [
        { id: 'host', ref: 'GITHUB_COPILOT_AGENT_SYSTEM', label: 'octocat-list', active: false },
        { id: 'work', ref: 'GITHUB_COPILOT_AGENT_WORK', label: 'Work', active: true },
      ],
      usageOnly: true,
    })
    const cbRow = rowsAll.find((row) => row.id === 'codebuddy')
    eq(cbRow, {
      id: 'codebuddy',
      name: 'CodeBuddy / WorkBuddy Code',
      catalog: false,
      balanceKind: 'codebuddy',
      activeRef: 'CODEBUDDY_AGENT_MAIN',
      accounts: [{ id: 'main', ref: 'CODEBUDDY_AGENT_MAIN', label: 'Main', active: true }],
      usageOnly: true,
    })
    const auggieRow = rowsAll.find((row) => row.id === 'auggie')
    eq(auggieRow, {
      id: 'auggie',
      name: 'Auggie CLI',
      catalog: false,
      balanceKind: 'auggie',
      activeRef: 'AUGGIE_AGENT_PRIMARY',
      accounts: [{ id: 'primary', ref: 'AUGGIE_AGENT_PRIMARY', label: 'Primary', active: true }],
      usageOnly: true,
    })
    excludes(JSON.stringify(rowsAll), 'list-secret-must-not-leak', 'usage provider rows must not leak account secrets')

    // Disable auggie -> it disappears.
    const withoutAuggie = mutateExternalAgentStore(listStore, { action: 'disable', provider: 'auggie' }, listEnv)
    notOk('auggie' in withoutAuggie.providers)
    eq(listExternalAgentUsageProviders(withoutAuggie, listEnv, platform).map((row) => row.id), ['github-copilot', 'codebuddy'])

    // Stored enabled:false entry is not listed even when present in the store.
    const withExplicitDisabled = {
      ...withoutAuggie,
      providers: {
        ...withoutAuggie.providers,
        kiro: { enabled: false, command: '', active: 'system', accounts: [systemAccountFor(kiroSpec())] },
      },
    }
    eq(Object.keys(withExplicitDisabled.providers).sort(), ['codebuddy', 'devin', 'github-copilot', 'kiro'])
    eq(listExternalAgentUsageProviders(withExplicitDisabled, listEnv, platform).map((row) => row.id), ['github-copilot', 'codebuddy'], 'enabled:false providers excluded')

    saveExternalAgentStore(withExplicitDisabled, listEnv)
    eq(listExternalAgentUsageProviders(loadExternalAgentStore(listEnv), listEnv, platform).map((row) => row.id), ['github-copilot', 'codebuddy'])

    // Removed providers are ignored even if injected into an unvalidated store.
    const injectedStore = {
      version: 1,
      providers: {
        codex: { enabled: true, command: '', active: 'system', accounts: [{ id: 'system', label: SYSTEM_ACCOUNT_LABEL, system: true, home: '', usageRef: 'CODEX_AGENT_SYSTEM' }] },
        cursor: { enabled: true, command: '', active: 'system', accounts: [{ id: 'system', label: SYSTEM_ACCOUNT_LABEL, system: true, home: '', usageRef: 'CURSOR_AGENT_SYSTEM' }] },
      },
      managedRouteKeys: [],
    }
    eq(listExternalAgentUsageProviders(injectedStore, listEnv, platform), [], 'removed codex/cursor providers are ignored by usage list')

    // Disable all enabled providers -> [].
    const withoutCodebuddy = mutateExternalAgentStore(withExplicitDisabled, { action: 'disable', provider: 'codebuddy' }, listEnv)
    eq(listExternalAgentUsageProviders(withoutCodebuddy, listEnv, platform).map((row) => row.id), ['github-copilot'])
    const withoutCopilot = mutateExternalAgentStore(withoutCodebuddy, { action: 'disable', provider: 'github-copilot' }, listEnv)
    eq(listExternalAgentUsageProviders(withoutCopilot, listEnv, platform), [])

    evidence.usageProviders = { enabled: rowsAll.map((row) => row.id), afterDisableAuggie: ['github-copilot', 'codebuddy'], afterDisableAll: [] }
  })

  // =========================================================================
  // 11. Agent icon catalog IDs: Grok Build profiles, Antigravity projectGoogleAcp,
  //     and all 12 Agent Provider catalogIds present in dsh-acp-adapter icons.json
  // =========================================================================
  await runSection('11. Grok / Antigravity catalogIds and 12 Agent Provider icon keys', async () => {
    // 11a. agent-accounts.js buildUpstreamConfig: primary + secondary Grok accounts
    // both use catalogId 'grok-build' (runtime 'grok'), never legacy 'grok-acp'.
    const grokMainHome = join(ROOT, 'grok-home-main')
    const grokWorkHome = join(ROOT, 'grok-home-work')
    mkdirSync(grokMainHome, { recursive: true })
    mkdirSync(grokWorkHome, { recursive: true })
    const grokSettings = { command: '/opt/grok/bin/grok' }
    const grokStore = {
      version: 1,
      accounts: [
        { id: 'grok-primary', label: 'Main', home: grokMainHome, active: true },
        { id: 'grok-work', label: 'Work', home: grokWorkHome, active: false },
      ],
    }
    const grokCurrent = {
      agents: {
        grok: { name: 'stale grok', catalogId: 'grok-acp', runtime: 'grok-acp' },
        'grok-stale': { name: 'stale', catalogId: 'grok-acp' },
        'my-custom': { name: 'Mine', catalogId: 'my-custom', runtime: 'custom' },
      },
      aiApproval: true,
      customTop: 7,
    }
    const grokBaseline = structuredClone(grokCurrent)
    const grokProjected = buildUpstreamConfig(grokCurrent, grokSettings, grokStore)
    const grokMain = grokProjected.agents.grok
    ok(grokMain !== undefined, 'buildUpstreamConfig projects single active grok profile')
    same(grokProjected.agents['grok-work'], undefined, 'inactive grok-work account is not projected as a secondary route')
    same(grokMain.catalogId, 'grok-build', 'primary agents.grok.catalogId is grok-build')
    same(grokMain.runtime, 'grok', 'primary agents.grok.runtime is grok')
    notOk(Object.prototype.hasOwnProperty.call(grokMain, 'accountGroup'), 'single-route grok profile does not need accountGroup')
    notOk(grokMain.catalogId === 'grok-acp', 'Grok profile no longer falls back to grok-acp terminal icon')
    same(grokMain.name, 'Grok Build · Main')
    same(grokMain.command, process.execPath)
    same(grokMain.args[0], fileURLToPath(new URL('../../dist/grok-acp-proxy.js', import.meta.url)))
    same(grokMain.args[1], grokSettings.command)
    eq(grokMain.args.slice(2), ['--allow', 'MCPTool(dshteam_*__*)', 'agent', '--no-leader', 'stdio'])
    same(grokMain.env.GROK_HOME, grokMainHome)
    same(grokMain.env.GROK_SUBAGENTS, '0')
    same(grokProjected.agents['grok-stale'], undefined, 'stale grok-* profiles are removed')
    eq(grokProjected.agents['my-custom'], grokBaseline.agents['my-custom'], 'non-Grok profiles preserved verbatim')
    eq(grokCurrent, grokBaseline, 'buildUpstreamConfig does not mutate its input')
    same(grokProjected.aiApproval, true)
    same(grokProjected.handoffHistoryTool, true)
    same(grokProjected.customTop, 7)

    // 11b. google-agent.js projectGoogleAcp with isolated active account and a mock configEditor.
    // No real agy spawn: the isolated account path avoids the system status() probe.
    const googleHome = join(ROOT, 'google-project-home')
    const googleAccountDir = join(ROOT, 'google-accounts', 'iso-1')
    mkdirSync(googleHome, { recursive: true })
    mkdirSync(googleAccountDir, { recursive: true })
    writeFileSync(
      join(googleHome, 'provider-google-accounts.json'),
      JSON.stringify({
        version: 1,
        accounts: [{ id: 'iso-1', dir: googleAccountDir, email: 'iso@example.com', label: 'Iso', alias: 'Work', active: true }],
        active: 'iso-1',
      }),
    )
    const fakeAgyCommand = join(ROOT, 'must-not-spawn-agy.exe')
    const googleEntry = { options: { id: 'dsh-acp-adapter' } }
    const googleCurrent = {
      agents: {
        'my-custom': { name: 'Mine', catalogId: 'my-custom' },
        'grok-build': { name: 'Grok', catalogId: 'grok-build', runtime: 'grok' },
        'google-ai-plan': {
          name: 'Stale Antigravity',
          runtime: 'antigravity',
          defaultReasoningEffort: 'medium',
          modelDefaultReasoningEfforts: { 'gemini-3-pro': 'medium' },
        },
      },
      aiApproval: true,
      customTop: 7,
    }
    const googleBaseline = structuredClone(googleCurrent)
    const googleEdits = []
    const googleEditor = {
      entries: () => [googleEntry],
      edit: async (entry, updater) => {
        const next = updater(structuredClone(googleCurrent))
        googleEdits.push({ entry, next })
        return next
      },
    }
    const googleCtx = {
      get: (name) => (name === 'configEditor' ? googleEditor : undefined),
    }
    const previousDshHome = process.env.DSH_HOME
    process.env.DSH_HOME = googleHome
    let googleProjectedResult
    try {
      googleProjectedResult = await projectGoogleAcp(googleCtx, fakeAgyCommand)
    } finally {
      if (previousDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousDshHome
    }
    same(googleProjectedResult, true, 'projectGoogleAcp returns true with a mock configEditor and isolated account')
    same(googleEdits.length, 1, 'mock configEditor.edit called once')
    same(googleEdits[0]?.entry, googleEntry)
    const googleNext = googleEdits[0].next
    const googleProfile = googleNext.agents['google-ai-plan']
    ok(googleProfile !== undefined, 'projectGoogleAcp writes agents["google-ai-plan"]')
    same(googleProfile.catalogId, 'antigravity-acp', 'Antigravity catalogId is antigravity-acp')
    same(googleProfile.runtime, 'antigravity', 'Antigravity runtime is antigravity')
    notOk(googleProfile.catalogId === 'google-ai-plan' || googleProfile.catalogId === 'agy-acp', 'Antigravity does not use an icon-missing fallback catalogId')
    same(googleProfile.name, 'Antigravity · Work')
    same(googleProfile.command, process.execPath)
    same(googleProfile.args[0], fileURLToPath(new URL('../../dist/agy-acp-proxy.js', import.meta.url)))
    same(googleProfile.args[1], fakeAgyCommand)
    eq(googleProfile.args.slice(2), [
      'acp',
      '--disable-telemetry',
      '--include-default-customizations=false',
      '--gemini-dir',
      join(googleAccountDir, '.gemini'),
      '--app-data-dir',
      'antigravity-cli',
    ])
    same(googleProfile.env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true')
    same(googleProfile.env[USAGE_ENV.provider], 'google-ai-plan')
    same(googleProfile.env[USAGE_ENV.ref], 'GOOGLE_AI_PLAN_ISO_1')
    same(googleProfile.env[USAGE_ENV.spool], join(googleHome, 'storages', 'provider-accounts', 'acp-pending'))
    same(googleProfile.env.DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS, '1')
    same(googleProfile.env.HOME, googleAccountDir)
    same(googleProfile.env.USERPROFILE, googleAccountDir)
    same(googleProfile.env.ANTIGRAVITY_GEMINI_DIR, join(googleAccountDir, '.gemini'))
    same(googleProfile.env.ANTIGRAVITY_APP_DATA_DIR, join(googleAccountDir, '.app'))
    same(googleProfile.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
    same(googleProfile.loginHint, `agy acp --login（隔离目录 ${googleAccountDir}）`)
    same(googleProfile.defaultReasoningEffort, 'medium', 'projectGoogleAcp preserves defaultReasoningEffort on re-projection')
    eq(googleProfile.modelDefaultReasoningEfforts, { 'gemini-3-pro': 'medium' }, 'projectGoogleAcp preserves modelDefaultReasoningEfforts on re-projection')
    notOk(
      googleProfile.modelDefaultReasoningEfforts === googleCurrent.agents['google-ai-plan'].modelDefaultReasoningEfforts,
      'projectGoogleAcp copies the preserved modelDefaultReasoningEfforts map',
    )
    eq(googleNext.agents['my-custom'], googleBaseline.agents['my-custom'], 'projectGoogleAcp preserves other agent profiles')
    eq(googleNext.agents['grok-build'], googleBaseline.agents['grok-build'], 'projectGoogleAcp preserves grok-build profile')
    same(googleNext.aiApproval, true)
    same(googleNext.customTop, 7)
    eq(googleCurrent, googleBaseline, 'projectGoogleAcp does not mutate its input current config')
    eq(googleCurrent.agents['google-ai-plan'], googleBaseline.agents['google-ai-plan'], 'projectGoogleAcp leaves the existing profile object untouched in the input config')

    // 11c. All 12 projected Agent Provider catalogIds hit the icon manifest
    // shipped by dsh-acp-adapter: icons.json in a local checkout, or the
    // published package's sources.json provenance map (no inline SVGs).
    const packageRoot = here('../../')
    const iconDirs = [
      join(packageRoot, 'node_modules', '@sirnple', 'dsh-acp-adapter', 'assets', 'agent-icons'),
      join(packageRoot, '..', 'dsh-acp-adapter', 'assets', 'agent-icons'),
    ]
    const iconManifestCandidates = [
      ...iconDirs.map((dir) => ({ kind: 'icons', file: join(dir, 'icons.json') })),
      ...iconDirs.map((dir) => ({ kind: 'sources', file: join(dir, 'sources.json') })),
    ]
    const iconManifestMatch = iconManifestCandidates.find((candidate) => existsSync(candidate.file))
    ok(iconManifestMatch !== undefined, `dsh-acp-adapter icon manifest exists (checked ${iconManifestCandidates.map((candidate) => candidate.file).join(' | ')})`)
    const usesSourcesManifest = iconManifestMatch?.kind === 'sources'
    const iconManifestName = usesSourcesManifest ? 'sources.json' : 'icons.json'
    const iconKeys = iconManifestMatch === undefined ? {} : JSON.parse(readFileSync(iconManifestMatch.file, 'utf8'))
    ok(iconKeys !== null && typeof iconKeys === 'object' && !Array.isArray(iconKeys), `${iconManifestName} is a key -> entry map`)
    const expectedIconCatalogIds = [
      'grok-build',
      'antigravity-acp',
      'github-copilot-cli',
      'codebuddy-code',
      'kiro',
      'devin',
      'qoder',
      'auggie',
      'amp-acp',
      'factory-droid',
      'junie',
      'muse-code',
    ]
    const projectedCatalogIds = [
      grokMain.catalogId,
      googleProfile.catalogId,
      ...EXTERNAL_AGENT_SPECS.map((spec) => spec.catalogId),
    ]
    same(new Set(projectedCatalogIds).size, 12, 'exactly 12 distinct projected Agent Provider catalogIds')
    eq([...new Set(projectedCatalogIds)].sort(), [...expectedIconCatalogIds].sort(), 'projected catalogIds match the expected 12 (grok-build, antigravity-acp + 10 external specs)')
    for (const catalogId of new Set(projectedCatalogIds)) {
      ok(Object.prototype.hasOwnProperty.call(iconKeys, catalogId), `${iconManifestName} contains key "${catalogId}"`)
      const entry = iconKeys[catalogId]
      if (usesSourcesManifest) {
        ok(entry !== null && typeof entry === 'object' && !Array.isArray(entry), `sources.json["${catalogId}"] is an icon source object`)
        ok(typeof entry?.source === 'string' && entry.source.trim().length > 0, `sources.json["${catalogId}"].source is a non-empty string`)
        ok(typeof entry?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.sha256), `sources.json["${catalogId}"].sha256 is a 64-hex digest`)
      } else {
        ok(typeof entry === 'string' && entry.trim().startsWith('<svg'), `icons.json["${catalogId}"] is inline SVG source`)
        includes(entry, '</svg>', `icons.json["${catalogId}"] closes its svg`)
      }
    }
    same(iconKeys['grok-acp'], undefined, `${iconManifestName} has no legacy grok-acp key used by Grok profiles`)
    for (const spec of EXTERNAL_AGENT_SPECS) {
      ok(expectedIconCatalogIds.includes(spec.catalogId), `${spec.id} catalogId ${spec.catalogId} included in icon expectations`)
    }
    evidence.icons = {
      iconsPath: iconManifestMatch?.file,
      manifestKind: usesSourcesManifest ? 'sources' : 'icons',
      distinctCatalogIds: new Set(projectedCatalogIds).size,
      catalogIds: [...new Set(projectedCatalogIds)],
      iconMapKeyCount: Object.keys(iconKeys).length,
      grokCatalogId: grokMain.catalogId,
      antigravityCatalogId: googleProfile.catalogId,
    }
  })

  // =========================================================================
  // 12. Real zero-network ACP authenticate login lifecycle (CodeBuddy)
  // =========================================================================
  await runSection('12. startExternalAcpLoginJob (CodeBuddy ACP authenticate, authUrl, commit, cancel, error)', async () => {
    const loginRoot = join(ROOT, 'acp-login-home')
    mkdirSync(loginRoot, { recursive: true })
    const loginEnv = launchEnv({ DSH_HOME: loginRoot })
    const cbSpec = externalAgentSpec('codebuddy')
    ok(Array.isArray(cbSpec.acpAuthMethods) && cbSpec.acpAuthMethods.length === 4, 'codebuddy declares 4 ACP auth methods')

    // Mock ACP server supporting initialize + authenticate + authUrl notification + auth file write.
    const mockAcpAuth = join(ROOT, 'mock-codebuddy-acp-auth.mjs')
    writeFileSync(
      mockAcpAuth,
      [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        "import { createInterface } from 'node:readline'",
        "const mode = process.env.MOCK_AUTH_MODE || 'ok'",
        "const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })",
        "rl.on('line', (line) => {",
        '  let msg',
        '  try { msg = JSON.parse(line) } catch { return }',
        "  if (msg.method === 'initialize') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: 'internal', name: 'Login with WeChat' }, { id: 'external', name: 'Login with Google/Github' }] } }) + '\\n')",
        '    return',
        '  }',
        "  if (msg.method === 'authenticate') {",
        "    const methodId = msg.params?.methodId || ''",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '_codebuddy.ai/authUrl', params: { authUrl: `https://codebuddy.test/oauth?method=${methodId}` } }) + '\\n')",
        "    if (mode === 'hang') return",
        "    if (mode === 'fail') {",
        "      setTimeout(() => { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'user declined login' } }) + '\\n') }, 80)",
        '      return',
        '    }',
        '    setTimeout(() => {',
        "      const home = process.env.USERPROFILE || process.env.HOME || ''",
        "      const authDir = process.platform === 'win32'",
        "        ? join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')",
        "        : process.platform === 'darwin'",
        "          ? join(home, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth')",
        "          : join(home, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')",
        '      mkdirSync(authDir, { recursive: true })',
        "      writeFileSync(join(authDir, 'mockhash.info'), 'mock-session')",
        "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { _meta: { 'codebuddy.ai/userinfo': { userId: 'u1', userName: 'alice', userNickname: 'Alice CB', authType: methodId } } } }) + '\\n')",
        '    }, 150)',
        '  }',
        '})',
        '',
      ].join('\n'),
    )

    // 12a. Successful new-account ACP login captures authUrl, writes auth file in isolated HOME, and commits account.
    let committedPayload = null
    const okJob = startExternalAcpLoginJob({
      spec: cbSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      methodId: 'external',
      env: { ...loginEnv, MOCK_AUTH_MODE: 'ok' },
      launchOverride: { command: process.execPath, args: [mockAcpAuth], source: 'custom', cliPresent: true },
      onComplete: async (payload) => {
        committedPayload = payload
        return { label: payload.rawLabel || payload.publicName }
      },
    })
    const initial = await okJob.waitInitial(2000)
    same(initial.authUrl, 'https://codebuddy.test/oauth?method=external', 'waitInitial captures authUrl notification')
    same(initial.methodId, 'external')
    const deadline = Date.now() + 4000
    while (okJob.status === 'waiting' && Date.now() < deadline) await sleep(50)
    same(okJob.status, 'authenticated', `expected authenticated; got ${JSON.stringify(okJob.snapshot())}`)
    ok(committedPayload !== null && committedPayload.isNew === true)
    same(committedPayload.publicName, 'Alice CB')
    same(okJob.snapshot().accountLabel, 'Alice CB')
    same(committedPayload.identityKey, 'uid:u1', 'ACP login payload carries public identityKey')
    const persistedCb = { ...committedPayload.targetAccount, identityKey: committedPayload.identityKey }
    same(persistedCb.identityKey, 'uid:u1', 'identityKey can be persisted on the committed account')
    eq(inspectExternalAccountAuth(cbSpec, committedPayload.targetAccount, loginEnv, process.platform), { authPresent: true }, 'isolated CodeBuddy auth file detected after ACP login')

    // 12b. Cancelling mid-login kills child and removes temporary isolated directory.
    const cancelJob = startExternalAcpLoginJob({
      spec: cbSpec,
      entry: { enabled: true, command: '', active: '', accounts: [committedPayload.targetAccount] },
      label: 'To Cancel',
      methodId: 'internal',
      env: { ...loginEnv, MOCK_AUTH_MODE: 'hang' },
      launchOverride: { command: process.execPath, args: [mockAcpAuth], source: 'custom', cliPresent: true },
    })
    const cancelInitial = await cancelJob.waitInitial(2000)
    same(cancelInitial.status, 'waiting')
    same(cancelInitial.authUrl, 'https://codebuddy.test/oauth?method=internal')
    const cancelTempDir = join(loginRoot, 'provider-agent-auth', 'codebuddy', cancelInitial.accountId)
    ok(existsSync(cancelTempDir), 'temp isolated dir created during pending login')
    cancelJob.cancel()
    same(cancelJob.status, 'cancelled')
    notOk(existsSync(cancelTempDir), 'cancelling pending new-account login cleans up temp dir')

    // 12c. Failed ACP authenticate cleans up temporary isolated directory and surfaces error.
    const failJob = startExternalAcpLoginJob({
      spec: cbSpec,
      entry: { enabled: true, command: '', active: '', accounts: [committedPayload.targetAccount] },
      label: 'Will Fail',
      methodId: 'iOA',
      env: { ...loginEnv, MOCK_AUTH_MODE: 'fail' },
      launchOverride: { command: process.execPath, args: [mockAcpAuth], source: 'custom', cliPresent: true },
    })
    const failAccountId = failJob.snapshot().accountId
    const failDeadline = Date.now() + 4000
    while (failJob.status === 'waiting' && Date.now() < failDeadline) await sleep(50)
    same(failJob.status, 'failed')
    includes(failJob.snapshot().error, 'user declined login')
    notOk(existsSync(join(loginRoot, 'provider-agent-auth', 'codebuddy', failAccountId)), 'failed new-account login cleans up temp dir')

    // 12d. extractDeviceCodeFromText parses device codes cleanly across vendor formats.
    same(extractDeviceCodeFromText('! First copy your one-time code: ABCD-1234\nOpen https://github.com/login/device'), 'ABCD-1234')
    same(extractDeviceCodeFromText('\x1b[1mVerification code: WXYZ-9876\x1b[0m'), 'WXYZ-9876')
    same(extractDeviceCodeFromText('Enter code QWER-TYUI at https://auth.meta.com/oauth/device/'), 'QWER-TYUI')
    same(extractDeviceCodeFromText('no code here 2026-12-28'), '')

    // 12d-2. An auth URL split across stderr chunks is extracted from the full
    // accumulated text before the bounded stderr buffer truncates it.
    const mockStderrSplit = join(ROOT, 'mock-codebuddy-acp-stderr-split.mjs')
    writeFileSync(
      mockStderrSplit,
      [
        "process.stderr.write('Open htt')",
        "setTimeout(() => { process.stderr.write('ps://codebuddy.test/oauth?split=1\\n'); process.stderr.write('X'.repeat(2000)) }, 60)",
        'setInterval(() => {}, 1000)',
        '',
      ].join('\n'),
    )
    const splitJob = startExternalAcpLoginJob({
      spec: cbSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Split Stderr',
      methodId: 'external',
      env: loginEnv,
      launchOverride: { command: process.execPath, args: [mockStderrSplit], source: 'custom', cliPresent: true },
    })
    const splitInitial = await splitJob.waitInitial(2000)
    same(splitInitial.authUrl, 'https://codebuddy.test/oauth?split=1', 'stderr auth URL split across chunks is extracted from the full accumulated text')
    splitJob.cancel()

    // 12e. startExternalLoginFlowJob cli-device (GitHub Copilot): captures deviceCode + authUrl, commits only after exit 0.
    const mockCliDevice = join(ROOT, 'mock-cli-device.mjs')
    writeFileSync(
      mockCliDevice,
      [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        "const mode = process.env.MOCK_DEVICE_MODE || 'ok'",
        "process.stdout.write('Please visit https://github.com/login/device and enter one-time code: EFGH-5678\\n')",
        "if (mode === 'hang') { setInterval(() => {}, 1000) } else if (mode === 'fail') { setTimeout(() => { process.stderr.write('device code expired\\n'); process.exit(2) }, 80) } else {",
        '  setTimeout(() => {',
        "    const home = process.env.COPILOT_HOME || ''",
        '    mkdirSync(home, { recursive: true })',
        "    writeFileSync(join(home, 'config.json'), JSON.stringify({ last_logged_in_user: { login: 'octodev' } }))",
        '    process.exit(0)',
        '  }, 150)',
        '}',
        '',
      ].join('\n'),
    )
    const ghSpec = externalAgentSpec('github-copilot')
    let ghCommitted = null
    const ghFlow = startExternalLoginFlowJob({
      spec: ghSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      env: { ...loginEnv, MOCK_DEVICE_MODE: 'ok' },
      launchOverride: { command: process.execPath, args: [mockCliDevice], source: 'custom', cliPresent: true },
      onComplete: async (payload) => {
        ghCommitted = payload
        return { label: payload.rawLabel || payload.publicName || 'GitHub Copilot' }
      },
    })
    const ghInit = await ghFlow.waitInitial(2000)
    same(ghInit.strategy, 'cli-device')
    same(ghInit.autoOpensBrowser, false)
    same(ghInit.deviceCode, 'EFGH-5678', 'cli-device extracts deviceCode')
    same(ghInit.authUrl, 'https://github.com/login/device', 'cli-device extracts authUrl')
    const ghDeadline = Date.now() + 4000
    while (ghFlow.status === 'waiting' && Date.now() < ghDeadline) await sleep(50)
    same(ghFlow.status, 'authenticated', `expected cli-device authenticated; got ${JSON.stringify(ghFlow.snapshot())}`)
    ok(ghCommitted !== null && ghCommitted.isNew === true)
    same(ghCommitted.publicName, 'octodev', 'cli-device reads non-secret Copilot public login name')

    // Cancel cli-device cleans up temp dir.
    const ghCancel = startExternalLoginFlowJob({
      spec: ghSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Cancel Device',
      env: { ...loginEnv, MOCK_DEVICE_MODE: 'hang' },
      launchOverride: { command: process.execPath, args: [mockCliDevice], source: 'custom', cliPresent: true },
    })
    const ghCancelInit = await ghCancel.waitInitial(2000)
    same(ghCancelInit.deviceCode, 'EFGH-5678')
    const ghCancelDir = join(loginRoot, 'provider-agent-auth', 'github-copilot', ghCancelInit.accountId)
    ok(existsSync(ghCancelDir), 'cli-device temp dir exists while waiting')
    ghCancel.cancel()
    same(ghCancel.status, 'cancelled')
    notOk(existsSync(ghCancelDir), 'cli-device cancel removes temp dir')

    // 12f. startExternalLoginFlowJob cli-browser (Kiro browser method): autoOpensBrowser=true, exit 0 commits, failure cleans up.
    const mockCliBrowser = join(ROOT, 'mock-cli-browser.mjs')
    writeFileSync(
      mockCliBrowser,
      [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        "const mode = process.env.MOCK_BROWSER_MODE || 'ok'",
        "process.stdout.write('Opening browser: https://kiro.test/oauth/start\\n')",
        "if (mode === 'fail') { setTimeout(() => { process.stderr.write('callback cancelled\\n'); process.exit(1) }, 80) } else {",
        '  setTimeout(() => {',
        "    const home = process.env.KIRO_HOME || ''",
        '    mkdirSync(home, { recursive: true })',
        "    writeFileSync(join(home, 'auth.db'), 'sqlite-mock')",
        '    process.exit(0)',
        '  }, 150)',
        '}',
        '',
      ].join('\n'),
    )
    const kiroFlowSpec = externalAgentSpec('kiro')
    same(kiroFlowSpec.loginFlow.methods.length, 0, 'kiro defaults straight to cli-browser without extra method choice')
    let kiroCommitted = null
    const kiroFlow = startExternalLoginFlowJob({
      spec: kiroFlowSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Kiro Work',
      env: { ...loginEnv, MOCK_BROWSER_MODE: 'ok' },
      launchOverride: { command: process.execPath, args: [mockCliBrowser], source: 'custom', cliPresent: true },
      onComplete: async (payload) => {
        kiroCommitted = payload
        return { label: payload.rawLabel || 'Kiro' }
      },
    })
    const kiroInit = await kiroFlow.waitInitial(2000)
    same(kiroInit.strategy, 'cli-browser')
    same(kiroInit.autoOpensBrowser, true)
    same(kiroInit.browserOpened, true)
    same(kiroInit.authUrl, 'https://kiro.test/oauth/start')
    const kiroDeadline = Date.now() + 4000
    while (kiroFlow.status === 'waiting' && Date.now() < kiroDeadline) await sleep(50)
    same(kiroFlow.status, 'authenticated')
    same(kiroCommitted?.rawLabel, 'Kiro Work')

    const kiroFail = startExternalLoginFlowJob({
      spec: kiroFlowSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      env: { ...loginEnv, MOCK_BROWSER_MODE: 'fail' },
      launchOverride: { command: process.execPath, args: [mockCliBrowser], source: 'custom', cliPresent: true },
    })
    const kiroFailId = kiroFail.snapshot().accountId
    const kiroFailDeadline = Date.now() + 4000
    while (kiroFail.status === 'waiting' && Date.now() < kiroFailDeadline) await sleep(50)
    same(kiroFail.status, 'failed')
    includes(kiroFail.snapshot().error, 'callback cancelled')
    notOk(existsSync(join(loginRoot, 'provider-agent-auth', 'kiro', kiroFailId)), 'failed cli-browser cleans up temp dir')

    // 12g. JetBrains Junie uses native ACP browser login: stderr announces the log file,
    // the log file carries the authUrl, and id:2 success writes a non-secret local receipt.
    const junieSpec = externalAgentSpec('junie')
    same(junieSpec.loginFlow.strategy, 'acp-auth')
    const mockJunie = join(ROOT, 'mock-junie-acp-auth.mjs')
    writeFileSync(
      mockJunie,
      [
        "import { appendFileSync, writeFileSync } from 'node:fs'",
        "import { createInterface } from 'node:readline'",
        "const logPath = process.env.JUNIE_MOCK_LOG || ''",
        "const envDump = process.env.JUNIE_MOCK_ENV_DUMP || ''",
        "const state = process.env.JUNIE_MOCK_STATE || 'fixture-state'",
        "const hang = process.env.JUNIE_MOCK_HANG === '1'",
        "if (envDump) writeFileSync(envDump, JSON.stringify({ HOME: process.env.HOME || '', USERPROFILE: process.env.USERPROFILE || '', JAVA_TOOL_OPTIONS: process.env.JAVA_TOOL_OPTIONS || '', LOG: logPath }))",
        "const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })",
        "rl.on('line', (line) => {",
        '  let msg',
        '  try { msg = JSON.parse(line) } catch { return }',
        "  if (msg.method === 'initialize') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [{ id: 'jetbrains-account', name: 'JetBrains Account' }] } }) + '\\n')",
        '    return',
        '  }',
        "  if (msg.method !== 'authenticate') return",
        "  if (msg.params?.methodId !== 'jetbrains-account') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'unsupported auth method' } }) + '\\n')",
        '    return',
        '  }',
        "  process.stderr.write('[INFO] JetBrains Junie login started\\n')",
        "  process.stderr.write('log file: ' + logPath + '\\n')",
        "  setTimeout(() => { appendFileSync(logPath, '\\nOpen the browser: https://junie.jetbrains.com/cli-auth?state=' + state + ' and finish sign in\\n') }, 120)",
        '  if (hang) return',
        "  setTimeout(() => { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n') }, 430)",
        '})',
        '',
      ].join('\n'),
    )
    const junieLog = join(ROOT, 'mock-junie-auth.log')
    const junieEnvDump = join(ROOT, 'mock-junie-env.json')
    let junieCommitted = null
    let junieCompleted = 0
    const junieFlow = startExternalLoginFlowJob({
      spec: junieSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Junie Lab',
      env: { ...loginEnv, JUNIE_MOCK_LOG: junieLog, JUNIE_MOCK_ENV_DUMP: junieEnvDump },
      launchOverride: { command: process.execPath, args: [mockJunie], source: 'custom', cliPresent: true },
      onComplete: async (payload) => {
        junieCommitted = payload
        junieCompleted += 1
        return { label: payload.rawLabel || 'Junie' }
      },
    })
    same(typeof junieFlow.submit, 'undefined', 'Junie ACP job exposes no secret submit()')
    const junieSnap = await junieFlow.waitInitial(2500)
    same(junieSnap.strategy, 'acp-auth')
    same(junieSnap.methodId, 'jetbrains-account')
    same(junieSnap.methodLabel, 'JetBrains 账号浏览器登录')
    same(junieSnap.autoOpensBrowser, false, 'Junie ACP login lets the Host open the discovered URL')
    same(junieSnap.browserOpened, false, 'launchOverride suppresses opening a real browser')
    same(junieSnap.status, 'waiting')
    same(junieSnap.authUrl, 'https://junie.jetbrains.com/cli-auth?state=fixture-state', 'authUrl is read from the stderr-announced Junie log file')
    includes(junieSnap.message, '请在浏览器中完成 JetBrains Junie')
    const junieDeadline = Date.now() + 6000
    while (junieFlow.status === 'waiting' && Date.now() < junieDeadline) await sleep(60)
    same(junieFlow.status, 'authenticated', `expected Junie authenticated; got ${JSON.stringify(junieFlow.snapshot())}`)
    same(junieCompleted, 1, 'Junie onComplete runs once after authenticate id:2')
    same(junieCommitted?.rawLabel, 'Junie Lab')
    same(junieCommitted?.methodId, 'jetbrains-account')
    same(junieCommitted?.publicName, '')
    const junieHome = junieCommitted.targetAccount.home
    const junieReceiptPath = join(junieHome, '.junie', '.dsh-auth-ok')
    ok(existsSync(junieReceiptPath), 'Junie authenticate success writes .junie/.dsh-auth-ok receipt')
    const junieReceipt = JSON.parse(readFileSync(junieReceiptPath, 'utf8'))
    eq(Object.keys(junieReceipt).sort(), ['authenticatedAt', 'methodId'], 'Junie receipt has only non-secret fields')
    same(junieReceipt.methodId, 'jetbrains-account')
    ok(Number.isFinite(Date.parse(junieReceipt.authenticatedAt)), 'Junie receipt carries an ISO timestamp')
    eq(inspectExternalAccountAuth(junieSpec, junieCommitted.targetAccount, loginEnv, process.platform), { authPresent: true }, 'Junie receipt makes authPresent true without an OS secure-storage file in the account home')
    const dumpedJunieEnv = JSON.parse(readFileSync(junieEnvDump, 'utf8'))
    same(dumpedJunieEnv.HOME, junieHome, 'Junie isolated child receives HOME')
    same(dumpedJunieEnv.USERPROFILE, junieHome, 'Junie isolated child receives USERPROFILE')
    same(dumpedJunieEnv.JAVA_TOOL_OPTIONS, `-Duser.home=${junieHome}`, 'Junie isolated child receives JAVA_TOOL_OPTIONS for the JVM user.home')

    const junieCancelLog = join(ROOT, 'mock-junie-cancel.log')
    const junieCancel = startExternalLoginFlowJob({
      spec: junieSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Junie Cancel',
      env: { ...loginEnv, JUNIE_MOCK_LOG: junieCancelLog, JUNIE_MOCK_STATE: 'cancel-state', JUNIE_MOCK_HANG: '1' },
      launchOverride: { command: process.execPath, args: [mockJunie], source: 'custom', cliPresent: true },
    })
    const junieCancelSnap = await junieCancel.waitInitial(2500)
    same(junieCancelSnap.authUrl, 'https://junie.jetbrains.com/cli-auth?state=cancel-state', 'cancel fixture also discovers the log-file URL')
    same(junieCancel.status, 'waiting')
    const junieCancelDir = join(loginRoot, 'provider-agent-auth', 'junie', junieCancelSnap.accountId)
    ok(existsSync(junieCancelDir), 'Junie ACP temp dir exists while waiting')
    junieCancel.cancel()
    same(junieCancel.status, 'cancelled')
    notOk(existsSync(junieCancelDir), 'Junie ACP cancel removes the temp dir and stops log polling')
  })

  await runSection('13. openSystemBrowser platform launch, invalid URL rejection and suppression', async () => {
    const url = 'https://accounts.example.test/o/oauth2/auth?client_id=fixture&scope=openid'
    const spawnCalls = []
    const childStub = () => {
      const handlers = {}
      return {
        on(event, handler) { handlers[event] = handler; return this },
        unref() { this.unrefCalled = true },
        handlers,
      }
    }
    const spawnStub = (...args) => {
      const child = childStub()
      spawnCalls.push({ args, child })
      return child
    }
    const previousNoBrowser = process.env.DSH_PROVIDER_HUB_NO_BROWSER
    const previousSystemRoot = process.env.SystemRoot
    const previousWindir = process.env.windir
    const launchEnv = { PATH: '/usr/bin' }
    try {
      delete process.env.DSH_PROVIDER_HUB_NO_BROWSER
      process.env.SystemRoot = 'C:\\Windows'
      delete process.env.windir

      // win32: plain system URL handler, never a private-browser binary.
      same(openSystemBrowser(url, { env: launchEnv, platform: 'win32', spawnImpl: spawnStub }), true, 'win32 launch returns true')
      same(spawnCalls.length, 1, 'win32 launch spawns exactly once')
      const win = spawnCalls[0]
      same(win.args[0], join('C:\\Windows', 'System32', 'rundll32.exe'), 'win32 launches System32\\rundll32.exe')
      eq(win.args[1], ['url.dll,FileProtocolHandler', url], 'win32 passes url.dll,FileProtocolHandler followed by URL')
      same(win.args[2]?.detached, true, 'win32 launches detached')
      same(win.args[2]?.windowsHide, true, 'win32 hides the process window')
      same(win.args[2]?.stdio, 'ignore', 'win32 ignores stdio')
      same(typeof win.child.handlers.error, 'function', 'win32 child installs an error handler')
      same(win.child.unrefCalled, true, 'win32 child is unref()ed')

      same(openSystemBrowser(url, { env: launchEnv, platform: 'darwin', spawnImpl: spawnStub }), true, 'darwin launch returns true')
      same(spawnCalls.length, 2, 'darwin launch spawns exactly once')
      same(spawnCalls[1].args[0], 'open', 'darwin launches open')
      eq(spawnCalls[1].args[1], [url], 'darwin passes only the URL argument')
      same(spawnCalls[1].args[2]?.detached, true, 'darwin launches detached')

      same(openSystemBrowser(url, { env: launchEnv, platform: 'linux', spawnImpl: spawnStub }), true, 'linux launch returns true')
      same(spawnCalls.length, 3, 'linux launch spawns exactly once')
      same(spawnCalls[2].args[0], 'xdg-open', 'linux launches xdg-open')
      eq(spawnCalls[2].args[1], [url], 'linux passes only the URL argument')
      same(spawnCalls[2].args[2]?.detached, true, 'linux launches detached')

      // Invalid URLs must be rejected before any process launch.
      for (const badUrl of ['', '   ', 'javascript:alert(1)', 'file:///C:/secret.txt', 'ftp://example.test/x', 'https://example.test/a b', 'https://example.test/<x>', 'not a url']) {
        same(openSystemBrowser(badUrl, { env: launchEnv, platform: 'win32', spawnImpl: spawnStub }), false, `invalid URL rejected: ${JSON.stringify(badUrl)}`)
      }
      same(spawnCalls.length, 3, 'invalid URLs never spawn a process')

      // disabled flag suppresses before spawn.
      same(openSystemBrowser(url, { env: launchEnv, platform: 'win32', disabled: true, spawnImpl: spawnStub }), false, 'disabled=true suppresses launch')
      same(openSystemBrowser(url, { env: { ...launchEnv, DSH_PROVIDER_HUB_NO_BROWSER: '1' }, platform: 'win32', spawnImpl: spawnStub }), false, 'explicit env DSH_PROVIDER_HUB_NO_BROWSER=1 suppresses launch')
      process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'
      same(openSystemBrowser(url, { env: launchEnv, platform: 'win32', spawnImpl: spawnStub }), false, 'process.env DSH_PROVIDER_HUB_NO_BROWSER=1 suppresses launch')
      process.env.DSH_PROVIDER_HUB_NO_BROWSER = '0'
      same(openSystemBrowser(url, { env: { ...launchEnv, DSH_PROVIDER_HUB_NO_BROWSER: '0' }, platform: 'linux', spawnImpl: spawnStub }), true, 'non-1 DSH_PROVIDER_HUB_NO_BROWSER does not suppress launch')
      same(spawnCalls.length, 4, 'non-1 suppression value still launches once')
      process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'
      same(spawnCalls.length, 4, 'suppressed launches never spawn a process')
    } finally {
      if (previousNoBrowser === undefined) delete process.env.DSH_PROVIDER_HUB_NO_BROWSER
      else process.env.DSH_PROVIDER_HUB_NO_BROWSER = previousNoBrowser
      if (previousSystemRoot === undefined) delete process.env.SystemRoot
      else process.env.SystemRoot = previousSystemRoot
      if (previousWindir === undefined) delete process.env.windir
      else process.env.windir = previousWindir
    }
  })

  await runSection('14. duplicate account detection for ACP and CLI logins, public identity extraction', async () => {
    const dupRoot = join(ROOT, 'duplicate-login-home')
    mkdirSync(dupRoot, { recursive: true })
    const dupEnv = launchEnv({ DSH_HOME: dupRoot })
    const cbSpec = externalAgentSpec('codebuddy')
    const ghSpec = externalAgentSpec('github-copilot')
    const auggieSpec = externalAgentSpec('auggie')

    // 14a. extractPublicAcpIdentity only exposes whitelisted public identity fields.
    const acpIdentity = extractPublicAcpIdentity({
      _meta: {
        'codebuddy.ai/userinfo': {
          userId: 'u-42',
          userName: 'alice',
          userNickname: 'Alice CB',
          email: 'ALICE@Example.test',
          token: 'acp-access-secret-must-not-leak',
          refreshToken: 'acp-refresh-secret-must-not-leak',
          authType: 'external',
        },
      },
    })
    eq(acpIdentity, { publicName: 'Alice CB', email: 'ALICE@Example.test', identityKey: 'uid:u-42' }, 'ACP public identity extracts uid/email/nickname only')
    excludes(JSON.stringify(acpIdentity), 'secret')
    eq(Object.keys(acpIdentity).sort(), ['email', 'identityKey', 'publicName'], 'ACP identity has only the three public keys')
    eq(
      extractPublicAcpIdentity({ userInfo: { email: 'Bob@Example.test', refreshToken: 'userinfo-secret-must-not-leak' } }),
      { publicName: 'Bob@Example.test', email: 'Bob@Example.test', identityKey: 'email:bob@example.test' },
      'ACP userInfo fallback lowercases email in identityKey',
    )
    eq(extractPublicAcpIdentity({ userInfo: { token: 'only-secret' } }), { publicName: '', email: '', identityKey: '' }, 'ACP result without public identity fields returns empty identity')
    eq(extractPublicAcpIdentity(undefined), { publicName: '', email: '', identityKey: '' }, 'missing ACP result returns empty identity')

    // 14b. ACP login (CodeBuddy) duplicate: matching public uid is rejected without onComplete and temp dir is removed.
    const mockAcpAuth = join(ROOT, 'mock-codebuddy-acp-auth.mjs')
    ok(existsSync(mockAcpAuth), 'ACP mock fixture exists from section 12')
    let duplicateAcpCompleted = 0
    const duplicateAcpEntry = {
      enabled: true,
      command: '',
      active: 'cb-existing',
      accounts: [{
        id: 'cb-existing',
        label: 'Alice Existing',
        source: 'isolated',
        system: false,
        home: join(dupRoot, 'existing-cb'),
        usageRef: 'CODEBUDDY_ACP_ALICE_EXISTING',
        identityKey: 'uid:u1',
      }],
    }
    mkdirSync(duplicateAcpEntry.accounts[0].home, { recursive: true })
    const dupAcpJob = startExternalAcpLoginJob({
      spec: cbSpec,
      entry: duplicateAcpEntry,
      label: 'Alice Duplicate',
      methodId: 'external',
      env: { ...dupEnv, MOCK_AUTH_MODE: 'ok' },
      launchOverride: { command: process.execPath, args: [mockAcpAuth], source: 'custom', cliPresent: true },
      onComplete: async () => { duplicateAcpCompleted += 1; return { label: 'must not commit' } },
    })
    const acpInitial = await dupAcpJob.waitInitial(2000)
    same(acpInitial.authUrl, 'https://codebuddy.test/oauth?method=external', 'duplicate ACP job still captures authUrl')
    const acpTempDir = join(dupRoot, 'provider-agent-auth', 'codebuddy', dupAcpJob.snapshot().accountId)
    const dupAcpDeadline = Date.now() + 4000
    while (dupAcpJob.status === 'waiting' && Date.now() < dupAcpDeadline) await sleep(50)
    same(dupAcpJob.status, 'duplicate', `expected duplicate ACP status; got ${JSON.stringify(dupAcpJob.snapshot())}`)
    const dupAcpSnap = dupAcpJob.snapshot()
    same(dupAcpSnap.duplicate, true, 'ACP duplicate snapshot flags duplicate=true')
    eq(dupAcpSnap.existingAccount, { id: 'cb-existing', label: 'Alice Existing' }, 'ACP duplicate identifies existing account')
    same(dupAcpSnap.error, '账号「Alice Existing」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。', 'ACP duplicate error uses localized reminder')
    same(dupAcpSnap.message, dupAcpSnap.error, 'ACP duplicate message matches error')
    same(duplicateAcpCompleted, 0, 'ACP duplicate never calls onComplete')
    notOk(existsSync(acpTempDir), 'ACP duplicate removes temporary isolated directory')

    // 14c. CLI login (Copilot config.json): non-duplicate persists public identityKey; duplicate is rejected and temp dir removed.
    const mockCliDevice = join(ROOT, 'mock-cli-device.mjs')
    ok(existsSync(mockCliDevice), 'CLI mock fixture exists from section 12')
    let ghCommittedPayload = null
    const ghFreshEntry = { enabled: true, command: '', active: '', accounts: [] }
    const ghFreshFlow = startExternalLoginFlowJob({
      spec: ghSpec,
      entry: ghFreshEntry,
      label: 'Octo Fresh',
      env: { ...dupEnv, MOCK_DEVICE_MODE: 'ok' },
      launchOverride: { command: process.execPath, args: [mockCliDevice], source: 'custom', cliPresent: true },
      onComplete: async (payload) => {
        ghCommittedPayload = payload
        ghFreshEntry.accounts.push({ ...payload.targetAccount, label: payload.rawLabel || payload.publicName, identityKey: payload.identityKey })
        return { label: payload.rawLabel || payload.publicName }
      },
    })
    const ghFreshInit = await ghFreshFlow.waitInitial(2000)
    same(ghFreshInit.deviceCode, 'EFGH-5678', 'non-duplicate Copilot login extracts device code')
    const ghFreshDeadline = Date.now() + 4000
    while (ghFreshFlow.status === 'waiting' && Date.now() < ghFreshDeadline) await sleep(50)
    same(ghFreshFlow.status, 'authenticated', `expected fresh Copilot authenticated; got ${JSON.stringify(ghFreshFlow.snapshot())}`)
    same(ghCommittedPayload?.identityKey, 'copilot:octodev', 'Copilot login payload carries copilot:<login> identityKey')
    eq(ghFreshEntry.accounts[0]?.identityKey, 'copilot:octodev', 'new Copilot account persists identityKey')
    same(ghFreshFlow.snapshot().duplicate, undefined, 'non-duplicate Copilot snapshot is not marked duplicate')
    ok(existsSync(join(ghFreshEntry.accounts[0].home, 'config.json')), 'non-duplicate Copilot account keeps auth file')

    let duplicateGhCompleted = 0
    const ghExistingHome = join(dupRoot, 'existing-copilot')
    mkdirSync(ghExistingHome, { recursive: true })
    writeFileSync(join(ghExistingHome, 'config.json'), JSON.stringify({ last_logged_in_user: { login: 'octodev' }, access_token: 'existing-secret-must-not-leak' }))
    const duplicateGhEntry = {
      enabled: true,
      command: '',
      active: 'gh-existing',
      accounts: [{ id: 'gh-existing', label: 'Octo Existing', source: 'isolated', system: false, home: ghExistingHome, usageRef: 'GITHUB_COPILOT_OCTO_EXISTING' }],
    }
    const dupGhFlow = startExternalLoginFlowJob({
      spec: ghSpec,
      entry: duplicateGhEntry,
      label: 'Octo Duplicate',
      env: { ...dupEnv, MOCK_DEVICE_MODE: 'ok' },
      launchOverride: { command: process.execPath, args: [mockCliDevice], source: 'custom', cliPresent: true },
      onComplete: async () => { duplicateGhCompleted += 1; return { label: 'must not commit' } },
    })
    const dupGhInit = await dupGhFlow.waitInitial(2000)
    const ghTempDir = join(dupRoot, 'provider-agent-auth', 'github-copilot', dupGhFlow.snapshot().accountId)
    const dupGhDeadline = Date.now() + 4000
    while (dupGhFlow.status === 'waiting' && Date.now() < dupGhDeadline) await sleep(50)
    same(dupGhFlow.status, 'duplicate', `expected duplicate Copilot status; got ${JSON.stringify(dupGhFlow.snapshot())}`)
    same(dupGhInit.deviceCode, 'EFGH-5678', 'duplicate Copilot flow still exposes device code before rejection')
    const dupGhSnap = dupGhFlow.snapshot()
    same(dupGhSnap.duplicate, true, 'CLI Copilot duplicate snapshot flags duplicate=true')
    eq(dupGhSnap.existingAccount, { id: 'gh-existing', label: 'Octo Existing' }, 'CLI Copilot duplicate identifies existing account from config.json')
    same(dupGhSnap.error, '账号「Octo Existing」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。', 'CLI Copilot duplicate error uses localized reminder')
    same(duplicateGhCompleted, 0, 'CLI Copilot duplicate never calls onComplete')
    notOk(existsSync(ghTempDir), 'CLI Copilot duplicate removes temporary isolated directory')
    excludes(JSON.stringify(dupGhSnap), 'existing-secret-must-not-leak')

    // 14d. CLI login (Auggie session.json): generic JSON marker identity produces duplicate and cleans temp dir.
    const mockAuggie = join(ROOT, 'mock-auggie-login.mjs')
    writeFileSync(
      mockAuggie,
      [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        "process.stdout.write('Opening browser: https://auth.augmentcode.test/login\\n')",
        'setTimeout(() => {',
        "  const home = process.env.HOME || process.env.USERPROFILE || ''",
        "  mkdirSync(join(home, '.augment'), { recursive: true })",
        "  writeFileSync(join(home, '.augment', 'session.json'), JSON.stringify({ email: 'auggie@example.test', accessToken: 'auggie-secret-must-not-leak', refreshToken: 'auggie-refresh-must-not-leak' }))",
        '  process.exit(0)',
        '}, 150)',
        '',
      ].join('\n'),
    )
    const auggieExistingHome = join(dupRoot, 'existing-auggie')
    mkdirSync(join(auggieExistingHome, '.augment'), { recursive: true })
    writeFileSync(join(auggieExistingHome, '.augment', 'session.json'), JSON.stringify({ email: 'AUGGIE@Example.test', accessToken: 'existing-auggie-secret' }))
    let duplicateAuggieCompleted = 0
    const duplicateAuggieEntry = {
      enabled: true,
      command: '',
      active: 'auggie-existing',
      accounts: [{ id: 'auggie-existing', label: 'Auggie Existing', source: 'isolated', system: false, home: auggieExistingHome, usageRef: 'AUGGIE_AUGGIE_EXISTING' }],
    }
    const dupAuggieFlow = startExternalLoginFlowJob({
      spec: auggieSpec,
      entry: duplicateAuggieEntry,
      label: 'Auggie Duplicate',
      env: dupEnv,
      launchOverride: { command: process.execPath, args: [mockAuggie], source: 'custom', cliPresent: true },
      onComplete: async () => { duplicateAuggieCompleted += 1; return { label: 'must not commit' } },
    })
    const dupAuggieInit = await dupAuggieFlow.waitInitial(2000)
    same(dupAuggieInit.strategy, 'cli-browser', 'Auggie duplicate uses cli-browser strategy')
    const auggieTempDir = join(dupRoot, 'provider-agent-auth', 'auggie', dupAuggieFlow.snapshot().accountId)
    const dupAuggieDeadline = Date.now() + 4000
    while (dupAuggieFlow.status === 'waiting' && Date.now() < dupAuggieDeadline) await sleep(50)
    same(dupAuggieFlow.status, 'duplicate', `expected duplicate Auggie status; got ${JSON.stringify(dupAuggieFlow.snapshot())}`)
    const dupAuggieSnap = dupAuggieFlow.snapshot()
    same(dupAuggieSnap.duplicate, true, 'CLI Auggie duplicate snapshot flags duplicate=true')
    eq(dupAuggieSnap.existingAccount, { id: 'auggie-existing', label: 'Auggie Existing' }, 'CLI Auggie duplicate identifies existing account from session.json email')
    same(dupAuggieSnap.error, '账号「Auggie Existing」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。', 'CLI Auggie duplicate error uses localized reminder')
    same(duplicateAuggieCompleted, 0, 'CLI Auggie duplicate never calls onComplete')
    notOk(existsSync(auggieTempDir), 'CLI Auggie duplicate removes temporary isolated directory')
    excludes(JSON.stringify(dupAuggieSnap), 'secret')
    eq(duplicateAuggieEntry.accounts.length, 1, 'duplicate Auggie login does not add a duplicate account')
  })

  await runSection('15. interactive login command, missing login CLI cleanup and snapshot login CLI flags', async () => {
    const junieSpec = externalAgentSpec('junie')
    const ampSpec = externalAgentSpec('amp')

    // 15a. buildInteractiveLoginCommand: managed/custom commands quote absolute paths and args; binary keeps accountLoginHint.
    const cmdRoot = join(ROOT, 'interactive-login-command')
    mkdirSync(cmdRoot, { recursive: true })
    const junieAccount = { id: 'junie-work', label: 'Junie Work', source: 'isolated', home: join(cmdRoot, 'junie-work'), usageRef: 'JUNIE_AGENT_JUNIE_WORK' }
    const winPrefix = `set "HOME=${junieAccount.home}" && set "USERPROFILE=${junieAccount.home}" && set "JAVA_TOOL_OPTIONS=-Duser.home=${junieAccount.home}" && `
    const managedCommand = 'C:\\Program Files\\JetBrains\\Junie\\junie.cmd'
    const managedArgs = ['--acp=true', '--profile', 'My Profile']
    eq(
      buildInteractiveLoginCommand(junieSpec, { command: managedCommand, args: managedArgs, source: 'managed', cliPresent: true }, junieAccount, 'win32'),
      `${winPrefix}"${managedCommand}" "--acp=true" "--profile" "My Profile"`,
      'buildInteractiveLoginCommand quotes a managed absolute command and every argument on win32',
    )
    const customCommand = 'C:\\Custom Tools\\Junie Runner\\junie custom.cmd'
    const customArgs = ['--acp=true', '--mode', 'interactive mode']
    eq(
      buildInteractiveLoginCommand(junieSpec, { command: customCommand, args: customArgs, source: 'custom', cliPresent: true }, junieAccount, 'win32'),
      `${winPrefix}"${customCommand}" "--acp=true" "--mode" "interactive mode"`,
      'buildInteractiveLoginCommand quotes a custom absolute command and every argument on win32',
    )
    eq(
      buildInteractiveLoginCommand(junieSpec, { command: '/opt/Junie Tools/junie', args: ['--acp=true', 'two words'], source: 'custom', cliPresent: true }, junieAccount, 'linux'),
      `HOME="${junieAccount.home}" USERPROFILE="${junieAccount.home}" JAVA_TOOL_OPTIONS="-Duser.home=${junieAccount.home}" "/opt/Junie Tools/junie" "--acp=true" "two words"`,
      'buildInteractiveLoginCommand quotes the command and args with POSIX isolation env',
    )
    const binaryHint = `set "HOME=${junieAccount.home}" && set "USERPROFILE=${junieAccount.home}" && set "JAVA_TOOL_OPTIONS=-Duser.home=${junieAccount.home}" && junie`
    same(accountLoginHint(junieSpec, junieAccount, 'win32'), binaryHint, 'junie binary login hint literal sets the isolation env and runs junie')
    same(
      buildInteractiveLoginCommand(junieSpec, { command: 'C:\\Tools\\junie.exe', args: ['--acp=true'], source: 'binary', cliPresent: true }, junieAccount, 'win32'),
      binaryHint,
      'buildInteractiveLoginCommand returns accountLoginHint for a PATH binary',
    )

    // 15b. Missing Junie acp-auth CLI throws immediately before creating any temp account directory; a sibling dir stays untouched.
    const makeCleanEnv = (base) => {
      for (const sub of ['bin', 'home', 'local', 'appdata', 'dsh', 'xdg']) mkdirSync(join(base, sub), { recursive: true })
      return {
        PATH: join(base, 'bin'),
        HOME: join(base, 'home'),
        USERPROFILE: join(base, 'home'),
        LOCALAPPDATA: join(base, 'local'),
        APPDATA: join(base, 'appdata'),
        DSH_HOME: join(base, 'dsh'),
        XDG_DATA_HOME: join(base, 'xdg'),
      }
    }
    const missingJunieEnv = makeCleanEnv(join(ROOT, 'missing-junie-login'))
    const junieParent = join(missingJunieEnv.DSH_HOME, 'provider-agent-auth', 'junie')
    const catchError = (fn) => {
      try { fn(); return undefined } catch (error) { return error }
    }
    const missingJunieError = catchError(() => startExternalLoginFlowJob({
      spec: junieSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Missing Junie',
      env: missingJunieEnv,
    }))
    ok(missingJunieError instanceof Error, 'missing Junie CLI throws synchronously')
    same(
      missingJunieError?.message,
      '未检测到 junie 可执行文件，请先安装托管客户端或填写自定义命令路径。',
      'missing Junie acp-auth CLI reports the standard missing-CLI error',
    )
    notOk(existsSync(junieParent), 'missing Junie acp-auth CLI creates no empty provider-agent-auth/junie parent directory')
    notOk(existsSync(join(missingJunieEnv.DSH_HOME, 'provider-agent-auth', 'junie', 'junie-1')), 'missing Junie acp-auth CLI creates no temporary account dir')

    const siblingDir = join(junieParent, 'sibling-account')
    mkdirSync(siblingDir, { recursive: true })
    writeFileSync(join(siblingDir, 'keep.txt'), 'keep')
    const missingJunieSiblingError = catchError(() => startExternalLoginFlowJob({
      spec: junieSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Missing Junie Sibling',
      env: missingJunieEnv,
    }))
    same(missingJunieSiblingError?.message, missingJunieError?.message, 'missing Junie CLI throws the same message when a sibling account exists')
    ok(existsSync(join(siblingDir, 'keep.txt')), 'missing Junie CLI keeps the existing sibling account dir')
    eq(readdirSync(junieParent), ['sibling-account'], 'missing Junie CLI cleanup leaves only the sibling account under provider-agent-auth/junie')

    // 15c. Amp now shares amp-acp for login (`amp-acp --setup`): missing CLI uses the standard shared-CLI error and cleans temp dirs.
    const missingAmpEnv = makeCleanEnv(join(ROOT, 'missing-amp-login'))
    const customAmpAcp = join(missingAmpEnv.HOME, 'custom-amp', 'amp-acp.exe')
    mkdirSync(join(missingAmpEnv.HOME, 'custom-amp'), { recursive: true })
    writeFileSync(customAmpAcp, 'fixture custom amp-acp')
    const missingAmpError = catchError(() => startExternalLoginFlowJob({
      spec: ampSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Missing Amp',
      env: missingAmpEnv,
    }))
    ok(missingAmpError instanceof Error, 'missing Amp login binary throws synchronously')
    same(
      missingAmpError?.message,
      '未检测到 amp-acp 可执行文件，请先安装官方 CLI 或填写自定义命令路径。',
      'missing Amp login binary reports the standard shared-CLI error',
    )
    notOk(existsSync(join(missingAmpEnv.DSH_HOME, 'provider-agent-auth', 'amp')), 'missing Amp login binary removes the empty provider-agent-auth/amp parent directory')
    const customAmpJob = startExternalLoginFlowJob({
      spec: ampSpec,
      entry: { enabled: true, command: customAmpAcp, active: '', accounts: [] },
      label: 'Custom Amp Pending',
      env: missingAmpEnv,
    })
    same(customAmpJob.status, 'waiting', 'custom amp-acp path is accepted for the stdin-secret login flow')
    same(customAmpJob.snapshot().mode, 'manual')
    same(customAmpJob.snapshot().strategy, 'cli-stdin-secret')
    same(customAmpJob.snapshot().inputPlaceholder, '粘贴 Amp API Key')
    same(customAmpJob.snapshot().submitLabel, '保存并添加')
    same(customAmpJob.snapshot().authUrl, 'https://ampcode.com/settings')
    same(customAmpJob.snapshot().autoOpensBrowser, false)
    same(customAmpJob.snapshot().browserOpened, false)
    same(customAmpJob.snapshot().message, '请前往 Amp 设置页复制 API Key，粘贴到下方提交完成登录。')
    same(typeof customAmpJob.submit, 'function', 'cli-stdin-secret job exposes submit()')
    const customAmpTempDir = join(missingAmpEnv.DSH_HOME, 'provider-agent-auth', 'amp', customAmpJob.snapshot().accountId)
    ok(existsSync(customAmpTempDir), 'pending Amp login keeps its temp isolated account dir')
    customAmpJob.cancel()
    same(customAmpJob.status, 'cancelled')
    notOk(existsSync(customAmpTempDir), 'cancelling a pending Amp stdin-secret login removes the temp dir')

    // 15d. snapshotExternalAgents loginSharesCli and loginViaNpx flags.
    const snapBase = join(ROOT, 'snapshot-login-flags')
    const snapEnv = makeCleanEnv(snapBase)
    const exeName = (name) => process.platform === 'win32' ? `${name}.cmd` : name
    const emptySnap = snapshotExternalAgents(defaultExternalAgentStore(), snapEnv, process.platform)
    eq(emptySnap.length, EXTERNAL_AGENT_IDS.length, 'snapshot lists all 10 external Agent Providers')
    eq(
      Object.fromEntries(emptySnap.map((row) => [row.id, row.loginSharesCli])),
      {
        'github-copilot': true,
        codebuddy: true,
        kiro: true,
        devin: true,
        qoder: true,
        auggie: true,
        amp: true,
        'factory-droid': true,
        junie: true,
        'muse-code': true,
      },
      'every provider including Amp shares its login CLI with the ACP executable',
    )
    ok(
      emptySnap.every((row) => row.loginSharesCli === true),
      'all ten providers report loginSharesCli=true',
    )
    ok(emptySnap.every((row) => row.loginCliPresent === false), 'no login binary is present in the empty snapshot environment')
    const expectedNpxLoginFlags = {
      'github-copilot': true,
      codebuddy: true,
      kiro: false,
      devin: false,
      qoder: true,
      auggie: true,
      amp: false,
      'factory-droid': true,
      junie: false,
      'muse-code': false,
    }
    eq(
      Object.fromEntries(emptySnap.map((row) => [row.id, row.loginViaNpx])),
      expectedNpxLoginFlags,
      'loginViaNpx is true only for shared-login-CLI providers whose launchSource is the npx fallback',
    )

    // Only npx on PATH: providers with an npx package and shared login CLI launch through npx and flag loginViaNpx.
    writeFileSync(join(snapEnv.PATH, exeName('npx')), 'fixture npx')
    const npxSnap = snapshotExternalAgents(defaultExternalAgentStore(), snapEnv, process.platform)
    const npxFlags = Object.fromEntries(npxSnap.map((row) => [row.id, row.loginViaNpx]))
    eq(
      npxFlags,
      expectedNpxLoginFlags,
      'loginViaNpx is true only for npx-backed shared-login-CLI providers',
    )
    same(npxSnap.find((row) => row.id === 'amp')?.launchSource, 'missing', 'Amp has no npx launch source')
    same(npxSnap.find((row) => row.id === 'amp')?.loginViaNpx, false, 'Amp never reports loginViaNpx=true')
    same(npxSnap.find((row) => row.id === 'github-copilot')?.launchSource, 'npx', 'Copilot launches through npx when only npx exists')
    same(npxSnap.find((row) => row.id === 'github-copilot')?.loginCliPresent, false, 'Copilot login CLI is not present when only npx exists')

    // A PATH login binary takes precedence over npx and turns loginCliPresent=true, loginViaNpx=false.
    writeFileSync(join(snapEnv.PATH, exeName('copilot')), 'fixture copilot')
    const binarySnap = snapshotExternalAgents(defaultExternalAgentStore(), snapEnv, process.platform)
    const ghBinary = binarySnap.find((row) => row.id === 'github-copilot')
    same(ghBinary?.launchSource, 'binary', 'Copilot launchSource becomes binary when copilot is on PATH')
    same(ghBinary?.loginCliPresent, true, 'Copilot loginCliPresent becomes true with a PATH copilot binary')
    same(ghBinary?.loginSharesCli, true, 'Copilot loginSharesCli remains true')
    same(ghBinary?.loginViaNpx, false, 'Copilot loginViaNpx becomes false with a PATH login binary')
    same(binarySnap.find((row) => row.id === 'codebuddy')?.loginViaNpx, true, 'CodeBuddy still uses npx when its own login CLI is absent')

    // Custom ACP command is used for launch/login; it suppresses loginViaNpx and also does not turn into an npx fallback when missing.
    const customCopilot = join(snapBase, 'custom-copilot.exe')
    writeFileSync(customCopilot, 'fixture custom copilot')
    const customStore = structuredClone(defaultExternalAgentStore())
    customStore.providers['github-copilot'] = { enabled: true, command: customCopilot, active: '', accounts: [] }
    const customSnap = snapshotExternalAgents(customStore, snapEnv, process.platform)
    const ghCustom = customSnap.find((row) => row.id === 'github-copilot')
    same(ghCustom?.launchSource, 'custom', 'custom command sets launchSource=custom')
    same(ghCustom?.loginCliPresent, true, 'custom command counts as login CLI for shared-CLI Copilot')
    same(ghCustom?.loginViaNpx, false, 'custom command suppresses loginViaNpx even while npx exists')

    rmSync(join(snapEnv.PATH, exeName('copilot')))
    const missingCustomStore = structuredClone(defaultExternalAgentStore())
    missingCustomStore.providers['github-copilot'] = { enabled: true, command: join(snapBase, 'missing-copilot.exe'), active: '', accounts: [] }
    const missingCustomSnap = snapshotExternalAgents(missingCustomStore, snapEnv, process.platform)
    const ghMissingCustom = missingCustomSnap.find((row) => row.id === 'github-copilot')
    same(ghMissingCustom?.launchSource, 'custom', 'missing custom command still reports launchSource=custom')
    same(ghMissingCustom?.loginCliPresent, false, 'missing custom command with no PATH binary leaves loginCliPresent=false')
    same(ghMissingCustom?.loginViaNpx, false, 'missing custom command does not trigger loginViaNpx because launchSource is not npx')
  })

  // =========================================================================
  // 16. Custom ACP Agent providers (CRUD, guards, handshake, projection, leases)
  // =========================================================================
  await runSection('16. Custom ACP Agent providers: CRUD, guards, real handshake, projection and lease-protected removal', async () => {
    const previousDshHome = process.env.DSH_HOME
    const customRoot = join(ROOT, 'custom-acp-section')
    mkdirSync(customRoot, { recursive: true })
    const fakeAcpPath = join(customRoot, 'fake-custom-acp.mjs')
    writeFileSync(fakeAcpPath, [
      "import { appendFileSync } from 'node:fs'",
      "import { createInterface } from 'node:readline'",
      "const input = createInterface({ input: process.stdin, crlfDelay: Infinity })",
      "input.on('line', (line) => {",
      '  let msg',
      '  try { msg = JSON.parse(line) } catch { return }',
      "  if (msg.method !== 'initialize') return",
      "  const log = process.env.CUSTOM_ACP_LOG",
      "  if (log) appendFileSync(log, JSON.stringify({ customFlag: process.env.CUSTOM_FLAG ?? '', acpLog: log, argv: process.argv.slice(2) }) + '\\n')",
      "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'MockCustomACP', version: '1.0.0' } } }) + '\\n')",
      '})',
      '',
    ].join('\n'), 'utf8')

    try {
      // 16a. add-custom-provider for none/home/env modes, quoted acpArgs parsing and persistence.
      const pureEnv = { ...process.env, DSH_HOME: join(customRoot, 'pure-dsh') }
      mkdirSync(pureEnv.DSH_HOME, { recursive: true })
      const initialStore = defaultExternalAgentStore()
      let pure = mutateExternalAgentStore(initialStore, {
        action: 'add-custom-provider',
        id: 'custom-none',
        name: 'Custom None',
        command: process.execPath,
        acpArgs: ['--acp', '--stdio'],
        staticEnv: { CUSTOM_FLAG: 'none' },
        isolationMode: 'none',
        loginCommandText: 'custom login',
        summary: 'None isolation custom ACP',
      })
      eq(initialStore, defaultExternalAgentStore(), 'add-custom-provider does not mutate the input store')
      pure = mutateExternalAgentStore(pure, {
        action: 'add-custom-provider',
        id: 'custom-home',
        name: 'Custom Home',
        command: process.execPath,
        acpArgs: '--acp --stdio "--label=My Agent" \'single value\'',
        staticEnv: { CUSTOM_FLAG: 'home', SECOND_FLAG: '2' },
        isolationMode: 'home',
        loginCommandText: 'custom-home login',
        summary: 'Home isolation custom ACP',
      })
      pure = mutateExternalAgentStore(pure, {
        action: 'add-custom-provider',
        id: 'custom-env',
        name: 'Custom Env',
        command: process.execPath,
        acpArgs: [fakeAcpPath, '--mode', 'custom-env'],
        staticEnv: { CUSTOM_FLAG: 'env', SECOND_FLAG: '2' },
        isolationMode: 'env',
        isolationEnv: 'MY_CUSTOM_HOME',
        loginCommandText: 'custom-env login',
        summary: 'Env isolation custom ACP',
      })
      const expectedModes = {
        'custom-none': { name: 'Custom None', mode: 'none', envVar: '', args: ['--acp', '--stdio'], summary: 'None isolation custom ACP', login: 'custom login' },
        'custom-home': { name: 'Custom Home', mode: 'home', envVar: '', args: ['--acp', '--stdio', '--label=My Agent', 'single value'], summary: 'Home isolation custom ACP', login: 'custom-home login' },
        'custom-env': { name: 'Custom Env', mode: 'env', envVar: 'MY_CUSTOM_HOME', args: [fakeAcpPath, '--mode', 'custom-env'], summary: 'Env isolation custom ACP', login: 'custom-env login' },
      }
      for (const [id, expected] of Object.entries(expectedModes)) {
        const entry = pure.providers[id]
        same(entry.custom, true, `${id}: custom=true`)
        same(entry.enabled, true, `${id}: enabled=true`)
        same(entry.name, expected.name, `${id}: name retained`)
        same(entry.command, process.execPath, `${id}: command retained`)
        eq(entry.acpArgs, expected.args, `${id}: acpArgs parsed/stored as string array`)
        eq(entry.isolation, { mode: expected.mode, envVar: expected.envVar }, `${id}: isolation stored as {mode,envVar}`)
        same(entry.loginCommandText, expected.login, `${id}: loginCommandText retained`)
        same(entry.summary, expected.summary, `${id}: summary retained`)
        eq(entry.accounts, [{
          id: 'host',
          label: '默认环境',
          source: 'synced',
          system: false,
          home: '',
          usageRef: `${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_AGENT_SYSTEM`,
        }], `${id}: default host account seeded`)
        same(entry.active, 'host', `${id}: host is active by default`)
        same(entry.loadBalance, false, `${id}: loadBalance defaults false`)
        same(entry.dismissedHost, false, `${id}: dismissedHost defaults false`)
      }
      eq(pure.providers['custom-home'].staticEnv, { CUSTOM_FLAG: 'home', SECOND_FLAG: '2' }, 'custom-home staticEnv retained')
      eq(pure.providers['custom-env'].staticEnv, { CUSTOM_FLAG: 'env', SECOND_FLAG: '2' }, 'custom-env staticEnv retained')
      saveExternalAgentStore(pure, pureEnv)
      const reloaded = loadExternalAgentStore(pureEnv)
      for (const id of Object.keys(expectedModes)) eq(reloaded.providers[id], pure.providers[id], `${id}: loadExternalAgentStore returns the saved entry`)
      const stateJson = JSON.parse(readFileSync(join(pureEnv.DSH_HOME, 'provider-agents.json'), 'utf8'))
      eq(Object.keys(stateJson.providers), ['custom-none', 'custom-home', 'custom-env'], 'custom providers persisted in insertion order')
      eq(stateJson.providers['custom-home'].acpArgs, ['--acp', '--stdio', '--label=My Agent', 'single value'], 'quoted string acpArgs persisted as parsed array')

      // 16a-2. Unified default home-full isolation, account env vars and isolated home dirs.
      const defaultIsoStore = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', command: '/opt/tools/default-iso-agent' })
      const defaultIsoEntry = defaultIsoStore.providers['default-iso-agent']
      eq(defaultIsoEntry.isolation, { mode: 'home-full', envVar: '' }, 'add-custom-provider without isolationMode defaults isolation {mode:"home-full",envVar:""}')
      const defaultIsoSpec = externalAgentsModule.customSpecFromEntry('default-iso-agent', defaultIsoEntry)
      const defaultIsoSnap = snapshotExternalAgents(defaultIsoStore, { ...process.env, DSH_HOME: join(customRoot, 'default-iso-snap') }, process.platform).find((row) => row.id === 'default-iso-agent')
      same(defaultIsoSnap.isolationMode, 'home-full', 'default custom snapshot isolationMode=home-full')
      same(defaultIsoSnap.isolationEnvVar, '', 'default custom snapshot isolationEnvVar empty')
      same(defaultIsoSnap.isolationEnv, 'HOME', 'default custom snapshot isolationEnv=HOME')
      same(defaultIsoSnap.supportsIsolatedAccounts, true, 'default custom snapshot supportsIsolatedAccounts=true')
      eq(accountIsolationEnv(defaultIsoSpec, { id: 'host', source: 'synced', home: '' }, 'win32'), {}, 'home-full synced account gets no isolation env override')
      eq(accountIsolationEnv(defaultIsoSpec, { id: 'host', system: true, home: '/should-not-use' }, 'linux'), {}, 'home-full account with empty home/synced gets no isolation env')
      eq(accountIsolationEnv(defaultIsoSpec, { id: 'host', source: 'isolated', home: '' }, 'win32'), {}, 'home-full account without home returns no isolation env')

      const isoEnv = { DSH_HOME: join(customRoot, 'home-full-iso-dsh') }
      let fullStore = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', command: '/opt/tools/full-agent', isolationMode: 'home-full' })
      fullStore = mutateExternalAgentStore(fullStore, { action: 'add-account', provider: 'full-agent', id: 'linux-one', label: 'Linux One' }, isoEnv, 'linux')
      const linuxHome = join(isoEnv.DSH_HOME, 'provider-agent-auth', 'full-agent', 'linux-one')
      ok(existsSync(linuxHome), 'home-full linux isolated account home directory created')
      ok(existsSync(join(linuxHome, '.config')) && existsSync(join(linuxHome, '.local', 'share')) && existsSync(join(linuxHome, '.cache')), 'home-full linux account creates .config, .local/share and .cache')
      notOk(existsSync(join(linuxHome, 'AppData')), 'home-full linux account does not create AppData directories')
      fullStore = mutateExternalAgentStore(fullStore, { action: 'add-account', provider: 'full-agent', id: 'win-one', label: 'Win One', activate: true }, isoEnv, 'win32')
      const winHome = join(isoEnv.DSH_HOME, 'provider-agent-auth', 'full-agent', 'win-one')
      ok(existsSync(winHome), 'home-full win32 isolated account home directory created')
      for (const rel of ['.config', '.local/share', '.cache', 'AppData/Roaming', 'AppData/Local']) {
        ok(existsSync(join(winHome, ...rel.split('/'))), `home-full win32 account creates ${rel}`)
      }
      const fullSpec = assertAllowedExternalAgent('full-agent', fullStore)
      const expectedLinuxEnv = {
        HOME: linuxHome,
        USERPROFILE: linuxHome,
        XDG_CONFIG_HOME: join(linuxHome, '.config'),
        XDG_DATA_HOME: join(linuxHome, '.local', 'share'),
        XDG_CACHE_HOME: join(linuxHome, '.cache'),
      }
      const actualLinuxEnv = accountIsolationEnv(fullSpec, { id: 'linux-one', source: 'isolated', home: linuxHome }, 'linux')
      eq(actualLinuxEnv, expectedLinuxEnv, 'home-full linux isolated account returns the 5 HOME/XDG keys')
      eq(Object.keys(actualLinuxEnv).length, 5, 'home-full linux env has exactly 5 keys')
      notOk('APPDATA' in actualLinuxEnv || 'LOCALAPPDATA' in actualLinuxEnv, 'home-full linux env omits APPDATA and LOCALAPPDATA')
      const expectedWinEnv = {
        HOME: winHome,
        USERPROFILE: winHome,
        XDG_CONFIG_HOME: join(winHome, '.config'),
        XDG_DATA_HOME: join(winHome, '.local', 'share'),
        XDG_CACHE_HOME: join(winHome, '.cache'),
        APPDATA: join(winHome, 'AppData', 'Roaming'),
        LOCALAPPDATA: join(winHome, 'AppData', 'Local'),
      }
      const actualWinEnv = accountIsolationEnv(fullSpec, { id: 'win-one', source: 'isolated', home: winHome }, 'win32')
      eq(actualWinEnv, expectedWinEnv, 'home-full win32 isolated account returns exactly the 7 HOME/USERPROFILE/XDG/APPDATA/LOCALAPPDATA keys')
      eq(Object.keys(actualWinEnv).length, 7, 'home-full win32 env has exactly 7 keys')
      eq(accountIsolationEnv(fullSpec, fullStore.providers['full-agent'].accounts.find((account) => account.id === 'win-one'), 'win32'), expectedWinEnv, 'home-full win32 store account resolves same 7-key env')
      eq(accountIsolationEnv(fullSpec, fullStore.providers['full-agent'].accounts.find((account) => account.id === 'host'), 'win32'), {}, 'home-full host account resolves empty env')

      // Historical mode:none providers upgrade on update without isolationMode; existing modes and explicit none are preserved.
      const legacyNone = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', command: '/opt/tools/legacy-none', isolationMode: 'none' })
      eq(legacyNone.providers['legacy-none'].isolation, { mode: 'none', envVar: '' }, 'legacy none provider starts with isolation mode none')
      const upgradedNone = mutateExternalAgentStore(legacyNone, { action: 'update-custom-provider', provider: 'legacy-none', name: 'Legacy Upgraded' })
      eq(upgradedNone.providers['legacy-none'].isolation, { mode: 'home-full', envVar: '' }, 'update-custom-provider without isolationMode upgrades legacy none to home-full')
      same(upgradedNone.providers['legacy-none'].name, 'Legacy Upgraded', 'upgrade keeps updated display name')
      const explicitNone = mutateExternalAgentStore(upgradedNone, { action: 'update-custom-provider', provider: 'legacy-none', isolationMode: 'none' })
      eq(explicitNone.providers['legacy-none'].isolation, { mode: 'none', envVar: '' }, 'update with explicit isolationMode none keeps backward-compatible none')
      const legacyHome = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', command: '/opt/tools/legacy-home', isolationMode: 'home' })
      eq(mutateExternalAgentStore(legacyHome, { action: 'update-custom-provider', provider: 'legacy-home', name: 'Home Renamed' }).providers['legacy-home'].isolation, { mode: 'home', envVar: '' }, 'update without isolationMode preserves existing home mode')
      const legacyEnv = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', command: '/opt/tools/legacy-env', isolationMode: 'env', isolationEnv: 'MY_CUSTOM_HOME' })
      eq(mutateExternalAgentStore(legacyEnv, { action: 'update-custom-provider', provider: 'legacy-env', name: 'Env Renamed' }).providers['legacy-env'].isolation, { mode: 'env', envVar: 'MY_CUSTOM_HOME' }, 'update without isolationMode preserves existing env mode and envVar')
      const legacyFull = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', command: '/opt/tools/legacy-full', isolationMode: 'home-full' })
      eq(mutateExternalAgentStore(legacyFull, { action: 'update-custom-provider', provider: 'legacy-full', name: 'Full Renamed' }).providers['legacy-full'].isolation, { mode: 'home-full', envVar: '' }, 'update without isolationMode preserves existing home-full mode')
      eq(mutateExternalAgentStore(legacyHome, { action: 'update-custom-provider', provider: 'legacy-home', isolationMode: 'none' }).providers['legacy-home'].isolation, { mode: 'none', envVar: '' }, 'explicit none update on a home provider is preserved for backward compatibility')

      // 16b. Anti-Claude and invalid input guards for add/update/set-command.
      const guardAdd = (extra = {}) => mutateExternalAgentStore(defaultExternalAgentStore(), {
        action: 'add-custom-provider',
        id: 'guard-acp',
        name: 'Guard ACP',
        command: process.execPath,
        ...extra,
      })
      for (const [label, extra] of [
        ['id claude-acp', { id: 'claude-acp' }],
        ['id anthropic-agent', { id: 'anthropic-agent' }],
        ['name Claude Helper', { name: 'Claude Helper' }],
        ['name Anthropic Helper', { name: 'Anthropic Helper' }],
        ['command /usr/local/bin/claude', { command: '/usr/local/bin/claude' }],
        ['command anthropic-cli', { command: 'anthropic-cli' }],
        ['acpArgs array claude', { acpArgs: ['--mode', 'claude'] }],
        ['acpArgs string anthropic', { acpArgs: '--provider anthropic --serve' }],
        ['acpArgs cross-argument claude', { acpArgs: ['--flag', 'cl', 'aude'] }],
        ['acpArgs anthropic-claude', { acpArgs: ['--adapter', 'anthropic-claude'] }],
      ]) {
        throws(() => guardAdd(extra), /MITNC-1\.0/, `add-custom-provider rejects ${label}`)
      }
      for (const reserved of ['grok', 'grok-test', 'google-ai-plan', 'antigravity', 'kimi', 'acp-foo', 'github-copilot']) {
        throws(() => guardAdd({ id: reserved }), /保留|冲突|无效/, `reserved ID ${reserved} is rejected`)
      }
      for (const invalidId of ['x', 'bad_id', 'Bad ID', '1abc']) {
        throws(() => guardAdd({ id: invalidId }), /必须匹配|保留|冲突/, `invalid custom ID ${invalidId} is rejected`)
      }
      const dupeStore = mutateExternalAgentStore(defaultExternalAgentStore(), {
        action: 'add-custom-provider', id: 'dupe-acp', name: 'Dupe ACP', command: process.execPath,
      })
      throws(() => mutateExternalAgentStore(dupeStore, {
        action: 'add-custom-provider', id: 'dupe-acp', name: 'Dupe ACP 2', command: process.execPath,
      }), /已存在/, 'duplicate custom ID is rejected')
      for (const [label, staticEnv] of [
        ['invalid env key BAD-KEY', { 'BAD-KEY': 'x' }],
        ['invalid env key 1BAD', { '1BAD': 'x' }],
        ['reserved PATH', { PATH: 'C:/bad' }],
        ['reserved DSH_HOME', { DSH_HOME: 'C:/bad' }],
        ['reserved USAGE_ENV.provider', { [USAGE_ENV.provider]: 'bad' }],
        ['reserved USAGE_ENV.ref', { [USAGE_ENV.ref]: 'bad' }],
        ['reserved USAGE_ENV.spool', { [USAGE_ENV.spool]: 'bad' }],
      ]) {
        throws(() => guardAdd({ staticEnv }), /环境变量名无效|覆盖保留环境变量|保留环境变量/, `staticEnv rejects ${label}`)
      }
      throws(() => guardAdd({ staticEnv: { CUSTOM_FLAG: 1 } }), /环境变量值必须为字符串/, 'staticEnv rejects non-string values')
      throws(() => guardAdd({ staticEnv: [] }), /必须为 Record/, 'staticEnv rejects arrays')
      throws(() => guardAdd({ isolationMode: 'invalid' }), /仅支持 none、home 或 env/, 'invalid isolationMode is rejected')
      throws(() => guardAdd({ isolationMode: 'env' }), /必须为有效的环境变量名/, 'isolationMode=env without isolationEnv is rejected')
      throws(() => guardAdd({ isolationMode: 'env', isolationEnv: '   ' }), /必须为有效的环境变量名/, 'isolationMode=env with blank isolationEnv is rejected')
      throws(() => guardAdd({ isolationMode: 'env', isolationEnv: 'BAD-VAR' }), /必须为有效的环境变量名/, 'invalid isolationEnv name is rejected')
      throws(() => guardAdd({ isolationMode: 'env', isolationEnv: 'PATH' }), /不得使用保留环境变量/, 'reserved isolationEnv PATH is rejected')
      throws(() => guardAdd({ isolationMode: 'env', isolationEnv: 'DSH_HOME' }), /不得使用保留环境变量/, 'reserved isolationEnv DSH_HOME is rejected')
      throws(() => guardAdd({ acpArgs: '--acp "--unclosed' }), /引号未闭合/, 'unclosed acpArgs quote is rejected')
      throws(() => guardAdd({ acpArgs: ['--x', 2] }), /字符串数组/, 'non-string acpArgs array element is rejected')
      throws(() => guardAdd({ acpArgs: 42 }), /字符串或字符串数组/, 'non-string acpArgs scalar is rejected')
      for (const [label, input] of [
        ['name Claude Helper', { name: 'Claude Helper' }],
        ['name Anthropic Helper', { name: 'Anthropic Helper' }],
        ['command /usr/bin/anthropic', { command: '/usr/bin/anthropic' }],
        ['command claude', { command: 'C:/Tools/claude.cmd' }],
        ['acpArgs --model claude', { acpArgs: ['--model', 'claude'] }],
        ['acpArgs --provider anthropic', { acpArgs: ['--provider', 'anthropic'] }],
        ['acpArgs cross-argument anthropic', { acpArgs: ['--provider', 'anthro', 'pic'] }],
        ['provider claude-x', { provider: 'claude-x' }],
        ['provider anthropic-agent', { provider: 'anthropic-agent' }],
      ]) {
        throws(() => mutateExternalAgentStore(pure, { action: 'update-custom-provider', provider: 'custom-none', ...input }),
          /MITNC-1\.0/, `update-custom-provider rejects ${label}`)
      }
      throws(() => mutateExternalAgentStore(pure, { action: 'update-custom-provider', provider: 'github-copilot', name: 'Builtin' }),
        /无效或与保留提供商冲突|保留/, 'update-custom-provider rejects a built-in provider ID')
      throws(() => mutateExternalAgentStore(pure, { action: 'update-custom-provider', provider: 'missing-acp', name: 'Missing' }),
        /不存在/, 'update-custom-provider rejects a missing custom provider')
      throws(() => mutateExternalAgentStore(pure, { action: 'set-command', provider: 'custom-none', command: '/usr/bin/claude' }),
        /MITNC-1\.0/, 'set-command rejects claude in custom provider command')
      throws(() => mutateExternalAgentStore(pure, { action: 'set-command', provider: 'custom-none', command: '/opt/anthropic/bin/cli' }),
        /MITNC-1\.0/, 'set-command rejects anthropic in custom provider command')
      const setCommandOk = mutateExternalAgentStore(pure, { action: 'set-command', provider: 'custom-none', command: process.execPath })
      same(setCommandOk.providers['custom-none'].command, process.execPath, 'set-command accepts a valid custom command')

      // 16b-2. Simplified custom Agent identity: command-only creation, derivation and empty-name fallback.
      eq(deriveCustomAgentName(''), '', 'deriveCustomAgentName empty string returns empty')
      eq(deriveCustomAgentName('   '), '', 'deriveCustomAgentName whitespace returns empty')
      eq(deriveCustomAgentName(null), '', 'deriveCustomAgentName null returns empty')
      eq(deriveCustomAgentName(undefined), '', 'deriveCustomAgentName undefined returns empty')
      eq(deriveCustomAgentName(123), '', 'deriveCustomAgentName non-string returns empty')
      for (const ext of ['.exe', '.cmd', '.bat', '.com', '.ps1', '.sh', '.mjs', '.cjs', '.js']) {
        eq(deriveCustomAgentName(`C:\\Tools\\agent-one${ext}`), 'agent-one', `deriveCustomAgentName strips ${ext} from Windows path`)
      }
      eq(deriveCustomAgentName('/usr/local/bin/agent-two.sh'), 'agent-two', 'deriveCustomAgentName handles POSIX path and .sh suffix')
      eq(deriveCustomAgentName('C:\\Program Files\\My Agent\\My Agent.EXE'), 'My Agent', 'deriveCustomAgentName strips upper-case .EXE and keeps inner spaces')
      eq(deriveCustomAgentName('  /opt/tools/spaced.mjs  '), 'spaced', 'deriveCustomAgentName trims path before deriving basename')
      eq(deriveCustomAgentName('C:\\Tools\\dir.with.dots\\agent.v1.js'), 'agent.v1', 'deriveCustomAgentName removes only the final known suffix')
      eq(deriveCustomAgentName('/opt/agents/cool-agent'), 'cool-agent', 'deriveCustomAgentName keeps bare command names without suffix')

      const emptyDeriveStore = defaultExternalAgentStore()
      same(deriveCustomAgentId('我的助手', '/opt/bin/cool-acp.mjs', emptyDeriveStore), 'cool-acp', 'deriveCustomAgentId Chinese name falls back to command basename')
      same(deriveCustomAgentId('中文名', 'C:\\工具\\数字工具', emptyDeriveStore), 'custom-agent', 'deriveCustomAgentId all-non-ASCII name and command falls back to custom-agent')
      same(deriveCustomAgentId('123 Tool', '/bin/whatever', emptyDeriveStore), 'custom-123-tool', 'deriveCustomAgentId numeric-leading name gets custom- prefix')
      same(deriveCustomAgentId('!!!', '/opt/123cli', emptyDeriveStore), 'custom-123cli', 'deriveCustomAgentId symbols name falls back to numeric-leading command and adds custom- prefix')
      same(deriveCustomAgentId('!!!', '/opt/???', emptyDeriveStore), 'custom-agent', 'deriveCustomAgentId pure symbols fall back to custom-agent')
      same(deriveCustomAgentId('', '', emptyDeriveStore), 'custom-agent', 'deriveCustomAgentId empty name and command falls back to custom-agent')
      for (const [name, command, expected] of [
        ['grok', '/bin/grok', 'custom-grok'],
        ['kimi', '/bin/kimi', 'custom-kimi'],
        ['acp-foo', '/bin/acp-foo', 'custom-acp-foo'],
        ['github-copilot', '/bin/copilot', 'custom-github-copilot'],
        ['grok-test', '/bin/grok-test', 'custom-grok-test'],
      ]) {
        same(deriveCustomAgentId(name, command, emptyDeriveStore), expected, `deriveCustomAgentId prefixes reserved word ${name} with custom-`)
        ok(!['grok', 'kimi', 'acp-foo', 'github-copilot'].includes(deriveCustomAgentId(name, command, emptyDeriveStore)), `derived ID for preserved word ${name} is not reserved`)
      }
      same(deriveCustomAgentId('my-agent', '', { providers: { 'my-agent': {} } }), 'my-agent-2', 'deriveCustomAgentId increments conflict to -2')
      same(deriveCustomAgentId('My Agent', '/bin/ignored', { providers: { 'my-agent': {}, 'my-agent-2': {} } }), 'my-agent-3', 'deriveCustomAgentId increments conflict to -3')
      same(deriveCustomAgentId('grok', '/bin/grok', { providers: { 'custom-grok': {}, 'custom-grok-2': {} } }), 'custom-grok-3', 'deriveCustomAgentId increments reserved-prefixed conflict to -3')
      same(deriveCustomAgentId('', '/opt/my-agent.mjs', { providers: { 'my-agent': {} } }), 'my-agent-2', 'deriveCustomAgentId command-derived ID increments conflict to -2')

      let commandOnlyStore = defaultExternalAgentStore()
      let commandOnlyNext = mutateExternalAgentStore(commandOnlyStore, { action: 'add-custom-provider', command: 'C:\\Tools\\My Agent.exe' })
      eq(Object.keys(commandOnlyNext.providers), ['my-agent'], 'command-only add-custom-provider derives ID my-agent')
      same(commandOnlyNext.providers['my-agent'].name, 'My Agent', 'command-only add-custom-provider derives display name from command')
      same(commandOnlyNext.providers['my-agent'].command, 'C:\\Tools\\My Agent.exe', 'command-only add-custom-provider keeps command')
      eq(commandOnlyNext.providers['my-agent'].accounts, [{
        id: 'host', label: '默认环境', source: 'synced', system: false, home: '', usageRef: 'MY_AGENT_AGENT_SYSTEM',
      }], 'command-only add-custom-provider seeds default host account with derived usage ref')
      commandOnlyStore = commandOnlyNext
      commandOnlyNext = mutateExternalAgentStore(commandOnlyStore, { action: 'add-custom-provider', command: 'C:\\Tools\\My Agent.exe' })
      eq(Object.keys(commandOnlyNext.providers), ['my-agent', 'my-agent-2'], 'duplicate command-only add-custom-provider creates -2 ID')
      same(commandOnlyNext.providers['my-agent-2'].name, 'My Agent', 'duplicate command-only provider keeps derived display name')
      commandOnlyStore = commandOnlyNext
      commandOnlyNext = mutateExternalAgentStore(commandOnlyStore, { action: 'add-custom-provider', command: 'C:\\Tools\\My Agent.exe' })
      eq(Object.keys(commandOnlyNext.providers), ['my-agent', 'my-agent-2', 'my-agent-3'], 'third command-only add-custom-provider creates -3 ID')
      same(commandOnlyNext.providers['my-agent-3'].name, 'My Agent', 'third command-only provider keeps derived display name')
      const reservedCommandOnly = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', command: '/usr/local/bin/kimi' })
      eq(Object.keys(reservedCommandOnly.providers), ['custom-kimi'], 'command-only reserved basename kimi derives prefixed custom-kimi ID')
      same(reservedCommandOnly.providers['custom-kimi'].name, 'kimi', 'command-only reserved basename keeps display name kimi')

      for (const [label, extra] of [
        ['command claude', { command: '/usr/bin/claude' }],
        ['command anthropic', { command: '/opt/anthropic-agent' }],
        ['command claude.exe', { command: 'C:\\Tools\\claude.exe' }],
        ['acpArgs array claude', { command: process.execPath, acpArgs: ['--mode', 'claude'] }],
        ['acpArgs string anthropic', { command: process.execPath, acpArgs: '--provider anthropic' }],
        ['acpArgs cross-argument claude', { command: process.execPath, acpArgs: ['--flag', 'cl', 'aude'] }],
        ['acpArgs cross-argument anthropic', { command: process.execPath, acpArgs: ['--x', 'anthro', 'pic'] }],
      ]) {
        throws(() => mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', ...extra }),
          /MITNC-1\.0/, `command-only add-custom-provider rejects ${label} with MITNC-1.0`)
      }

      let fallbackStore = mutateExternalAgentStore(defaultExternalAgentStore(), { action: 'add-custom-provider', command: '/opt/tools/original-agent.sh' })
      eq(Object.keys(fallbackStore.providers), ['original-agent'], 'original-agent.sh derives ID original-agent')
      same(fallbackStore.providers['original-agent'].name, 'original-agent', 'original-agent.sh derives display name original-agent')
      fallbackStore = mutateExternalAgentStore(fallbackStore, { action: 'add-account', provider: 'original-agent', id: 'work', label: 'Work' })
      fallbackStore = mutateExternalAgentStore(fallbackStore, { action: 'activate', provider: 'original-agent', accountId: 'work' })
      fallbackStore = mutateExternalAgentStore(fallbackStore, { action: 'set-load-balance', provider: 'original-agent', enabled: true })
      const fallbackAccounts = structuredClone(fallbackStore.providers['original-agent'].accounts)
      let fallbackUpdated = mutateExternalAgentStore(fallbackStore, {
        action: 'update-custom-provider', provider: 'original-agent', name: '', command: 'C:\\New\\Better Agent.exe',
      })
      same(fallbackUpdated.providers['original-agent'].name, 'Better Agent', 'update-custom-provider empty name falls back to effective command basename')
      eq(fallbackUpdated.providers['original-agent'].accounts, fallbackAccounts, 'empty-name update preserves account list')
      same(fallbackUpdated.providers['original-agent'].active, 'work', 'empty-name update preserves active account')
      same(fallbackUpdated.providers['original-agent'].loadBalance, true, 'empty-name update preserves loadBalance=true')
      same(fallbackUpdated.providers['original-agent'].enabled, true, 'empty-name update preserves enabled=true')
      fallbackUpdated = mutateExternalAgentStore(fallbackUpdated, { action: 'update-custom-provider', provider: 'original-agent', name: 'Explicit Display' })
      same(fallbackUpdated.providers['original-agent'].name, 'Explicit Display', 'explicit update name is applied')
      const fallbackEmptyAgain = mutateExternalAgentStore(fallbackUpdated, { action: 'update-custom-provider', provider: 'original-agent', name: '' })
      same(fallbackEmptyAgain.providers['original-agent'].name, 'Better Agent', 'empty-name update without command falls back to current command basename')
      eq(fallbackEmptyAgain.providers['original-agent'].accounts, fallbackAccounts, 'fallback without command still preserves accounts')
      same(fallbackEmptyAgain.providers['original-agent'].loadBalance, true, 'fallback without command still preserves loadBalance')
      const fallbackWhitespace = mutateExternalAgentStore(fallbackUpdated, { action: 'update-custom-provider', provider: 'original-agent', name: '   ' })
      same(fallbackWhitespace.providers['original-agent'].name, 'Better Agent', 'whitespace-only update name also falls back to command basename')

      // 16c. snapshotExternalAgents: built-ins unchanged and custom entries appended at the end.
      const snapEnv = { ...process.env, DSH_HOME: join(customRoot, 'snap-dsh') }
      const builtinSnap = snapshotExternalAgents(defaultExternalAgentStore(), snapEnv, process.platform)
      const customSnap = snapshotExternalAgents(pure, snapEnv, process.platform)
      eq(builtinSnap.map((row) => row.id), EXPECTED_AGENT_IDS, 'built-in snapshot remains the 10 providers in registry order')
      eq(customSnap.slice(0, 10), builtinSnap, 'first 10 built-in snapshot structures are unchanged by custom providers')
      eq(customSnap.map((row) => row.id), [...EXPECTED_AGENT_IDS, 'custom-none', 'custom-home', 'custom-env'], 'custom snapshot rows append after the 10 built-ins in insertion order')
      const snapNone = customSnap.find((row) => row.id === 'custom-none')
      const snapHome = customSnap.find((row) => row.id === 'custom-home')
      const snapEnvRow = customSnap.find((row) => row.id === 'custom-env')
      same(snapNone.custom, true, 'snapshot custom-none custom:true')
      eq(snapNone.acpArgs, ['--acp', '--stdio'], 'snapshot custom-none acpArgs')
      eq(snapNone.staticEnv, { CUSTOM_FLAG: 'none' }, 'snapshot custom-none staticEnv')
      same(snapNone.isolationMode, 'none', 'snapshot custom-none isolationMode')
      same(snapNone.isolationEnvVar, '', 'snapshot custom-none isolationEnvVar empty')
      same(snapNone.isolationEnv, '', 'snapshot custom-none isolationEnv empty')
      same(snapNone.supportsIsolatedAccounts, false, 'snapshot custom-none supportsIsolatedAccounts false')
      same(snapNone.launchSource, 'custom', 'snapshot custom-none launchSource custom')
      same(snapNone.cliPresent, true, 'snapshot custom-none cliPresent true for existing command')
      same(snapNone.accounts[0].route, 'acp-custom-none', 'snapshot custom-none active account route acp-<id>')
      same(snapHome.isolationMode, 'home', 'snapshot custom-home isolationMode')
      same(snapHome.isolationEnvVar, '', 'snapshot custom-home isolationEnvVar empty')
      same(snapHome.isolationEnv, 'HOME', 'snapshot custom-home isolationEnv HOME')
      same(snapHome.supportsIsolatedAccounts, true, 'snapshot custom-home supportsIsolatedAccounts true')
      eq(snapHome.acpArgs, ['--acp', '--stdio', '--label=My Agent', 'single value'], 'snapshot custom-home parsed quoted args')
      eq(snapHome.staticEnv, { CUSTOM_FLAG: 'home', SECOND_FLAG: '2' }, 'snapshot custom-home staticEnv')
      same(snapEnvRow.isolationMode, 'env', 'snapshot custom-env isolationMode')
      same(snapEnvRow.isolationEnvVar, 'MY_CUSTOM_HOME', 'snapshot custom-env isolationEnvVar')
      same(snapEnvRow.isolationEnv, 'MY_CUSTOM_HOME', 'snapshot custom-env isolationEnv')
      same(snapEnvRow.supportsIsolatedAccounts, true, 'snapshot custom-env supportsIsolatedAccounts true')
      eq(snapEnvRow.acpArgs, [fakeAcpPath, '--mode', 'custom-env'], 'snapshot custom-env acpArgs')
      eq(snapEnvRow.staticEnv, { CUSTOM_FLAG: 'env', SECOND_FLAG: '2' }, 'snapshot custom-env staticEnv')

      // 16d. Upstream projection through external-acp-proxy.js and usage provider exposure.
      const projectEnv = { ...process.env, DSH_HOME: join(customRoot, 'projection-dsh') }
      const userRoute = { name: 'User Route', command: 'user-cli', args: ['--keep'] }
      const userGrok = { name: 'User Grok', command: 'grok-user', args: ['--user'] }
      const currentConfig = { agents: { 'user-route': userRoute, grok: userGrok }, customFlag: 'keep-me' }
      const projected = buildExternalAgentsUpstreamConfig(currentConfig, pure, projectEnv, process.platform)
      eq(projected.config.agents['user-route'], userRoute, 'projection preserves existing user route user-route')
      eq(projected.config.agents.grok, userGrok, 'projection preserves existing user grok route')
      same(projected.config.customFlag, 'keep-me', 'projection preserves unrelated config fields')
      eq(projected.managedRouteKeys, ['custom-none', 'custom-home', 'custom-env'], 'managedRouteKeys lists custom provider routes')
      const envProfile = projected.config.agents['custom-env']
      ok(envProfile !== undefined, 'custom-env projected as agents[custom-env]')
      same(envProfile.name, 'Custom Env · 默认环境', 'custom profile name uses provider and account labels')
      same(envProfile.command, process.execPath, 'custom profile command is node for the proxy')
      eq(envProfile.args, [PROXY_PATH, process.execPath, fakeAcpPath, '--mode', 'custom-env'], 'custom profile args start with external-acp-proxy.js and launch command/args')
      eq(envProfile.env, {
        CUSTOM_FLAG: 'env',
        SECOND_FLAG: '2',
        [USAGE_ENV.provider]: 'custom-env',
        [USAGE_ENV.ref]: 'CUSTOM_ENV_AGENT_SYSTEM',
        [USAGE_ENV.spool]: usageSpoolDir(projectEnv),
      }, 'custom profile env carries staticEnv plus USAGE provider/ref/spool')
      notOk(Object.prototype.hasOwnProperty.call(envProfile, 'runtime'), 'custom profile does not contain an empty/invalid runtime property')
      const homeProfile = projected.config.agents['custom-home']
      ok(homeProfile !== undefined, 'custom-home projected as agents[custom-home]')
      notOk(Object.prototype.hasOwnProperty.call(homeProfile, 'runtime'), 'custom-home profile also omits runtime')
      same(homeProfile.env.CUSTOM_FLAG, 'home', 'custom-home profile keeps staticEnv')
      same(homeProfile.env[USAGE_ENV.ref], 'CUSTOM_HOME_AGENT_SYSTEM', 'custom-home profile usage ref')

      const projRow = { options: { id: 'include:dsh-acp-adapter', config: { agents: { 'keep-user': { name: 'Keep User', command: 'keep-cli' } } } } }
      const projEditor = {
        entries: () => [projRow],
        async edit(entry, change) { const next = change(entry.options.config); if (next !== entry.options.config) entry.options.config = next },
      }
      const projectedOk = await externalAgentsModule.projectExternalAgentsAcp({ configEditor: projEditor }, pure, projectEnv)
      same(projectedOk, true, 'projectExternalAgentsAcp finds dsh-acp-adapter editor and projects custom providers')
      eq(projRow.options.config.agents['keep-user'], { name: 'Keep User', command: 'keep-cli' }, 'projectExternalAgentsAcp keeps existing user route')
      ok(projRow.options.config.agents['custom-env'] !== undefined, 'projectExternalAgentsAcp writes custom-env into dsh-acp-adapter agents')
      notOk('runtime' in projRow.options.config.agents['custom-env'], 'dsh-acp-adapter custom profile has no runtime key')
      eq(loadExternalAgentStore(projectEnv).managedRouteKeys, ['custom-none', 'custom-home', 'custom-env'], 'projected managedRouteKeys persisted')

      const usageRows = listExternalAgentUsageProviders(pure, projectEnv, process.platform)
      eq(usageRows.map((row) => row.id), ['custom-none', 'custom-home', 'custom-env'], 'listExternalAgentUsageProviders exposes enabled custom providers')
      eq(usageRows.find((row) => row.id === 'custom-env'), {
        id: 'custom-env',
        name: 'Custom Env',
        catalog: false,
        balanceKind: 'custom-env',
        activeRef: 'CUSTOM_ENV_AGENT_SYSTEM',
        accounts: [{ id: 'host', ref: 'CUSTOM_ENV_AGENT_SYSTEM', label: '默认环境', active: true }],
        usageOnly: true,
      }, 'custom usage provider row matches enabled custom provider shape')
      const withDisabled = structuredClone(pure)
      withDisabled.providers['custom-home'].enabled = false
      notOk(listExternalAgentUsageProviders(withDisabled, projectEnv, process.platform).some((row) => row.id === 'custom-home'), 'disabled custom provider is omitted from usage providers')

      // 16e. Registered HTTP route: guards, test-custom/test handshakes, update, isolation operations and leases.
      const routeEnv = { ...process.env, DSH_HOME: join(customRoot, 'route-dsh') }
      mkdirSync(routeEnv.DSH_HOME, { recursive: true })
      process.env.DSH_HOME = routeEnv.DSH_HOME
      const keepUserRoute = { name: 'User Route', command: 'user-cli', args: ['--keep'] }
      const keepGrokRoute = { name: 'User Grok', command: 'grok-user' }
      const routeRow = { options: { id: 'include:dsh-acp-adapter', config: { agents: { 'user-route': keepUserRoute, grok: keepGrokRoute } } } }
      const routeEditor = {
        entries: () => [routeRow],
        async edit(entry, change) { const next = change(entry.options.config); if (next !== entry.options.config) entry.options.config = next },
      }
      const routes = new Map()
      const routeDisposers = []
      const routeChild = {
        effect(fn) { const dispose = fn(); if (typeof dispose === 'function') routeDisposers.push(dispose); return () => {} },
        connection: { fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } },
      }
      externalAgentsModule.registerExternalAgents({
        logger: { info() {}, warn() {}, error() {} },
        get(name) { return name === 'configEditor' ? routeEditor : undefined },
        configEditor: routeEditor,
        inject(deps, callback) { if (deps.includes('connection') && !deps.includes('configEditor')) callback(routeChild) },
      })
      const route = routes.get('/api/provider-external-agents')
      ok(route !== undefined, 'registerExternalAgents registers /api/provider-external-agents')
      const callRoute = async (method, body) => {
        const response = await route.fetch(new Request('http://local/api/provider-external-agents', {
          method,
          ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        }))
        return { status: response.status, body: await response.json() }
      }
      const postRoute = (body) => callRoute('POST', body)
      let response = await callRoute('GET')
      same(response.status, 200, 'GET /api/provider-external-agents returns 200')
      eq(response.body.providers.map((row) => row.id), EXPECTED_AGENT_IDS, 'GET snapshot starts with only the 10 built-ins')

      // Route-level MITNC-1.0 and invalid input guards.
      for (const [label, input, fragment] of [
        ['add id claude-acp', { action: 'add-custom-provider', id: 'claude-acp', name: 'Claude ACP', command: process.execPath }, 'MITNC-1.0'],
        ['add name Claude Helper', { action: 'add-custom-provider', id: 'guard-acp', name: 'Claude Helper', command: process.execPath }, 'MITNC-1.0'],
        ['add command anthropic', { action: 'add-custom-provider', id: 'guard-acp', name: 'Guard', command: '/opt/anthropic-cli' }, 'MITNC-1.0'],
        ['add acpArgs claude', { action: 'add-custom-provider', id: 'guard-acp', name: 'Guard', command: process.execPath, acpArgs: ['--model', 'claude'] }, 'MITNC-1.0'],
        ['add reserved ID kimi', { action: 'add-custom-provider', id: 'kimi', name: 'Guard', command: process.execPath }, '保留'],
        ['add staticEnv PATH', { action: 'add-custom-provider', id: 'guard-acp', name: 'Guard', command: process.execPath, staticEnv: { PATH: 'x' } }, '保留环境变量'],
        ['add invalid isolationMode', { action: 'add-custom-provider', id: 'guard-acp', name: 'Guard', command: process.execPath, isolationMode: 'invalid' }, '仅支持 none、home 或 env'],
        ['add env missing isolationEnv', { action: 'add-custom-provider', id: 'guard-acp', name: 'Guard', command: process.execPath, isolationMode: 'env' }, '必须为有效的环境变量名'],
      ]) {
        response = await postRoute(input)
        same(response.status, 400, `route rejects ${label} with HTTP 400`)
        same(response.body.ok, false, `route ${label} body.ok=false`)
        includes(response.body.error, fragment, `route ${label} error message`)
      }
      eq(loadExternalAgentStore(routeEnv).providers, {}, 'rejected route additions do not persist providers')

      const badProbeBodies = [
        ['id', { action: 'test-custom', id: 'claude-probe', name: 'Probe', command: process.execPath, acpArgs: [fakeAcpPath] }],
        ['name', { action: 'test-custom', name: 'Claude Probe', command: process.execPath, acpArgs: [fakeAcpPath] }],
        ['command', { action: 'test-custom', name: 'Probe', command: '/usr/local/bin/claude', acpArgs: [fakeAcpPath] }],
        ['acpArgs', { action: 'test-custom', name: 'Probe', command: process.execPath, acpArgs: [fakeAcpPath, '--adapter', 'anthropic'] }],
        ['acpArgs cross-arg', { action: 'test-custom', name: 'Probe', command: process.execPath, acpArgs: [fakeAcpPath, 'cl', 'aude'] }],
      ]
      const probeLog = join(customRoot, 'custom-acp-probe.log')
      for (const [label, body] of badProbeBodies) {
        response = await postRoute(body)
        same(response.status, 400, `test-custom rejects claude in ${label} with HTTP 400`)
        same(response.body.ok, false, `test-custom ${label} body.ok=false`)
        includes(response.body.error, 'MITNC-1.0', `test-custom ${label} reports MITNC-1.0`)
      }
      ok(!existsSync(probeLog), 'rejected test-custom probes do not spawn the ACP child')

      // test-custom succeeds before creation and does not persist a provider.
      response = await postRoute({
        action: 'test-custom', id: 'probe-custom', name: 'Probe Custom',
        command: process.execPath, acpArgs: [fakeAcpPath],
        staticEnv: { CUSTOM_FLAG: 'probe', CUSTOM_ACP_LOG: probeLog },
      })
      same(response.status, 200, 'test-custom valid handshake returns HTTP 200')
      same(response.body.ok, true, 'test-custom returns ok=true')
      same(response.body.agentName, 'MockCustomACP', 'test-custom returns real ACP agentName')
      same(response.body.agentVersion, '1.0.0', 'test-custom returns real ACP agentVersion')
      same(response.body.protocolVersion, 1, 'test-custom returns protocolVersion')
      same(loadExternalAgentStore(routeEnv).providers['probe-custom'], undefined, 'test-custom does not persist probe provider')
      ok(existsSync(probeLog), 'test-custom child received staticEnv and wrote handshake log')
      const firstProbeLog = JSON.parse(readFileSync(probeLog, 'utf8').trim().split(/\r?\n/).at(-1))
      same(firstProbeLog.customFlag, 'probe', 'test-custom staticEnv CUSTOM_FLAG reached child')

      // Create custom provider through route; projection and user-route preservation.
      response = await postRoute({
        action: 'add-custom-provider', id: 'iso-acp', name: 'ISO ACP',
        command: process.execPath, acpArgs: [fakeAcpPath],
        staticEnv: { CUSTOM_FLAG: 'iso1', CUSTOM_ACP_LOG: probeLog },
        isolationMode: 'home', loginCommandText: 'iso-acp login', summary: 'ISO ACP summary',
      })
      same(response.status, 200, 'add-custom-provider route returns HTTP 200')
      same(response.body.ok, true, 'add-custom-provider route ok=true')
      same(response.body.provider, 'iso-acp', 'add-custom-provider route returns provider id')
      const addedRow = response.body.providers.find((row) => row.id === 'iso-acp')
      same(addedRow?.custom, true, 'add-custom-provider response snapshot includes custom row')
      same(addedRow?.supportsIsolatedAccounts, true, 'home isolation snapshot supportsIsolatedAccounts=true')
      let savedStore = loadExternalAgentStore(routeEnv)
      let savedEntry = savedStore.providers['iso-acp']
      ok(savedEntry !== undefined, 'custom provider persisted to route DSH_HOME')
      same(savedEntry.active, 'host', 'custom provider host account active')
      let projectedProfile = routeRow.options.config.agents['iso-acp']
      ok(projectedProfile !== undefined, 'add-custom-provider immediately projects agents[iso-acp]')
      same(projectedProfile.env.CUSTOM_FLAG, 'iso1', 'projected custom profile carries staticEnv')
      same(projectedProfile.env[USAGE_ENV.provider], 'iso-acp', 'projected custom profile carries USAGE_ENV.provider')
      same(projectedProfile.env[USAGE_ENV.ref], 'ISO_ACP_AGENT_SYSTEM', 'projected custom profile carries USAGE_ENV.ref')
      same(projectedProfile.env[USAGE_ENV.spool], usageSpoolDir(routeEnv), 'projected custom profile carries USAGE_ENV.spool')
      notOk(Object.prototype.hasOwnProperty.call(projectedProfile, 'runtime'), 'route-projected custom profile omits runtime')
      eq(routeRow.options.config.agents['user-route'], keepUserRoute, 'route add preserves user-route in dsh-acp-adapter')
      eq(routeRow.options.config.agents.grok, keepGrokRoute, 'route add preserves user grok route')

      // Duplicate route add and route-level update/set-command guards.
      response = await postRoute({ action: 'add-custom-provider', id: 'iso-acp', name: 'Dup', command: process.execPath })
      same(response.status, 400, 'route rejects duplicate custom provider ID')
      includes(response.body.error, '已存在', 'duplicate custom provider error names existing provider')
      response = await postRoute({ action: 'update-custom-provider', provider: 'iso-acp', name: 'Claude Helper' })
      same(response.status, 400, 'route update-custom-provider rejects Claude content')
      includes(response.body.error, 'MITNC-1.0', 'route update-custom-provider reports MITNC-1.0')
      same(loadExternalAgentStore(routeEnv).providers['iso-acp'].name, 'ISO ACP', 'rejected update leaves stored name unchanged')
      response = await postRoute({ action: 'set-command', provider: 'iso-acp', command: '/opt/anthropic/cli' })
      same(response.status, 400, 'route set-command rejects anthropic content for custom provider')
      includes(response.body.error, 'MITNC-1.0', 'route set-command reports MITNC-1.0')
      same(loadExternalAgentStore(routeEnv).providers['iso-acp'].command, process.execPath, 'rejected set-command leaves stored command unchanged')

      // After-create test handshake through route (real fake ACP child).
      const logCountBeforeTest = readFileSync(probeLog, 'utf8').trim().split(/\r?\n/).filter(Boolean).length
      response = await postRoute({ action: 'test', provider: 'iso-acp', accountId: 'host' })
      same(response.status, 200, 'route test after create returns HTTP 200')
      same(response.body.ok, true, 'route test after create ok=true')
      same(response.body.agentName, 'MockCustomACP', 'route test returns real ACP agentName')
      same(response.body.agentVersion, '1.0.0', 'route test returns real ACP agentVersion')
      same(response.body.protocolVersion, 1, 'route test returns protocolVersion')
      const logLinesAfterTest = readFileSync(probeLog, 'utf8').trim().split(/\r?\n/).filter(Boolean)
      same(logLinesAfterTest.length, logCountBeforeTest + 1, 'route test spawned one ACP initialize child')
      same(JSON.parse(logLinesAfterTest.at(-1)).customFlag, 'iso1', 'after-create test child received stored staticEnv')

      // Isolation mode home: add-account / activate / rename / remove-account with lease protection.
      response = await postRoute({ action: 'add-account', provider: 'iso-acp', id: 'work', label: 'Work' })
      same(response.status, 200, 'home isolation add-account returns HTTP 200')
      same(response.body.ok, true, 'add-account ok=true')
      const workHome = join(routeEnv.DSH_HOME, 'provider-agent-auth', 'iso-acp', 'work')
      ok(existsSync(workHome), 'isolated account home directory created under DSH_HOME/provider-agent-auth')
      savedStore = loadExternalAgentStore(routeEnv)
      savedEntry = savedStore.providers['iso-acp']
      eq(savedEntry.accounts.map((account) => account.id), ['host', 'work'], 'custom store includes host and isolated work account')
      same(savedEntry.active, 'host', 'new isolated account does not replace active host until activated')
      response = await postRoute({ action: 'activate', provider: 'iso-acp', accountId: 'work' })
      same(response.status, 200, 'activate isolated account returns HTTP 200')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      same(savedEntry.active, 'work', 'activate persists active isolated account')
      projectedProfile = routeRow.options.config.agents['iso-acp']
      same(projectedProfile.name, 'ISO ACP · Work', 'activated isolated profile name')
      same(projectedProfile.env.HOME, workHome, 'home isolation profile env HOME points to account home')
      same(projectedProfile.env.USERPROFILE, workHome, 'home isolation profile env USERPROFILE points to account home')
      same(projectedProfile.env[USAGE_ENV.ref], 'ISO_ACP_AGENT_WORK', 'activated isolated profile usage ref')
      same(projectedProfile.env.CUSTOM_FLAG, 'iso1', 'activated isolated profile keeps staticEnv')
      response = await postRoute({ action: 'rename', provider: 'iso-acp', accountId: 'work', label: 'Work Renamed' })
      same(response.status, 200, 'rename isolated account returns HTTP 200')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      same(savedEntry.accounts.find((account) => account.id === 'work').label, 'Work Renamed', 'rename persists account label')
      same(routeRow.options.config.agents['iso-acp'].name, 'ISO ACP · Work Renamed', 'rename reprojects profile name')
      same(routeRow.options.config.agents['iso-acp'].env.HOME, workHome, 'rename keeps isolated profile env')

      let lease = acquireAccountLease({ providerId: 'iso-acp', accountId: 'work', env: routeEnv })
      response = await postRoute({ action: 'remove-account', provider: 'iso-acp', accountId: 'work' })
      same(response.status, 409, 'active lease blocks custom remove-account with HTTP 409')
      same(response.body.code, 'ACCOUNT_IN_USE', 'custom remove-account 409 code')
      same(response.body.inUse, true, 'custom remove-account 409 inUse=true')
      same(response.body.count, 1, 'custom remove-account 409 count=1')
      includes(response.body.error, '1 个运行中进程/请求', 'custom remove-account 409 error carries count')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      ok(savedEntry.accounts.some((account) => account.id === 'work'), 'leased custom account remains in store after 409')
      ok(existsSync(workHome), 'leased custom account directory remains after 409')
      ok(routeRow.options.config.agents['iso-acp'] !== undefined, 'leased custom route remains projected after 409')
      lease.release()
      response = await postRoute({ action: 'remove-account', provider: 'iso-acp', accountId: 'work' })
      same(response.status, 200, 'custom remove-account succeeds after lease release')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      eq(savedEntry.accounts.map((account) => account.id), ['host'], 'removed isolated account dropped from custom store')
      same(savedEntry.active, 'host', 'removing active isolated account falls back to host')
      ok(!existsSync(workHome), 'removed isolated account directory deleted')
      projectedProfile = routeRow.options.config.agents['iso-acp']
      same(projectedProfile.name, 'ISO ACP · 默认环境', 'remove-account reprojects host profile')
      same(projectedProfile.env.CUSTOM_FLAG, 'iso1', 'host profile still carries staticEnv')
      notOk(Object.prototype.hasOwnProperty.call(projectedProfile.env, 'HOME'), 'host profile under home isolation has no HOME override')

      // Update config preserves accounts/active/loadBalance/enabled and reprojects.
      response = await postRoute({ action: 'add-account', provider: 'iso-acp', id: 'work2', label: 'Work Two' })
      same(response.status, 200, 'add second isolated account returns HTTP 200')
      const work2Home = join(routeEnv.DSH_HOME, 'provider-agent-auth', 'iso-acp', 'work2')
      ok(existsSync(work2Home), 'second isolated account directory created')
      response = await postRoute({ action: 'activate', provider: 'iso-acp', accountId: 'work2' })
      same(response.status, 200, 'activate second isolated account returns HTTP 200')
      response = await postRoute({ action: 'set-load-balance', provider: 'iso-acp', enabled: true })
      same(response.status, 200, 'enable loadBalance on custom provider returns HTTP 200')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      const accountsBeforeUpdate = structuredClone(savedEntry.accounts)
      same(savedEntry.active, 'work2', 'active account before update')
      same(savedEntry.loadBalance, true, 'loadBalance before update')
      same(savedEntry.enabled, true, 'enabled before update')
      response = await postRoute({
        action: 'update-custom-provider', provider: 'iso-acp', name: 'ISO ACP v2',
        command: process.execPath, acpArgs: [fakeAcpPath, '--updated'],
        staticEnv: { CUSTOM_FLAG: 'iso2', CUSTOM_ACP_LOG: probeLog },
        isolationMode: 'env', isolationEnv: 'ISO_CUSTOM_HOME',
        loginCommandText: 'iso-acp login v2', summary: 'Updated ISO summary',
      })
      same(response.status, 200, 'update-custom-provider returns HTTP 200')
      same(response.body.ok, true, 'update-custom-provider ok=true')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      same(savedEntry.name, 'ISO ACP v2', 'update changes name')
      same(savedEntry.command, process.execPath, 'update changes command')
      eq(savedEntry.acpArgs, [fakeAcpPath, '--updated'], 'update changes acpArgs')
      eq(savedEntry.staticEnv, { CUSTOM_FLAG: 'iso2', CUSTOM_ACP_LOG: probeLog }, 'update changes staticEnv')
      eq(savedEntry.isolation, { mode: 'env', envVar: 'ISO_CUSTOM_HOME' }, 'update changes isolation to env mode')
      same(savedEntry.loginCommandText, 'iso-acp login v2', 'update changes loginCommandText')
      same(savedEntry.summary, 'Updated ISO summary', 'update changes summary')
      eq(savedEntry.accounts, accountsBeforeUpdate, 'update preserves custom accounts array')
      same(savedEntry.active, 'work2', 'update preserves active account')
      same(savedEntry.loadBalance, true, 'update preserves loadBalance=true')
      same(savedEntry.enabled, true, 'update preserves enabled=true')
      projectedProfile = routeRow.options.config.agents['iso-acp']
      same(projectedProfile.name, 'ISO ACP v2 · Work Two', 'update reprojects profile name')
      eq(projectedProfile.args.slice(2), [fakeAcpPath, '--updated'], 'update reprojects acpArgs')
      same(projectedProfile.env.CUSTOM_FLAG, 'iso2', 'update reprojects new staticEnv')
      same(projectedProfile.env.ISO_CUSTOM_HOME, work2Home, 'env isolation profile injects configured variable')
      same(projectedProfile.env[USAGE_ENV.ref], 'ISO_ACP_AGENT_WORK2', 'update reprojects active usage ref')
      notOk(Object.prototype.hasOwnProperty.call(projectedProfile.env, 'HOME'), 'switching to env isolation removes HOME override')
      const updatedRow = response.body.providers.find((row) => row.id === 'iso-acp')
      same(updatedRow?.name, 'ISO ACP v2', 'update response snapshot has new name')
      same(updatedRow?.isolationMode, 'env', 'update response snapshot isolationMode=env')
      same(updatedRow?.isolationEnvVar, 'ISO_CUSTOM_HOME', 'update response snapshot isolationEnvVar')
      same(updatedRow?.isolationEnv, 'ISO_CUSTOM_HOME', 'update response snapshot isolationEnv')
      same(updatedRow?.supportsIsolatedAccounts, true, 'env isolation snapshot supportsIsolatedAccounts=true')

      // Isolation mode env: add-account / activate / rename / remove-account with lease protection.
      response = await postRoute({ action: 'add-account', provider: 'iso-acp', id: 'work3', label: 'Work Three' })
      same(response.status, 200, 'env isolation add-account returns HTTP 200')
      const work3Home = join(routeEnv.DSH_HOME, 'provider-agent-auth', 'iso-acp', 'work3')
      ok(existsSync(work3Home), 'env isolation account home directory created')
      response = await postRoute({ action: 'activate', provider: 'iso-acp', accountId: 'work3' })
      same(response.status, 200, 'env isolation activate returns HTTP 200')
      projectedProfile = routeRow.options.config.agents['iso-acp']
      same(projectedProfile.name, 'ISO ACP v2 · Work Three', 'env isolation activated profile name')
      same(projectedProfile.env.ISO_CUSTOM_HOME, work3Home, 'env isolation injects ISO_CUSTOM_HOME for active account')
      same(projectedProfile.env[USAGE_ENV.ref], 'ISO_ACP_AGENT_WORK3', 'env isolation active usage ref')
      response = await postRoute({ action: 'rename', provider: 'iso-acp', accountId: 'work3', label: 'Work Three Renamed' })
      same(response.status, 200, 'env isolation rename returns HTTP 200')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      same(savedEntry.accounts.find((account) => account.id === 'work3').label, 'Work Three Renamed', 'env isolation rename persisted')
      same(routeRow.options.config.agents['iso-acp'].name, 'ISO ACP v2 · Work Three Renamed', 'env isolation rename reprojected')
      lease = acquireAccountLease({ providerId: 'iso-acp', accountId: 'work3', env: routeEnv })
      response = await postRoute({ action: 'remove-account', provider: 'iso-acp', accountId: 'work3' })
      same(response.status, 409, 'env isolation remove-account blocked by active lease with HTTP 409')
      same(response.body.code, 'ACCOUNT_IN_USE', 'env isolation remove-account 409 code')
      same(response.body.count, 1, 'env isolation remove-account 409 count=1')
      ok(existsSync(work3Home), 'env isolation leased directory preserved after 409')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      ok(savedEntry.accounts.some((account) => account.id === 'work3'), 'env isolation leased account preserved after 409')
      lease.release()
      response = await postRoute({ action: 'remove-account', provider: 'iso-acp', accountId: 'work3' })
      same(response.status, 200, 'env isolation remove-account succeeds after lease release')
      savedEntry = loadExternalAgentStore(routeEnv).providers['iso-acp']
      same(savedEntry.active, 'host', 'removing active env-isolated account falls back to host')
      ok(!existsSync(work3Home), 'env isolation removed account directory deleted')
      eq(savedEntry.accounts.map((account) => account.id), ['host', 'work2'], 'env isolation store keeps remaining accounts')
      projectedProfile = routeRow.options.config.agents['iso-acp']
      notOk(Object.prototype.hasOwnProperty.call(projectedProfile.env, 'ISO_CUSTOM_HOME'), 'host fallback does not inherit ISO_CUSTOM_HOME')
      same(projectedProfile.env[USAGE_ENV.ref], 'ISO_ACP_AGENT_SYSTEM', 'host fallback usage ref')

      // remove-provider is blocked by an active lease, then clears store, isolated dirs and route after release.
      lease = acquireAccountLease({ providerId: 'iso-acp', accountId: 'work2', env: routeEnv })
      response = await postRoute({ action: 'remove-provider', provider: 'iso-acp' })
      same(response.status, 409, 'active lease blocks custom remove-provider with HTTP 409')
      same(response.body.code, 'ACCOUNT_IN_USE', 'custom remove-provider 409 code')
      same(response.body.inUse, true, 'custom remove-provider 409 inUse=true')
      same(response.body.count, 1, 'custom remove-provider 409 count=1')
      includes(response.body.error, 'ISO ACP v2', 'custom remove-provider 409 names provider')
      includes(response.body.error, '1 个运行中进程/请求', 'custom remove-provider 409 error carries count')
      savedStore = loadExternalAgentStore(routeEnv)
      ok(savedStore.providers['iso-acp'] !== undefined, 'custom provider remains after remove-provider 409')
      same(savedStore.providers['iso-acp'].enabled, true, 'custom provider stays enabled after remove-provider 409')
      ok(existsSync(work2Home), 'isolated custom account directory remains after remove-provider 409')
      ok(routeRow.options.config.agents['iso-acp'] !== undefined, 'custom dsh-acp-adapter route remains after remove-provider 409')
      lease.release()
      response = await postRoute({ action: 'remove-provider', provider: 'iso-acp' })
      same(response.status, 200, 'custom remove-provider succeeds after lease release')
      same(response.body.ok, true, 'custom remove-provider after release ok=true')
      savedStore = loadExternalAgentStore(routeEnv)
      same(savedStore.providers['iso-acp'], undefined, 'remove-provider deletes store.providers[iso-acp]')
      ok(!existsSync(join(routeEnv.DSH_HOME, 'provider-agent-auth', 'iso-acp')), 'remove-provider clears custom isolated directory root')
      notOk(Object.prototype.hasOwnProperty.call(routeRow.options.config.agents, 'iso-acp'), 'remove-provider removes dsh-acp-adapter route')
      notOk(savedStore.managedRouteKeys.includes('iso-acp'), 'remove-provider removes iso-acp from managedRouteKeys')
      eq(routeRow.options.config.agents['user-route'], keepUserRoute, 'remove-provider preserves user-route')
      eq(routeRow.options.config.agents.grok, keepGrokRoute, 'remove-provider preserves user grok route')
      notOk(response.body.providers.some((row) => row.id === 'iso-acp'), 'remove-provider response snapshot excludes removed custom provider')

      // Simplified command-only creation: test-custom without id/name, route-derived provider IDs, duplicate -2/-3.
      const simplifiedKeysBefore = Object.keys(loadExternalAgentStore(routeEnv).providers)
      response = await postRoute({
        action: 'test-custom', name: '', command: process.execPath, acpArgs: [fakeAcpPath],
        staticEnv: { CUSTOM_FLAG: 'no-id', CUSTOM_ACP_LOG: probeLog },
      })
      same(response.status, 200, 'test-custom without id/name returns HTTP 200')
      same(response.body.ok, true, 'test-custom without id/name ok=true')
      same(response.body.agentName, 'MockCustomACP', 'test-custom without id/name returns real ACP agentName')
      same(response.body.protocolVersion, 1, 'test-custom without id/name returns protocolVersion')
      same(JSON.parse(readFileSync(probeLog, 'utf8').trim().split(/\r?\n/).at(-1)).customFlag, 'no-id', 'test-custom without id reaches child with staticEnv')
      eq(Object.keys(loadExternalAgentStore(routeEnv).providers), simplifiedKeysBefore, 'test-custom without id/name persists no provider')

      response = await postRoute({ action: 'add-custom-provider', command: fakeAcpPath })
      same(response.status, 200, 'command-only add-custom-provider returns HTTP 200')
      same(response.body.ok, true, 'command-only add-custom-provider ok=true')
      same(response.body.provider, 'fake-custom-acp', 'route returns derived provider ID fake-custom-acp')
      const commandOnlyRow = response.body.providers.find((row) => row.id === 'fake-custom-acp')
      same(commandOnlyRow?.name, 'fake-custom-acp', 'route snapshot name derives from command basename')
      same(commandOnlyRow?.custom, true, 'derived route row is custom')
      savedStore = loadExternalAgentStore(routeEnv)
      same(savedStore.providers['fake-custom-acp']?.name, 'fake-custom-acp', 'store persists derived name')
      same(savedStore.providers['fake-custom-acp']?.command, fakeAcpPath, 'store persists only-command value')
      eq(savedStore.providers['fake-custom-acp']?.accounts.map((account) => account.id), ['host'], 'derived provider seeds host account')
      projectedProfile = routeRow.options.config.agents['fake-custom-acp']
      ok(projectedProfile !== undefined, 'command-only provider projected into dsh-acp-adapter')
      same(projectedProfile.name, 'fake-custom-acp · 默认环境', 'command-only projected profile name uses derived name')
      eq(projectedProfile.args, [PROXY_PATH, fakeAcpPath], 'command-only projected args use command as launch executable')
      same(projectedProfile.env[USAGE_ENV.provider], 'fake-custom-acp', 'command-only profile USAGE_ENV.provider uses derived ID')
      same(projectedProfile.env[USAGE_ENV.ref], 'FAKE_CUSTOM_ACP_AGENT_SYSTEM', 'command-only profile USAGE_ENV.ref uses derived ID')
      notOk(Object.prototype.hasOwnProperty.call(projectedProfile, 'runtime'), 'command-only projected profile omits runtime')

      response = await postRoute({ action: 'add-custom-provider', command: fakeAcpPath })
      same(response.status, 200, 'second command-only add returns HTTP 200')
      same(response.body.provider, 'fake-custom-acp-2', 'second identical command derives -2 provider ID')
      same(loadExternalAgentStore(routeEnv).providers['fake-custom-acp-2']?.name, 'fake-custom-acp', 'second derived provider keeps command-derived name')
      response = await postRoute({ action: 'add-custom-provider', command: fakeAcpPath })
      same(response.status, 200, 'third command-only add returns HTTP 200')
      same(response.body.provider, 'fake-custom-acp-3', 'third identical command derives -3 provider ID')
      same(loadExternalAgentStore(routeEnv).providers['fake-custom-acp-3']?.name, 'fake-custom-acp', 'third derived provider keeps command-derived name')
      eq(response.body.providers.filter((row) => row.id.startsWith('fake-custom-acp')).map((row) => row.id), ['fake-custom-acp', 'fake-custom-acp-2', 'fake-custom-acp-3'], 'snapshot appends all derived providers in insertion order')
      ok(routeRow.options.config.agents['fake-custom-acp-2'] !== undefined && routeRow.options.config.agents['fake-custom-acp-3'] !== undefined, 'duplicate derived providers all projected into dsh-acp-adapter')

      response = await postRoute({ action: 'add-custom-provider', id: 'fake-custom-acp', name: 'Explicit Duplicate', command: fakeAcpPath })
      same(response.status, 400, 'explicit duplicate ID still rejected after auto-derived provider exists')
      includes(response.body.error, '已存在', 'explicit duplicate ID error names existing provider')
      response = await postRoute({ action: 'add-custom-provider', id: 'Bad_ID', name: 'Bad ID', command: fakeAcpPath })
      same(response.status, 400, 'explicit invalid ID still rejected')
      includes(response.body.error, '必须匹配', 'explicit invalid ID error reports pattern requirement')
      response = await postRoute({ action: 'add-custom-provider', id: 'grok', name: 'Reserved', command: fakeAcpPath })
      same(response.status, 400, 'explicit reserved ID still rejected')
      includes(response.body.error, '保留', 'explicit reserved ID error reports reserved conflict')

      response = await postRoute({ action: 'add-custom-provider', command: '/usr/bin/claude' })
      same(response.status, 400, 'command-only claude command is rejected by route')
      includes(response.body.error, 'MITNC-1.0', 'command-only claude command reports MITNC-1.0')
      response = await postRoute({ action: 'add-custom-provider', command: process.execPath, acpArgs: ['--x', 'anthro', 'pic'] })
      same(response.status, 400, 'command-only cross-argument anthropic acpArgs is rejected by route')
      includes(response.body.error, 'MITNC-1.0', 'command-only anthropic acpArgs reports MITNC-1.0')
      eq(Object.keys(loadExternalAgentStore(routeEnv).providers).filter((key) => key.startsWith('fake-custom-acp')), ['fake-custom-acp', 'fake-custom-acp-2', 'fake-custom-acp-3'], 'rejected command-only additions persist no extra provider')

      response = await postRoute({
        action: 'update-custom-provider', provider: 'fake-custom-acp-3', name: '', command: 'C:\\New\\Better Agent.exe',
      })
      same(response.status, 200, 'update-custom-provider name empty returns HTTP 200')
      same(loadExternalAgentStore(routeEnv).providers['fake-custom-acp-3']?.name, 'Better Agent', 'route update empty name falls back to new command basename')
      eq(loadExternalAgentStore(routeEnv).providers['fake-custom-acp-3']?.accounts.map((account) => account.id), ['host'], 'route update empty name preserves accounts')
      same(routeRow.options.config.agents['fake-custom-acp-3']?.name, 'Better Agent · 默认环境', 'route update empty name reprojects profile name')
      same(response.body.providers.find((row) => row.id === 'fake-custom-acp-3')?.name, 'Better Agent', 'route update empty name returns snapshot derived name')

      for (const dispose of routeDisposers.reverse()) { try { dispose() } catch {} }
    } finally {
      process.env.DSH_HOME = previousDshHome
    }
  })

  await runSection('17. Cordis 4 strict Context Proxy + leftover auth directory isolation', async () => {
    const previousDshHome = process.env.DSH_HOME
    const strictRoot = join(ROOT, 'strict-cordis-and-leftover-auth')
    const dshHome = join(strictRoot, 'dsh')
    mkdirSync(dshHome, { recursive: true })
    process.env.DSH_HOME = dshHome
    const disposers = []
    try {
      // Seed leftover acct-1, acct-2 and work directories from a prior remove,
      // while provider-external-agents.json has no enabled providers.
      const codebuddyAuthDir = join(dshHome, 'provider-agent-auth', 'codebuddy')
      for (const dirName of ['acct-1', 'acct-2', 'work']) {
        const dirPath = join(codebuddyAuthDir, dirName)
        mkdirSync(dirPath, { recursive: true })
        writeFileSync(join(dirPath, 'stale.txt'), `stale-${dirName}`, 'utf8')
      }

      const routeRow = {
        options: {
          id: 'include:dsh-acp-adapter',
          config: { agents: { grok: { name: 'Grok', command: 'grok' } } },
        },
      }
      const routeEditor = {
        entries: () => [routeRow],
        async edit(entry, change) {
          const next = change(entry.options.config)
          if (next !== entry.options.config) entry.options.config = next
        },
      }
      const routes = new Map()
      const makeStrictCordisCtx = (injected = {}, extras = {}) => new Proxy({}, {
        get(_target, prop) {
          if (prop === 'get') return (name) => injected[name]
          if (Object.prototype.hasOwnProperty.call(extras, prop)) return extras[prop]
          if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(injected, prop)) {
            return injected[prop]
          }
          if (typeof prop === 'symbol') return undefined
          throw new Error(`cannot get property "${String(prop)}" without inject`)
        },
      })
      const editorChild = makeStrictCordisCtx(
        { configEditor: routeEditor },
        {
          effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
        },
      )
      const connectionChild = makeStrictCordisCtx(
        {
          connection: {
            fetch: {
              register(route) {
                routes.set(route.path, route)
                return () => routes.delete(route.path)
              },
            },
          },
        },
        {
          effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
        },
      )
      const outerCtx = makeStrictCordisCtx(
        {},
        {
          logger: { info() {}, warn() {}, error() {} },
          inject(deps, callback) {
            if (deps.includes('configEditor')) callback(editorChild)
            if (deps.includes('connection')) callback(connectionChild)
          },
        },
      )

      externalAgentsModule.registerExternalAgents(outerCtx)
      const route = routes.get('/api/provider-external-agents')
      ok(route !== undefined, 'strict Cordis registerExternalAgents registers /api/provider-external-agents')
      const postRoute = async (body) => {
        const res = await route.fetch(new Request('http://local/api/provider-external-agents', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }))
        return { status: res.status, body: await res.json() }
      }

      // 17a. Enabling CodeBuddy through a strict Cordis Proxy must succeed (no `cannot get property "entries" without inject`).
      const enableRes = await postRoute({ action: 'enable', provider: 'codebuddy', command: '' })
      same(enableRes.status, 200, 'POST enable codebuddy returns HTTP 200 on strict Cordis Proxy')
      same(enableRes.body.ok, true, 'POST enable codebuddy succeeds without uninjected property error')
      const storedAfterEnable = loadExternalAgentStore({ ...process.env, DSH_HOME: dshHome })
      same(storedAfterEnable.providers.codebuddy?.enabled, true, 'codebuddy is persisted as enabled after strict Cordis enable')

      // 17b. Adding a new account must skip leftover acct-1 / acct-2 directories on disk and pick acct-3.
      const add1Res = await postRoute({ action: 'add-account', provider: 'codebuddy', label: '' })
      same(add1Res.status, 200, 'POST add-account returns HTTP 200 on strict Cordis Proxy')
      same(add1Res.body.ok, true, 'POST add-account succeeds')
      const storedAfterAdd1 = loadExternalAgentStore({ ...process.env, DSH_HOME: dshHome })
      const added1 = storedAfterAdd1.providers.codebuddy?.accounts?.find((a) => a.source === 'isolated')
      ok(added1 !== undefined, 'codebuddy isolated account is persisted')
      same(added1.id, 'acct-3', 'add-account skips leftover acct-1 and acct-2 directories on disk')
      same(added1.home, join(codebuddyAuthDir, 'acct-3'), 'new account home points to clean acct-3 directory')
      ok(existsSync(added1.home), 'new acct-3 directory is created')
      same(readFileSync(join(codebuddyAuthDir, 'acct-1', 'stale.txt'), 'utf8'), 'stale-acct-1', 'leftover acct-1 directory is untouched')
      same(readFileSync(join(codebuddyAuthDir, 'acct-2', 'stale.txt'), 'utf8'), 'stale-acct-2', 'leftover acct-2 directory is untouched')
      ok(routeRow.options.config.agents.codebuddy !== undefined, 'strict Cordis Proxy projects codebuddy into dsh-acp-adapter agents')

      // 17c. Label whose slug collides with leftover `work` directory must skip `work` and pick acct-4.
      const add2Res = await postRoute({ action: 'add-account', provider: 'codebuddy', label: 'Work' })
      same(add2Res.status, 200, 'POST add-account with colliding slug label returns HTTP 200')
      const storedAfterAdd2 = loadExternalAgentStore({ ...process.env, DSH_HOME: dshHome })
      const added2 = storedAfterAdd2.providers.codebuddy?.accounts?.find((a) => a.label === 'Work')
      ok(added2 !== undefined, 'Work account is persisted')
      same(added2.id, 'acct-4', 'add-account skips leftover slug directory work on disk')
      same(readFileSync(join(codebuddyAuthDir, 'work', 'stale.txt'), 'utf8'), 'stale-work', 'leftover work directory is untouched')

      // 17d. startExternalAcpLoginJob must also skip leftover and existing dirs (allocating acct-5).
      const fakeLoginScript = join(strictRoot, 'fake-codebuddy-login.mjs')
      writeFileSync(fakeLoginScript, 'setTimeout(() => {}, 10000)\n', 'utf8')
      const loginJob = externalAgentsModule.startExternalAcpLoginJob({
        spec: externalAgentSpec('codebuddy'),
        entry: storedAfterAdd2.providers.codebuddy,
        label: '',
        env: { ...process.env, DSH_HOME: dshHome },
        platform: process.platform,
        launchOverride: { command: process.execPath, args: [fakeLoginScript], source: 'custom', cliPresent: true },
      })
      try {
        same(loginJob.snapshot().accountId, 'acct-5', 'startExternalAcpLoginJob allocates non-colliding acct-5')
      } finally {
        loginJob.cancel()
      }

      for (const dispose of disposers.reverse()) { try { dispose() } catch {} }
    } finally {
      process.env.DSH_HOME = previousDshHome
    }
  })

  await runSection('18. Unified provider-agents.json migration, LOGIN_IN_PROGRESS confirmation and safe login spawn', async () => {
    const previousDshHome = process.env.DSH_HOME
    const previousNoBrowser = process.env.DSH_PROVIDER_HUB_NO_BROWSER
    const unifiedRoot = join(ROOT, 'unified-store-and-guards')
    const migrateDsh = join(unifiedRoot, 'migrate-dsh')
    mkdirSync(migrateDsh, { recursive: true })
    process.env.DSH_HOME = migrateDsh
    process.env.DSH_PROVIDER_HUB_NO_BROWSER = '1'
    const disposers = []
    try {
      // 18a. Auto-migration merges all three legacy JSON files into one provider-agents.json.
      const grokHome = join(unifiedRoot, 'grok-home-1')
      const googleDir = join(unifiedRoot, 'google-dir-1')
      const cbHome = join(unifiedRoot, 'cb-home-1')
      mkdirSync(grokHome, { recursive: true })
      mkdirSync(googleDir, { recursive: true })
      mkdirSync(cbHome, { recursive: true })
      writeFileSync(join(grokHome, 'auth.json'), '{"u":{"email":"g@example.test"}}', 'utf8')
      writeFileSync(join(migrateDsh, 'provider-agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [{ id: 'grok-1', label: 'Grok One', home: grokHome, active: true, usageRef: 'GROK_BUILD_OAUTH' }],
        loadBalance: true,
      }), 'utf8')
      writeFileSync(join(migrateDsh, 'provider-google-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [{ id: 'g-1', dir: googleDir, source: 'isolated', email: 'ag@example.test', alias: 'AG One', label: 'ag@example.test', usageRef: 'GOOGLE_AI_PLAN_G_1' }],
        active: 'g-1',
        dismissedHostEmails: [],
        loadBalance: false,
      }), 'utf8')
      writeFileSync(join(migrateDsh, 'provider-external-agents.json'), JSON.stringify({
        version: 1,
        providers: {
          codebuddy: {
            enabled: true,
            command: '',
            active: 'acct-1',
            accounts: [{ id: 'acct-1', label: 'CB One', source: 'isolated', system: false, home: cbHome, usageRef: 'CODEBUDDY_AGENT_ACCT_1' }],
            dismissedHost: false,
            loadBalance: false,
          },
        },
        managedRouteKeys: ['codebuddy'],
      }), 'utf8')

      const { migrateLegacyAgentStores } = await import('../../dist/lib/agents/agent-store.js')
      const migrated = migrateLegacyAgentStores({ DSH_HOME: migrateDsh })
      same(migrated.migrated, true, 'migrateLegacyAgentStores reports migration from legacy files')
      const unifiedPath = join(migrateDsh, 'provider-agents.json')
      ok(existsSync(unifiedPath), 'provider-agents.json is created by migration')
      const unifiedJson = JSON.parse(readFileSync(unifiedPath, 'utf8'))
      same(unifiedJson.providers['grok-build']?.enabled, true, 'migrated grok-build is enabled')
      same(unifiedJson.providers['grok-build']?.loadBalance, true, 'migrated grok-build preserves loadBalance')
      same(unifiedJson.providers['grok-build']?.accounts?.[0]?.usageRef, 'GROK_BUILD_OAUTH', 'migrated grok-build preserves usageRef')
      same(unifiedJson.providers['google-ai-plan']?.enabled, true, 'migrated google-ai-plan is enabled')
      same(unifiedJson.providers['google-ai-plan']?.accounts?.[0]?.usageRef, 'GOOGLE_AI_PLAN_G_1', 'migrated google-ai-plan preserves usageRef')
      same(unifiedJson.providers.codebuddy?.enabled, true, 'migrated codebuddy is enabled')

      // 18b. Fresh DSH_HOME starts with all 12 official Agent Providers disabled (no built-in forced rows),
      // and unified /api/provider-external-agents supports enable + remove-provider + LOGIN_IN_PROGRESS confirmation.
      const freshDsh = join(unifiedRoot, 'fresh-dsh')
      mkdirSync(freshDsh, { recursive: true })
      process.env.DSH_HOME = freshDsh
      const routeRow = {
        options: {
          id: 'include:dsh-acp-adapter',
          config: { agents: {} },
        },
      }
      const routeEditor = {
        entries: () => [routeRow],
        async edit(entry, change) {
          const next = change(entry.options.config)
          if (next !== entry.options.config) entry.options.config = next
        },
      }
      const routes = new Map()
      const editorChild = {
        get(name) { return name === 'configEditor' ? routeEditor : undefined },
        effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
      }
      const connectionChild = {
        connection: {
          fetch: {
            register(route) {
              routes.set(route.path, route)
              return () => routes.delete(route.path)
            },
          },
        },
        effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
      }
      const grokMod = await import('../../dist/grok-agent.js')
      const outerCtx = {
        get() { return undefined },
        logger: { info() {}, warn() {}, error() {} },
        subagents: { registerProvider() {} },
        inject(deps, callback) {
          if (deps.includes('configEditor')) callback(editorChild)
          if (deps.includes('connection')) callback(connectionChild)
        },
      }
      grokMod.apply(outerCtx, { enabled: false, command: '' })
      const route = routes.get('/api/provider-external-agents')
      ok(route !== undefined, 'unified /api/provider-external-agents route is registered via grok-agent apply')
      const getRoute = async () => {
        const res = await route.fetch(new Request('http://local/api/provider-external-agents', { method: 'GET' }))
        return { status: res.status, body: await res.json() }
      }
      const postRoute = async (body) => {
        const res = await route.fetch(new Request('http://local/api/provider-external-agents', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }))
        return { status: res.status, body: await res.json() }
      }

      const initialGet = await getRoute()
      same(initialGet.status, 200, 'unified GET returns HTTP 200')
      const grokRow0 = initialGet.body.providers.find((p) => p.id === 'grok-build')
      const googleRow0 = initialGet.body.providers.find((p) => p.id === 'google-ai-plan')
      ok(grokRow0 !== undefined && googleRow0 !== undefined, 'unified GET includes grok-build and google-ai-plan alongside the 10 external providers')
      same(grokRow0.enabled, false, 'grok-build starts disabled in a fresh DSH_HOME')
      same(googleRow0.enabled, false, 'google-ai-plan starts disabled in a fresh DSH_HOME')

      // Enable & remove grok-build through unified API.
      const grokEnable = await postRoute({ action: 'enable', provider: 'grok-build', command: '' })
      same(grokEnable.status, 200, 'unified enable grok-build returns HTTP 200')
      same(grokEnable.body.providers.find((p) => p.id === 'grok-build')?.enabled, true, 'grok-build is enabled after unified enable')

      // Missing/invalid CLI fails cleanly in grok login-start without leaving empty auth dirs.
      const grokBadCmd = await postRoute({ action: 'set-command', provider: 'grok-build', command: join(unifiedRoot, 'nonexistent-grok-bin') })
      same(grokBadCmd.status, 200, 'set-command on grok-build succeeds')
      const grokBadLogin = await postRoute({ action: 'login-flow-start', provider: 'grok-build' })
      same(grokBadLogin.body.ok, false, 'grok login-flow-start with nonexistent CLI fails immediately instead of returning waiting')
      const authRootDir = join(freshDsh, 'provider-agent-auth')
      same(existsSync(authRootDir) ? readdirSync(authRootDir).filter((n) => n.startsWith('grok-login-')).length : 0, 0, 'failed grok login-start leaves no empty grok-login dir')

      const grokRemove = await postRoute({ action: 'remove-provider', provider: 'grok-build' })
      same(grokRemove.status, 200, 'unified remove-provider grok-build returns HTTP 200')
      same(grokRemove.body.providers.find((p) => p.id === 'grok-build')?.enabled, false, 'grok-build is disabled after remove-provider')

      // 18c. Active login flow blocks remove-provider with 409 LOGIN_IN_PROGRESS until force=true cancels it.
      const slowCli = join(unifiedRoot, process.platform === 'win32' ? 'slow-codebuddy.cmd' : 'slow-codebuddy.sh')
      const slowJs = join(unifiedRoot, 'slow-codebuddy.mjs')
      writeFileSync(slowJs, 'setTimeout(() => {}, 30000)\n', 'utf8')
      if (process.platform === 'win32') {
        writeFileSync(slowCli, `@echo off\r\n"${process.execPath}" "${slowJs}" %*\r\n`, 'utf8')
      } else {
        writeFileSync(slowCli, `#!/bin/sh\nexec "${process.execPath}" "${slowJs}" "$@"\n`, { mode: 0o755 })
      }
      const cbEnable = await postRoute({ action: 'enable', provider: 'codebuddy', command: slowCli })
      same(cbEnable.status, 200, 'enable codebuddy with slow CLI returns HTTP 200')
      const cbLoginStart = await postRoute({ action: 'login-flow-start', provider: 'codebuddy', methodId: 'internal' })
      same(cbLoginStart.body.login?.status, 'waiting', 'codebuddy login-flow-start enters waiting state')
      const blockedRemove = await postRoute({ action: 'remove-provider', provider: 'codebuddy' })
      same(blockedRemove.status, 409, 'remove-provider during active login returns HTTP 409')
      same(blockedRemove.body.code, 'LOGIN_IN_PROGRESS', 'remove-provider during active login reports LOGIN_IN_PROGRESS')
      same((await getRoute()).body.providers.find((p) => p.id === 'codebuddy')?.enabled, true, 'blocked remove keeps codebuddy enabled')
      const forcedRemove = await postRoute({ action: 'remove-provider', provider: 'codebuddy', force: true })
      same(forcedRemove.status, 200, 'remove-provider with force=true returns HTTP 200')
      same(forcedRemove.body.providers.find((p) => p.id === 'codebuddy')?.enabled, false, 'force remove deletes codebuddy and cancels its login job')
      const postRemoveStatus = await postRoute({ action: 'login-flow-status', provider: 'codebuddy' })
      same(postRemoveStatus.body.login?.status, 'idle', 'active login job is cancelled and removed after force remove-provider')

      for (const dispose of disposers.reverse()) { try { dispose() } catch {} }
    } finally {
      process.env.DSH_HOME = previousDshHome
      if (previousNoBrowser === undefined) delete process.env.DSH_PROVIDER_HUB_NO_BROWSER
      else process.env.DSH_PROVIDER_HUB_NO_BROWSER = previousNoBrowser
    }
  })

  // =========================================================================
  // 19. Qoder non-JSON auth/login identity, Junie isolation env, Amp managed
  //     `amp-acp --setup` stdin-secret onboarding and real credentials isolation
  // =========================================================================
  await runSection('19. Qoder non-JSON auth + public status identity and Amp managed amp-acp --setup stdin-secret login', async () => {
    const fixRoot = join(ROOT, 'auth-login-fixes')
    mkdirSync(fixRoot, { recursive: true })
    const makeEnv = (name) => {
      const base = join(fixRoot, name)
      for (const sub of ['bin', 'home', 'local', 'appdata', 'dsh', 'xdg-config', 'xdg-data']) {
        mkdirSync(join(base, sub), { recursive: true })
      }
      return {
        PATH: join(base, 'bin'),
        HOME: join(base, 'home'),
        USERPROFILE: join(base, 'home'),
        LOCALAPPDATA: join(base, 'local'),
        APPDATA: join(base, 'appdata'),
        DSH_HOME: join(base, 'dsh'),
        XDG_CONFIG_HOME: join(base, 'xdg-config'),
        XDG_DATA_HOME: join(base, 'xdg-data'),
      }
    }
    const qoderSpec = externalAgentSpec('qoder')
    const ampSpec = externalAgentSpec('amp')

    // -----------------------------------------------------------------------
    // 19a. Qoder CLI 1.1.92 writes .qoder/.auth/user (non-JSON bytes), not auth.json.
    // -----------------------------------------------------------------------
    eq([...qoderSpec.authMarkers], ['.qoder/.auth/user', '.qoder/auth.json', 'auth.json'], 'qoder authMarkers prefer the 1.1.92 non-JSON session file')
    eq([...qoderSpec.loginFlow.args], ['login'], 'qoder still logs in with the managed qodercli login command')
    const qoderMarkerHome = join(fixRoot, 'qoder-marker-home')
    mkdirSync(join(qoderMarkerHome, '.qoder', '.auth'), { recursive: true })
    writeFileSync(
      join(qoderMarkerHome, '.qoder', '.auth', 'user'),
      Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x7b, 0x22, 0x71, 0x6f, 0x64, 0x65, 0x72]),
    )
    eq(
      inspectExternalAccountAuth(qoderSpec, { id: 'work', label: 'Work', source: 'isolated', system: false, home: qoderMarkerHome }, {}, process.platform),
      { authPresent: true },
      'qoder .qoder/.auth/user non-JSON encoded bytes make inspectExternalAccountAuth report authPresent=true without parsing',
    )
    const qoderLegacyHome = join(fixRoot, 'qoder-legacy-marker')
    mkdirSync(join(qoderLegacyHome, '.qoder'), { recursive: true })
    writeFileSync(join(qoderLegacyHome, '.qoder', 'auth.json'), '{"user":{"email":"legacy@example.test"}}')
    same(
      inspectExternalAccountAuth(qoderSpec, { id: 'legacy', label: 'Legacy', source: 'isolated', system: false, home: qoderLegacyHome }, {}, process.platform).authPresent,
      true,
      'qoder legacy .qoder/auth.json marker remains accepted',
    )

    const mockQoder = join(fixRoot, 'mock-qoder-cli.mjs')
    writeFileSync(
      mockQoder,
      [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        "const mode = process.env.QODER_MOCK_MODE || 'ok'",
        "const statusMarker = process.env.QODER_STATUS_MARKER || ''",
        "if (process.argv.includes('status')) {",
        "  if (statusMarker) writeFileSync(statusMarker, 'status ran')",
        "  if (mode === 'status-fail') { process.stderr.write('status is unavailable right now\\n'); process.exit(3) }",
        "  process.stdout.write('Qoder CLI status\\nUsername: qoder_alice\\nEmail: Alice.Qoder@Example.Test\\nToken: super-secret-token-should-not-leak\\nSession: opaque-cookie-value\\n')",
        '  process.exit(0)',
        '}',
        "const home = process.env.HOME || process.env.USERPROFILE || ''",
        "mkdirSync(join(home, '.qoder', '.auth'), { recursive: true })",
        "writeFileSync(join(home, '.qoder', '.auth', 'user'), Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x71, 0x6f, 0x64, 0x65, 0x72]))",
        "process.stdout.write('Open https://qoder.test/login to sign in\\n')",
        'setTimeout(() => process.exit(0), 140)',
        '',
      ].join('\n'),
    )
    const qoderEnv = makeEnv('qoder-status-ok')
    let qoderPayload = null
    const qoderJob = startExternalLoginFlowJob({
      spec: qoderSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Qoder Work',
      env: { ...qoderEnv, QODER_MOCK_MODE: 'ok' },
      launchOverride: { command: process.execPath, args: [mockQoder], source: 'custom', cliPresent: true, supportsStatus: true },
      onComplete: async (payload) => {
        qoderPayload = payload
        return { label: payload.publicName || payload.rawLabel || 'Qoder' }
      },
    })
    const qoderInit = await qoderJob.waitInitial(2000)
    same(qoderInit.strategy, 'cli-browser')
    same(qoderInit.authUrl, 'https://qoder.test/login')
    const qoderDeadline = Date.now() + 5000
    while (qoderJob.status === 'waiting' && Date.now() < qoderDeadline) await sleep(50)
    same(qoderJob.status, 'authenticated', `expected Qoder authenticated; got ${JSON.stringify(qoderJob.snapshot())}`)
    ok(qoderPayload !== null, 'qoder login completion delivered a payload')
    same(qoderPayload?.publicName, 'qoder_alice', 'qoder login completion enriches publicLabel from the public Username status line')
    same(qoderPayload?.identityKey, 'email:alice.qoder@example.test', 'qoder login completion prefers the lowercased public Email for identityKey')
    same(qoderJob.snapshot().accountLabel, 'qoder_alice', 'qoder account label uses the enriched public identity')
    excludes(JSON.stringify(qoderPayload), 'super-secret-token-should-not-leak', 'qoder status Token line never reaches the completion payload')
    excludes(JSON.stringify(qoderPayload), 'opaque-cookie-value', 'qoder status Session line never reaches the completion payload')
    excludes(JSON.stringify(qoderJob.snapshot()), 'super-secret-token-should-not-leak', 'qoder job snapshot never contains status token lines')
    same(existsSync(join(qoderPayload.targetAccount.home, '.qoder', '.auth', 'user')), true, 'qoder login left the non-JSON session file on disk')
    eq(
      inspectExternalAccountAuth(qoderSpec, qoderPayload.targetAccount, qoderEnv, process.platform),
      { authPresent: true },
      'qoder inspectExternalAccountAuth stays purely file-based and reports the completed login',
    )

    // launchOverride without explicit status support is never probed.
    const skippedStatusMarker = join(fixRoot, 'qoder-status-skipped.marker')
    let skippedPayload = null
    const skippedQoderJob = startExternalLoginFlowJob({
      spec: qoderSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Qoder No Status',
      env: { ...makeEnv('qoder-status-skipped'), QODER_STATUS_MARKER: skippedStatusMarker },
      launchOverride: { command: process.execPath, args: [mockQoder], source: 'custom', cliPresent: true },
      onComplete: async (payload) => {
        skippedPayload = payload
        return { label: payload.publicName || payload.rawLabel || 'Qoder' }
      },
    })
    await skippedQoderJob.waitInitial(2000)
    const skippedDeadline = Date.now() + 4000
    while (skippedQoderJob.status === 'waiting' && Date.now() < skippedDeadline) await sleep(50)
    same(skippedQoderJob.status, 'authenticated')
    same(skippedPayload?.publicName, '', 'qoder launchOverride without supportsStatus yields no status-derived identity')
    same(skippedPayload?.identityKey, '')
    notOk(existsSync(skippedStatusMarker), 'launchOverride without supportsStatus skips the qoder status probe')

    // A failing status probe is non-fatal: login still completes without identity.
    let failedStatusPayload = null
    const failedStatusJob = startExternalLoginFlowJob({
      spec: qoderSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Qoder Status Fail',
      env: { ...makeEnv('qoder-status-fail'), QODER_MOCK_MODE: 'status-fail' },
      launchOverride: { command: process.execPath, args: [mockQoder], source: 'custom', cliPresent: true, supportsStatus: true },
      onComplete: async (payload) => {
        failedStatusPayload = payload
        return { label: payload.rawLabel || 'Qoder' }
      },
    })
    await failedStatusJob.waitInitial(2000)
    const failedStatusDeadline = Date.now() + 5000
    while (failedStatusJob.status === 'waiting' && Date.now() < failedStatusDeadline) await sleep(50)
    same(failedStatusJob.status, 'authenticated', 'qoder status probe failure is completely non-fatal')
    same(failedStatusPayload?.publicName, '')
    same(failedStatusPayload?.identityKey, '', 'failed qoder status probe falls back to the file-only identity')

    // -----------------------------------------------------------------------
    // 19b. Amp host-synced default directory + credentials.json never parsed.
    // -----------------------------------------------------------------------
    const ampHostProbe = { id: 'host', label: 'Host', source: 'synced', system: false, home: '' }
    const writeCredFile = (dir, data) => {
      mkdirSync(dir, { recursive: true })
      const file = join(dir, 'credentials.json')
      writeFileSync(file, JSON.stringify(data))
      return file
    }
    const ampHostRoot = join(fixRoot, 'amp-host-defaults')
    const winRoaming = join(ampHostRoot, 'win-roaming')
    writeCredFile(join(winRoaming, 'amp-acp'), { apiKey: 'amp-host-win-secret', email: 'host-win@example.test', username: 'hostwin' })
    eq(
      inspectExternalAccountAuth(ampSpec, ampHostProbe, { APPDATA: winRoaming }, 'win32'),
      { authPresent: true },
      'host-synced Amp on win32 finds credentials.json under %APPDATA%/amp-acp without parsing it',
    )
    const winProfile = join(ampHostRoot, 'win-profile')
    writeCredFile(join(winProfile, 'AppData', 'Roaming', 'amp-acp'), { apiKey: 'amp-host-profile-secret' })
    eq(
      inspectExternalAccountAuth(ampSpec, ampHostProbe, { USERPROFILE: winProfile }, 'win32'),
      { authPresent: true },
      'host-synced Amp on win32 falls back to USERPROFILE/AppData/Roaming/amp-acp when APPDATA is absent',
    )
    const posixConfig = join(ampHostRoot, 'posix-config')
    writeCredFile(join(posixConfig, 'amp-acp'), { apiKey: 'amp-host-posix-secret', email: 'host-posix@example.test' })
    eq(
      inspectExternalAccountAuth(ampSpec, ampHostProbe, { XDG_CONFIG_HOME: posixConfig }, 'linux'),
      { authPresent: true },
      'host-synced Amp on POSIX finds credentials.json under $XDG_CONFIG_HOME/amp-acp without parsing it',
    )
    const posixHome = join(ampHostRoot, 'posix-home')
    writeCredFile(join(posixHome, '.config', 'amp-acp'), { apiKey: 'amp-host-posix-home-secret' })
    eq(
      inspectExternalAccountAuth(ampSpec, ampHostProbe, { HOME: posixHome }, 'linux'),
      { authPresent: true },
      'host-synced Amp on POSIX falls back to HOME/.config/amp-acp when XDG_CONFIG_HOME is absent',
    )

    const credentialLikePayload = {
      apiKey: 'amp-credential-secret-must-not-leak',
      email: 'amp-private@example.test',
      username: 'amp-private-user',
      userId: 'amp-private-uid',
      user: { email: 'nested-private@example.test', userId: 'nested-amp-uid', username: 'nested-user' },
    }
    const ampInspectLinuxHome = join(fixRoot, 'amp-inspect-linux')
    writeCredFile(join(ampInspectLinuxHome, '.config', 'amp-acp'), credentialLikePayload)
    eq(
      inspectExternalAccountAuth(ampSpec, { id: 'work', label: 'Work', source: 'isolated', system: false, home: ampInspectLinuxHome }, {}, 'linux'),
      { authPresent: true },
      'POSIX isolated amp credentials.json is stat-only: no public identity is parsed from it',
    )
    const ampInspectWinHome = join(fixRoot, 'amp-inspect-win')
    writeCredFile(join(ampInspectWinHome, 'AppData', 'Roaming', 'amp-acp'), credentialLikePayload)
    eq(
      inspectExternalAccountAuth(ampSpec, { id: 'work', label: 'Work', source: 'isolated', system: false, home: ampInspectWinHome }, {}, 'win32'),
      { authPresent: true },
      'win32 isolated amp AppData/Roaming credentials.json is stat-only: no public identity is parsed from it',
    )
    const ampInspectRootHome = join(fixRoot, 'amp-inspect-root')
    mkdirSync(ampInspectRootHome, { recursive: true })
    writeFileSync(join(ampInspectRootHome, 'credentials.json'), JSON.stringify(credentialLikePayload))
    eq(
      inspectExternalAccountAuth(ampSpec, { id: 'work', label: 'Work', source: 'isolated', system: false, home: ampInspectRootHome }, {}, 'win32'),
      { authPresent: true },
      'root credentials.json marker still reports authPresent without parsing',
    )
    const ampInspectLegacyHome = join(fixRoot, 'amp-inspect-secrets')
    mkdirSync(ampInspectLegacyHome, { recursive: true })
    writeFileSync(join(ampInspectLegacyHome, 'secrets.json'), JSON.stringify({ apiKey: 'legacy-secret', email: 'legacy-public@example.test' }))
    eq(
      inspectExternalAccountAuth(ampSpec, { id: 'legacy', label: 'Legacy', source: 'isolated', system: false, home: ampInspectLegacyHome }, {}, 'linux'),
      { authPresent: true },
      'legacy amp secrets.json marker remains accepted without parsing',
    )

    // -----------------------------------------------------------------------
    // 19c. Amp cli-stdin-secret job: `amp-acp --setup` reads the trimmed API key from stdin.
    // -----------------------------------------------------------------------
    const writeAmpMock = (file, recordExpr) => {
      writeFileSync(
        file,
        [
          "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'",
          "import { join } from 'node:path'",
          "const mode = process.env.AMP_MOCK_MODE || 'ok'",
          `const recordFile = ${recordExpr}`,
          'const args = process.argv.slice(2)',
          "if (!args.includes('--setup')) { process.stderr.write('missing --setup\\n'); process.exit(64) }",
          "let input = ''",
          "process.stdin.setEncoding('utf8')",
          "process.stdin.on('data', (chunk) => { input += chunk })",
          "process.stdin.on('end', () => {",
          "  if (recordFile) appendFileSync(recordFile, JSON.stringify({ argv: args, input: input.replace(/\\r?\\n$/, ''), rawEndsWithNewline: input.endsWith('\\n') }) + '\\n')",
          "  if (mode === 'fail') { process.stderr.write('Invalid API key: ' + input.trim() + '\\n'); process.exit(1) }",
          "  if (mode === 'no-file') { process.stdout.write('done without credentials\\n'); process.exit(0) }",
          "  const dir = process.platform === 'win32' ? join(process.env.APPDATA || '', 'amp-acp') : join(process.env.XDG_CONFIG_HOME || join(process.env.HOME || '', '.config'), 'amp-acp')",
          '  mkdirSync(dir, { recursive: true })',
          "  writeFileSync(join(dir, 'credentials.json'), JSON.stringify({ apiKey: input.trim(), email: 'amp-secret@example.test', username: 'amp-secret-user' }))",
          "  process.stdout.write('Amp credentials saved\\n')",
          '  process.exit(0)',
          '})',
          '',
        ].join('\n'),
      )
    }
    const ampMock = join(fixRoot, 'mock-amp-acp.mjs')
    writeAmpMock(ampMock, "process.env.AMP_MOCK_RECORD || ''")
    const ampEnv = makeEnv('amp-stdin-ok')
    const ampRecord = join(fixRoot, 'amp-stdin-record.jsonl')
    const ampGoodKey = 'amp_valid_key_abc123'
    let ampPayload = null
    let ampCompleted = 0
    const ampJob = startExternalLoginFlowJob({
      spec: ampSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Amp Main',
      env: { ...ampEnv, AMP_MOCK_RECORD: ampRecord, AMP_MOCK_MODE: 'ok' },
      launchOverride: { command: process.execPath, args: [ampMock, '--setup'], source: 'custom', cliPresent: true },
      onComplete: async (payload) => {
        ampPayload = payload
        ampCompleted += 1
        return { label: payload.rawLabel || payload.publicName || 'Amp' }
      },
    })
    const ampInit = await ampJob.waitInitial(2500)
    same(ampInit.status, 'waiting')
    same(ampInit.strategy, 'cli-stdin-secret')
    same(ampInit.mode, 'manual')
    same(ampInit.authUrl, 'https://ampcode.com/settings')
    same(ampInit.inputPlaceholder, '粘贴 Amp API Key')
    same(ampInit.submitLabel, '保存并添加')
    same(ampInit.autoOpensBrowser, false)
    same(ampInit.browserOpened, false)
    same(ampInit.message, '请前往 Amp 设置页复制 API Key，粘贴到下方提交完成登录。')
    same(ampInit.error, undefined)
    same(typeof ampJob.submit, 'function', 'cli-stdin-secret job exposes submit(secret)')
    excludes(JSON.stringify(ampInit), ampGoodKey)

    const emptySubmit = await ampJob.submit('   ')
    same(emptySubmit.status, 'waiting', 'empty API key keeps the job waiting')
    same(emptySubmit.error, 'API Key 不能为空。')
    same(ampJob.status, 'waiting', 'empty API key does not kill the login job')
    same(ampJob.snapshot().error, undefined, 'empty API key does not set a terminal job error')
    same(ampCompleted, 0)
    notOk(existsSync(ampRecord), 'empty API key never spawns amp-acp --setup')

    const ampSuccess = await ampJob.submit(`  ${ampGoodKey}  `)
    same(ampSuccess.status, 'authenticated', `expected Amp authenticated; got ${JSON.stringify(ampSuccess)}`)
    same(ampSuccess.error, undefined)
    same(ampCompleted, 1, 'Amp onComplete runs once after credentials.json is detected')
    same(ampPayload?.rawLabel, 'Amp Main')
    same(ampPayload?.publicName, '')
    same(ampPayload?.identityKey, '', 'amp credentials.json is never used as a source of public identity')
    const ampRecordEntries = readFileSync(ampRecord, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line))
    same(ampRecordEntries.length, 1, 'amp-acp --setup spawned exactly once for the valid submission')
    eq(ampRecordEntries[0].argv, ['--setup'], 'amp-acp receives --setup')
    same(ampRecordEntries[0].input, ampGoodKey, 'trimmed API key is piped over stdin to amp-acp --setup')
    same(ampRecordEntries[0].rawEndsWithNewline, true, 'submitted API key is newline terminated on stdin')
    const ampHome = ampPayload.targetAccount.home
    const ampCredPath = process.platform === 'win32'
      ? join(ampHome, 'AppData', 'Roaming', 'amp-acp', 'credentials.json')
      : join(ampHome, '.config', 'amp-acp', 'credentials.json')
    ok(existsSync(ampCredPath), 'amp-acp --setup wrote credentials.json inside the isolated account home')
    same(JSON.parse(readFileSync(ampCredPath, 'utf8')).apiKey, ampGoodKey)
    eq(
      inspectExternalAccountAuth(ampSpec, ampPayload.targetAccount, ampEnv, process.platform),
      { authPresent: true },
      'amp credentials.json in the isolated account home makes authPresent true without reading its contents',
    )
    excludes(JSON.stringify(ampJob.snapshot()), ampGoodKey, 'amp job snapshot never contains the submitted secret')
    excludes(JSON.stringify(ampPayload), ampGoodKey, 'amp completion payload never contains the submitted secret')

    // Persisted store + provider snapshot stay free of the API key and credentials.json internals.
    saveExternalAgentStore({
      version: 1,
      providers: {
        amp: {
          enabled: true,
          command: '',
          active: ampPayload.targetAccount.id,
          accounts: [{ ...ampPayload.targetAccount, label: 'Amp Main' }],
          dismissedHost: false,
          loadBalance: false,
        },
      },
      managedRouteKeys: [],
    }, ampEnv)
    const persistedAmpRaw = readFileSync(join(ampEnv.DSH_HOME, 'provider-agents.json'), 'utf8')
    excludes(persistedAmpRaw, ampGoodKey, 'persisted provider store never contains the submitted API key')
    const ampSnapRow = snapshotExternalAgents(loadExternalAgentStore(ampEnv), ampEnv, process.platform).find((row) => row.id === 'amp')
    same(ampSnapRow?.accounts?.[0]?.authPresent, true, 'Amp provider snapshot reports authPresent from credentials.json')
    same(ampSnapRow?.accounts?.[0]?.label, 'Amp Main')
    excludes(JSON.stringify(ampSnapRow), ampGoodKey, 'Amp provider snapshot never contains the API key')
    excludes(JSON.stringify(ampSnapRow), 'amp-secret@example.test', 'Amp snapshot never parses public-looking fields from credentials.json')

    // Wrong API key: safe, redacted error and cleaned temp account.
    const ampFailEnv = makeEnv('amp-stdin-fail')
    const ampBadKey = 'amp_bad_secret_98765'
    let ampFailCompleted = 0
    const ampFailJob = startExternalLoginFlowJob({
      spec: ampSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Amp Bad Key',
      env: { ...ampFailEnv, AMP_MOCK_MODE: 'fail', AMP_MOCK_RECORD: join(fixRoot, 'amp-fail-record.jsonl') },
      launchOverride: { command: process.execPath, args: [ampMock, '--setup'], source: 'custom', cliPresent: true },
      onComplete: async () => {
        ampFailCompleted += 1
        return { label: 'must not commit' }
      },
    })
    await ampFailJob.waitInitial(2500)
    const ampFailResult = await ampFailJob.submit(ampBadKey)
    same(ampFailResult.status, 'failed')
    includes(ampFailResult.error, 'exit 1', 'failed amp submission reports the exit code')
    includes(ampFailResult.error, 'Invalid API key', 'failed amp submission may show the redacted stderr tail')
    includes(ampFailResult.error, '***', 'failed amp submission redacts the submitted key')
    excludes(ampFailResult.error, ampBadKey, 'failed amp submission error never echoes the API key')
    excludes(JSON.stringify(ampFailJob.snapshot()), ampBadKey, 'failed amp snapshot never contains the API key')
    same(ampFailCompleted, 0, 'failed amp submission never calls onComplete')
    notOk(existsSync(join(ampFailEnv.DSH_HOME, 'provider-agent-auth', 'amp', ampFailJob.snapshot().accountId)), 'failed amp submission cleans up the temp account dir')

    // Exit 0 without credentials.json is still a failure.
    const ampNoFileEnv = makeEnv('amp-stdin-no-file')
    const ampNoFileJob = startExternalLoginFlowJob({
      spec: ampSpec,
      entry: { enabled: true, command: '', active: '', accounts: [] },
      label: 'Amp No Credentials',
      env: { ...ampNoFileEnv, AMP_MOCK_MODE: 'no-file' },
      launchOverride: { command: process.execPath, args: [ampMock, '--setup'], source: 'custom', cliPresent: true },
    })
    await ampNoFileJob.waitInitial(2500)
    const ampNoFileResult = await ampNoFileJob.submit('amp_key_without_marker_456')
    same(ampNoFileResult.status, 'failed', 'exit 0 without credentials.json does not authenticate')
    includes(ampNoFileResult.error, 'exit 0')
    excludes(ampNoFileResult.error, 'amp_key_without_marker_456')
    notOk(existsSync(join(ampNoFileEnv.DSH_HOME, 'provider-agent-auth', 'amp', ampNoFileJob.snapshot().accountId)), 'missing credentials.json cleans the temp account dir')

    // -----------------------------------------------------------------------
    // 19d. Real HTTP route: login-flow-start -> login-flow-submit -> login-flow-status.
    // -----------------------------------------------------------------------
    const routeRoot = join(fixRoot, 'amp-route')
    const routeDsh = join(routeRoot, 'dsh')
    mkdirSync(routeDsh, { recursive: true })
    const routeRecord = join(routeRoot, 'amp-route-record.jsonl')
    const routeMock = join(routeRoot, 'mock-amp-acp-route.mjs')
    writeAmpMock(routeMock, JSON.stringify(routeRecord))
    const wrapperDir = join(routeRoot, 'wrapper')
    mkdirSync(wrapperDir, { recursive: true })
    let wrapperPath
    if (process.platform === 'win32') {
      wrapperPath = join(wrapperDir, 'amp-acp.cmd')
      writeFileSync(wrapperPath, ['@echo off', `"${process.execPath}" "${routeMock}" %*`, ''].join('\r\n'))
    } else {
      wrapperPath = join(wrapperDir, 'amp-acp')
      writeFileSync(wrapperPath, `#!/bin/sh\nexec "${process.execPath}" "${routeMock}" "$@"\n`)
      chmodSync(wrapperPath, 0o755)
    }
    const routeEnv = { ...process.env, DSH_HOME: routeDsh }
    const routeStore = mutateExternalAgentStore(
      defaultExternalAgentStore(),
      { action: 'enable', provider: 'amp', command: wrapperPath },
      routeEnv,
      process.platform,
    )
    saveExternalAgentStore(routeStore, routeEnv)
    const previousRouteDshHome = process.env.DSH_HOME
    const routeRoutes = new Map()
    const routeDisposers = []
    const routeChild = {
      effect(fn) {
        const dispose = fn()
        if (typeof dispose === 'function') routeDisposers.push(dispose)
        return () => {}
      },
      connection: {
        fetch: {
          register(route) {
            routeRoutes.set(route.path, route)
            return () => routeRoutes.delete(route.path)
          },
        },
      },
    }
    const routeEditor = { entries: () => [], async edit() {} }
    process.env.DSH_HOME = routeDsh
    try {
      externalAgentsModule.registerExternalAgents({
        logger: { info() {}, warn() {}, error() {} },
        get(name) { return name === 'configEditor' ? routeEditor : undefined },
        configEditor: routeEditor,
        inject(deps, callback) {
          if (deps.includes('connection') && !deps.includes('configEditor')) callback(routeChild)
        },
      })
      const route = routeRoutes.get('/api/provider-external-agents')
      ok(route !== undefined, 'registerExternalAgents publishes /api/provider-external-agents for Amp route test')
      const callRoute = async (method, body) => {
        const response = await route.fetch(new Request('http://local/api/provider-external-agents', {
          method,
          ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        }))
        return { status: response.status, body: await response.json() }
      }
      const postRoute = (body) => callRoute('POST', body)
      let routeResponse = await postRoute({ action: 'login-flow-submit', provider: 'amp', code: 'amp_route_key_zyx987' })
      same(routeResponse.status, 400, 'login-flow-submit without a pending job returns HTTP 400')
      same(routeResponse.body.ok, false)
      same(routeResponse.body.error, '当前没有等待提交凭据的登录流程。')

      routeResponse = await postRoute({ action: 'login-flow-start', provider: 'amp', label: 'Amp Route' })
      same(routeResponse.status, 200, 'Amp login-flow-start returns HTTP 200')
      same(routeResponse.body.ok, true)
      same(routeResponse.body.login?.status, 'waiting')
      same(routeResponse.body.login?.strategy, 'cli-stdin-secret')
      same(routeResponse.body.login?.mode, 'manual')
      same(routeResponse.body.login?.authUrl, 'https://ampcode.com/settings')
      same(routeResponse.body.login?.inputPlaceholder, '粘贴 Amp API Key')
      same(routeResponse.body.login?.submitLabel, '保存并添加')

      routeResponse = await postRoute({ action: 'login-flow-submit', provider: 'amp', code: '   ' })
      same(routeResponse.status, 200, 'empty API key submit returns HTTP 200 with a validation error')
      same(routeResponse.body.ok, false)
      same(routeResponse.body.authenticated, false)
      same(routeResponse.body.error, 'API Key 不能为空。')
      same(routeResponse.body.login?.status, 'waiting')
      const pendingAfterEmpty = await postRoute({ action: 'login-flow-status', provider: 'amp' })
      same(pendingAfterEmpty.body.login?.status, 'waiting', 'empty submit keeps the route job pending')

      const routeKey = 'amp_route_key_zyx987'
      routeResponse = await postRoute({ action: 'login-flow-submit', provider: 'amp', code: ` ${routeKey} ` })
      same(routeResponse.status, 200, 'valid API key submit returns HTTP 200')
      same(routeResponse.body.ok, true, `expected route submit ok; got ${JSON.stringify(routeResponse.body).slice(0, 500)}`)
      same(routeResponse.body.authenticated, true)
      same(routeResponse.body.login?.status, 'authenticated')
      same(routeResponse.body.error, undefined)
      excludes(JSON.stringify(routeResponse.body), routeKey, 'login-flow-submit response never echoes the API key')
      const routeAmpRow = routeResponse.body.providers?.find((row) => row.id === 'amp')
      same(routeAmpRow?.accounts?.length, 1, 'Amp route submit commits exactly one account')
      same(routeAmpRow?.accounts?.[0]?.authPresent, true, 'Amp route account reports authPresent from credentials.json')
      same(routeAmpRow?.accounts?.[0]?.label, 'Amp Route')
      excludes(JSON.stringify(routeAmpRow), routeKey, 'Amp route provider snapshot never contains the API key')
      const routeRecordEntries = readFileSync(routeRecord, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line))
      same(routeRecordEntries.length, 1, 'amp-acp --setup spawned exactly once for the valid route submission')
      eq(routeRecordEntries[0].argv, ['--setup'], 'resolved login launch passes --setup to the configured amp-acp wrapper')
      same(routeRecordEntries[0].input, routeKey, 'route submission trims and pipes the API key over stdin')
      excludes(readFileSync(join(routeDsh, 'provider-agents.json'), 'utf8'), routeKey, 'route-persisted provider store never contains the API key')
      const statusAfterSuccess = await postRoute({ action: 'login-flow-submit', provider: 'amp', code: routeKey })
      same(statusAfterSuccess.status, 400, 'submit after the authenticated job is cleared returns HTTP 400')
      same(statusAfterSuccess.body.error, '当前没有等待提交凭据的登录流程。')
    } finally {
      process.env.DSH_HOME = previousRouteDshHome
      for (const dispose of routeDisposers.reverse()) { try { dispose() } catch {} }
    }
  })

  // =========================================================================
  // 20. Real CLI contracts: Auggie headless, Factory Droid ACP device auth,
  //     Copilot plaintext isolated homes, Windows npx via Node, reasoning defaults
  // =========================================================================
  await runSection('20. Real CLI contracts: Auggie headless, Droid ACP auth/keyring, Copilot plaintext homes, Windows npx via Node, ACP reasoning defaults', async () => {
    const platform = process.platform

    // --- Auggie: headless login exits after auth instead of launching the TUI.
    const auggie = externalAgentSpec('auggie')
    eq([...auggie.loginArgs], ['auth', 'login', '--headless'], 'Auggie loginArgs keep the CLI headless')
    same(auggie.loginCommandText, 'auggie auth login --headless')
    eq([...auggie.loginFlow.args], ['auth', 'login', '--headless'], 'Auggie loginFlow args include --headless')
    same(auggie.loginFlow.strategy, 'cli-browser')
    same(auggie.loginFlow.autoOpensBrowser, true)

    // --- Factory Droid: native ACP device-pairing auth, v2 markers, keyring isolation.
    const factory = externalAgentSpec('factory-droid')
    eq([...factory.loginArgs], [], 'factory-droid does not call the nonexistent droid login subcommand')
    same(factory.loginCommandText, 'droid')
    same(factory.loginFlow.strategy, 'acp-auth')
    same(factory.loginFlow.autoOpensBrowser, false)
    eq([...factory.loginFlow.args], [])
    eq([...factory.acpAuthMethods], [{ id: 'device-pairing', label: 'Factory 浏览器设备码登录' }])
    eq([...factory.loginFlow.methods], [{
      id: 'device-pairing',
      label: 'Factory 浏览器设备码登录',
      strategy: 'acp-auth',
      autoOpensBrowser: false,
    }])
    eq([...factory.authMarkers], [
      '.factory/.dsh-auth-ok',
      '.factory/auth.v2.file',
      '.factory/auth.encrypted',
      '.factory/auth.json',
      '.factory/config.json',
    ], 'factory-droid recognizes the ACP receipt and v2 auth files')

    const droidHome = join(ROOT, 'droid-isolated-home')
    const droidAccount = { id: 'work', label: 'Work', source: 'isolated', system: false, home: droidHome }
    for (const hostPlatform of ['win32', 'linux', 'darwin']) {
      eq(
        accountIsolationEnv(factory, droidAccount, hostPlatform),
        { HOME: droidHome, USERPROFILE: droidHome, FACTORY_DISABLE_KEYRING: '1' },
        `Factory Droid isolated env disables the shared OS keyring on ${hostPlatform}`,
      )
    }
    eq(accountIsolationEnv(factory, { id: 'host', source: 'synced', system: false, home: '' }, 'linux'), {}, 'synced Droid account keeps host env')
    const droidProjected = buildExternalAgentsUpstreamConfig({}, {
      version: 1,
      providers: {
        'factory-droid': { enabled: true, command: '', active: 'work', accounts: [droidAccount] },
      },
      managedRouteKeys: [],
    }, launchEnv({ DSH_HOME: join(ROOT, 'droid-projection-dsh') }), platform)
    same(
      droidProjected.config.agents['factory-droid'].env.FACTORY_DISABLE_KEYRING,
      '1',
      'projected Droid profile carries FACTORY_DISABLE_KEYRING=1',
    )

    // Every Droid auth marker counts; opaque non-JSON files never break identity parsing.
    const droidMarkers = [
      ['.factory/.dsh-auth-ok', JSON.stringify({ authenticatedAt: '2026-01-01T00:00:00.000Z', methodId: 'device-pairing' })],
      ['.factory/auth.v2.file', 'opaque-v2-auth-material-must-not-leak'],
      ['.factory/auth.encrypted', 'opaque-encrypted-auth-material-must-not-leak'],
      ['.factory/auth.json', '{"note":"not an identity document"}'],
      ['.factory/config.json', '{"theme":"dark"}'],
    ]
    for (const [index, [marker, content]] of droidMarkers.entries()) {
      const markerHome = join(ROOT, 'droid-marker-homes', String(index))
      mkdirSync(join(markerHome, '.factory'), { recursive: true })
      writeFileSync(join(markerHome, marker), content, 'utf8')
      const auth = inspectExternalAccountAuth(factory, { id: 'work', label: 'Work', source: 'isolated', system: false, home: markerHome }, launchEnv(), platform)
      eq(auth, { authPresent: true }, `factory-droid recognizes ${marker}`)
      excludes(JSON.stringify(auth), 'must-not-leak')
    }
    const emptyDroidHome = join(ROOT, 'droid-empty-home')
    mkdirSync(emptyDroidHome, { recursive: true })
    eq(inspectExternalAccountAuth(factory, { id: 'work', label: 'Work', source: 'isolated', system: false, home: emptyDroidHome }, launchEnv(), platform), { authPresent: false }, 'empty Droid home is not authenticated')

    // Real ACP authenticate against a mock Factory ACP server: captures deviceCode
    // from stderr / plain stdout / ACP notification and writes the non-secret receipt.
    const mockFactoryAcp = join(ROOT, 'mock-factory-acp-auth.mjs')
    writeFileSync(
      mockFactoryAcp,
      [
        "import { createInterface } from 'node:readline'",
        "const channel = process.env.MOCK_DEVICE_CHANNEL || 'stderr'",
        "const codes = { stderr: 'STDE-1234', stdout: 'STDO-2345', notification: 'NOTF-3456' }",
        'const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })',
        "rl.on('line', (line) => {",
        '  let msg',
        '  try { msg = JSON.parse(line) } catch { return }',
        "  if (msg.method === 'initialize') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n')",
        '    return',
        '  }',
        "  if (msg.method === 'authenticate') {",
        '    const code = codes[channel]',
        "    if (channel === 'stderr') process.stderr.write(`Factory login: enter one-time code ${code} at https://factory.test/device\\n`)",
        "    if (channel === 'stdout') process.stdout.write(`User code: ${code}\\n`)",
        "    if (channel === 'notification') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '_factory/device', params: { message: `Enter one-time code ${code} at https://factory.test/device` } }) + '\\n')",
        "    setTimeout(() => { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n') }, 80)",
        '  }',
        '})',
        '',
      ].join('\n'),
    )
    const droidLoginDsh = join(ROOT, 'droid-acp-login-dsh')
    const droidLoginEnv = launchEnv({ DSH_HOME: droidLoginDsh })
    let droidBatchShim = ''
    if (platform === 'win32') {
      // On Windows one channel runs through a real .cmd shim in a directory
      // with spaces, proving startExternalAcpLoginJob uses prepareCommandSpawn.
      const shimDir = join(ROOT, 'droid login shim with space')
      mkdirSync(shimDir, { recursive: true })
      droidBatchShim = join(shimDir, 'factory acp login.cmd')
      writeFileSync(droidBatchShim, `@echo off\r\n"${process.execPath}" "${mockFactoryAcp}" %*\r\n`, 'utf8')
    }
    for (const [channel, expectedCode] of [['stderr', 'STDE-1234'], ['stdout', 'STDO-2345'], ['notification', 'NOTF-3456']]) {
      let committedDroid = null
      const launchOverride = platform === 'win32' && channel === 'stdout'
        ? { command: droidBatchShim, args: [], source: 'custom', cliPresent: true }
        : { command: process.execPath, args: [mockFactoryAcp], source: 'custom', cliPresent: true }
      const entry = { enabled: true, command: '', active: '', accounts: [] }
      const label = `Droid ${channel}`
      const onComplete = async (payload) => {
        committedDroid = payload
        return { label: payload.rawLabel || 'Factory Droid' }
      }
      const jobEnv = { ...droidLoginEnv, MOCK_DEVICE_CHANNEL: channel }
      const job = channel === 'notification'
        ? startExternalLoginFlowJob({ spec: factory, entry, label, env: jobEnv, launchOverride, onComplete })
        : startExternalAcpLoginJob({ spec: factory, entry, label, methodId: 'device-pairing', env: jobEnv, launchOverride, onComplete })
      same(job.snapshot().strategy, 'acp-auth', `Factory flow routes through acp-auth (${channel})`)
      same(job.snapshot().methodId, 'device-pairing', `Factory acp-auth selects device-pairing (${channel})`)
      const codeDeadline = Date.now() + 5000
      while (job.snapshot().deviceCode !== expectedCode && job.status === 'waiting' && Date.now() < codeDeadline) await sleep(20)
      same(job.snapshot().deviceCode, expectedCode, `Factory acp-auth captures deviceCode from ${channel}`)
      const doneDeadline = Date.now() + 5000
      while (job.status === 'waiting' && Date.now() < doneDeadline) await sleep(20)
      same(job.status, 'authenticated', `Factory acp-auth authenticates (${channel}): ${JSON.stringify(job.snapshot())}`)
      ok(committedDroid !== null && committedDroid.isNew === true, `Factory onComplete receives a new account payload (${channel})`)
      same(committedDroid.methodId, 'device-pairing')
      same(job.snapshot().deviceCode, expectedCode, `Factory snapshot keeps the captured deviceCode (${channel})`)
      const receiptPath = join(committedDroid.targetAccount.home, '.factory', '.dsh-auth-ok')
      ok(existsSync(receiptPath), `Factory acp-auth writes .factory/.dsh-auth-ok receipt (${channel})`)
      const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'))
      same(receipt.methodId, 'device-pairing', `Factory receipt records the authenticate method (${channel})`)
      ok(typeof receipt.authenticatedAt === 'string' && !Number.isNaN(Date.parse(receipt.authenticatedAt)), `Factory receipt records an ISO timestamp (${channel})`)
      eq(inspectExternalAccountAuth(factory, committedDroid.targetAccount, droidLoginEnv, platform), { authPresent: true }, `Factory receipt marks the isolated account authenticated (${channel})`)
    }

    // --- GitHub Copilot: per-home plaintext config, and that seed alone is not a login.
    const copilot = externalAgentSpec('github-copilot')
    const copilotDsh = join(ROOT, 'copilot-seed-dsh')
    const copilotDshEnv = launchEnv({ DSH_HOME: copilotDsh })
    const seededStore = mutateExternalAgentStore(defaultExternalAgentStore(), {
      action: 'add-account',
      provider: 'github-copilot',
      label: 'Plain Work',
    }, copilotDshEnv, platform)
    const copilotAccount = seededStore.providers['github-copilot'].accounts[0]
    const copilotConfigPath = join(copilotAccount.home, 'config.json')
    ok(existsSync(copilotConfigPath), 'isolated Copilot account creation seeds config.json')
    eq(JSON.parse(readFileSync(copilotConfigPath, 'utf8')), { storeTokenPlaintext: true }, 'seeded Copilot config enables per-home plaintext token storage only')
    if (platform !== 'win32') same(statSync(copilotConfigPath).mode & 0o777, 0o600, 'POSIX Copilot config is written with mode 0600')
    eq(inspectExternalAccountAuth(copilot, copilotAccount, copilotDshEnv, platform), { authPresent: false }, 'seeded Copilot config with only storeTokenPlaintext is not reported as logged in')
    const seededSnap = snapshotExternalAgents(seededStore, copilotDshEnv, platform)
    same(
      seededSnap.find((row) => row.id === 'github-copilot')?.accounts?.[0]?.authPresent,
      false,
      'provider snapshot reports the seeded Copilot account as not logged in',
    )

    const writeCopilotConfig = (value) => writeFileSync(copilotConfigPath, JSON.stringify(value), 'utf8')
    for (const key of ['copilot_tokens', 'tokens', 'oauth_token', 'token']) {
      writeCopilotConfig({ storeTokenPlaintext: true, [key]: key === 'copilot_tokens' || key === 'tokens' ? { session: 'opaque-token-must-not-leak' } : 'opaque-token-must-not-leak' })
      const tokenAuth = inspectExternalAccountAuth(copilot, copilotAccount, copilotDshEnv, platform)
      eq(tokenAuth, { authPresent: true }, `Copilot config.json ${key} entry marks auth present without exposing identity`)
      excludes(JSON.stringify(tokenAuth), 'opaque-token-must-not-leak')
    }
    writeCopilotConfig({ storeTokenPlaintext: true, copilot_tokens: {} })
    same(inspectExternalAccountAuth(copilot, copilotAccount, copilotDshEnv, platform).authPresent, false, 'empty Copilot token container is not a login')
    writeCopilotConfig({ storeTokenPlaintext: true, logged_in_users: [{ login: 'work-octocat' }] })
    eq(
      inspectExternalAccountAuth(copilot, copilotAccount, copilotDshEnv, platform),
      { authPresent: true, publicLabel: 'work-octocat', identityKey: 'copilot:work-octocat' },
      'Copilot logged_in_users marks auth present with public identity',
    )
    writeCopilotConfig({ storeTokenPlaintext: true, last_logged_in_user: { login: 'main-octocat', host: 'https://github.com' } })
    eq(
      inspectExternalAccountAuth(copilot, copilotAccount, copilotDshEnv, platform),
      { authPresent: true, publicLabel: 'main-octocat', identityKey: 'copilot:main-octocat' },
      'Copilot last_logged_in_user marks auth present with trimmed public identity',
    )
    for (const marker of ['hosts.json', 'auth.json']) {
      const markerHome = join(ROOT, 'copilot-marker-homes', marker)
      mkdirSync(markerHome, { recursive: true })
      writeFileSync(join(markerHome, marker), JSON.stringify({ github: { token: 'opaque-host-token-must-not-leak' } }), 'utf8')
      const markerAuth = inspectExternalAccountAuth(copilot, { id: 'work', label: 'Work', source: 'isolated', system: false, home: markerHome }, launchEnv(), platform)
      eq(markerAuth, { authPresent: true }, `Copilot non-empty ${marker} still marks auth present`)
      excludes(JSON.stringify(markerAuth), 'opaque-host-token-must-not-leak')
    }
    const existingCopilotHome = join(ROOT, 'copilot-existing-config')
    mkdirSync(existingCopilotHome, { recursive: true })
    const existingCopilotConfig = { storeTokenPlaintext: false, last_logged_in_user: { login: 'keep-me' } }
    writeFileSync(join(existingCopilotHome, 'config.json'), JSON.stringify(existingCopilotConfig), 'utf8')
    ensureExternalAccountHome(copilot, existingCopilotHome, platform)
    eq(JSON.parse(readFileSync(join(existingCopilotHome, 'config.json'), 'utf8')), existingCopilotConfig, 'existing Copilot config.json is never overwritten')

    // --- Windows npx fallback resolves npx.cmd in a spaced path to node + npx-cli.js.
    if (platform === 'win32') {
      const npxBin = join(ROOT, 'win npx bin')
      const npxCli = join(npxBin, 'node_modules', 'npm', 'bin', 'npx-cli.js')
      mkdirSync(join(npxBin, 'node_modules', 'npm', 'bin'), { recursive: true })
      writeFileSync(npxCli, '// fake npx cli entry\n', 'utf8')
      const npxCmd = join(npxBin, 'npx.cmd')
      writeFileSync(npxCmd, '@echo off\r\n', 'utf8')
      const npxEnv = launchEnv({ PATH: npxBin, DSH_HOME: join(ROOT, 'npx-dsh') })
      eq(
        resolveExternalAgentLaunch(copilot, '', npxEnv, 'win32'),
        { command: process.execPath, args: [npxCli, '-y', '@github/copilot', '--acp', '--stdio'], source: 'npx', cliPresent: true },
        'Windows npx.cmd fallback in a spaced path runs npx-cli.js through Node',
      )
      eq(
        resolveExternalAgentLaunch(factory, '', npxEnv, 'win32'),
        { command: process.execPath, args: [npxCli, '-y', 'droid', 'exec', '--output-format', 'acp-daemon'], source: 'npx', cliPresent: true },
        'Windows Droid npx fallback uses the same node npx-cli.js dispatch',
      )

      // cli-device login spawn through a real .cmd shim in a spaced directory.
      const copilotFlowMock = join(ROOT, 'mock-copilot-cmd-flow.mjs')
      writeFileSync(copilotFlowMock, [
        "import { mkdirSync, writeFileSync } from 'node:fs'",
        "import { join } from 'node:path'",
        "process.stdout.write('Visit https://github.com/login/device and enter one-time code: WXYZ-9876\\n')",
        "setTimeout(() => {",
        "  const home = process.env.COPILOT_HOME || ''",
        "  mkdirSync(home, { recursive: true })",
        "  writeFileSync(join(home, 'config.json'), JSON.stringify({ last_logged_in_user: { login: 'cmd-octo' } }))",
        '  process.exit(0)',
        '}, 120)',
        '',
      ].join('\n'))
      const flowShimDir = join(ROOT, 'copilot device shim with space')
      mkdirSync(flowShimDir, { recursive: true })
      const flowCmd = join(flowShimDir, 'copilot login mock.cmd')
      writeFileSync(flowCmd, `@echo off\r\n"${process.execPath}" "${copilotFlowMock}" %*\r\n`, 'utf8')
      let flowCommitted = null
      const flowJob = startExternalLoginFlowJob({
        spec: copilot,
        entry: { enabled: true, command: '', active: '', accounts: [] },
        label: 'Cmd Copilot',
        env: launchEnv({ DSH_HOME: join(ROOT, 'copilot-flow-dsh') }),
        launchOverride: { command: flowCmd, args: [], source: 'custom', cliPresent: true },
        onComplete: async (payload) => {
          flowCommitted = payload
          return { label: payload.rawLabel || payload.publicName || 'GitHub Copilot' }
        },
      })
      const flowInit = await flowJob.waitInitial(3000)
      same(flowInit.deviceCode, 'WXYZ-9876', 'cli-device login through a .cmd shim in a spaced path captures the device code')
      const flowDeadline = Date.now() + 5000
      while (flowJob.status === 'waiting' && Date.now() < flowDeadline) await sleep(20)
      same(flowJob.status, 'authenticated', `cli-device login through a .cmd shim authenticates: ${JSON.stringify(flowJob.snapshot())}`)
      same(flowCommitted?.publicName, 'cmd-octo', 'cli-device login through a .cmd shim reads the Copilot public login')
    }

    // --- ACP re-projection preserves user reasoning defaults on external profiles.
    const reasoningEnv = launchEnv({ DSH_HOME: join(ROOT, 'reasoning-projection-dsh') })
    const reasoningAccountHome = join(ROOT, 'reasoning-copilot-home')
    mkdirSync(reasoningAccountHome, { recursive: true })
    const reasoningStore = {
      version: 1,
      providers: {
        'github-copilot': {
          enabled: true,
          command: '',
          active: 'work',
          accounts: [{ id: 'work', label: 'Work', home: reasoningAccountHome, source: 'isolated', system: false }],
        },
      },
      managedRouteKeys: [],
    }
    const userProfile = { name: 'Mine', command: 'my-agent' }
    const baseline = buildExternalAgentsUpstreamConfig({ agents: { 'my-custom': userProfile } }, reasoningStore, reasoningEnv, platform)
    const baselineProfile = baseline.config.agents['github-copilot']
    const configuredProfile = {
      ...baselineProfile,
      defaultReasoningEffort: 'high',
      modelDefaultReasoningEfforts: { 'gpt-5.2': 'high', 'gpt-5-mini': 'low' },
    }
    const reprojected = buildExternalAgentsUpstreamConfig({
      ...baseline.config,
      agents: { ...baseline.config.agents, 'github-copilot': configuredProfile },
    }, { ...reasoningStore, managedRouteKeys: baseline.managedRouteKeys }, reasoningEnv, platform)
    const keptProfile = reprojected.config.agents['github-copilot']
    same(keptProfile.defaultReasoningEffort, 'high', 'external ACP re-projection preserves defaultReasoningEffort')
    eq(keptProfile.modelDefaultReasoningEfforts, { 'gpt-5.2': 'high', 'gpt-5-mini': 'low' }, 'external ACP re-projection preserves modelDefaultReasoningEfforts')
    notOk(keptProfile.modelDefaultReasoningEfforts === configuredProfile.modelDefaultReasoningEfforts, 'preserved modelDefaultReasoningEfforts map is copied')
    same(keptProfile.name, configuredProfile.name, 'profile identity fields are still rebuilt')
    ok(Array.isArray(keptProfile.args) && keptProfile.args[0].endsWith('external-acp-proxy.js'), 'profile is still re-projected onto the real proxy')
    same(reprojected.config.agents['my-custom'], userProfile, 'unrelated hand-written profile stays untouched')
    eq(configuredProfile.args, baselineProfile.args, 'input previous profile was not mutated')

    // Orphan cleanup without recorded managedRouteKeys also keeps the defaults.
    const orphanReprojected = buildExternalAgentsUpstreamConfig({
      agents: { 'github-copilot': configuredProfile, 'my-custom': userProfile },
    }, { ...reasoningStore, managedRouteKeys: [] }, reasoningEnv, platform)
    same(orphanReprojected.config.agents['github-copilot'].defaultReasoningEffort, 'high', 'orphan clean-up + rebuild preserves defaultReasoningEffort')
    eq(orphanReprojected.config.agents['github-copilot'].modelDefaultReasoningEfforts, { 'gpt-5.2': 'high', 'gpt-5-mini': 'low' }, 'orphan clean-up + rebuild preserves modelDefaultReasoningEfforts')
  })
}

function kiroSpec() {
  return externalAgentSpec('kiro')
}

try {
  await main()
} catch (error) {
  console.error('')
  console.error(`FAILED after ${passed} passed assertions (${failed} failing section)`)
  console.error(error?.stack ?? error)
  process.exitCode = 1
} finally {
  await sleep(150)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      rmSync(ROOT, { recursive: true, force: true })
      break
    } catch (error) {
      if (attempt === 2) {
        console.error(`WARN: temp dir cleanup failed: ${ROOT}: ${error?.message ?? error}`)
        process.exitCode = 1
      } else {
        await sleep(200)
      }
    }
  }
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

if (process.exitCode !== 1) {
  console.log('')
  console.log(`Sections passed: ${sections.length}/20`)
  console.log(`Assertions passed: ${passed}`)
  console.log(`CLI discovery: ${JSON.stringify(evidence.cli)}`)
  console.log(`Store CRUD: ${JSON.stringify(evidence.store)}`)
  console.log(`Projection: ${JSON.stringify(evidence.projection)}`)
  console.log(`Proxy: ${JSON.stringify(evidence.proxy)}`)
  console.log(`Probe: ${JSON.stringify(evidence.probe)}`)
  console.log(`Usage providers: ${JSON.stringify(evidence.usageProviders)}`)
  console.log(`Icons: ${JSON.stringify(evidence.icons)}`)
  console.log('ALL EXTERNAL-AGENTS REGRESSION TESTS PASSED')
}
