# dsh-provider-hub 开发与技术参考

A DeepSeek Harness bundle that adds two pages to Settings:

- **提供商 / Providers** — onboard third-party model providers and keep several
  API-key accounts for one provider, switch the account a request uses, and fail over automatically
  when an account cannot serve a request.
- **用量与余额 / Usage & balance** — per-account token/request accounting from the harness itself,
  plus provider-reported quota percentages, spend meters and prepaid balance where the provider
  exposes them (OpenCode Go/Zen, DeepSeek, OpenRouter).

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

`plugin/antigravity.js` registers provider id `antigravity-acp` with a native
`LlmAdapter` from the pinned MIT dependency `dsh-agy-native@0.2.0`. The hub does
not implement Google OAuth, read `agy` tokens, or send requests to undocumented
Gemini endpoints. Its only upstream path is the official local
`agy acp --stdio` process. DSH remains the main Agent owner: the adapter splits
the turn into ACP `session/prompt`, streams reasoning/text/tool-call chunks to
DSH, and exposes DSH tools to the model through a loopback Streamable-HTTP MCP
bridge with per-session random bearer tokens. Tool execution, approval, and
subagents remain on the DSH side.

- **Discovery**: `discoverAgyBinary` checks explicit `antigravity.agyPath`,
  `AGY_BIN`, `%LOCALAPPDATA%\agy\bin\agy.exe` (current official Windows
  installer), common `.local/bin` and desktop install directories, then PATH.
  The pinned upstream release predates that Windows directory, so the hub
  supplies the resolved absolute path to it.
- **Registration**: `createAntigravityRuntime` publishes no route when the
  binary is absent. When present, `ctx.llm.registerAdapter` owns it for the
  plugin lifetime; cleanup disposes the worker pool and MCP bridge. The worker
  environment removes ambient `GEMINI_API_KEY`, `GOOGLE_API_KEY`,
  `AGY_ADC_AUTH`, and `DSH_AGY_LOCAL_KEY`.
- **Configuration**: volatile `provider-accounts.antigravity` fields control
  explicit path, working directory, idle worker expiry, MCP micro-batch window,
  startup timeout, tool-output cap, session resume, and developer-context
  updates. Cache and adapter state live under the plugin's own DSH storage.
- **Status**: authenticated exact route
  `GET /api/provider-accounts-antigravity/status` calls the dependency's
  `runAgyDoctor`: official `agy --version`, ACP initialization, `session/new`,
  then public subscription tier and model families only. It consumes zero model
  tokens and never returns credentials. The settings card displays installed,
  signed-out, signed-in, or diagnostic state.
- **Live evidence (2026-12-21)**: official installer downloaded `agy.exe`
  1.6.1 to `%LOCALAPPDATA%\agy\bin`; the hub's probe reported `installed: true`,
  `version: 1.6.1`, `signedIn: false`, and the real ACP response
  `ACP RPC error (-32000): Authentication required`. The installed GUI showed
  this state on the new card. Authenticated model listing and a real tool round
  trip still require the account owner to complete `agy acp --login`; mocked
  transport tests do not establish that live inference works for the account.

## Google Gemini account (native OAuth)

> **Runtime status (2026-12-21): retired for individual accounts.** A live
> personal Google sign-in completed OAuth and stored the verified email, but the
> first `loadCodeAssist` request failed with: `This client is no longer supported
> for Gemini Code Assist for individuals. To continue using Gemini, please
> migrate to the Antigravity suite of products: https://antigravity.google`.
> The account therefore showed `余额不可用`, zero requests and a probe failure at
> stage `project`. The official Gemini CLI documentation still described
> individual Google login when checked, but the live upstream response controls.
> Keep **Google** + `GEMINI_API_KEY` as the supported personal path. The adapter
> below remains experimental for organization Code Assist licenses; that tier
> was not verified by this personal-account test. Do not substitute another
> product's OAuth client or extracted credentials to evade the upstream refusal.

The existing **Google** catalog preset still uses `GEMINI_API_KEY`. The separate
**Gemini (Google OAuth)** preset and `gemini-oauth` route use `plugin/gemini.js`; it
does not override pi-ai's Google provider or send an OAuth token to
`generativelanguage.googleapis.com`.

