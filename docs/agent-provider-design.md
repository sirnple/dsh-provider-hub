# Agent Provider 设计：r6 双方达成一致的边界与交付计划

状态：**r6.2，r6.1 的设计边界已按产品负责人后续指令落地为插件 0.4.0（2026-12-23，Asia/Shanghai）**。r6/r6.1 是 Little Code Sauce（lead）与 Grok 的评审共识；随后产品负责人明确要求现在实现 AgentProvider 并验证 Grok Build。实际实现将一次性 Grok Build AgentProvider 收入本包 `provider-agents`，不再依赖独立 `dsh-grok-subagent` 或 `@zaimokuza`。这取代下文 r6.1 中“由独立插件实现、本包不交付运行时”的条款；其余边界继续有效。实现与验证证据见 [r6.2 实现记录](reviews/agent-provider-r6/r6.2-implementation-evidence.md)。r6.1 的历史修订见 [产品负责人纠正](reviews/agent-provider-r6/r6.1-owner-correction.md) 与 [Grok r5 增量签核](reviews/agent-provider-r6/grok-r5.md)。实现过程中产生的 0.5.x 版本号是 lead 的错误中间构建，已按产品负责人要求统一恢复为 0.4.0。

## 1. 结论

**Agent Provider 是由官方 CLI 承载的外部执行体，不是普通模型 API。** 模型提供商输出文本流和工具调用块，由 DSH 驱动推理循环、上下文、工具审批；外部 Agent 自己运行推理循环，持有自己的上下文，并可能不经过 DSH 直接使用自带工具。两者不能用“登录成功”或“模型目录非空”互相证明。

r6 撤回 r5“把 `@zaimokuza/dsh-acp-adapter` 重导出当作本包 Agent 组件”的落地方式。上游是完整 peer 插件，有自己的 Host、Client、远程服务、配置、数据库与运行生命周期，不能由四行重导出变成我们的实现。r6 的边界是：

1. **本仓库拥有普通模型提供商组件及错误分类的修正**，不再注册 Antigravity 原型模型路由。**Grok Build 订阅按 Agent Provider 归类，整个退出本包模型组件；只有独立的 xAI 官方 API Key 产品可以作为普通模型路线候选。**
2. **有状态 ACP 会话由独立上游整包提供。** 用户需要时单独安装精确兼容版本；本包不重导出、不调用它的 `apply()`，不改它的配置或数据库。
3. **Grok Build 的一次性 Agent 叶子由本包 `provider-agents` 实现（r6.2）。** 运行时代码从本机 MIT 实验迁入 `grok-agent.js`，注册 `grok-build` subagent backend 和 `grok_subagent` 工具；官方 CLI 保有登录、上下文与自带工具。它不读取 `GROK_BUILD_OAUTH`，也不出现在普通模型选择器。独立 `dsh-grok-subagent` 保留为历史实验，当前 profile 的两行已停用，本包不依赖它。
4. **本仓库交付的是窄 L1 叶子，不是通用 Agent 运行时、ACP 控制面、Team 成员或策略闸。** 不写第二套 `AgentFactory`，不改 DSH Team 源码；原生成员 L3 与独立 ACP L2 仍为未验收方向。
5. **r6.1 P0 已实施于 0.4.0。** 撤掉 Antigravity 原型、Grok Build 模型路由／OAuth／探针／余额和 `@zaimokuza` 重导出依赖；仍注册的 ChatGPT、Gemini 接入统一 HTTP 403/429 分类。曾在旧 profile 中出现的 `grok-build` 模型条目及子代理选择项已从当前配置移除，历史用量与凭据未删除。

## 2. 角色、等级与成员判据

| 角色 | 行为 | 身份与执行主体 |
|---|---|---|
| 普通模型提供商 | DSH 发模型请求，接收文本、推理与工具调用块 | 路由 id + 账号；DSH 执行工具循环 |
| L0 未证实 | 只能看安装、登录、目录、握手或失败原因 | 不出现“发送成功／可委派／可入 Team”的状态 |
| L1 一次性叶子 | 外部 CLI 收一段孤立提示，返回最终文本和退出状态 | 一次 `start()`；官方 CLI 自己推理、使用自带工具；不是可继续会话 |
| L2 受管 ACP 会话路由 | 独立 ACP 插件把外部会话注册为 `acp-<profileId>` 模型路由，由 DSH 发起或承载会话 | 外部 Agent 持有上下文；部分 DSH 工具可经桥返回。路由在模型菜单出现不等于普通模型 API |
| L3 原生成员 | DSH 原生 Agent/Team 中的具名成员，使用正式身份、收件箱、任务与中断 | 成员 id 与 `acp-*` 路由 id 不同；ACP 路由可以作为它的执行后端 |

