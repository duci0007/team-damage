/**
 * 能量/充能反推 — 时序模拟的配套模块
 *
 * ── 为什么需要「反推」而不是「正推」────────────────────────
 * 玩家真正关心的问题是「**我要堆多少充能才能每轮开出大招**」，
 * 而不是「我现在 140% 充能够不够」。
 *
 * 正推（给定充能算回能）要反复试：不知道要试多少次才能命中。
 * 反推一步到位：
 *   需求量 = 大招消耗 × 循环轮数 − 固定回能
 *   需求充能% = 需求量 / 基准粒子能量 × 100
 * 其中「基准粒子能量」是**不含充能效率**的原始值（球色 × 颗数 × 前后台系数），
 * 这样斜率固定，一次除法就能解出答案。
 *
 * ── 粒子规则（官方）──────────────────────────────────────
 *   同色球 3 点 / 无色球 2 点 / 异色球 1 点
 *   前台吃满，后台按人数折扣：1人=1.0 / 2人=0.8 / 3人=0.7 / 4人=0.6
 *   实际获得 = 颗数 × 单颗值 × 前后台系数 × (充能效率 / 100)
 *
 * ── 来自 lolomi-sim 的经验 ───────────────────────────────
 * 它把「固定回能」（天赋/命座直接加能量，不乘充能）与「粒子回能」分开记，
 * 反推时只把固定回能减掉、粒子部分做除数 —— 这是关键，
 * 混在一起算会得到偏高的充能需求。
 */

/** 单颗球的基础能量 */
export const PARTICLE_VALUE = { same: 3, none: 2, diff: 1 }

/** 后台吃球系数（按队伍人数） */
const OFF_FIELD = { 1: 1, 2: 0.8, 3: 0.7, 4: 0.6 }

/**
 * 把「产球明细」折算成基准能量（不含充能效率）。
 *
 * @param {Object} particles { same, diff, none } 或 { byElem: {元素: 颗数}, none }
 * @param {Object} opts
 *   @param {string} opts.receiverElem  吃球角色的元素（决定同色/异色）
 *   @param {boolean} [opts.onField]    是否前台吃球（默认 true）
 *   @param {number} [opts.teamSize]    队伍人数（后台折扣用，默认 4）
 * @returns {{base:number, detail:{same:number,diff:number,none:number}}}
 */
export function particleBase (particles = {}, opts = {}) {
  const { receiverElem = '', onField = true, teamSize = 4 } = opts
  const off = onField ? 1 : (OFF_FIELD[Math.min(4, Math.max(1, teamSize))] || 0.6)

  const none = Number(particles.none) || 0
  let same = Number(particles.same) || 0
  let diff = Number(particles.diff) || 0

  // 有 byElem 时按吃球角色自身元素重新分同色/异色
  if (particles.byElem) {
    const total = Object.values(particles.byElem).reduce((s, v) => s + v, 0)
    same = receiverElem ? (particles.byElem[receiverElem] || 0) : 0
    diff = total - same
  }

  const base =
    same * PARTICLE_VALUE.same * off +
    diff * PARTICLE_VALUE.diff * off +
    none * PARTICLE_VALUE.none * off

  return { base, detail: { same, diff, none, off } }
}

/**
 * 反推「每轮能开出 N 次大招」所需的充能效率。
 *
 * @param {Object} p
 *   @param {number} p.burstCost     大招能量消耗
 *   @param {number} p.particleBase  每轮基准粒子能量（**不含充能**，用 particleBase 算）
 *   @param {number} [p.flatEnergy]  每轮固定回能（天赋/命座，不乘充能）
 *   @param {number} [p.burstsPerLoop] 每轮要放几次大招（默认 1）
 *   @param {number} [p.startEnergy] 开局能量（默认 0，即从空开始）
 *   @returns {{requiredPct:number|null, need:number, have:number, ok:boolean|null, detail:string}}
 */
