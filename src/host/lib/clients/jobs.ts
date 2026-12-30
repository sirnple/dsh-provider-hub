/**
 * Managed client jobs: staging cleanup, pending-cleanup retries, the
 * single-flight job map, installation / upgrade / uninstall / cancel pipelines
 * and the never-throwing POST action facade.
 */
import { randomUUID } from 'node:crypto'
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  AGENT_CLIENT_SPECS,
  AgentClientError,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  FORBIDDEN_CLIENT_PROVIDER_IDS,
  MAX_DOWNLOAD_BYTES,
  MAX_REDIRECTS,
  clientDir,
  clientsRoot,
  fail,
  loadClientState,
  normalizePreference,
  normalizeStateEntry,
  resolveClientCatalog,
  saveClientState,
  withProviderState,
} from './catalog.js'
import { extractArchiveSafelyAsync, normalizeArchiveEntryName, resolveWithin } from './archive.js'
import { allowedDownloadHosts, downloadOfficialFile } from './download.js'
import { defaultNpmRunner, inspectNpmInstall } from './npm-installer.js'
import {
  clearClientSystemVersionCache,
  getAgentClientStatus,
  listAgentClientsStatus,
  readActiveJson,
  verifySlotExecutable,
} from './detector.js'
import { atomicWriteJsonSync } from '../core/fs-atomic.js'
import { terminateChildTreeAsync } from '../core/process.js'

// ---------------------------------------------------------------------------
// Cleanup: stale staging dirs, old slots, pendingCleanup retries
// ---------------------------------------------------------------------------

/** Remove leftover `staging-*` directories that do not belong to a running job. */
export function cleanupStaleClientStaging({ env = process.env }: any = {}): string[] {
  const removed: string[] = []
  const root = clientsRoot(env)
  const keep = new Set<string>()
  for (const job of jobs.values()) {
    if (job.status === 'running' && typeof job.stageDir === 'string' && job.stageDir.length > 0) keep.add(resolve(job.stageDir))
  }
  let dirents
  try { dirents = readdirSync(root, { withFileTypes: true }) } catch { return removed }
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue
    const providerDir = join(root, dirent.name)
    let children
    try { children = readdirSync(providerDir, { withFileTypes: true }) } catch { continue }
    for (const child of children) {
      if (!child.isDirectory() || !child.name.startsWith('staging-')) continue
      const target = join(providerDir, child.name)
      if (keep.has(resolve(target))) continue
      try { rmSync(target, { recursive: true, force: true }); removed.push(target) } catch {}
    }
  }
  return removed
}