- **Authorization**: the Host supplies the OAuth client through
  `DSH_PROVIDER_HUB_GEMINI_CLIENT_ID` and
  `DSH_PROVIDER_HUB_GEMINI_CLIENT_SECRET`; no client secret is stored in the
  package. The three scopes follow the official `google-gemini/gemini-cli`
  implementation: `cloud-platform`, `userinfo.email`, `userinfo.profile`.
  `POST /api/provider-accounts-gemini/start` fails with a configuration error
  when either variable is absent. It
  creates an opaque state, a random code verifier and its S256 challenge; only the
  state and challenge enter the Google authorization URL. The verifier remains in
  the Host's pending map for ten minutes. Google redirects to
  `https://codeassist.google.com/authcode`. That Google page may say to enter its
  displayed verification code “in Gemini Code Assist or the Gemini CLI”; Google
  addresses the configured client generically; this plugin implements the PKCE
  exchange and Code Assist backend with the operator-supplied client. The user pastes the
  displayed code into this plugin's DSH dialog, not into a separate CLI install.
  `POST .../complete` exchanges that code at
  `https://oauth2.googleapis.com/token` with the verifier and `redirect_uri`, then
  reads the email from `https://www.googleapis.com/oauth2/v2/userinfo`. The route
  returns only email, user id and expiry. `prompt=select_account consent` lets a
  second Google identity be chosen.
- **Storage and refresh**: each account has its own `GEMINI_OAUTH[_N]` bundle with
  access token, refresh token, expiry, email, subject, optional Code Assist project
  id and plan. A refresh replaces the stored refresh token when Google rotates it
  and keeps the old one when the response omits it. Every bundle stays in the DSH
  credential store; tokens never enter the usage ledger or route payloads. Sign-out
  removes only the selected local bundle rather than revoking the shared Google
  grant.
- **Code Assist backend**: `https://cloudcode-pa.googleapis.com/v1internal` with
  `loadCodeAssist`, `onboardUser`, `retrieveUserQuota` and
  `streamGenerateContent?alt=sse`. The implementation handles free-tier
  onboarding by omitting any project from the `onboardUser` request and storing a
  managed project, although the live service now rejects individual accounts
  before that step. Eligible organization tiers may take `GOOGLE_CLOUD_PROJECT` (or
  `GOOGLE_CLOUD_PROJECT_ID`) from the Host environment. An asynchronous onboarding
  operation is polled at Google's documented five-second interval. Project setup
  runs on the first call, not during the token exchange.
- **Stream translation**: the request envelope carries `model`, `project`,
  `user_prompt_id` and the Gemini `request` (`contents`, `systemInstruction`,
  `tools`, `toolConfig`, `generationConfig`, optional `session_id`). Text,
  reasoning summaries and parallel/individual function calls map to DSH blocks.
  Tool names are converted to Gemini's identifier alphabet and mapped back for DSH;
  tool results use the original sanitized function name. `thoughtSignature` values
  are retained in `replayState.blocks` per emitted block, which DSH's
  `BlockAssembler` can prune together with discarded `MAX_TOKENS` tool calls.
  `usageMetadata` maps prompt tokens, candidate + thought tokens, cached tokens and
  total tokens to DSH usage. HTTP 401/403 becomes `AUTH`, 429 `RATE_LIMIT`, other
  HTTP failures `SERVER`, and a rejected fetch `TRANSPORT`. There is no automatic
  request replay after a streamed chunk.
- **Models**: the initial catalog contains the current official CLI choices from
  Gemini 2.5 through Gemini 3.8, with a 1,048,576-token context and 65,536-token
  default output allowance. These are static candidates, not a promise that every
  account tier can invoke every preview. The adapter declares text input only.
- **Quota**: `retrieveUserQuota` returns buckets keyed by `modelId` with
  `remainingFraction` and optional `resetTime`. The plugin converts remaining to
  consumed (`100 × (1 - fraction)`), keeps the most consumed duplicate, and emits
  meters such as `gemini:gemini-2.5-pro` with label `gemini-2.5-pro`. Snapshot
  normalization retains that label; the existing compact gauges and detail rows
  render these model-specific meters without relabeling them as a 5-hour, weekly
  or monthly window. A query failure produces the existing redacted unavailable
  balance; an empty bucket list does not invent a healthy quota figure.
- **Probe and routes**: `POST .../probe` runs project setup and one tiny
  `gemini-2.5-flash` streamed completion, returning stage, model, sample and finish
  kind. `GET .../status?ref=...` returns public identity and plan. `POST .../logout`
  with `{ ref }` clears only that bundle. The native card, catalog form, account
  dialog and probe are tested with local fetch fixtures; a real Google account's
  entitlement, organization project setup and quota response remain unverified
  for supported tiers. The personal-account live probe on 2026-12-21 failed as
  recorded above; mocked transport coverage does not imply upstream availability.

