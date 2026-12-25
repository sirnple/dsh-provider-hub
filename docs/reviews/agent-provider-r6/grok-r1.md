# Agent Provider r6 独立方案（Grok r1）

状态：第一轮独立稿。只依据 `docs/reviews/agent-provider-r6/brief.md`、`docs/agent-provider-design.md`（r5）、`docs/provider-account-abstraction.md`、本仓库 `plugin/` 源码，以及已安装的 `@zaimokuza/dsh-acp-adapter@0.3.0-rc.4.5`、`dsh-agy-native@0.2.0` 与独立仓库 `dsh-grok-subagent` 的源码和自带文档。没有读 `lead-r1.md`。本轮没有改源码、没有安装或重启插件、没有复跑模型请求。

证据标签：

- **〔源码〕** 本轮读到的实现。
- **〔简报实测〕** 简报第 2 节已给出、本轮未复跑的结果。
- **〔文档声称〕** 上游或依赖 README 的承诺，不是本 profile 的实测。
- **〔推断〕** 由源码组合得出、没有运行验证。
- **〔假设〕** 缺少宿主实现或缺少本机对照时的工作前提；被证伪就改方案。

## 1. 总体结论

r6 把 Agent Provider 定义成**带能力等级的外部执行体产品**。它不进入模型账号、换号和用量账本。当前仓库没有一份可以称为“我们的 Agent 运行时”的代码。`plugin/agent-entry.js` 把 `apply`、`Config`、`inject`、`name` 整份重导出；适配器自己的 `name` 是 `dsh-acp-adapter`。这是挂载上游 Host，不是实现。〔源码〕

r5 有三句不能同时成立，r6 放弃“重导出即交付”：

1. **D3** 要求 Agent 不进模型选择器，并删除 Antigravity 的 `LlmAdapter` 注册。
2. **落地段** 要求 `provider-agents` 重导出 `@zaimokuza/dsh-acp-adapter`，由上游负责会话、工具桥、审批、Team 和恢复。
3. **§2.1** 描述的复合 `AgentFactory` / `AcpBackedAgent` 被标成可行备选，决策改成不自写。

适配器的实际产品是另一件事：每个 profile 经 `ctx.llm.registerAdapter([acp-<id>], AcpProfileAdapter)` 成为模型路由；Team 代码只在 DSH 原生子代理树上保留“可继续、且当前 provider 属于本适配器”的节点。〔源码：`lib/host/composition/installed-profile-registry.js`，`lib/host/teams/management.js`，`lib/contract/agent-config.js` 的 `acpRouteId`〕它没有实现 r5 §3 的 `RemoteAgentProvider`，也没有替换 `AgentFactory`。数据库文件 `~/.dsh/dsh-acp/sidecar.sqlite` 只说明 Host `apply()` 打开过库。〔简报实测〕〔源码：`lib/persistence/sidecar.js` 注释写明路径〕

r6 的取舍：

- **模型组件继续由本包拥有。** 撤掉 `antigravity-acp` 模型路由。Grok 直接模型请求的 HTTP 403 与登录成功分开。
- **会话代理由上游整包拥有。** 用户若要在模型菜单里使用 ACP Agent，单独安装与当前 DSH 精确匹配的 `@zaimokuza/dsh-acp-adapter`，Host、client、设置命名空间和 sidecar 都留在那个包。本包不重导出、不改其设置、不复制其库。
- **一次性叶子留在独立插件。** `dsh-grok-subagent` 不并入本包，不共享 `provider-accounts` 的 OAuth。
- **原生成员本阶段不交付。** 七条判据缺一就没有创建入口。同意 r5“先不自写第二套驱动”；反对把这句话理解成重导出已经满足原生成员。

`provider-agents` 在上述边界落地前保持默认禁用，并且它的入口不得再调用上游 `apply()`。只把 Cordis 行设为 `disabled: true` 不够：适配器已经写在本包 `dependencies` 里，安装本包就会带上整棵依赖。〔源码：`plugin/package.json`〕

## 2. 八个问题

### 2.1 产品定义和原生成员判据

四类东西分开命名。用错名字就会把登录成功、目录非空或库文件存在说成产品可用。

| 角色 | 定义 | 身份 | 谁推理、谁执行工具 |
|---|---|---|---|
| 模型提供商 | DSH Agent Loop 调用的 `LlmAdapter` 或 pi-ai 路由 | 路由 id + 账号 id | DSH 推理循环；工具由 DSH 声明并执行 |
| 一次性叶子 | `ctx.subagents` 的 out-of-process provider，返回最终文本 | 一次 `start()` 调用 | 外部 CLI 自己推理并使用自带工具；插件丢掉工具事件 |
| 会话代理 | 外部 Agent 被注册成当前 DSH 会话的模型路由 | DSH 会话 id + `acp-<profileId>` | 外部 Agent 持有上下文和自带工具；部分 DSH 工具经桥返回 |
| 原生成员 | DSH Team 里的具名成员 | DSH `member id`，与模型路由不是同一个 id | 成员作用域下的 DSH 工具；自带工具单独标权限链 |

关系：

- 模型提供商的成功不证明存在 Agent Provider。Grok 的最小 `ping` 与带系统提示、工具定义的完整会话是两次不同请求。〔源码：`grok.js` 的 `probeGrok` 与 `grokStream`〕〔简报实测：前者得到 `pong`，后者 403〕
- 一次性叶子不是会话代理，也不是 Team 成员。`dsh-grok-subagent` 广告的启动能力全是 `false`，`inheritsParentContext = false`，没有 `prepareContinuable`。〔源码〕
- 会话代理不是原生成员。它活在模型菜单里。上游 README 的用法就是“在模型菜单选择 Agent”。〔文档声称〕〔源码与文档一致：`AcpProfileAdapter extends LlmAdapter`〕
- 原生成员必须同时满足下面七条。缺任何一条，界面使用低一级名称，不提供该级按钮。

原生成员判据：

