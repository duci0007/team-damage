/**
 * gcsim 内部 buff key → 中文显示名。
 *
 * gcsim 日志里的 key 是「角色/武器/套装 + 内部简写」，例如
 *   bennett-field   → 班尼特「美妙旅程」攻击力领域
 *   nob-4pc         → 昔日宗室之仪 4 件套
 *   emblem-2pc      → 绝缘之旗印 2 件套
 *   xiangling-c6    → 香菱 6 命「旋火轮」火伤
 *   raiden-a4       → 雷电将军天赋「殊胜之御体」
 *
 * 未收录的 key 会走规则化兜底：拆 -cons/-c\d/-a\d/-field/-icd 等后缀。
 */
export const BUFF_ZH = {
  // ── 圣遗物套装 ──
  'emblem-2pc': '绝缘2 · 充能→增伤',
  'emblem-4pc': '绝缘4 · 爆发增伤',
  'nob-2pc': '宗室2 · 爆发增伤',
  'nob-4pc': '宗室4 · 全队攻击',
  'crimson-2pc': '魔女2 · 火伤',
  'crimson-4pc': '魔女4 · 反应增伤',
  'gladiator-2pc': '角斗士2 · 攻击',
  'gladiator-4pc': '角斗士4 · 普攻增伤',
  'hoD-2pc': '沉沦2 · 水伤',
  'hoD-4pc': '沉沦4 · 普攻暴伤',
  'blizzard-2pc': '冰风2 · 冰伤',
  'blizzard-4pc': '冰风4 · 暴击',
  'thundersoother-2pc': '平息2 · 雷伤',
  'thundersoother-4pc': '平息4 · 增伤',
  'vv-2pc': '翠绿2 · 风伤',
  'vv-4pc': '翠绿4 · 扩散减抗',
  'tenacity-2pc': '千岩2 · 生命',
  'tenacity-4pc': '千岩4 · 全队攻击',
  'pale-2pc': '苍白2 · 物伤',
  'pale-4pc': '苍白4 · 攻击与物伤',
  'shimenawa-2pc': '追忆2 · 攻击',
  'shimenawa-4pc': '追忆4 · 普攻/重击增伤',
  'echoes-2pc': '余响2 · 攻击',
  'echoes-4pc': '余响4 · 普攻附伤',
  'deepwood-2pc': '深林2 · 草伤',
  'deepwood-4pc': '深林4 · 减草抗',
  'gilded-2pc': '饰金2 · 精通',
  'gilded-4pc': '饰金4 · 精通转攻',
  'paradise-2pc': '乐园2 · 精通',
  'paradise-4pc': '乐园4 · 绽放增伤',
  'goldentroupe-2pc': '剧团2 · 战技增伤',
  'goldentroupe-4pc': '剧团4 · 战技增伤',
  'nighttimewhispers-2pc': '回声2 · 攻击',
  'nighttimewhispers-4pc': '回声4 · 结晶增伤',
  'fragmentofharmonic-2pc': '谐律2 · 攻击',
  'fragmentofharmonic-4pc': '谐律4 · 攻击',
  'unfinishedreverie-2pc': '未竟2 · 攻击',
  'unfinishedreverie-4pc': '未竟4 · 战技与爆发',
  'songofdayspast-2pc': '昔时2 · 治疗',
  'songofdayspast-4pc': '昔时4 · 增伤',
  'obsidiancodex-2pc': '黑曜2 · 夜魂',
  'obsidiancodex-4pc': '黑曜4 · 暴击',
  'scrolloftheheroofcindercity-2pc': '烬城2 · 元素增伤',
  'scrolloftheheroofcindercity-4pc': '烬城4 · 全队元素增伤',
  'heartofthefurnace-2pc': '炉火2 · 攻击',
  'heartofthefurnace-4pc': '炉火4 · 星烁反应增伤',
  'disenchantmentindeepshadow-2pc': '深廊2 · 攻击',
  'disenchantmentindeepshadow-4pc': '深廊4 · 增伤',
  'longnightsoath-2pc': '长夜2 · 攻击',
  'longnightsoath-4pc': '长夜4 · 增伤',
  'finaleofthedeepgalleries-2pc': '深廊2 · 冰伤',
  'finaleofthedeepgalleries-4pc': '深廊4 · 冰伤',

  // ── 武器 ──
  'engulfing-lightning': '薙草之稻光',
  'engulfing-er': '薙草 · 充能转攻',
  'aquila favonia': '风鹰剑',
  'staff-of-homa': '护摩之杖',
  'wolfs-gravestone': '狼的末路',
  'wolfsgravestone': '狼的末路',
  'homa': '护摩之杖',
  'favonius': '西风',
  'sacrificial': '祭礼',
  'thecatch': '渔获',
  'the-catch': '渔获',
  'blackcliff': '黑岩',
  'deathmatch': '决斗之枪',
  'favoniuswarbow': '西风猎弓',
  'amos': '阿莫斯之弓',
  'skywardharp': '天空之翼',
  'thunderingpulse': '飞雷之弦振',
  'polarstar': '冬极白星',
  'redhorn': '赤角石溃杵',
  'itto-claymore': '赤角',

  // ── 雷电将军 ──
  'raiden-a4': '雷神天赋 · 充能转雷伤',
  'raiden-c2': '雷神2命 · 无视防御',
  'raiden-c4': '雷神4命 · 攻击',

  // ── 班尼特 ──
  'bennett-field': '班尼特Q · 美妙旅程',
  'bennett-c1': '班尼特1命 · 攻击追加',
  'bennett-c2': '班尼特2命 · 火伤',
  'bennett-c6': '班尼特6命 · 火附魔',
  'bennett-a4': '班尼特天赋 · 减CD',

  // ── 香菱 ──
  'xiangling-c1': '香菱1命 · 减火抗',
  'xiangling-c2': '香菱2命 · 锅巴',
  'xiangling-c4': '香菱4命 · 旋火轮延长',
  'xiangling-c6': '香菱6命 · 全队火伤',

  // ── 行秋 ──
  'xingqiu-a4': '行秋天赋 · 水伤',
  'xingqiu-c2': '行秋2命 · 减水抗',
  'xingqiu-c6': '行秋6命 · 剑雨追加',

  // ── 桑多涅 ──
  'sandrone-a1': '桑多涅天赋 · 星超导基础',
  'sandrone-c1': '桑多涅1命 · 星烁增伤',
  'sandrone-c2': '桑多涅2命 · 重击暴伤',
  'sandrone-c6': '桑多涅6命 · 额外星超导',

  // ── 抗性/防御类 ──
  'pyro-res': '火抗降低',
  'hydro-res': '水抗降低',
  'cryo-res': '冰抗降低',
  'electro-res': '雷抗降低',
  'anemo-res': '风抗降低',
  'geo-res': '岩抗降低',
  'dendro-res': '草抗降低',
  'physical-res': '物抗降低',
  'polestar-field': '极星辉域',
  'polestar-field-phys-shred': '极星辉域 · 物抗降低',

  // ── 其他常见内部键 ──
  'grace-of-kenosis': '空寂之赐',       // 尼可天赋
  'skyward-atlas': '天空之卷',
  'celestialgift': '天之美赐',
  'celestialgift-2pc': '天之美赐2',
  'celestialgift-4pc': '天之美赐4 · 全队增伤',
  'arcane-projection': '秘仪投影',
  'revelation': '启示',
  'xlc6': '香菱6命 · 全队火伤',
}

