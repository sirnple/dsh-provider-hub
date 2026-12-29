# 插件市场说明文档的更新方式

本文是维护者文档，记录 2026-12-29 核对过的来源、更新步骤和待办。插件市场的展示分为几层，改了仓库 README 不会立刻改变所有入口。本文自身不打进 npm 包，也不直接展示在插件市场。

## 三个展示位置

| 位置 | 内容来源 | 更新时间 |
|---|---|---|
| DSH 发现页的插件卡片 | `awesome-dsh-plugin` 索引中的条目；摘要、分类、图标来自该仓库的插件 YAML | 摘要改动需要在 `awesome-dsh-plugin` 提 PR，或由该目录维护者修改 |
| DSH 发现页 / dsh-market 的插件详细介绍 | 对 npm 版本读取该版本包内的 `README.md`；也支持 locale 的 `meta.detail`，我们当前没有声明，因此走 README | 先发布新的 npm 版本，再由目录构建读取；只推 GitHub 或只建 GitHub Release 不会替换 npm 版本的 README |
| 第三方商店的截图画廊 | 插件目录中的 `screenshots.json`，路径相对该文件自身；未声明时商店可从 README 抽取图片 | 把声明和图片推到仓库默认分支，下一次夜间构建读取 |

依据：

- 本机安装的 `@deepseek-ai/dsh-plugin-market` 与 `@deepseek-ai/dsh-plugin-detail` 说明：条目详细介绍按 locale `meta.detail` → npm 包 README → 仓库 README 的顺序读取；npm 版本从公共文件 CDN 读取该版本的文件，图片允许 PNG、JPEG、GIF、WebP、AVIF、SVG，默认单图上限 5 MiB。提供的 Fetch 路由会随文档返回这些图片，Markdown 的 GIF 图片会正常显示为动画。
- [awesome-dsh-plugin 贡献指南](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)：插件条目在 `data/plugins/` 的 YAML 中，生成的两个 README 不手改；商店截图由插件自己的 `screenshots.json` 声明，1 到 8 张，相对路径不能离开插件目录，不需要向目录仓库提截图 PR。目录的夜间构建会刷新。
- [本插件当前条目](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/sirnple__dsh-provider-hub--plugin.yml)：上游文件为 `data/plugins/sirnple__dsh-provider-hub--plugin.yml`，分类 `model`，url 指向本仓库 `plugin` 子目录，tarball 指向最新 GitHub Release 的 `dsh-provider-hub.tgz`。

## 历史发布批次

历史批次 **`0.4.0`** 包含模型/Agent 提供商统一管理、按提供商百分比压缩、将 ACP 适配器改为必需 npm 依赖并由 Provider Hub 的 bundle patch 自动加载，以及新的用户文档、合成动图、截图声明和双语摘要。

已发布的 bugfix 批次 **`0.4.2`** 包含：修复 Provider Hub 热重载后原生压缩策略未重新接管实时引擎的问题；Antigravity 与 Grok Build 各自增加默认关闭的「覆盖外部 Agent 默认阈值」开关，关闭时不发送 DSH 全局或提供商百分比并由启动代理删除可能从 Host 继承的同名变量，开启后提供商单独百分比优先、未设置时继承全局百分比；移除未被 dsh-context 上游读取的私有全局估算器与本地兼容补丁。该批次的 `plugin/package.json` 为 `0.4.2`，必需依赖为 `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.6`。`v0.4.1` 标签对应 `f19ccb2`，`v0.4.2` 标签对应 `c92ab37`；npm `0.4.1` 与 `0.4.2` 已由维护者发布，不得重新发布、覆盖或移动这些标签。

## 0.4.3 发布批次（准备中，未提交、未打标签）

当前发布准备批次为 **`0.4.3`**。截至 2026-12-29，以下内容仅存在于本地工作树，尚未执行 `git commit`、`git tag`、`git push` 或 `npm publish`。

### 功能范围