1. roster 里有 DSH 成员 id，这个 id 不是 `acp-*` 路由 id。
2. 同一成员的第二轮消息沿同一外部会话送达，不返回 `NOT_CONTINUABLE`。
3. 取消有两段可见结果：“已请求取消”和“当前执行已停止”。停止后收件箱和任务所有权还在。
4. 写文件和执行命令要么由 DSH 审批并留下审计，要么标 `self-tools: unmanaged`。后者默认不能创建原生成员。
5. 进程重启后，只有外部 `session/load` 成功才恢复同一成员。失败进入 `failed`，保留身份，不另开一个会话顶替旧 id。
6. 用量只显示协议报告值，或显示“未知”。数字 0 只在协议明确给出 0 时出现。
7. 该成员不出现在模型选择器。出现在模型选择器里的产品叫做会话代理。

r5 D4、D5、D7 的方向（成员、账号、执行分开；Team 权威在 DSH；只有工具桥或只有 ACP 都不够）保留。r5 把重导出的适配器当成已经进入这套契约，这一步不成立。

### 2.2 自建、复用，还是混合

采用**混合边界**，所有权按包切开。

本包拥有：

- `provider-accounts`：pi-ai 托管 Key、Grok / ChatGPT / Gemini 原生 HTTP、用量、换号策略、故障分类。
- 一份只读状态卡和策略文件：上游包是否以精确版本装上、能力等级、风险确认、禁止项。策略文件不存令牌、会话 id、提示词。
- 撤除 `antigravity-acp` 路由的变更，以及 Grok 403 分类修正。

上游包 `@zaimokuza/dsh-acp-adapter` 拥有，且只有整包安装时才算拥有：

- Host `apply()`、浏览器 `client.js`、它自己的 `cordis.patch.yml`、设置区 `dsh-acp-adapter`、`<DSH_HOME>/dsh-acp/sidecar.sqlite`。
- ACP 进程、会话绑定、工具桥、审批 UI、派发账本、模型菜单里的 `acp-<id>` 路由。

`dsh-grok-subagent` 拥有 Grok 叶子。本包不注册 `grok_subagent`，不读取它的配置。

明确不拥有、也不要写成“我们的实现”：

- `plugin/agent-entry.js` 的四行重导出。
- `dsh-agy-native` 的 `AgyAcpAdapter`。它仍被 `plugin/index.js` 在 Antigravity 效果里 `registerAdapter(['antigravity-acp'])`。〔源码〕r5 D3 说“不再注册”，代码还没做。账号抽象稿已经把“ACP 作为模型 Provider”标为撤回；r6 落实这次撤回，不用会话代理冒充替代品。

拒绝的做法：

- **继续重导出并称为 Agent 组件。** Host 能跑，client 不在本包的 `dsh.client.inject` 和 `files` 里。〔源码：两边 `package.json`〕〔假设：DSH Loader 不会自动把依赖包的 `dsh.client` 合并进本包浏览器 bundle。若 lead 能指出实际挂载点，这一条改写，其余边界不自动改写。〕
- **为了单包安装去改上游 `name`。** 设置区与 `name` 绑定。〔源码：`ACP_SETTINGS_NS = 'dsh-acp-adapter'`〕改名就是 fork，立刻背上版本漂移。
- **在 r6 自写复合 AgentFactory。** r4 的形状可以以后再评估。现在没有一条本机真实回合证明外部进程、审批和取消已经稳定，先写第二套驱动会同时维护 `dsh-agy-native`、上游适配器和自写工厂。

### 2.3 模型能力和 Agent 能力怎么分开

分面存储，分面展示，分面失败。一个布尔值“已连接”不够。

| 面 | 模型组件 | 会话代理 / 叶子 |
|---|---|---|
| UI | 模型选择器、账号卡、用量页 | 单独的 Agent 状态卡。会话代理若由上游整包提供，模型菜单里的条目属于上游，本包状态卡写明“这是会话模型，不是 Team 成员” |
| 配置 | `provider-accounts` 旧设置 | 上游用 `dsh-acp-adapter`；叶子用它自己的插件配置；本包策略用独立文件 |
| 路由 | `grok-build`、`chatgpt`、`gemini`、pi-ai route id。目标状态不含 `antigravity-acp` | `acp-<id>` 只由上游注册。叶子没有模型路由 |
| 账号 | DSH credential `ref` 或 pi-ai Key | 官方 CLI 自己的登录。本包不写入、不读取、不导入令牌 |
| 用量 | `usage.json` 的 token 账本和额度探针 | 协议有报告才显示；否则“未知”。不写入模型账本，不参与换号 |
| 故障 | 见第 7 节，按请求形状分类 | 登录、目录、额度、真实回合、工具审批分开 |

Grok 的直接模型 403 和 Agent 登录成功不是一回事。

- 模型路径把 OAuth bundle 存在 DSH credential，请求发往 `cli-chat-proxy.grok.com`。〔源码：`grok.js`〕同一令牌的最小请求可以成功，完整 DSH 会话可以 403。〔简报实测〕
- 叶子路径启动已登录的官方 `grok.exe`，登录态在 CLI 自己的目录，不读 `GROK_BUILD_OAUTH`。〔源码：两边的存储位置不同〕〔简报实测：叶子最小任务返回 `OK`〕
- 因此状态卡上要有两行：“模型路由”和“CLI 叶子”。一行成功不点亮另一行。

Antigravity 同样拆开：`agy login --status`、模型目录、`agy usage --json`、CLI 最小文本、经 DSH 主会话的一次生成、经 DSH 的一次工具审批。前四项里已有成功记录的，不能点亮后两项。〔简报实测：前四项成功或 CLI 文本为 `OK`；完整 DSH 主请求两次约 150 秒后 429，无正文、无工具调用〕

### 2.4 能力等级：缺了就禁止该用法

等级是产品开关，不是文案装饰。

