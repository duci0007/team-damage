/**
 * gcsim 为唯一整轴引擎。候选、复验和最终模拟共用同一后端及面板。
 *
 * 流程：
 *   ① 检查当前后端、角色映射和面板；不可用时返回具体原因
 *   ② 面板翻译：model/config.js 的 charSection（final 模式）
 *   ③ 手法：用户显式 / 队伍预设 / 自动拼轴（model/rotations.js）
 *   ④ 跑模拟：model/gcsim-runner.js（支持 duration / iterations）
 *   ⑤ 解析：总伤 / DPS / 角色分布 / 最强一击 / 来源明细
 */
import { DEFAULT_CONFIG } from './defaults.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { charSection, EquipmentError, equipmentWarnings, toGcsimChar, injectMiao, weaponTypeOf } from './config.js'
import { runIterations, runDualCaliber, applyStartEnergy } from './gcsim-runner.js'
import { runEngine, canRun, engineIssue, engineStatus } from './gcsim-engine.js'
import { lunarPlans, searchLunar } from './lunar-search.js'
import { lunarBuffAudit } from './gcsim.js'
import { isMeltTeam, meltSample, searchMelt } from './melt-search.js'
import { buffPlans } from './buff-plans.js'
import { drivers, starPlans, starPool, needsField, fieldActive, honorOpeners } from './star-search.js'
import { buildAutoRotation, actionDuration, roleOf, isEffectiveDps } from './rotations.js'
import { extractRotationBody } from './rotation-optimize.js'
import { loadAtlasCandidates } from './rotation-atlas.js'
import { regionalPlans, searchRegional } from './regional-search.js'
import { buildHybridPlans, rankTeamPresets, searchHybrid } from './hybrid-rotations.js'
import { buildMechanismContext, mechanismSummary, auditMechanismEvents } from './mechanism-registry.js'
import { abilityZh } from './ability-zh.js'
import { simulatePolestarStacks, stacksToMult } from './stellar-conduct.js'

const _dir = path.dirname(fileURLToPath(import.meta.url))
/** 插件根目录：不依赖 process.cwd()，从任何目录启动都能找到资源 */
const PLUGIN_ROOT = path.join(_dir, '..')
/** miao-plugin 根目录（与本插件同级） */
const MIAO_ROOT = path.join(PLUGIN_ROOT, '..', 'miao-plugin')

/** 注入 miao 模型（供面板 delta 计算扣除武器副词条） */
let _miaoInjected = false
export async function ensureMiao () {
  if (_miaoInjected) return true
  try {
    const m = await import(pathToFileURL(path.join(MIAO_ROOT, 'models/index.js')).href)
    injectMiao({ Weapon: m.Weapon, Character: m.Character, Player: m.Player, ArtifactSet: m.ArtifactSet })
    _miaoInjected = true
    return true
  } catch (_) { return false }
}

/**
 * 把「角色 + 动作」序列翻译成 gcsim 脚本行。
 * 连续同一角色的动作合并成一行（gcsim 语法：`char action, action;`）。
 * 切人时自动插入 `active <char>;`（gcsim 要求先声明场上角色）。
 *
 * 无法映射的角色/动作**不允许静默丢弃**：写入 opts.warnings 上报。
 * 预设里的「倒影」这类 gcsim 无法表达的后台效果必须让上层知道结果被降级了。
 *
 * @param {Array<[string,string]>} segs [角色名, 动作]
 * @param {{ warnings?: string[]|null }} [opts]
 * @returns {string} gcsim 脚本片段
 */
export function segsToGcsimScript (segs, { warnings = null, pickup = null } = {}) {
  const lines = []
  let cur = null
  let acts = []
  const warn = (msg) => {
    if (Array.isArray(warnings) && !warnings.includes(msg)) warnings.push(msg)
  }
  // 剑/长枪角色 gcsim 要求 charge 前必须有一次 attack（NormalCounter>0），
  // 否则直接报 `xxx: need to use attack right before charge` 整条 gcsim 路径失败。
  // 自动拼轴里 loop='重击' 的胡桃/刻晴/绫华/菲林斯等都会踩这个坑 → 这里在
  // 需要时自动补一个 attack（不改变其他角色的动作序列）。
  const CHARGE_NEEDS_ATTACK = new Set(['sword', 'polearm'])
  // 法器里也有要普攻才能重击的（heizou/wriothesley/prune 的 NextQueueItemIsValid 强制 N1），
  // 以及 tarantella 类「上一动作必须是 attack」（wriothesley/tartaglia）。
  const CHARGE_NEEDS_ATTACK_CHARS = new Set(['heizou', 'wriothesley', 'prune', 'tartaglia'])
  // 允许无前置普攻直接重击的特例（gcsim 源码里覆盖了 NextQueueItemIsValid）
  const CHARGE_FREE = new Set(['skirk', 'arlecchino', 'furina'])
  let lastAct = ''   // 当前行上一个动作关键字（用于判断 charge 前是否有 attack）
  const flush = () => {
    if (cur && acts.length) {
      lines.push(`${cur} ${acts.join(', ')};`)
      if (pickup && cur === toGcsimChar(pickup.name)) lines.push('pick_up_crystallize("' + pickup.element + '");')
    }
    cur = null
    acts = []
    lastAct = ''
  }
  for (const [charName, action] of segs) {
    const gName = toGcsimChar(charName)
    if (!gName) { warn(`角色「${charName}」没有 gcsim 映射，已跳过`); continue }
    const gAction = actionToGcsim(action, gName)
    if (!gAction) { warn(`动作「${action}」没有 gcsim 映射，已跳过`); continue }
    if (cur !== gName) {
      flush()
      cur = gName
      // 首次与切人都要声明场上角色（gcsim 要求）
      lines.push(`active ${gName};`)
    }
    // 多动作别名（EE → "skill, skill"）在这里展开成多个动作
    const expanded = splitActionTokens(gAction)
    for (const act of expanded) {
      if (act === 'charge' && lastAct !== 'attack' && !CHARGE_FREE.has(gName)) {
        const wt = weaponTypeOf(charName)
        if ((wt && CHARGE_NEEDS_ATTACK.has(wt)) || CHARGE_NEEDS_ATTACK_CHARS.has(gName)) {
          acts.push('attack')
          lastAct = 'attack'
        }
      }
      acts.push(act)
      lastAct = act
    }
  }
  flush()
  return lines.join('\n')
}

/**
 * 从用户粘贴的 gcsim 脚本里剥掉「全局行」。
 *
 * options / target 由本模块统一生成：
 *   · options 里的 iteration/workers 必须由我们控制（否则多迭代失效）
 *   · target 的 pos/radius 必须统一（否则玛薇卡这类冲撞技会打空）
 * char / add 行也会剥掉：角色等级、命座、武器、圣遗物与词条由当前 UID 面板生成，
 * 避免保存脚本把原作者面板带进另一位玩家的计算。
 * 自定义脚本仅在开启额外回能时保留 energy 行；自动搜索按统一环境比较。
 * active 是用户脚本的一部分（决定开场角色与首条指令），必须保留；
 * 如果用户没写，后面会补一条。
 * 其余行（含 fn 定义、for/while 循环、注释）原样保留。
 *
 * @param {string} script
 * @param {{ keepEnergy?: boolean }} [opts] keepEnergy=false 时连 energy 行一起丢弃
 */
