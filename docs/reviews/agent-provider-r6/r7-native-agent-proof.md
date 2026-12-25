# r7 原生 Agent 验收：Grok Build · ACP

日期：2026-12-23，Asia/Shanghai。发布版本保持 **`@sirnple/dsh-provider-hub@0.4.0`**。上游原生 ACP peer 是独立安装的 `@zaimokuza/dsh-acp-adapter@0.3.0-rc.4.5`，运行 DSH `0.3.0-rc.4`；官方 CLI 为 `grok 1.0.77 (50ca579fa996)`。未创建 git commit。原生成员验收后，按真实主会话反馈补充关闭厂商内置子代理及 DSH 委派路由，见 [r7-native-delegation-fix.md](r7-native-delegation-fix.md)；随后启用已有对话交接，见 [r7-existing-conversation-handoff.md](r7-existing-conversation-handoff.md)。当前启动配置另含 `env.GROK_SUBAGENTS='0'`、`handoffHistoryTool: true`；当前制品哈希以交接记录为准，本文末尾的 4644 字节代理哈希是历史验收版本。

## 实现

本包新增 `plugin/grok-acp-proxy.js` 并包含在发布 tarball 内。它是上游 peer 启动的 ACP stdio 兼容传输，官方 CLI 仍负责模型、原生系统提示、原生工具、ACP 会话、resume、权限请求和官方用量记录；上游 peer 仍负责把 `acp-grok` 投影成 DSH native Agent、工具桥及 durable binding。

代理只处理 `session/prompt` 请求，移除 DSH 每回合生成的这些文本块：`Current DSH tools connection`、`Replace prior DSH runtime-context and skill-catalog`、`Current host instructions`、`<system-reminder>`。实际用户文本和其他内容块原样保留；其他 JSON-RPC 帧不改写。此处理解决了直接连接时第二回合触发的官方 API HTTP 403；官方自己的系统提示和会话历史没有被替换。

当前 profile 的 `dsh-acp-adapter.config.agents.grok`：

```yaml
name: Grok Build
command: 'C:\Program Files\nodejs\node.exe'
args:
  - 'C:\Users\Administrator\.dsh\profiles\desktop\node_modules\@sirnple\dsh-provider-hub\grok-acp-proxy.js'
  - 'C:\Users\Administrator\.grok\bin\grok.exe'
  - agent
  - --always-approve
  - stdio
loginHint: 'grok login'
```

`aiApproval: false`、`createAgentSessionTool: false`、`handoffHistoryTool: false`、`highRiskAction: deny`。profile 的 `subagent-model-selection-settings.allowedModels` 含 `acp-grok/grok-4.7`、`grok-4.7-build-fast`、`grok-4.6`；正式验收只使用 `grok-4.7`。原生路由及模型来自上游向官方 CLI 的实际 ACP 探测。

## 七条真机验收

同一个正式成员贯穿以下回合：

| 项目 | 值 |
| --- | --- |
| DSH 名称 | `grok-native-proxy-a` |
| DSH childId | `35d437a1-ca46-4b25-acec-aefda7bb839a` |
| 成员形式 | `subagent/catalog mode=continuable`，原生子会话而非 LLM route 占位 |
| DSH 模型选择 | `provider=acp-grok`, `model=grok-4.7`, `reasoningEffort=high` |
| 上游 sidecar binding | `acp_provider_id=acp-grok`, `acp_session_id=01a2a1ec-b388-7281-a7fc-05fe10feb75d` |
| 官方 Grok 会话 | `~/.grok/sessions/C%3A%5CUsers%5CAdministrator%5Crepos/01a2a1ec-b388-7281-a7fc-05fe10feb75d/` |
| DSH 子日志 | `~/.dsh/sessions/--C-Users-Administrator-repos--/35d437a1-ca46-4b25-acec-aefda7bb839a/session.v4.jsonl.zstd` |

### 1. 稳定身份与多轮上下文

DSH 子日志的 `assistant/message.data.message.source` 为 `kind=model, provider=acp-grok, model=grok-4.7`，`replayState.response.kind=dsh-acp`，`ownerDshSessionId=35d437a1-ca46-4b25-acec-aefda7bb839a`，`profileId=grok`，`agentSessionId=01a2a1ec-b388-7281-a7fc-05fe10feb75d`。

| DSH turn | 子日志时间（Unix ms） | 原生成员实际回复 |
| --- | --- | --- |
| 1 | 1798012976462 | `NATIVE_PROXY_TURN_ONE` |
| 2 | 1798012999739 | `NATIVE_PROXY_TURN_TWO` |
| 3 | 1798013027908 | `NATIVE_PROXY_TURN_ONE/NATIVE_PROXY_TURN_TWO/THIRD` |
| 7 | 1798013278584 | `NATIVE_PROXY_TURN_ONE/NATIVE_PROXY_TURN_TWO/CANCEL_RECOVERED` |
| 8 | 最终安装版复验 | `INSTALLED_0_4_0_NATIVE_OK` |

