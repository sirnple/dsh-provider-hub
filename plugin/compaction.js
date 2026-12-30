const COMPACTION_DEFAULTS = Object.freeze({
  thresholdPercent: 80,
  providerOverrides: Object.freeze([])
});
const MAX_PROVIDER_OVERRIDES = 64;
const EXTERNAL_AGENT_PROVIDER_IDS = Object.freeze(["google-ai-plan", "grok-build"]);
const MAX_EXTERNAL_AGENT_OVERRIDES = EXTERNAL_AGENT_PROVIDER_IDS.length;
const ENGINE_BASE = Symbol.for("dsh-provider-hub.compaction.base");
const ENGINE_NATIVE = Symbol.for("dsh-provider-hub.compaction.native");
const ENGINE_SETTINGS = Symbol.for("dsh-provider-hub.compaction.settings");
function read(value) {
  let current = value;
  if (typeof current === "function") return current();
  if (current !== null && typeof current === "object" && typeof current.get === "function") current = current.get();
  return current;
}
function validatePercent(percent) {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new RangeError("thresholdPercent must be an integer from 1 to 100");
  }
  return percent;
}
function normalizeProviderOverrides(raw) {
  const value = read(raw);
  if (!Array.isArray(value)) return COMPACTION_DEFAULTS.providerOverrides;
  const seen = /* @__PURE__ */ new Set();
  const rows = [];
  for (const item of value) {
    if (rows.length >= MAX_PROVIDER_OVERRIDES) break;
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const provider = typeof item.provider === "string" ? item.provider.trim() : "";
    const thresholdPercent = item.thresholdPercent;
    if (!provider || provider.length > 256 || seen.has(provider)) continue;
    if (!Number.isInteger(thresholdPercent) || thresholdPercent < 1 || thresholdPercent > 100) continue;
    seen.add(provider);
    rows.push(Object.freeze({ provider, thresholdPercent }));
  }
  return Object.freeze(rows);
}
function normalizeExternalAgentOverrideEnabled(raw) {
  const value = read(raw);
  if (!Array.isArray(value)) return Object.freeze([]);
  const seen = /* @__PURE__ */ new Set();
  const rows = [];
  for (const item of value) {
    if (rows.length >= MAX_EXTERNAL_AGENT_OVERRIDES) break;
    if (typeof item !== "string") continue;
    const provider = item.trim();
    if (!EXTERNAL_AGENT_PROVIDER_IDS.includes(provider) || seen.has(provider)) continue;
    seen.add(provider);
    rows.push(provider);
  }
  return Object.freeze(rows);
}
function externalAgentOverrideEnabled(raw, provider) {
  const value = read(raw);
  if (value === null || typeof value !== "object" || value.configured !== true) return false;
  return normalizeExternalAgentOverrideEnabled(value.agentProviderOverrideEnabled).includes(provider);
}
function externalAgentKeyForProvider(provider) {
  if (provider === "acp-google-ai-plan") return "google-ai-plan";
  if (provider === "acp-grok" || provider === "acp-grok-build" || provider.startsWith("acp-grok-")) return "grok-build";
  return void 0;
}
function normalizeCompaction(raw) {
  const value = read(raw) ?? {};
  return Object.freeze({
    thresholdPercent: validatePercent(read(value.thresholdPercent) ?? COMPACTION_DEFAULTS.thresholdPercent),
    providerOverrides: normalizeProviderOverrides(value.providerOverrides)
  });
}
function hasLegacyCompactionFields(raw) {
  const value = read(raw);
  if (value === null || typeof value !== "object") return false;
  if ("mode" in value || "thresholdTokens" in value || "modelOverrides" in value) return true;
  return Array.isArray(value.agentProviderOverrides) && value.agentProviderOverrides.some(
    (entry) => entry !== null && typeof entry === "object" && ("mode" in entry || "thresholdTokens" in entry)
  );
}
function withRatio(policy, inherited, ratio) {
  const next = { ...policy, thresholdRatio: ratio };
  const tailRatio = Math.min(policy.retainRatio ?? inherited.retainRatio ?? 0.16, ratio / 5);
  delete next.retainTokens;
  next.retainRatio = tailRatio;
  return next;
}
function controlledConfig(base, percent) {
  const ratio = validatePercent(percent) / 100;
  return Object.freeze({
    ...withRatio(base, base, ratio),
    modelPolicies: Object.freeze(base.modelPolicies.map((policy) => Object.freeze(withRatio(policy, base, ratio))))
  });
}
function attachCompaction(engine, getSettings) {
  if (engine === null || typeof engine !== "object") return false;
  const descriptor = Object.getOwnPropertyDescriptor(engine, "config");
  if (!descriptor?.configurable) return false;
  let base = engine[ENGINE_BASE] ?? descriptor.value;
  if (base === void 0 && typeof descriptor.get === "function") {
    try {
      base = descriptor.get.call(engine);
    } catch {
      return false;
    }
  }
  const native = engine[ENGINE_NATIVE] ?? engine.compactPressure;
  if (!base || !Object.isFrozen(base) || !Number.isFinite(base.thresholdRatio) || !Array.isArray(base.modelPolicies) || typeof native !== "function") return false;
  if (engine[ENGINE_BASE] === void 0)
    Object.defineProperty(engine, ENGINE_BASE, { value: base, configurable: false, enumerable: false, writable: false });
  if (engine[ENGINE_NATIVE] === void 0)
    Object.defineProperty(engine, ENGINE_NATIVE, { value: native, configurable: false, enumerable: false, writable: false });
  let settingsBox = engine[ENGINE_SETTINGS];
  if (settingsBox === void 0) {
    settingsBox = { read: getSettings };
    Object.defineProperty(engine, ENGINE_SETTINGS, { value: settingsBox, configurable: false, enumerable: false, writable: false });
  } else {
    settingsBox.read = getSettings;
  }
  const resolved = /* @__PURE__ */ new Map();
  const configFor = (percent) => {
    let value = resolved.get(percent);
    if (value === void 0) {
      value = controlledConfig(base, percent);
      resolved.set(percent, value);
    }
    return value;
  };
  const settingsOf = () => {
    try {
      const ownRaw = read(settingsBox.read?.());
      if (ownRaw !== void 0 && ownRaw !== null && ownRaw.configured === true) return normalizeCompaction(ownRaw);
      const external = engine.ctx?.get?.("compactControl");
      const percent = typeof external?.percent === "function" ? external.percent() : void 0;
      if (percent !== void 0) return normalizeCompaction({ thresholdPercent: percent });
    } catch {
    }
    return void 0;
  };
  Object.defineProperty(engine, "config", {
    configurable: descriptor.configurable,
    enumerable: descriptor.enumerable,
    get() {
      const settings = settingsOf();
      return settings === void 0 ? base : configFor(settings.thresholdPercent);
    }
  });
  engine.compactPressure = async function compactPressureWithProviderPercent(agent, header, signal, force) {
    const provider = typeof header?.config?.provider === "string" ? header.config.provider.trim() : "";
    const externalAgent = externalAgentKeyForProvider(provider);
    if (externalAgent !== void 0) {
      let ownRaw;
      try {
        ownRaw = read(settingsBox.read?.());
      } catch {
        ownRaw = void 0;
      }
      if (!externalAgentOverrideEnabled(ownRaw, externalAgent)) return null;
    }
    const settings = settingsOf();
    if (settings === void 0) return native.call(engine, agent, header, signal, force);
    const override = settings.providerOverrides.find((entry) => entry.provider === provider);
    if (override === void 0) return native.call(engine, agent, header, signal, force);
    const scoped = Object.create(engine);
    Object.defineProperty(scoped, "config", { value: configFor(override.thresholdPercent), enumerable: true, configurable: true });
    return native.call(scoped, agent, header, signal, force);
  };
  return true;
}
function detachCompaction(engine, getSettings) {
  const settingsBox = engine?.[ENGINE_SETTINGS];
  if (settingsBox?.read === getSettings) settingsBox.read = () => void 0;
}
function installCompaction(ctx, config, warn = () => {
}) {
  let active = true;
  let EngineClass;
  const attachments = /* @__PURE__ */ new Map();
  const attach = (engine) => {
    const getSettings = () => active ? config?.compaction : void 0;
    if (!attachCompaction(engine, getSettings)) {
      warn("the native compaction engine does not expose a configurable pressure policy");
    } else attachments.set(engine, getSettings);
  };
  const disposeListener = ctx.on("internal/service", (name, engine) => {
    if (!active || name !== "compaction") return;
    if (EngineClass === void 0 ? typeof engine?.compactPressure === "function" : engine instanceof EngineClass) attach(engine);
  }, { global: true });
  void import("@deepseek-ai/dsh-compaction-basic").then((module) => {
    if (!active) return;
    EngineClass = module.default;
    if (typeof EngineClass !== "function") return;
    for (const fiber of ctx.registry?.get?.(EngineClass)?.fibers ?? []) {
      for (const service of fiber.provisions) {
        if (service.name === "compaction" && service.value instanceof EngineClass) attach(service.value);
      }
    }
  }).catch((error) => warn("compaction threshold integration is unavailable", error));
  return () => {
    active = false;
    for (const [engine, getSettings] of attachments) detachCompaction(engine, getSettings);
    attachments.clear();
    try {
      disposeListener?.();
    } catch {
    }
  };
}
export {
  COMPACTION_DEFAULTS,
  EXTERNAL_AGENT_PROVIDER_IDS,
  MAX_EXTERNAL_AGENT_OVERRIDES,
  MAX_PROVIDER_OVERRIDES,
  attachCompaction,
  controlledConfig,
  detachCompaction,
  externalAgentKeyForProvider,
  externalAgentOverrideEnabled,
  hasLegacyCompactionFields,
  installCompaction,
  normalizeCompaction,
  normalizeExternalAgentOverrideEnabled,
  normalizeProviderOverrides,
  validatePercent
};
