/** gcsim 逐帧模拟：统一处理迭代、开局能量与双口径，后端由调用方选定。 */
import { disposeWasm, runEngine, toWarnList } from './gcsim-engine.js'

let _lastUsedAt = 0
/** 正在跑的模拟数：>0 时空闲回收不得 dispose（否则中断长迭代） */
let _busy = 0
/** 空闲回收阈值：超过 10 分钟无调用则释放 WASM 引擎，下次用时懒重建 */
const IDLE_DISPOSE_MS = 10 * 60_000
/** 只覆盖指定模拟参数，保留换人延迟等原脚本设置。 */
export function rewriteOptions (script, { iterations, workers, duration, ignoreBurstEnergy }) {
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
  if (duration != null) kv.duration = duration
  if (ignoreBurstEnergy) kv.ignore_burst_energy = 'true'
  else if (ignoreBurstEnergy === false) delete kv.ignore_burst_energy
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
  if (startEnergy == null || !Number.isFinite(Number(startEnergy)) || Number(startEnergy) < 0) return String(script)
  const s = String(script || '')
  return s.split('\n').map(line => {
    const m = /^(\s*)([a-z0-9]+)\s+char\s+(.*?)\s*;?\s*$/i.exec(line)
    if (!m) return line
    const [, indent, gName, restRaw] = m
    const rest = restRaw.replace(/;\s*$/, '').trim()
    if (onlyChar && gName !== onlyChar) return line
    // 显式覆盖已有值，避免重复传入 start_energy 导致取值依赖解析顺序。
    if (/\bstart_energy\s*=/.test(rest)) {
      return indent + gName + ' char ' + rest.replace(/\bstart_energy\s*=\s*[-+\d.]+/g, 'start_energy=' + Number(startEnergy)) + ';'
    }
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
  const lines = String(script || '').split('\n')
  const seen = new Set()
  const out = lines.map(line => {
    const id = /^\s*([\w-]+)\s+add\s+stats\b/.exec(line)?.[1]
    if (!id) return line
    // 单个角色可有多行词条；只加一次，负值、科学计数法也要替换。
    const cleaned = line.replace(/\s+cr\s*=\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi, '')
    if (seen.has(id)) return /^\s*[\w-]+\s+add\s+stats\s*;/.test(cleaned) ? '' : cleaned
    seen.add(id)
    return cleaned.replace(/\s+add\s+stats\b/, ' add stats cr=1')
  })
  return out.map(line => {
    const id = /^\s*([\w-]+)\s+char\b/.exec(line)?.[1]
    return id && !seen.has(id) ? line + '\n' + id + ' add stats cr=1;' : line
  }).join('\n')
}

/**
 * 跑 N 次迭代并聚合（真多迭代统计）。
 * 返回 { stats, iterations, elapsedMs }，stats 含 dps/total_damage 的
 * min/max/mean/sd/q1/q2/q3/histogram（mean = 期望，max 接近全暴击上限）。
 *
 * exe 由原生程序完成迭代；WASM 使用同一实例按次累计，最后 flush 聚合统计。
 */
export async function runIterations ({ script, prefer, iterations = 200, duration = null, startEnergy = null, ignoreBurstEnergy = false, fullCrit = false, onProgress = null, sample = false }) {
  _lastUsedAt = Date.now()
  _busy++
  try {
    const prepare = raw => rewriteOptions(forceFullCrit(applyStartEnergy(raw, startEnergy), fullCrit), { iterations, workers: 1, duration, ignoreBurstEnergy })
    if (onProgress) { try { onProgress(0, iterations) } catch { /* 忽略 */ } }
    const r = await runEngine(prepare(script), { iterations, sample, prefer })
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
      iterations: r.stats?.iterations,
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
export async function runDualCaliber ({ script, prefer, iterations = 200, duration = null, startEnergy = null, ignoreBurstEnergy = false, onProgress = null, sample = false }) {
  const t0 = Date.now()
  _lastUsedAt = Date.now()
  _busy++
  try {
    const prepare = raw => rewriteOptions(applyStartEnergy(raw, startEnergy), { iterations, workers: 1, duration, ignoreBurstEnergy })
    const base = prepare(script)

    // 期望口径
    if (onProgress) { try { onProgress('expect', 0, iterations) } catch { /* 忽略 */ } }
    const r1 = await runEngine(base, { iterations, sample, prefer })
    if (r1.error) return { error: `期望口径: ${r1.error}` }
    if (onProgress) { try { onProgress('expect', iterations, iterations) } catch { /* 忽略 */ } }

    // 全暴击口径（面板 cr 强制 100%）
    const critScript = forceFullCrit(base, true)
    if (onProgress) { try { onProgress('fullCrit', 0, iterations) } catch { /* 忽略 */ } }
    const r2 = await runEngine(critScript, { iterations, prefer: r1.backend })
    if (r2.error) return { error: `全暴击口径: ${r2.error}` }
    if (onProgress) { try { onProgress('fullCrit', iterations, iterations) } catch { /* 忽略 */ } }

    return {
      iterations: r1.stats?.iterations,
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
      warnings: [...new Set([...toWarnList(r1.stats?.warnings), ...toWarnList(r2.stats?.warnings)])],
    }
  } finally { _busy-- }
}

/** 清理引擎（exe 是短进程无需清理，这里只释放 WASM） */
export function disposeGcsim () {
  disposeWasm()
  _lastUsedAt = 0
}

// 空闲回收：每分钟检查一次，超过 10 分钟无调用则释放 wasm（unref 不阻止进程退出）
const _idleTimer = setInterval(() => {
  // 有模拟在跑时绝不 dispose（否则会中断长迭代 / 双口径）
  if (_busy === 0 && Date.now() - _lastUsedAt > IDLE_DISPOSE_MS) disposeGcsim()
}, 60_000)
_idleTimer.unref?.()
