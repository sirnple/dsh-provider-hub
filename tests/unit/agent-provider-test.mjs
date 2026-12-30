
import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import plugin, { apply, Config, name, inject } from '../../plugin/agent-entry.js'

const fixture = fileURLToPath(new URL('../helpers/fixtures/fake-grok.mjs', import.meta.url))
const workdir = fileURLToPath(new URL('../helpers/fixtures/', import.meta.url))

let passed = 0
const failures = []

/** @param {string} label @param {() => Promise<void>|void} body */
async function test(label, body) {
	try {
		await body()
		passed += 1
		console.log(`  ok   ${label}`)
	} catch (error) {
		failures.push({ label, error })
		console.log(`  FAIL ${label}\n       ${error instanceof Error ? error.message : String(error)}`)
	}
}

function makeCtx() {
	const registered = new Map()
	const logs = []
	return {
		registered,
		logs,
		subagents: {
			registerProvider(provider) {
				registered.set(provider.name, provider)
				return () => registered.delete(provider.name)
			},
		},
		logger: {
			info: (message) => logs.push(message),
			warn: (message) => logs.push(message),
		},
	}
}

function makeRequest(prompt = 'hello grok', options = {}) {
	const controller = new AbortController()
	return {
		controller,
		request: {
			label: 'test delegation',
			prompt: [{ type: 'text', text: prompt }],
			parent: { session: { header: { cwd: workdir } } },
			signal: controller.signal,
			descriptor: { version: 3, mode: 'one-shot', provider: 'grok-build' },
			...options,
		},
	}
}

function boot(config = {}) {
	const ctx = makeCtx()
	apply(ctx, {
		command: process.execPath,
		commandArgs: [fixture],
		...config,
	})
	const provider = ctx.registered.get(config.providerName ?? 'grok-build')
	assert.ok(provider, 'provider 未注册')
	return { ctx, provider }
}

async function countRunDirs() {
	const entries = await readdir(tmpdir())
	return entries.filter((entry) => entry.startsWith('dsh-provider-agent-grok-')).length
}

console.log('dsh-grok-subagent contract tests')

await test('导出形状符合 loader 的 unwrapExports 约定', () => {
	assert.equal(name, 'providerAgentsGrok')
	assert.deepEqual(inject, ['subagents'])
	assert.equal(typeof apply, 'function')
	assert.equal(plugin.name, name)
	assert.equal(plugin.apply, apply)
	assert.ok(Config, 'Config 缺失会让 cordis 跳过配置校验')
})

await test('Config 会给出默认值并拒绝非法 permissionMode', () => {
	const resolved = new Config({})
	assert.equal(resolved.providerName, 'grok-build')
	assert.equal(resolved.permissionMode, 'acceptEdits')
	assert.equal(resolved.outputFormat, 'streaming-json')
	assert.equal(resolved.noSubagents, true)
	assert.throws(() => new Config({ permissionMode: 'yolo' }), /permissionMode/)
})

await test('apply 在 enabled=false 时不注册 provider', () => {
	const ctx = makeCtx()
	apply(ctx, { enabled: false })
	assert.equal(ctx.registered.size, 0)
})

await test('provider 广告 out-of-process 的零能力集', () => {
	const { provider } = boot()
	assert.equal(provider.name, 'grok-build')
	assert.deepEqual(provider.capabilities, {
		agentOptions: false,
		agentPreset: false,
		outputSchema: false,
		depthLimit: false,
	})
	assert.equal(provider.inheritsParentContext, false)
})

await test('streaming-json：累加 text 事件，end 决定 completed', async () => {
	const { provider } = boot()
	const { request } = makeRequest('hello grok')
	const run = await provider.start(request)
	const result = await run.result
	assert.equal(result.stopReason, 'completed')
	assert.deepEqual(result.output, [{ type: 'text', text: 'fake grok result' }])
	assert.equal(result.diagnostic, undefined)
	await run.dispose()
})

await test('提示词经 --prompt-file 传入，不被 argv 转义破坏', async () => {
	const { provider } = boot({ env: { FAKE_GROK_ECHO_PROMPT: '1' } })
	const prompt = 'line1 "quoted" & 中文 <xml> %PATH%'
	const { request } = makeRequest(prompt)
	const run = await provider.start(request)
	const result = await run.result
	assert.equal(result.stopReason, 'completed')
	assert.equal(result.output[0].text, `echo:${prompt}`)
	await run.dispose()
})

await test('json 格式：读 .text 与 .stopReason', async () => {
	const { provider } = boot({ outputFormat: 'json' })
	const { request } = makeRequest()
	const run = await provider.start(request)
	const result = await run.result
	assert.equal(result.stopReason, 'completed')
	assert.deepEqual(result.output, [{ type: 'text', text: 'fake grok result' }])
	await run.dispose()
})

await test('streaming-json 的 max_tokens 映射成 max-tokens', async () => {
	const { provider } = boot({ env: { FAKE_GROK_STOP: 'max_tokens' } })
	const { request } = makeRequest()
	const run = await provider.start(request)
	const result = await run.result
	assert.equal(result.stopReason, 'max-tokens')
	await run.dispose()
})

