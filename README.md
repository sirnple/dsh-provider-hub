<div align="center">
  <img src="assets/icon-180.png" width="112" alt="dsh-provider-hub">
</div>

<h1 align="center">dsh-provider-hub</h1>

<p align="center">
  DeepSeek Harness 的模型提供商与账号中心：一个提供商可挂多个账号，随时切换、自动换号，并在内置会话面板里看每个账号的用量与配额。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@sirnple/dsh-provider-hub"><img alt="npm" src="https://img.shields.io/npm/v/@sirnple/dsh-provider-hub?label=npm"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="dsh" src="https://img.shields.io/badge/dsh-%E2%89%A50.2.1--rc.1-4a4a4a">
</p>

Provider and account hub for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): many
API-key accounts per provider with one-click switching, quota-driven failover, and a per-account
usage/quota section in the built-in Session panel (shown with Environment). Everything runs inside
the plugin — no gateway process.

---

## 解决的问题

DSH 自带的 `llm-pi-ai` 一个路由只认一个凭据（`apiKeyEnv`）。换成多条 key 就要手改配置，且不知道哪条
key 今天用了多少、哪个账号还有额度。这个插件把「提供商 → 账号」这层单独管起来：

- **一个提供商挂多个账号**，切换只重写路由的 `apiKeyEnv`，下一次请求生效
- **额度耗尽自动换号**，不用人工盯着
- **按账号记账**，请求数、失败数、输入/输出 token 都落在本地账本
- **余额与配额可视化**，能探测到的提供商直接画进度条

## 能力

| 能力 | 说明 |
|---|---|
| 接入提供商 | pi-ai 目录内的提供商（API Key）；或自定义端点，支持 `openai-completions` / `anthropic-messages` / `openai-responses` 三种协议 |
| 多账号 | 同一提供商保存任意多个凭据引用（`<ROUTE>_API_KEY_0`、`_1`…），各自独立命名与备注 |
| 提供商列表排序 | 设置页卡片、添加提供商目录与用量分组按显示名称首字母排列；中文名称按拼音首字母分组，只调整显示顺序，不改配置与账号顺序 |
| 切换账号 | 改写 `llm-pi-ai.providers.<route>.apiKeyEnv`，走 `configEditor.edit` 持久化，volatile 变更即时生效，无需重启 |
| 目录模型名修正 | 为 `opencode-go` 的现有目录模型 `deepseek-v4.1-flash` 写入官方 `modelOverrides`，把应用内置目录的 `DeepSeek V4.1 Flash 1017` 显示名更新为提供商当前的 `DeepSeek V4.1 Flash 1214`；保留账号、协议、其他模型元数据与用户自定义名称 |
| 自动换号 | 请求在产出内容前失败于 `QUOTA` / `AUTH` / `INVALID_CREDENTIAL` / `MISSING_CREDENTIAL` 时切换下一个账号，单请求最多 2 跳，可整体关闭 |
| 自动压缩阈值 | 设置页可按模型窗口百分比（1–100%，默认 80%）或固定输入 token 预算（默认 200000）触发 DSH 原生自动压缩，并支持按 `provider/model` 精确覆盖预算；实际阈值受模型输入容量与输出预留约束。每个外部 Agent Provider 可启用独立阈值：Antigravity `AGY_CLI_AUTO_COMPACT_OVERRIDE` 接受百分比或固定 token 数，Grok Build `GROK_AUTO_COMPACT_THRESHOLD_PERCENT` 接受整数百分比；未启用时跟随全局规则。外部阈值作用于整个 Agent Provider 进程，按模型覆盖及 Grok 的固定 token 预算仍只作用于 DSH 原生压缩 |
| 用量账本 | 按 `<route>::<ref>` 记请求数、失败数、输入/输出/缓存 token，保留 90 天，10 秒防抖落盘 |
| 余额探测 | opencode-zen（5h/周/月窗口）、deepseek（余额与赠送）、openrouter（credits）、xAI（仅 key 有效性）；Grok Build 走订阅账单的周期百分比 |
| 会话面板分栏 | 注册到内置会话面板的「环境」下方（`conversation.session.panel.section`，`order: 50`），与面板共用显隐、停靠、浮层回退、宽度和外观；面板可见时每 15s 轮询 |
| 目录导入 | 扫描已存在的 `llm-pi-ai` 路由，一键导入成受管提供商，密钥与路由保持原样 |

## 凭据类型

插件不发明新的登录方式，只是在 DSH 已有的两种凭据上加了一层「多账号 + 归属」：

