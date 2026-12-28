/**
 * gcsim 配置生成器 —— 把 miao 面板翻译成 gcsim 配置文本
 *
 * 优先读取真实圣遗物词条，并把角色、武器和套装交给 gcsim 自行结算。
 * 缺少完整词条时，用面板减去模拟器已有的常驻增益；有校准数据时优先采用校准增量。
 * 未实装武器以同类型无被动武器占位，面板外的近似增益单列提示。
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

/** 只用同类型无被动的 1 级武器作占位，避免凭空增加西风产球与充能。 */
export function fallbackWeapon (char, av) {
  const raw = char?.weaponType || char?.weaponTypeName || char?.detail?.weapon || av?.weapon?.type ||
    weaponTypeOf(char?.name) || (av?.weapon?.name && _miao?.Weapon?.get?.(av.weapon.name, 'gs')?.type)
  const type = WEAPON_TYPE[raw] || String(raw || '').toLowerCase()
  return GEAR_APPROX.placeholderWeapons[type] || null
}

/**
 * 7.3 新装备的近似模型（gcsim v2.52.1+patched 尚未内置）。
 *
 * 这些条目如果不处理，旧逻辑会把「银昼/春潮」悄悄换成西风武器，把「肇史之遗」
 * 整套丢掉 —— 满命安娜丝塔夏的伤害会被严重低估。这里改为：
 *   · 用一星无被动武器占位（只提供 23.245 白值，不污染副词条/被动）；
 *   · 用「最终面板 + 静态化被动」反推 add stats；
 *   · 面板里已经计入的 2 件套不再重复加，只补面板外的条件效果。
 * 近似项都会进入 warnings，不能当成 gcsim 原生精确结果。
 */
export const GEAR_APPROX = {
  weapons: {
    银昼: {
      atkPct: 40,   // E/Q 后「白冕的遗礼」攻击 +40%（按覆盖处理）
      cdmg: 40,     // 仅星烁反应暴伤 +40%，这里保守按全暴伤近似
      er: 100,      // 18秒回10点不能由 add stats 表达；按每次循环回能近似为+100%充能
      note: '银昼：攻击+40%、星烁暴伤+40%按常驻近似；18秒回10能量以+100%充能等效近似，非逐次回能事件',
    },
    春潮: {
      atkPct: 32,   // 常驻 +16%，触发强化后再 +16%
      note: '春潮：按攻击+32%（强化后）近似；前台星超导增伤未计入',
    },
  },
  sets: {
    肇史之遗: {
      // 2 件套攻击 +18% 已计入 miao 面板；4 件套按「星火」几乎常驻近似。
      4: { cpct: 40 },
      note: '肇史之遗：4件套按星火覆盖时冰伤暴击+20%、星烁冰伤再+20% 近似（面板已含2件套攻击+18%）',
    },
  },
  // 一星武器 lvl=1 在 gcsim 里的白值（无副词条、无被动）。避免把占位武器算进真实面板。
  placeholderBaseAtk: 23.245,
  placeholderWeapons: {
    bow: 'huntersbow',
    claymore: 'wastergreatsword',
    polearm: 'beginnersprotector',
    sword: 'dullblade',
    catalyst: 'apprenticesnotes',
  },
}

// 突破边界需保留 80/80 与 80/90 的区别。无 promote 则沿用 miao 的未突破约定。
const LEVEL_CAPS = [20, 40, 50, 60, 70, 80, 90, 100]
function levelOf (item, max = 100) {
  const level = Math.min(max, Math.max(1, Math.round(Number(item?.level) || 90)))
  const lower = LEVEL_CAPS.findIndex(n => level <= n)
  const promote = Number(item?.promote) > lower && level === LEVEL_CAPS[lower] && level < max ? lower + 1 : lower
  return { level, promote, cap: LEVEL_CAPS[promote], start: LEVEL_CAPS[promote - 1] || 1 }
}

