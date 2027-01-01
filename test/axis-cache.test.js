import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRotationSpec } from '../model/axis.js'
import { createAxisEvaluator, actionToGcsim, AXIS_SHARED_CACHE_LIMIT } from '../model/axis-gcsim.js'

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

test('跨评估器复用同一实际脚本；面板、设置与引擎身份变化时隔离', async () => {
  let calls = 0
  const engine = async (script, { iterations }) => ({ stats: {
    iterations, duration: { mean: Number(/duration=(\d+)/.exec(script)[1]) },
    total_damage: { mean: 1200 }, dps: { mean: ++calls },
    source_dps: [{ sources: { 'Hit (Stellar-Conduct)': { mean: 1 } } }],
  } })
  const base = { charLines: ['a char lvl=90/90 cons=0 talent=1,1,1;'], enemyLv: 103 }
  const first = createAxisEvaluator(base, engine)
  const second = createAxisEvaluator({ ...base }, engine)
  assert.equal((await first('axis', 120, 20)).dps, 1)
  assert.equal((await second('axis', 120, 20)).dps, 1)
  assert.equal(calls, 1)
  assert.deepEqual(first.stats, { runs: 1, reused: 0 })
  assert.deepEqual(second.stats, { runs: 0, reused: 1 })
  assert.equal((await second('axis', 120, 20, false, 0)).dps, 1)
  assert.equal(second.stats.reused, 2)

  const variants = [
    { ...base, charLines: ['b char lvl=90/90 cons=0 talent=1,1,1;'] },
    { ...base, enemyLv: 111 },
    { ...base, startEnergy: 0 },
    { ...base, swapDelay: 20 },
    { ...base, extraEnergy: true },
    { ...base, ignoreBurstEnergy: true },
    { ...base, backend: 'wasm' },
  ]
  for (const [i, settings] of variants.entries()) {
    const run = createAxisEvaluator(settings, engine)
    const r = await run('axis', 120, 20)
    assert.ok(r?.dps > 1, `variant ${i} should run separately`)
    assert.equal(run.stats.runs, 1, `variant ${i} should miss shared cache`)
  }
  const sampleRun = createAxisEvaluator({ ...base }, engine)
  assert.equal((await sampleRun('axis', 120, 20, true)).dps, 1 + variants.length + 1)
  const otherEngine = async (script, { iterations }) => ({ stats: {
    iterations, duration: { mean: Number(/duration=(\d+)/.exec(script)[1]) },
    total_damage: { mean: 1200 }, dps: { mean: 999 }, source_dps: [],
  } })
  assert.equal((await createAxisEvaluator(base, otherEngine)('axis', 120, 20)).dps, 999)
})

test('跨评估器并发共享在途任务；失败不缓存且各自保留错误', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const engine = async (_script, { iterations }) => {
    calls++
    await gate
    return { stats: { iterations, duration: { mean: 120 }, total_damage: { mean: 1200 }, dps: { mean: 30 }, source_dps: [] } }
  }
  const settings = { charLines: ['same;'] }
  const a = createAxisEvaluator(settings, engine)
  const b = createAxisEvaluator({ ...settings }, engine)
  const ja = a('concurrent', 120, 20)
  const jb = b('concurrent', 120, 20)
  release()
  assert.deepEqual(await Promise.all([ja, jb]), await Promise.all([ja, jb]))
  assert.equal(calls, 1)
  assert.deepEqual(a.stats, { runs: 1, reused: 0 })
  assert.deepEqual(b.stats, { runs: 0, reused: 1 })

  let failures = 0
  const flaky = async (_script, { iterations }) => {
    failures++
    if (failures === 1) throw new Error('shared pending failed')
    return { stats: { iterations, duration: { mean: 120 }, total_damage: { mean: 1200 }, dps: { mean: 40 }, source_dps: [] } }
  }
  const c = createAxisEvaluator(settings, flaky)
  const d = createAxisEvaluator({ ...settings }, flaky)
  assert.deepEqual(await Promise.all([c('failed', 120, 20), d('failed', 120, 20)]), [null, null])
  assert.match(c.failure(), /shared pending failed/)
  assert.match(d.failure(), /shared pending failed/)
  assert.equal((await c('failed', 120, 20)).dps, 40)
  assert.equal((await d('failed', 120, 20)).dps, 40)
  assert.equal(failures, 2)
})

test('共享缓存按 LRU 上限淘汰最久未用条目', async () => {
  let calls = 0
  const engine = async (_script, { iterations }) => ({
    stats: { iterations, duration: { mean: 120 }, total_damage: { mean: 1200 }, dps: { mean: ++calls }, source_dps: [] },
  })
  const run = createAxisEvaluator({ charLines: [], memberCount: 0 }, engine)
  const first = await run('lru-0', 120, 20)
  for (let i = 1; i <= AXIS_SHARED_CACHE_LIMIT; i++) await run('lru-' + i, 120, 20)
  const again = await run('lru-0', 120, 20)
  assert.ok(again.dps > first.dps)
  assert.equal(run.stats.runs, AXIS_SHARED_CACHE_LIMIT + 2)
  assert.equal(run.stats.reused, 0)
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
