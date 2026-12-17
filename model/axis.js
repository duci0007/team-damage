/**
 * 整轴伤害口径（对齐 TD 卡 / 实战）
 *
 * 与插件默认「单次代表技能」口径的区别：
 *   默认口径：每人取一个代表技能的期望值，用于快速横向对比（不模拟时序）；
 *   整轴口径：按手法把动作逐段展开、累加得轴总伤，给出 DPS / 角色占比 / 最强一击。
 *
 * 组成：
 *   ① EXTRA_DETAILS   miao calc.js 未建模的伤害项（奥黛塔直伤、阿罗夏 Q）
 *   ② AXIS_ACTIONS    角色动作表（一个动作 = 伤害项 × 段数）
 *   ③ AXIS_STATES     增益状态（标签制：打了标签的增益按状态启停，未打标签的始终生效）
 *   ④ ROTATION_PRESETS 队伍手法预设（按成员名匹配）
 *   ⑤ parseRotationSpec / matchPreset  手法解析
 *
 * 段数来源：实战出伤日志校准（如桑多涅一次重击 = 扫射×11 + 冷凝射线×3）。
 * 新增角色只需补 ① ② 两张表；新增队伍手法补 ④。
 */

/* ============================ ① 补充伤害项 ============================ */

/**
 * miao 的角色 calc.js 未建模、但实战会打的伤害项。
 * 键为角色名，值为 miao details 同构的伤害项数组（dmg 回调签名同 miao）。
 */
export const EXTRA_DETAILS = {
  奥黛塔: [
    { title: 'E技能伤害', dmg: ({ talent }, dmg) => dmg(talent.e['技能伤害'], 'e') },
    { title: 'Q斩击（3段合计）', dmg: ({ talent }, dmg) => dmg(talent.q['斩击伤害'], 'q') },
    { title: 'Q斩击最终段', dmg: ({ talent }, dmg) => dmg(talent.q['斩击最终段伤害'], 'q') },
    { title: '共舞持续伤害（单跳）', dmg: ({ talent }, dmg) => dmg(talent.e['破晓终奏持续伤害'], 'e') },
  ],
  阿罗夏: [
    { title: 'Q轰霆猎场（单跳）', dmg: ({ talent }, dmg) => dmg(talent.q['轰霆猎场伤害'], 'q') },
    { title: 'Q图加林（单次）', dmg: ({ talent }, dmg) => dmg(talent.q['图加林伤害'], 'q') },
  ],
}

/* ============================ ② 角色动作表 ============================ */

/**
 * 动作 → [伤害项标题, 段数][]
 * off: true 表示该动作属后台召唤物（不吃「当前场上角色」限定增益）
 */
export const AXIS_ACTIONS = {
  桑多涅: {
    重击: [['重击扫射伤害', 11], ['重击冷凝射线星超导伤害', 3]],
    E: [['E棱晶弹伤害', 1], ['满buff E棱晶弹星超导伤害', 1]],
    Q: [['Q轰炸伤害', 1], ['满buff Q聚能光束星超导伤害', 1]],
  },
  奥黛塔: {
    E: [['E技能伤害', 1]],
    Q: [['Q斩击（3段合计）', 1], ['Q斩击最终段', 1]],
    EE: [['Q后EE破晓终奏星超导伤害', 1], ['共舞持续伤害（单跳）', 4]],
    倒影: { rows: [['后台E拂羽舞步星超导伤害', 5], ['后台E旋翼舞步星超导伤害', 5]], off: true },
  },
  阿罗夏: {
    E: [['点按E伤害', 1]],
    Q: { rows: [['Q轰霆猎场（单跳）', 10], ['Q图加林（单次）', 10]], off: true },
  },
  尼可: {
    E: [['E释放伤害', 1]],
    Q: [['Q释放伤害', 1]],
  },
}

/* ============================ ③ 增益状态 ============================ */

/** 增益标签：按标题匹配，用于按状态启停队伍增益 */
export const AXIS_BUFF_TAGS = [
  ['尼可E', /尼可E虚己之赐/],
  ['圣祝', /圣祝之引/],
  ['猎者', /猎者之准/],
  ['炉火', /炉火融炼之心4：队伍中附近所有角色/],
]

/** 状态 → 生效的增益标签（未打标签的增益在所有状态下都生效） */
export const AXIS_STATES = {
  none: [],
  nicoleE: ['尼可E'],
  onEarly: ['尼可E', '圣祝'],
  full: ['尼可E', '圣祝', '猎者', '炉火'],
  off: ['尼可E', '炉火'],
}

