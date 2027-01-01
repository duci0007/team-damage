/**
 * 独立伤害计算引擎 — 不依赖 miao-plugin 的 calc.js
 *
 * ── 为什么要有它 ──────────────────────────────────────────
 * miao 的伤害能力全部写在 `resources/meta-gs/character/<角色>/calc.js` 里：
 * 每个角色一份手写脚本，新角色要等作者补完才能算。桑多涅这类 7.x 体系角色
 * 一旦 calc.js 没跟上，整条伤害链路就返回 null。
 *
 * 本引擎走另一条路：**只用计算工具的结构化数据（data/calc73）+ 分乘区公式**
 * 直接算，不读任何 calc.js。只要 7.2 数据里有这个角色的天赋倍率，就能算。
 *
 * ── 数据来源 ──────────────────────────────────────────────
 *   data/calc73/characters.json  角色各等级三围 + 天赋倍率 LV1~15 + 命座
 *   data/calc73/weapons.json     武器 Lv1~90 白值与副属性
 *   data/calc73/formulas.json    分乘区公式表（含星超导等 7.x 反应）
 *
 * ── 计算模型（与官方口径一致）────────────────────────────
 *   单次伤害 = 基础区 × 倍率区 × 增伤区 × 暴击区 × 反应区 × 防御区 × 抗性区
 *
 *   基础区 = 攻击力（面板总攻击；生命/防御系角色用对应属性）
 *   倍率区 = 技能倍率 × (1 + 倍率提升)
 *   增伤区 = 1 + 元素伤害加成 + 全增伤 + 技能类型增伤
 *   暴击区 = 1 + 暴击伤害（暴击） / 1 + 暴击率×暴击伤害（期望）
 *   反应区 = 增幅/剧变/激化/月曜/星烁，各自的精通曲线（见 REACTION_CURVES）
 *   防御区 = (角色等级+100) / [(角色等级+100) + (敌人等级+100)×(1-无视防御)×(1-减防)]
 *   抗性区 = 1 - 抗性（抗性≥0）；1 - 抗性/2（抗性<0）
 *
 * ── 与 element.js 的分工 ──────────────────────────────────
 *   element.js：决定「这一下能不能打反应、吃什么倍率、场上残留多少」
 *   本引擎：拿到反应类型后，把反应乘区算进去，输出最终伤害数字
 * 两者可以单独用，也可以串起来做逐击推演（见 calcRotation）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ELEM_ZH } from './element.js'
import { stacksToMult } from './stellar-conduct.js'

const _dirname = path.dirname(fileURLToPath(import.meta.url))

/** 元素中文 → 内部键（与计算工具 / miao 对齐） */
const ELEM_KEY = {
  火: 'pyro', 水: 'hydro', 风: 'anemo', 雷: 'electro',
  草: 'dendro', 冰: 'cryo', 岩: 'geo', 物理: 'phys', phys: 'phys',
}

/* ============================== 精通曲线 ============================== */

/**
 * 各反应的精通加成曲线（取自 7.2 formulas.json 反应区 + 官方公式）
 *   pct     增幅：2.78 × M / (M + 1400)
 *   fusion  剧变：16 × M / (M + 2000)
 *   bonus   激化：5 × M / (M + 1200)
 *   shield  结晶：4.44 × M / (M + 1400)
 *   lunar   月曜：6 × M / (M + 2000)
 *   stellar 星烁：6 × M / (M + 2000)
 */
const MASTERY_CURVE = {
  pct: m => 2.78 * m / (m + 1400),
  fusion: m => 16 * m / (m + 2000),
  bonus: m => 5 * m / (m + 1200),
  shield: m => 4.44 * m / (m + 1400),
  lunar: m => 6 * m / (m + 2000),
  stellar: m => 6 * m / (m + 2000),
}

/**
 * 反应定义
 *  base    基础倍率（增幅类）或不使用
 *  curve   用哪条精通曲线
 *  kind    amp(增幅，乘在伤害上) / catalyze(激化，加进基础区) / transform(剧变，独立伤害)
 */
