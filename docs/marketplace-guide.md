# 插件市场说明文档的更新方式

本文是维护者文档，记录 2026-12-30 核对过的来源、发布状态、更新步骤和待办。插件市场的展示分为几层，改了仓库 README 不会立刻改变所有入口。本文自身不打进 npm 包，也不直接展示在插件市场。

## 三个展示位置

| 位置 | 内容来源 | 更新时间 |
|---|---|---|
| DSH 发现页的插件卡片 | `awesome-dsh-plugin` 索引中的条目；摘要、分类、图标来自该仓库的插件 YAML | 摘要改动需要在 `awesome-dsh-plugin` 提 PR，或由该目录维护者修改 |
| DSH 发现页 / dsh-market 的插件详细介绍 | 对 npm 版本读取该版本包内的文件，优先 locale 的 `meta.detail`，未声明时回退 `README.md`；本包在 `locale/*.json` 的 `meta.detail` 声明 `PLUGIN_GUIDE.md`，因此详情页读取它 | 先发布新的 npm 版本，再由目录构建读取；只推 GitHub 或只建 GitHub Release 不会替换 npm 版本的内容 |
| 第三方商店的截图画廊 | 插件目录中的 `screenshots.json`，路径相对该文件自身；未声明时商店可从 README 抽取图片 | 把声明和图片推到仓库默认分支，下一次夜间构建读取 |

依据：

- 本机安装的 `@deepseek-ai/dsh-plugin-market` 与 `@deepseek-ai/dsh-plugin-detail` 说明：条目详细介绍按 locale `meta.detail` → npm 包 README → 仓库 README 的顺序读取；npm 版本从公共文件 CDN 读取该版本的文件，图片允许 PNG、JPEG、GIF、WebP、AVIF、SVG，默认单图上限 5 MiB。提供的 Fetch 路由会随文档返回这些图片，Markdown 的 GIF 图片会正常显示为动画。
- [awesome-dsh-plugin 贡献指南](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)：插件条目在 `data/plugins/` 的 YAML 中，生成的两个 README 不手改；商店截图由插件自己的 `screenshots.json` 声明，1 到 8 张，相对路径不能离开插件目录，不需要向目录仓库提截图 PR。目录的夜间构建会刷新。
- [本插件当前条目](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/sirnple__dsh-provider-hub--plugin.yml)：上游文件为 `data/plugins/sirnple__dsh-provider-hub--plugin.yml`，分类 `model`，tarball 指向最新 GitHub Release 的 `dsh-provider-hub.tgz`；本仓库为单包结构，包根即仓库根目录（历史条目的 url 曾指向 `plugin` 子目录，如上游仍为旧路径需在卡片 PR 同步）。

## 历史发布批次

