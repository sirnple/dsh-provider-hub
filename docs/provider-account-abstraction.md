# 设计稿：统一 Provider、Account 与接入驱动

状态：**部分被取代。** 模型提供商内部的 Provider/Account/AuthBinding 分层仍有效；其中将 `antigravity-acp` 作为模型 Provider、外部会话账号及 Agent 工具桥的部分不再采用。ACP 改为独立 Agent Provider 组件，见 [agent-provider-design.md](agent-provider-design.md)。

## 1. 结论

可以保留 **Provider** 作为用户管理的一行配置，也不需要修改 DSH 核心。需要改变的是：Provider 不等于一条 `llm-pi-ai` 路由，Account 也不等于一个 DSH credential `ref`。

统一后：

1. **Provider**：用户命名的模型来源，有唯一 `driver`，拥有零到多个账号。类型由 `driver` 判别，不再另设可与驱动矛盾的 `kind`。
2. **Account**：可独立选择、测试、计量的授权身份，永久键是 `account.id`。
3. **AuthBinding**：账号如何取得授权。API Key、OAuth bundle、pi-ai 自管登录、外部 CLI 会话是不同绑定，不是同一种字符串。
4. **ProviderDriver**：封装配置校验、账号绑定、适配器生命周期、身份、额度及可选的换号能力。业务代码和页面只消费驱动返回的视图。

运行时仍只有两种形态：`llm-pi-ai` 路由，或插件向 `ctx.llm.registerAdapter()` 注册的原生 `LlmAdapter`。ACP 走后者，可以承担 DSH 主会话推理；DSH 保留主 Agent Loop、工具声明、审批、子 Agent 和上下文。抽象不改变这一事实。

## 2. 评审后撤回或修正的设计

`grill` 找到以下问题，r1 相应结论作废：

- **ACP 记录不能直接写进旧 `providers[]`。** 安装版本旧 Config 要求每个账号有字符串 `ref`；缺少 `ref` 会让整个数组校验失败，连原有 API Key Provider 都无法读取。旧客户端保存数组时还会重建 `{id,label,ref}`，丢掉新增字段。
- **账本不能原地换主键。** 旧版会按 `ref` 裁剪并覆写 `usage.json`，删除新键行；旧版继续记的 `ref` 行会在再次升级时与新行重复；默认 ref 会复用，动态按 ref 映射会把被删账号的历史挂到新账号。
- **pi-ai 的在途调用使用开始时快照。** 换号不会改变已经进入执行的调用。监听器在 adapter `prepareCall` 之前读到的 ref 不一定是这次调用实际使用的 ref，因此不能仅靠统一账本就宣称竞态下归因准确。
- **`LlmAdapter` 不只有四方法。** 还必须遵守 `prepareCall`、`providerRetryPolicy` 和 `registerAdapter().replace()` 的契约；同一 adapter 实例还承载 DSH 的 `replayState` 连续性。按账号拆 adapter 实例会丢失会话重放数据。
- **ACP 登录状态和额度有官方命令。** `agy 1.6.1` 提供 `login --status`、`usage --json`、`logout`。不能把 `session/new` 失败一律翻译成未登录，也不能把模型列表非空当成真实推理可用，或声称没有额度接口。
- **自动换号能力必须由驱动声明。** 旧实现只按账号数进入换号；原生 OAuth 路由没有可写的 pi-ai profile，因此该路径实际上没有得到服务。统一入口不能再作这种推断。
- **pi-ai 有自管认证。** 没有 `apiKeyEnv` 的路由可能由 pi-ai 自己解析 OAuth 或环境。为它编造 ref 并写入 `apiKeyEnv` 会改变原行为。首版只自动纳管显式存有 API Key 的账号；pi-ai 自管路由单列为未托管来源。

以下章节给出修订后的目标设计。

## 3. 领域模型

