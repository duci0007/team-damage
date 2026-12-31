/**
 * 增益解析器 — 从计算工具数据里「文本描述」还原成可计算的数值增益
 *
 * ── 背景 ──────────────────────────────────────────────
 * 7.2 计算工具把武器/套装/共鸣的效果存成**文字**（"攻击力提高20%/25%/30%/35%/40%"），
 * miao 存成**手写 calc.js 代码**。独立引擎要脱离 calc.js，就必须自己把文字读成数值。
 *
 * ── 解析策略 ───────────────────────────────────────────
 * 不追求 100% 覆盖（那等于重写一遍游戏），按「收益最大、出现频率最高」的顺序覆盖：
 *   1. 无条件属性增益      "攻击力提高20%/25%/30%/35%/40%" → atkPct
 *   2. 无条件暴击/暴伤/增伤  "暴击率提升8%/10%..." → cpct/cdmg/dmg
 *   3. 无条件下三围百分比    "生命值提升20%..." → hpPct
 *   4. 基于属性的加值        "基于生命值上限的1.2%...获得攻击力加成" → atkFromHp
 *   5. 层数类                "每4秒提升6%...最多叠加5层" → dmg + stacks
 *
 * 解析不出来的效果会进 `unparsed`，由调用方决定是忽略还是告警——
 * **不静默当成 0**（宁可标注"未建模"）。
 */

import { attrValue, numericAttrs } from './attr-values.js'

/** 精炼/档位数组解析："20%/25%/30%/35%/40%" → [0.2,0.25,0.3,0.35,0.4] */
function parseSteps (str) {
  const parts = String(str).split('/').map(s => s.replace(/[％%]/g, '').trim())
  const nums = parts.map(p => parseFloat(p)).filter(Number.isFinite)
  return nums.length ? nums.map(n => n / 100) : null
}

/** 取某一精炼档的值（affix 1~5） */
function stepAt (steps, affix = 1) {
  if (!steps || !steps.length) return 0
  const i = Math.min(steps.length - 1, Math.max(0, affix - 1))
  return steps[i]
}

/** 关键词 → 增益字段 */
const STAT_KEYS = [
  { re: /暴击伤害|暴伤/, key: 'cdmg' },
  { re: /暴击率|暴击/, key: 'cpct' },
  { re: /元素充能效率|充能效率|充能/, key: 'recharge' },
  { re: /元素精通|精通/, key: 'mastery' },
  { re: /元素伤害加成|伤害加成|造成的伤害|伤害提高|伤害提升/, key: 'dmg' },
  { re: /生命值上限|生命值/, key: 'hpPct' },
  { re: /防御力/, key: 'defPct' },
  { re: /攻击力/, key: 'atkPct' },
]

/** 找出文本里第一个「XX提高/提升/增加 a/b/c」模式，返回 {key, steps, cond} */
function findStatPattern (text) {
  // 统一全角百分号
  const t = String(text).replace(/％/g, '%')
  // 形如 "攻击力提高20%/25%/30%/35%/40%" 或 "暴击率提升8%"
  const re = /([^，。；、]{0,12}?)(提高|提升|增加|获得|上升)(\d+(?:\.\d+)?%?(?:\s*\/\s*\d+(?:\.\d+)?%?)*)/g
  const out = []
  let m
  while ((m = re.exec(t))) {
    const [, label, verb, valStr] = m
    const key = STAT_KEYS.find(s => s.re.test(label))?.key
    if (!key) continue
    const steps = parseSteps(valStr)
    if (!steps) continue
    out.push({ key, label: label.trim(), verb, steps, raw: m[0] })
  }
  return out
}

/**
 * 解析「基于X的Y%，获得Z加成」这类转化效果。
 * 例："基于装备该武器的角色生命值上限的1.2%/1.5%/1.8%/2.1%/2.4%，获得攻击力加成"
 */
