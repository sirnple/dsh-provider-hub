# dsh-provider-hub · 提供商

给 DeepSeek Harness（DSH）用户用的 **模型提供商 + Agent 提供商** 统一管理插件。

本插件围绕两个核心能力设计：

1. **统一用量与配额展示**：把你所有的模型提供商与 Agent 提供商账号集中到一处，在 DSH 内置会话侧栏悬停即可查看每个账号的配额进度条、余额、重置倒计时与今日 Token / 请求统计，同时支持多账号切换、额度耗尽自动换号与按提供商百分比配置自动压缩阈值。
2. **让不支持反代的官方 Agent 无缝接入 DSH**：不少订阅制 AI 工具只面向官方 CLI 开放，且上游禁止第三方反向代理或提取转发令牌。本插件将 ACP 适配器声明为必需 npm 依赖并由 Provider Hub 的 bundle patch 自动挂载，直接调用官方 CLI 的原生协议将它们作为 **Agent 提供商** 接入 DSH 主会话——**不用搭反代网关，也不提取明文令牌**，在 DSH 里就能直接使用（当前支持 **Antigravity / `agy`** 与 **Grok Build**）。

## 支持的两类提供商

| 类别 | 适用服务 | 接入方式 | 典型示例 | 共同能力 |
|---|---|---|---|---|
| **模型提供商（Model Providers）** | 开放 API Key、兼容端点或官方订阅模型接口的服务 | `llm-pi-ai` 路由，或内置订阅 OAuth（不需额外本地网关） | OpenAI、Anthropic、DeepSeek、OpenCode Go、OpenRouter、华为云 MaaS、自建兼容端点、ChatGPT 订阅 | 多账号管理、一键切换、失败自动换号、按提供商百分比自动压缩、统一用量与配额展示 |
| **Agent 提供商（Agent Providers）** | 不开放标准模型 API，或**上游禁止反代**的官方订阅制 Agent CLI | 必需 npm 依赖 `@sirnple/dsh-acp-adapter` 经 bundle patch 自动挂载 + 官方 CLI 原生 ACP 协议直连（无需反代，不读取明文令牌） | **Antigravity（`agy` / Google AI Plan）**、**Grok Build** 等官方 ACP Agent CLI | 直接作为 DSH 主 Agent 运行、同会话切换模型、会话交接、调用 DSH 原生工具、多账号隔离目录、按提供商百分比压缩投影、统一用量与配额展示 |

## 你会在什么时候需要它

### 场景一：账号散落各处，不知道哪个还能用、今天用了多少

无论是 API Key 模型提供商、订阅制模型还是外部 Agent 提供商，账号一多最麻烦的就是「现在该用哪一个」：5 小时窗口是不是快满了？每周额度重置了没有？备用账号今天失败了几次？以前只能分别打开各家控制台查看。

插件把所有受管模型提供商与 Agent 提供商统一收纳进 DSH 内置会话侧栏与「设置 → 用量与余额」，按提供商分组、按账号分行显示：

- 配额窗口进度条、已用百分比、重置倒计时与本地重置时间；
- 今日总 Token、输入 Token、输出 Token、请求数（或 Agent 提示轮次）与失败数；
- 可用、已限流、额度已用尽等账号状态（额度恢复或窗口重置后自动清除历史告警）；
- 服务商提供余额接口时显示预付余额、赠送额度或充值余额。

把鼠标移到会话侧栏的账号行，完整用量卡片会在面板左侧打开，不遮挡账号列表：

![动图：鼠标移到账号行后，左侧展开用量卡片，显示 5 小时与每周额度、重置时间和今日 Token、请求统计](assets/guide/usage-hover.gif)

*动图是用虚构账号和虚构数字重新绘制的界面示意，不包含任何真实账号截图、邮箱、密钥、余额或用量；实际界面以安装的版本为准。*

### 场景二：订阅了官方 Agent，但上游不让反代，想直接在 DSH 里用

越来越多订阅制产品不再开放通用 API Key，并且上游会封禁第三方反代或非官方 OAuth 客户端。如果只为了把它们接进 DSH 而自行搭反代、抓包转发，既不稳定也容易触发封号风险。

本插件通过 **Agent 提供商** 架构解决这个问题：将 `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.6` 声明为必需 npm 依赖并由 bundle patch 自动挂载，安装 Provider Hub 时由 npm 同时装入该包，让官方 CLI 以自身原本的登录态和原生 ACP 协议直接运行，把能力映射到 DSH 主会话。下面以 **Antigravity（`agy`）** 与 **Grok Build** 为例说明效果：

