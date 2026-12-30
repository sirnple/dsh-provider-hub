/**
 * File-backed Grok Agent account catalog. Authentication stays in each
 * official CLI GROK_HOME/auth.json; this module stores only labels, paths,
 * active account and generated ACP route mapping.
 */
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkAccountInUse } from './account-leases.js'
import { withExternalCompaction } from './external-compaction.js'
import { atomicWriteJsonSync } from './lib/core/fs-atomic.js'
import { findAcpAdapterEntry, resolveConfigEditor } from './lib/agents/acp-projection.js'

export const ACCOUNT_ID = /^[a-z][a-z0-9-]{0,31}$/
const PROXY_PATH = fileURLToPath(new URL('./grok-acp-proxy.js', import.meta.url))
/** Grok accepts --allow only before `agent`; this prefix is reserved by the DSH ACP bridge. */
export const GROK_DSH_ALLOW_RULE = 'MCPTool(dshteam_*__*)'
const statePath = () => join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'provider-agent-accounts.json')

export function defaultStore() {
  return { version: 1, accounts: [], loadBalance: false }
}

/** Read only public display identity from official auth.json; never expose credential fields. */
export function readAuthIdentity(home: any) {
  try {
    const auth: any = JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8'))
    for (const value of Object.values(auth)) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      const fields: any = value
      const email = typeof fields.email === 'string' ? fields.email.trim() : ''
      const first = typeof fields.first_name === 'string' ? fields.first_name.trim() : ''
      const last = typeof fields.last_name === 'string' ? fields.last_name.trim() : ''
      const name = email || [first, last].filter(Boolean).join(' ')
      const rawUserId = fields.user_id ?? fields.userId ?? fields.sub
      const userId = typeof rawUserId === 'string' ? rawUserId.trim() : (typeof rawUserId === 'number' ? String(rawUserId) : '')
      if (name || userId) {
        return {
          name,
          email,
          fullName: [first, last].filter(Boolean).join(' '),
          ...(userId ? { userId } : {}),
        }
      }
    }
  } catch {}
  return undefined
}

/** Non-sensitive public duplicate key for one Grok identity. */
export function grokIdentityKey(identity: any) {
  if (!identity || typeof identity !== 'object') return ''
  const email = typeof identity.email === 'string' ? identity.email.trim().toLowerCase() : ''
  if (email) return `email:${email}`
  const rawUserId = identity.userId
  const userId = typeof rawUserId === 'string' ? rawUserId.trim().toLowerCase() : (typeof rawUserId === 'number' ? String(rawUserId).toLowerCase() : '')
  if (userId) return `uid:${userId}`
  const name = typeof identity.name === 'string' ? identity.name.trim().toLowerCase() : ''
  if (name) return `name:${name}`
  return ''
}

export function loadStore() {
  try {
    const value = JSON.parse(readFileSync(statePath(), 'utf8'))
    if (value?.version === 1 && Array.isArray(value.accounts)) {
      for (const account of value.accounts) {
        const isAuto = account.autoLabel === true || (account.autoLabel === undefined && /^Grok 账号 \d+$/.test(account.label))
        const identity = isAuto ? readAuthIdentity(account.home) : undefined
        if (identity?.name) { account.label = identity.name.slice(0, 120); account.autoLabel = true }
      }
      // The original single-account ledger used GROK_BUILD_OAUTH; keep that
      // reference stable for the migrated first account and suffix later ones.
      value.accounts.forEach((account: any, index: any) => {
        if (typeof account.usageRef === 'string' && account.usageRef.length > 0) return
        const id = String(account.id ?? '').replace(/[^a-z0-9]+/gi, '_').toUpperCase()
        account.usageRef = index === 0 ? 'GROK_BUILD_OAUTH' : `GROK_BUILD_OAUTH_${id}`
      })
      value.loadBalance = value.loadBalance === true
      return value
    }
  } catch {}
  return defaultStore()
}

export function saveStore(store: any) {
  atomicWriteJsonSync(statePath(), store, { throwOnError: true })
}

export function routeOf(id: any) { return `acp-${id}` }

function profile(account: any, name: any, launchArgs: any, compaction: any) {
  return {
    name,
    catalogId: 'grok-build',
    runtime: 'grok',
    command: process.execPath,
    // Only server-qualified tools on the DSH bridge server prefix are allowed
    // at launch. Grok's own tools and other MCP servers keep their own rules.
    args: [PROXY_PATH, ...launchArgs, '--allow', GROK_DSH_ALLOW_RULE, 'agent', '--no-leader', 'stdio'],
    env: withExternalCompaction({
      GROK_HOME: account.home,
      GROK_SUBAGENTS: '0',
    }, compaction),
    loginHint: `set GROK_HOME=${account.home} && grok login`,
  }
}

