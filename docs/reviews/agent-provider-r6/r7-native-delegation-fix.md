# r7 更正：Grok 主动委派必须创建 DSH 原生成员

日期：2026-12-23，Asia/Shanghai。版本仍为 `0.4.0`。本文保留下述委派修复的证据；之后又加入已有对话交接支持，当前代理、README 与安装包哈希见 [r7-existing-conversation-handoff.md](r7-existing-conversation-handoff.md)，本文末尾的旧哈希已被该版本取代。

## 用户真机会话暴露的问题

用户选择 `Grok Build · ACP` 后在真实主会话发起委派。只读检查确认：

- DSH 主会话 `session-3af26082-f9b9-455d-b875-2fb23ad974c0` 的 `model/selection` 是 `provider=acp-grok, model=grok-4.7`。
- 官方主会话 `01a2a203-aa3c-78a2-a8c2-21ed2c44bf82` 在 `1798014580` 调用 **Grok 内置** `spawn_subagent`，title=`spawn_subagent`，description=`查询今日天气`。
- 官方由此创建 `general-purpose` 会话 `01a2a205-35c1-7ab0-8015-312d304e1667`。它内部执行 web search/fetch 并返回天气，属于厂商内部 subtask。
- DSH 主会话没有对应 `subagent/catalog` 原生成员。上游 `native-reuse.md:35` 也明确说明厂商内部子任务不自动成为受管成员。

因此第一轮 r7 验收只证明“DSH 主动以 `acp-grok` 创建原生成员”可用，没有证明“Grok 主 Agent 自主委派时创建 DSH 成员”。用户指出的缺口成立。

## 修复

1. `plugin/grok-acp-proxy.js` 新增 `dshNativeDelegationPolicy(serverId)`。原先 `Current DSH tools connection: MCP server dshteam_*` 块被完全删除；现在从实时连接块提取当前 server id，用简短的 DSH routing policy 替换。其余大段宿主说明/运行时快照/技能目录仍删除，用户文本与其他内容不变。策略指明：Grok 内置 `spawn_subagent` 已禁用；需要委派时用 `search_tool`/`use_tool` 访问当前 `dshteam_*__subagent`，并指定 `provider:"acp-grok", model:"grok-4.7"`；用 DSH `send_message` / `wait_agent` 继续和收集成员。
2. profile 的 `dsh-acp-adapter.config.agents.grok.env` 设置 `GROK_SUBAGENTS: '0'`。官方文档 `~/.grok/docs/user-guide/16-subagents.md:32-45` 说明该环境变量对 TUI、headless、`grok agent stdio` 一致关闭内置 subagents。子进程由代理继承此环境，DSH 再创建的 Grok 成员同样关闭厂商内置委派。
3. 当前 profile 启动命令仍为已安装包内的 `grok-acp-proxy.js` 加官方 `grok.exe agent --always-approve stdio`；版本保持 0.4.0，重新打包并安装。

## 修复后真机证据

通过已有的原生成员 `grok-native-proxy-a` 发出普通自然语言请求：“请拉起一个 subagent，让它只回复 TEAM_CHILD_READY，然后把它的名字和回复告诉我。” 没有在请求中写 MCP server id、工具名或参数。

### Grok 主 Agent 的真实调用

官方父会话 `01a2a1ec-b388-7281-a7fc-05fe10feb75d`（沿用已有原生成员的官方 session）`updates.jsonl`：

| 官方时间（Unix s） | 实际调用 |
| --- | --- |
| 1798014830 | `search_tool(query="dshteam_8694248594bd1565 subagent send_message wait_agent team_task", limit=8)` → completed |
| 1798014835 | `use_tool(tool_name="dshteam_8694248594bd1565__subagent", tool_input={description:"Reply TEAM_CHILD_READY only", name:"team-child", prompt:"Reply with exactly TEAM_CHILD_READY...", provider:"acp-grok", model:"grok-4.7"})` → completed |
| 1798014839 | `use_tool(tool_name="dshteam_8694248594bd1565__wait_agent", tool_input={timeout_ms:120000})` → completed |

