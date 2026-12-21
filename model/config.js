/**
 * gcsim 配置生成器 —— 把 miao 面板翻译成 gcsim 配置文本
 *
 * 映射策略（关键设计决策）：
 *   不逐条翻译圣遗物词条（ID 体系不同、易漂移），而是**用最终面板属性反推**：
 *   miao 已经算好了角色的最终 hp/atk/cpct/cdmg/recharge/元素伤等，
 *   把这些值填进 gcsim 的 stats，再让 gcsim 自己叠加套装与武器被动。
 *
 *   为避免重复计算：套装效果与武器被动由 gcsim 按名字自动生效，
 *   所以 stats 里要填的是「不含套装/武器被动」的值 —— 但 miao 的最终面板是
 *   **含**套装与被动的，直接填会双计。
 *
 *   处理办法：把 miao 面板按「基础值 + 百分比」拆开填，套装/被动部分让 gcsim 自己加：
 *     - 武器白值与主副词条：由 gcsim 按武器名+等级+精炼自动算（不填）
 *     - 圣遗物：把 miao 面板减去「角色基础 + 武器白值 + 武器副词条」，
 *       差额作为 stats 填入（这就是圣遗物+被动之外的净加成）
 *
 *   实测校准：先用 gcsim 跑一次「裸装」拿基准，再对比 miao 面板求差。
 *   本模块先实现简化版（直接填 miao 最终值、不叠加套装），保证结果量级正确；
 *   精细对齐留到校准阶段。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

import { ENEMIES, DEFAULT_ENEMY, ENDLESS_HP, findEnemy, targetLine } from './enemy.js'

/** miao 元素键 → gcsim stats 键 */
export const ELEM_STAT = {
  pyro: 'pyro%',
  hydro: 'hydro%',
  cryo: 'cryo%',
  electro: 'electro%',
  anemo: 'anemo%',
  geo: 'geo%',
  dendro: 'dendro%',
  phy: 'phys%', // gcsim 物理伤害加成的键是 phys%（Go pkg/gcs/ast/keys.go:75）
}

/** miao 武器类型 → gcsim 武器类型（仅用于校验） */
const WEAPON_TYPE = {
  单手剑: 'sword',
  双手剑: 'claymore',
  长柄武器: 'polearm',
  弓: 'bow',
  法器: 'catalyst',
}

/**
 * 取成员的角色名。
 * 成员结构有两套（buildCtx 出来的带 char、测试里可能只有 name），这里统一。
 */
function memberName (m) {
  return m?.char?.name || m?.av?.name || m?.name || ''
}

/**
 * 未收录武器的同类型兜底（保证配置合法）。
 * 这些是 gcsim 里存在、且品质与实用性中等的通用武器。
 */
const FALLBACK_WEAPON = {
  单手剑: 'favoniussword',
  双手剑: 'favoniusgreatsword',
  长柄武器: 'favoniuslance',
  弓: 'favoniuswarbow',
  法器: 'favoniuscodex',
  sword: 'favoniussword',
  claymore: 'favoniusgreatsword',
  polearm: 'favoniuslance',
  bow: 'favoniuswarbow',
  catalyst: 'favoniuscodex',
}
export function fallbackWeapon (char) {
  const t = char?.weaponTypeName || char?.weaponType
  return FALLBACK_WEAPON[t] || 'favoniussword'
}

/**
 * 生成单个角色的 gcsim 配置段
 * @param member  buildCtx 出来的成员对象（含 av/char）
 * @param opts.game 目前只支持 gs
 * @param opts.calibratedStats  校准出的 stats 数组（如 ["atk%=1.0898", "atk=328.3"]）。
 *        传入时直接用它，跳过 panelStats —— 见 model/calibrate.js 的说明：
 *        miao 面板不能直接填（会双计套装/武器被动，且漏掉百分比词条与面板外被动天赋）。
 */
