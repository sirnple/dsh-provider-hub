# dsh-provider-hub · 提供商

给 DeepSeek Harness（DSH）用户用的提供商管理插件：把多个模型服务商、多个账号、用量与订阅登录放到一个地方。

## 你会在什么时候需要它

它不是新的模型，也不是聊天入口。它解决的是日常使用 DSH 时，账号和额度相关的琐事。

### 场景一：同一家服务商有主账号和备用 Key，额度用完就得手改配置

你可能同时持有同一家服务商的几把 API Key：主账号平时用，活动赠送的账号或备用账号等主账号不可用时再上。DSH 的一条模型路由通常只认一个凭据引用，换 Key 要改配置、重载，还要记住每把 Key 对应哪个账号。

这个插件允许你在同一个提供商下保存多个账号，点一下就能切换当前账号。打开「账号自动切换」后，一次请求如果在**还没产出任何内容之前**就因为额度耗尽、密钥被拒或凭据缺失而失败，插件会改用下一个账号重新发起请求，默认每个请求最多切换 2 次。每次尝试记在真正处理它的账号名下。

它适合「主账号 + 备用账号」的轮换，不是把多个账号的额度叠加，也不是把同一个请求同时发给多个账号。

### 场景二：不知道哪个账号还能用，也不知道今天用了多少

账号多了以后，真正麻烦的是「现在该用哪一个」：主账号的 5 小时窗口是不是快满了？每周额度重置了没有？备用 Key 今天请求失败了几次？以前只能分别打开各家控制台。

插件会按提供商分组、按账号分行显示当前状态：

- 配额进度条、已用百分比、重置倒计时与本地重置时间；
- 今日总 Token、输入 Token、输出 Token、请求数和失败数；
- 已限流、额度已用尽、可用等账号状态；
- 服务商提供余额接口时显示预付余额、赠送额度或充值余额。

把鼠标移到会话侧栏的账号行，详细用量卡片会在面板左侧打开，不遮挡账号列表。下面的动图演示了这个交互。

### 场景三：使用订阅模型路由，或把 Grok Build 当外部 Agent 委派

ChatGPT 订阅和 OpenAI API 是两套账号体系。Grok Build 属于另一类：它是官方 Agent CLI，不是本插件可注册的模型 API。模型与 Agent 两个组件分开：

- **ChatGPT 订阅**：通过 OpenAI 设备码授权登录，不需要 API Key，不消耗 API credits；登录后可查看订阅窗口配额。
- **Google Gemini**：个人 Google 账号的 Gemini CLI / Code Assist OAuth 通道已被 Google 停用，当前应使用已有的 **Google** API Key 预设。实验性的 `Gemini (Google OAuth)` 集成仅保留给具有受支持组织 Code Assist 许可和项目的账号；实测个人账号会在项目开通阶段被上游拒绝，详见下方边界说明。
- **Grok Build 原生 Agent（推荐）**：官方 `grok.exe agent stdio` 提供 ACP 会话。当前 profile 单独安装本地维护的 `sirnple/dsh-acp-adapter` fork `0.3.0-rc.5.2-sirnple.5`，由它投影为 DSH 原生路由 `acp-grok`；本包提供 `grok-acp-proxy.js` 作为 ACP stdio 兼容传输。代理移除会触发上游拒绝的 DSH 宿主说明、运行时快照和技能目录文本块，把工具连接块替换为简短的原生委派路由说明，保留官方 CLI 自己的系统提示、原生会话历史、模型档位、工具与权限处理。当前 profile 设置 `GROK_SUBAGENTS=0`，官方内置 `spawn_subagent` 关闭；Grok 想委派时会经实时 DSH MCP server 的 `subagent` 创建 DSH 成员，只传 `description`、`prompt` 与可选 `name`，由 DSH 子智能体插件选择孩子模型；Grok 代理不再固定传入 `provider/model`，新成员出现在 DSH 成员树和共享任务中。已有 DeepSeek 等原生模型对话可在模型菜单切到 `Grok Build · ACP` 时选择 **交接会话**：旧模型生成可编辑摘要，`handoffHistoryTool: true` 允许接收方按授权读取交接前已完成轮次的用户消息和助手回复；新建官方 ACP 会话由摘要与获准的历史查询接续原任务。该功能不把历史会话里已经产生的厂商内部 subtask 追认为 DSH 成员。
- **Grok Build 一次性叶子（本包内置后备）**：本包仍提供 `@sirnple/dsh-provider-hub/agent` Host 入口和 `grok_subagent` 委派工具，设置页的 **Agent 提供商** 区可检测官方 CLI 并运行真实测试。该入口只执行一次无工具委派，不继承父历史，不是 DSH 原生 Team 成员，不能作为原生验收证据。Grok Build 的网络账号、令牌、上下文和工具执行归官方 CLI；本插件不读取或保存其 OAuth，也不提供 `grok-build` 模型路由、模型卡或换号。
- **其他普通模型**：xAI、Google 等开发者 API Key 走普通模型目录；它们与 Grok Build 订阅、Gemini 订阅是不同产品。xAI API Key 与现有模型路线仍需逐项完整回合验收。

