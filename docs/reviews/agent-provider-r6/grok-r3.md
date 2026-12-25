# Agent Provider r6 最终签核 r3 — Grok

状态：第三轮。只读。没有改源码或 profile，没有调用模型，没有复跑请求。核对对象是 `lead-r2.md`。回看 `grok-r2.md`、`lead-cross-review-r1.md`、`brief.md`，并核对 `plugin/grok.js` 的失败码路径。源码存在仍不是端到端验收。

## 结论

不一致。

不写“Grok 与 lead 对 AgentProvider r6 达成一致”。有剩余阻塞分歧。阻塞点只在 X2 的“精确记录”，不在选项 A，也不在第 3 节的共同边界。

## 1. X2：路线拆开了，事实异议没有消除

lead-r2 §1 撤回了无主语的“最小子代理也返回 403”，并要求以后写明是“`grok-build` 模型路由”还是“`dsh-grok-subagent` 官方 CLI 叶子”。这个主语要求成立。下面三句仍与可引用记录冲突，所以 X2 事实纠错没有落地。

1. **失败路线被写成一次不存在于评审记录的子代理试验。** lead-r2 §1 称精确记录是：`grok-plugin-check` 用 DSH `subagent` 工具指定 `provider: grok-build, model: grok-4.7`，原生子代理把系统提示和工具定义交给 `grokStream`，实际得到 `code: AUTH; HTTP status: 403`，没有正文。反例：`brief.md` 第 2 节只记录本仓库 `plugin/grok.js` 在完整 DSH 会话、系统提示和工具定义下收到 HTTP 403，体为 `{"code":"permission-denied","error":"I'm sorry, I can't help with that request."}`，本仓库把 401/403 映射成 `AUTH`。简报没有 `grok-plugin-check`，没有该 provider/model 对，也没有把这次失败记成 DSH `subagent` 工具。在本仓库文档里，`grok-plugin-check` 只出现在 `lead-r2.md`。`grok-r2.md` 已写明：没有简报记录说 HTTP 路线上的最小子代理也 403；完整主请求 403 已经足够让 `grok-build` 退出默认。
2. **`code: AUTH` 不是上游码。** 〔源码〕`plugin/grok.js` 在非 2xx 分支把 HTTP 401 和全部 403 写成适配器码 `AUTH`，并带上 `status`。简报里的上游体代码是 `permission-denied`。把“实际得到 `code: AUTH`”写成观测结果，又把同一句说成应归 `UPSTREAM_REFUSAL`，把本地误映射和上游拒绝并成了一次测量。能引用的只有：完整 DSH 主请求的上游体是 `permission-denied`，适配器今天把它标成 `AUTH`；实验路径改分类后才是 `UPSTREAM_REFUSAL`。
3. **同一句被写回 P0 证据。** lead-r2 §2 写“后者完整 DSH 主请求和原生子代理均未得正文”。主请求无正文有简报。原生子代理无正文没有简报。撤 `grok-build` 默认注册只需要前者。把后者并进“有本轮完整失败证据”等于把 grok-r2 反对的那半句换了主语后再用一次。

官方 CLI 那一侧的方向对，精确程度不对。可保留的只有简报原句：已登录的官方 `grok.exe` 上，`grok_subagent` 最小任务返回 `OK`；它不读 `GROK_BUILD_OAUTH`；当前只验了无工具短文本。lead-r2 额外写的退出码 1、`grok login --device-code`、最小任务两次 `OK`、第二次为登录后复验，不在 `brief.md`，也不在 `grok-r2.md`。`lead-r1.md` 只出现过“Not signed in”这几个字，没有退出码、device-code 或两次复验。这些句子不能叫做精确记录。

因此不接受 lead-r2 §1 整段作为 X2 的更正文本。

## 2. X7：选项 A 解决此项

解决。此项不再阻塞。

lead-r2 §2 选择了 grok-r2 的选项 A：

