# dsh-provider-hub 开发与技术参考

A DeepSeek Harness bundle that adds two pages to Settings:

- **提供商 / Providers** — onboard third-party model providers and keep several
  API-key accounts for one provider, switch the account a request uses, and fail over automatically
  when an account cannot serve a request.
- **用量与余额 / Usage & balance** — per-account token/request accounting from the harness itself,
  plus provider-reported quota percentages, spend meters and prepaid balance where the provider
  exposes them (OpenCode Go/Zen, DeepSeek, OpenRouter).

**0.4.9 release scope.** Targets DeepSeek Harness `^0.4.0-rc.2` with required dependency `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1`. Ships three maintenance and reliability updates on top of `0.4.8`: (1) removes the two obsolete `@deepseek-ai/dsh-tool-subagent` bundle rows (`tool-provider-agents-grok` and `tool-provider-agents-google`) from `cordis.patch.yml` (`8194f8f`), so the bundle ships 3 clean components (`dsh-acp-adapter`, `provider-accounts`, `provider-agents`) and removes stale tool copy from `src/client/locales/{zh,en}.ts`; (2) fixes Grok Build and the 10 external CLI Agents without quota APIs (`6762015`): deletes the fake throwing balance adapters in `src/host/lib/usage/balance-probes.ts` (narrowing `KEYLESS_BALANCE_KINDS` to `google-ai-plan`), adds `UsageLedger.purgeUnsupportedBalances()` called on startup in `src/host/index.ts` to drop legacy dead balance caches (such as expired `grok-build` meters) while keeping all local token/request history intact, adds `visibleUsageMeters()` in `src/client/lib/usage.ts` and guards `CompactRow.tsx` so expired `stale` meters are hidden instead of rendered as fake `0%` bars, and restores the normal 5-minute background balance polling cadence; (3) hardens the 46-suite test harness (`e93d7fa`), fixing audited weak assertions across 26 files and running all 8 Huawei MaaS UI scenarios by default.

**0.4.8 release scope (supersedes unpublished 0.4.7).** Targets DeepSeek Harness `^0.4.0-rc.2` with required dependency `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1`. Replaces the hand-maintained JavaScript with a complete TypeScript modular source tree: `src/host/` holds 50 TypeScript modules (21 top-level Host entries plus 29 modules under `lib/`) and `src/host/lib/clients/locked-registry.json`, `src/client/` holds 42 TypeScript/TSX modules, and `npm run build` generates all 51 shipped JS files in `dist/` (21 top-level Host entries, 29 `dist/lib/**/*.js` modules and `dist/client.js`). Flattens the repository to a single root package: `plugin/` is removed, the root `.gitignore` ignores the whole `/dist/` directory, `PLUGIN_GUIDE.md` at the repository root is the file named by `locale/*.json` `meta.detail`, and maintainer documentation lives in `docs/DEVELOPMENT.md`. Host and client builds stage their outputs next to the shipped files and swap them in by rename; `recoverStaleHostBackup` and `recoverStaleClientBackup` in `scripts/build.mjs` restore a backup left by an interrupted swap (`dist/.host-build-old/`, `dist/.client-build-old.js`) on the next run. Ships 46 automated suites under `tests/` (2 checks + 35 unit + 9 dom) and these fixes: (1) Windows process-tree termination in `src/host/lib/core/process.ts` waits for `taskkill /PID <pid> /T /F` to finish walking the tree before it terminates the direct child; (2) the cross-process lock in `account-balancer.ts` records the owner `pid` and a per-acquisition `token`, and reclaims a lock only when its owner PID is no longer alive; (3) ChatGPT failover hands the chosen account to the retry through `FAILOVER_ACCOUNT_REF` instead of editing `llm-pi-ai`; (4) the SSE parser in `src/host/lib/llm/sse.ts` handles LF, CRLF and lone-CR endings (including a CR/LF pair split across chunks) and yields a buffered final frame at EOF, and token refresh in `chatgpt.ts` runs single-flight per account through `refreshInFlight`; (5) streaming archive extraction in `src/host/lib/clients/archive.ts` enforces `MAX_ARCHIVE_ENTRIES = 20_000`, `MAX_ARCHIVE_EXTRACTED_BYTES = 1 GiB` and `MAX_ARCHIVE_METADATA_BYTES = 4 MiB`, and reads through the tar end-of-archive marker so zlib verifies the gzip CRC32/ISIZE trailer and a truncated archive is rejected; (6) a failed Grok account projection returns `{ ok: false, error }` and does not call `saveStore`, so the stored accounts stay unchanged; (7) `scripts/run-tests.mjs` sets `DSH_PROVIDER_HUB_NO_BROWSER=1` by default so automated OAuth suites never open the system browser; (8) the legacy `gemini.js` entry is retired and `retireModelProviderEntries()` in `src/host/lib/routing/config.ts` removes persisted settings that still name retired model providers while keeping stored credentials and historical usage. Also rewrites `README.md`, `PLUGIN_GUIDE.md` and `locale/{zh,en}.json` for human readability, aligned with the real UI copy and quota wording. Tag `v0.4.7` (`c787f50`) was blocked by Linux CI run `52825000092` in `npm test` before npm publication and is left immutable per `AGENTS.md`; `0.4.8` ships the same refactor with the Linux fixes from `e31f4fa` and `906a113`: on POSIX, `terminateChildTreeAsync` in `src/host/lib/core/process.ts` uses `collectDescendantPids` on one asynchronous `ps -eo pid=,ppid=` snapshot bounded to 1 MiB and signals descendants deepest-first before the direct child, never `process.kill(-pid)`; `runAcpProxy` in `src/host/lib/proxy/runtime.ts` registers its `exit` / `SIGINT` / `SIGTERM` handlers before `spawnPipedChild`, so leases are released and hooks and listeners are detached even when a signal arrives during spawn or spawn throws; `findExecutableOnHost` in `src/host/lib/agents/external-store.ts` and `src/host/lib/clients/catalog.ts` resolves `~/.local/bin` from `env.HOME || homedir()`; and Ubuntu Node 24 CI run `52888137624` on `906a113` passed all 46 suites.

**0.4.6 release scope (including 0.4.4).** Targets DeepSeek Harness `^0.4.0-rc.2` with required dependency `@sirnple/dsh-acp-adapter@0.4.0-rc.2.1-sirnple.1`. Adds: (1) multi-window usage switching (`today` / `7d` / `all`), DISJOINT token accounting (`input = uncachedInput + cacheRead + cacheWrite`, `tokens = input + output`, including 14-day sparklines), and per-model usage ledger tracking (`models` on account and day buckets, capped at `MAX_MODELS_PER_ACCOUNT = 64`, top-6 hover rows + `Other models (N)` rollup); (2) `createGrokPermissionBridge` in `dist/grok-acp-proxy.js` exposing `permission_mode` (`default` / `auto` / `bypassPermissions`) via synthetic `session/load` `_meta.yoloMode` / `_meta.autoMode` with replay suppression; (3) `editorCtx` caching across `external-agents.js` / `google-agent.js` / `grok-agent.js` and `isExternalAgentProjectedProfile()` cleanup of orphaned ACP routes when accounts or providers are removed; (4) async non-blocking CLI version probing (`probeExecutableVersionAsync`, single-flight dedup, `MAX_SYSTEM_VERSION_CACHE = 128`), bounded `PINYIN_INITIAL_CACHE_MAX = 512`, and `LOGIN_JOB_TTL_MS = 15 * 60_000` login-job timeout & dispose cleanup; (5) npm Trusted Publishing (OIDC) via `.github/workflows/publish.yml`; and (6) the 0.4.3 Custom Agent (ACP) provider type, 10 external official Agent login flows + duplicate detection, persistent round-robin load balancing, and HTTP 409 `ACCOUNT_IN_USE` two-layer removal protection.

## 提供商

- **接入第三方提供商** — onboard any provider the installed pi-ai catalog ships (OpenCode Go,
  OpenAI, Anthropic, DeepSeek, OpenRouter, Z.AI, Kimi, Qwen, MiniMax, …) with just an API key, or
  declare any OpenAI- or Anthropic-compatible endpoint with a discovered model list.
- **多账号** — store any number of named accounts per provider. Every account owns its own
  credential reference, so its key lives in the harness credential store rather than in
  `cordis.patch.yml`. Extra accounts get unique references (`OPENCODE_GO_2_API_KEY`, …) so two
  accounts can never read the same stored key.
- **列表排序** — the configured provider cards, add-provider catalog and usage-panel provider
  groups sort by the first letter of the display name (case-insensitive; Chinese names use their
  pinyin initial). Sorting is display-only: stored provider order, account order and provider
  indexes stay unchanged.
- **真实密钥校验** — **测试** verifies the account's stored key against the provider with a real
  request, because catalogue-backed discovery answers from installed metadata without any network
  call and therefore cannot tell a good key from a rejected one. A provider with no probe (for
  example a hand-declared gateway) is labelled *(catalogue models only, key not verified)* instead
  of claiming success; a rejected key shows the provider's own message.
