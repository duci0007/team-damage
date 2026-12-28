/**
 * gcsim 引擎适配层 — 统一 exe 子进程与 WASM 两种后端
 *
 * ── 为什么要有这一层 ──────────────────────────────────────
 * 自动模式优先使用原生二进制；强制后端只运行所选引擎。
 * 两种后端都输出迭代聚合结果，角色支持由安装文件与版本决定。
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
 *   config.gcsim.backend      auto | exe | wasm（默认 auto）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assetName, localName, nativeIssue } from './gcsim-fetch.js'

const _dir = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.join(_dir, '..')
const BIN_DIR = path.join(PLUGIN_ROOT, 'bin')

const log = () => globalThis.logger

/* ============================== 平台与二进制探测 ============================== */

let preferred = 'auto'
let defaultTimeoutMs = 180_000

/** 由插件配置加载和热更新入口调用，候选、复验和正式模拟共用同一策略。 */
export function configureEngine ({ backend, timeoutSec } = {}) {
  preferred = ['exe', 'wasm'].includes(backend) ? backend : 'auto'
  const seconds = Number(timeoutSec)
  defaultTimeoutMs = Number.isFinite(seconds) && seconds > 0 ? Math.min(600, seconds) * 1000 : 180_000
}

function exeCandidates () {
  return [localName(), assetName()].filter(Boolean)
}

const fileChecks = new Map()
function checkExe (file, stat) {
  const cached = fileChecks.get(file)
  if (cached?.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.issue
  const issue = nativeIssue(file)
  fileChecks.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, issue })
  return issue
}

