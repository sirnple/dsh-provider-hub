/**
 * Antigravity Agent Provider. Our plugin owns its account list and calls
 * the official agy CLI directly. No third-party DSH bundle is enabled.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizedTokenUsage, usageAttempt, usageOutcome } from './usage-hooks.js'
import { USAGE_ENV, usageSpoolDir } from './usage-spool.js'
import { AGY_COMPACTION_ENV, antigravityCompactionValue } from './external-compaction.js'
import { findExecutableOnHost, getClientSourcePreference, resolveManagedClientLaunch } from './agent-clients.js'
import { checkAccountInUse, decrementInFlight, incrementInFlight } from './account-leases.js'
import { openSystemBrowser } from './browser-open.js'

export const GOOGLE_AGENT_PROVIDER = 'google-ai-plan'
export const GOOGLE_SYSTEM_USAGE_REF = 'GOOGLE_AI_PLAN_SYSTEM'
export const LOGIN_JOB_TTL_MS = 15 * 60_000
const AGY_ACP_PROXY = fileURLToPath(new URL('./agy-acp-proxy.js', import.meta.url))
// Our ACP adapter fork uses this to add `mcp(dsh/*)` to Antigravity's own
// permissions.allow before launch. Antigravity keeps DSH tools on that server.
const AGY_DSH_ALLOW_ENV = 'DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS'
const loginJobs = new Map()
const ROOT = () => join(homedir(), '.dsh-provider-google-accounts')
function removeDirIfEmpty(dir) {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir)
  } catch {}
}
function clearLoginTimeout(job) {
  if (job && job.timeoutTimer !== undefined) {
    clearTimeout(job.timeoutTimer)
    job.timeoutTimer = undefined
  }
}
const STATE = () => join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'provider-google-accounts.json')
const duplicateMessage = (display) => `账号「${display}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`
const duplicateGoogleAccount = (next, email) => {
  const emailKey = String(email || '').trim().toLowerCase()
  if (!emailKey) return undefined
  return next.accounts.find(account => String(account.email || '').trim().toLowerCase() === emailKey)
}
const emptyStore = () => ({ version: 1, accounts: [], active: '', dismissedHostEmails: [], loadBalance: false })
const normalizeAccount = (account) => {
  if (!account || typeof account !== 'object' || typeof account.id !== 'string' || account.id.length === 0) return undefined
  const dir = typeof account.dir === 'string' ? account.dir : ''
  const source = account.source === 'synced' || account.source === 'isolated' ? account.source : dir ? 'isolated' : 'synced'
  return {
    id: account.id,
    dir,
    source,
    email: typeof account.email === 'string' ? account.email : '',
    alias: typeof account.alias === 'string' ? account.alias : '',
    label: typeof account.label === 'string' ? account.label : '',
    usageRef: typeof account.usageRef === 'string' && account.usageRef.length > 0
      ? account.usageRef
      : source === 'synced' ? GOOGLE_SYSTEM_USAGE_REF : googleUsageRef(account.id),
  }
}
const normalizeStore = (value) => {
  if (!value || value.version !== 1 || !Array.isArray(value.accounts)) return emptyStore()
  return {
    version: 1,
    accounts: value.accounts.map(normalizeAccount).filter(Boolean),
    active: typeof value.active === 'string' ? value.active : '',
    dismissedHostEmails: Array.isArray(value.dismissedHostEmails)
      ? [...new Set(value.dismissedHostEmails.filter(email => typeof email === 'string' && email.trim()).map(email => email.trim().toLowerCase()))]
      : [],
    loadBalance: value.loadBalance === true,
  }
}
const load = () => { try { return normalizeStore(JSON.parse(readFileSync(STATE(), 'utf8'))) } catch { return emptyStore() } }
const save = (s) => { mkdirSync(dirname(STATE()), { recursive: true }); const t = `${STATE()}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(s, null, 2)); renameSync(t, STATE()) }
let systemIdentity = { email: '', checkedAt: 0 }
let systemIdentityPending
const SYSTEM_IDENTITY_TTL_MS = 60_000

function rememberSystemIdentity(email) {
  systemIdentity = { email: email || systemIdentity.email, checkedAt: Date.now() }
}

export async function refreshGoogleSystemIdentity(command = resolveAgy()) {
  if (systemIdentity.email && Date.now() - systemIdentity.checkedAt < SYSTEM_IDENTITY_TTL_MS) return systemIdentity.email
  if (systemIdentityPending) return systemIdentityPending
  systemIdentityPending = status(command, null).then(result => {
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
export async function syncHostGoogleAccount(command, store, { force = false } = {}) {
  const host = await status(command, null)
  if (host.ready === true) {
    const hostEmail = host.email || ''
    const key = (hostEmail || '__host__').toLowerCase()
    rememberSystemIdentity(hostEmail)
    const existing = store.accounts.find(a => a.source === 'synced' || !a.dir)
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
      store.dismissedHostEmails = store.dismissedHostEmails.filter(email => email !== key)
      dismissed = false
    }
    if (dismissed) return { hostSyncAvailable: true, hostEmail, hostReady: true, synced: false }
    let id = 'google-host'
    if (store.accounts.some(a => a.id === id)) {
      let suffix = 2
      while (store.accounts.some(a => a.id === `google-host-${suffix}`)) suffix += 1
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

export function resolveAgy(configured = '', env = process.env) {
  const win = process.platform === 'win32'
  const systemCandidates = [
    win ? (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : '') : '',
    win ? join(homedir(), '.local', 'bin', 'agy.exe') : join(homedir(), '.local', 'bin', 'agy'),
  ]
  const systemPath = systemCandidates.find(p => p && existsSync(p))
  const explicit = typeof configured === 'string' ? configured.trim() : ''
  const managed = resolveManagedClientLaunch('google-ai-plan', { env })
  if (managed.installed !== true) {
    // No managed client: keep the historical explicit -> official install locations -> "agy" (PATH) order.
    const legacy = [configured, ...systemCandidates].find(p => p && existsSync(p))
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
function isolatedEnv(account) {
  if (!account || !account.dir) return process.env
  return { ...process.env, HOME: account.dir, USERPROFILE: account.dir, ANTIGRAVITY_GEMINI_DIR: join(account.dir, '.gemini'), ANTIGRAVITY_APP_DATA_DIR: join(account.dir, '.app'), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
}
function run(command, args, { env = process.env, cwd, input, timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', settled = false
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input) }
    child.stdout?.on('data', b => { stdout += String(b) })
    child.stderr?.on('data', b => { stderr += String(b) })
    const timer = setTimeout(() => { try { child.kill() } catch {} }, timeoutMs)
    child.on('error', e => { clearTimeout(timer); if (!settled) { settled = true; resolve({ code: -1, stdout, stderr: `${stderr}\n${e.message}` }) } })
    child.on('close', code => { clearTimeout(timer); if (!settled) { settled = true; resolve({ code: code ?? -1, stdout, stderr }) } })
  })
}
async function status(command, account) {
  const r = await run(command, ['login', '--status'], { env: isolatedEnv(account), timeoutMs: 12000 })
  const m = /Signed in as\s+([^\s()]+@[^\s()]+)/i.exec(`${r.stdout}\n${r.stderr}`)
  if (r.code === 0) return { ready: true, email: m?.[1] }
  const detail = `${r.stderr || r.stdout || ''}`.trim().replace(/\s+/g, ' ').slice(0, 240)
  return { ready: false, email: m?.[1], error: detail || `agy login --status exit ${r.code}` }
}
export async function listGoogleAccounts(command) {
  const store = load()
  const sync = await syncHostGoogleAccount(command, store)
  if (store.accounts.length > 0 && !store.accounts.some(a => a.id === store.active)) {
    store.active = store.accounts[0].id
    save(store)
  }
  let saveNeeded = false
  const rows = store.accounts.map((a) => {
    const usageCheck = checkAccountInUse({ providerId: GOOGLE_AGENT_PROVIDER, accountId: a.id })
    return {
      account: a,
      id: a.id,
      label: a.alias || a.email || a.label || a.id,
      rawLabel: a.alias || a.email || a.label || a.id,
      alias: a.alias || '',
      email: a.email || '',
      source: a.dir ? 'isolated' : 'synced',
      active: store.active === a.id,
      system: false,
      ready: false,
      inUse: usageCheck.inUse,
      inUseCount: usageCheck.count,
    }
  })
  await Promise.all(rows.map(async row => {
    const account = row.account
    if (!account.dir) {
      row.ready = Boolean(sync.hostReady)
      return
    }
    const result = await status(command, account)
    row.ready = Boolean(result.ready)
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
    accounts: rows.map(({ account: _account, ...row }) => row),
    active: store.active || '',
    loadBalance: store.loadBalance === true,
    hostSyncAvailable: Boolean(sync.hostSyncAvailable),
    hostEmail: sync.hostEmail || '',
  }
}

/** Stable ledger reference for one managed Google account (never a credential). */
export function googleUsageRef(id) {
  return id === 'system' || id === 'google-host' ? GOOGLE_SYSTEM_USAGE_REF : `GOOGLE_AI_PLAN_${id.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}`
}

