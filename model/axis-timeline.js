/**
 * 整轴编排器 — 把「面板 + 手法 + 增益 + 时序模拟」组装成一次完整计算
 *
 * ── 与 gcsim 路径的关系 ───────────────────────────────────
 * 本模块只用于用户显式请求的 #队伍时序，按事件解释每击的反应和伤害。
 * #队伍伤害 的逐帧计算始终由 gcsim 执行，不会降级到本模块。
 *
 * ── 输入（三样）──────────────────────────────────────────
 *   1. 角色列表 + 面板（走 dmg-independent 的 loadPanel）
 *   2. 手法（rotation）：每个动作的 owner/时间/时长/逐击
 *   3. 增益（buffs）：可直接给，也可从武器/套装/共鸣自动收集
 *
 * ── 输出 ─────────────────────────────────────────────────
 *   { total, dps, byOwner, byReaction, hits[], timeline[], energy{}, warnings[] }
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { simulate } from './timeline.js'
import { particleBase, checkRecharge } from './energy-calc.js'
import { resolveMoveData } from './rotation.js'
import { ELEM_ZH } from './element.js'
import { getChar } from './calc72.js'
import { listSkills, collectBuffs, applyAll, scopedBonus } from './dmg-independent.js'
import { toGcsimChar } from './config.js'
import { effectiveTalentLevel } from './talent-levels.js'

const _dirname = path.dirname(fileURLToPath(import.meta.url))

/* ============================== 动作时长表 ============================== */

/**
 * 各动作的兜底时长（秒）与命中时刻。
 * **实际优先读 data/gcsim-frames.json 的真实帧数据**（见 timingOf），
 * 这里只在帧数据缺失时兜底（如新角色还没进 gcsim）。
 */
export const DEFAULT_TIMING = {
  普攻: { duration: 0.45, hitAt: 0.30 },
  重击: { duration: 1.0, hitAt: 0.55 },
  下落: { duration: 1.2, hitAt: 0.85 },
  E: { duration: 0.9, hitAt: 0.45 },
  Q: { duration: 1.6, hitAt: 1.0 },
}

/** 动作关键字 → gcsim-frames.json 的 actions 键 */
const ACT_TO_FRAME_KEY = { E: 'skill', Q: 'burst', 重击: 'charge', 普攻: 'attack', 下落: 'plunge' }

/** 帧数据（懒加载 + 缓存） */
let _framesCache = null
function framesData () {
  if (_framesCache !== null) return _framesCache
  try {
    _framesCache = JSON.parse(fs.readFileSync(path.join(_dirname, '../data/gcsim-frames.json'), 'utf8'))
  } catch {
    _framesCache = {}
  }
  return _framesCache
}

/**
 * 取某角色某动作的真实时长与命中时刻（秒）。
 *
 * 数据来源：data/gcsim-frames.json（由 gcsim 源码 v2.50.0 解析而来，
 * 覆盖 114 角色含全部新角色；命中帧与 KQM 基准一致率 94.4%）。
 *
 * 口径：60 帧 = 1 秒。duration 用 animation（动画总长），
 * hitAt 用 hitmark（出伤帧），缺失时退 cancelFastest（最早可取消）或兜底值。
 *
 * @param {string} charName 中文名
 * @param {string} act      动作关键字（E/Q/重击/普攻/下落）
 * @returns {{duration:number, hitAt:number, source:'frames'|'fallback'}}
 */
export function timingOf (charName, act) {
  const fb = DEFAULT_TIMING[act] || DEFAULT_TIMING.普攻
  const key = ACT_TO_FRAME_KEY[act]
  if (!key) return { ...fb, source: 'fallback' }
  const entry = framesData()?.[charName]?.actions?.[key]
  if (!entry) return { ...fb, source: 'fallback' }

  const animF = entry.animation
  const hitF = entry.hitmark ?? entry.cancelFastest
  const dur = animF > 0 ? animF / 60 : fb.duration
  // 延迟伤害可在动作结束后才命中（例如茜特菈莉 Q）；只有缺少真实帧数据时才估时。
  const hitAt = entry.hitmark > 0 ? entry.hitmark / 60
    : hitF > 0 && hitF / 60 <= dur ? hitF / 60 : Math.min(fb.hitAt, dur * 0.6)
  return { duration: +dur.toFixed(3), hitAt: +hitAt.toFixed(3), source: 'frames' }
}