## 自动压缩阈值（百分比策略）

「提供商」页底部提供自动压缩阈值卡片，配置存于本插件自己的 `provider-accounts.compaction`，整块通过同一 settings revision 写入，无需重启。策略只包含百分比：

- `thresholdPercent`（整数 1–100，默认 80）是 DSH 原生模型提供商的全局触发比例。原生引擎使用 `thresholdRatio = thresholdPercent / 100`，并按上游规则同步缩小保留尾部。
- `providerOverrides` 最多 64 条，每条形如 `{ provider, thresholdPercent }`。原生 `compactPressure` 读取 `header.config.provider`，精确匹配时以该提供商的百分比创建只读 `config` 视图；未匹配时使用全局比例。匹配不看 `/model` 的模型 ID，因此同一个模型提供商下切换模型不会改变阈值。
- `agentProviderOverrideEnabled` 是外部 Agent 的主开关列表，默认 `[]`，只接受 `'google-ai-plan'` 与 `'grok-build'`，去重并按固定顺序归一化。仅当 `compaction.configured === true` 且 ID 在该列表内时，该 Agent 才使用 DSH 百分比；其他情况使用外部 CLI 自身默认阈值。`providerOverrides` 和全局 `thresholdPercent` 都不会单独打开外部覆盖。
- `agentProviderOverrides` 最多两条，只接受 `provider: 'google-ai-plan' | 'grok-build'` 与 `thresholdPercent`。它只保存提供商单独百分比，仅在主开关开启时生效；主开关开启但没有条目时继承全局百分比。主开关关闭时条目仍可保留供以后重新开启，不参与投影或原生估算。Google AI Plan / Antigravity 开启时投影为 `AGY_CLI_AUTO_COMPACT_OVERRIDE: "<pct>%"`，Grok Build 开启时投影为 `GROK_AUTO_COMPACT_THRESHOLD_PERCENT: "<pct>"`。外部阈值作用于整个 Agent Provider 进程，不按 CLI 内部模型区分。
- 关闭状态由插件写入空字符串标记，不能简单省略环境变量：Host 可能继承同名进程环境，省略不会清除它。`agy-acp-proxy.js` 和 `grok-acp-proxy.js` 在启动官方 CLI 前调用 `childCompactionEnv(env, key)`，值为空或全空白时删除该键；开启时的非空百分比原样传递。没有空标记的非空外部变量视为操作者自行设置，保留原值。未配置策略、或旧配置没有主开关字段时，两者默认关闭，不再出现 Antigravity 的隐式 `100%` 强制覆盖。
- `modelOverrides`、`thresholdTokens` 与 `mode` 已移除。旧策略中这些固定数字字段会被忽略；宿主在加载到旧字段时通过 `configEditor.edit` 自动写回仅含 `configured`、`thresholdPercent`、`providerOverrides`、`agentProviderOverrideEnabled`、`agentProviderOverrides` 的新形状，负载中的数值 token 预算和按模型条目不会转换成百分比。旧 `agentProviderOverrides` 中 `mode: 'tokens'` 的条目同样丢弃。升级时缺少主开关字段按默认关闭处理，历史单独百分比保留但暂不生效，直到用户打开该 Agent 的主开关。
- 设置页只有全局百分比滑块和一个统一的“提供商阈值”列表。原生模型提供商每行是“自定义百分比”开关；外部 Agent Provider 每行先显示默认关闭的“覆盖默认阈值”主开关，关闭时显示厂商默认值说明并隐藏内部百分比控件。主开关开启后显示“使用提供商单独百分比，不跟随全局值”的第二个开关及输入控件；两者都关闭时显示跟随全局值。原生提供商的候选来自 `ctx.remote.models.catalog()`，排除 `acp-*` 与外部 Agent 自身标识；已保存但不在当前目录中的提供商仍显示以允许关闭或修改，Google AI Plan / Antigravity 与 Grok Build 则始终列出。输入控件使用 DSH `Input` 原语，开关为带 `role="switch"` 的按钮。设置导航、页面标题及包元数据的标题统一为“提供商 / Providers”。
- 插件只读包覆 `BasicCompactionEngine` 的 `config` 与单次 `compactPressure`，不替换测量、工具结果裁剪、摘要、锁、重试、失败路径或手动 `/compact`。所有新引擎实例与已挂载的隔离 preset 实例都会接入，停用插件后回退原生路径。对 `acp-google-ai-plan`、`acp-grok`、`acp-grok-*` 与 `acp-grok-build` 路由，若对应外部主开关关闭（包括未配置以及第三方 `compact-control` 回退场景），wrapper 的 `compactPressure` 直接返回 `null`，不调用原生压缩；主开关开启后仍使用既有全局/原生提供商百分比逻辑。其他 ACP 路由行为不变。
- 升级自第三方 `dsh-compact-control` 时，本插件卡片尚未保存（`configured: false`）会沿用其当前百分比，不静默改阈值；第一次在卡片保存后由本插件接管。
- **dsh-context 的真实读取路径：** 上游 `dsh-context@0.97.0`（当前安装）和 `0.100.1`（npm 最新核查版本）都没有压缩阈值配置项，也不读取 `Symbol.for('dsh-context.compaction-policy')` 或 `Symbol.for('dsh-provider-hub.compaction.display')`。库存客户端从会话 timeline 读取 `contextWindow`、`maxOutputTokens`、`provider`、`model`，但在自己的 reserve 函数中固定计算 `threshold = min(floor(contextWindow × 0.8), contextWindow - output - 65536)`。因此 Provider Hub 仅发布全局 Symbol **不会**影响 dsh-context；上游未修改时侧栏只能显示原生 80% 默认值。
- **本地兼容补丁：** `scripts/patch-dsh-context-display.mjs status|apply|restore [target]` 对已知发布包形状执行精确替换；支持 `0.97.0` 和 `0.100.1`，其他版本报告 `unsupported`。补丁让 dsh-context 的 reserve 函数先读取 `Symbol.for('dsh-provider-hub.compaction.display').estimate({contextWindow,maxOutputTokens,provider,model})`，并把 timeline（含 provider/model）传入。它是本地 `node_modules` 文件补丁，不随 npm 包发布，升级或重装 dsh-context 会换回原版；升级后先运行 `status`，显示 `original` 才可再次 `apply`，备份文件为 `client.js.provider-hub-orig-<version>`。浏览器已经加载的客户端 bundle 需刷新页面才会采用磁盘补丁。
- **估算器投影语义：** Provider Hub 发布只读 `{ version: 1, resolve, estimate }`。原生提供商未配置本插件策略时返回 `undefined`，补丁回退库存 80% 计算；原生已配置时按 `providerOverrides` 再全局选择并返回 `min(floor(window × percent / 100), window - reservedOutput - 65536)` 与 `explicit: true`，补丁据此在任意已用上下文下显示触发线。受控外部 ACP 路由在主开关关闭时返回 `null`，补丁识别后直接返回 `undefined`，不绘制保留区或 DSH 触发线，不会回退成虚构的 80%；开启时按 `agentProviderOverrides` 再全局选择并返回实际投影百分比。`dsh-context.compaction-policy` 仍是未获上游读取的中性候选键，只有本地补丁的旧键被实际消费。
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

