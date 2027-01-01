/**
 * 最优手法搜索（本地实跑种子 + 变异搜索，KQM 可选）
 *
 * ── 分层策略（为什么这样排）──────────────────────────────
 * ① 本地排轴/本地脚本：本 UID 实跑出的最优候选动作体，直接作为种子。
 * ② 变异搜索：KQM 没有、没有网络或本地种子跑不通时才启动。
 *    从本地种子/本地参考库（开启 useKqm 时加入 KQM）出发做遗传式局部变异，
 *    每个变异真跑 gcsim，数字说话。纯生成（LLM 编）由 index.js 的 AI 流程负责。
 * KQM 社区库默认不联网；传入 useKqm=true 才作为额外候选。
 *
 * 关键原则（沿用 rotation-ai.js 的教训）：大模型没有帧数据，
 * 变异规则全部由 gcsim-frames.json 帧数据驱动，LLM 只在
 * index.js 的生成层出现，搜索环里零 token 消耗。
 *
 * ── 变异算子（全部结构安全）────────────────────────────────
 *   swap       相邻同角色动作交换（改变技能顺序，不破坏 fn/循环结构）
 *   repeat     普攻/重击段数 +1 / −1（attack:3 → attack:4）
 *   window     站场主 C 输出窗口 ±1s（改循环段最后一组动作的重复次数）
 *   burstShift Q 在序列里的位置前移 / 后移一位
 * 变异后直接由 gcsim 做语法/状态机验证，失败候选淘汰；
 * 连续 2 代无提升即收敛（预算没花完也停，省时间）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const _dirname = path.dirname(fileURLToPath(import.meta.url))
const REF_FILE = path.join(_dirname, '../data/ref-rotations.json')
let refCache = null
let refStamp = ''
function loadRefRotations () {
  try {
    const stat = fs.statSync(REF_FILE)
    const stamp = [stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
    if (refCache && refStamp === stamp) return refCache
    const data = JSON.parse(fs.readFileSync(REF_FILE, 'utf8'))
    refCache = data
    refStamp = stamp
    return data
  } catch {
    refCache = null
    refStamp = ''
    return null
  }
}

/* ============================== 候选收集 ============================== */

/**
 * 收集初始候选手法：
 *   0. 本地排轴/本地脚本（localSeed，永远优先，不依赖网络）
 *   1. KQM 实时库精确匹配整队（searchKqmRotations，仅 useKqm=true）
 *   2. KQM 相似队伍（≥2 人重合，searchKqmSimilar，仅 useKqm=true）
 *   3. 本地 ref-rotations.json（仅 useKqm=true，作为 KQM 的补充参考）
 *
 * @param {Object} o
 * @param {string[]} o.gcsimIds  队伍的 gcsim ID 列表
 * @param {boolean} [o.useKqm=false]  是否联网检索 KQM（默认关闭）
 * @param {object|null} [o.localSeed] 本地实跑选出的 { script, desc, duration }
 * @param {Function} [o.log]
 * @returns {Promise<Array<{source, id?, desc, script, kqmTotal?, kqmDuration?}>>} 按优先级排列的去重候选
 */
