/**
 * gcsim 直算路径（默认路径）
 *
 * ── 为什么走这条路 ────────────────────────────────────────
 * 手工在 miao 引擎上「估跳数、估层数、估增益窗口」会系统性出错
 * （旋火轮跳数、愿力层数、锁面板、祭礼剑…每一条都要人工核对，且易错）。
 * gcsim 是真状态机模拟：动作进引擎，逐帧结算，跳数/快照/层数/CD/能量/反应
 * 全是涌现结果，不需要人手填参数。
 *
 * ── 本模块职责 ────────────────────────────────────────────
 *   ① 面板翻译（miao 面板 → gcsim char 段）——复用 model/config.js + 闭环校准
 *   ② 角色覆盖判定（本地 WASM 支持的才走这条路）
 *   ③ 手法生成（用户显式 / 队伍预设 / 自动）
 *   ④ 跑模拟（支持 iteration 多次取分布）
 *   ⑤ 结果解析（总伤/DPS/角色分布/最强一击）
 *
 * ── 不支持的角色的处理 ────────────────────────────────────
 * 各后端返回具体报错；是否允许切换到 miao 取决于整轴引擎设置。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const _dir = path.dirname(fileURLToPath(import.meta.url))
/** 插件根目录：不依赖 process.cwd()，从任何目录启动都能找到资源 */
const PLUGIN_ROOT = path.join(_dir, '..')

let _gcsim = null
let _gcsimErr = null
let _gcsimErrAt = 0
let _lastUsedAt = 0
/** 正在跑的模拟数：>0 时空闲回收不得 dispose（否则中断长迭代） */
let _busy = 0
/** 创建失败后的冷却时间（避免一次瞬时失败就永久禁用 gcsim） */
const RETRY_COOLDOWN_MS = 30_000
/** 空闲回收阈值：超过 10 分钟无调用则释放 WASM 引擎，下次用时懒重建 */
const IDLE_DISPOSE_MS = 10 * 60_000
/** gcsim 支持的角色集（来自 data/gcsim-supported.json，缓存） */
let _supported = null

/** 懒加载 gcsim WASM 引擎（失败后 30s 冷却，可自动重试） */
export async function getGcsim () {
  if (_gcsim) {
    _lastUsedAt = Date.now()
    return _gcsim
  }
  // 冷却期内返回 null，冷却结束后允许重试（旧实现一次失败永久禁用）
  if (_gcsimErr && Date.now() - _gcsimErrAt < RETRY_COOLDOWN_MS) return null
  try {
    const mod = await import(pathToFileURL(path.join(PLUGIN_ROOT, 'model/gcsim.js')).href)
    _gcsim = await mod.Gcsim.create()
    _gcsimErr = null
    _lastUsedAt = Date.now()
    return _gcsim
  } catch (err) {
    _gcsimErr = err
    _gcsimErrAt = Date.now()
    return null
  }
}

/** 最近一次引擎创建失败的原因（供上层日志/提示） */
export function gcsimError () {
  return _gcsimErr ? String(_gcsimErr.message || _gcsimErr) : ''
}

/**
 * WASM 支持的角色集。
 * 只读 data/gcsim-supported.json，**不加载 WASM**（旧实现在这里
 * 为了读 1KB JSON 强制初始化 44MB wasm，白付 1.5–2.5s 启动时间）。
 * 读失败必须抛错：静默返回空集会把所有角色误判「WASM 未实装」。
 */
export async function supportedChars () {
  if (_supported) return _supported
  const f = path.join(PLUGIN_ROOT, 'data/gcsim-supported.json')
  try {
    _supported = new Set(JSON.parse(fs.readFileSync(f, 'utf8')))
  } catch (err) {
    throw new Error(`读取 gcsim-supported.json 失败: ${err.message}`)
  }
  return _supported
}

/** 单角色是否被 WASM 支持 */
export async function isSupported (gcsimName) {
  const set = await supportedChars()
  return set.has(String(gcsimName || '').toLowerCase())
}