ChatGPT 可以添加多个账号，每个账号单独保存和刷新自己的登录令牌。模型请求仍由 DSH 发出；插件负责登录、令牌刷新，以及把上游响应转换为 DSH 能识别的流式事件，不需要额外部署本地网关。原有的 **Google** API Key 预设继续独立保留。Grok Build 的登录过期影响原生与一次性 Agent，应使用官方 CLI 重新登录。

### 场景四：模型来源不止一个，设置散落在很多地方

除了目录里的提供商，你可能还有自建的兼容端点、公司网关，或以前手工写好的提供商路由。

插件把这些入口放在「设置 → 提供商」：

- 从 DSH 内置目录添加提供商，模型列表与能力来自目录本身；
- 添加自定义端点，填写 API 协议、端点地址和要使用的模型；
- 导入已经在 DSH 中手工配置的提供商，纳管时不改原来的密钥和路由；
- 在同一页编辑账号、测试连接、切换账号、设置自动切换规则。

### 场景五：长对话的自动压缩触发得不是时候

上下文快满时，DSH 会自动压缩较早的对话，给新内容腾位置。如果默认触发点不合适，可以在高级设置里只按百分比调整自动压缩阈值：

- **全局触发比例**：模型上下文窗口的 1–100%，默认 80%。DSH 原生压缩器和外部 Agent Provider 缺省都使用该比例。
- **提供商阈值**：所有提供商共用同一个列表，每行一个独立开关和整数百分比输入。ChatGPT、OpenCode Go 等 DSH 原生提供商按整个提供商覆盖，作用于经该提供商路由的所有模型；Google AI Plan / Antigravity 与 Grok Build 也在同一列表中。关闭的行继承全局比例。

原来的固定 token 模式、`thresholdTokens` 与按单个模型覆盖的 `modelOverrides` 已移除；仅含数字的旧配置不会换算成百分比，而会在插件加载时迁移为只保留百分比的策略。模型提供商的阈值只控制 DSH 原生压缩；外部 Agent Provider 的阈值投影到各自启动环境，由 CLI 控制自己的内部压缩：

- **Google AI Plan / Antigravity：** `AGY_CLI_AUTO_COMPACT_OVERRIDE` 接收 `${thresholdPercent}%`。Provider Hub 从未保存过自己的策略时保留原有 `100%`。
- **Grok Build：** `GROK_AUTO_COMPACT_THRESHOLD_PERCENT` 接收同一个整数百分比。未保存过策略时不增加该环境变量。

