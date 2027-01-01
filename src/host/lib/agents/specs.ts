/**
 * Single source of truth for external Agent Provider specs, validation and
 * account isolation. This module deliberately imports only node built-ins so
 * lightweight consumers such as account-balancer.js and the ACP proxies can
 * load it without pulling in agent-clients.js, external-agents.js or any
 * third-party package.
 */
import { join } from 'node:path'

export const ACCOUNT_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/

/** Claude providers are permanently forbidden in Provider Hub. */
export const FORBIDDEN_AGENT_PROVIDER_IDS = Object.freeze(['claude', 'claude-acp', 'claude-code', 'anthropic-claude'])

/** Custom ACP Agent provider id format (two or more chars, lowercase). */
export const CUSTOM_AGENT_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
const CLAUDE_GUARD_PATTERN = /claude|anthropic/i
const CUSTOM_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
// Keep in sync with usage-spool.js USAGE_ENV without importing that module.
const CUSTOM_FORBIDDEN_ENV_KEYS = new Set([
  'dsh_home',
  'path',
  'systemroot',
  'comspec',
  'dsh_provider_hub_usage_provider',
  'dsh_provider_hub_usage_ref',
  'dsh_provider_hub_usage_spool',
])

export function isClaudeAgentContent(value: any): boolean {
  const values = Array.isArray(value) ? [...value, value.join(' '), value.join('')] : [String(value ?? '')]
  return values.some(item => CLAUDE_GUARD_PATTERN.test(String(item ?? '')))
}

export function assertNoClaudeAgentContent(field: string, value: any): void {
  if (isClaudeAgentContent(value)) {
    throw new Error(`自定义 Agent 的 ${field} 不得包含 Claude/Anthropic 相关内容（MITNC-1.0）`)
  }
}

export function isReservedCustomAgentId(providerId: any): boolean {
  const key = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (!key) return false
  if (key === 'grok' || key === 'grok-build' || key.startsWith('grok-')) return true
  if (key === 'google-ai-plan' || key === 'antigravity' || key === 'kimi') return true
  if (key.startsWith('acp-')) return true
  return (EXTERNAL_AGENT_IDS as readonly string[]).includes(key)
}

/** Display name derived from a configured ACP command when the user leaves it blank. */
export function deriveCustomAgentName(command: any): string {
  const raw = typeof command === 'string' ? command.trim() : ''
  if (!raw) return ''
  const base = raw.split(/[\\/]/).pop() ?? ''
  const trimmed = base.replace(/\.(?:exe|cmd|bat|com|ps1|sh|mjs|cjs|js)$/i, '').trim().slice(0, 80)
  return trimmed || raw.slice(0, 80)
}

function customAgentIdSlug(value: any): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

function truncateCustomAgentIdBase(value: any, maxLength = 26): string {
  return String(value ?? '').slice(0, maxLength).replace(/-+$/g, '')
}

/** Derive a unique, valid, non-reserved custom Agent id from a name and command. */
export function deriveCustomAgentId(name: any, command: any, store: any): string {
  const nameSlug = customAgentIdSlug(typeof name === 'string' ? name : '')
  const commandSlug = customAgentIdSlug(deriveCustomAgentName(command))
  const slug = nameSlug.length >= 2 ? nameSlug : commandSlug
  let base: string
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
  const available = (candidate: string) => CUSTOM_AGENT_ID_PATTERN.test(candidate)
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

function parseCustomAcpArgs(value: any): string[] {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) {
    if (!value.every(item => typeof item === 'string')) throw new Error('acpArgs 必须为字符串数组')
    return [...value]
  }
  if (typeof value !== 'string') throw new Error('acpArgs 必须为字符串或字符串数组')
  const args: string[] = []
  let current = ''
  let started = false
  let quote = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] as string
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
    if (char === '\\' && index + 1 < value.length && (value[index + 1] === '"' || value[index + 1] === "'" || /\s/.test(value[index + 1] as string))) {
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

function normalizeCustomStaticEnv(value: any): Record<string, string> {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('staticEnv 必须为 Record<string, string>')
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!CUSTOM_ENV_NAME_PATTERN.test(key)) throw new Error(`staticEnv 环境变量名无效：${key}`)
    if (CUSTOM_FORBIDDEN_ENV_KEYS.has(key.toLowerCase())) throw new Error(`staticEnv 不得覆盖保留环境变量：${key}`)
    if (typeof raw !== 'string') throw new Error(`staticEnv 环境变量值必须为字符串：${key}`)
    out[key] = raw
  }
  return out
}

