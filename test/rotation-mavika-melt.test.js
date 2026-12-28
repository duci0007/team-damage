import test from 'node:test'
import assert from 'node:assert/strict'
import { buildAutoRotation, enumerateOrders } from '../model/rotations.js'
import { buffPlans } from '../model/buff-plans.js'
import { segsToGcsimScript, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
const names = ['玛薇卡','希诺宁','茜特菈莉','班尼特']
const members = names.map((name,i) => ({ name, sets: { [['黑曜秘典','悠古的磐岩','烬城勇者绘卷','昔日宗室之仪'][i]]: 4 } }))
const orders = enumerateOrders(names)
const plans = buffPlans(orders, members, names[0])
const axis = plan => buildAutoRotation(names, {}, { order: plan.order, plan })
const script = plan => segsToGcsimScript(axis(plan).segs, plan)
test('融化候选保留不同起手，冰辅紧接火神Q', () => {
  assert.ok(plans.some(p => p.pre) && plans.some(p => !p.pre))
  assert.equal(new Set(plans.map(script)).size, plans.length)
  for (const p of plans) {
    const t = axis(p).timeline
    const q = t.findIndex(a => a.char === '玛薇卡' && a.action === 'Q')
    assert.equal(t[q-1].char,'茜特菈莉')
    assert.deepEqual(t.filter(a => a.char === '希诺宁').map(a => a.action), ['E','普攻','普攻'])
  }
})
test('磐岩需要四件和前置挂火，拾取在切人之前', () => {
  const p = plans.find(p => !p.pre && p.pickup)
  const loop = wrapEnergyAwareLoop(script(p),120).scriptBody
  assert.ok(loop.indexOf('xilonen attack') >= 0 && loop.indexOf('xilonen attack') < loop.indexOf('pick_up_crystallize("pyro")'))
  assert.ok(loop.indexOf('pick_up_crystallize') < loop.indexOf('citlali skill'))
  assert.ok(buffPlans(orders, names.map(name => ({ name })), names[0]).every(p => !p.pickup))
  assert.ok(plans.some(p => !p.pre && p.order[0] === '希诺宁' && !p.pickup))
})