- **`0.4.0` / `0.4.1` / `0.4.2`（已发布，标签不可移动）**：模型/Agent 提供商统一管理、按提供商百分比压缩（Antigravity 与 Grok Build 默认关闭覆盖开关）、将 `@sirnple/dsh-acp-adapter` 改为必需 npm 依赖并由 bundle patch 自动加载。`v0.4.1` 对应 `f19ccb2`，`v0.4.2` 对应 `c92ab37`，已发布到 npm。
- **`0.4.4`（已发布到 npm，标签 `v0.4.4` 不可移动）**：
  - 适配 DeepSeek Harness `^0.4.0-rc.2`，必需依赖升级为 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1`。
  - 合并 0.4.3 全部能力（12 家内置非 Claude 官方 Agent、自定义 Agent（ACP）、10 家登录前置流程与重复检测、新会话持久化轮询负载均衡、HTTP 409 `ACCOUNT_IN_USE` 与默认/末账号确认、托管客户端安装/静默接管）并新增：
    1. 用量面板支持 **今日 / 7 天 / 总计** 三窗口切换，采用 DISJOINT 口径计算真实总 Token / 总输入（含缓存读取与缓存写入，14 天趋势柱同步计入），账本与悬停详情支持按模型分组（每账号与每日桶上限 64 个模型，展示前 6 项 + 其他模型汇总）。
    2. `grok-acp-proxy.js` 新增 `createGrokPermissionBridge`，通过合成 `session/load`（`_meta.yoloMode` / `_meta.autoMode`）并抑制历史重放，将 Grok 权限模式（`default` / `auto` / `bypassPermissions`）桥接到 DSH 原生权限选择框。
    3. `external-agents.js` / `google-agent.js` / `grok-agent.js` 缓存 `editorCtx` 并在 `buildExternalAgentsUpstreamConfig` 通过 `isExternalAgentProjectedProfile()` 清理删除账号/提供商后的历史孤立 ACP 投影路由。
    4. 性能与泄漏修复：`probeExecutableVersionAsync` 异步单飞探测（`MAX_SYSTEM_VERSION_CACHE = 128`）、登录子进程 `LOGIN_JOB_TTL_MS = 15 min` 超时与 dispose 清理、`PINYIN_INITIAL_CACHE_MAX = 512`、移除自定义 ACP 表单多余的「登录命令提示」「简短说明」输入框。
    5. 新增 `.github/workflows/publish.yml`，通过 npm Trusted Publishing（OIDC + Sigstore provenance）自动发布。
  - **已核对 npm 记录（2026-12-30）**：
    - `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1`（`next` dist-tag）：发布时间 `2026-12-29T18:11:29.001Z`，`gitHead`: `1c14c552d25bbeae1be9ba69a109b7bc1227398a`，`dist.integrity`: `sha512-oWpYftDSaBlv7LWysv9u0KjtxYJhlru1SmjvyVNrNmGWSIFefQs6GmBVYxWx6p+0akqf0AfG1b6TlJJou3EgfA==`（由 `sirnple/dsh-acp-adapter` `.github/workflows/publish-fork.yml` OIDC 发布）。
    - `@sirnple/dsh-provider-hub@0.4.4`（`latest` dist-tag）：发布时间 `2026-12-29T18:09:30.732Z`，`gitHead`: `602645dbac000cab6c496dca69e0d7e6be9eb54b`，`dist.integrity`: `sha512-80aupOTMr8bm8c6o+BcyIWturmF7WlXOo4D9NKkblnmROv499kPODA8UQNUEH+8srT6uxFwmwL1Xwkohpdiq8g==`（由 `sirnple/dsh-provider-hub` `.github/workflows/publish.yml` OIDC 发布）。

## 0.4.6 文档同步发布批次（已发布到 npm 与 GitHub Release）

`v0.4.5` 标签（`e41b11c`）的 OIDC 工作流因 `scratch/check-client-dicts.cjs` 硬编码 Windows 路径在 Linux runner 失败，未发布到 npm；按标签不可移动规则，保留 `v0.4.5` 并以 **`0.4.6`** 修复该检查脚本为跨平台相对路径，同时同步 `README.md`、`plugin/README.md`、`plugin/DEVELOPMENT.md`、`plugin/package.json` 与本文档的发布说明。`v0.4.6` 对应的提交是 `e93e897af6faa45ebe8e42c53cabb6fade65466e`（`chore(release): fix check-client-dicts path and release 0.4.6`），当时仍是 `plugin/` 子目录布局；根目录单包布局与 TypeScript 重构在 `e93e897` 之后才提交，实际随 `0.4.8` 发布。

- **已核对 npm 记录（2026-12-31 核对）**：`@sirnple/dsh-provider-hub@0.4.6` 为 `latest` dist-tag，发布时间 `2026-12-29T23:57:25.377Z`，`dist.integrity`: `sha512-iGNATw3hvLtqZ8lR0Ym8levttu++ZgkKOEA9dHeRqlAU7R4d9aLW7y47xamNPjh1+KdVrI6wv/26UmAxqdZKFQ==`。`npm view` 未返回 `gitHead` 字段，标签指向提交以本地 `git rev-parse v0.4.6^{}` 为准。
- **已核对 GitHub Release（2026-12-31 核对）**：`v0.4.6` 于 `2026-12-29T23:58:12Z` 发布（非草稿），附件 `dsh-provider-hub.tgz` 大小 `1,429,775` 字节，`sha256:3536adf190e494180c8f3becd0095bd4d8735ce96fbb909a63a75a8cc32e9859`，下载地址 `https://github.com/sirnple/dsh-provider-hub/releases/download/v0.4.6/dsh-provider-hub.tgz`。

