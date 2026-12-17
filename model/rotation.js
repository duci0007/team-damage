/**
 * 队伍循环分析：元素微粒（充能）+ 反应覆盖（附着/ICD 时序）
 *
 * 数据来源：
 *   - data/move-gauge.json（lunaris）：每角色每招式的附着量与元素微粒
 *   - model/element.js：附着衰减、反应消耗、ICD 判定
 *
 * 用途：给出「这套手法下，谁能稳定吃到反应、每人产多少球、大概需要多少充能」
 * 这些是 miao 单体伤害计算覆盖不到、但决定队伍强度的信息。
 */

import { loadMoveData, loadGaugeData, lookupIcd, parseIcdRule, AuraState, IcdCounter, resolveReaction, ELEM_ZH, ZH_ELEM } from './element.js'

/** 转出常用的附着数据接口，方便主插件只 import 一个模块 */
export { loadMoveData, lookupMove, attachDurability, ELEM_ZH, ZH_ELEM, REACTION_ZH } from './element.js'
export { resolveMoveData, matchAttack, MOVE_KEYWORDS }

/** 中文元素名 → 英文 key（角色 elem 字段可能是中文） */
function toEn (e) {
  return ZH_ELEM[e] || e
}

/* ======================= 元素微粒 / 充能 ======================= */

/**
 * 招式关键词 → lunaris 内部招式名片段。
 * lunaris 用的是客户端内部名（ShootArrow_Enchanted_* / CrimsonPlum / VermilionBite / FallingAnthem），
 * 需要一层映射才能从「普攻/重击/战技/爆发」这类玩家语言查过去。
 */
const MOVE_KEYWORDS = {
  Normal: [/normal/i, /shootarrow/i, /attack_?0?\d/i, /sword_?normal/i, /^a\d?$/i, /bullet$/i],
  Charged: [/charged/i, /crimsonplum/i, /aim/i, /sneakarrow/i, /breakthrough/i],
  Skill: [/elementalart/i, /elementalskill/i, /skill/i, /_art/i, /summon/i],
  Burst: [/elementalburst/i, /burst/i, /vermillionbite/i],
  Plunge: [/fallinganthem/i, /plunge/i, /falling/i],
}

/**
 * 按动作类别取「附着量 + 元素 + ICD」。
 *
 * 两个数据源各有分工（实测结论）：
 *   - biligame「元素附着论/角色数据」：普攻/重击/下落这类**武器攻击**的中文条目完整，
 *     且 ICD 组别（默认 [1,0,0]、突进攻击仅第1下…）与官方一致。
 *     lunaris 里这些招式多半标成物理（元素来自附魔/战技状态），查不到火/冰等元素。
 *   - lunaris：E/Q 与召唤物精确到条（如夜兰 Q 骰子 2U、水箭 1U 3hits/2s）。
 * 所以：Normal/Charged/Plunge 走 biligame，Skill/Burst 走 lunaris；都查不到再互相兜底。
 */
