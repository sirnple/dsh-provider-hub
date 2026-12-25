# Agent Provider r6 交叉复核 r2 — Grok

状态：第二轮。只读。没有改源码或 profile，没有安装或调用模型，没有复跑请求。依据是 `lead-r1.md`、`lead-cross-review-r1.md`、`grok-r1.md`、`brief.md`，以及本包 `plugin/` 与已安装的 `@zaimokuza/dsh-acp-adapter@0.3.0-rc.4.5`（路径：`Documents/Codex/2026-12-21/deepseekharness/work/plugin-restore/packages/@sirnple/dsh-provider-hub/node_modules/@zaimokuza/dsh-acp-adapter`）。源码存在仍不是端到端验收。

证据标签沿用 r1：〔源码〕〔简报实测〕〔文档声称〕〔推断〕。本轮没有新的〔简报实测〕。

## 0. 修订后的总立场

r1 里“重导出即 Agent 组件”“403 进 `AUTH`”“通用 429 叫 `QUOTA`”“`policy.json` 能硬拒绝上游”“出现在模型选择器就不是原生成员”全部撤回。

修订后的可执行边界：

- P0 只做诚实化：删重导出和硬依赖；本包不再注册 `antigravity-acp`；`grok-build` 退出默认注册和主推模型卡，代码留在实验路径并修正分类；不写 `policy.json`；不建目录、不探测、不 spawn、不打开 sidecar。
- 本包能拒绝的只有自己的注册、自己的入口和自己仍启用的适配器分类。独立上游与 `dsh-grok-subagent` 只能观察或不背书。
- L2 是受管 ACP 会话路由，可以当 DSH Agent 的执行后端。L3 是该后端已被本机样本证明为 DSH 正式成员。二者不是互斥协议。L3 现在是未验证候选，不交付，也不写成架构上不可能。
- 双方还没有完全一致。差在 `gemini-oauth` 是否跟 `grok-build` 一起退出默认注册。见第 6 节。

## 1. 对 X1–X7 的逐条答复

### X1. 本包写 `policy.json` 不能禁止独立上游发首条消息、开后台或开写工具 — 同意

这是 r1 的过度承诺，撤回。

同意不重导出、不控制上游 `apply()` 之后，本包的 JSON 没有执行点：

- 上游自己的 `apply()` 只做版本日志和装载。`lib/host/composition/index.js` 的 `apply` 先调用 `warnOnHostVersionMismatch(ctx)`，然后 `installInstalledProfileRegistry`。版本不符时 `host-version.js` 只 `logger.error`，函数返回后装载继续。这段代码不读本包任何文件。〔源码〕
- 装载会 `ctx.llm.registerAdapter([acp-<id>], AcpProfileAdapter)`（`installed-profile-registry.js` 中 `acpRouteId(id)` 与 `registrations.set`）。用户在上游自己的模型菜单里发送，走的是这条注册。〔源码〕
- 本包 `plugin/package.json` 的 `exports` 只有自己的 `./client`；`dsh.client.inject` 没有上游 client。`plugin/agent-entry.js` 今天只重导出 `apply/Config/inject/name`。删掉重导出之后，本包连这一个调用点也没有。〔源码〕
- `cordis.patch.yml` 的 `provider-agents` 行只决定是否加载本包的 `./agent`。它管不到用户另行安装的同名上游插件。〔源码〕
- 上游写工具相关默认是开的：`config.js` 里 `createAgentSessionTool` 与 `handoffHistoryTool` 都是 `z.boolean().default(true)`。本包不写 `dsh-acp-adapter` 设置段。〔源码〕
- r1 自己写过“不能在不 fork 的情况下替上游改默认”，又写“第一次发送前的确认写入 `policy.json`”。两句不能同时当安全闸。

`riskAck` 会制造“已经确认所以安全”的假保证。P0 不创建 `policy.json`。将来只有本包自己的发送、续聊或后台按钮，才允许在那个处理函数里拒绝并记录确认。

