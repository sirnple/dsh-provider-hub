import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const TRANSIENT_RENAME_CODES = /* @__PURE__ */ new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
const ATOMIC_WRITE_RETRIES = 6;
let sleepBuffer;
try {
  sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
} catch {
  sleepBuffer = void 0;
}
function sleepSync(ms) {
  const delay = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  if (delay === 0) return;
  try {
    if (sleepBuffer !== void 0) {
      Atomics.wait(sleepBuffer, 0, 0, delay);
      return;
    }
  } catch {
  }
  const until = Date.now() + delay;
  while (Date.now() < until) {
  }
}
function atomicWriteFileSync(file, content, options = {}) {
  const target = String(file);
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now().toString(36)}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    if (options.mode === void 0) writeFileSync(temp, content);
    else writeFileSync(temp, content, { mode: options.mode });
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(temp, target);
        return;
      } catch (error) {
        const code = error?.code;
        if (code === void 0 || !TRANSIENT_RENAME_CODES.has(code) || attempt >= ATOMIC_WRITE_RETRIES) throw error;
        sleepSync(6 * (attempt + 1));
      }
    }
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
    }
    throw error;
  }
}
function atomicWriteJsonSync(file, value, options = {}) {
  const indent = options.indent ?? 2;
  const trailingNewline = options.trailingNewline ?? true;
  const throwOnError = options.throwOnError ?? false;
  try {
    const json = JSON.stringify(value, null, indent);
    if (json === void 0) throw new TypeError("atomicWriteJsonSync: value is not JSON-serializable");
    atomicWriteFileSync(file, trailingNewline ? `${json}
` : json);
    return true;
  } catch (error) {
    if (throwOnError) throw error;
    return false;
  }
}
function readJsonFileSafe(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}
function removeDirIfEmpty(dir) {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
  }
}
export {
  atomicWriteFileSync,
  atomicWriteJsonSync,
  readJsonFileSafe,
  removeDirIfEmpty,
  sleepSync
};