| 等级 | 名称 | 用户可以做的事 | 禁止 |
|---|---|---|---|
| L0 | 未证实 | 看原因：未安装、未登录、版本不符、只有目录、请求失败 | 发送、委派、入 Team |
| L1 | 一次性叶子 | 一次委派，回收最终文本 | 续聊、取消后的队列、Team、精确用量、把工具事件当 DSH 审批 |
| L2 | 会话代理 | 在上游自己的模型菜单里把一个 DSH 会话交给外部 Agent | 把该路由叫作 Team 成员；未做风险确认时后台无人值守 |
| L3 | 原生成员 | 七条判据全部有本机证据后才出现创建按钮 | 本阶段没有这一级 |

禁止优先于降级展示。灰色按钮如果后端仍接受请求，就等于没有闸。

具体闸：

- 没有可继续会话：不提供“继续”和“加入 Team”。若该产品的独立插件明确是 L1，只保留一次性入口。
- 没有取消的协议证据：不提供“中断成员”。上游文档写中断回执只表示请求已受理。〔文档声称〕在本机看到进程确已退出之前，文案停在“已请求取消”。
- 没有 `loadSession` 成功样本：不提供“恢复原会话”。失败后允许用户显式新建，新建使用新的 DSH 会话或新成员 id。
- `self-tools: unmanaged`：禁止 L3，禁止后台模式。L2 的第一次发送前要有一次显式确认，确认写进本包策略文件。确认文本写明第二条权限链：外部程序可以按它自己的规则读写和执行，DSH 审批卡看不到这些调用。
- 用量未知：显示“未知”，不显示 0。上游文档自己写过统计里的 0 可能表示未知。〔文档声称〕
- 版本不精确匹配：本包状态卡硬拒绝，不启动我们能控制的入口。上游自己只打错误日志，`apply()` 仍继续。〔源码：`host-version.js` 的 `warnOnHostVersionMismatch`〕不能把这行日志当成闸。

### 2.5 工具和审批的安全边界

三条执行链，责任方不同。默认从紧。

**DSH 工具，经桥执行。** 责任方是 DSH 的工具服务、沙箱和审批。发送者身份来自连接令牌，不来自参数里的自报字段。上游桥在会话上挂 MCP，并处理 Antigravity 多种工具名包装。〔源码：`lib/agents/antigravity.js` 的身份判断只用于辨认调用，注释写明标题不能授权〕在本包自己的产品闸上，写文件和命令执行保持关闭，直到同时满足：调用有稳定 id、审批决定已持久化、执行结果已持久化、中断后的状态是 `committed` 或 `indeterminate`。`indeterminate` 不自动重跑。上游整包若默认开放更宽的工具，那是上游的默认，本包不把它说成我们的只读默认。上游配置里 `createAgentSessionTool` 和 `handoffHistoryTool` 默认 `true`。〔源码：`lib/host/composition/config.js`〕

**外部自带工具。** 责任方是官方 CLI 及其自身权限。DSH 看不到、也不能事后补审批。Antigravity 这条在 r5 D9 记录过：本机 `agy acp --help` 没有禁用内置文件和终端工具的开关。〔简报所引的既有观察，本轮未重跑 `--help`〕在重跑并证明工具被关闭之前，等级固定为 `self-tools: unmanaged`。Grok 叶子默认 `permissionMode: acceptEdits`；仓库说明还记录 Windows 上 `--sandbox` 不构成边界。〔源码：`dsh-grok-subagent/index.js`〕〔该仓库 README 称作本机实测；本轮未复跑〕叶子还把 `permission required` 记进 diagnostic，退出码仍可能是 0，`stopReason` 仍是 `completed`。〔源码及该仓库 README〕父模型不读 diagnostic 时，会把未完成的工具当成成功。

**后台、跨工作区和取消。** 后台模式加上未托管自带工具，默认禁止。跨工作区引用在上游文档里是发送前核对，不是硬拒绝。〔文档声称〕本包不额外承诺能拦住上游已经发出的请求。取消的责任分两段：DSH 负责停止等待并保留队列；外部进程负责停下当前 prompt。只有进程退出或协议给出完成/取消终态，才算第二段成立。恢复的责任在持有会话映射的那一方：会话代理的映射在上游 sidecar，原生成员的映射将来也只能有一个写入者。

必须默认禁用或显式确认的项：

- 创建 L3 成员。
- `allowUnmanagedSelfTools` 一类开关。r5 的这个开关保留为 L2 风险确认的名字，默认 false；确认前不能把未托管工具的会话标成可无人值守。
- Grok 叶子的 `acceptEdits`、`alwaysApprove` / yolo。本包不收编，因此不改它的默认；状态卡若检测到该插件，显示“默认接受编辑，工具事件不进入 DSH 审批”。
- 上游的“允许模型新建 Agent 会话”和“交接后读取原对话”。它们是上游默认开启项。本包的建议是用户在上游设置里关闭，直到 P1 真机验收写明可以打开。本包不能在不 fork 的情况下替上游改默认。

### 2.6 状态和持久化归谁

一个事实只有一个写入者。

| 状态 | 写入者 | 本包 |
|---|---|---|
| 模型 Provider、账号引用、failover、compaction | `provider-accounts` 设置 | 继续写旧形状 |
| 模型 token 账本 `usage.json` | 本包 Host | 继续写。不记 ACP 会话，不记叶子 |
| OAuth bundle、API Key | DSH credential store | 只处理模型组件已有的 ref |
| `provider-accounts.antigravity` | 今天仍在 `plugin/index.js` 的 Config 里 | r6 停止作为路由来源。键可留在旧配置里，不再启动适配器。不迁进上游设置，也不迁进 `providers.v2.json` |
| `dsh-acp-adapter` 设置 | 上游整包 | 不写 |
| `sidecar.sqlite` 及 WAL：绑定、派发、审计 | 上游 | 不写第二份，不在卸载时删除 |
| DSH 会话正文、Team roster、任务板、收件箱、CAS | DSH | 不写 |
| 本包策略：期望的上游版本、风险确认、检测到的叶子警告 | `$DSH_HOME/storages/provider-agents/policy.json`，新文件 | 唯一写入者。原子替换。不含秘密 |
| MCP 令牌 | 上游进程内存 | 不持久化 |
| 幂等账本 | 上游 `DispatchLedger` 写 sidecar，状态含 `dispatch-uncertain` | 不复制。在没有本机样本证明写操作的 `committed` / `indeterminate` 之前，不宣布 exactly-once |

