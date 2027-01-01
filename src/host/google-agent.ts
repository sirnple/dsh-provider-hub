/**
 * Antigravity Agent Provider. Our plugin owns its account list and calls
 * the official agy CLI directly. No third-party DSH bundle is enabled.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizedTokenUsage, usageAttempt, usageOutcome } from './usage-hooks.js'
import { USAGE_ENV, usageSpoolDir } from './usage-spool.js'
import { AGY_COMPACTION_ENV, antigravityCompactionValue } from './external-compaction.js'
import { findExecutableOnHost, getClientSourcePreference, resolveManagedClientLaunch } from './agent-clients.js'
import { checkAccountInUse, decrementInFlight, incrementInFlight } from './account-leases.js'
import { openSystemBrowser } from './browser-open.js'
import { removeDirIfEmpty } from './lib/core/fs-atomic.js'
import { resolveConfigEditor, findAcpAdapterEntry, createEditorContextTracker } from './lib/agents/acp-projection.js'
import { preserveAcpReasoningDefaults } from './lib/agents/external-acp.js'
import { GOOGLE_PROVIDER_ID, readUnifiedProviderEntry, writeUnifiedProviderEntry } from './lib/agents/agent-store.js'
import { LOGIN_JOB_TTL_MS, appendBoundedOutput, createLoginJobRegistry, extractUrlFromText, spawnLoginProcess, stripAnsi } from './lib/agents/login-runner.js'

export const GOOGLE_AGENT_PROVIDER = 'google-ai-plan'
export const GOOGLE_SYSTEM_USAGE_REF = 'GOOGLE_AI_PLAN_SYSTEM'
export { LOGIN_JOB_TTL_MS }
const AGY_ACP_PROXY = fileURLToPath(new URL('./agy-acp-proxy.js', import.meta.url))
// Our ACP adapter fork uses this to add `mcp(dsh/*)` to Antigravity's own
// permissions.allow before launch. Antigravity keeps DSH tools on that server.
const AGY_DSH_ALLOW_ENV = 'DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS'
const ROOT = () => join(homedir(), '.dsh-provider-google-accounts')
const loginJobs = createLoginJobRegistry({
  terminate: (job: any) => { job.cancelled = true; try { job.child?.kill() } catch {} },
  cleanup: (job: any) => {
    if (job.dir && !job.committed) {
      try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
      removeDirIfEmpty(ROOT())
    }
  },
})
const duplicateMessage = (display: any) => `账号「${display}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`
const duplicateGoogleAccount = (next: any, email: any) => {
  const emailKey = String(email || '').trim().toLowerCase()
  if (!emailKey) return undefined
  return next.accounts.find((account: any) => String(account.email || '').trim().toLowerCase() === emailKey)
}
const emptyStore = () => ({ version: 1, enabled: false, command: '', accounts: [], active: '', dismissedHostEmails: [], loadBalance: false })
const normalizeAccount = (account: any) => {
  if (!account || typeof account !== 'object' || typeof account.id !== 'string' || account.id.length === 0) return undefined
  const dir = typeof account.dir === 'string'
    ? account.dir.trim()
    : (typeof account.home === 'string' ? account.home.trim() : '')
  const source = account.source === 'synced' || account.source === 'isolated' ? account.source : dir ? 'isolated' : 'synced'
  return {
    id: account.id,
    dir,
    home: dir,
    source,
    email: typeof account.email === 'string' ? account.email : '',
    alias: typeof account.alias === 'string' ? account.alias : '',
    label: typeof account.label === 'string' ? account.label : '',
    usageRef: typeof account.usageRef === 'string' && account.usageRef.length > 0
      ? account.usageRef
      : source === 'synced' ? GOOGLE_SYSTEM_USAGE_REF : googleUsageRef(account.id),
  }
}
const normalizeStore = (value: any) => {
  if (!value || !Array.isArray(value.accounts)) return emptyStore()
  const accounts = value.accounts.map(normalizeAccount).filter(Boolean)
  const dismissedHostEmails = Array.isArray(value.dismissedHostEmails)
    ? [...new Set(value.dismissedHostEmails.filter((email: any) => typeof email === 'string' && email.trim()).map((email: any) => email.trim().toLowerCase()))]
    : []
  return {
    version: 1,
    enabled: value.enabled === true || accounts.length > 0,
    command: typeof value.command === 'string' ? value.command.trim() : '',
    accounts,
    active: typeof value.active === 'string' ? value.active : '',
    dismissedHostEmails,
    loadBalance: value.loadBalance === true,
  }
}
const load = (env: any = process.env) => {
  try {
    const entry = readUnifiedProviderEntry(GOOGLE_PROVIDER_ID, env)
    return entry ? normalizeStore(entry) : emptyStore()
  } catch {
    return emptyStore()
  }
}
const save = (s: any, env: any = process.env) => {
  const accounts = Array.isArray(s?.accounts) ? s.accounts.map(normalizeAccount).filter(Boolean) : []
  const dismissedHostEmails = Array.isArray(s?.dismissedHostEmails) ? s.dismissedHostEmails : []
  const enabled = s?.enabled === true || (s?.enabled !== false && accounts.length > 0)
  if (!enabled && accounts.length === 0 && dismissedHostEmails.length === 0) {
    writeUnifiedProviderEntry(GOOGLE_PROVIDER_ID, undefined, env)
    return
  }
  const rawActive = typeof s?.active === 'string' ? s.active : ''
  const active = accounts.some((a: any) => a.id === rawActive) ? rawActive : (accounts[0]?.id ?? '')
  writeUnifiedProviderEntry(GOOGLE_PROVIDER_ID, {
    enabled,
    command: typeof s?.command === 'string' ? s.command.trim() : '',
    active,
    accounts: accounts.map((a: any) => ({ ...a, system: false })),
    dismissedHost: false,
    dismissedHostEmails,
    loadBalance: s?.loadBalance === true,
  }, env)
}
let systemIdentity = { email: '', checkedAt: 0 }
let systemIdentityPending: any
const SYSTEM_IDENTITY_TTL_MS = 60_000

function rememberSystemIdentity(email: any) {
  systemIdentity = { email: email || systemIdentity.email, checkedAt: Date.now() }
}

export async function refreshGoogleSystemIdentity(command: any = resolveAgy()) {
  if (systemIdentity.email && Date.now() - systemIdentity.checkedAt < SYSTEM_IDENTITY_TTL_MS) return systemIdentity.email
  if (systemIdentityPending) return systemIdentityPending
  systemIdentityPending = status(command, null).then((result: any) => {
    if (result.email) rememberSystemIdentity(result.email)
    return systemIdentity.email
  }).catch(() => systemIdentity.email).finally(() => { systemIdentityPending = undefined })
  return systemIdentityPending
}

/**
 * Mirror the host's own signed-in `agy` account into the plugin-managed store.
 * The host login remains untouched; removing the mirrored entry only records
 * its email as dismissed so later refreshes do not re-add it.
 */
