import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { runGcsimAxis } from '../model/axis-gcsim.js'
import { findExe, configureEngine } from '../model/gcsim-engine.js'
const metadata = JSON.parse(fs.readFileSync(new URL('./fixtures/regional-metadata.json', import.meta.url)))
const weapons = { sword: 'favoniussword', claymore: 'favoniusgreatsword', polearm: 'favoniuslance', catalyst: 'favoniuscodex', bow: 'favoniuswarbow' }
function members () {
  return ['薇斯纳', '珐露珊', '奥黛塔', '沃雅妮莎'].map(name => {
    const { elem, weapon } = metadata[name]
    const main = [{ key: 'hpPlus', value: 4780 }, { key: 'atkPlus', value: 311 }, { key: 'atk', value: 46.6 }, { key: elem, value: 46.6 }, { key: 'cpct', value: 31.1 }]
    const artis = Object.fromEntries(main.map((m, i) => [i + 1, { main: m, attrs: [
      { key: 'cpct', value: 4 }, { key: 'cdmg', value: 12 }, { key: 'recharge', value: 12 }, { key: 'mastery', value: 20 },
    ] }]))
    return { name, char: { name, elem, detail: { weapon } }, sets: {},
      av: { name, level: 90, cons: 0, attr: {}, weapon: { name: weapons[weapon], type: weapon, level: 90, affix: 3 },
        artis, talent: { a: { original: 9 }, e: { original: 9 }, q: { original: 9 } },
      },
    }
  })
}

test('真实自动排轴入口会复验区域候选，保持完整120秒和当前四人', { skip: !findExe(), timeout: 180000 }, async () => {
  configureEngine({ backend: 'exe' })
  try {
    const r = await runGcsimAxis({ calcable: members(), duration: 120, iterations: 20 })
    assert.equal(r.ok, true, r.reason)
    assert.ok(r.warnings.some(w => /区域手法初筛/.test(w)), JSON.stringify(r.warnings))
    assert.match(r.script, /duration=120/)
    for (const id of ['vesna', 'faruzan', 'odette', 'vodyanitsa']) assert.match(r.script, new RegExp(id + ' char'))
    assert.doesNotMatch(r.script, /ignore_burst_energy=true/)
  } finally { configureEngine({ backend: 'auto' }) }
})

test('显式用户脚本不触发区域改写', { skip: !findExe(), timeout: 30000 }, async () => {
  const body = 'active vesna;\nvesna skill, attack, charge;'
  const r = await runGcsimAxis({ calcable: members(), duration: 120, iterations: 20, rotation: { rawScript: body } })
  assert.equal(r.ok, true, r.reason)
  assert.ok(!r.warnings.some(w => /区域手法初筛/.test(w)))
  assert.ok(!r.warnings.some(w => /混合排轴匹配/.test(w)))
  assert.equal(r.rotationMatch, undefined)
})
