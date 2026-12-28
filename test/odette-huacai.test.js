import test from 'node:test'
import assert from 'node:assert/strict'
import { buildScheduler } from '../model/buffs.js'
import { parseRotationSpec, explicitTimeline } from '../model/axis.js'
import { collectBuffs } from '../model/dmg-independent.js'

const self = '奥黛塔'
const ally = '桑多涅'
const act = (char, action, frame) => ({ char, action, at: frame / 60 })
const cast = (action, frame) => act(self, action, frame)
const swap = frame => act(ally, '普攻', frame)

function scheduler (cons, timeline, promote = 6) {
  return buildScheduler(timeline, {
    [self]: { cons, av: { promote } },
    [ally]: { cons: 0 },
  })
}

function data (s, frame, who = ally) {
  const buffs = s.at(frame / 60, who).filter(b => b.title?.includes('华彩'))
  assert.ok(buffs.length <= 1, '华彩不能重复注入')
  return buffs[0]?.data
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

test('华彩：锁面板技能不重复冻结，逆序与重复查询不串层', () => {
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

test('显式手法也按时间转移；倒影不切人，重复动作按各自时刻查询', async () => {
  const { list } = parseRotationSpec('奥黛塔:E+Q+E,七七:E+Q,桑多涅:重击[frames=181]x2,奥黛塔:倒影')
  const { segs, timeline } = explicitTimeline(list, {}, () => 1)
  const s = scheduler(2, timeline)
  assert.deepEqual(segs.map(row => row[3]), [0, 1, 2, 3, 4, 5, 6, 7])
  assert.equal(timeline.length, 7)
  assert.equal(timeline.at(-1).action, '重击')
  assert.equal(s.odetteRecasts.has(120), true)
  assert.equal(data(s, 180), undefined)
  assert.equal(data(s, 240).stellarConduct, 30)
  assert.equal(data(s, 300).stellarConduct, 60)
  assert.equal(data(s, 360).stellarConduct, 90)
  const self = { name: '奥黛塔', av: { cons: 2 } }
  const dynamic = async at => (await collectBuffs(self, { scheduler: s, at })).buffs.filter(b => b.note?.includes('华彩'))
  assert.deepEqual((await dynamic(0.5)).map(b => b.value), [0.9, 0.42])
  assert.deepEqual(await dynamic(6), [])
  assert.deepEqual(await dynamic(undefined), [])
})
