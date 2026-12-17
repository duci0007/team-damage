/**
 * 参考手法库（data/ref-rotations.json）
 *
 * 数据来源：
 *   · KQM Sim Database（db.kqm.gg）—— 火神融化队 10 套 / 丝柯克冻结队 8 套 gcsim 脚本
 *   · 提瓦特伤害工作台（WYH827/GenshinDamageCalculator）预设库 —— 2 套人工时间轴（木偶/砂糖、丝柯克/沃雅妮莎）
 *
 * 用途：对照他人手法用你的面板跑一遍（`#队伍伤害 … 参考=<id>`），
 * 或浏览列表（`#队伍参考手法 [队伍关键词]`）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const _dirname = path.dirname(fileURLToPath(import.meta.url))
const FILE = path.join(_dirname, '../data/ref-rotations.json')

let _cache = null

/** 读全部参考手法（带 mtime 缓存） */
export function loadRefRotations () {
  try {
    const mtime = fs.statSync(FILE).mtimeMs
    if (_cache && _cache.mtime === mtime) return _cache.data
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    _cache = { mtime, data }
    return data
  } catch {
    return { version: 1, rotations: [] }
  }
}

/** 按队伍关键词筛选（匹配 team / desc / id） */
export function listRefRotations (keyword = '') {
  const list = loadRefRotations().rotations || []
  const kw = String(keyword || '').trim().toLowerCase()
  if (!kw) return list
  return list.filter(r =>
    [r.team, r.desc, r.id, r.source].some(x => String(x || '').toLowerCase().includes(kw)))
}

/** 取单条（按 id 精确匹配） */
export function getRefRotation (id) {
  const key = String(id || '').trim()
  return (loadRefRotations().rotations || []).find(r => r.id === key) || null
}

/** 列表文本（供 #队伍参考手法 输出） */
export function formatRefList (keyword = '') {
  const list = listRefRotations(keyword)
  if (!list.length) return keyword ? `没有匹配「${keyword}」的参考手法` : '参考手法库为空'
  const lines = ['【参考手法库】用 `#队伍伤害 <队伍> 参考=<id>` 以你的面板跑一遍', '']
  for (const r of list) {
    const meta = r.kind === 'gcsim'
      ? `gcsim · ${r.lastTotal ? `本 UID 已测 ${Math.round(r.lastTotal).toLocaleString()}（DPS ${Math.round(r.lastDps || 0).toLocaleString()}）` : '未测'}`
      : '人工时间轴（非 gcsim，仅可读）'
    lines.push(`${r.id}｜${r.team}｜${r.source}`)
    lines.push(`   ${String(r.desc || '').slice(0, 80)}｜${meta}`)
  }
  return lines.join('\n')
}

export default { loadRefRotations, listRefRotations, getRefRotation, formatRefList }
