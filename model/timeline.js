/**
 * 离散事件调度器 — 队伍整轴时序模拟的骨架
 *
 * ── 为什么是离散事件而不是逐帧 ─────────────────────────────
 * 逐帧（1/60 秒步进）在 30 秒轴上是 1800 次循环，每次都要遍历全队状态；
 * 而实际有意义的状态变化只有「动作开始/命中/增益到期/冷却结束」这些**离散时刻**，
 * 通常只有几十到几百个。离散事件只在这些时刻推进，快一到两个数量级，且完全确定性。
 *
 * ── 排序规则（关键）──────────────────────────────────────
 * 事件按 `(time, phase, seq)` 三元组排序：
 *   time   —— 毫秒整数（避免浮点误差导致同一时刻事件乱序）
 *   phase  —— 同一毫秒内的阶段：expire(0) < effect(10) < hit(20) < proc(30)
 *             先清理到期状态，再结算效果，再命中，最后触发连锁反应
 *   seq    —— 插入序号，保证同 time 同 phase 时先来先执行（稳定排序）
 *
 * 这套规则来自 lolomi-sim 的 StrictExecutor（已被验证能复现实战）。
 *
 * ── 与 element.js / dmg-core.js 的分工 ────────────────────
 *   element.js    —— 元素附着/ICD/反应判定（本模块调用它）
 *   dmg-core.js   —— 单次伤害乘区（本模块调用它）
 *   本模块        —— 什么时候、谁、打什么、吃到什么增益
 *
 * ── 用法 ─────────────────────────────────────────────────
 *   const sim = new TimelineSim({ duration: 20, chars: [...] })
 *   sim.addAction({ owner, at, duration, hits: [{at, label, mult, elem, ...}] })
 *   sim.buff({ owner, at, duration, data: { atkPct: 0.2 } })
 *   sim.run()  →  { total, dps, hits[], timeline[], auras[] }
 */

import { AuraState, IcdCounter, FROZEN_KEY, attachDurability, resolveReaction } from './element.js'
import { calcHit, hitOptions, damageReactionKey, REACTIONS } from './dmg-core.js'
import { enablesConduct, PolestarField, stellarStacksToFieldBonus } from './stellar-conduct.js'
import { buildHuacai } from './buffs.js'
import { numericAttrs } from './attr-values.js'

/** 中文元素 → element.js 内部键 */
const ELEM_KEY = {
  火: 'pyro', 水: 'hydro', 风: 'anemo', 雷: 'electro',
  草: 'dendro', 冰: 'cryo', 岩: 'geo', 物理: 'physical',
  pyro: 'pyro', hydro: 'hydro', anemo: 'anemo', electro: 'electro',
  dendro: 'dendro', cryo: 'cryo', geo: 'geo', physical: 'physical',
}

/** 事件阶段（同一毫秒内的执行顺序） */
export const PHASE = Object.freeze({ expire: 0, effect: 10, hit: 20, proc: 30 })

/** 时间单位：整毫秒。1 秒 = 1000ms，60 帧 = 1000ms */
export const FPS = 60
export const MS_PER_SEC = 1000

/* ============================== 事件队列 ============================== */

class EventQueue {
  constructor () {
    this.items = []
    this.seq = 0
  }

  /** 二分插入，保持 (time, phase, seq) 有序 */
  push (time, phase, tag, fn) {
    const ev = { time, phase, tag, fn, seq: this.seq++ }
    let lo = 0
    let hi = this.items.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      const a = this.items[mid]
      if (a.time < time || (a.time === time && a.phase <= phase)) lo = mid + 1
      else hi = mid
    }
    this.items.splice(lo, 0, ev)
    return ev
  }

  shift () { return this.items.shift() }
  get length () { return this.items.length }
  peek () { return this.items[0] || null }
  clear () { this.items.length = 0 }
}

/* ============================== 角色运行时 ============================== */

/**
 * 一个角色在模拟中的状态。
 * 属性用「基础快照 + 动态修正」表示：基础来自面板，动态来自当前生效的增益。
 */
class CharRuntime {
  constructor ({ name, attr = {}, level = 90, element = '', cons = 0 }) {
    this.name = name
    this.level = Number(level) || 90
    this.baseAttr = numericAttrs(attr)
    this.element = element
    this.cons = cons
    /** 当前生效的增益：[{key, value, expireAt, source, note}] */
    this.buffs = []
    /** 冷却：skillName → 结束时刻(ms) */
    this.cooldowns = new Map()
    /** 资源计数：能量、层数、愿力… */
    this.resources = new Map()
    /** 是否在场 */
    this.onField = false
    /** 动作锁：当前不可行动直到该时刻 */
    this.lockedUntil = 0
  }

