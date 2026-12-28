/**
 * 独立伤害计算门面 — 一条完整的「角色 → 伤害」链路，不读任何 calc.js
 *
 * 链路：
 *   1. 取 7.2 数据（基础三围 / 天赋倍率 / 武器白值）
 *   2. 读 miao 面板（若有）拿真实圣遗物与最终属性；没有面板则用 data 里的基础值
 *   3. 收集增益：武器被动（文本解析）+ 套装 + 共鸣 + 角色天赋（内建表）
 *   4. 调用 dmg-core 算乘区
 *   5. 输出：逐技能伤害 + 汇总
 *
 * ── 定位 ─────────────────────────────────────────────
 * 这是「第二条计算路径」，与 miao 的 calc.js 并存：
 *   - miao 有 calc.js → 用它（精度最高，作者手写过机制）
 *   - miao 没有 / 返回 null → 用本引擎（7.2 数据兜底）
 *   - 两者都有 → 可交叉校验（见 crossCheckWithMiao）
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { calcHits, defenseZone, resistanceZone } from './dmg-core.js'
import { parseWeaponSkill, applyBuffs, parseSetBonus, parseResonance } from './buff-parse.js'

const _dirname = path.dirname(fileURLToPath(import.meta.url))

/* ============================== 7.2 数据访问 ============================== */

let _c72 = null
async function c72 () {
  if (_c72) return _c72
  _c72 = await import('./calc72.js')
  return _c72
}

/** 角色元素名（中文）→ 7.2 的元素目录名 */
const ELEM_ZH = { pyro: '火', hydro: '水', anemo: '风', electro: '雷', dendro: '草', cryo: '冰', geo: '岩' }

/* ============================== 角色天赋增益（内建） ============================== */

/**
 * 角色自身天赋/命座里「直接影响伤害数字」的部分。
 * 7.2 数据只有命座**文字**，无法自动解析；这里手工维护高频项。
 * 每项：{ name, cond, buffs:[{key,value}], cons? }
 * 未收录的角色不会有天赋增益（会在 warnings 里标注）。
 */
const CHAR_PASSIVES = {
  桑多涅: [
    { name: '天赋·星超导基础增伤', cond: 'stellar', buffs: [{ key: 'stellarFromAtk', value: 0.007, cap: 0.14 }] },
    { name: '天赋·攻击转精通', cond: null, buffs: [{ key: 'masteryFromAtk', value: 0.08, cap: 160 }] },
    { name: '1命·星超导+30%', cond: 'stellar', cons: 1, buffs: [{ key: 'stellarBonus', value: 0.30 }] },
    { name: '6命·星超导擢升+20%', cond: 'stellar', cons: 6, buffs: [{ key: 'elevated', value: 0.20 }] },
  ],
  奥黛塔: [
    { name: '天赋·星烁反应基础增伤', cond: 'stellar', buffs: [{ key: 'stellarFromAtk', value: 0.007, cap: 0.14 }] },
    { name: '2命·冰雷风减抗20%', cond: null, cons: 2, buffs: [{ key: 'resReduction', value: 0.20 }] },
  ],
  胡桃: [
    { name: '天赋·血之灶火（生命<50%）', cond: 'halfBlood', buffs: [{ key: 'dmg', value: 0.33 }] },
    { name: '1命·重击不耗体力', cond: 'charged', cons: 1, buffs: [] },
  ],
  雷电将军: [
    { name: '天赋·充能转雷伤', cond: null, buffs: [{ key: 'dmgFromRecharge', value: 0.4 }] },
    { name: '2命·爆发无视60%防御', cons: 2, buffs: [{ key: 'burstIgnoreDef', value: 0.60 }] },
  ],
}

/* ============================== 面板获取 ============================== */

/**
 * 取角色面板。
 * @param {string} uid
 * @param {string} charName
 * @param {Object} [avatarOverride] 本次换装/天赋变体；不得再从 UID 读出原面板覆盖。
 * @returns {{attr, white, av, artis, warnings}}
 */