/** 找到可用的 exe 路径（不存在返回 null） */
export function findExe () {
  for (const name of exeCandidates()) {
    const p = path.join(BIN_DIR, name)
    try {
      const stat = fs.statSync(p, { throwIfNoEntry: false })
      if (!stat || checkExe(p, stat)) continue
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
export function engineStatus ({ prefer = preferred } = {}) {
  const exe = findExe()
  const wasm = findWasm()
  const active = prefer !== 'wasm' && exe ? 'exe' : prefer !== 'exe' && wasm ? 'wasm' : 'none'
  return {
    exe: exe ? { path: exe, size: fs.statSync(exe).size } : null,
    wasm: wasm ? { path: wasm, size: fs.statSync(wasm).size } : null,
    active, prefer, version: active === 'exe' ? detectExeVersion(exe) : null,
    platform: process.platform + '-' + process.arch,
  }
}

function nativeHint () {
  for (const file of exeCandidates()) {
    const bin = path.join(BIN_DIR, file)
    if (fs.existsSync(bin)) return 'bin/' + file + '：' + nativeIssue(bin)
  }
  return '未找到 bin/' + localName() + '（' + process.platform + '-' + process.arch + '）'
}

export function engineIssue ({ prefer = preferred } = {}) {
  if (prefer !== 'wasm' && findExe()) return ''
  if (prefer !== 'exe' && findWasm()) return ''
  if (prefer === 'wasm') return '强制 WASM 但缺少 bin/main.wasm；请安装 WASM 或改用自动后端。'
  if (prefer === 'exe') return '强制原生后端：' + nativeHint() + '；请检查引擎下载或手动安装。'
  return nativeHint() + '，也缺少 bin/main.wasm；请确认引擎已下载。'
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

  const { timeoutMs = defaultTimeoutMs } = opts

  // 并发闸门
  while (_running >= MAX_CONCURRENT) {
    await new Promise(r => setTimeout(r, 50))
  }
  _running++

  let tmpDir
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gcsim-'))
    const cfgFile = path.join(tmpDir, 'config.txt')
    const outFile = path.join(tmpDir, 'result.json')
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
    if (!Number.isFinite(normalized.stats?.dps?.mean) || !Number.isFinite(normalized.stats?.total_damage?.mean)) return { error: '引擎返回缺少统计字段的结果，请检查 gcsim 版本' }
    return normalized
  } catch (err) {
    return { error: '原生模拟失败：' + err.message }
  } finally {
    _running--
    // 清理临时目录（失败不影响主流程）
    if (tmpDir) try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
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
    for (const [k, v] of Object.entries(w)) {
      if (v === false || v === 0) continue
      out.push(typeof v === 'number' && v > 1 ? k + '（×' + v + '）' : k)
    }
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
let _creating = null
let _pending = 0
let _queue = Promise.resolve()
const WASM_RETRY_MS = 30_000

export async function getWasm () {
  if (_wasm) return _wasm
  if (_creating) return _creating
  if (!findWasm()) return null
  if (_wasmErr && Date.now() - _wasmErrAt < WASM_RETRY_MS) return null
  _creating = (async () => {
    try {
      const mod = await import(pathToFileURL(path.join(PLUGIN_ROOT, 'model/gcsim.js')).href)
      _wasm = await mod.Gcsim.create()
      _wasmErr = null
      return _wasm
    } catch (err) {
      _wasmErr = err
      _wasmErrAt = Date.now()
      log()?.warn?.('[gcsim] WASM 加载失败：' + err.message)
      return null
    } finally { _creating = null }
  })()
  return _creating
}

export async function disposeWasm () {
  if (!_wasm || _pending || _creating) return
  try { _wasm.dispose?.() } catch { /* 已释放 */ }
  _wasm = null
}

// WASM 聚合器属于实例而非单次请求。runIterations 会主动让出事件循环，
// 因此必须串行运行，避免两个并发群聊请求共用同一个聚合器。
async function runWasm (script, opts) {
  const before = _queue
  let release
  _queue = new Promise(done => { release = done })
  _pending++
  try {
    await before
    const sim = await getWasm()
    if (!sim) return { error: _wasmErr?.message || '未找到 bin/main.wasm' }
    const requested = opts.iterations ?? /\biteration\s*=\s*(\d+)/.exec(script)?.[1]
    const iterations = Math.max(1, Math.min(2000, Math.trunc(Number(requested) || 1)))
    // run() 只给单次伤害摘要，不包含 statistics；必须取聚合器 flush 的结果。
    const r = await sim.runIterations(script, { iterations })
    if (r.error) return { error: r.error }
    const out = normalizeResult(r.result)
    if (!Number.isFinite(out.stats?.dps?.mean) || !Number.isFinite(out.stats?.total_damage?.mean)) return { error: '聚合结果缺少伤害统计' }
    out.failedIterations = r.failedIterations
    out.stats.warnings.push(...(r.warnings || []))
    if (opts.sample) {
      try {
        const sample = sim.sample(script, 1)
        if (Array.isArray(sample?.logs)) out.sampleLogs = sample.logs
      } catch { /* 取样失败不丢弃统计结果 */ }
    }
    return out
  } catch (err) {
    return { error: err.message }
  } finally {
    _pending--
    release()
  }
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
  const prefer = opts.prefer || preferred
  const errors = []
  if (prefer !== 'wasm') {
    if (findExe()) {
      const r = await runExe(script, opts)
      if (!r.error) return { ...r, backend: 'exe' }
      errors.push('exe: ' + r.error)
      if (prefer !== 'exe' && findWasm()) log()?.warn?.('[gcsim] 原生模拟失败，尝试 WASM：' + r.error)
    } else errors.push('exe: ' + nativeHint())
  }
  if (prefer !== 'exe') {
    const r = await runWasm(script, opts)
    if (!r.error) return { ...r, backend: 'wasm', errors }
    errors.push('wasm: ' + r.error)
  }
  return { error: 'gcsim 模拟失败（' + errors.join('；') + '）', errors }
}

/**
 * 某角色是否被当前可用引擎支持。
 * exe 无法静态枚举角色，改用「已知不支持清单」的反向判断；
 * wasm 仍读 data/gcsim-supported.json。
 */
let _exeUnsupported = null
let wasmSupport = null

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
let _exeStamp = ''
let _exeVersionAt = 0
const EXE_VERSION_TTL = 600_000

/** 检测 exe 版本（`-version` 输出 git hash → tag），带缓存 */
function detectExeVersion (exePath) {
  const now = Date.now()
  const stamp = exePath + ':' + fs.statSync(exePath).mtimeMs
  if (_exeVersion !== undefined && _exeStamp === stamp && now - _exeVersionAt < EXE_VERSION_TTL) return _exeVersion
  if (stamp !== _exeStamp) _exeUnsupported = null
  _exeStamp = stamp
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
  const prefer = opts.prefer || preferred
  const exe = prefer !== 'wasm' && findExe()
  if (exe) {
    const ver = detectExeVersion(exe)
    if (!_exeUnsupported?.has(name) && !EXE_VERSION_MISSING[ver]?.has(name)) return true
  }
  // 清单是角色映射，不代表本机已安装 WASM；强制原生时也不能借用该清单。
  if (prefer === 'exe' || !findWasm()) return false
  if (!wasmSupport) {
    const file = path.join(PLUGIN_ROOT, 'data/gcsim-supported.json')
    try { wasmSupport = new Set(JSON.parse(fs.readFileSync(file, 'utf8'))) }
    catch (err) { throw new Error('读取 gcsim-supported.json 失败：' + err.message) }
  }
  return wasmSupport.has(name)
}

/** 借一次实际运行来标记某个角色在 exe 里跑不了（自学习） */
export function markExeUnsupported (gcsimName) {
  if (!_exeUnsupported) _exeUnsupported = new Set()
  _exeUnsupported.add(String(gcsimName || '').toLowerCase())
}

export default {
  configureEngine, engineIssue, findExe, findWasm, engineStatus,
  runExe, runEngine, getWasm, disposeWasm,
  normalizeResult, canRun, markExeUnsupported,
}
