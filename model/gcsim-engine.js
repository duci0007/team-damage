/**
 * gcsim 引擎适配层 — 统一 exe 子进程与 WASM 两种后端
 *
 * ── 为什么要有这一层 ──────────────────────────────────────
 * gcsim 官方只发原生二进制（v2.50.0 起 Linux/Mac/Win 各有 amd64/arm64），
 * **不发 wasm**。我们手里的 bin/main.wasm 是自行编译的（10-17），
 * 不支持 sandrone/nefer/linnea/brunei/alyosha 等新角色。
 *
 * 所以做成双后端：
 *   exe  —— 优先。新角色全支持，原生执行比 WASM 快 3-5 倍。
 *   wasm —— 兜底。exe 缺失（非 Windows / 未下载）时自动回退。
 *
 * ── 为什么要 `-out` 导出 JSON ─────────────────────────────
 * exe 的 stdout 只有一行摘要（"Average X damage ... resulting in Y dps"），
 * 拿不到逐角色/逐技能/直方图。但 `-out file.json` 导出的结构与 WASM 的
 * MessagePack 解码结果**完全同源**（都是 statistics.dps.{mean,min,max,sd,q1,q2,q3,histogram}
 * + character_details[]），所以解析层可以共用。
 *
 * ── 部署约定 ──────────────────────────────────────────────
 *   bin/gcsim(.exe)          主二进制（37MB，.gitignore 忽略，走 Release 下载；Win=exe，Linux/Mac=gcsim）
 *   bin/main.wasm            WASM 兜底（44MB，同样不入库）
 *   config.gcsim.engine      auto | exe | wasm（默认 auto）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const _dir = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.join(_dir, '..')
const BIN_DIR = path.join(PLUGIN_ROOT, 'bin')

const log = () => globalThis.logger

/* ============================== 平台与二进制探测 ============================== */

/** 当前平台对应的 exe 文件名候选（按优先级） */
function exeCandidates () {
  const p = process.platform
  const a = process.arch
  const list = []
  if (p === 'win32') list.push('gcsim.exe', `gcsim_windows_${a === 'arm64' ? 'arm64' : 'amd64'}.exe`)
  else if (p === 'darwin') list.push('gcsim', `gcsim_darwin_${a === 'arm64' ? 'arm64' : 'amd64'}`)
  else list.push('gcsim', `gcsim_linux_${a === 'arm64' ? 'arm64' : 'amd64'}`)
  return list
}

/** 找到可用的 exe 路径（不存在返回 null） */
export function findExe () {
  for (const name of exeCandidates()) {
    const p = path.join(BIN_DIR, name)
    try {
      if (!fs.existsSync(p) || fs.statSync(p).size <= 1e6) continue
      // Linux/macOS：拷贝/解压/checkout 过来的二进制可能没有可执行位，
      // spawn 会 EACCES。这里顺手补一次 chmod +x（失败不影响返回值，让上层报真实错误）
      if (process.platform !== 'win32') {
        try { fs.accessSync(p, fs.constants.X_OK) } catch (_) {
          try { fs.chmodSync(p, 0o755) } catch (_) {}
        }
      }
      return p
    } catch { /* 忽略 */ }
  }
  return null
}

/** 找到可用的 wasm 路径 */
export function findWasm () {
  const p = path.join(BIN_DIR, 'main.wasm')
  try {
    if (fs.existsSync(p) && fs.statSync(p).size > 1e6) return p
  } catch { /* 忽略 */ }
  return null
}

/** 引擎状态（启动打印 / 帮助页用） */
export function engineStatus () {
  const exe = findExe()
  const wasm = findWasm()
  return {
    exe: exe ? { path: exe, size: fs.statSync(exe).size } : null,
    wasm: wasm ? { path: wasm, size: fs.statSync(wasm).size } : null,
    active: exe ? 'exe' : wasm ? 'wasm' : 'none',
    platform: `${process.platform}-${process.arch}`,
  }
}

/* ============================== exe 后端 ============================== */

/**
 * exe 对话池。
 * gcsim 每次启动要 ~150ms（进程创建 + 配置解析），多迭代在单进程内完成，
 * 所以这里不做进程常驻，只限制并发（避免 4 人队 × 多次迭代把 CPU 打满）。
 */
let _running = 0
const MAX_CONCURRENT = Math.max(1, Math.min(4, os.cpus().length - 1))

/**
 * 用 exe 跑一次模拟。
 *
 * @param {string} script gcsim 配置文本
 * @param {Object} opts {iterations, workers, timeoutMs}
 * @returns {Promise<{stats, characterDetails, raw} | {error}>}
 */
