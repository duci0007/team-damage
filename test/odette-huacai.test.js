import test from 'node:test'
import assert from 'node:assert/strict'
import { buildHuacai } from '../model/buffs.js'
import { parseRotationSpec } from '../model/axis.js'
import { collectBuffs } from '../model/dmg-independent.js'
import { membersFromPanels, parseRotation, runTimeline } from '../model/axis-timeline.js'

const self = '奥黛塔'
const ally = '桑多涅'
const act = (char, action, frame) => ({ char, action, at: frame / 60 })
const cast = (action, frame) => act(self, action, frame)
const swap = frame => act(ally, '普攻', frame)

function scheduler (cons, timeline, promote = 6) {
  return buildHuacai(timeline, { cons, av: { promote } })
}

function data (s, frame, who = ally) {
  return s.huacaiAt(frame / 60, who)?.data
}

test('华彩零命：普通 E 第 23 帧召唤，59.25 帧节拍转移，倒影消失后清空', () => {
  const s = scheduler(0, [cast('E', 0), swap(40)])
  assert.equal(data(s, 22, self), undefined)
  assert.equal(data(s, 23, self).stellarConduct, 60)
  assert.equal(data(s, 81), undefined)
  assert.equal(data(s, 82).stellarConduct, 15)
  assert.equal(data(s, 82, self).stellarConduct, 45)
  assert.equal(data(s, 141).stellarSwirl, 30)
  assert.equal(data(s, 200).stellarConduct, 45)
  assert.equal(data(s, 259).stellarConduct, 45)
  assert.equal(data(s, 260).stellarConduct, 60)
  assert.equal(data(s, 260, self), undefined)
  assert.equal(data(s, 1284).stellarConduct, 60)
  assert.equal(data(s, 1285), undefined)
})

test('华彩一命起上限六层，每次转移两层，二命攻击加成与层数同步', () => {
  for (const cons of [1, 2, 3, 4, 5]) {
    const s = scheduler(cons, [cast('E', 0), swap(40)])
    assert.equal(data(s, 23, self).stellarConduct, 90)
    assert.equal(data(s, 82).stellarConduct, 30)
    assert.equal(data(s, 141).stellarConduct, 60)
    assert.equal(data(s, 200).stellarConduct, 90)
    assert.equal(data(s, 200, self), undefined)
    assert.equal(data(s, 82).atkPct, cons >= 2 ? 14 : undefined)
    assert.equal(data(s, 200).atkPct, cons >= 2 ? 42 : undefined)
    assert.equal(data(s, 200).elevated, undefined)
  }
})

test('华彩六命：转移后自身不减层，队友首次获得华彩后才计擢升', () => {
  const s = scheduler(6, [cast('E', 0), swap(40)])
  assert.equal(data(s, 81), undefined)
  assert.equal(data(s, 82).elevated, 25)
  assert.equal(data(s, 200, self).stellarConduct, 90)
  assert.equal(data(s, 200, self).atkPct, 42)
  assert.equal(data(s, 200, self).elevated, 45)
  assert.equal(data(s, 1285, self), undefined)
})

test('华彩：返回前台暂停转移，退场沿原节拍继续；后台伤害不算切人', () => {
  const s = scheduler(0, [
    cast('E', 0), swap(40), cast('普攻', 100), swap(180), cast('倒影', 190),
  ])
  assert.equal(data(s, 82).stellarConduct, 15)
  assert.equal(data(s, 141).stellarConduct, 15)
  assert.equal(data(s, 200).stellarConduct, 30)
})

