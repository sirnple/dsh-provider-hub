import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isProxyEntrypoint as agyEntrypoint } from '../../plugin/agy-acp-proxy.js'
import { isProxyEntrypoint as grokEntrypoint } from '../../plugin/grok-acp-proxy.js'

for (const [name, check, fileName] of [
  ['agy', agyEntrypoint, 'agy-acp-proxy.js'],
  ['grok', grokEntrypoint, 'grok-acp-proxy.js'],
]) {
  const real = resolve('plugin', fileName)
  const root = mkdtempSync(join(tmpdir(), `dsh-${name}-proxy-entry-`))
  try {
    const linkedDir = join(root, 'linked-plugin')
    symlinkSync(resolve('plugin'), linkedDir, process.platform === 'win32' ? 'junction' : 'dir')
    const linkedFile = join(linkedDir, fileName)
    assert.equal(check(pathToFileURL(real).href, linkedFile), true, `${name}: linked entrypoint must run`)
    assert.equal(check(pathToFileURL(real).href, real), true, `${name}: direct entrypoint must run`)
    assert.equal(check(pathToFileURL(real).href, join(root, 'missing.js')), false, `${name}: missing entrypoint must not run`)
    assert.equal(check(pathToFileURL(real).href, ''), false, `${name}: empty argv must not run`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

console.log('proxy-entry: realpath canonicalization passes for agy and grok linked entries')
