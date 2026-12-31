/**
 * gcsim 配置生成器 —— 把 miao 面板翻译成 gcsim 配置文本
 *
 * 优先读取真实圣遗物词条，并把角色、武器和套装交给 gcsim 自行结算。
 * 缺少完整词条时，优先采用匹配的校准增量，否则从面板中扣除已计入的常驻增益。
 * 武器和已激活的套装必须有引擎实现；不允许占位替换或把条件被动算成常驻属性。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

import { targetLine } from './enemy.js'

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

// 突破边界需保留 80/80 与 80/90 的区别。无 promote 则沿用 miao 的未突破约定。
const LEVEL_CAPS = [20, 40, 50, 60, 70, 80, 90, 100]
function levelOf (item, max = 100) {
  const level = Math.min(max, Math.max(1, Math.round(Number(item?.level) || 90)))
  const lower = LEVEL_CAPS.findIndex(n => level <= n)
  const promote = Number(item?.promote) > lower && level === LEVEL_CAPS[lower] && level < max ? lower + 1 : lower
  return { level, promote, cap: LEVEL_CAPS[promote], start: LEVEL_CAPS[promote - 1] || 1 }
}

/** 武器副属性和常驻被动使用同一套等级/突破数据，不借用 90 级数值。 */
function weaponAttrs (av) {
  const item = av?.weapon
  if (!item?.name || !_miao?.Weapon) return {}
  try {
    const weapon = _miao.Weapon.get(item.name, 'gs')
    const { level, promote, start } = levelOf(item, 90)
    const data = weapon?.calcAttr?.(level, promote)
    const source = weapon?.detail?.attr
    const lvKey = level === start && level > 1 ? level + '+' : level
    const key = data?.attr?.key ?? source?.bonusKey
    const value = Number(data?.attr?.value ?? source?.bonusData?.[lvKey] ?? source?.bonusData?.[level]) || 0
    const passive = {}
    for (const buff of weapon?.getWeaponAffixBuffs?.(item.affix || 1, true) || []) {
      if (buff.isStatic) addValues(passive, buff.data)
    }
    const bonus = key ? { [key]: value } : {}
    addValues(bonus, passive)
    return { bonus, passive }
  } catch { return {} }
}

/** 面板可能只含春潮的攻击副词条，不含精炼常驻被动。这里只用于校准目标，
 * 不把它写进 add stats；临时强化和前台增伤只由引擎的命中事件触发。 */
export function missingWeaponAtkRate (av) {
  const item = av?.weapon
  if (!item?.name || toGcsimWeapon(item.name) !== 'chunchao') return 0
  const permanent = 12 + 4 * Number(item.affix ?? 1)
  const included = weaponAttrs(av).passive?.atkPct ?? 0
  return Math.max(0, permanent - included) / 100
}

function addValues (target, data) {
  for (const [key, value] of Object.entries(data || {})) {
    if (Number.isFinite(value)) target[key] = (target[key] || 0) + value
  }
}

// miao 的 detail.growAttr 是满突破数值；以当前阶段的属性表为准。
function charImplicit (char, av) {
  const g = char?.detail?.growAttr || char?.growAttr
  const meta = char?.detail?.attr
  const { cap } = levelOf(av)
  const rawKey = meta?.keys?.[3] || g?.key
  const key = { atkpct: 'atkPct', hppct: 'hpPct', defpct: 'defPct' }[rawKey?.toLowerCase()] || rawKey
  const value = Number(meta?.details?.[cap]?.[3] ?? g?.value) || 0
  const implicit = key ? { [key]: value } : {}
  // miao Attr.calc 与本地模拟器均另计这三位的固有精通；并非圣遗物词条。
  const em = { 菈乌玛: 200, 奈芙尔: 100, 米提亚: 100 }[char?.name]
  if (em) implicit.mastery = (implicit.mastery || 0) + em
  // 面板已包含的常驻天赋：只在残缺词条反推时扣除。
  // 不读取角色伤害规则；正常圣遗物词条路径由 gcsim 自行应用这些天赋。
  if (char?.name === '行秋') addValues(implicit, { dmg: 20 })
  if (char?.name === '珊瑚宫心海') addValues(implicit, { cpct: -100, heal: 25 })
  return implicit
}

