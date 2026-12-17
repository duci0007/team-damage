/**
 * 攻略库（guide）— 由桌面「原神全解」7 份 docx 结构化而来
 *
 * 数据来源（2026-11 整理，版本 7.1）：
 *   data/guide/characters.json  121 位角色 × 7 字段（作用/技能分析/圣遗物/武器/毕业面板/配队/天赋）
 *                               = 原神全角色图鉴（7.1）+ 辅助角色全解（扣子）合并去重
 *   data/guide/weapons.json     5 类武器（单/双/弓/法器/长柄）共 196 把：
 *                               白值 / 副属性 / 适用角色说明 + 五档梯度（夯→拉完了）
 *
 * 用途：给 #角色评价 提供比 resources/knowledge/*.md 更细的「该刷什么、该换什么」依据，
 * 也让武器候选不再只靠 Tavily 搜（内置榜单 = 现成的推荐表）。
 *
 * 与 knowledge/*.md 的关系：两者都喂给 LLM，md 是通用机制常识，guide 是版本内的
 * 具体配装/面板/武器榜单。冲突时以 guide 为准（更新、更具体）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const _dirname = path.dirname(fileURLToPath(import.meta.url))
const GUIDE_DIR = path.resolve(_dirname, '../data/guide')

const log = () => globalThis.logger

/* ============================== 加载（懒 + mtime 缓存） ============================== */

const cache = new Map() // filePath → { mtime, data }

function loadJson (name) {
  const file = path.join(GUIDE_DIR, name)
  try {
    if (!fs.existsSync(file)) return null
    const mtime = fs.statSync(file).mtimeMs
    const hit = cache.get(file)
    if (hit && hit.mtime === mtime) return hit.data
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    cache.set(file, { mtime, data })
    return data
  } catch (err) {
    log()?.warn?.(`[AI面板评价] 攻略库读取失败 ${name}: ${err.message}`)
    return null
  }
}

/** 是否已内置攻略库（data/guide/*.json 存在） */
export function hasGuide () {
  return fs.existsSync(path.join(GUIDE_DIR, 'characters.json'))
}

/** 攻略库版本信息（帮助/卡片脚注用） */
export function guideMeta () {
  const c = loadJson('characters.json')
  const w = loadJson('weapons.json')
  return {
    version: c?.version || '',
    updated: c?.updated || '',
    charCount: c?.count || 0,
    weaponCount: w ? Object.values(w.types || {}).reduce((s, t) => s + (t.count || 0), 0) : 0,
  }
}

/* ============================== 角色攻略 ============================== */

/**
 * 取单个角色的攻略条目。
 * @returns {null | {name, elem, weaponType, star, category, core, 作用, 技能分析, 适用圣遗物, 武器, 毕业面板, 配队, 天赋}}
 */
export function getCharGuide (charName) {
  const data = loadJson('characters.json')
  if (!data?.characters) return null
  return data.characters[charName] || null
}

/** 列出攻略库收录的角色名 */
export function listGuideChars () {
  const data = loadJson('characters.json')
  return data?.characters ? Object.keys(data.characters) : []
}

/* ============================== 武器攻略 ============================== */

/** 中文武器类型 → 攻略库键 */
const TYPE_KEY = {
  单手剑: 'sword', sword: 'sword',
  双手剑: 'claymore', 大剑: 'claymore', claymore: 'claymore',
  弓: 'bow', bow: 'bow',
  法器: 'catalyst', catalyst: 'catalyst',
  长柄武器: 'polearm', 长柄: 'polearm', 枪: 'polearm', polearm: 'polearm',
}

export function weaponKeyOf (weaponType) {
  return TYPE_KEY[weaponType] || TYPE_KEY[String(weaponType || '').trim()] || null
}

/** 某武器类型下的全部武器 {名: {atk, sub, note, tier}} */
export function getWeapons (weaponType) {
  const data = loadJson('weapons.json')
  const key = weaponKeyOf(weaponType)
  if (!data?.types || !key) return {}
  return data.types[key]?.weapons || {}
}

/** 某武器类型的五档梯度（夯 → 拉完了） */
export function getWeaponTiers (weaponType) {
  const data = loadJson('weapons.json')
  const key = weaponKeyOf(weaponType)
  if (!data?.types || !key) return []
  return data.types[key]?.tiers || []
}

/** 单把武器详情 */
export function getWeapon (name) {
  const data = loadJson('weapons.json')
  if (!data?.types) return null
  for (const t of Object.values(data.types)) {
    const w = t.weapons?.[name]
    if (w) return { ...w, typeKey: t.label || '' }
  }
  return null
}

const TIER_RANK = { 夯: 5, 人上人: 4, 一般: 3, 拉: 2, 拉完了: 1 }

/**
 * 从武器梯度榜给出该角色武器候选（内置榜单，不花搜索额度）。
 *
 * 判定依据优先级：
 *   1. 角色攻略条目的「武器」字段里明确点名的（专武 + 备选，最权威）
 *   2. 梯度榜里高梯级（夯/人上人）且副属性契合角色权重的
 * @returns {{weapons: string[], source: string, note: string}}
 */
