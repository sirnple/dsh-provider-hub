<div align="center">
  <img src="assets/icon-180.png" width="96" alt="dsh-provider-hub">
</div>

<h1 align="center">dsh-provider-hub</h1>

<p align="center">
  在 DeepSeek Harness 中集中管理模型提供商与 Agent 提供商。<br>
  Manage model and Agent providers in one place for DeepSeek Harness.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@sirnple/dsh-provider-hub"><img alt="npm" src="https://img.shields.io/npm/v/@sirnple/dsh-provider-hub?label=npm"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/License-MITNC--1.0-red.svg"></a>
  <img alt="dsh" src="https://img.shields.io/badge/dsh-%5E0.4.0--rc.2-4a4a4a">
</p>

<p align="center">
  <img src="assets/guide/usage-hover.gif" width="46%" alt="悬停账号查看用量与配额明细">
  &nbsp;
  <img src="assets/guide/main-agent.gif" width="46%" alt="在 DSH 中直接使用官方 Agent">
</p>

---

## 核心亮点

### 全账号用量与配额

在右侧会话面板查看每个账号的配额、余额与重置时间。用量可在 **今日 / 近 7 天 / 累计** 之间切换，悬停账号行即可展开 Token、缓存与按模型明细。

### 官方 Agent 免反代直连

内置 12 家官方 Agent，由官方 CLI 以原生 ACP 协议直连 DSH 主会话，无需反向代理，不提取明文令牌。也支持按启动命令接入自己的 stdio ACP 自定义 Agent。

### 客户端一键托管

12 家官方 Agent 都提供托管客户端，可从官方渠道安装到独立目录，升级或卸载不影响登录态。本机已有官方 CLI 时默认直接使用，不覆盖原安装。

### 多账号调度与自动压缩

ChatGPT 订阅与 Agent 提供商可按新会话轮换账号，模型请求在输出内容前遇到额度或凭据错误时会自动换号重发。DSH 原生模型提供商可设全局与单个提供商的压缩百分比，Antigravity 与 Grok Build 可选择覆盖厂商默认阈值。

## 支持的提供商

| 类别 | 覆盖范围 | 接入方式 |
|---|---|---|
| 模型提供商 | 内置目录中的 API Key 服务（DeepSeek、OpenAI、OpenRouter、OpenCode Go 等）、OpenAI 或 Anthropic 兼容端点、ChatGPT 订阅 | 在 **设置 → 提供商** 添加 |
| 官方 Agent（12 家） | Antigravity（`agy`）、Grok Build、GitHub Copilot、CodeBuddy / WorkBuddy Code、Kiro CLI、Devin CLI、Qoder CLI、Auggie CLI、Amp、Factory Droid、JetBrains Junie、Muse Code | 官方 CLI 以 ACP 直连 DSH 主会话，可在设置页托管安装 |
| 自定义 Agent（ACP） | 任意支持 stdio ACP 的 CLI | 填写启动命令即可接入，启动参数与环境变量可选 |

按 MITNC-1.0（MIT + NO CLAUDE）许可，本插件永久不适配 Claude Code 或 Anthropic 相关 Agent。Kiro CLI 的托管安装不支持 Windows，请直接使用本机已安装的 CLI。

## 使用边界

- API Key 模型路由始终使用当前账号，不参与新会话轮询。ChatGPT 订阅与 Agent 提供商在至少 2 个就绪账号时可开启负载均衡。
- 自动换号只处理模型请求在输出任何内容之前遇到的额度或凭据错误，默认单次请求最多切换 2 次。
- 仅 Antigravity 通过 `agy usage --json` 显示官方配额窗口。Grok Build 与其余 10 家外部官方 Agent 均无配额查询接口，面板显示无配额接口提示（不展示配额条）；全部 12 家官方 Agent 的本机 Token、请求与失败数均照常记录与显示。
- 自定义 ACP Agent 的提示与 Token 暂不记入本机用量，其启动命令由你提供并执行。
- 自动压缩百分比覆盖只对 Antigravity 与 Grok Build 开放，其余 10 家外部 Agent 沿用各自厂商的默认策略。

## 安装

在 DSH 插件市场搜索 `@sirnple/dsh-provider-hub`，进入详情页安装。也可以使用命令行：

```sh
# 从 npm 安装
dsh plugin --profile desktop add @sirnple/dsh-provider-hub

# 或从 GitHub Release 安装预构建的 .tgz
dsh plugin --profile desktop add https://github.com/sirnple/dsh-provider-hub/releases/latest/download/dsh-provider-hub.tgz
```

安装或更新后，请完整退出并重新打开 DSH。

必需的 `@sirnple/dsh-acp-adapter` 会随安装自动装好，并在 DSH 启动时加载。

## 开发与贡献

```sh
npm ci && npm run build   # 首次构建，生成 dist/
npm test                  # 运行全部回归测试
npm run check:pack        # 检查 npm 打包内容与导出完整性
```

`src/` 是唯一源码目录，`dist/` 由 `npm run build` 生成并被 `.gitignore` 忽略，克隆仓库后请先构建再运行测试。其余约定见 [开发文档](docs/DEVELOPMENT.md)。

```
src/       Host 插件与浏览器界面的 TypeScript / TSX 源码
dist/      构建产物，不提交到 Git
assets/    图标与演示动图
docs/      开发、设计与协议文档
scripts/   构建、校验与测试运行脚本
tests/     单元、DOM 与静态检查测试
locale/    插件市场的标题与简介
```

## 更多文档与许可

- [使用指南](PLUGIN_GUIDE.md)：面向 DSH 用户的功能说明、上手步骤与常见疑问。
- [开发文档](docs/DEVELOPMENT.md)：架构、协议、数据结构和测试说明。
- [Agent 提供商设计](docs/agent-provider-design.md)：官方 Agent 接入方案与边界。
- [MITNC-1.0 许可证](LICENSE)：MIT + NO CLAUDE，永久排除 Claude 与 Anthropic。
