import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { engineTalentLevels, effectiveTalentLevel } from '../model/talent-levels.js'
import { charSection } from '../model/config.js'
import { PanelCalibrator } from '../model/calibrate.js'
import { hybridMembers } from '../tools/hybrid-fixtures.mjs'
const data = JSON.parse(fs.readFileSync(new URL('../data/character-talent-levels.json', import.meta.url)))

test('129个角色／形态逐个验证：七档命座、十档天赋，显示等级与原始等级生成相同引擎输入', () => {
  assert.equal(Object.keys(data.characters).length, 129)
  for (const [id, c] of Object.entries(data.characters)) for (let cons = 0; cons <= c.maxConstellation; cons++) for (let lv = 1; lv <= 10; lv++) {
    const talent = Object.fromEntries(['a', 'e', 'q'].map(k => [k, { level: lv + (c.constellations[k] > 0 && cons >= c.constellations[k] ? 3 : 0) }]))
    const original = Object.fromEntries(['a', 'e', 'q'].map(k => [k, { original: lv }]))
    assert.deepEqual(engineTalentLevels({ cons, talent }, id), engineTalentLevels({ cons, talent: original }, id), id + ':' + cons + ':' + lv)
    for (const k of ['a', 'e', 'q']) assert.equal(effectiveTalentLevel({ cons, talent: original }, id, k), talent[k].level)
  }
})

test('三命低天赋不再二次加级；original、原始数字和level_original优先级明确', () => {
  assert.deepEqual(engineTalentLevels({ cons: 3, talent: { a: 2, e: { level: 9 }, q: { level: 6 } } }, 'hutao').levels, [2, 6, 6])
  assert.deepEqual(engineTalentLevels({ cons: 6, talent: { a: { original: 4, level: 7 }, e: { level_original: 5, level: 8 }, q: { level_current: 10 } } }, 'hutao').levels, [4, 5, 7])
  assert.deepEqual(engineTalentLevels({ cons: 6, originalTalent: { a: 2, e: 4, q: 7 } }, 'hutao').levels, [2, 4, 7])
  assert.throws(() => engineTalentLevels({ talent: { a: { original: NaN } } }, 'hutao'), /有效数字/)
  assert.throws(() => engineTalentLevels({ cons: 7 }, 'hutao'), /命座/)
})

test('真实配置采用去命座天赋；没有可解锁命座的埃洛伊不产生虚构C6增级', () => {
  const m = hybridMembers(['胡桃'], 3)[0]
  m.av.talent = { a: { level: 2 }, e: { level: 9 }, q: { level: 4 } }
  assert.match(charSection(m).join('\n'), /cons=3 talent=2,6,4;/)
  const aloy = hybridMembers(['埃洛伊'], 6)[0]
  assert.match(charSection(aloy).join('\n'), /cons=0 talent=9,9,9;/)
})

test('只有original的本地逐技能展示不回退九级，校准缓存也区分显示天赋变化', () => {
  assert.equal(effectiveTalentLevel({ talent: { e: { original: 1 } } }, 'hutao', 'e'), 1)
  assert.equal(effectiveTalentLevel({ cons: 3, talent: { e: { original: 1 } } }, 'hutao', 'e'), 4)
  const m = hybridMembers(['胡桃'], 3)[0]
  m.av.talent = { e: { level: 7 } }
  const a = PanelCalibrator.signature(m, 'hutao', 'exe')
  m.av.talent.e.level = 8
  assert.notEqual(PanelCalibrator.signature(m, 'hutao', 'exe'), a)
})

test('天赋加级定义绑定当前随包源码，不混用旧引擎记录', () => {
  const hashes = JSON.parse(fs.readFileSync(new URL('../bin/bundled/sha256.json', import.meta.url)))
  assert.equal(data.sourceBundleSha256, hashes['gcsim-source.zip'])
})
