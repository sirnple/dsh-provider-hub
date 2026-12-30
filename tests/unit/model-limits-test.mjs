import assert from 'node:assert/strict'
import { modelLimitsFromInfo } from '../../plugin/index.js'

const limits = (info) => modelLimitsFromInfo('chatgpt', 'gpt-6.2-astra', info)
assert.deepEqual(limits({ context: { contextWindow: 400_000 }, defaultMaxTokens: 128_000 }), {
  provider: 'chatgpt', model: 'gpt-6.2-astra', contextWindow: 400_000, reservedOutputTokens: 128_000, inputCapacityTokens: 272_000,
})
assert.deepEqual(limits({ context: { contextWindow: 400_000 } }), {
  provider: 'chatgpt', model: 'gpt-6.2-astra', contextWindow: 400_000, reservedOutputTokens: 0, inputCapacityTokens: 400_000,
})
for (const defaultMaxTokens of [undefined, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '128000']) {
  assert.equal(limits({ context: { contextWindow: 400_000 }, defaultMaxTokens }).reservedOutputTokens, 0, String(defaultMaxTokens))
}
assert.deepEqual(limits({ context: { contextWindow: 400_000 }, defaultMaxTokens: 500_000 }), {
  provider: 'chatgpt', model: 'gpt-6.2-astra', contextWindow: 400_000, reservedOutputTokens: 400_000, inputCapacityTokens: 0,
})
for (const info of [undefined, null, {}, { context: {} }, { context: { contextWindow: 0 } }, { context: { contextWindow: -1 } }, { context: { contextWindow: 1.5 } }, { context: { contextWindow: Number.POSITIVE_INFINITY } }, { context: { contextWindow: '400000' } }]) {
  assert.equal(limits(info), undefined, JSON.stringify(info))
}
console.log('MODEL LIMITS OK')
