/** team-damage：喵喵提供面板和元数据；队伍整轴仅使用本机 gcsim。 */
import lodash from 'lodash'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

/** 插件根目录：用本文件位置定位，不依赖宿主启动目录（cwd） */
const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url))

/** 元素附着/反应引擎（自实现，数据来自 lunaris + biligame + gcsim 常量） */
import {
  analyzeRotation, calcParticles, estimateRecharge,
  loadMoveData,
} from './model/rotation.js'
import { ELEM_ZH as EL_ZH, REACTION_ZH } from './model/element.js'
import { parseRotationSpec } from './model/axis.js'
import { abilityZh } from './model/ability-zh.js'
import { getChar } from './model/calc72.js'
import { DEFAULT_CONFIG } from './model/defaults.js'
import { readConfig as loadConfig, onConfigSaved } from './model/plugin-config.js'
import { configureEngine, engineIssue } from './model/gcsim-engine.js'
import { formatActionCounts, formatMeanCount, formatRotationDisplay } from './model/rotation-display.js'
import { CHAR_MAP, injectMiao } from './model/config.js'
import { configureRate } from './model/rate.js'
import { readAxisArgs, readTimelineArgs, parseTalentLevels } from './model/command-options.js'

/** gcsim 帧数据（动作时长），懒加载 */
let _frames = null
function loadFrames () {
  if (_frames) return _frames
  try {
    _frames = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'data/gcsim-frames.json'), 'utf8'))
  } catch (_) { _frames = {} }
  return _frames
}

// 云崽可在未安装面板插件时加载帮助与其他独立指令。
const MIAO_DIR = path.join(PLUGIN_ROOT, '..', 'miao-plugin')
const modelFile = path.join(MIAO_DIR, 'models', 'index.js')
const hasMiao = fs.existsSync(modelFile)
const { Character, Player, Weapon, User, ArtifactSet, Avatar } = hasMiao
  ? await import(pathToFileURL(modelFile).href) : {}
// 校准可作为启动后首条指令，不能依赖整轴入口先加载面板模型。
if (hasMiao) injectMiao({ Character, Player, Weapon, ArtifactSet })
let recommending = false

const CONFIG = loadConfig({ sync: true })
configureEngine(CONFIG.gcsim)
// 评价模块的运行配置与本插件同一份 config.json（rate 段），加载即注入
configureRate({ ...CONFIG.rate, enabled: CONFIG.rate?.enabled !== false })

function axisEnvironment () {
  const { enemyResPct, swapDelay, extraEnergy } = CONFIG.axis
  return { enemyResPct, swapDelay, extraEnergy }
}

/**
 * 热重载配置（Guoba 面板保存后调用）。
 * 只替换 CONFIG 对象内容、保持引用不变；priority/rule 在插件构造时已固化，
 * 改 priority 仍需重载 Yunzai 才生效。
 */
// 必须是箭头函数：普通函数带 .prototype，会被 Yunzai/TRSS 加载器当成插件类去 new，
// 而此处 new 出来的对象是 CONFIG（无 task 字段），导致 collectTask 读 undefined.cron 抛错。
// 箭头函数无 .prototype，加载器会跳过；Guoba 面板通过 mod.reloadConfig?.() 调用不受影响。
export const reloadConfig = () => {
  const fresh = loadConfig({ sync: true, strict: true })
  for (const k of Object.keys(CONFIG)) {
    if (!(k in fresh)) delete CONFIG[k]
  }
  Object.assign(CONFIG, fresh)
  configureRate(CONFIG.rate || {})
  configureEngine(CONFIG.gcsim)
  return CONFIG
}
onConfigSaved(reloadConfig)

/** AI 面板评价的运行配置（默认值见 model/defaults.js 的 rate 段） */
function rateCfg () {
  return { ...DEFAULT_CONFIG.rate, ...(CONFIG.rate || {}) }
}

/** 显示开关（逐项兜底，避免旧配置文件缺字段时模板拿到 undefined） */
function displayCfg () {
  return { ...DEFAULT_CONFIG.display, ...(CONFIG.display || {}) }
}

/* ============================ 基础工具 ============================ */

const ELEM_ZH = { pyro: '火', hydro: '水', cryo: '冰', electro: '雷', anemo: '风', geo: '岩', dendro: '草' }
const ELEM_CLS = { 火: 'pyro', 水: 'hydro', 冰: 'cryo', 雷: 'electro', 风: 'anemo', 岩: 'geo', 草: 'dendro' }
/** 元素色（用于占比条 / 角色卡顶部色条） */
const ELEM_COLOR = {
  火: '#ff7a4d', 水: '#ffb36b', 冰: '#ffcf9a', 雷: '#ff9a8a',
  风: '#ffc37a', 岩: '#f2c96b', 草: '#ffd479',
}

/**
 * gcsim 招式名的中文显示统一走 model/ability-zh.js（与 gcsim 路径共用一份表）。
 */
const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 满: 6 }

const fmtInt = n => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '-')
const fmtShort = n => {
  if (!Number.isFinite(n)) return '-'
  if (n >= 1e8) return (n / 1e8).toFixed(2) + '亿'
  if (n >= 1e4) return (n / 1e4).toFixed(1) + '万'
  return fmtInt(n)
}
const clamp = (n, a, b) => Math.min(Math.max(n, a), b)

/* ============================ 队伍装载 ============================ */

const ARTIFACT_SLOTS = {
  生之花: 1, 花: 1, 死之羽: 2, 羽毛: 2, 毛: 2, 羽: 2,
  时之沙: 3, 沙漏: 3, 沙: 3, 表: 3, 空之杯: 4, 杯子: 4, 杯: 4,
  理之冠: 5, 礼冠: 5, 帽子: 5, 头: 5, 冠: 5, 帽: 5,
}
const SLOT_SUFFIX = new RegExp('^(.+?)(' + Object.keys(ARTIFACT_SLOTS).join('|') + ')$')
const SLOT_NAMES = ['', '花', '羽', '沙', '杯', '头']

/** 解析一个成员及其「换」后缀。 */
function parseMemberMods (token) {
  const parts = String(token || '').split('换').map(s => s.trim()).filter(Boolean)
  const name = parts.shift()
  if (!name) return null
  const char = Character.get(name, 'gs')
  if (!char) return null
  const mods = { pieces: {} }
  const unknown = []
  for (const p of parts) {
    let m
    if (/^(?:[0-6零一二三四五六]|满)命$/.test(p)) {
      mods.cons = p[0] === '满' ? 6 : (CN_NUM[p[0]] ?? (p[0] === '零' ? 0 : Number(p[0])))
      continue
    }
    if ((m = /^(?:精炼|叠影|精)([1-5一二三四五])$/.exec(p)) || (m = /^([1-5一二三四五])(?:精炼|叠影|精)$/.exec(p))) {
      mods.affix = CN_NUM[m[1]] || parseInt(m[1]); continue
    }
    if (p.startsWith('天赋')) {
      const talent = parseTalentLevels(p.slice(2))
      if (talent) mods.talent = talent
      else unknown.push(p + '（填三个 1～10 的基础等级，如天赋101010）')
      continue
    }
    const slot = SLOT_SUFFIX.exec(p)
    if (slot) {
      const donor = Character.get(slot[1] === '烟菲' ? '烟绯' : slot[1], 'gs')
      if (donor) {
        mods.pieces[ARTIFACT_SLOTS[slot[2]]] = { id: donor.id, name: donor.name }
        continue
      }
    }
    // 圣遗物套装：换魔女4 / 换千岩牢固4 / 换4魔女 / 换翠绿
    const setM = /^(?:([2-5一二三四五])([\u4e00-\u9fa5]+)|([\u4e00-\u9fa5]+?)([2-5一二三四五])?)$/.exec(p)
    if (setM) {
      const prefix = setM[2] || null
      const prefixNum = setM[1] ? (CN_NUM[setM[1]] || parseInt(setM[1])) : null
      const namePart = setM[3] || null
      const suffixNum = setM[4] ? (CN_NUM[setM[4]] || parseInt(setM[4])) : null
      const setName = prefix || namePart
      const cnt = prefixNum || suffixNum || 4
      const as = setName ? ArtifactSet.get(setName, 'gs') : null
      if (as) { mods.set = { name: as.name, count: clamp(cnt, 2, 5) }; continue }
    }
    const w = Weapon.get(p, 'gs')
    if (w) {
      // 角色有两个字段：weaponTypeName(中文「长柄武器」) / weaponType(英文 'polearm')，
      // 武器的 type 是英文。用中文名或英文名任一匹配即可，别拿中式名去比英文 type
      const cType = char.weaponType || char.weaponTypeName
      const wType = w.type || w.weaponTypeName
      if (cType && wType && cType !== wType) {
        unknown.push(`${p}（${w.weaponTypeName || w.type}，与${char.name}的${char.weaponTypeName || char.weaponType}不符）`)
      } else {
        mods.weapon = w.name
      }
      continue
    }
    unknown.push(p)
  }
  return { name: char.name, char, mods, unknown }
}

/** 把指令正文切成成员 specs（顺带返回无法识别的 token） */
function parseTeamInput (body) {
  const raw = String(body || '')
    .split(/[\s,，、。|;；]+/)
    .map(s => s.trim())
    .filter(Boolean)
  // 「胡桃 换六命」空格分开时，把紧跟的「换X」并回前一个成员（同 xhh-TL 的 N次 合并思路）
  const tokens = []
  for (const t of raw) {
    if (/^换/.test(t) && tokens.length) {
      tokens[tokens.length - 1] += t
      continue
    }
    tokens.push(t)
  }
  const specs = []
  const unknown = []
  for (const tk of tokens) {
    const spec = parseMemberMods(tk)
    if (!spec) { unknown.push(tk); continue }
    if (spec.unknown.length) unknown.push(...spec.unknown.map(u => `${spec.name}换${u}`))
    specs.push(spec)
  }
  return { specs, unknown }
}

/**
 * 构造带换装的内存角色（复刻 miao ProfileChange 的做法，全程内存、不写文件）。
 * 未指定换武器时保留原武器的等级/突破，避免「只换命座」被顺手升级成 90 级。
 */
async function buildVariantAvatar (baseAv, mods = {}, player) {
  const tp = new Avatar({
    uid: baseAv.uid, id: baseAv.id, level: baseAv.level,
    cons: mods.cons === undefined ? baseAv.cons : mods.cons,
    fetter: baseAv.fetter, elem: baseAv.elem, promote: baseAv.promote,
    dataSource: 'change', _source: 'change',
  }, 'gs')
  const wb = baseAv.weapon || {}
  const w = Weapon.get(mods.weapon || wb.name, 'gs')
  if (!w) return false
  const isNew = !!mods.weapon
  tp.setWeapon({
    name: w.name,
    level: isNew ? 90 : (wb.level || 90),
    promote: isNew ? 6 : (wb.promote ?? 6),
    affix: mods.affix !== undefined ? mods.affix : (wb.affix || 1),
  })
  tp.setTalent(mods.talent || baseAv.originalTalent, 'original')
  const artisJson = lodash.cloneDeep(baseAv.artis?.toJSON?.() || baseAv.getData('artis') || {})
  const borrowed = mods.pieces || {}
  for (const [idx, donor] of Object.entries(borrowed)) {
    const source = donor.id === baseAv.id ? baseAv : player?.getProfile(donor.id)
    const piece = source?.artis?.toJSON?.()?.[idx]
    if (!piece?.name || !piece.mainId || !Array.isArray(piece.attrIds)) {
      throw new Error(donor.name + '缺少可借用的' + SLOT_NAMES[idx] + '（请先更新该角色的面板）')
    }
    artisJson[idx] = lodash.cloneDeep(piece)
  }
  // 借来的单件保留原套装和词条；指定套装时优先在其余位置凑足件数。
  if (mods.set) {
    const as = ArtifactSet.get(mods.set.name, 'gs')
    const sameSet = piece => !!piece?.name && (piece.set || ArtifactSet.getByArti(piece.name)?.name) === as.name
    let left = mods.set.count - Object.values(artisJson).filter(sameSet).length
    for (let idx = 1; idx <= 5 && left > 0; idx++) {
      const piece = artisJson[idx]
      if (!piece?.name || borrowed[idx] || sameSet(piece)) continue
      const target = as.getArti(idx)
      if (!target) continue
      piece.name = target.name
      piece.set = as.name
      left--
    }
    if (left > 0) throw new Error('无法在保留借用部位的同时凑足 ' + as.name + ' ' + mods.set.count + ' 件')
  }
  tp.setArtis(artisJson)
  tp.calcAttr()
  return tp
}

