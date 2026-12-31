# dsh-provider-hub · 提供商

装好 dsh-provider-hub 后，你可以在 DeepSeek Harness（DSH）里集中管理模型提供商与 Agent 提供商，看清每个账号的配额和用量，并直接使用 12 家官方 Agent 或自己的 ACP Agent。

## 核心体验

### 用量与配额看板

右侧会话面板的 **用量与余额** 按账号列出配额、余额与用量。顶部可切换 **今日 / 近 7 天 / 累计**；把鼠标移到账号行，左侧会展开配额窗口、重置时间、Token 与按模型明细。

![用量与配额看板：悬停账号行展开配额窗口与 Token 明细](assets/guide/usage-hover.gif)

### 官方 Agent 免反代直连

Antigravity、Grok Build、GitHub Copilot 等 12 家官方 Agent 可直接作为 DSH 主 Agent 使用。插件调用官方 CLI，登录态与凭据由官方 CLI 保管，不需要反向代理，也不提取明文令牌。

![在 DSH 主会话中使用官方 Agent](assets/guide/main-agent.gif)

### 官方客户端一键托管

全部 12 家官方 Agent 都提供托管客户端，可在设置页或账号弹窗里从官方渠道安装到独立目录。本机已有官方 CLI 时默认直接使用它，不覆盖原文件；升级、卸载托管客户端也不会删除账号登录态。Antigravity 托管的是 Google 官方 `agy` CLI 1.6.4，下载后校验 SHA-512。

### 多账号切换与自动压缩

同一提供商可保存多个账号，一键切换当前账号，下一次请求立即生效。

ChatGPT 订阅与 Agent 提供商在至少 2 个就绪账号时可开启负载均衡，让新会话按轮询顺序使用账号。模型请求在输出内容前遇到额度或凭据错误时，会自动换号重发，默认最多切换 2 次。

自动压缩按上下文百分比设置。DSH 原生模型提供商可继承全局比例（默认 80%），也可为单个提供商单独设置；Antigravity 与 Grok Build 默认沿用厂商阈值，打开覆盖开关后才使用你的百分比，其余 10 家外部 Agent 始终沿用厂商默认策略。

*两张动图均使用虚构账号与数字，实际界面以安装版本为准。*

## 三步上手

1. **添加模型提供商**：打开 **设置 → 提供商** 并点击 **＋ 添加提供商**，选择提供商，按提示填写 **API 密钥** 或完成 **ChatGPT 订阅** 登录；自建服务可选 **自定义模型 API**。
2. **添加 Agent**：在 **设置 → 提供商 → ＋ 添加提供商** 的 **智能体** 分组启用官方 Agent，按提示安装并登录；本机已有官方 CLI 时会直接使用。使用自定义 stdio ACP Agent 时，在 **自定义 Agent（ACP）** 页签填写启动命令即可。
3. **查看用量**：打开任意对话，在右侧会话面板找到 **用量与余额**，切换 **今日 / 近 7 天 / 累计**。鼠标移到账号行，即可查看配额、重置时间与 Token 明细。

## 支持的 Agent

### 官方 Agent（12 家）

- **Antigravity**（官方 CLI `agy`）
- **Grok Build**
- **GitHub Copilot**
- **CodeBuddy / WorkBuddy Code**
- **Kiro CLI**
- **Devin CLI**
- **Qoder CLI**
- **Auggie CLI**
- **Amp**
- **Factory Droid**
- **JetBrains Junie**
- **Muse Code**

### 自定义 Agent（ACP）

任意支持 stdio ACP 的 CLI 都可以接入。填写启动命令即可，显示名称与路由会自动生成；启动参数和静态环境变量可选，保存前可以先测试 ACP 握手。

Kiro CLI 的托管安装暂不支持 Windows，请直接使用本机已安装的 CLI。

按 MITNC-1.0（MIT + NO CLAUDE）许可，本插件永久不适配 Claude Code 或 Anthropic 相关 Agent，自定义 Agent 的名称、命令与参数也不得包含 `claude` 或 `anthropic`。

## 常见疑问

### 为什么安装后用量一直是 0？

插件只统计安装后经它处理的请求，不回填历史。发起一次真实请求或提示后，对应账号行就会开始累计；自定义 ACP Agent 的提示与 Token 目前暂不记入用量。

### 托管客户端会替换我本机的 CLI 吗？

不会。插件默认直接使用本机已安装的官方 CLI，不修改或删除原文件，需要独立版本时可点 **改用托管版**。托管客户端安装在 `~/.dsh/provider-agent-clients/`，安装、升级与卸载都不会改动本机 CLI 或账号登录态。

### 凭据和用量数据存在哪里？

所有数据只保存在本机，插件数据位于 `~/.dsh/`，API Key 与 ChatGPT 订阅令牌由 DSH 凭据存储保管。官方 Agent 的登录态归官方 CLI 所有，插件不读取或保存其明文令牌。

### 为什么有些 Agent 没有配额条？

只有 Antigravity 通过官方 CLI 的 `agy usage --json` 显示官方配额窗口。Grok Build 与其余 10 家外部官方 Agent 均无配额查询接口，面板会显示无配额接口提示（不展示配额条），但全部 12 家官方 Agent 的本机 Token、请求数与失败数均照常记录与显示。

### 为什么不包含 Claude、Codex 或 Cursor？

插件采用 MITNC-1.0（MIT + NO CLAUDE）许可，永久不适配 Claude Code 与 Anthropic 相关 Agent。Codex 对应的 ChatGPT 订阅由模型提供商直接支持。本插件没有单独的 Cursor 提供商。

### 自动压缩设置什么时候生效？

模型提供商的百分比保存后即时生效。Antigravity 与 Grok Build 的覆盖设置在新建会话或恢复出新进程时生效，运行中的会话保留启动时的阈值。

## 运行要求与更多文档

需要 DeepSeek Harness `^0.4.0-rc.2`。必需的 `@sirnple/dsh-acp-adapter` 会随安装自动装好并在启动时加载；安装或更新后请完整退出并重新打开 DSH。

- [开发文档](https://github.com/sirnple/dsh-provider-hub/blob/main/docs/DEVELOPMENT.md)：协议、架构、数据结构与测试说明。
- [GitHub Releases](https://github.com/sirnple/dsh-provider-hub/releases)：更新日志与安装包。
- [GitHub Issues](https://github.com/sirnple/dsh-provider-hub/issues)：问题反馈，提交前请隐藏密钥、邮箱与本地路径。
