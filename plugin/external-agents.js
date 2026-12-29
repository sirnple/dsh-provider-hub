/**
 * Declarative registry and multi-account manager for official non-Claude
 * Agent Providers (exclusive subscription / non-proxyable official CLIs).
 *
 * Authentication remains owned by each official CLI inside its system or
 * isolated home directory. This module never reads, stores, logs, or forwards
 * plaintext tokens or API keys; it manages only provider enablement, account
 * labels, isolated home paths, CLI discovery, ACP handshake probes, and
 * `dsh-acp-adapter` route projection.
 *
 * Anthropic Claude (`claude`, `claude-acp`, `claude-code`) is permanently
 * excluded from this registry and rejected by validation.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { scheduleOutsideHotReload } from './external-compaction.js'
import { checkAccountInUse } from './account-leases.js'
import { USAGE_ENV, usageSpoolDir } from './usage-spool.js'
import { getClientSourcePreference, resolveManagedClientLaunch } from './agent-clients.js'
import { openSystemBrowser } from './browser-open.js'

const PROXY_PATH = fileURLToPath(new URL('./external-acp-proxy.js', import.meta.url))
export const ACCOUNT_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
export const LOGIN_JOB_TTL_MS = 15 * 60_000

function clearLoginTimeout(job) {
  if (job?.timeoutTimer !== undefined) {
    clearTimeout(job.timeoutTimer)
    job.timeoutTimer = undefined
  }
}

/** Claude providers are permanently forbidden in Provider Hub. */
export const FORBIDDEN_AGENT_PROVIDER_IDS = Object.freeze(['claude', 'claude-acp', 'claude-code', 'anthropic-claude'])

/** Custom ACP Agent provider id format (two or more chars, lowercase). */
export const CUSTOM_AGENT_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
const CLAUDE_GUARD_PATTERN = /claude|anthropic/i
const CUSTOM_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const CUSTOM_FORBIDDEN_ENV_KEYS = new Set([
  'dsh_home',
  'path',
  'systemroot',
  'comspec',
  String(USAGE_ENV.provider).toLowerCase(),
  String(USAGE_ENV.ref).toLowerCase(),
  String(USAGE_ENV.spool).toLowerCase(),
])

function isClaudeAgentContent(value) {
  const values = Array.isArray(value) ? [...value, value.join(' '), value.join('')] : [String(value ?? '')]
  return values.some(item => CLAUDE_GUARD_PATTERN.test(String(item ?? '')))
}

function assertNoClaudeAgentContent(field, value) {
  if (isClaudeAgentContent(value)) {
    throw new Error(`自定义 Agent 的 ${field} 不得包含 Claude/Anthropic 相关内容（MITNC-1.0）`)
  }
}

function isReservedCustomAgentId(providerId) {
  const key = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (!key) return false
  if (key === 'grok' || key === 'grok-build' || key.startsWith('grok-')) return true
  if (key === 'google-ai-plan' || key === 'antigravity' || key === 'kimi') return true
  if (key.startsWith('acp-')) return true
  return EXTERNAL_AGENT_IDS.includes(key)
}

/** Display name derived from a configured ACP command when the user leaves it blank. */
export function deriveCustomAgentName(command) {
  const raw = typeof command === 'string' ? command.trim() : ''
  if (!raw) return ''
  const base = raw.split(/[\\/]/).pop() ?? ''
  const trimmed = base.replace(/\.(?:exe|cmd|bat|com|ps1|sh|mjs|cjs|js)$/i, '').trim().slice(0, 80)
  return trimmed || raw.slice(0, 80)
}

function customAgentIdSlug(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

function truncateCustomAgentIdBase(value, maxLength = 26) {
  return String(value ?? '').slice(0, maxLength).replace(/-+$/g, '')
}

/** Derive a unique, valid, non-reserved custom Agent id from a name and command. */
export function deriveCustomAgentId(name, command, store) {
  const nameSlug = customAgentIdSlug(typeof name === 'string' ? name : '')
  const commandSlug = customAgentIdSlug(deriveCustomAgentName(command))
  const slug = nameSlug.length >= 2 ? nameSlug : commandSlug
  let base
  if (!slug) {
    base = 'custom-agent'
  } else if (slug.length < 2 || !/^[a-z]/.test(slug)) {
    base = `custom-${slug}`
  } else {
    base = slug
  }
  base = truncateCustomAgentIdBase(base)
  if (!base || base.length < 2 || !/^[a-z]/.test(base)) base = 'custom-agent'
  if (isReservedCustomAgentId(base)) base = truncateCustomAgentIdBase(`custom-${base}`)
  const providers = store?.providers !== null && typeof store?.providers === 'object' && !Array.isArray(store?.providers)
    ? store.providers
    : {}
  const available = (candidate) => CUSTOM_AGENT_ID_PATTERN.test(candidate)
    && !isReservedCustomAgentId(candidate)
    && !Object.prototype.hasOwnProperty.call(providers, candidate)
  let candidate = base
  if (isReservedCustomAgentId(candidate) || !CUSTOM_AGENT_ID_PATTERN.test(candidate)) {
    candidate = 'custom-agent'
  }
  for (let suffixNumber = 2; !available(candidate); suffixNumber += 1) {
    const suffix = `-${suffixNumber}`
    const head = truncateCustomAgentIdBase(base, 32 - suffix.length)
    candidate = `${head || 'custom-agent'}${suffix}`
  }
  return candidate
}

function parseCustomAcpArgs(value) {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) {
    if (!value.every(item => typeof item === 'string')) throw new Error('acpArgs 必须为字符串数组')
    return [...value]
  }
  if (typeof value !== 'string') throw new Error('acpArgs 必须为字符串或字符串数组')
  const args = []
  let current = ''
  let started = false
  let quote = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (quote.length > 0) {
      if (char === quote) {
        quote = ''
        continue
      }
      if (char === '\\' && quote === '"' && (value[index + 1] === '"' || value[index + 1] === '\\')) {
        current += value[index + 1]
        index += 1
        started = true
        continue
      }
      current += char
      started = true
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) {
        args.push(current)
        current = ''
        started = false
      }
      continue
    }
    if (char === '\\' && index + 1 < value.length && (value[index + 1] === '"' || value[index + 1] === "'" || /\s/.test(value[index + 1]))) {
      current += value[index + 1]
      index += 1
      started = true
      continue
    }
    current += char
    started = true
  }
  if (quote.length > 0) throw new Error('acpArgs 引号未闭合')
  if (started) args.push(current)
  return args
}

function normalizeCustomStaticEnv(value) {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('staticEnv 必须为 Record<string, string>')
  const out = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!CUSTOM_ENV_NAME_PATTERN.test(key)) throw new Error(`staticEnv 环境变量名无效：${key}`)
    if (CUSTOM_FORBIDDEN_ENV_KEYS.has(key.toLowerCase())) throw new Error(`staticEnv 不得覆盖保留环境变量：${key}`)
    if (typeof raw !== 'string') throw new Error(`staticEnv 环境变量值必须为字符串：${key}`)
    out[key] = raw
  }
  return out
}

function normalizeCustomIsolation(modeValue, envValue) {
  const rawMode = modeValue === undefined || modeValue === null ? '' : String(modeValue).trim()
  const mode = rawMode === '' ? 'home-full' : rawMode
  if (!['home-full', 'home', 'env', 'none'].includes(mode)) throw new Error('isolationMode 仅支持 none、home 或 env，或统一的 home-full 模式')
  if (mode !== 'env') return { mode, envVar: '' }
  const envVar = typeof envValue === 'string' ? envValue.trim() : ''
  if (!CUSTOM_ENV_NAME_PATTERN.test(envVar)) throw new Error('isolationEnv 必须为有效的环境变量名')
  if (CUSTOM_FORBIDDEN_ENV_KEYS.has(envVar.toLowerCase())) throw new Error(`isolationEnv 不得使用保留环境变量：${envVar}`)
  return { mode, envVar }
}

function validateCustomAgentFields(input, { forTest = false } = {}) {
  const rawName = typeof input?.name === 'string' ? input.name.trim() : ''
  const rawCommand = typeof input?.command === 'string' ? input.command.trim() : ''
  if (!forTest) {
    if (rawName.length < 1 || rawName.length > 80) throw new Error('自定义 Agent 名称必须为 1–80 个字符')
  }
  if (!rawCommand) throw new Error('自定义 Agent 命令不能为空')
  if (rawCommand.length > 500) throw new Error('自定义 Agent 命令长度不能超过 500 个字符')
  assertNoClaudeAgentContent('name', rawName)
  assertNoClaudeAgentContent('command', rawCommand)
  if (input?.acpArgs !== undefined && input?.acpArgs !== null) assertNoClaudeAgentContent('acpArgs', input.acpArgs)
  const acpArgs = parseCustomAcpArgs(input?.acpArgs)
  assertNoClaudeAgentContent('acpArgs', acpArgs)
  const staticEnv = normalizeCustomStaticEnv(input?.staticEnv)
  if (forTest) {
    return { name: rawName || 'custom-test', command: rawCommand, acpArgs, staticEnv }
  }
  const isolationEnv = input?.isolationEnv === undefined || input?.isolationEnv === null
    ? ''
    : input.isolationEnv
  const isolation = normalizeCustomIsolation(input?.isolationMode, isolationEnv)
  const summary = typeof input?.summary === 'string' ? input.summary.trim().slice(0, 500) : ''
  const loginCommandText = typeof input?.loginCommandText === 'string' ? input.loginCommandText.trim() : ''
  return {
    name: rawName,
    command: rawCommand,
    acpArgs,
    staticEnv,
    isolation,
    isolationMode: isolation.mode,
    isolationEnv: isolation.envVar,
    summary,
    loginCommandText,
  }
}

function normalizeLoadedCustomProvider(id, entry) {
  if (!entry || typeof entry !== 'object' || entry.custom !== true) return undefined
  if (!CUSTOM_AGENT_ID_PATTERN.test(id) || isReservedCustomAgentId(id) || isClaudeAgentContent(id)) return undefined
  try {
    const command = typeof entry.command === 'string' ? entry.command.trim() : ''
    const name = typeof entry.name === 'string' && entry.name.trim().length > 0 ? entry.name.trim() : id
    if (!command) return undefined
    if (name.length > 80) return undefined
    const fields = validateCustomAgentFields({
      name,
      command,
      acpArgs: entry.acpArgs,
      staticEnv: entry.staticEnv,
      isolationMode: entry.isolation?.mode,
      isolationEnv: entry.isolation?.envVar,
      summary: entry.summary,
      loginCommandText: entry.loginCommandText,
    })
    return {
      custom: true,
      enabled: entry.enabled !== false,
      name: fields.name,
      summary: fields.summary,
      command: fields.command,
      acpArgs: fields.acpArgs,
      staticEnv: fields.staticEnv,
      loginCommandText: fields.loginCommandText,
      isolation: fields.isolation,
      dismissedHost: entry.dismissedHost === true,
      loadBalance: entry.loadBalance === true,
    }
  } catch {
    return undefined
  }
}

/**
 * Official non-Claude Agent Providers that require their own vendor CLI.
 * Each definition is strictly data-driven so adding or updating a vendor CLI
 * does not duplicate store, projection, HTTP, or UI code.
 */
