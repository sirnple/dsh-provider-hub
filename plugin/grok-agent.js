
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'
import { checkAccountInUse, decrementInFlight, incrementInFlight } from './account-leases.js'
import { applyAccountStore, GROK_DSH_ALLOW_RULE, grokIdentityKey, listAccounts, loadStore, mutateAccounts, readAuthIdentity, routeOf, saveStore } from './agent-accounts.js'
import { projectGoogleAcp, registerGoogleAgent, resolveAgy } from './google-agent.js'
import { extractDeviceCodeFromText, loadExternalAgentStore, projectExternalAgentsAcp, registerExternalAgents } from './external-agents.js'
import { openSystemBrowser } from './browser-open.js'
import { normalizedTokenUsage, usageAttempt, usageOutcome } from './usage-hooks.js'
import { scheduleOutsideHotReload, subscribeExternalCompaction, withExternalCompaction } from './external-compaction.js'
import { cleanupStaleClientStaging, getClientSourcePreference, handleAgentClientAction, listAgentClientsStatus, resolveManagedClientLaunch } from './agent-clients.js'

const GROK_ACP_PROXY_PATH = fileURLToPath(new URL('./grok-acp-proxy.js', import.meta.url))
export const LOGIN_JOB_TTL_MS = 15 * 60_000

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

/** Cordis 插件名（cordis.patch.yml 里条目的 name）。 */
export const name = 'providerAgentsGrok'

/** 只依赖 subagent 注册表。 */
export const inject = ['subagents']

/**
 * out-of-process 后端的能力广告：全 false。
 * 子进程无法执行父进程强制的 agentOptions / agentPreset / outputSchema / depthLimit，
 * 所以必须广告 false：服务层会在 start 之前用类型化错误拒绝需要这些能力的请求。
 * @see @deepseek-ai/dsh-subagent/lib/types/out-of-process.js
 */
const NO_START_CAPABILITIES = Object.freeze({
	agentOptions: false,
	agentPreset: false,
	outputSchema: false,
	depthLimit: false,
})

const PERMISSION_MODES = ['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions', 'plan']

const OUTPUT_FORMATS = ['streaming-json', 'json']

/** 单次运行的 diagnostic 上限：seam 要求不超过 4096 UTF-8 字节。 */
const DIAGNOSTIC_MAX_BYTES = 4096

export const Config = z.object({
	enabled: z.boolean().default(true),
	/** ctx.subagents 上的注册名，必须与 tool-subagent 条目的 provider 一致。 */
	providerName: z.string().default('grok-build'),
	/** grok 可执行文件；空串自动发现官方 ~/.grok/bin，也可写绝对路径或 PATH 中的名字。 */
	command: z.string().default(''),
	/** 放在 grok 参数之前的包装参数，例如 ["wsl","grok"] 或 ["node","wrapper.mjs"]。 */
	commandArgs: z.array(z.string()).default([]),
	/** 子代理模型；空串表示用 grok 自己的默认模型。 */
	model: z.string().default(''),
	/** 推理强度，透传给 --reasoning-effort；空串表示不传。 */
	effort: z.string().default(''),
	/** 无人值守权限模式。 */
	permissionMode: z.union(PERMISSION_MODES).default('acceptEdits'),
	/** true 时改用 --always-approve（等价 --permission-mode bypassPermissions）。 */
	alwaysApprove: z.boolean().default(false),
	/** 额外 --allow 规则（可重复）。 */
	allow: z.array(z.string()).default([]),
	/** 额外 --deny 规则（可重复）。 */
	deny: z.array(z.string()).default([]),
	/** 从子代理中剔除的内置工具，合并后透传给 --disallowed-tools。 */
	disallowedTools: z.array(z.string()).default([]),
	/** --max-turns 的值；0 表示不传。 */
	maxTurns: z.natural().default(0),
	/** 子代理自身不再派生下一层子代理（默认 true，防递归放大）。 */
	noSubagents: z.boolean().default(true),
	/** 单次运行的硬超时（毫秒）。 */
	timeoutMs: z.natural().default(1_800_000),
	/** 终止阶梯里 SIGTERM 到强杀的等待上限（毫秒）。 */
	teardownMs: z.natural().default(5_000),
	/** 解析哪种输出格式。 */
	outputFormat: z.union(OUTPUT_FORMATS).default('streaming-json'),
	/** 工作目录覆盖；空串表示沿用委派父会话的 workspace cwd。必须是绝对路径。 */
	cwd: z.string().default(''),
	/** 失败诊断里保留的 stderr 尾部行数。 */
	stderrTailLines: z.natural().default(40),
	/** 附加环境变量（键值对），默认继承宿主环境。 */
	env: z.any().default({}),
	/** 追加到 argv 末尾的原始参数，用于暴露尚未建模的 grok 选项。 */
	extraArgs: z.array(z.string()).default([]),
	/** 追加 --no-auto-update，避免无人值守时卡在自更新提示上。 */
	noAutoUpdate: z.boolean().default(true),
})


/** 按 UTF-8 字节截断，不切断代理对。 */
function truncateBytes(text, limit) {
	const buffer = Buffer.from(text, 'utf8')
	if (buffer.length <= limit) return text
	return buffer.subarray(0, limit).toString('utf8').replace(/\uFFFD+$/u, '')
}

/** 把 DSH 的 ContentBlock 数组折成一段纯文本提示词。 */
function promptToText(blocks) {
	if (typeof blocks === 'string') return blocks
	if (!Array.isArray(blocks)) return String(blocks ?? '')
	const parts = []
	for (const block of blocks) {
		if (block === null || typeof block !== 'object') continue
		if (typeof block.text === 'string') parts.push(block.text)
		else if (typeof block.type === 'string') parts.push(`[${block.type} 内容块已省略]`)
	}
	return parts.join('\n\n')
}

