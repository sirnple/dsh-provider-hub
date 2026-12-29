# 12 家 Agent 提供商登录实机验证手册

- **用途**：供 `desktop-qa` 在真实桌面浏览器与真实官方 12 家 Agent CLI 上逐项验收登录体验；第三部分表格在实机操作后填写。
- **代码口径（2026-12-29 快照）**：`plugin/external-agents.js`、`plugin/google-agent.js`、`plugin/grok-agent.js`、`plugin/browser-open.js`、`plugin/client.js`、`plugin/provider-catalog.json`。若实机界面与本文文案不一致，先按「1.1 生效确认」排除旧前端 bundle，再把差异记入第三部分。
- **平台与路径约定**：
  - `$DSH_HOME` 未设置时为 `%USERPROFILE%\.dsh`（macOS / Linux 为 `~/.dsh`）。
  - `<H>` 表示隔离账号目录。外部 10 家新账号默认为 `$DSH_HOME\provider-agent-auth\<providerId>\<accountId>`；Grok 新账号为 `$DSH_HOME\provider-agent-auth\grok-login-<时间戳>`；Antigravity 为 `%USERPROFILE%\.dsh-provider-google-accounts\google-<时间戳>`（不在 `$DSH_HOME` 下）。
  - 下文路径以 Windows 展示；macOS / Linux 把 `\` 改为 `/`，环境变量赋值按 PowerShell / shell 各自语法处理。插件会自动向登录子进程注入隔离环境变量，QA 只在 Junie 手动执行终端命令时需自行使用弹窗给出的命令。
- **测试账号**：全部使用专用 QA 账号，不登录真实主账号；不记录、不截图任何密码、一次性验证码、设备码或令牌；如需截图，先遮挡这些字段。

---

## 一、通用验收标准与验前准备

### 1.1 验前环境与插件生效确认

在仓库根目录执行并记录结果：

```powershell
$repo = 'C:\Users\Administrator\repos\dsh-provider-hub'
git -C $repo rev-parse --short HEAD
git -C $repo status --short
(Get-Content (Join-Path $repo 'plugin\package.json') -Raw | ConvertFrom-Json).version
$dsh = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
$dsh
"DSH_PROVIDER_HUB_NO_BROWSER=$env:DSH_PROVIDER_HUB_NO_BROWSER"
```

- **进程环境**：确认运行 DSH 的终端/桌面进程没有设置 `DSH_PROVIDER_HUB_NO_BROWSER=1`。该变量为自动化测试抑制 `browser-open.js` 打开系统默认浏览器的开关；若为 1，Host 自动弹页检查无效，需重启 DSH 后再验。
- **Host 生效**：`external-agents.js`、`google-agent.js`、`grok-agent.js`、`browser-open.js` 属于 Host 模块；改动后只刷新页面不会重新加载它们，必须重启 DSH 或触发 DSH 的插件重载。
- **前端生效**：`client.js` 属于 Web 客户端 bundle。只有同一仓库的 `pnpm run dev:web` 构建 watcher 正在运行、且当前页面已重新加载时，才会无刷新更新；否则按团队当前启动方式重建 Web 资源，重启 DSH 后在现有 URL 执行 `Ctrl+Shift+R` 强刷。无法确认时按「重启 + 强刷」执行一次并记录。
- **页面结构探针**：打开 **设置 → 提供商**，页面标题为「提供商」，顶部类型切换为「全部 / 模型 / 智能体」。点击「智能体」，至少应看到 `Grok Build`、`Antigravity` 两行；已启用的外部提供商会出现在同一列表。
- **前端结构探针（确认不是旧 bundle）**：
  - 外部 Agent 的账号弹窗顶部有 `AgentClientPanel`；客户端面板及其下方的提示/负载均衡行之后是右对齐操作栏：次级按钮 `自定义路径`（已配置路径时显示 `修改路径`）与主按钮 `添加账号`，随后是账号列表（空列表显示 `暂无账号`）与底部 `移除提供商`。点击 `自定义路径`/`修改路径` 才在操作栏下方展开 `自定义命令路径` 输入框（placeholder 为 `自定义命令路径（留空恢复自动检测）`）及 `保存`、`取消`；再次点击操作栏的 `自定义路径`/`修改路径` 会收起并还原。弹窗不再常驻路径输入框、独立保存按钮或账号备注输入框。若界面仍常驻路径/备注输入框或要求输入 `账号 ID` / `添加隔离账号` / `GROK_HOME` 等旧控件，说明前端 bundle 过期，停止记录并更新前端。
  - 登录弹窗标题为 `登录 <提供商名称>`，等待态有 `取消`，失败/重复态有 `重试`/`关闭`；多登录方式提供商（当前为 CodeBuddy）在选定方式后标题变为 `登录 <提供商名称> · <所选方式>`（如 `登录 CodeBuddy / WorkBuddy Code · Google / GitHub（国际站）`）。
  - Grok 的 `管理账号` 打开 `Grok Build 账号` 弹窗，顶部有客户端面板与 `添加账号`；点击后出现 `登录 Grok Build`。Antigravity 的 `管理账号` 打开 `Antigravity 账号` 弹窗，顶部有客户端面板与右对齐 `添加账号`，无账号时显示 `暂无账号`；弹窗不再有常驻 `账号备注（可选）` 输入框，点击 `添加账号` 直接出现 `登录 Antigravity`，添加后可点账号行 `重命名` 设置备注。
  - 仅检测到 `npx`（`loginViaNpx === true`）时，外部 Agent 账号弹窗在客户端面板下方显示一行提示：`当前仅检测到 npx，建议先点上方「安装」获取托管版以获得更稳定的登录体验。`。Amp 在 `loginSharesCli === false` 且缺少系统 `amp` 时显示独立 CLI 前置引导提示（文案与报错见 2.9）。
  - 通过 `＋ 添加提供商` 选择 `Antigravity` 或 `Grok Build` 时，`AddProviderDialog` 显示统一的紧凑卡片：`AgentClientPanel` 紧凑样式、启用/账号数状态说明与 `管理账号` 按钮；点击 `管理账号` 会关闭添加弹窗并直接打开对应账号弹窗。
- **Host 接口探针**（在 DSH 页面 DevTools Console 执行，同源）：

```js
fetch('/api/provider-external-agents').then(r => r.json()).then(b =>
  console.table(b.providers.map(p => ({
    id: p.id,
    strategy: p.loginStrategy,
    autoOpen: p.loginAutoOpensBrowser,
    methods: p.loginMethods?.length ?? 0,
    loginCli: p.loginCliPresent,
    accounts: p.accounts?.length ?? 0,
    loginSharesCli: p.loginSharesCli,
    loginViaNpx: p.loginViaNpx,
  }))))
```

预期 10 行：`codebuddy` 为 `acp-auth`、`autoOpen: true`、`methods: 4`；`github-copilot` 为 `cli-device`、`autoOpen: false`；`kiro` / `devin` / `qoder` / `auggie` / `amp` 为 `cli-browser`、`autoOpen: true`；`factory-droid` 为 `cli-device`、`autoOpen: true`；`junie` 为 `cli-interactive`、`autoOpen: false`；`muse-code` 为 `cli-device`、`autoOpen: false`。其中 `amp` 的 `loginSharesCli` 为 `false`；仅检测到 npx 登录入口时 `loginViaNpx` 为 `true`。若缺少 `loginStrategy` 等字段，说明 Host 未加载新代码。

- **客户端来源标签（当前 `client.js`）**：账号弹窗顶部客户端区显示 `托管 v<版本>`、`本机 v<版本>`、`自定义路径`、`npx` 或 `未安装`。未安装时按钮为 `安装 v<锁定版本>`（`安装`）；本机 CLI 已被静默接管且未安装托管版时按钮为 `改用托管版 v<锁定版本>` 或 `改用托管版`；安装/接管成功提示分别为 `已开始安装` / `已安装` 与 `已开始安装托管版` / `已切换为托管版`。若界面是更旧的 `已接管本机安装…` / `安装客户端（…）` / `改用独立托管版…` 文案，先更新 bundle 再验收。

### 1.2 默认浏览器登录与重复账号提醒检查

`plugin/browser-open.js` 始终使用系统默认浏览器打开官方 HTTPS 登录页：Windows 使用绝对路径 `%SystemRoot%\System32\rundll32.exe url.dll,FileProtocolHandler <url>`，macOS 使用 `open <url>`，Linux 使用 `xdg-open <url>`。自动化测试通过设置 `DSH_PROVIDER_HUB_NO_BROWSER=1` 抑制弹窗（`openSystemBrowser()` 返回 false）；真实登录验证不要设置该变量。插件不再强制使用 `--inprivate` / `--incognito` / `-private-window`，也不注入 `$BROWSER` preload 或 `.browser-shim\rundll32.exe`。

**新增账号的重复检测与提醒**：新增账号在官方登录完成后，插件按识别到的账号公开身份与已添加账号比对。发现重复时自动拒绝重复入库，删除本次临时隔离目录（ChatGPT / Gemini OAuth 清理新槽位凭据），返回 `code: 'ACCOUNT_ALREADY_EXISTS'`（`duplicate: true`）；登录弹窗保持打开并显示以下提醒（`<身份>` 为已存在账号的显示标签或公开身份）：

> 账号「<身份>」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。

弹窗在重复态提供「重试」与「关闭」：`重试` 重新发起登录流程，`关闭` 关闭弹窗且不修改账号列表。检测发生在官方登录完成并解析到公开身份之后，因此重复账号仍会先在浏览器完成本次官方授权，再由插件拒绝入库；该检测仅针对新增账号，已有账号的 `重新登录` 不按新增重复入库处理。

- **参与比对的公开身份**：
  - Antigravity：`agy login --status` 返回的邮箱（忽略大小写）；与已有隔离账号或同步账号的邮箱相同即判定重复。
  - Grok Build：`auth.json` 的 `email` / `userId` / `name`；按 `email` → `userId` → `name` 生成身份键并忽略大小写。
  - CodeBuddy / WorkBuddy Code：ACP `userinfo`（`codebuddy.ai/userinfo` 或 `userInfo`）或 `.info` 中的公开标识（`userId`/`user_id`/`uid`/`sub`、`email`、`login`/`username`/`userName` 等；昵称/企业名可作为显示标签）。
  - GitHub Copilot：`config.json` 的 `last_logged_in_user.login` / `logged_in_users[0].login`（按小写 `login` 比对）。
  - 其他外部 CLI：鉴权 JSON 标记中的公开字段（`userId`/`user_id`/`uid`/`sub`、`email`、`login`/`username`/`userName` 等）；不读取、不记录令牌或密钥，也不以令牌作为身份键。
  - ChatGPT / Gemini OAuth：`userId` 或规范化 `email`；重复时清理新槽位凭据，不影响已存在账号。无法提取任何可用公开身份字段的凭据不会建立重复键，按「未触发重复提醒」记录并写明字段缺失。
- **检查步骤**：
  1. **记录默认浏览器与探针环境**：确认运行 DSH 的进程未设置 `DSH_PROVIDER_HUB_NO_BROWSER=1`，记录系统默认浏览器与测试账号；该环境变量仅用于自动化测试抑制弹窗（并让 Antigravity 走 `agy login --no-browser`），设置后无法实测自动打开默认浏览器。
  2. **添加第一个账号**：在 `管理账号` → 账号弹窗点击 `添加账号`，在系统默认浏览器完成第一个专用测试账号的官方登录。账号弹窗不再有常驻备注框：CodeBuddy 在点击 `添加账号` 后的方式选择页填写可选 `账号备注（可选）`；其余单方式提供商与 Antigravity 可在登录成功后通过账号行 `重命名` 设置备注。确认登录弹窗自动关闭、新账号行出现且账号数 +1；本次账号的隔离目录保留并包含官方凭据。
  3. **切号添加第二个不同账号**：在系统默认浏览器中把官方站点切换到第二个不同的测试账号（或退出第一个账号后用第二个账号登录；使用系统默认浏览器即可，不要求清除普通 Profile 的 Cookie）。回到 DSH 再点击 `添加账号`，完成第二个账号官方登录。确认账号数再 +1、两条账号行可区分、两个账号分别使用自己的隔离目录且互不覆盖；若浏览器仍沿用第一个账号，应按下一步的重复提醒被拦截，不能计作第二个账号成功。
  4. **故意重复登录已添加账号**：记录当前账号数与账号行；再次点击 `添加账号`，在系统默认浏览器中用已添加过的账号完成官方授权（Grok Build 输入设备码、Antigravity 完成 Google 同意、其他提供商按其官方流程操作）。确认：
     - 登录弹窗**不自动关闭**，显示 `账号「<身份>」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`，并提供「重试」与「关闭」按钮；
     - 接口响应包含 `code: 'ACCOUNT_ALREADY_EXISTS'` 与 `duplicate: true`（可在 DevTools Network 查看 `login-flow-status` / `login-status` 等响应；记录时仅写状态码与错误码，不记录令牌）；
     - 账号数、账号行数与已有账号状态均不变，没有重复账号条目；
     - 本次临时账号目录已删除（Grok Build 的 `grok-login-*`、Antigravity 的 `google-*`、外部 Agent 的本次 `<H>`）；ChatGPT / Gemini OAuth 新槽位凭据已清理。清理后若该提供商对应的父容器目录完全为空会自动移除（Grok Build 的 `provider-agent-auth`、外部 10 家的 `provider-agent-auth/<provider>`、Antigravity 的 `.dsh-provider-google-accounts`）；非空时保留，记录其中其他账号目录或文件，确认不属于本次残留。
  5. **验证「重试」与「关闭」**：出现重复提醒后，先在系统默认浏览器切换到第三个未添加账号（或退出当前账号），点击 `重试`；弹窗应重新进入登录流程（地址、设备码或命令按新流程刷新），完成授权后新账号入库且账号数 +1。再触发一次重复提醒并点击 `关闭`；弹窗关闭，账号列表不变，无新增临时目录或新槽位凭据。CodeBuddy 在重复态点 `重试` 会沿用当前登录方式，不重新弹出方式选择。
  6. **记录证据**：保存重复提醒截图（遮挡账号敏感信息、设备码与令牌）、重复前后账号数、`provider-agent-auth` / `.dsh-provider-google-accounts` 目录清单（空父目录自动移除后的状态）与 OAuth 账号列表；使用 1.4 的 PowerShell 片段对比前后。

### 1.3 UI 零裁切检查项

每家至少检查「账号弹窗」和「登录弹窗」（CodeBuddy 还包含登录方式选择态）两处：

- **视口矩阵**：`1440×900`、`1280×720`、`1024×640` 各看一次；另在 125% 与 150% 系统缩放下看 `1280×720`。记录实际窗口尺寸与缩放。
- **弹窗底部留白**：`.pa-dialog` 须完整位于视口内（最大高度预留视口边距），内容可滚动；滚到底时最后一行按钮完整可见。`.pa-dialogBody` 为最后内容时应有约 24px 的下内边距（可在 DevTools 查看 computed `padding-bottom: 24px`），不得被裁成半行或紧贴底边。
- **按钮不裁切**：`取消`、`关闭`、`重试`、`复制设备码`、`复制命令`、`未弹出？重新打开`、`自定义路径`/`修改路径`、展开后的 `保存`/`取消`、`添加账号`、`添加并启用` 以及账号行的 `设为当前`、`重新登录`/`登录`、`重命名`、`测试连接`/`测试`、`移除` 均完整可见且可点击；多按钮时允许换行，不允许水平溢出或被弹窗边缘截断。
- **长邮箱与多按钮换行**：用 CodeBuddy 方式选择页最长 80 字符的 `账号备注（可选）`、账号行 `重命名` 后的长标签或真实长邮箱（如 `firstname.lastname+longtag@example.com`）验证：长标题/账号名/邮箱/CLI 路径在容器内换行（`overflow-wrap: anywhere`），不覆盖右侧按钮；设备码、`pah-loginCmd` 命令块和错误文本自动换行；`pah-loginFooter` 中备用链接与 `取消` 同时存在时换行但不重叠。
- **记录**：每家在第三部分填 `UI 零裁切=通过/不通过`，不通过时附截图与出问题的视口、缩放、具体元素。

### 1.4 取消零占位账号检查项

**判定标准**：点击 `取消`（或登录弹窗右上角 `X`、按 `Esc`、点击遮罩）后 2 秒内，登录弹窗关闭；账号列表数量与启动登录前完全一致；没有出现名称为空、`账号 N`、`未登录` 的新占位行；本次新账号的临时目录被删除；清理后若对应父容器目录完全为空也会自动移除，非空时保留。已有的 `本机登录`/历史账号必须保留。

- **外部 10 家**：新账号取消走 `login-flow-cancel`，后端终止登录进程（Windows 对子进程树执行 `taskkill /pid … /t /f`）并删除本次临时目录（如 `provider-agent-auth/<providerId>/<accountId>`）；失败、300 秒超时和重复账号拒绝同样进入清理。临时账号目录移除后，若其父容器 `provider-agent-auth/<providerId>` 为空会自动删除（非空保留）。对已有账号点 `重新登录`/`登录` 后再取消时，只保留原账号与目录，不新增账号。
- **Grok Build**：`login-cancel` 终止子进程并删除本次 `grok-login-*` 临时目录；若 CLI 非零退出且未生成 `auth.json`，`login-status` 返回错误并删除临时目录；账号列表不变。取消、失败或重复账号清理临时目录后，若父容器 `provider-agent-auth` 为空会自动移除（非空保留）。成功提交后的账号再点 `移除` 只从列表删除条目，不删除其登录目录。
- **Antigravity**：`login-cancel` 终止登录子进程并删除 `%USERPROFILE%\.dsh-provider-google-accounts\google-*` 临时目录；`login-status` 返回 `idle`，账号列表不变。启动阶段立即失败、CLI 非零退出或重复邮箱拒绝时同样删除本次临时目录；若 `%USERPROFILE%\.dsh-provider-google-accounts` 已为空会自动移除（非空保留）。
- **Junie**：`cli-interactive` 在弹窗等待期间不创建子进程，只轮询标记文件；取消会删除临时 `<H>`，若父目录 `$DSH_HOME\provider-agent-auth\junie` 为空会自动移除（非空保留）。如果另开的终端里 Junie 仍在运行，QA 应同时关闭该终端进程，再确认目录未重新生成。若未配置自定义路径且本机与托管均不可用（解析为 `launch.source === 'missing'`），点击 `添加账号` 会立即失败，不会进入等待态（见 2.11）。
- **`npx` 引导提示（仅界面建议，不改变清理判定）**：仅检测到 `npx`（`loginViaNpx === true`）时，外部 Agent 账号弹窗在客户端面板下方显示一行 `当前仅检测到 npx，建议先点上方「安装」获取托管版以获得更稳定的登录体验。`；该提示建议安装托管版，不改变上述取消、失败、重复清理后的零占位与空父目录移除判定。

可用以下 PowerShell 片段留存前后证据（`<id>` 替换为实际提供商 ID）：

```powershell
$dsh = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
# 外部 10 家：账号数
$extPath = Join-Path $dsh 'provider-external-agents.json'
if (Test-Path $extPath) {
  $ext = Get-Content $extPath -Raw | ConvertFrom-Json
  $ext.providers.PSObject.Properties | ForEach-Object { '{0}: {1}' -f $_.Name, @($_.Value.accounts).Count }
}
# 外部隔离目录（取消前后各列一次，比较差异）
Get-ChildItem (Join-Path $dsh 'provider-agent-auth') -Directory -ErrorAction SilentlyContinue | Select-Object FullName
# Antigravity
$googlePath = Join-Path $dsh 'provider-google-accounts.json'
if (Test-Path $googlePath) { 'google accounts: ' + @((Get-Content $googlePath -Raw | ConvertFrom-Json).accounts).Count }
Get-ChildItem (Join-Path $HOME '.dsh-provider-google-accounts') -Directory -ErrorAction SilentlyContinue | Select-Object FullName
# Grok Build
$grokPath = Join-Path $dsh 'provider-agent-accounts.json'
if (Test-Path $grokPath) { 'grok accounts: ' + @((Get-Content $grokPath -Raw | ConvertFrom-Json).accounts).Count }
Get-ChildItem (Join-Path $dsh 'provider-agent-auth') -Directory -Filter 'grok-login-*' -ErrorAction SilentlyContinue | Select-Object FullName
```

### 1.5 已登录态识别准确性检查项

- **外部 10 家**：每个账号行有绿色 `已登录` 或灰色 `未登录` 标签（由 `authPresent` 决定）；活动账号同时有绿色 `当前`，活动账号行显示路由 `acp-<providerId>`。主列表行的绿色 `已启用` 只表示「检测到 CLI 或至少一个账号已登录」，不是单个账号的登录徽标。
- **Grok Build**：主列表行在 `accounts.some(a => a.authFilePresent)` 时显示绿色 `已启用` 与 `N 个账号`。账号弹窗内不显示绿色 `已登录` 字样：某行**不出现**红色 `未检测到 auth.json` 即表示检测到非空登录文件；缺失或为空时显示红色 `未检测到 auth.json`。`authFilePresent` 统一使用 `statSync(join(home, 'auth.json'), { throwIfNoEntry: false })?.size > 0`（账号行、主列表行与负载均衡口径一致）；0 字节 `auth.json` 视为未就绪，不计入已启用或负载均衡。
- **Antigravity**：账号行在 `a.ready !== true` 时显示灰色 `未登录`；已登录行不显示该标签，并展示备注（若有）与邮箱；活动账号有绿色 `当前`。主列表行在任一账号 `ready` 时显示绿色 `已启用`。`ready` 来自隔离环境执行 `agy login --status` 退出码 0，邮箱从输出 `Signed in as <邮箱>` 读取；不读取令牌。`测试` 按钮重新执行状态检查，预期提示 `连接成功：<email>（N ms）`。
- **正向检查**：成功登录后新账号行状态与官方 CLI 实际登录一致；等待 5 秒以上刷新页面或重新进入设置页后仍一致（外部快照缓存 5000 ms）。
- **反向检查**：只对测试账号执行官方退出登录，或移走测试账号的鉴权标记文件后刷新页面或重新进入设置页，预期状态回到 `未登录` / `未检测到 auth.json`（Grok）。若 CLI 实际把凭据写到插件未列出的路径，导致已登录仍显示未登录，或退出后仍显示已登录，请把实际路径与现象写入第三部分；这属于已登录态识别准确性问题。
- 各提供商检查的具体文件路径见第二部分；`已登录` 只表示官方 CLI 的标记存在，不等同于对令牌做了在线有效性校验；`测试连接`/`测试` 通过也不替代官方页面上的实际登录验证结果。

### 1.6 首次自动弹页与成功回跳的通用口径

`autoOpensBrowser=true` 表示插件按「官方 CLI 会自行打开浏览器」处理：Host 不调用 `openSystemBrowser`，前端也不调用 `window.open`，只把 CLI/ACP 输出中捕获到的授权 URL 作为 `未弹出？重新打开` 备用链接。`autoOpensBrowser=false`（仅 Copilot、Muse 的 `cli-device`）：Host 在输出中首次捕获到 URL 时调用 `openSystemBrowser(url)`，前端在 `browserOpened=false` 且 URL 存在时也可能尝试 `window.open` 一次。Grok 在捕获 URL 后由 Host 调用 `openSystemBrowser`；Antigravity 的 `agy login` 自行在系统默认浏览器打开 Google 授权页并监听 `http://localhost:<port>/auth/callback`；重复登录同一邮箱时由插件自动清理临时目录并提示已添加。

