<div align="center">
  <img src="assets/icon-180.png" width="112" alt="dsh-provider-hub">
</div>

<h1 align="center">dsh-provider-hub</h1>

<p align="center">
  DeepSeek Harness 的模型提供商与 Agent 提供商统一中心：一站查看全账号配额与今日用量，支持多账号自动换号与按提供商百分比自动压缩，并让不支持反代的官方 Agent（如 Antigravity <code>agy</code>、Grok Build）无需反代即可无缝接入 DSH。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@sirnple/dsh-provider-hub"><img alt="npm" src="https://img.shields.io/npm/v/@sirnple/dsh-provider-hub?label=npm"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/License-MITNC--1.0-red.svg"></a>
  <img alt="dsh" src="https://img.shields.io/badge/dsh-%E2%89%A50.2.1--rc.1-4a4a4a">
</p>

Unified **Model Provider** and **Agent Provider** hub for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Built around two core capabilities: **per-account usage/quota visibility** (with multi-account switching, failover, and per-provider percentage auto-compaction), and **proxy-free native integration for official Agents that prohibit reverse proxies** — declaring `@sirnple/dsh-acp-adapter` as a required npm dependency and mounting its row through the Provider Hub bundle patch, so official Agent CLIs (such as **Antigravity (`agy`)** and **Grok Build**) run natively as DSH main Agents without reverse-proxy gateways or token extraction.

<p align="center">
  <img src="plugin/assets/guide/usage-hover.gif" width="46%" alt="Per-account usage HoverCard">
  &nbsp;
  <img src="plugin/assets/guide/main-agent.gif" width="46%" alt="Proxy-free Official Agent Providers in DSH">
</p>

---

## 解决的问题

DSH 原生自带的 `llm-pi-ai` 一条路由只认单条凭据（`apiKeyEnv`），既看不到各账号实时余量与今日消耗，也无法直接纳管那些**不开放标准 API、上游禁止反代**的官方订阅制 Agent CLI。本插件把 **模型提供商** 与 **Agent 提供商** 统一到同一管理面板与本机账本中：

- **核心一 · 全账号用量与配额可视化**：在 DSH 内置会话面板（悬停展开完整卡片）与设置页中，统一查看模型提供商与 Agent 提供商的配额进度条、余额、重置倒计时与今日 Token / 请求统计；支持同提供商多账号一键切换、额度耗尽自动换号，以及按提供商百分比统一配置自动压缩阈值
- **核心二 · 免反代接入官方 Agent**：将 `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.6` 声明为必需 npm 依赖，由 Provider Hub 的 `plugin/cordis.patch.yml` 自动挂载其插件行，直接以官方 CLI 原生 ACP 协议接入 DSH 主会话——**不搭反代网关、不提取明文令牌**。当前支持 **Antigravity（`agy` / Google AI Plan）** 与 **Grok Build**，支持同会话具名切换模型、会话交接（`handoffHistoryTool: true`）、审批超时后直接恢复 Goal、多账号隔离目录与 DSH MCP 工具桥接

## 能力