- **API Key（默认）** —— 目录提供商与自定义端点都用它。凭据存在 DSH 的 credential store，插件只保存引用名（如 `OPENCODE_GO_API_KEY_1`），不落明文。
- **OAuth（内置 Grok Build、ChatGPT 订阅；WorkBuddy 走本地网关）** —— xAI 的 Grok Build / SuperGrok 订阅与 ChatGPT Plus / Pro / Business / Enterprise 订阅分别通过各自官方 CLI 的设备码流程登录，不用 API Key 或 API credits。插件自己完成设备码授权、token 刷新，并把两份 Responses 协议翻译成 DSH 的流式事件，不需要 grok2api 或其它本地网关。OpenAI API Key 仍走目录里的 **OpenAI**，与订阅 OAuth 的 **ChatGPT (OAuth)** 分开。详见 [Grok Build](plugin/DEVELOPMENT.md#grok-build-native-oauth) 与 [ChatGPT 订阅](plugin/DEVELOPMENT.md#chatgpt-subscription-native-oauth)。

其余提供商若将来也需要订阅制 OAuth，按同样的形状加一个适配器即可（`plugin/grok.js` 是参考实现）。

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

**设置 → 模型提供商与账号**

- 提供商卡片：id、是否目录提供商、当前活跃账号；每行一个账号，含凭据引用、配额条、今日用量
- 添加提供商：列表底部的内联表单参考原生模型设置；第三方模型提供商（下拉选择后填 API Key）、自定义模型 API（协议 + 地址 + 探测或手填模型）、Grok Build（直接登录）
- 自动换号开关：错误码可勾选，显示「每个请求最多切换几次」
- 自动压缩阈值：窗口百分比 / 固定 token 预算切换、按模型覆盖（官方 `Menu` 搜索式下拉框从当前 DSH 模型目录选择并按提供商分组，选择后即检测模型的上下文窗口、输出预留与可用输入上限，容量、不可用原因与截断后的实际触发值全部就地显示）；保存后下一次原生压力检查即生效，无需重启。另有“外部 Agent Provider 独立阈值”区：Google AI Plan / Antigravity 与 Grok Build 可分别开关并保存自己的百分比，Antigravity 还支持独立固定 token 预算；关闭的行沿用全局规则。保存后重新投影 ACP 启动配置，新启动或恢复的会话使用新值；已经运行的进程保留启动时的值。已安装的 `dsh-context` 侧栏“自动压缩触发线”和保留区图形会显示实际生效的百分比、全局 token 预算或模型覆盖预算；这需要其本机客户端安装配套的只读桥接补丁，见 [插件开发文档](plugin/DEVELOPMENT.md)。面向普通用户的使用场景和步骤见 [使用说明](plugin/README.md)。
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
| 请求/失败/token 账本 | `$DSH_HOME/storages/provider-accounts/usage.json`（90 天滚动，`version` 字段标记账单形状） |
| 密钥明文 | DSH 的 credential store，插件只存引用名 |
| Grok Build 的 OAuth bundle | credential store 里的 `GROK_BUILD_OAUTH`、`GROK_BUILD_OAUTH_2`…（每个账号独立保存 access/refresh/过期时间/身份），快到期自动刷新 |
| ChatGPT 订阅的 OAuth bundle | credential store 里的 `CHATGPT_OAUTH`、`CHATGPT_OAUTH_2`…（每个账号独立保存 access/refresh/过期时间、邮箱、账号 ID、套餐），快到期自动刷新；状态与轮询响应只回身份，不回 token |

## 开发与测试

12 个 harness，全部可重复运行：

```sh
cd scratch

# host 侧
node smoke.mjs           # 模块装载、路由注册、命名空间
node compaction-policy-test.mjs # 百分比、绝对 token 预算、容量截断、模型覆盖、接管旧包装
node usage-test.mjs      # 账本、配额适配、账单形状版本
node grok-test.mjs       # 设备码 OAuth、token 轮替、Responses 流式映射、计费、余额修复
node chatgpt-test.mjs    # ChatGPT 设备码、PKCE 换 token、刷新、Codex 流式映射、订阅用量窗口、Host 路由集成
node xai-test.mjs        # xAI key 探测、失败记录
node reconcile-test.mjs  # 路由自愈与回填
node failover-test.mjs   # 换号决策
node usage-contract.mjs  # 线上快照契约

# 浏览器侧（jsdom）
node smoke-dom.mjs       # 设置页交互：提供商卡片、Grok/ChatGPT 登录、用量行
node smoke-refs.mjs      # 凭据引用与命名
node client-flows.mjs    # 添加/编辑/删除流程
node compaction-dom-test.mjs # 自动压缩阈值设置：校验、保存冲突、恢复默认
node usage-dom.mjs       # 会话面板用量分栏

# 一致性检查
node check-client-dicts.cjs   # 中英字典对齐
node check-client-css.cjs     # 样式类定义/使用一致
node check-pu-classes.mjs
```

### 版本与发布

- `plugin/package.json` 的 `version` 是发布批次号，不是提交计数。普通修复、重构和功能提交保持版本不变，也不单独打标签或创建 Release。
- 先积累一批可一起验证的用户可见修改；只有维护者明确要求发布时，才为这一批选择一个下一个语义版本号，更新清单、打包并创建同一版本的标签和 Release。
- 撤回 `0.3.5` 至 `0.3.8` 四次连续的中间发布，把 `v0.3.4` 之后的全部修改合并为唯一的 `v0.3.5`。从该版本起，一个版本对应一份安装包；需要继续修正时，把修改留到下一个发布批次，不继续递增版本号，也不为不同构建复用同一版本号。

## 目录

```
plugin/      bundle 源码
  index.js     Host 半边：命名空间、换号、记账、余额探测、Fetch 路由
  client.js    浏览器半边：设置页两屏 + 会话面板用量分栏
  grok.js      Grok Build 适配器：设备码 OAuth、Responses → 流式事件、计费解析
  chatgpt.js   ChatGPT 订阅适配器：Codex 设备码 OAuth、token 刷新、Codex Responses → 流式事件
  locale/      中英文案
  README.md    逐功能说明、协议细节、放行边界
research/    pi-ai / loader / remote 的调查笔记与生成脚本
scratch/     测试 harness 与夹具（一次性补丁脚本不入库）
scripts/     图标渲染等一次性工具
assets/      市场图标（位图）
```

## 边界

- 一个路由一个活跃账号，没有「按会话/按请求挑 key」
- 账本只记本插件经手的调用；切换前的历史不回填
- 余额探测依赖各家接口，上游改字段就会显示为「余额不可用」而不是瞎猜数字
- Grok Build 适配器目前无状态（未做 prompt cache / 会话亲和 / 压缩），命中率低于官方 CLI；理由见 [plugin/DEVELOPMENT.md](plugin/DEVELOPMENT.md#limits-by-design)

## License

MIT，见 [LICENSE](LICENSE)。
