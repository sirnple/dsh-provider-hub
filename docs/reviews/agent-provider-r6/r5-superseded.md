# Agent Provider 子组件设计

状态：决策稿 r5。r3 的组件边界、单包、Team 权威与工具边界保留；r4 的自写复合 AgentFactory 是可行备选，但产品决策改为优先复用 MIT 许可的 `@zaimokuza/dsh-acp-adapter@0.3.0-rc.4.5`，不自写第二套驱动。该版本于 2026-12-21 发布在 npm `next` 标签，精确面向 DSH `0.3.0-rc.4`。实现进展见仓库代码与发布记录；设计不等同于全量功能验收。

**r5 落地范围。** 单包导出两个 Host 入口：模型根入口 `@sirnple/dsh-provider-hub` 对应 `provider-accounts`；`@sirnple/dsh-provider-hub/agent` 对应默认禁用的 `provider-agents` Cordis 行，直接重导出固定适配器。DSH 插件详情页的“包含的组件”按 bundle patch 的 Host 行生成，两个行由插件管理器分别开关，不再增加一份仅存在于设置页的重复开关。上游负责原生会话、工具桥、审批、Team 与恢复边界；我们负责组合入口和后续账号／订阅产品能力。回退：上游没有当前 DSH 的兼容发布时只停用 `provider-agents`，`provider-accounts` 保持运行。没有运行端到端模型回合、真实 Team 成员或真实工具审批前，不把上游文档描述标成我们已验证。

## 1. 产品决策

**D1. 模型提供商和 Agent Provider 是同一插件内的两个独立可启用组件。** 各自有配置、开关、服务注册和资源生命周期；关闭一个不停止另一个的运行、不丢其配置，也不互相注册路由。“分别开启”指产品内能力开关，不等于分别发布两个 npm 包。

**D2. 首版保留一个 npm 包 `@sirnple/dsh-provider-hub`，根入口是始终启用的薄壳与客户端。** 壳只加载公共设置协议、启用状态和两个组件入口，不包含模型或 Agent 业务。两个 `enabled` 默认值分别为模型 `true`、Agent `false`；Agent 开启后才动态加载其 Host 模块、启动 MCP／进程，并在现有设置界面显示自有分区。关闭模型后其路由、设置操作和请求处理全部停用，壳仍保留以显示 Agent UI。模型关闭时壳占用常驻内存但业务内存为零，这一取舍换来单包安装、共享 UI 和一个版本号。DSH 当前不为子路径入口生成独立 client row，因此不能把子路径 `./agent` 声称为能独立启用的前端；Agent 仍作为同一个浏览器 bundle 内的懒加载分区，关闭时业务代码不执行。只有将来需要独立维护者、独立发布节奏或 Agent 前端体积显著拖累模型用户时，才拆成两个包根。

**D3. `dsh-provider-hub` 不再注册 Antigravity ACP 为 `LlmAdapter`。** 模型组件只处理模型：API Key、模型 OAuth、模型路由、模型额度与换号。当前 `plugin/antigravity.js` 和设置卡片属于原型，迁移时从模型组件删除其注册、路由和顶层 `antigravity` 配置。ACP Agent 的入口只走 DSH 的 Agent／子 Agent／Team，不进入模型选择器。

**D4. “原生 Agent 体验”按行为和状态验收，不以启动 `agy` 进程代替。** 外部 Agent 必须进入 DSH 的正式成员、消息、状态和任务模型。只有一次性外部子 Agent 时明确标为叶子能力。

**D5. Agent 账号、成员、运行实例不是一回事。**
- **Provider**：接入协议实现，如 `antigravity`。
- **Account**：官方产品的外部登录身份或订阅，如 `antigravity/default`；令牌归官方 CLI。
- **Member**：DSH 中的一个具名 Agent，如 `reviewer`；有独立工作目录、外部会话、收件箱和工具授权。
- **Execution**：成员当前正在执行的一轮任务，可取消并产生终态；成员空闲后保留身份，下一条消息创建新 execution。

**D6. Team 的权威状态属于 DSH。** 成员名单、角色、收件箱、任务依赖、所有权、CAS revision 和事件由 DSH Agent Team 保存。Agent 组件不复制 roster、任务板或消息数据库，不直接改 Team 存储。