export function charSection (member, opts = {}) {
  const av = member.av
  const char = member.char || { name: memberName(member) }
  const lines = []
  const name = memberName(member)
  const gcsimName = toGcsimChar(name)
  if (!gcsimName) return []

  // char 行：等级 / 命座 / 天赋
  // 注意1：gcsim 的 talent 只能填 1–10（**不含命座加成**）。
  //   miao 的 talent[k].level 含命座加成（如 C3 莫娜 Q=13），必须用 original。
  // 注意2：gcsim 角色等级上限 90，游戏已开放 100（如哥伦比娅）→ 按 90 处理并标注近似。
  const talent = av.talent || {}
  const clampTalent = (v) => Math.min(10, Math.max(1, Math.round(v || 1)))
  const t = (k) => clampTalent(talent[k]?.original ?? talent[k]?.level ?? 1)
  const lvl = Math.min(90, Math.max(1, Math.round(av.level || 90)))
  lines.push(`${gcsimName} char lvl=${lvl}/90 cons=${av.cons || 0} talent=${t('a')},${t('e')},${t('q')};`)

  // 武器：必须给一个合法武器，否则 gcsim 配置非法。
  // 未收录的武器用同类型兜底（标注近似），避免整队跑不起来。
  const w = av.weapon || {}
  const wName = toGcsimWeapon(w.name) || fallbackWeapon(char)
  if (wName) {
    lines.push(`${gcsimName} add weapon="${wName}" refine=${w.affix || 1} lvl=${Math.min(90, w.level || 90)}/90;`)
  }

  // 套装（gcsim 按名字自动生效；只填能识别的）
  for (const [setName, count] of Object.entries(member.sets || {})) {
    const gName = toGcsimSet(setName)
    if (gName && count >= 2) {
      lines.push(`${gcsimName} add set="${gName}" count=${count >= 4 ? 4 : 2};`)
    }
  }

  // stats：优先用校准结果（精确）；否则用 panelStats 的 delta 模式。
  //
  // 为什么是 delta（2026-10-16 实测）：`add stats` 是纯增量，gcsim 会再叠加
  //   武器白值/副词条与套装效果。填总值会把武器算两遍（实测偏高 7-8 倍）。
  //   delta = 总值 − 白值×(1+百分比)（固定值部分）+ 显式百分比词条。
  const stats = Array.isArray(opts.calibratedStats) && opts.calibratedStats.length
    ? opts.calibratedStats
    : panelStats(av, { mode: opts.mode || 'delta' })
  if (stats.length) lines.push(`${gcsimName} add stats ${stats.join(' ')};`)

  return lines
}

/**
 * 把 miao 的面板转成 gcsim stats 项。
 *
 * ── 口径结论（实测校准，2026-10-14）────────────────────────
 * 三种方案实测（胡桃 N1CJ ×8 轮，100 级遗迹守卫）：
 *   A 只填面板不声明武器套装 → 配置非法（gcsim 要求有武器）
 *   B 填面板 + 声明武器 + 套装 → 总伤 1,444,802（✓ 采用）
 *   C 不填面板只声明武器套装 → 总伤 142,340（缺圣遗物词条，严重偏低 10 倍）
 *
 * ══ 口径结论（2026-10-16 实测修正）══════════════════════════
 * **`add stats` 是纯增量**：gcsim 会在此基础上再叠加「武器白值+副词条」与「套装效果」。
 *
 * 实测（香菱，E lv6，目标面板 atk=1382）：
 *   填 `atk=1382`（总值）→ 伤害 1,188（≈ 正确值的 7-8 倍，武器被算了两遍）
 *   填 `atk=72`（白值增量）→ 161
 *   不填              → 147
 *
 * 因此正确写法是 **delta**：`总值 − 武器与套装贡献`。
 * 实现路径：
 *   - 百分比词条（atk%/hp%/def%）从 staticAttr 取，直接填 `atk%` 等
 *   - 固定值部分：总值 − 白值 × (1 + pct)（即圣遗物主副词条的固定值部分）
 *   - 暴击/暴伤/充能/精通：这些不受武器套装影响（或影响很小），直接填面板值减去武器副词条
 */
