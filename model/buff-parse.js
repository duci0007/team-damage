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

/** 统一文本：全角百分号/括号、零宽字符会干扰档位与关键词匹配 */
function normalizeText (str) {
  return String(str)
    .replace(/％/g, '%')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
}

/**
 * 精炼/档位数组解析。
 *   "20%/25%/30%/35%/40%" → [0.2,0.25,0.3,0.35,0.4]
 *   "60/75/90/105/120点"  → [60,75,90,105,120]（元素精通按点数计，不能再除以100）
 */
function parseSteps (str) {
  const s = normalizeText(str).replace(/[()]/g, '')
  const isPercent = /%/.test(s)
  const parts = s.split('/').map(p => p.replace(/%/g, '').trim())
  const nums = parts.map(p => parseFloat(p)).filter(Number.isFinite)
  if (!nums.length) return null
  return isPercent ? nums.map(n => n / 100) : nums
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
  { re: /暴击率|暴击(?!伤害|伤)/, key: 'cpct' },
  { re: /元素充能效率|充能效率|充能/, key: 'recharge' },
  { re: /元素精通|精通/, key: 'mastery' },
  { re: /元素伤害|伤害加成|造成的伤害|伤害提高|伤害提升|伤害增加/, key: 'dmg' },
  { re: /生命值上限|生命值/, key: 'hpPct' },
  { re: /防御力/, key: 'defPct' },
  { re: /攻击力/, key: 'atkPct' },
]

/** 限定某类招式的增伤/暴击必须按招式生效，不能写入全局 attr */
function parseScope (label, key) {
  if (!['dmg', 'cpct', 'cdmg'].includes(key)) return null
  // 同一句里用顿号并列了多项不同属性时，只取最近一个数值之后的招式限定词，
  // 避免把前一项「元素战技伤害」错误套到后面的「暴击率」上。
  const trailing = [...label.matchAll(/\d+(?:\.\d+)?%?/g)].at(-1)
  const text = trailing ? label.slice(trailing.index + trailing[0].length) : label
  const scope = []
  if (/普通攻击|普攻/.test(text)) scope.push('normal')
  if (/重击|蓄力/.test(text)) scope.push('charged')
  if (/下落/.test(text)) scope.push('plunge')
  if (/元素战技|战技/.test(text)) scope.push('skill')
  if (/元素爆发|爆发/.test(text)) scope.push('burst')
  return scope.length ? scope : null
}

/** 找出文本里第一个「XX提高/提升/增加 a/b/c」模式，返回 {key, steps, cond} */
function findStatPattern (text) {
  const t = normalizeText(text)
  // 形如 "攻击力提高20%/25%/30%/35%/40%"、"元素精通提升(60/75/90/105/120)点"
  const num = '\\d+(?:\\.\\d+)?'
  const value = `(?:[（(]\\s*)?${num}%?(?:\\s*\\/\\s*${num}%?)*(?:\\s*[）)])?`
  const re = new RegExp(`([^，。；]{0,30}?)(提高|提升|增加|获得|上升)(\\s*${value})`, 'g')
  const out = []
  let m
  while ((m = re.exec(t))) {
    const [, label, verb, valStr] = m
    // 同一段里只允许取最近一个数值之后的属性名：
    //   「攻击力提升20%、暴击率提升10%」的暴击率不能带上前面的攻击力；
    //   「攻击力和防御力提高4%」则两项都要保留。
    const lastNum = [...label.matchAll(/\d+(?:\.\d+)?%?/g)].at(-1)
    const effective = lastNum ? label.slice(lastNum.index + lastNum[0].length) : label
    const keys = []
    for (const s of STAT_KEYS) {
      const hits = [...effective.matchAll(new RegExp(s.re.source, 'g'))]
      const last = hits.at(-1)
      if (last) keys.push({ key: s.key, index: last.index })
    }
    if (!keys.length) continue
    const steps = parseSteps(valStr)
    if (!steps) continue
    const seen = new Set()
    for (const { key } of keys.sort((a, b) => a.index - b.index)) {
      if (seen.has(key)) continue
      seen.add(key)
      if (/反应/.test(label) && ['dmg', 'cpct', 'cdmg'].includes(key)) {
        out.push({ key, label: label.trim(), verb, steps, raw: m[0], reactionOnly: true })
        continue
      }
      const hasPercent = /%/.test(valStr)
      const flatKey = !hasPercent && key === 'atkPct' && /攻击力/.test(label)
        ? 'atkFlat'
        : !hasPercent && key === 'hpPct' && /生命值/.test(label)
          ? 'hpFlat'
          : !hasPercent && key === 'defPct' && /防御力/.test(label) ? 'defFlat' : key
      out.push({
        key: flatKey, label: label.trim(), verb, steps, raw: m[0],
        scope: parseScope(label, flatKey),
      })
    }
  }
  return out
}