  /** 取当前时刻的有效属性（基础 + 生效增益） */
  attrAt (now) {
    const a = { ...this.baseAttr }
    for (const b of this.buffs) {
      if (b.expireAt != null && b.expireAt <= now) continue
      const v = b.value
      switch (b.key) {
        case 'atkPct': a.atk = (a.atk || 0) + (b.whiteAtk || 0) * v; break
        case 'atkFlat': a.atk = (a.atk || 0) + v; break
        case 'cpct': a.cpct = (a.cpct || 0) + v * 100; break
        case 'cdmg': a.cdmg = (a.cdmg || 0) + v * 100; break
        case 'dmg': a.dmg = (a.dmg || 0) + v * 100; break
        case 'mastery': a.mastery = (a.mastery || 0) + v; break
        case 'hpPct': a.hp = (a.hp || 0) + (b.whiteHp || 0) * v; break
        case 'defPct': a.def = (a.def || 0) + (b.whiteDef || 0) * v; break
        case 'resReduction': case 'ignoreDef': case 'defReduction': case 'ampBonus':
        case 'dmgBonus': case 'multBonus': case 'flatDmg': case 'flatReactionBonus':
        case 'reactionBonus': case 'elevated': case 'fypct': case 'astralBonus':
          a[b.key] = (a[b.key] || 0) + v; break
        case 'stellarBonus': a.astralBonus = (a.astralBonus ?? a.stellarBonus ?? 0) + v; break
        default: break
      }
    }
    // 暴击率封顶 100%
    if (a.cpct > 100) a.cpct = 100
    return a
  }

  addBuff (buff) { this.buffs.push(buff) }
  pruneBuffs (now) { this.buffs = this.buffs.filter(b => b.expireAt == null || b.expireAt > now) }
}

/* ============================== 主模拟器 ============================== */

export class TimelineSim {
  /**
   * @param {Object} opts
   * @param {number} opts.duration      轴长（秒）
   * @param {Array}  opts.chars         角色 [{name, attr, element, cons, white:{atk,hp,def}}]
   * @param {number} [opts.enemyLv]     敌人等级
   * @param {number} [opts.enemyRes]    敌人抗性
   * @param {string} [opts.critMode]    expect | crit | nocrit
   * @param {boolean} [opts.assumeCryo] 敌人是否全程冰附着（无附着引擎时的简化）
   */
  constructor (opts = {}) {
    this.duration = Math.round((opts.duration || 20) * MS_PER_SEC)
    this.enemyLv = opts.enemyLv ?? 103
    this.enemyRes = opts.enemyRes ?? 0.1
    this.critMode = opts.critMode || 'expect'
    this.assumeCryo = opts.assumeCryo ?? false

    this.queue = new EventQueue()
    this.now = 0
    this.chars = new Map()
    for (const c of opts.chars || []) {
      const rt = new CharRuntime(c)
      rt.white = c.white || {}
      rt.cryoCrit = c.cryoCrit || 0
      rt.frozenCrit = c.frozenCrit || 0
      rt.conductCrit = c.conductCrit || 0
      rt.enemyAuraDmg = c.enemyAuraDmg || []
      rt.superconductBonus = c.superconductBonus || 0
      rt.directConductBonus = c.directConductBonus || 0
      this.chars.set(c.name, rt)
      if (c.name === '奥黛塔') this.huacai = buildHuacai([], c)
    }

    this.field = [...this.chars.keys()].some(enablesConduct) ? new PolestarField() : null
    this.superconductUntil = 0
    this.auras = new AuraState()
    this.icd = new IcdCounter()

    /** 逐击记录 */
    this.hits = []
    /** 时间轴（动作起止） */
    this.actions = []
    /** 每次反应的记录（供展示/调试） */
    this.reactions = []
    /** 能量收支 */
    this.energy = new Map()
    /** 勾子：外部可注入「命中时」逻辑（武器被动、协同攻击等） */
    this.hooks = { onHit: [], onAction: [], onExpire: [] }
  }

  /* ---------- 注册 ---------- */

