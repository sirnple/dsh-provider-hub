/**
 * Authenticated exact Fetch routes owned by the provider hub: the usage read
 * surface and the native ChatGPT OAuth/device flow routes. Registering these
 * needs the Host's connection service plus the ledger and probe service; the
 * ChatGPT/browser helpers are injected by the assembly entry.
 */
import { jsonResponse } from '../core/http-route.js'
import type { UsageLedger } from '../usage/ledger.js'
import type { BalanceProbeService } from '../usage/balance-probes.js'
import {
  duplicateMessage,
  findDuplicateOAuthAccount,
  messageOf,
  modelLimitsFromInfo,
} from './config.js'

const USAGE_ROUTE = '/api/provider-accounts-usage'
const IN_USE_ROUTE = '/api/provider-accounts-in-use'
const BALANCE_ROUTE = '/api/provider-accounts-balance'
const TEST_ROUTE = '/api/provider-accounts-test'
const CHATGPT_ROUTE = '/api/provider-accounts-chatgpt'
const MODEL_LIMITS_ROUTE = '/api/provider-accounts-model-limits'

export interface ProviderHubRouteDeps {
  ctx: any
  config: any
  ledger: UsageLedger
  balanceService: BalanceProbeService
  usageSnapshotLive(): Promise<any>
  startChatGptDevice(): Promise<any>
  openSystemBrowser(url: any): any
  pollChatGptDevice(ctx: any, deviceCode: string, ref: string): Promise<any>
  readChatGptTokens(ctx: any, ref: string): Promise<any>
  ensureChatGptTokens(ctx: any, ref: string): Promise<any>
  chatgptBillingFromBundle(raw: string): any
  chatgptAccountIdentity(tokens: any): string | undefined
  probeChatGpt(ctx: any, ref: string): Promise<any>
  clearChatGptTokens(ctx: any, ref: string): Promise<void>
  checkAccountInUse(input: any): any
  chatgptProvider: string
  chatgptRef: string
}