/**
 * Locate the official Grok CLI without reading its credentials. An explicit
 * config or GROK_BUILD_AGENT_COMMAND wins; then the managed client and the
 * documented user install (~/.grok/bin) according to sourcePreference, then the
 * platform command name as a PATH fallback.
 *
 * Returns `{ command, managed }` where `managed` is the managed launch
 * descriptor only when the managed client is the selected source.
 */
export function resolveGrokLaunch(configured, env = process.env) {
	const explicit = typeof configured === 'string' ? configured.trim() : ''
	if (explicit.length > 0) return { command: explicit, managed: undefined }
	const fromEnv = typeof env.GROK_BUILD_AGENT_COMMAND === 'string' ? env.GROK_BUILD_AGENT_COMMAND.trim() : ''
	if (fromEnv.length > 0) return { command: fromEnv, managed: undefined }
	const root = typeof env.GROK_HOME === 'string' && env.GROK_HOME.trim().length > 0
		? env.GROK_HOME.trim()
		: join(homedir(), '.grok')
	const candidates = process.platform === 'win32'
		? [join(root, 'bin', 'grok.exe'), join(root, 'bin', 'grok')]
		: [join(root, 'bin', 'grok'), join(root, 'bin', 'grok.exe')]
	let systemPath
	for (const candidate of candidates) {
		if (statSync(candidate, { throwIfNoEntry: false })?.isFile() === true) { systemPath = candidate; break }
	}
	const fallbackSystem = process.platform === 'win32' ? 'grok.exe' : 'grok'
	const preference = getClientSourcePreference('grok-build', { env })
	const managed = resolveManagedClientLaunch('grok-build', { env })
	const managedPath = managed.installed === true ? (managed.directCommand || managed.command) : undefined
	if (preference === 'system') {
		if (systemPath !== undefined) return { command: systemPath, managed: undefined }
		if (managedPath !== undefined) return { command: managedPath, managed }
		return { command: fallbackSystem, managed: undefined }
	}
	if (managedPath !== undefined) return { command: managedPath, managed }
	if (systemPath !== undefined) return { command: systemPath, managed: undefined }
	return { command: fallbackSystem, managed: undefined }
}

export function resolveGrokCommand(configured, env = process.env) {
	return resolveGrokLaunch(configured, env).command
}

/**
 * Build the spawn triple for one Grok invocation. Managed npm clients in
 * `launchMode: 'node'` run through the current Node binary with the JS entry
 * as argv[1], so Windows never needs `shell: true` (and never EINVAL on .cmd).
 */
export function grokSpawnSpec(settings, argv) {
	const launch = settings?.managedLaunch
	if (launch?.installed === true && launch.launchMode === 'node') {
		return { command: launch.command, args: [...launch.argsPrefix, ...argv], shell: false }
	}
	const command = settings.command
	return { command, args: argv, shell: process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command) }
}