等级是能力标签，不是厂商名或许可证推断。**L2 与 L3 是叠加能力，不是互斥协议**：上游源码 `lib/host/teams/management.js` 明示补充原生树、不拥有第二份 roster；它从 `ctx.agents` 的可继续原生子节点识别成员，读取该成员当前模型路由并要求由适配器拥有。因此“出现在模型选择器”不能推出不是成员。反过来，有 Team 接入代码也不是成员验收通过。

### 2.1 L3 成员资格判据

每条都要有本机可定位样本；缺任一条保持“未验证”，不提供创建入口，也不把它写成架构上不可能：

1. DSH 正式存储或 `agents` 能定位成员 id，且该 id 不是 `acp-*` 路由 id。
2. 该节点是原生 `child` 且 `continuable`；下一轮沿同一外部会话送达，不返回 `NOT_CONTINUABLE`。
3. 取消分为“已请求取消”与“当前执行已停止”两段可见结果；停止后收件箱与任务所有权保留。
4. 写文件和命令执行有 DSH 审批和审计，或明确标 `self-tools: unmanaged`。后者不能算已验收成员。
5. 重启后只有外部 `session/load` 成功才恢复同一成员；失败保留原 id 并标失败，不另建 id 顶替。
6. 用量只显示协议上报值或“未知”；数字 0 只在协议明确给出 0 时出现。
7. 成员、任务、消息及 `caller` 主体能在 DSH 正式存储定位，适配器不另写一份 roster；恢复失败仍使用原 id。

## 3. 组件与所有权

| 关注点 | 本仓库 `provider-accounts` | 上游 `@zaimokuza/dsh-acp-adapter`（独立整包） | `dsh-grok-subagent`（独立插件） |
|---|---|---|---|
| 产物 | 普通模型路由、账号、用量、换号 | Host、Client、typert、ACP 会话路由、工具桥、实验性团队集成 | `grok` 外部子代理 provider 与 `grok_subagent` 工具 |
| 路由 | 只注册自己的普通模型；P0 撤 `antigravity-acp`、`grok-build` 并退役其适配器 | 注册自己的 `acp-<id>`；不由本包注册 | 无模型路由，只出现在委派工具 |
| 账号 | DSH credential ref；不接收官方 CLI 令牌 | 官方 CLI 登录及自身配置 | 官方 `grok.exe` 的 `~/.grok/auth.json` 或宿主环境 |
| 状态 | 模型用量账本；错误分类 | 自管 sidecar：绑定、派发、审计、审批；上游自管 | 一次执行内存态、临时提示文件；官方 CLI 自留会话 |
| 生效条件 | 本包安装并有该 Host 行 | 用户独立安装并启用匹配版本 | 独立启用且官方 CLI 登录 |
| P0 处理 | 撤错误默认路由；Grok Build 登录、适配器、探针全部退出；保留其它路线 | 从本包导出、行和依赖中移除；不调用 `apply()` | 本包不吸收、不改写它的配置 |

所有权规则：

- 谁的数据库谁写。本包不打开或迁移上游 `~/.dsh/dsh-acp/sidecar.sqlite`，不复制 DSH 会话、Team roster、任务板、消息队列、审批或幂等账本。
- 官方 CLI 拥有 Grok Build 登录，位置为 `~/.grok/auth.json` 或宿主环境。DSH credential 中旧 `GROK_BUILD_OAUTH` 是已退役原型留下的数据，不再用于登录、刷新、推理或额度查询，也不迁入官方 CLI。
- `provider-accounts.antigravity` 旧键可保留为不再生效的历史配置，防止旧配置校验失败；不作为路由来源，不迁入上游。
- P0 不新增 `policy.json`、`riskAck`、目录缓存或 HTTP 路由。历史自存订阅令牌默认不静态删除；清理需单独的用户操作。