export function panelStats (av, { mode = 'delta' } = {}) {
  const a = av.attr || {}
  const out = []
  const pct = (v) => Math.round((v || 0) * 1000) / 100000 // 百分数 → 小数（0.6 而非 60）

  if (mode === 'final' || mode === undefined) {
    if (a.hp) out.push(`hp=${Math.round(a.hp)}`)
    if (a.atk) out.push(`atk=${Math.round(a.atk)}`)
    if (a.def) out.push(`def=${Math.round(a.def)}`)
    if (a.mastery) out.push(`em=${Math.round(a.mastery)}`)
    if (a.cpct) out.push(`cr=${pct(a.cpct)}`)
    if (a.cdmg) out.push(`cd=${pct(a.cdmg)}`)
    if (a.recharge) out.push(`er=${pct(a.recharge)}`)
    if (a.heal) out.push(`heal=${pct(a.heal)}`)
    for (const [k, v] of Object.entries(ELEM_STAT)) {
      if (a[k] > 0) out.push(`${v}=${pct(a[k])}`)
    }
    return out
  }

  // ── delta 模式（正确口径）──
  // ① 百分比词条：gcsim 会自动叠加武器副词条和套装（`add weapon`/`add set` 已声明），
  //    所以这里必须先扣掉武器贡献，否则武器 atk%/hp%/def% 会被算两遍。
  const sa = a.staticAttr || {}
  const wSub = weaponSubstats(av)
  const atkPct = (sa.atk?.pct || 0) / 100
  const hpPct = (sa.hp?.pct || 0) / 100
  const defPct = (sa.def?.pct || 0) / 100
  // 武器副词条百分比（miao bonusData 是 0–100 口径，与 cpct/cdmg 一致）
  const wAtkPct = Math.max(0, (wSub.atkPct || 0) / 100)
  const wHpPct = Math.max(0, (wSub.hpPct || 0) / 100)
  const wDefPct = Math.max(0, (wSub.defPct || 0) / 100)

  // ② 固定值部分：总值 − 白值 × (1 + pct)  = 圣遗物固定值（不含武器/套装）
  //    注意：反推必须用**完整** pct（含武器），才能把武器/套装的百分比贡献抵干净
  const dAtk = (a.atk || 0) - (a.atkBase || 0) * (1 + atkPct)
  const dHp = (a.hp || 0) - (a.hpBase || 0) * (1 + hpPct)
  const dDef = (a.def || 0) - (a.defBase || 0) * (1 + defPct)

  const atkPctDelta = Math.max(0, atkPct - wAtkPct)
  const hpPctDelta = Math.max(0, hpPct - wHpPct)
  const defPctDelta = Math.max(0, defPct - wDefPct)
  if (atkPctDelta > 0) out.push(`atk%=${Math.round(atkPctDelta * 10000) / 10000}`)
  if (dAtk > 0) out.push(`atk=${Math.round(dAtk)}`)
  if (hpPctDelta > 0) out.push(`hp%=${Math.round(hpPctDelta * 10000) / 10000}`)
  if (dHp > 0) out.push(`hp=${Math.round(dHp)}`)
  if (defPctDelta > 0) out.push(`def%=${Math.round(defPctDelta * 10000) / 10000}`)
  if (dDef > 0) out.push(`def=${Math.round(dDef)}`)

  // ③ 暴击/暴伤/充能/精通：面板值（gcsim 会加武器副词条 → 需要减去武器部分）
  //    wSub 已在 ① 处取好，这里不再重复 weaponSubstats
  const cr = (a.cpct || 0) - (wSub.cpct || 0)
  const cd = (a.cdmg || 0) - (wSub.cdmg || 0)
  const er = (a.recharge || 0) - 100 - (wSub.recharge || 0)   // 充能基础 100%
  const em = (a.mastery || 0) - (wSub.mastery || 0)
  if (cr > 0) out.push(`cr=${pct(cr)}`)
  if (cd > 0) out.push(`cd=${pct(cd)}`)
  if (er > 0) out.push(`er=${pct(er)}`)
  if (em > 0) out.push(`em=${Math.round(em)}`)

  // ④ 元素伤害加成 / 治疗：直接填（武器套装一般不给这些）
  if (a.heal) out.push(`heal=${pct(a.heal)}`)
  for (const [k, v] of Object.entries(ELEM_STAT)) {
    if (a[k] > 0) out.push(`${v}=${pct(a[k])}`)
  }
  return out
}