export const AXIS_STATE_LABELS = {
  none: '开场',
  nicoleE: '尼可E后',
  onEarly: '尼可E+圣祝',
  full: '满buff（场上）',
  off: '后台（无圣祝/猎者）',
}

/** 按状态过滤队伍增益列表 */
export function filterBuffsByState (buffs, state) {
  const want = AXIS_STATES[state]
  if (!want) return buffs
  return (buffs || []).filter(b => {
    const t = String(b?.title || '')
    const tag = AXIS_BUFF_TAGS.find(([, re]) => re.test(t))
    return tag ? want.includes(tag[0]) : true
  })
}

/* ============================ ④ 手法预设 ============================ */

/**
 * 队伍手法预设。team 用角色正式名（木偶 → 桑多涅），匹配时与队伍成员做集合比较。
 * segs：['角色名', '动作', '状态'][]（动作可重复出现 = 多次施放）
 */
export const ROTATION_PRESETS = [
  {
    id: 'mavuika-melt',
    team: ['玛薇卡', '希诺宁', '茜特菈莉', '班尼特'],
    name: '火神融化队（官方手法）',
    // ⚠️ 这套队伍**必须用脚本**，不能用 seg 动作序列：
    //   玛薇卡的核心是「夜魂值管理 + 冲刺取消重击后摇」，
    //   seg 只能写 skill/charge 这种粗粒度动作，实测最高只到 309 万；
    //   官方脚本（含 mav_dc_cancel 函数 / while 等冲刺CD / charge[hold=N]）
    //   实测 934 万，差 3 倍。
    //
    // 实测（120s / 0能量 / 20迭代）：v2.51.0 帧修正后 d_travel_f=6 最优
    //   8,413,402（DPS 71,441）；扫描 6→8.70M / 8→8.61M / 10→8.51M / 12→8.33M / 14→8.54M
    //   （v2.50 时代 dt=10 的 913~944 万已因重击帧修正作废）
    // charge:3 / citlali atk:2 / xilonen atk:2 均已是动作层面的最优值。
    scriptFile: '火神队.txt',
    rotationText: '玛E+N1 ｜ 班EQ ｜ 希E+N2 ｜ 茜EQ+N2 ｜ 玛Q → 3重击 → 3×(冲刺取消+重击)',
    durationSec: 25,
    durationLabel: '单轮（官方18s口径按帧实测约25s）',
    segs: [],           // 空：由 scriptFile 驱动
    notes: [
      '依赖夜魂值/冲刺取消机制，简化为动作序列会掉 3 倍伤害',
      'd_travel_f=6 为 v2.51 扫描出的最优冲刺取消窗口（v2.50 曾是 10）',
    ],
  },
  {
    id: 'raiden-national',
    team: ['雷电将军', '行秋', '香菱', '班尼特'],
    name: '雷神国家队',
    rotationText: '雷神E → 行秋Q→E→E → 班尼特Q→E → 香菱Q→E → 雷神Q→4A重3A',
    // gcsim 的动画时长比实战长：这套轴实测要 32s 才能让香菱/班尼特/雷神的动作全部执行完，
    // duration 给小了会静默丢动作（24s 只算到 3.5 万，32s 才 18 万）
    durationSec: 32,
    durationLabel: '标准循环',
    segs: [
      ['雷电将军', 'E', 'none'],
      ['行秋', 'Q', 'none'], ['行秋', 'E', 'none'], ['行秋', 'E', 'none'],
      ['班尼特', 'Q', 'none'], ['班尼特', 'E', 'none'],
      ['香菱', 'Q', 'full'], ['香菱', 'E', 'full'],
      ['雷电将军', 'Q', 'full'],
      ['雷电将军', '普攻', 'full'], ['雷电将军', '普攻', 'full'],
      ['雷电将军', '普攻', 'full'], ['雷电将军', '普攻', 'full'],
      ['雷电将军', '重击', 'full'],
      ['雷电将军', '普攻', 'full'], ['雷电将军', '普攻', 'full'], ['雷电将军', '普攻', 'full'],
    ],
    notes: ['E 先手 25s 脱手；行秋 Q 后 E 让雨帘剑尽快进 CD', '香菱 Q 在班尼特领域内施放以锁面板'],
  },
  {
    id: 'skirk-freeze',
    team: ['丝柯克', '芙宁娜', '茜特菈莉', '爱可菲'],
    name: '丝柯克冻结队（KQM 标准手法）',
    // 来源：KQM Sim Database（db.kqm.gg）条目 kDHmWKmfgqtF
    //   "C0R0 Skirk/Furina/Citlali and C0 Homa Escoffier. Open up with burst nuke
    //    into N5D N5C N5D N5. Following Skirk combo after setup is
    //    2N2D N2Q 2N2Q N5D N2D N2C 2N2D N5D."
    //
    // 实测（本 UID 面板：苍耀精1 + 深廊终曲4，90s / 满能量 / 20 迭代）：
    //   v2.51.0 + miao c25185f：5,164,405（DPS 57,382），丝柯克占 52%
    //   （v2.51 更新前 4,972,578 / DPS 55,251）
    //   （KQM 毕业配装同手法 11.66M / DPS 129,571 —— 面板差距约 57%，属配装差异）
    //
    // ⚠️ 必须满能量开局（startEnergy=null）：KQM 脚本按满能量设计，
    //    0 能量开局丝柯克 Q 放不出，普攻链全断（实测 total=0）
    // ⚠️ 必须用脚本：手法含 N5D（普攻5段+冲刺取消）/ N2C（普攻2段+重击）
    //    等帧级取消操作，seg 动作序列表达不了
    scriptFile: '丝柯克队.txt',
    rotationText: '芙N1E Q ｜ 茜E+N1 ｜ 爱E→Q ｜ 丝Q→E ｜ [N5D N5C N5D N5] ｜ 5轮(2N2D N2Q 2N2Q N5D N2D N2C 2N2D N5D)',
    durationSec: 21,
    durationLabel: 'KQM 单轮',
    segs: [],
    notes: [
      '手法来自 KQM Sim Database（条目 kDHmWKmfgqtF 满能量版 / Wnf8R68hmWDg 0能量版）',
      '满能量开局（本 UID 面板 90s：v2.51 实测 5,164,405 / DPS 57,382）',
      '【0 能量实测】KQM 0能量变体（Wnf8R68hmWDg）+ 本 UID 面板 @ 103.79s：',
      '  7,715,504（DPS 74,342），丝柯克占 57.2%；KQM 毕业配装同手法 DPS 144,338',
      '  （面板差 48%：KQM 苍耀精1+逐影4 且蛇之狡谋从 0 起；本 UID 苍耀/深廊4 充能 111%）',
      '  ⚠️ 0 能量跑该脚本需 duration≥104s（KQM 实际轴长），90s 会截断少 200 万',
    ],
  },
  {
    id: 'marionette-optimized',
    team: ['桑多涅', '奥黛塔', '阿罗夏', '尼可'],
    name: '优化轴 V3（奥黛塔 2+2 双 Coda）',
    // 实测对比（120s / 0 能量 / 20 迭代）：
    //   TD卡手法       5,026,691（DPS 41,889）
    //   V1 优化轴      8,022,161（DPS 66,851）
    //   V2 阿罗夏Q前置 9,134,886（DPS 76,124；v2.51 重测 9,166,503）
    //   V3（本轴）    15,095,763（DPS 125,798）→ 比 V2 +64.7%，比 TD卡 +200%
    //
    // 关键规律：
    //   ① 辅助增益全部前置（尼可 E / 阿罗夏 E+Q），主C在增益覆盖内输出
    //   ② **阿罗夏 E→Q 必须在桑多涅输出前**：她的 Q 召唤图加林持续挂雷，
    //      星超导覆盖全靠它；只靠 E（15s CD）挂雷会断档
    //   ③ **奥黛塔 E 拆成 2 次前置 + 2 次后置（2+2）**：每轮能打出两次
    //      Coda 星超导（3.50M vs V2 的 1.51M），是 V3 最大提升来源；
    //      4 次连放 / 3+1 / 1+3 都远低于 2+2（3+1 只有 716 万）
    //   ④ **不放尼可 Q**：尼可 Q 的火附着会把奥黛塔的星超导转成融化
    //      （cryo 79.5s→73.3s、pyro 6.2s→1.2s），奥黛塔 Coda 星超导 8 次→
    //      被火抢反应；去掉后星超导次数从 39.5 回到 39.5+ 且总伤 +5.5%
    //   ⑤ 桑多涅重击不能连打：解算功率 >21.2 过载（gcsim 报
    //      "decode too high to fire 3 beams"），必须 重击→E 交替
    //
    // 反例（别学）：奥黛塔 E 连放 4 次 10.1M / 3+1 7.2M / 1+3 7.6M；
    // 尼可 Q 提前 7.7M；奥黛塔 Q 提前 8.9M；所有 Q 提前 46% 下降。
    rotationText: '尼可E ｜ 奥黛塔E×2 ｜ 阿罗夏E→Q ｜ 桑多涅(重击→E)×2→重击 ｜ 奥黛塔E×2 ｜ 奥黛塔Q ｜ 桑多涅Q',
    durationSec: 16.5,
    durationLabel: '优化轴长',
    segs: [
      ['尼可', 'E', 'none'],
      ['奥黛塔', 'E', 'none'], ['奥黛塔', 'E', 'none'],
      ['阿罗夏', 'E', 'none'], ['阿罗夏', 'Q', 'none'],
      ['桑多涅', '重击', 'full'], ['桑多涅', 'E', 'full'],
      ['桑多涅', '重击', 'full'], ['桑多涅', 'E', 'full'],
      ['桑多涅', '重击', 'full'],
      ['奥黛塔', 'E', 'none'], ['奥黛塔', 'E', 'none'],
      ['奥黛塔', 'Q', 'none'], ['桑多涅', 'Q', 'full'],
    ],
    notes: [
      'V3：奥黛塔 E 拆 2+2，每轮双 Coda 星超导；不放尼可Q（火附着会抢星超导反应）',
      '桑多涅重击需 E 交替散热（过载阈值 21.2）',
      '阿罗夏 E→Q 前置挂雷，星超导不断档',
    ],
  },

  {
    id: 'marionette-tdcard',
    team: ['桑多涅', '奥黛塔', '阿罗夏', '尼可'],
    name: 'TD卡手法',
    rotationText: '尼可E→Q ｜ 奥黛塔E→Q→E ｜ 阿罗夏E→Q ｜ 桑多涅重击→E→重击→Q',
    durationSec: 21.84,
    durationLabel: '实战轴长',
    segs: [
      ['尼可', 'E', 'none'], ['尼可', 'Q', 'none'],
      ['奥黛塔', 'E', 'nicoleE'],
      ['奥黛塔', 'Q', 'onEarly'], ['奥黛塔', 'EE', 'onEarly'],
      ['奥黛塔', '倒影', 'off'],
      ['阿罗夏', 'E', 'full'], ['阿罗夏', 'Q', 'off'],
      ['桑多涅', '重击', 'full'], ['桑多涅', 'E', 'full'],
      ['桑多涅', '重击', 'full'], ['桑多涅', 'Q', 'full'],
    ],
    notes: ['狼末未触发（木桩满血）', '奥黛塔华彩转移按 2 层计'],
  },]

