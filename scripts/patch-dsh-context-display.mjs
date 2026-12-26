// Local compatibility patch for dsh-context.
//
// dsh-context does not expose a compaction-threshold configuration or call a
// provider policy hook. Its overview computes a hard-coded native 80% reserve
// from the session's contextWindow/maxOutputTokens. This patch makes the
// client ask Provider Hub's browser-side read-only estimator for the active
// policy before using that 80% fallback. The estimator returns null when an
// external Agent uses its own vendor default; the patch then hides the DSH
// trigger instead of drawing a false 80% line.
//
// Tested against the published bundle shapes of 0.97.0 (installed profile) and
// 0.100.1 (npm latest when checked). A dsh-context upgrade can replace the
// bundle; run `status` after upgrades and `apply` again when it reports original.
//
// Usage:
//   node scripts/patch-dsh-context-display.mjs status [target]
//   node scripts/patch-dsh-context-display.mjs apply [target]
//   node scripts/patch-dsh-context-display.mjs restore [target]
import fs from 'node:fs'
import { dirname, join } from 'node:path'

const DEFAULT_TARGET = 'C:/Users/Administrator/.dsh/profiles/desktop/node_modules/dsh-context/lib/client.js'
const target = process.argv[3] ?? DEFAULT_TARGET
const mode = process.argv[2] ?? 'status'
const HOOK = 'globalThis[Symbol.for("dsh-provider-hub.compaction.display")]'
const ESTIMATE = (request) => `let b=${HOOK},h=b!=null&&typeof b.estimate==="function"?b.estimate({${request}}):void 0;if(h===null||h!==void 0&&h.showTrigger===false)return;if(h!==void 0)return h;`

const profiles = {
  '0.97.0': {
    original: [
      {
        from: 'function De(e,t){if(e===void 0||!Number.isFinite(e)||e<=0)return;let n=Math.min(t!==void 0&&Number.isFinite(t)&&t>0?t:0,e),r=e-n-Ee;if(!(r<=0))return{threshold:Math.min(Math.floor(e*.8),r),headroom:Ee,output:n}}',
        to: `function De(e,t,n){if(e===void 0||!Number.isFinite(e)||e<=0)return;${ESTIMATE('contextWindow:e,maxOutputTokens:t,provider:n==null?void 0:n.provider,model:n==null?void 0:n.model')}let o=Math.min(t!==void 0&&Number.isFinite(t)&&t>0?t:0,e),r=e-o-Ee;if(!(r<=0))return{threshold:Math.min(Math.floor(e*.8),r),headroom:Ee,output:o}}`,
      },
      {
        from: 'g=De(f,e.maxOutputTokens);return',
        to: 'g=De(f,e.maxOutputTokens,e);return',
      },
      {
        from: 'D=C.threshold<e}',
        to: 'D=C.explicit===true||C.threshold<e}',
      },
    ],
  },
  '0.100.1': {
    original: [
      {
        from: 'function Gi(e,t){if(e===void 0||!Number.isFinite(e)||e<=0)return;let a=Math.min(t!==void 0&&Number.isFinite(t)&&t>0?t:0,e),s=e-a-65536;if(s<=0)return;return{threshold:Math.min(Math.floor(e*.8),s),headroom:65536,output:a}}',
        to: `function Gi(e,t,n){if(e===void 0||!Number.isFinite(e)||e<=0)return;${ESTIMATE('contextWindow:e,maxOutputTokens:t,provider:n==null?void 0:n.provider,model:n==null?void 0:n.model')}let o=Math.min(t!==void 0&&Number.isFinite(t)&&t>0?t:0,e),s=e-o-65536;if(s<=0)return;return{threshold:Math.min(Math.floor(e*.8),s),headroom:65536,output:o}}`,
      },
      {
        from: 'z=Gi(p,e.maxOutputTokens);return',
        to: 'z=Gi(p,e.maxOutputTokens,e);return',
      },
      {
        from: 'M=L.threshold<x}',
        to: 'M=L.explicit===true||L.threshold<x}',
      },
    ],
  },
}

function readVersion() {
  return JSON.parse(fs.readFileSync(join(dirname(dirname(target)), 'package.json'), 'utf8')).version
}

const count = (source, text) => source.split(text).length - 1
const version = readVersion()
const profile = profiles[version]
const backup = `${target}.provider-hub-orig-${version}`
const source = fs.readFileSync(target, 'utf8')
if (profile === undefined) {
  console.log(JSON.stringify({ target, version, backupExists: fs.existsSync(backup), state: 'unsupported', supported: Object.keys(profiles) }, null, 2))
  process.exitCode = 1
} else {
  const applied = profile.original.map(({ to }) => count(source, to))
  const originalCounts = profile.original.map(({ from }) => count(source, from))
  const patched = applied.every((n) => n === 1) && originalCounts.every((n) => n === 0)
  const pristine = originalCounts.every((n) => n === 1) && applied.every((n) => n === 0)
  const state = patched ? 'patched' : pristine ? 'original' : 'unexpected'
  if (mode === 'status') {
    console.log(JSON.stringify({ target, version, backupExists: fs.existsSync(backup), applied, originalCounts, state }, null, 2))
  } else if (mode === 'apply') {
    if (patched) console.log('already patched')
    else {
      if (!pristine) throw new Error(`expected pristine dsh-context ${version} bundle; got applied=${applied.join(',')} original=${originalCounts.join(',')}`)
      let next = source
      for (const { from, to } of profile.original) {
        if (count(next, from) !== 1) throw new Error(`expected one original occurrence: ${from.slice(0, 72)}`)
        next = next.replace(from, to)
      }
      if (!fs.existsSync(backup)) fs.writeFileSync(backup, source, 'utf8')
      fs.writeFileSync(target, next, 'utf8')
      console.log(`patched dsh-context ${version} client`)
    }
  } else if (mode === 'restore') {
    if (!fs.existsSync(backup)) throw new Error(`backup missing: ${backup}`)
    const saved = fs.readFileSync(backup, 'utf8')
    if (!profile.original.every(({ from }) => count(saved, from) === 1)) throw new Error(`backup is not the expected unpatched dsh-context ${version} client`)
    fs.writeFileSync(target, saved, 'utf8')
    console.log(`restored original dsh-context ${version} client`)
  } else throw new Error(`unknown mode: ${mode}`)
}
