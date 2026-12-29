import test from 'node:test'
import assert from 'node:assert/strict'
import { candidates, recommend, northern, reference } from '../model/recommend.js'

const roster = northern.map((name, i) => ({ name, elem: ['cryo', 'electro', 'anemo'][i % 3], level: 90 }))

test('至冬各角色均可锁定；少人时穷举，不能借用账号外角色', () => {
  for (const core of roster) {
    const small = [core, ...roster.filter(m => m !== core).slice(-4)]
    const teams = candidates(small, core.name)
    assert.equal(teams.length, 4)
    for (const t of teams) {
      assert.equal(new Set(t).size, 4)
      assert.ok(t.includes(core) && t.every(m => small.includes(m)))
    }
  }
  assert.deepEqual(candidates(roster, '未拥有'), [])
  assert.equal(reference(roster.filter(m => m.name !== '米提亚'), '安娜丝塔夏'), undefined)
})

test('保留实际拥有的基线；初筛不决定最终排名，跳过失败和短轴', async () => {
  const base = reference(roster, '奥黛塔')
  assert.ok(base.some(m => m.name === '安娜丝塔夏'))
  let count = 0
  const result = await recommend(roster, '奥黛塔', {
    probe: async () => 99999,
    simulate: async opts => {
      const i = ++count
      if (i === 2) throw Error('模拟失败')
      return { ok: opts.duration === 120 && opts.iterations === 100 && !opts.ignoreBurstEnergy,
        durationSec: i === 3 ? 12 : 120, dps: i === 3 ? 88888 : i }
    }
  })
  assert.deepEqual(result.finals.map(f => f.dps), [6, 5, 4, 1])
  assert.deepEqual(result.finals.at(-1).team, base.map(m => m.name))
})

test('深搜保留普通复验，换人不丢核心、不重复初筛', async () => {
  const seen = new Set()
  let count = 0
  const r = await recommend(roster, '薇斯纳', {
    budget: 96,
    probe: async team => {
      const k = team.map(m => m.name).sort().join('/')
      seen.add(k)
      return 100
    },
    simulate: async ({ calcable }) => ({ ok: calcable.some(m => m.name === '薇斯纳'), durationSec: 120, dps: 100 - count++ })
  })
  assert.equal(r.tested, 96)
  assert.equal(seen.size, 96)
  assert.equal(r.finals.length, 6)
  assert.equal(r.finals[0].dps, 100)
})

test('推荐初筛和复验共用默认 103 级或指定等级', async () => {
  for (const [enemyLv, expected] of [[undefined, 103], [111, 111]]) {
    const levels = []
    await recommend(roster.slice(0, 4), roster[0].name, {
      enemyLv,
      probe: async (_, opts) => { levels.push(opts.enemyLv); return 1 },
      simulate: async opts => {
        levels.push(opts.enemyLv)
        return { ok: true, durationSec: 120, dps: 10 }
      },
    })
    assert.deepEqual(levels, [expected, expected])
  }
})