/** Account rows for the session panel's usage surface. */
export function listGoogleUsageAccounts() {
  const store = load(); const active = store.active || ''
  const rows = store.accounts.map(a => ({
    id: a.id, ref: a.usageRef || googleUsageRef(a.id), label: a.alias || a.email || a.label || a.id, active: active === a.id, system: false,
  }))
  if (rows.length === 0 && systemIdentity.email) {
    const key = systemIdentity.email.toLowerCase()
    if (!store.dismissedHostEmails.includes(key)) {
      rows.push({ id: 'google-host', ref: GOOGLE_SYSTEM_USAGE_REF, label: systemIdentity.email, active: true, system: false })
    }
  }
  return rows
}

/** Ledger reference of the account selected when a call starts. */
export function activeGoogleUsageRef() {
  const store = load()
  const account = store.accounts.find(a => a.id === store.active)
  return account ? (account.usageRef || googleUsageRef(account.id)) : GOOGLE_SYSTEM_USAGE_REF
}

/**
 * Official `agy usage --json` quota: each group's buckets report remaining
 * fractions. The usage page draws consumed percentages, so subtract from one.
 */
export async function queryGoogleUsage(command = resolveAgy(), ref) {
  const store = load()
  const account = ref === undefined
    ? undefined
    : store.accounts.find(a => (a.usageRef || googleUsageRef(a.id)) === ref)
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
      const meter = {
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
export async function projectGoogleAcp(ctx, command = resolveAgy(), compaction) {
  const editor = typeof ctx?.get === 'function' ? (ctx.get('configEditor') ?? ctx.configEditor) : ctx?.configEditor
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return false
  const entry = editor.entries().find(row => row?.options?.id === 'dsh-acp-adapter' || row?.options?.id === 'include:dsh-acp-adapter')
  if (!entry) return false
  const store = load()
  if (store.accounts.length === 0) await syncHostGoogleAccount(command, store)
  const account = store.accounts.find(a => a.id === store.active) ?? store.accounts[0]
  if (!account) {
    await editor.edit(entry, current => {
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
    args: [AGY_ACP_PROXY, command, ...agyArgs],
    env,
    loginHint: isolated ? `agy acp --login（隔离目录 ${account.dir}）` : 'agy login',
  }
  await editor.edit(entry, current => {
    const agents = { ...(current?.agents ?? {}) }
    if (JSON.stringify(agents[GOOGLE_AGENT_PROVIDER]) === JSON.stringify(profile)) return current
    agents[GOOGLE_AGENT_PROVIDER] = profile
    return { ...current, agents }
  })
  return true
}

export class GoogleAiPlanProvider {
  name = GOOGLE_AGENT_PROVIDER
  capabilities = Object.freeze({ agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false })
  inheritsParentContext = false
  constructor(settings) { this.settings = settings }
  async start(request) {
    const settings = this.settings; const command = resolveAgy(settings.command)
    const prompt = typeof request?.prompt === 'string' ? request.prompt : Array.isArray(request?.prompt) ? request.prompt.map(x => x?.text ?? '').join('\n') : JSON.stringify(request?.prompt ?? '')
    const cwd = request?.parent?.session?.header?.cwd || process.cwd()
    const store = load(); const account = store.accounts.find(a => a.id === store.active) ?? store.accounts[0]
    const ledgerRef = account ? (account.usageRef || googleUsageRef(account.id)) : activeGoogleUsageRef()
    if (account?.id) incrementInFlight(GOOGLE_AGENT_PROVIDER, account.id)
    usageAttempt(GOOGLE_AGENT_PROVIDER, ledgerRef, settings.model || undefined)
    const args = ['--print', prompt, '--output-format', 'json', '--dangerously-skip-permissions', ...(settings.model ? ['--model', settings.model] : [])]
    let child; let cancelled = false; let timedOut = false
    let timer
    const result = new Promise((resolve) => {
      let reported = false
      const finish = (outcome, usage, model = settings.model || undefined) => {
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
      try { child = spawn(command, args, { cwd, env: isolatedEnv(account), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (error) { finish({ output: [], stopReason: 'error', diagnostic: String(error?.message ?? error) }); return }
      let out = '', err = ''
      timer = setTimeout(() => { timedOut = true; try { child.kill() } catch {} }, settings.timeoutMs || 120000)
      timer.unref?.()
      child.stdout?.on('data', b => { out += String(b) }); child.stderr?.on('data', b => { err += String(b) })
      child.on('error', e => finish({ output: [], stopReason: 'error', diagnostic: String(e.message) }))
      child.on('close', code => {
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

export function registerGoogleAgent(ctx, settings = {}) {
  // Keep the user's configured command (possibly empty) in the provider and
  // route: resolveAgy() is re-evaluated per invocation so installing a managed
  // agy or switching use-managed/use-system takes effect without a restart.
  const provider = new GoogleAiPlanProvider(settings); let registered = false
  try { if (settings.enabled !== false && typeof ctx.subagents?.registerProvider === 'function') { ctx.subagents.registerProvider(provider); registered = true } } catch (error) { ctx.logger?.warn?.(`provider-agents: Antigravity 注册失败 ${error?.message ?? error}`) }
  if (typeof ctx.inject !== 'function') return
  let editorCtx
  ctx.inject(['configEditor'], (child) => {
    if (child && (typeof child.get === 'function' || child.configEditor !== undefined)) editorCtx = child
    child.effect?.(() => () => { if (editorCtx === child) editorCtx = undefined })
  })
  ctx.inject(['connection'], (child) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    const reply = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
    child.effect(() => () => {
      for (const job of loginJobs.values()) {
        clearLoginTimeout(job)
        if (job.code === null) { try { job.child?.kill() } catch {} }
        if (job.dir && !job.committed) {
          try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
        }
      }
      loginJobs.clear()
      removeDirIfEmpty(ROOT())
    }, 'provider-agents: Antigravity login cleanup')
    child.effect(() => child.connection.fetch.register({ path: '/api/provider-google-accounts', methods: ['GET', 'POST'], requestBody: 'buffered', fetch: async (request) => {
      const command = resolveAgy(settings.command)
      try {
        if (request.method === 'GET') return reply({ ok: true, registered, ...(await listGoogleAccounts(command)) })
        const input = await request.json(); const store = load()
        if (input.action === 'login-start') {
          for (const prev of loginJobs.values()) {
            clearLoginTimeout(prev)
            try { prev.child?.kill() } catch {}
            if (prev.dir && !prev.committed) {
              try { rmSync(prev.dir, { recursive: true, force: true }) } catch {}
              removeDirIfEmpty(ROOT())
            }
          }
          loginJobs.clear()
          const id = `google-${Date.now().toString(36)}`; const dir = join(ROOT(), id); mkdirSync(join(dir, '.gemini'), { recursive: true }); mkdirSync(join(dir, '.app'), { recursive: true })
          const browserMode = input.mode === 'browser'
          // Browser login runs the official interactive `agy login` so agy opens
          // the system default browser itself and listens on its localhost OAuth
          // callback. Only automated tests (DSH_PROVIDER_HUB_NO_BROWSER=1) use the
          // non-interactive URL prompt to avoid opening a real browser window.
          const interactiveBrowser = browserMode && process.env.DSH_PROVIDER_HUB_NO_BROWSER !== '1'
          const loginArgs = interactiveBrowser ? ['login'] : ['login', '--no-browser']
          const child = spawn(command, loginArgs, { env: isolatedEnv({ dir }), windowsHide: true, stdio: [interactiveBrowser ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
          const job = { id, dir, child, output: '', mode: browserMode ? 'browser' : 'manual', alias: String(input.alias || '').trim(), url: '', browserOpened: interactiveBrowser, code: null, committed: false, finalizing: null }
          loginJobs.set(id, job)
          job.timeoutTimer = setTimeout(() => {
            job.timeoutTimer = undefined
            if (loginJobs.get(id) !== job) return
            loginJobs.delete(id)
            try { job.child?.kill() } catch {}
            if (job.dir && !job.committed) {
              try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
              removeDirIfEmpty(ROOT())
            }
          }, LOGIN_JOB_TTL_MS)
          job.timeoutTimer.unref?.()
          child.stdin?.on('error', () => {})
          const collect = b => {
            const raw = (job.output + String(b)).replace(/\x1b\[[0-9;]*m/g, '')
            if (!job.url) {
              const found = /https:\/\/accounts\.google\.com[^\s"'<>]+/.exec(raw)?.[0]
              if (found) {
                job.url = found
                if (job.mode === 'browser') job.browserOpened = interactiveBrowser
              }
            }
            job.output = raw.slice(-8000)
          }
          child.stdout.on('data', collect); child.stderr.on('data', collect)
          child.on('error', e => { job.output = `${job.output}\n${e.message}`.slice(-8000); job.code = -1 })
          job.exit = new Promise(resolve => child.on('close', code => { job.code = code ?? -1; resolve(job.code) }))
          if (browserMode) {
            for (let n = 0; n < 8 && job.code === null && !job.url; n += 1) await new Promise(r => setTimeout(r, 100))
            if (job.code !== null && job.code !== 0) {
              loginJobs.delete(id)
              clearLoginTimeout(job)
              rmSync(dir, { recursive: true, force: true })
              removeDirIfEmpty(ROOT())
              const error = `agy 登录启动失败（exit ${job.code}）${job.output.trim() ? `：${job.output.trim().slice(-400)}` : ''}`
              return reply({ ok: false, error, auth: { phase: 'failed', mode: 'browser', message: error } })
            }
            return reply({
              ok: true,
              auth: {
                phase: 'waiting',
                mode: 'browser',
                url: job.url,
                browserOpened: job.browserOpened,
                message: '已在浏览器中打开 Google 登录页，完成授权后将自动添加账号。',
              },
            })
          }
          for (let n = 0; n < 20 && !job.url; n += 1) await new Promise(r => setTimeout(r, 150))
          const url = job.url || /https:\/\/accounts\.google\.com[^\s"'<>]+/.exec(job.output)?.[0]
          const browserOpened = url ? openSystemBrowser(url) : false
          job.browserOpened = browserOpened
          if (!url) {
            loginJobs.delete(id)
            clearLoginTimeout(job)
            try { job.child.kill() } catch {}
            try { rmSync(dir, { recursive: true, force: true }) } catch {}
            removeDirIfEmpty(ROOT())
          }
          return reply({ ok: Boolean(url), auth: { phase: url ? 'waiting' : 'failed', mode: 'manual', url, browserOpened, message: url ? '已在浏览器中打开 Google 授权页，完成后请粘贴授权码。' : job.output.slice(-500) } })
        }
        if (input.action === 'login-status') {
          const job = [...loginJobs.values()].at(-1)
          if (!job) return reply({ ok: true, auth: { phase: 'idle' } })
          if (job.code === null) {
            return reply({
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
            })
          }
          if (job.code !== 0) {
            loginJobs.delete(job.id)
            clearLoginTimeout(job)
            if (!job.committed) {
              rmSync(job.dir, { recursive: true, force: true })
              removeDirIfEmpty(ROOT())
            }
            const error = `agy 登录未完成（exit ${job.code}）${job.output.trim() ? `：${job.output.trim().slice(-400)}` : ''}`
            return reply({ ok: false, error, auth: { phase: 'failed', mode: job.mode, message: error } })
          }
          if (!job.finalizing) {
            job.finalizing = (async () => {
              const s = await status(command, { dir: job.dir })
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
                const error = new Error(message)
                error.duplicate = true
                error.code = 'ACCOUNT_ALREADY_EXISTS'
                error.existingAccount = { id: existing.id, label: existing.alias || existing.email || existing.id, email: existing.email || '' }
                error.auth = { phase: 'duplicate', duplicate: true, mode: job.mode, message }
                throw error
              }
              const hadActive = next.accounts.some(a => a.id === next.active)
              const entry = {
                id: job.id,
                dir: job.dir,
                source: 'isolated',
                email: s.email || '',
                alias: job.alias || '',
                label: s.email || job.id,
                usageRef: googleUsageRef(job.id),
              }
              next.accounts.push(entry)
              if (!next.active || next.active === 'system' || !hadActive) next.active = entry.id
              save(next)
              job.committed = true
              await projectGoogleAcp(editorCtx ?? ctx, command)
              return entry
            })()
          }
          try {
            const entry = await job.finalizing
            loginJobs.delete(job.id)
            clearLoginTimeout(job)
            return reply({
              ok: true,
              authenticated: true,
              auth: { phase: 'authenticated', message: `已完成登录并添加账号「${entry.alias || entry.email || entry.id}」。` },
              ...(await listGoogleAccounts(command)),
            })
          } catch (error) {
            loginJobs.delete(job.id)
            clearLoginTimeout(job)
            const message = String(error?.message ?? error)
            if (error?.duplicate === true || error?.code === 'ACCOUNT_ALREADY_EXISTS') {
              return reply({
                ok: false,
                duplicate: true,
                code: 'ACCOUNT_ALREADY_EXISTS',
                existingAccount: error.existingAccount,
                error: message,
                auth: { phase: 'duplicate', duplicate: true, mode: job.mode, message },
                ...(await listGoogleAccounts(command)),
              })
            }
            if (!job.committed && job.dir) {
              try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
              removeDirIfEmpty(ROOT())
            }
            return reply({ ok: false, error: message, auth: { phase: 'failed', mode: job.mode, message } })
          }
        }
        if (input.action === 'login-submit') {
          const job = [...loginJobs.values()].at(-1); if (!job) return reply({ ok: false, error: '没有等待中的登录' }, 400)
          const code = String(input.code || '').trim(); if (!code || /[\r\n]/.test(code)) return reply({ ok: false, error: '请输入有效授权码' }, 400)
          job.child.stdin.write(`${code}\n`); const codeExit = await Promise.race([job.exit, new Promise(r => setTimeout(() => r(-1), 25000))]); loginJobs.delete(job.id); clearLoginTimeout(job)
          if (codeExit === -1) { try { job.child.kill() } catch {} }
          if (codeExit !== 0) { rmSync(job.dir, { recursive: true, force: true }); removeDirIfEmpty(ROOT()); const error = `agy 登录退出码 ${codeExit}${job.output.trim() ? `：${job.output.trim().slice(-500)}` : ''}`; return reply({ ok: false, error, auth: { phase: 'failed', message: error } }) }
          const s = await status(command, { dir: job.dir }); if (!s.ready) { rmSync(job.dir, { recursive: true, force: true }); removeDirIfEmpty(ROOT()); return reply({ ok: false, error: '登录后状态检查未通过', auth: { phase: 'failed', message: '登录后状态检查未通过' } }) }
          const next = load()
          const existing = duplicateGoogleAccount(next, s.email)
          if (existing) {
            rmSync(job.dir, { recursive: true, force: true })
            removeDirIfEmpty(ROOT())
            const message = duplicateMessage(existing.alias || existing.email || existing.id)
            return reply({
              ok: false,
              duplicate: true,
              code: 'ACCOUNT_ALREADY_EXISTS',
              existingAccount: { id: existing.id, label: existing.alias || existing.email || existing.id, email: existing.email || '' },
              error: message,
              auth: { phase: 'duplicate', duplicate: true, mode: job.mode, message },
              ...(await listGoogleAccounts(command)),
            })
          }
          const hadActive = next.accounts.some(a => a.id === next.active)
          const entry = {
            id: job.id,
            dir: job.dir,
            source: 'isolated',
            email: s.email || '',
            alias: String(input.alias || '').trim(),
            label: s.email || job.id,
            usageRef: googleUsageRef(job.id),
          }
          next.accounts.push(entry)
          if (!next.active || next.active === 'system' || !hadActive) next.active = entry.id
          save(next)
          await projectGoogleAcp(editorCtx ?? ctx, command)
          return reply({ ok: true, ...(await listGoogleAccounts(command)) })
        }
        if (input.action === 'login-cancel') {
          const job = [...loginJobs.values()].at(-1)
          if (job) {
            loginJobs.delete(job.id)
            clearLoginTimeout(job)
            try { job.child.kill() } catch {}
            try { rmSync(job.dir, { recursive: true, force: true }) } catch {}
            removeDirIfEmpty(ROOT())
          }
          return reply({ ok: true, auth: { phase: 'idle' }, ...(await listGoogleAccounts(command)) })
        }
        if (input.action === 'load-balance') {
          store.loadBalance = input.enabled === true
          save(store)
          return reply({ ok: true, loadBalance: store.loadBalance === true, ...(await listGoogleAccounts(command)) })
        }
        if (input.action === 'activate') {
          const target = store.accounts.find(a => a.id === input.id)
          if (!target) return reply({ ok: false, error: '账号不存在' }, 404)
          store.active = target.id
          save(store)
          await projectGoogleAcp(editorCtx ?? ctx, command)
          return reply({ ok: true, ...(await listGoogleAccounts(command)) })
        }
        if (input.action === 'rename') {
          const target = store.accounts.find(a => a.id === input.id)
          if (!target) return reply({ ok: false, error: '账号不存在' }, 404)
          const label = String(input.label ?? '').trim()
          if (!label || label.length > 80) return reply({ ok: false, error: '备注名需为 1-80 个字符' }, 400)
          target.alias = label
          save(store)
          await projectGoogleAcp(editorCtx ?? ctx, command)
          return reply({ ok: true, ...(await listGoogleAccounts(command)) })
        }
        if (input.action === 'test') {
          const target = store.accounts.find(a => a.id === input.id)
          if (!target) return reply({ ok: false, error: '账号不存在' }, 404)
          const started = Date.now()
          let result
          try {
            result = await status(command, target)
          } catch (error) {
            result = { ready: false, error: String(error?.message ?? error) }
          }
          const elapsedMs = Date.now() - started
          if (result.ready) {
            return reply({
              ok: true,
              id: target.id,
              email: result.email || target.email || '',
              elapsedMs,
              ...(await listGoogleAccounts(command)),
            })
          }
          return reply({ ok: false, id: target.id, error: result.error || 'agy 登录状态检测未通过', elapsedMs })
        }
        if (input.action === 'remove') {
          const target = store.accounts.find(a => a.id === input.id)
          if (!target) return reply({ ok: false, error: '账号不存在' }, 404)
          const check = checkAccountInUse({ providerId: GOOGLE_AGENT_PROVIDER, accountId: target.id })
          if (check.inUse) {
            return reply({ ok: false, code: 'ACCOUNT_IN_USE', inUse: true, count: check.count, error: check.message }, 409)
          }
          if (target.dir) {
            try { rmSync(target.dir, { recursive: true, force: true }) } catch {}
          } else {
            const key = (target.email || '__host__').toLowerCase()
            if (!store.dismissedHostEmails.includes(key)) store.dismissedHostEmails.push(key)
          }
          removeDirIfEmpty(ROOT())
          store.accounts = store.accounts.filter(a => a.id !== target.id)
          if (store.active === target.id) store.active = store.accounts[0]?.id ?? ''
          save(store)
          await projectGoogleAcp(editorCtx ?? ctx, command)
          return reply({ ok: true, ...(await listGoogleAccounts(command)) })
        }
        if (input.action === 'sync-host') {
          const sync = await syncHostGoogleAccount(command, store, { force: true })
          if (sync.synced) await projectGoogleAcp(editorCtx ?? ctx, command)
          return reply({ ok: true, synced: Boolean(sync.synced), ...(await listGoogleAccounts(command)) })
        }
        return reply({ ok: false, error: '未知操作' }, 400)
      } catch (error) { return reply({ ok: false, error: String(error?.message ?? error) }, 500) }
    } }), 'provider-agents: Antigravity accounts')
  })
}
