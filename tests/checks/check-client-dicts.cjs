const fs = require('node:fs')
const path = require('node:path')
const source = fs.readFileSync(path.resolve(__dirname, '../../plugin/client.js'), 'utf8')

function dictKeys(name) {
  const start = source.indexOf(`const ${name} = {`)
  if (start < 0) throw new Error(`no dict ${name}`)
  const end = source.indexOf('\n\t\t}', start)
  const block = source.slice(start, end)
  return [...block.matchAll(/\n\t\t\t([A-Za-z0-9_]+):/g)].map((match) => match[1])
}

const en = dictKeys('en')
const zh = dictKeys('zh')
const used = [...source.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map((match) => match[1])
const usedInCopy = [...source.matchAll(/copy\(t\('([A-Za-z0-9_]+)'/g)].map((match) => match[1])
const usedKeys = new Set([...used, ...usedInCopy])
const enSet = new Set(en)
const zhSet = new Set(zh)

const missingInEn = [...usedKeys].filter((key) => !enSet.has(key)).sort()
const missingInZh = [...usedKeys].filter((key) => !zhSet.has(key)).sort()
const unused = en.filter((key) => !usedKeys.has(key)).sort()
const enOnly = en.filter((key) => !zhSet.has(key))
const zhOnly = zh.filter((key) => !enSet.has(key))
const dupEn = en.filter((key, index) => en.indexOf(key) !== index)
const duplicateEn = [...new Set(dupEn)].sort()
const dupZh = zh.filter((key, index) => zh.indexOf(key) !== index)
const duplicateZh = [...new Set(dupZh)].sort()

console.log('en keys:', en.length, 'zh keys:', zh.length)
console.log('used keys:', usedKeys.size)
console.log('missing in en:', missingInEn)
console.log('missing in zh:', missingInZh)
console.log('unused en keys:', unused)
console.log('en-only:', enOnly)
console.log('zh-only:', zhOnly)
console.log('duplicate en:', duplicateEn)
console.log('duplicate zh:', duplicateZh)

if (
  missingInEn.length > 0
  || missingInZh.length > 0
  || enOnly.length > 0
  || zhOnly.length > 0
  || duplicateEn.length > 0
  || duplicateZh.length > 0
) {
  console.error('client dictionary check failed')
  process.exitCode = 1
}
