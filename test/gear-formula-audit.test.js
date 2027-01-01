import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { applyBuffs, parseResonance, parseSetBonus, parseWeaponSkill } from '../model/buff-parse.js'
import { applyAll, calcCharDamage, loadPanel } from '../model/dmg-independent.js'
import { TimelineSim } from '../model/timeline.js'
import { FROZEN_KEY, resolveReaction } from '../model/element.js'
import { calcHit } from '../model/dmg-core.js'
import { membersFromPanels } from '../model/axis-timeline.js'

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b)
const baseAttr = { atk: 1000, hp: 20000, def: 800, mastery: 100, cpct: 50, cdmg: 100, dmg: 20, recharge: 100 }
const white = { atk: 700, hp: 15000, def: 700 }
const panel = (elem = 'pyro', attr = baseAttr, weaponType = 'sword') => ({
  name: '测试', av: { level: 90, promote: 6, cons: 0, elem },
  attr, white, weapon: { type: weaponType },
})

function weaponText (name) {
  const data = JSON.parse(fs.readFileSync(new URL('../data/calc73/weapons.json', import.meta.url), 'utf8'))
  for (const type of Object.values(data.types)) {
    if (type.weapons?.[name]) return type.weapons[name].skill || ''
  }
  throw new Error('missing weapon ' + name)
}

function ayakaAvatar (weapon) {
  return {
    level: 90, promote: 6, cons: 0, elem: 'cryo',
    attr: {
      atk: 2000, hp: 15000, def: 800, mastery: 0, cpct: 50, cdmg: 100, dmg: 20, recharge: 100,
      atkBase: 1000, hpBase: 12000, defBase: 700,
    },
    weapon: { name: weapon, type: 'sword', affix: 1, level: 90 },
  }
}

function bowAvatar (weapon) {
  return {
    level: 90, promote: 6, cons: 0, elem: 'hydro',
    attr: {
      atk: 1800, hp: 15000, def: 700, mastery: 100, cpct: 50, cdmg: 100, dmg: 20, recharge: 150,
      atkBase: 900, hpBase: 12000, defBase: 600,
    },
    weapon: { name: weapon, type: 'bow', affix: 1, level: 90 },
  }
}

test('元素精通按点数解析，括号档位不丢效果', () => {
  const plain = parseWeaponSkill('元素精通提升60/75/90/105/120点', 5)
  assert.equal(plain.buffs[0].key, 'mastery')
  assert.equal(plain.buffs[0].value, 120)
  near(applyBuffs({ mastery: 100 }, {}, plain.buffs).attr.mastery, 220)

  const bracketed = parseWeaponSkill('元素精通提升（60/75/90/105/120）点', 3)
  assert.equal(bracketed.buffs[0].value, 90)
  near(applyBuffs({ mastery: 100 }, {}, bracketed.buffs).attr.mastery, 190)
})

test('招式限定增伤与暴击只进入对应招式，不写入全局面板', async () => {
  const black = await calcCharDamage('t', '神里绫华', { avatarOverride: ayakaAvatar('黑剑') })
  near(black.attr.dmg, 20)
  near(black.skills.find(s => s.block === '普通攻击' && /重击/.test(s.label)).zones.dmg, 1.4)
  near(black.skills.find(s => s.block === '普通攻击' && !/重击/.test(s.label)).zones.dmg, 1.4)
  near(black.skills.find(s => s.block === '元素战技').zones.dmg, 1.2)
  near(black.skills.find(s => s.block === '元素爆发').zones.dmg, 1.2)

  const wolf = await calcCharDamage('t', '神里绫华', { avatarOverride: ayakaAvatar('狼牙') })
  near(wolf.skills.find(s => s.block === '普通攻击').zones.dmg, 1.2)
  near(wolf.skills.find(s => s.block === '元素战技').zones.dmg, 1.36)
  near(wolf.skills.find(s => s.block === '元素爆发').zones.dmg, 1.36)

  const shielded = await calcCharDamage('t', '神里绫华', { avatarOverride: ayakaAvatar('厄水之祸'), shielded: true })
  near(shielded.skills.find(s => s.block === '普通攻击' && /重击/.test(s.label)).zones.crit, 1.58)
  near(shielded.skills.find(s => s.block === '元素战技').zones.crit, 1.5)
  const unshielded = await calcCharDamage('t', '神里绫华', { avatarOverride: ayakaAvatar('厄水之祸'), shielded: false })
  near(unshielded.skills.find(s => s.block === '普通攻击' && /重击/.test(s.label)).zones.crit, 1.5)
  near(unshielded.skills.find(s => s.block === '普通攻击' && /重击/.test(s.label)).zones.dmg, 1.2)
})

