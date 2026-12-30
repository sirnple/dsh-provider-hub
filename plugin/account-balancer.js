/**
 * Session-sticky round-robin load balancing across the accounts of one provider.
 *
 * Two independent pieces live here:
 *
 * 1. Host runtime balancing: `selectBalancedAccount()` spreads brand-new sessions
 *    over the ready accounts of one provider with a persistent per-provider
 *    cursor (`$DSH_HOME/provider-load-balance.json`) and keeps every later call
 *    of the same session on its first account (session affinity, so the vendor
 *    prompt cache of that account keeps hitting).
 *
 * 2. Launch helpers for the three ACP proxy processes. Every new proxy process
 *    is one new agent session, so the proxy reads the provider's account store
 *    from disk, advances the same round-robin cursor and returns the child
 *    process environment / arguments for the selected account. When the
 *    provider's `loadBalance` switch is not `true`, or fewer than two accounts
 *    are ready, the helpers return the caller's `env` and `args` references
 *    untouched so the legacy single-account launch stays byte-for-byte equal.
 *
 * This module never reads or stores credentials: only public account ids,
 * isolation directories and usage ledger refs.
 */
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { atomicWriteJsonSync, sleepSync } from './lib/core/fs-atomic.js'
import { resolveHostDshHome, resolveHostHome } from './lib/core/paths.js'
import { isPidAlive } from './lib/core/process.js'
import { USAGE_ENV } from './usage-spool.js'

export const BALANCE_STATE_FILE = 'provider-load-balance.json'
export const GOOGLE_AGENT_PROVIDER = 'google-ai-plan'
export const GROK_AGENT_PROVIDER = 'grok-build'
export const EXTERNAL_AGENT_PROVIDERS = Object.freeze([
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
])
export const GOOGLE_SYSTEM_USAGE_REF = 'GOOGLE_AI_PLAN_SYSTEM'
export const GROK_USAGE_REF = 'GROK_BUILD_OAUTH'
/** Upper bound of session -> account bindings kept in memory (LRU eviction). */
export const MAX_SESSION_BINDINGS = 4096

const PROVIDER_STORE_FILES = Object.freeze({
  google: 'provider-google-accounts.json',
  grok: 'provider-agent-accounts.json',
  external: 'provider-external-agents.json',
})

const GOOGLE_STORE_PROVIDER = GOOGLE_AGENT_PROVIDER

/** Minimal mirror of `external-agents.js` EXTERNAL_AGENT_SPECS isolation/auth data. */
const EXTERNAL_SPEC_RULES = Object.freeze({
  'github-copilot': Object.freeze({
    isolation: Object.freeze({ mode: 'env', envVar: 'COPILOT_HOME', defaultSubdir: '.copilot' }),
    authMarkers: Object.freeze(['config.json', 'hosts.json', 'auth.json']),
    identityKind: 'copilot',
  }),
  codebuddy: Object.freeze({
    isolation: Object.freeze({ mode: 'env-home', envVar: 'CODEBUDDY_CONFIG_DIR', defaultSubdir: '.codebuddy' }),
    authMarkers: Object.freeze(['settings.json', 'auth.json']),
    identityKind: 'generic',
    codebuddyAuth: true,
  }),
  kiro: Object.freeze({
    isolation: Object.freeze({ mode: 'env', envVar: 'KIRO_HOME', defaultSubdir: '.kiro' }),
    authMarkers: Object.freeze(['auth.db', 'data.sqlite3']),
    identityKind: 'generic',
  }),
  devin: Object.freeze({
    isolation: Object.freeze({ mode: 'xdg-data', envVar: 'XDG_DATA_HOME', winEnvVar: 'APPDATA', defaultSubdir: '.local/share/devin', markerPrefix: 'devin' }),
    authMarkers: Object.freeze(['credentials.toml']),
    identityKind: 'generic',
  }),
  qoder: Object.freeze({
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.qoder' }),
    authMarkers: Object.freeze(['.qoder/auth.json', 'auth.json']),
    identityKind: 'generic',
  }),
  auggie: Object.freeze({
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.augment' }),
    authMarkers: Object.freeze(['.augment/session.json', '.augment/auth.json']),
    identityKind: 'generic',
  }),
  amp: Object.freeze({
    isolation: Object.freeze({ mode: 'xdg-data', envVar: 'XDG_DATA_HOME', defaultSubdir: '.local/share/amp', markerPrefix: 'amp' }),
    authMarkers: Object.freeze(['secrets.json']),
    identityKind: 'generic',
  }),
  'factory-droid': Object.freeze({
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.factory' }),
    authMarkers: Object.freeze(['.factory/auth.json', '.factory/config.json']),
    identityKind: 'generic',
  }),
  junie: Object.freeze({
    isolation: Object.freeze({ mode: 'home', defaultSubdir: '.junie' }),
    authMarkers: Object.freeze(['.junie/auth.json', '.junie/config.json']),
    identityKind: 'generic',
  }),
  'muse-code': Object.freeze({
    isolation: Object.freeze({ mode: 'home-xdg-config', defaultSubdir: '.config/muse' }),
    authMarkers: Object.freeze(['.config/muse/auth.json', 'muse/auth.json', '.muse/auth.json', '.muse/config.json']),
    identityKind: 'generic',
  }),
})

