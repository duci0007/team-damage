/**
 * 角色机制库（运行时）
 *
 * 数据来源与优先级：
 *   ① MANUAL_OVERRIDES          人工核对过的角色条目；存在时整角色覆盖自动数据
 *   ② data/char-mechanics.json  自动提取（lunaris 文本解析）—— 仅人工表未覆盖的角色使用
 *   ③ SNAPSHOT_SKILLS           锁面板技能表（model/buffs.js）
 * 注意：自动提取字段是候选/元数据，不代表增益已经通过运行时数值口径校验。
 *
 * ── 数值引用原则（重要）──────────────────────────────────
 * 增益数值【不手填常量】，而是引用「角色 + 技能 + 天赋表行名」：
 *     ref: { skill: 'q', row: '攻击力加成比例' }
 * 运行时用该角色该技能的实际等级（含命座加成）查表得出数值。
 *
 * 这样技能等级一变（如 C5 后 Q=13 级），数值自动跟着变，不会出现
 * 「手填 lv10 的值、实际是 lv13」这类错误。
 * 常量只用于「与技能等级无关」的效果（如固定 +300 攻击、减抗 20%）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MECH_PATH = path.join(__dirname, '..', 'data', 'char-mechanics.json')

let _mech = null
export function loadMechanics () {
  if (_mech) return _mech
  try {
    _mech = JSON.parse(fs.readFileSync(MECH_PATH, 'utf8'))
  } catch (_) { _mech = {} }
  return _mech
}

/**
 * 人工核对过的高频角色机制（覆盖自动提取结果）。
 *
 * 写法约定：
 *   ref: { skill, row }      数值 = 该技能当前等级的天赋表 [row] 值
 *   ref: { skill, row, idx } 值形如 [[a,b],...] 时取 [idx]
 *   consRef: { cons, ref }   命座达门槛时按 ref 追加（如班尼特 C1 比例 +20%）
 *   scale: { by, per }       值 = 基础值 × 系数（如按能量每点的比例 × 能量上限）
 */