**D7. 外部 Agent 有 ACP 和回环 MCP 两条通道。** ACP 是 DSH 控制外部 Agent 的通道；MCP 是外部 Agent 调用 DSH 受控能力的通道。只有工具集或只有 ACP 都不构成原生成员。

**D8. 不伪装中途 Steer。** 外部成员运行中收到的新消息标为 `delivery: 'next-turn'`，进入 DSH 收件箱，当前轮结束后送到外部 ACP。`send_message` 返回值和 Team 投影显示实际投递模式。只有厂商经实测声明并在 ACP 实现运行中注入时才可标为 `steer`。保留消息、不丢队列，不声称当前步骤已看见。

**D9. 原生 Team 默认只用 DSH 控制的工具，且关闭自带工具是待实测硬门槛。** 本机 `agy acp --help` 未列出禁用内置文件／终端工具的开关。先验证 `--agent` 自定义代理、`--sandbox` 的实际限制和 ACP `session/new` 工具协商。不能证明内置工具被禁用或受控时，状态为 `self-tools: unmanaged`，默认阻止创建原生 Team 成员；用户显式 `allowUnmanagedSelfTools` 后才可启动，并显示第二条权限链。MCP 写文件和命令执行在持久幂等调用账本完成前不开放。

**D10. 首版一个 Antigravity 默认登录、一个可注册 Agent Provider。** 一个登录可建立多个成员，共享订阅额度，各有外部会话和工作目录。多 Google 登录、多 profile 并行和自动切换需要官方 CLI 支持独立状态隔离并实测成功后再增加。

## 2. 组件边界

| 关注点 | 模型提供商包 | Agent Provider 包 |
|---|---|---|
| 对外产物 | 模型描述、推理流、工具调用块 | 可管理的 Agent 成员及任务执行 |
| DSH 接口 | `ctx.llm` adapter 或 pi-ai route | 扩展后的可继续远程子 Agent、Team 成员 |
| 账号 | API Key、OAuth bundle、credential `ref` | 官方产品外部登录；不存 DSH credential store |
| 状态 | 模型可用、限流、余额 | 成员 provisioning/running/inactive/failed，审批、外部会话 |
| 工具 | 声明工具调用，由 DSH 执行 | 外部 Agent 发起，经授权桥回 DSH；自有工具另记权限链 |
| 用量 | 模型 Token 账本、模型额度、换号 | 成员／每轮观察；订阅额度只读，不参与换号 |
| 配置与路由 | `provider-accounts`；`/api/provider-accounts-*` | 独立 `provider-agents`；`/api/provider-agents-*` |
| 停用影响 | 模型调用停止 | 停止接新任务，清理进程；DSH 会话、Team 数据、模型路由保留 |

两个组件只共享构建工具、纯类型、薄壳状态和格式化函数，不共享服务实例、可写 store、HTTP route 或凭据规则。组件禁用时，其配置留在独立字段，重新启用仍可读取。

## 2.1 r4 修正：插件可以替换 AgentFactory，不必修改 DSH 源码

复核安装在 `@deepseek-ai/dsh-agent` 与 `@deepseek-ai/dsh-agent-loop` 的文档后，r3“外部成员必须等待宿主扩展”的结论过强。DSH 本身把 Agent 注册与驱动分开：

- `dsh-agent` 提供 `ctx.agents`、`Agent` 公共接口、写入 Inbox、后续消息、取消、等待空闲、Session 和事件。它自身不调用模型。
- `dsh-agent-loop` 只是通过 `ctx.agents.setFactory()` 注册的标准 `AgentFactory`。该 factory 创建标准 Agent，再驱动模型与工具循环。
- `AgentRegistry` 同一时刻只接受一个 factory，已有默认 factory 时再次注册会报错。因此插件不能简单再挂一个并列 factory，但 bundle 可以在组合层用自定义 factory 替换标准 `dsh-agent-loop` 行。
- `dsh-subagent`、Team、工具权限和 UI 消费的是 `ctx.agents` 返回的公共 `Agent` 接口。只要我们的 factory 将对象正确注册、实现状态、Inbox、取消、Session 事件与生命周期，它们进入原生 Team 时不需要改 Team 代码。

因此 r4 选择 **Agent 组件自带复合 Agent 驱动，用自定义 AgentFactory 替换默认 driver**，不在本轮要求修改 DSH 上游源码：