| 提供商 | 策略 | `autoOpensBrowser` | 自动页面由谁打开 | 页面未自动出现时的界面备用入口 |
|---|---|---|---|---|
| Antigravity | `browser`（`agy login`） | 设计为 true（快照 `browserOpened: true`） | `agy login` 自行在系统默认浏览器打开 Google 授权页并监听 `http://localhost:<port>/auth/callback` | `未弹出？重新打开`（捕获到 Google URL 时） |
| Grok Build | `grok login --device-auth` | Host 捕获 URL 后打开 | Host `openSystemBrowser`；前端在 `browserOpened=false` 时尝试 `window.open` | `未弹出？重新打开` + `复制设备码` |
| CodeBuddy / WorkBuddy Code | `acp-auth` | true | CodeBuddy 官方 ACP/CLI 自行在系统默认浏览器打开登录页 | `未弹出？重新打开`（捕获到 `authUrl` 时） |
| GitHub Copilot | `cli-device` | false | Host 捕获 URL 后调用 `openSystemBrowser` | `未弹出？重新打开` + 自动复制/`复制设备码` |
| Kiro CLI | `cli-browser` | true | Kiro CLI 自行打开 | `未弹出？重新打开`（捕获到 URL 时） |
| Devin CLI | `cli-browser` | true | Devin CLI 自行打开 | `未弹出？重新打开`（捕获到 URL 时） |
| Qoder CLI | `cli-browser` | true | Qoder CLI 自行打开 | `未弹出？重新打开`（捕获到 URL 时） |
| Auggie CLI | `cli-browser` | true | Auggie CLI 自行打开 | `未弹出？重新打开`（捕获到 URL 时） |
| Amp | `cli-browser` | true | 官方 `amp login` 自行打开 | `未弹出？重新打开`（捕获到 URL 时） |
| Factory Droid | `cli-device` | true | Droid CLI 自行打开 | `未弹出？重新打开`（捕获到 URL 时）+ 设备码复制 |
| JetBrains Junie | `cli-interactive` | false | 无自动网页；终端运行弹窗给出的 `junie` 命令（托管版/自定义路径解析为带引号绝对路径；系统 PATH 为短命令）交互完成 | 无链接；`复制命令` |
| Muse Code | `cli-device` | false | Host 捕获 URL 后调用 `openSystemBrowser` | `未弹出？重新打开` + 自动复制/`复制设备码` |

- **建议判定阈值**：点击 `添加账号`（CodeBuddy 为选定登录方式）后 10 秒内系统默认浏览器出现官方登录页，记 `首次自动弹页=是`；超过 10 秒才出现或需点击备用链接，记 `否（手动）` 并写出耗时；不出现链接且无法继续则记 `不通过`。Junie 记 `不适用（终端命令）`。
- **成功回跳**：官方授权完成后，界面每 600 ms 轮询登录状态（Junie 每 600 ms 检查标记）。预期登录弹窗自动关闭、返回到账号弹窗并出现成功提示；代码在外部 Agent 成功、Grok 成功、Antigravity 成功时执行 `window.focus?.()`，尝试把焦点带回 DSH。操作系统可能拦截焦点切换，因此分别记录「弹窗自动关闭/新账号出现」与「浏览器焦点是否自动回到 DSH」，不要只凭焦点判定登录失败。
- **超时**：外部 10 家统一为 300 秒（错误文本 `官方登录超时（300 秒），请重试。`）；Grok 与 Antigravity 后端任务没有固定超时计时器，等待期间请及时点 `取消`。设备码有效期以官方页面为准，但插件外部任务仍会在 300 秒时超时。
- **失败态重试提示**：外部 10 家新账号在进入等待态后若失败或超时，界面失败态的 `重试` 会带上等待快照中的临时账号 ID（如 `acct-1`），但该账号尚未提交到列表；按当前代码后端可能返回 `账号 <id> 不存在`。此时点 `关闭` 回到账号弹窗，再重新点击 `添加账号` 即可生成新的临时账号；请把实际错误文本与现象记入第三部分。已有账号的 `重新登录` 失败后可按 `重试`。

- **重复账号提醒**：新增账号完成官方登录后，若公开身份与已添加账号重复，按 1.2 处理：清理本次临时目录/新槽位凭据，登录弹窗不自动关闭，保留提醒与「重试」「关闭」按钮。

### 1.7 易用性评分与记录规则

- **1–5 分建议口径**：5 = 点击 `添加账号` 后自动弹页，按页面指引一次完成，无需终端、复制或重试；4 = 一次轻微额外操作（如手动点备用链接/手动复制一次）或提示略延迟；3 = 必须手动复制链接、设备码或终端命令，或遇到一次可自行恢复的小问题；2 = 需要切回终端、手动调整 PATH/环境或重试多次才能完成；1 = 在已安装前置 CLI 且账号正常的条件下仍无法完成登录。无法完成时在备注写明阻塞原因与得分依据。
- 每个提供商按「成功登录 1 次 + 新账号取消 1 次 + UI 视口检查 + 已登录态正反向检查」执行；判定只用 `通过`、`不通过`、`不适用（原因）`、`阻塞（原因）`，未做填 `未执行`。测试失败时保留账号弹窗、登录弹窗、出错文本、临时目录清单与截图；截图命名建议 `<provider>-<case>-<viewport>.png`，截图前遮挡密码、一次性验证码、设备码、令牌等敏感内容，并避免无关隐私。

---

## 二、12 家提供商逐家实机操作清单

### 2.0 托管与登录策略总览

| # | 提供商（ID） | 托管分发与锁定版本 | 登录策略（代码值） | 官方命令或登录方式 |
|---|---|---|---|---|
| 1 | Antigravity（`google-ai-plan`） | 二进制 `agy` 1.6.4；SHA-512 | `browser`（`agy login`） | `agy login`；隔离状态用 `agy login --status` |
| 2 | Grok Build（`grok-build`） | npm `@xai-official/grok@1.0.90` | `device-auth`（`grok login --device-auth`） | `grok login --device-auth` |
| 3 | CodeBuddy / WorkBuddy Code（`codebuddy`） | npm `@tencent-ai/codebuddy-code@2.185.0` | `acp-auth` | `codebuddy --acp` 后执行 ACP `authenticate`，4 种官方方式 |
| 4 | GitHub Copilot（`github-copilot`） | npm `@github/copilot@1.0.114` | `cli-device` | `copilot login --device-code` |
| 5 | Kiro CLI（`kiro`） | 二进制 3.0.0；Windows 不支持托管安装 | `cli-browser` | `kiro-cli login`（或 `kiro login`） |
| 6 | Devin CLI（`devin`） | 二进制 3000.14.30821；`https-only` | `cli-browser` | `devin auth login` |
| 7 | Qoder CLI（`qoder`） | npm `@qoder-ai/qodercli@1.1.92` | `cli-browser` | `qodercli login`（中国版 `qoderclicn login`） |
| 8 | Auggie CLI（`auggie`） | npm `@augmentcode/auggie@0.37.0` | `cli-browser` | `auggie auth login` |
| 9 | Amp（`amp`） | 二进制 `amp-acp` 0.13.0；SHA-256 | `cli-browser` | `amp login`（需系统 `amp`，见 2.9） |
| 10 | Factory Droid（`factory-droid`） | npm `droid@1.14.0` | `cli-device` | `droid login` |
| 11 | JetBrains Junie（`junie`） | 二进制 4100.5.0；`https-only` | `cli-interactive` | 终端执行弹窗给出的 `junie` 命令（托管版/自定义路径为带引号绝对路径；见 2.11） |
| 12 | Muse Code（`muse-code`） | 二进制 1.4.14；SHA-256 | `cli-device` | `muse login`（或 `muse-code login`） |

> 外部 10 家在 `设置 → 提供商 → 智能体` 中首次使用前需启用：点击页面下方 `＋ 添加提供商` → 保持「第三方提供商」→ 在「提供商」选择框选中对应名称 → 在卡片中查看/操作 `AgentClientPanel`，可填 `自定义命令路径（可选）`（仅此添加弹窗卡片的输入；启用后账号弹窗按需通过操作栏 `自定义路径`/`修改路径` 展开路径输入）→ 点击 `添加并启用`（出现 `<名称> 已添加到智能体列表。`）→ 关闭弹窗。已启用后，`智能体` 列表出现该提供商的 `管理账号` 行。之后所有登录、取消、已登录态检查都在 `管理账号` 打开的 `<名称> 账号` 弹窗中完成。

> 外部 10 家共有的客户端前置：若账号弹窗顶部 `客户端` 显示 `未安装`，先点 `安装 v<锁定版本>`，等任务面板显示 `已完成 v…`/`已安装`；若显示 `本机 v…` 而需要隔离版本，可点 `改用托管版…` 等提示 `已切换为托管版`。若来源已是 `托管 v…` 或可用的 `本机 v…`（或 `npx`、`自定义路径`），不要重复安装。登录解析优先使用当前托管/系统/`npx` 可用 CLI；Amp 与 Junie 的例外见各自章节。

> 内置 Antigravity 与 Grok Build 也可从 `＋ 添加提供商` 进入：`AddProviderDialog` 对两者展示统一的紧凑卡片（`AgentClientPanel` 紧凑样式、启用/账号数状态说明与 `管理账号` 按钮）；点击 `管理账号` 会关闭添加弹窗并直接打开对应账号弹窗。外部 10 家账号弹窗不再常驻路径或备注输入框，Antigravity 账号弹窗不再常驻备注输入框：外部操作栏的 `自定义路径`/`修改路径` 按需展开 `自定义命令路径` 输入框及 `保存`/`取消`，Antigravity 操作区仅保留右对齐 `添加账号`。单方式提供商点击 `添加账号` 直接进入登录弹窗，CodeBuddy 在方式选择页提供可选 `账号备注（可选）`，需要备注的其他情况在账号行点 `重命名` 设置。仅检测到 `npx`（`loginViaNpx === true`）时，外部 Agent 账号弹窗显示提示：`当前仅检测到 npx，建议先点上方「安装」获取托管版以获得更稳定的登录体验。`；Amp 的 `loginSharesCli === false` 前置提示见 2.9。

