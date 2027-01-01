/**
 * Isolated npm invocation and installed-package inspection for managed npm
 * Agent clients. Dependencies are installed into a staging prefix and the
 * resulting bin entry is verified to stay inside that prefix.
 */
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path'
import {
  GROK_INSTALL_HOME_DIR,
  fail,
  findExecutableOnHost,
  isPathInside,
  isPathInsideOrSame,
  isRegularFile,
  readFileHeadSync,
} from './catalog.js'
import { resolveWithin } from './archive.js'
import { prepareCommandSpawn } from '../core/process.js'

/** Prefer running npm-cli.js through the current Node binary to avoid cmd.exe. */
export function resolveNpmInvocation({ env = process.env, platform = process.platform, execPath = process.execPath }: any = {}): {
  command: string
  argsPrefix: string[]
  shell: boolean
  source: string
  npmCliPath: string
} {
  const execDir = dirname(execPath)
  const jsCandidates = [
    join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  const npmPath = findExecutableOnHost(platform === 'win32' ? ['npm.cmd', 'npm'] : ['npm'], env, platform)
  if (npmPath) {
    const npmDir = dirname(npmPath)
    jsCandidates.push(
      join(npmDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      join(npmDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    )
  }
  for (const candidate of [...new Set(jsCandidates)]) {
    if (isRegularFile(candidate)) {
      return { command: execPath, argsPrefix: [candidate], shell: false, source: 'node-npm-cli', npmCliPath: candidate }
    }
  }
  if (platform === 'win32') {
    return { command: npmPath ?? 'npm.cmd', argsPrefix: [], shell: true, source: 'npm-cmd', npmCliPath: '' }
  }
  return { command: npmPath ?? 'npm', argsPrefix: [], shell: false, source: 'npm', npmCliPath: '' }
}

export async function defaultNpmRunner({ spec, prefix, env = process.env, signal, onChild, platform = process.platform, execPath = process.execPath, providerId }: any = {}): Promise<{ code: number }> {
  const invocation = resolveNpmInvocation({ env, platform, execPath })
  const args = [...invocation.argsPrefix, 'install', '--prefix', prefix, '--no-audit', '--no-fund', '--loglevel=error', spec]
  const childEnv: Record<string, any> = { ...env, NO_UPDATE_NOTIFIER: '1', npm_config_update_notifier: 'false' }
  // Lifecycle scripts (for example grok's `node bin/postinstall.js`) spawn a
  // bare `node`; make sure the directory of the Node binary running npm is on
  // PATH even when the caller passed a filtered environment.
  const nodeDir = dirname(execPath)
  const currentPath = env.PATH ?? env.Path ?? ''
  childEnv.PATH = `${nodeDir}${delimiter}${currentPath}`
  if (platform === 'win32' || env.Path !== undefined) childEnv.Path = childEnv.PATH
  if (providerId === 'grok-build') {
    // The official @xai-official/grok postinstall writes ~/.grok/bin. Redirect
    // it into the staging slot so the managed install never touches a system
    // installation or any existing GROK_HOME credentials/config.
    childEnv.GROK_HOME = join(prefix, GROK_INSTALL_HOME_DIR)
  }
  return await new Promise<{ code: number }>((resolvePromise, rejectPromise) => {
    let stderr = ''
    let settled = false
    const finish = (settle: (value: any) => void, value: any): void => { if (settled) return; settled = true; settle(value) }
    let child: any
    try {
      // The fallback `npm-cmd` branch targets a `.cmd` shim. Route it through
      // cmd.exe with explicit quoting so paths such as
      // `C:\Program Files\nodejs\npm.cmd` are not split on the space.
      const spawnPlan = prepareCommandSpawn(invocation.command, args, platform, { ...process.env, ...env })
      child = spawn(spawnPlan.command, spawnPlan.args, {
        cwd: prefix,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: spawnPlan.shell,
        windowsVerbatimArguments: spawnPlan.windowsVerbatimArguments,
      })
    } catch (error: any) {
      rejectPromise(fail(500, 'NPM_INSTALL_FAILED', `无法启动 npm：${error.message}`))
      return
    }
    try { onChild?.(child) } catch {}
    child.stdout?.on('data', () => {})
    child.stderr?.on('data', (chunk: any) => { stderr = `${stderr}${String(chunk)}`.slice(-4000) })
    child.on('error', (error: any) => finish(rejectPromise, fail(500, 'NPM_INSTALL_FAILED', `npm install 启动失败：${error.message}`)))
    child.on('close', (code: any) => {
      if (signal?.aborted) finish(rejectPromise, fail(499, 'CANCELLED', '任务已取消'))
      else if (code === 0) finish(resolvePromise, { code })
      else finish(rejectPromise, fail(500, 'NPM_INSTALL_FAILED', `npm install 失败（exit ${code ?? -1}）：${stderr.trim().slice(-800)}`))
    })
  })
}

function normalizeBinField(pkgJson: any, packageName: string): Record<string, string> {
  const bin = pkgJson?.bin
  if (typeof bin === 'string' && bin.trim().length > 0) {
    const base = packageName.startsWith('@') ? packageName.split('/')[1] : packageName
    return { [base]: bin.trim() }
  }
  if (bin && typeof bin === 'object' && !Array.isArray(bin)) {
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(bin)) if (typeof value === 'string' && value.trim().length > 0) out[key] = value.trim()
    return out
  }
  return {}
}

function isNodeScriptEntry(entryAbs: string): boolean {
  if (/\.(?:[cm]?js)$/i.test(entryAbs)) return true
  if (/\.(?:exe|com|cmd|bat|ps1)$/i.test(entryAbs)) return false
  const headBuf = readFileHeadSync(entryAbs, 512)
  const head = headBuf.toString('utf8')
  if (/^#!.*\bnode\b/.test(head)) return true
  // Extension-less launchers such as `bin/grok` or `bin/droid` are plain
  // JavaScript files; native executables (ELF/MZ/Mach-O) contain NUL bytes.
  if (headBuf.includes(0)) return false
  return /\b(?:require\s*\(|import\s+[\w{*'"]|module\.exports\b|export\s+(?:default|const|function|class)\b)/.test(head)
}

function findFirstExistingFile(candidates: string[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && isRegularFile(candidate)) return candidate
  }
  return undefined
}

function assertRealInside(baseDir: string, filePath: string, label: string): string {
  let realBase: string
  let realFile: string
  try { realBase = realpathSync(baseDir) } catch { realBase = resolve(baseDir) }
  try { realFile = realpathSync(filePath) } catch { throw fail(500, 'VERIFY_EXECUTABLE_FAILED', `${label} 不存在：${filePath}`) }
  if (!isPathInside(realBase, realFile)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `${label} 解析到托管目录之外：${filePath}`)
  return realFile
}

export function inspectNpmInstall(stageDir: string, spec: any, catalog: any): any {
  const packageName = catalog.npm.packageName
  const pkgDir = join(stageDir, 'node_modules', ...packageName.split('/'))
  if (!isPathInsideOrSame(stageDir, pkgDir) || !isPathInside(stageDir, pkgDir)) throw fail(400, 'UNSAFE_ARCHIVE_ENTRY', `npm 包目录逃逸：${packageName}`)
  const pkgJsonPath = join(pkgDir, 'package.json')
  let pkgJson: any
  try { pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) } catch { throw fail(500, 'NPM_VERIFY_FAILED', `npm install 已完成但无法读取 ${packageName} 的 package.json。`) }
  const actualVersion = typeof pkgJson?.version === 'string' ? pkgJson.version.trim() : ''
  if (actualVersion.length === 0) throw fail(500, 'NPM_VERIFY_FAILED', `${packageName} 的 package.json 缺少 version。`)
  const binField = normalizeBinField(pkgJson, packageName)
  const binName = spec.binNames.find((name: string) => typeof binField[name] === 'string' && binField[name].length > 0)
    ?? Object.keys(binField)[0]
  if (binName === undefined || typeof binField[binName] !== 'string') throw fail(500, 'NPM_VERIFY_FAILED', `${packageName} 没有可用的 bin 入口。`)
  const entryPath = resolveWithin(pkgDir, binField[binName])
  if (!isRegularFile(entryPath)) throw fail(500, 'NPM_VERIFY_FAILED', `${packageName} 的 bin 入口不存在：${binField[binName]}`)
  const entryReal = assertRealInside(stageDir, entryPath, 'npm bin 入口')
  const dotBin = join(stageDir, 'node_modules', '.bin')
  const nativeCandidates: string[] = []
  if (process.platform === 'win32' || catalog.platformKey.startsWith('windows-')) {
    nativeCandidates.push(join(dotBin, `${binName}.exe`))
    if (spec.id === 'grok-build') nativeCandidates.push(join(stageDir, GROK_INSTALL_HOME_DIR, 'bin', `${binName}.exe`))
    nativeCandidates.push(join(pkgDir, 'bin', `${binName}.exe`))
  }
  const nativePath = findFirstExistingFile(nativeCandidates)
  const isWindowsTarget = catalog.platformKey.startsWith('windows-')
  let launchMode: 'native' | 'node'
  let commandReal: string
  let shimReal = ''
  if (nativePath !== undefined && isWindowsTarget) {
    launchMode = 'native'
    commandReal = assertRealInside(stageDir, nativePath, '原生可执行文件')
  } else if (isNodeScriptEntry(entryReal)) {
    launchMode = 'node'
    commandReal = entryReal
    const shimPath = findFirstExistingFile(isWindowsTarget
      ? [join(dotBin, `${binName}.cmd`), join(dotBin, `${binName}.exe`)]
      : [join(dotBin, binName)])
    if (shimPath !== undefined) shimReal = assertRealInside(stageDir, shimPath, '命令 shim')
  } else {
    launchMode = 'native'
    commandReal = entryReal
  }
  const toRel = (abs: string): string => relative(stageDir, abs).split(sep).join('/')
  return {
    registryId: catalog.registryId,
    distribution: 'npm',
    launchMode,
    command: toRel(commandReal),
    shim: shimReal.length > 0 ? toRel(shimReal) : '',
    binName,
    argsPrefix: [],
    args: [...catalog.npm.args],
    env: { ...catalog.npm.env },
    version: actualVersion,
    adapterRegistryVersion: catalog.lockedVersion,
    npmPackage: packageName,
    integrityMode: 'npm-registry',
    integrityVerified: true,
    sha256: '',
    sha512: '',
  }
}
