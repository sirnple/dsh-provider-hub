import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
function isPidAlive(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}
function isEntrypointModule(scriptUrl, argv1 = process.argv[1]) {
  if (typeof argv1 !== "string" || argv1.length === 0) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(scriptUrl));
  } catch {
    return false;
  }
}
function terminateChildTreeAsync(child, signal = "SIGTERM", options = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const platform = options.platform ?? process.platform;
  const timeoutMs = typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 3e3;
  if (platform !== "win32") {
    try {
      child.kill(signal);
    } catch {
    }
    return Promise.resolve();
  }
  return new Promise((resolvePromise) => {
    let settled = false;
    let timer;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer !== void 0) clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill();
        } catch {
        }
      }
      resolvePromise();
    };
    const pid = child.pid;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      finish();
      return;
    }
    let killer;
    try {
      killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {
      finish();
      return;
    }
    timer = setTimeout(() => {
      try {
        killer.kill();
      } catch {
      }
      finish();
    }, timeoutMs);
    timer.unref();
    killer.once("close", finish);
    killer.once("error", finish);
  });
}
function spawnPipedChild(command, args, options = {}) {
  const spawnOptions = {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    shell: options.shell ?? false
  };
  return spawn(command, args, spawnOptions);
}
export {
  isEntrypointModule,
  isPidAlive,
  spawnPipedChild,
  terminateChildTreeAsync
};
