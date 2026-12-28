import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRotationSpec } from '../model/axis.js'
import { createAxisEvaluator, actionToGcsim } from '../model/axis-gcsim.js'

test('同轴跨来源复用；面板、时长、次数、采样模式隔离，角色过滤保留', async () => {
  let calls = 0
  const engine = async (script, { iterations }) => ({ stats: {
    iterations, duration: { mean: Number(/duration=(\d+)/.exec(script)[1]) }, total_damage: { mean: 100 }, dps: { mean: ++calls }, source_dps: [{ sources: { 'Hit (Stellar-Conduct)': { mean: 1 } } }] } })
  const make = line => createAxisEvaluator({ charLines: [line] }, engine)
  const run = make('a')
  assert.equal((await run('x',120,20)).dps,1)
  assert.equal((await run('x',120,20,false,0)).dps,1)
  assert.equal(await run('x',120,20,false,1),null)
  await run('x',120,100)
  await run('x',60,20)
  await run('x',120,20,true)
  await run('y',120,20)
  assert.deepEqual(run.stats,{runs:5,reused:2})
  assert.equal((await make('b')('x',120,20)).dps,6)
})
test('失败结果允许重试', async () => {
  let i = 0
  const run = createAxisEvaluator({charLines:[]},async () => ++i === 1 ? {error:'timeout'} : {stats:{dps:{mean:10},iterations:20,duration:{mean:120},total_damage:{mean:1200}}})
  assert.equal(await run('x',120,20),null)
  assert.equal((await run('x',120,20)).dps,10)
})

test('失败、短轴、整队零伤或缺成员的候选不能出分；辅助零伤合法', async () => {
  const result = {
    characters: [{ name: 'a' }, { name: 'b' }],
    stats: { iterations: 20, duration: { mean: 120 }, dps: { mean: 10 }, total_damage: { mean: 1200 }, character_dps: [{ mean: 10 }, { mean: 0 }] },
  }
  const badStats = [
    { iterations: 2 }, { duration: undefined }, { duration: { mean: 90 } },
    { dps: { mean: 0 }, total_damage: { mean: 0 } }, { total_damage: undefined },
    { character_dps: [{ mean: 10 }] }, { character_dps: [{ mean: 10 }, {}] },
  ]
  const responses = [
    ...badStats.map(changes => ({ ...result, stats: { ...result.stats, ...changes } })),
    { ...result, failedIterations: 1 }, { ...result, characters: [] }, result,
  ]
  const evaluate = createAxisEvaluator({ charLines: [], memberCount: 2 }, async () => responses.shift())
  while (responses.length > 1) assert.equal(await evaluate('x', 120, 20), null)
  assert.equal((await evaluate('x', 120, 20)).dps, 10)
  assert.equal(evaluate.stats.reused, 0)
})

test('显式手法整词匹配，拒绝无效次数、空动作和多重重复', () => {
  for (const part of ['七七:普攻+Qx0', '七七:E++Q', '七七:Q+', '七七:重击x2x3', '七七:重击x9007199254740993']) {
    const parsed = parseRotationSpec(part)
    assert.deepEqual(parsed.list, [])
    assert.deepEqual(parsed.unknown, [part])
  }
  assert.equal(parseRotationSpec('七七:EX2').list[0].actions[0].n, 2)
  for (const token of ['假重击', '跳错', 'jumping', '重击[frames=181]xx', '普攻×0', '重击×2×3']) assert.equal(actionToGcsim(token), null)
  assert.equal(actionToGcsim('重击[frames=181]'), 'charge[frames=181]')
  assert.equal(actionToGcsim('E长按[hold=1]'), 'skill[hold=1]')
})