r1 里需要改写的句子：

| 位置 | 原句的问题 | 改成 |
|---|---|---|
| §2.2、§2.6、§3 `HubPolicy.riskAck` | 把策略文件写成禁止项和风险确认的权威 | 删除该文件。P0 不新增状态文件 |
| §2.4“缺了就禁止”、L2 首次发送确认、禁止后台 | 闸不在本包进程里 | 只禁止本包自己的按钮和注册。上游行为标“不背书” |
| §2.4、§5、§7 `VERSION_SKEW`“本入口已阻止” | 删重导出后没有由我们启动的入口 | “本包不推荐、不代为启用”。阻止加载要走 DSH 插件管理 |
| §2.5“本包产品闸上写工具保持关闭” | 上游默认 `true`，本包写不进去 | 删除这句承诺 |
| §4“风险确认必须发生在第一次发送之前” | 发送动作在上游 UI | 本包不承诺拦住已经或即将由上游发出的请求 |
| §6“禁止是产品闸”、第一次发送确认 | 对上游是旁路文案 | 矩阵里上游列只写“未验证 / 不背书” |
| §7 `NOT_CAPABLE`“后端同时拒绝” | 我们没有那个后端 | 仅当请求进入本包自己的处理函数 |
| §8 P2“恢复 API 被拒绝”“入口没有 spawn” | spawn 和恢复 API 都属于上游 | P2 不作为本包的拒绝器排期。没有自己的 API 就不写拒绝测试 |
| §10 问题 8“本包入口硬拒绝” | 与“不调用 `apply()`”重复，且拦不住外部加载 | 见 X6，改为不背书 |

本包仍然真实拥有的拒绝：

1. `plugin/index.js` 不再 `registerAdapter([ANTIGRAVITY_PROVIDER])`，不再为它 spawn。
2. `grok-build` 不再作为默认模型注册（X2）。实验开关未打开时，这条路由不出现。
3. `provider-agents` 不再导入或调用上游 `apply()`，不 `registerAdapter`，不创建 sidecar。落地时删掉 `cordis.patch.yml` 的 `provider-agents` 行和 `package.json` 的 `./agent` 导出，并移出 `@zaimokuza/dsh-acp-adapter` 与只服务该路由的 `dsh-agy-native` 依赖。不留一个以后可能再调用上游的空入口。
4. 仍被本包注册的适配器，其故障码按第 4 节分类，并且只有表中标明的码进入 `DEFAULT_FAILOVER.codes`。

### X2. `grok-build` 退出默认模型路线 — 部分同意

最终立场：退出默认注册、默认模型卡和自动换号。分类修正留给显式实验路径。这符合简报里的完整 DSH 请求 403，不符合“只改错误码就继续当普通可用模型”。

同意所依据的事实：

- 〔简报实测〕同一令牌的无工具 `ping` 得到 `pong`。完整 DSH 会话带系统提示和工具定义时，HTTP 403，体为 `{"code":"permission-denied","error":"I'm sorry, I can't help with that request."}`，没有正文。额度探针正常，不能抵消这次拒绝。
- 〔源码〕`probeGrok`（`grok.js` 约 626–634 行）只发一句 `ping`，不带 `tools`，不带 system。`grokStream`（约 437–449 行）会把 `options.system` 和 `options.tools` 放进 `/responses`。DSH 主循环走的是后者。
- 〔源码〕`index.js` 约 1763–1774 行在插件挂载时无条件 `registerAdapter(['grok-build'])`。`client.js` 把 `grok-build` 与 API Key 预设并列。用户会把它当成能进主对话的模型。
- 只把 403 改出 `AUTH` 能停止误报登录和误换号。它不会产生主对话正文。r1 §1、§6、§8 把“留下路由 + 改分类”写成对用户可用的模型决定，这个承诺过度。

没有可以恢复默认路由的现行条件。要回到默认模型卡，需要一次新的、带 DSH 默认系统提示和工具定义的完整主回复样本。本次评审没有这样的样本，也不计划为了找绕过来发请求。

