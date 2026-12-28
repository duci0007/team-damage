/**
 * team-damage · 原神队伍伤害本地计算插件
 *
 * 不依赖提瓦特小助手 / 任何小程序接口，全部在本地算。
 *
 * ── 为什么有它 ─────────────────────────────────────────────
 * TD-plugin / xhh-TL 的「队伍伤害」都只是把面板打包发给 api.lelaer.com
 * （提瓦特小助手小程序后端），服务端更新不及时或异常时整条链路就废。
 * 本插件完全用 miao-plugin 自带的本地伤害引擎算：
 *   - 面板：miao 的角色面板缓存（需先 #更新面板），缺谁提示谁
 *   - 乘区/反应/防御/减抗：miao models/dmg 引擎。与 miao 单体「#xx伤害」同源，
 *     同一规则同一口径；本插件只是用子类覆盖 getBuffs / getCalcRule
 *   - 队伍增益：内建注册表（元素共鸣 + 支援角色技能/武器/套装）。数值全部用
 *     支援角色的**真实面板与当前天赋等级**现算，不写死快照
 *
 * ── 命令 ────────────────────────────────────────────────
 *   #队伍伤害帮助                                  总帮助
 *   #队伍伤害 胡桃,钟离,夜兰,行秋 轴长120           自动排轴并计算队伍 DPS
 *   #队伍伤害 胡桃换护魔换4魔女换天赋101010换烟菲头,钟离,夜兰,行秋
 *   #角色评价 胡桃                                AI 面板养成评价
 *
 * ── 依赖与安装 ────────────────────────────────────────────
 *   miao-plugin（面板缓存 + 伤害引擎 + meta 数据），缺失时本插件自动不生效；
 *   安装：把整个 plugins/team-damage/ 目录拷进 Yunzai 的 plugins/ 即可，
 *   无需额外 npm 依赖（lodash / puppeteer 用根目录的）。
 *
 */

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
  loadMoveData, lookupMove,
} from './model/rotation.js'
import { ELEM_ZH as EL_ZH, REACTION_ZH } from './model/element.js'
import {
  EXTRA_DETAILS, AXIS_ACTIONS, AXIS_STATE_LABELS,
  filterBuffsByState, parseRotationSpec, actionsOf, genericActionRows, localActionName, explicitTimeline,
} from './model/axis.js'
import { buildAutoRotation, actionDuration } from './model/rotations.js'
import { buildScheduler, isScheduledBuff } from './model/buffs.js'
import { collectTalentVals } from './model/mechanics.js'
import { abilityZh } from './model/ability-zh.js'
import { DEFAULT_CONFIG } from './model/defaults.js'
import { readConfig as loadConfig, onConfigSaved } from './model/plugin-config.js'
import { configureEngine, engineIssue, engineStatus } from './model/gcsim-engine.js'
import { formatRotationDisplay } from './model/rotation-display.js'
import { CHAR_MAP } from './model/config.js'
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

/**
 * miao-plugin 是本插件的数据与引擎来源（面板缓存 / 伤害引擎 / meta 数据）。
 * 做成可选依赖：缺失时在面板类指令里图片提示，不报加载错误，
 * 这样插件包可以独立分发、装到没装 miao 的机器上也不会崩。
 */
const MIAO_DIR = path.join(PLUGIN_ROOT, '..', 'miao-plugin')
const hasMiao = fs.existsSync(path.join(MIAO_DIR, 'models', 'index.js'))

const _miao = hasMiao
  ? {
      models: await import(pathToFileURL(path.join(MIAO_DIR, 'models', 'index.js')).href),
      ProfileDmg: (await import(pathToFileURL(path.join(MIAO_DIR, 'models', 'ProfileDmg.js')).href)).default,
      DmgBuffs: (await import(pathToFileURL(path.join(MIAO_DIR, 'models', 'dmg', 'DmgBuffs.js')).href)).default,
      Data: (await import(pathToFileURL(path.join(MIAO_DIR, 'components', 'index.js')).href)).Data,
    }
  : null

let recommending = false
const { Character, Player, Weapon, User, ArtifactSet } = _miao?.models || {}
const Avatar = _miao?.models?.Avatar
const ProfileDmg = _miao?.ProfileDmg || class {}
const DmgBuffs = _miao?.DmgBuffs || { getBuffs: (p, b = []) => b }
const Data = _miao?.Data || {}

const CONFIG = loadConfig()
configureEngine(CONFIG.gcsim)
// 评价模块的运行配置与本插件同一份 config.json（rate 段），加载即注入
configureRate({ ...CONFIG.rate, enabled: CONFIG.rate?.enabled !== false })

/** 异步准备当前选定的后端。强制 WASM 时不下载用不上的原生程序。 */
let downloading = null
let downloadFailed = false
function prepareEngine () {
  if (!CONFIG.enabled || CONFIG.axis.engine === 'miao') return
  const st = engineStatus()
  if (st.active !== 'none') {
    logger.info('[队伍伤害] gcsim 引擎就绪：' + [st.active, st.version].filter(Boolean).join(' '))
    return
  }
  const { autoDownload, downloadUrl } = CONFIG.gcsim
  if (st.prefer === 'wasm' || !autoDownload) {
    logger.warn('[队伍伤害] ' + engineIssue())
    return
  }
  if (downloading) return
  downloadFailed = false
  logger.info('[队伍伤害] 后台下载 gcsim 引擎中…')
  downloading = import('./model/gcsim-fetch.js').then(async mod => {
    const r = await mod.ensureBinary({ customUrl: downloadUrl || '' })
    if (!r.ok) throw new Error(r.reason + '\n' + mod.manualHint())
    logger.info('[队伍伤害] gcsim 下载及校验完成')
  }).catch(err => {
    downloadFailed = true
    logger.error('[队伍伤害] gcsim 下载失败：' + err.message)
  }).finally(() => { downloading = null })
}
prepareEngine()

/**
 * 热重载配置（Guoba 面板保存后调用）。
 * 只替换 CONFIG 对象内容、保持引用不变；priority/rule 在插件构造时已固化，
 * 改 priority 仍需重载 Yunzai 才生效。
 */
// 必须是箭头函数：普通函数带 .prototype，会被 Yunzai/TRSS 加载器当成插件类去 new，
// 而此处 new 出来的对象是 CONFIG（无 task 字段），导致 collectTask 读 undefined.cron 抛错。
// 箭头函数无 .prototype，加载器会跳过；Guoba 面板通过 mod.reloadConfig?.() 调用不受影响。
export const reloadConfig = () => {
  const fresh = loadConfig()
  for (const k of Object.keys(CONFIG)) {
    if (!(k in fresh)) delete CONFIG[k]
  }
  Object.assign(CONFIG, fresh)
  configureRate(CONFIG.rate || {})
  configureEngine(CONFIG.gcsim)
  prepareEngine()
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

/** '12,345.6' / 12345.6 → number；无法解析返回 NaN */
function parseNum (v) {
  if (typeof v === 'number') return v
  const n = parseFloat(String(v ?? '').replace(/,/g, ''))
  return Number.isFinite(n) ? n : NaN
}
const fmtInt = n => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '-')
const fmtShort = n => {
  if (!Number.isFinite(n)) return '-'
  if (n >= 1e8) return (n / 1e8).toFixed(2) + '亿'
  if (n >= 1e4) return (n / 1e4).toFixed(1) + '万'
  return fmtInt(n)
}
const clamp = (n, a, b) => Math.min(Math.max(n, a), b)

/* ============================ 计算核心 ============================ */

/**
 * 在 miao 的 ProfileDmg 上只做两件事：
 *   1. getCalcRule() 固定用与队伍无关的 calc.js（见 loadCalcRule 注释，避免双重计数）
 *   2. getBuffs() 把本插件算出的队伍增益拼进 buff 列表
 * 其余（乘区/反应/防御区/抗性区）全部沿用引擎原实现，保证与 #xx伤害 同口径。
 */
class TeamProfileDmg extends ProfileDmg {
  constructor (ds, game, teamBuffs = [], rule = null) {
    super(ds, game)
    this._teamBuffs = lodash.filter(teamBuffs, b => !!b)
    this._rule = rule
  }

  async getCalcRule () {
    if (this._rule) return this._rule
    return loadCalcRule(this.char)
  }

  getBuffs (buffs) {
    const merged = DmgBuffs.getBuffs(this.profile, [...this._teamBuffs, ...(buffs || [])], this.game)
    if (!CONFIG.dummyEnemyFullHp) return merged
    // 木桩/测试敌人永远满血：「命中生命值低于X%的敌人」类条件增益不可触发（狼末残血加攻等）。
    // 只过滤以【敌人】血量条件的效果；角色自身血量条件（护摩之杖、铁影阔剑）不受影响。
    return merged.filter(b => !/生命值?低于(或等于)?\s*\d+%\s*的敌人|敌人.{0,10}生命值?低于/.test(String(b?.title || '')))
  }
}

/** 取角色天赋数值表当前等级的值（等级含命座加成，如班尼特C5后Q=13级） */
function talentVal (sup, skill, key) {
  const table = sup.char?.detail?.talentData?.[skill]?.[key]
  if (!Array.isArray(table) || !table.length) return null
  const lv = (sup.talent?.[skill]?.level) || 1
  return table[clamp(lv, 1, table.length) - 1]
}

const MIAO_META = path.join(MIAO_DIR, 'resources', 'meta-gs')

/**
 * 载入角色的伤害规则，固定优先 calc_user > calc > calc_auto。
 *
 * 关键：**不能走 miao 的 CharCfg.getCalcRule**。它会在用户开启 miao 的
 * 「组队加成伤害(teamCalc)」时改用 calc_auto.js —— 那里面写死了「班尼特给1202攻击」
 * 这类固定队友增益，和我们自己按真实面板现算的队伍增益会重复计数。
 * 这里一律优先与队伍无关的 calc.js，队伍增益全部由本插件注入。
 */
async function loadCalcRule (char) {
  const charName = char.isTraveler ? `旅行者/${char.elem}` : char.name
  let sum = null
  for (const file of ['calc_user', 'calc', 'calc_auto']) {
    const abs = path.join(MIAO_META, 'character', charName, `${file}.js`)
    if (!fs.existsSync(abs)) continue
    try {
      const m = await import(pathToFileURL(abs).href)
      if (m && m.details) { sum = { m, createdBy: file }; break }
    } catch (err) {
      logger.warn?.(`[队伍伤害] 载入 ${charName}/${file}.js 失败：${err.message}`)
    }
  }
  if (!sum) return null
  const m = sum.m
  return {
    createdBy: sum.createdBy,
    details: m.details || false,
    buffs: m.buffs || [],
    defParams: m.defParams || {},
    defDmgIdx: m.defDmgIdx || -1,
    defDmgKey: m.defDmgKey || '',
    mainAttr: m.mainAttr || 'atk,cpct,cdmg',
    enemyName: m.enemyName || '小宝',
  }
}

