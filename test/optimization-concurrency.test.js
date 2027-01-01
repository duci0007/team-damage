import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAxisEvaluator, loadLocalRotationCandidates, actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { searchMelt, meltPlan } from '../model/melt-search.js'
import { searchAnastasya } from '../model/anastasya-search.js'
import { refineTiming } from '../model/timing-search.js'
import { searchMutations, confirmWinner } from '../model/rotation-optimize.js'
import { findExe, runExe } from '../model/gcsim-engine.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const team = ['安娜丝塔夏', '奥黛塔', '达妮卡', '七七']
const simulation = iterations => ({ stats: { iterations, duration: { mean: 120 },
  dps: { mean: 10 }, total_damage: { mean: 1200 },
  source_dps: [{ sources: { 'Hit (Stellar-Conduct)': { mean: 1 } } }],
} })

test('同轴并发只跑一次，但每个调用都保留返回结构和各自的站场过滤', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const run = createAxisEvaluator({ charLines: [] }, async (_script, { iterations }) => {
    calls++
    await gate
    return simulation(iterations)
  })
  const blocked = run('same-axis', 120, 20, false, 1)
  const valid = run('same-axis', 120, 20, false, 0)
  const alsoBlocked = run('same-axis', 120, 20, false, 1)
  const noFilter = run('same-axis', 120, 20)
  release()
  const [a, b, c, d] = await Promise.all([blocked, valid, alsoBlocked, noFilter])
  assert.equal(calls, 1)
  assert.equal(a, null)
  assert.equal(c, null)
  assert.equal(b.body, 'same-axis')
  assert.equal(b.duration, 120)
  assert.deepEqual(b, d)
  assert.deepEqual(Object.keys(b).sort(), ['body', 'doomThird', 'dps', 'duration', 'sample'])
  assert.deepEqual(run.stats, { runs: 1, reused: 3 })
  assert.deepEqual(await run('same-axis', 120, 20, false, 0), b)
})

test('同轴并发失败后清理在途任务，下一次可以重试且不丢返回字段', async () => {
  let calls = 0
  const run = createAxisEvaluator({ charLines: [] }, async (_script, { iterations }) => {
    const current = ++calls
    await pause(1)
    if (current === 1) throw new Error('first run failed')
    return simulation(iterations)
  })
  assert.deepEqual(await Promise.all([run('retry', 120, 20), run('retry', 120, 20)]), [null, null])
  const [a, b] = await Promise.all([run('retry', 120, 20), run('retry', 120, 20)])
  assert.equal(calls, 2)
  assert.deepEqual(a, b)
  assert.equal(b.body, 'retry')
  assert.match(run.failure(), /first run failed/)
})

function scriptFixture (t, name) {
  const parent = path.resolve(os.tmpdir())
  const fixture = fs.mkdtempSync(path.join(parent, 'team-damage-script-cache-'))
  const actual = path.resolve(fileURLToPath(new URL('../config/scripts', import.meta.url)))
  t.after(() => {
    assert.equal(path.dirname(fixture), parent)
    fs.rmSync(fixture, { recursive: true, force: true })
  })
  const route = value => {
    if (typeof value !== 'string') return value
    const relative = path.relative(actual, path.resolve(value))
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
      ? path.join(fixture, relative) : value
  }
  const read = fs.readFileSync.bind(fs), stat = fs.statSync.bind(fs), list = fs.readdirSync.bind(fs)
  let reads = 0, failure = false
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (typeof file === 'string' && path.dirname(file) === actual) {
      reads++
      if (failure) throw Object.assign(new Error('temporarily locked'), { code: 'EACCES' })
    }
    return read(route(file), ...args)
  })
  t.mock.method(fs, 'statSync', (file, ...args) => {
    const result = stat(route(file), ...args)
    // 修改文件内容不会可靠地改变目录 mtime；固定它以复现这个条件。
    if (file === actual) return Object.assign(result, { mtimeMs: 123456 })
    return result
  })
  t.mock.method(fs, 'readdirSync', (file, ...args) => list(route(file), ...args))
  const file = path.join(fixture, name + '.txt')
  const write = (wait, duration = 120) => {
    fs.writeFileSync(file, ['options duration=' + duration + ';', 'active anastasya;',
      'anastasya attack;', 'odette skill;', 'danica skill;', 'qiqi skill;', 'wait(' + wait + ');'].join('\n'))
    fs.utimesSync(file, new Date(1000000 + wait * 1000), new Date(1000000 + wait * 1000))
  }
  return { write, reads: () => reads, lock: value => { failure = value } }
}

