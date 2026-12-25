# r7 已有对话切换到 Grok：交接支持

日期：2026-12-23，Asia/Shanghai。版本 `0.4.0`。

## 结论

已有普通 DeepSeek 等原生模型对话可在 DSH 模型菜单选择 `Grok Build · ACP`，选 **交接会话** 后由一个可编辑摘要和可选的只读历史授权接续。它不会把原 DeepSeek 内部上下文当作 Grok ACP 的原生会话历史，也不沿用旧 DSH 会话 id 作为官方 Grok session id；DSH 保留原会话记录，为新 ACP 目标建立交接绑定，Grok 用交接文档与原对话查询继续任务。

## 本轮启用的配置

- `dsh-acp-adapter.config.handoffHistoryTool`：`false` → `true`。上游 `lib/host/tools/handoff-history.js:170-246` 注册 DSH Host 工具 `read_handoff_history`；`registry.set(agent, allowed && live ? [tool.name] : [])` 只向有当前交接授权且仍是活动目标的会话公开它。工具每次调用重新核对授权、来源会话、工作区共享范围与游标。
- `grok-acp-proxy.js` 的路由说明增加：若本对话为交接而来，先读取交接文档；有历史授权时通过 `search_tool` 查找当前 server 的 `read_handoff_history`，按需要读取已完成的相关用户/助手轮次。
- 已在最终 0.4.0 安装运行时启用；profile 中 `handoffHistoryTool: true`、`GROK_SUBAGENTS: '0'`、代理指向已安装包。

## 使用方式与边界

1. 等当前回复完成，在原对话模型菜单选择 `Grok Build · ACP` 与 `grok-4.7`。
2. 在切换提示选 **交接会话**。`新建空白会话` 只创建新 Grok 会话，不带本对话上下文。
3. 原模型生成可编辑交接文档，覆盖目标、决定、完成并验证的工作、剩余问题、相关文件；应核对内容，尤其长对话中被压缩或遗漏的决定。
4. 保持 `允许新会话查阅此前已完成轮次的用户消息和助手回复` 勾选，再填写可选“接下来做什么”并发送。取消勾选则只发送摘要及补充任务，不授予历史读取工具。
5. 接收后的 Grok 有新的 `acp-grok` / 官方 ACP 会话，可用获准的 `read_handoff_history` 按关键词或角色读取来源会话之前已完成的用户/助手消息；它不是任意文件/命令访问授权，也不自动包含工具原始输出、附件或内部推理。

## 验证范围

- 上游客户端文案与文档实际列出 `交接会话`、`交接文档`、`允许新会话查阅...`、`交接给 {target}`、`接下来做什么` 和 `handoffHistoryTool` 权限说明。
- 上游源码确认工具注册与逐调用授权条件。
- 用普通 Grok 原生成员做了一次负向可见性检查：该成员没有交接授权，`search_tool(query="read_handoff_history")` 返回普通文件读取工具，不公开 `read_handoff_history`。这与上游按会话授权公开的设计一致，也说明普通未授权成员无法调用它。
- 本轮没有把当前仍在用于回复的长会话按下交接，因此真实 UI 交接后的摘要文本、授权工具调用与 Grok 回答未在本记录中作为已执行结果宣称；验证依据为安装 peer 的代码/UI 合同和配置。

## 当前制品

- `plugin/grok-acp-proxy.js`：7184 字节，SHA-256 `D081C2DD9A9922A1E9B99267731403E024361E73DF6E33B4635DE649FF11214A`。
- `plugin/README.md`：23470 字节，SHA-256 `A4529DB2D34DE4916C1B035B81E537E2474DF5A27C21F8F304D412F2A22AEBFD`。
- `scratch/sirnple-dsh-provider-hub-0.4.0.tgz`：545301 字节，SHA-256 `7263052F11E3371172A4C04445B13C88BFAB0593BA445C73412F1DB210B8CB1A`。
- 已安装包内代理、README、`grok-agent.js`、`client.js`、`package.json` 与仓库 SHA-256 一致；`grok-acp-proxy-test.mjs` 通过，旧套件 `19 passed, 0 failed` 和 `14 passed, 0 failed`。