![动图：免反代接入官方 Agent 提供商示例，在 DSH 主会话中通过模型菜单使用 Antigravity (agy) 与 Grok Build，支持同会话切换模型、会话交接与统一用量记账](assets/guide/main-agent.gif)

*动图是用虚构账号和虚构数字重新绘制的界面示意，不包含任何真实账号截图、邮箱、密钥、余额或用量；实际界面以安装的版本为准。*

- **无需反代、不碰明文令牌**：登录态完全保存在官方 CLI 自己的目录中（如 `agy` 的隔离目录、`grok` 的 `GROK_HOME/auth.json`），插件只负责启动配置投影、多账号目录切换与用量统计。
- **同会话具名切换模型**：在同一个 ACP 主会话内即可切换模型而不丢上下文（例如 Antigravity 的 `gemini-4-neon` ↔ `gemini-4-carbon`，Grok Build 的 `grok-4.7-build-fast` ↔ `grok-4.7`）。
- **会话交接与断线恢复**：从普通模型提供商会话切到 Agent 提供商时，可选择 **交接会话**（生成可编辑摘要，并通过 `handoffHistoryTool: true` 允许接收方按授权查阅交接前已完成轮次）。审批超时断线后，直接恢复 Goal 即可自动重连并恢复原会话，不需要先发一条手动消息。
- **原生接入 DSH 工具链与成员树**：Antigravity 启动时启用 `DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS=1`，由适配器为当前连接精确放行 `mcp(dshteam_<nonce>/*)` 并在桥关闭时移除；Grok Build 启动时设置 `GROK_SUBAGENTS=0` 与 `--allow "MCPTool(dshteam_*__*)"`，使委派经 DSH MCP `subagent` 进入 DSH 成员树与共享任务。
- **统一用量与压缩策略**：Agent 提供商的提示轮次、Token、配额窗口（如 `agy usage --json`）同样汇总到「用量与余额」。DSH 原生模型提供商使用全局与单独百分比；Antigravity 和 Grok Build 各自有默认关闭的外部默认阈值覆盖开关，开启后才接收 DSH 的全局或单独百分比。

### 场景三：同一模型提供商有多个账号或多种来源，额度用完不想手改配置

DSH 的一条 `llm-pi-ai` 模型路由通常只认一个凭据引用，换 Key 或切备用账号要手改配置。同时你可能还有自建兼容端点、公司网关或此前手工配好的路由。

在 **设置 → 提供商** 中可以集中管理全部模型提供商：

- **多账号与一键切换**：同一提供商下保存任意多个账号（各自独立标签、备注与凭据引用），点一下切换当前账号，下一次请求立即生效，无需重启。
- **失败自动换号**：开启「账号自动切换」后，若一次请求在**尚未产出任何内容之前**因 `QUOTA`、`AUTH`、`INVALID_CREDENTIAL` 或 `MISSING_CREDENTIAL` 失败，插件自动切换至下一个可用账号重发（默认单请求最多 2 跳），并把每次尝试记在真正处理它的账号名下。
- **多来源统一接入**：支持 DSH 内置目录提供商（API Key）、自定义 OpenAI / Anthropic 兼容端点（支持探测模型或留空待填）、ChatGPT 订阅 OAuth 多账号，以及一键导入已在 DSH 中手工配置的 `llm-pi-ai` 路由（纳管时不改动原密钥和路由）。

### 场景四：长对话自动压缩触发时机不合适

上下文快满时，DSH 或外部 Agent CLI 会自动压缩较早对话。本插件在 **设置 → 提供商** 中提供统一的**纯百分比**自动压缩阈值控制：

