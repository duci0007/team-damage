/**
 * 增益生命周期引擎（buff lifecycle）
 *
 * 与「静态注入」的区别：增益有【挂载时机】【作用目标】【失效条件】，要在手法时序里推演。
 *
 * ── 三种失效条件 ──────────────────────────────────────────
 *   1. onLeave   目标角色退场即失效（如尼可圣祝之引给别人的那份、阿罗夏猎者之准）
 *   2. expire    到时失效（按持续时间）
 *   3. persistent 持续到技能本身结束（脱手召唤物、领域效果）
 *
 * ── 锁面板（snapshot） ────────────────────────────────────
 *   某些技能在【释放瞬间】冻结施放者面板，之后整段技能都用这个快照
 *   （如香菱旋火轮、行秋剑雨、北斗斫雷）。快照值不受后续增益影响。
 *
 * ── 作用目标 ──────────────────────────────────────────────
 *   self    只给施放者自己
 *   active  只给当前场上角色（施放时在场的那个）
 *   team    全队（含后台）
 *   next    给下一个上场的角色（施放后立即切人的那种）
 *
 * ── 增益数据来源（优先级）────────────────────────────────
 *   ① model/mechanics.js 的 MANUAL_OVERRIDES（人工核对，可信）
 *   ② data/char-mechanics.json（自动提取，覆盖广）
 *   ③ 本文件的 CHAR_BUFFS（硬编码兜底，逐步被机制库取代）
 */
import { buffsOfSkill, resolveBuffValue, resolveRef, collectTalentVals } from './mechanics.js'

/* ============================ 数据结构 ============================ */

/**
 * 增益定义（CharKit 的增益条目）
 * @typedef {Object} BuffDef
 * @property {string} id          唯一标识
 * @property {string} title       展示标题（含 [key] 占位）
 * @property {Object} data        数值 { atkPct, atkPlus, dmg, cpct, cdmg, mastery, kx, fypct, ... }
 * @property {number} [dur]       持续时间（秒）；无 = 永久/由失效条件决定
 * @property {'onLeave'|'expire'|'persistent'} [expireMode]
 * @property {'self'|'active'|'team'|'next'} [scope]
 * @property {boolean} [snapshot] 是否锁面板（施放时快照）
 * @property {string} [from]      来源技能（a/e/q/p1..p4/c1..c6）
 */

/* ============================ 调度器 ============================ */

/**
 * 增益调度器：按手法时序管理增益的生效窗口。
 *
 * 用法：
 *   const sched = new BuffScheduler()
 *   sched.cast({ caster:'班尼特', action:'Q', at:0, dur:12, scope:'team', buffs:[...] })
 *   sched.at(5)   // → 该时刻生效的增益列表
 *   sched.markLeave('班尼特', 1.2)  // 角色下场 → 该角色挂的 onLeave 增益失效
 */
export class BuffScheduler {
  /**
   * @param {Object} [opts]
   * @param {(name:string)=>number|undefined} [opts.energyMaxOf] 角色名 → 元素能量上限。
   *   按能量缩放的增益（scale.by='energyMax'）在 at() 时按**受益角色**现算，故需要这个取数口。
   */
  constructor (opts = {}) {
    /** @type {Array<{id,caster,target,scope,buffs,start,end,expireMode,snapshot,snapshotOf,scale}>} */
    this.entries = []
    this._seq = 0
    /** 退场记录：角色 → [时间...]（按时间追加） */
    this.leaves = new Map()
    this.energyMaxOf = typeof opts.energyMaxOf === 'function' ? opts.energyMaxOf : null
  }

