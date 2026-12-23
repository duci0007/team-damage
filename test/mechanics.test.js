import test from 'node:test'
import assert from 'node:assert/strict'
import { buffsOfSkill, mechOf, mechanicsStats } from '../model/mechanics.js'

test('automatic skill keys are normalized but unverified buffs stay disabled', () => {
  const noelle = mechOf('诺艾尔')
  assert.ok(noelle?.skills?.q, 'automatic burst key should be exposed as runtime q')
  assert.ok(!noelle.skills.burst, 'automatic burst key should not leak into runtime schema')
  assert.deepEqual(buffsOfSkill('诺艾尔', 'q'), [])
})

test('manual verified buffs remain active and auto candidates are auditable', () => {
  assert.ok(buffsOfSkill('钟离', 'e').some(buff => buff.id === 'zhongli-e-shred'))
  const stats = mechanicsStats()
  assert.ok(stats.autoBuffCandidateCount > 0)
  assert.equal(stats.autoBuffCandidates.length, stats.autoBuffCandidateCount)
})
