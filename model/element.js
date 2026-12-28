/**
 * 元素附着 / 反应引擎
 *
 * 实现原神的「元素量」体系（常称附着论），参照 gcsim（pkg/reactable）对单次命中建模：
 *
 *   1. 附着量：攻击自带元素量 U（1U 弱 / 2U 强 / 4U 超强）
 *   2. 实际附着 = 元素量 × 0.8（gcsim attachOrRefillNormalEle）
 *   3. 衰减：附着后按 附着量 / (6×25U + 420帧) 线性衰减（60帧=1秒 → 1U 约 9.5 秒耗完）
 *   4. 反应消耗：按下表从「已有附着」里扣，扣完为止，剩余量继续附着（残留）
 *   5. 附着冷却（ICD）：每招式有冷却标签+组别，组别给出「元素量序列」与重置时限，
 *      序列里某位为 0 表示这一下不产生附着（也就是不触发反应）
 *
 * 反应消耗比例（gcsim pkg/reactable 实测常量）：
 *   蒸发  火打水 factor=0.5 → 消耗 0.5×攻击量，倍率 1.5
 *         水打火 factor=2   → 消耗 2×攻击量，倍率 2.0
 *   融化  火打冰 factor=2   → 倍率 2.0；冰打火 factor=0.5 → 倍率 1.5
 *   超载/超导 factor=1；结晶、扩散 factor=0.5；绽放 水打草 factor=0.5、草打水 factor=2
 *   原激化 双向 factor=1（转成「激化槽」）；超激化/蔓激化不消耗「激化槽」
 *   燃烧 火草双向 factor=1（一次性的触发消耗；0.4U/s 的持续消耗与 DoT 未建模）
 *   碎冰 钝击或岩命中优先扣除至多 8U 冻结槽；感电单次消耗水雷各 0.4U，不追踪后续跳伤
 *
 * 重要：本引擎只负责「哪一下能打反应、带什么倍率、场上有多少残留」，
 * 伤害乘区仍由 miao 引擎算（传入反应类型即可），不做重复实现。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const _dir = path.dirname(fileURLToPath(import.meta.url))
/** 数据目录在插件根下的 data/（本文件在 model/ 子目录里） */
const DATA_DIR = path.join(_dir, '..', 'data')

/* ============================ 常量 ============================ */

/** 帧率 */
const FPS = 60
/** gcsim 内部量纲：25 = 1U。这里统一用 U 计，内部换算 */
const GCSIM_PER_U = 25
/** 附着衰减：附着量 = U×0.8；持续帧 = 6×U_gcsim + 420 */
function attachDurability (u) {
  const gcsim = u * GCSIM_PER_U
  const amt = 0.8 * gcsim
  const length = 6 * gcsim + 420
  return { amount: amt / GCSIM_PER_U, decayPerSec: (amt / length) * FPS / GCSIM_PER_U }
  // → amount = 0.8U；1U 衰减率 ≈ 0.8/(570/60) ≈ 0.0842 U/s，约 9.5 秒耗完
}

/* 激化槽 / 冻结槽：不是元素附着，借同一个 auras 表存、用伪 key 与元素区分。
   它们不进入 snapshot()/describe() 的元素列表（否则会被当成第八、九种元素）。 */
const QUICKEN_KEY = '_quicken'
const FROZEN_KEY = '_frozen'
const PSEUDO_ZH = { [QUICKEN_KEY]: '激化槽', [FROZEN_KEY]: '冻结槽' }

// gcsim：激化按消耗量持续 (12 × dur + 360) 帧；冻结槽按 2 倍反应量生成，单独加速衰减。
const FREEZE_MIN_DECAY = 10 / GCSIM_PER_U
const FREEZE_ACCEL = 2.5 / GCSIM_PER_U

function attachNormal (aura, elem, u) {
  // 风、岩本身不留常规元素附着。
  if (!ELEM_ZH[elem] || elem === 'anemo' || elem === 'geo' || !(u > 0)) return
  const { amount, decayPerSec } = attachDurability(u)
  aura.attach(elem, amount, decayPerSec)
}

