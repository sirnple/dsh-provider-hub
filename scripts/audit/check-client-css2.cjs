// Audit-only report (non-gating): prints color/token usage for plugin/client.js
// and always exits 0. Run manually with `node scripts/audit/check-client-css2.cjs`.
// It is intentionally outside tests/checks so the test runner does not count it
// as a passing gate.
const fs = require('node:fs')
const path = require('node:path')
const source = fs.readFileSync(path.resolve(__dirname, '../../plugin/client.js'), 'utf8')
const start = source.indexOf('const CSS = `')
const end = source.indexOf('`', start + 14)
const css = source.slice(start, end)
const hex = [...css.matchAll(/#[0-9a-fA-F]{3,8}/g)].map((match) => match[0])
const functional = [...css.matchAll(/\b(?:rgba?|hsla?)\(/g)].map((match) => match[0])
const named = [...css.matchAll(/:\s*(red|green|blue|black|white|gray|grey|orange)\b/g)].map((match) => match[0])
const tokens = new Set([...css.matchAll(/var\((--dsw-[a-z0-9-]+)/g)].map((match) => match[1]))
const unknownTokens = [...tokens].filter((token) => !/^--dsw-(alias|elevation|focus|font|radius|mask|specific|static|shadow)/.test(token))
console.log('hex colors:', hex)
console.log('functional colors:', functional)
console.log('named colors:', named)
console.log('token count:', tokens.size)
console.log('odd tokens:', unknownTokens)
console.log('selector prefix check:', [...css.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)].map((m) => m[1]).filter((name) => !name.startsWith('pa-')).slice(0, 20))