await test('error 事件 + 非零退出：stopReason=error 且带诊断', async () => {
	const { provider } = boot({ env: { FAKE_GROK_MODE: 'error' } })
	const { request } = makeRequest()
	const run = await provider.start(request)
	const result = await run.result
	assert.equal(result.stopReason, 'error')
	assert.ok(typeof result.diagnostic === 'string' && result.diagnostic.includes('fake failure'), `诊断不含失败原因：${result.diagnostic}`)
	await run.dispose()
})

await test('纯非零退出：诊断带退出码与 stderr 尾部', async () => {
	const { provider } = boot({ env: { FAKE_GROK_MODE: 'exit1' } })
	const { request } = makeRequest()
	const run = await provider.start(request)
	const result = await run.result
	assert.equal(result.stopReason, 'error')
	assert.ok(result.diagnostic.includes('退出码 1'), result.diagnostic)
	assert.ok(result.diagnostic.includes('authentication failed'), result.diagnostic)
	await run.dispose()
})

await test('可执行文件不存在：start 成功但 result 带启动诊断', async () => {
	const { provider } = boot({ command: 'definitely-not-a-real-grok-binary', commandArgs: [] })
	const { request } = makeRequest()
	const run = await provider.start(request)
	const result = await run.result
	assert.equal(result.stopReason, 'error')
	assert.ok(result.diagnostic.includes('无法启动'), result.diagnostic)
	await run.dispose()
})

await test('timeoutMs 到点后终止子进程并报超时', async () => {
	const { provider } = boot({ env: { FAKE_GROK_MODE: 'hang' }, timeoutMs: 600, teardownMs: 600 })
	const { request } = makeRequest()
	const startedAt = Date.now()
	const run = await provider.start(request)
	const result = await run.result
	const elapsed = Date.now() - startedAt
	assert.equal(result.stopReason, 'error')
	assert.ok(result.diagnostic.includes('timeoutMs=600'), result.diagnostic)
	assert.ok(elapsed < 15_000, `超时收尾耗时 ${elapsed}ms，超过 15s`)
	await run.dispose()
})

await test('abort：signal 中断后 stopReason=aborted 且不残留运行目录', async () => {
	const before = await countRunDirs()
	const { provider } = boot({ env: { FAKE_GROK_MODE: 'hang' }, timeoutMs: 60_000, teardownMs: 800 })
	const { request, controller } = makeRequest()
	const run = await provider.start(request)
	setTimeout(() => controller.abort(), 250)
	const result = await run.result
	assert.equal(result.stopReason, 'aborted')
	await run.dispose()
	const after = await countRunDirs()
	assert.equal(after, before, `运行目录未清理：before=${before} after=${after}`)
})

await test('dispose 幂等：重复调用不抛错', async () => {
	const { provider } = boot()
	const { request } = makeRequest()
	const run = await provider.start(request)
	await run.result
	await run.dispose()
	await run.dispose()
})

await test('发布前已 abort：start 直接拒绝', async () => {
	const { provider } = boot()
	const { request, controller } = makeRequest()
	controller.abort()
	await assert.rejects(() => provider.start(request), /已被取消/)
})

await test('配置 cwd 必须是存在的绝对目录', () => {
	const ctx = makeCtx()
	assert.throws(() => apply(ctx, { cwd: 'relative/path' }), /绝对路径/)
	assert.throws(() => apply(ctx, { cwd: join(workdir, 'nope-not-here') }), /不是可进入的目录/)
	apply(ctx, { cwd: workdir, command: process.execPath, commandArgs: [fixture] })
	assert.equal(ctx.registered.size, 2)
})

await test('子进程运行目录在 dispose 后消失', async () => {
	const { provider } = boot({ env: { FAKE_GROK_MODE: 'slow' } })
	const { request } = makeRequest()
	const run = await provider.start(request)
	const during = await countRunDirs()
	await run.result
	await run.dispose()
	const after = await countRunDirs()
	assert.ok(during >= 1, `运行中未见临时目录：during=${during}`)
	assert.ok(after < during, `dispose 后临时目录仍在：during=${during} after=${after}`)
	assert.equal(existsSync(join(tmpdir(), 'dsh-grok-subagent-nonexistent')), false)
})

await test('子进程派生出继承管道的常驻进程时，仍以 exit 收尾（回归）', async () => {
	const { provider } = boot({ env: { FAKE_GROK_MODE: 'daemon' }, timeoutMs: 20_000, teardownMs: 500 })
	const { request } = makeRequest()
	const startedAt = Date.now()
	const run = await provider.start(request)
	const result = await run.result
	const elapsed = Date.now() - startedAt
	assert.equal(result.stopReason, 'completed')
	assert.deepEqual(result.output, [{ type: 'text', text: 'fake grok result' }])
	assert.ok(elapsed < 5_000, `收尾耗时 ${elapsed}ms：'close' 没来时必须靠 'exit' 兜住`)
	await run.dispose()
})

await test('退出码 0 但 stderr 有审批拒绝：completed 且带 diagnostic', async () => {
	const { provider } = boot({ env: { FAKE_GROK_MODE: 'permission' } })
	const { request } = makeRequest()
	const run = await provider.start(request)
	const result = await run.result
	assert.equal(result.stopReason, 'completed')
	assert.ok(typeof result.diagnostic === 'string' && result.diagnostic.includes('permission required'), String(result.diagnostic))
	await run.dispose()
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
	for (const failure of failures) console.error(`\n${failure.label}\n${failure.error?.stack ?? failure.error}`)
	process.exit(1)
}