export async function loadPanel (uid, charName, avatarOverride = null) {
  const warnings = []
  let av = avatarOverride
  if (!av) {
    try {
      const { Player, Character } = await import(pathToFileURL(path.join(_dirname, '../../miao-plugin/models/index.js')).href)
      const char = Character.get(charName, 'gs')
      if (char) av = Player.create(String(uid), 'gs').getProfile(char.id)
    } catch (err) {
      warnings.push('miao 面板读取失败：' + err.message)
    }
  }

  const C = await c72()
  const base = C.baseStats(charName, av?.level || 90, false) || {}

  let attr
  if (av?.attr) {
    // 有面板：用面板最终属性（含圣遗物）
    const a = av.attr
    attr = {
      atk: a.atk, hp: a.hp, def: a.def, mastery: a.mastery,
      cpct: a.cpct, cdmg: a.cdmg, recharge: a.recharge, dmg: a.dmg,
    }
  } else {
    // 无面板：只用基础三围（伤害会显著偏低，明确标注）
    attr = {
      atk: base.atk || 0, hp: base.hp || 0, def: base.def || 0,
      mastery: 0, cpct: base.cpct ?? 5, cdmg: base.cdmg ?? 50, recharge: 100, dmg: 0,
    }
    warnings.push('无面板数据：仅用 7.3 基础三围，伤害显著偏低（缺圣遗物/武器）')
  }

  // 白值（百分比增益的基数）
  const weaponName = av?.weapon?.name
  const weaponType = av?.weapon?.type || av?.char?.weaponType || null
  const w72 = weaponName ? C.weaponStats(weaponName, weaponType, av?.weapon?.level || 90) : null
  // 实际等级和突破前后的白值由 miao 面板决定；静态表只在这些字段缺失时兜底。
  const whiteAtk = av?.attr?.atkBase ?? ((base.atk || 0) + (w72?.atk || 0))
  const whiteHp = av?.attr?.hpBase ?? base.hp ?? 0
  const whiteDef = av?.attr?.defBase ?? base.def ?? 0

  return {
    uid: String(uid), name: charName, av, charName,
    attr, white: { atk: whiteAtk, hp: whiteHp, def: whiteDef },
    weapon: { name: weaponName, affix: av?.weapon?.affix || 1, type: weaponType, data: w72 },
    artis: av?.artis || null,
    base,
    warnings,
  }
}

/* ============================== 增益收集 ============================== */

/**
 * 收集一个角色的全部增益（武器 + 套装 + 共鸣 + 天赋）。
 * @param {Object} panel loadPanel 的返回
 * @param {Object} ctx {teamElems, enemy:{}}
 */
