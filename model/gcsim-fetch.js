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
 *   3) 插件自己的 GitHub Release         （维护者上传）
 *   4) gcsim 官方 Release                （v2.50.0 起提供全平台原生二进制）
 *
 * ── 国内网络 ─────────────────────────────────────────────
 * GitHub Release 直连常不通（实测本机 0 字节），自动加镜像前缀重试：
 *   ghproxy.net / gh-proxy.com
 *
 * ── 没网 / 下载失败怎么办 ────────────────────────────────
 * 不阻塞启动：`ensureBinary()` 返回 {ok:false, reason}，上层降级到
 * 「WASM（如果已有）」或「miao 机制库近似」。并在帮助里给出可手工执行的命令。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

/** 当前平台对应的官方资产名 */
export function assetName () {
  const p = process.platform
  const a = process.arch === 'arm64' ? 'arm64' : 'amd64'
  if (p === 'win32') return `gcsim_windows_${a}.exe`
  if (p === 'darwin') return `gcsim_darwin_${a}`
  return `gcsim_linux_${a}`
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

  if (customUrl) urls.push(customUrl)
  const envUrl = process.env.GCSIM_EXE_URL
  if (envUrl) urls.push(envUrl)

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
  const part = `${dest}.part`
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    let resp
    try {
      resp = await fetch(url, { signal: ac.signal, redirect: 'follow' })
    } finally {
      clearTimeout(timer)
    }
    if (!resp.ok) return { ok: false, reason: `HTTP ${resp.status}` }

    const total = Number(resp.headers.get('content-length') || 0)
    // content-length 过小说明拿到的是 HTML 错误页而不是二进制
    if (total > 0 && total < 1_000_000) {
      return { ok: false, reason: `响应过小（${total} 字节，疑似错误页）` }
    }

    fs.mkdirSync(path.dirname(dest), { recursive: true })
    const out = fs.createWriteStream(part)
    let received = 0

    // Node 18+ 的 fetch body 是 Web ReadableStream
    const reader = resp.body?.getReader?.()
    if (!reader) {
      // 兜底：整体 buffer
      const buf = Buffer.from(await resp.arrayBuffer())
      fs.writeFileSync(part, buf)
      received = buf.length
    } else {
      let lastTick = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        out.write(Buffer.from(value))
        received += value.length
        if (onProgress && Date.now() - lastTick > 1000) {
          lastTick = Date.now()
          try { onProgress(received, total) } catch { /* 忽略 */ }
        }
      }
      await new Promise((res, rej) => out.end(err => err ? rej(err) : res()))
    }
    if (received < 1_000_000) {
      try { fs.unlinkSync(part) } catch { /* 忽略 */ }
      return { ok: false, reason: `下载不完整（仅 ${received} 字节）` }
    }

    // 非 Windows 加可执行权限
    try {
      fs.renameSync(part, dest)
      if (process.platform !== 'win32') fs.chmodSync(dest, 0o755)
    } catch (err) {
      return { ok: false, reason: `落盘失败：${err.message}` }
    }
    return { ok: true, size: received }
  } catch (err) {
    try { fs.unlinkSync(part) } catch { /* 忽略 */ }
    const msg = err.name === 'AbortError' ? `超时（${timeoutMs}ms）` : err.message
    return { ok: false, reason: msg }
  }
}

/**
 * 确保 gcsim 二进制存在；不存在则尝试下载。
 *
 * @param {Object} [opts]
 * @param {string} [opts.customUrl]  用户自定义下载地址
 * @param {boolean} [opts.force]      即使已存在也重新下载
 * @param {Function} [opts.onProgress] (received, total)
 * @returns {Promise<{ok:boolean, path?:string, size?:number, reason?:string, tried?:string[]}>}
 */
export async function ensureBinary (opts = {}) {
  const dest = path.join(BIN_DIR, localName())

  // 已存在且大小合理 → 直接用
  try {
    if (!opts.force && fs.existsSync(dest) && fs.statSync(dest).size > 20_000_000) {
      return { ok: true, path: dest, size: fs.statSync(dest).size, cached: true }
    }
  } catch { /* 忽略 */ }

  const tried = []
  const reasonList = []
  for (const url of candidateUrls(opts.customUrl)) {
    tried.push(url)
    log()?.info?.(`[gcsim] 下载二进制：${url}`)
    const r = await downloadTo(url, dest, { onProgress: opts.onProgress })
    if (r.ok) {
      log()?.info?.(`[gcsim] 下载完成 ${(r.size / 1048576).toFixed(1)}MB → ${dest}`)
      return { ok: true, path: dest, size: r.size }
    }
    reasonList.push(`${url} → ${r.reason}`)
    log()?.warn?.(`[gcsim] 下载失败：${url} → ${r.reason}`)
  }

  return {
    ok: false,
    reason: reasonList.join('；'),
    tried,
    manual: manualHint(),
  }
}

/** 手工下载提示（写进日志/帮助，让用户能自己救） */
export function manualHint () {
  const asset = assetName()
  const dest = path.join('plugins', 'team-damage', 'bin', localName())
  const url = `https://github.com/genshinsim/gcsim/releases/download/${GCSIM_VERSION}/${asset}`
  return [
    `无法自动下载 gcsim 引擎，请手动执行：`,
    `  curl -L -o "${dest}" "${url}"`,
    process.platform !== 'win32' ? `  chmod +x "${dest}"` : '',
    `或设置环境变量 GCSIM_EXE_URL 指向自建镜像。`,
  ].filter(Boolean).join('\n')
}

/* ============================== 验证 ============================== */

/**
 * 跑一个最小脚本验证二进制真的能执行（架构错/损坏会在这一步暴露）。
 * @returns {Promise<{ok:boolean, version?:string, reason?:string}>}
 */
export async function verifyBinary (binPath) {
  const { spawn } = await import('node:child_process')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gcsim-verify-'))
  const cfg = path.join(tmp, 'c.txt')
  fs.writeFileSync(cfg, [
    'options iteration=1 duration=1 workers=1;',
    'raiden char lvl=90/90 cons=0 talent=1,1,1;',
    'raiden add weapon="dullblade" refine=1 lvl=90/90;',
    'target lvl=103 pos=0,2.4 radius=2;',
    'active raiden;',
    'raiden skill;',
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
      return { ok: true, version: GCSIM_VERSION, sampleDamage: m ? Number(m[1]) : null }
    }
    return { ok: false, reason: r.reason }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

export default { ensureBinary, verifyBinary, candidateUrls, assetName, localName, manualHint, GCSIM_VERSION }
