/**
 * gcsim 招式名 → 中文显示名。
 *
 * 键为 gcsim 内部 Abil 名（见 gcsim/pkg/simulation 里各角色的 *.go），
 * 未收录的保持原文。前缀匹配负责 "Pyronado Hit 1" / "Musou Isshin 3" 这类带段数的。
 */
export const ABILITY_ZH = {
  // ── 雷电将军 ──
  'Musou Shinsetsu': '梦想一刀',
  'Musou Isshin': '梦想一心',
  'Eye of Stormy Judgement': '恶曜开眼',
  'Eye of Stormy Judgement (Strike)': '恶曜开眼·协同',
  // ── 香菱 ──
  Pyronado: '旋火轮',
  Guoba: '锅巴',
  // ── 行秋 ──
  'Guhua Sword: Raincutter': '剑雨',
  'Guhua Sword: Fatal Rainscreen': '雨帘剑',
  'Guhua Sword: Fatal Rainscreen 0': '雨帘剑·一段',
  'Guhua Sword: Fatal Rainscreen 1': '雨帘剑·二段',
  // ── 班尼特 ──
  'Fantastic Voyage': '美妙旅程',
  'Passion Overload': '热情过载',
  'Passion Overload (Press)': '热情过载·点按',
  // ── 元素反应（gcsim 把反应也记成独立 source）──
  melt: '融化',
  overload: '超载',
  electrocharged: '感电',
  vaporize: '蒸发',
  superconduct: '超导',
  swirl: '扩散',
  burning: '燃烧',
  crystallize: '结晶',
  freeze: '冻结',
  shatter: '碎冰',
  bloom: '绽放',
  hyperbloom: '超绽放',
  burgeon: '烈绽放',
  quicken: '原激化',
  aggravate: '超激化',
  spread: '蔓激化',
  // ── 桑多涅（gcsim v2.51 Abil 名，实测 source_dps 键）──
  Bombardment: '轰炸',
  'Condensed Beam': '冷凝射线',
  'Convective Inhibition Ray': '聚能光束',
  'Prism Shot': '棱晶弹',
  'Sweeping Fire': '扫射火焰',
  // ── 奥黛塔 ──
  '"Plume" Dance Move': '「羽」舞步',
  '"Wing" Dance Move': '「翼」舞步',
  'Adagio: Phantom Night Dancers': '柔板·幻灵夜舞',
  "Coda at Dawn's Tolling": '破晓终奏',
  // ── 八重神子 ──
  'Sesshou Sakura Tick': '杀生樱',
  'Sesshou Sakura (Stellar-Conduct)': '杀生樱·星超导',
  'Yae A1': '天狐显真·落雷',
  // ── 七七 ──
  'Fortune-Preserving Talisman': '度厄真符',
  'Herald of Frost: Coordinated Attack': '寒病鬼差·协同',
  'Herald of Frost: Initial Damage': '寒病鬼差·施放',
  'Herald of Frost: Skill Damage': '寒病鬼差',
  // ── 星月反应直伤后缀（(Stellar-Conduct) 等）──
  'Stellar-Conduct': '星超导',
  'Stellar Swirl': '星扩散',
}

/** "Pyronado (vaporize)" → "旋火轮（蒸发）"；"Musou Isshin 1" → "梦想一心·普攻2" */
export function abilityZh (name) {
  const n = String(name || '')
  if (!n) return ''
  // 先拆出反应后缀（gcsim 把「蒸发」这类反应记成 source 名的一部分），
  // 再解析基础招式名，最后拼回去 —— 直接查表会漏掉 "Pyronado Hit 1 (vaporize)"
  const vm = /^(.+?)\s*\((vaporize|melt|overload|electrocharged|superconduct|swirl|burning|crystallize|freeze|shatter|bloom|hyperbloom|burgeon|quicken|aggravate|spread|stellar-conduct|stellar-swirl|lunarcharged?|lunar-?(charged|bloom|crystallize))\)$/i.exec(n)
  if (vm) {
    const reac = ABILITY_ZH[vm[2].toLowerCase()] || ABILITY_ZH[vm[2]] || vm[2]
    return `${abilityZh(vm[1])}（${reac}）`
  }
  if (ABILITY_ZH[n]) return ABILITY_ZH[n]
  // 前缀匹配（带段数后缀），长键优先且要求边界，避免 "Musou Isshin" 抢走 "Musou Isshin 3" 之类
  const hit = prefixMatch(n)
  if (hit) {
    return ABILITY_ZH[hit.key] + (hit.suffix ? '·' + segmentZh(hit.suffix) : '')
  }
  return n
}

/** 前缀键：按长度降序，避免短键（如 'Guoba'）抢先命中更长的招式名 */
const PREFIX_KEYS = Object.keys(ABILITY_ZH).sort((a, b) => b.length - a.length)

/** 找「n 以某个招式名开头」的最长键；要求键后是空格/括号/结尾，防止半截单词误匹配 */
function prefixMatch (n) {
  for (const k of PREFIX_KEYS) {
    if (n.length === k.length && n === k) return { key: k, suffix: '' }
    if (!n.startsWith(k)) continue
    const next = n[k.length]
    if (next === ' ' || next === '(') return { key: k, suffix: n.slice(k.length).trim() }
  }
  return null
}

/** gcsim 的段数后缀 → 中文：0/1/2/3 → 普攻1..4，(Charge Attack 0) → 重击1，Hit N → 第N跳 */
function segmentZh (suffix) {
  let m
  if ((m = /^\(charge attack\s*(\d+)\)$/i.exec(suffix))) return `重击${Number(m[1]) + 1}`
  if ((m = /^\(attack\s*(\d+)\)$/i.exec(suffix))) return `普攻${Number(m[1]) + 1}`
  if ((m = /^hit\s*(\d+)$/i.exec(suffix))) return `第${m[1]}跳`
  if (/^\d+$/.test(suffix)) return `普攻${Number(suffix) + 1}`
  return suffix
}

export default ABILITY_ZH