| 能力 | 说明 |
|---|---|
| 统一用量与余额展示 | 注册到 DSH 内置会话面板的「环境」下方（`conversation.session.panel.section`，`order: 50`），与「设置 → 用量与余额」共用快照；面板可见时每 15s 轮询，悬停账号行在左侧展开完整详情卡片。覆盖模型提供商（ChatGPT 订阅窗口、opencode-zen、DeepSeek、OpenRouter、xAI 等）与 Agent 提供商（如 `agy usage --json` 与 Grok 提示归账） |
| 免反代 Agent 提供商接入 | 将 `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.6` 声明为必需 npm 依赖，由 Provider Hub 的 bundle patch 自动挂载，不搭建反代网关、不读取官方明文令牌，通过官方 CLI 原生 ACP 协议接入 DSH 主会话。当前支持：**Antigravity（`agy`）**（`agy-acp-proxy.js`，多隔离目录账号、同会话切换 `gemini-4-neon ↔ gemini-4-carbon`、每连接精确放行 `mcp(dshteam_<nonce>/*)`）与 **Grok Build**（`grok-acp-proxy.js`，多 `GROK_HOME` 账号、同会话切换 `grok-4.7-build-fast ↔ grok-4.7`、`GROK_SUBAGENTS=0` 接入 DSH 成员树、会话交接与审批超时直连恢复 Goal）；同时保留一次性子代理工具后备 |
| 模型提供商接入 | 支持 pi-ai 内置目录提供商（API Key）、自定义兼容端点（`openai-completions` / `anthropic-messages` / `openai-responses`）、ChatGPT 订阅设备码 OAuth，以及一键导入已有 `llm-pi-ai` 路由 |
| 多账号与一键切换 | 同一模型提供商保存任意多个凭据引用（`<ROUTE>_API_KEY_0`、`_1`…），切换仅改写 `llm-pi-ai.providers.<route>.apiKeyEnv`，下一次请求即时生效，无需重启；Agent 提供商通过独立隔离目录切换活动账号 |
| 自动换号 | 模型请求在产出内容前失败于 `QUOTA` / `AUTH` / `INVALID_CREDENTIAL` / `MISSING_CREDENTIAL` 时自动切换至下一个账号，单请求最多 2 跳，可按错误码配置或关闭 |
| 按提供商百分比自动压缩 | 仅按百分比配置。全局触发比例（1–100%，默认 80%）与「提供商阈值」列表控制 DSH 原生模型提供商。Antigravity 与 Grok Build 各自有默认关闭的「覆盖外部 Agent 默认阈值」开关；关闭时不注入阈值并绕过 DSH 原生压缩，使用外部 Agent 自己的默认值。开启后优先使用独立的提供商百分比，未设置时继承全局百分比，分别投影为 `AGY_CLI_AUTO_COMPACT_OVERRIDE: "<pct>%"` 与 `GROK_AUTO_COMPACT_THRESHOLD_PERCENT: "<pct>"`；旧固定 token 字段自动迁移移除 |
| 用量账本与错误恢复 | 按 `<route>::<ref>` 记录请求/提示轮次、失败数与输入/输出/缓存 Token，90 天滚动落盘；配额窗口到达重置时间或额度恢复后自动清除早于探测时间的限流错误状态 |
| 提供商排序与目录名修正 | 设置页卡片、添加目录与用量分组按显示名称首字母（中文按拼音首字母）排列，不改动底层配置顺序；为 `opencode-go` 的 `deepseek-v4.1-flash` 修正显示名为 `DeepSeek V4.1 Flash 1214` |

## 凭据与登录模式

插件不发明新的登录方式，也不做任何反代转发，按提供商类别明确凭据归属：