const REACTIONS = {
  vaporize: { zh: '蒸发', kind: 'amp', base: { pyro: 1.5, hydro: 2.0 }, curve: 'pct' },
  melt: { zh: '融化', kind: 'amp', base: { pyro: 2.0, cryo: 1.5 }, curve: 'pct' },
  aggravate: { zh: '超激化', kind: 'catalyze', base: 1.15, curve: 'bonus' },
  spread: { zh: '蔓激化', kind: 'catalyze', base: 1.25, curve: 'bonus' },
  overloaded: { zh: '超载', kind: 'transform', base: 2.75, curve: 'fusion' },
  electrocharged: { zh: '感电', kind: 'transform', base: 2.0, curve: 'fusion' },
  superconduct: { zh: '超导', kind: 'transform', base: 1.5, curve: 'fusion' },
  swirl: { zh: '扩散', kind: 'transform', base: 0.6, curve: 'fusion' },
  bloom: { zh: '绽放', kind: 'transform', base: 2.0, curve: 'fusion' },
  hyperbloom: { zh: '超绽放', kind: 'transform', base: 3.0, curve: 'fusion' },
  burgeon: { zh: '烈绽放', kind: 'transform', base: 3.0, curve: 'fusion' },
  shattered: { zh: '碎冰', kind: 'transform', base: 3.0, curve: 'fusion' },
  burning: { zh: '燃烧', kind: 'transform', base: 0.25, curve: 'fusion' },
  // 7.x 新体系
  stellarConduct: { zh: '星超导', kind: 'transform', base: 1.45, curve: 'stellar', elevated: true, canCrit: true },
  stellarSwirl: { zh: '星扩散', kind: 'transform', base: 0.75, curve: 'stellar', elevated: true, canCrit: true },
  lunarCharged: { zh: '月感电', kind: 'transform', base: 1.8, curve: 'lunar', elevated: true, canCrit: true },
  lunarBloom: { zh: '月绽放', kind: 'transform', base: 2.0, curve: 'lunar', elevated: true },
  lunarCrystallize: { zh: '月结晶', kind: 'transform', base: 0.96, curve: 'lunar', elevated: true, canCrit: true },
}

// element.js 保留原始事件名用于中文显示，伤害侧统一映射到同一张倍率表。
const REACTION_KEYS = { overload: 'overloaded', electroCharged: 'electrocharged', shatter: 'shattered', hyperBloom: 'hyperbloom' }
export function damageReactionKey (key) {
  return REACTION_KEYS[key] || key
}

/**
 * 剧变反应的基础伤害（按角色等级）
 * 剧变伤害 = 等级系数 × 反应基础倍率 × (1 + 精通加成 + 反应伤害加成) × 抗性区
 *
 * 等级系数取 7.2 公式表「等级系数」：Lv90 = 1446.85（与 miao eleBaseDmg×4、gcsim 一致）。
 * 完整 1~100 表在 data/level-mult.json（由 miao eleBaseDmg × 4 生成，92 档）。
 * 旧表写的是 388.6（≈ 1446.85/4 的误抄），会让超导/扩散/超载等剧变低 3.7 倍。
 */
const LEVEL_BASE = {
  1: 17.164, 20: 80.584, 40: 207.384, 50: 323.6, 60: 492.884, 70: 765.64, 80: 1077.444, 90: 1446.852, 95: 1561.468, 100: 1674.808,
}

let _levelTable = null
function levelTable () {
  if (_levelTable) return _levelTable
  try {
    _levelTable = JSON.parse(fs.readFileSync(path.join(_dirname, '../data/level-mult.json'), 'utf8'))
  } catch { _levelTable = null }
  return _levelTable
}

/** 取最接近（不超过）的等级基础值 */
function levelBase (lv) {
  const tbl = levelTable() || LEVEL_BASE
  const keys = Object.keys(tbl).map(Number).sort((a, b) => a - b)
  let best = keys[0]
  for (const k of keys) if (k <= lv) best = k
  return tbl[best]
}

/* ============================== 属性工具 ============================== */

/** 统一取属性：支持 {atk: 3000} 或 miao 的 attr 对象 */
function attrNum (attr, key) {
  if (!attr) return 0
  const v = attr[key]
  if (typeof v === 'number') return v
  if (v && typeof v === 'object') return Number(v.total ?? v.value ?? 0)
  return 0
}

