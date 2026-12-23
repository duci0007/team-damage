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
  '"Plume" Dance Move': '拂羽舞步',
  '"Wing" Dance Move': '旋翼舞步',
  'Adagio: Phantom Night Dancers': '柔板·幻灵夜舞',
  "Coda at Dawn's Tolling": '柔板·破晓终奏',
  'Presto: Bluebird Finale': '疾板·苍羽一梦',
  'Presto: Bluebird Finale (Slash)': '疾板·苍羽一梦·斩击',
  'Presto: Bluebird Finale (Final)': '疾板·苍羽一梦·最终段',
  'Daybreak Finale (C1)': '柔板·破晓终奏·1命额外',
  'Odette C4': '奥黛塔4命·协同攻击',
  // ── 米提亚 ──
  'Principle: Variable Detection (Tap)': '律定·变量侦测（点按）',
  'Principle: Variable Detection (Hold)': '律定·变量侦测（长按）',
  'Analysis: Gradient Theory': '解析·递变之理',
  'Gradient Detonation': '递变聚爆',
  'Detection Core: Steady State': '侦测炉心·稳态',
  'Detection Core: Detonation': '侦测炉心·引爆',
  'Detection Core: Gradient Beacon Consumption': '侦测炉心·信标消耗',
  'The Isotopes Born of Decay (C4)': '衰变的同位素（4命）',
  // ── 瓦列里 ──
  'Active Defense: Bastion Charge': '攻势防御·堡垒骤进',
  'Direct-Fire Mortar: Point-Blank Bombardment': '臼炮直射·抵近轰击',
  'Focused Fire: Lightning Salvo': '火力焦点·雷霰急袭',
  'Thunderburst Shell': '雷霰重弹',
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
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
  'lunar-charged': '月感电',
  'lunar-bloom': '月绽放',
  'lunar-crystallize': '月结晶',
  // ── 安娜丝塔夏 ──
  "Polestar's Divine Judgment (Tap)": '极星圣裁·点按',
  "Polestar's Divine Judgment (Hold)": '极星圣裁·长按',
  'Palestar Crown': '苍星圣冕',
  'Palestar Crown Additional': '苍星圣冕·额外伤害',
  'The Evernight Yields to Dawn': '永夜将明',
  'To the New World': '致新世界',
  'Palestar Edict: Triumph': '苍星圣敕·凯旋',
  'Aimed Shot': '瞄准射击',
  'Fully-Charged Aimed Shot': '满蓄力瞄准射击',
  // ── 达妮卡 ──
  'Storm Anchor: Coordinated Attack': '准雷定锚·协同攻击',
  'Scouring Anchor': '涤尘准锚',
  'Will to Purge': '荡除之志',
  'Will to Protect': '护持之志',
  'Charged Attack Spin': '重击·循环',
  'Charged Attack Final': '重击·终结',
  // ── 阿罗夏 ──
  'Fulgurite Hunting Field': '轰霆猎场',
  Tugarin: '图加林',
  // ── 常用老角色（神里绫华 / 申鹤 / 万叶 / 莫娜 / 香菱 / 行秋）──
  Hyouka: '神里流·冰华',
  Soumetsu: '神里流·霜灭',
  'Soumetsu (Bloom)': '神里流·霜灭·绽放',
  'Soumetsu (Cutting)': '神里流·霜灭·斩击',
  'Spring Spirit Summoning (Press)': '仰灵威召将役咒·点按',
  'Spring Spirit Summoning (Hold)': '仰灵威召将役咒·长按',
  "Divine Maiden's Deliverance (Initial)": '神女遣灵真诀·初始',
  "Divine Maiden's Deliverance (DoT)": '神女遣灵真诀·持续',
  'Chihayaburu (Press)': '千早振·点按',
  'Chihayaburu (Hold)': '千早振·长按',
  'Kazuha Slash': '万叶之一刀',
  'Soumon Swordsmanship (A1)': '我流剑术（天赋1）',
  'Mirror Reflection of Doom (Tick)': '水中幻愿·持续',
  'Mirror Reflection of Doom (Explode)': '水中幻愿·爆炸',
  'Mirror Reflection of Doom (A1 Explode)': '水中幻愿·天赋1爆炸',
  'Illusory Bubble (Initial)': '星命定轨·泡影（初始）',
  'Illusory Bubble (Explosion)': '星命定轨·泡影（爆炸）',
  'Illusory Bubble (Break)': '星命定轨·泡影（破裂）',
  'Oil Meets Fire (C2)': '大火宽油（2命）',
  'Xingqiu Orbital': '雨帘剑·环绕',
  'Fortune-Preserving Talisman (Talisman application)': '度厄真符·施加',
  // ── 通用 gcsim 动作名 ──
  Skill: '元素战技',
  'Skill (Hold)': '元素战技·长按',
  'Skill (Tap)': '元素战技·点按',
  Charge: '重击',
  'Charge Attack': '重击',
  'Charged Attack': '重击',
  Plunge: '下落攻击',
  'Low Plunge': '低空下落攻击',
  'High Plunge': '高空下落攻击',
  'Low Plunge (Musou Isshin)': '梦想一心·低空下落攻击',
  'High Plunge (Musou Isshin)': '梦想一心·高空下落攻击',
  'Plunge Collision': '下落攻击碰撞',
  'Plunge Collision (Musou Isshin)': '梦想一心·下落攻击碰撞',
  Dash: '冲刺',
}

