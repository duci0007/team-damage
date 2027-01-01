import { hybridMembers } from './hybrid-fixtures.mjs'

// 固定测试装备，不读取UID，不代表推荐毕业配装。只用于同一输入的新旧轴对照。
const builds = {
  雷电将军: ['thecatch', '绝缘之旗印', 'recharge', 'electro', 'cpct'],
  行秋: ['sacrificialsword', '绝缘之旗印', 'atk', 'hydro', 'cpct'],
  班尼特: ['sapwoodblade', '昔日宗室之仪', 'recharge', 'hp', 'heal'],
  香菱: ['dragonsbane', '绝缘之旗印', 'recharge', 'pyro', 'cpct'],
  枫原万叶: ['favoniussword', '翠绿之影', 'mastery', 'mastery', 'mastery'],
  九条裟罗: ['favoniuswarbow', '绝缘之旗印', 'recharge', 'electro', 'cpct'],
  达达利亚: ['rust', '沉沦之心', 'atk', 'hydro', 'cpct'],
  那维莱特: ['prototypeamber', '逐影猎人', 'hp', 'hydro', 'cpct'],
  芙宁娜: ['favoniussword', '黄金剧团', 'hp', 'hp', 'cpct'],
  白术: ['prototypeamber', '昔日宗室之仪', 'hp', 'hp', 'heal'],
  魈: ['favoniuslance', '辰砂往生录', 'atk', 'anemo', 'cpct'],
  珐露珊: ['favoniuswarbow', '千岩牢固', 'recharge', 'anemo', 'cpct'],
  闲云: ['favoniuscodex', '翠绿之影', 'atk', 'atk', 'heal'],
  神里绫华: ['amenomakageuchi', '冰风迷途的勇士', 'atk', 'cryo', 'cdmg'],
  申鹤: ['favoniuslance', '昔日宗室之仪', 'recharge', 'atk', 'atk'],
  珊瑚宫心海: ['thrillingtalesofdragonslayers', '千岩牢固', 'hp', 'hp', 'heal'],
  胡桃: ['dragonsbane', '炽烈的炎之魔女', 'hp', 'pyro', 'cpct'],
  夜兰: ['favoniuswarbow', '绝缘之旗印', 'hp', 'hydro', 'cpct'],
  钟离: ['blacktassel', '千岩牢固', 'hp', 'hp', 'hp'],
  艾尔海森: ['ironsting', '饰金之梦', 'mastery', 'dendro', 'cpct'],
  纳西妲: ['sacrificialfragments', '深林的记忆', 'mastery', 'mastery', 'mastery'],
  久岐忍: ['ironsting', '乐园遗落之花', 'mastery', 'mastery', 'mastery'],
}
const value = key => key === 'mastery' ? 187 : key === 'recharge' ? 51.8 : key === 'cpct' ? 31.1 : key === 'cdmg' ? 62.2 : key === 'heal' ? 35.9 : 46.6
export function commonMembers (names, cons = {}) {
  return hybridMembers(names).map(m => {
    const [weapon, set, ...main] = builds[m.name]
    m.cons = m.av.cons = cons[m.name] || 0
    m.av.weapon.name = weapon
    m.av.weapon.affix = 3
    m.sets = { [set]: 4 }
    for (let i = 0; i < 3; i++) m.av.artis[i + 3].main = { key: main[i], value: value(main[i]) }
    return m
  })
}
