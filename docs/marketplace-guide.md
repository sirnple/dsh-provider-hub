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

## 0.4.6 文档同步发布批次

`v0.4.5` 标签（`e41b11c`）的 OIDC 工作流因 `scratch/check-client-dicts.cjs` 硬编码 Windows 路径在 Linux runner 失败，未发布到 npm；按标签不可移动规则，保留 `v0.4.5` 并以 **`0.4.6`** 修复该检查脚本为跨平台相对路径，同时同步包内文档与双语市场元数据，确保 npm 详情页与 `dsh-plugin-catalog` 读取到与实际代码一致的说明：

| 文件 | 0.4.6 修改 | 何时对外可见 |
|---|---|---|
| 根 `package.json` | `version` → `0.4.6`；保持 `engines.dsh: "^0.4.0-rc.2"` 与 `@sirnple/dsh-acp-adapter: "0.4.0-rc.2.1-sirnple.1"`；`exports` 指向 `dist/`，`files` 为 `dist/**` 加根静态文件（含 `PLUGIN_GUIDE.md`） | 推 `v0.4.6` 经 OIDC 发布后成为 npm 元数据 |
| `tests/checks/check-client-dicts.cjs` | 改用跨平台相对路径定位已构建的 `client.js`（现为 `dist/client.js`）消除 Linux CI 路径报错 | 推送 `main` 与 `v0.4.6` 后立即生效 |
| `locale/zh.json`、`locale/en.json` | `meta.description` 更新依赖为 `0.4.0-rc.2.1-sirnple.1` 与 DSH `^0.4.0-rc.2`，补齐今日 / 7 天 / 总计多窗口用量、缓存与按模型明细、Grok 权限模式选择及结构化原生审批卡片；新增 `meta.detail: "PLUGIN_GUIDE.md"` | `0.4.6` 发布到 npm 并经目录重建后生效 |
| `PLUGIN_GUIDE.md` | 由原 `plugin/README.md` 迁移到包根；更新多窗口用量、缓存与按模型明细、Grok 权限模式桥接、移除自定义 ACP 已删表单项说明、补充适配器 `0.4.0-rc.2.1-sirnple.1` 结构化审批卡片说明；相对资源路径 `assets/guide/*` 不再需要 `..` | `0.4.6` 发布到 npm 并经目录重建后成为市场详情页 |
| `README.md` | 顶部 DSH 徽章改为 `^0.4.0-rc.2`；同步多窗口用量、按模型明细、Grok 权限选择、孤立路由清理、自定义 ACP 表单与 16 套验收命令 | 推送 `main` 后在 GitHub 仓库立即可见 |
| `docs/DEVELOPMENT.md` | 由原 `plugin/DEVELOPMENT.md` 迁移到 `docs/`；补充 `0.4.6`（含 `0.4.4`）发布范围、`editorCtx` 与 `isExternalAgentProjectedProfile()`、`createGrokPermissionBridge`、异步探测与缓存/登录 TTL 上限、回归命令与 OIDC 发布说明，并改写为单包 `dist/` 布局 | 仓库维护文档，不进入 npm |
| `docs/marketplace-guide.md` | 记录已核对的 `0.4.4` / `0.4.0-rc.2.1-sirnple.1` OIDC 发布结果、`0.4.6` 文档同步批次、`awesome-dsh-plugin` PR #28072 状态与 OIDC 发布流程 | 仓库维护文档，不进入 npm |
| `.release/release-notes-v0.4.4.md`、`.release/release-notes-v0.4.6.md` | 本地 GitHub Release 中英文说明草稿（不入库、不进入 npm） | 创建 GitHub Release 时使用 |

### 单包 TypeScript 布局（版本保持 0.4.6）