test('华彩：Q 首次召唤，已有倒影时只续时，特殊 E 不重置', () => {
  const q = scheduler(0, [cast('Q', 0), swap(160)])
  assert.equal(data(q, 0, self), undefined)
  assert.equal(data(q, 1, self).stellarConduct, 60)
  for (const recast of ['E', 'EE', '破晓终奏']) {
    const s = scheduler(0, [
      cast('E', 0), swap(40), cast('Q', 150), cast(recast, 320), swap(400),
    ])
    assert.equal(data(s, 141).stellarConduct, 30)
    assert.equal(data(s, 151).stellarConduct, 30)
    assert.equal(data(s, 343).stellarConduct, 30)
    assert.equal(data(s, 1285).stellarConduct, 60)
    assert.equal(data(s, 1413), undefined)
  }
})

test('华彩：普通 E 冷却中不重置，再次召唤时清空旧转移层', () => {
  const s = scheduler(2, [
    cast('E', 0), swap(40), cast('E', 600), cast('E', 930), swap(980),
  ])
  assert.equal(data(s, 623).stellarConduct, 90)
  assert.equal(data(s, 952).stellarConduct, 90)
  assert.equal(data(s, 953), undefined)
  assert.equal(data(s, 953, self).stellarConduct, 90)
  assert.equal(data(s, 1012).stellarConduct, 30)
})

test('华彩：未突破、未召唤或只用特殊 E 均无华彩', () => {
  assert.equal(data(scheduler(6, [cast('E', 0), swap(40)], 0), 200), undefined)
  assert.equal(data(scheduler(6, [cast('普攻', 0), swap(40)]), 200), undefined)
  assert.equal(data(scheduler(6, [cast('EE', 0), swap(80)]), 200), undefined)
})

test('华彩：多名队友共用转移进度，逆序与重复查询不串层', () => {
  const timeline = [cast('E', 0), swap(40), act('香菱', 'Q', 90)]
  const s = scheduler(0, timeline)
  const other = scheduler(6, timeline)
  assert.equal(data(s, 260, '香菱').stellarConduct, 60)
  assert.equal(data(other, 260).stellarConduct, 90)
  const old = data(s, 82)
  old.stellarConduct = 999
  assert.equal(data(s, 82).stellarConduct, 15)
  assert.equal(data(other, 82).stellarConduct, 30)
})

test('显式手法：保留动作参数与次数，未识别的角色分段由调用方处理', () => {
  const { list, unknown } = parseRotationSpec('奥黛塔:E+Q+E,七七:E+Q,桑多涅:重击[frames=181]x2,未分段')
  assert.deepEqual(list[0], { name: self, actions: ['E', 'Q', 'E'].map(action => ({ action, n: 1 })) })
  assert.deepEqual(list[2], { name: ally, actions: [{ action: '重击[frames=181]', n: 2 }] })
  assert.deepEqual(unknown, ['未分段'])
})

test('独立公式按命中时间读取华彩，直接调用与公式换算均不重复叠层', async () => {
  const s = scheduler(2, [
    { owner: self, act: 'E', at: 0 }, { owner: self, act: 'Q', at: 1 }, { owner: self, act: 'E', at: 2 },
    act('七七', 'E', 180), act('七七', 'Q', 240), act(ally, '重击', 300), act(ally, '重击', 360),
  ])
  assert.equal(s.odetteRecasts.has(120), true)
  assert.equal(data(s, 180), undefined)
  assert.equal(data(s, 240).stellarConduct, 30)
  assert.equal(data(s, 300).stellarConduct, 60)
  assert.equal(data(s, 360).stellarConduct, 90)
  const panel = { name: self, av: { cons: 2 } }
  const dynamic = async at => (await collectBuffs(panel, { scheduler: s, at })).buffs.filter(b => b.note?.includes('华彩'))
  assert.deepEqual((await dynamic(0.5)).map(b => b.value), [0.9, 0.42])
  assert.deepEqual(await dynamic(6), [])
  assert.deepEqual(await dynamic(undefined), [])
})