function versionSlotNames(providerDir: string): string[] {
  try {
    return readdirSync(join(providerDir, 'versions'), { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory() && /^[A-Za-z0-9._-]+$/.test(dirent.name) && dirent.name !== '.' && dirent.name !== '..')
      .map((dirent) => dirent.name)
  } catch {
    return []
  }
}

/** Best-effort removal of every version slot except keepSlotId; returns locked leftovers. */
function cleanupVersionSlots(providerDir: string, keepSlotId: unknown): string[] {
  const remaining: string[] = []
  for (const name of versionSlotNames(providerDir)) {
    if (typeof keepSlotId === 'string' && keepSlotId.length > 0 && name === keepSlotId) continue
    const target = join(providerDir, 'versions', name)
    try {
      rmSync(target, { recursive: true, force: true })
      if (existsSync(target)) remaining.push(name)
    } catch {
      remaining.push(name)
    }
  }
  return remaining
}

/** Retry pendingCleanup for one provider (or every provider with pending slots). */
export function retryPendingCleanup({ env = process.env, providerId }: any = {}): any {
  const state = loadClientState(env)
  const ids: string[] = providerId !== undefined ? [String(providerId).trim().toLowerCase()] : Object.keys(state.providers)
  let changed = false
  for (const id of ids) {
    const entry = state.providers[id]
    if (!entry || entry.pendingCleanup !== true) continue
    const providerDir = clientDir(id, env)
    const active = readActiveJson(providerDir)
    const keepSlotId = typeof active?.slotId === 'string' && /^[A-Za-z0-9._-]+$/.test(active.slotId) ? active.slotId : ''
    const remaining = cleanupVersionSlots(providerDir, keepSlotId)
    state.providers[id] = { ...entry, pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining }
    changed = true
  }
  if (changed) saveClientState(state, env)
  return state
}

// ---------------------------------------------------------------------------
// Jobs: single-flight per provider, progress, cancellation
// ---------------------------------------------------------------------------

export const jobs = new Map<string, any>()

export function snapshotJob(job: any): any {
  return {
    id: job.id,
    providerId: job.providerId,
    action: job.action,
    mode: job.mode,
    target: job.target,
    status: job.status,
    phase: job.phase,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt ?? null,
    bytesDownloaded: job.bytesDownloaded ?? 0,
    totalBytes: job.totalBytes ?? 0,
    percent: job.percent ?? 0,
    error: job.error ?? '',
    errorCode: job.errorCode ?? '',
    result: job.result ?? null,
    cancelRequested: job.cancelRequested === true,
    logs: Array.isArray(job.logs) ? [...job.logs] : [],
  }
}

function pushJobLog(job: any, line: unknown): void {
  if (!Array.isArray(job.logs)) job.logs = []
  const text = String(line ?? '').slice(0, 300)
  if (text.length === 0) return
  job.logs.push(text)
  if (job.logs.length > 20) job.logs.splice(0, job.logs.length - 20)
}

export function snapshotAgentClientJob(job: any): any {
  return job ? snapshotJob(job) : null
}

export function getAgentClientJobs(): any[] {
  return [...jobs.values()].map(snapshotJob)
}

export function getAgentClientJob(providerId: unknown): any {
  const job = jobs.get(String(providerId ?? '').trim().toLowerCase())
  return job ? snapshotJob(job) : null
}

/** Wait until the job for providerId (or a job id) settles or timeoutMs elapses. */
export async function waitForAgentClientJob(providerOrJobId: unknown, { timeoutMs = 120_000 }: any = {}): Promise<any> {
  const key = String(providerOrJobId ?? '')
  let job: any = jobs.get(key)
  if (!job) {
    for (const candidate of jobs.values()) if (candidate.id === key) { job = candidate; break }
  }
  if (!job) return null
  if (job.status !== 'running') return snapshotJob(job)
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      job.promise,
      new Promise((resolvePromise) => { timer = setTimeout(() => resolvePromise(snapshotJob(job)), Math.max(1, timeoutMs)) }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function terminateChildTree(child: any, platform: string = process.platform): Promise<void> {
  if (!child) return
  const pid = typeof child.pid === 'number' ? child.pid : undefined
  if (pid !== undefined && platform === 'win32') {
    // Asynchronous `taskkill /T /F`: the download/install job waits for the tree
    // without blocking the host event loop on a synchronous child process. The
    // helper terminates the direct child only after taskkill has walked the tree.
    await terminateChildTreeAsync(child, 'SIGTERM', { platform })
  } else if (pid !== undefined) {
    try { child.kill('SIGTERM') } catch {}
    await new Promise<void>((resolvePromise) => {
      let timer: NodeJS.Timeout | undefined
      const done = (): void => { if (timer !== undefined) clearTimeout(timer); resolvePromise() }
      timer = setTimeout(done, 1200)
      timer.unref?.()
      try { child.once?.('close', done) } catch { done() }
    })
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill?.() } catch {}
    }
  } else {
    try { child.kill?.() } catch {}
  }
}

async function notifyMutated(providerId: string, action: string, options: any, job?: any): Promise<void> {
  if (typeof options?.onMutated !== 'function') return
  try {
    await options.onMutated({ providerId, action, ...(job ? { job: snapshotJob(job) } : {}) })
  } catch {}
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => { setTimeout(resolvePromise, ms) })
}

async function cancelClientJob(providerId: string, options: any): Promise<any> {
  const job = jobs.get(providerId)
  if (!job || job.status !== 'running') return null
  job.cancelRequested = true
  job.updatedAt = Date.now()
  try { job.abortController?.abort() } catch {}
  const child = job.child
  if (child) await terminateChildTree(child, options.platform ?? process.platform)
  await Promise.race([job.promise, delay(5000)])
  return snapshotJob(job)
}