/**
 * 改写 options 行（保留原 duration，只覆盖 iteration/workers）。
 * 注意：duration 必须保留——它是硬截止，决定轴长。
 */
/** 重写 options 行（导出给 axis-gcsim 的 sample 脚本复用，避免两处实现漂移） */
export function rewriteOptions (script, { iterations, workers, seed, duration, ignoreBurstEnergy }) {
  const s = String(script || '')
  const m = /^\s*options\b(.*)$/m.exec(s)
  if (!m) {
    const dur = duration ? ` duration=${duration}` : ''
    const ibe = ignoreBurstEnergy ? ' ignore_burst_energy=true' : ''
    return `options iteration=${iterations} workers=${workers} swap_delay=12${dur}${ibe};\n${s}`
  }
  // 解析原有键值，保留 duration / swap_delay 等
  const kv = {}
  for (const tok of m[1].replace(/;\s*$/, '').split(/\s+/).filter(Boolean)) {
    const [k, v] = tok.split('=')
    if (k && v != null) kv[k] = v
  }
  kv.iteration = iterations
  kv.workers = workers
  if (seed != null) kv.seed = seed
  if (duration != null) kv.duration = duration
  if (ignoreBurstEnergy) kv.ignore_burst_energy = 'true'
  if (!kv.swap_delay) kv.swap_delay = 12
  const line = 'options ' + Object.entries(kv).map(([k, v]) => `${k}=${v}`).join(' ') + ';'
  return s.replace(/^\s*options\b.*$/m, line)
}

/**
 * 给 char 行追加开局能量参数。
 * gcsim 语法：`xiangling char lvl=90/90 cons=6 talent=10,10,10 +params=[start_energy=0];`
 * 默认 gcsim 是满能量开局（pkg/core/core.go: char.Energy = char.EnergyMax）。
 *
 * 注意：`+params=[...]` 必须插在行尾分号【之前】。
 */
