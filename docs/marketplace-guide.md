# 插件市场说明文档的更新方式

本文是维护者文档，记录 2026-12-21 核对过的实际来源、更新步骤和当前待办。插件市场的展示分为几层，改了仓库 README 不会立刻改变所有入口。

## 三个展示位置

| 位置 | 内容来源 | 更新时间 |
|---|---|---|
| DSH 发现页的插件卡片 | `awesome-dsh-plugin` 索引中的条目；摘要、分类、图标来自该仓库的插件 YAML | 摘要改动需要在 `awesome-dsh-plugin` 提 PR，或由该目录维护者修改 |
| DSH 发现页 / dsh-market 的插件详细介绍 | 对 npm 版本读取该版本包内的 `README.md`；也支持 locale 的 `meta.detail`，我们当前没有声明，因此走 README | 先发布新的 npm 版本，再由目录构建读取；只推 GitHub 或只建 GitHub Release 不会替换 npm 版本的 README |
| 第三方商店的截图画廊 | 插件目录中的 `screenshots.json`，路径相对该文件自身；未声明时商店可从 README 抽取图片 | 把声明和图片推到仓库默认分支，下一次夜间构建读取 |

依据：

- 本机安装的 `@deepseek-ai/dsh-plugin-market` 与 `@deepseek-ai/dsh-plugin-detail` 说明：条目详细介绍按 locale `meta.detail` → npm 包 README → 仓库 README 的顺序读取；npm 版本从公共文件 CDN 读该版本的文件，图片允许 PNG、JPEG、GIF、WebP、AVIF、SVG，默认单图上限 5 MiB。提供的 Fetch 路由会随文档返回这些图片，Markdown 的 GIF 图片会正常显示为动画。
- [awesome-dsh-plugin 贡献指南](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)：插件条目在 `data/plugins/` 的 YAML 中，生成的两个 README 不手改；商店截图由插件自己的 `screenshots.json` 声明，1 到 8 张，相对路径不能离开插件目录，不需要向目录仓库提截图 PR。目录的夜间构建会刷新。
- [本插件当前条目](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/sirnple__dsh-provider-hub--plugin.yml)：文件名为 `sirnple__dsh-provider-hub--plugin.yml`，分类 `model`，url 指向本仓库 `plugin` 子目录，tarball 指向最新 GitHub Release 的 `dsh-provider-hub.tgz`。

## 本次在仓库里完成的修改

| 文件 | 修改 | 何时对外可见 |
|---|---|---|
| `plugin/README.md` | 面向用户说明模型提供商与 Agent 提供商、配额与用量、原生主 Agent、按提供商百分比压缩和安装步骤，并引用两张合成演示动图 | 本地安装包立即读取；市场详情等含此文件的 `0.4.0` npm 版本 |
| `plugin/DEVELOPMENT.md` | 保留原技术参考，包含协议、持久化、内部结构和测试；根 README 的对应链接已改指这里 | 仅仓库/开发使用，不打进 npm 包 |
| `plugin/locale/zh.json`、`plugin/locale/en.json` | 描述统一模型/Agent 提供商、会话侧栏用量、百分比压缩与自动挂载的 ACP 适配器依赖 | 本地立即读取；`0.4.0` 发布后用于 npm 市场描述 |
| `plugin/assets/guide/main-agent.gif` | 8 帧循环动图，演示在 DSH 主会话中使用 Antigravity (`agy`) 与 Grok Build 作为主 Agent、同会话切换模型与会话交接；920×580 | 包 README 顶部与主 Agent 步骤的相对图片路径；已加入 `package.json files` |
| `plugin/assets/guide/main-agent.png` | 主 Agent 演示的静态海报（同时展示 Antigravity 运行与模型菜单中的 `agy` / `Grok Build`）；920×580 | 作为第三方商店首位截图写入 `screenshots.json` |
| `plugin/assets/guide/usage-hover.gif` | 5 帧循环动图，演示「用量与余额」悬停卡片；920×580，224,637 字节 | 包 README 的相对图片路径；已包含在新的打包文件清单中 |
| `plugin/assets/guide/usage-hover.png` | 同一画面的静态海报，920×580，147,263 字节 | 作为第三方商店第二张截图；也方便不播放动图的环境预览 |
| `plugin/screenshots.json` | 声明 `["assets/guide/main-agent.png", "assets/guide/usage-hover.png"]` | 推到仓库默认分支后，下一次第三方目录构建读取 |
| `scripts/render-guide-media.py`、`scripts/render-main-agent-media.py` | 从零绘制动图和海报的可复现脚本 | 不进入 npm 包，不需要真实账号即可重新生成 |

