import test from 'node:test'
import assert from 'node:assert/strict'
import { abilityZh } from '../model/ability-zh.js'

const cases = {
  'The Evernight Yields to Dawn (Stellar-Conduct)': '永夜将明（星超导）',
  'Palestar Edict: Doom 3 (Stellar-Conduct)': '苍星圣敕·裁灭·三段（星超导）',
  'Palestar Edict: Doom 3 (C6) (Stellar-Conduct)': '苍星圣敕·裁灭·第三段（6命额外）（星超导）',
  'Palestar Edict: Doom 1 (Cryo)': '苍星圣敕·裁灭·一段（冰元素）',
  'Blessed Spear 5 (hit 3) (Stellar-Conduct)': '圣佑之枪·五段·第3击（星超导）',
  'Blessed Spear 2 (hit 2) (Stellar-Conduct)': '圣佑之枪·二段·第2击（星超导）',
  "Polestar's Divine Judgment (Hold)": '极星圣裁·长按',
  'Rite to Cleanse the World 5 (Stellar-Conduct)': '净世卫仪·五段（星超导）',
  'Storm Anchor: Coordinated Attack': '准雷定锚·协同攻击',
  'Scouring Anchor': '涤尘准锚',
  'Presto: Bluebird Finale (Slash)': '疾板·苍羽一梦·斩击',
  'Presto: Bluebird Finale (Final)': '疾板·苍羽一梦·最终段',
  "Coda at Dawn's Tolling (Stellar-Conduct)": '柔板·破晓终奏（星超导）',
  '"Wing" Dance Move (Stellar-Conduct)': '旋翼舞步（星超导）',
  '"Plume" Dance Move (Stellar-Conduct)': '拂羽舞步（星超导）',
  'Adagio: Phantom Night Dancers': '柔板·幻灵夜舞',
  'Fulgurite Hunting Field': '轰霆猎场',
  Tugarin: '图加林',
  Skill: '元素战技',
  'Normal 1': '普通攻击2',
  'Normal 0 (hit 2)': '普通攻击1·第2击',
  'Storm Anchor Normal 1': '准雷定锚·普通攻击1',
  'Gradient Detonation': '递变聚爆',
  'Gradient Detonation (Stellar-Conduct)': '递变聚爆（星超导）',
  'Analysis: Gradient Theory': '解析·递变之理',
  'Principle: Variable Detection (Hold)': '律定·变量侦测（长按）',
  'Detection Core: Steady State': '侦测炉心·稳态',
  'Direct-Fire Mortar: Point-Blank Bombardment': '臼炮直射·抵近轰击',
  'Thunderburst Shell': '雷霰重弹',
  'Active Defense: Bastion Charge': '攻势防御·堡垒骤进',
  'Focused Fire: Lightning Salvo': '火力焦点·雷霰急袭',
}

test('gcsim ability names are rendered in Chinese', () => {
  for (const [source, expected] of Object.entries(cases)) {
    const actual = abilityZh(source)
    assert.equal(actual, expected, source)
    assert.ok(!/[A-Za-z]/.test(actual), `English remains: ${actual}`)
  }
})

test('common legacy gcsim ability names are translated', () => {
  const legacy = {
    Hyouka: '神里流·冰华',
    Soumetsu: '神里流·霜灭',
    'Spring Spirit Summoning (Hold)': '仰灵威召将役咒·长按',
    "Divine Maiden's Deliverance (DoT)": '神女遣灵真诀·持续',
    'Kazuha Slash': '万叶之一刀',
    'Chihayaburu (Press)': '千早振·点按',
    'Mirror Reflection of Doom (Tick)': '水中幻愿·持续',
    'Xingqiu Orbital': '雨帘剑·环绕',
    'High Plunge (Musou Isshin)': '梦想一心·高空下落攻击',
  }
  for (const [source, expected] of Object.entries(legacy)) {
    assert.equal(abilityZh(source), expected, source)
  }
})