test('有乐御簾切：限定增伤不被面板去重跳过，常驻防御仍按面板去重', async () => {
  const r = await calcCharDamage('t', '神里绫华', { avatarOverride: ayakaAvatar('有乐御簾切') })
  near(r.skills.find(s => s.block === '普通攻击' && /一段/.test(s.label)).zones.dmg, 1.36)
  near(r.skills.find(s => s.block === '元素战技').zones.dmg, 1.44)
  near(r.attr.def, 800)
  near(r.attr.dmg, 20)
})

test('元素限定2件套只对匹配元素生效并给出告警', () => {
  const pyroSet = parseSetBonus('炽烈的炎之魔女', 2)
  const anemoSet = parseSetBonus('翠绿之影', 2)
  assert.equal(pyroSet.buffs[0].element, 'pyro')
  assert.equal(anemoSet.buffs[0].element, 'anemo')
  near(applyAll(panel('pyro'), pyroSet.buffs, { trustPanel: false }).attr.dmg, 35)
  const mismatch = applyAll(panel('hydro'), pyroSet.buffs, { trustPanel: false })
  near(mismatch.attr.dmg, 20)
  assert.ok(mismatch.warnings.some(w => /元素不匹配/.test(w)))
})

test('遥天4件套与肇史4件套不再伪造未建模效果', () => {
  const yaotian = parseSetBonus('遥天奉翠华引', 4)
  assert.deepEqual(yaotian.buffs.map(b => b.key), ['recharge'])
  near(yaotian.buffs[0].value, 0.2)
  assert.ok(yaotian.unparsed.some(w => /4件套/.test(w)))
  assert.equal(parseSetBonus('遥天奉翠华引', 2).unparsed.length, 0)

  const zhaoshi = parseSetBonus('肇史之遗', 4)
  assert.deepEqual(zhaoshi.buffs.map(b => b.key), ['atkPct'])
  assert.ok(zhaoshi.unparsed.some(w => /4件套/.test(w)))
  assert.equal(zhaoshi.buffs.some(b => b.key === 'cpct'), false)
})

test('双草共鸣：基础50精通保留，反应后的30精通需条件', () => {
  const { buffs } = parseResonance(['草', '草', '水', '水'])
  assert.equal(buffs.find(b => b.value === 50).cond, undefined)
  assert.equal(buffs.find(b => b.value === 30).cond, 'dendroReaction')

  const off = applyBuffs({ mastery: 100 }, {}, buffs)
  near(off.attr.mastery, 150)
  assert.ok(off.skipped.some(s => s.cond === 'dendroReaction'))
  const on = applyBuffs({ mastery: 100 }, { cond: { dendroReaction: true } }, buffs)
  near(on.attr.mastery, 180)
})

test('双岩共鸣：护盾庇护下15%增伤需条件', () => {
  const { buffs } = parseResonance(['岩', '岩', '火', '水'])
  const dmg = buffs.find(b => b.key === 'dmg')
  assert.equal(dmg.value, 0.15)
  assert.equal(dmg.cond, 'shielded')
  near(applyBuffs({ dmg: 20 }, { cond: { shielded: true } }, [dmg]).attr.dmg, 35)
  near(applyBuffs({ dmg: 20 }, {}, [dmg]).attr.dmg, 20)
})

test('动态缩放、封顶和反应限定增伤不再冒充常驻全伤', () => {
  for (const name of ['恶王丸', '曚云之月', '断浪长鳍', '木棉之环', '冲浪时光', '悬黎千钧']) {
    const r = parseWeaponSkill(weaponText(name), 1)
    assert.equal(r.buffs.some(b => b.key === 'dmg'), false, name)
    assert.ok(r.unparsed.length > 0, name)
  }
  const tulaytullah = parseWeaponSkill(weaponText('图莱杜拉的回忆'), 1)
  assert.ok(tulaytullah.buffs.every(b => b.cond), '图莱杜拉的不稳定增伤都必须有条件')

  for (const name of ['纺夜天镜', '乌髓孑灯', '银昼']) {
    const r = parseWeaponSkill(weaponText(name), 1)
    assert.equal(r.buffs.some(b => /反应/.test(b.note) && ['dmg', 'cpct', 'cdmg'].includes(b.key)), false, name)
    assert.ok(r.unparsed.some(w => /反应/.test(w)), name)
  }
})