## 0.4.9 组件精简与用量配额修复发布批次

在已发布的 `0.4.8`（npm `latest`、GitHub Release `v0.4.8`、Sigstore provenance `logIndex=4660186139`，`dsh-provider-hub.tgz` 大小 `1,361,781` 字节、`sha1=0ea134f497b2854033d53f149ff18114d6e6660d`）之上，`0.4.9` 包含三项修复与收敛：

1. **Bundle 组件精简（`8194f8f`）**：从 `cordis.patch.yml` 移除两条已废弃的 `@deepseek-ai/dsh-tool-subagent` 条目（`tool-provider-agents-grok`、`tool-provider-agents-google`），包内组件从 5 个收敛为 3 个（`dsh-acp-adapter`、`provider-accounts`、`provider-agents`），并同步更新客户端文案。
2. **Grok Build 与无配额接口 Agent 修复（`6762015`）**：移除 `balance-probes.ts` 中针对 `grok-build` 与 10 家外部 CLI Agent 的固定抛错假适配器，启动加载账本时调用 `UsageLedger.purgeUnsupportedBalances()` 自动清理历史遗留的过期 `grok-build` 等余额缓存（完整保留本机 Token/请求统计），客户端 `visibleUsageMeters()` 与 `CompactRow.tsx` 不再把过期 `stale` 配额条归零渲染成永久假 `0%`，同时恢复 5 分钟正常后台余额轮询间隔；同步更新 `README.md` 与 `PLUGIN_GUIDE.md` 的配额边界说明。
3. **测试套件加固（`e93d7fa`）**：清理并替换 26 个测试文件中的弱断言与空转场景，并将 `huawei-maas-ui-test.mjs` 默认改为跑满全部 8 个场景。

| 文件 | 0.4.9 修改 | 何时对外可见 |
|---|---|---|
| 根 `package.json` | `version` 从 `0.4.8` 改为 `0.4.9`；`engines.dsh` 与 `@sirnple/dsh-acp-adapter` 不变 | 推 `v0.4.9` 经 OIDC 发布后成为 npm 元数据 |
| `package-lock.json` | 仅顶层 `version` 与 `packages[""].version` 同步为 `0.4.9` | 随仓库推送可见，不进入 npm tarball |
| `.github/workflows/publish.yml` | `workflow_dispatch` 的 `ref` 示例与默认值从 `v0.4.8` 改为 `v0.4.9` | 推送 `main` 后在 Actions 页面生效 |
| `README.md` / `PLUGIN_GUIDE.md` | 更新无配额接口 Agent 的用量面板提示文案（已在 `6762015` 落地） | 随 `0.4.9` 进入 npm 与插件市场详情页 |
| `docs/DEVELOPMENT.md` / `docs/marketplace-guide.md` | 记录 `0.4.9` 发布范围、已核对的 `0.4.8` 状态与卡片 PR `#28468` 状态 | 仓库维护文档，不进入 npm |
| `.release/release-notes-v0.4.9.md` | 本地中英文 GitHub Release 说明（被 `.gitignore` 忽略） | 创建 `v0.4.9` GitHub Release 时使用 |

## 0.4.8 架构重构与文档精简发布批次（已发布，取代未发布的 0.4.7）