// 双属性的每项单独乘对应面板值；不能先相加倍率再乘某个单一属性。
function scaledDamage (attr, scaling, mult, terms) {
  if (terms?.length) return terms.reduce((sum, term) => sum + attrNum(attr, term.scaling) * term.mult, 0)
  return attrNum(attr, scaling) * mult
}
function masteryOf (attr) { return attrNum(attr, 'mastery') }
function cpctOf (attr) { return attrNum(attr, 'cpct') / 100 }
function cdmgOf (attr) { return attrNum(attr, 'cdmg') / 100 }
/** 增伤：attr.dmg 是元素伤害加成（%），可能含全增伤 */
function dmgBonusOf (attr) { return attrNum(attr, 'dmg') / 100 }

/* ============================== 乘区 ============================== */

/**
 * 防御区
 * @param {number} charLv 角色等级
 * @param {number} enemyLv 敌人等级
 * @param {number} ignoreDef 无视防御比例（0~1）
 * @param {number} defReduction 减防比例（0~1）
 */
export function defenseZone (charLv = 90, enemyLv = 103, ignoreDef = 0, defReduction = 0) {
  const cl = charLv + 100
  // 正向减防最多90%，无视防御最多100%；负减防仍表示敌人防御提升。
  const el = (enemyLv + 100) * (1 - Math.min(1, ignoreDef)) * (1 - Math.min(0.9, defReduction))
  return cl / (cl + el)
}

/**
 * 抗性区（与 7.2 公式表「抗性区」一致，三个区间都要处理）
 *   R < 0      : 1 - R/2
 *   0 <= R <= 0.75 : 1 - R
 *   R > 0.75   : 1 / (1 + 4R)
 * 旧实现只处理前两段；>75% 抗性（如 100% 抗性怪）会算成 0 甚至负数。
 */
export function resistanceZone (res = 0.1, resReduction = 0) {
  const final = res - resReduction
  if (final >= 0.75) return 1 / (1 + 4 * final)
  if (final >= 0) return 1 - final
  return 1 - final / 2
}

/**
 * 暴击区
 * @param {number} cpct 暴击率（0~1）
 * @param {number} cdmg 暴击伤害（0~1）
 * @param {'crit'|'expect'|'nocrit'} mode
 */
export function critZone (cpct, cdmg, mode = 'expect') {
  if (mode === 'crit') return 1 + cdmg
  if (mode === 'nocrit') return 1
  return 1 + Math.min(1, Math.max(0, cpct)) * cdmg
}

/**
 * 反应乘区
 * @param {string} reaction 反应 key（REACTIONS 的键），null 表示无反应
 * @param {number} mastery 元素精通
 * @param {string} elem 触发元素（决定增幅倍率，如蒸发火1.5/水2.0）
 * @param {{reactionBonus?:number,ampBonus?:number,elevated?:number,fypct?:number,astralBonus?:number}} opts
 *   elevated   擢升比例（0.2 = +20%，月曜/星烁专属）
 * @returns {{kind:string, mult:number, bonus:number, detail:string}}
 */
