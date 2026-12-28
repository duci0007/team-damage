import test from 'node:test'
import assert from 'node:assert/strict'
import { dreamPlans } from '../model/rotation-templates.js'
import { actionToGcsim } from '../model/axis-gcsim.js'

test('梦浮留场：四人24序，4种时长，开关Q，共192个独立循环', () => {
  const names = ['梦见月瑞希', '奥黛塔', '七七', '沃雅妮莎']
  const scripts = new Set()
  for (const seconds of [6,8,9,10]) for (const q of [true,false]) {
    const plans = dreamPlans(names, 120, actionToGcsim, seconds, q)
    assert.equal(plans.length, 24)
    for (const p of plans) {
      assert.equal(p.body.includes('mizuki burst;'), q)
      assert.ok(p.body.includes('mizuki skill; wait(' + seconds * 60 + ');'))
      assert.ok(p.body.includes('while f() < 7200'))
      scripts.add(p.body)
    }
  }
  assert.equal(scripts.size, 192)
  assert.deepEqual(dreamPlans(names, 20, actionToGcsim), [])
})