1. The page writes `providers.<route>.apiKeyEnv = <account ref>` in the `llm-pi-ai` namespace.
2. pi-ai resolves that reference through the credential seam once per stream operation, so no key
   ever enters configuration.
3. On a fatal account failure before any content chunk, the Host rewrites the same field to the
   next account and retries once per remaining account (bounded by `failover.maxHops`).
4. The inner accounting listener records the attempt against the reference that attempt resolved,
   so a failed-and-retried call is attributed correctly to both accounts.

Every listener is a pass-through for routes this bundle does not manage, and nothing internal is
allowed to throw into the model pipeline.

## Limits (by design)

- **One active account per provider at a time.** pi-ai takes one credential reference per route and
  the credential seam receives no session context, so two sessions cannot use two accounts of the
  same provider simultaneously. Route-per-account (supported by the Models page) is the workaround,
  at the cost of losing catalog model metadata, reasoning levels and pricing.
- **Local usage starts when the plugin does.** Requests made before installation are not
  reconstructed from history.
- **Balance probes are best-effort.** Provider consoles change without notice; a failed probe shows
  the localized `Balance unavailable` HoverCard status plus the last good meters when cached, never raw
  exception text or an error page. The OpenCode usage request allows `15 s` before timing out.
  Deleted providers keep their historical ledger rows.
- **No spend estimates.** The harness records tokens, not money; provider-reported dollar figures
  are shown only when the provider supplies them.

## Verification