  /**
   * 登记一次施放。
   * @param {Object} o
   * @param {string} o.caster    施放者
   * @param {string} o.action    动作名（E/Q/重击…）
   * @param {number} o.at        施放时刻（秒）
   * @param {number} [o.dur]     持续秒数
   * @param {string} [o.expireMode] onLeave / expire / persistent
   * @param {string} [o.scope]   self / active / team / next
   * @param {Array}  o.buffs     增益列表（BuffDef 或 {title,data}）
   * @param {boolean} [o.snapshot] 是否锁面板
   * @param {Object} [o.snapshotOf] 快照的面板值（{atk, mastery, ...}）
   * @param {string} [o.target]  作用对象（scope=active/next 时指定具体角色）
   */
  /**
   * 登记一次施放。
   * @param {Object} o
   * @param {string} o.caster    施放者
   * @param {string} o.action    动作名（E/Q/重击…）
   * @param {number} o.at        施放时刻（秒）
   * @param {number} [o.dur]     持续秒数
   * @param {string} [o.expireMode] onLeave / expire / persistent
   * @param {string} [o.scope]   self / active / team / next
   * @param {Array}  o.buffs     增益列表（BuffDef 或 {title,data}）
   * @param {boolean} [o.snapshot] 是否锁面板
   * @param {string} [o.target]  作用对象
   * @param {Array} [o.snapshotBuffs] 快照时点生效的**外部**增益（锁面板时冻结）
   * @param {Object} [o.scale]   按受益者缩放的元信息，如 { by:'energyMax', keys:['qDmg'], fallback:80 }
   */
  cast (o) {
    const mode = o.expireMode || (o.dur ? 'expire' : 'persistent')
    // 有 dur 就一定有到期时刻（哪怕 expireMode=persistent，它表示「角色下场不消失，但到时仍会结束」）
    const hasDur = typeof o.dur === 'number' && o.dur > 0
    const entry = {
      id: `b${++this._seq}`,
      caster: o.caster,
      action: o.action || '',
      target: o.target || (o.scope === 'self' ? o.caster : null),
      scope: o.scope || 'team',
      buffs: o.buffs || [],
      start: o.at ?? 0,
      end: hasDur ? (o.at ?? 0) + o.dur : Infinity,
      expireMode: mode,
      snapshot: !!o.snapshot,
      snapshotOf: o.snapshotOf || null,
      note: o.note || '',
      // 按能量/面板缩放的增益：buffs.data 里只存「每点」基础值，受益者各自的能量上限在 at() 现算
      scale: o.scale || null,
    }
    // 锁面板：把施放瞬间生效的外部增益冻结进来，整段技能持续期间都用这份
    if (entry.snapshot && o.snapshotBuffs?.length) {
      entry.snapshotBuffs = o.snapshotBuffs.map(b => ({
        title: b.title, data: { ...(b.data || {}) }, ...(b._origFrom ? { _origFrom: b._origFrom } : {}),
      }))
    }
    this.entries.push(entry)
    return entry
  }

  /** 记录某角色在某时刻退场 */
  markLeave (caster, at) {
    if (!this.leaves.has(caster)) this.leaves.set(caster, [])
    this.leaves.get(caster).push(at)
  }

  /** 某角色在 after 之后最近一次退场时刻（没有则 undefined） */
  _nextLeave (char, after) {
    const leaves = this.leaves.get(char)
    if (!leaves?.length) return undefined
    return leaves.find(l => l > after)
  }

  /** 按能量缩放的增益：取受益角色的元素能量上限；缺省回落到施放者的（兼容直连用法） */
  _energyMaxFor (who, e) {
    if (e.scale?.by !== 'energyMax') return 0
    if (who && this.energyMaxOf) {
      const v = this.energyMaxOf(who)
      if (typeof v === 'number' && v > 0) return v
    }
    return e.scale.fallback || 0
  }

  /** 基础值 × 能量上限；返回新对象，绝不原地改 entry.buffs 里的 data（避免跨调用串味） */
  _scaleByEnergy (data, e, em) {
    if (!em) return data
    const out = { ...(data || {}) }
    const keys = e.scale.keys?.length ? e.scale.keys : Object.keys(out)
    for (const k of keys) if (typeof out[k] === 'number') out[k] = out[k] * em
    return out
  }

  /** 某条目在 t 时刻是否生效（onLeave 的 who 维度在 at() 里判定） */
  isActive (e, t) {
    if (t < e.start) return false
    // 有到期时刻就先判到期（无论哪种 expireMode）
    if (e.end !== Infinity && t >= e.end) return false
    if (e.expireMode === 'onLeave') {
      // 退场即失效：按「被作用角色」判定（scope=active/self 时 target 即当时场上角色），
      // 没有 target 才退回施放者；at() 里还会按受益者 who 再判一次
      const owner = e.target || e.caster
      const next = this._nextLeave(owner, e.start)
      if (next !== undefined && t >= next) return false
    }
    return true
  }