---

### 2.1 Antigravity（`google-ai-plan`，界面名称「Antigravity」）

- **登录策略**：内置适配；账号弹窗 `添加账号` 调用 `POST /api/provider-google-accounts` 的 `{ action: 'login-start', mode: 'browser', alias }`，后端运行解析出的 `agy login`，隔离目录内等待；前端每 600 ms 查询 `login-status`。`agy` 进程退出码 0 后，再用隔离环境执行 `agy login --status`，退出码 0 才提交账号并重新执行 `projectGoogleAcp`。`login-cancel` 终止进程并删除本次临时目录。界面只发送 `browser` 模式；后端 `manual` 授权码模式不由界面暴露，不纳入本手册点击步骤。
- **前置 CLI 与托管**：需要可用 `agy`。`resolveAgy()` 在托管版已安装时：显式配置最优先，其余按来源偏好，`auto` / `managed` 先托管版后系统版，`system` 先系统版后托管版；未安装托管版时沿用显式路径 → 本机 `%LOCALAPPDATA%\agy\bin\agy.exe` / `~/.local/bin/agy[.exe]` → PATH 的 `agy`。托管二进制锁定 `agy 1.6.4`（SHA-512，6 平台包）。账号弹窗顶部 `客户端` 区可 `安装 v1.6.4` / `改用托管版…` / `卸载`，受管来源显示 `托管 v1.6.4` 或 `本机 v…`。
- **隔离环境变量与鉴权落盘**：每次登录创建 `D = %USERPROFILE%\.dsh-provider-google-accounts\google-<时间戳36进制>`，并注入 `HOME=D`、`USERPROFILE=D`、`ANTIGRAVITY_GEMINI_DIR=D\.gemini`、`ANTIGRAVITY_APP_DATA_DIR=D\.app`、`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`。成功后账号登记在 `$DSH_HOME\provider-google-accounts.json`（只存目录、邮箱、备注、活动项）。登录态由隔离目录中的 `agy login --status` 退出码 0 判定，没有固定标记文件路径；本机已有 `agy` 登录时，打开账号弹窗会自动执行本机 `agy login --status` 并生成 `google-host` 同步行（邮箱作标签）。
- **逐点击操作**：
  1. 打开 **设置 → 提供商 → 智能体**，查看 `Antigravity` 行；记录原有账号数与是否显示绿色 `已启用`。
  2. 点击 `Antigravity` 行右侧 `管理账号`，打开 `Antigravity 账号` 弹窗；确认顶部 `客户端` 显示 `托管 v1.6.4`、可用的 `本机 v…`，或先完成 `安装 v1.6.4` / `改用托管版…` 并等待成功提示。
  3. 在系统默认浏览器可用且可切换测试 Google 账号的条件下，点击弹窗右上方的 `添加账号`（账号弹窗不再有常驻 `账号备注（可选）` 输入框，添加时 label 为邮箱）。
  4. 观察系统默认浏览器是否自动出现 Google 登录/授权页；若未出现且弹窗提供 `未弹出？重新打开`，点击备用链接。在浏览器中登录专用测试 Google 账号并完成 Antigravity 授权。
  5. 等待 `登录 Antigravity` 自动关闭；`Antigravity 账号` 弹窗顶部出现 `已完成登录并添加账号「<邮箱>」。`；列表新增行先以邮箱作标签，若新行成为活动账号则带 `当前`（已有其他活动账号时新行不带，可点 `设为当前`）；主行账号数 +1。点该行 `重命名`，输入 `qa-agy-<日期>-<序号>` 并 `保存`，确认行内显示备注（及小字邮箱，若二者不同）。
  6. 已登录态检查：新行不出现 `未登录`；点该行 `测试`，预期 `连接成功：<email>（N ms）`。若本机 `agy` 已登录，确认 `google-host` 行同时展示本机邮箱，且删除它只写入 `dismissedHostEmails`，不删除本机 `agy` 登录。
  7. 重复账号检查：用已添加过的同一邮箱再次登录，确认触发 1.2 的重复提醒并在弹窗中看到「重试」「关闭」；账号数不变、无重复行，本次 `google-*` 临时目录被删除；若 `.dsh-provider-google-accounts` 已为空会自动移除（非空时保留）。
  8. 取消清理：记录当前账号数；再次点 `添加账号`（账号弹窗无备注输入框），等 `登录 Antigravity` 出现且浏览器尚未完成授权时，点弹窗 `取消` 或右上角 `X`。确认弹窗关闭、账号数等于取消前数值、没有新增行；用 1.4 的 PowerShell 确认本次 `google-*` 目录消失，若父目录 `.dsh-provider-google-accounts` 已为空也会自动移除（非空时保留）。
  9. 在 `1440×900`、`1280×720`、`1024×640` 以及 125% / 150% 缩放下检查 `Antigravity 账号`、`登录 Antigravity`：底部留白、`添加账号`/`取消`/`未弹出？重新打开` 不被裁切；长备注/长邮箱换行，不覆盖 `设为当前`、`重命名`、`测试`、`移除`、`取消` 等按钮。
- **预期结果**：
  - **首次触发与自动弹页**：点 `添加账号` 后立即出现 `登录 Antigravity`（先显示 `正在打开 Google 官方登录页…`，随后 `已在浏览器中打开 Google 登录页，完成授权后将自动添加账号。`）。`agy login` 自行在系统默认浏览器打开 Google 授权页并监听 `http://localhost:<port>/auth/callback`；若捕获到 `accounts.google.com` URL，界面提供 `未弹出？重新打开` 备用链接。若 10 秒无页面且无备用链接，记不通过并记录 CLI 输出。
  - **取消清理**：`login-cancel` 删除本次临时目录并返回 `idle`；账号数不变，无占位账号；正在等待的 `agy` 子进程被终止。清理后若 `.dsh-provider-google-accounts` 为空会自动移除，非空时保留其他账号目录。
  - **成功回跳**：`agy` 退出 0 且状态检查通过后，轮询在约 600 ms 周期内关闭登录弹窗并尝试 `window.focus()`；账号弹窗显示成功提示，活动账号设为新增项（若此前没有有效活动账号）或保留原活动账号（新行无 `当前`，可点 `设为当前`）。
  - **已登录态展示**：列表行显示备注或邮箱，已登录行无 `未登录` 标签，活动行有 `当前`；主列表 `Antigravity` 行有 `已启用` 且账号数正确。CLI 退出码非 0 会显示 `agy 登录未完成（exit N）…` 或 `登录后状态检查未通过`，旧账号不变。
  - **重复账号提醒**：用已添加过的同一邮箱再次登录时，`agy login` 完成授权后插件按邮箱（忽略大小写）检测到重复，自动删除本次临时 `google-*` 目录并拒绝入库；登录弹窗保持打开，显示 `账号「<身份>」已添加过，无需重复添加。如需添加其他账号，请在浏览器切换账号后重试。`，并提供「重试」「关闭」按钮。账号数不变、无重复行；清理后若父目录 `.dsh-provider-google-accounts` 为空会自动移除（非空时保留）。
- **未安装 CLI 边界**：托管与系统 `agy` 均不存在时，点 `添加账号` 后 `登录 Antigravity` 会关闭，`Antigravity 账号` 弹窗显示红色提示 `agy 登录启动失败（exit -1）…`（Windows 可能包含 `spawn agy ENOENT`）或 `agy 登录启动失败（exit N）…`；账号数不变、无新占位行、临时 `google-*` 目录被删除（父目录为空时一并移除）、主行不出现 `已启用`（无其他 ready 账号时）。可先点 `安装 v1.6.4` 或用 `改用托管版…` 后再验；也可保证系统 `agy` 在官方位置/PATH 中。失败后点 `取消`/关闭即可，不在本次临时目录留下内容。

---

### 2.2 Grok Build（`grok-build`，界面名称「Grok Build」）

- **登录策略**：内置适配；点 `添加账号` 调用 `POST /api/provider-agent-accounts` 的 `{ action: 'login-start' }`。后端以 `GROK_HOME=<H>` 启动当前解析的 `grok`：`grok login --device-auth`（`grokSpawnSpec`，兼容托管 npm 的 Node 启动方式）。输出中解析首个 HTTPS URL 与一次性设备码；捕获 URL 时 Host 调用 `openSystemBrowser`，前端轮询 `login-status`（600 ms）并自动尝试复制设备码。`auth.json` 非空后提交账号并投影到 ACP；`login-cancel` 终止子进程并删除未提交的临时目录。没有固定超时计时器。
- **前置 CLI 与托管**：需要可用 `grok`。`resolveGrokLaunch` 顺序：`settings.command` 显式值 → `GROK_BUILD_AGENT_COMMAND` → 来源偏好下的托管版 / `~/.grok/bin/grok[.exe]` → `grok`（PATH）。托管 npm 锁定 `@xai-official/grok@1.0.90`；账号弹窗顶部客户端区可查看并安装/切换（`托管 v1.0.90`、`本机 v…`、`未安装` 等）。Grok 账号列表只包含插件提交的账号；本机 `~/.grok` 已有登录不会自动成为列表账号，本手册通过 `添加账号` 建立隔离账号。
- **隔离环境变量与鉴权落盘**：每次新登录创建 `H = $DSH_HOME\provider-agent-auth\grok-login-<时间戳36进制>`，注入 `GROK_HOME=H`（其他宿主环境保留）。成功提交时把该目录登记到 `$DSH_HOME\provider-agent-accounts.json` 作为账号 `home`；提交条件是 `H\auth.json` 存在且大小 > 0。`authFilePresent` 在账号行、主列表行与状态接口统一用 `statSync(join(home, 'auth.json'), { throwIfNoEntry: false })?.size > 0` 判定；0 字节 `auth.json` 与缺失同样视为未就绪，与登录提交及多账号负载均衡口径一致。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体** → `Grok Build` 行（显示账号数，有已检测到 `auth.json` 的账号时带绿色 `已启用`）→ 点击 `管理账号`，打开 `Grok Build 账号`。
  2. 确认顶部 `客户端` 来源可用；若无 CLI 显示 `未安装`，点 `安装 v1.0.90` / `改用托管版…` 并等待 `已完成 v1.0.90`/`已切换为托管版`。若已有 `托管 v1.0.90`、`本机 v…` 或可用系统 `grok`，直接下一步。
  3. 点击 `添加账号`（按钮短暂显示 `启动登录…`）；等待出现 `登录 Grok Build` 弹窗。首次可能需要 1–2 秒读取设备和 URL；若弹窗先显示 `正在启动 Grok 官方登录，完成后会自动添加账号。`，继续等待轮询更新。
  4. 观察默认浏览器自动出现 xAI/Grok 官方设备登录页；弹窗应显示消息 `已在浏览器中打开 Grok 登录页，请输入下方设备码完成授权。`、一次性设备码（如 `ABCD-1234`）与 `复制设备码`（显示为 `已复制` 表示已自动/手动复制）。若浏览器没有自动出现，点 `未弹出？重新打开`；在页面输入设备码并完成 xAI 账号授权。核对设备码与弹窗一致，但不把验证码/令牌留在记录里。
  5. 等待授权完成：`登录 Grok Build` 自动关闭，`Grok Build 账号` 弹窗中出现 `已完成登录并添加账号「<label>」。`（label 优先取官方公开身份，否则 `Grok 账号 N`）；账号列表新增行，首个账号带 `当前`，追加账号不带 `当前`，可点 `设为当前` 切换。
  6. 已登录态检查：新账号行**不显示**红色 `未检测到 auth.json`；主行 `Grok Build` 显示 `已启用` 且账号数 +1；可选点行内 `测试`，预期 `连接成功：<输出>（N ms）`。确认 `$DSH_HOME\provider-agent-accounts.json` 的 `accounts` 含新 `grok-login-*` 项。
  7. 取消清理：记录当前账号数与 `provider-agent-auth\grok-login-*` 目录列表；再点 `添加账号`，在 `登录 Grok Build` 可见且未授权前点 `取消` 或右上角 `X`。确认弹窗关闭、账号数不变、无新增行、本次新 `grok-login-*` 目录消失；若 `provider-agent-auth` 已为空会自动移除（非空时保留）。此前成功提交的账号与目录保留；成功账号点 `移除` 只删除列表条目，目录保留。
  8. 视口与缩放检查同 1.3：`Grok Build 账号` 和 `登录 Grok Build` 的说明/设备码/备用链接/`取消`/列表按钮不裁切；长 label 在行内换行，不遮住 `设为当前`、`重命名`、`测试`、`移除`。
- **预期结果**：
  - **首次触发与自动弹页**：点击 `添加账号` 后，`grok login --device-auth` 输出的首个官方登录 URL 被 Host 捕获时立即调用 `openSystemBrowser(url)`；预期数秒内默认浏览器出现官方页，`browserOpened=true`，弹窗消息为「已在浏览器中打开 Grok 登录页，请输入下方设备码完成授权。」并显示设备码。若 CLI 未输出 URL/码，弹窗可能显示启动中的输出或通用等待文案；若输出已捕获但浏览器未开，界面应出现 `未弹出？重新打开`。10 秒无页面且无备用链接记不通过。
  - **取消清理**：点 `取消`/X 后立即关闭弹窗并发送 `login-cancel`；后端杀掉子进程并删除本次未提交 `grok-login-*` 目录；账号数不变、无占位行；之前已提交的 Grok 账号不受影响。清理后若 `provider-agent-auth` 为空会自动移除（非空时保留）。若 CLI 非零退出且无 `auth.json`，弹窗关闭并在账号弹窗显示红色 `官方登录未生成 auth.json（exit N）…`，临时目录删除。
  - **成功回跳**：轮询发现非空 `H\auth.json` 后提交账号、更新 `provider-agent-accounts.json`、投影 `acp-grok`，弹窗自动关闭并尝试 `window.focus()`；账号弹窗显示成功消息；首个账号为活动账号（`当前`），后续账号由 QA 决定是否 `设为当前`。若 CLI 已退出但未生成 `auth.json`，显示错误并非成功。
  - **已登录态展示**：账号行 label 正确、无红色 `未检测到 auth.json`；主行 `已启用` 与账号数更新；`测试` 成功返回 `连接成功：…`。若行仍显示红色 `未检测到 auth.json` 或主行未变绿，记录实际 `auth.json` 路径/大小与 CLI 退出码。0 字节 `auth.json` 统一按未就绪处理：行显示红色 `未检测到 auth.json`、主行不将该账号计为有效；补全为 > 0 字节并刷新后应变为就绪。
- **未安装 CLI 边界**：若当前 `grok` 解析为 PATH 回退且实际不存在，点击 `添加账号` 后后端仍会先返回等待态（`login-start` 未在启动前探测可执行文件）；随后 `spawn` 报错使 `exit -1`，下一次 `login-status`（约 600 ms 后）返回 `官方登录未生成 auth.json（exit -1）。官方登录进程启动失败：spawn grok ENOENT`（Windows 也可能是 `spawn grok ENOENT` 或包装错误），弹窗自动关闭，`Grok Build 账号` 显示红色错误；账号数不变，临时目录被删除（`provider-agent-auth` 为空时一并移除），无占位账号。先通过客户端区 `安装 v1.0.90` / `改用托管版…` 或安装系统 `grok` 再测。不要把该边界下的 `启动登录…` 按钮或短暂 `登录 Grok Build` 弹窗误记为成功打开了浏览器。

---

### 2.3 CodeBuddy / WorkBuddy Code（`codebuddy`，界面名称「CodeBuddy / WorkBuddy Code」）

