# AgentProvider 方案评审简报（r6）

本目录是一次可追溯的双方案设计评审。参与方：

- **Little Code Sauce（lead）**：`@sirnple/dsh-provider-hub` 的实现方。
- **Grok（official Grok CLI）**：通过已经验证可用的 `dsh-grok-subagent` → `grok.exe` 外部子代理参与，不代表任何一方厂商的官方设计意见。

目标不是让两方附和，而是先各自独立成稿，再互相找出反例、越权、错误承诺和遗漏，最后对一份可实施的方案达成一致。复核意见必须指出具体章节或假设；有分歧就保留到下一轮。

## 1. 需要评审的产品

仓库：`C:\Users\Administrator\repos\dsh-provider-hub`。

当前插件 `@sirnple/dsh-provider-hub` 是一个 DSH bundle，正在从“账号＋模型提供商管理”扩展为同时容纳 Agent 接入。既有决策稿在 `docs/agent-provider-design.md`（r5），统一账号设计在 `docs/provider-account-abstraction.md`。它们记录的是上几轮判断，其中部分内容已被后续实测推翻或缩小；r6 可以修改结论，不需要维护 r5 的措辞。

请先读：

1. `docs/agent-provider-design.md`，重点 D1–D10、工具权限、交付阶段。
2. `docs/provider-account-abstraction.md` 的领域模型、状态来源与账号选择边界。
3. `plugin/package.json`、`plugin/cordis.patch.yml`、`plugin/agent-entry.js`、`plugin/index.js` 中与注册和账号有关的入口。
4. 第三方候选依赖的自带文档：`plugin/node_modules/@zaimokuza/dsh-acp-adapter/README.md`、`docs/native-reuse.md`、`docs/permission-policy.md`、`docs/agent-compatibility.md`。文档描述的是上游声明，不能直接当作我们在本 profile 的实测结果。

## 2. 当前事实，不作为结论

- 当前运行 DSH 是 `0.3.0-rc.4`。插件登记两个 Host 行：`provider-accounts`（模型/账号，默认启用）和 `provider-agents`（`@sirnple/dsh-provider-hub/agent`，默认禁用）。后者目前只是把 `@zaimokuza/dsh-acp-adapter@0.3.0-rc.4.5` 重导出，没有本仓库自写运行时代码。
- 此前曾把启用该行后出现 `~/.dsh/dsh-acp/sidecar.sqlite` 当作“能加载”的证据；没有完成真实模型回合、真实 Team 成员或真实工具审批验收。
- Antigravity：官方 `agy` 登录、模型目录、额度读取成功；同账号最小 CLI 文本请求在 low/high 都返回 `OK`。但 `dsh-bundle-antigravity-acp` 通过完整 DSH 主请求两次约 150 秒后返回上游 429 `RESOURCE_EXHAUSTED`，无正文无工具调用。说明“登录成功／能列模型”不能推导“可作为稳定原生模型路由”。
- Grok 有两条不同实现路线：
  - 本仓库 `plugin/grok.js` 自己保存官方 Grok CLI OAuth bundle，并直接向 `cli-chat-proxy.grok.com` 发请求，作为 `LlmAdapter`。同令牌普通最小 `ping` 得到 `pong`；但经过完整 DSH 会话、系统提示和工具定义时，上游返回 HTTP 403 `{"code":"permission-denied","error":"I'm sorry, I can't help with that request."}`，本仓库却把全部 401/403 映射成 `AUTH`，界面误报成密钥问题。额度接口正常（周用量约 4%）。
  - 独立仓库 `dsh-grok-subagent` 通过已登录的官方 `grok.exe` 启动 headless 子代理；登录后实际 `grok_subagent` 最小任务返回 `OK`。它是一次性 out-of-process 叶子：官方 CLI 自己跑推理与自带工具，插件把最终文本作为结果；不继承父历史、不提供可继续会话、没有原生 DSH Team 成员身份、不报告精确用量，工具调用事件被丢弃。它和我们的 `provider-accounts` 不共享登录态。
- 第三方 `@zaimokuza/dsh-acp-adapter` 的文档声称支持多种 ACP Agent，能管理会话、工具桥、审批、实验性团队、额度和恢复，并要求与 DSH 版本精确匹配。它自己也有 client bundle、设置页、数据库和配置。实际在本机我们只确认了安装加载与数据库生成，其他行为待验收。

## 3. 本轮必须回答的问题

1. Agent Provider 的产品定义是什么？它与普通模型提供商、一次性外部子代理、DSH 原生 Team 成员各是什么关系？“原生成员体验”的判据是什么？
2. 应该自建通用 AgentProvider 抽象，复用第三方 `@zaimokuza/dsh-acp-adapter`，还是采用混合边界？请明确哪些代码由我们拥有，哪些交给上游，避免把直接重导出误称为自己的实现。
3. 模型能力和 Agent 能力在 UI、配置、路由、账号、用量、故障分类上如何分开？例如 Grok 的直接模型请求被内容审核 403，与 Agent 登录成功是否是一回事？
4. 如何诚实表示不同 CLI 的能力等级（例如仅一次性叶子、可继续会话、可进入 Team、可取消、可恢复、可审计工具、可查额度）？缺少能力时应该降级展示还是禁止用户选择某种用法？
5. 工具与审批的真实安全边界是什么？外部 Agent 自带工具、经桥接的 DSH 工具、后台运行、跨工作区访问、取消和恢复分别由谁负责？哪些必须作为默认禁用或显式风险确认？
6. 状态和持久化归谁？账号令牌、ACP 会话映射、DSH 会话、Team roster、任务板、消息队列、审批记录、幂等账本如何避免双写和不一致？
7. 何时复用还是替换 upstream？版本漂移、上游停更、配置命名冲突、多个适配器同时注册、卸载／禁用后的残余进程和数据如何治理？
8. 首个可交付切片是什么？请给出分阶段范围、每阶段可观察的验收条件、退出/回退办法，以及哪些只是在文档里声称、必须真机验证。

## 4. 交付格式

用中文 Markdown。给出明确立场和取舍，不要只列选项。至少包含：

- 一页以内的总体结论；
- 领域模型与组件边界；
- 调用、工具和权限的数据流；
- 生命周期、状态与持久化；
- 能力矩阵与至少 Antigravity、Grok 两条具体路线；
- 故障分类与用户可见结果；
- 分阶段交付、验收用例、回退方式；
- 未决风险；
- 一个简短“给对方的复核问题”清单。

第一轮独立稿只依据本简报和仓库材料，不读取另一方的 r1 稿。评审轮只针对双方已落盘的稿件。