/** 反应消耗比例（factor）与增幅倍率 */
const REACTION_RULES = {
  vaporize: { // 蒸发
    pyro: { on: 'hydro', factor: 0.5, mult: 1.5 }, // 火打水
    hydro: { on: 'pyro', factor: 2, mult: 2.0 }, // 水打火
  },
  melt: { // 融化
    pyro: { on: ['cryo', FROZEN_KEY], factor: 2, mult: 2.0 }, // 火打冰
    cryo: { on: 'pyro', factor: 0.5, mult: 1.5 }, // 冰打火
  },
  overload: { // 超载（剧变）
    electro: { on: 'pyro', factor: 1 },
    pyro: { on: 'electro', factor: 1 },
  },
  superconduct: { // 超导（剧变）
    cryo: { on: 'electro', factor: 1 },
    electro: { on: ['cryo', FROZEN_KEY], factor: 1 },
  },
  electroCharged: { // 水雷共存；单次跳伤各扣 10 个内部单位，不用触发元素量作乘数
    hydro: { on: 'electro', drain: 10 / GCSIM_PER_U },
    electro: { on: 'hydro', drain: 10 / GCSIM_PER_U },
  },
  freeze: { // 冻结
    hydro: { on: 'cryo', factor: 1 },
    cryo: { on: 'hydro', factor: 1 },
  },
  swirl: { // 扩散
    anemo: { on: ['electro', 'pyro', 'hydro', 'cryo', FROZEN_KEY], factor: 0.5 },
  },
  crystallize: { // 结晶
    geo: { on: ['electro', 'hydro', 'cryo', 'pyro', FROZEN_KEY], factor: 0.5 },
  },
  bloom: { // 绽放
    hydro: { on: ['dendro', QUICKEN_KEY], factor: 0.5 },
    dendro: { on: 'hydro', factor: 2 },
  },
  quicken: { // 原激化（雷草）
    electro: { on: 'dendro', factor: 1 },
    dendro: { on: 'electro', factor: 1 },
  },
  burning: { // 燃烧（火+草）：一次性的触发消耗按 1:1 吃草/火附着（与超载同档）。
    // 真实燃烧是持续反应（每秒 0.4U 消草、每 0.25s 一跳），逐帧槽超出本引擎单次反应模型，未建模。
    pyro: { on: 'dendro', factor: 1 },
    dendro: { on: 'pyro', factor: 1 },
  },
  aggravate: { electro: { on: QUICKEN_KEY, factor: 0 } },
  spread: { dendro: { on: QUICKEN_KEY, factor: 0 } },
  shatter: { physical: { on: FROZEN_KEY, drain: 200 / GCSIM_PER_U } },
}

/**
 * 现有单光环 / 单次反应模型无法建模的反应：必须显式列出（不允许静默 continue）。
 * 草原核由「绽放」生成、再由雷/火引爆；本引擎没有核的数量与引爆时序，故未建模。
 */
const UNSUPPORTED_REACTIONS = {
  hyperBloom: '超绽放：需要跟踪绽放生成的草原核与雷元素引爆时序，单光环模型未建模',
  burgeon: '烈绽放：需要跟踪草原核与火元素引爆时序，单光环模型未建模',
}

/** 反应判定优先级（照 gcsim React() 的顺序） */
const REACTION_PRIORITY = {
  electro: ['hyperBloom', 'aggravate', 'overload', 'electroCharged', 'superconduct', 'quicken'],
  pyro: ['overload', 'vaporize', 'melt', 'burning'],
  cryo: ['superconduct', 'melt', 'freeze'],
  hydro: ['vaporize', 'freeze', 'bloom', 'electroCharged'],
  anemo: ['swirl'],
  geo: ['crystallize'],
  dendro: ['spread', 'quicken', 'burning', 'bloom'],
  physical: ['shatter'],
}

const ELEM_ZH = {
  pyro: '火', hydro: '水', cryo: '冰', electro: '雷', anemo: '风', geo: '岩', dendro: '草',
}
const ZH_ELEM = Object.fromEntries(Object.entries(ELEM_ZH).map(([k, v]) => [v, k]))
const REACTION_ZH = {
  vaporize: '蒸发', melt: '融化', overload: '超载', superconduct: '超导',
  electroCharged: '感电', freeze: '冻结', shatter: '碎冰', swirl: '扩散',
  crystallize: '结晶', burning: '燃烧', bloom: '绽放', burgeon: '烈绽放',
  hyperBloom: '超绽放', stellarConduct: '星超导', quicken: '原激化', aggravate: '超激化', spread: '蔓激化',
}