```ts
type ProviderRecord = PiAiProvider | NativeHttpProvider | AcpProvider

interface ProviderBase {
  id: string                    // 两个存储面之间也唯一；同时作为 DSH route id
  name: string
}
interface PiAiProvider extends ProviderBase {
  driver: 'pi-ai'
  config: { catalog: boolean; api?: string; baseURL?: string; models?: ModelSpec[]; balanceKind?: string }
  accounts: AccountRecord[]
}
interface NativeHttpProvider extends ProviderBase {
  driver: 'grok-build' | 'chatgpt' | 'gemini-oauth'
  config: DriverOwnedHttpConfig
  accounts: AccountRecord[]
}
interface AcpProvider extends ProviderBase {
  driver: 'antigravity-acp'
  config: AntigravityConfig         // executable, poolSize, idleMinutes, timeouts, bridge limits
  accounts: ExternalAccountRecord[] // 首版恰好一个
}

interface AccountRecord {
  id: string                    // 在 Provider 内永久唯一；重登、换 Key 不变
  label: string                 // 用户数据，不用观察到的邮箱或档位覆盖
  auth: AuthBinding
}
interface ExternalAccountRecord extends AccountRecord {
  auth: { type: 'external-session'; owner: 'antigravity-cli' }
}

type AuthBinding =
  | { type: 'dsh-secret'; ref: string; format: 'api-key' }
  | { type: 'dsh-secret'; ref: string; format: 'oauth-bundle' }
  | { type: 'pi-ai-discovery' } // pi-ai 自管，只读；本插件不存储、不覆盖其凭据
  | { type: 'external-session'; owner: 'antigravity-cli' }
```

约束：

- `auth` 只描述授权从哪里来，不含 API Key、访问令牌或授权码。
- 首版外部会话只有官方程序默认登录这一个实例，**全局最多一个 ACP Provider**。`owner` 已足够定位；不增加不会执行的 `locator/profile` 字段。第二个 ACP Provider 在注册表层校验失败，不启动第二套 worker 池。
- 外部会话账号 id 固定为驱动定义的稳定 id（如 `agy-default`），不随二进制更新或重新登录变化。
- Provider `id` 直接作为 DSH route id；不允许两个 Provider 共用 id。首版不提供同一驱动的多实例别名。

## 4. 存储分层与回滚

旧 Config 和旧客户端的限制作用于整个旧 `providers[]` 数组，所以新类型不写进该数组。

| 存储面 | 内容 | 谁写入 |
|---|---|---|
| 旧设置 `provider-accounts.providers`、`failover`、`compaction` | 现有 pi-ai、Grok、ChatGPT、Gemini 记录，保持旧形状 | 当前/旧插件均可读写 |
| 新扩展仓库 `$DSH_HOME/storages/provider-accounts/providers.v2.json` | 不适合旧 schema 的 Provider，首版为 `antigravity-acp` | 新 Host 仓库层独占；原子写、保留上一版本备份 |
| 新用量 `$DSH_HOME/storages/provider-accounts/usage.v2.json` | 统一账本与账号级观察缓存 | 新 Host 账本层独占 |

- 读模型把旧设置规范化和扩展仓库合并成 `ProviderRecord[]`，业务代码只消费统一模型。
- 旧驱动的写回继续走旧设置；不要为了统一而把旧 Provider 搬到新文件。新驱动写扩展仓库。客户端经 Host 视图/命令接口管理扩展 Provider，不能经 `remote.settings.mutate(['providers'])` 写它。
- 页面合并显示两类 Provider；未知 `driver` 的新记录原样保留并显示“需要更新插件”，不能丢弃。旧插件完全不读扩展文件，因此降级后原有 Provider 继续正常加载。
- ACP 配置从当前顶层 `provider-accounts.antigravity` 首次启动新版本时读取并写入扩展仓库，记录迁移来源，旧键不立即删除。**扩展仓库一旦存在，`antigravity-acp` 的配置只以它为准，旧扁平键仅作迁移来源并被忽略**；新 Host 在读同一配置时不会同时启动两套 adapter/worker。若降级到只认扁平键的过渡版本，旧版的修改不会自动回灌 v2；重新升级仍使用 v2。旧扁平键保留为迁移资料，至少保留到 v2 发布后的一个稳定小版本，之后只能由显式清理或版本迁移移除，不能在首次升级时静默删除。

## 5. ProviderDriver 与适配器生命周期

驱动注册表按 `driver` 注册对象；页面不按 id 判断行为。

