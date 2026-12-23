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
