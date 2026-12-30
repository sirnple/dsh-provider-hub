#!/usr/bin/env node
/**
 * 假 grok：只实现本插件依赖的那部分 headless 契约，用来离线验证解析与收尾逻辑。
 * 契约依据 ~/.grok/docs/user-guide/14-headless-mode.md:165-305 与 :661-668。
 *
 * env:
 *   FAKE_GROK_MODE = ok | error | exit1 | hang | slow | daemon
 *   FAKE_GROK_ECHO_PROMPT = "1" 时把读到的提示词回显进 text 事件
 */

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

const argv = process.argv.slice(2)

/** @param {string} flag */
function flagValue(flag) {
	const index = argv.indexOf(flag)
	return index >= 0 && index + 1 < argv.length ? argv[index + 1] : undefined
}

const promptFile = flagValue('--prompt-file')
const format = flagValue('--output-format') ?? 'plain'
const mode = process.env.FAKE_GROK_MODE ?? 'ok'
const prompt = promptFile === undefined ? '' : readFileSync(promptFile, 'utf8')

/** @param {object} value */
function emit(value) {
	process.stdout.write(`${JSON.stringify(value)}\n`)
}

if (mode === 'hang') {
	// 永不退出，验证 timeoutMs 与 teardown 阶梯。
	setInterval(() => {}, 1_000)
} else if (mode === 'slow') {
	setTimeout(run, 400)
} else {
	run()
}

function run() {
	if (mode === 'exit1') {
		process.stderr.write('fake-grok: authentication failed (exit 1)\n')
		process.exit(1)
	}

	const text = process.env.FAKE_GROK_ECHO_PROMPT === '1'
		? `echo:${prompt}`
		: 'fake grok result'

	if (format === 'json') {
		process.stdout.write(`${JSON.stringify({
			text,
			stopReason: mode === 'error' ? 'end_turn' : 'end_turn',
			sessionId: 'fake-session-1',
			requestId: 'fake-request-1',
			cwd: flagValue('--cwd') ?? process.cwd(),
			num_turns: 1,
			usage: { input_tokens: 10, output_tokens: 5 },
			...(mode === 'error' && {
				type: 'error',
				message: "Couldn't start session: fake failure",
			}),
		})}\n`)
		process.exit(mode === 'error' ? 1 : 0)
	}

	emit({ type: 'thought', data: 'thinking about the prompt' })
	emit({ type: 'tool_call', toolCallId: 'call_1', title: 'Read', kind: 'read', status: 'in_progress', toolName: 'read_file', rawInput: { path: 'a.txt' }, content: [], locations: [] })
	emit({ type: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [], rawOutput: { lines: 1 }, locations: [] })
	emit({ type: 'text', data: text.slice(0, 4) })
	emit({ type: 'text', data: text.slice(4) })

	if (mode === 'error') {
		emit({ type: 'error', message: "Couldn't start session: fake failure", sessionId: 'fake-session-1' })
		process.exit(1)
	}

	emit({
		type: 'usage',
		messageId: 'resp_1',
		stopReason: 'end_turn',
		usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_tokens: 0 },
	})
	if (mode === 'permission') {
		// 本机实测形态：审批被拒但退出码仍为 0，只在 stderr 留一行。
		process.stderr.write('permission required: Edit calc.py was not run, as a headless run cannot ask for approval\n')
	}

	emit({
		type: 'end',
		stopReason: process.env.FAKE_GROK_STOP ?? 'end_turn',
		sessionId: 'fake-session-1',
		requestId: 'fake-request-1',
		cwd: flagValue('--cwd') ?? process.cwd(),
		num_turns: 1,
		usage: { input_tokens: 10, output_tokens: 5 },
	})

	if (mode === 'daemon') {		// 复刻本机真况：grok 派生常驻进程并让它继承 stdout/stderr 管道，
		// 于是父进程退出后 Node 的 'close' 不会到来。插件必须以 'exit' 为准。
		spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], {
			stdio: 'inherit',
			detached: true,
		}).unref()
	}

	process.exit(0)
}
