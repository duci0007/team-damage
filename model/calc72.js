/**
 * 伤害计算工具数据（内置）—— 当前为 7.3 版
 *
 * 来源：根目录 `自定义原神伤害计算工具(7.3)/`，2026-12-22 结构化抽取：
 *   data/calc73/characters.json  133 角色（含 7 元素主）：
 *                                基础面板（1/20/40/50/60/70/80/90/95/100 各等级突破前后）
 *                                + 天赋倍率（普通攻击/元素战技/元素爆发，LV1~15）+ 6 命座
 *   data/calc73/weapons.json     258 把武器（5 类）：Lv1~90 基础攻击力与副属性 + 武器技能说明
 *   data/calc73/formulas.json    伤害公式表（基础区/倍率区/增伤区/暴击区/反应区/防御区/抗性区）
 *                                含 7.x 新反应：星超导 / 星扩散 / 月感电 / 月绽放 / 月结晶
 *                                7.3 反应区补了星超导/星扩散/月感电/月结晶的详细公式与倍率规则说明
 *
 * 7.3 相对 7.2 的变化：
 *   · 安娜丝塔夏 / 达妮卡 改为官方工具数据（7.2 版是 wiki 补录）
 *   · 反应区扩到 300 行（星扩散风涡系数、星超导层数倍率、月感电/月结晶多目标公式）
 *   · 倍率区新增「反应倍率」；银昼/春潮/炎烈狮牙 等 wiki 武器改为工具取整值
 *   · 萍末/青枰/武器-长柄/7.4测试长柄武器1 仍是 wiki 补录（工具未收录），保留
 *
 * 用途：
 *   ① 给 #角色评价 提供「权威数值底稿」——面板对不上时能指出是哪一项偏离
 *   ② 与 miao 数据交叉校验
 *   ③ 提供 miao 缺少的新体系数据（星超导等）——目前 miao 引擎尚未支持
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const _dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.resolve(_dirname, '../data/calc73')

const log = () => globalThis.logger
const cache = new Map()

function loadJson (name) {
  const file = path.join(DATA_DIR, name)
  if (cache.has(file)) {
    const hit = cache.get(file)
    if (hit.mtime === fs.statSync(file).mtimeMs) return hit.data
  }
  try {
    if (!fs.existsSync(file)) return null
    const mtime = fs.statSync(file).mtimeMs
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    cache.set(file, { mtime, data })
    return data
  } catch (err) {
    log()?.warn?.(`[calc72] 读取失败 ${name}: ${err.message}`)
    return null
  }
}

/** 是否已内置计算工具数据 */
export function hasCalc72 () {
  return fs.existsSync(path.join(DATA_DIR, 'characters.json'))
}

/** 数据集信息（版本/收录量），卡片脚注与帮助用 */
export function calc72Meta () {
  const c = loadJson('characters.json')
  const w = loadJson('weapons.json')
  return {
    version: c?.version || '',
    charCount: c?.count || 0,
    weaponCount: w ? Object.values(w.types || {}).reduce((s, t) => s + (t.count || 0), 0) : 0,
  }
}

/* ============================== 角色 ============================== */

/** 角色原始条目（含 base / talents / constellations） */
export function getChar (charName) {
  const d = loadJson('characters.json')
  return d?.characters?.[charName] || null
}

export function listChars () {
  const d = loadJson('characters.json')
  return d?.characters ? Object.keys(d.characters) : []
}

/**
 * 取某等级的基础三围。
 * @param {string} charName
 * @param {number} lv  1/20/40/50/60/70/80/90/95/100
 * @param {boolean} breakthrough  true = 突破后（after），false = 突破前（before）
 * @returns {null | {hp, atk, def, cdmg, cpct}} cpct/cdmg 因角色而异（突破加暴击率或暴击伤害）
 */
export function baseStats (charName, lv = 90, breakthrough = false) {
  const c = getChar(charName)
  const row = c?.base?.[String(lv)] || c?.base?.[lv]
  if (!row) return null
  const pick = k => {
    const a = row[k]
    if (!a) return null
    return breakthrough ? (a.after ?? a.before) : (a.before ?? a.after)
  }
  const pct = v => (v !== null && Math.abs(v) <= 1.5 ? +(v * 100).toFixed(4) : v)
  return {
    hp: pick('基础生命值'),
    atk: pick('基础攻击力'),
    def: pick('基础防御力'),
    cdmg: pct(pick('暴击伤害')),
    cpct: pct(pick('暴击率')),
  }
}

