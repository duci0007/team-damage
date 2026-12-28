import test from 'node:test'
import assert from 'node:assert/strict'
import { simulatePolestarStacks } from '../model/stellar-conduct.js'

const update = (frame, stacks) => ({ event: 'element', msg: 'Updating polestar field buff stacks', frame, logs: { new_stacks: stacks } })
test('无雷队固有星伤、附冰和储存层均不代表开域', () => {
  const r = simulatePolestarStacks([
    { event:'damage', frame:1, logs:{abil:'Hit (Stellar-Conduct)'} },
    { event:'element', msg:'application', frame:2, logs:{applied_ele:'cryo'} },
    { ...update(4, 3), msg:'Adding polestar field stored stacks' }, update(6, undefined)
  ])
  assert.equal(r.samples, 0)
})
test('按结算快照读取，过期重开不继承旧层，倍率逐次取平均', () => {
  const r = simulatePolestarStacks([update(1,0), update(241,12), update(900,0)])
  assert.deepEqual(r.timeline.map(x => x.stacks), [0,12,0])
  assert.equal(r.avg,4)
  assert.equal(r.multAvg,4/3)
})