function resolveMoveData (charName, moveKey, override = {}) {
  const key = String(moveKey || 'Normal')
  // 调用方可能传英文键（Normal/Charged/Plunge）或中文动作名（普攻/重击/下落），统一成英文再查
  const ZH_KEY = { 普攻: 'Normal', 重击: 'Charged', 下落: 'Plunge', 战技: 'Skill', 爆发: 'Burst' }
  const keyEn = ZH_KEY[key] || key
  const isWeaponAttack = /^(Normal|Charged|Plunge)$/i.test(keyEn)
  // 角色自身元素（lunaris 的 info.element）——武器攻击的元素来源
  const selfElem = loadMoveData()[charName]?.elem || null

  const fromBili = () => {
    const g = loadGaugeData().moves[charName]
    if (!g?.length) return null
    // 中文动作词 → biligame 条目名
    const zh = { Normal: '普通攻击', Charged: '重击', Plunge: '下落攻击的落地攻击', Skill: '战技', Burst: '爆发' }[keyEn]
    if (!zh) return null
    let row = g.find(m => m.move === zh)
    if (!row) row = g.find(m => m.move.startsWith(zh))
    if (!row) return null
    const icd = lookupIcd(row.group)
    return {
      // 注意：biligame 的 tag 是「冷却标签」（如「普通攻击」），不是元素。
      // 武器攻击的元素取角色自身元素（附魔/战技状态下的元素变化另由 override 覆盖）
      elem: selfElem,
      U: row.U,
      icdRaw: row.group || null,
      // ICD 组别：同一组内的招式（如普攻/重击）共享计数序列，tag 只用于展示
      group: row.group || null,
      reset: icd?.r ?? 2.5,
      seq: icd?.seq || [1],
      tag: row.move,
      source: 'biligame',
    }
  }

  const fromLunaris = () => {
    const mv = loadMoveData()[charName]
    if (!mv) return null
    const hit = matchAttack(mv, keyEn)
    if (!hit) return null
    const parsed = parseIcdRule(hit.icd)
    return {
      elem: hit.elem,
      U: hit.U,
      // Independent（无 ICD）：既不算独立附着标志，也不参与 ICD 组计数
      // （否则独立附着的招式会按组名去消耗非独立招式的序列）
      icdRaw: parsed?.independent ? null : (hit.icd || null),
      group: parsed?.independent ? null : (hit.icdGroup || hit.icd || null),
      reset: parsed?.reset ?? 2.5,
      seq: parsed?.seq || [1],
      tag: hit.name,
      source: 'lunaris',
    }
  }

  const primary = isWeaponAttack ? (fromBili() || fromLunaris()) : (fromLunaris() || fromBili())
  if (!primary) return null
  return {
    ...primary,
    elem: override.elem || primary.elem,
    U: override.u ?? primary.U,
  }
}
function matchAttack (mv, actionQuery) {
  const all = (mv?.attacks || []).filter(a => a.U > 0)
  if (!all.length) return null
  const q = String(actionQuery || 'Normal')
  const kws = MOVE_KEYWORDS[q] || null

  let pool = all
  if (kws) {
    const hit = all.filter(a => kws.some(re => re.test(String(a.name))))
    // 关键词命中且带元素的优先；没有带元素的就用命中里 U 最大的
    const withElem = hit.filter(a => a.elem)
    if (withElem.length) pool = withElem
    else if (hit.length) pool = hit
  }
  if (!pool.length) pool = all

  // 先只保留带元素的（无元素的打不出反应，也没附着量）；都没有才退回全池
  const withElem = pool.filter(a => a.elem)
  if (withElem.length) pool = withElem

  // 元素量取最大的那条（代表该动作最强的附着形态）
  return pool.reduce((best, a) => {
    if (!best) return a
    if ((a.U || 0) > (best.U || 0)) return a
    return best
  }, null)
}

/**
 * 从招式名猜该招式属于 E 还是 Q（用于挑对应的产球条目）。
 * lunaris 的 energy 表只给「来源」不给招式名，用关键词匹配。
 */
function pickEnergyEntries (charName, move) {
  const mv = loadMoveData()[charName]
  if (!mv || !mv.energy?.length) return []
  const m = String(move || '').toLowerCase()
  const isBurst = /q|burst|爆发|元素爆发/.test(m)
  const isSkill = /e|skill|战技|元素战技/.test(m)
  // 来源名里带 Skill/Burst/ElementalBurst 等线索；无线索时全给
  return mv.energy.filter(e => {
    const s = String(e.src || '').toLowerCase()
    if (isBurst && /burst|q_|_q|ultimate/.test(s)) return true
    if (isSkill && /skill|e_|_e|elementalart/.test(s)) return true
    if (!isBurst && !isSkill) return true
    // 无明确线索的来源（Ball / DropBall_Handler）按通用产球处理
    return /ball|handler|generate|elementball/.test(s) && !/extra/.test(s)
  })
}