export async function syncHostGoogleAccount(command: any, store: any, { force = false }: any = {}) {
  const host = await status(command, null)
  if (host.ready === true) {
    const hostEmail = host.email || ''
    const key = (hostEmail || '__host__').toLowerCase()
    rememberSystemIdentity(hostEmail)
    const existing = store.accounts.find((a: any) => a.source === 'synced' || !a.dir)
    if (existing !== undefined) {
      let changed = false
      const oldEmail = existing.email || ''
      if (hostEmail && existing.email !== hostEmail) {
        existing.email = hostEmail
        changed = true
      }
      const oldLabel = existing.label || ''
      if (!oldLabel || oldLabel === oldEmail || oldLabel === existing.id) {
        const nextLabel = hostEmail
        if (existing.label !== nextLabel) {
          existing.label = nextLabel
          changed = true
        }
      }
      if (existing.source !== 'synced') { existing.source = 'synced'; changed = true }
      if (existing.source === 'synced' && existing.usageRef !== GOOGLE_SYSTEM_USAGE_REF) {
        existing.usageRef = GOOGLE_SYSTEM_USAGE_REF
        changed = true
      }
      if (!store.active || store.active === 'system') {
        store.active = existing.id
        changed = true
      }
      if (changed) save(store)
      return { hostSyncAvailable: false, hostEmail, hostReady: true, synced: true, accountId: existing.id }
    }
    let dismissed = store.dismissedHostEmails.includes(key)
    if (force === true && dismissed) {
      store.dismissedHostEmails = store.dismissedHostEmails.filter((email: any) => email !== key)
      dismissed = false
    }
    if (dismissed) return { hostSyncAvailable: true, hostEmail, hostReady: true, synced: false }
    let id = 'google-host'
    if (store.accounts.some((a: any) => a.id === id)) {
      let suffix = 2
      while (store.accounts.some((a: any) => a.id === `google-host-${suffix}`)) suffix += 1
      id = `google-host-${suffix}`
    }
    store.accounts.push({
      id,
      dir: '',
      source: 'synced',
      email: hostEmail,
      alias: '',
      label: hostEmail || '本机 agy 账号',
      usageRef: GOOGLE_SYSTEM_USAGE_REF,
    })
    if (!store.active || store.active === 'system') store.active = id
    save(store)
    return { hostSyncAvailable: false, hostEmail, hostReady: true, synced: true, accountId: id }
  }
  let changed = false
  if (store.active === 'system') {
    store.active = store.accounts[0]?.id ?? ''
    changed = true
  }
  if (changed) save(store)
  return { hostSyncAvailable: false, hostEmail: '', hostReady: false, synced: false }
}