/**
 * 武器副词条（用于 delta 计算时扣除）。
 * 数据源：miao-plugin 的 weapon 模型（Weapon.get(name).detail.attr.bonusKey/bonusData）
 *
 * 模型通过 `injectMiao()` 注入（避免 config.js 顶层依赖 miao，保持可独立加载）。
 */
let _miao = null
export function injectMiao (models) { _miao = models }

function weaponSubstats (av) {
  const out = { cpct: 0, cdmg: 0, recharge: 0, mastery: 0, atkPct: 0, hpPct: 0, defPct: 0 }
  try {
    const wName = av?.weapon?.name
    if (!wName || !_miao?.Weapon) return out
    const w = _miao.Weapon.get(wName, 'gs')
    const bonusKey = w?.detail?.attr?.bonusKey
    const bonusData = w?.detail?.attr?.bonusData
    if (!bonusKey || !bonusData || out[bonusKey] == null) return out
    const lv = Math.min(90, av.weapon.level || 90)
    const val = bonusData[String(lv)] ?? bonusData['90']
    if (val != null) out[bonusKey] = Number(val) || 0
  } catch (_) {}
  return out
}

/** 中文角色名 → gcsim 角色名（gcsim 用英文小写目录名） */
export const CHAR_MAP = {
  胡桃: 'hutao', 钟离: 'zhongli', 夜兰: 'yelan', 莫娜: 'mona', 班尼特: 'bennett',
  香菱: 'xiangling', 行秋: 'xingqiu', 枫原万叶: 'kazuha', 砂糖: 'sucrose', 纳西妲: 'nahida',
  芙宁娜: 'furina', 希诺宁: 'xilonen', 珐露珊: 'faruzan', 魈: 'xiao', 云堇: 'yunjin',
  申鹤: 'shenhe', 五郎: 'gorou', 九条裟罗: 'sara', 迪奥娜: 'diona', 托马: 'thoma',
  闲云: 'xianyun', 八重神子: 'yaemiko', 七七: 'qiqi', 温迪: 'venti', 菲谢尔: 'fischl',
  妮露: 'nilou', 白术: 'baizhu', 莱欧斯利: 'wriothesley', 流浪者: 'wanderer',
  茜特菈莉: 'citlali', 玛薇卡: 'mavuika', 爱可菲: 'escoffier', 丝柯克: 'skirk',
  阿蕾奇诺: 'arlecchino', 那维莱特: 'neuvillette', 雷电将军: 'raiden', 神里绫华: 'ayaka',
  甘雨: 'ganyu', 可莉: 'klee', 刻晴: 'keqing', 达达利亚: 'tartaglia', 阿贝多: 'albedo',
  艾尔海森: 'alhaitham', 安柏: 'amber', 神里绫人: 'ayato', 芭芭拉: 'barbara',
  北斗: 'beidou', 坎蒂丝: 'candace', 夏洛蒂: 'charlotte', 恰斯卡: 'chasca',
  夏沃蕾: 'chevreuse', 千织: 'chiori', 重云: 'chongyun', 柯莱: 'collei', 赛诺: 'cyno',
  迪希雅: 'dehya', 迪卢克: 'diluc', 多莉: 'dori', 艾梅莉埃: 'emilie', 优菈: 'eula',
  菲米尼: 'freminet', 嘉明: 'gaming', 鹿野院平藏: 'heizou', 琴: 'jean', 卡齐娜: 'kachina',
  卡维: 'kaveh', 绮良良: 'kirara', 珊瑚宫心海: 'kokomi', 莱依拉: 'layla', 丽莎: 'lisa',
  琳妮特: 'lynette', 林尼: 'lyney', 米卡: 'mika', 娜维娅: 'navia', 凝光: 'ningguang',
  诺艾尔: 'noelle', 欧洛伦: 'ororon', 雷泽: 'razor', 罗莎莉亚: 'rosaria', 早柚: 'sayu',
  赛索斯: 'sethos', 久岐忍: 'kuki', 希格雯: 'sigewinne', 提纳里: 'tighnari',
  瑶瑶: 'yaoyao', 宵宫: 'yoimiya', 梦见月瑞希: 'mizuki', 伊安珊: 'iansan',
  哥伦比娅: 'columbina', 伊涅芙: 'ineffa', 尼可: 'nicole', 奥黛塔: 'odette',
  菲林斯: 'flins', 兹白: 'zibai', 杜林: 'durin', 阿罗夏: 'alyosha', 奈芙尔: 'nefer',
  菈乌玛: 'lauma', 莉奈娅: 'linnea', 叶洛亚: 'illuga', 桑多涅: 'sandrone',
  布伦妮: 'prune', 法尔伽: 'varka',
  // gcsim 已实装、此前漏映射的一批（补上即可直接走 gcsim 路径）
  伊法: 'ifa', 克洛琳德: 'clorinde', 凯亚: 'kaeya', 埃洛伊: 'aloy', 基尼奇: 'kinich',
  塔利雅: 'dahlia', 烟绯: 'yanfei', 爱诺: 'aino', 玛拉妮: 'mualani', 瓦雷莎: 'varesa',
  荒泷一斗: 'itto', 蓝砚: 'lanyan', 辛焱: 'xinyan', 雅珂达: 'jahoda',
  // 以下 6 个是 gcsim 主线未收录、但 kirara-sim（gcsim 社区分支）已实现的新角色，
  // 帧数据从其源码解析后并入 data/gcsim-frames.json
  卡齐娜: 'kachina', 莉奈娅: 'linnea', 奈芙尔: 'nefer',
  洛恩: 'lohen', 沃雅妮莎: 'vodyanitsa', 薇斯纳: 'vesna',
  // 7.4 新角色（安娜丝塔夏/达妮卡/萍末/青枰）gcsim v2.51 主线未实装、也不在 kirara-sim 帧数据里，
  // 故意不写进 CHAR_MAP：让轴计算按「未支持」回退到 miao / 独立引擎（calc73 已补 7.4 数据）
}