  /** 注册一个动作（施放技能） */
  addAction ({ owner, at = 0, duration = 0, name = '', act = name, off = false, hits = [], energy = 0, cooldown = 0, requires = null }) {
    const startMs = Math.round(at * MS_PER_SEC)
    this.queue.push(startMs, PHASE.effect, `action:${owner}:${name}`, () => {
      const rt = this.chars.get(owner)
      if (!rt) return
      if (requires && !requires(this, rt)) return
      if (rt.cooldowns.get(name) > this.now) return
      if (rt.lockedUntil > this.now) return

      // 只有通过释放条件、冷却和动作锁的动作才改变前后台；后台伤害不切人。
      this.huacai?.recordAction({ owner, act, at: this.now / MS_PER_SEC, off })
      rt.lockedUntil = this.now + Math.round(duration * MS_PER_SEC)
      if (cooldown > 0) rt.cooldowns.set(name, this.now + Math.round(cooldown * MS_PER_SEC))
      if (energy) this.addEnergy(owner, energy, `施放${name}`)

      const rec = { owner, name, start: this.now, end: rt.lockedUntil, hits: [] }
      this.actions.push(rec)

      // 排入每一击
      for (const h of hits) {
        const hitMs = this.now + Math.round((h.at || 0) * MS_PER_SEC)
        if (hitMs >= this.duration) continue
        this.queue.push(hitMs, PHASE.hit, `hit:${owner}:${h.label}`, () => {
          const r = this.resolveHit(owner, h, rec)
          if (r) rec.hits.push(r)
        })
      }
      for (const fn of this.hooks.onAction) fn(this, rt, rec)
    })
    return this
  }

  /** 注册一个限时增益 */
  addBuff ({ owner, at = 0, duration = null, key, value, source = '', note = '', cond = null }) {
    const atMs = Math.round(at * MS_PER_SEC)
    this.queue.push(atMs, PHASE.effect, `buff:${owner}:${key}`, () => {
      const rt = this.chars.get(owner)
      if (!rt) return
      if (cond && !cond(this, rt)) return
      const expireAt = duration == null ? null : atMs + Math.round(duration * MS_PER_SEC)
      rt.addBuff({ key, value, expireAt, source, note, whiteAtk: rt.white?.atk, whiteHp: rt.white?.hp, whiteDef: rt.white?.def })
      if (expireAt != null) {
        this.queue.push(expireAt, PHASE.expire, `expire:${owner}:${key}`, () => {
          rt.pruneBuffs(this.now)
          for (const fn of this.hooks.onExpire) fn(this, rt, key)
        })
      }
    })
    return this
  }

  /** 注册一个纯定时事件 */
  at (timeSec, fn, tag = 'custom') {
    this.queue.push(Math.round(timeSec * MS_PER_SEC), PHASE.proc, tag, () => fn(this))
    return this
  }

  addEnergy (name, amount, source = '') {
    const cur = this.energy.get(name) || 0
    this.energy.set(name, cur + amount)
    const rt = this.chars.get(name)
    if (rt) rt.resources.set('energy', (rt.resources.get('energy') || 0) + amount)
    return this
  }

  /* ---------- 结算 ---------- */