- **全局触发比例**：上下文窗口的 `1–100%`（默认 `80%`），作为 DSH 原生模型提供商的缺省触发点。外部 Agent Provider 只有在打开自己的覆盖开关且未设置独立百分比时才使用它。
- **提供商阈值**：所有模型提供商（`providerOverrides`）与 Agent 提供商（`agentProviderOverrides`）共用同一个列表。原生提供商每行一个独立百分比开关，关闭的行继承全局比例。外部 Agent 行首先有一个默认关闭的「覆盖外部 Agent 默认阈值」开关：关闭时完全不发送 DSH 百分比，也不让 DSH 原生压缩 wrapper 替它按全局值压缩。
- **外部 Agent 的三档取值**：主开关关闭时使用外部 CLI 自己的默认阈值；主开关开启且提供商单独开关关闭时使用全局百分比；两者都开启时使用提供商单独百分比。外部 Agent 的单独百分比在主开关关闭时仍保留，重新打开即可继续使用。
- 原有的固定 token 模式、`thresholdTokens` 及按单个模型覆盖的 `modelOverrides` 已移除，历史数字型配置会在插件加载时自动迁移为仅保留百分比的策略。
- 模型提供商的设置在下一次压力检查即时生效；Agent 提供商的百分比自动投影到各自启动环境，供新启动或恢复的会话使用（已运行进程保持启动时的值）：
  - **Antigravity（`agy` / Google AI Plan）**：主开关开启时投影为 `AGY_CLI_AUTO_COMPACT_OVERRIDE="<提供商或全局百分比>%"`。关闭时启动配置写入空标记，`agy-acp-proxy.js` 在启动官方 CLI 前删除该变量，因此不会继承 Host 的同名设置，也不会再写入过去的 `100%`。
  - **Grok Build**：主开关开启时投影为 `GROK_AUTO_COMPACT_THRESHOLD_PERCENT="<提供商或全局百分比>"`。关闭时同样写入空标记，由 `grok-acp-proxy.js` 在启动官方 CLI 前删除，交给 Grok 自身默认值。

## 使用前先了解这些边界

- **同一模型路由同一时刻只有一个活跃账号。** 自动切换是失败后的顺次重试，不是并发负载均衡，也不是按会话分配不同 Key。
- **自动换号只处理允许重试的失败。** 默认范围为 `QUOTA`、`AUTH`、`INVALID_CREDENTIAL`、`MISSING_CREDENTIAL`，最多 2 跳；回复已经开始输出后的错误不会中途重发，避免内容重复。
- **用量是本机插件账本。** 只统计安装并纳管之后的请求，不回填历史；服务商的余额与配额窗口以对应上游接口或官方 CLI 上报为准。
- **Agent 提供商按单次提示记账。** 以 Antigravity（`agy`）与 Grok Build 为例，每次 `session/prompt` 计一次请求；厂商内部自行发起的多步模型调用或重试不单独计数。Google AI Plan 取官方 `agy` 响应的 `usage` 及 `agy usage --json` 配额；Grok Build 取 `result._meta.usage`，扣除缓存读取与缓存写入后把非缓存输入记入输入、把缓存分列，`reasoningTokens` 已包含在 `outputTokens` 中不重复相加；缺少数值或合计不一致时仍记录请求状态，但不猜测 Token 数。
- **不是每家服务商都提供相同的余额/配额接口。** 接口未公开、当前 Key 无权查询或网络失败时，界面明确显示「不可用」，不会用估算值代替；本地 Token 与请求计数继续正常记录。
- **Agent 提供商的登录与自带工具权限归官方 CLI 所有。** 本插件不读取、复制、刷新或转发官方 CLI 的登录令牌（旧 `GROK_BUILD_OAUTH` 自存令牌已退役）。DSH MCP 工具由 DSH 自身执行与校验，而官方 CLI 自带的文件、终端、搜索等工具由官方 CLI 自己的权限配置控制，不要将其当成 DSH 审批拦截下的只读沙箱。
- **个人 Google 账号的 Gemini CLI OAuth 已停用。** 2026-12-21 本机实测个人账号在 `loadCodeAssist` 阶段会被 Google 上游拒绝并提示迁移至 Antigravity。个人用户请使用 **Google** API Key 预设，或使用无需反代的 **Antigravity（`agy`）Agent 提供商**；实验性 `Gemini (Google OAuth)` 仅保留给持有受支持组织 Code Assist 许可与项目的账号。
- **模型列表由 DSH 内置目录和你的自定义配置决定。** 插件不会绕过服务商的额度、限流或权限限制。

## 安装与更新

### 运行要求

需要 DeepSeek Harness，插件声明的兼容范围是 `engines.dsh >=0.2.1-rc.1`。

### 从插件市场安装

在 DSH 的插件发现页搜索 `dsh-provider-hub` 或 `提供商`，进入详情页安装。发现页的索引更新可能晚于 GitHub Release；如需最新预构建包，可使用下方 Release 安装命令。

### 从 Release 安装或更新