export const MANUAL_OVERRIDES = {
  雷电将军: {
    confidence: 'manual',
    skills: {
      e: {
        name: '神变·恶曜开眼',
        dur: 25,
        cd: 10,
        snapshot: false,
        buffs: [{
          id: 'raiden-e-qdmg',
          title: '雷电将军E恶曜开眼：元素爆发伤害提升[qDmg]%',
          target: 'team',
          expireMode: 'expire',
          keys: ['qDmg'],
          ref: { skill: 'e', row: '元素爆发伤害提高' },
          scale: { by: 'energyMax', note: '每点元素能量 × 该值；队伍各角色按自己的能量上限' },
          note: '天赋表按「每点能量」记，实际 = 值 × 该角色元素能量上限',
        }],
        notes: ['E 持续 25 秒，给全队 Q 增伤 + 协同攻击'],
      },
      q: {
        name: '奥义·梦想真说',
        dur: 7,
        cd: 18,
        energy: 90,
        snapshot: false,
        buffs: [],
        notes: ['梦想一心 7 秒站场，攻击按愿力层数提倍率', '每 1 秒回 1.6 元素能量'],
      },
    },
    tags: ['站场主C', '全队Q增伤', '充能'],
  },
  行秋: {
    confidence: 'manual',
    skills: {
      q: {
        name: '古华剑·裁雨留虹',
        dur: 15,
        cd: 20,
        energy: 80,
        snapshot: true,
        buffs: [],
        notes: ['Q 召出剑雨，场上角色普攻时协同攻击（雨帘剑）', 'E 也召雨帘剑（减伤用，非输出）'],
      },
      e: { name: '古华剑·画雨笼山', dur: 15, cd: 21, snapshot: false, buffs: [], notes: ['E 召雨帘剑（减伤/抗打断），伤害低'] },
    },
    tags: ['召唤物', '锁面板', '减抗', '减伤'],
  },
  香菱: {
    confidence: 'manual',
    skills: {
      q: {
        name: '旋火轮',
        dur: 10,
        durC4: 14,                    // C4 后 14 秒
        cd: 20,
        energy: 80,
        snapshot: true,
        buffs: [],
        notes: ['旋火轮锁面板', 'gcsim: 每 73 帧（1.217s）一跳'],
      },
      e: {
        name: '锅巴出击',
        dur: 7.3,
        cd: 12,
        snapshot: false,
        buffs: [],
        notes: ['gcsim: 每 100 帧一跳（首次 103 帧），共 4 跳'],
      },
    },
    tags: ['召唤物', '锁面板', '减抗'],
  },
  班尼特: {
    confidence: 'manual',
    skills: {
      q: {
        name: '美妙旅程',
        dur: 12,
        cd: 15,
        energy: 60,
        snapshot: false,
        buffs: [{
          id: 'bennett-q-atk',
          title: '班尼特Q美妙旅程（[lv]级）：攻击力提升[atkPlus]',
          target: 'active',
          expireMode: 'persistent',
          keys: ['atkPlus'],
          ref: { skill: 'q', row: '攻击力加成比例' },   // 按 Q 实际等级查表
          consRef: { cons: 1, add: 20, asPctOfBaseAtk: true },  // C1 比例 +20%
          baseAtkScale: true,           // 值 × 施放者白值
          note: '仅对领域中生命值高于 70% 的角色生效',
        }],
        notes: ['领域 12 秒，只对场上角色生效', 'C1 加攻比例 +20%', 'C6 领域内火伤加成 15%（需复核）'],
      },
      e: { name: '热情过载', dur: null, cd: 5, snapshot: false, buffs: [], notes: ['点按 E，回能 2-3 颗'] },
    },
    tags: ['领域', '加攻', '治疗', '火附魔'],
  },
  砂糖: {
    confidence: 'manual',
    skills: {
      e: {
        name: '风灵作成·陆叁零捌',
        dur: 8,
        cd: 15,
        snapshot: false,
        buffs: [{
          id: 'sucrose-e-em',
          title: '砂糖触媒置换（[lv]级）：元素精通提升[mastery]点',
          target: 'team',
          expireMode: 'expire',
          keys: ['mastery'],
          // 天赋「触媒置换术」：基于砂糖自身精通的 20%（固定 50 的写法待复核）
          formula: 'mastery * 0.2',
          note: '天赋描述：基于砂糖自身元素精通的 20%',
        }],
        notes: ['E 命中给全队精通 8 秒'],
      },
      q: {
        name: '禁·风灵作成·柒伍同构贰型',
        dur: 6,
        cd: 20,
        energy: 80,
        snapshot: false,
        buffs: [],
        notes: ['风场 6 秒，可吸元素扩散', 'C6 转化后给对应元素增伤（比例按 C6 描述）'],
      },
    },
    tags: ['精通拐', '扩散', '召唤物'],
  },
  钟离: {
    confidence: 'manual',
    skills: {
      e: {
        name: '地心',
        dur: 20,
        cd: 4,
        snapshot: false,
        buffs: [{
          id: 'zhongli-e-shred',
          title: '钟离玉璋护盾：附近敌人全元素抗性降低[kx]%',
          target: 'enemy',
          expireMode: 'persistent',
          keys: ['kx'],
          value: 20,                    // 常量：减抗值与技能等级无关
          note: '护盾存在期间生效',
        }],
        notes: ['护盾 20 秒，减抗 20%'],
      },
    },
    tags: ['减抗', '护盾', '召唤物'],
  },
  阿罗夏: {
    confidence: 'manual',
    skills: {
      e: {
        name: '伏袭霆击',
        dur: null,
        cd: 15,
        snapshot: false,
        buffs: [{
          id: 'alyosha-hunter',
          title: '阿罗夏猎者之准（[lv]级）：攻击力提升[atkPct]%',
          target: 'active',
          expireMode: 'onLeave',
          keys: ['atkPct'],
          ref: { skill: 'e', row: '猎者之准攻击力提升' },   // 按 E 实际等级查表
          stacks: { cons: 6, count: 2 },  // C6 可叠 2 层
          note: '激活弋猎印记后获得',
        }],
      },
      q: { name: '守猎进踞', dur: 14, cd: 18, energy: 70, snapshot: false, buffs: [], notes: ['轰霆猎场+图加林 14 秒'] },
    },
    tags: ['场上限定', '加攻'],
  },
  尼可: {
    confidence: 'manual',
    skills: {
      e: {
        name: '圣言默示·未现之光',
        dur: 20,
        cd: 16,
        snapshot: false,
        buffs: [{
          id: 'nicole-e-atk',
          title: '尼可E虚己之赐：攻击力提升[atkPlus]',
          target: 'team',
          expireMode: 'expire',
          keys: ['atkPlus'],
          cap: {
            ref: { skill: 'e', row: '虚己之赐攻击力加成上限' },     // 上限按等级查表
            ratio: { ref: { skill: 'e', row: '虚己之赐攻击力加成比例' } },  // 比例按等级查表
            on: 'casterAtk',
          },
          note: 'min(尼可攻击力 × 比例, 上限)；站场 3 秒升变为圣祝之引（+300）',
        }, {
          id: 'nicole-a1-extra',
          title: '尼可天赋圣祝之引：额外攻击力提升[atkPlus]',
          target: 'active',
          expireMode: 'onLeave',
          keys: ['atkPlus'],
          value: 300,                    // 常量：天赋固定值
        }],
        notes: ['20 秒虚己之赐，升变后 +300'],
      },
    },
    tags: ['全队加攻', '升变', '护盾'],
  },
}

