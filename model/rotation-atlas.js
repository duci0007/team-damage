/**
 * 已验证手法只作为当前面板的候选，不把离线 benchmark DPS 当作实战排名。
 * 缺少真实成员投资、完整验证证据或明确适用条件时，不自动套用。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAR_MAP, toGcsimChar, toGcsimWeapon } from './config.js'

const DEFAULT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'rotations', 'verified-rotations.json')
const CANONICAL_CHARS = new Set(Object.values(CHAR_MAP))
const cache = new Map()
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const isCons = value => Number.isInteger(value) && value >= 0 && value <= 6
const isRefine = value => Number.isInteger(value) && value >= 1 && value <= 5
const canonicalChar = value => typeof value === 'string' ? (CANONICAL_CHARS.has(value) ? value : toGcsimChar(value)) : null
const sameTeam = (left, right) => left.length === 4 && right.length === 4 && left.every(name => right.includes(name))
const clone = value => structuredClone(value)

function canonicalWeapon (name) {
  if (typeof name !== 'string' || !name.trim()) return null
  try { return toGcsimWeapon(name) } catch (_) { return null }
}

function warn (warnings, message) {
  if (Array.isArray(warnings)) warnings.push(message)
}

/** 注释和字符串中的 options/target 只是文字，不按全局指令处理。 */
function codeOnly (body) {
  const chars = body.split('')
  const blank = at => { if (chars[at] !== '\n' && chars[at] !== '\r') chars[at] = ' ' }
  let i = 0
  while (i < body.length) {
    if (body[i] === '#' || (body[i] === '/' && body[i + 1] === '/')) {
      while (i < body.length && body[i] !== '\n') blank(i++)
    } else if (body[i] === '/' && body[i + 1] === '*') {
      blank(i++); blank(i++)
      while (i < body.length && !(body[i] === '*' && body[i + 1] === '/')) blank(i++)
      if (i === body.length) return null
      blank(i++); blank(i++)
    } else if (body[i] === '"' || body[i] === "'") {
      const quote = body[i]
      let closed = false
      blank(i++)
      while (i < body.length) {
        if (body[i] === '\\') { blank(i++); if (i < body.length) blank(i++); continue }
        if (body[i] === quote) { blank(i++); closed = true; break }
        blank(i++)
      }
      if (!closed) return null
    } else i++
  }
  return chars.join('')
}

function safeBody (body, team) {
  if (typeof body !== 'string' || !body.trim()) return false
  const code = codeOnly(body)
  if (!code?.trim()) return false
  // 同一行分号后的声明和函数/循环中的声明也拒绝，不把原作者装备移入当前面板。
  if (/(?:^|[;{}])\s*(?:options\b|target\b|energy\b|[a-z_][\w-]*\s+(?:char|add)\b)/im.test(code)) return false
  const actors = new Set([...code.matchAll(/(?:^|[;{}])\s*([a-z_][\w-]*)\s+(?:skill|burst|attack|charge|dash|jump|aim|low_plunge|high_plunge|walk|sprint|swap)\b/gim)].map(match => canonicalChar(match[1])))
  const active = [...code.matchAll(/(?:^|[;{}])\s*active\s+([a-z_][\w-]*)\b/gim)].map(match => canonicalChar(match[1]))
  return actors.size > 0 && [...actors, ...active].every(name => !!name && team.includes(name))
}

function validateWeapon (weapon) {
  if (!isObject(weapon) || !canonicalWeapon(weapon.name)) return false
  if (Object.keys(weapon).some(key => !['name', 'refine'].includes(key))) return false
  return weapon.refine === undefined || isRefine(weapon.refine)
}

function validateRequirements (requirements, team) {
  if (requirements === undefined) return true
  if (!isObject(requirements) || Object.keys(requirements).some(key => key !== 'members')) return false
  if (requirements.members === undefined) return true
  if (!Array.isArray(requirements.members)) return false
  const seen = new Set()
  for (const entry of requirements.members) {
    if (!isObject(entry) || Object.keys(entry).some(key => !['name', 'constellation', 'minConstellation', 'maxConstellation', 'weapon'].includes(key))) return false
    if (!team.includes(entry.name) || seen.has(entry.name)) return false
    seen.add(entry.name)
    for (const key of ['constellation', 'minConstellation', 'maxConstellation']) if (entry[key] !== undefined && !isCons(entry[key])) return false
    if ((entry.minConstellation ?? 0) > (entry.maxConstellation ?? 6)) return false
    if (entry.constellation !== undefined && (entry.constellation < (entry.minConstellation ?? 0) || entry.constellation > (entry.maxConstellation ?? 6))) return false
    if (entry.weapon !== undefined && !validateWeapon(entry.weapon)) return false
  }
  return true
}

function recordIssue (record) {
  if (!isObject(record) || typeof record.id !== 'string' || !record.id.trim()) return '缺少有效 id'
  if (!Array.isArray(record.team) || record.team.length !== 4 || new Set(record.team).size !== 4 || record.team.some(name => typeof name !== 'string' || !CANONICAL_CHARS.has(name))) return '队伍必须是四名不同的标准角色标识'
  if (!record.team.includes(record.focalHero) || !isCons(record.constellation)) return '焦点角色或命座无效'
  if (!validateWeapon(record.weapon)) return '武器或精炼条件无效'
  if (record.verifiedDuration !== 120 || !Number.isInteger(record.verifiedIterations) || record.verifiedIterations < 1000) return '缺少 120 秒、至少 1000 次的验证记录'
  if (record.comparative !== true || record.traceAudit !== true) return '缺少对照复验或逐帧审查证据'
  if (!Array.isArray(record.engineModelCaveats) || record.engineModelCaveats.some(note => typeof note !== 'string')) return '引擎局限说明格式无效'
  if (!isObject(record.source) || typeof record.source.url !== 'string') return '缺少原始来源'
  try { if (!['http:', 'https:'].includes(new URL(record.source.url).protocol)) return '来源地址无效' } catch (_) { return '来源地址无效' }
  if (!validateRequirements(record.requirements, record.team)) return '附加适用条件无效或未支持'
  if (!safeBody(record.body, record.team)) return '动作体为空、引用队外角色、包含全局配置或注释/字符串不完整'
  return null
}