function normalizeCustomIsolation(modeValue: any, envValue: any): { mode: string; envVar: string } {
  const rawMode = modeValue === undefined || modeValue === null ? '' : String(modeValue).trim()
  const mode = rawMode === '' ? 'home-full' : rawMode
  if (!['home-full', 'home', 'env', 'none'].includes(mode)) throw new Error('isolationMode 仅支持 none、home 或 env，或统一的 home-full 模式')
  if (mode !== 'env') return { mode, envVar: '' }
  const envVar = typeof envValue === 'string' ? envValue.trim() : ''
  if (!CUSTOM_ENV_NAME_PATTERN.test(envVar)) throw new Error('isolationEnv 必须为有效的环境变量名')
  if (CUSTOM_FORBIDDEN_ENV_KEYS.has(envVar.toLowerCase())) throw new Error(`isolationEnv 不得使用保留环境变量：${envVar}`)
  return { mode, envVar }
}

export function validateCustomAgentFields(input: any, { forTest = false }: { forTest?: boolean } = {}): any {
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

export function normalizeLoadedCustomProvider(id: string, entry: any): any {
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
    authMarkers: Object.freeze(['.qoder/.auth/user', '.qoder/auth.json', 'auth.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({}),
    summary: 'Qoder 官方 CLI（国际版 qodercli / 中国版 qoderclicn，支持原生 ACP）。',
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
    loginArgs: Object.freeze(['auth', 'login', '--headless']),
    loginCommandText: 'auggie auth login --headless',
    loginFlow: Object.freeze({
      strategy: 'cli-browser',
      autoOpensBrowser: true,
      args: Object.freeze(['auth', 'login', '--headless']),
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.augment', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['.augment/session.json', '.augment/auth.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({ AUGMENT_DISABLE_AUTO_UPDATE: '1' }),
    summary: 'Augment Code 官方 Auggie CLI（Augment 订阅与上下文引擎，支持原生 ACP）。',
  }),
  Object.freeze({
    id: 'amp',
    name: 'Amp',
    catalogId: 'amp-acp',
    executables: Object.freeze(['amp-acp']),
    acpArgs: Object.freeze([]),
    loginCli: Object.freeze(['amp-acp']),
    loginArgs: Object.freeze(['--setup']),
    loginCommandText: 'amp-acp --setup',
    loginFlow: Object.freeze({
      strategy: 'cli-stdin-secret',
      autoOpensBrowser: false,
      args: Object.freeze(['--setup']),
      authUrl: 'https://ampcode.com/settings',
      methods: Object.freeze([]),
    }),
    isolation: Object.freeze({ mode: 'home-full', defaultSubdir: '.config/amp-acp', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['AppData/Roaming/amp-acp/credentials.json', '.config/amp-acp/credentials.json', 'amp-acp/credentials.json', 'credentials.json', 'secrets.json']),
    identityKind: 'generic',
    staticEnv: Object.freeze({}),
    summary: 'Sourcegraph 官方 Amp CLI 与 amp-acp（通过内置 amp-acp --setup 完成 API Key 认证，支持账号目录隔离与原生 ACP）。',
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
    loginArgs: Object.freeze([]),
    loginCommandText: 'droid',
    acpAuthMethods: Object.freeze([Object.freeze({ id: 'device-pairing', label: 'Factory 浏览器设备码登录' })]),
    loginFlow: Object.freeze({
      strategy: 'acp-auth',
      autoOpensBrowser: false,
      args: Object.freeze([]),
      methods: Object.freeze([
        Object.freeze({ id: 'device-pairing', label: 'Factory 浏览器设备码登录', strategy: 'acp-auth', autoOpensBrowser: false }),
      ]),
    }),
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.factory', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['.factory/.dsh-auth-ok', '.factory/auth.v2.file', '.factory/auth.encrypted', '.factory/auth.json', '.factory/config.json']),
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
    acpAuthMethods: Object.freeze([Object.freeze({ id: 'jetbrains-account', label: 'JetBrains 账号浏览器登录' })]),
    loginFlow: Object.freeze({
      strategy: 'acp-auth',
      autoOpensBrowser: false,
      args: Object.freeze([]),
      methods: Object.freeze([
        Object.freeze({ id: 'jetbrains-account', label: 'JetBrains 账号浏览器登录', strategy: 'acp-auth', autoOpensBrowser: false }),
      ]),
    }),
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.junie', supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(['.junie/.dsh-auth-ok', '.junie/auth.json', '.junie/config.json']),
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
const SPEC_MAP = new Map<string, any>(EXTERNAL_AGENT_SPECS.map((spec) => [spec.id as string, spec]))

export function externalAgentSpec(providerId: any): any {
  if (typeof providerId !== 'string') return undefined
  const key = providerId.trim().toLowerCase()
  if (FORBIDDEN_AGENT_PROVIDER_IDS.includes(key)) return undefined
  return SPEC_MAP.get(key)
}

/** Build the unified Spec shape for one stored custom ACP Agent entry. */
export function customSpecFromEntry(id: any, entry: any): any {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : ''
  const raw = entry !== null && typeof entry === 'object' ? entry : {}
  const rawIso = raw.isolation !== null && typeof raw.isolation === 'object' ? raw.isolation : {}
  const mode = ['home-full', 'home', 'env', 'none'].includes(rawIso.mode) ? rawIso.mode : 'home-full'
  const envVar = mode === 'env' && typeof rawIso.envVar === 'string' ? rawIso.envVar.trim() : ''
  const supportsIsolatedAccounts = mode === 'home-full' || mode === 'home' || (mode === 'env' && envVar.length > 0)
  const acpArgs = Array.isArray(raw.acpArgs) ? raw.acpArgs.filter((item: any) => typeof item === 'string') : []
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
export function listAllExternalAgentSpecs(store: any): any[] {
  const specs = [...EXTERNAL_AGENT_SPECS]
  const seen = new Set<string>(specs.map(spec => spec.id))
  const providers = store?.providers !== null && typeof store?.providers === 'object' && !Array.isArray(store?.providers)
    ? store.providers
    : {}
  for (const [id, entry] of Object.entries(providers)) {
    if (!entry || typeof entry !== 'object' || (entry as any).custom !== true) continue
    const key = typeof id === 'string' ? id.trim() : ''
    if (!CUSTOM_AGENT_ID_PATTERN.test(key) || seen.has(key) || isReservedCustomAgentId(key) || isClaudeAgentContent(key)) continue
    if (isClaudeAgentContent((entry as any).name ?? '') || isClaudeAgentContent((entry as any).command ?? '') || isClaudeAgentContent((entry as any).acpArgs ?? [])) continue
    seen.add(key)
    specs.push(customSpecFromEntry(key, entry))
  }
  return specs
}

export function assertAllowedExternalAgent(providerId: any, store?: any): any {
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

export function usageRefForExternalAccount(providerId: any, accountId: any): string {
  const prefix = String(providerId).replace(/[^a-z0-9]+/gi, '_').toUpperCase()
  const suffix = String(accountId || 'system').replace(/[^a-z0-9]+/gi, '_').toUpperCase()
  return `${prefix}_AGENT_${suffix}`
}

export function routeKeyForExternalAccount(providerId: any, accountId: any, isActive: any): string {
  if (isActive) return providerId
  const slug = String(accountId || 'account').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'account'
  return slug.startsWith(`${providerId}-`) ? slug : `${providerId}-${slug}`
}

export function isSyncedExternalAccount(account: any): boolean {
  return Boolean(account) && (account.source === 'synced' || account.system === true || !account.home)
}

export function isAutoSyncedLabel(label: any, id: any): boolean {
  return !label || label === '本机登录' || label === '系统登录' || label === id
}

/** Environment overrides for one account. Host-synced accounts keep default host env. */
export function accountIsolationEnv(spec: any, account: any, platform = process.platform): Record<string, string> {
  if (!account || isSyncedExternalAccount(account)) return {}
  const home = account.home
  const iso = spec?.isolation
  if (!iso) return {}
  if (iso.mode === 'home-full') {
    const out: Record<string, string> = {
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
    const out: Record<string, string> = { [iso.envVar]: home, HOME: home, USERPROFILE: home }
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
    const out: Record<string, string> = { XDG_DATA_HOME: home }
    if (platform === 'win32' && iso.winEnvVar) out[iso.winEnvVar] = home
    return out
  }
  if (iso.mode === 'home') {
    const out: Record<string, string> = { HOME: home, USERPROFILE: home }
    // Junie is a JVM process: on Windows it resolves its profile from the
    // JVM `user.home` property (JAVA_TOOL_OPTIONS) rather than HOME/USERPROFILE.
    if (spec.id === 'junie' && typeof home === 'string' && !/["\r\n]/.test(home)) {
      out.JAVA_TOOL_OPTIONS = `-Duser.home=${home}`
    }
    // Droid falls back to the OS keyring when available, which is shared
    // across accounts and collides between isolated homes. Force file-based
    // storage inside each account's own `.factory` directory.
    if (spec.id === 'factory-droid') out.FACTORY_DISABLE_KEYRING = '1'
    return out
  }
  if (iso.mode === 'home-xdg-config') {
    return { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config') }
  }
  return {}
}

/** Build the shell login hint shown when an account needs interactive login. */
export function accountLoginHint(spec: any, account: any, platform = process.platform): string {
  const base = spec.loginCommandText || spec.id
  const isoEnv = accountIsolationEnv(spec, account, platform)
  const entries = Object.entries(isoEnv)
  if (entries.length === 0) return base
  if (platform === 'win32') {
    return `${entries.map(([k, v]) => `set "${k}=${v}"`).join(' && ')} && ${base}`
  }
  return `${entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')} ${base}`
}