/** 角色面板已经包含 miao 的常驻套装；只扣除会在 gcsim 重新生效的部分。 */
function staticSetBonus (sets, char) {
  const out = {}
  for (const [name, count] of Object.entries(sets || {})) {
    if (count < 2) continue
    for (const n of count >= 4 ? [2, 4] : [2]) {
      const buffs = _miao?.ArtifactSet?.getArtisSetBuff?.(name, n, 'gs') || []
      for (const buff of buffs) {
        if (!buff.isStatic || (buff.elem && !char?.isElem?.(buff.elem))) continue
        addValues(out, buff.data)
      }
    }
  }
  return out
}

// miao 的同色杯、部分套装及角色突破统一记为 dmg，物理加成另记为 phy。
function panelBonuses (av, char, implicit) {
  const a = av.attr || {}
  const out = []
  const push = (key, n) => { if (n > 0.0005) out.push(key + '=' + Number((n / 100).toFixed(5))) }
  push('heal', (a.heal || 0) - (implicit.heal || 0))
  for (const [elem, key] of Object.entries(ELEM_STAT)) {
    const own = elem === (char?.elem || av.elem)
    const cup = av.artis?.[4]?.main
    // 异色杯在 miao 的面板会合并成 diffelem，仍可从杯子主词条恢复元素类型。
    const value = a[elem] ?? (own ? a.dmg : cup?.key === elem ? cup.value : 0)
    push(key, (value || 0) - (implicit[elem] || 0) - (own ? implicit.dmg || 0 : 0))
  }
  return out
}

// 直接汇总圣遗物主副词条，避免面板反推漏掉元素杯、重复武器被动。
export function artifactStats (artis) {
  const keys = { ...ELEM_STAT, hp: 'hp%', atk: 'atk%', def: 'def%', hpPlus: 'hp', atkPlus: 'atk', defPlus: 'def', cpct: 'cr', cdmg: 'cd', mastery: 'em', recharge: 'er', heal: 'heal' }
  const stats = new Map()
  for (let i = 1; i <= 5; i++) {
    const piece = artis?.[i]
    if (!piece?.main || !Array.isArray(piece.attrs) || !piece.attrs.length) return null
    for (const attr of [piece.main, ...piece.attrs]) {
      const key = keys[attr?.key]
      if (!key || !Number.isFinite(attr.value)) return null
      const scale = ['hp', 'atk', 'def', 'em'].includes(key) ? 1 : 100
      stats.set(key, (stats.get(key) || 0) + attr.value / scale)
    }
  }
  return [...stats].map(([key, value]) => key + '=' + Number(value.toFixed(5)))
}

