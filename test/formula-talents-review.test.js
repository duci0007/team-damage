import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { calcHit, astralDirectHit, defenseZone, resistanceZone } from '../model/dmg-core.js'
import { collectBuffs, applyAll } from '../model/dmg-independent.js'
import { membersFromPanels, buildRotation, runTimeline } from '../model/axis-timeline.js'
import { talentDamage } from '../model/calc72.js'

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' ≠ ' + b)
const panel = (name = '胡桃', av = {}) => ({
  name, av: { level: 90, promote: 6, cons: 0, elem: 'pyro', ...av },
  attr: { atk: 1000, hp: 20000, def: 800, mastery: 0, cpct: 50, cdmg: 100, dmg: 0, recharge: 200 },
  white: { atk: 700, hp: 15000, def: 800 }, weapon: { type: 'polearm' },
})

test('本地时序与单技能共用有效天赋：original、数字、level_original及显示等级均一致', async () => {
  const talents = [
    { a: { original: 1 }, e: { original: 1 }, q: { original: 1 } },
    { a: 1, e: 1, q: 1 },
    { a: { level_original: 1 }, e: { level_original: 1 }, q: { level_original: 1 } },
    { a: { level: 1 }, e: { level: 4 }, q: { level: 1 } },
    { a: { level_current: 1 }, e: { level_current: 4 }, q: { level_current: 1 } },
  ]
  for (const talent of talents) {
    const [m] = await membersFromPanels([panel('胡桃', { cons: 3, talent })])
    close(m.multOf('普攻').mult, talentDamage('胡桃', '普通攻击', '一段伤害', 1).mult)
    close(m.infusion.atk, 20000 * talentDamage('胡桃', '元素战技', '攻击力提高', 4).mult)
  }
  const [m] = await membersFromPanels([panel('胡桃', { cons: 3, originalTalent: { a: 1, e: 1, q: 1 } })])
  close(m.multOf('普攻').mult, 0.469)
  const [override] = await membersFromPanels([panel('胡桃', { talent: talents[0] })], { talentLv: { a: 10 } })
  close(override.multOf('普攻').mult, talentDamage('胡桃', '普通攻击', '一段伤害', 10).mult)
})

test('129角色／形态本地时序：原始等级与含自身命座的显示等级生成相同招式', async () => {
  const profiles = JSON.parse(fs.readFileSync(new URL('../data/character-talent-levels.json', import.meta.url))).characters
  for (const [id, p] of Object.entries(profiles)) for (const cons of [0, p.maxConstellation]) for (const lv of [1, 10]) {
    const original = Object.fromEntries(['a', 'e', 'q'].map(k => [k, { original: lv }]))
    const shown = Object.fromEntries(['a', 'e', 'q'].map(k => [k, { level: lv + (p.constellations[k] > 0 && cons >= p.constellations[k] ? 3 : 0) }]))
    const [a, b] = await membersFromPanels([panel(p.names[0], { cons, talent: original }), panel(p.names[0], { cons, talent: shown })])
    assert.deepEqual(a.segments, b.segments, id + ' C' + cons + ' LV' + lv)
    assert.deepEqual(a.infusion, b.infusion, id)
  }
})

test('胡桃与雷电A4：60/60未解锁，60/70才解锁；缺突破字段按等级下界推断', async () => {
  for (const name of ['胡桃', '雷电将军', '桑多涅']) {
    const key = name === '胡桃' ? 'dmg' : name === '雷电将军' ? 'dmgFromRecharge' : 'masteryFromAtk'
    for (const [av, expected] of [
      [{ level: 20, promote: 0 }, false], [{ level: 60, promote: 3 }, false],
      [{ level: 60, promote: 4 }, true], [{ level: 60 }, false], [{ level: 61 }, true], [{ level: 90 }, true],
    ]) {
      const p = panel(name, av)
      if (!Object.hasOwn(av, 'promote')) delete p.av.promote
      const r = await collectBuffs(p, { cond: { halfBlood: true } })
      assert.equal(r.buffs.some(b => b.key === key), expected, name + ' ' + JSON.stringify(av))
    }
  }
  const r = await collectBuffs(panel('雷电将军', { level: 20, promote: 0, cons: 2 }))
  assert.equal(r.buffs.find(b => b.key === 'burstIgnoreDef')?.value, 0.6, '命座不随A4门槛被关掉')
})

test('雷电A4转换只使用超过100%的充能部分', async () => {
  const p = panel('雷电将军')
  const { buffs } = await collectBuffs(p)
  for (const [recharge, expected] of [[90, 0], [100, 0], [250, 60]]) {
    const r = applyAll({ ...p, attr: { ...p.attr, recharge } }, buffs)
    close(r.attr.dmg, expected)
  }
})

test('暴击模式选取实际dmg，不改变avg期望；普通、增幅、激化与星月直伤一致', () => {
  const opts = { mult: 2, attr: { atk: 1000, cpct: 50, cdmg: 100, mastery: 300 }, enemyRes: 0 }
  const cases = [
    [calcHit, {}], [calcHit, { elem: 'pyro', reaction: 'melt' }],
    [calcHit, { elem: 'electro', reaction: 'aggravate' }],
    [astralDirectHit, { reaction: 'lunarCharged' }],
    [calcHit, { reaction: 'lunarCharged', astralDirect: true }],
  ]
  for (const [calc, extra] of cases) for (const [critMode, field] of [['crit', 'crit'], ['nocrit', 'nocrit'], ['expect', 'avg']]) {
    const r = calc({ ...opts, ...extra, critMode })
    close(r.dmg, r[field]); close(r.avg, r.nocrit * 1.5)
  }
  for (const critMode of ['crit', 'expect', 'nocrit']) {
    const r = calcHit({ ...opts, reaction: 'overloaded', critMode })
    close(r.dmg, r.avg); close(r.crit, r.avg)
  }
})

test('防御与抗性区独立复算：等级差、减防乘无视防御、负抗与高抗', () => {
  close(defenseZone(90, 103), 190 / 393)
  close(defenseZone(90, 103, 0.6, 0.3), 190 / (190 + 203 * 0.4 * 0.7))
  for (const [res, red, expected] of [[0.1, 0.4, 1.15], [0.1, 0, 0.9], [0.75, 0, 0.25], [1, 0, 0.2]]) close(resistanceZone(res, red), expected)
  const r = calcHit({ mult: 2, attr: { atk: 1000, dmg: 50, cpct: 50, cdmg: 100, mastery: 300 }, elem: 'pyro', reaction: 'melt' })
  close(r.avg, 2000 * 1.5 * 1.5 * 190 / 393 * 0.9 * 2 * (1 + 2.78 * 300 / 1700))
})

test('本地时序保留未收录天赋／装备警告，不把不完整机制静默展示为全量结果', async () => {
  const p = panel('夜兰', { elem: 'hydro' })
  p.warnings = ['测试面板说明']
  const members = await membersFromPanels([p])
  const r = await runTimeline({ members, rotation: buildRotation([{ owner: '夜兰', act: 'E' }], members) })
  assert.ok(r.warnings.some(w => /夜兰.*天赋.*未收录/.test(w)))
  assert.ok(r.warnings.some(w => w.includes('测试面板说明')))
  const known = await collectBuffs(panel())
  assert.ok(known.warnings.some(w => w.includes('不代表完整机制')))
})
