// Refresh the import-rewritten copy of plugin/index.js used by the scratch harnesses.
import fs from 'node:fs'

const SRC = 'C:/Users/Administrator/repos/dsh-provider-hub/plugin/index.js'
const COPY = 'C:/Users/Administrator/repos/dsh-provider-hub/scratch/index.testable.mjs'
const SCHEMASTERY = 'file:///C:/Users/Administrator/repos/dsh-provider-hub/asar/dsh/node_modules/@deepseek-ai/schemastery/lib/index.mjs'

let source = fs.readFileSync(SRC, 'utf8')
if (!source.includes("from '@deepseek-ai/schemastery'")) throw new Error('schemastery import not found')
source = source.replace("from '@deepseek-ai/schemastery'", `from '${SCHEMASTERY}'`)
source = source.replace("from './grok.js'", "from 'file:///C:/Users/Administrator/repos/dsh-provider-hub/plugin/grok.js'")
if (!source.includes("from './chatgpt.js'")) throw new Error('chatgpt import not found')
source = source.replace("from './chatgpt.js'", "from 'file:///C:/Users/Administrator/repos/dsh-provider-hub/plugin/chatgpt.js'")
if (!source.includes("from './gemini.js'")) throw new Error('gemini import not found')
source = source.replace("from './gemini.js'", "from 'file:///C:/Users/Administrator/repos/dsh-provider-hub/plugin/gemini.js'")
source = source.replace("from './compaction.js'", "from 'file:///C:/Users/Administrator/repos/dsh-provider-hub/plugin/compaction.js'")
fs.writeFileSync(COPY, source)
console.log('rewrote', COPY)