// ---------------------------------------------------------------------------
// Host-visible home and DSH_HOME resolution
// ---------------------------------------------------------------------------

/**
 * Real operating-system home directory. `os.userInfo()` ignores HOME/USERPROFILE
 * overrides, so this stays the host home even inside an isolated ACP proxy
 * process whose profile environment points HOME/USERPROFILE at an account dir.
 */
function hostHome() {
  return resolveHostHome()
}

/** `$DSH_HOME` when set, otherwise `<real host home>/.dsh`. */
export function resolveDshHome(env = process.env) {
  return resolveHostDshHome(env)
}

/** Absolute path of the persistent round-robin cursor store. */
export function balanceStatePath(env = process.env) {
  return join(resolveDshHome(env), BALANCE_STATE_FILE)
}

// ---------------------------------------------------------------------------
// Session affinity (in-memory LRU)
// ---------------------------------------------------------------------------

/** sessionId -> Map<providerId, accountId>; Map order is least- to most-recently used. */
const sessionBindings = new Map()

function normalizeSessionId(sessionId) {
  if (typeof sessionId === 'string') return sessionId.length > 0 ? sessionId : undefined
  if (typeof sessionId === 'number' && Number.isFinite(sessionId)) return String(sessionId)
  return undefined
}

function touchSession(sessionId) {
  const bindings = sessionBindings.get(sessionId)
  if (bindings === undefined) return undefined
  sessionBindings.delete(sessionId)
  sessionBindings.set(sessionId, bindings)
  return bindings
}

/** Account id bound to this provider + session, or undefined. Refreshes LRU order. */
export function getSessionBinding(providerId, sessionId) {
  if (typeof providerId !== 'string' || providerId.length === 0) return undefined
  const session = normalizeSessionId(sessionId)
  if (session === undefined) return undefined
  return touchSession(session)?.get(providerId)
}

/** Bind a session to an account for one provider; evicts the oldest session past the cap. */
export function setSessionBinding(providerId, sessionId, accountId) {
  if (typeof providerId !== 'string' || providerId.length === 0) return false
  const session = normalizeSessionId(sessionId)
  if (session === undefined || accountId === undefined || accountId === null) return false
  const existing = sessionBindings.get(session)
  const bindings = existing ?? new Map()
  if (existing !== undefined) sessionBindings.delete(session)
  bindings.set(providerId, accountId)
  sessionBindings.set(session, bindings)
  while (sessionBindings.size > MAX_SESSION_BINDINGS) {
    const oldest = sessionBindings.keys().next().value
    if (oldest === undefined) break
    sessionBindings.delete(oldest)
  }
  return true
}

/** Drop every provider binding of one session. Returns true when a binding existed. */
export function clearSessionBinding(sessionId) {
  const session = normalizeSessionId(sessionId)
  if (session === undefined) return false
  return sessionBindings.delete(session)
}

/** Number of sessions currently holding at least one binding. */
export function sessionBindingCount() {
  return sessionBindings.size
}

/** Drop all in-memory bindings (profile reload / tests). */
export function resetSessionBindings() {
  sessionBindings.clear()
  fallbackCursors.clear()
}

// ---------------------------------------------------------------------------
// Persistent round-robin cursor
// ---------------------------------------------------------------------------

const LOCK_STALE_MS = 5000
const LOCK_WAIT_MS = 5000
const LOCK_RETRY_MIN_MS = 4
const LOCK_RETRY_JITTER_MS = 8
/** Per-provider cursors used only while the state file cannot be written. */
const fallbackCursors = new Map()

function readBalanceState(file) {
  const state = { version: 1, cursors: {} }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw === null || typeof raw !== 'object' || raw.cursors === null || typeof raw.cursors !== 'object' || Array.isArray(raw.cursors)) return state
    for (const [providerId, value] of Object.entries(raw.cursors)) {
      if (typeof providerId === 'string' && providerId.length > 0 && Number.isInteger(value) && value >= 0) state.cursors[providerId] = value
    }
  } catch {}
  return state
}

/** Write JSON through a unique sibling temp file and atomic rename; never throws. */
function atomicWriteJson(file, value) {
  return atomicWriteJsonSync(file, value, { indent: 2, trailingNewline: true, throwOnError: false })
}