/**
 * Single active-account Grok projection shared by the native and managed
 * node-mode launchers. Removes every `grok` / `grok-*` legacy route and
 * projects only `agents.grok` while preserving all non-Grok ACP profiles.
 */
export function buildGrokUpstreamConfig(current: any, store: any, compaction: any, launchArgs: any = []) {
  const base = current !== null && typeof current === 'object' ? current : {}
  const active = store.accounts.find((a: any) => a.active) ?? store.accounts[0]
  const agents: Record<string, any> = {}
  for (const [id, raw] of Object.entries(base.agents ?? {})) {
    if (id !== 'grok' && !id.startsWith('grok-')) agents[id] = raw
  }
  if (active !== undefined) {
    // Match Antigravity: project only the active account to the single
    // provider route (`acp-grok`); switching accounts updates that profile.
    agents.grok = profile(active, `Grok Build · ${active.label}`, launchArgs, compaction)
  }
  return {
    ...base,
    agents,
    aiApproval: base.aiApproval ?? false,
    createAgentSessionTool: base.createAgentSessionTool ?? false,
    handoffHistoryTool: true,
    highRiskAction: base.highRiskAction ?? 'deny',
  }
}

/** Build upstream agents map while preserving any non-Grok ACP profiles. */
export function buildUpstreamConfig(current: any, settings: any, store: any, compaction: any) {
  return buildGrokUpstreamConfig(current, store, compaction, [settings.command])
}

export async function applyAccountStore(ctx: any, settings: any, store: any, compaction?: any) {
  const editor = resolveConfigEditor(ctx)
  if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') throw new Error('profile configEditor is unavailable')
  const entry = findAcpAdapterEntry(editor)
  if (!entry) throw new Error('dsh-acp-adapter profile row is missing')
  await editor.edit(entry, (current: any) => buildUpstreamConfig(current, settings, store, compaction))
  saveStore(store)
}

export function listAccounts(store: any) {
  const active = store.accounts.find((a: any) => a.active) ?? store.accounts[0]
  return store.accounts.map((a: any) => {
    const usageCheck = checkAccountInUse({ providerId: 'grok-build', accountId: a.id })
    return {
      id: a.id, label: a.label, home: a.home, active: a.active === true,
      route: active !== undefined && a.id === active.id ? 'acp-grok' : '',
      authFilePresent: (statSync(join(a.home, 'auth.json'), { throwIfNoEntry: false })?.size ?? 0) > 0,
      inUse: usageCheck.inUse,
      inUseCount: usageCheck.count,
      loginHint: `set GROK_HOME=${a.home} && grok login`,
    }
  })
}

/** Pure catalog mutation used by HTTP handler; returns a new store. */
export function mutateAccounts(store: any, input: any) {
  const next = structuredClone(store)
  const action = input?.action
  if (action === 'load-balance' || action === 'set-load-balance') {
    next.loadBalance = input?.enabled === true
    return next
  }
  if (action === 'add') {
    const label = String(input.label ?? '').trim()
    let id = String(input.id ?? '').trim().toLowerCase()
    if (id && id !== 'grok' && !id.startsWith('grok-')) id = `grok-${id}`
    if (!id) {
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20)
      id = slug && slug !== 'grok' ? `grok-${slug}` : ''
      for (let n = next.accounts.length + 1; !id || next.accounts.some((a: any) => a.id === id); n += 1) id = `grok-account-${n}`
    }
    if (!ACCOUNT_ID.test(id) || id === 'grok') throw new Error('账号 id 使用小写字母、数字和连字符；grok 保留为活动账号路由别名')
    if (next.accounts.some((a: any) => a.id === id)) throw new Error(`账号 ${id} 已存在`)
    if (!label) throw new Error('账号名称不能为空')
    const home = String(input.home ?? '').trim()
    if (!home || !isAbsolute(home)) throw new Error('GROK_HOME 必须是绝对路径')
    const usageId = id.replace(/[^a-z0-9]+/gi, '_').toUpperCase()
    next.accounts.push({ id, label: label.slice(0, 60), home, active: next.accounts.length === 0, usageRef: `GROK_BUILD_OAUTH_${usageId}` })
    return next
  }
  const id = String(input?.id ?? '')
  const index = next.accounts.findIndex((a: any) => a.id === id)
  if (index < 0) throw new Error(`账号 ${id} 不存在`)
  if (action === 'activate') {
    for (const a of next.accounts) a.active = a.id === id
    return next
  }
  if (action === 'rename') {
    const label = String(input.label ?? '').trim()
    if (!label) throw new Error('账号名不能为空')
    next.accounts[index].label = label.slice(0, 60)
    next.accounts[index].autoLabel = false
    return next
  }
  if (action === 'remove') {
    const wasActive = next.accounts[index].active
    next.accounts.splice(index, 1)
    if (wasActive && next.accounts.length > 0) next.accounts[0].active = true
    return next
  }
  throw new Error('未知账号操作')
}