双写怎么避免：

- 模型账本的主键继续是路由 + credential ref。Agent 观察不进这个文件。
- 会话 id 的绑定只存在上游 sidecar。本包策略文件只存“用户已确认风险”和版本针，用 profile id 的非秘密标识，不存 external session id。
- 重导出一旦调用 `apply()`，本包进程就会以 `dsh-acp-adapter` 的身份写上游设置和 sidecar。这就是双主。r6 的修法是入口不再调用 `apply()`。
- 账号抽象稿里的 `providers.v2.json` / `usage.v2.json` 是模型侧存储迁移，不是 Agent 状态的家。r6 不顺手做那次迁移。

### 2.7 何时复用、何时撤下上游

复用的条件是整包、精确版本、并且接受它的产品形态是 L2 会话代理。替换的条件是它不再能在当前 DSH 上装载，或它的行为越过本包必须守住的安全闸而我们又不能在包外关上。

治理规则：

- **版本针。** 只接受 `engines.dsh` 与正在运行的 DSH 全等。当前组合是 DSH `0.3.0-rc.4` 与适配器 `0.3.0-rc.4.5`。〔简报〕〔源码：适配器 `package.json` 的 `engines.dsh` 为精确版本〕高一个小版本或低一个小版本都算不匹配。不匹配时状态卡红色，本包不提供“代为启用”。
- **停更。** 上游没有与下一版 DSH 匹配的发布时，会话代理保持关闭。模型组件照常发布。不把本包的发版阻塞在上游身上，所以适配器从本包 `dependencies` 移出，改成状态卡所描述的可选同级安装。
- **配置命名。** 本包模型设置继续叫 `providerAccounts` 这一插件名下的配置。〔源码：`index.js` 导出 `name = 'providerAccounts'`〕上游设置继续叫 `dsh-acp-adapter`。本包不创建同名段。
- **多个适配器。** `antigravity-acp`（本包 + `dsh-agy-native`）和 `acp-<antigravity profile>`（上游）会各起一套 `agy` 进程，共用同一个官方登录。r6 先删本包这条注册。状态卡若仍看到路由 id `antigravity-acp`，显示“另有插件注册了 Antigravity 模型路由”，本包不替那个插件注销。
- **直接安装上游又启用重导出。** 两个 Host 都会使用插件名 `dsh-acp-adapter`。〔推断，未做双装实验〕这是 r6 删除重导出的直接原因之一。
- **卸载和禁用。** 禁用模型组件只撤模型路由。禁用或卸载上游包时，不删 DSH 会话，不删本包 `usage.json`，不删 sidecar。残留的 `agy` / `grok` 进程若不是本包启动的，本包不杀。本包删掉 Antigravity 注册后，只负责自己曾经启动的进程；现有清理路径是注册句柄的 dispose 再 `adapter.dispose()`。〔源码：`index.js` 该 effect 的返回函数〕撤路由的实现要沿用“在途流结束后再释放”，不在 effect 清理时硬杀仍在输出的流。
- **残余数据。** sidecar 按上游维护文档保留。用户要腾空间走上游自己的压缩流程。本包文档只给路径和“这不是模型账本”这句话。

### 2.8 首个可交付切片

首个切片是 **P0 诚实化**，不是 Agent 回合。范围、验收和回退在第 8 节。P0 完成的标志是：模型组件不再注册 `antigravity-acp`；Grok 的 403 不再进入 `AUTH`；`provider-agents` 启用后也不会调用上游 `apply()`，因此不会因为本包再创建一套 sidecar 主。P0 不需要真实模型回合。

P1 才开始要求真机。没有 P1 的三条证据（短文本正文、一次 DSH 工具审批、自带工具被标成非 DSH 审批）之前，任何文档、设置页或状态卡都不得写“Agent Provider 可用”。

## 3. 领域模型与组件边界

```ts
type Level = 'L0' | 'L1' | 'L2' | 'L3'
type SelfTools = 'unknown' | 'unmanaged' | 'restricted'

interface ModelAccount {
  providerId: string          // grok-build | chatgpt | gemini | pi-ai route
  accountId: string
  auth: 'dsh-secret' | 'pi-ai-discovery'
}

interface AgentProductCard {
  productId: 'antigravity-session' | 'grok-leaf' | 'acp-upstream'
  owner: 'upstream-package' | 'leaf-plugin' | 'removed-model-route'
  level: Level                // 缺证据时保持 L0，禁止靠文档升级
  usable: boolean | null      // 仅该产品路径上的真实回合可以变成 true
  selfTools: SelfTools
  sharesModelCredential: false
  appearsInModelPicker: boolean
}

interface HubPolicy {
  expectedAdapterVersion: string | null
  riskAck: Array<{ productId: string, at: number, textVersion: 1 }>
}
```

组件只共享只读观察，不共享可写服务：

```text
provider-accounts（本包，默认可启用）
  模型路由、credential、usage.json、故障分类
  不调用 dsh-acp-adapter 的 apply

provider-agents 策略入口（本包，默认禁用）
  只读写 policy.json
  发现上游整包 / 叶子插件的安装与版本
  不 registerAdapter，不 spawn，不打开 sidecar

@zaimokuza/dsh-acp-adapter（用户可选的另一个插件，精确版本）
  L2 会话代理的全部运行时和 UI

dsh-grok-subagent（独立插件，不进本包依赖）
  L1 叶子
```

