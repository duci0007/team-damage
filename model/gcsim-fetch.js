/**
 * gcsim 二进制自动获取 — 让 GitHub 用户零手工步骤跑起来
 *
 * ── 为什么要自动下载 ─────────────────────────────────────
 * gcsim 的 exe 有 37MB、wasm 44MB，都不适合进 git 仓库：
 *   - GitHub 单文件限制 100MB，且每次 clone 都要拉几十 MB
 *   - 二进制随平台不同（win/linux/darwin × amd64/arm64）
 * 所以采用「仓库只放代码 + Release 放二进制 + 首次运行自动下载」的常见做法。
 *
 * ── 下载源（按顺序尝试）──────────────────────────────────
 *   1) process.env.GCSIM_EXE_URL        自建镜像/内网
 *   2) 配置 config.gcsim.downloadUrl     用户自定义
 *   3) gcsim 官方 Release 及镜像
 *
 * ── 国内网络 ─────────────────────────────────────────────
 * GitHub Release 直连常不通（实测本机 0 字节），自动加镜像前缀重试：
 *   ghproxy.net / gh-proxy.com
 *
 * ── 没网 / 下载失败怎么办 ────────────────────────────────
 * 不阻塞启动：失败时返回原因，由整轴引擎策略决定是否允许 miao 近似。
 */

import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const _dir = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.join(_dir, '..')
const BIN_DIR = path.join(PLUGIN_ROOT, 'bin')

const log = () => globalThis.logger

/** gcsim 版本。
 * 当前本机二进制是 **v2.52.1 + nukvah 14 个补丁** 的自编译构建（commit cc50429 + patches）：
 *   新增角色：anastasya 安娜丝塔夏 / danica 达妮卡 / mitya 米提亚 / valeriy 瓦列里 /
 *             kachina 卡齐娜 / nefer 奈芙尔 / lohen 洛恩 / vesna 薇斯纳 / linnea 莉奈娅 / vodyanitsa 沃雅妮莎
 *   另含 zibai 技能等级修复、venti hexerei、breezeborne 队伍增益等（补丁见 leghoste/nukvah tools/gcsim-patches）
 * 自动下载的官方 release 仍按 v2.52.1（不含补丁）；本地已编译版优先使用。 */
export const GCSIM_VERSION = 'v2.52.1'
// 随版本更新：GitHub releases/tags/v2.52.1 的 assets[].digest。
// 仅校验内置官方源及其镜像，不覆盖已安装的本地补丁版或管理员指定的自编译版本。
const OFFICIAL_DIGESTS = {
  gcsim_darwin_amd64: 'a0cf2ae74cc80f6ef8027fe38c90ffb7699ea582096786de109fdddb5bccec0b',
  gcsim_darwin_arm64: '87c71a668385045bbc82018226a1cd2e41793341c9add2bbf1cbef88f8607b47',
  gcsim_linux_amd64: '4791935c078e2db61735dac835305438af15258a82465a23b115faa073cd6025',
  gcsim_linux_arm64: '227e3442c798b3141ca8dccf6c35a229fb24922a14a842e326b098279d7c0fb3',
  'gcsim_windows_amd64.exe': '527c42d45b77d367e90916748138a5f742a96b3261296fd796833b6e55a4c44d',
  'gcsim_windows_arm64.exe': 'f21b4130a33809037e0e6406391e23721c77ad6f4b8b1238f04a8e4d44970d5d',
}

/** 当前平台对应的官方资产名 */
export function assetName (platform = process.platform, arch = process.arch) {
  const os = { win32: 'windows', darwin: 'darwin', linux: 'linux', android: 'linux' }[platform]
  const cpu = { arm64: 'arm64', x64: 'amd64' }[arch]
  if (!os || !cpu) return null
  return 'gcsim_' + os + '_' + cpu + (platform === 'win32' ? '.exe' : '')
}

