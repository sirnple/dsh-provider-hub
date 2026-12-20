// Local compatibility patch for dsh-context 0.97.0 (npm "latest" checked 2026-12-20).
// dsh-context's overview assumes the native 80% threshold. Provider-hub publishes
// its active policy through Symbol.for('dsh-provider-hub.compaction.display');
// these three substitutions let the overview consume that read-only estimate.
//
// Usage:
//   node scripts/patch-dsh-context-display.mjs status
//   node scripts/patch-dsh-context-display.mjs apply
//   node scripts/patch-dsh-context-display.mjs restore
import fs from 'node:fs'

const DEFAULT_TARGET = 'C:/Users/Administrator/.dsh/profiles/desktop/node_modules/dsh-context/lib/client.js'
const target = process.argv[3] ?? DEFAULT_TARGET
const backup = `${target}.provider-hub-orig-0.97.0`
const mode = process.argv[2] ?? 'status'
const original = [
  {
    from: 'function De(e,t){if(e===void 0||!Number.isFinite(e)||e<=0)return;let n=Math.min(t!==void 0&&Number.isFinite(t)&&t>0?t:0,e),r=e-n-Ee;if(!(r<=0))return{threshold:Math.min(Math.floor(e*.8),r),headroom:Ee,output:n}}',
    to: 'function De(e,t,n){if(e===void 0||!Number.isFinite(e)||e<=0)return;let b=globalThis[Symbol.for("dsh-provider-hub.compaction.display")],h=b!=null&&typeof b.estimate==="function"?b.estimate({contextWindow:e,maxOutputTokens:t,provider:n==null?void 0:n.provider,model:n==null?void 0:n.model}):void 0;if(h!==void 0)return h;let o=Math.min(t!==void 0&&Number.isFinite(t)&&t>0?t:0,e),r=e-o-Ee;if(!(r<=0))return{threshold:Math.min(Math.floor(e*.8),r),headroom:Ee,output:o}}',
  },
  { from: 'g=De(f,e.maxOutputTokens);return', to: 'g=De(f,e.maxOutputTokens,e);return' },
  { from: 'D=C.threshold<e}', to: 'D=C.explicit===true||C.threshold<e}' },
]
const count = (source, text) => source.split(text).length - 1
const source = fs.readFileSync(target, 'utf8')
const applied = original.map(({ to }) => count(source, to))
if (mode === 'status') {
  console.log(JSON.stringify({ target, backupExists: fs.existsSync(backup), applied, state: applied.every((n) => n === 1) ? 'patched' : applied.every((n) => n === 0) ? 'original' : 'unexpected' }, null, 2))
} else if (mode === 'apply') {
  if (applied.every((n) => n === 1)) console.log('already patched')
  else {
    if (applied.some((n) => n !== 0)) throw new Error(`unexpected partial patch ${applied.join(',')}`)
    let next = source
    for (const { from, to } of original) {
      if (count(next, from) !== 1) throw new Error(`expected one original occurrence: ${from.slice(0, 48)}`)
      next = next.replace(from, to)
    }
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, source, 'utf8')
    fs.writeFileSync(target, next, 'utf8')
    console.log('patched dsh-context client')
  }
} else if (mode === 'restore') {
  if (!fs.existsSync(backup)) throw new Error(`backup missing: ${backup}`)
  const saved = fs.readFileSync(backup, 'utf8')
  if (!original.every(({ from }) => count(saved, from) === 1)) throw new Error('backup is not the expected unpatched 0.97.0 client')
  fs.writeFileSync(target, saved, 'utf8')
  console.log('restored original dsh-context client')
} else throw new Error(`unknown mode: ${mode}`)