```ts
interface ProviderDriver {
  id: ProviderRecord['driver']
  singleton?: boolean
  configSchema: ConfigSchema
  bind(ctx, host): Promise<RouteBinding>
  observeActiveAccount(ctx, provider): Promise<string | undefined>
  inspectAccount(ctx, provider, account, signal?): Promise<AccountObservation>
  actions(ctx, provider, account): AccountAction[]
  perform(ctx, provider, account, action, input): Promise<ActionResult>
  probeQuota?(ctx, provider, account): Promise<QuotaObservation>
  chooseFailoverAccount?(ctx, provider, failedAccountId): Promise<AccountRecord | undefined>
  attemptAccounting?: 'exact' | 'best-effort' | 'unavailable'
}
```

### 5.1 DSH 契约

原生 `LlmAdapter` 必须保留 DSH 定义的完整契约，包括 `providerInfo`、`listModels`、`resolveModel`、`prepareCall`、`stream`、`providerRetryPolicy`，以及适配器事件和用量块。现有 `dsh-agy-native@0.2.0` 自带遵守这些契约的 `AgyAcpAdapter`；本插件不重新实现 ACP 流解析。若未来自己写驱动，只实现四方法不够。

`ctx.llm.registerAdapter(routes, adapter)` 返回 `AdapterRegistrationHandle`：

- 一个驱动 runtime 保有一个 adapter 实例和注册句柄；账号切换只改变实例读取的当前绑定，不替换 adapter 实例，保留 DSH `replayState`。
- `handle.replace(routes)` **只能换路由集合，必须保持注册时的同一个 adapter 实例**。每个驱动因此注册一个稳定的外层 `LlmAdapter` 门面；需要热换实现时，外层持有可替换的内部 runtime generation，外层身份不变。`prepareCall` 选择当前 generation 并让本次 prepared call 固定使用它，`stream` 执行该固定 generation；替换只影响后续新调用。这样既保持 DSH `replayState` 的实例身份，也让新路由/新配置生效，不先注销旧句柄制造 `NO_ADAPTER` 窗口。
- 禁止对已注册 id 再次调用 `registerAdapter`；插件整体重载时由新实例注册，旧实例等待在途调用完成后释放。Dependency 自带 adapter 的 `prepareCall` 与用量/重试策略必须由门面转发，不能只转发四方法。
- `replace([])` 只用于移除该句柄已有的路由。删除 Provider、禁用或卸载时先从路由表移除，等在途调用计数归零后释放子进程、MCP 监听器和 worker；不能立即杀掉仍在输出的流。
- DSH 已按调用保存 adapter 注册与快照。RAII 释放由本插件补充，代价是正在调用旧实例时旧资源至少保留到该调用结束。

| 事件 | pi-ai 路由 | 原生/ACP adapter |
|---|---|---|
| 新增 Provider | 按账号创建或更新 `llm-pi-ai` profile | 驱动 runtime 增加路由并原子替换注册列表 |
| 修改标签/策略 | 不改路由 | 不重建 adapter，更新配置快照或只改存储 |
| 激活账号 | 改写该路由 `apiKeyEnv` | 更新驱动拥有的当前绑定，下一条新调用读取 |
| 删除最后账号 | 按当前语义删除托管路由或保留显式导入的路由，不能伪装成可用 | adapter 可保留空目录并显示未配置，或按驱动策略移除路由；不杀在途调用 |
| 禁用/删除 Provider | 清理本插件创建的路由；外部导入路由先解绑再按用户选择处理 | 移除对应路由，排空在途调用后 dispose |
| 插件卸载 | 停止调和定时器，不解绑外部路由 | 全部移除并释放资源 |

## 6. 配置状态与观察状态

```ts
interface AccountObservation {
  configured: boolean            // 存储中存在账号配置/绑定
  installed?: boolean | null     // 需要外部二进制的驱动才有
  authorized: boolean | null     // 未检查为 null；不能由 configured 推断
  usable: boolean | null         // 只由真实模型调用成功确认；零 Token 诊断不设 true
  identity?: { email?: string; plan?: string; subject?: string }
  issue?: { stage: 'credential' | 'install' | 'login' | 'subscription' | 'project' | 'model' | 'quota' | 'transport'; code?: string; message: string }
  source?: 'cache' | 'doctor' | 'real-call'
  checkedAt?: number
}
```