仍保护实验实现的测试，不依赖默认注册：

- 用简报里的 403 体做分类夹具：结果是 `UPSTREAM_REFUSAL`，不在 failover 码集合里。
- 401、缺 token、刷新失败仍是 `AUTH`。
- 无额度证据的 429 仍是 `RATE_LIMIT`，不是 `QUOTA`。见 X4。r1 §8 把 429 夹具写成 `QUOTA`，那会新打开换号，删掉这条夹具。
- `probeGrok` 的 `auth` / `models` / `inference` 阶段继续分开。探针成功不能把实验路由标成主对话可用。
- 默认 `apply` 装载夹具：`grok-build` 不在 `registerAdapter` 的列表里。实验路径的单测直接调用 `grok.js` 的纯函数，不要求 Host 注册。

反对 X2 里的一句事实，不改变上面的产品结论：

“DSH 主请求与最小子代理均返回 403”把两条路线并成了一句。〔简报实测〕独立 `dsh-grok-subagent` 的最小任务返回 `OK`。那是官方 `grok.exe`，不读 `GROK_BUILD_OAUTH`。没有简报记录说 HTTP 路线上的“最小子代理”也 403。完整主请求 403 已经足够让 `grok-build` 退出默认。

官方 `XAI_API_KEY` 只是 `client.js` 里的一个 pi-ai 预设名。简报没有它的完整回合。可以把它写成“若要普通 API Key 路线，走这个预设，并另做真实验收”。不能写成当前已经可用的 Grok 替代。自存 `GROK_BUILD_OAUTH` 与 `~/.grok/auth.json` 继续分开，两处登录状态互不代表。

### X3. 原生成员判据第 7 条被 native tree 推翻 — 部分同意

最终立场：删除 r1 第 7 条“不出现在模型选择器”。它不能当非成员的充分判据。下面的合并定义替换 r1 §2.1 的七条和 lead-r1 的 A2 定义。L3 仍是未验证，不是不支持，也不是已交付。

同意的源码事实：

- `management.js` 第 4 行写明 ACP 控件补充原生树，不拥有第二份 Team roster。〔源码〕
- `readInteraction` 读 `ctx.get('agents')` 和 `ctx.get('agentTeams')`。成员候选来自原生 continuable 子节点：`localMember` 要求 `row.kind === 'child'` 且 `row.mode === 'continuable'`。〔源码〕
- 执行后端就是该成员当前的模型路由。`resolveMember` / `members` 取 `child.model.current().provider`，再要求 `owns(provider)`。`installed-profile-registry.js` 把这个 provider 注册成 `acp-<id>`。〔源码〕
- 返回结构把身份拆开：`sessionId` 是原生节点 id，`profileId` 是 `provider.slice(4)`。成员 id 不是路由 id。〔源码〕
- 因此“出现在模型选择器”描述的是路由，不是成员。r1 第 7 条把这两件事写成互斥，这条判据不成立。r1“会话代理不是原生成员，它活在模型菜单里”作为全称判断也不成立。

保留的限制，所以不把 X3 写成“上游已经是 L3”：

- 这段代码是观察和补充，不是创建 roster。原生树里没有对应的 continuable 子节点时，`members()` 返回空列表或抛 `ACP_TEAM_MEMBER_REQUIRED`。〔源码〕
- `catalog-publication.js` 另有一条 `subagent/catalog`、`mode: 'one-shot'` 的发布路径。那不是 Team 成员验收。〔源码〕
- 本机没有成员、任务、消息、caller 样本。〔简报实测〕只到 sidecar 文件。状态是未验证。
- r5 D3 改成仓库范围的句子：本仓库 `provider-accounts` 不注册 Antigravity 模型路由。它不是生态禁令。r5 §2.1 的复合工厂仍然不是当前实现。

