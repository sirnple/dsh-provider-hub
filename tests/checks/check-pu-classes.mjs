// Usage-page class audit over the TypeScript sources: every `pu-*` class the
// stylesheet defines must be referenced by the render code, and every `pu-*`
// class the render code names must be defined. The provider page's `pa-*`
// classes are reported by scripts/audit/check-client-css.cjs.
//
// Defined classes come from src/client/styles/index.ts. Used classes come from
// every string literal in src/client/**/*.{ts,tsx} outside styles/, parsed with
// the TypeScript compiler so keys inside template interpolations and ternaries
// are seen exactly as the runtime sees them.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const CLIENT_ROOT = fileURLToPath(new URL('../../src/client', import.meta.url))
const STYLES_DIR = join(CLIENT_ROOT, 'styles')

/** @param {string} dir */
function collect(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collect(full, out)
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

const TOKEN = /^pu-[A-Za-z0-9_-]+$/
const stylesDir = STYLES_DIR.replaceAll('\\', '/')
const styleFiles = []
const codeFiles = []
for (const file of collect(CLIENT_ROOT)) {
  if (file.replaceAll('\\', '/').startsWith(stylesDir)) styleFiles.push(file)
  else codeFiles.push(file)
}

const defined = new Set()
for (const file of styleFiles) {
  const css = readFileSync(file, 'utf8')
  for (const match of css.matchAll(/\.(pu-[A-Za-z0-9_-]+)/g)) defined.add(match[1])
}

const used = new Set()
for (const file of codeFiles) {
  const text = readFileSync(file, 'utf8')
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      for (const token of node.text.split(/\s+/)) {
        if (TOKEN.test(token)) used.add(token)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
}

const missingDefinitions = [...used].filter((name) => !defined.has(name)).sort()
const unusedDefinitions = [...defined].filter((name) => !used.has(name)).sort()

console.log('pu- defined:', defined.size, 'pu- used:', used.size)
console.log('style files:', styleFiles.length, 'code files scanned:', codeFiles.length)
console.log('used but not defined:', missingDefinitions)
console.log('defined but never used:', unusedDefinitions)
if (missingDefinitions.length > 0 || unusedDefinitions.length > 0) process.exitCode = 1
