<div align="center">
  <img src="assets/icon-180.png" width="112" alt="dsh-provider-hub">
</div>

<h1 align="center">dsh-provider-hub</h1>

<p align="center">
  DeepSeek Harness 的模型提供商与 Agent 提供商统一中心：一站查看全账号配额与今日用量，支持多账号自动换号与按提供商百分比自动压缩，并让 12 家非 Claude 官方 Agent（独立适配的 Antigravity <code>agy</code>、Grok Build，以及 GitHub Copilot、CodeBuddy / WorkBuddy Code 等 10 家声明式外部官方 Agent）无需反代即可接入 DSH。全部 12 家官方 Agent 客户端均纳入统一托管管理，可从官方渠道下载并安装到独立目录（含 Antigravity 官方 <code>agy</code> CLI 1.6.4 与 SHA-512 校验）。此外支持接入任意支持 stdio ACP 的自定义 Agent（ACP）：仅启动命令必填，名称与路由自动派生，使用结构化环境变量编辑器，默认采用 home-full 标准目录隔离；多账号支持新会话持久化轮询负载均衡、使用中删除保护与故障切换。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@sirnple/dsh-provider-hub"><img alt="npm" src="https://img.shields.io/npm/v/@sirnple/dsh-provider-hub?label=npm"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/License-MITNC--1.0-red.svg"></a>
  <img alt="dsh" src="https://img.shields.io/badge/dsh-%5E0.4.0--rc.2-4a4a4a">
</p>