/** 取角色机制（人工核对优先） */
export function mechOf (charName) {
  const man = MANUAL_OVERRIDES[charName]
  if (man) return man
  const auto = loadMechanics()[charName]
  if (!auto) return null
  // Lunaris 自动数据用 skill/burst；运行时统一成 E/Q。不要据此自动启用增益：
  // 自动抽取的 value/unit/target 尚未完成逐条口径审计。
  const skills = {}
  for (const [key, value] of Object.entries(auto.skills || {})) {
    const runtimeKey = key === 'skill' ? 'e' : key === 'burst' ? 'q' : key
    skills[runtimeKey] = value
  }
  return { ...auto, skills }
}

/** 该角色的机制来源 */
export function mechSource (charName) {
  return MANUAL_OVERRIDES[charName] ? 'manual' : (loadMechanics()[charName] ? 'auto' : 'none')
}

/**
 * 收集角色的天赋数值表当前等级的值（供 ref 解析）。
 * 注意：miao 的 talent.level 已含命座加成（如班尼特 C5 后 Q=13 级）。
 *
 * @returns {Object} `${skill}.${row}` → 数值（如 'q.攻击力加成比例' → 119）
 */
export function collectTalentVals (member) {
  const out = {}
  const detail = member?.char?.detail
  const talents = member?.av?.talent || {}
  for (const sk of ['a', 'e', 'q']) {
    const table = detail?.talentData?.[sk]
    if (!table) continue
    const lv = Number(talents[sk]?.level) || 1
    for (const [rowKey, vals] of Object.entries(table)) {
      if (!Array.isArray(vals)) continue
      out[`${sk}.${rowKey}`] = vals[Math.min(Math.max(lv, 1), vals.length) - 1]
    }
  }
  return out
}

/**
 * 按 ref 解析数值。
 * @param {Object} ref   { skill, row, idx? }
 * @param {Object} member 成员（含 _talentVals）
 * @returns {number|null}
 */
export function resolveRef (ref, member) {
  if (!ref) return null
  const key = `${ref.skill}.${ref.row}`
  let v = member?._talentVals?.[key]
  if (v == null) return null
  if (ref.idx != null && Array.isArray(v)) v = v[ref.idx]
  if (Array.isArray(v)) {
    // 形如 [a, b] 的复合行：按语义取值（默认取第一个）
    v = v[ref.idx ?? 0]
  }
  return typeof v === 'number' ? v : null
}

/** 该技能的实际等级（含命座加成） */
export function talentLv (member, skillKey) {
  return Number(member?.av?.talent?.[skillKey]?.level) || 1
}

/**
 * 某技能产生的增益定义（规范化，可直接喂 BuffScheduler.cast）。
 * 数值按 ref → 天赋等级查表解析（不再手填常量）。
 */