export async function collectBuffs (panel, ctx = {}) {
  const buffs = []
  const warnings = []
  const notes = []

  // 1) 武器被动
  if (panel.weapon?.data?.skill) {
    const r = parseWeaponSkill(panel.weapon.data.skill, panel.weapon.affix || 1, ctx.cond || {})
    buffs.push(...r.buffs)
    warnings.push(...r.unparsed.map(u => `武器效果未解析：${u}`))
  }

  // 2) 套装
  const setCount = { ...panel.artis?.sets }
  if (!Object.keys(setCount).length) {
    panel.artis?.forEach?.(a => { if (a?.set) setCount[a.set] = (setCount[a.set] || 0) + 1 })
  }
  for (const [name, n] of Object.entries(setCount)) {
    if (n < 2) continue
    const r = parseSetBonus(name, n >= 4 ? 4 : 2)
    buffs.push(...r.buffs)
    if (r.unparsed.length) warnings.push(...r.unparsed)
  }

  // 3) 元素共鸣（队伍级）
  if (ctx.teamElems?.length) {
    const r = parseResonance(ctx.teamElems)
    buffs.push(...r.buffs)
    notes.push(...r.notes)
  }

  // 4) 角色天赋/命座
  const cons = panel.av?.cons || 0
  const passives = CHAR_PASSIVES[panel.name] || []
  if (!passives.length) warnings.push(`角色「${panel.name}」的天赋/命座增益未收录（伤害可能偏低）`)
  for (const p of passives) {
    if (p.cons && cons < p.cons) continue
    if (p.cond && !(ctx.cond?.[p.cond])) continue
    buffs.push(...p.buffs.map(b => ({ ...b, source: 'passive', note: p.name })))
  }

  const level = key => ctx.talentLv?.[key] ?? panel.av?.talent?.[key]?.level ?? panel.av?.originalTalent?.[key] ?? 9
  if (panel.name === '桑多涅' && cons >= 2 && ctx.cond?.charged && ctx.cond?.stellar) {
    // 只计本次发射前已累积的层数，不借用极星辉域层数，也不默认满层。
    const stacks = Math.max(0, Math.min(3, Math.trunc(Number(ctx.cond.stacks) || 0)))
    buffs.push({ key: 'rayCdmg', value: (40 + 20 * stacks) / 100, source: 'passive', note: '2命·星超导冷凝射线暴伤（' + stacks + '层）' })
  }
  if (panel.name === '胡桃' && ctx.cond?.skillActive) {
    const rate = (await c72()).talentDamage(panel.name, '元素战技', '攻击力提高', level('e'))?.mult
    if (rate) buffs.push({ key: 'atkFromHp', value: rate, cap: (panel.white?.atk || 0) * 4, source: 'passive', note: 'E·彼岸蝶舞（生命转攻击）' })
  }
  if (panel.name === '奥黛塔' && ctx.cond?.stellar && ctx.cond?.burstActive) {
    const rate = (await c72()).talentDamage(panel.name, '元素爆发', '雪鹄之梦星烁反应伤害提升', level('q'))?.mult
    if (rate) buffs.push({ key: 'stellarBonus', value: rate, source: 'passive', note: 'Q·雪鹄之梦' })
  }

  // 独立单击只有在调用方提供时间线和命中时间时才能确定层数，不能默认满层。
  const huacai = Number.isFinite(ctx.at) && ctx.scheduler?.huacaiAt?.(ctx.at, panel.name)
  if (huacai) {
    const { stellarConduct, atkPct, elevated } = huacai.data
    for (const [key, value] of Object.entries({ stellarBonus: stellarConduct, atkPct, elevated })) {
      if (value) buffs.push({ key, value: value / 100, source: 'passive', note: huacai.title })
    }
  }
  return { buffs, warnings, notes, setCount }
}

/* ============================== 应用增益 ============================== */

/**
 * 把增益应用到面板属性上。
 *
 * ⚠️ 核心口径：**面板属性已经是游戏内的最终值**，其中已包含
 * 「武器常驻被动 + 圣遗物套装 + 圣遗物主副词条 + 角色突破」等一切无条件加成。
 * 所以独立引擎只应叠加「面板里没有的」部分：
 *   - 条件类增益（残血敌人 +60% 攻击、护盾下 +生命、超导敌人 +暴击率…）
 *   - 队伍/共鸣类增益（双冰 +15% 暴击、双火 +25% 攻击…）
 * 无条件增益（狼末常驻 30%、幻灭 2 件套 18%）必须**排除**，
 * 否则会重复计算 —— 实测桑多涅重击扫射会从 3804 虚增到 4330（+14%）。
 *
 * @param {Object} panel
 * @param {Array} buffs
 * @param {Object} ctx {cond, trustPanel:boolean}
 * @returns {{attr, applied, skipped, warnings, extra}}
 */
