import { spawn } from "node:child_process";
import { checkAccountInUse } from "./account-leases.js";
import { resolveManagedClientLaunch } from "./agent-clients.js";
import {
  createEditorContextTracker,
  scheduleAcpProjectionWithRetry
} from "./lib/agents/acp-projection.js";
import {
  projectExternalAgentsAcp as _projectExternalAgentsAcp,
  probeExternalAgentHandshake as _probeExternalAgentHandshake,
  startExternalLoginFlowJob as _startExternalLoginFlowJob
} from "./lib/agents/external-acp.js";
import {
  findDuplicateExternalAccount,
  findExecutableOnHost as _findExecutableOnHost,
  inspectExternalAccountAuth as _inspectExternalAccountAuth,
  loadExternalAgentStore,
  mutateExternalAgentStore,
  saveExternalAgentStore,
  snapshotExternalAgents,
  syncAllHostExternalAccounts
} from "./lib/agents/external-store.js";
import {
  LOGIN_JOB_TTL_MS,
  appendBoundedOutput,
  createLoginJobRegistry
} from "./lib/agents/login-runner.js";
import {
  accountIsolationEnv as _accountIsolationEnv,
  assertAllowedExternalAgent,
  assertNoClaudeAgentContent,
  customSpecFromEntry,
  validateCustomAgentFields
} from "./lib/agents/specs.js";
import {
  ACCOUNT_ID_PATTERN,
  CUSTOM_AGENT_ID_PATTERN,
  EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_SPECS,
  FORBIDDEN_AGENT_PROVIDER_IDS,
  accountIsolationEnv,
  accountLoginHint,
  assertAllowedExternalAgent as assertAllowedExternalAgent2,
  customSpecFromEntry as customSpecFromEntry2,
  deriveCustomAgentId,
  deriveCustomAgentName,
  externalAgentSpec,
  listAllExternalAgentSpecs,
  routeKeyForExternalAccount,
  usageRefForExternalAccount
} from "./lib/agents/specs.js";
import {
  LOGIN_JOB_TTL_MS as LOGIN_JOB_TTL_MS2,
  extractDeviceCodeFromText
} from "./lib/agents/login-runner.js";
import {
  buildInteractiveLoginCommand,
  defaultExternalAgentStore,
  findExecutableOnHost,
  inspectExternalAccountAuth,
  listExternalAgentUsageProviders,
  loadExternalAgentStore as loadExternalAgentStore2,
  mutateExternalAgentStore as mutateExternalAgentStore2,
  resolveExternalAgentLaunch,
  saveExternalAgentStore as saveExternalAgentStore2,
  snapshotExternalAgents as snapshotExternalAgents2,
  syncAllHostExternalAccounts as syncAllHostExternalAccounts2,
  syncHostExternalAccount
} from "./lib/agents/external-store.js";
import {
  buildExternalAgentProfile,
  buildExternalAgentsUpstreamConfig,
  extractPublicAcpIdentity,
  isExternalAgentProjectedProfile,
  probeExternalAgentHandshake,
  projectExternalAgentsAcp,
  startExternalAcpLoginJob,
  startExternalLoginFlowJob
} from "./lib/agents/external-acp.js";
function jsonReply(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}
function registerExternalAgents(ctx) {
  if (typeof ctx?.inject !== "function") return;
  const acpLoginJobs = /* @__PURE__ */ new Map();
  const loginJobs = createLoginJobRegistry({
    terminate: (job) => {
      try {
        job.child?.kill();
      } catch {
      }
    }
  });
  const editorContext = createEditorContextTracker();
  ctx.inject(["configEditor"], (child) => {
    editorContext.attach(child, "provider-agents: cache external configEditor sub-context");
    scheduleAcpProjectionWithRetry(child, async (projectionChild) => {
      const store = loadExternalAgentStore();
      const { changed } = syncAllHostExternalAccounts(store);
      if (changed) saveExternalAgentStore(store);
      await _projectExternalAgentsAcp(projectionChild, store);
    }, {
      initialDelayMs: 800,
      retryDelayMs: 1e3,
      maxAttempts: 20,
      effectLabel: "provider-agents: project external Agent ACP profiles",
      onError: (error) => {
        ctx.logger?.warn?.(`provider-agents: failed to project external agents: ${String(error?.message ?? error)}`);
      }
    });
  });
  ctx.inject(["connection"], (child) => {
    if (typeof child.connection?.fetch?.register !== "function") return;
    let probing = false;
    child.effect(() => () => {
      for (const job of acpLoginJobs.values()) {
        try {
          job.cancel();
        } catch {
        }
      }
      acpLoginJobs.clear();
      loginJobs.disposeAll();
    }, "provider-agents: external official agents login cleanup");
    child.effect(() => child.connection.fetch.register({
      path: "/api/provider-external-agents",
      methods: ["GET", "POST"],
      requestBody: "buffered",
      fetch: async (request) => {
        try {
          const editorCtx = () => editorContext.getCtx() ?? ctx;
          if (request.method === "GET") {
            const store2 = loadExternalAgentStore();
            const { changed } = syncAllHostExternalAccounts(store2);
            if (changed) {
              const projected2 = await _projectExternalAgentsAcp(editorCtx(), store2);
              if (!projected2) saveExternalAgentStore(store2);
            }
            return jsonReply({ ok: true, version: 1, providers: snapshotExternalAgents(store2) });
          }
          const input = await request.json();
          const store = loadExternalAgentStore();
          if (input?.action === "test-custom") {
            if (probing) return jsonReply({ ok: false, error: "\u5DF2\u6709\u8FDE\u63A5\u63A2\u6D4B\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u7A0D\u5019" });
            probing = true;
            try {
              const rawId = typeof input?.id === "string" ? input.id.trim() : "";
              const rawName = typeof input?.name === "string" ? input.name.trim() : "";
              if (rawId) assertNoClaudeAgentContent("id", rawId);
              if (rawName) assertNoClaudeAgentContent("name", rawName);
              const fields = validateCustomAgentFields({
                name: rawName,
                command: input?.command,
                acpArgs: input?.acpArgs,
                staticEnv: input?.staticEnv
              }, { forTest: true });
              const testId = rawId || "custom-test";
              const testName = rawName || testId;
              const testSpec = customSpecFromEntry(testId, {
                custom: true,
                name: testName,
                summary: "",
                command: fields.command,
                acpArgs: fields.acpArgs,
                staticEnv: fields.staticEnv,
                loginCommandText: "",
                isolation: { mode: "none", envVar: "" }
              });
              const probe = await _probeExternalAgentHandshake(
                testSpec,
                { command: fields.command },
                { id: "host", label: "\u9ED8\u8BA4\u73AF\u5883", source: "synced", system: false, home: "" }
              );
              return jsonReply({ ...probe });
            } finally {
              probing = false;
            }
          }
          if (input?.action === "add-custom-provider" || input?.action === "update-custom-provider") {
            const previousIds = input.action === "add-custom-provider" ? new Set(Object.keys(store.providers ?? {})) : void 0;
            const next2 = mutateExternalAgentStore(store, input);
            const providerId = input.action === "add-custom-provider" ? Object.keys(next2.providers).find((key) => !previousIds?.has(key)) ?? "" : String(input.provider ?? input.id ?? "").trim();
            const projected2 = await _projectExternalAgentsAcp(editorCtx(), next2);
            if (!projected2) saveExternalAgentStore(next2);
            return jsonReply({
              ok: true,
              provider: providerId,
              providers: snapshotExternalAgents(next2)
            });
          }
          const spec = assertAllowedExternalAgent(input?.provider, store);
          if (input?.action === "test") {
            if (probing) return jsonReply({ ok: false, error: "\u5DF2\u6709\u8FDE\u63A5\u63A2\u6D4B\u6B63\u5728\u8FD0\u884C\uFF0C\u8BF7\u7A0D\u5019" });
            probing = true;
            try {
              const entry = store.providers[spec.id] ?? { command: "", accounts: [] };
              const account = entry.accounts.find((item) => item.id === (input.accountId || entry.active)) ?? entry.accounts[0] ?? { id: "host", label: "\u672C\u673A\u767B\u5F55", source: "synced", system: false, home: "" };
              const probe = await _probeExternalAgentHandshake(spec, entry, account);
              return jsonReply({ ...probe, providers: snapshotExternalAgents(store) });
            } finally {
              probing = false;
            }
          }
          if (input?.action === "login-flow-start" || input?.action === "acp-login-start") {
            const prev = acpLoginJobs.get(spec.id);
            if (prev) {
              prev.cancel();
              acpLoginJobs.delete(spec.id);
            }
            const entry = store.providers[spec.id] ?? { enabled: true, command: "", active: "", accounts: [], dismissedHost: false };
            const job = _startExternalLoginFlowJob({
              spec,
              entry,
              accountId: input.accountId,
              label: input.label,
              methodId: input.methodId,
              onComplete: async ({ isNew, targetAccount, rawLabel, publicName, identityKey }) => {
                const latest = loadExternalAgentStore();
                if (!latest.providers[spec.id]) {
                  latest.providers[spec.id] = { enabled: true, command: entry.command ?? "", active: "", accounts: [], dismissedHost: false, loadBalance: false };
                }
                const targetEntry = latest.providers[spec.id];
                if (isNew) {
                  const duplicate2 = findDuplicateExternalAccount(spec, targetEntry, process.env, process.platform, typeof identityKey === "string" ? identityKey : "");
                  if (duplicate2) {
                    const message = `\u8D26\u53F7\u300C${duplicate2.label || duplicate2.id}\u300D\u5DF2\u6DFB\u52A0\u8FC7\uFF0C\u65E0\u9700\u91CD\u590D\u6DFB\u52A0\u3002\u5982\u9700\u6DFB\u52A0\u5176\u4ED6\u8D26\u53F7\uFF0C\u8BF7\u5728\u6D4F\u89C8\u5668\u5207\u6362\u8D26\u53F7\u540E\u91CD\u8BD5\u3002`;
                    const error = new Error(message);
                    error.duplicate = true;
                    error.code = "ACCOUNT_ALREADY_EXISTS";
                    error.existingAccount = { id: duplicate2.id, label: duplicate2.label };
                    throw error;
                  }
                }
                let finalLabel = rawLabel || publicName;
                if (isNew) {
                  if (!finalLabel) finalLabel = `${spec.name} \u8D26\u53F7 ${targetEntry.accounts.length + 1}`;
                  targetEntry.accounts.push({
                    ...targetAccount,
                    label: finalLabel.slice(0, 80),
                    ...typeof identityKey === "string" && identityKey.length > 0 ? { identityKey } : {}
                  });
                  if (!targetEntry.active || !targetEntry.accounts.some((account) => account.id === targetEntry.active)) {
                    targetEntry.active = targetAccount.id;
                  }
                } else {
                  const found = targetEntry.accounts.find((account) => account.id === targetAccount.id);
                  if (found) {
                    if (publicName && (found.label === found.id || found.label === "\u672C\u673A\u767B\u5F55" || found.label.startsWith(`${spec.name} \u8D26\u53F7 `))) {
                      found.label = publicName.slice(0, 80);
                    }
                    if (typeof identityKey === "string" && identityKey.length > 0) found.identityKey = identityKey;
                    finalLabel = found.label;
                  }
                }
                const projected2 = await _projectExternalAgentsAcp(editorCtx(), latest);
                if (!projected2) saveExternalAgentStore(latest);
                return { label: finalLabel };
              }
            });
            acpLoginJobs.set(spec.id, job);
            const login = await job.waitInitial(2500);
            if (login.status !== "waiting") acpLoginJobs.delete(spec.id);
            const freshStore = loadExternalAgentStore();
            const duplicate = login.status === "duplicate";
            return jsonReply({
              ok: login.status !== "failed" && !duplicate,
              ...duplicate ? { duplicate: true, code: "ACCOUNT_ALREADY_EXISTS", existingAccount: login.existingAccount, error: login.error || login.message } : login.status === "failed" ? { error: login.error || login.message } : {},
              login,
              providers: snapshotExternalAgents(freshStore)
            });
          }
          if (input?.action === "login-flow-status" || input?.action === "acp-login-status") {
            const job = acpLoginJobs.get(spec.id);
            if (!job) {
              return jsonReply({
                ok: true,
                login: { status: "idle", message: "\u5F53\u524D\u6CA1\u6709\u8FDB\u884C\u4E2D\u7684\u767B\u5F55\u3002" },
                providers: snapshotExternalAgents(store)
              });
            }
            const login = job.snapshot();
            if (login.status !== "waiting") acpLoginJobs.delete(spec.id);
            const freshStore = loadExternalAgentStore();
            const duplicate = login.status === "duplicate";
            return jsonReply({
              ok: login.status !== "failed" && !duplicate,
              ...duplicate ? { duplicate: true, code: "ACCOUNT_ALREADY_EXISTS", existingAccount: login.existingAccount, error: login.error || login.message } : login.status === "failed" ? { error: login.error || login.message } : {},
              authenticated: login.status === "authenticated",
              login,
              providers: snapshotExternalAgents(freshStore)
            });
          }
          if (input?.action === "login-flow-cancel" || input?.action === "acp-login-cancel") {
            const job = acpLoginJobs.get(spec.id);
            if (job) {
              job.cancel();
              acpLoginJobs.delete(spec.id);
            }
            return jsonReply({
              ok: true,
              login: { status: "cancelled", message: "\u5DF2\u53D6\u6D88\u5B98\u65B9\u767B\u5F55\u3002" },
              providers: snapshotExternalAgents(loadExternalAgentStore())
            });
          }
          if (input?.action === "login-start") {
            const systemLoginBin = _findExecutableOnHost(spec.loginCli ?? spec.executables);
            let loginBin = systemLoginBin;
            let loginArgs = [...spec.loginArgs ?? []];
            if (!loginBin) {
              const managedLogin = resolveManagedClientLaunch(spec.id, { env: process.env, platform: process.platform });
              if (managedLogin.installed === true) {
                loginBin = managedLogin.command;
                loginArgs = [...managedLogin.argsPrefix ?? [], ...loginArgs];
              }
            }
            if (!loginBin) {
              return jsonReply({ ok: false, error: `\u672A\u627E\u5230\u767B\u5F55\u547D\u4EE4 ${spec.loginCommandText}\uFF0C\u8BF7\u5148\u5B89\u88C5\u5B98\u65B9 CLI\u3002` });
            }
            const entry = store.providers[spec.id];
            const account = entry?.accounts?.find((item) => item.id === input.accountId);
            const targetAccount = account ?? { id: "host", source: "synced", system: false, home: "" };
            const jobKey = `${spec.id}:${targetAccount.id}`;
            loginJobs.remove(jobKey);
            const proc = spawn(loginBin, loginArgs, {
              env: { ...process.env, ...spec.staticEnv ?? {}, ..._accountIsolationEnv(spec, targetAccount) },
              stdio: ["ignore", "pipe", "pipe"],
              windowsHide: true,
              shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(loginBin)
            });
            const job = { child: proc, output: "", exitCode: null, startedAt: Date.now() };
            const collect = (chunk) => {
              job.output = appendBoundedOutput(job.output, chunk, 2e3);
            };
            proc.stdout?.on("data", collect);
            proc.stderr?.on("data", collect);
            proc.on("error", (error) => {
              job.exitCode = -1;
              job.output = `\u767B\u5F55\u8FDB\u7A0B\u542F\u52A8\u5931\u8D25\uFF1A${error.message}`;
            });
            proc.on("exit", (code) => {
              job.exitCode = code ?? -1;
            });
            loginJobs.set(jobKey, job, { ttlMs: LOGIN_JOB_TTL_MS });
            await new Promise((resolve) => setTimeout(resolve, 350));
            return jsonReply({
              ok: true,
              login: {
                status: job.exitCode === null ? "waiting" : job.exitCode === 0 ? "authenticated" : "failed",
                message: job.output.trim() || `\u5DF2\u542F\u52A8 ${spec.loginCommandText}\uFF0C\u8BF7\u6309\u63D0\u793A\u5B8C\u6210\u5B98\u65B9\u767B\u5F55\u3002`
              },
              providers: snapshotExternalAgents(store)
            });
          }
          if (input?.action === "login-status") {
            const entry = store.providers[spec.id];
            const account = entry?.accounts?.find((item) => item.id === input.accountId) ?? { id: "host", source: "synced", system: false, home: "" };
            const jobKey = `${spec.id}:${account.id}`;
            const job = loginJobs.get(jobKey);
            const auth = _inspectExternalAccountAuth(spec, account);
            if (!job) {
              return jsonReply({
                ok: true,
                login: { status: auth.authPresent ? "authenticated" : "idle", message: auth.authPresent ? "\u5DF2\u68C0\u6D4B\u5230\u5B98\u65B9\u767B\u5F55\u6001\u3002" : "\u5F53\u524D\u6CA1\u6709\u8FDB\u884C\u4E2D\u7684\u767B\u5F55\u3002" },
                providers: snapshotExternalAgents(store)
              });
            }
            if (job.exitCode === null && !auth.authPresent) {
              return jsonReply({
                ok: true,
                login: { status: "waiting", message: job.output.trim().slice(-900) || "\u7B49\u5F85\u5B98\u65B9\u767B\u5F55\u5B8C\u6210\u2026" },
                providers: snapshotExternalAgents(store)
              });
            }
            if (auth.authPresent || job.exitCode === 0) {
              loginJobs.remove(jobKey, { cleanup: false });
              await _projectExternalAgentsAcp(editorCtx(), store);
              return jsonReply({
                ok: true,
                authenticated: true,
                login: { status: "authenticated", message: "\u5DF2\u5B8C\u6210\u5B98\u65B9\u767B\u5F55\u5E76\u5237\u65B0\u72B6\u6001\u3002" },
                providers: snapshotExternalAgents(store)
              });
            }
            loginJobs.remove(jobKey, { cleanup: false });
            return jsonReply({
              ok: false,
              error: `\u5B98\u65B9\u767B\u5F55\u8FDB\u7A0B\u5DF2\u9000\u51FA\uFF08exit ${job.exitCode}\uFF09\u3002${job.output.trim().slice(-800)}`,
              providers: snapshotExternalAgents(store)
            });
          }
          if (input?.action === "remove-account") {
            const entry = store.providers?.[spec.id];
            const accountId = String(input.accountId ?? input.id ?? "");
            const target = entry?.accounts?.find((account) => account.id === accountId);
            if (target) {
              const check = checkAccountInUse({ providerId: spec.id, accountId: target.id });
              if (check.inUse) {
                return jsonReply({ ok: false, code: "ACCOUNT_IN_USE", inUse: true, count: check.count, error: check.message }, 409);
              }
            }
          }
          if (input?.action === "remove-provider" || input?.action === "disable") {
            const check = checkAccountInUse({ providerId: spec.id, accountId: "" });
            if (check.inUse) {
              return jsonReply({
                ok: false,
                code: "ACCOUNT_IN_USE",
                inUse: true,
                count: check.count,
                error: `${spec.name} \u5F53\u524D\u6709\u6D3B\u8DC3\u4F1A\u8BDD\u6B63\u5728\u4F7F\u7528\u4E2D\uFF08${check.count} \u4E2A\u8FD0\u884C\u4E2D\u8FDB\u7A0B/\u8BF7\u6C42\uFF09\uFF0C\u8BF7\u5148\u5173\u95ED\u76F8\u5173\u4F1A\u8BDD\u540E\u518D\u79FB\u9664\u63D0\u4F9B\u5546\u3002`
              }, 409);
            }
          }
          const next = mutateExternalAgentStore(store, input);
          const projected = await _projectExternalAgentsAcp(editorCtx(), next);
          if (!projected) saveExternalAgentStore(next);
          return jsonReply({ ok: true, providers: snapshotExternalAgents(next) });
        } catch (error) {
          return jsonReply({ ok: false, error: String(error?.message ?? error).slice(0, 500) }, 400);
        }
      }
    }), "provider-agents: external official agents API");
  });
}
export {
  ACCOUNT_ID_PATTERN,
  CUSTOM_AGENT_ID_PATTERN,
  EXTERNAL_AGENT_IDS,
  EXTERNAL_AGENT_SPECS,
  FORBIDDEN_AGENT_PROVIDER_IDS,
  LOGIN_JOB_TTL_MS2 as LOGIN_JOB_TTL_MS,
  accountIsolationEnv,
  accountLoginHint,
  assertAllowedExternalAgent2 as assertAllowedExternalAgent,
  buildExternalAgentProfile,
  buildExternalAgentsUpstreamConfig,
  buildInteractiveLoginCommand,
  customSpecFromEntry2 as customSpecFromEntry,
  defaultExternalAgentStore,
  deriveCustomAgentId,
  deriveCustomAgentName,
  externalAgentSpec,
  extractDeviceCodeFromText,
  extractPublicAcpIdentity,
  findExecutableOnHost,
  inspectExternalAccountAuth,
  isExternalAgentProjectedProfile,
  listAllExternalAgentSpecs,
  listExternalAgentUsageProviders,
  loadExternalAgentStore2 as loadExternalAgentStore,
  mutateExternalAgentStore2 as mutateExternalAgentStore,
  probeExternalAgentHandshake,
  projectExternalAgentsAcp,
  registerExternalAgents,
  resolveExternalAgentLaunch,
  routeKeyForExternalAccount,
  saveExternalAgentStore2 as saveExternalAgentStore,
  snapshotExternalAgents2 as snapshotExternalAgents,
  startExternalAcpLoginJob,
  startExternalLoginFlowJob,
  syncAllHostExternalAccounts2 as syncAllHostExternalAccounts,
  syncHostExternalAccount,
  usageRefForExternalAccount
};
