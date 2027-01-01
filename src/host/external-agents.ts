/**
 * Thin HTTP/registration entry for the external official Agent Providers.
 *
 * Pure specs live in lib/agents/specs.js, login-job primitives in
 * lib/agents/login-runner.js, persistence/account logic in
 * lib/agents/external-store.js and ACP projection/login engines in
 * lib/agents/external-acp.js. This file keeps the original public export
 * surface and owns the HTTP route plus startup projection wiring.
 */
import { checkAccountInUse } from './account-leases.js'
import { resolveManagedClientLaunch } from './agent-clients.js'
import {
  createEditorContextTracker,
  scheduleAcpProjectionWithRetry,
} from './lib/agents/acp-projection.js'
import { migrateLegacyAgentStores } from './lib/agents/agent-store.js'
import {
  projectExternalAgentsAcp as _projectExternalAgentsAcp,
  probeExternalAgentHandshake as _probeExternalAgentHandshake,
  startExternalLoginFlowJob as _startExternalLoginFlowJob,
} from './lib/agents/external-acp.js'
import {
  findDuplicateExternalAccount,
  findExecutableOnHost as _findExecutableOnHost,
  inspectExternalAccountAuth as _inspectExternalAccountAuth,
  loadExternalAgentStore,
  mutateExternalAgentStore,
  saveExternalAgentStore,
  snapshotExternalAgents,
  syncAllHostExternalAccounts,
} from './lib/agents/external-store.js'
import {
  LOGIN_JOB_TTL_MS,
  appendBoundedOutput,
  createLoginJobRegistry,
  spawnLoginProcess,
} from './lib/agents/login-runner.js'
import { prepareCommandSpawn } from './lib/core/process.js'
import {
  accountIsolationEnv as _accountIsolationEnv,
  assertAllowedExternalAgent,
  assertNoClaudeAgentContent,
  customSpecFromEntry,
  validateCustomAgentFields,
} from './lib/agents/specs.js'

// Preserve every historical named export; implementations live under lib/.
export {
  ACCOUNT_ID_PATTERN,
  CUSTOM_AGENT_ID_PATTERN,
  EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_SPECS,
  FORBIDDEN_AGENT_PROVIDER_IDS,
  accountIsolationEnv,
  accountLoginHint,
  assertAllowedExternalAgent,
  customSpecFromEntry,
  deriveCustomAgentId,
  deriveCustomAgentName,
  externalAgentSpec,
  listAllExternalAgentSpecs,
  routeKeyForExternalAccount,
  usageRefForExternalAccount,
} from './lib/agents/specs.js'
export {
  LOGIN_JOB_TTL_MS,
  extractDeviceCodeFromText,
} from './lib/agents/login-runner.js'
export {
  buildInteractiveLoginCommand,
  defaultExternalAgentStore,
  findExecutableOnHost,
  inspectExternalAccountAuth,
  listExternalAgentUsageProviders,
  loadExternalAgentStore,
  mutateExternalAgentStore,
  resolveExternalAgentLaunch,
  saveExternalAgentStore,
  snapshotExternalAgents,
  syncAllHostExternalAccounts,
  syncHostExternalAccount,
} from './lib/agents/external-store.js'
export {
  buildExternalAgentProfile,
  buildExternalAgentsUpstreamConfig,
  extractPublicAcpIdentity,
  isExternalAgentProjectedProfile,
  probeExternalAgentHandshake,
  projectExternalAgentsAcp,
  startExternalAcpLoginJob,
  startExternalLoginFlowJob,
} from './lib/agents/external-acp.js'