```sh
dsh plugin --profile desktop add https://github.com/sirnple/dsh-provider-hub/releases/latest/download/dsh-provider-hub.tgz
```

完成安装或更新后，请**完整退出并重新打开 DSH**。Host 侧与随包挂载的 ACP 适配器只在应用启动时加载，仅刷新界面不足以启用新版本后台代码。

> 提示：本包已将 `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.6` 声明为必需 npm 依赖，并在 `cordis.patch.yml` 自动挂载其插件行。npm 发布该依赖版本后，安装 Provider Hub 时会由 npm 自动装入适配器；如果旧 profile 中曾手动安装过独立的 `@zaimokuza/dsh-acp-adapter` 或 `@sirnple/dsh-acp-adapter` bundle，建议在插件管理中停用旧条目，避免重复。

安装后可在 DSH 中使用两个设置页与一个会话侧栏分栏：

- **设置 → 提供商**：统一管理模型提供商、Agent 提供商、多账号切换、自动换号与自动压缩阈值；
- **设置 → 用量与余额**：集中查看全部提供商与账号的配额、余额和今日统计；
- **会话面板 → 用量与余额**：在对话右侧直接查看并悬停展开每个账号的完整用量卡片。

## 开始使用

### 第一步：添加模型提供商（API Key / 自定义端点 / 导入现有路由）

**添加目录提供商（API Key）**

1. 打开 **设置 → 提供商**，点击列表底部的 **＋ 添加提供商**。
2. 在 **第三方模型提供商** 的下拉框中选择服务商（如 OpenCode Go、OpenAI、Anthropic、DeepSeek 等）并填写 **API 密钥**；显示名称、账号标签与凭据引用名可在折叠的 **高级选项** 中按需调整。
3. 保存后模型列表直接来自 DSH 内置目录。要增加备用账号，在提供商卡片点击 **管理账号 → 添加账号** 即可。
4. 页面下方默认启用 **账号自动切换**，可自定义触发错误码与单请求最大切换次数。

**添加自定义兼容端点**

1. 点击 **＋ 添加提供商** 后切换至 **自定义模型 API**。
2. 填写以小写字母开头的提供商 ID、显示名称、API 协议（`openai-completions` / `anthropic-messages` / `openai-responses`）、API 地址与 API 密钥。
3. 点击 **探测模型** 自动填入模型 ID，或手工填写、留空先保存（卡片显示「待填模型」，后续点击 **编辑模型** 补填后再创建生效路由）。

**导入现有路由**

如果已在 DSH 中手工配置过 `llm-pi-ai` 路由，点击 **导入现有提供商** 即可一键纳管，不改动原有路由和密钥。

### 第二步：添加订阅制模型账号（如 ChatGPT 订阅）

**ChatGPT 订阅（设备码 OAuth，无需反代或本地网关）**

1. 先在 ChatGPT 的「设置 → 安全」中开启「Codex 的设备码认证」。
2. 在 **设置 → 提供商** 找到内置的 ChatGPT 订阅提供商，点击 **添加账号**。
3. 按提示打开 OpenAI 官方授权页输入一次性设备码并确认。
4. 保存后即可查看订阅配额窗口；支持重复该流程添加多个账号，各自独立保存与刷新令牌。

**组织版 Google Gemini OAuth（仅限受支持组织账号）**

个人 Google 账号请改用 **Google** API Key 预设或第三步的 **Antigravity（`agy`）Agent 提供商**。持有受支持组织 Code Assist Standard/Enterprise 许可的用户，可在 Host 环境配置 `GOOGLE_CLOUD_PROJECT`、`DSH_PROVIDER_HUB_GEMINI_CLIENT_ID` 与 `DSH_PROVIDER_HUB_GEMINI_CLIENT_SECRET` 后，通过 **Gemini (Google OAuth)** 粘贴授权验证码完成登录。OAuth 客户端不再硬编码在本包中；未配置这两个变量时登录入口会返回明确错误。

### 第三步：免反代接入 Agent 提供商（以 Antigravity `agy` 与 Grok Build 为例）

无需部署任何反代服务，只需先在本机安装并登录对应官方 CLI，随后在 **设置 → 提供商** 的 **Agent 提供商** 区域管理即可。

**示例 A：Antigravity（`agy` / Google AI Plan）原生主 Agent**