## 4. 三条数据流与真实工具边界

### 4.1 本包拥有的普通模型路线

```text
DSH Agent Loop → LlmAdapter.prepareCall/stream → 本包按账号取 credential
→ 厂商模型 API → 文本/工具调用块 → DSH 执行并审批工具
```

模型路由在产生工具调用前返回错误时没有工具副作用。探针的轻量请求不能证明带系统提示、历史、工具定义的完整回合可用。

### 4.2 上游整包的 L2 受管会话路由

```text
DSH 菜单选择上游 acp-<id> → 上游 AcpProfileAdapter
→ 外部 ACP 进程（如 agy acp）
   ├─ 外部自带工具：由官方程序自己的规则执行，DSH 未必收到审批请求
   └─ 经回环 MCP 桥接的 DSH 工具：DSH 重新检查目录、参数、沙箱、审批后执行
→ 上游记录绑定/派发/审计，事件回到 DSH 会话
```

ACP 两层权限各自独立：批准 ACP 请求只答复该请求；随后由 DSH 执行的工具仍受 DSH 审批。自带工具是第二条权限链，不能记成 DSH 已审批。上游文档声称的会话恢复、审批、分叉、AI 审批、额度、后台三态在本机均未完成真机验收。

### 4.3 独立插件的 L1 官方 CLI 叶子

```text
父会话调用 grok_subagent → ctx.subagents provider "grok"
→ 官方 grok.exe 自行推理并使用自带工具 → 最终文本/停止原因/诊断
```

- `dsh-grok-subagent` 不继承父历史，不实现 `prepareContinuable`，工具调用事件与精确用量被丢弃，不能当可继续会话或 Team 成员。
- 官方 CLI 自带工具由它自己的权限配置管理。该插件默认 `permissionMode: acceptEdits`，外部修改不逐次经过 DSH 审批；Windows 上 `--sandbox` 的实际边界另按该插件已验证记录处理，设计不替它背书。
- 该插件记录过“退出码 0 但诊断含 permission required”的情况，结果可能只是部分完成。本包不包装它，因此不吞掉诊断；调用方不能只看 `stopReason` 成功。
- 超时或取消会触发插件终止子进程，但已写入的文件不会因终止撤销。结果不明时不自动重放有副作用任务。

## 5. 不做假闸，不越过旁路

r1 曾提出用本包 `policy.json` 强制上游版本、首次发送确认、禁止后台或写工具。交叉复核确认这没有执行点：独立上游直接读自己的配置、调用 `ctx.llm.registerAdapter`、自己决定发送与工具；它不读本包文件。本包写一个 `riskAck` 只会制造“已经确认所以安全”的假保证，**撤回该设计**。

- 本包只能真正拒绝自己拥有的注册、入口和调用。P0 对本仓库的 Antigravity 原型与自建 `grok-build` 路由就有真实控制：从本包整体移除，不再注册。
- 对独立上游与 `dsh-grok-subagent`，本包只能说明归属、显示已有证据或不推荐，不能声称已阻止其加载、首条消息、后台或写工具。需要强制执行时由 DSH 插件管理、官方 CLI 自身权限或上游配置完成。
- 上游版本与本机 DSH 不匹配时只写 `VERSION_SKEW` 与“不推荐、不代为启用”。上游当前只记录警告后继续装载，本包不能把它描述成已硬拒绝。
- r6 不提供会暗示系统已代为拦截的按钮、策略文件或“准入状态”。将来只有本包自己实现发送、续聊或后台处理函数时，才由那个处理函数真正拒绝并记录确认。

## 6. 故障分类与用户可见结果

分类看操作阶段、HTTP 状态、机器码与明确凭据证据；不把原始长文或任意上游字符串直接当错误线码。仍由本包注册的适配器必须读结构化响应；`response.failed` 分支也不能直接把上游原始码大写就交给换号。