/**
 * 取技能倍率。
 * @param {string} charName
 * @param {'普通攻击'|'元素战技'|'元素爆发'} block
 * @param {string} skill  技能条目名，如 '一段伤害'
 * @param {number} lv     1~15
 * @returns {number|null} 倍率（0.932 = 93.2%）
 */
export function talentValue (charName, block, skill, lv) {
  const c = getChar(charName)
  const t = c?.talents?.[block]?.[skill]
  if (!t) return null
  const v = t[String(lv)]
  return typeof v === 'number' ? v : null
}

/**
 * 解析带单位说明的倍率值。
 *
 * 工具数据里很多技能的值是**字符串**，且缩放属性不是攻击力：
 *   "38.4%生命值上限"   → { mult: 0.384, scaling: 'hp' }
 *   "128.0%元素精通"    → { mult: 1.28,  scaling: 'mastery' }
 *   "2.5%防御力"        → { mult: 0.025, scaling: 'def' }
 *   "12.0秒"            → { mult: null, scaling: null, unit: '秒' }（非伤害项）
 *   "4.703"（数字）     → { mult: 4.703, scaling: 'atk' }
 *
 *   双属性如千织上挑「268.7%攻击力+335.9%防御力」以 terms 为准，mult/scaling 保留首项供兼容。
 * @returns {{mult:number|null, scaling:string|null, raw:any, terms?:Array<{mult:number,scaling:string}>}}
 */
export function talentDamage (charName, block, skill, lv) {
  const c = getChar(charName)
  const t = c?.talents?.[block]?.[skill]
  if (!t) return null
  const raw = t[String(lv)]

  if (typeof raw === 'number') {
    return { mult: raw, scaling: 'atk', raw }
  }
  if (typeof raw !== 'string') return { mult: null, scaling: null, raw }

  const s = raw.trim()
  if (/[+＋]/.test(s)) {
    // 只接受各项均有百分数与属性的加法；治疗固定值、次数等不能当作第二个伤害倍率。
    const keys = { 攻击力: 'atk', 防御力: 'def', 元素精通: 'mastery', 生命值上限: 'hp' }
    const terms = s.split(/\s*[+＋]\s*/).map(part => {
      const m = /^(\d+(?:\.\d+)?)\s*%\s*(攻击力|防御力|元素精通|生命值上限)$/.exec(part)
      return m && { mult: Number(m[1] + 'e-2'), scaling: keys[m[2]] }
    })
    if (terms.every(Boolean)) return { ...terms[0], terms, raw }
  }
  // 纯描述型单位（秒/点/层/次…）不是倍率
  if (/^(持续|冷却|间隔|上限|层数|次数)?/.test(s) && /^(.*秒|.*点)$/.test(s) && !/%/.test(s)) {
    return { mult: null, scaling: null, raw, unit: s.replace(/[\d.\s]/g, '') }
  }

  const m = /^(\d+(?:\.\d+)?)\s*%(.*)$/.exec(s)
  if (!m) return { mult: null, scaling: null, raw }

  const pct = parseFloat(m[1]) / 100
  const unit = m[2] || ''

  let scaling = 'atk'
  if (/生命值/.test(unit)) scaling = 'hp'
  else if (/元素精通|精通/.test(unit)) scaling = 'mastery'
  else if (/防御力/.test(unit)) scaling = 'def'
  else if (/攻击力/.test(unit)) scaling = 'atk'

  return { mult: pct, scaling, raw, unit }
}

/** 列出某角色某类技能的条目名 */
export function talentNames (charName, block) {
  const c = getChar(charName)
  return Object.keys(c?.talents?.[block] || {})
}

/** 命座列表（6 条） */
export function constellations (charName) {
  return getChar(charName)?.constellations || []
}

/* ============================== 武器 ============================== */

const TYPE_KEY = {
  单手剑: 'sword', sword: 'sword',
  双手剑: 'claymore', 大剑: 'claymore', claymore: 'claymore',
  弓: 'bow', bow: 'bow',
  法器: 'catalyst', catalyst: 'catalyst',
  长柄武器: 'polearm', 长柄: 'polearm', polearm: 'polearm',
}