/**
 * 按成员名匹配手法预设（集合比较，与顺序无关）。
 *
 * 同一队伍可能有多套预设（如木偶队有「TD卡手法」与「优化轴」）。
 * 数组里**先出现的优先** —— 当前把实测最优的放在前面，
 * 这样默认就用最高伤害那套；用户想用别的可在指令里显式给手法。
 * @param {string[]} memberNames
 * @param {string} [preferId] 强制指定某套（id）
 */
export function matchPreset (memberNames, preferId = null) {
  const key = [...(memberNames || [])].sort().join('|')
  const all = ROTATION_PRESETS.filter(p => [...p.team].sort().join('|') === key)
  if (preferId) return all.find(p => p.id === preferId) || null
  return all[0] || null
}

/** 某队伍的全部预设（供帮助/切换用） */
export function listPresets (memberNames) {
  const key = [...(memberNames || [])].sort().join('|')
  return ROTATION_PRESETS.filter(p => [...p.team].sort().join('|') === key)
}

/* ============================ ⑤ 手法解析 ============================ */

/**
 * 解析显式手法串：`桑多涅:重击x2+E+Q, 奥黛塔:E+Q+EE, 阿罗夏:E+Q, 尼可:E+Q`
 *
 * 分隔：角色之间用 , ; ； ， ｜ 动作之间用 +
 * 次数：动作后可跟 x2 / ×2 / *2
 * 返回 { list: [{ name, actions: [{ action, n }] }], unknown: [...] }
 */