/** 拒绝下载页、截断响应或其它平台的二进制，避免把错误文件当作已安装。 */
export function nativeIssue (file) {
  let fd
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size < 1_000_000) return '文件过小或不是普通文件'
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(64)
    if (fs.readSync(fd, head, 0, head.length, 0) !== head.length) return '文件头不完整'
    if (process.platform === 'win32') {
      const pe = Buffer.alloc(24)
      if (head.toString('ascii', 0, 2) !== 'MZ' || fs.readSync(fd, pe, 0, pe.length, head.readUInt32LE(60)) !== pe.length || pe.readUInt32LE(0) !== 0x4550) return '不是有效的 Windows 可执行文件'
      const machine = { x64: 0x8664, arm64: 0xaa64 }[process.arch]
      if (machine && pe.readUInt16LE(4) !== machine) return 'Windows 文件与 ' + process.arch + ' 架构不匹配'
      // 被截断的 PE 仍可能保留 MZ/PE 头，逐段检查原始数据所在区间。
      const count = pe.readUInt16LE(6)
      const table = head.readUInt32LE(60) + pe.length + pe.readUInt16LE(20)
      if (!count || count > 96 || table + count * 40 > stat.size) return 'PE 节表不完整'
      const sections = Buffer.alloc(count * 40)
      if (fs.readSync(fd, sections, 0, sections.length, table) !== sections.length) return 'PE 节表读取失败'
      for (let off = 0; off < sections.length; off += 40) {
        if (sections.readUInt32LE(off + 20) + sections.readUInt32LE(off + 16) > stat.size) return 'Windows 文件截断'
      }
    } else if (process.platform === 'darwin') {
      if (![0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(head.readUInt32BE(0))) return '不是有效的 macOS 二进制文件'
    } else if (process.platform === 'linux' || process.platform === 'android') {
      if (head.readUInt32BE(0) !== 0x7f454c46) return '不是有效的 Linux ELF 文件'
      if (head[4] === 2 && head[5] === 1) {
        const end = head.readBigUInt64LE(40) + BigInt(head.readUInt16LE(58) * head.readUInt16LE(60))
        if (end > BigInt(stat.size)) return 'Linux 文件截断'
      }
      const machine = { x64: 62, arm64: 183 }[process.arch]
      if (machine && head.readUInt16LE(18) !== machine) return 'ELF 文件与 ' + process.arch + ' 架构不匹配'
    }
    return ''
  } catch (err) { return err.code === 'ENOENT' ? '文件不存在' : err.message }
  finally { if (fd != null) fs.closeSync(fd) }
}

/** 本机应放置的本地文件名 */
export function localName () {
  return process.platform === 'win32' ? 'gcsim.exe' : 'gcsim'
}

/** GitHub 镜像前缀（按成功率排序：实测 ghproxy.net 可用） */
const MIRRORS = [
  '',                      // 直连
  'https://ghproxy.net/',  // 实测可用
  'https://gh-proxy.com/',
]

/**
 * 候选下载 URL 列表。
 * @param {string} [customUrl] 用户配置的地址
 */
export function candidateUrls (customUrl = '') {
  const asset = assetName()
  const official = `https://github.com/genshinsim/gcsim/releases/download/${GCSIM_VERSION}/${asset}`
  const urls = []

  const envUrl = process.env.GCSIM_EXE_URL
  if (envUrl) urls.push(envUrl)
  if (customUrl) urls.push(customUrl)
  if (!asset) return [...new Set(urls)]

  for (const m of MIRRORS) {
    urls.push(m ? `${m}${official}` : official)
  }
  return [...new Set(urls)]
}

/* ============================== 下载 ============================== */

/**
 * 流式下载到目标文件（先写 .part 再改名，避免半截文件被当成可用）。
 * @returns {Promise<{ok:boolean, size?:number, reason?:string}>}
 */