r5 §2 的表把“Agent Provider 包”写成已拥有成员、`/api/provider-agents-*` 和独立停用语义。当前包没有这些路由实现。〔源码：`index.js` 的 HTTP 路径都是 `provider-accounts-*`；`agent-entry.js` 无路由〕r6 不在 P0 增加这组 API。状态卡在 P1 若需要只读探测，再加一条只读路由，返回等级和原因，不返回令牌、环境变量或命令行。

## 4. 调用、工具和权限的数据流

模型路径（本包保留）：

```text
DSH Agent Loop
  → LlmAdapter.prepareCall / stream
  → 本包按账号取 credential
  → 上游 HTTP
  → 文本 / 工具调用块回到 DSH
  → DSH 执行工具并审批
  → usage.json 按本次账号记账
```

Grok 模型路径上，带 `tools` 和 system 的请求与 `probeGrok` 的单句 `ping` 不是同一条流。故障分类看的是这条流的 HTTP 状态和错误体，不看探针是否曾经成功。

会话代理路径（上游整包，本包不转发）：

```text
用户在模型菜单选择 acp-<id>
  → DSH 仍把该路由当作模型
  → AcpProfileAdapter.stream
  → 本机 ACP 进程（例如 agy acp）
       ├─ 自带工具：CLI 自己执行，DSH 审批链外
       └─ 桥接工具：回环 MCP → DSH tools.execute → 沙箱和审批
  → 会话绑定写入 sidecar
  → DSH 会话正文仍由 DSH 保存
```

叶子路径（独立插件）：

```text
父模型调用 grok_subagent
  → ctx.subagents.start("grok")
  → spawn 官方 grok 可执行文件
  → 只累加文本事件
  → tool_call / usage 丢弃
  → SubagentResult{output, stopReason, diagnostic}
```

权限上的硬点：

- 模型路径的工具调用块是 DSH 的工具。401/403/429 发生在发工具之前时，还没有副作用。
- 会话代理的自带工具可以在 DSH 不知情时产生副作用。风险确认必须发生在第一次发送之前。
- 叶子默认接受编辑，且审批失败不一定变成非零退出。调用方若只看 `stopReason === completed`，会漏掉拒绝。本包不包装这条路径，避免再把 diagnostic 弄丢一次。
- 上游派发账本有 `dispatch-uncertain`。〔源码〕这比“没有账本”更诚实，仍不是 exactly-once。写工具在没有本机 `indeterminate` 样本前保持不作为默认推荐。

## 5. 生命周期、状态与持久化

会话代理的生命周期属于上游。本包只反映它，不驱动它。

| 阶段 | 上游会话代理应有的可见结果 | 本包做什么 |
|---|---|---|
| 未安装 | 模型菜单没有该 Agent | 状态卡：未安装。不代装 |
| 版本不符 | 上游可能仍 `apply()` 并只打日志 | 状态卡硬拒绝。不把日志当成功 |
| 已安装未探测 | L0 | 不把空配置说成已连接 |
| 探测成功、无正文 | L0，原因“只有握手或目录” | `usable` 保持 null |
| 一轮正文成功 | 可以标 L2 的“文本可用” | 仍不标 L3，仍不标工具已审批 |
| DSH 工具审批出现并完成后 | 工具桥这一项改为有证据 | 自带工具等级不变，除非另有禁用证据 |
| 用户取消 | 先显示已请求 | 进程仍在时不显示已停止 |
| 崩溃或重启 | sidecar 里有绑定则由上游尝试 load | load 失败对用户是 failed，不是新的健康会话 |
| 禁用上游插件 | 停止接新的 ACP 模型请求 | 本包模型路由保持。不删库 |
| 卸载本包 | 模型路由消失 | 不删上游 sidecar，不删 DSH Team 数据 |

模型组件里 Antigravity 的目标生命周期更短：配置键可以还在，注册效果不再运行，不 spawn，不刷新目录。已有在途调用若发生在升级热加载窗口，沿用现有 dispose：先摘路由，再释放适配器。〔源码已有这个返回函数；撤路由时保留顺序〕

叶子没有空闲态和成员态。一次 `start()` 从 spawn 到 `exit` 就是全部生命周期。超时走其自己的终止阶梯。禁用该插件不由本包执行。

持久化顺序在故障时的原则：没有写成功的策略文件就保持旧策略；宁可不记录这次风险确认，也不写一份半截 JSON。sidecar 的写入策略完全留给上游。

## 6. 能力矩阵

格子的意思：`有证据` 只来自简报已测或本轮读到的源码行为；`未测` 不能当成支持；`禁止` 是 r6 的产品闸。