export function applyStartEnergy (script, startEnergy, onlyChar = null) {
  if (startEnergy == null) return String(script)
  const s = String(script || '')
  return s.split('\n').map(line => {
    const m = /^(\s*)([a-z0-9]+)\s+char\s+(.*?)\s*;?\s*$/i.exec(line)
    if (!m) return line
    const [, indent, gName, restRaw] = m
    const rest = restRaw.replace(/;\s*$/, '').trim()
    if (onlyChar && gName !== onlyChar) return line
    // 已有 params 就追加，否则新建
    if (/\+\s*params\s*=\s*\[/.test(rest)) {
      return `${indent}${gName} char ${rest.replace(/(\+\s*params\s*=\s*\[)/, `$1start_energy=${startEnergy},`)};`
    }
    return `${indent}${gName} char ${rest} +params=[start_energy=${startEnergy}];`
  }).join('\n')
}

/**
 * 把角色面板的暴击率强制为 100%（模拟「测试时改面板暴击」的口径）。
 * 用于输出「全暴击伤害」——与实战测试环境一致（用户实战把暴击改成 100% 防偏差）。
 *
 * @param {string} script
 * @param {boolean} on
 */
export function forceFullCrit (script, on = true) {
  if (!on) return String(script)
  return String(script || '').split('\n').map(line => {
    if (!/\sadd\s+stats\b/.test(line)) return line
    // cr=X → cr=1（保留其余字段）
    if (/\bcr=/.test(line)) return line.replace(/\bcr=[\d.]+/g, 'cr=1')
    // 没有 cr 字段时补一个
    return line.replace(/(\sadd\s+stats\s+)/, '$1cr=1 ').replace(/;\s*$/, ';')
  }).join('\n')
}

/**
 * 跑一次 gcsim 模拟。
 *
 * @param {Object} o
 * @param {string} o.script     完整 gcsim 脚本（含 options/char/target/rotation）
 * @param {number} [o.iterations] 迭代次数（默认 1）
 * @param {number} [o.workers]   并行 worker 数
 * @param {number} [o.duration]  轴长秒数（覆盖脚本里的 duration）
 * @param {number} [o.startEnergy] 开局能量（null = gcsim 默认满能量）
 * @param {boolean} [o.ignoreBurstEnergy] 忽略爆发能量限制
 * @param {boolean} [o.fullCrit] 强制暴击率 100%（全暴击口径）
 * @returns {Object|null} { totalDamage, dps, durationSec, byCharacter, byAbility, error }
 */
export async function runSim ({ script, iterations = 1, workers = 1, duration = null, startEnergy = null, ignoreBurstEnergy = false, fullCrit = false, sample = false }) {
  // 统一走 gcsim-engine：exe 优先（支持 sandrone 等新角色）、WASM 兜底
  const engine = await import('./gcsim-engine.js')
  _lastUsedAt = Date.now()
  _busy++
  try {
    let s = applyStartEnergy(script, startEnergy)
    s = forceFullCrit(s, fullCrit)
    s = rewriteOptions(s, { iterations, workers, duration, ignoreBurstEnergy })
    const r = await engine.runEngine(s, { iterations, sample })
    if (r.error) return { error: r.error }
    return flattenEngineResult(r)
  } finally { _busy-- }
}

/**
 * 把 gcsim-engine 的 normalizeResult 结构摊平成调用方期望的字段。
 * 旧 WASM 路径直接返回 gcsim.js 解码后的对象，字段名是 snake_case 的
 * statistics 结构；这里保持兼容，并补上常用的派生字段。
 */
function flattenEngineResult (r) {
  const st = r.stats || {}
  const byChar = {}
  for (const c of r.characters || []) {
    const dpsMean = c.dps?.mean ?? null
    byChar[c.name] = {
      dps: dpsMean,
      // 单角色总伤 = 该角色 dps × 轴长（gcsim 只给 dps，按轴长还原）
      damage: dpsMean != null && st.duration?.mean ? dpsMean * st.duration.mean : null,
      dpsByElement: c.dpsByElement || null,
    }
  }
  return {
    ...r,
    // 兼容旧字段
    totalDamage: st.totalDamage?.mean ?? null,
    dps: st.dps?.mean ?? null,
    durationSec: st.duration?.mean ?? null,
    byCharacter: byChar,
    backend: r.backend,
  }
}

/**
 * 跑 N 次迭代并聚合（真多迭代统计）。
 * 返回 { stats, iterations, elapsedMs }，stats 含 dps/total_damage 的
 * min/max/mean/sd/q1/q2/q3/histogram（mean = 期望，max 接近全暴击上限）。
 *
 * exe 由原生程序完成迭代；WASM 使用同一实例按次累计，最后 flush 聚合统计。
 */
export async function runIterations ({ script, iterations = 200, duration = null, startEnergy = null, ignoreBurstEnergy = false, fullCrit = false, onProgress = null, sample = false }) {
  const engine = await import('./gcsim-engine.js')
  _lastUsedAt = Date.now()
  _busy++
  try {
    let s = applyStartEnergy(script, startEnergy)
    s = forceFullCrit(s, fullCrit)
    s = rewriteOptions(s, { iterations, workers: 1, duration, ignoreBurstEnergy })
    if (onProgress) { try { onProgress(0, iterations) } catch { /* 忽略 */ } }
    const r = await engine.runEngine(s, { iterations, sample })
    if (r.error) return { error: r.error }
    if (onProgress) { try { onProgress(iterations, iterations) } catch { /* 忽略 */ } }
    return {
      sampleLogs: r.sampleLogs,
      failedIterations: r.failedIterations || 0,
      warnings: r.stats?.warnings || [],
      stats: r.stats,
      // exe/wasm 多迭代在引擎内完成，不返回「某一次的原始 result」；
      // 给一个含 characters 的对象保持旧契约（调用方会读 result?.xxx）
      result: { characters: r.characters, statistics: r.stats },
      iterations: r.stats?.iterations ?? iterations,
      elapsedMs: null,
      backend: r.backend,
      characters: r.characters,
    }
  } finally { _busy-- }
}

/**
 * 双口径计算（期望 + 全暴击）。
 *
 * 期望口径：正常面板跑 N 次迭代取 mean（含暴击随机）
 * 全暴击口径：面板暴击强制 100% 跑 N 次（对应实战「改暴击测试」的做法）
 *
 * @returns {Object} { expect: {stats,...}, fullCrit: {stats,...}, iterations, elapsedMs }
 */
export async function runDualCaliber ({ script, iterations = 200, duration = null, startEnergy = null, ignoreBurstEnergy = false, onProgress = null, sample = false }) {
  const engine = await import('./gcsim-engine.js')
  const toWarnList = engine.toWarnList
  const t0 = Date.now()
  _lastUsedAt = Date.now()
  _busy++
  try {
    const base = rewriteOptions(applyStartEnergy(script, startEnergy), { iterations, workers: 1, duration, ignoreBurstEnergy })

    // 期望口径
    if (onProgress) { try { onProgress('expect', 0, iterations) } catch { /* 忽略 */ } }
    const r1 = await engine.runEngine(base, { iterations, sample })
    if (r1.error) return { error: `期望口径: ${r1.error}` }
    if (onProgress) { try { onProgress('expect', iterations, iterations) } catch { /* 忽略 */ } }

    // 全暴击口径（面板 cr 强制 100%）
    const critScript = forceFullCrit(base, true)
    if (onProgress) { try { onProgress('fullCrit', 0, iterations) } catch { /* 忽略 */ } }
    const r2 = await engine.runEngine(critScript, { iterations, prefer: r1.backend })
    if (r2.error) return { error: `全暴击口径: ${r2.error}` }
    if (onProgress) { try { onProgress('fullCrit', iterations, iterations) } catch { /* 忽略 */ } }

    return {
      iterations: r1.stats?.iterations ?? iterations,
      elapsedMs: Date.now() - t0,
      backend: r1.backend,
      expect: {
        sampleLogs: r1.sampleLogs,
        stats: r1.stats || {},
        result: { characters: r1.characters, statistics: r1.stats },
        characters: r1.characters,
        failedIterations: r1.failedIterations || 0,
      },
      fullCrit: {
        stats: r2.stats || {},
        result: { characters: r2.characters, statistics: r2.stats },
        characters: r2.characters,
        failedIterations: r2.failedIterations || 0,
      },
      warnings: [...toWarnList(r1.stats?.warnings), ...toWarnList(r2.stats?.warnings)],
    }
  } finally { _busy-- }
}

/** 清理引擎（exe 是短进程无需清理，这里只释放 WASM 兜底） */
export function disposeGcsim () {
  import('./gcsim-engine.js').then(m => m.disposeWasm?.()).catch(() => {})
  try { _gcsim?.dispose?.() } catch (_) { /* 忽略 */ }
  _gcsim = null
  _lastUsedAt = 0
}

/** 引擎状态（启动日志 / 帮助页展示） */
export async function engineInfo () {
  const engine = await import('./gcsim-engine.js')
  return engine.engineStatus()
}

// 空闲回收：每分钟检查一次，超过 10 分钟无调用则释放 wasm（unref 不阻止进程退出）
const _idleTimer = setInterval(() => {
  // 有模拟在跑时绝不 dispose（否则会中断长迭代 / 双口径）
  if (_busy === 0 && Date.now() - _lastUsedAt > IDLE_DISPOSE_MS) disposeGcsim()
}, 60_000)
_idleTimer.unref?.()

export default { getGcsim, gcsimError, supportedChars, isSupported, runSim, runIterations, runDualCaliber, rewriteOptions, applyStartEnergy, disposeGcsim, engineInfo }
