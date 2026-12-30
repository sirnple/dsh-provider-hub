/** Local test double for official agy; never used by production configuration. */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import readline from 'node:readline'

const args = process.argv.slice(2)
const gemini = process.env.ANTIGRAVITY_GEMINI_DIR
const isolated = Boolean(gemini && process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === '1')
if (args[0] === 'login' && args[1] === '--status') {
  if (isolated && existsSync(join(dirname(gemini), '.app'))) { console.log('Signed in as isolated@example.test'); process.exit(0) }
  console.log('Not signed in'); process.exit(1)
}
if (args[0] === 'login' && args[1] === '--no-browser') {
  if (!isolated) { console.error('missing isolated file token environment'); process.exit(2) }
  console.log('Open https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture and paste code:')
  readline.createInterface({ input: process.stdin }).once('line', (code) => {
    if (code.trim() !== 'fixture-code') { console.error('invalid authorization code'); process.exit(3) }
    process.exit(0)
  })
} else if (args.includes('--print')) {
  if (args.includes('--gemini-dir') || args.includes('--app-data-dir')) { console.error('flags provided but not defined'); process.exit(2) }
  console.log(JSON.stringify({ status: 'SUCCESS', response: isolated ? 'ISOLATED_AGY_ACCOUNT_OK' : 'SYSTEM_AGY_ACCOUNT_OK', num_turns: 1 }))
} else { console.error('unsupported fixture command'); process.exit(4) }
