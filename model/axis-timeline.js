/**
 * 整轴编排器 — 把「面板 + 手法 + 增益 + 时序模拟」组装成一次完整计算
 *
 * ── 与 gcsim 路径的关系 ───────────────────────────────────
 * 本模块是**第三条路径**（前两条：gcsim exe/wasm、miao calc.js）：
 *   gcsim   —— 真状态机，最准，但角色支持受上游限制、且不可干预中间状态
 *   miao    —— 单次快照，不含时序
 *   本模块  —— 完全本地、可逐击审计、可注入任意增益，用于
 *              「解释为什么是这个数」与「补 gcsim 不支持的角色」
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
import { particleBase, requiredRecharge, checkRecharge } from './energy-calc.js'

const _dirname = path.dirname(fileURLToPath(import.meta.url))

const log = () => globalThis.logger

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
  let hitAt = hitF > 0 ? hitF / 60 : fb.hitAt
  // 命中帧不应晚于动画结束
  if (hitAt > dur) hitAt = Math.max(0.05, dur * 0.6)
  return { duration: +dur.toFixed(3), hitAt: +hitAt.toFixed(3), source: 'frames' }
}

/** 解析「手法字符串」→ 动作列表 */
export function parseRotation (text, members = [], opts = {}) {
  const ACT_RE = /^(普攻|重击|下落|E|Q)(\d*)$/i
  const out = []
  let t = 0
  for (const seg of String(text || '').split(/[,，+]/).map(s => s.trim()).filter(Boolean)) {
    // 支持 "胡桃 E" 或 "胡桃E"
    const m = /^(\S+?)\s*(普攻|重击|下落|E|Q)(\d*)$/i.exec(seg)
    if (!m) continue
    const [, owner, actRaw, timesStr] = m
    const act = actRaw.toUpperCase() === 'E' ? 'E' : actRaw.toUpperCase() === 'Q' ? 'Q' : actRaw
    const times = timesStr ? Math.max(1, parseInt(timesStr, 10)) : 1
    const member = members.find(x => x.name === owner)
    if (!member) continue
    // 真实帧数据优先（data/gcsim-frames.json），缺失才用兜底经验值
    const tm = timingOf(owner, act)

    for (let i = 0; i < times; i++) {
      out.push({
        owner,
        at: +t.toFixed(3),
        name: `${act}${times > 1 ? i + 1 : ''}`,
        duration: tm.duration,
        isBurst: act === 'Q',
        hits: [{
          at: tm.hitAt,
          label: `${act}`,
          mult: member.multOf?.(act) ?? 0,
          elem: member.element,
          u: act === 'Q' ? 2 : 1,
        }],
      })
      t += tm.duration
    }
  }
  return out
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
 *   @param {Object} [p.energy]   {burstCost: {角色名: 能量}, particles: {角色名: {same,diff,none}}}
 * @returns {Promise<Object>}
 */
export async function runTimeline (p = {}) {
  const members = p.members || []
  const rotation = p.rotation || []

  // 轴长：默认到最后一个动作结束
  let duration = p.duration
  if (!duration) {
    let last = 0
    for (const a of rotation) last = Math.max(last, (a.at || 0) + (a.duration || 0))
    duration = Math.max(1, Math.ceil(last))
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
      if (!cost) continue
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
        ...checkRecharge({ currentRecharge: cur, burstCost: cost, particleBase: pb.base }),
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
      ...(p.warnings || []),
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
  for (const p of panels) {
    if (!p || p.error) continue
    const applied = opts.attrOverride?.[p.name] || p.attr
    out.push({
      name: p.name,
      attr: applied,
      element: p.av ? ({ pyro: '火', hydro: '水', anemo: '风', electro: '雷', dendro: '草', cryo: '冰', geo: '岩' })[p.av.elem] || '' : '',
      white: p.white,
      cons: p.av?.cons || 0,
      multOf: (act) => opts.multMap?.[p.name]?.[act] ?? 0,
    })
  }
  return out
}

export default { runTimeline, parseRotation, membersFromPanels, DEFAULT_TIMING }