  /**
   * t 时刻对某角色生效的增益。
   * @param {number} t
   * @param {string} who      受益角色
   * @param {string} [activeChar] 当前场上角色（用于 scope=active/next 判定）
   * @param {Object} [opts]
   * @param {boolean} [opts.withSnapshotBuffs] 是否附带锁面板冻结的增益（默认 true）
   */
  at (t, who = null, activeChar = null, opts = {}) {
    const withSnap = opts.withSnapshotBuffs !== false
    const out = []
    for (const e of this.entries) {
      if (!this.isActive(e, t)) continue
      // 作用域判定：who 为 null 时表示「取全部」（不过滤）
      if (who) {
        if (e.scope === 'self' && who !== e.caster) continue
        if (e.scope === 'active' && activeChar && who !== activeChar) continue
        if (e.scope === 'next' && e.target && who !== e.target) continue
        // 退场即失效：按「受益者本人」再判一次退场（scope=active 时即被作用角色）
        if (e.expireMode === 'onLeave') {
          const next = this._nextLeave(e.target || who || e.caster, e.start)
          if (next !== undefined && t >= next) continue
        }
      }
      const em = this._energyMaxFor(who, e)
      for (const b of e.buffs) {
        // 没有缩放时也复制一份 data：避免不同调用方/叠加路径原地改到 entry 里的同一个对象
        const data = em ? this._scaleByEnergy(b.data, e, em) : { ...(b.data || {}) }
        out.push({ ...b, data, _from: e.caster, _action: e.action, _snapshot: e.snapshot, _snapshotOf: e.snapshotOf })
      }
      // 锁面板技能：附带释放瞬间冻结的外部增益（保留原始来源归因）
      if (withSnap && e.snapshot && e.snapshotBuffs?.length) {
        for (const b of e.snapshotBuffs) {
          out.push({ ...b, _from: b._origFrom || e.caster, _action: e.action, _frozen: true, _frozenAt: e.start, _holder: e.caster })
        }
      }
    }
    const huacai = this.huacaiAt?.(t, who)
    if (huacai) out.push(huacai)
    return out
  }

  /** 导出时间线（调试用） */
  timeline () {
    return this.entries.map(e => ({
      caster: e.caster, action: e.action, start: e.start,
      end: e.expireMode === 'expire' ? e.end : (e.expireMode === 'onLeave' ? '下场' : '持续'),
      scope: e.scope, snapshot: e.snapshot,
      titles: e.buffs.map(b => b.title).join(' / '),
    }))
  }
}

/* ============================ 锁面板 ============================ */

/**
 * 面板快照：记录施放瞬间的属性值，用于锁面板技能。
 *
 * 锁面板的正确语义（用户澄清）：
 *   技能在 T 释放时，把「施放者面板 + 此刻生效的所有增益」冻结成一个快照，
 *   之后整段技能持续期间（T → T+dur）一直用这份快照，
 *   即使施放者下场、增益过期、增益新增，都不影响这段技能。
 *
 *   例：某技能持续 20 秒且锁面板，在班尼特Q（12秒）内释放 →
 *       班尼特Q 12 秒后过期了，但这个技能到 20 秒为止都还吃得到班尼特加攻。
 */
export function snapshotAttr (attr = {}) {
  const pick = ['atk', 'atkBase', 'hp', 'hpBase', 'def', 'defBase',
    'mastery', 'cpct', 'cdmg', 'recharge', 'dmg', 'phy', 'diffelem']
  const out = {}
  for (const k of pick) {
    if (attr[k] != null) out[k] = attr[k]
  }
  return out
}

/**
 * 计算一处快照的「实际生效属性」：面板 + 该时刻生效的增益之和。
 *
 * @param {Object} baseAttr 施放者面板（{atk, atkBase, cpct, cdmg, mastery, dmg, ...}）
 * @param {Array} activeBuffs 该时刻生效的增益列表（[{title, data}]）
 * @returns {Object} 快照后的属性（可直接作为后续伤害计算的基准）
 */
