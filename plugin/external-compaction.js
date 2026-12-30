import {
  EXTERNAL_AGENT_PROVIDER_IDS,
  externalAgentOverrideEnabled,
  normalizeCompaction
} from "./compaction.js";
const AGY_COMPACTION_ENV = "AGY_CLI_AUTO_COMPACT_OVERRIDE";
const GROK_COMPACTION_ENV = "GROK_AUTO_COMPACT_THRESHOLD_PERCENT";
const EXTERNAL_AGENT_PROVIDERS = EXTERNAL_AGENT_PROVIDER_IDS;
const MAX_AGENT_PROVIDER_OVERRIDES = EXTERNAL_AGENT_PROVIDERS.length;
let policySource;
const listeners = /* @__PURE__ */ new Set();
function read(value) {
  let current = value;
  if (typeof current === "function") return current();
  if (current !== null && typeof current === "object" && typeof current.get === "function") current = current.get();
  return current;
}
function activePolicy(raw = policySource) {
  const value = read(raw);
  if (value === null || typeof value !== "object" || value.configured !== true) return void 0;
  try {
    return normalizeCompaction(value);
  } catch {
    return void 0;
  }
}
function normalizeAgentProviderOverrides(raw) {
  const value = read(raw);
  if (!Array.isArray(value)) return Object.freeze([]);
  const seen = /* @__PURE__ */ new Set();
  const rows = [];
  for (const item of value) {
    if (rows.length >= MAX_AGENT_PROVIDER_OVERRIDES) break;
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const provider = typeof item.provider === "string" ? item.provider.trim() : "";
    const thresholdPercent = item.thresholdPercent;
    if (!EXTERNAL_AGENT_PROVIDERS.includes(provider) || seen.has(provider)) continue;
    if (item.mode === "tokens") continue;
    if (!Number.isInteger(thresholdPercent) || thresholdPercent < 1 || thresholdPercent > 100) continue;
    seen.add(provider);
    rows.push(Object.freeze({ provider, thresholdPercent }));
  }
  return Object.freeze(rows);
}
function providerOverride(provider, raw) {
  const value = read(raw);
  if (value === null || typeof value !== "object") return void 0;
  return normalizeAgentProviderOverrides(value.agentProviderOverrides).find((entry) => entry.provider === provider);
}
function bindExternalCompactionPolicy(source) {
  policySource = source;
}
function subscribeExternalCompaction(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notifyExternalCompactionChanged() {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
    }
  }
}
function scheduleOutsideHotReload(ctx, task, delay) {
  const start = () => setTimeout(task, delay);
  const executing = ctx?.get?.("hmr")?.executing;
  return typeof executing?.exit === "function" ? executing.exit(start) : start();
}
function antigravityCompactionValue(raw = policySource) {
  const policy = activePolicy(raw);
  if (policy === void 0 || !externalAgentOverrideEnabled(raw, "google-ai-plan")) return "";
  const percent = providerOverride("google-ai-plan", raw)?.thresholdPercent ?? policy.thresholdPercent;
  return `${percent}%`;
}
function grokCompactionValue(raw = policySource) {
  const policy = activePolicy(raw);
  if (policy === void 0 || !externalAgentOverrideEnabled(raw, "grok-build")) return void 0;
  return String(providerOverride("grok-build", raw)?.thresholdPercent ?? policy.thresholdPercent);
}
function withExternalCompaction(env, raw = policySource) {
  const grok = grokCompactionValue(raw);
  return { ...env, [GROK_COMPACTION_ENV]: grok ?? "" };
}
function childCompactionEnv(env, name) {
  const next = { ...env };
  if (typeof next[name] !== "string" || next[name].trim().length === 0) delete next[name];
  return next;
}
export {
  AGY_COMPACTION_ENV,
  EXTERNAL_AGENT_PROVIDERS,
  GROK_COMPACTION_ENV,
  MAX_AGENT_PROVIDER_OVERRIDES,
  antigravityCompactionValue,
  bindExternalCompactionPolicy,
  childCompactionEnv,
  grokCompactionValue,
  normalizeAgentProviderOverrides,
  notifyExternalCompactionChanged,
  scheduleOutsideHotReload,
  subscribeExternalCompaction,
  withExternalCompaction
};