/** Parse lock file JSON; undefined when empty, corrupt or not an object. */
function parseLockRaw(raw) {
  try {
    const parsed = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {}
  return undefined
}

/**
 * Remove a lock only when its owner is provably gone: a live pid is never
 * reclaimed (even past LOCK_STALE_MS), a dead pid is reclaimed after a second
 * read confirms the file still holds the same bytes, and an empty/truncated
 * file is reclaimed only when it is older than LOCK_STALE_MS and unchanged.
 */
function reclaimStaleLock(lockFile) {
  let raw
  let stat
  try {
    raw = readFileSync(lockFile, 'utf8')
    stat = statSync(lockFile)
  } catch {
    return false
  }
  const parsed = parseLockRaw(raw)
  const pid = parsed !== undefined && Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed.pid : undefined
  if (pid !== undefined) {
    if (isPidAlive(pid)) return false
    try {
      // Re-check the exact content so a lock another waiter just created is not deleted.
      if (readFileSync(lockFile, 'utf8') !== raw) return false
      rmSync(lockFile, { force: true })
      return true
    } catch {
      return false
    }
  }
  if (Date.now() - stat.mtimeMs <= LOCK_STALE_MS) return false
  try {
    if (readFileSync(lockFile, 'utf8') !== raw) return false
    rmSync(lockFile, { force: true })
    return true
  } catch {
    return false
  }
}

/**
 * Run `task` while holding `<file>.lock` (O_EXCL create). Concurrent proxy
 * processes therefore read-modify-write the cursor one at a time. The lock file
 * records its owner pid and a per-acquisition token so a dead holder is
 * reclaimed immediately, a live holder is never evicted, and only the owner
 * removes its own lock. Waiting is bounded by LOCK_WAIT_MS with jittered
 * retries; contention and permission errors are retried and then reported to
 * the caller instead of silently running the task unlocked.
 */
function withBalanceLock(file, task) {
  mkdirSync(dirname(file), { recursive: true })
  const lockFile = `${file}.lock`
  const deadline = Date.now() + LOCK_WAIT_MS
  const token = randomUUID().slice(0, 12)
  let fd
  for (;;) {
    try {
      fd = openSync(lockFile, 'wx')
      break
    } catch (error) {
      const code = error?.code
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error
      if (reclaimStaleLock(lockFile)) continue
      if (Date.now() >= deadline) {
        throw new Error(`account-balancer: lock wait timed out after ${LOCK_WAIT_MS}ms: ${lockFile}`)
      }
      sleepSync(LOCK_RETRY_MIN_MS + Math.floor(Math.random() * LOCK_RETRY_JITTER_MS))
    }
  }
  let wroteLock = false
  try {
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }))
      wroteLock = true
    } catch {}
    return task()
  } finally {
    try { closeSync(fd) } catch {}
    try {
      const raw = readFileSync(lockFile, 'utf8')
      const parsed = parseLockRaw(raw)
      const own = parsed !== undefined && parsed.pid === process.pid && parsed.token === token
      if (own || (!wroteLock && raw.trim().length === 0)) unlinkSync(lockFile)
    } catch {}
  }
}

/**
 * Advance (and persist) the round-robin cursor of `providerId` and return the
 * selected index in `[0, count)`. -1 when `providerId` is empty or `count <= 0`.
 * The returned index is always valid even if the state file cannot be written;
 * in that case the rotation continues from an in-memory cursor.
 */
export function nextBalancedIndex(providerId, count, env = process.env) {
  const provider = typeof providerId === 'string' ? providerId.trim() : ''
  const total = Number.isFinite(count) ? Math.floor(count) : 0
  if (provider.length === 0 || total <= 0) return -1
  const file = balanceStatePath(env)
  // Fallback cursors are scoped to the state file as well as the provider so
  // two DSH_HOME directories (or test zones) never share rotation state.
  const fallbackKey = `${file}\0${provider}`
  let chosen = -1
  const advance = () => {
    const state = readBalanceState(file)
    const remembered = fallbackCursors.get(fallbackKey)
    const raw = fallbackCursors.has(fallbackKey) ? remembered : state.cursors[provider]
    const start = Number.isInteger(raw) && raw >= 0 ? raw % total : 0
    const next = (start + 1) % total
    state.version = 1
    state.cursors[provider] = next
    state.updatedAt = Date.now()
    let persisted = false
    try { persisted = atomicWriteJson(file, state) } catch { persisted = false }
    if (persisted) fallbackCursors.delete(fallbackKey)
    else fallbackCursors.set(fallbackKey, next)
    chosen = start
  }
  try {
    withBalanceLock(file, advance)
  } catch {
    // State directory unreachable (for example DSH_HOME is not writable): keep
    // rotating in memory so new sessions still spread across accounts.
    const remembered = fallbackCursors.get(fallbackKey)
    const start = Number.isInteger(remembered) && remembered >= 0 ? remembered % total : 0
    fallbackCursors.set(fallbackKey, (start + 1) % total)
    chosen = start
  }
  return chosen
}

// ---------------------------------------------------------------------------
// Host runtime selection
// ---------------------------------------------------------------------------

function normalizeIndex(index, count) {
  if (!Number.isInteger(index) || count <= 0) return 0
  return ((index % count) + count) % count
}

function isReadyAccount(account) {
  if (account === null || typeof account !== 'object') return false
  if (account.ready === false || account.disabled === true || account.enabled === false) return false
  return true
}

function accountKey(account) {
  if (account.id === undefined || account.id === null) return ''
  return String(account.id)
}