当前发布批次为 **`0.4.0`**。它包含模型/Agent 提供商统一管理、按提供商百分比压缩、将 ACP 适配器改为必需 npm 依赖并由 Provider Hub 的 bundle patch 自动挂载，以及新的用户文档、合成动图、截图声明和双语摘要。此前 `v0.3.6` 的文档素材发布记录保留在历史版本中。

## 什么时候才会出现在市场

2026-12-26 核对到的状态：

- `npm view @sirnple/dsh-provider-hub version dist-tags --json`：npm 上最新版本为 `0.3.6`，`0.4.0` 尚未发布。本仓库 `plugin/package.json` 已准备为 `0.4.0`。
- `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.6` 是 Provider Hub 的必需 npm 依赖，但该 fork 版本尚未发布；当前本机通过指向 `dsh-acp-adapter` 仓库的本地 junction 验证挂载。发布 Provider Hub 前必须先发布并核对适配器，否则安装时无法解析依赖。
- `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json` 的条目摘要与版本来自目录索引和已发布 npm 元数据。在 `0.4.0` 发布并被目录收录之前，市场详情保持上一版是预期行为。

所以在 npm 发布和目录构建完成前，市场详情保持旧状是预期行为；GitHub 已推送和已建 Release 都不会自动替代 npm 版本的 README。

## 下一次明确发布时怎么做

1. **先发布适配器 fork。** 在本机发布 `@sirnple/dsh-acp-adapter@0.3.0-rc.5.2-sirnple.6` 并核对 `npm view` 可解析；发布前完成适配器仓库自己的构建、类型检查和测试。若使用独立 dist-tag，不要覆盖其他发布通道。
2. **合入文档与素材并发布 Provider Hub `0.4.0`。** 本批包含 README、GIF、市场截图、locale 与 `package.json files`。确认 `version` 为 `0.4.0`、依赖版本已能从 npm 获取；GitHub 标签、Release 附件与 npm 版本保持一致。
3. **验证打包文件清单。**

   ```powershell
   cd C:\Users\Administrator\repos\dsh-provider-hub
   npm pack ./plugin --dry-run --json --registry=https://registry.npmjs.org/
   ```

   检查输出中的 `version` 和 `files`：必须包含 `README.md`、`assets/guide/main-agent.gif`、`assets/guide/main-agent.png`、`assets/guide/usage-hover.gif`、`assets/guide/usage-hover.png`、`screenshots.json`、`locale/*.json` 以及运行时文件；`DEVELOPMENT.md` 与渲染脚本不在包内是预期结果。所有 GIF 和 PNG 都低于市场图片 5 MiB 上限，README 低于详情文档 1 MiB 上限。`@sirnple/dsh-acp-adapter` 由 npm `dependencies` 单独装入，不会出现在 Provider Hub tarball 的 `files` 中。
4. **发布 npm 版本。** GitHub Release 的预构建 tarball 和 npm 是两个分发渠道。市场详情读取 npm 上对应版本的包文件，所以必须把同一个版本发布到 npm。npm 账号启用了双因素认证，发布需要在维护者控制的终端完成 OTP 验证：

   ```powershell
   npm publish ./plugin --access public --registry=https://registry.npmjs.org/
   ```

   交互提示出现后由维护者在自己的终端输入当前一次性验证码。不要把验证码写入脚本、文档、提交或聊天记录。
5. **核对 npm 上的实际内容。**

   ```powershell
   npm view @sirnple/dsh-provider-hub dist-tags.latest version --registry=https://registry.npmjs.org/
   npm view @sirnple/dsh-provider-hub@<本次版本> readme --registry=https://registry.npmjs.org/
   ```

   第二条输出应包含新版的开场标题「dsh-provider-hub · 提供商」，以及模型提供商与 Agent 提供商的说明。npm CDN 可能有短时缓存，稍后重试。
6. **等待目录构建并核对。** 第三方索引从 npm 元数据收集版本；构建完成后检查：

   ```powershell
   $idx = Invoke-RestMethod 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json'
   ($idx.plugins | Where-Object name -eq '@sirnple/dsh-provider-hub') | ConvertTo-Json -Depth 8
   ```

   结果应出现新版本号与新的发布时间；DSH 的发现页有缓存，刷新索引或等缓存期后重新查看详情。若新版本仍不出现，先检查 npm 发布状态，不要只重打 GitHub tag。

## 更新发现页卡片摘要

卡片摘要不在本仓库的 `plugin/package.json` 里，也不读取 npm README 的第一段；它来自第三方的 `data/plugins/sirnple__dsh-provider-hub--plugin.yml`。需要维护者向 `awesome-dsh-plugin/awesome-dsh-plugin` 提一个只改该 YAML 的 PR（或请目录维护者更新）。不要运行生成器手改根 README，也不要把新键加到旧的 `data/screenshots.json`。