第三回合没有工具，只凭原生会话历史复述了前两回合实际返回的 token；第七回合在取消后仍记得它们。每次从 inactive 恢复同一 DSH childId 和同一官方 ACP sessionId。第八回合在 0.4.0 更新包安装、profile 重新加载并改用已安装包内代理路径后完成。

### 2. 收件箱与消息归属

DSH `send_message(agent="grok-native-proxy-a", message=...)` 每次返回 delivered。子日志中对应 `agent/inbox/spliced` 将 `source.kind=agent-message`、`senderSessionId=session-d69f445a-df39-41d6-a173-d236dbd780cd` 写入该 child 的收件箱，随后 `turn/start` 消费该消息。Grok 在官方 ACP 的 `user_message_chunk` 收到 `Agent lead sent a message:` 和实际任务文本；其最终回复由 DSH 通知主会话。消息不是另一个外部 CLI 日志的私有历史，归属 childId `35d437a1-ca46-4b25-acec-aefda7bb839a`。

### 3. 共享任务与实际 DSH 工具调用

创建验收任务 `task-1`，初始 `revision=1, status=pending, owner=未设置`。

原生成员通过官方 Grok 的 `search_tool` 找到当前 DSH MCP server 的真实工具名，再用 `use_tool` 调用。官方会话 `updates.jsonl` 记录：

| 官方时间（Unix s） | toolCallId | 请求 | 结果 |
| --- | --- | --- | --- |
| 1798013201 | `call-c1da21c2-afcd-4e6d-96fc-b331a08eb401-4` | `team_task_get(task_id=task-1)` | completed |
| 1798013202 | `call-950df8f0-0de4-496d-a338-55d8a627d0c5-5` | `team_task_update(task_id=task-1, expected_revision=1, action=claim)` | completed |
| 1798013205 | `call-ad0b18ad-4379-4f42-83c5-0ef431d6558d-6` | `team_task_update(task_id=task-1, expected_revision=2, action=complete)` | completed |

主代理随后调用 DSH `team_task_get("task-1")` 的独立返回值：

```json
{"id":"task-1","revision":3,"status":"completed","ready":false,"owner":"grok-native-proxy-a"}
```

任务归属是 DSH 自身 Team 看板的状态变化，不是 Grok 在最终文本里自报完成。该回合 DSH 子日志 turn 5 于 `1798013208445` 正常 `completed`。

### 4. 审批边界与自带工具标记

最初启动参数只有 `agent stdio`。官方 Grok 尝试 `use_tool(team_task_get)` 时，DSH 返回文本：

```text
DSH withheld approval for other because the delegated request required a human decision.
```

DSH 子日志 turn 4 `reason.kind=aborted, reason.kind=hook, reason=acp-remote-cancelled`；官方 `updates.jsonl` 在 `1798013150` 将 `call-1ba0fbab-44ff-44b3-8856-32aa01463789-1` 标为 `failed`，内容为 `User rejected the execution for tool use_tool`。任务未被改动，仍 `revision=1,pending`。这证明上游没有绕过 DSH 的审批层。

为了继续任务验收，当前配置显式使用官方 `grok agent --always-approve stdio`。**Grok 自带工具由官方 CLI 自动执行，属于未托管的 Agent 自带工具，不逐次经过 DSH 审批；不得将它宣传为只读隔离沙箱。** 经 MCP 桥到达的 DSH 工具由 DSH Host 执行和检查，`task-1` 的状态变化就是实际执行证据。DSH 委派子会话的 `approvalPolicy` 在子日志 `approval/policy` 中仍为 `policy=never, source=delegation`。

### 5. 取消与进程回收

向原生成员发送纯测试任务：通过 DSH `pwsh` 执行 `Start-Sleep -Seconds 60; Write-Output GROK_CANCEL_PROBE_FINISHED`。运行中真机进程树：

```text
node.exe PID 102360  ...\@sirnple\dsh-provider-hub\grok-acp-proxy.js ...\grok.exe agent --always-approve stdio
grok.exe PID 97716  parent 102360
pwsh.exe PID 92516  ... Start-Sleep -Seconds 60; Write-Output GROK_CANCEL_PROBE_FINISHED
```

`list_agents` 显示 `grok-native-proxy-a [running]`，`running=1, limit=200`。调用 `pstack_interrupt(agent="grok-native-proxy-a")` 返回 `interrupt requested for the child`。DSH 子日志：

```text
seq 71 job/registered jobId=pwsh-c80ed756383a44ae owner=35d437a1-ca46-4b25-acec-aefda7bb839a startedAt=1798013239913
seq 72 job/settled    ... finishedAt=1798013246783 status=killed cause=kill producerReported=true
seq 75 turn/end       turn=6 reason.kind=aborted reason.kind=parent
```