async function downloadTo (url, dest, { timeoutMs = 600_000, onProgress = null } = {}) {
  const official = assetName() && MIRRORS.some(prefix => url === prefix + 'https://github.com/genshinsim/gcsim/releases/download/' + GCSIM_VERSION + '/' + assetName())
  const digest = official ? createHash('sha256') : null
  const part = path.join(path.dirname(dest), 'gcsim_' + randomUUID() + (process.platform === 'win32' ? '.part.exe' : '.part'))
  let timer = null
  try {
    const ac = new AbortController()
    // 超时覆盖响应体传输；只保护 fetch 首部会让卡住的下载永久挂起。
    timer = setTimeout(() => ac.abort(), timeoutMs)
    const resp = await fetch(url, { signal: ac.signal, redirect: 'follow' })
    if (!resp.ok || resp.status === 206) {
      await resp.body?.cancel()
      return { ok: false, reason: 'HTTP ' + resp.status }
    }

    const total = Number(resp.headers.get('content-length') || 0)
    // content-length 过小说明拿到的是 HTML 错误页而不是二进制
    if (total > 0 && total < 1_000_000) {
      await resp.body?.cancel()
      return { ok: false, reason: `响应过小（${total} 字节，疑似错误页）` }
    }

    fs.mkdirSync(path.dirname(dest), { recursive: true })
    let received = 0
    let lastTick = 0
    if (!resp.body) return { ok: false, reason: '响应没有内容' }
    // pipeline 会处理写入背压与流错误，Transform 同时统计进度。
    const meter = new Transform({
      transform (chunk, _encoding, callback) {
        digest?.update(chunk)
        received += chunk.length
        if (onProgress && Date.now() - lastTick > 1000) {
          lastTick = Date.now()
          try { onProgress(received, total) } catch { /* 忽略 */ }
        }
        callback(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(resp.body), meter, fs.createWriteStream(part), { signal: ac.signal })
    const encoded = resp.headers.get('content-encoding')
    if (received < 1_000_000 || (total && (!encoded || encoded === 'identity') && received !== total)) {
      return { ok: false, reason: `下载不完整（仅 ${received} 字节）` }
    }

    if (digest && digest.digest('hex') !== OFFICIAL_DIGESTS[assetName()]) {
      return { ok: false, reason: '下载内容与官方发布摘要不符' }
    }
    const issue = nativeIssue(part)
    if (issue) return { ok: false, reason: issue }
    if (process.platform !== 'win32') fs.chmodSync(part, 0o755)
    const checked = await verifyBinary(part)
    if (!checked.ok) return { ok: false, reason: '下载后校验失败：' + checked.reason }
    fs.renameSync(part, dest)
    return { ok: true, size: received }
  } catch (err) {
    const msg = err.name === 'AbortError' ? `超时（${timeoutMs}ms）` : err.message
    return { ok: false, reason: msg }
  } finally {
    if (timer) clearTimeout(timer)
    try { fs.unlinkSync(part) } catch { /* 已改名或未写入 */ }
  }
}

/**
 * 确保 gcsim 二进制存在；不存在则尝试下载。
 *
 * @param {Object} [opts]
 * @param {string} [opts.customUrl]  用户自定义下载地址
 * @param {number} [opts.timeoutMs] 单个下载源的超时时间（含正文）
 * @param {boolean} [opts.force]      即使已存在也重新下载
 * @param {Function} [opts.onProgress] (received, total)
 * @returns {Promise<{ok:boolean, path?:string, size?:number, reason?:string, tried?:string[]}>}
 */
export async function ensureBinary (opts = {}) {
  const dest = path.join(BIN_DIR, localName())

  // 两种文件名都接受。已存在的程序只做结构与可执行性检查，
  // 不用官方摘要拒绝本地补丁构建；下载成功前绝不删改旧文件。
  if (!opts.force) {
    for (const name of [localName(), assetName()].filter(Boolean)) {
      const bin = path.join(BIN_DIR, name)
      if (nativeIssue(bin)) continue
      try {
        if (process.platform !== 'win32') {
          try { fs.accessSync(bin, fs.constants.X_OK) } catch { fs.chmodSync(bin, 0o755) }
        }
        const checked = await verifyBinary(bin)
        if (checked.ok) return { ok: true, path: bin, size: fs.statSync(bin).size, cached: true }
        log()?.warn?.('[gcsim] 本地程序验证失败：' + checked.reason)
      } catch (err) { log()?.warn?.('[gcsim] 本地程序不可用：' + err.message) }
    }
  }

  const tried = []
  const reasonList = []
  for (const url of candidateUrls(opts.customUrl)) {
    let source = '自定义源'
    try { source = new URL(url).host } catch { /* 不在日志中输出私有下载地址 */ }
    tried.push(source)
    log()?.info?.('[gcsim] 下载二进制：' + source)
    const r = await downloadTo(url, dest, { timeoutMs: opts.timeoutMs, onProgress: opts.onProgress })
    if (r.ok) {
      log()?.info?.(`[gcsim] 下载完成 ${(r.size / 1048576).toFixed(1)}MB → ${dest}`)
      return { ok: true, path: dest, size: r.size }
    }
    reasonList.push(`${source} → ${r.reason}`)
    log()?.warn?.(`[gcsim] 下载失败：${source} → ${r.reason}`)
  }

  return {
    ok: false,
    reason: reasonList.join('；') || '没有适配 ' + process.platform + '-' + process.arch + ' 的官方二进制',
    tried,
    manual: manualHint(),
  }
}

/** 手工下载提示（写进日志/帮助，让用户能自己救） */
export function manualHint () {
  const asset = assetName()
  const dest = path.join('plugins', 'team-damage', 'bin', localName())
  if (!asset) return '没有适配 ' + process.platform + '-' + process.arch + ' 的官方二进制，请手动放置兼容文件到 ' + dest + ' 或使用 bin/main.wasm。'
  const url = `https://github.com/genshinsim/gcsim/releases/download/${GCSIM_VERSION}/${asset}`
  return [
    `无法自动下载 gcsim 引擎，请手动执行：`,
    `  curl -fL -o "${dest}" "${url}"`,
    process.platform !== 'win32' ? `  chmod +x "${dest}"` : '',
    `或设置环境变量 GCSIM_EXE_URL 指向自建镜像。`,
  ].filter(Boolean).join('\n')
}

/* ============================== 验证 ============================== */

/** 发现已有引擎和安装前使用同一个探针，允许能正常打印版本的自编译构建。 */
export function probeVersion (file) {
  const r = spawnSync(file, ['-version'], { timeout: 5000, windowsHide: true, encoding: 'utf8' })
  if (r.error) return { issue: '原生程序无法启动：' + r.error.message }
  if (r.status !== 0) return { issue: '版本检测失败：' + (r.signal || '退出码 ' + r.status) }
  const hash = (r.stdout || '').trim().split(/\s+/)[0]
  return hash ? { hash, issue: '' } : { issue: '未返回原生引擎版本' }
}

/**
 * 跑一个最小脚本验证二进制真的能执行（架构错/损坏会在这一步暴露）。
 * @returns {Promise<{ok:boolean, version?:string, reason?:string}>}
 */
export async function verifyBinary (binPath) {
  const version = probeVersion(binPath)
  if (version.issue) return { ok: false, reason: version.issue }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gcsim-verify-'))
  const cfg = path.join(tmp, 'c.txt')
  fs.writeFileSync(cfg, [
    'options iteration=1 duration=3 workers=1;',
    'qiqi char lvl=90/90 cons=0 talent=1,1,1;',
    'qiqi add weapon="dullblade" refine=1 lvl=90/90;',
    'target lvl=103 pos=0,2.4 radius=2;',
    'active qiqi;',
    'qiqi skill;',
  ].join('\n'), 'utf8')

  try {
    const r = await new Promise((resolve) => {
      const child = spawn(binPath, ['-c', cfg], { cwd: tmp, windowsHide: true })
      let out = ''
      let err = ''
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* */ } resolve({ ok: false, reason: '超时' }) }, 60_000)
      child.stdout?.on('data', d => { out += d.toString() })
      child.stderr?.on('data', d => { err += d.toString() })
      child.on('error', e => { clearTimeout(timer); resolve({ ok: false, reason: e.message }) })
      child.on('close', code => {
        clearTimeout(timer)
        resolve({ ok: code === 0 && /resulting in/.test(out), reason: err.trim().slice(0, 200) || `退出码 ${code}`, out })
      })
    })
    if (r.ok) {
      const m = /Average\s+([\d.]+)\s+damage/.exec(r.out || '')
      return { ok: true, version: version.hash, sampleDamage: m ? Number(m[1]) : null }
    }
    return { ok: false, reason: r.reason }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

export default { ensureBinary, verifyBinary, candidateUrls, assetName, localName, manualHint, GCSIM_VERSION }