export function recommendWeaponsByGuide (char, panel) {
  const guide = getCharGuide(char?.name || panel?.name)
  const typeKey = weaponKeyOf(char?.weaponType || panel?.weaponType)
  const pool = getWeapons(char?.weaponType || panel?.weaponType)
  const picked = []
  const push = n => { if (n && !picked.includes(n)) picked.push(n) }

  // 1) 攻略条目里点名的武器（形如「超越之匙（专武）＞ 焚曜千阳 / 狼的末路 ＞ …」）
  if (guide?.武器) {
    const text = String(guide.武器).replace(/[（(][^)）]*[)）]/g, ' ')
    const parts = text.split(/[＞>、/，,]/).map(s => s.trim()).filter(Boolean)
    for (const p of parts) {
      // 只认攻略库/素材库里真实存在的武器名，避免「以 / 白值」之类碎片混入
      const hit = Object.keys(pool).find(w => p.includes(w))
      if (hit) push(hit)
    }
  }
  const fromGuide = picked.length

  // 2) 梯度榜兜底：按角色权重挑副属性契合的高梯级武器
  if (picked.length < 3) {
    const weight = panel?.weight || {}
    const tiers = getWeaponTiers(char?.weaponType || panel?.weaponType)
    const scored = []
    for (const t of tiers) {
      const rank = TIER_RANK[t.tier] || 0
      if (rank < 3) continue // 只要 夯 / 人上人 / 一般
      for (const name of t.weapons || []) {
        const w = pool[name]
        if (!w) continue
        const sub = String(w.sub || '')
        let fit = 0
        if (/暴击率/.test(sub) && (weight.cpct || 0) >= 70) fit += 2
        if (/暴击伤害/.test(sub) && (weight.cdmg || 0) >= 70) fit += 2
        if (/攻击力/.test(sub) && (weight.atk || 0) >= 70) fit += 2
        if (/元素精通/.test(sub) && (weight.mastery || 0) >= 70) fit += 2
        if (/元素充能/.test(sub) && (weight.recharge || 0) >= 70) fit += 2
        if (/生命值/.test(sub) && (weight.hp || 0) >= 70) fit += 2
        if (/防御力/.test(sub) && (weight.def || 0) >= 70) fit += 2
        scored.push({ name, score: rank * 10 + fit })
      }
    }
    scored.sort((a, b) => b.score - a.score)
    for (const s of scored) {
      if (picked.length >= 6) break
      push(s.name)
    }
  }

  return {
    weapons: picked.slice(0, 8),
    source: fromGuide ? '攻略库（角色条目）' : '攻略库（梯度榜+词条契合）',
    note: fromGuide ? `攻略条目点名 ${fromGuide} 把` : `${typeKey || ''}梯度榜筛选`,
  }
}

/* ============================== 喂给 LLM 的文本 ============================== */

/**
 * 角色攻略 → 提示词文本。
 * 只输出与「怎么调」相关的字段，省 token；作用/技能分析仅在缺配队时补一句。
 */
export function charGuideText (charName) {
  const g = getCharGuide(charName)
  if (!g) return ''
  const lines = [`【攻略库·${charName}】（版本 ${loadJson('characters.json')?.version || ''}，优先于通用常识）`]
  if (g.core) lines.push(`核心机制：${g.core}`)
  if (g.适用圣遗物) lines.push(`圣遗物：${g.适用圣遗物}`)
  if (g.武器) lines.push(`武器优先级：${g.武器}`)
  if (g.毕业面板) lines.push(`毕业面板参考：${g.毕业面板}`)
  if (g.天赋) lines.push(`天赋推荐：${g.天赋}`)
  if (g.配队) lines.push(`配队：${g.配队}`)
  if (g.技能分析) lines.push(`技能要点：${g.技能分析}`)
  if (g.作用 && !g.core) lines.push(`定位：${g.作用}`)
  return lines.join('\n')
}

/**
 * 武器榜单 → 提示词文本（只列被推荐的那几把 + 它们所在的梯级/词条）。
 * @param {string[]} names
 * @param {string} weaponType
 */
export function weaponGuideText (names, weaponType) {
  const pool = getWeapons(weaponType)
  const tierOf = {}
  for (const t of getWeaponTiers(weaponType)) {
    for (const n of t.weapons || []) tierOf[n] = t.tier
  }
  const rows = []
  for (const n of names || []) {
    const w = pool[n]
    if (!w) continue
    const bits = [`白值${w.atk || '?'}`, w.sub || '', w.tier ? `档位${w.tier}` : '']
    rows.push(`- ${n}：${bits.filter(Boolean).join('｜')}${w.note ? `｜${w.note}` : ''}`)
  }
  if (!rows.length) return ''
  return [`【攻略库·武器榜单】（${weaponType}，档位由高到低：夯 > 人上人 > 一般 > 拉 > 拉完了）`, ...rows].join('\n')
}