export async function collectCandidates ({ gcsimIds, useKqm = false, localSeed = null, log = () => {} }) {
  const candidates = []
  const seen = new Set()
  const push = (source, id, desc, script, kqmTotal = null, kqmDuration = null) => {
    const key = String(script || '').replace(/\s+/g, ' ').trim()
    if (!key || seen.has(key)) return
    seen.add(key)
    candidates.push({ source, id, desc: String(desc || ''), script: String(script), kqmTotal, kqmDuration })
  }

  if (localSeed?.script) {
    push('本地排轴', null, localSeed.desc || '本 UID 实测最优轴', localSeed.script, null, localSeed.duration ?? null)
  }
  if (!useKqm) {
    // 本地参考库（ref-rotations.json）没有联网需求，人工维护的实测轴仍可用
    const data = loadRefRotations()
    if (data) {
      for (const r of data.rotations || []) {
        if (r.kind !== 'gcsim' || !r.script) continue
        const chars = new Set(
          [...String(r.script).matchAll(/^\s*([a-z_]+)\s+char\s+lvl/gim)]
            .map(m => m[1].toLowerCase()))
        const overlap = gcsimIds.filter(id => chars.has(id)).length
        if (overlap >= Math.max(2, gcsimIds.length - 1)) {
          push(`本地参考库（${overlap}/${gcsimIds.length} 人重合）`, r.id, String(r.desc || '').slice(0, 60), r.script, r.lastTotal || null, r.lastDuration || null)
        }
      }
    }
    return candidates
  }

  // ① KQM 精确整队匹配
  try {
    const { searchKqmRotations, searchKqmSimilar } = await import('./kqm-search.js')
    const exact = await searchKqmRotations(gcsimIds, { limit: 50 })
    for (const h of exact.slice(0, 3)) {
      push('社区手法库（整队精确）', h.id, String(h.description || '').slice(0, 60), extractRotationBody(h.config), h.total, h.duration)
    }
    log(`社区手法库精确匹配：${exact.length} 条`)
    // ② 相似队伍（只在精确匹配不足时拉，省一次请求）
    if (exact.length < 2) {
      const sim = await searchKqmSimilar(gcsimIds, { limit: 50 })
      for (const h of sim.slice(0, 3)) {
        push(`社区手法库（相似 ${h.matched}/${gcsimIds.length} 人）`, h.id, String(h.description || '').slice(0, 60), extractRotationBody(h.config), h.total, h.duration)
      }
      log(`社区手法库相似匹配：${sim.length} 条`)
    }
  } catch (err) {
    log(`社区手法库不可用（${err.message}），改用本地参考库`)
  }

  // ③ 本地参考库：按 gcsim ID 反查（ref-rotations.json 里存的是 gcsim 脚本，直接比角色行）
  const data = loadRefRotations()
  if (data) {
    for (const r of data.rotations || []) {
      if (r.kind !== 'gcsim' || !r.script) continue
      const chars = new Set(
        [...String(r.script).matchAll(/^\s*([a-z_]+)\s+char\s+lvl/gim)]
          .map(m => m[1].toLowerCase()))
      const overlap = gcsimIds.filter(id => chars.has(id)).length
      if (overlap >= Math.max(2, gcsimIds.length - 1)) {
        push(`本地参考库（${overlap}/${gcsimIds.length} 人重合）`, r.id, String(r.desc || '').slice(0, 60), r.script, r.lastTotal || null)
      }
    }
  }

  return candidates
}

/**
 * 从 KQM 完整 config 里抽出「rotation body」：
 * 剥掉 char/add stats/weapon/set 行（面板由插件按本 UID 生成）、
 * 剥掉 options/target（由 axis-gcsim 统一重写）、可选剥掉 energy 行，
 * 保留 fn/active/for/while 等动作结构。
 * 这正是 runGcsimAxis rawScript 路径要求的形状。
 */
export function extractRotationBody (config, { keepEnergy = true } = {}) {
  const out = []
  for (const line of String(config || '').split(/\r?\n/)) {
    const t = line.trim()
    if (!t) { out.push(''); continue }
    if (/^[a-z_]+\s+char\s+lvl/i.test(t)) continue
    if (/^[a-z_]+\s+add\s+(weapon|set|stats|options)/i.test(t)) continue
    if (/^(options|target)\b/i.test(t)) continue
    if (!keepEnergy && /^energy\b/i.test(t)) continue
    out.push(line)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/* ============================== 变异算子 ============================== */

/** 解析一行动作（无 fn/for 的简单行）：`sandrone charge[frames=181], skill;` */
const SIMPLE_LINE_RE = /^([a-z_][a-z0-9_]*)\s+([a-z]+(?:\[[^\]]*\])?(?::\d+)?(?:\s*,\s*[a-z]+(?:\[[^\]]*\])?(?::\d+)?)*)\s*;\s*$/i