在 `0.4.6` 已发布版本之上，`0.4.8` 打包 Phase 0–6 的 TypeScript 模块化重构、根目录单包布局与精简后的中英文文档和简介，并包含 `0.4.7` 之后修复 Linux CI 的两个提交。`0.4.8` 不新增协议或配置字段，已安装的用户按原方式升级，无需改动配置。

`v0.4.7` 标签（`c787f50`）已推送，其 OIDC 发布工作流运行 `52825000092` 在 Ubuntu Linux 的 `npm test` 阶段失败，发布任务被跳过，因此 `0.4.7` 从未发布到 npm，也没有对应的 GitHub Release。按 `AGENTS.md` 的不可变标签规则，保留 `v0.4.7` 原样不动，以 `0.4.8` 作为目标 npm 与 GitHub Release 版本。`e31f4fa`（`fix(linux): terminate POSIX child process trees and make CI tests cross-platform`）与 `906a113`（`fix(ci): register proxy signal handlers before spawn and support Linux npm/sources.json layout`）修复了全部 Linux CI 问题：POSIX 进程树终止、代理启动前注册信号处理、`findExecutableOnHost` 优先使用 `env.HOME || homedir()`，以及跨平台测试用例。随后 Ubuntu Node 24 CI 运行 `52888137624` 在 `906a113` 上通过全部 46 套测试。

| 文件 | 0.4.8 修改 | 何时对外可见 |
|---|---|---|
| 根 `package.json` | `version` 从 `0.4.7` 改为 `0.4.8`；其余字段保持不变，`engines.dsh` 仍为 `^0.4.0-rc.2`，唯一依赖仍为 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` | 推 `v0.4.8` 经 OIDC 发布后成为 npm 元数据 |
| `package-lock.json` | 仅顶层 `version` 与 `packages[""].version` 从 `0.4.7` 改为 `0.4.8`；其余依赖与 50 条 `https://registry.npmjs.org/` 解析地址保持不变，保证 `npm ci` 一致且不引入镜像 URL | 随仓库推送可见，不进入 npm tarball |
| `.github/workflows/publish.yml` | `workflow_dispatch` 的 `ref` 示例与默认值从 `v0.4.7` 改为 `v0.4.8` | 推送 `main` 后在 Actions 页面生效 |
| `docs/DEVELOPMENT.md` | 把 `0.4.7 release scope` 更新为 `0.4.8 release scope (supersedes unpublished 0.4.7)`，补充 POSIX 进程树终止、代理信号处理、`env.HOME || homedir()` 与 Ubuntu CI 验证；发版校验命令示例中的 `0.4.7` / `v0.4.7` 改为 `0.4.8` / `v0.4.8` | 仓库维护文档，不进入 npm |
| `docs/marketplace-guide.md` | 把 `0.4.7` 批次更新为 `0.4.8`，记录 `v0.4.7` 被 Linux CI 阻止未发布、修复提交与 Ubuntu CI 通过结果，以及 `0.4.6` 已验证的 npm / GitHub Release 状态与 PR #28072 合并结果 | 仓库维护文档，不进入 npm |
| `.release/release-notes-v0.4.8.md` | 本地中英文 GitHub Release 说明（被 `.gitignore` 的 `.release/` 规则忽略，不入库）；未使用的 `.release/release-notes-v0.4.7.md` 已删除 | 创建 `v0.4.8` GitHub Release 时使用 |

`README.md`、`PLUGIN_GUIDE.md` 与 `locale/{zh,en}.json` 的精简重写已在提交 `f94bebd` 完成，随 `0.4.8` 原样进入 npm 包；`locale/{zh,en}.json` 的 `meta.detail` 仍为 `PLUGIN_GUIDE.md`。

### 单包 TypeScript 布局与打包清单（0.4.8）