/**
 * 生成单个角色的 gcsim 配置段
 * @param member  buildCtx 出来的成员对象（含 av/char）
 * @param opts.game 目前只支持 gs
 * @param opts.calibratedStats  校准出的 stats 数组（如 ["atk%=1.0898", "atk=328.3"]）。
 *        仅用于词条不完整的面板；不能覆盖真实圣遗物。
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
  const talent = av.talent || {}
  const clampTalent = (v) => Math.min(10, Math.max(1, Math.round(v || 1)))
  const t = (k) => clampTalent(talent[k]?.original ?? av.originalTalent?.[k] ?? talent[k]?.level ?? 1)
  const { level, cap } = levelOf(av)
  lines.push(`${gcsimName} char lvl=${level}/${cap} cons=${av.cons || 0} talent=${t('a')},${t('e')},${t('q')};`)

  const w = av.weapon || {}
  const { weapon, mappedSets } = resolveEquipment(member)
  const weaponLv = levelOf(w, 90)
  lines.push(gcsimName + ' add weapon="' + weapon + '" refine=' + (w.affix || 1) + ' lvl=' + weaponLv.level + '/' + weaponLv.cap + ';')
  for (const [setName, count] of Object.entries(mappedSets)) {
    lines.push(gcsimName + ' add set="' + toGcsimSet(setName) + '" count=' + count + ';')
  }
  const mode = opts.mode || 'delta'
  const raw = mode === 'delta' && artifactStats(av.artis)
  let stats = raw || panelStats(av, { mode, char, mappedSets })
  // 校准只覆盖双暴/充能/精通和攻防血；元素、物理及治疗加成仍须从圣遗物读取。
  const calibrated = opts.calibratedStats
  if (!raw && mode === 'delta' && Array.isArray(calibrated) && calibrated.length) {
    const extra = new Set([...Object.values(ELEM_STAT), 'heal'])
    for (const part of calibrated) extra.delete(part.split('=')[0])
    stats = [...calibrated, ...stats.filter(part => extra.has(part.split('=')[0]))]
  }
  if (stats.length) lines.push(`${gcsimName} add stats ${stats.join(' ')};`)

  return lines
}

/** 词条不完整时，由面板反推增量；百分比属性及武器被动不可重复结算。 */
export function panelStats (av, { mode = 'delta', char = null, mappedSets = {} } = {}) {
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
  const implicit = charImplicit(char, av)
  addValues(implicit, weaponAttrs(av).bonus)
  addValues(implicit, staticSetBonus(mappedSets, char))
  for (const key of ['atk', 'hp', 'def']) {
    const bonus = implicit[key + 'Pct'] || 0
    const totalPct = sa[key]?.pct ?? bonus
    // 固定值反推必须使用完整的百分比，不能先扣除武器/突破部分再求差。
    const flat = sa[key]?.plus ?? (a[key] || 0) - (a[key + 'Base'] || 0) * (1 + totalPct / 100)
    const delta = pct(totalPct - bonus)
    if (delta > 0) out.push(key + '%=' + delta)
    if (flat > 0.0005) out.push(key + '=' + Number(flat.toFixed(3)))
  }

  // ② 扣除基础值与已由模拟器声明的突破、武器、套装。
  const cr = (a.cpct || 0) - 5 - (implicit.cpct || 0)
  const cd = (a.cdmg || 0) - 50 - (implicit.cdmg || 0)
  const er = (a.recharge || 0) - 100 - (implicit.recharge || 0)
  const em = (a.mastery || 0) - (implicit.mastery || 0) - (implicit.em || 0)
  if (pct(cr) > 0) out.push(`cr=${pct(cr)}`)
  if (pct(cd) > 0) out.push(`cd=${pct(cd)}`)
  if (pct(er) > 0) out.push(`er=${pct(er)}`)
  if (em > 0.0005) out.push(`em=${Number(em.toFixed(3))}`)

  out.push(...panelBonuses(av, char, implicit))
  return out
}

// 由宿主注入，避免本模块顶层依赖 miao。
let _miao = null
export function injectMiao (models) { _miao = models }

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
  // 本机打补丁的 v2.52.1+patched 已实现 7.3 新角色；仅别名映射，默认循环仍需专门校验。
  安娜丝塔夏: 'anastasya', 安娜斯塔夏: 'anastasya', 达妮卡: 'danica', 丹妮卡: 'danica', 米提亚: 'mitya',
  瓦列里: 'valeriy', 瓦莱里: 'valeriy',
  // gcsim 已实装、此前漏映射的一批（补上即可直接走 gcsim 路径）
  伊法: 'ifa', 克洛琳德: 'clorinde', 凯亚: 'kaeya', 埃洛伊: 'aloy', 基尼奇: 'kinich',
  塔利雅: 'dahlia', 烟绯: 'yanfei', 爱诺: 'aino', 玛拉妮: 'mualani', 瓦雷莎: 'varesa',
  荒泷一斗: 'itto', 蓝砚: 'lanyan', 辛焱: 'xinyan', 雅珂达: 'jahoda',
  // 以下 3 个是 gcsim 主线未收录、但 kirara-sim（gcsim 社区分支）已实现的新角色，
  // 帧数据从其源码解析后并入 data/gcsim-frames.json
  洛恩: 'lohen', 沃雅妮莎: 'vodyanitsa', 薇斯纳: 'vesna',
  // 明确指定元素和主角的内部键；不把未注明元素的「旅行者」自动猜成某元素。
  '旅行者·草（空）': 'aetherdendro', '旅行者·岩（空）': 'aethergeo', '旅行者·冰（空）': 'aethercryo',
  '旅行者·风（空）': 'aetheranemo', '旅行者·火（空）': 'aetherpyro',
  // 缺少可靠映射时由调用方报告未支持，不切换到其他伤害公式。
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
 * 中文名称精确匹配；纯英文内部标识可以忽略空格和连接符。
 * 不从未知中文名称中截取英文片段，否则「未实装bow」等会命中错误装备。
 */