/** 指令和字符串手法共用：按实际招式查附着量，按冷却标签及组别共享 ICD。 */
export function actionHit (member, act, tm = timingOf(member.name, act)) {
  const value = member.multOf?.(act) ?? 0
  const d = typeof value === 'number' ? { mult: value } : value
  const move = resolveMoveData(member.name, ({ E: 'Skill', Q: 'Burst' })[act] || act)
  const group = move?.group || move?.icdRaw
  const tag = move?.icdTag || move?.tag || act
  const weaponHit = act === '普攻' || act === '重击'
  return {
    at: tm.hitAt, label: act,
    mult: d.mult ?? 0, scaling: d.scaling || 'atk', terms: d.terms,
    elem: ELEM_ZH[move?.elem] || member.element,
    u: move?.U ?? 0,
    icdGroup: group ? tag + '|' + group : null,
    icdRule: group ? { reset: move.reset, seq: move.seq } : null,
    blunt: !!move?.blunt || act === '下落' || (weaponHit && member.weaponType === 'claymore'),
    ...d,
  }
}

/** 这里只展开倍率表明确标出的同招多段，不把另一形态、协同攻击或命座追加伤害算进来。 */
function segmentsFor (skills, act) {
  const [slot, match] = {
    普攻: ['a', /^(?:普通攻击)?一段伤害|^普通攻击伤害/],
    重击: ['a', /^重击.*伤害|^满蓄力瞄准射击/],
    下落: ['a', /^低空坠地冲击伤害|^下落攻击伤害/],
    E: ['e', /伤害/], Q: ['q', /伤害/],
  }[act]
  const list = skills.filter(s => s.slot === slot && !s.reaction && match.test(s.name) && !/命|天赋|^开E|低血量/.test(s.name))
  const first = list[0]
  if (!first) return []
  const stem = first.name.replace(/[(（]1[)）]$/, '')
  const group = stem === first.name ? [first] : list.filter(s => s.name.replace(/[(（]\d+[)）]$/, '') === stem)
  return group.flatMap(({ name, mult, terms, scaling }) => {
    const count = Number(/[*×xX](\d+)$/.exec(name)?.[1]) || 1
    return Array.from({ length: count }, () => ({ mult, terms, scaling }))
  })
}

export function buildRotation (tokens, members) {
  const out = []
  let t = 0
  let infusionUntil = 0
  for (const token of tokens) {
    const member = token.owner ? members.find(m => m.name === token.owner) : members[out.length % members.length]
    if (!member) continue
    const owner = member.name
    const act = token.act.toUpperCase()
    const tm = timingOf(owner, act)
    const times = Math.min(1000, Math.max(1, Number(token.num) || 1))
    if (owner !== '胡桃') infusionUntil = 0
    for (let i = 0; i < times; i++) {
      if (member.infusion && act === 'E') infusionUntil = t + member.infusion.seconds
      const active = member.infusion && t + tm.hitAt < infusionUntil
      const base = actionHit(member, act, tm)
      const segments = member.segments?.[act] ?? [{}]
      const hits = segments.map(part => {
        const hit = { ...base, ...part }
        if (active) hit.atkFlat = member.infusion.atk
        if (member.physical?.includes(act) && !active) {
          hit.elem = '物理'
          hit.u = 0
          hit.dmgBonus = (hit.dmgBonus || 0) + member.physicalCorrection
        }
        return hit
      })
      out.push({ owner, at: +t.toFixed(3), name: act + (times > 1 ? i + 1 : ''), act,
        duration: tm.duration, isBurst: act === 'Q', hits })
      t += tm.duration
    }
  }
  return out
}

export function parseRotation (text, members = []) {
  const tokens = []
  for (const seg of String(text || '').split(/[,，+]/)) {
    const m = /^(\S+?)\s*(普攻|重击|下落|E|Q)(\d*)$/i.exec(seg.trim())
    if (m) tokens.push({ owner: m[1], act: m[2], num: m[3] })
  }
  return buildRotation(tokens, members)
}

/* ============================== 主入口 ============================== */

/**
 * 跑一次整轴时序模拟。
 *
 * @param {Object} p
 *   @param {Array}  p.members    [{name, attr, element, white, cons, multOf(act)}]
 *   @param {Array}  p.rotation   动作列表（parseRotation 的产出，或手写）
 *   @param {Array}  [p.buffs]    增益 [{owner, at, duration, key, value}]
 *   @param {number} [p.duration] 轴长（秒）；不给则按最后一个动作结束算
 *   @param {number} [p.enemyLv]
 *   @param {number} [p.enemyRes]
 *   @param {string} [p.critMode]
 *   @param {Object} [p.energy]   {burstCost: {角色名: 能量}, particles: {角色名: {same,diff,none}}, burstsPerLoop: {角色名: 次数}}
 * @returns {Promise<Object>}
 */