/** 把脚本拆成行视图：每行 {raw, char, actions:[{key, param, seg}], simple} */
function parseScriptLines (script) {
  return String(script || '').split(/\r?\n/).map(raw => {
    const t = raw.trim()
    const m = SIMPLE_LINE_RE.exec(t)
    if (!m) return { raw, simple: false }
    const char = m[1].toLowerCase()
    const actions = m[2].split(/\s*,\s*/).map(a => {
      const am = /^([a-z]+)(\[[^\]]*\])?(?::(\d+))?$/i.exec(a.trim())
      return am ? { key: am[1].toLowerCase(), param: am[2] || '', seg: am[3] ? parseInt(am[3], 10) : null } : null
    }).filter(Boolean)
    if (!actions.length) return { raw, simple: false }
    const indent = /^\s*/.exec(raw)[0]
    return { raw, simple: true, char, actions, indent }
  })
}

function renderAction (a) {
  return `${a.key}${a.param || ''}${a.seg != null ? ':' + a.seg : ''}`
}

function renderLine (ln) {
  return `${ln.indent ?? ''}${ln.char} ${ln.actions.map(renderAction).join(', ')};`
}

/** 找出动作最多的角色（站场主 C），变异集中在他身上 */
function findMainChar (lines) {
  const count = {}
  for (const ln of lines) {
    if (!ln.simple) continue
    count[ln.char] = (count[ln.char] || 0) + ln.actions.length
  }
  let best = null
  for (const [c, n] of Object.entries(count)) {
    if (!best || n > best.n) best = { char: c, n }
  }
  return best?.char || null
}

/** 变异：交换主 C 相邻两条动作（同一次调用里的一段） */
function mutateSwap (lines, mainChar, rng) {
  const idxs = []
  lines.forEach((ln, i) => {
    if (ln.simple && ln.char === mainChar && ln.actions.length >= 2) idxs.push(i)
  })
  if (!idxs.length) return null
  const i = idxs[Math.floor(rng() * idxs.length)]
  const j = Math.floor(rng() * (lines[i].actions.length - 1))
  const out = lines.map(l => ({ ...l, actions: l.actions ? l.actions.slice() : undefined }))
  const tmp = out[i].actions[j]
  out[i].actions[j] = out[i].actions[j + 1]
  out[i].actions[j + 1] = tmp
  return out
}

/** 变异：主 C 某行末尾追加一次 attack/charge（拉长输出窗口）或删掉一个 attack */
function mutateRepeat (lines, mainChar, rng) {
  const idxs = []
  lines.forEach((ln, i) => {
    if (ln.simple && ln.char === mainChar) idxs.push(i)
  })
  if (!idxs.length) return null
  const i = idxs[Math.floor(rng() * idxs.length)]
  const out = lines.map(l => ({ ...l, actions: l.actions ? l.actions.slice() : undefined }))
  const add = rng() < 0.6
  if (add) {
    // 只在 attack / charge 后追加同类动作，不往 skill/burst 后乱插
    const last = out[i].actions[out[i].actions.length - 1]
    if (!/^(attack|charge|plunge)$/.test(last.key)) return null
    out[i].actions.push({ key: last.key, param: last.param, seg: null })
    if (out[i].actions.length > 12) return null
  } else {
    const atkIdx = out[i].actions.findIndex(a => /^(attack|charge)$/.test(a.key))
    if (atkIdx < 0 || out[i].actions.length <= 1) return null
    out[i].actions.splice(atkIdx, 1)
  }
  return out
}

