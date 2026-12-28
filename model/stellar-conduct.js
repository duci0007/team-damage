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

const SSC_MAX_STACKS = 12

// 转换角色清单供排轴、附着分析与本地时序共用。仅靠冰雷队友不能开启辉域。
const conductEnablers = new Set(['奥黛塔', '安娜丝塔夏', '米提亚', '达妮卡', '桑多涅'])
export const enablesConduct = name => conductEnablers.has(name)

/** 本地单目标近似：时间单位毫秒。附着发生在反应前，建域一击本身不计入新域。
 * 域内每人独立 100ms 记录冷却；每 4s 结算上一个窗口，刷新寿命不重置结算时钟。
 */
export class PolestarField {
  expires = 0
  next = 0
  stacks = 0
  stored = 0
  ready = new Map()

  beforeHit (now) {
    if (now >= this.expires) return null
    while (this.next <= now) {
      this.stacks = this.stored
      this.stored = 0
      this.next += 4000
    }
    return this.stacks
  }

  record (now, owner) {
    if (now >= this.expires || now < (this.ready.get(owner) || 0)) return
    this.ready.set(owner, now + 100)
    this.stored = Math.min(SSC_MAX_STACKS, this.stored + 1)
  }

  trigger (now) {
    if (now >= this.expires) {
      this.stacks = this.stored = 0
      this.next = now + 4000
      this.ready.clear()
    }
    this.expires = now + 6000
  }
}

// refreshBuffs 包括建域时的首次结算。仅统计生效快照，不把储存层或固有技能伤害当作开域。
export function simulatePolestarStacks (logs) {
  const timeline = []
  let max = 0, sum = 0, multSum = 0
  for (const entry of Array.isArray(logs) ? logs : []) {
    if (entry?.event !== 'element' || entry.msg !== 'Updating polestar field buff stacks') continue
    const stacks = entry.logs?.new_stacks
    if (!Number.isInteger(stacks) || stacks < 0 || stacks > SSC_MAX_STACKS) continue
    timeline.push({ frame: entry.frame, stacks })
    max = Math.max(max, stacks)
    sum += stacks
    multSum += stacksToMult(stacks)
  }
  const samples = timeline.length
  return { timeline, max, samples, avg: samples ? sum / samples : 0, multAvg: samples ? multSum / samples : 0 }
}

/** 层数 → 反应倍率 */
export function stacksToMult (stacks) {
  const i = Math.max(0, Math.min(SSC_MAX_STACKS, Math.round(Number(stacks) || 0)))
  return STELLAR_CONDUCT_MULT[i]
}

export default { simulatePolestarStacks, stacksToMult, stellarStacksToFieldBonus, STELLAR_CONDUCT_MULT, STELLAR_FIELD_BONUS }