function findConversion (text) {
  const t = String(text).replace(/％/g, '%')
  const re = /基于[^，。]{0,20}?(生命值上限|生命值|防御力|攻击力|元素精通)的(\d+(?:\.\d+)?%?(?:\s*\/\s*\d+(?:\.\d+)?%?)*)[，,]\s*获得(.{0,8}?)加成/g
  const out = []
  let m
  while ((m = re.exec(t))) {
    const [, srcLabel, valStr, targetLabel] = m
    const src = /生命/.test(srcLabel) ? 'hp' : /防御/.test(srcLabel) ? 'def' : /攻击/.test(srcLabel) ? 'atk' : 'mastery'
    const target = /攻击/.test(targetLabel) ? 'atk' : /生命/.test(targetLabel) ? 'hp' : /防御/.test(targetLabel) ? 'def' : /精通/.test(targetLabel) ? 'mastery' : null
    if (!target) continue
    const steps = parseSteps(valStr)
    if (!steps) continue
    out.push({ from: src, to: target, steps, raw: m[0] })
  }
  return out
}

/**
 * 解析武器被动 → 增益对象
 * @param {string} skillText  weapons.json 的 skill 字段
 * @param {number} affix      精炼 1~5
 * @param {Object} cond       条件开关 { lowHpEnemy, shielded, offField, ... }
 * @returns {{buffs: Array, unparsed: string[]}}
 *   buff: {key, value, source, cond, note}
 */
export function parseWeaponSkill (skillText, affix = 1, cond = {}) {
  const buffs = []
  const unparsed = []
  if (!skillText) return { buffs, unparsed }

  const text = String(skillText)
  // 拆成分句（按 。 ； 分），逐句判断条件
  const clauses = text.split(/[。；]/).map(s => s.trim()).filter(Boolean)

  for (const clause of clauses) {
    const stats = findStatPattern(clause)
    const convs = findConversion(clause)
    if (!stats.length && !convs.length) {
      if (/提高|提升|增加|获得/.test(clause) && /\d/.test(clause)) unparsed.push(clause.slice(0, 60))
      continue
    }

    // 条件判定：句子里出现条件词就标记，由调用方决定是否启用
    let clauseCond = null
    if (/生命值低于\s*\d+%/.test(clause)) clauseCond = 'lowHpEnemy'
    else if (/不处于护盾庇护下/.test(clause)) clauseCond = 'noShield'
    else if (/处于队伍后台|队伍后台/.test(clause)) clauseCond = 'offField'
    else if (/受到伤害后/.test(clause)) clauseCond = 'afterHit'
    else if (/施放元素战技|施放元素爆发/.test(clause)) clauseCond = 'afterSkill'

    const stackM = clause.match(/最多叠加\s*(\d+)\s*层/)
    for (const s of stats) {
      buffs.push({
        key: s.key,
        value: stepAt(s.steps, affix),
        source: 'weapon',
        cond: clauseCond,
        ...(stackM && s.key === 'dmg' ? { maxStacks: Number(stackM[1]) } : {}),
        note: s.raw.slice(0, 40),
      })
    }
    for (const c of convs) {
      buffs.push({
        key: `atkFrom${c.from[0].toUpperCase()}${c.from.slice(1)}`,
        from: c.from, to: c.to,
        value: stepAt(c.steps, affix),
        source: 'weapon',
        cond: clauseCond,
        note: c.raw.slice(0, 50),
      })
    }
  }

  return { buffs, unparsed }
}

/**
 * 把增益列表应用到属性上，产出引擎可直接用的 attr + 修正系数。
 *
 * @param {Object} baseAttr  面板属性 {atk, hp, def, mastery, cpct, cdmg, dmg, recharge}
 * @param {Object} ctx       {whiteAtk, whiteHp, whiteDef, cond:{}}
 * @param {Array}  buffs     parseWeaponSkill 的产出
 * @returns {{attr, applied:[], skipped:[], unparsed:[]}}
 */
