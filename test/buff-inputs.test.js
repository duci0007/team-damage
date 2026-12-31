import test from 'node:test'
import assert from 'node:assert/strict'
import { applyBuffs, parseWeaponSkill } from '../model/buff-parse.js'
import { applyAll, calcCharDamage } from '../model/dmg-independent.js'
import { membersFromPanels, runTimeline } from '../model/axis-timeline.js'

const attr = { atk: 1000, hp: 20000, def: 800, mastery: 100, cpct: 50, cdmg: 100, dmg: 20, recharge: 200 }
const white = { atk: 700, hp: 15000, def: 700 }
const wrapped = values => Object.fromEntries(Object.entries(values).map(([k, v], i) => [k, i % 2 ? { value: v } : { total: v, value: v + 1 }]))
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b)
const panel = values => ({ name: '胡桃', av: { level: 90, promote: 6, cons: 0, elem: 'pyro' }, attr: values, white, weapon: { type: 'polearm' } })

test('增益入口：对象式total/value属性与数值面板一致，输入对象不被修改', () => {
  const buffs = [{ key: 'atkPct', value: 0.25 }, { key: 'hpPct', value: 0.25 }, { key: 'cpct', value: 0.15 }, { key: 'mastery', value: 50 }]
  const ctx = { whiteAtk: 700, whiteHp: 15000 }
  const input = wrapped(attr), before = structuredClone(input)
  assert.deepEqual(applyBuffs(input, ctx, buffs).attr, applyBuffs(attr, ctx, buffs).attr)
  assert.deepEqual(input, before)
})

test('属性转化：对象式面板先取数值再按生命、攻击、充能计算', () => {
  const buffs = [{ key: 'atkFromHp', value: 0.05, cap: 2800 }, { key: 'masteryFromAtk', value: 0.08, cap: 160 }, { key: 'dmgFromRecharge', value: 0.4 }]
  assert.deepEqual(applyAll(panel(wrapped(attr)), buffs).attr, applyAll(panel(attr), buffs).attr)
})

test('文本解析的生命转精通保留目标字段，不被当作生命转攻击', () => {
  const { buffs } = parseWeaponSkill('基于角色生命值上限的1%，获得元素精通加成')
  assert.equal(buffs.length, 1)
  assert.equal(buffs[0].to, 'mastery')
  const result = applyAll(panel(attr), buffs, { trustPanel: false })
  near(result.attr.atk, 1000)
  near(result.attr.mastery, 300)
})

test('通用转化目标与applyBuffs一致，固定角色生命转攻击仍保留上限', () => {
  for (const to of ['atk', 'hp', 'def', 'mastery']) {
    const buffs = [{ key: 'atkFromHp', from: 'hp', to, value: 0.01, source: 'weapon' }]
    assert.deepEqual(applyAll(panel(attr), buffs, { trustPanel: false }).attr, applyBuffs(attr, {}, buffs).attr, to)
  }
  near(applyAll(panel(attr), [{ key: 'atkFromHp', value: 0.5, cap: 2800 }]).attr.atk, 3800)
})

test('叠层增伤只接受0到上限之间的整数层数，不产生负增伤或无限增伤', () => {
  const buffs = [{ key: 'dmg', value: 0.06, maxStacks: 5 }]
  for (const [stacks, expected] of [[undefined, 20], [0, 20], [3, 38], [5, 50], [99, 50], [-2, 20], [2.9, 32], [Infinity, 20], [NaN, 20]]) {
    near(applyBuffs(attr, { cond: { stacks } }, buffs).attr.dmg, expected)
  }
})

test('面板去重：动态叠层被动不作为常驻属性跳过，常驻武器攻击仍跳过', () => {
  const { buffs } = parseWeaponSkill('造成的伤害提升6%，最多叠加5层。攻击力提高20%')
  const result = applyAll(panel(attr), buffs, { cond: { stacks: 3 } })
  near(result.attr.dmg, 38)
  near(result.attr.atk, 1000)
  assert.equal(result.applied.length, 1)
})

test('文本叠层仅修饰所属分句，不把另一条常驻增伤变为同层数被动', () => {
  const { buffs } = parseWeaponSkill('造成的伤害提升6%，最多叠加5层。造成的伤害提升10%')
  assert.equal(buffs[0].maxStacks, 5)
  assert.equal(buffs[1].maxStacks, undefined)
  near(applyBuffs(attr, { cond: { stacks: 3 } }, buffs).attr.dmg, 48)
})

test('条件叠层同时检查条件与层数，不把每层增益当成固定一层', () => {
  const { buffs } = parseWeaponSkill('施放元素战技后，造成的伤害提升6%，最多叠加5层')
  near(applyBuffs(attr, { cond: { afterSkill: true, stacks: 3 } }, buffs).attr.dmg, 38)
  near(applyBuffs(attr, { cond: { afterSkill: false, stacks: 3 } }, buffs).attr.dmg, 20)
})

test('本地离散时序接受对象式面板，动态增益与命中记录保持数值', async () => {
  const run = values => runTimeline({ duration: 2, members: [{ name: '测试', attr: values, level: 90, element: '火', white }],
    buffs: [{ owner: '测试', at: 0, duration: 2, data: { cpct: 0.1 } }],
    rotation: [{ owner: '测试', at: 0, duration: 1, hits: [{ at: 0.5, mult: 1, elem: '火', u: 0 }] }] })
  const a = await run(attr), b = await run(wrapped(attr))
  near(a.total, b.total)
  assert.deepEqual(a.hits[0].attr, b.hits[0].attr)
})

test('面板入口至单技能与胡桃开E时序：数值／对象格式结果一致', async () => {
  const avatar = values => ({ level: 90, promote: 6, cons: 0, elem: 'pyro', attr: { ...values, atkBase: 700, hpBase: 15000, defBase: 700 }, weapon: { type: 'polearm' } })
  const a = await calcCharDamage('test', '胡桃', { avatarOverride: avatar(attr) })
  const b = await calcCharDamage('test', '胡桃', { avatarOverride: avatar(wrapped(attr)) })
  near(a.total, b.total)
  const [ma, mb] = await membersFromPanels([panel(attr), panel(wrapped(attr))])
  near(ma.infusion.atk, mb.infusion.atk)
})
