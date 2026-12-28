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

import { particleBase } from './energy-calc.js'
import { enablesConduct } from './stellar-conduct.js'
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
  Charged: [/charged/i, /extraattack/i, /crimsonplum/i, /aim/i, /sneakarrow/i, /breakthrough/i],
  Skill: [/elementalart/i, /elementalskill/i, /^skill(?:_|$)/i, /_art/i, /summon/i],
  Burst: [/elementalburst/i, /burst/i, /vermil+ionbite/i],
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
  const ZH_KEY = { E: 'Skill', Q: 'Burst', 普攻: 'Normal', 重击: 'Charged', 下落: 'Plunge', 战技: 'Skill', 爆发: 'Burst' }
  const keyEn = ZH_KEY[key] || key
  const isWeaponAttack = /^(Normal|Charged|Plunge)$/i.test(keyEn)
  // 胡桃 E 施放时只开状态，不是战技「血梅香」的延迟火伤。
  if (charName === '胡桃' && keyEn === 'Skill') {
    return { tag: '蝶引来生', source: 'gcsim', elem: toEn(override.elem || 'pyro'), U: override.u ?? 0 }
  }
  // 部分招式由技能赋予元素，招式表为空时再用角色元素兜底。
  const mv = loadMoveData()[charName]
  const selfElem = mv?.elem || null
  const attack = matchAttack(mv, keyEn)
  const blunt = attack?.strike === 'Blunt' || keyEn === 'Plunge'

  const fromBili = () => {
    const g = loadGaugeData().moves[charName]
    if (!g?.length) return null
    // 中文动作词 → biligame 条目名
    const zh = { Normal: '普通攻击', Charged: '重击', Plunge: '下落攻击的落地攻击', Skill: '战技', Burst: '爆发' }[keyEn]
    const name = zh || keyEn
    let row = g.find(m => m.move === name) || g.find(m => m.move.startsWith(name))
    if (!row && keyEn === 'Charged') row = g.find(m => m.move === '瞄准射击')
    if (!row) row = g.find(m => m.move.includes(name))
    if (!row) return null
    const icd = lookupIcd(row.group)
    return {
      // 注意：biligame 的 tag 是「冷却标签」（如「普通攻击」），不是元素。
      // 武器攻击的元素取角色自身元素（附魔/战技状态下的元素变化另由 override 覆盖）
      elem: selfElem,
      U: row.U,
      icdRaw: row.group || null,
      // 同一角色、冷却标签、冷却组同时相同才共享序列。
      icdTag: row.tag || row.move,
      blunt,
      group: row.group || null,
      reset: icd?.r ?? 2.5,
      seq: icd?.seq || [1],
      tag: row.move,
      source: 'biligame',
    }
  }

  const fromLunaris = () => {
    const hit = attack
    if (!hit?.elem) return null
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
      icdTag: hit.icdGroup || hit.name,
      blunt,
      source: 'lunaris',
    }
  }

  const primary = isWeaponAttack ? (fromBili() || fromLunaris()) : (fromLunaris() || fromBili())
  if (!primary) return null
  return {
    ...primary,
    elem: toEn(override.elem || primary.elem),
    U: override.u ?? primary.U,
  }
}
function matchAttack (mv, actionQuery) {
  const all = (mv?.attacks || []).filter(a => a.U > 0)
  if (!all.length) return null
  const q = String(actionQuery || 'Normal')
  const kws = MOVE_KEYWORDS[q] || null

  // 未匹配时不能回退到该角色其他动作的最大附着量（例如将迪卢克 E 取成 Q）。
  const exact = all.filter(a => String(a.name).toLowerCase() === q.toLowerCase())
  const hits = exact.length ? exact : kws ? all.filter(a => kws.some(re => re.test(String(a.name)))) : []
  if (!hits.length) return null
  const typed = hits.filter(a => a.elem)
  const pool = typed.length ? typed : hits

  // 元素量取最大的那条（代表该动作最强的附着形态）
  return pool.reduce((best, a) => {
    if (!best) return a
    if ((a.U || 0) > (best.U || 0)) return a
    return best
  }, null)
}