| 产品类 | 线码 | 判定 | 用户看到 | 自动换号 | 标账号失效／退登 |
|---|---|---|---|---|---|
| 未安装 | `INSTALL` | 官方程序或依赖不存在 | 未安装 | 否 | 否 |
| 需要登录 | `AUTH` | HTTP 401；明确未登录、缺 token、刷新失败 | 需要登录 | 是，若确有另一账号 | 可提示重新登录，不回显令牌 |
| 凭据被拒 | `AUTH` | 403 或错误体明确写令牌无效、过期、缺 scope | 凭据被拒绝 | 是，若确有另一账号 | 仅此类明确凭据拒绝 |
| 上游拒绝 | `UPSTREAM_REFUSAL` | 403 `permission-denied` 或同类拒绝完成本次请求的机器码，正文没有凭据证据 | 上游拒绝本次请求，原因未细分 | **否** | **否**；保留原登录与额度观察 |
| 授权不明 | `UPSTREAM_AUTHZ_UNKNOWN` | 403 空体或不足以区分账号权限与请求拒绝 | 上游未说明拒绝原因 | **否** | **否**；不自动退登或换号 |
| 限流或容量 | `RATE_LIMIT` | 429、过载、无结构化余额证据的 `RESOURCE_EXHAUSTED` | 临时限流或服务容量未知；有 Retry-After 才显示时间 | **否** | 否；不标账号耗尽 |
| 额度耗尽 | `QUOTA` | 厂商结构化字段或探针明确剩余为 0／耗尽 | 额度耗尽；有重置时间才显示 | 是 | 否 |
| 只有目录 | `CATALOG_ONLY` | 目录、握手或探针成功，该路径无正文 | 只确认目录或连接，不显示可用 | 否 | 否 |
| 传输 | `TRANSPORT` | DNS、连接、超时且无上游错误体 | 网络或超时 | 否 | 否 |
| 协议 | `PROTOCOL` | ACP 握手或 JSON-RPC 形状不符／不可解析 | 协议不兼容 | 否 | 否 |
| 版本不一致 | `VERSION_SKEW` | 运行 DSH 与适配器 `engines.dsh` 不全等 | 不推荐该组合 | 否 | 否 |
| 结果不明 | `INDETERMINATE` | 审批后断开、取消结果不明、退出码成功但诊断含未执行权限要求 | 先核对工作区，不自动重试有副作用调用 | 否 | 否 |

与当前代码的对应：

- r6 原拟修正 `plugin/grok.js` 的分类并保留实验路径；r6.1 认定 Grok Build 只能由官方 CLI 作为 Agent 接入，因此该 HTTP 模型适配器整体退役。它今天把全部 401/403 写成 `AUTH` 的证据仍说明错误分类风险，捕获的 403 响应可作为通用分类夹具；不再存在需要保留的 Grok Build 模型代码路径。`index.js` 的默认换号码包含 `AUTH / INVALID_CREDENTIAL / MISSING_CREDENTIAL / QUOTA`；其余适配器也遵守上表。无证据的 429 保持 `RATE_LIMIT`，不改叫 `QUOTA`，否则会新打开换号并被额度探针错误清除失败状态。
- `gemini.js` 若仍启用，其同类 403/429 映射使用同一张表；P0 的下线路由决定不涵盖未验证的 Gemini OAuth、ChatGPT。
- Antigravity 原型撤路由后，旧 `probeAntigravity` 不再充当模型健康检查；“模型数大于 0”不等于可用模型。
- 上游适配器自身错误分类与上游文档不是本机验收；`sidecar.sqlite` 存在只说明 Host `apply()` 过。

## 7. 具体产品决定与证据

### Antigravity

- **决定：**本仓库自建 `antigravity-acp` 原型退出默认模型注册和主推文档；不再为它 spawn。独立上游整包若由用户安装，属于其自己的 L2 路线，当前未在本机真机验收。
- **证据：**官方 `agy` 登录、模型目录、额度和最小 CLI 文本 low/high 返回 `OK` 有成功记录；但通过本仓库原型适配器的完整 DSH 主请求两次约 150 秒后返回上游 429 `RESOURCE_EXHAUSTED`，无正文无工具调用。额度读取正常不等于完整请求可用。这个负样本只撤回我们的原型，不证明独立上游整包失败。

### Grok Build 订阅：只属于 Agent Provider