export function applyAll (panel, buffs, ctx = {}) {
  const warnings = []
  const extra = {
    elevated: 0, stellarBonus: 0, fypct: 0, resReduction: 0, ignoreDef: 0, defReduction: 0,
    ampBonus: 0, reactionBonus: 0, burstBonus: 0, skillBurstBonus: 0, burstIgnoreDef: 0, rayCdmg: 0,
    superconductBonus: 0, directConductBonus: 0,
  }
  // trustPanel 默认 true：面板来自游戏，已含无条件加成
  const trustPanel = ctx.trustPanel !== false

  // 特殊字段（不进 attr，供乘区用）
  const special = []
  const normal = []
  const skippedUncond = []
  for (const b of buffs) {
    const isSpecial = Object.hasOwn(extra, b.key) || ['masteryFromAtk', 'atkFromHp', 'dmgFromRecharge', 'burstFromRecharge', 'stellarFromAtk'].includes(b.key)
    // 无条件 + 面板可信 → 该增益已在面板里，跳过
    if (trustPanel && !b.cond && (b.source === 'weapon' || (b.source === 'set' && !isSpecial))) {
      skippedUncond.push(b)
      continue
    }
    if (isSpecial) special.push(b)
    else normal.push(b)
  }
  if (skippedUncond.length) {
    warnings.push(`已跳过 ${skippedUncond.length} 条无条件增益（面板已含）：` +
      skippedUncond.map(b => `${b.key}+${b.value}`).join('、'))
  }

  // 先结算常规加成，再按受益后的生命、充能、攻击等值计算转化。
  const r = applyBuffs(panel.attr, {
    whiteAtk: panel.white?.atk || 0,
    whiteHp: panel.white?.hp || 0,
    whiteDef: panel.white?.def || 0,
    cond: ctx.cond,
  }, normal)
  const a = r.attr
  for (const b of special) {
    if (b.cond && !ctx.cond?.[b.cond]) continue
    const cap = b.cap ?? Infinity
    if (b.key === 'atkFromHp') a.atk = (a.atk || 0) + Math.min((a.hp || 0) * b.value, cap)
    else if (b.key === 'masteryFromAtk') a.mastery = (a.mastery || 0) + Math.min((a.atk || 0) * b.value, cap)
    else if (b.key === 'stellarFromAtk') extra.fypct += Math.min((a.atk || 0) / 100 * b.value, cap)
    else if (b.key === 'dmgFromRecharge') a.dmg = (a.dmg || 0) + Math.max((a.recharge || 100) - 100, 0) * b.value
    else if (b.key === 'burstFromRecharge') extra.burstBonus += Math.min((a.recharge || 100) / 100 * b.value, 0.75)
    else extra[b.key] += b.value
    r.applied.push(b)
  }

  warnings.push(...(r.skipped || []).map(s => `增益跳过：${s.note || s.key}（${s.reason}）`))
  return { attr: r.attr, applied: r.applied, skipped: r.skipped, warnings, extra }
}

/* ============================== 技能列表 ============================== */

/** 7.3 数据里既有攻击倍率也有增益数值，增益不能本身当作一次直接伤害。 */
export function isDamageSkill (name, cons = 6) {
  // 「持续伤害」「每层能量伤害」「消耗1人…伤害」「护盾破碎伤害」均为真正的倍率。
  if (/持续时间|冷却|CD|体力|间隔|治疗|回复|抗性|概率|伤害吸收|吸收量|倍率$/.test(name)) return false
  if (!/伤害|直伤/.test(name) && /能量|持续|上限|层数|次数|消耗|护盾/.test(name)) return false
  if (/提高|提升|加成|增伤|擢升|减.{0,1}抗|恢复生命|损失生命|回血|段数|触发门槛|无视防御|减伤比例/.test(name)) return false
  return !Array.from(name.matchAll(/([1-6])命/g)).some(([, required]) => Number(required) > cons)
}

