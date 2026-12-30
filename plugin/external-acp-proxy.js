import { applyExternalLoadBalance } from "./account-balancer.js";
import { acquireAccountLease } from "./account-leases.js";
import { isEntrypointModule } from "./lib/core/process.js";
import { resolveExternalLeaseAccountId } from "./lib/proxy/external-store-lite.js";
import { runAcpProxy } from "./lib/proxy/runtime.js";
import { createAcpUsageTracker, USAGE_ENV, writeUsageEvent } from "./usage-spool.js";
function startExternalAcpProxy(argv, io = process, env = process.env) {
  const [command, ...args] = argv;
  if (typeof command !== "string" || command.length === 0) {
    throw new Error("external-acp-proxy: missing official CLI executable");
  }
  const baseEnv = env ?? process.env;
  const usageProvider = baseEnv[USAGE_ENV.provider];
  const selection = usageProvider === void 0 ? void 0 : applyExternalLoadBalance({ providerId: usageProvider, env: baseEnv });
  const effectiveEnv = selection?.balanced === true ? selection.env : baseEnv;
  const usageRef = selection?.balanced === true ? selection.usageRef : effectiveEnv[USAGE_ENV.ref];
  const leaseProviderId = selection?.balanced === true && typeof selection.providerId === "string" && selection.providerId.length > 0 ? selection.providerId : typeof usageProvider === "string" ? usageProvider.trim().toLowerCase() : "";
  const leaseAccountId = resolveExternalLeaseAccountId(leaseProviderId, selection, baseEnv);
  const lease = acquireAccountLease({ providerId: leaseProviderId, accountId: leaseAccountId, env: baseEnv });
  const usageSpool = effectiveEnv[USAGE_ENV.spool];
  const usageTracker = usageProvider && usageRef && usageSpool ? createAcpUsageTracker({
    providerId: usageProvider,
    ref: usageRef,
    write: (event) => writeUsageEvent(event, usageSpool)
  }) : void 0;
  return runAcpProxy({
    name: "external-acp-proxy",
    label: "external ACP",
    argv: [command, ...args],
    env: effectiveEnv,
    io,
    usageTracker,
    releaseLease: () => lease.release(),
    allowWindowsCmdShell: true
  });
}
function isProxyEntrypoint(scriptUrl, argv1 = process.argv[1]) {
  return isEntrypointModule(scriptUrl, argv1);
}
if (isProxyEntrypoint(import.meta.url)) {
  startExternalAcpProxy(process.argv.slice(2));
}
export {
  isProxyEntrypoint,
  startExternalAcpProxy
};
