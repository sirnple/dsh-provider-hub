import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizedTokenUsage, usageAttempt, usageOutcome } from "./usage-hooks.js";
import { USAGE_ENV, usageSpoolDir } from "./usage-spool.js";
import { AGY_COMPACTION_ENV, antigravityCompactionValue } from "./external-compaction.js";
import { findExecutableOnHost, getClientSourcePreference, resolveManagedClientLaunch } from "./agent-clients.js";
import { checkAccountInUse, decrementInFlight, incrementInFlight } from "./account-leases.js";
import { openSystemBrowser } from "./browser-open.js";
import { atomicWriteJsonSync, removeDirIfEmpty } from "./lib/core/fs-atomic.js";
import { resolveConfigEditor, findAcpAdapterEntry, createEditorContextTracker } from "./lib/agents/acp-projection.js";
import { LOGIN_JOB_TTL_MS, appendBoundedOutput, createLoginJobRegistry, extractUrlFromText, stripAnsi } from "./lib/agents/login-runner.js";
const GOOGLE_AGENT_PROVIDER = "google-ai-plan";
const GOOGLE_SYSTEM_USAGE_REF = "GOOGLE_AI_PLAN_SYSTEM";
const AGY_ACP_PROXY = fileURLToPath(new URL("./agy-acp-proxy.js", import.meta.url));
const AGY_DSH_ALLOW_ENV = "DSH_ACP_ANTIGRAVITY_ALLOW_DSH_TOOLS";
const ROOT = () => join(homedir(), ".dsh-provider-google-accounts");
const loginJobs = createLoginJobRegistry({
  terminate: (job) => {
    try {
      job.child?.kill();
    } catch {
    }
  },
  cleanup: (job) => {
    if (job.dir && !job.committed) {
      try {
        rmSync(job.dir, { recursive: true, force: true });
      } catch {
      }
      removeDirIfEmpty(ROOT());
    }
  }
});
const STATE = () => join(process.env.DSH_HOME || join(homedir(), ".dsh"), "provider-google-accounts.json");
const duplicateMessage = (display) => `\u8D26\u53F7\u300C${display}\u300D\u5DF2\u6DFB\u52A0\u8FC7\uFF0C\u65E0\u9700\u91CD\u590D\u6DFB\u52A0\u3002\u5982\u9700\u6DFB\u52A0\u5176\u4ED6\u8D26\u53F7\uFF0C\u8BF7\u5728\u6D4F\u89C8\u5668\u5207\u6362\u8D26\u53F7\u540E\u91CD\u8BD5\u3002`;
const duplicateGoogleAccount = (next, email) => {
  const emailKey = String(email || "").trim().toLowerCase();
  if (!emailKey) return void 0;
  return next.accounts.find((account) => String(account.email || "").trim().toLowerCase() === emailKey);
};
const emptyStore = () => ({ version: 1, accounts: [], active: "", dismissedHostEmails: [], loadBalance: false });
const normalizeAccount = (account) => {
  if (!account || typeof account !== "object" || typeof account.id !== "string" || account.id.length === 0) return void 0;
  const dir = typeof account.dir === "string" ? account.dir : "";
  const source = account.source === "synced" || account.source === "isolated" ? account.source : dir ? "isolated" : "synced";
  return {
    id: account.id,
    dir,
    source,
    email: typeof account.email === "string" ? account.email : "",
    alias: typeof account.alias === "string" ? account.alias : "",
    label: typeof account.label === "string" ? account.label : "",
    usageRef: typeof account.usageRef === "string" && account.usageRef.length > 0 ? account.usageRef : source === "synced" ? GOOGLE_SYSTEM_USAGE_REF : googleUsageRef(account.id)
  };
};
const normalizeStore = (value) => {
  if (!value || value.version !== 1 || !Array.isArray(value.accounts)) return emptyStore();
  return {
    version: 1,
    accounts: value.accounts.map(normalizeAccount).filter(Boolean),
    active: typeof value.active === "string" ? value.active : "",
    dismissedHostEmails: Array.isArray(value.dismissedHostEmails) ? [...new Set(value.dismissedHostEmails.filter((email) => typeof email === "string" && email.trim()).map((email) => email.trim().toLowerCase()))] : [],
    loadBalance: value.loadBalance === true
  };
};
const load = () => {
  try {
    return normalizeStore(JSON.parse(readFileSync(STATE(), "utf8")));
  } catch {
    return emptyStore();
  }
};
const save = (s) => {
  atomicWriteJsonSync(STATE(), s, { throwOnError: true });
};
let systemIdentity = { email: "", checkedAt: 0 };
let systemIdentityPending;
const SYSTEM_IDENTITY_TTL_MS = 6e4;
function rememberSystemIdentity(email) {
  systemIdentity = { email: email || systemIdentity.email, checkedAt: Date.now() };
}
async function refreshGoogleSystemIdentity(command = resolveAgy()) {
  if (systemIdentity.email && Date.now() - systemIdentity.checkedAt < SYSTEM_IDENTITY_TTL_MS) return systemIdentity.email;
  if (systemIdentityPending) return systemIdentityPending;
  systemIdentityPending = status(command, null).then((result) => {
    if (result.email) rememberSystemIdentity(result.email);
    return systemIdentity.email;
  }).catch(() => systemIdentity.email).finally(() => {
    systemIdentityPending = void 0;
  });
  return systemIdentityPending;
}
async function syncHostGoogleAccount(command, store, { force = false } = {}) {
  const host = await status(command, null);
  if (host.ready === true) {
    const hostEmail = host.email || "";
    const key = (hostEmail || "__host__").toLowerCase();
    rememberSystemIdentity(hostEmail);
    const existing = store.accounts.find((a) => a.source === "synced" || !a.dir);
    if (existing !== void 0) {
      let changed2 = false;
      const oldEmail = existing.email || "";
      if (hostEmail && existing.email !== hostEmail) {
        existing.email = hostEmail;
        changed2 = true;
      }
      const oldLabel = existing.label || "";
      if (!oldLabel || oldLabel === oldEmail || oldLabel === existing.id) {
        const nextLabel = hostEmail;
        if (existing.label !== nextLabel) {
          existing.label = nextLabel;
          changed2 = true;
        }
      }
      if (existing.source !== "synced") {
        existing.source = "synced";
        changed2 = true;
      }
      if (existing.source === "synced" && existing.usageRef !== GOOGLE_SYSTEM_USAGE_REF) {
        existing.usageRef = GOOGLE_SYSTEM_USAGE_REF;
        changed2 = true;
      }
      if (!store.active || store.active === "system") {
        store.active = existing.id;
        changed2 = true;
      }
      if (changed2) save(store);
      return { hostSyncAvailable: false, hostEmail, hostReady: true, synced: true, accountId: existing.id };
    }
    let dismissed = store.dismissedHostEmails.includes(key);
    if (force === true && dismissed) {
      store.dismissedHostEmails = store.dismissedHostEmails.filter((email) => email !== key);
      dismissed = false;
    }
    if (dismissed) return { hostSyncAvailable: true, hostEmail, hostReady: true, synced: false };
    let id = "google-host";
    if (store.accounts.some((a) => a.id === id)) {
      let suffix = 2;
      while (store.accounts.some((a) => a.id === `google-host-${suffix}`)) suffix += 1;
      id = `google-host-${suffix}`;
    }
    store.accounts.push({
      id,
      dir: "",
      source: "synced",
      email: hostEmail,
      alias: "",
      label: hostEmail || "\u672C\u673A agy \u8D26\u53F7",
      usageRef: GOOGLE_SYSTEM_USAGE_REF
    });
    if (!store.active || store.active === "system") store.active = id;
    save(store);
    return { hostSyncAvailable: false, hostEmail, hostReady: true, synced: true, accountId: id };
  }
  let changed = false;
  if (store.active === "system") {
    store.active = store.accounts[0]?.id ?? "";
    changed = true;
  }
  if (changed) save(store);
  return { hostSyncAvailable: false, hostEmail: "", hostReady: false, synced: false };
}
function resolveAgy(configured = "", env = process.env) {
  const win = process.platform === "win32";
  const systemCandidates = [
    win ? env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "agy", "bin", "agy.exe") : "" : "",
    win ? join(homedir(), ".local", "bin", "agy.exe") : join(homedir(), ".local", "bin", "agy")
  ];
  const systemPath = systemCandidates.find((p) => p && existsSync(p));
  const explicit = typeof configured === "string" ? configured.trim() : "";
  const managed = resolveManagedClientLaunch("google-ai-plan", { env });
  if (managed.installed !== true) {
    const legacy = [configured, ...systemCandidates].find((p) => p && existsSync(p));
    return legacy || "agy";
  }
  if (explicit.length > 0) return explicit;
  const managedPath = managed.command || managed.directCommand;
  const preference = getClientSourcePreference("google-ai-plan", { env });
  if (preference === "system") {
    const pathBinary = systemPath ?? findExecutableOnHost(["agy"], env, process.platform);
    return pathBinary ?? managedPath ?? "agy";
  }
  return managedPath || systemPath || "agy";
}
function isolatedEnv(account) {
  if (!account || !account.dir) return process.env;
  return { ...process.env, HOME: account.dir, USERPROFILE: account.dir, ANTIGRAVITY_GEMINI_DIR: join(account.dir, ".gemini"), ANTIGRAVITY_APP_DATA_DIR: join(account.dir, ".app"), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
}
function run(command, args, { env = process.env, cwd, input, timeoutMs = 2e4 } = {}) {
  return new Promise((resolve) => {
    let stdout = "", stderr = "", settled = false;
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: [input === void 0 ? "ignore" : "pipe", "pipe", "pipe"] });
    if (input !== void 0) {
      child.stdin.on("error", () => {
      });
      child.stdin.end(input);
    }
    child.stdout?.on("data", (b) => {
      stdout += String(b);
    });
    child.stderr?.on("data", (b) => {
      stderr += String(b);
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
      }
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({ code: -1, stdout, stderr: `${stderr}
${e.message}` });
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({ code: code ?? -1, stdout, stderr });
      }
    });
  });
}
async function status(command, account) {
  const r = await run(command, ["login", "--status"], { env: isolatedEnv(account), timeoutMs: 12e3 });
  const m = /Signed in as\s+([^\s()]+@[^\s()]+)/i.exec(`${r.stdout}
${r.stderr}`);
  if (r.code === 0) return { ready: true, email: m?.[1] };
  const detail = `${r.stderr || r.stdout || ""}`.trim().replace(/\s+/g, " ").slice(0, 240);
  return { ready: false, email: m?.[1], error: detail || `agy login --status exit ${r.code}` };
}
async function listGoogleAccounts(command) {
  const store = load();
  const sync = await syncHostGoogleAccount(command, store);
  if (store.accounts.length > 0 && !store.accounts.some((a) => a.id === store.active)) {
    store.active = store.accounts[0].id;
    save(store);
  }
  let saveNeeded = false;
  const rows = store.accounts.map((a) => {
    const usageCheck = checkAccountInUse({ providerId: GOOGLE_AGENT_PROVIDER, accountId: a.id });
    return {
      account: a,
      id: a.id,
      label: a.alias || a.email || a.label || a.id,
      rawLabel: a.alias || a.email || a.label || a.id,
      alias: a.alias || "",
      email: a.email || "",
      source: a.dir ? "isolated" : "synced",
      active: store.active === a.id,
      system: false,
      ready: false,
      inUse: usageCheck.inUse,
      inUseCount: usageCheck.count
    };
  });
  await Promise.all(rows.map(async (row) => {
    const account = row.account;
    if (!account.dir) {
      row.ready = Boolean(sync.hostReady);
      return;
    }
    const result = await status(command, account);
    row.ready = Boolean(result.ready);
    if (result.email) {
      const oldEmail = account.email || "";
      const emailChanged = account.email !== result.email;
      row.email = result.email;
      if (emailChanged) {
        account.email = result.email;
        if (!account.label || account.label === oldEmail || account.label === account.id) account.label = result.email;
        saveNeeded = true;
      }
      const label = account.alias || account.email || account.label || account.id;
      row.label = label;
      row.rawLabel = label;
    }
  }));
  if (saveNeeded) save(store);
  return {
    accounts: rows.map(({ account: _account, ...row }) => row),
    active: store.active || "",
    loadBalance: store.loadBalance === true,
    hostSyncAvailable: Boolean(sync.hostSyncAvailable),
    hostEmail: sync.hostEmail || ""
  };
}
function googleUsageRef(id) {
  return id === "system" || id === "google-host" ? GOOGLE_SYSTEM_USAGE_REF : `GOOGLE_AI_PLAN_${id.replace(/[^a-z0-9]+/gi, "_").toUpperCase()}`;
}
function listGoogleUsageAccounts() {
  const store = load();
  const active = store.active || "";
  const rows = store.accounts.map((a) => ({
    id: a.id,
    ref: a.usageRef || googleUsageRef(a.id),
    label: a.alias || a.email || a.label || a.id,
    active: active === a.id,
    system: false
  }));
  if (rows.length === 0 && systemIdentity.email) {
    const key = systemIdentity.email.toLowerCase();
    if (!store.dismissedHostEmails.includes(key)) {
      rows.push({ id: "google-host", ref: GOOGLE_SYSTEM_USAGE_REF, label: systemIdentity.email, active: true, system: false });
    }
  }
  return rows;
}
function activeGoogleUsageRef() {
  const store = load();
  const account = store.accounts.find((a) => a.id === store.active);
  return account ? account.usageRef || googleUsageRef(account.id) : GOOGLE_SYSTEM_USAGE_REF;
}
async function queryGoogleUsage(command = resolveAgy(), ref) {
  const store = load();
  const account = ref === void 0 ? void 0 : store.accounts.find((a) => (a.usageRef || googleUsageRef(a.id)) === ref);
  const result = await run(command, ["usage", "--json"], { env: isolatedEnv(account), timeoutMs: 3e4 });
  if (result.code !== 0) throw new Error(`agy usage exit ${result.code}: ${(result.stderr || result.stdout).trim().slice(0, 180)}`);
  let parsed;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch {
    throw new Error("agy usage returned invalid JSON");
  }
  if (parsed?.status !== "SUCCESS") throw new Error(`agy usage status ${parsed?.status ?? "missing"}: ${String(parsed?.error ?? "").slice(0, 160)}`);
  const groups = Array.isArray(parsed?.command?.data?.groups) ? parsed.command.data.groups : [];
  const meters = [];
  for (const [groupIndex, group] of groups.entries()) {
    if (!group || typeof group !== "object" || !Array.isArray(group.buckets)) continue;
    const family = /gemini/i.test(String(group.name ?? "")) ? "gemini" : /claude|gpt/i.test(String(group.name ?? "")) ? "thirdparty" : `group${groupIndex}`;
    for (const bucket of group.buckets) {
      if (!bucket || typeof bucket !== "object") continue;
      const remaining = Number(bucket.remaining_fraction);
      if (!Number.isFinite(remaining)) continue;
      const period = bucket.window === "5h" ? "fiveHour" : bucket.window === "weekly" ? "weekly" : bucket.window === "monthly" ? "monthly" : "";
      if (period === "") continue;
      const meter = {
        id: `google:${family}:${period}`,
        label: `${String(group.name ?? "Antigravity").slice(0, 60)} \xB7 ${String(bucket.name ?? period).replace(/\s+Remaining$/i, "").slice(0, 60)}`,
        percent: Math.round(Math.max(0, Math.min(1, 1 - remaining)) * 1e4) / 100,
        status: "ok"
      };
      if (typeof bucket.reset_time === "string" && bucket.reset_time.length > 0) meter.resetsAt = bucket.reset_time;
      meters.push(meter);
    }
  }
  if (meters.length === 0) throw new Error("agy usage response contained no quota buckets");
  return { fields: [], meters };
}
async function projectGoogleAcp(ctx, command = resolveAgy(), compaction) {
  const editor = resolveConfigEditor(ctx);
  if (typeof editor?.edit !== "function" || typeof editor?.entries !== "function") return false;
  const entry = findAcpAdapterEntry(editor);
  if (!entry) return false;
  const store = load();
  if (store.accounts.length === 0) await syncHostGoogleAccount(command, store);
  const account = store.accounts.find((a) => a.id === store.active) ?? store.accounts[0];
  if (!account) {
    await editor.edit(entry, (current) => {
      const agents = { ...current?.agents ?? {} };
      if (!Object.hasOwn(agents, GOOGLE_AGENT_PROVIDER)) return current;
      delete agents[GOOGLE_AGENT_PROVIDER];
      return { ...current, agents };
    });
    return true;
  }
  const label = account.alias || account.email || account.label || account.id;
  const isolated = Boolean(account.dir);
  const env = {
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    [AGY_COMPACTION_ENV]: antigravityCompactionValue(compaction),
    [USAGE_ENV.provider]: GOOGLE_AGENT_PROVIDER,
    [USAGE_ENV.ref]: account.usageRef || googleUsageRef(account.id),
    [USAGE_ENV.spool]: usageSpoolDir(),
    [AGY_DSH_ALLOW_ENV]: "1",
    ...isolated ? {
      HOME: account.dir,
      USERPROFILE: account.dir,
      ANTIGRAVITY_GEMINI_DIR: join(account.dir, ".gemini"),
      ANTIGRAVITY_APP_DATA_DIR: join(account.dir, ".app"),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1"
    } : {}
  };
  const agyArgs = ["acp", "--disable-telemetry", "--include-default-customizations=false", ...isolated ? ["--gemini-dir", join(account.dir, ".gemini"), "--app-data-dir", "antigravity-cli"] : []];
  const profile = {
    // Explicit runtime activates the ACP adapter's Antigravity wire handling:
    // it recognizes agy's outer `call_mcp_tool` envelope as the actual DSH tool.
    catalogId: "antigravity-acp",
    runtime: "antigravity",
    name: `Antigravity \xB7 ${label}`,
    command: process.execPath,
    args: [AGY_ACP_PROXY, command, ...agyArgs],
    env,
    loginHint: isolated ? `agy acp --login\uFF08\u9694\u79BB\u76EE\u5F55 ${account.dir}\uFF09` : "agy login"
  };
  await editor.edit(entry, (current) => {
    const agents = { ...current?.agents ?? {} };
    if (JSON.stringify(agents[GOOGLE_AGENT_PROVIDER]) === JSON.stringify(profile)) return current;
    agents[GOOGLE_AGENT_PROVIDER] = profile;
    return { ...current, agents };
  });
  return true;
}
class GoogleAiPlanProvider {
  name = GOOGLE_AGENT_PROVIDER;
  capabilities = Object.freeze({ agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false });
  inheritsParentContext = false;
  settings;
  constructor(settings) {
    this.settings = settings;
  }
  async start(request) {
    const settings = this.settings;
    const command = resolveAgy(settings.command);
    const prompt = typeof request?.prompt === "string" ? request.prompt : Array.isArray(request?.prompt) ? request.prompt.map((x) => x?.text ?? "").join("\n") : JSON.stringify(request?.prompt ?? "");
    const cwd = request?.parent?.session?.header?.cwd || process.cwd();
    const store = load();
    const account = store.accounts.find((a) => a.id === store.active) ?? store.accounts[0];
    const ledgerRef = account ? account.usageRef || googleUsageRef(account.id) : activeGoogleUsageRef();
    if (account?.id) incrementInFlight(GOOGLE_AGENT_PROVIDER, account.id);
    usageAttempt(GOOGLE_AGENT_PROVIDER, ledgerRef, settings.model || void 0);
    const args = ["--print", prompt, "--output-format", "json", "--dangerously-skip-permissions", ...settings.model ? ["--model", settings.model] : []];
    let child;
    let cancelled = false;
    let timedOut = false;
    let timer;
    const result = new Promise((resolve) => {
      let reported = false;
      const finish = (outcome, usage, model = settings.model || void 0) => {
        if (reported) return;
        reported = true;
        if (account?.id) decrementInFlight(GOOGLE_AGENT_PROVIDER, account.id);
        const failed = outcome.stopReason === "error";
        const resolvedModel = model || settings.model || void 0;
        usageOutcome(GOOGLE_AGENT_PROVIDER, ledgerRef, {
          usage: normalizedTokenUsage(usage),
          ...resolvedModel ? { model: resolvedModel } : {},
          failure: failed && !cancelled ? { code: timedOut ? "TIMEOUT" : /429|RESOURCE_EXHAUSTED|quota/i.test(outcome.diagnostic ?? "") ? "QUOTA" : "PROVIDER_ERROR", message: String(outcome.diagnostic ?? "").slice(0, 200) } : null,
          completed: outcome.stopReason === "completed"
        });
        resolve(outcome);
      };
      try {
        child = spawn(command, args, { cwd, env: isolatedEnv(account), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) {
        finish({ output: [], stopReason: "error", diagnostic: String(error?.message ?? error) });
        return;
      }
      let out = "", err = "";
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill();
        } catch {
        }
      }, settings.timeoutMs || 12e4);
      timer.unref?.();
      child.stdout?.on("data", (b) => {
        out += String(b);
      });
      child.stderr?.on("data", (b) => {
        err += String(b);
      });
      child.on("error", (e) => finish({ output: [], stopReason: "error", diagnostic: String(e.message) }));
      child.on("close", (code) => {
        if (timer !== void 0) clearTimeout(timer);
        let parsed;
        try {
          parsed = JSON.parse(out.trim());
        } catch {
        }
        const text = typeof parsed?.response === "string" ? parsed.response.trim() : out.trim();
        const ok = code === 0 && parsed?.status === "SUCCESS";
        finish({ output: text ? [{ type: "text", text }] : [], stopReason: timedOut ? "error" : cancelled ? "aborted" : ok ? "completed" : "error", ...ok ? {} : { diagnostic: (timedOut ? `agy \u8D85\u8FC7 timeoutMs=${settings.timeoutMs || 12e4} \u672A\u7ED3\u675F\uFF0C\u5DF2\u7EC8\u6B62` : parsed?.error || err || `agy exit ${code}`).slice(0, 2e3) } }, parsed?.usage, parsed?.model || settings.model || void 0);
      });
    });
    return { id: `google-${randomUUID()}`, result, dispose: async () => {
      cancelled = true;
      try {
        child?.kill();
      } catch {
      }
    } };
  }
}
function registerGoogleAgent(ctx, settings = {}) {
  const provider = new GoogleAiPlanProvider(settings);
  let registered = false;
  try {
    if (settings.enabled !== false && typeof ctx.subagents?.registerProvider === "function") {
      ctx.subagents.registerProvider(provider);
      registered = true;
    }
  } catch (error) {
    ctx.logger?.warn?.(`provider-agents: Antigravity \u6CE8\u518C\u5931\u8D25 ${error?.message ?? error}`);
  }
  if (typeof ctx.inject !== "function") return;
  const editorContext = createEditorContextTracker();
  ctx.inject(["configEditor"], (child) => {
    editorContext.attach(child);
  });
  ctx.inject(["connection"], (child) => {
    if (typeof child.connection?.fetch?.register !== "function") return;
    const reply = (value, status2 = 200) => new Response(JSON.stringify(value), { status: status2, headers: { "content-type": "application/json" } });
    child.effect(() => () => {
      loginJobs.disposeAll();
      removeDirIfEmpty(ROOT());
    }, "provider-agents: Antigravity login cleanup");
    child.effect(() => child.connection.fetch.register({ path: "/api/provider-google-accounts", methods: ["GET", "POST"], requestBody: "buffered", fetch: async (request) => {
      const command = resolveAgy(settings.command);
      try {
        if (request.method === "GET") return reply({ ok: true, registered, ...await listGoogleAccounts(command) });
        const input = await request.json();
        const store = load();
        if (input.action === "login-start") {
          loginJobs.disposeAll();
          const id = `google-${Date.now().toString(36)}`;
          const dir = join(ROOT(), id);
          mkdirSync(join(dir, ".gemini"), { recursive: true });
          mkdirSync(join(dir, ".app"), { recursive: true });
          const browserMode = input.mode === "browser";
          const interactiveBrowser = browserMode && process.env.DSH_PROVIDER_HUB_NO_BROWSER !== "1";
          const loginArgs = interactiveBrowser ? ["login"] : ["login", "--no-browser"];
          const child2 = spawn(command, loginArgs, { env: isolatedEnv({ dir }), windowsHide: true, stdio: [interactiveBrowser ? "ignore" : "pipe", "pipe", "pipe"] });
          const job = { id, dir, child: child2, output: "", mode: browserMode ? "browser" : "manual", alias: String(input.alias || "").trim(), url: "", browserOpened: interactiveBrowser, code: null, committed: false, finalizing: null };
          loginJobs.set(id, job, { ttlMs: LOGIN_JOB_TTL_MS });
          child2.stdin?.on("error", () => {
          });
          const collect = (b) => {
            const raw = stripAnsi(job.output + String(b));
            if (!job.url) {
              const found = extractUrlFromText(raw);
              if (found && /accounts\.google\.com/i.test(found)) {
                job.url = job.url || found;
                if (job.mode === "browser") job.browserOpened = interactiveBrowser;
              }
            }
            job.output = appendBoundedOutput(job.output, b, 8e3);
          };
          child2.stdout.on("data", collect);
          child2.stderr.on("data", collect);
          child2.on("error", (e) => {
            job.output = `${job.output}
${e.message}`.slice(-8e3);
            job.code = -1;
          });
          job.exit = new Promise((resolve) => child2.on("close", (code) => {
            job.code = code ?? -1;
            resolve(job.code);
          }));
          if (browserMode) {
            for (let n = 0; n < 8 && job.code === null && !job.url; n += 1) await new Promise((r) => setTimeout(r, 100));
            if (job.code !== null && job.code !== 0) {
              loginJobs.remove(id);
              rmSync(dir, { recursive: true, force: true });
              removeDirIfEmpty(ROOT());
              const error = `agy \u767B\u5F55\u542F\u52A8\u5931\u8D25\uFF08exit ${job.code}\uFF09${job.output.trim() ? `\uFF1A${job.output.trim().slice(-400)}` : ""}`;
              return reply({ ok: false, error, auth: { phase: "failed", mode: "browser", message: error } });
            }
            return reply({
              ok: true,
              auth: {
                phase: "waiting",
                mode: "browser",
                url: job.url,
                browserOpened: job.browserOpened,
                message: "\u5DF2\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00 Google \u767B\u5F55\u9875\uFF0C\u5B8C\u6210\u6388\u6743\u540E\u5C06\u81EA\u52A8\u6DFB\u52A0\u8D26\u53F7\u3002"
              }
            });
          }
          for (let n = 0; n < 20 && !job.url; n += 1) await new Promise((r) => setTimeout(r, 150));
          const url = job.url || /https:\/\/accounts\.google\.com[^\s"'<>]+/.exec(job.output)?.[0];
          const browserOpened = url ? openSystemBrowser(url) : false;
          job.browserOpened = browserOpened;
          if (!url) {
            loginJobs.remove(id);
            try {
              job.child.kill();
            } catch {
            }
            try {
              rmSync(dir, { recursive: true, force: true });
            } catch {
            }
            removeDirIfEmpty(ROOT());
          }
          return reply({ ok: Boolean(url), auth: { phase: url ? "waiting" : "failed", mode: "manual", url, browserOpened, message: url ? "\u5DF2\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00 Google \u6388\u6743\u9875\uFF0C\u5B8C\u6210\u540E\u8BF7\u7C98\u8D34\u6388\u6743\u7801\u3002" : job.output.slice(-500) } });
        }
        if (input.action === "login-status") {
          const job = [...loginJobs.values()].at(-1);
          if (!job) return reply({ ok: true, auth: { phase: "idle" } });
          if (job.code === null) {
            return reply({
              ok: true,
              auth: {
                phase: "waiting",
                mode: job.mode,
                url: job.url,
                browserOpened: job.browserOpened,
                message: job.mode === "browser" && job.browserOpened ? "\u5DF2\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00 Google \u767B\u5F55\u9875\uFF0C\u5B8C\u6210\u6388\u6743\u540E\u5C06\u81EA\u52A8\u6DFB\u52A0\u8D26\u53F7\u3002" : "\u7B49\u5F85 Google \u6388\u6743\u5B8C\u6210\u2026"
              }
            });
          }
          if (job.code !== 0) {
            loginJobs.remove(job.id);
            const error = `agy \u767B\u5F55\u672A\u5B8C\u6210\uFF08exit ${job.code}\uFF09${job.output.trim() ? `\uFF1A${job.output.trim().slice(-400)}` : ""}`;
            return reply({ ok: false, error, auth: { phase: "failed", mode: job.mode, message: error } });
          }
          if (!job.finalizing) {
            job.finalizing = (async () => {
              loginJobs.remove(job.id, { terminate: false, cleanup: false });
              const s = await status(command, { dir: job.dir });
              if (!s.ready) {
                rmSync(job.dir, { recursive: true, force: true });
                removeDirIfEmpty(ROOT());
                throw new Error("\u767B\u5F55\u540E\u72B6\u6001\u68C0\u67E5\u672A\u901A\u8FC7");
              }
              const next = load();
              const existing = duplicateGoogleAccount(next, s.email);
              if (existing) {
                rmSync(job.dir, { recursive: true, force: true });
                removeDirIfEmpty(ROOT());
                const message = duplicateMessage(existing.alias || existing.email || existing.id);
                const error = new Error(message);
                error.duplicate = true;
                error.code = "ACCOUNT_ALREADY_EXISTS";
                error.existingAccount = { id: existing.id, label: existing.alias || existing.email || existing.id, email: existing.email || "" };
                error.auth = { phase: "duplicate", duplicate: true, mode: job.mode, message };
                throw error;
              }
              const hadActive = next.accounts.some((a) => a.id === next.active);
              const entry = {
                id: job.id,
                dir: job.dir,
                source: "isolated",
                email: s.email || "",
                alias: job.alias || "",
                label: s.email || job.id,
                usageRef: googleUsageRef(job.id)
              };
              next.accounts.push(entry);
              if (!next.active || next.active === "system" || !hadActive) next.active = entry.id;
              save(next);
              job.committed = true;
              await projectGoogleAcp(editorContext.getCtx() ?? ctx, command);
              return entry;
            })();
          }
          try {
            const entry = await job.finalizing;
            return reply({
              ok: true,
              authenticated: true,
              auth: { phase: "authenticated", message: `\u5DF2\u5B8C\u6210\u767B\u5F55\u5E76\u6DFB\u52A0\u8D26\u53F7\u300C${entry.alias || entry.email || entry.id}\u300D\u3002` },
              ...await listGoogleAccounts(command)
            });
          } catch (error) {
            loginJobs.remove(job.id);
            const message = String(error?.message ?? error);
            if (error?.duplicate === true || error?.code === "ACCOUNT_ALREADY_EXISTS") {
              return reply({
                ok: false,
                duplicate: true,
                code: "ACCOUNT_ALREADY_EXISTS",
                existingAccount: error.existingAccount,
                error: message,
                auth: { phase: "duplicate", duplicate: true, mode: job.mode, message },
                ...await listGoogleAccounts(command)
              });
            }
            if (!job.committed && job.dir) {
              try {
                rmSync(job.dir, { recursive: true, force: true });
              } catch {
              }
              removeDirIfEmpty(ROOT());
            }
            return reply({ ok: false, error: message, auth: { phase: "failed", mode: job.mode, message } });
          }
        }
        if (input.action === "login-submit") {
          const job = [...loginJobs.values()].at(-1);
          if (!job) return reply({ ok: false, error: "\u6CA1\u6709\u7B49\u5F85\u4E2D\u7684\u767B\u5F55" }, 400);
          const code = String(input.code || "").trim();
          if (!code || /[\r\n]/.test(code)) return reply({ ok: false, error: "\u8BF7\u8F93\u5165\u6709\u6548\u6388\u6743\u7801" }, 400);
          job.child.stdin.write(`${code}
`);
          const codeExit = await Promise.race([job.exit, new Promise((r) => setTimeout(() => r(-1), 25e3))]);
          loginJobs.remove(job.id, { terminate: false, cleanup: false });
          const discardJobDir = () => {
            if (job.committed) return;
            try {
              rmSync(job.dir, { recursive: true, force: true });
            } catch {
            }
            removeDirIfEmpty(ROOT());
          };
          try {
            if (codeExit === -1) {
              try {
                job.child.kill();
              } catch {
              }
            }
            if (codeExit !== 0) {
              discardJobDir();
              const error = `agy \u767B\u5F55\u9000\u51FA\u7801 ${codeExit}${job.output.trim() ? `\uFF1A${job.output.trim().slice(-500)}` : ""}`;
              return reply({ ok: false, error, auth: { phase: "failed", message: error } });
            }
            const s = await status(command, { dir: job.dir });
            if (!s.ready) {
              discardJobDir();
              return reply({ ok: false, error: "\u767B\u5F55\u540E\u72B6\u6001\u68C0\u67E5\u672A\u901A\u8FC7", auth: { phase: "failed", message: "\u767B\u5F55\u540E\u72B6\u6001\u68C0\u67E5\u672A\u901A\u8FC7" } });
            }
            const next = load();
            const existing = duplicateGoogleAccount(next, s.email);
            if (existing) {
              discardJobDir();
              const message = duplicateMessage(existing.alias || existing.email || existing.id);
              return reply({
                ok: false,
                duplicate: true,
                code: "ACCOUNT_ALREADY_EXISTS",
                existingAccount: { id: existing.id, label: existing.alias || existing.email || existing.id, email: existing.email || "" },
                error: message,
                auth: { phase: "duplicate", duplicate: true, mode: job.mode, message },
                ...await listGoogleAccounts(command)
              });
            }
            const hadActive = next.accounts.some((a) => a.id === next.active);
            const entry = {
              id: job.id,
              dir: job.dir,
              source: "isolated",
              email: s.email || "",
              alias: String(input.alias || "").trim(),
              label: s.email || job.id,
              usageRef: googleUsageRef(job.id)
            };
            next.accounts.push(entry);
            if (!next.active || next.active === "system" || !hadActive) next.active = entry.id;
            save(next);
            job.committed = true;
            await projectGoogleAcp(editorContext.getCtx() ?? ctx, command);
            return reply({ ok: true, ...await listGoogleAccounts(command) });
          } catch (error) {
            discardJobDir();
            return reply({ ok: false, error: String(error?.message ?? error) }, 500);
          }
        }
        if (input.action === "login-cancel") {
          const job = [...loginJobs.values()].at(-1);
          if (job) {
            loginJobs.remove(job.id);
            try {
              job.child.kill();
            } catch {
            }
          }
          return reply({ ok: true, auth: { phase: "idle" }, ...await listGoogleAccounts(command) });
        }
        if (input.action === "load-balance") {
          store.loadBalance = input.enabled === true;
          save(store);
          return reply({ ok: true, ...await listGoogleAccounts(command) });
        }
        if (input.action === "activate") {
          const target = store.accounts.find((a) => a.id === input.id);
          if (!target) return reply({ ok: false, error: "\u8D26\u53F7\u4E0D\u5B58\u5728" }, 404);
          store.active = target.id;
          save(store);
          await projectGoogleAcp(editorContext.getCtx() ?? ctx, command);
          return reply({ ok: true, ...await listGoogleAccounts(command) });
        }
        if (input.action === "rename") {
          const target = store.accounts.find((a) => a.id === input.id);
          if (!target) return reply({ ok: false, error: "\u8D26\u53F7\u4E0D\u5B58\u5728" }, 404);
          const label = String(input.label ?? "").trim();
          if (!label || label.length > 80) return reply({ ok: false, error: "\u5907\u6CE8\u540D\u9700\u4E3A 1-80 \u4E2A\u5B57\u7B26" }, 400);
          target.alias = label;
          save(store);
          await projectGoogleAcp(editorContext.getCtx() ?? ctx, command);
          return reply({ ok: true, ...await listGoogleAccounts(command) });
        }
        if (input.action === "test") {
          const target = store.accounts.find((a) => a.id === input.id);
          if (!target) return reply({ ok: false, error: "\u8D26\u53F7\u4E0D\u5B58\u5728" }, 404);
          const started = Date.now();
          let result;
          try {
            result = await status(command, target);
          } catch (error) {
            result = { ready: false, error: String(error?.message ?? error) };
          }
          const elapsedMs = Date.now() - started;
          if (result.ready) {
            return reply({
              ok: true,
              id: target.id,
              email: result.email || target.email || "",
              elapsedMs,
              ...await listGoogleAccounts(command)
            });
          }
          return reply({ ok: false, id: target.id, error: result.error || "agy \u767B\u5F55\u72B6\u6001\u68C0\u6D4B\u672A\u901A\u8FC7", elapsedMs });
        }
        if (input.action === "remove") {
          const target = store.accounts.find((a) => a.id === input.id);
          if (!target) return reply({ ok: false, error: "\u8D26\u53F7\u4E0D\u5B58\u5728" }, 404);
          const check = checkAccountInUse({ providerId: GOOGLE_AGENT_PROVIDER, accountId: target.id });
          if (check.inUse) {
            return reply({ ok: false, code: "ACCOUNT_IN_USE", inUse: true, count: check.count, error: check.message }, 409);
          }
          if (target.dir) {
            try {
              rmSync(target.dir, { recursive: true, force: true });
            } catch {
            }
          } else {
            const key = (target.email || "__host__").toLowerCase();
            if (!store.dismissedHostEmails.includes(key)) store.dismissedHostEmails.push(key);
          }
          removeDirIfEmpty(ROOT());
          store.accounts = store.accounts.filter((a) => a.id !== target.id);
          if (store.active === target.id) store.active = store.accounts[0]?.id ?? "";
          save(store);
          await projectGoogleAcp(editorContext.getCtx() ?? ctx, command);
          return reply({ ok: true, ...await listGoogleAccounts(command) });
        }
        if (input.action === "sync-host") {
          const sync = await syncHostGoogleAccount(command, store, { force: true });
          if (sync.synced) await projectGoogleAcp(editorContext.getCtx() ?? ctx, command);
          return reply({ ok: true, synced: Boolean(sync.synced), ...await listGoogleAccounts(command) });
        }
        return reply({ ok: false, error: "\u672A\u77E5\u64CD\u4F5C" }, 400);
      } catch (error) {
        return reply({ ok: false, error: String(error?.message ?? error) }, 500);
      }
    } }), "provider-agents: Antigravity accounts");
  });
}
export {
  GOOGLE_AGENT_PROVIDER,
  GOOGLE_SYSTEM_USAGE_REF,
  GoogleAiPlanProvider,
  LOGIN_JOB_TTL_MS,
  activeGoogleUsageRef,
  googleUsageRef,
  listGoogleAccounts,
  listGoogleUsageAccounts,
  projectGoogleAcp,
  queryGoogleUsage,
  refreshGoogleSystemIdentity,
  registerGoogleAgent,
  resolveAgy,
  syncHostGoogleAccount
};
