/**
 * LLM 对话封装（OpenAI 兼容接口，默认 DeepSeek）
 *
 * 只做三件事：拼 messages、发请求、取 content。
 * 不引入 SDK —— 一个 fetch 就够，避免给插件加依赖。
 */

/**
 * @param {Object} cfg
 * @param {string} cfg.url     chat/completions 端点
 * @param {string} cfg.key     API key
 * @param {string} cfg.model   模型名
 * @param {number} [cfg.timeout] 超时毫秒（默认 60s）
 * @param {number} [cfg.maxTokens]
 */
export function createLlm (cfg = {}) {
  const url = cfg.url
  const key = cfg.key
  const model = cfg.model || 'deepseek-v4.1-flash'
  const timeout = Math.max(5000, cfg.timeout || 60000)
  const maxTokens = Math.max(64, cfg.maxTokens || 4000)

  /**
   * @param {Array<{role:string, content:string}>} messages
   * @param {Object} [opts]
   * @param {number} [opts.temperature]
   * @param {number} [opts.maxTokens]
   * @param {boolean} [opts.json] 要求返回 JSON（部分服务支持 response_format）
   * @returns {Promise<{ok:boolean, content?:string, usage?:Object, error?:string, ms:number}>}
   */
  async function chat (messages, opts = {}) {
    if (!url || !key) return { ok: false, error: '未配置 LLM 端点或 key', ms: 0 }
    const t0 = Date.now()
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeout)
    try {
      const body = {
        model,
        messages,
        temperature: opts.temperature ?? 0.2,
        max_tokens: Math.min(16000, opts.maxTokens || maxTokens),
      }
      if (opts.json) body.response_format = { type: 'json_object' }
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: ac.signal,
      })
      const ms = Date.now() - t0
      if (!res.ok) {
        return { ok: false, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, ms }
      }
      const j = await res.json()
      const content = j.choices?.[0]?.message?.content
      if (typeof content !== 'string') {
        return { ok: false, error: '返回格式异常（无 choices[0].message.content）', ms }
      }
      return { ok: true, content, usage: j.usage, ms }
    } catch (err) {
      const ms = Date.now() - t0
      const msg = err.name === 'AbortError' ? `超时（${timeout}ms）` : err.message
      return { ok: false, error: msg, ms }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 要求 LLM 返回 JSON 并解析。失败时尝试从代码块/裸文本里挖 JSON。
   */
  async function chatJson (messages, opts = {}) {
    const r = await chat(messages, { ...opts, json: true })
    if (!r.ok) return r
    const parsed = extractJson(r.content)
    if (!parsed) {
      return { ...r, ok: false, error: `JSON 解析失败：${String(r.content).slice(0, 200)}` }
    }
    return { ...r, data: parsed }
  }

  return { chat, chatJson, model }
}

/** 从可能带 ```json 围栏的文本里提取 JSON */
export function extractJson (text) {
  const s = String(text || '').trim()
  if (!s) return null
  // 先直接试
  try { return JSON.parse(s) } catch (_) {}
  // 代码块
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(s)
  if (fence) {
    try { return JSON.parse(fence[1].trim()) } catch (_) {}
  }
  // 第一个 { 到最后一个 }
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)) } catch (_) {}
  }
  const la = s.indexOf('[')
  const lb = s.lastIndexOf(']')
  if (la >= 0 && lb > la) {
    try { return JSON.parse(s.slice(la, lb + 1)) } catch (_) {}
  }
  return null
}

export default { createLlm, extractJson }