对“正交”的注记：能力闸是分开的，数据不是两个互不相干的产品。成员行的 `model.provider` 可以就是 `acp-*`。选择器里有这条路由，既不证明成员存在，也不证明成员不存在。

合并后的原生成员定义：DSH 正式存储中的主体，其推理后端可以是一条 ACP 模型路由。七条同时有本机样本才出现创建入口，缺一条就保持“L3 未验证”，不提供该按钮。

1. 正式 roster 或 `agents` 里有 DSH 成员 id，该 id 不是 `acp-*`。
2. 该节点是原生 `child` 且 `continuable`。下一轮沿同一外部会话送达，不返回 `NOT_CONTINUABLE`。
3. 取消有两段记录：已请求取消，以及当前执行已停止。停止后任务所有权和收件箱还在。
4. 写文件和执行命令要么由 DSH 审批并留下审计，要么标 `self-tools: unmanaged`。后者不能算已验收成员。
5. 重启后只有外部 `session/load` 成功才恢复同一成员。失败保留原 id，状态为失败，不另开 id 顶替。
6. 用量只显示协议报告值或“未知”。数字 0 只在协议明确给出 0 时出现。
7. 成员、任务、消息和 caller 主体能在 DSH 正式存储里定位。适配器不另写一份 roster。恢复失败仍使用原 id。这一条替换 r1 的“不进模型选择器”。

L0–L3 命名保留。L2 改称“受管 ACP 会话路由”：它是执行后端。L3 是该后端已通过上面七条的正式成员资格。没有样本时文档写“未验证的候选”，不写“不支持”，不写“已交付”。

INV-1 改为：本包模型组件不注册 Antigravity。上游独立注册的 `acp-*` 是上游的会话路由。模型菜单中的普通模型和 Agent 后端路由要分开标签、账号和故障，不混账本。不再使用“进了模型菜单就绝对不是 Agent”。

### X4. 429 与 403 的最终分类 — 同意拆开，线码绑定现有换号契约

r1 把 `HTTP 429`、`RESOURCE_EXHAUSTED` 和“探针耗尽”合成一行 `QUOTA`，撤回。简报已经给出反例，不需要 lead 引用的周 97.3% / 五小时 95.97% 这两个数字：额度读取成功，同账号 CLI 最小文本 `OK`，完整 DSH 主请求仍是 429 `RESOURCE_EXHAUSTED` 且无正文。〔简报实测〕那两个百分比不在 `brief.md` 第 2 节，本轮不采用。

现有换号契约：〔源码〕

- `DEFAULT_FAILOVER.codes` 与 schema 默认值是 `QUOTA`、`AUTH`、`INVALID_CREDENTIAL`、`MISSING_CREDENTIAL`（`index.js` 106–109、172 行）。
- 同段注释写明 `RATE_LIMIT` 故意不在集合里：重试中间件会退避，换号会在瞬时限制上烧账号。
- `failoverStream` 仅在尚未输出内容、且终态 `failure.code` 命中该集合时换号并重发（约 1614–1620 行）。
- `grok.js` 468 行今天把 401 和全部 403 都写成 `AUTH`，把 429 写成 `RATE_LIMIT`。所以今天的 429 不会换号；今天的 403 会进入换号候选。r1 把 429 改名成 `QUOTA` 会新打开换号，这个修法是错的。
- `QUOTA_FAILURE_CODES` 含 `QUOTA`、`RATE_LIMIT`、`RATE_LIMITED`（约 1105 行）。健康额度探针可以清掉这些标记。泛化 429 若记成 `QUOTA`，一次仍有余量的探针会把它清成“已恢复”。

`permission-denied` 加 “I'm sorry…” 能证明不是明确凭据错误。它不能证明内容政策、账号权限或请求形态里的哪一种。r1 的 `CONTENT_POLICY` 归因过细，撤回。不向用户或 failover 发出 `CONTENT_FILTER`。

最终分类表。只有“换号”列为是的码可以留在 `DEFAULT_FAILOVER.codes`。