test('本地脚本缓存复用未变文件，同名文件原地编辑会更新动作和轴长', t => {
  const fixture = scriptFixture(t, 'hot-edit')
  fixture.write(10, 120)
  const first = loadLocalRotationCandidates(team)
  assert.equal(first.length, 1)
  assert.match(first[0].body, /wait\(10\)/)
  const count = fixture.reads()
  first[0].body = 'caller mutation'
  assert.match(loadLocalRotationCandidates(team)[0].body, /wait\(10\)/)
  assert.equal(fixture.reads(), count, 'unchanged scripts should not be read again')
  fixture.write(20, 180)
  const second = loadLocalRotationCandidates(team)
  assert.match(second[0].body, /wait\(20\)/)
  assert.equal(second[0].duration, 180)
  assert.ok(fixture.reads() > count)
  assert.deepEqual(loadLocalRotationCandidates(team.slice(0, 3)), [])
})

test('脚本临时读取失败不能永久缓存空结果，告警和重试均保留', t => {
  const fixture = scriptFixture(t, 'transient-read')
  fixture.write(30)
  fixture.lock(true)
  const warnings = []
  assert.deepEqual(loadLocalRotationCandidates(team, warnings), [])
  assert.match(warnings.join(' '), /temporarily locked/)
  const retryWarnings = []
  assert.deepEqual(loadLocalRotationCandidates(team, retryWarnings), [])
  assert.match(retryWarnings.join(' '), /temporarily locked/)
  fixture.lock(false)
  assert.equal(loadLocalRotationCandidates(team).length, 1)
})

test('融化并发搜索不因完成先后改变同分候选的复验名额，重复脚本只跑一次', async () => {
  const target = meltPlan(120, { pickup: true })
  const execute = async slowFirst => {
    const calls = new Map()
    const result = await searchMelt({ duration: 120, iterations: 100, pickup: true, warnings: [],
      original: { body: 'baseline', source: '原轴' },
      evaluate: async (body, _duration, count) => {
        const key = count + ':' + body
        calls.set(key, (calls.get(key) || 0) + 1)
        if (slowFirst && count === 30 && body === target.body) await pause(15)
        return { body, dps: count === 30 ? 100 : body === target.body ? 300 : body === 'baseline' ? 10 : 20 }
      },
    })
    assert.ok([...calls.values()].every(n => n === 1))
    return result
  }
  const fast = await execute(false), slow = await execute(true)
  assert.equal(fast.body, target.body)
  assert.equal(slow.body, target.body)
  assert.equal(fast.dps, slow.dps)
})

test('女皇并发末轮补段按候选顺序比较，同分不依赖哪个先完成', async () => {
  const finishes = []
  const best = await searchAnastasya({
    original: { body: 'baseline', dps: 1, text: '原轴' }, names: team, cons: 0, duration: 120,
    wrap: wrapEnergyAwareLoop, actionToGcsim, budget: 100, warnings: [],
    evaluate: async (body, _duration, count) => {
      const finish = body.includes('if f() >= ')
      if (finish) { finishes.push(body); if (finishes.length === 1) await pause(15) }
      return { body, dps: finish ? 500 : count === 12 ? 100 : 20, doomThird: finish }
    },
  })
  assert.equal(finishes.length, 2)
  assert.equal(best.body, finishes[0])
})

