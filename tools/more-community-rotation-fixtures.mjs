import { hybridMembers } from './hybrid-fixtures.mjs'

// 固定公开对照面板，不读取 UID；只用于同一输入下的新旧候选实跑比较。
const builds = {
  流浪者: ['tulaytullahsremembrance', 'desertpavilionchronicle', 'atk', 'anemo', 'cpct'],
  珐露珊: ['favoniuswarbow', 'tenacityofthemillelith', 'recharge', 'anemo', 'cpct'],
  杜林: ['theblacksword', 'adaycarvedfromrisingwinds', 'atk', 'pyro', 'cpct'],
  尼可: ['skywardatlas', 'celestialgift', 'atk', 'atk', 'atk'],
  玛薇卡: ['athousandblazingsuns', 'obsidiancodex', 'atk', 'pyro', 'cpct'],
  茜特菈莉: ['starcallerswatch', 'tenacityofthemillelith', 'mastery', 'mastery', 'mastery'],
  希诺宁: ['favoniussword', 'scrolloftheheroofcindercity', 'def', 'def', 'def'],
  班尼特: ['sapwoodblade', 'noblesseoblige', 'recharge', 'hp', 'heal'],
  瓦雷莎: ['deathmatch', 'longnightsoath', 'atk', 'electro', 'cpct'],
  夏沃蕾: ['favoniuslance', 'noblesseoblige', 'hp', 'hp', 'heal'],
  伊安珊: ['favoniuslance', 'scrolloftheheroofcindercity', 'recharge', 'atk', 'atk'],
  恰斯卡: ['astralvulturescrimsonplumage', 'obsidiancodex', 'atk', 'atk', 'cpct'],
  芙宁娜: ['favoniussword', 'goldentroupe', 'hp', 'hp', 'cpct'],
  香菱: ['dragonsbane', 'emblemofseveredfate', 'recharge', 'pyro', 'cpct'],
  申鹤: ['favoniuslance', 'noblesseoblige', 'recharge', 'atk', 'atk'],
  玛拉妮: ['surfsup', 'obsidiancodex', 'hp', 'hydro', 'cdmg'],
  枫原万叶: ['favoniussword', 'viridescentvenerer', 'mastery', 'mastery', 'mastery'],
  钟离: ['blacktassel', 'tenacityofthemillelith', 'hp', 'hp', 'hp'],
  甘雨: ['thestringless', 'wandererstroupe', 'atk', 'cryo', 'cdmg'],
  莫娜: ['thrillingtalesofdragonslayers', 'noblesseoblige', 'recharge', 'hydro', 'cpct'],
  温迪: ['favoniuswarbow', 'viridescentvenerer', 'recharge', 'anemo', 'cpct'],
  迪奥娜: ['sacrificialbow', 'noblesseoblige', 'hp', 'hp', 'heal'],
  基尼奇: ['fangofthemountainking', 'obsidiancodex', 'atk', 'dendro', 'cdmg'],
  艾梅莉埃: ['favoniuslance', 'deepwoodmemories', 'atk', 'dendro', 'cpct'],
  赛诺: ['staffofthescarletsands', 'gildeddreams', 'mastery', 'electro', 'cpct'],
  纳西妲: ['sacrificialfragments', 'deepwoodmemories', 'mastery', 'mastery', 'mastery'],
  行秋: ['sacrificialsword', 'emblemofseveredfate', 'recharge', 'hydro', 'cpct'],
  久岐忍: ['ironsting', 'flowerofparadiselost', 'mastery', 'mastery', 'mastery'],
  阿蕾奇诺: ['staffofhoma', 'fragmentofharmonicwhimsy', 'atk', 'pyro', 'cpct'],
  菲谢尔: ['thestringless', 'goldentroupe', 'atk', 'electro', 'cpct'],
  夜兰: ['favoniuswarbow', 'emblemofseveredfate', 'hp', 'hydro', 'cpct'],
  提纳里: ['thestringless', 'wandererstroupe', 'mastery', 'dendro', 'cpct'],
  八重神子: ['sacrificialfragments', 'goldentroupe', 'atk', 'electro', 'cpct'],
}
const value = key => key === 'mastery' ? 187 : key === 'recharge' ? 51.8 : key === 'cpct' ? 31.1 :
  key === 'cdmg' ? 62.2 : key === 'heal' ? 35.9 : key === 'def' ? 58.3 : 46.6

export function moreCommunityMembers (names, cons = {}) {
  return hybridMembers(names).map(m => {
    const build = builds[m.name]
    if (!build) throw new Error('missing fixture build: ' + m.name)
    const [weapon, set, ...main] = build
    m.cons = m.av.cons = cons[m.name] || 0
    m.av.weapon.name = weapon
    m.av.weapon.affix = 3
    m.sets = { [set]: 4 }
    for (let i = 0; i < 3; i++) m.av.artis[i + 3].main = { key: main[i], value: value(main[i]) }
    return m
  })
}