function jsonReply(value: any, status: any = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function normalizeGoogleUnifiedBody(body: any): any {
  if (!body || typeof body !== 'object') return body
  const auth = body.auth && typeof body.auth === 'object' ? body.auth : undefined
  if (!auth) return body
  const status = auth.phase || 'idle'
  return {
    ...body,
    login: {
      strategy: 'cli-browser',
      mode: auth.mode || 'browser',
      autoOpensBrowser: auth.mode !== 'manual',
      browserOpened: auth.browserOpened === true,
      status,
      authUrl: auth.url || '',
      deviceCode: '',
      loginCommand: '',
      message: auth.message || body.error || '',
      ...(status === 'failed' || status === 'duplicate' ? { error: body.error || auth.message || '' } : {}),
      ...(status === 'duplicate' || body.duplicate === true ? { duplicate: true } : {}),
    },
  }
}

export interface ExternalAgentsBridges {
  grok?: {
    snapshot(): any
    execute(input: any, editorCtx: any): Promise<{ status: number; body: any }>
  }
  google?: {
    snapshot(): Promise<any> | any
    execute(input: any, editorCtx: any): Promise<{ status: number; body: any }>
  }
}

/** Register HTTP endpoints and startup ACP projection for all Agent Providers. */
export function registerExternalAgents(ctx: any, bridges: ExternalAgentsBridges = {}) {
  if (typeof ctx?.inject !== 'function') return
  migrateLegacyAgentStores()
  const acpLoginJobs = new Map()
  const loginJobs = createLoginJobRegistry({
    terminate: (job: any) => { try { job.child?.kill() } catch {} },
  })
  const editorContext = createEditorContextTracker()

  const buildAllProvidersSnapshot = async (store: any = loadExternalAgentStore()) => {
    const rows: any[] = []
    if (bridges.grok) {
      try { rows.push(await bridges.grok.snapshot()) } catch {}
    }
    if (bridges.google) {
      try { rows.push(await bridges.google.snapshot()) } catch {}
    }
    rows.push(...snapshotExternalAgents(store))
    return rows
  }

  const hasActiveLoginForProvider = (providerId: string): boolean => {
    const acpJob = acpLoginJobs.get(providerId)
    if (acpJob && acpJob.status === 'waiting') return true
    const prefix = `${providerId}:`
    for (const [key, job] of loginJobs.jobs.entries()) {
      if (key.startsWith(prefix) && job?.exitCode === null) return true
    }
    return false
  }

  const cancelAllLoginsForProvider = (providerId: string): void => {
    const acpJob = acpLoginJobs.get(providerId)
    if (acpJob) {
      try { acpJob.cancel() } catch {}
      acpLoginJobs.delete(providerId)
    }
    const prefix = `${providerId}:`
    for (const key of [...loginJobs.jobs.keys()]) {
      if (key.startsWith(prefix)) loginJobs.remove(key)
    }
  }

  ctx.inject(['configEditor'], (child: any) => {
    editorContext.attach(child, 'provider-agents: cache external configEditor sub-context')
    scheduleAcpProjectionWithRetry(child, async (projectionChild: any) => {
      const store = loadExternalAgentStore()
      const { changed } = syncAllHostExternalAccounts(store)
      if (changed) saveExternalAgentStore(store)
      await _projectExternalAgentsAcp(projectionChild, store)
    }, {
      initialDelayMs: 800,
      retryDelayMs: 1000,
      maxAttempts: 20,
      effectLabel: 'provider-agents: project external Agent ACP profiles',
      onError: (error: any) => {
        ctx.logger?.warn?.(`provider-agents: failed to project external agents: ${String(error?.message ?? error)}`)
      },
    })
  })

  ctx.inject(['connection'], (child: any) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    let probing = false
    child.effect(() => () => {
      for (const job of acpLoginJobs.values()) { try { job.cancel() } catch {} }
      acpLoginJobs.clear()
      loginJobs.disposeAll()
    }, 'provider-agents: external official agents login cleanup')
    child.effect(() => child.connection.fetch.register({
      path: '/api/provider-external-agents',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request: any) => {
        try {
          const editorCtx = () => editorContext.getCtx() ?? ctx
          if (request.method === 'GET') {
            const store = loadExternalAgentStore()
            const { changed } = syncAllHostExternalAccounts(store)
            if (changed) {
              const projected = await _projectExternalAgentsAcp(editorCtx(), store)
              if (!projected) saveExternalAgentStore(store)
            }
            return jsonReply({ ok: true, version: 1, providers: await buildAllProvidersSnapshot(store) })
          }
          const input = await request.json()
          const store = loadExternalAgentStore()

          if (input?.provider === 'grok-build' && bridges.grok) {
            const result = await bridges.grok.execute(input, editorCtx())
            return jsonReply({
              ...result.body,
              providers: await buildAllProvidersSnapshot(loadExternalAgentStore()),
            }, result.status)
          }
          if (input?.provider === 'google-ai-plan' && bridges.google) {
            const result = await bridges.google.execute(input, editorCtx())
            return jsonReply({
              ...normalizeGoogleUnifiedBody(result.body),
              providers: await buildAllProvidersSnapshot(loadExternalAgentStore()),
            }, result.status)
          }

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
              const probe = await _probeExternalAgentHandshake(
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
              ? (Object.keys(next.providers).find((key: any) => !previousIds?.has(key)) ?? '')
              : String(input.provider ?? input.id ?? '').trim()
            const projected = await _projectExternalAgentsAcp(editorCtx(), next)
            if (!projected) saveExternalAgentStore(next)
            return jsonReply({
              ok: true,
              provider: providerId,
              providers: await buildAllProvidersSnapshot(next),
            })
          }

          const spec = assertAllowedExternalAgent(input?.provider, store)

          if (input?.action === 'login-flow-submit') {
            const job = acpLoginJobs.get(spec.id)
            if (!job || typeof job.submit !== 'function') {
              return jsonReply({ ok: false, error: '当前没有等待提交凭据的登录流程。' }, 400)
            }
            const login = await job.submit(input.code)
            if (login.status !== 'waiting') acpLoginJobs.delete(spec.id)
            return jsonReply({
              ok: login.status !== 'failed' && login.status !== 'duplicate' && !login.error,
              authenticated: login.status === 'authenticated',
              ...(login.error ? { error: login.error } : {}),
              login,
              providers: await buildAllProvidersSnapshot(loadExternalAgentStore()),
            })
          }

          if (input?.action === 'test') {
            if (probing) return jsonReply({ ok: false, error: '已有连接探测正在运行，请稍候' })
            probing = true
            try {
              const entry = store.providers[spec.id] ?? { command: '', accounts: [] }
              const account = entry.accounts.find((item: any) => item.id === (input.accountId || entry.active))
                ?? entry.accounts[0]
                ?? { id: 'host', label: '本机登录', source: 'synced', system: false, home: '' }
              const probe = await _probeExternalAgentHandshake(spec, entry, account)
              return jsonReply({ ...probe, providers: await buildAllProvidersSnapshot(store) })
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
            const job = _startExternalLoginFlowJob({
              spec,
              entry,
              accountId: input.accountId,
              label: input.label,
              methodId: input.methodId,
              onComplete: async ({ isNew, targetAccount, rawLabel, publicName, identityKey }: any) => {
                const latest = loadExternalAgentStore()
                const targetEntry = latest.providers[spec.id]
                if (!targetEntry || targetEntry.enabled !== true) {
                  throw new Error('该提供商已移除，已取消本次登录。')
                }
                if (isNew) {
                  const duplicate = findDuplicateExternalAccount(spec, targetEntry, process.env, process.platform, typeof identityKey === 'string' ? identityKey : '')
                  if (duplicate) {
                    const message = `账号「${duplicate.label || duplicate.id}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`
                    const error: any = new Error(message)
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
                  if (!targetEntry.active || !targetEntry.accounts.some((account: any) => account.id === targetEntry.active)) {
                    targetEntry.active = targetAccount.id
                  }
                } else {
                  const found = targetEntry.accounts.find((account: any) => account.id === targetAccount.id)
                  if (found) {
                    if (publicName && (found.label === found.id || found.label === '本机登录' || found.label.startsWith(`${spec.name} 账号 `))) {
                      found.label = publicName.slice(0, 80)
                    }
                    if (typeof identityKey === 'string' && identityKey.length > 0) found.identityKey = identityKey
                    finalLabel = found.label
                  }
                }
                const projected = await _projectExternalAgentsAcp(editorCtx(), latest)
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
              providers: await buildAllProvidersSnapshot(freshStore),
            })
          }

          if (input?.action === 'login-flow-status' || input?.action === 'acp-login-status') {
            const job = acpLoginJobs.get(spec.id)
            if (!job) {
              return jsonReply({
                ok: true,
                login: { status: 'idle', message: '当前没有进行中的登录。' },
                providers: await buildAllProvidersSnapshot(store),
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
              providers: await buildAllProvidersSnapshot(freshStore),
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
              providers: await buildAllProvidersSnapshot(loadExternalAgentStore()),
            })
          }

          if (input?.action === 'login-start') {
            // Prefer the system login CLI; when only the managed client is
            // installed, run the official login subcommand through it.
            const systemLoginBin = _findExecutableOnHost(spec.loginCli ?? spec.executables)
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
            const account = entry?.accounts?.find((item: any) => item.id === input.accountId)
            const targetAccount = account ?? { id: 'host', source: 'synced', system: false, home: '' }
            const jobKey = `${spec.id}:${targetAccount.id}`
            loginJobs.remove(jobKey)
            const loginSpawn = prepareCommandSpawn(loginBin, loginArgs, process.platform, process.env)
            const proc = spawnLoginProcess(loginSpawn.command, loginSpawn.args, {
              env: { ...process.env, ...(spec.staticEnv ?? {}), ..._accountIsolationEnv(spec, targetAccount) },
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
              shell: loginSpawn.shell,
              windowsVerbatimArguments: loginSpawn.windowsVerbatimArguments,
            })
            const job: any = { child: proc, output: '', exitCode: null, startedAt: Date.now() }
            const collect = (chunk: any) => { job.output = appendBoundedOutput(job.output, chunk, 2000) }
            proc.stdout?.on('data', collect)
            proc.stderr?.on('data', collect)
            proc.on('error', (error: any) => { job.exitCode = -1; job.output = `登录进程启动失败：${error.message}` })
            proc.on('exit', (code: any) => { job.exitCode = code ?? -1 })
            loginJobs.set(jobKey, job, { ttlMs: LOGIN_JOB_TTL_MS })
            await new Promise((resolve: any) => setTimeout(resolve, 350))
            if (job.exitCode !== null) {
              loginJobs.remove(jobKey, { terminate: false, cleanup: false })
            }
            const failedEarly = job.exitCode !== null && job.exitCode !== 0
            return jsonReply({
              ok: !failedEarly,
              ...(failedEarly ? { error: job.output.trim() || `官方登录进程已退出（exit ${job.exitCode}）。` } : {}),
              login: {
                status: job.exitCode === null ? 'waiting' : job.exitCode === 0 ? 'authenticated' : 'failed',
                message: job.output.trim() || `已启动 ${spec.loginCommandText}，请按提示完成官方登录。`,
              },
              providers: await buildAllProvidersSnapshot(store),
            })
          }

          if (input?.action === 'login-status') {
            const entry = store.providers[spec.id]
            const account = entry?.accounts?.find((item: any) => item.id === input.accountId) ?? { id: 'host', source: 'synced', system: false, home: '' }
            const jobKey = `${spec.id}:${account.id}`
            const job = loginJobs.get(jobKey)
            const auth = _inspectExternalAccountAuth(spec, account)
            if (!job) {
              return jsonReply({
                ok: true,
                login: { status: auth.authPresent ? 'authenticated' : 'idle', message: auth.authPresent ? '已检测到官方登录态。' : '当前没有进行中的登录。' },
                providers: await buildAllProvidersSnapshot(store),
              })
            }
            if (job.exitCode === null && !auth.authPresent) {
              return jsonReply({
                ok: true,
                login: { status: 'waiting', message: job.output.trim().slice(-900) || '等待官方登录完成…' },
                providers: await buildAllProvidersSnapshot(store),
              })
            }
            if (auth.authPresent || job.exitCode === 0) {
              loginJobs.remove(jobKey, { cleanup: false })
              await _projectExternalAgentsAcp(editorCtx(), store)
              return jsonReply({
                ok: true,
                authenticated: true,
                login: { status: 'authenticated', message: '已完成官方登录并刷新状态。' },
                providers: await buildAllProvidersSnapshot(store),
              })
            }
            loginJobs.remove(jobKey, { cleanup: false })
            return jsonReply({
              ok: false,
              error: `官方登录进程已退出（exit ${job.exitCode}）。${job.output.trim().slice(-800)}`,
              providers: await buildAllProvidersSnapshot(store),
            })
          }

          if (input?.action === 'remove-account') {
            const entry = store.providers?.[spec.id]
            const accountId = String(input.accountId ?? input.id ?? '')
            const target = entry?.accounts?.find((account: any) => account.id === accountId)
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
            if (hasActiveLoginForProvider(spec.id) && input?.force !== true) {
              return jsonReply({
                ok: false,
                code: 'LOGIN_IN_PROGRESS',
                loginInProgress: true,
                error: `${spec.name} 当前有登录流程正在进行中，确认移除将取消登录并删除该提供商。`,
              }, 409)
            }
            cancelAllLoginsForProvider(spec.id)
          }

          const next = mutateExternalAgentStore(store, input)
          const projected = await _projectExternalAgentsAcp(editorCtx(), next)
          if (!projected) saveExternalAgentStore(next)
          return jsonReply({ ok: true, providers: await buildAllProvidersSnapshot(next) })
        } catch (error: any) {
          return jsonReply({ ok: false, error: String(error?.message ?? error).slice(0, 500) }, 400)
        }
      },
    }), 'provider-agents: external official agents API')
  })
}