export function stripGlobalLines (script, { keepEnergy = true } = {}) {
  const out = []
  for (const line of String(script || '').split(/\r?\n/)) {
    const t = line.trim()
    if (!t) { out.push(''); continue }
    if (/^(options|target)\b/i.test(t)) continue
    if (/^[a-z_][a-z0-9_]*\s+char\s+lvl\s*=/i.test(t)) continue
    if (/^[a-z_][a-z0-9_]*\s+add\s+(weapon|set|stats|options)\b/i.test(t)) continue
    if (/^energy\b/i.test(t) && !keepEnergy) continue
    out.push(line)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * 中文/简称动作名 → gcsim 动作关键字。
 * 允许返回多动作串（如 EE → 'skill, skill'，由 segsToGcsimScript 展开）。
 * 返回 null 表示无法映射 —— 调用方必须收集成 warning，不能静默丢。
 */
export function actionToGcsim (action, actor = '') {
  const a = String(action || '').trim()
  if (!a) return null
  // 重复写法（普攻×5 / 重击×5 / E×3 / 下落×3 / Q×2 / 跳×2）：先映射基动作再按次数展开。
  // 之前只展开 E/普攻，重击×N / 下落×N / Q×N 只得到单次动作（与 actionDuration 口径不一致）。
  const repeated = /^(.+?)\s*[×xX]\s*(\d+)$/.exec(a)
  if (repeated) {
    const base = repeated[1].trim()
    const count = Number(repeated[2])
    if (count < 1 || count > 12 || /[×xX]\s*\d+$/.test(base)) return null
    const one = actionToGcsim(base, actor)
    if (one) return Array(count).fill(one).join(', ')
  }
  if (/^(E|战技)$/i.test(a)) return 'skill'
  if (/^(Q|爆发)$/i.test(a)) return 'burst'
  if (/^(EE|战技×2|战技x2|E×2)$/i.test(a)) return 'skill, skill'
  if (/^(AA|普攻×2|普攻x2)$/i.test(a)) return 'attack, attack'
  // 只匹配完整动作；保留发动参数，不把「假重击」或拼写错误当成有效动作。
  const charged = /^(?:重击|charge)(\[[^\[\]\r\n;]+\])?$/i.exec(a)
  // 两名弓手的蓄力重击在 gcsim 中是 aim，charge 会直接报未实现。
  if (charged) return (actor === 'jahoda' || actor === 'linnea' ? 'aim' : 'charge') + (charged[1] || '')
  const skill = /^(?:E(?:长按|短按)|(?:长按|短按)E?)(\[[^\[\]\r\n;]+\])?$/i.exec(a)
  if (skill) return 'skill' + (skill[1] || (a.includes('长按') ? '[hold=1]' : '[hold=0]'))
  if (/^(普攻|A\d*|attack)$/i.test(a)) return 'attack'
  if (/^(高空下落|high_plunge)$/i.test(a)) return 'high_plunge'
  if (/^(低空下落|下落|下落攻击|low_plunge|plunge)$/i.test(a)) return 'low_plunge'
  if (/^(跳|跳跃|jump)$/i.test(a)) return 'jump'
  if (/^(冲刺|dash)$/i.test(a)) return 'dash'
  if (/^(瞄准|aim|射击|瞄准射击)$/i.test(a)) return 'aim'
  return null
}

/**
 * 读 miao 面板 + 翻译成 gcsim char 段。
 * @returns {{ lines: string[], unsupported: string[], charMap: Object }}
 */
export async function buildCharSections (calcable) {
  await ensureMiao()
  // 锁定本次计算的后端，避免热更新导致校准或模拟口径混用。
  const { loadCalibratedStats } = await import('./calibrate.js')
  const uid = calcable[0]?.uid ?? null
  const { active } = engineStatus()
  if (active === 'none') throw new Error(engineIssue())
  const calibratedStats = loadCalibratedStats(calcable, { uid, backend: active })
  const lines = []
  const unsupported = []
  const issues = []
  const issuesByName = {}
  const charMap = {}
  for (const m of calcable) {
    const gName = toGcsimChar(m.name)
    if (!gName || !await canRun(gName, { prefer: active })) {
      unsupported.push(m.name)
      const reason = m.name + (gName ? '：当前版本未支持' : '：缺少角色映射')
      issues.push(reason)
      issuesByName[m.name] = reason
      continue
    }
    let sec
    try {
      sec = charSection(m, { calibratedStats: calibratedStats[m.name] })
    } catch (err) {
      if (!(err instanceof EquipmentError)) throw err
      unsupported.push(m.name)
      issues.push(err.message)
      issuesByName[m.name] = err.message
      continue
    }
    if (!sec.length) {
      unsupported.push(m.name)
      const reason = m.name + '：面板转换失败'
      issues.push(reason)
      issuesByName[m.name] = reason
      continue
    }
    lines.push(...sec, '')
    charMap[m.name] = gName
  }
  return { lines, backend: active, unsupported, issues, issuesByName, charMap }
}

/** 按顶层逗号拆动作；括号参数里的逗号（如 charge[hold=6, final=1]）不拆。 */
function splitActionTokens (text) {
  const out = []
  let cur = ''
  let depth = 0
  for (const ch of String(text || '')) {
    if (ch === '[' || ch === '(') depth++
    else if ((ch === ']' || ch === ')') && depth > 0) depth--
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/**
 * 把一轮简单动作脚本包成按帧计时的长轴 while 循环：
 *   - 循环直到 `f()` 到达轴长帧数，不再用固定轮数导致尾段空转；
 *   - 每个 `burst` 改为 `if .<char>.burst.ready { ... }`，能量不足只跳过该 Q，
 *     同一行后续的 E / 普攻/技能仍会继续执行；
 *   - 下一轮队友 E 产球后会再次尝试 Q；低贡献角色的 Q 未就绪时自然跳过。
 */
export function wrapEnergyAwareLoop (scriptBody, durationSec, { danicaOffField = false, onField = [] } = {}) {
  const frames = Math.max(1, Math.round(Number(durationSec) * 60))
  const lines = []
  let firstActive = ''
  let danicaExpanded = false
  let danicaOffFieldTail = null
  const source = String(scriptBody || '').replace(/(^|\n)([ \t]*)xiao jump;[ \t]*\r?\n[ \t]*xiao ((?:low|high)_plunge(?:\[[^\]]*\])?);/g, '$1$2xiao jump, $3;')
  for (const raw of source.split(/\r?\n/)) {
    const t = raw.trim()
    if (!t) continue
    const am = /^active\s+([a-z_][a-z0-9_]*)\s*;\s*$/i.exec(t)
    if (am) { if (!firstActive) firstActive = am[1]; continue }
    const m = /^([a-z_][a-z0-9_]*)\s+(.+?);?\s*$/i.exec(t)
    if (!m) { lines.push(t); continue }
    const char = m[1].toLowerCase()
    const actions = splitActionTokens(m[2].replace(/;\s*$/, ''))
    if (!actions.length || !actions.every(a => /^[a-z_]+(?:\[[^\]]*\])?(?::\d+)?$/i.test(a))) {
      lines.push(t)
      continue
    }
    // 达妮卡：
    //  · 队内有其他主C（后台副C）：E 只放锚，不站场打锚击、不放荡除之志。
    //    先手时若有 C2 开局护持之志（form==1）可直接在首位 Q，让主C第一轮就吃加攻；
    //    普通轮次在首位若已攒满心意（will>=100）也会切入场护持之志再 Q；
    //    若首位刚补锚/心意未满，Q 留给循环末尾（其他人打完后护持之志切入）。
    //  · 队内没有其他主C（达妮卡自己站场）：保留前台锚击×4 → 荡除之志（Cleaner）→ Q → 再次荡除之志。
    if (char === 'danica' && !danicaExpanded && actions.some(a => /^burst/i.test(a)) && actions.some(a => /^skill/i.test(a))) {
      if (danicaOffField) {
        lines.push(
          '  if .danica.anchor == 0 {',
          '    if .danica.skill.ready { danica skill; }',
          '  }',
          '  if .danica.anchor && .danica.burst.ready && .danica.form == 1 {',
          '    danica burst;',
          '  }',
          '  if .danica.anchor && .danica.burst.ready && .danica.will >= 100 {',
          '    danica burst;',
          '  }',
        )
        danicaOffFieldTail = [
          '  if .danica.anchor && .danica.burst.ready && .danica.will >= 100 {',
          '    danica burst;',
          '  }',
        ]
      } else {
        lines.push(
          '  if .danica.anchor == 0 {',
          '    if .danica.skill.ready { danica skill; }',
          '  }',
          '  if .danica.anchor {',
          '    danica attack:4;',
          '    if .danica.will >= 100 { danica skill; }',
          '  }',
          '  if .danica.burst.ready { danica burst; }',
          '  if .danica.will >= 100 { danica skill; }',
        )
      }
      danicaExpanded = true
      continue
    }
    // 安娜丝塔夏：`skill[hold=1]` 的 .skill.ready 会用 p=nil 检查，
    // 解封窗口内即使长按 E 在 CD 也会返回 true，导致长 E 被跳过、Q 掉进慈爱形态（致新世界）。
    // 因此长按 E 单独看普通 E 的 CD；Q 只在荣耀加护下释放；普攻后的 E 只在解封特殊 E 可用时释放。
    const anaHonor = char === 'anastasya' && actions.some(a => /^skill\[[^\]]*hold\s*=\s*[1-9]/.test(a))
    // 嘉明：gcsim 的特殊下落判定「上一个动作是 E」（LastAction.Type == ActionSkill），
    // 必须 skill + low_plunge 写在同一个 if 块里；拆成两行会在 low_plunge 处报
    // "low_plunge can only be used while airborne"。
    const gamingPlunge = char === 'gaming'
    // 米提亚：
    //  · .skill.ready 在切换窗口内会误报 true（ActionReady 以 p=nil 判断 canSwitch），
    //    实际执行 skill[hold=1] 时被 CD 卡住，整条循环停摆等 CD → 改用 .skill.cd == 0。
    //  · charge 只有在「过载炉心(core==2) + 至少 1 枚信标」时才是特殊重击「递变聚爆」；
    //    否则退化成普通重击（伤害低还占 1.6s）。长轴里按信标数门控：
    //    第一次重击等 3 枚（Q 一次给 3 枚，先攒满再打），第二次清掉剩余信标（≥1）。
    const mityaCharge = char === 'mitya'
    let mityaChargeCount = 0
    let pending = []
    const flush = () => {
      if (pending.length) { lines.push(`  ${char} ${pending.join(', ')};`); pending = [] }
    }
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i]
      const isBurst = /^burst(?:\[[^\]]*\])?$/i.test(action)
      const isSkill = /^skill(?:\[[^\]]*\])?(?::\d+)?$/i.test(action)
      const isCharge = /^charge(?:\[[^\]]*\])?$/i.test(action)
      const isHoldSkill = /^skill\[[^\]]*hold\s*=\s*[1-9]/i.test(action)
      if (char === 'xiao' && action === 'jump' && /^(low_plunge|high_plunge)/.test(actions[i + 1] || '')) {
        flush()
        lines.push('  if .xiao.status.xiaoburst > 12 || .xiao.status.xianyun-airborne-buff > 60 {',
          '    xiao jump, ' + actions[i + 1] + ';', '  } else { xiao attack; }')
        i++
        continue
      }
      if (gamingPlunge && isSkill && i + 1 < actions.length && /^(low_plunge|high_plunge)$/i.test(actions[i + 1])) {
        flush()
        lines.push('  if .gaming.skill.ready {', `    gaming ${action}, ${actions[i + 1]};`, '  }')
        i++
        continue
      }
      let cond = null
      if (anaHonor) {
        if (isBurst) cond = '.anastasya.burst.ready && .anastasya.blessing == 2'
        else if (isHoldSkill) cond = '.anastasya.skill.cd == 0 && .anastasya.edict == 0'
        else if (isSkill) {
          // 手写连按逐次复查。六命额外 E 只消耗一次；其后不能排队等普通 E 转好。
          flush()
          const count = Math.min(20, Number(action.split(':')[1] || 1))
          for (let j = 0; j < count; j++) {
            lines.push('  if (.anastasya.edict == 2 || .anastasya.c6doom) && .anastasya.skill.ready {',
              '    anastasya ' + action.replace(/:\d+$/, '') + ';', '  }')
          }
          continue
        }
      } else if (mityaCharge) {
        if (isSkill) cond = '.mitya.skill.cd == 0'
        else if (isCharge) {
          cond = mityaChargeCount === 0
            ? '.mitya.core == 2 && .mitya.beacons >= 3'
            : '.mitya.core == 2 && .mitya.beacons >= 1'
          mityaChargeCount++
        }
      }
      if (!cond) {
        if (isBurst) cond = `.${char}.burst.ready`
        else if (isSkill) cond = `.${char}.skill.ready`
      }
      if (cond) {
        flush()
        // 荣耀形态下 Q 是主要爆发；若只差 1~3 秒冷却，先等 Q 而不是直接跳过
        // （否则每两轮才放一次 Q，120s 的满命女皇会白白损失一半爆发窗口）。
        if (anaHonor && isBurst) {
          lines.push(
            '  if .anastasya.blessing == 2 && .anastasya.burst.cd > 0 && .anastasya.burst.cd <= 180 {',
            `    while .anastasya.burst.cd > 0 && .anastasya.blessing == 2 && f() < ${frames} {`,
            '      wait(1);',
            '    }',
            '  }',
          )
        }
        lines.push(`  if ${cond} {`, `    ${char} ${action};`, '  }')
      } else {
        pending.push(action)
      }
    }
    flush()
  }
  // 站场片段已含自身的就绪判断，保留在达妮卡收尾 Q 之前，不再二次拆分。
  for (const line of onField) lines.push('  ' + line)
  return {
    // 末尾 wait(1) 保证即使所有受保护动作都在冷却，循环也能推进 1 帧，避免空转。
    scriptBody: `${firstActive ? `active ${firstActive};\n` : ''}while f() < ${frames} {\n${lines.join('\n')}${danicaOffFieldTail ? `\n${danicaOffFieldTail.join('\n')}` : ''}\n  wait(1);\n}`,
    hasEnergyGuards: lines.some(line => line.includes('.burst.ready')),
  }
}

