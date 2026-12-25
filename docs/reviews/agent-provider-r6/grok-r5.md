# Agent Provider r6.1 增量复核 r5 — Grok

状态：只读。没有改源码、profile 或其他仓库文件，没有调用模型，没有输出凭据。核对 `r6.1-owner-correction.md`，并核对权威稿 `agent-provider-design.md` 的 §1、§3、§6、§7、§8 P0、§9、§10。对照基线是 `grok-r4.md` 已签核的 r6。

## 结论

Grok 与 lead 对 AgentProvider r6.1 的增量修订达成一致。

无剩余阻塞分歧。

r4 同意的是自建 HTTP 适配器退出默认、可留显式实验模型路径。r6.1 只替换这一条：Grok Build 订阅整体归 Agent Provider，退出本包模型组件，不留实验开关。r6 其余共识仍在。

## 修订确认

1. **Grok Build 退出模型组件。** `plugin/grok.js`、设备登录／刷新、`grok-build` 路由、探针、模型用量接入和设置卡整体退役。不提供实验开关，不接回模型选择器。留档只可在测试／研究目录，不进入 `plugin/index.js` 导入图和构建产物，也不再做成可调模型适配器。
2. **官方 CLI 仍是 L1 叶子。** 独立 `dsh-grok-subagent` 通过官方 `grok.exe` 自持登录、推理和工具。已验证范围仍是无工具最小 `OK`。本包不实现它、不共享登录、不写入模型用量。L1 不升为 L3；七条判据仍未验收。
3. **xAI API Key 仍是独立候选。** 与 Grok Build 分开命名、账号、计费和协议。完整 DSH 回合和工具调用验收前不标可用。`ping`／`pong` 或 CLI `OK` 不能推出该 API Key 或订阅可作 `LlmAdapter`。§1“只有 xAI 官方 API Key 可以作为普通模型路线候选”只约束这条空位。
4. **其他模型路线仍是 P1 审计。** `gemini-oauth`、`chatgpt` 等现有注册在 P0 保持，不因本次归类连带下线，也不因仍注册写成已验收。Google 非 OAuth API Key 仍只在全回合验收后标可用。
5. **通用错误规则不变。** `permission-denied` 的 403 为 `UPSTREAM_REFUSAL`，空体或不明确 403 为 `UPSTREAM_AUTHZ_UNKNOWN`，二者不换号、不退登。无额度证据的 429 保持 `RATE_LIMIT`。只有结构化耗尽才是 `QUOTA`。`response.failed` 不把原始码直接大写成交号码。捕获的 403 只作通用夹具。`GROK_BUILD_OAUTH` 不读取、不刷新、不用于推理或额度，不迁入官方 CLI，不静默删除。