function selectionResult({ providerId, accounts, account, mode, reason, available, sticky = false, cursor }) {
  const base = {
    providerId,
    account: account ?? undefined,
    accountId: account === undefined ? undefined : account.id,
    index: account === undefined ? -1 : accounts.indexOf(account),
    mode,
    reason,
    balanced: mode === 'balanced' || mode === 'sticky',
    sticky,
    availableCount: available.length,
    availableIds: available.map(entry => entry.id),
  }
  if (cursor !== undefined) base.cursor = cursor
  return base
}

/**
 * Pick the account for one request / new session of `providerId`.
 *
 * - `loadBalance !== true` or fewer than two ready accounts: the active account
 *   is returned when usable (strict legacy behaviour); otherwise the first ready
 *   account, then the active / first account as a last resort.
 * - `loadBalance === true` with at least two ready accounts: an existing
 *   `sessionId -> accountId` binding wins (same session, same account); a new
 *   session advances the persistent per-provider round-robin cursor and stores
 *   its binding (bounded LRU, see MAX_SESSION_BINDINGS).
 * - `excludeIds` removes failed accounts (failover): an excluded bound account
 *   or active account is skipped and the next ready account is chosen instead.
 *
 * @param {object} options
 * @param {string} options.providerId provider key used for the cursor and binding
 * @param {object[]} options.accounts account objects; `id` is required, `ready === false` / `disabled === true` / `enabled === false` mark unusable entries
 * @param {string|number} [options.activeId] currently active account id
 * @param {boolean} [options.loadBalance] provider switch; only `true` enables balancing
 * @param {string|number} [options.sessionId] session id used for sticky affinity
 * @param {Iterable<string|number>|string|number} [options.excludeIds] failed account ids to skip
 * @param {object} [options.env] environment providing DSH_HOME for the cursor store
 * @param {object} [options.storeEnv] alias of `env`
 */
export function selectBalancedAccount(options = {}) {
  const {
    providerId,
    accounts: inputAccounts,
    activeId,
    loadBalance,
    sessionId,
    excludeIds,
    env,
    storeEnv,
  } = options ?? {}
  const provider = typeof providerId === 'string' ? providerId.trim() : ''
  const storeEnvironment = env ?? storeEnv ?? process.env
  const accounts = Array.isArray(inputAccounts) ? inputAccounts.filter(account => account !== null && typeof account === 'object') : []
  const excluded = new Set()
  if (typeof excludeIds === 'string' || typeof excludeIds === 'number') {
    excluded.add(String(excludeIds))
  } else if (excludeIds !== null && excludeIds !== undefined && typeof excludeIds !== 'string' && typeof excludeIds[Symbol.iterator] === 'function') {
    for (const id of excludeIds) if (id !== null && id !== undefined) excluded.add(String(id))
  }
  const active = activeId === undefined || activeId === null
    ? undefined
    : accounts.find(account => accountKey(account).length > 0 && accountKey(account) === String(activeId))
  const available = accounts.filter(account => {
    const id = accountKey(account)
    return id.length > 0 && !excluded.has(id) && isReadyAccount(account)
  })

  if (available.length === 0) {
    const fallback = active ?? accounts[0]
    if (fallback === undefined) {
      return selectionResult({ providerId: provider, accounts, account: undefined, mode: 'none', reason: 'no-accounts', available })
    }
    return selectionResult({
      providerId: provider,
      accounts,
      account: fallback,
      mode: fallback === active ? 'active' : 'fallback',
      reason: fallback === active ? (loadBalance === true ? 'no-ready-accounts' : 'load-balance-off') : 'no-ready-accounts',
      available,
    })
  }

  if (loadBalance !== true || available.length < 2) {
    const activeUsable = active !== undefined && available.includes(active)
    if (activeUsable) {
      return selectionResult({
        providerId: provider,
        accounts,
        account: active,
        mode: 'active',
        reason: loadBalance === true ? 'single-ready-account' : 'load-balance-off',
        available,
      })
    }
    const reason = active === undefined
      ? 'active-missing'
      : excluded.has(accountKey(active)) ? 'active-excluded' : 'active-not-ready'
    return selectionResult({ providerId: provider, accounts, account: available[0], mode: 'fallback', reason, available })
  }

  const session = normalizeSessionId(sessionId)
  if (provider.length > 0 && session !== undefined) {
    const bound = getSessionBinding(provider, session)
    if (bound !== undefined && bound !== null) {
      const boundAccount = available.find(account => accountKey(account) === String(bound))
      if (boundAccount !== undefined) {
        return selectionResult({
          providerId: provider,
          accounts,
          account: boundAccount,
          mode: 'sticky',
          reason: 'session-binding',
          available,
          sticky: true,
        })
      }
    }
  }

  const cursor = nextBalancedIndex(provider.length > 0 ? provider : 'default', available.length, storeEnvironment)
  const chosen = available[normalizeIndex(cursor, available.length)]
  if (provider.length > 0 && session !== undefined) setSessionBinding(provider, session, chosen.id)
  return selectionResult({
    providerId: provider,
    accounts,
    account: chosen,
    mode: 'balanced',
    reason: 'round-robin',
    available,
    cursor,
  })
}