/** 武器被动数值表（affixData.datas），取不到返回 null */
function weaponAffixDatas (name) {
  const w = Weapon.get(name, 'gs')
  return w?.detail?.affixData?.datas || w?.affixData?.datas || null
}

/* ===================== 队伍增益注册表（支援角色技能） ===================== */
/**
 * 结构：角色名 → fn(sup, target, ctx) => buff[]
 * sup / target 都是 ctx.members 里的成员对象；数值一律由 sup 的真实面板现算。
 * 条件（如 C6、队伍元素构成）在 JS 里判断，不用 buff.cons —— 引擎的 buff.cons
 * 是按【目标】命座门槛过滤的，拿来表达施放者命座会错。
 */
const ROLE_TEAM_BUFFS = {
  // 攻击力直给
  班尼特: (sup, target) => {
    const ratio = talentVal(sup, 'q', '攻击力加成比例')
    if (!ratio) return []
    const pct = ratio + (sup.cons >= 1 ? 20 : 0)
    const atkPlus = (sup.attr.atkBase || 0) * pct / 100
    const out = [{
      title: `班尼特Q（${sup.talent?.q?.level || 1}级${sup.cons >= 1 ? '，1命+20%' : ''}）：攻击力提升[atkPlus]`,
      data: { atkPlus },
    }]
    if (sup.cons >= 6 && target.elemZh === '火') {
      out.push({ title: '班尼特6命：获得[dmg]%火元素伤害加成', data: { dmg: 15 } })
    }
    return out
  },
  九条裟罗: (sup, target) => {
    const ratio = talentVal(sup, 'e', '攻击力加成比例')
    if (!ratio) return []
    const out = [{
      title: `九条裟罗E（${sup.talent?.e?.level || 1}级）：攻击力提升[atkPlus]`,
      data: { atkPlus: (sup.attr.atkBase || 0) * ratio / 100 },
    }]
    if (sup.cons >= 6 && target.elemZh === '雷') {
      out.push({ title: '九条裟罗6命：雷元素伤害爆伤提升[cdmg]%', data: { cdmg: 60 } })
    }
    return out
  },
  // 增伤/易伤
  莫娜: (sup) => {
    const v = talentVal(sup, 'q', '伤害加成')
    if (!v) return []
    return [{ title: `莫娜Q星异（${sup.talent?.q?.level || 1}级）：受到伤害提升[dmg]%`, data: { dmg: v } }]
  },
  夜兰: () => [{ title: '夜兰被动（按平均20层）：造成伤害提升[dmg]%', data: { dmg: 35 } }],
  芙宁娜: (sup) => {
    const r = talentVal(sup, 'q', '气氛值转化提升伤害比例')
    if (!r) return []
    const stacks = sup.cons >= 1 ? 400 : 300
    return [{
      title: `芙宁娜Q（${stacks}气氛值）：造成伤害提升[dmg]%`,
      data: { dmg: r * stacks },
    }]
  },
  枫原万叶: (sup) => {
    const out = []
    const m = sup.attr.mastery || 0
    if (m > 0) out.push({ title: `万叶风物之诗咏（${Math.round(m)}精通）：获得[dmg]%对应元素伤害加成`, data: { dmg: m * 0.04 } })
    if (sup.cons >= 2) out.push({ title: '万叶2命：元素精通提升[mastery]点', data: { mastery: 200 } })
    return out
  },
  砂糖: (sup) => {
    const out = []
    const m = sup.attr.mastery || 0
    const bonus = 50 + m * 0.2
    out.push({ title: `砂糖（触媒置换+小小的慧风，${Math.round(m)}精通）：元素精通提升[mastery]点`, data: { mastery: bonus } })
    if (sup.cons >= 6) out.push({ title: '砂糖6命：获得[dmg]%元素伤害加成（按单色转化）', data: { dmg: 20 } })
    return out
  },
  纳西妲: (sup, target, ctx) => {
    const maxM = Math.max(0, ...ctx.members.map(x => parseNum(x.attr?.mastery) || 0))
    const bonus = Math.min(250, maxM * 0.25)
    return [{ title: `纳西妲Q净善摄受明论（全队最高精通${Math.round(maxM)}）：元素精通提升[mastery]点`, data: { mastery: bonus } }]
  },
  珐露珊: (sup, target) => {
    if (target.elemZh !== '风') return []
    const out = []
    const v = talentVal(sup, 'q', '风元素伤害加成')
    if (v) out.push({ title: `珐露珊Q祈风之赐（${sup.talent?.q?.level || 1}级）：风元素伤害提升[dmg]%`, data: { dmg: v } })
    out.push({ title: '珐露珊诡风之祸：风元素抗性降低[kx]%', data: { kx: 30 } })
    if (sup.cons >= 6) out.push({ title: '珐露珊6命：风元素伤害爆伤提升[cdmg]%', data: { cdmg: 40 } })
    return out
  },
  希诺宁: (sup) => {
    const v = talentVal(sup, 'e', '元素抗性降低')
    if (!v) return []
    return [{ title: `希诺宁E源音采样（${sup.talent?.e?.level || 1}级）：对应元素抗性降低[kx]%`, data: { kx: v } }]
  },
  茜特菈莉: (sup, target) => {
    if (!['冰', '水', '火', '雷'].includes(target.elemZh)) return []
    const kx = sup.cons >= 2 ? 40 : 20
    return [{ title: `茜特菈莉五重天的寒雨${sup.cons >= 2 ? '（2命+20%）' : ''}：敌人抗性降低[kx]%（需冻结/融化）`, data: { kx } }]
  },
  // 减抗
  钟离: () => [{ title: '钟离玉璋护盾：附近敌人全元素抗性降低[kx]%', data: { kx: 20 } }],
  行秋: (sup, target) => {
    if (sup.cons < 2 || target.elemZh !== '水') return []
    return [{ title: '行秋2命：水元素抗性降低[kx]%', data: { kx: 15 } }]
  },
  北斗: (sup, target) => {
    if (sup.cons < 6 || target.elemZh !== '雷') return []
    return [{ title: '北斗6命：雷元素抗性降低[kx]%', data: { kx: 15 } }]
  },
  // 生命/防御/精通类
  云堇: (sup, target, ctx) => {
    const q = talentVal(sup, 'q', '伤害值提升')
    if (!q) return []
    const distinct = new Set(ctx.members.map(m => m.elemZh)).size
    const passive = [2.5, 5, 7.5, 11.5][clamp(distinct - 1, 0, 3)]
    const aPlus = (sup.attr.def || 0) * (q + passive) / 100
    return [{ title: `云堇Q飞云旗阵（${distinct}元素，${sup.talent?.q?.level || 1}级）：普攻伤害值提升[aPlus]`, data: { aPlus } }]
  },
  申鹤: (sup, target) => {
    if (target.elemZh !== '冰') return []
    const v = talentVal(sup, 'e', '伤害值提升')
    if (!v) return []
    const plus = (sup.attr.atk || 0) * v / 100
    return [{
      title: `申鹤冰翎（${sup.talent?.e?.level || 1}级）：冰元素伤害值提升[ePlus]`,
      data: { aPlus: plus, a2Plus: plus, a3Plus: plus, ePlus: plus, qPlus: plus },
    }]
  },
  五郎: (sup, target, ctx) => {
    const geoCount = ctx.members.filter(m => m.elemZh === '岩').length
    const out = []
    const defPlus = talentVal(sup, 'e', '防御力提升')
    if (defPlus) {
      out.push({ title: `五郎E（${sup.talent?.e?.level || 1}级）：防御力提升[defPlus]`, data: { defPlus } })
    }
    if (geoCount >= 3) {
      out.push({ title: '五郎E三岩：岩元素伤害提升[dmg]%', data: { dmg: 15 } })
      if (sup.cons >= 6) out.push({ title: '五郎6命摧碎：岩元素伤害爆伤提升[cdmg]%', data: { cdmg: 40 } })
    }
    return out
  },
  闲云: (sup) => {
    const v = Math.min((sup.attr.atk || 0) * 2, 9000)
    return [{ title: '闲云天赋细想应是洞中仙：下落攻击伤害提升[a3Plus]', data: { a3Plus: v } }]
  },
  夏沃蕾: (sup, target, ctx) => {
    if (!['火', '雷'].includes(target.elemZh)) return []
    const allFireElectro = ctx.members.every(m => ['火', '雷'].includes(m.elemZh))
    const out = []
    const atkPct = Math.min(40, (sup.attr.hp || 0) / 1000)
    out.push({
      title: `夏沃蕾超量装药弹头（HP${Math.round(sup.attr.hp || 0)}）：火/雷角色攻击力提升[atkPct]%`,
      data: { atkPct },
    })
    if (allFireElectro) {
      out.push({ title: '夏沃蕾协同战法：超载后火/雷抗性降低[kx]%（需触发超载）', data: { kx: 40 } })
    }
    return out
  },
  迪奥娜: (sup) => {
    if (sup.cons < 6) return []
    return [{ title: '迪奥娜6命最烈特调：元素精通提升[mastery]点', data: { mastery: 200 } }]
  },
  // 普攻/重击类
  托马: (sup) => {
    if (sup.cons < 6) return []
    return [{
      title: '托马6命炽烧的至心：普攻/重击/下落伤害提升[aDmg]%',
      data: { aDmg: 15, a2Dmg: 15, a3Dmg: 15 },
    }]
  },
  香菱: (sup, target) => {
    if (sup.cons < 6 || target.elemZh !== '火') return []
    return [{ title: '香菱6命旋火轮：获得[dmg]%火元素伤害加成', data: { dmg: 15 } }]
  },
  // 星反应队（至冬 / 魔女会）
  尼可: (sup) => {
    const ratio = talentVal(sup, 'e', '虚己之赐攻击力加成比例')
    const cap = talentVal(sup, 'e', '虚己之赐攻击力加成上限')
    if (!ratio) return []
    const atk = sup.attr.atk || 0
    const out = [{
      title: `尼可E虚己之赐（${sup.talent?.e?.level || 1}级，基于尼可攻击力${Math.round(atk)}）：攻击力提升[atkPlus]`,
      data: { atkPlus: Math.min(atk * ratio / 100, cap) },
    }]
    out.push({ title: '尼可天赋圣祝之引（站场3秒后升变）：攻击力提升[atkPlus]', data: { atkPlus: 300 } })
    if (sup.cons >= 2) {
      out.push({ title: '尼可2命：虚己之赐额外提升[atkPlus]攻击力', data: { atkPlus: 300 } })
      out.push({ title: '尼可2命圣祝之引：对应元素抗性降低[kx]%', data: { kx: 25 } })
    }
    if (sup.cons >= 4) {
      const v = atk * 0.7
      out.push({ title: '尼可4命先导之佑：普攻/重击/战技/爆发伤害值提升[aPlus]', data: { aPlus: v, a2Plus: v, a3Plus: v, ePlus: v, qPlus: v } })
    }
    if (sup.cons >= 6) out.push({ title: '尼可6命：造成伤害无视防御[ignore]%', data: { ignore: 40 } })
    return out
  },
  阿罗夏: (sup) => {
    const pct = talentVal(sup, 'e', '猎者之准攻击力提升')
    if (!pct) return []
    const stacks = sup.cons >= 6 ? 2 : 1
    const out = [{
      title: `阿罗夏E猎者之准（${sup.talent?.e?.level || 1}级${stacks > 1 ? '，6命2层' : ''}）：当前场上角色攻击力提升[atkPct]%`,
      data: { atkPct: pct * stacks },
    }]
    if (sup.cons >= 6) out.push({ title: '阿罗夏6命：猎者之准2层时当前场上角色元素精通提升[mastery]点', data: { mastery: 100 } })
    return out
  },
  桑多涅: (sup) => {
    const out = []
    const fypct = Math.min((sup.attr.atk || 0) / 100 * 0.7, 14)
    if (fypct > 0) out.push({ title: `桑多涅天赋星耀祝礼（攻击${Math.round(sup.attr.atk || 0)}）：星超导/星扩散反应基础伤害提升[fypct]%`, data: { fypct } })
    if (sup.cons >= 1) out.push({ title: '桑多涅1命：队伍星烁反应伤害提升[stellarConduct]%', data: { stellarConduct: 30 } })
    return out
  },
  奥黛塔: (sup, target, ctx) => {
    const out = []
    const fypct = Math.min((sup.attr.atk || 0) / 100 * 0.7, 14)
    if (fypct > 0) out.push({ title: `奥黛塔天赋星耀祝礼（攻击${Math.round(sup.attr.atk || 0)}）：星超导/星扩散反应基础伤害提升[fypct]%`, data: { fypct } })
    // 华彩由时间线调度器按召唤、切人和转移事件计算。
    return out
  },
}