/** 中文角色名 → gcsim 名 */
export function toGcsimChar (name) {
  return CHAR_MAP[name] || null
}

/**
 * 角色武器类型（miao detail.weapon：sword/polearm/claymore/catalyst/bow）。
 * 未注入 miao 或角色不存在返回 null（调用方按「不受 charge 限制」处理）。
 */
export function weaponTypeOf (name) {
  try {
    return _miao?.Character?.get?.(name, 'gs')?.detail?.weapon || null
  } catch (_) { return null }
}

/**
 * 名称映射（中文 → gcsim 内部名）
 *
 * 数据文件 data/gcsim-names.json 由 lunaris.moe 中英对照 + gcsim wasm 逐条校验生成：
 *   武器 245 条 / 套装 55 条。未收录的会走「占位替换」并在报告里标注。
 */
let NAMES = null
function nameData () {
  if (NAMES) return NAMES
  try {
    NAMES = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'data', 'gcsim-names.json'), 'utf8'))
  } catch (_) {
    NAMES = { weapons: {}, sets: {}, weaponMissing: [], setMissing: [] }
  }
  return NAMES
}

/** 中文武器名 → gcsim 武器名 */
export function toGcsimWeapon (name) {
  if (!name) return null
  const d = nameData()
  if (d.weapons[name]) return d.weapons[name]
  if (d.weaponMissing?.includes(name)) return null // gcsim 未收录
  // 兜底：去掉非 ASCII 后直接当 key（可能命中英文名）
  const ascii = String(name).toLowerCase().replace(/[^a-z0-9]/g, '')
  return ascii || null
}

