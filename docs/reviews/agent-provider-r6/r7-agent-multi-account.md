# r7 Grok Agent 多账号实现与验收边界

版本：`@sirnple/dsh-provider-hub@0.4.0`。未创建 git commit。

## 已实现

- `plugin/agent-accounts.js`：保存账号标签、独立 `GROK_HOME`、活动标记到 `$DSH_HOME/provider-agent-accounts.json`；不保存令牌。
- 生成上游 `dsh-acp-adapter.agents`：每个附加账号为 `grok-<id>`、稳定路由 `acp-<id>`；`grok` 是活动账号别名，固定路由 `acp-grok`。
- 每个进程环境包含自己的 `GROK_HOME`、`GROK_SUBAGENTS=0`、`DSH_GROK_AGENT_ROUTE`、`DSH_GROK_AGENT_MODEL=grok-4.7`。代理的委派策略读取本进程标记，让主 Agent 经 DSH `subagent` 创建的成员沿用该账号路由与目录。
- `grok-agent.js` 注册 `/api/provider-agent-accounts`，支持 add、remove、activate、test；状态接口附带账号检测结果。测试使用单独 `GrokSubagentProvider` 与对应 `GROK_HOME` 调用真实官方 CLI，成功判据 `GROK_ACCOUNT_READY`。
- `client.js` Agent Providers 卡显示账号列表、独立路由、auth.json 检测、登录命令、添加/移除/设为活动/测试按钮。已安装产物与仓库文件哈希一致。

## 已验证

- `scratch/agent-accounts-test.mjs`：默认一条；添加 `work` 归一化 id `grok-work`；重复/相对目录拒绝；生成独立环境与路由；活动账号切换映射 `acp-grok` 到其目录；移除活动账号回退默认；保留非 Grok ACP 条目；临时 `DSH_HOME` 中真实写入 JSON 并执行 profile editor 回调。
- 安装后的 `grok-agent.js` 经独立 Node 加载注册三个路由；`/api/provider-agents-status` 返回默认账号 `grok`、`acp-grok`、真实 `auth.json` 存在；删除默认账号返回 `{ok:false,error:"默认账号用于回退，保留该条目"}`。
- 原有 `grok-acp-proxy-test.mjs`、`agent-provider-test.mjs`（19 passed）、`r61-contract-test.mjs`（14 passed）通过。
- 最终包：`scratch/sirnple-dsh-provider-hub-0.4.0.tgz`，549742 字节，SHA-256 `33422B4010FF1E90E69CED50075438D8784CA304DBE93397EF3BA8FDBC7AA29A`；plugin_manager 的移除和安装 pnpm 均 exitCode 0。

## 未完成与外部条件

- 当前机器只有默认 Grok 登录。新增账号的独立目录尚无第二份真实凭据；在官方完成该目录 `grok login` 前，不能把账号测试成功、两份凭据并行调用、真实设置页新增触发热重载后的 ACP 调用写成实测通过。
- 没有验证实际浏览器点击新增/活动按钮；已验证其 Host 路由、JSON 保存、编辑回调、安装版客户端语法和安装版加载。
- 自动失败换号未实现。当前提供的是手动多账号、路由切换和测试；在途 ACP 会话静默换号还涉及会话绑定和上下文隔离，未作为本版承诺。

目标需要用户的第二份 Grok 账号授权才能继续真实多账号验收；代码与离线/安装验证保持上述边界。