- 删除 `plugin/` 子目录；仓库根目录成为唯一的 npm 包。根 `package.json` 的 `exports` 指向 `dist/index.js`、`dist/agent-entry.js`、`dist/client.js`，`files` 白名单为 `dist/**` 加根静态文件，`repository` 不再带 `directory` 字段。
- 全部编译产物输出到根 `dist/`：21 个顶层 Host 入口、`dist/lib/` 的 29 个模块与 `dist/lib/clients/locked-registry.json`、以及 `dist/client.js`（51 个 JS + 1 个 JSON）；根 `.gitignore` 以 `/dist/` 整目录忽略，`git ls-files -- dist/ plugin/` 输出为空。
- 原 `plugin/README.md` 迁为根 `PLUGIN_GUIDE.md`，`locale/*.json` 的 `meta.detail` 声明它，市场详情页读取该文件；原 `plugin/DEVELOPMENT.md` 迁为 `docs/DEVELOPMENT.md`；静态文件 `cordis.patch.yml`、`provider-catalog.json`、`screenshots.json`、`icon.svg`、`locale/*.json`、`assets/guide/*` 均位于仓库根目录。
- 工作流不再执行 `npm install --prefix plugin`：`npm ci` 会在根目录同时安装运行时依赖 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` 与工具链；`devDependencies` 的 `react`/`react-dom` 为 `19.3.1`、`@deepseek-ai/schemastery` 为 `^3.21.0`，与适配器可选 peers 对齐。发布工作流把 tarball 写到 `.release/npm/`，不写进 `dist/`。
- 打包清单：`npm pack . --dry-run --json --registry=https://registry.npmjs.org/` 报告 `version` 为 `0.4.8`、`entryCount` 为 67，含 `PLUGIN_GUIDE.md`、`README.md`、`locale/zh.json`、`locale/en.json`、`dist/index.js`、`dist/client.js`、`dist/lib/clients/locked-registry.json` 与指南媒体；67 个条目中 51 个为 JS。`npm run check:pack` 在隔离临时目录复核同一清单，对每个打包的 JS/MJS/CJS 执行 `node --check` 并验证相对导入闭合；清单不包含 `src/`、`tests/`、`docs/`、`plugin/`、`node_modules/`、lockfile 或构建暂存目录。

## 发现页卡片摘要核对结论（2026-12-31 复核）