  /**
   * 单次命中结算：附着 → 反应 → 伤害。
   * 这里会调用 element.js 的 AuraState / resolveReaction 与 dmg-core 的 calcHit。
   */
  resolveHit (owner, hit, actionRec) {
    const rt = this.chars.get(owner)
    if (!rt) return null
    const attr = rt.attrAt(this.now)
    const nowSec = this.now / MS_PER_SEC
    // 取命中时的层数，二命的攻击力按受益角色白值计算，只修改本击属性副本。
    const huacai = this.huacai?.huacaiAt(nowSec, owner)
    if (huacai?.data.atkPct) attr.atk = (attr.atk || 0) + (rt.white.atk || 0) * huacai.data.atkPct / 100

    const elem = hit.elem || rt.element
    const u = hit.u ?? 1 // 附着量（U）

    // 附着按时间自然衰减到当前时刻
    this.auras.tick(Math.max(0, nowSec - (this._lastAuraSec ?? 0)))
    this._lastAuraSec = nowSec
    const hasEnemyAura = elem => elem === 'cryo'
      ? (this.assumeCryo || this.auras.has('cryo') || this.auras.has(FROZEN_KEY))
      : this.auras.has(elem)
    for (const b of rt.enemyAuraDmg) {
      if (b.elements?.some(hasEnemyAura)) attr.dmg = (attr.dmg || 0) + (b.value || 0) * 100
    }

    // 只在命中时结算一次附着。预先声明的剧变事件自身不再施加元素。
    const key = ELEM_KEY[elem] || elem
    const fieldStacks = this.field?.beforeHit(this.now) ?? null
    const benefits = key === 'cryo' || key === 'electro'
    if (fieldStacks != null) {
      if (benefits) attr.dmg = (attr.dmg || 0) + stellarStacksToFieldBonus(fieldStacks) * 100
      attr.stellarStacks = fieldStacks
    }
    // 命中前的减抗状态决定幻灭四件套暴击率；同类减抗只刷新，不叠加。
    const conductive = fieldStacks != null || this.now < this.superconductUntil
    if (conductive) {
      if (key === 'physical') attr.resReduction = (attr.resReduction || 0) + 0.4
      if (rt.conductCrit) attr.cpct = Math.min(100, (attr.cpct || 0) + rt.conductCrit * 100)
    }
    const explicitTransform = REACTIONS[damageReactionKey(hit.reaction)]?.kind === 'transform'
    const auraDescBefore = this.auras.describe()
    const enemyCryoOrFrozen = this.assumeCryo || this.auras.has('cryo') || this.auras.has(FROZEN_KEY)
    // 双冰看消耗前的附着；胡桃 E 的生命转攻击随附魔到期或换人失效。
    if (enemyCryoOrFrozen && rt.cryoCrit) attr.cpct = Math.min(100, (attr.cpct || 0) + rt.cryoCrit * 100)
    if (this.auras.has(FROZEN_KEY) && rt.frozenCrit) attr.cpct = Math.min(100, (attr.cpct || 0) + rt.frozenCrit * 100)
    if (hit.atkFlat) attr.atk = (attr.atk || 0) + hit.atkFlat
    let reaction = hit.reaction || null
    let icdPass = true
    let appliedU = 0
    if (!explicitTransform && ((key && key !== 'physical' && u > 0) || hit.blunt)) {
      const icdKey = owner + '|' + (hit.icdGroup || hit.label || 'default')
      const factor = hit.icdRule ? this.icd.willAttach(icdKey, hit.icdRule, nowSec) : 1
      icdPass = factor > 0
      appliedU = key === 'physical' ? 0 : u * factor
      if (this._resolveReactionFn) {
        const rr = this._resolveReactionFn({
          elem: key, u: appliedU, icdPass, aura: this.auras, blunt: !!hit.blunt,
        })
        if (rr?.reaction) reaction = rr.reaction
      } else if (icdPass && appliedU > 0) {
        const d = attachDurability(appliedU)
        this.auras.attach(key, d.amount, d.decayPerSec)
      }
    }

    if (benefits && appliedU > 0) this.field?.record(this.now, owner)
    // 冰雷触发建域只保留触发招式的直伤，不再附送普通超导或虚构的满层星超导伤害。
    const openedField = !!this.field && reaction === 'superconduct' && !explicitTransform
    if (openedField) {
      this.field.trigger(this.now)
      reaction = 'stellarConduct'
    } else if (reaction === 'superconduct') {
      this.superconductUntil = this.now + 12000
    }
    const cond = {
      enemyCryoOrFrozen,
      enemySuperconduct: conductive || openedField || reaction === 'superconduct',
      lowHpEnemy: false,
    }

    // 附着触发的剧变为技能直伤外的独立伤害，不吃本击的额外固定伤害、倍率或双暴。
    // 显式反应事件 / 星月直伤和增幅、激化直接算一次，避免重复。
    const damageKey = openedField ? null : damageReactionKey(reaction)
    const opts = hitOptions({ ...hit, elem, reaction: damageKey }, {
      ...attr, attr, charLv: rt.level, enemyLv: this.enemyLv, enemyRes: this.enemyRes,
      critMode: this.critMode,
    })
    // 华彩只增强星超导直伤与星扩散，不影响开域直伤、普通超导和月反应。
    if (huacai && (damageKey === 'stellarSwirl' || (damageKey === 'stellarConduct' && opts.astralDirect))) {
      opts.astralBonus += huacai.data[damageKey] / 100
      opts.elevated += (huacai.data.elevated || 0) / 100
    }
    if (damageKey === 'superconduct') opts.reactionBonus += rt.superconductBonus
    if (damageKey === 'stellarConduct' && opts.astralDirect) opts.reactionBonus += rt.directConductBonus
    const proc = !explicitTransform && REACTIONS[damageKey]?.kind === 'transform'
    const dmg = this._calcHit(proc ? { ...opts, reaction: null } : opts)
    const extra = proc ? this._calcHit({ ...opts, flatDmg: 0, mult: 0, terms: undefined }) : null

    const rec = {
      t: nowSec,
      owner,
      label: hit.label || '',
      elem,
      mult: hit.mult || 0, terms: hit.terms,
      reaction,
      icdPass, appliedU, fieldStacks,
      ...(this.huacai && { huacaiStacks: huacai?.stacks ?? 0 }),
      aura: auraDescBefore,
      avg: (dmg?.avg || 0) + (extra?.avg || 0),
      crit: (dmg?.crit || 0) + (extra?.crit || 0),
      reactionAvg: extra?.avg ?? (damageKey ? dmg?.avg || 0 : 0),
      attr: { atk: Math.round(attr.atk), cpct: +((attr.cpct || 0).toFixed(1)), cdmg: +((attr.cdmg || 0).toFixed(1)) },
      action: actionRec?.name || '',
    }
    this.hits.push(rec)
    if (reaction) this.reactions.push({ t: rec.t, owner, reaction, elem })

    for (const fn of this.hooks.onHit) fn(this, rt, rec, cond)
    return rec
  }