- API Key：DSH 能解析 `ref` 只证明 `configured`。连接测试只更新健康/额度观察，不把 `usable` 置为 true；真实生成成功才更新 `usable`。失效 Key 仍可能是 configured。
- OAuth：bundle 存在不等于上游认可。刷新错误和额度错误分开，保留已有身份显示，不因临时额度失败显示未登录。
- pi-ai 自管：只读来源，不进入本插件凭据删除、替换或换号流程；用户显式改成托管 API Key 才产生 `dsh-secret` 绑定。
- `usable` 在真实调用成功前保持 `null/未知`。模型目录存在、`login --status` 为 0 都只证明各自事实。
- 观察值有来源和时间，不写回配置。面板可显示缓存并标明时间；编辑表单只读配置字段。

## 7. ACP 驱动的真实状态来源

依据本机官方 `agy.exe 1.6.1 --help` 与子命令帮助（r2 时核对）：

| 事实 | 官方来源 | 说明 |
|---|---|---|
| 是否安装、版本 | `discoverAgyBinary`、`agy --version` | 找不到二进制只表示未安装 |
| 是否已登录 | `agy login --status` 退出码；0 已登录，1 未登录 | 辅助证据为 ACP 明确返回的认证错误；不由任意错误文本推断 |
| 授权是否完整 | `agy login --status` + 含认证错误的 ACP `session/new` | `session/new` 可能因限流、5xx 或订阅状态失败；不能都报“请登录” |
| 模型目录 | 适配器工作池 `listModels`/快照；无快照时零 Token ACP 握手 | 仅表示当前账号被列出的模型 |
| 额度 | `agy usage --json` 的 JSON 输出 | 由驱动解析并规范化为 meters/fields；失败只影响额度观察，不把账号标成未登录 |
| 是否真能推理 | 一次最小真实 `session/prompt` 或主会话成功响应 | 只有这时 `usable=true`；额度耗尽可能只在此阶段报错 |

`issue.stage` 由正在执行的具体操作和退出码/JSON-RPC 错误码决定，原始错误文本只保留为经过截断的诊断，不参与分支判断。首版依赖的 `runAgyDoctor` 返回的是汇总布尔和文本，需要新增或包装结构化检查；文档不把现有依赖行为冒充目标行为。

检查策略：`inspectAccount` 单飞，同一时刻至多一个诊断进程；自动刷新最小间隔建议 `30_000ms`，用户明确点击“检查订阅”可以提前但仍在同一次飞行中合并。不要让每次页面渲染都启动额外 `agy`。额度检查独立缓存，失败退避，不阻塞登录状态。

登录/登出由官方 CLI 执行。`logout` 会清除唯一默认登录，影响所有外部会话，因此只有在用户明确点击并确认后才调用；从 DSH 删除显示账号只解除管理关系，不调用 `agy logout`，也不调用 `credentials.unset`。

并发：`AgyWorkerPool` 对同一会话串行，池满时可能选择最久未用槽位、关闭其中的旧 ACP 会话再重放上下文；标题生成等辅助调用也占槽位。`poolSize`、空闲回收时间、启动/请求超时、桥输出上限必须进入 `AntigravityConfig` schema，并在观察页暴露槽位数、忙槽位、等待数和驱逐次数。默认值以依赖实测为准，不能从界面声明一个没有传给适配器的参数。

## 8. 选择账号、换号与归因

### 8.1 能力表

| 驱动 | 手动切当前账号 | 自动失败换号 | 说明 |
|---|---|---|---|
| pi-ai 托管 API Key | 支持 | 支持，沿用现有 `apiKeyEnv` 重写 | 只处理已纳管且有账号的 Provider |
| Grok、ChatGPT、Gemini 原生 HTTP | 支持 | **首版关闭自动换号** | 旧入口的自动换号路径写不出有效 pi-ai profile；要开启须由驱动实现并测试选出下一账号和改当前绑定，未实现前不进入外层换号 |
| Antigravity ACP | 不需要，首版一个账号 | 不支持 | 不跨 Provider 自动切换，不改 pi-ai 路由 |