class TeamInputError extends Error {}

async function loadTeamMembers (uid, specs) {
  const player = Player.create(String(uid))
  const members = []
  const missing = []
  const unknown = []
  const seen = new Set()
  for (const spec of specs) {
    const char = spec.char || Character.get(spec.name, 'gs')
    if (!char) { unknown.push(spec.name); continue }
    if (seen.has(char.id)) continue
    if (members.length >= CONFIG.maxMembers) { unknown.push(spec.name + '（超出队伍人数限制）'); continue }
    const base = player.getProfile(char.id)
    if (!base || !base.hasData) { missing.push(char.name); continue }
    seen.add(char.id)
    let av = base
    const modText = []
    const mods = spec.mods || {}
    if (spec.unknown?.length) throw new TeamInputError(char.name + '的换装参数无法识别：' + spec.unknown.join('、'))
    const pieces = Object.entries(mods.pieces || {})
    if (mods.cons !== undefined || mods.affix !== undefined || mods.weapon || mods.set || mods.talent || pieces.length) {
      try {
        const variant = await buildVariantAvatar(base, mods, player)
        if (!variant?.isProfile) throw new Error('换装后未生成有效面板')
        av = variant
        if (mods.cons !== undefined) modText.push('C' + mods.cons)
        if (mods.set) modText.push(mods.set.name + mods.set.count)
        if (mods.weapon) modText.push(mods.weapon + '精' + (variant.weapon?.affix || 1))
        else if (mods.affix !== undefined) modText.push('精' + mods.affix)
        if (mods.talent) modText.push('天赋 ' + Object.values(mods.talent).join('/'))
        for (const [idx, donor] of pieces) modText.push(donor.name + SLOT_NAMES[idx])
      } catch (err) {
        throw new TeamInputError(char.name + '换装失败：' + err.message, { cause: err })
      }
    }
    members.push({ char, av, base, modText })
  }
  return { player, members, missing, unknown }
}

/** 仅装载 gcsim 和结果图需要的真实面板，不读取角色伤害规则。 */
async function buildCtx (uid, loaded) {
  const members = []
  for (const m of loaded) {
    const av = m.av
    const char = m.char
    const sets = av.artis?.sets || {}
    members.push({
      uid: String(uid),
      id: char.id,
      name: char.name,
      char,
      av,
      base: m.base,
      modText: m.modText,
      elem: char.elem,
      elemZh: ELEM_ZH[char.elem] || char.elem,
      cons: av.cons * 1,
      level: av.level * 1,
      attr: av.attr || {},
      weapon: { name: av.weapon?.name || '', affix: (av.weapon?.affix || 1) * 1 },
      talent: av.talent || {},
      sets: sets && typeof sets === 'object' ? sets : {},
    })
  }
  return { uid: String(uid), members }
}

/* ============================ 整轴计算 ============================ */

async function runAxisAuto ({ uid, specs, enemyLv = CONFIG.defaultEnemyLv, rotation = null, opts = {}, team = null }) {
  const loadedTeam = team || await loadTeamMembers(uid, specs)
  const { members: loaded, missing = [], unknown = [] } = loadedTeam
  if (missing.length || unknown.length || !loaded?.length) {
    throw new Error('队伍面板不完整：' + [...missing, ...unknown].join('、'))
  }
  const { runGcsimAxis } = await import('./model/axis-gcsim.js')
  const ctx = await buildCtx(uid, loaded)
  const g = await runGcsimAxis({
    ...axisEnvironment(), calcable: ctx.members, rotation, enemyLv,
    duration: opts.duration ?? null,   // 0 = 单轮
    iterations: opts.iterations ?? 1,
    startEnergy: opts.startEnergy ?? null,
    ignoreBurstEnergy: opts.ignoreBurstEnergy ?? false,
    dualCaliber: opts.dualCaliber ?? false,
    useKqm: opts.useKqm ?? CONFIG.axis?.useKqm ?? false,
  })
  if (!g.ok) throw new Error(g.reason || 'gcsim 未返回有效结果')
  if (!Number.isFinite(g.dps) || !Number.isFinite(g.total) || !g.durationSec ||
      g.members?.length !== loaded.length || !ctx.members.every(src => g.members.some(m => m.name === src.name))) {
    throw new Error('gcsim 统计数据或角色列表不完整')
  }
  // 合并 miao 成员信息（gcsim 只给名字与伤害，显示需要命座/武器/面板）
  const byName = new Map(ctx.members.map(m => [m.name, m]))
  const critTotal = g.fullCrit?.total ?? 0
  const members = g.members.map(m => {
    const src = byName.get(m.name)
    const totalCrit = critTotal > 0
      ? (g.fullCrit.members?.find(x => x.name === m.name)?.total ?? 0)
      : 0
    return {
      ...m,
      char: src?.char,
      elemZh: src?.elemZh,
      cons: src?.cons,
      level: src?.level,
      weapon: src?.weapon,
      // lolomi 风格卡片需要的面板数据（attr/talent/sets/splash）
      attr: src?.attr,
      talent: src?.talent,
      sets: src?.sets,
      modText: src?.modText,
      totalCrit,
      shareCrit: g.fullCrit?.members?.length
        ? (g.fullCrit.members.find(x => x.name === m.name)?.share ?? 0)
        : 0,
    }
  })
  return {
    ...g,
    members,
    uid: String(uid), enemyLv, missing, unknown,
    totalCrit: critTotal,
    dpsCrit: g.fullCrit?.dps ?? null,
    notes: [
      g.iterations > 1 ? `已跑 ${g.iterations} 次迭代取分布` : '单次模拟',
      opts.startEnergy != null ? `开局能量 ${opts.startEnergy}` : '开局能量：gcsim 默认（满）',
      opts.ignoreBurstEnergy ? '已忽略爆发能量限制' : '',
      opts.dualCaliber ? '同时输出期望与全暴击两口径' : '',
      ...(g.lunarBuffs || []).map(row => row.note),
      g.distribution ? `期望分布：${fmtInt(g.distribution.min)} ~ ${fmtInt(g.distribution.max)}（sd ${fmtInt(g.distribution.sd)}）` : '',
      g.failedIterations ? `有 ${g.failedIterations} 次迭代模拟失败（已排除出统计）` : '',
      g.warnings?.length ? `排轴与模拟提示：${g.warnings.slice(0, 4).join('；')}${g.warnings.length > 4 ? ` 等 ${g.warnings.length} 条` : ''}` : '',
    ].filter(Boolean),
  }
}

/* ============================ 整轴卡片 ============================ */

/** 模板资源路径只允许相对路径字符，避免外部数据里的引号/括号破坏内联样式 */
function safeAsset (rel) {
  const s = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '')
  // 角色目录名含中文（桑多涅/八重神子…），白名单必须放行 CJK 字符
  return /^[\w\-.\/\u4e00-\u9fa5]+$/.test(s) ? s : ''
}
function memberFace (char) {
  const imgs = char?.imgs || {}
  return safeAsset(imgs.qFace || imgs.face || '')
}
function weaponIcon (name) {
  const w = name ? Weapon.get(name, 'gs') : null
  return safeAsset(w?.img || '')
}

/**
 * lolomi 风格面板五维：生命/攻击/防御/精通/暴击/暴伤/充能/伤害加成。
 * miao attr 数值口径：hp/atk/def 总值，mastery/cpct/cdmg/recharge/dmg 已是面板口径。
 * 突破属性从 char.detail.growAttr 取（如桑多涅 {key:'cpct', value:19.2}）。
 * attr 可能缺（gcsim 合并未带 src 时），逐项容错返回 null。
 */
function buildPanelStats (m) {
  const a = m?.attr || {}
  const n = v => (Number.isFinite(Number(v)) ? Number(v) : null)
  const comma = v => { const x = n(v); return x == null ? null : Math.round(x).toLocaleString('en-US') }
  const grow = m?.char?.detail?.growAttr || {}
  return {
    hp: comma(a.hp),
    hpBase: comma(a.hpBase),
    atk: comma(a.atk),
    atkBase: comma(a.atkBase),
    def: comma(a.def),
    defBase: comma(a.defBase),
    em: comma(a.mastery),
    cr: n(a.cpct),
    crBase: 5,
    cd: n(a.cdmg),
    cdBase: 50,
    er: n(a.recharge),
    dmg: n(a.dmg),
    heal: n(a.heal),
    // 突破属性（lolomi 版式里绿色 +xx.x% 那行）
    growKey: grow.key || '',
    growValue: n(grow.value),
  }
}

