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
 *   ⑤ parseRotationSpec  手法解析
 *
 * 段数来源：实战出伤日志校准（如桑多涅一次重击 = 扫射×11 + 冷凝射线×3）。
 * 新增角色只需补 ① ② 两张表。
 */

/* ============================ ① 补充伤害项 ============================ */

/**
 * miao 的角色 calc.js 未建模、但实战会打的伤害项。
 * 键为角色名，值为 miao details 同构的伤害项数组（dmg 回调签名同 miao）。
 */
export const EXTRA_DETAILS = {
  // 七七的 miao 规则只有治疗和辉映 Q；基础 E/Q 仍然占用动作时间并造成直伤。
  七七: [
    { title: 'E释放直伤', dmg: ({ talent }, dmg) => dmg(talent.e['技能伤害'], 'e') },
    { title: 'Q释放直伤', dmg: ({ talent }, dmg) => dmg(talent.q['技能伤害'], 'q') },
  ],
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
  七七: { E: [['E释放直伤', 1]], Q: [['Q释放直伤', 1]] },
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
  auto: '按时间结算',
  'auto-off': '后台',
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

/** miao 按动作名找伤害项；额外的模拟参数只参与定时，不作为动作名。 */
export function localActionName (action) {
  return String(action).split('[', 1)[0].trim()
}

/** 显式轴和自动轴共用同一时钟。倒影是后台伤害标记，不占用前台动作时间。 */
export function explicitTimeline (list, frames, durationOf) {
  const timeline = []
  const segs = []
  let at = 0
  for (const { name, actions } of list) {
    for (const { action, n } of actions) {
      const key = localActionName(action)
      const off = key === '倒影'
      const dur = off ? 0 : durationOf(frames, name, action)
      for (let i = 0; i < n; i++) {
        if (!off) timeline.push({ char: name, action: key, at, dur })
        segs.push([name, key, off ? 'auto-off' : 'auto', at, dur])
        at += dur
      }
    }
  }
  return { timeline, segs, totalSec: at }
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