/* ===================== 武器 / 套装的团队增益 ===================== */
/** 讨龙：切换上场触发，只给「主输出」（两阶段计算的第二段注入） */
const WEAPON_TEAM_BUFFS = {
  讨龙英杰谭: {
    switch: true,
    fn: (sup) => {
      const v = [24, 30, 36, 42, 48][clamp((sup.weapon?.affix || 1), 1, 5) - 1]
      return [{ title: `讨龙英杰谭（精${sup.weapon?.affix || 1}）：切换上场攻击力提升[atkPct]%`, data: { atkPct: v } }]
    },
  },
  终末嗟叹之诗: {
    fn: (sup) => {
      const datas = weaponAffixDatas('终末嗟叹之诗')
      if (!datas) return []
      const i = clamp((sup.weapon?.affix || 1), 1, 5) - 1
      return [{
        title: '终末嗟叹之诗（触发后）：元素精通提升[mastery]点，攻击力提升[atkPct]%',
        data: { mastery: parseNum(datas['1']?.[i]) || 0, atkPct: parseNum(datas['2']?.[i]) || 0 },
      }]
    },
  },
  苍古自由之誓: {
    fn: (sup) => {
      const datas = weaponAffixDatas('苍古自由之誓')
      if (!datas) return []
      const i = clamp((sup.weapon?.affix || 1), 1, 5) - 1
      const aDmg = parseNum(datas['1']?.[i]) || 0
      return [{
        title: '苍古自由之誓（触发后）：普攻/重击/下落伤害提升[aDmg]%，攻击力提升[atkPct]%',
        data: { aDmg, a2Dmg: aDmg, a3Dmg: aDmg, atkPct: parseNum(datas['2']?.[i]) || 0 },
      }]
    },
  },
  流浪的晚星: {
    fn: (sup) => {
      const datas = weaponAffixDatas('流浪的晚星')
      if (!datas) return []
      const i = clamp((sup.weapon?.affix || 1), 1, 5) - 1
      const pct = parseNum(datas['0']?.[i]) || 0
      const atkPlus = (sup.attr.mastery || 0) * pct / 100 * 0.3
      return [{ title: '流浪的晚星：攻击力提升[atkPlus]', data: { atkPlus } }]
    },
  },
  狼的末路: {
    fn: (sup) => {
      // 触发条件是「攻击命中生命值低于30%的敌人」，木桩/测试敌人始终满血 → 不可触发
      if (CONFIG.dummyEnemyFullHp) return []
      const datas = weaponAffixDatas('狼的末路')
      if (!datas) return []
      const i = clamp((sup.weapon?.affix || 1), 1, 5) - 1
      const atkPct = parseNum(datas['1']?.[i]) || 0
      if (!atkPct) return []
      return [{ title: `狼的末路（精${sup.weapon?.affix || 1}，命中低血量敌人时）：全队攻击力提升[atkPct]%`, data: { atkPct } }]
    },
  },
}

/** 套装 4 件套的团队增益（只列效果明确可折算的常用套；穿套装者 ≠ 受益者时才注入） */
const ARTIS_TEAM_BUFFS = {
  翠绿之影: { fn: () => ({ title: '翠绿之影4：扩散降低对应元素抗性[kx]%', data: { kx: 40 } }) },
  深林的记忆: { needElem: '草', fn: () => ({ title: '深林的记忆4：草元素抗性降低[kx]%', data: { kx: 30 } }) },
  千岩牢固: { fn: () => ({ title: '千岩牢固4：攻击力提升[atkPct]%', data: { atkPct: 20 } }) },
  昔日宗室之仪: { fn: () => ({ title: '昔日宗室之仪4：攻击力提升[atkPct]%', data: { atkPct: 20 } }) },
  教官: { fn: () => ({ title: '教官4：元素精通提升[mastery]点', data: { mastery: 120 } }) },
  // 至冬新套：炉火套的星烁反应加成是「队伍中附近的所有角色」（攻击力 12% 为装备者自身，由 miao 引擎处理）
  炉火融炼之心: { fn: () => ({ title: '炉火融炼之心4：队伍中附近所有角色造成的星烁反应伤害提升[stellarConduct]%', data: { stellarConduct: 50 } }) },
  // 天之美赐4：施放E后给全队「装备者元素（火）」的伤害加成；非火系角色吃不到，用 needElem 限定
  天之美赐: { needElem: '火', fn: () => ({ title: '天之美赐4天光之引：施放战技后获得[dmg]%对应元素（火）伤害加成', data: { dmg: 20 } }) },
}

/** 元素共鸣（双风/双雷不直接给伤害数值，未收录） */
const RESONANCE = {
  pyro: { need: 2, buff: { title: '双火共鸣：攻击力提升[atkPct]%', data: { atkPct: 25 } } },
  hydro: { need: 2, buff: { title: '双水共鸣：生命值上限提升[hpPct]%', data: { hpPct: 25 } } },
  cryo: { need: 2, buff: { title: '双冰共鸣：攻击冰附着/冻结敌人时暴击率提升[cpct]%', data: { cpct: 15 } } },
  dendro: { need: 2, buff: { title: '双草共鸣：元素精通提升[mastery]点', data: { mastery: 50 } } },
  geo: { need: 2, buff: { title: '双岩共鸣：处于护盾庇护下造成伤害提升[dmg]%', data: { dmg: 15 } } },
}

/** 目标角色能从全队获得的增益（不含自己给自己的） */
function buffsForTarget (ctx, target, opts = {}) {
  const out = []
  const seenSets = new Set()
  for (const src of ctx.members) {
    if (src.id === target.id) continue
    // 角色技能增益
    const role = ROLE_TEAM_BUFFS[src.name]
    if (role) {
      try {
        for (const b of (role(src, target, ctx) || [])) out.push({ ...b, _src: src.name })
      } catch (err) { logger.debug?.(`[队伍伤害] ${src.name} 增益计算失败: ${err.message}`) }
    }
    // 武器增益
    const wEntry = src.weapon?.name ? WEAPON_TEAM_BUFFS[src.weapon.name] : null
    if (wEntry && (!wEntry.switch || opts.allowSwitch)) {
      try {
        for (const b of (wEntry.fn(src, target, ctx) || [])) out.push({ ...b, _src: src.name })
      } catch (err) { logger.debug?.(`[队伍伤害] ${src.weapon.name} 武器增益计算失败: ${err.message}`) }
    }
    // 套装增益：同一套只算一次；目标自己穿着该套 4 件时跳过（自己那份由 miao 引擎算）
    for (const [setName, count] of Object.entries(src.sets || {})) {
      if (count < 4) continue
      const ae = ARTIS_TEAM_BUFFS[setName]
      if (!ae || seenSets.has(setName)) continue
      if ((target.sets || {})[setName] >= 4) continue
      if (ae.needElem && target.elemZh !== ae.needElem) continue
      seenSets.add(setName)
      try { out.push({ ...ae.fn(src, target, ctx), _src: src.name, _set: setName }) } catch (err) { logger.debug?.(`[队伍伤害] ${setName} 套装增益计算失败: ${err.message}`) }
    }
  }
  // 元素共鸣（角色自己的 calc.js 若已建模该共鸣则不重复注入）
  for (const [elemEn, r] of Object.entries(RESONANCE)) {
    const count = ctx.members.filter(m => m.elem === elemEn).length
    if (count < r.need) continue
    const zh = ELEM_ZH[elemEn]
    if (target.ownBuffTitles.includes(`双${zh}`) || target.ownBuffTitles.includes(`${zh}共鸣`)) continue
    out.push({ ...r.buff, _resonance: elemEn })
  }
  return out
}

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
    if (spec.unknown?.length) throw new Error(char.name + '的换装参数无法识别：' + spec.unknown.join('、'))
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
        throw new Error(char.name + '换装失败：' + err.message, { cause: err })
      }
    }
    members.push({ char, av, base, modText })
  }
  return { player, members, missing, unknown }
}

/** 装载计算上下文：每个成员的全量信息（供增益注册表取数） */
async function buildCtx (uid, loaded) {
  const members = []
  for (const m of loaded) {
    const av = m.av
    const char = m.char
    let rule = null
    try { rule = await loadCalcRule(char) } catch (err) { logger.debug?.(`[队伍伤害] ${char.name} 伤害规则加载失败: ${err.message}`) }
    let sets = {}
    try { sets = av.artis?.sets || {} } catch (err) { logger.debug?.(`[队伍伤害] ${char.name} 圣遗物套装读取失败: ${err.message}`) }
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
      ownBuffTitles: (rule?.buffs || []).map(b => (b && typeof b === 'object' ? b.title : '') || '').join(' '),
      rule,
    })
  }
  return { uid: String(uid), members }
}

/* ============================ 整轴计算 ============================ */

