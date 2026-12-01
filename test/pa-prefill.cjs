const assert = require('node:assert/strict')
const esbuild = require('esbuild')
const Module = require('node:module')
const result = esbuild.buildSync({ entryPoints: ['src/lib/ratePrefill.ts'], bundle: true, platform: 'node', format: 'cjs', write: false })
const mod = new Module('ratePrefill'); mod._compile(result.outputFiles[0].text, 'ratePrefill.cjs')
const { nextRate } = mod.exports
const board = [{ item_group_id: 1, metal: 'Gold', purity: 100, rate_per_gm: 10000 }, { item_group_id: 2, metal: 'Gold', purity: 91.6, rate_per_gm: 9160 }]
let current = ''
for (const purity of ['9', '91', '91.6']) current = nextRate({ current, isManual: false, purity, metal: 'Gold', board }).rate
assert.equal(current, 9160)
assert.equal(nextRate({ current: 123, isManual: true, purity: '91.6', metal: 'Gold', board }).rate, 123)
assert.equal(nextRate({ current: '', isManual: true, purity: '91.6', metal: 'Gold', board }).rate, '')
assert.equal(nextRate({ current: 9160, isManual: false, purity: '100', metal: 'Gold', board, groupId: 1 }).rate, 10000)
for (const purity of ['', '91x', '0', '101']) assert.equal(nextRate({ current: 9160, isManual: false, purity, metal: 'Gold', board }).rate, '')
console.log('pa-prefill: 8 assertions passed')