export async function listSkills (charName, talentLv = { a: 9, e: 9, q: 9 }, cons = 6) {
  const C = await c72()
  const out = []
  for (const [block, key] of [['普通攻击', 'a'], ['元素战技', 'e'], ['元素爆发', 'q']]) {
    const names = C.talentNames(charName, block)
    for (const n of names) {
      if (!isDamageSkill(n, cons)) continue
      // 用 talentDamage：7.2 里很多倍率是带单位的字符串（"172.8%元素精通"、"137.5%攻击力+275%元素精通"），
      // talentValue 对字符串返回 null，会漏掉月/星体系与生命/防御系技能
      const d = C.talentDamage(charName, block, n, talentLv[key] || 9)
      if (!d || typeof d.mult !== 'number' || d.mult <= 0) continue
      // 星超导/星扩散/月反应类 → 星月直伤（角色技能自带的直伤，走 astralDirectHit）
      const rxn = /星超导/.test(n) ? 'stellarConduct'
        : /星扩散/.test(n) ? 'stellarSwirl'
          : /月感电/.test(n) ? 'lunarCharged'
            : /月绽放/.test(n) ? 'lunarBloom'
              : /月结晶/.test(n) ? 'lunarCrystallize'
                : null
      out.push({
        name: n, block, slot: key,
        scaling: d.scaling || 'atk',
        mult: d.mult, terms: d.terms,
        reaction: rxn,
        isReactionSkill: !!rxn,
        astralDirect: !!rxn,
      })
    }
  }
  return out
}

/* ============================== 主入口 ============================== */

/**
 * 算一个角色的全部技能伤害（独立路径）。
 *
 * @param {string} uid
 * @param {string} charName
 * @param {Object} opts
 *   enemyLv / enemyRes / critMode / teamElems / cond / talentLv
 * @returns {{panel, attr, skills, total, totalCrit, warnings, notes, buffs}}
 */
export async function calcCharDamage (uid, charName, opts = {}) {
  const panel = await loadPanel(uid, charName, opts.avatarOverride)
  const cond = {
    lowHpEnemy: opts.lowHpEnemy ?? false,
    // 双冰共鸣只在「敌人处于冰元素附着或冻结」时生效，默认 false（不假设）
    enemyCryoOrFrozen: opts.enemyCryoOrFrozen ?? false,
    enemyPyro: opts.enemyPyro ?? false,
    // 星超导/超导类条件同理：默认 false，由调用方按实际战斗状态给
    // （时序模拟里由 element.js 的附着引擎逐击判定）
    enemySuperconduct: opts.enemySuperconduct ?? false,
    noShield: opts.noShield ?? true,
    halfBlood: opts.halfBlood ?? false,
    skillActive: opts.skillActive ?? true,
    burstActive: opts.burstActive ?? true,
    stellar: opts.stellar ?? true,
    charged: opts.charged ?? true,
    stacks: opts.stacks ?? 0,
    ...(opts.cond || {}),
  }

  const collected = await collectBuffs(panel, { teamElems: opts.teamElems, talentLv: opts.talentLv, cond, scheduler: opts.scheduler, at: opts.at })
  const applied = applyAll(panel, collected.buffs, { cond, trustPanel: !!panel.av })
  const attr = applied.attr

  const talentLv = Object.fromEntries(['a', 'e', 'q'].map(key => [
    key, opts.talentLv?.[key] ?? panel.av?.talent?.[key]?.level ?? panel.av?.originalTalent?.[key] ?? 9,
  ]))
  const skills = await listSkills(charName, talentLv, panel.av?.cons ?? 0)
  const elem = panel.av ? ELEM_ZH[panel.av.elem] : ''

  const hits = skills.map(s => {
    return {
      label: s.name,
      mult: s.mult, terms: s.terms,
      elem,
      reaction: s.reaction,
      scaling: s.scaling,
      dmgBonus: (s.slot === 'q' ? applied.extra.burstBonus : 0) + (s.slot === 'a' ? 0 : applied.extra.skillBurstBonus),
      ignoreDef: s.slot === 'q' ? applied.extra.burstIgnoreDef : 0,
      cdmgBonus: s.slot === 'a' && s.reaction === 'stellarConduct' && s.name.includes('冷凝射线') ? applied.extra.rayCdmg : 0,
      astralDirect: !!s.astralDirect,
      reactionBonus: s.reaction === 'superconduct' ? applied.extra.superconductBonus
        : s.astralDirect && s.reaction === 'stellarConduct' ? applied.extra.directConductBonus : 0,
    }
  })

  const res = calcHits(hits, {
    attr,
    charLv: panel.av?.level || 90,
    enemyLv: opts.enemyLv ?? 103,
    enemyRes: opts.enemyRes ?? 0.1,
    resReduction: applied.extra.resReduction + (opts.resReduction || 0),
    ignoreDef: applied.extra.ignoreDef + (opts.ignoreDef || 0),
    defReduction: applied.extra.defReduction + (opts.defReduction || 0),
    ampBonus: applied.extra.ampBonus + (opts.ampBonus || 0),
    reactionBonus: applied.extra.reactionBonus + (opts.reactionBonus || 0),
    critMode: opts.critMode || 'expect',
    elevated: applied.extra.elevated || 0,
    stellarStacks: opts.stellarStacks ?? 0,
    // 星月直伤：基础提升（fypct）与专属增伤（astralBonus / 星超导反应伤害提升）
    fypct: applied.extra.fypct || 0,
    astralBonus: applied.extra.stellarBonus || 0,
  })

  return {
    uid: String(uid),
    name: charName,
    panel,
    attr,
    baseAttr: panel.attr,
    skills: res.hits.map((h, i) => ({ ...h, block: skills[i]?.block, slot: skills[i]?.slot })),
    total: res.total,
    totalCrit: res.totalCrit,
    byReaction: res.byReaction,
    byElem: res.byElem,
    buffs: collected.buffs,
    appliedBuffs: applied.applied,
    extra: applied.extra,
    warnings: [...panel.warnings, ...collected.warnings, ...applied.warnings],
    notes: collected.notes,
    setCount: collected.setCount,
    engine: 'independent-7.2',
  }
}