/** ACP profile projection for a managed node-mode Grok client (no shell, no .cmd). */
export function buildManagedGrokNodeUpstreamConfig(current, store, compaction, launch) {
	const base = current !== null && typeof current === 'object' ? current : {}
	const active = store.accounts.find(a => a.active) ?? store.accounts[0]
	const agents = {}
	for (const [id, raw] of Object.entries(base.agents ?? {})) {
		if (id !== 'grok' && !id.startsWith('grok-')) agents[id] = raw
	}
	const makeProfile = (account, name) => ({
		name,
		catalogId: 'grok-build',
		runtime: 'grok',
		command: process.execPath,
		args: [GROK_ACP_PROXY_PATH, launch.command, ...launch.argsPrefix, '--allow', GROK_DSH_ALLOW_RULE, 'agent', '--no-leader', 'stdio'],
		env: withExternalCompaction({ GROK_HOME: account.home, GROK_SUBAGENTS: '0' }, compaction),
		loginHint: `set GROK_HOME=${account.home} && grok login`,
	})
	if (active !== undefined) {
		agents.grok = makeProfile(active, `Grok Build · ${active.label}（当前）`)
		for (const account of store.accounts) {
			if (account.id === active.id) continue
			agents[account.id] = makeProfile(account, `Grok Build · ${account.label}`)
		}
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

async function applyManagedGrokNodeAccounts(ctx, store, compaction, launch) {
	const editor = ctx.get?.('configEditor') ?? ctx.configEditor
	if (typeof editor?.edit !== 'function' || typeof editor?.entries !== 'function') throw new Error('profile configEditor is unavailable')
	const entry = editor.entries().find(row => row?.options?.id === 'dsh-acp-adapter' || row?.options?.id === 'include:dsh-acp-adapter')
	if (!entry) throw new Error('dsh-acp-adapter profile row is missing')
	saveStore(store)
	await editor.edit(entry, current => buildManagedGrokNodeUpstreamConfig(current, store, compaction, launch))
}

/** Route to applyAccountStore, or the node-mode projection when a managed npm client is active. */
async function projectGrokAccounts(ctx, settings, store, compaction) {
	const launch = settings?.managedLaunch
	if (launch?.installed === true && launch.launchMode === 'node') {
		return applyManagedGrokNodeAccounts(ctx, store, compaction, launch)
	}
	return applyAccountStore(ctx, settings, store, compaction)
}

/** 校验配置里的 cwd 覆盖：必须是绝对路径，且装配时就能进入。 */
function validateConfiguredCwd(configured) {
	if (typeof configured !== 'string' || configured.length === 0) return undefined
	if (!isAbsolute(configured)) {
		throw new Error(`grok-subagent: 配置项 cwd 必须是绝对路径，收到 "${configured}"`)
	}
	if (!statSync(configured, { throwIfNoEntry: false })?.isDirectory()) {
		throw new Error(`grok-subagent: 配置项 cwd "${configured}" 不是可进入的目录`)
	}
	return configured
}

/** 解析子进程工作目录：配置覆盖优先，否则取父会话 workspace cwd。 */
function resolveChildCwd(prefix, configured, parentCwd) {
	if (configured !== undefined) return configured
	if (typeof parentCwd === 'string' && isAbsolute(parentCwd)) return parentCwd
	throw new Error(`${prefix}: 无法确定子代理工作目录（配置 cwd 为空，父会话也没有 workspace cwd）`)
}

/** 组装一次运行的 argv（不含 commandArgs 前缀）。 */
function buildArgv(settings, promptFile, cwd) {
	const argv = ['--prompt-file', promptFile, '--output-format', settings.outputFormat, '--cwd', cwd]
	if (settings.model.length > 0) argv.push('--model', settings.model)
	if (settings.effort.length > 0) argv.push('--reasoning-effort', settings.effort)
	if (settings.alwaysApprove) argv.push('--always-approve')
	else argv.push('--permission-mode', settings.permissionMode)
	for (const rule of settings.allow) argv.push('--allow', rule)
	for (const rule of settings.deny) argv.push('--deny', rule)
	if (settings.disallowedTools.length > 0) argv.push('--disallowed-tools', settings.disallowedTools.join(','))
	if (settings.maxTurns > 0) argv.push('--max-turns', String(settings.maxTurns))
	if (settings.noSubagents) argv.push('--no-subagents')
	if (settings.noAutoUpdate) argv.push('--no-auto-update')
	argv.push(...settings.extraArgs)
	return argv
}

/** 把 grok 的 snake_case stopReason 映射到 seam 的 SubagentStopReason。 */
function mapStopReason(raw, exitCode) {
	if (exitCode === 130 || exitCode === 143) return 'aborted'
	switch (raw) {
		case 'end_turn':
		case undefined:
			return exitCode === 0 ? 'completed' : 'error'
		case 'max_tokens':
		case 'max_turn_requests':
		case 'max_turns_reached':
			return 'max-tokens'
		case 'refusal':
			return 'refusal'
		case 'cancelled':
		case 'canceled':
			return 'aborted'
		default:
			return exitCode === 0 ? 'completed' : 'error'
	}
}

/**
 * 解析 `--output-format json` 的一次性对象。
 * @returns {{text: string, stopReason?: string, sessionId?: string, error?: string}}
 */
function parseJsonFormat(stdout) {
	const trimmed = stdout.trim()
	if (trimmed.length === 0) return { text: '', error: 'grok 未输出任何内容' }
	const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().startsWith('{'))
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		try {
			const value = JSON.parse(lines[index])
			if (value === null || typeof value !== 'object') continue
			if (typeof value.type === 'string' && value.type === 'error') {
				return { text: '', error: typeof value.message === 'string' ? value.message : 'grok 返回 error 事件' }
			}
			return {
				text: typeof value.text === 'string' ? value.text : '',
				stopReason: typeof value.stopReason === 'string' ? value.stopReason : undefined,
				sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
				usage: value.usage,
				model: typeof value.model === 'string' ? value.model : undefined,
			}
		} catch {
		}
	}
	return { text: '', error: `grok 的 json 输出无法解析：${truncateBytes(trimmed, 400)}` }
}

/**
 * 解析 `--output-format streaming-json` 的 ndjson 事件流。
 * 文本按 `type: "text"` 的 `data` 累加；`end` 带终止原因与会话 id；`error` 记诊断。
 * @returns {{text: string, stopReason?: string, sessionId?: string, error?: string, sawEnd: boolean}}
 */
function parseStreamingJson(stdout) {
	let text = ''
	let stopReason
	let sessionId
	let error
	let usage
	let model
	let sawEnd = false
	for (const line of stdout.split(/\r?\n/)) {
		const trimmed = line.trim()
		if (trimmed.length === 0 || !trimmed.startsWith('{')) continue
		let event
		try {
			event = JSON.parse(trimmed)
		} catch {
			continue
		}
		if (event === null || typeof event !== 'object') continue
		if (typeof event.model === 'string' && event.model.trim().length > 0) model = event.model
		switch (event.type) {
			case 'text':
				if (typeof event.data === 'string') text += event.data
				break
			case 'end':
				sawEnd = true
				if (typeof event.stopReason === 'string') stopReason = event.stopReason
				if (typeof event.sessionId === 'string') sessionId = event.sessionId
				if (event.usage !== null && typeof event.usage === 'object') usage = event.usage
				break
			case 'error':
				error = typeof event.message === 'string' ? event.message : 'grok 返回 error 事件'
				if (typeof event.sessionId === 'string') sessionId = event.sessionId
				if (event.usage !== null && typeof event.usage === 'object') usage = event.usage
				break
			case 'usage':
				if (event.usage !== null && typeof event.usage === 'object') usage = event.usage
				break
			default:
				break
		}
	}
	return { text, stopReason, sessionId, error, sawEnd, usage, ...(model === undefined ? {} : { model }) }
}

function permissionDenials(stderr) {
	return stderr
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.startsWith('permission required:'))
		.slice(0, 20)
}


class GrokSubagentProvider {
	/** @type {string} */
	name

	capabilities = NO_START_CAPABILITIES

	/** 子进程看不到父会话的已完成回合，只拿到我们拼出来的那段 prompt。 */
	inheritsParentContext = false

	constructor(settings, prefix) {
		this.name = settings.providerName
		this.settings = settings
		this.prefix = prefix
	}