/** 只在延长有明确原时长的脚本时续轴。不可把声明、函数和手写控制流塞进新循环。 */
function extendScript (body, fromSec, toSec, danicaOffField) {
  const frames = Math.round(toSec * 60)
  const original = Math.round(fromSec * 60)
  if (!(original > 0 && frames > original)) return body

  // 只延长最外层、末尾且帧数与原时长吻合的整轴 while。函数内等待或阶段边界保持原样。
  const lines = body.split(/\r?\n/)
  const code = lines.map(line => line.replace(/(?:#|\/\/).*$/, '').trim())
  let depth = 0
  let loop = -1
  for (const [i, line] of code.entries()) {
    if (!line) continue
    if (depth === 0) {
      const m = /^while\s+f\(\)\s*<\s*(\d+)\s*\{/.exec(line)
      loop = Number(m?.[1]) === original ? i : -1
    }
    const braces = line.replace(/"(?:\\.|[^"\\])*"/g, '')
    depth += (braces.match(/\{/g)?.length || 0) - (braces.match(/\}/g)?.length || 0)
  }
  if (loop >= 0 && depth === 0) {
    lines[loop] = lines[loop].replace(/(f\(\)\s*<\s*)\d+/, (_, prefix) => prefix + frames)
    return lines.join('\n')
  }

  const drops = []
  const actions = []
  for (const line of code.filter(Boolean)) {
    if (/^energy\s+[^;]+;$/.test(line)) { drops.push(line); continue }
    if (!/^active\s+\w+;$/.test(line)) {
      const m = /^\w+\s+([^;{}]+);$/.exec(line)
      if (!m || !splitActionTokens(m[1]).every(a => /^(?:skill|burst|attack|charge|dash|jump|aim|low_plunge|high_plunge|walk|sprint)(?:\[[^\]]*\])?(?::\d+)?$/.test(a))) return body
    }
    actions.push(line)
  }
  if (!actions.some(line => !/^active\s/.test(line))) return body
  const wrapped = wrapEnergyAwareLoop(actions.join('\n'), toSec, { danicaOffField })
  return [...drops, wrapped.scriptBody].join('\n')
}

/** 生成页面「手法」文本；后台副C的达妮卡 E 是放锚、Q 是护持之志（御前护卫）后的爆发。 */
export function formatRotationText (auto, { danicaOffField = false, danicaC2 = true } = {}) {
  const items = auto?.timeline || []
  if (!danicaOffField) return items.map(s => `${s.char}${s.action}`).join(' → ')
  // 无 C2（没有开局护持之志）时，先手 E 后首位无法立即 Q，实际 Q 落到其他人打完后；
  // 文本也按真实顺序把 Q 移到末尾，避免误报第一轮已吃加攻。
  if (danicaC2 === false) {
    const rest = []
    const qs = []
    for (const s of items) {
      const act = String(s.action).trim()
      if (s.char === '达妮卡' && /^Q$/i.test(act)) { qs.push(s); continue }
      const note = s.char === '达妮卡' && /^E$/i.test(act) ? '（放锚后下场）' : ''
      rest.push(`${s.char}${s.action}${note}`)
    }
    for (const _ of qs) rest.push('达妮卡Q（其他人打完后护持之志切入）')
    return rest.join(' → ')
  }
  return items.map(s => {
    const act = String(s.action).trim()
    if (s.char === '达妮卡' && /^E$/i.test(act)) return '达妮卡E（放锚）'
    if (s.char === '达妮卡' && /^Q$/i.test(act)) return '达妮卡Q（护持之志后）'
    return `${s.char}${s.action}`
  }).join(' → ')
}

/** 初筛、复验和最终模拟使用同一目标、切人延迟与额外掉落，开局能量只改变开局状态。 */
function axisScript ({ charLines, enemyLv = DEFAULT_CONFIG.defaultEnemyLv, enemyResPct = 10, swapDelay = 12, extraEnergy = false,
  ignoreBurstEnergy = false }, body, count = 1, duration = null) {
  const options = ['iteration=' + count, 'workers=1', 'swap_delay=' + swapDelay]
  if (duration > 0) options.push('duration=' + duration)
  if (ignoreBurstEnergy) options.push('ignore_burst_energy=true')
  const drops = extraEnergy && !/^\s*energy\b/im.test(body) ? 'energy every interval=120,180 amount=1;' : ''
  return [
    'options ' + options.join(' ') + ';', '', ...charLines,
    'target lvl=' + enemyLv + ' resist=' + (enemyResPct / 100) + ' pos=0,2.4 radius=2;',
    drops, '', body,
  ].join('\n')
}

/** 引擎用原始 Abil 键关联 DPS 和命中次数；译名只用于卡片。 */
export function buildAbilityBreakdown (stats, names, durationSec, totalMean) {
  const abilityRows = []
  const sources = new Map()
  const mean = value => typeof value === 'number' ? value : value?.mean
  names.forEach((name, i) => {
    const src = stats.source_dps?.[i]?.sources || {}
    const instances = stats.source_damage_instances?.[i]?.sources || {}
    const rows = []
    for (const [key, value] of Object.entries(src)) {
      const dps = mean(value)
      if (!Number.isFinite(dps) || dps <= 0) continue
      const total = dps * durationSec
      const count = mean(instances[key]) ?? 0
      const title = abilityZh(key, name)
      rows.push({
        abil: key, title, total, count,
        perHit: count > 0 ? total / count : total,
        share: totalMean > 0 ? total / totalMean : 0,
      })
      // 不同角色可能都叫 Skill / Burst / Normal 1，只有原键与含义都相同才合并。
      const id = key + '\0' + title
      const previous = sources.get(id)
      if (previous) previous[1] += total
      else sources.set(id, [key, total, title])
    }
    rows.sort((a, b) => b.total - a.total)
    if (rows.length) abilityRows.push({ name, rows })
  })
  const topSources = [...sources.values()].sort((a, b) => b[1] - a[1]).slice(0, 10)
  return { abilityRows, topSources }
}

// 不把漏跑的迭代、被截短的轴或缺角色的统计当成完整队伍成绩。零伤害辅助仍合法。
function simulationIssue (result, iterations, duration, memberCount) {
  const st = result?.stats
  if (result?.error) return result.error
  if (result?.failedIterations || st?.iterations !== iterations) {
    return '迭代不完整：' + (st?.iterations ?? 0) + '/' + iterations + '，失败 ' + (result?.failedIterations || 0) + ' 次'
  }
  if (!Number.isFinite(st?.total_damage?.mean) || !Number.isFinite(st?.dps?.mean)) return '缺少总伤或 DPS'
  if (st.total_damage.mean <= 0 || st.dps.mean <= 0) return '整队未产生伤害，请检查动作、目标和轴长'
  const seconds = st.duration?.mean
  if (!Number.isFinite(seconds) || !(seconds > 0) || (duration > 0 && Math.abs(seconds - duration) > 1 / 60 + 1e-6)) {
    return '模拟时长不符：' + (seconds ?? '缺失') + ' 秒，要求 ' + (duration || '自动') + ' 秒'
  }
  if (memberCount && (st.character_dps?.length !== memberCount || result.characters?.length !== memberCount ||
    st.character_dps.some(row => !Number.isFinite(row?.mean)))) return '角色伤害统计不完整（应有 ' + memberCount + ' 人）'
  return ''
}

/** 单次最终模拟的可机读质量摘要；界面只取其中稳定字段。 */
export function buildSimulationQuality ({
  backend, engineVersion, iterations, failedIterations = 0,
  searchStats, rotationMatch, searchDecision, warnings = [],
}) {
  const notes = Array.isArray(warnings) ? warnings : []
  return {
    backend: backend || null,
    engineVersion: engineVersion || null,
    iterations: Number(iterations) || 0,
    failedIterations: Math.max(0, Number(failedIterations) || 0),
    complete: Number(iterations) > 0 && !(Number(failedIterations) > 0),
    searchStats: {
      runs: Number(searchStats?.runs) || 0,
      reused: Number(searchStats?.reused) || 0,
    },
    searchDecision: searchDecision ? { ...searchDecision } : null,
    candidate: rotationMatch ? {
      kind: rotationMatch.kind || null,
      matchCount: Number(rotationMatch.count) || 0,
      presetId: rotationMatch.presetId || null,
      source: rotationMatch.source || null,
      adaptive: !!searchDecision?.adaptive,
    } : null,
    warningCount: notes.length,
    equipmentWarningCount: notes.filter(n => String(n).startsWith('装备条件：')).length,
    mechanismNoteCount: notes.filter(n => String(n).startsWith('手法适用说明：')).length,
  }
}

export function formatSimulationQuality (quality) {
  if (!quality) return ''
  const parts = []
  if (quality.backend) parts.push(quality.backend)
  if (quality.engineVersion) parts.push(quality.engineVersion)
  if (quality.iterations) parts.push(quality.iterations + ' 次迭代')
  if (quality.failedIterations) parts.push('失败 ' + quality.failedIterations + ' 次')
  const d = quality.searchDecision
  if (d) {
    parts.push(`匹配 ${d.tier}/4`)
    parts.push(`${d.adaptive ? '自适应' : ''}复验 ${d.confirmations} 条`)
    if (d.adaptive && Number.isFinite(d.topGapPct)) parts.push(`首二差 ${d.topGapPct.toFixed(1)}%`)
  }
  const st = quality.searchStats
  if (st && (st.runs || st.reused)) parts.push(`候选实跑 ${st.runs} / 缓存 ${st.reused}`)
  if (quality.warningCount) parts.push(`提示 ${quality.warningCount} 条`)
  return parts.length ? '质量：' + parts.join(' · ') : ''
}

/** 跨请求候选缓存上限：只留分数与取样摘要，不保留原始日志。 */
export const AXIS_SHARED_CACHE_LIMIT = 160
const sharedScores = new Map()
const sharedPending = new Map()
const engineIds = new WeakMap()
let nextEngineId = 0

function sharedCacheGet (key) {
  const value = sharedScores.get(key)
  if (!value) return null
  // Map 插入顺序即 LRU：命中后移到末尾。
  sharedScores.delete(key)
  sharedScores.set(key, value)
  return value
}

function sharedCacheSet (key, value) {
  sharedScores.delete(key)
  sharedScores.set(key, value)
  while (sharedScores.size > AXIS_SHARED_CACHE_LIMIT) {
    sharedScores.delete(sharedScores.keys().next().value)
  }
}

/** 真实引擎按安装文件指纹隔离；测试/注入引擎按函数身份隔离。 */
function engineCacheToken (engine, backend) {
  if (engine !== runEngine) {
    if ((typeof engine === 'function' || (typeof engine === 'object' && engine))) {
      let id = engineIds.get(engine)
      if (!id) {
        id = ++nextEngineId
        engineIds.set(engine, id)
      }
      return ['custom', id]
    }
    return ['primitive', typeof engine, String(engine)]
  }
  try {
    const st = engineStatus({ prefer: backend })
    return ['builtin', st.prefer, st.active, st.platform, st.version || '',
      st.exe ? [st.exe.path, st.exe.size, st.exe.mtimeMs] : null,
      st.wasm ? [st.wasm.path, st.wasm.size, st.wasm.mtimeMs] : null]
  } catch (err) {
    return ['builtin-status-error', String(err?.message || err).slice(0, 120)]
  }
}

export function createAxisEvaluator (settings, engine = runEngine) {
  const { startEnergy } = settings
  const stats = { runs: 0, reused: 0 }
  // 只保留首条真实错误，不为失败候选缓存结果，也不把整段脚本交给图片模板。
  let firstError = ''
  const fail = reason => {
    firstError ||= String(reason).replace(/\s+/g, ' ').slice(0, 320)
    return null
  }
  const evaluate = async (candidateBody, candidateDuration, count, sample = false, fieldIndex = -1) => {
    const candidateUseDur = Number(candidateDuration) > 0 ? Number(candidateDuration) : null
    const script = applyStartEnergy(axisScript(settings, candidateBody, count, candidateUseDur), startEnergy)
    // 直接以实际送入引擎的完整脚本为键：面板、装备、开局能量、敌人、轴长与环境均在其中，
    // 再显式带上次数、采样、成员校验和引擎安装指纹，避免跨请求误复用。
    const key = JSON.stringify([
      engineCacheToken(engine, settings.backend),
      candidateBody, candidateUseDur, count, sample, settings.memberCount || 0, settings.backend || '',
      script,
    ])
    let score = sharedCacheGet(key)
    if (score) stats.reused++
    else {
      let job = sharedPending.get(key)
      if (job) stats.reused++
      else {
        stats.runs++
        job = (async () => {
          let result
          try {
            result = await engine(script, {
              iterations: count, sample,
              prefer: settings.backend,
            })
          } catch (err) { return { issue: err.message || err } }
          try {
            const issue = simulationIssue(result, count, candidateUseDur, settings.memberCount)
            if (issue) return { issue }
            const dps = result.stats.dps.mean
            const active = new Set(Object.entries(result.stats?.source_dps || {}).filter(([, row]) => fieldActive(row?.sources)).map(([i]) => Number(i)))
            const value = { active, dps, dpsSD: result.stats.dps.sd, sample: result.sampleLogs ? meltSample(result.sampleLogs, candidateUseDur) : null }
            if (candidateBody.includes('.anastasya.edict')) {
              value.doomThird = result.stats.source_damage_instances?.some(row =>
                Object.entries(row?.sources || {}).some(([name, v]) => name.startsWith('Palestar Edict: Doom 3') && !name.includes('(C6)') && v?.mean > 0))
            }
            sharedCacheSet(key, value)
            return { value }
          } catch (err) {
            return { issue: err.message || err }
          }
        })()
        sharedPending.set(key, job)
        job.finally(() => { if (sharedPending.get(key) === job) sharedPending.delete(key) })
      }
      const outcome = await job
      if (outcome.issue) return fail(outcome.issue)
      score = outcome.value
    }
    // 共享的是内部统计；各调用仍须单独检查站场约束并生成公开返回结构。
    if (!score) return null
    if (fieldIndex >= 0 && !score.active.has(fieldIndex)) return null
    return { dps: score.dps, ...(Number.isFinite(score.dpsSD) ? { dpsSD: score.dpsSD } : {}), duration: candidateUseDur, body: candidateBody, sample: score.sample, doomThird: score.doomThird }
  }
  return Object.assign(evaluate, { stats, failure: () => firstError })
}

export async function probeTeam (members, settings = {}) {
  const duration = settings.duration || 120
  const { lines, backend, unsupported, issues } = await buildCharSections(members)
  if (unsupported.length) throw new Error(issues.join('；'))
  const names = members.map(m => m.name)
  const consMap = Object.fromEntries(members.map(m => [m.name, Number(m.av?.cons ?? m.cons) || 0]))
  const evaluate = createAxisEvaluator({ ...settings, charLines: lines, backend, memberCount: members.length })
  if (names.length === 4 && duration >= 10 && duration <= 300) {
    const plans = buildHybridPlans({ names, members, duration, cons: consMap, frames: await loadFrames(), actionToGcsim, wrap: wrapEnergyAwareLoop })
    // 推荐初筛按同样的匹配档位，仅取前两条5次采样；正式计算再做完整复验。
    for (const tier of [4, 3, 0]) {
      const pool = plans.filter(p => p.matchCount === tier)
      const subset = [...new Set([pool[0], pool.find(p => p.equipmentVariant) || pool[1]])].filter(Boolean)
      const rows = await Promise.all(subset.map(p => evaluate(p.body, duration, 5)))
      const best = Math.max(0, ...rows.filter(Boolean).map(r => r.dps))
      if (best > 0) return best
    }
  }
  const plans = lunarPlans(names, duration, consMap, Object.fromEntries(members.map(m => [m.name, m.av?.weapon?.name || m.weapon?.name])))
  if (plans.length) {
    let best = 0
    // 初筛使用两种相反的辅助顺序。完整比较留给正式复验。
    const probes = new Set([plans[0], plans[5], ...plans.filter(p => p.probe)].filter(Boolean))
    const scores = await Promise.all([...probes].map(plan => evaluate(plan.body, duration, 5)))
    for (const score of scores) if (score) best = Math.max(best, score.dps)
    if (best) return best
  }
  // 队伍推荐初筛也试女皇站场，不能只看原先连按三段的第一条默认轴。
  let honorDps = 0
  if (names.length === 4 && names.includes('安娜丝塔夏') && duration >= 60) {
    const { honorCombos, honorPlans } = await import('./anastasya-search.js')
    const combos = honorCombos(consMap.安娜丝塔夏, duration)
    const probe = combos.find(c => c.mid && c.third) || combos.find(c => c.third)
    const plans = honorPlans(honorOpeners(names, actionToGcsim), probe, duration, wrapEnergyAwareLoop)
    for (const p of [plans[0], plans[5]].filter(Boolean)) {
      const score = await evaluate(p.body, duration, 5)
      if (score) honorDps = Math.max(honorDps, score.dps)
    }
  }
  const result = await buildAutoBest(names, await loadFrames(), lines, {
    members, duration, evaluate, quick: true, consMap
  })
  if (!result?.dps && !honorDps && evaluate.failure()) throw new Error(evaluate.failure())
  return Math.max(result?.dps || 0, honorDps) || null
}

async function buildAutoBest (names, frames, charLines, { warnings = [], enemyLv = DEFAULT_CONFIG.defaultEnemyLv, duration = null, danicaC2 = true, members = [], startEnergy, ignoreBurstEnergy, consMap = {}, quick = false, evaluate = createAxisEvaluator({ charLines, enemyLv, startEnergy, ignoreBurstEnergy }) } = {}) {
  const rots = await import('./rotations.js')
  const genericNames = names.filter(name => !rots.CHAR_ROTATIONS[name])
  if (genericNames.length) {
    warnings.push(`默认手法未收录：${genericNames.join('、')} 使用通用 E/Q 兜底；该队仍可模拟，但结果不是已核实的最优手法。`)
  }
  // 双形态/多主C分配：命座高的当主C；命座相同则每个候选各跑一遍比队伍 DPS
  const assignments = rots.flexibleDpsAssignments(names, { consMap })
  const isDanicaOffField = (modes, mainDps) => names.some(n => n !== '达妮卡' && (rots.rotationFor(n, names, { mode: modes?.[n] || null }).role === 'dps' || n === mainDps))
  const ORDER_PROBE_ITERATIONS = quick ? 5 : 20
  const ORDER_CONFIRM_ITERATIONS = 100
  const longDur = Number(duration) > 0 ? Number(duration) : null

  const evaluateOrder = async (order, iterationCount, { modes, mainDps, offField, plan, preOrder = null }) => {
    const auto = rots.buildAutoRotation(names, frames, { order, modes, mainDps, preOrder, plan })
    if (!auto.segs.length) return null
    let body = segsToGcsimScript(auto.segs.map(s => [s[0], s[1]]), { warnings: [], pickup: plan?.pickup })
    // 长轴不能只看单轮探针（短循环里角色能量/形态完全不同，实测会选错顺序）。
    // 只要请求轴长超过单轮1.5倍，候选序也用相同轴长+能量/形态条件包装来比 DPS。
    const isLong = longDur && longDur > auto.totalSec * 1.5
    if (isLong) body = wrapEnergyAwareLoop(body, longDur, { danicaOffField: offField }).scriptBody
    const probeDur = longDur || auto.totalSec
    const score = await evaluate(body, probeDur, iterationCount)
    return score ? { dps: score.dps, auto, body } : null
  }
  // 先手顺序候选：多个先手角色（如米提亚长E + 达妮卡放锚）时逐一枚举先后
  const preOrderCandidates = (modes) => {
    const preNames = names.filter(n => {
      const r = rots.rotationFor(n, names, { mode: modes?.[n] || null })
      return r.pre && r.preOpen
    })
    if (preNames.length <= 1) return [null]
    if (preNames.length === 2) return [[preNames[0], preNames[1]], [preNames[1], preNames[0]]]
    const out = []
    const perm = (arr) => {
      if (arr.length <= 1) return [arr]
      const res = []
      for (let i = 0; i < arr.length; i++) {
        const head = arr[i]
        for (const t of perm([...arr.slice(0, i), ...arr.slice(i + 1)])) res.push([head, ...t])
      }
      return res
    }
    return perm(preNames)
  }

  const allResults = []
  const allTried = []
  for (const assign of assignments) {
    const { modes, mainDps, reason } = assign
    const offField = isDanicaOffField(modes, mainDps)
    if (offField && names.includes('达妮卡')) {
      warnings.push(`达妮卡：${reason} → 后台副C，E 放锚 + 心意满后切入护持之志 Q，不站场锚击`)
    }
    let orders = rots.enumerateOrders(names, { mainDps, modes })
    // 达妮卡开大才给全队加攻：后台副C可首位先手（先手顺序由 preOrder 候选再比较）
    if (orders && offField && names.includes('达妮卡')) {
      const first = orders.filter(o => o[0] === '达妮卡')
      if (first.length) orders = first
    }
    if (!orders || !orders.length) {
      orders = [names]
    }
    const assignmentResults = []
    const seen = new Set()
    for (const preOrder of preOrderCandidates(modes)) {
      for (const plan of buffPlans(orders, members, mainDps)) {
        const { order } = plan
        const result = await evaluateOrder(order, ORDER_PROBE_ITERATIONS, { modes, mainDps, offField, preOrder, plan })
        if (quick && result) return result
        if (result && seen.has(result.body)) continue
        if (result) seen.add(result.body)
        const preTxt = (plan.pre ? ' 先手' + plan.pre + 'E' : preOrder ? ` 先手${preOrder.join('→')}` : '') + (plan.open?.班尼特 ? ' 班尼特Q' : '') + (plan.open?.茜特菈莉 ? ' 茜特菈莉EQA' : '')
        allTried.push(`${reason}${preTxt} ${order.join('→')}: ${result ? Math.round(result.dps).toLocaleString() : '失败'}`)
        if (result) {
          const candidate = { order, plan, modes, mainDps, offField, reason, preOrder, ...result }
          assignmentResults.push(candidate)
          allResults.push(candidate)
        }
      }
    }
    if (!assignmentResults.length) continue
    // Top 2 复验，避免 20 次样本的偶然差异决定最终方案
    const top = assignmentResults.sort((a, b) => b.dps - a.dps).slice(0, 2)
    for (const candidate of top) {
      const confirmed = await evaluateOrder(candidate.order, ORDER_CONFIRM_ITERATIONS, { modes, mainDps, offField, plan: candidate.plan, preOrder: candidate.preOrder })
      if (confirmed) { candidate.dps = confirmed.dps; candidate.confirmed = true }
    }
  }
  if (!allResults.length) {
    warnings.push(`排列/形态搜索全部实跑失败（试了 ${allTried.length} 个候选），回退默认序`)
    const modes = assignments[0]?.modes || null
    const mainDps = assignments[0]?.mainDps || null
    const offField = isDanicaOffField(modes, mainDps)
    const auto = rots.buildAutoRotation(names, frames, { modes, mainDps })
    if (!auto.segs.length) return null
    return {
      scriptBody: segsToGcsimScript(auto.segs.map(s => [s[0], s[1]]), { warnings }),
      rotationText: formatRotationText(auto, { danicaOffField: offField, danicaC2 }),
      totalSec: auto.totalSec,
      modes, mainDps, danicaOffField: offField,
    }
  }
  // 只在「同复验预算」的结果里取最高；没复验成功的取初筛
  const confirmed = allResults.filter(r => r.confirmed)
  const pool = confirmed.length ? confirmed : allResults
  const best = pool.reduce((a, b) => (b.dps > a.dps ? b : a))
  if (best.plan.pickup) warnings.push(best.plan.pickup.name + ' 动作后尝试拾取 ' + best.plan.pickup.element + ' 晶片，增伤由模拟器判定')
  if (assignments.length > 1) {
    warnings.push(`双主C分配实跑（${ORDER_PROBE_ITERATIONS}→${ORDER_CONFIRM_ITERATIONS} 次）：${assignments.map(a => `${a.reason}${a.mainDps && best.mainDps === a.mainDps ? ' → ' + Math.round(best.dps).toLocaleString() + ' DPS' : ''}`).join('；')}；采用「${best.reason}」`)
  }
  warnings.push(`排列搜索：${allTried.length} 个候选初筛 ${ORDER_PROBE_ITERATIONS} 次，Top ${Math.min(2, allResults.length)} 复验 ${ORDER_CONFIRM_ITERATIONS} 次；最优「${best.reason}｜${best.order.join('→')}」DPS ${Math.round(best.dps).toLocaleString()}`)
  warnings.push(...allTried.map(t => `  ${t}`))
  return {
    scriptBody: best.body,
    rotationText: formatRotationText(best.auto, { danicaOffField: best.offField, danicaC2 }),
    totalSec: best.auto.totalSec,
    modes: best.modes, mainDps: best.mainDps, danicaOffField: best.offField,
  }
}

/** 按本机同口径实跑 DPS 选出最佳候选；无效候选不会覆盖有效结果。 */
export function chooseBestRotationCandidate (candidates) {
  return (candidates || [])
    .filter(c => Number.isFinite(Number(c?.dps)) && Number(c.dps) > 0)
    .reduce((best, candidate) => !best || Number(candidate.dps) > Number(best.dps) ? candidate : best, null)
}

/** 本地脚本库：只认实际动作体；面板由当前 UID 提供。 */
export function loadLocalRotationCandidates (names, warnings = []) {
  const dir = path.join(PLUGIN_ROOT, 'config', 'scripts')
  const ids = names.map(toGcsimChar)
  if (!ids.length || ids.some(id => !id)) return []
  let files
  try { files = fs.readdirSync(dir, { withFileTypes: true }) } catch (err) {
    if (err.code !== 'ENOENT') warnings.push(`本地脚本目录不可读：${err.message}`)
    return []
  }
  const select = items => items.filter(it => it.ids.length === ids.length && it.ids.every(id => ids.includes(id)))
    .map(it => ({ source: it.source, text: it.text, body: it.body, duration: it.duration }))
  const entries = files.filter(x => x.isFile() && /\.txt$/i.test(x.name) && !/^(?:测试|KQM-)/i.test(x.name)).map(x => x.name).sort()
  // 原地编辑不会可靠地改变目录 mtime，需逐文件检查元数据；未变化时仍不读内容。
  const stamps = []
  let complete = true
  for (const entry of entries) {
    try {
      const stat = fs.statSync(path.join(dir, entry))
      stamps.push([entry, stat.size, stat.mtimeMs, stat.ctimeMs])
    } catch (err) {
      complete = false
      warnings.push(`跳过本地脚本 ${entry}：${err.message}`)
    }
  }
  const sig = JSON.stringify(stamps)
  if (complete && _localScripts?.sig === sig) return select(_localScripts.items)
  const parsed = []
  const seen = new Set()
  for (const [entry] of stamps) {
    try {
      const name = entry.replace(/\.txt$/i, '')
      const raw = fs.readFileSync(path.join(dir, entry), 'utf8')
      const body = stripGlobalLines(raw, { keepEnergy: false })
      const code = body.replace(/"(?:\\.|[^"\\])*"|(?:#|\/\/)[^\n]*/g, ' ')
      const actors = new Set([...code.matchAll(/(?:^|[;{}])\s*([a-z_][\w-]*)\s+(?:skill|burst|attack|charge|dash|jump|aim|low_plunge|high_plunge|walk|sprint)\b/gim)].map(m => m[1].toLowerCase()))
      if (!body || seen.has(body)) continue
      seen.add(body)
      parsed.push({ source: `本地脚本 ${name}`, text: `本地手法（${name}）`, body, duration: parseScriptDuration(raw), ids: [...actors] })
    } catch (err) {
      complete = false
      warnings.push(`跳过本地脚本 ${entry}：${err.message}`)
    }
  }
  // 文件占用、权限等临时错误不能固化为空结果；下一次调用重新尝试并保留告警。
  _localScripts = complete ? { sig, items: parsed } : null
  return select(parsed)
}

/** 本地脚本显式声明的轴长（`options ... duration=N` 或顶部 `# duration: N`），没有就 null */
export function parseScriptDuration (raw) {
  const s = String(raw || '')
  const dm = /\bduration\s*=\s*([\d.]+)/i.exec(s)
  if (dm) { const v = parseFloat(dm[1]); if (v > 0) return v }
  const cm = /(?:^|\n)\s*#\s*duration\s*[:=]\s*([\d.]+)/i.exec(s)
  if (cm) { const v = parseFloat(cm[1]); if (v > 0) return v }
  return null
}

/**
 * 用 gcsim 算整轴。
 *
 * @param {Object} o
 * @param {Array}  o.calcable   成员（含 char/av/sets/name/cons）
 * @param {Object} [o.rotation] 显式手法（parseRotationSpec 结果）
 * @param {number} [o.enemyLv]
 * @param {number} [o.duration] 轴长（秒）；null = 用自动拼轴的时长
 * @param {number} [o.iterations] 迭代次数（>1 走 aggregator，默认 1）
 * @param {number} [o.startEnergy] 开局能量（null = gcsim 默认满能量）
 * @param {boolean} [o.ignoreBurstEnergy] 忽略爆发能量限制
 * @param {boolean} [o.dualCaliber] 是否同时算「期望 + 全暴击」两口径
 * @returns {Object} { ok, unsupported?, ... }
 */
export async function runGcsimAxis ({
  calcable, rotation = null, enemyLv = DEFAULT_CONFIG.defaultEnemyLv, duration = null,
  iterations = 1, startEnergy = null, ignoreBurstEnergy = false,
  dualCaliber = false, onProgress = null, useKqm = false,
  enemyResPct = 10, swapDelay = 12, extraEnergy = false,
}) {
  const issue = engineIssue()
  if (issue) return { ok: false, reason: issue }
  const { lines: charLines, backend, unsupported, issues, charMap } = await buildCharSections(calcable)
  if (unsupported.length) {
    const { active, version } = engineStatus()
    const label = [active, version].filter(Boolean).join(' ')
    return { ok: false, unsupported, reason: label + '：' + issues.join('；') }
  }
  const settings = { charLines, backend, memberCount: calcable.length, enemyLv, enemyResPct, swapDelay, extraEnergy, startEnergy, ignoreBurstEnergy }
  const evaluate = createAxisEvaluator(settings)
  const names = calcable.map(m => m.name)
  // 有其他主C时达妮卡按后台副C处理；无其他主C则保留她自己的前台循环（队内有 driver 驾驶员同样按后台）。
  const danicaOffField = names.some(n => n !== '达妮卡' && (roleOf(n) === 'dps' || isEffectiveDps(n, names)))
  const danicaC2 = (calcable.find(m => m.name === '达妮卡')?.cons || 0) >= 2
  /** 降级/失败信息：动作映射缺失、迭代聚合失败等都要让上层看到，不能静默 */
  const warnings = []

  // ── 手法 ──
  warnings.push(...calcable.flatMap(equipmentWarnings).map(note => '装备条件：' + note))
  let scriptBody = ''
  let rotationText = ''
  let rotationProvenance = null
  let rotationMatch = null
  let searchDecision = null
  let autoDur = null
  let skipWrap = false     // 候选实跑结果直接使用，不再包循环
  if (rotation?.rawScript) {
    // 用户直接粘 gcsim 脚本（可含 fn / for / while / pick_up_crystallize 等高级语法）。
    // 只抽走 options / target 这类全局行由本函数统一重写，其余原样保留，
    // 否则用户脚本里的 target 位置会和我们的冲突。
    const cleaned = stripGlobalLines(rotation.rawScript, { keepEnergy: extraEnergy })
    // 用户没写 active 时补一条（gcsim 要求先声明场上角色）
    const hasActive = /^\s*active\s+\w+/m.test(cleaned)
    const firstG = charMap[names[0]] || toGcsimChar(names[0])
    scriptBody = hasActive ? cleaned : `active ${firstG};\n\n${cleaned}`
    rotationText = rotation.summary || '自定义 gcsim 脚本'
    autoDur = rotation.durationSec ?? parseScriptDuration(rotation.rawScript)
    scriptBody = extendScript(scriptBody, autoDur, duration, danicaOffField)
  } else if (rotation?.list?.length) {
    // 显式手法：角色:动作xN
    const segs = []
    for (const item of rotation.list) {
      for (const { action, n } of item.actions) {
        for (let i = 0; i < n; i++) segs.push([item.name, action])
      }
    }
    const actionIssues = []
    scriptBody = segsToGcsimScript(segs, { warnings: actionIssues })
    if (!scriptBody || actionIssues.length) return { ok: false, reason: actionIssues.join('；').replaceAll('，已跳过', '') || '没有可执行动作' }
    rotationText = rotation.list.map(x => `${x.name} ${x.actions.map(a => a.action + (a.n > 1 ? `×${a.n}` : '')).join('+')}`).join(' ｜ ')
    // 单轮时长：显式手法没给 durationSec 时，用帧数据估（否则 useDur=120 但
    // oneLoop=null → 循环包装不生效，120s 只跑一遍手法，总伤会低一个数量级）
    if (rotation.durationSec) {
      autoDur = rotation.durationSec
    } else {
      try {
        const frames = await loadFrames()
        let acc = 0
        for (const [cn, act] of segs) acc += actionDuration(frames, cn, act) || 1
        autoDur = acc > 0 ? acc : null
      } catch { autoDur = null }
    }
  } else {
    // 本地优先：自动拼轴与本地整队脚本同口径实跑比较；KQM 仅在显式开启时作为额外候选。
    const frames = await loadFrames()
    const consMap = Object.fromEntries(calcable.map(m => [m.name, Number(m.av?.cons ?? m.cons) || 0]))
    let auto = await buildAutoBest(names, frames, charLines, { evaluate, warnings, enemyLv, duration, danicaC2, consMap, members: calcable, startEnergy, ignoreBurstEnergy })
    // 旧通用轴失败不能挡住机制兜底（例如未加载喵喵时重击前置普攻未知）。
    if (!auto && names.length === 4 && duration !== 0) {
      const seconds = Number(duration) > 0 ? Number(duration) : 120
      const plans = buildHybridPlans({ names, members: calcable, duration: seconds, cons: consMap, frames, actionToGcsim, wrap: wrapEnergyAwareLoop })
      const fallback = await searchHybrid({ plans, duration: seconds, evaluate, iterations, warnings })
      if (fallback) {
        searchDecision = fallback.searchDecision || null
        auto = { scriptBody: fallback.body, totalSec: seconds, rotationText: fallback.text, mainDps: fallback.main }
        warnings.push('旧通用轴无可用结果，已由固定队匹配/角色机制排轴继续计算')
      }
    }
    if (!auto) return { ok: false, reason: evaluate.failure() || '无法拼出手法' }
    const danicaOffField = auto.danicaOffField ?? names.some(n => n !== '达妮卡' && (roleOf(n) === 'dps' || isEffectiveDps(n, names)))
    const candidates = []
    const sandroneSeeds = []
    const compareIterations = Math.max(20, Math.min(100, Number(iterations) || 30))
    const evaluateCandidate = (body, seconds, count = compareIterations, ...rest) => evaluate(body, seconds, count, ...rest)

    const localCandidates = loadLocalRotationCandidates(names, warnings)
    let hits = []
    if (useKqm && names.length >= 2) {
      try {
        const kqm = await import('./kqm-search.js')
        hits = await kqm.searchKqmRotations(names.map(n => toGcsimChar(n)).filter(Boolean), { limit: 50 })
      } catch (err) {
        warnings.push(`社区手法检索不可用（${String(err.message || err).slice(0, 60)}），继续使用本地候选`)
      }
    }
    const validHits = hits.slice(0, 3).filter(h => extractRotationBody(h.config))
    // ⚠️ duration 可能是 null（未指定，用候选里最长的轴）或 0（显式要求「一轮」）。
    // 不能用 Number(duration) === 0 判断：Number(null) 也是 0，会把 null 误当一轮，
    // 导致本地脚本被截到 auto.totalSec（17.5s），120s 脚本只跑第一段。
    const commonDuration = Number(duration) > 0
      ? Number(duration)
      : (duration === 0 ? auto.totalSec : (Math.max(Number(auto.totalSec) || 0, ...localCandidates.map(c => Number(c.duration) || 0), ...validHits.map(h => Number(h.duration) || 0)) || null))
    // 离线复验库只提供动作候选；队伍、命座、武器和队友投资必须匹配，DPS仍按当前面板实跑。
    const atlasCandidates = loadAtlasCandidates({ members: calcable, names, durationSec: commonDuration, warnings })

    // 角色机制模板：按角色自身状态/命座/武器在 gcsim 里分支，不绑定成型队伍
    let templateCandidates = []
    try {
      const tpl = await import('./rotation-templates.js')
      templateCandidates = tpl.buildTemplateCandidates({ names, durationSec: commonDuration || auto.totalSec, actionToGcsim })
    } catch (err) {
      warnings.push(`角色模板生成失败：${String(err.message || err).slice(0, 60)}`)
    }

    let autoBody = auto.scriptBody
    const autoDuration = commonDuration || auto.totalSec
    if (commonDuration > auto.totalSec * 1.5 && !/^\s*(for|while)\b/m.test(autoBody)) {
      autoBody = wrapEnergyAwareLoop(autoBody, commonDuration, { danicaOffField }).scriptBody
    }
    const autoResult = await evaluateCandidate(autoBody, autoDuration)
    if (autoResult) {
      const row = { ...autoResult, source: '自动排轴', text: auto.rotationText }
      candidates.push(row)
      if (names.includes('桑多涅') && (!auto.mainDps || auto.mainDps === '桑多涅')) sandroneSeeds.push(row)
    } else warnings.push(`自动排轴候选实跑失败（${compareIterations} 次），保留可用候选继续比较`)

    for (const local of localCandidates) {
      const body = /^\s*active\s+/m.test(local.body) ? local.body : `active ${charMap[names[0]] || toGcsimChar(names[0])};\n${local.body}`
      const result = await evaluateCandidate(extendScript(body, local.duration, autoDuration, danicaOffField), autoDuration)
      if (result) candidates.push({ ...result, source: local.source, text: local.text, matchCount: names.length === 4 ? 4 : 0 })
      else warnings.push(`${local.source} 实跑失败，跳过该候选`)
    }

    for (const atlas of atlasCandidates) {
      const result = await evaluateCandidate(atlas.body, commonDuration)
      if (result) candidates.push({ ...result, source: atlas.source, text: atlas.text, provenance: atlas.provenance, matchCount: names.length === 4 ? 4 : 0 })
      else warnings.push(`${atlas.source} 当前面板实跑失败，跳过该候选`)
    }

    for (const tplCand of templateCandidates) {
      const result = await evaluateCandidate(tplCand.body, commonDuration || auto.totalSec)
      if (result) {
        const row = { ...result, source: tplCand.source, text: tplCand.text }
        candidates.push(row)
        if (tplCand.main === '桑多涅') sandroneSeeds.push(row)
      } else warnings.push(`${tplCand.source} 实跑失败，跳过该候选`)
    }

    for (const h of validHits) {
      const cleaned = extractRotationBody(h.config, { keepEnergy: false })
      const body = /^\s*active\s+/m.test(cleaned) ? cleaned : `active ${charMap[names[0]]};\n${cleaned}`
      const result = await evaluateCandidate(extendScript(body, parseScriptDuration(h.config) || h.duration, autoDuration, danicaOffField), autoDuration)
      if (result) {
        candidates.push({
          ...result,
          source: `社区 ${String(h.id || '').slice(0, 14)}`,
          text: `社区手法（${String(h.id || '').slice(0, 14)}）：${String(h.description || '').slice(0, 60)}`,
          id: h.id,
          benchmarkDps: Number(h.dps) || 0,
        })
      } else {
        warnings.push(`社区 ${String(h.id || '').slice(0, 14)} 实跑失败，跳过该候选`)
      }
    }

    if (duration !== 0 && autoDuration >= 60) {
      const plans = lunarPlans(names, autoDuration, consMap, Object.fromEntries(calcable.map(m => [m.name, m.av?.weapon?.name || m.weapon?.name])))
      candidates.push(...await searchLunar(plans, autoDuration, evaluateCandidate, compareIterations, warnings))
    }
    if (names.includes('梦见月瑞希') && duration !== 0 && autoDuration >= 60) {
      const { dreamPlans } = await import('./rotation-templates.js')
      const scored = []
      const seen = new Set()
      const probe = async plan => {
        if (seen.has(plan.body)) return
        const r = await evaluateCandidate(plan.body, autoDuration, 20)
        if (r) { seen.add(plan.body); scored.push({ ...plan, ...r }) }
      }
      const plans = dreamPlans(names, autoDuration, actionToGcsim)
      for (const plan of plans) await probe(plan)
      const valid = scored.length
      const rank = (a,b) => b.dps - a.dps
      const top = new Set(scored.sort(rank).slice(0, 4).map(p => p.order.join('/')))
      const deep = iterations >= 200
      const variants = [[6,true],[8,true],[9,true],[10,false],[6,false],[8,false],[9,false]]
      for (const [seconds, useQ] of variants) {
        for (const p of dreamPlans(names, autoDuration, actionToGcsim, seconds, useQ)) {
          if (deep || (seconds === 9 && !useQ) || top.has(p.order.join('/'))) await probe(p)
        }
      }
      for (const p of scored.sort(rank).slice(0, deep ? 6 : 3)) {
        const result = await evaluateCandidate(p.body, autoDuration, compareIterations)
        if (result) candidates.push({ ...p, ...result })
      }
      if (plans.length) warnings.push('梦浮留场顺序有效 ' + valid + '/' + plans.length + '，含时长和Q变体 ' + scored.length)
    }
    // 固定同一面板，分别比较每个可站场角色；不按命座预先淘汰其他主C。
    if (duration !== 0 && autoDuration >= 60 && names.length === 4 && names.every(n => starPool.includes(n))) {
      for (const main of drivers(calcable)) {
        // 每位主 C 最多 6 个队友排列 × 2 个动作变体。逐条同预算比较，避免十次暴击抽样
        // 在初筛中淘汰另一条有效轴，再只给幸存的两条加迭代。
        const fieldIndex = needsField(main) ? names.indexOf(main) : -1
        let valid = 0
        for (const plan of starPlans(calcable, main, autoDuration, wrapEnergyAwareLoop)) {
          const r = await evaluateCandidate(plan.body, autoDuration, compareIterations, false, fieldIndex)
          if (!r) continue
          valid++
          const row = { ...plan, ...r, fieldIndex, source: '星反应分支 ' + main }
          candidates.push(row)
          if (main === '桑多涅') sandroneSeeds.push(row)
        }
        warnings.push(main + '站场有效候选 ' + valid + '，各 ' + compareIterations + ' 次' + (fieldIndex >= 0 ? '（要求本人星超导伤害）' : ''))
      }
    }
    let best = chooseBestRotationCandidate(candidates)
    if (best && duration !== 0 && autoDuration >= 60 && iterations >= 20) {
      const plans = regionalPlans({ names, duration: autoDuration, cons: consMap, actionToGcsim, wrap: wrapEnergyAwareLoop })
      best = await searchRegional({ plans, original: best, duration: autoDuration, evaluate: evaluateCandidate, iterations, warnings })
      if (best.main === '桑多涅' && !sandroneSeeds.some(p => p.body === best.body)) sandroneSeeds.push(best)
    }
    if (!best && names.length === 4 && duration !== 0 && autoDuration >= 10 && autoDuration <= 300) {
      const plans = buildHybridPlans({ names, members: calcable, duration: autoDuration, cons: consMap, frames, actionToGcsim, wrap: wrapEnergyAwareLoop })
      best = await searchHybrid({ plans, candidates, duration: autoDuration, evaluate: evaluateCandidate, iterations, warnings })
      if (best) warnings.push('旧通用轴和专项候选无有效结果，已由角色机制组合继续计算')
    }
    const baseline = best
    if (isMeltTeam(names) && autoDuration > 0 && duration !== 0) {
      const pickup = Number(calcable.find(m => m.name === '希诺宁')?.sets?.['悠古的磐岩']) >= 4
      best = await searchMelt({ duration: autoDuration, pickup, original: baseline, evaluate: evaluateCandidate, iterations, warnings })
    }
    if (!best) return { ok: false, reason: evaluate.failure() || '自动排轴与其他候选均未产生有效伤害' }
    if (duration !== 0 && autoDuration >= 60 && iterations >= 20) {
      const { refineTiming, searchSandrone } = await import('./timing-search.js')
      const budget = Math.max(100, Math.min(500, iterations))
      if (sandroneSeeds.length) {
        best = await searchSandrone({ original: best, seeds: sandroneSeeds, cons: consMap.桑多涅, duration: autoDuration, evaluate: evaluateCandidate, budget, warnings })
      }
      if (names.length === 4 && names.includes('安娜丝塔夏')) {
        const { searchAnastasya } = await import('./anastasya-search.js')
        best = await searchAnastasya({
          original: best, names, cons: consMap.安娜丝塔夏, duration: autoDuration, wrap: wrapEnergyAwareLoop,
          actionToGcsim, evaluate: evaluateCandidate, budget, warnings,
        })
      }
      const labels = Object.fromEntries(names.map(n => [charMap[n], n]))
      best = await refineTiming(best, autoDuration, evaluateCandidate, labels, warnings, budget)
    }
    if (names.length === 4 && duration !== 0 && autoDuration >= 10 && autoDuration <= 300) {
      const exact = rankTeamPresets(names).find(p => p.matchCount === 4)
      const inherited = [...candidates, best].map(p => exact ? { ...p, matchCount: 4, presetId: exact.id } : p)
      const plans = buildHybridPlans({ names, members: calcable, duration: autoDuration, cons: consMap, frames, actionToGcsim, wrap: wrapEnergyAwareLoop })
      const hybrid = await searchHybrid({ plans, candidates: inherited, duration: autoDuration, evaluate: evaluateCandidate, iterations, warnings })
      if (hybrid) {
        best = hybrid
        searchDecision = hybrid.searchDecision || null
        rotationMatch = { count: hybrid.matchCount || 0, presetId: hybrid.presetId || null,
          kind: hybrid.matchCount === 4 ? 'fixed' : hybrid.matchCount >= 3 ? 'partial' : 'mechanisms', source: hybrid.source,
          ...(hybrid.replacement ? { replacement: hybrid.replacement } : {}),
          ...(searchDecision ? { searchDecision: { ...searchDecision } } : {}),
          mechanisms: hybrid.mechanisms || mechanismSummary(buildMechanismContext(names, calcable)) }
      }
    }
    if (best.provenance) rotationProvenance = best.provenance
    else if (baseline?.provenance) rotationProvenance = { ...baseline.provenance, lineageOnly: true, note: '后续搜索改变了动作体；离线复验记录仅说明候选来源，不验证改后的动作体。' }
    if (rotationProvenance) {
      warnings.push('采用已验证候选来源后仍按当前面板实跑；离线 DPS 不代表当前面板结果。')
      if (rotationProvenance.lineageOnly) warnings.push(rotationProvenance.note)
      for (const note of rotationProvenance.engineModelCaveats.slice(0, 3)) warnings.push('手法适用说明：' + note)
    }
    scriptBody = best.body
    rotationText = best.text
    autoDur = best.duration || auto.totalSec
    skipWrap = true   // 候选已是完整动作体（含循环），不再二次包裹
    if (baseline?.body !== best.body) {
      warnings.push(`最终采用 ${best.source}（复验 ${Math.round(best.dps)} DPS）`)
    } else if (candidates.length > 1) {
      warnings.push(`候选实跑（${compareIterations} 次，同一面板/轴长）：${candidates.map(c => `${c.source} ${Math.round(c.dps).toLocaleString()} DPS`).join('；')}；采用 ${best.source}`)
    } else {
      warnings.push(`候选实跑：采用 ${best.source}（${Math.round(best.dps).toLocaleString()} DPS）`)
    }
  }
  // ── 完整脚本 ──
  // target 必须带 pos + radius：玛薇卡的「燔天之火」重击是冲刺冲撞，
  // 只打自己周围一小圈；不指定目标位置时它落在默认点之外，会直接报
  // "no valid targets within flamestrider area" 让整条 gcsim 路径失败。
  // 这里统一放在角色前方 2.4 格（gcsim 官方模板的站位），单体木桩半径 2。
  //
  // ── 长轴：用 while f() < 轴长帧 循环，直到整段时间结束 ──
  // 旧实现按单轮×1.15 取整，120s 只排 4 轮（约96.9s），后面 23s 空转；
  // 现在按真实帧计时持续续轮，第 5 轮会继续排到 120s 截止。
  // 每个 burst 都用 `.char.burst.ready` 做条件：能量/冷却不足时只跳过这次 Q，
  // 继续该角色的 E/普攻，并在下一轮由队友 E 产球后再次尝试 Q。
  // 低贡献角色的 Q 在未就绪时自然跳过，不阻塞主要输出。
  //
  // ⚠️ 三种情况**不能**自动包循环：
  //   ① 用户 rawScript（已由 extendScript 单独处理）
  //   ② 预设 scriptFile（脚本自带 for + fn 定义，外层再包会把 fn 定义
  //      也一起套进循环体，且轮数翻倍 —— 实测火神队 934 万被拉成 1423 万）
  //   ③ 脚本体内已经出现 `for let i` / `while`
  const bodyHasLoop = /^\s*(for|while)\b/m.test(scriptBody)
  skipWrap = skipWrap || !!rotation?.rawScript || bodyHasLoop
  const useDur = duration > 0 ? duration : autoDur
  if (useDur && useDur > 0 && scriptBody && !skipWrap) {
    const oneLoop = autoDur || null
    if (oneLoop && oneLoop > 0 && useDur > oneLoop * 1.5) {
      const wrapped = wrapEnergyAwareLoop(scriptBody, useDur, { danicaOffField })
      scriptBody = wrapped.scriptBody
      warnings.push(`长轴 ${useDur}s（单轮约 ${oneLoop}s）：while 循环续排到时间结束；Q 能量不足时自动跳过并在后续轮次重试`)
    }
  }

  const script = axisScript(settings, scriptBody, iterations, useDur)
  const auditLunar = names.some(n => ['奈芙尔', '兹白', '菲林斯'].includes(n))
  const opts = { duration: useDur, startEnergy, ignoreBurstEnergy, onProgress, sample: true }

  // ── 跑模拟 ──
  // 引擎一次迭代也会返回完整的统计表，始终按相同的角色索引处理。
  const simResult = await (dualCaliber ? runDualCaliber : runIterations)({ script, prefer: backend, iterations, ...opts })
  if (simResult.error) return { ok: false, reason: simResult.error, script, warnings }
  const primary = simResult.expect || simResult
  const crit = simResult.fullCrit
  const elapsedMs = simResult.elapsedMs
  const simFailed = (primary.failedIterations || 0) + (crit?.failedIterations || 0)
  if (simResult.warnings?.length) warnings.push(...simResult.warnings)
  const st = primary.stats
  const td = st?.total_damage
  const totalMean = td?.mean
  const dpsMean = st?.dps?.mean
  const issuePrimary = simulationIssue(primary, iterations, useDur, names.length)
  if (issuePrimary) return { ok: false, reason: issuePrimary, script, warnings }
  if (dualCaliber) {
    const issueCrit = simulationIssue(crit, iterations, useDur, names.length)
    if (issueCrit) return { ok: false, reason: '全暴击：' + issueCrit, script, warnings }
  }
  const durationSec = st.duration.mean
  const members = names.map((n, i) => {
    const total = st.character_dps[i].mean * durationSec
    return { name: n, gcsimName: charMap[n], total, share: 0 }
  })
  const mTotal = members.reduce((s, m) => s + m.total, 0)
  for (const m of members) m.share = mTotal > 0 ? m.total / mTotal : 0

  const { abilityRows, topSources } = buildAbilityBreakdown(st, names, durationSec, totalMean)

  // 单次取样（只跑一次 sample）：同时用于 极星辉域层数 与 最强一击。
  // 之前这里调了 sample() + damageLogs() + maxHitOf() 共 3 次取样（后两个内部各调一次 sample），
  // 逐击伤害 UI 已删 → 只留 stellar / maxHit 需要的日志，合并成一次取样。
  let melt = null
  let stellar = null
  let maxHit = null
  let lunarBuffs = []
  try {
    // 最强一击与辉域必须来自正式计算所用的同一后端，不要为原生结果另起 WASM。
    const logs = primary.sampleLogs
    if (logs) {
      if (auditLunar) lunarBuffs = lunarBuffAudit(logs, names)
      if (isMeltTeam(names)) {
        melt = meltSample(logs, useDur)
        warnings.push('最终轴单次样本：Q融化 ' + melt.qMelt + '/' + melt.bursts + '，摩托重击融化 ' + melt.caMelt + '/' + melt.charges + '，末尾无伤害 ' + melt.tail.toFixed(2) + 's')
      }
      const st = simulatePolestarStacks(logs)
      if (st.samples > 0) {
        stellar = {
          max: st.max,
          avg: Number(st.avg.toFixed(2)),
          samples: st.samples,
          mult: stacksToMult(st.max),
          multAvg: st.multAvg,
        }
      }
      // 最强一击：从同一次取样日志里找最大单击伤害
      let best = null
      for (const l of logs) {
        if (l.event !== 'damage') continue
        const inner = l.logs || {}
        const v = Number(inner.damage) || 0
        if (v <= 0) continue
        if (!best || v > best.value) {
          best = {
            value: v,
            char: names?.[l.char_index] ?? (l.char_index != null ? `#${l.char_index}` : null),
            ability: inner.abil ?? inner.ability ?? null,
            frame: l.frame ?? null,
            crit: inner.crit ?? null,
          }
        }
      }
      if (best) {
        maxHit = {
          char: best.char,
          title: best.ability,
          value: best.value,
          frame: best.frame,
          wasCrit: !!best.crit,      // 布尔：该击是否暴击（勿与「暴击伤害值」混淆）
        }
      }
    }
  } catch (_) {}

  // 时间轴数据：cumu_damage 是「逐 0.5s 累计伤害」，转成每段增量。
  // TargetBucket 只有 min/max/q1/q2/q3 五个数组（temp/gcsim-repo/pkg/model/result.pb.go:1265），
  // 没有 mean —— 取 q2（中位数）作为典型一次迭代的曲线，避免静默退化成 min。
  let timeline = null
  if (st?.cumu_damage?.targets) {
    const t1 = st.cumu_damage.targets['1'] || Object.values(st.cumu_damage.targets)[0]
    const bucket = t1?.overall || t1?.target || null
    const arr = bucket?.q2 || bucket?.min || null
    if (Array.isArray(arr) && arr.length > 1) {
      const bucketSec = (st.cumu_damage.bucket_size || 30) / 60
      const segs = []
      for (let i = 1; i < arr.length; i++) {
        const delta = Math.max(0, arr[i] - arr[i - 1])
        if (delta > 0) segs.push({ t: Number(((i - 1) * bucketSec).toFixed(1)), v: delta })
      }
      timeline = { bucketSec, segs, total: arr[arr.length - 1] }
    }
  }

  // 迭代分布（直方图）：dps.histogram + min/max
  let histogram = null
  if (st?.dps?.histogram && Array.isArray(st.dps.histogram) && st.dps.histogram.length > 0) {
    const h = st.dps.histogram
    const lo = st.dps.min || 0
    const hi = st.dps.max || 0
    const step = (hi - lo) / h.length
    histogram = {
      bins: h.map((count, i) => ({
        lo: lo + i * step,
        hi: lo + (i + 1) * step,
        count,
      })),
      min: lo, max: hi, mean: st.dps.mean, sd: st.dps.sd,
      iterations: st.iterations || 0,
    }
  }

  let engineVersion = null
  try { engineVersion = engineStatus({ prefer: simResult.backend || backend }).version || null } catch {}
  const quality = buildSimulationQuality({
    backend: simResult.backend, engineVersion,
    iterations: st.iterations ?? iterations, failedIterations: simFailed,
    searchStats: evaluate.stats, rotationMatch, searchDecision, warnings,
  })

  const out = {
    ok: true,
    mechanismAudit: auditMechanismEvents(primary.sampleLogs, buildMechanismContext(names, calcable)),
    engine: 'gcsim',
    backend: simResult.backend,
    melt, lunarBuffs, searchStats: evaluate.stats,
    rotationBody: scriptBody,
    total: totalMean,
    dps: dpsMean,
    durationSec,
    // 保留全队成员，输出为 0 的辅助也不能从卡片里消失。
    members,
    abilityRows,
    stellar,
    topSources,
    maxHit,
    timeline,
    histogram,
    rotationText,
    rotationProvenance,
    ...(rotationMatch ? { rotationMatch } : {}),
    quality,
    script,
    iterations: st.iterations,
    elapsedMs,
    failedIterations: simFailed, // 未计入统计的迭代数（aggregate 失败）
    warnings,                    // 降级/失败信息（动作映射缺失、聚合失败等）
    actionCounts: st.character_actions ?? st.action_counts ?? null,
    stats: st || null,
    // 分布（iterations > 1 时）
    // total_damage 是 DescriptiveStats，只有 min/max/mean/sd（result.pb.go:813-821），
    // 没有 q1/q2/q3（四分位只在 OverviewStats 里），不要输出恒 undefined 的键。
    distribution: td ? { min: td.min, max: td.max, mean: td.mean, sd: td.sd } : null,
    startEnergy, ignoreBurstEnergy, enemyResPct, swapDelay,
    extraEnergy: /^\s*energy\b/im.test(script),
  }

  // 全暴击口径
  if (crit) {
    const cst = crit.stats || {}
    const cDur = cst.duration.mean
    const cMembers = names.map((n, i) => {
      const v = cst.character_dps[i].mean * cDur
      return { name: n, gcsimName: charMap[n], total: v, share: 0 }
    })
    const cTotal = cMembers.reduce((s, m) => s + m.total, 0)
    for (const m of cMembers) m.share = cTotal > 0 ? m.total / cTotal : 0
    out.fullCrit = {
      total: cst.total_damage.mean,
      dps: cst.dps.mean,
      members: cMembers,
      distribution: cst.total_damage ? {
        min: cst.total_damage.min, max: cst.total_damage.max,
        mean: cst.total_damage.mean, sd: cst.total_damage.sd,
      } : null,
    }
  }

  return out
}

/** 懒加载帧数据 */
let _frames = null
/** 本地脚本库缓存：相关文件的大小、mtime 和 ctime 不变时复用解析结果 */
let _localScripts = null
async function loadFrames () {
  if (_frames) return _frames
  try {
    _frames = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'data/gcsim-frames.json'), 'utf8'))
  } catch (_) { _frames = {} }
  return _frames
}

export default { runGcsimAxis, segsToGcsimScript, actionToGcsim, buildCharSections }