- **切换账号** — one provider route, several accounts. Every provider card carries a **account
  switcher** (one pill per account, the current one highlighted, plus "takes effect on the next
  model request"), and every account row also offers **使用**. A switch writes the route's single
  `apiKeyEnv` field, and pi-ai resolves that reference per request, so the next request uses the
  new account with no restart. A successful switch is reported by name, and the usage page shows an
  **auto-skipped** counter on accounts the failover has moved away from.
- **自动切换 (failover)** — when a request dies before producing content because the account cannot
  serve it (`QUOTA`, `AUTH`, `INVALID_CREDENTIAL`, `MISSING_CREDENTIAL`), the Host switches to the
  next untried account and re-issues the call, up to `maxHops` times. `RATE_LIMIT` is left to the
  retry middleware, which waits instead of burning another account.
- **路由修复 / self-healing** — the page owns the provider list, so the routes it names must exist.
  On activation, on our own config change and on every `llm/adapters-updated` event the Host
  reconciles: a provider with accounts whose `llm-pi-ai` route is missing is created (catalog route
  from the account's reference, custom route with its endpoint fields), a keyless route is pointed
  at an account, and a route whose reference no longer resolves is repointed. A healthy route is
  never touched, the provider's display name is filled in when absent (so the model picker names the
  group), and the last served reference is remembered so a repair keeps the account you chose. The
  page also offers **创建路由** as a manual action, and deleting a provider removes the page entry
  **before** the route so a refused write can never leave "route gone, provider still listed".

### 模型列表编辑器与统一编辑窗口

`client.js` 的 `ModelListEditor({ t, scope, items, onChange, draft, onDraftChange, disabled = false, inputId, emptyHint })` 取代了早期多行文本框，是探测模型与编辑模型的共用组件。`items` 是 `{ model, selected }` 数组；`manualModelsFromText()` 将输入按 `[\s,，;；]+` 分隔并去重，`modelIdsToText()` 把初始模型转为逐行文本，`mergeModelItems(currentItems, incomingModels, defaultSelected = true)` 合并模型元数据（`id`、`name`、`contextWindow`、`maxTokens`、`input`）并保留既有行的勾选状态。三个使用位置：

- **添加带预置端点的目录提供商**（`declared` scope，如 `huawei-maas`、`workbuddy`；`provider-catalog.json` 条目带 `baseURL` 时显示模型区）：`discoverDeclared()` 把探测结果 `mergeModelItems(previous, found, true)` 合并进 `declaredItems`。
- **添加自定义兼容端点**（`custom` scope）：`discover()` 把结果合并进 `customItems`。
- **统一编辑窗口** `EditProviderDialog`（`edit` scope，`data-model-list-editor="edit"`）。

交互与 DOM 约定：

- 每行 `[data-model-id]` 带 `data-selected`；内部是 checkbox、模型 ID、与 ID 不同的显示名、上下文窗口（K 单位）与 `vision` 标签；右侧 `[data-model-remove]` 的 `×` 删除该行。
- 列表非空时显示工具栏：`list.length > 6` 才渲染 `[data-model-search]` 搜索框，按模型 ID 或显示名筛选；`[data-model-select-all]` / `[data-model-deselect-all]` 只作用于当前可见行；`[data-model-clear]` 清空全部行与搜索词。搜索无结果时显示 `data-model-no-match` 提示。
- 底部 `[data-model-add-input]` 支持粘贴多行（`onPaste` 把换行替换为空格）；按回车或点 `[data-model-add-btn]` 调用 `addDraft()`，新模型加入并勾选，已在列表中的同 ID 模型只重新勾选；输入为空时按钮禁用。
- `onChange` 写回组件外状态；保存时 `selectedModelsOf(items, draft)` 只取已勾选模型。

`EditProviderDialog`（`provider-edit` 请求，兼容旧的 `provider-models` 请求）字段：

- **原生模型提供商**（`isNativeProvider(provider.id)`）：仅显示名称输入 `[data-edit-provider-name]`，没有 `baseURL`、协议与模型区；提交只写 `provider-accounts` 的 `providers[providerIndex].name`，登录态与路由不变。
- **目录提供商**（`provider.catalog === true` 且非原生）：显示名称、`baseURL` 输入 `[data-edit-provider-baseurl]`（占位提示「留空使用默认端点」）与模型区。`baseURL` 留空且原路由存在 `baseURL` 时通过 `unset providers.<id>.baseURL` 恢复内置默认端点；非空值必须是合法 HTTP(S) URL，并写入 `llm-pi-ai` 路由与该提供商配置。模型区显示 `[data-edit-provider-discover]`「探测模型」与 `ModelListEditor`；未覆盖时显示「使用内置目录」徽标与空列表提示，探测或手工添加后 `modelsOverridden` 为真，出现 `[data-model-reset-catalog]`「恢复内置目录」，点击清空列表与草稿并回到内置目录。提交时 `modelsOverridden: isCatalog ? willOverride : true`：覆盖保存把所选模型写入路由的 `models`（并写回 `provider-accounts` 条目）；未覆盖则 `unset` 路由旧的 `models` 覆盖，回到 DSH 内置目录。
- **自定义兼容端点**：显示名称、`baseURL`、协议选择 `[data-edit-provider-api]`（`PROTOCOLS` 选项）与模型区。`updateProviderRecord()` 校验名称非空、`api` 属于可用协议、`baseURL` 为非空 HTTP(S) URL；模型非空时写 `llm-pi-ai.providers.<route>`（保留现有凭据引用），模型为空时 `unset` 整条 `llm-pi-ai` 路由并把 `provider-accounts` 中的模型写为空列表，卡片回到「待填模型 / 密钥已保存，未启用路由」。
- **移除与入口**：窗口 footer 的 `[data-edit-provider-remove]`「移除提供商」先进入 `provider-delete` 确认对话框，确认时可勾选是否同时删除已保存密钥。设置页模型提供商列表每一行都渲染 `[data-edit-provider="<providerId>"]`「编辑」按钮并打开 `provider-edit`；自定义待填模型卡片上的旧「编辑模型」按钮仍打开同一个 `EditProviderDialog`。相关行为由 `tests/dom/huawei-maas-ui-test.mjs` 的 `discover-list`、`edit-provider` 场景与 `tests/dom/client-flows.mjs` 等浏览器套件校验。

### 账号与模型选择器的关系

The model picker lists **pi-ai routes**, not accounts: one provider route is one group of models
(`opencode-go` → its catalog models). Account switching is a separate action: **使用** on the
**提供商** page repoints the route's `apiKeyEnv`, and automatic failover does the same when
a request hits a quota/credential failure. If you want every account to appear separately in the
picker, that needs one route per account — and because `opencode-go` speaks three protocols
(anthropic-messages, openai-completions, openai-responses), each account would become three declared
routes that lose catalog metadata, reasoning levels and pricing.

## 用量与余额

The usage surface is a custom section of the **built-in Session panel**, not a Settings page and not
a separate header popover. It registers on `conversation.session.panel.section` with id
`provider-usage` and `order: 50`, so it renders directly below the built-in Environment section
(`order: 0`) and above Change requests (`order: 100`). The host owns the panel toggle, persisted
dock preference, narrow-window overlay fallback, Escape/outside dismissal, 300–360 px responsive
width, rounded surface, elevation, scrolling and section collapse. Usage therefore follows the same
show/hide and docking logic as Environment and keeps the exact same width and surface style; no
separate header pill, dialog, portal or geometry code is involved.

The section refreshes itself every 15 s while the built-in panel is visible and Chat is the active
view, reading once on mount and on returning from a hidden document. When the panel is hidden the
section unmounts and its timer is cleared. A usage read older than five minutes also makes the Host
probe the provider consoles again in the background, so the numbers do not go stale between manual
refreshes. A failed refresh keeps the last successful fields and quota meters, marks them
`stale: true` with `lastOkAt`, and retries a failed round after `30 s` instead of waiting the full
five minutes. The bars stay on the account row while the amber availability icon reports the
probe problem. A first failure with no cached reading shows no meters rather than inventing zero
bars. Raw probe exceptions remain only in the local ledger and never enter the page snapshot.

All numbers come from this Host process, so they work without reading any provider dashboard HTML.
The section follows the host's own type scale and rhythm: 13px primary account labels, 12px
secondary/tertiary metadata, 6px row insets and 16px status glyphs, with no outlined chips.

Each provider is its own filled card using the same `--dsw-alias-bg-module-platform` surface,
`--dsw-radius-sm` corners and 4px list gap as the built-in Change-requests cards. The card header
is 36px high and leads with one 16px official provider logo tile (the host's native icon box) and a
single 13px semibold provider
name; the technical id stays in `data-provider`, `aria-label` and the name's hover title instead of
being repeated on screen. All 23 presets and the known catalog providers
map to inline vector marks (OpenCode, OpenAI, Anthropic, DeepSeek, OpenRouter, Google, Groq,
Mistral, xAI, Grok, Huawei, WorkBuddy, Z.AI, Moonshot/Kimi, Qwen, MiniMax, Cerebras, Together,
Fireworks, NVIDIA, Hugging Face) stored in `PROVIDER_LOGOS`; the standalone client makes no logo
requests at runtime. Icon artwork comes from [Iconify Logos](https://icon-sets.iconify.design/logos/),
the [official Groq favicon](https://groq.com/favicon.svg), the
[official OpenCode brand kit](https://opencode.ai/brand), and
[theSVG WorkBuddy](https://thesvg.org/icon/workbuddy). An unknown custom provider id keeps the
fallback: a stable two-letter mark and FNV-hashed tile hue. Multiple accounts of one provider stay
together inside that provider's card, separated by a hairline rule when there is more than one.

Agent Provider cards reuse the same `ProviderMark`, `PROVIDER_LOGOS` and `PROVIDER_MARKS`. All 12 Agent provider ids resolve to inline SVG artwork: `grok-build` uses the existing Grok logo; `google-ai-plan`, `github-copilot`, `kiro`, `devin`, `qoder`, `auggie`, `amp`, `factory-droid`, `junie` and `muse-code` inline the official artwork sourced from `dsh-acp-adapter`'s `assets/agent-icons/icons.json`; `PROVIDER_LOGOS.codebuddy = PROVIDER_LOGOS.workbuddy` reuses the inlined WorkBuddy artwork for CodeBuddy / WorkBuddy Code. Unknown ids still use the two-letter mark and hashed hue fallback.

All 12 projected Agent Provider profiles carry the `catalogId` keys present in `dsh-acp-adapter`'s `assets/agent-icons/icons.json` (45 keys total): `grok-build` for Grok Build — both `agent-accounts.js buildUpstreamConfig()` (primary and secondary accounts) and `grok-agent.js buildManagedGrokNodeUpstreamConfig()` write `catalogId: 'grok-build'` and `runtime: 'grok'`; legacy `grok-acp` is no longer emitted — `antigravity-acp` for Antigravity (`google-agent.js projectGoogleAcp()` writes `catalogId: 'antigravity-acp'`, `runtime: 'antigravity'`, plus `AGY_CLI_DISABLE_AUTO_UPDATE: 'true'`), and the 10 external spec `catalogId` values in the table above (`github-copilot-cli`, `codebuddy-code`, `kiro`, `devin`, `qoder`, `auggie`, `amp-acp`, `factory-droid`, `junie`, `muse-code`). The `client.js` `PROVIDER_LOGOS` / `PROVIDER_MARKS` lookup stays keyed by provider id; `'grok-build'` is shared by the Grok provider id and its catalogId.

Each account row is:

- **identity** — a `16px` native `user-outline` account glyph starts the row at the `6px` card
  inset, directly beneath the provider logo. The account label stays at `30px` (`6px` inset +
  `16px` icon + `8px` effective gap), aligned with the provider-name column. There is no
  active-account dot after the label: the row always ends with its single availability icon,
  with the provider-reported prepaid balance as plain tabular text immediately before it on the
  right. The quota, balance-field and usage blocks use a `24px` left margin so their contents
  stay aligned to the account label;
- **quota** — a bounded left group of three inline meters. Each begins with an icon-only `12px`
  decorative period glyph; no abbreviation or percentage is painted beside the bar. The 5-hour
  glyph is the native `clock-outline`; credits use the native `gauge-outline`; the native library
  has no calendar, so weekly uses a matching calendar with one range bar and monthly a calendar
  with a six-dot date grid. Each meter is a filled bar
  toned green → amber → red. Percentages are no longer painted
   beside the bars; each bar keeps its percentage in `role="progressbar"` + `aria-valuenow`, and
   its `aria-valuetext` carries the percentage and `$used / $limit`; the account row's rich
   card carries those values plus each window's countdown, local reset time and limited status. The right side
   shows a rate-limited warning (red) when any window is exhausted; otherwise it shows a clock and the nearest reset. If no
  restart timestamp exists, that side stays empty rather than repeating a percent;
- **usage** — two compact icon lines. The first line leads with the conversation's 16px
  `database-outline` artwork (rendered at 14px) and today's total tokens (`input + output`), then
  an up arrow with the input subtotal and a down arrow with the output subtotal. A 40px 14-bar
  sparkline is right-aligned on this same token-usage line; its bars are each trailing day's
  token total (`input + output`, not request counts). The second line uses the same native icon
  family's `paper-plane-outline` for requests on the left, with a circled cross for failures
  anchored at the right edge. The two usage
  lines keep the same 3px vertical gap as the other account-row blocks (`.pu-row`). Their leading
  icons occupy identical 14px boxes; the paper-plane glyph keeps the native `0 .5 15 15`
  viewBox so its optical center lines up with the database cylinder. Numeric values are 12px
  tabular type; the two totals
  (tokens, requests) are semibold, supporting numbers are medium, and zero-valued metrics recede
  to tertiary regular weight. Compact suffixes (`万`, `K`, `M`) sit in their own
  `.pu-metricUnit` span with medium weight (regular for zero), so the total's semibold applies to
  the number and every unit glyph keeps the same weight across the row. There are no visible
  caption words. Every metric instead carries a
  complete localized `aria-label`/`title` (`Total tokens today: …`, `Input tokens today: …`,
  `Output tokens today: …`, `Requests today: …`, `Failures today: …`) and the group title keeps
  the full localized summary. The database and paper-plane path data are copied from this Harness
  client's `dsh-client-ui-primitives` artwork so the account panel matches the conversation.

All visible countdown phrases plus every quota, `aria-label` and hover-card text come from the `en`
and `zh` dictionaries through `t()`. Period glyphs are `aria-hidden` and contain no text, so
assistive technology reads the full localized window name (`5-hour` / `Weekly` / `Monthly` or
`5 小时` / `每周` / `每月`) from the meter's progressbar label and tooltip.

A provider that reports no ratio (DeepSeek) shows its balance fields as labelled inline values instead
of bars. There is no summary card, no stacked bar, and no large chart — those were the bulk of the
previous page.

Providers and accounts fold independently. Each provider header is a native button with the
Harness `chevron-down-outline` disclosure glyph (rotated right when collapsed); it controls that
provider's account group, including the empty-account notice. Each account identity is also a
button with its own chevron: collapsing hides that account's `.pu-rowBody` (period meters, reset
summary, balance fields and both usage lines) while the identity row keeps the account glyph,
label, prepaid balance and rightmost availability icon visible. Both controls expose
`aria-expanded` and `aria-controls`, rotate the chevron through CSS, and use native buttons so
Enter and Space work. A provider fold preserves the fold state of each account inside it.
Collapsed ids and keys are stored in `localStorage` under
`dsh-provider-accounts.usage.collapsed.v1`; malformed or unavailable storage starts expanded.

Failure details never expand inside the panel. Every account row ends with one `16px`
availability icon: a green circled check (`Available` / `可用`) for a usable account with no
reported problem; an amber warning triangle when the balance probe is unavailable but there is
no request error; and a red warning triangle when the last request error is present. A request
that ends with a non-error `finish` clears that sticky red marker, while historical failure
totals stay intact; an attempt that ends without a terminal finish (cancel or disconnect)
leaves the marker in place so an unverified outcome is not shown as recovered. Request
exceptions are never shown as provider text: the Host snapshot projects `lastError` to the
stable `code` and timestamp only (the raw ledger text stays local for diagnosis), and the client
maps `QUOTA`, `RATE_LIMIT` / `RATE_LIMITED`, `AUTH` / `INVALID_CREDENTIAL`,
`MISSING_CREDENTIAL` and unknown codes to localized user-facing phrases. The entire account row is
one official `HoverCard` anchor (`side: 'start'`, `gap: 16`, grouped, theme surface), matching Forge's `ChangeRequestCard`. Forge fills its `li.change` row and places the block-level HoverCard wrapper inside it, so `gap: 16` is measured from the visible filled row edge. Here the wrapper cancels the `.pu-rows` list's `6px`/`8px` horizontal padding to span the full filled `.pu-block` edge-to-edge; matching `6px`/`8px` horizontal padding on `li.pu-row` plus an inset divider pseudo-element keeps all account icons and content in their original columns. The card
portal card always opens outside the right panel on its left instead of covering another account.
The rich content carries the account label and provider, localized `Available` or sanitized
failure status, each quota window, and exact today totals, input/output tokens, requests and
failures. Quota usage, countdown, limited state and local reset time are deliberate non-breaking
lines; a two-clause status breaks at punctuation and uses balanced wrapping so dates and words
stay intact. `aria-label` keeps the same friendly status for assistive technology. Load failures and the unsupported Host state show a short `Usage unavailable` line
with an icon and Retry, while a balance-refresh result briefly appears as a check or warning icon
beside the refresh action. The refresh action itself is a quiet 24px ghost button with a small
circular-arrow glyph; its text lives in `aria-label` and the official `Tooltip`, not in the toolbar. The status icon, quota bars, reset summary and compact usage block share that single full-row HoverCard; they are not separate tooltip anchors. Provider settings use the same official primitive for informational cards: a provider header summarizes type, account count, active account and credential reference, while each account row summarizes provider identity, sign-in or configuration state, credential reference, quota windows and today totals, with copy explaining the existing login, switch, test, edit and remove controls on the card. Provider and account status dots, credential references and account-switch chips have no Tooltip; native titles are absent. Only short control hints (refresh balance) and model identifiers keep the compact official Tooltip. The compaction model selector has no popup: detected limits, errors and the clamped trigger remain inline. The snapshot age
is likewise a 12px clock glyph plus the relative time (`刚刚`, `1 分钟前`), with the full
`Updated …` phrase reserved for its accessible label.

- **本地用量台账** — every model attempt on a managed route is attributed to the account the route
  resolved at that moment: requests, failures, input/output/cache/reasoning tokens, last-used time,
  last error code, and per-day buckets (retained 90 days). Persisted to
  `$DSH_HOME/storages/provider-accounts/usage.json`; nothing is written into configuration.
- **提供商侧配额/余额** — probed **per account** with that account's own stored key (write-only,
  never rendered):

  | Provider | Probe | What the account row draws |
  |---|---|---|
  | OpenCode Go / Zen | `GET https://opencode.ai/zen/go/v1/usage` (+ optional `console/api/billing/status`, `console/api/go/status`) | 5-hour / weekly / monthly **usage bars** with reset countdowns, `rate-limited` state, the account's prepaid **balance chip**, and spend meters from the console (`used / limit` under each bar) |
  | DeepSeek | `GET https://api.deepseek.com/user/balance` | the account's balance chips (total / granted / topped-up) |
  | OpenRouter | `GET https://openrouter.ai/api/v1/credits` | one **credits bar** (`used / purchased`) plus limit/used/remaining chips |
  | xAI | `GET https://api.x.ai/v1/api-key` (key check only) | no quota API exists — the block shows a **No quota API** chip, the key's `active` status, its name and creation time, and the local usage line |

  The `console/api/*` calls are undocumented enrichment: they are tried separately and their
  failure never hides the official usage percentages. A refused probe is recorded for that account
  alone and rendered as a warning inside its own row (for example an account with a valid key but no
- The ledger is read when the section mounts and then every 15 s while the built-in Session panel is
  open, paused while the tab is hidden and stopped when the panel hides and unmounts the section.
  **刷新余额** is the only manual action: it re-probes every configured account, because it costs
  upstream calls.

### Read API the section uses

Both endpoints are exact Fetch routes on the authenticated `/api` bridge, so the browser calls them
with a plain same-origin `fetch` and no Remote contribution of its own:

| Route | Purpose |
|---|---|
| `GET /api/provider-accounts-usage` | the whole snapshot (providers, accounts, balances, `updatedAt`) |
| `POST /api/provider-accounts-balance` | re-probe balances, then answer with the same snapshot |
| `POST /api/provider-accounts-test` | verify one account's stored key against its provider (`{ providerId, ref? }`) and answer `{ supported, ok, error? }` |

## Grok Build (native OAuth)

A SuperGrok / Grok Build subscription authenticates with **OAuth**, not API credits, so an `xai-…`
API key cannot use it. This plugin therefore implements the flow itself — no gateway, no external
service, only requests to x.ai:

- **Device OAuth** with the official CLI client (`b1a00492-073a-47ea-816f-4c329264a828`,
  `https://auth.x.ai/oauth2/device/code` → `https://auth.x.ai/oauth2/token`), including
  `authorization_pending` / `slow_down` handling and refresh-token rotation.
- **Token storage** as a write-only credential bundle under `GROK_BUILD_OAUTH`; the access token is
  refreshed automatically when it is within a minute of expiry.
- **Account identity** uses the token's `email` claim when present. Build access tokens observed
  in practice carry only `sub`; the plugin then reads the signed-in profile from
  `/user?include=subscription` and stores its email in the credential bundle. A sign-in that
  raced the first status read could previously persist the localized fallback (`Grok Build 账号` /
  `Grok Build account`); the usage snapshot substitutes the verified email for that placeholder
  and the settings page repairs the stored label once. When the profile endpoint is unreachable,
  the stable OAuth subject is shown instead as `Grok Build · <first 8 id characters>`, so two
  accounts never collapse into one generic name. A user-chosen custom label stays unchanged.
- **Upstream**: `https://cli-chat-proxy.grok.com/v1` with the CLI identity headers
  (`x-xai-token-auth: xai-grok-cli`, `x-grok-client-version: 1.0.60`,
  `x-grok-client-identifier: grok-shell`, `x-grok-client-mode: headless`,
  `user-agent: grok-shell/1.0.60 (linux; x86_64)`).
- **Protocol**: `POST /responses` (Responses API, SSE) translated into harness chunks — text,
  reasoning summaries, function calls, usage and finish reasons; `GET /models` fills the picker;
  `GET /billing?format=credits` drives the quota meter.
- **Registration**: the plugin registers its own adapter for the `grok-build` route, so no
  `llm-pi-ai` entry is written for it and the reconciliation step skips that provider.

### Steps

Grok Build is an ordinary catalog preset, listed next to xAI — the only difference is that its
credential is a sign-in instead of a key:

1. **Providers → Add provider → From the catalog → Grok Build (OAuth)**.
2. The form asks for no API key; press **Sign in**, open the shown link, enter the device code.
   The dialog polls until the token lands, then **Add provider** becomes usable.
3. On the saved account row: the sign-in identity, the monthly quota meter and **Sign in again** /
   **Test** / **Sign out**, in the same place every other provider keeps its per-account detail.
4. Its models appear in the picker under the `grok-build` route the plugin's adapter serves.

The native card is OAuth-only. Its **Add account** button opens the OAuth device sign-in dialog,
never the API-key form. Every saved Grok Build account owns a separate token bundle
(`GROK_BUILD_OAUTH`, `GROK_BUILD_OAUTH_2`, …); the dialog polls with that credential ref and the
Host stores the token bundle there. Blank labels use the verified account identity. Existing
accounts offer **Sign in again** to re-authenticate their own ref and **Sign out** to clear only
that ref. The switcher promotes the selected account to the first configured position, which is
the ref the native adapter and its probes use for later model requests.

### Deferred in this version

Prompt-cache/session affinity (`x-grok-session-id`, `prompt_cache_key`), reasoning replay,
gateway compaction and video generation are not implemented; requests are stateless, so cache hits
are lower than the official CLI's.

## ChatGPT subscription (native OAuth)

OpenAI API keys and ChatGPT subscriptions are separate credentials. The catalog preset **OpenAI**
still expects an `OPENAI_API_KEY` from the API platform. The separate **ChatGPT (OAuth)** preset
uses a ChatGPT Plus / Pro / Business / Enterprise subscription through the same Codex device
authorization as the official Codex CLI; it never asks for an API key or API credits.

- **Device authorization**: the plugin posts the public Codex client id
  `app_EMoamEEZ73f0CkXaXp7hrann` to
  `https://auth.openai.com/api/accounts/deviceauth/usercode`, displays `user_code`, and sends the
  user to `https://auth.openai.com/codex/device`. Polling
  `https://auth.openai.com/api/accounts/deviceauth/token` treats HTTP 403/404 as pending, then
  exchanges the returned authorization code and server PKCE verifier at
  `https://auth.openai.com/oauth/token` with the device callback URI.
- **Prerequisite**: the ChatGPT account must have Codex device-code authentication enabled
  (ChatGPT Settings → Security → Device code authentication for Codex). Personal accounts can
  enable it there; workspace accounts may require an administrator. HTTP 404 from the start
  endpoint is reported in the dialog with this instruction. The subscription also needs Codex
  entitlement; an account without it receives an authorization or entitlement error.
- **Token storage**: one write-only credential bundle under `CHATGPT_OAUTH` holds the access token,
  rotating refresh token, expiry time, verified email, OAuth subject, ChatGPT account id and plan.
  Access is refreshed within a minute of expiry. Status, poll and error responses never include
  either token. The displayed identity is the email claim, else `ChatGPT · <first 8 subject chars>`.
- **Upstream protocol**: `https://chatgpt.com/backend-api/codex/responses`, always with
  `stream: true` and `store: false`, carrying `Authorization`, `ChatGPT-Account-Id`,
  `originator: codex_cli_rs`, `OpenAI-Beta: responses=experimental` and a per-call `session_id` /
  `prompt_cache_key`. Harness messages map to Responses input with system text in `instructions`;
  SSE text, reasoning summary, function-call argument deltas and usage map to the same harness
  chunks as Grok Build. A stream without `response.completed` becomes a `TRANSPORT` error instead
  of a false successful finish, so it cannot clear the request-error marker.
- **Models and probe**: `GET /models?client_version=0.179.0` supplies the account's live model
  roster and hides non-selectable entries. If discovery is unavailable to the picker, a small
  static Codex list keeps the selector usable; the account probe requires live discovery and runs
  one tiny streamed completion. The plugin registers the native `chatgpt` adapter, writes no
  `llm-pi-ai` route, and skips reconciliation for it.
- **Plan and usage**: `GET https://chatgpt.com/backend-api/wham/usage` returns the same Codex
  subscription quota that the official client displays. The balance refresh stores the plan and
  draws the 5-hour and weekly windows as percentage meters with reset times. Windows are named
  by `limit_window_seconds` (18,000 → 5-hour, 604,800 → weekly), never by primary/secondary
  position, so plans whose primary window is weekly still get the right label. A zero usage
  percentage stays visible with a `0%` meter. `limit_reached` or `allowed: false` marks both
  windows rate-limited; `reset_at` or `reset_after_seconds` supplies the reset time. Only
  `plan_type` and the two quota windows leave this parser: account ids, email, raw backend
  objects and tokens are not stored in balance data. The Host keeps reset instants as ISO UTC;
  every quota tooltip and reset summary formats them in the browser's local time zone and locale.
  Request, token and failure counts still
  come from the local ledger and follow the same successful-finish recovery rule as other
  providers. Subscription quota is not an API-platform dollar balance; the endpoint's optional
  credits or additional metered limits do not produce dollar meters in this version.

### Steps

1. **Providers → Add provider → From the catalog → ChatGPT (OAuth)**.
2. Press **Sign in**, open `https://auth.openai.com/codex/device`, enter the displayed one-time
   code and finish in the browser. The dialog polls until tokens land, then registers the native
   ChatGPT provider automatically with the verified email (or stable OAuth subject), closes, and
   announces that ChatGPT was added. No second save click is needed.
3. To add another subscription, press **Add account** on the native card and complete the same
   OAuth device sign-in. Each account stores its own bundle (`CHATGPT_OAUTH`,
   `CHATGPT_OAUTH_2`, …), has its own quota rows, probe, re-authentication and sign-out controls.
   The account switcher makes the selected account first, which routes the native adapter to its
   ref. **OpenAI (API key)** remains available separately.
4. Pick a model from the **ChatGPT** provider group in the model selector.

**Add account** on this OAuth-only card always opens the OAuth dialog with a label field and no
API-key field. Blank labels use the verified email (or stable OAuth subject). **Sign in again**
targets that account row's existing credential ref; **Sign out** clears only that ref; **Delete**
removes the account row and can also clear its stored bundle. The ChatGPT Codex backend is a
subscription channel rather than the public OpenAI API, so model availability follows the
entitlement list returned for the active account.

## Antigravity subscription through official ACP (main-model adapter)

Antigravity is an Agent Provider (`google-ai-plan`, route `acp-google-ai-plan`) handled by `dist/google-agent.js` and `dist/agy-acp-proxy.js`. The hub does not implement Google OAuth, read `agy` tokens, or send requests to undocumented Gemini endpoints. Its only upstream path is the official `agy acp` process bridged over ACP stdio; the hub projects the profile into the built-in `@sirnple/dsh-acp-adapter` entry (`catalogId: 'antigravity-acp'`, `runtime: 'antigravity'`).

- **Executable resolution**: `resolveAgy()` chooses an explicit configured command, the managed client slot under `$DSH_HOME/provider-agent-clients/google-ai-plan/` according to the source preference, or the system install (`%LOCALAPPDATA%\agy\bin\agy.exe` / `~/.local/bin/agy`), then `agy` on `PATH`. Login (`agy login --no-browser`), status (`agy login --status`), quota (`agy usage --json`), and ACP (`agy acp`) all use the same executable resolved per request, so switching between managed and system installs takes effect without restarting DSH.
- **Accounts and isolation**: `dist/google-agent.js` stores labels, isolation directories, the active account, `loadBalance`, and the projection in `$DSH_HOME/provider-google-accounts.json` (no plaintext tokens). Isolated accounts set `HOME`, `USERPROFILE`, `ANTIGRAVITY_GEMINI_DIR`, `ANTIGRAVITY_APP_DATA_DIR`, and `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, and run `agy` with `--gemini-dir` / `--app-data-dir`; credentials stay in the official CLI's own files. `/api/provider-google-accounts` exposes login, status, account CRUD, and active-account actions; the active-account lease blocks removal while a proxy is running.
- **ACP projection and proxy**: `projectGoogleAcp()` writes one `acp-google-ai-plan` profile for the active account with `command: process.execPath`, args pointing at `agy-acp-proxy.js`, the resolved `agy` path, and `acp`; its env includes `AGY_CLI_DISABLE_AUTO_UPDATE`, usage spool/ref, the compaction value, and `DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS=1`. `agy-acp-proxy.js` forwards ACP stdio frames, applies launch load balancing (`applyGoogleLoadBalance()`), holds the account lease, and writes attempt/outcome usage events to the spool. Quota/usage comes from `agy usage --json` and ACP-reported token usage; unsupported states are surfaced as unavailable rather than estimated.
- **Managed client**: Antigravity is one of the 12 managed clients in `agent-clients.js`; see the managed-client section below for the official `agy` CLI 1.6.4 registry/lock, SHA-512 check, silent system adoption, takeover/switch/uninstall, and platform coverage.
- **Historical note**: the earlier `dist/antigravity.js` + pinned `dsh-agy-native` adapter and the `antigravity-acp` model provider id are retired. `RETIRED_MODEL_PROVIDERS` in `src/host/lib/routing/config.ts` includes `antigravity-acp`, and `retireModelProviderEntries()` removes historical settings while keeping stored credentials and usage rows.

## Google Gemini account (native OAuth) — retired

The former `dist/gemini.js` adapter and `gemini-oauth` model route are fully retired and no longer exist in this repository. The package has no `gemini-oauth` preset, no `/api/provider-accounts-gemini/*` routes, and no `GEMINI_OAUTH` token bundles are read or refreshed by the Host. `RETIRED_MODEL_PROVIDERS` in `src/host/lib/routing/config.ts` still names `gemini-oauth`, so `retireModelProviderEntries()` removes historical `gemini-oauth` entries from the Provider Hub settings and the subagent model-selection settings on startup while intentionally keeping stored credentials and historical usage rows. `tests/unit/phase2-host-test.mjs` covers this cleanup.

Google users have two supported paths:

- **Gemini API (`google`)** model provider with a `GEMINI_API_KEY` API key — the existing catalog preset.
- **Antigravity (`google-ai-plan`)** Agent provider through the official `agy` CLI (ACP proxy and managed-client install described in the earlier sections).

The earlier experimental organization Code Assist OAuth path is no longer offered; Host environment variables `DSH_PROVIDER_HUB_GEMINI_CLIENT_ID` / `DSH_PROVIDER_HUB_GEMINI_CLIENT_SECRET` and `GOOGLE_CLOUD_PROJECT` do not enable any current login entry. The personal-account live probe on 2026-12-21 (OAuth stored a verified email, then the first `loadCodeAssist` request failed with `This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google`) is retained as historical context only; mocked transport tests of the old adapter no longer describe shipped behavior.

## 自动压缩阈值（百分比策略）

「提供商」页底部提供自动压缩阈值卡片，配置存于本插件自己的 `provider-accounts.compaction`，整块通过同一 settings revision 写入，无需重启。策略只包含百分比：

- `thresholdPercent`（整数 1–100，默认 80）是 DSH 原生模型提供商的全局触发比例。原生引擎使用 `thresholdRatio = thresholdPercent / 100`，并按上游规则同步缩小保留尾部。
- `providerOverrides` 最多 64 条，每条形如 `{ provider, thresholdPercent }`。原生 `compactPressure` 读取 `header.config.provider`，精确匹配时以该提供商的百分比创建只读 `config` 视图；未匹配时使用全局比例。匹配不看 `/model` 的模型 ID，因此同一个模型提供商下切换模型不会改变阈值。
- `agentProviderOverrideEnabled` 是外部 Agent 的主开关列表，默认 `[]`，只接受 `'google-ai-plan'` 与 `'grok-build'`，去重并按固定顺序归一化。仅当 `compaction.configured === true` 且 ID 在该列表内时，该 Agent 才使用 DSH 百分比；其他情况使用外部 CLI 自身默认阈值。`providerOverrides` 和全局 `thresholdPercent` 都不会单独打开外部覆盖。`compaction.js` 的 `EXTERNAL_AGENT_PROVIDER_IDS` 固定为 `['google-ai-plan', 'grok-build']`；10 家声明式外部 Agent（`EXTERNAL_AGENT_SPECS` 的 `github-copilot`、`codebuddy`、`kiro`、`devin`、`qoder`、`auggie`、`amp`、`factory-droid`、`junie`、`muse-code`）不在该列表中，`normalizeExternalAgentOverrideEnabled()` 会忽略它们的 ID，设置页的自动压缩阈值列表也只显示 Antigravity（内部 provider ID `google-ai-plan`）与 Grok Build 两行。**外部自动压缩百分比覆盖开关目前仅作用于 Antigravity（`google-ai-plan`）与 Grok Build（`grok-build`）；新增 10 家外部 Agent 均保持各自厂商默认压缩策略。**
- `agentProviderOverrides` 最多两条，只接受 `provider: 'google-ai-plan' | 'grok-build'` 与 `thresholdPercent`。它只保存提供商单独百分比，仅在主开关开启时生效；主开关开启但没有条目时继承全局百分比。主开关关闭时条目仍可保留供以后重新开启，不参与投影或原生估算。Antigravity（内部 provider ID `google-ai-plan`，官方 CLI `agy`）开启时投影为 `AGY_CLI_AUTO_COMPACT_OVERRIDE: "<pct>%"`，Grok Build 开启时投影为 `GROK_AUTO_COMPACT_THRESHOLD_PERCENT: "<pct>"`。外部阈值作用于整个 Agent Provider 进程，不按 CLI 内部模型区分。`buildExternalAgentProfile()` 不为 10 家外部 Agent 写入任何压缩阈值环境变量，它们保持各厂商默认压缩策略。
- 关闭状态由插件写入空字符串标记，不能简单省略环境变量：Host 可能继承同名进程环境，省略不会清除它。`agy-acp-proxy.js` 和 `grok-acp-proxy.js` 在启动官方 CLI 前调用 `childCompactionEnv(env, key)`，值为空或全空白时删除该键；开启时的非空百分比原样传递。没有空标记的非空外部变量视为操作者自行设置，保留原值。未配置策略、或旧配置没有主开关字段时，两者默认关闭，不再出现 Antigravity 的隐式 `100%` 强制覆盖。
- `modelOverrides`、`thresholdTokens` 与 `mode` 已移除。旧策略中这些固定数字字段会被忽略；宿主在加载到旧字段时通过 `configEditor.edit` 自动写回仅含 `configured`、`thresholdPercent`、`providerOverrides`、`agentProviderOverrideEnabled`、`agentProviderOverrides` 的新形状，负载中的数值 token 预算和按模型条目不会转换成百分比。旧 `agentProviderOverrides` 中 `mode: 'tokens'` 的条目同样丢弃。升级时缺少主开关字段按默认关闭处理，历史单独百分比保留但暂不生效，直到用户打开该 Agent 的主开关。
- 设置页只有全局百分比滑块和一个统一的“提供商阈值”列表。原生模型提供商每行是“自定义百分比”开关；外部 Agent Provider 中只有 Antigravity（内部 provider ID `google-ai-plan`）与 Grok Build 两行（`client.js` 的 `EXTERNAL_AGENT_COMPACTION` 仅含这两个条目），每行先显示默认关闭的“覆盖默认阈值”主开关，关闭时显示厂商默认值说明并隐藏内部百分比控件。主开关开启后显示“使用提供商单独百分比，不跟随全局值”的第二个开关及输入控件；两者都关闭时显示跟随全局值。10 家声明式外部 Agent 不在此列表中，保持各自厂商默认压缩策略。原生提供商的候选来自 `ctx.remote.models.catalog()`，排除 `acp-*` 与外部 Agent 自身标识；已保存但不在当前目录中的提供商仍显示以允许关闭或修改，Antigravity 与 Grok Build 则始终列出。输入控件使用 DSH `Input` 原语，开关为带 `role="switch"` 的按钮。设置导航、页面标题及包元数据的标题统一为“提供商 / Providers”。
- 插件只读包覆 `BasicCompactionEngine` 的 `config` 与单次 `compactPressure`，不替换测量、工具结果裁剪、摘要、锁、重试、失败路径或手动 `/compact`。所有新引擎实例与已接入的隔离 preset 实例都会接入，停用插件后回退原生路径。对 `acp-google-ai-plan`、`acp-grok`、`acp-grok-*` 与 `acp-grok-build` 路由，若对应外部主开关关闭（包括未配置以及第三方 `compact-control` 回退场景），wrapper 的 `compactPressure` 直接返回 `null`，不调用原生压缩；主开关开启后仍使用既有全局/原生提供商百分比逻辑。其他 ACP 路由行为不变。`externalAgentKeyForProvider()` 只映射上述路由；10 家外部 Agent 的 `acp-<providerId>`（含非活动账号的 `acp-<providerId>-<slug>`）路由不在该映射中，也不接收本插件写入的阈值环境变量，压缩由官方 CLI 按其厂商默认策略执行。
- 升级自第三方 `dsh-compact-control` 时，本插件卡片尚未保存（`configured: false`）会沿用其当前百分比，不静默改阈值；第一次在卡片保存后由本插件接管。
- **dsh-context 的读取边界：** 上游 `dsh-context@0.97.0`（当前安装）和 `0.100.1`（npm 最新核查版本）都从 DSH 官方 timeline、tokenMeasurement、tokenUsage、contextPressure、contextBreakdown 读取用量与窗口数据。它们没有压缩阈值配置项，也不读取 DSH `BasicCompactionEngine` 的内部策略；其 reserve 函数固定计算 `threshold = min(floor(contextWindow × 0.8), contextWindow - output - 65536)`。Provider Hub 的阈值写入实际引擎与外部 Agent 启动环境，但当前官方投影没有触发阈值字段，dsh-context 也不消费本插件的私有 Symbol。因此本仓库不再发布 `Symbol.for('dsh-context.compaction-policy')` / `Symbol.for('dsh-provider-hub.compaction.display')`，不再提供本地补丁脚本，也不修改 profile 中 `node_modules/dsh-context` 的文件；面板显示需等待 dsh-context 上游读取 DSH 公开的有效压缩策略后再对接。
- 保存后原生压力检查立即读取新比例；外部 Agent 主开关或百分比变更通过 `loader/volatile-update` 重新投影，新启动或恢复的 ACP 会话使用新环境，已运行进程保留启动值。投影定时器在 HMR 事务之外调度，避免 `HMR transactions cannot be nested`。修改已运行进程的环境只能重启该外部 Agent，配置保存本身不会删除现有进程的变量。

```yaml
compaction:
  configured: true
  thresholdPercent: 40
  providerOverrides:
    - provider: chatgpt
      thresholdPercent: 55
    - provider: opencode-go
      thresholdPercent: 30
  agentProviderOverrideEnabled:
    - google-ai-plan
    - grok-build
  agentProviderOverrides:
    - provider: google-ai-plan
      thresholdPercent: 50
    - provider: grok-build
      thresholdPercent: 65
```

该集成需要 DSH `@deepseek-ai/dsh-compaction-basic >= 0.2.2-rc.1`。缺少该引擎包时其余提供商
与用量功能正常工作，阈值编辑仍可保存，但不会在旧 Host 上生效。

## 非 Claude 官方外部 Agent 与自定义 ACP Agent

`dist/external-agents.js` 同时管理两类 Agent 提供商：10 家非 Claude 官方外部 CLI（声明式注册表 `EXTERNAL_AGENT_SPECS`），以及保存在 `provider-external-agents.json` 中的自定义 ACP Agent（`custom: true`）。`dist/external-acp-proxy.js` 是两者共用的 ACP stdio 透明代理；`grok-agent.js` 的 `apply()` 调用 `registerExternalAgents(ctx)` 注册 HTTP 路由与启动投影；`index.js` 启动时调用 `projectExternalAgentsAcp(child)`，并在用量提供商列表中加入 `listExternalAgentUsageProviders()` 的启用项。`resolveExternalAgentLaunch()` 读取 `agent-clients.js` 的 `getClientSourcePreference()` 与 `resolveManagedClientLaunch()`，在自定义命令之后按系统/托管偏好解析启动来源。

### 归属原则与内置 10 家

Agent 提供商只覆盖不提供外部模型 API Key、只能订阅并配合自家官方 Agent CLI 使用的服务；能使用 API Key 或模型直连的服务归属模型提供商。内置 10 家、Antigravity（`google-ai-plan`）与 Grok Build（`grok-build`）合计 12 家非 Claude 官方 Agent 提供商。

| 提供商 ID | 显示名称 | `catalogId` | 官方 CLI 可执行文件 | ACP 启动参数 | `npx` 回退包 | profile `runtime` | 账号隔离 | 登录方式 |
|---|---|---|---|---|---|---|---|---|
| `github-copilot` | GitHub Copilot | `github-copilot-cli` | `copilot` | `--acp --stdio` | `@github/copilot` | 无 | `COPILOT_HOME` | `cli-device`：`copilot login --device-code` |
| `codebuddy` | CodeBuddy / WorkBuddy Code | `codebuddy-code` | `codebuddy`、`codebuddy-code` | `--acp` | `@tencent-ai/codebuddy-code` | `codebuddy` | `CODEBUDDY_CONFIG_DIR` + HOME/USERPROFILE（Windows 另设 APPDATA/LOCALAPPDATA） | `acp-auth`：微信中国站、Google/GitHub 国际站、iOA、企业域名四种 `authenticate` |
| `kiro` | Kiro CLI | `kiro` | `kiro-cli`、`kiro` | `acp --agent-engine=v3` | 无 | 无 | `KIRO_HOME` | `cli-browser`：`kiro-cli login` |
| `devin` | Devin CLI | `devin` | `devin` | `acp` | 无 | `devin` | `XDG_DATA_HOME`（Windows 另设 `APPDATA`） | `cli-browser`：`devin auth login` |
| `qoder` | Qoder CLI | `qoder` | `qodercli`、`qoderclicn` | `--acp` | `@qoder-ai/qodercli` | 无 | HOME/USERPROFILE | `cli-browser`：`qodercli login` |
| `auggie` | Auggie CLI | `auggie` | `auggie` | `--acp` | `@augmentcode/auggie` | 无 | HOME/USERPROFILE | `cli-browser`：`auggie auth login` |
| `amp` | Amp | `amp-acp` | `amp-acp` | 无 | 无 | 无 | `XDG_DATA_HOME` | `cli-browser`：`amp login`（登录 CLI 为独立的 `amp`） |
| `factory-droid` | Factory Droid | `factory-droid` | `droid` | `exec --output-format acp-daemon` | `droid` | 无 | HOME/USERPROFILE | `cli-device`：`droid login` |
| `junie` | JetBrains Junie | `junie` | `junie` | `--acp=true` | 无 | 无 | HOME/USERPROFILE | `cli-interactive`：`junie`，显示带隔离变量的终端命令并等待凭据 |
| `muse-code` | Muse Code | `muse-code` | `muse`、`muse-code` | `acp` | 无 | 无 | HOME/USERPROFILE + `XDG_CONFIG_HOME=.config` | `cli-device`：`muse login` |

- 5 家带 `npx` 回退：`github-copilot`、`codebuddy`、`qoder`、`auggie`、`factory-droid`；5 家没有：`kiro`、`devin`、`amp`、`junie`、`muse-code`。`npx` 回退运行 `npx -y <npxPackage> ...npxArgs`。
- 内置静态环境变量：`auggie` 设置 `AUGMENT_DISABLE_AUTO_UPDATE=1`；`factory-droid` 设置 `DROID_DISABLE_AUTO_UPDATE=true`、`FACTORY_DROID_AUTO_UPDATE_ENABLED=false`；`muse-code` 设置 `MUSE_EXPERIMENTAL_ACP=on`。
- 未纳入的 4 个 ID：`gemini-cli`（个人 Google AI Plan 已迁至 Antigravity；Gemini API Key 走模型提供商 `google`）、`qwen-code`（免费 OAuth 已停，走 `qwen-token-plan`）、`cursor`（已与 Grok Build 合并）、`codex`（ChatGPT OAuth 订阅由模型提供商 `chatgpt` 覆盖）。它们已从注册表、用量提供商列表与 `provider-catalog.json` 的 Agent 条目移除，POST `/api/provider-external-agents` 返回 HTTP 400。

### MITNC-1.0 反 Claude 守卫

按 MITNC-1.0（MIT + NO CLAUDE，源码可见、非 OSI 批准）许可与项目边界，代码在四个入口拒绝 Claude/Anthropic 内容：

1. **内置外部 Agent 注册表**：`FORBIDDEN_AGENT_PROVIDER_IDS = ['claude', 'claude-acp', 'claude-code', 'anthropic-claude']`。`externalAgentSpec()` 返回 `undefined`；`assertAllowedExternalAgent(providerId, store)` 抛出 `Agent Provider "<id>" is permanently unsupported in Provider Hub`；`/api/provider-external-agents` 返回 HTTP 400。
2. **自定义 ACP Agent**：`CLAUDE_GUARD_PATTERN = /claude|anthropic/i`。`isClaudeAgentContent()` 检查 `id`、`name`、`command`、`acpArgs`（同时检查数组拼接后的字符串）；`assertNoClaudeAgentContent()` 对命中字段抛出 `自定义 Agent 的 <field> 不得包含 Claude/Anthropic 相关内容（MITNC-1.0）`。`add-custom-provider`、`update-custom-provider`、`test-custom` 与 `assertAllowedExternalAgent()` 均执行该守卫；`loadExternalAgentStore()` 与 `listAllExternalAgentSpecs()` 丢弃历史状态中 ID、名称、命令或参数命中该模式的条目。保留 ID 另由 `isReservedCustomAgentId()` 拒绝：`grok`、`grok-*`、`google-ai-plan`、`antigravity`、`kimi`、`acp-*` 与全部内置外部 ID。
3. **托管客户端**：`agent-clients.js` 的 `FORBIDDEN_CLIENT_PROVIDER_IDS = ['claude', 'claude-acp', 'claude-code', 'anthropic-claude']`；GET 返回 12 家白名单状态，POST 对上述 ID 返回 HTTP 400 `{ ok: false, code: 'FORBIDDEN_PROVIDER' }`，`install` 等写动作拒绝未知 ID。
4. **目录与许可文件**：`provider-catalog.json` 的 Agent 列表不含 Claude；根 `LICENSE` 以 `LicenseRef-MITNC-1.0` 声明并保留 NO CLAUDE EXCLUSION 条款。`package.json` 的 `license` 与 README 许可徽章同步该许可。

### 自定义 Agent（ACP）字段、派生与隔离

`mutateExternalAgentStore()` 的 `add-custom-provider` 只需 `command`（去除首尾空白后非空，最长 500 字符）。`name` 可省略或传空；省略时由 `deriveCustomAgentName(command)` 取路径 basename（同时识别 `/` 与 `\`），去除 `.exe`、`.cmd`、`.bat`、`.com`、`.ps1`、`.sh`、`.mjs`、`.cjs`、`.js` 后缀并截断到 80 字符，空时回退为命令前 80 字符。`id` 可省略；省略时由 `deriveCustomAgentId(name, command, store)` 生成：

- 先取名称 slug，名称 slug 长度不足 2 时取命令名 slug；`/[^a-z0-9]+/` 替换为 `-` 并去首尾 `-`。
- slug 不以小写字母开头或长度不足 2 时加 `custom-` 前缀；为空、过短或非法时回退 `custom-agent`；命中保留 ID 时改为 `custom-<slug>`（截断到 26 字符）。
- 候选必须满足 `CUSTOM_AGENT_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/`、非保留且不在现有 `providers` 中；冲突时依次追加 `-2`、`-3` 等后缀（总长度不超过 32）。

可选字段：`acpArgs`（字符串数组或带单/双引号的参数字符串，未闭合引号报错）、`staticEnv`（`Record<string,string>`；键名须匹配 `/^[A-Za-z_][A-Za-z0-9_]*$/`，值须为字符串）、`loginCommandText`（最长 500 字符的展示提示）、`summary`（最长 200 字符）。保留静态环境变量键：`DSH_HOME`、`PATH`、`SystemRoot`、`ComSpec` 与 `USAGE_ENV` 的 provider/ref/spool 变量；覆盖时抛出错误。

持久化条目形状：

```json
{
  "custom": true,
  "enabled": true,
  "name": "My ACP Agent",
  "summary": "internal tools",
  "command": "my-agent",
  "acpArgs": ["--acp", "--stdio"],
  "staticEnv": { "API_BASE_URL": "http://127.0.0.1:9000" },
  "loginCommandText": "my-agent login",
  "isolation": { "mode": "home-full", "envVar": "" },
  "active": "host",
  "accounts": [
    { "id": "host", "label": "默认环境", "source": "synced", "home": "", "usageRef": "MY_AGENT_AGENT_SYSTEM" }
  ],
  "dismissedHost": false,
  "loadBalance": false
}
```

新建自定义提供商默认 `isolation.mode = 'home-full'`（`normalizeCustomIsolation()` 对空值回退该模式），创建时自动加入一个不使用隔离变量的 `host` 账号并设为活动账号，立即投影为 `acp-<id>`。`customSpecFromEntry()` 生成统一 Spec：`custom: true`、`catalogId: id`、`executables: [command]`、`acpArgs`、`staticEnv`、`loginFlow.strategy = 'cli-interactive'`、`loginCli = []`、`authMarkers = []`、`identityKind = 'generic'`、`isolation.mode = 'home-full'` 且 `supportsIsolatedAccounts: true`。历史 `home` / `env` / `none` 仍可读取；`update-custom-provider` 会把历史 `none` 升级为 `home-full`，并保留已有账号、`enabled`、`dismissedHost`、`loadBalance`。UI 不再提供隔离模式选择器、Agent ID 输入框、登录命令提示或简短说明输入框：名称与 ID 在服务端派生，表单只发送 `name`、`command`、`acpArgs`、`staticEnv`（服务端与存储结构继续兼容历史上已保存的 `loginCommandText` / `summary` 字段）。

`accountIsolationEnv()` 对 `home-full` 的隔离账号返回 `HOME=home`、`USERPROFILE=home`、`XDG_CONFIG_HOME=<home>/.config`、`XDG_DATA_HOME=<home>/.local/share`、`XDG_CACHE_HOME=<home>/.cache`，Windows 另返回 `APPDATA=<home>/AppData/Roaming` 与 `LOCALAPPDATA=<home>/AppData/Local`。`ensureExternalAccountHome()` 同时创建这些子目录（Windows 还创建 `AppData/Roaming` 与 `AppData/Local`）。`host` / synced 账号返回 `{}`，保留宿主环境。`inspectExternalAccountAuth()` 对自定义提供商在 synced 账号或隔离目录存在时返回 `authPresent: true`，使其可参与就绪列表、多账号切换与负载均衡。

`test-custom` 不写入状态，只校验字段并调用 `probeExternalAgentHandshake()`；估算时使用 `custom-test` 作为临时 ID（或传入 `id`）、`isolation: none` 与合成 synced 账号。`add-custom-provider` / `update-custom-provider` 成功后返回 `{ ok: true, provider: <id>, providers }` 并执行 ACP 投影；`set-command` 对自定义提供商会重新执行字段校验，`enable` 对已有自定义条目保留原规格字段。`remove-provider` / `disable` 对自定义提供商同样删除状态条目、`$DSH_HOME/provider-agent-auth/<id>` 下的自建目录与受管路由。

### 状态文件、账号与存量迁移

`$DSH_HOME/provider-external-agents.json`（未设置 `DSH_HOME` 时为 `~/.dsh/provider-external-agents.json`）由 `loadExternalAgentStore()` / `saveExternalAgentStore()` 读写；保存时先写 `<file>.<pid>.tmp` 再 `renameSync`。顶层形状：

```json
{
  "version": 1,
  "providers": {
    "github-copilot": {
      "enabled": true,
      "command": "",
      "active": "work",
      "accounts": [
        {
          "id": "work",
          "label": "Work",
          "source": "isolated",
          "home": "<DSH_HOME>/provider-agent-auth/github-copilot/work",
          "usageRef": "GITHUB_COPILOT_AGENT_WORK",
          "identityKey": "uid:123"
        }
      ],
      "dismissedHost": false,
      "loadBalance": true
    }
  },
  "managedRouteKeys": ["github-copilot"]
}
```

- `accounts[].source` 为 `synced`（使用宿主 CLI 登录态的 `host` 账号，`home` 为空）或 `isolated`（独立目录）。`usageRef` 由 `usageRefForExternalAccount(providerId, accountId)` 生成：`<PROVIDER>_AGENT_<ACCOUNT>`，synced 账号的 account 部分为 `SYSTEM`。
- 旧版 `system` 占位账号在加载时迁移：只有宿主登录态存在时才转成 `host` / `synced` 账号；否则丢弃。已删除的 `host` 通过 `dismissedHost: true` 记住，GET 的 `syncAllHostExternalAccounts()` 不自动重新加入；`action: 'sync-host'` 可强制重新接管，`action: 'enable'` 也会同步宿主登录态。自定义提供商跳过宿主同步。
- `loadExternalAgentStore()` 遇到无效 JSON、`version !== 1`、非法 `providers` 返回空状态；丢弃禁止的 `managedRouteKeys` 与不在规格中的提供商。每个账号保留公开 `identityKey`（若存在）。
- `managedRouteKeys` 只记录本模块投影的外部/自定义键。`loadBalance` 缺省为 `false`，可由 `load-balance` / `set-load-balance` 设置；`snapshotExternalAgents()` 返回 `loadBalance`、`loginCliPresent`、`loginSharesCli`、`loginViaNpx`、`supportsDeviceLogin`、`supportsAcpAuth`、`acpAuthMethods`、`loginStrategy`、`loginAutoOpensBrowser`、`loginMethods`，自定义条目额外返回 `custom: true`、`acpArgs`、`staticEnv`、`isolationMode`、`isolationEnvVar`。

### 登录前置流程与重复账号检测

`startExternalLoginFlowJob()` 是所有「添加账号 / 登录 / 重新登录」动作共用的后台任务。`login-flow-start`（别名 `acp-login-start`）以 `spec.loginFlow` 起飞：

- **`cli-device`**（`github-copilot`、`factory-droid`、`muse-code`）：用官方登录 CLI 的 `login` 参数启动；从输出提取设备码与授权 URL。`autoOpensBrowser` 为 `true` 时由 `browser-open.js` 打开系统默认浏览器，否则在弹窗显示链接与设备码复制按钮。可在登录输出中匹配 `extractDeviceCodeFromText()`。
- **`cli-browser`**（`kiro`、`devin`、`qoder`、`auggie`、`amp`）：启动官方浏览器登录命令，从输出提取 `https?://` 授权 URL；`autoOpensBrowser` 为 `true` 时自动打开浏览器，弹窗同时保留「未弹出？重新打开」链接。`amp` 的登录 CLI 为独立 `amp`（`loginSharesCli: false`），托管 `amp-acp` 或自定义路径仅用于运行入口；未检测到 `amp` 时弹窗显示需要安装 `amp` 的提示。
- **`acp-auth`**（`codebuddy`）：启动官方 CLI 的 ACP stdio，发送 `initialize` 后调用 `authenticate`；支持 `internal`（微信中国站）、`external`（Google/GitHub 国际站）、`iOA`、`selfhosted`（企业域名）四种 `methodId`，从 ACP 授权请求提取 `authUrl` 并可自动打开浏览器。经 ACP `_meta['codebuddy.ai/userinfo']` 或 `userInfo` 提取公开昵称、邮箱、用户 ID。`acp-login-start` 等旧别名继续指向同一处理器。
- **`cli-interactive`**（`junie`；自定义 Agent 也使用此 shape 但 UI 不显示厂商登录按钮）：不启动浏览器，任务返回带隔离环境变量的 `accountLoginHint()` 终端命令；Host 每 700/1000 ms 检查 `authMarkers`，凭据出现后提交账号。

生命周期与隔离：

1. 新账号（未传 `accountId`）由 `nextAccountIdFor()` 生成账号 ID，并在 `$DSH_HOME/provider-agent-auth/<providerId>/<账号 ID>` 创建临时目录；任务数据结构只保存内存状态，不在成功前修改 `provider-external-agents.json`。
2. 任务副本脱离热重载：通过 `ctx.effect` 与 `probeExternalAgentHandshake` 相同的非热重载调度保存；同一提供商只保留一个 `acpLoginJobs` 任务，新 `login-flow-start` 会取消上一个。`login-flow-cancel` / `acp-login-cancel` 终止子进程并调用 `cleanupTempHome()` 删除临时目录。
3. 成功时 `onComplete()` 重新加载最新 store；新账号先执行 `findDuplicateExternalAccount(spec, targetEntry, env, platform, identityKey)`。重复则构造 `code: 'ACCOUNT_ALREADY_EXISTS'`、`duplicate: true`、`existingAccount` 的错误，外层将任务标记为 `duplicate` 并清理临时目录。`identityKey` 的选取顺序见下节。
4. 非重复时追加 `{ ...targetAccount, label, identityKey? }`；账号备注优先，其次公开昵称/用户名/邮箱，否则默认 `<提供商名称> 账号 N`。如果没有有效活动账号，把新账号设为 active。再次登录已有账号只更新公开身份、公开名称（仅在自动标签时）与 `identityKey`，保留原账号 ID 与隔离目录。完成后 `projectExternalAgentsAcp()` 投影并返回更新后的 `providers`。
5. 子进程退出且无凭据视为失败并清理临时目录；`exit 0` 或检测到标记文件都会触发成功提交。超时默认 300000 ms。
6. 仍保留旧的 `login-start` / `login-status` 动作供直接 CLI 启动兼容使用（`loginJobs` 以 `${provider}:${accountId}` 为键，输出仅保留最近 2000 字符）；0.4.3 的界面使用 `login-flow-*`，旧路径不执行新账号重复检测与临时目录提交逻辑。

重复检测 `findDuplicateExternalAccount()`：只有新 `identityKey` 为非空字符串时比较；遍历同一提供商已有账号，优先使用持久化的 `account.identityKey`，缺省时用 `inspectExternalAccountAuth()` 重新提取。比较前去除首尾空白；相等即返回已有账号。`loadExternalAgentStore()` 只持久化 `identityKey`，不持久化令牌。

- **来源优先级**：`uid:<userId>`（字段 `userId`、`user_id`、`uid` 或 `sub`）→ `email:<小写邮箱>` → `user:<小写 login/username/userName>` → `nick:<小写昵称/企业名>`（仅 CodeBuddy 的 `includeNick` 路径）→ 空字符串（不判定重复）。
- **提取入口**：`extractPublicAcpIdentity(result)` 从 ACP `authenticate` 的 `result._meta['codebuddy.ai/userinfo']` 或 `result.userInfo` 读取白名单字段；`extractCodeBuddyPublicIdentity()` 从 CodeBuddy `.info` JSON 的 `userInfo` / `user` / `account` 记录提取；`extractGenericPublicIdentity()` 从通用标记 JSON 的 `user` / `account` 记录提取。`publicLabel` 优先级为昵称 → 用户名 → 邮箱 → 企业名；仅作为展示。

### ACP 投影与 `managedRouteKeys`

`projectExternalAgentsAcp(ctx, store, env)` 在 `configEditor.entries()` 中找到 `options.id === 'dsh-acp-adapter'`（或 `include:dsh-acp-adapter`）的条目，经 `editor.edit(entry, ...)` 写回 `buildExternalAgentsUpstreamConfig()` 的结果，并把返回的 `managedRouteKeys` 保存到状态文件。`registerExternalAgents(ctx)` 在 `ctx.inject(['configEditor'])` 内缓存可用 `editorCtx` 并在 effect 释放时清空；所有 HTTP 路由变更均通过 `editorCtx ?? ctx` 触发即时投影，启动回调同步宿主账号后始终执行一次投影（若预览结果与现存配置完全一致则跳过 `editor.edit` 事务）。

`buildExternalAgentsUpstreamConfig(current, store, env, platform)` 的规则：

1. 以 `{ ...(current.agents ?? {}) }` 为起点，保留现有全部 profile。
2. 删除 `store.managedRouteKeys` 中记录的键，同时遍历其余条目并用 `isExternalAgentProjectedProfile(profile)` 清理历史孤立的外部/自定义 ACP 投影（仅匹配 `args[0]` 指向 `external-acp-proxy.js` 且带非空 `USAGE_ENV.provider` 的 profile）；始终跳过 `grok`、`grok-*` 与 `google-ai-plan`，因此 Grok Build、Antigravity 与用户手动配置的 ACP profile 不被该模块删除或改写。
3. 对 `listAllExternalAgentSpecs(store)`（内置 10 家后接已存自定义条目，按插入顺序）中 `enabled === true` 且至少有一个账号的提供商，**只投影当前活动账号**为一个键 `spec.id`；一个提供商只有一个 `acp-<providerId>` 路由（例如 `acp-github-copilot`、`acp-codebuddy`、`acp-my-agent`），不存在非活动账号路由。投影前会删除历史版本留下的 `routeKeyForExternalAccount()` 非活动键。`snapshotExternalAgents()` 的 `accounts[].route` 只有当前账号返回该路由，其余为空。
4. 返回的 `managedRouteKeys` 是本轮启用的外部/自定义提供商 ID 列表（去重）；禁用或移除提供商后，下一轮投影删除旧键。总入口为 `dsh-acp-adapter` 的 `agents` 映射（适配器加 `acp-` 前缀）；这些路由不写入 `llm-pi-ai`，不出现在「模型」分组。

每个 profile 的字段：`name` 为 `<提供商名称> · <账号标签>`；`catalogId` 取规格（自定义为自身 ID）；仅 `codebuddy` 与 `devin` 写 `runtime: 'codebuddy'` / `'devin'`；`command` 为当前 `process.execPath`；`args` 为 `[external-acp-proxy.js 的绝对路径, launch.command, ...launch.args]`；`env` 依次包含 `staticEnv`、账号隔离变量，以及 `USAGE_ENV.provider`、`USAGE_ENV.ref`、`USAGE_ENV.spool`（spool 目录来自 `usageSpoolDir(env)`）。投影保留 `base` 的其他字段，并补默认值 `aiApproval: base.aiApproval ?? false`、`createAgentSessionTool: base.createAgentSessionTool ?? false`、`handoffHistoryTool: true`、`highRiskAction: base.highRiskAction ?? 'deny'`。`buildExternalAgentProfile()` 不写入 `AGY_CLI_AUTO_COMPACT_OVERRIDE`、`GROK_AUTO_COMPACT_THRESHOLD_PERCENT` 或任何其他压缩阈值变量；10 家外部 Agent 与自定义 ACP Agent 均不接收 DSH 压缩百分比。

### 真实 ACP 握手探测

`probeExternalAgentHandshake(spec, entry, account, { env, platform, timeoutMs = 15_000, launchOverride })` 用解析后的命令与参数启动 ACP 进程，`env` 为宿主环境叠加 `staticEnv` 与 `accountIsolationEnv()`，通过 stdio 发送一行 NDJSON：

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"dsh-provider-hub","version":"probe"}}}
```

- 收到 `id === 1` 且无 `error` 返回 `{ ok: true, agentName, agentVersion, protocolVersion, elapsedMs, command, source }`；`test-custom` 还返回 `agentName` 给创建前表单。
- `id === 1` 带 `error` 返回 `ok: false` 与 `ACP 错误 <code>: <message>`；`timeoutMs`（默认 15000 ms）内无响应返回 `ok: false`，错误以 `ACP initialize 握手超时（15000 ms）` 开头并附 stderr 最后 300 字符；进程提前退出返回 `进程在握手前退出（exit <code>）`；`spawn` 失败返回 `进程错误：<message>`；`missing` 时不启动进程并返回未检测到可执行文件。
- 每次探测结束都终止子进程；无法解析为 JSON 的输出行被忽略。同一时间只允许一个探测任务；并发 `test` / `test-custom` 返回 `{ ok: false, error: '已有连接探测正在运行，请稍候' }`（HTTP 200）。
- `test` 选择 `input.accountId ?? entry.active ?? accounts[0]` 的账号；`test-custom` 使用未持久化的字段与 `isolationMode: 'none'` 运行握手。

### HTTP 接口 `/api/provider-external-agents`

`registerExternalAgents(ctx)` 注册精确路由 `/api/provider-external-agents`，方法 GET 与 POST，`requestBody: 'buffered'`，响应 `application/json; charset=utf-8`。

GET 返回 `{ ok: true, version: 1, providers: snapshotExternalAgents() }`；先执行 `syncAllHostExternalAccounts()`，有变化且投影成功时保存。`providers` 依次列出 10 家内置外部 Agent（始终返回），再接已存自定义条目（跳过非法、保留或含 Claude 内容的条目）。每个提供商行含 `id`、`name`、`catalogId`、`runtime`、`summary`、`enabled`、`loadBalance`、`command`、`resolvedCommand`、`launchSource`（`custom` / `managed` / `binary` / `npx` / `missing`）、`cliPresent`、`loginCliPresent`、`loginSharesCli`、`loginViaNpx`、`supportsDeviceLogin`、`supportsAcpAuth`、`acpAuthMethods`、`loginStrategy`、`loginAutoOpensBrowser`、`loginMethods`、`supportsIsolatedAccounts`、`isolationEnv`、`loginCommandText`、`hostSyncAvailable`、`accounts`；自定义条目额外有 `custom: true`、`acpArgs`、`staticEnv`、`isolationMode`、`isolationEnvVar`。账号行含 `id`、`label`、`rawLabel`、`source`、`system`（恒为 `false`）、`home`、`active`、`authPresent`、`route`、`loginHint`、`usageRef`、`inUse`、`inUseCount`。

POST 请求体为 JSON；先处理无 `provider` 的自定义动作，再对带 `provider` 的动作执行 `assertAllowedExternalAgent(input.provider, store)`，错误统一返回 HTTP 400 与 `{ ok: false, error }`（`error` 截断到 500 字符）。动作：

| `action` | 行为与响应 |
|---|---|
| `test-custom` | 校验并探测尚未保存的自定义 ACP Agent；返回探测结果（`ok: true` 时含 `agentName`、`agentVersion`、`protocolVersion`、`elapsedMs` 等） |
| `add-custom-provider` | 创建自定义提供商与默认 `host` 账号，立即投影；返回 `{ ok: true, provider: <新 ID>, providers }` |
| `update-custom-provider` | 按 `provider` 更新名称、命令、参数、静态环境变量、登录提示、说明与隔离字段，保留账号/启用状态/负载均衡开关；返回 `{ ok: true, provider, providers }` |
| `test` | 对 `input.accountId`、否则 `entry.active`、否则首个账号执行握手；返回探测结果与 `providers`（业务失败仍 HTTP 200） |
| `login-flow-start`（别名 `acp-login-start`） | 取消同一提供商旧任务并启动新登录流程；等待初始状态最多 2500 ms；返回 `{ ok, login, providers }`，重复时附加 `duplicate: true`、`code: 'ACCOUNT_ALREADY_EXISTS'`、`existingAccount`、`error` |
| `login-flow-status`（别名 `acp-login-status`） | 无任务返回 `login.status: 'idle'`；否则返回任务快照、`authenticated: login.status === 'authenticated'` 与 `providers`；重复/失败时 `ok: false` 并附带 `code` / `error` |
| `login-flow-cancel`（别名 `acp-login-cancel`） | 调用任务的 `cancel()`（终止进程并清理临时目录），返回 `{ ok: true, login: { status: 'cancelled' }, providers }` |
| `login-start` / `login-status` | 兼容的直接 CLI 登录动作；`login-start` 优先使用 `spec.loginCli`，否则在已安装托管版时经托管入口运行 `loginArgs`；`login-status` 读取任务输出或 `inspectExternalAccountAuth()`。新界面不再使用这两个动作 |
| `add-account` | 手动添加隔离账号：`id` 匹配 `/^[a-z][a-z0-9-]{0,31}$/` 且不为 `system`；`home` 缺省为 `$DSH_HOME/provider-agent-auth/<provider>/<id>`；绝对路径可指定自定义目录；创建目录并写入账号与 `usageRef` |
| `activate` / `rename` / `set-command` / `sync-host` / `load-balance` / `set-load-balance` | 切换活动账号、重命名（最长 80 字符）、设置自定义命令（空串恢复自动发现）、强制重新接管本机登录、设置 `entry.loadBalance`；保存并投影后返回 `{ ok: true, providers }` |
| `remove-account` | 先执行 `checkAccountInUse({ providerId: spec.id, accountId })`；命中返回 HTTP 409 `{ ok: false, code: 'ACCOUNT_IN_USE', inUse: true, count, error }`；否则 synced 账号设 `dismissedHost` 并移除条目，隔离账号删除 `$DSH_HOME/provider-agent-auth/` 内目录，移除当前账号后 active 调整为列表首项 |
| `remove-provider` / `disable` | 先以 `accountId: ''` 检查该提供商全部活跃租约与在途计数；命中返回 HTTP 409 `ACCOUNT_IN_USE`；否则清理该提供商的隔离目录（`authRoot/<id>` 与账号 home）并删除条目，随后投影；返回 `{ ok: true, providers }` |
| `enable` | 创建或启用内置提供商（初始无账号；若宿主已有官方登录，GET/此处会同步为 `host` 账号），可选更新自定义命令；保存并投影 |
| 其他 | `rename` 等校验失败或未知 `action` 由 mutation 抛出错误并返回 HTTP 400 |

注意状态码分层：`remove-account` 对不存在的账号不执行租约检查，随后由 mutation 的 `assertAllowedExternalAgent` 或账号查找错误返回 HTTP 400/自定义错误；`test` 的业务失败在 HTTP 200 JSON 中给出 `ok: false`；`login-flow-start` 的重复与校验错误也在 HTTP 200 中返回业务 `ok: false`（除非外层 `assertAllowedExternalAgent` 等抛出）。只读 GET 不返回 `secret` 字段。

### HTTP 接口 `/api/provider-accounts-in-use` 与 `/api/provider-agent-clients`

- `index.js` 在 `connection.fetch.register` 注册精确 GET 路由 `/api/provider-accounts-in-use`，查询参数 `provider` 与 `ref`；调用 `checkAccountInUse({ providerId: provider, accountId: ref })`，返回 HTTP 200 `{ ok: true, provider, ref, inUse, count, message }`。`message` 在 `count > 0` 时为 `该账号当前正被活跃会话使用中（<count> 个运行中进程/请求），请先关闭或切换相关会话后再移除。`。客户端在模型提供商账号删除前调用该路由；命中 `inUse: true` 时删除流程返回 `{ kind: 'in-use', message }` 并在 `DeleteAccountDialog` 内提示。该路由只读，不删除账号，也不是模型配置 RPC 的服务端硬拦截；Host 的 LLM 流式监听仍会在每个模型请求期间递增/递减内存 `inFlight` 计数。
- `/api/provider-agent-clients` 的 GET/POST 约定见「Agent 托管客户端」章节；它使用 `FORBIDDEN_CLIENT_PROVIDER_IDS` 拒绝 Claude 别名（HTTP 400 `{ ok: false, code: 'FORBIDDEN_PROVIDER' }`），匿名/未知 ID 返回 HTTP 400 `UNKNOWN_PROVIDER`，`install` 命中本机安装且未带 `takeover: true` 返回 HTTP 409 `SYSTEM_CONFLICT`，同一提供商已有任务返回 HTTP 409 `JOB_IN_PROGRESS`。安装、接管、切换与卸载成功后触发对应 ACP 重投影，但该路由不读写账号目录与凭据。

### 凭据边界与公开身份字段

登录凭据完全由官方 CLI 写入其系统目录或隔离目录；`external-agents.js` 不保存、不记录、不转发 access token、refresh token 或 API Key 明文，也不把这些值返回给调用方。它只做以下读取：

- **登录态存在性**：`inspectExternalAccountAuth(spec, account, env, platform)` 用 `statSync(candidate).size > 0` 检查 `spec.authMarkers`。标记相对 `accountMarkerBase()` 解析：隔离账号使用 `account.home`，规格定义 `markerPrefix` 时取 `<home>/<markerPrefix>`（`devin` 为 `devin`、`amp` 为 `amp`）；synced 账号使用 `defaultAccountDirectory()`（`env` 模式优先读 `COPILOT_HOME` / `CODEBUDDY_CONFIG_DIR` / `KIRO_HOME`，`xdg-data` 模式在 Windows 优先 `APPDATA/<markerPrefix>`，否则 `XDG_DATA_HOME/<markerPrefix>`，其余回退到各规格 `defaultSubdir`）。自定义 Agent 的 `authMarkers` 为空：synced 账号或隔离目录存在即视为就绪。
- **公开身份提取**：对标记/信息 JSON 只取白名单字段并组合 `identityKey` 与 `publicLabel`（见上文）。GitHub Copilot 的 `config.json` 仅读 `last_logged_in_user.login`（缺失时取 `logged_in_users[0].login`）作为公开用户名；CodeBuddy 从 ACP authenticate 的 `_meta['codebuddy.ai/userinfo']` / `userInfo` 或 `.info` JSON 读取 `userId` / `email` / `login` / `username` / 昵称 / 企业名；其他外部 Agent 从通用标记 JSON 的 `user` / `account` 记录读取 `userId` / `email` / `login` 等白名单字段。
- 这些字段只用于展示与重复检测，不含令牌。已移除的 `decodePublicJwtIdentity()`、Codex `id_token` / `OPENAI_API_KEY` 读取与 Gemini CLI `google_accounts.json` 读取不存在于源码中。

### ACP 透明代理、负载均衡与用量归账

`external-acp-proxy.js` 的启动流程先读取 `USAGE_ENV.provider`（由 profile env 提供），调用 `applyExternalLoadBalance({ providerId, env: baseEnv })`：当 `loadBalance === true` 且至少 2 个就绪账号时，`account-balancer.js` 读取 `provider-external-agents.json` 的账号与 `$DSH_HOME/provider-load-balance.json` 的游标，选择下一个就绪账号，返回副本 `env`（叠加选中账号的隔离变量并重写 `USAGE_ENV.ref`）与原始 `args`；否则原样返回。`external-acp-proxy.js` 以 `spawn(command, args, { cwd: process.cwd(), env: selectedEnv, stdio: ['pipe','pipe','pipe'], windowsHide: true, shell: win32 且命令以 .cmd/.bat 结尾 })` 启动 CLI。`io.stdin` 的每一行原样写入子进程 stdin，子进程 stdout 的每一行原样写入 `io.stdout`，stderr 写入 `io.stderr`；`argv[0]` 为空时抛出 `external-acp-proxy: missing official CLI executable`；启动失败写 `external-acp-proxy: official CLI launch failed: <message>` 并设 `process.exitCode = 1`；子进程退出码原样成为代理退出码。代理还通过 `acquireAccountLease()` 为选中账号写入 PID 租约并在退出/SIGTERM 时可重入地释放。

代理持有 `USAGE_ENV.provider`、`USAGE_ENV.ref`、`USAGE_ENV.spool` 时构造 `createAcpUsageTracker({ providerId, ref, write })`：

- `session/prompt` 请求（新 `id`）→ `{ kind: 'attempt', requestId }`。
- `session/update` 通知中 `params.update.sessionUpdate === 'usage_update'` 时缓存最近一次用量：优先 `normalizedTokenUsage(update.usage ?? update)`（输入或输出 Token 大于 0 时采用），否则当 `update.used` 是正整数时记为 `inputTokens: update.used`、其余为 0。
- 对 prompt 请求的响应 → `{ kind: 'outcome', requestId, usage?, failure?, completed }`。`usage` 取 `acpTokenUsage(result) ?? latestUpdateUsage`：`result._meta.usage` 存在时按 `grokTokenUsage()` 解析（校验缓存读写不超过输入、推理不超过输出、可选 `totalTokens === input + output`，并扣除缓存后得到不重叠的输入/输出/缓存/推理计数），否则用 `normalizedTokenUsage(result.usage)`。错误响应映射为 `QUOTA`（消息匹配 `429`、`RESOURCE_EXHAUSTED`、`quota`）或 `PROVIDER_ERROR`。`completed` 仅在无错误且 `stopReason` 为 `end_turn` 或 `max_tokens` 时为 `true`。子进程在响应前退出时对所有未完成 `requestId` 写出失败 outcome。

事件文件写入 `DSH_PROVIDER_HUB_USAGE_SPOOL` 或默认 `$DSH_HOME/storages/provider-accounts/acp-pending/<Date.now()>-<pid>-<6 位序号>.json`（先写 `.tmp` 再改名）。Host 读取用量快照时调用 `drainUsageEvents()` 取出并删除文件，经 `dispatchAcpUsageEvent(event, sink)` 只接受 `event.providerId ∈ ACP_USAGE_PROVIDERS` 且 `ref` 非空的事件，按 `event.ref` 记入 `$DSH_HOME/storages/provider-accounts/usage.json`。

**自定义 Agent 的用量归账边界（0.4.3 已知缺口）**：`listExternalAgentUsageProviders(store, env, platform)` 会为 `enabled === true` 的自定义提供商生成 `usageOnly: true` 的用量行并列出账号 `usageRef`，`external-acp-proxy.js` 也会写出带自定义 providerId 的事件；但 `usage-spool.js` 的 `ACP_USAGE_PROVIDERS` 固定为 `['google-ai-plan', 'grok-build', ...10 家外部 ID]`，`dispatchAcpUsageEvent()` 对自定义 ID 返回 `false`，`drainUsageEvents()` 仍会删除事件文件，因此**自定义 ACP Agent 的提示/Token 目前不会写入本地用量账本**。`index.js` 的 `BALANCE_ADAPTERS` 也只对 `EXTERNAL_AGENT_IDS` 注册；自定义提供商没有余额适配器。若后续发布要宣称自定义 Agent 支持用量统计，需要先修改 `usage-spool.js` 与 `index.js` 并补充回归测试。

### 与自动压缩阈值的边界

`compaction.js` 的 `EXTERNAL_AGENT_PROVIDER_IDS` 固定为 `['google-ai-plan', 'grok-build']`。`agentProviderOverrideEnabled`、`agentProviderOverrides` 与 `externalAgentKeyForProvider()` 只识别这两家；其他 ID 被忽略。`buildExternalAgentProfile()` 不向 10 家外部 Agent 与自定义 ACP Agent 的启动环境写入压缩阈值变量。结论：外部自动压缩百分比覆盖开关仅作用于 Antigravity 与 Grok Build；其余 Agent 提供商保持各自厂商默认压缩策略。

## Agent 托管客户端（`agent-clients.js`）

`dist/agent-clients.js` 是全部 12 家非 Claude Agent 提供商（含 Antigravity / `google-ai-plan`）的官方客户端安装器与来源选择器，随根 `package.json` 的 `files`（`dist/**`）发布。`grok-agent.js` 的 `apply()` 在启动时调用 `cleanupStaleClientStaging({ env: process.env })`，并通过 `ctx.inject(['connection'])` 注册 `GET/POST /api/provider-agent-clients`；`external-agents.js`、`grok-agent.js` 与 `google-agent.js` 的启动解析都读取本模块的托管版状态。

### 范围、常量与平台

- `MANAGED_CLIENT_IDS`（12 家，顺序固定）：`google-ai-plan`、`grok-build`、`github-copilot`、`codebuddy`、`kiro`、`devin`、`qoder`、`auggie`、`amp`、`factory-droid`、`junie`、`muse-code`。
- `EXTERNAL_CLIENT_ONLY_IDS = []`；`CLIENT_PROVIDER_IDS = [...MANAGED_CLIENT_IDS, ...EXTERNAL_CLIENT_ONLY_IDS]`，当前即上述 12 家。
- `FORBIDDEN_CLIENT_PROVIDER_IDS = ['claude', 'claude-acp', 'claude-code', 'anthropic-claude']`；`CLIENT_SOURCE_PREFERENCES = ['auto', 'managed', 'system']`。
- 限额：`MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024`、`DEFAULT_DOWNLOAD_TIMEOUT_MS = 180_000`、`MAX_REDIRECTS = 5`、`DEFAULT_PROBE_TIMEOUT_MS = 2_500`、`SYSTEM_VERSION_CACHE_TTL_MS = 300_000`；归档上限为 `MAX_ARCHIVE_EXTRACTED_BYTES = 1 GiB` 与 `MAX_ARCHIVE_ENTRIES = 20_000`。
- `AGENT_CLIENT_SPECS` 为每个 ID 定义 `id`、`name`、`registryId`、`distribution`（`npm` / `binary`）、`installKind`（当前 12 家全部为 `managed`）、`binNames` 与 `systemCommands`。`google-ai-plan` 的规格为 `{ id: 'google-ai-plan', name: 'Antigravity', registryId: 'antigravity-acp', distribution: 'binary', installKind: 'managed', binNames: ['antigravity', 'agy'], systemCommands: ['agy'] }`。

| 提供商 ID | `registryId` | 分发方式 | `integrityMode`（当前 adapter registry） |
|---|---|---|---|
| `google-ai-plan` | `antigravity-acp` | binary | `sha512`（锁定 `1.6.4`；Windows 单文件 `.exe`，macOS / Linux `tar.gz`） |
| `grok-build` | `grok-build` | npm | `npm` |
| `github-copilot` | `github-copilot-cli` | npm | `npm` |
| `codebuddy` | `codebuddy-code` | npm | `npm` |
| `kiro` | `kiro` | binary | 支持的 6 个平台带 `sha256`；Windows 无记录，`platformSupported: false`，此时 catalog 回退为 `https-only` |
| `devin` | `devin` | binary | `https-only`（上游记录无 `sha256`） |
| `qoder` | `qoder` | npm | `npm` |
| `auggie` | `auggie` | npm | `npm` |
| `amp` | `amp-acp` | binary | `sha256` |
| `factory-droid` | `factory-droid` | npm | `npm` |
| `junie` | `junie` | binary | `https-only`（上游记录无 `sha256`） |
| `muse-code` | `muse-code` | binary | `sha256` |

`loadAdapterRegistry({ registryAgents, candidates })` 的优先级：调用方注入的 `registryAgents` → `@sirnple/dsh-acp-adapter` 包内 `assets/registry/registry.json`（先找 `./node_modules/...`，再找 `../dsh-acp-adapter/...`；测试可传可选 `candidates` 覆盖候选路径）→ 模块内置的 `LOCKED_AGENT_REGISTRY` 快照。适配器缓存的键为 `(path, mtimeMs, size)`，回退缓存键包含候选列表；缓存命中与写入均返回 `structuredClone` 副本，调用方修改返回对象不会污染缓存。`lockEntryFor()` 先按 `registryId`、再按 `id` 在 registry 中查找，找不到时读取内置快照。`platformKeyFor(platform, arch)` 将 `win32` / `darwin` / `linux` 与 `x64` / `arm64` 映射为 `windows-*` / `darwin-*` / `linux-*` 加 `x86_64` / `aarch64`。`resolveClientCatalog({ platform, arch, registryAgents })` 返回每家的 `lockedVersion`、`registrySource`（`adapter` / `injected` / `bundled`）、`platformSupported`、`unsupportedReason`、`integrityMode`、`archiveKind` 及 `npm` / `binary` 分发描述；二进制条目的 `integrityMode` 按 `sha512` → `sha256` → `https-only` 的优先级取值，`binary` 对象包含 `archiveUrl`、`archiveKind`、`sha256`、`sha512`、`cmd`、`args` 与 `env`。

**Antigravity 的官方 `agy` 1.6.4 registry 同步**：`dsh-acp-adapter` 的 `assets/registry/registry.json` 与 `assets/registry/executables.json` 中 `antigravity-acp` 已由旧的内部服务器条目同步为官方 `agy` CLI `1.6.4`。`registry.json` 的 `antigravity-acp.version` 为 `'1.6.4'`，`distribution.binary` 含 6 个平台记录：`darwin-aarch64`、`darwin-x86_64`、`linux-x86_64`、`linux-aarch64`、`windows-x86_64`、`windows-aarch64`；归档 URL 位于 `https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/...`，每条带 128 个十六进制字符的 `sha512`。Windows 记录为单文件 `.exe`（`cmd: './agy.exe'`、`args: ['acp']`，x64 归档 `cli_windows_x64.exe`，arm64 归档 `cli_windows_arm64.exe`）；macOS / Linux 记录为 `tar.gz`（`cmd: './antigravity'`、`args: ['acp']`）。`executables.json` 的 `entries['antigravity-acp']` 为 `{ version: '1.6.4', kind: 'binary', manualReason: 'host-platform-required', command: '', args: ['acp'], env: {} }`。内置 `LOCKED_AGENT_REGISTRY` 的 `antigravity-acp` 同为 `1.6.4` 与相同归档、`sha512`。

本机 2026-12-27 实测（adapter registry）：`win32` / `x64` 下仅 `kiro` 的 `platformSupported` 为 `false`，其余全部为 `true`；`kiro` 的 `unsupportedReason` 为「当前平台 windows-x86_64 没有 Kiro CLI 的官方分发包（注册表仅提供 darwin-aarch64 / darwin-x86_64 / linux-aarch64 / linux-x86_64 / linux-aarch64-musl / linux-x86_64-musl），无法安装；请改用系统安装或其他支持该平台的 Agent。」`google-ai-plan` 锁定 `1.6.4`、`integrityMode: 'sha512'`、`archiveKind: 'single'`、`cmd: './agy.exe'`；`darwin` / `arm64` 与 `linux` / `x64` 下 `google-ai-plan` 为 `archiveKind: 'tar.gz'`、`cmd: './antigravity'`、`integrityMode: 'sha512'`；`devin`、`junie` 解析为 `https-only`，`amp`、`muse-code` 为 `sha256`。锁定版本由 `GET /api/provider-agent-clients` 的 `lockedVersion` 返回，随 `dsh-acp-adapter` 的 registry 更新。

### 目录布局与状态

```text
<DSH_HOME>/provider-agent-clients/
  state.json                    { "version": 1, "providers": { "<id>": { sourcePreference, pendingCleanup, pendingCleanupSlots } } }
  <providerId>/
    active.json                 活动槽位清单，先写临时文件再 rename
    versions/<slotId>/          解压或安装完成的版本目录
    staging-<jobId>/            任务进行中的临时目录，失败或取消后清理
```

- `clientsRoot(env)` 为 `join(env.DSH_HOME || join(homedir(), '.dsh'), 'provider-agent-clients')`；`clientDir(providerId, env)`、`clientStatePath(env)` 基于它派生。`loadClientState()` / `saveClientState()` 读写 `state.json`，`atomicWriteJson()` 使用 `<file>.<pid>.<uuid8>.tmp` 加 `renameSync`。
- `resolveManagedClientLaunch(providerId, options)` 只读 `active.json`，不抛异常。它校验 `active.providerId === id`、`slotId` 匹配 `/^[A-Za-z0-9._-]+$/`、槽位路径位于 `versions/` 内，并用 `verifySlotExecutable()` 对可执行文件做 `realpathSync` 后确认其仍位于槽位目录内；任一校验失败返回 `{ installed: false, corrupt: true, ... }`。成功时返回 `installed`、`version`、`lockedVersion`、`slotId`、`slotDir`、`launchMode`、`command`、`argsPrefix`、`binPath`、`directCommand`、`shimPath`、`distribution`、`integrityMode`、`integrityVerified`、`sha256`、`sha512`、`args`、`env`、`installedAt`、`npmPackage`、`requestedTarget`；Antigravity 托管版为 binary / native，`args` 为 `['acp']`。
- `launchMode: 'node'` 时 `command` 为当前 `process.execPath`、`argsPrefix` 为 `[entryAbs]`（由当前 Node 运行包内 JS 入口，不经过 `.cmd`）；`launchMode: 'native'` 时 `command` 为槽位内原生可执行文件绝对路径、`argsPrefix` 为 `[]`。`directCommand` 在 node 模式下优先返回包内 `bin` shim（存在时），否则返回入口文件，供 Grok 启动路径使用。
- `active.json` 写入 `{ version: 1, providerId, ...active }`：包含 `slotId`、`registryId`、`distribution`、`launchMode`、`command`（相对槽位路径；Antigravity Windows 为 `agy.exe`，macOS / Linux 为 `antigravity`）、`shim`、`binName`、`argsPrefix`、`args`、`env`、`version`、`adapterRegistryVersion`、`npmPackage` 或 `archiveUrl` / `archiveKind`、`integrityMode`、`integrityVerified`、`sha256`、`sha512`、`requestedTarget`、`installedAt`。
- **默认静默接管（状态派生）**：状态对象新增 `systemAdopted: Boolean(systemInstalled && !managedInstalled && effectiveSource === 'system')`。当本机已安装 CLI、未安装托管版且来源偏好为 `auto`（或 `system`）时，`effectiveSource` 为 `'system'` 且 `systemAdopted: true`；`conflict` 仍按既有规则返回 `'system-installed'` 作为裸 `install` 的保护信号。静默接管不复制、移动或改写本机 CLI，只让界面把来源徽标显示为「已接管本机安装 vX.Y.Z」并使用本机路径；写入托管目录只发生在 `takeover` / `install` / `upgrade` 任务中。
- **边界**：模块文件头声明它不读取或写入凭据、不触碰 `$DSH_HOME/provider-agent-auth/`、不修改系统 CLI 或 `PATH`；写入仅发生在 `provider-agent-clients/` 之下。账号隔离目录仍由 `external-agents.js` / `grok-agent.js` / `google-agent.js` 管理，托管客户端的安装、升级、卸载不删除账号目录。

### 安装、校验与任务执行

- **npm 包（6 家）**：`resolveNpmInvocation()` 优先用当前 Node 执行同安装目录或 `PATH` 中的 `npm-cli.js`（`shell: false`），Windows 找不到 JS 入口时才退回 `npm.cmd`（`shell: true`）。`defaultNpmRunner` 在 `staging-<jobId>` 中执行 `npm install --prefix <stageDir> --no-audit --no-fund --loglevel=error <packageName>@<lockedVersion>`；目标为 `latest` 时规格改为 `<packageName>@latest`。`providerId === 'grok-build'` 时设置 `GROK_HOME=<stageDir>/.grok-install-home`，使上游 postinstall 写入 staging 而不触碰 `~/.grok`。`inspectNpmInstall()` 读取 `node_modules/<package>/package.json` 的 `version` 与 `bin`，确认入口文件真实路径位于 staging 内；Windows 目标优先使用 `.bin/<bin>.exe` 等原生文件，其他情况识别 JS 入口（`launchMode: 'node'`）。active 清单记录 `integrityMode: 'npm-registry'`、`integrityVerified: true`、`sha256: ''`、`sha512: ''`。已安装版本与锁定版本不同时界面显示「更新到锁定版」；npm 包另有「升级到最新版」。
- **官方 HTTPS 二进制（6 家）**：`buildCatalogEntry()` 从 registry 的 `distribution.binary[platformKey]` 读取 `archive`、`cmd`、`args`、`env` 与可选 `sha256` / `sha512`。`detectArchiveKind(url)` 根据路径后缀识别 `zip`、`tar.gz` / `tgz` 或单文件 `single`。Antigravity 在 Windows 为单文件 `.exe`（`single`，`cmd: './agy.exe'`），在 macOS / Linux 为 `tar.gz`（`cmd: './antigravity'`）。`downloadOfficialFile()` 手动处理重定向，`validateDownloadUrl()` 只接受 `https:`、拒绝 URL 内嵌凭据、主机必须属于 `allowedDownloadHosts(archiveUrl)`（注册表归档主机，含 Google 官方归档主机 `storage.googleapis.com`；加上 `github.com` / `www.github.com` 的 `release-assets.githubusercontent.com`、`objects.githubusercontent.com`、`github-releases.githubusercontent.com`）。它强制单文件上限 512 MiB（超出为 HTTP 413 `DOWNLOAD_TOO_LARGE`）、超时 180000 ms（`DOWNLOAD_TIMEOUT`）、最多 5 次重定向（`TOO_MANY_REDIRECTS`）、非 2xx 为 `DOWNLOAD_HTTP_ERROR`；取消或中止返回 499 `CANCELLED`。下载流边写盘边用 `createHash('sha256')` 与 `createHash('sha512')` 计算两种摘要。
- **哈希规则**：下载完成后优先校验 `binary.sha512`：非空时必须与 `download.sha512` 一致，否则抛 HTTP 400 的 `AgentClientError`（`code: 'SHA512_MISMATCH'`）并清理 staging，任务快照为 `status: 'failed'`、`errorCode: 'SHA512_MISMATCH'`；通过后若同时给出 `binary.sha256` 还需匹配，否则抛 `SHA256_MISMATCH`。未提供 `sha512` 但提供 `sha256` 时按 `SHA256_MISMATCH` 校验。两种情况分别记录 `integrityMode: 'sha512'` / `'sha256'`、`integrityVerified: true`。两种哈希都为空时按 `https-only` 继续（仍执行 HTTPS、主机白名单与大小限制），记录 `integrityMode: 'https-only'`、`integrityVerified: false`。无论哪种模式，`download.sha256` 与 `download.sha512` 都会写入 `active.json`、`job.result.sha256` / `job.result.sha512` 与日志；状态接口的 `managed.sha512` 返回清单中的值。当前 registry 中 `google-ai-plan` 为 `sha512`；`amp`、`kiro`（支持平台）、`muse-code` 有 `sha256`；`devin`、`junie` 为 `https-only`。
- **归档与路径安全**：`extractArchiveSafely()` 先用 `parseZipArchiveEntries()` 或 `parseTarGzArchiveEntries()` 在内存中解析并校验全部条目，再写出文件。`normalizeArchiveEntryName()` 拒绝 NUL 字节、以 `/` 开头的绝对路径、`[A-Za-z]:` 驱动器前缀、`..` 路径段与冒号（含 Windows ADS），并抛出 HTTP 400 `UNSAFE_ARCHIVE_ENTRY`；`resolveWithin()` 再次确认解析后的目标路径位于 staging 内。tar.gz 的目录与普通文件计入同一 `MAX_ARCHIVE_ENTRIES`（20,000）上限，PAX/GNU 扩展头累计上限为 `MAX_ARCHIVE_ENTRIES * 2`（40,000）；流式路径在 tar 结束零块后继续排空 gunzip 到自然 EOF 以校验 gzip CRC32/ISIZE，截断 gzip 尾与非零短 tar 头均以 HTTP 400 `INVALID_ARCHIVE` 拒绝，异步两阶段提取在阶段 1 完成这些校验后才创建 `destinationDir`。单文件二进制由 `installSingleBinaryFile()` 校验 `cmd` 只能是槽位内文件名。解压后 `verifySlotExecutable()` 对入口做真实路径校验。
- **激活与清理**：任务在 `versions/<slotId>` 之外完成 staging 后，使用 `renameSync(stageDir, versions/<slotId>)` 进入版本槽位，再 `verifySlotExecutable(slotDir, active)` 并原子写 `active.json`。随后 `cleanupVersionSlots(providerDir, slotId)` 删除其他版本槽位；删除失败（例如 Windows 上文件被进程占用返回 `EBUSY`）的槽位名留在 `pendingCleanupSlots`，状态写入 `pendingCleanup: true`。`install` / `takeover` 成功后来源偏好写为 `managed`，`upgrade` 保留原有来源偏好。`retryPendingCleanup()` 在 `refresh` 动作或 `GET ?refresh=1` 时重试；`cleanupStaleClientStaging()` 删除不属于运行中任务的 `staging-*` 目录，在 `apply()` 启动、每次 `listAgentClientsStatus()` 与 `refresh` 时执行。`slotId` 形如 `<distribution>-<safeVersion>-<timestamp base36>-<uuid6>`。
- **任务生命周期**：`performClientJob()` 的 `phase` 初始为 `prepare`；npm 任务依次为 `install` → `verify-install` → `activate` → `cleanup` → `done`；二进制任务依次为 `download` → `verify` → `extract` → `verify-install` → `activate` → `cleanup` → `done`。`status` 为 `running` / `succeeded` / `failed` / `cancelled`。任务快照含 `id`、`providerId`、`action`、`mode`、`target`、`status`、`phase`、`startedAt`、`updatedAt`、`finishedAt`、`bytesDownloaded`、`totalBytes`、`percent`、`error`、`errorCode`、`result`、`cancelRequested` 与 `logs`（每行最多 300 字符，保留最近 20 行）；成功时 `result` 含 `providerId`、`version`、`slotId`、`launchMode`、`integrityMode`、`integrityVerified`、`sha256`、`sha512`、`requestedTarget`、`sourcePreference`、`pendingCleanup` 与 `pendingCleanupSlots`。`startClientJob()` 以 `providerId` 为键在内存 `jobs` Map 中登记任务；同一提供商已有运行中任务时，`install` / `takeover` / `upgrade` / `uninstall` / `use-system` / `use-managed` 返回 HTTP 409 `JOB_IN_PROGRESS`（附 `job`）。`cancelClientJob()` 设置 `cancelRequested`、调用 `AbortController.abort()`、终止子进程树（Windows `taskkill /PID <pid> /T /F`，其他平台 `SIGTERM` 后最多等待 1200 ms）并最多等待任务 5000 ms，任务记 `cancelled`、`errorCode: 'CANCELLED'`，`finally` 清掉 staging。`refresh` 与 `cancel` 在任务运行期间仍可调用。已成功任务与立即变更动作触发 `onMutated`；失败或取消的任务不触发重投影。

### 启动解析集成

- **托管启动描述**：`resolveManagedClientLaunch()` 的输出被 `resolveExternalAgentLaunch()`（`external-agents.js`）、`resolveGrokLaunch()` / `grokSpawnSpec()`（`grok-agent.js`）与 `resolveAgy()`（`google-agent.js`）消费。`getClientSourcePreference(providerId, { env })` 读取 `state.json` 的 `sourcePreference`，非法值归一化为 `auto`。
- **外部 Agent**：`resolveExternalAgentLaunch()` 顺序为「自定义命令 → 系统/托管（按偏好）→ `npx` 回退 → `missing`」。偏好为 `system` 时先系统后托管；`auto` / `managed` 时先托管后系统。系统候选来自 `spec.executables` 的 `PATH` 与标准目录查找，返回 `source: 'binary'`；托管版存在时返回 `{ command, args: [...(managed.argsPrefix ?? []), ...spec.acpArgs], source: 'managed', cliPresent: true, managedVersion, managedSlotId, launchMode }`。`snapshotExternalAgents()` 的 `launchSource` 因此可为 `custom`、`managed`、`binary`、`npx` 或 `missing`；profile 仍由 `buildExternalAgentProfile()` 包装为 `process.execPath external-acp-proxy.js <launch.command> ...<launch.args>`。未安装任何托管版时结果与旧实现一致。
- **Grok Build**：`resolveGrokLaunch(configured, env)` 先检查显式 `configured` 命令与 `GROK_BUILD_AGENT_COMMAND`；否则用 `GROK_HOME`（默认 `~/.grok`）下的 `bin/grok[.exe]` 作为系统候选与 `resolveManagedClientLaunch('grok-build')` 比较。偏好 `system` 时顺序为系统 → 托管 → 平台命令名回退；`auto` / `managed` 时为托管 → 系统 → 回退。函数返回 `{ command, managed }`，`managed` 仅在托管版被选中时存在。`normalizeConfig()` 在加载时调用它并把结果写入 `settings.command` / `settings.managedLaunch`；`grokSpawnSpec()` 对 `launchMode: 'node'` 的托管版返回 `{ command: launch.command, args: [...launch.argsPrefix, ...argv], shell: false }`。`applyManagedGrokNodeAccounts()` 经 `buildManagedGrokNodeUpstreamConfig()` 投影 ACP profile：`name: 'Grok Build · <label>（当前）'`（非活动账号无后缀）、`catalogId: 'grok-build'`、`runtime: 'grok'`、`command: process.execPath`、`args: [grok-acp-proxy.js, launch.command, ...launch.argsPrefix, '--allow', GROK_DSH_ALLOW_RULE, 'agent', '--no-leader', 'stdio']`，并保留 `GROK_HOME`、`GROK_SUBAGENTS=0` 与压缩环境标记。
- **Antigravity（`resolveAgy()` 统一解析本机与托管可执行文件）**：
  - `resolveAgy(configured = '', env = process.env)` 先取 `explicit = configured.trim()` 与 `managed = resolveManagedClientLaunch('google-ai-plan', { env })`。未安装托管版时保持历史顺序：`[configured, ...systemCandidates].find(existsSync) || 'agy'`；`systemCandidates` 在 Windows 为 `%LOCALAPPDATA%\agy\bin\agy.exe`、`~/.local/bin/agy.exe`，其他平台为 `~/.local/bin/agy`；不存在的显式路径会被跳过。
  - 已安装托管版时，`explicit` 非空即返回 trim 后的显式值（优先于托管版，不检查该路径是否存在）；否则 `preference === 'system'` 时依次取 `systemPath` → `findExecutableOnHost(['agy'], env, platform)` → `managedPath` → `'agy'`，`auto` / `managed` 时依次取 `managedPath` → `systemPath` → `'agy'`。`managedPath` 为 `managed.command || managed.directCommand`；Antigravity 托管版是原生二进制，即槽位内的绝对路径 `agy.exe`（Windows）或 `antigravity`（macOS / Linux）。
  - 同一可执行文件的调用点：`GoogleAiPlanProvider.start()` 每次执行都 `resolveAgy(settings.command)`；`/api/provider-google-accounts` 在每个请求开始解析 `const command = resolveAgy(settings.command)`，并把它传给 `listGoogleAccounts(command)`（`agy login --status`）、`queryGoogleUsage(command, ref)`（`agy usage --json`）、`login-start` 的 `<command> login --no-browser`、`login-submit` 的 `status(command, ...)` 与 `projectGoogleAcp(ctx, command)`；`refreshGoogleSystemIdentity(command = resolveAgy())` 与 `queryGoogleUsage(command = resolveAgy(), ref)` 的默认参数也走同一解析。
  - `projectGoogleAcp(ctx, command = resolveAgy(), compaction)` 写入 ACP profile：`catalogId: 'antigravity-acp'`、`runtime: 'antigravity'`、`name: 'Antigravity · <label>'`、`command: process.execPath`、`args: [AGY_ACP_PROXY, command, 'acp', '--disable-telemetry', '--include-default-customizations=false', ...(account ? ['--gemini-dir', ..., '--app-data-dir', 'antigravity-cli'] : [])]`，`env` 含 `AGY_CLI_DISABLE_AUTO_UPDATE: 'true'`、压缩阈值标记、用量 spool/ref 与 `DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS: '1'`。因此隔离账号登录（`agy login --no-browser`）、状态（`agy login --status`）、配额（`agy usage --json`）与 ACP（`agy acp`）使用同一可执行文件。
  - 热切换：安装、`takeover`、`use-system`、`use-managed`、卸载后下一次 provider 启动或 HTTP 请求重新执行 `resolveAgy()`，无需重启 DSH；显式配置的 `command` 始终优先。
- **Antigravity 客户端面板的渲染位置与刷新**：`client.js` 的 `GoogleAiPlanCard` 在「Antigravity 账号」弹窗 `body` 顶部渲染 `AgentClientPanel({ providerId: 'google-ai-plan', onChanged: () => refresh(true) })`（`compact: false`）；`AddProviderDialog` 在 `preset.id === 'google-ai-plan'` 时渲染 `AgentClientPanel({ providerId: 'google-ai-plan', compact: true })`。面板在安装、切换或卸载完成后广播 `AGENT_CLIENTS_CHANGED_EVENT` 并调用 `onChanged`，账号卡片重新请求 `/api/provider-google-accounts` 刷新账号状态；Host 端 `reprojectAfterClientChange` 执行 `projectGoogleAcp(editorCtx ?? ctx, resolveAgy())`。`registerGoogleAgent` 注册的 provider 与 `/api/provider-google-accounts` 路由在每次调用时重新执行 `resolveAgy(settings.command)`，无需重启即可热切换。
- **默认静默接管的界面与 API 契约**：
  - 状态：`systemAdopted` 在 `systemInstalled && !managedInstalled && effectiveSource === 'system'` 时为 `true`；`conflict` 仍为 `'system-installed'`。默认 `auto` 偏好下，本机已安装 CLI 且未安装托管版时 `effectiveSource` 为 `'system'`，界面因此默认使用本机安装而不提示冲突警告。
  - `client.js` 的 `AgentClientPanel`：当 `managedInstalled !== true && systemInstalled === true` 且没有显式自定义命令时，来源徽标显示 `已接管本机安装 v<systemVersion>`，下方渲染中性信息条（类 `pah-clientAdopted`、`data-client-adopted="system"`、`role="status"`），展示「已接管本机安装：」+ 本机路径 + 版本与说明「已默认使用本机安装；如需版本隔离，可改为安装到 ~/.dsh/provider-agent-clients/，不影响本机 CLI 与账号。」，并提供次级按钮 `改用独立托管版（v<lockedVersion>）`（`data-client-action="takeover"`）。点击该按钮直接发送 `POST { action: 'takeover', provider }`，不发送裸 `install`；默认静默接管状态下界面不显示安装按钮。托管版已安装且偏好 `system` 时徽标为 `本机安装 v...`。
  - 后端裸 `install`：`handleAgentClientAction()` 在 `conflict === 'system-installed'` 且 `takeover !== true` 时仍返回 HTTP 409 `SYSTEM_CONFLICT`（`{ ok: false, code: 'SYSTEM_CONFLICT', error: '检测到系统已安装该客户端，请确认接管或继续使用系统安装。', provider, systemPath, systemVersion }`），不写托管目录、不启动任务也不触发 `onMutated`；`takeover` 才启动隔离安装任务。仅当某次 `install` 调用收到该 409 时，`runAction` 才把 `installConflict` 置位并在面板内渲染确认改用独立托管版的提示块（`data-client-confirm-takeover="true"`，含本机路径、版本、确认文案与 `takeover` 按钮）；正常界面中默认静默接管状态不显示裸安装按钮。
- **状态变更后的重投影**：`/api/provider-agent-clients` 把 `onMutated` 设为 `reprojectAfterClientChange(event)`。任务成功、已安装托管版时 `takeover`、`use-system`、`use-managed`、`uninstall` 都会触发回调；`refresh`、失败与取消的任务不触发。回调分支：
  - `event.providerId === 'grok-build'`：先 `refreshGrokSelection()`，读取 store 后如已有账号再 `projectGrokAccounts(editorCtx ?? ctx, settings, store)`（`applyManagedGrokNodeAccounts` 或 `buildUpstreamConfig`）。
  - `event.providerId === 'google-ai-plan'`：`await projectGoogleAcp(editorCtx ?? ctx, resolveAgy())`，把 ACP profile 的 `args[1]` 重写为新解析出的本机或托管可执行文件；`GoogleAiPlanCard` 同时监听 `AGENT_CLIENTS_CHANGED_EVENT` 刷新账号状态。
  - 其他 10 家：`await projectExternalAgentsAcp(editorCtx ?? ctx, loadExternalAgentStore(), process.env)`。回调内异常只记录 `provider-agents: failed to reproject after client change: ...` 告警，不改变已完成动作的返回。

### HTTP 接口 `/api/provider-agent-clients`

`grok-agent.js` 的 `ctx.inject(['connection'])` 中通过 `child.connection.fetch.register` 注册精确路径 `/api/provider-agent-clients`，方法 `GET` 与 `POST`，`requestBody: 'buffered'`，响应 `content-type: application/json; charset=utf-8`。

`GET`（可选 `?refresh=1`）调用 `listAgentClientsStatus({ refresh })`，返回 `{ ok: true, version: 1, clientsRoot, platformKey, platform, arch, registrySource, registryPath, providers, jobs }`；每次 GET 都执行 `cleanupStaleClientStaging()`，`refresh=1` 另清空系统版本缓存、调用 `retryPendingCleanup()` 并强制 `probeExecutableVersion()` 重新执行 `<file> --version`（默认 2500 ms 超时，结果缓存 300000 ms）。`providers` 固定 12 行（顺序同 `CLIENT_PROVIDER_IDS`，`google-ai-plan` 排首位），每行字段：`id`、`name`、`installKind`、`registryId`、`distribution`、`lockedVersion`、`platformKey`、`platformSupported`、`unsupportedReason`、`registrySource`、`integrityMode`、`managedInstalled`、`managedVersion`、`managed`（`version`、`slotId`、`installedAt`、`requestedTarget`、`distribution`、`launchMode`、`integrityMode`、`integrityVerified`、`sha256`、`sha512`、`npmPackage`）、`systemInstalled`、`systemPath`、`systemVersion`、`sourcePreference`、`conflict`（检测到系统安装但无托管版时为 `'system-installed'`，否则 `''`）、`effectiveSource`（`managed` / `system` / `npx` / `missing`）、`systemAdopted`（`systemInstalled && !managedInstalled && effectiveSource === 'system'`）、`pendingCleanup`、`pendingCleanupSlots`、`job`（运行中或最近一次任务快照）。`google-ai-plan` 的 `installKind` 为 `managed`、`distribution` 为 `binary`、`registryId` 为 `antigravity-acp`、`lockedVersion` 为 `1.6.4`、`integrityMode` 为 `sha512`；6 个注册表平台上的 `platformSupported` 为 `true`，Windows 单文件与 macOS / Linux `tar.gz` 均可安装并列入托管状态。

`POST` 解析 JSON；无效 JSON 返回 HTTP 400 `{ ok: false, code: 'INVALID_JSON', error: '请求 JSON 无效' }`。有效请求交给 `handleAgentClientAction(input, { onMutated })`，它总是返回 `{ status, body }`；未预期异常返回 HTTP 500 `{ ok: false, code: 'INTERNAL_ERROR', error }`（错误文本截断到 600 字符）。JSON 字段为 `action`、`provider`（也接受 `id`）与动作参数：

| `action` | 输入与行为 | 成功响应 |
|---|---|---|
| `refresh` | 可选 `provider`（传入时先校验已注册）；清空系统版本缓存、重试待清理、清理 staging 后返回最新状态 | HTTP 200 `{ ok: true, ...status }` |
| `cancel` | 需要已知 `provider`；中止该提供商运行中的任务并返回任务快照与状态 | HTTP 200 `{ ok: true, job, providers, jobs }` |
| `install` | `provider` 必须为 12 家可托管之一；已有托管版 → HTTP 409 `ALREADY_INSTALLED`；`conflict === 'system-installed'` 且 `takeover !== true` → HTTP 409 `SYSTEM_CONFLICT`（details 含 `provider`、`systemPath`、`systemVersion`；这是裸安装的防误覆盖保护，界面默认静默接管时不调用该动作）；平台不支持 → HTTP 400 `PLATFORM_UNSUPPORTED`；否则启动目标为 `locked` 的任务 | HTTP 202 `{ ok: true, accepted: true, job }` |
| `takeover` | 等价于 `install` 且允许接管系统冲突；若托管版已存在则把来源偏好设为 `managed`、触发重投影并立即返回 | HTTP 200 `{ ok: true, alreadyInstalled: true, job: null, providers, jobs }`，否则 HTTP 202 `{ ok: true, accepted: true, job }` |
| `upgrade` | 未安装托管版 → HTTP 409 `NOT_INSTALLED`；`target` 默认 `locked`，仅接受 `locked` / `latest`，其他值 → HTTP 400 `INVALID_TARGET`；二进制传 `latest` → HTTP 400 `TARGET_UNSUPPORTED`；`target: 'locked'` 且当前版本等于锁定版 → HTTP 200 `{ ok: true, upToDate: true, job: null, providers, jobs }`；否则启动任务（npm `latest` 安装 `<pkg>@latest`） | HTTP 202 `{ ok: true, accepted: true, job }` |
| `uninstall` | 清除 `active.json`、删除版本槽位与空闲 staging 目录，来源偏好设为 `auto`，记录无法删除的槽位为 `pendingCleanupSlots`，触发重投影 | HTTP 200 `{ ok: true, pendingCleanup, pendingCleanupSlots, job: null, providers, jobs }` |
| `use-system` | 可选 `uninstallManaged: true`（先卸载托管版并把偏好设为 `system`）；否则只把来源偏好设为 `system`；触发重投影 | HTTP 200 `{ ok: true, pendingCleanup, pendingCleanupSlots, job: null, providers, jobs }` |
| `use-managed` | 未安装托管版 → HTTP 409 `NOT_INSTALLED`；把来源偏好设为 `managed` 并触发重投影 | HTTP 200 `{ ok: true, job: null, providers, jobs }` |

错误响应统一为 `{ ok: false, code, error, ...details }`。`assertKnownClient()` 对 Claude 4 个 ID 抛 HTTP 400 `FORBIDDEN_PROVIDER`（消息 `Agent Provider "<id>" is permanently unsupported in Provider Hub`），对其他未知 ID 抛 HTTP 400 `UNKNOWN_PROVIDER`（消息 `未知 Agent 客户端：<id>`）；12 家全部为 `installKind: 'managed'`，Antigravity 与其他提供商一样接受 `install` / `takeover` / `upgrade` / `uninstall` / `use-system` / `use-managed`。未识别动作返回 HTTP 400 `UNKNOWN_ACTION`。`uninstallManagedClient()` 清 `active.json` 失败时抛 HTTP 500 `UNINSTALL_FAILED`；运行中任务冲突为 HTTP 409 `JOB_IN_PROGRESS`；`refresh` 前校验失败可能返回 `FORBIDDEN_PROVIDER` / `UNKNOWN_PROVIDER`。下载哈希不一致使任务进入 `failed`，其 `job.errorCode` 为 `SHA512_MISMATCH` 或 `SHA256_MISMATCH`，已启动任务的 POST 仍先返回 HTTP 202 `{ ok: true, accepted: true, job }`。

## Renaming the package

The settings namespace is the **Loader entry id** (`provider-accounts` in `cordis.patch.yml`), not
the package name, so package renames do not touch stored configuration. Two places do hold the
package name and both must move together, or the Host half stops resolving and the page reads an
empty provider list:

1. `<profile>/package.json` — the `link:` dependency and the `dsh.profile.bundles` entry.
2. `<profile>/cordis.patch.yml` — the row that carries the stored `providers`/`accounts` config,
   whose `name:` must match `package.json#name`.

Keep the row `id` unchanged; changing it orphans every saved provider.

## Where things live

| Thing | Location |
|---|---|
| Provider / account list | settings namespace `provider-accounts` → a row in `profiles/<name>/cordis.patch.yml` |
| Provider routes | the existing `llm-pi-ai` entry → `providers.<route>` |
| API keys | `~/.dsh/.credentials.yaml`, under each account's `ref` name |
| Usage ledger | `~/.dsh/storages/provider-accounts/usage.json` |
| External / Custom Agent Provider store | `$DSH_HOME/provider-external-agents.json`（`DSH_HOME` 未设置时为 `~/.dsh`）：内置 10 家与 `custom: true` 自定义 ACP 条目；保存启用状态、名称、说明、自定义命令/ACP 参数、静态环境变量、登录提示、隔离模式、活动账号、账号标签、公开 `identityKey`、隔离目录路径、`usageRef`、`loadBalance` 与 `managedRouteKeys`，不含令牌 |
| External / Custom Agent isolated accounts | 默认 `$DSH_HOME/provider-agent-auth/<providerId>/<accountId>`；隔离账号来自 `login-flow-*` 成功提交或 `add-account`；`host` / synced 账号使用宿主环境；`disable` / `remove-provider` / `remove-account` 只删除位于 `$DSH_HOME/provider-agent-auth/` 下的插件自建目录，移除 synced 账号仅设置 `dismissedHost` |
| Load-balance cursor store | `$DSH_HOME/provider-load-balance.json`：`{ version: 1, cursors: { <providerId>: <nextIndex> }, updatedAt }`；跨进程文件锁 `<file>.lock` 与临时文件原子重命名；ChatGPT 的会话到账号绑定只在 Host 内存（LRU 上限 4096），不写入该文件 |
| Active account leases | `$DSH_HOME/provider-active-leases/<provider>--<account>--<pid>-<random>.json`：`{ providerId, accountId, pid, startedAt }`；由三类 ACP 代理进程在启动时写入并在退出时删除，扫描时清理失效 PID 与损坏文件；Host 在途请求计数只在内存中 |
| Managed Agent client versions | 全部 12 家（含 `google-ai-plan`）：`$DSH_HOME/provider-agent-clients/<providerId>/versions/<slotId>/`；活动槽位记录在 `<providerDir>/active.json`（含 `sha256` / `sha512` 与 Antigravity 的 `agy.exe` / `antigravity` 入口），来源偏好与待清理槽位在 `$DSH_HOME/provider-agent-clients/state.json`；与 `provider-agent-auth/` 账号目录分离 |
| ACP usage spool | `$DSH_HOME/storages/provider-accounts/acp-pending/*.json`（`DSH_PROVIDER_HUB_USAGE_SPOOL` 可覆盖）；Host 读取用量快照时 `drainUsageEvents()` 取出并删除，再写入 `usage.json` |

```yaml
- id: provider-accounts
  name: dsh-provider-hub
  config:
    providers:
      - id: opencode-go          # pi-ai route id; also the route written to llm-pi-ai
        name: OpenCode Go
        catalog: true            # installed catalog provider: only apiKeyEnv is written
        balanceKind: opencode-zen # '' or a known probe; inferred from the route id when omitted
        accounts:
          - { id: opencode-go-a1, label: 主账号, ref: OPENCODE_GO_API_KEY }
          - { id: opencode-go-a2, label: 工作账号, ref: OPENCODE_GO_2_API_KEY }
    failover:
      enabled: true
      codes: [QUOTA, AUTH, INVALID_CREDENTIAL, MISSING_CREDENTIAL]
      maxHops: 2
```

`catalog: false` entries also carry `api`, `baseURL` and `models`, and their route is created with
those fields. Everything above is editable from the pages; the YAML is what they write.

The installed DSH app bundles a static pi-ai catalog, so its model display names can lag the
provider's live listing. For `opencode-go`, the Host writes DSH's official `modelOverrides` entry for
`deepseek-v4.1-flash`: the bundled `DeepSeek V4.1 Flash 1017` label becomes the provider's current
`DeepSeek V4.1 Flash 1214`. Existing routes are repaired once at startup without changing their
credential, account, protocol or other model metadata; a different name already chosen in
`modelOverrides` is left intact. The override corrects the display name of a model already shipped
by the installed catalog. Adding model IDs that the installed catalog does not contain still
requires an updated app catalog or a custom route.

## How a request picks an account

1. **`llm-pi-ai` API-key routes.** The page writes `providers.<route>.apiKeyEnv = <account ref>` in the `llm-pi-ai` namespace. pi-ai resolves that reference through the credential seam once per stream operation, so no key enters configuration. These routes do not read `loadBalance`; they always use the current active account. On a fatal account failure before any content chunk, `failoverStream()` calls `switchPiAiAccount()` (`src/host/lib/routing/failover.ts`), which rewrites the same field to the next untried account through `configEditor` and retries (bounded by `failover.maxHops`, default 2). The inner accounting listener records each attempt against the reference that attempt resolved.
2. **ChatGPT subscription.** `balancedOAuthRef(config, CHATGPT_PROVIDER, CHATGPT_REF, sessionId, { selectBalancedAccount })` in `src/host/lib/routing/config.ts` returns the active account unless `loadBalance === true`, a session id is present, and at least two accounts exist. Otherwise `selectBalancedAccount()` from `account-balancer.js` keeps a per-DSH-session binding in an in-memory LRU capped at 4096 sessions and advances the persistent per-provider round-robin cursor for a new session; the cursor file is shared through a cross-process lock. Automatic failover is handled by `failoverStream()` in `src/host/lib/routing/failover.ts`: it never edits `llm-pi-ai`. `selectNextChatGptAccount()` picks the next untried account — with `loadBalance` on and a session id it calls `selectBalancedAccount()` with `excludeIds` covering already-tried accounts and refreshes the session binding through `setSessionBinding()`, otherwise it walks the list after the current ref — then passes the chosen ref to the retry through the internal options symbol `FAILOVER_ACCOUNT_REF`. The ChatGPT adapter and the usage listener read that override; `ctx.llm.stream()` re-enters the waterfall with `FAILOVER_STATE` so the outer loop owns the hop budget (`failover.codes` / `failover.maxHops`).
3. **Agent Providers.** Each new ACP session is a new proxy process. Before spawning the official CLI or custom ACP command, `agy-acp-proxy.js`, `grok-acp-proxy.js` and `external-acp-proxy.js` call `applyGoogleLoadBalance()`, `applyGrokLoadBalance()` or `applyExternalLoadBalance()` with the profile `args` and `env`. When `loadBalance === true` and at least two accounts pass the provider's readiness check, the helper reads the provider store, advances the same `provider-load-balance.json` cursor, returns a copied environment containing the selected account's isolation variables and `usageRef`, and leaves `args` unchanged. The proxy process stays on that account for its lifetime; there is no cross-process in-memory session binding for ACP Agents. With the switch off or fewer than two accounts ready, the original `env` and `args` references are returned unchanged.
4. **Accounting.** Model attempts are attributed to the reference resolved for that attempt; for ChatGPT that includes the `FAILOVER_ACCOUNT_REF` override. Agent events carry the selected `DSH_PROVIDER_HUB_USAGE_REF`; the proxy writes `attempt`/`outcome` events to the account-specific spool and the Host drains them into the usage ledger.

Every listener is a pass-through for routes this bundle does not manage, and nothing internal is allowed to throw into the model pipeline.

## Limits (by design)

- **Load balancing is scoped, not per-request.** `llm-pi-ai` API-key routes use one active credential reference at a time because pi-ai resolves `apiKeyEnv` without session context. ChatGPT subscriptions bind each DSH session to one account chosen from a persistent cursor, and Agent Providers choose one account per new ACP proxy process from the same kind of cursor. Neither switches accounts on every request. Agent processes do not switch accounts mid-process; only model-request failover switches accounts before any content is emitted (`switchPiAiAccount()` for `llm-pi-ai` API-key routes; `FAILOVER_ACCOUNT_REF` for ChatGPT without editing `llm-pi-ai`). The session binding for ChatGPT is process memory only (LRU 4096) and is not shared with ACP proxies.
- **Account-in-use protection is two layers.** A running Agent proxy holds a PID lease under `$DSH_HOME/provider-active-leases/`; the Host keeps in-memory in-flight counters for model and one-shot subagent streams. `checkAccountInUse()` sums both. `remove-account`, `remove-provider` and `disable` on `/api/provider-external-agents`, `remove` on `/api/provider-google-accounts` and `/api/provider-agent-accounts`, and the provider manager endpoints return HTTP 409 with `code: 'ACCOUNT_IN_USE'` when active. Model account removal calls `GET /api/provider-accounts-in-use?provider=<id>&ref=<ref>` from the client before mutating configuration and shows the in-use message instead of deleting. The second layer is UI confirmation for removing the current default account or the last account, including the resulting switch target or provider deactivation. Dead PIDs and corrupt lease files are removed when scanned; Host in-flight counts are lost on restart by design.
- **Official login pre-flow commits only after success.** The 10 external Agents expose `login-flow-start` / `login-flow-status` / `login-flow-cancel` (and legacy `acp-login-*` aliases). A new account gets a temporary directory under `$DSH_HOME/provider-agent-auth/<providerId>/<accountId>`; only an authenticated result commits it to `provider-external-agents.json`. Cancel, failure or duplicate detection removes the temporary directory. Duplicate detection compares a non-empty `identityKey` (`uid:` → `email:` → `user:` → CodeBuddy `nick:`); it never compares secrets. Legacy `login-start` / `login-status` remain but are not used by the 0.4.3 UI and do not implement duplicate detection.
- **Custom Agent (ACP) boundaries.** Only `command` is required; name and ID are derived on the server (`deriveCustomAgentName`, `deriveCustomAgentId`). Default isolation is `home-full` (five HOME/XDG variables plus APPDATA/LOCALAPPDATA on Windows); historical `home`, `env` and `none` remain readable, and updating a legacy `none` entry migrates it to `home-full`. Static env names must match `/^[A-Za-z_][A-Za-z0-9_]*$/`, must be unique in the UI, and cannot use reserved keys. Handshake testing proves only that the command answers ACP `initialize` within 15000 ms; the plugin does not sandbox the user-supplied CLI. MITNC-1.0 guards reject any `claude`/`anthropic` content in the ID, name, command or `acpArgs`, and the same guard rejects reserved IDs. **Known gap:** `ACP_USAGE_PROVIDERS` is still a fixed list of the 12 built-in Agent IDs, so custom Agent spooled events are discarded at drain time and custom Agents have no registered balance adapter; see the custom usage limitation above.
- **Login/identity data is public-only.** External Agent credentials stay in each CLI's own files. `identityKind: 'copilot'` reads `config.json` public login names; `generic`/CodeBuddy paths extract whitelisted `uid`/`email`/`login`/`username` and optional nickname/enterprise fields from marker JSON or ACP `authenticate` results. No token, refresh token, API key or login-process output is persisted.
- **Local usage starts when the plugin does.** Requests made before installation are not
  reconstructed from history.
- **Balance probes are best-effort.** Provider consoles change without notice; a failed probe shows
  the localized `Balance unavailable` HoverCard status plus the last good meters when cached, never raw
  exception text or an error page. The OpenCode usage request allows `15 s` before timing out.
  Deleted providers keep their historical ledger rows.
- **No spend estimates.** The harness records tokens, not money; provider-reported dollar figures
  are shown only when the provider supplies them.
- **Managed clients install only official registry artifacts.** All 12 non-Claude Agent Providers
  (including Antigravity / `google-ai-plan`) are managed by `agent-clients.js`; `EXTERNAL_CLIENT_ONLY_IDS`
  is empty. It accepts npm packages and binary archives from the `dsh-acp-adapter` registry; it does
  not accept arbitrary URLs. Downloads enforce HTTPS, declared hosts, 512 MiB, 180 s and five
  redirects. Antigravity downloads Google's official `agy` CLI `1.6.4` from
  `storage.googleapis.com/antigravity-public/...`: a single `.exe` on Windows and `tar.gz` with
  `./antigravity` on macOS / Linux. `kiro` has no Windows registry package (`platformSupported: false`).
- **Integrity is SHA-512 / SHA-256 when published, HTTPS-only otherwise.** `google-ai-plan` publishes
  `sha512` (mismatch is `SHA512_MISMATCH`); `amp`, `kiro` (supported platforms) and `muse-code`
  publish `sha256` (`SHA256_MISMATCH`); `devin` and `junie` currently publish no hash, so they record
  `integrityMode: 'https-only'`. Every binary download computes both digests and records the actual
  `sha256` and `sha512` in `active.json`, `job.result` and status `managed.sha512`.
- **Local CLI adoption is silent by default; raw install keeps its guard.** With a local official
  CLI installed and no managed slot, status reports `effectiveSource: 'system'`, `systemAdopted: true`
  (and still `conflict: 'system-installed'`); `AgentClientPanel` shows the badge
  `已接管本机安装 vX.Y.Z` and a neutral info bar with a secondary `改用独立托管版（vX.Y.Z）` button
  that posts `takeover`. Backend raw `install` still returns HTTP 409 `SYSTEM_CONFLICT` unless
  `takeover: true`; only that direct call path requires confirmation, and it never writes the local
  CLI or account state.
- **Managed state and account state stay separate.** Install, upgrade, takeover and uninstall write
  only under `$DSH_HOME/provider-agent-clients/`; silent adoption reads the local path and version
  only. They never delete `provider-agent-auth/` or modify the system CLI. Old slots blocked by file
  locks on Windows remain in `pendingCleanupSlots` until a later refresh retries cleanup.

## Verification

All commands below run from the repository root `C:\Users\Administrator\repos\dsh-provider-hub`. The old `scratch/` command list is gone; automated suites live under `tests/{checks,unit,dom}/` and are driven by the standard npm entry points.

The generated outputs live in the root `dist/` directory of the single TypeScript package: `dist/*.js` (21 top-level Host entries plus `client.js`) and the whole `dist/lib/` tree (29 compiled JS modules plus the copied `clients/locked-registry.json`) are produced by `npm run build`. The repository root is the only package: there is no `plugin/` directory, and one root `package.json` owns `exports`, `files`, `dsh`, `scripts`, `dependencies` and `devDependencies`. The root `.gitignore` ignores the whole `/dist/` tree. After cloning or switching branches run `npm ci && npm run build` before any test command below or before loading the repository root through a local DSH `link:` dependency, because a fresh checkout has no `dist/` until the build runs. `buildHost()` and `buildClient()` create `dist/` themselves, so a cold `npm run build`, `npm run build:host` or `npm run build:client` succeeds without a pre-existing directory. CI and the publish workflow run `npm run build` automatically before verification and packing.

```sh
npm run build            # host + client; 50 host TS + 1 JSON -> dist/ (21 entries + 29 lib modules), ends with check-syntax
npm run build:host       # src/host/**/*.ts -> dist/*.js (21) + dist/lib/**/*.js (29), JSON copied next to lib modules
npm run build:client     # src/client/index.ts -> dist/client.js
npm run typecheck        # tsc --noEmit over 92 TS/TSX files (strict, noUnusedLocals, allowJs=false)
npm run check:syntax     # node --check over the 51 shipped JS files in dist/ (skips node_modules and dot-prefixed temp/backup entries; exits non-zero when dist/ is missing or holds 0 JS files)
npm run check:dicts      # tests/checks/check-client-dicts.cjs
npm run check:pack       # isolated temp-dir npm pack . and tarball closure checks (67 entries, 51 JS files)
npm run test             # scripts/run-tests.mjs all: 46 suites (2 checks + 35 unit + 9 dom)
npm run test:unit        # 35 unit suites
npm run test:dom         # 9 dom suites
node scripts/run-tests.mjs checks   # 2 checks suites (package.json does not define test:checks)
```

- `scripts/run-tests.mjs` runs each suite in its own Node process with `DSH_PROVIDER_HUB_NO_BROWSER=1` as the default, so automated OAuth suites never launch the system browser. It prints `[run-tests] PASS|FAIL <relative path> (exit <status>, <seconds>s)` per file plus per-group and total counts, and exits 1 if any file exits non-zero.
- `tests/checks/` (2 files): `check-client-dicts.cjs` checks the `src/client/locales/en.ts` and `zh.ts` key sets, every `t('...')` key across `src/client/**/*.{ts,tsx}`, and that the built `dist/client.js` carries every current key. `check-pu-classes.mjs` checks that every `pu-*` class defined in `src/client/styles/index.ts` is used and every used `pu-*` class is defined.
- `tests/unit/` (35 files): `account-leases-test.mjs` (PID leases, dead-PID/corrupt cleanup, Host `inFlight`, the three ACP proxy lifecycles, 409 `ACCOUNT_IN_USE`), `account-balancer-test.mjs` (cursor store, cross-process lock, 4096-session LRU, `excludeIds`, launch helpers), `external-agents-test.mjs` (external registry, login flows, duplicate detection, custom ACP CRUD/handshake, ACP proxy and usage spool), `agent-clients-test.mjs` (12 managed clients, catalog/platforms, SHA integrity, archive safety, install/upgrade/rollback, job lock/cancel, `/api/provider-agent-clients`), `google-agent-test.mjs` / `google-accounts-test.mjs` / `agent-accounts-test.mjs` (Antigravity and Grok accounts, projection, `resolveAgy`, leases), `grok-acp-usage-test.mjs` / `grok-acp-permission-test.mjs` / `grok-acp-proxy-test.mjs` / `acp-usage-test.mjs` (ACP usage and the Grok permission bridge), `chatgpt-test.mjs` (device OAuth, token refresh, Codex streaming, quota windows), `failover-test.mjs` (auto-switch decisions), `compaction-policy-test.mjs` / `external-compaction-test.mjs` (percentage policy and external projection), `usage-test.mjs` / `usage-contract.mjs` / `quota-recovery-test.mjs` / `index-ledger-test.mjs`, `reconcile-test.mjs` (route self-healing), `xai-test.mjs` (xAI key probe and failure records), `handoff-title-test.mjs` / `handoff-permissions-test.mjs`, and the Phase regression suites `core-and-spool-test.mjs`, `phase2-host-test.mjs` (SSE tail/CRLF, ChatGPT multi-account failover, `retireModelProviderEntries` Gemini cleanup, refresh single-flight), `phase3-agents-test.mjs`, `phase4-clients-test.mjs`, `phase5-client-test.mjs`, `phase6-build-ownership-test.mjs` (the legacy plugin/ directory is gone and the root package.json is the only manifest, dist/ root 21 entries + dist/lib 29 modules and 1 JSON resource map 1:1 to src/host sources, tsconfig rootDirs includes neither plugin nor dist, all 21 compiled top-level entries keep their exact public export keys, the root `.gitignore` contains `/dist/` and no plugin/ rule, inside a Git checkout `git ls-files -- dist/ plugin/` returns nothing, and the esbuild rebuild matches dist/ byte for byte), plus `proxy-entry-test.mjs`, `acp-route-cleanup-test.mjs`, `agent-provider-test.mjs`, `login-cleanup-test.mjs`, `model-limits-test.mjs` and `r61-contract-test.mjs`.
- `tests/dom/` (9 files): `smoke.mjs` (module-loader apply plus server render), `smoke-dom.mjs` (settings-page interactions), `smoke-refs.mjs` (credential references are never reused), `client-flows.mjs` (add/edit/delete flows), `compaction-dom-test.mjs` (threshold validation and conflict handling), `external-agents-dom-test.mjs` (external Agent and custom ACP dialogs), `usage-dom.mjs` (session-panel usage columns), `usage-window-dom-test.mjs` (today / 7d / all windows), `huawei-maas-ui-test.mjs` (ModelListEditor and EditProviderDialog scenarios such as `node tests/dom/huawei-maas-ui-test.mjs discover-list` and `node tests/dom/huawei-maas-ui-test.mjs edit-provider`).
- `tests/helpers/` holds `dsh-primitives-mock.mjs` and `fixtures/` (`fake-agy.mjs`, `fake-agy.cs`, `fake-grok.mjs`). `tests/manual/` holds `agent-live-test.mjs` and `google-identity-test.mjs`; both require a real environment and are not part of `npm test`.
- Audit-only, non-gating style reports live in `scripts/audit/`: `node scripts/audit/check-client-css.cjs` and `node scripts/audit/check-client-css2.cjs` always exit 0 and are intentionally outside `tests/checks/`, so the test runner does not count them as gates.

`npm run check:pack` (`scripts/check-pack.mjs`) packs `.` (the package root) into an isolated temp directory via `npm pack . --pack-destination <workDir>`, extracts the tarball with Node's zlib, and verifies exports (`"."` -> `./dist/index.js`, `"./agent"` -> `./dist/agent-entry.js`, `"./client"` -> `./dist/client.js`), the 15 required files (`dist/index.js`, `dist/agent-entry.js`, `dist/client.js`, the three ACP proxy entry files under `dist/`, `dist/lib/clients/locked-registry.json`, `provider-catalog.json`, `cordis.patch.yml`, `locale/en.json`, `locale/zh.json`, `PLUGIN_GUIDE.md`, `icon.svg`, `assets/icon-180.png`, `screenshots.json`), that exactly 67 entries are packed with exactly 51 JS files, that no `src/`, `tests/`, `scripts/`, `docs/`, `plugin/`, `node_modules/`, `package-lock.json`, `npm-shrinkwrap.json`, `tsconfig.json`, `assets/icon-512.png` or `dist/.host-build-*` / `dist/.client-build-*` staging entries are bundled, `node --check` for every packed JS/MJS/CJS file, that every relative import / `new URL(..., import.meta.url)` reference resolves inside the tarball, and that dependency-free modules load through real `import()` from the extracted directory. The `/dist/` rule in `.gitignore` does not remove files from the tarball: `npm pack` reads the root `package.json` `files` whitelist (`dist/**` plus static assets), and npm always adds `package.json` and `LICENSE`, so the tarball holds 67 entries: 51 JS files (22 top-level including `client.js`, 29 under `lib/`), `dist/lib/clients/locked-registry.json`, and 13 whitelisted static/manifest files (including `PLUGIN_GUIDE.md` and `README.md`), plus the auto-included `package.json` and `LICENSE`.

For the release manifest, run `npm pack . --dry-run --json --registry=https://registry.npmjs.org/` from the repository root and confirm the reported `version` is `0.4.9`, `files` lists all 67 packed entries and includes `README.md`, `PLUGIN_GUIDE.md`, `locale/zh.json`, `locale/en.json`, the 51 runtime JS files under `dist/`, `dist/lib/clients/locked-registry.json` and the guide media, the root `package.json` keeps `engines.dsh` at `^0.4.0-rc.2`, the sole `dependencies` entry is `@sirnple/dsh-acp-adapter` at `0.4.0-rc.2.1-sirnple.1`, and `devDependencies` carries the toolchain (`react`/`react-dom` `19.3.1` and `@deepseek-ai/schemastery` `^3.21.0` aligned with the adapter's optional peers). Local release documentation does not enter the npm tarball. Pushing the `v0.4.9` tag lets `.github/workflows/publish.yml` publish through npm Trusted Publishing (OIDC + Sigstore provenance).

CI gate (`.github/workflows/ci.yml`, Node 24 on `ubuntu-24.04`, triggered by pushes to `main` / `refactor/**` and by pull requests): `npm ci` (the single root install already includes the production dependency and the toolchain); `npm run build`; `Verify build outputs stay gitignored` (`test -z "$(git ls-files 'dist/' 'plugin/')"` and `test -z "$(git status --porcelain)"`); `npm run typecheck`; `npm run check:syntax`; `npm run check:dicts`; `npm run check:pack`; `npm test`. The publish workflow (`.github/workflows/publish.yml`) reads the root `package.json` to resolve the version and tag, runs `npm ci`, `npm run build`, the combined `typecheck`, `check:syntax`, `check:dicts`, `check:pack`, `npm test` step, then `npm pack . --pack-destination .release/npm` (never inside `dist/`) and uploads/publishes `.release/npm/<tarball>`.

Known limitation: custom ACP Agent prompt/token events are still not accepted by `dispatchAcpUsageEvent()` because `ACP_USAGE_PROVIDERS` is fixed to the 12 built-in Agent IDs. The suites cover proxy event writing, store persistence and launch round-robin, but do not prove that custom providers enter the usage ledger.

## Layout

All editable code lives under `src/`: `src/host/` holds 50 TypeScript modules (21 top-level Host entries plus 29 modules under `lib/`) and `lib/clients/locked-registry.json`, and `src/client/` holds 42 TypeScript/TSX modules. `npm run build` compiles every `src/host/**/*.ts` 1:1 with esbuild (no bundling) into `dist/`, copies the JSON resource next to the compiled modules, and bundles `src/client/index.ts` into `dist/client.js`. Therefore all 51 JavaScript files in `dist/` — 21 top-level entries + 29 `dist/lib/**/*.js` modules + 1 `dist/client.js` — are 100% generated. Edit only TypeScript under `src/` and rebuild; never edit those `.js` files by hand. Those generated files and the whole `dist/lib/` tree (29 JS modules plus the copied `clients/locked-registry.json`) are matched by the root `.gitignore` rule `/dist/` and are not tracked by Git; a fresh clone or branch switch contains no `dist/` directory until `npm run build` runs.

`src/host/` is the single source of truth for the Host half:

| Editor source | Generated artifact in `dist/` | Role |
|---|---|---|
| `src/host/index.ts` | `index.js` | Host assembly entry: `Config`, `apply`, re-exports from `./lib/`, failover and usage wiring |
| `src/host/agent-entry.ts` | `agent-entry.js` | Host entry for the optional provider-agents component (one-shot Grok subagent) |
| `src/host/grok-agent.ts` | `grok-agent.js` | Grok Build Host implementation |
| `src/host/google-agent.ts` | `google-agent.js` | Antigravity (`google-ai-plan`) accounts, quota, login, ACP projection; `resolveAgy()` |
| `src/host/agent-accounts.ts` | `agent-accounts.js` | Grok Build `GROK_HOME` account store and ACP route mapping |
| `src/host/account-balancer.ts` | `account-balancer.js` | persistent `provider-load-balance.json` cursors, cross-process lock, 4096-entry LRU, `excludeIds`, launch helpers for the three ACP proxies |
| `src/host/account-leases.ts` | `account-leases.js` | `provider-active-leases/` PID leases, Host inFlight counters, `checkAccountInUse()` |
| `src/host/agent-clients.ts` | `agent-clients.js` | public facade for managed official Agent CLI installs |
| `src/host/external-agents.ts` | `external-agents.js` | facade + HTTP/registration entry for 10 external Agents and custom ACP |
| `src/host/agy-acp-proxy.ts` | `agy-acp-proxy.js` | Antigravity ACP stdio bridge |
| `src/host/grok-acp-proxy.ts` | `grok-acp-proxy.js` | Grok Build ACP stdio bridge with permission bridge |
| `src/host/external-acp-proxy.ts` | `external-acp-proxy.js` | shared ACP stdio proxy for external and custom Agents; launch balancing, lease, usage spool |
| `src/host/chatgpt.ts` | `chatgpt.js` | ChatGPT subscription adapter and Codex Responses streaming mapping |
| `src/host/compaction.ts` | `compaction.js` | live percentage compaction policy adapter |
| `src/host/external-compaction.ts` | `external-compaction.js` | external Agent compaction environment projection |
| `src/host/failure-classification.ts` | `failure-classification.js` | model failure-code classification |
| `src/host/usage-hooks.ts` | `usage-hooks.js` | normalized token usage helpers and accounting hooks |
| `src/host/usage-spool.ts` | `usage-spool.js` | ACP attempt/outcome spool, drain and dispatch (fixed 12-provider allowlist) |
| `src/host/browser-open.ts` | `browser-open.js` | system browser launcher for official https login URLs; `DSH_PROVIDER_HUB_NO_BROWSER=1` suppresses launching |
| `src/host/handoff-title.ts` | `handoff-title.js` | session handoff title projection |
| `src/host/handoff-permissions.ts` | `handoff-permissions.js` | carries source session permission presets into ACP handoffs |

`src/host/lib/**/*.ts` (29 modules) compiles 1:1 into `dist/lib/**/*.js`, and `src/host/lib/clients/locked-registry.json` is copied to `dist/lib/clients/locked-registry.json`:

```
dist/lib/           generated by npm run build from src/host/lib/ (29 JS modules + 1 JSON)
  core/               fs-atomic.js, http-route.js, paths.js, process.js
  proxy/              agy-mcp-proxy.js, external-store-lite.js, grok-permission-bridge.js, runtime.js
  llm/                sse.js
  usage/              balance-probes.js, ledger.js, providers.js, snapshot.js
  routing/            config.js, failover.js, http.js, reconcile.js, schema.js
  agents/             acp-projection.js, external-acp.js, external-store.js, login-runner.js, specs.js
  clients/            archive.js, catalog.js, detector.js, download.js, jobs.js, npm-installer.js,
                      locked-registry.json
```

`dist/` is generated and gitignored; the package root hand-maintains only the static manifest and assets (there is no `plugin/` directory). Files tracked by Git at the package root:

```
package.json           the only bundle manifest (dsh.bundle.patch + dsh.client); exports point into dist/, files[] covers dist/** plus static assets
cordis.patch.yml       inserts the Provider Hub rows and loads the bundled @sirnple/dsh-acp-adapter
provider-catalog.json  model and Agent provider catalog data
locale/en.json         display metadata (title/description/detail) for Plugin Manager and Settings; meta.detail = PLUGIN_GUIDE.md
locale/zh.json
assets/guide/          sanitized demo media (main-agent.*, usage-hover.*)
assets/icon-180.png, icon.svg, screenshots.json, LICENSE
README.md              repository overview (also attached automatically by npm)
PLUGIN_GUIDE.md        user-facing scenario guide shipped in npm; locale meta.detail names it
docs/DEVELOPMENT.md    this developer reference (not listed in package.json files[], so not shipped)
```

Generated into `dist/` by `npm run build` (gitignored, never hand-edited):

```
dist/*.js              21 compiled Host entries from src/host/*.ts
dist/lib/**/*.js       29 compiled lib modules from src/host/lib/**/*.ts
dist/lib/clients/locked-registry.json   copied from src/host/lib/clients/locked-registry.json
dist/client.js         generated browser bundle from src/client/index.ts (module-loader wrapper)
```

During a host build, `scripts/build.mjs` compiles `src/host/**/*.ts` into `dist/.host-build-tmp`, then backs up the previous `dist/lib/` and each of the 21 top-level `dist/*.js` entries into `dist/.host-build-old/` and swaps the new tree in with atomic renames. It refuses to finish with a top-level `dist/*.js` (other than `client.js`) that has no 1:1 `src/host/<name>.ts` source. Both builders call `mkdirSync(DIST_DIR, { recursive: true })` before staging so a cold build without `dist/` succeeds. Both host and client backups are kept until `scripts/check-syntax.mjs` passes; on failure the previous `dist/lib/`, top-level host entries and `dist/client.js` are restored, and the process exits non-zero. `scripts/check-syntax.mjs` skips dot-prefixed staging/backup entries so it reports the 51 shipped JS files, and exits non-zero when `dist/` is missing or holds 0 JS files. Git ignores every build output through the root `.gitignore` rule `/dist/`, so `git status --porcelain` stays empty after `npm run build`; the staging and backup names under `dist/` stay ignored as well. `npm pack .` still ships all 67 entries because the root `package.json` lists every generated artifact in `files`.

## License

MITNC-1.0 (MIT + NO CLAUDE License, source-available and not OSI-approved). `icon.svg` is original artwork created for this bundle.
