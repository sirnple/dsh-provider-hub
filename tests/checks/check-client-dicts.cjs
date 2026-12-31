// Client dictionary audit over the TypeScript sources in src/client/.
//
// - Both locale files must define the same keys and no key twice.
// - Every key passed to `t('...')` (single or double quotes) anywhere in
//   src/client/**/*.{ts,tsx} must exist in both dictionaries.
// - Every dictionary key must be reachable from source: either as a `t('key')`
//   argument or as a quoted string literal (a lookup-table value, for example
//   GAUGE_LABEL_KEYS) in a non-locale source file. Otherwise it is dead copy.
// - The built dist/client.js must exist and carry every current key, so the
//   check never validates a stale bundle.
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const ts = require('typescript')

const REPO_ROOT = path.resolve(__dirname, '../..')
const CLIENT_ROOT = path.join(REPO_ROOT, 'src', 'client')
const LOCALES = ['en.ts', 'zh.ts'].map((name) => path.join(CLIENT_ROOT, 'locales', name))
const BUILT_CLIENT = path.join(REPO_ROOT, 'dist', 'client.js')

function collectSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'locales') continue
      collectSourceFiles(full, out)
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(full)
    }
  }
  return out
}

function dictKeys(file) {
  const text = fs.readFileSync(file, 'utf8')
  return [...text.matchAll(/^\t([A-Za-z0-9_]+):/gm)].map((match) => match[1])
}

const en = dictKeys(LOCALES[0])
const zh = dictKeys(LOCALES[1])
const enSet = new Set(en)
const zhSet = new Set(zh)

const files = collectSourceFiles(CLIENT_ROOT).sort()
const tCallKeys = new Set()
const stringLiterals = new Set()

/** Collect fixed string branches of a `t(...)` argument (literals, ternaries). */
function collectKeyBranches(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    tCallKeys.add(node.text)
  } else if (ts.isConditionalExpression(node)) {
    collectKeyBranches(node.whenTrue)
    collectKeyBranches(node.whenFalse)
  } else if (ts.isParenthesizedExpression(node)) {
    collectKeyBranches(node.expression)
  }
}

for (const file of files) {
  const text = fs.readFileSync(file, 'utf8')
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      stringLiterals.add(node.text)
    } else if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 't'
      && node.arguments.length > 0
    ) {
      collectKeyBranches(node.arguments[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
}

const missingInEn = [...tCallKeys].filter((key) => !enSet.has(key)).sort()
const missingInZh = [...tCallKeys].filter((key) => !zhSet.has(key)).sort()
const unusedEn = en.filter((key) => !tCallKeys.has(key) && !stringLiterals.has(key)).sort()
const unusedZh = zh.filter((key) => !tCallKeys.has(key) && !stringLiterals.has(key)).sort()
const unused = [...new Set([...unusedEn, ...unusedZh])].sort()
const enOnly = en.filter((key) => !zhSet.has(key)).sort()
const zhOnly = zh.filter((key) => !enSet.has(key)).sort()
const duplicateEn = [...new Set(en.filter((key, index) => en.indexOf(key) !== index))].sort()
const duplicateZh = [...new Set(zh.filter((key, index) => zh.indexOf(key) !== index))].sort()

const builtExists = fs.existsSync(BUILT_CLIENT)
const built = builtExists ? fs.readFileSync(BUILT_CLIENT, 'utf8') : ''

/**
 * Load dist/client.js the way the browser host does, run the plugin's apply()
 * against a minimal mock context, and return the dictionaries it registers
 * with ctx.locale.register. Scanning bundle text for `'key'` proves nothing:
 * every t('key') call site contains the same literal.
 */
async function loadBundledDictionaries() {
  let definition
  const previousWindow = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(value) { definition = value } } }
  try {
    await import(pathToFileURL(BUILT_CLIENT).href + `?t=${Date.now()}`)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  if (definition === undefined || typeof definition.factory !== 'function') {
    throw new Error('dist/client.js did not register a module through window.__ModuleLoader__.load')
  }
  const primitives = new Proxy({}, { get: () => () => null })
  const plugin = definition.factory((name) => {
    if (name === 'react') return require('react')
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    if (name === 'react-dom') return require('react-dom')
    throw new Error(`unexpected module required by dist/client.js: ${name}`)
  })
  if (typeof plugin?.apply !== 'function') throw new Error('dist/client.js module exports no apply()')
  const registered = {}
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
    on() { return () => {} },
    inject(deps, callback) { const value = callback(this); return () => { if (typeof value === 'function') value() } },
    get() { return undefined },
    logger: { info() {}, warn() {}, error() {} },
    slots: {
      inject(slot, callback) { const dispose = callback(); return () => { if (typeof dispose === 'function') dispose() } },
      register() { return () => {} },
    },
    locale: {
      register(ns, dictionaries) { registered[ns] = dictionaries },
      bind() { return (key) => key },
    },
    remote: {
      $on: () => () => {},
      settings: {
        describe: async () => ({ ok: false, error: { message: 'dictionary check does not read settings' } }),
        mutate: async () => ({ ok: false, error: { message: 'dictionary check does not write settings' } }),
      },
      credentials: {
        describe: async () => ({ ok: true, value: {} }),
        set: async () => ({ ok: false, error: { message: 'dictionary check does not write credentials' } }),
        unset: async () => ({ ok: false, error: { message: 'dictionary check does not write credentials' } }),
      },
      llm: {
        listConfigurableProviders: async () => ({ ok: false, error: { message: 'dictionary check does not list providers' } }),
        discoverModels: async () => ({ ok: false, error: { message: 'dictionary check does not probe models' } }),
      },
      models: {
        catalog: async () => ({ ok: false, error: { message: 'dictionary check does not read the catalog' } }),
      },
    },
  }
  plugin.apply(ctx)
  return { registered, dictionaries: registered['provider-accounts'] }
}