- 删除 `plugin/` 子目录；仓库根目录成为唯一的 npm 包。根 `package.json` 的 `exports` 指向 `dist/index.js`、`dist/agent-entry.js`、`dist/client.js`，`files` 白名单为 `dist/**` 加根静态文件，`repository` 不再带 `directory` 字段。
- 全部编译产物输出到根 `dist/`：21 个顶层 Host 入口、`dist/lib/` 的 29 个模块与 `dist/lib/clients/locked-registry.json`、以及 `dist/client.js`（51 个 JS + 1 个 JSON）；根 `.gitignore` 以 `/dist/` 整目录忽略，`git ls-files -- dist/ plugin/` 输出为空。
- 原 `plugin/README.md` 迁为根 `PLUGIN_GUIDE.md`，`locale/*.json` 的 `meta.detail` 声明它，市场详情页读取该文件；原 `plugin/DEVELOPMENT.md` 迁为 `docs/DEVELOPMENT.md`；静态文件 `cordis.patch.yml`、`provider-catalog.json`、`screenshots.json`、`icon.svg`、`locale/*.json`、`assets/guide/*` 均位于仓库根目录。
- 工作流不再执行 `npm install --prefix plugin`：`npm ci` 会在根目录同时安装运行时依赖 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1` 与工具链；`devDependencies` 的 `react`/`react-dom` 为 `19.3.1`、`@deepseek-ai/schemastery` 为 `^3.21.0`，与适配器可选 peers 对齐。发布工作流把 tarball 写到 `.release/npm/`，不写进 `dist/`。
- 验收：`npm run check:pack` 打包 67 个条目（51 个 JS、`PLUGIN_GUIDE.md` 在列，无 `src/`、`tests/`、`docs/`、`plugin/`、`node_modules/`、lockfile 泄漏），`npm test` 46/46 通过。

## 发现页卡片摘要核对结论（2026-12-30）

- **历史 PR #26959**：`sirnple:update-provider-hub-card-042`（head `b5302c0fb43f379346c9fe7d4bb4399c19231c6f`）已于 `2026-12-26T22:50:55Z` 合并，仅覆盖 `0.4.2` 文案。
- **当前卡片更新 PR #28072（状态：`OPEN`，等待上游 CI 与维护者评审）**：
  - URL：[awesome-dsh-plugin/awesome-dsh-plugin#28072](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28072)
  - 分支：`sirnple:update-provider-hub-card-045`
  - Head SHA：`af72ab5484c650a09067be3621824c28ecd9663d`
  - 改动范围：仅修改 `data/plugins/sirnple__dsh-provider-hub--plugin.yml` 的 `description.en` 与 `description.zh`，未改动生成 README 或其他条目。
  - 状态边界：PR 合并且目录站点重建前，发现页卡片摘要仍显示 `0.4.2` 旧文案，不将其计为已上线。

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

- [x] 根 `package.json` 版本为 `0.4.6`，`engines.dsh` 为 `^0.4.0-rc.2`，唯一依赖为 `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1`（已在 npm `next` 验证可解析）。
- [x] `locale/zh.json`、`locale/en.json`（`meta.detail` 指向 `PLUGIN_GUIDE.md`）、`PLUGIN_GUIDE.md`、`README.md`、`docs/DEVELOPMENT.md` 与 `docs/marketplace-guide.md` 同步完成，移除已删除的自定义 ACP 表单项并补齐 `0.4.4`/`0.4.6` 能力。
- [x] `awesome-dsh-plugin` 卡片更新 PR [#28072](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28072) 已提交（仅改 YAML `description.en` / `description.zh`，当前状态 `OPEN`）。
- [ ] `npm pack . --dry-run --json --registry=https://registry.npmjs.org/` 验证 `0.4.6` 文件清单为 67 个条目（51 个 JS）无误且回归套件全部通过。
- [ ] 推送 `main` 与 annotated tag `v0.4.6`，确认 `.github/workflows/publish.yml` OIDC 发布成功且 `npm view` 返回 `latest: 0.4.6`。
- [ ] 创建 `v0.4.4` 与 `v0.4.6`（附 `dsh-provider-hub.tgz`）GitHub Release，以及 `sirnple/dsh-acp-adapter` 的 `v0.4.0-rc.2.1-sirnple.1` GitHub Release。