export const EXTERNAL_AGENT_SPECS = Object.freeze([
  Object.freeze({
    id: 'github-copilot',
    name: 'GitHub Copilot',
    catalogId: 'github-copilot-cli',
    executables: Object.freeze(['copilot']),
    acpArgs: Object.freeze(['--acp', '--stdio']),
    npxPackage: '@github/copilot',
    npxArgs: Object.freeze(['--acp', '--stdio']),
    loginCli: Object.freeze(['copilot']),
    loginArgs: Object.freeze(['login', '--device-code']),
    loginCommandText: 'copilot login --device-code',
    loginFlow: Object.freeze({
      strategy: 'cli-device',
      autoOpensBrowser: false,
      args: Object.freeze(['login', '--device-code']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'env', envVar: 'COPILOT_HOME', defaultSubdir: '.copilot', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['config.json', 'hosts.json', 'auth.json']),
    identityKind: 'copilot',
    staticEnv: Object.freeze({}),
    summary: 'GitHub 官方 Copilot CLI（GitHub Copilot 订阅认证，支持 COPILOT_HOME 多账号隔离与原生 ACP）。',
  }),
  Object.freeze({
    id: 'codebuddy',
    name: 'CodeBuddy / WorkBuddy Code',
    catalogId: 'codebuddy-code',
    runtime: 'codebuddy',
    executables: Object.freeze(['codebuddy', 'codebuddy-code']),
    acpArgs: Object.freeze(['--acp']),
    npxPackage: '@tencent-ai/codebuddy-code',
    npxArgs: Object.freeze(['--acp']),
    loginCli: Object.freeze(['codebuddy', 'codebuddy-code']),
    loginArgs: Object.freeze([]),
    loginCommandText: 'codebuddy',
    acpAuthMethods: Object.freeze([
      Object.freeze({ id: 'internal', label: '微信登录（中国站）' }),
      Object.freeze({ id: 'external', label: 'Google / GitHub（国际站）' }),
      Object.freeze({ id: 'iOA', label: 'iOA 登录' }),
      Object.freeze({ id: 'selfhosted', label: '企业域名登录' }),
    ]),
    loginFlow: Object.freeze({
      strategy: 'acp-auth',
      autoOpensBrowser: true,
      args: Object.freeze([]),
      methods: Object.freeze([
        Object.freeze({ id: 'internal', label: '微信登录（中国站）', strategy: 'acp-auth', autoOpensBrowser: true }),
        Object.freeze({ id: 'external', label: 'Google / GitHub（国际站）', strategy: 'acp-auth', autoOpensBrowser: true }),
        Object.freeze({ id: 'iOA', label: 'iOA 登录', strategy: 'acp-auth', autoOpensBrowser: true }),
        Object.freeze({ id: 'selfhosted', label: '企业域名登录', strategy: 'acp-auth', autoOpensBrowser: true }),
      ]),
    }),
    isolation: Object.freeze({ mode: 'env-home', envVar: 'CODEBUDDY_CONFIG_DIR', defaultSubdir: '.codebuddy', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['settings.json', 'auth.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({}),
    summary: '腾讯云官方 CodeBuddy / WorkBuddy Code CLI（WorkBuddy Code CLI 与 CodeBuddy 共用 codebuddy --acp 入口，支持中国站/国际站登录、同会话切换模型与原生 ACP）。',
  }),
  Object.freeze({
    id: 'kiro',
    name: 'Kiro CLI',
    catalogId: 'kiro',
    executables: Object.freeze(['kiro-cli', 'kiro']),
    acpArgs: Object.freeze(['acp', '--agent-engine=v3']),
    loginCli: Object.freeze(['kiro-cli', 'kiro']),
    loginArgs: Object.freeze(['login']),
    loginCommandText: 'kiro-cli login',
    loginFlow: Object.freeze({
      strategy: 'cli-browser',
      autoOpensBrowser: true,
      args: Object.freeze(['login']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'env', envVar: 'KIRO_HOME', defaultSubdir: '.kiro', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['auth.db', 'data.sqlite3']),
    identityKind: 'generic',
    staticEnv: Object.freeze({}),
    summary: 'AWS 官方 Kiro CLI（AWS Builder ID / SSO 订阅，支持 KIRO_HOME 多账号隔离与原生 ACP）。',
  }),
  Object.freeze({
    id: 'devin',
    name: 'Devin CLI',
    catalogId: 'devin',
    runtime: 'devin',
    executables: Object.freeze(['devin']),
    acpArgs: Object.freeze(['acp']),
    loginCli: Object.freeze(['devin']),
    loginArgs: Object.freeze(['auth', 'login']),
    loginCommandText: 'devin auth login',
    loginFlow: Object.freeze({
      strategy: 'cli-browser',
      autoOpensBrowser: true,
      args: Object.freeze(['auth', 'login']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'xdg-data', envVar: 'XDG_DATA_HOME', winEnvVar: 'APPDATA', defaultSubdir: '.local/share/devin', markerPrefix: 'devin', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['credentials.toml']),
    identityKind: 'generic',
    staticEnv: Object.freeze({}),
    summary: 'Cognition 官方 Devin CLI（Devin 订阅认证，支持凭证目录隔离与原生 ACP）。',
  }),
  Object.freeze({
    id: 'qoder',
    name: 'Qoder CLI',
    catalogId: 'qoder',
    executables: Object.freeze(['qodercli', 'qoderclicn']),
    acpArgs: Object.freeze(['--acp']),
    npxPackage: '@qoder-ai/qodercli',
    npxArgs: Object.freeze(['--acp']),
    loginCli: Object.freeze(['qodercli', 'qoderclicn']),
    loginArgs: Object.freeze(['login']),
    loginCommandText: 'qodercli login',
    loginFlow: Object.freeze({
      strategy: 'cli-browser',
      autoOpensBrowser: true,
      args: Object.freeze(['login']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.qoder', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['.qoder/auth.json', 'auth.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({}),
    summary: 'Qoder 官方 CLI（国际版 qodercli / 中国版 qoderclicn，支持原生 ACP 接入）。',
  }),
  Object.freeze({
    id: 'auggie',
    name: 'Auggie CLI',
    catalogId: 'auggie',
    executables: Object.freeze(['auggie']),
    acpArgs: Object.freeze(['--acp']),
    npxPackage: '@augmentcode/auggie',
    npxArgs: Object.freeze(['--acp']),
    loginCli: Object.freeze(['auggie']),
    loginArgs: Object.freeze(['auth', 'login']),
    loginCommandText: 'auggie auth login',
    loginFlow: Object.freeze({
      strategy: 'cli-browser',
      autoOpensBrowser: true,
      args: Object.freeze(['auth', 'login']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.augment', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['.augment/session.json', '.augment/auth.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({ AUGMENT_DISABLE_AUTO_UPDATE: '1' }),
    summary: 'Augment Code 官方 Auggie CLI（Augment 订阅与上下文引擎，支持原生 ACP 接入）。',
  }),
  Object.freeze({
    id: 'amp',
    name: 'Amp',
    catalogId: 'amp-acp',
    executables: Object.freeze(['amp-acp']),
    acpArgs: Object.freeze([]),
    loginCli: Object.freeze(['amp']),
    loginArgs: Object.freeze(['login']),
    loginCommandText: 'amp login',
    loginFlow: Object.freeze({
      strategy: 'cli-browser',
      autoOpensBrowser: true,
      args: Object.freeze(['login']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'xdg-data', envVar: 'XDG_DATA_HOME', defaultSubdir: '.local/share/amp', markerPrefix: 'amp', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['secrets.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({}),
    summary: 'Sourcegraph 官方 Amp CLI 与 amp-acp（Amp 订阅认证，支持 XDG_DATA_HOME 账号隔离）。',
  }),
  Object.freeze({
    id: 'factory-droid',
    name: 'Factory Droid',
    catalogId: 'factory-droid',
    executables: Object.freeze(['droid']),
    acpArgs: Object.freeze(['exec', '--output-format', 'acp-daemon']),
    npxPackage: 'droid',
    npxArgs: Object.freeze(['exec', '--output-format', 'acp-daemon']),
    loginCli: Object.freeze(['droid']),
    loginArgs: Object.freeze(['login']),
    loginCommandText: 'droid login',
    loginFlow: Object.freeze({
      strategy: 'cli-device',
      autoOpensBrowser: true,
      args: Object.freeze(['login']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.factory', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['.factory/auth.json', '.factory/config.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({ DROID_DISABLE_AUTO_UPDATE: 'true', FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false' }),
    summary: 'Factory AI 官方 Droid CLI（Factory 订阅认证，通过 acp-daemon 原生接入）。',
  }),
  Object.freeze({
    id: 'junie',
    name: 'JetBrains Junie',
    catalogId: 'junie',
    executables: Object.freeze(['junie']),
    acpArgs: Object.freeze(['--acp=true']),
    loginCli: Object.freeze(['junie']),
    loginArgs: Object.freeze([]),
    loginCommandText: 'junie',
    loginFlow: Object.freeze({
      strategy: 'cli-interactive',
      autoOpensBrowser: false,
      args: Object.freeze([]),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.junie', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['.junie/auth.json', '.junie/config.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({}),
    summary: 'JetBrains 官方 Junie CLI（JetBrains AI 订阅认证，通过 --acp=true 原生接入）。',
  }),
  Object.freeze({
    id: 'muse-code',
    name: 'Muse Code',
    catalogId: 'muse-code',
    executables: Object.freeze(['muse', 'muse-code']),
    acpArgs: Object.freeze(['acp']),
    loginCli: Object.freeze(['muse', 'muse-code']),
    loginArgs: Object.freeze(['login']),
    loginCommandText: 'muse login',
    loginFlow: Object.freeze({
      strategy: 'cli-device',
      autoOpensBrowser: false,
      args: Object.freeze(['login']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'home-xdg-config', defaultSubdir: '.config/muse', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['.config/muse/auth.json', 'muse/auth.json', '.muse/auth.json', '.muse/config.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({ MUSE_EXPERIMENTAL_ACP: 'on' }),
    summary: 'Meta 官方 Muse Code CLI（Muse Spark 专属 Agent，通过 MUSE_EXPERIMENTAL_ACP=on 原生接入）。',
  }),
])

export const EXTERNAL_AGENT_IDS = Object.freeze(EXTERNAL_AGENT_SPECS.map((spec) => spec.id))
const SPEC_MAP = new Map(EXTERNAL_AGENT_SPECS.map((spec) => [spec.id, spec]))

export function externalAgentSpec(providerId) {
  if (typeof providerId !== 'string') return undefined
  const key = providerId.trim().toLowerCase()
  if (FORBIDDEN_AGENT_PROVIDER_IDS.includes(key)) return undefined
  return SPEC_MAP.get(key)
}

/** Build the unified Spec shape for one stored custom ACP Agent entry. */
export function customSpecFromEntry(id, entry) {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
  const raw = entry !== null && typeof entry === 'object' ? entry : {}
  const rawIso = raw.isolation !== null && typeof raw.isolation === 'object' ? raw.isolation : {}
  const mode = ['home-full', 'home', 'env', 'none'].includes(rawIso.mode) ? rawIso.mode : 'home-full'
  const envVar = mode === 'env' && typeof rawIso.envVar === 'string' ? rawIso.envVar.trim() : ''
  const supportsIsolatedAccounts = mode === 'home-full' || mode === 'home' || (mode === 'env' && envVar.length > 0)
  const acpArgs = Array.isArray(raw.acpArgs) ? raw.acpArgs.filter(item => typeof item === 'string') : []
  const staticEnv = raw.staticEnv !== null && typeof raw.staticEnv === 'object' && !Array.isArray(raw.staticEnv)
    ? Object.fromEntries(Object.entries(raw.staticEnv).filter(([, value]) => typeof value === 'string'))
    : {}
  const command = typeof raw.command === 'string' ? raw.command.trim() : ''
  const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim() : key
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : ''
  const loginCommandText = typeof raw.loginCommandText === 'string' ? raw.loginCommandText.trim() : ''
  return {
    id: key,
    name,
    catalogId: key,
    runtime: '',
    custom: true,
    command,
    executables: Object.freeze([command || key]),
    acpArgs: Object.freeze(acpArgs),
    staticEnv: Object.freeze(staticEnv),
    loginCli: Object.freeze([]),
    loginArgs: Object.freeze([]),
    loginCommandText,
    loginFlow: Object.freeze({ strategy: 'cli-interactive', autoOpensBrowser: false, args: Object.freeze([]), methods: Object.freeze([]) }),
    isolation: Object.freeze({ mode, envVar: mode === 'env' ? envVar : '', supportsIsolatedAccounts }),
    authMarkers: Object.freeze([]),
    identityKind: 'generic',
    summary,
  }
}

/** Built-in official specs followed by stored custom ACP specs in insertion order. */
export function listAllExternalAgentSpecs(store) {
  const specs = [...EXTERNAL_AGENT_SPECS]
  const seen = new Set(specs.map(spec => spec.id))
  const providers = store?.providers !== null && typeof store?.providers === 'object' && !Array.isArray(store?.providers)
    ? store.providers
    : {}
  for (const [id, entry] of Object.entries(providers)) {
    if (!entry || typeof entry !== 'object' || entry.custom !== true) continue
    const key = typeof id === 'string' ? id.trim() : ''
    if (!CUSTOM_AGENT_ID_PATTERN.test(key) || seen.has(key) || isReservedCustomAgentId(key) || isClaudeAgentContent(key)) continue
    if (isClaudeAgentContent(entry.name ?? '') || isClaudeAgentContent(entry.command ?? '') || isClaudeAgentContent(entry.acpArgs ?? [])) continue
    seen.add(key)
    specs.push(customSpecFromEntry(key, entry))
  }
  return specs
}

export function assertAllowedExternalAgent(providerId, store) {
  const key = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (FORBIDDEN_AGENT_PROVIDER_IDS.includes(key)) {
    throw new Error(`Agent Provider "${key}" is permanently unsupported in Provider Hub`)
  }
  const spec = SPEC_MAP.get(key)
  if (spec !== undefined) return spec
  const entry = store?.providers !== null && typeof store?.providers === 'object' && !Array.isArray(store?.providers)
    ? store.providers[key]
    : undefined
  if (entry?.custom === true && CUSTOM_AGENT_ID_PATTERN.test(key) && !isReservedCustomAgentId(key) && !isClaudeAgentContent(key)) {
    if (isClaudeAgentContent(entry.name ?? '') || isClaudeAgentContent(entry.command ?? '') || isClaudeAgentContent(entry.acpArgs ?? [])) {
      throw new Error('自定义 Agent 不得包含 Claude/Anthropic 相关内容（MITNC-1.0）')
    }
    return customSpecFromEntry(key, entry)
  }
  throw new Error(`未知外部 Agent 提供商：${providerId}`)
}

const dshHome = (env = process.env) => env.DSH_HOME || join(homedir(), '.dsh')
const statePath = (env = process.env) => join(dshHome(env), 'provider-external-agents.json')
const authRoot = (env = process.env) => join(dshHome(env), 'provider-agent-auth')

export function defaultExternalAgentStore() {
  return { version: 1, providers: {}, managedRouteKeys: [] }
}

export function usageRefForExternalAccount(providerId, accountId) {
  const prefix = String(providerId).replace(/[^a-z0-9]+/gi, '_').toUpperCase()
  const suffix = String(accountId || 'system').replace(/[^a-z0-9]+/gi, '_').toUpperCase()
  return `${prefix}_AGENT_${suffix}`
}

export function routeKeyForExternalAccount(providerId, accountId, isActive) {
  if (isActive) return providerId
  const slug = String(accountId || 'account').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'account'
  return slug.startsWith(`${providerId}-`) ? slug : `${providerId}-${slug}`
}

function isSyncedExternalAccount(account) {
  return Boolean(account) && (account.source === 'synced' || account.system === true || !account.home)
}

function isAutoSyncedLabel(label, id) {
  return !label || label === '本机登录' || label === '系统登录' || label === id
}

/**
 * Mirror the host CLI's existing login into the plugin-managed account list
 * when auth markers exist on disk. Removing that account sets `dismissedHost`
 * so later refreshes do not re-add it without deleting host CLI credentials.
 */
export function syncHostExternalAccount(spec, entry, { env = process.env, platform = process.platform, force = false } = {}) {
  const probeAccount = { id: 'host', source: 'synced', system: false, home: '' }
  const auth = inspectExternalAccountAuth(spec, probeAccount, env, platform)
  if (auth.authPresent !== true) {
    return { changed: false, hostAuthPresent: false, hostSyncAvailable: false, synced: false }
  }
  const accounts = Array.isArray(entry.accounts) ? entry.accounts : (entry.accounts = [])
  const existing = accounts.find((account) => isSyncedExternalAccount(account))
  if (existing !== undefined) {
    let changed = false
    if (existing.source !== 'synced') { existing.source = 'synced'; changed = true }
    if (existing.system !== false) { existing.system = false; changed = true }
    if (auth.publicLabel && isAutoSyncedLabel(existing.label, existing.id) && existing.label !== auth.publicLabel) {
      existing.label = auth.publicLabel
      changed = true
    }
    if (!entry.active || !accounts.some((account) => account.id === entry.active)) {
      entry.active = existing.id
      changed = true
    }
    return { changed, hostAuthPresent: true, hostSyncAvailable: false, synced: true, accountId: existing.id }
  }
  if (entry.dismissedHost === true && force !== true) {
    return { changed: false, hostAuthPresent: true, hostSyncAvailable: true, synced: false }
  }
  entry.dismissedHost = false
  let id = 'host'
  for (let suffix = 2; accounts.some((account) => account.id === id); suffix += 1) {
    id = `host-${suffix}`
  }
  accounts.push({
    id,
    label: auth.publicLabel || '本机登录',
    source: 'synced',
    system: false,
    home: '',
    usageRef: usageRefForExternalAccount(spec.id, 'system'),
  })
  if (!entry.active || !accounts.some((account) => account.id === entry.active)) {
    entry.active = id
  }
  return { changed: true, hostAuthPresent: true, hostSyncAvailable: false, synced: true, accountId: id }
}

/** Run host login sync for every enabled provider in one store. */
export function syncAllHostExternalAccounts(store, { env = process.env, platform = process.platform } = {}) {
  let changed = false
  for (const spec of listAllExternalAgentSpecs(store)) {
    if (spec.custom === true) continue
    const entry = store?.providers?.[spec.id]
    if (!entry || entry.enabled !== true) continue
    const result = syncHostExternalAccount(spec, entry, { env, platform })
    if (result.changed) changed = true
  }
  return { store, changed }
}

export function loadExternalAgentStore(env = process.env, platform = process.platform) {
  try {
    const raw = JSON.parse(readFileSync(statePath(env), 'utf8'))
    if (raw?.version !== 1 || raw.providers === null || typeof raw.providers !== 'object' || Array.isArray(raw.providers)) {
      return defaultExternalAgentStore()
    }
    const providers = {}
    for (const [id, entry] of Object.entries(raw.providers)) {
      let spec = externalAgentSpec(id)
      let customEntry
      if (spec === undefined && entry !== null && typeof entry === 'object' && entry.custom === true) {
        customEntry = normalizeLoadedCustomProvider(id, entry)
        if (customEntry === undefined) continue
        spec = customSpecFromEntry(id, customEntry)
      }
      if (spec === undefined || entry === null || typeof entry !== 'object') continue
      let remappedSystemActive = false
      const accounts = []
      for (const item of Array.isArray(entry.accounts) ? entry.accounts : []) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || item.id.length === 0) continue
        const home = typeof item.home === 'string' ? item.home.trim() : ''
        const rawLabel = typeof item.label === 'string' ? item.label.trim() : ''
        const isLegacySystemPlaceholder =
          item.source === undefined &&
          (item.system === true || item.id === 'system') &&
          home.length === 0 &&
          (rawLabel === '' || rawLabel === '系统登录' || rawLabel === 'system')
        if (isLegacySystemPlaceholder) {
          const hostAuth = inspectExternalAccountAuth(spec, { id: 'host', source: 'synced', system: false, home: '' }, env, platform)
          if (hostAuth.authPresent !== true) continue
          accounts.push({
            id: 'host',
            label: hostAuth.publicLabel || '本机登录',
            source: 'synced',
            system: false,
            home: '',
            usageRef: typeof item.usageRef === 'string' && item.usageRef.length > 0
              ? item.usageRef
              : usageRefForExternalAccount(spec.id, 'system'),
          })
          remappedSystemActive = true
          continue
        }
        const source = item.source === 'synced' || item.source === 'isolated'
          ? item.source
          : home.length > 0 ? 'isolated' : 'synced'
        accounts.push({
          id: item.id,
          label: rawLabel.length > 0 ? rawLabel.slice(0, 80) : (source === 'synced' ? '本机登录' : item.id),
          source,
          system: false,
          home,
          usageRef: typeof item.usageRef === 'string' && item.usageRef.length > 0
            ? item.usageRef
            : usageRefForExternalAccount(spec.id, source === 'synced' ? 'system' : item.id),
          ...(typeof item.identityKey === 'string' && item.identityKey.trim().length > 0 ? { identityKey: item.identityKey.trim() } : {}),
        })
      }
      const requestedActive = remappedSystemActive && entry.active === 'system' ? 'host' : entry.active
      const activeId = accounts.length === 0
        ? ''
        : typeof requestedActive === 'string' && accounts.some((account) => account.id === requestedActive)
          ? requestedActive
          : accounts[0].id
      providers[spec.id] = customEntry === undefined
        ? {
            enabled: entry.enabled !== false,
            command: typeof entry.command === 'string' ? entry.command.trim() : '',
            active: activeId,
            accounts,
            dismissedHost: entry.dismissedHost === true,
            loadBalance: entry.loadBalance === true,
          }
        : {
            custom: true,
            enabled: customEntry.enabled,
            name: customEntry.name,
            summary: customEntry.summary,
            command: customEntry.command,
            acpArgs: customEntry.acpArgs,
            staticEnv: customEntry.staticEnv,
            loginCommandText: customEntry.loginCommandText,
            isolation: customEntry.isolation,
            active: activeId,
            accounts,
            dismissedHost: customEntry.dismissedHost,
            loadBalance: customEntry.loadBalance,
          }
    }
    const managedRouteKeys = Array.isArray(raw.managedRouteKeys)
      ? raw.managedRouteKeys.filter((item) => typeof item === 'string' && item.length > 0 && !FORBIDDEN_AGENT_PROVIDER_IDS.includes(item))
      : []
    return { version: 1, providers, managedRouteKeys }
  } catch {
    return defaultExternalAgentStore()
  }
}

export function saveExternalAgentStore(store, env = process.env) {
  const file = statePath(env)
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  renameSync(temp, file)
}

function isRegularFile(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

/** Locate an executable on PATH or standard user bin folders without invoking a shell. */
export function findExecutableOnHost(names, env = process.env, platform = process.platform) {
  const list = Array.isArray(names) ? names : [names]
  const pathDirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  const extraDirs = platform === 'win32'
    ? [
      join(env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'),
      join(env.APPDATA || '', 'npm'),
      join(homedir(), '.local', 'bin'),
    ]
    : [
      join(homedir(), '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ]
  const dirs = [...new Set([...pathDirs, ...extraDirs].filter(Boolean))]
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const name of list) {
    if (typeof name !== 'string' || name.length === 0) continue
    if (isAbsolute(name) && isRegularFile(name)) return name
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = name.endsWith(ext) ? join(dir, name) : join(dir, `${name}${ext}`)
        if (isRegularFile(candidate)) return candidate
      }
    }
  }
  return undefined
}

/** Resolve how to launch one external Agent Provider's ACP process. */
export function resolveExternalAgentLaunch(spec, configuredCommand = '', env = process.env, platform = process.platform) {
  const custom = typeof configuredCommand === 'string' ? configuredCommand.trim() : ''
  if (custom.length > 0) {
    return {
      command: custom,
      args: [...spec.acpArgs],
      source: 'custom',
      cliPresent: isAbsolute(custom) ? isRegularFile(custom) : Boolean(findExecutableOnHost([custom], env, platform)),
    }
  }
  // Managed client priority: custom > (system preference ? system : managed > system) > npx > missing.
  // When no managed client is installed this returns exactly the pre-existing shape.
  const preference = getClientSourcePreference(spec.id, { env, platform })
  const managed = resolveManagedClientLaunch(spec.id, { env, platform })
  const managedLaunch = () => {
    if (managed.installed !== true) return undefined
    return {
      command: managed.command,
      args: [...(managed.argsPrefix ?? []), ...spec.acpArgs],
      source: 'managed',
      cliPresent: true,
      managedVersion: managed.version,
      managedSlotId: managed.slotId,
      launchMode: managed.launchMode,
    }
  }
  const systemLaunch = () => {
    const direct = findExecutableOnHost(spec.executables, env, platform)
    if (direct === undefined) return undefined
    return {
      command: direct,
      args: [...spec.acpArgs],
      source: 'binary',
      cliPresent: true,
    }
  }
  const ordered = preference === 'system' ? [systemLaunch, managedLaunch] : [managedLaunch, systemLaunch]
  for (const candidate of ordered) {
    const resolved = candidate()
    if (resolved !== undefined) return resolved
  }
  if (typeof spec.npxPackage === 'string' && spec.npxPackage.length > 0) {
    const npx = findExecutableOnHost(['npx'], env, platform)
    return {
      command: npx ?? (platform === 'win32' ? 'npx.cmd' : 'npx'),
      args: ['-y', spec.npxPackage, ...(spec.npxArgs ?? spec.acpArgs)],
      source: 'npx',
      cliPresent: npx !== undefined,
    }
  }
  const fallback = spec.executables[0] ?? spec.id
  return {
    command: platform === 'win32' && !fallback.includes('.') ? `${fallback}.exe` : fallback,
    args: [...spec.acpArgs],
    source: 'missing',
    cliPresent: false,
  }
}

/** Environment overrides for one account. Host-synced accounts keep default host env. */
export function accountIsolationEnv(spec, account, platform = process.platform) {
  if (!account || isSyncedExternalAccount(account)) return {}
  const home = account.home
  const iso = spec.isolation
  if (!iso) return {}
  if (iso.mode === 'home-full') {
    const out = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_CACHE_HOME: join(home, '.cache'),
    }
    if (platform === 'win32') {
      out.APPDATA = join(home, 'AppData', 'Roaming')
      out.LOCALAPPDATA = join(home, 'AppData', 'Local')
    }
    return out
  }
  if (iso.mode === 'env' && iso.envVar) {
    return { [iso.envVar]: home }
  }
  if (iso.mode === 'env-home' && iso.envVar) {
    const out = { [iso.envVar]: home, HOME: home, USERPROFILE: home }
    if (platform === 'win32') {
      // CodeBuddy derives its auth file from os.homedir()/AppData/Local and
      // also writes caches/logs through LOCALAPPDATA & APPDATA. Isolate both so
      // an account never reads or writes the real host profile.
      out.LOCALAPPDATA = join(home, 'AppData', 'Local')
      out.APPDATA = join(home, 'AppData', 'Roaming')
    }
    return out
  }
  if (iso.mode === 'xdg-data') {
    const out = { XDG_DATA_HOME: home }
    if (platform === 'win32' && iso.winEnvVar) out[iso.winEnvVar] = home
    return out
  }
  if (iso.mode === 'home') {
    return { HOME: home, USERPROFILE: home }
  }
  if (iso.mode === 'home-xdg-config') {
    return { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config') }
  }
  return {}
}

/** Create an isolated account home plus platform subdirs used by its CLI. */
function ensureExternalAccountHome(spec, home, platform = process.platform) {
  mkdirSync(home, { recursive: true })
  if (spec.isolation?.markerPrefix) mkdirSync(join(home, spec.isolation.markerPrefix), { recursive: true })
  if (spec.isolation?.mode === 'home-full') {
    mkdirSync(join(home, '.config'), { recursive: true })
    mkdirSync(join(home, '.local', 'share'), { recursive: true })
    mkdirSync(join(home, '.cache'), { recursive: true })
    if (platform === 'win32') {
      mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
      mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
    }
  }
  if (spec.id === 'codebuddy' && platform === 'win32') {
    mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
    mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
  }
}

/** Build the shell login hint shown when an account needs interactive login. */
export function accountLoginHint(spec, account, platform = process.platform) {
  const base = spec.loginCommandText || spec.id
  const isoEnv = accountIsolationEnv(spec, account, platform)
  const entries = Object.entries(isoEnv)
  if (entries.length === 0) return base
  if (platform === 'win32') {
    return `${entries.map(([k, v]) => `set "${k}=${v}"`).join(' && ')} && ${base}`
  }
  return `${entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')} ${base}`
}

function removeDirIfEmpty(dir) {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir)
  } catch {}
}

/**
 * Build the interactive login command. Managed/custom launches are often
 * Node-based entry scripts, so quote the absolute executable and every arg
 * and prepend the account isolation env; a PATH binary keeps the short hint.
 */
export function buildInteractiveLoginCommand(spec, launch, account, platform = process.platform) {
  if (!launch || (launch.source !== 'managed' && launch.source !== 'custom')) {
    return accountLoginHint(spec, account, platform)
  }
  const quote = (value) => `"${String(value ?? '').replace(/"/g, platform === 'win32' ? '""' : '\\"')}"`
  const envEntries = Object.entries(accountIsolationEnv(spec, account, platform))
  const envPrefix = platform === 'win32'
    ? envEntries.map(([key, value]) => `set "${key}=${value}"`).join(' && ')
    : envEntries.map(([key, value]) => `${key}=${quote(value)}`).join(' ')
  const args = Array.isArray(launch.args) ? launch.args : []
  const commandLine = [launch.command, ...args].map(quote).join(' ')
  if (platform === 'win32') return envPrefix.length > 0 ? `${envPrefix} && ${commandLine}` : commandLine
  return envPrefix.length > 0 ? `${envPrefix} ${commandLine}` : commandLine
}

function defaultAccountDirectory(spec, env = process.env, platform = process.platform) {
  const iso = spec.isolation
  if (!iso) return undefined
  if ((iso.mode === 'env' || iso.mode === 'env-home') && iso.envVar && typeof env[iso.envVar] === 'string' && env[iso.envVar].trim()) {
    return env[iso.envVar].trim()
  }
  if (iso.mode === 'xdg-data' && platform === 'win32' && iso.winEnvVar && env[iso.winEnvVar]) {
    return join(env[iso.winEnvVar], iso.markerPrefix || '')
  }
  if (iso.mode === 'xdg-data' && env.XDG_DATA_HOME) {
    return join(env.XDG_DATA_HOME, iso.markerPrefix || '')
  }
  return iso.defaultSubdir ? join(homedir(), iso.defaultSubdir) : undefined
}

function accountMarkerBase(spec, account, env = process.env, platform = process.platform) {
  if (!account || isSyncedExternalAccount(account)) {
    return defaultAccountDirectory(spec, env, platform)
  }
  const iso = spec.isolation
  if (iso?.markerPrefix) return join(account.home, iso.markerPrefix)
  return account.home
}

function codebuddyAuthDir(account, env = process.env, platform = process.platform) {
  const baseHome = !account || isSyncedExternalAccount(account)
    ? (env.USERPROFILE || env.HOME || homedir())
    : account.home
  if (!baseHome) return undefined
  if (platform === 'win32') return join(baseHome, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  if (platform === 'darwin') return join(baseHome, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  return join(baseHome, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
}

/**
 * Inspect local marker files for auth presence and public display identity only.
 * Never reads or returns secrets, access tokens, refresh tokens, or API keys.
 */
export function inspectExternalAccountAuth(spec, account, env = process.env, platform = process.platform) {
  if (spec?.custom === true) {
    if (isSyncedExternalAccount(account)) return { authPresent: true }
    const home = typeof account?.home === 'string' ? account.home.trim() : ''
    if (!home) return { authPresent: false }
    try {
      return { authPresent: statSync(home).isDirectory() }
    } catch {
      return { authPresent: false }
    }
  }
  const baseDir = accountMarkerBase(spec, account, env, platform)
  if (!baseDir) return { authPresent: false }
  const markers = Array.isArray(spec.authMarkers) ? spec.authMarkers : []
  let authPresent = false
  for (const rel of markers) {
    const candidate = join(baseDir, rel)
    try {
      if (statSync(candidate).size > 0) {
        authPresent = true
        break
      }
    } catch {}
  }
  let publicIdentity = {}
  if (spec.id === 'codebuddy') {
    const authDir = codebuddyAuthDir(account, env, platform)
    if (authDir) {
      try {
        const files = readdirSync(authDir)
        for (const name of files) {
          // CodeBuddy auth files are named `<authentication-id>.info`, and the
          // installed provider id contains dots, e.g.
          // `Tencent-Cloud.coding-copilot.info`. Only reject dotfiles and
          // unrelated extensions; dots inside the stem are valid.
          if (!/^[^.][^/\\]*\.info$/i.test(name)) continue
          // Ignore timestamped backup copies such as `abc123.2026-12-28.info`;
          // the live file's dotted stem is a product identity
          // (`Tencent-Cloud.coding-copilot.info`).
          if (/\.\d{4}-\d{2}-\d{2}(?:[._-]\d+)*\.info$/i.test(name)) continue
          if (files.some((entry) => entry === `${name}.logout` || entry === `${name.slice(0, -5)}.logout`)) continue
          try {
            if (statSync(join(authDir, name)).size <= 0) continue
            authPresent = true
            if (!publicIdentity.identityKey) {
              try {
                const parsed = JSON.parse(readFileSync(join(authDir, name), 'utf8'))
                const candidate = extractCodeBuddyPublicIdentity(parsed)
                if (candidate.identityKey || candidate.publicLabel || candidate.email) publicIdentity = candidate
              } catch {}
            }
          } catch {}
        }
      } catch {}
    }
  }
  if (spec.identityKind === 'copilot') {
    try {
      const parsed = JSON.parse(readFileSync(join(baseDir, 'config.json'), 'utf8'))
      const login = typeof parsed?.last_logged_in_user?.login === 'string'
        ? parsed.last_logged_in_user.login.trim()
        : typeof parsed?.logged_in_users?.[0]?.login === 'string'
          ? parsed.logged_in_users[0].login.trim()
          : ''
      if (login) {
        publicIdentity = { publicLabel: login, identityKey: `copilot:${login.toLowerCase()}` }
        authPresent = true
      }
    } catch {}
  } else if (spec.id !== 'codebuddy') {
    const candidates = []
    for (const rel of markers) {
      if (!/\.json$/i.test(rel) || /(^|[\\/])secrets?\.json$/i.test(rel)) continue
      try {
        const candidatePath = join(baseDir, rel)
        if (statSync(candidatePath).size <= 0) continue
        const parsed = JSON.parse(readFileSync(candidatePath, 'utf8'))
        const candidate = extractGenericPublicIdentity(parsed)
        if (candidate.identityKey || candidate.publicLabel || candidate.email) candidates.push(candidate)
      } catch {}
    }
    if (candidates.length > 0) {
      const rank = (candidate) => {
        const key = candidate.identityKey || ''
        if (key.startsWith('uid:')) return 4
        if (key.startsWith('email:')) return 3
        if (key.startsWith('user:')) return 2
        if (key.startsWith('nick:')) return 1
        return 0
      }
      publicIdentity = candidates.reduce((best, candidate) => rank(candidate) > rank(best) ? candidate : best, candidates[0])
    }
  }
  return {
    authPresent,
    ...(publicIdentity.email ? { email: publicIdentity.email } : {}),
    ...(publicIdentity.publicLabel ? { publicLabel: publicIdentity.publicLabel } : {}),
    ...(publicIdentity.identityKey ? { identityKey: publicIdentity.identityKey } : {}),
  }
}

/** Build one `dsh-acp-adapter` agent profile for one external Agent Provider account. */
export function buildExternalAgentProfile(spec, entry, account, isActive = true, env = process.env, platform = process.platform) {
  const launch = resolveExternalAgentLaunch(spec, entry.command, env, platform)
  const isoEnv = accountIsolationEnv(spec, account, platform)
  const displayLabel = account.label || (isSyncedExternalAccount(account) ? '本机登录' : account.id)
  const profile = {
    name: `${spec.name} · ${displayLabel}`,
    catalogId: spec.catalogId,
    command: process.execPath,
    args: [PROXY_PATH, launch.command, ...launch.args],
    env: {
      ...(spec.staticEnv ?? {}),
      ...isoEnv,
      [USAGE_ENV.provider]: spec.id,
      [USAGE_ENV.ref]: account.usageRef || usageRefForExternalAccount(spec.id, isSyncedExternalAccount(account) ? 'system' : account.id),
      [USAGE_ENV.spool]: usageSpoolDir(env),
    },
    loginHint: accountLoginHint(spec, account, platform),
  }
  if (typeof spec.runtime === 'string' && spec.runtime.length > 0) {
    profile.runtime = spec.runtime
  }
  return profile
}

/**
 * Identify an ACP profile previously generated by this module. Hand-written
 * profiles and profiles from other plugins do not point at the external proxy
 * with a non-empty usage provider marker, so they are left untouched.
 */
export function isExternalAgentProjectedProfile(profile) {
  if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) return false
  if (Object.keys(profile).length === 0) return false
  if (!Array.isArray(profile.args) || typeof profile.args[0] !== 'string') return false
  if (!/(?:^|[\\/])external-acp-proxy\.js$/i.test(profile.args[0])) return false
  const provider = profile.env?.[USAGE_ENV.provider]
  return typeof provider === 'string' && provider.trim().length > 0
}

/**
 * Project all enabled external Agent Providers into `dsh-acp-adapter`'s agents map,
 * preserving Grok, Antigravity, and all user-configured profiles untouched.
 * Matches Antigravity: only the active account of each enabled provider is
 * projected to the provider's single ACP route (`acp-<providerId>`).
 */
export function buildExternalAgentsUpstreamConfig(current, store, env = process.env, platform = process.platform) {
  const base = current !== null && typeof current === 'object' ? current : {}
  const agents = { ...(base.agents ?? {}) }
  const previousManaged = new Set(Array.isArray(store.managedRouteKeys) ? store.managedRouteKeys : [])
  // Remove only keys previously projected by this module.
  for (const key of previousManaged) {
    if (key === 'grok' || key.startsWith('grok-') || key === 'google-ai-plan') continue
    delete agents[key]
  }
  // Also remove orphaned profiles written by earlier projections even when the
  // state file or its managedRouteKeys no longer records them.
  for (const [key, profile] of Object.entries(agents)) {
    if (key === 'grok' || key.startsWith('grok-') || key === 'google-ai-plan') continue
    if (isExternalAgentProjectedProfile(profile)) delete agents[key]
  }
  const nextManaged = []
  for (const spec of listAllExternalAgentSpecs(store)) {
    const entry = store.providers?.[spec.id]
    if (!entry || entry.enabled !== true) continue
    const accounts = Array.isArray(entry.accounts) ? entry.accounts : []
    // Clean up any legacy secondary per-account routes from earlier versions.
    for (const account of accounts) {
      const legacyKey = routeKeyForExternalAccount(spec.id, account.id, false)
      if (legacyKey !== spec.id && legacyKey !== 'grok' && !legacyKey.startsWith('grok-') && legacyKey !== 'google-ai-plan') {
        delete agents[legacyKey]
      }
    }
    if (accounts.length === 0) continue
    const active = accounts.find((account) => account.id === entry.active) ?? accounts[0]
    agents[spec.id] = buildExternalAgentProfile(spec, entry, active, true, env, platform)
    nextManaged.push(spec.id)
  }
  return {
    config: {
      ...base,
      agents,
      aiApproval: base.aiApproval ?? false,
      createAgentSessionTool: base.createAgentSessionTool ?? false,
      handoffHistoryTool: true,
      highRiskAction: base.highRiskAction ?? 'deny',
    },
    managedRouteKeys: [...new Set(nextManaged)],
  }
}

export async function projectExternalAgentsAcp(ctx, store = loadExternalAgentStore(), env = process.env) {
  const editor = typeof ctx?.get === 'function' ? (ctx.get('configEditor') ?? ctx.configEditor) : ctx?.configEditor
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return false
  const entry = editor.entries().find((row) => row?.options?.id === 'dsh-acp-adapter' || row?.options?.id === 'include:dsh-acp-adapter')
  if (!entry) return false
  const previousManaged = Array.isArray(store.managedRouteKeys) ? store.managedRouteKeys : []
  let managedRouteKeys = previousManaged
  let edited = false
  const applyEdit = async () => {
    await editor.edit(entry, (current) => {
      const projected = buildExternalAgentsUpstreamConfig(current, store, env)
      managedRouteKeys = projected.managedRouteKeys
      if (JSON.stringify(current?.agents ?? {}) === JSON.stringify(projected.config.agents)) return current
      edited = true
      return projected.config
    })
  }
  const initialConfig = entry?.options?.config
  if (initialConfig !== null && typeof initialConfig === 'object') {
    const preview = buildExternalAgentsUpstreamConfig(initialConfig, store, env)
    managedRouteKeys = preview.managedRouteKeys
    if (JSON.stringify(initialConfig?.agents ?? {}) !== JSON.stringify(preview.config.agents)) await applyEdit()
  } else {
    await applyEdit()
  }
  const updated = { ...store, managedRouteKeys }
  const managedChanged = JSON.stringify(previousManaged) !== JSON.stringify(managedRouteKeys)
  const hasProviders = Object.keys(store?.providers ?? {}).length > 0
  if (edited || managedChanged || hasProviders || existsSync(statePath(env))) saveExternalAgentStore(updated, env)
  return true
}

/** Pure mutation helper for provider and account operations. */
export function mutateExternalAgentStore(store, input, env = process.env, platform = process.platform) {
  const next = structuredClone(store)
  const action = input?.action
  if (!next.providers || typeof next.providers !== 'object' || Array.isArray(next.providers)) next.providers = {}
  if (action === 'add-custom-provider') {
    const rawCommand = typeof input?.command === 'string' ? input.command.trim() : ''
    if (input?.name !== undefined && input?.name !== null && typeof input.name !== 'string') {
      throw new Error('自定义 Agent 名称必须为 1–80 个字符')
    }
    if (typeof input?.name === 'string' && input.name.trim().length > 0) assertNoClaudeAgentContent('name', input.name)
    if (input?.command !== undefined && input?.command !== null) assertNoClaudeAgentContent('command', input.command)
    if (input?.acpArgs !== undefined && input?.acpArgs !== null) assertNoClaudeAgentContent('acpArgs', input.acpArgs)
    if (!rawCommand) throw new Error('自定义 Agent 命令不能为空')
    if (rawCommand.length > 500) throw new Error('自定义 Agent 命令长度不能超过 500 个字符')
    const rawId = input?.id !== undefined && input?.id !== null ? input.id : input?.provider
    if (rawId !== undefined && rawId !== null && typeof rawId !== 'string') {
      throw new Error(`自定义 Agent ID 必须匹配 ${CUSTOM_AGENT_ID_PATTERN}`)
    }
    const explicitId = typeof rawId === 'string' ? rawId.trim() : ''
    if (explicitId) assertNoClaudeAgentContent('id', explicitId)
    const effectiveName = typeof input?.name === 'string' && input.name.trim().length > 0
      ? input.name.trim()
      : deriveCustomAgentName(rawCommand)
    let id
    if (explicitId) {
      if (!CUSTOM_AGENT_ID_PATTERN.test(explicitId)) {
        throw new Error(`自定义 Agent ID 必须匹配 ${CUSTOM_AGENT_ID_PATTERN}`)
      }
      if (isReservedCustomAgentId(explicitId)) throw new Error(`自定义 Agent ID "${explicitId}" 与保留或内置提供商冲突`)
      if (Object.prototype.hasOwnProperty.call(next.providers, explicitId)) throw new Error(`自定义 Agent "${explicitId}" 已存在`)
      id = explicitId
    } else {
      id = deriveCustomAgentId(effectiveName, rawCommand, next)
    }
    const fields = validateCustomAgentFields({ ...(input ?? {}), name: effectiveName })
    next.providers[id] = {
      custom: true,
      enabled: true,
      name: fields.name,
      summary: fields.summary,
      command: fields.command,
      acpArgs: fields.acpArgs,
      staticEnv: fields.staticEnv,
      loginCommandText: fields.loginCommandText,
      isolation: fields.isolation,
      active: 'host',
      accounts: [{
        id: 'host',
        label: '默认环境',
        source: 'synced',
        system: false,
        home: '',
        usageRef: usageRefForExternalAccount(id, 'system'),
      }],
      dismissedHost: false,
      loadBalance: false,
    }
    return next
  }
  if (action === 'update-custom-provider') {
    const rawId = input?.provider !== undefined && input?.provider !== null ? input.provider : input?.id
    const id = typeof rawId === 'string' ? rawId.trim() : ''
    if (!id) throw new Error('缺少自定义 Agent 提供商 ID')
    assertNoClaudeAgentContent('id', id)
    if (!CUSTOM_AGENT_ID_PATTERN.test(id) || isReservedCustomAgentId(id)) {
      throw new Error(`自定义 Agent ID "${id}" 无效或与保留提供商冲突`)
    }
    const existing = next.providers[id]
    if (!existing || typeof existing !== 'object' || existing.custom !== true) {
      throw new Error(`自定义 Agent 提供商不存在：${id}`)
    }
    const currentSpec = customSpecFromEntry(id, existing)
    const storedIsolationMode = ['home-full', 'home', 'env', 'none'].includes(existing.isolation?.mode)
      ? existing.isolation.mode
      : (currentSpec.isolation?.mode ?? 'home-full')
    const current = {
      name: existing.name ?? currentSpec.name,
      summary: existing.summary ?? currentSpec.summary ?? '',
      command: existing.command ?? currentSpec.command ?? '',
      acpArgs: existing.acpArgs ?? [...(currentSpec.acpArgs ?? [])],
      staticEnv: existing.staticEnv ?? { ...(currentSpec.staticEnv ?? {}) },
      loginCommandText: existing.loginCommandText ?? currentSpec.loginCommandText ?? '',
      isolationMode: storedIsolationMode,
      isolationEnv: existing.isolation?.envVar ?? currentSpec.isolation?.envVar ?? '',
    }
    const effectiveCommand = input?.command === undefined ? current.command : input.command
    if (typeof effectiveCommand !== 'string' || effectiveCommand.trim().length === 0) {
      throw new Error('自定义 Agent 命令不能为空')
    }
    let effectiveName
    if (input?.name === undefined) {
      effectiveName = current.name
    } else {
      if (input.name !== null && typeof input.name !== 'string') {
        throw new Error('自定义 Agent 名称必须为 1–80 个字符')
      }
      const suppliedName = typeof input.name === 'string' ? input.name.trim() : ''
      effectiveName = suppliedName.length > 0 ? suppliedName : deriveCustomAgentName(effectiveCommand)
    }
    const isolationModeInput = input?.isolationMode
    const isolationModeExplicit = isolationModeInput !== undefined
      && isolationModeInput !== null
      && String(isolationModeInput).trim() !== ''
    const effectiveIsolationMode = isolationModeExplicit
      ? isolationModeInput
      : (storedIsolationMode === 'none' ? 'home-full' : storedIsolationMode)
    const fields = validateCustomAgentFields({
      name: effectiveName,
      summary: input?.summary === undefined ? current.summary : input.summary,
      command: effectiveCommand,
      acpArgs: input?.acpArgs === undefined ? current.acpArgs : input.acpArgs,
      staticEnv: input?.staticEnv === undefined ? current.staticEnv : input.staticEnv,
      loginCommandText: input?.loginCommandText === undefined ? current.loginCommandText : input.loginCommandText,
      isolationMode: effectiveIsolationMode,
      isolationEnv: input?.isolationEnv === undefined ? current.isolationEnv : input.isolationEnv,
    })
    next.providers[id] = {
      ...existing,
      custom: true,
      enabled: existing.enabled !== false,
      name: fields.name,
      summary: fields.summary,
      command: fields.command,
      acpArgs: fields.acpArgs,
      staticEnv: fields.staticEnv,
      loginCommandText: fields.loginCommandText,
      isolation: fields.isolation,
      active: typeof existing.active === 'string' ? existing.active : 'host',
      accounts: Array.isArray(existing.accounts) ? existing.accounts : [],
      dismissedHost: existing.dismissedHost === true,
      loadBalance: existing.loadBalance === true,
    }
    return next
  }
  const spec = assertAllowedExternalAgent(input?.provider, next)
  const ensureProvider = () => {
    if (!next.providers[spec.id]) {
      next.providers[spec.id] = {
        enabled: true,
        command: '',
        active: '',
        accounts: [],
        dismissedHost: false,
        loadBalance: false,
      }
    }
    return next.providers[spec.id]
  }

  if (action === 'load-balance' || action === 'set-load-balance') {
    const entry = ensureProvider()
    entry.loadBalance = input?.enabled === true
    return next
  }

  if (action === 'enable') {
    const entry = ensureProvider()
    entry.enabled = true
    if (typeof input.command === 'string') {
      entry.command = spec.custom === true
        ? validateCustomAgentFields({
            name: spec.name || spec.id,
            command: input.command,
            acpArgs: [...(spec.acpArgs ?? [])],
            staticEnv: { ...(spec.staticEnv ?? {}) },
            isolationMode: spec.isolation?.mode ?? 'home-full',
            isolationEnv: spec.isolation?.envVar ?? '',
            summary: spec.summary ?? '',
            loginCommandText: spec.loginCommandText ?? '',
          }).command
        : input.command.trim()
    }
    if (spec.custom !== true) syncHostExternalAccount(spec, entry, { env, platform })
    return next
  }

  if (action === 'sync-host') {
    const entry = ensureProvider()
    const sync = syncHostExternalAccount(spec, entry, { env, platform, force: true })
    if (sync.hostAuthPresent !== true) {
      throw new Error('未检测到本机官方 CLI 登录态，请先在本机完成登录后重试')
    }
    return next
  }

  if (action === 'disable' || action === 'remove-provider') {
    const entry = next.providers[spec.id]
    if (entry) {
      for (const account of entry.accounts ?? []) {
        if (!isSyncedExternalAccount(account) && account.home && account.home.startsWith(authRoot(env))) {
          try { rmSync(account.home, { recursive: true, force: true }) } catch {}
        }
      }
      try { rmSync(join(authRoot(env), spec.id), { recursive: true, force: true }) } catch {}
      delete next.providers[spec.id]
    }
    return next
  }

  if (action === 'set-command') {
    const entry = ensureProvider()
    if (spec.custom === true) {
      entry.command = validateCustomAgentFields({
        name: spec.name || spec.id,
        command: input?.command,
        acpArgs: [...(spec.acpArgs ?? [])],
        staticEnv: { ...(spec.staticEnv ?? {}) },
        isolationMode: spec.isolation?.mode ?? 'home-full',
        isolationEnv: spec.isolation?.envVar ?? '',
        summary: spec.summary ?? '',
        loginCommandText: spec.loginCommandText ?? '',
      }).command
    } else {
      entry.command = typeof input.command === 'string' ? input.command.trim() : ''
    }
    return next
  }

  const entry = ensureProvider()
  if (action === 'add-account') {
    const rawLabel = String(input.label ?? '').trim()
    const label = rawLabel || `${spec.name} 账号 ${entry.accounts.length + 1}`
    let id = String(input.id ?? '').trim().toLowerCase()
    if (!id) {
      const slug = rawLabel
        ? rawLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 18)
        : ''
      id = slug && slug !== 'system' && slug !== 'host' ? slug : ''
      for (let n = entry.accounts.length + 1; !id || entry.accounts.some((account) => account.id === id); n += 1) {
        id = `acct-${n}`
      }
    }
    if (!ACCOUNT_ID_PATTERN.test(id) || id === 'system') {
      throw new Error('账号 id 必须使用小写字母、数字或连字符，且不能为 system')
    }
    if (entry.accounts.some((account) => account.id === id)) {
      throw new Error(`账号 ${id} 已存在`)
    }
    const rawHome = typeof input.home === 'string' ? input.home.trim() : ''
    const home = rawHome.length > 0 ? rawHome : join(authRoot(env), spec.id, id)
    if (!isAbsolute(home)) throw new Error('隔离目录必须是绝对路径')
    ensureExternalAccountHome(spec, home, platform)
    entry.accounts.push({
      id,
      label: label.slice(0, 80),
      source: 'isolated',
      system: false,
      home,
      usageRef: usageRefForExternalAccount(spec.id, id),
    })
    if (input.activate === true || !entry.active || !entry.accounts.some((account) => account.id === entry.active)) {
      entry.active = id
    }
    return next
  }

  const accountId = String(input.accountId ?? input.id ?? '')
  const target = entry.accounts.find((account) => account.id === accountId)
  if (!target) throw new Error(`账号 ${accountId} 不存在`)

  if (action === 'activate') {
    entry.active = target.id
    return next
  }

  if (action === 'rename') {
    const label = String(input.label ?? '').trim()
    if (!label) throw new Error('账号名称不能为空')
    target.label = label.slice(0, 80)
    return next
  }

  if (action === 'remove-account') {
    if (isSyncedExternalAccount(target)) {
      // Removing a host-synced account only hides it from DSH; host CLI credentials stay intact.
      entry.dismissedHost = true
    } else if (target.home && target.home.startsWith(authRoot(env))) {
      try { rmSync(target.home, { recursive: true, force: true }) } catch {}
    }
    entry.accounts = entry.accounts.filter((account) => account.id !== target.id)
    if (entry.active === target.id) entry.active = entry.accounts[0]?.id ?? ''
    return next
  }

  throw new Error(`未知外部 Agent 操作：${String(action ?? '')}`)
}

/** Real ACP JSON-RPC `initialize` handshake probe for one external Agent account. */
export function probeExternalAgentHandshake(spec, entry, account, { env = process.env, platform = process.platform, timeoutMs = 15_000 } = {}) {
  const launch = resolveExternalAgentLaunch(spec, entry?.command ?? '', env, platform)
  const started = Date.now()
  if (!launch.cliPresent && launch.source === 'missing') {
    return Promise.resolve({
      ok: false,
      elapsedMs: 0,
      command: launch.command,
      source: launch.source,
      error: `未检测到 ${spec.executables.join(' / ')} 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`,
    })
  }
  const childEnv = {
    ...env,
    ...(spec.staticEnv ?? {}),
    ...accountIsolationEnv(spec, account, platform),
  }
  return new Promise((resolve) => {
    let settled = false
    let stderr = ''
    let child
    const done = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      terminateChildProcess(child, platform)
      resolve({ ...result, elapsedMs: Date.now() - started, command: launch.command, source: launch.source })
    }
    try {
      child = spawn(launch.command, launch.args, {
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: platform === 'win32' && /\.(?:cmd|bat)$/i.test(launch.command),
      })
    } catch (error) {
      done({ ok: false, error: `启动失败：${error.message}` })
      return
    }
    const timer = setTimeout(() => {
      done({ ok: false, error: `ACP initialize 握手超时（${timeoutMs} ms）${stderr.trim() ? `：${stderr.trim().slice(-300)}` : ''}` })
    }, timeoutMs)
    timer.unref?.()
    child.stderr?.on('data', (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-1200) })
    child.stdin?.on('error', () => {})
    child.on('error', (error) => done({ ok: false, error: `进程错误：${error.message}` }))
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => {
      let msg
      try { msg = JSON.parse(line) } catch { return }
      if (msg?.id !== 1) return
      if (msg.error) {
        done({ ok: false, error: `ACP 错误 ${msg.error.code ?? ''}: ${msg.error.message ?? JSON.stringify(msg.error)}`.slice(0, 400) })
        return
      }
      const result = msg.result ?? {}
      const info = result.agentInfo ?? {}
      done({
        ok: true,
        agentName: typeof info.name === 'string' ? info.name : spec.name,
        agentVersion: typeof info.version === 'string' ? info.version : '',
        protocolVersion: result.protocolVersion ?? 1,
      })
    })
    child.on('close', (code) => {
      done({ ok: false, error: `进程在握手前退出（exit ${code ?? -1}）${stderr.trim() ? `：${stderr.trim().slice(-300)}` : ''}` })
    })
    const initFrame = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'dsh-provider-hub', version: 'probe' },
      },
    })
    child.stdin.write(`${initFrame}\n`)
  })
}

function terminateChildProcess(child, platform = process.platform) {
  if (!child) return
  try { child.kill() } catch {}
  if (platform === 'win32' && typeof child.pid === 'number' && child.pid > 0) {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      killer.unref?.()
    } catch {}
  }
}

const duplicateMessage = (display) => `账号「${display}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`

function publicText(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function publicObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function pickPublicField(records, keys) {
  for (const record of records) {
    if (!record) continue
    for (const key of keys) {
      const value = publicText(record[key])
      if (value.length > 0) return value
    }
  }
  return ''
}

function buildPublicIdentity(records, { includeNick = false } = {}) {
  const uid = pickPublicField(records, ['userId', 'user_id', 'uid', 'sub'])
  const email = pickPublicField(records, ['email'])
  const userName = pickPublicField(records, ['login', 'username', 'userName'])
  const nick = includeNick ? pickPublicField(records, ['userNickname', 'nickname']) : ''
  const enterpriseName = includeNick ? pickPublicField(records, ['enterpriseName']) : ''
  const identityKey = uid
    ? `uid:${uid}`
    : email
      ? `email:${email.toLowerCase()}`
      : userName
        ? `user:${userName.toLowerCase()}`
        : nick
          ? `nick:${nick.toLowerCase()}`
          : ''
  const publicLabel = nick || userName || email || enterpriseName || ''
  return {
    ...(publicLabel ? { publicLabel: publicLabel.slice(0, 80) } : {}),
    ...(email ? { email } : {}),
    ...(identityKey ? { identityKey } : {}),
  }
}

/** Extract only whitelisted public fields from one ACP `authenticate` result. */
export function extractPublicAcpIdentity(result) {
  const info = publicObject(result?._meta?.['codebuddy.ai/userinfo']) ?? publicObject(result?.userInfo)
  if (!info) return { publicName: '', email: '', identityKey: '' }
  const identity = buildPublicIdentity([info], { includeNick: true })
  return {
    publicName: identity.publicLabel || '',
    email: identity.email || '',
    identityKey: identity.identityKey || '',
  }
}

/** Whitelisted public identity from a CodeBuddy `.info` JSON file. */
function extractCodeBuddyPublicIdentity(parsed) {
  const root = publicObject(parsed)
  if (!root) return {}
  const records = [
    root,
    publicObject(root.userInfo),
    publicObject(root.user),
    publicObject(root.account),
  ].filter(Boolean)
  return buildPublicIdentity(records, { includeNick: true })
}

/** Whitelisted public identity from generic external Agent JSON marker files. */
function extractGenericPublicIdentity(parsed) {
  const root = publicObject(parsed)
  if (!root) return {}
  const records = [root, publicObject(root.user), publicObject(root.account)].filter(Boolean)
  return buildPublicIdentity(records, { includeNick: false })
}

function findDuplicateExternalAccount(spec, entry, env, platform, newIdentityKey, excludeId = '') {
  if (typeof newIdentityKey !== 'string' || newIdentityKey.length === 0) return undefined
  const accounts = Array.isArray(entry?.accounts) ? entry.accounts : []
  for (const account of accounts) {
    if (!account || typeof account !== 'object') continue
    if (excludeId && account.id === excludeId) continue
    const stored = typeof account.identityKey === 'string' ? account.identityKey.trim() : ''
    const key = stored || (inspectExternalAccountAuth(spec, account, env, platform).identityKey || '')
    if (key.length > 0 && key === newIdentityKey) return account
  }
  return undefined
}

function extractAuthUrlFromMessage(msg) {
  const params = msg?.params
  if (!params || typeof params !== 'object') return ''
  for (const key of ['authUrl', 'url']) {
    const value = params[key]
    if (typeof value === 'string' && /^https?:\/\//i.test(value.trim())) return value.trim()
  }
  return ''
}

function extractAuthUrlFromText(text) {
  const match = /https?:\/\/[^\s"'<>]+/i.exec(String(text ?? ''))
  return match ? match[0] : ''
}

function nextAccountIdFor(entry, rawLabel) {
  const accounts = Array.isArray(entry?.accounts) ? entry.accounts : []
  const slug = rawLabel
    ? rawLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 18)
    : ''
  let id = slug && slug !== 'system' && slug !== 'host' ? slug : ''
  for (let n = accounts.length + 1; !id || accounts.some((account) => account.id === id); n += 1) {
    id = `acct-${n}`
  }
  return id
}

/**
 * Start an official ACP `authenticate` login session over stdio.
 * Supports both creating a brand-new isolated account (only persisted after
 * official authentication succeeds) and re-authenticating an existing account.
 * Never reads or returns secrets; only public display metadata and the vendor's
 * browser auth URL are observed.
 */
export function startExternalAcpLoginJob({
  spec,
  entry,
  accountId = '',
  label = '',
  methodId = '',
  env = process.env,
  platform = process.platform,
  timeoutMs = 300_000,
  launchOverride,
  onComplete,
}) {
  const methods = Array.isArray(spec?.acpAuthMethods) ? spec.acpAuthMethods : []
  if (methods.length === 0) {
    throw new Error(`${spec?.name ?? '该提供商'} 不支持 ACP 弹窗内登录`)
  }
  const requestedMethod = String(methodId ?? '').trim()
  const method = requestedMethod
    ? methods.find((item) => item.id === requestedMethod)
    : methods[0]
  if (!method) {
    throw new Error(`不支持的登录方式：${requestedMethod}`)
  }
  const launch = launchOverride ?? resolveExternalAgentLaunch(spec, entry?.command ?? '', env, platform)
  if (!launch.cliPresent && launch.source === 'missing') {
    throw new Error(`未检测到 ${spec.executables.join(' / ')} 可执行文件，请先安装托管客户端或填写自定义命令路径。`)
  }
  const rawLabel = String(label ?? '').trim().slice(0, 80)
  const existingId = String(accountId ?? '').trim()
  const isNew = existingId.length === 0
  let targetAccount
  if (isNew) {
    const id = nextAccountIdFor(entry, rawLabel)
    const home = join(authRoot(env), spec.id, id)
    ensureExternalAccountHome(spec, home, platform)
    targetAccount = {
      id,
      label: rawLabel,
      source: 'isolated',
      system: false,
      home,
      usageRef: usageRefForExternalAccount(spec.id, id),
    }
  } else {
    const found = entry?.accounts?.find((item) => item.id === existingId)
    if (!found) throw new Error(`账号 ${existingId} 不存在`)
    targetAccount = found
  }

  const jobId = `${spec.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const state = {
    jobId,
    provider: spec.id,
    accountId: targetAccount.id,
    accountLabel: targetAccount.label,
    isNew,
    methodId: method.id,
    methodLabel: method.label,
    status: 'waiting',
    authUrl: '',
    error: '',
    message: `正在等待 ${spec.name}（${method.label}）完成官方登录…`,
    committed: false,
    settled: false,
    startedAt: Date.now(),
  }
  const waiters = new Set()
  const notifyWaiters = () => {
    for (const resolve of waiters) resolve()
    waiters.clear()
  }
  let stderr = ''
  let child
  let authSent = false

  const cleanupTempHome = () => {
    if (isNew && !state.committed && targetAccount.home && targetAccount.home.startsWith(authRoot(env))) {
      try { rmSync(targetAccount.home, { recursive: true, force: true }) } catch {}
      removeDirIfEmpty(dirname(targetAccount.home))
    }
  }

  const fail = (message) => {
    if (state.settled) return
    state.settled = true
    clearTimeout(timer)
    terminateChildProcess(child, platform)
    cleanupTempHome()
    state.status = 'failed'
    state.error = String(message || '官方登录失败').slice(0, 500)
    state.message = state.error
    notifyWaiters()
  }

  const childEnv = {
    ...env,
    ...(spec.staticEnv ?? {}),
    ...accountIsolationEnv(spec, targetAccount, platform),
  }
  try {
    child = spawn(launch.command, launch.args, {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: platform === 'win32' && /\.(?:cmd|bat)$/i.test(launch.command),
    })
  } catch (error) {
    cleanupTempHome()
    throw new Error(`启动登录进程失败：${error.message}`)
  }

  const timer = setTimeout(() => {
    fail(`官方登录超时（${Math.round(timeoutMs / 1000)} 秒），请重试。`)
  }, timeoutMs)
  timer.unref?.()

  child.stderr?.on('data', (chunk) => {
    const text = String(chunk)
    stderr = `${stderr}${text}`.slice(-1200)
    if (!state.authUrl) {
      const url = extractAuthUrlFromText(text)
      if (url) {
        state.authUrl = url
        state.message = `请在浏览器中完成 ${spec.name}（${method.label}）官方登录。`
        notifyWaiters()
      }
    }
  })
  child.stdin?.on('error', () => {})
  child.on('error', (error) => fail(`登录进程错误：${error.message}`))

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  lines.on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      if (!state.authUrl) {
        const url = extractAuthUrlFromText(line)
        if (url) {
          state.authUrl = url
          state.message = `请在浏览器中完成 ${spec.name}（${method.label}）官方登录。`
          notifyWaiters()
        }
      }
      return
    }
    if (msg && msg.id === undefined) {
      const url = extractAuthUrlFromMessage(msg)
      if (url && !state.authUrl) {
        state.authUrl = url
        state.message = `请在浏览器中完成 ${spec.name}（${method.label}）官方登录。`
        notifyWaiters()
      }
      return
    }
    if (msg?.id === 1 && !authSent) {
      if (msg.error) {
        fail(`ACP initialize 失败：${msg.error.message ?? JSON.stringify(msg.error)}`)
        return
      }
      authSent = true
      const authFrame = JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'authenticate',
        params: { methodId: method.id },
      })
      try {
        child.stdin.write(`${authFrame}\n`)
      } catch (error) {
        fail(`发送登录请求失败：${error.message}`)
      }
      return
    }
    if (msg?.id === 2) {
      if (msg.error) {
        fail(`官方登录未完成：${msg.error.message ?? JSON.stringify(msg.error)}`)
        return
      }
      if (state.settled) return
      state.settled = true
      clearTimeout(timer)
      terminateChildProcess(child, platform)
      const acpIdentity = extractPublicAcpIdentity(msg.result)
      const publicName = acpIdentity.publicName
      const newIdentityKey = acpIdentity.identityKey || inspectExternalAccountAuth(spec, targetAccount, env, platform).identityKey || ''
      if (isNew && newIdentityKey.length > 0) {
        const existing = findDuplicateExternalAccount(spec, entry, env, platform, newIdentityKey)
        if (existing) {
          cleanupTempHome()
          const message = duplicateMessage(existing.label || existing.id)
          state.status = 'duplicate'
          state.duplicate = true
          state.existingAccount = { id: existing.id, label: existing.label }
          state.error = message
          state.message = message
          notifyWaiters()
          return
        }
      }
      Promise.resolve()
        .then(() => (typeof onComplete === 'function' ? onComplete({ isNew, targetAccount, rawLabel, publicName, methodId: method.id, identityKey: newIdentityKey }) : undefined))
        .then((committed) => {
          state.committed = true
          if (committed?.label) state.accountLabel = committed.label
          else if (rawLabel || publicName) state.accountLabel = rawLabel || publicName
          state.status = 'authenticated'
          state.message = isNew
            ? `已完成登录并添加账号「${state.accountLabel || targetAccount.id}」。`
            : `已完成「${state.accountLabel || targetAccount.id}」官方登录。`
          notifyWaiters()
        })
        .catch((error) => {
          cleanupTempHome()
          if (error?.duplicate === true || error?.code === 'ACCOUNT_ALREADY_EXISTS') {
            state.status = 'duplicate'
            state.duplicate = true
            state.existingAccount = error.existingAccount
            state.error = String(error?.message ?? duplicateMessage(error.existingAccount?.label || '')).slice(0, 500)
            state.message = state.error
            notifyWaiters()
            return
          }
          state.status = 'failed'
          state.error = String(error?.message ?? error).slice(0, 500)
          state.message = state.error
          notifyWaiters()
        })
    }
  })

  child.on('close', (code) => {
    if (!state.settled) {
      fail(`官方登录进程已退出（exit ${code ?? -1}）${stderr.trim() ? `：${stderr.trim().slice(-300)}` : ''}`)
    }
  })

  const initFrame = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'dsh-provider-hub', version: 'login' },
    },
  })
  try {
    child.stdin.write(`${initFrame}\n`)
  } catch (error) {
    fail(`启动登录握手失败：${error.message}`)
  }

  return {
    get status() { return state.status },
    snapshot() {
      return {
        jobId: state.jobId,
        provider: state.provider,
        strategy: 'acp-auth',
        autoOpensBrowser: true,
        browserOpened: true,
        accountId: state.accountId,
        accountLabel: state.accountLabel,
        isNew: state.isNew,
        methodId: state.methodId,
        methodLabel: state.methodLabel,
        status: state.status,
        authUrl: state.authUrl,
        deviceCode: '',
        loginCommand: '',
        message: state.message,
        ...(state.error ? { error: state.error } : {}),
        ...(state.duplicate ? { duplicate: true, existingAccount: state.existingAccount } : {}),
      }
    },
    waitInitial(ms = 2500) {
      if (state.authUrl || state.status !== 'waiting') return Promise.resolve(this.snapshot())
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(t)
          waiters.delete(done)
          resolve(this.snapshot())
        }
        const t = setTimeout(done, ms)
        t.unref?.()
        waiters.add(done)
      })
    },
    cancel() {
      if (state.settled) return
      state.settled = true
      clearTimeout(timer)
      terminateChildProcess(child, platform)
      cleanupTempHome()
      state.status = 'cancelled'
      state.message = '已取消官方登录。'
      notifyWaiters()
    },
  }
}

function stripAnsi(text) {
  return String(text ?? '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
}

/** Extract a one-time OAuth device code (e.g. `ABCD-1234`) from CLI output. */
export function extractDeviceCodeFromText(text) {
  const clean = stripAnsi(text)
  const explicit = /(?:one[- ]time\s+|user\s+|verification\s+|device\s+)?code[:\s]+["'`]?([A-Z0-9]{4,5}-[A-Z0-9]{4,5})["'`]?/i.exec(clean)
  if (explicit) return explicit[1].toUpperCase()
  const standalone = /(?<![A-Z0-9-])([A-Z0-9]{4}-[A-Z0-9]{4})(?![A-Z0-9-])/g
  for (const match of clean.matchAll(standalone)) {
    const candidate = match[1]
    if (/[A-Z]/.test(candidate) && /[0-9]/.test(candidate)) return candidate
    if (/^[A-Z]{4}-[A-Z]{4}$/.test(candidate)) return candidate
  }
  return ''
}

function resolveExternalLoginLaunch(spec, configuredCommand = '', loginArgs = [], env = process.env, platform = process.platform) {
  const loginCliList = spec.loginCli ?? spec.executables
  const sharesCli = loginCliList.some((name) => spec.executables.includes(name))
  const custom = typeof configuredCommand === 'string' ? configuredCommand.trim() : ''
  if (sharesCli && custom.length > 0) {
    return {
      command: custom,
      args: [...loginArgs],
      source: 'custom',
      cliPresent: isAbsolute(custom) ? isRegularFile(custom) : Boolean(findExecutableOnHost([custom], env, platform)),
    }
  }
  const preference = getClientSourcePreference(spec.id, { env, platform })
  const managed = sharesCli ? resolveManagedClientLaunch(spec.id, { env, platform }) : { installed: false }
  const managedLaunch = () => {
    if (managed.installed !== true) return undefined
    return {
      command: managed.command,
      args: [...(managed.argsPrefix ?? []), ...loginArgs],
      source: 'managed',
      cliPresent: true,
    }
  }
  const systemLaunch = () => {
    const direct = findExecutableOnHost(loginCliList, env, platform)
    if (direct === undefined) return undefined
    return {
      command: direct,
      args: [...loginArgs],
      source: 'binary',
      cliPresent: true,
    }
  }
  const ordered = preference === 'system' ? [systemLaunch, managedLaunch] : [managedLaunch, systemLaunch]
  for (const candidate of ordered) {
    const resolved = candidate()
    if (resolved !== undefined) return resolved
  }
  if (sharesCli && typeof spec.npxPackage === 'string' && spec.npxPackage.length > 0) {
    const npx = findExecutableOnHost(['npx'], env, platform)
    if (npx !== undefined) {
      return {
        command: npx,
        args: ['-y', spec.npxPackage, ...loginArgs],
        source: 'npx',
        cliPresent: true,
      }
    }
  }
  const fallback = loginCliList[0] ?? spec.id
  return {
    command: platform === 'win32' && !fallback.includes('.') ? `${fallback}.exe` : fallback,
    args: [...loginArgs],
    source: 'missing',
    cliPresent: false,
  }
}

/**
 * Unified login-first job engine across all 10 external Agent Providers:
 * - `acp-auth`: official ACP `authenticate` with `authUrl` notification (CodeBuddy)
 * - `cli-device`: official OAuth device-code CLI parsing `authUrl` + `deviceCode` (Copilot, Kiro device, Droid, Muse)
 * - `cli-browser`: official OAuth browser + loopback callback CLI (Kiro browser, Devin, Qoder, Auggie, Amp)
 * - `cli-interactive`: isolated directory watcher for TUI-only CLIs (Junie)
 *
 * New accounts are NEVER added to the store until official authentication succeeds;
 * cancelling or failing removes the temporary isolated directory cleanly.
 */
export function startExternalLoginFlowJob({
  spec,
  entry,
  accountId = '',
  label = '',
  methodId = '',
  env = process.env,
  platform = process.platform,
  timeoutMs = 300_000,
  launchOverride,
  onComplete,
}) {
  const flow = spec?.loginFlow ?? { strategy: 'cli-browser', autoOpensBrowser: true, args: spec?.loginArgs ?? [], methods: [] }
  const methods = Array.isArray(flow.methods) ? flow.methods : []
  const requestedMethod = String(methodId ?? '').trim()
  let chosenMethod = null
  if (methods.length > 0) {
    chosenMethod = requestedMethod ? methods.find((item) => item.id === requestedMethod) : methods[0]
    if (!chosenMethod) throw new Error(`不支持的登录方式：${requestedMethod}`)
  }
  const strategy = chosenMethod?.strategy ?? flow.strategy ?? 'cli-browser'
  const autoOpensBrowser = chosenMethod?.autoOpensBrowser ?? flow.autoOpensBrowser === true
  const loginArgs = [...(chosenMethod?.args ?? flow.args ?? spec?.loginArgs ?? [])]

  if (strategy === 'acp-auth') {
    return startExternalAcpLoginJob({
      spec,
      entry,
      accountId,
      label,
      methodId: chosenMethod?.id ?? requestedMethod,
      env,
      platform,
      timeoutMs,
      launchOverride,
      onComplete,
    })
  }

  const rawLabel = String(label ?? '').trim().slice(0, 80)
  const existingId = String(accountId ?? '').trim()
  const isNew = existingId.length === 0
  let targetAccount
  if (isNew) {
    const id = nextAccountIdFor(entry, rawLabel)
    const home = join(authRoot(env), spec.id, id)
    ensureExternalAccountHome(spec, home, platform)
    targetAccount = {
      id,
      label: rawLabel,
      source: 'isolated',
      system: false,
      home,
      usageRef: usageRefForExternalAccount(spec.id, id),
    }
  } else {
    const found = entry?.accounts?.find((item) => item.id === existingId)
    if (!found) throw new Error(`账号 ${existingId} 不存在`)
    targetAccount = found
  }

  const cleanupTempHome = () => {
    if (isNew && !state.committed && targetAccount.home && targetAccount.home.startsWith(authRoot(env))) {
      try { rmSync(targetAccount.home, { recursive: true, force: true }) } catch {}
      removeDirIfEmpty(dirname(targetAccount.home))
    }
  }

  const jobId = `${spec.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const loginCommand = accountLoginHint(spec, targetAccount, platform)
  const state = {
    jobId,
    provider: spec.id,
    strategy,
    autoOpensBrowser,
    browserOpened: autoOpensBrowser,
    accountId: targetAccount.id,
    accountLabel: targetAccount.label,
    isNew,
    methodId: chosenMethod?.id ?? '',
    methodLabel: chosenMethod?.label ?? '',
    status: 'waiting',
    authUrl: '',
    deviceCode: '',
    loginCommand: strategy === 'cli-interactive' ? loginCommand : '',
    error: '',
    message: strategy === 'cli-interactive'
      ? `请在终端运行以下命令完成 ${spec.name} 登录；检测到登录凭据后会自动添加账号。`
      : strategy === 'cli-device'
        ? `正在获取 ${spec.name} 设备登录码…`
        : `正在启动 ${spec.name} 浏览器登录…`,
    committed: false,
    settled: false,
    startedAt: Date.now(),
  }
  const waiters = new Set()
  const notifyWaiters = () => {
    for (const resolve of waiters) resolve()
    waiters.clear()
  }
  let child = null
  let output = ''
  let pollTimer = null

  const stopTimers = () => {
    clearTimeout(timer)
    if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null }
  }

  const fail = (message) => {
    if (state.settled) return
    state.settled = true
    stopTimers()
    terminateChildProcess(child, platform)
    cleanupTempHome()
    state.status = 'failed'
    state.error = String(message || '官方登录失败').slice(0, 500)
    state.message = state.error
    notifyWaiters()
  }

  const complete = (authInfo) => {
    if (state.settled) return
    state.settled = true
    stopTimers()
    terminateChildProcess(child, platform)
    const publicName = typeof authInfo?.publicLabel === 'string' ? authInfo.publicLabel.trim() : ''
    const newIdentityKey = (typeof authInfo?.identityKey === 'string' && authInfo.identityKey.trim())
      || inspectExternalAccountAuth(spec, targetAccount, env, platform).identityKey
      || ''
    if (isNew && newIdentityKey.length > 0) {
      const existing = findDuplicateExternalAccount(spec, entry, env, platform, newIdentityKey)
      if (existing) {
        cleanupTempHome()
        const message = duplicateMessage(existing.label || existing.id)
        state.status = 'duplicate'
        state.duplicate = true
        state.existingAccount = { id: existing.id, label: existing.label }
        state.error = message
        state.message = message
        notifyWaiters()
        return
      }
    }
    Promise.resolve()
      .then(() => (typeof onComplete === 'function' ? onComplete({ isNew, targetAccount, rawLabel, publicName, methodId: state.methodId, identityKey: newIdentityKey }) : undefined))
      .then((committed) => {
        state.committed = true
        if (committed?.label) state.accountLabel = committed.label
        else if (rawLabel || publicName) state.accountLabel = rawLabel || publicName
        state.status = 'authenticated'
        state.message = isNew
          ? `已完成登录并添加账号「${state.accountLabel || targetAccount.id}」。`
          : `已完成「${state.accountLabel || targetAccount.id}」官方登录。`
        notifyWaiters()
      })
      .catch((error) => {
        cleanupTempHome()
        if (error?.duplicate === true || error?.code === 'ACCOUNT_ALREADY_EXISTS') {
          state.status = 'duplicate'
          state.duplicate = true
          state.existingAccount = error.existingAccount
          state.error = String(error?.message ?? duplicateMessage(error.existingAccount?.label || '')).slice(0, 500)
          state.message = state.error
          notifyWaiters()
          return
        }
        state.status = 'failed'
        state.error = String(error?.message ?? error).slice(0, 500)
        state.message = state.error
        notifyWaiters()
      })
  }

  const timer = setTimeout(() => {
    fail(`官方登录超时（${Math.round(timeoutMs / 1000)} 秒），请重试。`)
  }, timeoutMs)
  timer.unref?.()

  if (strategy === 'cli-interactive') {
    const launch = launchOverride ?? resolveExternalLoginLaunch(spec, entry?.command ?? '', loginArgs, env, platform)
    if (!launch.cliPresent && launch.source === 'missing') {
      stopTimers()
      cleanupTempHome()
      throw new Error(`未检测到 ${spec.executables.join(' / ')} 可执行文件，请先点击上方「安装」获取托管版，或安装官方 CLI 后重试。`)
    }
    if (launch.cliPresent === true && (launch.source === 'managed' || launch.source === 'custom')) {
      state.loginCommand = buildInteractiveLoginCommand(spec, launch, targetAccount, platform)
    }
    pollTimer = setInterval(() => {
      if (state.settled) return
      const auth = inspectExternalAccountAuth(spec, targetAccount, env, platform)
      if (auth.authPresent === true) complete(auth)
    }, 600)
    pollTimer.unref?.()
  } else {
    const launch = launchOverride ?? resolveExternalLoginLaunch(spec, entry?.command ?? '', loginArgs, env, platform)
    if (!launch.cliPresent && launch.source === 'missing') {
      stopTimers()
      cleanupTempHome()
      const loginCliList = spec.loginCli ?? spec.executables
      const sharesCli = loginCliList.some((name) => spec.executables.includes(name))
      const names = loginCliList.join(' / ')
      throw new Error(sharesCli
        ? `未检测到 ${names} 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`
        : `${spec.name} 登录需要独立安装官方 ${names} CLI 并加入 PATH（托管包与自定义命令路径仅用于运行入口 ${spec.executables.join(' / ')}）。`)
    }
  const childEnv = {
    ...env,
    ...(spec.staticEnv ?? {}),
    ...accountIsolationEnv(spec, targetAccount, platform),
  }
  try {
    child = spawn(launch.command, launch.args, {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: platform === 'win32' && /\.(?:cmd|bat)$/i.test(launch.command),
      })
    } catch (error) {
      stopTimers()
      cleanupTempHome()
      throw new Error(`启动登录进程失败：${error.message}`)
    }
    const onChunk = (chunk) => {
      const clean = stripAnsi(chunk)
      output = `${output}${clean}`.slice(-2500)
      let changed = false
      if (!state.authUrl) {
        const url = extractAuthUrlFromText(output)
        if (url) {
          state.authUrl = url
          if (!state.autoOpensBrowser && !state.browserOpened) {
            state.browserOpened = openSystemBrowser(url, { env, platform, disabled: Boolean(launchOverride) })
          }
          changed = true
        }
      }
      if (!state.deviceCode && strategy === 'cli-device') {
        const code = extractDeviceCodeFromText(output)
        if (code) { state.deviceCode = code; changed = true }
      }
      if (changed) {
        state.message = state.deviceCode
          ? (state.browserOpened
            ? '已在浏览器中打开登录页，请输入下方设备码完成授权。'
            : '请在官方登录页输入下方设备码完成授权。')
          : `已在浏览器中打开 ${spec.name} 官方登录页，完成后将自动返回。`
        notifyWaiters()
      }
    }
    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)
    child.on('error', (error) => fail(`登录进程错误：${error.message}`))
    child.on('close', (code) => {
      if (state.settled) return
      const auth = inspectExternalAccountAuth(spec, targetAccount, env, platform)
      if (code === 0 || auth.authPresent === true) {
        complete(auth)
      } else {
        const tail = output.trim().slice(-300)
        fail(`官方登录未完成（exit ${code ?? -1}）${tail ? `：${tail}` : ''}`)
      }
    })
  }

  return {
    get status() { return state.status },
    snapshot() {
      return {
        jobId: state.jobId,
        provider: state.provider,
        strategy: state.strategy,
        autoOpensBrowser: state.autoOpensBrowser,
        browserOpened: state.browserOpened,
        accountId: state.accountId,
        accountLabel: state.accountLabel,
        isNew: state.isNew,
        methodId: state.methodId,
        methodLabel: state.methodLabel,
        status: state.status,
        authUrl: state.authUrl,
        deviceCode: state.deviceCode,
        loginCommand: state.loginCommand,
        message: state.message,
        ...(state.error ? { error: state.error } : {}),
        ...(state.duplicate ? { duplicate: true, existingAccount: state.existingAccount } : {}),
      }
    },
    waitInitial(ms = 2500) {
      const ready = state.status !== 'waiting'
        || state.strategy === 'cli-interactive'
        || (state.strategy === 'cli-device' ? Boolean(state.authUrl && state.deviceCode) : Boolean(state.authUrl))
      if (ready) return Promise.resolve(this.snapshot())
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(t)
          waiters.delete(done)
          resolve(this.snapshot())
        }
        const t = setTimeout(done, ms)
        t.unref?.()
        waiters.add(done)
      })
    },
    cancel() {
      if (state.settled) return
      state.settled = true
      stopTimers()
      terminateChildProcess(child, platform)
      cleanupTempHome()
      state.status = 'cancelled'
      state.message = '已取消官方登录。'
      notifyWaiters()
    },
  }
}

/** Build public status payload for settings UI and catalog cards (zero secrets). */
export function snapshotExternalAgents(store = loadExternalAgentStore(), env = process.env, platform = process.platform) {
  return listAllExternalAgentSpecs(store).map((spec) => {
    const entry = store.providers?.[spec.id]
    const enabled = entry?.enabled === true
    const launch = resolveExternalAgentLaunch(spec, entry?.command ?? '', env, platform)
    const loginCliList = spec.loginCli ?? spec.executables
    const loginBinary = findExecutableOnHost(loginCliList, env, platform)
    const sharesCli = loginCliList.some((name) => spec.executables.includes(name))
    const loginCliPresent = loginBinary !== undefined || (sharesCli && (launch.source === 'managed' || launch.source === 'binary' || (launch.source === 'custom' && launch.cliPresent)))
    const acpAuthMethods = Array.isArray(spec.acpAuthMethods) ? spec.acpAuthMethods.map((item) => ({ id: item.id, label: item.label })) : []
    const flow = spec.loginFlow ?? { strategy: 'cli-browser', autoOpensBrowser: true, methods: [] }
    const loginMethods = Array.isArray(flow.methods)
      ? flow.methods.map((item) => ({
        id: item.id,
        label: item.label,
        strategy: item.strategy ?? flow.strategy,
        autoOpensBrowser: item.autoOpensBrowser ?? flow.autoOpensBrowser === true,
      }))
      : []
    const rawAccounts = Array.isArray(entry?.accounts) ? entry.accounts : []
    const custom = spec.custom === true
    const isolationMode = custom ? (spec.isolation?.mode ?? 'home-full') : ''
    const isolationEnvVar = custom && isolationMode === 'env' ? (spec.isolation?.envVar ?? '') : ''
    const hostAuth = inspectExternalAccountAuth(spec, { id: 'host', source: 'synced', system: false, home: '' }, env, platform)
    const hasSynced = rawAccounts.some((account) => isSyncedExternalAccount(account))
    const accounts = rawAccounts.map((account) => {
      const isSynced = isSyncedExternalAccount(account)
      const isActive = (entry?.active || rawAccounts[0]?.id || '') === account.id
      const auth = inspectExternalAccountAuth(spec, account, env, platform)
      const usageCheck = checkAccountInUse({ providerId: spec.id, accountId: account.id, env })
      const label = isSynced && auth.publicLabel && isAutoSyncedLabel(account.label, account.id)
        ? auth.publicLabel
        : (auth.publicLabel && account.label === account.id ? auth.publicLabel : account.label)
      return {
        id: account.id,
        label,
        rawLabel: account.label,
        source: isSynced ? 'synced' : 'isolated',
        system: false,
        home: account.home || '',
        active: isActive,
        authPresent: auth.authPresent === true,
        route: isActive ? `acp-${spec.id}` : '',
        loginHint: accountLoginHint(spec, account, platform),
        usageRef: account.usageRef || usageRefForExternalAccount(spec.id, isSynced ? 'system' : account.id),
        inUse: usageCheck.inUse,
        inUseCount: usageCheck.count,
      }
    })
    return {
      id: spec.id,
      name: spec.name,
      catalogId: spec.catalogId,
      runtime: spec.runtime ?? '',
      summary: spec.summary,
      enabled,
      loadBalance: entry?.loadBalance === true,
      command: entry?.command ?? '',
      resolvedCommand: launch.command,
      launchSource: launch.source,
      cliPresent: launch.cliPresent,
      loginCliPresent,
      loginSharesCli: sharesCli,
      loginViaNpx: !loginCliPresent && sharesCli && launch.source === 'npx',
      supportsDeviceLogin: Array.isArray(spec.loginArgs) && spec.loginArgs.some((arg) => arg.includes('device')),
      supportsAcpAuth: acpAuthMethods.length > 0,
      acpAuthMethods,
      loginStrategy: flow.strategy,
      loginAutoOpensBrowser: flow.autoOpensBrowser === true,
      loginMethods,
      supportsIsolatedAccounts: spec.isolation?.supportsIsolatedAccounts === true,
      isolationEnv: custom
        ? (isolationMode === 'env' ? isolationEnvVar : (isolationMode === 'home' || isolationMode === 'home-full') ? 'HOME' : '')
        : (spec.isolation?.envVar ?? (spec.isolation?.mode === 'home' ? 'HOME' : '')),
      loginCommandText: spec.loginCommandText,
      hostSyncAvailable: hostAuth.authPresent === true && !hasSynced && entry?.dismissedHost === true,
      accounts,
      ...(custom
        ? {
            custom: true,
            acpArgs: [...(spec.acpArgs ?? [])],
            staticEnv: { ...(spec.staticEnv ?? {}) },
            isolationMode,
            isolationEnvVar,
          }
        : {}),
    }
  })
}

/** Enabled external Agent Providers formatted for Provider Hub's usage surface. */
export function listExternalAgentUsageProviders(store = loadExternalAgentStore(), env = process.env, platform = process.platform) {
  const rows = []
  for (const spec of listAllExternalAgentSpecs(store)) {
    const entry = store.providers?.[spec.id]
    if (!entry || entry.enabled !== true) continue
    const accounts = (entry.accounts ?? []).map((account) => {
      const isSynced = isSyncedExternalAccount(account)
      const auth = inspectExternalAccountAuth(spec, account, env, platform)
      return {
        id: account.id,
        ref: account.usageRef || usageRefForExternalAccount(spec.id, isSynced ? 'system' : account.id),
        label: isSynced && auth.publicLabel && isAutoSyncedLabel(account.label, account.id) ? auth.publicLabel : account.label,
        active: account.id === entry.active,
      }
    })
    const active = accounts.find((account) => account.active) ?? accounts[0]
    if (!active) continue
    rows.push({
      id: spec.id,
      name: spec.name,
      catalog: false,
      balanceKind: spec.id,
      activeRef: active.ref,
      accounts,
      usageOnly: true,
    })
  }
  return rows
}

function jsonReply(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/** Register HTTP endpoints and startup ACP projection for external Agent Providers. */
export function registerExternalAgents(ctx) {
  if (typeof ctx?.inject !== 'function') return
  const loginJobs = new Map()
  const acpLoginJobs = new Map()
  let editorCtx

  ctx.inject(['configEditor'], (child) => {
    if (child && (typeof child.get === 'function' || child.configEditor !== undefined)) editorCtx = child
    let timer
    let disposed = false
    let attempts = 0
    const project = () => {
      timer = scheduleOutsideHotReload(child, async () => {
        if (disposed) return
        const store = loadExternalAgentStore()
        const { changed } = syncAllHostExternalAccounts(store)
        if (changed) saveExternalAgentStore(store)
        try {
          await projectExternalAgentsAcp(child, store)
        } catch (error) {
          if (!disposed && /HMR transactions cannot be nested/i.test(String(error?.message ?? error)) && attempts < 20) {
            attempts += 1
            project()
            return
          }
          ctx.logger?.warn?.(`provider-agents: failed to project external agents: ${String(error?.message ?? error)}`)
        }
      }, attempts === 0 ? 800 : 1000)
    }
    project()
    child.effect(() => () => {
      disposed = true
      clearTimeout(timer)
      if (editorCtx === child) editorCtx = undefined
    }, 'provider-agents: project external Agent ACP profiles')
  })

  ctx.inject(['connection'], (child) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    let probing = false
    child.effect(() => () => {
      for (const job of acpLoginJobs.values()) { try { job.cancel() } catch {} }
      acpLoginJobs.clear()
      for (const job of loginJobs.values()) {
        clearLoginTimeout(job)
        try { terminateChildProcess(job.child) } catch {}
      }
      loginJobs.clear()
    }, 'provider-agents: external official agents login cleanup')
    child.effect(() => child.connection.fetch.register({
      path: '/api/provider-external-agents',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method === 'GET') {
            const store = loadExternalAgentStore()
            const { changed } = syncAllHostExternalAccounts(store)
            if (changed) {
              const projected = await projectExternalAgentsAcp(editorCtx ?? ctx, store)
              if (!projected) saveExternalAgentStore(store)
            }
            return jsonReply({ ok: true, version: 1, providers: snapshotExternalAgents(store) })
          }
          const input = await request.json()
          const store = loadExternalAgentStore()

          if (input?.action === 'test-custom') {
            if (probing) return jsonReply({ ok: false, error: '已有连接探测正在运行，请稍候' })
            probing = true
            try {
              const rawId = typeof input?.id === 'string' ? input.id.trim() : ''
              const rawName = typeof input?.name === 'string' ? input.name.trim() : ''
              if (rawId) assertNoClaudeAgentContent('id', rawId)
              if (rawName) assertNoClaudeAgentContent('name', rawName)
              const fields = validateCustomAgentFields({
                name: rawName,
                command: input?.command,
                acpArgs: input?.acpArgs,
                staticEnv: input?.staticEnv,
              }, { forTest: true })
              const testId = rawId || 'custom-test'
              const testName = rawName || testId
              const testSpec = customSpecFromEntry(testId, {
                custom: true,
                name: testName,
                summary: '',
                command: fields.command,
                acpArgs: fields.acpArgs,
                staticEnv: fields.staticEnv,
                loginCommandText: '',
                isolation: { mode: 'none', envVar: '' },
              })
              const probe = await probeExternalAgentHandshake(
                testSpec,
                { command: fields.command },
                { id: 'host', label: '默认环境', source: 'synced', system: false, home: '' },
              )
              return jsonReply({ ...probe })
            } finally {
              probing = false
            }
          }

          if (input?.action === 'add-custom-provider' || input?.action === 'update-custom-provider') {
            const previousIds = input.action === 'add-custom-provider'
              ? new Set(Object.keys(store.providers ?? {}))
              : undefined
            const next = mutateExternalAgentStore(store, input)
            const providerId = input.action === 'add-custom-provider'
              ? (Object.keys(next.providers).find((key) => !previousIds.has(key)) ?? '')
              : String(input.provider ?? input.id ?? '').trim()
            const projected = await projectExternalAgentsAcp(editorCtx ?? ctx, next)
            if (!projected) saveExternalAgentStore(next)
            return jsonReply({
              ok: true,
              provider: providerId,
              providers: snapshotExternalAgents(next),
            })
          }

          const spec = assertAllowedExternalAgent(input?.provider, store)

          if (input?.action === 'test') {
            if (probing) return jsonReply({ ok: false, error: '已有连接探测正在运行，请稍候' })
            probing = true
            try {
              const entry = store.providers[spec.id] ?? { command: '', accounts: [] }
              const account = entry.accounts.find((item) => item.id === (input.accountId || entry.active))
                ?? entry.accounts[0]
                ?? { id: 'host', label: '本机登录', source: 'synced', system: false, home: '' }
              const probe = await probeExternalAgentHandshake(spec, entry, account)
              return jsonReply({ ...probe, providers: snapshotExternalAgents(store) })
            } finally {
              probing = false
            }
          }

          if (input?.action === 'login-flow-start' || input?.action === 'acp-login-start') {
            const prev = acpLoginJobs.get(spec.id)
            if (prev) {
              prev.cancel()
              acpLoginJobs.delete(spec.id)
            }
            const entry = store.providers[spec.id] ?? { enabled: true, command: '', active: '', accounts: [], dismissedHost: false }
            const job = startExternalLoginFlowJob({
              spec,
              entry,
              accountId: input.accountId,
              label: input.label,
              methodId: input.methodId,
              onComplete: async ({ isNew, targetAccount, rawLabel, publicName, identityKey }) => {
                const latest = loadExternalAgentStore()
                if (!latest.providers[spec.id]) {
                latest.providers[spec.id] = { enabled: true, command: entry.command ?? '', active: '', accounts: [], dismissedHost: false, loadBalance: false }
                }
                const targetEntry = latest.providers[spec.id]
                if (isNew) {
                  const duplicate = findDuplicateExternalAccount(spec, targetEntry, process.env, process.platform, typeof identityKey === 'string' ? identityKey : '')
                  if (duplicate) {
                    const message = duplicateMessage(duplicate.label || duplicate.id)
                    const error = new Error(message)
                    error.duplicate = true
                    error.code = 'ACCOUNT_ALREADY_EXISTS'
                    error.existingAccount = { id: duplicate.id, label: duplicate.label }
                    throw error
                  }
                }
                let finalLabel = rawLabel || publicName
                if (isNew) {
                  if (!finalLabel) finalLabel = `${spec.name} 账号 ${targetEntry.accounts.length + 1}`
                  targetEntry.accounts.push({
                    ...targetAccount,
                    label: finalLabel.slice(0, 80),
                    ...(typeof identityKey === 'string' && identityKey.length > 0 ? { identityKey } : {}),
                  })
                  if (!targetEntry.active || !targetEntry.accounts.some((account) => account.id === targetEntry.active)) {
                    targetEntry.active = targetAccount.id
                  }
                } else {
                  const found = targetEntry.accounts.find((account) => account.id === targetAccount.id)
                  if (found) {
                    if (publicName && (found.label === found.id || found.label === '本机登录' || found.label.startsWith(`${spec.name} 账号 `))) {
                      found.label = publicName.slice(0, 80)
                    }
                    if (typeof identityKey === 'string' && identityKey.length > 0) found.identityKey = identityKey
                    finalLabel = found.label
                  }
                }
                const projected = await projectExternalAgentsAcp(editorCtx ?? ctx, latest)
                if (!projected) saveExternalAgentStore(latest)
                return { label: finalLabel }
              },
            })
            acpLoginJobs.set(spec.id, job)
            const login = await job.waitInitial(2500)
            if (login.status !== 'waiting') acpLoginJobs.delete(spec.id)
            const freshStore = loadExternalAgentStore()
            const duplicate = login.status === 'duplicate'
            return jsonReply({
              ok: login.status !== 'failed' && !duplicate,
              ...(duplicate
                ? { duplicate: true, code: 'ACCOUNT_ALREADY_EXISTS', existingAccount: login.existingAccount, error: login.error || login.message }
                : (login.status === 'failed' ? { error: login.error || login.message } : {})),
              login,
              providers: snapshotExternalAgents(freshStore),
            })
          }

          if (input?.action === 'login-flow-status' || input?.action === 'acp-login-status') {
            const job = acpLoginJobs.get(spec.id)
            if (!job) {
              return jsonReply({
                ok: true,
                login: { status: 'idle', message: '当前没有进行中的登录。' },
                providers: snapshotExternalAgents(store),
              })
            }
            const login = job.snapshot()
            if (login.status !== 'waiting') acpLoginJobs.delete(spec.id)
            const freshStore = loadExternalAgentStore()
            const duplicate = login.status === 'duplicate'
            return jsonReply({
              ok: login.status !== 'failed' && !duplicate,
              ...(duplicate
                ? { duplicate: true, code: 'ACCOUNT_ALREADY_EXISTS', existingAccount: login.existingAccount, error: login.error || login.message }
                : (login.status === 'failed' ? { error: login.error || login.message } : {})),
              authenticated: login.status === 'authenticated',
              login,
              providers: snapshotExternalAgents(freshStore),
            })
          }

          if (input?.action === 'login-flow-cancel' || input?.action === 'acp-login-cancel') {
            const job = acpLoginJobs.get(spec.id)
            if (job) {
              job.cancel()
              acpLoginJobs.delete(spec.id)
            }
            return jsonReply({
              ok: true,
              login: { status: 'cancelled', message: '已取消官方登录。' },
              providers: snapshotExternalAgents(loadExternalAgentStore()),
            })
          }

          if (input?.action === 'login-start') {
            // Prefer the system login CLI; when only the managed client is
            // installed, run the official login subcommand through it.
            const systemLoginBin = findExecutableOnHost(spec.loginCli ?? spec.executables)
            let loginBin = systemLoginBin
            let loginArgs = [...(spec.loginArgs ?? [])]
            if (!loginBin) {
              const managedLogin = resolveManagedClientLaunch(spec.id, { env: process.env, platform: process.platform })
              if (managedLogin.installed === true) {
                loginBin = managedLogin.command
                loginArgs = [...(managedLogin.argsPrefix ?? []), ...loginArgs]
              }
            }
            if (!loginBin) {
              return jsonReply({ ok: false, error: `未找到登录命令 ${spec.loginCommandText}，请先安装官方 CLI。` })
            }
            const entry = store.providers[spec.id]
            const account = entry?.accounts?.find((item) => item.id === input.accountId)
            const targetAccount = account ?? { id: 'host', source: 'synced', system: false, home: '' }
            const jobKey = `${spec.id}:${targetAccount.id}`
            const prev = loginJobs.get(jobKey)
            if (prev) {
              clearLoginTimeout(prev)
              if (prev.child) { try { prev.child.kill() } catch {} }
            }
            const proc = spawn(loginBin, loginArgs, {
              env: { ...process.env, ...(spec.staticEnv ?? {}), ...accountIsolationEnv(spec, targetAccount) },
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
              shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(loginBin),
            })
            const job = { child: proc, output: '', exitCode: null, startedAt: Date.now() }
            const collect = (chunk) => { job.output = (job.output + String(chunk)).replace(/\x1b\[[0-9;]*m/g, '').slice(-2000) }
            proc.stdout?.on('data', collect)
            proc.stderr?.on('data', collect)
            proc.on('error', (error) => { job.exitCode = -1; job.output = `登录进程启动失败：${error.message}` })
            proc.on('exit', (code) => { job.exitCode = code ?? -1 })
            loginJobs.set(jobKey, job)
            job.timeoutTimer = setTimeout(() => {
              job.timeoutTimer = undefined
              if (loginJobs.get(jobKey) !== job) return
              loginJobs.delete(jobKey)
              try { terminateChildProcess(job.child) } catch {}
            }, LOGIN_JOB_TTL_MS)
            job.timeoutTimer.unref?.()
            await new Promise((resolve) => setTimeout(resolve, 350))
            return jsonReply({
              ok: true,
              login: {
                status: job.exitCode === null ? 'waiting' : job.exitCode === 0 ? 'authenticated' : 'failed',
                message: job.output.trim() || `已启动 ${spec.loginCommandText}，请按提示完成官方登录。`,
              },
              providers: snapshotExternalAgents(store),
            })
          }

          if (input?.action === 'login-status') {
            const entry = store.providers[spec.id]
            const account = entry?.accounts?.find((item) => item.id === input.accountId) ?? { id: 'host', source: 'synced', system: false, home: '' }
            const jobKey = `${spec.id}:${account.id}`
            const job = loginJobs.get(jobKey)
            const auth = inspectExternalAccountAuth(spec, account)
            if (!job) {
              return jsonReply({
                ok: true,
                login: { status: auth.authPresent ? 'authenticated' : 'idle', message: auth.authPresent ? '已检测到官方登录态。' : '当前没有进行中的登录。' },
                providers: snapshotExternalAgents(store),
              })
            }
            if (job.exitCode === null && !auth.authPresent) {
              return jsonReply({
                ok: true,
                login: { status: 'waiting', message: job.output.trim().slice(-900) || '等待官方登录完成…' },
                providers: snapshotExternalAgents(store),
              })
            }
            if (auth.authPresent || job.exitCode === 0) {
              clearLoginTimeout(job)
              loginJobs.delete(jobKey)
              if (job.exitCode === null) { try { terminateChildProcess(job.child) } catch {} }
              await projectExternalAgentsAcp(editorCtx ?? ctx, store)
              return jsonReply({
                ok: true,
                authenticated: true,
                login: { status: 'authenticated', message: '已完成官方登录并刷新状态。' },
                providers: snapshotExternalAgents(store),
              })
            }
            clearLoginTimeout(job)
            loginJobs.delete(jobKey)
            return jsonReply({
              ok: false,
              error: `官方登录进程已退出（exit ${job.exitCode}）。${job.output.trim().slice(-800)}`,
              providers: snapshotExternalAgents(store),
            })
          }

          if (input?.action === 'remove-account') {
            const entry = store.providers?.[spec.id]
            const accountId = String(input.accountId ?? input.id ?? '')
            const target = entry?.accounts?.find((account) => account.id === accountId)
            if (target) {
              const check = checkAccountInUse({ providerId: spec.id, accountId: target.id })
              if (check.inUse) {
                return jsonReply({ ok: false, code: 'ACCOUNT_IN_USE', inUse: true, count: check.count, error: check.message }, 409)
              }
            }
          }
          if (input?.action === 'remove-provider' || input?.action === 'disable') {
            const check = checkAccountInUse({ providerId: spec.id, accountId: '' })
            if (check.inUse) {
              return jsonReply({
                ok: false,
                code: 'ACCOUNT_IN_USE',
                inUse: true,
                count: check.count,
                error: `${spec.name} 当前有活跃会话正在使用中（${check.count} 个运行中进程/请求），请先关闭相关会话后再移除提供商。`,
              }, 409)
            }
          }

          const next = mutateExternalAgentStore(store, input)
          const projected = await projectExternalAgentsAcp(editorCtx ?? ctx, next)
          if (!projected) saveExternalAgentStore(next)
          return jsonReply({ ok: true, providers: snapshotExternalAgents(next) })
        } catch (error) {
          return jsonReply({ ok: false, error: String(error?.message ?? error).slice(0, 500) }, 400)
        }
      },
    }), 'provider-agents: external official agents API')
  })
}
