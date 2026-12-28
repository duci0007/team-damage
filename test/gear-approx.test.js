import test from 'node:test'
import assert from 'node:assert/strict'
import { EquipmentError, charSection, injectMiao, panelStats, resolveEquipment, toGcsimWeapon, toGcsimSet } from '../model/config.js'
import { panelTarget } from '../model/calibrate.js'
import { actionDuration, rotationOf } from '../model/rotations.js'

const NL = '\n'

function anaMember () {
  const av = {
    level: 90, cons: 6,
    talent: { a: { original: 6, level: 6 }, e: { original: 8, level: 11 }, q: { original: 10, level: 13 } },
    weapon: { name: '银昼', level: 90, affix: 1 },
    attr: {
      hpBase: 12735.75, hp: 19063.43,
      atkBase: 1030.71, atk: 2857.23,
      defBase: 778.55, def: 961.91,
      mastery: 20.98, cpct: 48.13, cdmg: 211.0, recharge: 128.5,
    },
  }
  return {
    name: '安娜丝塔夏',
    char: { name: '安娜丝塔夏', weaponType: 'bow', detail: { growAttr: { key: 'cdmg', value: 38.4 } } },
    av,
    sets: { 肇史之遗: 4 },
  }
}

test('银昼和肇史之遗由引擎结算，脚本不伪造常驻暴击、暴伤或充能', () => {
  injectMiao({
    Weapon: { get: () => ({ type: 'bow', detail: { attr: { bonusKey: 'cdmg', bonusData: { 90: 44.1 } } } }) },
  })
  try {
    const text = charSection(anaMember()).join(NL)
    assert.match(text, /anastasya add weapon="yinzhou" refine=1 lvl=90[/]90;/)
    assert.match(text, /add set="zhaoshizhiyi" count=4;/)
    assert.match(text, /cr=0[.]4313/)
    assert.match(text, /cd=0[.]785/)
    assert.match(text, /er=0[.]285/)
    assert.doesNotMatch(text, /huntersbow|favonius/)
  } finally { injectMiao(null) }
})

test('随包引擎实际装载三把新武器，不能只更新中文映射', async () => {
  const { runEngine, disposeWasm } = await import('../model/gcsim-engine.js')
  const list = [['anastasya', '银昼'], ['beidou', '春潮'], ['razor', '炎烈狮牙']]
  const script = [
    'options duration=10 iteration=1 workers=1;',
    ...list.flatMap(([id, name]) => [
      id + ' char lvl=90/90 cons=0 talent=9,9,9;',
      id + ' add weapon="' + toGcsimWeapon(name) + '" refine=1 lvl=90/90;',
    ]),
    'anastasya add set="' + toGcsimSet('肇史之遗') + '" count=4;',
    'target lvl=100 resist=0.1;',
    'active anastasya;',
    'anastasya skill; beidou skill; anastasya attack:3;',
  ].join(NL)
  const native = process.arch === 'x64' && ['win32', 'linux'].includes(process.platform)
  try {
    for (const prefer of native ? ['exe', 'wasm'] : ['wasm']) {
      const result = await runEngine(script, { prefer })
      assert.ifError(result.error)
      assert.equal(result.backend, prefer)
      assert.deepEqual(result.characters.map(c => c.weapon), ['yinzhou', 'chunchao', 'yanlieshiya'])
      assert.ok(result.stats.dps.mean > 0)
    }
  } finally { await disposeWasm() }
})

test('校准保留春潮常驻被动，面板已有时不重复；不加入增强部分或银昼的触发效果', () => {
  for (let affix = 1; affix <= 5; affix++) {
    const passive = 12 + affix * 4
    for (const included of [0, passive]) {
      const av = { weapon: { name: '春潮', affix }, attr: { staticAttr: { atk: { pct: 97.55 + included } } } }
      injectMiao({ Weapon: { get: () => ({
        calcAttr: () => ({ attr: { key: 'atkPct', value: 16.54 } }),
        getWeaponAffixBuffs: () => included ? [{ isStatic: true, data: { atkPct: included } }] : [],
      }) } })
      try {
        assert.ok(Math.abs(panelTarget(av)['atk%'] - (97.55 + passive) / 100) < 1e-8)
        assert.ok(panelStats(av).includes('atk%=0.8101'))
      } finally { injectMiao(null) }
    }
  }
  const { av } = anaMember()
  assert.equal(panelTarget(av)['atk%'], 0)
  assert.equal(panelTarget(av).er, 1.285)
})

test('delta 面板也扣除角色突破属性（暴伤/充能/攻击%）', () => {
  // Ana-like final panel: CR 48.13 / CD 211.0 with CD ascension 38.4, no weapon sub.
  const av = {
    attr: {
      hpBase: 12735.75, hp: 19063.43,
      atkBase: 1030.71, atk: 2857.23,
      defBase: 778.55, def: 961.91,
      mastery: 20.98, cpct: 48.13, cdmg: 211.0, recharge: 128.5,
      staticAttr: {
        atk: { pct: 142.15 }, hp: { pct: 5.83 }, def: { pct: 11.66 },
      },
    },
    weapon: { name: '', level: 90, affix: 1 },
  }
  const stats = panelStats(av, { char: { detail: { growAttr: { key: 'cdmg', value: 38.4 } } } })
  const map = Object.fromEntries(stats.map(x => x.split('=')))
  assert.equal(map.cd, '1.226') // 211 - 50 - 38.4 = 122.6%，不是 172.6%
  assert.equal(map.cr, '0.4313') // 48.13 - 5
  assert.equal(map.er, '0.285')
})