- **登录策略**：`acp-auth`。`login-flow-start` 使用当前 `codebuddy` / `codebuddy-code` 启动 ACP（`--acp`），由 `startExternalAcpLoginJob` 通过 ACP JSON-RPC `authenticate` 请求指定方式。首次有 4 种方式（顺序固定）：`微信登录（中国站）`（`internal`）、`Google / GitHub（国际站）`（`external`）、`iOA 登录`（`iOA`）、`企业域名登录`（`selfhosted`）。推荐用有测试账号可用的方式；默认用 `external` 验证系统默认浏览器流程，若只有中国站测试账号再选 `internal`，`iOA`/`selfhosted` 仅在有企业环境时测试并在表中注明。`authenticate` 成功或 ACP 返回成功结果后提交账号；取消/失败清理临时目录；超时 300 秒。
- **前置 CLI 与托管**：`executables` 为 `codebuddy`、`codebuddy-code`；托管 npm `@tencent-ai/codebuddy-code@2.185.0`（bin `codebuddy` / `codebuddy-code` / `cbc`）；系统命令或 `npx -y @tencent-ai/codebuddy-code --acp` 也可作为来源。账号弹窗操作栏的次级按钮默认显示 `自定义路径`（已配置路径时显示 `修改路径`），点击后才展开 `自定义命令路径` 输入框与 `保存`/`取消`；弹窗不再常驻路径输入框或独立保存按钮。托管来源由 `AgentClientPanel` 管理，`安装 v2.185.0` / `改用托管版…`。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\codebuddy\<accountId>`，登录子进程环境注入 `CODEBUDDY_CONFIG_DIR=H`、`HOME=H`、`USERPROFILE=H`。登录态检查按以下顺序：先看 `H\settings.json`、`H\auth.json` 任一文件大小 > 0；否则扫描 `H\AppData\Local\CodeBuddyExtension\Data\Public\auth\*.info`（Windows；macOS 为 `H/Library/Application Support/CodeBuddyExtension/Data/Public/auth`，Linux 为 `H/.local/share/CodeBuddyExtension/Data/Public/auth`），只认非空且没有同名 `.logout` 的 `.info` 文件。ACP 成功返回的公开昵称/用户名/企业名（`codebuddy.ai/userinfo` 或 `userInfo` 中的 `userNickname`/`userName`/`enterpriseName`）会在 QA 未填备注时用作账号标签。本机同步账号的基准是 `$env:CODEBUDDY_CONFIG_DIR`（若设置）或 `%USERPROFILE%\.codebuddy`，辅以上述官方 auth 目录的系统路径。账号索引保存在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体**。若列表无 `CodeBuddy / WorkBuddy Code`：点 `＋ 添加提供商` → 选该名称 → 确认顶部客户端可用（否则 `安装 v2.185.0` / `改用托管版…`）→ 点 `添加并启用`，看到 `CodeBuddy / WorkBuddy Code 已添加到智能体列表。` 后关闭添加弹窗。若本机已有官方登录，启用后可能自动出现 `本机登录` 账号，记录为已有账号。
  2. 点该行 `管理账号`，打开 `CodeBuddy / WorkBuddy Code 账号` 弹窗；确认顶部 `客户端` 有可用来源（`托管 v…`、`本机 v…`、`npx` 或可用的 `自定义路径`），否则先安装/切换。
  3. 点击操作栏的 `添加账号`。出现标题 `登录 CodeBuddy / WorkBuddy Code` 的登录弹窗，先显示 `选择官方登录方式：`、可选输入框 `账号备注（可选）`（仅新增账号时显示，最多 80 字符）及四个方式按钮。需要固定备注时在此填 `qa-cb-<日期>-<序号>`；留空则由 ACP 公开用户名或自动标签作为账号名。
  4. 选择 `Google / GitHub（国际站）`（或与实际测试账号匹配的方式）。选定后登录弹窗标题变为 `登录 CodeBuddy / WorkBuddy Code · <所选方式>`（例如 `登录 CodeBuddy / WorkBuddy Code · Google / GitHub（国际站）`）；等待态显示 `正在等待 CodeBuddy / WorkBuddy Code（<方式标签>）完成官方登录…`，捕获到授权 URL 后显示 `请在浏览器中完成 CodeBuddy / WorkBuddy Code（<方式标签>）官方登录。`
  5. 观察系统默认浏览器是否自动出现所选方式的官方登录页（Google 登录、微信扫码等）。若 10 秒内未出现且界面有 `未弹出？重新打开`，点它并在浏览器完成登录/授权；若该方式依赖微信/iOA/企业域名，按官方页面引导在专用测试账号完成。不要手动把密码/验证码录入 DSH。
  6. 等待 ACP `authenticate` 完成：标题为 `登录 CodeBuddy / WorkBuddy Code · <所选方式>` 的弹窗自动关闭，账号弹窗顶部出现 `已完成登录并添加账号「<备注或公开用户名>」。`；新行带绿色 `已登录`，若为活动账号带 `当前` 与路由 `acp-codebuddy`；主行账号数 +1。
  7. 已登录态检查：新行 `已登录`；确认无 `未登录` 标签；可点行内 `测试连接`，通过 ACP `initialize` 握手时显示 `握手成功：…`，失败时显示 `握手失败：…`。以官方 CLI 实际可启动/可用为准，不把 `已启用` 直接当登录成功。
  8. 重复账号检查：用已添加过的同一账号再次点 `添加账号`，选择同一官方方式并完成授权；确认登录弹窗保持打开并显示 1.2 的重复提醒与「重试」「关闭」，账号数不变、无重复行、本次临时 `<H>` 被删除（若 `provider-agent-auth/codebuddy` 为空会自动移除，非空时保留）。随后在系统默认浏览器切换到其他账号并点 `重试`，确认沿用当前方式重新发起登录，完成后新账号入库。
  9. 取消清理：记录账号数。再点 `添加账号`，选同一方式进入等待态（若只停在方式选择弹窗，点 `取消`/X 只会关闭选择窗，尚未启动任务，不计入取消清理测试）；在浏览器未授权前点 `取消` 或 X。确认登录弹窗关闭、账号数不变、没有新占位账号、本次临时 `<H>` 被删除；若 `provider-agent-auth/codebuddy` 为空会自动移除（非空时保留）。对已有账号点 `重新登录` 再取消时，原账号与其目录必须保留。
  10. 视口与缩放检查：方式选择态的 `账号备注（可选）` 输入框与四个整宽按钮在窄视口/长标题下不裁切；选定方式后的标题 `登录 CodeBuddy / WorkBuddy Code · <所选方式>` 不遮挡关闭按钮、不截断；等待态的长方式标签、错误文本、`未弹出？重新打开` 与 `取消` 换行正常；账号行多按钮和长备注不裁切。
- **预期结果**：
  - **首次触发与自动弹页**：点 `添加账号` 先显示方式选择（标题为 `登录 CodeBuddy / WorkBuddy Code`，含可选 `账号备注（可选）` 输入框），不启动进程、不创建目录；选定方式后标题变为 `登录 CodeBuddy / WorkBuddy Code · <所选方式>`，才创建临时目录并启动 ACP。`autoOpensBrowser=true`，CodeBuddy 官方 ACP/CLI 自行在系统默认浏览器打开登录页；前端不主动调用 `window.open`。若捕获到 `authUrl`（ACP 通知 `params.authUrl`/`params.url` 或输出中的 URL），界面在等待态末尾显示 `未弹出？重新打开`；若 10 秒无页面且无备用链接，记录不通过并保留方式与错误文本。
  - **取消清理**：在等待态点 `取消`/X 触发 `login-flow-cancel`：终止 ACP 子进程、删除本次未提交 `<H>`、返回 `已取消官方登录。`；账号数不变、无占位行。若 ACP 返回错误或超时 300 秒，登录弹窗进入失败态，显示错误与 `重试`/`关闭`，临时目录已删除（若 `provider-agent-auth/codebuddy` 为空会一并移除，非空时保留）；`关闭` 后回到账号弹窗，已有账号不变。
  - **成功回跳**：`authenticate` 成功后登录弹窗自动关闭，账号弹窗显示成功提示并尝试 `window.focus()`；新账号行 `已登录`、活动账号 `当前` + `acp-codebuddy`；Host 重新写入 `provider-external-agents.json` 并投影 ACP profile。若返回的公开用户名存在而 QA 未填备注，label 可能为公开用户名而不是 `acp-*`。
  - **已登录态展示**：新行 `已登录`、顶部 `已启用` 与账号数正确；`测试连接` 显示握手结果。若 `.info` 登录成功但界面仍 `未登录`，记录实际文件路径、是否有 `.logout` 同名文件及 `authPresent` 状态。
- **未安装 CLI 边界**：无托管/系统/`npx`/自定义 CLI 时，点 `添加账号` 进入方式选择；选定方式后 Host 返回 HTTP 400 `{ ok:false, error:'未检测到 codebuddy / codebuddy-code 可执行文件，请先安装官方 CLI 或填写自定义命令路径。' }`，登录弹窗进入失败态显示该错误与 `重试`、`关闭`，账号数不变、无临时目录/占位账号。先安装托管版或提供可用系统命令/自定义路径，再重新点 `重试` 或关闭后重新 `添加账号`。如果仅 npx 可用（`loginViaNpx === true`），账号弹窗会显示 1.1 的 npx 引导提示；确认网络可用并等待 npx 安装/启动，不把 npx 下载失败当官方登录失败。

---

### 2.4 GitHub Copilot（`github-copilot`，界面名称「GitHub Copilot」）

- **登录策略**：`cli-device`；点击 `添加账号` 后由 `login-flow-start` 解析可用登录 CLI，运行 `copilot login --device-code`。输出解析授权 URL 与设备码（如 `ABCD-1234`）；`autoOpensBrowser=false`，Host 捕获 URL 后调用 `openSystemBrowser`，前端在轮询中自动尝试复制设备码并显示 `复制设备码`。CLI 退出码 0 或检测到鉴权标记时提交；取消/失败清理临时目录；超时 300 秒。若已有账号行显示 `重新登录` 时可重登该账号，成功后不改账号数量。
- **前置 CLI 与托管**：需要可用 `copilot`。托管 npm 锁定 `@github/copilot@1.0.114`（bin `copilot`），也可使用系统 `copilot`、`npx -y @github/copilot login --device-code` 或账号弹窗操作栏 `自定义路径` 中保存的自定义命令路径。托管来源由顶部客户端面板管理；系统 `copilot` 已存在时按 `本机 v…`/`改用托管版…` 操作。`loginCli` 与 ACP `executables` 同为 `copilot`，所以托管/系统/自定义来源均可用于登录。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\github-copilot\<accountId>`，注入 `COPILOT_HOME=H`。登录态标记为 `H\config.json`、`H\hosts.json`、`H\auth.json` 任一非空；身份识别另外从 `H\config.json` 的 `last_logged_in_user.login` 或 `logged_in_users[0].login` 读取公开 GitHub 用户名，读到即认为 `authPresent=true` 并用作用户名标签。本机/同步账号基准为 `$env:COPILOT_HOME`（若设置）或 `%USERPROFILE%\.copilot`；本机已登录时启用提供商/GET 刷新会自动生成 `本机登录` 行（有公开用户名时标签为用户名）。索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体**。若尚无 `GitHub Copilot` 行：点 `＋ 添加提供商` → 选择 `GitHub Copilot` → 确认客户端面板（必要时 `安装 v1.0.114` / `改用托管版…`）→ `添加并启用`，看到 `GitHub Copilot 已添加到智能体列表。` 后关闭。若本机已登录，记录自动出现的 `本机登录`/用户名账号。
  2. 点该行 `管理账号` 打开 `GitHub Copilot 账号`；确认顶部客户端来源可用，操作栏显示次级 `自定义路径`（已有配置时 `修改路径`）与主按钮 `添加账号`，没有常驻路径或备注输入框。若 `loginViaNpx === true`，客户端面板下方显示提示：`当前仅检测到 npx，建议先点上方「安装」获取托管版以获得更稳定的登录体验。`。点 `添加账号` 前确认默认浏览器中可登录或切换到专用测试 GitHub 账号；不要求清除普通 Profile 登录态。
  3. 点击 `添加账号`（单方式登录直接出现 `登录 GitHub Copilot`，不再有账号弹窗常驻备注框）。登录成功后如需固定备注，点该行 `重命名` 输入 `qa-copilot-<日期>-<序号>` 并 `保存`；否则保留 GitHub 公开用户名或自动标签。
  4. 观察默认浏览器是否自动打开 `https://github.com/login/device`（GitHub 设备授权页）；弹窗应显示消息 `已在浏览器中打开登录页，请输入下方设备码完成授权。`、设备码（如 `WXYZ-5678`）与 `复制设备码`。若未自动打开，点 `未弹出？重新打开`；若剪贴板未自动写入，点 `复制设备码` 后粘贴到 GitHub 页面。
  5. 在 GitHub 页面用专用测试账号登录并输入设备码、确认授权 GitHub Copilot。等待 CLI 退出；`登录 GitHub Copilot` 自动关闭，`GitHub Copilot 账号` 弹窗显示 `已完成登录并添加账号「<GitHub 用户名或自动标签>」。`；新行（若有公开用户名则取 GitHub 用户名，否则为自动生成标签；登录后可 `重命名`）显示 `已登录`，若新行成为活动账号则带 `当前` 与 `acp-github-copilot`。
  6. 已登录态检查：新行绿色 `已登录`；主行账号数 +1；未重命名时可确认标签为 GitHub 用户名（来自 `config.json`），需要 `qa-copilot-<日期>-<序号>` 备注时点 `重命名` 保存。可选点 `测试连接` 查看 ACP 握手成功/失败信息。不要用 `已启用` 代替该行的 `已登录` 判定。
  7. 取消清理：记录账号数；再次点 `添加账号`，等设备码出现后、在 GitHub 页面完成授权前，点 `取消` 或 X（关闭弹窗外层账号弹窗也会触发取消）。确认登录弹窗关闭、账号数不变、无占位行、临时 `<H>` 消失；若 `provider-agent-auth/github-copilot` 为空会自动移除（非空时保留）。本机 `本机登录` 或既有账号仍在。可对已有账号点 `重新登录` 后取消，确认原账号及目录保留（“重新登录”成功后账号数也不增加）。
  8. UI 检查：设备码大字号、`复制设备码`、备用链接 + `取消` 在 1024×640 与 150% 缩放下不裁切；长 GitHub 用户名/备注在账号行换行，不遮住 `设为当前`、`重新登录`、`重命名`、`测试连接`、`移除`。
- **预期结果**：
  - **首次触发与自动弹页**：点 `添加账号` 后，Host 从 `copilot login --device-code` 输出解析到 URL 即打开系统默认浏览器；`browserOpened=true` 时等待消息为 `已在浏览器中打开登录页，请输入下方设备码完成授权。`，若未打开则为 `请在官方登录页输入下方设备码完成授权。`。前端的 `window.open` 仅在 `browserOpened=false` 时作为额外尝试；界面应始终有 `未弹出？重新打开` 备用链接（只要捕获到 URL）。设备码出现后应显示在 `pah-loginCode` 并尝试自动复制；点击复制后按钮变为 `已复制`。10 秒无页面且无链接记不通过。
  - **取消清理**：等待态点 `取消`/X 触发 `login-flow-cancel`，进程被终止、临时 `<H>` 删除（若 `provider-agent-auth/github-copilot` 父目录为空会一并移除，非空时保留）；账号数不变、无占位行；失败、非零退出或 300 秒超时同样清理并显示错误/`重试`/`关闭`；已有账号重登取消保留原目录。
  - **成功回跳**：CLI 退出 0（或鉴权标记已存在）后提交账号，登录弹窗自动关闭并尝试 `window.focus()`；账号弹窗显示成功提示；Host 投影 `acp-github-copilot`。若 `config.json` 有公开 GitHub 用户名且未填备注，账号 label 会变为该用户名。
  - **已登录态展示**：新行 `已登录`，活动账号 `当前` + `acp-github-copilot`，主行账号数增加；本机既有的 `本机登录` 行保持独立，移除它只记录 `dismissedHost` 不删除本机凭据。若登录成功后仍 `未登录`，用 1.4/1.5 方法检查 `H\config.json` 等标记是否实际生成。
- **未安装 CLI 边界**：无托管、系统、`npx` 与可用自定义路径时，点 `添加账号` 直接进入失败态 `登录 GitHub Copilot`，红色文本为 `未检测到 copilot 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`，下方 `重试`、`关闭`；不会启动 `copilot`、不会留下临时目录或账号，账号数不变。先在顶部客户端区 `安装 v1.0.114` / `改用托管版…`，或安装官方 CLI/在操作栏 `自定义路径` 保存有效路径后重试。仅 `npx` 可用（`loginViaNpx === true`）时账号弹窗会显示上述引导提示，仍允许尝试 npx 登录，首次下载等待可能超过 10 秒，记录实际耗时与是否出现设备码。

---

### 2.5 Kiro CLI（`kiro`，界面名称「Kiro CLI」）