export function resolveAgy(configured: any = '', env: any = process.env) {
  const win = process.platform === 'win32'
  const systemCandidates = [
    win ? (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : '') : '',
    win ? join(homedir(), '.local', 'bin', 'agy.exe') : join(homedir(), '.local', 'bin', 'agy'),
  ]
  const systemPath = systemCandidates.find((p: any) => p && existsSync(p))
  const explicit = typeof configured === 'string' ? configured.trim() : ''
  const managed = resolveManagedClientLaunch('google-ai-plan', { env })
  if (managed.installed !== true) {
    // No managed client: keep the historical explicit -> official install locations -> "agy" (PATH) order.
    const legacy = [configured, ...systemCandidates].find((p: any) => p && existsSync(p))
    return legacy || 'agy'
  }
  if (explicit.length > 0) return explicit
  const managedPath = managed.command || managed.directCommand
  const preference = getClientSourcePreference('google-ai-plan', { env })
  if (preference === 'system') {
    const pathBinary = systemPath ?? findExecutableOnHost(['agy'], env, process.platform)
    return pathBinary ?? managedPath ?? 'agy'
  }
  return managedPath || systemPath || 'agy'
}
function isolatedEnv(account: any) {
  if (!account || !account.dir) return process.env
  return { ...process.env, HOME: account.dir, USERPROFILE: account.dir, ANTIGRAVITY_GEMINI_DIR: join(account.dir, '.gemini'), ANTIGRAVITY_APP_DATA_DIR: join(account.dir, '.app'), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
}
function run(command: any, args: any, { env = process.env, cwd, input, timeoutMs = 20000 }: any = {}): Promise<any> {
  return new Promise((resolve: any) => {
    let stdout = '', stderr = '', settled = false
    let child: any
    try {
      child = spawn(command, args, { cwd, env, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    } catch (error: any) {
      resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    if (input !== undefined) { child.stdin!.on('error', () => {}); child.stdin!.end(input) }
    child.stdout?.on('data', (b: any) => { stdout += String(b) })
    child.stderr?.on('data', (b: any) => { stderr += String(b) })
    const timer = setTimeout(() => { try { child.kill() } catch {} }, timeoutMs)
    child.on('error', (e: any) => { clearTimeout(timer); if (!settled) { settled = true; resolve({ code: -1, stdout, stderr: `${stderr}\n${e.message}` }) } })
    child.on('close', (code: any) => { clearTimeout(timer); if (!settled) { settled = true; resolve({ code: code ?? -1, stdout, stderr }) } })
  })
}
async function status(command: any, account: any) {
  const r = await run(command, ['login', '--status'], { env: isolatedEnv(account), timeoutMs: 12000 })
  const m = /Signed in as\s+([^\s()]+@[^\s()]+)/i.exec(`${r.stdout}\n${r.stderr}`)
  if (r.code === 0) return { ready: true, email: m?.[1] }
  const detail = `${r.stderr || r.stdout || ''}`.trim().replace(/\s+/g, ' ').slice(0, 240)
  return { ready: false, email: m?.[1], error: detail || `agy login --status exit ${r.code}` }
}
export async function listGoogleAccounts(command: any) {
  const store = load()
  const effectiveCommand = resolveAgy(store.command || command)
  const sync = store.enabled === true
    ? await syncHostGoogleAccount(effectiveCommand, store)
    : { hostSyncAvailable: false, hostEmail: '', hostReady: false, synced: false }
  if (store.accounts.length > 0 && !store.accounts.some((a: any) => a.id === store.active)) {
    store.active = store.accounts[0].id
    save(store)
  }
  let saveNeeded = false
  const rows = store.accounts.map((a: any) => {
    const usageCheck = checkAccountInUse({ providerId: GOOGLE_AGENT_PROVIDER, accountId: a.id })
    return {
      account: a,
      id: a.id,
      label: a.alias || a.email || a.label || a.id,
      rawLabel: a.alias || a.email || a.label || a.id,
      alias: a.alias || '',
      email: a.email || '',
      source: a.dir ? 'isolated' : 'synced',
      system: false,
      home: a.dir || '',
      active: store.active === a.id,
      ready: false,
      authPresent: false,
      route: store.active === a.id ? `acp-${GOOGLE_AGENT_PROVIDER}` : '',
      usageRef: a.usageRef || googleUsageRef(a.id),
      inUse: usageCheck.inUse,
      inUseCount: usageCheck.count,
    }
  })
  await Promise.all(rows.map(async (row: any) => {
    const account = row.account
    if (!account.dir) {
      row.ready = Boolean(sync.hostReady)
      row.authPresent = row.ready
      return
    }
    const result = await status(effectiveCommand, account)
    row.ready = Boolean(result.ready)
    row.authPresent = row.ready
    if (result.email) {
      const oldEmail = account.email || ''
      const emailChanged = account.email !== result.email
      row.email = result.email
      if (emailChanged) {
        account.email = result.email
        if (!account.label || account.label === oldEmail || account.label === account.id) account.label = result.email
        saveNeeded = true
      }
      const label = account.alias || account.email || account.label || account.id
      row.label = label
      row.rawLabel = label
    }
  }))
  if (saveNeeded) save(store)
  return {
    enabled: store.enabled === true,
    command: store.command || '',
    accounts: rows.map(({ account: _account, ...row }: any) => row),
    active: store.active || '',
    loadBalance: store.loadBalance === true,
    hostSyncAvailable: Boolean(sync.hostSyncAvailable),
    hostEmail: sync.hostEmail || '',
  }
}

function resolveGoogleLaunchInfo(configuredCommand = '', env: any = process.env): { command: string; source: string; cliPresent: boolean } {
  const custom = typeof configuredCommand === 'string' ? configuredCommand.trim() : ''
  if (custom.length > 0) {
    const cliPresent = isAbsolute(custom)
      ? statSync(custom, { throwIfNoEntry: false })?.isFile() === true
      : findExecutableOnHost([custom], env, process.platform) !== undefined
    return { command: custom, source: 'custom', cliPresent }
  }
  const managed = resolveManagedClientLaunch(GOOGLE_AGENT_PROVIDER, { env })
  const preference = getClientSourcePreference(GOOGLE_AGENT_PROVIDER, { env })
  const win = process.platform === 'win32'
  const systemCandidates = [
    win ? (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : '') : '',
    win ? join(homedir(), '.local', 'bin', 'agy.exe') : join(homedir(), '.local', 'bin', 'agy'),
  ]
  const systemPath = systemCandidates.find((p: any) => p && existsSync(p)) ?? findExecutableOnHost(['agy'], env, process.platform)
  const managedPath = managed.installed === true ? (managed.command || managed.directCommand) : undefined
  if (preference === 'system') {
    if (systemPath) return { command: systemPath, source: 'binary', cliPresent: true }
    if (managedPath) return { command: managedPath, source: 'managed', cliPresent: true }
  } else {
    if (managedPath) return { command: managedPath, source: 'managed', cliPresent: true }
    if (systemPath) return { command: systemPath, source: 'binary', cliPresent: true }
  }
  return { command: win ? 'agy.exe' : 'agy', source: 'missing', cliPresent: false }
}

/** Unified provider snapshot for `/api/provider-external-agents` (Antigravity). */
export async function snapshotGoogleAgentProvider(configuredCommand = '', env: any = process.env): Promise<any> {
  const store = load(env)
  const launch = resolveGoogleLaunchInfo(store.command || configuredCommand, env)
  const listed = store.enabled === true
    ? await listGoogleAccounts(store.command || configuredCommand)
    : { accounts: [], active: '', loadBalance: false, hostSyncAvailable: false }
  return {
    id: GOOGLE_AGENT_PROVIDER,
    name: 'Antigravity',
    catalogId: 'antigravity-acp',
    runtime: 'antigravity',
    summary: 'Google Antigravity 官方 CLI（支持多账号隔离、官方配额查询与原生 ACP）。',
    enabled: store.enabled === true,
    loadBalance: store.loadBalance === true,
    command: store.command || '',
    resolvedCommand: launch.command,
    launchSource: launch.source,
    cliPresent: launch.cliPresent,
    loginCliPresent: launch.cliPresent,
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
    hostSyncAvailable: listed.hostSyncAvailable === true,
    accounts: listed.accounts,
  }
}

export function hasActiveGoogleLoginJob(): boolean {
  return loginJobs.jobs.size > 0
}

export function cancelGoogleLoginJobs(): void {
  loginJobs.disposeAll()
}

/** Stable ledger reference for one managed Google account (never a credential). */
export function googleUsageRef(id: any) {
  return id === 'system' || id === 'google-host' ? GOOGLE_SYSTEM_USAGE_REF : `GOOGLE_AI_PLAN_${id.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}`
}

/** Account rows for the session panel's usage surface. */
export function listGoogleUsageAccounts() {
  const store = load()
  if (store.enabled !== true) return []
  const active = store.active || ''
  return store.accounts.map((a: any) => ({
    id: a.id, ref: a.usageRef || googleUsageRef(a.id), label: a.alias || a.email || a.label || a.id, active: active === a.id, system: false,
  }))
}

/** Ledger reference of the account selected when a call starts. */
export function activeGoogleUsageRef() {
  const store = load()
  const account = store.accounts.find((a: any) => a.id === store.active)
  return account ? (account.usageRef || googleUsageRef(account.id)) : GOOGLE_SYSTEM_USAGE_REF
}

/**
 * Official `agy usage --json` quota: each group's buckets report remaining
 * fractions. The usage page draws consumed percentages, so subtract from one.
 */
export async function queryGoogleUsage(command: any = resolveAgy(), ref: any) {
  const store = load()
  const account = ref === undefined
    ? undefined
    : store.accounts.find((a: any) => (a.usageRef || googleUsageRef(a.id)) === ref)
  const result = await run(command, ['usage', '--json'], { env: isolatedEnv(account), timeoutMs: 30000 })
  if (result.code !== 0) throw new Error(`agy usage exit ${result.code}: ${(result.stderr || result.stdout).trim().slice(0, 180)}`)
  let parsed
  try { parsed = JSON.parse(result.stdout.trim()) } catch { throw new Error('agy usage returned invalid JSON') }
  if (parsed?.status !== 'SUCCESS') throw new Error(`agy usage status ${parsed?.status ?? 'missing'}: ${String(parsed?.error ?? '').slice(0, 160)}`)
  const groups = Array.isArray(parsed?.command?.data?.groups) ? parsed.command.data.groups : []
  const meters = []
  for (const [groupIndex, group] of groups.entries()) {
    if (!group || typeof group !== 'object' || !Array.isArray(group.buckets)) continue
    const family = /gemini/i.test(String(group.name ?? '')) ? 'gemini' : /claude|gpt/i.test(String(group.name ?? '')) ? 'thirdparty' : `group${groupIndex}`
    for (const bucket of group.buckets) {
      if (!bucket || typeof bucket !== 'object') continue
      const remaining = Number(bucket.remaining_fraction)
      if (!Number.isFinite(remaining)) continue
      const period = bucket.window === '5h' ? 'fiveHour' : bucket.window === 'weekly' ? 'weekly' : bucket.window === 'monthly' ? 'monthly' : ''
      if (period === '') continue
      const meter: any = {
        id: `google:${family}:${period}`,
        label: `${String(group.name ?? 'Antigravity').slice(0, 60)} · ${String(bucket.name ?? period).replace(/\s+Remaining$/i, '').slice(0, 60)}`,
        percent: Math.round(Math.max(0, Math.min(1, 1 - remaining)) * 10000) / 100,
        status: 'ok',
      }
      if (typeof bucket.reset_time === 'string' && bucket.reset_time.length > 0) meter.resetsAt = bucket.reset_time
      meters.push(meter)
    }
  }
  if (meters.length === 0) throw new Error('agy usage response contained no quota buckets')
  return { fields: [], meters }
}

/** Project the active Antigravity account into the ACP adapter's model-menu profiles. */
export async function projectGoogleAcp(ctx: any, command: any = resolveAgy(), compaction?: any) {
  const editor = resolveConfigEditor(ctx)
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return false
  const entry = findAcpAdapterEntry(editor)
  if (!entry) return false
  const store = load()
  const effectiveCommand = store.command ? store.command : command
  if (store.enabled === true && store.accounts.length === 0) await syncHostGoogleAccount(effectiveCommand, store)
  const account = store.enabled === true
    ? (store.accounts.find((a: any) => a.id === store.active) ?? store.accounts[0])
    : undefined
  if (!account) {
    await editor.edit(entry, (current: any) => {
      const agents = { ...(current?.agents ?? {}) }
      if (!Object.hasOwn(agents, GOOGLE_AGENT_PROVIDER)) return current
      delete agents[GOOGLE_AGENT_PROVIDER]
      return { ...current, agents }
    })
    return true
  }
  const label = account.alias || account.email || account.label || account.id
  const isolated = Boolean(account.dir)
  const env = {
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    [AGY_COMPACTION_ENV]: antigravityCompactionValue(compaction),
    [USAGE_ENV.provider]: GOOGLE_AGENT_PROVIDER,
    [USAGE_ENV.ref]: account.usageRef || googleUsageRef(account.id),
    [USAGE_ENV.spool]: usageSpoolDir(),
    [AGY_DSH_ALLOW_ENV]: '1',
    ...(isolated ? {
      HOME: account.dir, USERPROFILE: account.dir,
      ANTIGRAVITY_GEMINI_DIR: join(account.dir, '.gemini'),
      ANTIGRAVITY_APP_DATA_DIR: join(account.dir, '.app'),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    } : {}),
  }
  const agyArgs = ['acp', '--disable-telemetry', '--include-default-customizations=false', ...(isolated ? ['--gemini-dir', join(account.dir, '.gemini'), '--app-data-dir', 'antigravity-cli'] : [])]
  const profile = {
    // Explicit runtime activates the ACP adapter's Antigravity wire handling:
    // it recognizes agy's outer `call_mcp_tool` envelope as the actual DSH tool.
    catalogId: 'antigravity-acp',
    runtime: 'antigravity',
    name: `Antigravity · ${label}`,
    command: process.execPath,
    args: [AGY_ACP_PROXY, effectiveCommand, ...agyArgs],
    env,
    loginHint: isolated ? `agy acp --login（隔离目录 ${account.dir}）` : 'agy login',
  }
  await editor.edit(entry, (current: any) => {
    const agents = { ...(current?.agents ?? {}) }
    const nextProfile = preserveAcpReasoningDefaults(profile, agents[GOOGLE_AGENT_PROVIDER])
    if (JSON.stringify(agents[GOOGLE_AGENT_PROVIDER]) === JSON.stringify(nextProfile)) return current
    agents[GOOGLE_AGENT_PROVIDER] = nextProfile
    return { ...current, agents }
  })
  return true
}

export class GoogleAiPlanProvider {
  name = GOOGLE_AGENT_PROVIDER
  capabilities = Object.freeze({ agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false })
  inheritsParentContext = false
  settings: any
  constructor(settings: any) { this.settings = settings }
  async start(request: any) {
    const settings = this.settings; const command = resolveAgy(settings.command)
    const prompt = typeof request?.prompt === 'string' ? request.prompt : Array.isArray(request?.prompt) ? request.prompt.map((x: any) => x?.text ?? '').join('\n') : JSON.stringify(request?.prompt ?? '')
    const cwd = request?.parent?.session?.header?.cwd || process.cwd()
    const store = load(); const account = store.accounts.find((a: any) => a.id === store.active) ?? store.accounts[0]
    const ledgerRef = account ? (account.usageRef || googleUsageRef(account.id)) : activeGoogleUsageRef()
    if (account?.id) incrementInFlight(GOOGLE_AGENT_PROVIDER, account.id)
    usageAttempt(GOOGLE_AGENT_PROVIDER, ledgerRef, settings.model || undefined)
    const args = ['--print', prompt, '--output-format', 'json', '--dangerously-skip-permissions', ...(settings.model ? ['--model', settings.model] : [])]
    let child: any; let cancelled = false; let timedOut = false
    let timer: any
    const result = new Promise((resolve: any) => {
      let reported = false
      const finish = (outcome: any, usage?: any, model: any = settings.model || undefined) => {
        if (reported) return
        reported = true
        if (account?.id) decrementInFlight(GOOGLE_AGENT_PROVIDER, account.id)
        const failed = outcome.stopReason === 'error'
        const resolvedModel = model || settings.model || undefined
        usageOutcome(GOOGLE_AGENT_PROVIDER, ledgerRef, {
          usage: normalizedTokenUsage(usage),
          ...(resolvedModel ? { model: resolvedModel } : {}),
          failure: failed && !cancelled ? { code: timedOut ? 'TIMEOUT' : /429|RESOURCE_EXHAUSTED|quota/i.test(outcome.diagnostic ?? '') ? 'QUOTA' : 'PROVIDER_ERROR', message: String(outcome.diagnostic ?? '').slice(0, 200) } : null,
          completed: outcome.stopReason === 'completed',
        })
        resolve(outcome)
      }
      try { child = spawn(command, args, { cwd, env: isolatedEnv(account), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (error: any) { finish({ output: [], stopReason: 'error', diagnostic: String(error?.message ?? error) }); return }
      let out = '', err = ''
      timer = setTimeout(() => { timedOut = true; try { child.kill() } catch {} }, settings.timeoutMs || 120000)
      timer.unref?.()
      child.stdout?.on('data', (b: any) => { out += String(b) }); child.stderr?.on('data', (b: any) => { err += String(b) })
      child.on('error', (e: any) => finish({ output: [], stopReason: 'error', diagnostic: String(e.message) }))
      child.on('close', (code: any) => {
        if (timer !== undefined) clearTimeout(timer)
        let parsed; try { parsed = JSON.parse(out.trim()) } catch {}
        const text = typeof parsed?.response === 'string' ? parsed.response.trim() : out.trim()
        const ok = code === 0 && parsed?.status === 'SUCCESS'
        finish({ output: text ? [{ type: 'text', text }] : [], stopReason: timedOut ? 'error' : cancelled ? 'aborted' : ok ? 'completed' : 'error', ...(ok ? {} : { diagnostic: (timedOut ? `agy 超过 timeoutMs=${settings.timeoutMs || 120000} 未结束，已终止` : parsed?.error || err || `agy exit ${code}`).slice(0, 2000) }) }, parsed?.usage, parsed?.model || settings.model || undefined)
      })
    })
    return { id: `google-${randomUUID()}`, result, dispose: async () => { cancelled = true; try { child?.kill() } catch {} } }
  }
}

let registeredGoogleCommand = ''

export async function executeGoogleAccountAction(
  input: any,
  { editorCtx, configuredCommand = registeredGoogleCommand }: { editorCtx: any; configuredCommand?: string } = { editorCtx: undefined },
): Promise<{ status: number; body: any }> {
  const store = load()
  const command = resolveAgy(store.command || configuredCommand)
  const accountId = String(input?.accountId ?? input?.id ?? '')
  const action = input?.action
  try {
    if (action === 'enable') {
      store.enabled = true
      if (typeof input.command === 'string') store.command = input.command.trim()
      save(store)
      const effectiveCmd = resolveAgy(store.command || configuredCommand)
      await syncHostGoogleAccount(effectiveCmd, store)
      await projectGoogleAcp(editorCtx, effectiveCmd)
      return { status: 200, body: { ok: true, ...(await listGoogleAccounts(effectiveCmd)) } }
    }
    if (action === 'set-command') {
      store.enabled = true
      store.command = typeof input.command === 'string' ? input.command.trim() : ''
      save(store)
      const effectiveCmd = resolveAgy(store.command || configuredCommand)
      await projectGoogleAcp(editorCtx, effectiveCmd)
      return { status: 200, body: { ok: true, ...(await listGoogleAccounts(effectiveCmd)) } }
    }
    if (action === 'remove-provider' || action === 'disable') {
      const check = checkAccountInUse({ providerId: GOOGLE_AGENT_PROVIDER, accountId: '' })
      if (check.inUse) {
        return {
          status: 409,
          body: {
            ok: false,
            code: 'ACCOUNT_IN_USE',
            inUse: true,
            count: check.count,
            error: `Antigravity 当前有活跃会话正在使用中（${check.count} 个运行中进程/请求），请先关闭相关会话后再移除提供商。`,
          },
        }
      }
      if (loginJobs.jobs.size > 0 && input.force !== true) {
        return {
          status: 409,
          body: {
            ok: false,
            code: 'LOGIN_IN_PROGRESS',
            loginInProgress: true,
            error: 'Antigravity 当前有登录流程正在进行中，确认移除将取消登录并删除该提供商。',
          },
        }
      }
      if (loginJobs.jobs.size > 0) loginJobs.disposeAll()
      for (const account of store.accounts) {
        if (account.dir) {
          try { rmSync(account.dir, { recursive: true, force: true }) } catch {}
        }
      }
      removeDirIfEmpty(ROOT())
      save(emptyStore())
      await projectGoogleAcp(editorCtx, command)
      return { status: 200, body: { ok: true, ...(await listGoogleAccounts(command)) } }
    }
    if (action === 'login-start' || action === 'login-flow-start') {
      loginJobs.disposeAll()
      const id = `google-${Date.now().toString(36)}`
      const dir = join(ROOT(), id)
      mkdirSync(join(dir, '.gemini'), { recursive: true })
      mkdirSync(join(dir, '.app'), { recursive: true })
      const browserMode = input.mode === 'browser' || (action === 'login-flow-start' && input.mode !== 'manual')
      // Browser login runs the official interactive `agy login` so agy opens
      // the system default browser itself and listens on its localhost OAuth
      // callback. Only automated tests (DSH_PROVIDER_HUB_NO_BROWSER=1) use the
      // non-interactive URL prompt to avoid opening a real browser window.
      const interactiveBrowser = browserMode && process.env.DSH_PROVIDER_HUB_NO_BROWSER !== '1'
      const loginArgs = interactiveBrowser ? ['login'] : ['login', '--no-browser']
      const cleanupDir = () => {
        try { rmSync(dir, { recursive: true, force: true }) } catch {}
        removeDirIfEmpty(ROOT())
      }
      let child: any
      try {
        child = spawnLoginProcess(command, loginArgs, {
          env: isolatedEnv({ dir }),
          windowsHide: true,
          stdio: [interactiveBrowser ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        }, cleanupDir)
      } catch (error: any) {
        const message = String(error?.message ?? error)
        return {
          status: 200,
          body: { ok: false, error: message, auth: { phase: 'failed', mode: browserMode ? 'browser' : 'manual', message } },
        }
      }
      const job: any = {
        id, dir, child, output: '',
        mode: browserMode ? 'browser' : 'manual',
        alias: String(input.alias ?? input.label ?? '').trim(),
        url: '',
        browserOpened: interactiveBrowser,
        code: null,
        committed: false,
        cancelled: false,
        finalizing: null,
      }
      loginJobs.set(id, job, { ttlMs: LOGIN_JOB_TTL_MS })
      child.stdin?.on('error', () => {})
      const collect = (b: any) => {
        const raw = stripAnsi(job.output + String(b))
        if (!job.url) {
          const found = extractUrlFromText(raw)
          if (found && /accounts\.google\.com/i.test(found)) {
            job.url = job.url || found
            if (job.mode === 'browser') job.browserOpened = interactiveBrowser
          }
        }
        job.output = appendBoundedOutput(job.output, b, 8000)
      }
      child.stdout!.on('data', collect); child.stderr!.on('data', collect)
      child.on('error', (e: any) => { job.output = `${job.output}\n${e.message}`.slice(-8000); job.code = -1 })
      job.exit = new Promise((resolve: any) => child.on('close', (code: any) => { job.code = code ?? -1; resolve(job.code) }))
      if (browserMode) {
        for (let n = 0; n < 8 && job.code === null && !job.url; n += 1) await new Promise((r: any) => setTimeout(r, 100))
        if (job.code !== null && job.code !== 0) {
          loginJobs.remove(id)
          cleanupDir()
          const error = `agy 登录启动失败（exit ${job.code}）${job.output.trim() ? `：${job.output.trim().slice(-400)}` : ''}`
          return { status: 200, body: { ok: false, error, auth: { phase: 'failed', mode: 'browser', message: error } } }
        }
        return {
          status: 200,
          body: {
            ok: true,
            auth: {
              phase: 'waiting',
              mode: 'browser',
              url: job.url,
              browserOpened: job.browserOpened,
              message: '已在浏览器中打开 Google 登录页，完成授权后将自动添加账号。',
            },
          },
        }
      }
      for (let n = 0; n < 20 && !job.url && job.code === null; n += 1) await new Promise((r: any) => setTimeout(r, 150))
      const url = job.url || /https:\/\/accounts\.google\.com[^\s"'<>]+/.exec(job.output)?.[0]
      const browserOpened = url ? openSystemBrowser(url) : false
      job.browserOpened = browserOpened
      if (!url) {
        loginJobs.remove(id)
        try { job.child.kill() } catch {}
        cleanupDir()
      }
      return {
        status: 200,
        body: {
          ok: Boolean(url),
          auth: {
            phase: url ? 'waiting' : 'failed',
            mode: 'manual',
            url,
            browserOpened,
            message: url ? '已在浏览器中打开 Google 授权页，完成后请粘贴授权码。' : job.output.slice(-500),
          },
        },
      }
    }
    if (action === 'login-status' || action === 'login-flow-status') {
      const job = [...loginJobs.values()].at(-1)
      if (!job) return { status: 200, body: { ok: true, auth: { phase: 'idle' } } }
      if (job.code === null) {
        return {
          status: 200,
          body: {
            ok: true,
            auth: {
              phase: 'waiting',
              mode: job.mode,
              url: job.url,
              browserOpened: job.browserOpened,
              message: job.mode === 'browser' && job.browserOpened
                ? '已在浏览器中打开 Google 登录页，完成授权后将自动添加账号。'
                : '等待 Google 授权完成…',
            },
          },
        }
      }
      if (job.code !== 0) {
        loginJobs.remove(job.id)
        const error = `agy 登录未完成（exit ${job.code}）${job.output.trim() ? `：${job.output.trim().slice(-400)}` : ''}`
        return { status: 200, body: { ok: false, error, auth: { phase: 'failed', mode: job.mode, message: error } } }
      }
      if (!job.finalizing) {
        job.finalizing = (async () => {
          loginJobs.remove(job.id, { terminate: false, cleanup: false })
          if (job.cancelled) {
            try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
            removeDirIfEmpty(ROOT())
            throw new Error('登录已取消。')
          }
          const s = await status(command, { dir: job.dir })
          if (job.cancelled) {
            try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
            removeDirIfEmpty(ROOT())
            throw new Error('登录已取消。')
          }
          if (!s.ready) {
            rmSync(job.dir, { recursive: true, force: true })
            removeDirIfEmpty(ROOT())
            throw new Error('登录后状态检查未通过')
          }
          const next = load()
          const existing = duplicateGoogleAccount(next, s.email)
          if (existing) {
            rmSync(job.dir, { recursive: true, force: true })
            removeDirIfEmpty(ROOT())
            const message = duplicateMessage(existing.alias || existing.email || existing.id)
            const error: any = new Error(message)
            error.duplicate = true
            error.code = 'ACCOUNT_ALREADY_EXISTS'
            error.existingAccount = { id: existing.id, label: existing.alias || existing.email || existing.id, email: existing.email || '' }
            error.auth = { phase: 'duplicate', duplicate: true, mode: job.mode, message }
            throw error
          }
          const hadActive = next.accounts.some((a: any) => a.id === next.active)
          const entry = {
            id: job.id,
            dir: job.dir,
            home: job.dir,
            source: 'isolated',
            email: s.email || '',
            alias: job.alias || '',
            label: s.email || job.id,
            usageRef: googleUsageRef(job.id),
          }
          next.enabled = true
          next.accounts.push(entry)
          if (!next.active || next.active === 'system' || !hadActive) next.active = entry.id
          save(next)
          job.committed = true
          await projectGoogleAcp(editorCtx, command)
          return entry
        })()
      }
      try {
        const entry = await job.finalizing
        return {
          status: 200,
          body: {
            ok: true,
            authenticated: true,
            auth: { phase: 'authenticated', message: `已完成登录并添加账号「${entry.alias || entry.email || entry.id}」。` },
            ...(await listGoogleAccounts(command)),
          },
        }
      } catch (error: any) {
        loginJobs.remove(job.id)
        const message = String(error?.message ?? error)
        if (error?.duplicate === true || error?.code === 'ACCOUNT_ALREADY_EXISTS') {
          return {
            status: 200,
            body: {
              ok: false,
              duplicate: true,
              code: 'ACCOUNT_ALREADY_EXISTS',
              existingAccount: error.existingAccount,
              error: message,
              auth: { phase: 'duplicate', duplicate: true, mode: job.mode, message },
              ...(await listGoogleAccounts(command)),
            },
          }
        }
        if (!job.committed && job.dir) {
          try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
          removeDirIfEmpty(ROOT())
        }
        return { status: 200, body: { ok: false, error: message, auth: { phase: 'failed', mode: job.mode, message } } }
      }
    }
    if (action === 'login-submit' || action === 'login-flow-submit') {
      const job = [...loginJobs.values()].at(-1); if (!job) return { status: 400, body: { ok: false, error: '没有等待中的登录' } }
      const code = String(input.code || '').trim(); if (!code || /[\r\n]/.test(code)) return { status: 400, body: { ok: false, error: '请输入有效授权码' } }
      job.child.stdin.write(`${code}\n`); const codeExit = await Promise.race([job.exit, new Promise((r: any) => setTimeout(() => r(-1), 25000))])
      // The child has exited, so detach the job from the registry before
      // any await: a concurrent login-cancel or TTL expiry must not delete
      // the directory while status / save is using it.
      loginJobs.remove(job.id, { terminate: false, cleanup: false })
      const discardJobDir = () => {
        if (job.committed) return
        try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
        removeDirIfEmpty(ROOT())
      }
      try {
        if (codeExit === -1) { try { job.child.kill() } catch {} }
        if (job.cancelled) { discardJobDir(); return { status: 200, body: { ok: false, error: '登录已取消。', auth: { phase: 'cancelled', message: '登录已取消。' } } } }
        if (codeExit !== 0) { discardJobDir(); const error = `agy 登录退出码 ${codeExit}${job.output.trim() ? `：${job.output.trim().slice(-500)}` : ''}`; return { status: 200, body: { ok: false, error, auth: { phase: 'failed', message: error } } } }
        const s = await status(command, { dir: job.dir }); if (!s.ready) { discardJobDir(); return { status: 200, body: { ok: false, error: '登录后状态检查未通过', auth: { phase: 'failed', message: '登录后状态检查未通过' } } } }
        if (job.cancelled) { discardJobDir(); return { status: 200, body: { ok: false, error: '登录已取消。', auth: { phase: 'cancelled', message: '登录已取消。' } } } }
        const next = load()
        const existing = duplicateGoogleAccount(next, s.email)
        if (existing) {
          discardJobDir()
          const message = duplicateMessage(existing.alias || existing.email || existing.id)
          return {
            status: 200,
            body: {
              ok: false,
              duplicate: true,
              code: 'ACCOUNT_ALREADY_EXISTS',
              existingAccount: { id: existing.id, label: existing.alias || existing.email || existing.id, email: existing.email || '' },
              error: message,
              auth: { phase: 'duplicate', duplicate: true, mode: job.mode, message },
              ...(await listGoogleAccounts(command)),
            },
          }
        }
        const hadActive = next.accounts.some((a: any) => a.id === next.active)
        const entry = {
          id: job.id,
          dir: job.dir,
          home: job.dir,
          source: 'isolated',
          email: s.email || '',
          alias: String(input.alias ?? input.label ?? '').trim(),
          label: s.email || job.id,
          usageRef: googleUsageRef(job.id),
        }
        next.enabled = true
        next.accounts.push(entry)
        if (!next.active || next.active === 'system' || !hadActive) next.active = entry.id
        save(next)
        job.committed = true
        await projectGoogleAcp(editorCtx, command)
        return { status: 200, body: { ok: true, authenticated: true, ...(await listGoogleAccounts(command)) } }
      } catch (error: any) {
        discardJobDir()
        return { status: 500, body: { ok: false, error: String(error?.message ?? error) } }
      }
    }
    if (action === 'login-cancel' || action === 'login-flow-cancel') {
      const job = [...loginJobs.values()].at(-1)
      if (job) {
        loginJobs.remove(job.id)
        try { job.child.kill() } catch {}
      }
      return { status: 200, body: { ok: true, auth: { phase: 'idle' }, ...(await listGoogleAccounts(command)) } }
    }
    if (action === 'load-balance' || action === 'set-load-balance') {
      store.loadBalance = input.enabled === true
      save(store)
      return { status: 200, body: { ok: true, ...(await listGoogleAccounts(command)) } }
    }
    if (action === 'activate') {
      const target = store.accounts.find((a: any) => a.id === accountId)
      if (!target) return { status: 404, body: { ok: false, error: '账号不存在' } }
      store.active = target.id
      save(store)
      await projectGoogleAcp(editorCtx, command)
      return { status: 200, body: { ok: true, ...(await listGoogleAccounts(command)) } }
    }
    if (action === 'rename') {
      const target = store.accounts.find((a: any) => a.id === accountId)
      if (!target) return { status: 404, body: { ok: false, error: '账号不存在' } }
      const label = String(input.label ?? '').trim()
      if (!label || label.length > 80) return { status: 400, body: { ok: false, error: '备注名需为 1-80 个字符' } }
      target.alias = label
      save(store)
      await projectGoogleAcp(editorCtx, command)
      return { status: 200, body: { ok: true, ...(await listGoogleAccounts(command)) } }
    }
    if (action === 'test') {
      const target = store.accounts.find((a: any) => a.id === accountId)
      if (!target) return { status: 404, body: { ok: false, error: '账号不存在' } }
      const started = Date.now()
      let result
      try {
        result = await status(command, target)
      } catch (error: any) {
        result = { ready: false, error: String(error?.message ?? error) }
      }
      const elapsedMs = Date.now() - started
      if (result.ready) {
        const listed = await listGoogleAccounts(command)
        return {
          status: 200,
          body: {
            ...listed,
            ok: true,
            id: target.id,
            agentName: result.email || target.email || 'Antigravity',
            email: result.email || target.email || '',
            command,
            elapsedMs,
          },
        }
      }
      return { status: 200, body: { ok: false, id: target.id, error: result.error || 'agy 登录状态检测未通过', elapsedMs } }
    }
    if (action === 'remove' || action === 'remove-account') {
      const target = store.accounts.find((a: any) => a.id === accountId)
      if (!target) return { status: 404, body: { ok: false, error: '账号不存在' } }
      const check = checkAccountInUse({ providerId: GOOGLE_AGENT_PROVIDER, accountId: target.id })
      if (check.inUse) {
        return { status: 409, body: { ok: false, code: 'ACCOUNT_IN_USE', inUse: true, count: check.count, error: check.message } }
      }
      if (target.dir) {
        try { rmSync(target.dir, { recursive: true, force: true }) } catch {}
      } else {
        const key = (target.email || '__host__').toLowerCase()
        if (!store.dismissedHostEmails.includes(key)) store.dismissedHostEmails.push(key)
      }
      removeDirIfEmpty(ROOT())
      store.accounts = store.accounts.filter((a: any) => a.id !== target.id)
      if (store.active === target.id) store.active = store.accounts[0]?.id ?? ''
      save(store)
      await projectGoogleAcp(editorCtx, command)
      return { status: 200, body: { ok: true, ...(await listGoogleAccounts(command)) } }
    }
    if (action === 'sync-host') {
      const sync = await syncHostGoogleAccount(command, store, { force: true })
      if (sync.synced) await projectGoogleAcp(editorCtx, command)
      return { status: 200, body: { ok: true, synced: Boolean(sync.synced), ...(await listGoogleAccounts(command)) } }
    }
    return { status: 400, body: { ok: false, error: '未知操作' } }
  } catch (error: any) {
    return { status: 500, body: { ok: false, error: String(error?.message ?? error) } }
  }
}

export function registerGoogleAgent(ctx: any, settings: any = {}) {
  registeredGoogleCommand = typeof settings?.command === 'string' ? settings.command : ''
  // Keep the user's configured command (possibly empty) in the provider and
  // route: resolveAgy() is re-evaluated per invocation so installing a managed
  // agy or switching use-managed/use-system takes effect without a restart.
  const provider = new GoogleAiPlanProvider(settings); let registered = false
  try { if (settings.enabled !== false && typeof ctx.subagents?.registerProvider === 'function') { ctx.subagents.registerProvider(provider); registered = true } } catch (error: any) { ctx.logger?.warn?.(`provider-agents: Antigravity 注册失败 ${error?.message ?? error}`) }
  if (typeof ctx.inject !== 'function') return
  const editorContext = createEditorContextTracker()
  ctx.inject(['configEditor'], (child: any) => {
    editorContext.attach(child)
  })
  ctx.inject(['connection'], (child: any) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    const reply = (value: any, status: any = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
    child.effect(() => () => {
      loginJobs.disposeAll()
      removeDirIfEmpty(ROOT())
    }, 'provider-agents: Antigravity login cleanup')
    child.effect(() => child.connection.fetch.register({ path: '/api/provider-google-accounts', methods: ['GET', 'POST'], requestBody: 'buffered', fetch: async (request: any) => {
      const command = resolveAgy(settings.command)
      try {
        if (request.method === 'GET') return reply({ ok: true, registered, ...(await listGoogleAccounts(command)) })
        const input = await request.json()
        const result = await executeGoogleAccountAction(input, { editorCtx: editorContext.getCtx() ?? ctx, configuredCommand: settings.command })
        return reply(result.body, result.status)
      } catch (error: any) { return reply({ ok: false, error: String(error?.message ?? error) }, 500) }
    } }), 'provider-agents: Antigravity accounts')
  })
}