function startClientJob({ providerId, action, mode, target, options }: any): any {
  const existing = jobs.get(providerId)
  if (existing?.status === 'running') {
    throw fail(409, 'JOB_IN_PROGRESS', `${AGENT_CLIENT_SPECS[providerId].name} 已有进行中的任务（${existing.action}）`, { job: snapshotJob(existing) })
  }
  const now = Date.now()
  const id = `job-${providerId}-${now.toString(36)}-${randomUUID().slice(0, 8)}`
  const job: any = {
    id,
    providerId,
    action,
    mode,
    target,
    status: 'running',
    phase: 'prepare',
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    bytesDownloaded: 0,
    totalBytes: 0,
    percent: 0,
    error: '',
    errorCode: '',
    result: null,
    cancelRequested: false,
    abortController: new AbortController(),
    child: null,
    stageDir: '',
    logs: [],
    promise: null,
  }
  jobs.set(providerId, job)
  const jobOptions = { ...options }
  pushJobLog(job, `开始${mode === 'upgrade' ? '升级' : mode === 'takeover' ? '接管安装' : '安装'} ${AGENT_CLIENT_SPECS[providerId].name}（${mode}，target=${target}）`)
  job.promise = (async () => {
    let mutated = false
    try {
      await performClientJob(job, jobOptions)
      job.status = 'succeeded'
      job.phase = 'done'
      job.error = ''
      job.errorCode = ''
      pushJobLog(job, `任务完成：版本 ${job.result?.version ?? ''}，槽位 ${job.result?.slotId ?? ''}`)
      mutated = true
    } catch (error: any) {
      if ((error instanceof AgentClientError && error.code === 'CANCELLED') || job.cancelRequested) {
        job.status = 'cancelled'
        job.errorCode = 'CANCELLED'
        job.error = '任务已取消'
        pushJobLog(job, '任务已取消，已清理 staging 临时目录')
      } else {
        job.status = 'failed'
        job.errorCode = (error instanceof AgentClientError ? error.code : '') || 'JOB_FAILED'
        job.error = String(error?.message ?? error).slice(0, 800)
        pushJobLog(job, `任务失败（${job.errorCode}）：${job.error}`)
      }
    } finally {
      job.finishedAt = Date.now()
      job.updatedAt = job.finishedAt
      job.child = null
      job.abortController = null
    }
    if (mutated) await notifyMutated(job.providerId, job.action, jobOptions, job)
    return snapshotJob(job)
  })()
  job.promise.catch(() => {})
  return job
}

function normalizeBinaryCmd(cmd: unknown): string {
  const normalized = normalizeArchiveEntryName(String(cmd ?? ''))
  if (normalized.length === 0) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', '注册表缺少二进制入口文件名。')
  return normalized
}

function installSingleBinaryFile({ sourcePath, destinationDir, cmd, platform }: any): string {
  const normalized = normalizeBinaryCmd(cmd)
  if (normalized.includes('/')) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `单文件二进制入口不能包含子目录：${cmd}`)
  const target = resolveWithin(destinationDir, normalized)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(sourcePath, target)
  if (platform !== 'win32') { try { chmodSync(target, 0o755) } catch {} }
  return normalized
}

function buildBinaryActive({ installedRel, binary, catalog, integrityMode, integrityVerified, sha256, sha512 }: any): any {
  return {
    registryId: catalog.registryId,
    distribution: 'binary',
    launchMode: 'native',
    command: installedRel,
    shim: '',
    binName: basename(installedRel),
    argsPrefix: [],
    args: [...(binary.args ?? [])],
    env: { ...(binary.env ?? {}) },
    version: catalog.lockedVersion,
    adapterRegistryVersion: catalog.lockedVersion,
    archiveUrl: binary.archiveUrl,
    archiveKind: binary.archiveKind,
    integrityMode,
    integrityVerified,
    sha256,
    sha512: sha512 ?? '',
  }
}