- **产品归属：**Grok Build 订阅由官方 `grok.exe` 载体提供，它自己持有 Agent 循环、上下文、工具决策与执行规则，不是可交给任意客户端当普通模型 API 的接口。它只归 Agent Provider，不归本包模型提供商组件。
- **决定：**`plugin/grok.js`、其 OAuth 设备登录／刷新、`grok-build` 模型路由、模型探针、Grok Build 的模型用量账本接入和模型设置卡整体退役。不是“默认不注册但源码留作实验模型”，也不再允许显式实验开关把它接回模型选择器。原型源码应移出运行时包或删除；若留档，只放测试／研究目录，不进入 `plugin/index.js` 导入图和构建产物。捕获的错误响应可以留作分类测试夹具，不需要保留一个可调模型的适配器。
- **当前可用的 Grok Build 接入：**独立 `dsh-grok-subagent` 通过官方 `grok.exe` headless 子代理，归 L1 一次性叶子。账号由官方 CLI 管理。本包只可能说明归属或引用该独立插件，不实现它、不共享其登录、不将其写入模型用量。
- **普通模型路线的界限：**如果未来要提供普通模型提供商，只能接 xAI 官方面向开发者提供的 API Key 模型产品，与 Grok Build 订阅分开命名、账号、计费与协议。该 API Key 路线也需完整 DSH 回合和工具调用验收后才能标可用，不能由 Grok Build CLI 的 `OK` 推出。
- **证据：**自存 `GROK_BUILD_OAUTH` 直接请求 `cli-chat-proxy.grok.com`。同令牌无工具最小 `ping` 返回 `pong`；完整 DSH 主请求上游 HTTP 403，体为 `{"code":"permission-denied","error":"I'm sorry, I can't help with that request."}`，无正文，却被适配器记为 `AUTH`。持久日志 `session-00735d0f-00de-4e3c-b60c-4afa32dd818d` 的 `seq=1280 assistant/attempt` 可核对。最小请求能返回不代表该订阅被允许作为通用 LlmAdapter；产品归属由官方提供的接口决定，不以探针成功后继续保留错误路线。

### Grok 官方 CLI 叶子

- **决定：**保持独立 `dsh-grok-subagent`，归 L1。本包不合并它、不注册同名工具、不共享或导入 OAuth。
- **证据：**官方 `grok.exe` 使用 `~/.grok/auth.json` 或宿主环境；登录后 `grok_subagent` 最小任务返回 `OK`。这里只验了无工具短文本；工具调用、精确用量、续聊、取消、恢复和 Team 未验收。它和上一条是两个不同实现，一方的成败不推出另一方。

### 仍注册但未验收的路线

`gemini-oauth`、`chatgpt` 等现有路线在 P0 保持现状，因为没有本轮完整回合证据要求一并撤默认。设计将“探针／目录可能成功”与“完整主对话已验收”分开；后续逐路由审计决定去留，不能因为都叫 OAuth 就统一宣告无效，也不能因为代码还在就写“可用”。

## 8. 分阶段交付、验收与回退

### P0：诚实化（第一个可交付切片）

范围：

- `plugin/index.js` 不再注册 `ANTIGRAVITY_PROVIDER`、不为旧原型启动适配器；相关旧配置键可留为无效历史。
- Grok Build 整体退出模型组件：删除 `index.js` 对 `createGrokAdapter`／`bindGrokAdapter` 的导入和注册；删除设备码、刷新、探针、清理等模型账号 Host 路由与客户端入口。原型文件移出运行时；不再提供实验开关，也不参加换号。历史 `usage.json` 记录保留为只读历史，不再新增 Grok Build 模型调用。
- 删除 `@sirnple/dsh-provider-hub/agent` 导出、`plugin/cordis.patch.yml` 的 `provider-agents` 行和 `@zaimokuza/dsh-acp-adapter` 硬依赖。移除仅服务旧 Antigravity 原型的 `dsh-agy-native` 导入和依赖。
- 修 403/429 分类与 `response.failed` 线码边界：通用 403 不进 `AUTH` 或换号；泛化 429 保持 `RATE_LIMIT` 不换号；不创建策略/缓存/目录/HTTP 新入口。
- 保留 `gemini-oauth`、`chatgpt` 等现有默认注册；P0 不改它们的账号或配置。

验收（不需要真实模型调用）：