let NAMES = null
function nameData () {
  if (NAMES) return NAMES
  const data = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'data', 'gcsim-names.json'), 'utf8'))
  if (!Object.keys(data?.weapons || {}).length || !Object.keys(data?.sets || {}).length) {
    throw new Error('gcsim-names.json 装备映射不完整')
  }
  NAMES = data
  return data
}

function gearKey (table, name) {
  if (typeof name !== 'string' || !name.trim()) return null
  name = name.trim()
  if (Object.hasOwn(table, name)) return table[name]
  if (!/^[A-Za-z0-9 _-]+$/.test(name)) return null
  const key = name.toLowerCase().replace(/[ _-]/g, '')
  return Object.values(table).includes(key) ? key : null
}

export function toGcsimWeapon (name) {
  return gearKey(nameData().weapons, name)
}

export function toGcsimSet (name) {
  return gearKey(nameData().sets, name)
}

export class EquipmentError extends Error {}

// 配套源码的 talkingstick 仅调用 common.NewNoEffect；不能把“可装载”当成被动已实现。
const INCOMPLETE_WEAPONS = { talkingstick: '被动尚未实现，仅有基础属性' }

/** 明确暴露引擎默认假设；这些说明不是额外增益，也不会改变面板或强行触发效果。 */
export function equipmentWarnings (member) {
  const weapon = toGcsimWeapon(member?.av?.weapon?.name || member?.weapon?.name)
  const notes = {
    kitaincrossspear: '喜多院扣能默认在命中后23帧，近似公开实测22～24帧区间；EQ是否成功仍由角色收招与实际能量判定',
    katsuragikirinagamasa: '桂木扣能默认在命中后23帧，近似公开实测22～24帧区间；爱诺收招较慢，仍保留QE对照候选',
    blacktassel: '黑缨枪对史莱姆增伤未实现；当前按通用目标、不含该特攻计算',
    sapwoodblade: '原木刀未指定拾取延迟，按不拾取种识之叶计算，不含拾取精通',
    forestregalia: '森林王器未指定拾取延迟，按不拾取种识之叶计算，不含拾取精通',
    moonpiercer: '贯月矢未指定拾取延迟，按不拾取苏生之叶计算，不含拾取攻击加成',
    ultimateoverlordsmegamagicsword: '究极霸王超级魔剑按引擎默认已帮助6位美露莘计算；面板未提供任务进度',
    harbingerofdawn: '黎明神剑按模拟中的实际生命比例判定；通用木桩不会自动造成敌人伤害',
    serpentspine: '螭骨剑从0层随时间叠层；通用木桩不会自动模拟受击掉层',
    sacrificialjade: '遗祀玉珑不预置开局后台增益，按本次模拟实际前后台时间触发',
    lostprayertothesacredwinds: '四风原典不预置开局层数，按本次模拟实际站场时间叠层',
    alleyhunter: '暗巷猎手不预置开局层数，按本次模拟实际前后台时间叠层',
  }
  const out = notes[weapon] ? [memberName(member) + '：' + notes[weapon]] : []
  for (const [name, count] of Object.entries(member?.sets ?? member?.av?.artis?.sets ?? {})) {
    if (count >= 1 && ['祭火之人','祭水之人','祭雷之人','祭冰之人'].includes(name)) out.push(memberName(member) + '：' + name + '1件套元素附着时长缩短未实现，不影响通用木桩伤害')
    const key = toGcsimSet(name)
    if ((key === 'lavawalker' || key === 'thundersoother') && count >= 2) out.push(memberName(member) + '：' + name + '2件套抗性效果未实现；4件套伤害条件由引擎另行判定')
    if (key === 'defenderswill' && count >= 4) out.push(memberName(member) + '：守护之心4件套抗性效果未实现')
    if (key === 'huskofopulentdreams' && count >= 4) out.push(memberName(member) + '：华馆从0层按前后台事件叠层，未预置开战前满层')
  }
  return out
}

