/**
 * Tavily 搜索封装
 *
 * 为什么用它：搜索结果直接带清洗后的正文（content 字段，通常 2000+ 字符），
 * 不用自己 fetch + Readability 洗 HTML，也不会被 NGA / 米游社的反爬拦。
 *
 * 多 key 轮询：Tavily 免费额度按 key 算，用满就换下一个。
 * 拿到 429 / 432（配额用尽）就标记该 key 冷却，自动换 key 重试。
 */
import fs from 'node:fs'
import path from 'node:path'

const API_URL = 'https://api.tavily.com/search'
const USAGE_URL = 'https://api.tavily.com/usage'
/** 单次请求超时：Tavily 卡住时不能无期限挂起整个手法生成流程 */
const TIMEOUT_MS = 15000

/** key 状态缓存：key → { exhaustedAt, lastError } */
const keyState = new Map()
/** 配额用尽后的冷却时间（默认 10 分钟；免费额度按天重置，这里保守轮转） */
const COOLDOWN_MS = 10 * 60 * 1000

let _idx = 0

/**
 * @param {Object} cfg
 * @param {string[]} cfg.keys       Tavily API keys
 * @param {string} [cfg.depth]      basic | advanced（advanced 更准但更贵）
 * @param {string} [cfg.topic]      general | news
 * @param {number} [cfg.maxResults] 返回条数（默认 6）
 * @param {boolean} [cfg.includeRaw] 是否返回完整正文
 */
export function createSearch (cfg = {}) {
  const keys = (cfg.keys || []).filter(Boolean)
  const depth = cfg.depth || 'advanced'
  const topic = cfg.topic || 'general'
  const maxResults = Math.max(1, Math.min(20, cfg.maxResults || 6))

  /** 选一个可用 key（跳过冷却中的） */
  const pickKey = () => {
    if (!keys.length) return null
    const now = Date.now()
    for (let i = 0; i < keys.length; i++) {
      const k = keys[(_idx + i) % keys.length]
      const st = keyState.get(k)
      if (!st?.exhaustedAt || now - st.exhaustedAt > COOLDOWN_MS) {
        _idx = (_idx + i + 1) % keys.length
        return k
      }
    }
    // 全在冷却：挑最早用尽的那个试
    let best = keys[0]
    let bestAt = Infinity
    for (const k of keys) {
      const at = keyState.get(k)?.exhaustedAt || 0
      if (at < bestAt) { bestAt = at; best = k }
    }
    return best
  }

  /**
   * 执行搜索。
   * @param {string} query
   * @param {Object} [opts]
   * @param {number} [opts.maxResults]
   * @param {boolean} [opts.includeRaw] 返回 content 全文（默认 true）
   * @returns {Promise<{ok:boolean, results?:Array, error?:string, key?:string}>}
   */
  async function search (query, opts = {}) {
    if (!keys.length) return { ok: false, error: '未配置 Tavily API key' }
    const q = String(query || '').trim()
    if (!q) return { ok: false, error: '搜索词为空' }
    const n = Math.max(1, Math.min(20, opts.maxResults || maxResults))

    // 最多尝试 keys.length 次（每次失败换 key）
    let lastErr = ''
    for (let attempt = 0; attempt < Math.max(1, keys.length); attempt++) {
      const key = pickKey()
      if (!key) break
      try {
        const res = await fetch(API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: key,
            query: q,
            search_depth: depth,
            topic,
            max_results: n,
            include_answer: false,
            include_raw_content: false,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        if (res.status === 429 || res.status === 432) {
          keyState.set(key, { exhaustedAt: Date.now(), lastError: `HTTP ${res.status}` })
          lastErr = `配额用尽（HTTP ${res.status}）`
          continue
        }
        if (!res.ok) {
          lastErr = `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`
          continue
        }
        const j = await res.json()
        return {
          ok: true,
          key: `${key.slice(0, 12)}…`,
          results: (j.results || []).map(r => ({
            title: r.title || '',
            url: r.url || '',
            score: r.score || 0,
            content: opts.includeRaw === false ? (r.content || '').slice(0, 300) : (r.content || ''),
          })),
        }
      } catch (err) {
        lastErr = err.message
      }
    }
    return { ok: false, error: lastErr || '所有 key 均不可用' }
  }

  /** 查各 key 剩余额度（Tavily 有 usage 端点） */
  async function usage () {
    const out = []
    for (const key of keys) {
      try {
        const res = await fetch(`${USAGE_URL}?api_key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
        if (!res.ok) { out.push({ key: `${key.slice(0, 12)}…`, error: `HTTP ${res.status}` }); continue }
        const j = await res.json()
        out.push({ key: `${key.slice(0, 12)}…`, usage: j.usage, limit: j.limit, remaining: j.remaining })
      } catch (err) {
        out.push({ key: `${key.slice(0, 12)}…`, error: err.message })
      }
    }
    return out
  }

  return { search, usage, keys: keys.length }
}

/**
 * 渲染搜索结果成给 LLM 读的文本块。
 *
 * 每条按「标题 + URL + 正文」拼，正文按预算截断 —— 太长的文档会挤爆上下文，
 * 而 gcsim 脚本通常出现在文档前 1/3。
 */
export function formatResults (results, { perResult = 3000, total = 18000 } = {}) {
  let used = 0
  const blocks = []
  for (const [i, r] of (results || []).entries()) {
    const body = String(r.content || '').slice(0, perResult)
    if (used + body.length > total) break
    used += body.length
    blocks.push(`[${i + 1}] ${r.title}\nURL: ${r.url}\n${body}`)
  }
  return blocks.join('\n\n---\n\n')
}

export default { createSearch, formatResults }