- **登录策略**：`cli-browser`；`login-flow-start` 运行解析到的 `kiro-cli login`（或 `kiro login`，无额外参数）。`autoOpensBrowser=true`，预期 Kiro CLI 自行打开 AWS Builder ID / SSO 登录页；输出中的 URL 仅用于界面 `未弹出？重新打开` 备用链接。CLI 退出码 0 或检测到鉴权标记时提交；取消/失败清理临时目录；超时 300 秒。
- **前置 CLI 与托管**：`executables` 与 `loginCli` 均为 `kiro-cli`、`kiro`。托管二进制锁定 `3.0.0`，仅支持 macOS / Linux（`darwin-aarch64`、`darwin-x86_64`、`linux-x86_64`、`linux-aarch64` 及 musl 变体）；**Windows 当前没有托管分发包**，客户端面板会显示不支持原因且不显示安装按钮，Windows 上必须使用系统 `kiro-cli` / `kiro`（PATH 或可用标准安装目录）或账号弹窗中保存的自定义命令路径；无 `npx` 回退。macOS/Linux 可 `安装 v3.0.0` / `改用托管版…`。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\kiro\<accountId>`，注入 `KIRO_HOME=H`。登录态标记为 `H\auth.db` 或 `H\data.sqlite3` 任一非空（标记相对账号根目录）。本机/同步账号基准目录为 `$env:KIRO_HOME`（若设置）或 `%USERPROFILE%\.kiro`；本机已登录时启用/刷新会自动生成 `本机登录` 行。账号索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体**。若尚无 `Kiro CLI` 行：`＋ 添加提供商` → 选择 `Kiro CLI` → 查看顶部客户端面板。Windows 上若显示平台不支持提示，不要继续点安装；改确认系统已安装 `kiro-cli`/`kiro`（或先填写自定义命令路径）→ 点 `添加并启用`，看到 `Kiro CLI 已添加到智能体列表。` 后关闭。若本机 CLI 已登录，记录自动出现的 `本机登录` 行。
  2. 点该行 `管理账号`，打开 `Kiro CLI 账号` 弹窗；确认顶部 `客户端` 显示 `托管 v3.0.0`、`本机 v…`、`自定义路径` 或（Windows 无托管时）平台不支持提示与系统 CLI 可用性；如未安装 CLI，先按 1.1/本节前置准备。
  3. 点击操作栏的 `添加账号`（账号弹窗不再有常驻 `账号备注（可选）` 输入框，单方式直接进入登录弹窗）。出现 `登录 Kiro CLI` 等待态（先显示 `正在启动 Kiro CLI 浏览器登录…` 或 `正在启动官方登录…`，随后输出 URL 对应消息）。
  4. 观察 Kiro CLI 是否自行打开默认浏览器进入 AWS/Kiro 登录页；若 10 秒内没有页面且弹窗底部有 `未弹出？重新打开`，点击它，在浏览器用专用测试账号完成 Builder ID/SSO 登录。若既无页面又无链接，记录 CLI 输出与失败状态。
  5. 等待 CLI 退出：`登录 Kiro CLI` 自动关闭，`Kiro CLI 账号` 弹窗显示 `已完成登录并添加账号「<公开标识或自动标签>」。`；新行显示绿色 `已登录`，活动账号带 `当前` 与 `acp-kiro`；主行账号数 +1。如需 `qa-kiro-<日期>-<序号>` 备注，点该行 `重命名` 输入并 `保存`。
  6. 已登录态检查：新行 `已登录`；主行账号数正确；可选点 `测试连接` 查看 ACP 握手结果。若本机同步账号，核对 `本机登录` 的 `已登录` 与系统 CLI 实际登录一致。
  7. 取消清理：记录账号数；再次点 `添加账号`，等 `登录 Kiro CLI` 处于等待态且尚未完成授权时点 `取消` 或 X。确认登录弹窗关闭、账号数不变、无新增占位行、临时 `<H>` 被删除；若 `provider-agent-auth/kiro` 为空会自动移除（非空时保留）。已有本机/隔离账号与目录不变。可对已有账号点 `重新登录` 后取消，确认原账号保留。
  8. UI 检查：Windows 平台不支持说明（长文本）在窄弹窗与 150% 缩放下应换行且不遮住按钮；登录弹窗消息与 `未弹出？重新打开`/`取消`、账号行多按钮换行正常。
- **预期结果**：
  - **首次触发与自动弹页**：`autoOpensBrowser=true`；预期 `kiro-cli login`/`kiro login` 自行打开浏览器，Host 不调用 `openSystemBrowser`；一旦 CLI 输出中捕获到 HTTPS URL，界面应提供 `未弹出？重新打开`。若浏览器未自动出现但备用链接可打开官方登录页并完成授权，记 `首次自动弹页=否（手动备用链接）`，不要记作自动成功。10 秒无页面且无备用链接记不通过。
  - **取消清理**：`login-flow-cancel` 杀掉 CLI 进程并删除本次未提交 `<H>`（若父目录 `provider-agent-auth/kiro` 为空会一并移除，非空时保留）；账号数不变、无占位账号；等待 2 秒后检查目录列表。失败、非零退出或 300 秒超时同样清理并显示错误态（`重试`/`关闭`）。
  - **成功回跳**：CLI 退出 0 或鉴权标记出现后提交账号，登录弹窗自动关闭并尝试 `window.focus()`；账号弹窗显示成功提示；Host 投影 `acp-kiro`。若 CLI 授权成功但进程不退出，登录弹窗可能继续等待，记录实际退出码/耗时。
  - **已登录态展示**：新行 `已登录`；主行账号数增加；`测试连接` 显示握手结果。若 CLI 把凭据写在 `KIRO_HOME` 下非 `auth.db`/`data.sqlite3` 名称，界面会显示 `未登录`，记录实际路径。
- **未安装 CLI 边界**：Windows 无系统 `kiro-cli`/`kiro` 且未填自定义路径时，点 `添加账号` 进入失败态 `登录 Kiro CLI`，显示 `未检测到 kiro-cli / kiro 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`，`重试`/`关闭`；账号数不变、无临时目录/占位行。Windows 上没有托管安装按钮，解决方式为安装官方 Kiro CLI 并确保 PATH 可发现，或在 macOS/Linux 使用托管版验证；不要尝试在 Windows 通过 npx 启动（无该回退）。

---

### 2.6 Devin CLI（`devin`，界面名称「Devin CLI」）

- **登录策略**：`cli-browser`；运行 `devin auth login`。`autoOpensBrowser=true`，预期官方 Devin CLI 自行打开浏览器登录页；捕获到 HTTPS URL 时界面提供 `未弹出？重新打开`。CLI 退出 0 或鉴权标记出现后提交；取消/失败清理临时目录；超时 300 秒。
- **前置 CLI 与托管**：`devin`；托管官方 HTTPS 二进制锁定 `3000.14.30821`（`https-only`，下载仍计算并记录 `sha256`/`sha512`，面板标注 `官方 HTTPS 下载`），支持平台以客户端面板为准；也可使用系统 `devin` 或自定义命令路径（`loginCli` 与 `executables` 相同，登录会沿用当前来源）；无 `npx` 回退。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\devin\<accountId>`，注入 `XDG_DATA_HOME=H`；Windows 额外注入 `APPDATA=H`。标记基目录为 `H\devin`，登录态标记为 `H\devin\credentials.toml` 非空。本机/同步账号的基准：Windows 为 `%APPDATA%\devin`，其他平台为 `$env:XDG_DATA_HOME\devin`（若设置）或 `~/.local/share/devin`；标记文件为基准下的 `credentials.toml`。索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体**。若尚无 `Devin CLI` 行：`＋ 添加提供商` → 选择 `Devin CLI` → 查看/操作顶部客户端面板（未安装时 `安装 v3000.14.30821`，或已检测到本机 CLI 时 `改用托管版…`）→ `添加并启用`，看到 `Devin CLI 已添加到智能体列表。` 后关闭。记录本机是否已有 `本机登录` 行。
  2. 点 `管理账号` 打开 `Devin CLI 账号`；确认客户端 `托管 v…` / `本机 v…` / `自定义路径` 可用。
  3. 点击操作栏的 `添加账号`（账号弹窗不再有常驻备注输入框），出现 `登录 Devin CLI`（启动消息 `正在启动 Devin CLI 浏览器登录…`，随后可能变为 `已在浏览器中打开 Devin CLI 官方登录页，完成后将自动返回。` 或 `正在启动官方登录…`）。
  4. 确认 Devin CLI 是否自行打开默认浏览器并进入 Cognition/Devin 登录页；若没有，点弹窗 `未弹出？重新打开` 并在浏览器用专用测试账号完成登录与授权。
  5. 等待 CLI 退出：登录弹窗自动关闭，`Devin CLI 账号` 显示 `已完成登录并添加账号「<公开标识或自动标签>」。`；新行绿色 `已登录`，若新行成为活动账号则带 `当前` 与 `acp-devin`，主行账号数 +1。如需 `qa-devin-<日期>-<序号>` 备注，点该行 `重命名` 输入并 `保存`。
  6. 已登录态检查：新行 `已登录`；点 `测试连接` 可选验证 ACP 握手；确认 `H\devin\credentials.toml` 非空。若界面 `未登录`，记录 CLI 实际写入路径。
  7. 取消清理：记录账号数；再次 `添加账号`，等待态未授权前点 `取消` 或 X。确认弹窗关闭、账号数不变、无新占位行、本次 `H` 被删除；若 `provider-agent-auth/devin` 为空会自动移除（非空时保留）。本机/已有隔离账号保留。已有行 `重新登录` 后取消，原账号与凭据不得被删除。
  8. UI 检查：长路径/备注/消息与备用链接、`取消` 在窄窗口换行；顶部客户端区按钮与底部账号操作按钮不被裁切。
- **预期结果**：
  - **首次触发与自动弹页**：`autoOpensBrowser=true`；预期 `devin auth login` 自行打开浏览器；插件不主动调用 Host 打开，只有捕获到 URL 时才显示 `未弹出？重新打开`。10 秒无页面且无备用链接记不通过；有备用链接且手动打开后能完成可记自动弹页否（原因写明 Devin CLI 未自行弹页）。
  - **取消清理**：`取消`/X 调用 `login-flow-cancel`，终止子进程并删除未提交 `<H>`（若父目录 `provider-agent-auth/devin` 为空会一并移除，非空时保留）；账号数不变、无占位行；失败/超时 300 秒同样清理，登录弹窗进入带 `重试`/`关闭` 的错误态。
  - **成功回跳**：CLI 退出 0 或标记出现后提交账号，弹窗自动关闭、账号弹窗显示成功提示并尝试 `window.focus()`；ACP profile 自动重投影为 `acp-devin`。若 CLI 登录成功后未退出，弹窗继续等待；记录实际现象。
  - **已登录态展示**：新行绿色 `已登录`；活动账号 `当前` + `acp-devin`；主行账号数增加。若 `H\devin\credentials.toml` 非空但界面仍 `未登录`，核对 `platform` 与 `APPDATA`/`XDG_DATA_HOME` 环境。
- **未安装 CLI 边界**：无可用 `devin` 时点 `添加账号` 直接进入失败态，显示 `未检测到 devin 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`，带 `重试`/`关闭`；账号数不变、无临时目录/占位账号。先安装托管版（`安装 v3000.14.30821`）或系统 Devin CLI，再重试；不把旧 `本机登录` 行误算作新登录成功。

---

### 2.7 Qoder CLI（`qoder`，界面名称「Qoder CLI」）

- **登录策略**：`cli-browser`；运行解析到的 `qodercli login`（中国版 `qoderclicn login`）。`autoOpensBrowser=true`，预期 Qoder CLI 自行打开官方登录页；捕获 URL 时提供 `未弹出？重新打开`。CLI 退出 0 或鉴权标记出现后提交；取消/失败清理；超时 300 秒。
- **前置 CLI 与托管**：`executables`/`loginCli` 为 `qodercli`、`qoderclicn`；托管 npm `@qoder-ai/qodercli@1.1.92`（bin 检测名 `qodercli`、`qoder`；系统命令 `qodercli`/`qoderclicn`）；也支持 `npx -y @qoder-ai/qodercli login` 与自定义命令路径。托管来源由客户端面板安装/切换。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\qoder\<accountId>`，注入 `HOME=H`、`USERPROFILE=H`。登录态标记为 `H\.qoder\auth.json` 或 `H\auth.json` 任一非空。本机/同步账号的基准目录为 `%USERPROFILE%\.qoder`（设置环境时以插件目录规则为准），标记候选相对基准为 `.qoder/auth.json`、`auth.json`；索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体**。无 `Qoder CLI` 行时：`＋ 添加提供商` → 选择 `Qoder CLI` → 确认顶部客户端（必要时 `安装 v1.1.92` / `改用托管版…`）→ `添加并启用`，看到 `Qoder CLI 已添加到智能体列表。` 后关闭。若本机已有登录，记录自动出现的 `本机登录`。
  2. 点 `管理账号` 打开 `Qoder CLI 账号`；确认客户端来源可用。
  3. 点击操作栏的 `添加账号`（账号弹窗不再有常驻备注输入框），出现 `登录 Qoder CLI` 等待态。
  4. 观察 Qoder CLI 是否自行打开默认浏览器官方登录页；若 10 秒内没有且存在 `未弹出？重新打开`，点击后以专用测试账号完成登录/授权。
  5. 等待 CLI 退出：登录弹窗自动关闭，`Qoder CLI 账号` 显示 `已完成登录并添加账号「<公开标识或自动标签>」。`；新行绿色 `已登录`，若新行成为活动账号则带 `当前` 与 `acp-qoder`；主行账号数 +1。如需 `qa-qoder-<日期>-<序号>` 备注，点该行 `重命名` 输入并 `保存`。
  6. 已登录态检查：新行 `已登录`；可选 `测试连接`；确认 `H\.qoder\auth.json` 或 `H\auth.json` 非空。同步的 `本机登录` 状态与系统 CLI 实际一致。
  7. 取消清理：记录账号数；再次 `添加账号`，等待态点 `取消`/X；确认弹窗关闭、账号数不变、无新增占位行、本次 `<H>` 被删除；若 `provider-agent-auth/qoder` 为空会自动移除（非空时保留）。已有账号（含 `本机登录`）保留。已有行 `重新登录` 后取消不改原账号。
  8. UI 检查：登录等待消息、备用链接、`取消`、账号行备注/按钮换行正常；底部留白与视口矩阵同 1.3。
- **预期结果**：
  - **首次触发与自动弹页**：`autoOpensBrowser=true`；预期 Qoder CLI 自行打开浏览器，Host 不调用打开函数；捕获到 URL 时显示备用链接。10 秒无页面且无备用链接记不通过；手动备用链接成功时在表中注明 `否（手动备用链接）`。
  - **取消清理**：`login-cancel` 杀进程并删除未提交 `<H>`（若父目录 `provider-agent-auth/qoder` 为空会一并移除，非空时保留）；账号数不变、无占位行；失败、非零退出或 300 秒超时进入失败态（`重试`/`关闭`）且临时目录已清理。
  - **成功回跳**：CLI 退出 0 或标记出现后提交，登录弹窗自动关闭并尝试 `window.focus()`；账号弹窗提示成功，Host 投影 `acp-qoder`。若 CLI 授权成功后不退出，弹窗继续等待；记录实际耗时。
  - **已登录态展示**：新行绿色 `已登录`；活动账号 `当前` + `acp-qoder`；主行账号数增加；本机同步账号不因新登录被覆盖。若界面 `未登录` 而 CLI 已登录，记录实际凭据路径并与 `H` 对照。
- **未安装 CLI 边界**：无托管/系统/`npx`/自定义路径时，点 `添加账号` 直接失败：`未检测到 qodercli / qoderclicn 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`，显示 `重试`/`关闭`；账号数不变、无临时目录/占位账号。先 `安装 v1.1.92` / `改用托管版…` 或安装系统 Qoder CLI；仅 npx 可用（`loginViaNpx === true`）时账号弹窗显示 1.1 的 npx 引导提示，首次下载耗时可能较长。

---

### 2.8 Auggie CLI（`auggie`，界面名称「Auggie CLI」）

- **登录策略**：`cli-browser`；运行 `auggie auth login`。`autoOpensBrowser=true`，预期 Auggie CLI 自行打开 Augment 登录页；捕获 URL 时显示 `未弹出？重新打开`。CLI 退出 0 或鉴权标记出现后提交；取消/失败清理；超时 300 秒。
- **前置 CLI 与托管**：`auggie`；托管 npm `@augmentcode/auggie@0.37.0`（bin `auggie`）；系统 `auggie`、`npx -y @augmentcode/auggie auth login` 或自定义路径也可用。静态环境变量 `AUGMENT_DISABLE_AUTO_UPDATE=1` 会注入登录/启动子进程；托管来源由客户端面板管理。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\auggie\<accountId>`，注入 `HOME=H`、`USERPROFILE=H`、`AUGMENT_DISABLE_AUTO_UPDATE=1`。登录态标记为 `H\.augment\session.json` 或 `H\.augment\auth.json` 任一非空。本机/同步账号基准目录为 `%USERPROFILE%\.augment`（候选用 `.augment/session.json`、`.augment/auth.json` 相对规则），索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体**。若无 `Auggie CLI` 行：`＋ 添加提供商` → 选择 `Auggie CLI` → 确认客户端面板（必要时 `安装 v0.37.0` / `改用托管版…`）→ `添加并启用`，看到 `Auggie CLI 已添加到智能体列表。` 后关闭；本机已登录时记录自动生成的 `本机登录` 行。
  2. 点 `管理账号` 打开 `Auggie CLI 账号`；确认客户端来源可用。
  3. 点击操作栏的 `添加账号`（账号弹窗不再有常驻备注输入框），出现 `登录 Auggie CLI` 等待态。
  4. 观察 Auggie CLI 是否自行打开默认浏览器 Augment 登录页；若没有，点 `未弹出？重新打开`；用专用测试账号完成登录/授权（Augment 订阅）。
  5. 等待 CLI 退出：登录弹窗自动关闭，账号弹窗显示 `已完成登录并添加账号「<公开标识或自动标签>」。`；新行绿色 `已登录`，若新行成为活动账号则带 `当前` 与 `acp-auggie`；主行账号数 +1。如需 `qa-auggie-<日期>-<序号>` 备注，点该行 `重命名` 输入并 `保存`。
  6. 已登录态检查：新行 `已登录`；可选 `测试连接`；确认 `H\.augment\session.json` 或 `H\.augment\auth.json` 非空。
  7. 取消清理：记录账号数；再次 `添加账号`，等待态未授权前点 `取消`/X；确认弹窗关闭、账号数不变、无占位行、本次 `<H>` 删除；若 `provider-agent-auth/auggie` 为空会自动移除（非空时保留）。已有账号/目录保留；已有行 `重新登录` 取消不改原账号。
  8. UI 检查：等待态/备用链接/`取消` 与账号行长备注、多按钮换行；窄视口和 150% 缩放无裁切。