export function requiredRecharge ({
  burstCost = 0,
  particleBase: base = 0,
  flatEnergy = 0,
  burstsPerLoop = 1,
  startEnergy = 0,
} = {}) {
  const need = Math.max(1, burstsPerLoop) * burstCost - startEnergy
  if (need <= 0) {
    return { requiredPct: 0, need: 0, have: base + flatEnergy, ok: true, detail: '开局能量已足够' }
  }
  // 固定回能先抵扣，剩下的必须靠粒子
  const fromParticles = need - flatEnergy
  if (fromParticles <= 0) {
    return { requiredPct: 0, need, have: flatEnergy, ok: true, detail: '固定回能已覆盖需求' }
  }
  if (!(base > 0)) {
    return {
      requiredPct: null, need, have: flatEnergy, ok: false,
      detail: '无粒子来源，无法靠充能达成（需要队友产球或调整配装）',
    }
  }
  // 实际粒子能量 = base × 充能%/100 ≥ fromParticles
  const requiredPct = (fromParticles / base) * 100
  return {
    requiredPct: Math.max(100, Math.round(requiredPct * 10) / 10),
    need,
    have: base + flatEnergy,
    ok: null, // 需与当前充能比较才能判断
    detail: `需求 ${need.toFixed(0)} 能量 = 固定 ${flatEnergy.toFixed(0)} + 粒子 ${fromParticles.toFixed(0)}（基准 ${base.toFixed(1)}/轮）`,
  }
}

/**
 * 判断当前充能是否够用，并给出缺口。
 *
 * @param {Object} p
 *   @param {number} p.currentRecharge 当前充能效率（%）
 *   @param {number} p.burstCost
 *   @param {number} p.particleBase
 *   @param {number} [p.flatEnergy]
 *   @param {number} [p.burstsPerLoop]
 * @returns {{ok:boolean, requiredPct:number, currentPct:number, gapPct:number, detail:string}}
 */
export function checkRecharge ({
  currentRecharge = 100,
  burstCost = 0,
  particleBase: base = 0,
  flatEnergy = 0,
  burstsPerLoop = 1,
} = {}) {
  const r = requiredRecharge({ burstCost, particleBase: base, flatEnergy, burstsPerLoop })
  if (r.requiredPct == null) {
    return { ok: false, requiredPct: null, currentPct: currentRecharge, gapPct: null, detail: r.detail }
  }
  const gap = r.requiredPct - currentRecharge
  return {
    ok: gap <= 0,
    requiredPct: r.requiredPct,
    currentPct: currentRecharge,
    gapPct: gap > 0 ? Math.round(gap * 10) / 10 : 0,
    detail: gap > 0
      ? `还差 ${(Math.round(gap * 10) / 10)}% 充能（当前 ${currentRecharge}%，需要 ${r.requiredPct}%）`
      : `充能充足（当前 ${currentRecharge}%，需求 ${r.requiredPct}%，余量 ${(-gap).toFixed(1)}%）`,
  }
}

/* ============================== 与时序模拟结合 ============================== */

/**
 * 从时序模拟结果统计每个人实际获得的能量与放大了次数。
 *
 * @param {Object} result TimelineSim.result()
 * @param {Array} rotations 原始动作列表（含 energy 字段）
 * @returns {Object} { 角色名: { gained, bursts, need } }
 */
export function analyzeEnergy (result = {}, rotations = []) {
  const out = {}
  for (const a of rotations) {
    const name = a.owner
    if (!out[name]) out[name] = { gained: 0, bursts: 0, casts: 0 }
    out[name].casts++
    if (a.energy) out[name].gained += a.energy
    if (a.isBurst) out[name].bursts++
  }
  for (const [name, v] of Object.entries(result.energy || {})) {
    if (!out[name]) out[name] = { gained: 0, bursts: 0, casts: 0 }
    out[name].gained = v
  }
  return out
}

export default {
  PARTICLE_VALUE, particleBase, requiredRecharge, checkRecharge, analyzeEnergy,
}