- **12 家内置非 Claude Agent 提供商**：Antigravity（官方 CLI `agy`，内部 ID `google-ai-plan`）、Grok Build，以及 10 家声明式外部官方 Agent（GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp、Factory Droid、JetBrains Junie、Muse Code）。
- **自定义 Agent（ACP）**：从「＋ 添加提供商 → 自定义 Agent（ACP）」接入任意 stdio ACP CLI。仅启动命令必填；显示名称留空时由命令 basename 派生，路由 ID 自动派生并避开保留名、冲突时追加 `-2`、`-3`；静态环境变量使用结构化键值编辑器；新建隔离账号默认 `home-full` 标准目录隔离。
- **多账号登录前置与重复检测**：10 家外部 Agent 均提供账号弹窗内的官方登录流程（CLI 设备码、CLI 浏览器、CodeBuddy ACP `authenticate` 四种方式、Junie 终端交互式）。新账号先使用临时隔离目录，认证成功后才写入状态；取消、失败或重复时删除临时目录。重复按公开 `identityKey`（`uid` → 小写邮箱 → 小写用户名 → CodeBuddy 昵称）判定，命中时 `duplicate: true` / `ACCOUNT_ALREADY_EXISTS`。ChatGPT、组织版 Gemini 与 Grok Build 登录同样拒绝重复账号。
- **新会话持久化轮询负载均衡与故障切换**：ChatGPT 订阅由 Host `selectBalancedAccount()` 按会话绑定，新会话推进 `$DSH_HOME/provider-load-balance.json` 游标，内存 LRU 上限 4096，支持 `excludeIds` 跳过失败账号；Antigravity、Grok Build、10 家外部 Agent 与自定义 ACP Agent 在每个新 ACP 代理进程启动时读取同一轮询文件选择下一个就绪账号。`llm-pi-ai` API Key 路由不读取该开关，继续使用当前账号并在失败时自动换号。
- **账号使用中删除两层保护**：三类 ACP 代理写入 `$DSH_HOME/provider-active-leases/*.json` PID 租约，Host 对模型与一次性子代理维护内存 `inFlight` 计数。`remove-account`、`remove-provider` / `disable` 等 Agent 移除动作命中时返回 HTTP 409 `ACCOUNT_IN_USE`，保留账号、提供商与隔离目录；模型账号删除前由前端调用 `/api/provider-accounts-in-use` 并在弹窗内拦截。当前默认账号或最后一个账号移除前展示影响说明并等待再次确认。
- **受管客户端安装、接管与切换**：12 家官方 Agent 共用 `agent-clients.js`，后端裸 `install` 命中本机安装返回 HTTP 409 `SYSTEM_CONFLICT`，界面默认静默接管并提供 `takeover` / `use-system` / `use-managed` / `upgrade` / `uninstall`。
- **依赖升级**：`plugin/package.json` 的 `dependencies` 由 `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.6` 升级为精确版本 `0.3.0-rc.5.2-sirnple.7`；`version` 由 `0.4.2` 改为 `0.4.3`。

### 文档与 locale 更新清单

| 文件 | 0.4.3 修改 | 何时对外可见 |
|---|---|---|
| `plugin/README.md` | 面向用户补充 12 家内置 Agent 清单、自定义 Agent（ACP）接入与字段说明、home-full 隔离、10 家登录前置流程与重复检测、新会话负载均衡与故障切换、账号使用中两层保护、受管客户端、MITNC-1.0 反 Claude 守卫及必需依赖 `.7`；同时删除「仅 GitHub Copilot 支持登录轮询」「非活动账号单独路由」「没有按会话负载均衡」等旧说法 | 本地安装包立即读取；市场详情读取已发布 npm 版本内这份文件，需先发布 `0.4.3` 并等目录构建 |
| `README.md` | 仓库总览、能力矩阵、多账号登录/负载均衡/使用中保护/自定义 ACP 章节、数据文件表、目录、边界、十套验收命令同步 | 仅仓库展示，不进入 npm |
| `plugin/DEVELOPMENT.md` | 重写外部/自定义 Agent 实现参考：新增模块与状态字段、自定义 Agent 派生/校验/home-full 隔离、登录任务与重复检测、单活动账号投影、全部 HTTP 动作、MITNC-1.0 守卫、租约与负载均衡实现、已知限制；列出全部十套回归命令 | 仅仓库/开发使用，不进入 npm |
| `plugin/locale/zh.json`、`plugin/locale/en.json` | `meta.description` 同步写入 12 家内置 Agent、自定义 ACP Agent、多账号负载均衡、使用中保护（HTTP 409 `ACCOUNT_IN_USE` 与默认/末账号确认）、受管客户端与必需依赖 `.7` | 当前工作树尚未作为任何 npm 版本发布；发布 `0.4.3` 并等目录构建后用于市场摘要 |
| `plugin/package.json` | `version` → `0.4.3`；`dependencies["@sirnple/dsh-acp-adapter"]` → `0.3.0-rc.5.2-sirnple.7`；`files` 已包含全部运行时模块且与相对 import 覆盖检查一致 | 本地打包与 npm 安装立即读取；发布后成为 npm 元数据 |
| `.release/release-notes-v0.4.3.md` | 本地生成 GitHub Release 中英文说明，覆盖 Provider Hub 0.4.3 新特性与适配器 `.7` 的 8 组改进 | 仅在维护者创建 GitHub Release 并粘贴后对外可见；本文件不进入 npm |
| `docs/features/` | 删除此前生成的临时特性文档目录；保留 `docs/agent-login-verification-manual.md` 不动 | 不参与发布，仅本地清理 |