export function reactionZone (reaction, mastery = 0, elem = '', opts = {}) {
  const def = REACTIONS[damageReactionKey(reaction)]
  if (!def) return { kind: 'none', mult: 1, bonus: 0, detail: '无反应' }

  const curve = MASTERY_CURVE[def.curve] || (() => 0)
  // 精通曲线返回的是**比例**（如 300 精通 → 16×300/2300 = 2.087 即 +208.7%），
  // 不能再 /100（旧实现多除了 100，所有反应的精通加成几乎归零）
  const masteryBonus = curve(mastery)
  const reactionBonus = Number(opts.reactionBonus) || 0

  if (def.kind === 'amp') {
    // 增幅：反应区 = 基础倍率 × (1 + 精通提升 + 反应伤害加成)
    const key = ELEM_KEY[elem] || elem
    const base = def.base[key] ?? Object.values(def.base)[0]
    const mult = base * (1 + masteryBonus + reactionBonus + (opts.ampBonus || 0))
    return { kind: 'amp', mult, bonus: 0, detail: `${def.zh}×${mult.toFixed(3)}（精通${mastery}）` }
  }

  if (def.kind === 'catalyze') {
    // 激化：基础值加进基础区 → bonus 为「反应基础倍率 × (1 + 精通提升)」，
    // 调用方再乘等级系数（激化反应加成值 = 等级系数 × 反应基础倍率 × (1 + 精通提升 + 反应伤害加成)）
    return { kind: 'catalyze', mult: 1, bonus: def.base * (1 + masteryBonus + reactionBonus + (opts.ampBonus || 0)), masteryBonus, detail: `${def.zh}（精通${mastery}，精通增益${(masteryBonus * 100).toFixed(1)}%）` }
  }

  // 剧变/月曜/星烁（反应伤害）
  //   剧变反应区 = 等级系数 × 反应基础倍率 × (1 + 精通提升 + 反应伤害加成) × 抗性区
  //   月曜/星烁反应（transform 口径）走同一公式，基础倍率见 7.2 反应区表
  //   直伤星月（角色技能自带的星超导/月感电直伤）走 astralDirectHit，不走这里
  // 基础提升、星月增伤和擢升仅属于星/月反应，不能让普通超导等重复受益。
  const fypct = def.elevated ? Number(opts.fypct) || 0 : 0
  const astralBonus = def.elevated ? Number(opts.stellarBonus ?? opts.astralBonus) || 0 : 0
  const mult = (1 + fypct) * (1 + masteryBonus + reactionBonus + astralBonus)
  let elevated = 1
  if (def.elevated && opts.elevated) elevated += opts.elevated
  return {
    kind: 'transform',
    mult: mult * elevated,
    bonus: 0,
    detail: `${def.zh}（精通${mastery}，精通增益${(masteryBonus * 100).toFixed(1)}%${fypct ? `，基础提升+${(fypct * 100).toFixed(0)}%` : ''}${astralBonus ? `，星月增伤+${(astralBonus * 100).toFixed(0)}%` : ''}${elevated > 1 ? `，擢升+${((elevated - 1) * 100).toFixed(0)}%` : ''}）`,
  }
}

/**
 * 星月直伤（角色技能自带的「星超导/星扩散/月感电/月绽放/月结晶」直伤）
 *
 * 公式（7.2 公式表 + miao DmgCalc / WYH827 提瓦特工作台一致）：
 *   [星月系数 × 依赖属性 × 有效倍率 × (1 + 基础提升) × (1 + 6M/(M+2000) + 专属增伤) + 额外提升]
 *   × 抗性区 × 暴击区 × (1 + 擢升)
 *
 * 星月系数（7.2 反应区「直伤」行）：星超导 = 极星辉域层数表 1.0~2.0（gcsim StellarconductMult），
 * 星扩散 1、月感电 3、月绽放 1、月结晶 1.6。
 * 不乘：元素/物理增伤、常规增伤/易伤/减伤、防御区、增幅系数（GDC 文档明确）。
 */
const ASTRAL_DIRECT = {
  stellarConduct: { zh: '直伤星超导', coeff: null },
  stellarSwirl: { zh: '直伤星扩散', coeff: 1 },
  lunarCharged: { zh: '直伤月感电', coeff: 3 },
  lunarBloom: { zh: '直伤月绽放', coeff: 1 },
  lunarCrystallize: { zh: '直伤月结晶', coeff: 1.6 },
}