export function captureSnapshot (baseAttr = {}, activeBuffs = []) {
  const snap = { ...snapshotAttr(baseAttr) }
  // 累加各增益
  const add = { atkPlus: 0, atkPct: 0, cpct: 0, cdmg: 0, mastery: 0, dmg: 0, kx: 0, fypct: 0 }
  for (const b of activeBuffs) {
    const d = b?.data || {}
    for (const k of Object.keys(add)) {
      if (typeof d[k] === 'number') add[k] += d[k]
    }
  }
  const baseAtk = Number(snap.atkBase) || 0
  if (add.atkPlus || add.atkPct) {
    snap.atk = (Number(snap.atk) || 0) + add.atkPlus + baseAtk * add.atkPct / 100
  }
  if (add.cpct) snap.cpct = (Number(snap.cpct) || 0) + add.cpct
  if (add.cdmg) snap.cdmg = (Number(snap.cdmg) || 0) + add.cdmg
  if (add.mastery) snap.mastery = (Number(snap.mastery) || 0) + add.mastery
  if (add.dmg) snap.dmg = (Number(snap.dmg) || 0) + add.dmg
  snap._frozen = { ...add, at: null }
  return snap
}

/**
 * 把快照转成 buff 数据：后续整段技能都用这些固定值，覆盖动态计算的增益。
 * 用于「锁面板技能持续期间，即使原增益过期也要继续生效」的场景。
 *
 * @param {string} title
 * @param {Object} snap captureSnapshot 的结果
 * @param {Object} [opts]
 * @param {boolean} [opts.includeAtk]  是否覆盖攻击力（默认 true）
 */
export function snapshotBuff (title, snap, opts = {}) {
  const data = {}
  const baseAtk = Number(snap.atkBase) || 0
  const totalAtk = Number(snap.atk) || 0
  if (opts.includeAtk !== false && totalAtk) {
    // 表达成 atkPlus（增量），避免与引擎的白值计算冲突
    data.atkPlus = Math.max(0, totalAtk - baseAtk)
  }
  if (snap.cpct != null) data.cpct = snap.cpct
  if (snap.cdmg != null) data.cdmg = snap.cdmg
  if (snap.mastery != null) data.mastery = snap.mastery
  if (snap.dmg != null) data.dmg = snap.dmg
  return { title, data, snapshot: true }
}

/* ============================ 增益库（角色机制） ============================ */

/**
 * 角色增益库：从 lunaris 提取 + 人工核对。
 * 结构：角色名 → [{ id, title, data, dur, expireMode, scope, snapshot, from }]
 *
 * 只收录「会影响队友或需要时序」的增益；纯自身静态加成由 miao 引擎的 calc.js 处理。
 */
export const CHAR_BUFFS = {
  班尼特: [
    {
      id: 'bennett-q-atk',
      title: '班尼特Q美妙旅程（[lv]级）：攻击力提升[atkPlus]',
      from: 'q',
      dur: 12,
      expireMode: 'persistent', // 领域持续，角色下场不消失
      scope: 'active',          // 只给场上角色
      snapshot: false,
      data: { atkPlus: null },  // 运行时按班尼特面板 × 加成比例填
    },
    {
      id: 'bennett-c1',
      title: '班尼特1命：攻击力加成额外提升20%（不含基础值）',
      from: 'c1',
      cons: 1,
      dur: 12,
      expireMode: 'persistent',
      scope: 'active',
      data: { atkPlusPct: 20 }, // 与 Q 的加成比例相加
    },
    {
      id: 'bennett-c6-pyro',
      title: '班尼特6命：获得[dmg]%火元素伤害加成',
      from: 'c6',
      cons: 6,
      dur: 12,
      expireMode: 'persistent',
      scope: 'active',
      needElem: '火',
      data: { dmg: 15 },
    },
  ],
  九条裟罗: [
    {
      id: 'sara-e-atk',
      title: '九条裟罗E天狗咒雷（[lv]级）：攻击力提升[atkPlus]',
      from: 'e',
      dur: 6,
      expireMode: 'expire',
      scope: 'active',
      data: { atkPlus: null },
    },
  ],
  阿罗夏: [
    {
      id: 'alyosha-hunter',
      title: '阿罗夏猎者之准（[lv]级）：攻击力提升[atkPct]%',
      from: 'e',
      dur: null,
      expireMode: 'onLeave', // 场上限定，退场失效
      scope: 'active',
      data: { atkPct: null },
    },
  ],
  尼可: [
    {
      id: 'nicole-e-atk',
      title: '尼可E虚己之赐：攻击力提升[atkPlus]',
      from: 'e',
      dur: 20,
      expireMode: 'expire',
      scope: 'team',
      data: { atkPlus: null },
    },
    {
      id: 'nicole-a1-extra',
      title: '尼可天赋圣祝之引：额外攻击力提升[atkPlus]',
      from: 'p1',
      dur: null,
      expireMode: 'onLeave', // 别人下场还原为虚己之赐
      scope: 'active',
      data: { atkPlus: 300 },
    },
  ],
  砂糖: [
    {
      id: 'sucrose-em',
      title: '砂糖触媒置换（[lv]级）：元素精通提升[mastery]点',
      from: 'e',
      dur: 8,
      expireMode: 'expire',
      scope: 'team',
      data: { mastery: null },
    },
  ],
  钟离: [
    {
      id: 'zhongli-shred',
      title: '钟离玉璋护盾：敌人全元素抗性降低[kx]%',
      from: 'e',
      dur: 20,
      expireMode: 'persistent',
      scope: 'team',
      data: { kx: 20 },
    },
  ],
}

