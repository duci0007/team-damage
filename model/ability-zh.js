import { ABILITY_ZH } from './ability-names.js'

export { ABILITY_ZH }
export default ABILITY_ZH

const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const cnNum = n => CN_NUM[Number(n)] || String(n)
const ELEMENT = new Map(Object.entries({
  cryo: '冰元素', pyro: '火元素', hydro: '水元素', electro: '雷元素',
  anemo: '风元素', geo: '岩元素', dendro: '草元素', physical: '物理',
}))
const LABELS = new Map(Object.entries(ABILITY_ZH).map(([k, v]) => [k.toLowerCase(), v]))

// 引擎的通用键并不总是同一招；传入面板角色名才能区分。
const CHAR_LABELS = new Map([
  ['阿罗夏', { Skill: '伏袭霆击·点按', 'Skill (Tap)': '伏袭霆击·点按', 'Skill (Hold)': '伏袭霆击·长按' }],
  ['哥伦比娅', { Skill: '万古潮汐', 'Skill (DoT)': '万古潮汐·持续', Burst: '她的乡愁' }],
  ['兹白', { Burst: '三垣威仪法' }],
])
// 这三名角色的 attack.go 已对 NormalCounter 加一。其余通用普攻从 0 计数。
const ONE_BASED = new Set(['卡齐娜', '奈芙尔', '莱欧斯利'])
const TAGS = new Map(Object.entries({
  'self damage': '自伤', aoe: '范围', 'follow-up strike': '追加攻击', 'mizuki c1': '梦见月1命',
  enhanced: '强化', windfavored: '优风倾姿', skill: '战技状态', left: '左', right: '右', twirl: '回旋',
}))

function reactionZh (key) {
  // 独立的反应伤害和技能后的反应标签会使用不同的大小写、连字符或空格。
  const k = key.toLowerCase().replace(/^(lunar|stellar)[ -]?/, '$1-')
  const m = /^(swirl|crystallize)[ -](cryo|pyro|hydro|electro)$/.exec(k)
  if (m) return LABELS.get(m[1]) + '·' + ELEMENT.get(m[2])[0]
  if (k === 'lunar-charge') return '月感电'
  if (k === 'electro-charged') return '感电'
  if (k === 'overloaded') return '超载'
  return Object.hasOwn(ABILITY_ZH, k) ? ABILITY_ZH[k] : null
}

function suffixZh (s) {
  const k = s.toLowerCase()
  let m
  if ((m = /^hit (\d+)$/.exec(k))) return '·第' + m[1] + '击'
  if ((m = /^(charge attack|attack) (\d+)$/.exec(k))) return '·' + (m[1] === 'attack' ? '普攻' : '重击') + (Number(m[2]) + 1)
  if ((m = /^c([0-6])$/.exec(k))) return '（' + m[1] + '命）'
  if ((m = /^a(\d+)$/.exec(k))) return '（天赋' + m[1] + '）'
  if ((m = /^level (\d+)$/.exec(k))) return '·' + cnNum(m[1]) + '级'
  if ((m = /^(cryo|physical) lvl (\d+)$/.exec(k))) return '·' + ELEMENT.get(m[1]) + cnNum(m[2]) + '级'
  if ((m = /^(\d+) momentum$/.exec(k))) return '（' + m[1] + '层动能）'
  if ((m = /^(\d+) leaps?$/.exec(k))) return '（' + m[1] + '次步天梯）'
  const label = TAGS.get(k) || ELEMENT.get(k) || reactionZh(k)
  return label ? '（' + label + '）' : null
}

function numberedZh (key, num, character) {
  const n = Number(num)
  const next = n + 1
  if (/^normal$/i.test(key)) return '普通攻击' + (ONE_BASED.has(character) ? n : next)
  if (/^charge(?:d? attack)?$/i.test(key)) return '重击' + next
  switch (key) {
    case 'Musou Isshin': return '梦想一心·普攻' + next
    case 'Blessed Spear': return '圣佑之枪·' + cnNum(n) + '段'
    case 'Palestar Edict: Doom': return '苍星圣敕·裁灭·' + cnNum(n) + '段'
    case 'Rite to Cleanse the World': return '净世卫仪·' + cnNum(n) + '段'
    case 'Storm Anchor Normal': return '准雷定锚·普通攻击' + n
    case 'Turbo Twirly Normal': return ABILITY_ZH[key] + n
    case 'Pyronado Hit': return '旋火轮·第' + n + '跳'
    case 'Chisel-Light Mirror: Projection Attack': return '琢光镜·光幕攻击（' + n + '枚）'
    case 'Flamestrider Normal': case 'Sturm und Drang Normal': case 'Fiery Passion': case 'Blade Roller':
    case 'Masterstroke Normal': case 'Masterstroke Charge': case 'Normal (Skill)': case 'Charge (Skill)':
    case 'Pactsworn Pathclearer': case 'Shunsuiken': case 'Dusk Bolt': case 'The Wolf Within':
      return ABILITY_ZH[key] + next
    case 'Musecatcher': case 'Searing Onslaught': case 'Sword Dance': case 'Whirling Steps':
    case 'Swift Hunt (Piercing Shot)': case 'Swift Hunt (Normal shot)': case 'Loop Shot': case 'Kindling Arrow':
      return ABILITY_ZH[key] + '·' + cnNum(next) + '段'
    default: return null
  }
}

/** 只处理显示名，不改 gcsim 的原始来源键、命中数或伤害。 */
export function abilityZh (name, character = '') {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ')
  if (!n) return ''
  const local = CHAR_LABELS.get(character)
  if (local && Object.hasOwn(local, n)) return local[n]
  // 完整名称优先：Soumetsu (Bloom) 是霜灭绽放，不是草元素反应。
  const exact = LABELS.get(n.toLowerCase()) || reactionZh(n)
  if (exact) return exact
  let m
  if ((m = /^Kindling \(C6\) - N(\d+)$/.exec(n))) return '焰硝矢（6命）·普攻' + (Number(m[1]) + 1)
  // 兹白的月结晶追击在源码中固定写成 Normal 4，并非零基段号。
  if (/^Normal 4 \(Lunar-Crystallize\)$/i.test(n)) return '普通攻击4（月结晶）'
  if ((m = /^(.+) (\d+)$/.exec(n))) {
    const label = numberedZh(m[1], m[2], character)
    if (label) return label
  }
  // 由外向内剥离标签，可组合“第几击 + 命座 + 反应”。未知后缀不能吞掉。
  if ((m = /^(.+?)\s*\(([^()]+)\)$/.exec(n))) {
    const suffix = suffixZh(m[2])
    if (suffix) return abilityZh(m[1], character) + suffix
  }
  // 芒荒攻击在括号内附有角色 ID。先识别反应，避免把 (melt) 等当成 ID 删掉。
  if ((m = /^(Spiritbreath Thorn|Surging Blade) \([a-z]+\)$/i.exec(n))) return LABELS.get(m[1].toLowerCase())
  // 引擎新增的未收录招式保留原名，方便区分和定位。
  return n
}