// ---------------------------------------------------------------------------
// Disk store readers (used by the ACP proxies; raw JSON, tolerant of bad input)
// ---------------------------------------------------------------------------

function readRawStore(fileName, env) {
  try {
    const raw = JSON.parse(readFileSync(join(resolveDshHome(env), fileName), 'utf8'))
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : undefined
  } catch {
    return undefined
  }
}

function validAccount(raw) {
  return raw !== null && typeof raw === 'object' && raw.id !== undefined && raw.id !== null && String(raw.id).length > 0
}

/**
 * Raw view of `provider-google-accounts.json` for the Antigravity provider.
 * `loadBalance` is read from the top level or from
 * `providers['google-ai-plan'].loadBalance`, and only boolean `true` enables it.
 */
export function readGoogleBalanceState(env = process.env) {
  const raw = readRawStore(PROVIDER_STORE_FILES.google, env)
  const accounts = Array.isArray(raw?.accounts) ? raw.accounts.filter(validAccount).map(account => ({ ...account })) : []
  const loadBalance = raw?.loadBalance === true || raw?.providers?.[GOOGLE_STORE_PROVIDER]?.loadBalance === true
  const activeId = typeof raw?.active === 'string' ? raw.active : ''
  return { exists: raw !== undefined, loadBalance, accounts, activeId }
}

/** Raw view of `provider-agent-accounts.json` for Grok Build. */
export function readGrokBalanceState(env = process.env) {
  const raw = readRawStore(PROVIDER_STORE_FILES.grok, env)
  const accounts = Array.isArray(raw?.accounts)
    ? raw.accounts.filter(account => validAccount(account) && typeof account.home === 'string' && account.home.trim().length > 0).map(account => ({ ...account }))
    : []
  const loadBalance = raw?.loadBalance === true || raw?.providers?.[GROK_AGENT_PROVIDER]?.loadBalance === true
  const activeId = typeof raw?.active === 'string' ? raw.active : ''
  return { exists: raw !== undefined, loadBalance, accounts, activeId }
}

/** Raw view of one provider entry in `provider-external-agents.json`. */
export function readExternalBalanceState(providerId, env = process.env) {
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  const raw = readRawStore(PROVIDER_STORE_FILES.external, env)
  const entry = id.length > 0 && raw?.providers !== null && typeof raw?.providers === 'object' ? raw.providers[id] : undefined
  const accounts = Array.isArray(entry?.accounts) ? entry.accounts.filter(validAccount).map(account => ({ ...account })) : []
  const loadBalance = entry !== null && typeof entry === 'object' && entry.loadBalance === true
  const activeId = typeof entry?.active === 'string' ? entry.active : ''
  return { exists: entry !== undefined, providerId: id, enabled: entry?.enabled !== false, loadBalance, accounts, activeId }
}

// ---------------------------------------------------------------------------
// Antigravity (google-ai-plan / agy) launch helper
// ---------------------------------------------------------------------------

/** Stable usage ledger ref of one Antigravity account (mirrors google-agent.js). */
export function googleUsageRef(id) {
  return id === 'system' || id === 'google-host'
    ? GOOGLE_SYSTEM_USAGE_REF
    : `GOOGLE_AI_PLAN_${String(id).replace(/[^a-z0-9]+/gi, '_').toUpperCase()}`
}

function isGoogleAccountReady(account) {
  if (account.ready === false) return false
  const dir = typeof account.dir === 'string' ? account.dir.trim() : ''
  // Host-synced accounts (`dir === ''`) use the host login kept in sync by google-agent.js.
  if (dir.length === 0) return true
  // Isolated accounts are committed only after `agy login --status` succeeds and their
  // directory is removed together with the account; a missing directory means logged out.
  try {
    return statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function googleDirectoryArgs(args, dir) {
  const kept = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--gemini-dir' || arg === '--app-data-dir') {
      index += 1
      continue
    }
    if (typeof arg === 'string' && (arg.startsWith('--gemini-dir=') || arg.startsWith('--app-data-dir='))) continue
    kept.push(arg)
  }
  if (dir.length === 0) return kept
  return [...kept, '--gemini-dir', join(dir, '.gemini'), '--app-data-dir', 'antigravity-cli']
}

/**
 * Resolve the Antigravity account for one new `agy-acp-proxy.js` process.
 *
 * Balanced result: `env` is a copy of the proxy environment whose HOME /
 * USERPROFILE / ANTIGRAVITY_GEMINI_DIR / ANTIGRAVITY_APP_DATA_DIR /
 * AGY_CLI_FORCE_FILE_TOKEN_STORAGE and USAGE_ENV.ref describe the selected
 * account, and `args` carries the matching `--gemini-dir` / `--app-data-dir`
 * flags (none for the host-synced account). Not balanced: the original `env`
 * and `args` are returned by reference.
 */