/**
 * 锁面板技能表：这些技能在释放瞬间冻结「施放者面板 + 当时生效的所有增益」，
 * 整段技能持续期间都用这份快照 —— 即使施放者下场、增益过期也继续生效。
 *
 * 值 = 技能持续秒数（快照维持到技能结束）。
 * 数据来源：lunaris 倍率表的「持续时间」行。
 */
export const SNAPSHOT_SKILLS = {
  香菱: { q: 10 },      // 旋火轮（C4 后 14s）
  行秋: { q: 15 },      // 剑雨（雨帘剑协同）
  北斗: { q: 15 },      // 斫雷
  甘雨: { q: 15 },      // 降众天华冰棱
  菲谢尔: { e: 10 },    // 奥兹
  罗莎莉亚: { q: 12 },
  凯亚: { q: 8 },
  重云: { q: 12 },
  莫娜: { e: 5 },       // 虚影持续
  安柏: { q: 10 },
  阿贝多: { e: 30 },    // 阳华
  迪希雅: { e: 12 },
  千织: { e: 17 },
  爱可菲: { q: 20 },
}

/**
 * 脱手但**不锁面板**的技能：伤害按技能持续期间的实时面板结算，不能当锁面板处理。
 * 仅作语义登记，不参与快照冻结逻辑（也不要在 SNAPSHOT_SKILLS 里重复登记）。
 */
export const OFFFIELD_SKILLS = {
  纳西妲: { e: 25 },    // 灭净三业蕴种印：脱手，但面板实时结算
  钟离: { e: 20 },      // 岩脊：脱手，但面板实时结算
}

/** 是否锁面板技能；返回持续秒数或 null */
export function snapshotDuration (charName, action) {
  const a = String(action || '').toLowerCase()
  const ent = SNAPSHOT_SKILLS[charName]
  if (!ent) return null
  const v = ent[a]
  return typeof v === 'number' ? v : null
}

export function isSnapshotSkill (charName, action) {
  return snapshotDuration(charName, action) != null || (SNAPSHOT_SKILLS[charName]?.[String(action || '').toLowerCase()] != null)
}

/* ============================ 时序增益解析 ============================ */

/**
 * 奥黛塔 A1 华彩（gcsim odette/asc.go、skill.go、burst.go、cons.go）。
 * 角色伤害可能按人、而非按时间遍历：预先记录每次召唤的转移帧，不在查询时累加。
 */