export function applyBuffs (baseAttr = {}, ctx = {}, buffs = []) {
  const attr = numericAttrs(baseAttr)
  const applied = []
  const skipped = []
  const cond = ctx.cond || {}

  const whiteAtk = attrValue(ctx.whiteAtk)
  const whiteHp = attrValue(ctx.whiteHp)
  const whiteDef = attrValue(ctx.whiteDef)

  // 分成「直接属性」与「基于属性转化」两轮
  const direct = buffs.filter(b => !b.key.startsWith('atkFrom'))
  const convs = buffs.filter(b => b.key.startsWith('atkFrom'))

  for (const b of direct) {
    // 条件不满足就跳过并记录
    if (b.cond && !cond[b.cond]) { skipped.push({ ...b, reason: `条件未满足(${b.cond})` }); continue }
    let v = b.value
    if (b.maxStacks != null) v *= Math.max(0, Math.min(Math.trunc(attrValue(b.maxStacks)), Math.trunc(attrValue(cond.stacks))))
    if (!v) continue
    switch (b.key) {
      case 'atkPct':
        // 百分比攻击加在**白值**上（这是关键口径）
        attr.atk = (attr.atk || 0) + whiteAtk * v
        break
      case 'hpPct':
        attr.hp = (attr.hp || 0) + whiteHp * v
        break
      case 'defPct':
        attr.def = (attr.def || 0) + whiteDef * v
        break
      case 'cpct': attr.cpct = (attr.cpct || 0) + v * 100; break
      case 'cdmg': attr.cdmg = (attr.cdmg || 0) + v * 100; break
      case 'dmg': attr.dmg = (attr.dmg || 0) + v * 100; break
      case 'mastery': attr.mastery = (attr.mastery || 0) + v; break
      case 'recharge': attr.recharge = (attr.recharge || 0) + v * 100; break
      default: skipped.push({ ...b, reason: '未知字段' }); continue
    }
    applied.push(b)
  }

  // 转化类：用（可能已被前面加过的）attr 值算
  for (const c of convs) {
    if (c.cond && !cond[c.cond]) { skipped.push({ ...c, reason: `条件未满足(${c.cond})` }); continue }
    const srcVal = c.from === 'hp' ? (attr.hp || 0)
      : c.from === 'def' ? (attr.def || 0)
        : c.from === 'atk' ? (attr.atk || 0)
          : (attr.mastery || 0)
    if (c.to === 'atk') attr.atk = (attr.atk || 0) + srcVal * c.value
    else if (c.to === 'hp') attr.hp = (attr.hp || 0) + srcVal * c.value
    else if (c.to === 'def') attr.def = (attr.def || 0) + srcVal * c.value
    else if (c.to === 'mastery') attr.mastery = (attr.mastery || 0) + srcVal * c.value
    applied.push(c)
  }

  return { attr, applied, skipped }
}

/* ============================== 套装效果 ============================== */

/**
 * 套装效果解析。工具数据里没有套装表（在 miao 的 artifact/data.json 里），
 * 这里只做「已知高频套装」的硬编码，其余返回空并在 unparsed 里标注。
 * 后续可把 miao 的套装数据也抽进来（artifact/calc.js 是代码，需另做表）。
 */
const KNOWN_SETS = {
  // 影中沉凝的幻灭（桑多涅毕业套）：2件套攻击力+18%，4件套对超导/星超导敌人加伤与暴击率
  影中沉凝的幻灭: {
    2: [{ key: 'atkPct', value: 0.18, note: '2件套攻击力+18%' }],
    4: [
      { key: 'cpct', value: 0.16, cond: 'enemySuperconduct', note: '4件套：攻击超导/星超导敌人暴击率+16%' },
      { key: 'superconductBonus', value: 0.80, note: '4件套：超导反应伤害+80%' },
      { key: 'directConductBonus', value: 0.40, note: '4件套：星超导直伤+40%' },
    ],
  },
  绝缘之旗印: {
    2: [{ key: 'recharge', value: 0.20, note: '2件套充能+20%' }],
    4: [{ key: 'burstFromRecharge', value: 0.25, note: '4件套按充能转爆发增伤（上限75%）' }],
  },
  炽烈的炎之魔女: {
    2: [{ key: 'dmg', value: 0.15, note: '2件套火伤+15%' }],
    4: [{ key: 'ampBonus', value: 0.15, cond: 'pyroRelated', note: '4件套：蒸发、融化增伤' }],
  },
  翠绿之影: {
    2: [{ key: 'dmg', value: 0.15, note: '2件套风伤+15%' }],
    4: [{ key: 'resReduction', value: 0.40, cond: 'swirl', note: '4件套扩散减抗40%' }],
  },
  绝缘: {
    2: [{ key: 'recharge', value: 0.20 }],
    4: [{ key: 'burstFromRecharge', value: 0.25 }],
  },
  // 7.4 新套装（wiki meta-gs/artifact/calc.js 已收录）
  肇史之遗: {
    2: [{ key: 'atkPct', value: 0.18, note: '2件套攻击力+18%' }],
    4: [{ key: 'cpct', value: 0.40, cond: 'stellar', note: '4件套：冰元素星烁反应伤害暴击率+40%' }],
  },
  遥天奉翠华引: {
    2: [{ key: 'recharge', value: 0.20, note: '2件套充能+20%' }],
    4: [{ key: 'skillBurstBonus', value: 0.25, note: '4件套：元素战技与元素爆发伤害+25%' }],
  },
}