/**
 * 覆盖自检：REACTION_PRIORITY 里出现的每个键，必须有规则或显式列入 UNSUPPORTED_REACTIONS；
 * 且每条规则都要有中文名。防止「加了优先级却没规则 → resolveReaction 静默跳过」回归。
 */
function checkReactionCoverage () {
  const missing = []
  for (const [elem, list] of Object.entries(REACTION_PRIORITY)) {
    for (const reaction of list) {
      if (!REACTION_RULES[reaction] && !UNSUPPORTED_REACTIONS[reaction]) missing.push(`${elem}:${reaction}`)
    }
  }
  const noZh = Object.keys(REACTION_RULES).filter(r => !REACTION_ZH[r])
  return {
    ok: missing.length === 0 && noZh.length === 0,
    missing,
    noZh,
    unsupported: Object.keys(UNSUPPORTED_REACTIONS),
  }
}

/* ====================== 元素量 / ICD 数据表 ====================== */

let GAUGE_DATA = null
let MOVE_DATA = null
function loadGaugeData () {
  if (GAUGE_DATA) return GAUGE_DATA
  try {
    GAUGE_DATA = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'element-gauge.json'), 'utf8'))
  } catch (err) {
    logger.error?.(`[队伍伤害] 元素量表载入失败：${err.message}`)
    GAUGE_DATA = { moves: {}, icd: {} }
  }
  return GAUGE_DATA
}

/** lunaris 招式附着量数据（138 角色 / 1971 条，含元素微粒） */
function loadMoveData () {
  if (MOVE_DATA) return MOVE_DATA
  try {
    MOVE_DATA = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'move-gauge.json'), 'utf8'))
  } catch (err) {
    logger.warn?.(`[队伍伤害] 招式附着表载入失败：${err.message}`)
    MOVE_DATA = {}
  }
  return MOVE_DATA
}

/**
 * 解析 lunaris 的 icd_rule 文本 → ICD 组别参数。
 *   'Independent'                 → 独立附着（无冷却，每次都附着）
 *   'Standard (3h/2.5s)'          → 默认组别（[1,0,0] 每 2.5s 重置）
 *   '2 hits / 1.5s'               → 2 次内第 1 下附着，1.5s 重置
 *   '24 hits / 0.5s'              → 24 次内第 1 下附着，0.5s 重置
 * 这些规则与 biligame 的「冷却组别」表同义，只是写法不同；优先用 lunaris 的
 * （按招式精确到条），biligame 表作为兜底。
 */
function parseIcdRule (rule) {
  const s = String(rule || '').trim()
  if (!s || /^independent/i.test(s)) {
    // Independent 表示无 ICD：序列全 1（每次附着）
    return { reset: 0, seq: [1], independent: true }
  }
  const std = /^standard.*?([\d.]+)\s*s/i.exec(s)
  if (std) {
    const reset = parseFloat(std[1]) || 2.5
    // Standard (3h/2.5s) = 3 hits 一组，第 1 下附着；序列给足 24 位
    const hits = /(\d+)\s*h/i.exec(s)
    const group = Math.max(1, hits ? parseInt(hits[1]) : 3)
    const seq = []
    for (let i = 0; i < 24; i++) seq.push(i % group === 0 ? 1 : 0)
    return { reset, seq }
  }
  const m = /(\d+)\s*hits?\s*\/\s*([\d.]+)\s*s/i.exec(s)
  if (m) {
    const hits = Math.max(1, parseInt(m[1]))
    // 数据由浮点秒数导出，按原始 60 帧时间轴还原，避免 0.3000000119s 在第 18 帧仍不重置。
    const reset = Math.round(Number(m[2]) * FPS) / FPS
    // N hits 组每 N 击循环；不是第 N 击之后一直禁用，例：夜兰水箭第 1、4、7 击。
    const seq = Array.from({ length: Math.max(hits, 24) }, (_, i) => i % hits === 0 ? 1 : 0)
    return { reset, seq }
  }
  return null
}

/** 招式名归一化：去掉空格与括号里的补充说明差异 */
function normMove (s) {
  return String(s || '').replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')')
}

/** 角色自身元素：biligame 招式表不带元素字段，武器攻击的元素来自角色本体/附魔 */
function charElem (charName) {
  return loadMoveData()[charName]?.elem || null
}

