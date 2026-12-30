import { join } from "node:path";
const ACCOUNT_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const FORBIDDEN_AGENT_PROVIDER_IDS = Object.freeze(["claude", "claude-acp", "claude-code", "anthropic-claude"]);
const CUSTOM_AGENT_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const CLAUDE_GUARD_PATTERN = /claude|anthropic/i;
const CUSTOM_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CUSTOM_FORBIDDEN_ENV_KEYS = /* @__PURE__ */ new Set([
  "dsh_home",
  "path",
  "systemroot",
  "comspec",
  "dsh_provider_hub_usage_provider",
  "dsh_provider_hub_usage_ref",
  "dsh_provider_hub_usage_spool"
]);
function isClaudeAgentContent(value) {
  const values = Array.isArray(value) ? [...value, value.join(" "), value.join("")] : [String(value ?? "")];
  return values.some((item) => CLAUDE_GUARD_PATTERN.test(String(item ?? "")));
}
function assertNoClaudeAgentContent(field, value) {
  if (isClaudeAgentContent(value)) {
    throw new Error(`\u81EA\u5B9A\u4E49 Agent \u7684 ${field} \u4E0D\u5F97\u5305\u542B Claude/Anthropic \u76F8\u5173\u5185\u5BB9\uFF08MITNC-1.0\uFF09`);
  }
}
function isReservedCustomAgentId(providerId) {
  const key = typeof providerId === "string" ? providerId.trim().toLowerCase() : "";
  if (!key) return false;
  if (key === "grok" || key === "grok-build" || key.startsWith("grok-")) return true;
  if (key === "google-ai-plan" || key === "antigravity" || key === "kimi") return true;
  if (key.startsWith("acp-")) return true;
  return EXTERNAL_AGENT_IDS.includes(key);
}
function deriveCustomAgentName(command) {
  const raw = typeof command === "string" ? command.trim() : "";
  if (!raw) return "";
  const base = raw.split(/[\\/]/).pop() ?? "";
  const trimmed = base.replace(/\.(?:exe|cmd|bat|com|ps1|sh|mjs|cjs|js)$/i, "").trim().slice(0, 80);
  return trimmed || raw.slice(0, 80);
}
function customAgentIdSlug(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function truncateCustomAgentIdBase(value, maxLength = 26) {
  return String(value ?? "").slice(0, maxLength).replace(/-+$/g, "");
}
function deriveCustomAgentId(name, command, store) {
  const nameSlug = customAgentIdSlug(typeof name === "string" ? name : "");
  const commandSlug = customAgentIdSlug(deriveCustomAgentName(command));
  const slug = nameSlug.length >= 2 ? nameSlug : commandSlug;
  let base;
  if (!slug) {
    base = "custom-agent";
  } else if (slug.length < 2 || !/^[a-z]/.test(slug)) {
    base = `custom-${slug}`;
  } else {
    base = slug;
  }
  base = truncateCustomAgentIdBase(base);
  if (!base || base.length < 2 || !/^[a-z]/.test(base)) base = "custom-agent";
  if (isReservedCustomAgentId(base)) base = truncateCustomAgentIdBase(`custom-${base}`);
  const providers = store?.providers !== null && typeof store?.providers === "object" && !Array.isArray(store?.providers) ? store.providers : {};
  const available = (candidate2) => CUSTOM_AGENT_ID_PATTERN.test(candidate2) && !isReservedCustomAgentId(candidate2) && !Object.prototype.hasOwnProperty.call(providers, candidate2);
  let candidate = base;
  if (isReservedCustomAgentId(candidate) || !CUSTOM_AGENT_ID_PATTERN.test(candidate)) {
    candidate = "custom-agent";
  }
  for (let suffixNumber = 2; !available(candidate); suffixNumber += 1) {
    const suffix = `-${suffixNumber}`;
    const head = truncateCustomAgentIdBase(base, 32 - suffix.length);
    candidate = `${head || "custom-agent"}${suffix}`;
  }
  return candidate;
}
function parseCustomAcpArgs(value) {
  if (value === void 0 || value === null) return [];
  if (Array.isArray(value)) {
    if (!value.every((item) => typeof item === "string")) throw new Error("acpArgs \u5FC5\u987B\u4E3A\u5B57\u7B26\u4E32\u6570\u7EC4");
    return [...value];
  }
  if (typeof value !== "string") throw new Error("acpArgs \u5FC5\u987B\u4E3A\u5B57\u7B26\u4E32\u6216\u5B57\u7B26\u4E32\u6570\u7EC4");
  const args = [];
  let current = "";
  let started = false;
  let quote = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quote.length > 0) {
      if (char === quote) {
        quote = "";
        continue;
      }
      if (char === "\\" && quote === '"' && (value[index + 1] === '"' || value[index + 1] === "\\")) {
        current += value[index + 1];
        index += 1;
        started = true;
        continue;
      }
      current += char;
      started = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        args.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    if (char === "\\" && index + 1 < value.length && (value[index + 1] === '"' || value[index + 1] === "'" || /\s/.test(value[index + 1]))) {
      current += value[index + 1];
      index += 1;
      started = true;
      continue;
    }
    current += char;
    started = true;
  }
  if (quote.length > 0) throw new Error("acpArgs \u5F15\u53F7\u672A\u95ED\u5408");
  if (started) args.push(current);
  return args;
}
function normalizeCustomStaticEnv(value) {
  if (value === void 0 || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("staticEnv \u5FC5\u987B\u4E3A Record<string, string>");
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!CUSTOM_ENV_NAME_PATTERN.test(key)) throw new Error(`staticEnv \u73AF\u5883\u53D8\u91CF\u540D\u65E0\u6548\uFF1A${key}`);
    if (CUSTOM_FORBIDDEN_ENV_KEYS.has(key.toLowerCase())) throw new Error(`staticEnv \u4E0D\u5F97\u8986\u76D6\u4FDD\u7559\u73AF\u5883\u53D8\u91CF\uFF1A${key}`);
    if (typeof raw !== "string") throw new Error(`staticEnv \u73AF\u5883\u53D8\u91CF\u503C\u5FC5\u987B\u4E3A\u5B57\u7B26\u4E32\uFF1A${key}`);
    out[key] = raw;
  }
  return out;
}
function normalizeCustomIsolation(modeValue, envValue) {
  const rawMode = modeValue === void 0 || modeValue === null ? "" : String(modeValue).trim();
  const mode = rawMode === "" ? "home-full" : rawMode;
  if (!["home-full", "home", "env", "none"].includes(mode)) throw new Error("isolationMode \u4EC5\u652F\u6301 none\u3001home \u6216 env\uFF0C\u6216\u7EDF\u4E00\u7684 home-full \u6A21\u5F0F");
  if (mode !== "env") return { mode, envVar: "" };
  const envVar = typeof envValue === "string" ? envValue.trim() : "";
  if (!CUSTOM_ENV_NAME_PATTERN.test(envVar)) throw new Error("isolationEnv \u5FC5\u987B\u4E3A\u6709\u6548\u7684\u73AF\u5883\u53D8\u91CF\u540D");
  if (CUSTOM_FORBIDDEN_ENV_KEYS.has(envVar.toLowerCase())) throw new Error(`isolationEnv \u4E0D\u5F97\u4F7F\u7528\u4FDD\u7559\u73AF\u5883\u53D8\u91CF\uFF1A${envVar}`);
  return { mode, envVar };
}
function validateCustomAgentFields(input, { forTest = false } = {}) {
  const rawName = typeof input?.name === "string" ? input.name.trim() : "";
  const rawCommand = typeof input?.command === "string" ? input.command.trim() : "";
  if (!forTest) {
    if (rawName.length < 1 || rawName.length > 80) throw new Error("\u81EA\u5B9A\u4E49 Agent \u540D\u79F0\u5FC5\u987B\u4E3A 1\u201380 \u4E2A\u5B57\u7B26");
  }
  if (!rawCommand) throw new Error("\u81EA\u5B9A\u4E49 Agent \u547D\u4EE4\u4E0D\u80FD\u4E3A\u7A7A");
  if (rawCommand.length > 500) throw new Error("\u81EA\u5B9A\u4E49 Agent \u547D\u4EE4\u957F\u5EA6\u4E0D\u80FD\u8D85\u8FC7 500 \u4E2A\u5B57\u7B26");
  assertNoClaudeAgentContent("name", rawName);
  assertNoClaudeAgentContent("command", rawCommand);
  if (input?.acpArgs !== void 0 && input?.acpArgs !== null) assertNoClaudeAgentContent("acpArgs", input.acpArgs);
  const acpArgs = parseCustomAcpArgs(input?.acpArgs);
  assertNoClaudeAgentContent("acpArgs", acpArgs);
  const staticEnv = normalizeCustomStaticEnv(input?.staticEnv);
  if (forTest) {
    return { name: rawName || "custom-test", command: rawCommand, acpArgs, staticEnv };
  }
  const isolationEnv = input?.isolationEnv === void 0 || input?.isolationEnv === null ? "" : input.isolationEnv;
  const isolation = normalizeCustomIsolation(input?.isolationMode, isolationEnv);
  const summary = typeof input?.summary === "string" ? input.summary.trim().slice(0, 500) : "";
  const loginCommandText = typeof input?.loginCommandText === "string" ? input.loginCommandText.trim() : "";
  return {
    name: rawName,
    command: rawCommand,
    acpArgs,
    staticEnv,
    isolation,
    isolationMode: isolation.mode,
    isolationEnv: isolation.envVar,
    summary,
    loginCommandText
  };
}
function normalizeLoadedCustomProvider(id, entry) {
  if (!entry || typeof entry !== "object" || entry.custom !== true) return void 0;
  if (!CUSTOM_AGENT_ID_PATTERN.test(id) || isReservedCustomAgentId(id) || isClaudeAgentContent(id)) return void 0;
  try {
    const command = typeof entry.command === "string" ? entry.command.trim() : "";
    const name = typeof entry.name === "string" && entry.name.trim().length > 0 ? entry.name.trim() : id;
    if (!command) return void 0;
    if (name.length > 80) return void 0;
    const fields = validateCustomAgentFields({
      name,
      command,
      acpArgs: entry.acpArgs,
      staticEnv: entry.staticEnv,
      isolationMode: entry.isolation?.mode,
      isolationEnv: entry.isolation?.envVar,
      summary: entry.summary,
      loginCommandText: entry.loginCommandText
    });
    return {
      custom: true,
      enabled: entry.enabled !== false,
      name: fields.name,
      summary: fields.summary,
      command: fields.command,
      acpArgs: fields.acpArgs,
      staticEnv: fields.staticEnv,
      loginCommandText: fields.loginCommandText,
      isolation: fields.isolation,
      dismissedHost: entry.dismissedHost === true,
      loadBalance: entry.loadBalance === true
    };
  } catch {
    return void 0;
  }
}
const EXTERNAL_AGENT_SPECS = Object.freeze([
  Object.freeze({
    id: "github-copilot",
    name: "GitHub Copilot",
    catalogId: "github-copilot-cli",
    executables: Object.freeze(["copilot"]),
    acpArgs: Object.freeze(["--acp", "--stdio"]),
    npxPackage: "@github/copilot",
    npxArgs: Object.freeze(["--acp", "--stdio"]),
    loginCli: Object.freeze(["copilot"]),
    loginArgs: Object.freeze(["login", "--device-code"]),
    loginCommandText: "copilot login --device-code",
    loginFlow: Object.freeze({
      strategy: "cli-device",
      autoOpensBrowser: false,
      args: Object.freeze(["login", "--device-code"]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "env", envVar: "COPILOT_HOME", defaultSubdir: ".copilot", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(["config.json", "hosts.json", "auth.json"]),
    identityKind: "copilot",
    staticEnv: Object.freeze({}),
    summary: "GitHub \u5B98\u65B9 Copilot CLI\uFF08GitHub Copilot \u8BA2\u9605\u8BA4\u8BC1\uFF0C\u652F\u6301 COPILOT_HOME \u591A\u8D26\u53F7\u9694\u79BB\u4E0E\u539F\u751F ACP\uFF09\u3002"
  }),
  Object.freeze({
    id: "codebuddy",
    name: "CodeBuddy / WorkBuddy Code",
    catalogId: "codebuddy-code",
    runtime: "codebuddy",
    executables: Object.freeze(["codebuddy", "codebuddy-code"]),
    acpArgs: Object.freeze(["--acp"]),
    npxPackage: "@tencent-ai/codebuddy-code",
    npxArgs: Object.freeze(["--acp"]),
    loginCli: Object.freeze(["codebuddy", "codebuddy-code"]),
    loginArgs: Object.freeze([]),
    loginCommandText: "codebuddy",
    acpAuthMethods: Object.freeze([
      Object.freeze({ id: "internal", label: "\u5FAE\u4FE1\u767B\u5F55\uFF08\u4E2D\u56FD\u7AD9\uFF09" }),
      Object.freeze({ id: "external", label: "Google / GitHub\uFF08\u56FD\u9645\u7AD9\uFF09" }),
      Object.freeze({ id: "iOA", label: "iOA \u767B\u5F55" }),
      Object.freeze({ id: "selfhosted", label: "\u4F01\u4E1A\u57DF\u540D\u767B\u5F55" })
    ]),
    loginFlow: Object.freeze({
      strategy: "acp-auth",
      autoOpensBrowser: true,
      args: Object.freeze([]),
      methods: Object.freeze([
        Object.freeze({ id: "internal", label: "\u5FAE\u4FE1\u767B\u5F55\uFF08\u4E2D\u56FD\u7AD9\uFF09", strategy: "acp-auth", autoOpensBrowser: true }),
        Object.freeze({ id: "external", label: "Google / GitHub\uFF08\u56FD\u9645\u7AD9\uFF09", strategy: "acp-auth", autoOpensBrowser: true }),
        Object.freeze({ id: "iOA", label: "iOA \u767B\u5F55", strategy: "acp-auth", autoOpensBrowser: true }),
        Object.freeze({ id: "selfhosted", label: "\u4F01\u4E1A\u57DF\u540D\u767B\u5F55", strategy: "acp-auth", autoOpensBrowser: true })
      ])
    }),
    isolation: Object.freeze({ mode: "env-home", envVar: "CODEBUDDY_CONFIG_DIR", defaultSubdir: ".codebuddy", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(["settings.json", "auth.json"]),
    identityKind: "generic",
    staticEnv: Object.freeze({}),
    summary: "\u817E\u8BAF\u4E91\u5B98\u65B9 CodeBuddy / WorkBuddy Code CLI\uFF08WorkBuddy Code CLI \u4E0E CodeBuddy \u5171\u7528 codebuddy --acp \u5165\u53E3\uFF0C\u652F\u6301\u4E2D\u56FD\u7AD9/\u56FD\u9645\u7AD9\u767B\u5F55\u3001\u540C\u4F1A\u8BDD\u5207\u6362\u6A21\u578B\u4E0E\u539F\u751F ACP\uFF09\u3002"
  }),
  Object.freeze({
    id: "kiro",
    name: "Kiro CLI",
    catalogId: "kiro",
    executables: Object.freeze(["kiro-cli", "kiro"]),
    acpArgs: Object.freeze(["acp", "--agent-engine=v3"]),
    loginCli: Object.freeze(["kiro-cli", "kiro"]),
    loginArgs: Object.freeze(["login"]),
    loginCommandText: "kiro-cli login",
    loginFlow: Object.freeze({
      strategy: "cli-browser",
      autoOpensBrowser: true,
      args: Object.freeze(["login"]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "env", envVar: "KIRO_HOME", defaultSubdir: ".kiro", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(["auth.db", "data.sqlite3"]),
    identityKind: "generic",
    staticEnv: Object.freeze({}),
    summary: "AWS \u5B98\u65B9 Kiro CLI\uFF08AWS Builder ID / SSO \u8BA2\u9605\uFF0C\u652F\u6301 KIRO_HOME \u591A\u8D26\u53F7\u9694\u79BB\u4E0E\u539F\u751F ACP\uFF09\u3002"
  }),
  Object.freeze({
    id: "devin",
    name: "Devin CLI",
    catalogId: "devin",
    runtime: "devin",
    executables: Object.freeze(["devin"]),
    acpArgs: Object.freeze(["acp"]),
    loginCli: Object.freeze(["devin"]),
    loginArgs: Object.freeze(["auth", "login"]),
    loginCommandText: "devin auth login",
    loginFlow: Object.freeze({
      strategy: "cli-browser",
      autoOpensBrowser: true,
      args: Object.freeze(["auth", "login"]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "xdg-data", envVar: "XDG_DATA_HOME", winEnvVar: "APPDATA", defaultSubdir: ".local/share/devin", markerPrefix: "devin", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(["credentials.toml"]),
    identityKind: "generic",
    staticEnv: Object.freeze({}),
    summary: "Cognition \u5B98\u65B9 Devin CLI\uFF08Devin \u8BA2\u9605\u8BA4\u8BC1\uFF0C\u652F\u6301\u51ED\u8BC1\u76EE\u5F55\u9694\u79BB\u4E0E\u539F\u751F ACP\uFF09\u3002"
  }),
  Object.freeze({
    id: "qoder",
    name: "Qoder CLI",
    catalogId: "qoder",
    executables: Object.freeze(["qodercli", "qoderclicn"]),
    acpArgs: Object.freeze(["--acp"]),
    npxPackage: "@qoder-ai/qodercli",
    npxArgs: Object.freeze(["--acp"]),
    loginCli: Object.freeze(["qodercli", "qoderclicn"]),
    loginArgs: Object.freeze(["login"]),
    loginCommandText: "qodercli login",
    loginFlow: Object.freeze({
      strategy: "cli-browser",
      autoOpensBrowser: true,
      args: Object.freeze(["login"]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "home", defaultSubdir: ".qoder", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze([".qoder/auth.json", "auth.json"]),
    identityKind: "generic",
    staticEnv: Object.freeze({}),
    summary: "Qoder \u5B98\u65B9 CLI\uFF08\u56FD\u9645\u7248 qodercli / \u4E2D\u56FD\u7248 qoderclicn\uFF0C\u652F\u6301\u539F\u751F ACP\uFF09\u3002"
  }),
  Object.freeze({
    id: "auggie",
    name: "Auggie CLI",
    catalogId: "auggie",
    executables: Object.freeze(["auggie"]),
    acpArgs: Object.freeze(["--acp"]),
    npxPackage: "@augmentcode/auggie",
    npxArgs: Object.freeze(["--acp"]),
    loginCli: Object.freeze(["auggie"]),
    loginArgs: Object.freeze(["auth", "login"]),
    loginCommandText: "auggie auth login",
    loginFlow: Object.freeze({
      strategy: "cli-browser",
      autoOpensBrowser: true,
      args: Object.freeze(["auth", "login"]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "home", defaultSubdir: ".augment", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze([".augment/session.json", ".augment/auth.json"]),
    identityKind: "generic",
    staticEnv: Object.freeze({ AUGMENT_DISABLE_AUTO_UPDATE: "1" }),
    summary: "Augment Code \u5B98\u65B9 Auggie CLI\uFF08Augment \u8BA2\u9605\u4E0E\u4E0A\u4E0B\u6587\u5F15\u64CE\uFF0C\u652F\u6301\u539F\u751F ACP\uFF09\u3002"
  }),
  Object.freeze({
    id: "amp",
    name: "Amp",
    catalogId: "amp-acp",
    executables: Object.freeze(["amp-acp"]),
    acpArgs: Object.freeze([]),
    loginCli: Object.freeze(["amp"]),
    loginArgs: Object.freeze(["login"]),
    loginCommandText: "amp login",
    loginFlow: Object.freeze({
      strategy: "cli-browser",
      autoOpensBrowser: true,
      args: Object.freeze(["login"]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "xdg-data", envVar: "XDG_DATA_HOME", defaultSubdir: ".local/share/amp", markerPrefix: "amp", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze(["secrets.json"]),
    identityKind: "generic",
    staticEnv: Object.freeze({}),
    summary: "Sourcegraph \u5B98\u65B9 Amp CLI \u4E0E amp-acp\uFF08Amp \u8BA2\u9605\u8BA4\u8BC1\uFF0C\u652F\u6301 XDG_DATA_HOME \u8D26\u53F7\u9694\u79BB\uFF09\u3002"
  }),
  Object.freeze({
    id: "factory-droid",
    name: "Factory Droid",
    catalogId: "factory-droid",
    executables: Object.freeze(["droid"]),
    acpArgs: Object.freeze(["exec", "--output-format", "acp-daemon"]),
    npxPackage: "droid",
    npxArgs: Object.freeze(["exec", "--output-format", "acp-daemon"]),
    loginCli: Object.freeze(["droid"]),
    loginArgs: Object.freeze(["login"]),
    loginCommandText: "droid login",
    loginFlow: Object.freeze({
      strategy: "cli-device",
      autoOpensBrowser: true,
      args: Object.freeze(["login"]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "home", defaultSubdir: ".factory", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze([".factory/auth.json", ".factory/config.json"]),
    identityKind: "generic",
    staticEnv: Object.freeze({ DROID_DISABLE_AUTO_UPDATE: "true", FACTORY_DROID_AUTO_UPDATE_ENABLED: "false" }),
    summary: "Factory AI \u5B98\u65B9 Droid CLI\uFF08Factory \u8BA2\u9605\u8BA4\u8BC1\uFF0C\u901A\u8FC7 acp-daemon \u539F\u751F\u63A5\u5165\uFF09\u3002"
  }),
  Object.freeze({
    id: "junie",
    name: "JetBrains Junie",
    catalogId: "junie",
    executables: Object.freeze(["junie"]),
    acpArgs: Object.freeze(["--acp=true"]),
    loginCli: Object.freeze(["junie"]),
    loginArgs: Object.freeze([]),
    loginCommandText: "junie",
    loginFlow: Object.freeze({
      strategy: "cli-interactive",
      autoOpensBrowser: false,
      args: Object.freeze([]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "home", defaultSubdir: ".junie", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze([".junie/auth.json", ".junie/config.json"]),
    identityKind: "generic",
    staticEnv: Object.freeze({}),
    summary: "JetBrains \u5B98\u65B9 Junie CLI\uFF08JetBrains AI \u8BA2\u9605\u8BA4\u8BC1\uFF0C\u901A\u8FC7 --acp=true \u539F\u751F\u63A5\u5165\uFF09\u3002"
  }),
  Object.freeze({
    id: "muse-code",
    name: "Muse Code",
    catalogId: "muse-code",
    executables: Object.freeze(["muse", "muse-code"]),
    acpArgs: Object.freeze(["acp"]),
    loginCli: Object.freeze(["muse", "muse-code"]),
    loginArgs: Object.freeze(["login"]),
    loginCommandText: "muse login",
    loginFlow: Object.freeze({
      strategy: "cli-device",
      autoOpensBrowser: false,
      args: Object.freeze(["login"]),
      methods: Object.freeze([])
    }),
    isolation: Object.freeze({ mode: "home-xdg-config", defaultSubdir: ".config/muse", supportsIsolatedAccounts: true }),
    authMarkers: Object.freeze([".config/muse/auth.json", "muse/auth.json", ".muse/auth.json", ".muse/config.json"]),
    identityKind: "generic",
    staticEnv: Object.freeze({ MUSE_EXPERIMENTAL_ACP: "on" }),
    summary: "Meta \u5B98\u65B9 Muse Code CLI\uFF08Muse Spark \u4E13\u5C5E Agent\uFF0C\u901A\u8FC7 MUSE_EXPERIMENTAL_ACP=on \u539F\u751F\u63A5\u5165\uFF09\u3002"
  })
]);
const EXTERNAL_AGENT_IDS = Object.freeze(EXTERNAL_AGENT_SPECS.map((spec) => spec.id));
const SPEC_MAP = new Map(EXTERNAL_AGENT_SPECS.map((spec) => [spec.id, spec]));
function externalAgentSpec(providerId) {
  if (typeof providerId !== "string") return void 0;
  const key = providerId.trim().toLowerCase();
  if (FORBIDDEN_AGENT_PROVIDER_IDS.includes(key)) return void 0;
  return SPEC_MAP.get(key);
}
function customSpecFromEntry(id, entry) {
  const key = typeof id === "string" ? id.trim().toLowerCase() : "";
  const raw = entry !== null && typeof entry === "object" ? entry : {};
  const rawIso = raw.isolation !== null && typeof raw.isolation === "object" ? raw.isolation : {};
  const mode = ["home-full", "home", "env", "none"].includes(rawIso.mode) ? rawIso.mode : "home-full";
  const envVar = mode === "env" && typeof rawIso.envVar === "string" ? rawIso.envVar.trim() : "";
  const supportsIsolatedAccounts = mode === "home-full" || mode === "home" || mode === "env" && envVar.length > 0;
  const acpArgs = Array.isArray(raw.acpArgs) ? raw.acpArgs.filter((item) => typeof item === "string") : [];
  const staticEnv = raw.staticEnv !== null && typeof raw.staticEnv === "object" && !Array.isArray(raw.staticEnv) ? Object.fromEntries(Object.entries(raw.staticEnv).filter(([, value]) => typeof value === "string")) : {};
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  const name = typeof raw.name === "string" && raw.name.trim().length > 0 ? raw.name.trim() : key;
  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  const loginCommandText = typeof raw.loginCommandText === "string" ? raw.loginCommandText.trim() : "";
  return {
    id: key,
    name,
    catalogId: key,
    runtime: "",
    custom: true,
    command,
    executables: Object.freeze([command || key]),
    acpArgs: Object.freeze(acpArgs),
    staticEnv: Object.freeze(staticEnv),
    loginCli: Object.freeze([]),
    loginArgs: Object.freeze([]),
    loginCommandText,
    loginFlow: Object.freeze({ strategy: "cli-interactive", autoOpensBrowser: false, args: Object.freeze([]), methods: Object.freeze([]) }),
    isolation: Object.freeze({ mode, envVar: mode === "env" ? envVar : "", supportsIsolatedAccounts }),
    authMarkers: Object.freeze([]),
    identityKind: "generic",
    summary
  };
}
function listAllExternalAgentSpecs(store) {
  const specs = [...EXTERNAL_AGENT_SPECS];
  const seen = new Set(specs.map((spec) => spec.id));
  const providers = store?.providers !== null && typeof store?.providers === "object" && !Array.isArray(store?.providers) ? store.providers : {};
  for (const [id, entry] of Object.entries(providers)) {
    if (!entry || typeof entry !== "object" || entry.custom !== true) continue;
    const key = typeof id === "string" ? id.trim() : "";
    if (!CUSTOM_AGENT_ID_PATTERN.test(key) || seen.has(key) || isReservedCustomAgentId(key) || isClaudeAgentContent(key)) continue;
    if (isClaudeAgentContent(entry.name ?? "") || isClaudeAgentContent(entry.command ?? "") || isClaudeAgentContent(entry.acpArgs ?? [])) continue;
    seen.add(key);
    specs.push(customSpecFromEntry(key, entry));
  }
  return specs;
}
function assertAllowedExternalAgent(providerId, store) {
  const key = typeof providerId === "string" ? providerId.trim().toLowerCase() : "";
  if (FORBIDDEN_AGENT_PROVIDER_IDS.includes(key)) {
    throw new Error(`Agent Provider "${key}" is permanently unsupported in Provider Hub`);
  }
  const spec = SPEC_MAP.get(key);
  if (spec !== void 0) return spec;
  const entry = store?.providers !== null && typeof store?.providers === "object" && !Array.isArray(store?.providers) ? store.providers[key] : void 0;
  if (entry?.custom === true && CUSTOM_AGENT_ID_PATTERN.test(key) && !isReservedCustomAgentId(key) && !isClaudeAgentContent(key)) {
    if (isClaudeAgentContent(entry.name ?? "") || isClaudeAgentContent(entry.command ?? "") || isClaudeAgentContent(entry.acpArgs ?? [])) {
      throw new Error("\u81EA\u5B9A\u4E49 Agent \u4E0D\u5F97\u5305\u542B Claude/Anthropic \u76F8\u5173\u5185\u5BB9\uFF08MITNC-1.0\uFF09");
    }
    return customSpecFromEntry(key, entry);
  }
  throw new Error(`\u672A\u77E5\u5916\u90E8 Agent \u63D0\u4F9B\u5546\uFF1A${providerId}`);
}
function usageRefForExternalAccount(providerId, accountId) {
  const prefix = String(providerId).replace(/[^a-z0-9]+/gi, "_").toUpperCase();
  const suffix = String(accountId || "system").replace(/[^a-z0-9]+/gi, "_").toUpperCase();
  return `${prefix}_AGENT_${suffix}`;
}
function routeKeyForExternalAccount(providerId, accountId, isActive) {
  if (isActive) return providerId;
  const slug = String(accountId || "account").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "account";
  return slug.startsWith(`${providerId}-`) ? slug : `${providerId}-${slug}`;
}
function isSyncedExternalAccount(account) {
  return Boolean(account) && (account.source === "synced" || account.system === true || !account.home);
}
function isAutoSyncedLabel(label, id) {
  return !label || label === "\u672C\u673A\u767B\u5F55" || label === "\u7CFB\u7EDF\u767B\u5F55" || label === id;
}
function accountIsolationEnv(spec, account, platform = process.platform) {
  if (!account || isSyncedExternalAccount(account)) return {};
  const home = account.home;
  const iso = spec?.isolation;
  if (!iso) return {};
  if (iso.mode === "home-full") {
    const out = {
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      XDG_CACHE_HOME: join(home, ".cache")
    };
    if (platform === "win32") {
      out.APPDATA = join(home, "AppData", "Roaming");
      out.LOCALAPPDATA = join(home, "AppData", "Local");
    }
    return out;
  }
  if (iso.mode === "env" && iso.envVar) {
    return { [iso.envVar]: home };
  }
  if (iso.mode === "env-home" && iso.envVar) {
    const out = { [iso.envVar]: home, HOME: home, USERPROFILE: home };
    if (platform === "win32") {
      out.LOCALAPPDATA = join(home, "AppData", "Local");
      out.APPDATA = join(home, "AppData", "Roaming");
    }
    return out;
  }
  if (iso.mode === "xdg-data") {
    const out = { XDG_DATA_HOME: home };
    if (platform === "win32" && iso.winEnvVar) out[iso.winEnvVar] = home;
    return out;
  }
  if (iso.mode === "home") {
    return { HOME: home, USERPROFILE: home };
  }
  if (iso.mode === "home-xdg-config") {
    return { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config") };
  }
  return {};
}
function accountLoginHint(spec, account, platform = process.platform) {
  const base = spec.loginCommandText || spec.id;
  const isoEnv = accountIsolationEnv(spec, account, platform);
  const entries = Object.entries(isoEnv);
  if (entries.length === 0) return base;
  if (platform === "win32") {
    return `${entries.map(([k, v]) => `set "${k}=${v}"`).join(" && ")} && ${base}`;
  }
  return `${entries.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(" ")} ${base}`;
}
export {
  ACCOUNT_ID_PATTERN,
  CUSTOM_AGENT_ID_PATTERN,
  EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_SPECS,
  FORBIDDEN_AGENT_PROVIDER_IDS,
  accountIsolationEnv,
  accountLoginHint,
  assertAllowedExternalAgent,
  assertNoClaudeAgentContent,
  customSpecFromEntry,
  deriveCustomAgentId,
  deriveCustomAgentName,
  externalAgentSpec,
  isAutoSyncedLabel,
  isClaudeAgentContent,
  isReservedCustomAgentId,
  isSyncedExternalAccount,
  listAllExternalAgentSpecs,
  normalizeLoadedCustomProvider,
  routeKeyForExternalAccount,
  usageRefForExternalAccount,
  validateCustomAgentFields
};
