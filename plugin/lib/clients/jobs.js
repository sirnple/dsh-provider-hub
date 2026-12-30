import { randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  AGENT_CLIENT_SPECS,
  AgentClientError,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  FORBIDDEN_CLIENT_PROVIDER_IDS,
  MAX_DOWNLOAD_BYTES,
  MAX_REDIRECTS,
  clientDir,
  clientsRoot,
  fail,
  loadClientState,
  normalizePreference,
  normalizeStateEntry,
  resolveClientCatalog,
  saveClientState,
  withProviderState
} from "./catalog.js";
import { extractArchiveSafelyAsync, normalizeArchiveEntryName, resolveWithin } from "./archive.js";
import { allowedDownloadHosts, downloadOfficialFile } from "./download.js";
import { defaultNpmRunner, inspectNpmInstall } from "./npm-installer.js";
import {
  clearClientSystemVersionCache,
  getAgentClientStatus,
  listAgentClientsStatus,
  readActiveJson,
  verifySlotExecutable
} from "./detector.js";
import { atomicWriteJsonSync } from "../core/fs-atomic.js";
import { terminateChildTreeAsync } from "../core/process.js";
function cleanupStaleClientStaging({ env = process.env } = {}) {
  const removed = [];
  const root = clientsRoot(env);
  const keep = /* @__PURE__ */ new Set();
  for (const job of jobs.values()) {
    if (job.status === "running" && typeof job.stageDir === "string" && job.stageDir.length > 0) keep.add(resolve(job.stageDir));
  }
  let dirents;
  try {
    dirents = readdirSync(root, { withFileTypes: true });
  } catch {
    return removed;
  }
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    const providerDir = join(root, dirent.name);
    let children;
    try {
      children = readdirSync(providerDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (!child.isDirectory() || !child.name.startsWith("staging-")) continue;
      const target = join(providerDir, child.name);
      if (keep.has(resolve(target))) continue;
      try {
        rmSync(target, { recursive: true, force: true });
        removed.push(target);
      } catch {
      }
    }
  }
  return removed;
}
function versionSlotNames(providerDir) {
  try {
    return readdirSync(join(providerDir, "versions"), { withFileTypes: true }).filter((dirent) => dirent.isDirectory() && /^[A-Za-z0-9._-]+$/.test(dirent.name) && dirent.name !== "." && dirent.name !== "..").map((dirent) => dirent.name);
  } catch {
    return [];
  }
}
function cleanupVersionSlots(providerDir, keepSlotId) {
  const remaining = [];
  for (const name of versionSlotNames(providerDir)) {
    if (typeof keepSlotId === "string" && keepSlotId.length > 0 && name === keepSlotId) continue;
    const target = join(providerDir, "versions", name);
    try {
      rmSync(target, { recursive: true, force: true });
      if (existsSync(target)) remaining.push(name);
    } catch {
      remaining.push(name);
    }
  }
  return remaining;
}
function retryPendingCleanup({ env = process.env, providerId } = {}) {
  const state = loadClientState(env);
  const ids = providerId !== void 0 ? [String(providerId).trim().toLowerCase()] : Object.keys(state.providers);
  let changed = false;
  for (const id of ids) {
    const entry = state.providers[id];
    if (!entry || entry.pendingCleanup !== true) continue;
    const providerDir = clientDir(id, env);
    const active = readActiveJson(providerDir);
    const keepSlotId = typeof active?.slotId === "string" && /^[A-Za-z0-9._-]+$/.test(active.slotId) ? active.slotId : "";
    const remaining = cleanupVersionSlots(providerDir, keepSlotId);
    state.providers[id] = { ...entry, pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining };
    changed = true;
  }
  if (changed) saveClientState(state, env);
  return state;
}
const jobs = /* @__PURE__ */ new Map();
function snapshotJob(job) {
  return {
    id: job.id,
    providerId: job.providerId,
    action: job.action,
    mode: job.mode,
    target: job.target,
    status: job.status,
    phase: job.phase,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt ?? null,
    bytesDownloaded: job.bytesDownloaded ?? 0,
    totalBytes: job.totalBytes ?? 0,
    percent: job.percent ?? 0,
    error: job.error ?? "",
    errorCode: job.errorCode ?? "",
    result: job.result ?? null,
    cancelRequested: job.cancelRequested === true,
    logs: Array.isArray(job.logs) ? [...job.logs] : []
  };
}
function pushJobLog(job, line) {
  if (!Array.isArray(job.logs)) job.logs = [];
  const text = String(line ?? "").slice(0, 300);
  if (text.length === 0) return;
  job.logs.push(text);
  if (job.logs.length > 20) job.logs.splice(0, job.logs.length - 20);
}
function snapshotAgentClientJob(job) {
  return job ? snapshotJob(job) : null;
}
function getAgentClientJobs() {
  return [...jobs.values()].map(snapshotJob);
}
function getAgentClientJob(providerId) {
  const job = jobs.get(String(providerId ?? "").trim().toLowerCase());
  return job ? snapshotJob(job) : null;
}
async function waitForAgentClientJob(providerOrJobId, { timeoutMs = 12e4 } = {}) {
  const key = String(providerOrJobId ?? "");
  let job = jobs.get(key);
  if (!job) {
    for (const candidate of jobs.values()) if (candidate.id === key) {
      job = candidate;
      break;
    }
  }
  if (!job) return null;
  if (job.status !== "running") return snapshotJob(job);
  let timer;
  try {
    return await Promise.race([
      job.promise,
      new Promise((resolvePromise) => {
        timer = setTimeout(() => resolvePromise(snapshotJob(job)), Math.max(1, timeoutMs));
      })
    ]);
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}
async function terminateChildTree(child, platform = process.platform) {
  if (!child) return;
  const pid = typeof child.pid === "number" ? child.pid : void 0;
  if (pid !== void 0 && platform === "win32") {
    await terminateChildTreeAsync(child, "SIGTERM", { platform });
  } else if (pid !== void 0) {
    try {
      child.kill("SIGTERM");
    } catch {
    }
    await new Promise((resolvePromise) => {
      let timer;
      const done = () => {
        if (timer !== void 0) clearTimeout(timer);
        resolvePromise();
      };
      timer = setTimeout(done, 1200);
      timer.unref?.();
      try {
        child.once?.("close", done);
      } catch {
        done();
      }
    });
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill?.();
      } catch {
      }
    }
  } else {
    try {
      child.kill?.();
    } catch {
    }
  }
}
async function notifyMutated(providerId, action, options, job) {
  if (typeof options?.onMutated !== "function") return;
  try {
    await options.onMutated({ providerId, action, ...job ? { job: snapshotJob(job) } : {} });
  } catch {
  }
}
function delay(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}
async function cancelClientJob(providerId, options) {
  const job = jobs.get(providerId);
  if (!job || job.status !== "running") return null;
  job.cancelRequested = true;
  job.updatedAt = Date.now();
  try {
    job.abortController?.abort();
  } catch {
  }
  const child = job.child;
  if (child) await terminateChildTree(child, options.platform ?? process.platform);
  await Promise.race([job.promise, delay(5e3)]);
  return snapshotJob(job);
}
function startClientJob({ providerId, action, mode, target, options }) {
  const existing = jobs.get(providerId);
  if (existing?.status === "running") {
    throw fail(409, "JOB_IN_PROGRESS", `${AGENT_CLIENT_SPECS[providerId].name} \u5DF2\u6709\u8FDB\u884C\u4E2D\u7684\u4EFB\u52A1\uFF08${existing.action}\uFF09`, { job: snapshotJob(existing) });
  }
  const now = Date.now();
  const id = `job-${providerId}-${now.toString(36)}-${randomUUID().slice(0, 8)}`;
  const job = {
    id,
    providerId,
    action,
    mode,
    target,
    status: "running",
    phase: "prepare",
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    bytesDownloaded: 0,
    totalBytes: 0,
    percent: 0,
    error: "",
    errorCode: "",
    result: null,
    cancelRequested: false,
    abortController: new AbortController(),
    child: null,
    stageDir: "",
    logs: [],
    promise: null
  };
  jobs.set(providerId, job);
  const jobOptions = { ...options };
  pushJobLog(job, `\u5F00\u59CB${mode === "upgrade" ? "\u5347\u7EA7" : mode === "takeover" ? "\u63A5\u7BA1\u5B89\u88C5" : "\u5B89\u88C5"} ${AGENT_CLIENT_SPECS[providerId].name}\uFF08${mode}\uFF0Ctarget=${target}\uFF09`);
  job.promise = (async () => {
    let mutated = false;
    try {
      await performClientJob(job, jobOptions);
      job.status = "succeeded";
      job.phase = "done";
      job.error = "";
      job.errorCode = "";
      pushJobLog(job, `\u4EFB\u52A1\u5B8C\u6210\uFF1A\u7248\u672C ${job.result?.version ?? ""}\uFF0C\u69FD\u4F4D ${job.result?.slotId ?? ""}`);
      mutated = true;
    } catch (error) {
      if (error instanceof AgentClientError && error.code === "CANCELLED" || job.cancelRequested) {
        job.status = "cancelled";
        job.errorCode = "CANCELLED";
        job.error = "\u4EFB\u52A1\u5DF2\u53D6\u6D88";
        pushJobLog(job, "\u4EFB\u52A1\u5DF2\u53D6\u6D88\uFF0C\u5DF2\u6E05\u7406 staging \u4E34\u65F6\u76EE\u5F55");
      } else {
        job.status = "failed";
        job.errorCode = (error instanceof AgentClientError ? error.code : "") || "JOB_FAILED";
        job.error = String(error?.message ?? error).slice(0, 800);
        pushJobLog(job, `\u4EFB\u52A1\u5931\u8D25\uFF08${job.errorCode}\uFF09\uFF1A${job.error}`);
      }
    } finally {
      job.finishedAt = Date.now();
      job.updatedAt = job.finishedAt;
      job.child = null;
      job.abortController = null;
    }
    if (mutated) await notifyMutated(job.providerId, job.action, jobOptions, job);
    return snapshotJob(job);
  })();
  job.promise.catch(() => {
  });
  return job;
}
function normalizeBinaryCmd(cmd) {
  const normalized = normalizeArchiveEntryName(String(cmd ?? ""));
  if (normalized.length === 0) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", "\u6CE8\u518C\u8868\u7F3A\u5C11\u4E8C\u8FDB\u5236\u5165\u53E3\u6587\u4EF6\u540D\u3002");
  return normalized;
}
function installSingleBinaryFile({ sourcePath, destinationDir, cmd, platform }) {
  const normalized = normalizeBinaryCmd(cmd);
  if (normalized.includes("/")) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `\u5355\u6587\u4EF6\u4E8C\u8FDB\u5236\u5165\u53E3\u4E0D\u80FD\u5305\u542B\u5B50\u76EE\u5F55\uFF1A${cmd}`);
  const target = resolveWithin(destinationDir, normalized);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(sourcePath, target);
  if (platform !== "win32") {
    try {
      chmodSync(target, 493);
    } catch {
    }
  }
  return normalized;
}
function buildBinaryActive({ installedRel, binary, catalog, integrityMode, integrityVerified, sha256, sha512 }) {
  return {
    registryId: catalog.registryId,
    distribution: "binary",
    launchMode: "native",
    command: installedRel,
    shim: "",
    binName: basename(installedRel),
    argsPrefix: [],
    args: [...binary.args ?? []],
    env: { ...binary.env ?? {} },
    version: catalog.lockedVersion,
    adapterRegistryVersion: catalog.lockedVersion,
    archiveUrl: binary.archiveUrl,
    archiveKind: binary.archiveKind,
    integrityMode,
    integrityVerified,
    sha256,
    sha512: sha512 ?? ""
  };
}
async function performClientJob(job, options) {
  const { env = process.env, platform = process.platform, execPath = process.execPath } = options;
  const providerId = job.providerId;
  const spec = AGENT_CLIENT_SPECS[providerId];
  const catalog = resolveClientCatalog(options).find((row) => row.id === providerId);
  const providerDir = clientDir(providerId, env);
  const versionsDir = join(providerDir, "versions");
  const stageDir = join(providerDir, `staging-${job.id}`);
  const abortSignal = job.abortController.signal;
  const checkCancelled = () => {
    if (job.cancelRequested || abortSignal.aborted) throw fail(499, "CANCELLED", "\u4EFB\u52A1\u5DF2\u53D6\u6D88");
  };
  try {
    if (!catalog || catalog.platformSupported !== true) throw fail(400, "PLATFORM_UNSUPPORTED", catalog?.unsupportedReason || `\u5F53\u524D\u5E73\u53F0\u4E0D\u652F\u6301 ${spec.name}\u3002`);
    mkdirSync(versionsDir, { recursive: true });
    rmSync(stageDir, { recursive: true, force: true });
    mkdirSync(stageDir, { recursive: true });
    job.stageDir = stageDir;
    job.updatedAt = Date.now();
    pushJobLog(job, `\u521B\u5EFA staging \u76EE\u5F55\uFF1Astaging-${job.id}`);
    let active;
    if (catalog.distribution === "npm") {
      job.phase = "install";
      job.updatedAt = Date.now();
      const packageName = catalog.npm.packageName;
      const wantLatest = job.target === "latest";
      const specText = wantLatest ? `${packageName}@latest` : `${packageName}@${catalog.lockedVersion}`;
      job.npmSpec = specText;
      pushJobLog(job, `npm install ${specText}\uFF08--prefix staging\uFF09`);
      const runner = typeof options.npmRunner === "function" ? options.npmRunner : defaultNpmRunner;
      await runner({
        spec: specText,
        prefix: stageDir,
        env,
        signal: abortSignal,
        onChild: (child) => {
          job.child = child;
        },
        platform,
        execPath,
        providerId,
        packageName,
        requestedVersion: wantLatest ? "latest" : catalog.lockedVersion,
        args: ["install", "--prefix", stageDir, "--no-audit", "--no-fund", "--loglevel=error", specText]
      });
      checkCancelled();
      pushJobLog(job, `npm install \u5B8C\u6210\uFF1A${specText}`);
      job.phase = "verify-install";
      active = inspectNpmInstall(stageDir, spec, catalog);
      pushJobLog(job, `\u6821\u9A8C npm \u5305 ${packageName}@${active.version}\uFF08launchMode=${active.launchMode}\uFF09`);
      active.requestedTarget = job.target;
    } else {
      const binary = catalog.binary;
      const archiveKind = binary.archiveKind;
      const suffix = archiveKind === "zip" ? ".zip" : archiveKind === "tar.gz" ? ".tar.gz" : ".bin";
      const downloadPath = join(stageDir, `.download-${job.id.replace(/[^A-Za-z0-9._-]/g, "_")}${suffix}`);
      job.phase = "download";
      job.bytesDownloaded = 0;
      job.totalBytes = 0;
      job.percent = 0;
      job.updatedAt = Date.now();
      pushJobLog(job, `\u4E0B\u8F7D\u5F00\u59CB\uFF1A${binary.archiveUrl}`);
      const download = await downloadOfficialFile({
        url: binary.archiveUrl,
        destPath: downloadPath,
        allowedHosts: allowedDownloadHosts(binary.archiveUrl),
        fetchImpl: options.fetchImpl ?? globalThis.fetch,
        allowTestHttp: options.allowTestHttp === true,
        maxBytes: options.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES,
        timeoutMs: options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
        maxRedirects: options.maxRedirects ?? MAX_REDIRECTS,
        signal: abortSignal,
        onProgress: (progress) => {
          job.bytesDownloaded = progress.bytesDownloaded;
          job.totalBytes = progress.totalBytes;
          job.percent = progress.percent;
          job.updatedAt = Date.now();
        }
      });
      checkCancelled();
      job.phase = "verify";
      job.updatedAt = Date.now();
      job.sha256 = download.sha256;
      job.sha512 = download.sha512;
      pushJobLog(job, `\u4E0B\u8F7D\u5B8C\u6210\uFF1A${download.bytes} \u5B57\u8282\uFF0Csha256=${download.sha256}\uFF0Csha512=${download.sha512}`);
      let integrityMode = "https-only";
      let integrityVerified = false;
      if (typeof binary.sha512 === "string" && binary.sha512.length > 0) {
        if (download.sha512.toLowerCase() !== binary.sha512.toLowerCase()) {
          throw fail(400, "SHA512_MISMATCH", `SHA-512 \u6821\u9A8C\u5931\u8D25\uFF1A\u671F\u671B ${binary.sha512}\uFF0C\u5B9E\u9645 ${download.sha512}`);
        }
        integrityMode = "sha512";
        integrityVerified = true;
        pushJobLog(job, `SHA-512 \u6821\u9A8C\u901A\u8FC7\uFF1A${download.sha512}`);
        if (typeof binary.sha256 === "string" && binary.sha256.length > 0 && download.sha256.toLowerCase() !== binary.sha256.toLowerCase()) {
          throw fail(400, "SHA256_MISMATCH", `SHA-256 \u6821\u9A8C\u5931\u8D25\uFF1A\u671F\u671B ${binary.sha256}\uFF0C\u5B9E\u9645 ${download.sha256}`);
        }
      } else if (typeof binary.sha256 === "string" && binary.sha256.length > 0) {
        if (download.sha256.toLowerCase() !== binary.sha256.toLowerCase()) {
          throw fail(400, "SHA256_MISMATCH", `SHA-256 \u6821\u9A8C\u5931\u8D25\uFF1A\u671F\u671B ${binary.sha256}\uFF0C\u5B9E\u9645 ${download.sha256}`);
        }
        integrityMode = "sha256";
        integrityVerified = true;
        pushJobLog(job, `SHA-256 \u6821\u9A8C\u901A\u8FC7\uFF1A${download.sha256}`);
      } else {
        pushJobLog(job, `\u4E0A\u6E38\u672A\u63D0\u4F9B sha256/sha512\uFF0C\u6309 https-only \u8BB0\u5F55\u5B9E\u9645 sha256=${download.sha256}`);
      }
      job.phase = "extract";
      job.updatedAt = Date.now();
      pushJobLog(job, archiveKind === "single" ? `\u5B89\u88C5\u5355\u6587\u4EF6\u4E8C\u8FDB\u5236\uFF1A${binary.cmd}` : `\u6821\u9A8C\u5E76\u89E3\u538B ${archiveKind} \u5F52\u6863\u5230 staging`);
      let installedRel;
      if (archiveKind === "single") {
        installedRel = installSingleBinaryFile({ sourcePath: downloadPath, destinationDir: stageDir, cmd: binary.cmd, platform });
      } else {
        const extractor = typeof options.extractArchive === "function" ? options.extractArchive : extractArchiveSafelyAsync;
        await extractor({ archivePath: downloadPath, destinationDir: stageDir, kind: archiveKind, url: binary.archiveUrl, cmd: binary.cmd });
        checkCancelled();
        installedRel = normalizeBinaryCmd(binary.cmd);
      }
      try {
        rmSync(downloadPath, { force: true });
      } catch {
      }
      active = buildBinaryActive({ installedRel, binary, catalog, integrityMode, integrityVerified, sha256: download.sha256, sha512: download.sha512 });
      if (platform !== "win32") {
        const executablePath = resolveWithin(stageDir, active.command);
        try {
          chmodSync(executablePath, 493);
        } catch {
        }
      }
      pushJobLog(job, `\u89E3\u538B/\u5B89\u88C5\u5B8C\u6210\uFF0C\u5165\u53E3 ${active.command}`);
      active.requestedTarget = job.target;
    }
    checkCancelled();
    job.phase = "verify-install";
    job.updatedAt = Date.now();
    verifySlotExecutable(stageDir, active);
    pushJobLog(job, `staging \u53EF\u6267\u884C\u6587\u4EF6\u9A8C\u6536\u901A\u8FC7\uFF1A${active.command}`);
    job.phase = "activate";
    job.updatedAt = Date.now();
    const safeVersion = String(active.version || "0").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 40);
    const slotId = `${catalog.distribution}-${safeVersion}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const slotDir = join(versionsDir, slotId);
    renameSync(stageDir, slotDir);
    job.stageDir = "";
    active.slotId = slotId;
    active.installedAt = (/* @__PURE__ */ new Date()).toISOString();
    verifySlotExecutable(slotDir, active);
    atomicWriteJsonSync(join(providerDir, "active.json"), { version: 1, providerId, ...active }, { throwOnError: true });
    pushJobLog(job, `\u5DF2\u539F\u5B50\u5207\u6362\u5230\u69FD\u4F4D versions/${slotId}\uFF08\u7248\u672C ${active.version}\uFF09`);
    job.phase = "cleanup";
    job.updatedAt = Date.now();
    const state = loadClientState(env);
    const previous = state.providers[providerId] ?? normalizeStateEntry(void 0);
    const remaining = cleanupVersionSlots(providerDir, slotId);
    const preference = job.mode === "upgrade" ? previous.sourcePreference : "managed";
    const nextEntry = { sourcePreference: normalizePreference(preference), pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining };
    saveClientState(withProviderState(state, providerId, nextEntry), env);
    if (remaining.length > 0) pushJobLog(job, `\u65E7\u69FD\u4F4D\u88AB\u5360\u7528\uFF08${remaining.join(", ")}\uFF09\uFF0C\u5DF2\u8BB0\u5F55 pendingCleanup=true \u7B49\u5F85\u4E0B\u6B21\u6E05\u7406`);
    else pushJobLog(job, "\u65E7\u69FD\u4F4D\u6E05\u7406\u5B8C\u6210");
    job.result = {
      providerId,
      version: active.version,
      slotId,
      launchMode: active.launchMode,
      integrityMode: active.integrityMode,
      integrityVerified: active.integrityVerified,
      sha256: active.sha256 ?? "",
      sha512: active.sha512 ?? "",
      requestedTarget: job.target,
      sourcePreference: nextEntry.sourcePreference,
      pendingCleanup: nextEntry.pendingCleanup,
      pendingCleanupSlots: remaining
    };
    job.pendingCleanup = nextEntry.pendingCleanup;
    job.updatedAt = Date.now();
  } finally {
    if (typeof job.stageDir === "string" && job.stageDir.length > 0) {
      const leftover = job.stageDir;
      job.stageDir = "";
      try {
        rmSync(leftover, { recursive: true, force: true });
      } catch {
      }
    }
  }
}
function assertKnownClient(providerId) {
  const key = typeof providerId === "string" ? providerId.trim().toLowerCase() : "";
  if (FORBIDDEN_CLIENT_PROVIDER_IDS.includes(key)) {
    throw fail(400, "FORBIDDEN_PROVIDER", `Agent Provider "${key}" is permanently unsupported in Provider Hub`);
  }
  const spec = AGENT_CLIENT_SPECS[key];
  if (!spec) throw fail(400, "UNKNOWN_PROVIDER", `\u672A\u77E5 Agent \u5BA2\u6237\u7AEF\uFF1A${String(providerId ?? "")}`);
  return spec;
}
function setSourcePreferenceValue(providerId, preference, env) {
  const state = loadClientState(env);
  const previous = state.providers[providerId] ?? normalizeStateEntry(void 0);
  const nextEntry = { ...previous, sourcePreference: normalizePreference(preference) };
  saveClientState(withProviderState(state, providerId, nextEntry), env);
}
async function uninstallManagedClient(providerId, { env = process.env, preference = "auto" } = {}) {
  const providerDir = clientDir(providerId, env);
  try {
    rmSync(join(providerDir, "active.json"), { force: true });
  } catch (error) {
    throw fail(500, "UNINSTALL_FAILED", `\u65E0\u6CD5\u6E05\u9664\u6258\u7BA1\u6E05\u5355 active.json\uFF1A${error.message}`);
  }
  const remaining = cleanupVersionSlots(providerDir, void 0);
  try {
    for (const dirent of readdirSync(providerDir, { withFileTypes: true })) {
      if (dirent.isDirectory() && dirent.name.startsWith("staging-")) {
        const staging = join(providerDir, dirent.name);
        let inUse = false;
        for (const job of jobs.values()) {
          if (job.status === "running" && typeof job.stageDir === "string" && resolve(job.stageDir) === resolve(staging)) inUse = true;
        }
        if (inUse) continue;
        try {
          rmSync(staging, { recursive: true, force: true });
        } catch {
        }
      }
    }
  } catch {
  }
  const state = loadClientState(env);
  const nextEntry = { sourcePreference: normalizePreference(preference), pendingCleanup: remaining.length > 0, pendingCleanupSlots: remaining };
  saveClientState(withProviderState(state, providerId, nextEntry), env);
  return { pendingCleanup: nextEntry.pendingCleanup, pendingCleanupSlots: [...remaining] };
}
async function handleAgentClientAction(input, options = {}) {
  try {
    const action = String(input?.action ?? "").trim().toLowerCase();
    const rawProvider = input?.provider ?? input?.id ?? "";
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    const arch = options.arch ?? process.arch;
    const statusOptions = { ...options, env, platform, arch };
    if (action === "refresh") {
      const providerId2 = typeof rawProvider === "string" ? rawProvider.trim().toLowerCase() : "";
      if (providerId2.length > 0) assertKnownClient(providerId2);
      clearClientSystemVersionCache(providerId2.length > 0 ? providerId2 : void 0);
      retryPendingCleanup({ env });
      cleanupStaleClientStaging({ env });
      const status = await listAgentClientsStatus({ ...statusOptions, refresh: true });
      return { status: 200, body: { ok: true, ...status } };
    }
    const providerId = typeof rawProvider === "string" ? rawProvider.trim().toLowerCase() : String(rawProvider ?? "").trim().toLowerCase();
    const spec = assertKnownClient(providerId);
    if (action === "cancel") {
      const job = await cancelClientJob(providerId, statusOptions);
      const status = await listAgentClientsStatus(statusOptions);
      return { status: 200, body: { ok: true, job, providers: status.providers, jobs: status.jobs } };
    }
    const running = jobs.get(providerId);
    if (["install", "takeover", "upgrade", "uninstall", "use-system", "use-managed"].includes(action) && running?.status === "running") {
      throw fail(409, "JOB_IN_PROGRESS", `${spec.name} \u5DF2\u6709\u8FDB\u884C\u4E2D\u7684\u4EFB\u52A1\uFF08${running.action}\uFF09`, { job: snapshotJob(running) });
    }
    if (action === "install" || action === "takeover") {
      const takeover = action === "takeover" || input?.takeover === true;
      const current = await getAgentClientStatus(providerId, statusOptions);
      if (current.managedInstalled) {
        if (takeover) {
          setSourcePreferenceValue(providerId, "managed", env);
          await notifyMutated(providerId, action, options);
          const status = await listAgentClientsStatus(statusOptions);
          return { status: 200, body: { ok: true, alreadyInstalled: true, job: null, providers: status.providers, jobs: status.jobs } };
        }
        throw fail(409, "ALREADY_INSTALLED", `\u5DF2\u5B89\u88C5\u6258\u7BA1\u7248\u672C ${current.managedVersion}\uFF0C\u5982\u9700\u66F4\u65B0\u8BF7\u4F7F\u7528 upgrade\u3002`, { provider: providerId, managedVersion: current.managedVersion });
      }
      if (current.conflict === "system-installed" && !takeover) {
        throw fail(409, "SYSTEM_CONFLICT", "\u68C0\u6D4B\u5230\u7CFB\u7EDF\u5DF2\u5B89\u88C5\u8BE5\u5BA2\u6237\u7AEF\uFF0C\u8BF7\u786E\u8BA4\u63A5\u7BA1\u6216\u7EE7\u7EED\u4F7F\u7528\u7CFB\u7EDF\u5B89\u88C5\u3002", { provider: providerId, systemPath: current.systemPath, systemVersion: current.systemVersion });
      }
      if (!current.platformSupported) throw fail(400, "PLATFORM_UNSUPPORTED", current.unsupportedReason || `\u5F53\u524D\u5E73\u53F0\u4E0D\u652F\u6301 ${spec.name}\u3002`, { provider: providerId });
      const job = startClientJob({ providerId, action: takeover ? "takeover" : "install", mode: takeover ? "takeover" : "install", target: "locked", options: statusOptions });
      return { status: 202, body: { ok: true, accepted: true, job: snapshotJob(job) } };
    }
    if (action === "upgrade") {
      const current = await getAgentClientStatus(providerId, statusOptions);
      if (!current.managedInstalled) throw fail(409, "NOT_INSTALLED", `\u5C1A\u672A\u5B89\u88C5 ${spec.name} \u7684\u6258\u7BA1\u7248\u672C\uFF0C\u8BF7\u5148\u6267\u884C install\u3002`, { provider: providerId });
      const target = input?.target === void 0 ? "locked" : String(input.target).trim().toLowerCase();
      if (target !== "locked" && target !== "latest") throw fail(400, "INVALID_TARGET", `upgrade \u7684 target \u53EA\u80FD\u662F locked \u6216 latest\uFF0C\u6536\u5230\uFF1A${String(input?.target)}`);
      if (target === "latest" && spec.distribution !== "npm") throw fail(400, "TARGET_UNSUPPORTED", `${spec.name} \u7684\u4E8C\u8FDB\u5236\u5206\u53D1\u5305\u4EC5\u652F\u6301\u9501\u5B9A\u7248\u672C ${current.lockedVersion}\uFF0C\u4E0D\u652F\u6301 target: latest\u3002`);
      if (target === "locked" && current.managedVersion === current.lockedVersion) {
        const status = await listAgentClientsStatus(statusOptions);
        return { status: 200, body: { ok: true, upToDate: true, job: null, providers: status.providers, jobs: status.jobs } };
      }
      const job = startClientJob({ providerId, action: "upgrade", mode: "upgrade", target, options: statusOptions });
      return { status: 202, body: { ok: true, accepted: true, job: snapshotJob(job) } };
    }
    if (action === "uninstall") {
      const result = await uninstallManagedClient(providerId, { env, preference: "auto" });
      await notifyMutated(providerId, "uninstall", options);
      const status = await listAgentClientsStatus(statusOptions);
      return { status: 200, body: { ok: true, pendingCleanup: result.pendingCleanup, pendingCleanupSlots: result.pendingCleanupSlots, job: null, providers: status.providers, jobs: status.jobs } };
    }
    if (action === "use-system") {
      let result = { pendingCleanup: false, pendingCleanupSlots: [] };
      if (input?.uninstallManaged === true) {
        result = await uninstallManagedClient(providerId, { env, preference: "system" });
      } else {
        setSourcePreferenceValue(providerId, "system", env);
        const state = loadClientState(env).providers[providerId];
        result = { pendingCleanup: state?.pendingCleanup === true, pendingCleanupSlots: state?.pendingCleanupSlots ?? [] };
      }
      await notifyMutated(providerId, "use-system", options);
      const status = await listAgentClientsStatus(statusOptions);
      return { status: 200, body: { ok: true, pendingCleanup: result.pendingCleanup, pendingCleanupSlots: result.pendingCleanupSlots, job: null, providers: status.providers, jobs: status.jobs } };
    }
    if (action === "use-managed") {
      const current = await getAgentClientStatus(providerId, statusOptions);
      if (!current.managedInstalled) throw fail(409, "NOT_INSTALLED", `\u5C1A\u672A\u5B89\u88C5 ${spec.name} \u7684\u6258\u7BA1\u7248\u672C\uFF0C\u65E0\u6CD5\u5207\u6362\u5230\u6258\u7BA1\u7248\u672C\u3002`, { provider: providerId });
      setSourcePreferenceValue(providerId, "managed", env);
      await notifyMutated(providerId, "use-managed", options);
      const status = await listAgentClientsStatus(statusOptions);
      return { status: 200, body: { ok: true, job: null, providers: status.providers, jobs: status.jobs } };
    }
    throw fail(400, "UNKNOWN_ACTION", `\u672A\u77E5\u5BA2\u6237\u7AEF\u64CD\u4F5C\uFF1A${String(input?.action ?? "")}`);
  } catch (error) {
    if (error instanceof AgentClientError) {
      return { status: error.status ?? 400, body: { ok: false, code: error.code ?? "AGENT_CLIENT_ERROR", error: error.message, ...error.details ?? {} } };
    }
    return { status: 500, body: { ok: false, code: "INTERNAL_ERROR", error: String(error?.message ?? error).slice(0, 600) } };
  }
}
export {
  cleanupStaleClientStaging,
  getAgentClientJob,
  getAgentClientJobs,
  handleAgentClientAction,
  jobs,
  retryPendingCleanup,
  snapshotAgentClientJob,
  snapshotJob,
  waitForAgentClientJob
};