export function applyGoogleLoadBalance({ args = [], env = process.env } = {}) {
  const baseArgs = Array.isArray(args) ? args : []
  const baseEnv = env ?? process.env
  const state = readGoogleBalanceState(baseEnv)
  const unchanged = {
    providerId: GOOGLE_AGENT_PROVIDER,
    balanced: false,
    account: undefined,
    accountId: undefined,
    usageRef: undefined,
    env: baseEnv,
    args: baseArgs,
    index: -1,
    readyCount: 0,
  }
  if (state.loadBalance !== true) return { ...unchanged, readyCount: 0 }
  const ready = state.accounts.filter(account => isGoogleAccountReady(account))
  if (ready.length < 2) return { ...unchanged, readyCount: ready.length }

  const index = normalizeIndex(nextBalancedIndex(GOOGLE_AGENT_PROVIDER, ready.length, baseEnv), ready.length)
  const account = ready[index]
  const active = state.accounts.find(entry => entry.id === state.activeId) ?? state.accounts[0]
  const nextEnv = { ...baseEnv }

  // The proxy process inherited the profile env of the store's active account.
  // Undo its isolation variables first, then apply the selected account's ones.
  const activeDir = typeof active?.dir === 'string' ? active.dir.trim() : ''
  if (activeDir.length > 0) {
    const home = hostHome()
    nextEnv.HOME = home
    nextEnv.USERPROFILE = home
    delete nextEnv.ANTIGRAVITY_GEMINI_DIR
    delete nextEnv.ANTIGRAVITY_APP_DATA_DIR
    delete nextEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE
  }
  const dir = typeof account.dir === 'string' ? account.dir.trim() : ''
  if (dir.length > 0) {
    nextEnv.HOME = dir
    nextEnv.USERPROFILE = dir
    nextEnv.ANTIGRAVITY_GEMINI_DIR = join(dir, '.gemini')
    nextEnv.ANTIGRAVITY_APP_DATA_DIR = join(dir, '.app')
    nextEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
  }
  const usageRef = typeof account.usageRef === 'string' && account.usageRef.length > 0
    ? account.usageRef
    : googleUsageRef(account.id)
  nextEnv[USAGE_ENV.ref] = usageRef
  return {
    providerId: GOOGLE_AGENT_PROVIDER,
    balanced: true,
    account,
    accountId: account.id,
    usageRef,
    env: nextEnv,
    args: googleDirectoryArgs(baseArgs, dir),
    index,
    readyCount: ready.length,
  }
}

// ---------------------------------------------------------------------------
// Grok Build launch helper
// ---------------------------------------------------------------------------

function isGrokAccountReady(account) {
  if (account.ready === false) return false
  const home = typeof account.home === 'string' ? account.home.trim() : ''
  if (home.length === 0) return false
  try {
    const stat = statSync(join(home, 'auth.json'))
    return stat.isFile() && stat.size > 0
  } catch {
    return false
  }
}

/**
 * Resolve the Grok Build account for one new `grok-acp-proxy.js` process.
 * Balanced result: `env` is a copy with `GROK_HOME` pointing at the selected
 * account and `usageRef` is that account's ledger ref; `args` is unchanged.
 */
export function applyGrokLoadBalance({ args = [], env = process.env } = {}) {
  const baseArgs = Array.isArray(args) ? args : []
  const baseEnv = env ?? process.env
  const state = readGrokBalanceState(baseEnv)
  const unchanged = {
    providerId: GROK_AGENT_PROVIDER,
    balanced: false,
    account: undefined,
    accountId: undefined,
    usageRef: undefined,
    env: baseEnv,
    args: baseArgs,
    index: -1,
    readyCount: 0,
  }
  if (state.loadBalance !== true) return unchanged
  const ready = state.accounts.filter(account => isGrokAccountReady(account))
  if (ready.length < 2) return { ...unchanged, readyCount: ready.length }

  const index = normalizeIndex(nextBalancedIndex(GROK_AGENT_PROVIDER, ready.length, baseEnv), ready.length)
  const account = ready[index]
  const usageRef = typeof account.usageRef === 'string' && account.usageRef.length > 0 ? account.usageRef : GROK_USAGE_REF
  return {
    providerId: GROK_AGENT_PROVIDER,
    balanced: true,
    account,
    accountId: account.id,
    usageRef,
    env: { ...baseEnv, GROK_HOME: account.home.trim() },
    args: baseArgs,
    index,
    readyCount: ready.length,
  }
}

// ---------------------------------------------------------------------------
// External Agent launch helper (provider-external-agents.json)
// ---------------------------------------------------------------------------

function isSyncedExternalAccount(account) {
  if (account === null || typeof account !== 'object') return true
  const home = typeof account.home === 'string' ? account.home.trim() : ''
  return account.source === 'synced' || account.system === true || home.length === 0
}