| 产品类 | 线码 | 判定 | 用户看到 | 换号 | 标账号失效或退登 |
|---|---|---|---|---|---|
| 未安装 | `INSTALL` | 可执行文件不存在 | 未安装 | 否 | 否 |
| 需要登录 | `AUTH` | HTTP 401；本机明确未登录；缺 token；刷新失败 | 需要登录 | 是 | 可提示重新登录，不回显令牌 |
| 凭据被拒 | `AUTH` | 403 或错误体明确写令牌无效、过期或缺 scope | 凭据被拒绝 | 是 | 不把无凭据证据的 403 算进来 |
| 上游拒绝 | `UPSTREAM_REFUSAL` | HTTP 403，且体为 `permission-denied` 或同等“拒绝完成这次请求”的机器码，正文没有凭据证据。包含简报中的 Grok 体 | 上游拒绝了这次请求，原因未细分 | 否 | 否。登录和额度保持原观察值 |
| 授权不明 | `UPSTREAM_AUTHZ_UNKNOWN` | 403 空体，或正文不足以区分账号权限与请求拒绝 | 上游没有说明拒绝原因 | 否 | 否 |
| 限流或容量 | `RATE_LIMIT` | HTTP 429；过载；没有结构化剩余额度的 `RESOURCE_EXHAUSTED` | 临时限流或服务容量未知。有 `Retry-After` 才显示可重试时间 | 否 | 否。不标账号耗尽 |
| 额度耗尽 | `QUOTA` | 厂商结构化字段或额度探针明确剩余为 0 / 耗尽 | 额度耗尽。有重置时间才显示 | 是 | 不标未登录 |
| 只有目录 | `CATALOG_ONLY` | 目录、握手或探针成功，该路径没有正文 | 只确认了目录或连接 | 否 | 否 |
| 传输 | `TRANSPORT` | DNS、连接失败、超时且没有上游错误体 | 网络或超时 | 否 | 否 |
| 协议 | `PROTOCOL` | ACP 握手或 JSON-RPC 无法解析 | 协议不兼容 | 否 | 否 |
| 版本不一致 | `VERSION_SKEW` | 运行中的 DSH 与上游 `engines.dsh` 不全等 | 不推荐这个组合 | 否 | 否。不写“已阻止” |
| 结果不明 | `INDETERMINATE` | 审批后断开、取消结果不明、退出码 0 但 diagnostic 含未执行的权限要求 | 先核对工作区 | 否 | 否。不自动重放有副作用的调用 |

补充规则：

- 不把上游原始 `code` 直接 `toUpperCase()` 后当作线码。`grok.js` 在 `response.failed` 分支现在会这样做。实验路径要先经上表，避免上游随便一个 `auth` 字符串进入换号。
- 探针阶段的 403 与主请求同一套表。推理阶段的 `UPSTREAM_REFUSAL` 不得显示成未登录。
- Antigravity 原型路由撤除后，本包不再用 `probeAntigravity` 的“模型数 > 0 即 signedIn”表示模型健康。
- `gemini.js` 的 `failureForStatus` 同样把全部 403 写成 `AUTH`、429 写成 `RATE_LIMIT`。本次不把它的产品去留算进已同意项；真改到该文件时使用同一张表。

### X5. 观察范围收敛 — 同意

P0 是诚实化，不是目录产品。同意 lead 把自己 r1 的“准入按钮”降成“没有目录”。

- P0 从 `cordis.patch.yml` 删除 `provider-agents` 行，并从 `package.json` 删除 `./agent` 导出。不保留 no-op 入口。启用一个空文件仍然是一个以后会被加回 `apply()` 的隐式入口。
- 不新增 HTTP 路由，不写 `policy.json`，不做 TTL 缓存。
- P1 若以后做只读证据面板，必须按需、只读、不改账号、不发推理、不控制上游。官方探针拿不到的字段显示未知。那不是本轮承诺。
- r1 §8 的 P1“状态卡指导安装上游”和 P2“按握手字段关按钮”都依赖一个本包并不拥有的闸。从实施承诺里拿掉。上游整包仍由用户自己安装，验收记录仍然分开，但不由本包发绿色徽章。

