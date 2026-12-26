import assert from 'node:assert/strict'
import { join } from 'node:path'
import { defaultStore, mutateAccounts, buildUpstreamConfig, listAccounts, applyAccountStore, loadStore, readAuthIdentity, saveStore } from '../plugin/agent-accounts.js'
import { apply as applyGrokAgent } from '../plugin/grok-agent.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
const settings={command:'C:\\Users\\Administrator\\.grok\\bin\\grok.exe'}
let s=defaultStore(); assert.equal(s.accounts.length,0)
let empty=buildUpstreamConfig({agents:{other:{name:'Other'},grok:{name:'old'}},handoffHistoryTool:false},settings,s)
assert.equal('grok' in empty.agents,false); assert.ok(empty.agents.other); assert.equal(empty.handoffHistoryTool,true)
s=mutateAccounts(s,{action:'add',label:'工作号',id:'work',home:'C:\\groak-work'})
assert.equal(s.accounts.length,1); assert.equal(s.accounts[0].id,'grok-work'); assert.equal(s.accounts[0].active,true)
s=mutateAccounts(s,{action:'add',label:'个人号',id:'home',home:'C:\\groak-home'})
assert.equal(s.accounts.length,2); assert.equal(s.accounts[1].active,false)
assert.equal(listAccounts(s)[0].route,'acp-grok'); assert.equal(listAccounts(s)[1].route,'acp-grok-home')
assert.throws(()=>mutateAccounts(s,{action:'add',label:'dup',id:'grok-work',home:'C:\\x'}),/已存在/)
assert.throws(()=>mutateAccounts(s,{action:'add',label:'rel',home:'relative'}),/绝对路径/)
let c=buildUpstreamConfig({agents:{other:{name:'Other'},grok:{name:'old'}},handoffHistoryTool:false},settings,s)
assert.ok(c.agents.other); assert.ok(c.agents.grok); assert.equal('grok-work' in c.agents,false); assert.ok(c.agents['grok-home'])
assert.equal(c.agents.grok.env.GROK_HOME,'C:\\groak-work'); assert.equal(c.agents['grok-home'].env.GROK_HOME,'C:\\groak-home')
assert.equal(c.agents.grok.runtime,'grok')
assert.ok(c.agents.grok.args.includes('--allow'))
assert.equal(c.agents.grok.args[c.agents.grok.args.indexOf('--allow')+1],'MCPTool(dshteam_*__*)')
assert.ok(c.agents.grok.args.includes('--no-leader'))
assert.equal(c.agents.grok.args.includes('--always-approve'),false)
assert.equal('DSH_GROK_AGENT_ROUTE' in c.agents['grok-home'].env,false); assert.equal('DSH_GROK_AGENT_MODEL' in c.agents['grok-home'].env,false); assert.equal(c.agents['grok-home'].env.GROK_SUBAGENTS,'0')
s=mutateAccounts(s,{action:'activate',id:'grok-home'}); let a=buildUpstreamConfig(c,settings,s)
assert.equal(a.agents.grok.name,'Grok Build · 个人号（当前）'); assert.equal(a.agents.grok.env.GROK_HOME,'C:\\groak-home')
assert.equal(a.agents['grok-work'].env.GROK_HOME,'C:\\groak-work'); assert.equal('grok-home' in a.agents,false)
s=mutateAccounts(s,{action:'remove',id:'grok-home'}); assert.equal(s.accounts.length,1); assert.equal(s.accounts[0].id,'grok-work'); assert.equal(s.accounts[0].active,true)
s=mutateAccounts(s,{action:'remove',id:'grok-work'}); assert.equal(s.accounts.length,0)
assert.equal('grok' in buildUpstreamConfig(a,settings,s).agents,false)
const originalHome=process.env.DSH_HOME
process.env.DSH_HOME=mkdtempSync(join(tmpdir(),'dsh-agent-accounts-'))
let row={options:{id:'include:dsh-acp-adapter',config:{agents:{other:{name:'Other'},grok:{name:'old'}}}}}
const ctx={get(name){if(name==='configEditor')return{entries:()=>[row],edit(entry,fn){row.options.config=fn(entry.options.config)}}}}
const one=mutateAccounts(defaultStore(),{action:'add',label:'工作号',id:'work',home:'C:\\groak-work'})
await applyAccountStore(ctx,settings,one)
assert.equal(loadStore().accounts.length,1); assert.equal(loadStore().accounts[0].active,true)
assert.equal(row.options.config.agents.grok.env.GROK_HOME,'C:\\groak-work'); assert.equal('grok-work' in row.options.config.agents,false)
assert.ok(JSON.parse(readFileSync(join(process.env.DSH_HOME,'provider-agent-accounts.json'),'utf8')).accounts[0].active===true)
await applyAccountStore(ctx,settings,defaultStore()); assert.equal(loadStore().accounts.length,0); assert.equal('grok' in row.options.config.agents,false); assert.ok(row.options.config.agents.other)
const fakeHome=join(process.env.DSH_HOME,'fake-auth-home'); mkdirSync(fakeHome); writeFileSync(join(fakeHome,'auth.json'),JSON.stringify({cookie:{key:'DO_NOT_EXPOSE_SECRET',refresh_token:'DO_NOT_EXPOSE_REFRESH',email:'person@example.com',first_name:'Ada',last_name:'Lovelace'}}))
const identity=readAuthIdentity(fakeHome); assert.equal(identity.name,'person@example.com'); assert.equal(identity.email,'person@example.com'); assert.equal(JSON.stringify(identity).includes('DO_NOT_EXPOSE'),false)
saveStore({version:1,accounts:[{id:'grok-work',label:'Grok 账号 1',home:fakeHome,active:true,autoLabel:true}]})
assert.equal(loadStore().accounts[0].label,'person@example.com')
assert.throws(()=>mutateAccounts(loadStore(),{action:'rename',id:'grok-work',label:'   '}),/不能为空/)
let renamed=mutateAccounts(loadStore(),{action:'rename',id:'grok-work',label:'我的工作号'}); assert.equal(renamed.accounts[0].label,'我的工作号'); assert.equal(renamed.accounts[0].autoLabel,false)
saveStore(renamed); assert.equal(loadStore().accounts[0].label,'我的工作号')
// A plugin reload/restart re-projects saved native Grok accounts through the
// Host configEditor, upgrading old --always-approve profiles automatically.
process.env.DSH_HOME=mkdtempSync(join(tmpdir(),'dsh-agent-startup-'))
const savedHome=join(process.env.DSH_HOME,'grok-saved'); mkdirSync(savedHome)
saveStore({version:1,accounts:[{id:'grok-saved',label:'Saved',home:savedHome,active:true}]})
let startupRow={options:{id:'include:dsh-acp-adapter',config:{agents:{other:{name:'Other'}}}}}
let startupEdits=0
const startupEditor={entries:()=>[startupRow],edit:async(entry,fn)=>{startupRow.options.config=fn(entry.options.config);startupEdits+=1}}
const startupChild={get(name){return name==='configEditor'?startupEditor:undefined},configEditor:startupEditor,effect(fn){const dispose=fn();return ()=>dispose?.()}}
applyGrokAgent({subagents:{registerProvider(){return ()=>{}}},logger:{info(){},warn(message){throw new Error(String(message))}},inject(_deps,callback){callback(startupChild)}},{command:'C:\\test\\grok.exe'})
await new Promise(resolve=>setTimeout(resolve,900))
const projected=startupRow.options.config.agents.grok
assert.equal(startupEdits,1); assert.equal(projected.runtime,'grok')
assert.equal(projected.args[projected.args.indexOf('--allow')+1],'MCPTool(dshteam_*__*)')
assert.equal(projected.args.includes('--always-approve'),false)
if(originalHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=originalHome
console.log('agent-accounts: no implicit default; empty/add/activate/remove/persistence passed')
