/**
 * Host home and DSH_HOME resolution shared by every host-side module.
 *
 * `os.userInfo()` reads the operating-system account database instead of the
 * HOME / USERPROFILE environment, so an ACP proxy child whose profile env
 * redirects those variables still writes leases, cursors and spools under the
 * real host `~/.dsh` unless DSH_HOME is set explicitly.
 */
import { realpathSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'

/** Real operating-system home directory with bounded fallbacks. */
export function resolveHostHome(): string {
  try {
    const info = userInfo()
    if (typeof info?.homedir === 'string' && info.homedir.length > 0) return info.homedir
  } catch {}
  try {
    const home = homedir()
    if (typeof home === 'string' && home.length > 0) return home
  } catch {}
  return process.cwd()
}

/** `$DSH_HOME` when non-empty after trim, otherwise `<real host home>/.dsh`. */
export function resolveHostDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  if (explicit.length > 0) return resolve(explicit)
  return join(resolveHostHome(), '.dsh')
}

/** Canonical path for comparisons: realpath when possible, case-folded on win32. */
export function comparablePath(value: string): string {
  let canonical: string
  try {
    canonical = realpathSync(value)
  } catch {
    canonical = resolve(String(value))
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}
