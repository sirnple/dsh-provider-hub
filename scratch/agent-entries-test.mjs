import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../plugin/', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const patch = readFileSync(new URL('cordis.patch.yml', root), 'utf8')
const entry = readFileSync(new URL('agent-entry.js', root), 'utf8')

test('one package exposes separate model and Agent Host components', () => {
  assert.equal(pkg.name, '@sirnple/dsh-provider-hub')
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./agent'], './agent-entry.js')
  assert.ok(pkg.files.includes('index.js'))
  assert.ok(pkg.files.includes('agent-entry.js'))
  assert.match(patch, /id: provider-accounts\s+name: "@sirnple\/dsh-provider-hub"/)
  assert.match(patch, /id: provider-agents\s+name: "@sirnple\/dsh-provider-hub\/agent"\s+disabled: true/)
})

test('Agent entry delegates to the pinned adapter without model registration', () => {
  assert.equal(pkg.dependencies['@zaimokuza/dsh-acp-adapter'], '0.3.0-rc.4.5')
  assert.match(entry, /export \{ apply, Config, inject, name \} from '@zaimokuza\/dsh-acp-adapter'/)
  assert.doesNotMatch(entry, /registerAdapter|ctx\.llm|fetch\(|readFile/)
})