```text
DSH ctx.agents
  └─ Provider Hub 复合 AgentFactory
       ├─ 模型托管 preset → 标准 dsh-agent-loop 实现 → 正常 DSH 工具循环
       └─ Antigravity preset → AcpBackedAgent → 官方 agy acp
                                       ↕ 回环 MCP
                                  DSH Team/工具服务
```

- 标准本地 Agent 继续走原循环实现，不让开启 Agent 组件改变所有已有会话。
- ACP 成员实现 DSH `Agent` 的完整公共契约：Inbox 中 next-turn/next-step、`followup/steer/inject`、取消、空闲、Session 写入、`agent/*` 事件、投影和 Agent 作用域。不能只包一个 LlmAdapter 就当 Agent。
- Team 创建本地子 Agent 时选择一个预设或 AgentOptions 标记，复合 factory 据此返回标准 Agent 或 AcpBackedAgent。两者都由 `ctx.agents` 发布，Team 的 `caller: Agent` 判权和任务板规则自然成立。
- Team 工具注册在成员自己的 agent scope 中。AcpBackedAgent 的回环 MCP 把该 scope 的 Team 工具暴露给外部 Agent，调用时恢复该精确 Agent 作用域，不能借 Lead 权限。
- DSH 原生工具由该 Agent scope 的工具服务执行；外部 Agent 自带工具仍按 D9 单列，未验证禁用前默认不开原生 Team。
- Session 持久化保存规范化事件和外部 session 映射。DSH 的上下文压缩不作用于外部 Agent 自己持有的历史；恢复依赖 ACP session/load，失败进入明确 failed 状态。

这不是“只写一个 ACP 连接器”：主要工程量变成实现完整的 `AgentFactory`/`Agent` 契约、Inbox 与 Session 行为，并对标准 dsh-agent-loop 保持委托兼容。但这是插件/组合层实现，不需要把补丁提交到 DSH 仓库。r3 的“扩展现有宿主包”路线只在 DSH 官方希望同时保留多个独立 factory 时才有必要，不再作为本插件的前置条件。r3 §9 步骤 3、4 中“等待宿主扩展”的前置条件由本节取代；反例、工具幂等和真实登录验收要求继续保留。

## 3. 原生成员的宿主契约：跨包扩展，不是插件私有改造

`grill` 已核对当前运行安装的 DSH 包：实际是 `dsh-subagent`、`dsh-agent-team`、`dsh-tool-agent-team` 等新命名与契约。仓库 `asar/dsh` 提取副本可能是旧版本，版本结论以运行安装为准。

现状：
- `SubagentProvider.start()` 是外部一次性执行；声明 `continuable: true` 时由 DSH 服务自行创建本地 Agent，不调用 provider 的 `start()`。
- 外部 child 没有本地 Session，后续消息报 `NOT_CONTINUABLE`，名字和子节点遍历也不纳入可继续成员。
- 旧 `dsh-experimental-agent-team` 已列为 retired bundle；现行 Team 所有方法首参 `caller: Agent`，任务板以 `caller === root`、`caller.id` 判权。
- `dsh-subagent-acp` 不在当前安装；npm `0.0.1-rc.1` 与当前 DSH 兼容性未验证。

因此，“宿主加一个小接口，插件就获得原生 Team”不成立。目标契约如下，但它是跨多个宿主包的项目：

```ts
interface RemoteAgentProvider {
  readonly id: string
  probe(): Promise<ProviderObservation>
  open(member: RemoteMemberSpec): Promise<RemoteAgentSession>
}
interface RemoteAgentSession {
  readonly externalSessionId: string
  capabilities: { resume: boolean; followup: 'next-turn' | 'in-turn'; cancel: boolean; images: boolean }
  submit(input: MemberInput): Promise<AsyncIterable<NormalizedAgentEvent>>
  cancel(reason: string): Promise<void>
  dispose(): Promise<void>
}
```

宿主拥有：成员身份、收件箱、状态机、任务板、权限、持久事件、投影、UI。Provider 拥有：外部启动、登录观察、会话创建／恢复、取消、事件规范化、反向工具桥。