/** 武器白值、副属性和常驻被动使用同一套等级/突破数据，不借用 90 级数值。 */
function weaponAttrs (av) {
  const item = av?.weapon
  if (!item?.name || !_miao?.Weapon) return {}
  try {
    const weapon = _miao.Weapon.get(item.name, 'gs')
    const { level, promote, start } = levelOf(item, 90)
    const data = weapon?.calcAttr?.(level, promote)
    const source = weapon?.detail?.attr
    const lvKey = level === start && level > 1 ? level + '+' : level
    const atkBase = Number(data?.atkBase ?? source?.atk?.[lvKey] ?? source?.atk?.[level]) || 0
    const key = data?.attr?.key ?? source?.bonusKey
    const value = Number(data?.attr?.value ?? source?.bonusData?.[lvKey] ?? source?.bonusData?.[level]) || 0
    const bonus = key ? { [key]: value } : {}
    for (const buff of weapon?.getWeaponAffixBuffs?.(item.affix || 1, true) || []) {
      if (buff.isStatic) addValues(bonus, buff.data)
    }
    return { atkBase, bonus }
  } catch { return {} }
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
  // 面板已包含的常驻天赋：只在残缺词条反推或占位武器补偿时扣除。
  // 不读取角色伤害规则；正常圣遗物词条路径由 gcsim 自行应用这些天赋。
  if (char?.name === '行秋') addValues(implicit, { dmg: 20 })
  if (char?.name === '珊瑚宫心海') addValues(implicit, { cpct: -100, heal: 25 })
  return implicit
}