export function astralDirectHit (opts = {}) {
  const {
    reaction = 'stellarConduct', mult = 0, attr = {}, scaling = 'atk', terms,
    enemyRes = 0.1, resReduction = 0, flatDmg = 0, multBonus = 0,
    fypct = 0, astralBonus = opts.stellarBonus ?? 0, reactionBonus = 0, elevated = 0, stellarStacks = null,
    critMode = 'expect',
  } = opts
  const def = ASTRAL_DIRECT[reaction] || ASTRAL_DIRECT.stellarConduct
  const cpct = cpctOf(attr)
  const cdmg = cdmgOf(attr)
  const mastery = masteryOf(attr)
  const masteryBonus = MASTERY_CURVE.stellar(mastery)
  const coeff = def.coeff ?? stacksToMult(stellarStacks)
  const masteryZone = 1 + masteryBonus + reactionBonus + astralBonus
  const base = coeff * scaledDamage(attr, scaling, mult, terms) * (1 + multBonus) * (1 + fypct) * masteryZone + flatDmg
  const resZ = resistanceZone(enemyRes, resReduction)
  const elev = 1 + (Number(elevated) || 0)
  const noCrit = base * resZ * elev
  const crit = noCrit * (1 + cdmg)
  const expect = noCrit * (1 + Math.min(1, Math.max(0, cpct)) * cdmg)
  return {
    dmg: noCrit * critZone(cpct, cdmg, critMode), avg: expect, crit, nocrit: noCrit,
    base,
    zones: { coeff, mastery: masteryZone, res: resZ, crit: critZone(cpct, cdmg, critMode), elevated: elev, def: 1, dmg: 1 },
    reaction: reaction,
    detail: `${def.zh}（系数${coeff.toFixed(2)}，精通${mastery}，精通增益${(masteryBonus * 100).toFixed(1)}%${fypct ? `，基础提升+${(fypct * 100).toFixed(0)}%` : ''}${astralBonus ? `，星月增伤+${(astralBonus * 100).toFixed(0)}%` : ''}${elevated ? `，擢升+${(elevated * 100).toFixed(0)}%` : ''}）`,
  }
}

/* ============================== 单次伤害 ============================== */

/**
 * 计算一次伤害。
 *
 * @param {Object} opts
 * @param {number} opts.mult        技能倍率（0.79 = 79%）
 * @param {Object} opts.attr        属性（miao attr 或 {atk,hp,def,mastery,cpct,cdmg,dmg}）
 * @param {string} [opts.scaling]   倍率基于哪个属性：atk（默认）/hp/def/mastery
 * @param {Array<{scaling:string, mult:number}>} [opts.terms] 多属性倍率，给出时替代单项 scaling × mult
 * @param {number} [opts.ampBonus] 增幅/激化反应加成（0.2 = +20%）
 * @param {number} [opts.reactionBonus] 本次反应的伤害加成（0.2 = +20%）
 * @param {string} [opts.elem]      元素（火/水/...）
 * @param {string} [opts.reaction]  反应 key
 * @param {number} [opts.charLv]    角色等级（默认 90）
 * @param {number} [opts.enemyLv]   敌人等级（默认 103）
 * @param {number} [opts.enemyRes]  敌人抗性（默认 0.1）
 * @param {number} [opts.resReduction] 减抗
 * @param {number} [opts.ignoreDef] 无视防御
 * @param {number} [opts.defReduction] 减防
 * @param {number} [opts.dmgBonus]  额外增伤（0.2 = +20%，会与 attr.dmg 相加）
 * @param {number} [opts.multBonus] 倍率提升（0.2 = +20%）
 * @param {number} [opts.flatDmg]   固定伤害加值（申鹤/云堇类）
 * @param {'crit'|'expect'|'nocrit'} [opts.critMode] 默认 expect
 * @param {number} [opts.elevated]  擢升比例
 * @param {number} [opts.stellarStacks] 星超导层数（0~12，未记录按 0）
 * @param {number} [opts.flatReactionBonus] 剧变反应固定加值
 * @returns {{dmg, avg, crit, base, zones, reaction, detail}}
 */