export function buffsOfSkill (charName, action, member = null) {
  const mech = mechOf(charName)
  // 自动条目尚未完成 unit / target / valueKey 审核，不能直接变成数值增益。
  // 该角色仍会走 buffs.js 的已核对 CHAR_BUFFS 兜底；只有 MANUAL_OVERRIDES 生效。
  if (!mech || mech.confidence !== 'manual') return []
  const skKey = String(action || '').toLowerCase() === 'e' ? 'e'
    : String(action || '').toLowerCase() === 'q' ? 'q'
      : String(action || '').toLowerCase()
  const sk = mech.skills?.[skKey]
  if (!sk?.buffs?.length) return []
  return sk.buffs.map(b => {
    const out = {
      id: b.id,
      title: b.title,
      scope: b.target === 'enemy' ? 'team' : (b.target || 'active'),
      enemyScope: b.target === 'enemy',
      expireMode: b.expireMode || 'expire',
      dur: sk.dur,
      keys: b.keys,
      // 缩放元信息（如 { by:'energyMax' }）必须传给调度器，由它按受益者现算；
      // 丢掉它会导致按能量缩放的增益静默退化成未缩放
      scale: b.scale,
      unit: b.unit,
      ref: b.ref,
      baseAtkScale: !!b.baseAtkScale,
      consRef: b.consRef,
      formula: b.formula,
      cap: b.cap,
      fixed: b.value,
      note: b.note,
    }
    // 若给了 ref 且传了 member，直接解析出值（免去调用方再查）
    if (member && b.ref) {
      const v = resolveRef(b.ref, member)
      if (v != null) out.resolved = v
    }
    return out
  })
}

/**
 * 解析增益数值：ref → 天赋表查表；其余按单位换算。
 * @param {Object} def    buffsOfSkill 的返回项
 * @param {Object} member 施放者
 * @param {Object} [ctx]  { targetEnergyMax } 供按能量缩放的增益用
 */
export function resolveBuffValue (def, member, ctx = {}) {
  let v = null
  // ① ref 引用（天赋行，按实际等级）
  if (def.ref) {
    v = resolveRef(def.ref, member)
  }
  // ② 固定常量
  if (v == null) v = def.fixed ?? 0
  // ③ 命座追加
  if (def.consRef && (member?.cons ?? 0) >= def.consRef.cons) {
    if (def.consRef.asPctOfBaseAtk) v += def.consRef.add            // 比例值 +20（后面乘白值）
    else v += def.consRef.add
  }
  // ④ 白值缩放（如班尼特加攻 = 白值 × 比例%）
  if (def.baseAtkScale) v = (member?.attr?.atkBase || 0) * v / 100
  // ⑤ 按能量缩放（雷神 E：每点能量 × 值）
  if (def.scale?.by === 'energyMax' && ctx.targetEnergyMax) v = v * ctx.targetEnergyMax
  // ⑥ 上限公式（尼可：min(攻击 × 比例, 上限)）
  if (def.cap) {
    const capVal = def.cap.ref ? resolveRef(def.cap.ref, member) : def.cap.value
    const ratioVal = def.cap.ratio?.ref ? resolveRef(def.cap.ratio.ref, member) : def.cap.ratio?.value
    if (capVal != null && ratioVal != null) {
      v = Math.min((member?.attr?.atk || 0) * ratioVal / 100, capVal)
    }
  }
  // ⑦ 公式
  if (def.formula) {
    try {
      v = Function('mastery', 'atk', 'baseAtk', `return ${def.formula}`)(
        member?.attr?.mastery || 0, member?.attr?.atk || 0, member?.attr?.atkBase || 0,
      )
    } catch (_) { v = 0 }
  }
  const out = {}
  // NaN/Infinity 不写入：否则会静默污染后续所有加算（且 Object.keys 判空也会失效）
  if (Number.isFinite(v)) for (const k of def.keys || []) out[k] = v
  return out
}

/** 汇总统计 */
export function mechanicsStats () {
  const mech = loadMechanics()
  const manual = Object.keys(MANUAL_OVERRIDES)
  const withRef = manual.filter(n => Object.values(MANUAL_OVERRIDES[n].skills || {}).some(s => s.buffs?.some(b => b.ref)))
  const autoBuffCandidates = Object.entries(mech).flatMap(([name, character]) =>
    Object.entries(character.skills || {}).flatMap(([skill, entry]) =>
      (entry.buffs || []).map(buff => ({ name, skill, valueKey: buff.valueKey || null, unit: buff.unit || null }))))
  return {
    total: Object.keys(mech).length,
    manualCount: manual.length,
    manual,
    withRef,
    refCount: withRef.length,
    autoBuffCandidateCount: autoBuffCandidates.length,
    autoBuffCandidates: autoBuffCandidates.map(b => `${b.name}.${b.skill}:${b.valueKey || '需人工核验'}`),
  }
}

export default { mechOf, mechSource, buffsOfSkill, resolveBuffValue, resolveRef, collectTalentVals, talentLv, mechanicsStats, MANUAL_OVERRIDES, loadMechanics }