/** 变异：把主 C 的 burst 移到该行开头（提前开 Q）或从其他行挪进来 */
function mutateBurstShift (lines, mainChar, rng) {
  const idxs = []
  lines.forEach((ln, i) => {
    if (ln.simple && ln.char === mainChar) idxs.push(i)
  })
  if (!idxs.length) return null
  const i = idxs[Math.floor(rng() * idxs.length)]
  const out = lines.map(l => ({ ...l, actions: l.actions ? l.actions.slice() : undefined }))
  const has = out[i].actions.some(a => a.key === 'burst')
  if (has && out[i].actions[0].key !== 'burst') {
    // 前移：把 burst 挪到行首
    const bi = out[i].actions.findIndex(a => a.key === 'burst')
    const [b] = out[i].actions.splice(bi, 1)
    out[i].actions.unshift(b)
  } else if (!has) {
    // 从主 C 其他行借一个 burst 过来（保证总量不变）
    const srcIdx = idxs.find(k => k !== i && lines[k].actions.some(a => a.key === 'burst'))
    if (srcIdx == null) return null
    const bi = out[srcIdx].actions.findIndex(a => a.key === 'burst')
    const [b] = out[srcIdx].actions.splice(bi, 1)
    out[i].actions.push(b)
  } else return null
  return out
}

/**
 * 变异：结构脚本专用 —— 调整顶层循环轮数。
 * `for let i=0; i<N; i=i+1` 的 N ±1，并按比例缩放轴长（调用方用
 * durFor 变体回调把新轴长传回 evaluate）。这是唯一对 fn/for 脚本
 * 开放的算子：只动循环计数字面量，不碰任何动作行，语法零风险。
 */