### X6. 版本针只约束本包声明 — 同意

`engines.dsh` 与运行中的 DSH 不全等时，本包不推荐、不代为启用、不把该组合写进兼容说明。用户独立启用上游时，加载结果由 DSH 和上游负责。

不同意的 r1 措辞是“硬拒绝，不启动我们能控制的入口”。控制点在删除重导出之后已经不存在。`warnOnHostVersionMismatch` 不会中止 `apply()`。〔源码〕需要系统级停用时，使用 DSH 的插件管理禁用上游那一行，而不是旁路文案。

### X7. 旧 Antigravity 原型与个人 OAuth — 部分同意

同意：P0 删除 `plugin/index.js` 对 `ANTIGRAVITY_PROVIDER` 的注册和适配器启动。配置旧键可以留下以免校验失败，但不再 spawn、不再当模型健康。两次完整请求无正文，同账号 CLI 最小文本成功，足够撤掉这条默认路由。〔简报实测〕〔源码：约 1797–1823 行〕保留测试夹具可以，默认不注册。

同意：`grok-build` 的处理按 X2，不画成与 API Key 同级的有效主路径。

反对：把 `gemini-oauth` 在同一刀里退出默认注册。简报第 2 节没有“个人 OAuth 被 Google 拒绝”的记录，也没有 Gemini 完整 DSH 回合的成功或失败样本。`gemini.js` 与 `chatgpt` 一样，在 `index.js` 约 1776–1794 行无条件注册。只用一句未收入简报的本机历史下线 Gemini，同时不动 ChatGPT，标准不稳定。探针成功继续不等于完整推理可用；这句约束对两者都成立，但不等于现在就注销。

## 2. 对 lead 交叉复核第 3 节问题 1–8 的逐条答复

1. **Loader 不挂上游 client。同意。** 本包清单没有合并上游 `./client`。即使将来某个 Loader 会合并依赖的 client，双插件名、双 sidecar 和设置命名空间仍然冲突。不恢复重导出。
2. **没有完整回合、审批或成员记录。同意。** P0 不写 Agent 可用。L3 不交付。与 X3 合在一起的说法是“未验证的候选”，不是“已交付”。
3. **D3 需要重写。同意。** `acp-*` 标为上游的受管会话路由。本包不注册 Antigravity。“进模型选择器”不是非成员的充分条件。
4. **不依赖用户避免双装。同意。** 删除重导出和硬依赖。不改上游 `name`。两份外部插件由插件管理器处理。r1 的双 Host 抢名仍是〔推断〕，删除重导出之后不需要先做双装实验才成立。
5. **429 足够撤本仓库原型主路由。同意。** 不足够宣称上游独立 ACP 路线已被同一 429 证伪。上游路线保持未测。
6. **403 映射 `AUTH` 不可接受。同意。** 线码和默认路由按 X2、X4，不再使用 `CONTENT_POLICY` 作为对外分类。
7. **不并入 `dsh-grok-subagent`。同意。** 保持独立插件、独立登录态、L1，当前证据只有无工具短文本 `OK`。退出码 0 且 diagnostic 含 `permission required` 记为 `INDETERMINATE`，本包不包装这条路径，因此也不会吞掉 diagnostic。P0 不做“发现该插件就显示警告”的卡片；那不是安全闸。
8. **不把版本错位标成兼容。同意。** 观察信息若存在，只写 `VERSION_SKEW` 和不推荐。不写“本入口已阻止”。

## 3. lead-r1 中仍应删掉或降级的说法

交叉复核已经自己修正了 INV-1、A0–A2 编号、重导出和“目录当权限开关”。下面这些若原样进入终稿，仍然是错误或过度设计。