test('时序初筛与复验确实并发，同分按候选顺序选择且相同动作体不重复提交', async () => {
  const calls = [], original = { body: 'baseline', text: '原轴', dps: 100, fieldIndex: 2,
    tune: () => [{ body: 'first', text: '第一条' }, { body: 'second' }, { body: 'third' }, { body: 'first' }],
  }
  let active = 0, maximum = 0
  const result = await refineTiming(original, 120, async (body, duration, count, sample, fieldIndex) => {
    assert.equal(duration, 120)
    assert.equal(fieldIndex, 2)
    assert.equal(sample, false)
    calls.push(count + ':' + body)
    maximum = Math.max(maximum, ++active)
    await pause(body === 'first' ? 8 : 1)
    active--
    return { body, dps: body === 'baseline' ? 100 : body === 'third' ? 110 : 120 }
  }, {}, [], 100)
  assert.equal(result.body, 'first')
  assert.equal(result.text, '第一条')
  assert.equal(result.fieldIndex, 2)
  assert.equal(new Set(calls).size, 6)
  assert.equal(calls.length, 6)
  assert.ok(maximum >= 3)
})

test('代内变异并发不改变随机种子、轴长继承和同分胜者', async () => {
  const seed = ['for let i=0; i<2; i=i+1 {', 'raiden attack;', '}'].join('\n')
  const execute = async reverse => {
    let active = 0, maximum = 0, calls = 0
    const result = await searchMutations({ seeds: [seed], durationForSeed: () => 10,
      generations: 2, perGen: 4, simIters: 5, randomSeed: 'parallel-optimization',
      evaluate: async (script, count, duration) => {
        assert.equal(count, 5)
        assert.ok(duration > 0)
        const number = ++calls
        maximum = Math.max(maximum, ++active)
        await pause(reverse ? (number % 4) + 1 : 5 - number % 4)
        active--
        return { ok: true, dps: script === seed ? 100 : 120 }
      },
    })
    assert.ok(maximum > 1)
    return result
  }
  assert.deepEqual(await execute(false), await execute(true))
})

test('种子筛选与最终复验并发执行，同分仍保留原候选顺序', async () => {
  let active = 0, maximum = 0
  const seeds = ['seed-a', 'seed-b', 'seed-c']
  const result = await searchMutations({
    seeds, generations: 0, simIters: 5,
    evaluate: async script => {
      maximum = Math.max(maximum, ++active)
      await pause(script === 'seed-a' ? 8 : 1)
      active--
      return { ok: true, dps: 100 }
    },
  })
  assert.equal(result.best.script, 'seed-a')
  assert.ok(maximum >= 2)

  let confirmActive = 0, confirmMax = 0
  const calls = []
  const confirmed = await confirmWinner(
    { script: 'challenger', dur: 60 },
    { script: 'baseline', dur: 60 },
    async (script, iterations, dur) => {
      calls.push([script, iterations, dur])
      confirmMax = Math.max(confirmMax, ++confirmActive)
      await pause(script === 'baseline' ? 8 : 1)
      confirmActive--
      return { ok: true, dps: script === 'challenger' ? 120 : 100 }
    },
    100,
  )
  assert.equal(confirmed.winner.script, 'challenger')
  assert.ok(confirmMax >= 2)
  assert.equal(calls.length, 2)

  calls.length = 0
  const same = await confirmWinner(
    { script: 'baseline', dur: 60 },
    { script: 'baseline', dur: 60 },
    async script => {
      calls.push(script)
      return { ok: true, dps: 100 }
    },
    100,
  )
  assert.equal(same.winner.script, 'baseline')
  assert.equal(calls.length, 1)
})

test('原生并发队列在解析失败和超时后释放槽位，不阻塞后续有效模拟', { timeout: 30000 }, async t => {
  if (!findExe()) return t.skip('No native engine for this platform')
  const script = ['options iteration=1 workers=1 duration=1;',
    'jean char lvl=90/90 cons=0 talent=1,1,1;', 'jean add weapon="dullblade" refine=1 lvl=90/90;',
    'target lvl=103 resist=0.1 pos=0,2.4 radius=2;', 'active jean;', 'jean attack; wait(120);'].join('\n')
  const jobs = Array.from({ length: 12 }, (_, i) => i % 3 === 0 ? runExe('invalid script')
    : runExe(script, { timeoutMs: i % 3 === 1 ? 1 : 10000 }))
  const results = await Promise.all(jobs)
  for (const [i, result] of results.entries()) {
    if (i % 3 === 2) assert.ok(result.stats?.dps?.mean > 0, JSON.stringify(result))
    else assert.ok(result.error)
  }
})
