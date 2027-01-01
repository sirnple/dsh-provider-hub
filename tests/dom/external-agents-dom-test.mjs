// jsdom interaction test for Provider Hub's external Agent Providers UI
// (final scope: 10 external Agent Providers, plus built-in Grok Build and
// Antigravity / google-ai-plan).
// Run: node scratch/external-agents-dom-test.mjs
//
// globalThis.fetch is intercepted for the four HTTP routes named in the
// regression contract. POST /api/provider-external-agents delegates to the real
// dist/external-agents.js store + snapshot functions, all rooted in one
// mkdtemp() directory removed in finally.
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { mockDshPrimitives } from '../helpers/dsh-primitives-mock.mjs'
import {
  defaultExternalAgentStore,
  mutateExternalAgentStore,
  saveExternalAgentStore,
  snapshotExternalAgents,
} from '../../dist/external-agents.js'
import { acquireAccountLease, checkAccountInUse } from '../../dist/account-leases.js'

const CLIENT = fileURLToPath(new URL('../../dist/client.js', import.meta.url))
const CATALOG_PATH = fileURLToPath(new URL('../../provider-catalog.json', import.meta.url))
const CATALOG_ENDPOINT = '/api/provider-agents-catalog'
const EXTERNAL_ENDPOINT = '/api/provider-external-agents'
const GROK_STATUS_ENDPOINT = '/api/provider-agents-status'
const GOOGLE_ACCOUNTS_ENDPOINT = '/api/provider-google-accounts'
const AGENT_CLIENTS_ENDPOINT = '/api/provider-agent-clients'
const AGENT_ACCOUNTS_ENDPOINT = '/api/provider-agent-accounts'
const CHATGPT_OAUTH_ENDPOINT = '/api/provider-accounts-chatgpt'
const GEMINI_OAUTH_ENDPOINT = '/api/provider-accounts-gemini'
const USAGE_ENDPOINT = '/api/provider-accounts-usage'
const ACCOUNTS_IN_USE_ENDPOINT = '/api/provider-accounts-in-use'
const CHATGPT_STATUS_ENDPOINT = '/api/provider-accounts-chatgpt/status'
const GEMINI_STATUS_ENDPOINT = '/api/provider-accounts-gemini/status'

const EXPECTED_EXTERNAL_IDS = [
  'github-copilot', 'codebuddy', 'kiro', 'devin', 'qoder',
  'auggie', 'amp', 'factory-droid', 'junie', 'muse-code',
]
const REMOVED_AGENT_IDS = ['codex', 'gemini-cli', 'cursor', 'qwen-code']
const FORBIDDEN_IDS = ['claude', 'claude-acp', 'claude-code', 'anthropic-claude']
const REMOVED_AGENT_UI_COPY = [
  'SHA-512 校验',
  'SHA-256 校验',
  'npm 锁定版',
  '官方 HTTPS 下载',
  '已默认使用本机安装',
  '仅卸载托管目录',
  '新账号会创建独立的',
  '支持多账号隔离',
  '留空时自动检测',
  'agy ACP',
]
const LEGACY_CLIENT_CLASSES = [
  'pah-clientAdopted',
  'pah-clientConflict',
  'pah-clientTag',
  'pah-clientMeta',
  'pah-outlineButton',
]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const failures = []
const checks = []
function check(ok, label, detail) {
  if (!ok) failures.push(label)
  checks.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : ` -> ${detail}`}`)
}

// ---------------------------------------------------------------------------
// Temp sandbox + environment redirection
// ---------------------------------------------------------------------------
const ROOT = mkdtempSync(join(tmpdir(), 'dsh-provider-hub-external-agents-dom-'))
const dirs = {
  dshHome: join(ROOT, 'dsh-home'),
  fakeHome: join(ROOT, 'user-home'),
  appData: join(ROOT, 'appdata'),
  localAppData: join(ROOT, 'localappdata'),
  xdgConfig: join(ROOT, 'xdg-config'),
  xdgData: join(ROOT, 'xdg-data'),
  bin: join(ROOT, 'bin'),
  customTools: join(ROOT, 'custom-tools'),
  sandbox: join(ROOT, 'sandbox-defaults'),
}
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true })
const sandboxOverrideDirs = {
  DSH_HOME: join(dirs.dshHome, 'process-default'),
  HOME: dirs.fakeHome,
  USERPROFILE: dirs.fakeHome,
  APPDATA: dirs.appData,
  LOCALAPPDATA: dirs.localAppData,
  XDG_CONFIG_HOME: dirs.xdgConfig,
  XDG_DATA_HOME: dirs.xdgData,
  COPILOT_HOME: join(dirs.sandbox, 'copilot'),
  CODEBUDDY_CONFIG_DIR: join(dirs.sandbox, 'codebuddy'),
  KIRO_HOME: join(dirs.sandbox, 'kiro'),
}
for (const dir of Object.values(sandboxOverrideDirs)) mkdirSync(dir, { recursive: true })
const originalEnv = new Map()
for (const [key, value] of Object.entries(sandboxOverrideDirs)) {
  originalEnv.set(key, process.env[key])
  process.env[key] = value
}

const exeSuffix = process.platform === 'win32' ? '.exe' : ''
// Fake official CLIs on the temp PATH: copilot (ACP executable + device-code
// login CLI) and codebuddy. kiro / devin stay absent so the UI reports missing.
for (const name of ['copilot', 'codebuddy']) {
  writeFileSync(join(dirs.bin, `${name}${exeSuffix}`), `fake ${name} CLI\n`)
}
const customCopilotPath = join(dirs.customTools, `copilot-custom${exeSuffix}`)
const updatedCopilotPath = join(dirs.customTools, `copilot-updated${exeSuffix}`)
writeFileSync(customCopilotPath, 'fake custom copilot executable\n')
writeFileSync(updatedCopilotPath, 'fake updated copilot executable\n')
const expectedCopilotBinary = join(dirs.bin, `copilot${exeSuffix}`)
const expectedCodebuddyBinary = join(dirs.bin, `codebuddy${exeSuffix}`)
const expectedAgyBinary = join(dirs.localAppData, 'agy', 'bin', `agy${exeSuffix}`)
const expectedAuggieBinary = join(dirs.customTools, `auggie${exeSuffix}`)
const expectedAmpSystemBinary = join(dirs.localAppData, 'amp', `amp-acp${exeSuffix}`)
const workHome = join(dirs.dshHome, 'provider-agent-auth', 'github-copilot', 'work')
// Seed a signed-in host Copilot config so github-copilot auto-syncs its host
// login on enable; leave codebuddy's host dir empty so it starts at 0 accounts.
const copilotHostConfig = join(sandboxOverrideDirs.COPILOT_HOME, 'config.json')
writeFileSync(copilotHostConfig, JSON.stringify({ last_logged_in_user: { login: 'octocat' } }))

const serverEnv = {
  DSH_HOME: dirs.dshHome,
  PATH: dirs.bin,
  LOCALAPPDATA: dirs.localAppData,
  APPDATA: dirs.appData,
  HOME: dirs.fakeHome,
  USERPROFILE: dirs.fakeHome,
  XDG_CONFIG_HOME: dirs.xdgConfig,
  XDG_DATA_HOME: dirs.xdgData,
  COPILOT_HOME: sandboxOverrideDirs.COPILOT_HOME,
  CODEBUDDY_CONFIG_DIR: sandboxOverrideDirs.CODEBUDDY_CONFIG_DIR,
  KIRO_HOME: sandboxOverrideDirs.KIRO_HOME,
}

let serverStore = defaultExternalAgentStore()
saveExternalAgentStore(serverStore, serverEnv)
let grokEnabled = true
let grokCommand = ''
let googleEnabled = true
let googleCommand = ''
const grokProviderSnapshot = () => ({
  id: 'grok-build',
  name: 'Grok Build',
  catalogId: 'grok-build',
  runtime: 'grok',
  summary: 'xAI 官方 Grok Build CLI（原生 ACP、DSH 工具权限桥接与多账号隔离）。',
  enabled: grokEnabled,
  loadBalance: grokLoadBalance,
  command: grokCommand,
  resolvedCommand: grokCommand || 'grok',
  launchSource: grokCommand ? 'custom' : 'managed',
  cliPresent: grokStatusFixture.accounts.some((a) => a.authFilePresent !== false),
  loginCliPresent: true,
  loginSharesCli: true,
  loginViaNpx: false,
  supportsDeviceLogin: true,
  supportsAcpAuth: false,
  acpAuthMethods: [],
  loginStrategy: 'cli-device',
  loginAutoOpensBrowser: false,
  loginMethods: [],
  supportsIsolatedAccounts: true,
  isolationEnv: 'GROK_HOME',
  loginCommandText: 'grok login --device-auth',
  hostSyncAvailable: false,
  accounts: grokStatusFixture.accounts.map((a) => ({
    ...a,
    rawLabel: a.label,
    source: 'isolated',
    system: false,
    authPresent: a.authFilePresent !== false,
    route: a.active ? 'acp-grok' : '',
  })),
})
const googleProviderSnapshot = () => {
  syncGoogleAccountActive()
  return {
    id: 'google-ai-plan',
    name: 'Antigravity',
    catalogId: 'antigravity-acp',
    runtime: 'antigravity',
    summary: 'Google Antigravity 官方 CLI（支持多账号隔离、官方配额查询与原生 ACP）。',
    enabled: googleEnabled,
    loadBalance: false,
    command: googleCommand,
    resolvedCommand: googleCommand || expectedAgyBinary,
    launchSource: googleCommand ? 'custom' : 'binary',
    cliPresent: googleAccountsState.accounts.some((a) => a.ready !== false),
    loginCliPresent: true,
    loginSharesCli: true,
    loginViaNpx: false,
    supportsDeviceLogin: false,
    supportsAcpAuth: false,
    supportsManualAuthCode: true,
    acpAuthMethods: [],
    loginStrategy: 'cli-browser',
    loginAutoOpensBrowser: true,
    loginMethods: [],
    supportsIsolatedAccounts: true,
    isolationEnv: 'HOME',
    loginCommandText: 'agy login',
    hostSyncAvailable: googleAccountsState.hostSyncAvailable,
    accounts: googleAccountsState.accounts.map((a) => ({
      ...a,
      rawLabel: a.rawLabel || a.label,
      authPresent: a.ready !== false,
      route: a.id === googleAccountsState.active ? 'acp-google-ai-plan' : '',
    })),
  }
}
const snapshotProviders = () => [
  grokProviderSnapshot(),
  googleProviderSnapshot(),
  ...snapshotExternalAgents(serverStore, serverEnv, process.platform),
]

// ---------------------------------------------------------------------------
// Mock Host /api/provider-agent-clients state
// The route starts as 404 so the legacy 365-check flow proves silent client
// degradation; the AgentClientPanel regression section enables it afterwards.
// ---------------------------------------------------------------------------
let agentClientsEnabled = false
let agentClients404Count = 0
let agentClientsTakeoverAdvanced = 0
const baseAgentClient = (id, name, extra = {}) => ({
  id,
  name,
  installKind: 'managed',
  distribution: 'npm',
  registryId: id,
  lockedVersion: '',
  integrityMode: 'npm',
  platformSupported: true,
  unsupportedReason: '',
  registrySource: 'adapter',
  managedInstalled: false,
  managedVersion: '',
  managed: null,
  systemInstalled: false,
  systemPath: '',
  systemVersion: '',
  sourcePreference: 'auto',
  effectiveSource: 'missing',
  conflict: '',
  systemAdopted: false,
  pendingCleanup: false,
  pendingCleanupSlots: [],
  job: null,
  ...extra,
})
const agentClientsState = {
  providers: [
    baseAgentClient('google-ai-plan', 'Antigravity', {
      distribution: 'binary',
      registryId: 'antigravity-acp',
      lockedVersion: '1.6.4',
      integrityMode: 'sha512',
      systemInstalled: true,
      systemPath: expectedAgyBinary,
      systemVersion: '1.6.4',
      conflict: 'system-installed',
      sourcePreference: 'auto',
      effectiveSource: 'system',
      systemAdopted: true,
    }),
    baseAgentClient('grok-build', 'Grok Build', {
      lockedVersion: '1.0.90',
      integrityMode: 'npm',
      managedInstalled: true,
      managedVersion: '1.0.90',
      managed: { version: '1.0.90' },
      sourcePreference: 'managed',
      effectiveSource: 'managed',
    }),
    baseAgentClient('kiro', 'Kiro CLI', {
      distribution: 'binary',
      lockedVersion: '3.0.0',
      integrityMode: 'sha256',
      platformSupported: false,
      unsupportedReason: '当前平台 windows-x86_64 没有 Kiro CLI 的官方分发包（注册表仅提供 linux-x86_64 / linux-aarch64 / darwin-*），无法安装。',
      effectiveSource: 'missing',
    }),
    baseAgentClient('github-copilot', 'GitHub Copilot', {
      registryId: 'github-copilot-cli',
      lockedVersion: '1.0.114',
      integrityMode: 'npm',
      systemInstalled: true,
      systemPath: expectedCopilotBinary,
      systemVersion: '2.3.4',
      conflict: 'system-installed',
      sourcePreference: 'auto',
      effectiveSource: 'system',
    }),
    baseAgentClient('codebuddy', 'CodeBuddy / WorkBuddy Code', {
      registryId: 'codebuddy-code',
      lockedVersion: '2.185.0',
      integrityMode: 'npm',
      managedInstalled: true,
      managedVersion: '2.185.0',
      managed: { version: '2.185.0' },
      systemInstalled: true,
      systemPath: expectedCodebuddyBinary,
      systemVersion: '1.0.0',
      sourcePreference: 'managed',
      effectiveSource: 'managed',
    }),
    baseAgentClient('amp', 'Amp', {
      distribution: 'binary',
      registryId: 'amp-acp',
      lockedVersion: '0.13.0',
      integrityMode: 'sha256',
      effectiveSource: 'missing',
    }),
    baseAgentClient('auggie', 'Auggie CLI', {
      lockedVersion: '',
      integrityMode: '',
      systemInstalled: true,
      systemPath: expectedAuggieBinary,
      systemVersion: '',
      conflict: 'system-installed',
      sourcePreference: 'auto',
      effectiveSource: 'system',
      systemAdopted: true,
    }),
  ],
}
const findAgentClientFixture = (id) => agentClientsState.providers.find((provider) => provider.id === id)
const agentClientsJobsSnapshot = () => agentClientsState.providers.map((provider) => provider.job).filter((job) => job !== null && job !== undefined)
const agentClientSnapshot = () => structuredClone({
  ok: true,
  version: 1,
  clientsRoot: join(dirs.dshHome, 'provider-agent-clients'),
  registrySource: 'adapter',
  platform: process.platform,
  arch: process.arch,
  platformKey: process.platform === 'win32'
    ? (process.arch === 'arm64' ? 'windows-aarch64' : 'windows-x86_64')
    : (process.platform === 'darwin' ? (process.arch === 'arm64' ? 'darwin-aarch64' : 'darwin-x86_64') : (process.arch === 'arm64' ? 'linux-aarch64' : 'linux-x86_64')),
  providers: agentClientsState.providers,
  jobs: agentClientsJobsSnapshot(),
})
const makeAgentClientJob = ({ id, providerId, action, mode = action, target = 'locked', status = 'running', phase = 'download', percent = 45, bytesDownloaded = 45, totalBytes = 100, logs = [], result = null, error = '', errorCode = '', cancelRequested = false }) => ({
  id,
  providerId,
  action,
  mode,
  target,
  status,
  phase,
  startedAt: Date.now(),
  updatedAt: Date.now(),
  finishedAt: status === 'running' ? null : Date.now(),
  bytesDownloaded,
  totalBytes,
  percent,
  error,
  errorCode,
  result,
  cancelRequested,
  logs: [...logs],
})
const agentClientReply = (extra = {}, status = 200) => reply({ ...agentClientSnapshot(), ...extra }, status)

const catalogFixture = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'))
const grokStatusFixture = {
  ok: true,
  version: 1,
  accounts: [{
    id: 'grok-main',
    label: 'Grok Main',
    active: true,
    authFilePresent: true,
    home: '/home/tester/.grok',
    route: 'acp-grok',
    loginHint: 'grok login --device-auth',
  }],
  agents: [{
    id: 'grok-build',
    name: 'Grok Build',
    kind: 'cli-agent',
    level: 'L1',
    added: true,
    registered: true,
    cliPresent: true,
    authFilePresent: true,
    permissionMode: 'default',
    concurrency: 'one-shot',
  }],
}
const googleAccountsState = {
  accounts: [
    {
      id: 'google-host', label: 'google@example.com', rawLabel: 'google@example.com', alias: '',
      email: 'google@example.com', source: 'synced', active: true, system: false, ready: true,
    },
    {
      id: 'google-isolated', label: '工作账号', rawLabel: '工作账号', alias: '工作账号',
      email: 'iso@example.com', source: 'isolated', active: false, system: false, ready: true,
    },
  ],
  active: 'google-host',
  hostSyncAvailable: false,
  hostEmail: 'google@example.com',
  dismissedHostEmails: [],
  testDelayMs: 120,
}
const syncGoogleAccountActive = () => {
  for (const account of googleAccountsState.accounts) {
    account.active = account.id === googleAccountsState.active
    account.system = false
  }
}
const googleAccountSnapshot = () => {
  syncGoogleAccountActive()
  return {
    ok: true,
    registered: true,
    accounts: structuredClone(googleAccountsState.accounts),
    active: googleAccountsState.active,
    hostSyncAvailable: googleAccountsState.hostSyncAvailable,
    hostEmail: googleAccountsState.hostEmail,
    auth: null,
  }
}
const syncGoogleHostAccount = (force = false) => {
  const email = googleAccountsState.hostEmail
  if (!email) return false
  const key = email.toLowerCase()
  const existing = googleAccountsState.accounts.find((account) => account.source === 'synced')
  if (existing !== undefined) {
    existing.email = email
    if (!existing.alias && (!existing.label || existing.label === existing.email || existing.label === existing.id)) existing.label = email
    existing.rawLabel = existing.alias || existing.label || existing.email || existing.id
    if (!googleAccountsState.active) googleAccountsState.active = existing.id
    googleAccountsState.hostSyncAvailable = false
    return true
  }
  let dismissed = googleAccountsState.dismissedHostEmails.includes(key)
  if (force && dismissed) {
    googleAccountsState.dismissedHostEmails = googleAccountsState.dismissedHostEmails.filter((item) => item !== key)
    dismissed = false
  }
  if (dismissed) return false
  googleAccountsState.accounts.push({
    id: 'google-host', label: email, rawLabel: email, alias: '', email,
    source: 'synced', active: false, system: false, ready: true,
  })
  if (!googleAccountsState.active) googleAccountsState.active = 'google-host'
  googleAccountsState.hostSyncAvailable = false
  return true
}
const genericFixture = { ok: true, signedIn: false, updatedAt: 0, providers: [], accounts: [], balances: {}, agents: [], auth: null }

// ---------------------------------------------------------------------------
// In-process Host bridge
// ---------------------------------------------------------------------------
const requests = []
const unexpectedRoutes = []
let describeCalls = 0
let testShouldFail = false
let customTestShouldFail = false
let loginFlowStartCalls = 0
let loginFlowStatusCalls = 0
let loginFlowCancelCalls = 0
let activeLoginFlow = null
let loginFlowDuplicate = false
const googleLoginState = { startCalls: 0, statusCalls: 0, submitCalls: 0, cancelCalls: 0, mode: 'manual' }
const grokLoginState = { startCalls: 0, statusCalls: 0, cancelCalls: 0 }
const ampLoginState = { startCalls: 0, submitCalls: 0, lastCode: '', validKey: 'amp_dom_secret_key_42' }
let grokLoadBalance = false
const chatgptOAuthState = { startCalls: 0, pollCalls: 0 }
const geminiOAuthState = { startCalls: 0, completeCalls: 0 }
const usageState = { calls: 0, gate: null, updatedAtBase: 100000 }
const statusCalls = { chatgpt: 0, gemini: 0 }
const accountInUseState = { mode: 'allow', keys: new Set(), lastQuery: null }
const windowOpenCalls = []
let windowPopupCloseCount = 0
let windowFocusCount = 0
const TEST_RESPONSE_DELAY_MS = 140
const reply = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => structuredClone(body),
})

async function mockFetch(url, init = {}) {
  const target = String(url)
  const method = String(init.method ?? 'GET').toUpperCase()
  const record = { method, url: target }
  if (typeof init.body === 'string' && init.body.length > 0) {
    try { record.body = JSON.parse(init.body) } catch { record.body = init.body }
  }
  requests.push(record)

  if (target === USAGE_ENDPOINT && method === 'GET') {
    usageState.calls += 1
    const call = usageState.calls
    if (usageState.gate !== null) await usageState.gate
    return reply({ ok: true, updatedAt: usageState.updatedAtBase + call, providers: [], accounts: [], balances: {} })
  }
  if (target.startsWith(ACCOUNTS_IN_USE_ENDPOINT) && method === 'GET') {
    const parsed = new URL(target, 'http://local')
    const provider = parsed.searchParams.get('provider') ?? ''
    const ref = parsed.searchParams.get('ref') ?? ''
    accountInUseState.lastQuery = { provider, ref }
    if (accountInUseState.mode === '404') return reply({ ok: false, error: 'Not Found' }, 404)
    const matched = accountInUseState.mode === 'all'
      || accountInUseState.keys.has(`${provider}|${ref}`)
      || accountInUseState.keys.has(`${provider}|*`)
      || accountInUseState.keys.has(`*|${ref}`)
    if (matched) return reply({ ok: true, inUse: true, count: 1, provider, ref, message: '该账号当前正被活跃会话使用中，请先关闭或切换相关会话后再移除。' })
    return reply({ ok: true, inUse: false, count: 0, provider, ref })
  }
  if (target === CHATGPT_STATUS_ENDPOINT && method === 'GET') {
    statusCalls.chatgpt += 1
    return reply({ ok: true, signedIn: false })
  }
  if (target === GEMINI_STATUS_ENDPOINT && method === 'GET') {
    statusCalls.gemini += 1
    return reply({ ok: true, signedIn: false })
  }
  if (target === CATALOG_ENDPOINT && method === 'GET') {
    return reply(catalogFixture)
  }
  if (target === GROK_STATUS_ENDPOINT && method === 'GET') {
    return reply({ ...grokStatusFixture, loadBalance: grokLoadBalance })
  }
  if (target === GOOGLE_ACCOUNTS_ENDPOINT && method === 'GET') {
    syncGoogleHostAccount()
    return reply(googleAccountSnapshot())
  }
  if (target === GOOGLE_ACCOUNTS_ENDPOINT && method === 'POST') {
    const input = record.body ?? {}
    if (input.action === 'login-start') {
      googleLoginState.startCalls += 1
      googleLoginState.statusCalls = 0
      googleLoginState.mode = 'manual'
      return reply({
        ...googleAccountSnapshot(),
        ok: true,
        auth: {
          phase: 'waiting',
          mode: 'manual',
          url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=dom-fixture&scope=openid',
          browserOpened: false,
          message: '已在浏览器中打开 Google 授权页，完成后请粘贴授权码。',
        },
      })
    }
    if (input.action === 'login-submit' || input.action === 'login-status') {
      if (input.action === 'login-submit') googleLoginState.submitCalls += 1
      else googleLoginState.statusCalls += 1
      const message = '账号「existing@example.com」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。'
      return reply({
        ...googleAccountSnapshot(),
        ok: false,
        duplicate: true,
        code: 'ACCOUNT_ALREADY_EXISTS',
        existingAccount: { id: 'google-existing', label: 'existing@example.com', email: 'existing@example.com' },
        error: message,
        auth: { phase: 'duplicate', duplicate: true, mode: googleLoginState.mode, message },
      })
    }
    if (input.action === 'login-cancel') {
      googleLoginState.cancelCalls += 1
      return reply({ ...googleAccountSnapshot(), ok: true, auth: { phase: 'idle' } })
    }
    if (input.action === 'rename') {
      const targetAccount = googleAccountsState.accounts.find((account) => account.id === input.id)
      if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
      const label = String(input.label ?? '').trim()
      if (!label || label.length > 80) return reply({ ok: false, error: '备注名需为 1-80 个字符' }, 400)
      targetAccount.alias = label
      targetAccount.label = label
      targetAccount.rawLabel = label
      return reply(googleAccountSnapshot())
    }
    if (input.action === 'test') {
      const targetAccount = googleAccountsState.accounts.find((account) => account.id === input.id)
      if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
      await sleep(googleAccountsState.testDelayMs)
      if (targetAccount.id === 'google-isolated') {
        return reply({ ok: false, id: targetAccount.id, error: 'agy 登录状态检测未通过', elapsedMs: 42 })
      }
      return reply({
        ok: true,
        id: targetAccount.id,
        email: targetAccount.email,
        elapsedMs: 42,
        ...googleAccountSnapshot(),
      })
    }
    if (input.action === 'activate') {
      const targetAccount = googleAccountsState.accounts.find((account) => account.id === input.id)
      if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
      googleAccountsState.active = targetAccount.id
      return reply(googleAccountSnapshot())
    }
    if (input.action === 'remove') {
      const targetAccount = googleAccountsState.accounts.find((account) => account.id === input.id)
      if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
      if (targetAccount.inUse === true) {
        const displayName = targetAccount.alias || targetAccount.label || targetAccount.email || targetAccount.id
        return reply({
          ok: false,
          code: 'ACCOUNT_IN_USE',
          inUse: true,
          count: 1,
          error: `账号「${displayName}」正在使用中（1 个运行中进程/请求），请先关闭相关会话后再移除。`,
        }, 409)
      }
      if (targetAccount.source !== 'synced') {
        // Isolated account removal drops its row; the mock has no real credentials directory.
      } else {
        const key = (targetAccount.email || '__host__').toLowerCase()
        if (!googleAccountsState.dismissedHostEmails.includes(key)) googleAccountsState.dismissedHostEmails.push(key)
        googleAccountsState.hostSyncAvailable = true
      }
      googleAccountsState.accounts = googleAccountsState.accounts.filter((account) => account.id !== targetAccount.id)
      if (googleAccountsState.active === targetAccount.id) googleAccountsState.active = googleAccountsState.accounts[0]?.id ?? ''
      return reply(googleAccountSnapshot())
    }
    if (input.action === 'sync-host') {
      const synced = syncGoogleHostAccount(true)
      return reply({ ok: true, synced, ...googleAccountSnapshot() })
    }
    return reply({ ok: false, error: '未知操作' }, 400)
  }
  if (target === EXTERNAL_ENDPOINT && method === 'GET') {
    return reply({ ok: true, version: 1, providers: snapshotProviders() })
  }
  if (target === EXTERNAL_ENDPOINT && method === 'POST') {
    const input = record.body
    if (input?.provider === 'grok-build') {
      const action = input.action
      const accountId = String(input.accountId ?? input.id ?? '')
      if (action === 'enable') {
        grokEnabled = true
        if (typeof input.command === 'string') grokCommand = input.command.trim()
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'set-command') {
        grokCommand = typeof input.command === 'string' ? input.command.trim() : ''
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'remove-provider' || action === 'disable') {
        if (activeLoginFlow?.provider === 'grok-build' && input.force !== true) {
          return reply({ ok: false, code: 'LOGIN_IN_PROGRESS', loginInProgress: true, error: 'Grok Build 当前有登录流程正在进行中，确认移除将取消登录并删除该提供商。' }, 409)
        }
        if (activeLoginFlow?.provider === 'grok-build') activeLoginFlow = null
        grokEnabled = false
        grokCommand = ''
        grokStatusFixture.accounts = []
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'login-flow-start' || action === 'login-start') {
        grokLoginState.startCalls += 1
        activeLoginFlow = { provider: 'grok-build' }
        return reply({
          ok: true,
          login: {
            strategy: 'cli-device',
            autoOpensBrowser: false,
            status: 'waiting',
            authUrl: 'https://grok.test/device',
            deviceCode: 'GROK-1234',
            browserOpened: true,
            message: '已在浏览器中打开 Grok 官方登录页，完成后将自动返回。',
          },
          providers: snapshotProviders(),
        })
      }
      if (action === 'login-flow-status' || action === 'login-status') {
        grokLoginState.statusCalls += 1
        activeLoginFlow = null
        const message = '账号「Grok Existing」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。'
        return reply({
          ok: false,
          duplicate: true,
          code: 'ACCOUNT_ALREADY_EXISTS',
          error: message,
          login: { status: 'duplicate', duplicate: true, message },
          providers: snapshotProviders(),
        })
      }
      if (action === 'login-flow-cancel' || action === 'login-cancel') {
        grokLoginState.cancelCalls += 1
        if (activeLoginFlow?.provider === 'grok-build') activeLoginFlow = null
        return reply({ ok: true, login: { status: 'cancelled', message: '已取消官方登录。' }, providers: snapshotProviders() })
      }
      if (action === 'remove-account' || action === 'remove') {
        const targetAccount = grokStatusFixture.accounts.find((account) => account.id === accountId)
        if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
        if (targetAccount.inUse === true) {
          return reply({ ok: false, code: 'ACCOUNT_IN_USE', error: `账号「${targetAccount.label}」正在使用中，请先关闭相关会话后再移除。` }, 409)
        }
        const remaining = grokStatusFixture.accounts.filter((account) => account.id !== accountId)
        if (targetAccount.active === true && remaining.length > 0) remaining[0].active = true
        grokStatusFixture.accounts = remaining
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'set-load-balance' || action === 'load-balance') {
        grokLoadBalance = input.enabled === true
        return reply({ ok: true, providers: snapshotProviders() })
      }
      return reply({ ok: true, providers: snapshotProviders() })
    }
    if (input?.provider === 'google-ai-plan') {
      const action = input.action
      const accountId = String(input.accountId ?? input.id ?? '')
      if (action === 'enable') {
        googleEnabled = true
        if (typeof input.command === 'string') googleCommand = input.command.trim()
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'set-command') {
        googleCommand = typeof input.command === 'string' ? input.command.trim() : ''
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'remove-provider' || action === 'disable') {
        if (activeLoginFlow?.provider === 'google-ai-plan' && input.force !== true) {
          return reply({ ok: false, code: 'LOGIN_IN_PROGRESS', loginInProgress: true, error: 'Antigravity 当前有登录流程正在进行中，确认移除将取消登录并删除该提供商。' }, 409)
        }
        if (activeLoginFlow?.provider === 'google-ai-plan') activeLoginFlow = null
        googleEnabled = false
        googleCommand = ''
        googleAccountsState.accounts = []
        googleAccountsState.active = ''
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'login-flow-start' || action === 'login-start') {
        googleLoginState.startCalls += 1
        googleLoginState.statusCalls = 0
        googleLoginState.mode = 'manual'
        activeLoginFlow = { provider: 'google-ai-plan' }
        return reply({
          ok: true,
          login: {
            strategy: 'cli-browser',
            mode: 'manual',
            autoOpensBrowser: false,
            browserOpened: false,
            status: 'waiting',
            authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=dom-fixture&scope=openid',
            message: '已在浏览器中打开 Google 授权页，完成后请粘贴授权码。',
          },
          providers: snapshotProviders(),
        })
      }
      if (action === 'login-flow-submit' || action === 'login-flow-status') {
        if (action === 'login-flow-submit') googleLoginState.submitCalls += 1
        else googleLoginState.statusCalls += 1
        activeLoginFlow = null
        const message = '账号「existing@example.com」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。'
        return reply({
          ok: false,
          duplicate: true,
          code: 'ACCOUNT_ALREADY_EXISTS',
          existingAccount: { id: 'google-existing', label: 'existing@example.com', email: 'existing@example.com' },
          error: message,
          login: { status: 'duplicate', duplicate: true, mode: googleLoginState.mode, message },
          providers: snapshotProviders(),
        })
      }
      if (action === 'login-flow-cancel' || action === 'login-cancel') {
        googleLoginState.cancelCalls += 1
        if (activeLoginFlow?.provider === 'google-ai-plan') activeLoginFlow = null
        return reply({ ok: true, login: { status: 'cancelled', message: '已取消官方登录。' }, providers: snapshotProviders() })
      }
      if (action === 'rename') {
        const targetAccount = googleAccountsState.accounts.find((account) => account.id === accountId)
        if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
        const label = String(input.label ?? '').trim()
        if (!label || label.length > 80) return reply({ ok: false, error: '备注名需为 1-80 个字符' }, 400)
        targetAccount.alias = label
        targetAccount.label = label
        targetAccount.rawLabel = label
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'test') {
        const targetAccount = googleAccountsState.accounts.find((account) => account.id === accountId)
        if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
        await sleep(googleAccountsState.testDelayMs)
        if (targetAccount.id === 'google-isolated') {
          return reply({ ok: false, id: targetAccount.id, error: 'agy 登录状态检测未通过', elapsedMs: 42, providers: snapshotProviders() })
        }
        return reply({
          ok: true,
          id: targetAccount.id,
          agentName: targetAccount.email,
          email: targetAccount.email,
          command: expectedAgyBinary,
          elapsedMs: 42,
          providers: snapshotProviders(),
        })
      }
      if (action === 'activate') {
        const targetAccount = googleAccountsState.accounts.find((account) => account.id === accountId)
        if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
        googleAccountsState.active = targetAccount.id
        return reply({ ok: true, providers: snapshotProviders() })
      }
      if (action === 'remove-account' || action === 'remove') {
        const targetAccount = googleAccountsState.accounts.find((account) => account.id === accountId)
        if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
        if (targetAccount.inUse === true) {
          const displayName = targetAccount.alias || targetAccount.label || targetAccount.email || targetAccount.id
          return reply({
            ok: false,
            code: 'ACCOUNT_IN_USE',
            inUse: true,
            count: 1,
            error: `账号「${displayName}」正在使用中（1 个运行中进程/请求），请先关闭相关会话后再移除。`,
          }, 409)
        }
        if (targetAccount.source === 'synced') {
          const key = (targetAccount.email || '__host__').toLowerCase()
          if (!googleAccountsState.dismissedHostEmails.includes(key)) googleAccountsState.dismissedHostEmails.push(key)
          googleAccountsState.hostSyncAvailable = true
        }
        googleAccountsState.accounts = googleAccountsState.accounts.filter((account) => account.id !== targetAccount.id)
        if (googleAccountsState.active === targetAccount.id) googleAccountsState.active = googleAccountsState.accounts[0]?.id ?? ''
        return reply({ ok: true, providers: snapshotProviders() })
      }
      return reply({ ok: true, providers: snapshotProviders() })
    }
    if (input?.action === 'remove-account' || input?.action === 'disable' || input?.action === 'remove-provider') {
      const providerId = String(input.provider ?? '')
      const accountId = input.action === 'remove-account' ? String(input.accountId ?? input.id ?? '') : ''
      const activity = checkAccountInUse({ providerId, accountId, env: serverEnv })
      if (activity.inUse) {
        const providerName = snapshotProviders().find((row) => row.id === providerId)?.name ?? providerId
        const error = input.action === 'remove-account'
          ? activity.message
          : `${providerName} 当前有活跃会话正在使用中（${activity.count} 个运行中进程/请求），请先关闭相关会话后再移除提供商。`
        return reply({ ok: false, code: 'ACCOUNT_IN_USE', inUse: true, count: activity.count, error }, 409)
      }
      if ((input.action === 'disable' || input.action === 'remove-provider') && activeLoginFlow?.provider === providerId) {
        if (input.force !== true) {
          const providerName = snapshotProviders().find((row) => row.id === providerId)?.name ?? providerId
          return reply({
            ok: false,
            code: 'LOGIN_IN_PROGRESS',
            loginInProgress: true,
            error: `${providerName} 当前有登录流程正在进行中，确认移除将取消登录并删除该提供商。`,
          }, 409)
        }
        activeLoginFlow = null
      }
    }
    if (input?.action === 'test-custom') {
      await sleep(TEST_RESPONSE_DELAY_MS)
      if (customTestShouldFail) {
        return reply({ ok: false, error: '自定义 ACP 握手模拟失败（exit 7）', elapsedMs: 12 })
      }
      return reply({
        ok: true,
        agentName: 'MockCustomACP',
        agentVersion: '1.2.3',
        elapsedMs: 37,
        protocolVersion: 1,
        command: typeof input.command === 'string' ? input.command : '',
        source: 'custom',
      })
    }
    if (input?.action === 'test') {
      await sleep(TEST_RESPONSE_DELAY_MS)
      const providers = snapshotProviders()
      if (testShouldFail) {
        return reply({ ok: false, error: '进程在握手前退出（exit 7）', elapsedMs: 12, providers })
      }
      const provider = providers.find((candidate) => candidate.id === input.provider)
      return reply({
        ok: true,
        agentName: provider?.custom === true ? 'MockCustomACP' : 'MockCopilotACP',
        agentVersion: '1.2.3',
        elapsedMs: 42,
        protocolVersion: 1,
        command: provider?.resolvedCommand ?? '',
        source: provider?.launchSource ?? 'custom',
        providers,
      })
    }
    if (input?.provider === 'amp' && input?.action === 'login-flow-start') {
      ampLoginState.startCalls += 1
      return reply({
        ok: true,
        login: {
          jobId: `flow-amp-${ampLoginState.startCalls}`,
          provider: 'amp',
          strategy: 'cli-stdin-secret',
          mode: 'manual',
          autoOpensBrowser: false,
          browserOpened: false,
          accountId: `amp-live-${ampLoginState.startCalls}`,
          accountLabel: '',
          isNew: true,
          methodId: '',
          methodLabel: '',
          status: 'waiting',
          authUrl: 'https://ampcode.com/settings',
          deviceCode: '',
          loginCommand: '',
          inputPlaceholder: '粘贴 Amp API Key',
          submitLabel: '保存并添加',
          message: '请前往 Amp 设置页复制 API Key，粘贴到下方提交完成登录。',
        },
        providers: snapshotProviders(),
      })
    }
    if (input?.provider === 'amp' && input?.action === 'login-flow-submit') {
      ampLoginState.submitCalls += 1
      const code = typeof input.code === 'string' ? input.code.trim() : ''
      ampLoginState.lastCode = code
      if (!code) {
        return reply({
          ok: false,
          authenticated: false,
          error: 'API Key 不能为空。',
          login: {
            provider: 'amp',
            strategy: 'cli-stdin-secret',
            mode: 'manual',
            status: 'waiting',
            authUrl: 'https://ampcode.com/settings',
            inputPlaceholder: '粘贴 Amp API Key',
            submitLabel: '保存并添加',
            message: '请前往 Amp 设置页复制 API Key，粘贴到下方提交完成登录。',
            error: 'API Key 不能为空。',
          },
          providers: snapshotProviders(),
        })
      }
      if (code !== ampLoginState.validKey) {
        const failure = 'Amp API Key 校验未通过（exit 1）：Invalid API key: ***'
        return reply({
          ok: false,
          authenticated: false,
          error: failure,
          login: {
            provider: 'amp',
            strategy: 'cli-stdin-secret',
            mode: 'manual',
            status: 'failed',
            authUrl: 'https://ampcode.com/settings',
            message: failure,
            error: failure,
          },
          providers: snapshotProviders(),
        })
      }
      const nextId = `amp-live-${ampLoginState.startCalls}`
      serverStore = mutateExternalAgentStore(serverStore, {
        action: 'add-account',
        provider: 'amp',
        id: nextId,
        label: 'Amp Work',
        activate: true,
      }, serverEnv)
      const addedAmp = serverStore.providers.amp.accounts.find((account) => account.id === nextId)
      if (addedAmp?.home) {
        const credentialsDir = process.platform === 'win32'
          ? join(addedAmp.home, 'AppData', 'Roaming', 'amp-acp')
          : join(addedAmp.home, '.config', 'amp-acp')
        mkdirSync(credentialsDir, { recursive: true })
        writeFileSync(join(credentialsDir, 'credentials.json'), JSON.stringify({ apiKey: code }))
      }
      saveExternalAgentStore(serverStore, serverEnv)
      return reply({
        ok: true,
        authenticated: true,
        login: {
          provider: 'amp',
          strategy: 'cli-stdin-secret',
          mode: 'manual',
          accountId: nextId,
          accountLabel: 'Amp Work',
          isNew: true,
          status: 'authenticated',
          authUrl: '',
          message: '已完成登录并添加账号「Amp Work」。',
        },
        providers: snapshotProviders(),
      })
    }
    if (input?.action === 'login-flow-start' || input?.action === 'acp-login-start') {
      loginFlowStartCalls += 1
      const providerId = String(input.provider ?? '')
      const isCodebuddy = providerId === 'codebuddy'
      const isCopilot = providerId === 'github-copilot'
      const methodId = String(input.methodId ?? (isCodebuddy ? 'internal' : ''))
      const label = String(input.label ?? '').trim()
      const accountId = String(input.accountId ?? '').trim()
      const nextId = accountId || (isCodebuddy
        ? (loginFlowDuplicate ? 'cb-oauth-temp-2' : 'cb-oauth-1')
        : ((label.toLowerCase() === 'work' || (isCopilot && label.length === 0)) ? 'work' : 'acct-1'))
      activeLoginFlow = {
        provider: providerId,
        methodId,
        label,
        accountId,
        nextId,
        isNew: accountId.length === 0,
        strategy: isCodebuddy ? 'acp-auth' : (isCopilot ? 'cli-device' : 'cli-browser'),
        autoOpensBrowser: isCodebuddy || !isCopilot,
        authUrl: isCodebuddy
          ? `https://codebuddy.test/oauth?method=${methodId}`
          : (isCopilot ? 'https://github.com/login/device' : `https://${providerId}.test/oauth`),
        deviceCode: isCopilot ? 'ABCD-1234' : '',
        polls: 0,
        duplicate: loginFlowDuplicate,
      }
      return reply({
        ok: true,
        login: {
          jobId: `flow-${loginFlowStartCalls}`,
          provider: providerId,
          strategy: activeLoginFlow.strategy,
          autoOpensBrowser: activeLoginFlow.autoOpensBrowser,
          accountId: nextId,
          isNew: activeLoginFlow.isNew,
          methodId,
          status: 'waiting',
          authUrl: activeLoginFlow.authUrl,
          deviceCode: activeLoginFlow.deviceCode,
          loginCommand: '',
          message: isCopilot
            ? '请在浏览器中输入设备码完成 GitHub Copilot 登录，完成后将自动返回。'
            : `请在浏览器中完成 CodeBuddy / WorkBuddy Code（${methodId}）官方登录。`,
        },
        providers: snapshotProviders(),
      })
    }
    if (input?.action === 'login-flow-cancel' || input?.action === 'acp-login-cancel') {
      loginFlowCancelCalls += 1
      activeLoginFlow = null
      return reply({
        ok: true,
        login: { status: 'cancelled', message: '已取消官方登录。' },
        providers: snapshotProviders(),
      })
    }
    if (input?.action === 'login-flow-status' || input?.action === 'acp-login-status') {
      loginFlowStatusCalls += 1
      if (!activeLoginFlow) {
        return reply({ ok: true, login: { status: 'idle', message: '当前没有进行中的登录。' }, providers: snapshotProviders() })
      }
      activeLoginFlow.polls += 1
      if (activeLoginFlow.polls === 1) {
        return reply({
          ok: true,
          login: {
            provider: activeLoginFlow.provider,
            strategy: activeLoginFlow.strategy,
            autoOpensBrowser: activeLoginFlow.autoOpensBrowser,
            accountId: activeLoginFlow.nextId,
            isNew: activeLoginFlow.isNew,
            methodId: activeLoginFlow.methodId,
            status: 'waiting',
            authUrl: activeLoginFlow.authUrl,
            deviceCode: activeLoginFlow.deviceCode,
            loginCommand: '',
            message: '仍在等待浏览器完成官方登录…',
          },
          providers: snapshotProviders(),
        })
      }
      const pending = activeLoginFlow
      activeLoginFlow = null
      const finalLabel = pending.label || (pending.provider === 'codebuddy' ? 'Alice CB' : 'Work')
      if (pending.duplicate) {
        const message = `账号「${pending.provider === 'codebuddy' ? 'CodeBuddy Existing' : finalLabel}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`
        return reply({
          ok: false,
          duplicate: true,
          code: 'ACCOUNT_ALREADY_EXISTS',
          error: message,
          login: {
            provider: pending.provider,
            strategy: pending.strategy,
            autoOpensBrowser: pending.autoOpensBrowser,
            accountId: pending.nextId,
            accountLabel: finalLabel,
            isNew: pending.isNew,
            methodId: pending.methodId,
            status: 'duplicate',
            message,
          },
          providers: snapshotProviders(),
        })
      }
      if (pending.isNew) {
        serverStore = mutateExternalAgentStore(serverStore, {
          action: 'add-account',
          provider: pending.provider,
          id: pending.nextId,
          label: finalLabel,
        }, serverEnv)
        const acc = serverStore.providers[pending.provider].accounts.find((a) => a.id === pending.nextId)
        if (acc?.home) {
          if (pending.provider === 'github-copilot') {
            writeFileSync(join(acc.home, 'config.json'), JSON.stringify({ last_logged_in_user: { login: 'work-octocat' } }))
          } else {
            writeFileSync(join(acc.home, 'auth.json'), '{"ok":true}')
          }
        }
        saveExternalAgentStore(serverStore, serverEnv)
      }
      return reply({
        ok: true,
        authenticated: true,
        login: {
          provider: pending.provider,
          strategy: pending.strategy,
          autoOpensBrowser: pending.autoOpensBrowser,
          accountId: pending.nextId,
          accountLabel: finalLabel,
          isNew: pending.isNew,
          methodId: pending.methodId,
          status: 'authenticated',
          message: pending.isNew ? `已完成登录并添加账号「${finalLabel}」。` : `账号「${finalLabel}」已完成官方登录。`,
        },
        providers: snapshotProviders(),
      })
    }
    try {
      const previousIds = new Set(Object.keys(serverStore.providers ?? {}))
      const next = mutateExternalAgentStore(serverStore, input, serverEnv)
      saveExternalAgentStore(next, serverEnv)
      serverStore = next
      if (input?.action === 'add-custom-provider' || input?.action === 'update-custom-provider') {
        const providerId = input.action === 'add-custom-provider'
          ? (Object.keys(next.providers).find((key) => !previousIds.has(key)) ?? '')
          : String(input.provider ?? input.id ?? '').trim()
        return reply({ ok: true, provider: providerId, providers: snapshotProviders() })
      }
      return reply({ ok: true, providers: snapshotProviders() })
    } catch (error) {
      return reply({ ok: false, error: String(error?.message ?? error) }, 400)
    }
  }
  if (target === AGENT_CLIENTS_ENDPOINT) {
    if (!agentClientsEnabled) {
      agentClients404Count += 1
      return reply({ ok: false, error: 'Not Found' }, 404)
    }
    if (method === 'GET') {
      const gh = findAgentClientFixture('github-copilot')
      if (gh?.job?.status === 'running' && gh.job.action === 'takeover' && gh.job.phase === 'download') {
        const finishedAt = Date.now()
        gh.job = {
          ...gh.job,
          status: 'succeeded',
          phase: 'done',
          updatedAt: finishedAt,
          finishedAt,
          bytesDownloaded: 100,
          totalBytes: 100,
          percent: 100,
          result: {
            providerId: 'github-copilot', version: '1.0.114', slotId: 'npm-1.0.114-test',
            launchMode: 'node', integrityMode: 'npm-registry', integrityVerified: true, sha256: '',
            requestedTarget: 'locked', sourcePreference: 'managed', pendingCleanup: false, pendingCleanupSlots: [],
          },
          logs: [...gh.job.logs, '已原子切换到槽位 versions/npm-1.0.114-test（版本 1.0.114）', '任务完成：版本 1.0.114，槽位 npm-1.0.114-test'],
        }
        Object.assign(gh, {
          managedInstalled: true, managedVersion: '1.0.114', managed: { version: '1.0.114' },
          sourcePreference: 'managed', effectiveSource: 'managed', conflict: '',
          pendingCleanup: false, pendingCleanupSlots: [],
        })
        agentClientsTakeoverAdvanced += 1
      }
      return reply(agentClientSnapshot())
    }
    if (method === 'POST') {
      const input = record.body ?? {}
      if (input.action === 'takeover' && input.provider === 'github-copilot') {
        const gh = findAgentClientFixture('github-copilot')
        if (gh === undefined) return reply({ ok: false, error: 'missing github-copilot fixture' }, 500)
        const job = makeAgentClientJob({
          id: 'job-github-takeover-1', providerId: 'github-copilot', action: 'takeover', mode: 'takeover', target: 'locked',
          status: 'running', phase: 'download', percent: 45, bytesDownloaded: 45, totalBytes: 100,
          logs: [
            '开始接管安装 GitHub Copilot（takeover，target=locked）',
            '创建 staging 目录：staging-job-github-takeover-1',
            '下载开始：https://example.test/github-copilot-1.0.114.zip',
            '下载完成：45 字节，sha256=fixture-sha256',
          ],
        })
        gh.job = job
        gh.conflict = 'system-installed'
        gh.managedInstalled = false
        return reply({ ok: true, accepted: true, job: structuredClone(job) }, 202)
      }
      if (input.action === 'install' && input.provider === 'amp') {
        const provider = findAgentClientFixture('amp')
        if (provider === undefined) return reply({ ok: false, error: 'missing amp fixture' }, 500)
        // Host detected a system install even though the previous snapshot looked missing.
        provider.systemInstalled = true
        provider.systemPath = expectedAmpSystemBinary
        provider.systemVersion = '0.13.0'
        provider.conflict = 'system-installed'
        provider.effectiveSource = 'system'
        return reply({
          ok: false,
          code: 'SYSTEM_CONFLICT',
          error: '检测到系统已安装该客户端，请确认接管或继续使用系统安装。',
          provider: 'amp',
          systemPath: expectedAmpSystemBinary,
          systemVersion: '0.13.0',
        }, 409)
      }
      if (input.action === 'takeover' && input.provider === 'amp') {
        const provider = findAgentClientFixture('amp')
        if (provider === undefined) return reply({ ok: false, error: 'missing amp fixture' }, 500)
        Object.assign(provider, {
          managedInstalled: true, managedVersion: '0.13.0', managed: { version: '0.13.0' },
          sourcePreference: 'managed', effectiveSource: 'managed', conflict: '', systemAdopted: false, job: null,
        })
        return agentClientReply({ job: null })
      }
      if (input.action === 'takeover' && input.provider === 'google-ai-plan') {
        const provider = findAgentClientFixture('google-ai-plan')
        if (provider === undefined) return reply({ ok: false, error: 'missing google-ai-plan fixture' }, 500)
        Object.assign(provider, {
          managedInstalled: true, managedVersion: '1.6.4', managed: { version: '1.6.4' },
          sourcePreference: 'managed', effectiveSource: 'managed', conflict: '', systemAdopted: false, job: null,
        })
        return agentClientReply({ job: null })
      }
      if (input.action === 'use-system' && input.provider === 'codebuddy') {
        const provider = findAgentClientFixture('codebuddy')
        if (provider === undefined) return reply({ ok: false, error: 'missing codebuddy fixture' }, 500)
        provider.sourcePreference = 'system'
        provider.effectiveSource = 'system'
        return agentClientReply({ job: null, pendingCleanup: false, pendingCleanupSlots: [] })
      }
      if (input.action === 'use-managed' && input.provider === 'codebuddy') {
        const provider = findAgentClientFixture('codebuddy')
        if (provider === undefined) return reply({ ok: false, error: 'missing codebuddy fixture' }, 500)
        provider.sourcePreference = 'managed'
        provider.effectiveSource = 'managed'
        return agentClientReply({ job: null })
      }
      if (input.action === 'upgrade' && input.provider === 'codebuddy' && input.target === 'latest') {
        const provider = findAgentClientFixture('codebuddy')
        if (provider === undefined) return reply({ ok: false, error: 'missing codebuddy fixture' }, 500)
        const job = makeAgentClientJob({
          id: 'job-codebuddy-upgrade-1', providerId: 'codebuddy', action: 'upgrade', mode: 'upgrade', target: 'latest',
          status: 'running', phase: 'install', percent: 20, bytesDownloaded: 0, totalBytes: 0,
          logs: [
            '开始升级 CodeBuddy / WorkBuddy Code（upgrade，target=latest）',
            '创建 staging 目录：staging-job-codebuddy-upgrade-1',
            'npm install @tencent-ai/codebuddy-code@latest（--prefix staging）',
          ],
        })
        provider.job = job
        return reply({ ok: true, accepted: true, job: structuredClone(job) }, 202)
      }
      if (input.action === 'cancel' && input.provider === 'codebuddy') {
        const provider = findAgentClientFixture('codebuddy')
        if (provider === undefined || provider.job === null || provider.job?.status !== 'running') {
          return agentClientReply({ job: null })
        }
        const finishedAt = Date.now()
        const cancelled = {
          ...provider.job,
          status: 'cancelled',
          error: '任务已取消',
          errorCode: 'CANCELLED',
          cancelRequested: true,
          updatedAt: finishedAt,
          finishedAt,
          logs: [...provider.job.logs, '任务已取消，已清理 staging 临时目录'],
        }
        provider.job = cancelled
        return agentClientReply({ job: structuredClone(cancelled) })
      }
      if (input.action === 'uninstall' && input.provider === 'codebuddy') {
        const provider = findAgentClientFixture('codebuddy')
        if (provider === undefined) return reply({ ok: false, error: 'missing codebuddy fixture' }, 500)
        Object.assign(provider, {
          managedInstalled: false, managedVersion: '', managed: null,
          sourcePreference: 'auto', effectiveSource: provider.systemInstalled === true ? 'system' : 'missing',
          conflict: provider.systemInstalled === true ? 'system-installed' : '',
          pendingCleanup: true, pendingCleanupSlots: ['npm-2.185.0-old'], job: null,
        })
        return agentClientReply({ pendingCleanup: true, pendingCleanupSlots: ['npm-2.185.0-old'], job: null })
      }
      if (input.action === 'refresh') {
        return agentClientReply()
      }
      return reply({ ok: false, code: 'UNKNOWN_ACTION', error: `unexpected mock client action: ${String(input.action ?? '')}` }, 400)
    }
    return reply({ ok: false, error: 'Method Not Allowed' }, 405)
  }
  if (target === AGENT_ACCOUNTS_ENDPOINT && method === 'POST') {
    const input = record.body ?? {}
    if (input.action === 'login-start') {
      grokLoginState.startCalls += 1
      return reply({
        ok: true,
        login: {
          status: 'waiting',
          authUrl: 'https://grok.test/device',
          deviceCode: 'GROK-1234',
          browserOpened: true,
          message: '已在浏览器中打开 Grok 官方登录页，完成后将自动返回。',
        },
      })
    }
    if (input.action === 'login-status') {
      grokLoginState.statusCalls += 1
      const message = '账号「Grok Existing」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。'
      return reply({
        ok: false,
        duplicate: true,
        code: 'ACCOUNT_ALREADY_EXISTS',
        error: message,
        login: { status: 'duplicate', message },
      })
    }
    if (input.action === 'login-cancel') {
      grokLoginState.cancelCalls += 1
      return reply({ ok: true, login: { status: 'cancelled', message: '已取消官方登录。' } })
    }
    if (input.action === 'remove') {
      const targetAccount = grokStatusFixture.accounts.find((account) => account.id === input.id)
      if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
      if (targetAccount.inUse === true) {
        return reply({ ok: false, code: 'ACCOUNT_IN_USE', error: `账号「${targetAccount.label}」正在使用中，请先关闭相关会话后再移除。` }, 409)
      }
      const remaining = grokStatusFixture.accounts.filter((account) => account.id !== input.id)
      if (targetAccount.active === true && remaining.length > 0) remaining[0].active = true
      grokStatusFixture.accounts = remaining
      return reply({ ok: true, accounts: structuredClone(remaining), loadBalance: grokLoadBalance })
    }
    if (input.action === 'activate') {
      const targetAccount = grokStatusFixture.accounts.find((account) => account.id === input.id)
      if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
      for (const account of grokStatusFixture.accounts) account.active = account.id === targetAccount.id
      return reply({ ok: true, accounts: structuredClone(grokStatusFixture.accounts), loadBalance: grokLoadBalance })
    }
    if (input.action === 'rename') {
      const targetAccount = grokStatusFixture.accounts.find((account) => account.id === input.id)
      if (targetAccount === undefined) return reply({ ok: false, error: '账号不存在' }, 404)
      targetAccount.label = String(input.label ?? '').trim()
      return reply({ ok: true, accounts: structuredClone(grokStatusFixture.accounts), loadBalance: grokLoadBalance })
    }
    if (input.action === 'load-balance') {
      grokLoadBalance = input.enabled === true
      return reply({ ok: true, accounts: structuredClone(grokStatusFixture.accounts), loadBalance: grokLoadBalance })
    }
    return reply(genericFixture)
  }
  if (target === CHATGPT_OAUTH_ENDPOINT + '/start' && method === 'POST') {
    chatgptOAuthState.startCalls += 1
    return reply({
      ok: true,
      device: {
        deviceCode: 'chatgpt-device-dom',
        userCode: 'CHAT-CODE',
        verificationUri: 'https://auth.openai.test/device',
        verificationUriComplete: 'https://auth.openai.test/device?user_code=CHAT-CODE',
        expiresInMs: 600000,
        intervalMs: 1,
        browserOpened: true,
      },
    })
  }
  if (target === CHATGPT_OAUTH_ENDPOINT + '/poll' && method === 'POST') {
    chatgptOAuthState.pollCalls += 1
    const message = '账号「Existing ChatGPT」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。'
    return reply({ ok: false, status: 'duplicate', duplicate: true, code: 'ACCOUNT_ALREADY_EXISTS', message })
  }
  if (target === GEMINI_OAUTH_ENDPOINT + '/start' && method === 'POST') {
    geminiOAuthState.startCalls += 1
    return reply({
      ok: true,
      login: {
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=gemini-dom',
        flowId: 'gemini-flow-dom',
      },
    })
  }
  if (target === GEMINI_OAUTH_ENDPOINT + '/complete' && method === 'POST') {
    geminiOAuthState.completeCalls += 1
    const message = '账号「Existing Gemini」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。'
    return reply({ ok: false, duplicate: true, code: 'ACCOUNT_ALREADY_EXISTS', error: message, message })
  }
  unexpectedRoutes.push(`${method} ${target}`)
  return reply({ ok: false, error: 'unexpected route: ' + target }, 404)
}

globalThis.fetch = mockFetch

function countRequests(method, url) {
  return requests.filter((item) => item.method === method && item.url === url).length
}
function postsFor(action, provider) {
  return requests.filter((item) => item.method === 'POST' && item.url === EXTERNAL_ENDPOINT
    && item.body?.action === action && (provider === undefined || item.body?.provider === provider))
}
function lastPost(action, provider) {
  return postsFor(action, provider).at(-1)
}
function sameBody(request, expected) {
  if (request === undefined || request.body === null || typeof request.body !== 'object') return false
  const keys = Object.keys(request.body)
  if (keys.length !== Object.keys(expected).length) return false
  return Object.entries(expected).every(([key, value]) => request.body[key] === value)
}
function bodyDetail(request) {
  return JSON.stringify(request?.body)
}

// ---------------------------------------------------------------------------
// jsdom + React wiring
// ---------------------------------------------------------------------------
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:55099/' })
globalThis.__dshHoverCards = []
const { window } = dom
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) {
  if (window[key] === undefined) continue
  try { globalThis[key] = window[key] } catch { /* read-only global */ }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window = window
window.open = (url) => {
  windowOpenCalls.push(String(url ?? ''))
  const popup = { closed: false, close() { if (!this.closed) { this.closed = true; windowPopupCloseCount += 1 } } }
  return popup
}
window.focus = () => { windowFocusCount += 1 }

const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOM = require('react-dom')
const ReactDOMClient = require('react-dom/client')
const act = React.act ?? require('react-dom/test-utils').act
const dshPrimitives = mockDshPrimitives(React)
const view = (ns, value, revision) => ({ ns, autoGenerate: false, schema: { type: 'object' }, applies: 'live', revision, secrets: [], value })
const state = {
  own: {
    providers: [
      { id: 'openai', name: 'OpenAI API', catalog: true, accounts: [{ id: 'openai-a1', label: 'Main', ref: 'OPENAI_API_KEY' }] },
      { id: 'deepseek', name: 'DeepSeek API', catalog: true, accounts: [{ id: 'deepseek-a1', label: 'Main', ref: 'DEEPSEEK_API_KEY' }] },
      { id: 'chatgpt', name: 'ChatGPT Subscription', catalog: false, accounts: [{ id: 'chatgpt-a1', label: 'Existing ChatGPT', ref: 'CHATGPT_OAUTH' }] },
    ],
    failover: { enabled: false, codes: ['QUOTA'], maxHops: 2 },
  },
  pi: {
    providers: {
      openai: { apiKeyEnv: 'OPENAI_API_KEY', models: [{ id: 'gpt-4o', name: 'GPT-4o' }] },
      deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
    },
  },
  ownRevision: 3,
  piRevision: 1,
}
const ok = (value) => ({ ok: true, value })
let settingsMutateCalls = 0
const unconfiguredRefs = new Set()
function applyOps(target, ops) {
  for (const op of ops) {
    const path = op.path.slice()
    let node = target
    while (path.length > 1) { const head = path.shift(); if (node[head] === undefined) node[head] = {}; node = node[head] }
    if (op.op === 'set') node[path[0]] = structuredClone(op.value)
    else if (Array.isArray(node) && /^\d+$/.test(String(path[0]))) node.splice(Number(path[0]), 1)
    else delete node[path[0]]
  }
}
const remoteListeners = new Map()
const emitRemoteEvent = async (eventName) => {
  for (const listener of [...(remoteListeners.get(eventName) ?? [])]) {
    try {
      await listener()
    } catch (error) {
      failures.push(`remote listener for ${eventName} threw: ${error?.message ?? error}`)
      console.error(`remote listener for ${eventName} threw`, error)
    }
  }
}
const remote = {
  settings: {
    describe: async () => {
      describeCalls += 1
      return ok({ writable: true, hasDocument: true, namespaces: [view('provider-accounts', structuredClone(state.own), state.ownRevision), view('llm-pi-ai', structuredClone(state.pi), state.piRevision)] })
    },
    mutate: async (ns, ops) => {
      settingsMutateCalls += 1
      if (ns === 'llm-pi-ai') {
        applyOps(state.pi, ops)
        state.piRevision += 1
        return ok(view('llm-pi-ai', structuredClone(state.pi), state.piRevision))
      }
      applyOps(state.own, ops)
      state.ownRevision += 1
      return ok(view('provider-accounts', structuredClone(state.own), state.ownRevision))
    },
  },
  credentials: { describe: async (refs) => ok(Object.fromEntries(refs.map((ref) => [ref, { configured: !unconfiguredRefs.has(ref) }]))), set: async () => ok(undefined), unset: async () => ok(undefined) },
  llm: { listConfigurableProviders: async () => ok([]), discoverModels: async () => ok([]) },
  models: { catalog: async () => ok({ default: { provider: 'chatgpt', model: 'gpt-6.3-astra' }, routableProviders: ['chatgpt', 'grok-build'], groups: [], failures: [] }) },
  $on: (eventName, listener) => {
    const listeners = remoteListeners.get(eventName) ?? []
    listeners.push(listener)
    remoteListeners.set(eventName, listeners)
    return () => {
      const current = remoteListeners.get(eventName)
      if (current === undefined) return
      remoteListeners.set(eventName, current.filter((entry) => entry !== listener))
    }
  },
}

let definition
window.__ModuleLoader__ = { load(def) { definition = def } }
await import(pathToFileURL(CLIENT).href + `?t=${Date.now()}`)
const disposers = []
let registered
const slotRegistrations = []
const localeDicts = {}
const ctx = {
  effect(fn) { const dispose = fn(); disposers.push(typeof dispose === 'function' ? dispose : () => {}); return () => {} },
  on() { return () => {} },
  inject(deps, cb) { return cb(this) },
  get() { return undefined },
  logger: { info() {}, warn() {}, error() {} },
  slots: {
    inject(slot, cb) { return cb() },
    register(declaration, component) {
      slotRegistrations.push({ declaration, component })
      if (declaration?.name === 'settings.section') registered = { declaration, component }
      return () => {}
    },
  },
  locale: {
    register(ns, dicts) { localeDicts[ns] = dicts },
    bind(ns) {
      return (key, vars) => {
        let text = localeDicts[ns]?.zh?.[key] ?? key
        if (vars) for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value))
        return text
      }
    },
  },
  remote,
}
const plugin = definition.factory((name) => {
  if (name === 'react') return React
  if (name === 'react-dom') return ReactDOM
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return dshPrimitives
  throw new Error(`unexpected module ${name}`)
})
plugin.apply(ctx)
const props = registered.declaration.inject()
const container = window.document.getElementById('root')
let root
let exitCode = 1

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}
const waitFor = async (predicate, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { if (predicate()) return true } catch { /* DOM changing */ }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  }
  try { return Boolean(predicate()) } catch { return false }
}
const text = () => container.textContent ?? ''
const buttonByText = (scope, label) => [...scope.querySelectorAll('button')].find((element) => element.textContent.trim() === label)
const click = async (element, label) => {
  check(element !== undefined && element !== null, `control exists: ${label}`)
  if (element === undefined || element === null) return false
  check(element.disabled !== true, `control enabled: ${label}`)
  if (element.disabled === true) return false
  await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
  await flush(4)
  return true
}
const setInput = async (element, value, label) => {
  check(element !== undefined && element !== null, `input exists: ${label}`)
  if (element === undefined || element === null) return
  await act(async () => {
    const prototype = element.tagName.toLowerCase() === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
    element.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await flush(3)
}
const setSelect = async (element, value, label) => {
  check(element !== undefined && element !== null, `select exists: ${label}`)
  if (element === undefined || element === null) return
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await flush(4)
}

const addTrigger = () => container.querySelector('[data-add-provider-trigger="true"]')
const addPanel = () => container.querySelector('[data-add-provider-panel="true"]')
const catalogSelect = () => addPanel()?.querySelector('[data-provider-preset="true"]') ?? null
const sectionRows = (labelText) => {
  const label = [...container.querySelectorAll('.ps-label')].find((element) => element.textContent === labelText)
  return label?.nextElementSibling ?? null
}
const agentSection = () => sectionRows('智能体')
const modelSection = () => sectionRows('模型')
const modelRow = (id) => modelSection()?.querySelector(`[data-provider-id="${id}"]`) ?? null
const logoMark = (scope, id) => scope?.querySelector(`.pu-providerMark[data-logo="${id}"]`) ?? null
const checkLogoSvg = (mark, label) => {
  check(mark !== null && mark !== undefined, `${label}: renders .pu-providerMark[data-logo]`)
  if (mark === null || mark === undefined) return
  const directSvg = [...mark.children].find((child) => child.tagName.toLowerCase() === 'svg') ?? null
  check(mark.children.length === 1 && directSvg !== null, `${label}: direct > svg child exists`, mark.outerHTML.slice(0, 160))
  check(directSvg !== null && directSvg.outerHTML.trim().startsWith('<svg'), `${label}: inline SVG markup rendered`, directSvg?.outerHTML?.slice(0, 120))
  check(mark.textContent.trim() === '', `${label}: no two-letter text fallback (textContent.trim() === '')`, JSON.stringify(mark.textContent))
}
const mainExternalRows = () => [...(agentSection()?.querySelectorAll('[data-external-agent-provider="true"]') ?? [])]
  .filter((row) => row.getAttribute('data-provider-id') !== 'grok-build' && row.getAttribute('data-provider-id') !== 'google-ai-plan')
const mainExternalIds = () => mainExternalRows().map((row) => row.getAttribute('data-provider-id'))
const mainRow = (id) => agentSection()?.querySelector(`[data-external-agent-provider="true"][data-provider-id="${id}"]`) ?? null
const grokRow = () => agentSection()?.querySelector('[data-external-agent-provider="true"][data-provider-id="grok-build"]') ?? null
const googleRow = () => agentSection()?.querySelector('[data-external-agent-provider="true"][data-provider-id="google-ai-plan"]') ?? null
const dialog = () => document.querySelector('.pa-dialog')
const dialogTitle = () => dialog()?.querySelector('.pa-dialogTitle')?.textContent ?? ''
const accountRow = (id) => dialog()?.querySelector(`[data-external-agent-account="${id}"]`) ?? null
const accountIds = () => [...(dialog()?.querySelectorAll('[data-external-agent-account]') ?? [])].map((row) => row.getAttribute('data-external-agent-account'))
const clientPanel = (scope, id) => scope?.querySelector(`[data-agent-client-panel="${id}"]`) ?? null
const clientAction = (scope, action) => scope?.querySelector(`[data-client-action="${action}"]`) ?? null
const agentClientPostsFor = (action, provider) => requests.filter((item) => item.method === 'POST' && item.url === AGENT_CLIENTS_ENDPOINT
  && item.body?.action === action && (provider === undefined || item.body?.provider === provider))
const lastAgentClientPost = (action, provider) => agentClientPostsFor(action, provider).at(-1)
const googleAccountPostsFor = (action, id) => requests.filter((item) => item.method === 'POST' && item.url === EXTERNAL_ENDPOINT
  && item.body?.provider === 'google-ai-plan'
  && item.body?.action === action && (id === undefined || item.body?.accountId === id || item.body?.id === id))
const lastGoogleAccountPost = (action, id) => googleAccountPostsFor(action, id).at(-1)
const expectedExternalCliText = (id) => {
  const provider = snapshotProviders().find((candidate) => candidate.id === id)
  if (provider === undefined) return undefined
  const resolved = provider.resolvedCommand || provider.command || ''
  if (provider.launchSource === 'custom') return provider.cliPresent === true ? `自定义：${resolved}` : `自定义路径不可用：${resolved || '空'}`
  if (provider.launchSource === 'npx') return provider.cliPresent === true ? `npx：${resolved}` : '未检测到 npx'
  if (provider.launchSource === 'binary' || provider.cliPresent === true) return `CLI：${resolved}`
  return `未检测到 CLI${resolved ? `（${resolved}）` : ''}`
}
const countTextOccurrences = (value, needle) => (value ?? '').split(needle).length - 1
const checkRemovedAgentUiCopy = (scope, label) => {
  if (scope === null || scope === undefined) {
    check(false, `${label}: scope exists for removed-copy check`)
    return
  }
  const source = scope.textContent ?? ''
  const hits = REMOVED_AGENT_UI_COPY.filter((copy) => source.includes(copy))
  check(hits.length === 0, `${label}: 不包含已删除的冗余标签/注释文案`, JSON.stringify(hits))
}
const checkAgentClientPanelShape = (panel, label) => {
  if (panel === null || panel === undefined) {
    check(false, `${label}: AgentClientPanel exists`)
    return
  }
  const legacyHits = LEGACY_CLIENT_CLASSES.filter((className) => panel.classList.contains(className) || panel.querySelector(`.${className}`) !== null)
  check(
    legacyHits.length === 0,
    `${label}: AgentClientPanel 内无旧嵌套类 ${LEGACY_CLIENT_CLASSES.join('/')}`,
    JSON.stringify(legacyHits),
  )
  const copyHits = REMOVED_AGENT_UI_COPY.filter((copy) => (panel.textContent ?? '').includes(copy))
  check(copyHits.length === 0, `${label}: AgentClientPanel 内无已删除的冗余文案`, JSON.stringify(copyHits))
}
const checkPanelOnlyWithoutFallback = (scope, providerId, label) => {
  const panel = clientPanel(scope, providerId)
  const fallbacks = [...(scope?.querySelectorAll('[data-external-agent-cli]') ?? [])]
  check(
    panel !== null && fallbacks.length === 0,
    `${label}: 仅渲染 AgentClientPanel，不重复渲染 [data-external-agent-cli]`,
    `panel=${panel !== null} fallbacks=${JSON.stringify(fallbacks.map((item) => item.textContent))}`,
  )
}

try {
  // =======================================================================
  // Initial render: main 「智能体」 section, Grok Build + Antigravity + 0 external rows
  // =======================================================================
  root = ReactDOMClient.createRoot(container)
  await act(async () => { root.render(React.createElement(registered.component, props)) })
  await flush(10)

  check(await waitFor(() => text().includes('提供商') && agentSection() !== null), 'settings page renders and 智能体 section exists')
  check(await waitFor(() => grokRow() !== null && grokRow().textContent.includes('1 个账号') && grokRow().textContent.includes('已启用'), 4000), '原有 Grok Build 行继续渲染（1 个账号 · 已启用）')
  check(await waitFor(() => googleRow() !== null && googleRow().textContent.includes('2 个账号') && googleRow().textContent.includes('已启用'), 4000), '原有 Antigravity（data-provider-id=google-ai-plan）行继续渲染（2 个账号 · 已启用）')
  check(grokRow()?.textContent.includes('Grok Build') && grokRow()?.textContent.includes('智能体'), 'Grok Build 行文案包含名称与「智能体」标签', grokRow()?.textContent)
  check(googleRow()?.textContent.includes('Antigravity') && googleRow()?.textContent.includes('智能体'), 'Antigravity 行展示新显示名 Antigravity 与「智能体」标签', googleRow()?.textContent)
  check(googleRow()?.textContent.includes('Google AI Plan') === false, 'Antigravity 行不再出现旧显示名 Google AI Plan', googleRow()?.textContent)
  check(googleRow()?.getAttribute('data-provider-id') === 'google-ai-plan', 'Antigravity 行保留内部 data-provider-id="google-ai-plan"')

  // Brand marks: configured model rows and built-in Agent rows use inline logos, not text fallbacks.
  check(await waitFor(() => modelRow('openai') !== null && modelRow('deepseek') !== null, 4000), '设置页模型区渲染已配置模型提供商行 openai / deepseek')
  const openaiRow = modelRow('openai')
  const deepseekRow = modelRow('deepseek')
  check(openaiRow !== null && openaiRow.textContent.includes('OpenAI API') && openaiRow.textContent.includes('已启用'), '模型行 openai 展示名称与已启用', openaiRow?.textContent)
  check(deepseekRow !== null && deepseekRow.textContent.includes('DeepSeek API') && deepseekRow.textContent.includes('已启用'), '模型行 deepseek 展示名称与已启用', deepseekRow?.textContent)
  checkLogoSvg(logoMark(openaiRow, 'openai'), '模型行 openai')
  checkLogoSvg(logoMark(deepseekRow, 'deepseek'), '模型行 deepseek')
  checkLogoSvg(logoMark(grokRow(), 'grok-build'), '设置页智能体区 Grok Build 行')
  checkLogoSvg(logoMark(googleRow(), 'google-ai-plan'), '设置页智能体区 Antigravity 行')
  check(grokRow()?.getAttribute('data-external-agent-provider') === 'true', 'Grok Build 行使用统一 data-external-agent-provider 渲染')
  check(googleRow()?.getAttribute('data-external-agent-provider') === 'true', 'Antigravity 行使用统一 data-external-agent-provider 渲染')
  check(await waitFor(() => countRequests('GET', EXTERNAL_ENDPOINT) >= 1, 3000), 'ExternalAgentProvidersList requested /api/provider-external-agents')
  await flush(6)
  check(mainExternalIds().length === 0, '未启用任何外部 Agent 时主列表没有 data-external-agent-provider 行', JSON.stringify(mainExternalIds()))
  check(container.querySelector('[data-external-agents-unavailable]') === null, '外部 Agent 列表未显示不可用提示')
  check(text().includes('智能体'), '主页面包含「智能体」分栏文本')
  check(countRequests('GET', CATALOG_ENDPOINT) === 0, '目录接口仅在打开添加对话框后请求')

  // =======================================================================
  // 1. AddProviderDialog catalog: 12 agent entries (2 built-in + 10 external), no Claude, no removed 4
  // =======================================================================
  await click(addTrigger(), '＋ 添加提供商')
  check(await waitFor(() => addPanel() !== null, 2000), 'AddProviderDialog opens')
  check(addTrigger() === null, '添加提供商按钮被对话框替换')
  check(await waitFor(() => catalogSelect()?.querySelector('option[value="github-copilot"]') !== undefined, 3000), '目录接口返回后 github-copilot 选项出现在 select 中')
  check(countRequests('GET', CATALOG_ENDPOINT) === 1, '打开一次添加对话框请求一次 /api/provider-agents-catalog')

  const select = catalogSelect()
  check(select?.getAttribute('data-provider-preset') === 'true', '目录选择器带 data-provider-preset 标记')
  const allOptions = [...(select?.querySelectorAll('option') ?? [])].filter((option) => option.value.length > 0)
  const optionValues = allOptions.map((option) => option.value)
  const optionIdOfText = (label) => allOptions.find((option) => option.textContent.trim() === label)?.value
  const agentGroup = select?.querySelector('optgroup[label="智能体"]') ?? null
  const agentOptions = [...(agentGroup?.querySelectorAll('option') ?? [])]
  const agentOptionIds = agentOptions.map((option) => option.value)
  check(agentGroup !== null, '目录中存在「智能体」optgroup')
  check(agentOptions.length === 12, '「智能体」分组恰好 12 个选项（grok-build + google-ai-plan + 10 外部 Agent）', `actual=${agentOptions.length}: ${JSON.stringify(agentOptionIds)}`)
  check(allOptions.length === catalogFixture.providers.length, '目录选项总数与 provider-catalog.json 条目数一致', `options=${allOptions.length} catalog=${catalogFixture.providers.length}`)
  for (const id of EXPECTED_EXTERNAL_IDS) {
    check(agentOptionIds.includes(id), `目录「智能体」分组包含 ${id}`)
  }
  check(agentOptionIds.includes('grok-build') && agentOptionIds.includes('google-ai-plan'), '目录「智能体」分组保留 grok-build 与 google-ai-plan')
  check(
    JSON.stringify([...agentOptionIds].sort()) === JSON.stringify(['grok-build', 'google-ai-plan', ...EXPECTED_EXTERNAL_IDS].sort()),
    '「智能体」分组选项集合恰为 2 个内置项 + 10 个外部 Agent',
    JSON.stringify(agentOptionIds),
  )
  check(optionIdOfText('Antigravity') === 'google-ai-plan', '目录中 google-ai-plan 的展示名称为 Antigravity', JSON.stringify(allOptions.map((option) => option.textContent)))
  check(optionIdOfText('CodeBuddy / WorkBuddy Code') === 'codebuddy', '目录中 codebuddy 的展示名称为 CodeBuddy / WorkBuddy Code', JSON.stringify(allOptions.map((option) => option.textContent)))
  for (const forbidden of FORBIDDEN_IDS) {
    check(!optionValues.includes(forbidden), `目录中不存在 value="${forbidden}" 的选项`)
  }
  for (const removed of REMOVED_AGENT_IDS) {
    check(!optionValues.includes(removed), `目录中不存在已移除的 value="${removed}" 选项`)
  }
  check(agentOptionIds.every((id) => !/^claude|claude|anthropic/.test(id)), '「智能体」分组没有任何 claude/anthropic 标识', JSON.stringify(agentOptionIds))
  check(!agentOptions.some((option) => /claude|anthropic/i.test(option.textContent ?? '')), '「智能体」分组选项文案不含 Claude/Anthropic', JSON.stringify(agentOptions.map((option) => option.textContent)))
  check(select?.value === '', '添加对话框初始未选中任何提供商')

  // =======================================================================
  // 1b. AddProviderDialog brand marks: google-ai-plan, all 10 external AddBoxes
  // (Grok Build's settings-page row mark is verified above; its AddProviderDialog
  // branch renders the managed account list, which has no ProviderMark.)
  // =======================================================================
  await setSelect(catalogSelect(), 'google-ai-plan', 'select google-ai-plan (icon)')
  check(await waitFor(() => logoMark(addPanel(), 'google-ai-plan') !== null, 2000), 'AddProviderDialog 选中 google-ai-plan 后渲染品牌 mark')
  checkLogoSvg(logoMark(addPanel(), 'google-ai-plan'), 'AddProviderDialog google-ai-plan')
  check(addPanel()?.textContent.includes('Antigravity') === true, 'AddProviderDialog google-ai-plan 显示 Antigravity')
  for (const id of EXPECTED_EXTERNAL_IDS) {
    await setSelect(catalogSelect(), id, `select ${id} (icon)`)
    const addBox = () => addPanel()?.querySelector(`[data-external-agent-add="${id}"]`) ?? null
    check(await waitFor(() => addBox() !== null && logoMark(addBox(), id) !== null, 2500), `AddProviderDialog ${id} 的 ExternalAgentAddBox 渲染 data-logo="${id}"`)
    checkLogoSvg(logoMark(addBox(), id), `ExternalAgentAddBox ${id}`)
  }

  // =======================================================================
  // 1c. Flat AddProviderDialog Agent branches: one .pah-agentSection, no .pah-oauthBox, no old copy
  // =======================================================================
  for (const id of ['grok-build', 'google-ai-plan', ...EXPECTED_EXTERNAL_IDS]) {
    await setSelect(catalogSelect(), id, `扁平结构检查选择 ${id}`)
    const branch = addPanel()?.querySelector('[data-provider-kind="agent"]') ?? null
    const branchCount = addPanel()?.querySelectorAll('.pah-agentSection').length ?? 0
    const oauthCount = addPanel()?.querySelectorAll('.pah-oauthBox').length ?? 0
    check(
      branch !== null && branch.classList.contains('pah-agentSection') && !branch.classList.contains('pah-oauthBox'),
      `AddProviderDialog ${id} 智能体分支使用 .pah-agentSection 而非 .pah-oauthBox`,
      branch?.className,
    )
    check(
      branchCount === 1 && oauthCount === 0,
      `AddProviderDialog ${id} 智能体分支仅有一层 .pah-agentSection 且无 .pah-oauthBox`,
      `agentSections=${branchCount} oauthBoxes=${oauthCount}`,
    )
    checkRemovedAgentUiCopy(branch, `AddProviderDialog ${id} 智能体分支`)
  }

  // =======================================================================
  // 2a. kiro (binary-only, no npxPackage) -> missing + KIRO_HOME
  // =======================================================================
  await setSelect(catalogSelect(), 'kiro', 'select kiro')
  const kiroBox = () => addPanel()?.querySelector('[data-external-agent-add="kiro"]') ?? null
  check(await waitFor(() => kiroBox()?.querySelector('[data-external-agent-cli="missing"]') !== null, 2500), 'kiro 卡片完成 CLI 检测并显示 missing 状态')
  let boxText = kiroBox()?.textContent ?? ''
  check(boxText.includes('Kiro CLI') && boxText.includes('智能体'), 'kiro 卡片展示名称与「智能体」标签')
  check(!boxText.includes('当前状态：未启用。') && !boxText.includes('已启用'), 'kiro 卡片以精简头部表示未启用，不渲染旧状态句', boxText)
  const kiroFallback = kiroBox()?.querySelector('p[data-external-agent-cli]') ?? null
  check(
    kiroFallback?.textContent === expectedExternalCliText('kiro') && kiroFallback?.textContent.startsWith('未检测到 CLI'),
    'kiro 卡片以 p[data-external-agent-cli] 展示精简缺失 CLI 文案（binary-only）',
    kiroFallback?.textContent,
  )
  check(!boxText.includes('请安装官方 CLI 或填写自定义命令路径'), 'kiro 卡片不渲染已删除的安装说明长文案', boxText)
  check(!boxText.includes('KIRO_HOME') && !boxText.includes('支持多账号隔离'), 'kiro 卡片不渲染 KIRO_HOME 隔离说明', boxText)
  check(kiroBox()?.querySelector('[data-external-agent-enable="kiro"]')?.textContent.trim() === '添加并启用', 'kiro 卡片提供「添加并启用」按钮')
  const kiroCommandInput = kiroBox()?.querySelector('[data-external-agent-command="true"]') ?? null
  check(kiroCommandInput?.getAttribute('aria-label') === '自定义命令路径' && kiroCommandInput?.getAttribute('placeholder') === '自定义命令路径（可选）', 'kiro 卡片提供带精简占位文案的自定义命令路径输入', kiroCommandInput?.outerHTML)

  // =======================================================================
  // 2b. devin -> missing CLI + XDG_DATA_HOME isolation info (no enable)
  // =======================================================================
  await setSelect(catalogSelect(), 'devin', 'select devin')
  const devinBox = () => addPanel()?.querySelector('[data-external-agent-add="devin"]') ?? null
  check(await waitFor(() => devinBox()?.querySelector('[data-external-agent-cli="missing"]') !== null, 2500), 'devin 卡片完成 CLI 检测并显示 missing 状态')
  boxText = devinBox()?.textContent ?? ''
  check(boxText.includes('Devin CLI') && boxText.includes('智能体') && !boxText.includes('Cognition 官方 Devin CLI'), 'devin 卡片展示名称与「智能体」标签，不渲染已删除的 Host 摘要', boxText)
  check(!boxText.includes('XDG_DATA_HOME') && !boxText.includes('支持多账号隔离'), 'devin 卡片不渲染 XDG_DATA_HOME 隔离说明', boxText)
  check(devinBox()?.querySelector('p[data-external-agent-cli="missing"]')?.textContent === expectedExternalCliText('devin'), 'devin 卡片以 p[data-external-agent-cli] 展示精简未检测到 CLI 文案', devinBox()?.querySelector('p[data-external-agent-cli]')?.textContent)

  // =======================================================================
  // 2c. codebuddy -> CodeBuddy / WorkBuddy Code + CODEBUDDY_CONFIG_DIR (UI inspect)
  // =======================================================================
  await setSelect(catalogSelect(), 'codebuddy', 'select codebuddy')
  const codebuddyBox = () => addPanel()?.querySelector('[data-external-agent-add="codebuddy"]') ?? null
  check(await waitFor(() => codebuddyBox()?.querySelector('[data-external-agent-cli="binary"]') !== null, 2500), 'codebuddy 卡片完成 CLI 检测并显示 binary 状态')
  boxText = codebuddyBox()?.textContent ?? ''
  check(boxText.includes('CodeBuddy / WorkBuddy Code') && boxText.includes('智能体'), 'codebuddy 卡片展示名称 CodeBuddy / WorkBuddy Code 与标签')
  check(!boxText.includes('当前状态：未启用。') && !boxText.includes('已启用'), 'codebuddy 卡片以精简头部表示未启用，不渲染旧状态句', boxText)
  const codebuddyFallback = codebuddyBox()?.querySelector('p[data-external-agent-cli]') ?? null
  check(codebuddyFallback?.textContent === `CLI：${expectedCodebuddyBinary}` && codebuddyFallback?.textContent === expectedExternalCliText('codebuddy'), 'codebuddy 卡片以 p[data-external-agent-cli] 展示精简 CLI：路径', codebuddyFallback?.textContent)
  check(!boxText.includes('WorkBuddy Code CLI 与 CodeBuddy 共用 codebuddy --acp 入口'), 'codebuddy 卡片不渲染已删除的摘要说明', boxText)
  check(!boxText.includes('CODEBUDDY_CONFIG_DIR') && !boxText.includes('支持多账号隔离'), 'codebuddy 卡片不渲染 CODEBUDDY_CONFIG_DIR 隔离说明', boxText)
  check(codebuddyBox()?.querySelector('[data-external-agent-command="true"]')?.value === '', 'codebuddy 自定义命令输入初始为空')
  check(codebuddyBox()?.querySelector('[data-external-agent-enable="codebuddy"]')?.textContent.trim() === '添加并启用', 'codebuddy 卡片提供「添加并启用」按钮')

  // =======================================================================
  // 2d. github-copilot -> binary CLI + COPILOT_HOME, custom path, enable
  // =======================================================================
  await setSelect(catalogSelect(), 'github-copilot', 'select github-copilot')
  const copilotBox = () => addPanel()?.querySelector('[data-external-agent-add="github-copilot"]') ?? null
  check(await waitFor(() => copilotBox()?.querySelector('[data-external-agent-cli="binary"]') !== null, 2500), 'github-copilot 卡片完成 CLI 检测并显示 binary 状态')
  boxText = copilotBox()?.textContent ?? ''
  check(boxText.includes('GitHub Copilot') && boxText.includes('智能体'), 'github-copilot 卡片展示名称与「智能体」标签')
  check(!boxText.includes('当前状态：未启用。') && !boxText.includes('已启用'), 'github-copilot 卡片以精简头部表示未启用，不渲染旧状态句', boxText)
  const copilotFallback = copilotBox()?.querySelector('p[data-external-agent-cli]') ?? null
  check(copilotFallback?.textContent === `CLI：${expectedCopilotBinary}` && copilotFallback?.textContent === expectedExternalCliText('github-copilot'), 'github-copilot 卡片以 p[data-external-agent-cli] 展示精简 CLI：路径', copilotFallback?.textContent)
  check(!boxText.includes('COPILOT_HOME') && !boxText.includes('支持多账号隔离'), 'github-copilot 卡片不渲染 COPILOT_HOME 隔离说明', boxText)
  check(!boxText.includes('GitHub 官方 Copilot CLI（GitHub Copilot 订阅认证'), 'github-copilot 卡片不渲染已删除的 Host 摘要', boxText)
  const copilotCommandInput = () => copilotBox()?.querySelector('[data-external-agent-command="true"]') ?? null
  check(copilotCommandInput()?.value === '' && copilotCommandInput()?.getAttribute('placeholder') === '自定义命令路径（可选）', 'github-copilot 自定义命令输入初始为空且占位文案精简', copilotCommandInput()?.outerHTML)
  await setInput(copilotCommandInput(), customCopilotPath, 'github-copilot custom command path')
  check(copilotCommandInput()?.value === customCopilotPath, 'github-copilot 自定义命令输入接受填写', copilotCommandInput()?.value)
  const copilotEnableButton = () => copilotBox()?.querySelector('[data-external-agent-enable="github-copilot"]') ?? null
  check(copilotEnableButton()?.textContent.trim() === '添加并启用', 'github-copilot 卡片按钮文案为「添加并启用」')

  const describeBeforeCopilot = describeCalls
  const getsBeforeCopilot = countRequests('GET', EXTERNAL_ENDPOINT)
  await click(copilotEnableButton(), 'github-copilot 添加并启用')
  check(await waitFor(() => addPanel() === null && mainRow('github-copilot') !== null, 4000), '启用 github-copilot 后对话框关闭且主列表出现 github-copilot 行')
  const enableCopilot = lastPost('enable', 'github-copilot')
  check(sameBody(enableCopilot, { action: 'enable', provider: 'github-copilot', command: customCopilotPath }), 'POST /api/provider-external-agents 发送 {action:"enable",provider:"github-copilot",command:自定义路径}', bodyDetail(enableCopilot))
  check(await waitFor(() => describeCalls > describeBeforeCopilot, 2500), '启用 github-copilot 触发主列表刷新（remote.settings.describe 调用增加）', `${describeBeforeCopilot} -> ${describeCalls}`)
  check(await waitFor(() => countRequests('GET', EXTERNAL_ENDPOINT) > getsBeforeCopilot, 2500), '启用 github-copilot 触发外部 Agent 列表刷新（GET /api/provider-external-agents 增加）', `${getsBeforeCopilot} -> ${countRequests('GET', EXTERNAL_ENDPOINT)}`)
  check(container.querySelector('.pa-savedNotice')?.textContent.includes('GitHub Copilot 已添加到智能体列表。') === true, '主页面公告 GitHub Copilot 已添加')
  check(JSON.stringify(mainExternalIds()) === JSON.stringify(['github-copilot']), '主列表此时只渲染已启用的 github-copilot 行', JSON.stringify(mainExternalIds()))
  let rowText = mainRow('github-copilot')?.textContent ?? ''
  check(rowText.includes('GitHub Copilot') && rowText.includes('智能体') && rowText.includes('已启用') && rowText.includes('1 个账号'), '主列表 github-copilot 行展示名称/智能体/已启用/1 个账号', rowText)
  check(mainRow('github-copilot')?.querySelector('[data-external-agent-manage="github-copilot"]')?.textContent.trim() === '管理账号', 'github-copilot 行提供「管理账号」按钮')
  checkLogoSvg(logoMark(mainRow('github-copilot'), 'github-copilot'), 'ExternalAgentProvidersList 已启用 github-copilot 行')
  check(mainRow('codebuddy') === null && mainRow('kiro') === null && mainRow('devin') === null, '未启用的 codebuddy / kiro / devin 不污染主列表')
  check(REMOVED_AGENT_IDS.every((id) => mainRow(id) === null), '已移除的 codex / gemini-cli / cursor / qwen-code 不出现在主列表')
  check(FORBIDDEN_IDS.every((id) => mainRow(id) === null), 'Claude 别名不出现在主列表')

  // =======================================================================
  // 2e. Reopen dialog, select codebuddy, enable with auto CLI
  // =======================================================================
  await click(addTrigger(), '＋ 添加提供商（再次）')
  check(await waitFor(() => addPanel() !== null && catalogSelect() !== null, 2000), '再次打开 AddProviderDialog')
  check(await waitFor(() => catalogSelect()?.querySelector('option[value="codebuddy"]') !== undefined, 3000), '目录再次加载完成')
  check(countRequests('GET', CATALOG_ENDPOINT) === 2, '第二次打开添加对话框再次请求目录（共 2 次）')
  await setSelect(catalogSelect(), 'codebuddy', 'select codebuddy (second dialog)')
  const codebuddyBox2 = () => addPanel()?.querySelector('[data-external-agent-add="codebuddy"]') ?? null
  check(await waitFor(() => codebuddyBox2()?.querySelector('[data-external-agent-cli="binary"]') !== null, 2500), '第二次打开后 codebuddy 卡片显示 binary 状态')
  check(
    codebuddyBox2()?.textContent.includes('CodeBuddy / WorkBuddy Code')
      && codebuddyBox2()?.querySelector('p[data-external-agent-cli]')?.textContent === `CLI：${expectedCodebuddyBinary}`
      && !codebuddyBox2()?.textContent.includes('CODEBUDDY_CONFIG_DIR'),
    '第二次打开后 codebuddy 名称与精简 CLI 文案保留，不出现 CODEBUDDY_CONFIG_DIR',
    codebuddyBox2()?.textContent,
  )
  check(codebuddyBox2()?.querySelector('[data-external-agent-command="true"]')?.value === '', 'codebuddy 未填写自定义路径时输入为空')
  check(codebuddyBox2()?.querySelector('[data-external-agent-enable="codebuddy"]')?.textContent.trim() === '添加并启用', 'codebuddy 卡片提供「添加并启用」按钮')
  const describeBeforeCodebuddy = describeCalls
  const getsBeforeCodebuddy = countRequests('GET', EXTERNAL_ENDPOINT)
  await click(codebuddyBox2()?.querySelector('[data-external-agent-enable="codebuddy"]') ?? null, 'codebuddy 添加并启用')
  check(await waitFor(() => addPanel() === null && mainRow('codebuddy') !== null, 4000), '启用 codebuddy 后对话框关闭且主列表出现 codebuddy 行')
  const enableCodebuddy = lastPost('enable', 'codebuddy')
  check(sameBody(enableCodebuddy, { action: 'enable', provider: 'codebuddy', command: '' }), 'POST 发送 {action:"enable",provider:"codebuddy",command:""}', bodyDetail(enableCodebuddy))
  check(await waitFor(() => describeCalls > describeBeforeCodebuddy, 2500), '启用 codebuddy 触发主列表刷新')
  check(await waitFor(() => countRequests('GET', EXTERNAL_ENDPOINT) > getsBeforeCodebuddy, 2500), '启用 codebuddy 触发外部 Agent 列表刷新')
  check(container.querySelector('.pa-savedNotice')?.textContent.includes('CodeBuddy / WorkBuddy Code 已添加到智能体列表。') === true, '主页面公告 CodeBuddy / WorkBuddy Code 已添加')
  check(JSON.stringify(mainExternalIds()) === JSON.stringify(['github-copilot', 'codebuddy']), '主列表仅渲染 2 个已启用外部 Agent 行（按注册表顺序）', JSON.stringify(mainExternalIds()))
  const codebuddyRowText = mainRow('codebuddy')?.textContent ?? ''
  check(codebuddyRowText.includes('CodeBuddy / WorkBuddy Code') && codebuddyRowText.includes('智能体') && codebuddyRowText.includes('已启用') && codebuddyRowText.includes('0 个账号'), '主列表 codebuddy 行在无本机登录时展示完整名称/已启用/0 个账号（不强制创建默认账号）', codebuddyRowText)
  checkLogoSvg(logoMark(mainRow('codebuddy'), 'codebuddy'), 'ExternalAgentProvidersList 已启用 codebuddy 行')
  checkLogoSvg(logoMark(mainRow('github-copilot'), 'github-copilot'), 'ExternalAgentProvidersList 双启用时 github-copilot 行')
  rowText = mainRow('github-copilot')?.textContent ?? ''
  check(rowText.includes('GitHub Copilot') && rowText.includes('已启用'), '启用第二个提供商后 github-copilot 行仍保留')
  check(mainRow('kiro') === null && mainRow('devin') === null && mainRow('auggie') === null, '其余未启用外部 Agent 仍未出现在主列表')
  check(grokRow() !== null && googleRow() !== null, '启用外部 Agent 后原有 Grok Build 与 Antigravity 行仍存在')
  check(googleRow()?.textContent.includes('Antigravity') === true && googleRow()?.textContent.includes('已启用') === true, 'Antigravity 行展示新名称与已启用')
  check(agentSection().contains(mainRow('github-copilot')) && agentSection().contains(mainRow('codebuddy')) && agentSection().contains(grokRow()) && agentSection().contains(googleRow()), '原有 Grok Build / Antigravity 与外部 Agent 行同处「智能体」分栏')

  // =======================================================================
  // 3. Account management dialog for github-copilot (only device-code provider)
  // =======================================================================
  await click(mainRow('github-copilot')?.querySelector('[data-external-agent-manage="github-copilot"]') ?? null, 'github-copilot 管理账号')
  check(await waitFor(() => dialog() !== null && dialogTitle() === 'GitHub Copilot 账号', 3000), 'github-copilot 账号管理弹窗打开（portaled 到 document.body）')
  check(dialogTitle() === 'GitHub Copilot 账号', '弹窗标题为「GitHub Copilot 账号」')
  const copilotToggleCommand = () => dialog()?.querySelector('button.ps-textBtn[data-external-agent-toggle-command="true"]') ?? null
  const copilotAddButton = () => dialog()?.querySelector('button.ps-add[data-external-agent-add-account="true"]') ?? null
  check(dialog()?.querySelector('[data-external-agent-command="true"]') === null, '弹窗初始不展开自定义命令输入框')
  check(dialog()?.querySelector('[data-external-agent-account-label="true"]') === null, '弹窗初始无账号备注输入框')
  check(dialog()?.querySelector('[data-external-agent-add-account-submit="true"]') === null, '弹窗初始无旧的内联添加账号提交按钮')
  check(
    copilotToggleCommand() !== null && copilotToggleCommand()?.classList.contains('ps-textBtn') === true && copilotToggleCommand()?.textContent.trim() === '修改路径',
    '已设自定义路径时操作栏 toggle 文案为「修改路径」',
    copilotToggleCommand()?.outerHTML,
  )
  check(
    copilotAddButton() !== null && copilotAddButton()?.classList.contains('ps-add') === true && copilotAddButton()?.textContent.trim() === '添加账号',
    '操作栏提供单一 ps-add「添加账号」按钮',
    copilotAddButton()?.outerHTML,
  )
  check(dialog()?.querySelector('[data-agent-client-panel]') === null, '404 时 github-copilot 账号弹窗不渲染 AgentClientPanel')
  const dialogFallback404 = dialog()?.querySelector('p[data-external-agent-cli]') ?? null
  check(
    dialogFallback404?.textContent === `自定义：${customCopilotPath}` && dialogFallback404?.textContent === expectedExternalCliText('github-copilot'),
    '404 时 ExternalAgentAccountsDialog 以 p[data-external-agent-cli] 展示精简自定义 CLI 文案',
    dialogFallback404?.textContent,
  )
  check(!(dialog()?.textContent ?? '').includes('多账号隔离环境变量：COPILOT_HOME'), '弹窗不渲染 COPILOT_HOME 隔离环境变量说明')
  check(!(dialog()?.textContent ?? '').includes('GitHub 官方 Copilot CLI（GitHub Copilot 订阅认证'), '弹窗不渲染已删除的 Host 提供商摘要')
  checkRemovedAgentUiCopy(dialog(), 'github-copilot 账号弹窗')
  check(JSON.stringify(accountIds()) === JSON.stringify(['host']), '存在本机登录时初始自动同步 1 条 host 账号行', JSON.stringify(accountIds()))
  check(accountRow('host')?.querySelector('.ps-accountName')?.textContent === 'octocat', 'host 行名称为本机登录用户名 octocat')
  check(['当前', '已登录'].every((tag) => [...(accountRow('host')?.querySelectorAll('.ps-tag') ?? [])].some((element) => element.textContent === tag)) && ![...(accountRow('host')?.querySelectorAll('.ps-tag') ?? [])].some((element) => element.textContent === '系统'), 'host 行展示「当前」「已登录」标签，不再展示「系统」标签')
  check(accountRow('host')?.querySelector('[data-external-agent-route="host"]')?.textContent === 'acp-github-copilot', 'host 活动账号路由为 acp-github-copilot')
  check(accountRow('host')?.querySelector('[data-external-agent-action="activate"]') === null, '当前活动账号不显示「设为当前」')
  check(accountRow('host')?.querySelector('[data-external-agent-action="remove-account"]') !== null, '同步的 host 账号也显示「移除」按钮（与 Antigravity 一致）')
  check(accountRow('host')?.querySelector('[data-external-agent-action="login"]')?.textContent.trim() === '重新登录', '已登录账号行提供「重新登录」按钮')
  check(accountRow('host')?.querySelector('[data-external-agent-action="rename"]') !== null && accountRow('host')?.querySelector('[data-external-agent-action="test"]') !== null, 'host 行提供重命名与测试连接按钮')
  check(dialog()?.querySelector('[data-external-agent-add-account="true"]') !== null, '支持隔离账号时显示添加账号按钮')
  check(!(dialog()?.textContent ?? '').includes('新账号会创建独立的') && !(dialog()?.textContent ?? '').includes('支持多账号隔离'), '添加账号区域不渲染已删除的隔离目录说明')

  // --- 3a. set-command ---------------------------------------------------
  const dialogCommandInput = () => dialog()?.querySelector('[data-external-agent-command="true"]') ?? null
  await click(copilotToggleCommand(), '展开自定义命令路径编辑')
  check(await waitFor(() => dialogCommandInput() !== null, 2000), '点击 toggle 后展开自定义命令输入框')
  check(dialogCommandInput()?.value === customCopilotPath, '展开后命令输入框显示启用时保存的自定义路径', dialogCommandInput()?.value)
  check(dialogCommandInput()?.getAttribute('placeholder') === '自定义命令路径（留空恢复自动检测）', '展开后命令输入使用新占位文案', dialogCommandInput()?.getAttribute('placeholder'))
  check(dialog()?.querySelector('[data-external-agent-save-command="true"]')?.textContent.trim() === '保存', '展开后提供「保存」按钮')
  check(dialog()?.querySelector('[data-external-agent-cancel-command="true"]')?.textContent.trim() === '取消', '展开后提供「取消」按钮')
  await setInput(dialogCommandInput(), updatedCopilotPath, '弹窗自定义命令路径（取消路径）')
  check(dialogCommandInput()?.value === updatedCopilotPath, '弹窗命令输入框接受新路径')
  const setCommandPostsBeforeCancel = postsFor('set-command', 'github-copilot').length
  await click(dialog()?.querySelector('[data-external-agent-cancel-command="true"]') ?? null, '取消编辑自定义命令')
  check(await waitFor(() => dialogCommandInput() === null, 2000), '点击取消收起编辑行')
  check(postsFor('set-command', 'github-copilot').length === setCommandPostsBeforeCancel, '取消编辑不发送 set-command')
  check(copilotToggleCommand()?.textContent.trim() === '修改路径', '取消编辑后 toggle 文案保持「修改路径」')
  await click(copilotToggleCommand(), '再次展开自定义命令路径编辑')
  check(await waitFor(() => dialogCommandInput() !== null, 2000), '再次展开自定义命令输入框')
  check(dialogCommandInput()?.value === customCopilotPath, '取消重开后命令输入框仍为原保存路径', dialogCommandInput()?.value)
  await setInput(dialogCommandInput(), updatedCopilotPath, '弹窗自定义命令路径')
  check(dialogCommandInput()?.value === updatedCopilotPath, '弹窗命令输入框更新为新路径')
  await click(dialog()?.querySelector('[data-external-agent-save-command="true"]') ?? null, '保存路径')
  check(await waitFor(() => lastPost('set-command', 'github-copilot') !== undefined && dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent.includes(updatedCopilotPath) === true, 3000), '保存自定义路径返回成功公告')
  let post = lastPost('set-command', 'github-copilot')
  check(sameBody(post, { action: 'set-command', provider: 'github-copilot', command: updatedCopilotPath }), 'POST 发送 {action:"set-command",provider:"github-copilot",command:新路径}', bodyDetail(post))
  check(dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent === `已保存自定义命令路径：${updatedCopilotPath}`, '成功公告文本为已保存自定义命令路径', dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent)
  const updatedDialogFallback = dialog()?.querySelector('p[data-external-agent-cli]') ?? null
  check(updatedDialogFallback?.textContent === `自定义：${updatedCopilotPath}` && dialog()?.querySelector('[data-agent-client-panel]') === null, '保存后 404 fallback 以精简文案更新为新自定义命令', updatedDialogFallback?.textContent)
  check(await waitFor(() => dialogCommandInput() === null, 2000), '保存成功后编辑行自动收起')
  check(copilotToggleCommand()?.textContent.trim() === '修改路径', '保存成功后 toggle 文案为「修改路径」')
  check(serverStore.providers['github-copilot'].command === updatedCopilotPath, 'Host store github-copilot.command 已持久化为新路径')

  // --- 3b. add-account opens login popup first (zero placeholder on cancel, commits on authenticated) ---
  const loginModal = (id) => document.querySelector(`[data-external-agent-login-modal="${id}"]`)
  check(dialog()?.querySelector('[data-external-agent-account-label="true"]') === null, '单方式 github-copilot 账号弹窗没有账号备注输入框')
  const openBeforeGhAdd = windowOpenCalls.length
  const closeBeforeGhAdd = windowPopupCloseCount
  const focusBeforeGhAdd = windowFocusCount
  await click(copilotAddButton(), '添加账号（弹出登录）')
  check(await waitFor(() => loginModal('github-copilot')?.querySelector('[data-external-agent-device-code="true"]')?.textContent === 'ABCD-1234', 3000), '点击添加账号弹出登录窗并展示设备码 ABCD-1234')
  check(postsFor('add-account', 'github-copilot').length === 0, '添加账号前置弹出登录，不先发送 add-account 占位请求')
  post = lastPost('login-flow-start', 'github-copilot')
  check(sameBody(post, { action: 'login-flow-start', provider: 'github-copilot' }), '单方式 provider 直接 POST {action:"login-flow-start",provider:"github-copilot"}（无 label）', bodyDetail(post))
  check(loginModal('github-copilot')?.querySelector('[data-external-agent-new-label="true"]') === null, '单方式 github-copilot 直接进入登录态，不展示 choose 备注输入框')
  check(loginModal('github-copilot')?.querySelector('[data-external-agent-auth-url="true"]')?.getAttribute('href') === 'https://github.com/login/device', '登录弹窗展示可点击的 GitHub 设备登录链接')
  check(windowOpenCalls.length === openBeforeGhAdd + 1 && windowOpenCalls.at(-1) === 'https://github.com/login/device', 'CLI 不自开浏览器时弹窗自动调用 window.open 打开登录页')
  check(JSON.stringify(accountIds()) === JSON.stringify(['host']), '登录完成前不会创建未登录空账号占位符', JSON.stringify(accountIds()))
  // Cancel mid-login -> closes popup, sends login-flow-cancel, leaves 0 placeholder accounts.
  await click(loginModal('github-copilot')?.querySelector('[data-external-agent-login-cancel="true"]') ?? null, '取消 github-copilot 登录弹窗')
  check(await waitFor(() => loginModal('github-copilot') === null && loginFlowCancelCalls === 1, 3000), '取消登录关闭登录弹窗并发送 login-flow-cancel')
  check(windowPopupCloseCount === closeBeforeGhAdd + 1, '取消登录关闭已打开的浏览器弹窗')
  check(JSON.stringify(accountIds()) === JSON.stringify(['host']), '取消登录后账号列表仍只有 host，无占位账号', JSON.stringify(accountIds()))

  // Start again and let login-flow-status complete authentication and commit the work account.
  await click(copilotAddButton(), '再次点击添加账号完成登录')
  check(await waitFor(() => loginModal('github-copilot') === null && accountRow('work') !== null, 5000), '登录轮询完成后自动关闭登录弹窗并添加 work 账号行')
  check(windowPopupCloseCount >= closeBeforeGhAdd + 2 && windowFocusCount > focusBeforeGhAdd, '登录完成后自动关闭授权弹窗并调用 window.focus() 跳回应用')
  check(dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent === '已完成登录并添加账号「Work」。', '添加账号成功公告文本正确', dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent)
  check(dialog()?.querySelector('[data-external-agent-account-label="true"]') === null && dialog()?.querySelector('[data-external-agent-add-account="true"]') !== null, '登录并添加账号后账号弹窗仍保持无备注输入框且添加按钮可用')
  check(JSON.stringify(accountIds()) === JSON.stringify(['host', 'work']), '账号列表为 host + work', JSON.stringify(accountIds()))
  check(accountRow('work')?.querySelector('.ps-accountName')?.textContent === 'Work', 'work 行名称为 Work')
  check(accountRow('work')?.querySelector('[data-external-agent-route="work"]') === null, '非活动 work 账号不展示二级路由（仅当前活动账号投影单一路由）')
  check([...(accountRow('work')?.querySelectorAll('.ps-tag') ?? [])].some((element) => element.textContent === '已登录') && ![...(accountRow('work')?.querySelectorAll('.ps-tag') ?? [])].some((element) => element.textContent === '当前' || element.textContent === '系统'), 'work 行展示「已登录」且不带「当前」「系统」标签')
  const workRowParagraphs = [...(accountRow('work')?.querySelectorAll('p') ?? [])].map((element) => element.textContent)
  check(
    workRowParagraphs.includes(workHome) && !(accountRow('work')?.textContent ?? '').includes('隔离目录：'),
    'work 行直接展示隔离目录路径 a.home，不带「隔离目录：」前缀',
    JSON.stringify(workRowParagraphs),
  )
  check(existsSync(workHome), 'Host 已在临时 DSH_HOME 下创建隔离账号目录')
  check(accountRow('work')?.querySelector('[data-external-agent-action="activate"]') !== null, '非活动 work 行显示「设为当前」')
  check(accountRow('work')?.querySelector('[data-external-agent-action="remove-account"]') !== null, '隔离 work 行显示「移除」')
  check(accountRow('work')?.querySelector('[data-external-agent-action="login"]')?.textContent.trim() === '重新登录', '已登录 work 行提供「重新登录」按钮')

  // --- 3c. activate ------------------------------------------------------
  await click(accountRow('work')?.querySelector('[data-external-agent-action="activate"]') ?? null, 'work 设为当前')
  check(await waitFor(() => lastPost('activate', 'github-copilot') !== undefined && accountRow('work')?.querySelector('[data-external-agent-route="work"]')?.textContent === 'acp-github-copilot', 3000), '切换活动账号后 work 路由变为 acp-github-copilot')
  post = lastPost('activate', 'github-copilot')
  check(sameBody(post, { action: 'activate', provider: 'github-copilot', accountId: 'work' }), 'POST 发送 {action:"activate",provider:"github-copilot",accountId:"work"}', bodyDetail(post))
  check(dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent === '已将「Work」设为当前账号。', '切换账号成功公告文本正确', dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent)
  check(accountRow('work')?.querySelector('[data-external-agent-route="work"]')?.textContent === 'acp-github-copilot' && accountRow('host')?.querySelector('[data-external-agent-route="host"]') === null, 'work 接管活动路由 acp-github-copilot，非活动 host 不展示路由')
  check([...(accountRow('work')?.querySelectorAll('.ps-tag') ?? [])].some((element) => element.textContent === '当前') && ![...(accountRow('host')?.querySelectorAll('.ps-tag') ?? [])].some((element) => element.textContent === '当前'), '「当前」标签从 host 移到 work')
  check(accountRow('work')?.querySelector('[data-external-agent-action="activate"]') === null && accountRow('host')?.querySelector('[data-external-agent-action="activate"]') !== null, '「设为当前」按钮从 work 移到 host')

  // --- 3d. rename --------------------------------------------------------
  await click(accountRow('work')?.querySelector('[data-external-agent-action="rename"]') ?? null, 'work 重命名')
  const renameInput = () => accountRow('work')?.querySelector('input[aria-label="账号名称"]') ?? null
  check(renameInput() !== null && renameInput().value === 'Work', '重命名输入框预填 rawLabel=Work', renameInput()?.value)
  await setInput(renameInput(), '', '重命名输入框（空）')
  check(buttonByText(accountRow('work'), '保存')?.disabled === true, '账号名称为空时「保存」按钮禁用')
  await setInput(renameInput(), 'Work Primary', '重命名输入框（Work Primary）')
  check(buttonByText(accountRow('work'), '保存')?.disabled === false, '账号名称非空时「保存」按钮可用')
  await click(buttonByText(accountRow('work'), '保存') ?? null, '保存账号重命名')
  check(await waitFor(() => lastPost('rename', 'github-copilot') !== undefined && accountRow('work')?.querySelector('.ps-accountName')?.textContent === 'Work Primary' && renameInput() === null, 3000), '保存重命名后行名称更新为 Work Primary 且输入框关闭')
  post = lastPost('rename', 'github-copilot')
  check(sameBody(post, { action: 'rename', provider: 'github-copilot', accountId: 'work', label: 'Work Primary' }), 'POST 发送 {action:"rename",provider:"github-copilot",accountId:"work",label:"Work Primary"}', bodyDetail(post))
  check(dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent === '账号已重命名为「Work Primary」。', '重命名成功公告文本正确', dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent)
  check(accountRow('work')?.querySelector('[data-external-agent-route="work"]')?.textContent === 'acp-github-copilot', '重命名不改变活动路由 acp-github-copilot')

  // --- 3e. test connection (success) ------------------------------------
  const workTestButton = () => accountRow('work')?.querySelector('[data-external-agent-action="test"]') ?? null
  await click(workTestButton(), 'work 测试连接')
  const runningResult = accountRow('work')?.querySelector('[data-external-agent-test-result="running"]') ?? null
  check(runningResult !== null && runningResult.textContent === '正在执行 ACP initialize 握手…', '测试请求在途时显示 running 状态', runningResult?.textContent)
  check(workTestButton()?.textContent.trim() === '测试中…', '测试请求在途时按钮文案为「测试中…」', workTestButton()?.textContent)
  check(await waitFor(() => accountRow('work')?.querySelector('[data-external-agent-test-result="ok"]') !== null, 3000), '测试连接返回 ok 结果')
  const okResult = accountRow('work')?.querySelector('[data-external-agent-test-result="ok"]') ?? null
  const expectedOkText = `握手成功：MockCopilotACP（版本 1.2.3） · 42 ms，命令 ${updatedCopilotPath}`
  check(okResult?.textContent === expectedOkText, '测试结果展示 agentName=MockCopilotACP、agentVersion=1.2.3、elapsedMs=42 与命令', okResult?.textContent)
  check(okResult?.textContent.includes('MockCopilotACP') && okResult?.textContent.includes('1.2.3') && okResult?.textContent.includes('42 ms'), '测试结果文本分别包含 agentName / agentVersion / elapsedMs')
  check(okResult?.getAttribute('role') === 'status' && okResult?.className.includes('pa-hint'), '测试成功结果以 role=status 的提示渲染', okResult?.outerHTML)
  post = lastPost('test', 'github-copilot')
  check(sameBody(post, { action: 'test', provider: 'github-copilot', accountId: 'work' }), 'POST 发送 {action:"test",provider:"github-copilot",accountId:"work"}', bodyDetail(post))
  check(workTestButton()?.textContent.trim() === '测试连接' && workTestButton()?.disabled === false, '测试完成后 work 行按钮恢复为「测试连接」')
  check(accountRow('work')?.querySelector('[data-external-agent-test-result="running"]') === null, '测试完成后 running 状态被替换')

  // --- 3f. test connection failure display ------------------------------
  testShouldFail = true
  await click(accountRow('host')?.querySelector('[data-external-agent-action="test"]') ?? null, 'host 测试连接（失败路径）')
  check(await waitFor(() => accountRow('host')?.querySelector('[data-external-agent-test-result="error"]') !== null, 3000), '失败握手返回 error 结果')
  testShouldFail = false
  const errorResult = accountRow('host')?.querySelector('[data-external-agent-test-result="error"]') ?? null
  check(errorResult?.textContent === '握手失败：进程在握手前退出（exit 7）', '握手失败时展示 Host 返回的退出码错误', errorResult?.textContent)
  check(errorResult?.getAttribute('role') === 'alert' && errorResult?.className.includes('pa-error'), '失败结果以 role=alert 的错误样式渲染', errorResult?.outerHTML)
  post = lastPost('test', 'github-copilot')
  check(sameBody(post, { action: 'test', provider: 'github-copilot', accountId: 'host' }), '失败路径也发送 {action:"test",provider:"github-copilot",accountId:"host"}', bodyDetail(post))

  // --- 3g. re-login existing account via login popup: login-flow-start -> login-flow-status -> return hook ---
  const workLoginButton = () => accountRow('work')?.querySelector('[data-external-agent-action="login"]') ?? null
  check(workLoginButton()?.textContent.trim() === '重新登录' && workLoginButton()?.disabled === false, '已有账号的重新登录按钮初始可用')
  const flowStartBefore = loginFlowStartCalls
  const flowStatusBefore = loginFlowStatusCalls
  const focusBeforeRelogin = windowFocusCount
  await click(workLoginButton(), 'work 重新登录')
  check(await waitFor(() => loginFlowStartCalls === flowStartBefore + 1 && loginModal('github-copilot')?.querySelector('[data-external-agent-device-code="true"]')?.textContent === 'ABCD-1234', 2000), '重新登录打开登录弹窗并展示设备码')
  post = lastPost('login-flow-start', 'github-copilot')
  check(sameBody(post, { action: 'login-flow-start', provider: 'github-copilot', accountId: 'work', label: 'Work Primary' }), '重新登录 POST 发送 {action:"login-flow-start",provider:"github-copilot",accountId:"work",label:"Work Primary"}', bodyDetail(post))
  check(await waitFor(() => loginModal('github-copilot') === null && dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent === '账号「Work Primary」已完成官方登录。', 4500), '重新登录轮询完成后关闭登录弹窗并显示成功公告', dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent)
  check(windowFocusCount > focusBeforeRelogin, '重新登录完成后调用 window.focus() 跳回应用')
  const flowStatusAfterRelogin = loginFlowStatusCalls
  check(flowStatusAfterRelogin >= flowStatusBefore + 2, 'login-flow-status 轮询至少 2 次（waiting -> authenticated）', `calls=${flowStatusAfterRelogin - flowStatusBefore}`)
  await act(async () => { await sleep(850) })
  check(loginFlowStatusCalls === flowStatusAfterRelogin, '认证完成后轮询停止，等待 850ms 无多余 login-flow-status', `calls=${loginFlowStatusCalls - flowStatusAfterRelogin}`)
  check(workLoginButton()?.textContent.trim() === '重新登录' && workLoginButton()?.disabled === false, '认证完成后重新登录按钮恢复可用')

  // --- 3h. remove-account (isolated + synced host) ------------------------
  await click(accountRow('work')?.querySelector('[data-external-agent-action="remove-account"]') ?? null, '移除 work 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="work"]') !== null, 2000), '移除当前活动账号 work 时弹出确认条')
  await click(dialog()?.querySelector('[data-confirm-remove-submit="work"]') ?? null, '确认移除 work 账号')
  check(await waitFor(() => lastPost('remove-account', 'github-copilot') !== undefined && accountRow('work') === null && JSON.stringify(accountIds()) === JSON.stringify(['host']), 3000), '移除隔离账号后 work 行消失，只剩 host')
  post = lastPost('remove-account', 'github-copilot')
  check(sameBody(post, { action: 'remove-account', provider: 'github-copilot', accountId: 'work' }), 'POST 发送 {action:"remove-account",provider:"github-copilot",accountId:"work"}', bodyDetail(post))
  check(dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent === '已移除账号「Work Primary」。', '移除账号成功公告文本正确', dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent)
  check(accountRow('host')?.querySelector('[data-external-agent-route="host"]')?.textContent === 'acp-github-copilot', '移除活动账号后 host 恢复为 acp-github-copilot')
  check([...(accountRow('host')?.querySelectorAll('.ps-tag') ?? [])].some((element) => element.textContent === '当前'), '移除活动账号后「当前」标签回到 host')
  check(accountRow('host')?.querySelector('[data-external-agent-action="activate"]') === null, 'host 重新成为活动账号后不显示「设为当前」')
  check(accountRow('work') === null, 'work 行及其登录状态已移除')
  check(!existsSync(workHome), 'Host 已删除隔离账号目录', workHome)
  check(loginFlowStatusCalls === flowStatusAfterRelogin, '移除账号后没有重新启动登录轮询', `calls=${loginFlowStatusCalls - flowStatusAfterRelogin}`)

  // Removing synced host account hides it in DSH without deleting host config.json and renders「暂无账号」.
  await click(accountRow('host')?.querySelector('[data-external-agent-action="remove-account"]') ?? null, '移除 host 同步账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="host"]') !== null, 2000), '移除最后一个 host 账号时弹出确认条')
  await click(dialog()?.querySelector('[data-confirm-remove-submit="host"]') ?? null, '确认移除 host 同步账号')
  check(await waitFor(() => accountRow('host') === null && accountIds().length === 0, 3000), '移除同步的 host 账号后列表清空')
  check((dialog()?.textContent ?? '').includes('暂无账号'), '账号列表为空时渲染「暂无账号」')
  check(serverStore.providers['github-copilot']?.dismissedHost === true, '移除 host 账号后 Host store 记录 dismissedHost=true')
  check(existsSync(copilotHostConfig), '移除 host 账号不删除本机 CLI 配置文件', copilotHostConfig)

  // --- 3i. remove-provider ------------------------------------------------
  const getsBeforeRemoveProvider = countRequests('GET', EXTERNAL_ENDPOINT)
  await click(dialog()?.querySelector('[data-external-agent-remove-provider="github-copilot"]') ?? null, '移除 github-copilot 提供商')
  check(await waitFor(() => dialog() === null && lastPost('remove-provider', 'github-copilot') !== undefined, 3000), '移除提供商后账号弹窗关闭')
  post = lastPost('remove-provider', 'github-copilot')
  check(sameBody(post, { action: 'remove-provider', provider: 'github-copilot' }), 'POST 发送 {action:"remove-provider",provider:"github-copilot"}', bodyDetail(post))
  check(await waitFor(() => mainRow('github-copilot') === null && countRequests('GET', EXTERNAL_ENDPOINT) > getsBeforeRemoveProvider, 3500), '移除提供商后主列表刷新并删除 github-copilot 行')
  check(mainRow('github-copilot') === null && JSON.stringify(mainExternalIds()) === JSON.stringify(['codebuddy']), '主列表只移除 github-copilot，保留已启用的 codebuddy', JSON.stringify(mainExternalIds()))
  check(JSON.stringify(Object.keys(serverStore.providers)) === JSON.stringify(['codebuddy']) && serverStore.providers.codebuddy.enabled === true, 'Host store 只删除 github-copilot，codebuddy 仍启用', JSON.stringify(Object.keys(serverStore.providers)))
  check((mainRow('codebuddy')?.textContent ?? '').includes('已启用') && (mainRow('codebuddy')?.textContent ?? '').includes('CodeBuddy / WorkBuddy Code'), '移除其他提供商后 codebuddy 行仍为已启用')
  check(grokRow() !== null && grokRow().textContent.includes('Grok Build') && grokRow().textContent.includes('已启用'), '移除外部提供商后原有 Grok Build 行仍完整渲染')
  check(googleRow() !== null && googleRow().textContent.includes('Antigravity') && googleRow().textContent.includes('已启用'), '移除外部提供商后原有 Antigravity 行仍完整渲染')
  checkLogoSvg(logoMark(mainRow('codebuddy'), 'codebuddy'), '移除 github-copilot 后 ExternalAgentProvidersList codebuddy 行')
  checkLogoSvg(logoMark(grokRow(), 'grok-build'), '移除外部提供商后 Grok Build 行图标')
  checkLogoSvg(logoMark(googleRow(), 'google-ai-plan'), '移除外部提供商后 Antigravity 行图标')
  checkLogoSvg(logoMark(openaiRow, 'openai'), '外部 Agent 流程后模型行 openai 图标仍正常')
  checkLogoSvg(logoMark(deepseekRow, 'deepseek'), '外部 Agent 流程后模型行 deepseek 图标仍正常')
  check(agentSection().contains(mainRow('codebuddy')) && agentSection().contains(grokRow()) && agentSection().contains(googleRow()), '剩余行仍全部位于主页面「智能体」分栏')
  check(document.querySelector('.pa-dialog') === null, 'document.body 不残留弹窗')
  const sentProviders = requests
    .filter((item) => item.method === 'POST' && item.url === EXTERNAL_ENDPOINT)
    .map((item) => item.body?.provider)
  check(REMOVED_AGENT_IDS.every((id) => !sentProviders.includes(id)), '全流程没有任何发往已移除 4 家的 POST 请求', JSON.stringify(sentProviders))
  check(FORBIDDEN_IDS.every((id) => !sentProviders.includes(id)), '全流程没有任何发往 Claude 别名的 POST 请求', JSON.stringify(sentProviders))

  // =======================================================================
  // 4. AgentClientPanel DOM regressions
  // =======================================================================
  {
    const domErrors = []
    const onWindowError = (event) => domErrors.push(String(event?.error?.message ?? event?.message ?? 'window error'))
    window.addEventListener('error', onWindowError)

    // --- 4.0 Stylesheet geometry and legacy class removal ---
    const stylesheetText = [...document.querySelectorAll('style')].map((element) => element.textContent ?? '').join('\n')
    const baseClientPanelRule = stylesheetText.match(/\.pah-clientPanel\{([^}]*)\}/)?.[1] ?? ''
    check(baseClientPanelRule.length > 0, '样式表包含 .pah-clientPanel 基础规则', baseClientPanelRule)
    check(
      baseClientPanelRule.includes('border-bottom:1px solid')
        && !/(?:^|;)\s*border\s*:/.test(baseClientPanelRule)
        && !/\bborder-(?:top|left|right)\s*:/.test(baseClientPanelRule),
      '.pah-clientPanel 无四周边框，仅保留底部细分割线',
      baseClientPanelRule,
    )
    check(
      !/\.pah-(?:clientAdopted|clientConflict)\b/.test(stylesheetText)
        && !/\.pah-(?:clientTag|clientMeta)\b/.test(stylesheetText),
      '样式表不再包含 .pah-clientAdopted/.pah-clientConflict/.pah-clientTag/.pah-clientMeta 规则',
    )

    // --- 4a. /api/provider-agent-clients returns 404: silent degradation + CodeBuddy multi-method login popup ---
    await click(mainRow('codebuddy')?.querySelector('[data-external-agent-manage="codebuddy"]') ?? null, '404 降级检查：codebuddy 管理账号')
    check(await waitFor(() => dialog() !== null && dialogTitle() === 'CodeBuddy / WorkBuddy Code 账号', 3000), '404 降级检查：codebuddy 账号弹窗打开')
    check(accountIds().length === 0 && (dialog()?.textContent ?? '').includes('暂无账号'), '404 降级检查：无本机登录的 codebuddy 弹窗无默认账号且展示「暂无账号」')
    const cbAddButton = () => dialog()?.querySelector('button.ps-add[data-external-agent-add-account="true"]') ?? null
    const cbToggleCommand = () => dialog()?.querySelector('button.ps-textBtn[data-external-agent-toggle-command="true"]') ?? null
    const cbNewLabel = () => loginModal('codebuddy')?.querySelector('input[data-external-agent-new-label="true"]') ?? null
    const cbLoginTitle = () => loginModal('codebuddy')?.closest('.pa-dialog')?.querySelector('.pa-dialogTitle')?.textContent ?? ''
    check(cbToggleCommand()?.textContent.trim() === '自定义路径', 'CodeBuddy 未设自定义路径时操作栏 toggle 文案为「自定义路径」', cbToggleCommand()?.textContent)
    check(dialog()?.querySelector('[data-external-agent-account-label="true"]') === null && dialog()?.querySelector('[data-external-agent-add-account-submit="true"]') === null, 'CodeBuddy 账号弹窗初始无账号备注输入框与旧添加按钮')
    check(cbAddButton()?.textContent.trim() === '添加账号' && cbAddButton()?.classList.contains('ps-add') === true, 'CodeBuddy 操作栏提供 ps-add「添加账号」按钮')
    await click(cbAddButton(), 'CodeBuddy 添加账号弹出登录方式弹窗')
    check(
      await waitFor(() => loginModal('codebuddy') !== null && cbNewLabel() !== null, 3000),
      '点击添加账号打开 CodeBuddy choose 弹窗并展示账号备注输入框',
      loginModal('codebuddy')?.outerHTML?.slice(0, 400),
    )
    check(cbLoginTitle() === '登录 CodeBuddy / WorkBuddy Code', 'CodeBuddy choose 弹窗标题为「登录 CodeBuddy / WorkBuddy Code」', cbLoginTitle())
    check(cbNewLabel()?.getAttribute('placeholder') === '账号备注（可选）' && cbNewLabel()?.getAttribute('aria-label') === '账号备注', 'choose 弹窗备注输入框占位与 aria-label 正确', cbNewLabel()?.outerHTML)
    const cbFirstMethod = loginModal('codebuddy')?.querySelector('[data-external-agent-login-method="internal"]') ?? null
    check(cbNewLabel() !== null && cbFirstMethod !== null && (cbNewLabel().compareDocumentPosition(cbFirstMethod) & 4) !== 0, '账号备注输入框位于登录方式按钮上方')
    await setInput(cbNewLabel(), '国际站工作号', 'CodeBuddy 账号备注')
    check(cbNewLabel()?.value === '国际站工作号', 'CodeBuddy choose 弹窗备注输入框接受国际站工作号')
    const cbMethodIds = [...(loginModal('codebuddy')?.querySelectorAll('[data-external-agent-login-method]') ?? [])].map((btn) => btn.getAttribute('data-external-agent-login-method'))
    check(cbMethodIds.join(',') === 'internal,external,iOA,selfhosted', 'CodeBuddy 登录弹窗展示 4 种官方登录方式按钮', JSON.stringify(cbMethodIds))
    const openBeforeCb = windowOpenCalls.length
    const cancelBeforeCb = loginFlowCancelCalls
    const statusBeforeCb = loginFlowStatusCalls
    await click(loginModal('codebuddy')?.querySelector('[data-external-agent-login-method="external"]') ?? null, '选择 CodeBuddy 国际站登录')
    check(await waitFor(() => loginModal('codebuddy')?.querySelector('[data-external-agent-login-status="waiting"]') !== null, 3000), '选择登录方式后进入等待浏览器登录态')
    check(cbLoginTitle() === '登录 CodeBuddy / WorkBuddy Code · Google / GitHub（国际站）', '选中方式后登录弹窗标题追加 methodLabel', cbLoginTitle())
    check(sameBody(lastPost('login-flow-start', 'codebuddy'), { action: 'login-flow-start', provider: 'codebuddy', label: '国际站工作号', methodId: 'external' }), 'POST 发送 login-flow-start 含 methodId 与 label')
    const authUrlLink = loginModal('codebuddy')?.querySelector('[data-external-agent-auth-url="true"]') ?? null
    check(authUrlLink?.getAttribute('href') === 'https://codebuddy.test/oauth?method=external' && authUrlLink?.textContent === '未弹出？重新打开' && authUrlLink?.classList.contains('pah-loginFallback') === true && !authUrlLink?.classList.contains('ps-add'), '等待态仅保留次级「未弹出？重新打开」恢复链接，不渲染主按钮逼迫二次点击', authUrlLink?.outerHTML)
    check(windowOpenCalls.length === openBeforeCb, 'autoOpensBrowser=true 时前端不重复调用 window.open', `before=${openBeforeCb} after=${windowOpenCalls.length}`)
    // Cancel pending ACP login cleanly.
    await click(loginModal('codebuddy')?.querySelector('[data-external-agent-login-cancel="true"]') ?? null, '取消 CodeBuddy 登录弹窗')
    check(await waitFor(() => loginModal('codebuddy') === null && loginFlowCancelCalls === cancelBeforeCb + 1, 3000), '取消登录关闭弹窗并发送 login-flow-cancel')
    check(accountIds().length === 0, '取消登录不会创建未登录空账号')
    // Start again and let login-flow-status complete authentication and add the account.
    const focusBeforeCb = windowFocusCount
    await click(cbAddButton(), 'CodeBuddy 再次点击添加账号')
    check(await waitFor(() => loginModal('codebuddy')?.querySelector('[data-external-agent-login-method="external"]') !== null, 3000), '再次打开 CodeBuddy 登录方式弹窗')
    check(cbLoginTitle() === '登录 CodeBuddy / WorkBuddy Code', '取消后再次打开 choose 弹窗标题恢复基础标题', cbLoginTitle())
    check(cbNewLabel()?.value === '', '取消后再次打开 choose 弹窗账号备注输入框已清空', cbNewLabel()?.value)
    await setInput(cbNewLabel(), '国际站工作号', 'CodeBuddy 再次填写账号备注')
    await click(loginModal('codebuddy')?.querySelector('[data-external-agent-login-method="external"]') ?? null, '再次选择 CodeBuddy 国际站登录')
    check(await waitFor(() => loginModal('codebuddy') === null && accountRow('cb-oauth-1') !== null, 5000), 'ACP 登录轮询完成后自动关闭弹窗并添加 cb-oauth-1 账号行')
    check(windowFocusCount > focusBeforeCb, 'CodeBuddy 登录完成后调用 window.focus() 跳回应用')
    check(accountRow('cb-oauth-1')?.querySelector('.ps-accountName')?.textContent === '国际站工作号', '新账号保留备注名「国际站工作号」')
    check(['当前', '已登录'].every((tag) => [...(accountRow('cb-oauth-1')?.querySelectorAll('.ps-tag') ?? [])].some((element) => element.textContent === tag)), '新账号展示「当前」「已登录」标签')
    check(accountRow('cb-oauth-1')?.querySelector('[data-external-agent-route="cb-oauth-1"]')?.textContent === 'acp-codebuddy', '首个登录账号自动成为活动账号 acp-codebuddy')
    check(accountRow('cb-oauth-1')?.querySelector('[data-external-agent-action="login"]')?.textContent.trim() === '重新登录', 'CodeBuddy 已登录账号行提供「重新登录」按钮')
    check(loginFlowStatusCalls >= statusBeforeCb + 2, 'login-flow-status 轮询至少 2 次（waiting -> authenticated）', `calls=${loginFlowStatusCalls - statusBeforeCb}`)
    await click(cbAddButton(), 'CodeBuddy 登录成功后再次点击添加账号')
    check(await waitFor(() => loginModal('codebuddy')?.querySelector('[data-external-agent-login-method="external"]') !== null, 3000), '登录成功后再次打开 CodeBuddy choose 弹窗')
    check(cbLoginTitle() === '登录 CodeBuddy / WorkBuddy Code', '登录成功后再次打开 choose 弹窗标题为基础标题', cbLoginTitle())
    check(cbNewLabel()?.value === '', '登录成功后再次打开 choose 弹窗账号备注已清空', cbNewLabel()?.value)
    const cancelCallsBeforeChooseClose = loginFlowCancelCalls
    await click(loginModal('codebuddy')?.closest('.pa-dialog')?.querySelector('.pa-close') ?? null, '关闭 CodeBuddy choose 弹窗')
    check(await waitFor(() => loginModal('codebuddy') === null, 2000), '关闭 CodeBuddy choose 弹窗后弹窗消失')
    check(loginFlowCancelCalls === cancelCallsBeforeChooseClose, 'choose 阶段关闭不发送 login-flow-cancel')
    const codebuddyFallback404 = dialog()?.querySelector('p[data-external-agent-cli]') ?? null
    check(
      codebuddyFallback404?.textContent === `CLI：${expectedCodebuddyBinary}` && codebuddyFallback404?.textContent === expectedExternalCliText('codebuddy'),
      '404 时 ExternalAgentAccountsDialog 以 p[data-external-agent-cli] 渲染精简 CLI：路径',
      codebuddyFallback404?.textContent,
    )
    check(dialog()?.querySelector('[data-agent-client-panel]') === null, '404 时 codebuddy 账号弹窗不渲染 AgentClientPanel')
    checkRemovedAgentUiCopy(dialog(), '404 codebuddy 账号弹窗')
    await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 404 codebuddy 账号弹窗')
    check(await waitFor(() => dialog() === null, 2000), '404 codebuddy 账号弹窗关闭')

    const client404Before = agentClients404Count
    const catalogGetsBefore404Dialog = countRequests('GET', CATALOG_ENDPOINT)
    await click(addTrigger(), '＋ 添加提供商（404 降级检查）')
    check(await waitFor(() => addPanel() !== null && catalogSelect()?.querySelector('option[value="kiro"]') !== undefined, 3000), '404 降级检查：AddProviderDialog 打开且目录加载完成')
    check(countRequests('GET', CATALOG_ENDPOINT) === catalogGetsBefore404Dialog + 1, '404 降级检查：打开对话框再次请求目录')
    await setSelect(catalogSelect(), 'kiro', '404 降级检查选择 kiro')
    const box404 = () => addPanel()?.querySelector('[data-external-agent-add="kiro"]') ?? null
    check(await waitFor(() => box404()?.querySelector('[data-external-agent-cli="missing"]') !== null, 2500), '404 降级检查：kiro 卡片正常完成 CLI 检测')
    check(await waitFor(() => agentClients404Count > client404Before, 2000), '404 降级检查：AgentClientPanel 请求 GET /api/provider-agent-clients 并收到 404')
    const box404Fallback = box404()?.querySelector('p[data-external-agent-cli]') ?? null
    check(box404Fallback?.textContent === expectedExternalCliText('kiro') && box404Fallback?.textContent?.startsWith('未检测到 CLI'), '404 时 ExternalAgentAddBox 以 p[data-external-agent-cli] 渲染精简未检测到 CLI 文案', box404Fallback?.textContent)
    check(box404()?.querySelector('[data-agent-client-panel]') === null, '404 时 AgentClientPanel 静默不渲染 [data-agent-client-panel]')
    check(box404()?.querySelector('[data-client-notice]') === null && box404()?.querySelector('[data-client-job]') === null, '404 时不渲染客户端错误提示与任务区')
    check(box404()?.textContent.includes('Kiro CLI') && box404Fallback !== null && box404()?.textContent.includes('未检测到 CLI'), '404 时 AddProviderDialog 仍保留 kiro 名称与精简 fallback 内容')
    check(domErrors.length === 0, '404 降级路径不产生 window error', JSON.stringify(domErrors))
    await click(buttonByText(addPanel(), '取消'), '关闭 404 降级检查 AddProviderDialog')
    check(await waitFor(() => addPanel() === null, 2000), '404 降级检查后 AddProviderDialog 关闭')

    // Enable the mock route only after silent degradation is verified.
    agentClientsEnabled = true

    // --- 4b. AddProviderDialog: kiro unsupported, github-copilot takeover + polling ---
    await click(addTrigger(), '＋ 添加提供商（AgentClientPanel kiro / github-copilot）')
    check(await waitFor(() => addPanel() !== null && catalogSelect()?.querySelector('option[value="kiro"]') !== undefined, 3000), 'AgentClientPanel 测试：AddProviderDialog 重新打开')
    await setSelect(catalogSelect(), 'kiro', 'AgentClientPanel 选择 kiro（unsupported）')
    const kiroPanel = () => addPanel()?.querySelector('[data-agent-client-panel="kiro"]') ?? null
    check(await waitFor(() => kiroPanel() !== null, 3000), 'kiro 选中后渲染 [data-agent-client-panel="kiro"]')
    check(kiroPanel()?.getAttribute('data-agent-client-compact') === 'true', 'AddProviderDialog 中 kiro 面板带 data-agent-client-compact="true"')
    checkPanelOnlyWithoutFallback(addPanel()?.querySelector('[data-external-agent-add="kiro"]') ?? null, 'kiro', 'AddProviderDialog kiro')
    checkAgentClientPanelShape(kiroPanel(), 'AddProviderDialog kiro')
    const kiroUnsupported = kiroPanel()?.querySelector('[data-client-unsupported="true"]') ?? null
    check(kiroUnsupported !== null, 'kiro platformSupported:false 渲染 [data-client-unsupported="true"]')
    check((kiroUnsupported?.textContent ?? '').includes('windows-x86_64') && (kiroUnsupported?.textContent ?? '').includes('Kiro CLI'), 'kiro 不支持提示展示 Host 的 unsupportedReason', kiroUnsupported?.textContent)
    check(kiroPanel()?.querySelector('[data-client-action="install"]') === null, 'kiro 不支持时没有 install 按钮')
    check(kiroPanel()?.querySelector('[data-client-effective-source="missing"]')?.textContent === '未安装', 'kiro 状态行显示 effectiveSource=missing 与「未安装」')
    check(kiroPanel()?.getAttribute('data-client-locked-version') === '3.0.0', 'kiro 面板根节点带 data-client-locked-version="3.0.0"', kiroPanel()?.outerHTML?.slice(0, 220))
    check(kiroPanel()?.getAttribute('data-client-integrity-mode') === 'sha256', 'kiro 面板根节点带 data-client-integrity-mode="sha256"', kiroPanel()?.outerHTML?.slice(0, 220))
    check(!(kiroPanel()?.textContent ?? '').includes('SHA-256 校验') && !(kiroPanel()?.textContent ?? '').includes('v3.0.0'), 'kiro 面板不再渲染 SHA-256 校验文案或重复的锁定版本文本', kiroPanel()?.textContent)
    check(kiroPanel()?.querySelector('[data-client-action="takeover"]') === null && clientAction(kiroPanel(), 'refresh') === null, 'kiro 不支持时无 takeover / refresh 操作按钮')

    // Automatic adoption without version metadata: quiet status text and label omit the version.
    await setSelect(catalogSelect(), 'auggie', 'AgentClientPanel 选择 auggie（无版本自动接管）')
    const auggiePanel = () => addPanel()?.querySelector('[data-agent-client-panel="auggie"]') ?? null
    check(await waitFor(() => auggiePanel() !== null, 3000), 'auggie 选中后渲染 [data-agent-client-panel="auggie"]')
    check(auggiePanel()?.getAttribute('data-agent-client-compact') === 'true', 'AddProviderDialog 中 auggie 面板带 data-agent-client-compact="true"')
    checkPanelOnlyWithoutFallback(addPanel()?.querySelector('[data-external-agent-add="auggie"]') ?? null, 'auggie', 'AddProviderDialog auggie')
    checkAgentClientPanelShape(auggiePanel(), 'AddProviderDialog auggie')
    const auggieSource = auggiePanel()?.querySelector('[data-client-effective-source="system"]') ?? null
    check(auggieSource?.textContent === '本机', '无系统版本时状态徽标文案为「本机」', auggieSource?.textContent)
    check(auggieSource?.classList.contains('ps-tag') === true && auggieSource?.classList.contains('ps-ok') === true, '无版本自动接管徽标 class 含 ps-tag 与 ps-ok')
    const auggieTakeover = clientAction(auggiePanel(), 'takeover')
    check(auggieTakeover?.textContent.trim() === '改用托管版', '无锁定版本时 takeover 按钮文案为「改用托管版」', auggieTakeover?.textContent)
    check(auggieTakeover?.classList.contains('ps-textBtn') === true && auggieTakeover?.classList.contains('accent') === true && !auggieTakeover?.classList.contains('pah-outlineButton'), '无版本 takeover 按钮使用 ps-textBtn accent 类', auggieTakeover?.className)
    check(auggiePanel()?.getAttribute('data-client-adopted') === 'system' && auggiePanel()?.querySelector('[data-client-conflict="system-installed"]') === null, '无版本自动接管在面板根节点标记 data-client-adopted="system" 而非冲突区')
    check(auggiePanel()?.querySelector('div.pah-clientPath[data-client-system-path]')?.textContent === expectedAuggieBinary, 'auggie 路径行以 div.pah-clientPath[data-client-system-path] 展示系统路径', auggiePanel()?.querySelector('.pah-clientPath')?.textContent)
    check(auggiePanel()?.getAttribute('data-client-locked-version') === '' && auggiePanel()?.getAttribute('data-client-integrity-mode') === '', 'auggie 根节点保留空锁定版本与空校验模式属性', auggiePanel()?.outerHTML?.slice(0, 260))
    check(clientAction(auggiePanel(), 'install') === null && clientAction(auggiePanel(), 'refresh') === null, '无版本自动接管状态无 install / refresh 按钮')

    await setSelect(catalogSelect(), 'github-copilot', 'AgentClientPanel 选择 github-copilot（默认自动接管）')
    const githubPanel = () => addPanel()?.querySelector('[data-agent-client-panel="github-copilot"]') ?? null
    check(await waitFor(() => githubPanel() !== null, 3000), 'github-copilot 选中后渲染 [data-agent-client-panel="github-copilot"]')
    const githubCommandInput = addPanel()?.querySelector('[data-external-agent-add="github-copilot"] [data-external-agent-command="true"]') ?? null
    await setInput(githubCommandInput, '', 'github-copilot 自动接管测试清空自定义命令')
    check(githubPanel()?.getAttribute('data-agent-client-compact') === 'true', 'AddProviderDialog 中 github-copilot 面板带 data-agent-client-compact="true"')
    checkPanelOnlyWithoutFallback(addPanel()?.querySelector('[data-external-agent-add="github-copilot"]') ?? null, 'github-copilot', 'AddProviderDialog github-copilot')
    checkAgentClientPanelShape(githubPanel(), 'AddProviderDialog github-copilot')
    const githubSource = githubPanel()?.querySelector('[data-client-effective-source="system"]') ?? null
    check(githubSource?.textContent === '本机 v2.3.4', '自动接管徽标文案为「本机 v2.3.4」', githubSource?.textContent)
    check(githubSource?.classList.contains('ps-tag') === true && githubSource?.classList.contains('ps-ok') === true, '自动接管徽标 class 含 ps-tag 与 ps-ok')
    check(githubPanel()?.getAttribute('data-client-adopted') === 'system', '自动接管在面板根节点标记 data-client-adopted="system"')
    check(githubPanel()?.querySelector('.pah-clientHead') !== null && githubPanel()?.querySelector('.pah-clientHead .pah-clientActions') !== null, '面板头部使用 .pah-clientHead 与右侧 .pah-clientActions')
    check(githubPanel()?.querySelector('[data-client-adopted]') === null, '面板内没有独立子节点携带 data-client-adopted，标记仅位于面板根节点')
    check(githubPanel()?.querySelector('[data-client-conflict="system-installed"]') === null, '自动接管状态不渲染 [data-client-conflict="system-installed"]')
    check(githubPanel()?.querySelector('[data-client-system-info]') === null && githubPanel()?.querySelector('[data-client-system-version]') === null, '自动接管面板不渲染独立 adopted 信息区或重复系统版本元素')
    check(githubPanel()?.querySelector('div.pah-clientPath[data-client-system-path]')?.textContent === expectedCopilotBinary, '路径行以 div.pah-clientPath[data-client-system-path] 展示系统 CLI 路径', githubPanel()?.querySelector('.pah-clientPath')?.textContent)
    check(
      githubPanel()?.querySelector('.pah-clientPath')?.textContent === expectedCopilotBinary
        && !(githubPanel()?.querySelector('.pah-clientPath')?.textContent ?? '').includes('v2.3.4'),
      '路径行无前缀文字且不在路径行重复系统版本',
      githubPanel()?.querySelector('.pah-clientPath')?.outerHTML,
    )
    check(!(githubPanel()?.textContent ?? '').includes('已默认使用本机安装'), '自动接管面板不再展示默认使用本机安装的说明长文案')
    check(githubPanel()?.getAttribute('data-client-locked-version') === '1.0.114', 'github-copilot 面板根节点带 data-client-locked-version="1.0.114"')
    check(githubPanel()?.getAttribute('data-client-integrity-mode') === 'npm', 'github-copilot 面板根节点带 data-client-integrity-mode="npm"')
    const githubPanelText = githubPanel()?.textContent ?? ''
    check(countTextOccurrences(githubPanelText, 'v2.3.4') === 1, 'github-copilot 自动接管面板 v2.3.4 仅出现 1 次（本机徽标）', githubPanelText)
    check(countTextOccurrences(githubPanelText, 'v1.0.114') === 1, 'github-copilot 自动接管面板 v1.0.114 仅出现 1 次（改用托管版按钮）', githubPanelText)
    check(githubPanel()?.querySelector('[data-client-action="install"]') === null, '自动接管状态不显示 install 按钮')
    check(githubPanel()?.querySelector('[data-client-action="refresh"]') === null, '自动接管状态不显示 refresh 按钮')
    const quietPanelText = githubPanel()?.textContent ?? ''
    check(!quietPanelText.includes('冲突') && !quietPanelText.includes('检测到系统安装') && !quietPanelText.includes('接管安装'), '自动接管状态无「冲突」「检测到系统安装」「接管安装」字样', quietPanelText)
    const takeoverButton = clientAction(githubPanel(), 'takeover')
    check(takeoverButton?.classList.contains('ps-textBtn') === true && takeoverButton?.classList.contains('accent') === true && !takeoverButton?.classList.contains('pah-outlineButton'), '自动接管主操作按钮使用 ps-textBtn accent 类，不使用 pah-outlineButton', takeoverButton?.className)
    check(takeoverButton?.textContent.trim() === '改用托管版 v1.0.114', '自动接管按钮文案为「改用托管版 v1.0.114」', takeoverButton?.textContent)
    await click(takeoverButton, 'github-copilot 改用托管版 v1.0.114')
    check(await waitFor(() => githubPanel()?.querySelector('[data-client-job-status="running"]') !== null, 2500), 'takeover 返回 running 任务并立即渲染 [data-client-job-status="running"]')
    check(githubPanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已开始安装托管版', 'takeover 202 accepted 成功提示为「已开始安装托管版」', githubPanel()?.querySelector('[data-client-notice="ok"]')?.textContent)
    const takeoverPost = lastAgentClientPost('takeover', 'github-copilot')
    check(sameBody(takeoverPost, { action: 'takeover', provider: 'github-copilot' }), 'POST /api/provider-agent-clients 发送 {action:"takeover",provider:"github-copilot"}', bodyDetail(takeoverPost))
    await act(async () => { await sleep(120) })
    const externalGetsWhileRunning = countRequests('GET', EXTERNAL_ENDPOINT)
    const agentClientsGetsWhileRunning = countRequests('GET', AGENT_CLIENTS_ENDPOINT)
    const runningJobEl = githubPanel()?.querySelector('[data-client-job]') ?? null
    check(runningJobEl?.getAttribute('data-client-job') === 'job-github-takeover-1' && runningJobEl?.getAttribute('data-client-job-status') === 'running', '运行中任务区保留 job id 与 status=running', runningJobEl?.outerHTML?.slice(0, 220))
    check(runningJobEl?.getAttribute('data-client-job-action') === 'takeover', '运行中任务区标记 data-client-job-action="takeover"')
    const runningPhase = githubPanel()?.querySelector('[data-client-phase]') ?? null
    check(runningPhase?.getAttribute('data-client-phase') === 'download' && runningPhase?.textContent === '下载中 45%', '运行中阶段在 [data-client-phase] 内合并展示「下载中 45%」', runningPhase?.outerHTML)
    check(githubPanel()?.querySelector('[data-client-phase-label]') === null && githubPanel()?.querySelector('[data-client-progress-text]') === null, '运行中任务区不再渲染独立的 data-client-phase-label 与 data-client-progress-text 节点')
    const progressbar = githubPanel()?.querySelector('[role="progressbar"]') ?? null
    check(progressbar !== null, '下载运行中渲染 [role="progressbar"]')
    check(progressbar?.getAttribute('data-client-progress') === '45%', '下载进度条 data-client-progress="45%"', progressbar?.getAttribute('data-client-progress'))
    check(progressbar?.getAttribute('aria-valuenow') === '45' && progressbar?.getAttribute('aria-valuemin') === '0' && progressbar?.getAttribute('aria-valuemax') === '100', '下载进度条 aria-valuenow=45 / min=0 / max=100')
    check(!(githubPanel()?.textContent ?? '').includes('进行中：') && !(githubPanel()?.textContent ?? '').includes('阶段：'), '运行中任务区不渲染已删除的「进行中：」「阶段：」前缀文案')
    const runningLogs = githubPanel()?.querySelector('[data-client-job-logs="true"]') ?? null
    check(runningLogs !== null, '下载运行中渲染 [data-client-job-logs="true"]')
    check(runningLogs?.querySelector('summary')?.textContent === '日志（4 行）', '运行中日志摘要展示「日志（4 行）」', runningLogs?.querySelector('summary')?.textContent)
    const runningLogText = runningLogs?.querySelector('pre')?.textContent ?? ''
    check(runningLogText.includes('开始接管安装 GitHub Copilot（takeover，target=locked）') && runningLogText.includes('创建 staging 目录：staging-job-github-takeover-1') && runningLogText.includes('下载开始：https://example.test/github-copilot-1.0.114.zip'), '运行中日志展示接管开始、staging 与下载日志', runningLogText)
    check(clientAction(githubPanel(), 'cancel') !== null && clientAction(githubPanel(), 'cancel')?.disabled !== true, '下载运行中提供可用取消按钮')
    check(clientAction(githubPanel(), 'takeover')?.disabled === true, '任务运行中 takeover 按钮禁用')

    check(await waitFor(() => githubPanel()?.querySelector('[data-client-job-result="succeeded"]') !== null, 3500), '接管安装经 1s 轮询后进入 succeeded 终态')
    const agentClientsGetsAtSucceeded = countRequests('GET', AGENT_CLIENTS_ENDPOINT)
    check(agentClientsTakeoverAdvanced === 1, 'mock Host GET 轮询将接管任务从 running 推进为 succeeded')
    check(agentClientsGetsAtSucceeded > agentClientsGetsWhileRunning, '接管任务期间发生 GET /api/provider-agent-clients 轮询', `${agentClientsGetsWhileRunning} -> ${agentClientsGetsAtSucceeded}`)
    check(await waitFor(() => countRequests('GET', EXTERNAL_ENDPOINT) > externalGetsWhileRunning, 2500), '接管成功后刷新外部 Agent 状态（GET /api/provider-external-agents 增加）', `${externalGetsWhileRunning} -> ${countRequests('GET', EXTERNAL_ENDPOINT)}`)
    const succeededJobEl = githubPanel()?.querySelector('[data-client-job][data-client-job-status="succeeded"]') ?? null
    check(succeededJobEl !== null && succeededJobEl?.getAttribute('data-client-job') === 'job-github-takeover-1' && succeededJobEl?.getAttribute('data-client-job-action') === 'takeover', 'succeeded 终态保留 job id/action 且 status=succeeded')
    const succeededResult = githubPanel()?.querySelector('[data-client-job-result="succeeded"]') ?? null
    check(succeededResult?.textContent === '已完成 v1.0.114', 'succeeded 终态 [data-client-job-result] 文案为「已完成 v1.0.114」', succeededResult?.textContent)
    check(githubPanel()?.querySelector('[data-client-phase]')?.textContent === '已完成', 'succeeded 终态阶段文案为「已完成」')
    check(githubPanel()?.querySelector('[role="progressbar"]') === null, 'succeeded 后进度条移除')
    check(clientAction(githubPanel(), 'cancel') === null, 'succeeded 后取消按钮移除')
    check(githubPanel()?.querySelector('[data-client-conflict="system-installed"]') === null && clientAction(githubPanel(), 'takeover') === null, '接管成功后冲突横幅与 takeover 按钮移除')
    check(githubPanel()?.querySelector('[data-client-effective-source="managed"]')?.textContent === '托管 v1.0.114', '接管成功后状态徽标显示托管 v1.0.114')
    check(githubPanel()?.getAttribute('data-client-adopted') === null, '接管成功后根节点不再带 data-client-adopted')
    const succeededLogs = githubPanel()?.querySelector('[data-client-job-logs="true"]') ?? null
    check(succeededLogs?.querySelector('summary')?.textContent === '日志（6 行）', 'succeeded 终态日志区保留全部 6 行', succeededLogs?.querySelector('summary')?.textContent)
    const succeededLogText = succeededLogs?.querySelector('pre')?.textContent ?? ''
    check(succeededLogText.includes('下载开始：https://example.test/github-copilot-1.0.114.zip') && succeededLogText.includes('已原子切换到槽位 versions/npm-1.0.114-test（版本 1.0.114）') && succeededLogText.includes('任务完成：版本 1.0.114，槽位 npm-1.0.114-test'), 'succeeded 终态日志保留下载日志并追加完成尾部日志', succeededLogText)
    check(
      clientAction(githubPanel(), 'use-system')?.textContent.trim() === '切回本机'
        && clientAction(githubPanel(), 'upgrade-latest')?.textContent.trim() === '升级最新'
        && clientAction(githubPanel(), 'uninstall')?.textContent.trim() === '卸载'
        && clientAction(githubPanel(), 'refresh')?.textContent.trim() === '刷新',
      '接管成功后提供「切回本机」「升级最新」「卸载」「刷新」精简操作',
      [...(githubPanel()?.querySelectorAll('.pah-clientActions button') ?? [])].map((button) => button.textContent).join(','),
    )
    await act(async () => { await sleep(50) })
    const agentClientsGetsStable = countRequests('GET', AGENT_CLIENTS_ENDPOINT)
    await act(async () => { await sleep(1150) })
    check(countRequests('GET', AGENT_CLIENTS_ENDPOINT) === agentClientsGetsStable, '进入 succeeded 后等待 1150ms 无多余 GET /api/provider-agent-clients 轮询', `${agentClientsGetsStable} -> ${countRequests('GET', AGENT_CLIENTS_ENDPOINT)}`)
    check(agentClientsTakeoverAdvanced === 1, '整个成功流程只推进一次轮询任务状态')
    check(githubPanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已开始安装托管版', 'github-copilot 完成接管后保留「已开始安装托管版」提示')

    // --- 4b-bis. AddProviderDialog google-ai-plan: compact flattened Antigravity panel with version dedupe ---
    await setSelect(catalogSelect(), 'google-ai-plan', 'AgentClientPanel 选择 google-ai-plan（AddProviderDialog）')
    const addGooglePanel = () => addPanel()?.querySelector('[data-agent-client-panel="google-ai-plan"]') ?? null
    check(await waitFor(() => addGooglePanel() !== null, 3000), 'AddProviderDialog 选中 google-ai-plan 渲染 [data-agent-client-panel="google-ai-plan"]')
    check(addGooglePanel()?.getAttribute('data-agent-client-compact') === 'true', 'AddProviderDialog 中 google-ai-plan 面板带 data-agent-client-compact="true"')
    checkPanelOnlyWithoutFallback(addPanel()?.querySelector('.pah-agentSection') ?? null, 'google-ai-plan', 'AddProviderDialog google-ai-plan')
    checkAgentClientPanelShape(addGooglePanel(), 'AddProviderDialog google-ai-plan')
    checkRemovedAgentUiCopy(addPanel(), 'AddProviderDialog google-ai-plan')
    const addGoogleSource = addGooglePanel()?.querySelector('[data-client-effective-source="system"]') ?? null
    check(addGoogleSource?.textContent === '本机 v1.6.4', 'AddProviderDialog google-ai-plan 状态徽标文案为「本机 v1.6.4」', addGoogleSource?.textContent)
    check(addGoogleSource?.classList.contains('ps-tag') === true && addGoogleSource?.classList.contains('ps-ok') === true, 'AddProviderDialog google-ai-plan 徽标 class 含 ps-tag 与 ps-ok')
    check(addGooglePanel()?.getAttribute('data-client-locked-version') === '1.6.4', 'AddProviderDialog google-ai-plan 根节点带 data-client-locked-version="1.6.4"')
    check(addGooglePanel()?.getAttribute('data-client-integrity-mode') === 'sha512', 'AddProviderDialog google-ai-plan 根节点带 data-client-integrity-mode="sha512"')
    check(addGooglePanel()?.getAttribute('data-client-adopted') === 'system', 'AddProviderDialog google-ai-plan 根节点带 data-client-adopted="system"')
    check(addGooglePanel()?.querySelector('[data-client-system-info]') === null && addGooglePanel()?.querySelector('[data-client-system-version]') === null, 'AddProviderDialog google-ai-plan 不渲染独立 adopted 信息区或重复版本元素')
    check(addGooglePanel()?.querySelector('div.pah-clientPath[data-client-system-path]')?.textContent === expectedAgyBinary, 'AddProviderDialog google-ai-plan 以 div.pah-clientPath[data-client-system-path] 展示 agy.exe 路径', addGooglePanel()?.querySelector('.pah-clientPath')?.textContent)
    const addGoogleText = addGooglePanel()?.textContent ?? ''
    check(countTextOccurrences(addGoogleText, 'v1.6.4') === 1, 'AddProviderDialog google-ai-plan 面板文本 v1.6.4 仅出现 1 次（本机徽标）', addGoogleText)
    check(addGooglePanel()?.querySelector('[data-client-conflict="system-installed"]') === null && addGooglePanel()?.querySelector('[data-client-action="install"]') === null && addGooglePanel()?.querySelector('[data-client-action="refresh"]') === null, 'AddProviderDialog google-ai-plan 自动接管状态无 conflict / install / refresh')
    const addGoogleTakeover = clientAction(addGooglePanel(), 'takeover')
    check(
      addGoogleTakeover?.classList.contains('ps-textBtn') === true
        && addGoogleTakeover?.classList.contains('accent') === true
        && !addGoogleTakeover?.classList.contains('pah-outlineButton')
        && addGoogleTakeover?.textContent.trim() === '改用托管版',
      'AddProviderDialog google-ai-plan 提供不重复版本号的「改用托管版」主按钮',
      `${addGoogleTakeover?.className} :: ${addGoogleTakeover?.textContent}`,
    )
    await click(buttonByText(addPanel(), '取消'), '关闭 AgentClientPanel kiro / github-copilot / google-ai-plan 对话框')
    check(await waitFor(() => addPanel() === null, 2000), 'AgentClientPanel kiro / github-copilot 对话框关闭')

    // --- 4c. ExternalAgentAccountsDialog: use-system -> use-managed -> upgrade-latest+cancel -> uninstall ---
    await click(mainRow('codebuddy')?.querySelector('[data-external-agent-manage="codebuddy"]') ?? null, 'codebuddy 管理账号（AgentClientPanel）')
    check(await waitFor(() => dialog() !== null && dialogTitle() === 'CodeBuddy / WorkBuddy Code 账号', 3000), 'CodeBuddy ExternalAgentAccountsDialog 打开')
    check(await waitFor(() => clientPanel(dialog(), 'codebuddy') !== null, 3000), 'ExternalAgentAccountsDialog 内渲染 [data-agent-client-panel="codebuddy"]')
    const codebuddyPanel = () => clientPanel(dialog(), 'codebuddy')
    check(codebuddyPanel()?.getAttribute('data-agent-client-compact') === 'false', 'ExternalAgentAccountsDialog 中客户端面板 data-agent-client-compact="false"')
    checkPanelOnlyWithoutFallback(dialog(), 'codebuddy', 'ExternalAgentAccountsDialog codebuddy')
    checkAgentClientPanelShape(codebuddyPanel(), 'ExternalAgentAccountsDialog codebuddy')
    checkRemovedAgentUiCopy(dialog(), 'CodeBuddy 账号弹窗')
    check(codebuddyPanel()?.querySelector('[data-client-effective-source="managed"]')?.textContent === '托管 v2.185.0', 'CodeBuddy 初始状态徽标显示托管 v2.185.0')
    check(codebuddyPanel()?.getAttribute('data-client-locked-version') === '2.185.0', 'CodeBuddy 面板根节点带 data-client-locked-version="2.185.0"')
    check(codebuddyPanel()?.getAttribute('data-client-integrity-mode') === 'npm', 'CodeBuddy 面板根节点带 data-client-integrity-mode="npm"')
    const codebuddyInitialText = codebuddyPanel()?.textContent ?? ''
    check(!codebuddyInitialText.includes('npm 锁定版') && countTextOccurrences(codebuddyInitialText, 'v2.185.0') === 1, 'CodeBuddy 初始面板仅以托管徽标展示 1 次 v2.185.0，不渲染 npm 锁定版文案', codebuddyInitialText)
    check(clientAction(codebuddyPanel(), 'use-system')?.textContent.trim() === '切回本机' && clientAction(codebuddyPanel(), 'use-managed') === null && clientAction(codebuddyPanel(), 'install') === null, '托管且系统存在时显示「切回本机」，不显示 use-managed / install')
    check(
      clientAction(codebuddyPanel(), 'upgrade-latest')?.textContent.trim() === '升级最新'
        && clientAction(codebuddyPanel(), 'uninstall')?.textContent.trim() === '卸载'
        && clientAction(codebuddyPanel(), 'refresh')?.textContent.trim() === '刷新',
      '已托管 npm 客户端显示「升级最新」「卸载」「刷新」精简操作',
      [...(codebuddyPanel()?.querySelectorAll('.pah-clientActions button') ?? [])].map((button) => button.textContent).join(','),
    )
    check(
      ['use-system', 'upgrade-latest', 'uninstall', 'refresh'].every((action) => clientAction(codebuddyPanel(), action)?.classList.contains('ps-textBtn') === true),
      'CodeBuddy 头部操作全部使用 .ps-textBtn 类',
    )

    const externalGetsBeforeUseSystem = countRequests('GET', EXTERNAL_ENDPOINT)
    await click(clientAction(codebuddyPanel(), 'use-system'), 'CodeBuddy 切回本机')
    check(await waitFor(() => lastAgentClientPost('use-system', 'codebuddy') !== undefined && codebuddyPanel()?.querySelector('[data-client-effective-source="system"]') !== null && clientAction(codebuddyPanel(), 'use-managed') !== null, 3000), 'use-system 后有效来源切为 system 并出现 use-managed 按钮')
    check(sameBody(lastAgentClientPost('use-system', 'codebuddy'), { action: 'use-system', provider: 'codebuddy' }), 'use-system 发送 {action:"use-system",provider:"codebuddy"}', bodyDetail(lastAgentClientPost('use-system', 'codebuddy')))
    const manualSystemSource = codebuddyPanel()?.querySelector('[data-client-effective-source="system"]') ?? null
    check(manualSystemSource?.textContent === '本机 v1.0.0', '手动切回本机后状态徽标显示「本机 v1.0.0」', manualSystemSource?.textContent)
    check(manualSystemSource?.classList.contains('ps-tag') === true && manualSystemSource?.classList.contains('ps-ok') === true, '手动切回本机徽标 class 含 ps-tag 与 ps-ok')
    check(codebuddyPanel()?.getAttribute('data-client-adopted') === null && codebuddyPanel()?.querySelector('[data-client-conflict="system-installed"]') === null, '托管版仍在时手动切回本机不在根节点标记 adopted 或 conflict')
    const manualUseManaged = clientAction(codebuddyPanel(), 'use-managed')
    check(manualUseManaged?.textContent.trim() === '切回托管' && manualUseManaged?.classList.contains('ps-textBtn') === true && manualUseManaged?.classList.contains('accent') === true, '手动切回本机后提供「切回托管」ps-textBtn accent 主操作', manualUseManaged?.outerHTML)
    check(codebuddyPanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已切回本机', 'use-system 成功提示为「已切回本机」')
    check(clientAction(codebuddyPanel(), 'use-system') === null, 'use-system 后 use-system 按钮消失')
    check(await waitFor(() => countRequests('GET', EXTERNAL_ENDPOINT) > externalGetsBeforeUseSystem, 2500), 'use-system 后 onChanged 触发外部 Agent 状态刷新')

    await click(clientAction(codebuddyPanel(), 'use-managed'), 'CodeBuddy 切回托管')
    check(await waitFor(() => lastAgentClientPost('use-managed', 'codebuddy') !== undefined && codebuddyPanel()?.querySelector('[data-client-effective-source="managed"]') !== null && clientAction(codebuddyPanel(), 'use-system') !== null, 3000), 'use-managed 后有效来源切回 managed 并重新显示 use-system 按钮')
    check(sameBody(lastAgentClientPost('use-managed', 'codebuddy'), { action: 'use-managed', provider: 'codebuddy' }), 'use-managed 发送 {action:"use-managed",provider:"codebuddy"}', bodyDetail(lastAgentClientPost('use-managed', 'codebuddy')))
    check(codebuddyPanel()?.querySelector('[data-client-effective-source="managed"]')?.textContent === '托管 v2.185.0', 'use-managed 后状态徽标恢复托管 v2.185.0')
    check(codebuddyPanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已切回托管版', 'use-managed 成功提示为「已切回托管版」')
    check(clientAction(codebuddyPanel(), 'use-managed') === null, 'use-managed 后 use-managed 按钮消失')

    await click(clientAction(codebuddyPanel(), 'upgrade-latest'), 'CodeBuddy 升级最新')
    check(await waitFor(() => lastAgentClientPost('upgrade', 'codebuddy') !== undefined && codebuddyPanel()?.querySelector('[data-client-job-status="running"]') !== null, 2500), 'upgrade-latest 返回 running 任务并渲染任务区')
    check(sameBody(lastAgentClientPost('upgrade', 'codebuddy'), { action: 'upgrade', provider: 'codebuddy', target: 'latest' }), 'upgrade-latest 发送 {action:"upgrade",provider:"codebuddy",target:"latest"}', bodyDetail(lastAgentClientPost('upgrade', 'codebuddy')))
    const upgradeJobEl = codebuddyPanel()?.querySelector('[data-client-job][data-client-job-action="upgrade"]') ?? null
    check(upgradeJobEl?.getAttribute('data-client-job') === 'job-codebuddy-upgrade-1' && upgradeJobEl?.getAttribute('data-client-job-status') === 'running', 'upgrade 任务区展示 job id 与 status=running')
    const upgradePhase = codebuddyPanel()?.querySelector('[data-client-phase="install"]') ?? null
    check(upgradePhase?.textContent === '安装 npm 包 20%', 'upgrade 运行中 [data-client-phase] 合并展示「安装 npm 包 20%」', upgradePhase?.outerHTML)
    check(codebuddyPanel()?.querySelector('[data-client-phase-label]') === null && codebuddyPanel()?.querySelector('[data-client-progress-text]') === null, 'upgrade 运行中不再渲染独立阶段/进度文本节点')
    check(codebuddyPanel()?.querySelector('[role="progressbar"]')?.getAttribute('data-client-progress') === '20%', 'upgrade 运行中渲染 20% 进度条')
    const upgradeRunningLogs = codebuddyPanel()?.querySelector('[data-client-job-logs="true"]') ?? null
    check((upgradeRunningLogs?.textContent ?? '').includes('npm install @tencent-ai/codebuddy-code@latest'), 'upgrade 运行中日志包含 npm install 命令行', upgradeRunningLogs?.textContent)
    check(clientAction(codebuddyPanel(), 'cancel') !== null && clientAction(codebuddyPanel(), 'cancel')?.disabled !== true, 'upgrade 运行中提供可点击的取消按钮')

    await click(clientAction(codebuddyPanel(), 'cancel'), '取消 CodeBuddy 升级到最新版')
    check(await waitFor(() => lastAgentClientPost('cancel', 'codebuddy') !== undefined && codebuddyPanel()?.querySelector('[data-client-job-result="cancelled"]') !== null, 3000), 'cancel 返回 cancelled 终态并渲染 [data-client-job-result="cancelled"]')
    check(sameBody(lastAgentClientPost('cancel', 'codebuddy'), { action: 'cancel', provider: 'codebuddy' }), 'cancel 发送 {action:"cancel",provider:"codebuddy"}', bodyDetail(lastAgentClientPost('cancel', 'codebuddy')))
    const cancelledJobEl = codebuddyPanel()?.querySelector('[data-client-job][data-client-job-status="cancelled"]') ?? null
    check(cancelledJobEl !== null && cancelledJobEl?.getAttribute('data-client-job') === 'job-codebuddy-upgrade-1' && cancelledJobEl?.getAttribute('data-client-job-action') === 'upgrade', '取消终态任务区保留 job id/action 且 status=cancelled')
    check(codebuddyPanel()?.querySelector('[data-client-phase]')?.textContent === '已取消', '取消终态 [data-client-phase] 文案为「已取消」')
    const cancelledResult = codebuddyPanel()?.querySelector('[data-client-job-result="cancelled"]') ?? null
    check(cancelledResult?.textContent === '已取消（CANCELLED）', '取消终态 [data-client-job-result] 文案为「已取消（CANCELLED）」', cancelledResult?.textContent)
    check(clientAction(codebuddyPanel(), 'cancel') === null, '取消终态取消按钮移除')
    const cancelledLogs = codebuddyPanel()?.querySelector('[data-client-job-logs="true"]') ?? null
    check(cancelledLogs?.querySelector('summary')?.textContent === '日志（4 行）', '取消终态日志区保留全部 4 行', cancelledLogs?.querySelector('summary')?.textContent)
    const cancelledLogText = cancelledLogs?.querySelector('pre')?.textContent ?? ''
    check(cancelledLogText.includes('开始升级 CodeBuddy / WorkBuddy Code（upgrade，target=latest）') && cancelledLogText.includes('npm install @tencent-ai/codebuddy-code@latest（--prefix staging）') && cancelledLogText.includes('任务已取消，已清理 staging 临时目录'), 'cancelled 终态保留升级日志并追加取消清理日志', cancelledLogText)
    check(codebuddyPanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已请求取消', 'cancel 成功提示为「已请求取消」')

    await click(clientAction(codebuddyPanel(), 'uninstall'), 'CodeBuddy 卸载')
    check(await waitFor(() => lastAgentClientPost('uninstall', 'codebuddy') !== undefined && codebuddyPanel()?.querySelector('[data-client-pending-cleanup="true"]') !== null, 3000), 'uninstall 返回 pendingCleanup:true 并渲染 [data-client-pending-cleanup="true"]')
    check(sameBody(lastAgentClientPost('uninstall', 'codebuddy'), { action: 'uninstall', provider: 'codebuddy' }), 'uninstall 发送 {action:"uninstall",provider:"codebuddy"}', bodyDetail(lastAgentClientPost('uninstall', 'codebuddy')))
    check(codebuddyPanel()?.querySelector('[data-client-pending-cleanup="true"]')?.textContent === '旧版本将在空闲后清理（npm-2.185.0-old）', 'uninstall 后 pendingCleanup 提示保留旧槽位信息', codebuddyPanel()?.querySelector('[data-client-pending-cleanup="true"]')?.textContent)
    check(codebuddyPanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已卸载托管版（旧版本将在空闲后清理）', 'uninstall pendingCleanup 成功提示为「已卸载托管版（旧版本将在空闲后清理）」')
    const cbAfterUninstallSource = codebuddyPanel()?.querySelector('[data-client-effective-source="system"]') ?? null
    check(cbAfterUninstallSource?.textContent === '本机 v1.0.0', 'uninstall 后状态徽标回落到「本机 v1.0.0」', cbAfterUninstallSource?.textContent)
    check(cbAfterUninstallSource?.classList.contains('ps-tag') === true && cbAfterUninstallSource?.classList.contains('ps-ok') === true, 'uninstall 后自动接管徽标 class 含 ps-tag 与 ps-ok')
    check(codebuddyPanel()?.getAttribute('data-client-adopted') === 'system', 'uninstall 后自动接管在面板根节点带 data-client-adopted="system"')
    check(
      codebuddyPanel()?.querySelector('div.pah-clientPath[data-client-system-path]')?.textContent === expectedCodebuddyBinary
        && codebuddyPanel()?.querySelector('[data-client-system-version]') === null
        && codebuddyPanel()?.querySelector('[data-client-system-info]') === null,
      'uninstall 后以路径行展示系统 CLI 路径且不重复版本或渲染独立 adopted 信息区',
      codebuddyPanel()?.querySelector('.pah-clientPath')?.outerHTML,
    )
    check(codebuddyPanel()?.querySelector('[data-client-conflict="system-installed"]') === null, 'uninstall 后自动接管不再渲染 conflict 横幅')
    const cbTakeover = clientAction(codebuddyPanel(), 'takeover')
    check(
      cbTakeover !== null
        && cbTakeover.classList.contains('ps-textBtn') === true
        && cbTakeover.classList.contains('accent') === true
        && !cbTakeover.classList.contains('pah-outlineButton')
        && cbTakeover.textContent.trim() === '改用托管版 v2.185.0',
      'uninstall 后系统安装仍在，提供「改用托管版 v2.185.0」ps-textBtn accent 按钮',
      `${cbTakeover?.className} :: ${cbTakeover?.textContent}`,
    )
    check(clientAction(codebuddyPanel(), 'uninstall') === null && clientAction(codebuddyPanel(), 'use-managed') === null && clientAction(codebuddyPanel(), 'upgrade-latest') === null, 'uninstall 后托管操作按钮消失')
    check(clientAction(codebuddyPanel(), 'install') === null && clientAction(codebuddyPanel(), 'refresh') === null, 'uninstall 后自动接管状态无 install / refresh 按钮')
    checkAgentClientPanelShape(codebuddyPanel(), 'CodeBuddy uninstall 后')
    await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 CodeBuddy 账号弹窗')
    check(await waitFor(() => dialog() === null, 2500), 'CodeBuddy 账号弹窗关闭')

    // --- 4d. Grok Build account modal: unified dialog top panel renders and refresh wakes unified snapshot ---
    const agentClientsGetsBeforeGrokOpen = countRequests('GET', AGENT_CLIENTS_ENDPOINT)
    await click(buttonByText(grokRow(), '管理账号'), 'Grok Build 管理账号（AgentClientPanel）')
    check(await waitFor(() => dialog() !== null && dialogTitle() === 'Grok Build 账号', 3000), 'Grok Build 账号管理弹窗打开')
    check(await waitFor(() => clientPanel(dialog(), 'grok-build') !== null, 3000), 'Grok Build 账号管理弹窗顶部渲染 [data-agent-client-panel="grok-build"]')
    check(await waitFor(() => dialog()?.querySelector('[data-external-agent-account="grok-main"]') !== null, 3000), 'Grok Build 账号行在统一弹窗中渲染')
    check(countRequests('GET', AGENT_CLIENTS_ENDPOINT) > agentClientsGetsBeforeGrokOpen, 'Grok 弹窗挂载时 GET /api/provider-agent-clients')
    const grokPanel = () => clientPanel(dialog(), 'grok-build')
    check(grokPanel()?.getAttribute('data-agent-client-compact') === 'false', 'Grok 弹窗内客户端面板 data-agent-client-compact="false"')
    const grokAccountEl = dialog()?.querySelector('[data-external-agent-account="grok-main"]') ?? null
    check(grokAccountEl !== null, 'Grok 弹窗渲染 grok-main 账号行')
    const grokAddButton = dialog()?.querySelector('button.ps-add[data-external-agent-add-account="true"]') ?? null
    check(grokAddButton !== null && grokAddButton.textContent.trim() === '添加账号', 'Grok Build 账号弹窗新增按钮统一为「添加账号」', dialog()?.textContent)
    check(grokPanel() !== null && grokAccountEl !== null && (grokPanel().compareDocumentPosition(grokAccountEl) & 4) !== 0, 'Grok 客户端面板在账号行之前渲染')
    checkPanelOnlyWithoutFallback(dialog(), 'grok-build', 'Grok Build 账号弹窗')
    checkAgentClientPanelShape(grokPanel(), 'Grok Build 账号弹窗')
    checkRemovedAgentUiCopy(dialog(), 'Grok Build 账号弹窗')
    check(grokPanel()?.querySelector('[data-client-effective-source="managed"]')?.textContent === '托管 v1.0.90', 'Grok 面板状态徽标显示托管 v1.0.90')
    check(grokPanel()?.getAttribute('data-client-locked-version') === '1.0.90', 'Grok 面板根节点带 data-client-locked-version="1.0.90"')
    check(grokPanel()?.getAttribute('data-client-integrity-mode') === 'npm', 'Grok 面板根节点带 data-client-integrity-mode="npm"')
    const grokPanelText = grokPanel()?.textContent ?? ''
    check(!grokPanelText.includes('npm 锁定版') && countTextOccurrences(grokPanelText, 'v1.0.90') === 1, 'Grok 面板仅以托管徽标展示 1 次 v1.0.90，不渲染 npm 锁定版文案', grokPanelText)
    check(
      clientAction(grokPanel(), 'refresh')?.textContent.trim() === '刷新'
        && clientAction(grokPanel(), 'uninstall')?.textContent.trim() === '卸载'
        && clientAction(grokPanel(), 'upgrade-latest')?.textContent.trim() === '升级最新',
      'Grok 面板提供「刷新」「卸载」「升级最新」精简操作',
      [...(grokPanel()?.querySelectorAll('.pah-clientActions button') ?? [])].map((button) => button.textContent).join(','),
    )
    const externalBeforeGrokRefresh = countRequests('GET', EXTERNAL_ENDPOINT)
    await click(clientAction(grokPanel(), 'refresh'), 'Grok 客户端面板重新检查')
    check(await waitFor(() => lastAgentClientPost('refresh', 'grok-build') !== undefined && countRequests('GET', EXTERNAL_ENDPOINT) > externalBeforeGrokRefresh, 3000), 'Grok 面板 refresh 触发 /api/provider-external-agents 刷新')
    check(sameBody(lastAgentClientPost('refresh', 'grok-build'), { action: 'refresh', provider: 'grok-build' }), 'Grok 面板 refresh 发送 {action:"refresh",provider:"grok-build"}', bodyDetail(lastAgentClientPost('refresh', 'grok-build')))
    check(grokPanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已刷新', 'Grok 面板 refresh 成功提示为「已刷新」')
    await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Grok Build 账号弹窗')
    check(await waitFor(() => dialog() === null, 2500), 'Grok Build 账号弹窗关闭')

    // --- 4e. install -> HTTP 409 SYSTEM_CONFLICT -> confirm takeover block -> synchronous takeover success ---
    await click(addTrigger(), '＋ 添加提供商（409 SYSTEM_CONFLICT 确认接管）')
    check(await waitFor(() => addPanel() !== null && catalogSelect()?.querySelector('option[value="amp"]') !== undefined, 3000), '409 场景：AddProviderDialog 打开且目录加载完成')
    await setSelect(catalogSelect(), 'amp', '409 场景选择 amp')
    const ampPanel = () => addPanel()?.querySelector('[data-agent-client-panel="amp"]') ?? null
    check(await waitFor(() => ampPanel() !== null && clientAction(ampPanel(), 'install') !== null, 3000), 'amp 初始 missing 时渲染安装按钮')
    check(ampPanel()?.getAttribute('data-agent-client-compact') === 'true', 'AddProviderDialog 中 amp 面板带 data-agent-client-compact="true"')
    checkPanelOnlyWithoutFallback(addPanel()?.querySelector('[data-external-agent-add="amp"]') ?? null, 'amp', 'AddProviderDialog amp')
    checkAgentClientPanelShape(ampPanel(), 'AddProviderDialog amp missing')
    const ampInstall = clientAction(ampPanel(), 'install')
    check(ampInstall?.textContent.trim() === '安装 v0.13.0', 'amp 安装按钮文案为「安装 v0.13.0」', ampInstall?.textContent)
    check(ampInstall?.classList.contains('ps-textBtn') === true && ampInstall?.classList.contains('accent') === true, 'amp 安装主操作使用 ps-textBtn accent 类', ampInstall?.className)
    check(clientAction(ampPanel(), 'refresh')?.textContent.trim() === '刷新', 'amp missing 状态提供精简「刷新」按钮')
    await click(ampInstall, '点击 amp 安装 v0.13.0（触发 409）')
    check(await waitFor(() => lastAgentClientPost('install', 'amp') !== undefined && ampPanel()?.querySelector('[data-client-confirm-takeover="true"]') !== null, 3000), 'install 收到 HTTP 409 SYSTEM_CONFLICT 后渲染 [data-client-confirm-takeover="true"]')
    check(sameBody(lastAgentClientPost('install', 'amp'), { action: 'install', provider: 'amp' }), 'install 请求体为 {action:"install",provider:"amp"}', bodyDetail(lastAgentClientPost('install', 'amp')))
    const ampConfirm = ampPanel()?.querySelector('[data-client-confirm-takeover="true"]') ?? null
    check(ampConfirm?.getAttribute('data-client-conflict') === 'system-installed', '确认接管区同时带 data-client-conflict="system-installed"')
    check(ampConfirm?.classList.contains('pah-clientConfirm') === true && ampConfirm?.getAttribute('role') === 'status' && !ampConfirm?.classList.contains('pah-clientAdopted'), '确认接管区 class=pah-clientConfirm 且 role=status，不使用旧 pah-clientAdopted')
    check(ampConfirm?.querySelector('[data-client-system-info]') === null, '确认接管区不渲染旧 [data-client-system-info] 容器')
    check(ampConfirm?.querySelector('.pah-clientConfirmInfo') !== null && (ampConfirm?.querySelector('.pah-clientConfirmInfo')?.textContent ?? '').includes('检测到本机 CLI'), '确认接管区以 .pah-clientConfirmInfo 展示「检测到本机 CLI」', ampConfirm?.querySelector('.pah-clientConfirmInfo')?.textContent)
    check(ampConfirm?.querySelector('code[data-client-system-path]')?.textContent === expectedAmpSystemBinary, '确认接管区以 code[data-client-system-path] 展示 409 返回的系统路径', ampConfirm?.querySelector('[data-client-system-path]')?.outerHTML)
    check(ampConfirm?.querySelector('span[data-client-system-version]')?.textContent === 'v0.13.0', '确认接管区展示 409 返回的系统版本 v0.13.0')
    check(!(ampConfirm?.textContent ?? '').includes('确认改用独立托管版') && !(ampConfirm?.textContent ?? '').includes('官方 HTTPS 下载'), '确认接管区不渲染已删除的确认说明长文案', ampConfirm?.textContent)
    check(ampPanel()?.getAttribute('data-client-adopted') === null, '确认接管状态下根节点不标记 data-client-adopted')
    checkAgentClientPanelShape(ampPanel(), 'addProviderDialog amp 409 确认态')
    const ampConfirmTakeover = ampConfirm?.querySelector('[data-client-action="takeover"]') ?? null
    check(ampConfirmTakeover?.classList.contains('ps-textBtn') === true && ampConfirmTakeover?.classList.contains('accent') === true && !ampConfirmTakeover?.classList.contains('pah-outlineButton'), '确认接管按钮使用 ps-textBtn accent 类而非 pah-outlineButton', ampConfirmTakeover?.className)
    check(ampConfirmTakeover?.textContent.trim() === '改用托管版 v0.13.0', '确认接管按钮文案为「改用托管版 v0.13.0」', ampConfirmTakeover?.textContent)
    const ampConfirmCancel = buttonByText(ampConfirm, '取消') ?? null
    check(ampConfirmCancel !== null && ampConfirmCancel.getAttribute('data-client-action') === null && ampConfirmCancel.classList.contains('ps-textBtn') === true, '确认接管区取消按钮无 data-client-action 且使用 ps-textBtn 类', ampConfirmCancel?.outerHTML)
    check(ampPanel()?.querySelector('[data-client-notice="error"]')?.textContent === '检测到系统已安装该客户端，请确认接管或继续使用系统安装。（错误码：SYSTEM_CONFLICT）', '409 错误提示展示 Host error 与错误码 SYSTEM_CONFLICT', ampPanel()?.querySelector('[data-client-notice="error"]')?.textContent)
    check(clientAction(ampPanel(), 'install') === null && clientAction(ampPanel(), 'refresh') === null, '确认接管状态不显示 install / refresh 按钮')
    await click(ampConfirmTakeover, 'amp 确认改用托管版')
    check(await waitFor(() => lastAgentClientPost('takeover', 'amp') !== undefined && ampPanel()?.querySelector('[data-client-confirm-takeover="true"]') === null && ampPanel()?.querySelector('[data-client-effective-source="managed"]') !== null, 3000), '点击确认接管发送 takeover 并切到 managed 状态')
    check(sameBody(lastAgentClientPost('takeover', 'amp'), { action: 'takeover', provider: 'amp' }), '确认接管请求体为 {action:"takeover",provider:"amp"}', bodyDetail(lastAgentClientPost('takeover', 'amp')))
    check(ampPanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已切换为托管版', '非 accepted 接管成功提示为「已切换为托管版」', ampPanel()?.querySelector('[data-client-notice="ok"]')?.textContent)
    check(ampPanel()?.querySelector('[data-client-effective-source="managed"]')?.textContent === '托管 v0.13.0', '同步接管成功后状态徽标显示托管 v0.13.0')
    check(ampPanel()?.querySelector('[data-client-conflict="system-installed"]') === null && clientAction(ampPanel(), 'takeover') === null, '同步接管成功后确认区与 takeover 按钮移除')
    check(
      clientAction(ampPanel(), 'use-system')?.textContent.trim() === '切回本机'
        && clientAction(ampPanel(), 'uninstall')?.textContent.trim() === '卸载'
        && clientAction(ampPanel(), 'refresh')?.textContent.trim() === '刷新',
      '同步接管成功后提供「切回本机」「卸载」「刷新」精简操作',
      [...(ampPanel()?.querySelectorAll('.pah-clientActions button') ?? [])].map((button) => button.textContent).join(','),
    )
    checkAgentClientPanelShape(ampPanel(), 'AddProviderDialog amp 接管后')
    await click(buttonByText(addPanel(), '取消'), '关闭 409 确认接管 AddProviderDialog')
    check(await waitFor(() => addPanel() === null, 2000), '409 确认接管 AddProviderDialog 关闭')

    // --- 4f. Unified Antigravity 账号弹窗: top panel, version dedupe, auto adoption, mutation refreshes unified store ---
    const googleExternalBeforeOpen = countRequests('GET', EXTERNAL_ENDPOINT)
    await click(buttonByText(googleRow(), '管理账号'), 'Antigravity 账号管理入口')
    check(await waitFor(() => dialog() !== null && dialogTitle() === 'Antigravity 账号', 3000), 'Antigravity 账号弹窗打开')
    check(await waitFor(() => clientPanel(dialog(), 'google-ai-plan') !== null, 3000), 'Antigravity 账号弹窗顶部渲染 [data-agent-client-panel="google-ai-plan"]')
    const googlePanel = () => clientPanel(dialog(), 'google-ai-plan')
    check(googlePanel()?.getAttribute('data-agent-client-compact') === 'false', 'Antigravity 账号弹窗中客户端面板 data-agent-client-compact="false"')
    check(await waitFor(() => googlePanel()?.querySelector('[data-client-effective-source="system"]')?.textContent === '本机 v1.6.4', 3000), 'Antigravity 面板状态徽标显示「本机 v1.6.4」', googlePanel()?.querySelector('[data-client-effective-source="system"]')?.textContent)
    const googleSource = googlePanel()?.querySelector('[data-client-effective-source="system"]') ?? null
    check(googleSource?.classList.contains('ps-tag') === true && googleSource?.classList.contains('ps-ok') === true, 'Antigravity 自动接管徽标 class 含 ps-tag 与 ps-ok')
    checkPanelOnlyWithoutFallback(dialog(), 'google-ai-plan', 'Antigravity 账号弹窗')
    checkAgentClientPanelShape(googlePanel(), 'Antigravity 账号弹窗')
    checkRemovedAgentUiCopy(dialog(), 'Antigravity 账号弹窗')
    check(googlePanel()?.getAttribute('data-client-integrity-mode') === 'sha512', 'Antigravity 面板根节点带 data-client-integrity-mode="sha512"')
    check(googlePanel()?.getAttribute('data-client-locked-version') === '1.6.4', 'Antigravity 面板根节点带 data-client-locked-version="1.6.4"')
    check(googlePanel()?.getAttribute('data-client-adopted') === 'system', 'Antigravity 自动接管在面板根节点标记 data-client-adopted="system"')
    check(googlePanel()?.querySelector('[data-client-system-info]') === null && googlePanel()?.querySelector('[data-client-system-version]') === null, 'Antigravity 面板不渲染独立 adopted 信息区或重复系统版本元素')
    check(googlePanel()?.querySelector('div.pah-clientPath[data-client-system-path]')?.textContent === expectedAgyBinary, 'Antigravity 面板以 div.pah-clientPath[data-client-system-path] 展示系统 agy.exe 路径', googlePanel()?.querySelector('.pah-clientPath')?.textContent)
    const googlePanelText = googlePanel()?.textContent ?? ''
    check(countTextOccurrences(googlePanelText, 'v1.6.4') === 1, 'Antigravity 自动接管面板文本 v1.6.4 仅出现 1 次（本机徽标）', googlePanelText)
    check(googlePanel()?.querySelector('[data-client-conflict="system-installed"]') === null, 'Antigravity 自动接管状态不渲染 conflict 横幅')
    check(googlePanel()?.querySelector('[data-client-action="install"]') === null && googlePanel()?.querySelector('[data-client-action="refresh"]') === null, 'Antigravity 自动接管状态无 install / refresh 按钮')
    const googleTakeover = clientAction(googlePanel(), 'takeover')
    check(
      googleTakeover?.classList.contains('ps-textBtn') === true
        && googleTakeover?.classList.contains('accent') === true
        && !googleTakeover?.classList.contains('pah-outlineButton')
        && googleTakeover?.textContent.trim() === '改用托管版',
      'Antigravity 面板提供不重复版本号的「改用托管版」ps-textBtn accent 按钮',
      `${googleTakeover?.className} :: ${googleTakeover?.textContent}`,
    )
    const googleDialogBox = dialog()
    const googleAccountsEl = googleDialogBox?.querySelector('.ps-accountsDialog') ?? null
    check(googleAccountsEl !== null && googleDialogBox?.textContent.includes('google@example.com'), 'Antigravity 账号行仍在弹窗内渲染')
    check(googlePanel() !== null && googleAccountsEl !== null && (googlePanel().compareDocumentPosition(googleAccountsEl) & 4) !== 0, 'Antigravity 客户端面板位于账号列表之前的顶部区域')
    const googleAccountsBeforeMutation = countRequests('GET', EXTERNAL_ENDPOINT)
    await click(googleTakeover, 'Antigravity 改用托管版')
    check(await waitFor(() => lastAgentClientPost('takeover', 'google-ai-plan') !== undefined && googlePanel()?.querySelector('[data-client-effective-source="managed"]') !== null, 3000), 'Antigravity takeover 后切到托管版状态')
    check(sameBody(lastAgentClientPost('takeover', 'google-ai-plan'), { action: 'takeover', provider: 'google-ai-plan' }), 'Antigravity takeover 请求体为 {action:"takeover",provider:"google-ai-plan"}', bodyDetail(lastAgentClientPost('takeover', 'google-ai-plan')))
    check(googlePanel()?.querySelector('[data-client-notice="ok"]')?.textContent === '已切换为托管版', 'Antigravity 接管成功提示为「已切换为托管版」', googlePanel()?.querySelector('[data-client-notice="ok"]')?.textContent)
    check(googlePanel()?.querySelector('[data-client-effective-source="managed"]')?.textContent === '托管 v1.6.4', 'Antigravity 接管后状态徽标显示托管 v1.6.4')
    check(countTextOccurrences(googlePanel()?.textContent ?? '', 'v1.6.4') === 1, 'Antigravity 接管后面板文本 v1.6.4 仅出现 1 次（托管徽标）', googlePanel()?.textContent)
    check(await waitFor(() => countRequests('GET', EXTERNAL_ENDPOINT) > googleAccountsBeforeMutation, 2500), 'Antigravity 客户端变更触发 /api/provider-external-agents 刷新', `${googleAccountsBeforeMutation} -> ${countRequests('GET', EXTERNAL_ENDPOINT)}`)
    check(googlePanel()?.getAttribute('data-client-adopted') === null && googlePanel()?.querySelector('[data-client-confirm-takeover="true"]') === null, 'Antigravity 接管后根节点 adopted 标记与 confirm 区移除')
    check(
      clientAction(googlePanel(), 'use-system')?.textContent.trim() === '切回本机'
        && clientAction(googlePanel(), 'uninstall')?.textContent.trim() === '卸载'
        && clientAction(googlePanel(), 'refresh')?.textContent.trim() === '刷新',
      'Antigravity 接管后提供「切回本机」「卸载」「刷新」精简操作',
      [...(googlePanel()?.querySelectorAll('.pah-clientActions button') ?? [])].map((button) => button.textContent).join(','),
    )
    checkAgentClientPanelShape(googlePanel(), 'Antigravity 接管后')

    // --- 4f-accounts. Unified Antigravity account rows: rename / test / activate / remove ---
    const googleAccountRows = () => [...(dialog()?.querySelectorAll('[data-external-agent-account]') ?? [])]
    const googleAccountRow = (id) => dialog()?.querySelector(`[data-external-agent-account="${id}"]`) ?? null
    const googleAccountAction = (id, action) => googleAccountRow(id)?.querySelector(`[data-external-agent-action="${action}"]`) ?? null
    const googleAccountIsActive = (id) => googleAccountRow(id)?.querySelector('.ps-accountIdentity .ps-tag.ps-ok')?.textContent === '当前'
    const checkNoGoogleSyncControls = (label) => {
      const box = dialog()
      check(!(box?.textContent ?? '').includes('同步本机登录'), `${label}: 不出现「同步本机登录」字样`, box?.textContent)
    }
    check(
      await waitFor(() => googleAccountRow('google-host') !== null && googleAccountRow('google-isolated') !== null && googleAccountRows().length === 2, 2500),
      'Antigravity 弹窗渲染同步本机账号与隔离账号两行',
      dialog()?.textContent,
    )
    const googleRowTagTexts = googleAccountRows().flatMap((row) => [...row.querySelectorAll('.ps-tag')].map((tag) => tag.textContent.trim()))
    check(!googleRowTagTexts.includes('系统'), 'Antigravity 账号行不再显示「系统」只读标签', JSON.stringify(googleRowTagTexts))
    check(
      googleAccountRows().every((row) => ['rename', 'test', 'remove-account'].every((action) => row.querySelector(`[data-external-agent-action="${action}"]`) !== null)),
      'Antigravity 每个账号行均提供重命名、测试连接、移除按钮',
    )
    check(
      googleAccountAction('google-host', 'activate') === null && googleAccountAction('google-isolated', 'activate')?.textContent.trim() === '设为当前',
      'Antigravity 当前账号不显示设为当前，非当前账号显示设为当前',
    )
    check(
      googleAccountRow('google-isolated')?.querySelector('.ps-accountName')?.textContent === '工作账号'
        && googleAccountRow('google-isolated')?.textContent.includes('iso@example.com'),
      'Antigravity 别名优先显示，同时在行内保留邮箱说明',
      googleAccountRow('google-isolated')?.textContent,
    )
    const googleAddButton = buttonByText(dialog(), '添加账号')
    check(
      googleAddButton !== null && googleAddButton.classList.contains('ps-add') === true,
      'Antigravity 账号弹窗新增按钮统一为「添加账号」',
      googleAddButton?.outerHTML,
    )
    checkNoGoogleSyncControls('Antigravity 账号非空状态')

    // Rename cancel.
    await click(googleAccountAction('google-host', 'rename'), '重命名 google-host')
    const hostRenameInput = () => googleAccountRow('google-host')?.querySelector('input[aria-label="账号名称"]') ?? null
    check(hostRenameInput()?.value === 'google@example.com', '行内重命名输入框预填当前显示名', hostRenameInput()?.value)
    check(googleAccountPostsFor('rename', 'google-host').length === 0, '打开重命名输入框不会发送 rename POST')
    await setInput(hostRenameInput(), '不会保存', '取消重命名输入')
    await click(buttonByText(googleAccountRow('google-host'), '取消'), '取消重命名 google-host')
    check(
      hostRenameInput() === null && googleAccountRow('google-host')?.querySelector('.ps-accountName')?.textContent === 'google@example.com',
      '取消行内重命名关闭输入框并保持原账号名称',
      googleAccountRow('google-host')?.textContent,
    )
    check(googleAccountPostsFor('rename', 'google-host').length === 0, '取消重命名不发送 rename POST')

    // Rename save via Enter.
    await click(googleAccountAction('google-host', 'rename'), '重命名 google-host')
    await setInput(hostRenameInput(), 'Work Host', '重命名输入 Work Host')
    await act(async () => {
      hostRenameInput()?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await flush(4)
    check(
      await waitFor(() => googleAccountRow('google-host')?.querySelector('.ps-accountName')?.textContent === 'Work Host' && hostRenameInput() === null, 2500),
      '重命名输入框按 Enter 提交并更新账号显示名',
      googleAccountRow('google-host')?.textContent,
    )
    check(
      sameBody(lastGoogleAccountPost('rename', 'google-host'), { action: 'rename', provider: 'google-ai-plan', accountId: 'google-host', label: 'Work Host' }),
      'Enter 重命名发送统一 rename 请求',
      bodyDetail(lastGoogleAccountPost('rename', 'google-host')),
    )
    check(dialog()?.textContent.includes('账号已重命名为「Work Host」'), '重命名成功提示展示新名称', dialog()?.textContent)
    check(googleAccountRow('google-host')?.textContent.includes('google@example.com'), '别名重命名后行内仍展示原邮箱', googleAccountRow('google-host')?.textContent)

    // Rename save via button on the isolated row.
    await click(googleAccountAction('google-isolated', 'rename'), '重命名 google-isolated')
    const isoRenameInput = () => googleAccountRow('google-isolated')?.querySelector('input[aria-label="账号名称"]') ?? null
    check(isoRenameInput()?.value === '工作账号', '隔离账号重命名输入框预填 alias', isoRenameInput()?.value)
    await setInput(isoRenameInput(), 'Iso Renamed', '重命名输入 Iso Renamed')
    await click(buttonByText(googleAccountRow('google-isolated'), '保存'), '保存重命名 google-isolated')
    check(
      await waitFor(() => googleAccountRow('google-isolated')?.querySelector('.ps-accountName')?.textContent === 'Iso Renamed' && isoRenameInput() === null, 2500),
      '重命名保存按钮更新隔离账号显示名',
      googleAccountRow('google-isolated')?.textContent,
    )

    // Test success with "测试中…" and success notice.
    const hostTestPostsBefore = googleAccountPostsFor('test', 'google-host').length
    await click(googleAccountAction('google-host', 'test'), '测试 google-host')
    check(
      googleAccountAction('google-host', 'test')?.textContent.trim() === '测试中…' && googleAccountAction('google-host', 'test')?.disabled === true,
      '测试进行中按钮文案为「测试中…」且禁用',
      googleAccountAction('google-host', 'test')?.outerHTML,
    )
    check(
      await waitFor(() => googleAccountPostsFor('test', 'google-host').length === hostTestPostsBefore + 1 && dialog()?.textContent.includes('google@example.com') && dialog()?.textContent.includes('42 ms'), 3000),
      '测试成功提示展示邮箱与耗时',
      dialog()?.textContent,
    )
    check(googleAccountAction('google-host', 'test')?.textContent.trim() === '测试连接', '测试完成后按钮恢复为「测试连接」', googleAccountAction('google-host', 'test')?.textContent)

    // Test failure notice and "测试中…" recovery on the isolated row.
    await click(googleAccountAction('google-isolated', 'test'), '测试 google-isolated')
    check(
      await waitFor(() => lastGoogleAccountPost('test', 'google-isolated') !== undefined && dialog()?.textContent.includes('agy 登录状态检测未通过'), 3000),
      '测试失败提示展示 Host 返回的错误文本',
      dialog()?.textContent,
    )
    check(googleAccountAction('google-isolated', 'test')?.textContent.trim() === '测试连接', '测试失败后按钮恢复为「测试连接」', googleAccountAction('google-isolated', 'test')?.textContent)

    // Activate non-current, then switch back.
    await click(googleAccountAction('google-isolated', 'activate'), '设为当前 google-isolated')
    check(
      await waitFor(() => googleAccountIsActive('google-isolated') && googleAccountAction('google-host', 'activate') !== null && googleAccountAction('google-isolated', 'activate') === null, 2500),
      '设为当前将 active 切到 google-isolated，并在原当前行显示设为当前',
    )
    await click(googleAccountAction('google-host', 'activate'), '设为当前 google-host')
    check(
      await waitFor(() => googleAccountIsActive('google-host') && googleAccountAction('google-host', 'activate') === null && googleAccountAction('google-isolated', 'activate') !== null, 2500),
      '切回 google-host 为当前账号',
    )

    // Remove synced host row: other row remains, dismissed host email is recorded.
    await click(googleAccountAction('google-host', 'remove-account'), '移除 google-host')
    check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="google-host"]') !== null, 2000), '移除当前默认 Antigravity 账号 google-host 时弹出确认条')
    await click(dialog()?.querySelector('[data-confirm-remove-submit="google-host"]') ?? null, '确认移除 google-host')
    check(
      await waitFor(() => googleAccountRow('google-host') === null && googleAccountRow('google-isolated') !== null && googleAccountsState.dismissedHostEmails.includes('google@example.com'), 3000),
      '移除同步本机账号后其行消失，记录的 dismissed 邮箱阻止立即回流',
      JSON.stringify(googleAccountsState),
    )
    check(dialog()?.textContent.includes('已移除账号'), '移除账号成功提示展示', dialog()?.textContent)
    check(googleAccountRow('google-isolated') !== null && googleAccountIsActive('google-isolated'), '移除当前账号后剩余首账号成为当前', dialog()?.textContent)

    // Remove last row: empty state with "暂无账号" and no sync-host surface.
    await click(googleAccountAction('google-isolated', 'remove-account'), '移除 google-isolated')
    check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="google-isolated"]') !== null, 2000), '移除最后一个 Antigravity 账号 google-isolated 时弹出确认条')
    await click(dialog()?.querySelector('[data-confirm-remove-submit="google-isolated"]') ?? null, '确认移除 google-isolated')
    check(
      await waitFor(() => googleAccountsState.accounts.length === 0 && (dialog()?.textContent ?? '').includes('暂无账号') && dialog()?.querySelector('[data-external-agent-account]') === null, 3000),
      '移除全部账号后显示「暂无账号」空态且无账号行',
      dialog()?.textContent,
    )
    check(dialog()?.querySelector('.ps-accountsDialog') === null, 'Antigravity 空态不渲染账号列表容器')
    check(buttonByText(dialog(), '添加账号')?.classList.contains('ps-add') === true, 'Antigravity 空态仍提供「添加账号」按钮', dialog()?.textContent)
    checkNoGoogleSyncControls('Antigravity 空态')

    // Reopen the modal: dismissed host account is not re-added.
    await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Antigravity 账号弹窗以验证移除后重新打开')
    check(await waitFor(() => dialog() === null, 2500), '移除全部账号后关闭 Antigravity 弹窗')
    await click(buttonByText(googleRow(), '管理账号'), '重新打开 Antigravity 账号弹窗')
    check(
      await waitFor(() => dialog() !== null && dialogTitle() === 'Antigravity 账号' && clientPanel(dialog(), 'google-ai-plan') !== null, 3000),
      '重新打开 Antigravity 账号弹窗',
    )
    check(
      await waitFor(() => (dialog()?.textContent ?? '').includes('暂无账号') && googleAccountRow('google-host') === null && googleAccountsState.accounts.length === 0, 2500),
      '移除同步账号后重新打开「暂无账号」空态保持',
      dialog()?.textContent,
    )
    check(buttonByText(dialog(), '添加账号')?.classList.contains('ps-add') === true, '重新打开后的 Antigravity 空态仍提供「添加账号」按钮', dialog()?.textContent)
    checkNoGoogleSyncControls('Antigravity 重新打开后的空态')
    await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Antigravity 账号弹窗')
    check(await waitFor(() => dialog() === null, 2500), 'Antigravity 账号弹窗关闭')
    check(domErrors.length === 0, 'AgentClientPanel 全流程不产生 window error', JSON.stringify(domErrors))
    window.removeEventListener('error', onWindowError)
  }

  // =======================================================================
  // 5. Duplicate-account reminders across all four login surfaces
  // =======================================================================
  const duplicateReminder = (label) => `账号「${label}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`

  // --- 5a. Antigravity: manual code input + fallback are replaced by duplicate alert; retry and terminal close ---
  googleAccountsState.accounts = [{
    id: 'google-existing', label: 'existing@example.com', rawLabel: 'existing@example.com', alias: '',
    email: 'existing@example.com', source: 'synced', active: true, system: false, ready: true,
  }]
  googleAccountsState.active = 'google-existing'
  googleAccountsState.hostEmail = ''
  googleAccountsState.dismissedHostEmails = []
  googleAccountsState.hostSyncAvailable = false
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(await waitFor(() => googleRow()?.textContent.includes('1 个账号'), 3000), 'Antigravity 主列表刷新为 1 个账号')
  await click(buttonByText(googleRow(), '管理账号'), 'Antigravity 管理账号（duplicate 场景）')
  check(
    await waitFor(() => dialog() !== null && dialog()?.querySelector('[data-external-agent-account="google-existing"]') !== null, 3000),
    'Antigravity duplicate 场景：账号弹窗打开并加载已有账号',
  )
  await click(buttonByText(dialog(), '添加账号'), 'Antigravity 添加账号（manual duplicate）')
  const googleLoginModal = () => document.querySelector('[data-external-agent-login-modal="google-ai-plan"]')
  const googleCodeInput = () => googleLoginModal()?.querySelector('[data-external-agent-manual-code="true"]') ?? null
  check(
    await waitFor(() => googleCodeInput() !== null && googleLoginModal()?.querySelector('.pah-loginFallback') !== null, 3000),
    'Antigravity manual 登录等待态展示授权码输入框和「未弹出？重新打开」',
    googleLoginModal()?.outerHTML?.slice(0, 600),
  )
  await setInput(googleCodeInput(), 'fixture-google-code', 'Antigravity 授权码输入')
  await click(googleLoginModal()?.querySelector('[data-external-agent-manual-submit="true"]'), 'Antigravity 提交授权码（返回 duplicate）')
  const googleDuplicateAlert = () => googleLoginModal()?.querySelector('[data-external-agent-login-status="duplicate"]') ?? null
  check(await waitFor(() => googleDuplicateAlert() !== null, 3000), 'Antigravity duplicate 响应触发 duplicate 提醒')
  const googleAlert = googleDuplicateAlert()
  check(
    googleAlert?.tagName === 'P' && googleAlert?.getAttribute('role') === 'alert' && googleAlert?.classList.contains('pa-error') === true,
    'Antigravity duplicate 提醒为 role=alert 的错误段落',
    googleAlert?.outerHTML,
  )
  check(
    googleAlert?.textContent === duplicateReminder('existing@example.com'),
    'Antigravity duplicate 提醒文案来自 Host error',
    googleAlert?.textContent,
  )
  check(
    googleCodeInput() === null && googleLoginModal()?.querySelector('.pah-loginFallback') === null,
    'Antigravity duplicate 终态隐藏授权码输入框和「未弹出？重新打开」fallback',
    googleLoginModal()?.textContent,
  )
  check(
    googleLoginModal()?.querySelector('[data-external-agent-login-retry="true"]')?.textContent === '重试'
      && buttonByText(googleLoginModal(), '关闭') != null,
    'Antigravity duplicate 终态提供「重试」与「关闭」按钮',
    googleLoginModal()?.textContent,
  )
  check(googleLoginState.startCalls === 1 && googleLoginState.submitCalls === 1, 'Antigravity duplicate 首次启动与提交各请求一次', JSON.stringify(googleLoginState))
  await click(googleLoginModal()?.querySelector('[data-external-agent-login-retry="true"]'), 'Antigravity duplicate 点击「重试」')
  check(
    await waitFor(() => googleLoginState.startCalls === 2 && googleCodeInput() !== null && googleLoginModal()?.querySelector('[data-external-agent-login-status="waiting"]') !== null, 2500),
    'Antigravity 点击重试重新发起 login-flow-start 并回到等待授权码界面',
    JSON.stringify(googleLoginState),
  )
  await setInput(googleCodeInput(), 'fixture-google-code-2', 'Antigravity 重试后输入授权码')
  await click(googleLoginModal()?.querySelector('[data-external-agent-manual-submit="true"]'), 'Antigravity 重试后提交授权码（再次 duplicate）')
  check(await waitFor(() => googleDuplicateAlert() !== null && googleLoginState.submitCalls === 2, 3000), 'Antigravity 重试后再次收到 duplicate 提醒')
  await click(buttonByText(googleLoginModal(), '关闭'), 'Antigravity duplicate 点击「关闭」')
  check(await waitFor(() => googleLoginModal() === null, 2000), 'Antigravity duplicate 点击关闭后弹窗消失')
  check(googleLoginState.cancelCalls === 0, 'Antigravity duplicate 点击关闭不发送 login-flow-cancel', JSON.stringify(googleLoginState))
  check(googleAccountsState.accounts.length === 1 && googleAccountsState.accounts[0].id === 'google-existing', 'Antigravity duplicate 不新增重复账号行', JSON.stringify(googleAccountsState.accounts))
  await click(dialog()?.querySelector('.pa-close'), '关闭 Antigravity 账号弹窗（duplicate 场景）')
  check(await waitFor(() => dialog() === null, 2500), 'Antigravity duplicate 场景完成后关闭账号弹窗')

  // --- 5b. Grok Build: device code row hidden on duplicate; retry restarts login and close is terminal ---
  const grokAccountCountBefore = grokStatusFixture.accounts.length
  await click(buttonByText(grokRow(), '管理账号'), 'Grok Build 管理账号（duplicate 场景）')
  check(await waitFor(() => dialog() !== null && dialogTitle() === 'Grok Build 账号', 3000), 'Grok duplicate 场景：账号弹窗打开')
  await click(dialog()?.querySelector('button.ps-add[data-external-agent-add-account="true"]'), 'Grok 添加账号（duplicate 场景）')
  const grokLoginModal = () => document.querySelector('[data-external-agent-login-modal="grok-build"]')
  const grokDeviceCodeRow = () => grokLoginModal()?.querySelector('[data-external-agent-device-code="true"]') ?? null
  check(
    await waitFor(() => grokLoginModal()?.querySelector('[data-external-agent-login-status="waiting"]') !== null && grokDeviceCodeRow()?.textContent === 'GROK-1234', 3000),
    'Grok 等待态展示设备码 GROK-1234',
    grokLoginModal()?.textContent,
  )
  const grokDuplicateAlert = () => grokLoginModal()?.querySelector('[data-external-agent-login-status="duplicate"]') ?? null
  check(await waitFor(() => grokDuplicateAlert() !== null, 3500), 'Grok login-flow-status duplicate 触发 duplicate 提醒')
  const grokAlert = grokDuplicateAlert()
  check(
    grokAlert?.tagName === 'P' && grokAlert?.getAttribute('role') === 'alert' && grokAlert?.classList.contains('pa-error') === true,
    'Grok duplicate 提醒为 role=alert 的错误段落',
    grokAlert?.outerHTML,
  )
  check(grokAlert?.textContent === duplicateReminder('Grok Existing'), 'Grok duplicate 提醒文案来自 Host error', grokAlert?.textContent)
  check(
    grokDeviceCodeRow() === null && grokLoginModal()?.querySelector('.pah-loginCodeRow') === null,
    'Grok duplicate 终态隐藏设备码行',
    grokLoginModal()?.textContent,
  )
  check(
    grokLoginModal()?.querySelector('[data-external-agent-login-retry="true"]')?.textContent === '重试'
      && buttonByText(grokLoginModal(), '关闭') != null,
    'Grok duplicate 终态提供「重试」与「关闭」按钮',
    grokLoginModal()?.textContent,
  )
  check(grokLoginState.startCalls === 1 && grokLoginState.statusCalls >= 1, 'Grok duplicate 首次 login-flow-start 与 login-flow-status 已调用', JSON.stringify(grokLoginState))
  await click(grokLoginModal()?.querySelector('[data-external-agent-login-retry="true"]'), 'Grok duplicate 点击「重试」')
  check(
    await waitFor(() => grokLoginState.startCalls === 2 && grokDeviceCodeRow()?.textContent === 'GROK-1234' && grokLoginModal()?.querySelector('[data-external-agent-login-status="waiting"]') !== null, 2500),
    'Grok 点击重试重新发起 login-flow-start 并重新展示设备码',
    JSON.stringify(grokLoginState),
  )
  check(await waitFor(() => grokDuplicateAlert() !== null && grokLoginState.statusCalls >= 2, 3500), 'Grok 重试后再次收到 duplicate 提醒')
  await click(buttonByText(grokLoginModal(), '关闭'), 'Grok duplicate 点击「关闭」')
  check(await waitFor(() => grokLoginModal() === null, 2000), 'Grok duplicate 点击关闭后弹窗消失')
  check(grokLoginState.cancelCalls === 0, 'Grok duplicate 点击关闭不发送 login-flow-cancel', JSON.stringify(grokLoginState))
  check(grokStatusFixture.accounts.length === grokAccountCountBefore, 'Grok duplicate 不新增重复账号', JSON.stringify(grokStatusFixture.accounts))
  await click(dialog()?.querySelector('.pa-close'), '关闭 Grok Build 账号弹窗（duplicate 场景）')
  check(await waitFor(() => dialog() === null, 2500), 'Grok duplicate 场景完成后关闭账号弹窗')

  // --- 5c. External Agent (CodeBuddy): duplicate alert; retry omits unsaved temporary accountId; close is terminal ---
  loginFlowDuplicate = true
  const codebuddyAccountsBefore = serverStore.providers.codebuddy.accounts.length
  const codebuddyAccountIdsBefore = serverStore.providers.codebuddy.accounts.map((account) => account.id)
  await click(mainRow('codebuddy')?.querySelector('[data-external-agent-manage="codebuddy"]'), 'CodeBuddy 管理账号（duplicate 场景）')
  check(await waitFor(() => dialog() !== null && dialogTitle() === 'CodeBuddy / WorkBuddy Code 账号', 3000), 'CodeBuddy duplicate 场景：账号弹窗打开')
  const cbLoginModal = () => document.querySelector('[data-external-agent-login-modal="codebuddy"]')
  const cbDuplicateAddButton = dialog()?.querySelector('button.ps-add[data-external-agent-add-account="true"]') ?? null
  check(cbDuplicateAddButton !== null && dialog()?.querySelector('[data-external-agent-account-label="true"]') === null, 'CodeBuddy duplicate 场景使用操作栏添加按钮且无内联备注输入')
  await click(cbDuplicateAddButton, 'CodeBuddy 添加账号（duplicate 场景）')
  check(await waitFor(() => cbLoginModal()?.querySelector('[data-external-agent-login-method="external"]') !== null, 3000), 'CodeBuddy 登录方式弹窗打开（duplicate 场景）')
  const cbDuplicateNewLabel = cbLoginModal()?.querySelector('input[data-external-agent-new-label="true"]') ?? null
  check(cbDuplicateNewLabel !== null && cbDuplicateNewLabel.value === '', 'CodeBuddy duplicate 场景 choose 弹窗提供空的账号备注输入框')
  await setInput(cbDuplicateNewLabel, 'Duplicate CB', 'CodeBuddy duplicate 备注输入')
  await click(cbLoginModal()?.querySelector('[data-external-agent-login-method="external"]'), 'CodeBuddy 选择 external 登录（duplicate 场景）')
  const codebuddyDuplicateAlert = () => cbLoginModal()?.querySelector('[data-external-agent-login-status="duplicate"]') ?? null
  check(await waitFor(() => codebuddyDuplicateAlert() !== null, 4000), 'CodeBuddy login-flow-status duplicate 触发 data-external-agent-login-status="duplicate" 提醒')
  const cbAlert = codebuddyDuplicateAlert()
  check(
    cbAlert?.tagName === 'P' && cbAlert?.getAttribute('role') === 'alert' && cbAlert?.classList.contains('pa-error') === true
      && cbAlert?.getAttribute('data-external-agent-login-error') === 'true',
    'CodeBuddy duplicate 提醒为 role=alert 的错误段落',
    cbAlert?.outerHTML,
  )
  check(cbAlert?.textContent === duplicateReminder('CodeBuddy Existing'), 'CodeBuddy duplicate 提醒文案来自 Host error', cbAlert?.textContent)
  check(
    cbLoginModal()?.querySelector('[data-external-agent-device-code="true"]') === null
      && cbLoginModal()?.querySelector('[data-external-agent-auth-url="true"]') === null
      && !(cbLoginModal()?.textContent ?? '').includes('未弹出？重新打开'),
    'CodeBuddy duplicate 终态隐藏设备码行与授权链接',
    cbLoginModal()?.textContent,
  )
  check(
    cbLoginModal()?.querySelector('[data-external-agent-login-retry="true"]')?.textContent === '重试'
      && buttonByText(cbLoginModal(), '关闭') != null,
    'CodeBuddy duplicate 终态提供「重试」与「关闭」按钮',
    cbLoginModal()?.textContent,
  )
  const duplicateStartPost = lastPost('login-flow-start', 'codebuddy')
  check(
    duplicateStartPost?.body?.accountId === undefined && duplicateStartPost?.body?.label === 'Duplicate CB' && duplicateStartPost?.body?.methodId === 'external',
    'CodeBuddy duplicate 起始请求不携带 accountId，仅带新账号备注与 methodId',
    bodyDetail(duplicateStartPost),
  )
  check(
    accountRow('cb-oauth-temp-2') === null
      && serverStore.providers.codebuddy.accounts.length === codebuddyAccountsBefore
      && !serverStore.providers.codebuddy.accounts.some((account) => account.id === 'cb-oauth-temp-2'),
    'CodeBuddy duplicate 不把未落库临时 accountId cb-oauth-temp-2 写入账号列表',
    JSON.stringify(serverStore.providers.codebuddy.accounts),
  )
  await click(cbLoginModal()?.querySelector('[data-external-agent-login-retry="true"]'), 'CodeBuddy duplicate 点击「重试」')
  check(await waitFor(() => lastPost('login-flow-start', 'codebuddy') !== duplicateStartPost && cbLoginModal()?.querySelector('[data-external-agent-login-status="waiting"]') !== null, 2500), 'CodeBuddy 点击重试重新发起 login-flow-start 并进入等待态')
  const retryStartPost = lastPost('login-flow-start', 'codebuddy')
  check(
    sameBody(retryStartPost, { action: 'login-flow-start', provider: 'codebuddy', label: 'Duplicate CB', methodId: 'external' }),
    'CodeBuddy duplicate 重试不传未落库的临时 accountId',
    bodyDetail(retryStartPost),
  )
  check(await waitFor(() => codebuddyDuplicateAlert() !== null, 4000), 'CodeBuddy 重试后再次收到 duplicate 提醒')
  check(
    accountRow('cb-oauth-temp-2') === null && serverStore.providers.codebuddy.accounts.length === codebuddyAccountsBefore
      && JSON.stringify(serverStore.providers.codebuddy.accounts.map((account) => account.id)) === JSON.stringify(codebuddyAccountIdsBefore),
    'CodeBuddy duplicate 重试和终态仍不新增重复账号',
    JSON.stringify(serverStore.providers.codebuddy.accounts),
  )
  const cancelCallsBeforeCbClose = loginFlowCancelCalls
  await click(buttonByText(cbLoginModal(), '关闭'), 'CodeBuddy duplicate 点击「关闭」')
  check(await waitFor(() => cbLoginModal() === null, 2000), 'CodeBuddy duplicate 点击关闭后弹窗消失')
  check(loginFlowCancelCalls === cancelCallsBeforeCbClose, 'CodeBuddy duplicate 终态关闭不取消已完成登录流程', `calls=${loginFlowCancelCalls - cancelCallsBeforeCbClose}`)
  loginFlowDuplicate = false
  await click(dialog()?.querySelector('.pa-close'), '关闭 CodeBuddy 账号弹窗（duplicate 场景）')
  check(await waitFor(() => dialog() === null, 2500), 'CodeBuddy duplicate 场景完成后关闭账号弹窗')

  // --- 5d. ChatGPT OAuthAccountDialog: /poll duplicate shows alert and never calls settings.mutate ---
  const chatgptProvider = () => state.own.providers.find((provider) => provider.id === 'chatgpt')
  const chatgptAccountsBefore = chatgptProvider()?.accounts?.length ?? -1
  check(chatgptProvider() !== undefined && chatgptAccountsBefore === 1, 'ChatGPT OAuthAccountDialog 场景：存在 ChatGPT 提供商与已有账号', JSON.stringify(chatgptProvider()))
  const chatgptOauthStartBefore = chatgptOAuthState.startCalls
  const chatgptPollBefore = chatgptOAuthState.pollCalls
  const mutateBeforeChatgptDialog = settingsMutateCalls
  await click(buttonByText(modelRow('chatgpt'), '管理账号'), 'ChatGPT 管理账号（OAuthAccountDialog duplicate）')
  check(await waitFor(() => dialog() !== null && dialogTitle() === 'ChatGPT Subscription 账号', 3000), 'ChatGPT 账号管理弹窗打开')
  await click(buttonByText(dialog(), '添加账号'), 'ChatGPT OAuthAccountDialog 添加账号')
  check(await waitFor(() => dialogTitle() === '添加账号' && chatgptOAuthState.startCalls === chatgptOauthStartBefore + 1, 3000), 'ChatGPT OAuthAccountDialog 自动启动 /api/provider-accounts-chatgpt/start')
  const chatgptDialogAlert = () => dialog()?.querySelector('p.pa-error[role="alert"]') ?? null
  check(
    await waitFor(() => chatgptOAuthState.pollCalls > chatgptPollBefore && chatgptDialogAlert()?.textContent === duplicateReminder('Existing ChatGPT'), 6000),
    'ChatGPT OAuthAccountDialog /poll 返回 duplicate 时展示 role=alert 提醒',
    chatgptDialogAlert()?.outerHTML ?? dialog()?.textContent,
  )
  check(chatgptDialogAlert()?.classList.contains('pa-error') === true, 'ChatGPT OAuthAccountDialog duplicate 提醒使用 pa-error')
  check(settingsMutateCalls === mutateBeforeChatgptDialog, 'ChatGPT OAuthAccountDialog duplicate 不调用 settings.mutate', `${mutateBeforeChatgptDialog} -> ${settingsMutateCalls}`)
  check(chatgptProvider()?.accounts?.length === chatgptAccountsBefore, 'ChatGPT OAuthAccountDialog duplicate 不追加重复账号', JSON.stringify(chatgptProvider()?.accounts))
  await click(dialog()?.querySelector('.pa-close'), '关闭 ChatGPT OAuthAccountDialog（duplicate）')
  check(await waitFor(() => dialog() === null, 2500), 'ChatGPT OAuthAccountDialog duplicate 场景关闭弹窗')

  // --- 5e. ChatGPT AddProviderDialog: /poll duplicate shows alert and never calls settings.mutate ---
  const chatgptPollBeforeAdd = chatgptOAuthState.pollCalls
  const mutateBeforeChatgptAdd = settingsMutateCalls
  const providersBeforeChatgptAdd = state.own.providers.length
  await click(addTrigger(), '＋ 添加提供商（ChatGPT duplicate）')
  check(await waitFor(() => addPanel() !== null && catalogSelect()?.querySelector('option[value="chatgpt"]') !== undefined, 3000), 'ChatGPT AddProviderDialog 打开且目录包含 chatgpt')
  await setSelect(catalogSelect(), 'chatgpt', 'ChatGPT AddProviderDialog 选择 chatgpt')
  const chatgptOauthBox = () => addPanel()?.querySelector('.pah-oauthBox') ?? null
  check(await waitFor(() => chatgptOauthBox() !== null && buttonByText(chatgptOauthBox(), '登录') != null, 2500), 'ChatGPT AddProviderDialog 展示 OAuth 登录区')
  await click(buttonByText(chatgptOauthBox(), '登录'), 'ChatGPT AddProviderDialog 点击登录')
  const chatgptAddAlert = () => chatgptOauthBox()?.querySelector('[role="alert"]') ?? null
  check(
    await waitFor(() => chatgptOAuthState.pollCalls > chatgptPollBeforeAdd && chatgptAddAlert()?.textContent === duplicateReminder('Existing ChatGPT'), 6000),
    'ChatGPT AddProviderDialog /poll 返回 duplicate 时展示 role=alert 提醒',
    chatgptAddAlert()?.outerHTML ?? chatgptOauthBox()?.textContent,
  )
  check(chatgptAddAlert()?.classList.contains('pa-error') === true, 'ChatGPT AddProviderDialog duplicate 提醒使用 pa-error')
  check(settingsMutateCalls === mutateBeforeChatgptAdd, 'ChatGPT AddProviderDialog duplicate 不调用 settings.mutate', `${mutateBeforeChatgptAdd} -> ${settingsMutateCalls}`)
  check(state.own.providers.length === providersBeforeChatgptAdd, 'ChatGPT AddProviderDialog duplicate 不新增提供商条目', `${providersBeforeChatgptAdd} -> ${state.own.providers.length}`)
  await click(buttonByText(addPanel(), '取消'), '关闭 ChatGPT AddProviderDialog（duplicate）')
  check(await waitFor(() => addPanel() === null, 2000), 'ChatGPT AddProviderDialog duplicate 场景关闭弹窗')

  // =======================================================================
  // 6. Unified agent add cards (Grok Build / Antigravity) and external login CLI hints
  // =======================================================================
  const accountOpenEvents = []
  const onOpenAccounts = (event) => accountOpenEvents.push(structuredClone(event?.detail ?? null))
  window.addEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)

  // --- 6a. Grok Build unified ExternalAgentAddBox in AddProviderDialog ---
  await click(addTrigger(), '＋ 添加提供商（统一智能体卡片）')
  check(await waitFor(() => addPanel() !== null && catalogSelect()?.querySelector('option[value="grok-build"]') !== undefined, 3000), '统一智能体卡片场景：AddProviderDialog 打开且目录加载完成')
  await setSelect(catalogSelect(), 'grok-build', '统一智能体卡片场景选择 grok-build')
  const grokAddCard = () => addPanel()?.querySelector('[data-external-agent-add="grok-build"]') ?? null
  check(
    await waitFor(() => grokAddCard() !== null && grokAddCard()?.querySelector('[data-agent-client-panel="grok-build"]') !== null, 3000),
    'Grok Build 选中后渲染统一 ExternalAgentAddBox 与 compact AgentClientPanel',
    addPanel()?.textContent?.slice(0, 300),
  )
  checkLogoSvg(logoMark(grokAddCard(), 'grok-build'), 'ExternalAgentAddBox Grok Build')
  check(
    grokAddCard()?.querySelector('button.ps-add[data-external-agent-manage-from-add="grok-build"]')?.textContent.trim() === '管理账号',
    '已启用的 Grok Build 在添加卡片中提供「管理账号」按钮',
    grokAddCard()?.outerHTML,
  )
  const eventsBeforeGrokManage = accountOpenEvents.length
  await click(grokAddCard()?.querySelector('[data-external-agent-manage-from-add="grok-build"]') ?? null, 'Grok Build 添加卡片点击管理账号')
  check(
    await waitFor(() => addPanel() === null && dialog() !== null && dialogTitle() === 'Grok Build 账号', 3000),
    '点击 Grok Build「管理账号」关闭添加弹窗并打开 Grok Build 账号弹窗',
    `addPanel=${addPanel() !== null} title=${dialogTitle()}`,
  )
  check(
    accountOpenEvents.length === eventsBeforeGrokManage + 1 && accountOpenEvents.at(-1)?.providerId === 'grok-build',
    'Grok Build「管理账号」派发 dsh-provider-hub:open-agent-accounts detail={providerId:"grok-build"}',
    JSON.stringify(accountOpenEvents.at(-1)),
  )
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Grok Build 账号弹窗（统一卡片场景）')
  check(await waitFor(() => dialog() === null, 2000), 'Grok Build 账号弹窗关闭后返回主页面')

  // --- 6b. Antigravity unified ExternalAgentAddBox in AddProviderDialog ---
  await click(addTrigger(), '＋ 添加提供商（Antigravity 统一卡片）')
  check(await waitFor(() => addPanel() !== null && catalogSelect()?.querySelector('option[value="google-ai-plan"]') !== undefined, 3000), 'Antigravity 统一卡片场景：AddProviderDialog 打开且目录加载完成')
  await setSelect(catalogSelect(), 'google-ai-plan', '统一智能体卡片场景选择 google-ai-plan')
  const googleAddCard = () => addPanel()?.querySelector('[data-external-agent-add="google-ai-plan"]') ?? null
  check(
    await waitFor(() => googleAddCard() !== null && googleAddCard()?.querySelector('[data-agent-client-panel="google-ai-plan"]') !== null, 3000),
    'Antigravity 选中后渲染统一 ExternalAgentAddBox 与 compact AgentClientPanel',
    addPanel()?.textContent?.slice(0, 300),
  )
  checkLogoSvg(logoMark(googleAddCard(), 'google-ai-plan'), 'ExternalAgentAddBox Antigravity')
  check(
    googleAddCard()?.querySelector('button.ps-add[data-external-agent-manage-from-add="google-ai-plan"]')?.textContent.trim() === '管理账号',
    '已启用的 Antigravity 在添加卡片中提供「管理账号」按钮',
    googleAddCard()?.outerHTML,
  )
  const eventsBeforeGoogleManage = accountOpenEvents.length
  await click(googleAddCard()?.querySelector('[data-external-agent-manage-from-add="google-ai-plan"]') ?? null, 'Antigravity 添加卡片点击管理账号')
  check(
    await waitFor(() => addPanel() === null && dialog() !== null && dialogTitle() === 'Antigravity 账号', 3000),
    '点击 Antigravity「管理账号」关闭添加弹窗并打开 Antigravity 账号弹窗',
    `addPanel=${addPanel() !== null} title=${dialogTitle()}`,
  )
  check(
    accountOpenEvents.length === eventsBeforeGoogleManage + 1 && accountOpenEvents.at(-1)?.providerId === 'google-ai-plan',
    'Antigravity「管理账号」派发 dsh-provider-hub:open-agent-accounts detail={providerId:"google-ai-plan"}',
    JSON.stringify(accountOpenEvents.at(-1)),
  )
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Antigravity 账号弹窗（统一卡片场景）')
  check(await waitFor(() => dialog() === null, 2000), 'Antigravity 账号弹窗关闭后返回主页面')

  // --- 6c. ExternalAgentAccountsDialog login CLI hints (Amp shares amp-acp / npx-only fallback) ---
  writeFileSync(join(dirs.bin, `npx${exeSuffix}`), 'fake npx CLI\n')
  serverStore = mutateExternalAgentStore(serverStore, { action: 'enable', provider: 'amp', command: '' }, serverEnv)
  serverStore = mutateExternalAgentStore(serverStore, { action: 'enable', provider: 'auggie', command: '' }, serverEnv)
  saveExternalAgentStore(serverStore, serverEnv)
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(await waitFor(() => mainRow('amp') !== null && mainRow('auggie') !== null, 4000), '模拟仅存在 npx 的环境后外部 Agent 列表刷新出 Amp 与 Auggie 行', JSON.stringify(mainExternalIds()))
  const ampSnapshot = snapshotProviders().find((row) => row.id === 'amp')
  const auggieSnapshot = snapshotProviders().find((row) => row.id === 'auggie')
  check(
    ampSnapshot?.loginSharesCli === true && ampSnapshot?.loginCliPresent === false && ampSnapshot?.loginViaNpx === false,
    'Snapshot: Amp loginSharesCli=true (managed amp-acp --setup), loginCliPresent=false, loginViaNpx=false',
    JSON.stringify({ shares: ampSnapshot?.loginSharesCli, present: ampSnapshot?.loginCliPresent, viaNpx: ampSnapshot?.loginViaNpx }),
  )
  check(
    auggieSnapshot?.loginSharesCli === true && auggieSnapshot?.loginCliPresent === false && auggieSnapshot?.loginViaNpx === true,
    'Snapshot: Auggie loginSharesCli=true, loginCliPresent=false, loginViaNpx=true',
    JSON.stringify({ shares: auggieSnapshot?.loginSharesCli, present: auggieSnapshot?.loginCliPresent, viaNpx: auggieSnapshot?.loginViaNpx, source: auggieSnapshot?.launchSource }),
  )
  await click(mainRow('amp')?.querySelector('[data-external-agent-manage="amp"]') ?? null, '打开 Amp 账号弹窗验证不再提示独立 amp CLI')
  check(await waitFor(() => dialog() !== null && dialogTitle() === 'Amp 账号', 3000), 'Amp 账号弹窗打开')
  const ampSeparateHint = () => dialog()?.querySelector('[data-external-agent-login-cli-hint="separate"]') ?? null
  check(ampSeparateHint() === null, 'Amp 账号弹窗不再渲染 separate 登录 CLI 提示（登录共用 amp-acp）', ampSeparateHint()?.outerHTML)
  check(dialog()?.querySelector('[data-external-agent-login-cli-hint="npx"]') === null, 'Amp 账号弹窗不渲染 npx 提示')
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Amp 账号弹窗')
  check(await waitFor(() => dialog() === null, 2000), 'Amp 账号弹窗关闭')
  await click(mainRow('auggie')?.querySelector('[data-external-agent-manage="auggie"]') ?? null, '打开 Auggie 账号弹窗验证 npx hint')
  check(await waitFor(() => dialog() !== null && dialogTitle() === 'Auggie CLI 账号', 3000), 'Auggie CLI 账号弹窗打开')
  const auggieNpxHint = () => dialog()?.querySelector('[data-external-agent-login-cli-hint="npx"]') ?? null
  check(
    auggieNpxHint()?.tagName === 'P'
      && auggieNpxHint()?.classList.contains('pa-hint') === true
      && auggieNpxHint()?.textContent === '当前仅检测到 npx，建议先点上方「安装」获取托管版以获得更稳定的登录体验。',
    'Auggie 账号弹窗渲染 npx 登录提示文案',
    auggieNpxHint()?.outerHTML,
  )
  check(dialog()?.querySelector('[data-external-agent-login-cli-hint="separate"]') === null, 'Auggie 账号弹窗不渲染 separate 提示')
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Auggie 账号弹窗')
  check(await waitFor(() => dialog() === null, 2000), 'Auggie 账号弹窗关闭')

  // --- 6d. Amp managed amp-acp --setup: password API-key input, manual submit, redacted failure and retry ---
  const ampStartsBefore = ampLoginState.startCalls
  const ampSubmitsBefore = ampLoginState.submitCalls
  const ampPollCallsBefore = loginFlowStatusCalls
  await click(mainRow('amp')?.querySelector('[data-external-agent-manage="amp"]') ?? null, '打开 Amp 账号弹窗验证 API Key 登录')
  check(await waitFor(() => dialog() !== null && dialogTitle() === 'Amp 账号', 3000), 'Amp 账号弹窗打开（API Key 登录场景）')
  await click(buttonByText(dialog(), '添加账号'), 'Amp 点击添加账号')
  const ampLoginModal = () => document.querySelector('[data-external-agent-login-modal="amp"]')
  const ampKeyInput = () => ampLoginModal()?.querySelector('[data-external-agent-manual-code="true"]') ?? null
  const ampKeySubmit = () => ampLoginModal()?.querySelector('[data-external-agent-manual-submit="true"]') ?? null
  const ampAuthLink = () => ampLoginModal()?.querySelector('[data-external-agent-auth-url="true"]') ?? null
  check(await waitFor(() => ampKeyInput() !== null && ampKeySubmit() !== null, 3000), 'Amp 添加账号直接进入 API Key 输入等待态（无需终端命令）', ampLoginModal()?.outerHTML?.slice(0, 900))
  check(ampLoginState.startCalls === ampStartsBefore + 1, 'Amp 添加账号发送 login-flow-start', JSON.stringify(ampLoginState))
  check(ampLoginState.submitCalls === ampSubmitsBefore, 'Amp login-flow-start 不提交任何凭据')
  check(ampKeyInput()?.getAttribute('type') === 'password', 'Amp API Key 输入框为 password 类型', ampKeyInput()?.outerHTML)
  check(ampKeyInput()?.getAttribute('placeholder') === '粘贴 Amp API Key', 'Amp API Key 输入框 placeholder 为「粘贴 Amp API Key」', ampKeyInput()?.getAttribute('placeholder'))
  check(ampKeyInput()?.getAttribute('aria-label') === '粘贴 Amp API Key', 'Amp API Key 输入框 aria-label 为「粘贴 Amp API Key」', ampKeyInput()?.getAttribute('aria-label'))
  check(ampKeySubmit()?.textContent.trim() === '保存并添加', 'Amp 提交按钮文案为「保存并添加」', ampKeySubmit()?.textContent)
  check(ampKeySubmit()?.disabled === true, 'Amp API Key 为空时提交按钮禁用')
  check(
    ampAuthLink()?.textContent === '前往获取 API Key' && ampAuthLink()?.getAttribute('href') === 'https://ampcode.com/settings',
    'Amp 等待态展示「前往获取 API Key」链接指向 Amp 设置页',
    ampAuthLink()?.outerHTML,
  )
  check(
    ampLoginModal()?.querySelector('[data-external-agent-login-status="waiting"]')?.textContent === '请前往 Amp 设置页复制 API Key，粘贴到下方提交完成登录。',
    'Amp 等待态展示复制 API Key 的提示文案',
    ampLoginModal()?.querySelector('[data-external-agent-login-status="waiting"]')?.textContent,
  )
  await sleep(800)
  check(loginFlowStatusCalls === ampPollCallsBefore, 'Amp manual API Key 等待态不轮询 login-flow-status', `${ampPollCallsBefore} -> ${loginFlowStatusCalls}`)
  check(ampLoginModal()?.querySelector('[data-external-agent-login-command="true"]') === null, 'Amp 登录等待态不再展示终端命令')

  const ampWrongKey = 'amp_wrong_key_dom_001'
  await setInput(ampKeyInput(), ampWrongKey, 'Amp 输入错误 API Key')
  await click(ampKeySubmit(), 'Amp 提交错误 API Key')
  check(
    await waitFor(() => ampLoginModal()?.querySelector('[data-external-agent-login-status="failed"]') !== null, 3000),
    'Amp 错误 API Key 响应触发失败态',
    ampLoginModal()?.outerHTML?.slice(0, 700),
  )
  const ampFailureText = ampLoginModal()?.querySelector('[data-external-agent-login-error="true"]')?.textContent ?? ''
  check(
    ampLoginState.submitCalls === ampSubmitsBefore + 1 && ampLoginState.lastCode === ampWrongKey,
    'Amp 提交错误 Key 发送 login-flow-submit 携带 code',
    JSON.stringify(ampLoginState),
  )
  check(
    ampFailureText.includes('Invalid API key') && ampFailureText.includes('***') && !ampFailureText.includes(ampWrongKey),
    'Amp 失败提示展示脱敏后的校验错误且不回显提交的 Key',
    ampFailureText,
  )
  check(ampKeyInput() === null, 'Amp 失败终态隐藏密码输入框')

  await click(ampLoginModal()?.querySelector('[data-external-agent-login-retry="true"]'), 'Amp 失败后点击重试')
  check(
    await waitFor(() => ampLoginState.startCalls === ampStartsBefore + 2 && ampKeyInput() !== null && ampLoginModal()?.querySelector('[data-external-agent-login-status="waiting"]') !== null, 3000),
    'Amp 点击重试重新发起 login-flow-start 并回到 API Key 输入态',
    JSON.stringify({ ampLoginState, html: ampLoginModal()?.outerHTML?.slice(0, 500) }),
  )
  check(ampKeyInput()?.getAttribute('type') === 'password' && ampKeySubmit()?.textContent.trim() === '保存并添加', 'Amp 重试后仍保留 password 输入框与「保存并添加」按钮')
  const ampAccountId = `amp-live-${ampLoginState.startCalls}`
  await setInput(ampKeyInput(), `  ${ampLoginState.validKey}  `, 'Amp 输入有效 API Key（带首尾空格）')
  await click(ampKeySubmit(), 'Amp 提交有效 API Key')
  check(
    await waitFor(() => ampLoginModal() === null && ampLoginState.submitCalls === ampSubmitsBefore + 2, 4000),
    'Amp 有效 API Key 提交成功后关闭登录弹窗',
    JSON.stringify({ ampLoginState, modal: ampLoginModal()?.outerHTML?.slice(0, 300) }),
  )
  check(ampLoginState.lastCode === ampLoginState.validKey, 'Amp login-flow-submit 提交 trim 后的 API Key', ampLoginState.lastCode)
  check(
    await waitFor(() => dialog()?.querySelector(`[data-external-agent-account="${ampAccountId}"]`) !== null, 3000),
    'Amp 登录成功后账号弹窗即时展示新账号',
    dialog()?.textContent?.slice(0, 400),
  )
  check(
    dialog()?.querySelector(`[data-external-agent-account="${ampAccountId}"] .ps-accountName`)?.textContent === 'Amp Work',
    'Amp 新账号展示登录时提交的备注名',
    dialog()?.querySelector(`[data-external-agent-account="${ampAccountId}"]`)?.textContent,
  )
  const ampAfterLogin = snapshotProviders().find((row) => row.id === 'amp')
  check(
    ampAfterLogin?.accounts?.some((account) => account.id === ampAccountId && account.authPresent === true) === true,
    'Amp 新账号通过 APPDATA/XDG_CONFIG_HOME 下的 credentials.json 报告 authPresent=true',
    JSON.stringify(ampAfterLogin?.accounts),
  )
  check(
    JSON.stringify(ampAfterLogin ?? {}).includes(ampLoginState.validKey) === false
      && JSON.stringify(serverStore).includes(ampLoginState.validKey) === false,
    'Amp snapshot 与持久化 Store 均不包含提交的 API Key',
  )
  check(loginFlowStatusCalls === ampPollCallsBefore, 'Amp 整个 manual UI 提交流程未发起 login-flow-status 轮询', `${ampPollCallsBefore} -> ${loginFlowStatusCalls}`)
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Amp 账号弹窗（API Key 登录场景）')
  check(await waitFor(() => dialog() === null, 2000), 'Amp 账号弹窗关闭（API Key 登录场景）')
  window.removeEventListener('dsh-provider-hub:open-agent-accounts', onOpenAccounts)

  // =======================================================================
  // 7. Cross-page refresh after account removal / update (task-65)
  // =======================================================================
  const accountChangeEvents = []
  const externalChangeEvents = []
  const onDomAccountsChanged = (event) => {
    accountChangeEvents.push({
      type: event.type,
      detail: event.detail === undefined ? undefined : structuredClone(event.detail),
    })
  }
  const onDomExternalAgentsChanged = (event) => externalChangeEvents.push({ type: event.type })
  window.addEventListener('dsh-provider-hub:accounts-changed', onDomAccountsChanged)
  window.addEventListener('dsh-external-agents-changed', onDomExternalAgentsChanged)

  // --- 7a. Grok Build: removing the active/last account updates the main row and broadcasts ---
  check(
    grokRow() !== null && grokRow().textContent.includes('1 个账号') && grokRow().textContent.includes('已启用'),
    'Grok Build 主列表初始展示 1 个账号与「已启用」徽标',
    grokRow()?.textContent,
  )
  accountChangeEvents.length = 0
  await click(buttonByText(grokRow(), '管理账号'), 'Grok Build 管理账号（跨页面刷新）')
  check(
    await waitFor(() => dialogTitle() === 'Grok Build 账号' && dialog()?.querySelector('[data-external-agent-account="grok-main"]') !== null, 3000),
    'Grok Build 账号弹窗打开并展示 grok-main',
    dialog()?.textContent?.slice(0, 260),
  )
  const grokMainModalRow = () => dialog()?.querySelector('[data-external-agent-account="grok-main"]') ?? null
  await click(buttonByText(grokMainModalRow(), '移除'), 'Grok Build 弹窗移除唯一账号 grok-main')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="grok-main"]') !== null, 2000), 'Grok Build 移除活动且唯一的账号时弹出确认条')
  check(
    (dialog()?.querySelector('[data-confirm-remove="grok-main"]')?.textContent ?? '').includes('这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「Grok Main」吗？'),
    'Grok Build 确认条展示最后账号的精确影响文案',
    dialog()?.querySelector('[data-confirm-remove="grok-main"]')?.textContent,
  )
  await click(dialog()?.querySelector('[data-confirm-remove-submit="grok-main"]') ?? null, 'Grok Build 确认移除 grok-main')
  check(
    await waitFor(() => dialog()?.querySelector('[data-external-agent-account="grok-main"]') === null && (dialog()?.textContent ?? '').includes('暂无账号'), 3000),
    'Grok Build 弹窗移除账号后展示「暂无账号」',
    dialog()?.textContent?.slice(0, 260),
  )
  check(
    await waitFor(() => {
      const row = grokRow()
      return row !== null && row.textContent.includes('0 个账号') && !row.textContent.includes('已启用')
    }, 3000),
    'Grok Build 主列表行账号数即时从 1 变 0 且「已启用」徽标消失',
    grokRow()?.textContent,
  )
  check(
    await waitFor(() => accountChangeEvents.some((entry) => entry.type === 'dsh-provider-hub:accounts-changed'
      && entry.detail?.provider === 'grok-build'), 2000),
    'Grok Build 弹窗移除账号广播 accounts-changed {provider:"grok-build"}',
    JSON.stringify(accountChangeEvents),
  )
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Grok Build 账号弹窗（跨页面刷新）')
  check(await waitFor(() => dialog() === null, 2000), 'Grok Build 账号弹窗关闭后返回主页面')

  // --- 7b. Antigravity: removing the last account broadcasts provider google-ai-plan ---
  accountChangeEvents.length = 0
  await click(buttonByText(googleRow(), '管理账号'), 'Antigravity 管理账号（跨页面刷新）')
  check(
    await waitFor(() => dialogTitle() === 'Antigravity 账号' && dialog()?.querySelector('[data-external-agent-account="google-existing"]') !== null, 3000),
    'Antigravity 账号弹窗打开并展示 google-existing',
    dialog()?.textContent?.slice(0, 260),
  )
  const googleModalRow = () => dialog()?.querySelector('[data-external-agent-account="google-existing"]') ?? null
  await click(googleModalRow()?.querySelector('[data-external-agent-action="remove-account"]') ?? null, 'Antigravity 移除唯一账号 google-existing')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="google-existing"]') !== null, 2000), 'Antigravity 移除活动且唯一的账号时弹出确认条')
  await click(dialog()?.querySelector('[data-confirm-remove-submit="google-existing"]') ?? null, 'Antigravity 确认移除 google-existing')
  check(
    await waitFor(() => googleModalRow() === null && (dialog()?.textContent ?? '').includes('暂无账号'), 3000),
    'Antigravity 移除账号后弹窗展示「暂无账号」',
    dialog()?.textContent?.slice(0, 260),
  )
  check(
    await waitFor(() => accountChangeEvents.some((entry) => entry.type === 'dsh-provider-hub:accounts-changed'
      && entry.detail?.provider === 'google-ai-plan'), 2000),
    'Antigravity 移除账号广播 accounts-changed {provider:"google-ai-plan"}',
    JSON.stringify(accountChangeEvents),
  )
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Antigravity 账号弹窗（跨页面刷新）')
  check(await waitFor(() => dialog() === null, 2000), 'Antigravity 账号弹窗关闭后返回主页面')

  // --- 7c. External Agent updates/removals broadcast both refresh events ---
  await click(mainRow('codebuddy')?.querySelector('[data-external-agent-manage="codebuddy"]') ?? null, 'CodeBuddy 管理账号（外部更新广播）')
  check(
    await waitFor(() => dialogTitle() === 'CodeBuddy / WorkBuddy Code 账号' && dialog()?.querySelector('[data-external-agent-account="cb-oauth-1"]') !== null, 3000),
    'CodeBuddy 账号弹窗打开并展示 cb-oauth-1',
    dialog()?.textContent?.slice(0, 260),
  )
  const codebuddyExternalRow = () => dialog()?.querySelector('[data-external-agent-account="cb-oauth-1"]') ?? null
  externalChangeEvents.length = 0
  accountChangeEvents.length = 0
  await click(codebuddyExternalRow()?.querySelector('[data-external-agent-action="rename"]') ?? null, 'CodeBuddy 重命名 cb-oauth-1')
  const codebuddyRenameInput = () => codebuddyExternalRow()?.querySelector('input[aria-label="账号名称"]') ?? null
  await setInput(codebuddyRenameInput(), 'CB Live Renamed', 'CodeBuddy 新账号名称')
  await click(buttonByText(codebuddyExternalRow(), '保存'), '保存 CodeBuddy 账号重命名')
  check(
    await waitFor(() => codebuddyExternalRow()?.querySelector('.ps-accountName')?.textContent === 'CB Live Renamed' && codebuddyRenameInput() === null, 3000),
    '外部 Agent 更新（重命名）后弹窗账号名称即时更新',
    codebuddyExternalRow()?.textContent,
  )
  check(
    await waitFor(() => externalChangeEvents.length >= 1 && accountChangeEvents.some((entry) => entry.detail?.provider === 'codebuddy'), 2000),
    '外部 Agent 更新同时广播 external-agents-changed 与 accounts-changed {provider:"codebuddy"}',
    JSON.stringify({ externalChangeEvents, accountChangeEvents }),
  )
  const externalEventsBeforeRemove = externalChangeEvents.length
  const accountEventsBeforeRemove = accountChangeEvents.length
  await click(buttonByText(codebuddyExternalRow(), '移除'), 'CodeBuddy 移除 cb-oauth-1')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="cb-oauth-1"]') !== null, 2000), '外部 Agent 移除活动且唯一的账号时弹出确认条')
  await click(dialog()?.querySelector('[data-confirm-remove-submit="cb-oauth-1"]') ?? null, '外部 Agent 确认移除 cb-oauth-1')
  check(
    await waitFor(() => codebuddyExternalRow() === null && (dialog()?.textContent ?? '').includes('暂无账号'), 3000),
    '外部 Agent 移除账号后弹窗展示「暂无账号」',
    dialog()?.textContent?.slice(0, 260),
  )
  check(
    await waitFor(() => externalChangeEvents.length > externalEventsBeforeRemove
      && accountChangeEvents.slice(accountEventsBeforeRemove).some((entry) => entry.detail?.provider === 'codebuddy'), 2000),
    '外部 Agent 移除同时广播 external-agents-changed 与 accounts-changed {provider:"codebuddy"}',
    JSON.stringify({ externalChangeEvents, accountChangeEvents }),
  )
  check(mainRow('codebuddy')?.textContent.includes('0 个账号') === true, '外部 Agent 主列表 codebuddy 行账号数更新为 0', mainRow('codebuddy')?.textContent)
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 CodeBuddy 账号弹窗（跨页面刷新）')
  check(await waitFor(() => dialog() === null, 2000), 'CodeBuddy 账号弹窗关闭后返回主页面')

  // --- 7d. Model provider DeleteAccountDialog broadcasts, refreshes usage/status and reports impact ---
  const openaiProviderState = state.own.providers.find((provider) => provider.id === 'openai')
  check(Array.isArray(openaiProviderState?.accounts), '模型提供商 openai 初始存在账号')
  openaiProviderState.accounts.push({ id: 'openai-a2', label: 'Backup', ref: 'OPENAI_API_KEY_2' })
  await emitRemoteEvent('settings/document-updated')
  check(await waitFor(() => modelRow('openai')?.textContent.includes('2 个账号'), 3000), '新增 OpenAI 第二账号后主列表刷新为 2 个账号', modelRow('openai')?.textContent)
  await click(buttonByText(modelRow('openai'), '管理账号'), 'OpenAI 管理账号（模型提供商刷新）')
  check(
    await waitFor(() => dialogTitle() === 'OpenAI API 账号' && dialog()?.querySelectorAll('.ps-accountRow').length === 2, 3000),
    'OpenAI 账号弹窗打开并展示 2 个账号',
    `${dialogTitle()} | ${dialog()?.textContent}`,
  )
  const modelAccountRowByLabel = (label) => [...(dialog()?.querySelectorAll('.ps-accountRow') ?? [])]
    .find((row) => row.querySelector('.ps-accountName')?.textContent === label) ?? null
  await click(buttonByText(modelAccountRowByLabel('Main'), '移除'), '移除当前默认模型账号 Main')
  check(await waitFor(() => dialogTitle() === '删除这个账号？', 3000), '点击模型账号「移除」打开 DeleteAccountDialog')
  const deleteImpact = () => dialog()?.querySelector('[data-delete-account-impact="true"]') ?? null
  check(
    deleteImpact()?.textContent === '该账号为当前默认账号，移除后将自动切换为「Backup」。' && deleteImpact()?.classList.contains('pa-hint') === true,
    'DeleteAccountDialog 展示当前默认账号的切换影响文案',
    deleteImpact()?.outerHTML,
  )
  const describeBeforeModelDelete = describeCalls
  const usageBeforeModelDelete = usageState.calls
  const externalBeforeModelDelete = externalChangeEvents.length
  accountChangeEvents.length = 0
  accountInUseState.lastQuery = null
  await click(buttonByText(dialog(), '删除账号'), '确认删除模型账号 Main')
  check(await waitFor(() => dialog() === null, 4000), '模型账号删除成功后关闭 DeleteAccountDialog')
  check(
    accountInUseState.lastQuery?.provider === 'openai' && accountInUseState.lastQuery?.ref === 'OPENAI_API_KEY',
    'DeleteAccountDialog 删除前查询 /api/provider-accounts-in-use?provider=openai&ref=OPENAI_API_KEY',
    JSON.stringify(accountInUseState.lastQuery),
  )
  check(await waitFor(() => describeCalls > describeBeforeModelDelete, 3000), '模型账号删除触发 controller.load() 重新读取 settings.describe', `${describeBeforeModelDelete} -> ${describeCalls}`)
  check(
    await waitFor(() => accountChangeEvents.some((entry) => entry.type === 'dsh-provider-hub:accounts-changed'), 2000),
    '模型账号删除广播 dsh-provider-hub:accounts-changed',
    JSON.stringify(accountChangeEvents),
  )
  check(await waitFor(() => usageState.calls > usageBeforeModelDelete, 3000), '模型账号删除触发 /api/provider-accounts-usage 重新请求', `${usageBeforeModelDelete} -> ${usageState.calls}`)
  check(externalChangeEvents.length === externalBeforeModelDelete, '模型账号删除不误发 external-agents-changed')
  check(
    await waitFor(() => modelRow('openai')?.textContent.includes('1 个账号'), 3000),
    '模型账号删除后主列表 openai 行更新为 1 个账号',
    modelRow('openai')?.textContent,
  )
  check(
    state.pi.providers.openai.apiKeyEnv === 'OPENAI_API_KEY_2'
      && state.own.providers.find((provider) => provider.id === 'openai')?.accounts.map((account) => account.label).join(',') === 'Backup',
    '删除当前默认模型账号后路由切换到 Backup 且账号列表仅剩 Backup',
    JSON.stringify({ route: state.pi.providers.openai, accounts: state.own.providers.find((provider) => provider.id === 'openai')?.accounts }),
  )

  // Last-account impact text on DeleteAccountDialog (cancel does not delete).
  await click(buttonByText(modelRow('chatgpt'), '管理账号'), 'ChatGPT 管理账号（最后账号影响文案）')
  check(
    await waitFor(() => dialogTitle() === 'ChatGPT Subscription 账号' && dialog()?.querySelectorAll('.ps-accountRow').length === 1, 3000),
    'ChatGPT 账号弹窗打开并展示唯一账号',
    `${dialogTitle()} | ${dialog()?.textContent}`,
  )
  await click(buttonByText(dialog()?.querySelector('.ps-accountRow'), '移除'), '移除 ChatGPT 唯一账号 Existing ChatGPT')
  check(await waitFor(() => dialogTitle() === '删除这个账号？', 3000), 'ChatGPT 最后账号打开 DeleteAccountDialog')
  check(
    deleteImpact()?.textContent === '这是最后一个账号，移除后该提供商将无可用账号。',
    'DeleteAccountDialog 展示最后一个账号的影响文案',
    deleteImpact()?.textContent,
  )
  await click(buttonByText(dialog(), '取消'), '取消删除 ChatGPT 最后账号')
  check(await waitFor(() => dialog() === null, 2500), '取消删除后关闭 DeleteAccountDialog 且不删除账号')
  check(
    state.own.providers.find((provider) => provider.id === 'chatgpt')?.accounts.length === 1,
    '取消删除后 ChatGPT 账号仍保留',
    JSON.stringify(state.own.providers.find((provider) => provider.id === 'chatgpt')?.accounts),
  )

  // --- 7e. ModelAccountsDialog live refresh when state.providers updates externally ---
  await click(buttonByText(modelRow('openai'), '管理账号'), 'OpenAI 管理账号（实时刷新）')
  check(
    await waitFor(() => dialogTitle() === 'OpenAI API 账号' && dialog()?.querySelectorAll('.ps-accountRow').length === 1
      && dialog()?.querySelector('.ps-accountName')?.textContent === 'Backup', 3000),
    'ModelAccountsDialog 打开期间展示当前 Backup 账号',
    `${dialogTitle()} | ${dialog()?.textContent}`,
  )
  const liveOpenai = state.own.providers.find((provider) => provider.id === 'openai')
  liveOpenai.accounts[0].label = 'Backup Live'
  liveOpenai.accounts.push({ id: 'openai-a3', label: 'Unconfigured Live', ref: 'OPENAI_API_KEY_3' })
  unconfiguredRefs.add('OPENAI_API_KEY_3')
  await emitRemoteEvent('settings/document-updated')
  check(
    await waitFor(() => {
      const rows = [...(dialog()?.querySelectorAll('.ps-accountRow') ?? [])]
      const labels = rows.map((row) => row.querySelector('.ps-accountName')?.textContent)
      const text = dialog()?.textContent ?? ''
      return labels.join(',') === 'Backup Live,Unconfigured Live' && text.includes('缺少密钥')
    }, 3000),
    'ModelAccountsDialog 打开期间外部更新 state.providers 后账号名与密钥状态即时刷新',
    dialog()?.textContent,
  )
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 OpenAI 账号弹窗（实时刷新）')
  check(await waitFor(() => dialog() === null, 2000), 'OpenAI 账号弹窗关闭')

  // --- 7f. UsageSection event-driven reload and UsageStore queued reload during pending ---
  const usageRegistration = slotRegistrations.find((entry) => entry.declaration?.name === 'conversation.session.panel.section' && entry.declaration?.id === 'provider-usage')
  check(usageRegistration !== undefined && typeof usageRegistration.component === 'function', 'UsageSection 已注册到 conversation.session.panel.section')
  const usageProps = usageRegistration.declaration.inject()
  const usageController = usageProps.controller
  const usageContainer = window.document.createElement('div')
  window.document.body.appendChild(usageContainer)
  const usageRoot = ReactDOMClient.createRoot(usageContainer)
  const usageCallsBeforeMount = usageState.calls
  await act(async () => { usageRoot.render(React.createElement(usageRegistration.component, usageProps)) })
  await flush(6)
  check(await waitFor(() => usageState.calls > usageCallsBeforeMount, 2500), 'UsageSection 挂载后请求 /api/provider-accounts-usage', `${usageCallsBeforeMount} -> ${usageState.calls}`)
  const emptyUsageCopy = '用量仅统计「提供商」页中管理的提供商。安装本插件之前的请求不会被计入。'
  check(
    await waitFor(() => {
      const empty = usageContainer.querySelector('.pu-panel .pu-empty')
      const windows = [...usageContainer.querySelectorAll('[data-usage-window]')].map((button) => button.textContent)
      const refresh = usageContainer.querySelector('.pu-refresh')
      return empty?.textContent === emptyUsageCopy
        && windows.join('|') === '今日|近 7 天|累计'
        && refresh?.getAttribute('aria-label') === '刷新余额'
        && usageContainer.querySelectorAll('.pu-panel .pu-block').length === 0
    }, 2500),
    'UsageSection 空快照渲染空用量说明、时间窗口按钮与刷新余额按钮',
    JSON.stringify({
      empty: usageContainer.querySelector('.pu-panel .pu-empty')?.textContent,
      windows: [...usageContainer.querySelectorAll('[data-usage-window]')].map((button) => button.textContent),
      refresh: usageContainer.querySelector('.pu-refresh')?.getAttribute('aria-label'),
      text: usageContainer.textContent?.slice(0, 200),
    }),
  )
  let usageCallsBeforeEvent = usageState.calls
  window.dispatchEvent(new window.CustomEvent('dsh-provider-hub:accounts-changed', { detail: { provider: 'google-ai-plan' } }))
  check(await waitFor(() => usageState.calls > usageCallsBeforeEvent, 2500), 'UsageSection 收到 accounts-changed 后立即重新请求 /api/provider-accounts-usage', `${usageCallsBeforeEvent} -> ${usageState.calls}`)
  usageCallsBeforeEvent = usageState.calls
  window.dispatchEvent(new window.Event('dsh-external-agents-changed'))
  check(await waitFor(() => usageState.calls > usageCallsBeforeEvent, 2500), 'UsageSection 收到 external-agents-changed 后立即重新请求 /api/provider-accounts-usage', `${usageCallsBeforeEvent} -> ${usageState.calls}`)
  let releaseUsageGate
  usageState.gate = new Promise((resolve) => { releaseUsageGate = resolve })
  const usageCallsBeforeHeld = usageState.calls
  window.dispatchEvent(new window.CustomEvent('dsh-provider-hub:accounts-changed', { detail: { provider: 'google-ai-plan' } }))
  check(
    await waitFor(() => usageState.calls === usageCallsBeforeHeld + 1 && usageController.pending === true, 2500),
    '用量请求在途时 UsageStore.pending=true 且仅有 1 个在途请求',
    JSON.stringify({ calls: usageState.calls, pending: usageController.pending }),
  )
  window.dispatchEvent(new window.Event('dsh-external-agents-changed'))
  await flush(5)
  check(
    usageState.calls === usageCallsBeforeHeld + 1 && usageController.reloadQueued === true,
    'pending 期间再次收到刷新事件不并发新请求而是置 reloadQueued=true',
    JSON.stringify({ calls: usageState.calls, pending: usageController.pending, reloadQueued: usageController.reloadQueued }),
  )
  usageState.gate = null
  releaseUsageGate()
  check(
    await waitFor(() => usageState.calls === usageCallsBeforeHeld + 2 && usageController.pending === false && usageController.reloadQueued === false, 3000),
    '在途请求完成后自动补跑一次 queued 刷新，pending 与 reloadQueued 归零',
    JSON.stringify({ calls: usageState.calls, pending: usageController.pending, reloadQueued: usageController.reloadQueued }),
  )
  check(
    usageController.getSnapshot().data?.updatedAt === usageState.updatedAtBase + usageState.calls,
    '自动补跑后的用量快照采用最后一次请求的响应',
    JSON.stringify({ snapshotUpdatedAt: usageController.getSnapshot().data?.updatedAt, expected: usageState.updatedAtBase + usageState.calls }),
  )
  await act(async () => { usageRoot.unmount() })
  usageContainer.remove()
  window.removeEventListener('dsh-provider-hub:accounts-changed', onDomAccountsChanged)
  window.removeEventListener('dsh-external-agents-changed', onDomExternalAgentsChanged)

  // =======================================================================
  // 8. In-use tags, soft confirmation and hard 409 protections (task-68)
  // =======================================================================
  const grokPosts = (action, id) => requests.filter((item) => item.method === 'POST' && item.url === EXTERNAL_ENDPOINT
    && item.body?.provider === 'grok-build'
    && (item.body?.action === action || (action === 'remove' && item.body?.action === 'remove-account'))
    && (id === undefined || item.body?.accountId === id || item.body?.id === id))
  const noticeAlertInDialog = (fragment) => [...(dialog()?.querySelectorAll('[role="alert"]') ?? [])]
    .some((element) => (element.textContent ?? '').includes(fragment))
  const includes = (text, fragment, label) => check(String(text ?? '').includes(fragment), label, String(text ?? '').slice(0, 300))

  // --- 8a. Grok Build: in-use tag, soft confirm cancel/confirm, direct non-active remove, 409 alert ---
  grokLoadBalance = false
  grokStatusFixture.accounts = [
    { id: 'grok-default', label: 'Grok Default', active: true, authFilePresent: true, home: join(dirs.fakeHome, '.grok', 'default'), route: 'acp-grok', loginHint: 'grok login --device-auth' },
    { id: 'grok-backup', label: 'Grok Backup', active: false, authFilePresent: true, home: join(dirs.fakeHome, '.grok', 'backup'), route: '', loginHint: 'grok login --device-auth' },
    { id: 'grok-busy', label: 'Grok Busy', active: false, authFilePresent: true, inUse: true, inUseCount: 1, home: join(dirs.fakeHome, '.grok', 'busy'), route: '', loginHint: 'grok login --device-auth' },
    { id: 'grok-plain', label: 'Grok Plain', active: false, authFilePresent: true, home: join(dirs.fakeHome, '.grok', 'plain'), route: '', loginHint: 'grok login --device-auth' },
  ]
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(await waitFor(() => grokRow()?.textContent.includes('4 个账号'), 3000), 'Grok in-use 场景主列表刷新为 4 个账号', grokRow()?.textContent)
  await click(buttonByText(grokRow(), '管理账号'), 'Grok Build 管理账号（保护场景）')
  check(
    await waitFor(() => dialogTitle() === 'Grok Build 账号' && dialog()?.querySelectorAll('[data-external-agent-account]').length === 4, 3000),
    'Grok Build 保护场景账号弹窗展示 4 个账号',
    dialog()?.textContent?.slice(0, 300),
  )
  check(
    dialog()?.querySelector('[data-external-agent-account="grok-busy"] [data-account-in-use="true"]')?.textContent.trim() === '使用中',
    'Grok Build 对 inUse:true 账号显示 [data-account-in-use="true"]「使用中」标签',
    dialog()?.querySelector('[data-external-agent-account="grok-busy"]')?.outerHTML,
  )
  const grokRowBusy = () => dialog()?.querySelector('[data-external-agent-account="grok-busy"]') ?? null
  const grokRowDefault = () => dialog()?.querySelector('[data-external-agent-account="grok-default"]') ?? null
  const grokRowPlain = () => dialog()?.querySelector('[data-external-agent-account="grok-plain"]') ?? null
  await click(buttonByText(grokRowDefault(), '移除'), '移除当前默认 Grok 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="grok-default"]') !== null, 2000), '移除当前默认 Grok 账号弹出确认条')
  includes(
    dialog()?.querySelector('[data-confirm-remove="grok-default"]')?.textContent ?? '',
    '「Grok Default」是当前默认账号，移除后将切换为「Grok Backup」，确认移除吗？',
    'Grok 当前默认账号确认条展示精确切换文案',
  )
  const grokRemovesBeforeCancel = grokPosts('remove').length
  await click(dialog()?.querySelector('[data-confirm-remove-cancel="grok-default"]') ?? null, '取消移除当前默认 Grok 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="grok-default"]') === null, 1500), '取消移除后 Grok 确认条关闭')
  check(grokPosts('remove').length === grokRemovesBeforeCancel && grokRowDefault() !== null, '取消移除不发 Grok remove 请求且账号仍保留')
  const grokBusyRemovesBefore = grokPosts('remove', 'grok-busy').length
  await click(buttonByText(grokRowBusy(), '移除'), '移除使用中的 Grok 账号')
  check(
    await waitFor(() => grokPosts('remove', 'grok-busy').length === grokBusyRemovesBefore + 1
      && dialog()?.querySelector('[data-confirm-remove="grok-busy"]') === null, 2000),
    'Grok inUse:true 账号点击「移除」直接发送请求且不弹确认条',
  )
  check(
    await waitFor(() => noticeAlertInDialog('Grok Busy') && noticeAlertInDialog('正在使用中'), 2500),
    'Grok 收到 409 后在 role=alert 中展示账号使用中错误',
    dialog()?.textContent?.slice(-320),
  )
  check(
    dialog()?.querySelectorAll('[data-external-agent-account]').length === 4 && grokStatusFixture.accounts.length === 4 && grokRowBusy() !== null,
    'Grok 409 后本地账号列表不变且账号保留',
    JSON.stringify(grokStatusFixture.accounts.map((account) => account.id)),
  )
  const grokPlainRemovesBefore = grokPosts('remove', 'grok-plain').length
  await click(buttonByText(grokRowPlain(), '移除'), '直接移除非当前非最后 Grok 账号')
  check(
    await waitFor(() => grokRowPlain() === null && grokPosts('remove', 'grok-plain').length === grokPlainRemovesBefore + 1
      && dialog()?.querySelector('[data-confirm-remove="grok-plain"]') === null, 2500),
    'Grok 非当前非最后账号直接移除且无确认条',
  )
  const grokDefaultRemovesBefore = grokPosts('remove', 'grok-default').length
  await click(buttonByText(grokRowDefault(), '移除'), '再次移除当前默认 Grok 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="grok-default"]') !== null, 2000), '再次点击移除当前默认 Grok 账号弹出确认条')
  await click(dialog()?.querySelector('[data-confirm-remove-submit="grok-default"]') ?? null, '确认移除当前默认 Grok 账号')
  check(
    await waitFor(() => grokRowDefault() === null && grokPosts('remove', 'grok-default').length === grokDefaultRemovesBefore + 1
      && dialog()?.querySelectorAll('[data-external-agent-account]').length === 2, 2500),
    'Grok 点击「确认移除」执行删除并更新列表',
    JSON.stringify(grokStatusFixture.accounts.map((account) => account.id)),
  )
  check(
    dialog()?.querySelector('[data-external-agent-account="grok-backup"] .ps-tag.ps-ok')?.textContent === '当前',
    'Grok 确认移除默认账号后 Backup 成为当前账号',
    dialog()?.querySelector('[data-external-agent-account="grok-backup"]')?.textContent,
  )
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Grok Build 账号弹窗（保护场景）')
  check(await waitFor(() => dialog() === null, 2000), 'Grok Build 保护场景弹窗关闭')

  // --- 8b. Antigravity: in-use tag, confirm cancel/confirm, direct removal, 409 alert, last-account impact ---
  const googleAccountRow = (id) => dialog()?.querySelector(`[data-external-agent-account="${id}"]`) ?? null
  const googleAccountAction = (id, action) => googleAccountRow(id)?.querySelector(`[data-external-agent-action="${action === 'remove' ? 'remove-account' : action}"]`) ?? null
  const googleAccountIsActive = (id) => googleAccountRow(id)?.querySelector('.ps-accountIdentity .ps-tag.ps-ok')?.textContent === '当前'
  googleAccountsState.accounts = [
    { id: 'g-current', label: 'Google Current', rawLabel: 'Google Current', alias: 'Google Current', email: 'current@example.test', source: 'synced', active: true, system: false, ready: true },
    { id: 'g-backup', label: 'Google Backup', rawLabel: 'Google Backup', alias: 'Google Backup', email: 'backup@example.test', source: 'isolated', active: false, system: false, ready: true },
    { id: 'g-busy', label: 'Google Busy', rawLabel: 'Google Busy', alias: 'Google Busy', email: 'busy@example.test', source: 'isolated', active: false, system: false, ready: true, inUse: true, inUseCount: 1 },
    { id: 'g-plain', label: 'Google Plain', rawLabel: 'Google Plain', alias: 'Google Plain', email: 'plain@example.test', source: 'isolated', active: false, system: false, ready: true },
  ]
  googleAccountsState.active = 'g-current'
  googleAccountsState.hostEmail = ''
  googleAccountsState.hostSyncAvailable = false
  googleAccountsState.dismissedHostEmails = []
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(await waitFor(() => googleRow()?.textContent.includes('4 个账号'), 3000), 'Antigravity in-use 场景主列表刷新为 4 个账号', googleRow()?.textContent)
  await click(buttonByText(googleRow(), '管理账号'), 'Antigravity 管理账号（保护场景）')
  check(
    await waitFor(() => dialogTitle() === 'Antigravity 账号' && dialog()?.querySelectorAll('[data-external-agent-account]').length === 4, 3000),
    'Antigravity 保护场景账号弹窗展示 4 个账号',
    dialog()?.textContent?.slice(0, 300),
  )
  check(
    dialog()?.querySelector('[data-external-agent-account="g-busy"] [data-account-in-use="true"]')?.textContent.trim() === '使用中',
    'Antigravity 对 inUse:true 账号显示 [data-account-in-use="true"]「使用中」标签',
    dialog()?.querySelector('[data-external-agent-account="g-busy"]')?.outerHTML,
  )
  await click(googleAccountAction('g-current', 'remove'), '移除当前默认 Antigravity 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="g-current"]') !== null, 2000), '移除当前默认 Antigravity 账号弹出确认条')
  includes(
    dialog()?.querySelector('[data-confirm-remove="g-current"]')?.textContent ?? '',
    '「Google Current」是当前默认账号，移除后将切换为「Google Backup」，确认移除吗？',
    'Antigravity 当前默认账号确认条展示精确切换文案',
  )
  const googleCurrentRemovesBeforeCancel = googleAccountPostsFor('remove-account', 'g-current').length
  await click(dialog()?.querySelector('[data-confirm-remove-cancel="g-current"]') ?? null, '取消移除当前默认 Antigravity 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="g-current"]') === null, 1500), '取消移除后 Antigravity 确认条关闭')
  check(googleAccountPostsFor('remove-account', 'g-current').length === googleCurrentRemovesBeforeCancel && googleAccountRow('g-current') !== null, '取消移除不发 Antigravity remove 请求且账号仍保留')
  await click(googleAccountAction('g-current', 'remove'), '再次移除当前默认 Antigravity 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="g-current"]') !== null, 2000), '再次点击移除当前默认 Antigravity 账号弹出确认条')
  await click(dialog()?.querySelector('[data-confirm-remove-submit="g-current"]') ?? null, '确认移除当前默认 Antigravity 账号')
  check(
    await waitFor(() => googleAccountRow('g-current') === null && googleAccountRow('g-backup') !== null
      && googleAccountPostsFor('remove-account', 'g-current').length === googleCurrentRemovesBeforeCancel + 1
      && dialog()?.querySelectorAll('[data-external-agent-account]').length === 3, 2500),
    'Antigravity 点击「确认移除」执行删除并更新列表',
    JSON.stringify(googleAccountsState.accounts.map((account) => account.id)),
  )
  check(googleAccountIsActive('g-backup'), 'Antigravity 移除当前默认账号后 Backup 成为当前账号')
  const googleBusyRemovesBefore = googleAccountPostsFor('remove-account', 'g-busy').length
  await click(googleAccountAction('g-busy', 'remove'), '移除使用中的 Antigravity 账号')
  check(
    await waitFor(() => googleAccountPostsFor('remove-account', 'g-busy').length === googleBusyRemovesBefore + 1
      && dialog()?.querySelector('[data-confirm-remove="g-busy"]') === null, 2000),
    'Antigravity inUse:true 账号点击「移除」直接发送请求且不弹确认条',
  )
  check(
    await waitFor(() => noticeAlertInDialog('Google Busy') && noticeAlertInDialog('正在使用中'), 2500),
    'Antigravity 收到 409 后在 role=alert 中展示账号使用中错误',
    dialog()?.textContent?.slice(-320),
  )
  check(
    dialog()?.querySelectorAll('[data-external-agent-account]').length === 3 && googleAccountsState.accounts.length === 3 && googleAccountRow('g-busy') !== null,
    'Antigravity 409 后本地账号列表不变且账号保留',
    JSON.stringify(googleAccountsState.accounts.map((account) => account.id)),
  )
  const googlePlainRemovesBefore = googleAccountPostsFor('remove-account', 'g-plain').length
  await click(googleAccountAction('g-plain', 'remove'), '直接移除非当前非最后 Antigravity 账号')
  check(
    await waitFor(() => googleAccountRow('g-plain') === null && googleAccountPostsFor('remove-account', 'g-plain').length === googlePlainRemovesBefore + 1
      && dialog()?.querySelector('[data-confirm-remove="g-plain"]') === null, 2500),
    'Antigravity 非当前非最后账号直接移除且无确认条',
  )
  googleAccountsState.accounts = [
    { id: 'g-last', label: 'Google Last', rawLabel: 'Google Last', alias: 'Google Last', email: 'last@example.test', source: 'isolated', active: true, system: false, ready: true },
  ]
  googleAccountsState.active = 'g-last'
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(
    await waitFor(() => googleAccountRow('g-last') !== null && dialog()?.querySelectorAll('[data-external-agent-account]').length === 1, 3000),
    'Antigravity 单账号场景弹窗刷新为仅剩 g-last',
    JSON.stringify(googleAccountsState.accounts.map((account) => account.id)),
  )
  await click(googleAccountAction('g-last', 'remove'), '移除最后一个 Antigravity 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="g-last"]') !== null, 2000), '移除最后一个 Antigravity 账号弹出确认条')
  includes(
    dialog()?.querySelector('[data-confirm-remove="g-last"]')?.textContent ?? '',
    '这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「Google Last」吗？',
    'Antigravity 最后账号确认条展示精确停用文案',
  )
  const googleLastRemovesBefore = googleAccountPostsFor('remove-account', 'g-last').length
  await click(dialog()?.querySelector('[data-confirm-remove-cancel="g-last"]') ?? null, '取消移除最后一个 Antigravity 账号')
  check(
    await waitFor(() => dialog()?.querySelector('[data-confirm-remove="g-last"]') === null, 1500)
      && googleAccountPostsFor('remove-account', 'g-last').length === googleLastRemovesBefore && googleAccountRow('g-last') !== null,
    '取消移除最后账号不发请求且账号保留',
  )
  await click(googleAccountAction('g-last', 'remove'), '再次移除最后一个 Antigravity 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="g-last"]') !== null, 2000), '再次点击移除最后账号弹出确认条')
  await click(dialog()?.querySelector('[data-confirm-remove-submit="g-last"]') ?? null, '确认移除最后一个 Antigravity 账号')
  check(
    await waitFor(() => googleAccountRow('g-last') === null && googleAccountsState.accounts.length === 0
      && googleAccountPostsFor('remove-account', 'g-last').length === googleLastRemovesBefore + 1
      && (dialog()?.textContent ?? '').includes('暂无账号'), 2500),
    'Antigravity 确认移除最后账号后显示「暂无账号」',
    dialog()?.textContent?.slice(-260),
  )
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 Antigravity 账号弹窗（保护场景）')
  check(await waitFor(() => dialog() === null, 2000), 'Antigravity 保护场景弹窗关闭')

  // --- 8c. External Agent: in-use tag, confirm cancel/confirm, direct remove, removeProvider 409 and recovery ---
  serverStore = defaultExternalAgentStore()
  serverStore = mutateExternalAgentStore(serverStore, { action: 'enable', provider: 'codebuddy', command: '' }, serverEnv)
  for (const [id, label] of [['cb-current', 'CB Current'], ['cb-backup', 'CB Backup'], ['cb-lease', 'CB Lease'], ['cb-plain', 'CB Plain']]) {
    const home = join(dirs.dshHome, 'provider-agent-auth', 'codebuddy', id)
    mkdirSync(home, { recursive: true })
    serverStore = mutateExternalAgentStore(serverStore, { action: 'add-account', provider: 'codebuddy', id, label, home }, serverEnv)
  }
  saveExternalAgentStore(serverStore, serverEnv)
  const cbLease = acquireAccountLease({ providerId: 'codebuddy', accountId: 'cb-lease', env: { DSH_HOME: dirs.dshHome } })
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(
    await waitFor(() => mainRow('codebuddy')?.textContent.includes('4 个账号'), 3500),
    '外部 Agent 保护场景主列表刷新为 4 个账号',
    mainRow('codebuddy')?.textContent,
  )
  await click(mainRow('codebuddy')?.querySelector('[data-external-agent-manage="codebuddy"]') ?? null, 'CodeBuddy 管理账号（保护场景）')
  check(
    await waitFor(() => dialogTitle() === 'CodeBuddy / WorkBuddy Code 账号' && dialog()?.querySelectorAll('[data-external-agent-account]').length === 4, 3000),
    'CodeBuddy 保护场景账号弹窗展示 4 个账号',
    dialog()?.textContent?.slice(0, 300),
  )
  check(
    dialog()?.querySelector('[data-external-agent-account="cb-lease"] [data-account-in-use="true"]')?.textContent.trim() === '使用中',
    '外部 Agent 对 inUse:true 账号显示 [data-account-in-use="true"]「使用中」标签',
    dialog()?.querySelector('[data-external-agent-account="cb-lease"]')?.outerHTML,
  )
  const externalRow = (id) => dialog()?.querySelector(`[data-external-agent-account="${id}"]`) ?? null
  await click(buttonByText(externalRow('cb-current'), '移除'), '移除当前默认 CodeBuddy 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="cb-current"]') !== null, 2000), '移除当前默认外部 Agent 账号弹出确认条')
  includes(
    dialog()?.querySelector('[data-confirm-remove="cb-current"]')?.textContent ?? '',
    '「CB Current」是当前默认账号，移除后将切换为「CB Backup」，确认移除吗？',
    '外部 Agent 当前默认账号确认条展示精确切换文案',
  )
  const externalRemovesBeforeCancel = postsFor('remove-account', 'codebuddy').length
  await click(dialog()?.querySelector('[data-confirm-remove-cancel="cb-current"]') ?? null, '取消移除当前默认外部 Agent 账号')
  check(
    await waitFor(() => dialog()?.querySelector('[data-confirm-remove="cb-current"]') === null, 1500)
      && postsFor('remove-account', 'codebuddy').length === externalRemovesBeforeCancel && externalRow('cb-current') !== null,
    '取消移除不发外部 Agent remove-account 请求且账号保留',
  )
  await click(buttonByText(externalRow('cb-lease'), '移除'), '移除使用中的外部 Agent 账号')
  check(
    await waitFor(() => postsFor('remove-account', 'codebuddy').some((item) => item.body?.accountId === 'cb-lease')
      && dialog()?.querySelector('[data-confirm-remove="cb-lease"]') === null, 2000),
    '外部 Agent inUse:true 账号点击「移除」直接发送请求且不弹确认条',
  )
  check(
    await waitFor(() => {
      const alert = dialog()?.querySelector('[data-external-agent-notice="error"]') ?? [...(dialog()?.querySelectorAll('[role="alert"]') ?? [])].find((el) => (el.textContent ?? '').includes('运行中进程'))
      return alert?.getAttribute('role') === 'alert' && (alert?.textContent ?? '').includes('1 个运行中进程/请求')
    }, 2500),
    '外部 Agent 收到 409 后在 role=alert 中展示账号使用中错误',
    dialog()?.textContent?.slice(-320),
  )
  check(
    dialog()?.querySelectorAll('[data-external-agent-account]').length === 4
      && serverStore.providers.codebuddy.accounts.length === 4 && externalRow('cb-lease') !== null,
    '外部 Agent 409 后本地账号列表不变且账号保留',
    JSON.stringify(serverStore.providers.codebuddy.accounts.map((account) => account.id)),
  )
  const plainRemovesBeforeExternal = postsFor('remove-account', 'codebuddy').filter((item) => item.body?.accountId === 'cb-plain').length
  await click(buttonByText(externalRow('cb-plain'), '移除'), '直接移除非当前非最后外部 Agent 账号')
  check(
    await waitFor(() => externalRow('cb-plain') === null
      && postsFor('remove-account', 'codebuddy').filter((item) => item.body?.accountId === 'cb-plain').length === plainRemovesBeforeExternal + 1
      && dialog()?.querySelector('[data-confirm-remove="cb-plain"]') === null, 2500),
    '外部 Agent 非当前非最后账号直接移除且无确认条',
  )
  await click(buttonByText(externalRow('cb-current'), '移除'), '再次移除当前默认 CodeBuddy 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="cb-current"]') !== null, 2000), '再次点击移除当前默认外部 Agent 账号弹出确认条')
  await click(dialog()?.querySelector('[data-confirm-remove-submit="cb-current"]') ?? null, '确认移除当前默认外部 Agent 账号')
  check(
    await waitFor(() => externalRow('cb-current') === null
      && postsFor('remove-account', 'codebuddy').some((item) => item.body?.accountId === 'cb-current')
      && dialog()?.querySelectorAll('[data-external-agent-account]').length === 2, 2500),
    '外部 Agent 点击「确认移除」执行删除并更新列表',
    JSON.stringify(serverStore.providers.codebuddy.accounts.map((account) => account.id)),
  )
  check(
    externalRow('cb-backup')?.querySelector('.ps-tag.ps-ok')?.textContent === '当前',
    '外部 Agent 确认移除默认账号后 Backup 成为当前账号',
    externalRow('cb-backup')?.textContent,
  )
  const removeProviderPostsBefore = postsFor('remove-provider', 'codebuddy').length
  await click(dialog()?.querySelector('[data-external-agent-remove-provider="codebuddy"]') ?? null, '移除提供商 CodeBuddy（租约存在）')
  check(
    await waitFor(() => postsFor('remove-provider', 'codebuddy').length === removeProviderPostsBefore + 1
      && (dialog()?.querySelector('[data-external-agent-notice="error"]')?.textContent ?? '').includes('当前有活跃会话正在使用中'), 2500),
    '外部 Agent removeProvider 收到 409 后以 role=alert 展示错误',
    dialog()?.querySelector('[data-external-agent-notice="error"]')?.outerHTML,
  )
  check(
    dialog() !== null && dialogTitle() === 'CodeBuddy / WorkBuddy Code 账号'
      && dialog()?.querySelector('[data-external-agent-notice="error"]')?.getAttribute('role') === 'alert'
      && dialog()?.querySelectorAll('[data-external-agent-account]').length === 2
      && serverStore.providers.codebuddy?.enabled === true
      && serverStore.providers.codebuddy.accounts.length === 2
      && mainRow('codebuddy')?.textContent.includes('2 个账号'),
    '外部 Agent removeProvider 409 后弹窗不关闭且主列表/账号列表不变',
    JSON.stringify({ title: dialogTitle(), accounts: serverStore.providers.codebuddy?.accounts?.map((account) => account.id), row: mainRow('codebuddy')?.textContent }),
  )
  cbLease.release()
  const removeProviderPostsAfterRelease = postsFor('remove-provider', 'codebuddy').length
  await click(dialog()?.querySelector('[data-external-agent-remove-provider="codebuddy"]') ?? null, '释放租约后移除提供商 CodeBuddy')
  check(
    await waitFor(() => dialog() === null && postsFor('remove-provider', 'codebuddy').length === removeProviderPostsAfterRelease + 1
      && mainRow('codebuddy') === null && serverStore.providers.codebuddy === undefined, 3500),
    '释放租约后 removeProvider 成功并关闭弹窗、移除主列表行',
    JSON.stringify({ title: dialogTitle(), providers: Object.keys(serverStore.providers) }),
  )
  // Last-account soft confirmation on a separate external provider.
  serverStore = mutateExternalAgentStore(serverStore, { action: 'enable', provider: 'codebuddy', command: '' }, serverEnv)
  const cbOnlyHome = join(dirs.dshHome, 'provider-agent-auth', 'codebuddy', 'cb-only')
  mkdirSync(cbOnlyHome, { recursive: true })
  serverStore = mutateExternalAgentStore(serverStore, { action: 'add-account', provider: 'codebuddy', id: 'cb-only', label: 'CB Only', home: cbOnlyHome }, serverEnv)
  saveExternalAgentStore(serverStore, serverEnv)
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(await waitFor(() => mainRow('codebuddy')?.textContent.includes('1 个账号'), 3000), 'CodeBuddy 单账号行刷新出现', mainRow('codebuddy')?.textContent)
  await click(mainRow('codebuddy')?.querySelector('[data-external-agent-manage="codebuddy"]') ?? null, 'CodeBuddy 管理账号（最后账号确认）')
  check(await waitFor(() => dialogTitle() === 'CodeBuddy / WorkBuddy Code 账号' && dialog()?.querySelector('[data-external-agent-account="cb-only"]') !== null, 3000), 'CodeBuddy 账号弹窗展示唯一账号')
  await click(buttonByText(dialog()?.querySelector('[data-external-agent-account="cb-only"]'), '移除'), '移除最后的外部 Agent 账号')
  check(await waitFor(() => dialog()?.querySelector('[data-confirm-remove="cb-only"]') !== null, 2000), '移除最后一个外部 Agent 账号弹出确认条')
  includes(
    dialog()?.querySelector('[data-confirm-remove="cb-only"]')?.textContent ?? '',
    '这是最后一个账号，移除后该提供商将停用且无可用账号，确认移除「CB Only」吗？',
    '外部 Agent 最后账号确认条展示精确停用文案',
  )
  const cbOnlyRemovesBefore = postsFor('remove-account', 'codebuddy').length
  await click(dialog()?.querySelector('[data-confirm-remove-cancel="cb-only"]') ?? null, '取消移除最后一个外部 Agent 账号')
  check(
    await waitFor(() => dialog()?.querySelector('[data-confirm-remove="cb-only"]') === null, 1500)
      && postsFor('remove-account', 'codebuddy').length === cbOnlyRemovesBefore
      && dialog()?.querySelector('[data-external-agent-account="cb-only"]') !== null,
    '外部 Agent 取消移除最后账号不发请求且账号保留',
  )
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭 CodeBuddy 账号弹窗（最后账号确认）')
  check(await waitFor(() => dialog() === null, 2000), 'CodeBuddy 保护场景弹窗关闭')

  // --- 8d. Model DeleteAccountDialog: inUse true blocks without settings.mutate; 404 falls back and deletes ---
  accountInUseState.mode = 'all'
  await click(buttonByText(modelRow('openai'), '管理账号'), 'OpenAI 管理账号（inUse 场景）')
  check(
    await waitFor(() => dialogTitle() === 'OpenAI API 账号' && dialog()?.querySelectorAll('.ps-accountRow').length === 2, 3000),
    'OpenAI 账号弹窗打开并展示 2 个账号（inUse 场景）',
    `${dialogTitle()} | ${dialog()?.textContent}`,
  )
  await click(buttonByText(modelAccountRowByLabel('Backup Live'), '移除'), '移除使用中的模型账号 Backup Live')
  check(await waitFor(() => dialogTitle() === '删除这个账号？', 3000), '模型账号 inUse 场景打开 DeleteAccountDialog')
  check(
    deleteImpact()?.textContent === '该账号为当前默认账号，移除后将自动切换为「Unconfigured Live」。',
    'DeleteAccountDialog 在 inUse 场景仍展示当前默认账号切换影响',
    deleteImpact()?.textContent,
  )
  const mutateBeforeInUseModel = settingsMutateCalls
  const inUseModelAccountsBefore = structuredClone(state.own.providers.find((provider) => provider.id === 'openai')?.accounts)
  await click(buttonByText(dialog(), '删除账号'), '在 inUse 时点击删除账号')
  check(
    await waitFor(() => dialogTitle() === '删除这个账号？'
      && dialog()?.querySelector('.pa-error[role="alert"]')?.textContent === '该账号当前正被活跃会话使用中，请先关闭或切换相关会话后再移除。', 3000),
    '模型账号 inUse:true 时在 role=alert 中展示使用中错误',
    dialog()?.outerHTML?.slice(-500),
  )
  check(
    settingsMutateCalls === mutateBeforeInUseModel
      && JSON.stringify(state.own.providers.find((provider) => provider.id === 'openai')?.accounts) === JSON.stringify(inUseModelAccountsBefore)
      && accountInUseState.lastQuery?.provider === 'openai' && accountInUseState.lastQuery?.ref === 'OPENAI_API_KEY_2',
    '模型账号 inUse 拦截不调用 settings.mutate 且本地账号列表不变',
    JSON.stringify({ mutateCalls: settingsMutateCalls - mutateBeforeInUseModel, accounts: state.own.providers.find((provider) => provider.id === 'openai')?.accounts, lastQuery: accountInUseState.lastQuery }),
  )
  accountInUseState.mode = '404'
  await click(buttonByText(dialog(), '删除账号'), 'in-use 探测 404 时再次点击删除账号')
  check(await waitFor(() => dialog() === null, 4000), 'in-use 探测 404 静默降级并正常删除关闭弹窗')
  check(
    settingsMutateCalls > mutateBeforeInUseModel
      && state.own.providers.find((provider) => provider.id === 'openai')?.accounts.map((account) => account.label).join(',') === 'Unconfigured Live'
      && modelRow('openai')?.textContent.includes('1 个账号'),
    'in-use 探测 404 时正常调用 settings.mutate 删除账号并刷新列表',
    JSON.stringify({ mutateCalls: settingsMutateCalls - mutateBeforeInUseModel, accounts: state.own.providers.find((provider) => provider.id === 'openai')?.accounts, row: modelRow('openai')?.textContent }),
  )
  accountInUseState.mode = 'allow'

  // =======================================================================
  // 9. Custom ACP Agent provider DOM flow (task-73)
  // =======================================================================
  serverStore = defaultExternalAgentStore()
  saveExternalAgentStore(serverStore, serverEnv)
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(await waitFor(() => mainRow('codebuddy') === null && mainExternalRows().length === 0, 3000), '自定义 ACP 场景前清空外部 Agent 主列表', JSON.stringify(mainExternalIds()))
  const customAgentId = 'dom-custom-acp'
  const customIdInput = () => addPanel()?.querySelector('[data-add-mode="custom-agent"] [data-custom-agent-id]') ?? null
  const customNameInput = () => addPanel()?.querySelector('[data-add-mode="custom-agent"] [data-custom-agent-name]') ?? null
  const customCommandInput = () => addPanel()?.querySelector('[data-add-mode="custom-agent"] [data-custom-agent-command]') ?? null
  const customArgsInput = () => addPanel()?.querySelector('[data-add-mode="custom-agent"] [data-custom-agent-args]') ?? null
  const customLoginHintInput = () => addPanel()?.querySelector('[data-custom-agent-login-hint]') ?? null
  const customSummaryInput = () => addPanel()?.querySelector('[data-custom-agent-summary]') ?? null
  const customTestResult = () => addPanel()?.querySelector('[data-custom-agent-test-result]') ?? null
  const customEnvEditor = () => addPanel()?.querySelector('[data-custom-agent-env-editor="true"]') ?? null
  const customEnvRows = () => [...(customEnvEditor()?.querySelectorAll('[data-env-row]') ?? [])]
  const customEnvPairs = () => customEnvRows().map((row) => [
    row.querySelector('[data-env-key="true"]')?.value ?? '',
    row.querySelector('[data-env-value="true"]')?.value ?? '',
  ])
  const addCustomEnvRow = async () => {
    await click(customEnvEditor()?.querySelector('[data-env-add="true"]') ?? null, '点击 [data-env-add] 新增环境变量行')
  }
  const setCustomEnvRow = async (index, key, value) => {
    await setInput(customEnvRows()[index]?.querySelector('[data-env-key="true"]') ?? null, key, `填写第 ${index} 行 [data-env-key]`)
    await setInput(customEnvRows()[index]?.querySelector('[data-env-value="true"]') ?? null, value, `填写第 ${index} 行 [data-env-value]`)
  }
  const editEnvEditor = () => dialog()?.querySelector('[data-custom-agent-edit-env-editor="true"]') ?? null
  const editEnvRows = () => [...(editEnvEditor()?.querySelectorAll('[data-env-row]') ?? [])]
  const editEnvPairs = () => editEnvRows().map((row) => [
    row.querySelector('[data-env-key="true"]')?.value ?? '',
    row.querySelector('[data-env-value="true"]')?.value ?? '',
  ])
  const setEditEnvRow = async (index, key, value) => {
    await setInput(editEnvRows()[index]?.querySelector('[data-env-key="true"]') ?? null, key, `填写编辑区第 ${index} 行 [data-env-key]`)
    await setInput(editEnvRows()[index]?.querySelector('[data-env-value="true"]') ?? null, value, `填写编辑区第 ${index} 行 [data-env-value]`)
  }

  await click(addTrigger(), '打开添加提供商（自定义 ACP）')
  check(await waitFor(() => addPanel() !== null, 2000), 'AddProviderDialog 打开（自定义 ACP 场景）')
  const customTab = addPanel()?.querySelector('[data-add-tab="custom-agent"]') ?? null
  await click(customTab, '切换到第 3 个标签页 [data-add-tab="custom-agent"]')
  check(await waitFor(() => addPanel()?.querySelector('[data-add-mode="custom-agent"]') !== null, 2000), 'AddProviderDialog 渲染 [data-add-mode="custom-agent"] 面板')
  check(customTab?.getAttribute('aria-selected') === 'true', '自定义 ACP 标签页 aria-selected=true')
  check(customIdInput() === null, '[data-add-mode="custom-agent"] 内不存在 [data-custom-agent-id] 输入框', customIdInput()?.outerHTML)
  check(customNameInput() !== null && customCommandInput() !== null && customArgsInput() !== null, '自定义 ACP 主区渲染 name/command/args 输入框（无 id）')
  check(customCommandInput()?.hasAttribute('data-autofocus') === true, '[data-custom-agent-command] 带 data-autofocus 属性', customCommandInput()?.outerHTML?.slice(0, 240))
  check(addPanel()?.querySelector('[data-add-mode="custom-agent"] [data-custom-agent-isolation-mode]') === null, '添加区不存在 [data-custom-agent-isolation-mode]')
  check(addPanel()?.querySelector('[data-add-mode="custom-agent"] [data-custom-agent-isolation-env]') === null, '添加区不存在 [data-custom-agent-isolation-env]')
  check(addPanel()?.querySelector('[data-add-mode="custom-agent"] textarea[data-custom-agent-env]') === null, '添加区不存在原 textarea[data-custom-agent-env]')
  await setInput(customNameInput(), 'DOM Custom ACP', '填写 [data-custom-agent-name]')
  await setInput(customCommandInput(), customCopilotPath, '填写 [data-custom-agent-command]')
  await setInput(customArgsInput(), '--acp --stdio "--label=DOM Agent"', '填写 [data-custom-agent-args]')
  const customDetails = addPanel()?.querySelector('details.pah-details') ?? null
  check(customDetails !== null, '自定义 ACP 高级区 details.pah-details 存在')
  await click(customDetails?.querySelector('summary') ?? null, '展开自定义 ACP 高级区')
  check(customDetails?.open === true, '自定义 ACP 高级区点击 summary 后展开', `open=${customDetails?.open}`)
  check(customEnvEditor() !== null && customLoginHintInput() === null && customSummaryInput() === null, '展开高级区后仅渲染结构化环境变量编辑器，无 loginHint/summary 输入框')
  check(addPanel()?.querySelector('textarea[data-custom-agent-env]') === null, '展开高级区后仍不存在原 textarea[data-custom-agent-env]')
  check(customEnvRows().length === 0 && (customEnvEditor()?.textContent ?? '').includes('暂未添加环境变量。'), 'EnvVarListEditor 初始为空态并显示「暂未添加环境变量。」提示', customEnvEditor()?.textContent)
  check(customEnvEditor()?.querySelector('[data-env-add="true"]')?.textContent.includes('添加环境变量') === true, '[data-env-add] 新增变量按钮文案包含「添加环境变量」', customEnvEditor()?.querySelector('[data-env-add="true"]')?.textContent)
  await addCustomEnvRow()
  check(
    customEnvRows().length === 1 && customEnvRows()[0]?.querySelector('[data-env-key="true"]') !== null
      && customEnvRows()[0]?.querySelector('[data-env-value="true"]') !== null && customEnvRows()[0]?.querySelector('[data-env-remove="true"]') !== null,
    '点击 [data-env-add] 后新增 1 行并渲染 [data-env-key]/[data-env-value]/[data-env-remove]',
    customEnvEditor()?.outerHTML?.slice(0, 500),
  )
  await setCustomEnvRow(0, 'TEMP_FLAG', 'temp-value')
  await addCustomEnvRow()
  check(customEnvRows().length === 2, '再次点击 [data-env-add] 新增第 2 行')
  await setCustomEnvRow(1, 'REMOVE_ME', 'remove-value')
  check(JSON.stringify(customEnvPairs()) === JSON.stringify([['TEMP_FLAG', 'temp-value'], ['REMOVE_ME', 'remove-value']]), '结构化行保存输入的 key/value', JSON.stringify(customEnvPairs()))
  await click(customEnvRows()[1]?.querySelector('[data-env-remove="true"]') ?? null, '点击第 2 行 [data-env-remove] 删除该行')
  check(await waitFor(() => customEnvRows().length === 1, 1500), '点击 [data-env-remove] 后环境变量行数由 2 降为 1', String(customEnvRows().length))
  check(JSON.stringify(customEnvPairs()) === JSON.stringify([['TEMP_FLAG', 'temp-value']]), '删除第 2 行后第 1 行 key/value 保持不变', JSON.stringify(customEnvPairs()))
  await setCustomEnvRow(0, 'STATIC_FLAG', 'dom-static')
  await addCustomEnvRow()

  const testCustomBefore = postsFor('test-custom').length
  await setCustomEnvRow(1, '', 'orphan-value')
  await click(addPanel()?.querySelector('[data-custom-agent-test]') ?? null, 'value 非空 key 为空时点击测试 ACP')
  check(
    await waitFor(() => customTestResult()?.getAttribute('data-custom-agent-test-result') === 'error' && (customTestResult()?.textContent ?? '').includes('变量名不能为空'), 2500),
    'value 非空 key 为空时显示 role=alert 校验「变量名不能为空」',
    customTestResult()?.outerHTML,
  )
  check(customTestResult()?.getAttribute('role') === 'alert', '空 key 校验结果 role=alert')
  check(postsFor('test-custom').length === testCustomBefore, '空 key 前端校验失败不发 test-custom 请求')

  await setCustomEnvRow(1, 'BAD-KEY', 'bad-value')
  await click(addPanel()?.querySelector('[data-custom-agent-test]') ?? null, '非法变量名 BAD-KEY 时点击测试 ACP')
  check(
    await waitFor(() => customTestResult()?.getAttribute('data-custom-agent-test-result') === 'error' && (customTestResult()?.textContent ?? '').includes('非法环境变量名'), 2500),
    '非法环境变量名显示 role=alert 校验「非法环境变量名」',
    customTestResult()?.outerHTML,
  )
  check(customTestResult()?.getAttribute('role') === 'alert', '非法变量名校验结果 role=alert')
  check(postsFor('test-custom').length === testCustomBefore, '非法变量名前端校验失败不发 test-custom 请求')

  await setCustomEnvRow(1, 'STATIC_FLAG', 'dup-value')
  await click(addPanel()?.querySelector('[data-custom-agent-test]') ?? null, '重复键 STATIC_FLAG 时点击测试 ACP')
  check(
    await waitFor(() => customTestResult()?.getAttribute('data-custom-agent-test-result') === 'error' && (customTestResult()?.textContent ?? '').includes('环境变量名重复'), 2500),
    '重复键显示 role=alert 校验「环境变量名重复」',
    customTestResult()?.outerHTML,
  )
  check(customTestResult()?.getAttribute('role') === 'alert', '重复键校验结果 role=alert')
  check(postsFor('test-custom').length === testCustomBefore, '重复键前端校验失败不发 test-custom 请求')

  await setCustomEnvRow(1, 'ANOTHER_FLAG', '1')
  await addCustomEnvRow()
  check(customEnvRows().length === 3 && JSON.stringify(customEnvPairs()[2]) === JSON.stringify(['', '']), '第三行保持空 key 与空 value 用于验证忽略空行', JSON.stringify(customEnvPairs()))

  customTestShouldFail = true
  await click(addPanel()?.querySelector('[data-custom-agent-test]') ?? null, '点击测试 ACP 握手（失败路径）')
  check(
    await waitFor(() => customTestResult()?.getAttribute('data-custom-agent-test-result') === 'error' && (customTestResult()?.textContent ?? '').includes('自定义 ACP 握手模拟失败'), 3500),
    '握手失败后渲染 [data-custom-agent-test-result="error"] 并展示错误文本',
    customTestResult()?.outerHTML,
  )
  check(customTestResult()?.getAttribute('role') === 'alert' && (customTestResult()?.textContent ?? '').includes('自定义 ACP 握手模拟失败'), '握手失败结果 role=alert 并展示错误文本', customTestResult()?.textContent)
  check(postsFor('test-custom').length === testCustomBefore + 1, '失败路径发送一次 test-custom 请求')
  let testCustomPost = postsFor('test-custom').at(-1)
  check(
    testCustomPost?.body?.action === 'test-custom' && !Object.prototype.hasOwnProperty.call(testCustomPost?.body ?? {}, 'id')
      && !Object.prototype.hasOwnProperty.call(testCustomPost?.body ?? {}, 'isolationMode')
      && !Object.prototype.hasOwnProperty.call(testCustomPost?.body ?? {}, 'isolationEnv')
      && testCustomPost?.body?.name === 'DOM Custom ACP' && testCustomPost?.body?.command === customCopilotPath
      && JSON.stringify(testCustomPost?.body?.acpArgs) === JSON.stringify(['--acp', '--stdio', '--label=DOM Agent'])
      && JSON.stringify(testCustomPost?.body?.staticEnv) === JSON.stringify({ STATIC_FLAG: 'dom-static', ANOTHER_FLAG: '1' }),
    '失败 test-custom 请求不含 id/isolationMode/isolationEnv，携带解析后的 acpArgs 与聚合 staticEnv（忽略空行）',
    bodyDetail(testCustomPost),
  )
  check(serverStore.providers[customAgentId] === undefined, 'test-custom 失败后未落库自定义提供商')

  customTestShouldFail = false
  await click(addPanel()?.querySelector('[data-custom-agent-test]') ?? null, '点击测试 ACP 握手（成功路径）')
  check(await waitFor(() => customTestResult()?.getAttribute('data-custom-agent-test-result') === 'ok', 3500), '握手成功后渲染 [data-custom-agent-test-result="ok"]', customTestResult()?.outerHTML)
  check(customTestResult()?.getAttribute('role') === 'status' && (customTestResult()?.textContent ?? '').includes('握手成功') && (customTestResult()?.textContent ?? '').includes('MockCustomACP'), '握手成功结果 role=status 并展示 agentName 与耗时', customTestResult()?.textContent)
  check(postsFor('test-custom').length === testCustomBefore + 2, '成功路径再发送一次 test-custom 请求')
  testCustomPost = postsFor('test-custom').at(-1)
  check(
    !Object.prototype.hasOwnProperty.call(testCustomPost?.body ?? {}, 'id')
      && !Object.prototype.hasOwnProperty.call(testCustomPost?.body ?? {}, 'isolationMode')
      && !Object.prototype.hasOwnProperty.call(testCustomPost?.body ?? {}, 'isolationEnv')
      && testCustomPost?.body?.name === 'DOM Custom ACP' && testCustomPost?.body?.command === customCopilotPath
      && JSON.stringify(testCustomPost?.body?.acpArgs) === JSON.stringify(['--acp', '--stdio', '--label=DOM Agent'])
      && JSON.stringify(testCustomPost?.body?.staticEnv) === JSON.stringify({ STATIC_FLAG: 'dom-static', ANOTHER_FLAG: '1' }),
    '成功 test-custom 请求仍不含 id/isolation 字段并携带 acpArgs 与聚合 staticEnv',
    bodyDetail(testCustomPost),
  )
  check(serverStore.providers[customAgentId] === undefined, 'test-custom 成功同样不落库提供商')

  const addCustomBefore = postsFor('add-custom-provider').length
  await click(buttonByText(addPanel(), '添加提供商'), '点击「添加提供商」提交自定义 ACP 创建')
  check(await waitFor(() => addPanel() === null, 4000), '创建自定义 ACP 后 AddProviderDialog 关闭')
  check(postsFor('add-custom-provider').length === addCustomBefore + 1, '创建点击发送一次 add-custom-provider 请求')
  const addCustomPost = postsFor('add-custom-provider').at(-1)
  check(
    addCustomPost?.body?.action === 'add-custom-provider' && !Object.prototype.hasOwnProperty.call(addCustomPost?.body ?? {}, 'id')
      && !Object.prototype.hasOwnProperty.call(addCustomPost?.body ?? {}, 'isolationMode')
      && !Object.prototype.hasOwnProperty.call(addCustomPost?.body ?? {}, 'isolationEnv')
      && addCustomPost?.body?.name === 'DOM Custom ACP' && addCustomPost?.body?.command === customCopilotPath
      && JSON.stringify(addCustomPost?.body?.acpArgs) === JSON.stringify(['--acp', '--stdio', '--label=DOM Agent'])
      && JSON.stringify(addCustomPost?.body?.staticEnv) === JSON.stringify({ STATIC_FLAG: 'dom-static', ANOTHER_FLAG: '1' })
      && !Object.prototype.hasOwnProperty.call(addCustomPost?.body ?? {}, 'loginCommandText')
      && !Object.prototype.hasOwnProperty.call(addCustomPost?.body ?? {}, 'summary'),
    'add-custom-provider 请求不含 id/isolationMode/isolationEnv/loginCommandText/summary，携带结构化 staticEnv/args',
    bodyDetail(addCustomPost),
  )
  check(Object.keys(serverStore.providers).length === 1 && Object.keys(serverStore.providers)[0] === customAgentId, 'Host 自动派生 provider ID dom-custom-acp', JSON.stringify(Object.keys(serverStore.providers)))
  check(
    serverStore.providers[customAgentId]?.custom === true
      && JSON.stringify(serverStore.providers[customAgentId]?.isolation) === JSON.stringify({ mode: 'home-full', envVar: '' })
      && serverStore.providers[customAgentId]?.accounts.length === 1
      && serverStore.providers[customAgentId]?.accounts[0]?.id === 'host' && serverStore.providers[customAgentId]?.active === 'host',
    'mock store 写入自定义提供商、默认 isolation home-full 及默认 host 账号',
    JSON.stringify(serverStore.providers[customAgentId]),
  )
  const createdCustomSnapshot = serverStore.providers[customAgentId] === undefined ? undefined
    : snapshotExternalAgents(serverStore, serverEnv, process.platform).find((row) => row.id === customAgentId)
  check(
    createdCustomSnapshot?.isolationMode === 'home-full' && createdCustomSnapshot?.isolationEnvVar === ''
      && createdCustomSnapshot?.isolationEnv === 'HOME' && createdCustomSnapshot?.supportsIsolatedAccounts === true,
    '新建自定义 ACP snapshot 为 isolationMode:home-full、isolationEnvVar:""、isolationEnv:HOME、supportsIsolatedAccounts:true',
    JSON.stringify(createdCustomSnapshot),
  )
  check(await waitFor(() => mainRow(customAgentId) !== null, 3500), '主设置页 ExternalAgentProvidersList 出现自定义提供商行')
  check(mainRow(customAgentId)?.querySelector('[data-custom-agent-badge="true"]')?.textContent.trim() === '自定义 ACP', '主列表行显示 [data-custom-agent-badge="true"]「自定义 ACP」', mainRow(customAgentId)?.outerHTML?.slice(0, 500))
  check(mainRow(customAgentId)?.textContent.includes('DOM Custom ACP') === true && mainRow(customAgentId)?.textContent.includes('1 个账号') === true, '主列表行显示自定义名称与 1 个账号')
  check(mainRow(customAgentId)?.querySelector(`[data-external-agent-manage="${customAgentId}"]`)?.textContent.trim() === '管理账号', '自定义 ACP 主列表按钮文案为「管理账号」')

  await click(mainRow(customAgentId)?.querySelector(`[data-external-agent-manage="${customAgentId}"]`) ?? null, '打开自定义 ACP 账号管理弹窗')
  check(await waitFor(() => dialogTitle() === 'DOM Custom ACP 账号', 3500), '自定义 ACP 账号弹窗打开', dialogTitle())
  check(dialog()?.querySelector('[data-custom-agent-header="true"]') !== null, '弹窗显示 [data-custom-agent-header="true"] 自定义头部')
  check(clientPanel(dialog(), customAgentId) === null && dialog()?.querySelector('[data-external-agent-cli]') === null, '自定义 ACP 弹窗隐藏 AgentClientPanel 和内置 CLI 行')
  check(
    dialog()?.querySelector('[data-custom-agent-command-summary]')?.textContent === `${customCopilotPath} --acp --stdio --label=DOM Agent`,
    '命令摘要 [data-custom-agent-command-summary] 展示 command 与 acpArgs',
    dialog()?.querySelector('[data-custom-agent-command-summary]')?.textContent,
  )
  check(dialog()?.querySelector('[data-custom-agent-provider-summary]') === null, '未配置 summary 时弹窗不渲染自定义 summary')
  check(accountIds().length === 1 && accountIds()[0] === 'host', '自定义 ACP 弹窗初始仅展示 host 账号', JSON.stringify(accountIds()))
  check(dialog()?.querySelectorAll('[data-external-agent-action="login"]').length === 0, '自定义 ACP 不显示厂商「登录/重新登录」按钮')

  // Edit ACP config and save.
  await click(dialog()?.querySelector('[data-custom-agent-edit="true"]') ?? null, '点击 [data-custom-agent-edit] 编辑 ACP 配置')
  check(await waitFor(() => dialog()?.querySelector('[data-custom-agent-editor="true"]') !== null, 2000), '显示自定义 ACP 编辑表单')
  const editField = (attr) => dialog()?.querySelector(`[${attr}]`) ?? null
  check(dialog()?.querySelector('[data-custom-agent-isolation-mode]') === null, '编辑区不存在 [data-custom-agent-isolation-mode]')
  check(dialog()?.querySelector('[data-custom-agent-isolation-env]') === null, '编辑区不存在 [data-custom-agent-isolation-env]')
  check(dialog()?.querySelector('[data-custom-agent-login-hint]') === null, '编辑区不存在 [data-custom-agent-login-hint]')
  check(dialog()?.querySelector('[data-custom-agent-summary]') === null, '编辑区不存在 [data-custom-agent-summary]')
  check(dialog()?.querySelector('textarea[data-custom-agent-env]') === null, '编辑区不存在原 textarea[data-custom-agent-env]')
  check(editEnvEditor() !== null && editEnvEditor()?.getAttribute('data-custom-agent-env-editor') === 'true' && editEnvEditor()?.getAttribute('data-custom-agent-edit-env-editor') === 'true', '编辑区渲染 [data-custom-agent-edit-env-editor="true"] 结构化编辑器')
  check(editField('data-custom-agent-edit-name')?.value === 'DOM Custom ACP', '编辑表单预填 name')
  check(editField('data-custom-agent-edit-command')?.value === customCopilotPath, '编辑表单预填 command')
  check(editField('data-custom-agent-edit-args')?.value === '--acp --stdio "--label=DOM Agent"', '编辑表单预填 args', editField('data-custom-agent-edit-args')?.value)
  check(editEnvRows().length === 2 && JSON.stringify(editEnvPairs()) === JSON.stringify([['STATIC_FLAG', 'dom-static'], ['ANOTHER_FLAG', '1']]), '编辑区自动回填 staticEnv 为两行结构化 [data-env-key]/[data-env-value]', JSON.stringify(editEnvPairs()))
  await setInput(editField('data-custom-agent-edit-name'), 'DOM Custom ACP v2', '编辑 name')
  await setInput(editField('data-custom-agent-edit-command'), updatedCopilotPath, '编辑 command')
  await setInput(editField('data-custom-agent-edit-args'), '--acp --stdio --profile "second profile"', '编辑 args')
  await setEditEnvRow(0, 'STATIC_FLAG', 'updated')
  await setEditEnvRow(1, 'UPDATED_FLAG', 'yes')
  check(JSON.stringify(editEnvPairs()) === JSON.stringify([['STATIC_FLAG', 'updated'], ['UPDATED_FLAG', 'yes']]), '编辑区结构化行修改后 key/value 更新', JSON.stringify(editEnvPairs()))
  const updateBefore = postsFor('update-custom-provider', customAgentId).length
  await click(dialog()?.querySelector('[data-custom-agent-save="true"]') ?? null, '点击 [data-custom-agent-save] 保存 ACP 配置')
  check(await waitFor(() => postsFor('update-custom-provider', customAgentId).length === updateBefore + 1 && dialog()?.querySelector('[data-custom-agent-editor="true"]') === null, 3500), '保存 ACP 配置后发送 update-custom-provider 并关闭编辑区')
  const updatePost = postsFor('update-custom-provider', customAgentId).at(-1)
  check(
    updatePost?.body?.action === 'update-custom-provider' && updatePost?.body?.provider === customAgentId
      && updatePost?.body?.name === 'DOM Custom ACP v2' && updatePost?.body?.command === updatedCopilotPath
      && JSON.stringify(updatePost?.body?.acpArgs) === JSON.stringify(['--acp', '--stdio', '--profile', 'second profile'])
      && JSON.stringify(updatePost?.body?.staticEnv) === JSON.stringify({ STATIC_FLAG: 'updated', UPDATED_FLAG: 'yes' })
      && !Object.prototype.hasOwnProperty.call(updatePost?.body ?? {}, 'isolationMode')
      && !Object.prototype.hasOwnProperty.call(updatePost?.body ?? {}, 'isolationEnv')
      && !Object.prototype.hasOwnProperty.call(updatePost?.body ?? {}, 'loginCommandText')
      && !Object.prototype.hasOwnProperty.call(updatePost?.body ?? {}, 'summary'),
    'update-custom-provider 请求不含 isolationMode/isolationEnv/loginCommandText/summary，携带修改后的结构化 staticEnv',
    bodyDetail(updatePost),
  )
  check(
    serverStore.providers[customAgentId]?.name === 'DOM Custom ACP v2'
      && JSON.stringify(serverStore.providers[customAgentId]?.isolation) === JSON.stringify({ mode: 'home-full', envVar: '' })
      && JSON.stringify(serverStore.providers[customAgentId]?.acpArgs) === JSON.stringify(['--acp', '--stdio', '--profile', 'second profile'])
      && JSON.stringify(serverStore.providers[customAgentId]?.staticEnv) === JSON.stringify({ STATIC_FLAG: 'updated', UPDATED_FLAG: 'yes' })
      && serverStore.providers[customAgentId]?.accounts.length === 1 && serverStore.providers[customAgentId]?.accounts[0]?.id === 'host',
    '更新后 store 保留默认 home-full 隔离与原有账号并写入新配置',
    JSON.stringify(serverStore.providers[customAgentId]),
  )
  check(await waitFor(() => dialogTitle() === 'DOM Custom ACP v2 账号', 2500), '更新后弹窗标题使用新名称', dialogTitle())
  check(dialog()?.querySelector('[data-custom-agent-command-summary]')?.textContent.includes(updatedCopilotPath) === true && dialog()?.querySelector('[data-custom-agent-command-summary]')?.textContent.includes('--profile second profile') === true, '更新后命令摘要刷新 command 与 args', dialog()?.querySelector('[data-custom-agent-command-summary]')?.textContent)
  check(dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent.includes('ACP 配置已保存。') === true, '保存成功提示「ACP 配置已保存。」')

  // Inline add account for isolated custom mode (no vendor login modal).
  const loginStartsBeforeCustomAdd = postsFor('login-flow-start').length
  await click(dialog()?.querySelector('[data-custom-agent-add-account="true"]') ?? null, '点击 [data-custom-agent-add-account] 内联添加账号')
  check(await waitFor(() => dialog()?.querySelector('[data-custom-agent-add-form="true"]') !== null, 2000), '显示 [data-custom-agent-add-form="true"] 内联表单')
  check(dialog()?.querySelector('[data-external-agent-login-modal]') === null, '内联添加账号不打开厂商登录弹窗')
  await setInput(dialog()?.querySelector('[data-custom-agent-account-label="true"]') ?? null, 'DOM Work', '填写自定义 ACP 账号备注')
  await click(dialog()?.querySelector('[data-custom-agent-add-account-submit="true"]') ?? null, '点击确认创建自定义 ACP 隔离账号')
  check(await waitFor(() => accountIds().length === 2 && accountIds().includes('dom-work'), 3500), '自定义 ACP 弹窗新增第二个隔离账号 dom-work', JSON.stringify(accountIds()))
  check(postsFor('login-flow-start').length === loginStartsBeforeCustomAdd && dialog()?.querySelector('[data-external-agent-login-modal]') === null, '内联添加账号不发送 login-flow-start 且不出现厂商登录弹窗')
  check(serverStore.providers[customAgentId]?.accounts.length === 2 && serverStore.providers[customAgentId]?.accounts.some((account) => account.id === 'dom-work'), '自定义 ACP store 写入第二个隔离账号')
  const domWorkHome = join(dirs.dshHome, 'provider-agent-auth', customAgentId, 'dom-work')
  check(existsSync(domWorkHome), '自定义 ACP 第二个隔离账号目录已创建')
  check(existsSync(join(domWorkHome, '.config')) && existsSync(join(domWorkHome, '.local', 'share')) && existsSync(join(domWorkHome, '.cache')), '默认 home-full 第二个隔离账号创建 .config/.local/share/.cache')
  if (process.platform === 'win32') {
    check(existsSync(join(domWorkHome, 'AppData', 'Roaming')) && existsSync(join(domWorkHome, 'AppData', 'Local')), '默认 home-full win32 第二个隔离账号创建 AppData/Roaming 与 AppData/Local')
  }
  check(dialog()?.querySelector('[data-external-agent-account="dom-work"]') !== null && dialog()?.querySelectorAll('[data-external-agent-action="login"]').length === 0, '新账号行不显示厂商登录按钮')
  check(await waitFor(() => dialog()?.querySelector(`[data-external-agent-load-balance="${customAgentId}"]`) !== null, 2500), '2 个账号后显示使用派生 ID 的 LoadBalanceRow')
  const customLbSwitch = () => dialog()?.querySelector(`[data-external-agent-load-balance="${customAgentId}"] button[role="switch"]`) ?? null
  check(customLbSwitch()?.getAttribute('aria-checked') === 'false', '自定义 ACP LoadBalanceRow 初始 aria-checked=false')
  const customLbBefore = postsFor('set-load-balance', customAgentId).length
  await click(customLbSwitch(), '切换自定义 ACP 负载均衡开关')
  check(
    await waitFor(() => postsFor('set-load-balance', customAgentId).length === customLbBefore + 1
      && customLbSwitch()?.getAttribute('aria-checked') === 'true'
      && serverStore.providers[customAgentId]?.loadBalance === true, 3000),
    'LoadBalanceRow 切换为开启并写入 store.loadBalance=true',
    JSON.stringify({ checked: customLbSwitch()?.getAttribute('aria-checked'), loadBalance: serverStore.providers[customAgentId]?.loadBalance }),
  )
  const customLbPost = lastPost('set-load-balance', customAgentId)
  check(customLbPost?.body?.provider === customAgentId && customLbPost?.body?.enabled === true, 'set-load-balance 请求携带 provider 与 enabled:true', bodyDetail(customLbPost))

  // Test connection on the isolated custom account.
  const customTestBefore = postsFor('test', customAgentId).length
  await click(dialog()?.querySelector('[data-external-agent-account="dom-work"] [data-external-agent-action="test"]') ?? null, '测试 dom-work 自定义 ACP 连接')
  check(
    await waitFor(() => postsFor('test', customAgentId).length === customTestBefore + 1
      && dialog()?.querySelector('[data-external-agent-account="dom-work"] [data-external-agent-test-result="ok"]') !== null, 3500),
    '测试连接成功后显示 data-external-agent-test-result="ok"',
  )
  const customTestResultText = dialog()?.querySelector('[data-external-agent-account="dom-work"] [data-external-agent-test-result="ok"]')?.textContent ?? ''
  check(customTestResultText.includes('握手成功') && customTestResultText.includes('MockCustomACP'), '测试连接结果显示握手成功与自定义 agentName', customTestResultText)
  const customTestPost = postsFor('test', customAgentId).at(-1)
  check(customTestPost?.body?.provider === customAgentId && customTestPost?.body?.accountId === 'dom-work', 'test 请求指向 dom-work 账号', bodyDetail(customTestPost))

  // remove-provider 409 leaves dialog/store/main row unchanged; release lease then removal succeeds.
  const customLease = acquireAccountLease({ providerId: customAgentId, accountId: 'host', env: { DSH_HOME: dirs.dshHome } })
  const customRemoveBefore = postsFor('remove-provider', customAgentId).length
  await click(dialog()?.querySelector(`[data-external-agent-remove-provider="${customAgentId}"]`) ?? null, '租约存在时点击移除自定义 ACP 提供商')
  check(
    await waitFor(() => postsFor('remove-provider', customAgentId).length === customRemoveBefore + 1
      && (dialog()?.querySelector('[data-external-agent-notice="error"]')?.textContent ?? '').includes('当前有活跃会话正在使用中'), 3500),
    '自定义 ACP remove-provider 收到 409 后显示使用中错误',
    dialog()?.querySelector('[data-external-agent-notice="error"]')?.outerHTML,
  )
  check(dialog()?.querySelector('[data-external-agent-notice="error"]')?.getAttribute('role') === 'alert', '自定义 ACP remove-provider 409 提示 role=alert')
  check(
    dialog() !== null && dialogTitle() === 'DOM Custom ACP v2 账号' && accountIds().length === 2
      && serverStore.providers[customAgentId]?.enabled === true && serverStore.providers[customAgentId]?.accounts.length === 2
      && mainRow(customAgentId)?.textContent.includes('2 个账号') === true,
    '自定义 ACP remove-provider 409 后弹窗不关闭且主列表/账号列表不变',
    JSON.stringify({ title: dialogTitle(), accounts: accountIds(), row: mainRow(customAgentId)?.textContent }),
  )
  customLease.release()
  const customRemoveAfterRelease = postsFor('remove-provider', customAgentId).length
  await click(dialog()?.querySelector(`[data-external-agent-remove-provider="${customAgentId}"]`) ?? null, '释放租约后点击移除自定义 ACP 提供商')
  check(
    await waitFor(() => dialog() === null && postsFor('remove-provider', customAgentId).length === customRemoveAfterRelease + 1
      && mainRow(customAgentId) === null && serverStore.providers[customAgentId] === undefined, 4000),
    '释放租约后自定义 ACP 提供商移除成功并关闭弹窗、移除主列表行',
    JSON.stringify({ title: dialogTitle(), providers: Object.keys(serverStore.providers) }),
  )
  check(!existsSync(join(dirs.dshHome, 'provider-agent-auth', customAgentId)), '自定义 ACP 移除成功后隔离目录清理')

  // Second scenario: only a launch command, display name left blank; edit clears name and falls back to command name.
  const commandOnlyPath = join(dirs.customTools, `command-only-agent${exeSuffix}`)
  writeFileSync(commandOnlyPath, 'fake command-only agent executable\n')
  await click(addTrigger(), '再次打开添加提供商（仅启动命令、名称留空）')
  check(await waitFor(() => addPanel() !== null, 2000), 'AddProviderDialog 再次打开（仅命令场景）')
  const secondCustomTab = addPanel()?.querySelector('[data-add-tab="custom-agent"]') ?? null
  await click(secondCustomTab, '切换到第 3 个标签页（仅命令场景）')
  check(await waitFor(() => addPanel()?.querySelector('[data-add-mode="custom-agent"]') !== null, 2000), '仅命令场景渲染 [data-add-mode="custom-agent"] 面板')
  check(addPanel()?.querySelector('[data-add-mode="custom-agent"] [data-custom-agent-id]') === null, '仅命令场景仍不存在 [data-custom-agent-id] 输入框')
  check(addPanel()?.querySelector('[data-custom-agent-command]')?.hasAttribute('data-autofocus') === true, '仅命令场景 [data-custom-agent-command] 仍带 data-autofocus')
  check(addPanel()?.querySelector('[data-custom-agent-isolation-mode]') === null && addPanel()?.querySelector('[data-custom-agent-isolation-env]') === null && addPanel()?.querySelector('textarea[data-custom-agent-env]') === null, '仅命令场景添加区仍不存在隔离控件与原环境变量 textarea')
  await setInput(addPanel()?.querySelector('[data-custom-agent-command]') ?? null, commandOnlyPath, '仅填写 [data-custom-agent-command]')
  check((addPanel()?.querySelector('[data-custom-agent-name]')?.value ?? '') === '', '名称输入框保持为空')
  const addCommandOnlyBefore = postsFor('add-custom-provider').length
  await click(buttonByText(addPanel(), '添加提供商'), '仅填启动命令点击「添加提供商」创建')
  check(await waitFor(() => addPanel() === null, 4000), '仅命令创建后 AddProviderDialog 关闭')
  check(postsFor('add-custom-provider').length === addCommandOnlyBefore + 1, '仅命令创建点击发送一次 add-custom-provider 请求')
  const commandOnlyAddPost = postsFor('add-custom-provider').at(-1)
  check(
    commandOnlyAddPost?.body?.action === 'add-custom-provider'
      && Object.prototype.hasOwnProperty.call(commandOnlyAddPost?.body ?? {}, 'name') && commandOnlyAddPost?.body?.name === ''
      && !Object.prototype.hasOwnProperty.call(commandOnlyAddPost?.body ?? {}, 'id')
      && !Object.prototype.hasOwnProperty.call(commandOnlyAddPost?.body ?? {}, 'isolationMode')
      && !Object.prototype.hasOwnProperty.call(commandOnlyAddPost?.body ?? {}, 'isolationEnv')
      && JSON.stringify(commandOnlyAddPost?.body?.staticEnv) === JSON.stringify({})
      && commandOnlyAddPost?.body?.command === commandOnlyPath,
    '仅命令创建请求携带 name:"" 且不含 id/isolationMode/isolationEnv，staticEnv 为空对象',
    bodyDetail(commandOnlyAddPost),
  )
  const commandOnlyId = 'command-only-agent'
  check(
    Object.keys(serverStore.providers).includes(commandOnlyId) && serverStore.providers[commandOnlyId]?.name === 'command-only-agent'
      && serverStore.providers[commandOnlyId]?.id === undefined
      && JSON.stringify(serverStore.providers[commandOnlyId]?.isolation) === JSON.stringify({ mode: 'home-full', envVar: '' }),
    'Host 从命令路径自动派生名称与 ID command-only-agent，默认 isolation home-full',
    JSON.stringify(serverStore.providers[commandOnlyId]),
  )
  check(await waitFor(() => mainRow(commandOnlyId) !== null, 3500), '主列表出现仅命令创建的自定义提供商行', JSON.stringify(mainExternalIds()))
  check(
    mainRow(commandOnlyId)?.textContent.includes('command-only-agent') === true
      && mainRow(commandOnlyId)?.querySelector('[data-custom-agent-badge="true"]')?.textContent.trim() === '自定义 ACP',
    '主列表渲染自动派生命令名 command-only-agent 与「自定义 ACP」徽标',
    mainRow(commandOnlyId)?.textContent,
  )
  await click(mainRow(commandOnlyId)?.querySelector(`[data-external-agent-manage="${commandOnlyId}"]`) ?? null, '打开仅命令创建的自定义 ACP 管理弹窗')
  check(await waitFor(() => dialogTitle() === 'command-only-agent 账号', 3000), '仅命令创建后弹窗标题为自动派生名称 command-only-agent 账号', dialogTitle())
  check(
    dialog()?.querySelector('[data-custom-agent-command-summary]')?.textContent === commandOnlyPath,
    '仅命令创建的摘要展示启动命令',
    dialog()?.querySelector('[data-custom-agent-command-summary]')?.textContent,
  )
  await click(dialog()?.querySelector('[data-custom-agent-edit="true"]') ?? null, '打开仅命令提供商编辑区')
  check(await waitFor(() => dialog()?.querySelector('[data-custom-agent-editor="true"]') !== null, 2000), '仅命令提供商编辑区显示')
  check(dialog()?.querySelector('[data-custom-agent-edit-name]')?.value === 'command-only-agent', '编辑区预填自动派生名称')
  check(dialog()?.querySelector('[data-custom-agent-edit-command]')?.value === commandOnlyPath, '编辑区预填启动命令')
  check(dialog()?.querySelector('[data-custom-agent-isolation-mode]') === null && dialog()?.querySelector('[data-custom-agent-isolation-env]') === null && dialog()?.querySelector('textarea[data-custom-agent-env]') === null, '仅命令提供商编辑区同样不存在隔离控件与原环境变量 textarea')
  check(editEnvEditor() !== null && editEnvRows().length === 0 && (editEnvEditor()?.textContent ?? '').includes('暂未添加环境变量。'), '仅命令提供商编辑区回填空态 EnvVarListEditor')
  await setInput(dialog()?.querySelector('[data-custom-agent-edit-name]') ?? null, '', '清空编辑配置区名称')
  await setInput(dialog()?.querySelector('[data-custom-agent-edit-command]') ?? null, updatedCopilotPath, '编辑命令为 updated 可执行路径')
  const commandOnlyUpdateBefore = postsFor('update-custom-provider', commandOnlyId).length
  await click(dialog()?.querySelector('[data-custom-agent-save="true"]') ?? null, '名称留空保存自定义 ACP 配置')
  check(
    await waitFor(() => postsFor('update-custom-provider', commandOnlyId).length === commandOnlyUpdateBefore + 1
      && dialog()?.querySelector('[data-custom-agent-editor="true"]') === null, 3500),
    '清空名称保存发送 update-custom-provider 并关闭编辑区',
  )
  const commandOnlyUpdatePost = postsFor('update-custom-provider', commandOnlyId).at(-1)
  check(
    commandOnlyUpdatePost?.body?.action === 'update-custom-provider' && commandOnlyUpdatePost?.body?.provider === commandOnlyId
      && Object.prototype.hasOwnProperty.call(commandOnlyUpdatePost?.body ?? {}, 'name') && commandOnlyUpdatePost?.body?.name === ''
      && !Object.prototype.hasOwnProperty.call(commandOnlyUpdatePost?.body ?? {}, 'isolationMode')
      && !Object.prototype.hasOwnProperty.call(commandOnlyUpdatePost?.body ?? {}, 'isolationEnv')
      && JSON.stringify(commandOnlyUpdatePost?.body?.staticEnv) === JSON.stringify({})
      && commandOnlyUpdatePost?.body?.command === updatedCopilotPath,
    '清空名称保存时 update-custom-provider 传 name:"" 与新命令且不含 isolation 字段、staticEnv 为空对象',
    bodyDetail(commandOnlyUpdatePost),
  )
  check(serverStore.providers[commandOnlyId]?.name === 'copilot-updated' && serverStore.providers[commandOnlyId]?.isolation?.mode === 'home-full', 'Host 在 name:"" 时回退派生新命令名 copilot-updated 并保留 home-full 隔离', JSON.stringify(serverStore.providers[commandOnlyId]))
  check(await waitFor(() => dialogTitle() === 'copilot-updated 账号', 3000), '清空名称保存后弹窗标题回退为命令名 copilot-updated 账号', dialogTitle())
  check(await waitFor(() => mainRow(commandOnlyId)?.textContent.includes('copilot-updated') === true, 3000), '清空名称保存后主列表回退显示命令名 copilot-updated', mainRow(commandOnlyId)?.textContent)
  check(dialog()?.querySelector('[data-external-agent-notice="ok"]')?.textContent.includes('ACP 配置已保存。') === true, '清空名称保存显示成功提示')
  await click(dialog()?.querySelector(`[data-external-agent-remove-provider="${commandOnlyId}"]`) ?? null, '移除仅命令自定义 ACP 提供商（清理）')
  check(
    await waitFor(() => dialog() === null && mainRow(commandOnlyId) === null && serverStore.providers[commandOnlyId] === undefined, 4000),
    '仅命令自定义 ACP 提供商清理后关闭弹窗并移除主行',
    JSON.stringify({ title: dialogTitle(), providers: Object.keys(serverStore.providers) }),
  )

  // =======================================================================
  // 10. Unified modal decoupled from filter tab, already-enabled add card,
  //     LOGIN_IN_PROGRESS removal confirm, and removing Grok / Antigravity
  // =======================================================================
  // 10a. Switch filter tab to 「模型」: agent rows disappear, yet opening Grok Build
  // account management from AddProviderDialog still opens the decoupled modal directly.
  const filterTab = (label) => [...container.querySelectorAll('.ps-seg button[role="tab"]')]
    .find((btn) => btn.textContent.trim() === label) ?? null
  await click(filterTab('模型'), '切换到「模型」筛选页签')
  check(await waitFor(() => agentSection() === null, 2000), '切到「模型」筛选页签时智能体列表区块隐藏')
  await click(addTrigger(), '「模型」页签下点＋添加提供商')
  check(await waitFor(() => addPanel() !== null && catalogSelect()?.querySelector('option[value="grok-build"]') !== undefined, 3000), '「模型」页签下 AddProviderDialog 打开')
  await setSelect(catalogSelect(), 'grok-build', '「模型」页签下选择已启用的 grok-build')
  const grokCardInModelTab = () => addPanel()?.querySelector('[data-external-agent-add="grok-build"]') ?? null
  check(await waitFor(() => grokCardInModelTab()?.querySelector('[data-external-agent-manage-from-add="grok-build"]') !== null, 3000), '「模型」页签下已启用 Grok Build 显示「管理账号」按钮')
  await click(grokCardInModelTab()?.querySelector('[data-external-agent-manage-from-add="grok-build"]'), '「模型」页签下点击 Grok Build 管理账号')
  check(
    await waitFor(() => addPanel() === null && dialog() !== null && dialogTitle() === 'Grok Build 账号', 3000),
    '在「模型」筛选页签下点管理账号直接弹出解耦的 Grok Build 账号弹窗',
    `addPanel=${addPanel() !== null} title=${dialogTitle()}`,
  )
  check(agentSection() === null, '打开解耦弹窗不会强行改变用户的「模型」筛选页签')
  await click(dialog()?.querySelector('.pa-close') ?? null, '关闭解耦的 Grok Build 账号弹窗')
  check(await waitFor(() => dialog() === null, 2000), '解耦的 Grok Build 账号弹窗关闭')
  await click(filterTab('全部'), '切回「全部」筛选页签')
  check(await waitFor(() => agentSection() !== null && grokRow() !== null, 2000), '切回「全部」后智能体列表重新展示')

  // 10b. Already-enabled external agent (codebuddy) in AddProviderDialog shows 管理账号
  // when command unchanged and 保存路径 when command is edited.
  serverStore = mutateExternalAgentStore(serverStore, { action: 'enable', provider: 'codebuddy', command: '' }, serverEnv)
  saveExternalAgentStore(serverStore, serverEnv)
  window.dispatchEvent(new Event('dsh-external-agents-changed'))
  check(await waitFor(() => mainRow('codebuddy') !== null, 3000), '重新启用 codebuddy 用于 10b/10c 验证')
  await click(addTrigger(), '打开 AddProviderDialog 检查已启用 codebuddy 按钮')
  check(await waitFor(() => addPanel() !== null && catalogSelect()?.querySelector('option[value="codebuddy"]') !== undefined, 3000), 'AddProviderDialog 打开（10b）')
  await setSelect(catalogSelect(), 'codebuddy', '选择已启用的 codebuddy')
  const cbAddCard10 = () => addPanel()?.querySelector('[data-external-agent-add="codebuddy"]') ?? null
  check(await waitFor(() => cbAddCard10()?.querySelector('[data-external-agent-manage-from-add="codebuddy"]')?.textContent.trim() === '管理账号', 3000), '已启用 codebuddy 路径未修改时显示「管理账号」按钮')
  await setInput(cbAddCard10()?.querySelector('[data-external-agent-command="true"]'), customCopilotPath, '修改已启用 codebuddy 命令路径')
  check(cbAddCard10()?.querySelector('[data-external-agent-enable="codebuddy"]')?.textContent.trim() === '保存路径', '修改路径后按钮切换为「保存路径」')
  await setInput(cbAddCard10()?.querySelector('[data-external-agent-command="true"]'), '', '恢复已启用 codebuddy 命令路径')
  check(cbAddCard10()?.querySelector('[data-external-agent-manage-from-add="codebuddy"]')?.textContent.trim() === '管理账号', '恢复原路径后按钮回到「管理账号」')
  await click(cbAddCard10()?.querySelector('[data-external-agent-manage-from-add="codebuddy"]'), '从添加卡片跳转 CodeBuddy 账号弹窗')
  check(await waitFor(() => addPanel() === null && dialog() !== null && dialogTitle() === 'CodeBuddy / WorkBuddy Code 账号', 3000), '从添加卡片直接打开 CodeBuddy 账号弹窗')

  // 10c. Removing provider during active login (409 LOGIN_IN_PROGRESS) shows inline
  // confirmation reminder and only deletes after confirming with force=true.
  activeLoginFlow = { provider: 'codebuddy' }
  await click(dialog()?.querySelector('[data-external-agent-remove-provider="codebuddy"]'), '登录进行中点击移除 codebuddy 提供商')
  check(
    await waitFor(() => dialog()?.querySelector('[data-confirm-remove-provider="codebuddy"]') !== null, 2500),
    '后端返回 409 LOGIN_IN_PROGRESS 时弹出内联确认提醒条',
    dialog()?.textContent?.slice(-300),
  )
  check(mainRow('codebuddy') !== null && serverStore.providers.codebuddy !== undefined, '未确认前 codebuddy 不被删除')
  await click(dialog()?.querySelector('[data-confirm-remove-provider-submit="codebuddy"]'), '确认移除进行中登录的 codebuddy 提供商')
  check(
    await waitFor(() => dialog() === null && mainRow('codebuddy') === null && serverStore.providers.codebuddy === undefined, 3000),
    '点击「确认移除」携带 force=true 取消登录并移除 codebuddy 提供商',
  )
  check(
    lastPost('remove-provider', 'codebuddy')?.body?.force === true,
    '二次确认发送 {action:"remove-provider",provider:"codebuddy",force:true}',
    bodyDetail(lastPost('remove-provider', 'codebuddy')),
  )

  // 10d. Removing Grok Build and Antigravity empties the 「智能体」 list cleanly (no built-in forced rows).
  await click(buttonByText(grokRow(), '管理账号'), '打开 Grok Build 弹窗以移除提供商')
  check(await waitFor(() => dialogTitle() === 'Grok Build 账号', 3000), 'Grok Build 弹窗打开（移除提供商）')
  await click(dialog()?.querySelector('[data-external-agent-remove-provider="grok-build"]'), '移除 Grok Build 提供商')
  check(await waitFor(() => dialog() === null && grokRow() === null, 3000), '移除 Grok Build 后主列表不再渲染 Grok Build 行')
  await click(buttonByText(googleRow(), '管理账号'), '打开 Antigravity 弹窗以移除提供商')
  check(await waitFor(() => dialogTitle() === 'Antigravity 账号', 3000), 'Antigravity 弹窗打开（移除提供商）')
  await click(dialog()?.querySelector('[data-external-agent-remove-provider="google-ai-plan"]'), '移除 Antigravity 提供商')
  check(await waitFor(() => dialog() === null && googleRow() === null, 3000), '移除 Antigravity 后主列表不再渲染 Antigravity 行')
  check(
    await waitFor(() => agentSection()?.querySelector('[data-agents-empty="true"]')?.textContent.trim() === '还没有智能体提供商', 2500),
    '全部智能体移除后展示统一空态「还没有智能体提供商」',
    agentSection()?.textContent,
  )

  exitCode = failures.length === 0 ? 0 : 1
} catch (error) {
  failures.push(`unexpected exception: ${error?.message ?? error}`)
  console.error('UNEXPECTED TEST EXCEPTION')
  console.error(error?.stack ?? error)
  exitCode = 1
} finally {
  try {
    if (root !== undefined) await act(async () => { root.unmount() })
  } catch { /* unmount best effort */ }
  for (const dispose of disposers.reverse()) {
    try { dispose() } catch { /* dispose best effort */ }
  }
  await sleep(100)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      rmSync(ROOT, { recursive: true, force: true })
      break
    } catch (error) {
      if (attempt === 2) {
        console.error(`WARN: temp dir cleanup failed: ${ROOT}: ${error?.message ?? error}`)
        exitCode = 1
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

check(
  unexpectedRoutes.length === 0,
  '所有请求均命中显式 mock 路由，无请求落入默认 fallback',
  JSON.stringify(unexpectedRoutes),
)
console.log('')
console.log(`${checks.filter(Boolean).length}/${checks.length} checks passed`)
console.log(`requests: catalog GET=${countRequests('GET', CATALOG_ENDPOINT)}, external GET=${countRequests('GET', EXTERNAL_ENDPOINT)}, external POST=${requests.filter((item) => item.method === 'POST' && item.url === EXTERNAL_ENDPOINT).length}, grok status GET=${countRequests('GET', GROK_STATUS_ENDPOINT)}, google accounts GET=${countRequests('GET', GOOGLE_ACCOUNTS_ENDPOINT)}`)
console.log(`external POST actions: ${requests.filter((item) => item.method === 'POST' && item.url === EXTERNAL_ENDPOINT).map((item) => `${item.body?.action}:${item.body?.provider}${item.body?.accountId ? `/${item.body.accountId}` : ''}`).join(', ')}`)
if (failures.length > 0) {
  console.log(`FAILED (${failures.length}): ${failures.join(' | ')}`)
  process.exitCode = 1
} else if (exitCode === 0) {
  console.log('EXTERNAL-AGENTS DOM OK')
} else {
  process.exitCode = 1
}