/** Register the model-limits, ChatGPT OAuth and usage Fetch routes. */
export function registerProviderHubRoutes(deps: ProviderHubRouteDeps): void {
  const { ctx, config } = deps
  const warn = (message: string, error: unknown): void => {
    try {
      const detail = error instanceof Error ? error.message : String(error)
      ctx.logger?.warn?.(`provider-accounts: ${message}: ${detail}`)
    } catch {}
  }

  ctx.inject(['connection'], (child: any) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    const route = (path: string, methods: string[], handler: (request: any) => Promise<any>): void => {
      child.effect(() => child.connection.fetch.register({
        path,
        methods,
        requestBody: 'buffered',
        fetch: async (request: any) => {
          try {
            return jsonResponse(200, await handler(request))
          } catch (error) {
            return jsonResponse(200, { ok: false, error: messageOf(error).slice(0, 300) })
          }
        },
      }))
    }
    const body = async (request: any): Promise<any> => {
      try {
        const parsed = await request.json()
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }
    route(MODEL_LIMITS_ROUTE, ['POST'], async (request) => {
      const input = await body(request)
      const provider = typeof input.provider === 'string' ? input.provider.trim() : ''
      const model = typeof input.model === 'string' ? input.model.trim() : ''
      if (provider.length === 0 || provider.length > 256 || model.length === 0 || model.length > 256) {
        return { ok: false, error: 'provider and model identifiers are required' }
      }
      try {
        if (typeof ctx.llm?.resolveModelInfo !== 'function') return { ok: true, resolved: false, error: 'model metadata is unavailable' }
        const info = await ctx.llm.resolveModelInfo(provider, model, AbortSignal.timeout(8_000))
        const limits = modelLimitsFromInfo(provider, model, info)
        if (limits === undefined) return { ok: true, resolved: false, error: 'the provider returned no context window for this model' }
        return { ok: true, resolved: true, ...limits }
      } catch (error) {
        return { ok: true, resolved: false, error: messageOf(error).slice(0, 300) }
      }
    })
    const chatgptRefPattern = /^CHATGPT_OAUTH(?:_\d+)?$/
    const oauthRef = (value: any, pattern: RegExp, fallback: string): string => {
      if (value === undefined || value === null || value === '') return fallback
      if (typeof value !== 'string' || !pattern.test(value)) throw new Error('invalid OAuth account reference')
      return value
    }
    const queryRef = (request: any, pattern: RegExp, fallback: string): string => {
      let value
      try { value = new URL(request.url).searchParams.get('ref') ?? undefined } catch { value = undefined }
      return oauthRef(value, pattern, fallback)
    }
    route(CHATGPT_ROUTE + '/start', ['POST'], async () => {
      const device = await deps.startChatGptDevice()
      const browserOpened = deps.openSystemBrowser(device?.verificationUriComplete ?? device?.verificationUri)
      return { ok: true, device: { ...device, browserOpened } }
    })
    route(CHATGPT_ROUTE + '/poll', ['POST'], async (request) => {
      const input = await body(request)
      const deviceCode = typeof input.deviceCode === 'string' ? input.deviceCode : ''
      if (deviceCode.length === 0) return { ok: false, error: 'missing deviceCode' }
      const ref = oauthRef(input.ref, chatgptRefPattern, deps.chatgptRef)
      const result = await deps.pollChatGptDevice(ctx, deviceCode, ref)
      if (result?.status === 'authorized' || result?.status === 'ok') {
        const identity = result.tokens && typeof result.tokens === 'object' ? result.tokens : result
        const dup = await findDuplicateOAuthAccount(ctx, config, deps.chatgptProvider, ref, identity, deps.readChatGptTokens)
        if (dup) {
          await deps.clearChatGptTokens(ctx, ref)
          const email = typeof result.email === 'string' ? result.email : (typeof identity?.email === 'string' ? identity.email : '')
          const message = duplicateMessage(email || dup.label)
          return {
            ok: true,
            status: 'duplicate',
            duplicate: true,
            code: 'ACCOUNT_ALREADY_EXISTS',
            email,
            existingRef: dup.ref,
            existingLabel: dup.label,
            message,
          }
        }
      }
      return { ok: true, ...result }
    })
    route(CHATGPT_ROUTE + '/status', ['GET'], async (request) => {
      const ref = queryRef(request, chatgptRefPattern, deps.chatgptRef)
      const tokens = await deps.readChatGptTokens(ctx, ref)
      if (tokens === undefined) return { ok: true, signedIn: false }
      let active = tokens
      try { active = (await deps.ensureChatGptTokens(ctx, ref)) ?? tokens } catch { /* report the stored identity; the next request retries refresh */ }
      let billing
      try { billing = deps.chatgptBillingFromBundle(JSON.stringify(active)) } catch { billing = undefined }
      return {
        ok: true,
        signedIn: true,
        email: active.email,
        userId: active.userId,
        displayLabel: deps.chatgptAccountIdentity(active),
        expiresAt: active.expiresAt,
        plan: billing?.plan,
      }
    })
    route(CHATGPT_ROUTE + '/probe', ['POST'], async (request) => {
      const input = await body(request)
      return { ok: true, probe: await deps.probeChatGpt(ctx, oauthRef(input.ref, chatgptRefPattern, deps.chatgptRef)) }
    })
    route(CHATGPT_ROUTE + '/logout', ['POST'], async (request) => {
      const input = await body(request)
      await deps.clearChatGptTokens(ctx, oauthRef(input.ref, chatgptRefPattern, deps.chatgptRef))
      return { ok: true }
    })
  })

  // Read surface for the usage page: authenticated exact Fetch routes on the
  // `/api` bridge, so the browser needs no Remote contribution of its own.
  ctx.inject(['connection'], (child: any) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    child.effect(() => child.connection.fetch.register({
      path: USAGE_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        const repair = deps.balanceService.maybeRefreshBalances(ctx, config)
        if (repair !== undefined) {
          await Promise.race([repair, new Promise((resolve) => setTimeout(resolve, 4_000))])
        }
        return jsonResponse(200, await deps.usageSnapshotLive())
      },
    }))
    child.effect(() => child.connection.fetch.register({
      path: IN_USE_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request: any) => {
        let provider = ''
        let ref = ''
        try {
          const url = new URL(request.url)
          provider = url.searchParams.get('provider') ?? ''
          ref = url.searchParams.get('ref') ?? ''
        } catch {}
        const check = deps.checkAccountInUse({ providerId: provider, accountId: ref })
        return jsonResponse(200, {
          ok: true,
          provider,
          ref,
          inUse: check.inUse,
          count: check.count,
          message: check.message,
        })
      },
    }))
    child.effect(() => child.connection.fetch.register({
      path: TEST_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: any) => {
        let parsed: any = {}
        try {
          parsed = await request.json()
        } catch {
          parsed = {}
        }
        const providerId = parsed !== null && typeof parsed === 'object' && typeof parsed.providerId === 'string' ? parsed.providerId : ''
        if (providerId.length === 0) return jsonResponse(200, { supported: false, reason: 'bad-request' })
        const ref = parsed !== null && typeof parsed === 'object' && typeof parsed.ref === 'string' && parsed.ref.length > 0 ? parsed.ref : undefined
        return jsonResponse(200, await deps.balanceService.testAccountKey(ctx, config, providerId, ref))
      },
    }))
    child.effect(() => child.connection.fetch.register({
      path: BALANCE_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async () => {
        try {
          await deps.balanceService.refreshBalances(ctx, config)
          deps.ledger.save()
        } catch (error) {
          warn('balance refresh failed', error)
        }
        return jsonResponse(200, await deps.usageSnapshotLive())
      },
    }))
    // A cold start probes balances once so the page opens with a number when
    // the provider console answers; a failure is just a redacted inline note.
    void deps.balanceService.refreshBalances(ctx, config).then(() => deps.ledger.save()).catch((error: unknown) => warn('balance probe failed', error))
  })
}