| 能力 | Antigravity 官方 CLI | 本包 `antigravity-acp` 模型路由 | 上游 ACP 会话代理 | Grok HTTP 模型 | Grok 叶子 |
|---|---|---|---|---|---|
| 安装与登录 | 有证据：登录成功〔简报实测〕 | 源码能注册路由；不证明登录〔源码〕 | 文档要求 `agy acp` 与 `agy acp --login`〔文档声称〕。本 profile 未测 | 源码有设备登录和 credential。额度接口可用〔简报实测：周用量约 4%〕 | 简报称登录后可用。与模型 OAuth 不是同一存储〔源码〕 |
| 模型目录 | 有证据〔简报实测〕 | `probeAntigravity` 把 `ok && rawModelCount > 0` 写成 `signedIn`〔源码〕。这是错误合并 | 文档声称探测后进入模型菜单。未测 | 源码有 `listGrokModels`。目录成功不等于完整会话成功 | 不列进 DSH 模型菜单〔源码〕 |
| 额度 | 有证据：读取成功〔简报实测〕 | 不参与模型换号。撤路由后不再由这条路径展示 | 文档声称 Claude/Antigravity 可显示 CLI 额度。未测 | 有证据：探针正常〔简报实测〕 | 源码丢弃 usage。显示未知 |
| 最小文本 | 有证据：low/high 均为 `OK`〔简报实测〕 | 不能由 CLI 文本推出 | 未测 | 有证据：`ping` → `pong`〔简报实测〕 | 有证据：最小任务 `OK`〔简报实测〕。该仓库 README 另有一次 DNS 失败记录，时间更早，本轮未复跑 |
| 完整 DSH 会话 | 不适用 | 有证据：两次约 150 秒，429 `RESOURCE_EXHAUSTED`，无正文无工具〔简报实测〕 | 未测。sidecar 生成不算 | 有证据：403 `permission-denied`〔简报实测〕 | 未测带父会话历史的调用。源码不继承父历史 |
| 出现在模型菜单 | 否 | 今天会，若注册发生 | 会，`acp-<id>`〔源码〕 | 会，`grok-build`〔源码〕 | 否。模型看见的是工具名 |
| DSH 执行并审批工具 | 否 | 依赖声明有 MCP 桥〔文档声称〕。简报这次 429 没有工具调用 | 源码有桥。本 profile 未测 | 工具由 DSH 执行，但这次请求在上游被拒，还没执行到 | 否。工具事件丢弃〔源码〕 |
| 自带工具可控 | 未证实可关〔r5 对 help 的既有观察〕 | 同左。产品上 `unmanaged` | 文档明确自带工具走 Agent 自己的权限〔文档声称〕 | 不走自带工具 | `unmanaged`。默认 `acceptEdits`〔源码〕 |
| 可取消 | CLI 自己的行为，未测 | 撤路由，不承诺 | 文档称回执只表示受理。未测 | 走 DSH 对 HTTP 的 abort。未单独复测 | 源码有超时和终止阶梯。未在本轮复测 |
| 可继续会话 | 不适用 | 否，且撤除 | 文档声称可重连。未测 | 由 DSH 会话继续，不是外部会话 | 否〔源码〕 |
| 可恢复同一外部会话 | 不适用 | 否 | 文档声称，且 sidecar 会拒绝静默换绑〔源码有拒绝覆写的错误〕。本 profile 未做重启试验 | 不适用 | 否。`--resume` 未接线〔该仓库 README〕 |
| 可进 Team | 否 | 禁止 | 源码只过滤已是可继续子代理且模型路由属于自己的节点。没有本机 Team 证据。产品上禁止称为 L3 | 它是模型，不是成员 | 禁止。不进 catalog〔该仓库 README，与源码能力广告一致〕 |
| 精确用量 | CLI JSON，不等于 DSH token 账本 | 不写入后再冒充 | 未测。0 不当作精确 | 模型账本有字段。被拒的请求不应记成一次成功生成 | 不可用 |
| 与模型账号共享登录 | 否，登录在 `agy` | 源码不读令牌，只 spawn CLI | 同左 | 就是模型账号本身 | 否 |

r6 对两条路线的产品决定：

- **Antigravity：** 从本包模型路由移除。若用户要在 DSH 里用它，只走精确版本的上游整包，等级最高到 L2，自带工具按 unmanaged 做第一次发送确认。官方 CLI 的登录、目录、额度和最小文本保留为 CLI 健康信息，可以出现在状态卡的“CLI”行，行标题不能写成“DSH 模型可用”。
- **Grok：** 模型路由留下，并修正故障分类。叶子保持独立插件和 L1。两条路线并排显示，互不点亮。不把叶子的 `OK` 写成 Grok 模型已能带工具工作，也不把模型 403 写成 CLI 未登录。

`dsh-agy-native` README 声称官方二进制和熔断能避开会升级成封号的 429。〔文档声称〕简报里的完整 DSH 请求仍然是 429。〔简报实测〕r6 不接受“再调 `poolSize`、超时或重试”作为把这条路由留在模型选择器的理由。

## 7. 故障分类与用户可见结果

分类看状态码、机器可读代码和当前操作阶段。原始长文本截断后只作诊断，不参与分支。不把多种失败折成“密钥无效”或“请登录”。

| 类 | 判定 | 用户看到 | 自动动作 |
|---|---|---|---|
| `INSTALL` | 可执行文件不存在 | 未安装，给出产品名 | 不注册路由，不创建账号 |
| `AUTH` | HTTP 401；credential 缺失；官方登录状态明确为未登录 | 需要登录 | 可以进入已声明的账号换号，仅当驱动实现了换号且账号确实是另一套 credential |
| `CONTENT_POLICY` | HTTP 403，且错误体代码为 `permission-denied` 或同类拒绝完成请求的策略错误 | 上游拒绝了这次请求。登录和额度仍显示原观察值 | 不换号，不提示重新登录，不把账号标成失效 |
| `QUOTA` | HTTP 429；`RESOURCE_EXHAUSTED`；额度探针明确耗尽 | 额度或速率限制。若响应里有重置时间则显示 | 不标未登录。不因为目录仍在就把 `usable` 设为 true |
| `CATALOG_ONLY` | 目录或握手成功，本路径没有正文 | 只确认了目录或连接 | 不显示可用 |
| `TRANSPORT` | DNS、连接失败、超时且没有上游错误体 | 网络或超时 | 至多按现有传输重试。不换号 |
| `PROTOCOL` | ACP 握手或 JSON-RPC 形状无法解析 | 协议不兼容，附上游 correlation id（若有） | 该 profile 停在 L0 |
| `VERSION_SKEW` | `engines.dsh` 与运行中的 DSH 不等 | 版本不一致，本入口已阻止 | 不调用 `apply()` |
| `UNMANAGED_TOOLS` | 不能证明自带工具已关闭 | 存在第二条权限链 | 禁止 L3 和后台。L2 等待显式确认 |
| `INDETERMINATE` | 审批之后断开、取消结果不明、退出码成功但 diagnostic 含未执行的权限要求 | 结果不明。先核对工作区，再决定是否重试 | 不自动重放有副作用的调用 |
| `NOT_CAPABLE` | 等级低于该按钮 | 该用法不可用，并写明缺的那一条判据 | 后端同时拒绝，不只藏按钮 |