/** 中文套装名 → gcsim 套装名 */
export function toGcsimSet (name) {
  if (!name) return null
  const d = nameData()
  if (d.sets[name]) return d.sets[name]
  if (d.setMissing?.includes(name)) return null
  const ascii = String(name).toLowerCase().replace(/[^a-z0-9]/g, '')
  return ascii || null
}

export { nameData }

/**
 * 生成完整 gcsim 配置
 * @param members 成员数组（含 av/char/sets）
 * @param opts.enemy 敌人
 * @param opts.script 动作脚本（多行字符串）
 * @param opts.iterations gcsim iteration 参数
 * @param opts.duration 模拟时长（秒）；设置后 gcsim 在此时刻硬性截止，
 *                      配合不带 hp= 的 target（非伤害模式）可稳定测「固定时长 DPS」。
 *                      注意：target 一旦带 hp= 会进入 DamageMode，duration 将被忽略。
 * @param opts.mode 面板模式（默认 delta = 只填圣遗物增量，是最准的口径；
 *        final = 直接填面板总值，会把武器/套装算两遍，仅调试用）
 * @param opts.calibratedStats { 角色名: ["atk%=1.0898", ...] } 校准结果；
 *        传入时对应角色用它，未覆盖的角色退回 panelStats（见 model/calibrate.js）
 */
export function buildConfig (members, opts = {}) {
  const {
    enemy = DEFAULT_ENEMY,
    script = '',
    iterations = 100,
    duration = null,
    mode = 'delta',
    calibratedStats = null,
  } = opts

  const e = typeof enemy === 'string' ? (findEnemy(enemy) || ENEMIES[DEFAULT_ENEMY]) : enemy

  const lines = []
  const optParts = [`swap_delay=12`, `iteration=${iterations}`, 'workers=1']
  if (duration) optParts.push(`duration=${duration}`)
  lines.push(`options ${optParts.join(' ')};`)
  lines.push('')

  const unresolved = []
  const usedCalibration = []
  for (const m of members) {
    const nm = memberName(m)
    const gName = toGcsimChar(nm)
    if (!gName) { unresolved.push(nm); continue }
    const calStats = calibratedStats?.[nm]
    if (Array.isArray(calStats) && calStats.length) usedCalibration.push(nm)
    lines.push(...charSection(m, { mode, calibratedStats: calStats }))
    lines.push('')
  }

  // 固定时长比较用：不带 hp=（非伤害模式 → 敌人不死，duration 生效且照常统计伤害）
  lines.push(duration
    ? `target lvl=${e.level} resist=${e.elementResist};`
    : targetLine(e, { hp: 'endless' }))
  lines.push('')

  // 起始角色 = 第一个（通常是辅助）
  const first = members.find(m => toGcsimChar(memberName(m)))
  if (first) lines.push(`active ${toGcsimChar(memberName(first))};`)

  // 动作脚本
  if (script) lines.push(script)

  return { config: lines.join('\n'), unresolved, usedCalibration }
}

export default {
  buildConfig, charSection, panelStats,
  toGcsimChar, toGcsimWeapon, toGcsimSet,
  CHAR_MAP, nameData,
}