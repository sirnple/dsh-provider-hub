import { spawn } from "node:child_process";
import { existsSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { projectAcpAgentsConfig } from "./acp-projection.js";
import * as agentClientsModule from "../../agent-clients.js";
import * as browserOpen from "../../browser-open.js";
import * as usageSpool from "../../usage-spool.js";
const agentClients = agentClientsModule;
import {
  accountIsolationEnv,
  accountLoginHint,
  isSyncedExternalAccount,
  listAllExternalAgentSpecs,
  routeKeyForExternalAccount,
  usageRefForExternalAccount
} from "./specs.js";
import {
  authRoot,
  buildInteractiveLoginCommand,
  buildPublicIdentity,
  duplicateMessage,
  ensureExternalAccountHome,
  externalAgentStatePath,
  findDuplicateExternalAccount,
  findExecutableOnHost,
  inspectExternalAccountAuth,
  loadExternalAgentStore,
  nextAccountIdFor,
  publicObject,
  removeDirIfEmpty,
  resolveExternalAgentLaunch,
  saveExternalAgentStore
} from "./external-store.js";
import {
  appendBoundedOutput,
  clearLoginTimeout,
  extractDeviceCodeFromText,
  extractUrlFromText,
  scheduleLoginTimeout,
  stripAnsi
} from "./login-runner.js";
const PROXY_PATH = fileURLToPath(new URL("../../external-acp-proxy.js", import.meta.url));
const { USAGE_ENV, usageSpoolDir } = usageSpool;
function buildExternalAgentProfile(spec, entry, account, isActive = true, env = process.env, platform = process.platform) {
  const launch = resolveExternalAgentLaunch(spec, entry.command, env, platform);
  const isoEnv = accountIsolationEnv(spec, account, platform);
  const displayLabel = account.label || (isSyncedExternalAccount(account) ? "\u672C\u673A\u767B\u5F55" : account.id);
  const profile = {
    name: `${spec.name} \xB7 ${displayLabel}`,
    catalogId: spec.catalogId,
    command: process.execPath,
    args: [PROXY_PATH, launch.command, ...launch.args],
    env: {
      ...spec.staticEnv ?? {},
      ...isoEnv,
      [USAGE_ENV.provider]: spec.id,
      [USAGE_ENV.ref]: account.usageRef || usageRefForExternalAccount(spec.id, isSyncedExternalAccount(account) ? "system" : account.id),
      [USAGE_ENV.spool]: usageSpoolDir(env)
    },
    loginHint: accountLoginHint(spec, account, platform)
  };
  if (typeof spec.runtime === "string" && spec.runtime.length > 0) {
    profile.runtime = spec.runtime;
  }
  return profile;
}
function isExternalAgentProjectedProfile(profile) {
  if (profile === null || typeof profile !== "object" || Array.isArray(profile)) return false;
  if (Object.keys(profile).length === 0) return false;
  if (!Array.isArray(profile.args) || typeof profile.args[0] !== "string") return false;
  if (!/(?:^|[\\/])external-acp-proxy\.js$/i.test(profile.args[0])) return false;
  const provider = profile.env?.[USAGE_ENV.provider];
  return typeof provider === "string" && provider.trim().length > 0;
}
function buildExternalAgentsUpstreamConfig(current, store, env = process.env, platform = process.platform) {
  const base = current !== null && typeof current === "object" ? current : {};
  const agents = { ...base.agents ?? {} };
  const previousManaged = new Set(Array.isArray(store.managedRouteKeys) ? store.managedRouteKeys : []);
  for (const key of previousManaged) {
    if (key === "grok" || key.startsWith("grok-") || key === "google-ai-plan") continue;
    delete agents[key];
  }
  for (const [key, profile] of Object.entries(agents)) {
    if (key === "grok" || key.startsWith("grok-") || key === "google-ai-plan") continue;
    if (isExternalAgentProjectedProfile(profile)) delete agents[key];
  }
  const nextManaged = [];
  for (const spec of listAllExternalAgentSpecs(store)) {
    const entry = store.providers?.[spec.id];
    if (!entry || entry.enabled !== true) continue;
    const accounts = Array.isArray(entry.accounts) ? entry.accounts : [];
    for (const account of accounts) {
      const legacyKey = routeKeyForExternalAccount(spec.id, account.id, false);
      if (legacyKey !== spec.id && legacyKey !== "grok" && !legacyKey.startsWith("grok-") && legacyKey !== "google-ai-plan") {
        delete agents[legacyKey];
      }
    }
    if (accounts.length === 0) continue;
    const active = accounts.find((account) => account.id === entry.active) ?? accounts[0];
    agents[spec.id] = buildExternalAgentProfile(spec, entry, active, true, env, platform);
    nextManaged.push(spec.id);
  }
  return {
    config: {
      ...base,
      agents,
      aiApproval: base.aiApproval ?? false,
      createAgentSessionTool: base.createAgentSessionTool ?? false,
      handoffHistoryTool: true,
      highRiskAction: base.highRiskAction ?? "deny"
    },
    managedRouteKeys: [...new Set(nextManaged)]
  };
}
async function projectExternalAgentsAcp(ctx, store = loadExternalAgentStore(), env = process.env) {
  const previousManaged = Array.isArray(store.managedRouteKeys) ? store.managedRouteKeys : [];
  let managedRouteKeys = previousManaged;
  const buildNext = (current) => {
    const projected = buildExternalAgentsUpstreamConfig(current, store, env);
    managedRouteKeys = projected.managedRouteKeys;
    return projected.config;
  };
  const { found, edited } = await projectAcpAgentsConfig(ctx, buildNext, {
    // External projection owns only the `agents` map; unrelated top-level ACP
    // settings must not make a blank environment look dirty.
    sameConfig: (current, preview) => JSON.stringify(current?.agents ?? {}) === JSON.stringify(preview?.agents ?? {})
  });
  if (!found) return false;
  const updated = { ...store, managedRouteKeys };
  const managedChanged = JSON.stringify(previousManaged) !== JSON.stringify(managedRouteKeys);
  const hasProviders = Object.keys(store?.providers ?? {}).length > 0;
  if (edited || managedChanged || hasProviders || existsSync(externalAgentStatePath(env))) saveExternalAgentStore(updated, env);
  return true;
}
function terminateChildProcess(child, platform = process.platform) {
  if (!child) return;
  try {
    child.kill();
  } catch {
  }
  if (platform === "win32" && typeof child.pid === "number" && child.pid > 0) {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
      killer.unref?.();
    } catch {
    }
  }
}
function probeExternalAgentHandshake(spec, entry, account, { env = process.env, platform = process.platform, timeoutMs = 15e3 } = {}) {
  const launch = resolveExternalAgentLaunch(spec, entry?.command ?? "", env, platform);
  const started = Date.now();
  if (!launch.cliPresent && launch.source === "missing") {
    return Promise.resolve({
      ok: false,
      elapsedMs: 0,
      command: launch.command,
      source: launch.source,
      error: `\u672A\u68C0\u6D4B\u5230 ${spec.executables.join(" / ")} \u53EF\u6267\u884C\u6587\u4EF6\uFF0C\u8BF7\u5148\u5B89\u88C5\u5B98\u65B9 CLI \u6216\u586B\u5199\u81EA\u5B9A\u4E49\u547D\u4EE4\u8DEF\u5F84\u3002`
    });
  }
  const childEnv = {
    ...env,
    ...spec.staticEnv ?? {},
    ...accountIsolationEnv(spec, account, platform)
  };
  return new Promise((resolve) => {
    let settled = false;
    let stderr = "";
    let child;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      terminateChildProcess(child, platform);
      resolve({ ...result, elapsedMs: Date.now() - started, command: launch.command, source: launch.source });
    };
    try {
      child = spawn(launch.command, launch.args, {
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: platform === "win32" && /\.(?:cmd|bat)$/i.test(launch.command)
      });
    } catch (error) {
      done({ ok: false, error: `\u542F\u52A8\u5931\u8D25\uFF1A${error.message}` });
      return;
    }
    const timer = setTimeout(() => {
      done({ ok: false, error: `ACP initialize \u63E1\u624B\u8D85\u65F6\uFF08${timeoutMs} ms\uFF09${stderr.trim() ? `\uFF1A${stderr.trim().slice(-300)}` : ""}` });
    }, timeoutMs);
    timer.unref?.();
    child.stderr?.on("data", (chunk) => {
      stderr = appendBoundedOutput(stderr, chunk, 1200);
    });
    child.stdin?.on("error", () => {
    });
    child.on("error", (error) => done({ ok: false, error: `\u8FDB\u7A0B\u9519\u8BEF\uFF1A${error.message}` }));
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg?.id !== 1) return;
      if (msg.error) {
        done({ ok: false, error: `ACP \u9519\u8BEF ${msg.error.code ?? ""}: ${msg.error.message ?? JSON.stringify(msg.error)}`.slice(0, 400) });
        return;
      }
      const result = msg.result ?? {};
      const info = result.agentInfo ?? {};
      done({
        ok: true,
        agentName: typeof info.name === "string" ? info.name : spec.name,
        agentVersion: typeof info.version === "string" ? info.version : "",
        protocolVersion: result.protocolVersion ?? 1
      });
    });
    child.on("close", (code) => {
      done({ ok: false, error: `\u8FDB\u7A0B\u5728\u63E1\u624B\u524D\u9000\u51FA\uFF08exit ${code ?? -1}\uFF09${stderr.trim() ? `\uFF1A${stderr.trim().slice(-300)}` : ""}` });
    });
    const initFrame = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "dsh-provider-hub", version: "probe" }
      }
    });
    child.stdin.write(`${initFrame}
`);
  });
}
function extractPublicAcpIdentity(result) {
  const info = publicObject(result?._meta?.["codebuddy.ai/userinfo"]) ?? publicObject(result?.userInfo);
  if (!info) return { publicName: "", email: "", identityKey: "" };
  const identity = buildPublicIdentity([info], { includeNick: true });
  return {
    publicName: identity.publicLabel || "",
    email: identity.email || "",
    identityKey: identity.identityKey || ""
  };
}
function extractAuthUrlFromMessage(msg) {
  const params = msg?.params;
  if (!params || typeof params !== "object") return "";
  for (const key of ["authUrl", "url"]) {
    const value = params[key];
    if (typeof value === "string" && /^https?:\/\//i.test(value.trim())) return value.trim();
  }
  return "";
}
function startExternalAcpLoginJob({
  spec,
  entry,
  accountId = "",
  label = "",
  methodId = "",
  env = process.env,
  platform = process.platform,
  timeoutMs = 3e5,
  launchOverride,
  onComplete
}) {
  const methods = Array.isArray(spec?.acpAuthMethods) ? spec.acpAuthMethods : [];
  if (methods.length === 0) {
    throw new Error(`${spec?.name ?? "\u8BE5\u63D0\u4F9B\u5546"} \u4E0D\u652F\u6301 ACP \u5F39\u7A97\u5185\u767B\u5F55`);
  }
  const requestedMethod = String(methodId ?? "").trim();
  const method = requestedMethod ? methods.find((item) => item.id === requestedMethod) : methods[0];
  if (!method) {
    throw new Error(`\u4E0D\u652F\u6301\u7684\u767B\u5F55\u65B9\u5F0F\uFF1A${requestedMethod}`);
  }
  const launch = launchOverride ?? resolveExternalAgentLaunch(spec, entry?.command ?? "", env, platform);
  if (!launch.cliPresent && launch.source === "missing") {
    throw new Error(`\u672A\u68C0\u6D4B\u5230 ${spec.executables.join(" / ")} \u53EF\u6267\u884C\u6587\u4EF6\uFF0C\u8BF7\u5148\u5B89\u88C5\u6258\u7BA1\u5BA2\u6237\u7AEF\u6216\u586B\u5199\u81EA\u5B9A\u4E49\u547D\u4EE4\u8DEF\u5F84\u3002`);
  }
  const rawLabel = String(label ?? "").trim().slice(0, 80);
  const existingId = String(accountId ?? "").trim();
  const isNew = existingId.length === 0;
  let targetAccount;
  if (isNew) {
    const id = nextAccountIdFor(entry, rawLabel);
    const home = join(authRoot(env), spec.id, id);
    ensureExternalAccountHome(spec, home, platform);
    targetAccount = {
      id,
      label: rawLabel,
      source: "isolated",
      system: false,
      home,
      usageRef: usageRefForExternalAccount(spec.id, id)
    };
  } else {
    const found = entry?.accounts?.find((item) => item.id === existingId);
    if (!found) throw new Error(`\u8D26\u53F7 ${existingId} \u4E0D\u5B58\u5728`);
    targetAccount = found;
  }
  const jobId = `${spec.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const state = {
    jobId,
    provider: spec.id,
    accountId: targetAccount.id,
    accountLabel: targetAccount.label,
    isNew,
    methodId: method.id,
    methodLabel: method.label,
    status: "waiting",
    authUrl: "",
    error: "",
    message: `\u6B63\u5728\u7B49\u5F85 ${spec.name}\uFF08${method.label}\uFF09\u5B8C\u6210\u5B98\u65B9\u767B\u5F55\u2026`,
    committed: false,
    settled: false,
    startedAt: Date.now()
  };
  const waiters = /* @__PURE__ */ new Set();
  const notifyWaiters = () => {
    for (const resolve of waiters) resolve();
    waiters.clear();
  };
  let stderr = "";
  let stderrRaw = "";
  let child;
  let authSent = false;
  const cleanupTempHome = () => {
    if (isNew && !state.committed && targetAccount.home && targetAccount.home.startsWith(authRoot(env))) {
      try {
        rmSync(targetAccount.home, { recursive: true, force: true });
      } catch {
      }
      removeDirIfEmpty(dirname(targetAccount.home));
    }
  };
  const fail = (message) => {
    if (state.settled) return;
    state.settled = true;
    clearLoginTimeout(state);
    terminateChildProcess(child, platform);
    cleanupTempHome();
    state.status = "failed";
    state.error = String(message || "\u5B98\u65B9\u767B\u5F55\u5931\u8D25").slice(0, 500);
    state.message = state.error;
    notifyWaiters();
  };
  const childEnv = {
    ...env,
    ...spec.staticEnv ?? {},
    ...accountIsolationEnv(spec, targetAccount, platform)
  };
  try {
    child = spawn(launch.command, launch.args, {
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: platform === "win32" && /\.(?:cmd|bat)$/i.test(launch.command)
    });
  } catch (error) {
    cleanupTempHome();
    throw new Error(`\u542F\u52A8\u767B\u5F55\u8FDB\u7A0B\u5931\u8D25\uFF1A${error.message}`);
  }
  scheduleLoginTimeout(state, timeoutMs, () => {
    fail(`\u5B98\u65B9\u767B\u5F55\u8D85\u65F6\uFF08${Math.round(timeoutMs / 1e3)} \u79D2\uFF09\uFF0C\u8BF7\u91CD\u8BD5\u3002`);
  });
  child.stderr?.on("data", (chunk) => {
    const text = String(chunk);
    stderrRaw += text;
    if (!state.authUrl) {
      const url = extractUrlFromText(stderrRaw);
      if (url) {
        state.authUrl = url;
        state.message = `\u8BF7\u5728\u6D4F\u89C8\u5668\u4E2D\u5B8C\u6210 ${spec.name}\uFF08${method.label}\uFF09\u5B98\u65B9\u767B\u5F55\u3002`;
        notifyWaiters();
      }
    }
    stderr = appendBoundedOutput(stderr, text, 1200);
  });
  child.stdin?.on("error", () => {
  });
  child.on("error", (error) => fail(`\u767B\u5F55\u8FDB\u7A0B\u9519\u8BEF\uFF1A${error.message}`));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      if (!state.authUrl) {
        const url = extractUrlFromText(line);
        if (url) {
          state.authUrl = url;
          state.message = `\u8BF7\u5728\u6D4F\u89C8\u5668\u4E2D\u5B8C\u6210 ${spec.name}\uFF08${method.label}\uFF09\u5B98\u65B9\u767B\u5F55\u3002`;
          notifyWaiters();
        }
      }
      return;
    }
    if (msg && msg.id === void 0) {
      const url = extractAuthUrlFromMessage(msg);
      if (url && !state.authUrl) {
        state.authUrl = url;
        state.message = `\u8BF7\u5728\u6D4F\u89C8\u5668\u4E2D\u5B8C\u6210 ${spec.name}\uFF08${method.label}\uFF09\u5B98\u65B9\u767B\u5F55\u3002`;
        notifyWaiters();
      }
      return;
    }
    if (msg?.id === 1 && !authSent) {
      if (msg.error) {
        fail(`ACP initialize \u5931\u8D25\uFF1A${msg.error.message ?? JSON.stringify(msg.error)}`);
        return;
      }
      authSent = true;
      const authFrame = JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "authenticate",
        params: { methodId: method.id }
      });
      try {
        child.stdin.write(`${authFrame}
`);
      } catch (error) {
        fail(`\u53D1\u9001\u767B\u5F55\u8BF7\u6C42\u5931\u8D25\uFF1A${error.message}`);
      }
      return;
    }
    if (msg?.id === 2) {
      if (msg.error) {
        fail(`\u5B98\u65B9\u767B\u5F55\u672A\u5B8C\u6210\uFF1A${msg.error.message ?? JSON.stringify(msg.error)}`);
        return;
      }
      if (state.settled) return;
      state.settled = true;
      clearLoginTimeout(state);
      terminateChildProcess(child, platform);
      const acpIdentity = extractPublicAcpIdentity(msg.result);
      const publicName = acpIdentity.publicName;
      const newIdentityKey = acpIdentity.identityKey || inspectExternalAccountAuth(spec, targetAccount, env, platform).identityKey || "";
      if (isNew && newIdentityKey.length > 0) {
        const existing = findDuplicateExternalAccount(spec, entry, env, platform, newIdentityKey);
        if (existing) {
          cleanupTempHome();
          const message = duplicateMessage(existing.label || existing.id);
          state.status = "duplicate";
          state.duplicate = true;
          state.existingAccount = { id: existing.id, label: existing.label };
          state.error = message;
          state.message = message;
          notifyWaiters();
          return;
        }
      }
      Promise.resolve().then(() => typeof onComplete === "function" ? onComplete({ isNew, targetAccount, rawLabel, publicName, methodId: method.id, identityKey: newIdentityKey }) : void 0).then((committed) => {
        state.committed = true;
        if (committed?.label) state.accountLabel = committed.label;
        else if (rawLabel || publicName) state.accountLabel = rawLabel || publicName;
        state.status = "authenticated";
        state.message = isNew ? `\u5DF2\u5B8C\u6210\u767B\u5F55\u5E76\u6DFB\u52A0\u8D26\u53F7\u300C${state.accountLabel || targetAccount.id}\u300D\u3002` : `\u5DF2\u5B8C\u6210\u300C${state.accountLabel || targetAccount.id}\u300D\u5B98\u65B9\u767B\u5F55\u3002`;
        notifyWaiters();
      }).catch((error) => {
        cleanupTempHome();
        if (error?.duplicate === true || error?.code === "ACCOUNT_ALREADY_EXISTS") {
          state.status = "duplicate";
          state.duplicate = true;
          state.existingAccount = error.existingAccount;
          state.error = String(error?.message ?? duplicateMessage(error.existingAccount?.label || "")).slice(0, 500);
          state.message = state.error;
          notifyWaiters();
          return;
        }
        state.status = "failed";
        state.error = String(error?.message ?? error).slice(0, 500);
        state.message = state.error;
        notifyWaiters();
      });
    }
  });
  child.on("close", (code) => {
    if (!state.settled) {
      fail(`\u5B98\u65B9\u767B\u5F55\u8FDB\u7A0B\u5DF2\u9000\u51FA\uFF08exit ${code ?? -1}\uFF09${stderr.trim() ? `\uFF1A${stderr.trim().slice(-300)}` : ""}`);
    }
  });
  const initFrame = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "dsh-provider-hub", version: "login" }
    }
  });
  try {
    child.stdin.write(`${initFrame}
`);
  } catch (error) {
    fail(`\u542F\u52A8\u767B\u5F55\u63E1\u624B\u5931\u8D25\uFF1A${error.message}`);
  }
  return {
    get status() {
      return state.status;
    },
    snapshot() {
      return {
        jobId: state.jobId,
        provider: state.provider,
        strategy: "acp-auth",
        autoOpensBrowser: true,
        browserOpened: true,
        accountId: state.accountId,
        accountLabel: state.accountLabel,
        isNew: state.isNew,
        methodId: state.methodId,
        methodLabel: state.methodLabel,
        status: state.status,
        authUrl: state.authUrl,
        deviceCode: "",
        loginCommand: "",
        message: state.message,
        ...state.error ? { error: state.error } : {},
        ...state.duplicate ? { duplicate: true, existingAccount: state.existingAccount } : {}
      };
    },
    waitInitial(ms = 2500) {
      if (state.authUrl || state.status !== "waiting") return Promise.resolve(this.snapshot());
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(t);
          waiters.delete(done);
          resolve(this.snapshot());
        };
        const t = setTimeout(done, ms);
        t.unref?.();
        waiters.add(done);
      });
    },
    cancel() {
      if (state.settled) return;
      state.settled = true;
      clearLoginTimeout(state);
      terminateChildProcess(child, platform);
      cleanupTempHome();
      state.status = "cancelled";
      state.message = "\u5DF2\u53D6\u6D88\u5B98\u65B9\u767B\u5F55\u3002";
      notifyWaiters();
    }
  };
}
function resolveExternalLoginLaunch(spec, configuredCommand = "", loginArgs = [], env = process.env, platform = process.platform) {
  const loginCliList = spec.loginCli ?? spec.executables;
  const sharesCli = loginCliList.some((name) => spec.executables.includes(name));
  const custom = typeof configuredCommand === "string" ? configuredCommand.trim() : "";
  if (sharesCli && custom.length > 0) {
    return {
      command: custom,
      args: [...loginArgs],
      source: "custom",
      cliPresent: isAbsolute(custom) ? (() => {
        try {
          return statSync(custom).isFile();
        } catch {
          return false;
        }
      })() : findExecutableOnHost([custom], env, platform) !== void 0
    };
  }
  const preference = agentClients.getClientSourcePreference(spec.id, { env, platform });
  const managed = sharesCli ? agentClients.resolveManagedClientLaunch(spec.id, { env, platform }) : { installed: false };
  const managedLaunch = () => {
    if (managed.installed !== true) return void 0;
    return {
      command: managed.command,
      args: [...managed.argsPrefix ?? [], ...loginArgs],
      source: "managed",
      cliPresent: true
    };
  };
  const systemLaunch = () => {
    const direct = findExecutableOnHost(loginCliList, env, platform);
    if (direct === void 0) return void 0;
    return {
      command: direct,
      args: [...loginArgs],
      source: "binary",
      cliPresent: true
    };
  };
  const ordered = preference === "system" ? [systemLaunch, managedLaunch] : [managedLaunch, systemLaunch];
  for (const candidate of ordered) {
    const resolved = candidate();
    if (resolved !== void 0) return resolved;
  }
  if (sharesCli && typeof spec.npxPackage === "string" && spec.npxPackage.length > 0) {
    const npx = findExecutableOnHost(["npx"], env, platform);
    if (npx !== void 0) {
      return {
        command: npx,
        args: ["-y", spec.npxPackage, ...loginArgs],
        source: "npx",
        cliPresent: true
      };
    }
  }
  const fallback = loginCliList[0] ?? spec.id;
  return {
    command: platform === "win32" && !fallback.includes(".") ? `${fallback}.exe` : fallback,
    args: [...loginArgs],
    source: "missing",
    cliPresent: false
  };
}
function startExternalLoginFlowJob({
  spec,
  entry,
  accountId = "",
  label = "",
  methodId = "",
  env = process.env,
  platform = process.platform,
  timeoutMs = 3e5,
  launchOverride,
  onComplete
}) {
  const flow = spec?.loginFlow ?? { strategy: "cli-browser", autoOpensBrowser: true, args: spec?.loginArgs ?? [], methods: [] };
  const methods = Array.isArray(flow.methods) ? flow.methods : [];
  const requestedMethod = String(methodId ?? "").trim();
  let chosenMethod = null;
  if (methods.length > 0) {
    chosenMethod = requestedMethod ? methods.find((item) => item.id === requestedMethod) : methods[0];
    if (!chosenMethod) throw new Error(`\u4E0D\u652F\u6301\u7684\u767B\u5F55\u65B9\u5F0F\uFF1A${requestedMethod}`);
  }
  const strategy = chosenMethod?.strategy ?? flow.strategy ?? "cli-browser";
  const autoOpensBrowser = chosenMethod?.autoOpensBrowser ?? flow.autoOpensBrowser === true;
  const loginArgs = [...chosenMethod?.args ?? flow.args ?? spec?.loginArgs ?? []];
  if (strategy === "acp-auth") {
    return startExternalAcpLoginJob({
      spec,
      entry,
      accountId,
      label,
      methodId: chosenMethod?.id ?? requestedMethod,
      env,
      platform,
      timeoutMs,
      launchOverride,
      onComplete
    });
  }
  const rawLabel = String(label ?? "").trim().slice(0, 80);
  const existingId = String(accountId ?? "").trim();
  const isNew = existingId.length === 0;
  let targetAccount;
  if (isNew) {
    const id = nextAccountIdFor(entry, rawLabel);
    const home = join(authRoot(env), spec.id, id);
    ensureExternalAccountHome(spec, home, platform);
    targetAccount = {
      id,
      label: rawLabel,
      source: "isolated",
      system: false,
      home,
      usageRef: usageRefForExternalAccount(spec.id, id)
    };
  } else {
    const found = entry?.accounts?.find((item) => item.id === existingId);
    if (!found) throw new Error(`\u8D26\u53F7 ${existingId} \u4E0D\u5B58\u5728`);
    targetAccount = found;
  }
  const jobId = `${spec.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const loginCommand = accountLoginHint(spec, targetAccount, platform);
  const state = {
    jobId,
    provider: spec.id,
    strategy,
    autoOpensBrowser,
    browserOpened: autoOpensBrowser,
    accountId: targetAccount.id,
    accountLabel: targetAccount.label,
    isNew,
    methodId: chosenMethod?.id ?? "",
    methodLabel: chosenMethod?.label ?? "",
    status: "waiting",
    authUrl: "",
    deviceCode: "",
    loginCommand: strategy === "cli-interactive" ? loginCommand : "",
    error: "",
    message: strategy === "cli-interactive" ? `\u8BF7\u5728\u7EC8\u7AEF\u8FD0\u884C\u4EE5\u4E0B\u547D\u4EE4\u5B8C\u6210 ${spec.name} \u767B\u5F55\uFF1B\u68C0\u6D4B\u5230\u767B\u5F55\u51ED\u636E\u540E\u4F1A\u81EA\u52A8\u6DFB\u52A0\u8D26\u53F7\u3002` : strategy === "cli-device" ? `\u6B63\u5728\u83B7\u53D6 ${spec.name} \u8BBE\u5907\u767B\u5F55\u7801\u2026` : `\u6B63\u5728\u542F\u52A8 ${spec.name} \u6D4F\u89C8\u5668\u767B\u5F55\u2026`,
    committed: false,
    settled: false,
    startedAt: Date.now()
  };
  const waiters = /* @__PURE__ */ new Set();
  const notifyWaiters = () => {
    for (const resolve of waiters) resolve();
    waiters.clear();
  };
  let child = null;
  let output = "";
  let pollTimer = null;
  const cleanupTempHome = () => {
    if (isNew && !state.committed && targetAccount.home && targetAccount.home.startsWith(authRoot(env))) {
      try {
        rmSync(targetAccount.home, { recursive: true, force: true });
      } catch {
      }
      removeDirIfEmpty(dirname(targetAccount.home));
    }
  };
  const stopTimers = () => {
    clearLoginTimeout(state);
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
  const fail = (message) => {
    if (state.settled) return;
    state.settled = true;
    stopTimers();
    terminateChildProcess(child, platform);
    cleanupTempHome();
    state.status = "failed";
    state.error = String(message || "\u5B98\u65B9\u767B\u5F55\u5931\u8D25").slice(0, 500);
    state.message = state.error;
    notifyWaiters();
  };
  const complete = (authInfo) => {
    if (state.settled) return;
    state.settled = true;
    stopTimers();
    terminateChildProcess(child, platform);
    const publicName = typeof authInfo?.publicLabel === "string" ? authInfo.publicLabel.trim() : "";
    const newIdentityKey = typeof authInfo?.identityKey === "string" && authInfo.identityKey.trim() || inspectExternalAccountAuth(spec, targetAccount, env, platform).identityKey || "";
    if (isNew && newIdentityKey.length > 0) {
      const existing = findDuplicateExternalAccount(spec, entry, env, platform, newIdentityKey);
      if (existing) {
        cleanupTempHome();
        const message = duplicateMessage(existing.label || existing.id);
        state.status = "duplicate";
        state.duplicate = true;
        state.existingAccount = { id: existing.id, label: existing.label };
        state.error = message;
        state.message = message;
        notifyWaiters();
        return;
      }
    }
    Promise.resolve().then(() => typeof onComplete === "function" ? onComplete({ isNew, targetAccount, rawLabel, publicName, methodId: state.methodId, identityKey: newIdentityKey }) : void 0).then((committed) => {
      state.committed = true;
      if (committed?.label) state.accountLabel = committed.label;
      else if (rawLabel || publicName) state.accountLabel = rawLabel || publicName;
      state.status = "authenticated";
      state.message = isNew ? `\u5DF2\u5B8C\u6210\u767B\u5F55\u5E76\u6DFB\u52A0\u8D26\u53F7\u300C${state.accountLabel || targetAccount.id}\u300D\u3002` : `\u5DF2\u5B8C\u6210\u300C${state.accountLabel || targetAccount.id}\u300D\u5B98\u65B9\u767B\u5F55\u3002`;
      notifyWaiters();
    }).catch((error) => {
      cleanupTempHome();
      if (error?.duplicate === true || error?.code === "ACCOUNT_ALREADY_EXISTS") {
        state.status = "duplicate";
        state.duplicate = true;
        state.existingAccount = error.existingAccount;
        state.error = String(error?.message ?? duplicateMessage(error.existingAccount?.label || "")).slice(0, 500);
        state.message = state.error;
        notifyWaiters();
        return;
      }
      state.status = "failed";
      state.error = String(error?.message ?? error).slice(0, 500);
      state.message = state.error;
      notifyWaiters();
    });
  };
  scheduleLoginTimeout(state, timeoutMs, () => {
    fail(`\u5B98\u65B9\u767B\u5F55\u8D85\u65F6\uFF08${Math.round(timeoutMs / 1e3)} \u79D2\uFF09\uFF0C\u8BF7\u91CD\u8BD5\u3002`);
  });
  if (strategy === "cli-interactive") {
    const launch = launchOverride ?? resolveExternalLoginLaunch(spec, entry?.command ?? "", loginArgs, env, platform);
    if (!launch.cliPresent && launch.source === "missing") {
      stopTimers();
      cleanupTempHome();
      throw new Error(`\u672A\u68C0\u6D4B\u5230 ${spec.executables.join(" / ")} \u53EF\u6267\u884C\u6587\u4EF6\uFF0C\u8BF7\u5148\u70B9\u51FB\u4E0A\u65B9\u300C\u5B89\u88C5\u300D\u83B7\u53D6\u6258\u7BA1\u7248\uFF0C\u6216\u5B89\u88C5\u5B98\u65B9 CLI \u540E\u91CD\u8BD5\u3002`);
    }
    if (launch.cliPresent === true && (launch.source === "managed" || launch.source === "custom")) {
      state.loginCommand = buildInteractiveLoginCommand(spec, launch, targetAccount, platform);
    }
    pollTimer = setInterval(() => {
      if (state.settled) return;
      const auth = inspectExternalAccountAuth(spec, targetAccount, env, platform);
      if (auth.authPresent === true) complete(auth);
    }, 600);
    pollTimer.unref?.();
  } else {
    const launch = launchOverride ?? resolveExternalLoginLaunch(spec, entry?.command ?? "", loginArgs, env, platform);
    if (!launch.cliPresent && launch.source === "missing") {
      stopTimers();
      cleanupTempHome();
      const loginCliList = spec.loginCli ?? spec.executables;
      const sharesCli = loginCliList.some((name) => spec.executables.includes(name));
      const names = loginCliList.join(" / ");
      throw new Error(sharesCli ? `\u672A\u68C0\u6D4B\u5230 ${names} \u53EF\u6267\u884C\u6587\u4EF6\uFF0C\u8BF7\u5148\u5B89\u88C5\u5B98\u65B9 CLI \u6216\u586B\u5199\u81EA\u5B9A\u4E49\u547D\u4EE4\u8DEF\u5F84\u3002` : `${spec.name} \u767B\u5F55\u9700\u8981\u72EC\u7ACB\u5B89\u88C5\u5B98\u65B9 ${names} CLI \u5E76\u52A0\u5165 PATH\uFF08\u6258\u7BA1\u5305\u4E0E\u81EA\u5B9A\u4E49\u547D\u4EE4\u8DEF\u5F84\u4EC5\u7528\u4E8E\u8FD0\u884C\u5165\u53E3 ${spec.executables.join(" / ")}\uFF09\u3002`);
    }
    const childEnv = {
      ...env,
      ...spec.staticEnv ?? {},
      ...accountIsolationEnv(spec, targetAccount, platform)
    };
    try {
      child = spawn(launch.command, launch.args, {
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: platform === "win32" && /\.(?:cmd|bat)$/i.test(launch.command)
      });
    } catch (error) {
      stopTimers();
      cleanupTempHome();
      throw new Error(`\u542F\u52A8\u767B\u5F55\u8FDB\u7A0B\u5931\u8D25\uFF1A${error.message}`);
    }
    const onChunk = (chunk) => {
      const full = `${output}${stripAnsi(chunk)}`;
      let changed = false;
      if (!state.authUrl) {
        const url = extractUrlFromText(full);
        if (url) {
          state.authUrl = url;
          if (!state.autoOpensBrowser && !state.browserOpened) {
            state.browserOpened = browserOpen.openSystemBrowser(url, { env, platform, disabled: Boolean(launchOverride) });
          }
          changed = true;
        }
      }
      if (!state.deviceCode && strategy === "cli-device") {
        const code = extractDeviceCodeFromText(full);
        if (code) {
          state.deviceCode = code;
          changed = true;
        }
      }
      if (changed) {
        state.message = state.deviceCode ? state.browserOpened ? "\u5DF2\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00\u767B\u5F55\u9875\uFF0C\u8BF7\u8F93\u5165\u4E0B\u65B9\u8BBE\u5907\u7801\u5B8C\u6210\u6388\u6743\u3002" : "\u8BF7\u5728\u5B98\u65B9\u767B\u5F55\u9875\u8F93\u5165\u4E0B\u65B9\u8BBE\u5907\u7801\u5B8C\u6210\u6388\u6743\u3002" : `\u5DF2\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00 ${spec.name} \u5B98\u65B9\u767B\u5F55\u9875\uFF0C\u5B8C\u6210\u540E\u5C06\u81EA\u52A8\u8FD4\u56DE\u3002`;
        notifyWaiters();
      }
      output = appendBoundedOutput(output, chunk, 2500);
    };
    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);
    child.on("error", (error) => fail(`\u767B\u5F55\u8FDB\u7A0B\u9519\u8BEF\uFF1A${error.message}`));
    child.on("close", (code) => {
      if (state.settled) return;
      const auth = inspectExternalAccountAuth(spec, targetAccount, env, platform);
      if (code === 0 || auth.authPresent === true) {
        complete(auth);
      } else {
        const tail = output.trim().slice(-300);
        fail(`\u5B98\u65B9\u767B\u5F55\u672A\u5B8C\u6210\uFF08exit ${code ?? -1}\uFF09${tail ? `\uFF1A${tail}` : ""}`);
      }
    });
  }
  return {
    get status() {
      return state.status;
    },
    snapshot() {
      return {
        jobId: state.jobId,
        provider: state.provider,
        strategy: state.strategy,
        autoOpensBrowser: state.autoOpensBrowser,
        browserOpened: state.browserOpened,
        accountId: state.accountId,
        accountLabel: state.accountLabel,
        isNew: state.isNew,
        methodId: state.methodId,
        methodLabel: state.methodLabel,
        status: state.status,
        authUrl: state.authUrl,
        deviceCode: state.deviceCode,
        loginCommand: state.loginCommand,
        message: state.message,
        ...state.error ? { error: state.error } : {},
        ...state.duplicate ? { duplicate: true, existingAccount: state.existingAccount } : {}
      };
    },
    waitInitial(ms = 2500) {
      const ready = state.status !== "waiting" || state.strategy === "cli-interactive" || (state.strategy === "cli-device" ? Boolean(state.authUrl && state.deviceCode) : Boolean(state.authUrl));
      if (ready) return Promise.resolve(this.snapshot());
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(t);
          waiters.delete(done);
          resolve(this.snapshot());
        };
        const t = setTimeout(done, ms);
        t.unref?.();
        waiters.add(done);
      });
    },
    cancel() {
      if (state.settled) return;
      state.settled = true;
      stopTimers();
      terminateChildProcess(child, platform);
      cleanupTempHome();
      state.status = "cancelled";
      state.message = "\u5DF2\u53D6\u6D88\u5B98\u65B9\u767B\u5F55\u3002";
      notifyWaiters();
    }
  };
}
export {
  buildExternalAgentProfile,
  buildExternalAgentsUpstreamConfig,
  extractPublicAcpIdentity,
  isExternalAgentProjectedProfile,
  probeExternalAgentHandshake,
  projectExternalAgentsAcp,
  startExternalAcpLoginJob,
  startExternalLoginFlowJob
};