function buildAxisView (result) {
  const fmtSec = s => (Number.isFinite(s) ? s.toFixed(2).replace(/\.?0+$/, '') : '-')
  // gcsim 的 failed_actions 已按 60 帧/秒换算为秒；取期望口径，各角色相加即可。
  const waits = []
  const counters = result.stats?.failed_actions
  if (Array.isArray(counters)) {
    for (const [key, label] of Object.entries({ swap_cd: '换人冷却', skill_cd: '战技冷却', burst_cd: '爆发冷却',
      insufficient_energy: '能量不足', insufficient_stamina: '体力不足', dash_cd: '冲刺冷却' })) {
      const sec = counters.reduce((sum, row) => sum + (Number(row?.[key]?.mean) || 0), 0)
      if (sec >= 0.01) waits.push(label + ' ' + fmtSec(sec) + ' 秒')
    }
  }
  // 显示开关（锅巴可改）。模板里每个区块都套一个 show.xxx，关掉即不渲染
  const d = displayCfg()
  return {
    show: {
      header: d.showHeader,
      overview: d.showOverview,
      maxHit: d.showMaxHit && !!result.maxHit,
      critCaliber: d.showCritCaliber && !!result.totalCrit,
      distribution: d.showDistribution && !!result.distribution,
      rotation: d.showRotation && !!result.rotationText,
      shareStack: d.showShareStack,
      members: d.showMembers,
      abilityRows: d.showAbilityRows,
      timeline: d.showTimeline,
      histogram: d.showHistogram,
      sources: d.showSources,
      stellarStacks: d.showStellarStacks,
    },
    uid: result.uid,
    enemyText: `Lv${result.enemyLv}` + (result.enemyResPct != null ? ` · 抗性${result.enemyResPct}%` : ''),
    engineLabel: 'gcsim 真状态机' + (result.backend ? '（' + result.backend + '）' : ''),
    iterations: result.stats?.iterations ?? result.iterations ?? 1,
    rotationText: formatRotationDisplay(result.rotationText),
    durationText: result.durationSec ? `${fmtSec(result.durationSec)}秒${result.durationLabel ? `（${result.durationLabel}）` : ''}` : '未指定',
    totalText: fmtShort(result.total),
    totalFull: fmtInt(result.total),
    totalCritText: fmtShort(result.totalCrit || 0),
    totalCritFull: fmtInt(result.totalCrit || 0),
    // 模板用：全暴击总伤（有值才显示第二行）
    critFull: result.totalCrit ? fmtInt(result.totalCrit) : '',
    critRange: result.distribution
      ? `${fmtInt(result.distribution.min)} ~ ${fmtInt(result.distribution.max)}`
      : '',
    dpsText: result.dps ? fmtInt(result.dps) : '-',
    dpsCritText: result.dpsCrit ? fmtInt(result.dpsCrit) : '-',
    // DPS 下方要标出「这 DPS 对应的总伤 / 轴长」，避免只看到一个孤立数字
    dpsNote: result.dps
      ? `${fmtInt(result.total)} ÷ ${fmtSec(result.durationSec)}s`
      : '',
    dpsCritNote: result.dpsCrit
      ? `${fmtInt(result.totalCrit)} ÷ ${fmtSec(result.durationSec)}s`
      : '',
    maxHit: result.maxHit
      ? {
          char: result.maxHit.char,
          title: abilityZh(result.maxHit.title),
          value: fmtInt(result.maxHit.value),
          frame: result.maxHit.frame ?? null,
        }
      : null,
    members: (result.members || []).map((m, i) => ({
      name: m.name,
      actionText: formatActionCounts(result.actionCounts?.[i]),
      face: memberFace(m.char),
      // miao-plugin 角色名片（card.webp），完整显示不裁切
      card: safeAsset(m.char?.imgs?.card || m.char?.imgs?.splash || m.char?.imgs?.gacha || ''),
      elemZh: m.elemZh,
      elemCls: ELEM_CLS[m.elemZh] || 'hydro',
      accentColor: ELEM_COLOR[m.elemZh] || '#ffcf9a',
      cons: m.cons,
      consText: `C${m.cons}`,
      level: m.level,
      weaponName: m.weapon?.name || '',
      weaponIcon: weaponIcon(m.weapon?.name),
      weaponAffix: `精${m.weapon?.affix || 1}`,
      weaponAffixNum: m.weapon?.affix || 1,
      // 面板五维 + 天赋等级 + 套装（lolomi 版式）
      modText: (m.modText || []).join(' · '),
      panel: buildPanelStats(m),
      talent: m.talent ? { a: m.talent.a?.level, e: m.talent.e?.level, q: m.talent.q?.level } : null,
      setNames: Object.keys(m.sets || {}).map(setName => {
        let count = 0
        try { count = m.sets?.[setName] || 0 } catch { count = 0 }
        return { name: setName, count }
      }).filter(s => s.count >= 2),
      totalText: fmtInt(m.total),
      totalCritText: fmtInt(m.totalCrit || 0),
      hasCrit: (m.totalCrit || 0) > 0,
      isMain: (m.share || 0) >= 0.5 || m.name === result.mainName,
      shareText: (m.share * 100).toFixed(1) + '%',
      sharePct: Math.max(0, Math.min(100, m.share * 100)).toFixed(1),
      dpsText: result.durationSec ? fmtInt(m.total / result.durationSec) : '-',
      // gcsim 路径的招式明细：单次 / 次数 / 合计 / 占比，用于「每次输出多少伤害」
      abilities: (result.abilityRows?.find(x => x.name === m.name)?.rows || []).map(r => ({
        title: r.title,
        perHit: r.count > 0 ? fmtInt(r.perHit) : '—',
        count: r.count > 0 ? '×' + formatMeanCount(r.count) : '—',
        total: fmtInt(r.total),
        shareText: (r.share * 100).toFixed(1) + '%',
        sharePct: Math.max(0, Math.min(100, r.share * 100)).toFixed(2),
      })),
    })),
    topSources: (result.topSources || []).slice(0, 8).map(([name, v]) => ({
      name: abilityZh(name),
      value: fmtInt(v),
    })),
    // 星超导·极星辉域层数（按 gcsim 生效快照统计）
    stellar: (() => {
      const s = result.stellar
      if (!s || !s.samples) return null
      return {
        max: s.max,
        avg: s.avg,
        mult: s.mult.toFixed(2),
        multAvg: s.multAvg.toFixed(2),
        note: `峰值 ${s.max} 层 / 结算均值 ${s.avg} 层，对应反应倍率 ×${s.mult.toFixed(2)}（4s 结算一次，上限 12 层，0.1s ICD 计层）`,
      }
    })(),
    // 伤害时间轴（每 0.5s 一段，用平方根缩放让低段也可见）
    timeline: (() => {
      const tl = result.timeline
      if (!tl || !tl.segs?.length) return null
      const maxV = Math.max(...tl.segs.map(s => s.v)) || 1
      const scale = v => Math.sqrt(v / maxV) * 100   // 平方根缩放：低值不至于看不见
      return {
        bucketSec: tl.bucketSec,
        total: fmtInt(tl.total),
        bars: tl.segs.map(s => ({
          t: s.t,
          v: fmtInt(s.v),
          h: s.v > 0 ? Math.max(6, Math.round(scale(s.v))) : 2,
          peak: s.v === maxV,
        })),
      }
    })(),
    // 迭代分布直方图（多次模拟的 DPS 分布）
    histogram: (() => {
      const h = result.histogram
      if (!h || !h.bins?.length) return null
      const maxC = Math.max(...h.bins.map(b => b.count)) || 1
      // 每根柱子标注次数；横轴每个节点直接标出该档 DPS 区间，不再只有一个总区间。
      const manyBins = h.bins.length > 7
      return {
        iterations: h.iterations,
        mean: fmtInt(h.mean),
        sd: fmtInt(h.sd),
        range: `${fmtInt(h.min)} ~ ${fmtInt(h.max)}`,
        rangeShort: `${fmtShort(h.min)} ~ ${fmtShort(h.max)}`,
        bins: h.bins.map(b => ({
          axisLabel: manyBins ? fmtShort((b.lo + b.hi) / 2) : `${fmtShort(b.lo)}–${fmtShort(b.hi)}`,
          axisTitle: `${fmtInt(b.lo)} ~ ${fmtInt(b.hi)} DPS`,
          count: b.count,
          h: Math.max(6, Math.round(b.count / maxC * 100)),
          showLabel: b.count > 0,
        })),
      }
    })(),
    samples: [
      ...(result.lunarBuffs || []).map(row => row.note),
      ...(result.warnings || []).filter(s => s.startsWith('最终轴单次样本：')),
    ].filter(Boolean),
    alerts: [
      ...(waits.length ? ['平均等待（已计入轴长）：' + waits.join('、')] : []),
      ...(result.extraEnergy ? ['包含额外能量掉落，非纯技能回能。'] : []),
      ...(result.ignoreBurstEnergy ? ['本次已忽略爆发能量限制。'] : []),
      ...(result.missing?.length ? ['缺少面板：' + result.missing.join('、')] : []),
      ...(result.unknown?.length ? ['未识别：' + result.unknown.join('、')] : []),
      ...(result.notes || []).filter(n => /未识别角色|无「|已忽略|未匹配到伤害项/.test(n)),
      ...(result.warnings || []).filter(n => /检索不可用|未实装武器|未计入|近似路径|默认手法未收录/.test(n)),
    ],
    notes: [
      '引擎：gcsim 逐帧模拟',
      '期望 = 按各角色暴击率加权；全暴击 = 暴击率视为 100%（对应测试环境）',
      result.durationSec ? 'DPS = 轴总伤 ÷ 轴长' : '未指定轴长时不计算 DPS',
      ...(result.notes || []),
      ...(result.missing?.length ? [`缺少面板、未计入：${result.missing.join('、')}`] : []),
      ...(result.unknown?.length ? [`未识别角色、未计入：${result.unknown.join('、')}`] : []),
      `敌人 Lv${result.enemyLv}；可先用 #更新面板 补齐缺失角色`,
    ],
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
  }
}

/* ============================ 用户自定义 gcsim 脚本 ============================ */

/** 脚本目录：plugins/team-damage/config/scripts/<名字>.txt */
const SCRIPT_DIR = path.join(PLUGIN_ROOT, 'config', 'scripts')

function saveRotation (name, script) {
  fs.mkdirSync(SCRIPT_DIR, { recursive: true })
  const file = path.join(SCRIPT_DIR, name + '.txt')
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, script, { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
  }
}

/**
 * 读用户脚本。
 *
 * 只做「取正文 + 估算轴长」，不解析语义 —— gcsim 自己要能跑通。
 *
 * 轴长优先级：
 *   ① 脚本里的 `duration=N`（写死）
 *   ② 脚本顶部的 `# duration: N` 注释（推荐，方便改）
 *   ③ 自动推算：for 循环次数 × 单轮动作时长（用 gcsim 帧数据求和）
 *   ④ 都拿不到 → 不设 duration，gcsim 会跑默认 90s（动作做完就空转）
 *
 * @param {string} name 脚本名（不含扩展名）
 * @returns {{rawScript:string, summary:string, durationSec:number|null}|{error:string}}
 */
function loadUserScript (name) {
  const safe = String(name || '').replace(/[^\w\u4e00-\u9fa5-]/g, '')
  if (!safe) return { error: '脚本名不能为空' }
  const file = path.join(SCRIPT_DIR, `${safe}.txt`)
  if (!fs.existsSync(file)) {
    const list = fs.existsSync(SCRIPT_DIR)
      ? fs.readdirSync(SCRIPT_DIR).filter(f => f.endsWith('.txt')).map(f => f.replace(/\.txt$/, ''))
      : []
    return {
      error: [
        `找不到脚本：${safe}`,
        `把 gcsim 脚本存到 plugins/team-damage/config/scripts/${safe}.txt 再试`,
        list.length ? `现有脚本：${list.join('、')}` : '（目录还是空的）',
      ].join('\n'),
    }
  }
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (err) {
    return { error: `读取脚本失败：${err.message}` }
  }
  if (!raw.trim()) return { error: `脚本是空的：${file}` }

  // ① / ② 显式轴长
  let durationSec = null
  let durationSrc = ''
  const dm = /\bduration\s*=\s*([\d.]+)/i.exec(raw)
  if (dm) { durationSec = parseFloat(dm[1]); durationSrc = 'duration=' }
  if (durationSec == null) {
    const cm = /(?:^|\n)\s*#\s*duration\s*[:=]\s*([\d.]+)/i.exec(raw)
    if (cm) { durationSec = parseFloat(cm[1]); durationSrc = '# duration:' }
  }

  // ③ 自动推算
  const loop = /for\s+let\s+\w+\s*=\s*\d+\s*;\s*\w+\s*<\s*(\d+)/i.exec(raw)
  const loops = loop ? Number(loop[1]) : 0
  if (durationSec == null && loops > 0) {
    const est = estimateScriptDuration(raw, loops)
    if (est > 0) { durationSec = Number(est.toFixed(2)); durationSrc = '自动推算' }
  }

  const bits = [`自定义 gcsim 脚本「${safe}」`]
  if (loops > 0) bits.push(`${loops} 轮循环`)
  if (durationSrc) bits.push(`轴长 ${durationSec}s（${durationSrc}）`)
  else bits.push('轴长未定（gcsim 默认 90s）')

  return { rawScript: raw, summary: bits.join(' · '), durationSec }
}

/**
 * 粗估脚本轴长：把 for 循环体里的角色动作按 gcsim 帧数据求和 × 轮数。
 *
 * 只处理最常见的 `角色 动作, 动作;` 形式；fn() 内部的动作会跟着调用点
 * 被算进循环体（按调用次数展开），够用来判断轴长量级。
 * 算不出来返回 0（交给 gcsim 默认 90s）。
 */
function estimateScriptDuration (raw, loops) {
  const frames = loadFrames()
  if (!frames || !Object.keys(frames).length) return 0
  // 帧数据用中文键，脚本用 gcsim 英文 ID，先建英文→中文的反查表。
  // CHAR_MAP 由 model/config.js 静态导出（中文名 → gcsim ID），这里反查即可，
  // 不用再读源码正则解析字面量（旧实现在 config.js 改格式时会静默失效）。
  const g2cn = {}
  for (const [cn, id] of Object.entries(CHAR_MAP || {})) {
    if (!id) continue
    if (!g2cn[id]) g2cn[id] = cn
    const lower = String(id).toLowerCase()
    if (!g2cn[lower]) g2cn[lower] = cn
  }
  // 取第一个 for 循环体
  const bodyStart = raw.search(/for\s+let\s+\w+\s*=/i)
  if (bodyStart < 0) return 0
  const open = raw.indexOf('{', bodyStart)
  if (open < 0) return 0
  // 括号配平找循环体结尾
  let depth = 0
  let end = -1
  for (let i = open; i < raw.length; i++) {
    if (raw[i] === '{') depth++
    else if (raw[i] === '}') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end < 0) return 0
  const body = raw.slice(open + 1, end)

  const dur = (char, action) => {
    const key = /charge|重击/i.test(action) ? 'charge'
      : /skill|^E$/i.test(action) ? 'skill'
        : /burst|^Q$/i.test(action) ? 'burst'
          : /jump|冲刺|dash/i.test(action) ? null
            : 'attack'
    if (!key) return 0
    const a = frames[char]?.actions?.[key]
    if (!a) return 0.8
    const cands = [a.animation, a.cancel?.Swap].filter(v => typeof v === 'number' && v > 0)
    if (!cands.length) return 0.8
    const v = cands[0] / 60
    return v >= 0.4 ? v : 0.8
  }

  let perLoop = 0
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#') || t.startsWith('//')) continue
    // 角色动作行：`<gcsim英文ID> <动作列表>;`
    const m = /^([a-z][a-z0-9]+)\s+(.+?);/i.exec(t)
    if (!m) continue
    const gid = m[1].toLowerCase()
    const charName = g2cn[gid] || Object.keys(frames).find(k => k.toLowerCase() === gid)
    if (!charName || !frames[charName]) continue
    for (const piece of m[2].replace(/\[[^\]]*\]/g, '').split(',')) {
      const pm = /^\s*([a-z]+)(?::(\d+))?/i.exec(piece)
      if (!pm) continue
      const n = pm[2] ? Math.max(1, parseInt(pm[2], 10)) : 1
      perLoop += dur(charName, pm[1]) * n
    }
  }
  // 循环体里的 delay(N)
  const delays = [...body.matchAll(/delay\s*\(\s*([\d.]+)\s*\)/g)]
    .reduce((s, m) => s + parseFloat(m[1]), 0)
  // fn 调用点：`fn名(args);` —— 粗估为「一次重击」
  const fnCalls = (body.match(/^\s*[a-z_][a-z0-9_]*\s*\([^)]*\)\s*;/gmi) || []).length
  perLoop += fnCalls * 1.5
  perLoop += delays

  if (perLoop <= 0) return 0
  return perLoop * loops
}