function externalIsolationEnv(rule, account, platform = process.platform) {
  if (!account || isSyncedExternalAccount(account)) return {}
  const home = account.home.trim()
  const iso = rule.isolation
  if (!iso) return {}
  if (iso.mode === 'env' && iso.envVar) return { [iso.envVar]: home }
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
  if (iso.mode === 'env-home' && iso.envVar) {
    const out = { [iso.envVar]: home, HOME: home, USERPROFILE: home }
    if (platform === 'win32') {
      // CodeBuddy derives its auth dir from os.homedir()/AppData/Local and writes
      // caches/logs through LOCALAPPDATA & APPDATA; isolate both on Windows.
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
  if (iso.mode === 'home') return { HOME: home, USERPROFILE: home }
  if (iso.mode === 'home-xdg-config') return { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config') }
  return {}
}

function defaultExternalAccountDirectory(rule, hostEnv, platform) {
  const iso = rule.isolation
  if (!iso) return undefined
  if ((iso.mode === 'env' || iso.mode === 'env-home') && iso.envVar && typeof hostEnv[iso.envVar] === 'string' && hostEnv[iso.envVar].trim()) {
    return hostEnv[iso.envVar].trim()
  }
  if (iso.mode === 'xdg-data' && platform === 'win32' && iso.winEnvVar && hostEnv[iso.winEnvVar]) {
    return join(hostEnv[iso.winEnvVar], iso.markerPrefix || '')
  }
  if (iso.mode === 'xdg-data' && hostEnv.XDG_DATA_HOME) return join(hostEnv.XDG_DATA_HOME, iso.markerPrefix || '')
  return iso.defaultSubdir ? join(hostHome(), iso.defaultSubdir) : undefined
}

function externalMarkerBase(rule, account, hostEnv, platform) {
  if (!account || isSyncedExternalAccount(account)) return defaultExternalAccountDirectory(rule, hostEnv, platform)
  const home = account.home.trim()
  return rule.isolation?.markerPrefix ? join(home, rule.isolation.markerPrefix) : home
}

function codebuddyAuthDirectory(account, hostEnv, platform) {
  const baseHome = !account || isSyncedExternalAccount(account)
    ? (hostEnv.USERPROFILE || hostEnv.HOME || hostHome())
    : account.home.trim()
  if (!baseHome) return undefined
  if (platform === 'win32') return join(baseHome, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  if (platform === 'darwin') return join(baseHome, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  return join(baseHome, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
}

/** Disk readiness heuristic mirroring `inspectExternalAccountAuth()` (no secrets read). */
function isExternalAccountReady(rule, account, hostEnv, platform) {
  if (account.ready === false) return false
  if (rule.custom === true) {
    // Custom ACP Agents have no fixed auth markers: a host-synced account is
    // always ready and an isolated account is ready once its home dir exists.
    if (isSyncedExternalAccount(account)) return true
    const home = typeof account.home === 'string' ? account.home.trim() : ''
    if (!home) return false
    try {
      return statSync(home).isDirectory()
    } catch {
      return false
    }
  }
  const baseDir = externalMarkerBase(rule, account, hostEnv, platform)
  if (!baseDir) return false
  let authPresent = false
  for (const marker of rule.authMarkers ?? []) {
    try {
      if (statSync(join(baseDir, marker)).size > 0) {
        authPresent = true
        break
      }
    } catch {}
  }
  if (!authPresent && rule.codebuddyAuth === true) {
    // CodeBuddy stores its login session outside the config dir; same check as external-agents.js.
    const authDir = codebuddyAuthDirectory(account, hostEnv, platform)
    if (authDir) {
      try {
        const files = readdirSync(authDir)
        for (const name of files) {
          // CodeBuddy auth files are named `<authentication-id>.info`, and the
          // installed provider id can contain dots, e.g.
          // `Tencent-Cloud.coding-copilot.info`. Reject only dotfiles and
          // unrelated extensions; dots inside the stem are valid.
          if (!/^[^.][^/\\]*\.info$/i.test(name)) continue
          // Ignore timestamped backup copies such as `abc123.2026-12-28.info`;
          // the live file's dotted stem is a product identity.
          if (/\.\d{4}-\d{2}-\d{2}(?:[._-]\d+)*\.info$/i.test(name)) continue
          if (files.some(entry => entry === `${name}.logout` || entry === `${name.slice(0, -5)}.logout`)) continue
          try {
            if (statSync(join(authDir, name)).size > 0) {
              authPresent = true
              break
            }
          } catch {}
        }
      } catch {}
    }
  }
  if (!authPresent && rule.identityKind === 'copilot') {
    try {
      const parsed = JSON.parse(readFileSync(join(baseDir, 'config.json'), 'utf8'))
      const login = typeof parsed?.last_logged_in_user?.login === 'string'
        ? parsed.last_logged_in_user.login.trim()
        : typeof parsed?.logged_in_users?.[0]?.login === 'string'
          ? parsed.logged_in_users[0].login.trim()
          : ''
      if (login.length > 0) authPresent = true
    } catch {}
  }
  return authPresent
}

/** Ledger ref of one external account (mirrors external-agents.js usageRefForExternalAccount). */
export function externalUsageRef(providerId, account) {
  if (typeof account?.usageRef === 'string' && account.usageRef.length > 0) return account.usageRef
  const accountId = isSyncedExternalAccount(account) ? 'system' : account.id
  const prefix = String(providerId).replace(/[^a-z0-9]+/gi, '_').toUpperCase()
  const suffix = String(accountId ?? 'system').replace(/[^a-z0-9]+/gi, '_').toUpperCase()
  return `${prefix}_AGENT_${suffix}`
}

/** Host environment reconstructed from the active isolated account's profile env. */
function externalHostEnv(baseEnv, activeAccount, rule, platform) {
  const host = { ...baseEnv }
  const iso = externalIsolationEnv(rule, activeAccount, platform)
  const home = hostHome()
  for (const [key, value] of Object.entries(iso)) {
    if (host[key] !== value) continue
    if (key === 'HOME' || key === 'USERPROFILE') host[key] = home
    else if (key === 'LOCALAPPDATA') host[key] = join(home, 'AppData', 'Local')
    else if (key === 'APPDATA') host[key] = join(home, 'AppData', 'Roaming')
    else delete host[key]
  }
  return host
}

/**
 * Resolve the account of one external Agent Provider for a new
 * `external-acp-proxy.js` process. Balanced result: `env` is a copy where the
 * selected account's isolation variables (COPILOT_HOME, CODEBUDDY_CONFIG_DIR,
 * KIRO_HOME, XDG_DATA_HOME, APPDATA, LOCALAPPDATA, HOME, USERPROFILE,
 * XDG_CONFIG_HOME as the provider requires) and USAGE_ENV.ref describe that
 * account. Not balanced: the original `env` and `args` are returned by reference.
 */
export function applyExternalLoadBalance({ providerId, args = [], env = process.env, platform = process.platform } = {}) {
  const baseArgs = Array.isArray(args) ? args : []
  const baseEnv = env ?? process.env
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  let rule = EXTERNAL_AGENT_PROVIDERS.includes(id) ? EXTERNAL_SPEC_RULES[id] : undefined
  if (rule === undefined && id.length > 0) {
    // Dynamic isolation rule for a stored custom ACP Agent provider.
    const raw = readRawStore(PROVIDER_STORE_FILES.external, baseEnv)
    const customEntry = raw?.providers !== null && typeof raw?.providers === 'object' ? raw.providers[id] : undefined
    if (customEntry !== null && typeof customEntry === 'object' && customEntry.custom === true && customEntry.loadBalance === true) {
      const rawMode = customEntry.isolation?.mode
      const mode = rawMode === undefined || rawMode === null || String(rawMode).trim() === ''
        ? 'home-full'
        : String(rawMode).trim()
      const envVar = typeof customEntry.isolation?.envVar === 'string' ? customEntry.isolation.envVar.trim() : ''
      if (mode === 'home-full' || mode === 'home' || (mode === 'env' && envVar.length > 0)) {
        rule = {
          custom: true,
          isolation: { mode, envVar: mode === 'env' ? envVar : '', defaultSubdir: '' },
          authMarkers: [],
        }
      }
    }
  }
  const unchanged = {
    providerId: id,
    balanced: false,
    account: undefined,
    accountId: undefined,
    usageRef: undefined,
    env: baseEnv,
    args: baseArgs,
    index: -1,
    readyCount: 0,
  }
  if (rule === undefined) return unchanged
  const state = readExternalBalanceState(id, baseEnv)
  if (state.loadBalance !== true) return unchanged

  const active = state.accounts.find(entry => String(entry.id) === String(state.activeId)) ?? state.accounts[0]
  const hostEnv = externalHostEnv(baseEnv, active, rule, platform)
  const ready = state.accounts.filter(account => isExternalAccountReady(rule, account, hostEnv, platform))
  if (ready.length < 2) return { ...unchanged, readyCount: ready.length }

  const index = normalizeIndex(nextBalancedIndex(id, ready.length, baseEnv), ready.length)
  const account = ready[index]
  const home = hostHome()
  const nextEnv = { ...baseEnv }

  // Undo the active account's profile isolation variables, then apply the selected account's.
  const activeIso = externalIsolationEnv(rule, active, platform)
  for (const [key, value] of Object.entries(activeIso)) {
    if (nextEnv[key] !== value) continue
    if (key === 'HOME' || key === 'USERPROFILE') nextEnv[key] = home
    else if (key === 'LOCALAPPDATA') nextEnv[key] = join(home, 'AppData', 'Local')
    else if (key === 'APPDATA') nextEnv[key] = join(home, 'AppData', 'Roaming')
    else delete nextEnv[key]
  }
  const selectedIso = externalIsolationEnv(rule, account, platform)
  for (const [key, value] of Object.entries(selectedIso)) nextEnv[key] = value

  const usageRef = externalUsageRef(id, account)
  nextEnv[USAGE_ENV.ref] = usageRef
  return {
    providerId: id,
    balanced: true,
    account,
    accountId: account.id,
    usageRef,
    env: nextEnv,
    args: baseArgs,
    index,
    readyCount: ready.length,
  }
}
