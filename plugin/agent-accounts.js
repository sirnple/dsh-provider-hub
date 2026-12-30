import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAccountInUse } from "./account-leases.js";
import { withExternalCompaction } from "./external-compaction.js";
import { atomicWriteJsonSync } from "./lib/core/fs-atomic.js";
import { findAcpAdapterEntry, resolveConfigEditor } from "./lib/agents/acp-projection.js";
const ACCOUNT_ID = /^[a-z][a-z0-9-]{0,31}$/;
const PROXY_PATH = fileURLToPath(new URL("./grok-acp-proxy.js", import.meta.url));
const GROK_DSH_ALLOW_RULE = "MCPTool(dshteam_*__*)";
const statePath = () => join(process.env.DSH_HOME || join(homedir(), ".dsh"), "provider-agent-accounts.json");
function defaultStore() {
  return { version: 1, accounts: [], loadBalance: false };
}
function readAuthIdentity(home) {
  try {
    const auth = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));
    for (const value of Object.values(auth)) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      const fields = value;
      const email = typeof fields.email === "string" ? fields.email.trim() : "";
      const first = typeof fields.first_name === "string" ? fields.first_name.trim() : "";
      const last = typeof fields.last_name === "string" ? fields.last_name.trim() : "";
      const name = email || [first, last].filter(Boolean).join(" ");
      const rawUserId = fields.user_id ?? fields.userId ?? fields.sub;
      const userId = typeof rawUserId === "string" ? rawUserId.trim() : typeof rawUserId === "number" ? String(rawUserId) : "";
      if (name || userId) {
        return {
          name,
          email,
          fullName: [first, last].filter(Boolean).join(" "),
          ...userId ? { userId } : {}
        };
      }
    }
  } catch {
  }
  return void 0;
}
function grokIdentityKey(identity) {
  if (!identity || typeof identity !== "object") return "";
  const email = typeof identity.email === "string" ? identity.email.trim().toLowerCase() : "";
  if (email) return `email:${email}`;
  const rawUserId = identity.userId;
  const userId = typeof rawUserId === "string" ? rawUserId.trim().toLowerCase() : typeof rawUserId === "number" ? String(rawUserId).toLowerCase() : "";
  if (userId) return `uid:${userId}`;
  const name = typeof identity.name === "string" ? identity.name.trim().toLowerCase() : "";
  if (name) return `name:${name}`;
  return "";
}
function loadStore() {
  try {
    const value = JSON.parse(readFileSync(statePath(), "utf8"));
    if (value?.version === 1 && Array.isArray(value.accounts)) {
      for (const account of value.accounts) {
        const isAuto = account.autoLabel === true || account.autoLabel === void 0 && /^Grok 账号 \d+$/.test(account.label);
        const identity = isAuto ? readAuthIdentity(account.home) : void 0;
        if (identity?.name) {
          account.label = identity.name.slice(0, 120);
          account.autoLabel = true;
        }
      }
      value.accounts.forEach((account, index) => {
        if (typeof account.usageRef === "string" && account.usageRef.length > 0) return;
        const id = String(account.id ?? "").replace(/[^a-z0-9]+/gi, "_").toUpperCase();
        account.usageRef = index === 0 ? "GROK_BUILD_OAUTH" : `GROK_BUILD_OAUTH_${id}`;
      });
      value.loadBalance = value.loadBalance === true;
      return value;
    }
  } catch {
  }
  return defaultStore();
}
function saveStore(store) {
  atomicWriteJsonSync(statePath(), store, { throwOnError: true });
}
function routeOf(id) {
  return `acp-${id}`;
}
function profile(account, name, launchArgs, compaction) {
  return {
    name,
    catalogId: "grok-build",
    runtime: "grok",
    command: process.execPath,
    // Only server-qualified tools on the DSH bridge server prefix are allowed
    // at launch. Grok's own tools and other MCP servers keep their own rules.
    args: [PROXY_PATH, ...launchArgs, "--allow", GROK_DSH_ALLOW_RULE, "agent", "--no-leader", "stdio"],
    env: withExternalCompaction({
      GROK_HOME: account.home,
      GROK_SUBAGENTS: "0"
    }, compaction),
    loginHint: `set GROK_HOME=${account.home} && grok login`
  };
}
function buildGrokUpstreamConfig(current, store, compaction, launchArgs = []) {
  const base = current !== null && typeof current === "object" ? current : {};
  const active = store.accounts.find((a) => a.active) ?? store.accounts[0];
  const agents = {};
  for (const [id, raw] of Object.entries(base.agents ?? {})) {
    if (id !== "grok" && !id.startsWith("grok-")) agents[id] = raw;
  }
  if (active !== void 0) {
    agents.grok = profile(active, `Grok Build \xB7 ${active.label}`, launchArgs, compaction);
  }
  return {
    ...base,
    agents,
    aiApproval: base.aiApproval ?? false,
    createAgentSessionTool: base.createAgentSessionTool ?? false,
    handoffHistoryTool: true,
    highRiskAction: base.highRiskAction ?? "deny"
  };
}
function buildUpstreamConfig(current, settings, store, compaction) {
  return buildGrokUpstreamConfig(current, store, compaction, [settings.command]);
}
async function applyAccountStore(ctx, settings, store, compaction) {
  const editor = resolveConfigEditor(ctx);
  if (typeof editor?.edit !== "function" || typeof editor?.entries !== "function") throw new Error("profile configEditor is unavailable");
  const entry = findAcpAdapterEntry(editor);
  if (!entry) throw new Error("dsh-acp-adapter profile row is missing");
  await editor.edit(entry, (current) => buildUpstreamConfig(current, settings, store, compaction));
  saveStore(store);
}
function listAccounts(store) {
  const active = store.accounts.find((a) => a.active) ?? store.accounts[0];
  return store.accounts.map((a) => {
    const usageCheck = checkAccountInUse({ providerId: "grok-build", accountId: a.id });
    return {
      id: a.id,
      label: a.label,
      home: a.home,
      active: a.active === true,
      route: active !== void 0 && a.id === active.id ? "acp-grok" : "",
      authFilePresent: (statSync(join(a.home, "auth.json"), { throwIfNoEntry: false })?.size ?? 0) > 0,
      inUse: usageCheck.inUse,
      inUseCount: usageCheck.count,
      loginHint: `set GROK_HOME=${a.home} && grok login`
    };
  });
}
function mutateAccounts(store, input) {
  const next = structuredClone(store);
  const action = input?.action;
  if (action === "load-balance" || action === "set-load-balance") {
    next.loadBalance = input?.enabled === true;
    return next;
  }
  if (action === "add") {
    const label = String(input.label ?? "").trim();
    let id2 = String(input.id ?? "").trim().toLowerCase();
    if (id2 && id2 !== "grok" && !id2.startsWith("grok-")) id2 = `grok-${id2}`;
    if (!id2) {
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 20);
      id2 = slug && slug !== "grok" ? `grok-${slug}` : "";
      for (let n = next.accounts.length + 1; !id2 || next.accounts.some((a) => a.id === id2); n += 1) id2 = `grok-account-${n}`;
    }
    if (!ACCOUNT_ID.test(id2) || id2 === "grok") throw new Error("\u8D26\u53F7 id \u4F7F\u7528\u5C0F\u5199\u5B57\u6BCD\u3001\u6570\u5B57\u548C\u8FDE\u5B57\u7B26\uFF1Bgrok \u4FDD\u7559\u4E3A\u6D3B\u52A8\u8D26\u53F7\u8DEF\u7531\u522B\u540D");
    if (next.accounts.some((a) => a.id === id2)) throw new Error(`\u8D26\u53F7 ${id2} \u5DF2\u5B58\u5728`);
    if (!label) throw new Error("\u8D26\u53F7\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A");
    const home = String(input.home ?? "").trim();
    if (!home || !isAbsolute(home)) throw new Error("GROK_HOME \u5FC5\u987B\u662F\u7EDD\u5BF9\u8DEF\u5F84");
    const usageId = id2.replace(/[^a-z0-9]+/gi, "_").toUpperCase();
    next.accounts.push({ id: id2, label: label.slice(0, 60), home, active: next.accounts.length === 0, usageRef: `GROK_BUILD_OAUTH_${usageId}` });
    return next;
  }
  const id = String(input?.id ?? "");
  const index = next.accounts.findIndex((a) => a.id === id);
  if (index < 0) throw new Error(`\u8D26\u53F7 ${id} \u4E0D\u5B58\u5728`);
  if (action === "activate") {
    for (const a of next.accounts) a.active = a.id === id;
    return next;
  }
  if (action === "rename") {
    const label = String(input.label ?? "").trim();
    if (!label) throw new Error("\u8D26\u53F7\u540D\u4E0D\u80FD\u4E3A\u7A7A");
    next.accounts[index].label = label.slice(0, 60);
    next.accounts[index].autoLabel = false;
    return next;
  }
  if (action === "remove") {
    const wasActive = next.accounts[index].active;
    next.accounts.splice(index, 1);
    if (wasActive && next.accounts.length > 0) next.accounts[0].active = true;
    return next;
  }
  throw new Error("\u672A\u77E5\u8D26\u53F7\u64CD\u4F5C");
}
export {
  ACCOUNT_ID,
  GROK_DSH_ALLOW_RULE,
  applyAccountStore,
  buildGrokUpstreamConfig,
  buildUpstreamConfig,
  defaultStore,
  grokIdentityKey,
  listAccounts,
  loadStore,
  mutateAccounts,
  readAuthIdentity,
  routeOf,
  saveStore
};