从注册到终态耗时 6870ms，未到 60 秒命令自然结束点；之后进程查询无 proxy、grok 或该 probe pwsh 残留。官方 Grok `updates.jsonl` 在 `1798013246` 为 `turn_completed, stop_reason=cancelled`。之后第七回合 `CANCEL_RECOVERED` 成功，证明取消并未破坏该成员的原生绑定。

### 6. 插件重载、失败恢复与安装版复验

- 第 4 回合审批拒绝/自动取消后，同一 childId 第 5 回合成功恢复，Grok 自己发现旧 DSH MCP server 断开并查询当前 server，随后完成任务。
- 同一 childId 第 6 回合取消后，第 7 回合成功恢复并记得第一、二回合 token。
- 本包移除并重新安装 0.4.0、peer 重载、profile 将代理路径改为安装目录后，同一 childId 第 8 回合返回 `INSTALLED_0_4_0_NATIVE_OK`。sidecar binding `time=1798013485625` 更新，`acp_provider_id=acp-grok`、`acp_session_id=01a2a1ec-b388-7281-a7fc-05fe10feb75d` 未变。

### 7. 用量：官方数值可核对，DSH 账本未知不写 0

DSH 子日志 8 条 `assistant/message`、相应 `step/end` 不含 token/cost usage；`replayState.response.kind=dsh-acp`。上游 `lib/host/composition/profile-adapter.js:3073-3077` 明确说明 ACP 各 Agent 的累计/缓存计数没有确认的统一换算，原生账本字段保持 absent，只保留上下文占用诊断。本插件没有编造 DSH token 或 cost，也没有把这些值写成 0。

官方 Grok 自己的会话 `usage.json` 在最终安装版回合后：

```json
{
  "primaryModelId": "grok-4.7-build",
  "modelCalls": 12,
  "turnCount": 7,
  "inputTokens": 295632,
  "outputTokens": 2189,
  "cachedReadTokens": 268032,
  "cacheCreationTokens": 0,
  "reasoningTokens": 1616,
  "totalTokens": 297821,
  "costUsdTicks": 687990000
}
```

各累计字段与 `turns[]` 同名字段求和一致；`turns[]` 有 7 项，最后一项 `turnNumber=8`、`endedAt=2026-12-23T08:11:25.590802300+00:00`。官方 CLI tick 换算为 `cost_usd = ticks / 1e10`，即该 CLI 报告估算成本约 `$0.068799`；这是官方 CLI 的会话估算，不是云端账单。DSH 用量账本在此原生路由上为**未知/absent**，由官方 `usage.json` 或账单核对。

## 自动化与制品

- `node scratch/grok-acp-proxy-test.mjs`：通过，验证只过滤生成的文本块、保留用户文本、图片块、JSON-RPC id、sessionId、取消帧、响应帧，且不修改输入对象。
- `node scratch/agent-provider-test.mjs`：`19 passed, 0 failed`。
- `node scratch/r61-contract-test.mjs`：`14 passed, 0 failed`。
- `scratch/grok-acp-probe.mjs` 保留为官方 ACP 控制实验：不经过 DSH 时，同进程两回合及关闭后 `session/resume` 都能复述 `BETA-9`。

| 制品 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `plugin/grok-acp-proxy.js` | 4644 | `8543D4E820FCB9A52F05A7414E46DE00DEC2DD6CA923D5F68BC3E31A014B6DEC` |
| `scratch/sirnple-dsh-provider-hub-0.4.0.tgz` | 543793 | `3BD13253CD840E918DC9E8D884857B4903986F662B962762F1AD4B08B4431C94` |
| `plugin/README.md` | 22821 | `6772B08C3F4DCC54F99BABF445396DE138FDA777B43AB1C916F499B01273333F` |

profile 安装清单及已安装包均为 `0.4.0`。安装后的 `grok-acp-proxy.js`、`grok-agent.js`、`client.js`、`package.json`、`README.md` 与仓库文件长度及 SHA-256 一致。安装/移除日志来自 plugin_manager：pnpm 两次 `exitCode=0`；仅有原先存在的 experimental-inspector fetch accessor 与 dsh-chain-manage 缺 `ops-proxy.js` 两条无关警告。发布 tarball 含 `package/grok-acp-proxy.js`。

## 交付结论

原生入口是 DSH 模型菜单中的 **Grok Build · ACP（`acp-grok`）**，不是 L1 `grok_subagent`。正式成员具备稳定 continuable id、三回合上下文、取消后恢复、DSH 收件箱与共享任务归属；原生调用审批曾拒绝，当前显式启用了官方自带工具自动执行，DSH MCP 工具仍由 DSH 执行。原生 DSH 用量计数保持未知，官方 Usage 记录与 DSH 会话绑定均可独立核对。r7 首轮验收时 DSH 主动指定 `acp-grok` 创建的子成员通过；随后真实主会话暴露 Grok 自行委派仍用厂商内置 `spawn_subagent`，已在 [r7-native-delegation-fix.md](r7-native-delegation-fix.md) 记录修复和复验，当前版本关闭厂商内置子代理并由 DSH MCP `subagent` 创建原生成员。