/**
 * 算整队（独立路径）。逐人算技能伤害，再按「轴长」归一成 DPS。
 * @param {string} uid
 * @param {string[]} charNames
 * @param {Object} opts {duration, ...}
 */
export async function calcTeamDamage (uid, charNames = [], opts = {}) {
  const teamElems = []
  const members = []
  const warnings = []
  const allNotes = []

  // 先拿每人的元素（用于共鸣）
  let models = null
  try {
    models = await import(pathToFileURL(path.join(_dirname, '../../miao-plugin/models/index.js')).href)
  } catch { /* 忽略 */ }

  for (const n of charNames) {
    let elemZh = ''
    try {
      const ch = models?.Character?.get(n)
      if (ch) elemZh = ELEM_ZH[ch.elem] || ''
    } catch { /* 忽略 */ }
    teamElems.push(elemZh)
  }

  for (const n of charNames) {
    try {
      const r = await calcCharDamage(uid, n, { ...opts, teamElems })
      members.push(r)
      warnings.push(...r.warnings.map(w => `[${n}] ${w}`))
      allNotes.push(...r.notes)
    } catch (err) {
      warnings.push(`[${n}] 计算失败：${err.message}`)
    }
  }

  // 轴长：优先用传入值，否则按每人「最长的技能循环」估
  const duration = opts.duration || 20
  const total = members.reduce((s, m) => s + m.total, 0)
  const totalCrit = members.reduce((s, m) => s + m.totalCrit, 0)

  return {
    uid: String(uid),
    members: members.map(m => ({
      name: m.name,
      total: m.total,
      totalCrit: m.totalCrit,
      share: total ? m.total / total : 0,
      skills: m.skills.filter(s => s.avg > 0).sort((a, b) => b.avg - a.avg).slice(0, 6),
      attr: m.attr,
    })),
    total,
    totalCrit,
    duration,
    dps: duration > 0 ? total / duration : 0,
    dpsCrit: duration > 0 ? totalCrit / duration : 0,
    byReaction: mergeSums(members.map(m => m.byReaction)),
    byElem: mergeSums(members.map(m => m.byElem)),
    warnings: [...new Set(warnings)],
    notes: [...new Set(allNotes)],
    engine: 'independent-7.2',
  }
}

