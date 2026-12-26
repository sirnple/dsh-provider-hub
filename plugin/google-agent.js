/**
 * Google AI Plan Agent Provider. Our plugin owns its account list and calls
 * the official agy CLI directly. No third-party DSH bundle is enabled.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizedTokenUsage, usageAttempt, usageOutcome } from './usage-hooks.js'
import { USAGE_ENV, usageSpoolDir } from './usage-spool.js'
import { AGY_COMPACTION_ENV, antigravityCompactionValue } from './external-compaction.js'

export const GOOGLE_AGENT_PROVIDER = 'google-ai-plan'
const GOOGLE_SYSTEM_USAGE_REF = 'GOOGLE_AI_PLAN_SYSTEM'
const AGY_ACP_PROXY = fileURLToPath(new URL('./agy-acp-proxy.js', import.meta.url))
// Our ACP adapter fork uses this to add `mcp(dsh/*)` to Antigravity's own
// permissions.allow before launch. Antigravity keeps DSH tools on that server.
const AGY_DSH_ALLOW_ENV = 'DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS'
const loginJobs = new Map()
const ROOT = () => join(homedir(), '.dsh-provider-google-accounts')
const STATE = () => join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'provider-google-accounts.json')
const load = () => { try { const v = JSON.parse(readFileSync(STATE(), 'utf8')); return v?.version === 1 && Array.isArray(v.accounts) ? v : { version: 1, accounts: [], active: 'system' } } catch { return { version: 1, accounts: [], active: 'system' } } }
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

export function resolveAgy(configured = '', env = process.env) {
  const candidates = [configured, process.platform === 'win32' ? join(env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe') : '', process.platform === 'win32' ? join(homedir(), '.local', 'bin', 'agy.exe') : join(homedir(), '.local', 'bin', 'agy')]
  return candidates.find(p => p && existsSync(p)) || 'agy'
}
function isolatedEnv(account) {
  if (!account) return process.env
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
  return { ready: r.code === 0, email: m?.[1] }
}
function publicAccounts(store) {
  const active = store.active || 'system'
  return [{ id: 'system', label: '系统登录', active: active === 'system', system: true, ready: false }, ...store.accounts.map(a => ({ id: a.id, label: a.alias || a.email || a.label || a.id, email: a.email, active: active === a.id, system: false, ready: false }))]
}
export async function listGoogleAccounts(command) {
  const store = load(); const accounts = publicAccounts(store)
  await Promise.all(accounts.map(async a => { const s = await status(command, a.system ? null : store.accounts.find(x => x.id === a.id)); a.ready = s.ready; if (s.email) { a.email = s.email; if (a.system) { a.label = s.email; rememberSystemIdentity(s.email) } else if (!a.label || a.label === a.id) a.label = s.email } }))
  return { accounts, active: store.active || 'system' }
}

/** Stable ledger reference for one managed Google account (never a credential). */
export function googleUsageRef(id) {
  return id === 'system' ? GOOGLE_SYSTEM_USAGE_REF : `GOOGLE_AI_PLAN_${id.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}`
}

/** Account rows for the session panel's usage surface. */
export function listGoogleUsageAccounts() {
  const store = load(); const active = store.active || 'system'
  return [
    { id: 'system', ref: GOOGLE_SYSTEM_USAGE_REF, label: systemIdentity.email || '系统登录', active: active === 'system', system: true },
    ...store.accounts.map(a => ({
      id: a.id, ref: googleUsageRef(a.id), label: a.alias || a.email || a.label || a.id, active: active === a.id, system: false,
    })),
  ]
}

/** Ledger reference of the account selected when a call starts. */
export function activeGoogleUsageRef() {
  const store = load(); return googleUsageRef(store.active && store.active !== 'system' ? store.active : 'system')
}

/**
 * Official `agy usage --json` quota: each group's buckets report remaining
 * fractions. The usage page draws consumed percentages, so subtract from one.
 */