test('原生引擎来源：特殊攻击、命座、挂元素和多重后缀逐层翻译', () => {
  const checks = {
    'Flamestrider Charged Attack (Cyclic) (melt)': '驰轮车重击·循环（融化）',
    'Sunfell Slice (melt)': '燔天之时·坠日斩（融化）',
    'Ice Storm DMG (melt)': '冰风暴（融化）',
    'Condensed Cluster Beam (C6) (Stellar-Conduct)': '集束型冷凝射线（6命）（星超导）',
    'Stellar Swirl (Mizuki C1)': '星扩散（梦见月1命）',
    'Dreamdrifter (Stellar Swirl)': '梦浮（星扩散）',
    'Gravity Interference (Lunar-Bloom)': '引力干涉（月绽放）',
    'Normal 4 (Lunar-Crystallize)': '普通攻击4（月结晶）',
    'Soumetsu (Bloom)': '神里流·霜灭·绽放',
    'Storm Anchor Normal 3 (hit 2)': '准雷定锚·普通攻击3·第2击',
    'Musou Isshin (Charge Attack 1)': '梦想一心·重击2',
    'Masterstroke Normal 2 (hit 3)': '奇谋·普攻3·第3击',
    'Charge 0': '重击1',
    'Pyronado Hit 2 (vaporize)': '旋火轮·第2跳（蒸发）',
    'Spiritbreath Thorn (furina)': '灵息之刺',
    'Spiritbreath Thorn (vaporize)': '灵息之刺（蒸发）',
    'Surging Blade (chevreuse) (melt)': '流涌之刃（融化）',
    'normal 0 (hit 1)': '普通攻击1·第1击',
    'Windborne Sword Lv. 2': '翔风剑·二阶',
    'Pressurized Floe: Shattering Pressure (Physical Lvl 4)': '浮冰增压·碎压·物理四级',
    'Yanlie Shiya Spark': '炎烈狮牙·火花',
    'Sea-Dyed Foam': '海染泡沫',
    'swirl-pyro (aoe)': '扩散·火（范围）',
    'crystallize-hydro': '结晶·水',
    'bloom (self damage)': '绽放（自伤）',
    lunarcharged: '月感电',
    lunarbloom: '月绽放',
    lunarcrystallize: '月结晶',
  }
  for (const [key, label] of Object.entries(checks)) assert.equal(abilityZh(key), label, key)
})

test('普攻段号按角色起点处理，共用 Skill、Burst 键的角色使用自己的招式名', () => {
  for (const name of ['卡齐娜', '奈芙尔', '莱欧斯利']) assert.equal(abilityZh('Normal 1', name), '普通攻击1')
  assert.equal(abilityZh('Normal 5 (Enhanced) (C6) (Stellar-Conduct)', '莱欧斯利'), '普通攻击5（强化）（6命）（星超导）')
  assert.equal(abilityZh('Normal 1 (melt)', '胡桃'), '普通攻击2（融化）')
  assert.equal(abilityZh('Skill (Hold)', '阿罗夏'), '伏袭霆击·长按')
  assert.equal(abilityZh('Skill (DoT)', '哥伦比娅'), '万古潮汐·持续')
  assert.equal(abilityZh('Burst (Lunar-Crystallize)', '兹白'), '三垣威仪法（月结晶）')
  assert.equal(abilityZh('Burst', '哥伦比娅'), '她的乡愁')
})

test('未收录的键保留原文，不能将不同招式折叠或命中原型属性', () => {
  assert.equal(abilityZh('  Future  Slash  '), 'Future Slash')
  assert.equal(abilityZh('Future Slash (melt)'), 'Future Slash（融化）')
  assert.equal(abilityZh('Future Slash (Extra)'), 'Future Slash (Extra)')
  assert.equal(abilityZh('GuobaTwo'), 'GuobaTwo')
  assert.equal(abilityZh('constructor'), 'constructor')
  assert.equal(abilityZh('已有中文'), '已有中文')
  assert.equal(abilityZh(null), '')
})

test('明细按原始键取命中，来源榜区分同键异招并合并相同反应', async () => {
  const { buildAbilityBreakdown } = await import('../model/axis-gcsim.js')
  const st = {
    source_dps: [
      { sources: { Burst: { mean: 11 }, lunarcharged: 2 } },
      { sources: { Burst: 7, lunarcharged: { mean: 1 } } },
    ],
    source_damage_instances: [{ sources: { Burst: { mean: 2 } } }, { sources: { Burst: 4 } }],
  }
  const { topSources, abilityRows } = buildAbilityBreakdown(st, ['哥伦比娅', '兹白'], 120, 2520)
  assert.deepEqual(topSources, [
    ['Burst', 1320, '她的乡愁'], ['Burst', 840, '三垣威仪法'], ['lunarcharged', 360, '月感电'],
  ])
  assert.deepEqual(abilityRows.map(g => g.rows[0].perHit), [660, 210])
  assert.equal(abilityRows[0].rows[0].abil, 'Burst')
  assert.equal(abilityRows[1].rows[0].title, '三垣威仪法')
  assert.equal(abilityRows.flatMap(g => g.rows).reduce((v, r) => v + r.total, 0), 2520)
})
