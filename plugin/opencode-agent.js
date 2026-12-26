/**
 * Native OpenCode ACP Agent Provider projection.
 *
 * OpenCode owns its model/provider credentials and built-in permissions. This
 * module only declares the DSH ACP adapter entry; it does not copy credentials
 * or create a second model route.
 */
import { spawnSync } from 'node:child_process'

export const OPENCODE_AGENT_PROVIDER = 'opencode'

/** OpenCode is model-agnostic; an explicit command override wins over PATH. */
export function resolveOpenCodeCommand(configured = '', env = process.env) {
  if (typeof configured === 'string' && configured.trim()) return configured.trim()
  const fromEnv = typeof env.OPENCODE_BIN === 'string' ? env.OPENCODE_BIN.trim() : ''
  if (fromEnv) return fromEnv
  return process.platform === 'win32' ? 'opencode.exe' : 'opencode'
}

function editorOf(ctx) {
  const editor = typeof ctx?.get === 'function' ? (ctx.get('configEditor') ?? ctx.configEditor) : ctx?.configEditor
  return typeof editor?.edit === 'function' && typeof editor?.entries === 'function' ? editor : undefined
}

/** Project OpenCode into the DSH ACP adapter without overwriting a manual profile. */
export async function projectOpenCodeAcp(ctx, command = resolveOpenCodeCommand()) {
  const editor = editorOf(ctx)
  if (!editor) return false
  const entry = editor.entries().find(row => row?.options?.id === 'dsh-acp-adapter' || row?.options?.id === 'include:dsh-acp-adapter')
  if (!entry) return false
  await editor.edit(entry, current => {
    const agents = { ...(current?.agents ?? {}) }
    const existing = agents[OPENCODE_AGENT_PROVIDER]
    if (existing !== undefined && existing?.catalogId !== 'opencode') return current
    const profile = {
      catalogId: 'opencode',
      name: 'OpenCode · ACP',
      command,
      args: ['acp'],
      env: {},
      loginHint: 'opencode auth login',
    }
    if (JSON.stringify(existing) === JSON.stringify(profile)) return current
    agents[OPENCODE_AGENT_PROVIDER] = profile
    return { ...current, agents }
  })
  return true
}

/** Read-only status for the settings card; no credentials leave the CLI. */
export function openCodeAgentStatus(command = resolveOpenCodeCommand()) {
  let result
  try {
    result = spawnSync(command, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 8_000 })
  } catch (error) {
    return { id: OPENCODE_AGENT_PROVIDER, name: 'OpenCode', kind: 'agent', installed: false, command, error: String(error?.message ?? error) }
  }
  const version = String(result.stdout ?? '').trim().split(/\r?\n/)[0] ?? ''
  return result.status === 0
    ? { id: OPENCODE_AGENT_PROVIDER, name: 'OpenCode', kind: 'agent', installed: true, command, version, route: 'acp-opencode', mode: 'native-acp', login: 'model-provider' }
    : { id: OPENCODE_AGENT_PROVIDER, name: 'OpenCode', kind: 'agent', installed: false, command, error: String(result.stderr ?? result.error?.message ?? `exit ${result.status}`).slice(0, 400) }
}

/** Register a read-only status endpoint on the authenticated host bridge. */
export function registerOpenCodeAgent(ctx, command = resolveOpenCodeCommand()) {
  if (typeof ctx?.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    if (typeof child.connection?.fetch?.register !== 'function') return
    child.effect(() => child.connection.fetch.register({
      path: '/api/provider-opencode-status',
      methods: ['GET'],
      fetch: async () => new Response(JSON.stringify({ ok: true, ...openCodeAgentStatus(command) }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }),
    }), 'provider-agents: OpenCode ACP status')
  })
}