/**
 * 查某角色某招式的元素量与 ICD 信息。优先用 lunaris 权威表（按招式精确到条），
 * 找不到时退回 biligame 表（按「技能名」粗粒度）。
 *
 * @returns {{U:number, elem:string|null, group:string|null, reset:number, seq:number[], tag:string, source:string}|null}
 */
function lookupMove (charName, moveName) {
  const want = normMove(moveName)

  // ① lunaris 权威表：用招式英文名/中文名做模糊匹配
  const mv = loadMoveData()[charName]
  if (mv) {
    let hit = null
    if (want) {
      const cands = mv.attacks.filter(a => a.elem) // 只取带元素的攻击
      hit = cands.find(a => normMove(a.name) === want)
        || cands.find(a => normMove(a.name).includes(want) || want.includes(normMove(a.name)))
    }
    if (hit) {
      const parsed = parseIcdRule(hit.icd)
      return {
        U: hit.U,
        elem: hit.elem,
        group: parsed?.independent ? null : (hit.icd || null),
        reset: parsed?.reset ?? 2.5,
        seq: parsed?.seq || [1],
        tag: hit.name, icdTag: hit.icdGroup || hit.name, blunt: hit.strike === 'Blunt',
        source: 'lunaris',
        icdRaw: hit.icd,
      }
    }
  }

  // ② biligame 兜底表（中文招式名）。注意 row.tag 是「冷却标签」（如「普通攻击」），不是元素，
  // 元素取角色自身元素（附魔/战技元素变化由调用方 override 覆盖）
  const data = loadGaugeData()
  const list = data.moves[charName]
  if (!list || !list.length) return null
  const elem = charElem(charName)
  if (!want) { const f = list[0]; return { U: f.U, elem, group: f.group, ...icdOf(f.group), tag: f.move, icdTag: f.tag || f.move, source: 'biligame' } }
  let row = list.find(m => normMove(m.move) === want)
  if (!row) row = list.find(m => normMove(m.move).startsWith(want) || want.startsWith(normMove(m.move)))
  if (!row) row = list.find(m => normMove(m.move).includes(want) || want.includes(normMove(m.move)))
  if (!row) return null
  return { U: row.U, elem, group: row.group, ...icdOf(row.group), tag: row.move, icdTag: row.tag || row.move, source: 'biligame' }
}

function icdOf (group) {
  const icd = lookupIcd(group)
  // 数据文件里重置时限字段名是 r（见 data/element-gauge.json 的 icd 表）
  return { reset: icd?.r ?? 2.5, seq: icd?.seq || [1] }
}

/** ICD 组别 → { 重置时限, 元素量序列 } */
function lookupIcd (group) {
  if (!group) return null
  const data = loadGaugeData()
  return data.icd[group] || null
}

/* ============================ ICD 计数器 ============================ */

/**
 * 单个「攻击者 × 招式标签 × 组别」的附着冷却计数器。
 * 规则（照 biligame 元素附着论/原理）：
 *   - 每个冷却组别有 Element量序列 与 重置时限
 *   - 命中一次消耗序列一位；序列位为 1 → 该次提供附着，为 0 → 不附着（不触发反应）
 *   - 自窗口第一击起达到重置时限，计数归零重新从序列第 1 位开始
 */
class IcdCounter {
  constructor () {
    this.state = new Map() // key → { idx, start }
  }

  /**
   * @param {string} key     计数键（攻击者|ICD 组别）
   * @param {object} rule    { reset, seq } —— 由 lookupMove / parseIcdRule 得到
   * @param {number} timeSec 当前时刻（秒）
   * @returns {number} 本次附着的倍率：0 = 不附着；1 = 常规；1.5 = 强化附着（如纳西妲连续普攻）
   */
  willAttach (key, rule, timeSec) {
    if (!rule || !rule.seq || !rule.seq.length) return 1 // 无规则 → 每次都附着
    const seq = rule.seq
    if (rule.independent || seq.length === 1) return Number(seq[0]) || 0
    let st = this.state.get(key)
    // 重置计时器由首个命中开启，期间的命中只推进计数，不延长时限。
    if (!st || timeSec < st.start || (rule.reset > 0 && timeSec - st.start + 1e-9 >= rule.reset)) {
      st = { idx: 0, start: timeSec }
    }
    const factor = Number(seq[Math.min(st.idx++, seq.length - 1)]) || 0
    this.state.set(key, st)
    return factor
  }