Grok 模型路径的当前代码把 401 和 403 都写成 `AUTH`。〔源码：`grok.js` 在 `!response.ok` 分支〕failover 的默认码包含 `AUTH`。〔源码：`index.js` 的 `DEFAULT_FAILOVER`〕〔推断：内容策略 403 会走换号，把同一个被拒请求打到下一个账号。未做换号复现。〕r6 修正：403 且体为策略拒绝时用 `CONTENT_POLICY`，failover 码不包含它。401、缺 token、刷新失败才留在 `AUTH`。探针 `probeGrok` 的阶段字段（`auth` / `models` / `inference`）继续分开；推理阶段的 403 同样不得显示成未登录。

Antigravity 模型路径在撤除前还有一层错误合并：医生成功且模型数大于 0 就标 `signedIn`。〔源码：`probeAntigravity`〕429 因此有可能和“未登录”抢同一块 UI。撤路由之后，本包不再跑这个探针当模型健康检查。若 P1 状态卡要显示 CLI，字段拆成 `installed`、`login`、`catalogCount`、`quota`、`dshTurn`，后一项在没有新的成功样本时保持 null。

上游探针代码已经把 `resource-exhausted`、`auth_required`、`spawn-failure` 分成不同 kind。〔源码：`llm-stub.js`〕这是上游比本包 Grok 路径诚实的地方。r6 不因此宣称本机 ACP 回合已经能正确分类；那仍是未测项。

用户可见结果的统一句式：

- 第一行是类别的人话，不出现堆栈。
- 第二行是“哪一条路径”：模型路由、CLI、会话代理或叶子。
- 第三行只有在有安全后果时出现：未审批的自带工具、结果不明、不要立刻重试。

界面不接收原始异常字符串。模型用量页今天已经只把 `lastError.code` 送出去。〔源码：`accountSnapshot`〕新分类沿用这个裁剪。

## 8. 分阶段交付、验收与回退

每一阶段都可以单独停。后一阶段的证据不能回写到前一阶段的发布说明里。

### P0 诚实化（首个可交付切片）

范围：

- `plugin/index.js` 不再对 `antigravity-acp` 调用 `registerAdapter`。`antigravity` 配置键保留为忽略的旧键，避免旧配置校验失败。
- `probeAntigravity` 不再被设置页当成“模型可用”。页上若还显示这块，文案改为“模型路由已关闭”。
- `grok.js` 把策略性 403 标成 `CONTENT_POLICY`。`AUTH` 的 failover 不接收这一类。
- `plugin/agent-entry.js` 不再重导出上游 `apply`。改为一个不注入 `llm`、不打开数据库的空入口，或直接不让该行加载业务模块。`provider-agents` 保持 `disabled: true`。
- 本包 `dependencies` 移除 `@zaimokuza/dsh-acp-adapter` 与仅被 Antigravity 模型路由使用的 `dsh-agy-native`。若仓库里仍有其它 import，先删 import 再删依赖。
- 不新增 Team、不新增 MCP、不写 sidecar、不写 `policy.json` 以外的文件。P0 甚至可以不写 `policy.json`。

验收，不需要真实模型回合：

- 静态检查：`registerAdapter([ANTIGRAVITY_PROVIDER]` 消失；`agent-entry.js` 的导入图不含 `@zaimokuza/dsh-acp-adapter`。
- 单元夹具：构造 403 体 `permission-denied`，分类是 `CONTENT_POLICY`；构造 401，分类仍是 `AUTH`；构造 429，分类是 `QUOTA`。
- 启用 `provider-agents` 的装载夹具：`apply` 返回而不调用 `ctx.llm.registerAdapter`，不创建 `dsh-acp/sidecar.sqlite`。这个夹具用假的 ctx，不启动本机 DSH。
- 模型组件的既有 Grok / ChatGPT / Gemini 注册仍在。

回退：还原该提交。旧的 Antigravity 注册和重导出一起回来。回退不删除用户目录里已经存在的 sidecar。

P0 明确不做：安装上游、登录、发消息、审批、Team。

### P1 可选的上游整包，只验证 L2

范围：文档和只读状态卡，指导用户单独安装与 DSH 全等匹配的适配器。本包不把该包放回 `dependencies`。状态卡读取版本和 `engines.dsh`，不匹配则红色。检测到路由 `antigravity-acp` 仍存在则警告双进程。

必须真机、不能用文档代替的验收：

1. 上游整包启用后，模型菜单出现一个 Agent 条目。本包模型列表里没有 `antigravity-acp`。
2. 一条短文本请求在 DSH 会话里得到非空正文。时限和模型名记在验收记录里。
3. 一次经 DSH 审批卡的工具调用：能看到请求、允许、结果。审批卡上的工具名属于 DSH 工具，不是 CLI 自带工具。
4. 同一次或下一次运行里，若出现 CLI 自带工具，界面或导出记录能表明它没有经过 DSH 审批。做不到这一点，自带工具保持 `unmanaged`，并完成一次“未确认就不能无人值守”的检查。
5. 禁用上游包之后，本包模型路由仍能列出 Grok / ChatGPT / Gemini。sidecar 还在，DSH 会话还在。

未完成 2–4 时，状态卡保持 L0，发布说明写“安装验证未完成”。

回退：禁用上游插件行。不删 sidecar，不删会话。本包 P0 行为不变。

### P2 能力闸接到真实握手

范围：状态卡只根据本次进程拿到的握手字段决定按钮：`loadSession`、取消、图像、MCP 传输。字段缺失按不支持。禁止读取上游文档表格来打开按钮。

验收：

- 把握手里的 `loadSession` 设为假的夹具：恢复按钮不存在，直接调用恢复 API 被拒绝。
- 没有取消广告：中断按钮不存在。
- 版本字段不等：状态卡 `VERSION_SKEW`，且本包入口没有 spawn。
- 真机只补做一次取消：请求发出后，记录是“已请求”还是“进程已退出”。两者都记。只拿到前者就不要在文案里写“已停止”。