export async function queryGoogleUsage(command = resolveAgy(), ref) {
  const store = load()
  const account = ref === GOOGLE_SYSTEM_USAGE_REF || ref === undefined
    ? undefined
    : store.accounts.find(a => googleUsageRef(a.id) === ref)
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
        label: `${String(group.name ?? 'Google AI Plan').slice(0, 60)} · ${String(bucket.name ?? period).replace(/\s+Remaining$/i, '').slice(0, 60)}`,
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

/** Project the active Google AI Plan account into the ACP adapter's model-menu profiles. */
export async function projectGoogleAcp(ctx, command = resolveAgy(), compaction) {
  const editor = typeof ctx?.get === 'function' ? (ctx.get('configEditor') ?? ctx.configEditor) : ctx?.configEditor
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') return false
  const entry = editor.entries().find(row => row?.options?.id === 'dsh-acp-adapter' || row?.options?.id === 'include:dsh-acp-adapter')
  if (!entry) return false
  const store = load(); const activeId = store.active || 'system'
  const account = activeId === 'system' ? undefined : store.accounts.find(a => a.id === activeId)
  if (activeId !== 'system' && !account) return false
  let label = account?.email || account?.label || account?.alias || '系统登录'
  if (!account) { const statusResult = await status(command, null); if (statusResult.email) label = statusResult.email }
  const env = {
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    [AGY_COMPACTION_ENV]: antigravityCompactionValue(compaction),
    [USAGE_ENV.provider]: GOOGLE_AGENT_PROVIDER,
    [USAGE_ENV.ref]: googleUsageRef(activeId),
    [USAGE_ENV.spool]: usageSpoolDir(),
    [AGY_DSH_ALLOW_ENV]: '1',
    ...(account ? {
      HOME: account.dir, USERPROFILE: account.dir,
      ANTIGRAVITY_GEMINI_DIR: join(account.dir, '.gemini'),
      ANTIGRAVITY_APP_DATA_DIR: join(account.dir, '.app'),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    } : {}),
  }
  const agyArgs = ['acp', '--disable-telemetry', '--include-default-customizations=false', ...(account ? ['--gemini-dir', join(account.dir, '.gemini'), '--app-data-dir', 'antigravity-cli'] : [])]
  const profile = {
    // Explicit runtime activates the ACP adapter's Antigravity wire handling:
    // it recognizes agy's outer `call_mcp_tool` envelope as the actual DSH tool.
    runtime: 'antigravity',
    name: `Google AI Plan · ${label}`,
    command: process.execPath,
    args: [AGY_ACP_PROXY, command, ...agyArgs],
    env,
    loginHint: account ? `agy acp --login（隔离目录 ${account.dir}）` : 'agy login',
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
  capabilities = Object.freeze({ parentHistory: false, tools: false, schema: false, persona: false, depth: false })
  inheritsParentContext = false
  constructor(settings) { this.settings = settings }
  async start(request) {
    const settings = this.settings; const command = resolveAgy(settings.command)
    const prompt = typeof request?.prompt === 'string' ? request.prompt : Array.isArray(request?.prompt) ? request.prompt.map(x => x?.text ?? '').join('\n') : JSON.stringify(request?.prompt ?? '')
    const cwd = request?.parent?.session?.header?.cwd || process.cwd()
    const store = load(); const account = store.active && store.active !== 'system' ? store.accounts.find(a => a.id === store.active) : undefined
    const ledgerRef = activeGoogleUsageRef()
    usageAttempt(GOOGLE_AGENT_PROVIDER, ledgerRef)
    const args = ['--print', prompt, '--output-format', 'json', '--dangerously-skip-permissions', ...(settings.model ? ['--model', settings.model] : [])]
    let child; let cancelled = false; let timedOut = false
    let timer
    const result = new Promise((resolve) => {
      let reported = false
      const finish = (outcome, usage) => {
        if (reported) return
        reported = true
        const failed = outcome.stopReason === 'error'
        usageOutcome(GOOGLE_AGENT_PROVIDER, ledgerRef, {
          usage: normalizedTokenUsage(usage),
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
        finish({ output: text ? [{ type: 'text', text }] : [], stopReason: timedOut ? 'error' : cancelled ? 'aborted' : ok ? 'completed' : 'error', ...(ok ? {} : { diagnostic: (timedOut ? `agy 超过 timeoutMs=${settings.timeoutMs || 120000} 未结束，已终止` : parsed?.error || err || `agy exit ${code}`).slice(0, 2000) }) }, parsed?.usage)
      })
    })
    return { id: `google-${randomUUID()}`, result, dispose: async () => { cancelled = true; try { child?.kill() } catch {} } }
  }
}

export function registerGoogleAgent(ctx, settings = {}) {
  const command = resolveAgy(settings.command); const provider = new GoogleAiPlanProvider({ ...settings, command }); let registered = false
  try { if (settings.enabled !== false && typeof ctx.subagents?.registerProvider === 'function') { ctx.subagents.registerProvider(provider); registered = true } } catch (error) { ctx.logger?.warn?.(`provider-agents: Google AI Plan 注册失败 ${error?.message ?? error}`) }
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    const reply = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
    child.effect(() => child.connection.fetch.register({ path: '/api/provider-google-accounts', methods: ['GET', 'POST'], requestBody: 'buffered', fetch: async (request) => {
      try {
        if (request.method === 'GET') return reply({ ok: true, registered, ...(await listGoogleAccounts(command)) })
        const input = await request.json(); const store = load()
        if (input.action === 'login-start') {
          const id = `google-${Date.now().toString(36)}`; const dir = join(ROOT(), id); mkdirSync(join(dir, '.gemini'), { recursive: true }); mkdirSync(join(dir, '.app'), { recursive: true })
          const child = spawn(command, ['login', '--no-browser'], { env: isolatedEnv({ dir }), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
          const job = { id, dir, child, output: '' }; loginJobs.set(id, job); child.stdin.on('error', () => {})
          const collect = b => { job.output = (job.output + String(b)).replace(/\x1b\[[0-9;]*m/g, '') }
          child.stdout.on('data', collect); child.stderr.on('data', collect)
          job.exit = new Promise(resolve => child.on('close', code => { job.code = code ?? -1; resolve(job.code) }))
          for (let n = 0; n < 20 && !/https:\/\/accounts\.google\.com/i.test(job.output); n += 1) await new Promise(r => setTimeout(r, 150))
          const url = /https:\/\/accounts\.google\.com[^\s"'<>]+/.exec(job.output)?.[0]
          return reply({ ok: Boolean(url), auth: { phase: url ? 'waiting' : 'failed', url, message: url ? '完成 Google 授权后，粘贴授权码。' : job.output.slice(-500) } })
        }
        if (input.action === 'login-submit') {
          const job = [...loginJobs.values()].at(-1); if (!job) return reply({ ok: false, error: '没有等待中的登录' }, 400)
          const code = String(input.code || '').trim(); if (!code || /[\r\n]/.test(code)) return reply({ ok: false, error: '请输入有效授权码' }, 400)
          job.child.stdin.write(`${code}\n`); const codeExit = await Promise.race([job.exit, new Promise(r => setTimeout(() => r(-1), 25000))]); loginJobs.delete(job.id)
          if (codeExit === -1) { try { job.child.kill() } catch {} }
          if (codeExit !== 0) { rmSync(job.dir, { recursive: true, force: true }); const error = `agy 登录退出码 ${codeExit}${job.output.trim() ? `：${job.output.trim().slice(-500)}` : ''}`; return reply({ ok: false, error, auth: { phase: 'failed', message: error } }) }
          const s = await status(command, { dir: job.dir }); if (!s.ready) { rmSync(job.dir, { recursive: true, force: true }); return reply({ ok: false, error: '登录后状态检查未通过', auth: { phase: 'failed', message: '登录后状态检查未通过' } }) }
          const next = load(); next.accounts.push({ id: job.id, dir: job.dir, email: s.email || '', alias: String(input.alias || '').trim(), label: s.email || job.id, active: false }); save(next); await projectGoogleAcp(ctx, command); return reply({ ok: true, ...(await listGoogleAccounts(command)) })
        }
        if (input.action === 'login-cancel') {
          const job = [...loginJobs.values()].at(-1)
          if (job) { loginJobs.delete(job.id); try { job.child.kill() } catch {}; rmSync(job.dir, { recursive: true, force: true }) }
          return reply({ ok: true, auth: { phase: 'idle' }, ...(await listGoogleAccounts(command)) })
        }
        if (input.action === 'activate') { if (input.id !== 'system' && !store.accounts.some(a => a.id === input.id)) return reply({ ok: false, error: '账号不存在' }, 404); store.active = input.id; save(store); await projectGoogleAcp(ctx, command); return reply({ ok: true, ...(await listGoogleAccounts(command)) }) }
        if (input.action === 'remove') { if (input.id === 'system') return reply({ ok: false, error: '系统登录由 agy 管理' }, 400); const removed = store.accounts.find(a => a.id === input.id); if (removed) rmSync(removed.dir, { recursive: true, force: true }); store.accounts = store.accounts.filter(a => a.id !== input.id); if (store.active === input.id) store.active = 'system'; save(store); await projectGoogleAcp(ctx, command); return reply({ ok: true, ...(await listGoogleAccounts(command)) }) }
        return reply({ ok: false, error: '未知操作' }, 400)
      } catch (error) { return reply({ ok: false, error: String(error?.message ?? error) }, 500) }
    } }), 'provider-agents: Google AI Plan accounts')
  })
}
