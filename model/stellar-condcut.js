/**
 * 星超导·极星辉域叠层推算
 *
 * 依据 gcsim 源码（pkg/reactable/stellarconduct_gadget.go）：
 *   · 触发星超导时生成「极星辉域」，持续 6s，每次触发刷新持续时间
 *   · 域内每发生一次「冰/雷元素附着」计 1 层（同一角色 0.1s ICD）
 *   · 每 4s（sscThinkInterval）结算一次：把这段时间记的层数写进「当前层数」并清零
 *   · 层数上限 12，对应反应倍率表 StellarconductMult[0..12]
 *
 * 所以「某一次星超导伤害吃几层」= 上一次 4s 结算时记下的层数。
 * 这里用 sample() 日志里的 element 事件（冰/雷附着）按上述规则重放。
 *
 * 注：文件名 `stellar-condcut.js` 是历史拼写错误（应为 conduct），
 * 因 model/axis-gcsim.js 直接按该路径 import，暂不改名以免破坏引用。
 */

/** 反应倍率表（gcsim pkg/reactable/stellarconduct.go） */
export const STELLAR_CONDUCT_MULT = [1, 1.45, 1.5, 1.55, 1.6, 1.65, 1.7, 1.75, 1.8, 1.85, 1.9, 1.95, 2]

/**
 * 极星辉域层数 → 冰/雷元素伤害加成（gcsim stellarconduct_gadget.go `stellarConductBuff`）
 * 下标 = 上周期元素力 0~12：0 层（新触发）= 20%，1 层 = 29%，之后每层 +1%，12 层 = 40%。
 * 与 WYH827/GenshinDamageCalculator 的 STAR_SUPERCONDUCT_TABLE 一致。
 */
export const STELLAR_FIELD_BONUS = [0.2, 0.29, 0.3, 0.31, 0.32, 0.33, 0.34, 0.35, 0.36, 0.37, 0.38, 0.39, 0.4]

/** 层数(0~12) → 冰/雷元素伤害加成（0.2 = +20%） */
export function stellarStacksToFieldBonus (stacks) {
  const i = Math.max(0, Math.min(SSC_MAX_STACKS, Math.round(Number(stacks) || 0)))
  return STELLAR_FIELD_BONUS[i]
}

const SSC_FIELD_DUR = 6 * 60      // 极星辉域持续 6s
const SSC_THINK = 4 * 60          // 每 4s 结算
const SSC_STACK_ICD = 0.1 * 60    // 同角色附着计层 ICD 0.1s
const SSC_MAX_STACKS = 12

/**
 * 从 gcsim sample 日志推算每一帧的极星辉域层数。
 *
 * @param {Array} logs sample() 返回的 logs
 * @returns {{ timeline: Array<{frame:number, stacks:number}>, max:number, avg:number, samples:number }}
 */
export function simulatePolestarStacks (logs) {
  const list = Array.isArray(logs) ? logs : []

  // ① 找星超导触发帧（damage 事件的 abil 名带 "Stellar-Conduct"/"stellarconduct"）
  const triggerFrames = []
  for (const l of list) {
    const abil = String(l?.logs?.abil || '')
    if (l.event === 'damage' && /stellar[\s-]?conduct/i.test(abil)) triggerFrames.push(l.frame)
  }

  // ② 冰/雷附着事件（用于计层）
  const applies = []
  for (const l of list) {
    if (l.event !== 'element') continue
    if (l?.msg !== 'application') continue
    const ele = String(l?.logs?.applied_ele || '')
    if (ele !== 'cryo' && ele !== 'electro') continue
    applies.push({ frame: l.frame, char: l.char_index, ele })
  }
  if (!triggerFrames.length && !applies.length) {
    return { timeline: [], max: 0, avg: 0, samples: 0 }
  }

  // ③ 逐帧重放
  const lastFrame = Math.max(
    triggerFrames[triggerFrames.length - 1] || 0,
    applies[applies.length - 1]?.frame || 0,
  )
  const events = [
    ...triggerFrames.map(f => ({ frame: f, type: 'trigger' })),
    ...applies.map(a => ({ frame: a.frame, type: 'apply', char: a.char })),
  ].sort((a, b) => a.frame - b.frame)

  let fieldEnd = -1        // 极星辉域到期帧
  let nextThink = -1       // 下次结算帧
  let recorded = 0         // 本周期已记层数（sscRecordKey）
  let current = 0          // 当前生效层数（PolestarFieldStacksKey）
  const icd = new Map()    // char → 上次计层帧
  const timeline = []

  let stackSum = 0
  let stackSamples = 0
  let maxStacks = 0

  for (const ev of events) {
    // 域到期要先判：已过期的域不能再结算，否则会把「死域」里记的层数写进 current
    if (fieldEnd > 0 && ev.frame > fieldEnd) {
      fieldEnd = -1
      current = 0
      recorded = 0
      nextThink = -1
      icd.clear()   // 计层 ICD 属于当前域，域重置后不能跨域继承
    }
    // 结算点：到达下一次 think
    while (nextThink > 0 && ev.frame >= nextThink) {
      current = Math.min(recorded, SSC_MAX_STACKS)
      recorded = 0
      nextThink += SSC_THINK
      if (nextThink > lastFrame + SSC_THINK) nextThink = -1
    }

    if (ev.type === 'trigger') {
      if (fieldEnd < 0) {
        // 新建域：立即结算一次（源码 newPolestarField → refreshBuffs），层数从 0 开始
        current = 0
        recorded = 0
        icd.clear()
        nextThink = ev.frame + SSC_THINK
      } else {
        nextThink = nextThink > 0 ? nextThink : ev.frame + SSC_THINK
      }
      fieldEnd = ev.frame + SSC_FIELD_DUR
      continue
    }

    // apply：域内且过了同角色 ICD 才计层
    if (fieldEnd < 0 || ev.frame > fieldEnd) continue
    const last = icd.get(ev.char) ?? -Infinity
    if (ev.frame - last < SSC_STACK_ICD) continue
    icd.set(ev.char, ev.frame)
    recorded = Math.min(recorded + 1, SSC_MAX_STACKS)

    timeline.push({ frame: ev.frame, stacks: current })
    stackSum += current
    stackSamples++
    if (current > maxStacks) maxStacks = current
  }

  return {
    timeline,
    max: maxStacks,
    avg: stackSamples ? stackSum / stackSamples : 0,
    samples: stackSamples,
  }
}

/** 层数 → 反应倍率 */
export function stacksToMult (stacks) {
  const i = Math.max(0, Math.min(SSC_MAX_STACKS, Math.round(Number(stacks) || 0)))
  return STELLAR_CONDUCT_MULT[i]
}

export default { simulatePolestarStacks, stacksToMult, stellarStacksToFieldBonus, STELLAR_CONDUCT_MULT, STELLAR_FIELD_BONUS }