/** gcsim buff key 的 mod 字段 → 中文单位说明 */
export const MOD_LABEL = {
  'atk': '攻击',
  'atk%': '攻击',
  'hp': '生命',
  'hp%': '生命',
  'def': '防御',
  'def%': '防御',
  'cr': '暴击',
  'cd': '暴伤',
  'cpct': '暴击',
  'cdmg': '暴伤',
  'er': '充能',
  'em': '精通',
  'mastery': '精通',
  'dmg%': '增伤',
  'pyro%': '火伤',
  'hydro%': '水伤',
  'cryo%': '冰伤',
  'electro%': '雷伤',
  'anemo%': '风伤',
  'geo%': '岩伤',
  'dendro%': '草伤',
  'phys%': '物伤',
  'shield': '护盾强效',
  'heal': '治疗',
}

/** 百分比字段（模板里显示成 +X%） */
export const PCT_MODS = new Set([
  'atk%', 'hp%', 'def%', 'cr', 'cd', 'cpct', 'cdmg', 'er', 'dmg%',
  'pyro%', 'hydro%', 'cryo%', 'electro%', 'anemo%', 'geo%', 'dendro%', 'phys%',
  'shield', 'heal',
])

/**
 * 把 gcsim buff key 转成中文。
 *
 * 处理顺序：精确表 → 小写精确表 → 套装名 → 规则化后缀 → 原样。
 */