- `node --check index.js` / `client.js` / `gemini.js`.
- Gemini offline suites: `scratch/gemini-test.mjs` covers PKCE and state,
  authorization-code exchange, refresh-token rotation/preservation, free-tier
  onboarding, standard project discovery, adapter and Code Assist stream
  translation, thinking and tool signatures, tool-result replay, finish reasons,
  HTTP/transport classes and per-model quota conversion. `scratch/gemini-host-test.mjs`
  covers registered routes and adapter, second-account isolation, project
  onboarding and quota snapshots. `scratch/gemini-client-test.mjs` drives the real
  settings page in jsdom through probe, Add account, authorization-code completion,
  catalog preset creation, model-labeled gauges and token-free markup. It also
  holds a pushed invalidation read with the pre-save snapshot in flight while the
  save completes, then verifies that `ProviderAccountsStore` queues one trailing
  read so the new account appears without reopening the settings page.
- Host harness (`scratch/usage-test.mjs`): 8 scenarios over the real `apply()` — accounting,
  failure codes, unmanaged-route isolation, persistence + reload, both Fetch routes, the OpenCode
  adapter against a stubbed console (including the structured gauges: percent per window, USD
  used/limit, reset times, `rate-limited` status), a failed refresh retaining its cached meters
  across a persisted reload, and a refused probe recorded locally without raw text in the page.
- Host failover harness (`scratch/failover-test.mjs`): 18 scenarios (pass-through identity, quota
  switch A→B, no retry after content, hop budget, exhausted accounts, disabled toggle, unlisted
  codes, abort, edit failure, live toggle).
- Host route-repair harness (`scratch/reconcile-test.mjs`): 8 scenarios over the real `apply()` —
  missing route recreated with the healthy account, keyless route pointed, unresolved reference
  repointed, healthy route untouched, nameless route labelled once, account-less provider skipped,
  custom route materialized with api/endpoint/models, and a route deleted later repaired on the
  `llm/adapters-updated` signal.
- Browser harnesses: SSR render; jsdom mount + real button clicks for the providers page;
  the compaction editor's percent/token modes, model override validation, revision conflict
  and restore-defaults flow; pure threshold policy tests cover capacity truncation and legacy
  compact-control preservation/takeover;
  reference-uniqueness; full flow set (import, catalog add, custom endpoint + discovery, account
  add/edit/delete, route recreation, delete provider, conflict, read-only); and the usage-section
  harness (registration shape — `conversation.session.panel.section` with `order: 50`, not a
  Settings section and not a separate header utility; direct section rendering without its own
  dialog, portal or pill; one labelled filled card per provider with inline official vector logos;
  account rows; three `role="progressbar"` meters with `aria-valuenow`/tone and one grouped full-row official rich card per account
  and no painted percentages; bounded left meter group with right-side nearest-reset countdown
  or rate-limited status; right-aligned failures;
  two usage icon lines carrying total/input/output tokens, requests and failures with localized
  accessible labels, exact counts inside that row card and a receded zero state; the
  14-bar sparkline; balance-only labelled fields; a single right-aligned availability icon with
  green/amber/red states, status inside that same row card and hidden verbose copy, with no active-label dot;
  icon-only refresh and clock toolbar controls; short unsupported/load-error states;
  balance POST status icon; independent provider/account folding with `aria-expanded`/`aria-controls`,
  native chevrons, preserved nested state, localStorage remount persistence and expand-on-click
  round trips; polling, visibility and unmount cleanup; and a Chinese render pass). A
  cross-check harness feeds the real Host snapshot into the section.
- Live install: the Host row activates, `provider-accounts` appears as a settings namespace, the
  providers page registers in `settings.section`, usage registers in
  `conversation.session.panel.section` below Environment, and settings writes land in the profile
  patch.

## Layout

```
package.json         bundle manifest (dsh.bundle.patch + dsh.client)
cordis.patch.yml     inserts the single Host row
index.js             Host half: Config schema, page policy opt-out, failover, usage ledger,
                     balance adapters, two exact Fetch routes
compaction.js        live compaction policy adapter: percent/tokens + model overrides
client.js            browser half: Settings page + Session-panel usage section
locale/en.json       display metadata (title/description) for Plugin Manager and Settings
locale/zh.json
icon.svg             original artwork, distributed under the same license as this bundle
```

## License

MITNC-1.0 (MIT + NO CLAUDE License, source-available and not OSI-approved). `icon.svg` is original artwork created for this bundle.