function readLibrary (file, warnings) {
  let stat
  try {
    stat = fs.statSync(file)
    if (!stat.isFile()) throw new Error('手法库路径不是文件')
  } catch (err) {
    cache.delete(file)
    if (err.code !== 'ENOENT') warn(warnings, '已验证手法库不可读：' + err.message)
    return null
  }
  const stamp = [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(':')
  const previous = cache.get(file)
  if (previous?.stamp === stamp) return previous.library
  try {
    const library = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!isObject(library) || library.schemaVersion !== 1 || !Array.isArray(library.candidates)) throw new Error('要求 schemaVersion=1 和 candidates 数组')
    cache.set(file, { stamp, library })
    return library
  } catch (err) {
    // 临时占用、无权限、写到一半等失败都不缓存为空；下一次保留同样元数据也重试。
    cache.delete(file)
    warn(warnings, '已验证手法库读取失败：' + err.message)
    return null
  }
}

function actualMembers (members, names) {
  if (!Array.isArray(members) || members.length !== 4) return null
  const actual = new Map()
  for (const member of members) {
    if (!isObject(member) || !isObject(member.av)) return null
    const identifiers = [member.name, member.char?.name, member.av.name, member.gcsimName].filter(value => value !== undefined && value !== null)
    const ids = identifiers.map(canonicalChar)
    const name = ids[0]
    if (!name || ids.some(id => id !== name) || actual.has(name)) return null
    const cons = member.av.cons
    const weapon = canonicalWeapon(member.av.weapon?.name)
    const refine = member.av.weapon?.affix
    if (!isCons(cons) || !weapon || (refine !== undefined && !isRefine(refine))) return null
    actual.set(name, { cons, weapon, refine })
  }
  if (names !== undefined) {
    if (!Array.isArray(names) || names.length !== 4) return null
    const ids = names.map(canonicalChar)
    if (new Set(ids).size !== 4 || ids.some(id => !actual.has(id))) return null
  }
  return actual
}

function matchesWeapon (required, member) {
  return canonicalWeapon(required.name) === member.weapon && (required.refine === undefined || required.refine === member.refine)
}

function matchesRequirements (requirements, actual) {
  return (requirements?.members || []).every(required => {
    const member = actual.get(required.name)
    return member &&
      (required.constellation === undefined || member.cons === required.constellation) &&
      member.cons >= (required.minConstellation ?? 0) && member.cons <= (required.maxConstellation ?? 6) &&
      (required.weapon === undefined || matchesWeapon(required.weapon, member))
  })
}

/**
 * @param {{members:Array, names?:string[], durationSec:number, warnings?:string[], file?:string|URL}} options
 * @returns {Array<{body:string,source:string,text:string,provenance:Object}>}
 */
export function loadAtlasCandidates ({ members, names, durationSec, warnings = [], file = DEFAULT_FILE } = {}) {
  // 不把 null、一轮、数字字符串或其他轴长拉伸为已验证的 120 秒。
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec !== 120) return []
  const actual = actualMembers(members, names)
  if (!actual) return []
  let filename
  try { filename = path.resolve(file instanceof URL ? fileURLToPath(file) : file) } catch (err) {
    warn(warnings, '已验证手法库路径无效：' + err.message)
    return []
  }
  const library = readLibrary(filename, warnings)
  if (!library) return []
  const candidates = [], seen = new Set()
  for (const record of library.candidates) {
    const issue = recordIssue(record)
    if (issue) { warn(warnings, '跳过已验证手法 ' + (typeof record?.id === 'string' ? record.id : '(无 id)') + '：' + issue); continue }
    if (seen.has(record.id)) { warn(warnings, '跳过重复的已验证手法 id：' + record.id); continue }
    seen.add(record.id)
    if (!sameTeam(record.team, [...actual.keys()])) continue
    const focal = actual.get(record.focalHero)
    if (focal.cons !== record.constellation || !matchesWeapon(record.weapon, focal) || !matchesRequirements(record.requirements, actual)) continue
    const provenance = {
      id: record.id, team: [...record.team], focalHero: record.focalHero,
      constellation: record.constellation, weapon: clone(record.weapon),
      verifiedDuration: record.verifiedDuration, verifiedIterations: record.verifiedIterations,
      comparative: true, traceAudit: true, engineModelCaveats: [...record.engineModelCaveats],
      source: clone(record.source),
    }
    if (record.requirements !== undefined) provenance.requirements = clone(record.requirements)
    if (typeof record.benchmarkDPS === 'number' && Number.isFinite(record.benchmarkDPS)) provenance.benchmarkDPS = record.benchmarkDPS
    candidates.push({
      body: record.body,
      source: '已验证手法 ' + record.id,
      text: typeof record.text === 'string' && record.text.trim() ? record.text : '本地复验手法（' + record.id + '）',
      provenance,
    })
  }
  // 不读取、排序或比较 benchmarkDPS：最终排名必须使用当前 UID 的统一引擎实跑结果。
  return candidates
}

export default { loadAtlasCandidates }
