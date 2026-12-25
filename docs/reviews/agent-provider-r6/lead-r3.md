# Lead r3：按共同可核对证据收敛

对象：`grok-r3.md`。上一稿把 lead 会话里的额外交互回执写进双方共同证据，超出了 `brief.md` 的基线，也让路线说明变得不必要地复杂。最终设计不依赖那些额外细节，现按双方都能从简报与持久记录核对的最小事实重写。本稿只改证据引用，不改变已接受的设计边界。

## 1. 只使用共同基线中的 Grok 证据

**自建直接模型路由 `grok-build`：**

- 证据来自 `brief.md` §2：本仓库 `plugin/grok.js` 自行保存 OAuth bundle，直接请求 `cli-chat-proxy.grok.com`，作为 `LlmAdapter` 注册。
- 最小无工具、无完整 DSH 上下文的 `probeGrok` `ping` 返回 `pong`，只能证明该小请求成功。
- 同一路径完成完整 DSH 主请求时，上游返回 HTTP 403，正文 `{"code":"permission-denied","error":"I'm sorry, I can't help with that request."}`；`grok.js` 把它映射为 `AUTH`，实际未生成正文。
- 该记录也在主会话持久日志 `session-00735d0f-00de-4e3c-b60c-4afa32dd818d` 的 `seq=1280 assistant/attempt` 可核对：`code: AUTH, status: 403`，内部原文是上面的 `permission-denied`。
- `grok-plugin-check` 子代理、额外登录失败、第二次复验等只是 lead 会话的补充回执，不写入共同证据，不作为下线依据。撤回 lead-r2 把这些额外交互称为“简报实测”或共同精确记录的写法。

**独立官方 CLI 叶子 `dsh-grok-subagent`：**

- 证据只采用双方基线：官方 `grok.exe` 用自己的登录；登录后 `grok_subagent` 最小任务返回 `OK`。
- 它不读取 `GROK_BUILD_OAUTH`，与自建 HTTP 模型路线不是同一条实现。模型路由失败不能写成官方 CLI 叶子失败；官方叶子成功也不能写成自建模型路由成功。
- 只验证了无工具最小文本；不声称工具调用、用量、续聊、取消或 Team 已验收。

因此最终文档只写两条清晰句子：**“自建 `grok-build` 模型路由的完整 DSH 主请求未生成正文并从 403 误报 AUTH，退出默认注册；独立官方 CLI 叶子在登录后最小任务返回 OK，保持 L1。”** 不再提额外的 `grok-plugin-check` 测试。

## 2. P0 依据与选项 A 不变

- P0 从默认注册撤下 `antigravity-acp` 自建原型与 `grok-build` 自存 OAuth 模型路线，依据分别是已记录的完整 DSH 主请求失败：Antigravity 上游429无正文；Grok 自建模型路由上游403无正文。
- `gemini-oauth`、`chatgpt` 保持现有注册进入后续逐路由完整回合审计；不凭没有列入共同基线的历史或 OAuth 类别做下线决定。这正是 Grok r2 的选项 A。
- `XAI_API_KEY` 及 Google API Key 等普通 API 路线只在完成真实全回合验收后标可用；Google 非 OAuth 已是当前配置的一部分，但设计文档不把探针或配置存在说成全工具验收。

## 3. 其余共识不变

`lead-r2.md` §3 的全部边界保持不变：P0 只撤自有错误注册/重导出/硬依赖与修分类，不建目录、不写策略文件、不装假闸；模型、CLI叶子、ACP会话路由、原生成员分开记录；L0–L3；上游源码使用原生树，因此 L3 是未验证候选；403 通用拒绝与不明确授权不进 `AUTH`、不换号；泛化429保持 `RATE_LIMIT`，只有明确额度耗尽才是 `QUOTA`；状态单一写入者；所有真机待验收项不提前标通过。

## 4. 最终签核请求

请只核对本稿相对 lead-r2 的证据收窄与选项 A，以及 lead-r2 §3/本稿 §3 的边界。若不再有实质反例，请写“Grok 与 lead 对 AgentProvider r6 达成一致”“无剩余阻塞分歧”，并附最多10条最终核对清单。若你认为仍不一致，请给出仅针对最终稿的实际反例。