  /** 允许注入其他单次伤害计算器 */
  useDamageCalc (fn) {
    this._calcHit = fn
    return this
  }

  /** 注入反应判定函数（element.js 的 resolveReaction） */
  useReaction (fn) {
    this._resolveReactionFn = fn
    return this
  }

  /* ---------- 运行 ---------- */

  run () {
    if (!this._calcHit) {
      // 未注入时用空实现（只跑时序）
      this._calcHit = () => ({ avg: 0, crit: 0 })
    }
    while (this.queue.length) {
      const ev = this.queue.peek()
      if (!ev || ev.time >= this.duration) break
      this.queue.shift()
      this.now = ev.time
      try { ev.fn() } catch (err) {
        // 单个事件失败不应中断整轴
        this.errors = this.errors || []
        this.errors.push({ t: this.now, tag: ev.tag, error: err.message })
      }
    }
    this.now = this.duration
    return this.result()
  }

  result () {
    const durationSec = this.duration / MS_PER_SEC
    const total = this.hits.reduce((s, h) => s + h.avg, 0)
    const totalCrit = this.hits.reduce((s, h) => s + h.crit, 0)

    const byOwner = {}
    const byReaction = {}
    const byElem = {}
    for (const h of this.hits) {
      byOwner[h.owner] = (byOwner[h.owner] || 0) + h.avg
      if (h.reaction) byReaction[h.reaction] = (byReaction[h.reaction] || 0) + h.reactionAvg
      if (!h.reaction || h.avg !== h.reactionAvg) {
        byReaction.none = (byReaction.none || 0) + (h.avg - h.reactionAvg)
      }
      const ek = h.elem || 'phys'
      byElem[ek] = (byElem[ek] || 0) + h.avg
    }

    return {
      total,
      totalCrit,
      dps: durationSec > 0 ? total / durationSec : 0,
      dpsCrit: durationSec > 0 ? totalCrit / durationSec : 0,
      duration: durationSec,
      hits: this.hits,
      actions: this.actions,
      reactions: this.reactions,
      byOwner,
      byReaction,
      byElem,
      energy: Object.fromEntries(this.energy),
      errors: this.errors || [],
    }
  }
}

/* ============================== 便捷构造 ============================== */

/**
 * 从「动作列表」快速构造并运行一个模拟。
 *
 * @param {Object} opts
 *   duration, chars, enemyLv, enemyRes, critMode
 *   rotation: [{ owner, at, name, duration, hits:[{at,label,mult,elem,u,reaction}] }]
 *   buffs:    [{ owner, at, duration, key, value }]
 * @returns {Object} result()
 */
export async function simulate (opts = {}) {
  const sim = new TimelineSim(opts)
  sim.useDamageCalc(calcHit).useReaction(resolveReaction)

  for (const b of opts.buffs || []) sim.addBuff(b)
  for (const a of opts.rotation || []) sim.addAction(a)
  return sim.run()
}

export default { TimelineSim, simulate, PHASE, FPS, MS_PER_SEC }