test('拒绝未知武器和触发中的未知套装，校准数据不能绕过校验', () => {
  const m = anaMember()
  for (const key of ['未知武器', '假的yinzhou', 'constructor', '__proto__', '']) {
    m.av.weapon.name = key
    assert.equal(toGcsimWeapon(key), null)
    assert.throws(() => charSection(m, { calibratedStats: ['atk=200'] }), EquipmentError)
  }
  m.av.weapon.name = '银昼'
  m.sets = { 未知套装: 1, 肇史之遗: 3 }
  assert.match(charSection(m).join(NL), /set="zhaoshizhiyi" count=2/)
  m.sets.未知套装 = 2
  assert.throws(() => charSection(m), /安娜丝塔夏.*未知套装.*2件套/)
  m.sets = { 遥天奉翠华引: 4 }
  assert.throws(() => charSection(m), /遥天奉翠华引.*4件套/)
  m.sets.遥天奉翠华引 = 2
  assert.match(charSection(m).join(NL), /yaotianfengcuihuayin.*count=2/)
  m.sets = { 肇史之遗: 4, 炉火融炼之心: 2 }
  assert.throws(() => charSection(m), /超过五件/)
})

test('武器类型、精炼、名称和套装件数按面板校验', () => {
  const m = anaMember()
  assert.equal(toGcsimWeapon('春潮'), 'chunchao')
  assert.equal(toGcsimWeapon('炎烈狮牙'), 'yanlieshiya')
  assert.equal(toGcsimWeapon('Wolfs Gravestone'), 'wolfsgravestone')
  assert.equal(toGcsimSet('未实装heartofthefurnace'), null)
  m.av.weapon.type = 'claymore'
  assert.throws(() => resolveEquipment(m), /类型不匹配/)
  m.av.weapon.type = '弓'
  m.av.weapon.affix = 6
  assert.throws(() => resolveEquipment(m), /精炼等级/)
  m.av.weapon.affix = 5
  m.sets = { 肇史之遗: 2.5 }
  assert.throws(() => resolveEquipment(m), /件数无效/)
  m.sets = { 肇史之遗: 5 }
  const lines = charSection(m)
  assert.ok(lines.some(line => line.includes('refine=5')))
  assert.ok(lines.some(line => line.includes('count=4')))
})

test('重复动作与长按 E 的时长按实际次数计入，避免短轴截断', () => {
  const frames = { x: { actions: { attack: { animation: 30 }, skill: { animation: 45 } } } }
  assert.equal(actionDuration(frames, 'x', '普攻×4'), 2)
  assert.equal(actionDuration(frames, 'x', 'E长按[hold=1]'), 0.75)
})

test('达妮卡默认是后台副C E→Q，不再排前台锚击/荡除循环；女皇保留长按起手', () => {
  const danica = rotationOf('达妮卡')
  assert.equal(danica.role, 'sub')
  assert.equal(danica.open, 'E,Q')
  assert.doesNotMatch(danica.open, /普攻|荡除/)
  assert.match(danica.note, /后台副C/)
  assert.match(danica.note, /护持之志/)
  assert.match(rotationOf('安娜丝塔夏').open, /E长按\[hold=1\]/)
})

test('米提亚先手长E（Q 留到队友上完 buff 后），收尾重击→Q→重击；瓦列里 E→臼炮普攻→Q', () => {
  const mitya = rotationOf('米提亚')
  assert.equal(mitya.role, 'dps')
  assert.equal(mitya.pre, true)
  assert.equal(mitya.preOpen, 'E长按[hold=1]')
  assert.equal(mitya.open, '重击,Q,重击')
  assert.match(mitya.note, /递变聚爆/)
  const valeriy = rotationOf('瓦列里')
  assert.equal(valeriy.open, 'E,普攻,Q')
  assert.match(valeriy.note, /臼炮直射/)
})

test('星/月反应队里砂糖自动只 E 不开 Q（星反应直伤不吃元素增伤）；普通队保留 Q', async () => {
  const { isStarReactionTeam } = await import('../model/rotations.js')
  const starTeam = ['米提亚', '奥黛塔', '瓦列里', '砂糖']
  const normalTeam = ['胡桃', '夜兰', '行秋', '砂糖']
  assert.equal(isStarReactionTeam(starTeam), true)
  assert.equal(isStarReactionTeam(normalTeam), false)
  const inStar = rotationOf('砂糖', starTeam)
  assert.equal(inStar.open, 'E')
  assert.equal(inStar.burst, 'none')
  const inNormal = rotationOf('砂糖', normalTeam)
  assert.equal(inNormal.open, 'E,Q')
  assert.equal(inNormal.burst, 'start')
})