- **预期结果**：
  - **首次触发与自动弹页**：`autoOpensBrowser=true`；预期 Auggie CLI 自行打开浏览器，插件在捕获 URL 后提供 `未弹出？重新打开`；10 秒无页面且无备用链接记不通过；仅手动备用链接成功时记 `否（手动备用链接）`。
  - **取消清理**：`login-cancel` 终止进程并删除未提交 `<H>`（若父目录 `provider-agent-auth/auggie` 为空会一并移除，非空时保留）；账号数不变、无占位账号；失败/超时 300 秒显示错误态（`重试`/`关闭`）且已清理。
  - **成功回跳**：CLI 退出 0 或标记出现后提交，弹窗自动关闭并尝试 `window.focus()`；账号弹窗显示成功提示，Host 投影 `acp-auggie`。
  - **已登录态展示**：新行绿色 `已登录`，活动账号 `当前` + `acp-auggie`，主行账号数 +1；`测试连接` 显示握手结果。若 CLI 写入 `.augment` 之外路径导致仍 `未登录`，记录实际路径。
- **未安装 CLI 边界**：无可用 `auggie` 时点 `添加账号` 直接失败：`未检测到 auggie 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`，带 `重试`/`关闭`；账号数不变、无临时目录/占位账号。先安装托管版或系统 Auggie，或在操作栏 `自定义路径` 中保存有效路径；仅 npx 可用（`loginViaNpx === true`）时账号弹窗显示 1.1 的 npx 引导提示，首次下载耗时可能较长。

---

### 2.9 Amp（`amp`，界面名称「Amp」）

- **登录策略**：`cli-browser`；插件按 `loginCli` 查找系统 `amp` 并运行 `amp login`；`autoOpensBrowser=true`，预期官方 `amp login` 自行打开浏览器；捕获到 URL 时提供 `未弹出？重新打开`。CLI 退出 0 或标记出现后提交；取消/失败清理；超时 300 秒。
- **前置 CLI 与托管（重要例外）**：托管客户端安装的是 ACP 可执行文件 `amp-acp`（二进制 `0.13.0`，SHA-256，ACP 参数为空），`executables=['amp-acp']`；而登录 CLI 是独立的系统 `amp`（`loginCli=['amp']`）。`resolveExternalLoginLaunch` 要求登录 CLI 与 ACP 可执行文件同名才复用托管/自定义来源；Amp 两者不同，状态字段为 `loginSharesCli: false`，因此**登录只查找 PATH/系统可发现位置的 `amp`，不会使用托管 `amp-acp`，也不会使用操作栏 `自定义路径` 中保存的命令**。当 `loginSharesCli === false` 且 `loginCliPresent !== true` 时，账号弹窗在客户端面板下方显示前置引导提示：`登录需本机安装官方 amp CLI 并加入 PATH（托管包与自定义命令路径仅用于运行入口）。`。实机验证 Amp 登录前必须先在系统安装官方 Amp CLI，使 `amp` 在终端与 Host 的 PATH 中可执行；仅安装托管 `amp-acp` 只能满足 ACP 启动，不能满足登录。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\amp\<accountId>`，注入 `XDG_DATA_HOME=H`（Windows 不额外注入 `APPDATA`）。标记基目录为 `H\amp`，登录态标记为 `H\amp\secrets.json` 非空。本机/同步账号基准：`$env:XDG_DATA_HOME\amp`（若设置）或 `%USERPROFILE%\.local\share\amp`，标记为基准下 `secrets.json`；索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. 在独立终端先确认 `where.exe amp`（Windows）或 `command -v amp`（macOS/Linux）返回可执行路径；不可用则先安装官方 Amp CLI。**不要**只凭 `设置 → 提供商 → 智能体` 顶部客户端显示 `托管 v0.13.0` 就认为登录 CLI 可用。
  2. **设置 → 提供商 → 智能体**。若无 `Amp` 行：`＋ 添加提供商` → 选择 `Amp` → 查看客户端面板（`amp-acp` 未安装时可 `安装 v0.13.0`，但这只影响 ACP 启动；登录仍需系统 `amp`）→ `添加并启用`，看到 `Amp 已添加到智能体列表。` 后关闭。记录本机是否已有 `本机登录`。
  3. 点 `管理账号` 打开 `Amp 账号`；记录客户端来源与是否显示上述前置引导提示。点击操作栏的 `添加账号`（账号弹窗不再有常驻备注框）；若缺少系统 `amp`，按下方「未安装 CLI 边界」核对即时错误。
  4. 若有系统 `amp`，出现 `登录 Amp` 等待态；观察 `amp login` 是否自行打开浏览器官方登录页；若没有且出现 `未弹出？重新打开`，点击并在浏览器用专用 Amp 测试账号完成登录/授权。
  5. 等待 CLI 退出：登录弹窗自动关闭，`Amp 账号` 弹窗显示 `已完成登录并添加账号「<公开标识或自动标签>」。`；新行绿色 `已登录`，若新行成为活动账号则带 `当前` 与 `acp-amp`；主行账号数 +1。如需 `qa-amp-<日期>-<序号>` 备注，点该行 `重命名` 输入并 `保存`。
  6. 已登录态检查：新行 `已登录`；确认 `H\amp\secrets.json` 非空；可选 `测试连接` 验证 ACP 握手。区分 `托管 v0.13.0`（amp-acp）与登录凭据来源。
  7. 取消清理：记录账号数；再次 `添加账号`，等待态未授权前点 `取消`/X；确认弹窗关闭、账号数不变、无新增占位行、本次 `<H>` 删除；若 `provider-agent-auth/amp` 为空会自动移除（非空时保留）。已有账号与 `secrets.json` 保留。已有行 `重新登录` 后取消不改原账号。
  8. UI 检查：登录等待态/备用链接/`取消`、账号行注记与按钮换行；底部留白与视口矩阵同 1.3。记录账号弹窗的 `loginSharesCli === false` 前置引导提示，以及仅有托管 `amp-acp` 时点击 `添加账号` 的精准错误文案，便于评价易用性。
- **预期结果**：
  - **首次触发与自动弹页**：系统 `amp` 存在时，点击后等待态预期由官方 `amp login` 自行打开浏览器；Host 仅在捕获到 URL 时提供备用链接，不主动调用打开函数。10 秒无页面且无备用链接记不通过；若官方 CLI 只在终端打印 URL，界面应显示 `未弹出？重新打开`，手动打开成功记 `否（手动备用链接）`。
  - **缺少系统 `amp`**：即使托管 `amp-acp` 已安装（`托管 v0.13.0`）或配置了自定义路径，账号弹窗仍显示前置引导提示；点击 `添加账号` 立即进入失败态并显示精准错误（见下方边界），不进入等待态，不创建临时目录或占位账号。
  - **取消清理**：`login-cancel` 终止 `amp` 子进程并删除未提交 `<H>`（若父目录 `provider-agent-auth/amp` 为空会一并移除，非空时保留）；账号数不变、无占位账号；失败/超时 300 秒进入失败态且已清理。
  - **成功回跳**：CLI 退出 0 或标记出现后提交，登录弹窗自动关闭并尝试 `window.focus()`；账号弹窗显示成功提示，Host 投影 `acp-amp`。
  - **已登录态展示**：新行绿色 `已登录`、活动账号 `当前` + `acp-amp`，主行账号数 +1；本机同步 `本机登录` 与隔离账号互不覆盖。若 `amp` 登录成功但界面 `未登录`，检查 `H\amp\secrets.json` 实际路径并记录。
- **未安装 CLI 边界**：若系统没有 `amp`，即使托管 `amp-acp` 已安装（`托管 v0.13.0`）或配置了自定义路径，账号弹窗先显示前置引导提示，点击 `添加账号` 立即进入失败态并显示精准错误：`Amp 登录需要独立安装官方 amp CLI 并加入 PATH（托管包与自定义命令路径仅用于运行入口 amp-acp）。`，带 `重试`/`关闭`；不再误导填写自定义命令路径，不进入等待态，账号数不变、无临时目录/占位账号。应安装官方 `amp` 并加入 PATH 后重试。若系统 `amp` 存在但登录失败，错误会以登录等待态后的 `官方登录未完成…` 或超时文本显示。

---

### 2.10 Factory Droid（`factory-droid`，界面名称「Factory Droid」）

- **登录策略**：`cli-device`；运行 `droid login`。输出解析授权 URL 与设备码；`autoOpensBrowser=true`，预期 Droid CLI 自行打开浏览器设备授权页，插件不调用 Host 打开函数；捕获 URL 时提供 `未弹出？重新打开`。设备码显示在 `pah-loginCode` 并自动尝试复制，可点 `复制设备码`。CLI 退出 0 或鉴权标记出现后提交；取消/失败清理；超时 300 秒。
- **前置 CLI 与托管**：`droid`；托管 npm `droid@1.14.0`；系统 `droid`、`npx -y droid login` 或自定义命令路径可用。登录/启动子进程注入 `DROID_DISABLE_AUTO_UPDATE=true`、`FACTORY_DROID_AUTO_UPDATE_ENABLED=false`。托管来源由客户端面板管理。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\factory-droid\<accountId>`，注入 `HOME=H`、`USERPROFILE=H` 及上述静态变量。登录态标记为 `H\.factory\auth.json` 或 `H\.factory\config.json` 任一非空。本机/同步账号基准目录为 `%USERPROFILE%\.factory`（标记相对基准 `.factory/auth.json`、`.factory/config.json`），索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体**。若无 `Factory Droid` 行：`＋ 添加提供商` → 选择 `Factory Droid` → 确认客户端面板（必要时 `安装 v1.14.0` / `改用托管版…`）→ `添加并启用`，看到 `Factory Droid 已添加到智能体列表。` 后关闭。本机已有登录时记录自动出现的 `本机登录`。
  2. 点 `管理账号` 打开 `Factory Droid 账号`；确认客户端来源可用。
  3. 点击操作栏的 `添加账号`（账号弹窗不再有常驻备注输入框），出现 `登录 Factory Droid`。
  4. 观察 Droid CLI 是否自行打开浏览器设备登录页；弹窗应显示等待消息、设备码（如 `ABCD-1234`）与 `复制设备码`。若未自动弹页，点 `未弹出？重新打开`（若存在）并在浏览器输入弹窗设备码，用专用 Factory 测试账号完成授权。
  5. 等待 CLI 退出：登录弹窗自动关闭，`Factory Droid 账号` 弹窗显示 `已完成登录并添加账号「<公开标识或自动标签>」。`；新行绿色 `已登录`，若新行成为活动账号则带 `当前` 与 `acp-factory-droid`；主行账号数 +1。如需 `qa-droid-<日期>-<序号>` 备注，点该行 `重命名` 输入并 `保存`。
  6. 已登录态检查：新行 `已登录`；确认 `H\.factory\auth.json` 或 `H\.factory\config.json` 非空；可选 `测试连接`。
  7. 取消清理：记录账号数；再次 `添加账号`，在设备码出现后、浏览器完成授权前点 `取消`/X；确认登录弹窗关闭、账号数不变、无占位行、本次 `<H>` 删除；若 `provider-agent-auth/factory-droid` 为空会自动移除（非空时保留）。已有账号保留。已有行 `重新登录` 后取消不改原账号。
  8. UI 检查：设备码行、`复制设备码`、备用链接/`取消`、账号按钮与长备注在窄视口/150% 缩放下不裁切。
- **预期结果**：
  - **首次触发与自动弹页**：`autoOpensBrowser=true`；预期 `droid login` 自行打开浏览器；插件只在捕获到 URL 时显示备用链接。若浏览器未自动出现但设备码与 `未弹出？重新打开` 可用，记录 `否（手动备用链接）` 及完成情况；10 秒无页面且无备用链接记不通过。设备码出现后应自动尝试复制，手动点击后显示 `已复制`。
  - **取消清理**：`login-cancel` 杀子进程并删除未提交 `<H>`（若父目录 `provider-agent-auth/factory-droid` 为空会一并移除，非空时保留）；账号数不变、无占位账号；失败/超时 300 秒进入失败态（`重试`/`关闭`）且已清理。
  - **成功回跳**：CLI 退出 0 或标记出现后提交，弹窗自动关闭并尝试 `window.focus()`；账号弹窗显示成功提示，Host 投影 `acp-factory-droid`。
  - **已登录态展示**：新行绿色 `已登录`、活动账号 `当前` + `acp-factory-droid`，主行账号数 +1；`测试连接` 显示握手结果。同步 `本机登录` 与隔离账号互不覆盖；登录后界面仍 `未登录` 时记录实际标记路径与大小。
- **未安装 CLI 边界**：无可用 `droid` 时点 `添加账号` 直接失败：`未检测到 droid 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`，带 `重试`/`关闭`；账号数不变、无临时目录/占位账号。先安装托管版或系统 Droid、在操作栏 `自定义路径` 中保存有效路径；仅 npx 可用（`loginViaNpx === true`）时账号弹窗显示 1.1 的 npx 引导提示，首次下载耗时可能较长。

---

### 2.11 JetBrains Junie（`junie`，界面名称「JetBrains Junie」）