1. 安装官方 Antigravity CLI（`agy`），在终端执行 `agy login` 完成系统默认账号登录；插件自动发现常见安装路径。
2. 在 **设置 → 提供商 → Agent 提供商** 中打开 **Google AI Plan（智能体）**：
   - 可直接使用系统默认登录，也可新增多个隔离目录的 Google 账号并一键切换活动账号；
   - 保存或切换后，插件自动将活动账号、压缩阈值标记（`AGY_CLI_AUTO_COMPACT_OVERRIDE`，仅开启覆盖时非空）与 `DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS=1` 投影到由本包依赖并自动挂载的 ACP 适配器；代理启动官方 `agy` 前删除关闭状态的空标记变量。
3. 在任意 DSH 对话底部的模型选择器中选择 **Google AI Plan** 及具名模型（如 `gemini-4-neon`、`gemini-4-carbon`）作为主 Agent。
4. 同会话内可直接切换具名模型；DSH 工具调用经当前连接的精确规则 `mcp(dshteam_<nonce>/*)` 放行并在关闭桥时移除。

**示例 B：Grok Build 原生主 Agent**

1. 安装官方 Grok Build CLI（`~/.grok/bin/grok.exe` 或 `~/.grok/bin/grok`）并使用 `grok login` 登录。
2. 在 **设置 → 提供商 → Agent 提供商** 中打开 **Grok Build**：
   - 可管理多个独立 `GROK_HOME` 目录的账号，点击 **设为活动** 指定 `acp-grok` 路由对应的当前账号；
   - 插件自动经 `grok-acp-proxy.js` 以 `grok --allow "MCPTool(dshteam_*__*)" agent --no-leader stdio` 与 `GROK_SUBAGENTS=0` 投影原生配置，并同步自动压缩阈值标记（`GROK_AUTO_COMPACT_THRESHOLD_PERCENT`，仅开启覆盖时非空）；代理启动官方 `grok` 前删除关闭状态的空标记变量。
3. 在 DSH 模型选择器中选择 **Grok Build**（`acp-grok`）及具名模型（如 `grok-4.7-build-fast`、`grok-4.7`）作为主会话。
4. 支持同会话切换具名模型、从原生模型会话 **交接会话**（带可编辑摘要与 `handoffHistoryTool: true`），以及审批超时断线后直接恢复 Goal。

**一次性子代理后备（`grok_subagent` / `google_ai_plan_subagent`）**

除原生主 Agent 外，插件同时随包启用 `provider-agents`、`tool-provider-agents-grok` 与 `tool-provider-agents-google` 组件，提供无父历史、单次执行的轻量委派工具作为后备（默认 `--no-subagents`，单次默认超时 1800000 ms）；在设置页底部可点击 **测试 Grok Build** 运行最小验证。

### 第四步：查看所有账号的用量与配额

**在会话侧栏查看**

1. 打开任意对话，在右侧会话面板找到 **用量与余额**（面板可见时每 15 秒自动轮询刷新）。
2. 每个模型提供商与 Agent 提供商独立分组，每个账号占一行，展示进度条与当前状态。
3. 把鼠标移到任意账号行，卡片在分组左侧展开，显示账号与提供商、当前状态、5 小时/每周/每月等配额窗口百分比、重置倒计时、按本地时区显示的绝对重置时间，以及今日总 Token、输入/输出 Token、请求（或提示轮次）与失败数。
4. 鼠标移开后卡片收起，不会切换当前账号或改动配置。

**在设置页集中查看**

打开 **设置 → 用量与余额** 可查看同一份快照。点击 **刷新余额** 会向各上游接口或官方 CLI 实时查询余额与配额；本地账本的 Token 与请求数由插件自动累计，不依赖手动刷新。

### 第五步：按提供商百分比调整自动压缩阈值

1. 打开 **设置 → 提供商**，找到 **自动压缩阈值** 区域。
2. 调整 **全局触发比例**（1–100%，默认 80%）。
3. 在下方的 **提供商阈值** 统一列表中，为需要单独控制的 DSH 原生模型提供商打开开关并填写整数百分比；未开启百分比开关的行继承全局比例。
4. 对 Google AI Plan / Antigravity 或 Grok Build，先决定是否打开 **覆盖外部 Agent 默认阈值**。默认关闭时它们使用自身默认值；打开后，不设置单独百分比就继承全局比例，再打开该行的独立百分比开关并填写整数才使用提供商单独值。主开关改变的是外部 Agent 启动环境，下一次新会话或恢复新进程才生效；已经运行的进程需重启才使用新配置。

## 常见问题

### 安装后用量一直是 0？