	/**
	 * 建立一次性子代理运行并发布 run handle。
	 * 发布前由本方法拥有 setup 与清理；发布后失败一律走 result，不 reject。
	 * @param {object} request ResolvedSubagentStartRequest
	 */
	async start(request) {
		const settings = this.settings
		const parentCwd = request?.parent?.session?.header?.cwd
		const cwd = resolveChildCwd(this.prefix, settings.cwdOverride, parentCwd)
		const prompt = promptToText(request?.prompt)

		const runDir = join(tmpdir(), `dsh-provider-agent-grok-${randomUUID()}`)
		await mkdir(runDir, { recursive: true })
		const promptFile = join(runDir, 'prompt.txt')
		await writeFile(promptFile, prompt, 'utf8')

		const runId = `grok-${randomUUID()}`
		const signal = request?.signal
		if (signal?.aborted === true) {
			await rm(runDir, { recursive: true, force: true })
			throw new Error(`${this.prefix}: 委派在启动前已被取消`)
		}

		const argv = [...settings.commandArgs, ...buildArgv(settings, promptFile, cwd)]
		const grokSpawn = grokSpawnSpec(settings, argv)
		const child = spawn(grokSpawn.command, grokSpawn.args, {
			cwd,
			stdio: ['ignore', 'pipe', 'pipe'],
			env: { ...process.env, ...(settings.env ?? {}) },
			windowsHide: true,
			shell: grokSpawn.shell,
		})
		const ledgerStore = loadStore()
		const ledgerAccount = ledgerStore.accounts.find(account => account.active) ?? ledgerStore.accounts[0]
		const ledgerRef = typeof ledgerAccount?.usageRef === 'string' ? ledgerAccount.usageRef : 'GROK_BUILD_OAUTH'
		if (ledgerAccount?.id) incrementInFlight('grok-build', ledgerAccount.id)
		let inFlightReleased = false
		const releaseInFlight = () => {
			if (inFlightReleased || !ledgerAccount?.id) return
			inFlightReleased = true
			decrementInFlight('grok-build', ledgerAccount.id)
		}
		usageAttempt(this.name, ledgerRef, settings.model || undefined)

		let stdout = ''
		let stderr = ''
		let cancelled = false
		let settled = false
		let timedOut = false
		let exitReported = false
		let exitInfo
		let resolveExit
		const exitPromise = new Promise((resolve) => {
			resolveExit = resolve
		})

		const settleExit = (payload) => {
			if (exitReported) return
			exitReported = true
			try {
				child.stdout?.destroy()
			} catch {
			}
			try {
				child.stderr?.destroy()
			} catch {
			}
			resolveExit(payload)
		}

		child.stdout?.setEncoding('utf8')
		child.stderr?.setEncoding('utf8')
		child.stdout?.on('data', (chunk) => {
			stdout += chunk
		})
		child.stderr?.on('data', (chunk) => {
			stderr += chunk
			const limit = 200_000
			if (stderr.length > limit) stderr = stderr.slice(-limit)
		})

		const terminate = async () => {
			if (settled) return
			try {
				child.kill('SIGTERM')
			} catch {
			}
			const graceMs = settings.teardownMs
			const exited = await Promise.race([
				exitPromise.then(() => true),
				new Promise((resolve) => setTimeout(() => resolve(false), graceMs)),
			])
			if (!exited) {
				try {
					child.kill('SIGKILL')
				} catch {
				}
			}
			await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, graceMs))])
		}

		/** 中止信号：只在发布前抢占，发布后交由 dispose 收尾。 */
		const onAbort = () => {
			if (settled) return
			cancelled = true
			void terminate()
		}
		if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })

		const timer = settings.timeoutMs > 0
			? setTimeout(() => {
				if (settled) return
				timedOut = true
				void terminate()
			}, settings.timeoutMs)
			: undefined

		let spawnError
		child.on('error', (error) => {
			spawnError = error
			settleExit({ code: undefined, error })
		})
		child.on('exit', (code, sig) => {
			exitInfo = { code, sig }
			setTimeout(() => settleExit({ code, sig }), 400)
		})
		child.on('close', (code, sig) => {
			settleExit({ code: code ?? exitInfo?.code, sig: sig ?? exitInfo?.sig })
		})

		let observedUsage
		let observedModel
		const result = exitPromise.then(({ code, sig, error }) => {
			settled = true
			releaseInFlight()
			if (timer !== undefined) clearTimeout(timer)
			if (signal !== undefined) signal.removeEventListener('abort', onAbort)

			const stderrTail = settings.stderrTailLines > 0
				? stderr.split(/\r?\n/).filter((line) => line.trim().length > 0).slice(-settings.stderrTailLines).join('\n')
				: ''

			if (error !== undefined || spawnError !== undefined) {
				const detail = spawnError ?? error
				return {
					output: [],
					stopReason: 'error',
					diagnostic: truncateBytes(`${this.prefix}: 无法启动 ${settings.command}：${detail?.message ?? String(detail)}`, DIAGNOSTIC_MAX_BYTES),
				}
			}
			if (timedOut) {
				return {
					output: [],
					stopReason: 'error',
					diagnostic: truncateBytes(`${this.prefix}: grok 超过 timeoutMs=${settings.timeoutMs} 未结束，已终止${stderrTail.length > 0 ? `\n${stderrTail}` : ''}`, DIAGNOSTIC_MAX_BYTES),
				}
			}
			if (cancelled || sig !== null) {
				const parsed = parseForStopReason()
				return {
					output: parsed.text.length > 0 ? [{ type: 'text', text: parsed.text }] : [],
					stopReason: 'aborted',
				}
			}

			const parsed = parseForStopReason()
			if (parsed.error !== undefined && code !== 0) {
				return {
					output: parsed.text.length > 0 ? [{ type: 'text', text: parsed.text }] : [],
					stopReason: mapStopReason(parsed.stopReason, code ?? 1),
					diagnostic: truncateBytes(`${this.prefix}: grok 退出码 ${code}：${parsed.error}${stderrTail.length > 0 ? `\n${stderrTail}` : ''}`, DIAGNOSTIC_MAX_BYTES),
				}
			}
			if (code !== 0) {
				return {
					output: parsed.text.length > 0 ? [{ type: 'text', text: parsed.text }] : [],
					stopReason: mapStopReason(parsed.stopReason, code ?? 1),
					diagnostic: truncateBytes(`${this.prefix}: grok 退出码 ${code}${stderrTail.length > 0 ? `\n${stderrTail}` : ''}`, DIAGNOSTIC_MAX_BYTES),
				}
			}
			if (parsed.error !== undefined) {
				return {
					output: parsed.text.length > 0 ? [{ type: 'text', text: parsed.text }] : [],
					stopReason: 'error',
					diagnostic: truncateBytes(`${this.prefix}: ${parsed.error}`, DIAGNOSTIC_MAX_BYTES),
				}
			}
			const denied = permissionDenials(stderr)
			if (denied.length > 0) {
				return {
					output: parsed.text.length > 0 ? [{ type: 'text', text: parsed.text }] : [],
					stopReason: 'completed',
					diagnostic: truncateBytes(`${this.prefix}: 有工具调用因无人可批准而未执行\n${denied.join('\n')}`, DIAGNOSTIC_MAX_BYTES),
				}
			}
			return {
				output: parsed.text.length > 0 ? [{ type: 'text', text: parsed.text }] : [],
				stopReason: mapStopReason(parsed.stopReason, 0),
			}
		})

		function parseForStopReason() {
			const parsed = settings.outputFormat === 'json' ? parseJsonFormat(stdout) : parseStreamingJson(stdout)
			observedUsage = parsed.usage
			if (typeof parsed.model === 'string' && parsed.model.trim().length > 0) observedModel = parsed.model
			return parsed
		}
		// Record the settled call once, after the parser has seen the final spend
		// fields. Cancellation is not treated as a provider failure.
		result.then((outcome) => {
			const model = observedModel || settings.model || undefined
			usageOutcome(this.name, ledgerRef, {
				usage: normalizedTokenUsage(observedUsage),
				...(model ? { model } : {}),
				failure: outcome.stopReason === 'error'
					? { code: /429|rate.?limit|quota|resource.?exhaust/i.test(outcome.diagnostic ?? '') ? 'QUOTA' : 'PROVIDER_ERROR', message: String(outcome.diagnostic ?? '').slice(0, 200) }
					: null,
				completed: outcome.stopReason === 'completed',
			})
		})

		let disposed
		return {
			id: runId,
			localAgent: undefined,
			result,
			dispose: async () => {
				if (disposed !== undefined) return disposed
				disposed = (async () => {
					await terminate()
					try {
						await result
					} catch {
					}
					await rm(runDir, { recursive: true, force: true }).catch(() => undefined)
				})()
				return disposed
			},
		}
	}
}