模型提供商或外部 Agent Provider 的阈值均以提供商为粒度，不按单个模型分别生效。保存后 DSH 原生压缩从下一次压力检查开始使用新值，无需重启；外部阈值会重新投影 ACP 启动配置，新启动或恢复的 Agent 会话使用新值，已经运行的进程保留启动时的环境。这项功能只调整触发时机，不改变模型能力或厂商的压缩实现。

## 使用前先了解这些边界

- **同一提供商同一时刻只有一个活跃账号。** 自动切换是失败后的顺次重试，不是并发负载均衡，也不是按对话分开凭证。
- **自动换号只处理允许重试的失败。** 默认范围是 `QUOTA`、`AUTH`、`INVALID_CREDENTIAL`、`MISSING_CREDENTIAL`，最多 2 跳；可以关闭或勾选触发错误码。回复已经开始输出后再发生的错误不会中途重发，避免重复内容。
- **用量是本机插件账本。** 只统计安装并纳管之后的请求，不回填历史；服务商的配额窗口和余额则以对应上游接口返回为准。
- **ACP Agent 的用量按单次提示记账。** Google AI Plan 与 Grok Build 每次 `session/prompt` 计一次请求；厂商内部自行发起的模型调用或重试不单独计数，因此“请求数”是提示轮次数，不是上游模型调用数。Google AI Plan 的 Token 取官方 `agy` 该次响应上报的 `usage`。Grok Build 取 `result._meta.usage`：实测原始 `inputTokens` 包含缓存读取，账本扣除缓存读取与缓存写入后把非缓存输入记入输入、把缓存分列；两轮实测缓存写入均为 `0`，非零缓存写入或合计与厂商报告不一致时不写入猜测的 Token。`reasoningTokens` 已包含在 `outputTokens` 中，不重复相加。缺少数值或合计不一致时仍记录请求状态，但不写用量。
- **不是每家服务商都提供相同的查询接口。** 有的支持查询余额，有的只提供模型调用，有的配额窗口会限流。接口不支持或暂时失败时，对应位置会显示「不可用」，不会编造数字。
- **个人 Google 账号的 Gemini OAuth 已停用。** 2026-12-21 在本机实测：个人账号可完成 Google 授权并取得令牌，但首次调用 `loadCodeAssist` 时 Google 返回 `This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google`。因此此类账号会显示已登录、请求数 0、余额不可用，连接测试失败在 `project` 阶段；这是上游拒绝，重登或换模型不会改变结果。个人使用请选择 **Google** 并填写 `GEMINI_API_KEY` 或改用 Google 支持的 Vertex AI 凭证。组织 Code Assist 的 OAuth 兼容性未在本次个人账号测试中验证。
- **Grok Build 登录归官方 CLI，Agent 自带工具与 DSH 工具是两条权限链。** 官方程序把账号写到 `~/.grok/auth.json` 或宿主环境；本插件不读取、复制、刷新或删除它。旧 `GROK_BUILD_OAUTH` 自存令牌已经退役，不再用于模型请求、Agent 启动或余额查询。`provider-agents` 只注册一次性 `subagents` 后端，不注册模型路由；原生 `acp-grok` 路由由独立上游 peer 注册。当前原生配置经本包 stdio 代理以 `grok --allow "MCPTool(dshteam_*__*)" agent --no-leader stdio` 启动并设置 `GROK_SUBAGENTS=0`，不再传入 `--always-approve`。启动规则只放行 DSH 桥保留前缀下格式为 `<server>__<tool>` 的 MCP 工具；Grok 自带文件、终端、搜索等其他工具仍由官方 CLI 自己的权限配置决定，DSH 不逐次审批，属于未托管的 Agent 自带工具；经上游 MCP 桥调用的 DSH `subagent`、`send_message`、`team_task_*` 等工具由 DSH 执行和检查。实测委派策略可以拒绝 `team_task_get`，允许后 `team_task_update` 才改变共享任务；关闭内置子代理后，Grok 的主 Agent 请求会经 DSH `subagent` 创建可继续的原生成员。不要把官方自带工具当成只读隔离沙箱。**退役的 `grok-build` 普通模型原型与旧 Antigravity 原型不在本包运行路径。**
- **模型列表由 DSH 内置目录和你的自定义配置决定。** 插件不绕过服务商的额度、限流或账号权限。