function buildHuacai (timeline, member, recasts) {
  if (!member || Number(member.av?.promote ?? member.promote ?? 1) < 1) return null
  const cons = Number(member.cons ?? member.av?.cons ?? 0)
  const max = cons >= 1 ? 6 : 4
  const step = cons >= 1 ? 2 : 1
  const lifetime = 1262 // 独舞倒影从召唤起算，60 帧/秒
  const turns = timeline.filter(s => Number.isFinite(s.at) && !s.off && s.action !== '倒影')
    .map(s => ({ char: s.char, action: s.action, frame: Math.round(s.at * 60) }))
  const dances = []
  let skillReady = 0
  let burstReady = 0
  let specialReady = 0
  let recastUntil = 0
  let dance
  for (const { char, action, frame } of turns) {
    if (char !== '奥黛塔') continue
    const active = dance && frame >= dance.start && frame < dance.end
    let start
    if (/^(Q|爆发|burst)$/i.test(action)) {
      if (frame < burstReady) continue
      burstReady = frame + 900
      start = frame + 1
      recastUntil = start + 360
      if (active) {
        dance.end = start + lifetime // Q 续时不重置层数，也不改变转移节拍
        continue
      }
    } else if (/^(E|战技|skill|EE|破晓终奏)$/i.test(action)) {
      // E、Q 后窗口内的 E 是破晓终奏，而不是重新召唤。
      if (active && frame < recastUntil) {
        if (frame >= specialReady) {
          recasts.add(frame)
          specialReady = frame + 900
          recastUntil = 0
        }
        continue
      }
      if (/^(EE|破晓终奏)$/i.test(action) || frame < skillReady) continue
      skillReady = frame + 914
      recastUntil = frame + 394
      start = frame + 23
    } else continue
    if (active) dance.end = Math.min(dance.end, start)
    dance = { start, end: start + lifetime, ticks: [] }
    dances.push(dance)
  }

  // 从召唤帧开始，59、59、59、60 帧循环。前台只跳过本次转移。
  let cursor = 0
  for (const d of dances) {
    for (let n = 0; d.ticks.length * step < max; n++) {
      const tick = d.start + Math.floor(n * 59.25)
      if (tick >= d.end) break
      while (cursor + 1 < turns.length && turns[cursor + 1].frame <= tick) cursor++
      if (turns[cursor].char !== '奥黛塔') d.ticks.push(tick)
    }
  }
  return (t, who) => {
    const frame = Math.round(t * 60)
    const d = dances.find(d => d.start <= frame && frame < d.end)
    if (!d || !who) return null
    const moved = d.ticks.filter(f => f <= frame).length * step
    const self = who === '奥黛塔'
    const stacks = self ? (cons >= 6 ? max : max - moved) : moved
    if (!stacks) return null
    const data = { stellarConduct: stacks * 15, stellarSwirl: stacks * 15 }
    if (cons >= 2) data.atkPct = stacks * 7
    if (cons >= 6) data.elevated = self ? 45 : 25
    return { title: `奥黛塔华彩（${stacks}层）`, data, _from: '奥黛塔', _huacai: true }
  }
}

/**
 * 由手法时间线构造增益调度器。
 *
 * 对每个 seg（角色, 动作, 时间戳），查 CHAR_BUFFS 挂载该动作产生的增益，
 * 并在「下一位其他角色开始动作」时记录退场（用于 onLeave 类失效），轴尾补一次全员退场。
 *
 * @param {Array} timeline  [{ char, action, at, dur }]
 * @param {Object} memberByName  角色名 → 成员对象（含面板、天赋、命座）
 * @returns {BuffScheduler}
 */