1. 静态检查：注册表不含 `antigravity-acp`、`grok-build`；`./agent` 导出、`provider-agents` 行和上游依赖不存在；运行时入口图不导入 `@zaimokuza`、`plugin/grok.js` 或 `dsh-agy-native`。模型设置卡、Host 登录／探针路由中没有 Grok Build OAuth 入口；独立 `grok_subagent` 仍正常注册与工作。
2. 分类夹具：403 `permission-denied` 通用拒绝 → `UPSTREAM_REFUSAL`，不在 failover 集合；空体／不明确 403 → `UPSTREAM_AUTHZ_UNKNOWN`，不换号；401／明确无效凭据 → `AUTH`；无额度证据 429 → `RATE_LIMIT`，不换号；明确额度耗尽 → `QUOTA`；`response.failed` 原始错误码先分类，不能直接变成换号码。
3. 装载夹具：启用后的配置不调用任何上游 `apply()`、不注册 Antigravity、不创建 `dsh-acp/sidecar.sqlite`。
4. 现有仍注册的模型路线既有测试通过；通用错误分类测试使用捕获的 403/429 响应夹具及仍注册适配器，不依赖保留 Grok Build HTTP 模型实现。

回退：还原本仓库提交即可恢复旧原型和重导出，但不删除用户官方登录、既有上游 sidecar 或别的插件进程。由于副作用只在本仓库自有入口，可独立回退。

### P1：用真实回合逐项取证

- 对仍默认注册的每条本包模型路线（包括 Gemini OAuth、ChatGPT，以及要上架的官方 API Key 新增路线）做带目标 DSH 系统提示、历史和工具定义的真实完整回合，记录状态、正文或错误与版本。无样本标“兼容性未验证”。探针成功不算全工具验收。
- 独立安装精确版本的 `@zaimokuza/dsh-acp-adapter`，不放进本包依赖；验收上游自己的 L2：短文本在 DSH 会话得到非空正文、模型菜单出现的是上游路由而非本包注册、能显示一次经 DSH 审批的桥接工具、自带工具明确不经 DSH 审批、禁用上游后本包模型仍正常且不删其数据。
- 取消／恢复／后台策略／AI审批／额度／Team 各自记录，不以文档批量升级。L3 仅在有七条判据样本后另立研究。
- 回退：停用对应路线或独立上游行，保留会话与数据；本包模型与用量保持。

### 以后若做自有 Agent 能力

必须先指出独立插件不能满足的具体用户缺口，再评估承担进程、协议、取消、恢复、工具审批与持久幂等的成本。届时优先交付自己的 L1 叶子或窄适配器，不自称通用 AgentFactory，不复制 Team 存储。当前没有这样的已批准运行时范围。

## 9. 仍未验证／未决风险

- L2 上游完整回合、真实工具审批、取消、恢复、后台、额度尚未在本机验收；`sidecar.sqlite` 仅证明 Host 打开存储。
- L3 七条判据没有本机成员、任务、消息、`caller` 样本；原生树接入源码是候选依据，不是通过证据。
- Grok 官方 CLI 叶子只验最小 `OK`；官方 CLI 更新后需重新核对 headless 输出、进程清理、权限语义。先前该仓库记录过 DNS 失败，与当前登录后成功并不矛盾，后续网络错误归 `TRANSPORT`。
- 上游 `sidecar` 与 DSH 会话可能不一致，`dispatch-uncertain` 等不确定状态不得写成 exactly-once；现在没有写工具幂等的本机证据。
- `gemini-oauth`、`chatgpt` 等现有路线本轮没有完整回合审计，保持“未验证”，不因保留注册就宣称稳定可用。
- 精确版本针会让上游 ACP 在 DSH 升级当天暂时不兼容；本包模型组件独立发布，不阻塞在上游。若上游后续需要新 DSH，必须另测其自身能力。
- `GROK_BUILD_OAUTH` 是退役 Grok Build HTTP 原型留下的旧数据；新代码不读取、不刷新、不用于推理或额度。P0 不把它导入官方 CLI，也不静默删除，清理由用户显式确认后单独执行。`GEMINI_OAUTH` 等其它路线仍按 P1 单独审计，与 Grok Build 退役分开处理。

## 10. 评审与共识记录

按时间顺序：