### 依赖升级记录：适配器 `.6` → `.7`

- **为何升级**：`0.4.3` 的 Agent 提供商与自定义 ACP 接入依赖适配器 `.7` 的上下文占用上报、原生权限/斜杠命令、权限继承、闪烁修复、交接提示修复与 Antigravity `1.6.4` 注册表同步。Provider Hub 自身通过 `plugin/cordis.patch.yml` 自动加载该依赖，不需要用户单独安装适配器。
- **状态（2026-12-29 核对）**：`npm view @sirnple/dsh-acp-adapter versions --json --registry=https://registry.npmjs.org/` 当前只返回 `0.0.0-stage` 与 `0.3.0-rc.5.2-sirnple.6`，尚无 `.7`；适配器仓库工作树中的 `package.json` 已为 `0.3.0-rc.5.2-sirnple.7`，`CHANGELOG.md` 已写入对应中英文条目。**发布顺序约束：必须先在适配器仓库完成 `.7` 的测试、提交、标签与 npm 发布，确认 `npm view @sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.7 version` 返回该版本，再发布 Provider Hub `0.4.3`；否则 npm 安装 Provider Hub 时无法解析其必需依赖。**
- **适配器 `.7` 改进摘要（完整中英文见适配器仓库 `CHANGELOG.md` 的 `0.3.0-rc.5.2-sirnple.7` 条目）**：
  1. 跨 ACP runtime 的上下文占用改为采用当前提示实际收到的 vendor `usage_update`：Antigravity 与 Grok 保留响应自身输出 token 数，把输入/上下文替换为本提示上报的 `used`；其他 runtime 在 `used >= 0` 且 `size > 0` 的安全整数快照下输出 `inputTokens: used`、`outputTokens: 0`、`totalTokens: used`，无法确定时不上报；仅有额度信息的 `used=0,size=0` 帧不清空真实占用，恢复的会话不把上一次提示的占用计入下一次提示。
  2. ACP 权限请求选项可完整映射为 DSH 原生审批卡片时改用原生卡片呈现（允许、记住我的选择、本次拒绝、记住的拒绝，附中英文记忆说明）；多个 `allow_once`、只有 `reject_always`、Antigravity 原生问题或需披露补丁的 `apply_patch` 仍显示多选问题界面；无拒绝选项时按关闭处理。
  3. Agent 控件改为在 DSH 原生权限选择框（`conversation.input.permission`）内联渲染，不再注册 `conversation.input.left` 槽位；ACP 模式值归一化为 DSH 原生权限预设并使用对应图标与本地化标签（中文：仅可查看、工作区内修改、自动审查、完全权限、默认）；多选项映射到同一预设时保留原标签与说明；新 ACP 会话按 DSH 权限预设或自定义 `sandbox/mode` + `approval/policy` 事件预览并应用对等 ACP 模式，映射 RPC 失败只记录日志。
  4. 三方 Agent 通过 ACP `availableCommands` 公布的原生斜杠命令按 Agent 作用域注册到 DSH 命令注册表，过滤非法、保留、重复或冲突名称，调用时把 `/名称` 加上原始输入与附件作为用户消息交给当前 Agent；命令目录变化、运行时释放或适配器关闭时替换或释放注册批次；移除客户端 `NativeCommandDirectory` 组件与样式，统一从 DSH `/` 菜单使用命令。
  5. 交接或从空白会话切换 Agent 时，目标会话在首个模型步骤前继承来源会话权限预设：命名预设经 `permissionPresets.set` 复制，自定义组合复制 `sandbox/mode` 与 `approval/policy`，重复复制幂等；`selectBlankSessionModel` 新增可选 `sourceSessionId`，Host 先校验来源会话访问权限。
  6. 修复输入框打字或输入法组合期间 Agent 控件反复订阅、清空快照并闪烁的问题：客户端入口只捕获一次传输与本地化服务，`AcpAgentControl` 用 ref 保存最新传输并移出流订阅依赖；React hooks 与渲染器分到 `src/client/ui/native-permission-render.ts`，`src/client/index.ts` 不再直接导入 React。
  7. 修复恢复的会话反复显示「交接已中断」的问题：关闭提示立即隐藏并向 Host 发送 `cancel`，SQLite 中 `interrupted` 记录持久化为 `cancelled`；`refresh` 在目标会话出现已完成回合或用户直接消息时自动写为 `cancelled` 并保持 `allowHistory: false`；取消失败时恢复提示并显示错误。
  8. 更新内置 Agent registry 快照：Antigravity 由 `1.5.0` 升至 `1.6.4`，启动参数包含 `acp`（Windows 为 `./agy.exe`，其他平台 `./antigravity`），安装源改为 `antigravity-cli/1.6.4-…` 并使用 `sha512` 校验，官网链接改为 Antigravity CLI 文档。