const objectKeys = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort() : [])
const missingKeys = (sourceKeys, dictionary) => sourceKeys.filter((key) => dictionary === null || typeof dictionary !== 'object' || !Object.hasOwn(dictionary, key))
const emptyKeys = (sourceKeys, dictionary) => sourceKeys.filter((key) => dictionary !== null && typeof dictionary === 'object' && Object.hasOwn(dictionary, key) && (typeof dictionary[key] !== 'string' || dictionary[key].length === 0))
const extraKeys = (sourceKeys, dictionary) => {
  const known = new Set(sourceKeys)
  return objectKeys(dictionary).filter((key) => !known.has(key))
}

async function main() {
  let bundled
  let bundleError = ''
  if (builtExists) {
    try {
      bundled = await loadBundledDictionaries()
    } catch (error) {
      bundleError = error?.stack ?? String(error)
    }
  }
  const bundledEn = bundled?.dictionaries?.en
  const bundledZh = bundled?.dictionaries?.zh
  const bundledEnKeys = objectKeys(bundledEn)
  const bundledZhKeys = objectKeys(bundledZh)
  const missingFromBuiltEn = missingKeys(en, bundledEn)
  const missingFromBuiltZh = missingKeys(zh, bundledZh)
  const emptyInBuiltEn = emptyKeys(en, bundledEn)
  const emptyInBuiltZh = emptyKeys(zh, bundledZh)
  const extraInBuiltEn = extraKeys(en, bundledEn)
  const extraInBuiltZh = extraKeys(zh, bundledZh)
  const enKeySetMismatch = JSON.stringify(bundledEnKeys) !== JSON.stringify([...new Set(en)].sort())
  const zhKeySetMismatch = JSON.stringify(bundledZhKeys) !== JSON.stringify([...new Set(zh)].sort())

  console.log('source files scanned:', files.length)
  console.log('en keys:', en.length, 'zh keys:', zh.length, 't() keys:', tCallKeys.size, 'string literals:', stringLiterals.size)
  console.log('built bundle:', builtExists ? `${BUILT_CLIENT} (${built.length} chars)` : 'MISSING')
  console.log('bundled locale registration:', bundled === undefined ? 'not loaded' : JSON.stringify(Object.keys(bundled.registered)))
  console.log('bundled en keys:', bundledEnKeys.length, 'bundled zh keys:', bundledZhKeys.length)
  console.log('missing in en:', missingInEn)
  console.log('missing in zh:', missingInZh)
  console.log('unused en keys:', unusedEn)
  console.log('unused zh keys:', unusedZh)
  console.log('en-only:', enOnly)
  console.log('zh-only:', zhOnly)
  console.log('duplicate en:', duplicateEn)
  console.log('duplicate zh:', duplicateZh)
  console.log('keys missing from bundled en:', missingFromBuiltEn)
  console.log('keys missing from bundled zh:', missingFromBuiltZh)
  console.log('empty or non-string values in bundled en:', emptyInBuiltEn)
  console.log('empty or non-string values in bundled zh:', emptyInBuiltZh)
  console.log('extra keys in bundled en:', extraInBuiltEn)
  console.log('extra keys in bundled zh:', extraInBuiltZh)
  if (bundleError) console.error('built bundle locale load failed:', bundleError)

  if (
    !builtExists
    || bundleError
    || bundled?.dictionaries === undefined
    || missingInEn.length > 0
    || missingInZh.length > 0
    || unused.length > 0
    || enOnly.length > 0
    || zhOnly.length > 0
    || duplicateEn.length > 0
    || duplicateZh.length > 0
    || missingFromBuiltEn.length > 0
    || missingFromBuiltZh.length > 0
    || emptyInBuiltEn.length > 0
    || emptyInBuiltZh.length > 0
    || extraInBuiltEn.length > 0
    || extraInBuiltZh.length > 0
    || enKeySetMismatch
    || zhKeySetMismatch
  ) {
    console.error('client dictionary check failed')
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