## 安装与更新

### 运行要求

需要 DeepSeek Harness，插件声明的兼容范围是 `engines.dsh >=0.2.1-rc.1`。界面上的菜单名称可能随 DSH 版本略有变化。

### 从插件市场安装

在 DSH 的插件发现页搜索 `dsh-provider-hub` 或 `提供商`，进入插件详情后安装。发现页的索引更新可能晚于本仓库的 Release；如果发现页显示的版本较旧，以下面的 Release 安装包为准。

### 从 Release 安装或更新

当前推荐的安装来源是 GitHub Release 中的预构建包：

```sh
dsh plugin --profile desktop add https://github.com/sirnple/dsh-provider-hub/releases/latest/download/dsh-provider-hub.tgz
```

在 DSH 桌面应用里完成安装或更新后，请**完整退出并重新打开 DSH**。Host 侧代码只会在应用启动时加载，仅刷新页面或热重载界面不足以启用新版本的后台改动。

安装后在 DSH 设置中可以找到两个页面：

- **设置 → 提供商**：添加、编辑、切换账号；
- **设置 → 用量与余额**：集中查看各提供商和账号的用量。

Grok Build 原生模式还要求官方 `grok` 已在本机登录，并单独安装与当前 DSH 匹配的 `@zaimokuza/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.5` fork。本包的 `grok-acp-proxy.js` 是该 peer 的 stdio 兼容传输，不是第二个 ACP 实现；peer 缺失时只保留本包的一次性 `grok_subagent` 后备。原生模式的 profile 配置与七条真机验收记录见仓库 `docs/reviews/agent-provider-r6/r7-native-agent-proof.md`。

## 开始使用

### 第一步：添加一个 API Key 提供商

1. 打开 **设置 → 提供商**。
2. 点击提供商列表底部的虚线按钮 **＋ 添加提供商**。表单会直接展开在列表下方，与原生模型设置一样使用内联浅灰卡片；顶部可以切换 **第三方模型提供商** 和 **自定义模型 API**。
3. 在 **第三方模型提供商** 的 **提供商** 下拉框中选择服务商，例如 OpenCode Go、OpenAI 或 Anthropic，再填写 **API 密钥**。它的模型由 DSH 内置目录提供，不需要手工抄模型 ID。显示名称、账号标签和凭据引用名收在折叠的 **高级选项** 中，可按需修改。
4. 点击表单右下角的 **添加提供商** 保存。目录提供商的模型来自内置目录，保存后可以直接使用。
5. 同一提供商要增加其他账号时，在卡片上点击 **管理账号 → 添加账号**，填写账号标签和该账号的 API Key。需要切换时，账号列表会标出当前账号。
6. 默认已经启用账号自动切换。页面下方的 **账号自动切换** 可以调整触发错误码，以及每个请求最多切换几次。

API Key 由 DSH 的凭据存储保存。插件配置里只记录引用名，例如 `OPENCODE_GO_API_KEY_0`，不把密钥明文写进页面配置。

### 第二步：或者改用自定义端点

如果你使用的是自建网关或目录里没有列出的服务：

1. 点击列表底部的 **＋ 添加提供商**，再选择内联表单顶部的 **自定义模型 API**。
2. 在两列布局中填写以小写字母开头的提供商 ID、显示名称、API 协议和 API 地址，再填写 API 密钥；账号标签和凭据引用名收在 **高级选项** 中。
3. 模型 ID 可以每行一个或用逗号分隔。可以点击「探测模型」自动填入，也可以跳过探测直接保存；探测失败时页面会显示原因，但不会阻止保存。模型 ID 也可以留空先保存提供商和密钥，卡片会显示「待填模型」；之后点击卡片上的「编辑模型」补填 ID 时才会创建 `llm-pi-ai` 路由。
4. 之后和目录提供商一样添加账号、保存 API Key 并切换使用。