export async function runTimeline (p = {}) {
  const members = p.members || []
  const rotation = p.rotation || []
  const notes = new Set()
  for (const a of rotation) {
    if (p.duration > 0 && a.at >= p.duration) continue
    if (a.hits?.length > 1) notes.add('缺分段帧时按同一命中时间逐段判定附着。')
    if (a.hits?.length === 0 && !(a.owner === '胡桃' && a.act === 'E')) notes.add(a.owner + a.act + ' 未计施放直伤。')
    if (a.owner === '桑多涅' && a.act === '重击') notes.add('木偶重击按单次扫射；完整射线、星烁直伤与后台伤害请用 #队伍伤害。')
  }

  // 轴长：默认到最后一个动作结束
  let duration = p.duration
  if (!duration) {
    let last = 0
    let lastHit = 0
    for (const a of rotation) {
      last = Math.max(last, (a.at || 0) + (a.duration || 0))
      for (const h of a.hits || []) lastHit = Math.max(lastHit, (a.at || 0) + (h.at || 0))
    }
    // 时域为 [0, duration)，自动时长应包含延迟命中；用户指定轴长时不扩展。
    duration = Math.max(1, Math.ceil(last), (Math.round(lastHit * 1000) + 1) / 1000)
  }

  const r = await simulate({
    duration,
    chars: members,
    enemyLv: p.enemyLv ?? 103,
    enemyRes: p.enemyRes ?? 0.1,
    critMode: p.critMode || 'expect',
    assumeCryo: p.assumeCryo,
    buffs: p.buffs || [],
    rotation,
  })

  // ── 能量分析 ──
  const energy = {}
  if (p.energy?.burstCost) {
    for (const m of members) {
      const cost = p.energy.burstCost[m.name]
      const burstsPerLoop = p.energy.burstsPerLoop?.[m.name] ?? 1
      if (!cost || burstsPerLoop <= 0) continue
      const parts = p.energy.particles?.[m.name] || {}
      const pb = particleBase(parts, {
        receiverElem: elemKey(m.element),
        onField: p.energy.onField?.[m.name] ?? false,
        teamSize: members.length,
      })
      const cur = m.attr?.recharge ?? 100
      energy[m.name] = {
        burstCost: cost,
        particleBase: +pb.base.toFixed(2),
        currentRecharge: cur,
        burstsPerLoop,
        ...checkRecharge({ currentRecharge: cur, burstCost: cost, particleBase: pb.base, burstsPerLoop }),
      }
    }
  }

  // ── 汇总 ──
  const byOwnerDetail = {}
  for (const m of members) {
    const ownerHits = r.hits.filter(h => h.owner === m.name)
    byOwnerDetail[m.name] = {
      total: ownerHits.reduce((s, h) => s + h.avg, 0),
      count: ownerHits.length,
      share: r.total > 0 ? (r.byOwner[m.name] || 0) / r.total : 0,
    }
  }

  return {
    ...r,
    duration,
    byOwnerDetail,
    energy,
    warnings: [
      ...(r.errors?.length ? [`${r.errors.length} 个事件执行失败`] : []),
      ...notes, ...(p.warnings || []), ...members.flatMap(m => m.warnings || []),
    ],
    engine: 'timeline',
  }
}

function elemKey (zh) {
  const map = { 火: 'pyro', 水: 'hydro', 风: 'anemo', 雷: 'electro', 草: 'dendro', 冰: 'cryo', 岩: 'geo' }
  return map[zh] || zh
}

/* ============================== 从面板构造 members ============================== */

/**
 * 从 dmg-independent 的面板数据构造模拟所需成员。
 *
 * @param {Array} panels  loadPanel 的结果数组
 * @param {Object} opts   { talentLv, multMap: {角色名: {act: 倍率}} }
 */
