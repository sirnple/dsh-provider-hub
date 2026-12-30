import { spawn } from "node:child_process";
import { join } from "node:path";
function openSystemBrowser(url, { env = process.env, platform = process.platform, disabled = false, spawnImpl = spawn } = {}) {
  if (disabled === true) return false;
  if (env?.DSH_PROVIDER_HUB_NO_BROWSER === "1" || process.env.DSH_PROVIDER_HUB_NO_BROWSER === "1") return false;
  const target = typeof url === "string" ? url.trim() : "";
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(target)) return false;
  try {
    let child;
    if (platform === "win32") {
      const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
      const rundll32 = join(systemRoot, "System32", "rundll32.exe");
      child = spawnImpl(rundll32, ["url.dll,FileProtocolHandler", target], {
        stdio: "ignore",
        detached: true,
        windowsHide: true
      });
    } else if (platform === "darwin") {
      child = spawnImpl("open", [target], { stdio: "ignore", detached: true, windowsHide: true });
    } else {
      child = spawnImpl("xdg-open", [target], { stdio: "ignore", detached: true, windowsHide: true });
    }
    child.on("error", () => {
    });
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}
export {
  openSystemBrowser
};