已向 `awesome-dsh-plugin/awesome-dsh-plugin` 提交 [PR #25023](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25023)，只修改下面这个 YAML 的 `description.en` 与 `description.zh`；其余字段保持原值。摘要对应插件当前真实功能，英文以英文句号结尾，中文以句号结尾，均为单行。如果以后需要再次更新，沿用以下格式，不要写入注释。

```yaml
url: https://github.com/sirnple/dsh-provider-hub/tree/main/plugin
name: sirnple/dsh-provider-hub#plugin
category: model
icon: https://raw.githubusercontent.com/sirnple/dsh-provider-hub/main/assets/icon-180.png
tarball: https://github.com/sirnple/dsh-provider-hub/releases/latest/download/dsh-provider-hub.tgz
description:
  en: 'Manage both Model Providers and Agent Providers in DeepSeek Harness: track per-account quotas, balances, and daily usage in the Session panel with automatic failover and percentage compaction thresholds, and connect non-proxyable official Agents (such as Antigravity agy and Grok Build) natively as main Agents via the required ACP adapter dependency and automatic bundle mounting, without reverse proxies.'
  zh: '统一管理模型提供商与 Agent 提供商：在会话侧栏悬停查看分账号配额余额与今日用量，支持多账号自动换号与按提供商百分比自动压缩；并将 ACP 适配器声明为必需 npm 依赖、由 bundle patch 自动挂载，让不允许反代的官方 Agent（如 Antigravity agy、Grok Build）无需反代即可接入 DSH 主会话。'
```

如果只想先改卡片摘要而不改其它字段，保留原 YAML 的 `icon`、`tarball` 等行，只替换两个 `description` 值也可以。截图无需提交到该仓库，因为本仓库已有 `plugin/screenshots.json`。

## 媒体选型与隐私

- **用 GIF，不用视频。** DSH 的详细介绍只把 Markdown 图片当作 PNG、JPEG、GIF、WebP、AVIF 或 SVG 提供，没有视频文件服务和播放器；MP4 放进 README 不会经该路由显示。GIF 会被浏览器作为图片播放，因此既能放详情正文，也能作为静态画廊海报的补充。
- **本插件的两种图都有明确用途。** README 里的 `main-agent.gif` 与 `usage-hover.gif` 演示核心交互；`screenshots.json` 指向 `main-agent.png` 与 `usage-hover.png`，避免第三方静态画廊把某一帧动画海报当作多张图或出现抽帧差异。
- **画面是重新绘制的示意图，不是真实界面截图。** `scripts/render-guide-media.py` 与 `scripts/render-main-agent-media.py` 不读取 profile、截图目录、凭据存储、用量账本或网络；它们仅用 Pillow 在本地画出通用面板、演示计数器和 `example.com` 保留域名。动图与海报内始终带有「界面示意」脱敏标注。
- **不把真实数据交给模糊/马赛克处理。** 如果未来要加入真实截图，先隐藏或换成虚构的邮箱、账号标签、余额、Token 数、请求数、金额、重置时间、本地路径、仓库名和会话内容；仅模糊文本仍可能被恢复。能重画就用合成数据，本次素材属于重画。
- **文案也不嵌真实身份。** 文档没有写维护者或用户邮箱、真实密钥引用、浏览器地址、本机绝对路径、实际余额或用量。
- 当前产物可用下列命令重新生成；需要带 Pillow 12+ 的 Python：

  ```powershell
  python scripts/render-guide-media.py
  python scripts/render-main-agent-media.py
  ```

  脚本输出两行字节数并覆盖 `plugin/assets/guide/` 下同名文件。README 的图片路径相对于 README，位于已声明的 `files` 白名单内。若改动素材文件名，同时更新 README、`screenshots.json` 和 `package.json files`。

## 发布前核对表

- [ ] `plugin/README.md` 先描述使用场景与问题，再给使用步骤；普通用户不需要读源码或协议。
- [ ] 动图/海报是合成画面，没有真实账号、邮箱、余额、Token、密钥或本地路径。
- [ ] `plugin/screenshots.json` 只有插件目录内的相对路径，PNG 已存在。
- [ ] `npm pack --dry-run --json ./plugin` 的清单包含新版 README、GIF、PNG、locale 和运行时文件，版本号只由下一次明确发布决定。
- [ ] npm 发布完成并核对到新版 README 后，再检查目录索引和发现页；仅建 GitHub Release 不足以更新详情。
- [ ] 第三方卡片摘要通过 YAML PR 更新，不手改生成 README，不向旧 `data/screenshots.json` 添加键。