function mergeSums (list) {
  const out = {}
  for (const o of list) for (const [k, v] of Object.entries(o || {})) out[k] = (out[k] || 0) + v
  return out
}

/* ============================== 与 miao 对账 ============================== */

/**
 * 用独立引擎与 miao calc.js 对账同一个技能，返回差异。
 * 只在 miao 能算出该技能时有效。
 *
 * @param {string} uid
 * @param {string} charName
 * @param {string} skillName 技能名（两边同名才行）
 */
export async function crossCheckWithMiao (uid, charName, skillName, opts = {}) {
  // 对账口径必须与 miao 完全一致。实测 miao 的 calc.js 在该角色的
  // 「重击扫射伤害」条目上把狼末的「命中残血敌人 +60% 攻击」**按触发处理**
  // （buff 列表里明确出现该项），所以这里也要打开 lowHpEnemy。
  // 无条件增益（狼末常驻30%、幻灭2件套18%）已在面板里，由 trustPanel 自动跳过。
  const mine = await calcCharDamage(uid, charName, {
    lowHpEnemy: true,
    enemyCryoOrFrozen: true,
    enemySuperconduct: true,
    // miao 的 buff 列表里有「双冰共鸣 +15% 暴击」，对账时补上才能同口径
    teamElems: opts.teamElems ?? ['冰', '冰'],
    ...opts,
  })
  const mySkill = mine.skills.find(s => s.label === skillName || s.name === skillName)
  if (!mySkill) return { ok: false, error: `独立引擎没有技能「${skillName}」` }

  let miaoVal = null
  try {
    const lodash = (await import('lodash')).default
    const ProfileDmg = (await import(pathToFileURL(path.join(_dirname, '../../miao-plugin/models/ProfileDmg.js')).href)).default
    const Data = (await import(pathToFileURL(path.join(_dirname, '../../miao-plugin/components/index.js')).href)).Data
    const { Player, Character } = await import(pathToFileURL(path.join(_dirname, '../../miao-plugin/models/index.js')).href)
    const av = Player.create(String(uid), 'gs').getProfile(Character.get(charName).id)
    const ds = {
      id: av.id, level: av.level, elem: av.elem, cons: av.cons,
      attr: av.attr, artis: av.artis?.sets || {}, trees: av.trees || {}, uid: av.uid,
      talent: lodash.mapValues(av.talent, 'level'),
      weapon: Data.getData(av.weapon, 'name,affix,level'),
      _update: av._update,
    }
    const full = await new ProfileDmg(ds, 'gs').calcData({ enemyLv: 103, mode: 'profile' })
    const rows = (Array.isArray(full.ret) ? full.ret : Object.values(full.ret || {}))
    const row = rows.find(r => r?.title === skillName)
    if (row && Number.isFinite(row.avg)) miaoVal = row.avg
  } catch (err) {
    return { ok: false, error: `miao 计算失败：${err.message}` }
  }

  if (miaoVal == null) return { ok: false, error: 'miao 未算出该技能（calc.js 无此项或返回 null）' }

  const diff = ((mySkill.avg - miaoVal) / miaoVal) * 100
  return {
    ok: true,
    skill: skillName,
    independent: mySkill.avg,
    miao: miaoVal,
    diffPct: diff,
    within1pct: Math.abs(diff) < 1,
    detail: mySkill.detail,
  }
}

export default {
  loadPanel, collectBuffs, applyAll, listSkills, isDamageSkill,
  calcCharDamage, calcTeamDamage, crossCheckWithMiao,
  defenseZone, resistanceZone,
}