- **登录策略**：`cli-interactive`。插件**不启动** Junie 子进程、不解析 URL/设备码、不会自动打开浏览器；`login-flow-start` 先解析 CLI 可执行文件：缺失时立即拒绝（见下方边界），可解析时进入等待态，在弹窗中展示隔离环境下的终端登录命令与 `复制命令`，并每 600 ms 检查隔离目录的鉴权标记；检测到标记即提交账号并关闭弹窗。等待有 300 秒超时（错误 `官方登录超时（300 秒），请重试。`）。`取消` 删除临时目录，但插件没有子进程可终止，需 QA 自行结束另开终端中的 Junie 进程。
- **前置 CLI 与托管（重要例外）**：托管二进制锁定 `4100.5.0`（`https-only`，面板显示 `官方 HTTPS 下载`），`executables=['junie']`、`binNames=['junie']`。登录解析遵循 `resolveExternalLoginLaunch`：若配置了非空自定义路径，先按该路径解析（`source: custom`；路径为空或不可用时不回退到托管/系统）；否则按来源偏好选择托管版或系统 PATH 的 `junie`。当解析来源为托管版或自定义路径（`launch.source === 'managed' || launch.source === 'custom'`）时，`buildInteractiveLoginCommand` 会把命令自动解析为**带引号的绝对可执行文件路径**（及参数）并保留隔离环境变量前缀，无需 QA 手改命令，也不要求 `junie` 在 PATH；仅解析为本机 PATH 的 `junie`（`source === 'binary'`）时，命令保持短形式 `junie`，需要终端 PATH 可发现它。若解析为 `launch.source === 'missing'`（托管版与本机 `junie` 均未安装且未配置自定义路径），点击 `添加账号` 会立即报错，不进入等待态；先在客户端区点 `安装 v4100.5.0` 或配置有效自定义路径。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\junie\<accountId>`。弹窗命令始终带隔离环境变量前缀：Windows 为 `set "HOME=H" && set "USERPROFILE=H" && <可执行文件>`，macOS/Linux 为 `HOME="H" USERPROFILE="H" <可执行文件>`（路径用实际 `H`）。托管版/自定义路径时 `<可执行文件>` 是带引号的绝对路径（及参数），例如 `set "HOME=H" && set "USERPROFILE=H" && "C:\...\junie.exe"`；系统 PATH 来源时保持短命令 `junie`。登录态标记为 `H\.junie\auth.json` 或 `H\.junie\config.json` 任一非空；仅轮询这两个路径，不解析 CLI 输出。本机/同步账号基准目录为 `%USERPROFILE%\.junie`；索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. 先用 `where.exe junie`（Windows）或 `command -v junie`（macOS/Linux）记录本机 CLI 是否存在（仅作记录；托管版/自定义路径登录不再要求本机 PATH 中有 `junie`）。若本机与托管版都未安装，可先点客户端面板的 `安装 v4100.5.0`，或先验证「未安装 CLI 边界」的即时错误后再安装。
  2. **设置 → 提供商 → 智能体**。若无 `JetBrains Junie` 行：`＋ 添加提供商` → 选择 `JetBrains Junie` → 查看客户端面板（可点 `安装 v4100.5.0`，该托管版同时用于 ACP 与登录命令解析）→ `添加并启用`，看到 `JetBrains Junie 已添加到智能体列表。` 后关闭。本机已登录时记录自动出现的 `本机登录`。
  3. 点 `管理账号` 打开 `JetBrains Junie 账号`；确认操作栏有 `自定义路径`（已配置时 `修改路径`）与 `添加账号`，无常驻备注输入框。点 `添加账号`；若需要自定义备注，登录成功后点账号行 `重命名` 输入 `qa-junie-<日期>-<序号>` 并 `保存`。
  4. 出现 `登录 JetBrains Junie`，应显示：状态文本 `请在终端运行以下命令完成 JetBrains Junie 登录；检测到登录凭据后会自动添加账号。`；等宽命令块（含 `HOME`/`USERPROFILE` 与可执行文件命令——托管版/自定义路径时为带引号的绝对路径，系统 PATH 来源时为 `junie`）；`复制命令`；`取消`。此时**不**应期待任何浏览器自动弹页；确认无 `未弹出？重新打开`、无设备码。
  5. 点 `复制命令`（按钮短暂显示 `已复制`），打开一个与 DSH 进程分开的新终端，粘贴并执行命令。Windows 上弹窗给出的是 cmd.exe 语法（托管版/自定义路径示例：`set "HOME=<H>" && set "USERPROFILE=<H>" && "C:\...\junie.exe"`；系统 PATH 来源示例：`... && junie`），应粘贴到「命令提示符 (cmd)」；若使用 PowerShell，把环境变量前缀改写为 `$env:HOME='<H>'; $env:USERPROFILE='<H>'; `，再直接执行命令块中的可执行文件（带引号的绝对路径用 `& "C:\...\junie.exe"` 调用；短命令直接运行 `junie`）。macOS/Linux 弹窗给出 `HOME="<H>" USERPROFILE="<H>" "/path/to/junie"`（或短命令 `junie`），可在对应 shell 执行。在 Junie 的终端交互中完成 JetBrains 账号登录/授权；如果 Junie 自身打开浏览器，按它自己的提示操作并在表里注明这是 CLI 行为而非插件自动弹页。
  6. 保持在 DSH 窗口观察：Junie 写入 `H\.junie\auth.json` 或 `H\.junie\config.json` 且非空后的 600 ms 轮询内，`登录 JetBrains Junie` 弹窗自动关闭，账号弹窗出现 `已完成登录并添加账号「<公开标识或自动标签>」。`；新行绿色 `已登录`，若新行成为活动账号则带 `当前` 与 `acp-junie`，主行账号数 +1。必要时等待几秒后刷新/重开弹窗复查。
  7. 已登录态检查：新行 `已登录`；确认 `H\.junie\auth.json` 或 `H\.junie\config.json` 非空；可点 `测试连接` 验证 ACP。若 Junie CLI 已登录但界面仍 `未登录`，记录其实际凭据路径并与 H 下两个候选路径对照。
  8. 取消清理（需 CLI 可解析）：记录账号数；再次 `添加账号` 后不执行终端命令（或执行后未完成授权），点 `登录 JetBrains Junie` 的 `取消`/X。确认弹窗关闭、账号数不变、无占位行、临时 `<H>` 被删除，若父目录 `provider-agent-auth/junie` 为空会自动移除（非空时保留）；若另开的 `junie` 进程仍在运行，立即在该终端 `Ctrl+C` 或关闭窗口，并再次确认 H 未重新出现、账号未新增。已有账号和目录必须保留。
  9. UI 检查：命令块（含长绝对路径与环境变量）在 `1024×640` 与 150% 缩放下应自动换行，`复制命令` 与 `取消` 完整可见；账号行长备注与按钮不裁切，弹窗底部 24px 留白可见。
- **预期结果**：
  - **首次触发与自动弹页**：不适用自动网页。CLI 可解析时，点 `添加账号` 后应直接出现上述终端命令弹窗（托管版/自定义路径下命令自动包含带引号绝对路径）；不显示备用链接或设备码（由插件设计决定）。若界面出现自动打开的浏览器页，属于 Junie CLI 自行行为，记录为终端流程中的观察，不计入插件自动弹页；表格该列填 `不适用（终端命令）`。
  - **缺少 CLI 即时提示**：解析为 `launch.source === 'missing'`（本机 PATH 无 `junie`、托管版未安装且未配置自定义路径）时，点击 `添加账号` 立即进入失败态并显示 `未检测到 junie 可执行文件，请先点击上方「安装」获取托管版，或安装官方 CLI 后重试。`，带 `重试`/`关闭`；不进入等待态、不空等 300 秒，账号数不变、无占位行、无临时目录残留。
  - **取消清理**：`取消`/X 发送 `login-flow-cancel`，后端删除本次未提交 `<H>`（若父目录为空会一并移除），返回 `已取消官方登录。`；账号数不变、无占位行。由于没有子进程，QA 必须自行结束终端 Junie；未结束的 CLI 可能在之后重新生成目录，需以最终目录和账号列表是否变化为准记录。
  - **成功回跳**：无浏览器回跳；标记出现后 600 ms 轮询内登录弹窗自动关闭，`JetBrains Junie 账号` 显示成功提示；Host 投影 `acp-junie`。若 300 秒内未完成终端登录，弹窗进入失败态 `官方登录超时（300 秒），请重试。`，临时目录清理，带 `重试`/`关闭`。
  - **已登录态展示**：新行绿色 `已登录`、活动账号 `当前` + `acp-junie`，主行账号数 +1；`测试连接` 可选。若只在终端完成登录但 H 下无两个候选文件（例如 CLI 写到别处），不会自动提交账号；把实际路径记入已登录态识别问题。
- **未安装 CLI 边界**：当解析为 `launch.source === 'missing'`（本机 PATH 无 `junie`、托管版未安装且未配置自定义路径）时，点击 `添加账号` 立即进入失败态并显示精准提示：`未检测到 junie 可执行文件，请先点击上方「安装」获取托管版，或安装官方 CLI 后重试。`，带 `重试`/`关闭`；不再进入等待态或空等 300 秒。账号数不变、无占位行、无临时目录残留（父目录为空时一并移除）。在客户端区点 `安装 v4100.5.0` 或配置有效自定义路径后重试；托管版/自定义路径登录时，弹窗命令已自动解析为带引号的绝对路径，无需手改命令或依赖 PATH。若解析为本机 PATH 的 `junie`（`source === 'binary'`），命令仍为短形式 `junie`，终端 PATH 必须可发现它。若在操作栏填写了非空但不可用的自定义路径，解析来源为 `custom` 且 `cliPresent: false`，不会触发 `missing` 即时错误；验证该边界前先清空自定义路径并保存。

---

### 2.12 Muse Code（`muse-code`，界面名称「Muse Code」）

- **登录策略**：`cli-device`；运行 `muse login`（解析到 `muse-code` 时为 `muse-code login`）。解析输出中的 URL 与设备码；`autoOpensBrowser=false`，Host 首次捕获 URL 时调用 `openSystemBrowser`；前端自动尝试复制设备码并显示 `复制设备码`。CLI 退出 0 或鉴权标记出现后提交；取消/失败清理；超时 300 秒。
- **前置 CLI 与托管**：`executables`/`loginCli` 为 `muse`、`muse-code`；托管二进制 `1.4.14`（SHA-256，面板标注 `SHA-256 校验`；Meta 官方分发 `muse-aarch64`/对应平台包）；系统 `muse`/`muse-code`、自定义命令路径可用（同名共享，因此登录沿用当前来源）；无 `npx` 回退。启动环境注入 `MUSE_EXPERIMENTAL_ACP=on`。
- **隔离环境变量与鉴权落盘**：隔离账号 `H = $DSH_HOME\provider-agent-auth\muse-code\<accountId>`，注入 `HOME=H`、`USERPROFILE=H`、`XDG_CONFIG_HOME=H\.config` 以及 `MUSE_EXPERIMENTAL_ACP=on`。登录态标记为以下任一非空：`H\.config\muse\auth.json`、`H\muse\auth.json`、`H\.muse\auth.json`、`H\.muse\config.json`。本机/同步账号基准目录在代码中为 `%USERPROFILE%\.config\muse`，候选标记相对该基准按上述相对路径拼接；若官方 Muse CLI 实际把凭据放在 `~/.muse` 等位置而本机账号显示未登录，请把实际路径与现象记入已登录态识别问题。索引在 `$DSH_HOME\provider-external-agents.json`。
- **逐点击操作**：
  1. **设置 → 提供商 → 智能体**。若无 `Muse Code` 行：`＋ 添加提供商` → 选择 `Muse Code` → 查看客户端面板（必要时 `安装 v1.4.14` / `改用托管版…`）→ `添加并启用`，看到 `Muse Code 已添加到智能体列表。` 后关闭；本机已登录时记录自动出现的 `本机登录`。
  2. 点 `管理账号` 打开 `Muse Code 账号`；确认客户端来源为 `托管 v1.4.14`、`本机 v…` 或有效 `自定义路径`（`未安装` 时先安装/接管）。
  3. 确认系统默认浏览器可登录或切换测试账号；点击操作栏的 `添加账号`（账号弹窗不再有常驻备注输入框），出现 `登录 Muse Code`。
  4. 观察默认浏览器是否自动打开 Meta/Muse 设备授权页；弹窗应显示等待消息、设备码（如 `ABCD-1234`）与 `复制设备码`。若未自动弹页，点 `未弹出？重新打开`；若剪贴板未自动写入，点 `复制设备码` 后粘贴到官方页面，用专用测试账号完成授权。
  5. 等待 CLI 退出：登录弹窗自动关闭，`Muse Code 账号` 弹窗显示 `已完成登录并添加账号「<公开标识或自动标签>」。`；新行绿色 `已登录`，若新行成为活动账号则带 `当前` 与 `acp-muse-code`，主行账号数 +1。如需 `qa-muse-<日期>-<序号>` 备注，点该行 `重命名` 输入并 `保存`。
  6. 已登录态检查：新行 `已登录`；确认 H 下四个候选标记至少一个非空；可选 `测试连接` 验证 ACP 握手。界面仍 `未登录` 时记录实际文件位置。
  7. 取消清理：记录账号数；再次 `添加账号`，在设备码出现后、未授权前点 `取消`/X；确认弹窗关闭、账号数不变、无新增占位行、本次 `<H>` 被删除；若 `provider-agent-auth/muse-code` 为空会自动移除（非空时保留）。已有账号保留。已有行 `重新登录` 后取消不改原账号。
  8. UI 检查：设备码行、`复制设备码`、备用链接/`取消`、账号标签与多按钮在窄视口和 150% 缩放下不裁切；长消息/错误文本换行。
- **预期结果**：
  - **首次触发与自动弹页**：`autoOpensBrowser=false`；Host 从 `muse login` 输出捕获首个 URL 时调用 `openSystemBrowser(url)`，预期默认浏览器自动出现官方设备登录页；`browserOpened=true` 时消息为 `已在浏览器中打开登录页，请输入下方设备码完成授权。`，否则为 `请在官方登录页输入下方设备码完成授权。`。界面应显示 `未弹出？重新打开`（捕获 URL 时）与设备码；设备码首次出现应自动尝试复制，手动点击后为 `已复制`。10 秒无页面且无备用链接记不通过。
  - **取消清理**：`login-cancel` 杀子进程并删除未提交 `<H>`（若父目录 `provider-agent-auth/muse-code` 为空会一并移除，非空时保留）；账号数不变、无占位行；失败/超时 300 秒进入失败态（`重试`/`关闭`）且临时目录已清理。
  - **成功回跳**：CLI 退出 0 或标记出现后提交，弹窗自动关闭并尝试 `window.focus()`；账号弹窗显示成功提示，Host 投影 `acp-muse-code`。
  - **已登录态展示**：新行绿色 `已登录`、活动账号 `当前` + `acp-muse-code`，主行账号数 +1；隔离账号标记路径如上；同步 `本机登录` 独立保留。若本机 CLI 登录态因路径不一致未同步，在第三部分写明实际路径与「本机 CLI 状态」。
- **未安装 CLI 边界**：无可用 `muse`/`muse-code` 时点 `添加账号` 直接失败：`未检测到 muse / muse-code 可执行文件，请先安装官方 CLI 或填写自定义命令路径。`，带 `重试`/`关闭`；账号数不变、无临时目录/占位账号。先通过客户端面板 `安装 v1.4.14` / `改用托管版…` 或安装官方系统 CLI、在操作栏 `自定义路径` 中保存有效路径后重试。

---

## 三、实机验证结果与易用性评价总表

> **2026-12-29 后续变更说明**：已根据用户要求撤销无痕浏览器强制隔离（恢复使用系统默认浏览器）并新增全提供商重复账号检测、临时目录清理与弹窗提醒（`ACCOUNT_ALREADY_EXISTS`）；下表为变更前 `grok-qa` 对旧无痕方案的独立复核基线，其中问题 #2（无痕窗口目视验证）已随方案变更关闭。此后已落地 6 项体验修复：统一 `AddProviderDialog` 的 Antigravity / Grok 紧凑卡片并支持「管理账号」直达；CodeBuddy 弹窗标题展示所选登录方式；修正 Amp 双二进制的引导提示与报错；Junie 自动解析托管版/自定义路径的带引号绝对路径命令并增加缺失前置的即时报错；Grok `authFilePresent` 统一为 `size > 0`；新增 `npx` 引导提示并在清理后自动移除空父目录。同时移除「添加账号」/「保存路径」按钮前的常驻输入框：外部 10 家与 Antigravity 账号弹窗不再常驻路径或备注输入框，路径由 `自定义路径`/`修改路径` 按需展开，CodeBuddy 在方式选择页提供可选 `账号备注（可选）`，其余登录后通过账号行 `重命名` 设置备注。下方 `grok-qa` 历史基线评分与逐行记录保持原样；其中问题 #4（空父目录）、#6（Amp 引导与报错）与 #7（Junie 托管命令与缺失前置提示）已在后续变更中修复。

> **实测记录（grok-qa 独立验收）**：以下为 `grok-qa`（`acp-grok/grok-4.7`）独立验收报告的实填结果；未提交凭据的项保留「未执行」或「阻塞」，未改写为通过。  
> **表头记录**：日期 `2026-12-29`；操作人 `test-suite 探针 + grok-qa（acp-grok/grok-4.7）独立复核`；DSH 活跃 GUI `http://127.0.0.1:58976`（0.3.0-rc.5，受平台权限边界未做桌面点击）；仓库 `d5afef286cd1edcc2f7ec1b4d3a8dba88f57e6a3`（工作区未提交，插件 `0.4.2`）；操作系统 `Windows x64`（系统缩放未测）；无痕候选 `Microsoft Edge`（`--inprivate`，探针设 `DSH_PROVIDER_HUB_NO_BROWSER=1` 未弹窗）；UI 浏览器 `Playwright Chromium 161.0.8219.4`（`1280×820` 与 `420×740`）；`DSH_HOME=C:\Users\Administrator\.dsh`（三份真实账号库 mtime 不变）。  
> **DSH 平台权限边界与验收范围**：DSH 拒绝委托子代理调用需人工确认的 `cua.getApp` / `edit` / `execute`，因此未在活跃窗口 `http://127.0.0.1:58976` 做桌面点击与打字，UI 验收由 Playwright Chromium 161.0.8219.4 在 `1280×820` 与 `420×740` 两视口完成 `252/252` 检查与 `62/62` 几何审计（`issueCount=0`），但手册 1.3 的 `1440×900` / `1280×720` / `1024×640` 及 `125%` / `150%` 缩放仍缺；输入框闪烁由 vitest `architecture.spec.ts` + `agent-control-flicker.spec.ts` `7/7` 通过验证（`architecture.spec.ts` 6/6 + `agent-control-flicker.spec.ts` 1/1），未在活跃窗口实机打字；多账号负载均衡覆盖 12 家 Agent 与 ChatGPT OAuth，不覆盖 `llm-pi-ai` API Key 模型路由。