旧全局 `provider-accounts.failover.{enabled,codes,maxHops}` 原样保留，不拆成 per-provider policy。`llm/stream` 只包装声明了 `chooseFailoverAccount` 的驱动；没有该能力的驱动即使有两个账号也不进入。ACP 和其他 Provider 不受该策略改写影响。以后需要每 Provider 覆盖时再增加带默认值的字段和迁移，不与本次抽象同时改变策略语义。

### 8.2 一次调用只解析一次绑定

- 插件拥有的原生 HTTP 和 ACP adapter：适配器在 `prepareCall`/流入口解析当前账号一次，生成 `PreparedAttempt { providerId, accountId, authRef? }`；执行和记账使用同一对象。选择在途期间变化只影响下一条新调用。
- pi-ai：DSH 自带 adapter 在 `prepareCall` 捕获 profile 快照，**在途调用按开始时账号完成**。本插件不能从外层 `llm/stream` 监听器访问该冻结值；`currentRef()` 只是配置观察，不保证与并发切换下的真实解析一致。
- 因此首版对 pi-ai 的精确归因只能标为 **best-effort**，不宣称已解决竞态。要做到精确，需要 DSH 暴露本次调用的解析结果，或由本插件拥有包装 adapter 并冻结账号；这两项都超出本次纯抽象范围。账本中标明来源和不确定性，不能把估算当精确账单。

## 9. 用量与额度

- 新账本放 `usage.v2.json`，旧插件继续读写 `usage.json`，两者互不覆盖。首次升级从旧文件读取并一次性映射到 v2，写 `schemaVersion:2`、迁移时间、映射来源。再次升级看到 v2 已存在就跳过导入，不重复累加。
- 映射只依据迁移当时配置中存在的账号；已删除账号的旧行留作未归属历史，不动态匹配以后新建账号。旧 `balances` 和粘滞失败标记不搬入新账本，账号级额度观察重新探测。旧文件保持原样作为回退资料。
- 降级期间旧插件继续在旧文件记录用量。再次升级不自动合并这段旧版增量，因为旧键没有可靠的“已导入”边界；文档明确这项数据可见性损失，v2 原有数据保留。要消除该限制，可在未来提供只读兼容导出，不在首版偷偷合并。
- 新版本分配 `ref` 与 `account.id` 时均改为单调不复用，持久化最高水位；删除账号保留 tombstone，旧默认 ref 不再回收给新账号。
- **降级期间旧客户端仍会按当前数组长度复用 `account.id`，也会复用 `ref`。** v2 账本保存最近一次同步的 `(providerId, accountId, ref)` 指纹表；重升级发现同 id 的 ref/绑定指纹改变时，分配新的内部 uid，并把旧累计行保持为未归属。若降级期间删掉一个账号又用旧算法生成了 **相同 id 且相同 ref** 的新账号，旧格式没有创建时间或不可变标记，两个对象在数据上不可区分，这部分历史可能显示到新账号名下；文档明确这一降级期限制，不宣称指纹能识别所有复用。
- 账本主键 `(providerId, accountId)`；可选保存 `legacyRef`、归因模式。OAuth 重登更新同一账号不发新 id，累计保留。ACP 外部账号 id 稳定，令牌不在本插件账本或观察结果中。
- 额度适配器签名改为接收 `(provider, account, credentialAccessor)`；pi-ai 可传解析后的 Key，OAuth 由驱动取 bundle 并调用自己的接口，ACP 调官方 `usage --json`。没有权限查询时显示未知，不编造。

## 10. 客户端复用

```ts
interface ProviderView {
  provider: ProviderRecord
  capabilities: { addAccount: boolean; editConfig: boolean; delete: boolean; automaticFailover: boolean }
  accounts: Array<{ account: AccountRecord; observation: AccountObservation; active: boolean; actions: AccountAction[] }>
  diagnostic?: string
}
type AccountAction = 'add-secret' | 'replace-secret' | 'activate' | 'test' | 'login' | 'logout' | 'forget' | 'refresh-status'
```

