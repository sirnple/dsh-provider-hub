import { createInterface } from "node:readline";
import { spawnPipedChild } from "../core/process.js";
function parseJsonLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return void 0;
  }
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function runAcpProxy(options) {
  const { name, label } = options;
  const argv = options.argv;
  const command = argv[0];
  if (typeof command !== "string" || command.length === 0) {
    throw new Error(`${name}: missing official CLI executable`);
  }
  const args = argv.slice(1);
  const io = options.io ?? process;
  const usageTracker = options.usageTracker;
  const releaseLease = options.releaseLease ?? (() => {
  });
  const useShell = options.allowWindowsCmdShell === true && process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
  let child;
  try {
    child = spawnPipedChild(command, args, {
      cwd: process.cwd(),
      env: options.env ?? process.env,
      shell: useShell
    });
  } catch (error) {
    releaseLease();
    throw error;
  }
  let cleaned = false;
  const cleanups = /* @__PURE__ */ new Set();
  const runCleanup = () => {
    if (cleaned) return;
    cleaned = true;
    releaseLease();
    detachLeaseHooks();
    for (const close of cleanups) {
      try {
        close();
      } catch {
      }
    }
    cleanups.clear();
  };
  const onCleanup = (close) => {
    if (typeof close !== "function") return;
    if (cleaned) {
      try {
        close();
      } catch {
      }
      return;
    }
    cleanups.add(close);
  };
  const onSigint = () => {
    runCleanup();
    try {
      child.kill("SIGINT");
    } catch {
    }
    process.exit(130);
  };
  const onSigterm = () => {
    runCleanup();
    try {
      child.kill("SIGTERM");
    } catch {
    }
    process.exit(143);
  };
  const onProcessExit = () => {
    releaseLease();
  };
  const detachLeaseHooks = () => {
    process.removeListener("exit", onProcessExit);
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  };
  process.on("exit", onProcessExit);
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  child.stderr.pipe(io.stderr);
  child.stdin.on("error", () => {
  });
  child.on("error", (error) => {
    runCleanup();
    usageTracker?.childExited?.(`${label} launch failed: ${error.message}`);
    io.stderr.write(`${name}: official CLI launch failed: ${error.message}
`);
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    runCleanup();
    if (signal !== null && code === null) {
      io.stdin.destroy?.();
      return;
    }
    process.exitCode = code ?? 0;
  });
  child.on("close", (code, signal) => {
    runCleanup();
    usageTracker?.childExited?.(`${label} process exited (${code ?? signal}) before the prompt response`);
  });
  let clientChain = Promise.resolve();
  const input = createInterface({ input: io.stdin, crlfDelay: Infinity });
  input.on("line", (line) => {
    clientChain = clientChain.then(async () => {
      const parsed = parseJsonLine(line);
      const outcome = options.onClientLine === void 0 ? void 0 : await options.onClientLine({ line, parsed, io, onCleanup });
      if (outcome?.localLines !== void 0) {
        for (const local of outcome.localLines) {
          if (!io.stdout.destroyed) io.stdout.write(`${local}
`);
        }
      }
      const forwardLine = outcome?.forwardLine === void 0 ? line : outcome.forwardLine;
      if (forwardLine === null) return;
      if (child.stdin.destroyed) return;
      usageTracker?.request?.(outcome?.request !== void 0 ? outcome.request : parsed);
      child.stdin.write(`${forwardLine}
`);
    }).catch((error) => {
      io.stderr.write(`${name}: request forwarding failed: ${errorMessage(error)}
`);
    });
  });
  io.stdin.on("end", () => {
    clientChain.then(() => {
      if (!child.stdin.destroyed) child.stdin.end();
    }).catch(() => {
    });
  });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  output.on("line", (line) => {
    const parsed = parseJsonLine(line);
    let outcome;
    try {
      outcome = options.onChildLine?.({ line, parsed, io });
    } catch (error) {
      io.stderr.write(`${name}: child line hook failed: ${errorMessage(error)}
`);
      outcome = void 0;
    }
    const outputLine = outcome?.outputLine === void 0 ? line : outcome.outputLine;
    const tracked = outcome?.tracked !== void 0 ? outcome.tracked : parsed;
    if (tracked !== void 0) {
      if (outcome?.trackNotification !== false) usageTracker?.notification?.(tracked);
      if (outcome?.trackResponse !== false) usageTracker?.response?.(tracked);
    }
    if (outputLine !== null && !io.stdout.destroyed) io.stdout.write(`${outputLine}
`);
  });
  return child;
}
export {
  runAcpProxy
};
