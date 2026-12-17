/**
 * KQM Sim Database 实时检索（db.kqm.gg）
 *
 * ── 为什么要有这一层 ──────────────────────────────────────
 * 最高伤害手法的最佳来源不是「让 AI 编」，而是直接套用社区已经调好的轴：
 * KQM Sim Database 收录了全球玩家提交的 gcsim 配置，每条都有 100 迭代的
 * 实测统计（total_damage.mean / sim_duration.mean）。按队伍角色精确匹配后
 * 拿到的是「能跑、有数字背书」的手法，优先级远高于任何生成式方案。
 *
 * 本地 data/ref-rotations.json 只手工录了 20 条，实时 API 覆盖面大得多。
 *
 * ── API 口径（实测 2026-12-16）────────────────────────────
 *   列表  GET https://db.kqm.gg/api/db?q=<urlencoded JSON>
 *         query 是 mongo 风格过滤；实测支持的写法：
 *           {"summary.char_names":{"$in":["sandrone"]}}  ✓
 *           {"summary.char_names":"sandrone"}            ✓（单角色字符串）
 *         不支持：$all、数组字面量相等、$eq:[..]、sort 字段
 *         返回 {"data":[entry,...]}
 *   单条  GET https://db.kqm.gg/api/db/id/<id>  → entry（约 5KB，含完整 config）
 *
 * 列表返回的条目**含 config 全文**（几 KB/条），limit 控制在 50 以内。
 * 精确匹配同一队 4 个角色：按任一角色 $in 拉列表 → 客户端按
 * char_names 排序后严格相等筛选（summary.char_names 是升序英文小写数组）。
 */

const API = 'https://db.kqm.gg/api/db'

/** 请求超时（毫秒）。直连偶发超时，失败由调用方决定是否回退本地库 */
const TIMEOUT_MS = 25_000

/**
 * 按 gcsim 角色 ID 列表搜 KQM 库。
 *
 * @param {string[]} gcsimIds  小写英文角色 ID（['sandrone','odette',...]）
 * @param {Object} [opts]
 * @param {number} [opts.limit]     单角色查询的拉取上限（默认 50）
 * @param {boolean} [opts.exact]    true=严格匹配整队（默认）；false=只要求包含全部查询角色
 * @returns {Promise<Array<{id, config, description, charNames, total, dps, duration}>>}
 */
export async function searchKqmRotations (gcsimIds, { limit = 50, exact = true } = {}) {
  const ids = (gcsimIds || []).map(s => String(s || '').toLowerCase().trim()).filter(Boolean)
  if (!ids.length) return []

  const q = JSON.stringify({ query: { 'summary.char_names': { $in: [ids[0]] } }, limit: Math.min(200, Math.max(1, limit)) })
  const res = await fetch(`${API}?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`KQM API HTTP ${res.status}`)
  const body = await res.json()
  const list = body?.data
  if (!Array.isArray(list)) throw new Error('KQM API 返回异常（无 data 数组）')

  const want = ids.slice().sort().join('|')
  const out = []
  for (const it of list) {
    const names = (it.summary?.char_names || []).map(s => String(s).toLowerCase())
    // exact：集合完全一致；非 exact：查询角色全部在场
    const matched = exact
      ? names.slice().sort().join('|') === want
      : ids.every(id => names.includes(id))
    if (!matched) continue
    const st = it.summary || {}
    const total = Number(st.total_damage?.mean) || 0
    const duration = Number(st.sim_duration?.mean) || 0
    out.push({
      id: it._id,
      config: String(it.config || ''),
      description: String(it.description || ''),
      charNames: names,
      total,
      dps: duration > 0 ? total / duration : (Number(st.mean_dps_per_target) || 0),
      duration,
    })
  }
  // 总伤高的排前面（调用方按需再按 DPS 口径比）
  out.sort((a, b) => b.total - a.total)
  return out
}

/**
 * 搜「队里至少含这些角色」的手法，不要求四人都一样（如换队友的变体）。
 * 返回带 matched 数（命中的查询角色数），供调用方挑选最接近的。
 */
export async function searchKqmSimilar (gcsimIds, { limit = 50 } = {}) {
  const ids = (gcsimIds || []).map(s => String(s || '').toLowerCase().trim()).filter(Boolean)
  if (!ids.length) return []
  const set = new Set(ids)

  const q = JSON.stringify({ query: { 'summary.char_names': { $in: [ids[0]] } }, limit: Math.min(200, Math.max(1, limit)) })
  const res = await fetch(`${API}?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`KQM API HTTP ${res.status}`)
  const body = await res.json()
  const list = body?.data
  if (!Array.isArray(list)) throw new Error('KQM API 返回异常（无 data 数组）')

  const out = []
  for (const it of list) {
    const names = (it.summary?.char_names || []).map(s => String(s).toLowerCase())
    const matched = ids.filter(id => names.includes(id)).length
    if (matched < Math.min(2, ids.length)) continue   // 至少命中 2 人才算相关
    const st = it.summary || {}
    const total = Number(st.total_damage?.mean) || 0
    const duration = Number(st.sim_duration?.mean) || 0
    out.push({
      id: it._id,
      config: String(it.config || ''),
      description: String(it.description || ''),
      charNames: names,
      matched,
      total,
      dps: duration > 0 ? total / duration : (Number(st.mean_dps_per_target) || 0),
      duration,
    })
  }
  out.sort((a, b) => (b.matched - a.matched) || (b.total - a.total))
  return out
}

/** 取单条完整 config（列表接口本身带 config，通常不需要再调这个） */
export async function fetchKqmById (id) {
  const res = await fetch(`${API}/id/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`KQM API HTTP ${res.status}`)
  const it = await res.json()
  const st = it.summary || {}
  const total = Number(st.total_damage?.mean) || 0
  const duration = Number(st.sim_duration?.mean) || 0
  return {
    id: it._id,
    config: String(it.config || ''),
    description: String(it.description || ''),
    charNames: (st.char_names || []).map(s => String(s).toLowerCase()),
    total,
    dps: duration > 0 ? total / duration : (Number(st.mean_dps_per_target) || 0),
    duration,
  }
}

export default { searchKqmRotations, searchKqmSimilar, fetchKqmById }
