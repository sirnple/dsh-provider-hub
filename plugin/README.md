# dsh-provider-hub · 提供商

给 DeepSeek Harness（DSH）用户用的 **模型提供商 + Agent 提供商** 统一管理插件，内置 12 家非 Claude 官方 Agent 提供商并支持接入自定义 Agent（ACP）。

本插件围绕两个核心能力设计：

1. **统一用量与配额展示**：把你所有的模型提供商与 Agent 提供商账号集中到一处，在 DSH 内置会话侧栏即可按 **今日 / 7 天 / 总计** 三个统计窗口查看每个账号的配额进度条、余额、重置倒计时与真实总 Token / 请求统计，悬停展开完整详情卡片（含未缓存输入、缓存读取/写入与按模型明细），同时支持多账号登录与重复账号检测、切换活动账号、新会话持久化轮询负载均衡、额度耗尽自动换号、账号使用中删除两层保护（HTTP 409 `ACCOUNT_IN_USE` 与默认/末账号确认），以及按提供商百分比配置自动压缩阈值。
2. **让不支持反代的官方 Agent 接入 DSH**：不少订阅制 AI 工具只面向官方 CLI 开放，且上游禁止第三方反向代理或提取转发令牌。本插件将 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` 声明为必需 npm 依赖并由 Provider Hub 的 bundle patch 自动加载，直接调用官方 CLI 的原生协议将它们作为 **Agent 提供商** 接入 DSH 主会话——**不用搭反代网关，也不提取明文令牌**，在 DSH 里就能直接使用。当前支持 **12 家非 Claude 官方 Agent**：独立适配的 **Antigravity**（官方 CLI `agy`，内部 provider ID `google-ai-plan`）与 **Grok Build**，以及 **GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp、Factory Droid、JetBrains Junie、Muse Code** 10 家声明式外部官方 Agent。归属原则：能使用 API Key 或模型直连的走模型提供商（如 OpenCode Go、ChatGPT 订阅、Qwen Token Plan）；只有不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的才走 Agent 提供商。此外可在「＋ 添加提供商 → 自定义 Agent（ACP）」中接入任意支持 stdio ACP 的 CLI：仅启动命令必填，名称与路由自动派生，使用结构化环境变量编辑器，新建隔离账号默认采用 `home-full` 标准目录隔离。全部 12 家官方 Agent（含 Antigravity 官方 `agy` CLI 1.6.4）的官方客户端均可在设置页或账号弹窗安装到独立托管目录（共 12 家托管客户端）；本机已安装的官方 CLI 默认静默接管，可随时改用独立托管版；所有模型提供商统一使用可勾选、可搜索的 `ModelListEditor` 与「编辑」窗口。按 MITNC-1.0 许可（MIT + NO CLAUDE）与项目边界，**永久不适配 Claude Code（`claude` / `claude-acp`）**，自定义 Agent 的名称、启动命令与参数也不得包含 `claude` 或 `anthropic`。

## 支持的两类提供商

| 类别 | 适用服务 | 接入方式 | 典型示例 | 共同能力 |
|---|---|---|---|---|
| **模型提供商（Model Providers）** | 开放 API Key、兼容端点或官方订阅模型接口的服务 | `llm-pi-ai` 路由，或内置订阅 OAuth（不需额外本地网关） | OpenAI、Anthropic、DeepSeek、OpenCode Go、OpenRouter、华为云 MaaS、自建兼容端点、ChatGPT 订阅 | 多账号管理、一键切换、登录重复检测、ChatGPT 订阅新会话持久化轮询负载均衡、失败自动换号、按提供商百分比自动压缩、统一用量与配额展示 |
| **Agent 提供商（Agent Providers）** | 不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的服务（或**上游禁止反代**的官方订阅制 Agent CLI） | 必需 npm 依赖 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` 经 bundle patch 自动加载 + 官方 CLI 原生 ACP 协议直连（无需反代，不读取明文令牌） | **Antigravity**（官方 CLI `agy`，内部 provider ID `google-ai-plan`）、**Grok Build**（独立适配）；**GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp、Factory Droid、JetBrains Junie、Muse Code**（10 家声明式外部官方 Agent）。永久不适配 Claude Code | 直接作为 DSH 主 Agent 运行、弹窗内官方登录前置流程与重复账号检测、多账号隔离目录、新会话持久化轮询负载均衡、默认/末账号删除确认与 HTTP 409 `ACCOUNT_IN_USE` 使用中拦截、统一用量展示；全部 12 家均可从官方渠道下载并安装官方客户端到独立托管目录（含 Antigravity 官方 `agy` CLI 1.6.4 与 SHA-512 校验），本机已安装 CLI 默认静默接管；Antigravity 与 Grok Build 另支持同会话切换模型、会话交接、调用 DSH 原生工具、配额窗口与按提供商百分比压缩投影；10 家外部 Agent 保持厂商默认压缩策略，配额接口不可用时只展示本地统计 |
| **自定义 Agent（ACP）** | 任意通过 stdin/stdout 说 ACP 的 CLI | 在「添加提供商 → 自定义 Agent（ACP）」填写启动命令，经 `external-acp-proxy.js` 投影为 `acp-<id>` | 内部工具、自研 Agent 或不在内置目录中的 ACP CLI | 仅启动命令必填；显示名称与路由自动派生（同名追加 `-2`、`-3`）；结构化环境变量编辑器；默认 `home-full` 标准目录隔离；多账号、负载均衡、握手测试与 `ACCOUNT_IN_USE` 使用中保护；按 MITNC-1.0 拒绝含 `claude` / `anthropic` 的配置 |

## 你会在什么时候需要它

### 场景一：账号散落各处，不知道哪个还能用、今天用了多少

无论是 API Key 模型提供商、订阅制模型还是外部 Agent 提供商，账号一多最麻烦的就是「现在该用哪一个」：5 小时窗口是不是快满了？每周额度重置了没有？备用账号今天失败了几次？以前只能分别打开各家控制台查看。

插件把所有受管模型提供商与 Agent 提供商统一收纳进 DSH 内置会话侧栏与「设置 → 用量与余额」，按提供商分组、按账号分行显示：

- 配额窗口进度条、已用百分比、重置倒计时与本地重置时间；
- 支持 **今日 / 7 天 / 总计** 窗口切换的真实总 Token（含缓存读取与缓存写入）、总输入、输出、14 天趋势柱、请求数（或 Agent 提示轮次）与失败数；悬停详情按需展示未缓存输入、缓存读取/写入明细以及按模型分组的用量前 6 项（其余合并为「其他模型」）；
- 可用、已限流、额度已用尽等账号状态（额度恢复或窗口重置后自动清除历史告警）；
- 服务商提供余额接口时显示预付余额、赠送额度或充值余额。

把鼠标移到会话侧栏的账号行，完整用量卡片会在面板左侧打开，不遮挡账号列表：

![动图：鼠标移到账号行后，左侧展开用量卡片，显示 5 小时与每周额度、重置时间和今日 Token、请求统计](assets/guide/usage-hover.gif)

*动图是用虚构账号和虚构数字重新绘制的界面示意，不包含任何真实账号截图、邮箱、密钥、余额或用量；实际界面以安装的版本为准。*

### 场景二：订阅了官方 Agent，但上游不让反代，想直接在 DSH 里用

越来越多订阅制产品不再开放通用 API Key，并且上游会封禁第三方反代或非官方 OAuth 客户端。如果只为了把它们接进 DSH 而自行搭反代、抓包转发，既不稳定也容易触发封号风险。

