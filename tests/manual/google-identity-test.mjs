import assert from 'node:assert/strict'
import { listGoogleUsageAccounts, refreshGoogleSystemIdentity, resolveAgy } from '../../plugin/google-agent.js'

const email = await refreshGoogleSystemIdentity(resolveAgy(''))
assert.match(email, /^[^\s@]+@[^\s@]+$/)
const system = listGoogleUsageAccounts().find(account => account.system === true)
assert.equal(system.label, email)
assert.notEqual(system.label, '系统登录')
console.log('google-identity: system usage label resolved from official CLI status')