const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
const cnNum = (n) => CN_NUM[Number(n)] || String(n)
const ELEM_SUFFIX_ZH = {
  cryo: '冰元素', pyro: '火元素', hydro: '水元素', electro: '雷元素',
  anemo: '风元素', geo: '岩元素', dendro: '草元素', physical: '物理',
}

/** "Pyronado (vaporize)" → "旋火轮（蒸发）"；"Musou Isshin 1" → "梦想一心·普攻2" */
export function abilityZh (name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim()
  if (!n) return ''
  // 先拆出反应后缀（gcsim 把「蒸发」这类反应记成 source 名的一部分），
  // 再解析基础招式名，最后拼回去 —— 直接查表会漏掉 "Pyronado Hit 1 (vaporize)"
  const vm = /^(.+?)\s*\((vaporize|melt|overload|electrocharged|superconduct|swirl|burning|crystallize|freeze|shatter|bloom|hyperbloom|burgeon|quicken|aggravate|spread|stellar-conduct|stellar-swirl|lunarcharged?|lunar-?(charged|bloom|crystallize)|cryo|pyro|hydro|electro|anemo|geo|dendro|physical)\)$/i.exec(n)
  if (vm) {
    const reac = ABILITY_ZH[vm[2].toLowerCase()] || ABILITY_ZH[vm[2]] || ELEM_SUFFIX_ZH[vm[2].toLowerCase()] || vm[2]
    return `${abilityZh(vm[1])}（${reac}）`
  }
  if (ABILITY_ZH[n]) return ABILITY_ZH[n]
  // 角色专属的带段数/段内命中结构，必须排在通用前缀规则之前。
  let m
  if ((m = /^Blessed Spear (\d+)(?: \(hit (\d+)\))?$/i.exec(n))) {
    return `圣佑之枪·${cnNum(m[1])}段${m[2] ? `·第${m[2]}击` : ''}`
  }
  if (/^Palestar Edict: Doom 3 \(C6\)$/i.test(n)) return '苍星圣敕·裁灭·第三段（6命额外）'
  if ((m = /^Palestar Edict: Doom (\d+)$/i.exec(n))) return `苍星圣敕·裁灭·${cnNum(m[1])}段`
  if ((m = /^Rite to Cleanse the World (\d+)$/i.exec(n))) return `净世卫仪·${cnNum(m[1])}段`
  if ((m = /^Storm Anchor Normal (\d+)$/i.exec(n))) return `准雷定锚·普通攻击${m[1]}`
  if ((m = /^Normal (\d+)(?: \(hit (\d+)\))?$/i.exec(n))) return `普通攻击${Number(m[1]) + 1}${m[2] ? `·第${m[2]}击` : ''}`
  if ((m = /^Charge Attack (\d+)$/i.exec(n))) return `重击${Number(m[1]) + 1}`
  // 前缀匹配（带段数后缀），长键优先且要求边界，避免 "Musou Isshin" 抢走 "Musou Isshin 3" 之类
  const hit = prefixMatch(n)
  if (hit) {
    return ABILITY_ZH[hit.key] + (hit.suffix ? '·' + segmentZh(hit.suffix) : '')
  }
  // 仍未收录的纯英文名：给一个明确的中文占位，不把内部英文键直接暴露到卡片。
  if (!/[\u4e00-\u9fa5]/.test(n)) return '未知招式'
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