宿主最小变更面：
- `dsh-subagent`：注册远程可继续能力，让远程 run 进入 Activation、`SubagentRunInfo`、`subagent/start|end`、`subagentCatalog`、容量与取消；不伪装成本地 Agent。
- 子 Agent 控制：`send_message`、`interrupt_agent`、`list_agents`、wait 和发现解析远程成员，返回真实投递模式。
- `dsh-agent-team`、`dsh-tool-agent-team`：调用主体为 `Agent | RemoteTeamMember`，权限和 Task CAS 继续走原服务；roster 创建／恢复调用远程 provider。
- 工具与审批：DSH 工具调用和审批归属到远程成员／外部会话，审批结果返回同一任务。
- `dsh-client-ui-agent-team`、子会话和投影：显示远程成员、队列模式、错误和轨迹。
- 不先依赖未验证的 npm ACP 包；不兼容时由 Agent 组件实现远程 provider。

扩展未安装时，Agent 组件仅提供一个外部一次性子 Agent，并显示“原生团队需更新 DSH”；一次性叶子不得显示成 Team 成员。

## 4. 通信与工具

### 4.1 DSH → 外部：ACP

- 创建成员用 `session/new`，绑定 DSH member id、工作目录、工具授权和外部 session id。
- 一轮任务用 `session/prompt`，把文本、思考、工具状态、用量、终态规范化为成员事件。
- 收件箱消息标 `delivery: 'next-turn'`（首版）：运行中排队，空闲时以新 prompt 唤醒；已回收进程先 `session/load`。不并发向同一 ACP session 发第二个 prompt，不假设外部进程有可被宿主主动推送的 inbox。
- `interrupt_agent` 只发 `session/cancel` 取消当前 execution，保留队列和任务所有权，不撤销已提交任务、已接受消息或已执行工具；取消后回 inactive，可由队列唤醒。
- 重启恢复只在供应商声明且 `session/load` 真实成功后恢复同一成员；失败进入 failed，不静默新建会话续用旧身份。
- 退出不自动删除 roster；替换成员由 DSH Team 规则决定。

### 4.2 外部 → DSH：受限回环 MCP

每个运行实例使用随机、仅内存的 MCP 令牌。MCP 服务仅监听 `127.0.0.1`，校验令牌、成员／团队映射和工具白名单；发送者身份取令牌，不信任参数自报。

第一批能力：
- 自己身份、Team roster 只读；
- `team_task_*` 查询、领取、更新、完成、释放、重开、依赖校验；
- `send_message` 向同 Team 成员／Lead 发送；
- wait 查询成员、消息、任务变化；
- 经授权的工作区工具，经 DSH 沙箱和审批执行。

不提供 `spawn_teammate`、成员管理、跨团队、插件或 Host 管理工具；不能自报 Lead。Team 宿主必须接受已认证远程主体并调用同一领域方法，不能用插件管理员权限绕过 `caller` 校验。

**幂等边界。** ACP/MCP 不提供跨重连 exactly-once。持久调用账本键为 `(memberId, externalSessionId, stableToolCallId)`，状态 `received → approved → executing → committed | failed`，结果和审批决定一起保存：
- 尚未执行的 `received/approved` 可恢复；`executing` 时重启进入 `indeterminate`，返回冲突，禁止自动重跑，由用户核对。
- `committed` 重放返回原结果；只读或显式幂等工具可安全重试。
- `send_message`、任务操作携带稳定调用／消息 id 并由服务去重；CAS 只防旧版本覆盖，不能单独防重复发消息。
- 外部协议没有跨重连稳定 id，或账本未实现时，MCP 只开放只读和天然幂等操作；写文件、命令执行后续再做。

## 5. 状态、持久化与权限

DSH 可见状态：`provisioning`（预留名字，正在启动／恢复并校验能力）、`running`（当前 prompt／队列驱动中）、`inactive`（已加载或可恢复，当前不执行，不等于任务完成）、`failed`（初始化、恢复或执行不可重试，保留阶段）、`closed`（明确停止／删除）。不在插件中保存第二份 Team roster。

Agent 组件只持久化重建连接的非秘密映射：DSH member/session id、provider id、external session id、工作目录标识、最后观察、schema 版本。令牌与 OAuth bundle 不进入该文件；MCP 令牌只驻内存，重启重签。配置放独立 namespace，包含二进制路径、启动超时、空闲进程保留、工具授权模板、并发上限及 `allowUnmanagedSelfTools: false`。原型 `provider-accounts.antigravity` 不迁移。