export function calcHit (opts = {}) {
  const {
    mult = 0, attr = {}, scaling = 'atk', elem = '', terms,
    reaction = null, charLv = 90, enemyLv = 103, enemyRes = 0.1,
    resReduction = 0, ignoreDef = 0, defReduction = 0,
    dmgBonus: extraDmgBonus = 0, multBonus = 0, flatDmg = 0,
    critMode = 'expect', elevated = 0, stellarStacks = null,
    flatReactionBonus = 0, astralDirect = false,
    fypct = 0, astralBonus = opts.stellarBonus ?? 0, ampBonus = 0, reactionBonus = 0,
  } = opts

  // ── 星月直伤：不乘增伤/防御/增幅，只走自己的公式 ──
  if (astralDirect && reaction && ASTRAL_DIRECT[reaction]) {
    return astralDirectHit(opts)
  }

  const cpct = cpctOf(attr)
  const cdmg = cdmgOf(attr)
  const mastery = masteryOf(attr)

  const rxn = reactionZone(reaction, mastery, elem, { elevated, fypct, astralBonus, ampBonus, reactionBonus })
  const defZ = defenseZone(charLv, enemyLv, ignoreDef, defReduction)
  const resZ = resistanceZone(enemyRes, resReduction)

  // ── 剧变类：独立伤害，不参与属性/倍率 ──
  if (rxn.kind === 'transform') {
    const def = REACTIONS[damageReactionKey(reaction)]
    // 反应基础倍率：普通剧变用 def.base；星超导用极星辉域层数表（gcsim StellarconductMult），
    // 星扩散按触发元素取 7.2 反应区表（冰 2.0 / 风 0.75）
    let baseMult = def.base || 1
    if (reaction === 'stellarConduct') {
      baseMult = stacksToMult(stellarStacks)
    } else if (reaction === 'stellarSwirl') {
      baseMult = (ELEM_KEY[elem] || elem) === 'cryo' ? 2.0 : 0.75
    }
    const baseDmg = levelBase(charLv) * baseMult
    const noCrit = ((baseDmg + flatReactionBonus) * rxn.mult + flatDmg) * resZ
    // 普通剧变不暴击；已明确可暴击的星月反应按本次贡献者双暴结算。
    // 这里只算单贡献者，不能代替gcsim的多贡献者排序/权重与反应时序。
    const critZ = def.canCrit ? critZone(cpct, cdmg, critMode) : 1
    const avg = noCrit * (def.canCrit ? critZone(cpct, cdmg, 'expect') : 1)
    const crit = noCrit * (def.canCrit ? critZone(cpct, cdmg, 'crit') : 1)
    return {
      dmg: noCrit * critZ, avg, crit, nocrit: noCrit,
      base: baseDmg,
      zones: { mastery: rxn.mult, res: resZ, def: 1, dmg: 1, crit: critZ, reaction: rxn.mult },
      reaction: reaction, detail: rxn.detail,
    }
  }

  // ── 常规伤害 ──
  // 激化：激化反应加成值 = 等级系数 × 反应基础倍率 × (1 + 精通提升 + 反应伤害加成)，直接加进基础区
  const dmgZone = 1 + dmgBonusOf(attr) + extraDmgBonus
  const catalyzeAdd = rxn.kind === 'catalyze' ? levelBase(charLv) * rxn.bonus : 0
  const base = scaledDamage(attr, scaling, mult, terms) * (1 + multBonus) + catalyzeAdd + flatDmg
  const noCrit = base * dmgZone * defZ * resZ * rxn.mult
  const crit = noCrit * (1 + cdmg)
  const expect = noCrit * (1 + Math.min(1, Math.max(0, cpct)) * cdmg)

  return {
    dmg: noCrit * critZone(cpct, cdmg, critMode), avg: expect, crit, nocrit: noCrit,
    base,
    zones: { dmg: dmgZone, def: defZ, res: resZ, crit: critZone(cpct, cdmg, critMode), reaction: rxn.mult },
    reaction: reaction, detail: rxn.detail,
  }
}

/* ============================== 逐击推演（与 element.js 串联） ============================== */

// 独立计算和离散时序共用一套修正量：上下文提供全局增益，命中项提供单击增益。
const ADDITIVE_FIELDS = [
  'resReduction', 'ignoreDef', 'defReduction', 'dmgBonus', 'multBonus', 'flatDmg',
  'ampBonus', 'reactionBonus', 'flatReactionBonus', 'elevated', 'fypct',
]
export function hitOptions (hit, ctx = {}) {
  const opts = {
    mult: hit.mult ?? 0, terms: hit.terms,
    elem: hit.elem || '', reaction: hit.reaction || null,
    scaling: hit.scaling || ctx.scaling || 'atk', attr: ctx.attr || {},
    charLv: ctx.charLv, enemyLv: ctx.enemyLv, enemyRes: ctx.enemyRes,
    critMode: ctx.critMode, stellarStacks: hit.stellarStacks ?? ctx.stellarStacks,
    astralDirect: !!(hit.astralDirect ?? ctx.astralDirect),
    astralBonus: (ctx.astralBonus ?? ctx.stellarBonus ?? 0) + (hit.astralBonus ?? hit.stellarBonus ?? 0),
  }
  // 单招双暴按比例传入；只复制这一击的面板，避免影响同一角色的其他招式。
  if (hit.cpctBonus || hit.cdmgBonus) {
    opts.attr = {
      ...opts.attr,
      cpct: attrNum(opts.attr, 'cpct') + 100 * (hit.cpctBonus || 0),
      cdmg: attrNum(opts.attr, 'cdmg') + 100 * (hit.cdmgBonus || 0),
    }
  }
  for (const key of ADDITIVE_FIELDS) opts[key] = (ctx[key] || 0) + (hit[key] || 0)
  return opts
}

