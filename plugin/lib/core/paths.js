import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
function resolveHostHome() {
  try {
    const info = userInfo();
    if (typeof info?.homedir === "string" && info.homedir.length > 0) return info.homedir;
  } catch {
  }
  try {
    const home = homedir();
    if (typeof home === "string" && home.length > 0) return home;
  } catch {
  }
  return process.cwd();
}
function resolveHostDshHome(env = process.env) {
  const explicit = typeof env?.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  if (explicit.length > 0) return resolve(explicit);
  return join(resolveHostHome(), ".dsh");
}
function comparablePath(value) {
  let canonical;
  try {
    canonical = realpathSync(value);
  } catch {
    canonical = resolve(String(value));
  }
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}
export {
  comparablePath,
  resolveHostDshHome,
  resolveHostHome
};