/**
 * 解析「基于X的Y%，获得Z加成」这类转化效果。
 * 例："基于装备该武器的角色生命值上限的1.2%/1.5%/1.8%/2.1%/2.4%，获得攻击力加成"
 */
function findConversion (text) {
  const t = normalizeText(text)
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

/** 句子里出现条件词就标记，由调用方决定是否启用 */
function clauseCondition (clause) {
  if (/生命值低于\s*\d+%/.test(clause)) return 'lowHpEnemy'
  if (/史莱姆/.test(clause)) return 'slimeEnemy'
  if (/生命之契[^。；]{0,20}(?:大于等于|不低于|至少|大于)/.test(clause)) return 'highLifeBond'
  if (/击败敌人后/.test(clause)) return 'afterKill'
  if (/若在发射后的[^。；]{0,12}内击中/.test(clause)) return 'fastHit'
  if (/不处于护盾庇护下/.test(clause)) return 'noShield'
  if (/护盾庇护下|处于护盾庇护/.test(clause)) return 'shielded'
  if (/不论[^。；]{0,20}(?:场上|前台)[^。；]{0,20}(?:队伍后台|后台)/.test(clause)) return 'enemyNearby'
  if (/(?:周围|附近)存在敌人/.test(clause)) return 'enemyNearby'
  if (/处于队伍后台|队伍后台/.test(clause)) return 'offField'
  if (/受到伤害后/.test(clause)) return 'afterHit'
  if (/施放元素战技或元素爆发|施放元素战技|施放元素爆发/.test(clause)) return 'afterSkill'
  if (/元素战技命中敌人时/.test(clause)) return 'skillHit'
  if (/元素爆发命中敌人时/.test(clause)) return 'burstHit'
  if (/当前生命值提升或降低时/.test(clause)) return 'hpChange'
  if (/进行下落攻击时|下落攻击命中敌人/.test(clause)) return 'plungeAction'
  if (/若相同|若不同|队伍中每个其他角色|以外的附近角色/.test(clause)) return 'partyComp'
  if (/宣叙调|咏叹调|间奏曲/.test(clause)) return 'randomTheme'
  if (/月兆|辉映/.test(clause)) return 'specialTeam'
  if (/命中|触发|拾取|拥有\s*\d+\s*枚|持续期间内|处于[^，。；]{0,16}状态|造成.{0,8}元素伤害后|获得.{0,12}效果|时[，,内]|时$|后[，,]/.test(clause)) return 'weaponTrigger'
  return null
}

/** 「对处于火/雷元素影响下的敌人」按当前命中前的敌方附着逐击判断。 */
function enemyAuraCondition (clause) {
  const m = /对于?处于([^，。；]{0,24}?)影响下的敌人/.exec(clause)
  if (!m) return null
  const elements = [[/火/, 'pyro'], [/水/, 'hydro'], [/雷/, 'electro'], [/冰/, 'cryo'], [/草/, 'dendro']]
    .map(([re, elem]) => ({ elem, index: m[1].search(re) }))
    .filter(x => x.index >= 0)
    .sort((a, b) => a.index - b.index)
    .map(x => x.elem)
  return elements.length ? { cond: 'enemyElementalAura', enemyElements: elements } : null
}

/** 仅作用于队友的增益不能套到装备者身上。 */
function isOtherAllyEffect (label) {
  return /除装备者以外|除装备者外|队伍中附近的其他角色|队伍中附近的当前场上角色|队伍中其他角色|队伍中所有其他角色/.test(label)
}

/**
 * 按时间/能量/生命/层数动态缩放或封顶的条款，不能把其中单个数字当作固定常驻增益。
 * 例如「每1点元素能量上限使爆发伤害提高0.12%，至多提高80%」。
 */
function isDynamicClause (clause) {
  if (/[)）]\s*\/\s*[（(]/.test(clause)) return true
  if (/魔导[·・]秘仪/.test(clause)) return true
  if (/上述[^。；\n]{0,24}(?:伤害提升)?效果[^。；\n]{0,16}?(?:提高|提升|增加)\s*\d/.test(clause)) return true
  return /每\s*\d+(?:\.\d+)?\s*(?:点|枚|位)/.test(clause) ||
    /每\s*(?:有|存在)\s*[一\d]/.test(clause) ||
    /每\s*层/.test(clause) ||
    /每\s*\d+(?:\.\d+)?\s*秒[^。；\n]{0,60}?(?:提高|提升|增加)/.test(clause) ||
    /每经过\s*\d+(?:\.\d+)?\s*秒/.test(clause) ||
    /每存在\s*[一\d]/.test(clause) ||
    /元素类型与装备者(?:相同|不同)/.test(clause) ||
    /至多(?:使|让|通过)[^，。；]{0,24}?(?:提高|提升|增加)/.test(clause) ||
    /通过这种方式[^，。；]{0,24}?(?:提高|提升|增加)/.test(clause) ||
    /上述效果[^。；\n]{0,30}?(?:额外|进一步)(?:提高|提升|增加)/.test(clause) ||
    /效果(?:中[^。；\n]{0,12})?额外(?:提高|提升|增加)/.test(clause) ||
    /提升至\s*\d+(?:\.\d+)?%/.test(clause)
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

  const text = normalizeText(skillText)
  // 拆成分句（按 。 ； 分），逐句判断条件
  const clauses = text.split(/[。；]/).map(s => s.trim()).filter(Boolean)
  const groups = []

  for (let ci = 0; ci < clauses.length; ci++) {
    const clause = clauses[ci]
    if (isDynamicClause(clause)) {
      if (/\d/.test(clause)) unparsed.push(clause.slice(0, 80))
      continue
    }
    const stats = findStatPattern(clause)
    const convs = findConversion(clause)
    if (!stats.length && !convs.length) {
      if (/提高|提升|增加|获得/.test(clause) && /\d/.test(clause)) unparsed.push(clause.slice(0, 60))
      continue
    }

    const auraCond = enemyAuraCondition(clause)
    const clauseCond = auraCond?.cond || clauseCondition(clause)
    const stackM = clause.match(/(?:最多|至多)叠加\s*(\d+)\s*[层次]/)
    if (stats.some(s => s.reactionOnly)) unparsed.push(clause.slice(0, 80))
    const before = buffs.length
    for (const s of stats.filter(s => !s.reactionOnly && !isOtherAllyEffect(s.label))) {
      buffs.push({
        key: s.key,
        value: stepAt(s.steps, affix),
        source: 'weapon',
        cond: clauseCond,
        ...(auraCond ? { enemyElements: auraCond.enemyElements } : {}),
        ...(s.scope ? { scope: s.scope } : {}),
        ...(stackM ? { maxStacks: Number(stackM[1]) } : {}),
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
        ...(stackM ? { maxStacks: Number(stackM[1]) } : {}),
        note: c.raw.slice(0, 50),
      })
    }
    if (buffs.length > before) groups.push({ ci, from: before, to: buffs.length })
  }
  // 「该效果至多叠加N层」「上述两种效果各自……至多叠加N次」通常写在下一句。
  for (let ci = 0; ci < clauses.length; ci++) {
    if (groups.some(g => g.ci === ci)) continue
    const clause = clauses[ci]
    if (!/^(?:该效果|此效果|上述)/.test(clause)) continue
    const stack = clause.match(/(?:最多|至多)叠加\s*(\d+)\s*[层次]/)
    if (!stack) continue
    const count = /上述两种|上述两种效果/.test(clause) ? 2 : 1
    for (const group of groups.filter(g => g.ci < ci).slice(-count)) {
      for (const b of buffs.slice(group.from, group.to)) {
        if (b.maxStacks == null) b.maxStacks = Number(stack[1])
      }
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
      case 'atkFlat': attr.atk = (attr.atk || 0) + v; break
      case 'hpFlat': attr.hp = (attr.hp || 0) + v; break
      case 'defFlat': attr.def = (attr.def || 0) + v; break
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
    let value = c.value
    if (c.maxStacks != null) value *= Math.max(0, Math.min(Math.trunc(attrValue(c.maxStacks)), Math.trunc(attrValue(cond.stacks))))
    if (!value) continue
    const srcVal = c.from === 'hp' ? (attr.hp || 0)
      : c.from === 'def' ? (attr.def || 0)
        : c.from === 'atk' ? (attr.atk || 0)
          : (attr.mastery || 0)
    if (c.to === 'atk') attr.atk = (attr.atk || 0) + srcVal * value
    else if (c.to === 'hp') attr.hp = (attr.hp || 0) + srcVal * value
    else if (c.to === 'def') attr.def = (attr.def || 0) + srcVal * value
    else if (c.to === 'mastery') attr.mastery = (attr.mastery || 0) + srcVal * value
    applied.push({ ...c, value })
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
    2: [{ key: 'dmg', value: 0.15, element: 'pyro', note: '2件套火伤+15%' }],
    4: [{ key: 'ampBonus', value: 0.15, cond: 'pyroRelated', note: '4件套：蒸发、融化增伤' }],
  },
  翠绿之影: {
    2: [{ key: 'dmg', value: 0.15, element: 'anemo', note: '2件套风伤+15%' }],
    4: [{ key: 'resReduction', value: 0.40, cond: 'swirl', note: '4件套扩散减抗40%' }],
  },
  绝缘: {
    2: [{ key: 'recharge', value: 0.20 }],
    4: [{ key: 'burstFromRecharge', value: 0.25 }],
  },
  // 7.4 新套装：本地单招路径只保留可确定的 2 件套效果；4 件套随层数/场上时间变化，
  // 不能简写成常驻暴击，整队由 gcsim 结算。
  肇史之遗: {
    2: [{ key: 'atkPct', value: 0.18, note: '2件套攻击力+18%' }],
  },
  遥天奉翠华引: {
    2: [{ key: 'recharge', value: 0.20, note: '2件套充能+20%' }],
  },
  // 常见输出套装：2件套元素/属性加成由面板或通用路径结算；
  // 4件套的招式限定增伤按招式作用域结算，不写入全局元素伤。
  角斗士的终幕礼: {
    2: [{ key: 'atkPct', value: 0.18, note: '2件套攻击力+18%' }],
    4: [{
      key: 'dmg', value: 0.35, scope: ['normal'],
      weaponTypes: ['sword', 'claymore', 'polearm'],
      note: '4件套：单手剑/双手剑/长柄武器普通攻击伤害+35%',
    }],
  },
  流浪大地的乐团: {
    2: [{ key: 'mastery', value: 80, note: '2件套元素精通+80' }],
    4: [{
      key: 'dmg', value: 0.35, scope: ['charged'],
      weaponTypes: ['bow', 'catalyst'],
      note: '4件套：弓/法器重击伤害+35%',
    }],
  },
  昔日宗室之仪: {
    2: [{ key: 'dmg', value: 0.20, scope: ['burst'], note: '2件套元素爆发伤害+20%' }],
  },
  黄金剧团: {
    2: [{ key: 'dmg', value: 0.20, scope: ['skill'], note: '2件套元素战技伤害+20%' }],
    4: [
      { key: 'dmg', value: 0.25, scope: ['skill'], note: '4件套元素战技伤害+25%' },
      {
        key: 'dmg', value: 0.25, scope: ['skill'], cond: 'offField',
        note: '4件套：处于队伍后台时元素战技伤害额外+25%',
      },
    ],
  },
  逐影猎人: {
    2: [{ key: 'dmg', value: 0.15, scope: ['normal', 'charged'], note: '2件套普通攻击与重击伤害+15%' }],
    4: [{
      key: 'cpct', value: 0.12, cond: 'hpChange', maxStacks: 3,
      note: '4件套：生命值变化后暴击率+12%，最多3层',
    }],
  },
  沉沦之心: {
    2: [{ key: 'dmg', value: 0.15, element: 'hydro', note: '2件套水元素伤害+15%' }],
    4: [{
      key: 'dmg', value: 0.30, scope: ['normal', 'charged'], cond: 'afterSkill',
      note: '4件套：施放战技后普通攻击与重击伤害+30%',
    }],
  },
  逆飞的流星: {
    2: [{ key: 'shieldStr', value: 0.35, note: '2件套护盾强效+35%' }],
    4: [{
      key: 'dmg', value: 0.40, scope: ['normal', 'charged'], cond: 'shielded',
      note: '4件套：护盾庇护下普通攻击与重击伤害+40%',
    }],
  },
  冰风迷途的勇士: {
    2: [{ key: 'dmg', value: 0.15, element: 'cryo', note: '2件套冰元素伤害+15%' }],
    4: [
      { key: 'cpct', value: 0.20, cond: 'enemyCryoOrFrozen', note: '4件套：攻击冰附着/冻结敌人暴击率+20%' },
      { key: 'cpct', value: 0.20, cond: 'enemyFrozen', note: '4件套：敌人冻结时暴击率额外+20%' },
    ],
  },
  如雷的盛怒: {
    2: [{ key: 'dmg', value: 0.15, element: 'electro', note: '2件套雷元素伤害+15%' }],
  },
  深林的记忆: {
    2: [{ key: 'dmg', value: 0.15, element: 'dendro', note: '2件套草元素伤害+15%' }],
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
  if (count >= 4 && !known[4]) {
    return { buffs, unparsed: [`套装「${setName}」4件套效果未在本地路径完整建模`] }
  }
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
    buffs.push({
      key: 'dmg', value: 0.15, cond: 'shielded', source: 'resonance',
      note: '双岩共鸣：护盾庇护下造成的伤害+15%',
    })
    notes.push('双岩共鸣（护盾庇护下伤害+15%；岩伤减岩抗由整队引擎结算）')
  }
  if ((count.风 || 0) >= 2) {
    notes.push('双风共鸣：体力消耗/移速（不影响伤害）')
  }
  if ((count.草 || 0) >= 2) {
    // 基础 +50 精通常驻；触发燃烧/激化/绽放后附近角色再 +30（6秒）。
    buffs.push({ key: 'mastery', value: 50, source: 'resonance', note: '双草共鸣：元素精通+50' })
    buffs.push({
      key: 'mastery', value: 30, cond: 'dendroReaction', source: 'resonance',
      note: '双草共鸣：触发草元素反应后元素精通+30（6秒）',
    })
    notes.push('双草共鸣（基础+50；草反应后6秒内+30）')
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