1. **P0 同时退役 `gemini-oauth`。** 见 X7。这是当前唯一会改变默认产品面、又没有简报样本的条款。
2. **§4.3 把本仓库 Antigravity 429 写成上游 A1“blocked-by-upstream”。** 简报的 429 属于 `dsh-bundle-antigravity-acp` 这条本包原型。上游整包的完整回合没有测过。交叉复核问题 5 已经收窄，终稿不要留 r1 那句。
3. **§4.1“401/403 通常可以按厂商错误体判断”。** 与本次 403 的结论相反。403 只有在正文明确是凭据问题时才进入 `AUTH`。
4. **§3.1 的主机探针、§8 P1 的目录、14 个分项能力对象、Steer 的 `next-turn` UI、`ADAPTER_INCOMPATIBLE` 的“停止准入”。** 在没有本包执行点时都是过度设计。P0 不建这些类型和按钮。分项能力表可以留到真有样本再填，不作为首版数据模型。
5. **§6 的词表与本 r2 第 4 节冲突的地方以第 4 节为准。** lead-r1 的 `RATE_LIMIT` / `QUOTA_EXHAUSTED` / `UPSTREAM_REFUSAL` 方向保留；“停止准入”不保留。
6. **§9.1 把删重导出之后的产品价值主要放在“目录与准入”。** P0 的价值是停止错误注册和错误分类。目录不是这个切片的交付物。
7. **ChatGPT OAuth 被静默排除在同一原则之外。** 不要求本轮下线它。终稿不要写成“个人订阅 OAuth 一律退役”，除非把有样本和没样本的路由分开列。

没有把 lead-r1 的这些部分判错：四个角色要分开；不读不写上游 sidecar；不把叶子并入模型账本；`dsh-grok-subagent` 保持独立；登录、目录、额度、CLI 文本不能升级成完整回合；凭证不复制进另一条 CLI。

## 4. 若要写成共同骨架，已经可以共用的句子

- P0 不宣称 Agent 运行完成。撤 Antigravity 原型注册、撤重导出和硬依赖。`grok-build` 退出默认注册。通用 403 不进 `AUTH`。通用 429 保持 `RATE_LIMIT`，不改叫 `QUOTA`。
- 本包不拥有第三方 ACP 运行时，不建假 gate，不复制 sidecar、Team、任务或消息。
- L1 叶子是独立的 `dsh-grok-subagent`，当前只有无工具短文本 `OK`。L2 会话路由由上游完整 peer 提供，待它自己的真机回合。L3 因 `management.js` 接入原生树而是未验证候选。
- 真实回合、工具审批、取消、恢复、Team 各要独立证据。README 不升级状态。

## 5. 仍分歧的最小选项

只有一项会改变 P0 的默认注册表。

**`gemini-oauth`（以及是否连带 `chatgpt`）要不要在 P0 停止默认 `registerAdapter`。**

- 选项 A，我的立场：P0 只撤有简报负样本的路由，即 `antigravity-acp` 和 `grok-build`。`gemini-oauth` 与 `chatgpt` 保持今天的注册。文档不把它们的探针成功写成完整回合已验证。
- 选项 B，lead-r1 / X7 的立场：`gemini-oauth` 一并退出默认模型卡，旧码留作测试。要选 B，需要把那次 Google 拒绝写进可引用的实测记录，并说明为什么同类的 `chatgpt` 不在同一刀里。本轮材料里没有这份记录。

X2 里“最小子代理也 403”是事实纠错，不是第二个产品选项。合并定义、分类表、不写 `policy.json`、不硬拒绝上游，都不再单列选项。

## 6. 是否已经达成一致

没有。

X1、X3 的判据删除与定义合并、X4、X5、X6，以及 X2 的产品结论，我接受。这些可以写进下一稿骨架。X7 的 Gemini 半句和 lead-r1 P0 里对应的那一刀，我反对。在选项 A 或 B 被明确选定之前，不能写双方已经一致，也没有 ready for final consensus。
