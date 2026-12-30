import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJsonSync } from "../core/fs-atomic.js";
import { resolveHostDshHome } from "../core/paths.js";
const MAX_MODELS_PER_ACCOUNT = 64;
const USAGE_RETENTION_DAYS = 90;
function usageKey(providerId, ref) {
  return `${providerId}::${ref}`;
}
function localDay(at = Date.now()) {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
function normalizeModelId(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length === 0 ? "" : trimmed.slice(0, 120);
}
function emptyModelStats(withActivity) {
  return withActivity ? { requests: 0, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, lastUsedAt: 0 } : { requests: 0, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}
function normalizeModelStats(raw, withActivity) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return void 0;
  const stats = {
    requests: count(raw.requests),
    failures: count(raw.failures),
    input: count(raw.input),
    output: count(raw.output),
    cacheRead: count(raw.cacheRead),
    cacheWrite: count(raw.cacheWrite)
  };
  if (withActivity) {
    stats.reasoning = count(raw.reasoning);
    stats.lastUsedAt = typeof raw.lastUsedAt === "number" && Number.isFinite(raw.lastUsedAt) ? raw.lastUsedAt : 0;
  }
  return stats;
}
function trimModelMap(models, withActivity) {
  const entries = Object.entries(models);
  if (entries.length <= MAX_MODELS_PER_ACCOUNT) return models;
  const ranked = entries.map(([id, stats], index) => ({ id, stats, index }));
  ranked.sort((left, right) => {
    const leftActive = withActivity ? Number(left.stats.lastUsedAt) || 0 : 0;
    const rightActive = withActivity ? Number(right.stats.lastUsedAt) || 0 : 0;
    if (rightActive !== leftActive) return rightActive - leftActive;
    const byRequests = count(right.stats.requests) - count(left.stats.requests);
    if (byRequests !== 0) return byRequests;
    return right.index - left.index;
  });
  return Object.fromEntries(ranked.slice(0, MAX_MODELS_PER_ACCOUNT).map((entry) => [entry.id, entry.stats]));
}
function normalizeModelsMap(raw, withActivity) {
  const models = {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return models;
  for (const [rawId, rawStats] of Object.entries(raw)) {
    const id = normalizeModelId(rawId);
    if (id.length === 0) continue;
    const stats = normalizeModelStats(rawStats, withActivity);
    if (stats === void 0) continue;
    const existing = models[id];
    if (existing === void 0) {
      models[id] = stats;
      continue;
    }
    for (const field of ["requests", "failures", "input", "output", "cacheRead", "cacheWrite"]) {
      existing[field] += stats[field];
    }
    if (withActivity) {
      existing.reasoning += stats.reasoning;
      existing.lastUsedAt = Math.max(existing.lastUsedAt, stats.lastUsedAt);
    }
  }
  return trimModelMap(models, withActivity);
}
function ensureModels(container) {
  if (container.models === null || typeof container.models !== "object" || Array.isArray(container.models)) {
    container.models = {};
  }
  return container.models;
}
function ensureModelStats(models, modelId, withActivity) {
  const stats = normalizeModelStats(models[modelId], withActivity) ?? emptyModelStats(withActivity);
  models[modelId] = stats;
  return stats;
}
function trimContainerModels(container, withActivity) {
  if (container === null || container === void 0 || typeof container !== "object") return;
  const models = container.models;
  if (models !== null && typeof models === "object" && !Array.isArray(models) && Object.keys(models).length > MAX_MODELS_PER_ACCOUNT) {
    container.models = trimModelMap(models, withActivity);
  }
}
class UsageLedger {
  accounts = {};
  balances = {};
  updatedAt = 0;
  dirty = false;
  options;
  constructor(options = {}) {
    this.options = options;
  }
  /** Absolute path of the persisted ledger; reads process.env dynamically unless env was passed. */
  usageFile() {
    const env = this.options.env ?? process.env;
    return join(resolveHostDshHome(env), "storages", "provider-accounts", "usage.json");
  }
  /** Trim the ledger to the retention window and normalize every row. */
  prune() {
    const cutoff = Date.now() - USAGE_RETENTION_DAYS * 864e5;
    const accounts = {};
    for (const [key, raw] of Object.entries(this.accounts)) {
      if (raw === null || typeof raw !== "object") continue;
      const row = {
        providerId: typeof raw.providerId === "string" ? raw.providerId : "",
        ref: typeof raw.ref === "string" ? raw.ref : "",
        requests: count(raw.requests),
        failures: count(raw.failures),
        switches: count(raw.switches),
        input: count(raw.input),
        output: count(raw.output),
        cacheRead: count(raw.cacheRead),
        cacheWrite: count(raw.cacheWrite),
        reasoning: count(raw.reasoning),
        lastUsedAt: typeof raw.lastUsedAt === "number" ? raw.lastUsedAt : 0,
        lastError: raw.lastError !== null && typeof raw.lastError === "object" ? { code: String(raw.lastError.code ?? ""), message: String(raw.lastError.message ?? "").slice(0, 300), at: count(raw.lastError.at) } : void 0,
        days: {}
      };
      if (row.providerId.length === 0 || row.ref.length === 0) continue;
      for (const [day, bucket] of Object.entries(raw.days ?? {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || bucket === null || typeof bucket !== "object") continue;
        if (Date.parse(`${day}T00:00:00`) < cutoff) continue;
        const dayBucket = {
          requests: count(bucket.requests),
          failures: count(bucket.failures),
          input: count(bucket.input),
          output: count(bucket.output),
          cacheRead: count(bucket.cacheRead),
          cacheWrite: count(bucket.cacheWrite)
        };
        const dayModels = normalizeModelsMap(bucket.models, false);
        if (Object.keys(dayModels).length > 0) dayBucket.models = dayModels;
        row.days[day] = dayBucket;
      }
      row.models = normalizeModelsMap(raw.models, true);
      accounts[key] = row;
    }
    this.accounts = accounts;
    const balances = {};
    for (const [key, raw] of Object.entries(this.balances)) {
      if (raw === null || typeof raw !== "object") continue;
      const fetchedAt = typeof raw.fetchedAt === "number" ? raw.fetchedAt : 0;
      if (fetchedAt < cutoff) continue;
      balances[key] = {
        kind: String(raw.kind ?? ""),
        ok: raw.ok === true,
        // Keep the shape version: dropping it here makes every entry look outdated
        // after a restart, which would re-probe on every single usage read.
        version: typeof raw.version === "number" && Number.isFinite(raw.version) ? raw.version : 0,
        fetchedAt,
        fields: Array.isArray(raw.fields) ? raw.fields.filter((field) => field !== null && typeof field === "object").slice(0, 16).map((field) => ({ key: String(field.key ?? ""), value: String(field.value ?? "") })) : [],
        meters: Array.isArray(raw.meters) ? raw.meters.filter((meter) => meter !== null && typeof meter === "object").slice(0, 8).map((meter) => ({
          id: String(meter.id ?? ""),
          label: typeof meter.label === "string" && meter.label.trim().length > 0 ? meter.label.trim().slice(0, 120) : void 0,
          percent: typeof meter.percent === "number" && Number.isFinite(meter.percent) ? Math.min(100, Math.max(0, meter.percent)) : void 0,
          usedUSD: typeof meter.usedUSD === "number" && Number.isFinite(meter.usedUSD) ? meter.usedUSD : void 0,
          limitUSD: typeof meter.limitUSD === "number" && Number.isFinite(meter.limitUSD) ? meter.limitUSD : void 0,
          resetsAt: typeof meter.resetsAt === "string" ? meter.resetsAt : void 0,
          status: typeof meter.status === "string" ? meter.status : void 0
        })) : [],
        ...raw.ok !== true && raw.stale === true ? { stale: true, ...typeof raw.lastOkAt === "number" && Number.isFinite(raw.lastOkAt) ? { lastOkAt: raw.lastOkAt } : {} } : {},
        error: raw.ok === true ? void 0 : String(raw.error ?? "").slice(0, 300)
      };
    }
    this.balances = balances;
  }
  /** Load the persisted ledger; a missing or unreadable file starts empty. */
  load() {
    try {
      const parsed = JSON.parse(readFileSync(this.usageFile(), "utf8"));
      if (parsed !== null && typeof parsed === "object") {
        this.accounts = parsed.accounts !== null && typeof parsed.accounts === "object" ? parsed.accounts : {};
        this.balances = parsed.balances !== null && typeof parsed.balances === "object" ? parsed.balances : {};
        this.updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0;
      }
    } catch {
    }
    this.prune();
  }
  /** Flush the ledger to disk when it changed; accounting must never throw into a request. */
  save() {
    if (!this.dirty) return false;
    try {
      this.prune();
      this.updatedAt = Date.now();
      const ok = atomicWriteJsonSync(this.usageFile(), { version: 1, ...this.getState() }, { trailingNewline: false });
      if (!ok) return false;
      this.dirty = false;
      return true;
    } catch {
      return false;
    }
  }
  /** One ledger row, created on first use. */
  row(providerId, ref) {
    const key = usageKey(providerId, ref);
    let row = this.accounts[key];
    if (row === void 0) {
      row = {
        providerId,
        ref,
        requests: 0,
        failures: 0,
        switches: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        lastUsedAt: 0,
        days: {},
        models: {}
      };
      this.accounts[key] = row;
    }
    if (row.days === void 0 || row.days === null || typeof row.days !== "object") row.days = {};
    if (row.models === void 0 || row.models === null || typeof row.models !== "object" || Array.isArray(row.models)) {
      row.models = {};
    } else {
      trimContainerModels(row, true);
    }
    return row;
  }
  /** Today's bucket of one ledger row. */
  day(row, at = Date.now()) {
    const day = localDay(at);
    let bucket = row.days[day];
    if (bucket === void 0) {
      bucket = { requests: 0, failures: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      row.days[day] = bucket;
    }
    if (Object.prototype.hasOwnProperty.call(bucket, "models")) {
      const models = bucket.models;
      if (models === null || typeof models !== "object" || Array.isArray(models) || Object.keys(models).length === 0) {
        delete bucket.models;
      } else {
        trimContainerModels(bucket, false);
      }
    }
    return bucket;
  }
  /** Record the start of one model attempt for an account. */
  recordAttempt(providerId, ref, model) {
    const row = this.row(providerId, ref);
    const now = Date.now();
    row.requests += 1;
    row.lastUsedAt = now;
    const bucket = this.day(row, now);
    bucket.requests += 1;
    const modelId = normalizeModelId(model);
    if (modelId.length > 0) {
      const rowModel = ensureModelStats(ensureModels(row), modelId, true);
      rowModel.requests += 1;
      rowModel.lastUsedAt = now;
      trimContainerModels(row, true);
      const dayModel = ensureModelStats(ensureModels(bucket), modelId, false);
      dayModel.requests += 1;
      trimContainerModels(bucket, false);
    }
    this.dirty = true;
  }
  /**
   * Record one settled attempt's token usage and terminal failure, if any.
   * A non-error finish proves the account just answered, so it clears the
   * sticky availability marker while keeping the historical failure counters.
   */
  recordOutcome(providerId, ref, tokenUsage, failure, completed = false, model) {
    const row = this.row(providerId, ref);
    const now = Date.now();
    const modelId = normalizeModelId(model);
    let bucket;
    let rowModel;
    let dayModel;
    let touchedModel = false;
    if (tokenUsage !== null && typeof tokenUsage === "object") {
      const input = count(tokenUsage.inputTokens);
      const output = count(tokenUsage.outputTokens);
      const cacheRead = count(tokenUsage.cacheReadTokens);
      const cacheWrite = count(tokenUsage.cacheWriteTokens);
      const reasoning = count(tokenUsage.reasoningTokens);
      row.input += input;
      row.output += output;
      row.cacheRead += cacheRead;
      row.cacheWrite += cacheWrite;
      row.reasoning += reasoning;
      bucket = this.day(row, now);
      bucket.input += input;
      bucket.output += output;
      bucket.cacheRead = count(bucket.cacheRead) + cacheRead;
      bucket.cacheWrite = count(bucket.cacheWrite) + cacheWrite;
      if (modelId.length > 0) {
        rowModel = ensureModelStats(ensureModels(row), modelId, true);
        rowModel.input += input;
        rowModel.output += output;
        rowModel.cacheRead += cacheRead;
        rowModel.cacheWrite += cacheWrite;
        rowModel.reasoning += reasoning;
        rowModel.lastUsedAt = now;
        dayModel = ensureModelStats(ensureModels(bucket), modelId, false);
        dayModel.input += input;
        dayModel.output += output;
        dayModel.cacheRead += cacheRead;
        dayModel.cacheWrite += cacheWrite;
        touchedModel = true;
      }
    }
    if (failure !== null && typeof failure === "object") {
      row.failures += 1;
      bucket = bucket ?? this.day(row, now);
      bucket.failures += 1;
      row.lastError = {
        code: typeof failure.code === "string" ? failure.code : "",
        message: typeof failure.message === "string" ? failure.message.slice(0, 300) : "",
        at: now
      };
      if (modelId.length > 0) {
        rowModel = rowModel ?? ensureModelStats(ensureModels(row), modelId, true);
        rowModel.failures += 1;
        rowModel.lastUsedAt = now;
        dayModel = dayModel ?? ensureModelStats(ensureModels(bucket), modelId, false);
        dayModel.failures += 1;
        touchedModel = true;
      }
    } else if (completed === true && row.lastError !== null && row.lastError !== void 0) {
      row.lastError = null;
    }
    if (modelId.length > 0 && touchedModel) {
      trimContainerModels(row, true);
      if (bucket !== void 0) trimContainerModels(bucket, false);
    }
    this.dirty = true;
  }
  /** Record that failover handed one request from `fromRef` to `toRef`. */
  recordSwitch(providerId, fromRef, toRef, failure) {
    if (typeof fromRef === "string" && fromRef.length > 0) {
      const row = this.row(providerId, fromRef);
      row.switches += 1;
      if (failure !== null && typeof failure === "object") {
        row.lastError = {
          code: typeof failure.code === "string" ? failure.code : "",
          message: typeof failure.message === "string" ? failure.message.slice(0, 300) : "",
          at: Date.now()
        };
      }
    }
    if (typeof toRef === "string" && toRef.length > 0) this.row(providerId, toRef);
    this.dirty = true;
  }
  /** Drain the ACP usage spool into this ledger. */
  drainAcpEvents(drainFn, dispatchFn) {
    let drained = 0;
    const sink = {
      attempt: (providerId, ref, model) => this.recordAttempt(providerId, ref, model),
      outcome: (providerId, ref, usage, failure, completed, model) => this.recordOutcome(providerId, ref, usage, failure, completed, model)
    };
    for (const event of drainFn()) {
      if (dispatchFn(event, sink)) drained += 1;
    }
    return drained;
  }
  /**
   * Clear a quota/rate-limit marker only when a probe started after that failure
   * and now proves the service recovered.
   */
  clearRecoveredQuotaError(providerId, ref, startedAt, outcome, isRecoveryFn) {
    if (!isRecoveryFn(outcome)) return false;
    const row = this.accounts[usageKey(providerId, ref)];
    const error = row?.lastError;
    if (row === void 0 || error === null || typeof error !== "object") return false;
    const code = typeof error.code === "string" ? error.code.trim().toUpperCase() : "";
    if (!QUOTA_FAILURE_CODES.has(code)) return false;
    if (Number(error.at) >= startedAt) return false;
    row.lastError = null;
    this.dirty = true;
    return true;
  }
  getBalance(key) {
    return this.balances[key];
  }
  setBalance(key, entry) {
    this.balances[key] = entry;
    this.dirty = true;
  }
  getState() {
    return { accounts: this.accounts, balances: this.balances, updatedAt: this.updatedAt };
  }
  isDirty() {
    return this.dirty;
  }
  markDirty() {
    this.dirty = true;
  }
}
const QUOTA_FAILURE_CODES = /* @__PURE__ */ new Set(["QUOTA", "RATE_LIMIT", "RATE_LIMITED"]);
function createUsageLedger(options) {
  return new UsageLedger(options);
}
export {
  MAX_MODELS_PER_ACCOUNT,
  USAGE_RETENTION_DAYS,
  UsageLedger,
  count,
  createUsageLedger,
  localDay,
  normalizeModelId,
  usageKey
};
