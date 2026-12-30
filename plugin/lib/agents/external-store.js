import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { atomicWriteJsonSync, removeDirIfEmpty } from "../core/fs-atomic.js";
import { resolveHostDshHome } from "../core/paths.js";
import * as accountLeasesModule from "../../account-leases.js";
import * as agentClientsModule from "../../agent-clients.js";
const accountLeases = accountLeasesModule;
const agentClients = agentClientsModule;
import {
  ACCOUNT_ID_PATTERN,
  CUSTOM_AGENT_ID_PATTERN,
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
  isReservedCustomAgentId,
  isSyncedExternalAccount,
  listAllExternalAgentSpecs,
  normalizeLoadedCustomProvider,
  usageRefForExternalAccount,
  validateCustomAgentFields
} from "./specs.js";
function externalAgentStatePath(env = process.env) {
  return join(resolveHostDshHome(env), "provider-external-agents.json");
}
function authRoot(env = process.env) {
  return join(resolveHostDshHome(env), "provider-agent-auth");
}
function defaultExternalAgentStore() {
  return { version: 1, providers: {}, managedRouteKeys: [] };
}
function syncHostExternalAccount(spec, entry, { env = process.env, platform = process.platform, force = false } = {}) {
  const probeAccount = { id: "host", source: "synced", system: false, home: "" };
  const auth = inspectExternalAccountAuth(spec, probeAccount, env, platform);
  if (auth.authPresent !== true) {
    return { changed: false, hostAuthPresent: false, hostSyncAvailable: false, synced: false };
  }
  const accounts = Array.isArray(entry.accounts) ? entry.accounts : entry.accounts = [];
  const existing = accounts.find((account) => isSyncedExternalAccount(account));
  if (existing !== void 0) {
    let changed = false;
    if (existing.source !== "synced") {
      existing.source = "synced";
      changed = true;
    }
    if (existing.system !== false) {
      existing.system = false;
      changed = true;
    }
    if (auth.publicLabel && isAutoSyncedLabel(existing.label, existing.id) && existing.label !== auth.publicLabel) {
      existing.label = auth.publicLabel;
      changed = true;
    }
    if (!entry.active || !accounts.some((account) => account.id === entry.active)) {
      entry.active = existing.id;
      changed = true;
    }
    return { changed, hostAuthPresent: true, hostSyncAvailable: false, synced: true, accountId: existing.id };
  }
  if (entry.dismissedHost === true && force !== true) {
    return { changed: false, hostAuthPresent: true, hostSyncAvailable: true, synced: false };
  }
  entry.dismissedHost = false;
  let id = "host";
  for (let suffix = 2; accounts.some((account) => account.id === id); suffix += 1) {
    id = `host-${suffix}`;
  }
  accounts.push({
    id,
    label: auth.publicLabel || "\u672C\u673A\u767B\u5F55",
    source: "synced",
    system: false,
    home: "",
    usageRef: usageRefForExternalAccount(spec.id, "system")
  });
  if (!entry.active || !accounts.some((account) => account.id === entry.active)) {
    entry.active = id;
  }
  return { changed: true, hostAuthPresent: true, hostSyncAvailable: false, synced: true, accountId: id };
}
function syncAllHostExternalAccounts(store, { env = process.env, platform = process.platform } = {}) {
  let changed = false;
  for (const spec of listAllExternalAgentSpecs(store)) {
    if (spec.custom === true) continue;
    const entry = store?.providers?.[spec.id];
    if (!entry || entry.enabled !== true) continue;
    const result = syncHostExternalAccount(spec, entry, { env, platform });
    if (result.changed) changed = true;
  }
  return { store, changed };
}
function loadExternalAgentStore(env = process.env, platform = process.platform) {
  try {
    const raw = JSON.parse(readFileSync(externalAgentStatePath(env), "utf8"));
    if (raw?.version !== 1 || raw.providers === null || typeof raw.providers !== "object" || Array.isArray(raw.providers)) {
      return defaultExternalAgentStore();
    }
    const providers = {};
    for (const [id, entry] of Object.entries(raw.providers)) {
      let spec = externalAgentSpec(id);
      let customEntry;
      if (spec === void 0 && entry !== null && typeof entry === "object" && entry.custom === true) {
        customEntry = normalizeLoadedCustomProvider(id, entry);
        if (customEntry === void 0) continue;
        spec = customSpecFromEntry(id, customEntry);
      }
      if (spec === void 0 || entry === null || typeof entry !== "object") continue;
      let remappedSystemActive = false;
      const accounts = [];
      for (const item of Array.isArray(entry.accounts) ? entry.accounts : []) {
        if (!item || typeof item !== "object" || typeof item.id !== "string" || item.id.length === 0) continue;
        const home = typeof item.home === "string" ? item.home.trim() : "";
        const rawLabel = typeof item.label === "string" ? item.label.trim() : "";
        const isLegacySystemPlaceholder = item.source === void 0 && (item.system === true || item.id === "system") && home.length === 0 && (rawLabel === "" || rawLabel === "\u7CFB\u7EDF\u767B\u5F55" || rawLabel === "system");
        if (isLegacySystemPlaceholder) {
          const hostAuth = inspectExternalAccountAuth(spec, { id: "host", source: "synced", system: false, home: "" }, env, platform);
          if (hostAuth.authPresent !== true) continue;
          accounts.push({
            id: "host",
            label: hostAuth.publicLabel || "\u672C\u673A\u767B\u5F55",
            source: "synced",
            system: false,
            home: "",
            usageRef: typeof item.usageRef === "string" && item.usageRef.length > 0 ? item.usageRef : usageRefForExternalAccount(spec.id, "system")
          });
          remappedSystemActive = true;
          continue;
        }
        const source = item.source === "synced" || item.source === "isolated" ? item.source : home.length > 0 ? "isolated" : "synced";
        accounts.push({
          id: item.id,
          label: rawLabel.length > 0 ? rawLabel.slice(0, 80) : source === "synced" ? "\u672C\u673A\u767B\u5F55" : item.id,
          source,
          system: false,
          home,
          usageRef: typeof item.usageRef === "string" && item.usageRef.length > 0 ? item.usageRef : usageRefForExternalAccount(spec.id, source === "synced" ? "system" : item.id),
          ...typeof item.identityKey === "string" && item.identityKey.trim().length > 0 ? { identityKey: item.identityKey.trim() } : {}
        });
      }
      const requestedActive = remappedSystemActive && entry.active === "system" ? "host" : entry.active;
      const activeId = accounts.length === 0 ? "" : typeof requestedActive === "string" && accounts.some((account) => account.id === requestedActive) ? requestedActive : accounts[0].id;
      providers[spec.id] = customEntry === void 0 ? {
        enabled: entry.enabled !== false,
        command: typeof entry.command === "string" ? entry.command.trim() : "",
        active: activeId,
        accounts,
        dismissedHost: entry.dismissedHost === true,
        loadBalance: entry.loadBalance === true
      } : {
        custom: true,
        enabled: customEntry.enabled,
        name: customEntry.name,
        summary: customEntry.summary,
        command: customEntry.command,
        acpArgs: customEntry.acpArgs,
        staticEnv: customEntry.staticEnv,
        loginCommandText: customEntry.loginCommandText,
        isolation: customEntry.isolation,
        active: activeId,
        accounts,
        dismissedHost: customEntry.dismissedHost,
        loadBalance: customEntry.loadBalance
      };
    }
    const managedRouteKeys = Array.isArray(raw.managedRouteKeys) ? raw.managedRouteKeys.filter((item) => typeof item === "string" && item.length > 0 && !FORBIDDEN_AGENT_PROVIDER_IDS.includes(item)) : [];
    return { version: 1, providers, managedRouteKeys };
  } catch {
    return defaultExternalAgentStore();
  }
}
function saveExternalAgentStore(store, env = process.env) {
  atomicWriteJsonSync(externalAgentStatePath(env), store, { throwOnError: true });
}
function isRegularFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}
function findExecutableOnHost(names, env = process.env, platform = process.platform) {
  const list = Array.isArray(names) ? names : [names];
  const pathDirs = String(env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const extraDirs = platform === "win32" ? [
    join(env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Links"),
    join(env.APPDATA || "", "npm"),
    join(homedir(), ".local", "bin")
  ] : [
    join(homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin"
  ];
  const dirs = [...new Set([...pathDirs, ...extraDirs].filter(Boolean))];
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const name of list) {
    if (typeof name !== "string" || name.length === 0) continue;
    if (isAbsolute(name) && isRegularFile(name)) return name;
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = name.endsWith(ext) ? join(dir, name) : join(dir, `${name}${ext}`);
        if (isRegularFile(candidate)) return candidate;
      }
    }
  }
  return void 0;
}
function resolveExternalAgentLaunch(spec, configuredCommand = "", env = process.env, platform = process.platform) {
  const custom = typeof configuredCommand === "string" ? configuredCommand.trim() : "";
  if (custom.length > 0) {
    return {
      command: custom,
      args: [...spec.acpArgs],
      source: "custom",
      cliPresent: isAbsolute(custom) ? isRegularFile(custom) : Boolean(findExecutableOnHost([custom], env, platform))
    };
  }
  const preference = agentClients.getClientSourcePreference(spec.id, { env, platform });
  const managed = agentClients.resolveManagedClientLaunch(spec.id, { env, platform });
  const managedLaunch = () => {
    if (managed.installed !== true) return void 0;
    return {
      command: managed.command,
      args: [...managed.argsPrefix ?? [], ...spec.acpArgs],
      source: "managed",
      cliPresent: true,
      managedVersion: managed.version,
      managedSlotId: managed.slotId,
      launchMode: managed.launchMode
    };
  };
  const systemLaunch = () => {
    const direct = findExecutableOnHost(spec.executables, env, platform);
    if (direct === void 0) return void 0;
    return {
      command: direct,
      args: [...spec.acpArgs],
      source: "binary",
      cliPresent: true
    };
  };
  const ordered = preference === "system" ? [systemLaunch, managedLaunch] : [managedLaunch, systemLaunch];
  for (const candidate of ordered) {
    const resolved = candidate();
    if (resolved !== void 0) return resolved;
  }
  if (typeof spec.npxPackage === "string" && spec.npxPackage.length > 0) {
    const npx = findExecutableOnHost(["npx"], env, platform);
    return {
      command: npx ?? (platform === "win32" ? "npx.cmd" : "npx"),
      args: ["-y", spec.npxPackage, ...spec.npxArgs ?? spec.acpArgs],
      source: "npx",
      cliPresent: npx !== void 0
    };
  }
  const fallback = spec.executables[0] ?? spec.id;
  return {
    command: platform === "win32" && !fallback.includes(".") ? `${fallback}.exe` : fallback,
    args: [...spec.acpArgs],
    source: "missing",
    cliPresent: false
  };
}
function ensureExternalAccountHome(spec, home, platform = process.platform) {
  mkdirSync(home, { recursive: true });
  if (spec.isolation?.markerPrefix) mkdirSync(join(home, spec.isolation.markerPrefix), { recursive: true });
  if (spec.isolation?.mode === "home-full") {
    mkdirSync(join(home, ".config"), { recursive: true });
    mkdirSync(join(home, ".local", "share"), { recursive: true });
    mkdirSync(join(home, ".cache"), { recursive: true });
    if (platform === "win32") {
      mkdirSync(join(home, "AppData", "Roaming"), { recursive: true });
      mkdirSync(join(home, "AppData", "Local"), { recursive: true });
    }
  }
  if (spec.id === "codebuddy" && platform === "win32") {
    mkdirSync(join(home, "AppData", "Local"), { recursive: true });
    mkdirSync(join(home, "AppData", "Roaming"), { recursive: true });
  }
}
function buildInteractiveLoginCommand(spec, launch, account, platform = process.platform) {
  if (!launch || launch.source !== "managed" && launch.source !== "custom") {
    return accountLoginHint(spec, account, platform);
  }
  const quote = (value) => `"${String(value ?? "").replace(/"/g, platform === "win32" ? '""' : '\\"')}"`;
  const envEntries = Object.entries(accountIsolationEnv(spec, account, platform));
  const envPrefix = platform === "win32" ? envEntries.map(([key, value]) => `set "${key}=${value}"`).join(" && ") : envEntries.map(([key, value]) => `${key}=${quote(value)}`).join(" ");
  const args = Array.isArray(launch.args) ? launch.args : [];
  const commandLine = [launch.command, ...args].map(quote).join(" ");
  if (platform === "win32") return envPrefix.length > 0 ? `${envPrefix} && ${commandLine}` : commandLine;
  return envPrefix.length > 0 ? `${envPrefix} ${commandLine}` : commandLine;
}
function defaultAccountDirectory(spec, env = process.env, platform = process.platform) {
  const iso = spec.isolation;
  if (!iso) return void 0;
  if ((iso.mode === "env" || iso.mode === "env-home") && iso.envVar && typeof env[iso.envVar] === "string" && env[iso.envVar].trim()) {
    return env[iso.envVar].trim();
  }
  if (iso.mode === "xdg-data" && platform === "win32" && iso.winEnvVar && env[iso.winEnvVar]) {
    return join(env[iso.winEnvVar], iso.markerPrefix || "");
  }
  if (iso.mode === "xdg-data" && env.XDG_DATA_HOME) {
    return join(env.XDG_DATA_HOME, iso.markerPrefix || "");
  }
  return iso.defaultSubdir ? join(homedir(), iso.defaultSubdir) : void 0;
}
function accountMarkerBase(spec, account, env = process.env, platform = process.platform) {
  if (!account || isSyncedExternalAccount(account)) {
    return defaultAccountDirectory(spec, env, platform);
  }
  const iso = spec.isolation;
  if (iso?.markerPrefix) return join(account.home, iso.markerPrefix);
  return account.home;
}
function codebuddyAuthDir(account, env = process.env, platform = process.platform) {
  const baseHome = !account || isSyncedExternalAccount(account) ? env.USERPROFILE || env.HOME || homedir() : account.home;
  if (!baseHome) return void 0;
  if (platform === "win32") return join(baseHome, "AppData", "Local", "CodeBuddyExtension", "Data", "Public", "auth");
  if (platform === "darwin") return join(baseHome, "Library", "Application Support", "CodeBuddyExtension", "Data", "Public", "auth");
  return join(baseHome, ".local", "share", "CodeBuddyExtension", "Data", "Public", "auth");
}
function publicText(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}
function publicObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function pickPublicField(records, keys) {
  for (const record of records) {
    if (!record) continue;
    for (const key of keys) {
      const value = publicText(record[key]);
      if (value.length > 0) return value;
    }
  }
  return "";
}
function buildPublicIdentity(records, { includeNick = false } = {}) {
  const uid = pickPublicField(records, ["userId", "user_id", "uid", "sub"]);
  const email = pickPublicField(records, ["email"]);
  const userName = pickPublicField(records, ["login", "username", "userName"]);
  const nick = includeNick ? pickPublicField(records, ["userNickname", "nickname"]) : "";
  const enterpriseName = includeNick ? pickPublicField(records, ["enterpriseName"]) : "";
  const identityKey = uid ? `uid:${uid}` : email ? `email:${email.toLowerCase()}` : userName ? `user:${userName.toLowerCase()}` : nick ? `nick:${nick.toLowerCase()}` : "";
  const publicLabel = nick || userName || email || enterpriseName || "";
  return {
    ...publicLabel ? { publicLabel: publicLabel.slice(0, 80) } : {},
    ...email ? { email } : {},
    ...identityKey ? { identityKey } : {}
  };
}
function extractCodeBuddyPublicIdentity(parsed) {
  const root = publicObject(parsed);
  if (!root) return {};
  const records = [
    root,
    publicObject(root.userInfo),
    publicObject(root.user),
    publicObject(root.account)
  ].filter(Boolean);
  return buildPublicIdentity(records, { includeNick: true });
}
function extractGenericPublicIdentity(parsed) {
  const root = publicObject(parsed);
  if (!root) return {};
  const records = [root, publicObject(root.user), publicObject(root.account)].filter(Boolean);
  return buildPublicIdentity(records, { includeNick: false });
}
function inspectExternalAccountAuth(spec, account, env = process.env, platform = process.platform) {
  if (spec?.custom === true) {
    if (isSyncedExternalAccount(account)) return { authPresent: true };
    const home = typeof account?.home === "string" ? account.home.trim() : "";
    if (!home) return { authPresent: false };
    try {
      return { authPresent: statSync(home).isDirectory() };
    } catch {
      return { authPresent: false };
    }
  }
  const baseDir = accountMarkerBase(spec, account, env, platform);
  if (!baseDir) return { authPresent: false };
  const markers = Array.isArray(spec.authMarkers) ? spec.authMarkers : [];
  let authPresent = false;
  for (const rel of markers) {
    const candidate = join(baseDir, rel);
    try {
      if (statSync(candidate).size > 0) {
        authPresent = true;
        break;
      }
    } catch {
    }
  }
  let publicIdentity = {};
  if (spec.id === "codebuddy") {
    const authDir = codebuddyAuthDir(account, env, platform);
    if (authDir) {
      try {
        const files = readdirSync(authDir);
        for (const name of files) {
          if (!/^[^.][^/\\]*\.info$/i.test(name)) continue;
          if (/\.\d{4}-\d{2}-\d{2}(?:[._-]\d+)*\.info$/i.test(name)) continue;
          if (files.some((entry) => entry === `${name}.logout` || entry === `${name.slice(0, -5)}.logout`)) continue;
          try {
            if (statSync(join(authDir, name)).size <= 0) continue;
            authPresent = true;
            if (!publicIdentity.identityKey) {
              try {
                const parsed = JSON.parse(readFileSync(join(authDir, name), "utf8"));
                const candidate = extractCodeBuddyPublicIdentity(parsed);
                if (candidate.identityKey || candidate.publicLabel || candidate.email) publicIdentity = candidate;
              } catch {
              }
            }
          } catch {
          }
        }
      } catch {
      }
    }
  }
  if (spec.identityKind === "copilot") {
    try {
      const parsed = JSON.parse(readFileSync(join(baseDir, "config.json"), "utf8"));
      const login = typeof parsed?.last_logged_in_user?.login === "string" ? parsed.last_logged_in_user.login.trim() : typeof parsed?.logged_in_users?.[0]?.login === "string" ? parsed.logged_in_users[0].login.trim() : "";
      if (login) {
        publicIdentity = { publicLabel: login, identityKey: `copilot:${login.toLowerCase()}` };
        authPresent = true;
      }
    } catch {
    }
  } else if (spec.id !== "codebuddy") {
    const candidates = [];
    for (const rel of markers) {
      if (!/\.json$/i.test(rel) || /(^|[\\/])secrets?\.json$/i.test(rel)) continue;
      try {
        const candidatePath = join(baseDir, rel);
        if (statSync(candidatePath).size <= 0) continue;
        const parsed = JSON.parse(readFileSync(candidatePath, "utf8"));
        const candidate = extractGenericPublicIdentity(parsed);
        if (candidate.identityKey || candidate.publicLabel || candidate.email) candidates.push(candidate);
      } catch {
      }
    }
    if (candidates.length > 0) {
      const rank = (candidate) => {
        const key = candidate.identityKey || "";
        if (key.startsWith("uid:")) return 4;
        if (key.startsWith("email:")) return 3;
        if (key.startsWith("user:")) return 2;
        if (key.startsWith("nick:")) return 1;
        return 0;
      };
      publicIdentity = candidates.reduce((best, candidate) => rank(candidate) > rank(best) ? candidate : best, candidates[0]);
    }
  }
  return {
    authPresent,
    ...publicIdentity.email ? { email: publicIdentity.email } : {},
    ...publicIdentity.publicLabel ? { publicLabel: publicIdentity.publicLabel } : {},
    ...publicIdentity.identityKey ? { identityKey: publicIdentity.identityKey } : {}
  };
}
function mutateExternalAgentStore(store, input, env = process.env, platform = process.platform) {
  const next = structuredClone(store);
  const action = input?.action;
  if (!next.providers || typeof next.providers !== "object" || Array.isArray(next.providers)) next.providers = {};
  if (action === "add-custom-provider") {
    const rawCommand = typeof input?.command === "string" ? input.command.trim() : "";
    if (input?.name !== void 0 && input?.name !== null && typeof input.name !== "string") {
      throw new Error("\u81EA\u5B9A\u4E49 Agent \u540D\u79F0\u5FC5\u987B\u4E3A 1\u201380 \u4E2A\u5B57\u7B26");
    }
    if (typeof input?.name === "string" && input.name.trim().length > 0) assertNoClaudeAgentContent("name", input.name);
    if (input?.command !== void 0 && input?.command !== null) assertNoClaudeAgentContent("command", input.command);
    if (input?.acpArgs !== void 0 && input?.acpArgs !== null) assertNoClaudeAgentContent("acpArgs", input.acpArgs);
    if (!rawCommand) throw new Error("\u81EA\u5B9A\u4E49 Agent \u547D\u4EE4\u4E0D\u80FD\u4E3A\u7A7A");
    if (rawCommand.length > 500) throw new Error("\u81EA\u5B9A\u4E49 Agent \u547D\u4EE4\u957F\u5EA6\u4E0D\u80FD\u8D85\u8FC7 500 \u4E2A\u5B57\u7B26");
    const rawId = input?.id !== void 0 && input?.id !== null ? input.id : input?.provider;
    if (rawId !== void 0 && rawId !== null && typeof rawId !== "string") {
      throw new Error(`\u81EA\u5B9A\u4E49 Agent ID \u5FC5\u987B\u5339\u914D ${CUSTOM_AGENT_ID_PATTERN}`);
    }
    const explicitId = typeof rawId === "string" ? rawId.trim() : "";
    if (explicitId) assertNoClaudeAgentContent("id", explicitId);
    const effectiveName = typeof input?.name === "string" && input.name.trim().length > 0 ? input.name.trim() : deriveCustomAgentName(rawCommand);
    let id;
    if (explicitId) {
      if (!CUSTOM_AGENT_ID_PATTERN.test(explicitId)) {
        throw new Error(`\u81EA\u5B9A\u4E49 Agent ID \u5FC5\u987B\u5339\u914D ${CUSTOM_AGENT_ID_PATTERN}`);
      }
      if (isReservedCustomAgentId(explicitId)) throw new Error(`\u81EA\u5B9A\u4E49 Agent ID "${explicitId}" \u4E0E\u4FDD\u7559\u6216\u5185\u7F6E\u63D0\u4F9B\u5546\u51B2\u7A81`);
      if (Object.prototype.hasOwnProperty.call(next.providers, explicitId)) throw new Error(`\u81EA\u5B9A\u4E49 Agent "${explicitId}" \u5DF2\u5B58\u5728`);
      id = explicitId;
    } else {
      id = deriveCustomAgentId(effectiveName, rawCommand, next);
    }
    const fields = validateCustomAgentFields({ ...input ?? {}, name: effectiveName });
    next.providers[id] = {
      custom: true,
      enabled: true,
      name: fields.name,
      summary: fields.summary,
      command: fields.command,
      acpArgs: fields.acpArgs,
      staticEnv: fields.staticEnv,
      loginCommandText: fields.loginCommandText,
      isolation: fields.isolation,
      active: "host",
      accounts: [{
        id: "host",
        label: "\u9ED8\u8BA4\u73AF\u5883",
        source: "synced",
        system: false,
        home: "",
        usageRef: usageRefForExternalAccount(id, "system")
      }],
      dismissedHost: false,
      loadBalance: false
    };
    return next;
  }
  if (action === "update-custom-provider") {
    const rawId = input?.provider !== void 0 && input?.provider !== null ? input.provider : input?.id;
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) throw new Error("\u7F3A\u5C11\u81EA\u5B9A\u4E49 Agent \u63D0\u4F9B\u5546 ID");
    assertNoClaudeAgentContent("id", id);
    if (!CUSTOM_AGENT_ID_PATTERN.test(id) || isReservedCustomAgentId(id)) {
      throw new Error(`\u81EA\u5B9A\u4E49 Agent ID "${id}" \u65E0\u6548\u6216\u4E0E\u4FDD\u7559\u63D0\u4F9B\u5546\u51B2\u7A81`);
    }
    const existing = next.providers[id];
    if (!existing || typeof existing !== "object" || existing.custom !== true) {
      throw new Error(`\u81EA\u5B9A\u4E49 Agent \u63D0\u4F9B\u5546\u4E0D\u5B58\u5728\uFF1A${id}`);
    }
    const currentSpec = customSpecFromEntry(id, existing);
    const storedIsolationMode = ["home-full", "home", "env", "none"].includes(existing.isolation?.mode) ? existing.isolation.mode : currentSpec.isolation?.mode ?? "home-full";
    const current = {
      name: existing.name ?? currentSpec.name,
      summary: existing.summary ?? currentSpec.summary ?? "",
      command: existing.command ?? currentSpec.command ?? "",
      acpArgs: existing.acpArgs ?? [...currentSpec.acpArgs ?? []],
      staticEnv: existing.staticEnv ?? { ...currentSpec.staticEnv ?? {} },
      loginCommandText: existing.loginCommandText ?? currentSpec.loginCommandText ?? "",
      isolationMode: storedIsolationMode,
      isolationEnv: existing.isolation?.envVar ?? currentSpec.isolation?.envVar ?? ""
    };
    const effectiveCommand = input?.command === void 0 ? current.command : input.command;
    if (typeof effectiveCommand !== "string" || effectiveCommand.trim().length === 0) {
      throw new Error("\u81EA\u5B9A\u4E49 Agent \u547D\u4EE4\u4E0D\u80FD\u4E3A\u7A7A");
    }
    let effectiveName;
    if (input?.name === void 0) {
      effectiveName = current.name;
    } else {
      if (input.name !== null && typeof input.name !== "string") {
        throw new Error("\u81EA\u5B9A\u4E49 Agent \u540D\u79F0\u5FC5\u987B\u4E3A 1\u201380 \u4E2A\u5B57\u7B26");
      }
      const suppliedName = typeof input.name === "string" ? input.name.trim() : "";
      effectiveName = suppliedName.length > 0 ? suppliedName : deriveCustomAgentName(effectiveCommand);
    }
    const isolationModeInput = input?.isolationMode;
    const isolationModeExplicit = isolationModeInput !== void 0 && isolationModeInput !== null && String(isolationModeInput).trim() !== "";
    const effectiveIsolationMode = isolationModeExplicit ? isolationModeInput : storedIsolationMode === "none" ? "home-full" : storedIsolationMode;
    const fields = validateCustomAgentFields({
      name: effectiveName,
      summary: input?.summary === void 0 ? current.summary : input.summary,
      command: effectiveCommand,
      acpArgs: input?.acpArgs === void 0 ? current.acpArgs : input.acpArgs,
      staticEnv: input?.staticEnv === void 0 ? current.staticEnv : input.staticEnv,
      loginCommandText: input?.loginCommandText === void 0 ? current.loginCommandText : input.loginCommandText,
      isolationMode: effectiveIsolationMode,
      isolationEnv: input?.isolationEnv === void 0 ? current.isolationEnv : input.isolationEnv
    });
    next.providers[id] = {
      ...existing,
      custom: true,
      enabled: existing.enabled !== false,
      name: fields.name,
      summary: fields.summary,
      command: fields.command,
      acpArgs: fields.acpArgs,
      staticEnv: fields.staticEnv,
      loginCommandText: fields.loginCommandText,
      isolation: fields.isolation,
      active: typeof existing.active === "string" ? existing.active : "host",
      accounts: Array.isArray(existing.accounts) ? existing.accounts : [],
      dismissedHost: existing.dismissedHost === true,
      loadBalance: existing.loadBalance === true
    };
    return next;
  }
  const spec = assertAllowedExternalAgent(input?.provider, next);
  const ensureProvider = () => {
    if (!next.providers[spec.id]) {
      next.providers[spec.id] = {
        enabled: true,
        command: "",
        active: "",
        accounts: [],
        dismissedHost: false,
        loadBalance: false
      };
    }
    return next.providers[spec.id];
  };
  if (action === "load-balance" || action === "set-load-balance") {
    const entry2 = ensureProvider();
    entry2.loadBalance = input?.enabled === true;
    return next;
  }
  if (action === "enable") {
    const entry2 = ensureProvider();
    entry2.enabled = true;
    if (typeof input.command === "string") {
      entry2.command = spec.custom === true ? validateCustomAgentFields({
        name: spec.name || spec.id,
        command: input.command,
        acpArgs: [...spec.acpArgs ?? []],
        staticEnv: { ...spec.staticEnv ?? {} },
        isolationMode: spec.isolation?.mode ?? "home-full",
        isolationEnv: spec.isolation?.envVar ?? "",
        summary: spec.summary ?? "",
        loginCommandText: spec.loginCommandText ?? ""
      }).command : input.command.trim();
    }
    if (spec.custom !== true) syncHostExternalAccount(spec, entry2, { env, platform });
    return next;
  }
  if (action === "sync-host") {
    const entry2 = ensureProvider();
    const sync = syncHostExternalAccount(spec, entry2, { env, platform, force: true });
    if (sync.hostAuthPresent !== true) {
      throw new Error("\u672A\u68C0\u6D4B\u5230\u672C\u673A\u5B98\u65B9 CLI \u767B\u5F55\u6001\uFF0C\u8BF7\u5148\u5728\u672C\u673A\u5B8C\u6210\u767B\u5F55\u540E\u91CD\u8BD5");
    }
    return next;
  }
  if (action === "disable" || action === "remove-provider") {
    const entry2 = next.providers[spec.id];
    if (entry2) {
      for (const account of entry2.accounts ?? []) {
        if (!isSyncedExternalAccount(account) && account.home && account.home.startsWith(authRoot(env))) {
          try {
            rmSync(account.home, { recursive: true, force: true });
          } catch {
          }
        }
      }
      try {
        rmSync(join(authRoot(env), spec.id), { recursive: true, force: true });
      } catch {
      }
      delete next.providers[spec.id];
    }
    return next;
  }
  if (action === "set-command") {
    const entry2 = ensureProvider();
    if (spec.custom === true) {
      entry2.command = validateCustomAgentFields({
        name: spec.name || spec.id,
        command: input?.command,
        acpArgs: [...spec.acpArgs ?? []],
        staticEnv: { ...spec.staticEnv ?? {} },
        isolationMode: spec.isolation?.mode ?? "home-full",
        isolationEnv: spec.isolation?.envVar ?? "",
        summary: spec.summary ?? "",
        loginCommandText: spec.loginCommandText ?? ""
      }).command;
    } else {
      entry2.command = typeof input.command === "string" ? input.command.trim() : "";
    }
    return next;
  }
  const entry = ensureProvider();
  if (action === "add-account") {
    const rawLabel = String(input.label ?? "").trim();
    const label = rawLabel || `${spec.name} \u8D26\u53F7 ${entry.accounts.length + 1}`;
    let id = String(input.id ?? "").trim().toLowerCase();
    if (!id) {
      const slug = rawLabel ? rawLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 18) : "";
      id = slug && slug !== "system" && slug !== "host" ? slug : "";
      for (let n = entry.accounts.length + 1; !id || entry.accounts.some((account) => account.id === id); n += 1) {
        id = `acct-${n}`;
      }
    }
    if (!ACCOUNT_ID_PATTERN.test(id) || id === "system") {
      throw new Error("\u8D26\u53F7 id \u5FC5\u987B\u4F7F\u7528\u5C0F\u5199\u5B57\u6BCD\u3001\u6570\u5B57\u6216\u8FDE\u5B57\u7B26\uFF0C\u4E14\u4E0D\u80FD\u4E3A system");
    }
    if (entry.accounts.some((account) => account.id === id)) {
      throw new Error(`\u8D26\u53F7 ${id} \u5DF2\u5B58\u5728`);
    }
    const rawHome = typeof input.home === "string" ? input.home.trim() : "";
    const home = rawHome.length > 0 ? rawHome : join(authRoot(env), spec.id, id);
    if (!isAbsolute(home)) throw new Error("\u9694\u79BB\u76EE\u5F55\u5FC5\u987B\u662F\u7EDD\u5BF9\u8DEF\u5F84");
    ensureExternalAccountHome(spec, home, platform);
    entry.accounts.push({
      id,
      label: label.slice(0, 80),
      source: "isolated",
      system: false,
      home,
      usageRef: usageRefForExternalAccount(spec.id, id)
    });
    if (input.activate === true || !entry.active || !entry.accounts.some((account) => account.id === entry.active)) {
      entry.active = id;
    }
    return next;
  }
  const accountId = String(input.accountId ?? input.id ?? "");
  const target = entry.accounts.find((account) => account.id === accountId);
  if (!target) throw new Error(`\u8D26\u53F7 ${accountId} \u4E0D\u5B58\u5728`);
  if (action === "activate") {
    entry.active = target.id;
    return next;
  }
  if (action === "rename") {
    const label = String(input.label ?? "").trim();
    if (!label) throw new Error("\u8D26\u53F7\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
    target.label = label.slice(0, 80);
    return next;
  }
  if (action === "remove-account") {
    if (isSyncedExternalAccount(target)) {
      entry.dismissedHost = true;
    } else if (target.home && target.home.startsWith(authRoot(env))) {
      try {
        rmSync(target.home, { recursive: true, force: true });
      } catch {
      }
    }
    entry.accounts = entry.accounts.filter((account) => account.id !== target.id);
    if (entry.active === target.id) entry.active = entry.accounts[0]?.id ?? "";
    return next;
  }
  throw new Error(`\u672A\u77E5\u5916\u90E8 Agent \u64CD\u4F5C\uFF1A${String(action ?? "")}`);
}
const duplicateMessage = (display) => `\u8D26\u53F7\u300C${display}\u300D\u5DF2\u6DFB\u52A0\u8FC7\uFF0C\u65E0\u9700\u91CD\u590D\u6DFB\u52A0\u3002\u5982\u9700\u6DFB\u52A0\u5176\u4ED6\u8D26\u53F7\uFF0C\u8BF7\u5728\u6D4F\u89C8\u5668\u5207\u6362\u8D26\u53F7\u540E\u91CD\u8BD5\u3002`;
function nextAccountIdFor(entry, rawLabel) {
  const accounts = Array.isArray(entry?.accounts) ? entry.accounts : [];
  const slug = rawLabel ? String(rawLabel).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 18) : "";
  let id = slug && slug !== "system" && slug !== "host" ? slug : "";
  for (let n = accounts.length + 1; !id || accounts.some((account) => account.id === id); n += 1) {
    id = `acct-${n}`;
  }
  return id;
}
function findDuplicateExternalAccount(spec, entry, env, platform, newIdentityKey, excludeId = "") {
  if (typeof newIdentityKey !== "string" || newIdentityKey.length === 0) return void 0;
  const accounts = Array.isArray(entry?.accounts) ? entry.accounts : [];
  for (const account of accounts) {
    if (!account || typeof account !== "object") continue;
    if (excludeId && account.id === excludeId) continue;
    const stored = typeof account.identityKey === "string" ? account.identityKey.trim() : "";
    const key = stored || (inspectExternalAccountAuth(spec, account, env, platform).identityKey || "");
    if (key.length > 0 && key === newIdentityKey) return account;
  }
  return void 0;
}
function snapshotExternalAgents(store = loadExternalAgentStore(), env = process.env, platform = process.platform) {
  return listAllExternalAgentSpecs(store).map((spec) => {
    const entry = store.providers?.[spec.id];
    const enabled = entry?.enabled === true;
    const launch = resolveExternalAgentLaunch(spec, entry?.command ?? "", env, platform);
    const loginCliList = spec.loginCli ?? spec.executables;
    const loginBinary = findExecutableOnHost(loginCliList, env, platform);
    const sharesCli = loginCliList.some((name) => spec.executables.includes(name));
    const loginCliPresent = loginBinary !== void 0 || sharesCli && (launch.source === "managed" || launch.source === "binary" || launch.source === "custom" && launch.cliPresent);
    const acpAuthMethods = Array.isArray(spec.acpAuthMethods) ? spec.acpAuthMethods.map((item) => ({ id: item.id, label: item.label })) : [];
    const flow = spec.loginFlow ?? { strategy: "cli-browser", autoOpensBrowser: true, methods: [] };
    const loginMethods = Array.isArray(flow.methods) ? flow.methods.map((item) => ({
      id: item.id,
      label: item.label,
      strategy: item.strategy ?? flow.strategy,
      autoOpensBrowser: item.autoOpensBrowser ?? flow.autoOpensBrowser === true
    })) : [];
    const rawAccounts = Array.isArray(entry?.accounts) ? entry.accounts : [];
    const custom = spec.custom === true;
    const isolationMode = custom ? spec.isolation?.mode ?? "home-full" : "";
    const isolationEnvVar = custom && isolationMode === "env" ? spec.isolation?.envVar ?? "" : "";
    const hostAuth = inspectExternalAccountAuth(spec, { id: "host", source: "synced", system: false, home: "" }, env, platform);
    const hasSynced = rawAccounts.some((account) => isSyncedExternalAccount(account));
    const accounts = rawAccounts.map((account) => {
      const isSynced = isSyncedExternalAccount(account);
      const isActive = (entry?.active || rawAccounts[0]?.id || "") === account.id;
      const auth = inspectExternalAccountAuth(spec, account, env, platform);
      const usageCheck = accountLeases.checkAccountInUse({ providerId: spec.id, accountId: account.id, env });
      const label = isSynced && auth.publicLabel && isAutoSyncedLabel(account.label, account.id) ? auth.publicLabel : auth.publicLabel && account.label === account.id ? auth.publicLabel : account.label;
      return {
        id: account.id,
        label,
        rawLabel: account.label,
        source: isSynced ? "synced" : "isolated",
        system: false,
        home: account.home || "",
        active: isActive,
        authPresent: auth.authPresent === true,
        route: isActive ? `acp-${spec.id}` : "",
        loginHint: accountLoginHint(spec, account, platform),
        usageRef: account.usageRef || usageRefForExternalAccount(spec.id, isSynced ? "system" : account.id),
        inUse: usageCheck.inUse,
        inUseCount: usageCheck.count
      };
    });
    return {
      id: spec.id,
      name: spec.name,
      catalogId: spec.catalogId,
      runtime: spec.runtime ?? "",
      summary: spec.summary,
      enabled,
      loadBalance: entry?.loadBalance === true,
      command: entry?.command ?? "",
      resolvedCommand: launch.command,
      launchSource: launch.source,
      cliPresent: launch.cliPresent,
      loginCliPresent,
      loginSharesCli: sharesCli,
      loginViaNpx: !loginCliPresent && sharesCli && launch.source === "npx",
      supportsDeviceLogin: Array.isArray(spec.loginArgs) && spec.loginArgs.some((arg) => arg.includes("device")),
      supportsAcpAuth: acpAuthMethods.length > 0,
      acpAuthMethods,
      loginStrategy: flow.strategy,
      loginAutoOpensBrowser: flow.autoOpensBrowser === true,
      loginMethods,
      supportsIsolatedAccounts: spec.isolation?.supportsIsolatedAccounts === true,
      isolationEnv: custom ? isolationMode === "env" ? isolationEnvVar : isolationMode === "home" || isolationMode === "home-full" ? "HOME" : "" : spec.isolation?.envVar ?? (spec.isolation?.mode === "home" ? "HOME" : ""),
      loginCommandText: spec.loginCommandText,
      hostSyncAvailable: hostAuth.authPresent === true && !hasSynced && entry?.dismissedHost === true,
      accounts,
      ...custom ? {
        custom: true,
        acpArgs: [...spec.acpArgs ?? []],
        staticEnv: { ...spec.staticEnv ?? {} },
        isolationMode,
        isolationEnvVar
      } : {}
    };
  });
}
function listExternalAgentUsageProviders(store = loadExternalAgentStore(), env = process.env, platform = process.platform) {
  const rows = [];
  for (const spec of listAllExternalAgentSpecs(store)) {
    const entry = store.providers?.[spec.id];
    if (!entry || entry.enabled !== true) continue;
    const accounts = (entry.accounts ?? []).map((account) => {
      const isSynced = isSyncedExternalAccount(account);
      const auth = inspectExternalAccountAuth(spec, account, env, platform);
      return {
        id: account.id,
        ref: account.usageRef || usageRefForExternalAccount(spec.id, isSynced ? "system" : account.id),
        label: isSynced && auth.publicLabel && isAutoSyncedLabel(account.label, account.id) ? auth.publicLabel : account.label,
        active: account.id === entry.active
      };
    });
    const active = accounts.find((account) => account.active) ?? accounts[0];
    if (!active) continue;
    rows.push({
      id: spec.id,
      name: spec.name,
      catalog: false,
      balanceKind: spec.id,
      activeRef: active.ref,
      accounts,
      usageOnly: true
    });
  }
  return rows;
}
export {
  authRoot,
  buildInteractiveLoginCommand,
  buildPublicIdentity,
  defaultExternalAgentStore,
  duplicateMessage,
  ensureExternalAccountHome,
  externalAgentStatePath,
  findDuplicateExternalAccount,
  findExecutableOnHost,
  inspectExternalAccountAuth,
  listExternalAgentUsageProviders,
  loadExternalAgentStore,
  mutateExternalAgentStore,
  nextAccountIdFor,
  publicObject,
  publicText,
  removeDirIfEmpty,
  resolveExternalAgentLaunch,
  saveExternalAgentStore,
  snapshotExternalAgents,
  syncAllHostExternalAccounts,
  syncHostExternalAccount
};