  reset () { this.state.clear() }
}

/* ============================ 元素附着槽 ============================ */

/**
 * 敌方身上的元素附着槽。每种元素独立记录剩余附着量与衰减率。
 * 采用「最大量优先」语义（与 gcsim GetAuraDurability 一致）。
 */
class AuraState {
  constructor () {
    /** elem → { amount, decayPerSec, frozen } */
    this.auras = new Map()
    this.freezeDecay = FREEZE_MIN_DECAY
  }

  has (elem) {
    const a = this.auras.get(elem)
    return !!a && a.amount > 1e-9
  }

  get (elem) {
    const a = this.auras.get(elem)
    return a && a.amount > 1e-9 ? a.amount : 0
  }

  /** 时间推进：按衰减率扣量（分段推进以保证精度） */
  tick (dt) {
    if (dt <= 0) return
    // 冻结每帧先提升衰减率再扣量，解冻后以两倍加速度恢复最低衰减率。
    const frozen = this.get(FROZEN_KEY)
    const rate = this.freezeDecay + FREEZE_ACCEL / (2 * FPS)
    const untilThaw = 2 * frozen / (Math.sqrt(rate * rate + 2 * FREEZE_ACCEL * frozen) + rate)
    const active = Math.min(dt, untilThaw)
    if (active > 0) this.consume(FROZEN_KEY, active * (rate + FREEZE_ACCEL * active / 2))
    this.freezeDecay = Math.max(FREEZE_MIN_DECAY, this.freezeDecay + FREEZE_ACCEL * (active - 2 * (dt - active)))
    for (const [elem, a] of this.auras) {
      if (elem === FROZEN_KEY) continue
      a.amount -= a.decayPerSec * dt
      if (a.amount <= 1e-9) this.auras.delete(elem)
    }
  }

  /** 同元素补量取较大值。只有火附着和激化槽在覆盖时重设衰减率。 */
  attach (elem, amount, decayPerSec) {
    if (!(amount > 1e-9)) return
    const cur = this.auras.get(elem)
    if (!cur) {
      this.auras.set(elem, { amount, decayPerSec })
    } else if (amount >= cur.amount) {
      cur.amount = amount
      if (elem === 'pyro' || elem === QUICKEN_KEY) cur.decayPerSec = decayPerSec
    }
  }

  /** 扣量，返回实际扣掉的量 */
  consume (elem, amount) {
    const a = this.auras.get(elem)
    if (!a || amount <= 0) return 0
    const real = Math.min(amount, a.amount)
    a.amount -= real
    if (a.amount <= 1e-9) this.auras.delete(elem)
    return real
  }

  snapshot () {
    const out = {}
    // 激化槽/冻结槽是伪 key，只用于反应判定，不算敌方身上的元素附着
    for (const [k, v] of this.auras) {
      if (!ELEM_ZH[k]) continue
      out[k] = Math.round(v.amount * 1000) / 1000
    }
    return out
  }

  /** 供展示：'火 0.8U / 水 0.3U' */
  describe () {
    const parts = []
    for (const [k, v] of this.auras) parts.push(`${ELEM_ZH[k] || PSEUDO_ZH[k] || k} ${v.amount.toFixed(2)}U`)
    return parts.join(' / ')
  }
}

/* ============================ 反应判定 ============================ */

/**
 * 对一个「即将造成元素伤害」的攻击，按当前附着状态判定它会触发什么反应。
 *
 * @param {object} p
 * @param {string} p.elem        攻击元素（pyro/hydro/...；物理攻击传 'physical'）
 * @param {number} p.u           攻击元素量（U）
 * @param {boolean} p.icdPass    本次是否通过附着冷却（false → 不附着、不反应）
 * @param {AuraState} p.aura     当前敌方附着
 * @param {boolean} [p.blunt]    是否钝击（大剑 / 长柄重击 / 下落攻击等），钝击 + 冻结槽 → 碎冰
 * @returns {{reaction:string|null, mult:number, consumed:number, leftover:number, detail:string, unsupported:string[]}}
 */
