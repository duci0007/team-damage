import test from 'node:test'
import assert from 'node:assert/strict'
import { createAxisEvaluator } from '../model/axis-gcsim.js'

test('同轴跨来源复用；面板、时长、次数、采样模式隔离，角色过滤保留', async () => {
  let calls = 0
  const engine = async () => ({ stats: { dps: { mean: ++calls }, source_dps: [{ sources: { 'Hit (Stellar-Conduct)': { mean: 1 } } }] } })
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
  const run = createAxisEvaluator({charLines:[]},async () => ++i === 1 ? {error:'timeout'} : {stats:{dps:10}})
  assert.equal(await run('x',120,20),null)
  assert.equal((await run('x',120,20)).dps,10)
})