export function buffZh (key) {
  const k = String(key || '')
  if (!k) return ''
  if (BUFF_ZH[k]) return BUFF_ZH[k]
  const lower = k.toLowerCase()
  if (BUFF_ZH[lower]) return BUFF_ZH[lower]

  // 套装类：xxx-2pc / xxx-4pc（可能有 -holder-<elem> 后缀）
  let m
  if ((m = /^(.+?)-([24])pc(?:-holder(?:-(\w+))?)?$/.exec(lower))) {
    // 精确条目（如 celestialgift-4pc）在上面的 BUFF_ZH[lower] 已命中返回，
    // 走到这里说明只有基名：用基名 + 件数，避免拼出过长标题
    return BUFF_ZH[`${m[1]}-${m[2]}pc`] || prettifySetName(m[1])
  }
  // 命座 / 天赋 / 领域
  if ((m = /^(.+?)-c(\d)$/.exec(lower))) return `${BUFF_ZH[m[1]] || m[1]}${m[2]}命`
  if ((m = /^(.+?)-a(\d)$/.exec(lower))) return `${BUFF_ZH[m[1]] || m[1]}天赋`
  if ((m = /^(.+?)-(field|burst|skill)$/.exec(lower))) {
    const base = BUFF_ZH[m[1]] || m[1]
    const kind = { field: '领域', burst: '爆发', skill: '战技' }[m[2]] || ''
    return `${base}${kind}`
  }
  // 抗性削减 xxx-res
  if ((m = /^(\w+)-res$/.exec(lower))) return `${elemZh(m[1])}抗降低`
  return k
}

/** 元素英文 → 中文 */
function elemZh (e) {
  const map = {
    pyro: '火', hydro: '水', cryo: '冰', electro: '雷',
    anemo: '风', geo: '岩', dendro: '草', physical: '物理',
  }
  return map[String(e).toLowerCase()] || e
}

/** 没收录的套装名：转成可读的英文短语（不做臆测翻译，避免张冠李戴） */
function prettifySetName (slug) {
  const known = {
    celestialgift: '天赐套装',
    longnightsoath: '长夜之誓',
    silkenmoons: '丝月',
  }
  if (known[slug]) return known[slug]
  return slug
}

/**
 * 格式化一条 mod（"atk: 1203.03" → "攻击 +1,203"）。
 * @param {string} raw
 * @returns {{label:string, value:string, pct:boolean, rawNum:number, rawKey:string}}
 */
export function formatMod (raw) {
  const s = String(raw || '')
  const idx = s.indexOf(':')
  if (idx < 0) return { label: s, value: '', pct: false, rawNum: 0, rawKey: s }
  const key = s.slice(0, idx).trim()
  const num = Number(s.slice(idx + 1).trim())
  const label = MOD_LABEL[key] || key
  const isPct = PCT_MODS.has(key) || /%$/.test(key)
  if (!Number.isFinite(num)) {
    return { label, value: String(s.slice(idx + 1).trim()), pct: isPct, rawNum: 0, rawKey: key }
  }
  return {
    label,
    value: fmtModValue(key, num, isPct),
    pct: isPct,
    rawNum: num,
    rawKey: key,
  }
}

/** 数值 → 展示串（百分比按 gcsim 的小数约定换算） */
export function fmtModValue (label, num, isPct) {
  if (!Number.isFinite(num)) return ''
  if (isPct) {
    // gcsim 里百分比 mod 是小数（0.15 = 15%）；阈值取 1.5，避免 5.5 这类值被当成小数再 ×100
    const v = Math.abs(num) <= 1.5 ? num * 100 : num
    return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`
  }
  return `${num >= 0 ? '+' : ''}${Math.round(num).toLocaleString('en-US')}`
}