async function performClientJob(job: any, options: any): Promise<void> {
  const { env = process.env, platform = process.platform, execPath = process.execPath } = options
  const providerId = job.providerId
  const spec = AGENT_CLIENT_SPECS[providerId]
  const catalog = resolveClientCatalog(options).find((row) => row.id === providerId)
  const providerDir = clientDir(providerId, env)
  const versionsDir = join(providerDir, 'versions')
  const stageDir = join(providerDir, `staging-${job.id}`)
  const abortSignal = job.abortController.signal
  const checkCancelled = (): void => {
    if (job.cancelRequested || abortSignal.aborted) throw fail(499, 'CANCELLED', '任务已取消')
  }
  try {
    if (!catalog || catalog.platformSupported !== true) throw fail(400, 'PLATFORM_UNSUPPORTED', catalog?.unsupportedReason || `当前平台不支持 ${spec.name}。`)
    mkdirSync(versionsDir, { recursive: true })
    rmSync(stageDir, { recursive: true, force: true })
    mkdirSync(stageDir, { recursive: true })
    job.stageDir = stageDir
    job.updatedAt = Date.now()
    pushJobLog(job, `创建 staging 目录：staging-${job.id}`)
    let active: any
    if (catalog.distribution === 'npm') {
      job.phase = 'install'
      job.updatedAt = Date.now()
      const packageName = catalog.npm.packageName
      const wantLatest = job.target === 'latest'
      const specText = wantLatest ? `${packageName}@latest` : `${packageName}@${catalog.lockedVersion}`
      job.npmSpec = specText
      pushJobLog(job, `npm install ${specText}（--prefix staging）`)
      const runner = typeof options.npmRunner === 'function' ? options.npmRunner : defaultNpmRunner
      await runner({
        spec: specText,
        prefix: stageDir,
        env,
        signal: abortSignal,
        onChild: (child: any) => { job.child = child },
        platform,
        execPath,
        providerId,
        packageName,
        requestedVersion: wantLatest ? 'latest' : catalog.lockedVersion,
        args: ['install', '--prefix', stageDir, '--no-audit', '--no-fund', '--loglevel=error', specText],
      })
      checkCancelled()
      pushJobLog(job, `npm install 完成：${specText}`)
      job.phase = 'verify-install'
      active = inspectNpmInstall(stageDir, spec, catalog)
      pushJobLog(job, `校验 npm 包 ${packageName}@${active.version}（launchMode=${active.launchMode}）`)
      active.requestedTarget = job.target
    } else {
      const binary = catalog.binary
      const archiveKind = binary.archiveKind
      const suffix = archiveKind === 'zip' ? '.zip' : archiveKind === 'tar.gz' ? '.tar.gz' : '.bin'
      const downloadPath = join(stageDir, `.download-${job.id.replace(/[^A-Za-z0-9._-]/g, '_')}${suffix}`)
      job.phase = 'download'
      job.bytesDownloaded = 0
      job.totalBytes = 0
      job.percent = 0
      job.updatedAt = Date.now()
      pushJobLog(job, `下载开始：${binary.archiveUrl}`)
      const download = await downloadOfficialFile({
        url: binary.archiveUrl,
        destPath: downloadPath,
        allowedHosts: allowedDownloadHosts(binary.archiveUrl),
        fetchImpl: options.fetchImpl ?? globalThis.fetch,
        allowTestHttp: options.allowTestHttp === true,
        maxBytes: options.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES,
        timeoutMs: options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
        maxRedirects: options.maxRedirects ?? MAX_REDIRECTS,
        signal: abortSignal,
        onProgress: (progress: any) => {
          job.bytesDownloaded = progress.bytesDownloaded
          job.totalBytes = progress.totalBytes
          job.percent = progress.percent
          job.updatedAt = Date.now()
        },
      })
      checkCancelled()
      job.phase = 'verify'
      job.updatedAt = Date.now()
      job.sha256 = download.sha256
      job.sha512 = download.sha512
      pushJobLog(job, `下载完成：${download.bytes} 字节，sha256=${download.sha256}，sha512=${download.sha512}`)
      let integrityMode = 'https-only'
      let integrityVerified = false
      if (typeof binary.sha512 === 'string' && binary.sha512.length > 0) {
        if (download.sha512.toLowerCase() !== binary.sha512.toLowerCase()) {
          throw fail(400, 'SHA512_MISMATCH', `SHA-512 校验失败：期望 ${binary.sha512}，实际 ${download.sha512}`)
        }
        integrityMode = 'sha512'
        integrityVerified = true
        pushJobLog(job, `SHA-512 校验通过：${download.sha512}`)
        if (typeof binary.sha256 === 'string' && binary.sha256.length > 0 && download.sha256.toLowerCase() !== binary.sha256.toLowerCase()) {
          throw fail(400, 'SHA256_MISMATCH', `SHA-256 校验失败：期望 ${binary.sha256}，实际 ${download.sha256}`)
        }
      } else if (typeof binary.sha256 === 'string' && binary.sha256.length > 0) {
        if (download.sha256.toLowerCase() !== binary.sha256.toLowerCase()) {
          throw fail(400, 'SHA256_MISMATCH', `SHA-256 校验失败：期望 ${binary.sha256}，实际 ${download.sha256}`)
        }
        integrityMode = 'sha256'
        integrityVerified = true
        pushJobLog(job, `SHA-256 校验通过：${download.sha256}`)
      } else {
        pushJobLog(job, `上游未提供 sha256/sha512，按 https-only 记录实际 sha256=${download.sha256}`)
      }
      job.phase = 'extract'
      job.updatedAt = Date.now()
      pushJobLog(job, archiveKind === 'single' ? `安装单文件二进制：${binary.cmd}` : `校验并解压 ${archiveKind} 归档到 staging`)
      let installedRel: string
      if (archiveKind === 'single') {
        installedRel = installSingleBinaryFile({ sourcePath: downloadPath, destinationDir: stageDir, cmd: binary.cmd, platform })
      } else {
        const extractor = typeof options.extractArchive === 'function' ? options.extractArchive : extractArchiveSafelyAsync
        await extractor({ archivePath: downloadPath, destinationDir: stageDir, kind: archiveKind, url: binary.archiveUrl, cmd: binary.cmd })
        checkCancelled()
        installedRel = normalizeBinaryCmd(binary.cmd)
      }
      try { rmSync(downloadPath, { force: true }) } catch {}
      active = buildBinaryActive({ installedRel, binary, catalog, integrityMode, integrityVerified, sha256: download.sha256, sha512: download.sha512 })
      if (platform !== 'win32') {
        const executablePath = resolveWithin(stageDir, active.command)
        try { chmodSync(executablePath, 0o755) } catch {}
      }
      pushJobLog(job, `解压/安装完成，入口 ${active.command}`)
      active.requestedTarget = job.target
    }
    checkCancelled()
    job.phase = 'verify-install'
    job.updatedAt = Date.now()
    verifySlotExecutable(stageDir, active)
    pushJobLog(job, `staging 可执行文件验收通过：${active.command}`)
    job.phase = 'activate'
    job.updatedAt = Date.now()
    const safeVersion = String(active.version || '0').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40)
    const slotId = `${catalog.distribution}-${safeVersion}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
    const slotDir = join(versionsDir, slotId)
    renameSync(stageDir, slotDir)
    job.stageDir = ''
    active.slotId = slotId
    active.installedAt = new Date().toISOString()
    verifySlotExecutable(slotDir, active)
    atomicWriteJsonSync(join(providerDir, 'active.json'), { version: 1, providerId, ...active }, { throwOnError: true })
    pushJobLog(job, `已原子切换到槽位 versions/${slotId}（版本 ${active.version}）`)
    job.phase = 'cleanup'
    job.updatedAt = Date.now()
    const state = loadClientState(env)
    const previous = state.providers[providerId] ?? normalizeStateEntry(undefined)
    const remaining = cleanupVersionSlots(providerDir, slotId)
    const preference = job.mode === 'upgrade' ? previous.sourcePreference : 'managed'
    const nextEntry = { sourcePreference: normalizePreference(preference), pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining }
    saveClientState(withProviderState(state, providerId, nextEntry), env)
    if (remaining.length > 0) pushJobLog(job, `旧槽位被占用（${remaining.join(', ')}），已记录 pendingCleanup=true 等待下次清理`)
    else pushJobLog(job, '旧槽位清理完成')
    job.result = {
      providerId,
      version: active.version,
      slotId,
      launchMode: active.launchMode,
      integrityMode: active.integrityMode,
      integrityVerified: active.integrityVerified,
      sha256: active.sha256 ?? '',
      sha512: active.sha512 ?? '',
      requestedTarget: job.target,
      sourcePreference: nextEntry.sourcePreference,
      pendingCleanup: nextEntry.pendingCleanup,
      pendingCleanupSlots: remaining,
    }
    job.pendingCleanup = nextEntry.pendingCleanup
    job.updatedAt = Date.now()
  } finally {
    if (typeof job.stageDir === 'string' && job.stageDir.length > 0) {
      const leftover = job.stageDir
      job.stageDir = ''
      try { rmSync(leftover, { recursive: true, force: true }) } catch {}
    }
  }
}

// ---------------------------------------------------------------------------
// Action facade
// ---------------------------------------------------------------------------

function assertKnownClient(providerId: unknown): any {
  const key = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  if (FORBIDDEN_CLIENT_PROVIDER_IDS.includes(key as any)) {
    throw fail(400, 'FORBIDDEN_PROVIDER', `Agent Provider "${key}" is permanently unsupported in Provider Hub`)
  }
  const spec = AGENT_CLIENT_SPECS[key]
  if (!spec) throw fail(400, 'UNKNOWN_PROVIDER', `未知 Agent 客户端：${String(providerId ?? '')}`)
  return spec
}

function setSourcePreferenceValue(providerId: string, preference: unknown, env: any): void {
  const state = loadClientState(env)
  const previous = state.providers[providerId] ?? normalizeStateEntry(undefined)
  const nextEntry = { ...previous, sourcePreference: normalizePreference(preference) }
  saveClientState(withProviderState(state, providerId, nextEntry), env)
}

async function uninstallManagedClient(providerId: string, { env = process.env, preference = 'auto' }: any = {}): Promise<{ pendingCleanup: boolean; pendingCleanupSlots: string[] }> {
  const providerDir = clientDir(providerId, env)
  try {
    rmSync(join(providerDir, 'active.json'), { force: true })
  } catch (error: any) {
    throw fail(500, 'UNINSTALL_FAILED', `无法清除托管清单 active.json：${error.message}`)
  }
  const remaining = cleanupVersionSlots(providerDir, undefined)
  try {
    for (const dirent of readdirSync(providerDir, { withFileTypes: true })) {
      if (dirent.isDirectory() && dirent.name.startsWith('staging-')) {
        const staging = join(providerDir, dirent.name)
        let inUse = false
        for (const job of jobs.values()) {
          if (job.status === 'running' && typeof job.stageDir === 'string' && resolve(job.stageDir) === resolve(staging)) inUse = true
        }
        if (inUse) continue
        try { rmSync(staging, { recursive: true, force: true }) } catch {}
      }
    }
  } catch {}
  const state = loadClientState(env)
  const nextEntry = { sourcePreference: normalizePreference(preference), pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining }
  saveClientState(withProviderState(state, providerId, nextEntry), env)
  return { pendingCleanup: nextEntry.pendingCleanup, pendingCleanupSlots: [...remaining] }
}

/**
 * Execute one POST action. Always resolves to `{ status, body }` so HTTP
 * handlers can reply verbatim; never throws.
 */
export async function handleAgentClientAction(input: any, options: any = {}): Promise<{ status: number; body: any }> {
  try {
    const action = String(input?.action ?? '').trim().toLowerCase()
    const rawProvider = input?.provider ?? input?.id ?? ''
    const env = options.env ?? process.env
    const platform = options.platform ?? process.platform
    const arch = options.arch ?? process.arch
    const statusOptions = { ...options, env, platform, arch }
    if (action === 'refresh') {
      const providerId = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : ''
      if (providerId.length > 0) assertKnownClient(providerId)
      clearClientSystemVersionCache(providerId.length > 0 ? providerId : undefined)
      retryPendingCleanup({ env })
      cleanupStaleClientStaging({ env })
      const status = await listAgentClientsStatus({ ...statusOptions, refresh: true })
      return { status: 200, body: { ok: true, ...status } }
    }
    const providerId = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : String(rawProvider ?? '').trim().toLowerCase()
    const spec = assertKnownClient(providerId)
    if (action === 'cancel') {
      const job = await cancelClientJob(providerId, statusOptions)
      const status = await listAgentClientsStatus(statusOptions)
      return { status: 200, body: { ok: true, job, providers: status.providers, jobs: status.jobs } }
    }
    const running = jobs.get(providerId)
    if (['install', 'takeover', 'upgrade', 'uninstall', 'use-system', 'use-managed'].includes(action) && running?.status === 'running') {
      throw fail(409, 'JOB_IN_PROGRESS', `${spec.name} 已有进行中的任务（${running.action}）`, { job: snapshotJob(running) })
    }
    if (action === 'install' || action === 'takeover') {
      const takeover = action === 'takeover' || input?.takeover === true
      const current = await getAgentClientStatus(providerId, statusOptions)
      if (current.managedInstalled) {
        if (takeover) {
          setSourcePreferenceValue(providerId, 'managed', env)
          await notifyMutated(providerId, action, options)
          const status = await listAgentClientsStatus(statusOptions)
          return { status: 200, body: { ok: true, alreadyInstalled: true, job: null, providers: status.providers, jobs: status.jobs } }
        }
        throw fail(409, 'ALREADY_INSTALLED', `已安装托管版本 ${current.managedVersion}，如需更新请使用 upgrade。`, { provider: providerId, managedVersion: current.managedVersion })
      }
      if (current.conflict === 'system-installed' && !takeover) {
        throw fail(409, 'SYSTEM_CONFLICT', '检测到系统已安装该客户端，请确认接管或继续使用系统安装。', { provider: providerId, systemPath: current.systemPath, systemVersion: current.systemVersion })
      }
      if (!current.platformSupported) throw fail(400, 'PLATFORM_UNSUPPORTED', current.unsupportedReason || `当前平台不支持 ${spec.name}。`, { provider: providerId })
      const job = startClientJob({ providerId, action: takeover ? 'takeover' : 'install', mode: takeover ? 'takeover' : 'install', target: 'locked', options: statusOptions })
      return { status: 202, body: { ok: true, accepted: true, job: snapshotJob(job) } }
    }
    if (action === 'upgrade') {
      const current = await getAgentClientStatus(providerId, statusOptions)
      if (!current.managedInstalled) throw fail(409, 'NOT_INSTALLED', `尚未安装 ${spec.name} 的托管版本，请先执行 install。`, { provider: providerId })
      const target = input?.target === undefined ? 'locked' : String(input.target).trim().toLowerCase()
      if (target !== 'locked' && target !== 'latest') throw fail(400, 'INVALID_TARGET', `upgrade 的 target 只能是 locked 或 latest，收到：${String(input?.target)}`)
      if (target === 'latest' && spec.distribution !== 'npm') throw fail(400, 'TARGET_UNSUPPORTED', `${spec.name} 的二进制分发包仅支持锁定版本 ${current.lockedVersion}，不支持 target: latest。`)
      if (target === 'locked' && current.managedVersion === current.lockedVersion) {
        const status = await listAgentClientsStatus(statusOptions)
        return { status: 200, body: { ok: true, upToDate: true, job: null, providers: status.providers, jobs: status.jobs } }
      }
      const job = startClientJob({ providerId, action: 'upgrade', mode: 'upgrade', target, options: statusOptions })
      return { status: 202, body: { ok: true, accepted: true, job: snapshotJob(job) } }
    }
    if (action === 'uninstall') {
      const result = await uninstallManagedClient(providerId, { env, preference: 'auto' })
      await notifyMutated(providerId, 'uninstall', options)
      const status = await listAgentClientsStatus(statusOptions)
      return { status: 200, body: { ok: true, pendingCleanup: result.pendingCleanup, pendingCleanupSlots: result.pendingCleanupSlots, job: null, providers: status.providers, jobs: status.jobs } }
    }
    if (action === 'use-system') {
      let result: { pendingCleanup: boolean; pendingCleanupSlots: string[] } = { pendingCleanup: false, pendingCleanupSlots: [] }
      if (input?.uninstallManaged === true) {
        result = await uninstallManagedClient(providerId, { env, preference: 'system' })
      } else {
        setSourcePreferenceValue(providerId, 'system', env)
        const state = loadClientState(env).providers[providerId]
        result = { pendingCleanup: state?.pendingCleanup === true, pendingCleanupSlots: state?.pendingCleanupSlots ?? [] }
      }
      await notifyMutated(providerId, 'use-system', options)
      const status = await listAgentClientsStatus(statusOptions)
      return { status: 200, body: { ok: true, pendingCleanup: result.pendingCleanup, pendingCleanupSlots: result.pendingCleanupSlots, job: null, providers: status.providers, jobs: status.jobs } }
    }
    if (action === 'use-managed') {
      const current = await getAgentClientStatus(providerId, statusOptions)
      if (!current.managedInstalled) throw fail(409, 'NOT_INSTALLED', `尚未安装 ${spec.name} 的托管版本，无法切换到托管版本。`, { provider: providerId })
      setSourcePreferenceValue(providerId, 'managed', env)
      await notifyMutated(providerId, 'use-managed', options)
      const status = await listAgentClientsStatus(statusOptions)
      return { status: 200, body: { ok: true, job: null, providers: status.providers, jobs: status.jobs } }
    }
    throw fail(400, 'UNKNOWN_ACTION', `未知客户端操作：${String(input?.action ?? '')}`)
  } catch (error: any) {
    if (error instanceof AgentClientError) {
      return { status: error.status ?? 400, body: { ok: false, code: error.code ?? 'AGENT_CLIENT_ERROR', error: error.message, ...(error.details ?? {}) } }
    }
    return { status: 500, body: { ok: false, code: 'INTERNAL_ERROR', error: String(error?.message ?? error).slice(0, 600) } }
  }
}