已经手工写过 `llm-pi-ai` 路由的用户，也可以使用页面上的 **导入现有提供商**。导入只把已有路由登记到插件中，不会改动原路由和密钥。

### 第三步：添加 ChatGPT 或 Google Gemini 模型账号

这些账号走 OAuth，不需要填写 API Key。

**ChatGPT 订阅**

1. 先在 ChatGPT 的设置 → 安全 中启用「Codex 的设备码认证」。
2. 回到 DSH 的提供商页面，找到内置的 ChatGPT 订阅提供商，点击 **添加账号**。
3. 按页面提示打开 OpenAI 官方授权页，输入一次性设备码并确认授权。
4. 授权成功后保存，账号会显示登录状态和订阅配额窗口。再登录一个账号时重复同一流程，各账号令牌独立保存。

**Google Gemini（个人账号请使用 API Key）**

个人 Google 账号在当前版本中不可通过本 OAuth 提供商调用模型；Google 的拒绝信息与替代方式见「使用前先了解这些边界」。若你持有受支持的组织 Code Assist Standard/Enterprise 许可并确认账号仍获支持，可设置 `GOOGLE_CLOUD_PROJECT` 后尝试实验性入口：

1. 在 **添加提供商** 的目录中选择 **Gemini (Google OAuth)**。界面会先显示个人账号已停用的警告。
2. 点击 **登录** 并同意授权。Google 可能在页面提示“在 Gemini Code Assist 或 Gemini CLI 中输入以下验证码”并显示一串字符。
3. 本插件实现相同 OAuth 流程，对话框充当接收凭证的客户端。把这串字符粘贴回本对话框并点击 **完成登录** 即可，不需要安装 Gemini Code Assist 或 Gemini CLI。授权码由本机 Host 交换，成功后账号标签使用已验证的邮箱。
4. 在账号行点击 **测试**。个人账号会在 `project` 阶段收到上游停用提示；组织账号是否可用取决于其许可、项目和 Google 当时的服务状态。

Google 验证码只用于当次登录，令牌只保存在 DSH 的 credential store，不应粘贴到配置文件或问题反馈里。

**Grok Build Agent：使用内置的 `provider-agents` 组件**

1. 安装官方 Grok Build CLI 并用它自己的 `grok login`（按 CLI 当前帮助选择登录方式）完成登录。只需确认 `grok --version` 可运行；插件自动发现 `~/.grok/bin/grok.exe`（POSIX 为 `~/.grok/bin/grok`），也可用组件配置 `command` 或 `GROK_BUILD_AGENT_COMMAND` 指定。
2. 安装后 `provider-agents` 和 `tool-provider-agents-grok` 两行默认随包启用；若手工停用，在「插件 → 本插件 → 包含的组件」同时启用两行。只启用一行不会得到另一个功能。`provider-accounts` 可独立运行。打开 **设置 → 提供商**，页面底部 **Agent 提供商** 区会列出 Grok Build；点击 **添加 Agent 提供商** 可查看已添加目录，点击 **测试 Grok Build** 会通过官方 CLI 实际运行一次最小回复。
3. 在新会话中让 DSH 调用 `grok_subagent`。DSH 把提示写入临时文件，由官方 CLI `--output-format streaming-json` 返回最终文本、停止原因与有限诊断。provider 名为 `grok-build`，不会出现在普通模型选择器。
4. 每次调用是独立一次性运行，不继承父上下文，工具调用明细和精确用量不进入模型账本。`--no-subagents` 默认阻止再派生下一层；单次默认超时 1800000 ms。官方 CLI 的修改是否经审批取决于它自己的权限模式，本组件默认 `acceptEdits`；需要更严格行为时在组件配置里改 `permissionMode` 或 `allow`/`deny`，不要假定 DSH 审批会拦截自带工具。

