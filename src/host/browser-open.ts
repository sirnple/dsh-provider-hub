/**
 * Open an official HTTPS login URL in the host's system default browser.
 * Running from the Node.js Host avoids browser/Electron async popup blockers
 * after fetch() calls, so the user does not have to click an extra link.
 * Set DSH_PROVIDER_HUB_NO_BROWSER=1 in automated tests to suppress launching.
 */
import { spawn } from 'node:child_process'
import { join } from 'node:path'

export function openSystemBrowser(url: any, { env = process.env, platform = process.platform, disabled = false, spawnImpl = spawn }: any = {}) {
  if (disabled === true) return false
  if (env?.DSH_PROVIDER_HUB_NO_BROWSER === '1' || process.env.DSH_PROVIDER_HUB_NO_BROWSER === '1') return false
  const target = typeof url === 'string' ? url.trim() : ''
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(target)) return false
  try {
    let child
    if (platform === 'win32') {
      // rundll32 passes the URL straight to ShellExecute without cmd.exe parsing `&`.
      const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
      const rundll32 = join(systemRoot, 'System32', 'rundll32.exe')
      child = spawnImpl(rundll32, ['url.dll,FileProtocolHandler', target], {
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
      })
    } else if (platform === 'darwin') {
      child = spawnImpl('open', [target], { stdio: 'ignore', detached: true, windowsHide: true })
    } else {
      child = spawnImpl('xdg-open', [target], { stdio: 'ignore', detached: true, windowsHide: true })
    }
    child.on('error', () => {})
    child.unref?.()
    return true
  } catch {
    return false
  }
}
