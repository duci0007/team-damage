/** 只查找本地程序。分发目录与管理员保留的旧文件彼此独立。 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const binDir = fileURLToPath(new URL('../bin/', import.meta.url))
const bundled = path.join(binDir, 'bundled')

// 不在模块导入时访问引擎，缺文件时仍能加载插件并向用户报告异常。
export function localFile (name, legacyName = name) {
  const file = path.join(bundled, name)
  return fs.existsSync(file) ? file : path.join(binDir, legacyName)
}

/** 已安装的自编译程序仅做格式与版本探测；随包程序另核对摘要。 */
export function verifyBundled (file, bytes) {
  if (path.dirname(file) !== bundled) return
  const name = path.basename(file)
  const hashes = JSON.parse(fs.readFileSync(path.join(bundled, 'sha256.json'), 'utf8'))
  const actual = createHash('sha256').update(bytes ?? fs.readFileSync(file)).digest('hex')
  if (hashes[name] !== actual) throw new Error('内置引擎文件校验失败：' + name)
}

/** 兼容旧安装的本地文件名 */
export function assetName (platform = process.platform, arch = process.arch) {
  const os = { win32: 'windows', darwin: 'darwin', linux: 'linux', android: 'linux' }[platform]
  const cpu = { arm64: 'arm64', x64: 'amd64' }[arch]
  if (!os || !cpu) return null
  return 'gcsim_' + os + '_' + cpu + (platform === 'win32' ? '.exe' : '')
}

/** 拒绝截断响应或其它平台的二进制，避免把错误文件当作已安装。 */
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

export function probeVersion (file) {
  const r = spawnSync(file, ['-version'], { timeout: 5000, windowsHide: true, encoding: 'utf8' })
  if (r.error) return { issue: '原生程序无法启动：' + r.error.message }
  if (r.status !== 0) return { issue: '版本检测失败：' + (r.signal || '退出码 ' + r.status) }
  const hash = (r.stdout || '').trim().split(/\s+/)[0]
  return hash ? { hash, issue: '' } : { issue: '未返回原生引擎版本' }
}