确认请求使用的是本插件纳管的模型提供商或 Agent 提供商，且请求发生在安装之后。插件不回填历史记录；发起第一次真实请求或提示后对应账号行即开始累计。

### 明明有备用账号，为什么没有自动切换？

检查三个条件：1) **账号自动切换** 是否开启，且当前错误码在勾选范围内；2) 失败是否发生在模型尚未输出任何内容之前（已开始输出后的错误不重试）；3) 备用账号是否已配置有效凭据且未超过最大切换次数。切换成功后当前账号指向新账号，它不是逐请求轮询。

### 为什么显示「余额不可用」或「用量不可用」？

余额和配额窗口依赖对应服务商接口或官方 CLI 查询。接口未公开、当前凭据无权限、网络异常或上游限流时页面会明确显示不可用，不编造数字；本地账本的 Token 和请求统计不受影响。

### 账号状态为什么是红色？何时恢复？

红色表示上游返回的限流、额度耗尽或不可用状态。到达窗口重置时间后，界面会将该缓存窗口重置为新的 `0%` 周期；成功请求、手动 **刷新余额** 或后台探测取得全部窗口低于上限后，也会自动清除早于该时刻的限流/额度错误标记。凭据被拒绝等非额度错误会继续保留提示。

### 怎样安全移除账号或提供商？

移除模型账号或提供商时，页面会询问是否同时删除保存在 DSH credential store 中的密钥；不勾选时密钥保留，方便后续重新关联。移除 Agent 提供商的自建隔离账号会清理该隔离目录，系统默认登录账号仍由官方 CLI 自行管理。

### 模型名称看起来是旧的，或者官方新模型没出现？

目录提供商的模型 ID、名称与能力来自 DSH 内置静态目录。本插件为 OpenCode Go 的 `deepseek-v4.1-flash` 修正了显示名称（`DeepSeek V4.1 Flash 1214`）；新模型 ID 需等待 DSH 更新内置目录，或先通过自定义端点手动接入。

### 市场页面显示的版本和 Release 不一致？

插件市场索引同步存在延迟，可核对条目版本号或直接通过上方 GitHub Release 链接安装更新，完成后完整重启 DSH。

## 隐私与数据安全

| 数据 | 存放位置 | 说明 |
|---|---|---|
| API Key 明文 | DSH 的 credential store | 由 DSH 保存；插件配置只记录凭据引用名，界面不回显完整 Key。 |
| ChatGPT / 组织版 Gemini OAuth 令牌 | DSH 的 credential store（每账号独立令牌包） | 含访问/刷新令牌与过期时间，到期前自动刷新，不写入用量账本，不返回浏览器页面。 |
| Agent 提供商官方登录态（如 `agy`、`grok`） | 官方 CLI 自身目录或隔离目录 | 完全归官方 CLI 持有与刷新，本插件不读取、复制或转发其明文令牌；历史 `GROK_BUILD_OAUTH` 不再读取。 |
| 用量账本 | `$DSH_HOME/storages/provider-accounts/usage.json` | 仅存本机，按 90 天滚动保留；记录请求、失败、Token 与配额快照，不含密钥或令牌。 |
| 提供商与账号配置 | 当前 profile 的 `cordis.patch.yml` 与 `$DSH_HOME/provider-*-accounts.json` | 仅保存名称、标签、凭据引用名、隔离目录路径与自动换号/压缩规则。 |
| 余额与配额查询 | 插件直接请求对应服务商接口或调用本地官方 CLI | 无向作者服务器上传账号数据的遥测逻辑。 |

公开提问或提交截图前，请自行隐藏邮箱、账号名、余额、Token 数、密钥、设备码与本地路径。本文全部动图均由渲染脚本从零绘制，使用 `example.com` 保留域名与虚构数字，不含任何真实账户数据。

## 更多文档

- 开发者、协议细节、数据结构与测试说明见 [开发与技术参考](https://github.com/sirnple/dsh-provider-hub/blob/main/plugin/DEVELOPMENT.md)。
- 更新日志与安装包见 [GitHub Releases](https://github.com/sirnple/dsh-provider-hub/releases)。
- 问题反馈请使用 [GitHub Issues](https://github.com/sirnple/dsh-provider-hub/issues)，提交前请先脱敏日志与截图。

MITNC-1.0（MIT + NO CLAUDE License，source-available，非 OSI 开源），见 [LICENSE](LICENSE)。