export async function runExe (script, opts = {}) {
  const exe = findExe()
  if (!exe) return { error: `未找到 gcsim 二进制（${process.platform === 'win32' ? 'bin/gcsim.exe' : 'bin/gcsim'}）` }

  const { iterations = 1, timeoutMs = 180_000 } = opts

  // 并发闸门
  while (_running >= MAX_CONCURRENT) {
    await new Promise(r => setTimeout(r, 50))
  }
  _running++

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gcsim-'))
  const cfgFile = path.join(tmpDir, 'config.txt')
  const outFile = path.join(tmpDir, 'result.json')

  try {
    fs.writeFileSync(cfgFile, script, 'utf8')

    const args = ['-c', cfgFile, '-out', outFile]
    const sampleFile = path.join(tmpDir, 'sample.json')
    if (opts.sample) args.push('-sample', sampleFile)
    const result = await new Promise((resolve) => {
      const child = spawn(exe, args, { cwd: tmpDir, windowsHide: true })
      let stdout = ''
      let stderr = ''
      let killed = false
      const timer = setTimeout(() => {
        killed = true
        try { child.kill('SIGKILL') } catch { /* 忽略 */ }
      }, timeoutMs)

      child.stdout?.on('data', d => { stdout += d.toString() })
      child.stderr?.on('data', d => { stderr += d.toString() })
      child.on('error', err => {
        clearTimeout(timer)
        resolve({ ok: false, error: `启动失败：${err.message}` })
      })
      child.on('close', code => {
        clearTimeout(timer)
        if (killed) return resolve({ ok: false, error: `超时（${timeoutMs}ms）` })
        resolve({ ok: code === 0, code, stdout, stderr })
      })
    })

    if (!result.ok) {
      // gcsim 的校验错误走 stderr / stdout
      const msg = (result.stderr || result.stdout || result.error || '').trim()
      return { error: cleanGcsimError(msg) || `exe 退出码 ${result.code}` }
    }

    // 读导出 JSON
    if (!fs.existsSync(outFile)) {
      return { error: 'exe 未产出结果文件', stdout: result.stdout.slice(0, 500) }
    }
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(outFile, 'utf8'))
    } catch (err) {
      return { error: `结果 JSON 解析失败：${err.message}` }
    }

    const normalized = normalizeResult(raw)
    if (opts.sample && fs.existsSync(sampleFile)) {
      try {
        const { logs } = JSON.parse(fs.readFileSync(sampleFile, 'utf8'))
        if (Array.isArray(logs)) normalized.sampleLogs = logs
      } catch { /* 采样失败不丢弃统计结果 */ }
    }
    return normalized
  } finally {
    _running--
    // 清理临时目录（失败不影响主流程）
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

/** 把 gcsim 的报错文本压成一行可读信息 */
function cleanGcsimError (msg) {
  const s = String(msg || '')
  const m = /validate:\s*(.+)/i.exec(s)
  if (m) return `配置校验失败：${m[1].trim()}`
  const line = s.split('\n').map(x => x.trim()).filter(Boolean).find(x => /error|invalid|unrecognized|expecting/i.test(x))
  return line ? line.slice(0, 200) : s.split('\n')[0]?.slice(0, 200) || ''
}

/**
 * 把 exe / wasm 的结果统一成插件内部格式。
 * 两者结构同源，字段名一致；这里只做「提取常用字段」这一层薄适配。
 */
/** gcsim 的 warnings 可能是数组、对象（{msg: count}）或字符串，统一成字符串数组 */
export function toWarnList (w) {
  if (!w) return []
  if (Array.isArray(w)) return w.map(String)
  if (typeof w === 'string') return [w]
  if (typeof w === 'object') {
    const out = []
    for (const [k, v] of Object.entries(w)) out.push(v && v !== 1 ? `${k}（×${v}）` : k)
    return out
  }
  return []
}

export function normalizeResult (raw) {
  const st = raw?.statistics || {}
  const pick = k => (st[k] && typeof st[k] === 'object' ? st[k] : null)

  // 注意：这里把 statistics 的**全部原始字段**也展开进 stats。
  // 上层（axis-gcsim.js）依赖 character_dps / source_dps / source_damage_instances
  // / dps_by_element 等 snake_case 字段，只保留几个高层字段会导致它读不到而崩。
  const stats = {
    ...st,
    iterations: st.iterations,
    duration: pick('duration'),
    dps: pick('dps'),
    totalDamage: pick('total_damage'),
    rps: pick('rps'),
    eps: pick('eps'),
    hps: pick('hps'),
    // 原始字段（供 axis-gcsim 等下游直接使用）
    total_damage: st.total_damage,
    character_dps: Array.isArray(st.character_dps) ? st.character_dps : [],
    source_dps: Array.isArray(st.source_dps) ? st.source_dps : [],
    source_damage_instances: Array.isArray(st.source_damage_instances) ? st.source_damage_instances : [],
    dps_by_element: Array.isArray(st.dps_by_element) ? st.dps_by_element : [],
    dps_by_target: Array.isArray(st.dps_by_target) ? st.dps_by_target : [],
    // gcsim 的 warnings 是 {消息: 次数} 对象，必须转数组（下游会展开）
    warnings: toWarnList(st.warnings),
    failed_actions: Array.isArray(st.failed_actions) ? st.failed_actions : [],
    failedActions: Array.isArray(st.failed_actions) ? st.failed_actions : [],
  }

  const charDps = stats.character_dps
  const dpsByElement = stats.dps_by_element
  const srcDps = stats.source_dps
  const srcInst = stats.source_damage_instances

  const characters = (raw?.character_details || []).map((c, i) => ({
    name: c.name,
    element: c.element,
    level: c.level,
    weapon: c.weapon?.name || c.weapon,
    talents: c.talents,
    stats: c.stats,
    dps: charDps[i] || null,
    dpsByElement: dpsByElement[i]?.elements || null,
    sources: srcDps[i]?.sources || null,
    sourceInstances: srcInst[i]?.sources || null,
    snapshot: c.snapshot,
  }))

  return {
    stats,
    characters,
    energySettings: raw?.energy_settings,
    simulatorSettings: raw?.simulator_settings,
    version: raw?.sim_version,
    buildDate: raw?.build_date,
    raw,
  }
}

/* ============================== WASM 后端 ============================== */

let _wasm = null
let _wasmErr = null
let _wasmErrAt = 0
const WASM_RETRY_MS = 30_000

/** 懒加载 WASM 引擎 */
export async function getWasm () {
  if (_wasm) return _wasm
  if (_wasmErr && Date.now() - _wasmErrAt < WASM_RETRY_MS) return null
  if (!findWasm()) {
    _wasmErr = new Error('未找到 bin/main.wasm')
    _wasmErrAt = Date.now()
    return null
  }
  try {
    const mod = await import(pathToFileURL(path.join(PLUGIN_ROOT, 'model/gcsim.js')).href)
    _wasm = await mod.Gcsim.create()
    _wasmErr = null
    return _wasm
  } catch (err) {
    _wasmErr = err
    _wasmErrAt = Date.now()
    log()?.warn?.(`[gcsim] WASM 加载失败：${err.message}`)
    return null
  }
}

/** 释放 WASM（空闲回收） */
export async function disposeWasm () {
  if (!_wasm) return
  try { await _wasm.close?.() } catch { /* 忽略 */ }
  _wasm = null
}

/* ============================== 统一入口 ============================== */

/**
 * 跑一次模拟（单次或内部多迭代）。
 * 自动选后端：exe 优先，失败/缺失回退 wasm。
 *
 * @param {string} script 已 rewriteOptions / applyStartEnergy 的脚本
 * @param {Object} opts {iterations, workers, timeoutMs, prefer: 'auto'|'exe'|'wasm'}
 * @returns {Promise<Object>} normalizeResult 格式，或 {error}
 */
export async function runEngine (script, opts = {}) {
  const prefer = opts.prefer || 'auto'
  const errors = []

  // ① exe
  if (prefer !== 'wasm') {
    const exe = findExe()
    if (exe) {
      const r = await runExe(script, { iterations: opts.iterations, timeoutMs: opts.timeoutMs, sample: opts.sample })
      if (!r.error) return { ...r, backend: 'exe' }
      errors.push(`exe: ${r.error}`)
      log()?.warn?.(`[gcsim] exe 失败，尝试回退 WASM：${r.error}`)
    } else {
      errors.push(`exe: 未找到 ${process.platform === 'win32' ? 'bin/gcsim.exe' : 'bin/gcsim'}`)
    }
  }

  // ② wasm 兜底
  if (prefer !== 'exe') {
    const sim = await getWasm()
    if (sim) {
      try {
        const v = sim.validate(script)
        if (v?.error) return { error: `配置校验失败：${v.error}`, backend: 'wasm', errors }
        const r = sim.run(script)
        if (r?.error) return { error: `运行失败：${r.error}`, backend: 'wasm', errors }
        // WASM 的返回已是解码后的结构（与 exe JSON 同源）
        return { ...normalizeResult(r), backend: 'wasm', errors }
      } catch (err) {
        errors.push(`wasm: ${err.message}`)
      }
    } else {
      errors.push('wasm: 未找到 bin/main.wasm 或加载失败')
    }
  }

  return { error: `无可用 gcsim 引擎（${errors.join('；')}）`, errors }
}

/**
 * 某角色是否被当前可用引擎支持。
 * exe 无法静态枚举角色，改用「已知不支持清单」的反向判断；
 * wasm 仍读 data/gcsim-supported.json。
 */
let _exeUnsupported = null
/** WASM 已知不支持的角色（实测确认，v2.50 之前的构建） */
const WASM_MISSING = new Set([]) // 打过 nukvah 14 个补丁的 wasm 支持全部角色（旧值: sandrone/nefer/linnea/brunei/alyosha/durinthephilosopher/vodyanitsa/kachina/lohen/vesna/anastasya/danica/mitya/valeriy）

// 各 exe 版本支持的角色清单（gcsim 官方 tag → 版本支持的 kirara-sim 角色）。
// 背景：CHAR_MAP 把 kirara-sim 的 6 个角色（卡齐娜/奈芙尔/莉奈娅/洛恩/沃雅妮莎/薇斯纳）
// 也映射了 gcsim 名，但主线 exe 只有部分版本支持它们：
//   v2.51.0：只支持 vodyanitsa（sandrone 也在 v2.51 已实装）
//   v2.52.0/2.52.1：新增 Linnea（#2596/#3304）
// 用 exe `-version` 返回的 git hash 精确匹配，避免 canRun 误报 true
// 导致整轴路径报 `expecting ; ... got char` 这种难懂错误（会静默回退 miao）。
// 未知版本（hash 不在表里）→ 按「全部可试」处理（保守，靠实跑失败来兜底）。
const EXE_TAG_HASHES = {
  '346047506e6499fcf4971c62d6428d54a6e22192': 'v2.51.0',
  '126e6e60944585b301ddc5cc02376c84b12d835d': 'v2.52.0',
  'f562f01bdb2e4caadcf0ce70faf0a0a03aa79a3b': 'v2.52.1',
  '2e76a50406c4dcdd3042750c06b86c5d069a6bc4': 'v2.52.1+patched',
}
// 该版本 exe 不支持的 gcsim 名字（主线 + kirara-sim 尚未合入的）
const EXE_VERSION_MISSING = {
  'v2.51.0': new Set(['kachina', 'nefer', 'linnea', 'lohen', 'vesna', 'anastasya', 'danica', 'mitya', 'valeriy']),
  'v2.52.0': new Set(['kachina', 'nefer', 'lohen', 'vesna', 'anastasya', 'danica', 'mitya', 'valeriy']),
  'v2.52.1': new Set(['kachina', 'nefer', 'lohen', 'vesna', 'anastasya', 'danica', 'mitya', 'valeriy']),
  'v2.52.1+patched': new Set([]),
}
let _exeVersion = undefined   // undefined=未检测，null=未知，string=版本
let _exeVersionAt = 0
const EXE_VERSION_TTL = 600_000

/** 检测 exe 版本（`-version` 输出 git hash → tag），带缓存 */
function detectExeVersion (exePath) {
  const now = Date.now()
  if (_exeVersion !== undefined && now - _exeVersionAt < EXE_VERSION_TTL) return _exeVersion
  try {
    const r = spawnSync(exePath, ['-version'], { timeout: 5000, windowsHide: true })
    const hash = String(r.stdout || '').trim().split(/\s+/)[0]
    _exeVersion = EXE_TAG_HASHES[hash] || null
    _exeVersionAt = now
  } catch (_) {
    _exeVersion = null
    _exeVersionAt = now
  }
  return _exeVersion
}

export async function canRun (gcsimName, opts = {}) {
  const name = String(gcsimName || '').toLowerCase()
  if (!name) return false
  const prefer = opts.prefer || 'auto'

  if (prefer !== 'wasm' && findExe()) {
    // exe 支持面更广：只要不在已知缺失清单就认为可以试
    if (_exeUnsupported && _exeUnsupported.has(name)) return false
    // 按 exe 版本精确判定 kirara-sim 角色支持情况
    const ver = detectExeVersion(findExe())
    if (ver && EXE_VERSION_MISSING[ver]?.has(name)) return false
    return true
  }

  if (prefer !== 'exe') {
    if (WASM_MISSING.has(name)) return false
    try {
      const f = path.join(PLUGIN_ROOT, 'data/gcsim-supported.json')
      const set = new Set(JSON.parse(fs.readFileSync(f, 'utf8')))
      return set.has(name)
    } catch { return false }
  }
  return false
}

/** 借一次实际运行来标记某个角色在 exe 里跑不了（自学习） */
export function markExeUnsupported (gcsimName) {
  if (!_exeUnsupported) _exeUnsupported = new Set()
  _exeUnsupported.add(String(gcsimName || '').toLowerCase())
}

export default {
  findExe, findWasm, engineStatus,
  runExe, runEngine, getWasm, disposeWasm,
  normalizeResult, canRun, markExeUnsupported,
}
