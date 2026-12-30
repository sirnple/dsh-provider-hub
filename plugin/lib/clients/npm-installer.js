import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import {
  GROK_INSTALL_HOME_DIR,
  fail,
  findExecutableOnHost,
  isPathInside,
  isPathInsideOrSame,
  isRegularFile,
  readFileHeadSync
} from "./catalog.js";
import { resolveWithin } from "./archive.js";
function resolveNpmInvocation({ env = process.env, platform = process.platform, execPath = process.execPath } = {}) {
  const execDir = dirname(execPath);
  const jsCandidates = [
    join(execDir, "node_modules", "npm", "bin", "npm-cli.js"),
    join(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")
  ];
  const npmPath = findExecutableOnHost(platform === "win32" ? ["npm.cmd", "npm"] : ["npm"], env, platform);
  if (npmPath) {
    const npmDir = dirname(npmPath);
    jsCandidates.push(
      join(npmDir, "node_modules", "npm", "bin", "npm-cli.js"),
      join(npmDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")
    );
  }
  for (const candidate of [...new Set(jsCandidates)]) {
    if (isRegularFile(candidate)) {
      return { command: execPath, argsPrefix: [candidate], shell: false, source: "node-npm-cli", npmCliPath: candidate };
    }
  }
  if (platform === "win32") {
    return { command: npmPath ?? "npm.cmd", argsPrefix: [], shell: true, source: "npm-cmd", npmCliPath: "" };
  }
  return { command: npmPath ?? "npm", argsPrefix: [], shell: false, source: "npm", npmCliPath: "" };
}
async function defaultNpmRunner({ spec, prefix, env = process.env, signal, onChild, platform = process.platform, execPath = process.execPath, providerId } = {}) {
  const invocation = resolveNpmInvocation({ env, platform, execPath });
  const args = [...invocation.argsPrefix, "install", "--prefix", prefix, "--no-audit", "--no-fund", "--loglevel=error", spec];
  const childEnv = { ...env, NO_UPDATE_NOTIFIER: "1", npm_config_update_notifier: "false" };
  const nodeDir = dirname(execPath);
  const currentPath = env.PATH ?? env.Path ?? "";
  childEnv.PATH = `${nodeDir}${delimiter}${currentPath}`;
  if (platform === "win32" || env.Path !== void 0) childEnv.Path = childEnv.PATH;
  if (providerId === "grok-build") {
    childEnv.GROK_HOME = join(prefix, GROK_INSTALL_HOME_DIR);
  }
  return await new Promise((resolvePromise, rejectPromise) => {
    let stderr = "";
    let settled = false;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      settle(value);
    };
    let child;
    try {
      child = spawn(invocation.command, args, {
        cwd: prefix,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: invocation.shell === true
      });
    } catch (error) {
      rejectPromise(fail(500, "NPM_INSTALL_FAILED", `\u65E0\u6CD5\u542F\u52A8 npm\uFF1A${error.message}`));
      return;
    }
    try {
      onChild?.(child);
    } catch {
    }
    child.stdout?.on("data", () => {
    });
    child.stderr?.on("data", (chunk) => {
      stderr = `${stderr}${String(chunk)}`.slice(-4e3);
    });
    child.on("error", (error) => finish(rejectPromise, fail(500, "NPM_INSTALL_FAILED", `npm install \u542F\u52A8\u5931\u8D25\uFF1A${error.message}`)));
    child.on("close", (code) => {
      if (signal?.aborted) finish(rejectPromise, fail(499, "CANCELLED", "\u4EFB\u52A1\u5DF2\u53D6\u6D88"));
      else if (code === 0) finish(resolvePromise, { code });
      else finish(rejectPromise, fail(500, "NPM_INSTALL_FAILED", `npm install \u5931\u8D25\uFF08exit ${code ?? -1}\uFF09\uFF1A${stderr.trim().slice(-800)}`));
    });
  });
}
function normalizeBinField(pkgJson, packageName) {
  const bin = pkgJson?.bin;
  if (typeof bin === "string" && bin.trim().length > 0) {
    const base = packageName.startsWith("@") ? packageName.split("/")[1] : packageName;
    return { [base]: bin.trim() };
  }
  if (bin && typeof bin === "object" && !Array.isArray(bin)) {
    const out = {};
    for (const [key, value] of Object.entries(bin)) if (typeof value === "string" && value.trim().length > 0) out[key] = value.trim();
    return out;
  }
  return {};
}
function isNodeScriptEntry(entryAbs) {
  if (/\.(?:[cm]?js)$/i.test(entryAbs)) return true;
  if (/\.(?:exe|com|cmd|bat|ps1)$/i.test(entryAbs)) return false;
  const headBuf = readFileHeadSync(entryAbs, 512);
  const head = headBuf.toString("utf8");
  if (/^#!.*\bnode\b/.test(head)) return true;
  if (headBuf.includes(0)) return false;
  return /\b(?:require\s*\(|import\s+[\w{*'"]|module\.exports\b|export\s+(?:default|const|function|class)\b)/.test(head);
}
function findFirstExistingFile(candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && isRegularFile(candidate)) return candidate;
  }
  return void 0;
}
function assertRealInside(baseDir, filePath, label) {
  let realBase;
  let realFile;
  try {
    realBase = realpathSync(baseDir);
  } catch {
    realBase = resolve(baseDir);
  }
  try {
    realFile = realpathSync(filePath);
  } catch {
    throw fail(500, "VERIFY_EXECUTABLE_FAILED", `${label} \u4E0D\u5B58\u5728\uFF1A${filePath}`);
  }
  if (!isPathInside(realBase, realFile)) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `${label} \u89E3\u6790\u5230\u6258\u7BA1\u76EE\u5F55\u4E4B\u5916\uFF1A${filePath}`);
  return realFile;
}
function inspectNpmInstall(stageDir, spec, catalog) {
  const packageName = catalog.npm.packageName;
  const pkgDir = join(stageDir, "node_modules", ...packageName.split("/"));
  if (!isPathInsideOrSame(stageDir, pkgDir) || !isPathInside(stageDir, pkgDir)) throw fail(400, "UNSAFE_ARCHIVE_ENTRY", `npm \u5305\u76EE\u5F55\u9003\u9038\uFF1A${packageName}`);
  const pkgJsonPath = join(pkgDir, "package.json");
  let pkgJson;
  try {
    pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  } catch {
    throw fail(500, "NPM_VERIFY_FAILED", `npm install \u5DF2\u5B8C\u6210\u4F46\u65E0\u6CD5\u8BFB\u53D6 ${packageName} \u7684 package.json\u3002`);
  }
  const actualVersion = typeof pkgJson?.version === "string" ? pkgJson.version.trim() : "";
  if (actualVersion.length === 0) throw fail(500, "NPM_VERIFY_FAILED", `${packageName} \u7684 package.json \u7F3A\u5C11 version\u3002`);
  const binField = normalizeBinField(pkgJson, packageName);
  const binName = spec.binNames.find((name) => typeof binField[name] === "string" && binField[name].length > 0) ?? Object.keys(binField)[0];
  if (binName === void 0 || typeof binField[binName] !== "string") throw fail(500, "NPM_VERIFY_FAILED", `${packageName} \u6CA1\u6709\u53EF\u7528\u7684 bin \u5165\u53E3\u3002`);
  const entryPath = resolveWithin(pkgDir, binField[binName]);
  if (!isRegularFile(entryPath)) throw fail(500, "NPM_VERIFY_FAILED", `${packageName} \u7684 bin \u5165\u53E3\u4E0D\u5B58\u5728\uFF1A${binField[binName]}`);
  const entryReal = assertRealInside(stageDir, entryPath, "npm bin \u5165\u53E3");
  const dotBin = join(stageDir, "node_modules", ".bin");
  const nativeCandidates = [];
  if (process.platform === "win32" || catalog.platformKey.startsWith("windows-")) {
    nativeCandidates.push(join(dotBin, `${binName}.exe`));
    if (spec.id === "grok-build") nativeCandidates.push(join(stageDir, GROK_INSTALL_HOME_DIR, "bin", `${binName}.exe`));
    nativeCandidates.push(join(pkgDir, "bin", `${binName}.exe`));
  }
  const nativePath = findFirstExistingFile(nativeCandidates);
  const isWindowsTarget = catalog.platformKey.startsWith("windows-");
  let launchMode;
  let commandReal;
  let shimReal = "";
  if (nativePath !== void 0 && isWindowsTarget) {
    launchMode = "native";
    commandReal = assertRealInside(stageDir, nativePath, "\u539F\u751F\u53EF\u6267\u884C\u6587\u4EF6");
  } else if (isNodeScriptEntry(entryReal)) {
    launchMode = "node";
    commandReal = entryReal;
    const shimPath = findFirstExistingFile(isWindowsTarget ? [join(dotBin, `${binName}.cmd`), join(dotBin, `${binName}.exe`)] : [join(dotBin, binName)]);
    if (shimPath !== void 0) shimReal = assertRealInside(stageDir, shimPath, "\u547D\u4EE4 shim");
  } else {
    launchMode = "native";
    commandReal = entryReal;
  }
  const toRel = (abs) => relative(stageDir, abs).split(sep).join("/");
  return {
    registryId: catalog.registryId,
    distribution: "npm",
    launchMode,
    command: toRel(commandReal),
    shim: shimReal.length > 0 ? toRel(shimReal) : "",
    binName,
    argsPrefix: [],
    args: [...catalog.npm.args],
    env: { ...catalog.npm.env },
    version: actualVersion,
    adapterRegistryVersion: catalog.lockedVersion,
    npmPackage: packageName,
    integrityMode: "npm-registry",
    integrityVerified: true,
    sha256: "",
    sha512: ""
  };
}
export {
  defaultNpmRunner,
  inspectNpmInstall,
  resolveNpmInvocation
};
