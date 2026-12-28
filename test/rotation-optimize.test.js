import test from 'node:test'
import assert from 'node:assert/strict'
import { searchMutations, confirmWinner } from '../model/rotation-optimize.js'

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

test('高迭代复验变体降分或失败就保留原轴，相同脚本只复验一次', async () => {
  const seed = { script: 'a', dps: 80, dur: 120 }
  const best = { script: 'b', dps: 120, dur: 120 }
  let count = 0
  const evaluate = async (script, n, dur) => {
    count++
    assert.equal(n, 500)
    assert.equal(dur, 120)
    return { ok: true, dps: script === 'a' ? 105 : 99 }
  }
  const result = await confirmWinner(best, seed, evaluate, 500)
  assert.equal(result.winner.script, 'a')
  assert.equal(result.winner.dps, 105)
  assert.ok(result.compared)
  await confirmWinner({ ...seed }, seed, evaluate, 500)
  assert.equal(count, 3)
  const partial = await confirmWinner(best, seed, async s => ({ ok: s === 'a', dps: 123 }), 100)
  assert.equal(partial.winner.script, 'a')
  assert.equal(partial.compared, false)
  const failed = await confirmWinner(best, seed, async () => ({ ok: false }), 100)
  assert.equal(failed.winner, null)
})