/**
 * 计算一次施放的元素微粒产出（期望值）。
 *
 * 球色规则：角色产出的元素微粒 = **施放者自身元素**；「同色/异色」由**吃球角色**决定，
 * 所以这里只按元素分组（byElem），同色/异色留到 estimateRecharge 里按收球角色结算。
 * 原实现用 teamElems.includes(施放者元素) 判同色 —— 队伍里一定有施放者本人，恒为真。
 *
 * @returns {{same:number, diff:number, none:number, total:number, elemTotal:number, byElem:Object, detail:Array}}
 *          same/diff 以「施放者自身元素」为参照，仅用于展示，不要拿去跨角色结算
 */
export function calcParticles (charName, move, teamElems = []) {
  // teamElems 仅为兼容旧调用保留，已不再参与同色判定
  const entries = pickEnergyEntries(charName, move)
  const mv = loadMoveData()[charName]
  const casterElem = toEn(mv?.elem)
  const byElem = {}
  let none = 0
  const detail = []

  for (const e of entries) {
    const expect = (Number(e.n) || 0) * (e.chance ?? 1)
    if (expect <= 0) continue
    // 球色：显式 elem 优先；无色/物理来源计 none（按 2 能量）；否则是施放者元素
    const explicit = e.elem != null ? toEn(e.elem) : null
    const colorless = e.colorless === true || /no_?elem|colorless|无色|physical/i.test(String(e.src || ''))
    const color = colorless ? null : (explicit || casterElem)
    if (color) byElem[color] = (byElem[color] || 0) + expect
    else none += expect
    detail.push({ src: e.src, n: e.n, chance: e.chance, expect, elem: color })
  }

  const elemTotal = Object.values(byElem).reduce((s, v) => s + v, 0)
  const same = casterElem ? (byElem[casterElem] || 0) : 0
  const r1 = v => Math.round(v * 10) / 10
  return {
    same: r1(same),
    diff: r1(elemTotal - same),
    none: r1(none),
    total: r1(elemTotal + none),
    elemTotal: r1(elemTotal),
    byElem,
    detail,
  }
}

/**
 * 充能需求估算：按「队伍循环中某角色出场时吃到的球」估算每轮回能，
 * 与该角色元素爆发所需能量对比，给出「能否一轮充满」的判断。
 *
 * 球 → 能量（原神实测 / gcsim 常量）：
 *   前台：同色球 3 / 异色球 1 / 无色球 2
 *   后台：按 60% 结算（同色 1.8 / 异色 0.6 / 无色 1.2）——原实现的 80% 是错的
 *   元素充能效率直接乘在回能上
 */
export function estimateRecharge ({ charName, particles, rechargePct = 100, burstCost = 0, onField = true }) {
  const p = particles || {}
  const none = Number(p.none) || 0
  let same = Number(p.same) || 0
  let diff = Number(p.diff) || 0
  // 同色球只对「与球同元素」的吃球角色全额：按收球角色自身元素重新分同色/异色
  if (p.byElem) {
    const elemTotal = Object.values(p.byElem).reduce((s, v) => s + v, 0)
    const recvElem = toEn(loadMoveData()[charName]?.elem)
    same = recvElem ? (p.byElem[recvElem] || 0) : 0
    diff = elemTotal - same
  }
  const factor = onField ? 1 : 0.6
  const base = (same * 3 + diff * 1 + none * 2) * factor
  const gained = base * (rechargePct / 100)
  const remain = burstCost > 0 ? Math.max(0, burstCost - gained) : 0
  return {
    gained: Math.round(gained * 10) / 10,
    burstCost,
    enough: burstCost > 0 ? gained >= burstCost : null,
    note: burstCost > 0
      ? (gained >= burstCost ? `一轮可充满（${gained.toFixed(1)} / ${burstCost}）` : `一轮回能 ${gained.toFixed(1)}，还差 ${remain.toFixed(1)}`)
      : '',
  }
}

/* ======================= 反应覆盖分析 ======================= */

/**
 * 对一串「按时间排列的队伍动作」做完整的附着/反应推演。
 *
 * @param {Array} rotation [{ at, char, move, elem?, u? }]
 *        char 角色名；move 招式名（用于查附着量与 ICD）；elem/u 可显式覆盖
 * @returns {{steps:Array, reactions:Object, auraTimeline:Array, coverage:Object}}
 */