### 发现页卡片摘要核对结论（2026-12-29）

**当前线上摘要与 PR #26959 状态**

- 通过 `gh pr view 26959 --repo awesome-dsh-plugin/awesome-dsh-plugin` 核对：[PR #26959](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26959) 标题 `docs: refresh sirnple/dsh-provider-hub card summary`，分支 `sirnple:update-provider-hub-card-042`，head 为 `b5302c0fb43f379346c9fe7d4bb4399c19231c6f`。它已不是 OPEN/PENDING：状态为 **`MERGED`**，`mergedAt` 为 `2026-12-26T22:50:55Z`，merge commit 为 `059ac173d0147bd2eef4310053c910b80dad82bb`，两个检查 `check` 与 `Submission gate` 均为 `SUCCESS`。因此此前记录的「待合并」已过时。
- 该 PR 只修改 `data/plugins/sirnple__dsh-provider-hub--plugin.yml` 的 `description.en` 与 `description.zh`；通过 GitHub API 读取上游 `main` 的该文件，内容已包含这次修改。核对时的 `description.en` 提到：Model/Agent Providers、per-account quotas/balances/usage、switch keys on failure、per-provider compaction thresholds for native DSH providers、Antigravity/Grok Build opt-in overrides default off、required ACP adapter gives main Agents without reverse proxies。`description.zh` 对应：模型/Agent 提供商统一管理、配额余额用量、多账号自动换号、原生提供商百分比压缩、Antigravity 与 Grok Build 默认关闭的外部阈值覆盖、必需依赖自动加载 ACP 适配器让官方 Agent 免反代接入 DSH 主会话。
- 通过 `Invoke-RestMethod https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json` 核对的目录条目当前版本为 `0.4.2`、`publishTimestamp: 1798313165`，摘要来自上述已合并的 `0.4.2` 文案；详情文案来自 npm 上 `0.4.2` 包的 README 与 locale。

**结论：摘要需要更新，当前尚未提交新 PR**

线上 / PR #26959 的摘要描述了 0.4.2 的模型与 Agent 提供商、失败换号、按提供商压缩、Antigravity/Grok Build 可选覆盖与必需 ACP 适配器，但**没有**覆盖 0.4.3 的以下新增能力：

1. **10 家外部官方 Agent**（GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp、Factory Droid、JetBrains Junie、Muse Code），以及 12 家内置非 Claude 官方 Agent 与受管客户端。
2. **自定义 Agent（ACP）**：仅启动命令必填、自动派生名称与路由、结构化环境变量编辑器、默认 `home-full` 标准目录隔离。
3. **多账号负载均衡与使用中保护**：新会话/新 ACP 进程持久化轮询负载均衡、故障切换、重复账号检测、HTTP 409 `ACCOUNT_IN_USE` 与默认/末账号删除确认。

因此发现页卡片摘要需要更新；PR #26959 已经合并，不能在该 PR 上继续追加 0.4.3 文案，需要另提一个只改 `description.en` 与 `description.zh` 的 YAML PR。**截至 2026-12-29，本任务没有向 `awesome-dsh-plugin` 提交新 PR，也没有修改上游 YAML；0.4.3 新摘要状态为「未提交」。** 按根 `AGENTS.md`，若要让 0.4.3 发布前先完成卡片更新，应先提交新 PR 并在此记录 URL、状态与评审依赖；若维护者决定不阻塞发布，可在 `0.4.3` 发布后另提。发布、目录重建与卡片 PR 是三个独立步骤，不能互相当作完成证明。

建议的新摘要草案（仅草案，未提交；提交时只替换两个 `description` 值，保留 YAML 其他字段）：

```yaml
description:
  en: 'Manage Model Providers and Agent Providers in DeepSeek Harness: inspect per-account quotas, balances and usage; sign in multiple accounts with duplicate detection; fail over automatically; set per-provider percentage compaction thresholds for native DSH providers; opt in to Antigravity or Grok Build overrides (off by default); use 12 built-in non-Claude Agent Providers plus Custom Agent (ACP) with only a launch command required, an automatically derived name and route, a structured static-environment editor and home-full isolation; and manage new-session round-robin load balancing, account-in-use removal protection (HTTP 409 ACCOUNT_IN_USE plus default/last-account confirmation), and managed client installation, takeover and switching. Requires @sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.7.'
  zh: '统一管理模型提供商与 Agent 提供商：查看各账号配额、余额与今日用量，支持多账号登录与重复账号检测、自动换号，以及 DSH 原生按提供商百分比压缩；Antigravity 与 Grok Build 可选覆盖外部默认阈值，默认关闭并遵循厂商默认值；内置 12 家非 Claude 官方 Agent 提供商，并支持自定义 Agent（ACP），仅启动命令必填、自动派生名称与路由、结构化环境变量编辑器与默认 home-full 标准目录隔离；支持新会话持久化轮询负载均衡、账号使用中删除两层保护（HTTP 409 ACCOUNT_IN_USE 与默认/末账号确认），以及受管客户端的安装、接管与切换。必需依赖 @sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.7。'
```

## 什么时候才会出现在市场

2026-12-29 核对到的状态：

- `npm view @sirnple/dsh-provider-hub version dist-tags --json --registry=https://registry.npmjs.org/`：npm 上最新版本仍为 **`0.4.2`**，`latest` 为 `0.4.2`；`0.4.3` 尚未发布、未打标签。`0.4.2` 于 `2026-12-26T19:26:05Z` 被接受，`gitHead` 为 `7e6a4854752caf7eea58bfe020e3d4b65bd5f7d0`，integrity 为 `sha512-tRuSjQ7qpc61CgBw0SDY9lwYHFd/5d83MSNJs/7RbnVcnAfZ3xzi+tlRnHDdmSsf69JY+BchvtJ6JQE7mvpPIA==`、shasum 为 `15efe1330ec528b2a0198f438f302e085d229ac1`。`0.4.1` 于 `2026-12-26T19:12:45.764Z` 被接受，`gitHead` 为 `f19ccb2df896c9f124b951b63841d655be00387a`。npm 账号启用一次性验证码，发布必须由维护者完成 OTP，不能通过非交互脚本绕过。
- `@sirnple/dsh-acp-adapter` 的 npm 已发布版本为 `0.3.0-rc.5.2-sirnple.6`；`.7` 的 `package.json` 版本与 `CHANGELOG.md` 条目已在本地适配器工作树准备好，但尚未出现在 `npm view ... versions` 输出中。发布 `0.4.3` 前必须先等维护者发布 `.7` 并确认 npm 可解析。
- `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json` 当前列出 `@sirnple/dsh-provider-hub` 版本 `0.4.2`，摘要已更新为 PR #26959 的文案（不再停留在 `0.3.6`）。`0.4.3` 不在该索引中，等 npm 发布后由目录重新构建收录。
- `0.4.3` 的 `v0.4.3` tag、GitHub Release、npm tarball 与目录条目均尚未产生；`.release/release-notes-v0.4.3.md` 是本批次的本地 Release 说明草稿。

## 发布 `0.4.3` 及后续明确版本的步骤

1. **确认 `.7` 可解析。** 在适配器仓库完成测试、提交、annotated tag 与 npm 发布后，运行 `npm view @sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.7 version dist.integrity --registry=https://registry.npmjs.org/` 并确认返回 `0.3.0-rc.5.2-sirnple.7`。若修改适配器，先按其发布指南升版本并发布，再更新 `plugin/package.json` 的精确依赖。
2. **先完成发布文档并提交发布准备。** 检查根 `README.md`、`plugin/README.md`、`plugin/DEVELOPMENT.md`、`plugin/locale/{zh,en}.json`、`plugin/package.json` 与本指南一致；`plugin/package.json` 的 `version` 为 `0.4.3`、依赖为 `.7`。按根 `AGENTS.md`，在包含版本号与说明的发布准备提交上创建 annotated tag `v0.4.3`，先推提交再推标签；确认标签提交的 `plugin/package.json` 为 `0.4.3`。不要发布与标签不一致的 tarball。
3. **验证打包文件清单。**

   ```powershell
   cd C:\Users\Administrator\repos\dsh-provider-hub
   npm pack ./plugin --dry-run --json --registry=https://registry.npmjs.org/
   ```

   检查输出 `version` 为 `0.4.3`，`files` 必须包含 `README.md`、`assets/guide/main-agent.gif`、`assets/guide/main-agent.png`、`assets/guide/usage-hover.gif`、`assets/guide/usage-hover.png`、`screenshots.json`、`locale/zh.json`、`locale/en.json`、`package.json` 与全部运行时 `.js`/`.json`。`DEVELOPMENT.md` 与渲染脚本不在包内是预期结果。所有 GIF/PNG 低于市场图片 5 MiB 上限，README 低于详情文档 1 MiB 上限。`@sirnple/dsh-acp-adapter` 由 npm `dependencies` 单独装入，不会出现在 Provider Hub tarball 的 `files` 中。
4. **发布 npm 版本。** 市场详情读取 npm 对应版本的包文件，必须把同一版本发布到 npm。npm 账号启用双因素认证，发布需维护者本人在终端完成 OTP：

   ```powershell
   npm publish ./plugin --access public --registry=https://registry.npmjs.org/
   ```

   不要把验证码写入脚本、文档、提交或对话。非交互运行可能返回 `EOTP` 与退出码 `1`，此时没有版本被接受，不得记录为发布成功。
5. **核对 npm 实际内容。**

   ```powershell
   npm view @sirnple/dsh-provider-hub version dist-tags gitHead time --json --registry=https://registry.npmjs.org/
   npm view @sirnple/dsh-provider-hub@0.4.3 readme --registry=https://registry.npmjs.org/
   npm view @sirnple/dsh-provider-hub@0.4.3 dist.integrity --registry=https://registry.npmjs.org/
   ```

   前两条应返回 `latest` 指向 `0.4.3`、新版 README，且 `gitHead` 与 `v0.4.3` 标签解引用提交一致。README 应包含 12 家内置 Agent、自定义 Agent（ACP）、10 家登录前置流程与重复检测、新会话负载均衡、HTTP 409 `ACCOUNT_IN_USE` 与默认/末账号确认、受管客户端与 `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.7`。同时核对包内 `locale/zh.json`、`locale/en.json` 的新摘要和 `plugin/package.json` 的依赖版本。
6. **创建 GitHub Release 与附件。** 使用 `.release/release-notes-v0.4.3.md` 作为中英文说明草稿，Release 的 tag 为 `v0.4.3`，上传同一标签、同一版本构建的 `dsh-provider-hub.tgz`；不要把旧版本的 tarball 附加到新 Release。
7. **等待目录构建并核对。** 目录从 npm 元数据收集版本，构建完成后 `dsh-plugin-catalog` 索引应出现 `0.4.3`；DSH 发现页与市场详情可能还有缓存，刷新后核对新 README 与 locale 摘要。npm 发布、目录重建、发现页卡片 PR 是独立步骤。
8. **卡片摘要更新与发布状态分开记录。** 当前 0.4.3 摘要未提交。提交新的 YAML-only PR 后在此记录 PR URL、head 提交、状态（OPEN / MERGED / CLOSED）与评审依赖；在 PR 合并前不得把卡片写成已更新。无论卡片 PR 是否完成，npm 发布与目录详情更新按各自实际结果记录。

## 媒体选型与隐私

- **用 GIF，不用视频。** DSH 的详细介绍只把 Markdown 图片当作 PNG、JPEG、GIF、WebP、AVIF 或 SVG 提供，没有视频文件服务和播放器；MP4 放进 README 不会经该路由显示。
- **本插件的两种图都有明确用途。** README 里的 `main-agent.gif` 与 `usage-hover.gif` 演示核心交互；`screenshots.json` 指向 `main-agent.png` 与 `usage-hover.png`，避免第三方静态画廊把某一帧动画海报当作多张图或出现抽帧差异。
- **画面是重新绘制的示意图，不是真实界面截图。** `scripts/render-guide-media.py` 与 `scripts/render-main-agent-media.py` 不读取 profile、截图目录、凭据存储、用量账本或网络；它们仅用 Pillow 在本地画出通用面板、演示计数器和 `example.com` 保留域名。动图与海报内始终带有「界面示意」脱敏标注。
- **不把真实数据交给模糊处理。** 如果未来要加入真实截图，先隐藏或换成虚构的邮箱、账号标签、余额、Token 数、请求数、金额、重置时间、本地路径、仓库名和会话内容；仅模糊文本仍可能被恢复。能重画就用合成数据，本次素材属于重画。
- **文案也不嵌真实身份。** 文档没有写维护者或用户邮箱、真实密钥引用、浏览器地址、本机绝对路径、实际余额或用量。
- 当前产物可用下列命令重新生成；需要带 Pillow 12+ 的 Python：

  ```powershell
  python scripts/render-guide-media.py
  python scripts/render-main-agent-media.py
  ```

  脚本输出两行字节数并覆盖 `plugin/assets/guide/` 下同名文件。README 的图片路径相对于 README，位于已声明的 `files` 白名单内。若改动素材文件名，同时更新 README、`screenshots.json` 和 `package.json files`。

## 发布前核对表

- [ ] `plugin/README.md` 先描述使用场景与问题，再给使用步骤；普通用户不需要读源码或协议。
- [ ] `plugin/README.md` 的 12 家内置 Agent、自定义 ACP Agent、10 家登录前置流程、重复检测、负载均衡、`ACCOUNT_IN_USE`、默认/末账号确认与受管客户端说明和当前代码一致；自定义 ACP 的用量归账限制已如实注明。
- [ ] `README.md` 与 `plugin/README.md` 的能力、示例与边界不互相矛盾。
- [ ] `plugin/DEVELOPMENT.md` 包含新增模块、三类持久化路径、三个关键 HTTP 端点、MITNC-1.0 守卫、十套回归命令与已知限制。
- [ ] 动图/海报是合成画面，没有真实账号、邮箱、余额、Token、密钥或本地路径。
- [ ] `plugin/screenshots.json` 只有插件目录内的相对路径，PNG 已存在。
- [ ] `plugin/locale/zh.json`、`plugin/locale/en.json` 的市场摘要与当前实际功能一致，涵盖 0.4.3 的 12 家内置 Agent、自定义 ACP、负载均衡、使用中保护与必需依赖 `.7`，且不把外部 Agent 描述为一律继承 DSH 全局百分比。
- [ ] `npm pack --dry-run --json ./plugin` 的清单包含新版 README、GIF、PNG、更新后的 locale 与全部运行时文件；`version` 为 `0.4.3`、`dependencies["@sirnple/dsh-acp-adapter"]` 为 `0.3.0-rc.5.2-sirnple.7`，打包提交与版本标签一致。
- [ ] 适配器 `.7` 已先在 npm 可解析；否则不得发布 Provider Hub `0.4.3`。
- [ ] npm 发布完成并核对到新版 README 后，再检查目录索引和发现页；仅建 GitHub Release 不足以更新详情。
- [ ] 发现页卡片摘要核对结论已记录：PR #26959 已合并且只含 0.4.2 文案；0.4.3 新摘要尚未提交，按 YAML-only PR 更新，不手改生成 README，不向旧 `data/screenshots.json` 添加键。