- Host 汇集配置和观察值形成 `ProviderView`；`observeActiveAccount` 是驱动方法，页面不从 `apiKeyEnv`、数组顺序或 id 再推断。
- 通用 ProviderCard/AccountRow 使用返回的动作和状态；OAuth 登录说明、ACP 订阅详情等放驱动附加区域。ACP 不出现“粘贴 API Key”“编辑 ref”“退出官方账号”之类不适用按钮。
- 旧设置页面继续用 `remote.settings`；扩展 Provider 用插件带认证的 Host API，服务端校验 schema/版本并原子写。两种写入后都走同一个尾随刷新 Store。
- 保存账号与远端失效同时发生时，在途读取结束后追加重读一次；ACP 外部登录不写配置，靠状态检查更新观察值。

## 11. 分阶段落地和验收

1. **只读盘点与契约测试**：固定当前旧 Config/Client 版本做回退夹具；记录 DSH `LlmAdapter` 和 `registerAdapter` 的真实版本与接口。写规范化、扩展仓库、账本迁移的纯函数测试，不改运行行为。
2. **扩展仓库与 Host 视图**：新增 `providers.v2.json` 与 `usage.v2.json` 仓库；旧 Provider 继续走旧设置。任何写回契约测试都要用旧版 Config 和旧版 normalize 路径实际执行，不只断言“忽略未知字段”。
3. **驱动注册表**：先接 pi-ai，再逐个接 Grok/ChatGPT/Gemini。每个驱动实现完整 adapter 生命周期和观察；未实现 `chooseFailoverAccount` 的原生 OAuth 自动换号关闭。保持模型路由、当前账号、凭据 ref 和服务输出不变。
4. **客户端 View 协议**：加入 `ProviderView`、`AccountObservation`、动作分发及动态附加区；旧界面外观保持，移除 id 特判。完成这一步后再发布扩展 Provider。
5. **ACP 正式 Provider**：迁入当前 `antigravity.js`，补全 `login --status`、`usage --json`、单飞、资源释放、池参数与单实例约束。验证未安装、未登录、已登录无模型、额度失败但模型可用、模型列表可用但真实调用额度失败五态互不冒充。
6. **真实订阅验收**：账号所有者完成 `agy` 登录后，读取实际公开档位与模型目录，发送一次主模型短回复，再执行一次经 DSH 审批的工具调用。没有这些证据时只能宣告离线/界面验证通过。

实现前需要实测、不能由设计文档替代的事项：已登录时 `agy usage --json` 的真实形状与稳定性；已登录 `login --status` 的退出码和 ACP 结构化认证错误集合；worker 槽位忙/等待/驱逐计数以及 `poolSize` 热改对已有槽位的效果；`handle.replace([])` 后已进入流执行的在途调用能否稳定完成；原生驱动怎样把同一个 `PreparedAttempt` 从 adapter 内部传给账本；pi-ai 并发切换下 best-effort 标记的实际错配率。

重点测试：旧版 Config 加载含新 ACP 记录的扩展仓库不受影响；旧版保存旧设置不破坏扩展文件；账本升级幂等且余额缓存重探测；新账号不复用 ref；热改配置不因重复注册抛 `DUPLICATE_ADAPTER`；路由移除后在途流正常结束再释放进程；同一 ACP 会话切账号/重登不替换 adapter 实例导致 replay 丢失；并发请求的归因模式与实际相符；ACP 检查合并为一次进程调用；ACP 退出登录只由显式确认触发。

## 12. 本次不做

- 不修改 DSH 核心，不把 ACP 变成 OpenAI/Anthropic 兼容端点，不读取或导入官方 CLI 令牌。
- 不为 ACP 虚构 DSH credential `ref`，不把已配置、已登录、模型列表非空和可推理合并成一个布尔值。
- 首版不做多个 ACP 外部 profile、多 ACP Provider、跨 Provider 自动切换或按账号独立 adapter 池。
- 不承诺 pi-ai 并发换号下精确记账，不自动合并降级期间写入旧账本的增量。
- 不把抽象直接做成第三方驱动 SDK；先有本插件内三个真实驱动和测试，再决定哪些接口需要公开。