export function buildScheduler (timeline, memberByName = {}) {
  // 按能量缩放的增益需要「受益角色」的能量上限：at() 时按 who 现查，而不是用施放者的
  const sched = new BuffScheduler({ energyMaxOf: (name) => memberByName[name]?.energyMax })

  // 确保每位成员的「天赋数值表」已收集（增益 ref 按技能实际等级解析，不手填常量）
  for (const m of Object.values(memberByName)) {
    if (m && !m._talentVals) {
      try { m._talentVals = collectTalentVals(m) } catch (_) {}
    }
  }

  let activePtr = 0   // 时间线按 at 升序，用一个游标求「当前场上角色」，避免每段 reverse() 一份数组
  for (let i = 0; i < timeline.length; i++) {
    const seg = timeline[i]
    const member = memberByName[seg.char]
    const cons = member?.cons ?? 0
    const actionKey = actionKey_(seg.action)
    // 当前场上角色：时间线上 at <= seg.at 的最后一段（施放动作时通常就是施放者本人）
    while (activePtr + 1 < timeline.length && (timeline[activePtr + 1].at ?? 0) <= (seg.at ?? 0)) activePtr++
    const activeChar = timeline[activePtr]?.char || seg.char
    // 换人即退场：上一段（可能是同角色连续多段）的离场时刻 = 本段动作开始
    if (i > 0 && timeline[i - 1].char !== seg.char) sched.markLeave(timeline[i - 1].char, seg.at)

    // 锁面板技能：冻结「施放瞬间对该角色生效的所有增益」
    const snapDur = snapshotDuration(seg.char, actionKey)
    let frozen = null
    if (snapDur) {
      // 冻结该角色此刻能吃到的一切（含别人的加攻）；保留原始来源便于归因
      frozen = sched.at(seg.at, seg.char, activeChar, { withSnapshotBuffs: false })
        .filter(b => b._from !== seg.char)  // 自己的增益由引擎算，不重复
        .map(b => ({ title: b.title, data: { ...(b.data || {}) }, _origFrom: b._from }))
    }

    // 增益来源：机制库（人工核对优先）→ 回退到 CHAR_BUFFS 硬编码
    const fromMech = buffsOfSkill(seg.char, actionKey, member)
    const fromCode = (CHAR_BUFFS[seg.char] || []).filter(d => d.from === actionKey && (d.cons == null || cons >= d.cons))
    const pend = []
    for (const b of fromMech) {
      // 按能量缩放的增益：这里只解析「每点能量」的基础值，
      // 受益角色各自的 energyMax 留到 at() 现算（见 BuffScheduler.scale）
      const scaled = b.scale?.by === 'energyMax'
      const data = resolveBuffValue(b, member, scaled ? {} : { targetEnergyMax: member?.energyMax })
      if (!data || !Object.keys(data).length) continue
      const scale = scaled
        ? { by: 'energyMax', keys: b.keys?.length ? b.keys : Object.keys(data), fallback: member?.energyMax ?? null }
        : null
      pend.push({ title: b.title, data, scope: b.scope, expireMode: b.expireMode, dur: b.dur, id: b.id, scale })
    }
    // 兜底：机制库没有该技能时用硬编码表
    if (!pend.length) {
      for (const d of fromCode) {
        const data = resolveBuffData(d, member)
        if (!data) continue
        pend.push({ title: d.title, data, scope: d.scope, expireMode: d.expireMode, dur: d.dur, id: d.id })
      }
    }

    for (const p of pend) {
      sched.cast({
        caster: seg.char,
        action: seg.action,
        at: seg.at,
        dur: p.dur,
        expireMode: p.expireMode,
        scope: p.scope,
        target: p.scope === 'active' ? activeChar : null,
        buffs: [{ title: p.title, data: p.data }],
        scale: p.scale,
        note: p.id,
      })
    }

    // 锁面板技能本身：登记一个「快照载体」条目，整段技能持续期间附带冻结的增益
    if (snapDur && frozen && frozen.length) {
      sched.cast({
        caster: seg.char,
        action: seg.action,
        at: seg.at,
        dur: snapDur,
        expireMode: 'persistent',   // 人下场不消失，持续到技能结束
        scope: 'self',              // 只对施放者自己的这段技能生效
        target: seg.char,
        buffs: [],
        snapshot: true,
        snapshotBuffs: frozen,
        snapshotOf: snapshotAttr(member?.attr || {}),
        note: `${seg.char}-${actionKey}-snapshot`,
      })
    }
  }

  // 轴尾：循环结束视为全员退场，保证 onLeave / 场限增益在轴内能正常过期而不是永不过期
  const last = timeline.at(-1)
  const axisEnd = (Number(last?.at) || 0) + (Number(last?.dur) || 0)
  if (axisEnd > 0) {
    for (const name of new Set(timeline.map(s => s.char))) sched.markLeave(name, axisEnd)
  }
  // 快照生成完再挂载，避免锁面板技能把华彩同时算作冻结增益和实时增益。
  sched.odetteRecasts = new Set()
  sched.huacaiAt = buildHuacai(timeline, memberByName.奥黛塔, sched.odetteRecasts)
  return sched
}

/** 动作名 → 技能键 */
function actionKey_ (action) {
  const ACT = { E: 'e', Q: 'q', 重击: 'a2', 普攻: 'a', 下落: 'a3' }
  return ACT[action] || String(action || '').toLowerCase()
}