/** 带补充伤害项与指定增益集的伤害项映射 */
async function axisMemberMap (ctx, member, state, enemyLv, explicitBuffs = null) {
  const av = member.av
  const extra = EXTRA_DETAILS[member.name] || []
  const rule = { ...member.rule, details: [...member.rule.details, ...extra] }
  // 仅对时序计算去掉 miao 假设的固定层数，不改缓存的原始规则或其它角色的增益。
  if (member.name === '奥黛塔' && explicitBuffs != null) {
    rule.buffs = (rule.buffs || []).filter(b => !/华彩|奥黛塔6命：奥黛塔对敌人造成的星烁反应伤害总共擢升/.test(b?.title || ''))
  }
  const tb = explicitBuffs != null ? explicitBuffs : filterBuffsByState(member.teamBuffs || [], state)
  const ds = {
    id: av.id,
    level: av.level,
    elem: av.elem,
    cons: av.cons,
    attr: av.attr,
    artis: member.sets,
    trees: av.trees || {},
    uid: av.uid,
    talent: lodash.mapValues(av.talent, 'level'),
    weapon: Data.getData(av.weapon, 'name,affix,level'),
    _update: av._update,
  }
  const pd = new TeamProfileDmg(ds, 'gs', tb, rule)
  const full = await pd.calcData({ enemyLv, mode: 'profile' })
  const map = new Map()
  for (const it of (full?.ret || [])) {
    if (!it || !it.title) continue
    map.set(it.title, {
      title: it.title,
      avg: parseNum(it.avg),
      crit: Number.isFinite(parseNum(it.dmg)) ? parseNum(it.dmg) : null,
    })
  }
  return map
}

/** 模拟器的可变蓄力时长不能当成默认的短按。只用于 miao 本地时间轴。 */
function localDuration (frames, name, action) {
  const fixed = Number(/\bframes\s*=\s*(\d+)/i.exec(action)?.[1])
  if (fixed > 0 && Number.isSafeInteger(fixed)) return fixed / 60
  const key = localActionName(action)
  return actionDuration(frames, name, key === 'EE' ? 'E' : key)
}

/** 解析某角色的手法段 → 按「动作实例」分组：[{ action, state, off, rows, at }] */
function axisSegActions (segs, charName, rule = null, member = {}) {
  const out = []
  // 通用映射的去重集合：同一伤害项不重复用于不同动作（综合项如「Q+点E总伤害」）
  const used = new Set()
  for (const seg of segs) {
    if (seg[0] !== charName) continue
    let def = AXIS_ACTIONS[charName]?.[seg[1]]
    if (!def) {
      // 未收录角色/动作：从角色自己的 miao details 里按关键词挑伤害项
      const rows = genericActionRows(rule, seg[1], member, used)
      if (!rows.length) continue
      def = { rows, off: seg[2] === 'auto-off' }
    }
    const norm = Array.isArray(def) ? { rows: def, off: false } : def
    out.push({ action: seg[1], state: seg[2], off: !!norm.off, rows: norm.rows, at: seg[3] ?? null })
  }
  return out
}

/**
 * 整轴计算：按手法把动作逐段展开求和。
 *
 * 自动模式优先运行 gcsim，失败时保留原因再按 miao 近似计算。
 * 强制模式只执行指定引擎。gcsim 的 exe / WASM 后端由 gcsim.backend 决定。
 *
 * @param uid        UID
 * @param specs      队伍成员（parseTeamInput 结果）
 * @param enemyLv    敌人等级
 * @param rotation   显式手法（parseRotationSpec 结果）或 null（自动排轴）
 * @param opts       { preferGcsim=true, iterations, duration, startEnergy, ignoreBurstEnergy, dualCaliber }
 * @returns { engine, rotationText, durationSec, members[], total, dps, maxHit, notes[] }
 */
async function runAxisAuto ({ uid, specs, enemyLv = CONFIG.defaultEnemyLv, rotation = null, opts = {}, team = null }) {
  const loadedTeam = team || await loadTeamMembers(uid, specs)
  const engine = opts.engine || CONFIG.axis.engine || 'auto'
  const preferGcsim = engine === 'gcsim' || (engine !== 'miao' && opts.preferGcsim !== false)
  let fallbackReason = ''
  if (preferGcsim) {
    try {
      const { runGcsimAxis } = await import('./model/axis-gcsim.js')
      const { members: loaded, missing, unknown } = loadedTeam
      if (loaded.length) {
        const ctx = await buildCtx(uid, loaded)
        // gcsim 只需要面板与当前引擎支持，不依赖 miao 的 calc 规则。
        // 之前这里要求“每人都有 miao 规则”才走 gcsim，miao 缺新角色规则时会
        // 直接回退到机制库，再把没有匹配到伤害项的角色过滤掉，表现为卡片漏人。
        if (ctx.members.length) {
          const g = await runGcsimAxis({
            calcable: ctx.members, rotation, enemyLv,
            duration: opts.duration ?? null,   // 0 = 单轮
            iterations: opts.iterations ?? 1,
            startEnergy: opts.startEnergy ?? null,
            ignoreBurstEnergy: opts.ignoreBurstEnergy ?? false,
            dualCaliber: opts.dualCaliber ?? false,
            useKqm: opts.useKqm ?? CONFIG.axis?.useKqm ?? false,
          })
          if (g.ok) {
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
                rows: [],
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
                g.warnings?.length ? `动作降级：${g.warnings.slice(0, 4).join('；')}${g.warnings.length > 4 ? ` 等 ${g.warnings.length} 条` : ''}` : '',
              ].filter(Boolean),
            }
          }
          fallbackReason = g.reason || '模拟器未返回有效结果'
        }
      }
    } catch (err) {
      fallbackReason = 'gcsim 运行异常：' + err.message
    }
    fallbackReason ||= '没有可用于模拟的角色面板'
    if (engineIssue() && CONFIG.gcsim.backend !== 'wasm') {
      if (downloading) fallbackReason = '正在下载原生引擎，完成后请重试。'
      else if (downloadFailed && CONFIG.gcsim.autoDownload) fallbackReason += ' 自动下载失败，请检查云崽日志。'
    }
    if (engine === 'gcsim') {
      return { ok: false, engine, reason: fallbackReason }
    }
  }
  const r = await runAxisCalc({ uid, specs, enemyLv, rotation, opts, team: loadedTeam })
  r.engine = 'miao'
  if (fallbackReason) {
    r.fallbackReason = fallbackReason
    r.notes.unshift('gcsim 未完成：' + fallbackReason)
  }
  return r
}

/**
 * 整轴计算（miao 机制库路径）：按手法把动作逐段展开求和。
 *
 * @param uid        UID
 * @param specs      队伍成员（parseTeamInput 结果）
 * @param enemyLv    敌人等级
 * @param rotation   显式手法（parseRotationSpec 结果）或 null（自动排轴）
 * @returns { rotationText, durationSec, members[], total, dps, maxHit, notes[] }
 */