工具权限分两类：
1. **DSH 工具**经 MCP，受工作区、沙箱、超时、审批约束；首版默认仅此类且只读。
2. **自有工具**由官方程序执行，事件仅供记录。未能关闭／限制时固定标 `self-tools: unmanaged`，默认禁止创建 Team 成员；显式允许后仍不把执行计入 DSH 审批。`--agent`、`--sandbox`、ACP 协商通过验证后才可标 managed。

额度：`agy usage --json` 等仅展示在 Agent 组件卡片，标来源、时间、未知状态；不参与模型换号。每成员 Token／耗时仅用协议报告值，不估算。

## 6. 独立启停矩阵

| 模型组件 | Agent 组件 | 行为 |
|---|---|---|
| 开 | 关 | 模型、账号、额度、换号正常；不加载 Agent Host/client，无子进程、MCP、Agent 设置 |
| 关 | 开 | Agent 使用官方订阅和自己声明的 DSH 工具授权；DSH 模型按其自身配置；不注册模型路由 |
| 开 | 开 | 独立配置、路由、状态、资源；Agent 模型目录不进入模型选择器 |
| 关 | 关 | 仅薄壳注册；持久 Team／会话和配置保留供重新启用 |

停用 Agent 组件时停止接新委派，取消或等待当前外部轮次到可清理点，关闭 MCP 监听并保存可恢复映射；不删除 DSH 的 Team 任务和消息。无法恢复的成员重新启用后显示 failed 与阶段。停用模型组件时注销模型路由并由 DSH 调用层停止新请求，保留其账号与路由配置；重新启用恢复。切换经插件自有设置 API 写入独立配置，热卸载按上述顺序等待在途资源，不能仅隐藏 UI。

## 7. 分阶段交付与验收

1. **单包内组件化。** 根入口保留薄壳与客户端，加载独立模型组件配置；Agent 业务经动态入口只在启用后加载。验证开关热切换：关闭 Agent 时模型及用量正常、无 Agent 进程／MCP／路由，设置不出现 Agent 业务区；关闭模型时模型路由与请求处理注销，Agent 设置、成员鉴权和 Team 仍可用；两个都关时仅壳存在。Agent 模块任何路径都不调用 `ctx.llm.registerAdapter`。
2. **一次性外部子 Agent。** 先验证 `dsh-subagent-acp@0.0.1-rc.1` 与当前 DSH 兼容性；不兼容则由 Agent 组件直接实现外部 provider。验收标准委派、通知、取消、并发、事件、用量；UI 明确“仅一次性”。此步不依赖 Team 宿主扩展。
3. **联合里程碑：宿主远程成员扩展 + Agent 组件可继续运行时。** 不先由插件私自实现第二套队列存储。宿主完成注册表、Activation、主体、投影、工具审批；Agent 组件完成进程／会话映射、队列、多轮 prompt、cancel、空闲回收和 session/load。宿主扩展未合入时只保留第 2 步。
4. **Team 原生接入。** 成员进入 roster、收件箱、Task CAS、wait、interrupt 和 UI。验收本地＋Antigravity 两成员：Lead 建任务、两者领取并 CAS 更新、互发消息显示真实投递模式、Lead 中断外部当前轮且任务所有权保留、重启 DSH 后恢复继续原任务。
5. **工具边界与恢复反例。** 实测自带工具能否禁用；持久账本前不开放写／执行。验证外部 session 失效、令牌重放、伪造 Lead、重复消息、取消失败、进程泄漏、审批后断开进入 `indeterminate` 且不重复执行有副作用操作。

步骤 1、2 和模型组件可独立交付；步骤 3、4 是宿主与插件联合项目，不宣称仅改插件完成。前一阶段不等待后面的宿主扩展。

## 8. 非目标

- Agent 组件不注册模型、不进模型选择器、不参与模型换号或 DSH 上下文压缩。
- 不建立第二套 Team roster、任务板、消息库、计划执行器或审批 UI；不复制 Orca、T3 的编排产品功能。
- 不把远程会话伪装为本地 Agent 来借权限；不绕过 Team `caller` 检查。
- 不发明 Antigravity 多账号并发池，不导入官方令牌。
- 不把未受控的自有工具宣称为 DSH 审批，不把无法关闭内置工具的模式设为默认。
- 不保证 exactly-once 副作用；只做持久调用账本与明确 indeterminate。
- 在宿主扩展和真实联合验收前，不宣告原生 Team 体验完成。