function normalizeConfig(config) {
	const merged = {
		enabled: true,
		providerName: 'grok-build',
		command: '',
		commandArgs: [],
		model: '',
		effort: '',
		permissionMode: 'acceptEdits',
		alwaysApprove: false,
		allow: [],
		deny: [],
		disallowedTools: [],
		maxTurns: 0,
		noSubagents: true,
		timeoutMs: 1_800_000,
		teardownMs: 5_000,
		outputFormat: 'streaming-json',
		cwd: '',
		stderrTailLines: 40,
		env: {},
		extraArgs: [],
		noAutoUpdate: true,
		...config,
	}
	if (!PERMISSION_MODES.includes(merged.permissionMode)) {
		throw new Error(`grok-subagent: permissionMode "${merged.permissionMode}" 不是 grok 支持的取值（${PERMISSION_MODES.join(' | ')}）`)
	}
	if (!OUTPUT_FORMATS.includes(merged.outputFormat)) {
		throw new Error(`grok-subagent: outputFormat "${merged.outputFormat}" 只能是 ${OUTPUT_FORMATS.join(' | ')}`)
	}
	const grokSelection = resolveGrokLaunch(typeof config?.command === 'string' ? config.command : '', process.env)
	merged.command = grokSelection.command
	merged.managedLaunch = grokSelection.managed
	merged.cwdOverride = validateConfiguredCwd(merged.cwd)
	for (const key of ['allow', 'deny', 'disallowedTools', 'extraArgs']) {
		if (!Array.isArray(merged[key])) merged[key] = []
	}
	return merged
}

/** Same-origin JSON reply for the settings card. */
function jsonReply(value, status = 200) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8' },
	})
}