async function runAxisCalc ({ uid, specs, enemyLv = CONFIG.defaultEnemyLv, rotation = null, opts = {}, team = null }) {
  const { members: loaded, missing, unknown } = team || await loadTeamMembers(uid, specs)
  if (!loaded.length) return { uid: String(uid), enemyLv, members: [], missing, unknown, total: 0, dps: 0, maxHit: null, notes: [] }

  const ctx = await buildCtx(uid, loaded)
  const calcable = []
  const noRule = []
  for (const m of ctx.members) {
    if (!m.rule || lodash.isEmpty(m.rule.details)) { noRule.push(m.name); continue }
    calcable.push(m)
  }
  if (!calcable.length) return { uid: String(uid), enemyLv, members: [], missing, unknown, noRule, total: 0, dps: 0, maxHit: null, notes: [] }
  ctx.members = calcable

  for (const m of calcable) m.teamBuffs = buffsForTarget(ctx, m, { allowSwitch: false })

  // 手法：显式 > 角色默认手法自动拼轴（本地预设已停用，一律自动排轴）
  const notes = []
  // miao 机制库只做单次确定性计算：迭代/开局能量/双口径是 gcsim 专属参数，
  // 回退后无法生效——不要静默丢弃，明确写进 notes 让用户知道口径已变
  const ignoredOpts = []
  if (opts.duration > 0) ignoredOpts.push('轴长' + opts.duration + '秒')
  if (opts.iterations > 1) ignoredOpts.push(`迭代=${opts.iterations}`)
  if (opts.startEnergy != null) ignoredOpts.push(`开局能量=${opts.startEnergy}`)
  if (opts.ignoreBurstEnergy) ignoredOpts.push('忽略能量限制')
  if (opts.dualCaliber) ignoredOpts.push('双口径')
  if (ignoredOpts.length) notes.push(`miao 机制库不支持 ${ignoredOpts.join('、')}，已忽略`)
  let segs = []
  let rotationText = ''
  let durationSec = null
  let durationLabel = ''
  let timeline
  const frames = loadFrames()
  if (rotation?.list?.length) {
    const byName = new Map(calcable.map(m => [m.name, m]))
    const list = []
    for (const item of rotation.list) {
      const member = byName.get(item.name)
      if (!member) { notes.push('未识别角色：' + item.name); continue }
      const actions = item.actions.filter(({ action }) => {
        const key = localActionName(action)
        if (AXIS_ACTIONS[member.name]?.[key] || genericActionRows(member.rule, key, member).length) return true
        notes.push(member.name + ' 无「' + key + '」动作（可用：' + (actionsOf(member.name).join('/') || '无') + '）')
        return false
      })
      list.push({ name: item.name, actions })
    }
    const manual = explicitTimeline(list, frames, localDuration)
    segs = manual.segs
    timeline = manual.timeline
    durationSec = manual.totalSec
    durationLabel = '显式手法 · 单轮估算'
    rotationText = rotation.list.map(x => `${x.name} ${x.actions.map(a => a.action + (a.n > 1 ? `×${a.n}` : '')).join('+')}`).join(' ｜ ')
    notes.push('显式手法：按动作时间结算增益')
  } else {
    // 自动拼轴：按角色默认手法（排列搜索挑出场序在 gcsim 路径，miao 兜底用启发式序）
    const auto = buildAutoRotation(calcable.map(m => m.name), frames, { durationOf: localDuration })
    if (auto.segs.length) {
      segs = auto.segs
      timeline = auto.timeline
      durationSec = auto.totalSec
      durationLabel = '自动拼轴'
      rotationText = auto.timeline.map(s => `${s.char}${s.action}`).join(' → ')
      notes.push(...auto.notes)
      notes.push('已按角色默认手法自动拼轴（model/rotations.js）')
    } else {
      return {
        uid: String(uid), enemyLv, members: calcable, missing, unknown, noRule,
        total: 0, dps: 0, maxHit: null, noPreset: true,
        rotationText: '', notes: ['无法为该队伍拼出手法，请用显式手法：\n#队伍伤害 胡桃:重击x8+E+Q, 夜兰:E+Q'],
      }
    }
  }

  // 逐角色取值（缓存 map，避免同一状态重复计算）
  const mapCache = new Map()
  // 两种本地轴都用动作开始时刻触发技能，再按命中时刻查询已经生效的增益。
  const memberByName = Object.fromEntries(calcable.map(m => [m.name, m]))
  for (const m of calcable) {
    try { m._talentVals = collectTalentVals(m) } catch (err) { logger.debug?.('[队伍伤害] ' + m.name + ' 天赋数值收集失败: ' + err.message) }
  }
  const scheduler = buildScheduler(timeline, memberByName)
  const frameKeys = { E: 'skill', Q: 'burst', 普攻: 'attack', 重击: 'charge', 下落: 'plunge' }
  for (const seg of segs) {
    const [name, raw, , at, dur] = seg
    const recast = name === '奥黛塔' && raw !== '倒影' && scheduler.odetteRecasts.has(Math.round(at * 60))
    const action = recast ? 'EE' : localActionName(raw)
    seg[1] = action
    const moves = frames[name]?.actions
    const hitmark = action === 'EE' ? moves?.skill?.hitVariants?.skillRecastDoTHitmarks?.[0] : moves?.[frameKeys[action]]?.hitmark
    if (hitmark > 0 && dur > 0) seg[3] = at + Math.min(hitmark / 60, Math.max(0, dur - 1 / 60))
  }
  // 时间线按 at 升序：二分找「最后一个 at <= 给定时刻」的动作，
  // 避免每个动作都 [...timeline].reverse() 复制+反转一遍（原 O(n²)）
  const timelineSorted = Array.isArray(timeline) ? timeline : []
  const activeCharAt = (at) => {
    let lo = 0
    let hi = timelineSorted.length - 1
    let hit = ''
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (timelineSorted[mid].at <= at) { hit = timelineSorted[mid].char; lo = mid + 1 } else hi = mid - 1
    }
    return hit
  }
  // 某角色在某动作时刻的增益列表
  const buffsAt = (member, at) => {
    const activeChar = activeCharAt(at) || member.name
    const scheduled = scheduler.at(at, member.name, activeChar).flatMap(b => [{ title: b.title, data: b.data }])
    // 注册表里未被调度器接管的增益（共鸣/套装/其他角色技能）常驻注入
    const persistent = (member.teamBuffs || []).filter(b => !isScheduledBuff(b))
    return [...persistent, ...scheduled]
  }
  const getMap = async (member, state, at = null) => {
    const explicit = at != null ? buffsAt(member, at) : null
    const key = explicit ? `${member.id}|t${at}` : `${member.id}|${state}`
    if (!mapCache.has(key)) mapCache.set(key, await axisMemberMap(ctx, member, state, enemyLv, explicit))
    return mapCache.get(key)
  }

  const perMember = new Map()
  let maxHit = null
  for (const member of calcable) {
    const acts = axisSegActions(segs, member.name, member.rule, member)
    if (!acts.length) continue
    // 按「动作 + 状态」聚合：times = 该动作施放次数，parts = 每次的伤害项构成
    const groups = new Map()
    const out = { name: member.name, total: 0, totalCrit: 0, rows: [], offTotal: 0 }
    const stateCache = new Map()
    for (const act of acts) {
      const mkey = act.at != null ? `t${act.at}` : act.state
      if (!stateCache.has(mkey)) stateCache.set(mkey, await getMap(member, act.state, act.at))
      const map = stateCache.get(mkey)
      const gkey = `${act.action}|${act.state}`
      let g = groups.get(gkey)
      if (!g) {
        g = { action: act.action, state: act.state, off: act.off, times: 0, total: 0, totalCrit: 0, parts: [], crit: null, critTitle: '' }
        groups.set(gkey, g)
      }
      g.times += 1
      for (const [title, n] of act.rows) {
        const it = map.get(title)
        if (!it) continue
        const tot = it.avg * n
        // 全暴击口径：crit 值（暴击率 100% 时即实战值）；无 crit 时退化为 avg
        const totCrit = (it.crit != null ? it.crit : it.avg) * n
        out.total += tot
        out.totalCrit += totCrit
        if (act.off) out.offTotal += tot
        g.total += tot
        g.totalCrit += totCrit
        if (!g.parts.some(p => p.title === title)) g.parts.push({ title, n })
        if (it.crit != null && (g.crit == null || it.crit > g.crit)) { g.crit = it.crit; g.critTitle = it.title }
        if (it.crit != null && (!maxHit || it.crit > maxHit.crit)) {
          maxHit = { char: member.name, title: it.title, crit: it.crit, avg: it.avg }
        }
      }
    }
    out.rows = [...groups.values()]
    if (out.rows.length) perMember.set(member.name, out)
  }

  const membersOut = calcable.map(m => {
    const d = perMember.get(m.name)
    return {
      name: m.name,
      char: m.char,
      elemZh: m.elemZh,
      cons: m.cons,
      level: m.level,
      weapon: m.weapon,
      // lolomi 风格卡片需要面板五维（miao 路径也要带）
      attr: m.attr,
      talent: m.talent,
      sets: m.sets,
      modText: m.modText,
      total: d?.total || 0,           // 期望伤害
      totalCrit: d?.totalCrit || 0,  // 全暴击伤害
      rows: d?.rows || [],
    }
  })

  const total = membersOut.reduce((s, m) => s + m.total, 0)
  const totalCrit = membersOut.reduce((s, m) => s + m.totalCrit, 0)
  for (const m of membersOut) {
    m.share = total > 0 ? m.total / total : 0
    m.shareCrit = totalCrit > 0 ? m.totalCrit / totalCrit : 0
  }
  const zeroMembers = membersOut.filter(m => !(m.total > 0)).map(m => m.name)
  if (zeroMembers.length) {
    notes.push(`以下角色有面板但 miao 机制库未匹配到伤害项，按 0 计入（不代表角色无伤害）：${zeroMembers.join('、')}`)
  }

  if (total > 0 && maxHit && maxHit.crit < maxHit.avg) maxHit = { ...maxHit, crit: maxHit.avg }

  return {
    uid: String(uid), enemyLv, members: membersOut, missing, unknown, noRule,
    total, totalCrit,
    dps: durationSec ? total / durationSec : null,
    dpsCrit: durationSec ? totalCrit / durationSec : null,
    durationSec, durationLabel, rotationText, maxHit, notes,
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
    enemyText: `Lv${result.enemyLv}`,
    engineLabel: result.engine === 'gcsim' ? 'gcsim 真状态机' + (result.backend ? '（' + result.backend + '）' : '') : 'miao 机制库（近似）',
    engineFallback: result.engine !== 'gcsim',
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
          // miao 路径：crit = 暴击伤害值；gcsim 路径：value = 该击伤害
          value: fmtInt(result.maxHit.value ?? result.maxHit.crit),
          frame: result.maxHit.frame ?? null,
        }
      : null,
    members: (result.members || []).map(m => ({
      name: m.name,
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
      rows: (m.rows || []).map(r => ({
        action: formatRotationDisplay(r.action),
        times: r.times,
        timesText: r.times > 1 ? `×${r.times}` : '',
        stateText: AXIS_STATE_LABELS[r.state] || r.state,
        detail: r.parts.map(p => `${p.title}${p.n > 1 ? `×${p.n}` : ''}`).join(' + '),
        crit: r.crit != null ? fmtInt(r.crit) : '-',
        critTitle: r.critTitle,
        // 每次施放的平均伤害（miao 路径 rows 是「该动作全部施放的合计」）
        perText: r.times > 0 ? fmtInt(r.total / r.times) : fmtInt(r.total),
        tot: fmtInt(r.total),
        totCrit: fmtInt(r.totalCrit || 0),
        off: !!r.off,
      })),
      // gcsim 路径的招式明细：单次 / 次数 / 合计 / 占比，用于「每次输出多少伤害」
      abilities: (result.abilityRows?.find(x => x.name === m.name)?.rows || []).map(r => ({
        title: r.title,
        perHit: fmtInt(r.perHit),
        count: r.count > 0 ? `×${Math.round(r.count)}` : '',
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
      ...(result.fallbackReason ? ['gcsim 回退原因：' + result.fallbackReason] : []),
      ...(result.missing?.length ? ['缺少面板：' + result.missing.join('、')] : []),
      ...(result.noRule?.length ? ['无伤害规则：' + result.noRule.join('、')] : []),
      ...(result.unknown?.length ? ['未识别：' + result.unknown.join('、')] : []),
      ...(result.notes || []).filter(n => /未识别角色|无「|已忽略|未匹配到伤害项/.test(n)),
      ...(result.warnings || []).filter(n => /检索不可用|未实装武器|未计入|近似路径/.test(n)).slice(0, 3),
    ],
    notes: [
      result.engine === 'gcsim'
        ? '引擎：gcsim 真状态机逐帧模拟（跳数/层数/锁面板/反应为涌现结果）'
        : '引擎：miao 机制库（近似）',
      '期望 = 按各角色暴击率加权；全暴击 = 暴击率视为 100%（对应测试环境）',
      result.durationSec ? 'DPS = 轴总伤 ÷ 轴长' : '未指定轴长时不计算 DPS',
      ...(result.notes || []),
      ...(result.missing?.length ? [`缺少面板、未计入：${result.missing.join('、')}`] : []),
      ...(result.unknown?.length ? [`未识别角色、未计入：${result.unknown.join('、')}`] : []),
      ...(result.noRule?.length ? [`缺少伤害规则、未计入：${result.noRule.join('、')}`] : []),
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
const DEFAULT_INTERVAL = { 普攻: 0.9, 重击: 1.0, E: 1.2, Q: 2.0, 下落: 1.2 }

/**
 * 解析「队伍反应」指令：
 *   胡桃E,A1,重击,重击,重击 | 夜兰Q,水箭
 *   - 逗号 / 空格分隔动作
 *   - 竖线 | 或中文分号分段不同角色（每段开头第一个 token 是角色名）
 *   - 支持「等待1.5」「等0.5」插入间隔
 */
function parseReactionInput (raw) {
  const segs = String(raw || '').split(/[|｜]/).map(s => s.trim()).filter(Boolean)
  const steps = []
  let t = 0
  let lastChar = null

  for (const seg of segs) {
    // 段内按逗号/空格切
    const tokens = seg.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)
    let curChar = null
    let interval = DEFAULT_INTERVAL.普攻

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

      const { query, label } = moveQuery(curChar, action)
      // 附着量/ICD 交给 rotation 引擎自己匹配（它认 lunaris 内部招式名），
      // 这里只把「角色 + 动作类别」传下去
      steps.push({
        at: Math.round(t * 100) / 100,
        char: curChar,
        move: query,
        label: label || query,
      })
      t += interval
    }
  }
  return { steps }
}

/** 元素爆发能量需求（常用角色；缺省时只列产球不做判断） */
const BURST_COST = {
  胡桃: 60, 钟离: 40, 夜兰: 70, 莫娜: 60, 班尼特: 60, 香菱: 80, 行秋: 80,
  那维莱特: 70, 芙宁娜: 60, 希诺宁: 60, 枫原万叶: 60, 砂糖: 80, 魈: 70,
  纳西妲: 50, 申鹤: 80, 云堇: 60, 闲云: 70, 珐露珊: 80, 五郎: 80,
  九条裟罗: 80, 迪奥娜: 80, 托马: 80, 北斗: 80, 茜特菈莉: 60, 夏沃蕾: 60,
  妮露: 70, 雷电将军: 90, 神里绫华: 80, 甘雨: 60, 可莉: 60, 刻晴: 40,
  八重神子: 90, 达达利亚: 60, 里见灯: 60,
}

/* ============================ 插件 ============================ */

export class teamDamageLocal extends plugin {
  constructor () {
    super({
      name: '[team-damage]原神队伍伤害·本地计算',
      dsc: '本地计算队伍伤害（miao 引擎 + 真实面板 + 队伍增益注入），不依赖提瓦特小助手接口',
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
    if (template !== 'warm-info') return this.notice('结果图片生成失败，请检查渲染器。')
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
            ['#队伍推荐 奈芙尔 深搜', '从绑定账号配队，120 秒复验；去掉「深搜」可加快搜索。'],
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
            { k: '脚本火神队', v: '运行 config/scripts 下的同名脚本，队员必须匹配。', wrap: true },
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
            ['#队伍时序 夜兰Q,胡桃重击5 轴长20', '本地推演动作、反应和伤害分布，不是整轴最优手法。'],
            ['#队伍校准 胡桃,钟离,夜兰,行秋', '对齐喵喵面板与 gcsim 属性，缓存结果；时序和校准都可加 UID。'],
            ['#角色评价 胡桃', 'AI 分析绑定角色的武器、圣遗物与提升方向。' + (ready ? '' : '需启用并配置评价接口。')],
          ],
        },
      ],
    })
  }

  /** 元素附着/反应时序推演： #队伍反应 胡桃E,A1,重击,重击 | 夜兰Q,水箭 */
  async reaction () {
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
    const RN = { vaporize: '蒸发', melt: '融化', overload: '超载', superconduct: '超导', electroCharged: '感电', freeze: '冻结', swirl: '扩散', crystallize: '结晶', bloom: '绽放', quicken: '原激化' }
    const chars = [...new Set(analysis.steps.map(s => s.char))]
    const table = analysis.steps.map(s => {
      const aura = Object.entries(s.auraAfter).map(([k, v]) => `${EL_ZH[k]}${v.toFixed(2)}`).join(' ') || '—'
      const rn = s.reaction ? (RN[s.reaction] || s.reaction) : '—'
      return [
        { v: `${s.t.toFixed(1)}s`, cls: 'num' },
        s.char,
        s.move,
        { v: s.elem ? `${s.u}U${s.elemZh || ''}` : '—', cls: 'num' },
        { v: s.icdPass ? '过' : '冷却' },
        { v: rn, cls: s.reaction ? 'rx' : '' },
        { v: aura, cls: 'num' },
      ]
    })
    const statLines = []
    for (const [c, v] of Object.entries(analysis.byChar)) {
      statLines.push(`${c}：${v.reacted}/${v.total} 击触发反应${Object.keys(v.reactions).length ? '（' + Object.entries(v.reactions).map(([k, n]) => `${RN[k] || k}×${n}`).join(' ') + '）' : ''}`)
    }
    if (analysis.unmatched) statLines.push(`注：${analysis.unmatched} 个动作未匹配到带元素招式，按 1U 估算`)
    return this.replyInfoCard({
      title: '元素附着·反应推演',
      subtitle: `${chars.join('、')}`,
      badge: `${analysis.steps.length} 击 · ${analysis.duration.toFixed(1)}s`,
      footer: 'team-damage · 本地附着推演，未匹配招式按 1U 估算',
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
  async particles () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const e = this.e
    const rest = String(e.msg || '').replace(/^\s*#队伍循环/, '').trim()
      .replace(/(^|[^\d])((?:18|[1-9])\d{8})(?!\d)/, ' ').trim()
    const { specs, unknown } = parseTeamInput(rest)
    if (unknown.length) return this.notice('未识别：' + unknown.join('、'))
    if (!specs.length) return this.help()
    const uid = await resolveUid(e)
    const player = uid && hasMiao ? Player.create(String(uid)) : null
    const teamElems = []
    const memberRows = []
    for (const sp of specs) {
      const c = Character.get(sp.name, 'gs')
      if (c) teamElems.push(c.elem)
    }
    for (const sp of specs) {
      const c = Character.get(sp.name, 'gs')
      if (!c) { memberRows.push({ k: sp.name, v: '未识别' }); continue }
      const mv = loadMoveData()[c.name]
      if (!mv) { memberRows.push({ k: sp.name, v: '无附着/微粒数据' }); continue }
      const eP = calcParticles(c.name, 'Skill', teamElems)
      const qP = calcParticles(c.name, 'Burst', teamElems)
      let av = player?.getProfile?.(c.id)
      const rechargePct = av?.attr?.recharge || 100
      const burstCost = BURST_COST[c.name] || 0
      const est = burstCost ? estimateRecharge({ charName: c.name, particles: qP, rechargePct, burstCost, onField: true }) : null
      memberRows.push({ k: `${c.name} · 充能 ${Math.round(rechargePct)}%`, v: `E 产球 ${eP.total || 0} 个（同色 ${eP.same}/异色 ${eP.diff}/无色 ${eP.none || 0}）`, hi: true })
      if (qP.total) memberRows.push({ k: `${c.name} · Q 产球`, v: `${qP.total} 个（与 E 同组）` })
      if (est) {
        const back = estimateRecharge({ charName: c.name, particles: qP, rechargePct, burstCost, onField: false })
        memberRows.push({ k: `${c.name} · ${burstCost} 能量`, v: `${est.note}；后台吃球 ${back.note}`, wrap: true })
      } else memberRows.push({ k: `${c.name}`, v: '（无爆发能量数据，仅列产球）' })
    }
    return this.replyInfoCard({
      title: '元素微粒·充能估算',
      subtitle: specs.map(s => s.name).join(' / '),
      badge: uid ? `UID${uid}` : '',
      footer: '同色 3 / 异色 1 / 无色 2 能量每球（简化模型）；后台按 60% 计入；Q 回能估算偏乐观',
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
  async timeline () {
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

    // 先分离「动作序列」与「角色列表」：动作关键字从原文里抽出来，剩下的才是角色
    // 支持 `胡桃,夜兰 E Q 重击3` 与 `胡桃E,夜兰Q,重击3` 两种写法
    const actTokens = []
    let charPart = rest
    // 写法 A：角色后直接跟动作（胡桃E）→ 拆成 胡桃 与 E
    charPart = charPart.replace(/([\u4e00-\u9fa5]{2,6}?)\s*(普攻|重击|下落|E|Q)(\d*)/gi, (m, nm, act, num) => {
      actTokens.push({ owner: nm, act, num })
      return nm
    })
    // 写法 B：独立的动作 token（E Q 重击3）
    charPart = charPart.split(/[\s,，、。|;；]+/).filter(Boolean).map(tok => {
      const m = /^(普攻|重击|下落|E|Q)(\d*)$/i.exec(tok)
      if (m) { actTokens.push({ owner: null, act: m[1], num: m[2] }); return '' }
      return tok
    }).filter(Boolean).join(',')

    // 拆分「角色列表」与「手法」
    if (actTokens.reduce((sum, tok) => sum + Number(tok.num || 1), 0) > 1000) return this.notice('动作总次数请控制在 1000 次以内。')
    const parsed = parseTeamInput(charPart)
    if (parsed.unknown.length) return this.notice('无法识别：' + parsed.unknown.join('、'))
    let team
    try { team = await loadTeamMembers(uid, parsed.specs) } catch (err) { return this.notice(err.message) }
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
      const C72 = await import('./model/calc72.js')

      // 构造 members（面板属性 + 动作倍率）
      const members = []
      const panels = []
      for (const m of loaded) {
        const nm = nameOf(m)
        if (!nm) continue
        const p = await IND.loadPanel(uid, nm)
        panels.push(p)
        const elemZh = ({ pyro: '火', hydro: '水', anemo: '风', electro: '雷', dendro: '草', cryo: '冰', geo: '岩' })[m.char?.elem] || ''
        // 动作倍率：用 talentDamage 解析「数值 + 缩放属性」
        // （夜兰 E 是 "38.4%生命值上限" → mult 0.384, scaling hp；
        //   直接读数字会拿到 null，导致伤害显示 0）
        const lvOf = (blk) => {
          const lvKey = blk === '普通攻击' ? 'a' : blk === '元素战技' ? 'e' : 'q'
          return m.av?.originalTalent?.[lvKey] ?? 9
        }
        /** 在指定段内找第一个可用的伤害倍率 */
        const inBlock = (blk, re) => {
          const lv = lvOf(blk)
          for (const k of Object.keys(C72.getChar(nm)?.talents?.[blk] || {})) {
            if (!re.test(k)) continue
            const d = C72.talentDamage(nm, blk, k, lv)
            if (d?.mult > 0) return d
          }
          return { mult: 0, scaling: 'atk' }
        }
        const multMap = {
          E: inBlock('元素战技', /技能伤害|战技伤害|伤害/),
          Q: inBlock('元素爆发', /技能伤害|爆发伤害|伤害/),
          重击: inBlock('普通攻击', /重击伤害/),
          普攻: inBlock('普通攻击', /^一段伤害|^普通攻击伤害/),
          下落: inBlock('普通攻击', /下坠期间伤害|坠地冲击伤害/),
        }
        members.push({
          name: nm,
          attr: p.attr,
          element: elemZh,
          white: p.white,
          cons: m.av?.cons || 0,
          multOf: (act) => multMap[act] ?? 0,
        })
      }

      // 手法：用前面解析出的 actTokens（已区分「写了角色名」与「未写」两种）
      let rotation = []
      if (actTokens.length) {
        const byName = new Map(members.map(m => [m.name, m]))
        let t = 0
        for (const tok of actTokens) {
          const actRaw = /^e$/i.test(tok.act) ? 'E' : /^q$/i.test(tok.act) ? 'Q' : tok.act
          const times = tok.num ? Math.max(1, parseInt(tok.num, 10)) : 1
          // 指定了角色名就用它；否则按「队伍顺序轮流」分配（第 i 个动作归第 i%人数 位）
          const member = tok.owner
            ? (byName.get(tok.owner) || [...byName.values()].find(m => m.name.includes(tok.owner) || tok.owner.includes(m.name)))
            : members[rotation.length % members.length]
          if (!member) continue
          // 真实帧数据优先（gcsim 源码解析而来），缺失才用经验值
          const tm = TL.timingOf(member.name, actRaw)
          for (let k = 0; k < times; k++) {
            rotation.push({
              owner: member.name,
              at: +t.toFixed(3),
              name: `${actRaw}${times > 1 ? k + 1 : ''}`,
              duration: tm.duration,
              isBurst: actRaw === 'Q',
              hits: (() => {
                const d = member.multOf(actRaw) || {}
                return [{ at: tm.hitAt, label: actRaw, mult: d.mult || 0, scaling: d.scaling || 'atk', elem: member.element, u: actRaw === 'Q' ? 2 : 1 }]
              })(),
            })
            t += tm.duration
          }
        }
      }
      if (!rotation.length) {
        // 没写手法 → 每人一套 E→Q→重击3
        let t = 0
        for (const m of members) {
          for (const act of ['E', 'Q', '重击', '重击', '重击']) {
            const tm = TL.timingOf(m.name, act)
            const d = m.multOf(act) || {}
            rotation.push({
              owner: m.name, at: +t.toFixed(3), name: act, duration: tm.duration, isBurst: act === 'Q',
              hits: [{ at: tm.hitAt, label: act, mult: d.mult || 0, scaling: d.scaling || 'atk', elem: m.element, u: act === 'Q' ? 2 : 1 }],
            })
            t += tm.duration
          }
        }
      }

      const r = await TL.runTimeline({
        members, rotation, duration: duration || 0,
        enemyLv: await readEnemyLv(e), critMode: 'expect',
        energy: (() => {
          // 全队产球汇总：每个角色吃到的是「全队 E+Q 产球」，按球色分元素统计，
          // 再由 particleBase 按吃球者自身元素重算同色/异色（直接加 same/diff 会串味）。
          // 原来只算自己 E 的球，导致反推需求虚高到 1000%。
          const agg = { byElem: {}, none: 0 }
          for (const src of members) {
            for (const move of ['Skill', 'Burst']) {
              const p = calcParticles(src.name, move, members.map(x => x.element))
              agg.none += p.none || 0
              for (const [e, v] of Object.entries(p.byElem || {})) agg.byElem[e] = (agg.byElem[e] || 0) + v
            }
          }
          return {
            burstCost: Object.fromEntries(members.map(m => [m.name, BURST_COST[m.name] || 0])),
            particles: Object.fromEntries(members.map(m => [m.name, agg])),
          }
        })(),
      })

      // ── 暖色信息卡输出 ──
      const shareRows = Object.entries(r.byOwnerDetail).map(([n, v]) => ({
        k: n, v: `${fmtInt(v.total)}（${(v.share * 100).toFixed(1)}%，${v.count} 击）`, hi: true,
      }))
      const rxn = Object.entries(r.byReaction).filter(([k]) => k !== 'none').sort((a, b) => b[1] - a[1])
      const rxnRows = rxn.map(([k, v]) => ({ k: REACTION_ZH[k] || k, v: `${fmtInt(v)}（${(v / r.total * 100).toFixed(1)}%）` }))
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
      logger.error(`[队伍时序] ${err.stack || err.message}`)
      await this.notice(`时序模拟失败：${String(err.message || err).slice(0, 200)}`)
      return true
    }
  }

  async calibrate () {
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

    let team
    try { team = await loadTeamMembers(uid, specs) } catch (err) { return this.notice(err.message) }
    const { members: loaded, missing } = team
    if (missing.length) {
      await this.notice(`缺少面板：${missing.join('、')}（先 #更新面板）`)
      return true
    }
    if (!loaded.length) {
      await this.notice('没有可校准的角色')
      return true
    }

    await this.notice(`正在校准 ${loaded.length} 人…`)
    let summary
    try {
      const ctx = await buildCtx(uid, loaded)
      const members = ctx.members.map(m => ({ name: m.name, char: m.char, av: m.av, sets: m.sets }))
      const { calibrateTeamFromMembers } = await import('./model/calibrate.js')
      summary = await calibrateTeamFromMembers(members, { uid })
    } catch (err) {
      logger.error(`[队伍伤害] 校准失败: ${err.stack || err.message}`)
      await this.notice(`校准失败：${err.message}`)
      return true
    }

    if (!summary?.ok) {
      await this.notice([
        '校准未完成',
        summary?.error || '',
        ...(summary?.warnings || []).slice(0, 6),
      ].filter(Boolean).join('\n'))
      return true
    }

    const calRows = Object.entries(summary.entries || {}).map(([name, r]) => ({
      k: `${name}（${r.gcsimName}）`,
      v: `${r.cached ? '缓存命中' : r.converged ? '已收敛 · 本次计算' : '未收敛 · 不使用此结果'}${r.stats?.length ? '　' + r.stats.join(' ') : ''}`,
      hi: !r.cached && r.converged,
      wrap: true,
    }))
    return this.replyInfoCard({
      title: '队伍校准完成',
      subtitle: `UID ${uid}`,
      badge: `${calRows.length} 人`,
      footer: `已写入 ${path.relative(PLUGIN_ROOT, summary.cacheFile)}（整轴计算仅复用校准已收敛的面板）`,
      sections: [
        { title: '校准结果', rows: calRows },
        ...(summary.warnings?.length ? [{ title: '注意', lines: summary.warnings.slice(0, 8) }] : []),
      ],
    })
  }

  /** 没装 miao-plugin 时的提示（面板与伤害引擎都来自它） */
  async replyNoMiao () {
    await this.notice('未检测到 miao-plugin。本插件的面板数据与伤害引擎都来自 miao-plugin，请先安装后再用。')
    return true
  }

  async recommendTeam () {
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
    recommending = true
    try {
      const { available, recommend } = await import('./model/recommend.js')
      const roster = await available(Player.create(String(uid)), Character)
      if (!roster.some(m => m.name === name)) return this.notice(name + ' 缺少有效面板或引擎尚未支持')
      if (roster.length < 4) return this.notice('可模拟面板不足四人，请更新面板')
      await this.notice('正在从 ' + roster.length + ' 人中为' + name + '配队，按120秒循环复验。')
      const { tested, finals } = await recommend(roster, name, { budget: deep ? 96 : 24 })
      const best = finals[0]
      if (!best) return this.notice('没有通过120秒复验的队伍，请检查面板和模拟器')
      return this.replyInfoCard({
        title: '队伍推荐 · ' + name, subtitle: 'UID ' + uid, badge: deep ? '深搜' : '普通搜索',
        sections: [
          { title: '候选最高平均 DPS', sub: '120 秒 × ' + best.iterations + ' 次',
            rows: [
              { k: '队伍', v: best.team.join(' / '), wrap: true },
              { k: '平均 DPS', v: fmtInt(best.dps), hi: true },
              { k: '队伍总伤', v: fmtInt(best.total), hi: true },
            ] },
          { title: '输出手法', lines: [formatRotationDisplay(best.rotation) || '自动排轴'] },
        ],
        footer: '可用面板 ' + roster.length + ' 人 · 初筛 ' + tested + ' 队 · 复验 ' + finals.length + ' 队',
      })
    } catch (err) {
      logger.error('[队伍推荐] ' + err.message)
      return this.notice('配队模拟失败：' + err.message)
    } finally { recommending = false }
  }

  async axis () {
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
    let team
    try { team = await loadTeamMembers(uid, specs) } catch (err) { return this.notice(err.message) }
    if (team.missing.length) return this.notice('缺少面板：' + team.missing.join('、') + '，请先更新面板。')
    if (team.unknown.length) return this.notice(team.unknown.join('、'))

    // ── 优化手法：KQM 套用 → 变异搜索（全程真实仿真，零 LLM token）──
    //   #队伍伤害 桑多涅,奥黛塔,八重神子,七七 优化手法
    //   #队伍伤害 … 优化=6     每代变异数（默认 4，越大越慢越细）
    if (wantOpt) {
      const names = specs.map(s => s.name)
      const { toGcsimChar } = await import('./model/config.js')
      const ids = names.map(n => { try { return toGcsimChar(n) } catch { return null } })
      if (ids.some(x => !x)) {
        await this.notice(`优化手法需要全员被 gcsim 支持，缺少映射：${names.filter((n, i) => !ids[i]).join('、')}`)
        return true
      }
      const { members: loaded } = team
      const ctx = await buildCtx(uid, loaded)
      // gcsim 只需要面板与引擎支持，不依赖 miao 的 calc 规则（与 runAxisAuto 一致）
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
        const localSeedRun = await runGcsimAxis({ calcable, enemyLv, duration: opt.duration ?? null,
          iterations: 30, startEnergy: opt.startEnergy, ignoreBurstEnergy: opt.ignoreBurstEnergy, useKqm: false })
        const localSeed = localSeedRun.ok && localSeedRun.rotationBody
          ? { script: localSeedRun.rotationBody, desc: localSeedRun.rotationText || '本 UID 实测最优轴', duration: localSeedRun.durationSec }
          : null
        const cands = await ropt.collectCandidates({ gcsimIds: ids, useKqm: !!opt.useKqm, localSeed,
          log: m => { optLog.push(m); logger.debug?.(`[手法优化] ${m}`) } })
        if (!cands.length) {
          await this.notice([
            '没有可用种子：本地自动排轴没跑通（请检查面板 / 面板未更新）。',
            '可以先 `生成手法` 让 AI 编一个，跑通后再 `优化手法`。',
          ].join('\n'))
          return true
        }
        // 实跑入口：搜索期低迭代（快），返回 DPS（总伤/dur 消除轴长差异）
        // duration 口径：用户显式给的轴长 > KQM 条目自己的实测时长（脚本自带的
        // for 循环轮数要跑满，否则 exe 默认 90s 会截断 KQM 的 126s 六轮轴）
        const candDur = new Map(cands.map(c => [c.script, c.kqmDuration || null]))
        const evaluate = async (script, iters, durOverride = undefined) => {
          try {
            const dur = durOverride !== undefined ? durOverride : (opt.duration ?? candDur.get(script) ?? null)
            const g = await runGcsimAxis({
              calcable,
              rotation: { rawScript: script, summary: '优化候选', durationSec: null },
              enemyLv,
              iterations: iters || 30,
              duration: dur,
              startEnergy: opt.startEnergy,
              ignoreBurstEnergy: opt.ignoreBurstEnergy,
              useKqm: false,
            })
            if (!g.ok) return { ok: false, dps: 0, reason: g.reason }
            return { ok: true, dps: g.dps || 0, total: g.total, durationSec: g.durationSec }
          } catch (err) {
            return { ok: false, dps: 0, reason: err.message }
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
        if (!seeds.length) {
          await this.notice([
            '候选手法全部实跑失败（脚本通常依赖特定命座/武器，与你的面板不兼容）',
            ...optLog.slice(-3).map(x => `· ${x}`),
          ].join('\n'))
          return true
        }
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
        const seedBestDps = baseline?.dps || 0
        const winnerDps = winner?.dps || 0
        let saved = ''
        if (winner) {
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
        }
        const gainTxt = winner && finalCompared && seedBestDps > 0
          ? `变异提升：${((winnerDps / seedBestDps - 1) * 100).toFixed(1)}%（同 ${finalIterations} 次复验：种子 ${Math.round(seedBestDps).toLocaleString()} → ${Math.round(winnerDps).toLocaleString()}）`
          : winner ? `部分候选复验未通过；有效手法 DPS ${Math.round(winnerDps).toLocaleString()}，提升幅度不确认`
          : '高迭代复验失败，保留原手法且不写入脚本'
        await this.notice([
          winner ? `✓ 手法复验完成（DPS ${Math.round(winnerDps).toLocaleString()}）` : '✗ 变异搜索未收敛，保留种子最优',
          gainTxt,
          `种子：${seedMeta.map(s => `${s.source}${s.id ? `(${s.id.slice(0, 12)})` : ''} ${Math.round(s.dps).toLocaleString()}`).join('；')}`,
          history.length ? `搜索过程（${searchSeedBest?.dps ? '相对30次种子基准' : 'DPS'}）：${history.map(h => `第${h.gen}代${h.bestDps ? (searchSeedBest?.dps ? `+${((h.bestDps / searchSeedBest.dps - 1) * 100).toFixed(1)}%` : Math.round(h.bestDps).toLocaleString()) : '平'}`).join(' → ')}` : '未进入变异代',
          saved ? `已存为脚本「${saved}」：#队伍伤害 ${names.join(',')} 脚本${saved}` : '',
        ].filter(Boolean).join('\n'))
        if (winner) {
          rotation = { rawScript: winner.script, summary: finalCompared && seedBestDps > 0 ? `优化手法（+${((winnerDps / seedBestDps - 1) * 100).toFixed(1)}%）` : '优化手法（复验未确认）', durationSec: winner.dur ?? null }
          if (!opt.explicitDuration) opt.duration = winner.dur ?? null
        } else {
          rotation = { rawScript: seeds[0], summary: '候选种子最优', durationSec: null }
          if (!opt.explicitDuration) opt.duration = null
        }
      } catch (err) {
        logger.error(`[队伍整轴] 优化手法失败: ${err.stack || err.message}`)
        await this.notice(`优化手法失败：${err.message}`)
        return true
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
      if (ids.some(x => !x)) {
        await this.notice(`AI 手法需要全员被 gcsim 支持，缺少映射：${names.filter((n, i) => !ids[i]).join('、')}`)
        return true
      }
      const { members: loaded } = team
      const ctx = await buildCtx(uid, loaded)
      // gcsim 只需要面板与引擎支持，不依赖 miao 的 calc 规则（与 runAxisAuto 一致）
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
          await this.notice(`正在检索 KQM 手法库（${names.join(' / ')}）…`)
          for (const c of exactOnly) {
            const { runGcsimAxis } = await import('./model/axis-gcsim.js')
            const g = await runGcsimAxis({
              calcable,
              rotation: { rawScript: c.script, summary: `KQM ${c.id?.slice(0, 14)}`, durationSec: null },
              enemyLv,
              iterations: 50,
              duration: opt.explicitDuration ? opt.duration : (aiCfg.duration || null),
              startEnergy: opt.startEnergy, ignoreBurstEnergy: opt.ignoreBurstEnergy,
            })
            if (g.ok) { kqmHit = { cand: c, result: g }; break }
            kqmNote = `（${c.id?.slice(0, 14)} 实跑失败：${String(g.reason || '').slice(0, 60)}）`
          }
        } catch (err) {
          kqmNote = `（KQM 检索失败：${err.message}）`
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
          `✓ 已从 KQM 手法库套用现成手法${kqmNote}`,
          formatRotationDisplay(kqmHit.cand.desc),
          '社区原面板总伤：' + fmtInt(kqmHit.cand.kqmTotal),
          '本 UID 实测总伤：' + fmtInt(kqmHit.result.total) + ' / DPS ' + fmtInt(kqmHit.result.dps),
          saved ? `已存为脚本「${saved}」，可直接：#队伍伤害 ${names.join(',')} 脚本${saved}` : '',
          `想在此基础上找更优轴：#队伍伤害 ${names.join(',')} 优化手法`,
        ].filter(Boolean).join('\n'))
        rotation = { rawScript: kqmHit.cand.script, summary: `KQM 手法（${kqmHit.cand.id?.slice(0, 14)}）`, durationSec: null }
        if (!opt.explicitDuration) opt.duration = null
        return this.axisResult({ uid, specs, enemyLv, rotation, team, opts: opt })
      }

      // ② KQM 没有现成手法 → 回落搜索 + LLM 生成（原流程）
      if (!aiCfg.enabled) {
        await this.notice([
          opt.useKqm ? `KQM 手法库没有这支队伍的现成手法${kqmNote}` : '直接发送队伍名称即可本地排轴。',
          'AI 手法生成未启用（锅巴 → 整轴计算 → AI 手法生成）',
          '也可以直接给显式手法：#队伍伤害 桑多涅:重击x2+E+Q, 奥黛塔:E+Q+EE',
        ].join('\n'))
        return true
      }
      if (!aiCfg.tavilyKeys?.length || !aiCfg.llmUrl || !aiCfg.llmKey) {
        await this.notice([
          opt.useKqm ? `KQM 手法库没有这支队伍的现成手法${kqmNote}` : '直接发送队伍名称即可本地排轴。',
          'AI 手法生成缺少配置：需要 Tavily key 与 LLM 端点（锅巴 → 整轴计算）',
        ].join('\n'))
        return true
      }
      await this.notice(`${opt.useKqm ? `KQM 库无现成手法${kqmNote}，改用 AI 生成` : 'AI 生成'}（搜索 + 校验，约 20-40 秒）\n${names.join(' / ')}`)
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
              calcable,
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
        logger.error(`[队伍整轴] AI 生成失败: ${err.stack || err.message}`)
        await this.notice(`AI 生成失败：${err.message}`)
        return true
      }

      if (!aiRes.ok) {
        await this.notice([
          'AI 手法生成失败',
          aiRes.error || '',
          aiRes.attempts ? `校验记录：${aiRes.attempts.map(a => `第${a.round}次 ${a.ok ? '通过' : a.reason}`).join('；')}` : '',
          '',
          aiRes.script ? `最后生成的脚本：\n${aiRes.script}` : '',
        ].filter(Boolean).join('\n'))
        return true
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
    const { uid } = args
    let result
    try {
      result = await runAxisAuto(args)
    } catch (err) {
      logger.error(`[队伍整轴] 计算失败: ${err.stack || err.message}`)
      await this.notice(`整轴计算失败：${err.message}`)
      return true
    }
    if (result.ok === false && result.engine === 'gcsim') {
      return this.notice('强制 gcsim 计算失败，未切换到 miao。\n' + result.reason)
    }
    if (result.noPreset) {
      await this.notice(result.notes.join('\n'))
      return true
    }
    if (!result.members?.length) {
      const miss = result.missing?.length ? `缺少面板：${result.missing.join('、')}` : ''
      const rule = result.noRule?.length ? `无伤害规则：${result.noRule.join('、')}` : ''
      await this.notice([`UID${uid} 没有可计算的角色`, result.fallbackReason, miss, rule, '请先 #更新面板 后重试'].filter(Boolean).join('\n'))
      return true
    }
    return this.sendCard('team-damage-axis', buildAxisView(result))
  }

  /* ==================== AI 面板养成评价（原 miao-ai-rate） ==================== */

  async rate () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const cfg = rateCfg()
    if (cfg.enabled === false) return false

    const charName = String(this.e.msg).replace(/^\s*#角色评价\s*/, '').trim()
    if (!charName) return this.help()

    const cdKey = `Yz:ai-rate:cd:${this.e.user_id}`
    if (await redis.get(cdKey)) {
      await this.notice(`评价冷却中，${cfg.cooldown || 30} 秒后再试`)
      return true
    }
    if (!cfg.llmUrl || !(cfg.llmKey || process.env.MIAO_RATE_LLM_KEY)) {
      await this.notice('未配置评价接口：锅巴 → AI 面板评价 → 接口地址 / 模型 / Key')
      return true
    }
    await redis.set(cdKey, '1', { EX: cfg.cooldown || 30 })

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

    // 3) 评价（含真实伤害模拟）
    let ret
    try {
      ret = await evaluate(uid, charName)
      if (ret.error) { await this.notice(ret.error); return true }
    } catch (err) {
      logger.error(`[AI面板评价] ${err.stack || err.message}`)
      await this.notice(`评价失败：${String(err.message || err).slice(0, 200)}`)
      return true
    }

    try {
      const data = await buildCardData(ret.panel, ret.review, cfg.llmModel, ret.sim)
      return this.sendCard('rate/rate', { ...data, saveId: 'rate-' + ret.panel.uid + '-' + ret.panel.name + '-' + Date.now() })
    } catch (err) {
      logger.error('[AI面板评价] 生成卡片失败: ' + err.message)
      return this.notice('角色评价图片生成失败，请稍后重试。')
    }
  }
}

/* 供离线测试直接调用
 * ⚠ 不能把带 .prototype 的类（TeamProfileDmg）放进这里：Yunzai/TRSS 加载器会遍历
 * 模块所有导出并 new 一遍当插件类，TeamProfileDmg 不继承 plugin 基类、没有 task
 * 字段，collectTask 读 undefined.cron 直接抛「插件加载错误 team-damage」。
 * 需要它时用 export const TeamProfileDmg 单独导出？同样会被遍历 —— 挂到函数属性上。 */
export const __internals = {
  CONFIG, parseTeamInput, parseMemberMods, loadTeamMembers, buildCtx,
  buffsForTarget, buildVariantAvatar,
  ROLE_TEAM_BUFFS, WEAPON_TEAM_BUFFS, ARTIS_TEAM_BUFFS, RESONANCE,
  runAxisCalc, runAxisAuto, buildAxisView,
  parseAxisOptions: text => readAxisArgs(text, CONFIG.axis).opt,
  stripAxisOptions: text => readAxisArgs(text, CONFIG.axis).body,
  EXTRA_DETAILS, AXIS_ACTIONS, filterBuffsByState, parseRotationSpec,
  /** 函数属性不会被加载器 new（无 .prototype 判断走 loadPlugin 的 p?.prototype 检查前的 forEach，
   *  但 forEach 是对所有导出值做 loadPlugin —— loadPlugin 有 p?.prototype 守卫，类不能放这里） */
  get TeamProfileDmg () { return TeamProfileDmg },
}