// 同一次 E 的互斥分支和产球共用冷却不能直接相加。按 gcsim internal/characters/*/skill.go
// 中单次命中、未计命座和额外被动时的粒子期望值：[点按, 长按]；未指定动作方式时取点按。
const SKILL_PARTICLES = {
  班尼特: [2.25, 3], 枫原万叶: [3, 4], 温迪: [3, 4], 申鹤: [3, 4], 夏洛蒂: [3, 5],
  雷泽: [3, 4], 优菈: [1.5, 2.5], 丽莎: [0, 5], 北斗: [2], 可莉: [4], 神里绫华: [4.5], 菲米尼: [2],
}

function pickEnergyEntries (charName, move) {
  const mv = loadMoveData()[charName]
  if (!mv || !mv.energy?.length) return []
  const m = String(move || '').trim()
  const isBurst = /^(?:q|burst|(?:元素)?爆发)$/i.test(m)
  const isSkill = /^(?:e|skill|(?:元素)?战技|短e|长e|长按e)$/i.test(m)
  if (!isBurst && !isSkill) return m ? [] : mv.energy
  // Ball/DropBall 等未标来源的记录只归 E；不能在 E 和 Q 各记一遍。
  // 战技内部也会出现 Burst（按住/爆炸），只有明确标注元素爆发的来源才归 Q。
  let entries = mv.energy.filter(e => /elemental_?burst|(?:^|_)q(?:_|$)|ultimate/i.test(e.src) === isBurst)
  if (isSkill) {
    const hold = /^长/.test(m)
    const counts = SKILL_PARTICLES[charName]
    if (counts) return [{ src: hold ? '长按战技' : '战技', n: (hold ? counts[1] : null) ?? counts[0], chance: 1 }]
    const tapRows = entries.filter(e => /(?:^|_)(?:Click|L)(?:_|$)/i.test(e.src))
    const holdRows = entries.filter(e => /(?:^|_)(?:Hold|H|Burst)(?:_|$)/i.test(e.src))
    if (tapRows.length && holdRows.length) entries = hold ? holdRows : tapRows
  }
  return entries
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
 *   后台：按队伍人数结算（四人队为 60%）
 *   元素充能效率直接乘在回能上
 */
export function estimateRecharge ({ charName, elem, particles, rechargePct = 100, burstCost = 0, onField = true, teamSize = 4 }) {
  const receiverElem = toEn(elem || loadMoveData()[charName]?.elem)
  const { base } = particleBase(particles || {}, { receiverElem, onField, teamSize })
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

  const stellar = rotation.some(st => enablesConduct(st.char))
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
      icdKey = [st.char, info.icdTag || info.tag, info.group || info.icdRaw || 'none'].join('|')
      matched = !!info.elem
    }
    // 未匹配到招式时不给默认 1U（会凭空伪造附着/反应），只认显式 u
    let u = st.u ?? info?.U ?? 0
    if (!matched && !(elem && st.u != null)) unmatched++

    let icdPass = true
    let icdFactor = 1
    if (icdRule && u > 0 && elem !== 'physical') {
      // willAttach 返回序列位倍率：0 = 不附着 / 1 = 常规 / 1.5 = 强化附着（如纳西妲连续普攻）
      icdFactor = Number(icd.willAttach(icdKey, icdRule, t)) || 0
      icdPass = icdFactor > 0
    }
    u *= icdFactor

    let res = { reaction: null, mult: 1, consumed: 0, leftover: 0, detail: '' }
    const blunt = st.blunt ?? info?.blunt ?? false
    if ((elem && u > 0) || blunt || elem === 'geo') {
      res = resolveReaction({ elem: elem || 'physical', u, icdPass, aura, blunt })
    } else if (icdPass && elem) {
      res = { reaction: null, mult: 1, consumed: 0, leftover: 0, detail: '元素量为 0（不附着）' }
    }

    if (stellar && res.reaction === 'superconduct') {
      res.reaction = 'stellarConduct'
      res.detail = res.detail.replace('超导', '星超导（创建或刷新极星辉域）')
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
