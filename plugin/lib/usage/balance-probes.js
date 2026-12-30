import { usageKey } from "./ledger.js";
const BALANCE_SHAPE_VERSION = 2;
const BALANCE_STALE_MS = 5 * 6e4;
const BALANCE_RETRY_MS = 3e4;
const BALANCE_KIND_BY_ROUTE = /* @__PURE__ */ new Map([
  ["opencode-go", "opencode-zen"],
  ["opencode", "opencode-zen"],
  ["deepseek", "deepseek"],
  ["openrouter", "openrouter"],
  ["xai", "xai"],
  ["chatgpt", "chatgpt"]
]);
function balanceKindFor(provider) {
  const configured = typeof provider?.balanceKind === "string" ? provider.balanceKind.trim() : "";
  if (configured.length > 0) return configured;
  return BALANCE_KIND_BY_ROUTE.get(provider?.id) ?? "";
}
function cachedBalanceReading(previous, kind) {
  if (previous === null || typeof previous !== "object") return void 0;
  if (previous.kind !== kind || previous.version !== BALANCE_SHAPE_VERSION) return void 0;
  if (previous.ok !== true && previous.stale !== true) return void 0;
  const lastOkAt = typeof previous.lastOkAt === "number" && Number.isFinite(previous.lastOkAt) ? previous.lastOkAt : previous.ok === true && typeof previous.fetchedAt === "number" && Number.isFinite(previous.fetchedAt) ? previous.fetchedAt : void 0;
  return {
    fields: Array.isArray(previous.fields) ? previous.fields : [],
    meters: Array.isArray(previous.meters) ? previous.meters : [],
    ...lastOkAt === void 0 ? {} : { lastOkAt }
  };
}
function failedBalanceRecord(kind, previous, error) {
  const cached = cachedBalanceReading(previous, kind);
  return {
    kind,
    ok: false,
    version: BALANCE_SHAPE_VERSION,
    fetchedAt: Date.now(),
    fields: cached === void 0 ? [] : cached.fields,
    meters: cached === void 0 ? [] : cached.meters,
    error: String(error ?? "").slice(0, 300),
    ...cached === void 0 ? {} : { stale: true, ...cached.lastOkAt === void 0 ? {} : { lastOkAt: cached.lastOkAt } }
  };
}
function probeShowsQuotaRecovery(outcome) {
  if (outcome?.ok !== true || outcome.stale === true) return false;
  const meters = Array.isArray(outcome.meters) ? outcome.meters : [];
  if (meters.length > 0) {
    for (const meter of meters) {
      if (meter === null || typeof meter !== "object") return false;
      const status = typeof meter.status === "string" ? meter.status.trim().toLowerCase() : "";
      if (status.length > 0 && status !== "ok") return false;
      const percent = typeof meter.percent === "number" && Number.isFinite(meter.percent) ? meter.percent : void 0;
      if (percent !== void 0) {
        if (percent < 0 || percent >= 100) return false;
      } else if (status !== "ok") {
        return false;
      }
    }
    return true;
  }
  const fields = Array.isArray(outcome.fields) ? outcome.fields : [];
  const field = (key) => fields.find((entry) => entry?.key === key)?.value;
  if (outcome.kind === "xai") return field("status") === "active";
  if (outcome.kind === "deepseek") {
    const balance = Number.parseFloat(String(field("balance") ?? ""));
    return field("status") !== "unavailable" && Number.isFinite(balance) && balance > 0;
  }
  return false;
}
async function fetchJson(url, init, timeoutMs = 8e3) {
  if (typeof fetch !== "function") throw new Error("this Host has no fetch implementation");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body;
    try {
      body = text.length === 0 ? void 0 : JSON.parse(text);
    } catch {
      body = void 0;
    }
    return { status: response.status, ok: response.ok, body, text: text.slice(0, 4e3) };
  } finally {
    clearTimeout(timer);
  }
}
function money(value, currency) {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return void 0;
  const amount = Math.abs(numeric) >= 100 ? numeric.toFixed(2) : numeric.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return typeof currency === "string" && currency.length > 0 ? `${amount} ${currency}` : amount;
}
function pickNumber(source, paths) {
  for (const path of paths) {
    let node = source;
    for (const segment of path.split(".")) {
      node = node !== null && typeof node === "object" ? node[segment] : void 0;
    }
    if (typeof node === "number" && Number.isFinite(node)) return node;
    if (typeof node === "string" && node.trim().length > 0 && Number.isFinite(Number(node))) return Number(node);
  }
  return void 0;
}
const OPENCODE_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
const OPENCODE_GO_STATUS_URL = "https://opencode.ai/console/api/go/status";
const OPENCODE_BILLING_URL = "https://opencode.ai/console/api/billing/status";
function microCentsToUSD(value) {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return void 0;
  return Math.round(numeric / 1e8 * 100) / 100;
}
function dollarsFromMicroCents(value) {
  const numeric = microCentsToUSD(value);
  if (numeric === void 0) return void 0;
  return `$${numeric.toFixed(2)}`;
}
function createBalanceProbeService(deps) {
  const chatgptProvider = deps.chatgptProvider ?? "chatgpt";
  const googleAgentProvider = deps.googleAgentProvider ?? "google-ai-plan";
  const externalAgentIds = deps.externalAgentIds ?? [];
  const adapters = /* @__PURE__ */ new Map();
  adapters.set("opencode-zen", async ({ key }) => {
    const headers = { authorization: `Bearer ${key}`, accept: "application/json" };
    const fields = [];
    const gauges = /* @__PURE__ */ new Map();
    const gauge = (id) => {
      let found = gauges.get(id);
      if (found === void 0) {
        found = { id, percent: void 0, usedUSD: void 0, limitUSD: void 0, resetsAt: void 0, status: void 0 };
        gauges.set(id, found);
      }
      return found;
    };
    const usage = await fetchJson(OPENCODE_USAGE_URL, { headers }, 15e3);
    if (!usage.ok) throw new Error(`usage endpoint answered ${usage.status}`);
    const windows = usage.body?.usage;
    if (windows === null || typeof windows !== "object") throw new Error("usage response carried no windows");
    for (const [name, id] of [["rolling", "fiveHour"], ["weekly", "weekly"], ["monthly", "monthly"]]) {
      const window = windows[name];
      if (window === null || typeof window !== "object") continue;
      if (typeof window.percent === "number" && Number.isFinite(window.percent)) gauge(id).percent = window.percent;
      if (typeof window.resetsAt === "string") gauge(id).resetsAt = window.resetsAt;
      if (typeof window.status === "string") gauge(id).status = window.status;
      if (typeof window.percent === "number") fields.push({ key: name, value: `${Math.round(window.percent * 100) / 100}%` });
      if (typeof window.resetsAt === "string") fields.push({ key: `${name}Reset`, value: window.resetsAt });
      if (typeof window.status === "string" && window.status !== "ok") fields.push({ key: `${name}Status`, value: window.status });
    }
    try {
      const billing = await fetchJson(OPENCODE_BILLING_URL, { headers });
      if (billing.ok) {
        const balance = dollarsFromMicroCents(pickNumber(billing.body, ["availableMicroCents", "balanceMicroCents"]));
        if (balance !== void 0) fields.push({ key: "balance", value: balance });
      }
    } catch {
    }
    try {
      const status = await fetchJson(OPENCODE_GO_STATUS_URL, { headers });
      if (status.ok && status.body !== null && typeof status.body === "object") {
        const meters = status.body.access?.meters;
        for (const [meter, id] of [["fiveHour", "fiveHour"], ["week", "weekly"], ["month", "monthly"]]) {
          const entry = meters?.[meter];
          if (entry === null || typeof entry !== "object") continue;
          const used = microCentsToUSD(entry.usedMicroCents);
          const limit = microCentsToUSD(entry.limitMicroCents);
          if (used !== void 0 && limit !== void 0) {
            const found = gauge(id);
            found.usedUSD = used;
            found.limitUSD = limit;
            const formattedUsed = dollarsFromMicroCents(entry.usedMicroCents);
            const formattedLimit = dollarsFromMicroCents(entry.limitMicroCents);
            if (formattedUsed !== void 0 && formattedLimit !== void 0) {
              fields.push({ key: `${id}Spend`, value: `${formattedUsed} / ${formattedLimit}` });
            }
          }
          if (typeof entry.resetsAt === "string" && gauge(id).resetsAt === void 0) gauge(id).resetsAt = entry.resetsAt;
        }
      }
    } catch {
    }
    return { fields, meters: [...gauges.values()] };
  });
  adapters.set("deepseek", async ({ key }) => {
    const response = await fetchJson("https://api.deepseek.com/user/balance", {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" }
    });
    if (!response.ok) throw new Error(`balance endpoint answered ${response.status}`);
    const info = Array.isArray(response.body?.balance_infos) ? response.body.balance_infos[0] : void 0;
    if (info === null || typeof info !== "object") throw new Error("balance response carried no balance_infos");
    const currency = typeof info.currency === "string" ? info.currency : "";
    const fields = [];
    for (const [field, source] of [["balance", "total_balance"], ["granted", "granted_balance"], ["toppedUp", "topped_up_balance"]]) {
      const value = info[source];
      if (typeof value === "string" || typeof value === "number") {
        fields.push({ key: field, value: currency.length > 0 ? `${value} ${currency}` : String(value) });
      }
    }
    if (response.body.is_available === false) fields.push({ key: "status", value: "unavailable" });
    return { fields };
  });
  adapters.set("openrouter", async ({ key }) => {
    const response = await fetchJson("https://openrouter.ai/api/v1/credits", {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" }
    });
    if (!response.ok) throw new Error(`credits endpoint answered ${response.status}`);
    const total = pickNumber(response.body, ["data.total_credits"]);
    const used = pickNumber(response.body, ["data.total_usage"]);
    const fields = [];
    if (total !== void 0) fields.push({ key: "limit", value: money(total) ?? String(total) });
    if (used !== void 0) fields.push({ key: "used", value: money(used) ?? String(used) });
    if (total !== void 0 && used !== void 0) fields.push({ key: "balance", value: money(total - used) ?? String(total - used) });
    const meters = [];
    if (total !== void 0 && total > 0 && used !== void 0) {
      meters.push({
        id: "credits",
        percent: Math.min(100, Math.max(0, used / total * 100)),
        usedUSD: used,
        limitUSD: total,
        resetsAt: void 0,
        status: void 0
      });
    }
    return { fields, meters };
  });
  adapters.set("xai", async ({ key }) => {
    const headers = { authorization: `Bearer ${key}`, accept: "application/json" };
    const models = await fetchJson("https://api.x.ai/v1/models", { headers });
    if (!models.ok) {
      const detail = models.body !== null && typeof models.body === "object" && typeof models.body.error === "string" ? models.body.error : `endpoint answered ${models.status}`;
      let flag = "";
      try {
        const info = await fetchJson("https://api.x.ai/v1/api-key", { headers });
        const body = info.body !== null && typeof info.body === "object" ? info.body : {};
        if (info.ok && body.team_blocked === true) flag = "team_blocked \xB7 ";
        else if (info.ok && body.api_key_blocked === true) flag = "api_key_blocked \xB7 ";
      } catch {
      }
      throw new Error(flag + detail);
    }
    const fields = [{ key: "status", value: "active" }];
    const listed = models.body !== null && typeof models.body === "object" && Array.isArray(models.body.data) ? models.body.data.length : void 0;
    if (listed !== void 0) fields.push({ key: "modelCount", value: String(listed) });
    try {
      const info = await fetchJson("https://api.x.ai/v1/api-key", { headers });
      const body = info.body !== null && typeof info.body === "object" ? info.body : {};
      if (info.ok && typeof body.name === "string" && body.name.length > 0) fields.push({ key: "keyName", value: body.name });
    } catch {
    }
    return { fields, meters: [] };
  });
  adapters.set(chatgptProvider, async ({ key, ctx, account }) => {
    const billing = await deps.queryChatGptUsage(key, ctx, account?.ref);
    const fields = billing.plan === void 0 ? [] : [{ key: "plan", value: billing.plan }];
    return { fields, meters: billing.meters };
  });
  adapters.set(googleAgentProvider, async ({ account }) => deps.queryGoogleUsage(void 0, account?.ref));
  adapters.set("grok-build", async () => {
    throw new Error("grok usage: this CLI route cannot read the plan limit; retained the last cached reading");
  });
  for (const agentId of externalAgentIds) {
    adapters.set(agentId, async () => {
      throw new Error(`${agentId} usage: this CLI route cannot read the plan limit; local prompt/token accounting remains active`);
    });
  }
  const KEYLESS_BALANCE_KINDS = /* @__PURE__ */ new Set([googleAgentProvider, "grok-build", ...externalAgentIds]);
  const probeProviderBalance = async (input) => {
    const adapter = adapters.get(balanceKindFor(input.provider));
    if (adapter === void 0) throw new Error(`no balance probe for route "${input.provider?.id ?? ""}"`);
    return adapter(input);
  };
  let lastBalanceProbeAt = 0;
  let lastBalanceProbeFailed = false;
  let balanceProbeRunning = false;
  const hasAdapter = (kind) => adapters.has(kind);
  const hasUnprobedAccount = (config) => {
    for (const provider of deps.usageProviders(config)) {
      if (!adapters.has(balanceKindFor(provider))) continue;
      for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
        if (typeof account?.ref !== "string" || account.ref.length === 0) continue;
        const entry = deps.ledger.getBalance(usageKey(provider.id, account.ref));
        if (entry === void 0 || entry.version !== BALANCE_SHAPE_VERSION) return true;
      }
    }
    return false;
  };
  const refreshBalances = async (ctx, config) => {
    const credentials = deps.optionalService(ctx, "credentials");
    let probed = 0;
    lastBalanceProbeFailed = false;
    for (const provider of deps.usageProviders(config)) {
      const kind = balanceKindFor(provider);
      if (!adapters.has(kind)) continue;
      for (const account of Array.isArray(provider.accounts) ? provider.accounts : []) {
        if (typeof account?.ref !== "string" || account.ref.length === 0) continue;
        const key = usageKey(provider.id, account.ref);
        const startedAt = Date.now();
        let outcome;
        try {
          let value = "";
          if (!KEYLESS_BALANCE_KINDS.has(kind)) {
            const resolved = credentials !== void 0 && typeof credentials.resolve === "function" ? await credentials.resolve(account.ref) : void 0;
            value = typeof resolved?.value === "string" ? resolved.value : "";
            if (value.length === 0) throw new Error(`credential "${account.ref}" is not configured`);
          }
          const result = await probeProviderBalance({ key: value, provider, account, ctx });
          outcome = { kind, ok: true, version: BALANCE_SHAPE_VERSION, fetchedAt: Date.now(), fields: result.fields ?? [], meters: result.meters ?? [], error: void 0 };
        } catch (error) {
          lastBalanceProbeFailed = true;
          outcome = failedBalanceRecord(kind, deps.ledger.getBalance(key), deps.messageOf(error));
        }
        deps.ledger.setBalance(key, outcome);
        if (outcome.ok) deps.ledger.clearRecoveredQuotaError(provider.id, account.ref, startedAt, outcome, probeShowsQuotaRecovery);
        probed += 1;
      }
    }
    deps.ledger.markDirty();
    lastBalanceProbeAt = Date.now();
    return probed;
  };
  const maybeRefreshBalances = (ctx, config) => {
    if (balanceProbeRunning) return void 0;
    const missing = hasUnprobedAccount(config);
    const wait = lastBalanceProbeFailed ? BALANCE_RETRY_MS : BALANCE_STALE_MS;
    if (Date.now() - lastBalanceProbeAt < wait && !missing) return void 0;
    balanceProbeRunning = true;
    const round = refreshBalances(ctx, config).then(() => {
      lastBalanceProbeAt = Date.now();
      deps.ledger.save();
    }).catch((error) => deps.warn(ctx, "balance probe failed", error)).finally(() => {
      balanceProbeRunning = false;
    });
    return missing ? round : void 0;
  };
  const testAccountKey = async (ctx, config, providerId, ref) => {
    const provider = deps.configuredProviders(config).find((candidate) => candidate.id === providerId);
    if (provider === void 0) return { supported: false, reason: "unknown-provider" };
    const accounts = (Array.isArray(provider.accounts) ? provider.accounts : []).filter((candidate) => typeof candidate?.ref === "string" && candidate.ref.length > 0);
    const wanted = ref ?? deps.currentRef(ctx, provider);
    const account = accounts.find((candidate) => candidate.ref === wanted) ?? accounts[0];
    if (account === void 0) return { supported: false, reason: "unknown-account" };
    const kind = balanceKindFor(provider);
    if (!adapters.has(kind)) return { supported: false, reason: "no-probe", kind };
    const key = usageKey(provider.id, account.ref);
    const startedAt = Date.now();
    const record = (ok, fields, meters, error) => {
      const outcome = ok ? { kind, ok: true, version: BALANCE_SHAPE_VERSION, fetchedAt: Date.now(), fields, meters, error } : failedBalanceRecord(kind, deps.ledger.getBalance(key), error);
      deps.ledger.setBalance(key, outcome);
      if (ok) deps.ledger.clearRecoveredQuotaError(provider.id, account.ref, startedAt, outcome, probeShowsQuotaRecovery);
      deps.ledger.markDirty();
      deps.ledger.save();
    };
    const credentials = deps.optionalService(ctx, "credentials");
    let value = "";
    try {
      const resolved = typeof credentials?.resolve === "function" ? await credentials.resolve(account.ref) : void 0;
      value = typeof resolved?.value === "string" ? resolved.value : "";
    } catch {
      value = "";
    }
    if (value.length === 0) {
      const error = `credential "${account.ref}" is not configured`;
      record(false, [], [], error);
      return { supported: true, ok: false, ref: account.ref, error };
    }
    try {
      const result = await probeProviderBalance({ key: value, provider, account, ctx });
      record(true, result.fields ?? [], result.meters ?? [], void 0);
      return { supported: true, ok: true, ref: account.ref };
    } catch (error) {
      const message = deps.messageOf(error).slice(0, 300);
      record(false, [], [], message);
      return { supported: true, ok: false, ref: account.ref, error: message };
    }
  };
  return { hasAdapter, testAccountKey, hasUnprobedAccount, maybeRefreshBalances, refreshBalances };
}
export {
  BALANCE_KIND_BY_ROUTE,
  BALANCE_RETRY_MS,
  BALANCE_SHAPE_VERSION,
  BALANCE_STALE_MS,
  balanceKindFor,
  cachedBalanceReading,
  createBalanceProbeService,
  failedBalanceRecord,
  probeShowsQuotaRecovery
};