/** 同一入口供整轴、配队、校准及角色评价使用。散件不激活套装时仍保留主副词条。 */
export function resolveEquipment (member) {
  const { av, char } = member
  const item = av?.weapon || {}
  const name = memberName(member)
  const weapon = toGcsimWeapon(item.name)
  const errors = []
  if (!weapon) errors.push(item.name ? '未实装武器「' + item.name + '」' : '面板缺少武器')
  if (INCOMPLETE_WEAPONS[weapon]) errors.push('未完整实装武器「' + item.name + '」：' + INCOMPLETE_WEAPONS[weapon])
  const type = value => WEAPON_TYPE[value] || String(value || '').toLowerCase()
  const expected = type(char?.detail?.weapon || char?.weaponType || char?.weaponTypeName)
  const actual = type((weapon && _miao?.Weapon?.get?.(item.name, 'gs')?.type) || item.type)
  if (weapon && expected && actual && expected !== actual) errors.push('武器「' + item.name + '」类型不匹配')
  const refine = Number(item.affix ?? 1)
  if (!Number.isInteger(refine) || refine < 1 || refine > 5) errors.push('武器精炼等级无效：' + item.affix)
  const mappedSets = Object.create(null)
  const sets = member.sets ?? av?.artis?.sets ?? {}
  let total = 0
  const used = new Set()
  for (const [setName, value] of Object.entries(sets)) {
    const n = Number(value)
    if (!Number.isInteger(n) || n < 0 || n > 5) {
      errors.push('套装「' + setName + '」件数无效：' + value)
      continue
    }
    total += n
    if (n < 2) continue
    const count = n >= 4 ? 4 : 2
    const key = toGcsimSet(setName)
    if (!key || (key === 'yaotianfengcuihuayin' && count === 4)) {
      errors.push('未完整实装套装「' + setName + '」' + count + '件套')
      continue
    }
    if (used.has(key)) errors.push('套装重复：' + setName)
    used.add(key)
    mappedSets[setName] = count
  }
  if (total > 5) errors.push('圣遗物件数超过五件')
  if (errors.length) throw new EquipmentError(name + '：' + errors.join('；'))
  return { weapon, mappedSets }
}

export { nameData }

/**
 * 生成完整 gcsim 配置
 * @param members 成员数组（含 av/char/sets）
 * @param opts.enemy 敌人
 * @param opts.enemyLv 覆盖模拟等级；未指定敌人时使用插件默认等级
 * @param opts.script 动作脚本（多行字符串）
 * @param opts.iterations gcsim iteration 参数
 * @param opts.duration 模拟时长（秒）；设置后 gcsim 在此时刻硬性截止，
 *                      配合不带 hp= 的 target（非伤害模式）可稳定测「固定时长 DPS」。
 *                      注意：target 一旦带 hp= 会进入 DamageMode，duration 将被忽略。
 * @param opts.mode 面板模式（默认 delta = 只填圣遗物增量，是最准的口径；
 *        final = 直接填面板总值，会把武器/套装算两遍，仅调试用）
 * @param opts.calibratedStats { 角色名: ["atk%=1.0898", ...] } 校准结果；
 *        只在圣遗物词条不完整时复用（见 model/calibrate.js）
 */
export function buildConfig (members, opts = {}) {
  const {
    enemy,
    script = '',
    iterations = 100,
    duration = null,
    mode = 'delta',
    calibratedStats = null,
  } = opts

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
  lines.push(targetLine(enemy, { level: opts.enemyLv, timed: !!duration }))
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