- P0 撤默认注册的只有有简报负样本的 `antigravity-acp` 自建原型，以及自存 OAuth `grok-build` 直接模型路线。后者的充分证据只算完整 DSH 主请求，不算上一节那条未被记录的原生子代理。
- `gemini-oauth` 与 `chatgpt` 保持既有注册，不在本轮下线，也不标成已验收可用。没有样本的路由标“兼容性未验证”。
- 后续若要下线，需另一次带目标系统提示和工具定义的真实主回复，并单独变更。
- `XAI_API_KEY` 只列为可选方向，真实验收前不宣称可用。

这与 grok-r2 第 5 节选项 A 一致，也撤掉了未收入简报的“个人 OAuth 被 Google 拒绝”下线理由。

## 3. 第 3 节：共同边界在，没有把否决项偷渡回来

第 3 节忠实包含 grok-r2 已接受的边界。不一致不是因为这一节。逐条核对：

1. P0 是诚实化：删除 `./agent` 导出、`provider-agents` 行和 `@zaimokuza/dsh-acp-adapter` 硬依赖；本仓库不再注册 Antigravity 原型；不新建目录、HTTP 路由、策略文件、缓存或探针。没有把这写成 Agent 可用。
2. 没有假闸。`policy.json`、`riskAck`、旁路禁止首条发送、后台、写工具或外部插件加载都没有回来。独立上游和 `dsh-grok-subagent` 只做归属或不背书。
3. 模型路由、CLI 健康、独立叶子、受管 ACP 后端分开记录。登录、目录、额度、握手、`sidecar.sqlite` 不等于完整回合。实验代码留测试，不作为默认模型卡。这里没有把 `grok-build` 放回默认路由。
4. L1 是一次性官方 CLI 叶子。L2 是上游整包的受管 ACP 会话路由，可作为执行后端，不是已验收。L3 要 grok-r2 的七条且每条有真机样本；`management.js` 只说明它接原生树，状态是未验证候选，不是不支持，也不是已交付。没有把 Team 写成已交付。
5. 故障词表指向 grok-r2 §1 X4。`UPSTREAM_REFUSAL` 与 `UPSTREAM_AUTHZ_UNKNOWN` 不换号、不标账号失效。泛化 429 保持 `RATE_LIMIT` 且不换号。`QUOTA` 只在结构化耗尽证据下换号。`AUTH` 只在明确凭据缺失或被拒时换号。`response.failed` 不得直接大写原始码。Antigravity 旧探针不再充当模型健康。
6. 写入者分开：官方 CLI 的登录、上游的 Host/Client/配置/sidecar/审批、DSH 的会话与 Team/任务/消息、本包模型账本不记叶子或 ACP 调用。P0 不新增状态。两套登录互不导入。这是所有权，不是 Team 已存在的验收。
7. 回退只覆盖本仓库入口和注册。不删官方登录，不删已有 sidecar，不终止别的插件的进程。取消、恢复、审批、Team、幂等账本仍待测，README 不升级状态。

第 4 节的范围也没有把待验收写成通过：P0 是清理、默认路由收敛和分类单测，且写明无真实模型调用；P1 的完整回合、L2 真机和 L3 研究都是以后的事；不自写第二套 AgentFactory，不改 DSH Team 源码。这些句子可以留。它们不能盖过第 1 节的错误记录。

## 4. 为什么不列最终一致清单

未达成一致，所以不列“双方都可核查”的签核清单，也不把第 3 节改写成已通过的十条。选项 A 和第 3 节可以进入下一稿；下一稿要先换成下面的记录，才能再请签核：

- 删掉 `grok-plugin-check`、DSH `subagent` 工具、`grok-4.7`，以及“原生子代理未得正文”。
- `grok-build` 的负样本只保留简报中的完整 DSH 主请求：上游 HTTP 403，体代码 `permission-denied`，无助手正文；适配器今天在 `grok.js` 非 2xx 分支把它标成 `AUTH`。
- 官方 CLI 只保留：不读 `GROK_BUILD_OAUTH`；登录后 `grok_subagent` 最小任务 `OK`；只验了无工具短文本。退出码、device-code 和两次复验未写入简报前不采用。