/**
 * @param {string} setName 套装名
 * @param {number} count   件数（2 或 4）
 * @returns {{buffs: Array, unparsed: string[]}}
 */
export function parseSetBonus (setName, count = 4) {
  const known = KNOWN_SETS[setName]
  if (!known) return { buffs: [], unparsed: [`套装「${setName}」未内置效果`] }
  const buffs = []
  if (count >= 2 && known[2]) buffs.push(...known[2].map(b => ({ ...b, source: 'set', setName })))
  if (count >= 4 && known[4]) buffs.push(...known[4].map(b => ({ ...b, source: 'set', setName })))
  return { buffs, unparsed: [] }
}

/** 已内置的套装名 */
export function knownSets () {
  return Object.keys(KNOWN_SETS)
}

/* ============================== 元素共鸣 ============================== */

/**
 * 元素共鸣（队伍级）。只在触发条件下生效。
 * @param {string[]} elems 队伍元素列表（如 ['冰','冰','火','雷']）
 * @returns {{buffs: Array, notes: string[]}}
 */
export function parseResonance (elems = []) {
  const count = {}
  for (const e of elems) count[e] = (count[e] || 0) + 1
  const buffs = []
  const notes = []

  if ((count.冰 || 0) >= 2) {
    // 注意：双冰共鸣的暴击率**只在敌人处于冰元素附着或冻结状态时生效**，
    // 不是无条件 +15%。所以 cond 必须有调用方按实际附着状态判定：
    //   - 静态计算（#角色评价）里由用户/场景假定
    //   - 时序模拟里由 element.js 的附着引擎逐击给出（敌人当前 aura 是否含冰/冻结）
    buffs.push({
      key: 'cpct',
      value: 0.15,
      cond: 'enemyCryoOrFrozen',
      source: 'resonance',
      note: '双冰共鸣：敌人处于冰元素附着或冻结状态时暴击率+15%',
    })
    notes.push('双冰共鸣（需敌人冰附着/冻结）')
  }
  if ((count.火 || 0) >= 2) {
    buffs.push({ key: 'atkPct', value: 0.25, source: 'resonance', note: '双火共鸣：攻击力+25%' })
    notes.push('双火共鸣')
  }
  if ((count.水 || 0) >= 2) {
    buffs.push({ key: 'hpPct', value: 0.25, source: 'resonance', note: '双水共鸣：生命上限+25%' })
    notes.push('双水共鸣')
  }
  if ((count.雷 || 0) >= 2) {
    notes.push('双雷共鸣：元素微粒回复（充能向）')
  }
  if ((count.岩 || 0) >= 2) {
    buffs.push({ key: 'shieldStr', value: 0.15, source: 'resonance', note: '双岩共鸣：护盾强效+15%' })
    notes.push('双岩共鸣')
  }
  if ((count.风 || 0) >= 2) {
    notes.push('双风共鸣：体力消耗/移速（不影响伤害）')
  }
  if ((count.草 || 0) >= 2) {
    buffs.push({ key: 'mastery', value: 50, source: 'resonance', note: '双草共鸣：精通+50' })
    notes.push('双草共鸣')
  }

  // 元素种类 ≥4 种 → 「万金油」
  // 四元素共鸣提升己方抗性，不给敌人施加减抗。
  if (Object.keys(count).filter(Boolean).length >= 4) notes.push('四元素共鸣（自身抗性，不影响伤害）')

  return { buffs, notes }
}

export { parseSteps, stepAt }
export default {
  parseWeaponSkill, applyBuffs, parseSetBonus, parseResonance,
  knownSets, parseSteps, stepAt,
}