本插件通过 **Agent 提供商** 架构解决这个问题：将 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` 声明为必需 npm 依赖并由 bundle patch 自动加载，安装 Provider Hub 时由 npm 同时装入该包，让官方 CLI 以自身原本的登录态和原生 ACP 协议直接运行，把能力映射到 DSH 主会话。当前共支持 **12 家非 Claude 官方 Agent 提供商**：**Antigravity**（官方 CLI `agy`，内部 provider ID `google-ai-plan`）与 **Grok Build** 为独立适配；**GitHub Copilot（`github-copilot`）、CodeBuddy / WorkBuddy Code（`codebuddy`）、Kiro CLI（`kiro`）、Devin CLI（`devin`）、Qoder CLI（`qoder`）、Auggie CLI（`auggie`）、Amp（`amp`）、Factory Droid（`factory-droid`）、JetBrains Junie（`junie`）** 与 **Muse Code（`muse-code`）** 为通过 `external-agents.js` 与 `external-acp-proxy.js` 实现的声明式外部官方 Agent 适配。此外支持任意 **自定义 Agent（ACP）**：启动命令是唯一必填项，名称与路由自动派生，静态环境变量使用结构化键值编辑器，隔离账号默认采用 `home-full` 标准目录隔离。全部 12 家官方 Agent 客户端均纳入统一托管管理，可从官方渠道下载并安装到独立目录（Antigravity 使用 Google 官方 `agy` CLI 1.6.4，强制 SHA-512 校验）；本机已安装 CLI 且尚无托管版时默认静默接管。下面先以 **Antigravity（`agy`）** 与 **Grok Build** 为例说明效果，再列出 10 家外部 Agent 与自定义 ACP Agent 的能力与边界：

![动图：免反代接入官方 Agent 提供商示例，在 DSH 主会话中通过模型菜单使用 Antigravity (agy) 与 Grok Build，支持同会话切换模型、会话交接与统一用量记账](assets/guide/main-agent.gif)

*动图是用虚构账号和虚构数字重新绘制的界面示意，不包含任何真实账号截图、邮箱、密钥、余额或用量；实际界面以安装的版本为准。*

- **无需反代、不碰明文令牌**：登录态完全保存在官方 CLI 自己的目录中（如 `agy` 的隔离目录、`grok` 的 `GROK_HOME/auth.json`，以及 10 家外部 Agent 各自的系统目录或隔离目录），插件只负责启动配置投影、多账号目录切换与用量统计。10 家外部 Agent 的登录凭据完全归官方 CLI 持有，插件不读取或保存明文令牌，仅做标记文件存在性检查并提取白名单公开身份字段用于重复检测与展示；其中 GitHub Copilot 另外从 `config.json` 读取公开用户名（`last_logged_in_user.login`，缺失时取 `logged_in_users[0].login`）。
- **同会话具名切换模型**：在同一个 ACP 主会话内即可切换模型而不丢上下文（例如 Antigravity 的 `gemini-4-neon` ↔ `gemini-4-carbon`，Grok Build 的 `grok-4.7-build-fast` ↔ `grok-4.7`）。
- **会话交接与断线恢复**：从普通模型提供商会话切到 Agent 提供商时，可选择 **交接会话**（生成可编辑摘要，并通过 `handoffHistoryTool: true` 允许接收方按授权查阅交接前已完成轮次）。审批超时断线后，直接恢复 Goal 即可自动重连并恢复原会话，不需要先发一条手动消息。
- **原生接入 DSH 工具链与成员树**：Antigravity 启动时启用 `DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS=1`，由适配器为当前连接精确放行 `mcp(dshteam_<nonce>/*)` 并在桥关闭时移除；Grok Build 启动时设置 `GROK_SUBAGENTS=0` 与 `--allow "MCPTool(dshteam_*__*)"`，使委派经 DSH MCP `subagent` 进入 DSH 成员树与共享任务。
- **10 家官方独占 Agent CLI 按需启用**：GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp、Factory Droid、JetBrains Junie 与 Muse Code 默认全部不启用，在 **设置 → 提供商 → ＋ 添加提供商** 的 **智能体** 分组中按需添加并启用。插件自动发现官方 CLI：5 家提供 `npx` 回退（GitHub Copilot、CodeBuddy / WorkBuddy Code、Qoder CLI、Auggie CLI、Factory Droid），5 家仅使用官方可执行文件（Kiro CLI、Devin CLI、Amp、JetBrains Junie、Muse Code），全部支持自定义命令路径覆盖；托管客户端面板可安装、升级官方客户端（见下文「托管客户端」）。启动来源顺序为：自定义命令 → 按来源偏好选择托管版或系统安装（默认 `auto` 优先托管版）→ 系统标准目录 → `npx` 回退 → 未检测到 CLI。多账号目录按 `COPILOT_HOME`、`CODEBUDDY_CONFIG_DIR`、`KIRO_HOME`、`XDG_DATA_HOME`（仅 Devin 在 Windows 同时设置 `APPDATA`）、`HOME` + `USERPROFILE` 隔离，并以真实 ACP `initialize` 握手（15 s 超时）验证连接。每个已启用提供商只投影一个 `acp-<providerId>` 路由，内容为当前活动账号的 profile；切换活动账号会更新该路由，不再生成非活动账号的 `acp-<providerId>-<slug>` 路由。插件只维护自己 `managedRouteKeys` 中的键，不改写 Grok Build、Antigravity 与用户手动配置的 ACP profile。**10 家均提供账号弹窗内的官方登录前置流程与重复账号检测**：GitHub Copilot、Factory Droid、Muse Code 为 CLI 设备码流程；Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp 为 CLI 浏览器登录；CodeBuddy / WorkBuddy Code 为 ACP `authenticate`（微信中国站、Google/GitHub 国际站、iOA、企业域名四种方式）；JetBrains Junie 显示带隔离环境的终端命令并等待凭据出现。新账号只在认证成功后写入状态，取消、失败或重复时清理临时隔离目录；重复由同一提供商的公开身份 `identityKey` 判断。**多账号负载均衡**：账号达到 2 个及以上时可打开开关；开启后每次新建 ACP 代理进程都会读取 `$DSH_HOME/provider-load-balance.json`，在就绪账号中按持久化轮询游标选择下一个账号，并在该进程内保持所选账号与对应 `usageRef`。每次 `session/prompt` 的尝试、结果与 ACP 上报 Token 经 `acp-pending` spool 写入本地用量账本。这 10 家的配额来源与压缩策略见下方边界说明。
- **Antigravity 官方 `agy` CLI 1.6.4 统一托管**：Antigravity（`google-ai-plan`）同样纳入统一客户端管理，可从 Google 官方分发渠道下载并安装官方 `agy` CLI 1.6.4 到独立托管目录。`dsh-acp-adapter` 的 `assets/registry/registry.json` 与 `assets/registry/executables.json` 中 `antigravity-acp` 已同步切换为官方 `agy` CLI 1.6.4；隔离账号登录（`agy login --no-browser`）、状态（`agy login --status`）、配额（`agy usage --json`）与 ACP（`agy acp`）统一使用同一可执行文件。「Antigravity 账号」弹窗顶部与 `AddProviderDialog` 选中 Antigravity 时都展示客户端管理面板；安装或切换后自动刷新账号状态并重投影 `projectGoogleAcp`，`resolveAgy()` 按请求实时解析，无需重启即可热切换。
- **CodeBuddy / WorkBuddy Code 共用入口**：显示名为 **CodeBuddy / WorkBuddy Code**（提供商 ID `codebuddy`），可执行文件为 `codebuddy` 或 `codebuddy-code`；WorkBuddy Code CLI 与 CodeBuddy 共用 `codebuddy --acp` 入口。WorkBuddy 桌面端内嵌程序没有独立 ACP 二进制，桌面端私有协议模型仍通过模型提供商的 WorkBuddy 本地网关接入。
- **统一用量与压缩策略**：12 家 Agent 提供商的提示轮次与 Token 同样汇总到「用量与余额」，其中 Antigravity 另有 `agy usage --json` 配额窗口。DSH 原生模型提供商使用全局与单独百分比；Antigravity 和 Grok Build 各自有默认关闭的外部默认阈值覆盖开关，开启后才接收 DSH 的全局或单独百分比。外部覆盖开关（`agentProviderOverrideEnabled`）与 `agentProviderOverrides` 只接受 `google-ai-plan` 与 `grok-build`；10 家声明式外部 Agent 不接收任何 DSH 阈值变量，保持各自厂商默认压缩策略。
- **配额接口不可用时如实标明**：10 家外部 Agent 由插件注册的余额适配器直接报告不可用，用量面板的配额区域显示「余额不可用」，仍展示本地累计的 Token、请求与失败数；插件不为它们探测或编造配额数字。
- **托管客户端（12 家）**：全部 12 家官方 Agent 提供商（含 Antigravity / `google-ai-plan`）均可由插件从官方渠道下载并安装到 `$DSH_HOME/provider-agent-clients/`，与账号目录 `$DSH_HOME/provider-agent-auth/` 隔离；本机已安装 CLI 且尚无托管版时默认静默接管，并提供 **改用独立托管版（vX.Y.Z）** 次级按钮、切回系统 / 托管、npm 升级 `latest` 与卸载；后端裸 `install` 仍保留 HTTP 409 `SYSTEM_CONFLICT` 防误覆盖。Claude 永久排除。操作见下文「托管客户端：安装、升级与系统 CLI 共存（12 家）」。

### 场景三：同一模型提供商有多个账号或多种来源，额度用完不想手改配置

DSH 的一条 `llm-pi-ai` 模型路由通常只认一个凭据引用，换 Key 或切备用账号要手改配置。同时你可能还有自建兼容端点、公司网关或此前手工配好的路由。

在 **设置 → 提供商** 中可以集中管理全部模型提供商：

- **多账号与一键切换**：同一提供商下保存任意多个账号（各自独立标签、备注与凭据引用），点一下切换当前账号，下一次请求立即生效，无需重启。ChatGPT 与组织版 Gemini 的订阅登录、Grok Build 与 10 家外部官方 Agent 的账号登录都会检测重复账号；10 家外部 Agent 的新账号仅在官方登录成功后写入状态。
- **失败自动换号**：开启「账号自动切换」后，若一次请求在**尚未产出任何内容之前**因 `QUOTA`、`AUTH`、`INVALID_CREDENTIAL` 或 `MISSING_CREDENTIAL` 失败，插件自动切换至下一个可用账号重发（默认单请求最多 2 跳），并把每次尝试记在真正处理它的账号名下。
- **新会话负载均衡**：ChatGPT 订阅、12 家 Agent 提供商与自定义 ACP Agent 在至少 2 个就绪账号时可打开负载均衡。新 DSH 会话或新 ACP 代理进程按 `$DSH_HOME/provider-load-balance.json` 中的持久化游标轮询选择账号，同一 DSH 会话（ChatGPT，Host 内存 LRU 最多 4096 条绑定）或同一 ACP 进程保持所选账号。`llm-pi-ai` API Key 路由不读取该开关，始终使用当前账号，并在失败后执行上面的自动换号。
- **多来源统一接入**：支持 DSH 内置目录提供商（API Key）、自定义 OpenAI / Anthropic 兼容端点（支持探测模型或留空待填）、ChatGPT 订阅 OAuth 多账号，以及一键导入已在 DSH 中手工配置的 `llm-pi-ai` 路由（纳管时不改动原密钥和路由）。
- **统一模型列表编辑器（`ModelListEditor`）**：添加预置端点（如华为云 MaaS）、添加自定义兼容端点时的「探测模型」，以及编辑已有模型提供商的模型列表，都使用同一种可勾选、可搜索、可批量添加/移除的列表组件，不再使用多行文本框。每行有勾选框、模型 ID、显示名称（与 ID 不同时）与上下文/视觉标签，右侧 `×` 可移除；探测结果合并进列表并默认勾选，保留已取消勾选的既有行。列表超过 6 项时显示搜索框；「全选 / 取消全选」作用于当前筛选结果，「清空」移除全部行；底部输入框支持按逗号、空格或换行批量输入模型 ID 后点「添加」或按回车，重复 ID 只重新勾选。保存时只提交已勾选模型。
- **每行统一「编辑」入口**：模型提供商列表的每一行都有 **编辑**，打开完整编辑窗口，可修改显示名称、覆盖或清空 `baseURL`（留空恢复默认端点）、编辑自定义端点的协议 `api` 与模型列表、探测模型或覆盖内置目录、用 **恢复内置目录** 撤销覆盖，以及从窗口底部 **移除提供商**。原生订阅 OAuth 提供商在编辑窗口中只改显示名称，登录状态与路由不变。

### 场景四：长对话自动压缩触发时机不合适

上下文快满时，DSH 或外部 Agent CLI 会自动压缩较早对话。本插件在 **设置 → 提供商** 中提供统一的**纯百分比**自动压缩阈值控制：

- **全局触发比例**：上下文窗口的 `1–100%`（默认 `80%`），作为 DSH 原生模型提供商的缺省触发点。外部 Agent Provider 中只有打开了覆盖开关的 Antigravity 与 Grok Build 在未设置独立百分比时才使用它。
- **提供商阈值**：所有模型提供商（`providerOverrides`）与外部 Agent 提供商（`agentProviderOverrides`）共用同一个列表。原生提供商每行一个独立百分比开关，关闭的行继承全局比例。外部 Agent 行只有 **Antigravity** 与 **Grok Build** 两行，每行首先有一个默认关闭的「覆盖外部 Agent 默认阈值」开关：关闭时完全不发送 DSH 百分比，也不让 DSH 原生压缩 wrapper 替它按全局值压缩。**10 家声明式外部 Agent 不出现在该列表中**。
- **Antigravity 与 Grok Build 的三档取值**：主开关关闭时使用外部 CLI 自己的默认阈值；主开关开启且提供商单独开关关闭时使用全局百分比；两者都开启时使用提供商单独百分比。外部 Agent 的单独百分比在主开关关闭时仍保留，重新打开即可继续使用。`agentProviderOverrideEnabled` 与 `agentProviderOverrides` 只接受 `google-ai-plan` 与 `grok-build`，其他 ID 会被忽略。
- 原有的固定 token 模式、`thresholdTokens` 及按单个模型覆盖的 `modelOverrides` 已移除，历史数字型配置会在插件加载时自动迁移为仅保留百分比的策略。
- 模型提供商的设置在下一次压力检查即时生效；Antigravity 与 Grok Build 的百分比自动投影到各自启动环境，供新启动或恢复的会话使用（已运行进程保持启动时的值）：
  - **Antigravity**（官方 CLI `agy`，内部 provider ID `google-ai-plan`）：主开关开启时投影为 `AGY_CLI_AUTO_COMPACT_OVERRIDE="<提供商或全局百分比>%"`。关闭时启动配置写入空标记，`agy-acp-proxy.js` 在启动官方 CLI 前删除该变量，因此不会继承 Host 的同名设置，也不会再写入过去的 `100%`。
  - **Grok Build**：主开关开启时投影为 `GROK_AUTO_COMPACT_THRESHOLD_PERCENT="<提供商或全局百分比>"`。关闭时同样写入空标记，由 `grok-acp-proxy.js` 在启动官方 CLI 前删除，交给 Grok 自身默认值。
- **10 家声明式外部 Agent 保持各自厂商默认压缩策略。** `external-agents.js` 的 `buildExternalAgentProfile()` 不向它们的启动环境写入 `AGY_CLI_AUTO_COMPACT_OVERRIDE`、`GROK_AUTO_COMPACT_THRESHOLD_PERCENT` 或任何其他压缩阈值变量；外部覆盖开关目前仅作用于 Antigravity（`google-ai-plan`）与 Grok Build（`grok-build`）。

### 场景五：接入任意支持 ACP 的自定义 Agent

除了 12 家内置官方 Agent，你还可以把自己安装的 ACP CLI 接到 DSH：

1. 自行安装并登录目标 CLI。自定义 Agent 不显示托管客户端安装面板，也不提供厂商内置登录流程；插件只负责启动、隔离、投影与用量归账。
2. 打开 **设置 → 提供商 → ＋ 添加提供商**，切换至 **自定义 Agent（ACP）**。必填项只有 **启动命令**：可以填 `PATH` 中的命令名，或可执行文件的绝对路径。**显示名称** 可留空，默认取启动命令的文件名并去掉 `.exe`、`.cmd`、`.bat`、`.sh` 等常见可执行后缀；路由 ID 由名称或命令名自动派生为 `acp-<id>`，与保留名或已有提供商冲突时会追加 `-2`、`-3` 等后缀。
3. 按需展开 **高级选项**：**ACP 启动参数** 以空格分隔，支持单引号、双引号包裹含空格的参数；**静态环境变量** 使用结构化编辑器，每行分别填写变量名与值，可点 **＋ 添加环境变量** 或 **删除**。变量名只允许字母、数字与下划线且不能以数字开头，不能重复；空行忽略，名字与值按字符串保存。
4. 保存前可点击 **测试 ACP 握手**：Host 使用所填命令、参数与静态环境变量启动进程并发送真实 ACP `initialize`（超时 15000 ms），成功时显示识别到的 `agentName` 与耗时，失败时显示超时、进程退出或 ACP 错误原因。该测试只检查握手，不代表命令的所有行为已受沙箱限制。
5. 保存后提供商显示在 **智能体** 列表并带 **自定义 ACP** 标签，同时立即投影为 `dsh-acp-adapter` 的 `acp-<id>` profile。点击 **管理账号**：顶部显示完整启动命令，**编辑 ACP 配置** 可修改名称、命令、启动参数与静态环境变量并保留已有账号。「添加账号」创建新的隔离目录账号（默认 `home-full` 模式：注入 `HOME`、`USERPROFILE`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`，Windows 另设 `APPDATA`、`LOCALAPPDATA`）；初始 `默认环境` 账号（`host`）使用宿主环境。
6. 账号达到 2 个及以上时可打开 **新会话负载均衡**：每次新建 ACP 代理进程按持久化游标选择下一个账号，并把环境变量与用量归账切换到该账号。**设为当前** 只决定手动模式和单账号时使用的账号，并更新唯一的 `acp-<id>` 投影。
7. **测试连接** 执行 ACP `initialize` 握手；**移除账号** 或 **移除提供商** 在账号/提供商正被运行时进程使用时返回 HTTP 409 `ACCOUNT_IN_USE`，当前默认账号或最后一个账号还需二次确认；移除提供商会删除状态条目、插件自建隔离目录与对应 ACP 路由。
8. 按 MITNC-1.0 的防护规则，自定义 Agent 的 ID、名称、启动命令或参数中包含 `claude` 或 `anthropic`（大小写不敏感）时，保存、更新与握手测试都会被拒绝；`grok`、`grok-*`、`google-ai-plan`、`antigravity`、`kimi`、`acp-*` 与全部内置 ID 为保留 ID。静态环境变量不得覆盖 `DSH_HOME`、`PATH`、`SystemRoot`、`ComSpec` 或用量事件变量。

> 用量限制：`external-acp-proxy.js` 会为自定义 Agent 写出带其 ID 的事件，但当前 `ACP_USAGE_PROVIDERS` 只包含 12 家内置 Agent，`dispatchAcpUsageEvent()` 会拒绝自定义 ID。因此在 0.4.5 中，自定义 ACP Agent 的提示与 Token 暂不记入「用量与余额」；代理转发、账号、负载均衡与握手测试不受影响。

## 使用前先了解这些边界

- **选号范围按提供商区分。** `llm-pi-ai` API Key 路由同一时刻只使用当前活跃账号，不读取 `loadBalance`；`ChatGPT` 订阅与 12 家 Agent 提供商在 `loadBalance` 打开且至少 2 个就绪账号时按新会话持久化轮询，同一会话或同一 ACP 进程保持所选账号，不逐请求轮换。Agent 的新 ACP 会话对应新代理进程，因此不跨进程保留 Host 内存中的会话绑定。
- **自动换号只处理允许重试的失败。** 默认范围为 `QUOTA`、`AUTH`、`INVALID_CREDENTIAL`、`MISSING_CREDENTIAL`，最多 2 跳；回复已经开始输出后的错误不会中途重发，避免内容重复。
- **账号使用中有两层保护。** 运行中的 Agent 代理进程写入 `$DSH_HOME/provider-active-leases/*.json` PID 租约，Host 对模型与一次性子代理的流式请求维护在途计数；移除账号、移除/停用提供商时命中任一来源返回 HTTP 409 `ACCOUNT_IN_USE`，不删除账号、提供商或隔离目录。模型账号删除由前端先查询 `/api/provider-accounts-in-use`，命中时在删除弹窗内提示。第二层保护是删除当前默认账号或最后一个账号前展示影响并要求确认。失效 PID 与损坏租约文件在扫描时清理。
- **自定义 Agent（ACP）由用户提供并执行命令。** 只有启动命令必填；显示名称留空时取命令 basename（支持 `/` 与 `\`，去除 `.exe`、`.cmd`、`.bat`、`.com`、`.ps1`、`.sh`、`.mjs`、`.cjs`、`.js` 后缀），路由 ID 自动派生并避开 `grok` / `grok-*`、`google-ai-plan`、`antigravity`、`kimi`、`acp-*` 与内置 ID，同名追加 `-2`、`-3`。静态环境变量在结构化行编辑器中维护，非法变量名、重复键与保留变量（`DSH_HOME`、`PATH`、`SystemRoot`、`ComSpec`、用量事件变量）会被拒绝。新隔离账号默认 `home-full`：目录为 `$DSH_HOME/provider-agent-auth/<id>/<accountId>`，启动时设置 `HOME`、`USERPROFILE`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`，Windows 另设 `APPDATA` 与 `LOCALAPPDATA`；默认 `host` 账号使用宿主环境。握手测试只验证 ACP `initialize`，插件不审计自定义命令的实际行为，也不读取其登录令牌。
- **用量是本机插件账本。** 只统计安装并纳管之后的请求，不回填历史；服务商的余额与配额窗口以对应上游接口或官方 CLI 上报为准。
- **Agent 提供商按单次提示记账。** 12 家 Agent 提供商每次 `session/prompt` 计一次请求；厂商内部自行发起的多步模型调用或重试不单独计数。Antigravity 取官方 `agy` 响应的 `usage` 及 `agy usage --json` 配额；Grok Build 取 `result._meta.usage`，扣除缓存读取与缓存写入后把非缓存输入记入输入、把缓存分列，`reasoningTokens` 已包含在 `outputTokens` 中不重复相加。10 家外部 Agent 由 `external-acp-proxy.js` 转发 ACP 帧并写入事件：优先解析 `result._meta.usage`（与 Grok 同形的校验规则），否则取 `result.usage`；响应缺少用量时采用同一提示轮次中 `session/update` 的 `usage_update` 上报（`update.usage`，或正整数 `used` 记为输入 Token）。缺少数值或合计不一致时仍记录请求状态，但不猜测 Token 数。
- **不是每家服务商都提供相同的余额/配额接口。** 接口未公开、当前 Key 无权查询或网络失败时，界面明确显示「不可用」，不会用估算值代替；本地 Token 与请求计数继续正常记录。新增 10 家外部 Agent 的余额适配器直接报告不可用，配额区域显示「余额不可用」，本地 Token / 请求 / 失败统计仍正常累计。
- **Agent 提供商的登录与自带工具权限归官方 CLI 所有。** 本插件不读取、复制、刷新或转发官方 CLI 的登录令牌（旧 `GROK_BUILD_OAUTH` 自存令牌已退役）。10 家外部官方 Agent 均可在账号弹窗内启动官方登录前置流程：GitHub Copilot、Factory Droid、Muse Code 为 CLI 设备码轮询；Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp 为 CLI 浏览器登录；CodeBuddy / WorkBuddy Code 为 ACP `authenticate` 四种方式；JetBrains Junie 显示带隔离环境的终端命令并等待凭据出现。新账号先创建临时隔离目录，认证成功后写入 `provider-external-agents.json`，取消、失败或命中重复账号时删除临时目录；重复账号按公开 `identityKey` 判定并返回 `duplicate: true` / `ACCOUNT_ALREADY_EXISTS`。插件只做标记文件存在性检查，并读取 GitHub Copilot `config.json` 的公开用户名等非敏感公开展示字段，不读取或保存令牌。DSH MCP 工具由 DSH 自身执行与校验，而官方 CLI 自带的文件、终端、搜索等工具由官方 CLI 自己的权限配置控制，不要将其当成 DSH 审批拦截下的只读沙箱。
- **10 家外部 Agent 的压缩保持厂商默认策略。** 外部自动压缩百分比覆盖开关（`agentProviderOverrideEnabled`）目前仅作用于 Antigravity（`google-ai-plan`）与 Grok Build（`grok-build`）；新增 10 家外部 Agent 均保持各自厂商默认压缩策略，插件不向它们写入任何阈值环境变量。
- **个人 Google 账号的 Gemini CLI OAuth 已停用（仅指本插件的模型提供商 `Gemini (Google OAuth)`）。** 2026-12-21 本机实测个人账号在 `loadCodeAssist` 阶段会被 Google 上游拒绝并提示迁移至 Antigravity，因此该模型路由不再面向个人账号。个人用户请使用 **Google** API Key 预设（模型提供商 `google`），或使用无需反代的 **Antigravity** Agent 提供商；实验性 `Gemini (Google OAuth)` 仅保留给持有受支持组织 Code Assist 许可与项目的账号。个人 Google AI Plan 已于 2026-06-18 迁至 Antigravity，因此 `gemini-cli` 不再作为 Agent 提供商。
- **归属原则与未纳入的 Agent 候选。** 能使用 API Key 或模型直连的服务走模型提供商（如 OpenCode Go、ChatGPT 订阅 `chatgpt`、Qwen Token Plan `qwen-token-plan`、Gemini API Key `google`）；只有不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的才走 Agent 提供商。因此 `gemini-cli`（个人 Google AI Plan 已于 2026-06-18 迁至 Antigravity；Gemini API Key 走模型提供商 `google`）、`qwen-code`（免费 OAuth 已停，走模型提供商 `qwen-token-plan` API Key）、`cursor`（已与 Grok Build 合并，由 `grok-build` 覆盖）、`codex`（ChatGPT OAuth 订阅已由模型提供商 `chatgpt` 直连覆盖）均不作为 Agent 提供商，不在 `external-agents.js` 注册表与 `provider-catalog.json` 的 Agent 条目中。
- **永久不适配 Claude Code（MITNC-1.0 反 Claude 守卫）。** 按 MITNC-1.0（MIT + NO CLAUDE）许可与项目边界，Claude Code（`claude` / `claude-acp`）不在支持范围内；`external-agents.js` 的 `FORBIDDEN_AGENT_PROVIDER_IDS` 与 `FORBIDDEN_CLIENT_PROVIDER_IDS` 拒绝四个 Claude 别名，`/api/provider-external-agents` 与 `/api/provider-agent-clients` 返回 HTTP 400。自定义 Agent 的 ID、名称、启动命令与 `acpArgs` 经 `CLAUDE_GUARD_PATTERN`（`/claude|anthropic/i`）检查，保存、更新、握手测试与状态文件加载都会拒绝相关内容；未纳入的 `gemini-cli`、`qwen-code`、`cursor`、`codex` 同样被 `/api/provider-external-agents` 以 HTTP 400 拒绝。
- **模型列表由 DSH 内置目录和你的自定义配置决定。** 插件不会绕过服务商的额度、限流或权限限制。

## 安装与更新

### 运行要求

需要 DeepSeek Harness，插件声明的兼容范围是 `engines.dsh ^0.4.0-rc.2`。

### 从插件市场安装

在 DSH 的插件发现页搜索 `dsh-provider-hub` 或 `提供商`，进入详情页安装。发现页的索引更新可能晚于 GitHub Release；如需最新预构建包，可使用下方 Release 安装命令。

### 从 Release 安装或更新

```sh
dsh plugin --profile desktop add https://github.com/sirnple/dsh-provider-hub/releases/latest/download/dsh-provider-hub.tgz
```

完成安装或更新后，请**完整退出并重新打开 DSH**。Host 侧与随包加载的 ACP 适配器只在应用启动时加载，仅刷新界面不足以启用新版本后台代码。

> 提示：本包已将 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` 声明为必需 npm 依赖，并在 `cordis.patch.yml` 自动加载其插件行（适配 DSH `^0.4.0-rc.2`，内置原生审批卡片结构化详情展示与中文记住范围本地化）。安装 Provider Hub 时会由 npm 自动装入适配器；如果旧 profile 中曾手动安装过独立的 `@zaimokuza/dsh-acp-adapter` 或 `@sirnple/dsh-acp-adapter` bundle，建议在插件管理中停用旧条目，避免重复。

安装后可在 DSH 中使用两个设置页与一个会话侧栏分栏：

- **设置 → 提供商**：统一管理模型提供商、Agent 提供商（含自定义 ACP）与受管客户端，处理多账号登录、切换、负载均衡、自动换号、移除保护与自动压缩阈值；
- **设置 → 用量与余额**：集中查看全部提供商与账号的配额、余额和今日统计；
- **会话面板 → 用量与余额**：在对话右侧直接查看并悬停展开每个账号的完整用量卡片。

## 开始使用

### 第一步：添加模型提供商（API Key / 自定义端点 / 导入现有路由）

**添加目录提供商（API Key）**

1. 打开 **设置 → 提供商**，点击列表底部的 **＋ 添加提供商**。
2. 在 **第三方提供商** 的选择框中选择服务商（如 OpenCode Go、OpenAI、Anthropic、DeepSeek 等）并填写 **API 密钥**；显示名称、账号标签与凭据引用名可在折叠的 **高级选项** 中按需调整。
3. 保存后模型列表直接来自 DSH 内置目录。要修改显示名称、覆盖端点或探测并覆盖模型，在该行点击 **编辑**；要增加备用账号，在提供商卡片点击 **管理账号 → 添加账号** 即可。
4. 页面下方默认启用 **账号自动切换**，可自定义触发错误码与单请求最大切换次数。

**添加自定义兼容端点**

1. 点击 **＋ 添加提供商** 后切换至 **自定义模型 API**。
2. 填写以小写字母开头的提供商 ID、显示名称、API 协议（`openai-completions` / `anthropic-messages` / `openai-responses`）、API 地址与 API 密钥。
3. 模型列表使用 `ModelListEditor`：点击 **探测模型** 把返回的模型合并为可勾选列表并默认勾选，也可在列表底部输入框按逗号、空格或换行批量输入模型 ID 后点「添加」；每行可勾选或点 `×` 移除，列表超过 6 项时出现搜索框，「全选 / 取消全选」作用于当前可见行，「清空」移除全部行。可先留空保存（卡片显示「待填模型」），后续点击 **编辑** 或 **编辑模型** 补填并勾选至少一个模型后再创建生效路由。

**导入现有路由**

如果已在 DSH 中手工配置过 `llm-pi-ai` 路由，点击 **导入现有提供商** 即可一键纳管，不改动原有路由和密钥。

**统一编辑已有模型提供商（所有模型提供商行）**

设置页模型提供商列表的每一行都提供 **编辑**，打开同一个编辑窗口（自定义端点为待填模型时，卡片上的 **编辑模型** 也打开该窗口）：

1. **显示名称**：所有模型提供商均可修改；原生订阅 OAuth 提供商（如 ChatGPT 订阅）只允许改显示名称，登录态、账号与路由保持不变。
2. **端点覆盖 / 恢复默认**：目录提供商可填写自定义 `baseURL` 覆盖默认端点；清空输入框留空保存会撤销覆盖并恢复使用内置默认端点。自定义兼容端点始终显示 `baseURL`，留空保存会提示必填。
3. **协议 `api`**：仅自定义兼容端点显示协议选择框（`openai-completions` / `anthropic-messages` / `openai-responses`）。
4. **模型列表**：目录提供商未探测或未手动添加模型时显示「使用内置目录」，模型列表为空只显示提示；点击 **探测模型** 或手工添加后进入覆盖状态，可对结果勾选、搜索、全选/取消全选、批量添加、移除或清空。覆盖状态下显示 **恢复内置目录**，点击后清空列表并在保存时撤销模型覆盖、回到内置模型目录。自定义兼容端点在模型列表为空时保存会移除生效的 `llm-pi-ai` 路由，但保留提供商、账号和密钥，卡片回到「待填模型 / 密钥已保存，未启用路由」。
5. **移除提供商**：窗口底部的 **移除提供商** 打开删除确认；确认时可另行勾选是否同时删除已保存的密钥，未勾选时密钥保留。删除会移除提供商条目与对应 `llm-pi-ai` 路由。

### 第二步：添加订阅制模型账号（如 ChatGPT 订阅）

**ChatGPT 订阅（设备码 OAuth，无需反代或本地网关）**

1. 先在 ChatGPT 的「设置 → 安全」中开启「Codex 的设备码认证」。
2. 在 **设置 → 提供商** 找到内置的 ChatGPT 订阅提供商，点击 **添加账号**。
3. 按提示打开 OpenAI 官方授权页输入一次性设备码并确认。
4. 保存后即可查看订阅配额窗口；支持重复该流程添加多个账号，各自独立保存与刷新令牌。

**组织版 Google Gemini OAuth（仅限受支持组织账号）**

个人 Google 账号请改用 **Google** API Key 预设（模型提供商 `google`），或第三步的 **Antigravity** Agent 提供商（官方 CLI `agy`，内部 provider ID `google-ai-plan`）。持有受支持组织 Code Assist Standard/Enterprise 许可的用户，可在 Host 环境配置 `GOOGLE_CLOUD_PROJECT`、`DSH_PROVIDER_HUB_GEMINI_CLIENT_ID` 与 `DSH_PROVIDER_HUB_GEMINI_CLIENT_SECRET` 后，通过 **Gemini (Google OAuth)** 粘贴授权验证码完成登录。OAuth 客户端不再硬编码在本包中；未配置这两个变量时登录入口会返回明确错误。

### 第三步：免反代接入 Agent 提供商（Antigravity、Grok Build 与 10 家外部官方 Agent）

无需部署任何反代服务。全部 12 家官方 Agent（含 Antigravity）都可在弹窗内用托管客户端面板安装官方 CLI，也可先在本机安装并登录对应官方 CLI；本机已安装 CLI 且尚未安装托管版时默认静默接管，状态徽标显示「已接管本机安装 vX.Y.Z」。Antigravity 托管安装的是 Google 官方 `agy` CLI 1.6.4，强制 SHA-512 校验。随后在 **设置 → 提供商** 的 **智能体** 分组管理。下面先给出 Antigravity 与 Grok Build 的示例，再说明 10 家声明式外部官方 Agent 的启用、账号管理与托管客户端。

**示例 A：Antigravity 原生主 Agent**

1. 可在 **设置 → 提供商 → 智能体 → Antigravity → 管理账号** 打开的「Antigravity 账号」弹窗顶部，或 **＋ 添加提供商 → 第三方提供商 → 智能体 → Antigravity** 卡片的托管客户端面板中点击 **安装客户端（v1.6.4）**，由插件下载 Google 官方 `agy` CLI 1.6.4 到 `$DSH_HOME/provider-agent-clients/google-ai-plan/`；也可直接使用本机已安装的 `agy`。本机已安装且尚无托管版时默认静默接管，状态徽标显示 **已接管本机安装 vX.Y.Z**；需要版本隔离时点击 **改用独立托管版（v1.6.4）**。系统默认账号在终端执行 `agy login` 登录；隔离账号在弹窗中通过 `agy login --no-browser` 授权流程登录。
2. 在 **设置 → 提供商 → 智能体** 分组中打开 **Antigravity**（内部 provider ID `google-ai-plan`，官方 CLI `agy`）：
   - 可直接使用系统默认登录，也可新增多个隔离目录的 Google 账号并一键切换活动账号；
   - 保存或切换账号、修改压缩设置或安装 / 切换客户端后，插件自动将活动账号、压缩阈值标记（`AGY_CLI_AUTO_COMPACT_OVERRIDE`，仅开启覆盖时非空）、`AGY_CLI_DISABLE_AUTO_UPDATE=true` 与 `DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS=1` 投影到由本包依赖并自动加载的 ACP 适配器（`catalogId: 'antigravity-acp'`、`runtime: 'antigravity'`）；代理启动官方 `agy` 前删除关闭状态的空标记变量。隔离账号登录（`agy login --no-browser`）、状态（`agy login --status`）、配额（`agy usage --json`）与 ACP（`agy acp`）统一使用 `resolveAgy()` 解析出的同一个可执行文件；安装托管版或切回本机 / 托管版后按请求实时生效，无需重启 DSH。
3. 在任意 DSH 对话底部的模型选择器中选择 **Antigravity**（内部路由 `acp-google-ai-plan`）及具名模型（如 `gemini-4-neon`、`gemini-4-carbon`）作为主 Agent。
4. 同会话内可直接切换具名模型；DSH 工具调用经当前连接的精确规则 `mcp(dshteam_<nonce>/*)` 放行并在关闭桥时移除。

**示例 B：Grok Build 原生主 Agent**

1. 安装官方 Grok Build CLI 并使用 `grok login` 登录。系统安装可放在 `~/.grok/bin/grok.exe`（Windows）或 `~/.grok/bin/grok`（macOS / Linux）；也可在 Grok Build 设置区的托管客户端面板点击 **安装客户端（v<锁定版>）** 安装托管版。显式配置的 `command` 与 `GROK_BUILD_AGENT_COMMAND` 始终优先；未显式配置时默认 `auto` 优先使用已安装的托管版，其次使用系统安装，选择「切回系统安装」后系统安装优先。
2. 在 **设置 → 提供商 → 智能体** 分组中打开 **Grok Build**：
   - 可管理多个独立 `GROK_HOME` 目录的账号，点击 **设为活动** 指定 `acp-grok` 路由对应的当前账号；
   - 插件自动经 `grok-acp-proxy.js` 以 `grok --allow "MCPTool(dshteam_*__*)" agent --no-leader stdio` 与 `GROK_SUBAGENTS=0` 投影原生配置，并同步自动压缩阈值标记（`GROK_AUTO_COMPACT_THRESHOLD_PERCENT`，仅开启覆盖时非空）；代理启动官方 `grok` 前删除关闭状态的空标记变量。使用托管版时，node 模式由当前 Node 进程启动 JS 入口，ACP profile 写入 `catalogId: 'grok-build'` 与 `runtime: 'grok'`。
3. 在 DSH 模型选择器中选择 **Grok Build**（`acp-grok`）及具名模型（如 `grok-4.7-build-fast`、`grok-4.7`）作为主会话。
4. 支持同会话切换具名模型、通过 DSH 原生权限选择框切换 Grok 权限模式（默认询问 / 自动审查 / 始终允许，由 `grok-acp-proxy.js` 经 `session/load` 的 `_meta.yoloMode` / `_meta.autoMode` 桥接并在切换期间静默过滤历史重放）、从原生模型会话 **交接会话**（带可编辑摘要与 `handoffHistoryTool: true`），以及审批超时断线后直接恢复 Goal。

**示例 C：10 家声明式外部官方 Agent（按需启用）**

以下 10 家均由 `plugin/external-agents.js` 与 `plugin/external-acp-proxy.js` 提供声明式适配，默认全部不启用；可同时启用多家，也可为同一家添加多个隔离账号。可直接在添加卡片的托管客户端面板安装锁定版官方客户端，也可先在本机安装官方 CLI 或让 `npx` 回退可用。10 家均在账号弹窗内提供官方登录前置流程与重复账号检测；下表列出各家的 ACP 启动入口与官方登录命令（对话框会自动执行相应流程并展示浏览器登录页、设备码或可复制的终端命令）：

| 显示名称（提供商 ID） | ACP 启动入口 | 官方登录命令 / 交互方式 |
|---|---|---|
| GitHub Copilot（`github-copilot`） | `copilot --acp --stdio`（`npx` 回退 `@github/copilot`） | `copilot login --device-code`（设备码轮询） |
| CodeBuddy / WorkBuddy Code（`codebuddy`） | `codebuddy --acp`（或 `codebuddy-code --acp`；`npx` 回退 `@tencent-ai/codebuddy-code`） | `codebuddy`（ACP `authenticate`：微信登录中国站、Google/GitHub 国际站、iOA、企业域名） |
| Kiro CLI（`kiro`） | `kiro-cli acp --agent-engine=v3`（或 `kiro acp --agent-engine=v3`） | `kiro-cli login`（浏览器登录） |
| Devin CLI（`devin`） | `devin acp` | `devin auth login`（浏览器登录） |
| Qoder CLI（`qoder`） | `qodercli --acp`（中国版 `qoderclicn --acp`；`npx` 回退 `@qoder-ai/qodercli`） | `qodercli login`（浏览器登录） |
| Auggie CLI（`auggie`） | `auggie --acp`（`npx` 回退 `@augmentcode/auggie`） | `auggie auth login`（浏览器登录） |
| Amp（`amp`） | `amp-acp`（无参数；登录需本机安装独立的 `amp` CLI） | `amp login`（浏览器登录） |
| Factory Droid（`factory-droid`） | `droid exec --output-format acp-daemon`（`npx` 回退 `droid`） | `droid login`（设备码轮询） |
| JetBrains Junie（`junie`） | `junie --acp=true` | `junie`（终端交互式，等待凭据出现） |
| Muse Code（`muse-code`） | `muse acp`（或 `muse-code acp`） | `muse login`（设备码轮询） |

> **WorkBuddy Code CLI 与 CodeBuddy 共用 `codebuddy --acp` 入口**：`codebuddy` 的显示名称为 **CodeBuddy / WorkBuddy Code**，可执行文件为 `codebuddy` 或 `codebuddy-code`。WorkBuddy 桌面端内嵌程序没有独立 ACP 二进制；桌面端私有协议模型仍通过模型提供商的 WorkBuddy 本地网关接入（如社区网关 workbuddy2api，见仓库 README 的「WorkBuddy（腾讯）」章节）。另 `gemini-cli`、`qwen-code`、`cursor`、`codex` 不作为 Agent 提供商，原因见「使用前先了解这些边界」的归属原则。

托管版由 `active.json` 记录的入口启动：Node 入口经当前 Node 进程运行，原生二进制直接执行；ACP 参数仍取规格中的值。

操作步骤：

1. 打开 **设置 → 提供商**，点击列表底部的 **＋ 添加提供商**，保持目录模式的 **第三方提供商** 页签，在 **提供商** 选择框的 **智能体** 分组中选择目标提供商（例如 **GitHub Copilot**）。
2. 卡片显示该提供商的摘要、来源标签（`托管版 v…`、`已接管本机安装 v…`、`本机安装 v…`、`自定义路径`、`npx 回退`、`未安装`）与完整性标签（`npm 锁定版`、`SHA-512 校验`、`SHA-256 校验`、`官方 HTTPS 下载`），以及多账号隔离环境变量提示。启动来源按以下顺序解析：填写的自定义命令 → 按来源偏好选择托管版或系统安装（默认 `auto` 与 `managed` 先托管版再系统安装；`system` 先系统安装再托管版）→ 查找 `PATH` 与标准安装目录中的系统官方可执行文件 → 该规格定义了 `npx` 回退包时的 `npx -y <包>` → 未检测到 CLI。本机已安装官方 CLI 且尚无托管版时默认静默接管：状态行以中性信息条展示本机路径与版本，并提供 **改用独立托管版（v…）** 次级按钮，不显示冲突警告。**5 家提供 `npx` 回退**：GitHub Copilot、CodeBuddy / WorkBuddy Code、Qoder CLI、Auggie CLI、Factory Droid；**Kiro CLI、Devin CLI、Amp、JetBrains Junie、Muse Code 5 家没有 `npx` 回退**，可安装托管版、安装系统官方 CLI，或在「自定义命令路径」中填写可执行文件路径或命令名。Antigravity 由 `resolveAgy()` 解析：未安装托管版时按显式路径 → 官方安装位置 → `agy`（`PATH`），已安装托管版时显式配置优先、其次按来源偏好选择。托管客户端面板按钮与默认静默接管说明见下文「托管客户端」。
3. 点击 **添加并启用**（已启用时按钮显示 **已启用**，再次点击可保存新的命令路径）。成功后弹窗关闭，顶部提示「<提供商名称> 已添加到智能体列表。」，主列表 **智能体** 分组（在 Grok Build、Antigravity 之后）出现该提供商行，点击 **管理账号** 打开「<提供商名称> 账号」弹窗。
4. **账号与登录前置流程**：弹窗列出该提供商的账号。若宿主环境已有官方 CLI 登录态，插件会静默接管为一条 `本机登录` 账号（ID 为 `host`，使用宿主目录，不复制登录态）；否则显示「暂无账号」。点击 **添加账号** 启动官方登录：GitHub Copilot、Factory Droid、Muse Code 弹出设备码并可复制；Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp 启动官方浏览器登录（未自动打开时弹窗提供登录链接）；CodeBuddy / WorkBuddy Code 先选择微信登录、Google / GitHub、iOA 或企业域名，再在 ACP 会话中完成 `authenticate`；JetBrains Junie 显示带隔离环境变量的终端命令，复制到终端执行，插件在检测到凭据后自动完成添加。认证期间使用 `$DSH_HOME/provider-agent-auth/<providerId>/<临时账号 ID>`；只有认证成功后才写入账号并启用隔离目录，取消、失败或命中重复账号都会清理该临时目录。CodeBuddy 多方式选择页可填写可选的账号备注。
5. 每个账号行显示账号标签、「当前」「使用中」「已登录 / 未登录」标记，当前账号另外显示 `acp-<providerId>` 路由。已有账号可点击 **登录 / 重新登录** 重新走对应官方登录流程；若返回的公开身份与同一提供商已有账号相同，弹窗显示「账号「…」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。」且不新增账号。插件只持久化公开身份 `identityKey`（`uid`、小写邮箱或小写用户名），不读取或保存明文令牌。
6. 用 **设为当前** 切换活动账号；当前账号投影为唯一的 `acp-<providerId>` 路由（如 `acp-github-copilot`、`acp-codebuddy`），其余账号不拥有独立路由。插件只更新 `dsh-acp-adapter` 配置中自己 `managedRouteKeys` 记录的键，Grok Build、Antigravity 与手工配置的 ACP profile 保持不变。10 家外部 Agent 以 ACP Agent 路由使用，不写入 `llm-pi-ai`，不出现在「模型」分组。
7. **测试连接** 发送真实 ACP `initialize` 握手（`protocolVersion: 1`，超时 15000 ms）：成功显示「握手成功：<agentName>（版本 <agentVersion>）· <elapsedMs> ms，命令 <command>」；失败显示「握手失败：<原因>」（超时、进程提前退出、ACP 错误或未检测到可执行文件）。
8. **负载均衡与使用中保护**：账号达到 2 个及以上，或已打开负载均衡时，弹窗显示 **新会话负载均衡** 开关。开启后每个新 ACP 会话（新代理进程）按 `$DSH_HOME/provider-load-balance.json` 的持久化轮询游标选择下一个就绪账号；同一进程内始终使用所选账号及其 `usageRef`。关闭时继续使用当前账号。移除账号、移除提供商时如存在该账号的活跃代理进程或 Host 在途请求，服务端返回 HTTP 409 `ACCOUNT_IN_USE`，界面显示错误并保留状态；移除当前默认账号或最后一个账号前还会显示将切换到的目标账号或停用影响，等待再次确认。
9. 弹窗内还可 **重命名** 账号；**移除账号** 对隔离账号同时删除 `$DSH_HOME/provider-agent-auth/` 下由插件创建的目录，对本机静默接管的 `本机登录` 账号只从插件隐藏并在本机仍已登录时提供重新接管入口，不改动官方 CLI 凭据；**编辑自定义命令路径** 会保存新的启动入口并重新投影；**移除提供商** 删除状态条目、插件自建隔离目录与受管路由。位于 `$DSH_HOME/provider-agent-auth/` 之外的自定义目录不会被插件删除。

**能力与边界（10 家外部官方 Agent）**

- **登录凭据完全归官方 CLI 持有**：插件不读取、不保存明文令牌，只检查标记文件是否存在且非空，并从标记文件提取白名单公开身份字段（`userId` / `email` / `login` / `username` 等）生成重复检测用的 `identityKey`；GitHub Copilot 另外从 `config.json` 读取公开用户名（`last_logged_in_user.login`，缺失时取 `logged_in_users[0].login`）。10 家均在账号弹窗内提供官方登录前置流程，新账号只在认证成功后写入状态文件，取消、失败或重复时清理临时隔离目录；同一提供商的相同公开身份会被拒绝并提示已添加账号。
- **CodeBuddy / WorkBuddy Code**：显示名称为 **CodeBuddy / WorkBuddy Code**（ID `codebuddy`）；WorkBuddy Code CLI 与 CodeBuddy 共用 `codebuddy --acp` 入口，WorkBuddy 桌面端内嵌程序没有独立 ACP 二进制。
- **显式运行时绑定**：`codebuddy` 与 `devin` 两家在 `dsh-acp-adapter` profile 中带显式 `runtime`（分别为 `codebuddy`、`devin`），其余 8 家不写 `runtime` 字段。
- **官方图标与 `catalogId` 映射**：12 家 Agent 提供商在设置页、添加目录与用量界面显示内联官方 SVG（Grok Build 使用既有 Grok 图标，CodeBuddy 复用 WorkBuddy 图标，其余来自 `dsh-acp-adapter` 的 `agent-icons`）；Grok Build 的 ACP profile（系统账号与托管版本、主/次账号）统一写 `catalogId: 'grok-build'` 与 `runtime: 'grok'`，Antigravity 写 `catalogId: 'antigravity-acp'` 与 `runtime: 'antigravity'`，10 家外部 Agent 写各自 `catalogId`（`github-copilot-cli`、`codebuddy-code`、`kiro`、`devin`、`qoder`、`auggie`、`amp-acp`、`factory-droid`、`junie`、`muse-code`）。
- **归属原则与未纳入的 4 家**：能使用 API Key 或模型直连的服务走模型提供商。`gemini-cli`（个人 Google AI Plan 已于 2026-06-18 迁至 Antigravity；Gemini API Key 走模型提供商 `google`）、`qwen-code`（免费 OAuth 已停，走模型提供商 `qwen-token-plan` API Key）、`cursor`（已与 Grok Build 合并，由 `grok-build` 覆盖）、`codex`（ChatGPT OAuth 订阅已由模型提供商 `chatgpt` 直连覆盖）均不作为 Agent 提供商。
- **本地用量归账**：每次 `session/prompt` 计一次请求，代理把尝试、结果与 ACP 上报的 Token（`result._meta.usage`、`result.usage` 或 `session/update` 的 `usage_update`）写入 `$DSH_HOME/storages/provider-accounts/acp-pending/`，由 Host 取出后记入本地账本。
- **配额如实标明不可用**：这 10 家的余额适配器直接报告不可用，用量面板配额区域显示「余额不可用」，但仍展示本地 Token / 请求 / 失败统计；插件不探测、不估算、不编造配额数字。
- **自动压缩保持厂商默认**：这 10 家均保持各自厂商默认压缩策略；外部自动压缩百分比覆盖开关（`agentProviderOverrideEnabled`）目前仅作用于 Antigravity（`google-ai-plan`）与 Grok Build（`grok-build`）。
- **静态环境变量**：Auggie CLI 启动时设置 `AUGMENT_DISABLE_AUTO_UPDATE=1`；Factory Droid 设置 `DROID_DISABLE_AUTO_UPDATE=true` 与 `FACTORY_DROID_AUTO_UPDATE_ENABLED=false`；Muse Code 设置 `MUSE_EXPERIMENTAL_ACP=on`。

**托管客户端：安装、升级与系统 CLI 共存（全部 12 家，含 Antigravity 官方 agy 1.6.4）**

全部 12 家官方 Agent（Antigravity / `google-ai-plan`、Grok Build 与 10 家外部 Agent）都显示同一个托管客户端面板：Antigravity 的「Antigravity 账号」弹窗顶部与 `AddProviderDialog`，Grok Build 的设置区与账号弹窗，以及 10 家外部 Agent 的添加卡片与账号弹窗。Claude 永久排除（客户端管理接口对 Claude ID 返回 HTTP 400 `FORBIDDEN_PROVIDER`）。

- **范围与来源**：可托管共 12 家。6 家 npm 包：Grok Build、GitHub Copilot、CodeBuddy / WorkBuddy Code、Qoder CLI、Auggie CLI、Factory Droid；6 家官方 HTTPS 二进制：Antigravity（`google-ai-plan`）、Devin CLI、Amp、JetBrains Junie、Muse Code、Kiro CLI。默认安装 `dsh-acp-adapter` 随包 `registry.json` 的锁定版本；面板状态行显示当前来源（`托管版 v…`、`已接管本机安装 v…`、`本机安装 v…`、`自定义路径`、`npx 回退`、`未安装`）、锁定版本 `v…` 与完整性标签（`npm 锁定版`、`SHA-512 校验`、`SHA-256 校验`、`官方 HTTPS 下载`）。
- **Antigravity 官方 `agy` CLI 1.6.4**：托管安装下载 Google 官方 `agy` CLI，锁定 `1.6.4`。Windows 为单文件 `.exe`（槽位入口 `agy.exe`，原生执行），macOS / Linux 为 `tar.gz` 归档（归档内入口 `./antigravity`）。下载流式校验 SHA-512，不一致时任务失败、错误码为 `SHA512_MISMATCH` 并清理 staging 临时目录。`dsh-acp-adapter` 的 `assets/registry/registry.json` 与 `assets/registry/executables.json` 中 `antigravity-acp` 已同步切换为官方 `agy` CLI 1.6.4；隔离账号登录（`agy login --no-browser`）、状态（`agy login --status`）、配额（`agy usage --json`）与 ACP（`agy acp`）统一使用同一解析出的可执行文件。「Antigravity 账号」弹窗顶部与 `AddProviderDialog` 都展示该管理面板，安装、切换或卸载后自动刷新账号状态并重投影 `projectGoogleAcp`；`registerGoogleAgent` 按请求实时调用 `resolveAgy()`，无需重启即可热切换。
- **本机已安装 CLI 默认静默接管**：当本机已安装官方 CLI 且尚未安装托管版时，界面默认静默接管本机安装：来源徽标显示 **已接管本机安装 vX.Y.Z**，下方以中性信息条展示本机路径与版本，不显示冲突警告；同时提供次级按钮 **改用独立托管版（vX.Y.Z）**。点击后直接以 `takeover` 动作把注册表锁定版安装到 `$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/`，不修改本机 CLI 与已有账号；成功提示为「已开始改用独立托管版。」或「已切换到独立托管版。」。后端裸 `install` 动作仍保留 HTTP 409 `SYSTEM_CONFLICT`（附 `systemPath`、`systemVersion`）防误覆盖：仅当直接调用裸安装接口命中本机已安装时才触发确认；正常界面入口点击次级按钮直接走 `takeover`，不经过该 409。
- **隔离目录**：客户端写入 `$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/`，活动槽位由 `<providerDir>/active.json` 原子切换，来源偏好与待清理槽位记录在 `$DSH_HOME/provider-agent-clients/state.json`。该目录与 `$DSH_HOME/provider-agent-auth/` 账号目录分离；升级、接管与卸载不读取、不复制也不删除登录态，不修改本机 CLI 或 `PATH`。
- **安装与升级**：未安装托管版且本机也没有官方 CLI 时点击 **安装客户端（v<锁定版>）**，任务面板显示阶段、进度百分比与日志，可点 **取消**。已安装托管版后：托管版本与锁定版本不同时显示 **更新到锁定版**；npm 包提供 **升级到最新版**（安装 `<包>@latest`）；二进制包（含 Antigravity）只接受锁定版，`target: 'latest'` 返回 HTTP 400 `TARGET_UNSUPPORTED`。同一提供商同一时刻只允许一个任务，重复提交返回 HTTP 409 `JOB_IN_PROGRESS`。
- **系统版与托管版共存**：安装托管版后来源偏好为 `managed`；系统版与托管版同时存在时，可在 **切回系统安装** 与 **切回托管版** 之间切换；点击 **卸载托管版** 只删除 `active.json` 与托管版本槽位，不删除账号登录目录或本机 CLI；卸载后如本机仍有安装则回落为「已接管本机安装」。来源切换、安装 / 升级成功或卸载后，Grok Build、外部 Agent 或 Antigravity（`google-ai-plan` → `projectGoogleAcp`）的 `dsh-acp-adapter` profile 自动重投影。
- **完整性校验**：`google-ai-plan` 强制校验 SHA-512，不一致时任务失败并记录错误码 `SHA512_MISMATCH`；`amp`、`muse-code` 与支持平台上的 `kiro` 提供 `sha256`，不一致时任务失败并记录错误码 `SHA256_MISMATCH`；`devin` 与 `junie` 当前上游未提供哈希，面板标注 **官方 HTTPS 下载**（`integrityMode: 'https-only'`），仍仅从注册表声明的官方 HTTPS 主机下载。下载同时计算 `sha256` 与 `sha512`，并写入 `active.json`、任务结果与日志（状态对象的 `managed.sha512`）。二进制下载单文件上限 512 MiB、超时 180000 ms、最多 5 次重定向；ZIP / tar.gz 在解压前逐条目检查路径穿越与绝对路径（错误码 `UNSAFE_ARCHIVE_ENTRY`），单文件 `.exe` 校验入口文件名后直接安装到槽位。
- **Windows 文件占用**：旧版本槽位暂时无法删除时，安装/升级仍完成并切换 `active.json`，旧槽位名记入 `pendingCleanupSlots` 且 `pendingCleanup: true`；面板显示「旧版本等待释放，将在空闲后清理」，点击 **重新检查**（`refresh`）或带 `?refresh=1` 重新取状态时再次尝试删除；Host 启动与每次状态查询会清理不属活动任务的 `staging-*` 临时目录。
- **平台差异**：`kiro` 在 Windows 上没有官方原生包，面板显示「当前平台 windows-x86_64 没有 Kiro CLI 的官方分发包（注册表仅提供 darwin-aarch64 / darwin-x86_64 / linux-aarch64 / linux-x86_64 / linux-aarch64-musl / linux-x86_64-musl）」，不显示安装按钮；可继续使用系统 `kiro-cli` / `kiro`，或改在 macOS / Linux 使用托管安装。Antigravity 的官方包覆盖 `windows-x86_64`、`windows-aarch64`、`darwin-aarch64`、`darwin-x86_64`、`linux-x86_64`、`linux-aarch64`：Windows 为单文件 `agy.exe`，macOS / Linux 为 `tar.gz` 内 `./antigravity`；其余二进制按注册表在支持平台提供对应包。
- **接口**：界面通过 `GET /api/provider-agent-clients`（加 `?refresh=1` 重新检查系统版本并重试清理）读取 12 家状态与任务，状态行含 `systemAdopted` 与 `managed.sha512`；通过 `POST /api/provider-agent-clients` 提交 `{ action, provider, ... }`，动作包括 `refresh`、`cancel`、`install`、`takeover`、`upgrade`（`target: 'locked' | 'latest'`）、`uninstall`、`use-system`、`use-managed`。错误响应形如 `{ ok: false, code, error }`；裸 `install` 命中本机已安装返回 HTTP 409 `SYSTEM_CONFLICT`，已有任务为 HTTP 409 `JOB_IN_PROGRESS`，已有托管版时普通 `install` 返回 HTTP 409 `ALREADY_INSTALLED`，未安装时 `upgrade` / `use-managed` 返回 HTTP 409 `NOT_INSTALLED`，哈希不一致使任务失败并记录错误码 `SHA512_MISMATCH` / `SHA256_MISMATCH`。

**一次性子代理后备（`grok_subagent` / `google_ai_plan_subagent`）**

除原生主 Agent 外，插件同时随包启用 `provider-agents`、`tool-provider-agents-grok` 与 `tool-provider-agents-google` 组件，提供无父历史、单次执行的轻量委派工具作为后备（默认 `--no-subagents`，单次默认超时 1800000 ms）；在设置页底部可点击 **测试 Grok Build** 运行最小验证。

### 第四步：查看所有账号的用量与配额

**在会话侧栏查看**

1. 打开任意对话，在右侧会话面板找到 **用量与余额**（面板可见时每 15 秒自动轮询刷新），顶部可在 **今日 / 7 天 / 总计** 三个窗口间切换（自动记忆当前选择）。
2. 每个模型提供商与 Agent 提供商独立分组，每个账号占一行，展示进度条、当前状态、所选窗口的真实总 Token / 输入 / 输出、14 天趋势柱与请求/失败统计。
3. 把鼠标移到任意账号行，卡片在分组左侧展开，显示账号与提供商、当前状态、5 小时/每周/每月等配额窗口百分比、重置倒计时、按本地时区显示的绝对重置时间，以及当前窗口的精确总 Token、未缓存输入、缓存读取/写入（非零时展示）、输出 Token、请求（或提示轮次）、失败数与按模型统计的前 6 项（超过 6 个模型时其余汇总为「其他模型」）。
4. 鼠标移开后卡片收起，不会切换当前账号或改动配置。

**在设置页集中查看**

打开 **设置 → 用量与余额** 可查看同一份快照。点击 **刷新余额** 会向各上游接口或官方 CLI 实时查询余额与配额；本地账本的 Token 与请求数由插件自动累计，不依赖手动刷新。10 家声明式外部 Agent 的余额适配器直接报告不可用，刷新后配额区域仍显示「余额不可用」，本地 Token、请求与失败统计继续累计。

### 第五步：按提供商百分比调整自动压缩阈值

1. 打开 **设置 → 提供商**，找到 **自动压缩阈值** 区域。
2. 调整 **全局触发比例**（1–100%，默认 80%）。
3. 在下方的 **提供商阈值** 统一列表中，为需要单独控制的 DSH 原生模型提供商打开开关并填写整数百分比；未开启百分比开关的行继承全局比例。
4. 对 Antigravity 或 Grok Build，先决定是否打开 **覆盖外部 Agent 默认阈值**。默认关闭时它们使用自身默认值；打开后，不设置单独百分比就继承全局比例，再打开该行的独立百分比开关并填写整数才使用提供商单独值。主开关改变的是外部 Agent 启动环境，下一次新会话或恢复新进程才生效；已经运行的进程需重启才使用新配置。
5. 10 家声明式外部 Agent（GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI 等）不出现在 **提供商阈值** 列表中，也没有覆盖开关；它们始终使用各自厂商默认压缩策略，插件不向其启动环境写入任何阈值变量。

## 常见问题

### 安装后用量一直是 0？

确认请求使用的是本插件纳管的模型提供商或 Agent 提供商，且请求发生在安装之后。插件不回填历史记录；发起第一次真实请求或提示后对应账号行即开始累计。

### 明明有备用账号，为什么没有自动切换？

检查三个条件：1) **账号自动切换** 是否开启，且当前错误码在勾选范围内；2) 失败是否发生在模型尚未输出任何内容之前（已开始输出后的错误不重试）；3) 备用账号是否已配置有效凭据且未超过最大切换次数。切换成功后当前账号指向新账号，它不是逐请求轮询。**新会话负载均衡** 是独立开关：打开且至少 2 个就绪账号时，ChatGPT 在新会话按持久化游标分配凭据，Agent 在新 ACP 进程启动时轮换账号；它不会改变自动换号的错误码或跳数，也不会让 `llm-pi-ai` API Key 路由按请求轮换。Agent 的已运行进程不会在失败后自行改投另一账号，需依赖 ACP 会话恢复或在下次新会话中选择其他账号。

### 为什么显示「余额不可用」或「用量不可用」？

余额和配额窗口依赖对应服务商接口或官方 CLI 查询。接口未公开、当前凭据无权限、网络异常或上游限流时页面会明确显示不可用，不编造数字；本地账本的 Token 和请求统计不受影响。新增 10 家外部官方 Agent 统一显示「余额不可用」：插件没有为它们实现额度查询，只累计本地 Token、请求与失败数。

### 添加了外部 Agent，但显示「未检测到 CLI」或一直「未登录」？

- **未检测到 CLI**：优先在卡片的托管客户端面板点击 **安装客户端（v<锁定版>）**，由插件把官方客户端装到 `$DSH_HOME/provider-agent-clients/`；也可继续使用系统安装。系统查找读取 `PATH`，并查看 Windows 的 `%LOCALAPPDATA%\Microsoft\WinGet\Links`、`%APPDATA%\npm`、`~/.local/bin`，以及 macOS / Linux 的 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`。5 家提供 `npx` 回退（GitHub Copilot、CodeBuddy / WorkBuddy Code、Qoder CLI、Auggie CLI、Factory Droid），回退时才需要本机有 `npx`；Kiro CLI、Devin CLI、Amp、JetBrains Junie、Muse Code 5 家必须使用托管版、系统官方 CLI，或在「自定义命令路径」中填写可执行文件路径或命令名后点击「保存路径」或「添加并启用」。Windows 上的 Kiro CLI 没有托管包，只能使用系统安装或改在其他平台托管。
- **未登录或需要新增账号**：展开「管理账号」点击 **添加账号**，或对已有账号点击 **登录 / 重新登录**。插件会以该账号的隔离目录启动官方登录前置流程：GitHub Copilot、Factory Droid、Muse Code 显示设备码与登录链接；Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp 打开官方浏览器登录；CodeBuddy / WorkBuddy Code 先选择微信、Google/GitHub、iOA 或企业域名，再在 ACP 流程中完成认证；JetBrains Junie 显示带隔离环境变量的终端命令，复制执行后等待凭据出现。登录成功后弹窗自动刷新，认证期间可取消；若同一公开账号已存在，会显示「已添加过」并清理临时目录。插件只检查官方 CLI 写下的标记文件是否存在且非空，并读取白名单公开身份字段，不读取或保存明文令牌。
- **握手失败**：检查官方 CLI 是否已登录、是否支持 ACP 子命令、自定义命令路径是否正确；握手是真实的 ACP `initialize` 请求，超时 15000 ms。
- **托管安装失败或停在某个阶段**：查看任务面板的阶段、错误码与日志，常见错误码为 `NPM_INSTALL_FAILED`、`NPM_VERIFY_FAILED`、`DOWNLOAD_FAILED`、`DOWNLOAD_TIMEOUT`、`DOWNLOAD_TOO_LARGE`、`SHA512_MISMATCH`、`SHA256_MISMATCH`、`UNSAFE_ARCHIVE_ENTRY`、`PLATFORM_UNSUPPORTED` 或 `JOB_IN_PROGRESS`。任务运行中可点 **取消**，取消会中止下载或终止子进程并清理 `staging-*` 临时目录。本机已安装同名 CLI 时默认直接静默接管，状态徽标显示「已接管本机安装 vX.Y.Z」；需要独立版本时点击次级按钮 **改用独立托管版（vX.Y.Z）**。

### 本机已安装官方 CLI 时为什么显示「已接管本机安装」？会覆盖本机 CLI 吗？

不会覆盖。系统安装检测复用与启动解析相同的查找逻辑（`PATH`、标准安装目录，Grok Build 另查 `~/.grok/bin`，Antigravity 另查官方安装位置）。检测到本机已安装官方 CLI 且没有托管版时，界面默认静默接管本机安装：来源徽标显示 **已接管本机安装 vX.Y.Z**，下方中性信息条展示本机路径与版本，不显示冲突警告，也不改写本机 CLI 或账号。需要版本隔离时点击次级按钮 **改用独立托管版（vX.Y.Z）**：界面直接发送 `takeover`，把注册表锁定版安装到 `$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/` 并切换为托管来源，本机 CLI 保持不变；之后可用 **切回系统安装** 恢复使用本机版本。

后端裸 `install` 动作仍保留 HTTP 409 `SYSTEM_CONFLICT`（附 `systemPath`、`systemVersion`）防误覆盖：只有直接调用裸安装接口且命中本机已安装、又没有使用 `takeover` 时才返回该 409 并要求确认；正常界面入口点击次级按钮直接走 `takeover`，不经过该 409。`uninstall` 只移除 `active.json` 与托管版本槽位（被占用的旧槽位进入 `pendingCleanup`），不会删除本机 CLI 或 `$DSH_HOME/provider-agent-auth/` 中的账号；卸载后如本机仍有安装，来源回落为已接管本机安装。

### 托管客户端装在哪里？会删除我的登录态吗？

在 `$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/`，活动槽位由 `<providerDir>/active.json` 指向；来源偏好与待清理槽位在 `$DSH_HOME/provider-agent-clients/state.json`。这与 `$DSH_HOME/provider-agent-auth/` 账号目录完全分离，升级、接管、卸载都不读取、不复制也不删除登录态；官方 CLI 的登录文件仍由它自己管理。

### 为什么 Kiro CLI 在 Windows 上不能安装托管客户端？

`kiro` 的官方注册表只提供 `darwin-aarch64`、`darwin-x86_64`、`linux-aarch64`、`linux-x86_64`、`linux-aarch64-musl`、`linux-x86_64-musl` 二进制包，Windows 上没有官方原生包，状态接口返回 `platformSupported: false` 与 `unsupportedReason`，界面不显示安装按钮。Windows 用户可继续使用系统安装的 `kiro-cli` / `kiro`，或改在 macOS / Linux 安装托管版。

### Antigravity 的托管客户端安装的是什么？会与登录、配额或 ACP 使用不同程序吗？

Antigravity（`google-ai-plan`）的托管安装下载 Google 官方 `agy` CLI，锁定 `1.6.4`：Windows 为单文件 `.exe`（槽位入口 `agy.exe`），macOS / Linux 为 `tar.gz` 归档（归档内入口 `./antigravity`），强制流式 SHA-512 校验，不一致时任务失败并记录错误码 `SHA512_MISMATCH`。`dsh-acp-adapter` 的 `assets/registry/registry.json` 与 `assets/registry/executables.json` 中 `antigravity-acp` 已同步切换为官方 `agy` CLI 1.6.4；隔离账号登录（`agy login --no-browser`）、状态（`agy login --status`）、配额（`agy usage --json`）与 ACP（`agy acp`）统一使用 `resolveAgy()` 解析出的同一个可执行文件。安装、切换或卸载后「Antigravity 账号」弹窗与 `AddProviderDialog` 的客户端面板自动刷新账号状态并重投影 `projectGoogleAcp`，`resolveAgy()` 按请求实时解析，无需重启即可在托管版与本机安装之间热切换。

### 为什么有的托管客户端只标注「官方 HTTPS 下载」？

`google-ai-plan` 的注册表条目带 `sha512`，下载后强制校验，不一致时任务失败并记录错误码 `SHA512_MISMATCH`；`amp`、`muse-code` 与支持平台上的 `kiro` 带 `sha256`，不一致时任务失败并记录错误码 `SHA256_MISMATCH`；`devin` 与 `junie` 的上游条目当前没有任何哈希，无法做哈希比对，因此 `integrityMode` 为 `https-only`：仍只允许注册表声明的官方 HTTPS 主机及 GitHub Release 重定向主机、最大 512 MiB、180000 ms 超时、最多 5 次重定向。所有二进制下载都会同时计算 `sha256` 与 `sha512`，并把实际值记入 `active.json`、任务结果与日志（状态行 `managed.sha512`）。所有 ZIP / tar.gz 在解压前都会检查路径穿越与绝对路径（`UNSAFE_ARCHIVE_ENTRY`）。

### 为什么 10 家外部 Agent 没有配额条？可以用 Claude Code 吗？

插件为 10 家外部 Agent 注册的余额适配器直接报告不可用（官方 CLI 没有插件可调用的独立额度查询命令），因此只展示本地 Token、请求与失败统计，不编造配额数字；Antigravity 仍通过 `agy usage --json` 查询配额。自定义 ACP Agent 不提供内置额度查询，且当前 `ACP_USAGE_PROVIDERS` 只包含 12 家内置 Agent，代理写出的自定义 ID 用量事件不会进入本地账本；自定义 Agent 的握手测试只验证 ACP `initialize`，不衡量额度。另按 MITNC-1.0（MIT + NO CLAUDE）许可与项目边界，本插件**永久不适配 Claude Code（`claude` / `claude-acp`）**：`external-agents.js` 的 `FORBIDDEN_AGENT_PROVIDER_IDS` 会拒绝这些 ID，`/api/provider-external-agents` 返回 HTTP 400；客户端管理器的 `FORBIDDEN_CLIENT_PROVIDER_IDS` 对同一组 ID 返回 HTTP 400 `FORBIDDEN_PROVIDER`，12 家可托管客户端中不包含 Claude。自定义 Agent 的 ID、名称、启动命令或 `acpArgs` 含 `claude` / `anthropic`（大小写不敏感）时，保存、更新、握手测试与状态加载均拒绝。

### 为什么没有 Gemini CLI、Qwen Code、Cursor Agent、OpenAI Codex 的 Agent 提供商？

归属原则：能使用 API Key 或模型直连的走模型提供商（如 OpenCode Go、ChatGPT 订阅、Qwen Token Plan）；只有不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的才走 Agent 提供商。具体到这 4 家：`gemini-cli`——个人 Google AI Plan 已于 2026-06-18 迁至 Antigravity（内部 ID `google-ai-plan`），Gemini API Key 走模型提供商 `google`；`qwen-code`——免费 OAuth 已停，走模型提供商 `qwen-token-plan` API Key；`cursor`——已与 Grok Build 合并，由 `grok-build` 覆盖；`codex`——ChatGPT OAuth 订阅已由模型提供商 `chatgpt` 直连覆盖。这 4 个 ID 不在 Agent 提供商注册表与目录中，`/api/provider-external-agents` 以 HTTP 400 拒绝。插件对 Agent 提供商的展示名称统一使用 **Antigravity**（内部 provider ID 仍为 `google-ai-plan`）。

### 账号状态为什么是红色？何时恢复？

红色表示上游返回的限流、额度耗尽或不可用状态。到达窗口重置时间后，界面会将该缓存窗口重置为新的 `0%` 周期；成功请求、手动 **刷新余额** 或后台探测取得全部窗口低于上限后，也会自动清除早于该时刻的限流/额度错误标记。凭据被拒绝等非额度错误会继续保留提示。

### 怎样安全移除账号或提供商？

移除前先关闭使用该账号的会话或等待请求结束：运行中的 Agent 代理进程写入 `$DSH_HOME/provider-active-leases/*.json` PID 租约，Host 对模型与一次性子代理的流式请求保留在途计数；`remove-account`、`remove-provider` / `disable` 命中任一来源时返回 HTTP 409 `{ ok: false, code: 'ACCOUNT_IN_USE', inUse: true, count }`，不删除账号、提供商或隔离目录。移除当前默认账号或最后一个账号时，界面会说明将切换到哪个账号或提供商将停用，并要求点击 **确认移除**。模型账号删除前由前端请求 `/api/provider-accounts-in-use`，命中时在删除弹窗内显示同样的使用中提示；其移除弹窗仍会询问是否同时删除 DSH credential store 中的密钥，不勾选时密钥保留。移除 10 家外部 Agent 或自定义 ACP Agent 的自建隔离账号会清理 `$DSH_HOME/provider-agent-auth/` 下的对应目录；本机静默接管的账号只从插件隐藏，不改动官方 CLI 凭据；位于该目录之外的自定义目录不由插件删除。托管客户端面板的 **卸载托管版** 与账号清理相互独立：只删除 `$DSH_HOME/provider-agent-clients/<providerId>/active.json` 与托管版本槽位，不删除 `provider-agent-auth/` 账号目录、系统 CLI 或 Provider Hub 中的提供商条目；旧槽位暂时无法删除时记入 `pendingCleanupSlots` 并在后续刷新时重试。

### 模型名称看起来是旧的，或者官方新模型没出现？

目录提供商的模型 ID、名称与能力来自 DSH 内置静态目录。本插件为 OpenCode Go 的 `deepseek-v4.1-flash` 修正了显示名称（`DeepSeek V4.1 Flash 1214`）；新模型 ID 需等待 DSH 更新内置目录，或先通过自定义端点手动接入。

### 模型列表怎么批量添加、搜索或移除？

添加预置端点、添加自定义兼容端点和编辑已有模型提供商时，模型列表都使用 `ModelListEditor`，不再使用多行文本框。每行可勾选或点 `×` 移除；列表超过 6 项时出现搜索框；「全选 / 取消全选」作用于当前筛选出的行；「清空」移除全部行；底部输入框支持逗号、空格或换行分隔的多个模型 ID，点「添加」或按回车加入并勾选，重复 ID 只重新勾选。探测到的模型会合并进列表并默认勾选，已取消勾选的既有行保持取消。目录提供商可用 **恢复内置目录** 撤销模型覆盖；每行预置提供商的 **编辑** 可改显示名称、覆盖或清空 `baseURL`、探测/覆盖模型或从窗口底部移除提供商。

### 市场页面显示的版本和 Release 不一致？

插件市场索引同步存在延迟，可核对条目版本号或直接通过上方 GitHub Release 链接安装更新，完成后完整重启 DSH。

## 隐私与数据安全

| 数据 | 存放位置 | 说明 |
|---|---|---|
| API Key 明文 | DSH 的 credential store | 由 DSH 保存；插件配置只记录凭据引用名，界面不回显完整 Key。 |
| ChatGPT / 组织版 Gemini OAuth 令牌 | DSH 的 credential store（每账号独立令牌包） | 含访问/刷新令牌与过期时间，到期前自动刷新，不写入用量账本，不返回浏览器页面。 |
| Agent 提供商官方登录态（`agy`、`grok`、10 家外部官方 Agent 与自定义 ACP Agent） | 官方 CLI 自身目录或隔离目录（10 家与自定义 ACP 的隔离账号默认位于 `$DSH_HOME/provider-agent-auth/<providerId>/<accountId>`） | 完全归官方 CLI 持有与刷新，本插件不读取、复制、保存或转发其明文令牌。对 10 家插件仅检查标记文件是否存在且非空，并读取白名单公开身份字段用于重复检测与展示（`identityKey`、公开用户名等，不读取令牌）；GitHub Copilot 另外读取 `config.json` 中的公开用户名。自定义 ACP Agent 的令牌与登录文件同样由该 CLI 管理，插件不提供其登录自动化。历史 `GROK_BUILD_OAUTH` 不再读取。 |
| 外部官方 Agent（10 家）与自定义 ACP Agent 配置 | `$DSH_HOME/provider-external-agents.json` | 保存启用状态、自定义命令、`custom` 条目的名称/说明/ACP 启动参数/静态环境变量/登录提示/隔离模式、活动账号、账号标签、公开 `identityKey`、隔离目录路径、`usageRef`、`loadBalance` 与 `managedRouteKeys`；不保存令牌、API Key 或登录进程输出；`staticEnv` 由用户填写并原样保存，可能包含用户主动配置的敏感值。 |
| 负载均衡游标 | `$DSH_HOME/provider-load-balance.json` | 只保存 `version`、按提供商 ID 的整数 `cursors` 与 `updatedAt`；ChatGPT 的会话绑定只保存在 Host 内存（LRU 最多 4096 条），不保存凭据或会话内容。 |
| 活跃账号租约 | `$DSH_HOME/provider-active-leases/*.json` | 只保存 `providerId`、`accountId`、`pid` 与 `startedAt`，用于阻断使用中账号/提供商的删除；代理正常退出时删除，扫描时清理失效 PID 与损坏文件。Host 在途请求计数只在内存中。 |
| Agent 托管客户端（12 家） | `$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/`、`<providerDir>/active.json` 与 `$DSH_HOME/provider-agent-clients/state.json` | 只存官方 npm 包或官方 HTTPS 二进制（含 Antigravity 官方 `agy` CLI 1.6.4）、活动槽位、来源偏好与待清理槽位；与 `$DSH_HOME/provider-agent-auth/` 账号目录分离，不保存账号令牌、密码或 API Key。 |
| 用量账本 | `$DSH_HOME/storages/provider-accounts/usage.json`（12 家内置 Agent 的 ACP 事件先写入 `$DSH_HOME/storages/provider-accounts/acp-pending/*.json`，读取用量快照时被取出并删除；自定义 Agent 的事件当前被允许名单拒绝，不进入账本） | 仅存本机，按 90 天滚动保留；记录请求、失败、Token 与配额快照，不含密钥或令牌。 |
| 提供商与账号配置 | 当前 profile 的 `cordis.patch.yml` 与 `$DSH_HOME/provider-*-accounts.json`、`$DSH_HOME/provider-external-agents.json` | 仅保存名称、标签、凭据引用名、隔离目录路径与自动换号/压缩规则；外部 Agent 状态文件不保存令牌。 |
| 余额与配额查询 | 插件直接请求对应服务商接口或调用本地官方 CLI | Antigravity 通过登录、配额与 ACP 共用的 `agy` 可执行文件执行 `agy usage --json`；10 家外部 Agent 不发起额度查询，余额适配器直接报告不可用。无向作者服务器上传账号数据的遥测逻辑。 |

公开提问或提交截图前，请自行隐藏邮箱、账号名、余额、Token 数、密钥、设备码与本地路径。本文全部动图均由渲染脚本从零绘制，使用 `example.com` 保留域名与虚构数字，不含任何真实账户数据。

## 更多文档

- 开发者、协议细节、数据结构与测试说明见 [开发与技术参考](https://github.com/sirnple/dsh-provider-hub/blob/main/plugin/DEVELOPMENT.md)。
- 更新日志与安装包见 [GitHub Releases](https://github.com/sirnple/dsh-provider-hub/releases)。
- 问题反馈请使用 [GitHub Issues](https://github.com/sirnple/dsh-provider-hub/issues)，提交前请先脱敏日志与截图。

MITNC-1.0（MIT + NO CLAUDE License，source-available，非 OSI 开源），见 [LICENSE](LICENSE)。