export function parseRotationSpec (raw) {
  const list = []
  const unknown = []
  const parts = String(raw || '').split(/[,，;；|｜]+/).map(s => s.trim()).filter(Boolean)
  for (const part of parts) {
    const m = /^([^:：]+)[:：](.+)$/.exec(part)
    if (!m) { unknown.push(part); continue }
    const name = m[1].trim()
    const actions = []
    for (const a of m[2].split('+').map(s => s.trim()).filter(Boolean)) {
      const am = /^(.+?)(?:[x×*](\d+))?$/.exec(a)
      actions.push({ action: am[1].trim(), n: am[2] ? parseInt(am[2], 10) : 1 })
    }
    list.push({ name, actions })
  }
  return { list, unknown }
}

/** 某角色可用的动作名（供提示） */
export function actionsOf (charName) {
  return Object.keys(AXIS_ACTIONS[charName] || {})
}

/* ============================ ⑥ 通用动作→伤害项映射 ============================ */

/** 动作关键词 → 伤害项标题匹配（按优先级从具体到宽松；含实战核对过的真实标题） */
const ACTION_KEYWORDS = {
  E: [
    /^E(技能|释放)?伤害$/, /E技能伤害/, /E释放伤害/, /点按E伤害/, /元素战技伤害/,
    /棱晶弹伤害/, /破晓终奏/, /拂羽舞步/, /旋翼舞步/, /战技伤害/,
    /锅巴单口/,          // 香菱
    /点E/,               // 班尼特类
    /先QA后E/,           // 行秋（综合项，仅当无其他匹配时）
    /技能伤害$/,          // 通用兜底
  ],
  Q: [
    /^Q(释放|技能)?伤害$/, /Q释放伤害/, /Q轰炸伤害/, /元素爆发伤害/,
    /聚能光束/, /旋火轮/, /斫雷/, /冰灵珠/, /轰炸伤害/, /斩击伤害/,
    /雨帘剑/,            // 行秋
    /Q每跳/,             // 砂糖
    /每跳.*伤害$/,
    /持续伤害$/,
  ],
  重击: [/重击扫射/, /重击冷凝射线/, /重击伤害/, /重击/],
  普攻: [/一段伤害/, /普通攻击/, /^普攻/],
  下落: [/下落|坠地|下坠/],
}