/**
 * 已由调度器接管的增益模式。
 * 自动拼轴时，注册表里匹配这些模式的增益要剔除（改由调度器按时序注入），避免双重计数。
 * 必须与 CHAR_BUFFS 一一对应：CHAR_BUFFS 里定义了谁，这里就接管谁。
 */
export const SCHEDULED_PATTERNS = [
  /班尼特Q/,               // → bennett-q-atk
  /班尼特1命/,             // → bennett-c1
  /班尼特6命/,             // → bennett-c6-pyro
  /九条裟罗E/,             // → sara-e-atk
  /阿罗夏E猎者之准/,        // → alyosha-hunter
  /尼可E虚己之赐/,          // → nicole-e-atk
  /尼可天赋圣祝之引/,        // → nicole-a1-extra
  /砂糖（触媒置换/,         // → sucrose-em
  // 钟离玉璋护盾：机制库（mechanics.js 钟离 e）已按时序注入 20% 减抗，
  // 静态注册表（index.js 钟离 条目）必须过滤掉，否则轴模式 20+20 双计
  /钟离玉璋护盾/,
]

export function isScheduledBuff (buff) {
  const t = String(buff?.title || '')
  return SCHEDULED_PATTERNS.some(re => re.test(t))
}

/**
 * 解析增益数值：把 value 占位按施放者面板现算。
 *
 * 支持的单位（unit）：
 *   flat          固定数值（如 +300 攻击、20% 减抗）
 *   pctOfBaseAtk  施放者白值 × value%
 *   talentRow     取施放者天赋表某行（valueKey），按当前等级
 *   talentCap     min(施放者攻击力 × value%, cap)
 *   formula       自定义公式（如 '50 + mastery * 0.2'）
 */
export function resolveBuffData (def, member) {
  const attr = member?.attr || {}
  const baseAtk = attr.atkBase || 0
  const totalAtk = attr.atk || 0
  const mastery = attr.mastery || 0
  const out = {}

  // 机制库格式（unit 驱动）
  if (def.unit) {
    let v = def.value ?? 0
    switch (def.unit) {
      case 'pctOfBaseAtk': v = baseAtk * (def.value || 0) / 100; break
      case 'talentCap': v = Math.min(totalAtk * (def.value || 0) / 100, def.cap ?? Infinity); break
      case 'talentRow': {
        // 取天赋表当前等级的值；有 pctOfBaseAtk 语义时乘白值
        const rowVal = member?._buffVals?.[def.valueKey] ?? def.value ?? 0
        const asPct = /比例/.test(def.valueKey || '') || def.asPctOfBaseAtk
        v = asPct ? baseAtk * rowVal / 100 : rowVal
        // 命座加成（如班尼特 C1 比例 +20%）
        if (def.consBonus && (member?.cons ?? 0) >= def.consBonus.cons) {
          v += def.consBonus.asPctOfBaseAtk ? baseAtk * def.consBonus.add / 100 : def.consBonus.add
        }
        break
      }
      case 'formula':
        try { v = Function('mastery', 'atk', 'baseAtk', `return ${def.formula}`)(mastery, totalAtk, baseAtk) } catch (_) { v = 0 }
        break
      case 'flat':
      default: v = def.value ?? 0
    }
    for (const k of def.keys || []) out[k] = v
    return out
  }

  // 旧格式（data 里的 null 占位）
  for (const [k, v] of Object.entries(def.data || {})) {
    if (v != null) { out[k] = v; continue }
    if (k === 'atkPlus') out.atkPlus = member?._buffRatio != null ? baseAtk * member._buffRatio / 100 : 0
    else if (k === 'atkPct') out.atkPct = member?._buffAtkPct ?? 0
    else if (k === 'mastery') out.mastery = member?._buffMastery ?? 0
    else out[k] = 0
  }
  return out
}

export default { BuffScheduler, CHAR_BUFFS, SNAPSHOT_SKILLS, OFFFIELD_SKILLS, isSnapshotSkill, snapshotAttr, snapshotBuff, SCHEDULED_PATTERNS, isScheduledBuff, buildScheduler, resolveBuffData }