export function analyzeRotation (rotation = []) {
  const aura = new AuraState()
  const icd = new IcdCounter()
  const steps = []
  let lastT = 0
  let unmatched = 0

  const sorted = [...rotation].sort((a, b) => (a.at || 0) - (b.at || 0))

  for (const st of sorted) {
    const t = Number(st.at) || 0
    aura.tick(Math.max(0, t - lastT))
    lastT = t

    let elem = st.elem ? toEn(st.elem) : null
    let tag = st.move
    let icdRule = null
    let icdKey = null
    let matched = false

    // 双源解析：武器攻击走 biligame（中文条目 + 正确 ICD 组），E/Q 走 lunaris
    const info = resolveMoveData(st.char, st.move, { elem, u: st.u })
    if (info) {
      elem = info.elem
      tag = info.tag
      icdRule = { reset: info.reset, seq: info.seq, independent: !info.icdRaw }
      // 按 ICD 组别计数：同一组内的普攻/重击共享序列，tag 只用于展示
      icdKey = `${st.char}|${info.group || info.icdRaw || 'none'}`
      matched = !!info.elem
    }
    // 未匹配到招式时不给默认 1U（会凭空伪造附着/反应），只认显式 u
    let u = st.u ?? info?.U ?? 0
    if (!matched) unmatched++

    let icdPass = true
    let icdFactor = 1
    if (icdRule) {
      // willAttach 返回序列位倍率：0 = 不附着 / 1 = 常规 / 1.5 = 强化附着（如纳西妲连续普攻）
      icdFactor = Number(icd.willAttach(icdKey, icdRule, t)) || 0
      icdPass = icdFactor > 0
    }
    if (u > 0 && icdFactor > 1) u = u * icdFactor

    let res = { reaction: null, mult: 1, consumed: 0, leftover: 0, detail: '' }
    if (elem && u > 0) {
      res = resolveReaction({ elem, u, icdPass, aura })
    } else if (icdPass && elem) {
      res = { reaction: null, mult: 1, consumed: 0, leftover: 0, detail: '元素量为 0（不附着）' }
    }

    steps.push({
      t,
      char: st.char,
      move: st.move,
      tag,
      elem,
      elemZh: elem ? ELEM_ZH[elem] : null,
      u,
      icdPass,
      icdRule: icdRule ? (icdRule.independent ? '独立附着' : `序列/重置${icdRule.reset}s`) : null,
      reaction: res.reaction,
      mult: res.mult,
      detail: res.detail,
      auraAfter: aura.snapshot(),
    })
  }

  // 统计
  const reactions = {}
  for (const s of steps) if (s.reaction) reactions[s.reaction] = (reactions[s.reaction] || 0) + 1

  const byChar = {}
  for (const s of steps) {
    byChar[s.char] = byChar[s.char] || { total: 0, reacted: 0, reactions: {} }
    byChar[s.char].total++
    if (s.reaction) {
      byChar[s.char].reacted++
      byChar[s.char].reactions[s.reaction] = (byChar[s.char].reactions[s.reaction] || 0) + 1
    }
  }

  return {
    steps,
    reactions,
    byChar,
    unmatched,
    duration: steps.length ? steps[steps.length - 1].t : 0,
    summary: Object.entries(reactions).map(([k, v]) => `${k}×${v}`).join(' ') || '无反应',
  }
}

/* ======================= 视图辅助 ======================= */

/** 把循环分析结果整理成卡片/文本可用的结构 */
export function rotationReport (rotation, { particlesByCast = [] } = {}) {
  const analysis = analyzeRotation(rotation)
  return {
    ...analysis,
    stepsView: analysis.steps.map(s => ({
      t: s.t,
      char: s.char,
      move: s.move,
      elemZh: s.elemZh,
      u: s.u,
      icdPass: s.icdPass,
      reaction: s.reaction,
      detail: s.detail,
      aura: Object.entries(s.auraAfter).map(([k, v]) => `${ELEM_ZH[k]}${v.toFixed(2)}`).join(' '),
    })),
    particles: particlesByCast,
  }
}

export default { calcParticles, estimateRecharge, analyzeRotation, rotationReport }
