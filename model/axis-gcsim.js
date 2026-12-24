/**
 * gcsim 整轴计算（默认路径）
 *
 * 与 model/axis.js 的手工路径的区别：
 *   手工路径：逐动作填「伤害项 × 段数」，跳数/层数/快照全靠人工估 → 易错
 *   gcsim 路径：动作交给状态机，逐帧结算 → 跳数/快照/层数/反应全涌现
 *
 * 流程：
 *   ① 覆盖判定：4 人都在 WASM 支持列表 → 走 gcsim；否则返回 { unsupported }
 *   ② 面板翻译：model/config.js 的 charSection（final 模式）
 *   ③ 手法：用户显式 / 队伍预设 / 自动拼轴（model/rotations.js）
 *   ④ 跑模拟：model/gcsim-runner.js（支持 duration / iterations）
 *   ⑤ 解析：总伤 / DPS / 角色分布 / 最强一击 / 来源明细
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { charSection, toGcsimChar, injectMiao, weaponTypeOf } from './config.js'
import { runSim, runIterations, runDualCaliber, getGcsim, rewriteOptions } from './gcsim-runner.js'
import { runEngine, canRun } from './gcsim-engine.js'
import { buildAutoRotation, actionDuration, roleOf, isEffectiveDps } from './rotations.js'
import { extractRotationBody } from './rotation-optimize.js'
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
    injectMiao({ Weapon: m.Weapon, Character: m.Character, Player: m.Player })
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
export function segsToGcsimScript (segs, { warnings = null } = {}) {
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
    if (cur && acts.length) lines.push(`${cur} ${acts.join(', ')};`)
    cur = null
    acts = []
    lastAct = ''
  }
  for (const [charName, action] of segs) {
    const gName = toGcsimChar(charName)
    if (!gName) { warn(`角色「${charName}」没有 gcsim 映射，已跳过`); continue }
    const gAction = actionToGcsim(action)
    if (!gAction) { warn(`动作「${action}」没有 gcsim 映射，已跳过`); continue }
    if (cur !== gName) {
      flush()
      cur = gName
      // 首次与切人都要声明场上角色（gcsim 要求）
      lines.push(`active ${gName};`)
    }
    // 多动作别名（EE → "skill, skill"）在这里展开成多个动作
    const expanded = String(gAction).split(',').map(x => x.trim()).filter(Boolean)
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
 * energy 行默认保留：用户自定义的能量掉落是手法的一部分；只有调用方显式
 * 用 start_energy 覆盖时才丢弃（runGcsimAxis 会补一条标准掉落）。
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
export function actionToGcsim (action) {
  const a = String(action || '').trim()
  if (!a) return null
  // 重复写法（普攻×5 / 重击×5 / E×3 / 下落×3 / Q×2 / 跳×2）：先映射基动作再按次数展开。
  // 之前只展开 E/普攻，重击×N / 下落×N / Q×N 只得到单次动作（与 actionDuration 口径不一致）。
  const repeated = /^(.+?)\s*[×xX]\s*(\d+)$/.exec(a)
  if (repeated) {
    const base = repeated[1].trim()
    const count = Math.min(12, Math.max(1, Number(repeated[2])))
    const one = actionToGcsim(base)
    if (one) return Array(count).fill(one).join(', ')
  }
  if (/^(E|战技)$/i.test(a)) return 'skill'
  if (/^(Q|爆发)$/i.test(a)) return 'burst'
  if (/^(EE|战技×2|战技x2|E×2)$/i.test(a)) return 'skill, skill'
  if (/^(AA|普攻×2|普攻x2)$/i.test(a)) return 'attack, attack'
  // 透传方括号参数（如 charge[frames=181] / charge[beams=2]，桑多涅 KQM 官方手法）
  const param = /\[([^\]]+)\]/.exec(a)
  if (/长按/.test(a) && param) return `skill[${param[1]}]`
  if (/重击|charge/i.test(a)) return param ? `charge[${param[1]}]` : 'charge'
  if (/^(普攻|A\d*)$/i.test(a) || /attack/i.test(a)) return 'attack'
  // 魈等角色：gcsim 的 plunge 需先 jump 且动作名是 low_plunge/high_plunge（裸 plunge 未实现）
  if (/^低空下落$/.test(a)) return 'low_plunge'
  if (/^高空下落$/.test(a)) return 'high_plunge'
  if (/下落|plunge/i.test(a)) return 'low_plunge'
  if (/跳|jump/i.test(a)) return 'jump'
  if (/冲刺|dash/i.test(a)) return 'dash'
  if (/瞄准|aim|射击/i.test(a)) return 'aim'
  return null
}

/**
 * 读 miao 面板 + 翻译成 gcsim char 段。
 * @returns {{ lines: string[], unsupported: string[], charMap: Object }}
 */
