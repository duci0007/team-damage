import test from 'node:test'
import assert from 'node:assert/strict'
import { searchMutations } from '../model/rotation-optimize.js'

const loopSeed = ['for let i=0; i<2; i=i+1 {', 'raiden attack;', '}'].join('\n')

async function runLoopSearch (scaleLoopDuration) {
  const durations = []
  const result = await searchMutations({
    seeds: [loopSeed],
    durationForSeed: () => 10,
    scaleLoopDuration,
    generations: 1,
    perGen: 1,
    simIters: 1,
    randomSeed: 'rotation-test',
    evaluate: async (script, _iters, duration) => {
      durations.push({ script, duration })
      return { ok: true, dps: script.includes('i<2') ? 100 : 120 }
    },
    log: () => {},
  })
  return { durations, result }
}

test('loop mutation scales the seed duration proportionally', async () => {
  const { durations, result } = await runLoopSearch(true)
  assert.equal(durations[0].duration, 10)
  const variant = durations[1]
  const loopCount = Number(/i\s*<\s*(\d+)/.exec(variant.script)?.[1])
  assert.ok(loopCount === 1 || loopCount === 3)
  assert.equal(variant.duration, 10 * loopCount / 2)
  assert.equal(result.best.dur, variant.duration)
})

test('explicit duration stays fixed and search is reproducible', async () => {
  const first = await runLoopSearch(false)
  const second = await runLoopSearch(false)
  assert.deepEqual(first.durations, second.durations)
  assert.deepEqual(first.result, second.result)
  assert.equal(first.durations[0].duration, 10)
  assert.equal(first.durations[1].duration, 10)
})
