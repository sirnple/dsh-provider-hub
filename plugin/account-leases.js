import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync, removeDirIfEmpty } from "./lib/core/fs-atomic.js";
import { resolveHostDshHome } from "./lib/core/paths.js";
import { isPidAlive } from "./lib/core/process.js";
function leaseDir(env = process.env) {
  return join(resolveHostDshHome(env), "provider-active-leases");
}
function safeNamePart(value, fallback) {
  const cleaned = String(value ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
  return cleaned.length > 0 ? cleaned : fallback;
}
function acquireAccountLease({ providerId, accountId, pid = process.pid, env = process.env } = {}) {
  const provider = typeof providerId === "string" ? providerId.trim() : "";
  const account = typeof accountId === "string" ? accountId.trim() : "";
  if (provider.length === 0 || account.length === 0) return { file: "", release() {
  } };
  const dir = leaseDir(env);
  const file = join(
    dir,
    `${safeNamePart(provider, "provider")}--${safeNamePart(account, "account")}--${pid}-${randomUUID().slice(0, 8)}.json`
  );
  try {
    atomicWriteFileSync(file, JSON.stringify({ providerId: provider, accountId: account, pid, startedAt: Date.now() }));
  } catch {
    return { file: "", release() {
    } };
  }
  let released = false;
  return {
    file,
    release() {
      if (released) return;
      released = true;
      try {
        unlinkSync(file);
      } catch {
      }
      removeDirIfEmpty(dir);
    }
  };
}
function listActiveAccountLeases({
  providerId,
  accountId = "",
  env = process.env,
  isPidAliveImpl = isPidAlive
} = {}) {
  const dir = leaseDir(env);
  let files = [];
  try {
    files = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return { count: 0, pids: [], entries: [] };
  }
  const entries = [];
  let removed = false;
  for (const name of files) {
    const file = join(dir, name);
    let entry;
    try {
      entry = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      try {
        unlinkSync(file);
        removed = true;
      } catch {
      }
      continue;
    }
    if (entry === null || typeof entry !== "object" || Array.isArray(entry) || !isPidAliveImpl(entry.pid)) {
      try {
        unlinkSync(file);
        removed = true;
      } catch {
      }
      continue;
    }
    if (entry.providerId !== providerId) continue;
    if (accountId && entry.accountId !== accountId) continue;
    entries.push(entry);
  }
  if (removed) removeDirIfEmpty(dir);
  return {
    count: entries.length,
    pids: entries.map((entry) => entry.pid),
    entries
  };
}
const inFlight = /* @__PURE__ */ new Map();
function resetInFlight() {
  inFlight.clear();
}
function incrementInFlight(providerId, accountKey) {
  const provider = String(providerId ?? "");
  if (provider.length === 0) return 0;
  const key = String(accountKey ?? "");
  let accounts = inFlight.get(provider);
  if (accounts === void 0) {
    accounts = /* @__PURE__ */ new Map();
    inFlight.set(provider, accounts);
  }
  const next = (accounts.get(key) ?? 0) + 1;
  accounts.set(key, next);
  return next;
}
function decrementInFlight(providerId, accountKey) {
  const provider = String(providerId ?? "");
  const key = String(accountKey ?? "");
  const accounts = inFlight.get(provider);
  if (accounts === void 0) return 0;
  const current = accounts.get(key) ?? 0;
  if (current <= 1) {
    accounts.delete(key);
    if (accounts.size === 0) inFlight.delete(provider);
    return 0;
  }
  const next = current - 1;
  accounts.set(key, next);
  return next;
}
function getInFlightCount(providerId, accountKey) {
  const accounts = inFlight.get(String(providerId ?? ""));
  if (accounts === void 0) return 0;
  if (accountKey === void 0 || accountKey === null || accountKey === "") {
    let total = 0;
    for (const count of accounts.values()) total += count;
    return total;
  }
  return accounts.get(String(accountKey)) ?? 0;
}
function checkAccountInUse({
  providerId,
  accountId = "",
  env = process.env,
  isPidAliveImpl = isPidAlive
} = {}) {
  const leases = listActiveAccountLeases({ providerId, accountId, env, isPidAliveImpl });
  const leaseCount = leases.count;
  const inFlightCount = getInFlightCount(providerId, accountId);
  const count = leaseCount + inFlightCount;
  const inUse = count > 0;
  return {
    inUse,
    count,
    leaseCount,
    inFlightCount,
    pids: leases.pids,
    message: inUse ? `\u8BE5\u8D26\u53F7\u5F53\u524D\u6B63\u88AB\u6D3B\u8DC3\u4F1A\u8BDD\u4F7F\u7528\u4E2D\uFF08${count} \u4E2A\u8FD0\u884C\u4E2D\u8FDB\u7A0B/\u8BF7\u6C42\uFF09\uFF0C\u8BF7\u5148\u5173\u95ED\u6216\u5207\u6362\u76F8\u5173\u4F1A\u8BDD\u540E\u518D\u79FB\u9664\u3002` : ""
  };
}
export {
  acquireAccountLease,
  checkAccountInUse,
  decrementInFlight,
  getInFlightCount,
  incrementInFlight,
  isPidAlive,
  leaseDir,
  listActiveAccountLeases,
  resetInFlight
};