export function weaponTypeKey (weaponType) {
  return TYPE_KEY[weaponType] || TYPE_KEY[String(weaponType || '').trim()] || null
}

/**
 * 取武器某等级数值。
 * @param {string} name
 * @param {string} weaponType 中文或英文类型
 * @param {number} lv
 * @returns {null | {atk, sub}}
 */
export function weaponStats (name, weaponType, lv = 90) {
  const d = loadJson('weapons.json')
  const key = weaponTypeKey(weaponType)
  if (!d?.types || !key) return null
  const w = d.types[key]?.weapons?.[name]
  if (!w) return null
  const row = w.levels?.[String(lv)] || w.levels?.[lv]
  if (!row) return null
  let sub = row.subAfter ?? row.subBefore
  // 副属性多为比例（0.441 = 44.1%），百分比类统一成百分数
  if (typeof sub === 'number' && Math.abs(sub) > 0 && Math.abs(sub) <= 1.5) sub = +(sub * 100).toFixed(4)
  return {
    atk: row.atkAfter ?? row.atkBefore ?? null,
    sub,
    skill: w.skill || '',
  }
}

/** 某类型全部武器名 */
export function listWeapons (weaponType) {
  const d = loadJson('weapons.json')
  const key = weaponTypeKey(weaponType)
  if (!d?.types || !key) return []
  return Object.keys(d.types[key]?.weapons || {})
}

/* ============================== 公式表 ============================== */

/** 原始公式表（区域名 → 二维数组） */
export function formulas () {
  return loadJson('formulas.json')?.sheets || {}
}

/**
 * 取某区域某标签对应的值。
 * 表格结构是「标签行 + 紧随其后的数值行」：
 *   ['等级系数', '结晶等级系数', ...]
 *   [1446.85, 1851.06, ...]
 * 所以找到标签行后，取它的下一行同列。
 */
export function formulaValue (sheet, label) {
  const rows = formulas()[sheet]
  if (!rows) return null
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!Array.isArray(row)) continue
    const col = row.indexOf(label)
    if (col < 0) continue
    const next = rows[i + 1]
    if (!Array.isArray(next)) continue
    const v = next[col]
    return v === '' || v === undefined ? null : v
  }
  return null
}

/* ============================== 与 miao 交叉校验 ============================== */

/**
 * 用工具数据校验 miao 面板的关键属性，返回偏差列表（供评价提示词指出「数据源不一致」）。
 * 只比有明确对应关系的：基础攻击力（角色+武器）、暴击伤害。
 *
 * @param {object} panel  buildPanelData 的返回
 * @param {object} av     miao Avatar
 * @returns {Array<{item, miao, c72, diffPct}>}
 */
export function crossCheck (panel, av) {
  const out = []
  const c = getChar(panel?.name)
  if (!c) return out

  // 角色基础攻击（Lv90 突破后）
  const base90 = baseStats(panel.name, 90, true)
  if (base90?.atk != null && av?.weapon) {
    // 面板攻击 = (角色基础 + 武器基础) × (1 + 攻击%) + 小攻击
    // 这里只做「武器基础攻击」这一项的比对（miao 与工具都直接给武器白值）
    const wtype = panel.weaponType
    const w72 = weaponStats(panel.weapon?.name, wtype, 90)
    if (w72?.atk != null) {
      const miaoW = av.weapon?.atkBase ?? null
      if (miaoW != null && miaoW > 0) {
        const diff = ((w72.atk - miaoW) / miaoW) * 100
        if (Math.abs(diff) >= 1) {
          out.push({ item: `武器基础攻击·${panel.weapon.name}`, miao: miaoW, c72: w72.atk, diffPct: diff })
        }
      }
    }
  }

  // 暴击伤害基础值（突破加成）
  const cd72 = base90?.cdmg
  const grown = av?.getData?.('growAttr') || av?.growAttr
  if (cd72 != null && grown?.key === 'cdmg' && typeof grown.value === 'number') {
    const diff = ((cd72 - grown.value) / grown.value) * 100
    if (Math.abs(diff) >= 1) {
      out.push({ item: '突破暴击伤害', miao: grown.value, c72: cd72, diffPct: diff })
    }
  }
  return out
}