/* ============================ UID / 事件 ============================ */
async function readEnemyLv (e) {
  try {
    const u = new User({ id: e.user_id })
    if (u && typeof u.getCfg === 'function') {
      const lv = await u.getCfg('char.enemyLv', CONFIG.defaultEnemyLv)
      if (lv) return lv * 1
    }
  } catch (err) { logger.debug?.(`[队伍伤害] 读取敌人等级失败，用默认 ${CONFIG.defaultEnemyLv}: ${err.message}`) }
  return CONFIG.defaultEnemyLv
}

async function resolveUid (e, atQq = '') {
  // 协议兼容：OneBot 用 e.at，QQBot 可能没有 e.at（用 e.user_id / e.sender.user_id）
  const target = atQq || e.at || e.sender?.user_id || ''
  if (target) {
    try {
      const NoteUser = (await import('../genshin/model/mys/NoteUser.js')).default
      const nu = await NoteUser.create(String(target))
      const uid = nu?.getUid?.('gs')
      if (uid) return String(uid)
    } catch (err) { logger.debug?.(`[队伍伤害] 按 QQ 查 UID 失败: ${err.message}`) }
  }
  try {
    const NoteUser = (await import('../genshin/model/mys/NoteUser.js')).default
    const nu = await NoteUser.create(e)
    return String(nu?.getUid?.('gs') || '')
  } catch (_) {
    return ''
  }
}

/** runtime.render 返回多种形态（string / Buffer / 已是 segment），统一成图片段 */
function toImageSeg (ret) {
  if (!ret) return null
  if (ret.type === 'image') return ret
  if (Buffer.isBuffer(ret)) return segment.image(ret)
  if (typeof ret === 'string') {
    if (/^(base64:\/\/|https?:|file:)/.test(ret)) return segment.image(ret)
    return segment.image(`base64://${ret}`)
  }
  return null
}

/**
 * 渲染卡片（协议兼容）。
 *
 * 优先用 e.runtime.render（TRSS-Yunzai / OneBot 都有）；
 * 缺失时（部分 QQBot 适配器未挂 runtime）回退到全局 puppeteer 直出 PNG。
 */
/**
 * 回退渲染用的常驻浏览器：懒启动 + 断线自动重建。
 * 原来每次出图都 launch/close 一个 Chromium（冷启动约 1.8s），连续出图开销明显。
 */
let _fallbackBrowser = null
let _fallbackHooked = false
async function fallbackBrowser (puppeteer) {
  if (_fallbackBrowser && _fallbackBrowser.connected !== false) return _fallbackBrowser
  _fallbackBrowser = await puppeteer.launch({ headless: 'new', args: ['--disable-gpu', '--no-sandbox', '--disable-setuid-sandbox'] })
  if (!_fallbackHooked) {
    _fallbackHooked = true
    process.once('exit', () => { try { _fallbackBrowser?.close?.() } catch (_) {} })
  }
  return _fallbackBrowser
}

async function renderCard (e, tplRel, data) {
  try {
    if (e.runtime && typeof e.runtime.render === 'function') {
      // 插件名必须是 team-damage：runtime.render 用 plugins/<插件>/resources/<path>.html
      // 并据此推导头像/武器图的相对路径（写成别的插件名会找不到模板且图片全部 404）
      const r = await e.runtime.render('team-damage', tplRel, data, { retType: 'base64' })
      const seg = toImageSeg(r)
      if (seg) return seg
    }
  } catch (err) {
    logger.error(`[队伍伤害] runtime.render 失败，尝试 puppeteer 回退：${err.message}`)
  }
  try {
    const template = (await import('art-template')).default
    const fsMod = await import('node:fs')
    const pathMod = await import('node:path')
    const { pathToFileURL } = await import('node:url')
    const root = process.cwd()
    // 插件资源用 PLUGIN_ROOT 定位；临时 html 仍放宿主 cwd/temp，加随机后缀避免并发渲染互相覆盖
    const htmlFile = pathMod.join(PLUGIN_ROOT, 'resources', `${tplRel}.html`)
    const html = fsMod.readFileSync(htmlFile, 'utf8')
    const outDir = pathMod.join(root, 'temp', 'html', 'team-damage', `${tplRel}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`)
    // 资源路径必须按输出 html 到项目根的实际层数算，写死 '../plugins' 会让图片全挂
    const up = '../'.repeat(pathMod.relative(root, outDir).split(pathMod.sep).length)
    const rendered = template.render(html, {
      sys: { scale: 1 },
      _res_path: `${up}plugins/team-damage/resources/`,
      _miao_path: `${up}plugins/miao-plugin/resources/`,
      ...data,
    })
    fsMod.mkdirSync(outDir, { recursive: true })
    const outHtml = pathMod.join(outDir, 'card.html')
    fsMod.writeFileSync(outHtml, rendered, 'utf8')
    const puppeteer = (await import('puppeteer')).default
    const browser = await fallbackBrowser(puppeteer)
    let page = null
    try {
      page = await browser.newPage()
      await page.setViewport({ width: 700, height: 900, deviceScaleFactor: 1.4 })
      await page.goto(pathToFileURL(outHtml).href, { waitUntil: 'networkidle0', timeout: 60000 })
      await new Promise(r => setTimeout(r, 300))
      const el = await page.$('#container')
      const buf = await (el || page).screenshot({ type: 'png' })
      return segment.image(buf)
    } finally {
      // 只关页面，浏览器实例复用
      if (page) await page.close().catch(() => {})
      // 渲染完顺手删临时目录（目录名带随机后缀，不会误删并发的另一次渲染）
      try { fsMod.rmSync(outDir, { recursive: true, force: true }) } catch (err) { logger.debug?.(`[队伍伤害] 清理临时渲染目录失败: ${err.message}`) }
    }
  } catch (err) {
    logger.error(`[队伍伤害] puppeteer 回退渲染失败：${err.message}`)
    return null
  }
}

/* ==================== 队伍反应 / 附着推演 ==================== */

/** 动作别名 → lunaris 招式名关键词 */
const MOVE_ALIAS = [
  [/^(a|普攻|a1|一段|普攻1)$/i, 'Normal'],
  [/^(a2|二段)$/i, 'Normal'],
  [/^(重击|z|zj|ca)$/i, 'Charged'],
  [/^(e|战技|技能|e1|短e)$/i, 'Skill'],
  [/^(e2|长e|长按e)$/i, 'Skill'],
  [/^(q|爆发|大招|元素爆发)$/i, 'Burst'],
  [/^(下落|plunge|a3|落地)$/i, 'Plunge'],
]

/** 用「角色名 + 动作」拼出可查表的招式名（lunaris 是英文名，做关键词匹配） */
function moveQuery (charName, action) {
  const a = String(action || '').trim()
  if (!a) return { query: 'Normal', label: '普攻' }
  for (const [re, key] of MOVE_ALIAS) {
    if (re.test(a)) return { query: key, label: a }
  }
  return { query: a, label: a }
}

/** 各角色的默认间隔（秒）——无间隔信息时按此排轴 */
const DEFAULT_INTERVAL = { Normal: 0.9, Charged: 1, Skill: 1.2, Burst: 2, Plunge: 1.2 }

/**
 * 解析「队伍反应」指令：
 *   胡桃E,A1,重击,重击,重击 | 夜兰Q,水箭
 *   - 逗号 / 空格分隔动作
 *   - 竖线 | 或中文分号分段不同角色（每段开头第一个 token 是角色名）
 *   - 支持「等待1.5」「等0.5」插入间隔
 */
function parseReactionInput (raw) {
  const segs = String(raw || '').split(/[|｜;；]/).map(s => s.trim()).filter(Boolean)
  const steps = []
  let t = 0

  for (const seg of segs) {
    // 段内按逗号/空格切
    const tokens = seg.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)
    let curChar = null

    for (const tk of tokens) {
      // 等待
      const wait = /^(?:等待?|等)(\d+(?:\.\d+)?)(?:s|秒)?$/.exec(tk)
      if (wait) { t += parseFloat(wait[1]) || 0; continue }

      // 角色名（token 以已知角色名开头）
      let charName = null
      let action = null
      const asChar = Character.get(tk, 'gs')
      if (asChar) {
        charName = asChar.name
        action = null // 只写角色名 = 默认普攻
      } else {
        // 角色名 + 动作 粘连，如「胡桃E」「夜兰Q」
        for (let i = tk.length - 1; i >= 1; i--) {
          const c = Character.get(tk.slice(0, i), 'gs')
          if (c) { charName = c.name; action = tk.slice(i); break }
        }
      }
      if (charName) curChar = charName
      if (!curChar) continue // 段内第一个必须是角色名

      const { query, label } = moveQuery(curChar, charName ? action : tk)
      // 附着量/ICD 交给 rotation 引擎自己匹配（它认 lunaris 内部招式名），
      // 这里只把「角色 + 动作类别」传下去
      steps.push({
        at: Math.round(t * 100) / 100,
        char: curChar,
        move: query,
        label: label || query,
      })
      t += DEFAULT_INTERVAL[query] ?? 0.9
    }
  }
  return { steps }
}

/** 爆发消耗来自同一份天赋表，战意等特殊资源不换算成元素能量。 */
function burstEnergy (name) {
  return Number(getChar(name)?.talents?.元素爆发?.元素能量?.[1]) || 0
}

function sumParticles (parts) {
  const agg = { byElem: {}, none: 0 }
  for (const p of parts) {
    agg.none += p.none || 0
    for (const [e, v] of Object.entries(p.byElem || {})) agg.byElem[e] = (agg.byElem[e] || 0) + v
  }
  return agg
}

/* ============================ 插件 ============================ */