function mutateLoopDial (lines, _mainChar, rng) {
  const idxs = []
  lines.forEach((ln, i) => {
    if (!ln.simple && /^for\s+let\s+\w+\s*=\s*0\s*;\s*\w+\s*<\s*(\d+)\s*;\s*\w+\s*=\s*\w+\s*\+\s*1\s*\{?$/i.test(ln.raw.trim())) idxs.push(i)
  })
  if (!idxs.length) return null
  const i = idxs[0]
  const m = /i\s*<\s*(\d+)/.exec(lines[i].raw)
  const n = parseInt(m[1], 10)
  if (!(n > 1)) return null
  const dir = rng() < 0.7 ? 1 : -1            // 偏向加轮数（DPS 口径下加轮通常更优）
  const next = n + dir
  if (next < 1 || next > 20) return null
  const out = lines.map(l => ({ ...l }))
  out[i] = { ...out[i], raw: lines[i].raw.replace(/i\s*<\s*(\d+)/, `i<${next}`) }
  // 标记轮数变化，调用方按比例算新轴长
  out._loopN = { from: n, to: next, ratio: next / n }
  return out
}

/**
 * 变异：调整循环里的 wait(N) 帧数（结构脚本里主 C 收尾/空窗的等待）。
 * 只改字面量，不影响语法；N 限制在 0~60 帧之间。
 */
function mutateWaitDial (lines, _mainChar, rng) {
  const idxs = []
  lines.forEach((ln, i) => {
    if (!ln.simple && /\bwait\(\s*\d+\s*\)\s*;/.test(ln.raw)) idxs.push(i)
  })
  if (!idxs.length) return null
  const i = idxs[Math.floor(rng() * idxs.length)]
  const m = /\bwait\(\s*(\d+)\s*\)/.exec(lines[i].raw)
  if (!m) return null
  const n = parseInt(m[1], 10)
  const delta = rng() < 0.5 ? -2 : 2
  const next = Math.max(0, Math.min(60, n + delta))
  if (next === n) return null
  const out = lines.map(l => ({ ...l }))
  out[i] = { ...out[i], raw: lines[i].raw.replace(/\bwait\(\s*\d+\s*\)/, `wait(${next})`) }
  return out
}

const MUTATORS = [mutateSwap, mutateRepeat, mutateBurstShift]

/** 将同一组种子映射到可复现的伪随机流，便于复跑同一轮优化。 */
function seededRng (input) {
  const text = String(input ?? '')
  let state = 2166136261
  for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619) >>> 0
  if (!state) state = 0x6d2b79f5
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 行视图 → 脚本文本（非 simple 行原样保留） */
function renderLines (lines) {
  return lines.map(l => (l.simple ? renderLine(l) : l.raw)).join('\n')
}

/**
 * 对一个种子脚本做一代变异，产出 upTo 个不重复变体。
 * 简单脚本（全是动作行）走 swap/repeat/burstShift；结构脚本（含 fn/for/if）
 * 只走 loopDial（调顶层循环轮数），动作行绝不动，保证语法零风险。
 * 返回 [{text, loopRatio}]：loopRatio 非 null 时调用方按比例缩放轴长。
 */
export function mutateScript (seedScript, { upTo = 4, rng = Math.random, mainCharG = null } = {}) {
  const lines = parseScriptLines(seedScript)
  const simpleCount = lines.filter(l => l.simple).length
  const structural = lines.length - simpleCount
  const out = []
  const seen = new Set()

  if (!simpleCount) return []

  if (structural >= simpleCount) {
    // 结构脚本（while/if/fn）：不破坏控制流的前提下，
    // ① 先调顶层 for 轮数 / wait(N) 帧数（确定性优先，保证可复现）
    // ② 再对简单动作行做 swap/repeat/burstShift
    const main = mainCharG || findMainChar(lines)
    const add = (mutated, ratio = null) => {
      const text = renderLines(mutated)
      const key = text.replace(/\s+/g, ' ').trim()
      if (key === String(seedScript).replace(/\s+/g, ' ').trim() || seen.has(key)) return false
      seen.add(key)
      out.push({ text, loopRatio: ratio })
      return true
    }
    // 先试结构算子（loopDial 优先，其次 wait）
    for (const fn of [mutateLoopDial, mutateWaitDial]) {
      if (out.length >= upTo) break
      const mutated = fn(lines, main, rng)
      if (mutated) add(mutated, mutated._loopN?.ratio ?? null)
    }
    // 再用行级动作变异补足
    if (main) {
      for (let t = 0; t < upTo * 6 && out.length < upTo; t++) {
        const mutated = MUTATORS[Math.floor(rng() * MUTATORS.length)](lines, main, rng)
        if (mutated) add(mutated)
      }
    }
    return out
  }

  // 简单脚本：行级变异
  const main = mainCharG || findMainChar(lines)
  if (!main) return []

  for (let t = 0; t < upTo * 4 && out.length < upTo; t++) {
    const fn = MUTATORS[Math.floor(rng() * MUTATORS.length)]
    const mutated = fn(lines, main, rng)
    if (!mutated) continue
    const text = renderLines(mutated)
    const key = text.replace(/\s+/g, ' ').trim()
    if (key === String(seedScript).replace(/\s+/g, ' ').trim() || seen.has(key)) continue
    seen.add(key)
    out.push({ text, loopRatio: null })
  }
  return out
}

/* ============================== 搜索主循环 ============================== */

/**
 * 变异搜索：从种子出发逐代变异，每代保留最优，连续 2 代无提升即停。
 *
 * @param {Object} o
 * @param {string[]} o.seeds        种子脚本文本数组（候选收集的产物）
 * @param {Function} o.evaluate     async (script, iters, durOverride) => { ok, dps }
 *                                  —— 实跑入口（调用方封装 runGcsimAxis）；
 *                                  durOverride 用于给变异体继承种子的轴长
 * @param {number} [o.seedDur]      种子的轴长秒数（KQM 条目的实测时长；
 *                                  null = 调用方自己决定）。变异体继承此轴长，
 *                                  保证与种子同口径比较
 * @param {Function} [o.durationForSeed] 根据脚本文本返回该种子的轴长，允许不同种子
 *                                  使用各自的 KQM 时长；最优种子的时长随变异链传递。
 * @param {boolean} [o.scaleLoopDuration] 循环轮数变异时是否同比例扩展 duration；
 *                                  用户明确指定轴长时应关闭。
 * @param {number} [o.generations]  最大代数（默认 4）
 * @param {number} [o.perGen]       每代变异数（默认 4）
 * @param {number} [o.simIters]     搜索期迭代数（建议 30~50；最终胜者调用方会复跑高迭代）
 * @param {string|number} [o.randomSeed] 搜索随机种子；省略时从候选脚本确定性派生
 * @param {Function} [o.log]
 * @returns {Promise<{best:{script,dps,gen}|null, history:Array<{gen,bestDps,tries,ok}>}>}
 */
export async function searchMutations ({ seeds, evaluate, seedDur = null, durationForSeed = null, scaleLoopDuration = true, generations = 4, perGen = 4, simIters = 30, randomSeed = null, log = () => {} }) {
  const rng = seededRng(randomSeed ?? (seeds || []).join('\n---\n'))
  const history = []
  let best = null
  let seedBest = null

  // 评估种子，取最优当起点
  const seedRows = await Promise.all((seeds || []).map(async s => {
    const dur = typeof durationForSeed === 'function' ? durationForSeed(s) : seedDur
    const r = await evaluate(s, simIters, dur)
    return r.ok ? { script: s, dps: r.dps, gen: 0, dur } : null
  }))
  for (const row of seedRows) {
    if (row && (!seedBest || row.dps > seedBest.dps)) seedBest = row
  }
  best = seedBest
  if (!best) return { best: null, history }

  let current = best
  let stall = 0
  for (let gen = 1; gen <= generations && stall < 2; gen++) {
    const variants = mutateScript(current.script, { upTo: perGen, rng })
    if (!variants.length) { log(`第 ${gen} 代：无可变异行（结构脚本），停止`); break }
    let genBest = null
    // 代内各变异互不依赖，统一并发提交；结果按原顺序比较，与串行选出同一最优。
    const tried = await Promise.all(variants.map(async v => {
      // loopRatio 非 null：结构脚本的轮数变了，轴长按同比例缩放
      const dur = scaleLoopDuration && v.loopRatio && current.dur ? current.dur * v.loopRatio : current.dur
      const r = await evaluate(v.text, simIters, dur)
      return r.ok ? { script: v.text, dps: r.dps, dur } : null
    }))
    const tries = variants.length
    for (const row of tried) {
      if (row && (!genBest || row.dps > genBest.dps)) genBest = row
    }
    if (genBest && genBest.dps > current.dps * 1.001) {
      log(`第 ${gen} 代：${tries} 个变异，最优秒均伤害 ${Math.round(genBest.dps).toLocaleString()}（+${((genBest.dps / current.dps - 1) * 100).toFixed(1)}%）`)
      current = { ...genBest, gen }
      best = current
      stall = 0
    } else {
      stall++
      log(`第 ${gen} 代：${tries} 个变异无提升（${stall}/2）`)
    }
    history.push({ gen, bestDps: genBest?.dps ?? null, tries, ok: tries > 0 })
  }
  return { best, seedBest, history }
}

/** 高迭代复验胜者才允许覆盖原轴。原脚本与变体一致时只复验一次。 */
export async function confirmWinner (best, seed, evaluate, iterations) {
  const verify = async candidate => {
    if (!candidate) return null
    const result = await evaluate(candidate.script, iterations, candidate.dur)
    return result?.ok && Number.isFinite(result.dps) && result.dps > 0 ? { ...candidate, dps: result.dps } : null
  }
  const same = best && seed && best.script === seed.script && best.dur === seed.dur
  const [baseline, challengerResult] = await Promise.all([
    verify(seed),
    same ? Promise.resolve(null) : verify(best),
  ])
  const challenger = same ? baseline : challengerResult
  const winner = baseline && (!challenger || baseline.dps >= challenger.dps) ? baseline : challenger
  return { winner, baseline, compared: !!(baseline && challenger) }
}