/** Cordis 插件入口。 */
export function apply(ctx, config) {
	const configuredCommand = typeof config?.command === 'string' ? config.command : ''
	const settings = normalizeConfig(config ?? {})
	try { cleanupStaleClientStaging({ env: process.env }) } catch {}
	registerGoogleAgent(ctx, { enabled: settings.enabled !== false, command: '', model: '' })
	registerExternalAgents(ctx)
	const provider = new GrokSubagentProvider(settings, 'provider-agents/grok-build')
	const registered = settings.enabled !== false
	/** Re-read managed/system selection after a client-manager state change. */
	const refreshGrokSelection = () => {
		const selection = resolveGrokLaunch(configuredCommand, process.env)
		settings.command = selection.command
		settings.managedLaunch = selection.managed
		return settings
	}
	/**
	 * Re-project ACP profiles after a managed client state change: Grok profiles
	 * through applyAccountStore (or the node-mode projection), Antigravity
	 * through projectGoogleAcp, external agents through projectExternalAgentsAcp.
	 */
	const reprojectAfterClientChange = async (event) => {
		try {
			if (event?.providerId === 'grok-build') {
				refreshGrokSelection()
				const store = loadStore()
				if (store.accounts.length > 0) await projectGrokAccounts(editorCtx ?? ctx, settings, store)
			} else if (event?.providerId === 'google-ai-plan') {
				await projectGoogleAcp(editorCtx ?? ctx, resolveAgy())
			} else {
				await projectExternalAgentsAcp(editorCtx ?? ctx, loadExternalAgentStore(), process.env)
			}
		} catch (error) {
			ctx.logger?.warn?.(`provider-agents: failed to reproject after client change: ${String(error?.message ?? error)}`)
		}
	}
	if (registered) {
		ctx.subagents.registerProvider(provider)
		ctx.logger?.info?.(`provider-agents: Agent Provider "${provider.name}" 已注册（官方 CLI=${settings.command}, permissionMode=${settings.alwaysApprove ? 'always-approve' : settings.permissionMode}, outputFormat=${settings.outputFormat}）`)
	}
	// Re-project saved Grok accounts through configEditor on startup or plugin
	// reload. This upgrades previously written ACP profiles (for example from
	// --always-approve) without anyone editing the DSH profile by hand.
	let editorCtx
	if (typeof ctx.inject === 'function') ctx.inject(['configEditor'], (child) => {
		editorCtx = child
		let timer
		let disposed = false
		let attempts = 0
		const project = () => {
			timer = scheduleOutsideHotReload(child, async () => {
				if (disposed) return
				const store = loadStore()
				if (store.accounts.length === 0) return
				try {
					await projectGrokAccounts(child, settings, store)
				} catch (error) {
					if (!disposed && /HMR transactions cannot be nested/i.test(String(error?.message ?? error)) && attempts < 20) {
						attempts += 1
						project()
						return
					}
					ctx.logger?.warn?.(`provider-agents: failed to project saved Grok accounts: ${String(error?.message ?? error)}`)
				}
			}, attempts === 0 ? 700 : 1000)
		}
		project()
		const unsubscribe = subscribeExternalCompaction(() => {
			if (disposed) return
			clearTimeout(timer)
			project()
		})
		child.effect(() => () => {
			disposed = true
			unsubscribe()
			clearTimeout(timer)
			if (editorCtx === child) editorCtx = undefined
		}, 'provider-agents: project saved Grok ACP profiles')
	})

	// Settings surface for the provider-agents component. It reports only
	// configuration and metadata; the official CLI remains the owner of login.
	if (typeof ctx.inject === 'function') ctx.inject(['connection'], (child) => {
		if (typeof child.connection?.fetch?.register !== 'function') return
		let testing = false
		let accountTesting = false
		const loginJobs = new Map()
		child.effect(() => () => {
			for (const job of loginJobs.values()) {
				clearLoginTimeout(job)
				try { job.child?.kill() } catch {}
				if (job.home && !job.committed) {
					try { rmSync(job.home, { recursive: true, force: true }) } catch {}
				}
				if (job.home) removeDirIfEmpty(dirname(job.home))
			}
			loginJobs.clear()
		}, 'provider-agents: Grok login cleanup')
		child.effect(() => child.connection.fetch.register({
			path: '/api/provider-agents-catalog',
			methods: ['GET'],
			requestBody: 'buffered',
			fetch: async () => jsonReply(JSON.parse(readFileSync(new URL('./provider-catalog.json', import.meta.url), 'utf8'))),
		}), 'provider-agents: unified provider catalog')
		child.effect(() => child.connection.fetch.register({
			path: '/api/provider-agent-accounts',
			methods: ['POST'],
			requestBody: 'buffered',
			fetch: async (request) => {
				let input
				try { input = await request.json() } catch { return jsonReply({ ok: false, error: '请求 JSON 无效' }) }
				const current = loadStore()
				const account = current.accounts.find(a => a.id === input?.id)
				if (input?.action === 'remove' && account) {
					const check = checkAccountInUse({ providerId: 'grok-build', accountId: account.id })
					if (check.inUse) {
						return jsonReply({ ok: false, code: 'ACCOUNT_IN_USE', inUse: true, count: check.count, error: check.message }, 409)
					}
				}
				if (input?.action === 'login-start') {
					for (const prev of loginJobs.values()) {
						clearLoginTimeout(prev)
						try { prev.child?.kill() } catch {}
						if (prev.home && !prev.committed) {
							try { rmSync(prev.home, { recursive: true, force: true }) } catch {}
							removeDirIfEmpty(dirname(prev.home))
						}
					}
					loginJobs.clear()
					const id = `grok-login-${Date.now().toString(36)}`
					const home = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'provider-agent-auth', id)
					mkdirSync(home, { recursive: true })
					const loginSpawn = grokSpawnSpec(settings, ['login', '--device-auth'])
					const child = spawn(loginSpawn.command, loginSpawn.args, { env: { ...process.env, ...settings.env, GROK_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: loginSpawn.shell })
					const job = { child, home, id, output: '', exitCode: null, authUrl: '', deviceCode: '', browserOpened: false, committed: false }
					const parseLoginOutput = () => {
						if (!job.authUrl) {
							const match = /https?:\/\/[^\s"'<>]+/i.exec(job.output)
							if (match) {
								job.authUrl = match[0]
								if (!job.browserOpened) job.browserOpened = openSystemBrowser(job.authUrl)
							}
						}
						if (!job.deviceCode) {
							const code = extractDeviceCodeFromText(job.output)
							if (code) job.deviceCode = code
						}
					}
					const collect = (chunk) => {
						job.output = (job.output + String(chunk)).replace(/\x1b\[[0-9;]*m/g, '').slice(-2500)
						parseLoginOutput()
					}
					child.stdout.on('data', collect)
					child.stderr.on('data', collect)
					child.on('error', (error) => { job.exitCode = -1; job.output = `官方登录进程启动失败：${error.message}` })
					child.on('exit', (code) => { job.exitCode = code ?? -1 })
					loginJobs.set(id, job)
					job.timeoutTimer = setTimeout(() => {
						job.timeoutTimer = undefined
						if (loginJobs.get(id) !== job) return
						loginJobs.delete(id)
						try { job.child?.kill() } catch {}
						if (job.home && !job.committed) {
							try { rmSync(job.home, { recursive: true, force: true }) } catch {}
							removeDirIfEmpty(dirname(job.home))
						}
					}, LOGIN_JOB_TTL_MS)
					job.timeoutTimer.unref?.()
					for (let n = 0; n < 15 && job.exitCode === null && !(job.authUrl && job.deviceCode); n += 1) {
						await new Promise((resolve) => setTimeout(resolve, 100))
					}
					parseLoginOutput()
					const msg = job.deviceCode
						? (job.browserOpened ? '已在浏览器中打开 Grok 登录页，请输入下方设备码完成授权。' : '请在官方登录页输入下方设备码完成授权。')
						: (job.browserOpened ? '已在浏览器中打开 Grok 官方登录页，完成后将自动添加账号。' : (job.output.trim() || '正在启动 Grok 官方登录，完成后会自动添加账号。'))
					return jsonReply({
						ok: true,
						login: {
							id,
							status: 'waiting',
							authUrl: job.authUrl,
							deviceCode: job.deviceCode,
							browserOpened: job.browserOpened,
							message: msg,
						},
					})
				}
				if (input?.action === 'login-cancel') {
					const job = [...loginJobs.values()].at(-1)
					if (job) {
						loginJobs.delete(job.id)
						clearLoginTimeout(job)
						try { job.child?.kill() } catch {}
						if (job.home && !job.committed) {
							try { rmSync(job.home, { recursive: true, force: true }) } catch {}
							removeDirIfEmpty(dirname(job.home))
						}
					}
					return jsonReply({ ok: true, login: { status: 'cancelled', message: '已取消官方登录。' } })
				}
				if (input?.action === 'login-status') {
					const job = [...loginJobs.values()].at(-1)
					if (!job) return jsonReply({ ok: true, login: { status: 'idle', message: '当前没有进行中的登录。' } })
					const authReady = statSync(join(job.home, 'auth.json'), { throwIfNoEntry: false })?.size > 0
					if (!authReady && job.exitCode === null) {
						const msg = job.deviceCode
							? (job.browserOpened ? '已在浏览器中打开 Grok 登录页，请输入下方设备码完成授权。' : '请在官方登录页输入下方设备码完成授权。')
							: `仍在等待官方登录完成。${job.output.trim().slice(-900)}`
						return jsonReply({
							ok: true,
							login: {
								id: job.id,
								status: 'waiting',
								authUrl: job.authUrl,
								deviceCode: job.deviceCode,
								browserOpened: job.browserOpened,
								message: msg,
							},
						})
					}
					if (!authReady) {
						loginJobs.delete(job.id)
						clearLoginTimeout(job)
						try { rmSync(job.home, { recursive: true, force: true }) } catch {}
						removeDirIfEmpty(dirname(job.home))
						return jsonReply({ ok: false, error: `官方登录未生成 auth.json（exit ${job.exitCode}）。${job.output.trim().slice(-900)}` })
					}
					const newIdentity = readAuthIdentity(job.home)
					const newKey = grokIdentityKey(newIdentity)
					if (newKey) {
						const existing = current.accounts.find((account) => {
							const stored = typeof account.identityKey === 'string' ? account.identityKey : ''
							const accountKey = stored || grokIdentityKey(readAuthIdentity(account.home))
							return accountKey.length > 0 && accountKey === newKey
						})
						if (existing) {
							try { rmSync(job.home, { recursive: true, force: true }) } catch {}
							removeDirIfEmpty(dirname(job.home))
							loginJobs.delete(job.id)
							clearLoginTimeout(job)
							const msg = `账号「${existing.label}」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`
							return jsonReply({
								ok: false,
								duplicate: true,
								code: 'ACCOUNT_ALREADY_EXISTS',
								existingAccount: { id: existing.id, label: existing.label, email: newIdentity?.email || '' },
								error: msg,
								accounts: listAccounts(current),
								loadBalance: current.loadBalance === true,
								login: { id: job.id, status: 'duplicate', duplicate: true, message: msg },
							})
						}
					}
					const label = newIdentity?.name || `Grok 账号 ${current.accounts.length + 1}`
					const next = { version: 1, accounts: [...current.accounts, { id: job.id, label, home: job.home, active: current.accounts.length === 0, autoLabel: true, ...(newKey ? { identityKey: newKey } : {}) }], loadBalance: current.loadBalance === true }
					try {
						job.committed = true
						await projectGrokAccounts(editorCtx ?? ctx, settings, next)
						loginJobs.delete(job.id)
						clearLoginTimeout(job)
						return jsonReply({ ok: true, added: true, accounts: listAccounts(next), loadBalance: next.loadBalance === true, login: { id: job.id, status: 'authenticated', message: `已完成登录并添加账号「${label}」。` } })
					} catch (error) { return jsonReply({ ok: false, error: String(error?.message ?? error).slice(0, 500) }) }
				}
				if (input?.action === 'test') {
					if (!account) return jsonReply({ ok: false, error: '账号不存在' })
					if (accountTesting) return jsonReply({ ok: false, error: '已有账号测试正在运行' })
					accountTesting = true
					const started = Date.now()
					let run
					try {
						const probe = new GrokSubagentProvider({ ...settings, env: { ...settings.env, GROK_HOME: account.home } }, `provider-agents/account-test/${account.id}`)
						run = await probe.start({
							label: `Grok account ${account.id} login check`,
							prompt: [{ type: 'text', text: 'This is a connectivity check. Do not use tools. Reply with exactly: GROK_ACCOUNT_READY' }],
							parent: { session: { header: { cwd: settings.cwdOverride ?? process.cwd() } } },
							signal: new AbortController().signal,
						})
						const result = await run.result
						const text = (result.output ?? []).filter(b => b.type === 'text').map(b => b.text).join('').trim()
						return jsonReply({ ok: result.stopReason === 'completed' && text.includes('GROK_ACCOUNT_READY'), elapsedMs: Date.now() - started, output: text.slice(0, 200), route: routeOf(account.id), stopReason: result.stopReason, diagnostic: result.diagnostic })
					} catch (error) {
						return jsonReply({ ok: false, elapsedMs: Date.now() - started, route: routeOf(account.id), error: String(error?.message ?? error).slice(0, 400) })
					} finally { try { await run?.dispose() } catch {} accountTesting = false }
				}
				try {
					const next = mutateAccounts(current, input)
					await applyAccountStore(editorCtx ?? ctx, settings, next)
					return jsonReply({ ok: true, accounts: listAccounts(next), loadBalance: next.loadBalance === true })
				} catch (error) {
					return jsonReply({ ok: false, error: String(error?.message ?? error).slice(0, 500) })
				}
			},
		}), 'provider-agents: native account catalog')
		child.effect(() => child.connection.fetch.register({
			path: '/api/provider-agents-status',
			methods: ['GET'],
			requestBody: 'buffered',
			fetch: async () => {
				const cliPresent = statSync(settings.command, { throwIfNoEntry: false })?.isFile() === true
				const authFilePresent = statSync(join(homedir(), '.grok', 'auth.json'), { throwIfNoEntry: false })?.size > 0
				const statusStore = loadStore()
				return jsonReply({
					ok: true,
					version: 1,
					accounts: listAccounts(statusStore),
					loadBalance: statusStore.loadBalance === true,
					agents: [{
						id: settings.providerName,
						name: 'Grok Build',
						kind: 'cli-agent',
						level: 'L1',
						added: true,
						registered,
						cliPresent,
						authFilePresent,
						permissionMode: settings.alwaysApprove ? 'bypassPermissions' : settings.permissionMode,
						toolName: 'grok_subagent',
						concurrency: 'one-shot',
					}],
				})
			},
		}), 'provider-agents: settings status')
		child.effect(() => child.connection.fetch.register({
			path: '/api/provider-agents-test',
			methods: ['POST'],
			requestBody: 'buffered',
			fetch: async () => {
				if (!registered) return jsonReply({ ok: false, error: 'Agent Provider is disabled' })
				if (testing) return jsonReply({ ok: false, error: 'A Grok Build test is already running' })
				testing = true
				const started = Date.now()
				let run
				try {
					run = await provider.start({
						label: 'provider-agents settings check',
						prompt: [{ type: 'text', text: 'This is a connectivity check. Do not use tools. Reply with exactly: GROK_AGENT_READY' }],
						parent: { session: { header: { cwd: settings.cwdOverride ?? process.cwd() } } },
						signal: new AbortController().signal,
					})
					const result = await run.result
					const text = (result.output ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('').trim()
					return jsonReply({
						ok: result.stopReason === 'completed' && text.includes('GROK_AGENT_READY'),
						elapsedMs: Date.now() - started,
						stopReason: result.stopReason,
						output: text.slice(0, 500),
						diagnostic: typeof result.diagnostic === 'string' ? result.diagnostic.slice(0, 500) : undefined,
					})
				} catch (error) {
					return jsonReply({ ok: false, elapsedMs: Date.now() - started, error: String(error?.message ?? error).slice(0, 500) })
				} finally {
					try { await run?.dispose() } catch {}
					testing = false
				}
			},
		}), 'provider-agents: settings live test')
		child.effect(() => child.connection.fetch.register({
			path: '/api/provider-agent-clients',
			methods: ['GET', 'POST'],
			requestBody: 'buffered',
			fetch: async (request) => {
				try {
					if (request.method === 'GET') {
						let refresh = false
						try {
							if (typeof request.url === 'string' && request.url.length > 0) {
								refresh = new URL(request.url, 'http://localhost').searchParams.get('refresh') === '1'
							}
						} catch {}
						const status = await listAgentClientsStatus({ refresh })
						return jsonReply({ ok: true, ...status })
					}
					let input
					try { input = await request.json() } catch { return jsonReply({ ok: false, code: 'INVALID_JSON', error: '请求 JSON 无效' }, 400) }
					const result = await handleAgentClientAction(input, { onMutated: reprojectAfterClientChange })
					return jsonReply(result.body, result.status)
				} catch (error) {
					return jsonReply({ ok: false, code: 'INTERNAL_ERROR', error: String(error?.message ?? error).slice(0, 600) }, 500)
				}
			},
		}), 'provider-agents: managed agent clients')
	})
}

/** Loader unwrapExports() reads only exports.default. */
export default { name, inject, Config, apply }