回退：状态卡隐藏 P2 按钮，回到 P1 的只读警告。已存在的上游会话不删。

### P3 原生成员

不排进 r6 的实施承诺。打开 P3 设计的前提是 P1 的 2–4 和 P2 的取消记录都已经落盘，并且七条判据能各指出一个本机样本。在那之前不写 `AgentFactory`，不改 DSH 的 Team 包，不增加 `RemoteAgentProvider`。

若将来做，第一刀仍是插件侧一个成员运行时，Team roster 只由 DSH 写。r5 §2.1 的复合工厂到那时才重新评估。r5 §3 把“宿主扩展未合入就只能留一次性叶子”写成联合项目，这个谨慎保留；它不授权现在用模型菜单冒充联合项目已经完成。

### 哪些只是文档声称

下列句子在上游 README、`native-reuse.md`、`permission-policy.md`、`agent-compatibility.md` 或 `dsh-agy-native` README 里出现过。r6 一律当作未验证：多 Agent 目录、思考档位、会话交接、分叉、额度条、Team 后台三态、AI 审批、恢复原会话、Antigravity 熔断可以避免 429、自带工具可被沙箱完全限制。

已经有本机证据、可以写进 P0 说明的，只有简报第 2 节那些负结果和窄的正结果：CLI 登录/目录/额度/最小文本、DSH 主请求 429、Grok 最小 ping 与完整会话 403、叶子最小任务 `OK`、sidecar 曾被创建。

## 9. 未决风险

1. **〔假设〕Loader 不合并依赖包的 client。** 若实际会合并，重导出的 UI 缺口要改写。产品等级仍是 L2，D3 与重导出仍冲突，依赖和插件名冲突仍在。
2. **双装上游与旧重导出没有做实验。** 推断会抢 `dsh-acp-adapter` 这个插件名。P0 删除重导出后，这条风险变成“用户自己装了两份上游”。状态卡只能警告，不能安全地自动卸载。
3. **`antigravity.enabled !== false` 把缺省值当成启用。**〔源码〕schema 默认又是 `false`。本轮没有启动 DSH 看新鲜配置究竟会不会注册路由。P0 用删除注册消除这个歧义，而不是再调默认值。
4. **Grok 403 的触发条件没有在本轮缩小。** 简报归因于完整会话、系统提示和工具定义。源码证明这条路径会带上 tools 和 system，探针不会。究竟是工具 schema、系统提示、历史长度还是模型名触发策略，尚未拆因。分类先按 403 策略体处理，避免误报密钥；不声称已经找到稳定绕过。
5. **叶子 README 的 DNS 失败与简报的 `OK` 同时存在。** 方案采信简报作为当前事实，不把 `OK` 延伸到工具、用量和续聊。网络再次失败时应显示 `TRANSPORT`，与 403 分开。
6. **自带工具的真实权限没有在本轮测量。** Antigravity help 的缺口是旧记录。Grok 叶子的 Windows sandbox 无效是该仓库 README 的旧记录。两者在重跑前都按 unmanaged 处理。
7. **上游 sidecar 与 DSH 会话可能不一致。** 源码会拒绝静默换绑，这是好的失败。没有重启试验，不知道用户看到的是 failed、空会话还是重复执行。P1 不测重启就不写“可恢复”。
8. **幂等账本的 `dispatch-uncertain` 没有副作用样本。** 在样本出现前，写文件和命令不进入推荐路径。
9. **精确版本针会让会话代理在 DSH 升级当天不可用。** 这是接受的代价。模型组件必须仍能单独升级。
10. **账号抽象稿的 v2 仓库、pi-ai 归因竞态、旧 Config 回滚仍未做。** 它们不是 r6 的入口条件。不要在做 P0 时把 ACP 记录写进 `providers[]`。这一点同意账号抽象稿第 2 节，并把它继续当作约束。

## 10. 给 lead 的复核问题

1. 请指出当前包里哪一段 Loader 配置会在只启用 `provider-agents` 时挂载 `@zaimokuza/dsh-acp-adapter/lib/client.js`。若指不出，r5 落地段“上游负责审批、Team 和设置 UI”在本包内不成立。请针对第 2.2 节和第 4 节反驳，不要只用“重导出了 apply”作为回答。
2. 请给出一次本机记录：经这个重导出完成的非空模型正文、一次 DSH 审批卡、一个 DSH Team 成员 id。`sidecar.sqlite` 的存在不算。若没有，请确认 P0 不把 Agent 标成可用。
3. 适配器把 profile 注册成 `acp-<id>` 的 `LlmAdapter`。这与 r5 D3“不进入模型选择器、不再 registerAdapter”哪一句兼容？若 D3 作废，请直接改产品名称为会话代理，并删掉“原生 Team 由该重导出负责”。
4. 重导出的 `name` 是 `dsh-acp-adapter`。用户再按上游 README 安装整包时，两个 Host 如何共存？请给预期，不要假设用户不会双装。
5. 简报中的 Antigravity 429 是否足够撤掉 `plugin/index.js` 里的 `antigravity-acp` 注册？若不撤，请指出哪一次完整 DSH 主请求已经返回正文和工具调用。`dsh-agy-native` README 的熔断声明不能代替这次记录。
6. Grok 模型 403 继续映射为 `AUTH` 是否可接受？请针对第 7 节的 failover 推断：要么同意拆出 `CONTENT_POLICY`，要么给出不会触发换号的代码路径。
7. `dsh-grok-subagent` 是否要并入本包？本方案回答是不并入，等级停在 L1，默认 `acceptEdits` 必须在发现它时警告。若要并入，请说明登录态如何与 `GROK_BUILD_OAUTH` 隔离，以及退出码 0 加 `permission required` 时用户看到哪一个故障类。
8. 上游 `host-version.js` 在版本不符时只记日志。本包是否接受“能加载但协议可能错位”？本方案要求本包入口硬拒绝。请指出不同意的验收场景。