/**
 * 对一个动作序列做逐击伤害推演。
 * 每击的「是否触发反应」由调用方通过 element.resolveReaction 决定后传入，
 * 本函数只负责乘区与汇总。
 *
 * @param {Array<{label, mult, elem, reaction, atkBonus?, ...}>} hits
 * @param {Object} ctx {attr, charLv, enemyLv, enemyRes, resReduction, ignoreDef, defReduction, dmgBonus, critMode, elevated, stellarStacks}
 * @returns {{total, totalCrit, hits:[], byReaction, byElem}}
 */
export function calcHits (hits = [], ctx = {}) {
  const out = []
  const byReaction = {}
  const byElem = {}
  let total = 0
  let totalCrit = 0

  for (const h of hits) {
    const r = calcHit(hitOptions(h, ctx))
    const item = {
      label: h.label || '',
      elem: h.elem || '',
      reaction: h.reaction || null,
      mult: h.mult || 0,
      scaling: h.scaling || ctx.scaling || 'atk', terms: h.terms,
      avg: r.avg,
      crit: r.crit,
      detail: r.detail,
      zones: r.zones,
    }
    out.push(item)
    total += r.avg
    totalCrit += r.crit
    const rk = h.reaction || 'none'
    byReaction[rk] = (byReaction[rk] || 0) + r.avg
    const ek = h.elem || 'phys'
    byElem[ek] = (byElem[ek] || 0) + r.avg
  }

  return { total, totalCrit, hits: out, byReaction, byElem }
}

/* ============================== 队伍级 DPS ============================== */

/**
 * 队伍 DPS 汇总：给定每人的动作序列与耗时，算总伤与 DPS。
 *
 * @param {Array<{name, hits, duration, attr, ...}>} members
 * @param {Object} ctx 全局上下文（enemyLv/enemyRes/critMode 等）
 * @returns {{total, totalCrit, dps, duration, members, byReaction, byElem}}
 */
export function calcTeamDps (members = [], ctx = {}) {
  const perMember = []
  let total = 0
  let totalCrit = 0
  let duration = 0

  for (const m of members) {
    const r = calcHits(m.hits || [], { ...ctx, ...m })
    perMember.push({
      name: m.name,
      total: r.total,
      totalCrit: r.totalCrit,
      duration: m.duration || 0,
      share: 0,
      hits: r.hits,
    })
    total += r.total
    totalCrit += r.totalCrit
    duration = Math.max(duration, m.duration || 0)
  }

  for (const p of perMember) p.share = total ? p.total / total : 0

  const byReaction = {}
  const byElem = {}
  for (const p of perMember) {
    for (const h of p.hits) {
      const rk = h.reaction || 'none'
      byReaction[rk] = (byReaction[rk] || 0) + h.avg
      const ek = h.elem || 'phys'
      byElem[ek] = (byElem[ek] || 0) + h.avg
    }
  }

  return {
    total,
    totalCrit,
    dps: duration > 0 ? total / duration : 0,
    dpsCrit: duration > 0 ? totalCrit / duration : 0,
    duration,
    members: perMember,
    byReaction,
    byElem,
  }
}

/* ============================== 导出 ============================== */

export {
  REACTIONS, MASTERY_CURVE, LEVEL_BASE, ELEM_KEY,
  ELEM_ZH,
}

export default {
  calcHit, calcHits, calcTeamDps, astralDirectHit,
  defenseZone, resistanceZone, critZone, reactionZone,
  REACTIONS, MASTERY_CURVE, levelBase, ASTRAL_DIRECT,
}