本包不重导出或注册 ACP 插件；当前 profile 单独安装本地维护的 `sirnple/dsh-acp-adapter` fork。Google AI Plan 投影在适配器配置中设置 `DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS=1`；fork 保留每个连接随机生成的 `dshteam_<nonce>`，取得本次实际名称后将其精确规则 `mcp(dshteam_<nonce>/*)` 写入 Antigravity 自己的 `permissions.allow`，在桥关闭时移除该规则。Antigravity 自带工具仍按原权限处理，本包不代替 Antigravity 审批。若旧 profile 仍列出 `grok-build` 模型或子代理允许列表中的该项，升级后的 Host 会隐藏/忽略它并尝试清理；历史用量账本和 DSH credential store 中的旧记录不自动删除。

一次性设备码只用于当次登录，不要发给其他人，也不要把令牌粘贴到配置文件或问题反馈里。

### 第四步：查看每个账号的用量和配额

![动图：鼠标移到账号行后，左侧展开用量卡片，显示 5 小时与每周额度、重置时间和今日 Token、请求统计](assets/guide/usage-hover.gif)

*动图是用虚构账号和虚构数字重新绘制的界面示意，不包含任何真实账号截图、邮箱、密钥、余额或用量；实际界面以安装的版本为准。*

**在会话侧栏查看**

1. 打开任意会话，在右侧的会话面板找到 **用量与余额**。
2. 每个提供商是一块独立分组，每个账号占一行。进度条表示当前配额窗口的使用比例，右侧显示状态，例如可用、已限流、已用尽或重置倒计时。
3. 把鼠标移到某个账号行，卡片会在分组左侧打开，显示：
   - 账号和提供商；
   - 当前账号状态；
   - 5 小时、每周或每月等配额窗口的已用百分比；
   - 距离重置的倒计时，以及按本地时区显示的绝对重置时间；
   - 今日总 Token、输入 Token、输出 Token、请求数和失败数。
4. 鼠标移开后卡片收起，不会切换当前账号，也不会改动任何配置。

**在设置页集中查看**

打开 **设置 → 用量与余额**，可以看到同样的分账号数据。页面上的 **刷新余额** 会向服务商的上游接口重新查询余额和配额，因此会使用网络并可能受上游限流影响；本地账本里的 Token 和请求数由插件自动记录，不需要靠刷新余额更新。

## 常见问题

### 安装后用量一直是 0？

确认请求使用的是插件管理的提供商，并且请求发生在安装之后。插件不会回填安装前的历史，也不会统计未纳管路由的调用。第一次真实发起模型请求后，对应账号行才会出现数据。

### 明明有备用账号，为什么这次没有自动切换？

先看三个条件：

1. **账号自动切换** 是否启用，当前错误码是否在勾选范围内。
2. 失败是否发生在模型还没有输出任何内容之前；已经开始输出后的失败不重试。
3. 备用账号是否已配置有效密钥或完成登录，错误是否在允许切换的次数内。

切换成功后，提供商的当前账号会指向新账号。它不是每次请求都换一个账号的轮询机制。

### 为什么显示「余额不可用」或「用量不可用」？

余额和窗口配额需要服务商提供相应接口。接口不公开、当前 Key 无权查询、网络失败或上游临时异常时，页面会明确显示不可用，而不是用估计值代替。本地记录的 Token、请求数和失败数仍会继续统计。

### 账号状态为什么是红色？

红色通常表示上游报告的限流、配额耗尽或其他不可用状态，不是插件自行扣除的额度。可以等倒计时结束后再试，或切换到其他正常账号。不同服务商的状态字段并不相同，应以对应卡片和上游控制台为准。