test('条件、叠层与复合属性：白影剑同时攻击和防御，厄水需护盾，狼牙需命中', () => {
  const white2 = parseWeaponSkill(weaponText('白影剑'), 5)
  const keys = white2.buffs.map(b => b.key).sort()
  assert.deepEqual(keys, ['atkPct', 'defPct'])
  assert.ok(white2.buffs.every(b => b.cond === 'weaponTrigger' && b.maxStacks === 4 && b.value === 0.12))

  const eshu = parseWeaponSkill(weaponText('厄水之祸'), 1)
  assert.ok(eshu.buffs.length === 2 && eshu.buffs.every(b => b.cond === 'shielded'))
  assert.ok(eshu.buffs.every(b => b.scope.includes('normal') && b.scope.includes('charged')))

  const wolf = parseWeaponSkill(weaponText('狼牙'), 1)
  const skillCrit = wolf.buffs.find(b => b.key === 'cpct' && b.scope.includes('skill'))
  assert.equal(skillCrit.cond, 'skillHit')
  assert.equal(skillCrit.maxStacks, 4)
})

test('暴击伤害文本不误加暴击率；队友专属攻击力不套给装备者', () => {
  for (const name of ['苍耀', '黑蚀', '溢彩心念']) {
    const parsed = parseWeaponSkill(weaponText(name), 1)
    assert.ok(parsed.buffs.some(b => b.key === 'cdmg'), name)
    assert.equal(parsed.buffs.some(b => b.key === 'cpct'), false, name)
  }
  const black = parseWeaponSkill(weaponText('黑蚀'), 1)
  const atk = black.buffs.filter(b => b.key === 'atkPct')
  assert.equal(atk.length, 1)
  near(atk[0].value, 0.20)
  assert.equal(atk[0].cond, 'burstHit')
})

test('反应转化叠层保留上限，按实际层数缩放', () => {
  const red = parseWeaponSkill(weaponText('赤沙之杖'), 1)
  const stacked = red.buffs.find(b => b.cond === 'skillHit')
  assert.equal(stacked.maxStacks, 3)
  const result = applyAll(panel('geo', baseAttr, 'polearm'), red.buffs, {
    trustPanel: true, cond: { skillHit: true, stacks: 2 },
  })
  near(result.attr.atk, 1000 + 100 * 0.28 * 2)
})

test('若水按周围存在敌人生效，不被误判为后台条件', async () => {
  const parsed = parseWeaponSkill(weaponText('若水'), 1)
  const dmg = parsed.buffs.find(b => b.key === 'dmg')
  assert.equal(dmg.cond, 'enemyNearby')
  const on = applyAll(panel('hydro', baseAttr, 'bow'), parsed.buffs, { trustPanel: true, cond: { enemyNearby: true } })
  near(on.attr.dmg, 40)
  const off = applyAll(panel('hydro', baseAttr, 'bow'), parsed.buffs, { trustPanel: true, cond: { enemyNearby: false } })
  near(off.attr.dmg, 20)

  const local = await calcCharDamage('t', '夜兰', { avatarOverride: bowAvatar('若水') })
  near(local.skills.find(s => s.slot === 'e').zones.dmg, 1.4)
  const noNearby = await calcCharDamage('t', '夜兰', { avatarOverride: bowAvatar('若水'), enemyNearby: false })
  near(noNearby.skills.find(s => s.slot === 'e').zones.dmg, 1.2)
})

test('对处于元素影响下敌人的增伤按命中前附着逐击生效', async () => {
  const parsed = parseWeaponSkill(weaponText('匣里龙吟'), 1)
  assert.equal(parsed.buffs[0].cond, 'enemyElementalAura')
  assert.deepEqual(parsed.buffs[0].enemyElements, ['pyro', 'electro'])

  const loaded = await loadPanel('t', '神里绫华', ayakaAvatar('匣里龙吟'))
  const [member] = await membersFromPanels([loaded])
  near(member.attr.dmg, 20)
  assert.deepEqual(member.enemyAuraDmg, [{ elements: ['pyro', 'electro'], value: 0.2 }])

  const run = aura => {
    const sim = new TimelineSim({ duration: 1, enemyRes: 0, chars: [member] })
    sim.useDamageCalc(calcHit).useReaction(resolveReaction)
    if (aura) sim.auras.attach(aura, 10, 0)
    sim.addAction({ owner: '神里绫华', at: 0, duration: 0.8, name: 'E', hits: [{ at: 0.1, label: 'E', mult: 1, elem: '冰', u: 0 }] })
    return sim.run().hits[0].avg
  }
  const base = run(null)
  near(run('electro') / base, 1.4 / 1.2)
  near(run('hydro'), base)
})

