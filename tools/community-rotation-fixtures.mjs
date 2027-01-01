import { hybridMembers } from './hybrid-fixtures.mjs'
const builds = {
  宵宫: ['rust', '追忆之注连', 'atk', 'pyro', 'cpct'],
  夜兰: ['favoniuswarbow', '绝缘之旗印', 'recharge', 'hydro', 'cpct'],
  行秋: ['sacrificialsword', '绝缘之旗印', 'recharge', 'hydro', 'cpct'],
  云堇: ['favoniuslance', '华馆梦醒形骸记', 'recharge', 'def', 'def'],
  钟离: ['blacktassel', '千岩牢固', 'hp', 'hp', 'hp'],
  班尼特: ['sapwoodblade', '昔日宗室之仪', 'recharge', 'hp', 'heal'],
  枫原万叶: ['favoniussword', '翠绿之影', 'mastery', 'mastery', 'mastery'],
  北斗: ['favoniusgreatsword', '绝缘之旗印', 'recharge', 'electro', 'cpct'],
  菲谢尔: ['thestringless', '黄金剧团', 'atk', 'electro', 'cpct'],
  克洛琳德: ['finaleofthedeep', '谐律异想断章', 'atk', 'electro', 'cpct'],
  纳西妲: ['sacrificialfragments', '深林的记忆', 'mastery', 'mastery', 'mastery'],
  芙宁娜: ['favoniussword', '黄金剧团', 'hp', 'hp', 'cpct'],
  久岐忍: ['ironsting', '乐园遗落之花', 'mastery', 'mastery', 'mastery'],
  白术: ['prototypeamber', '昔日宗室之仪', 'recharge', 'hp', 'heal'],
  夏沃蕾: ['favoniuslance', '昔日宗室之仪', 'hp', 'hp', 'heal'],
  托马: ['favoniuslance', '绝缘之旗印', 'recharge', 'hp', 'hp'],
  神里绫人: ['amenomakageuchi', '来歆余响', 'atk', 'hydro', 'cpct'],
  刻晴: ['lionsroar', '如雷的盛怒', 'atk', 'electro', 'cpct'],
  妮露: ['ironsting', '千岩牢固', 'hp', 'hp', 'hp'],
  '旅行者·草（空）': ['favoniussword', '深林的记忆', 'recharge', 'dendro', 'cpct'],
  柯莱: ['favoniuswarbow', '昔日宗室之仪', 'recharge', 'dendro', 'cpct'],
  芭芭拉: ['sacrificialfragments', '海染砗磲', 'mastery', 'mastery', 'heal'],
}
const value = key => key === 'mastery' ? 187 : key === 'recharge' ? 51.8 : key === 'cpct' ? 31.1 : key === 'heal' ? 35.9 : key === 'def' ? 58.3 : 46.6
/** 固定公开对照面板；不读取账号，不代表推荐配装。 */
export function communityMembers (names, cons = {}) {
  return hybridMembers(names).map(m => {
    const [weapon, set, ...main] = builds[m.name]
    m.cons = m.av.cons = cons[m.name] || 0
    m.av.weapon.name = weapon
    m.sets = { [set]: m.name === '妮露' ? 2 : 4 }
    for (let i = 0; i < 3; i++) m.av.artis[i + 3].main = { key: main[i], value: value(main[i]) }
    return m
  })
}