- **Agent 提供商（官方 CLI 原生登录，免反代）** —— 适用于不开放标准 API 或禁止反代的官方 Agent CLI（以 Antigravity `agy`、Grok Build 为例）。登录态与令牌完全由官方 CLI 自行保存与刷新（`agy` 隔离目录、`GROK_HOME/auth.json`），本插件不读取或保存其明文令牌，只维护多账号目录索引、ACP 启动投影与本地用量归账。旧 `GROK_BUILD_OAUTH` 与 `plugin/grok.js` 已退役。
- **模型提供商 · API Key（默认）** —— 目录提供商与自定义兼容端点共用。凭据保存在 DSH 的 credential store，插件配置只写引用名（如 `OPENCODE_GO_API_KEY_1`），不落明文。
- **模型提供商 · 订阅 OAuth（ChatGPT 订阅；组织版 Gemini OAuth 保留；WorkBuddy 走本地网关）** —— ChatGPT Plus / Pro / Business / Enterprise 订阅通过设备码流程登录，令牌保存在 DSH credential store 并自动刷新，由 `plugin/chatgpt.js` 转换 Codex Responses 流式事件。组织版 Gemini OAuth 需由 Host 环境提供 `DSH_PROVIDER_HUB_GEMINI_CLIENT_ID` 与 `DSH_PROVIDER_HUB_GEMINI_CLIENT_SECRET`，仓库不保存 OAuth 客户端凭据。个人 Google 账号请使用 **Google** API Key 或 **Antigravity (`agy`)** Agent 提供商。详见 [ChatGPT 订阅](plugin/DEVELOPMENT.md#chatgpt-subscription-native-oauth)。

## 华为云（MaaS）

华为云的模型服务有两层，只有其中一层能接进 DSH：

- **MaaS（ModelArts 模型即服务）** —— 官方 OpenAI 兼容端点 + API Key，按 token 计费。在 **添加提供商 → 华为云 MaaS** 中选择即可，协议为 `openai-completions`，凭据引用为 `HUAWEI_MAAS_API_KEY`。端点按控制台站点填写：中国站（西南-贵阳一）为 `https://api.modelarts-maas.com/openai/v1`，国际站（中国-香港）为 `https://api-ap-southeast-1.modelarts-maas.com/openai/v1`；页面预填中国站端点并允许修改，同时预填 `glm-5.3`、`deepseek-v4.1-flash-1017`、`DeepSeek-V4.1-Flash-1214` 三个模型 ID，模型列表也可手工编辑。
- **API Key 按区域创建且不支持跨区域使用**，新建后通常需要等待几分钟生效。探测模型是可选操作：不探测或探测返回 401 时，页面会显示失败原因，但仍可使用预填、手工填写甚至留空的模型 ID 列表保存提供商和密钥。没有模型 ID 时不会写入空的 `llm-pi-ai` 路由，卡片显示「待填模型 / 密钥已保存，未启用路由」；点击卡片上的 **编辑模型** 补填至少一个 ID 后才会创建生效路由，清空模型会移除路由但保留提供商、账号和密钥。保存不代表凭据已通过验证，实际请求仍由服务端鉴权。
- **码道（CodeArts Agent）** —— 订阅制 IDE 产品（个人体验版免费，可升级套餐），登录走华为云账号浏览器 SSO。它**没有公开 API**：模型调用由本地 AgentKernel 经 `snapengine-apig.cn-north-7.myhuaweicloud.com` 用 `X-Auth-Token`（IAM 临时令牌）发起。要把它接进来只能复制官方客户端的请求，令牌约 24 小时过期且没有免密的刷新路径——插件不会存你的账号密码，所以这条路目前不做内置适配。

说明（2026-12）：OpenAI SDK 的 `base_url` 需要带 `/openai/v1` 路径，原先预填的 `/v1` 不是文档中的兼容接口基址。对 `…/v1/models`、`…/openai/v1/models`、`…/v1/chat/completions`、`…/openai/v1/chat/completions` 和 `…/v2/chat/completions` 发送占位 Bearer Key 时，五个地址都返回 HTTP 401 与 `ModelArts.81003`，因此单看 401 无法区分是密钥、区域还是路径问题；插件会同时修正预填基址并允许跳过探测保存。参考：[华为云 OpenAI 兼容接口（中国站）](https://support.huaweicloud.com/model-call-maas/model-call-021.html)、[首次调用大模型 API（国际站）](https://support.huaweicloud.com/intl/zh-cn/qs-maas/qs-maas-0001.html)。

## WorkBuddy（腾讯）

WorkBuddy / CodeBuddy 是订阅制桌面端，模型调用走私有协议（上游 `https://copilot.tencent.com`），
凭的是登录态里的 access token + refresh token，**没有公开 API**。社区已有维护中的转换网关
[workbuddy2api](https://github.com/syh0119/workbuddy2api)：本地起一个 OpenAI 兼容服务，把账号里的
模型（DeepSeek / Kimi / GLM / 混元 / MiniMax 等）暴露成 `/v1`，带积分看板与密钥分发。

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

本地开发用 `link:` 指向本仓库的 `plugin/`：

```
<profile>/package.json            "@sirnple/dsh-provider-hub": "link:C:/path/to/dsh-provider-hub/plugin"
<profile>/dsh.profile.bundles     "@sirnple/dsh-provider-hub"
```

宿主需要 `@deepseek-ai/schemastery`（peer dependency，profile 里通常已有）。设置命名空间是 Loader 行 id
`provider-accounts`，与包名解耦，所以改包名不会丢已有配置。

## 界面

**设置 → 提供商**

- 提供商卡片：id、是否目录提供商、当前活跃账号；每行一个账号，含凭据引用、配额条、今日用量
- 添加提供商：列表底部的内联表单参考原生模型设置；第三方模型提供商（下拉选择后填 API Key）、自定义模型 API（协议 + 地址 + 探测或手填模型）、Agent 提供商区管理 Antigravity（`agy`）与 Grok Build 的多账号投影与状态检测
- 自动换号开关：错误码可勾选，显示「每个请求最多切换几次」
- 自动压缩阈值：全局百分比滑块与统一的“提供商阈值”列表。DSH 原生模型提供商每行一个独立百分比开关，关闭继承全局。Google AI Plan / Antigravity 与 Grok Build 各有一个默认关闭的“覆盖默认阈值”主开关；主开关关闭时显示“使用外部 Agent 自身默认阈值”，不显示内部百分比控件，不写阈值环境变量，DSH 原生压缩 wrapper 也跳过该路由。只有打开主开关后，才发送已保存的提供商单独百分比，未设置时继承全局。外部 Agent 的新设置在下一次新会话启动或恢复新进程时生效，已运行进程保留原环境；代理在启动官方 CLI 前删除关闭状态的空标记变量，避免继承 Host 的同名设置。旧 ChatGPT `272000` 等数字配置会在加载时迁移移除。上游 `dsh-context@0.100.1` 及已安装的 `0.97.0` 都不读取本插件发布的估算器，库存客户端固定按 `window × 80%` 计算触发线；`scripts/patch-dsh-context-display.mjs apply` 为这两个版本提供本地兼容补丁，使侧栏读取 Provider Hub 只读估算器。原生已配置策略显示实际百分比；外部 Agent 主开关关闭时返回 `null` 并隐藏 DSH 触发线，开启时显示提供商优先、全局兜底的百分比。该补丁位于 profile 的 `node_modules/dsh-context/lib/client.js`，升级或重装 `dsh-context` 会覆盖它，需要重新运行 `status` / `apply`，见 [插件开发文档](plugin/DEVELOPMENT.md)。面向普通用户的使用场景和步骤见 [使用说明](plugin/README.md)。
- 目录导入：把已在 `llm-pi-ai` 里手配的路由纳管，不改动密钥与模型

**设置 → 用量与余额**，与内置会话面板里的用量分栏共用同一份快照

- 逐提供商分块，逐账号一行：预付费金额、窗口配额进度条、今日 `tokens · 请求 · 失败`
- 用量侧栏以整行账号为一个官方 `HoverCard` 锚点，锚点横向铺满提供商灰色分组的左右边缘，因此 `gap: 16` 与官方 Forge 的变更请求行一样从可见灰色分组外沿量起；悬停行内任意位置只在分组左侧外部打开一张主题卡片，不覆盖面板内容，行内文字仍保留原来的左右留白。卡片展示账号状态、各配额窗口的百分比、金额、倒计时、本地重置时间、限流标记，以及今日精确的输入/输出/总 Token、请求和失败数；金额、倒计时和日期使用固定语义行，状态句在标点处换行
- 设置页的提供商标题和账号行同样使用官方主题 `HoverCard`，从居中设置卡片右侧打开，间隔同样为 `gap: 16`：提供商卡展示类型、账号数、当前账号与凭据引用，账号卡展示账号、提供商、登录或配置状态、凭据引用、配额重置与今日用量，并说明卡片上现有登录、切换、测试、编辑和移除按钮的用途。状态点、凭据引用、账号切换按钮和提供商标签不再显示 `Tooltip` 或浏览器原生 `title`；仅刷新余额按钮与模型标识保留官方 `Tooltip` 的短提示
- 唯一手动动作是「刷新余额」（会真的打上游计费接口）；本地账本自动读

## 一次请求怎么选账号

1. 会话模型选中某个路由（如 `opencode-go`）
2. 插件把该路由的 `apiKeyEnv` 指向当前活跃账号的凭据引用
3. pi-ai 用这条引用向提供商发请求
4. 若在产出内容前失败且错误码命中换号规则，插件改写 `apiKeyEnv` 到下一条账号并重发（最多 2 跳）
5. 无论成败，结果都记进对应账号的账本

一个路由同一时刻只有一个活跃账号——这是 pi-ai 的凭据解析模型决定的，插件没有绕过它做「按会话分凭据」。

## 数据存在哪里

| 内容 | 位置 |
|---|---|
| 提供商与账号列表 | profile 的 `cordis.patch.yml` 中 `id: provider-accounts` 那一行的 `config` |
| ACP 主 Agent 投影配置 | profile 的 `cordis.patch.yml` 中 `id: dsh-acp-adapter`（由本包自动挂载并维护 `google-ai-plan` 与 `acp-grok` 路由） |
| 外部 Agent 多账号目录索引 | `$DSH_HOME/provider-google-accounts.json` 与 `$DSH_HOME/provider-agent-accounts.json`（仅存账号标签、隔离目录与活动项，不存明文令牌） |
| 请求/失败/token 账本 | `$DSH_HOME/storages/provider-accounts/usage.json`（90 天滚动，`version` 字段标记账单形状） |
| 密钥明文 | DSH 的 credential store，插件只存引用名 |
| ChatGPT 订阅的 OAuth bundle | credential store 里的 `CHATGPT_OAUTH`、`CHATGPT_OAUTH_2`…（每个账号独立保存 access/refresh/过期时间、邮箱、账号 ID、套餐），快到期自动刷新；状态与轮询响应只回身份，不回 token |

## 开发与测试

可重复运行的本地回归套件位于 `scratch/`：

```sh
cd scratch

# host 侧
node smoke.mjs                  # 模块装载、路由注册、命名空间
node compaction-policy-test.mjs # 百分比压缩策略与旧数字配置迁移
node external-compaction-test.mjs # 外部 Agent 压缩环境变量投影
node usage-test.mjs             # 账本、配额适配、账单形状版本
node quota-recovery-test.mjs    # 额度窗口重置与错误状态清除
node chatgpt-test.mjs           # ChatGPT 设备码、PKCE 换 token、刷新、Codex 流式映射、订阅用量窗口
node google-agent-test.mjs      # Google AI Plan / agy 账号与投影
node grok-acp-usage-test.mjs    # Grok ACP 提示归账与缓存拆分
node acp-usage-test.mjs         # ACP 提示级用量归账
node xai-test.mjs               # xAI key 探测、失败记录
node reconcile-test.mjs         # 路由自愈与回填
node failover-test.mjs          # 换号决策
node usage-contract.mjs         # 线上快照契约

# 浏览器侧（jsdom）
node smoke-dom.mjs              # 设置页交互：提供商卡片、订阅登录、用量行
node smoke-refs.mjs             # 凭据引用与命名
node client-flows.mjs           # 添加/编辑/删除流程
node compaction-dom-test.mjs    # 自动压缩阈值设置：校验、保存冲突、恢复默认
node usage-dom.mjs              # 会话面板用量分栏

# 一致性检查
node check-client-dicts.cjs     # 中英字典对齐
node check-client-css.cjs       # 样式类定义/使用一致
node check-pu-classes.mjs
```

### 版本与发布

- `plugin/package.json` 的 `version` 是发布批次号，不是提交计数。普通修复、重构和功能提交保持版本不变，也不单独打标签或创建 Release。
- 先积累一批可一起验证的用户可见修改；只有维护者明确要求发布时，才为这一批选择一个下一个语义版本号，更新清单、打包并创建同一版本的标签和 Release。
- 撤回 `0.3.5` 至 `0.3.8` 四次连续的中间发布，把 `v0.3.4` 之后的全部修改合并为唯一的 `v0.3.5`。从该版本起，一个版本对应一份安装包；需要继续修正时，把修改留到下一个发布批次，不继续递增版本号，也不为不同构建复用同一版本号。

## 目录

```
plugin/                    bundle 源码
  index.js                   Host 半边：命名空间、换号、记账、余额探测、Fetch 路由
  client.js                  浏览器半边：设置页两屏 + 会话面板用量分栏
  google-agent.js            Antigravity (agy) 多账号管理、配额查询与 ACP 投影
  grok-agent.js              Grok Build Agent 入口与一次性子代理后备
  agent-accounts.js          Grok Build 多账号 GROK_HOME 索引与 ACP 投影
  agy-acp-proxy.js           Antigravity ACP stdio 兼容代理
  grok-acp-proxy.js          Grok Build ACP stdio 兼容代理
  compaction.js              DSH 原生按提供商百分比压缩策略
  external-compaction.js     外部 Agent 压缩阈值投影
  chatgpt.js                 ChatGPT 订阅适配器：Codex 设备码 OAuth 与流式事件映射
  cordis.patch.yml           挂载内置 @sirnple/dsh-acp-adapter 与本包组件
  locale/                    中英文案
  assets/guide/              脱敏演示动图与静态封面（main-agent / usage-hover）
  README.md                  面向普通用户的逐场景使用说明
  DEVELOPMENT.md             协议细节、内部结构与开发者参考
research/                  pi-ai / loader / remote 的调查笔记与生成脚本
scratch/                   测试 harness 与夹具（一次性补丁脚本不入库）
scripts/                   图标与指南动图渲染脚本
assets/                    市场图标（位图）
```

## 边界

- 一个路由同一时刻只有一个活跃账号，没有「按会话/按请求挑 key」
- 账本只记本插件经手的调用；切换前的历史不回填
- 余额探测依赖各家接口，上游改字段就会显示为「余额不可用」而不是瞎猜数字
- Antigravity（`agy`）与 Grok Build 的网络登录态和自带工具权限归官方 CLI 所有；插件仅管理账号隔离目录、ACP 启动配置与 DSH MCP 工具放行规则，不读取或保存官方 CLI 的明文令牌

## License

MITNC-1.0（MIT + NO CLAUDE License，source-available，非 OSI 开源），见 [LICENSE](LICENSE)。