test('条件词与套装修正句不被解析成无条件常驻增伤', () => {
  const lie = parseWeaponSkill(weaponText('匣里灭辰'), 1)
  assert.equal(lie.buffs[0].cond, 'enemyElementalAura')
  assert.deepEqual(lie.buffs[0].enemyElements, ['hydro', 'pyro'])

  const zai = parseWeaponSkill(weaponText('灾悔'), 1)
  assert.equal(zai.buffs.some(b => b.key === 'dmg' && b.value === 0.75), false)
  assert.ok(zai.unparsed.some(u => /魔导/.test(u)))

  const chi = parseWeaponSkill(weaponText('赤月之形'), 1)
  assert.equal(chi.buffs.find(b => b.value === 0.24).cond, 'highLifeBond')

  const lance = parseWeaponSkill(weaponText('黑缨枪'), 1)
  assert.equal(lance.buffs[0].cond, 'slimeEnemy')

  const slingshot = parseWeaponSkill(weaponText('弹弓'), 1)
  assert.equal(slingshot.buffs[0].cond, 'fastHit')
  const jade = parseWeaponSkill(weaponText('甲级宝珏'), 1)
  assert.equal(jade.buffs[0].cond, 'afterKill')
})

test('常用输出套装：限定增伤按招式、武器类型与条件生效', async () => {
  const glad = parseSetBonus('角斗士的终幕礼', 4)
  const sword = applyAll(panel(), glad.buffs, { trustPanel: true })
  assert.equal(sword.extra.scoped.find(b => b.scope.includes('normal'))?.value, 0.35)
  assert.equal(sword.attr.atk, baseAttr.atk, '2件套攻击力按面板去重')
  const bow = applyAll(panel('pyro', baseAttr, 'bow'), glad.buffs, { trustPanel: true })
  assert.equal(bow.extra.scoped.some(b => b.value === 0.35), false)
  assert.ok(bow.warnings.some(w => /武器类型不匹配/.test(w)))

  const wanderer = parseSetBonus('流浪大地的乐团', 4)
  assert.equal(applyAll(panel('pyro', baseAttr, 'bow'), wanderer.buffs, { trustPanel: true })
    .extra.scoped.find(b => b.scope.includes('charged'))?.value, 0.35)
  const catalystOnSword = applyAll(panel(), wanderer.buffs, { trustPanel: true })
  assert.equal(catalystOnSword.extra.scoped.some(b => b.value === 0.35), false)

  const noblesse = parseSetBonus('昔日宗室之仪', 4)
  assert.equal(applyAll(panel(), noblesse.buffs, { trustPanel: true })
    .extra.scoped.find(b => b.scope.includes('burst'))?.value, 0.2)
  assert.ok(noblesse.unparsed.some(w => /4件套/.test(w)))

  const troupe = parseSetBonus('黄金剧团', 4)
  const onField = applyAll(panel(), troupe.buffs, { trustPanel: true })
  const fieldSkill = onField.extra.scoped.filter(b => b.key === 'dmg' && b.scope.includes('skill'))
    .reduce((sum, b) => sum + b.value, 0)
  near(fieldSkill, 0.45)
  const offField = applyAll(panel(), troupe.buffs, { trustPanel: true, cond: { offField: true } })
  const offSkill = offField.extra.scoped.filter(b => b.key === 'dmg' && b.scope.includes('skill'))
    .reduce((sum, b) => sum + b.value, 0)
  near(offSkill, 0.70)

  const hunter = parseSetBonus('逐影猎人', 4)
  const hunterOn = applyAll(panel(), hunter.buffs, { trustPanel: true, cond: { hpChange: true, stacks: 3 } })
  near(hunterOn.attr.cpct, 50 + 36)
  const hunterOff = applyAll(panel(), hunter.buffs, { trustPanel: true })
  near(hunterOff.attr.cpct, 50)
  assert.equal(hunterOff.extra.scoped.find(b => b.scope.includes('charged'))?.value, 0.15)

  for (const [name, cond, expected] of [
    ['沉沦之心', { afterSkill: true }, 0.30],
    ['逆飞的流星', { shielded: true }, 0.40],
  ]) {
    const set = parseSetBonus(name, 4)
    const on = applyAll(panel(), set.buffs, { trustPanel: true, cond })
    near(on.extra.scoped.find(b => b.scope.includes('normal'))?.value, expected)
    const off = applyAll(panel(), set.buffs, { trustPanel: true })
    assert.equal(off.extra.scoped.some(b => b.value === expected), false)
  }

  const blizzard = parseSetBonus('冰风迷途的勇士', 4)
  assert.equal(blizzard.unparsed.length, 0)
  const cryoOn = applyAll(panel('cryo'), blizzard.buffs, { trustPanel: true, cond: { enemyCryoOrFrozen: true } })
  near(cryoOn.attr.cpct, 50 + 20)
  const frozenOn = applyAll(panel('cryo'), blizzard.buffs, {
    trustPanel: true, cond: { enemyCryoOrFrozen: true, enemyFrozen: true },
  })
  near(frozenOn.attr.cpct, 50 + 40)

  const frozenSkill = await calcCharDamage('t', '神里绫华', {
    avatarOverride: {
      ...ayakaAvatar('黑剑'),
      artis: { sets: { '冰风迷途的勇士': 4 } },
    },
    enemyFrozen: true,
  })
  near(frozenSkill.attr.cpct, 50 + 40)

  for (const name of ['如雷的盛怒', '深林的记忆']) {
    const set = parseSetBonus(name, 4)
    assert.ok(set.unparsed.some(w => /4件套/.test(w)), name)
  }
})