export class teamDamageLocal extends plugin {
  constructor () {
    super({
      name: '[team-damage]原神队伍伤害·本地计算',
      dsc: '读取喵喵面板，用本机 gcsim 逐帧计算队伍伤害',
      event: 'message',
      priority: CONFIG.priority,
      rule: [
        { reg: /^\s*#队伍伤害帮助\s*$/, fnc: 'help' },
        { reg: /^\s*#队伍推荐(?=\s|$)(?!.*(?:文字|文本)\s*$)[\s\S]*$/, fnc: 'recommendTeam' },
        { reg: /^\s*#队伍伤害(?=\s|\d|$)(?!.*(?:文字|文本)\s*$)[\s\S]*$/, fnc: 'axis' },
        { reg: /^\s*#队伍反应(?=\s|$)(?!.*(?:文字|文本)\s*$)[\s\S]*$/, fnc: 'reaction' },
        { reg: /^\s*#队伍循环(?=\s|$)(?!.*(?:文字|文本)\s*$)[\s\S]*$/, fnc: 'particles' },
        { reg: /^\s*#队伍时序(?=\s|\d|$)(?!.*(?:文字|文本)\s*$)[\s\S]*$/, fnc: 'timeline' },
        { reg: /^\s*#队伍校准(?=\s|\d|$)(?!.*(?:文字|文本)\s*$)[\s\S]*$/, fnc: 'calibrate' },
        { reg: /^\s*#角色评价(?=\s|$)(?!.*(?:文字|文本)\s*$)[\s\S]*$/, fnc: 'rate' },
      ],
    })
  }

  /** 统一发送图片；宿主渲染失败时 renderCard 已尝试本地 Chromium。 */
  async sendCard (template, data) {
    const image = await renderCard(this.e, template, data)
    if (image) {
      await this.e.reply(image)
      return true
    }
    logger.error('[队伍伤害] 无法生成图片：' + template)
    if (template !== 'warm-info') return this.reportError('图片渲染', '模板渲染失败：' + template)
    return true
  }

  replyInfoCard (data) {
    return this.sendCard('warm-info', data)
  }

  notice (message) {
    const lines = String(message).trim().split(/\r?\n/).filter(Boolean)
    return this.replyInfoCard({
      title: '队伍伤害', badge: 'team-damage',
      sections: [{ title: '提示', lines }],
      footer: '查看用法：#队伍伤害帮助',
    })
  }

  /** 用户只看到简要提示和编号，错误细节留在云崽日志。 */
  reportError (stage, err, names = []) {
    const id = 'TD-' + randomUUID().slice(0, 8)
    const details = String(err?.stack || err).replace(/(Bearer\s+|(?:api[_-]?key|token|authorization)=)[^\s&]+/ig, '$1***')
    const team = names.length ? ' · ' + names.join('/') : ''
    logger.error('[队伍伤害][' + id + '][' + stage + '][' + CONFIG.gcsim.backend + team + '] ' + details.slice(0, 4000))
    return this.notice('出现异常，请携带日志联系作者修复 Bug。\n日志编号：' + id)
  }

  // 保留输入错误的定向提示；只有非预期异常和模拟失败才分配日志编号。
  async runCommand (stage, action) {
    try { return await action.call(this) } catch (err) {
      if (err instanceof TeamInputError) return this.notice(err.message)
      return this.reportError(stage, err)
    }
  }

  async help () {
    if (!CONFIG.enabled) return false
    const axis = CONFIG.axis || {}
    const duration = axis.duration > 0 ? axis.duration + ' 秒' : '自动轴长'
    const iterations = axis.iterations > 1 ? axis.iterations : 1
    const rate = rateCfg()
    const ready = rate.enabled !== false && rate.llmUrl && (rate.llmKey || process.env.MIAO_RATE_LLM_KEY)
    return this.replyInfoCard({
      title: '队伍伤害帮助', subtitle: '原神 · 队伍与面板', badge: '默认 ' + duration + ' × ' + iterations + ' 次',
      footer: '先更新角色面板 · 计算和换装只对本次生效 · #队伍伤害帮助',
      sections: [
        {
          title: '配队与整轴伤害', sub: '角色之间用逗号或空格分隔',
          examples: [
            ['#队伍推荐 奈芙尔 深搜', '从绑定账号配队，' + (axis.duration || DEFAULT_CONFIG.axis.duration) + ' 秒复验；去掉「深搜」可加快搜索。'],
            ['#队伍伤害 胡桃,钟离,夜兰,行秋 轴长120 迭代100', '自动排轴，比较整队总伤、平均 DPS 与伤害占比；可加 UID。'],
            ['#队伍伤害 夜兰:E+Q,胡桃:E+重击x8+Q', '指定手法：用 + 连接动作，x 表示次数。支持普攻、重击、跳、下落、冲刺。'],
          ],
        },
        {
          title: '计算参数', sub: '加在队伍后面，等号可省略',
          rows: [
            { k: '轴长120', v: '指定秒数；轴长0 自动推算。迭代100 模拟 100 次（最多 2000 次）。', wrap: true },
            { k: '能量0', v: '零能量开局；「忽略能量」解除爆发能量限制。', wrap: true },
            { k: '双口径', v: '同时算期望与全暴击；「单口径」仅算期望。' },
            { k: '优化手法', v: '本地搜索手法；优化6 表示每代 6 个候选（2～8）。', wrap: true },
            { k: '社区', v: '联网查社区手法；「本地排轴」关闭社区查询。' },
            { k: '生成手法', v: 'AI 生成并校验，需配置搜索和模型接口。' },
            { k: '脚本火神队', v: '运行 config/scripts 下的同名脚本；轴长按指令、脚本声明、配置依次取值。', wrap: true },
          ],
        },
        {
          title: '模拟换装', sub: '同一 UID，可连续写多个「换」',
          examples: [['#队伍伤害 胡桃换护魔换4魔女换天赋101010换烟菲头,钟离,夜兰,行秋', '护摩之杖 + 魔女四件套 + 基础天赋 10/10/10 + 烟绯的头。']],
          lines: [
            '换0命～换6命 · 换精1～换精5 · 换武器名 · 换4魔女（保留词条）',
            '换天赋91010：普攻 9、战技 10、爆发 10；命座加成另算。',
            '换烟绯花 / 羽 / 沙 / 杯 / 头：借用面板上的实际单件，保留套装与词条。',
          ],
        },
        {
          title: '反应、循环与角色面板',
          examples: [
            ['#队伍反应 夜兰Q,水箭 | 胡桃E,重击,等待1.5,重击', '逐击查看元素量、附着冷却、触发反应及剩余附着。用 | 分角色。'],
            ['#队伍循环 胡桃,钟离,夜兰,行秋', '估算产球、前后台回能与充能需求。'],
            ['#队伍时序 夜兰Q,胡桃E,胡桃重击5 轴长20', '本地推演动作、反应和伤害分布，不是整轴最优手法。'],
            ['#队伍校准 胡桃,钟离,夜兰,行秋', '核对圣遗物词条与 gcsim 开局属性，不扣除战斗被动；时序和校准都可加 UID。'],
            ['#角色评价 胡桃', 'AI 分析绑定角色的武器、圣遗物与提升方向。' + (ready ? '' : '需启用并配置评价接口。')],
          ],
        },
      ],
    })
  }

  /** 元素附着/反应时序推演： #队伍反应 胡桃E,A1,重击,重击 | 夜兰Q,水箭 */
  reaction () { return this.runCommand('队伍反应', this.doReaction) }

  async doReaction () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const e = this.e
    const seg = String(e.msg || '').replace(/^\s*#队伍反应/, '').trim()
    if (!seg) return this.help()
    let parsed
    try {
      parsed = parseReactionInput(seg)
    } catch (err) {
      await this.notice(`解析失败：${err.message}`)
      return true
    }
    if (!parsed.steps.length) {
      await this.notice(`没识别出动作。示例：#队伍反应 胡桃E,A1,重击,重击`)
      return true
    }
    const analysis = analyzeRotation(parsed.steps)
    // 暖色信息卡：逐击表格 + 反应统计
    const chars = [...new Set(analysis.steps.map(s => s.char))]
    const table = analysis.steps.map((s, tableIndex) => {
      const aura = Object.entries(s.auraAfter).map(([k, v]) => `${EL_ZH[k]}${v.toFixed(2)}`).join(' ') || '—'
      const rn = s.reaction ? (REACTION_ZH[s.reaction] || s.reaction) : '—'
      return [
        { v: `${s.t.toFixed(1)}s`, cls: 'num' },
        s.char,
        parsed.steps[tableIndex].label || s.move,
        { v: s.elem ? `${s.u}U${s.elemZh || ''}` : '—', cls: 'num' },
        { v: s.icdPass ? '过' : '冷却' },
        { v: rn, cls: s.reaction ? 'rx' : '' },
        { v: aura, cls: 'num' },
      ]
    })
    const statLines = []
    for (const [c, v] of Object.entries(analysis.byChar)) {
      statLines.push(`${c}：${v.reacted}/${v.total} 击触发反应${Object.keys(v.reactions).length ? '（' + Object.entries(v.reactions).map(([k, n]) => `${REACTION_ZH[k] || k}×${n}`).join(' ') + '）' : ''}`)
    }
    if (analysis.unmatched) statLines.push(`注：${analysis.unmatched} 个动作未匹配到带元素招式，不作元素附着`)
    return this.replyInfoCard({
      title: '元素附着·反应推演',
      subtitle: `${chars.join('、')}`,
      badge: `${analysis.steps.length} 击 · ${analysis.duration.toFixed(1)}s`,
      footer: 'team-damage · 本地附着推演，未匹配招式不作元素附着',
      sections: [
        {
          title: '逐击明细',
          sub: '时刻 / 角色 / 动作 / 元素量 / ICD / 反应 / 场上附着',
          tableHead: ['时刻', '角色', '动作', '元素量', 'ICD', '反应', '附着'],
          table,
        },
        { title: '反应统计', sub: analysis.summary, lines: statLines },
      ],
    })
  }

  /** 元素微粒 / 充能估算： #队伍循环 胡桃,夜兰,莫娜,钟离 */
  particles () { return this.runCommand('队伍循环', this.doParticles) }

  async doParticles () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const e = this.e
    const input = String(e.msg || '').replace(/^\s*#队伍循环/, '').trim()
    const supplied = /(^|[^\d])((?:18|[1-9])\d{8})(?!\d)/.exec(input)?.[2]
    const rest = supplied ? input.replace(supplied, ' ') : input
    const { specs, unknown } = parseTeamInput(rest)
    if (unknown.length) return this.notice('未识别：' + unknown.join('、'))
    if (!specs.length) return this.help()
    const uid = supplied || await resolveUid(e)
    const player = uid && hasMiao ? Player.create(String(uid)) : null
    if (specs.length > CONFIG.maxMembers || new Set(specs.map(sp => sp.name)).size !== specs.length) return this.notice('请检查人数或重复的队伍成员。')
    const memberRows = []
    const amounts = specs.map(sp => ({
      c: sp.char, eP: calcParticles(sp.name, 'Skill'), qP: calcParticles(sp.name, 'Burst'),
    }))
    const particles = sumParticles(amounts.flatMap(m => [m.eP, m.qP]))
    for (const { c, eP, qP } of amounts) {
      if (!loadMoveData()[c.name]) memberRows.push({ k: c.name, v: '无产球数据，本次仅估算队友回能' })
      const av = player?.getProfile?.(c.id)
      const rechargePct = av?.attr?.recharge || 100
      const burstCost = burstEnergy(c.name)
      const est = burstCost ? estimateRecharge({ charName: c.name, elem: c.elem, particles, teamSize: specs.length, rechargePct, burstCost, onField: true }) : null
      memberRows.push({ k: `${c.name} · 充能 ${Math.round(rechargePct)}%`, v: `E 产球 ${eP.total || 0} 个（同色 ${eP.same}/异色 ${eP.diff}/无色 ${eP.none || 0}）`, hi: true })
      if (qP.total) memberRows.push({ k: `${c.name} · Q 产球`, v: `${qP.total} 个` })
      if (est) {
        const back = estimateRecharge({ charName: c.name, elem: c.elem, particles, teamSize: specs.length, rechargePct, burstCost, onField: false })
        memberRows.push({ k: `${c.name} · ${burstCost} 能量`, v: `${est.note}；后台吃球 ${back.note}`, wrap: true })
      } else memberRows.push({ k: `${c.name}`, v: '（无爆发能量数据，仅列产球）' })
    }
    return this.replyInfoCard({
      title: '元素微粒·充能估算',
      subtitle: specs.map(s => s.name).join(' / '),
      badge: uid ? `UID${uid}` : '',
      footer: '假定全队各施放一次 E 和 Q，分别估算全程前台和后台吃球；不含武器与其他固定回能。',
      sections: [
        { title: '产球与回能', rows: memberRows },
      ],
    })
  }

  /**
   * 队伍时序：本地离散事件模拟整轴。
   *   #队伍时序 胡桃,夜兰,E Q 重击5
   *   #队伍时序 胡桃,夜兰 20秒 E Q 重击5
   *
   * 与 #队伍伤害（gcsim）的区别：这条完全本地跑，可逐击审计，
   * 用于核对 gcsim 结果、或补 gcsim 不支持的角色。
   */
  timeline () { return this.runCommand('队伍时序', this.doTimeline) }

  async doTimeline () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const e = this.e
    let rest = String(e.msg || '').replace(/^\s*#队伍时序/, '').trim()
    if (!rest) return this.help()

    const { body, duration } = readTimelineArgs(rest)
    rest = body

    // UID：消息里显式给了 9 位数字就用它（与 #队伍伤害 一致，位置随意）
    const uidInMsg = (String(rest).match(/(?:^|[^\d])((?:18|[1-9])\d{8})(?!\d)/) || [])[1]
    const uid = uidInMsg || await resolveUid(e)
    if (!/^(18|[1-9])[0-9]{8}$/.test(uid)) {
      await this.notice('未绑定 UID：请先发送 #绑定UID，或发送 #uid 查看当前绑定')
      return true
    }
    // 把 UID 从输入里清掉，避免被当成角色名
    if (uidInMsg) rest = rest.replace(uidInMsg, ' ').trim()

    // 逐个处理，避免先抽取「角色Q」再抽独立动作导致乱序。数字别名（如 77Q）也经喵喵解析。
    const actTokens = []
    const roster = []
    for (const tk of rest.split(/[\s,，、。|;；+]+/).filter(Boolean)) {
      const match = /^(.*?)(普攻|重击|下落|E|Q)(\d*)$/i.exec(tk)
      if (!match) { roster.push(tk); continue }
      const [, owner, act, num] = match
      if (owner) roster.push(owner)
      const charName = owner ? Character.get(owner.split('换')[0], 'gs')?.name : null
      if (owner && !charName) return this.notice('未识别到动作所属角色：' + owner)
      actTokens.push({ owner: charName, act, num })
    }
    const charPart = roster.join(',')

    // 拆分「角色列表」与「手法」
    if (actTokens.reduce((sum, tok) => sum + Number(tok.num || 1), 0) > 1000) return this.notice('动作总次数请控制在 1000 次以内。')
    const parsed = parseTeamInput(charPart)
    if (parsed.unknown.length) return this.notice('无法识别：' + parsed.unknown.join('、'))
    const team = await loadTeamMembers(uid, parsed.specs)
    if (team.unknown.length) return this.notice(team.unknown.join('、'))
    const { members: loaded, missing } = team
    if (missing.length || !loaded.length) {
      await this.notice(`缺少面板${missing?.length ? `：${missing.join('、')}` : ''}\n请先 #更新面板`)
      return true
    }
    // loadTeamMembers 返回 {char, av, base, modText}，名字在 char.name 上
    const nameOf = (m) => m?.char?.name || m?.name || ''
    await this.notice(`正在本地推演时序（${loaded.map(nameOf).join(' / ')}）…`)

    try {
      const TL = await import('./model/axis-timeline.js')
      const IND = await import('./model/dmg-independent.js')

      const panels = await Promise.all(loaded.map(m => IND.loadPanel(uid, nameOf(m), m.av)))
      const members = await TL.membersFromPanels(panels)
      // 与字符串手法共用排程；同一角色重复出现不重复计队伍共鸣。
      const actions = actTokens.length ? actTokens : members.flatMap(({ name: owner }) => [
        { owner, act: 'E' }, { owner, act: 'Q' }, { owner, act: '重击', num: 3 },
      ])
      const rotation = TL.buildRotation(actions, members)
      const r = await TL.runTimeline({
        members, rotation, duration: duration || 0,
        enemyLv: await readEnemyLv(e), enemyRes: CONFIG.axis.enemyResPct / 100, critMode: 'expect',
        energy: (() => {
          // 只算时限内实际施放的技能，不为未释放的 E/Q 凭空产球。
          const burstsPerLoop = Object.fromEntries(members.map(m => [m.name, 0]))
          const parts = []
          for (const action of rotation) {
            if (duration > 0 && action.at >= duration) continue
            const act = action.act
            if (act !== 'E' && act !== 'Q') continue
            if (act === 'Q') burstsPerLoop[action.owner] = (burstsPerLoop[action.owner] || 0) + 1
            parts.push(calcParticles(action.owner, act === 'Q' ? 'Burst' : 'Skill'))
          }
          const agg = sumParticles(parts)
          return {
            burstsPerLoop,
            burstCost: Object.fromEntries(Object.keys(burstsPerLoop).map(n => [n, burstEnergy(n)])),
            particles: Object.fromEntries(members.map(m => [m.name, agg])),
          }
        })(),
      })

      // ── 暖色信息卡输出 ──
      const shareRows = Object.entries(r.byOwnerDetail).map(([n, v]) => ({
        k: n, v: `${fmtInt(v.total)}（${(v.share * 100).toFixed(1)}%，${v.count} 击）`, hi: true,
      }))
      const rxn = Object.entries(r.byReaction).filter(([k]) => k !== 'none').sort((a, b) => b[1] - a[1])
      const rxnRows = rxn.map(([k, v]) => ({ k: REACTION_ZH[k] || k, v: `${fmtInt(v)}（${(r.total ? v / r.total * 100 : 0).toFixed(1)}%）` }))
      const energyRows = Object.entries(r.energy).filter(([, en]) => en.burstCost)
        .map(([n, en]) => ({ k: n, v: `${en.ok ? '✓ 充足' : '✗ 不足'} ${en.detail}`, wrap: true }))
      const hitTable = r.hits.slice(0, 8).map(h => [
        { v: `${h.t.toFixed(2)}s`, cls: 'num' },
        h.owner,
        h.label,
        { v: fmtInt(h.avg), cls: 'num' },
        { v: h.reaction ? (REACTION_ZH[h.reaction] || h.reaction) : '—', cls: h.reaction ? 'rx' : '' },
        { v: h.aura || '—', cls: 'num' },
      ])
      return this.replyInfoCard({
        title: '队伍时序·本地模拟',
        subtitle: members.map(m => m.name).join(' / '),
        badge: `轴长 ${r.duration}s · ${r.hits.length} 击`,
        footer: '#队伍伤害 用 gcsim 真状态机；本指令为本地模拟，可逐击审计',
        sections: [
          {
            title: '总览',
            rows: [
              { k: '总伤', v: fmtInt(r.total), hi: true },
              { k: 'DPS', v: fmtInt(r.dps), hi: true },
              { k: '轴长', v: `${r.duration}s` },
              { k: '击数', v: `${r.hits.length}` },
            ],
          },
          { title: '伤害分摊', rows: shareRows },
          ...(rxnRows.length ? [{ title: '反应分布', rows: rxnRows }] : []),
          ...(energyRows.length ? [{ title: '充能需求（反推）', rows: energyRows }] : []),
          { title: '前 8 击明细', tableHead: ['时刻', '角色', '动作', '伤害', '反应', '附着'], table: hitTable },
          ...(r.warnings?.length ? [{ title: '注', lines: [r.warnings.slice(0, 3).join('；')] }] : []),
        ],
      })
    } catch (err) {
      return this.reportError('队伍时序', err)
    }
  }

  calibrate () { return this.runCommand('队伍校准', this.doCalibrate) }

  async doCalibrate () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const e = this.e
    let rest = String(e.msg || '').replace(/^\s*#队伍校准/, '').trim()

    let uid = ''
    const atRet = /(^|[^\d])((?:18|[1-9])\d{8})(?!\d)/.exec(rest)
    if (atRet) {
      uid = atRet[2]
      rest = rest.replace(atRet[2], ' ')
    }
    const atQq = /\[CQ:at,qq=(\d+)\]/.exec(rest)
    const atUid = e.at || (atQq && atQq[1]) || ''
    rest = rest.replace(/\[CQ:at,qq=\d+\]/g, ' ').trim()
    if (!rest) return this.help()

    const { specs, unknown } = parseTeamInput(rest)
    if (unknown.length) return this.notice('未识别：' + unknown.join('、'))
    if (!specs.length) {
      await this.notice(`没能识别出队伍成员：${rest}\n示例：#队伍校准 胡桃,钟离,夜兰,莫娜`)
      return true
    }
    if (!uid) uid = await resolveUid(e, atUid)
    if (!uid) {
      await this.notice('你还没绑定原神 UID，也可以直接写：\n#队伍校准 [UID] 胡桃,钟离')
      return true
    }

    const team = await loadTeamMembers(uid, specs)
    if (team.unknown.length) return this.notice(team.unknown.join('、'))
    const { members: loaded, missing } = team
    if (missing.length) {
      await this.notice(`缺少面板：${missing.join('、')}（先 #更新面板）`)
      return true
    }
    if (!loaded.length) {
      await this.notice('没有可校准的角色')
      return true
    }

    const issue = engineIssue()
    if (issue) throw new Error(issue)
    await this.notice(`正在校准 ${loaded.length} 人…`)
    const ctx = await buildCtx(uid, loaded)
    const { calibrateTeamFromMembers } = await import('./model/calibrate.js')
    const summary = await calibrateTeamFromMembers(ctx.members, { uid })
    if (summary?.ok && !summary.saved) throw new Error('校准缓存未写入，请检查 data 目录权限。')
    if (!summary?.ok || summary.failed) {
      throw new Error([summary?.error || '校准未完成', ...(summary?.warnings || [])].join('；'))
    }

    const calRows = Object.entries(summary.entries || {}).map(([name, r]) => ({
      k: `${name}（${r.gcsimName}）`,
      v: `${r.cached ? '缓存命中' : r.source === 'artifact' ? '已核对 · 原始词条' : '已核对 · 面板反推'}${r.stats?.length ? '　' + r.stats.join(' ') : ''}`,
      hi: !r.cached && r.converged,
      wrap: true,
    }))
    return this.replyInfoCard({
      title: '队伍校准完成',
      subtitle: `UID ${uid}`,
      badge: `${calRows.length} 人 · ${summary.backend}`,
      footer: '已写入 ' + path.relative(PLUGIN_ROOT, summary.cacheFile) + '（完整圣遗物始终保留原始词条）',
      sections: [
        { title: '校准结果', rows: calRows },
        ...(summary.warnings?.length ? [{ title: '注意', lines: summary.warnings.slice(0, 8) }] : []),
      ],
    })
  }

  async replyNoMiao () {
    return this.notice('未检测到 miao-plugin，请先安装后更新角色面板。')
  }

  recommendTeam () { return this.runCommand('队伍推荐', this.doRecommendTeam) }

  async doRecommendTeam () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const e = this.e
    const input = String(e.msg).replace(/^\s*#队伍推荐\s*/, '').trim()
    const deep = input.endsWith('深搜')
    const key = input.replace(/深搜$/, '').trim()
    const name = key && Character.get(key, 'gs')?.name
    if (!key) return this.help()
    if (!name) return this.notice('无法识别角色：' + key)
    const uid = await resolveUid(e)
    if (!uid) return this.notice('请先绑定原神 UID')
    if (recommending) return this.notice('已有配队模拟运行中，请稍后再试')
    const issue = engineIssue()
    if (issue) throw new Error(issue)
    recommending = true
    try {
      const { available, recommend } = await import('./model/recommend.js')
      const rejected = new Map()
      const roster = await available(Player.create(String(uid)), Character, rejected)
      if (rejected.has(name)) throw new Error(rejected.get(name))
      if (!roster.some(m => m.name === name)) return this.notice(name + ' 缺少有效面板或引擎尚未支持')
      if (roster.length < 4) return this.notice('可模拟面板不足四人，请更新面板')
      const { budget, deepBudget } = CONFIG.recommend
      const { iterations, startEnergy, ignoreBurstEnergy } = CONFIG.axis
      const duration = CONFIG.axis.duration || DEFAULT_CONFIG.axis.duration
      const enemyLv = await readEnemyLv(e)
      await this.notice('正在从 ' + roster.length + ' 人中为' + name + '配队，按 ' + duration + ' 秒循环复验。')
      const { tested, finals } = await recommend(roster, name, {
        ...axisEnvironment(), enemyLv, duration, iterations, ignoreBurstEnergy,
        startEnergy: startEnergy >= 0 ? startEnergy : null,
        budget: deep ? Math.max(budget, deepBudget) : budget, regularBudget: budget,
      })
      const best = finals[0]
      if (!best) return this.notice('当前面板里没有符合条件的四人队伍。')
      return this.replyInfoCard({
        title: '队伍推荐 · ' + name, subtitle: 'UID ' + uid, badge: deep ? '深搜' : '普通搜索',
        sections: [
          { title: '候选最高平均 DPS', sub: duration + ' 秒 × ' + best.iterations + ' 次 · 敌人 Lv' + enemyLv,
            rows: [
              { k: '队伍', v: best.team.join(' / '), wrap: true },
              { k: '平均 DPS', v: fmtInt(best.dps), hi: true },
              { k: '队伍总伤', v: fmtInt(best.total), hi: true },
            ] },
          { title: '输出手法', lines: [formatRotationDisplay(best.rotation) || '自动排轴'] },
        ],
        footer: '可用面板 ' + roster.length + ' 人' + (rejected.size ? ' · 不支持 ' + rejected.size + ' 人' : '') + ' · 初筛 ' + tested + ' 队 · 复验 ' + finals.length + ' 队',
      })
    } finally { recommending = false }
  }

  axis () { return this.runCommand('队伍伤害', this.doAxis) }

  async doAxis () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const e = this.e
    let rest = String(e.msg || '').replace(/^\s*#队伍伤害/, '').trim()

    // UID（任意位置）
    let uid = ''
    const atRet = /(^|[^\d])((?:18|[1-9])\d{8})(?!\d)/.exec(rest)
    if (atRet) { uid = atRet[2]; rest = rest.replace(atRet[2], ' ') }
    const atQq = /\[CQ:at,qq=(\d+)\]/.exec(rest)
    const atUid = e.at || (atQq && atQq[1]) || ''  // 协议兼容：QQBot 无 e.at 时靠指令里写 UID
    rest = rest.replace(/\[CQ:at,qq=\d+\]/g, ' ').trim()
    if (!rest) return this.help()
    const { body, opt } = readAxisArgs(rest, CONFIG.axis)
    if (!body) return this.notice('请在指令后写队伍成员，例如：#队伍伤害 胡桃,钟离,夜兰,行秋 轴长120')
    const wantOpt = opt.optimize !== null
    const wantAI = opt.generate
    const hasExplicit = /[:：]/.test(body)
    if ([wantOpt, wantAI, hasExplicit, !!opt.scriptName].filter(Boolean).length > 1) {
      return this.notice('指定动作、指定脚本、优化手法和生成手法，请选择其中一种。')
    }
    let rotation = null
    let teamRest = body
    if (hasExplicit) {
      const parsed = parseRotationSpec(body)
      if (!parsed.list.length || parsed.unknown.length) {
        return this.notice('手法解析失败。示例：#队伍伤害 夜兰:E+Q,胡桃:E+重击x8+Q')
      }
      const count = parsed.list.reduce((sum, item) => sum + item.actions.reduce((n, act) => n + act.n, 0), 0)
      if (count > 1000) return this.notice('动作总次数请控制在 1000 次以内。')
      rotation = parsed
      teamRest = parsed.list.map(x => x.name).join(',')
    } else if (opt.scriptName) {
      rotation = loadUserScript(opt.scriptName)
      if (rotation.error) return this.notice(rotation.error)
      if (!opt.explicitDuration && rotation.durationSec > 0) opt.duration = rotation.durationSec
    }
    const { specs, unknown } = parseTeamInput(teamRest)
    if (unknown.length) return this.notice('未识别的角色或参数：' + unknown.join('、'))
    if (!specs.length) return this.notice('未识别到队伍成员。')
    if (!hasExplicit && new Set(specs.map(s => s.char.id)).size !== specs.length) return this.notice('队伍中有重复角色，请检查成员。')
    if (hasExplicit) {
      // 角色别名、天赋或换装不能当作 gcsim 的角色名传入。
      for (const [i, item] of rotation.list.entries()) item.name = specs[i].name
    }
    if (!uid) uid = await resolveUid(e, atUid)
    if (!uid) return this.notice('尚未绑定原神 UID，可在队伍后附上 UID。')
    const enemyLv = await readEnemyLv(e)
    const team = await loadTeamMembers(uid, specs)
    if (team.missing.length) return this.notice('缺少面板：' + team.missing.join('、') + '，请先更新面板。')
    if (team.unknown.length) return this.notice(team.unknown.join('、'))

    const issue = engineIssue()
    if (issue) throw new Error(issue)

    // ── 优化手法：KQM 套用 → 变异搜索（全程真实仿真，零 LLM token）──
    //   #队伍伤害 桑多涅,奥黛塔,八重神子,七七 优化手法
    //   #队伍伤害 … 优化=6     每代变异数（默认 4，越大越慢越细）
    if (wantOpt) {
      const names = specs.map(s => s.name)
      const { toGcsimChar } = await import('./model/config.js')
      const ids = names.map(n => { try { return toGcsimChar(n) } catch { return null } })
      if (ids.some(x => !x)) throw new Error('优化手法缺少角色映射：' + names.filter((_, i) => !ids[i]).join('、'))
      const { members: loaded } = team
      const ctx = await buildCtx(uid, loaded)
      const calcable = ctx.members
      if (!calcable.length) {
        await this.notice('没有可计算的角色')
        return true
      }
      const perGen = opt.optimize
      await this.notice([
        `开始搜索最优手法（${names.join(' / ')}）`,
        '① 本 UID 实测最优轴 → ② 在最优基础上做帧数据驱动的变异搜索',
        `预算：每代 ${perGen} 个变异 × 最多 4 代，全程真实 gcsim 仿真`,
      ].join('\n'))
      const optLog = []
      try {
        const ropt = await import('./model/rotation-optimize.js')
        const { runGcsimAxis } = await import('./model/axis-gcsim.js')
        // 候选收集：先用本 UID 实跑出的最优轴作种子，KQM 仅在显式开启时作为额外选择
        const localSeedRun = await runGcsimAxis({ ...axisEnvironment(), calcable, enemyLv, duration: opt.duration ?? null,
          iterations: 30, startEnergy: opt.startEnergy, ignoreBurstEnergy: opt.ignoreBurstEnergy, useKqm: false })
        const localSeed = localSeedRun.ok && localSeedRun.rotationBody
          ? { script: localSeedRun.rotationBody, desc: localSeedRun.rotationText || '本 UID 实测最优轴', duration: localSeedRun.durationSec }
          : null
        const cands = await ropt.collectCandidates({ gcsimIds: ids, useKqm: !!opt.useKqm, localSeed,
          log: m => { optLog.push(m); logger.debug?.(`[手法优化] ${m}`) } })
        if (!cands.length) throw new Error(localSeedRun.reason || '没有可用的初始手法')
        // 实跑入口：搜索期低迭代（快），返回 DPS（总伤/dur 消除轴长差异）
        // duration 口径：用户显式给的轴长 > KQM 条目自己的实测时长（脚本自带的
        // for 循环轮数要跑满，否则 exe 默认 90s 会截断 KQM 的 126s 六轮轴）
        const candDur = new Map(cands.map(c => [c.script, c.kqmDuration || null]))
        let lastFailure = ''
        const rejected = reason => {
          lastFailure = reason || '没有有效的模拟结果'
          return { ok: false, reason: lastFailure }
        }
        const evaluate = async (script, iters, durOverride = undefined) => {
          try {
            const dur = durOverride !== undefined ? durOverride : (opt.duration ?? candDur.get(script) ?? null)
            const g = await runGcsimAxis({
              ...axisEnvironment(), calcable,
              rotation: { rawScript: script, summary: '优化候选', durationSec: candDur.get(script) ?? null },
              enemyLv,
              iterations: iters || 30,
              duration: dur,
              startEnergy: opt.startEnergy,
              ignoreBurstEnergy: opt.ignoreBurstEnergy,
              useKqm: false,
            })
            if (!g.ok || !(g.dps > 0)) return rejected(g.reason)
            return { ok: true, dps: g.dps || 0, total: g.total, durationSec: g.durationSec }
          } catch (err) {
            return rejected(err.message)
          }
        }
        // 种子评估（先跑一遍拿基准）
        const seeds = []
        const seedMeta = []
        for (const c of cands.slice(0, 5)) {
          const r = await evaluate(c.script, 30)
          optLog.push(`${c.source} ${c.id ? c.id.slice(0, 14) : ''} → ${r.ok ? `DPS ${Math.round(r.dps).toLocaleString()}` : `失败：${String(r.reason || '').slice(0, 50)}`}`)
          if (r.ok) { seeds.push(c.script); seedMeta.push({ source: c.source, id: c.id, script: c.script, dps: r.dps, dur: opt.duration ?? c.kqmDuration ?? null }) }
        }
        if (!seeds.length) throw new Error('候选手法全部失败：' + (lastFailure || optLog.slice(-3).join('；')))
        // 种子按实测 DPS 排序（searchMutations 内部也会评估，这里排个序让日志更直观）
        seedMeta.sort((a, b) => b.dps - a.dps)
        seeds.length = 0
        for (const s of seedMeta) seeds.push(s.script)
        // 变异搜索（种子按 DPS 排序后的脚本列表；变异用的 duration 由 evaluate
        // 内部按 candDur 映射——变异体源自种子脚本文本，取不到映射时回退种子时长）
        const { best, seedBest: searchSeedBest, history } = await ropt.searchMutations({
          seeds,
          evaluate,
          // 每条 KQM 种子可能有不同实测轴长；把种子自己的长度传进搜索，
          // 后续循环轮数变异才可同比例调整 duration，而不是意外回到引擎默认 90s。
          durationForSeed: script => opt.duration ?? candDur.get(script) ?? null,
          scaleLoopDuration: opt.duration == null,
          generations: 4,
          perGen,
          simIters: 30,
          log: m => { optLog.push(m); logger.debug?.(`[手法优化] ${m}`) },
        })
        // 搜索只产生候选，高迭代复验失败或退步时不覆盖原轴。
        const finalIterations = Math.max(100, opt.iterations)
        const { winner, baseline, compared: finalCompared } = await ropt.confirmWinner(best, searchSeedBest, evaluate, finalIterations)
        if (!winner) throw new Error('手法复验失败：' + (lastFailure || '没有有效结果'))
        const seedBestDps = baseline?.dps || 0
        const winnerDps = winner.dps
        let saved = ''
        const saveName = `OPT-${names.join('')}`.slice(0, 40)
        try {
          saveRotation(saveName, [
            `# 优化手法 · ${names.join(' / ')}`,
            winner.dur != null ? `# duration: ${Number(winner.dur.toFixed(2))}` : '',
            `# 搜索：${seedMeta.length} 个种子 → ${history.length} 代变异，${history.reduce((s, h) => s + h.tries, 0)} 个变体实测`,
            '',
            winner.script,
          ].join('\n'))
          saved = saveName
        } catch (err) { logger.warn?.(`[队伍伤害] 优化脚本保存失败: ${err.message}`) }
        const gainTxt = finalCompared && seedBestDps > 0
          ? `变异提升：${((winnerDps / seedBestDps - 1) * 100).toFixed(1)}%（同 ${finalIterations} 次复验：种子 ${Math.round(seedBestDps).toLocaleString()} → ${Math.round(winnerDps).toLocaleString()}）`
          : `部分候选复验未通过；有效手法 DPS ${Math.round(winnerDps).toLocaleString()}，提升幅度不确认`
        await this.notice([
          `✓ 手法复验完成（DPS ${Math.round(winnerDps).toLocaleString()}）`,
          gainTxt,
          `种子：${seedMeta.map(s => `${s.source}${s.id ? `(${s.id.slice(0, 12)})` : ''} ${Math.round(s.dps).toLocaleString()}`).join('；')}`,
          history.length ? `搜索过程（${searchSeedBest?.dps ? '相对30次种子基准' : 'DPS'}）：${history.map(h => `第${h.gen}代${h.bestDps ? (searchSeedBest?.dps ? `+${((h.bestDps / searchSeedBest.dps - 1) * 100).toFixed(1)}%` : Math.round(h.bestDps).toLocaleString()) : '平'}`).join(' → ')}` : '未进入变异代',
          saved ? `已存为脚本「${saved}」：#队伍伤害 ${names.join(',')} 脚本${saved}` : '',
        ].filter(Boolean).join('\n'))
        rotation = { rawScript: winner.script, summary: finalCompared && seedBestDps > 0 ? `优化手法（+${((winnerDps / seedBestDps - 1) * 100).toFixed(1)}%）` : '优化手法（复验未确认）', durationSec: winner.dur ?? null }
        if (!opt.explicitDuration) opt.duration = winner.dur ?? null
      } catch (err) {
        return this.reportError('优化手法', err, names)
      }
      // 落到下面的完整计算（rotation 已指向最优/种子脚本）
    }

    // ── AI 生成手法：搜索资料 → 提炼动作序列 → 实跑校验（失败自动修）──
    // 2026-12-16 改为 KQM 优先：先去 KQM Sim Database 套用社区已调好、
    // 有 100 迭代实测数字的手法（零 token、零搜索成本，成功率最高）；
    // KQM 没有这支队伍（或脚本跑不通）才回落到 搜索+LLM 生成。
    if (wantAI) {
      const aiCfg = CONFIG.ai || {}
      const names = specs.map(s => s.name)
      const { toGcsimChar } = await import('./model/config.js')
      const ids = names.map(n => { try { return toGcsimChar(n) } catch { return null } })
      if (ids.some(x => !x)) throw new Error('AI 手法缺少角色映射：' + names.filter((_, i) => !ids[i]).join('、'))
      const { members: loaded } = team
      const ctx = await buildCtx(uid, loaded)
      const calcable = ctx.members
      if (!calcable.length) {
        await this.notice('没有可计算的角色')
        return true
      }

      // ① 选择「社区」时先查在线手法，否则直接走 AI
      let kqmHit = null
      let kqmNote = ''
      if (opt.useKqm) {
        try {
          const ropt = await import('./model/rotation-optimize.js')
          const cands = await ropt.collectCandidates({ gcsimIds: ids, useKqm: true, log: m => logger.debug?.(`[队伍整轴] KQM: ${m}`) })
          const exactOnly = cands.filter(c => /整队精确/.test(c.source))
          await this.notice(`正在检索社区手法库（${names.join(' / ')}）…`)
          for (const c of exactOnly) {
            const { runGcsimAxis } = await import('./model/axis-gcsim.js')
            const g = await runGcsimAxis({
              ...axisEnvironment(), calcable,
              rotation: { rawScript: c.script, summary: `社区 ${c.id?.slice(0, 14)}`, durationSec: c.kqmDuration ?? null },
              enemyLv,
              iterations: 50,
              duration: opt.explicitDuration ? opt.duration : (aiCfg.duration || null),
              startEnergy: opt.startEnergy, ignoreBurstEnergy: opt.ignoreBurstEnergy,
            })
            if (g.ok) { kqmHit = { cand: c, result: g }; break }
            kqmNote = `（${c.id?.slice(0, 14)} 实跑失败：${String(g.reason || '').slice(0, 60)}）`
          }
        } catch (err) {
          kqmNote = `（社区手法检索失败：${err.message}）`
        }
      }

      if (kqmHit) {
        const saveName = `KQM-${names.join('')}`.slice(0, 40)
        let saved = ''
        try {
          saveRotation(saveName, [
            `# KQM 手法套用 · ${names.join(' / ')}`,
            `# 来源：${kqmHit.cand.id}`,
            `# KQM 库基准总伤：${Math.round(kqmHit.cand.kqmTotal || 0).toLocaleString()}（他们的面板）`,
            '',
            kqmHit.cand.script,
          ].filter(Boolean).join('\n'))
          saved = saveName
        } catch (err) { logger.warn?.(`[队伍伤害] KQM 脚本保存失败: ${err.message}`) }
        await this.notice([
          `✓ 已从社区手法库套用现成手法${kqmNote}`,
          formatRotationDisplay(kqmHit.cand.desc),
          '社区原面板总伤：' + fmtInt(kqmHit.cand.kqmTotal),
          '本 UID 实测总伤：' + fmtInt(kqmHit.result.total) + ' / DPS ' + fmtInt(kqmHit.result.dps),
          saved ? `已存为脚本「${saved}」，可直接：#队伍伤害 ${names.join(',')} 脚本${saved}` : '',
          `想在此基础上找更优轴：#队伍伤害 ${names.join(',')} 优化手法`,
        ].filter(Boolean).join('\n'))
        rotation = { rawScript: kqmHit.cand.script, summary: `社区手法（${kqmHit.cand.id?.slice(0, 14)}）`, durationSec: kqmHit.cand.kqmDuration ?? null }
        if (!opt.explicitDuration) opt.duration = null
        return this.axisResult({ uid, specs, enemyLv, rotation, team, opts: opt })
      }

      // ② KQM 没有现成手法 → 回落搜索 + LLM 生成（原流程）
      if (!aiCfg.enabled) {
        await this.notice([
          opt.useKqm ? `社区手法库没有这支队伍的现成手法${kqmNote}` : '直接发送队伍名称即可本地排轴。',
          'AI 手法生成未启用（锅巴 → 整轴计算 → AI 手法生成）',
          '也可以直接给显式手法：#队伍伤害 桑多涅:重击x2+E+Q, 奥黛塔:E+Q+EE',
        ].join('\n'))
        return true
      }
      if (!aiCfg.tavilyKeys?.length || !aiCfg.llmUrl || !aiCfg.llmKey) {
        await this.notice([
          opt.useKqm ? `社区手法库没有这支队伍的现成手法${kqmNote}` : '直接发送队伍名称即可本地排轴。',
          'AI 手法生成缺少配置：需要 Tavily key 与 LLM 端点（锅巴 → 整轴计算）',
        ].join('\n'))
        return true
      }
      await this.notice(`${opt.useKqm ? `社区手法库无现成手法${kqmNote}，改用 AI 生成` : 'AI 生成'}（搜索 + 校验，约 20-40 秒）\n${names.join(' / ')}`)
      const progress = []
      let aiRes
      try {
        const ai = await import('./model/rotation-ai.js')
        const { rotationOf, actionDuration, effectiveDpsOf } = await import('./model/rotations.js')
        const frames = loadFrames()
        const mainZh = effectiveDpsOf(names) || names.find(n => rotationOf(n).role === 'dps') || names[names.length - 1]
        const mainRot = rotationOf(mainZh)
        const holdSec = Number(mainRot.hold) || 0
        // 主 C 一个完整循环的耗时与动作数（用 loop 整段算，不能用单动作平均：
        // 雷神 4A重3A 是 8 个动作 / 5.75s，单动作平均会低估重击耗时）
        const loopActs = String(mainRot.loop || '').split(/[,，+]/).map(x => x.trim()).filter(Boolean)
        const loopSec = loopActs.reduce((s, a) => s + actionDuration(frames, mainZh, a), 0)
        const loopCnt = Math.max(1, loopActs.length)
        const unitSec = loopSec > 0 && loopCnt > 0 ? loopSec / loopCnt : 0
        aiRes = await ai.generateAndVerify({
          charNames: names,
          gcsimIds: ids,
          searchCfg: { keys: aiCfg.tavilyKeys, depth: aiCfg.tavilyDepth || 'advanced', topic: aiCfg.tavilyTopic || 'general' },
          llmCfg: { url: aiCfg.llmUrl, key: aiCfg.llmKey, model: aiCfg.llmModel, timeout: aiCfg.llmTimeout || 60000 },
          extraHint: aiCfg.hint || '',
          repairs: aiCfg.repairs ?? 2,
          log: m => { progress.push(m); logger.debug?.(`[队伍整轴] AI: ${m}`) },
          mainDps: ids[names.indexOf(mainZh)],
          holdSec,
          unitSec,
          loopPattern: mainRot.loop || '',
          loopSec,
          loopCnt,
          runner: async (script) => {
            const { runGcsimAxis } = await import('./model/axis-gcsim.js')
            const g = await runGcsimAxis({
              ...axisEnvironment(), calcable,
              rotation: { rawScript: script, summary: 'AI 生成', durationSec: aiCfg.duration || null },
              enemyLv,
              iterations: 30,
              duration: opt.explicitDuration ? opt.duration : (aiCfg.duration || null),
              startEnergy: opt.startEnergy, ignoreBurstEnergy: opt.ignoreBurstEnergy,
              dualCaliber: false,
            })
            return { ok: g.ok, reason: g.reason, total: g.total }
          },
        })
      } catch (err) {
        return this.reportError('AI 手法', err, names)
      }

      if (!aiRes.ok) {
        const reasons = aiRes.attempts?.filter(a => !a.ok).map(a => a.reason) || []
        throw new Error([aiRes.error || 'AI 手法生成失败', ...reasons].join('；'))
      }

      // 成功：存成可复用脚本 + 用它的脚本跑完整计算
      const saveName = `AI-${names.join('')}`.slice(0, 40)
      let saved = ''
      try {
        saveRotation(saveName, [
          `# AI 生成 · ${names.join(' / ')}`,
          `# 资料：${(aiRes.sources || []).slice(0, 5).map(s => s.url).join(' ')}`,
          `# 理由：${aiRes.reasoning || ''}`,
          aiRes.durationSec ? `# duration: ${aiRes.durationSec}` : '',
          '',
          aiRes.script,
        ].filter(Boolean).join('\n'))
        saved = saveName
      } catch (err) { logger.warn?.(`[队伍伤害] AI 手法脚本保存失败: ${err.message}`) }

      // 用到的资料：LLM 只返回资料序号，映射成「[序号] 标题」再发群，
      // 不再把原始 JSON.stringify(usedSources) 直接糊到消息里
      const usedSourcesText = (aiRes.usedSources || [])
        .map(x => {
          const hit = (aiRes.sources || []).find(s => s.no === x || s.no === Number(x))
          return hit ? `[${hit.no}] ${hit.title || hit.url || ''}`.trim() : String(x)
        })
        .filter(Boolean)
        .slice(0, 5)
        .join('；')

      await this.notice([
        `AI 手法（${aiRes.confidence}）已生成并通过实跑校验`,
        aiRes.reasoning ? `理由：${aiRes.reasoning}` : '',
        aiRes.padded ? '已自动补齐站场主 C 的输出循环（模型原本只写了一次）' : '',
        `校验：${aiRes.attempts.map(a => `第${a.round}次 ${a.ok ? '✓' : '✗'}`).join(' ')}${aiRes.repairsUsed ? `（自动修 ${aiRes.repairsUsed} 次）` : ''}`,
        `资料：${aiRes.searchedCount} 条${usedSourcesText ? `，用到 ${usedSourcesText}` : ''}`,
        progress.length ? `过程：${progress.slice(-3).join(' → ')}` : '',
        saved ? `已存为脚本「${saved}」，之后可直接：#队伍伤害 ${names.join(',')} 脚本${saved}` : '',
        formatRotationDisplay(aiRes.script),
      ].filter(Boolean).join('\n'))

      // 用生成的脚本跑完整卡片
      rotation = { rawScript: aiRes.script, summary: `AI 生成（${aiRes.confidence}）`, durationSec: aiRes.durationSec }
      if (!opt.explicitDuration) opt.duration = null
    }

    return this.axisResult({ uid, specs, enemyLv, rotation, team, opts: opt })
  }

  async axisResult (args) {
    try {
      const result = await runAxisAuto(args)
      return await this.sendCard('team-damage-axis', buildAxisView(result))
    } catch (err) {
      return this.reportError('队伍伤害', err, args.team?.members?.map(m => m.char.name))
    }
  }

  /* ==================== AI 面板养成评价（原 miao-ai-rate） ==================== */

  rate () { return this.runCommand('角色评价', this.doRate) }

  async doRate () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const cfg = rateCfg()
    if (cfg.enabled === false) return false

    const charName = String(this.e.msg).replace(/^\s*#角色评价\s*/, '').trim()
    if (!charName) return this.help()

    const cdKey = `Yz:ai-rate:cd:${this.e.user_id}`
    if (cfg.cooldown > 0 && await redis.get(cdKey)) {
      await this.notice(`评价冷却中，${cfg.cooldown} 秒后再试`)
      return true
    }
    if (!cfg.llmUrl || !(cfg.llmKey || process.env.MIAO_RATE_LLM_KEY)) {
      await this.notice('未配置评价接口：锅巴 → AI 面板评价 → 接口地址 / 模型 / Key')
      return true
    }
    if (cfg.cooldown > 0) await redis.set(cdKey, '1', { EX: cfg.cooldown })

    // 1) 当前绑定 UID（与 miao 同源）
    const uid = await resolveUid(this.e)
    if (!/^(18|[1-9])[0-9]{8}$/.test(uid)) {
      await this.notice('未绑定 UID：请先发送 #绑定UID 绑定，或发送 #uid 查看当前绑定')
      return true
    }

    // 2) 该 UID 下取角色面板；没有就明确报找不到（不做跨 UID 兜底）
    const { getAvatar, evaluate, buildCardData } = await import('./model/rate.js')
    const found = await getAvatar(uid, charName)
    if (found.error) { await this.notice(found.error); return true }
    const av = found.av
    if (!av?.artis) {
      await this.notice(`当前绑定 UID ${uid} 里找不到「${charName}」的面板数据\n若该角色在别的号上，请发送 #uid 切换到对应 UID 后再评价`)
      return true
    }

    await this.notice(`正在分析 ${av.name} 的面板（UID ${uid}）…`)

    const ret = await evaluate(uid, charName)
    if (ret.error) throw new Error(ret.error)
    const data = await buildCardData(ret.panel, ret.review, cfg.llmModel, ret.sim)
    return this.sendCard('rate/rate', { ...data, saveId: 'rate-' + ret.panel.uid + '-' + ret.panel.name + '-' + Date.now() })
  }
}

/** 供离线验证，避免向云崽加载器额外导出类。 */
export const __internals = {
  CONFIG, parseTeamInput, parseMemberMods, loadTeamMembers, buildCtx,
  buildVariantAvatar, runAxisAuto, buildAxisView,
  parseAxisOptions: text => readAxisArgs(text, CONFIG.axis).opt,
  stripAxisOptions: text => readAxisArgs(text, CONFIG.axis).body,
  parseRotationSpec,
}
