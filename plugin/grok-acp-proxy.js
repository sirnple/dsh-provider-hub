import { applyGrokLoadBalance } from "./account-balancer.js";
import { acquireAccountLease } from "./account-leases.js";
import { loadStore } from "./agent-accounts.js";
import { childCompactionEnv, GROK_COMPACTION_ENV } from "./external-compaction.js";
import { comparablePath } from "./lib/core/paths.js";
import { isEntrypointModule } from "./lib/core/process.js";
import { createGrokPermissionBridge, sanitizeAcpRequest } from "./lib/proxy/grok-permission-bridge.js";
import { runAcpProxy } from "./lib/proxy/runtime.js";
import {
  createAcpUsageTracker,
  GROK_ACP_PROVIDER,
  GROK_USAGE_REF,
  usageSpoolDir,
  writeUsageEvent
} from "./usage-spool.js";
import {
  createGrokPermissionBridge as createGrokPermissionBridge2,
  dshNativeDelegationPolicy,
  GROK_PERMISSION_CONFIG_ID,
  GROK_PERMISSION_MODES,
  grokPermissionMetaForMode,
  isDshTransportInstruction,
  rewriteDshTransportText,
  sanitizeAcpRequest as sanitizeAcpRequest2
} from "./lib/proxy/grok-permission-bridge.js";
const GROK_AGENT_PROVIDER = "grok-build";
function resolveGrokAccountId(selection, env = process.env) {
  if (selection?.balanced === true && typeof selection.accountId === "string" && selection.accountId.length > 0) {
    return selection.accountId;
  }
  try {
    const accounts = loadStore()?.accounts;
    if (!Array.isArray(accounts)) return "";
    const grokHome = typeof env?.GROK_HOME === "string" ? env.GROK_HOME.trim() : "";
    if (grokHome.length > 0) {
      const wanted = comparablePath(grokHome);
      const byHome = accounts.find((account) => typeof account?.home === "string" && account.home.length > 0 && comparablePath(account.home) === wanted);
      if (byHome !== void 0) return byHome.id;
    }
    const active = accounts.find((account) => account?.active === true) ?? accounts[0];
    return typeof active?.id === "string" ? active.id : "";
  } catch {
    return "";
  }
}
function grokUsageRef(env = process.env, store) {
  if (typeof env?.GROK_HOME !== "string" || env.GROK_HOME.length === 0) return GROK_USAGE_REF;
  const accounts = (store === void 0 ? loadStore() : store)?.accounts;
  if (!Array.isArray(accounts)) return GROK_USAGE_REF;
  const wanted = comparablePath(env.GROK_HOME);
  const account = accounts.find(
    (entry) => typeof entry?.home === "string" && entry.home.length > 0 && comparablePath(entry.home) === wanted
  );
  return typeof account?.usageRef === "string" && account.usageRef.length > 0 ? account.usageRef : GROK_USAGE_REF;
}
function startGrokAcpProxy(argv, io = process) {
  const [command, ...args] = argv;
  if (typeof command !== "string" || command.length === 0) throw new Error("grok-acp-proxy: missing official CLI executable");
  const selection = applyGrokLoadBalance({ args, env: process.env });
  const usageTracker = createAcpUsageTracker({
    providerId: GROK_ACP_PROVIDER,
    ref: selection.balanced ? selection.usageRef : grokUsageRef(process.env),
    write: (event) => writeUsageEvent(event, usageSpoolDir(process.env))
  });
  const permissionBridge = createGrokPermissionBridge({
    initialMode: args.includes("--always-approve") || args.includes("--yolo") ? "bypassPermissions" : "default"
  });
  const childEnv = childCompactionEnv(selection.env, GROK_COMPACTION_ENV);
  const accountId = resolveGrokAccountId(selection, process.env);
  const lease = acquireAccountLease({ providerId: GROK_AGENT_PROVIDER, accountId });
  return runAcpProxy({
    name: "grok-acp-proxy",
    label: "grok ACP",
    argv: [command, ...args],
    env: childEnv,
    io,
    usageTracker,
    releaseLease: () => lease.release(),
    onClientLine: ({ line, parsed }) => {
      if (parsed === void 0) {
        return { forwardLine: line, request: void 0 };
      }
      let out = line;
      let current = sanitizeAcpRequest(parsed);
      if (current !== parsed) out = JSON.stringify(current);
      if (current === null || typeof current !== "object" || Array.isArray(current)) {
        return { forwardLine: out, request: current };
      }
      const handled = permissionBridge.handleClientMessage(current);
      if (handled.toClient !== null && handled.toClient !== void 0) {
        return { forwardLine: null, localLines: [JSON.stringify(handled.toClient)] };
      }
      const forward = handled.toChild;
      if (forward === null || forward === void 0) return { forwardLine: null };
      if (forward !== current) out = JSON.stringify(forward);
      return { forwardLine: out, request: forward };
    },
    onChildLine: ({ line, parsed }) => {
      if (parsed === void 0) return { outputLine: line, trackNotification: false, trackResponse: false };
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const handled = permissionBridge.handleUpstreamMessage(parsed);
        const trackResponse = !handled.synthetic && !handled.suppressed;
        const trackNotification = !handled.suppressed;
        if (handled.toClient === null || handled.toClient === void 0) {
          return { outputLine: null, trackNotification, trackResponse };
        }
        return {
          outputLine: handled.toClient === parsed ? line : JSON.stringify(handled.toClient),
          trackNotification,
          trackResponse
        };
      }
      return { outputLine: line, trackNotification: true, trackResponse: true };
    }
  });
}
function isProxyEntrypoint(scriptUrl, argv1 = process.argv[1]) {
  return isEntrypointModule(scriptUrl, argv1);
}
if (isProxyEntrypoint(import.meta.url)) {
  startGrokAcpProxy(process.argv.slice(2));
}
export {
  GROK_PERMISSION_CONFIG_ID,
  GROK_PERMISSION_MODES,
  createGrokPermissionBridge2 as createGrokPermissionBridge,
  dshNativeDelegationPolicy,
  grokPermissionMetaForMode,
  grokUsageRef,
  isDshTransportInstruction,
  isProxyEntrypoint,
  rewriteDshTransportText,
  sanitizeAcpRequest2 as sanitizeAcpRequest,
  startGrokAcpProxy
};