// 未识别武器也可用角色白值反推，避免把整把武器的白值从补偿中扣掉。
function charBaseAtk (char, av) {
  const { level, start, cap } = levelOf(av)
  const details = char?.detail?.attr?.details
  const left = (details?.[start + '+'] || details?.[start])?.[1]
  const right = details?.[cap]?.[1]
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null
  return left + (right - left) * (level - start) / (cap - start)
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

function conditionalSetBonus (setCounts) {
  const out = {}
  for (const [name, count] of Object.entries(setCounts)) {
    if (count >= 4) addValues(out, GEAR_APPROX.sets[name]?.[4])
  }
  return out
}

/** stats 同名键先合并，避免后面的近似加成覆盖原先的词条或校准值。 */
function mergeStats (stats, bonus) {
  const keys = { atkPct: 'atk%', hpPct: 'hp%', defPct: 'def%', cpct: 'cr', cdmg: 'cd', recharge: 'er', mastery: 'em', heal: 'heal' }
  const result = new Map(stats.map(x => x.split('=')))
  for (const [key, value] of Object.entries(bonus)) {
    const stat = keys[key]
    if (!stat || !value) continue
    const add = value / (stat === 'em' ? 1 : 100)
    result.set(stat, Number((Number(result.get(stat) || 0) + add).toFixed(6)))
  }
  return [...result].map(([key, value]) => key + '=' + value)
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

/** 一星占位武器：由面板总量补回真实武器的白值和副属性；原生套装按真实触发条件运行。 */
export function approxGearStats (av, char, setCounts = {}, mappedSets = {}) {
  const a = av?.attr || {}
  const wApprox = GEAR_APPROX.weapons[av?.weapon?.name] || {}
  const out = []
  const f = (v, digits = 4) => Number(Number(v || 0).toFixed(digits))
  const implicit = charImplicit(char, av)
  addValues(implicit, staticSetBonus(mappedSets, char))
  const wBase = weaponAttrs(av).atkBase || 0
  const charAtkBase = wBase && a.atkBase ? Math.max(0, a.atkBase - wBase) : (charBaseAtk(char, av) ?? a.atkBase ?? 0)
  const baseWithPlaceholder = charAtkBase + GEAR_APPROX.placeholderBaseAtk
  const targetAtk = (a.atk || 0) + (a.atkBase || 0) * (wApprox.atkPct || 0) / 100
  const atkFlat = targetAtk - baseWithPlaceholder * (1 + (implicit.atkPct || 0) / 100)
  if (atkFlat > 0) out.push('atk=' + f(atkFlat, 2))
  for (const key of ['hp', 'def']) {
    const flat = a[key] - a[key + 'Base'] * (1 + (implicit[key + 'Pct'] || 0) / 100)
    if (flat > 0.005) out.push(key + '=' + f(flat, 2))
  }
  const em = (a.mastery || 0) - (implicit.mastery || 0) - (implicit.em || 0)
  if (em) out.push('em=' + f(em, 2))
  const cr = (a.cpct ?? 5) + (wApprox.cpct || 0) - 5 - (implicit.cpct || 0)
  const cd = (a.cdmg ?? 50) + (wApprox.cdmg || 0) - 50 - (implicit.cdmg || 0)
  const er = (a.recharge ?? 100) + (wApprox.er || 0) - 100 - (implicit.recharge || 0)
  if (Math.abs(cr) > 1e-6) out.push('cr=' + f(cr / 100))
  if (Math.abs(cd) > 1e-6) out.push('cd=' + f(cd / 100))
  if (Math.abs(er) > 1e-6) out.push('er=' + f(er / 100))
  out.push(...panelBonuses(av, char, implicit))
  return mergeStats(out, conditionalSetBonus(setCounts))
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
  const talent = av.talent || {}
  const clampTalent = (v) => Math.min(10, Math.max(1, Math.round(v || 1)))
  const t = (k) => clampTalent(talent[k]?.original ?? av.originalTalent?.[k] ?? talent[k]?.level ?? 1)
  const { level, cap } = levelOf(av)
  lines.push(`${gcsimName} char lvl=${level}/${cap} cons=${av.cons || 0} talent=${t('a')},${t('e')},${t('q')};`)

  const w = av.weapon || {}
  const mappedWeapon = toGcsimWeapon(w.name)
  const warn = msg => opts.warnings?.push(name + '：' + msg)
  if (mappedWeapon) {
    const weapon = levelOf(w, 90)
    lines.push(`${gcsimName} add weapon="${mappedWeapon}" refine=${w.affix || 1} lvl=${weapon.level}/${weapon.cap};`)
  } else {
    const placeholder = fallbackWeapon(char, av)
    if (!placeholder) { warn('未识别武器类型'); return [] }
    // 1/90 会让占位武器提前获得所有突破白值；1/20 才是零突破。
    lines.push(`${gcsimName} add weapon="${placeholder}" refine=1 lvl=1/20;`)
    const note = GEAR_APPROX.weapons[w.name]?.note || (w.name || '未知武器') + '的额外被动未计入'
    warn('未实装武器 ' + note + '；用一星' + placeholder + '占位，按面板补偿')
  }

  const mappedSets = {}
  const missingSets = {}
  for (const [setName, count] of Object.entries(member.sets || av.artis?.sets || {})) {
    if (count < 2) continue
    const gName = toGcsimSet(setName)
    if (gName) {
      mappedSets[setName] = count
      lines.push(`${gcsimName} add set="${gName}" count=${count >= 4 ? 4 : 2};`)
    } else {
      missingSets[setName] = count
      const def = GEAR_APPROX.sets[setName]
      if (!def) warn(setName + ' 未实装，面板外的套装增益未计入')
      else if (count >= 4) warn('近似路径：' + def.note)
    }
  }
  let stats
  if (!mappedWeapon) {
    // 常规校准目标把武器白值当作原生白值，不适用于一星占位替换。
    stats = approxGearStats(av, char, missingSets, mappedSets)
  } else {
    const mode = opts.mode || 'delta'
    const raw = mode === 'delta' && artifactStats(av.artis)
    stats = raw || panelStats(av, { mode, char, mappedSets })
    // 直接汇总圣遗物词条时不含套装，面板反推和校准则已含未实装套装的静态加成。
    if (raw && Object.keys(missingSets).length) {
      const staticBonus = staticSetBonus(missingSets, char)
      if (missingSets.肇史之遗 && staticBonus.atkPct == null) staticBonus.atkPct = 18
      stats = mergeStats(stats, staticBonus)
    }
    // 校准只覆盖双暴/充能/精通和攻防血；元素、物理及治疗加成仍须从圣遗物读取。
    const calibrated = opts.calibratedStats
    if (Array.isArray(calibrated) && calibrated.length) {
      const extra = new Set([...Object.values(ELEM_STAT), 'heal'])
      for (const part of calibrated) extra.delete(part.split('=')[0])
      stats = [...calibrated, ...stats.filter(part => extra.has(part.split('=')[0]))]
    }
    // 冰伤暴击等条件值不在基础面板内，在覆盖校准值后补且仅补一次。
    stats = mergeStats(stats, conditionalSetBonus(missingSets))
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
  return ascii && Object.values(d.weapons).includes(ascii) ? ascii : null
}

/** 中文套装名 → gcsim 套装名 */
export function toGcsimSet (name) {
  if (!name) return null
  const d = nameData()
  if (d.sets[name]) return d.sets[name]
  if (d.setMissing?.includes(name)) return null
  const ascii = String(name).toLowerCase().replace(/[^a-z0-9]/g, '')
  return ascii && Object.values(d.sets).includes(ascii) ? ascii : null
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