export async function buildCharSections (calcable) {
  await ensureMiao()
  // 面板校准（model/calibrate.js）是可选的：它给出的 stats 行直接对齐 miao 面板，
  // 比 delta 反推更准。导出缺失（并行开发中）或校准失败时静默退回 delta，不阻断主路径。
  let calibratedStats = null
  try {
    const mod = await import('./calibrate.js')
    if (typeof mod.loadCalibratedStats === 'function') {
      calibratedStats = await mod.loadCalibratedStats(calcable)
    }
  } catch (_) { calibratedStats = null }
  const lines = []
  const unsupported = []
  const charMap = {}
  const warnings = []
  for (const m of calcable) {
    const gName = toGcsimChar(m.name)
    if (!gName) { unsupported.push(m.name); continue }
    // 覆盖判定必须按「当前实际后端」来：
    //   exe（v2.50.0）支持 sandrone/skirk 等新角色，
    //   而 data/gcsim-supported.json 是旧 WASM 的 113 角色清单，不含它们。
    // 这里用 gcsim-engine.canRun 统一判断（exe 优先、wasm 兜底），
    // 否则木偶队会被误判「WASM 未实装」而静默回退 miao。
    if (!await canRun(gName)) { unsupported.push(m.name); continue }
    // charSection 需要 { av, char, sets, name }；有校准结果时直接用它
    const sec = charSection(
      { char: m.char, av: m.av, sets: m.sets, name: m.name },
      { calibratedStats: calibratedStats?.[m.name] || null, warnings },
    )
    if (!sec.length) { unsupported.push(m.name); continue }
    lines.push(...sec, '')
    charMap[m.name] = gName
  }
  return { lines, unsupported, charMap, warnings }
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
export function wrapEnergyAwareLoop (scriptBody, durationSec, { danicaOffField = false } = {}) {
  const frames = Math.max(1, Math.round(Number(durationSec) * 60))
  const lines = []
  let firstActive = ''
  let danicaExpanded = false
  let danicaOffFieldTail = null
  for (const raw of String(scriptBody || '').split(/\r?\n/)) {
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
        else if (isSkill) cond = '.anastasya.edict != 0 && .anastasya.skill.ready'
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
  return {
    // 末尾 wait(1) 保证即使所有受保护动作都在冷却，循环也能推进 1 帧，避免空转。
    scriptBody: `${firstActive ? `active ${firstActive};\n` : ''}while f() < ${frames} {\n${lines.join('\n')}${danicaOffFieldTail ? `\n${danicaOffFieldTail.join('\n')}` : ''}\n  wait(1);\n}`,
    hasEnergyGuards: lines.some(line => line.includes('.burst.ready')),
  }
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

/**
 * 自动拼轴 + 排列搜索（「拉表式」自动排手法，零 AI 零 token）：
 * 主C 固定末位，其余角色全排列（4人队 = 6 种），每个候选序真实仿真多迭代，
 * 取期望 DPS 最高的出场序再正式产出脚本。多迭代可降低暴击随机性造成的误排序。
 * 排列失败（无主C/实跑全败）回退默认序。
 *
 * @param {string[]} names 成员中文名
 * @param {Object} frames gcsim 帧数据
 * @param {string[]} charLines 本队 char 声明段（probe 用）
 * @param {Object} o { warnings, enemyLv }
 * @returns {{ scriptBody, rotationText, totalSec } | null}
 */
async function buildAutoBest (names, frames, charLines, { warnings = [], enemyLv = 100, duration = null, danicaC2 = true } = {}) {
  const rots = await import('./rotations.js')
  const genericNames = names.filter(name => !rots.CHAR_ROTATIONS[name])
  if (genericNames.length) {
    warnings.push(`默认手法未收录：${genericNames.join('、')} 使用通用 E/Q 兜底；该队仍可模拟，但结果不是已核实的最优手法。`)
  }
  // 有其他主C时达妮卡是后台副C；没有其他主C时才按前台 Cleaner 循环。
  // 有兜底驾驶员（driver）时也按后台副C处理：队内无真主C但有站场位。
  const danicaOffField = names.some(n => n !== '达妮卡' && (rots.roleOf(n) === 'dps' || rots.isEffectiveDps(n, names)))
  if (danicaOffField && names.includes('达妮卡')) {
    warnings.push('达妮卡：队伍有其他主C，按后台副C并首位先手——E 放锚；C2 开局护持之志/心意满后在首位 Q，让女皇第一轮就吃全队加攻；不站场锚击/荡除之志')
  }
  let orders = rots.enumerateOrders(names)
  // 达妮卡开大才给全队加攻：后台副C必须首位先手，让女皇第一轮就吃到攻击加成。
  if (orders && danicaOffField && names.includes('达妮卡')) {
    const first = orders.filter(o => o[0] === '达妮卡')
    if (first.length) orders = first
  }
  // 无法枚举（无主C/多主C）→ 直接用默认启发式序
  if (!orders || orders.length <= 1) {
    const auto = rots.buildAutoRotation(names, frames, { order: orders?.[0] })
    if (!auto.segs.length) return null
    return {
      scriptBody: segsToGcsimScript(auto.segs.map(s => [s[0], s[1]]), { warnings }),
      rotationText: formatRotationText(auto, { danicaOffField, danicaC2 }),
      totalSec: auto.totalSec,
    }
  }
  // 每个候选序拼轴 → 完整脚本 → 多迭代实跑（失败者淘汰），Top 2 再高迭代复验。
  const ORDER_PROBE_ITERATIONS = 20
  const ORDER_CONFIRM_ITERATIONS = 100
  const longDur = Number(duration) > 0 ? Number(duration) : null
  const orderResults = []
  const evaluateOrder = async (order, iterationCount) => {
    const auto = rots.buildAutoRotation(names, frames, { order })
    if (!auto.segs.length) return null
    let body = segsToGcsimScript(auto.segs.map(s => [s[0], s[1]]), { warnings: [] })
    // 长轴不能只看单轮探针（短循环里角色能量/形态完全不同，实测会选错顺序）。
    // 只要请求轴长超过单轮1.5倍，候选序也用相同轴长+能量/形态条件包装来比 DPS。
    const isLong = longDur && longDur > auto.totalSec * 1.5
    if (isLong) body = wrapEnergyAwareLoop(body, longDur, { danicaOffField }).scriptBody
    const probeDur = isLong ? longDur : auto.totalSec
    const probe = [
      // 注意：当前 gcsim exe 不接受 options seed（会报 unrecognized option specified: seed），
      // 不能为了“可复现”加该参数，否则全部候选序实跑失败后退回默认序。
      `options iteration=${iterationCount} workers=1 swap_delay=12 duration=${probeDur};`, '',
      ...charLines,
      `target lvl=${enemyLv} resist=0.1 pos=0,2.4 radius=2;`, '',
      body,
    ].join('\n')
    try {
      const r = await runEngine(probe, { iterations: iterationCount })
      const rawDps = r?.stats?.dps?.mean ?? r?.stats?.dps ?? r?.raw?.statistics?.dps?.mean
      if (rawDps == null || rawDps === '' || !Number.isFinite(Number(rawDps)) || Number(rawDps) <= 0) return null
      return { dps: Number(rawDps), auto, body }
    } catch { return null }
  }
  let best = null
  const tried = []
  for (const order of orders) {
    const result = await evaluateOrder(order, ORDER_PROBE_ITERATIONS)
    tried.push(`${order.join('→')}: ${result ? Math.round(result.dps).toLocaleString() : '失败'}`)
    if (result) {
      const candidate = { order, ...result }
      orderResults.push(candidate)
    }
  }
  if (!orderResults.length) {
    // 全排列实跑失败（如面板/动作映射问题）→ 回退默认序的拼轴结果，让后续流程报真实错误
    const auto = rots.buildAutoRotation(names, frames)
    if (!auto.segs.length) return null
    warnings.push(`排列搜索全部实跑失败（试了 ${tried.length} 个候选序），回退默认序`)
    return {
      scriptBody: segsToGcsimScript(auto.segs.map(s => [s[0], s[1]]), { warnings }),
      rotationText: formatRotationText(auto, { danicaOffField, danicaC2 }),
      totalSec: auto.totalSec,
    }
  }
  // Top 2 复验，避免 20 次样本的偶然差异决定最终方案。
  // 从首轮结果保留 top-k 候选本体，只额外复验，不重复花初筛预算。
  const top = orderResults.sort((a, b) => b.dps - a.dps)
  let confirmedBest = null
  for (const candidate of top.slice(0, 2)) {
    const confirmed = await evaluateOrder(candidate.order, ORDER_CONFIRM_ITERATIONS)
    if (confirmed && (!confirmedBest || confirmed.dps > confirmedBest.dps)) confirmedBest = { order: candidate.order, ...confirmed }
  }
  // 只比较相同复验预算的结果；复验全失败才退回首轮 top-1。
  best = confirmedBest || top[0]
  warnings.push(`排列搜索：${orders.length} 序初筛 ${ORDER_PROBE_ITERATIONS} 次，Top ${Math.min(2, top.length)} 复验 ${ORDER_CONFIRM_ITERATIONS} 次；最优「${best.order.join('→')}」DPS ${Math.round(best.dps).toLocaleString()}`)
  warnings.push(...tried.map(t => `  ${t}`))
  return {
    scriptBody: segsToGcsimScript(best.auto.segs.map(s => [s[0], s[1]]), { warnings }),
    rotationText: formatRotationText(best.auto, { danicaOffField, danicaC2 }),
    totalSec: best.auto.totalSec,
  }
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
  calcable, rotation = null, enemyLv = 100, duration = null,
  iterations = 1, startEnergy = null, ignoreBurstEnergy = false,
  dualCaliber = false, onProgress = null,
}) {
  const { lines: charLines, unsupported, charMap, warnings: gearWarnings = [] } = await buildCharSections(calcable)
  if (unsupported.length) {
    return { ok: false, unsupported, reason: 'WASM 未实装这些角色' }
  }
  const names = calcable.map(m => m.name)
  // 有其他主C时达妮卡按后台副C处理；无其他主C则保留她自己的前台循环（队内有 driver 驾驶员同样按后台）。
  const danicaOffField = names.some(n => n !== '达妮卡' && (roleOf(n) === 'dps' || isEffectiveDps(n, names)))
  const danicaC2 = (calcable.find(m => m.name === '达妮卡')?.cons || 0) >= 2
  /** 降级/失败信息：动作映射缺失、迭代聚合失败等都要让上层看到，不能静默 */
  const warnings = []
  warnings.push(...gearWarnings)

  // ── 手法 ──
  let scriptBody = ''
  let rotationText = ''
  let autoDur = null
  let kqmApplied = false   // KQM 手法已套用（跳过后续自动拼轴）
  let skipWrap = false     // KQM 脚本自带 for 循环，不再包循环
  if (rotation?.rawScript) {
    // 用户直接粘 gcsim 脚本（可含 fn / for / while / pick_up_crystallize 等高级语法）。
    // 只抽走 options / target 这类全局行由本函数统一重写，其余原样保留，
    // 否则用户脚本里的 target 位置会和我们的冲突。
    // energy 行：start_energy 显式覆盖时丢弃（下面补标准掉落），否则保留用户设定。
    const cleaned = stripGlobalLines(rotation.rawScript, { keepEnergy: startEnergy == null })
    // 用户没写 active 时补一条（gcsim 要求先声明场上角色）
    const hasActive = /^\s*active\s+\w+/m.test(cleaned)
    const firstG = charMap[names[0]] || toGcsimChar(names[0])
    scriptBody = hasActive ? cleaned : `active ${firstG};\n\n${cleaned}`
    rotationText = rotation.summary || '自定义 gcsim 脚本'
    autoDur = rotation.durationSec ?? null
  } else if (rotation?.list?.length) {
    // 显式手法：角色:动作xN
    const segs = []
    for (const item of rotation.list) {
      for (const { action, n } of item.actions) {
        for (let i = 0; i < n; i++) segs.push([item.name, action])
      }
    }
    scriptBody = segsToGcsimScript(segs, { warnings })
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
    // ① KQM 优先：整队精确匹配的手法直接套用（社区调好的轴 + 实测数字背书）。
    //    静默尝试：网络不通/无匹配/实跑失败都回退到自动拼轴，不阻塞。
    if (!rotation && names.length >= 2) {
      try {
        const kqm = await import('./kqm-search.js')
        const hits = await kqm.searchKqmRotations(names.map(n => toGcsimChar(n)).filter(Boolean), { limit: 50 })
        // 逐条实跑校验（KQM 脚本可能依赖特定命座/武器，跑不通就试下一条，最多 3 条）
        for (const h of hits.slice(0, 3)) {
          const body = extractRotationBody(h.config)
          if (!body) continue
          // probe 必须带角色声明段（KQM body 被剥掉了 char/add 行，单独发会
          // 因角色未定义而解析失败）—— 用本队面板的 charLines 拼成完整脚本
          const probeScript = ['target lvl=100 resist=0.1 pos=0,2.4 radius=2;', ...charLines, rewriteOptions(body, { iterations: 1, workers: 1 })].join('\n')
          const probe = await runEngine(probeScript, { iterations: 1 })
          if (!probe.error) {
            scriptBody = body
            rotationText = `KQM 手法（${h.id.slice(0, 14)}）：${h.description.slice(0, 60)}`
            // KQM 脚本自带 for 循环轮数；轴长取 KQM 实测时长，保证跑满
            autoDur = h.duration > 0 ? h.duration : null
            skipWrap = true
            warnings.push(`已套用 KQM 手法 ${h.id.slice(0, 20)}（KQM 基准 ${Math.round(h.total).toLocaleString()} / ${Math.round(h.dps).toLocaleString()} DPS）`)
            kqmApplied = true
            break
          }
          warnings.push(`KQM ${h.id.slice(0, 14)} 实跑失败，试下一条`)
        }
      } catch (err) {
        warnings.push(`KQM 检索不可用（${err.message.slice(0, 60)}），回退自动拼轴`)
      }
    }
    // ② 自动排轴：按角色默认手法 + 排列搜索挑最优出场序（KQM 已套用时跳过）
    if (!kqmApplied) {
      const frames = await loadFrames()
    const auto = await buildAutoBest(names, frames, charLines, { warnings, enemyLv, duration, danicaC2 })
      if (!auto) return { ok: false, reason: '无法拼出手法' }
      scriptBody = auto.scriptBody
      rotationText = auto.rotationText
      autoDur = auto.totalSec
    }
  }

  // ── 完整脚本 ──
  // target 必须带 pos + radius：玛薇卡的「燔天之火」重击是冲刺冲撞，
  // 只打自己周围一小圈；不指定目标位置时它落在默认点之外，会直接报
  // "no valid targets within flamestrider area" 让整条 gcsim 路径失败。
  // 这里统一放在角色前方 2.4 格（gcsim 官方模板的站位），单体木桩半径 2。
  //
  // energy 行只在「显式要求开局低能量」时才加：默认（startEnergy=null）走
  // gcsim 的满能量开局，否则 20s 轴内香菱/行秋这类 80 能量的角色根本放不出 Q，
  // 整队直接少一半伤害（实测 12 万 vs 322 万）。
  //
  // ⚠️ 产球密度不能太低：实测木偶队 120s / 0 能量开局，
  //   interval=480,720（8-12 秒 1 球）→ 桑多涅与阿罗夏 DPS 直接为 0（大招放不出）
  //   interval=180,240（3-4 秒 1 球）  → 228 万
  //   interval=120,180（2-3 秒 1 球）  → 526 万（接近实战：4 人轮流产球）
  // 实战 4 人队各角色 E 轮流产球，平均 2~3 秒 1 颗，取 120,180。
  const energyLine = startEnergy != null ? 'energy every interval=120,180 amount=1;' : ''
  // ── 长轴：用 while f() < 轴长帧 循环，直到整段时间结束 ──
  // 旧实现按单轮×1.15 取整，120s 只排 4 轮（约96.9s），后面 23s 空转；
  // 现在按真实帧计时持续续轮，第 5 轮会继续排到 120s 截止。
  // 每个 burst 都用 `.char.burst.ready` 做条件：能量/冷却不足时只跳过这次 Q，
  // 继续该角色的 E/普攻，并在下一轮由队友 E 产球后再次尝试 Q。
  // 低贡献角色的 Q 在未就绪时自然跳过，不阻塞主要输出。
  //
  // ⚠️ 三种情况**不能**自动包循环：
  //   ① 用户 rawScript（自己可能已有循环）
  //   ② 预设 scriptFile（脚本自带 for + fn 定义，外层再包会把 fn 定义
  //      也一起套进循环体，且轮数翻倍 —— 实测火神队 934 万被拉成 1423 万）
  //   ③ 脚本体内已经出现 `for let i` / `while`
  const bodyHasLoop = /^\s*(for|while)\b/m.test(scriptBody)
  skipWrap = skipWrap || !!rotation?.rawScript || bodyHasLoop
  const useDur = duration ?? autoDur
  if (useDur && useDur > 0 && scriptBody && !skipWrap) {
    const oneLoop = autoDur || null
    if (oneLoop && oneLoop > 0 && useDur > oneLoop * 1.5) {
      const wrapped = wrapEnergyAwareLoop(scriptBody, useDur, { danicaOffField })
      scriptBody = wrapped.scriptBody
      warnings.push(`长轴 ${useDur}s（单轮约 ${oneLoop}s）：while 循环续排到时间结束；Q 能量不足时自动跳过并在后续轮次重试`)
    }
  }

  const script = [
    'options iteration=1 workers=1 swap_delay=12;', '',
    ...charLines,
    `target lvl=${enemyLv} resist=0.1 pos=0,2.4 radius=2;`,
    energyLine, '',
    scriptBody,
  ].filter(s => s !== null && s !== undefined).join('\n')
  const opts = { duration: useDur, startEnergy, ignoreBurstEnergy, onProgress }

  // ── 跑模拟 ──
  let primary = null    // 主口径（iterations>1 时为聚合统计）
  let crit = null       // 全暴击口径（dualCaliber 时）
  let elapsedMs = 0
  let simFailed = 0

  if (iterations > 1) {
    if (dualCaliber) {
      const dual = await runDualCaliber({ script, iterations, ...opts })
      if (dual.error) return { ok: false, reason: dual.error, script, warnings }
      primary = { stats: dual.expect.stats, result: dual.expect.result }
      crit = { stats: dual.fullCrit.stats, result: dual.fullCrit.result }
      elapsedMs = dual.elapsedMs
      simFailed = (dual.expect.failedIterations || 0) + (dual.fullCrit.failedIterations || 0)
      if (dual.warnings?.length) warnings.push(...dual.warnings)
    } else {
      const r = await runIterations({ script, iterations, ...opts })
      if (r.error) return { ok: false, reason: r.error, script, warnings }
      primary = { stats: r.stats, result: r.result }
      elapsedMs = r.elapsedMs
      simFailed = r.failedIterations || 0
      if (r.warnings?.length) warnings.push(...r.warnings)
    }
  } else {
    const r = await runSim({ script, ...opts })
    if (r.error) return { ok: false, reason: r.error, script, warnings }
    primary = { single: r }
  }

  // ── 归一化输出 ──
  const st = primary.stats || null
  const single = primary.single || null
  const td = st?.total_damage || null
  const dpsS = st?.dps || null

  const totalMean = td?.mean ?? single?.totalDamage ?? 0
  const dpsMean = dpsS?.mean ?? single?.dps ?? 0
  const durationSec = st?.duration?.mean ?? single?.durationSec ?? useDur ?? 0

  // 角色分布（聚合给 character_dps；单次给 byCharacter）
  const members = names.map((n, i) => {
    let v = 0
    if (st?.character_dps) v = (st.character_dps[i]?.mean ?? 0) * durationSec
    else if (single?.byCharacter) v = single.byCharacter[i] || 0
    return { name: n, gcsimName: charMap[n], total: v, share: 0 }
  })
  const mTotal = members.reduce((s, m) => s + m.total, 0)
  for (const m of members) m.share = mTotal > 0 ? m.total / mTotal : 0

  // 招式来源（聚合给 source_dps；单次给 byAbility）
  let topSources = []
  if (st?.source_dps) {
    const agg = {}
    for (const ch of st.source_dps) {
      for (const [k, v] of Object.entries(ch.sources || {})) {
        agg[k] = (agg[k] || 0) + ((typeof v === 'object' ? v.mean : v) || 0) * durationSec
      }
    }
    topSources = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 10)
  } else if (single?.byAbility) {
    topSources = Object.entries(single.byAbility).sort((a, b) => b[1] - a[1]).slice(0, 10)
  }

  // 每角色招式明细（期望口径）：
  //   source_dps × 轴长 = 该招式的期望总伤；source_damage_instances = 该招式命中次数
  //   两者相除即「每次命中多少伤害」，这是卡片上逐动作明细里的单次值
  const abilityRows = []
  if (st?.source_dps) {
    names.forEach((n, i) => {
      const src = st.source_dps[i]?.sources || {}
      const ins = st.source_damage_instances?.[i]?.sources || {}
      const rows = []
      for (const [k, v] of Object.entries(src)) {
        const dps = typeof v === 'object' ? (v.mean ?? 0) : (v || 0)
        const tot = dps * durationSec
        const cntRaw = ins[k]
        const cnt = typeof cntRaw === 'object' ? (cntRaw.mean ?? 0) : (cntRaw || 0)
        if (!(tot > 0)) continue
        rows.push({
          abil: k,
          title: abilityZh(k),
          total: tot,
          count: cnt,
          perHit: cnt > 0 ? tot / cnt : tot,
          share: totalMean > 0 ? tot / totalMean : 0,
        })
      }
      rows.sort((a, b) => b.total - a.total)
      if (rows.length) abilityRows.push({ name: n, rows })
    })
  }

  // 单次取样（只跑一次 sample）：同时用于 极星辉域层数 与 最强一击。
  // 之前这里调了 sample() + damageLogs() + maxHitOf() 共 3 次取样（后两个内部各调一次 sample），
  // 逐击伤害 UI 已删 → 只留 stellar / maxHit 需要的日志，合并成一次取样。
  let stellar = null
  let maxHit = null
  try {
    const sim = await getGcsim()
    if (sim?.sample) {
      const sampleScript = rewriteOptions(script, { iterations: 1, workers: 1, duration: useDur })
      const raw = sim.sample(sampleScript, 1)
      if (!raw?.error && raw.logs) {
        // 极星辉域层数：gcsim 把层数记在 Flags.Custom，不进日志，
        // 这里按源码规则（4s 结算 / 0.1s ICD / 上限12）从冰雷附着时间重放
        const st = simulatePolestarStacks(raw.logs)
        if (st.samples > 0) {
          stellar = {
            max: st.max,
            avg: Number(st.avg.toFixed(2)),
            samples: st.samples,
            mult: stacksToMult(st.max),
            multAvg: stacksToMult(st.avg),
          }
        }
        // 最强一击：从同一次取样日志里找最大单击伤害
        let best = null
        for (const l of raw.logs) {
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

  const out = {
    ok: true,
    engine: 'gcsim',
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
    script,
    iterations,
    elapsedMs,
    failedIterations: simFailed, // 未计入统计的迭代数（aggregate 失败）
    warnings,                    // 降级/失败信息（动作映射缺失、聚合失败等）
    actionCounts: single?.actionCounts || null,
    stats: st || null,
    // 分布（iterations > 1 时）
    // total_damage 是 DescriptiveStats，只有 min/max/mean/sd（result.pb.go:813-821），
    // 没有 q1/q2/q3（四分位只在 OverviewStats 里），不要输出恒 undefined 的键。
    distribution: td ? { min: td.min, max: td.max, mean: td.mean, sd: td.sd } : null,
    startEnergy,
    ignoreBurstEnergy,
  }

  // 全暴击口径
  if (crit) {
    const cst = crit.stats || {}
    const cDur = cst.duration?.mean ?? durationSec
    const cMembers = names.map((n, i) => {
      const v = (cst.character_dps?.[i]?.mean ?? 0) * cDur
      return { name: n, gcsimName: charMap[n], total: v, share: 0 }
    })
    const cTotal = cMembers.reduce((s, m) => s + m.total, 0)
    for (const m of cMembers) m.share = cTotal > 0 ? m.total / cTotal : 0
    out.fullCrit = {
      total: cst.total_damage?.mean ?? 0,
      dps: cst.dps?.mean ?? 0,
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
async function loadFrames () {
  if (_frames) return _frames
  try {
    _frames = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'data/gcsim-frames.json'), 'utf8'))
  } catch (_) { _frames = {} }
  return _frames
}

export default { runGcsimAxis, segsToGcsimScript, actionToGcsim, buildCharSections }