Unified **Model Provider** and **Agent Provider** hub for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Built around two core capabilities: **per-account usage/quota visibility** (with multi-account switching, failover, and per-provider percentage auto-compaction), and **proxy-free native integration for official Agents that prohibit reverse proxies** — declaring `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` as a required npm dependency and mounting its row through the Provider Hub bundle patch, so official Agent CLIs run natively through ACP without reverse-proxy gateways or token extraction. Providers that accept an API key or expose a direct model endpoint are handled as **Model Providers**; **Agent Providers** cover exclusive official CLIs that have no external model API key, plus user-supplied **Custom Agent (ACP)** CLIs. Supported non-Claude official Agent Providers (12 in total): **Antigravity** (official CLI `agy`, internal provider ID `google-ai-plan`) and **Grok Build** with dedicated adapters, plus 10 declaratively adapted external official Agents — **GitHub Copilot**, **CodeBuddy / WorkBuddy Code**, **Kiro CLI**, **Devin CLI**, **Qoder CLI**, **Auggie CLI**, **Amp**, **Factory Droid**, **JetBrains Junie** and **Muse Code**. All 12 official Agent Providers share unified managed-client installation under `~/.dsh/provider-agent-clients/` (Antigravity installs Google's official `agy` CLI 1.6.4 with SHA-512 verification), and a locally installed official CLI is adopted silently by default. A **Custom Agent (ACP)** is added from the Provider Hub dialog with only the launch command required; the display name and `acp-<id>` route are derived automatically, static environment variables use a structured key/value editor, and new isolated accounts default to home-full standard-directory isolation. ChatGPT subscriptions and Agent Providers support persistent round-robin load balancing for new sessions; account removal uses two-layer protection, and model requests retain automatic failover. Claude Code and Claude/Anthropic content are permanently unsupported under the MITNC-1.0 license and the repository's built-in guards.

<p align="center">
  <img src="assets/guide/usage-hover.gif" width="46%" alt="Per-account usage HoverCard">
  &nbsp;
  <img src="assets/guide/main-agent.gif" width="46%" alt="Proxy-free Official Agent Providers in DSH">
</p>

---

## 解决的问题

DSH 原生自带的 `llm-pi-ai` 一条路由只认单条凭据（`apiKeyEnv`），既看不到各账号实时余量与今日消耗，也无法直接纳管那些**不开放标准 API、上游禁止反代**的官方订阅制 Agent CLI。本插件把 **模型提供商** 与 **Agent 提供商** 统一到同一管理面板与本机账本中：

- **核心一 · 全账号用量与配额可视化**：在 DSH 内置会话面板（支持 **今日 / 7 天 / 总计** 三窗口切换，悬停展开含缓存与按模型明细的完整卡片）与设置页中，统一查看模型提供商与 Agent 提供商的配额进度条、余额、重置倒计时与真实总 Token / 请求统计；支持同提供商多账号一键切换、10 家外部 Agent 弹窗内登录前置流程与重复账号检测、新会话持久化轮询负载均衡、额度耗尽自动换号、账号使用中删除拦截，以及按提供商百分比统一配置自动压缩阈值
- **核心二 · 免反代接入官方 Agent**：将 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` 声明为必需 npm 依赖，由 Provider Hub 的 `cordis.patch.yml` 自动加载其插件行，直接以官方 CLI 原生 ACP 协议接入 DSH 主会话——**不搭反代网关、不提取明文令牌**。当前支持 **12 家非 Claude 官方 Agent 提供商**：
  - **独立适配（2 家）**：**Antigravity**（官方 CLI `agy`，内部 provider ID `google-ai-plan`）与 **Grok Build**，支持同会话具名切换模型、会话交接（`handoffHistoryTool: true`）、审批超时后直接恢复 Goal、多账号隔离目录与 DSH MCP 工具桥接。
  - **声明式外部官方 Agent 适配（10 家）**：**GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp、Factory Droid、JetBrains Junie、Muse Code**。由 `dist/external-agents.js` 与 `dist/external-acp-proxy.js` 按需在「设置 → 提供商 → 添加提供商」中启用，支持 CLI 发现（含适用的 `npx` 回退与自定义路径覆盖）、多账号隔离目录、真实 ACP `initialize` 握手探测、`dsh-acp-adapter` 路由投影与本地用量归账。
  - **自定义 Agent（ACP）**：在「＋ 添加提供商 → 自定义 Agent（ACP）」中填写任意支持 stdio ACP 的 CLI 启动命令即可；显示名称与路由 ID 可自动从命令派生（同名冲突依次追加 `-2`、`-3`），`ACP 启动参数` 与结构化静态环境变量均为可选项，创建前可执行真实 ACP `initialize` 握手测试。隔离账号默认使用 `home-full` 标准目录隔离。
  - **归属原则**：能使用 API Key 或模型直连的走模型提供商（如 OpenCode Go、ChatGPT 订阅、Qwen Token Plan）；只有不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的才走 Agent 提供商。
  - 按 MITNC-1.0 许可（MIT + NO CLAUDE）与项目边界，**永久不适配 Claude Code（`claude` / `claude-acp`）**。

## 能力

| 能力 | 说明 |
|---|---|
| 统一用量与余额展示 | 注册到 DSH 内置会话面板的「环境」下方（`conversation.session.panel.section`，`order: 50`），与「设置 → 用量与余额」共用快照；面板可见时每 15s 轮询，顶部提供 **今日 / 7 天 / 总计** 窗口切换，悬停账号行在左侧展开完整详情卡片（含真实总 Token、未缓存输入、缓存读取/写入与按模型明细，14 天趋势柱同步计入缓存 Token）。覆盖模型提供商（ChatGPT 订阅窗口、opencode-zen、DeepSeek、OpenRouter、xAI 等）与 Agent 提供商（如 `agy usage --json` 与 Grok 提示归账）。10 家声明式外部 Agent 展示本地 Token / 请求 / 失败统计；官方 CLI 无独立额度查询命令时，配额区域标明不可用，不编造数字 |
| 免反代 Agent 提供商接入 | 将 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` 声明为必需 npm 依赖（适配 DSH `^0.4.0-rc.2`，内置原生审批卡片结构化详情展示与中文记住范围本地化），由 Provider Hub 的 bundle patch 自动加载，不搭建反代网关、不读取官方明文令牌，通过官方 CLI 原生 ACP 协议接入 DSH 主会话。当前支持 12 家非 Claude 官方 Agent：**Antigravity（`agy`）**（`agy-acp-proxy.js`，多隔离目录账号、同会话切换 `gemini-4-neon ↔ gemini-4-carbon`、每连接精确放行 `mcp(dshteam_<nonce>/*)`）与 **Grok Build**（`grok-acp-proxy.js`，多 `GROK_HOME` 账号、同会话切换 `grok-4.7-build-fast ↔ grok-4.7`、原生权限选择框桥接 `default` / `auto` / `bypassPermissions`、`GROK_SUBAGENTS=0` 接入 DSH 成员树、会话交接与审批超时直连恢复 Goal）为独立适配；**GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp、Factory Droid、JetBrains Junie、Muse Code** 10 家经 `external-agents.js` + `external-acp-proxy.js` 声明式适配，按需在「添加提供商」中启用（移除全部账号或提供商时同步清理历史孤立 ACP 投影路由）；同时支持添加任意支持 stdio ACP 的**自定义 Agent（ACP）**。Grok Build 同时保留一次性子代理工具后备；永久不适配 Claude Code（`claude` / `claude-acp`） |
| 模型提供商接入 | 支持 pi-ai 内置目录提供商（API Key）、自定义兼容端点（`openai-completions` / `anthropic-messages` / `openai-responses`）、ChatGPT 订阅设备码 OAuth，以及一键导入已有 `llm-pi-ai` 路由；所有模型提供商行统一提供「编辑」入口，探测与编辑模型使用可勾选、搜索、批量添加与移除的 `ModelListEditor` |
| 多账号与一键切换 | 同一模型提供商保存任意多个凭据引用（`<ROUTE>_API_KEY_0`、`_1`…），切换仅改写 `llm-pi-ai.providers.<route>.apiKeyEnv`，下一次请求即时生效，无需重启；Agent 提供商通过独立隔离目录切换活动账号。10 家声明式外部 Agent 的隔离变量为 `COPILOT_HOME`、`CODEBUDDY_CONFIG_DIR`、`KIRO_HOME`、`XDG_DATA_HOME`（仅 Devin 在 Windows 同时设置 `APPDATA`）与 `HOME` + `USERPROFILE` |
| 多账号登录与重复检测 | 10 家外部官方 Agent 在添加或重新登录弹窗内提供登录前置流程：GitHub Copilot、Factory Droid、Muse Code 为 CLI 设备码轮询；Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp 为 CLI 浏览器登录；CodeBuddy / WorkBuddy Code 使用 ACP `authenticate`（微信中国站、Google/GitHub 国际站、iOA 与企业域名四种方式）；JetBrains Junie 显示带隔离环境的终端命令并等待凭据出现。新账号仅在官方登录成功后写入状态；对同一提供商检测到相同公开身份 `identityKey` 时返回 `duplicate: true` / `ACCOUNT_ALREADY_EXISTS` 并清理临时隔离目录。ChatGPT 订阅登录也按账号 ID 或规范化邮箱拒绝重复账号。 |
| 新会话负载均衡与故障切换 | `loadBalance` 开启且至少 2 个就绪账号时，ChatGPT 订阅由 Host `selectBalancedAccount()` 在新会话按持久化轮询游标选择凭据，同一 DSH 会话在内存中保持首个账号绑定（LRU 上限 4096 个会话）；12 家 Agent 每次新建 ACP 代理进程时由 `account-balancer.js` 读取 `$DSH_HOME/provider-load-balance.json` 并选择下一个就绪账号，同一进程内保持该账号，并将用量归账指向选中的 `usageRef`。`selectBalancedAccount()` 支持 `excludeIds` 供失败重试跳过账号；模型请求在未输出内容前命中换号规则时由 `failoverStream()` 执行自动换号：`llm-pi-ai` API Key 路由由 `switchPiAiAccount()` 改写 `apiKeyEnv`，ChatGPT 通过内部重试选项 `FAILOVER_ACCOUNT_REF` 传递下一账号且不修改 `llm-pi-ai`，开启 `loadBalance` 且带 `sessionId` 时由 `setSessionBinding()` 同步更新会话亲和绑定。`llm-pi-ai` API Key 路由不读取 `loadBalance` 开关，仍使用当前账号并在失败后顺次重试。 |
| 账号使用中保护 | 存在运行中的 Agent 代理进程（`$DSH_HOME/provider-active-leases/` PID 租约）或 Host 在途请求（内存计数）时，Agent 的 `remove-account`、`remove-provider` / `disable` 接口返回 HTTP 409 `ACCOUNT_IN_USE`，保留账号、提供商与隔离目录；模型提供商删除账号前调用 `/api/provider-accounts-in-use`，命中时在删除弹窗内拦截。删除当前默认账号或最后一个账号前，界面展示切换目标或停用影响并要求二次确认；失效 PID 与损坏租约在扫描时清理。 |
| 自定义 Agent（ACP） | 在「＋ 添加提供商 → 自定义 Agent（ACP）」中接入任意 stdio ACP CLI：仅启动命令必填，显示名称留空时取命令 basename 并去除常见可执行后缀，路由 ID 由名称或命令派生且避开保留名（同名追加 `-2`、`-3`）；ACP 启动参数与静态环境变量可选。环境变量由结构化行编辑器维护（变量名、值、添加/删除与重复/非法名校验），提交前可测真实 ACP 握手；隔离账号默认采用 `home-full`（`HOME`、`USERPROFILE`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`，Windows 另设 `APPDATA`、`LOCALAPPDATA`）。 |
| Agent 托管客户端 | **全部 12 家官方 Agent 提供商（含 Antigravity / `google-ai-plan`）**统一纳入客户端管理，可从官方渠道下载并安装到 `~/.dsh/provider-agent-clients/<providerId>/`：6 家 npm 包 + 6 家官方 HTTPS 二进制（含 Google 官方 `agy` CLI 1.6.4，Windows 单文件 `.exe`、macOS / Linux `tar.gz` 内 `./antigravity`，强制 SHA-512 校验）；支持锁定版安装、npm 升级到 `latest`、本机已安装 CLI 默认静默接管（徽标「已接管本机安装 vX.Y.Z」）、按需「改用独立托管版（vX.Y.Z）」、切回系统 / 托管、卸载与取消；Claude 永久排除 |
| 自动换号 | 模型请求在产出内容前失败于 `QUOTA` / `AUTH` / `INVALID_CREDENTIAL` / `MISSING_CREDENTIAL` 时自动切换至下一个账号，单请求最多 2 跳，可按错误码配置或关闭 |
| 按提供商百分比自动压缩 | 仅按百分比配置。全局触发比例（1–100%，默认 80%）与「提供商阈值」列表控制 DSH 原生模型提供商。Antigravity 与 Grok Build 各自有默认关闭的「覆盖外部 Agent 默认阈值」开关；关闭时不注入阈值并绕过 DSH 原生压缩，使用外部 Agent 自己的默认值。开启后优先使用独立的提供商百分比，未设置时继承全局百分比，分别投影为 `AGY_CLI_AUTO_COMPACT_OVERRIDE: "<pct>%"` 与 `GROK_AUTO_COMPACT_THRESHOLD_PERCENT: "<pct>"`；旧固定 token 字段自动迁移移除。外部覆盖开关（`agentProviderOverrideEnabled`）目前仍仅作用于 `google-ai-plan` 与 `grok-build`；新增 10 家外部 Agent 均保持各自厂商默认压缩策略，不接收 DSH 全局或提供商百分比 |
| 用量账本与错误恢复 | 按 `<route>::<ref>` 与按模型维度（`models`，每账号与每日桶上限 64 个模型）记录请求/提示轮次、失败数与不重叠的输入/输出/缓存 Token，90 天滚动落盘；12 家 Agent 提供商的 ACP 提示轮次、模型与上报 Token 经 `$DSH_HOME/storages/provider-accounts/acp-pending/` spool 写入同一账本；配额窗口到达重置时间或额度恢复后自动清除早于探测时间的限流错误状态 |
| 提供商排序与目录名修正 | 设置页卡片、添加目录与用量分组按显示名称首字母（中文按拼音首字母）排列，不改动底层配置顺序；为 `opencode-go` 的 `deepseek-v4.1-flash` 修正显示名为 `DeepSeek V4.1 Flash 1214` |

## 支持的 Agent 提供商（12 家，永久排除 Claude）

| # | 提供商 ID | 显示名称 | 适配方式 | 隔离环境变量（多账号） |
|---|---|---|---|---|
| 1 | `google-ai-plan` | Antigravity（官方 CLI `agy`） | 独立适配：`agy-acp-proxy.js`，托管客户端安装官方 `agy` CLI 1.6.4（SHA-512），配额来自 `agy usage --json` | `HOME`、`USERPROFILE`（隔离目录，另设 `ANTIGRAVITY_GEMINI_DIR` 等） |
| 2 | `grok-build` | Grok Build | 独立适配：`grok-acp-proxy.js` | `GROK_HOME` |
| 3 | `github-copilot` | GitHub Copilot | 声明式外部 Agent：`external-agents.js` + `external-acp-proxy.js` | `COPILOT_HOME` |
| 4 | `codebuddy` | CodeBuddy / WorkBuddy Code | 声明式外部 Agent | `CODEBUDDY_CONFIG_DIR` |
| 5 | `kiro` | Kiro CLI | 声明式外部 Agent | `KIRO_HOME` |
| 6 | `devin` | Devin CLI | 声明式外部 Agent | `XDG_DATA_HOME`（Windows 同时设置 `APPDATA`） |
| 7 | `qoder` | Qoder CLI | 声明式外部 Agent | `HOME`、`USERPROFILE` |
| 8 | `auggie` | Auggie CLI | 声明式外部 Agent | `HOME`、`USERPROFILE` |
| 9 | `amp` | Amp | 声明式外部 Agent | `XDG_DATA_HOME` |
| 10 | `factory-droid` | Factory Droid | 声明式外部 Agent | `HOME`、`USERPROFILE` |
| 11 | `junie` | JetBrains Junie | 声明式外部 Agent | `HOME`、`USERPROFILE` |
| 12 | `muse-code` | Muse Code | 声明式外部 Agent | `HOME`、`USERPROFILE` |

- **归属原则**：能使用 API Key 或模型直连的走模型提供商（如 OpenCode Go、ChatGPT 订阅、Qwen Token Plan）；只有不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的才走 Agent 提供商。
- **不作为 Agent 提供商（4 家）**：`gemini-cli`（个人 Google AI Plan 已于 2026-06-18 迁至 Antigravity，即内部 ID `google-ai-plan`；Gemini API Key 走模型提供商 `google`）、`qwen-code`（免费 OAuth 已停，走模型提供商 `qwen-token-plan` API Key）、`cursor`（已与 Grok Build 合并，由 `grok-build` 覆盖）、`codex`（ChatGPT OAuth 订阅已由模型提供商 `chatgpt` 直连覆盖）。这 4 个 ID 不在 `EXTERNAL_AGENT_SPECS` 与 `provider-catalog.json` 的 Agent 条目中，`/api/provider-external-agents` 以 HTTP 400 拒绝。
- **Antigravity 命名**：Agent 提供商展示名称统一为 **Antigravity**（官方 CLI `agy`）；内部 provider ID `google-ai-plan`、路由 `acp-google-ai-plan`、凭据引用 `GOOGLE_AI_PLAN_SYSTEM` 与存储文件 `provider-google-accounts.json` 保持不变，用于既有数据兼容。
- **CodeBuddy / WorkBuddy Code**：显示名 **CodeBuddy / WorkBuddy Code**（ID `codebuddy`）。WorkBuddy Code CLI 与 CodeBuddy 共用 `codebuddy --acp` 入口，可执行文件为 `codebuddy` 或 `codebuddy-code`；WorkBuddy 桌面端内嵌程序没有独立 ACP 二进制，桌面端模型仍通过模型提供商的 WorkBuddy 本地网关接入（见下文「WorkBuddy（腾讯）」）。
- **显式运行时绑定**：10 家外部 Agent 中仅 `codebuddy`（`runtime: 'codebuddy'`）与 `devin`（`runtime: 'devin'`）在 `dsh-acp-adapter` profile 中写入显式 `runtime` 字段，其余 8 家不写该字段。
- **图标与 `catalogId` 映射**：12 家 Agent 提供商在设置页、添加目录与用量卡片使用内联官方 SVG（`grok-build` 使用既有 Grok 图标，`codebuddy` 复用 `workbuddy` 图标，其余来自 `dsh-acp-adapter` 的 `assets/agent-icons/icons.json`）；Grok Build 的 ACP profile（系统账号与托管版本、主/次账号）统一写 `catalogId: 'grok-build'` 与 `runtime: 'grok'`，Antigravity 的 ACP profile 写 `catalogId: 'antigravity-acp'` 与 `runtime: 'antigravity'`。
- **永久排除 Claude（MITNC-1.0 反 Claude 守卫）**：按 MITNC-1.0 许可（MIT + NO CLAUDE）与项目边界，本插件永久不适配 Claude Code（`claude` / `claude-acp`），也不接受名称、命令或参数包含 `claude` / `anthropic`（大小写不敏感）的自定义 Agent。`external-agents.js` 的 `FORBIDDEN_AGENT_PROVIDER_IDS` 拒绝这些内置 ID；`FORBIDDEN_CLIENT_PROVIDER_IDS` 同时拒绝客户端管理器的四个 Claude 别名；自定义 Agent 在保存与握手前由 `CLAUDE_GUARD_PATTERN` 检查 `id`、`name`、`command` 与 `acpArgs`，并从状态文件加载时再次过滤。`/api/provider-external-agents` 与 `/api/provider-agent-clients` 均返回 HTTP 400。
- **能力边界（仅限新增 10 家声明式外部 Agent）**：插件负责启用状态、账号标签、隔离目录、CLI 发现、ACP 启动投影与本地用量归账；登录凭据完全归官方 CLI 持有。其中 5 家提供 `npx` 回退（`github-copilot`、`codebuddy`、`qoder`、`auggie`、`factory-droid`），5 家没有 `npx` 回退（`kiro`、`devin`、`amp`、`junie`、`muse-code`）。10 家均可在账号弹窗内启动官方登录流程：GitHub Copilot、Factory Droid、Muse Code 使用 CLI 设备码轮询；Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp 使用 CLI 浏览器登录；CodeBuddy / WorkBuddy Code 使用 ACP `authenticate` 的四种方式；JetBrains Junie 显示带隔离环境的终端命令并等待凭据出现。新增账号只在认证成功后写入状态文件；对同一提供商的相同公开身份（`identityKey`）返回 `duplicate: true` / `ACCOUNT_ALREADY_EXISTS` 并清理临时隔离目录；仅 GitHub Copilot 另外读取 `config.json` 的公开用户名。官方 CLI 没有插件可调用的独立额度查询命令时，`/api/provider-external-agents` 对应的余额适配器直接报告不可用，用量面板仍展示本地 Token / 请求 / 失败统计，配额区域标明不可用。外部自动压缩百分比覆盖开关（`agentProviderOverrideEnabled`）仍只作用于 Antigravity（`google-ai-plan`）与 Grok Build（`grok-build`），这 10 家保持各自厂商默认压缩策略。
- **托管客户端（全部 12 家）**：全部 12 家官方 Agent 提供商（含 Antigravity / `google-ai-plan`）均支持从官方渠道下载并安装到 `~/.dsh/provider-agent-clients/`，也可继续使用本机已安装 CLI 或适用的 `npx` 回退；本机已安装 CLI 且尚无托管版时默认静默接管。登录凭据与账号隔离目录不受安装、升级、卸载影响。详见下文「Agent 托管客户端（12 家）」。

### 自定义 Agent（ACP）

在 **设置 → 提供商 → ＋ 添加提供商 → 自定义 Agent（ACP）** 中接入任意通过 stdio 说 ACP 的 CLI：

- **必填与自动派生**：只有 **启动命令** 必填（PATH 中的命令名或可执行文件绝对路径）。**显示名称** 留空时取启动命令的 basename 并去除 `.exe`、`.cmd`、`.bat`、`.com`、`.ps1`、`.sh`、`.mjs`、`.cjs`、`.js` 后缀；路由 ID 由名称或命令名转为小写 slug 自动派生（`acp-<id>`），避开 `grok*`、`google-ai-plan`、`antigravity`、`kimi`、`acp-*` 与全部内置 ID，同名冲突依次追加 `-2`、`-3`。用户仍可在高级选项显式填写 `ACP 启动参数` 与静态环境变量。
- **结构化环境变量编辑器**：静态环境变量在添加与编辑表单中按行维护，每行包含变量名、变量值与删除按钮，另有「＋ 添加环境变量」追加一行；变量名必须匹配 `[A-Za-z_][A-Za-z0-9_]*`、不可重复，禁止覆盖 `DSH_HOME`、`PATH`、`SystemRoot`、`ComSpec` 与用量事件变量。变量值按原文字符串保存；空行被忽略。
- **默认 `home-full` 隔离**：新建自定义 Agent 不要求选择隔离方式，统一默认 `home-full` 并支持立即添加隔离账号。隔离账号目录默认是 `$DSH_HOME/provider-agent-auth/<id>/<accountId>`，启动时注入 `HOME`、`USERPROFILE`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`，Windows 另外注入 `APPDATA` 与 `LOCALAPPDATA`；默认的 `host` 账号（「默认环境」）使用宿主环境。历史状态中显式保存的 `home` / `env` / `none` 仍可读取；`none` 不支持多账号隔离。
- **握手测试与投影**：创建前可点击 **测试 ACP 握手**，Host 使用试运行参数执行真实 ACP `initialize`（超时 15000 ms）并返回 `agentName`、`protocolVersion` 与耗时；保存后立即投影为 `dsh-acp-adapter` 的 `acp-<id>` profile，由 `external-acp-proxy.js` 以 stdio 转发。认证仍由该 CLI 自己负责；插件不读取其令牌。**用量限制**：当前 `ACP_USAGE_PROVIDERS` 仍只列出 12 家内置 Agent，代理为自定义 ID 写出的用量事件会被 `dispatchAcpUsageEvent()` 拒绝，因此自定义 ACP Agent 的提示/Token 暂不进入本地用量账本。
- **管理**：已启用的自定义 Agent 带「自定义 ACP」标签；弹窗支持 **编辑 ACP 配置**、添加隔离账号、设为当前、重命名、测试连接、移除账号/提供商，以及多账号 **负载均衡** 开关（详见下文「多账号登录、负载均衡与使用中保护」）。

## 多账号登录、负载均衡与使用中保护

- **登录前置与重复检测**：10 家外部官方 Agent 的账号弹窗都提供官方登录入口，新账号的隔离目录在认证完成前只作为临时目录，成功后写入 `provider-external-agents.json`；取消、失败或发现重复时清理该目录，不留下占位账号。重复判定使用公开身份 `identityKey`（`uid`、小写邮箱或小写用户名），先比对新登录结果，再比对已存账号的公开元数据；命中时返回 `duplicate: true` 与 `code: 'ACCOUNT_ALREADY_EXISTS'`，提示已添加账号名称。ChatGPT 订阅与 Grok Build 登录同样拒绝相同账号：`/api/provider-accounts-chatgpt/poll` 返回 `status: 'duplicate'` / `duplicate: true` / `code: 'ACCOUNT_ALREADY_EXISTS'`，Grok Build 登录状态返回 `duplicate: true` / `code: 'ACCOUNT_ALREADY_EXISTS'`。旧 `dist/gemini.js`、`/api/provider-accounts-gemini/*` 与 `gemini-oauth` 模型路由已彻底退役下线；历史配置中的 `gemini-oauth` 由 `retireModelProviderEntries` 自动清理。Google 用户改用 **Gemini API (`google`)** API Key 或 **Antigravity (`agy`)** Agent 提供商。
- **新会话持久化轮询**：模型侧 `ChatGPT` 订阅与 12 家 Agent 提供商支持 `loadBalance` 开关（至少 2 个就绪账号时生效）。ChatGPT 由 Host 的 `balancedOAuthRef()` 调用 `selectBalancedAccount()`：同一 DSH 会话绑定首个账号（内存 LRU 上限 4096），新会话推进 `$DSH_HOME/provider-load-balance.json` 中的每提供商游标；失败重试可传入 `excludeIds` 跳过账号。`llm-pi-ai` API Key 路由不读取 `loadBalance`，始终按当前 `apiKeyEnv` 调用。缓存文件写入使用跨进程锁与原子重命名；多个代理同时启动时按就绪账号列表推进游标。
- **Agent 新会话选号**：Antigravity、Grok Build、10 家外部官方 Agent 及自定义 ACP Agent 每次启动新的 ACP 代理进程时，分别由 `applyGoogleLoadBalance()`、`applyGrokLoadBalance()`、`applyExternalLoadBalance()` 读取同一轮询文件并选择下一个就绪账号。代理进程内始终使用所选账号的隔离环境与 `usageRef`；下一个 ACP 会话再推进游标。因为每个 ACP 代理进程就是一次新会话，当前实现不跨进程保留 Host 内存中的会话粘性绑定。开关关闭或可用账号少于 2 个时保持原有活动账号行为。自定义 ACP Agent 的 `usageRef` 虽写入代理环境，但其用量事件目前因 `ACP_USAGE_PROVIDERS` 固定名单而不进入本地账本。
- **故障切换与换号**：模型请求在尚未输出内容前失败于 `QUOTA`、`AUTH`、`INVALID_CREDENTIAL` 或 `MISSING_CREDENTIAL` 时，`failoverStream()` 执行自动换号并重发，单请求最多 2 跳，可在界面关闭或调整错误码；输出内容后不重试。`llm-pi-ai` API Key 路由由 `switchPiAiAccount()` 改写 `apiKeyEnv`；ChatGPT 不修改 `llm-pi-ai`，由内部重试选项 `FAILOVER_ACCOUNT_REF` 传递切换后的账号引用：`selectNextChatGptAccount()` 分三步选号——① 当 `loadBalance === true` 且存在有效 `sessionId`（非空字符串或数值）时，先调用 `selectBalancedAccount()`（传入由 `tried` 中已试账号的 `id` 组成的 `excludeIds`，以及 `providerId`、`accounts`、`activeId`、`loadBalance: true`、`sessionId`、`env`）尝试选出未在 `tried` 中的候选账号；② 若未开启 `loadBalance`、无有效 `sessionId`，或均衡选号未返回可用候选（`selectBalancedAccount()` 抛错、返回空值或返回已在 `tried` 中的账号），则从当前 `ref` 之后环绕账号列表扫描并跳过 `tried` 中的已试账号（不经 `excludeIds`）；③ 最终选出候选后，只要 `loadBalance === true` 且存在有效 `sessionId`，无论该候选来自均衡选号还是列表回退扫描，都会调用 `setSessionBinding()` 更新该会话绑定。锁定的 ACP 进程账号由官方 CLI 与适配器的恢复/重试逻辑处理，不会在进程内切换到另一个账号。
- **使用中两层保护**：`account-leases.js` 为运行中的三类 ACP 代理创建 `$DSH_HOME/provider-active-leases/*.json` PID 租约（仅保存 `providerId`、`accountId`、`pid` 与 `startedAt`），Host 对模型与一次性子代理的流式请求维护内存 `inFlight` 计数。`checkAccountInUse()` 汇总两者：`remove-account`、`remove-provider` / `disable` 命中时返回 HTTP 409 `{ ok: false, code: 'ACCOUNT_IN_USE', inUse: true, count }`，不删除账号、提供商或隔离目录；模型账号删除由前端先请求 `GET /api/provider-accounts-in-use?provider=<id>&ref=<ref>`，命中时返回 `inUse: true` 并在删除弹窗内提示。第二层为界面确认：当前默认账号或最后一个账号在移除前显示变更后的目标账号或停用影响，并要求再次确认；失效 PID 与无效租约文件在扫描时清理。

## Agent 托管客户端（12 家）

全部 12 家官方 Agent 提供商（Antigravity / `google-ai-plan`、Grok Build 与 10 家声明式外部 Agent）均纳入统一客户端管理，可从 Google、xAI、GitHub 等官方分发渠道下载并安装到 `$DSH_HOME/provider-agent-clients/`（未设置 `DSH_HOME` 时为 `~/.dsh/provider-agent-clients/`）；Claude 永久排除。其中 Antigravity 安装的是 Google 官方 `agy` CLI，锁定 `1.6.4`。

| 分发方式 | 提供商 | 版本与升级 | 完整性 |
|---|---|---|---|
| npm 包（6 家） | `grok-build`、`github-copilot`、`codebuddy`、`qoder`、`auggie`、`factory-droid` | 默认安装 `dsh-acp-adapter` 的 `registry.json` 锁定版本；`upgrade` 接受 `target: 'locked'` 与 `target: 'latest'`（`latest` 仅 npm） | npm 在隔离前缀安装锁定包；安装后校验 `package.json` 版本与 `bin` 入口 |
| 官方 HTTPS 二进制（6 家） | `google-ai-plan`（Antigravity）、`devin`、`amp`、`junie`、`muse-code`、`kiro` | 仅安装注册表锁定版本；`upgrade` 只接受 `target: 'locked'` | Antigravity 强制 SHA-512；`amp`、`muse-code`、`kiro`（支持平台）有上游 `sha256` 时强制校验；`devin`、`junie` 当前上游未提供哈希，标为 `https-only` 并记录实际下载的 `sha256` 与 `sha512` |

- **Antigravity 官方 `agy` CLI 1.6.4**：Antigravity（`google-ai-plan`）托管安装和升级下载 Google 官方 `agy` CLI，锁定 `1.6.4`。Windows 使用单文件 `.exe`（x64 为 `cli_windows_x64.exe`，槽位入口 `agy.exe`，`launchMode: native`）；macOS / Linux 使用 `tar.gz` 归档，归档内入口为 `./antigravity`；注册表共提供 6 个平台包（`darwin-aarch64`、`darwin-x86_64`、`linux-x86_64`、`linux-aarch64`、`windows-x86_64`、`windows-aarch64`）。下载流式计算 SHA-512 并与注册表 `sha512` 比对，不一致时任务失败、`job.errorCode` 为 `SHA512_MISMATCH` 并清理 staging 临时目录。`dsh-acp-adapter` 的 `assets/registry/registry.json` 与 `assets/registry/executables.json` 中 `antigravity-acp` 已同步切换为官方 `agy` CLI 1.6.4；隔离账号登录（`agy login --no-browser`）、状态（`agy login --status`）、配额（`agy usage --json`）与 ACP（`agy acp`）统一使用同一解析出的可执行文件。
- **Antigravity 的界面与热切换**：`Antigravity 账号` 弹窗顶部与 `AddProviderDialog` 选中 Antigravity 时都显示客户端管理面板；安装、切换或卸载后自动刷新账号状态并重新投影 `projectGoogleAcp`。`registerGoogleAgent` 注册的 provider 与 `/api/provider-google-accounts` 路由按请求实时调用 `resolveAgy()`，无需重启即可在托管版与本机安装之间热切换。
- **本机已安装 CLI 默认静默接管**：当本机已安装官方 CLI 且尚未安装托管版时，界面默认直接使用本机安装并显示来源徽标 **已接管本机安装 vX.Y.Z**，下方以中性信息条展示本机路径与版本，不显示冲突警告。需要版本隔离时可点击次级按钮 **改用独立托管版（vX.Y.Z）**，将锁定版安装到 `$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/`；本机 CLI 与已有账号保持不变。后端裸 `install` 动作仍保留 HTTP 409 `SYSTEM_CONFLICT`（附 `systemPath`、`systemVersion`）防误覆盖：只有直接调用裸安装且命中本机已安装时才要求确认；正常界面点击次级按钮直接发送 `takeover`，不经过该 409。
- **目录隔离**：托管客户端位于 `$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/`，活动槽位记录在 `<providerDir>/active.json`（先写临时文件再原子重命名）；来源偏好与待清理槽位记录在 `$DSH_HOME/provider-agent-clients/state.json`。它与账号目录 `$DSH_HOME/provider-agent-auth/` 分离：安装、升级、卸载不读取、不复制也不删除账号登录态；模块不修改系统 CLI 或 `PATH`，写入副作用仅限托管客户端根目录。
- **来源切换与重投影**：托管版与系统版同时存在时，可在 **切回系统安装**（`use-system`）与 **切回托管版**（`use-managed`）之间切换；托管版可执行 **更新到锁定版**（`upgrade`，`target: 'locked'`），npm 包另有 **升级到最新版**（`target: 'latest'`）与 **卸载托管版**（`uninstall`）；卸载后如本机仍有安装，来源回落为已静默接管的本机安装。每次成功安装、接管、切换、升级或卸载都会自动重投影 `dsh-acp-adapter` 中受管的 Grok Build、外部 Agent 或 Antigravity（`google-ai-plan` → `projectGoogleAcp`）profile。
- **启动来源顺序**：显式自定义命令优先；否则按来源偏好选择，`auto` / `managed` 先托管版再系统安装，`system` 先系统安装再托管版；两者都没有时，带 `npx` 回退的 5 家外部 Agent 使用 `npx -y <包>`，其余报告未检测到 CLI。`grok-build` 的系统候选为 `~/.grok/bin/grok[.exe]`（遵循 `GROK_HOME`）；Antigravity 的解析由 `resolveAgy()` 完成，未安装托管版时沿用显式路径 → 官方安装位置（Windows `%LOCALAPPDATA%\agy\bin\agy.exe`、其他平台 `~/.local/bin/agy`）→ `agy`（`PATH`）。托管启动由 `active.json` 决定：Node 入口经当前 Node 进程启动（`launchMode: 'node'`），原生二进制直接启动（`launchMode: 'native'`）。
- **操作任务**：同一提供商同一时刻只允许一个安装、升级或接管任务，重复提交返回 HTTP 409 `JOB_IN_PROGRESS`；任务返回阶段、下载字节数、百分比与最近日志（最多 20 行），界面在任务运行期间每秒查询状态并显示进度，可 **取消**。取消会中止下载或终止子进程、清理 staging 临时目录，任务状态记为 `cancelled`（`errorCode: 'CANCELLED'`）。
- **下载与归档边界**：官方 HTTPS 下载仅允许注册表声明的主机及 GitHub Release 重定向主机，最多 5 次重定向，单文件上限 512 MiB，下载超时 180000 ms；哈希不一致时任务失败，`job.errorCode` 为 `SHA512_MISMATCH` 或 `SHA256_MISMATCH`。下载过程同时计算 `sha256` 与 `sha512` 并写入 `active.json`、任务结果与日志。ZIP / tar.gz 解压前逐条目校验，拒绝 NUL、绝对路径、驱动器前缀、`..` 与冒号，并确认条目解析后位于目标目录内（失败时任务错误码为 `UNSAFE_ARCHIVE_ENTRY`）。Windows 上旧槽位无法删除时，任务仍可完成，旧槽位名写入 `pendingCleanupSlots` 并置 `pendingCleanup: true`，后续刷新状态或重试清理时再次删除。
- **平台限制**：`kiro` 的官方注册表未提供 Windows 分发包，Windows 上托管安装不可用（状态带 `unsupportedReason`，`install` 返回 HTTP 400 `PLATFORM_UNSUPPORTED`），可继续使用系统 `kiro-cli` / `kiro` 或改在其他平台安装；Antigravity 的官方包覆盖 6 个平台（含 Windows 单文件与 macOS / Linux `tar.gz`）；其余二进制按注册表在支持平台提供对应包。
- **接口**：`GET /api/provider-agent-clients` 返回 12 家提供商的状态（锁定版本、平台支持、托管与系统安装、来源偏好、`conflict`、`effectiveSource`、`systemAdopted`、`managed.sha512`、待清理槽位、任务）与 `jobs` 列表；`?refresh=1` 重新探测系统版本并重试待清理。`POST /api/provider-agent-clients` 接收 JSON `{ action, provider, ... }`，支持 `refresh`、`cancel`、`install`、`takeover`、`upgrade`、`uninstall`、`use-system`、`use-managed`；Claude ID 返回 HTTP 400 `FORBIDDEN_PROVIDER`，未知 ID 返回 HTTP 400 `UNKNOWN_PROVIDER`。状态码与响应形状见 [插件开发文档](docs/DEVELOPMENT.md)。

## 凭据与登录模式

插件不发明新的登录方式，也不做任何反代转发，按提供商类别明确凭据归属：

- **Agent 提供商（官方 CLI 原生登录，免反代）** —— 适用于不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的官方 Agent CLI，当前覆盖 12 家非 Claude 官方 Agent；另可添加自定义 Agent（ACP）。登录态与令牌完全由官方 CLI 自行保存与刷新（`agy` 隔离目录、`GROK_HOME/auth.json`，以及新增 10 家各自的官方 CLI 目录或隔离目录）。本插件不读取或保存其明文令牌，只维护多账号目录索引、ACP 启动投影与本地用量归账；对新增 10 家只做标记文件存在性检查，其中仅 GitHub Copilot 另外从 `config.json` 读取公开用户名（`last_logged_in_user.login`，缺失时取 `logged_in_users[0].login`）用于展示，不读取或保存令牌。10 家外部 Agent 的账号弹窗均提供官方登录前置流程（CLI 设备码/浏览器登录、ACP `authenticate` 或 Junie 终端交互式），对新账号先使用临时隔离目录，认证成功后写入状态，并对相同公开身份 `identityKey` 拒绝重复账号；具体流程见下文「多账号登录、负载均衡与使用中保护」。旧 `GROK_BUILD_OAUTH` 与 `dist/grok.js` 已退役；旧 `dist/gemini.js`、`/api/provider-accounts-gemini/*` 与 `gemini-oauth` 模型路由也已彻底退役下线，历史配置中的 `gemini-oauth` 由 `retireModelProviderEntries` 清理，Google 用户使用 **Gemini API (`google`)** API Key 或 **Antigravity (`agy`)** Agent 提供商。
- **模型提供商 · API Key（默认）** —— 目录提供商与自定义兼容端点共用。凭据保存在 DSH 的 credential store，插件配置只写引用名（如 `OPENCODE_GO_API_KEY_1`），不落明文。
- **模型提供商 · 订阅 OAuth（ChatGPT 订阅；WorkBuddy 走本地网关）** —— ChatGPT Plus / Pro / Business / Enterprise 订阅通过设备码流程登录，令牌保存在 DSH credential store 并自动刷新，由 `dist/chatgpt.js` 转换 Codex Responses 流式事件。WorkBuddy 走本地网关。本插件不再提供 Gemini OAuth 模型路由：`dist/gemini.js` 与 `gemini-oauth` 已彻底退役下线，Google 用户请使用 **Gemini API (`google`)** API Key 或 **Antigravity (`agy`)** Agent 提供商。详见 [ChatGPT 订阅](docs/DEVELOPMENT.md#chatgpt-subscription-native-oauth)。

## 华为云（MaaS）

华为云的模型服务有两层，只有其中一层能接进 DSH：

- **MaaS（ModelArts 模型即服务）** —— 官方 OpenAI 兼容端点 + API Key，按 token 计费。在 **添加提供商 → 华为云 MaaS** 中选择即可，协议为 `openai-completions`，凭据引用为 `HUAWEI_MAAS_API_KEY`。端点按控制台站点填写：中国站（西南-贵阳一）为 `https://api.modelarts-maas.com/openai/v1`，国际站（中国-香港）为 `https://api-ap-southeast-1.modelarts-maas.com/openai/v1`；页面仅预填中国站端点并允许修改，模型 ID 列表默认留空，模型列表可手工编辑。
- **API Key 按区域创建且不支持跨区域使用**，新建后通常需要等待几分钟生效。探测模型是可选操作：不探测或探测返回 401 时，页面会显示失败原因，但仍可保存提供商和密钥。模型 ID 列表默认留空：可通过 **探测模型** 自动填入，也可手工填写，或先留空保存后再点击卡片上的 **编辑模型** 补填。没有模型 ID 时不会写入空的 `llm-pi-ai` 路由，卡片显示「待填模型 / 密钥已保存，未启用路由」；补填至少一个 ID 后才会创建生效路由，清空模型会移除路由但保留提供商、账号和密钥。保存不代表凭据已通过验证，实际请求仍由服务端鉴权。
- **码道（CodeArts Agent）** —— 订阅制 IDE 产品（个人体验版免费，可升级套餐），登录走华为云账号浏览器 SSO。它**没有公开 API**：模型调用由本地 AgentKernel 经 `snapengine-apig.cn-north-7.myhuaweicloud.com` 用 `X-Auth-Token`（IAM 临时令牌）发起。要把它接进来只能复制官方客户端的请求，令牌约 24 小时过期且没有免密的刷新路径——插件不会存你的账号密码，所以这条路目前不做内置适配。

说明（2026-12）：OpenAI SDK 的 `base_url` 需要带 `/openai/v1` 路径，原先预填的 `/v1` 不是文档中的兼容接口基址。对 `…/v1/models`、`…/openai/v1/models`、`…/v1/chat/completions`、`…/openai/v1/chat/completions` 和 `…/v2/chat/completions` 发送占位 Bearer Key 时，五个地址都返回 HTTP 401 与 `ModelArts.81003`，因此单看 401 无法区分是密钥、区域还是路径问题；插件会同时修正预填基址并允许跳过探测保存。参考：[华为云 OpenAI 兼容接口（中国站）](https://support.huaweicloud.com/model-call-maas/model-call-021.html)、[首次调用大模型 API（国际站）](https://support.huaweicloud.com/intl/zh-cn/qs-maas/qs-maas-0001.html)。

## WorkBuddy（腾讯）

WorkBuddy / CodeBuddy 是订阅制桌面端，模型调用走私有协议（上游 `https://copilot.tencent.com`），
凭的是登录态里的 access token + refresh token，**没有公开 API**。社区已有维护中的转换网关
[workbuddy2api](https://github.com/syh0119/workbuddy2api)：本地起一个 OpenAI 兼容服务，把账号里的
模型（DeepSeek / Kimi / GLM / 混元 / MiniMax 等）暴露成 `/v1`，带积分看板与密钥分发。

> 运行 **CodeBuddy / WorkBuddy Code 官方 CLI** 的用户可直接使用 Agent 提供商 **`codebuddy`**（显示名 **CodeBuddy / WorkBuddy Code**）：WorkBuddy Code CLI 与 CodeBuddy 共用 `codebuddy --acp` 入口，登录态由官方 CLI 持有，见下文「支持的 Agent 提供商」。WorkBuddy 桌面端内嵌程序没有独立 ACP 二进制；桌面端的私有协议模型仍按本节通过本地网关接入。

WorkBuddy 已内置为提供商预设：**添加提供商 → WorkBuddy（网关）**

```
端点      http://127.0.0.1:8000/v1          ← workbuddy2api 的默认地址
协议      openai-completions
凭据引用  WORKBUDDY_API_KEY                 ← 网关 /admin 面板里生成的密钥
```

步骤：

1. 跑网关：`cp .env.example .env` → `python tools/get_token.py --write` → `python server.py`
2. 打开 `http://127.0.0.1:8000/admin` 生成分发密钥
3. 插件里选 WorkBuddy 模板、粘密钥、点「探测模型」（网关自带 `GET /v1/models`）

为什么不内置适配：私有协议由网关维护（token 轮换、积分计费、反封号策略都在那边），在插件里重写
一遍会随上游变化腐烂；网关对外就是标准 OpenAI 协议，多账号、换号、用量面板在本插件侧照常生效。

## 安装

```sh
# 从 npm（预构建，免构建授权）
dsh plugin --profile desktop add @sirnple/dsh-provider-hub

# 或从 GitHub Release 的预构建 tarball
dsh plugin --profile desktop add https://github.com/sirnple/dsh-provider-hub/releases/latest/download/dsh-provider-hub.tgz
```

本地开发用 `link:` 指向本仓库根目录（根 `package.json` 是唯一包清单）：

```
<profile>/package.json            "@sirnple/dsh-provider-hub": "link:C:/path/to/dsh-provider-hub"
<profile>/dsh.profile.bundles     "@sirnple/dsh-provider-hub"
```

根目录是唯一的 TypeScript 单包：`dist/` 下全部 51 个 JS（21 个顶层 Host 入口、29 个 `dist/lib/` 模块与 `dist/client.js`）以及 `dist/lib/clients/locked-registry.json` 都是 `npm run build` 的产物，由根 `.gitignore` 的整目录规则 `/dist/` 忽略，不再提交到 Git；新检出的仓库没有 `dist/`，构建会自动创建。克隆仓库或切换分支后，先执行 `npm ci && npm run build`，再运行测试或用本地 DSH `link:` 加载仓库根目录。CI（`.github/workflows/ci.yml`）与发布工作流（`.github/workflows/publish.yml`）都会在校验与打包前自动执行 `npm run build`。`npm pack .` 不受 `.gitignore` 影响：根 `package.json` 的 `files` 白名单把全部 51 个 JS、`dist/lib/clients/locked-registry.json` 与 13 个静态/清单文件（含 `PLUGIN_GUIDE.md`）打进 tarball，连同 npm 自动附带的 `package.json` 与 `LICENSE` 共 67 个文件。

宿主需要 `@deepseek-ai/schemastery`（peer dependency，profile 里通常已有）。设置命名空间是 Loader 行 id
`provider-accounts`，与包名解耦，所以改包名不会丢已有配置。

## 界面

**设置 → 提供商**

- 提供商卡片：id、是否目录提供商、当前活跃账号；每行一个账号，含凭据引用、配额条、今日用量
- 添加提供商：列表底部的内联表单参考原生模型设置；三个页签分别为第三方提供商（从列表选择后填 API Key）、自定义模型 API（协议 + 地址 + 模型列表）与自定义 Agent（ACP）。Agent 提供商：Antigravity（`agy`）、Grok Build 与 10 家声明式外部官方 Agent（GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI 等）都在「智能体」分组管理多账号投影、状态检测与托管客户端；在「＋ 添加提供商 → 第三方提供商 → 提供商选择框的「智能体」分组」中选择后，卡片显示摘要、来源与完整性状态（托管版、已接管本机安装、本机安装、自定义路径、npx 回退或未安装；npm 锁定版、SHA-512 校验、SHA-256 校验或官方 HTTPS 下载）与隔离环境变量提示，可填自定义命令路径并点击「添加并启用」；卡片同时内嵌托管客户端面板，可安装官方客户端。启用后出现在主列表「智能体」分组（在 Grok Build、Antigravity 之后），点击「管理账号」可使用登录前置流程添加隔离账号（10 家外部 Agent 均提供相应官方登录入口并检测重复账号）、设为当前、重命名、测试连接（真实 ACP `initialize` 握手）、管理托管客户端、切换负载均衡或移除账号/提供商。
- 自定义 Agent（ACP）：在「＋ 添加提供商」切换至「自定义 Agent（ACP）」，仅启动命令必填，名称留空时默认取命令名；ACP 参数与静态环境变量（按行编辑变量名与值）可选。可先点击「测试 ACP 握手」验证，再保存并立即投影为 `acp-<id>` 路由；已启用行带「自定义 ACP」标签，点击「管理账号」可编辑 ACP 配置、添加隔离账号、设为当前、重命名、测试连接、切换负载均衡或移除账号/提供商。隔离账号默认采用 `home-full` 标准目录隔离。
- 自动换号开关：错误码可勾选，显示「每个请求最多切换几次」
- Agent 托管客户端面板：全部 12 家官方 Agent 的添加卡片、账号弹窗（含「Antigravity 账号」弹窗顶部）与 Grok 设置区提供托管客户端状态与操作按钮，包括「安装客户端（v<锁定版>）」「改用独立托管版（v<锁定版>）」「更新到锁定版」「升级到最新版」「切回系统安装」「切回托管版」「卸载托管版」「重新检查」与运行中任务的「取消」；本机已安装 CLI 且尚无托管版时，状态行显示徽标「已接管本机安装 vX.Y.Z」，下方中性信息条展示本机路径与版本并提供次级按钮「改用独立托管版（vX.Y.Z）」，不显示冲突警告；状态行还显示托管版、本机安装、自定义路径、npx 回退、未安装等来源标签、锁定版本与完整性标签（npm 锁定版、SHA-512 校验、SHA-256 校验、官方 HTTPS 下载）。详见下文「Agent 托管客户端（12 家）」
- 自动压缩阈值：全局百分比滑块与统一的“提供商阈值”列表。DSH 原生模型提供商每行一个独立百分比开关，关闭继承全局。Antigravity 与 Grok Build 各有一个默认关闭的“覆盖默认阈值”主开关；主开关关闭时显示“使用外部 Agent 自身默认阈值”，不显示内部百分比控件，不写阈值环境变量，DSH 原生压缩 wrapper 也跳过该路由。只有打开主开关后，才发送已保存的提供商单独百分比，未设置时继承全局。外部 Agent 的新设置在下一次新会话启动或恢复新进程时生效，已运行进程保留原环境；代理在启动官方 CLI 前删除关闭状态的空标记变量，避免继承 Host 的同名设置。旧 ChatGPT `272000` 等数字配置会在加载时迁移移除。压缩阈值确实作用于实际压缩，但不代表 `dsh-context` 会显示它：上游 `dsh-context@0.97.0` 与 `0.100.1` 固定按 `window × 80%` 估算触发线，不读取 DSH 引擎的实际策略。本插件不再发布私有全局钩子、不修改 `dsh-context` 的安装文件；待上游适配 DSH 后续公开的压缩策略后再消费。外部覆盖开关（`agentProviderOverrideEnabled`）只列出并作用于 Antigravity（内部 provider ID `google-ai-plan`）与 Grok Build（`grok-build`）；10 家声明式外部 Agent 没有覆盖开关，保持各自厂商默认压缩策略。具体边界见 [插件开发文档](docs/DEVELOPMENT.md)。面向普通用户的使用场景和步骤见 [使用说明](PLUGIN_GUIDE.md)。
- 目录导入：把已在 `llm-pi-ai` 里手配的路由纳管，不改动密钥与模型

**设置 → 用量与余额**，与内置会话面板里的用量分栏共用同一份快照

- 逐提供商分块，逐账号一行：预付费金额、窗口配额进度条、今日 `tokens · 请求 · 失败`
- 用量侧栏以整行账号为一个官方 `HoverCard` 锚点，锚点横向铺满提供商灰色分组的左右边缘，因此 `gap: 16` 与官方 Forge 的变更请求行一样从可见灰色分组外沿量起；悬停行内任意位置只在分组左侧外部打开一张主题卡片，不覆盖面板内容，行内文字仍保留原来的左右留白。卡片展示账号状态、各配额窗口的百分比、金额、倒计时、本地重置时间、限流标记，以及今日精确的输入/输出/总 Token、请求和失败数；金额、倒计时和日期使用固定语义行，状态句在标点处换行
- 设置页的提供商标题和账号行同样使用官方主题 `HoverCard`，从居中设置卡片右侧打开，间隔同样为 `gap: 16`：提供商卡展示类型、账号数、当前账号与凭据引用，账号卡展示账号、提供商、登录或配置状态、凭据引用、配额重置与今日用量，并说明卡片上现有登录、切换、测试、编辑和移除按钮的用途。状态点、凭据引用、账号切换按钮和提供商标签不再显示 `Tooltip` 或浏览器原生 `title`；仅刷新余额按钮与模型标识保留官方 `Tooltip` 的短提示
- 唯一手动动作是「刷新余额」（会真的打上游计费接口）；本地账本自动读

## 模型提供商列表与统一编辑

- **统一模型列表编辑器（`ModelListEditor`）**：添加预置端点（如华为云 MaaS）、添加自定义兼容端点时的「探测模型」，以及已有模型提供商的模型编辑，全部使用同一个可勾选列表组件，不再使用多行文本框。每一行包含勾选框、模型 ID、显示名称（与 ID 不同时）以及上下文窗口/视觉标签，右侧 `×` 可移除；探测结果合并进列表并默认勾选，保留用户已取消勾选的既有行。
- **搜索与批量操作**：列表超过 6 项时显示搜索框，按模型 ID 或名称筛选；「全选 / 取消全选」作用于当前筛选后可见的行；「清空」移除全部行。底部输入框支持按逗号、空格或换行批量输入模型 ID（含中文逗号、分号），按回车或点「添加」加入并勾选；重复 ID 只重新勾选，不重复创建。保存时只提交已勾选的模型。
- **每行统一「编辑」入口**：设置页模型提供商列表的每一行都提供「编辑」按钮（原生 OAuth 提供商也在内），打开统一编辑窗口。目录提供商可改显示名称、覆盖或清空 `baseURL`（留空使用默认端点）、通过「探测模型」或手工添加模型保存为覆盖，或用「恢复内置目录」撤销覆盖并回到内置模型目录；自定义兼容端点可改显示名称、`baseURL`、协议 `api` 与模型列表；原生 OAuth 提供商只改显示名称，登录状态与路由保持不变。窗口底部提供「移除提供商」，确认弹窗可另行选择是否同时清除已保存的密钥。
- **模型覆盖的影响**：目录提供商未探测也未手动添加模型时保持使用内置目录（显示「使用内置目录」）；一旦探测或加入模型即进入覆盖状态，保存后只使用列表中已勾选的模型。自定义端点在模型列表为空时保存会移除生效的 `llm-pi-ai` 路由，但保留提供商、账号和密钥，卡片显示「待填模型 / 密钥已保存，未启用路由」；之后可通过行内 **编辑** 或卡片上的 **编辑模型** 补填并重新创建路由。

## 一次请求怎么选账号

**模型提供商 · API Key 路由（`llm-pi-ai`）**

1. 会话模型选中某个路由（如 `opencode-go`）。
2. 插件把该路由的 `apiKeyEnv` 指向当前活跃账号的凭据引用。
3. pi-ai 用这条引用向提供商发请求。
4. 若在产出内容前失败且错误码命中换号规则，`failoverStream()` 调用 `switchPiAiAccount()` 通过 `configEditor` 改写 `apiKeyEnv` 到下一条账号并重发（最多 2 跳）。
5. 无论成败，结果都记进对应账号的账本。

`llm-pi-ai` API Key 路由不读取 `loadBalance` 开关，始终使用当前账号；同一时刻一个路由只有一个活跃账号。

**模型提供商 · ChatGPT 订阅**

`loadBalance` 关闭、未提供 `sessionId` 或可用账号少于 2 个时，`balancedOAuthRef()` 使用当前账号。开关打开且至少 2 个就绪账号时，`selectBalancedAccount()` 为新 DSH 会话推进持久化轮询游标并将该会话绑定到选中的账号；同一会话的后续请求复用该绑定（Host 内存 LRU 上限 4096）。失败重试时，`selectNextChatGptAccount()` 分三步选号：① 当 `loadBalance === true` 且存在有效 `sessionId`（非空字符串或数值）时，先调用 `selectBalancedAccount()`（传入由 `tried` 中已试账号的 `id` 组成的 `excludeIds`，以及 `providerId`、`accounts`、`activeId`、`loadBalance: true`、`sessionId`、`env`）尝试选出未在 `tried` 中的候选账号；② 若未开启 `loadBalance`、无有效 `sessionId`，或均衡选号未返回可用候选（`selectBalancedAccount()` 抛错、返回空值或返回已在 `tried` 中的账号），则从当前 `ref` 之后环绕账号列表扫描并跳过 `tried` 中的已试账号（不经 `excludeIds`）；③ 最终选出候选后，只要 `loadBalance === true` 且存在有效 `sessionId`，无论该候选来自均衡选号还是列表回退扫描，都会调用 `setSessionBinding()` 更新该会话绑定。ChatGPT 的 `failoverStream()` 不修改 `llm-pi-ai`，而是把选中的账号引用写入内部重试选项 `FAILOVER_ACCOUNT_REF`，由 ChatGPT 适配器与账本监听器读取；单请求最多 2 跳，已输出内容后不重试。

**Agent 提供商（Antigravity、Grok Build、10 家外部官方 Agent 与自定义 ACP Agent）**

每个新 ACP 会话由一个新建的代理进程承载。`loadBalance` 打开且至少 2 个就绪账号时，代理启动阶段读取 `$DSH_HOME/provider-load-balance.json` 的该提供商游标，在就绪账号列表中按轮询顺序选择下一个账号，并为其设置隔离环境变量与 `usageRef`；同一代理进程内始终使用该账号。下一次新建会话（新代理进程）再推进游标。关闭负载均衡或可用账号不足 2 个时，沿用当前活动账号。Agent 的自动换号、重连与恢复由 ACP 适配器和官方 CLI 的会话恢复逻辑处理，不在同一进程内换用另一账号。

## 数据存在哪里

| 内容 | 位置 |
|---|---|
| 提供商与账号列表 | profile 的 `cordis.patch.yml` 中 `id: provider-accounts` 那一行的 `config` |
| ACP 主 Agent 投影配置 | profile 的 `cordis.patch.yml` 中 `id: dsh-acp-adapter`（由本包自动加载并维护 `acp-google-ai-plan`、`acp-grok`、10 家外部 Agent 与自定义 ACP Agent 的 `acp-<id>` 路由；每个提供商只投影当前活动账号的 profile，不生成非活动账号路由。插件只增删自己在状态文件 `managedRouteKeys` 中记录的键，不改写 Grok、Antigravity 与用户手动配置的 profile） |
| Antigravity / Grok Build 多账号目录索引 | `$DSH_HOME/provider-google-accounts.json` 与 `$DSH_HOME/provider-agent-accounts.json`（仅存账号标签、隔离目录、`loadBalance` 与活动项，不存明文令牌） |
| 外部官方 Agent（10 家）与自定义 ACP Agent 配置及多账号目录 | `$DSH_HOME/provider-external-agents.json`（启用状态、自定义命令、`custom` 条目的 `name`/`summary`/`acpArgs`/`staticEnv`/`loginCommandText`/`isolation`、活动账号、账号标签、`identityKey`、隔离目录路径、`usageRef`、`loadBalance` 与 `managedRouteKeys`，不存明文令牌）；隔离账号默认目录为 `$DSH_HOME/provider-agent-auth/<providerId>/<accountId>` |
| 多账号负载均衡游标 | `$DSH_HOME/provider-load-balance.json`（`version: 1`，`cursors` 按提供商 ID 保存下一个轮询起点，`updatedAt` 为更新时间；跨进程锁 `<file>.lock`，临时文件原子重命名；ChatGPT 的会话绑定仅保存在 Host 内存，不写入该文件） |
| 活跃账号租约 | `$DSH_HOME/provider-active-leases/<provider>--<account>--<pid>-<随机串>.json`（仅保存 `providerId`、`accountId`、`pid` 与 `startedAt`；退出时删除，扫描时清理失效 PID 与损坏文件。Host 在途模型请求计数仅保存在内存） |
| Agent 托管客户端（12 家） | `$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/`、`<providerDir>/active.json` 与 `$DSH_HOME/provider-agent-clients/state.json`（仅存官方 npm 包或官方 HTTPS 二进制（含 Antigravity 官方 `agy` CLI 1.6.4）、活动槽位、来源偏好与待清理槽位；与 `$DSH_HOME/provider-agent-auth/` 登录目录分离，安装、升级、卸载不删除账号登录态） |
| 请求/失败/token 账本 | `$DSH_HOME/storages/provider-accounts/usage.json`（90 天滚动，`version` 字段标记账单形状）；外部 Agent 的 ACP 提示轮次与 Token 先写入 `$DSH_HOME/storages/provider-accounts/acp-pending/*.json`，读取用量快照时被取出并删除 |
| 密钥明文 | DSH 的 credential store，插件只存引用名 |
| ChatGPT 订阅的 OAuth bundle | credential store 里的 `CHATGPT_OAUTH`、`CHATGPT_OAUTH_2`…（每个账号独立保存 access/refresh/过期时间、邮箱、账号 ID、套餐），快到期自动刷新；状态与轮询响应只回身份，不回 token |

## 开发与测试

自动化回归套件位于 `tests/`，取代旧的 `scratch/` 手工命令清单；`scratch/` 仅保留为本地 `.gitignore` 草稿区（一次性补丁脚本与日志，不承载自动化测试）。

根目录是唯一的包：`package.json`、`cordis.patch.yml`、`provider-catalog.json`、`locale/*.json`、`icon.svg`、`screenshots.json`、`assets/**`、`README.md`、`PLUGIN_GUIDE.md`、`LICENSE` 与 `docs/DEVELOPMENT.md` 都是手写静态文件，Git 直接追踪。整个 `dist/` 目录是 `npm run build` 的产物，由根 `.gitignore` 的 `/dist/` 整目录忽略、不进入 Git 追踪。克隆仓库或切分支后先执行 `npm ci && npm run build`，再运行测试，或让本地 DSH 通过 `link:` 加载仓库根目录。

在仓库根目录使用标准入口：

```sh
# 构建：src/host 的 50 个 TS 模块 + 1 个 JSON → dist/（21 个顶层入口 + 29 个 lib 模块 + 1 个 JSON 资源）
#       src/client 的 42 个 TS/TSX 模块 → 单文件 dist/client.js
npm run build             # build:host + build:client，成功后自动运行 check:syntax
npm run build:host        # 仅 host 侧（src/host → dist/ 顶层入口与 lib/）
npm run build:client      # 仅浏览器侧

npm run typecheck         # tsc --noEmit（92 个 TS/TSX 文件，allowJs=false）
npm run check:syntax      # 对 dist/ 下全部 51 个 JS 执行 node --check（跳过点开头的临时/备份目录；dist/ 缺失或 0 个 JS 时非零退出）
npm run check:dicts       # 中英字典键、src/client/ 引用与已构建 client.js 对齐检查
npm run check:pack        # 临时目录 npm pack . 并校验打包内容、语法、相对引用与离线导入（根 .gitignore 不会让 npm pack 漏打产物，tarball 为 67 个条目 / 51 个 JS）

# 回归测试：共 46 个套件 = 2 checks + 35 unit + 9 dom
npm test                  # node scripts/run-tests.mjs all
npm run test:unit         # 仅 35 个 unit 套件
npm run test:dom          # 仅 9 个 dom 套件
node scripts/run-tests.mjs checks   # 仅 2 个 checks 套件（package.json 未单独定义 test:checks）
```

- `tests/checks/`（2 个）：`check-client-dicts.cjs`（中英字典键对齐、`t()` 引用与已构建 `client.js` 校验）、`check-pu-classes.mjs`（用量页 `pu-*` 样式类定义/使用一致）。
- `tests/unit/`（35 个）：Node 回归套件，覆盖 Host 路由/账本/契约、轮询负载均衡与 PID 租约、故障切换（`failover-test.mjs`）、ChatGPT / Antigravity / Grok / 外部 Agent / 自定义 ACP、托管客户端与归档下载、路由自愈、配置迁移与 `gemini-oauth` 等已退役模型提供商清理（`phase2-host-test.mjs`），以及构建归属不变量（`phase6-build-ownership-test.mjs`：旧 `plugin/` 目录已不存在、根 `package.json` 为唯一包清单、`dist/` 根 21 个入口与 `dist/lib/` 29 个模块及 1 个 JSON 资源逐一对回 `src/host/` 源码、`dist/` 无临时/备份残留、`tsconfig.json` 的 `rootDirs` 只含 `src/`、21 个编译入口的公开导出键集合保持完整、根 `.gitignore` 含 `/dist/` 且无 `plugin/` 规则、`git ls-files -- dist/ plugin/` 输出为空、崩溃恢复函数与 50 个 host 模块逐字节重编比对通过）。
- `tests/dom/`（9 个）：jsdom 与 React 渲染交互套件（`smoke.mjs`、`smoke-dom.mjs`、`smoke-refs.mjs`、`client-flows.mjs`、`compaction-dom-test.mjs`、`external-agents-dom-test.mjs`、`usage-dom.mjs`、`usage-window-dom-test.mjs`、`huawei-maas-ui-test.mjs`）。
- `tests/helpers/`：`dsh-primitives-mock.mjs` 与 `fixtures/`（`fake-agy.mjs`、`fake-agy.cs`、`fake-grok.mjs`）。
- `tests/manual/`（2 个）：`agent-live-test.mjs`、`google-identity-test.mjs`，需真实环境手动运行，不在 `npm test` 内。
- `scripts/run-tests.mjs` 为每个套件启动独立 Node 进程并默认注入 `DSH_PROVIDER_HUB_NO_BROWSER=1`（禁止 OAuth 流程打开系统浏览器），逐文件输出 `[run-tests] PASS/FAIL <path> (exit <code>, <sec>s)`；任一失败则整体 exit 1。
- 非门禁样式审计（可选）：`node scripts/audit/check-client-css.cjs`、`node scripts/audit/check-client-css2.cjs`。
- `tests/dom/huawei-maas-ui-test.mjs` 支持场景参数，例如 `node tests/dom/huawei-maas-ui-test.mjs discover-list`、`node tests/dom/huawei-maas-ui-test.mjs edit-provider`。

CI 门禁（`.github/workflows/ci.yml`，Node 24）依次执行 `npm ci`、`npm run build`、`Verify build outputs stay gitignored`（`git ls-files 'dist/' 'plugin/'` 与 `git status --porcelain` 的输出都必须为空）、`npm run typecheck`、`npm run check:syntax`、`npm run check:dicts`、`npm run check:pack` 与 `npm test`。发布工作流（`.github/workflows/publish.yml`）读取根 `package.json` 解析版本，执行 `npm ci` 与 `npm run build`，再运行合并的 `typecheck`、`check:syntax`、`check:dicts`、`check:pack`、`npm test` 步骤，最后用 `npm pack . --pack-destination .release/npm` 把 tarball 写到 `dist/` 之外的 `.release/npm/`，artifact 上传路径同为 `.release/npm/`。

### 版本与发布

- 根 `package.json` 的 `version` 是发布批次号，不是提交计数（当前 `0.4.6`）。普通修复、重构和功能提交保持版本不变，也不单独打标签或创建 Release。
- 先积累一批可一起验证的用户可见修改；只有维护者明确要求发布时，才为这一批选择一个下一个语义版本号，更新清单、打包并创建同一版本的标签和 Release。
- 撤回 `0.3.5` 至 `0.3.8` 四次连续的中间发布，把 `v0.3.4` 之后的全部修改合并为唯一的 `v0.3.5`。从该版本起，一个版本对应一份安装包；需要继续修正时，把修改留到下一个发布批次，不继续递增版本号，也不为不同构建复用同一版本号。

## 目录

```
根目录
  AGENTS.md                    仓库协作与发布规则
  DESIGN.md                    设计说明
  README.md                    仓库总览（本文件）
  LICENSE                      许可证（MITNC-1.0）
  package.json                 唯一包清单（type: module；dsh.bundle/dsh.client、exports 指向 dist/、files 白名单、scripts、dependencies、devDependencies）
  package-lock.json            依赖锁文件（全部 resolved 指向 https://registry.npmjs.org/）
  tsconfig.json                tsc --noEmit 配置
  .gitattributes
  .gitignore                   忽略 node_modules/、scratch/、asar/、*.tgz、.release/、整个 /dist/ 等
  .github/workflows/
    ci.yml                     构建与“产物不入库”校验、类型检查、语法/字典/pack 与 46 套件门禁
    publish.yml                标签 v* 或 workflow_dispatch 触发的 npm Trusted Publishing
  asar.mjs                     本地 asar 解包调查脚本
  scratch/                     本地 gitignore 草稿区（一次性补丁/日志，不是自动化测试）
src/                           全部可编辑代码（src/host 50 个 .ts + 1 个 .json；src/client 42 个 .ts/.tsx）
  types/dsh-env.d.ts
  host/                        21 个顶层 Host TS 入口 + 29 个 lib TS 模块 + 1 个 JSON（构建后即 dist/ 中全部 Host JS）
    index.ts                   Host 组装入口：Config、apply、路由/账本/故障切换接线与 re-export
    agent-entry.ts             可选 provider-agents 组件入口（转出 grok-agent）
    grok-agent.ts              Grok Build 子代理 Host 实现与设置页路由
    google-agent.ts            Antigravity（agy）账号、配额、登录、ACP 投影与 resolveAgy
    agent-accounts.ts          Grok Build 多账号目录存储
    account-balancer.ts        游标、跨进程锁、会话 LRU 与启动选号
    account-leases.ts          PID 租约、Host inFlight 计数与占用检查
    agent-clients.ts           托管官方 Agent CLI 安装器的公开 Facade
    external-agents.ts         外部 Agent 与自定义 ACP 的 Facade/HTTP 入口
    agy-acp-proxy.ts           Antigravity ACP stdio 代理入口
    grok-acp-proxy.ts          Grok Build ACP stdio 代理入口
    external-acp-proxy.ts      外部/自定义 Agent 共用 ACP stdio 代理入口
    chatgpt.ts                 ChatGPT 订阅适配器与 Codex Responses 流式映射
    compaction.ts              DSH 原生百分比自动压缩策略
    external-compaction.ts     外部 Agent 压缩阈值投影
    failure-classification.ts  模型失败码归类
    usage-hooks.ts             usage 归一化与账本钩子
    usage-spool.ts             ACP 用量事件 spool 与 drain
    browser-open.ts            官方登录 URL 的系统浏览器打开
    handoff-title.ts           会话交接标题投影
    handoff-permissions.ts     会话交接与空白会话切换的权限预设继承
    lib/                       29 个 TS 模块 + clients/locked-registry.json
      core/                    fs-atomic、http-route、paths、process
      proxy/                   agy-mcp-proxy、external-store-lite、grok-permission-bridge、runtime
      llm/                     sse
      usage/                   balance-probes、ledger、providers、snapshot
      routing/                 config、failover、http、reconcile、schema
      agents/                  acp-projection、external-store、external-acp、login-runner、specs
      clients/                 archive、catalog、detector、download、jobs、npm-installer、locked-registry.json
  client/                      42 个 TS/TSX 模块
    index.ts、types.ts、constants.ts
    styles/                    样式定义
    locales/                   en.ts、zh.ts 中英字典
    assets/                    glyphs.tsx、logos.ts
    lib/                       api、compaction、format、pinyin、providers、react-env、schema、storage、usage 等
    stores/                    账号、Agent、用量与聚合状态
    operations/                客户端操作层
    components/                共享组件
    features/
      providers/              提供商卡片、添加/编辑/账号弹窗、模型列表/压缩/换号
      agents/                 Agent 提供商卡片、外部 Agent、托管客户端面板
      usage/                  用量与余额分屏、HoverCard、趋势条
dist/                         npm run build 的整目录产物（Git 忽略、不提交；新克隆不存在，由构建自动创建）
                              全部 51 个 .js（21 个顶层入口 + 29 个 lib 模块 + 1 个 client.js）与 1 个 JSON 资源均由构建生成，勿手改
  21 个顶层 .js               npm run build 从 src/host/*.ts 生成（index.js、agent-entry.js、grok-agent.js、
                               google-agent.js、agent-accounts.js、account-balancer.js、account-leases.js、
                               agent-clients.js、external-agents.js、agy-acp-proxy.js、grok-acp-proxy.js、
                               external-acp-proxy.js、chatgpt.js、compaction.js、external-compaction.js、
                               failure-classification.js、usage-hooks.js、usage-spool.js、browser-open.js、
                               handoff-title.js、handoff-permissions.js）
  client.js                   esbuild 单文件产物（由 src/client/ 生成，勿手改）
  lib/                        npm run build 从 src/host/lib/ 生成（Git 忽略）
    core/ proxy/ llm/ usage/ routing/ agents/ clients/   （29 个 JS + clients/locked-registry.json）
  .host-build-tmp/、.host-build-old/、.client-build-*.js   构建临时/崩溃恢复条目（点开头，check-syntax 跳过，npm 打包排除）
包根静态文件（手写、Git 追踪、随 npm 发布）：
  package.json                唯一包清单与发布元数据：exports 指向 dist/，files 白名单为 dist/** 加下列静态文件
  cordis.patch.yml            加载内置 @sirnple/dsh-acp-adapter 与本包组件
  provider-catalog.json       模型/Agent 提供商目录
  locale/                     en.json、zh.json（市场摘要与界面文案；meta.detail = PLUGIN_GUIDE.md）
  assets/icon-180.png         市场封面位图
  assets/guide/               脱敏演示动图/封面（main-agent、usage-hover）
  icon.svg、screenshots.json   图标与市场截图清单
  README.md                   仓库总览（本文件，npm 自动附带）
  PLUGIN_GUIDE.md             面向最终用户的场景式使用说明（列出在 files 中，市场详情页读取它）
  LICENSE                     许可证（npm 自动附带；不在 files 白名单中）
  assets/icon-512.png         仓库用大图标（不随 npm 发布，check-pack 拒绝其进入 tarball）
  docs/DEVELOPMENT.md         开发者协议、结构与验证说明（不随 npm 发布）
scripts/
  build.mjs                   esbuild 构建 src/host 到 dist/（临时目录 + 原子替换 + 回滚）与 dist/client.js 并收尾语法检查；冷启动自动创建 dist/
  check-syntax.mjs            递归 node --check dist/（跳过 node_modules 与点开头的临时/备份目录；dist/ 缺失或 0 个 JS 时非零退出）
  check-pack.mjs              临时目录 npm pack . 并校验打包闭包（67 个条目、51 个 JS、泄漏路径拒绝）
  run-tests.mjs               tests/{checks,unit,dom} 统一运行器
  audit/                      check-client-css.cjs、check-client-css2.cjs（非门禁样式审计）
  render-icon.py              图标渲染脚本
  render-guide-media.py       指南动图渲染脚本
  render-main-agent-media.py  Agent 演示动图渲染脚本
  add-workbuddy-template.mjs、add-vendor-template.mjs、catalog-templates.mjs、
  presets-not-templates.mjs、presets-step1.mjs、scope-package.mjs  模板/包名维护历史脚本
tests/
  checks/                     2 个静态检查
  unit/                       35 个 Node 单元/集成回归套件
  dom/                        9 个 jsdom 回归套件
  helpers/                    测试替身 dsh-primitives-mock.mjs 与 fixtures/
  manual/                     2 个真实环境手动脚本
docs/                         设计/迁移/市场与人工验证文档；DEVELOPMENT.md 为开发者参考（不随 npm 发布）
research/                     pi-ai/loader/remote 调查笔记与生成脚本
assets/                       市场图标位图（icon-180.png、icon-512.png）与 assets/guide/ 演示素材
```

## 边界

- `llm-pi-ai` API Key 路由同一时刻只使用当前账号，不读取 `loadBalance`；`ChatGPT` 订阅与 12 家 Agent 提供商在 `loadBalance` 打开且至少 2 个就绪账号时按新会话轮询选号，同一会话或 ACP 进程保持所选账号，不会逐请求按轮询切换。自动换号只在模型请求尚未输出内容且命中失败码时执行，单请求最多 2 跳
- 10 家外部 Agent 的登录入口只启动官方 CLI 或 ACP `authenticate` 并检测公开身份；托管客户端的安装、接管与卸载仍由 `agent-clients.js` 管理，各官方 CLI 的账号凭据仍由官方 CLI 自行保存。重复账号以公开 `identityKey` 判定，无法取得身份时不做猜测性合并。自定义 ACP Agent 的用量事件当前不进入本地账本（`ACP_USAGE_PROVIDERS` 仅含 12 家内置 Agent ID）
- 自定义 Agent（ACP）执行用户提供的命令；仅启动命令必填，静态环境变量通过结构化键值行保存，`home-full` 是新隔离账号的默认模式。`claude` / `anthropic` 内容、保留 ID、非法环境变量名与覆盖保留环境变量会被拒绝；握手测试只验证 ACP `initialize`，不代表命令的所有参数或行为已受沙箱限制
- 账号使用中保护在 Agent HTTP 接口返回 HTTP 409 `ACCOUNT_IN_USE`；模型账号删除由前端预检 `/api/provider-accounts-in-use` 后在删除弹窗内拦截。失效 PID、损坏租约文件与旧槽位按各自清理规则处理，无法删除时保留记录待下次重试
- 账本只记本插件经手的调用；切换前的历史不回填
- 余额探测依赖各家接口，上游改字段就会显示为「余额不可用」而不是瞎猜数字
- 新增 10 家外部 Agent 的配额：官方 CLI 没有插件可调用的独立额度查询命令时，余额适配器报告不可用，用量面板只展示本地 Token / 请求 / 失败统计，不探测、不估算配额数字
- 外部自动压缩百分比覆盖开关（`agentProviderOverrideEnabled`）目前仅作用于 Antigravity（`google-ai-plan`）与 Grok Build（`grok-build`）；新增 10 家外部 Agent 均保持各自厂商默认压缩策略
- 托管客户端只写入 `$DSH_HOME/provider-agent-clients/`，不修改系统 CLI 或 `PATH`，也不读写 `$DSH_HOME/provider-agent-auth/` 账号目录。本机已安装 CLI 且尚无托管版时界面默认静默接管并只读取本机路径与版本；点击「改用独立托管版（vX.Y.Z）」或直接调用 `takeover` 才向托管目录安装，不覆盖本机 CLI。`uninstall` 仅移除托管清单与版本槽位，账号登录态仍由官方 CLI 管理。Windows 上文件被占用时旧槽位进入 `pendingCleanupSlots`，在后续刷新或重试清理时删除
- `google-ai-plan`（Antigravity）托管二进制强制校验 SHA-512，不一致时任务失败并记录错误码 `SHA512_MISMATCH`；`amp`、`muse-code` 与支持平台上的 `kiro` 有上游 `sha256` 并强制校验，不一致时任务失败并记录错误码 `SHA256_MISMATCH`；`devin` 与 `junie` 当前上游未提供哈希，完整性模式为 `https-only`，仍强制官方 HTTPS 主机并记录实际下载的 `sha256` 与 `sha512`。`kiro` 在 Windows 上托管安装不可用（`PLATFORM_UNSUPPORTED`），可继续使用本机安装
- 模型提供商列表的所有行都有「编辑」入口；原生 OAuth 模型提供商只允许改显示名称，登录状态与路由不变。目录提供商未覆盖模型时继续使用内置目录；自定义端点清空模型并保存会移除生效的 `llm-pi-ai` 路由但保留提供商、账号和密钥
- Antigravity（`agy`）、Grok Build、10 家外部官方 Agent 与自定义 ACP Agent 的网络登录态、令牌和自带工具权限归各自 CLI 所有；插件仅管理账号隔离目录、ACP 启动配置、ACP 登录流程与 DSH MCP 工具放行规则，不读取或保存官方 CLI 的明文令牌
- 能使用 API Key 或模型直连的服务走模型提供商（如 OpenCode Go、ChatGPT 订阅 `chatgpt`、Qwen Token Plan `qwen-token-plan`、Gemini API Key `google`）；只有不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的才走 Agent 提供商；支持 stdio ACP 的其他 CLI 可通过自定义 Agent（ACP）接入
- `gemini-cli`、`qwen-code`、`cursor`、`codex` 不作为 Agent 提供商：个人 Google AI Plan 已于 2026-06-18 迁至 Antigravity、Qwen Code 免费 OAuth 已停、Cursor 已与 Grok Build 合并、ChatGPT OAuth 订阅已由模型提供商 `chatgpt` 直连覆盖
- 按 MITNC-1.0 许可（MIT + NO CLAUDE）与项目边界，永久不适配 Claude Code（`claude` / `claude-acp`）；自定义 Agent 的 ID、名称、命令与参数命中 `claude` 或 `anthropic` 时拒绝保存与握手

## License

MITNC-1.0（MIT + NO CLAUDE License，source-available，非 OSI 开源），见 [LICENSE](LICENSE)。
