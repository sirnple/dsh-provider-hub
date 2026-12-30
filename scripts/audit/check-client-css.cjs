// Audit-only report (non-gating): prints `pa-*` CSS class usage for the
// TypeScript client sources (src/client/styles/index.ts + everything else) and
// always exits 0. Run manually with `node scripts/audit/check-client-css.cjs`.
// It is intentionally outside tests/checks so the test runner does not count it
// as a passing gate while historical undefined/unused classes remain in Phase 5.
const fs = require('node:fs')
const path = require('node:path')

const CLIENT_ROOT = path.resolve(__dirname, '../../src/client')
const STYLES_DIR = path.join(CLIENT_ROOT, 'styles')

function collect(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collect(full))
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

const css = fs.readFileSync(path.join(STYLES_DIR, 'index.ts'), 'utf8')
const defined = new Set([...css.matchAll(/\.(pa-[a-zA-Z0-9_-]+)/g)].map((match) => match[1]))

const used = new Set()
const sources = []
for (const file of collect(CLIENT_ROOT)) {
  if (file.startsWith(STYLES_DIR)) continue
  const text = fs.readFileSync(file, 'utf8')
  sources.push(text)
  for (const literal of text.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)) {
    const content = literal[1] ?? literal[2] ?? ''
    for (const token of content.split(/\s+/)) {
      if (/^pa-[A-Za-z0-9_-]+$/.test(token)) used.add(token)
    }
  }
}
const allSource = sources.join('\n')

const undefinedUsed = [...used].filter((name) => !defined.has(name)).sort()
const unusedDefined = [...defined].filter((name) => !used.has(name)).sort()
console.log('defined:', defined.size, 'used:', used.size)
console.log('used but not defined:', undefinedUsed)
console.log('defined but never used:', unusedDefined)

// untranslated prose check: JSX-ish text children after h(...) props.
const suspects = []
for (const match of allSource.matchAll(/h\('(?:p|span|h2|button|label|option)'\s*,\s*\{[^}]*\}\s*,\s*'([^']{2,})'/g)) {
  suspects.push(match[1])
}
console.log('literal text children:', suspects)
