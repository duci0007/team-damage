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
 *   bin/bundled/            随插件分发的原生与 WASM 程序，首次使用时核对摘要。
 *   bin/gcsim(.exe)、bin/main.wasm  仅兼容没有对应内置文件的旧安装。
 *   config.gcsim.backend      auto | exe | wasm（默认 auto）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Gcsim } from './gcsim.js'
import { assetName, localName, localFile, nativeIssue, probeVersion, verifyBundled } from './gcsim-local.js'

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
  const platform = process.platform + '-' + process.arch
  const file = localFile('gcsim-' + platform + (process.platform === 'win32' ? '.exe' : ''), localName())
  return path.dirname(file) !== BIN_DIR ? [path.relative(BIN_DIR, file)] : [localName(), assetName()].filter(Boolean)
}

const fileChecks = new Map()
function checkExe (file) {
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat) return { issue: '文件不存在' }
    const stamp = [file, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
    const cached = fileChecks.get(file)
    if (cached?.stamp === stamp) return cached
    const result = { stamp, issue: nativeIssue(file), version: null }
    if (!result.issue) {
      verifyBundled(file)
      if (process.platform !== 'win32') {
        try { fs.accessSync(file, fs.constants.X_OK) } catch { fs.chmodSync(file, 0o755) }
      }
      const probe = probeVersion(file)
      result.issue = probe.issue
      result.version = EXE_TAG_HASHES[probe.hash] || null
    }
    fileChecks.set(file, result)
    return result
  } catch (err) { return { issue: err.message } }
}

/** 找到可用原生程序；更换文件后重新识别版本和角色支持。 */
export function findExe () {
  for (const name of exeCandidates()) {
    const file = path.join(BIN_DIR, name)
    const info = checkExe(file)
    if (info.issue) continue
    return file
  }
  return null
}

/** 失败冷却仅针对同一份 WASM 和 Go 加载器；换文件后立即重试。 */
export function wasmIssue () {
  const { issue, stamp } = Gcsim.installation()
  if (issue) return issue
  if (_wasmErr && _wasmStamp === stamp && Date.now() - _wasmErrAt < WASM_RETRY_MS) return _wasmErr.message
  return ''
}

export function findWasm () {
  return wasmIssue() ? null : Gcsim.installation().file
}

function fileInfo (file) {
  if (!file) return null
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  return stat ? { path: file, size: stat.size, mtimeMs: stat.mtimeMs } : null
}

/** 引擎状态（启动打印 / 帮助页 / 校准指纹） */
export function engineStatus ({ prefer = preferred } = {}) {
  const exe = prefer === 'wasm' ? null : fileInfo(findExe())
  const wasm = exe || prefer === 'exe' ? null : fileInfo(findWasm())
  const active = prefer !== 'wasm' && exe ? 'exe' : prefer !== 'exe' && wasm ? 'wasm' : 'none'
  return {
    exe, wasm, active, prefer,
    version: active === 'exe' ? fileChecks.get(exe.path)?.version : null,
    platform: process.platform + '-' + process.arch,
  }
}

function nativeHint () {
  for (const file of exeCandidates()) {
    const bin = path.join(BIN_DIR, file)
    if (fs.existsSync(bin)) return 'bin/' + file + '：' + checkExe(bin).issue
  }
  return '未找到 bin/' + localName() + ' 或对应内置原生程序（' + process.platform + '-' + process.arch + '）'
}

export function engineIssue ({ prefer = preferred } = {}) {
  if (prefer !== 'wasm' && findExe()) return ''
  if (prefer !== 'exe' && findWasm()) return ''
  if (prefer === 'wasm') return '强制 WASM：' + wasmIssue() + '；请检查 WASM 安装或改用自动后端。'
  if (prefer === 'exe') return '强制原生后端：' + nativeHint() + '；请检查本地程序与系统架构。'
  return nativeHint() + '；WASM：' + wasmIssue() + '。'
}

/* ============================== exe 后端 ============================== */

/**
 * exe 对话池。
 * gcsim 每次启动要 ~150ms（进程创建 + 配置解析），多迭代在单进程内完成，
 * 所以这里不做进程常驻，只限制并发（避免 4 人队 × 多次迭代把 CPU 打满）。
 */
let _running = 0
const MAX_CONCURRENT = Math.max(1, Math.min(4, os.cpus().length - 1))
// 等待者队列：槽位释放时立即唤醒下一个，避免轮询 50ms 造成无谓延迟。
const _waiters = []

/**
 * 用 exe 跑一次模拟。
 *
 * @param {string} script gcsim 配置文本
 * @param {Object} opts {iterations, workers, timeoutMs}
 * @returns {Promise<{stats, characterDetails, raw} | {error}>}
 */