额度或限流错误会随恢复刷新：浏览器到达配额窗口的重置时间后，会把该缓存窗口显示为新的 0% 周期；成功请求、手动 **刷新余额** 或后台额度探测取得全部窗口低于上限的结果后，也会清除比这次探测更早的额度/限流错误。探测失败、已保留的旧数据、仍有窗口达到上限、更新的并发请求失败，以及凭据被拒绝等非额度错误会继续保留状态。

### 怎样安全移除账号或提供商？

- 移除账号时，该账号会从提供商卡片中消失；页面会询问是否同时删除已保存在 DSH 凭据存储中的密钥。不勾选时密钥仍保留，方便以后重新关联。
- 移除提供商时，插件会删除对应条目及其 `llm-pi-ai` 路由，之后 DSH 不再提供该提供商的模型。同样可以选择是否删除已保存的密钥。

### 模型名称看起来是旧的，或者官方列表里的新模型没出现？

普通目录提供商的模型 ID、名称、上下文长度和协议来自 DSH 安装包自带的静态模型目录。插件只负责路由和账号管理，不会自行增加模型定义。当前版本为 OpenCode Go 的已有模型 `deepseek-v4.1-flash` 修正了显示名称，使其显示服务商当前的 `DeepSeek V4.1 Flash 1214`，但不改变协议和能力。新的模型 ID 需要等 DSH 更新内置目录；如果服务商提供兼容端点，也可以先通过自定义端点手动接入。

### 页面上显示的版本和 Release 不一致？

插件市场的索引更新有延迟，可能仍列出旧版本。请在 Discover 中查看条目版本，或直接安装上面的 Release 包来更新。完整重启 DSH 后，设置页会加载当前安装版本的 Host 与界面。

## 隐私与数据安全

| 数据 | 存放位置 | 说明 |
|---|---|---|
| API Key 明文 | DSH 的 credential store | 由 DSH 自己保存；插件配置只写凭据引用名，界面不回显完整 Key。 |
| ChatGPT、Google Gemini 的 OAuth 令牌 | DSH 的 credential store，每个账号独立的令牌包 | 包含访问令牌、刷新令牌和过期时间；到期前模型插件会刷新，不写进用量账本，也不通过路由返回页面。Gemini 的令牌包另存已开通的 Code Assist 项目标识和套餐名。Grok Build 登录只归官方 `grok.exe`，本插件不持有。历史 `GROK_BUILD_OAUTH` 记录不再读取。 |
| 用量账本 | `$DSH_HOME/storages/provider-accounts/usage.json` | 只保存在本机，按 90 天滚动保留；记录请求、失败、Token、费用或配额快照，不保存 API Key。 |
| 提供商和账号配置 | 当前 DSH profile 的配置补丁中 `provider-accounts` 条目 | 保存名称、标签、凭据引用和自动换号设置，不保存 API Key 明文。 |
| 余额和配额查询 | 由插件直接请求对应服务商接口 | 手动刷新或按界面显示需要时发起；插件没有把账号数据发送给作者服务器的遥测逻辑。 |

公开提问或提交截图前，请自行打码：邮箱、账号名、组织名、余额、Token 数、请求数、密钥、令牌、一次性设备码、本地用户名和仓库路径都可能暴露隐私。本文的动图由渲染脚本从零生成，使用的是 `example.com` 保留域名和虚构数字，不是从真实账号截取后再模糊处理。

## 更多文档

- 开发者、协议细节、数据结构与测试说明见 [开发与技术参考](https://github.com/sirnple/dsh-provider-hub/blob/main/plugin/DEVELOPMENT.md)。
- 更新日志与安装包见 [GitHub Releases](https://github.com/sirnple/dsh-provider-hub/releases)。
- 问题反馈请使用 [GitHub Issues](https://github.com/sirnple/dsh-provider-hub/issues)，并先移除日志和截图里的凭据与个人信息。

MIT License。