- **历史 PR #26959**：`sirnple:update-provider-hub-card-042`（head `b5302c0fb43f379346c9fe7d4bb4399c19231c6f`）已于 `2026-12-26T22:50:55Z` 合并，仅覆盖 `0.4.2` 文案。
- **卡片更新 PR #28072（状态：`MERGED`，合并时间 `2026-12-30T16:25:17Z`）**：
  - URL：[awesome-dsh-plugin/awesome-dsh-plugin#28072](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28072)
  - 分支：`sirnple:update-provider-hub-card-045`
  - Head SHA：`af72ab5484c650a09067be3621824c28ecd9663d`
  - 改动范围：仅修改 `data/plugins/sirnple__dsh-provider-hub--plugin.yml` 的 `description.en` 与 `description.zh`，未改动生成 README 或其他条目。合并后卡片摘要更新为 `0.4.6` 时期的长文案；实际展示时间以上游目录重建为准。
- **卡片更新 PR #28468（状态：`OPEN`，可合并，PR check 通过）**：
  - URL：[awesome-dsh-plugin/awesome-dsh-plugin#28468](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28468)
  - 改动范围：将 `data/plugins/sirnple__dsh-provider-hub--plugin.yml` 的 `url` 更新为仓库根目录 `https://github.com/sirnple/dsh-provider-hub`，并把 `description.en` / `description.zh` 同步为精简后的中英文卡片摘要。
  - **0.4.9 核对结论**：`0.4.9` 属于组件精简与用量面板缺陷修复，不改变核心能力范围、默认值或卡片摘要，因此无需新提卡片 PR，继续等待 `#28468` 上游合并即可。该 PR 与 npm `0.4.9` 发布相互独立。

## 通过 OIDC 发布明确版本的步骤

两仓库均已在 npmjs.com 绑定 GitHub Actions Trusted Publishing（OIDC + Sigstore provenance），发布不再需要本地输入 OTP：

1. **先发适配器（仅在适配器有改动时）**：在 `sirnple/dsh-acp-adapter` 更新 `package.json`、`CHANGELOG.md` 并通过 `tsc` / `tsdown` / `verify-bundle.ts` / `vitest`，提交后打 annotated tag `v<version>` 并推送分支与标签，触发 `.github/workflows/publish-fork.yml`（预发布版本走 `--tag next`）；随后运行 `npm view @sirnple/dsh-acp-adapter@<version> version dist.integrity --registry=https://registry.npmjs.org/` 确认可解析。
2. **同步 Provider Hub 全部发布文档**：在创建标签前同步更新根 `package.json`、`locale/{zh,en}.json`（保持 `meta.detail: "PLUGIN_GUIDE.md"`）、`PLUGIN_GUIDE.md`、`README.md`、`docs/DEVELOPMENT.md` 与本文档，并确认根 `package.json` 中 `@sirnple/dsh-acp-adapter` 指向已发布的精确版本。
3. **验证回归与打包清单**：运行回归套件与 `npm pack . --dry-run --json --registry=https://registry.npmjs.org/`，核对 `version`、`files` 包含 `README.md`、`PLUGIN_GUIDE.md`、`locale/*.json`、`dist/` 下全部运行时 `.js`/`.json` 与指南动图/封面，且不包含 `docs/DEVELOPMENT.md`、`src/`、`tests/`、`scripts/`、`plugin/`、`node_modules/`、`package-lock.json`、`tsconfig.json` 或 `assets/icon-512.png`。
4. **提交、打 annotated tag 并推送触发 OIDC 发布**：先推 `main`，再推 `vX.Y.Z` 标签；`.github/workflows/publish.yml` 会读取根 `package.json`，校验标签版本一致并跑完基础检查后执行 `npm pack . --pack-destination .release/npm`，再对 `.release/npm/<tarball>` 执行发布（OIDC + provenance）。
5. **核对 npm 实际内容**：

   ```powershell
   npm view @sirnple/dsh-provider-hub version dist-tags gitHead time dist.integrity --json --registry=https://registry.npmjs.org/
   ```

   确认 `latest` 为目标版本且 `gitHead` 与 `vX.Y.Z` 标签解引用提交一致。
6. **创建 GitHub Release 与附件**：用同一标签对应的构建产物打包 `dsh-provider-hub.tgz`（在仓库根执行 `npm pack .` 后改名为无版本号的 `dsh-provider-hub.tgz`，匹配 `awesome-dsh-plugin` 条目中的 `releases/latest/download/dsh-provider-hub.tgz`），创建 GitHub Release 并附中英文说明。
7. **分别核对目录重建与发现页卡片 PR**：npm 发布、目录构建、GitHub Release 与 `awesome-dsh-plugin` PR 为独立步骤，按各自实际状态分别记录。

## 媒体选型与隐私

- **用 GIF，不用视频。** DSH 的详细介绍只把 Markdown 图片当作 PNG、JPEG、GIF、WebP、AVIF 或 SVG 提供，没有视频文件服务和播放器；MP4 放进 README 不会经该路由显示。
- **本插件的两种图都有明确用途。** README 里的 `main-agent.gif` 与 `usage-hover.gif` 演示核心交互；`screenshots.json` 指向 `main-agent.png` 与 `usage-hover.png`，避免第三方静态画廊把某一帧动画海报当作多张图或出现抽帧差异。
- **画面是重新绘制的示意图，不是真实界面截图。** `scripts/render-guide-media.py` 与 `scripts/render-main-agent-media.py` 不读取 profile、截图目录、凭据存储、用量账本或网络；它们仅用 Pillow 在本地画出通用面板、演示计数器和 `example.com` 保留域名。动图与海报内始终带有「界面示意」脱敏标注。
- 当前产物可用下列命令重新生成（需要带 Pillow 12+ 的 Python）：

  ```powershell
  python scripts/render-guide-media.py
  python scripts/render-main-agent-media.py
  ```

## 发布前核对表

- [x] `0.4.6` 已发布并核对：npm `latest` 为 `0.4.6`（`2026-12-29T23:57:25.377Z`），GitHub Release `v0.4.6` 已附 `dsh-provider-hub.tgz`（`2026-12-29T23:58:12Z`，`1,429,775` 字节），`v0.4.6` 标签指向 `e93e897`。
- [x] 发现页卡片更新 PR [#28072](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28072) 已 `MERGED`（`2026-12-30T16:25:17Z`，head `af72ab5`）；`0.4.7` 之后的卡片 `url` 与摘要同步为可选后续 PR，与本次 npm 发布独立。
- [x] `v0.4.7` 标签（`c787f50`）的 OIDC 发布工作流运行 `52825000092` 在 Ubuntu Linux 的 `npm test` 失败，发布任务被跳过，`0.4.7` 未发布到 npm 且没有 GitHub Release；按 `AGENTS.md` 保留 `v0.4.7` 不可移动，`0.4.8` 是目标 npm 与 GitHub Release 版本。
- [x] `e31f4fa` 与 `906a113` 修复全部 Linux CI 问题（POSIX 进程树终止、代理 spawn 前注册信号处理、`findExecutableOnHost` 使用 `env.HOME || homedir()`、跨平台测试）；Ubuntu Node 24 CI 运行 `52888137624` 在 `906a113` 上通过全部 46 套测试。
- [x] 根 `package.json` 版本为 `0.4.8`，`package-lock.json` 顶层与 `packages[""].version` 同步为 `0.4.8`；`engines.dsh` 为 `^0.4.0-rc.2`，唯一依赖为 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1`。
- [x] `README.md`、`PLUGIN_GUIDE.md`、`locale/{zh,en}.json`（`meta.detail: "PLUGIN_GUIDE.md"`）已在 `f94bebd` 完成精简重写；`docs/DEVELOPMENT.md` 的 `0.4.8 release scope (supersedes unpublished 0.4.7)` 与发版校验示例 `0.4.8` / `v0.4.8`、`docs/marketplace-guide.md` 与 `.release/release-notes-v0.4.8.md` 已更新。
- [x] `npm pack . --dry-run --json --registry=https://registry.npmjs.org/` 验证 `0.4.8` 文件清单为 67 个条目（51 个 JS），含 `PLUGIN_GUIDE.md`、`locale/zh.json`、`locale/en.json`、`dist/index.js`；`npm run build`、`typecheck`、`check:syntax`、`check:dicts`、`check:pack` 与 `npm test`（46/46）全部通过。
- [x] `0.4.8` 已发布并核对：npm `latest` 为 `0.4.8`（Sigstore provenance `logIndex=4660186139`），GitHub Release `v0.4.8` 已附 `dsh-provider-hub.tgz`（`1,361,781` 字节）。
- [x] 发现页卡片更新 PR [#28468](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28468) 已提交（`OPEN`），覆盖根目录 URL 与精简摘要，`0.4.9` 无需新增卡片 PR。
- [x] `0.4.9` 准备就绪：根 `package.json` 与 `package-lock.json` 版本同步为 `0.4.9`，`.github/workflows/publish.yml`、`README.md`、`PLUGIN_GUIDE.md`、`docs/DEVELOPMENT.md`、`docs/marketplace-guide.md` 与 `.release/release-notes-v0.4.9.md` 已更新。
- [ ] 提交并推送 `main` 与 annotated tag `v0.4.9`，确认 `.github/workflows/publish.yml` OIDC 发布成功且 `npm view @sirnple/dsh-provider-hub version dist-tags --json --registry=https://registry.npmjs.org/` 返回 `latest: 0.4.9`。
- [ ] 创建 `v0.4.9` GitHub Release（附与 npm `0.4.9` 一致的 `dsh-provider-hub.tgz`，说明使用 `.release/release-notes-v0.4.9.md`）。
