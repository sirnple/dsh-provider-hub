const LOGIN_JOB_TTL_MS = 15 * 6e4;
function stripAnsi(text) {
  return String(text ?? "").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
}
function extractUrlFromText(text) {
  const match = /https?:\/\/[^\s"'<>]+/i.exec(stripAnsi(text));
  return match ? match[0] : "";
}
function extractDeviceCodeFromText(text) {
  const clean = stripAnsi(text);
  const explicit = /(?:one[- ]time\s+|user\s+|verification\s+|device\s+)?code[:\s]+["'`]?([A-Z0-9]{4,5}-[A-Z0-9]{4,5})["'`]?/i.exec(clean);
  if (explicit) return explicit[1].toUpperCase();
  const standalone = /(?<![A-Z0-9-])([A-Z0-9]{4}-[A-Z0-9]{4})(?![A-Z0-9-])/g;
  for (const match of clean.matchAll(standalone)) {
    const candidate = match[1];
    if (/[A-Z]/.test(candidate) && /[0-9]/.test(candidate)) return candidate;
    if (/^[A-Z]{4}-[A-Z]{4}$/.test(candidate)) return candidate;
  }
  return "";
}
function appendBoundedOutput(current, chunk, maxChars = 2500) {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 2500;
  const combined = stripAnsi(`${String(current ?? "")}${String(chunk ?? "")}`);
  return combined.length > limit ? combined.slice(-limit) : combined;
}
function clearLoginTimeout(job) {
  if (job && job.timeoutTimer !== void 0) {
    clearTimeout(job.timeoutTimer);
    job.timeoutTimer = void 0;
  }
}
function scheduleLoginTimeout(job, ttlMs, onExpire) {
  if (!job) return void 0;
  clearLoginTimeout(job);
  const delay = Number.isFinite(ttlMs) && ttlMs > 0 ? Math.floor(ttlMs) : LOGIN_JOB_TTL_MS;
  const timer = setTimeout(() => {
    if (job.timeoutTimer === timer) job.timeoutTimer = void 0;
    onExpire();
  }, delay);
  timer.unref?.();
  job.timeoutTimer = timer;
  return timer;
}
function createLoginJobRegistry(options = {}) {
  const jobs = /* @__PURE__ */ new Map();
  const defaultTtlMs = options.ttlMs ?? LOGIN_JOB_TTL_MS;
  const terminate = typeof options.terminate === "function" ? options.terminate : () => {
  };
  const cleanup = typeof options.cleanup === "function" ? options.cleanup : () => {
  };
  const removeJob = (key, { terminate: runTerminate = true, cleanup: runCleanup = true } = {}) => {
    const job = jobs.get(key);
    if (job === void 0) return false;
    clearLoginTimeout(job);
    jobs.delete(key);
    if (runTerminate) terminate(job);
    if (runCleanup) cleanup(job);
    return true;
  };
  const registry = {
    jobs,
    set(key, job, setOptions = {}) {
      if (jobs.has(key)) removeJob(key);
      jobs.set(key, job);
      scheduleLoginTimeout(job, setOptions.ttlMs ?? defaultTtlMs, () => {
        if (jobs.get(key) !== job) return;
        jobs.delete(key);
        if (typeof setOptions.onExpire === "function") {
          setOptions.onExpire(key, job);
          return;
        }
        if (typeof options.onExpire === "function") {
          options.onExpire(key, job);
          return;
        }
        terminate(job);
        cleanup(job);
      });
      return job;
    },
    get(key) {
      return jobs.get(key);
    },
    values() {
      return jobs.values();
    },
    remove(key, removeOptions = {}) {
      return removeJob(key, removeOptions);
    },
    disposeAll() {
      for (const [key, job] of [...jobs.entries()]) {
        clearLoginTimeout(job);
        jobs.delete(key);
        terminate(job);
        cleanup(job);
      }
    }
  };
  return registry;
}
export {
  LOGIN_JOB_TTL_MS,
  appendBoundedOutput,
  clearLoginTimeout,
  createLoginJobRegistry,
  extractDeviceCodeFromText,
  extractUrlFromText,
  scheduleLoginTimeout,
  stripAnsi
};
