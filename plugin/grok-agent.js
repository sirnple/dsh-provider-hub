import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import z from "@deepseek-ai/schemastery";
import { checkAccountInUse, decrementInFlight, incrementInFlight } from "./account-leases.js";
import { applyAccountStore, buildGrokUpstreamConfig, grokIdentityKey, listAccounts, loadStore, mutateAccounts, readAuthIdentity, routeOf, saveStore } from "./agent-accounts.js";
import { projectGoogleAcp, registerGoogleAgent, resolveAgy } from "./google-agent.js";
import { loadExternalAgentStore, projectExternalAgentsAcp, registerExternalAgents } from "./external-agents.js";
import { openSystemBrowser } from "./browser-open.js";
import { normalizedTokenUsage, usageAttempt, usageOutcome } from "./usage-hooks.js";
import { subscribeExternalCompaction } from "./external-compaction.js";
import { cleanupStaleClientStaging, getClientSourcePreference, handleAgentClientAction, listAgentClientsStatus, resolveManagedClientLaunch } from "./agent-clients.js";
import { resolveConfigEditor, findAcpAdapterEntry, createEditorContextTracker, scheduleAcpProjectionWithRetry } from "./lib/agents/acp-projection.js";
import { LOGIN_JOB_TTL_MS, appendBoundedOutput, createLoginJobRegistry, extractDeviceCodeFromText, extractUrlFromText, stripAnsi } from "./lib/agents/login-runner.js";
import { removeDirIfEmpty } from "./lib/core/fs-atomic.js";
const name = "providerAgentsGrok";
const inject = ["subagents"];
const NO_START_CAPABILITIES = Object.freeze({
  agentOptions: false,
  agentPreset: false,
  outputSchema: false,
  depthLimit: false
});
const PERMISSION_MODES = ["default", "acceptEdits", "auto", "dontAsk", "bypassPermissions", "plan"];
const OUTPUT_FORMATS = ["streaming-json", "json"];
const DIAGNOSTIC_MAX_BYTES = 4096;
const Config = z.object({
  enabled: z.boolean().default(true),
  /** ctx.subagents 上的注册名，必须与 tool-subagent 条目的 provider 一致。 */
  providerName: z.string().default("grok-build"),
  /** grok 可执行文件；空串自动发现官方 ~/.grok/bin，也可写绝对路径或 PATH 中的名字。 */
  command: z.string().default(""),
  /** 放在 grok 参数之前的包装参数，例如 ["wsl","grok"] 或 ["node","wrapper.mjs"]。 */
  commandArgs: z.array(z.string()).default([]),
  /** 子代理模型；空串表示用 grok 自己的默认模型。 */
  model: z.string().default(""),
  /** 推理强度，透传给 --reasoning-effort；空串表示不传。 */
  effort: z.string().default(""),
  /** 无人值守权限模式。 */
  permissionMode: z.union(PERMISSION_MODES).default("acceptEdits"),
  /** true 时改用 --always-approve（等价 --permission-mode bypassPermissions）。 */
  alwaysApprove: z.boolean().default(false),
  /** 额外 --allow 规则（可重复）。 */
  allow: z.array(z.string()).default([]),
  /** 额外 --deny 规则（可重复）。 */
  deny: z.array(z.string()).default([]),
  /** 从子代理中剔除的内置工具，合并后透传给 --disallowed-tools。 */
  disallowedTools: z.array(z.string()).default([]),
  /** --max-turns 的值；0 表示不传。 */
  maxTurns: z.natural().default(0),
  /** 子代理自身不再派生下一层子代理（默认 true，防递归放大）。 */
  noSubagents: z.boolean().default(true),
  /** 单次运行的硬超时（毫秒）。 */
  timeoutMs: z.natural().default(18e5),
  /** 终止阶梯里 SIGTERM 到强杀的等待上限（毫秒）。 */
  teardownMs: z.natural().default(5e3),
  /** 解析哪种输出格式。 */
  outputFormat: z.union(OUTPUT_FORMATS).default("streaming-json"),
  /** 工作目录覆盖；空串表示沿用委派父会话的 workspace cwd。必须是绝对路径。 */
  cwd: z.string().default(""),
  /** 失败诊断里保留的 stderr 尾部行数。 */
  stderrTailLines: z.natural().default(40),
  /** 附加环境变量（键值对），默认继承宿主环境。 */
  env: z.any().default({}),
  /** 追加到 argv 末尾的原始参数，用于暴露尚未建模的 grok 选项。 */
  extraArgs: z.array(z.string()).default([]),
  /** 追加 --no-auto-update，避免无人值守时卡在自更新提示上。 */
  noAutoUpdate: z.boolean().default(true)
});
function truncateBytes(text, limit) {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= limit) return text;
  return buffer.subarray(0, limit).toString("utf8").replace(/\uFFFD+$/u, "");
}
function promptToText(blocks) {
  if (typeof blocks === "string") return blocks;
  if (!Array.isArray(blocks)) return String(blocks ?? "");
  const parts = [];
  for (const block of blocks) {
    if (block === null || typeof block !== "object") continue;
    if (typeof block.text === "string") parts.push(block.text);
    else if (typeof block.type === "string") parts.push(`[${block.type} \u5185\u5BB9\u5757\u5DF2\u7701\u7565]`);
  }
  return parts.join("\n\n");
}
function resolveGrokLaunch(configured, env = process.env) {
  const explicit = typeof configured === "string" ? configured.trim() : "";
  if (explicit.length > 0) return { command: explicit, managed: void 0 };
  const fromEnv = typeof env.GROK_BUILD_AGENT_COMMAND === "string" ? env.GROK_BUILD_AGENT_COMMAND.trim() : "";
  if (fromEnv.length > 0) return { command: fromEnv, managed: void 0 };
  const root = typeof env.GROK_HOME === "string" && env.GROK_HOME.trim().length > 0 ? env.GROK_HOME.trim() : join(homedir(), ".grok");
  const candidates = process.platform === "win32" ? [join(root, "bin", "grok.exe"), join(root, "bin", "grok")] : [join(root, "bin", "grok"), join(root, "bin", "grok.exe")];
  let systemPath;
  for (const candidate of candidates) {
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile() === true) {
      systemPath = candidate;
      break;
    }
  }
  const fallbackSystem = process.platform === "win32" ? "grok.exe" : "grok";
  const preference = getClientSourcePreference("grok-build", { env });
  const managed = resolveManagedClientLaunch("grok-build", { env });
  const managedPath = managed.installed === true ? managed.directCommand || managed.command : void 0;
  if (preference === "system") {
    if (systemPath !== void 0) return { command: systemPath, managed: void 0 };
    if (managedPath !== void 0) return { command: managedPath, managed };
    return { command: fallbackSystem, managed: void 0 };
  }
  if (managedPath !== void 0) return { command: managedPath, managed };
  if (systemPath !== void 0) return { command: systemPath, managed: void 0 };
  return { command: fallbackSystem, managed: void 0 };
}
function resolveGrokCommand(configured, env = process.env) {
  return resolveGrokLaunch(configured, env).command;
}
function grokSpawnSpec(settings, argv) {
  const launch = settings?.managedLaunch;
  if (launch?.installed === true && launch.launchMode === "node") {
    return { command: launch.command, args: [...launch.argsPrefix, ...argv], shell: false };
  }
  const command = settings.command;
  return { command, args: argv, shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command) };
}
function buildManagedGrokNodeUpstreamConfig(current, store, compaction, launch) {
  return buildGrokUpstreamConfig(current, store, compaction, [launch.command, ...launch.argsPrefix]);
}
async function applyManagedGrokNodeAccounts(ctx, store, compaction, launch) {
  const editor = resolveConfigEditor(ctx);
  if (typeof editor?.edit !== "function" || typeof editor?.entries !== "function") throw new Error("profile configEditor is unavailable");
  const entry = findAcpAdapterEntry(editor);
  if (!entry) throw new Error("dsh-acp-adapter profile row is missing");
  await editor.edit(entry, (current) => buildManagedGrokNodeUpstreamConfig(current, store, compaction, launch));
  saveStore(store);
}
async function projectGrokAccounts(ctx, settings, store, compaction) {
  const launch = settings?.managedLaunch;
  if (launch?.installed === true && launch.launchMode === "node") {
    return applyManagedGrokNodeAccounts(ctx, store, compaction, launch);
  }
  return applyAccountStore(ctx, settings, store, compaction);
}
function validateConfiguredCwd(configured) {
  if (typeof configured !== "string" || configured.length === 0) return void 0;
  if (!isAbsolute(configured)) {
    throw new Error(`grok-subagent: \u914D\u7F6E\u9879 cwd \u5FC5\u987B\u662F\u7EDD\u5BF9\u8DEF\u5F84\uFF0C\u6536\u5230 "${configured}"`);
  }
  if (!statSync(configured, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`grok-subagent: \u914D\u7F6E\u9879 cwd "${configured}" \u4E0D\u662F\u53EF\u8FDB\u5165\u7684\u76EE\u5F55`);
  }
  return configured;
}
function resolveChildCwd(prefix, configured, parentCwd) {
  if (configured !== void 0) return configured;
  if (typeof parentCwd === "string" && isAbsolute(parentCwd)) return parentCwd;
  throw new Error(`${prefix}: \u65E0\u6CD5\u786E\u5B9A\u5B50\u4EE3\u7406\u5DE5\u4F5C\u76EE\u5F55\uFF08\u914D\u7F6E cwd \u4E3A\u7A7A\uFF0C\u7236\u4F1A\u8BDD\u4E5F\u6CA1\u6709 workspace cwd\uFF09`);
}
function buildArgv(settings, promptFile, cwd) {
  const argv = ["--prompt-file", promptFile, "--output-format", settings.outputFormat, "--cwd", cwd];
  if (settings.model.length > 0) argv.push("--model", settings.model);
  if (settings.effort.length > 0) argv.push("--reasoning-effort", settings.effort);
  if (settings.alwaysApprove) argv.push("--always-approve");
  else argv.push("--permission-mode", settings.permissionMode);
  for (const rule of settings.allow) argv.push("--allow", rule);
  for (const rule of settings.deny) argv.push("--deny", rule);
  if (settings.disallowedTools.length > 0) argv.push("--disallowed-tools", settings.disallowedTools.join(","));
  if (settings.maxTurns > 0) argv.push("--max-turns", String(settings.maxTurns));
  if (settings.noSubagents) argv.push("--no-subagents");
  if (settings.noAutoUpdate) argv.push("--no-auto-update");
  argv.push(...settings.extraArgs);
  return argv;
}
function mapStopReason(raw, exitCode) {
  if (exitCode === 130 || exitCode === 143) return "aborted";
  switch (raw) {
    case "end_turn":
    case void 0:
      return exitCode === 0 ? "completed" : "error";
    case "max_tokens":
    case "max_turn_requests":
    case "max_turns_reached":
      return "max-tokens";
    case "refusal":
      return "refusal";
    case "cancelled":
    case "canceled":
      return "aborted";
    default:
      return exitCode === 0 ? "completed" : "error";
  }
}
function parseJsonFormat(stdout) {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return { text: "", error: "grok \u672A\u8F93\u51FA\u4EFB\u4F55\u5185\u5BB9" };
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().startsWith("{"));
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const value = JSON.parse(lines[index]);
      if (value === null || typeof value !== "object") continue;
      if (typeof value.type === "string" && value.type === "error") {
        return { text: "", error: typeof value.message === "string" ? value.message : "grok \u8FD4\u56DE error \u4E8B\u4EF6" };
      }
      return {
        text: typeof value.text === "string" ? value.text : "",
        stopReason: typeof value.stopReason === "string" ? value.stopReason : void 0,
        sessionId: typeof value.sessionId === "string" ? value.sessionId : void 0,
        usage: value.usage,
        model: typeof value.model === "string" ? value.model : void 0
      };
    } catch {
    }
  }
  return { text: "", error: `grok \u7684 json \u8F93\u51FA\u65E0\u6CD5\u89E3\u6790\uFF1A${truncateBytes(trimmed, 400)}` };
}
function parseStreamingJson(stdout) {
  let text = "";
  let stopReason;
  let sessionId;
  let error;
  let usage;
  let model;
  let sawEnd = false;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || !trimmed.startsWith("{")) continue;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (event === null || typeof event !== "object") continue;
    if (typeof event.model === "string" && event.model.trim().length > 0) model = event.model;
    switch (event.type) {
      case "text":
        if (typeof event.data === "string") text += event.data;
        break;
      case "end":
        sawEnd = true;
        if (typeof event.stopReason === "string") stopReason = event.stopReason;
        if (typeof event.sessionId === "string") sessionId = event.sessionId;
        if (event.usage !== null && typeof event.usage === "object") usage = event.usage;
        break;
      case "error":
        error = typeof event.message === "string" ? event.message : "grok \u8FD4\u56DE error \u4E8B\u4EF6";
        if (typeof event.sessionId === "string") sessionId = event.sessionId;
        if (event.usage !== null && typeof event.usage === "object") usage = event.usage;
        break;
      case "usage":
        if (event.usage !== null && typeof event.usage === "object") usage = event.usage;
        break;
      default:
        break;
    }
  }
  return { text, stopReason, sessionId, error, sawEnd, usage, ...model === void 0 ? {} : { model } };
}
function permissionDenials(stderr) {
  return stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith("permission required:")).slice(0, 20);
}
class GrokSubagentProvider {
  /** @type {string} */
  name;
  capabilities = NO_START_CAPABILITIES;
  /** 子进程看不到父会话的已完成回合，只拿到我们拼出来的那段 prompt。 */
  inheritsParentContext = false;
  settings;
  prefix;
  constructor(settings, prefix) {
    this.name = settings.providerName;
    this.settings = settings;
    this.prefix = prefix;
  }
  /**
   * 建立一次性子代理运行并发布 run handle。
   * 发布前由本方法拥有 setup 与清理；发布后失败一律走 result，不 reject。
   * @param {object} request ResolvedSubagentStartRequest
   */
  async start(request) {
    const settings = this.settings;
    const parentCwd = request?.parent?.session?.header?.cwd;
    const cwd = resolveChildCwd(this.prefix, settings.cwdOverride, parentCwd);
    const prompt = promptToText(request?.prompt);
    const runDir = join(tmpdir(), `dsh-provider-agent-grok-${randomUUID()}`);
    await mkdir(runDir, { recursive: true });
    const promptFile = join(runDir, "prompt.txt");
    await writeFile(promptFile, prompt, "utf8");
    const runId = `grok-${randomUUID()}`;
    const signal = request?.signal;
    if (signal?.aborted === true) {
      await rm(runDir, { recursive: true, force: true });
      throw new Error(`${this.prefix}: \u59D4\u6D3E\u5728\u542F\u52A8\u524D\u5DF2\u88AB\u53D6\u6D88`);
    }
    const argv = [...settings.commandArgs, ...buildArgv(settings, promptFile, cwd)];
    const grokSpawn = grokSpawnSpec(settings, argv);
    const child = spawn(grokSpawn.command, grokSpawn.args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...settings.env ?? {} },
      windowsHide: true,
      shell: grokSpawn.shell
    });
    const ledgerStore = loadStore();
    const ledgerAccount = ledgerStore.accounts.find((account) => account.active) ?? ledgerStore.accounts[0];
    const ledgerRef = typeof ledgerAccount?.usageRef === "string" ? ledgerAccount.usageRef : "GROK_BUILD_OAUTH";
    if (ledgerAccount?.id) incrementInFlight("grok-build", ledgerAccount.id);
    let inFlightReleased = false;
    const releaseInFlight = () => {
      if (inFlightReleased || !ledgerAccount?.id) return;
      inFlightReleased = true;
      decrementInFlight("grok-build", ledgerAccount.id);
    };
    usageAttempt(this.name, ledgerRef, settings.model || void 0);
    let stdout = "";
    let stderr = "";
    let cancelled = false;
    let settled = false;
    let timedOut = false;
    let exitReported = false;
    let exitInfo;
    let resolveExit;
    const exitPromise = new Promise((resolve) => {
      resolveExit = resolve;
    });
    const settleExit = (payload) => {
      if (exitReported) return;
      exitReported = true;
      try {
        child.stdout?.destroy();
      } catch {
      }
      try {
        child.stderr?.destroy();
      } catch {
      }
      resolveExit(payload);
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
      const limit = 2e5;
      if (stderr.length > limit) stderr = stderr.slice(-limit);
    });
    const terminate = async () => {
      if (settled) return;
      try {
        child.kill("SIGTERM");
      } catch {
      }
      const graceMs = settings.teardownMs;
      const exited = await Promise.race([
        exitPromise.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), graceMs))
      ]);
      if (!exited) {
        try {
          child.kill("SIGKILL");
        } catch {
        }
      }
      await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, graceMs))]);
    };
    const onAbort = () => {
      if (settled) return;
      cancelled = true;
      void terminate();
    };
    if (signal !== void 0) signal.addEventListener("abort", onAbort, { once: true });
    const timer = settings.timeoutMs > 0 ? setTimeout(() => {
      if (settled) return;
      timedOut = true;
      void terminate();
    }, settings.timeoutMs) : void 0;
    let spawnError;
    child.on("error", (error) => {
      spawnError = error;
      settleExit({ code: void 0, error });
    });
    child.on("exit", (code, sig) => {
      exitInfo = { code, sig };
      setTimeout(() => settleExit({ code, sig }), 400);
    });
    child.on("close", (code, sig) => {
      settleExit({ code: code ?? exitInfo?.code, sig: sig ?? exitInfo?.sig });
    });
    let observedUsage;
    let observedModel;
    const result = exitPromise.then(({ code, sig, error }) => {
      settled = true;
      releaseInFlight();
      if (timer !== void 0) clearTimeout(timer);
      if (signal !== void 0) signal.removeEventListener("abort", onAbort);
      const stderrTail = settings.stderrTailLines > 0 ? stderr.split(/\r?\n/).filter((line) => line.trim().length > 0).slice(-settings.stderrTailLines).join("\n") : "";
      if (error !== void 0 || spawnError !== void 0) {
        const detail = spawnError ?? error;
        return {
          output: [],
          stopReason: "error",
          diagnostic: truncateBytes(`${this.prefix}: \u65E0\u6CD5\u542F\u52A8 ${settings.command}\uFF1A${detail?.message ?? String(detail)}`, DIAGNOSTIC_MAX_BYTES)
        };
      }
      if (timedOut) {
        return {
          output: [],
          stopReason: "error",
          diagnostic: truncateBytes(`${this.prefix}: grok \u8D85\u8FC7 timeoutMs=${settings.timeoutMs} \u672A\u7ED3\u675F\uFF0C\u5DF2\u7EC8\u6B62${stderrTail.length > 0 ? `
${stderrTail}` : ""}`, DIAGNOSTIC_MAX_BYTES)
        };
      }
      if (cancelled || sig !== null) {
        const parsed2 = parseForStopReason();
        return {
          output: parsed2.text.length > 0 ? [{ type: "text", text: parsed2.text }] : [],
          stopReason: "aborted"
        };
      }
      const parsed = parseForStopReason();
      if (parsed.error !== void 0 && code !== 0) {
        return {
          output: parsed.text.length > 0 ? [{ type: "text", text: parsed.text }] : [],
          stopReason: mapStopReason(parsed.stopReason, code ?? 1),
          diagnostic: truncateBytes(`${this.prefix}: grok \u9000\u51FA\u7801 ${code}\uFF1A${parsed.error}${stderrTail.length > 0 ? `
${stderrTail}` : ""}`, DIAGNOSTIC_MAX_BYTES)
        };
      }
      if (code !== 0) {
        return {
          output: parsed.text.length > 0 ? [{ type: "text", text: parsed.text }] : [],
          stopReason: mapStopReason(parsed.stopReason, code ?? 1),
          diagnostic: truncateBytes(`${this.prefix}: grok \u9000\u51FA\u7801 ${code}${stderrTail.length > 0 ? `
${stderrTail}` : ""}`, DIAGNOSTIC_MAX_BYTES)
        };
      }
      if (parsed.error !== void 0) {
        return {
          output: parsed.text.length > 0 ? [{ type: "text", text: parsed.text }] : [],
          stopReason: "error",
          diagnostic: truncateBytes(`${this.prefix}: ${parsed.error}`, DIAGNOSTIC_MAX_BYTES)
        };
      }
      const denied = permissionDenials(stderr);
      if (denied.length > 0) {
        return {
          output: parsed.text.length > 0 ? [{ type: "text", text: parsed.text }] : [],
          stopReason: "completed",
          diagnostic: truncateBytes(`${this.prefix}: \u6709\u5DE5\u5177\u8C03\u7528\u56E0\u65E0\u4EBA\u53EF\u6279\u51C6\u800C\u672A\u6267\u884C
${denied.join("\n")}`, DIAGNOSTIC_MAX_BYTES)
        };
      }
      return {
        output: parsed.text.length > 0 ? [{ type: "text", text: parsed.text }] : [],
        stopReason: mapStopReason(parsed.stopReason, 0)
      };
    });
    function parseForStopReason() {
      const parsed = settings.outputFormat === "json" ? parseJsonFormat(stdout) : parseStreamingJson(stdout);
      observedUsage = parsed.usage;
      if (typeof parsed.model === "string" && parsed.model.trim().length > 0) observedModel = parsed.model;
      return parsed;
    }
    result.then((outcome) => {
      const model = observedModel || settings.model || void 0;
      usageOutcome(this.name, ledgerRef, {
        usage: normalizedTokenUsage(observedUsage),
        ...model ? { model } : {},
        failure: outcome.stopReason === "error" ? { code: /429|rate.?limit|quota|resource.?exhaust/i.test(outcome.diagnostic ?? "") ? "QUOTA" : "PROVIDER_ERROR", message: String(outcome.diagnostic ?? "").slice(0, 200) } : null,
        completed: outcome.stopReason === "completed"
      });
    });
    let disposed;
    return {
      id: runId,
      localAgent: void 0,
      result,
      dispose: async () => {
        if (disposed !== void 0) return disposed;
        disposed = (async () => {
          await terminate();
          try {
            await result;
          } catch {
          }
          await rm(runDir, { recursive: true, force: true }).catch(() => void 0);
        })();
        return disposed;
      }
    };
  }
}
function normalizeConfig(config) {
  const merged = {
    enabled: true,
    providerName: "grok-build",
    command: "",
    commandArgs: [],
    model: "",
    effort: "",
    permissionMode: "acceptEdits",
    alwaysApprove: false,
    allow: [],
    deny: [],
    disallowedTools: [],
    maxTurns: 0,
    noSubagents: true,
    timeoutMs: 18e5,
    teardownMs: 5e3,
    outputFormat: "streaming-json",
    cwd: "",
    stderrTailLines: 40,
    env: {},
    extraArgs: [],
    noAutoUpdate: true,
    ...config
  };
  if (!PERMISSION_MODES.includes(merged.permissionMode)) {
    throw new Error(`grok-subagent: permissionMode "${merged.permissionMode}" \u4E0D\u662F grok \u652F\u6301\u7684\u53D6\u503C\uFF08${PERMISSION_MODES.join(" | ")}\uFF09`);
  }
  if (!OUTPUT_FORMATS.includes(merged.outputFormat)) {
    throw new Error(`grok-subagent: outputFormat "${merged.outputFormat}" \u53EA\u80FD\u662F ${OUTPUT_FORMATS.join(" | ")}`);
  }
  const grokSelection = resolveGrokLaunch(typeof config?.command === "string" ? config.command : "", process.env);
  merged.command = grokSelection.command;
  merged.managedLaunch = grokSelection.managed;
  merged.cwdOverride = validateConfiguredCwd(merged.cwd);
  for (const key of ["allow", "deny", "disallowedTools", "extraArgs"]) {
    if (!Array.isArray(merged[key])) merged[key] = [];
  }
  return merged;
}
function jsonReply(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}
function apply(ctx, config) {
  const configuredCommand = typeof config?.command === "string" ? config.command : "";
  const settings = normalizeConfig(config ?? {});
  try {
    cleanupStaleClientStaging({ env: process.env });
  } catch {
  }
  registerGoogleAgent(ctx, { enabled: settings.enabled !== false, command: "", model: "" });
  registerExternalAgents(ctx);
  const editorContext = createEditorContextTracker();
  const provider = new GrokSubagentProvider(settings, "provider-agents/grok-build");
  const registered = settings.enabled !== false;
  const refreshGrokSelection = () => {
    const selection = resolveGrokLaunch(configuredCommand, process.env);
    settings.command = selection.command;
    settings.managedLaunch = selection.managed;
    return settings;
  };
  const reprojectAfterClientChange = async (event) => {
    try {
      if (event?.providerId === "grok-build") {
        refreshGrokSelection();
        const store = loadStore();
        if (store.accounts.length > 0) await projectGrokAccounts(editorContext.getCtx() ?? ctx, settings, store);
      } else if (event?.providerId === "google-ai-plan") {
        await projectGoogleAcp(editorContext.getCtx() ?? ctx, resolveAgy());
      } else {
        await projectExternalAgentsAcp(editorContext.getCtx() ?? ctx, loadExternalAgentStore(), process.env);
      }
    } catch (error) {
      ctx.logger?.warn?.(`provider-agents: failed to reproject after client change: ${String(error?.message ?? error)}`);
    }
  };
  if (registered) {
    ctx.subagents.registerProvider(provider);
    ctx.logger?.info?.(`provider-agents: Agent Provider "${provider.name}" \u5DF2\u6CE8\u518C\uFF08\u5B98\u65B9 CLI=${settings.command}, permissionMode=${settings.alwaysApprove ? "always-approve" : settings.permissionMode}, outputFormat=${settings.outputFormat}\uFF09`);
  }
  if (typeof ctx.inject === "function") ctx.inject(["configEditor"], (child) => {
    editorContext.attach(child, "provider-agents: cache Grok configEditor sub-context");
    const scheduler = scheduleAcpProjectionWithRetry(child, async () => {
      const store = loadStore();
      if (store.accounts.length === 0) return;
      await projectGrokAccounts(child, settings, store);
    }, {
      initialDelayMs: 700,
      retryDelayMs: 1e3,
      maxAttempts: 20,
      effectLabel: "provider-agents: project saved Grok ACP profiles",
      onError: (error) => {
        ctx.logger?.warn?.(`provider-agents: failed to project saved Grok accounts: ${String(error?.message ?? error)}`);
      }
    });
    const unsubscribe = subscribeExternalCompaction(() => {
      scheduler.reschedule();
    });
    child.effect(() => () => {
      unsubscribe();
    }, "provider-agents: Grok compaction projection subscription");
  });
  if (typeof ctx.inject === "function") ctx.inject(["connection"], (child) => {
    if (typeof child.connection?.fetch?.register !== "function") return;
    let testing = false;
    let accountTesting = false;
    const loginJobs = createLoginJobRegistry({
      terminate: (job) => {
        try {
          job.child?.kill();
        } catch {
        }
      },
      cleanup: (job) => {
        if (job.home && !job.committed) {
          try {
            rmSync(job.home, { recursive: true, force: true });
          } catch {
          }
        }
        if (job.home) removeDirIfEmpty(dirname(job.home));
      }
    });
    child.effect(() => () => {
      loginJobs.disposeAll();
    }, "provider-agents: Grok login cleanup");
    child.effect(() => child.connection.fetch.register({
      path: "/api/provider-agents-catalog",
      methods: ["GET"],
      requestBody: "buffered",
      fetch: async () => jsonReply(JSON.parse(readFileSync(new URL("./provider-catalog.json", import.meta.url), "utf8")))
    }), "provider-agents: unified provider catalog");
    child.effect(() => child.connection.fetch.register({
      path: "/api/provider-agent-accounts",
      methods: ["POST"],
      requestBody: "buffered",
      fetch: async (request) => {
        let input;
        try {
          input = await request.json();
        } catch {
          return jsonReply({ ok: false, error: "\u8BF7\u6C42 JSON \u65E0\u6548" });
        }
        const current = loadStore();
        const account = current.accounts.find((a) => a.id === input?.id);
        if (input?.action === "remove" && account) {
          const check = checkAccountInUse({ providerId: "grok-build", accountId: account.id });
          if (check.inUse) {
            return jsonReply({ ok: false, code: "ACCOUNT_IN_USE", inUse: true, count: check.count, error: check.message }, 409);
          }
        }
        if (input?.action === "login-start") {
          loginJobs.disposeAll();
          const id = `grok-login-${Date.now().toString(36)}`;
          const home = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "provider-agent-auth", id);
          mkdirSync(home, { recursive: true });
          const loginSpawn = grokSpawnSpec(settings, ["login", "--device-auth"]);
          const child2 = spawn(loginSpawn.command, loginSpawn.args, { env: { ...process.env, ...settings.env, GROK_HOME: home }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: loginSpawn.shell });
          const job = { child: child2, home, id, output: "", exitCode: null, authUrl: "", deviceCode: "", browserOpened: false, committed: false };
          const parseLoginOutput = (text = job.output) => {
            if (!job.authUrl) {
              const url = extractUrlFromText(text);
              if (url) {
                job.authUrl = url;
                if (!job.browserOpened) job.browserOpened = openSystemBrowser(job.authUrl);
              }
            }
            if (!job.deviceCode) {
              const code = extractDeviceCodeFromText(text);
              if (code) job.deviceCode = code;
            }
          };
          const collect = (chunk) => {
            parseLoginOutput(`${job.output}${stripAnsi(chunk)}`);
            job.output = appendBoundedOutput(job.output, chunk, 2500);
          };
          child2.stdout.on("data", collect);
          child2.stderr.on("data", collect);
          child2.on("error", (error) => {
            job.exitCode = -1;
            job.output = `\u5B98\u65B9\u767B\u5F55\u8FDB\u7A0B\u542F\u52A8\u5931\u8D25\uFF1A${error.message}`;
          });
          child2.on("exit", (code) => {
            job.exitCode = code ?? -1;
          });
          loginJobs.set(id, job, { ttlMs: LOGIN_JOB_TTL_MS });
          for (let n = 0; n < 15 && job.exitCode === null && !(job.authUrl && job.deviceCode); n += 1) {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          parseLoginOutput();
          const msg = job.deviceCode ? job.browserOpened ? "\u5DF2\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00 Grok \u767B\u5F55\u9875\uFF0C\u8BF7\u8F93\u5165\u4E0B\u65B9\u8BBE\u5907\u7801\u5B8C\u6210\u6388\u6743\u3002" : "\u8BF7\u5728\u5B98\u65B9\u767B\u5F55\u9875\u8F93\u5165\u4E0B\u65B9\u8BBE\u5907\u7801\u5B8C\u6210\u6388\u6743\u3002" : job.browserOpened ? "\u5DF2\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00 Grok \u5B98\u65B9\u767B\u5F55\u9875\uFF0C\u5B8C\u6210\u540E\u5C06\u81EA\u52A8\u6DFB\u52A0\u8D26\u53F7\u3002" : job.output.trim() || "\u6B63\u5728\u542F\u52A8 Grok \u5B98\u65B9\u767B\u5F55\uFF0C\u5B8C\u6210\u540E\u4F1A\u81EA\u52A8\u6DFB\u52A0\u8D26\u53F7\u3002";
          return jsonReply({
            ok: true,
            login: {
              id,
              status: "waiting",
              authUrl: job.authUrl,
              deviceCode: job.deviceCode,
              browserOpened: job.browserOpened,
              message: msg
            }
          });
        }
        if (input?.action === "login-cancel") {
          const job = [...loginJobs.values()].at(-1);
          if (job) loginJobs.remove(job.id);
          return jsonReply({ ok: true, login: { status: "cancelled", message: "\u5DF2\u53D6\u6D88\u5B98\u65B9\u767B\u5F55\u3002" } });
        }
        if (input?.action === "login-status") {
          const job = [...loginJobs.values()].at(-1);
          if (!job) return jsonReply({ ok: true, login: { status: "idle", message: "\u5F53\u524D\u6CA1\u6709\u8FDB\u884C\u4E2D\u7684\u767B\u5F55\u3002" } });
          const authReady = (statSync(join(job.home, "auth.json"), { throwIfNoEntry: false })?.size ?? 0) > 0;
          if (!authReady && job.exitCode === null) {
            const msg = job.deviceCode ? job.browserOpened ? "\u5DF2\u5728\u6D4F\u89C8\u5668\u4E2D\u6253\u5F00 Grok \u767B\u5F55\u9875\uFF0C\u8BF7\u8F93\u5165\u4E0B\u65B9\u8BBE\u5907\u7801\u5B8C\u6210\u6388\u6743\u3002" : "\u8BF7\u5728\u5B98\u65B9\u767B\u5F55\u9875\u8F93\u5165\u4E0B\u65B9\u8BBE\u5907\u7801\u5B8C\u6210\u6388\u6743\u3002" : `\u4ECD\u5728\u7B49\u5F85\u5B98\u65B9\u767B\u5F55\u5B8C\u6210\u3002${job.output.trim().slice(-900)}`;
            return jsonReply({
              ok: true,
              login: {
                id: job.id,
                status: "waiting",
                authUrl: job.authUrl,
                deviceCode: job.deviceCode,
                browserOpened: job.browserOpened,
                message: msg
              }
            });
          }
          if (!authReady) {
            loginJobs.remove(job.id);
            return jsonReply({ ok: false, error: `\u5B98\u65B9\u767B\u5F55\u672A\u751F\u6210 auth.json\uFF08exit ${job.exitCode}\uFF09\u3002${job.output.trim().slice(-900)}` });
          }
          const newIdentity = readAuthIdentity(job.home);
          const newKey = grokIdentityKey(newIdentity);
          if (newKey) {
            const existing = current.accounts.find((account2) => {
              const stored = typeof account2.identityKey === "string" ? account2.identityKey : "";
              const accountKey = stored || grokIdentityKey(readAuthIdentity(account2.home));
              return accountKey.length > 0 && accountKey === newKey;
            });
            if (existing) {
              loginJobs.remove(job.id);
              const msg = `\u8D26\u53F7\u300C${existing.label}\u300D\u5DF2\u6DFB\u52A0\u8FC7\uFF0C\u65E0\u9700\u91CD\u590D\u6DFB\u52A0\u3002\u5982\u9700\u6DFB\u52A0\u5176\u4ED6\u8D26\u53F7\uFF0C\u8BF7\u5728\u6D4F\u89C8\u5668\u5207\u6362\u8D26\u53F7\u540E\u91CD\u8BD5\u3002`;
              return jsonReply({
                ok: false,
                duplicate: true,
                code: "ACCOUNT_ALREADY_EXISTS",
                existingAccount: { id: existing.id, label: existing.label, email: newIdentity?.email || "" },
                error: msg,
                accounts: listAccounts(current),
                loadBalance: current.loadBalance === true,
                login: { id: job.id, status: "duplicate", duplicate: true, message: msg }
              });
            }
          }
          const label = newIdentity?.name || `Grok \u8D26\u53F7 ${current.accounts.length + 1}`;
          const next = { version: 1, accounts: [...current.accounts, { id: job.id, label, home: job.home, active: current.accounts.length === 0, autoLabel: true, ...newKey ? { identityKey: newKey } : {} }], loadBalance: current.loadBalance === true };
          try {
            await projectGrokAccounts(editorContext.getCtx() ?? ctx, settings, next);
            job.committed = true;
            loginJobs.remove(job.id, { terminate: false, cleanup: false });
            return jsonReply({ ok: true, added: true, accounts: listAccounts(next), loadBalance: next.loadBalance === true, login: { id: job.id, status: "authenticated", message: `\u5DF2\u5B8C\u6210\u767B\u5F55\u5E76\u6DFB\u52A0\u8D26\u53F7\u300C${label}\u300D\u3002` } });
          } catch (error) {
            job.committed = false;
            loginJobs.remove(job.id, { terminate: true, cleanup: true });
            return jsonReply({ ok: false, error: String(error?.message ?? error).slice(0, 500) });
          }
        }
        if (input?.action === "test") {
          if (!account) return jsonReply({ ok: false, error: "\u8D26\u53F7\u4E0D\u5B58\u5728" });
          if (accountTesting) return jsonReply({ ok: false, error: "\u5DF2\u6709\u8D26\u53F7\u6D4B\u8BD5\u6B63\u5728\u8FD0\u884C" });
          accountTesting = true;
          const started = Date.now();
          let run;
          try {
            const probe = new GrokSubagentProvider({ ...settings, env: { ...settings.env, GROK_HOME: account.home } }, `provider-agents/account-test/${account.id}`);
            run = await probe.start({
              label: `Grok account ${account.id} login check`,
              prompt: [{ type: "text", text: "This is a connectivity check. Do not use tools. Reply with exactly: GROK_ACCOUNT_READY" }],
              parent: { session: { header: { cwd: settings.cwdOverride ?? process.cwd() } } },
              signal: new AbortController().signal
            });
            const result = await run.result;
            const text = (result.output ?? []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
            return jsonReply({ ok: result.stopReason === "completed" && text.includes("GROK_ACCOUNT_READY"), elapsedMs: Date.now() - started, output: text.slice(0, 200), route: routeOf(account.id), stopReason: result.stopReason, diagnostic: result.diagnostic });
          } catch (error) {
            return jsonReply({ ok: false, elapsedMs: Date.now() - started, route: routeOf(account.id), error: String(error?.message ?? error).slice(0, 400) });
          } finally {
            try {
              await run?.dispose();
            } catch {
            }
            accountTesting = false;
          }
        }
        try {
          const next = mutateAccounts(current, input);
          await projectGrokAccounts(editorContext.getCtx() ?? ctx, settings, next);
          return jsonReply({ ok: true, accounts: listAccounts(next), loadBalance: next.loadBalance === true });
        } catch (error) {
          return jsonReply({ ok: false, error: String(error?.message ?? error).slice(0, 500) });
        }
      }
    }), "provider-agents: native account catalog");
    child.effect(() => child.connection.fetch.register({
      path: "/api/provider-agents-status",
      methods: ["GET"],
      requestBody: "buffered",
      fetch: async () => {
        const cliPresent = statSync(settings.command, { throwIfNoEntry: false })?.isFile() === true;
        const authFilePresent = (statSync(join(homedir(), ".grok", "auth.json"), { throwIfNoEntry: false })?.size ?? 0) > 0;
        const statusStore = loadStore();
        return jsonReply({
          ok: true,
          version: 1,
          accounts: listAccounts(statusStore),
          loadBalance: statusStore.loadBalance === true,
          agents: [{
            id: settings.providerName,
            name: "Grok Build",
            kind: "cli-agent",
            level: "L1",
            added: true,
            registered,
            cliPresent,
            authFilePresent,
            permissionMode: settings.alwaysApprove ? "bypassPermissions" : settings.permissionMode,
            toolName: "grok_subagent",
            concurrency: "one-shot"
          }]
        });
      }
    }), "provider-agents: settings status");
    child.effect(() => child.connection.fetch.register({
      path: "/api/provider-agents-test",
      methods: ["POST"],
      requestBody: "buffered",
      fetch: async () => {
        if (!registered) return jsonReply({ ok: false, error: "Agent Provider is disabled" });
        if (testing) return jsonReply({ ok: false, error: "A Grok Build test is already running" });
        testing = true;
        const started = Date.now();
        let run;
        try {
          run = await provider.start({
            label: "provider-agents settings check",
            prompt: [{ type: "text", text: "This is a connectivity check. Do not use tools. Reply with exactly: GROK_AGENT_READY" }],
            parent: { session: { header: { cwd: settings.cwdOverride ?? process.cwd() } } },
            signal: new AbortController().signal
          });
          const result = await run.result;
          const text = (result.output ?? []).filter((block) => block.type === "text").map((block) => block.text).join("").trim();
          return jsonReply({
            ok: result.stopReason === "completed" && text.includes("GROK_AGENT_READY"),
            elapsedMs: Date.now() - started,
            stopReason: result.stopReason,
            output: text.slice(0, 500),
            diagnostic: typeof result.diagnostic === "string" ? result.diagnostic.slice(0, 500) : void 0
          });
        } catch (error) {
          return jsonReply({ ok: false, elapsedMs: Date.now() - started, error: String(error?.message ?? error).slice(0, 500) });
        } finally {
          try {
            await run?.dispose();
          } catch {
          }
          testing = false;
        }
      }
    }), "provider-agents: settings live test");
    child.effect(() => child.connection.fetch.register({
      path: "/api/provider-agent-clients",
      methods: ["GET", "POST"],
      requestBody: "buffered",
      fetch: async (request) => {
        try {
          if (request.method === "GET") {
            let refresh = false;
            try {
              if (typeof request.url === "string" && request.url.length > 0) {
                refresh = new URL(request.url, "http://localhost").searchParams.get("refresh") === "1";
              }
            } catch {
            }
            const status = await listAgentClientsStatus({ refresh });
            return jsonReply({ ok: true, ...status });
          }
          let input;
          try {
            input = await request.json();
          } catch {
            return jsonReply({ ok: false, code: "INVALID_JSON", error: "\u8BF7\u6C42 JSON \u65E0\u6548" }, 400);
          }
          const result = await handleAgentClientAction(input, { onMutated: reprojectAfterClientChange });
          return jsonReply(result.body, result.status);
        } catch (error) {
          return jsonReply({ ok: false, code: "INTERNAL_ERROR", error: String(error?.message ?? error).slice(0, 600) }, 500);
        }
      }
    }), "provider-agents: managed agent clients");
  });
}
var grok_agent_default = { name, inject, Config, apply };
export {
  Config,
  LOGIN_JOB_TTL_MS,
  apply,
  buildManagedGrokNodeUpstreamConfig,
  grok_agent_default as default,
  grokSpawnSpec,
  inject,
  name,
  resolveGrokCommand,
  resolveGrokLaunch
};