export async function runExe (script, opts = {}) {
  const exe = findExe()
  if (!exe) return { error: nativeHint() }

  const { timeoutMs = defaultTimeoutMs } = opts

  // 并发闸门
  while (_running >= MAX_CONCURRENT) {
    await new Promise(resolve => _waiters.push(resolve))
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
    if (_waiters.length) _waiters.shift()()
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
let _wasmStamp
let _wasmErr = null
let _wasmErrAt = 0
let _creating = null
let _pending = 0
let _queue = Promise.resolve()
const WASM_RETRY_MS = 30_000

export async function getWasm () {
  if (_creating) return _creating
  if (wasmIssue()) return null
  const { stamp } = Gcsim.installation()
  if (_wasm && _wasmStamp === stamp) return _wasm
  if (_wasm) {
    try { _wasm.dispose?.() } catch { /* 已释放 */ }
    _wasm = null
  }
  _wasmStamp = stamp
  _creating = (async () => {
    try {
      _wasm = await Gcsim.create()
      _wasmErr = null
      return _wasm
    } catch (err) {
      _wasmErr = err
      _wasmErrAt = Date.now()
      log()?.warn?.('[模拟引擎] 网页汇编引擎加载失败：' + err.message)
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
export async function withWasm (fn) {
  const before = _queue
  let release
  _queue = new Promise(done => { release = done })
  _pending++
  try {
    await before
    const sim = await getWasm()
    if (!sim) throw new Error(wasmIssue() || 'WASM 初始化失败')
    return await fn(sim)
  } finally {
    _pending--
    release()
  }
}

async function runWasm (script, opts) {
  return withWasm(async sim => {
    const requested = opts.iterations ?? /\biteration\s*=\s*(\d+)/.exec(script)?.[1]
    const iterations = Math.max(1, Math.min(2000, Math.trunc(Number(requested) || 1)))
    // run() 只给单次伤害摘要，不包含 statistics；必须取聚合器 flush 的结果。
    const r = await sim.runIterations(script, { iterations })
    if (r.error) return { error: r.error }
    const out = normalizeResult(r.result)
    if (!Number.isFinite(out.stats?.dps?.mean) || !Number.isFinite(out.stats?.total_damage?.mean)) return { error: '聚合结果缺少伤害统计' }
    if (opts.sample) {
      try {
        const sample = sim.sample(script, 1)
        if (Array.isArray(sample?.logs)) out.sampleLogs = sample.logs
      } catch { /* 取样失败不丢弃统计结果 */ }
    }
    return out
  }).catch(err => ({ error: err.message }))
}

/* ============================== 统一入口 ============================== */

/**
 * 跑一次模拟（单次或内部多迭代）。
 * 一次模拟只用一个后端，原生运行错误不再触发第二次模拟。
 *
 * @param {string} script 已 rewriteOptions / applyStartEnergy 的脚本
 * @param {Object} opts {iterations, workers, timeoutMs, prefer: 'auto'|'exe'|'wasm'}
 * @returns {Promise<Object>} normalizeResult 格式，或 {error}
 */
export async function runEngine (script, opts = {}) {
  const prefer = opts.prefer || preferred
  const { active } = engineStatus({ prefer })
  if (active === 'none') return { error: engineIssue({ prefer }) }
  const result = await (active === 'exe' ? runExe : runWasm)(script, opts)
  if (result.error) return { error: 'gcsim ' + active + ' 模拟失败：' + result.error, backend: active }
  return { ...result, backend: active }
}

/**
 * 某角色是否被当前可用引擎支持。
 * exe 无法静态枚举角色，改用「已知不支持清单」的反向判断；
 * wasm 仍读 data/gcsim-supported.json。
 */
let wasmSupport = null

// 各 exe 版本支持的角色清单（gcsim 官方 tag → 版本支持的 kirara-sim 角色）。
// 背景：CHAR_MAP 把 kirara-sim 的 6 个角色（卡齐娜/奈芙尔/莉奈娅/洛恩/沃雅妮莎/薇斯纳）
// 也映射了 gcsim 名，但主线 exe 只有部分版本支持它们：
//   v2.51.0：只支持 vodyanitsa（sandrone 也在 v2.51 已实装）
//   v2.52.0/2.52.1：新增 Linnea（#2596/#3304）
// 用 exe `-version` 返回的 git hash 精确匹配，避免 canRun 误报 true
// 导致整轴路径报 `expecting ; ... got char` 这种难懂错误。
// 未知版本（hash 不在表里）→ 按「全部可试」处理（保守，靠实跑失败来兜底）。
const EXE_TAG_HASHES = {
  'c01c214493525cce1daebdf6baf077b6c8ae08c4': 'cc50429+patches-22',
  'b1ab0d7fcf1c4f23b93d1e21f7b633348c632190': 'cc50429+patches-21',
  'bd96e1a4180769e946ffac71f02a3b44dc645908': 'cc50429+patches-20',
  '9fefb646e430872050316d311b417381b346c5ae': 'cc50429+patches-19',
  '998af9612aa92bcefd4b6ff2abbae313c63532de': 'cc50429+patches-18',
  '8c0837cf7a148e958ee03c4fff707f32856fec7f': 'cc50429+patches-17',
  '1986a528e996f527a3a26dcc77135bff508b609a': 'cc50429+patches-16',
  '977c793e73c5073d3c5bd8ca87a48c9576b4a2e7': 'cc50429+patches-15',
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
export async function canRun (gcsimName, opts = {}) {
  const name = String(gcsimName || '').toLowerCase()
  if (!name) return false
  const prefer = opts.prefer || preferred
  const exe = prefer !== 'wasm' && findExe()
  if (exe) {
    const ver = fileChecks.get(exe)?.version
    return !EXE_VERSION_MISSING[ver]?.has(name)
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

export default {
  configureEngine, engineIssue, findExe, findWasm, engineStatus,
  runExe, runEngine, getWasm, disposeWasm,
  normalizeResult, canRun,
}
