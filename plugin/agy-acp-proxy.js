import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyGoogleLoadBalance, googleUsageRef } from "./account-balancer.js";
import { acquireAccountLease } from "./account-leases.js";
import { AGY_COMPACTION_ENV, childCompactionEnv } from "./external-compaction.js";
import { comparablePath, resolveHostDshHome } from "./lib/core/paths.js";
import { isEntrypointModule } from "./lib/core/process.js";
import { markMcpToolsEager, rewriteSessionMcpServers } from "./lib/proxy/agy-mcp-proxy.js";
import { runAcpProxy } from "./lib/proxy/runtime.js";
import { createAcpUsageTracker, USAGE_ENV, writeUsageEvent } from "./usage-spool.js";
const GOOGLE_AGENT_PROVIDER = "google-ai-plan";
function resolveGoogleAccountId(selection, env = process.env) {
  if (selection?.balanced === true && typeof selection.accountId === "string" && selection.accountId.length > 0) {
    return selection.accountId;
  }
  try {
    const dshHome = resolveHostDshHome(env);
    const raw = JSON.parse(readFileSync(join(dshHome, "provider-google-accounts.json"), "utf8"));
    const accounts = Array.isArray(raw?.accounts) ? raw.accounts.filter((account) => account !== null && typeof account === "object" && typeof account.id === "string" && account.id.length > 0) : [];
    const ref = env[USAGE_ENV.ref];
    if (typeof ref === "string" && ref.length > 0) {
      const byRef = accounts.find((account) => {
        const accountRef = typeof account.usageRef === "string" && account.usageRef.length > 0 ? account.usageRef : googleUsageRef(account.id);
        return accountRef === ref;
      });
      if (byRef !== void 0) return byRef.id;
    }
    const geminiDir = typeof env.ANTIGRAVITY_GEMINI_DIR === "string" ? env.ANTIGRAVITY_GEMINI_DIR.trim() : "";
    if (geminiDir.length > 0) {
      const wanted = comparablePath(geminiDir);
      const byDir = accounts.find((account) => typeof account.dir === "string" && account.dir.trim().length > 0 && comparablePath(join(account.dir.trim(), ".gemini")) === wanted);
      if (byDir !== void 0) return byDir.id;
    }
    const active = accounts.find((account) => account.id === raw?.active);
    if (active !== void 0) return active.id;
  } catch {
  }
  return "";
}
function startAgyAcpProxy(argv, io = process) {
  const [command, ...args] = argv;
  if (typeof command !== "string" || command.length === 0) throw new Error("agy-acp-proxy: missing official CLI executable");
  const selection = applyGoogleLoadBalance({ args, env: process.env });
  const childEnv = childCompactionEnv(selection.env, AGY_COMPACTION_ENV);
  const accountId = resolveGoogleAccountId(selection, process.env);
  const lease = acquireAccountLease({ providerId: GOOGLE_AGENT_PROVIDER, accountId });
  const usageProvider = process.env[USAGE_ENV.provider];
  const usageRef = selection.balanced ? selection.usageRef : process.env[USAGE_ENV.ref];
  const usageSpool = process.env[USAGE_ENV.spool];
  const usageTracker = usageProvider && usageRef && usageSpool ? createAcpUsageTracker({
    providerId: usageProvider,
    ref: usageRef,
    write: (event) => writeUsageEvent(event, usageSpool)
  }) : void 0;
  return runAcpProxy({
    name: "agy-acp-proxy",
    label: "agy ACP",
    argv: [command, ...selection.args],
    env: childEnv,
    io,
    usageTracker,
    releaseLease: () => lease.release(),
    onClientLine: async ({ line, parsed, onCleanup }) => {
      let out = line;
      let forwarded;
      try {
        forwarded = parsed;
        const rewritten = await rewriteSessionMcpServers(parsed);
        if (rewritten.message !== parsed) out = JSON.stringify(rewritten.message);
        onCleanup(rewritten.close);
      } catch {
      }
      return { forwardLine: out, request: forwarded };
    }
  });
}
function isProxyEntrypoint(scriptUrl, argv1 = process.argv[1]) {
  return isEntrypointModule(scriptUrl, argv1);
}
if (isProxyEntrypoint(import.meta.url)) {
  startAgyAcpProxy(process.argv.slice(2));
}
export {
  isProxyEntrypoint,
  markMcpToolsEager,
  rewriteSessionMcpServers,
  startAgyAcpProxy
};