/** 功能项（治疗/护盾/加攻值）不算输出 */
const NON_DMG_RE = /治疗|护盾|回复|吸收量|攻击力提升|伤害提升|减抗|精通|充能|次数|上限|加成$/

/** 综合类标题（含多个动作合并，如「Q+点E总伤害」「先QA后E两段伤害」） */
const COMBINED_RE = /\+\s*点?E|总伤害|两段/

/**
 * 通用动作→伤害项映射：从角色自己的 miao details 里按关键词挑伤害项。
 * 用于 AXIS_ACTIONS 未收录的角色（自动拼轴时的兜底）。
 *
 * @param {Object} rule     角色伤害规则（含 details）
 * @param {string} action   动作名
 * @param {Object} member   成员（含 defDmgIdx）
 * @param {Set} [used]      已使用过的标题（避免综合项被多个动作重复计）
 * @returns {Array<[string, number]>} [[伤害项标题, 段数]]
 */
export function genericActionRows (rule, action, member = {}, used = null) {
  const details = (rule?.details || []).filter(d => d && d.title)
  if (!details.length) return []
  const kws = ACTION_KEYWORDS[action] || []
  const isDmg = d => !NON_DMG_RE.test(String(d.title))
  const notUsed = d => !used || !used.has(d.title)
  const notCombined = d => !COMBINED_RE.test(String(d.title))

  const pick = d => {
    if (used) used.add(d.title)
    return [[d.title, guessHits(d.title, action)]]
  }

  // 1. 精确关键词 + 非综合项 + 未用过
  for (const re of kws) {
    const hit = details.find(d => isDmg(d) && notUsed(d) && notCombined(d) && re.test(d.title))
    if (hit) return pick(hit)
  }
  // 2. 放宽：允许综合项
  for (const re of kws) {
    const hit = details.find(d => isDmg(d) && notUsed(d) && re.test(d.title))
    if (hit) return pick(hit)
  }
  // 3. 重击/普攻/下落：用默认伤害项
  if (['重击', '普攻', '下落'].includes(action)) {
    const idx = Number.isInteger(member.defDmgIdx) ? member.defDmgIdx : 0
    const d = details[idx]
    if (d && isDmg(d) && notUsed(d)) return pick(d)
    const first = details.find(x => isDmg(x) && notUsed(x))
    if (first) return pick(first)
  }
  return []
}

/** 按伤害项标题猜段数（有些角色把多段合并在一个项里） */
function guessHits (title, action) {
  const t = String(title)
  const m = /\*(\d+)|×(\d+)|(\d+)段|(\d+)次/.exec(t)
  if (m) return parseInt(m[1] || m[2] || m[3] || m[4], 10) || 1
  return 1
}