1. [评审简报](reviews/agent-provider-r6/brief.md)：问题、事实、交付格式。
2. 独立成稿：[Lead r1](reviews/agent-provider-r6/lead-r1.md)、[Grok r1](reviews/agent-provider-r6/grok-r1.md)。
3. 交叉复核：[Lead 对 Grok r1 复核](reviews/agent-provider-r6/lead-cross-review-r1.md)、[Grok r2 修订与回应](reviews/agent-provider-r6/grok-r2.md)。
4. 收敛与事实澄清：[Lead r2](reviews/agent-provider-r6/lead-r2.md)、[Grok r3 指出证据范围](reviews/agent-provider-r6/grok-r3.md)、[Lead r3 收窄到共同证据](reviews/agent-provider-r6/lead-r3.md)。
5. **最终签核：**[Grok r4](reviews/agent-provider-r6/grok-r4.md) 明示“Grok 与 lead 对 AgentProvider r6 达成一致”“无剩余阻塞分歧”。
6. **r6.1 产品负责人纠正与双方确认：**[r6.1 修订记录](reviews/agent-provider-r6/r6.1-owner-correction.md) 将 Grok Build 整体归入 Agent Provider；[Grok r5](reviews/agent-provider-r6/grok-r5.md) 明示双方对 r6.1 增量修订达成一致、无剩余阻塞分歧。

主要被复核推翻的初稿主张：重导出即可交付、原生成员不能出现在模型菜单、通用 429 一律 `QUOTA`、本包策略文件能拦独立上游、仅凭登录／目录／额度／sidecar 宣称可用、把官方 CLI 叶子与自建 Grok 模型路线的成败混写。r6.1 进一步撤销 r6 中“Grok Build HTTP 适配器可留在实验模型路径”的保留项：Grok Build 订阅只能由官方 CLI 作为 Agent 接入，整个退出模型组件；xAI API Key 是另一项独立模型产品。若日后证据或官方接口变化，另开修订，不覆盖本轮记录。

## 11. r6.2 实现结论

- 模型侧：`plugin/index.js` 不再导入 Grok/Build 模型适配器或 Antigravity；默认注册仅保留既有 ChatGPT、Gemini，`grok-build` 与 `antigravity-acp` 被列为退役模型 provider，旧配置会从读模型及持久设置移除。错误分类在 `failure-classification.js`：403 通用 `permission-denied`→`UPSTREAM_REFUSAL`，不明确403→`UPSTREAM_AUTHZ_UNKNOWN`，仅明确令牌/scope 证据→`AUTH`；429无结构化耗尽证据→`RATE_LIMIT`；两者均不自动换号。
- Agent 侧：`agent-entry.js`→`grok-agent.js` 注入 `subagents`，提供 L1 官方 CLI 后端；`cordis.patch.yml` 同时声明 `provider-agents` 与 `tool-provider-agents-grok` 两行，均可独立启停，随包默认启用以便设置页显示。当前 profile 启用两行并停用旧独立插件两行。设置页新增 **Agent 提供商** 卡片：**添加 Agent 提供商** 展开内置目录，Grok Build 显示“已添加”、provider/tool id、权限模式，**测试 Grok Build** 通过 `/api/provider-agents-test` 启动真实最小回复；状态来自 `/api/provider-agents-status`，只报告 CLI 文件与登录文件是否存在，不读取令牌。这个界面证实 Agent Provider 与模型提供商分开配置，不向模型选择器增加条目。
- 验收：离线 Agent 契约 19/19、迁移/分类/装配/设置页接线与接口 14/14；本包后端直接真实调用 `grok.exe` 在 6089 ms 返回 `AGENT_PROVIDER_OK`（17 UTF-8 字节、`stopReason: completed`、无诊断）；在该运行时经 `grok_subagent` 的真实委派依次返回 `HUB_AGENT_RUNTIME_OK`、`HUB_AGENT_RUNTIME_OK_AFTER_MIGRATION`、版本更正后的 `HUB_AGENT_0_4_0_OK`、加入设置页后的 `HUB_AGENT_UI_READY`。原生模型路由负向探测被当前子代理模型白名单拒绝，未再向 Grok 端点发 HTTP 请求。
- 未交付：L2 上游 ACP、L3 Team 成员、工具明细/精确用量、续聊、恢复、跨模型验收不由本次真实文本试点升级。权限：官方 CLI 默认 `acceptEdits` 的工具由其自身规则执行，DSH 不能声称对其逐次审批。