这一回合没有 `spawn_subagent` 调用。父 Agent 最后回报名字 `grok-native-proxy-a/team-child`、回复 `TEAM_CHILD_READY`。

### DSH 自身的新成员记录

- `list_agents` 新增 `grok-native-proxy-a/team-child [inactive] — Reply TEAM_CHILD_READY only`，位于父成员 `grok-native-proxy-a` 之下。
- 新 DSH 子会话 id 为 `e4f832a0-8ba2-4f80-a27e-42cfd6566e03`。
- 该子日志 `subagent/descriptor`：`mode=continuable, provider=spawn, label="Reply TEAM_CHILD_READY only"`；`model/selection`：`provider=acp-grok, model=grok-4.7`；`approval/policy`：`policy=never, source=delegation`。
- 回合 1 的 `assistant/message` 来源 `provider=acp-grok, model=grok-4.7`，`ownerDshSessionId=e4f832a0-8ba2-4f80-a27e-42cfd6566e03`，`agentSessionId=01a2a209-1d25-70d1-a5a8-f63a6ee609d4`，文本 `TEAM_CHILD_READY`；`turn/end reason.kind=completed`。
- 新成员是 DSH 自己创建的原生子会话（子日志目录名就是 DSH childId，无 `session-` 前缀），且其官方 ACP session `01a2a209-1d25-70d1-a5a8-f63a6ee609d4` 是新的独立官方会话，不是原 `spawn_subagent` 的 `general-purpose` 内部会话。

### 新成员继续会话与最终安装包

最终 README 与代理重新打包安装后，对 `grok-native-proxy-a/team-child` 调用 `send_message`。子日志 `e4f832a0-8ba2-4f80-a27e-42cfd6566e03`：

```text
seq 20 agent/inbox/spliced turn-start seed, inserted Agent lead sent a message: Continue in the same DSH member session...
seq 21 turn/start turn=2
seq 27 assistant/message time=1798014938637 provider=acp-grok model=grok-4.7 text=TEAM_CHILD_CONTINUED
seq 29 turn/end time=1798014938639 reason.kind=completed
```

说明由 Grok 主 Agent 经 DSH `subagent` 创建的孩子也具备自己的 continuable DSH 身份，而非仅在父回复中显示一个名字。`wait_agent` 对该嵌套成员等待返回 `timedOut:true`，没有收到工具通知；完成与回复是从上述 DSH 子日志确认的。

## 回归与制品

- `node scratch/grok-acp-proxy-test.mjs`：通过。新增断言覆盖实时 server id 保留、`__subagent` 路由、`acp-grok/grok-4.7` 参数与内置禁用说明。
- `node scratch/agent-provider-test.mjs`：`19 passed, 0 failed`。
- `node scratch/r61-contract-test.mjs`：`14 passed, 0 failed`。
- `plugin/grok-acp-proxy.js`：6905 字节，SHA-256 `9E377088E9E1562648D142342A91A3C1FBF44571AC9ED37D54540BC9B251D35C`。
- `plugin/README.md`：23138 字节，SHA-256 `5DC56AB6642B7C0DAC0F093947D30CC1B1E3308269B4E7469B64980BDCD937D3`。
- `scratch/sirnple-dsh-provider-hub-0.4.0.tgz`：544963 字节，SHA-256 `582E13D2B8F31F962CD70CAF31FC8FFDA91B28C0360A407CF8701F26442E3985`。
- plugin_manager 移除和安装 pnpm 均 `exitCode=0`；已安装目录中的 `grok-acp-proxy.js`、`grok-agent.js`、`client.js`、`package.json`、`README.md` 与仓库 SHA-256 全部一致。未创建 git commit。

## 对现有用户会话的影响

修复从这个安装版本起生效。用户已经产生的官方会话 `01a2a203-aa3c-78a2-a8c2-21ed2c44bf82` 中，旧内部会话 `01a2a205-35c1-7ab0-8015-312d304e1667` 是已完成的历史事实，不会被追认成 DSH 成员。之后在同一 Grok 主会话继续发送委派请求，会使用更新后的代理和禁用内置子代理的环境，创建新的 DSH 原生子会话；如果旧页面仍显示旧工具列表，刷新页面即可。
