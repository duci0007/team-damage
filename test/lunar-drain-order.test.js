import test from 'node:test'
import assert from 'node:assert/strict'
import { lunarPlans } from '../model/lunar-search.js'
import { lunarBuffAudit } from '../model/gcsim.js'
const names = ['兹白', '叶洛亚', '五郎', '爱诺']
const weapons = { 叶洛亚: 'kitaincrossspear', 爱诺: 'katsuragikirinagamasa' }
const qe = id => 'if .' + id + '.burst.ready { ' + id + ' burst; } if .' + id + '.skill.ready { ' + id + ' skill; }'
const eq = id => 'if .' + id + '.skill.ready { ' + id + ' skill; } if .' + id + '.burst.ready { ' + id + ' burst; }'
test('actual drain weapons unlock independent QE controls while retaining original EQ', () => {
  const original = lunarPlans(names, 120, {}), plans = lunarPlans(names, 120, {}, weapons)
  assert.equal(original.length, 24)
  assert.equal(plans.length, 78)
  assert.equal(new Set(plans.map(p => p.body)).size, plans.length)
  for (const plan of original) assert.ok(plans.some(p => p.body === plan.body))
  assert.ok(plans.some(p => p.body.includes(qe('illuga')) && p.body.includes(eq('aino'))))
  assert.ok(plans.some(p => p.body.includes(eq('illuga')) && p.body.includes(qe('aino'))))
  const both = plans.filter(p => p.body.includes(qe('illuga')) && p.body.includes(qe('aino')))
  assert.equal(both.length, 18)
  assert.ok(both.some(p => p.probe))
  const tuned = both[0].tune()
  assert.ok(tuned.some(p => p.body.includes('gorou attack;') && p.text.includes('五郎QE1A')))
  assert.ok(tuned.some(p => p.text.includes('第3组Q就绪以N1Q替代N4')))
  for (const plan of both) {
    assert.ok(plan.tune().some(p => p.body.includes('if .zibai.burst.ready { zibai attack, burst; } else { zibai attack:4; }')))
    assert.match(plan.text, /叶洛亚Q就绪先Q再E/)
    assert.match(plan.text, /爱诺Q就绪先Q再E/)
    assert.ok(plan.body.includes('f() < 7200'))
    assert.doesNotMatch(plan.body, /ignore_burst_energy|^energy/m)
    for (const tuned of plan.tune()) {
      assert.ok(tuned.body.indexOf('illuga burst;') < tuned.body.indexOf('illuga skill'))
      assert.ok(tuned.body.indexOf('aino burst;') < tuned.body.indexOf('aino skill'))
      assert.match(tuned.body, /.illuga.burst.ready/)
      assert.match(tuned.body, /.aino.burst.ready/)
    }
  }
})
test('other weapons and absent supports do not unlock drain-weapon hypotheses', () => {
  assert.equal(lunarPlans(names, 120, {}, { 叶洛亚: 'favoniuslance', 爱诺: 'favoniusgreatsword' }).length, 24)
  const only = lunarPlans(names, 120, {}, { 叶洛亚: { name: 'kitaincrossspear' } })
  assert.ok(only.some(p => p.body.includes(qe('illuga'))))
  assert.ok(only.every(p => !p.body.includes(qe('aino'))))
  assert.deepEqual(lunarPlans(['兹白','叶洛亚','五郎','钟离'],120,{},weapons),[])
})
test('C1 drain-weapon candidates keep the initial full-radiance recast and real gates', () => {
  const plans = lunarPlans(names, 120, { 兹白: 1 }, weapons)
  const both = plans.filter(p => p.body.includes(qe('illuga')) && p.body.includes(qe('aino')))
  assert.ok(both.some(p => p.probe && p.body.includes('zibai skill; if .zibai.radiance >= 70 && .zibai.skill.ready { zibai skill; }')))
})
test('passive EM coverage is not mislabeled as an Illuga Burst being cast', () => {
  const hit = { event:'damage',char_index:0,frame:20,logs:{'attack-tag':34,damage:100,'illuga-a1-em':['status: added','em: 50']} }
  const [without] = lunarBuffAudit([hit],names)
  assert.ok(without.note.includes('叶洛亚精通 1/1'))
  assert.match(without.note,/叶洛亚Q 0次（无爆发加值）/)
  const [withBurst] = lunarBuffAudit([hit,{event:'action',char_index:1,frame:1,logs:{action:'burst'}},{event:'action',char_index:3,frame:4,logs:{action:'burst'}}],names)
  assert.match(withBurst.note,/叶洛亚Q 1次/)
  assert.match(withBurst.note,/爱诺Q 1次/)
  assert.doesNotMatch(withBurst.note,/无爆发加值/)
})