| 提供商 | 本机 CLI 状态 | 首次自动弹页 | 无痕/独立账号隔离 | 已登录态识别 | 取消零占位 | UI 零裁切 | 易用性评分（1-5） | 流程是否简单易用及实测问题 |
|---|---|---|---|---|---|---|---|---|
| Antigravity（`google-ai-plan`） | 通过：系统 `agy.exe` 1.6.4（`%LOCALAPPDATA%\agy\bin`）；托管未装；锁定 1.6.4；conflict=system-installed | 插件侧通过：空目录 login-start 427 ms 拿到 accounts.google.com 且 redirect 为 `http://localhost:63160/auth/callback`，browserOpened 标志为 true。trace opened=false（NO_BROWSER=1），没有肉眼窗口 | 通过（参数）：Edge `--inprivate`；shim `rundll32.exe` 在临时 google-* 目录。未观察到真实无痕窗口是否复用旧 Cookie | 未执行：没有完成 Google 同意；没有新账号落盘；没有做退出后的反向检查 | 通过（账号行）：取消后 phase=idle，账号 0，residualEntryCount=0。空的 `.dsh-provider-google-accounts` 根目录可能仍留在临时 HOME | 通过（仅 1280×820 与 420×740）：账号弹窗、登录弹窗、开关打开态 issueCount=0。登录弹窗无大号主链接、无授权码输入框。未做 1440/1024 与 125%/150% 缩放 | 4 | 登录本身是这 12 家里最短的：空目录自动拿到带 localhost 回调的 Google URL，界面只留小号「未弹出？重新打开」和取消。痛点：本轮没有真正打开无痕窗；添加提供商面板几乎只有标题和取消；取消后空父目录可能留下；未完成第三方登录，不能给 5 分 |
| Grok Build（`grok-build`） | 通过：系统 `C:\Users\Administrator\.grok\bin\grok.exe`，版本 grok 1.0.116 (d45bc0d81417)；托管未装；锁定版 1.0.90；conflict=system-installed。界面显示「本机 v1.0.116 / 改用托管版 v1.0.90」 | 未执行真实 CLI 弹页。夹具登录弹窗显示设备码 GROK-7788 且「已复制」；该检查的 openCalls 为空数组，不能当成浏览器已打开 | 未在真实浏览器验证。负载均衡按账号 home 隔离；`auth.json` 必须非空（size>0）才算就绪，空文件不进轮询 | 未执行：没有提交设备码，没有新的 auth.json | 夹具通过：取消前后服务端账号数都是 2，DOM 行数 2。不是本机 grok 进程的真实取消 | 通过（仅两视口）：账号弹窗、登录弹窗、开关打开态 issueCount=0。设备码、已复制、小号备用链接、取消都完整。添加面板里的本机路径完整可见 | 4 | 设备码自动复制，比手工粘贴少一步，仍要在官网输入设备码，所以不是 5 分。痛点：本机 1.0.116 与锁定托管 1.0.90 不一致；空的 auth.json 不参与负载均衡；添加提供商面板直接镶进整个账号列表和开关，和 Antigravity 的空面板不是同一套交互；真实登录未做 |
| CodeBuddy / WorkBuddy Code（`codebuddy`） | 通过：托管 npm 2.185.0，node.exe 拉起，cliPresent 与 loginCliPresent 均为 true；策略 acp-auth；本机已启用 | 插件侧通过：四种方式都进入 waiting 且 error 为空。耗时 internal 2527 ms、external 2339 ms、iOA 2581 ms、selfhosted 2583 ms。官方 URL 均命中，trace opened=false | 通过（参数）：$BROWSER=node + `--import browser-open.js`，检测为 Edge `--inprivate`。取消前临时 home 写出 sessions/logs/projects（约 25–30 个条目），取消后账号目录为 0。空父目录 `provider-agent-auth/codebuddy` 保留。真实无痕窗未打开 | 通过（只读正向）：真实 acct-1，标记文件名 `Tencent-Cloud.coding-copilot.info`，5542 字节，authPresent true；未读内容；未做退出登录后的反向检查。真实 store mtime 不变 | 通过（账号行）：四种方式取消后快照账号数 0，临时账号目录条目 0。空父目录仍在 | 通过（仅两视口）：添加面板显示托管 v2.185.0；方式选择与 external 等待态 issueCount=0。420 宽度上路径换行，开关与「移除提供商」可见。等待弹窗没有写出当前登录方式 | 3 | 四种方式都能进入等待并拿到官方 URL，已有账号能被识别。痛点：等待页不重申方式；selfhosted 的 URL 主机仍是 www.codebuddy.ai，没有企业域；iOA 的 authUrl 约 917 ms 才出现；取消后空父目录留下；微信/Google/GitHub 都没有真的登完 |
| GitHub Copilot（`github-copilot`） | 阻塞：发现结果是 npx.cmd，cliPresent true，loginCliPresent false；锁定 1.0.114 未安装；本机没有 `copilot` 登录可执行文件；未启用；0 账号 | 未执行真实 CLI。策略 cli-device，autoOpensBrowser false。夹具弹窗显示设备码 ABCD-1234 且已复制；失败后重试仍用原标签，新码 WXYZ-5678 自动复制，没有回传临时账号 id | 未在真实浏览器验证。隔离变量设计为 COPILOT_HOME；本机没有可登录的 CLI，隔离没有被跑到 | 未执行：0 账号，没有正向或反向样本 | 夹具通过：取消后服务端账号仍为 2，DOM 行数 2。不是本机 copilot 进程 | 通过（仅两视口的添加面板与登录弹窗）：等待、失败、重试三态 issueCount=0。无大号主链接 | 2 | 夹具里的设备码界面清楚，重试不会把临时账号 id 再发出去。本机无法推进：npx 只表示能找到 npx，登录二进制不在，点添加账号会走到「未检测到 copilot」。要先装官方 CLI。没有真实设备授权 |
| Kiro CLI（`kiro`） | 阻塞：platformSupported false；注册表 3.0.0 只有 darwin/linux 包，没有 windows-x86_64；launchSource missing；解析名 kiro-cli.exe；cliPresent 与 loginCliPresent 均为 false | 未执行。策略 cli-browser，autoOpensBrowser true，但本机没有可执行文件 | 未执行。设计为 KIRO_HOME | 未执行：0 账号 | 未执行 | 仅添加面板：desktop 与 compact 的 add-kiro issueCount=0，图标可见，文案为「未安装 / 安装 v3.0.0」。没有账号弹窗或登录弹窗截图 | 1 | Windows 上没有托管包，本机也没有 kiro-cli。界面仍提供「安装 v3.0.0」，按下去不会得到 Windows 二进制。这一家在本机不可用 |
| Devin CLI（`devin`） | 未安装：platformSupported true，锁定 3000.14.30821，Windows 有托管 zip；本机 launchSource missing，devin.exe 不在，cliPresent 与 loginCliPresent 均为 false；未启用 | 未执行。策略 cli-browser，autoOpensBrowser true | 未执行。设计为 XDG_DATA_HOME / Windows APPDATA | 未执行：0 账号 | 未执行 | 仅添加面板：两视口 issueCount=0，文案「未安装 / 安装 v3000.14.30821」。无账号/登录弹窗 | 2 | 包存在，本机没装，登录流程没有跑。装完之前谈不上简单易用。没有真实浏览器登录 |
| Qoder CLI（`qoder`） | 通过：托管已装，锁定 1.1.92，解析为 node.exe，cliPresent 与 loginCliPresent 均为 true；未启用；0 账号 | 未执行真实弹页。策略 cli-browser，autoOpensBrowser true。NO_BROWSER=1，没有窗口 | 未在真实浏览器验证。隔离设计为 home 下 `.qoder` | 未执行：0 账号 | 未执行 | 仅添加面板：两视口 issueCount=0，图标可见。无账号/登录弹窗 | 3 | CLI 已经在，理论上点添加账号应该自动开浏览器。本轮没有把页面打开，也没有登录成功，所以不能按「一次完成」给分 |
| Auggie CLI（`auggie`） | 阻塞：launchSource npx，cliPresent true，loginCliPresent false；锁定 0.37.0 未以登录 CLI 形式存在；未启用；0 账号 | 未执行。策略 cli-browser，命令 `auggie auth login`，autoOpensBrowser true；登录二进制不在 | 未执行。隔离设计为 home 下 `.augment` | 未执行：0 账号 | 未执行 | 仅添加面板：两视口 issueCount=0。无账号/登录弹窗 | 2 | 和 Copilot 同类：npx 能被数成「CLI 在」，登录可执行文件并不在。没有真实登录 |
| Amp（`amp`） | 阻塞：运行二进制 amp-acp.exe 缺失（锁定 0.13.0，未装）；登录另要系统里的 `amp`（loginCli 为 ['amp']，loginCommandText 为 `amp login`），本机也没有；loginCliPresent false | 未执行。策略 cli-browser，autoOpensBrowser true；两个二进制都不在 | 未执行。隔离设计为 XDG_DATA_HOME，标记 secrets.json | 未执行：0 账号 | 未执行 | 仅添加面板：两视口 issueCount=0，文案为未安装。无账号/登录弹窗 | 2 | 登录不走 amp-acp，而走另一个独立的 `amp login`。只装托管包仍然登不上。本机两个都没有，流程没有开始 |
| Factory Droid（`factory-droid`） | 阻塞：launchSource npx，cliPresent true，loginCliPresent false；锁定 droid 1.14.0 未以登录 CLI 形式存在；未启用；0 账号 | 未执行。策略 cli-device，命令 `droid login`，autoOpensBrowser true；登录二进制不在 | 未执行。隔离设计为 home 下 `.factory` | 未执行：0 账号 | 未执行 | 仅添加面板：两视口 issueCount=0。无账号/登录弹窗 | 2 | 同 Copilot/Auggie：npx 回退不等于登录 CLI 已安装。设备码流程没有在本机跑通 |
| JetBrains Junie（`junie`） | 未安装：platformSupported true，锁定 4100.5.0，Windows 有托管 zip；本机 junie.exe 缺失，cliPresent 与 loginCliPresent 均为 false；未启用 | 不适用：策略 cli-interactive，autoOpensBrowser false。登录不弹页，界面要求在终端运行 `junie`，再轮询凭据文件 | 未执行。隔离设计为 home 下 `.junie` | 未执行：0 账号 | 未执行。源码上取消会删临时 home；若终端里的 junie 进程还在，目录可能被再次写出。本轮没有跑这个过程 | 仅添加面板：两视口 issueCount=0。无账号/登录弹窗 | 2 | 即使装上托管包，登录仍是纯终端命令，不是自动弹页。本机连二进制都没有，流程没有开始。按 1.7 口径，必须回终端就不是 4 分以上 |
| Muse Code（`muse-code`） | 未安装：platformSupported true，锁定 1.4.14，Windows 有托管二进制 URL；本机 muse.exe 缺失，cliPresent 与 loginCliPresent 均为 false；未启用 | 未执行。策略 cli-device，autoOpensBrowser false（不像浏览器策略那样自动弹页） | 未执行。隔离设计为 home 下 `.config/muse` | 未执行：0 账号 | 未执行 | 仅添加面板：两视口 issueCount=0。无账号/登录弹窗 | 2 | 包可以装，本机没装。登录是设备码且不自动弹浏览器，比 Antigravity/CodeBuddy 多一步。没有真实设备授权 |

### 问题记录补充（每条问题另起一行）

| 编号 | 提供商 | 复现步骤（精确到点击/环境） | 实际现象（错误文本/退出码/路径） | 期望结果 | 证据 | 严重度 |
|---|---|---|---|---|---|---|
| 1 | 全部 | 委托子代理调用 `cua.getApp` 点击活跃 DSH 窗口 | DSH 拒绝需人工确认的 `execute`；活跃桌面窗口未执行点击 | 如实记录平台权限边界 | `grok-qa` 独立验收报告 1.6 | 过程限制（非产品缺陷） |
| 2 | 无痕路径 | 本机探针设 `DSH_PROVIDER_HUB_NO_BROWSER=1` | browser trace `opened` 全为 `false`；插件返回 `browserOpened: true` 仅代表捕获到 URL | 另做允许实际拉起窗口的目视核验，或在手册写明未目视 | 浏览器选择与参数探针记录 | 验收缺口 |
| 3 | CodeBuddy `selfhosted` | 临时目录启动 `methodId=selfhosted`（未传企业域名） | `authUrl` 主机为 `www.codebuddy.ai`，与 `external` 相同 | 企业域名登录应指向企业主机，或在手册写明本次未提供企业域 | `codebuddy` 4 方式实测响应 | 功能未证实 |
| 4 | CodeBuddy / Antigravity | 取消登录流程 | 账号子目录与文件已清空，但空父容器目录（`provider-agent-auth/codebuddy`、`.dsh-provider-google-accounts`）保留 | 若口径是严格零残留，应说明空父容器目录行为 | 取消后目录检查记录 | 低 |
| 5 | Kiro CLI | Windows 打开「＋ 添加提供商」选中 Kiro CLI | 面板显示「未安装 / 安装 v3.0.0」，但注册表无 `windows-*` 分发包、`platformSupported=false` | Windows 上不提供必败安装按钮，明确提示 Windows 暂不支持托管 | `plugin/agent-clients.js` Kiro 分发定义 | 高（Windows 不可用） |
| 6 | Amp | 检查 Amp 规格与登录流程 | ACP 运行使用 `amp-acp`，登录却需要独立系统命令 `amp`（`amp login`） | 界面明确提示需独立安装 `amp` 二进制，仅装托管包不够 | `plugin/external-agents.js` `amp.loginCli` | 中 |
| 7 | JetBrains Junie | 检查 Junie 规格与登录流程 | `cli-interactive` 不弹浏览器，需在终端手动运行 `junie` | 手册保持该说明，不写成自动弹页 | `plugin/external-agents.js` `junie.loginFlow` | 中（易用性） |
| 8 | UI 视口矩阵 | 对照手册 1.3 要求 | Chromium 几何审计仅测 `1280×820` 与 `420×740`（252/252 通过，62 audits `issueCount=0`） | `1440×900`、`1280×720`、`1024×640` 与 `125%`/`150%` 系统缩放待补测 | Playwright Chromium UI 审计结果 | 验收缺口 |
| 9 | 输入框权限按钮防闪烁 | 活跃窗口输入验证 | 仅 vitest 单测通过（`architecture.spec.ts` 6/6 + `agent-control-flicker.spec.ts` 1/1），未在活跃 `:58976` 输入框实机键入 | 手册写明「单测与构建产物通过，活跃桌面打字待人工实测」 | `dsh-acp-adapter` vitest 与 `lib/client.js` 核验 | 验收缺口 |
| 10 | `llm-pi-ai` 模型提供商 | 检查 `account-balancer.js` 与 `client.js` `LLM_NS` | 多账号新会话负载均衡覆盖 12 家 Agent 与 ChatGPT 订阅（OAuth），不覆盖 `llm-pi-ai` API Key 模型路由 | 手册写清适用范围边界，不表述为已覆盖全部模型提供商 | `plugin/account-balancer.js`、`plugin/client.js` | 说明项 |