test('本地时序逐击应用冰套4件套：冰附着+20暴击，冻结再+20', () => {
  const base = { atk: 1000, cpct: 50, cdmg: 100, dmg: 0 }
  const sim = new TimelineSim({
    duration: 2, enemyRes: 0,
    chars: [{ name: '测试', attr: base, element: '冰', level: 90, cryoCrit: 0.2, frozenCrit: 0.2 }],
  })
  sim.useDamageCalc(calcHit).useReaction(resolveReaction)
  sim.auras.attach(FROZEN_KEY, 10, 0)
  sim.addAction({ owner: '测试', at: 0, duration: 1, name: 'E', hits: [{ at: 0.1, label: 'E', mult: 1, elem: '冰', u: 0 }] })
  const out = sim.run()
  assert.equal(out.hits[0].attr.cpct, 90)
})

test('冰套4件套面板转换：动态暴击只交给逐击判定，不重复写入全局面板', async () => {
  const av = {
    ...ayakaAvatar('黑剑'),
    artis: { sets: { '冰风迷途的勇士': 4 } },
  }
  const loaded = await loadPanel('t', '神里绫华', av)
  const [member] = await membersFromPanels([loaded], {
    cond: { enemyCryoOrFrozen: true, enemyFrozen: true },
  })
  near(member.attr.cpct, 50)
  near(member.cryoCrit, 0.2)
  near(member.frozenCrit, 0.2)

  const cryoOnly = new TimelineSim({
    duration: 1, enemyRes: 0, chars: [member],
  })
  cryoOnly.useDamageCalc(calcHit).useReaction(resolveReaction)
  cryoOnly.auras.attach('cryo', 10, 0)
  cryoOnly.addAction({ owner: '神里绫华', at: 0, duration: 0.8, name: 'E', hits: [{ at: 0.1, label: 'E', mult: 1, elem: '冰', u: 0 }] })
  assert.equal(cryoOnly.run().hits[0].attr.cpct, 70)

  const frozen = new TimelineSim({
    duration: 1, enemyRes: 0, chars: [member],
  })
  frozen.useDamageCalc(calcHit).useReaction(resolveReaction)
  frozen.auras.attach(FROZEN_KEY, 10, 0)
  frozen.addAction({ owner: '神里绫华', at: 0, duration: 0.8, name: 'E', hits: [{ at: 0.1, label: 'E', mult: 1, elem: '冰', u: 0 }] })
  assert.equal(frozen.run().hits[0].attr.cpct, 90)
})