export async function membersFromPanels (panels = [], opts = {}) {
  const out = []
  const team = panels.filter(p => p && !p.error)
  const teamElems = team.map(p => ELEM_ZH[p.av?.elem] || '')
  for (const p of team) {
    const level = key => opts.talentLv?.[key] ?? effectiveTalentLevel(p.av, toGcsimChar(p.name), key)
    const cons = p.av?.cons ?? 0
    const skills = await listSkills(p.name, { a: level('a'), e: level('e'), q: level('q') }, cons)
    const segments = {}
    const extraHits = {}
    const cond = {
      enemyNearby: true,
      skillActive: p.name === '胡桃',
      pyroRelated: ['pyro', 'hydro', 'cryo'].includes(p.av?.elem),
      ...(opts.cond || {}),
    }
    const { buffs, warnings } = await collectBuffs(p, { teamElems, talentLv: opts.talentLv, cond })
    const convert = buffs.find(b => b.key === 'atkFromHp' && b.source === 'passive')
    const dynamicCritConds = new Set(['enemyCryoOrFrozen', 'enemyFrozen', 'enemySuperconduct'])
    const enemyAuraDmg = buffs
      .filter(b => b.key === 'dmg' && b.cond === 'enemyElementalAura' && Array.isArray(b.enemyElements))
      .map(b => ({ elements: [...b.enemyElements], value: b.value || 0 }))
    const appliedBuffs = buffs.filter(b =>
      b !== convert &&
      !(b.key === 'cpct' && dynamicCritConds.has(b.cond)) &&
      !(b.key === 'dmg' && b.cond === 'enemyElementalAura')
    )
    const { attr, extra, warnings: applyWarnings } = applyAll(p, appliedBuffs, { cond, trustPanel: !!p.av })
    const applied = opts.attrOverride?.[p.name] || attr
    const infusion = convert && {
      seconds: parseFloat(getChar(p.name)?.talents.元素战技.持续时间?.[level('e')]) || 9,
      atk: Math.min(applied.hp * convert.value, convert.cap),
    }
    for (const act of ['普攻', '重击', '下落', 'E', 'Q']) {
      const override = opts.multMap?.[p.name]?.[act]
      const parts = override == null ? segmentsFor(skills, act) : [typeof override === 'number' ? { mult: override } : override]
      segments[act] = parts
      const scope = { 普攻: 'normal', 重击: 'charged', 下落: 'plunge', E: 'skill', Q: 'burst' }[act]
      extraHits[act] = {
        ...parts[0],
        dmgBonus: (act === 'Q' ? extra.burstBonus : 0) +
          (act === 'Q' || act === 'E' ? extra.skillBurstBonus : 0) +
          scopedBonus(extra, scope, 'dmg'),
        cpctBonus: scopedBonus(extra, scope, 'cpct'),
        cdmgBonus: scopedBonus(extra, scope, 'cdmg'),
        ignoreDef: extra.ignoreDef + (act === 'Q' ? extra.burstIgnoreDef : 0),
        ampBonus: extra.ampBonus, defReduction: extra.defReduction, resReduction: extra.resReduction,
      }
    }
    // 开 E 不引爆血梅香，行秋的剑雨需普攻触发。只有动作明确包含的段数才计伤。
    if (p.name === '胡桃' && !opts.multMap?.[p.name]?.E) segments.E = []
    if (['纳西妲', '行秋'].includes(p.name) && !opts.multMap?.[p.name]?.Q) segments.Q = []
    if (p.name === '奥黛塔' && !opts.multMap?.[p.name]?.Q) {
      const end = skills.find(s => s.slot === 'q' && s.name === '爆发斩击最终段伤害')
      if (end) segments.Q.push({ mult: end.mult, terms: end.terms, scaling: end.scaling })
    }
    const weaponType = p.weapon?.type
    const physical = weaponType === 'bow' ? ['普攻', '下落']
      : ['sword', 'polearm', 'claymore'].includes(weaponType) && p.name !== '桑多涅' ? ['普攻', '重击', '下落'] : []
    out.push({
      name: p.name, attr: applied, element: ELEM_ZH[p.av?.elem] || '',
      level: p.av?.level || 90, promote: p.av?.promote, weaponType, white: p.white, cons, infusion, segments, physical,
      warnings: [...(p.warnings || []), ...warnings, ...applyWarnings].map(w => '[' + p.name + '] ' + w),
      physicalCorrection: ((p.av?.attr?.phy || 0) - (applied.dmg || 0)) / 100,
      cryoCrit: buffs.filter(b => b.key === 'cpct' && b.cond === 'enemyCryoOrFrozen')
        .reduce((sum, b) => sum + (b.value || 0), 0),
      frozenCrit: buffs.filter(b => b.key === 'cpct' && b.cond === 'enemyFrozen')
        .reduce((sum, b) => sum + (b.value || 0), 0),
      conductCrit: buffs.filter(b => b.key === 'cpct' && b.cond === 'enemySuperconduct')
        .reduce((sum, b) => sum + (b.value || 0), 0),
      enemyAuraDmg,
      superconductBonus: extra.superconductBonus, directConductBonus: extra.directConductBonus,
      multOf: act => extraHits[act] ?? 0,
    })
  }
  return out
}

export default { runTimeline, parseRotation, actionHit, membersFromPanels, DEFAULT_TIMING }
