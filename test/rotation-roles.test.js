import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CHAR_MODES, rotationFor, flexibleDpsAssignments, enumerateOrders,
  buildAutoRotation, isHealer, isSnapshotChar,
} from '../model/rotations.js'
import { actionToGcsim } from '../model/axis-gcsim.js'

const frames = {
  米提亚: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 50 }, charge: { animation: 70 } } },
  达妮卡: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 } } },
  安娜丝塔夏: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 } } },
  瓦列里: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 } } },
  芙宁娜: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 } } },
  香菱: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 } } },
  班尼特: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 } } },
  行秋: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 } } },
  珊瑚宫心海: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 } } },
  胡桃: { actions: { attack: { animation: 40 }, skill: { animation: 45 }, burst: { animation: 60 }, charge: { animation: 70 }, jump: { animation: 20 } } },
}

test('dual-mode characters have separate dps and support rotations', () => {
  assert.ok(CHAR_MODES['米提亚'].dps && CHAR_MODES['米提亚'].support)
  const dps = rotationFor('米提亚', ['米提亚', '达妮卡'], { mode: 'dps' })
  const sup = rotationFor('米提亚', ['米提亚', '达妮卡'], { mode: 'support' })
  assert.equal(dps.role, 'dps')
  assert.match(dps.preOpen, /长按/)
  assert.equal(sup.role, 'sub')
  assert.match(sup.open, /E短按\[hold=0\]/)
  assert.equal(sup.pre, false)
  assert.equal(actionToGcsim(sup.open.split(',')[0]), 'skill[hold=0]')
  // 达妮卡：主C站场普攻循环；辅助先手放锚 + 后续护持之志 Q
  const danicaDps = rotationFor('达妮卡', ['达妮卡'], { mode: 'dps' })
  const danicaSup = rotationFor('达妮卡', ['达妮卡'], { mode: 'support' })
  assert.equal(danicaDps.role, 'dps')
  assert.match(danicaDps.loop, /普攻/)
  assert.equal(danicaSup.role, 'sub')
  assert.equal(danicaSup.pre, true)
  assert.equal(danicaSup.preOpen, 'E')
})

test('flexible DPS assignment: fixed main C forces flex to support; otherwise higher cons wins; tie enumerates', () => {
  const withFixed = flexibleDpsAssignments(['米提亚', '安娜丝塔夏', '达妮卡', '瓦列里'], { consMap: { 米提亚: 6, 安娜丝塔夏: 5 } })
  assert.equal(withFixed.length, 1)
  assert.equal(withFixed[0].mainDps, '米提亚')
  assert.equal(withFixed[0].modes['米提亚'], 'dps')
  assert.equal(withFixed[0].modes['安娜丝塔夏'], 'support')
  assert.equal(withFixed[0].modes['达妮卡'], 'support')

  const higher = flexibleDpsAssignments(['米提亚', '达妮卡'], { consMap: { 米提亚: 0, 达妮卡: 6 } })
  assert.equal(higher.length, 1)
  assert.equal(higher[0].mainDps, '达妮卡')
  assert.equal(higher[0].modes['米提亚'], 'support')

  const tie = flexibleDpsAssignments(['米提亚', '达妮卡'], { consMap: { 米提亚: 2, 达妮卡: 2 } })
  assert.equal(tie.length, 2)
  assert.deepEqual(tie.map(a => a.mainDps).sort(), ['米提亚', '达妮卡'].sort())
  for (const a of tie) {
    assert.equal(a.modes[a.mainDps], 'dps')
    const other = a.mainDps === '米提亚' ? '达妮卡' : '米提亚'
    assert.equal(a.modes[other], 'support')
  }

  const plain = flexibleDpsAssignments(['胡桃', '行秋', '芙宁娜', '珊瑚宫心海'])
  assert.equal(plain[0].mainDps, '胡桃')
})

test('order constraints: Furina before healer, snapshot chars after supports', () => {
  assert.ok(isHealer('珊瑚宫心海'))
  assert.ok(isSnapshotChar('香菱'))
  // 芙宁娜 + 心海：芙宁娜必须在心海之前
  const fOrders = enumerateOrders(['胡桃', '芙宁娜', '珊瑚宫心海', '行秋'])
  assert.ok(fOrders.length > 0)
  for (const o of fOrders) assert.ok(o.indexOf('芙宁娜') < o.indexOf('珊瑚宫心海'), `bad order ${o.join('→')}`)
  // 香菱（锁面板）必须排在所有 support 之后
  const xOrders = enumerateOrders(['胡桃', '香菱', '班尼特', '行秋'])
  assert.ok(xOrders.length > 0)
  for (const o of xOrders) {
    assert.ok(o.indexOf('香菱') > o.indexOf('班尼特'), `bad order ${o.join('→')}`)
  }
})

test('buildAutoRotation honors modes, mainDps and preOrder', () => {
  const dpsAuto = buildAutoRotation(['米提亚', '达妮卡', '安娜丝塔夏', '瓦列里'], frames, {
    modes: { 米提亚: 'dps', 达妮卡: 'support', 安娜丝塔夏: 'support' },
    mainDps: '米提亚',
    preOrder: ['达妮卡', '米提亚'],
    maxDuration: 30,
  })
  const preSeq = dpsAuto.timeline.filter(s => /^E/.test(s.action)).slice(0, 2).map(s => s.char)
  assert.deepEqual(preSeq, ['达妮卡', '米提亚'])
  // 主C 必须在最后站场
  const order = dpsAuto.order
  assert.equal(order[order.length - 1], '米提亚')

  const supAuto = buildAutoRotation(['米提亚', '达妮卡', '安娜丝塔夏', '瓦列里'], frames, {
    modes: { 米提亚: 'support', 达妮卡: 'dps', 安娜丝塔夏: 'support' },
    mainDps: '达妮卡',
    maxDuration: 30,
  })
  assert.equal(supAuto.order[supAuto.order.length - 1], '达妮卡')
  // 米提亚辅助用短 E（skill[hold=0] 对应 E短按），不能打长按
  const mityaActs = supAuto.timeline.filter(s => s.char === '米提亚').map(s => s.action)
  assert.ok(mityaActs.some(a => /短按/.test(a)))
  assert.ok(!mityaActs.some(a => /长按/.test(a)))
})
