import test from 'node:test'
import assert from 'node:assert/strict'
import { lunarPlans, searchLunar } from '../model/lunar-search.js'

const weapons = { 爱诺: 'katsuragikirinagamasa', 叶洛亚: 'kitaincrossspear' }
const flins = ['砂糖', '爱诺', '菲林斯', '伊涅芙']
const ainoQE = 'if .aino.burst.ready { aino burst; } if .aino.skill.ready { aino skill; }'
const tunedQE = /if \.aino\.burst\.ready \{ aino burst; \} if \.aino\.skill\.(?:ready|cd <= 60|cd <= 100) \{ aino skill; \}/
const small = 'if .flins.status.thunderous-symphony && .flins.burst.ready { flins burst; }'
const retry = 'if .flins.status.thunderous-symphony && !.flins.burst.ready { flins attack:4; } ' + small

test('菲林斯与桂木爱诺：零命延迟二段E，一命可选三小Q；末次补A后复查窗口与能量', () => {
  for (const cons of [0, 1]) {
    const plans = lunarPlans(flins, 90, { 菲林斯: cons }, weapons)
    assert.equal(new Set(plans.map(p => p.body)).size, plans.length)
    const extra = plans.filter(p => p.body.includes(retry))
    const triple = extra.filter(p => p.body.split(small).length === 4)
    assert.equal(triple.length, cons ? 6 : 0)
    assert.equal(extra.filter(p => p.body.includes('flins skill, attack:4, skill;')).length, 6)
    assert.ok((cons ? triple : extra).some(p => p.probe && p.text.includes('砂糖 → 菲林斯')))
    for (const p of extra) {
      assert.ok(p.body.includes(ainoQE) && p.body.includes('f() < 5400'))
      assert.doesNotMatch(p.body, /ignore_burst_energy|^energy\b/m)
      assert.equal(p.body.split('flins burst;').length, p.body.split(small).length)
    }
    assert.ok(plans.some(p => p.kind === 'base' && p.body.indexOf('aino skill;') < p.body.indexOf('aino burst;')))
  }
  assert.ok(lunarPlans(flins, 90, { 菲林斯: 1 }, { 爱诺: 'favoniusgreatsword' }).every(p => !p.body.includes(ainoQE)))
})

test('菲林斯一命配哥伦比娅保留原三小Q，并增加缺能补A和砂糖六命分支', () => {
  const names = ['菲林斯', '砂糖', '伊涅芙', '哥伦比娅']
  const plans = lunarPlans(names, 120, { 菲林斯: 1, 砂糖: 6 })
  assert.ok(plans.some(p => p.body.includes(retry) && p.body.includes('sucrose burst;')))
  assert.ok(plans.some(p => !p.body.includes(retry) && p.body.split(small).length === 4))
  assert.ok(!lunarPlans(names, 120).some(p => p.body.includes(retry)))
})

test('桂木爱诺先Q可与菈乌玛按草露长E、喜多院叶洛亚先Q长E组合', () => {
  const bloom = lunarPlans(['菈乌玛', '纳西妲', '爱诺', '奈芙尔'], 120, {}, weapons)
    .filter(p => p.body.includes(ainoQE) && p.body.includes('if .dew >= 2'))
  assert.equal(bloom.length, 6)
  assert.ok(bloom.some(p => p.probe))
  assert.ok(bloom.every(p => p.tune().every(v => tunedQE.test(v.body) && v.body.includes('lauma swap;'))))
  const geo = lunarPlans(['叶洛亚', '兹白', '五郎', '爱诺'], 120, {}, weapons)
    .find(p => p.probe && p.body.includes(ainoQE))
  assert.ok(geo.tune().some(v => tunedQE.test(v.body) && v.body.includes('if .illuga.burst.ready { illuga burst; } if .illuga.skill.cd <= 60 { illuga skill[hold=1]; }')))
})

test('月反应初筛并发、无效轴剔除、同分按输入顺序复验且保留微调函数', async () => {
  const plans = ['a', 'bad', 'b', 'c'].map(body => ({ body, source: '月感电', tune: () => body }))
  const warnings = [], calls = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const work = searchLunar(plans, 120, async (body, duration, count) => {
    calls.push([body, duration, count])
    if (body === 'a') await gate
    if (body === 'bad') return null
    return { dps: count === 20 ? 10 : 15 }
  }, 100, warnings)
  assert.equal(calls.length, 4)
  release()
  const result = await work
  assert.deepEqual(calls.slice(4), [['a', 120, 100], ['b', 120, 100]])
  assert.deepEqual(result.map(r => [r.tune(), r.dps]), [['a', 15], ['b', 15]])
  assert.deepEqual(warnings, ['月感电专项手法有效 3/4'])
})