function resolveReaction ({ elem, u, icdPass, aura, blunt = false }) {
  const order = REACTION_PRIORITY[elem] || []
  // 本次攻击理论上可能触发、但本引擎未建模的反应，显式回传，不再静默跳过
  const unsupported = order.filter(r => UNSUPPORTED_REACTIONS[r])
  const none = { reaction: null, mult: 1, consumed: 0, leftover: 0, detail: '', unsupported }
  // 碎冰在元素 ICD 之前判定，物理钝击没有附着量也能击碎冻结槽。
  if ((blunt || elem === 'geo') && aura.has(FROZEN_KEY)) {
    const consumed = aura.consume(FROZEN_KEY, REACTION_RULES.shatter.physical.drain)
    if (icdPass) attachNormal(aura, elem, u)
    return { ...none, reaction: 'shatter', consumed, leftover: aura.get(FROZEN_KEY), detail: '击碎冻结槽 → 碎冰' }
  }
  if (!icdPass || !(u > 0) || !ELEM_ZH[elem]) return none
  for (const reaction of order) {
    const spec = REACTION_RULES[reaction]?.[elem]
    if (!spec) continue
    const candidates = Array.isArray(spec.on) ? spec.on : [spec.on]
    const target = candidates.find(k => aura.has(k))
    if (!target) continue
    let consumed = 0
    if (spec.factor === 0) {
      // 激化加值不吃激化槽；只有在对向元素也存在时，另行结算原激化刷新。
      const other = elem === 'electro' ? 'dendro' : 'electro'
      const refresh = aura.consume(other, u)
      if (refresh) aura.attach(QUICKEN_KEY, refresh, refresh / (6 + 5 * refresh))
      else attachNormal(aura, elem, u)
    } else if (reaction === 'electroCharged') {
      if (aura.has(FROZEN_KEY)) continue
      attachNormal(aura, elem, u)
      consumed = aura.consume(target, spec.drain)
      aura.consume(elem, spec.drain)
    } else {
      const want = u * spec.factor
      consumed = aura.consume(target, want)
      // 火打冰/冻结、水打草/激化会同时扣两槽，按较大的消耗计；超导则先扣冰再扣冻结。
      if (reaction === 'melt' && target === 'cryo') consumed = Math.max(consumed, aura.consume(FROZEN_KEY, want))
      if (reaction === 'bloom' && target === 'dendro') consumed = Math.max(consumed, aura.consume(QUICKEN_KEY, want))
      if (reaction === 'superconduct' && target === 'cryo') consumed += aura.consume(FROZEN_KEY, want - consumed)
      if (reaction === 'quicken') aura.attach(QUICKEN_KEY, consumed, consumed / (6 + 5 * consumed))
      if (reaction === 'freeze') aura.attach(FROZEN_KEY, 2 * consumed, 0)
    }
    // 普通反应之后残留的是目标原有的附着；触发元素不能用余量再次挂上。
    const leftover = aura.get(target)
    const targetZh = ELEM_ZH[target] || PSEUDO_ZH[target]
    const detail = ELEM_ZH[elem] + '打' + targetZh + ' → ' + REACTION_ZH[reaction] +
      (leftover > 0 ? '，' + targetZh + '残留' + leftover.toFixed(2) + 'U' : '') +
      (reaction === 'bloom' ? '（草原核未建模）' : '')
    return { reaction, mult: spec.mult || 1, consumed, leftover, detail, unsupported }
  }
  attachNormal(aura, elem, u)
  const leftover = aura.get(elem)
  return { ...none, leftover, detail: leftover ? '附着' + ELEM_ZH[elem] + ' ' + leftover.toFixed(2) + 'U' : '不附着' }
}

/* ============================ 导出 ============================ */

export {
  ELEM_ZH, ZH_ELEM, REACTION_ZH,
  REACTION_RULES, REACTION_PRIORITY, UNSUPPORTED_REACTIONS, checkReactionCoverage,
  QUICKEN_KEY, FROZEN_KEY,
  attachDurability, loadGaugeData, loadMoveData, lookupMove, lookupIcd, parseIcdRule,
  IcdCounter, AuraState, resolveReaction,
}

export default {
  loadGaugeData, loadMoveData, lookupMove, lookupIcd, parseIcdRule,
  IcdCounter, AuraState, resolveReaction,
  attachDurability, ELEM_ZH, ZH_ELEM, REACTION_ZH,
  REACTION_RULES, REACTION_PRIORITY, UNSUPPORTED_REACTIONS, checkReactionCoverage,
}