test('队伍时序：面板突破与白值传到逐击结算，普攻按实际转移时间吃到二命攻击力', async () => {
  const run = async promote => {
    const members = await membersFromPanels([self, '七七'].map((name, i) => ({
      name, av: { promote, cons: i ? 0 : 2, level: 90, elem: 'cryo' },
      attr: { atk: 1200, cpct: 0, cdmg: 0 }, white: { atk: i ? 500 : 800 },
    })))
    const rotation = parseRotation('奥黛塔E,七七普攻8,奥黛塔Q', members)
    return runTimeline({ members, rotation })
  }
  const { hits, errors } = await run(6)
  assert.deepEqual(errors, [])
  assert.deepEqual(hits.filter(h => h.owner === self).map(h => h.attr.atk), [1536, 1200, 1200, 1200, 1200])
  const sent = hits.filter(h => h.owner === '七七')
  assert.deepEqual(sent.map(h => h.huacaiStacks), [0, 0, 2, 2, 2, 4, 4, 6])
  assert.deepEqual(sent.map(h => h.attr.atk), [1200, 1200, 1270, 1270, 1270, 1340, 1340, 1410])
  assert.ok((await run(0)).hits.every(h => !h.huacaiStacks && h.attr.atk === 1200))
})

test('队伍时序：同帧先换人再转移，动作锁、未满足的条件及后台动作不改变节拍', async () => {
  const rotation = [
    { owner: self, at: 0, act: 'E', duration: 3, hits: [22, 23].map(f => ({ at: f / 60, mult: 1 })) },
    { owner: ally, at: 82 / 60, act: '普攻', hits: [82, 82, 141, 1284, 1285].map(f => ({ at: (f - 82) / 60, mult: 1 })) },
    { owner: self, at: 1.5, act: 'Q' },
    { owner: self, at: 2, act: '倒影', off: true },
    { owner: self, at: 4, act: 'Q', requires: () => false },
  ]
  const members = [self, ally].map(name => ({ name, cons: 2, attr: { atk: 1000 }, white: { atk: 500 } }))
  const { hits, errors } = await runTimeline({ members, rotation, duration: 22 })
  assert.deepEqual(errors, [])
  assert.deepEqual(hits.map(h => h.huacaiStacks), [0, 6, 2, 2, 4, 6, 0])
  assert.deepEqual(hits.map(h => h.attr.atk), [1000, 1210, 1070, 1070, 1140, 1210, 1000])
})

test('队伍时序：六命增伤和擢升只计入星烁伤害，无奥黛塔时不注入华彩', async () => {
  const member = { name: ally, attr: { atk: 1000 }, white: { atk: 500 }, element: '冰' }
  const odette = { ...member, name: self, cons: 6 }
  const attacks = ['stellarConduct', 'stellarSwirl', 'lunarBloom', 'superconduct', null].map(reaction => ({
    at: 1, reaction, mult: 1, u: 0, stellarStacks: 3, astralDirect: !!reaction && reaction !== 'superconduct',
  }))
  const turn = { owner: ally, at: 1, act: '普攻', hits: attacks }
  const base = await runTimeline({ members: [member], rotation: [turn], enemyRes: 0 })
  assert.ok(base.hits.every(h => !('huacaiStacks' in h) && h.attr.atk === 1000))
  const r = await runTimeline({ members: [member, odette], enemyRes: 0, rotation: [
    { owner: self, at: 0, act: 'E' }, turn,
  ] })
  assert.deepEqual(r.errors, [])
  assert.equal(r.hits.length, 5)
  const ratios = r.hits.map((h, i) => h.avg / base.hits[i].avg)
  const stellar = 1.07 * 1.30 * 1.25 // 白值 500 × 14%，星烁 +30%，队友擢升 +25%
  for (const [i, expected] of [stellar, stellar, 1.07, 1, 1.07].entries()) {
    assert.ok(Math.abs(ratios[i] - expected) < 1e-10, String(attacks[i].reaction))
  }
  assert.deepEqual(await runTimeline({ members: [member], rotation: [turn], enemyRes: 0 }), base)
})
