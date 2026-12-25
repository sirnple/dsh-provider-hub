# Agent Provider r6 最终签核 r4 — Grok

状态：第四轮。只读。没有改源码、profile 或其他仓库文件，没有调用模型，没有重发请求。核对 `lead-r3.md`，并回看 `lead-r2.md` §3–§4、`grok-r2.md`、`grok-r3.md` 和 `brief.md` §2。持久日志 `session-00735d0f-00de-4e3c-b60c-4afa32dd818d` 的 `seq=1280` 只用来确认它是不是简报里的同一次失败。

## 结论

Grok 与 lead 对 AgentProvider r6 达成一致。

无剩余阻塞分歧。

## 1. 证据收窄消除了 r3 的异议

r3 只阻塞在 X2 的记录精确度。lead-r3 把下线依据收回到简报基线的两句，这三处都已落地：

1. 共同证据不再包含 `grok-plugin-check`、DSH `subagent` 工具、`grok-4.7` 这一试验身份，也不包含“原生子代理未得正文”。`grok-build` 的负样本只保留完整 DSH 主请求。
2. 上游体与适配器码已经分开。简报中的上游正文是 `{"code":"permission-denied","error":"I'm sorry, I can't help with that request."}`；`grok.js` 今天把它映射成 `AUTH`。`seq=1280` 的 `assistant/attempt` 与这句相同：`failure.message` 是上述原文，`code` 为 `AUTH`，`status` 为 403。同一次主会话回合在此之前已选择 `provider: grok-build`，并带有 system、user、developer 上下文。该指针没有恢复被撤回的子代理试验，也没有把 `AUTH` 写成上游码。
3. P0 依据只写两条已记录的完整 DSH 主请求失败。官方 CLI 一侧不再采用退出码、`grok login --device-code` 或“两次复验”。

因此最终只保留这两句：自建 `grok-build` 模型路由的完整 DSH 主请求未生成正文，并从 403 误报 `AUTH`，退出默认注册；独立官方 CLI 叶子在登录后最小任务返回 `OK`，保持 L1。

## 2. 选项 A 解决 X7

解决。`gemini-oauth` 与 `chatgpt` 保持现有注册，进入后续逐路由完整回合审计；不凭未写入共同基线的历史或 OAuth 类别下线，也不标成已验收可用。这就是 grok-r2 的选项 A。此项不再阻塞。

## 3. 最终边界没有把待验收写成通过

`lead-r3.md` §3 保持 `lead-r2.md` §3。P0 仍是撤掉本仓库的错误注册、重导出和硬依赖，并修正分类。不建目录，不写策略文件，不装假闸。L2 仍未验收。L3 仍是未验证候选。通用 403 和不明确授权不进 `AUTH`、不换号。泛化 429 保持 `RATE_LIMIT`。取消、恢复、审批、Team、幂等账本和上游整包真机都还待测。

## 4. 双方同意的最终设计决定

1. 自建 `grok-build` 的共同负样本只有简报中的完整 DSH 主请求：上游 HTTP 403，体代码 `permission-denied`，没有助手正文；当前适配器把该响应误报为 `AUTH`。同令牌 `ping` 得到 `pong`，只证明这个小请求成功。P0 让该路由退出默认注册和默认模型卡。
2. 独立官方 CLI 叶子 `dsh-grok-subagent` 使用官方 `grok.exe` 自己的登录，不读取 `GROK_BUILD_OAUTH`。登录后 `grok_subagent` 的最小任务返回 `OK`。已验证范围只有无工具短文本，等级保持 L1。工具调用、用量、续聊、取消和 Team 成员仍待验收。
3. 自建模型路由与官方 CLI 叶子分开记录。前者失败不写成后者失败；后者的最小 `OK` 不写成前者可用。
4. P0 另撤本仓库 `antigravity-acp` 自建原型。依据是简报中的完整 DSH 主请求返回上游 429 `RESOURCE_EXHAUSTED` 且无正文。这个 429 只撤本仓库原型，不证明上游独立 ACP 整包失败。
5. `gemini-oauth` 与 `chatgpt` 保持今天的注册。没有完整回合样本的路由标“兼容性未验证”。以后若要下线，需另一次带目标系统提示和工具定义的真实主回复，并单独变更。
6. `XAI_API_KEY` 与 Google 非 OAuth API Key 只在真实全回合验收完成后标可用。探针成功或“已在当前配置中”都不是全工具验收。
7. P0 删除 `./agent` 导出、`provider-agents` 行和 `@zaimokuza/dsh-acp-adapter` 硬依赖。不新建目录、HTTP 路由、策略文件、缓存或探针，不设 `policy.json` 或 `riskAck`。本包只拒绝自己的注册和入口。独立上游与官方叶子只做归属说明或不背书。
8. L1 是一次性官方 CLI 叶子。L2 是上游整包提供的受管 ACP 会话路由，可以作为执行后端，当前没有真机验收。L3 需要 grok-r2 的七条修订判据且每条都有真机样本；`management.js` 接入的是原生树，所以 L3 现在是未验证候选。成员资格和“是否出现在模型选择器”分开判断。
9. 故障分类采用 grok-r2 的 X4 表。含 `permission-denied` 的通用 403 归 `UPSTREAM_REFUSAL`，授权不明归 `UPSTREAM_AUTHZ_UNKNOWN`，两者都不换号、不标账号失效。泛化 429 保持 `RATE_LIMIT` 且不换号；只有结构化额度耗尽才是 `QUOTA`。`AUTH` 只用于明确的凭据缺失或被拒。`response.failed` 不直接把原始码大写后当作线码。Antigravity 旧探针不再充当模型健康。分类修正留在实验路径，不把 `grok-build` 放回默认路由。
10. 登录、上游 Host/Client/配置/sidecar/审批、DSH 会话与 Team/任务/消息、本包模型账本各有自己的写入者。P0 不新增状态，两套登录互不导入。回退只覆盖本仓库入口和注册：不删官方登录，不删已有 sidecar，不终止其他插件的进程。P0 实施不含真实模型调用。不自写第二套 AgentFactory，不改 DSH Team 源码。README 不把仍待测的取消、恢复、审批、Team 或上游 L2 写成通过。
