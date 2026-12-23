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
 *   #队伍伤害帮助
 *   #队伍伤害 胡桃,钟离,夜兰,莫娜                  整队整轴总伤（旧 #队伍轴，自动排轴）
 *   #队伍伤害 胡桃,钟离,夜兰,莫娜 116155779        指定 UID（9 位数字，位置随意）
 *   #队伍伤害 胡桃换6命换若水换魔女4,钟离,夜兰      换命座 / 换武器 / 换精炼 / 换套装
 *   #队伍单击 胡桃,钟离,夜兰,莫娜                  单次代表技能口径（旧 #队伍伤害）
 *   #角色评价 胡桃                                AI 面板养成评价（原 miao-ai-rate，已并入本插件）
 *
 * ── 依赖与安装 ────────────────────────────────────────────
 *   miao-plugin（面板缓存 + 伤害引擎 + meta 数据），缺失时本插件自动不生效；
 *   安装：把整个 plugins/team-damage/ 目录拷进 Yunzai 的 plugins/ 即可，
 *   无需额外 npm 依赖（lodash / puppeteer 用根目录的）。
 *
 * ── 与 miao 单体口径的关系 ─────────────────────────────────
 * 每人的「代表技能/暴击/期望」= 该角色默认伤害项叠加队友增益后的结果；
 * 支援角色的增益只注入队友，不加自己（部分角色 miao 自己的 calc.js 已自建模，
 * 如钟离减抗、香菱6命，注册表会跳过以免重复计数）。
 */

import lodash from 'lodash'
import fs from 'node:fs'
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
  filterBuffsByState, parseRotationSpec, actionsOf, genericActionRows,
} from './model/axis.js'
import { buildAutoRotation, actionDuration } from './model/rotations.js'
import { buildScheduler, isScheduledBuff } from './model/buffs.js'
import { collectTalentVals } from './model/mechanics.js'
import { abilityZh } from './model/ability-zh.js'
import { fmtModValue } from './model/buff-zh.js'
import { DEFAULT_CONFIG } from './model/defaults.js'
import { CHAR_MAP } from './model/config.js'
import { configureRate } from './model/rate.js'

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
 * 做成可选依赖：缺失时插件整体不生效（query 直接 return false），不报加载错误，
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

const { Character, Player, Weapon, User, ArtifactSet } = _miao?.models || {}
const Avatar = _miao?.models?.Avatar
const ProfileDmg = _miao?.ProfileDmg || class {}
const DmgBuffs = _miao?.DmgBuffs || { getBuffs: (p, b = []) => b }
const Data = _miao?.Data || {}

/**
 * 运行配置（默认值见 model/defaults.js，与锅巴面板共用同一份）。
 *
 * 可被 `plugins/team-damage/config/config.json` 覆盖（Guoba 面板写入）。
 * 文件不存在时用默认值 —— 保证开箱即用，不强制依赖锅巴。
 */
const CONFIG_FILE = path.join(PLUGIN_ROOT, 'config/config.json')

/** 读配置：文件 > 默认值（深合并 axis / display） */
function loadConfig () {
  const cfg = structuredClone(DEFAULT_CONFIG)
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
      Object.assign(cfg, raw)
      cfg.axis = { ...DEFAULT_CONFIG.axis, ...(raw.axis || {}) }
      cfg.display = { ...DEFAULT_CONFIG.display, ...(raw.display || {}) }
      cfg.ai = { ...DEFAULT_CONFIG.ai, ...(raw.ai || {}) }
      cfg.rate = { ...DEFAULT_CONFIG.rate, ...(raw.rate || {}) }
      cfg.gcsim = { ...DEFAULT_CONFIG.gcsim, ...(raw.gcsim || {}) }
    }
  } catch (err) {
    logger.warn?.(`[队伍伤害] 配置文件读取失败，使用默认值：${err.message}`)
  }
  return cfg
}

const CONFIG = loadConfig()
// 评价模块的运行配置与本插件同一份 config.json（rate 段），加载即注入
configureRate({ ...CONFIG.rate, enabled: CONFIG.rate?.enabled !== false })

/**
 * gcsim 引擎准备（非阻塞）。
 *
 * 插件加载时不等待：二进制可能有 37MB，下载要几分钟，绝不能卡住 Yunzai 启动。
 * 后台做三件事：① 已有 exe/wasm 就跳过 ② 缺失且允许自动下载则拉 ③ 打印引擎状态。
 * 下载期间整轴请求会自动回退 miao 机制库并标注近似，不会报错。
 */
let _engineReady = null
function prepareEngine () {
  if (_engineReady) return _engineReady
  _engineReady = (async () => {
    try {
      const [engine, fetchMod] = await Promise.all([
        import('./model/gcsim-engine.js'),
        import('./model/gcsim-fetch.js'),
      ])
      const st = engine.engineStatus()
      if (st.exe || st.wasm) {
        logger.info(`[队伍伤害] gcsim 引擎就绪：${st.active}${st.exe ? `（exe ${(st.exe.size / 1048576).toFixed(0)}MB）` : ''}`)
        return { ok: true, backend: st.active }
      }
      const gcfg = { ...DEFAULT_CONFIG.gcsim, ...(CONFIG.gcsim || {}) }
      if (gcfg.autoDownload === false) {
        logger.warn('[队伍伤害] 未找到 gcsim 二进制，且已关闭自动下载；整轴将回退 miao 机制库（近似值）')
        return { ok: false, reason: 'autoDownload 已关闭' }
      }
      logger.info('[队伍伤害] 未找到 gcsim 引擎，开始后台下载（约 37MB，不影响其他指令）…')
      const r = await fetchMod.ensureBinary({ customUrl: gcfg.downloadUrl || '' })
      if (!r.ok) {
        logger.error(`[队伍伤害] gcsim 下载失败：${r.reason}\n${fetchMod.manualHint()}`)
        return { ok: false, reason: r.reason }
      }
      const v = await fetchMod.verifyBinary(r.path)
      if (!v.ok) {
        logger.error(`[队伍伤害] gcsim 二进制校验失败：${v.reason}`)
        return { ok: false, reason: v.reason }
      }
      logger.info(`[队伍伤害] gcsim 引擎下载完成并校验通过（${fetchMod.GCSIM_VERSION}）`)
      return { ok: true, backend: 'exe', downloaded: true }
    } catch (err) {
      logger.error(`[队伍伤害] 引擎准备失败：${err.message}`)
      return { ok: false, reason: err.message }
    }
  })()
  return _engineReady
}
// 触发后台准备（不 await，不阻塞插件加载）
if (CONFIG.enabled !== false) {
  prepareEngine().catch(() => { /* 已在内部记录 */ })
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
  const fresh = loadConfig()
  for (const k of Object.keys(CONFIG)) {
    if (!(k in fresh)) delete CONFIG[k]
  }
  Object.assign(CONFIG, fresh)
  configureRate(CONFIG.rate || {})
  return CONFIG
}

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

/** 治疗/护盾/加攻值这类「功能项」，不算输出参考 */
const UTILITY_RE = /治疗|护盾|回复|吸收量|加成|提升|减抗|精通|充能/
const isUtilityTitle = t => UTILITY_RE.test(String(t || ''))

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
    // 华彩：召唤倒影得 4 层（C1 6 层），每层全队星烁反应伤害 +15%；奥黛塔在后台时
    // 每秒转移 1 层给队友。转移是渐进的，取 CONFIG.huacaiTransferStacks（默认 2，
    // 按 UID116155779 实战反推的最优拟合值）。
    const stacks = clamp(CONFIG.huacaiTransferStacks, 0, sup.cons >= 1 ? 6 : 4)
    if (stacks > 0) {
      out.push({ title: `奥黛塔华彩转移（${stacks}层，每层15%）：星烁反应伤害提升[stellarConduct]%`, data: { stellarConduct: stacks * 15 } })
    }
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

/** 把 buff title 里的 [key] 占位替换成实际值（仅用于展示；引擎侧由 DmgAttr 替换） */
function fillTitle (buff) {
  let t = typeof buff?.title === 'string' ? buff.title : ''
  for (const [k, v] of Object.entries(buff?.data || {})) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      const text = v >= 1000 ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 10) / 10)
      // 用 split/join 而不是 replace：同一占位符在标题里可能出现多次
      t = t.split(`[${k}]`).join(text)
    }
  }
  return t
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

/** 解析一个成员 token（含「换」后缀）：胡桃换6命换若水 → { name:'胡桃', mods:{...} } */
function parseMemberMods (token) {
  const parts = String(token || '').split('换').map(s => s.trim()).filter(Boolean)
  const name = parts.shift()
  if (!name) return null
  const char = Character.get(name, 'gs')
  if (!char) return null
  const mods = { cons: undefined, affix: undefined, weapon: undefined, set: undefined }
  const unknown = []
  for (const p of parts) {
    let m
    if ((m = /^(?:([1-6一二三四五六])|满)命$/.exec(p))) {
      mods.cons = m[1] ? (CN_NUM[m[1]] || parseInt(m[1])) : 6
      continue
    }
    if ((m = /^(?:精炼|叠影|精)([1-5一二三四五])$/.exec(p)) || (m = /^([1-5一二三四五])(?:精炼|叠影|精)$/.exec(p))) {
      mods.affix = CN_NUM[m[1]] || parseInt(m[1]); continue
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
async function buildVariantAvatar (baseAv, mods = {}) {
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
  tp.setTalent(baseAv.originalTalent, 'original')
  let artisJson = typeof baseAv.artis?.toJSON === 'function' ? baseAv.artis.toJSON() : baseAv.getData('artis')
  // 换套装：沿用当前词条，只把够数的部件替换成目标套装的同名部件（复刻 miao ProfileChange 的做法）
  if (mods.set?.name && artisJson) {
    const as = ArtifactSet.get(mods.set.name, 'gs')
    if (as) {
      artisJson = lodash.cloneDeep(artisJson)
      let left = mods.set.count
      for (let idx = 1; idx <= 5 && left > 0; idx++) {
        if (!artisJson[idx]) continue
        const piece = as.getArti(idx)
        artisJson[idx].id = piece?.getIdByStar(artisJson[idx].star || 5)
        artisJson[idx].name = as.getArtiName(idx)
        artisJson[idx].set = as.name
        left--
      }
    }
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
    if (members.length >= CONFIG.maxMembers) { unknown.push(`${spec.name}（超过4人）`); continue }
    const char = spec.char || Character.get(spec.name, 'gs')
    if (!char) { unknown.push(spec.name); continue }
    if (seen.has(char.id)) continue
    const base = player.getProfile(char.id)
    if (!base || !base.hasData) { missing.push(char.name); continue }
    seen.add(char.id)
    let av = base
    const modText = []
    const needMod = spec.mods.cons !== undefined || spec.mods.affix !== undefined || !!spec.mods.weapon || !!spec.mods.set
    if (needMod) {
      try {
        const variant = await buildVariantAvatar(base, spec.mods)
        if (variant && variant.isProfile) {
          av = variant
          if (spec.mods.cons !== undefined) modText.push(`C${spec.mods.cons}`)
          if (spec.mods.set) modText.push(`${spec.mods.set.name}${spec.mods.set.count}`)
          if (spec.mods.weapon) modText.push(`${spec.mods.weapon}精${variant.weapon?.affix || 1}`)
          else if (spec.mods.affix !== undefined) modText.push(`精${spec.mods.affix}`)
        } else {
          modText.push('换装失败（用原面板）')
        }
      } catch (err) {
        modText.push(`换装失败（${err.message}）`)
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

/* ============================ 逐人计算 ============================ */

function extractItems (full) {
  return Object.values(full?.ret || {}).map(it => {
    if (!it || !it.title) return null
    const avg = parseNum(it.avg)
    const crit = parseNum(it.dmg)
    if (!Number.isFinite(avg) && !Number.isFinite(crit)) return null
    return {
      title: it.title,
      avg: Number.isFinite(avg) ? avg : crit,
      crit: Number.isFinite(crit) ? crit : null,
      text: it.type === 'text',
    }
  }).filter(Boolean)
}

function pickHeadline (single) {
  if (!single || !single.title) return null
  const avg = parseNum(single.avg)
  const crit = parseNum(single.dmg)
  if (!Number.isFinite(avg) && !Number.isFinite(crit)) return null
  return {
    title: single.title,
    avg: Number.isFinite(avg) ? avg : crit,
    crit: Number.isFinite(crit) ? crit : null,
    text: single.type === 'text',
  }
}

/** 输出参考：默认伤害项能当输出就用它，否则取全部输出项里期望更高的 */
function pickRef (items, headline) {
  if (headline && !headline.text && !isUtilityTitle(headline.title) && headline.avg > 0) return { ...headline }
  const dmgItems = items.filter(x => !x.text && !isUtilityTitle(x.title) && x.avg > 0)
  if (!dmgItems.length) return null
  return dmgItems.reduce((a, b) => (b.avg > a.avg ? b : a))
}

async function calcMember (m, enemyLv, extraBuffs = []) {
  const av = m.av
  const ds = {
    id: av.id,
    level: av.level,
    elem: av.elem,
    cons: av.cons,
    attr: av.attr,
    artis: m.sets,
    trees: av.trees || {},
    uid: av.uid,
    talent: lodash.mapValues(av.talent, 'level'),
    weapon: Data.getData(av.weapon, 'name,affix,level'),
    _update: av._update,
  }
  const pd = new TeamProfileDmg(ds, 'gs', [...(m.teamBuffs || []), ...extraBuffs], m.rule)
  const single = await pd.calcData({ enemyLv, mode: 'single' })
  const full = await pd.calcData({ enemyLv, mode: 'profile' })
  return { single, full }
}

/**
 * 队伍总计算。两阶段：
 *   阶段1：全队各算一次（含常驻团队增益）
 *   阶段2：找出输出参考最高的角色，把「切换上场触发」的武器增益（讨龙等）
 *          只加到它头上重算一次
 */
async function runTeamCalc ({ uid, specs, enemyLv = CONFIG.defaultEnemyLv, parseUnknown = [] }) {
  const { members: loaded, missing, unknown } = await loadTeamMembers(uid, specs)
  unknown.push(...parseUnknown)
  const noRule = []
  if (!loaded.length) return { uid: String(uid), enemyLv, members: [], missing, unknown, noRule, total: 0 }

  const ctx = await buildCtx(uid, loaded)
  const calcable = []
  for (const m of ctx.members) {
    if (!m.rule || lodash.isEmpty(m.rule.details)) { noRule.push(m.name); continue }
    calcable.push(m)
  }
  if (!calcable.length) return { uid: String(uid), enemyLv, members: [], missing, unknown, noRule, total: 0 }
  ctx.members = calcable

  // 阶段1
  for (const m of calcable) m.teamBuffs = buffsForTarget(ctx, m, { allowSwitch: false })
  for (const m of calcable) {
    const { single, full } = await calcMember(m, enemyLv)
    m.headline = pickHeadline(single)
    m.items = extractItems(full)
    m.ref = pickRef(m.items, m.headline)
  }

  // 阶段2：切换类增益 → 输出参考最高者
  const withRef = calcable.filter(m => m.ref)
  let mainId = null
  if (withRef.length > 1) {
    mainId = withRef.reduce((a, b) => (b.ref.avg > a.ref.avg ? b : a)).id
    const main = calcable.find(m => m.id === mainId)
    const extra = calcable
      .filter(src => src.id !== mainId)
      .flatMap(src => {
        const wEntry = src.weapon?.name ? WEAPON_TEAM_BUFFS[src.weapon.name] : null
        if (!wEntry?.switch) return []
        try { return wEntry.fn(src, main, ctx) || [] } catch (_) { return [] }
      })
    if (extra.length) {
      const { single, full } = await calcMember(main, enemyLv, extra)
      main.headline = pickHeadline(single)
      main.items = extractItems(full)
      main.ref = pickRef(main.items, main.headline)
      main.teamBuffs = [...main.teamBuffs, ...extra]
      main.switchNote = '（已计入切换上场增益）'
    }
  }

  const total = calcable.reduce((sum, m) => sum + (m.ref?.avg || 0), 0)
  for (const m of calcable) {
    m.share = total > 0 && m.ref ? m.ref.avg / total : 0
  }

  return { uid: String(uid), enemyLv, members: calcable, mainId, missing, unknown, noRule, total }
}

/* ============================ 整轴计算 ============================ */

/** 带补充伤害项与指定增益集的伤害项映射 */
async function axisMemberMap (ctx, member, state, enemyLv, explicitBuffs = null) {
  const av = member.av
  const extra = EXTRA_DETAILS[member.name] || []
  const rule = { ...member.rule, details: [...member.rule.details, ...extra] }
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
 * ── 两条路径（自动选择）────────────────────────────────
 *   ① gcsim 直算（首选）：4 人全部被 WASM 支持时，交给真状态机逐帧模拟。
 *      跳数/层数/锁面板/能量/反应全靠涌现，无人工参数 → 精度最高。
 *   ② miao 机制库（回退）：有角色未被 WASM 实装时（如桑多涅），
 *      用手工建模的伤害项 + 时序增益调度器，输出标注「近似」。
 *
 * @param uid        UID
 * @param specs      队伍成员（parseTeamInput 结果）
 * @param enemyLv    敌人等级
 * @param rotation   显式手法（parseRotationSpec 结果）或 null（自动排轴）
 * @param opts       { preferGcsim=true, iterations, duration, startEnergy, ignoreBurstEnergy, dualCaliber }
 * @returns { engine, rotationText, durationSec, members[], total, dps, maxHit, notes[] }
 */
async function runAxisAuto ({ uid, specs, enemyLv = CONFIG.defaultEnemyLv, rotation = null, opts = {} }) {
  const engine = opts.engine || 'auto'
  const preferGcsim = engine !== 'miao' && opts.preferGcsim !== false
  if (preferGcsim) {
    try {
      const { runGcsimAxis } = await import('./model/axis-gcsim.js')
      // 先取成员（含面板）
      const { members: loaded, missing, unknown } = await loadTeamMembers(uid, specs)
      if (loaded.length) {
        const ctx = await buildCtx(uid, loaded)
        // gcsim 只需要面板与当前引擎支持，不依赖 miao 的 calc 规则。
        // 之前这里要求“每人都有 miao 规则”才走 gcsim，miao 缺新角色规则时会
        // 直接回退到机制库，再把没有匹配到伤害项的角色过滤掉，表现为卡片漏人。
        if (ctx.members.length) {
          const g = await runGcsimAxis({
            calcable: ctx.members, rotation, enemyLv,
            duration: opts.duration || null,   // 0 = 自动（一轮：主C站场窗口）
            iterations: opts.iterations ?? 1,
            startEnergy: opts.startEnergy ?? null,
            ignoreBurstEnergy: opts.ignoreBurstEnergy ?? false,
            dualCaliber: opts.dualCaliber ?? false,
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
                g.distribution ? `期望分布：${fmtInt(g.distribution.min)} ~ ${fmtInt(g.distribution.max)}（sd ${fmtInt(g.distribution.sd)}）` : '',
                g.failedIterations ? `有 ${g.failedIterations} 次迭代模拟失败（已排除出统计）` : '',
                g.warnings?.length ? `动作降级：${g.warnings.slice(0, 4).join('；')}${g.warnings.length > 4 ? ` 等 ${g.warnings.length} 条` : ''}` : '',
              ].filter(Boolean),
            }
          }
          // gcsim 失败（如角色不支持）→ 记录原因并回退
          opts._gcsimFail = g.unsupported
            ? `WASM 未实装：${g.unsupported.join('、')}`
            : g.reason
        }
      }
    } catch (err) {
      opts._gcsimFail = `gcsim 路径异常：${err.message}`
    }
  }
  // 回退：miao 机制库路径
  const r = await runAxisCalc({ uid, specs, enemyLv, rotation, opts })
  if (r && !r.noPreset) {
    r.engine = 'miao'
    r.notes = [...(r.notes || []), opts._gcsimFail ? `已回退到 miao 机制库（${opts._gcsimFail}）` : '引擎：miao 机制库（近似）']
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
async function runAxisCalc ({ uid, specs, enemyLv = CONFIG.defaultEnemyLv, rotation = null, opts = {} }) {
  const { members: loaded, missing, unknown } = await loadTeamMembers(uid, specs)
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
  if (opts.iterations > 1) ignoredOpts.push(`迭代=${opts.iterations}`)
  if (opts.startEnergy != null) ignoredOpts.push(`开局能量=${opts.startEnergy}`)
  if (opts.ignoreBurstEnergy) ignoredOpts.push('忽略能量限制')
  if (opts.dualCaliber) ignoredOpts.push('双口径')
  if (ignoredOpts.length) notes.push(`miao 机制库不支持 ${ignoredOpts.join('、')}，已忽略`)
  let segs = []
  let rotationText = ''
  let durationSec = null
  let durationLabel = ''
  let timeline = null   // 自动拼轴时的时间线（供时序增益使用）
  if (rotation && rotation.list?.length) {
    const byName = new Map(calcable.map(m => [m.name, m]))
    for (const item of rotation.list) {
      const member = byName.get(item.name) || calcable.find(m => m.name === item.name)
      if (!member) { notes.push(`未识别角色：${item.name}`); continue }
      for (const { action, n } of item.actions) {
        if (!AXIS_ACTIONS[member.name]?.[action]) {
          notes.push(`${member.name} 无「${action}」动作（可用：${actionsOf(member.name).join('/') || '无'}）`)
          continue
        }
        for (let i = 0; i < n; i++) segs.push([member.name, action, 'full'])
      }
    }
    rotationText = rotation.list.map(x => `${x.name} ${x.actions.map(a => a.action + (a.n > 1 ? `×${a.n}` : '')).join('+')}`).join(' ｜ ')
    notes.push('显式手法：全部增益按「满 buff」计（不模拟增益时序）')
  } else {
    // 自动拼轴：按角色默认手法（排列搜索挑出场序在 gcsim 路径，miao 兜底用启发式序）
    const auto = buildAutoRotation(calcable.map(m => m.name), loadFrames())
    if (auto.segs.length) {
      // 转成 [角色名, 动作, 状态] 三元组（状态先占位，下面按时间线算真实档位）
      segs = auto.segs.map(s => [s[0], s[1], 'auto'])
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
  // 自动拼轴：构造增益调度器，按时序注入（剔除注册表里已接管的同类增益，避免双重计数）
  let scheduler = null
  const memberByName = Object.fromEntries(calcable.map(m => [m.name, m]))
  if (timeline) {
    // 收集天赋数值表（增益 ref 按技能实际等级解析，不再手填常量）
    for (const m of calcable) {
      try { m._talentVals = collectTalentVals(m) } catch (err) { logger.debug?.(`[队伍伤害] ${m.name} 天赋数值收集失败: ${err.message}`) }
    }
    scheduler = buildScheduler(timeline, memberByName)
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
    if (!scheduler) return null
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

/* ============================ 视图 / 文本 ============================ */

/**
 * 解析 #队伍伤害 的可选参数（从指令正文里提取，不干扰角色名解析）。
 *   迭代=200 / iter=200        迭代次数（>1 走 gcsim aggregator）
 *   轴长=60 / 时长=60 / dur=60  轴长（秒）
 *   能量=0 / energy=0          开局能量（默认 gcsim 满能量）
 *   忽略能量 / ignore_energy   忽略爆发能量限制
 *   双口径 / dual              同时输出期望 + 全暴击
 */
function parseAxisOptions (text) {
  const s = String(text || '')
  // 先取锅巴面板配置的默认值，指令参数再覆盖
  const cfgAxis = CONFIG.axis || {}
  const opt = {
    iterations: cfgAxis.iterations > 1 ? cfgAxis.iterations : 1,
    duration: cfgAxis.duration > 0 ? cfgAxis.duration : null,
    startEnergy: cfgAxis.startEnergy >= 0 ? cfgAxis.startEnergy : null,
    ignoreBurstEnergy: !!cfgAxis.ignoreBurstEnergy,
    dualCaliber: !!cfgAxis.dualCaliber,
    engine: cfgAxis.engine || 'auto',
  }
  let m
  if ((m = /(?:迭代|iter)\s*[=:：]\s*(\d+)/i.exec(s))) opt.iterations = Math.max(1, Math.min(2000, parseInt(m[1], 10)))
  if ((m = /(?:轴长|时长|dur(?:ation)?)\s*[=:：]\s*([\d.]+)/i.exec(s))) opt.duration = parseFloat(m[1])
  if ((m = /(?:能量|energy)\s*[=:：]\s*(\d+)/i.exec(s))) opt.startEnergy = parseInt(m[1], 10)
  if (/(?:忽略能量|ignore_?energy)/i.test(s)) opt.ignoreBurstEnergy = true
  if (/(?:双口径|dual)/i.test(s)) opt.dualCaliber = true
  if (/(?:单口径|no_?dual)/i.test(s)) opt.dualCaliber = false
  // 参考手法库 id（KQM / 提瓦特工作台）：#队伍伤害 队伍 参考=cdz8FgbKf7wk
  if ((m = /(?:参考|ref)\s*[=:：]\s*([\w-]+)/i.exec(s))) opt.refId = m[1]
  return opt
}

/** 从指令里剥掉参数片段（避免被当成角色名） */
function stripAxisOptions (text) {
  return String(text || '')
    .replace(/(?:迭代|iter)\s*[=:：]\s*\d+/gi, ' ')
    .replace(/(?:轴长|时长|dur(?:ation)?)\s*[=:：]\s*[\d.]+/gi, ' ')
    .replace(/(?:能量|energy)\s*[=:：]\s*\d+/gi, ' ')
    .replace(/(?:参考|ref)\s*[=:：]\s*[\w-]+/gi, ' ')
    .replace(/(?:优化|最优|optimize)\s*(?:手法)?\s*(?:[=:：]\s*\d+)?/gi, ' ')
    .replace(/(?:生成|ai)\s*(?:手法)?\s*(?:[=:：]\s*\d+)?/gi, ' ')
    .replace(/(?:忽略能量|ignore_?energy|双口径|单口径|no_?dual|dual)/gi, ' ')
    .trim()
}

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

function buildCardView (result) {
  const { members, total, enemyLv } = result
  const view = {
    uid: result.uid,
    enemyText: `Lv${enemyLv}`,
    mainTag: '输出参考',
    totalText: fmtShort(total),
    totalFull: fmtInt(total),
    members: members.map(m => {
      const ref = m.ref
      const items = (m.items || [])
        .filter(x => !x.text && !isUtilityTitle(x.title))
        .sort((a, b) => b.avg - a.avg)
        .slice(0, 4)
        .map(x => ({
          title: x.title,
          avg: fmtInt(x.avg),
          crit: x.crit != null ? fmtInt(x.crit) : '-',
          isRef: !!(ref && ref.title === x.title),
        }))
      return {
        name: m.name,
        face: memberFace(m.char),
        elemZh: m.elemZh,
        elemCls: ELEM_CLS[m.elemZh] || 'hydro',
        level: m.level,
        cons: m.cons,
        consText: `C${m.cons}`,
        weaponName: m.weapon?.name || '',
        weaponIcon: weaponIcon(m.weapon?.name),
        weaponAffix: `精${m.weapon?.affix || 1}`,
        modText: (m.modText || []).join('·'),
        refTitle: ref ? ref.title : '无可计伤害项',
        refAvg: ref ? fmtInt(ref.avg) : '-',
        refCrit: ref && ref.crit != null ? fmtInt(ref.crit) : '-',
        hasRef: !!ref,
        isMain: m.id === result.mainId,
        shareText: ref ? (m.share * 100).toFixed(1) + '%' : '-',
        sharePct: Math.max(0, Math.min(100, m.share * 100)).toFixed(1),
        items,
        teamBuffs: (m.teamBuffs || []).map(b => ({ text: fillTitle(b) })),
        switchNote: m.switchNote || '',
      }
    }),
    notes: [
      '本地计算：miao 伤害引擎 + 真实面板，无小程序接口依赖',
      '期望 = 按暴击率加权；参考值为「单次代表技能」，非完整循环轴 DPS',
      '参考占比只用于粗略对比（各角色代表技能不同，不等于实际 DPS 占比）',
      '队伍增益由支援角色的真实面板与天赋等级现算，仅注入队友',
      `敌人 Lv${enemyLv}；可先用 #更新面板 补齐缺失角色`,
    ],
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
  }
  return view
}

function buildTeamText (result) {
  const lines = [`【队伍单击】UID${result.uid} · 敌人Lv${result.enemyLv}`]
  if (result.missing?.length) lines.push(`缺少面板：${result.missing.join('、')}（先 #更新面板）`)
  if (result.noRule?.length) lines.push(`无伤害规则：${result.noRule.join('、')}`)
  if (result.unknown?.length) lines.push(`未识别：${result.unknown.join('、')}`)
  for (const m of result.members) {
    lines.push('')
    lines.push(`◆ ${m.name}（C${m.cons} · ${m.weapon?.name || '无武器'}精${m.weapon?.affix || 1}${m.modText?.length ? ' · ' + m.modText.join('·') : ''}）`)
    if (m.ref) {
      lines.push(`  参考：${m.ref.title}${m.id === result.mainId ? ' ★' : ''}`)
      lines.push(`  暴击 ${m.ref.crit != null ? fmtInt(m.ref.crit) : '-'} / 期望 ${fmtInt(m.ref.avg)}（参考占比 ${(m.share * 100).toFixed(1)}%）`)
    } else {
      lines.push('  无可计伤害项')
    }
    const others = (m.items || []).filter(x => !x.text && !isUtilityTitle(x.title) && x.title !== m.ref?.title).sort((a, b) => b.avg - a.avg).slice(0, 2)
    for (const o of others) lines.push(`  · ${o.title}：${fmtInt(o.avg)}`)
    if (m.teamBuffs?.length) lines.push(`  队伍增益：${m.teamBuffs.map(b => fillTitle(b)).join('；')}`)
  }
  lines.push('')
  lines.push(`参考合计：${fmtInt(result.total)}（${fmtShort(result.total)}）· 单次代表技能期望之和，非完整循环轴`)
  return lines.join('\n')
}

/* ============================ 整轴视图 / 文本 ============================ */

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
      hitLog: d.showHitLog,
      hitLogWithBuffs: d.hitLogWithBuffs,
      timeline: d.showTimeline,
      histogram: d.showHistogram,
      sources: d.showSources,
      stellarStacks: d.showStellarStacks,
    },
    uid: result.uid,
    enemyText: `Lv${result.enemyLv}`,
    engineLabel: result.engine === 'gcsim' ? 'gcsim 真状态机' : 'miao 机制库（近似）',
    engineFallback: result.engine !== 'gcsim',
    rotationText: result.rotationText,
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
      // lolomi 风格：横幅立绘（gacha.webp）+ 侧头（side.webp）
      splash: safeAsset(m.char?.imgs?.gacha || ''),
      side: safeAsset(m.char?.imgs?.side || ''),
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
        action: r.action,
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
    // 星超导·极星辉域层数（gcsim 路径按源码规则重放得出）
    stellar: (() => {
      const s = result.stellar
      if (!s || !s.samples) return null
      return {
        max: s.max,
        avg: s.avg,
        mult: s.mult.toFixed(2),
        multAvg: s.multAvg.toFixed(2),
        note: `峰值 ${s.max} 层 / 均值 ${s.avg} 层，对应反应倍率 ×${s.mult.toFixed(2)}（4s 结算一次，上限 12 层，0.1s ICD 计层）`,
      }
    })(),
    // 逐击伤害列表（gcsim 单次取样）：时间 / 角色 / 招式 / 这一击的伤害 / 生效增益
    hitLog: (() => {
      const h = result.hitLog
      if (!h?.hits?.length) return null
      const fmtT = t => (t == null ? '-' : `${t.toFixed(2)}s`)
      const byDamage = d.hitLogSort === 'damage'
      const limit = Math.max(1, Math.min(500, d.hitLogLimit || 40))
      const sorted = [...h.hits].sort(byDamage
        ? (a, b) => b.damage - a.damage                    // 按伤害降序
        : (a, b) => (a.t ?? 0) - (b.t ?? 0))               // 按时间（默认）
      return {
        total: fmtInt(h.total),
        count: h.hits.length,
        shown: Math.min(limit, sorted.length),
        sortLabel: byDamage ? '按伤害降序' : '按时间排序',
        withBuffs: !!d.hitLogWithBuffs,
        hits: sorted.slice(0, limit).map(x => ({
          t: fmtT(x.t),
          char: x.char,
          title: x.title || x.ability,
          damage: fmtInt(x.damage),
          crit: x.crit,
          shareText: (x.share * 100).toFixed(1) + '%',
          // 乘区摘要：倍率 / 增伤 / 暴击 / 防御 / 抗性 / 反应
          zones: x.zones
            ? {
                talent: `${(x.zones.talent * 100).toFixed(1)}%`,
                bonus: `+${(x.zones.bonusDmg * 100).toFixed(0)}%`,
                crit: `${(x.zones.critRate * 100).toFixed(0)}%/${(x.zones.critDmg * 100).toFixed(0)}%`,
                defMod: `${(x.zones.defMod * 100).toFixed(0)}%`,
                resMod: `${(x.zones.resMod * 100).toFixed(0)}%`,
                react: x.zones.reactMult ? `×${x.zones.reactMult.toFixed(2)}` : '',
                em: Math.round(x.zones.em),
              }
            : null,
          // 生效增益（只列 status: added 的）。同名 mod 会由多个来源重复挂载
          //（如天之美赐2pc + 4pc载体都加火伤），这里按 rawKey 合并并累加数值
          buffs: (x.buffs || []).map(b => {
            const merged = new Map()
            for (const m of b.mods) {
              const key = m.rawKey || m.label
              const prev = merged.get(key)
              if (prev) {
                prev.raw += Number(m.rawNum) || 0
                prev.value = fmtModValue(key, prev.raw, m.pct)
              } else {
                merged.set(key, {
                  label: m.label,
                  raw: Number(m.rawNum) || 0,
                  pct: m.pct,
                  value: m.value,
                })
              }
            }
            return {
              name: b.name,
              permanent: b.permanent,
              mods: [...merged.values()].map(m => `${m.label}${m.value}`).join(' '),
            }
          }),
          buffCount: (x.buffs || []).length,
        })),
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
      // 只在柱子够高时标注次数，避免挤在一起
      return {
        iterations: h.iterations,
        mean: fmtInt(h.mean),
        sd: fmtInt(h.sd),
        range: `${fmtInt(h.min)} ~ ${fmtInt(h.max)}`,
        bins: h.bins.map(b => ({
          label: fmtShort(b.lo),
          count: b.count,
          h: Math.max(6, Math.round(b.count / maxC * 100)),
          showLabel: b.count / maxC >= 0.35,
        })),
      }
    })(),
    notes: [
      result.engine === 'gcsim'
        ? '引擎：gcsim 真状态机逐帧模拟（跳数/层数/锁面板/反应为涌现结果）'
        : '引擎：miao 机制库（近似；有角色未被 gcsim 实装）',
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

function buildAxisText (result) {
  const lines = [`【队伍伤害·整轴】UID${result.uid} · 敌人Lv${result.enemyLv}`]
  if (result.rotationText) lines.push(`手法：${result.rotationText}`)
  if (result.missing?.length) lines.push(`缺少面板：${result.missing.join('、')}（先 #更新面板）`)
  if (result.noRule?.length) lines.push(`无伤害规则：${result.noRule.join('、')}`)
  if (result.unknown?.length) lines.push(`未识别：${result.unknown.join('、')}`)
  for (const m of result.members || []) {
    lines.push('')
    lines.push(`◆ ${m.name}（C${m.cons} · ${m.weapon?.name || '无武器'}精${m.weapon?.affix || 1}） 期望 ${fmtInt(m.total)}（${(m.share * 100).toFixed(1)}%）｜全暴击 ${fmtInt(m.totalCrit || 0)}`)
    for (const r of m.rows || []) {
      const times = r.times > 1 ? `×${r.times}` : ''
      const detail = r.parts.map(p => `${p.title}${p.n > 1 ? `×${p.n}` : ''}`).join(' + ')
      lines.push(`  · ${r.action}${times}｜${AXIS_STATE_LABELS[r.state] || r.state}｜${detail}：期望 ${fmtInt(r.total)} / 暴击 ${fmtInt(r.totalCrit || 0)}`)
    }
  }
  lines.push('')
  if (result.durationSec) {
    lines.push(`轴长 ${result.durationSec}s`)
    lines.push(`期望总伤 ${fmtInt(result.total)}（${fmtShort(result.total)}）｜ DPS ${fmtInt(result.dps)}`)
    lines.push(`全暴击总伤 ${fmtInt(result.totalCrit || 0)}（${fmtShort(result.totalCrit || 0)}）｜ DPS ${fmtInt(result.dpsCrit || 0)}`)
  } else {
    lines.push(`期望总伤 ${fmtInt(result.total)}（${fmtShort(result.total)}）`)
    lines.push(`全暴击总伤 ${fmtInt(result.totalCrit || 0)}（${fmtShort(result.totalCrit || 0)}）`)
  }
  if (result.maxHit) {
    // miao 路径给 crit（暴击值），gcsim 路径给 value（该击伤害）
    const v = result.maxHit.value ?? result.maxHit.crit
    const extra = result.maxHit.frame != null ? `（第 ${result.maxHit.frame} 帧）` : ''
    lines.push(`最强一击：${result.maxHit.char} · ${result.maxHit.title} = ${fmtInt(v)}${extra}`)
  }
  if (result.notes?.length) { lines.push(''); for (const n of result.notes) lines.push(`注：${n}`) }
  return lines.join('\n')
}

/* ============================ 用户自定义 gcsim 脚本 ============================ */

/** 脚本目录：plugins/team-damage/config/scripts/<名字>.txt */
const SCRIPT_DIR = path.join(PLUGIN_ROOT, 'config', 'scripts')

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
  if (typeof ret === 'object' && ret.type) return ret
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

/* ==================== 队伍反应 / 附着推演（输入解析 + 文本） ==================== */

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

/** 生成反应推演文本 */
function buildReactionText (analysis, parsed) {
  const lines = ['【元素附着 / 反应推演】']
  const chars = [...new Set(analysis.steps.map(s => s.char))]
  lines.push(`角色：${chars.join('、')}　共 ${analysis.steps.length} 击，轴长 ${analysis.duration.toFixed(1)}s`)
  lines.push('')
  lines.push('时刻   角色    动作      元素量   ICD     反应        场上附着')
  const RN = { vaporize: '蒸发', melt: '融化', overload: '超载', superconduct: '超导', electroCharged: '感电', freeze: '冻结', swirl: '扩散', crystallize: '结晶', bloom: '绽放', quicken: '原激化' }
  for (const s of analysis.steps) {
    const aura = Object.entries(s.auraAfter).map(([k, v]) => `${EL_ZH[k]}${v.toFixed(2)}`).join(' ') || '-'
    const rn = s.reaction ? (RN[s.reaction] || s.reaction) : '—'
    lines.push(
      `${s.t.toFixed(1).padStart(5)}s ${s.char.padEnd(6)} ${String(s.move).padEnd(9)} ` +
      `${s.elem ? (s.u + 'U' + (s.elemZh || '')).padEnd(6) : '—'.padEnd(6)} ` +
      `${(s.icdPass ? '过' : '冷却').padEnd(7)} ${rn.padEnd(11)} ${aura}`,
    )
  }
  lines.push('')
  lines.push(`反应统计：${analysis.summary}`)
  for (const [c, v] of Object.entries(analysis.byChar)) {
    lines.push(`  ${c}：${v.reacted}/${v.total} 击触发反应${Object.keys(v.reactions).length ? '（' + Object.entries(v.reactions).map(([k, n]) => `${RN[k] || k}×${n}`).join(' ') + '）' : ''}`)
  }
  const unmatched = analysis.unmatched || 0
  if (unmatched) lines.push(`\n注：${unmatched} 个动作未在附着表中匹配到带元素的招式，按 1U 估算`)
  return lines.join('\n')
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
        { reg: /^\s*#?队伍(伤害|轴|单击|单次)(帮助|说明|教程|用法|怎么用|怎么玩)\s*$/, fnc: 'help' },
        { reg: /^\s*#?队伍反应(帮助|说明)\s*$/, fnc: 'reactionHelp' },
        { reg: /^\s*#?队伍(反应|附着)\s+[\s\S]+$/, fnc: 'reaction' },
        { reg: /^\s*#?队伍(循环|充能|回转)\s*[\s\S]*$/, fnc: 'particles' },
        { reg: /^\s*#?队伍校准\s*[\s\S]*$/, fnc: 'calibrate' },
        { reg: /^\s*#?队伍参考手法\s*[\s\S]*$/, fnc: 'refRotations' },
        { reg: /^\s*#?队伍时序(帮助|说明|教程|用法)\s*$/, fnc: 'timelineHelp' },
        { reg: /^\s*#?队伍时序\s*[\s\S]+$/, fnc: 'timeline' },
        // 整轴指令：#队伍伤害（新名）/ #队伍轴（旧名，保留别名）/ #队伍手法 / #队伍轴伤
        { reg: /^\s*#?队伍(伤害|整?轴|手法|轴伤)[\s\S]*$/, fnc: 'axis' },
        // 单次代表技能口径（旧 #队伍伤害）：#队伍单击 / #队伍单次
        { reg: /^\s*#?队伍(单击|单次)[\s\S]*$/, fnc: 'query' },
        // AI 面板养成评价（原 miao-ai-rate 插件，已并入本插件）
        { reg: /^\s*#?(评价帮助|角色评价帮助)\s*$/, fnc: 'rateHelp' },
        { reg: /^\s*#?角色评价\s*[\s\S]+$/, fnc: 'rate' },
      ],
    })
  }

  /**
   * 通用暖色信息卡：把「标题 + 若干段（行文字 / 键值对 / 表格）」渲染成图片。
   * 所有原本 e.reply(text) 的指令都走这里，不再有纯文字版。
   * @param {{title, subtitle?, badge?, footer?, sections:Array}} data
   * @returns {Promise<boolean>} true=出图成功
   */
  async replyInfoCard (data) {
    let img = null
    try {
      img = await renderCard(this.e, 'warm-info', data)
    } catch (err) {
      logger.error(`[队伍伤害] 信息卡渲染失败: ${err.stack || err.message}`)
    }
    if (img) { await this.e.reply(img); return true }
    // 渲染失败兜底：拼成纯文字发出去（不静默丢内容）
    const lines = [data.title]
    for (const s of data.sections || []) {
      lines.push('', `【${s.title}】`)
      for (const r of s.rows || []) lines.push(`${r.k}：${r.v}`)
      for (const l of s.lines || []) lines.push(String(l).replace(/<[^>]+>/g, ''))
      if (s.table?.length) for (const row of s.table) lines.push(row.map(c => (typeof c === 'object' ? c.v : c)).join('  '))
    }
    if (data.footer) lines.push('', data.footer)
    await this.e.reply(lines.join('\n'))
    return true
  }

  async help () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    // 引擎状态（exe 优先 / wasm 兜底 / 都缺失）
    let engineLine = '检测中…'
    try {
      const runner = await import('./model/gcsim-runner.js')
      const st = await runner.engineInfo()
      if (st.active === 'exe') engineLine = `gcsim exe（${(st.exe.size / 1048576).toFixed(0)}MB，支持全部新角色）`
      else if (st.active === 'wasm') engineLine = 'gcsim WASM（旧版，部分新角色不支持；可自动升级为 exe）'
      else engineLine = '未就绪（整轴将回退 miao 机制库近似值；重启可自动下载）'
    } catch { engineLine = '状态读取失败' }
    const cmd = t => `<span class="cmd">${t}</span>`
    const dim = t => `<span class="dim">${t}</span>`
    return this.replyInfoCard({
      title: '队伍伤害·本地计算',
      subtitle: 'gcsim 真状态机 + 真实面板',
      badge: '不经过小程序接口',
      footer: 'team-damage · 本地计算',
      sections: [
        {
          title: '整队整轴',
          sub: '自动排轴 / KQM 套用',
          lines: [
            cmd('#队伍伤害 胡桃,钟离,夜兰,莫娜') + dim('　整队整轴总伤'),
            cmd('#队伍伤害 胡桃,钟离,夜兰,莫娜 116155779') + dim('　指定 UID'),
            cmd('#队伍伤害 胡桃换6命换若水换魔女4,钟离') + dim('　换命座/武器/精炼/套装'),
            cmd('#队伍伤害 … 优化手法') + dim('　KQM 套用 + 变异搜索找最高 DPS'),
            cmd('#队伍伤害 … 生成手法') + dim('　KQM 优先，无则 AI 搜索+校验'),
            cmd('#队伍伤害 … 参考=cdz8FgbKf7wk') + dim('　用参考手法跑你的面板'),
            dim('#队伍轴 … 旧指令名，等同 #队伍伤害'),
          ],
        },
        {
          title: '单次代表技能',
          lines: [
            cmd('#队伍单击 胡桃,钟离,夜兰,莫娜') + dim('　单次代表技能期望'),
          ],
        },
        {
          title: '附着 / 充能 / 时序 / 校准',
          lines: [
            cmd('#队伍反应 胡桃E,A1,重击,重击') + dim('　附着/反应/ICD 逐击推演'),
            cmd('#队伍循环 胡桃,夜兰,莫娜,钟离') + dim('　产球 + 充能估算'),
            cmd('#队伍时序 胡桃,夜兰,E Q 重击5') + dim('　本地离散事件模拟'),
            cmd('#队伍校准 胡桃,钟离,夜兰,莫娜') + dim('　面板对齐 gcsim'),
            cmd('#队伍参考手法 [关键词]') + dim('　他人手法列表'),
          ],
        },
        {
          title: '说明',
          lines: [
            dim('· 需先') + ' #更新面板' + dim('；缺谁提示谁'),
            dim('· 队伍增益按支援角色真实面板现算'),
            dim('· #队伍伤害 = 整队整轴总伤；#队伍单击 = 单次代表技能期望'),
            dim('· 引擎：') + engineLine,
            cmd('#角色评价 胡桃') + dim('　AI 面板养成评价（出图）'),
            cmd('#角色评价帮助') + dim('　评价功能说明'),
          ],
        },
      ],
    })
  }

  async reactionHelp () {
    const cmd = t => `<span class="cmd">${t}</span>`
    const dim = t => `<span class="dim">${t}</span>`
    return this.replyInfoCard({
      title: '队伍反应·附着推演',
      subtitle: '元素量 + ICD 逐击',
      badge: '与官方服务端一致',
      footer: 'team-damage · 本地附着引擎',
      sections: [
        {
          title: '用法',
          lines: [
            cmd('#队伍反应 胡桃E,A1,重击,重击,重击'),
            cmd('#队伍反应 胡桃E,A1,重击 | 夜兰Q,水箭') + dim('　用 | 分段不同角色'),
          ],
        },
        {
          title: '说明',
          lines: [
            dim('· 支持写法：角色名+招式（胡桃E / 胡桃重击 / 夜兰Q）'),
            dim('· 不写间隔时按该角色动作标准间隔自动排轴（约 0.9s/次）'),
            dim('· 输出：每击的元素量、是否过 ICD、触发反应、事后附着量'),
            dim('· 附着引擎与官方服务端逐击结果一致（抓包 8/8 复现）'),
          ],
        },
      ],
    })
  }

  async timelineHelp () {
    const cmd = t => `<span class="cmd">${t}</span>`
    const dim = t => `<span class="dim">${t}</span>`
    return this.replyInfoCard({
      title: '队伍时序·本地模拟',
      subtitle: '离散事件逐击推演',
      badge: '不依赖 gcsim',
      footer: 'team-damage · 本地模拟',
      sections: [
        {
          title: '用法',
          lines: [
            cmd('#队伍时序 胡桃,夜兰,E Q 重击5') + dim('　自动排轴'),
            cmd('#队伍时序 胡桃,夜兰 20秒') + dim('　指定轴长'),
          ],
        },
        {
          title: '说明',
          lines: [
            dim('· 每一下都能审计「吃了什么 buff、敌人身上有什么元素」'),
            dim('· 动作关键字：E / Q / 普攻 / 重击 / 下落，可带次数（重击5）'),
            dim('· 增益到期自动失效（狼末 12s、幻灭4 等），逐击判定'),
            dim('· 双冰共鸣按敌人是否冰附着/冻结实时判定'),
            dim('· 输出：总伤/DPS、逐击明细、反应分布、充能需求反推'),
            dim('· #队伍伤害 = gcsim 真状态机（最准）；#队伍时序 = 本地模拟（可解释每一步）'),
          ],
        },
      ],
    })
  }

  /** 元素附着/反应时序推演： #队伍反应 胡桃E,A1,重击,重击 | 夜兰Q,水箭 */
  async reaction () {
    if (!CONFIG.enabled) return false
    const e = this.e
    const seg = String(e.msg || '').replace(/^\s*#?队伍(反应|附着)/, '').trim()
    if (!seg) return this.reactionHelp()
    let parsed
    try {
      parsed = parseReactionInput(seg)
    } catch (err) {
      await e.reply(`解析失败：${err.message}`)
      return true
    }
    if (!parsed.steps.length) {
      await e.reply(`没识别出动作。示例：#队伍反应 胡桃E,A1,重击,重击`)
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
      footer: 'team-damage · 本地附着引擎（与官方服务端逐击一致）',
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
    const e = this.e
    const rest = String(e.msg || '').replace(/^\s*#?队伍(循环|充能|回转)/, '').trim()
      .replace(/(^|[^\d])((?:18|[1-9])\d{8})(?!\d)/, ' ').trim()
    const { specs } = parseTeamInput(rest)
    if (!specs.length) {
      await e.reply('用法：#队伍循环 胡桃,夜兰,莫娜,钟离\n按角色招式产出元素微粒估算回能与充能需求。')
      return true
    }
    const lines = ['【元素微粒 / 充能估算】', '']
    let uid = await resolveUid(e)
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
    let rest = String(e.msg || '').replace(/^\s*#?队伍时序/, '').trim()
    if (!rest) return this.timelineHelp()

    // 轴长（可选）：20秒 / 20s
    let duration = 0
    const dm = /(\d+)\s*(?:秒|s)\b/i.exec(rest)
    if (dm) { duration = parseInt(dm[1], 10); rest = rest.replace(dm[0], ' ').trim() }

    // UID：消息里显式给了 9 位数字就用它（与 #队伍伤害 一致，位置随意）
    const uidInMsg = (String(rest).match(/(?:^|[^\d])((?:18|[1-9])\d{8})(?!\d)/) || [])[1]
    const uid = uidInMsg || await resolveUid(e)
    if (!/^(18|[1-9])[0-9]{8}$/.test(uid)) {
      await e.reply('未绑定 UID：请先发送 #绑定UID，或发送 #uid 查看当前绑定')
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
    const leftovers = []
    charPart = charPart.split(/[\s,，、。|;；]+/).filter(Boolean).map(tok => {
      const m = /^(普攻|重击|下落|E|Q)(\d*)$/i.exec(tok)
      if (m) { actTokens.push({ owner: null, act: m[1], num: m[2] }); return '' }
      return tok
    }).filter(Boolean).join(',')

    // 拆分「角色列表」与「手法」
    const parsed = parseTeamInput(charPart)

    const { members: loaded, missing } = await loadTeamMembers(uid, parsed.specs)
    if (!loaded.length) {
      await e.reply(`缺少面板${missing?.length ? `：${missing.join('、')}` : ''}\n请先 #更新面板`)
      return true
    }
    // loadTeamMembers 返回 {char, av, base, modText}，名字在 char.name 上
    const nameOf = (m) => m?.char?.name || m?.name || ''
    await e.reply(`正在本地推演时序（${loaded.map(nameOf).join(' / ')}）…`, true)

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
      await e.reply(`时序模拟失败：${String(err.message || err).slice(0, 200)}`)
      return true
    }
  }

  /**
   * 参考手法库：浏览 KQM / 提瓦特工作台 收录的他人手法。
   *   #队伍参考手法 [关键词]
   */
  async refRotations () {
    if (!CONFIG.enabled) return false
    const e = this.e
    const kw = String(e.msg || '').replace(/^\s*#?队伍参考手法/, '').trim()
    const mod = await import('./model/ref-rotations.js')
    const list = mod.listRefRotations(kw)
    if (!list.length) {
      return this.replyInfoCard({
        title: '参考手法库',
        subtitle: kw ? `搜索「${kw}」` : '全部',
        badge: '0 条',
        sections: [{ title: '结果', lines: [kw ? `没有匹配「${kw}」的参考手法` : '参考手法库为空'] }],
      })
    }
    const rows = list.map(r => ({
      k: `${r.id}｜${r.team}`,
      v: `${String(r.desc || '').slice(0, 60)}｜${r.kind === 'gcsim' ? (r.lastTotal ? `已测 ${Math.round(r.lastTotal).toLocaleString()}` : 'gcsim') : '人工时间轴'}`,
      wrap: true,
    }))
    return this.replyInfoCard({
      title: '参考手法库',
      subtitle: kw ? `搜索「${kw}」` : '全部',
      badge: `${list.length} 条`,
      footer: '用 #队伍伤害 <队伍> 参考=<id> 以你的面板跑一遍',
      sections: [{ title: `收录手法（${list.length}）`, rows }],
    })
  }

  /**
   * 面板校准：用 gcsim 二分反推「插件面板 → gcsim add stats」的差值，
   * 结果缓存到 data/panel-calibration.json，之后整轴计算会自动复用。
   *   #队伍校准 胡桃,钟离,夜兰,莫娜 [UID]
   */
  async calibrate () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return this.replyNoMiao()
    const e = this.e
    let rest = String(e.msg || '').replace(/^\s*#?队伍校准/, '').trim()

    if (!rest || /^(帮助|说明|用法)$/.test(rest)) {
      await e.reply([
        '【队伍校准 · 面板对齐 gcsim】',
        '把 miao 面板二分反推成 gcsim 的 add stats 增量，结果缓存后整轴计算自动复用。',
        '',
        '#队伍校准 胡桃,钟离,夜兰,莫娜',
        '#队伍校准100000000 胡桃,钟离',
        '',
        '· 需要 gcsim WASM 可加载（首次加载引擎约 1-2 秒，每人约 0.5 秒）',
        '· 结果写入 data/panel-calibration.json，装备/面板变化会自动失效重算',
        '· 校准只影响 gcsim 引擎路径；miao 回退路径始终用 miao 面板',
      ].join('\n'))
      return true
    }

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

    const { specs } = parseTeamInput(rest)
    if (!specs.length) {
      await e.reply(`没能识别出队伍成员：${rest}\n示例：#队伍校准 胡桃,钟离,夜兰,莫娜`)
      return true
    }
    if (!uid) uid = await resolveUid(e, atUid)
    if (!uid) {
      await e.reply('你还没绑定原神 UID，也可以直接写：\n#队伍校准100000000 胡桃,钟离')
      return true
    }

    const { members: loaded, missing } = await loadTeamMembers(uid, specs)
    if (missing.length) {
      await e.reply(`缺少面板：${missing.join('、')}（先 #更新面板）`)
      return true
    }
    if (!loaded.length) {
      await e.reply('没有可校准的角色')
      return true
    }

    await e.reply(`正在校准 ${loaded.length} 人（首次会加载 gcsim WASM，约 10-60 秒）…`)
    let summary
    try {
      const ctx = await buildCtx(uid, loaded)
      const members = ctx.members.map(m => ({ name: m.name, char: m.char, av: m.av, sets: m.sets }))
      const { calibrateTeamFromMembers } = await import('./model/calibrate.js')
      summary = await calibrateTeamFromMembers(members, { uid })
    } catch (err) {
      logger.error(`[队伍伤害] 校准失败: ${err.stack || err.message}`)
      await e.reply(`校准失败：${err.message}`)
      return true
    }

    if (!summary?.ok) {
      await e.reply([
        '校准未完成',
        summary?.error || '',
        ...(summary?.warnings || []).slice(0, 6),
      ].filter(Boolean).join('\n'))
      return true
    }

    const calRows = Object.entries(summary.entries || {}).map(([name, r]) => ({
      k: `${name}（${r.gcsimName}）`,
      v: `${r.cached ? '缓存命中' : r.converged ? '已收敛 · 本次计算' : '未完全收敛 · 本次计算'}${r.stats?.length ? '　' + r.stats.join(' ') : ''}`,
      hi: !r.cached && r.converged,
      wrap: true,
    }))
    return this.replyInfoCard({
      title: '队伍校准完成',
      subtitle: `UID ${uid}`,
      badge: `${calRows.length} 人`,
      footer: `已写入 ${path.relative(PLUGIN_ROOT, summary.cacheFile)}（下次整轴计算自动复用）`,
      sections: [
        { title: '校准结果', rows: calRows },
        ...(summary.warnings?.length ? [{ title: '注意', lines: summary.warnings.slice(0, 8).map(w => `<span class="dim">${w}</span>`) }] : []),
      ],
    })
  }

  /** 没装 miao-plugin 时的提示（面板与伤害引擎都来自它） */
  async replyNoMiao () {
    await this.e.reply('未检测到 miao-plugin。本插件的面板数据与伤害引擎都来自 miao-plugin，请先安装后再用。')
    return true
  }

  async query () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return false // 没装 miao-plugin：不接管指令，让原插件（若有）处理
    const e = this.e
    const match = String(e.msg || '').match(/^\s*#?队伍(单击|单次)([\s\S]*)$/)
    if (!match) return false
    let rest = String(match[2] || '')

    // UID 可写在任意位置（#队伍伤害189746685 胡桃,钟离 与 #队伍伤害 胡桃,钟离 189746685 都认）
    let uid = ''
    const atRet = /(^|[^\d])((?:18|[1-9])\d{8})(?!\d)/.exec(rest)
    if (atRet) {
      uid = atRet[2]
      rest = rest.replace(atRet[2], ' ')
    }
    // @某人
    const atQq = /\[CQ:at,qq=(\d+)\]/.exec(rest)
    const atUid = e.at || (atQq && atQq[1]) || ''  // 协议兼容：QQBot 无 e.at 时靠指令里写 UID
    rest = rest.replace(/\[CQ:at,qq=\d+\]/g, ' ').trim()
    if (!rest) return this.help()

    const { specs, unknown } = parseTeamInput(rest)
    if (!specs.length) {
      await e.reply(`没能识别出队伍成员：${rest}\n示例：#队伍伤害 胡桃,钟离,夜兰,莫娜`)
      return true
    }
    if (!uid) uid = await resolveUid(e, atUid)
    if (!uid) {
      await e.reply('你还没绑定原神 UID，也可以直接写：\n#队伍伤害100000000 胡桃,钟离,夜兰,莫娜')
      return true
    }

    const enemyLv = await readEnemyLv(e)
    let result
    try {
      result = await runTeamCalc({ uid, specs, enemyLv, parseUnknown: unknown })
    } catch (err) {
      logger.error(`[队伍伤害] 计算失败: ${err.stack || err.message}`)
      await e.reply(`本地计算失败：${err.message}`)
      return true
    }

    if (!result.members.length) {
      const miss = result.missing?.length ? `缺少面板：${result.missing.join('、')}` : ''
      const rule = result.noRule?.length ? `无伤害规则：${result.noRule.join('、')}` : ''
      await e.reply([`UID${uid} 没有可计算的角色`, miss, rule, '请先 #更新面板 后重试'].filter(Boolean).join('\n'))
      return true
    }
    const warns = []
    if (result.missing?.length) warns.push(`UID${uid} 缺少面板：${result.missing.join('、')}（已跳过）`)
    if (result.noRule?.length) warns.push(`无伤害规则：${result.noRule.join('、')}（已跳过）`)
    if (result.unknown?.length) warns.push(`未识别：${result.unknown.join('、')}`)
    if (warns.length) await e.reply(warns.join('\n'), true)

    const cardData = buildCardView(result)
    let img = null
    try {
      img = await renderCard(e, 'team-damage', cardData)
    } catch (err) {
      logger.error(`[队伍伤害] 渲染失败: ${err.stack || err.message}`)
    }
    if (img) await e.reply(img)
    else await e.reply(buildTeamText(result))
    return true
  }

  /**
   * 整轴伤害： #队伍伤害 木偶,奥黛塔,阿罗夏,尼可 [UID]
   *           #队伍伤害 木偶:重击x2+E+Q, 奥黛塔:E+Q+EE, 阿罗夏:E+Q, 尼可:E+Q
   */
  async axis () {
    if (!CONFIG.enabled) return false
    if (!hasMiao) return false
    const e = this.e
    const match = String(e.msg || '').match(/^\s*#?队伍(伤害|整?轴|手法|轴伤)([\s\S]*)$/)
    if (!match) return false
    let rest = String(match[2] || '')

    // UID（任意位置）
    let uid = ''
    const atRet = /(^|[^\d])((?:18|[1-9])\d{8})(?!\d)/.exec(rest)
    if (atRet) { uid = atRet[2]; rest = rest.replace(atRet[2], ' ') }
    const atQq = /\[CQ:at,qq=(\d+)\]/.exec(rest)
    const atUid = e.at || (atQq && atQq[1]) || ''  // 协议兼容：QQBot 无 e.at 时靠指令里写 UID
    rest = rest.replace(/\[CQ:at,qq=\d+\]/g, ' ').trim()
    if (!rest) {
      await e.reply([
        '【队伍伤害·整轴】gcsim 真状态机逐帧模拟（跳数/层数/锁面板/反应为涌现结果）',
        '',
        '#队伍伤害 雷电将军,行秋,香菱,班尼特          自动排轴（KQM优先+排列搜索）',
        '#队伍伤害 桑多涅:重击x2+E+Q, 奥黛塔:E+Q+EE   显式手法',
        '#队伍伤害 雷电将军,行秋,香菱,班尼特 生成手法   AI 搜索+校验后给手法',
        '#队伍伤害 雷电将军,行秋,香菱,班尼特 优化手法   KQM套用+变异搜索找最高DPS',
        '#队伍伤害 队伍=火神,希诺宁,奶奶,班尼特 脚本=火神队   完整 gcsim 脚本',
        '#队伍单击 胡桃,钟离,夜兰,莫娜              单次代表技能口径（旧 #队伍伤害）',
        '',
        '可选参数（写在末尾）：',
        '  迭代=200        跑 200 次取分布（含 min/max/sd/分位数）',
        '  轴长=120        指定轴长秒数，续排到时间结束（默认一轮：主C站场窗口）',
        '  双口径          同时输出「期望」与「全暴击」两个口径',
        '  能量=0          开局能量（默认 gcsim 满能量开局）',
        '  忽略能量        忽略爆发能量限制（0 能量也能放 Q）',
        '  例（120秒轴）：#队伍伤害 冰神 达妮卡 奥黛塔 阿罗夏 轴长=120 迭代=100',
        '  长轴按帧续排至轴长结束；Q/E 未就绪时自动跳过，后续轮次再重试',
        '  不同轴长或能量设置的 DPS 不可直接横比',
        '',
        '动作：重击 / E / Q / 普攻 / 下落；次数：动作后加 x2 / ×2',
        '优化手法：① KQM 手法库套用现成轴（有实测数字背书）',
        '  → ② 帧数据驱动的变异搜索（交换/加段/Q位移），全程真实仿真零 token',
        '  可带预算：优化=6（每代 6 个变异，默认 4）',
        'AI 手法：搜真实资料（gcsim 配队/攻略）→ 提炼动作序列 → 实跑校验，',
        '         跑不通会把报错回灌让模型修；生成的脚本自动存进 scripts/ 可复用',
        '自定义脚本：把 gcsim 脚本存到',
        '  plugins/team-damage/config/scripts/<名字>.txt',
        '  支持 fn 定义 / for / while / pick_up_crystallize 等完整语法；',
        '  脚本里写 "# duration: 100" 可指定轴长（不写会按动作量自动推算）',
        '引擎：当前 gcsim 支持的角色走真状态机；有未支持角色时回退本地机制库（标注近似）',
      ].join('\n'))
      return true
    }

    // 自定义 gcsim 脚本：脚本=名字（读 config/scripts/名字.txt）
    //   支持完整 gcsim 语法（fn 定义 / for / while / pick_up_crystallize），
    //   比「角色:动作xN」强得多；脚本里的 options/target/energy 会被统一重写。
    let rawScriptName = ''
    const scriptMatch = /(?:脚本|script)\s*[=:：]\s*([^\s,，]+)/i.exec(rest)
    if (scriptMatch) {
      rawScriptName = scriptMatch[1]
      rest = rest.replace(scriptMatch[0], ' ')
      rest = rest.replace(/(?:队伍|team)\s*[=:：]\s*([^\s]+)/i, ' ')
    }
    // AI 生成手法：生成=1（或 生成手法 / ai）；优化手法：优化 / optimize
    const optMatch = /(?:优化|最优|optimize)\s*(?:手法)?\s*(?:[=:：]\s*(\d+))?/i.exec(rest)
    const wantOpt = !rawScriptName && !!optMatch
    if (wantOpt) rest = rest.replace(optMatch[0], ' ')
    const aiMatch = /(?:生成|ai)\s*(?:手法)?\s*(?:[=:：]\s*1)?/i.exec(rest)
    const wantAI = !rawScriptName && !!aiMatch && /生成|ai/i.test(rest)
    if (wantAI) rest = rest.replace(aiMatch[0], ' ')
    // 显式手法：出现「角色:动作」形式时启用
    const hasExplicit = !rawScriptName && /[:：]/.test(rest) && /[,，;；|｜]/.test(rest)
    let rotation = null
    let teamRest = rest
    if (hasExplicit) {
      const parsed = parseRotationSpec(rest)
      if (!parsed.list.length) {
        await e.reply(`手法解析失败：${rest}\n示例：#队伍伤害 胡桃:重击x8+E+Q, 夜兰:E+Q`)
        return true
      }
      rotation = parsed
      teamRest = parsed.list.map(x => x.name).join(',')
    }
    if (rawScriptName) {
      const loaded = loadUserScript(rawScriptName)
      if (loaded.error) {
        await e.reply(loaded.error)
        return true
      }
      rotation = loaded
      // 脚本模式下队伍成员从「队伍=」参数取；没写就报错提示
      const teamMatch = /(?:队伍|team)\s*[=:：]\s*([^\s]+)/i.exec(rest)
      if (teamMatch) teamRest = teamMatch[1]
      else if (!teamRest.trim()) {
        await e.reply('用自定义脚本时需要指定队伍成员，例如：\n#队伍伤害 队伍=火神,希诺宁,奶奶,班尼特 脚本=火神队')
        return true
      }
    }
    // 剥掉参数片段（迭代=/轴长=/能量= 等），避免被当成角色名
    teamRest = stripAxisOptions(teamRest)

    // 参考手法库：参考=<id> → 用该套他人手法（KQM / 提瓦特工作台）跑本 UID 面板
    const refOpt = parseAxisOptions(rest)
    if (refOpt.refId && !rawScriptName) {
      const refMod = await import('./model/ref-rotations.js')
      const ref = refMod.getRefRotation(refOpt.refId)
      if (!ref) {
        await e.reply(`参考手法库里没有「${refOpt.refId}」\n用 #队伍参考手法 查看可用 id`)
        return true
      }
      if (ref.kind !== 'gcsim') {
        await e.reply([
          `「${ref.id}」是人工时间轴（${ref.source}），不是 gcsim 脚本，无法直接实跑。`,
          '',
          ref.timelineText || '',
        ].join('\n'))
        return true
      }
      rotation = { rawScript: ref.script, summary: `${ref.source} ${ref.id}（参考手法）`, durationSec: null }
    }

    const { specs, unknown: inputUnknown } = parseTeamInput(teamRest)
    if (!specs.length) {
      await e.reply(`没能识别出队伍成员：${teamRest}`)
      return true
    }
    if (!uid) uid = await resolveUid(e, atUid)
    if (!uid) {
      await e.reply('你还没绑定原神 UID，也可以直接写：\n#队伍伤害100000000 木偶,奥黛塔,阿罗夏,尼可')
      return true
    }

    const enemyLv = await readEnemyLv(e)
    // 命令参数：迭代次数 / 轴长 / 开局能量 / 双口径
    const opt = parseAxisOptions(rest)

    // ── 优化手法：KQM 套用 → 变异搜索（全程真实仿真，零 LLM token）──
    //   #队伍伤害 桑多涅,奥黛塔,八重神子,七七 优化手法
    //   #队伍伤害 … 优化=6     每代变异数（默认 4，越大越慢越细）
    if (wantOpt) {
      const names = specs.map(s => s.name)
      const { toGcsimChar } = await import('./model/config.js')
      const ids = names.map(n => { try { return toGcsimChar(n) } catch { return null } })
      if (ids.some(x => !x)) {
        await e.reply(`优化手法需要全员被 gcsim 支持，缺少映射：${names.filter((n, i) => !ids[i]).join('、')}`)
        return true
      }
      const { members: loaded, missing } = await loadTeamMembers(uid, specs)
      if (missing.length) {
        await e.reply(`缺少面板：${missing.join('、')}（先 #更新面板）`)
        return true
      }
      const ctx = await buildCtx(uid, loaded)
      const calcable = ctx.members.filter(m => m.rule)
      if (calcable.length !== loaded.length) {
        await e.reply(`优化手法需要全队可算，缺少伤害规则：${loaded.filter(m => !m.rule).map(m => m.name).join('、')}`)
        return true
      }
      const perGen = Math.max(2, Math.min(8, parseInt(optMatch[1], 10) || 4))
      await e.reply([
        `开始搜索最优手法（${names.join(' / ')}）`,
        '① 先套用 KQM 手法库现成轴 → ② 在最优基础上做帧数据驱动的变异搜索',
        `预算：每代 ${perGen} 个变异 × 最多 4 代，全程真实 gcsim 仿真`,
      ].join('\n'))
      const optLog = []
      try {
        const ropt = await import('./model/rotation-optimize.js')
        const { runGcsimAxis } = await import('./model/axis-gcsim.js')
        // 候选收集：KQM 实时库 + 本地参考库（无网自动兜底）
        const cands = await ropt.collectCandidates({ gcsimIds: ids, log: m => { optLog.push(m); logger.debug?.(`[手法优化] ${m}`) } })
        if (!cands.length) {
          await e.reply([
            '没有可用种子：KQM 库无此队伍、本地参考库也没有相近脚本。',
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
          await e.reply([
            '候选手法全部实跑失败（KQM 脚本多为特定命座/武器，与你的面板不兼容）',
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
        // 结果落盘 + 汇报
        const winner = best
        const seedBest = searchSeedBest
        const finalIterations = Math.max(100, opt.iterations > 100 ? opt.iterations : 100)
        let finalRun = null
        let finalSeedRun = null
        if (winner) {
          finalRun = await evaluate(winner.script, finalIterations, winner.dur)
          if (seedBest) finalSeedRun = await evaluate(seedBest.script, finalIterations, seedBest.dur)
        }
        const seedBestDps = finalSeedRun?.ok ? finalSeedRun.dps : (seedBest?.dps || 0)
        const winnerDps = finalRun?.ok ? finalRun.dps : (winner?.dps || 0)
        const finalCompared = !!(finalRun?.ok && finalSeedRun?.ok)
        let saved = ''
        if (winner) {
          const saveName = `OPT-${names.join('')}`.slice(0, 40)
          try {
            fs.mkdirSync(SCRIPT_DIR, { recursive: true })
            fs.writeFileSync(path.join(SCRIPT_DIR, `${saveName}.txt`), [
              `# 优化手法 · ${names.join(' / ')}`,
              winner.dur != null ? `# duration: ${Number(winner.dur.toFixed(2))}` : '',
              `# 搜索：${seedMeta.length} 个种子 → ${history.length + 1} 代变异，${history.reduce((s, h) => s + h.tries, 0)} 个变体实测`,
              '',
              winner.script,
            ].join('\n'), 'utf8')
            saved = saveName
          } catch (err) { logger.warn?.(`[队伍伤害] 优化脚本保存失败: ${err.message}`) }
        }
        const gainTxt = winner && finalCompared && seedBestDps > 0
          ? `变异提升：${((winnerDps / seedBestDps - 1) * 100).toFixed(1)}%（同 ${finalIterations} 次复验：种子 ${Math.round(seedBestDps).toLocaleString()} → ${Math.round(winnerDps).toLocaleString()}）`
          : winner ? `高迭代复验未完整成功；搜索估计 DPS ${Math.round(winnerDps).toLocaleString()}，提升幅度不确认`
          : '变异未找到更优轴（种子已是本轮最优）'
        await e.reply([
          winner ? `✓ 最优手法搜索完成（DPS ${Math.round(winnerDps).toLocaleString()}）` : '✗ 变异搜索未收敛，保留种子最优',
          gainTxt,
          `种子：${seedMeta.map(s => `${s.source}${s.id ? `(${s.id.slice(0, 12)})` : ''} ${Math.round(s.dps).toLocaleString()}`).join('；')}`,
          history.length ? `搜索过程（${searchSeedBest?.dps ? '相对30次种子基准' : 'DPS'}）：${history.map(h => `第${h.gen}代${h.bestDps ? (searchSeedBest?.dps ? `+${((h.bestDps / searchSeedBest.dps - 1) * 100).toFixed(1)}%` : Math.round(h.bestDps).toLocaleString()) : '平'}`).join(' → ')}` : '未进入变异代',
          saved ? `已存为脚本「${saved}」：#队伍伤害 队伍=${names.join(',')} 脚本=${saved}` : '',
        ].filter(Boolean).join('\n'))
        if (winner) {
          rotation = { rawScript: winner.script, summary: finalCompared && seedBestDps > 0 ? `优化手法（+${((winnerDps / seedBestDps - 1) * 100).toFixed(1)}%）` : '优化手法（复验未确认）', durationSec: winner.dur ?? null }
          opt.duration = winner.dur ?? null
        } else {
          rotation = { rawScript: seeds[0], summary: '候选种子最优', durationSec: null }
          opt.duration = null
        }
      } catch (err) {
        logger.error(`[队伍整轴] 优化手法失败: ${err.stack || err.message}`)
        await e.reply(`优化手法失败：${err.message}`)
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
        await e.reply(`AI 手法需要全员被 gcsim 支持，缺少映射：${names.filter((n, i) => !ids[i]).join('、')}`)
        return true
      }
      const { members: loaded, missing } = await loadTeamMembers(uid, specs)
      if (missing.length) {
        await e.reply(`缺少面板：${missing.join('、')}（先 #更新面板）`)
        return true
      }
      const ctx = await buildCtx(uid, loaded)
      const calcable = ctx.members.filter(m => m.rule)

      // ① KQM 优先：精确整队匹配 → 按本 UID 面板实跑校验
      let kqmHit = null
      let kqmNote = ''
      try {
        const opt = await import('./model/rotation-optimize.js')
        const cands = await opt.collectCandidates({ gcsimIds: ids, log: m => logger.debug?.(`[队伍整轴] KQM: ${m}`) })
        const exactOnly = cands.filter(c => /整队精确/.test(c.source))
        await e.reply(`正在检索 KQM 手法库（${names.join(' / ')}）…`)
        for (const c of exactOnly) {
          const { runGcsimAxis } = await import('./model/axis-gcsim.js')
          const g = await runGcsimAxis({
            calcable,
            rotation: { rawScript: c.script, summary: `KQM ${c.id?.slice(0, 14)}`, durationSec: null },
            enemyLv,
            iterations: 50,
            duration: aiCfg.duration || null,
          })
          if (g.ok) { kqmHit = { cand: c, result: g }; break }
          kqmNote = `（${c.id?.slice(0, 14)} 实跑失败：${String(g.reason || '').slice(0, 60)}）`
        }
      } catch (err) {
        kqmNote = `（KQM 检索失败：${err.message}）`
      }

      if (kqmHit) {
        const saveName = `KQM-${names.join('')}`.slice(0, 40)
        let saved = ''
        try {
          fs.mkdirSync(SCRIPT_DIR, { recursive: true })
          fs.writeFileSync(path.join(SCRIPT_DIR, `${saveName}.txt`), [
            `# KQM 手法套用 · ${names.join(' / ')}`,
            `# 来源：${kqmHit.cand.id}`,
            `# KQM 库基准总伤：${Math.round(kqmHit.cand.kqmTotal || 0).toLocaleString()}（他们的面板）`,
            '',
            kqmHit.cand.script,
          ].filter(Boolean).join('\n'), 'utf8')
          saved = saveName
        } catch (err) { logger.warn?.(`[队伍伤害] KQM 脚本保存失败: ${err.message}`) }
        await e.reply([
          `✓ 已从 KQM 手法库套用现成手法${kqmNote}`,
          `${kqmHit.cand.desc}`,
          `KQM 基准（他们面板）：${Math.round(kqmHit.cand.kqmTotal || 0).toLocaleString()} / DPS ${Math.round(kqmHit.cand.result.dps || 0).toLocaleString()}`,
          `本机按你面板实测：${Math.round(kqmHit.cand.result.total || 0).toLocaleString()} / DPS ${Math.round(kqmHit.cand.result.dps || 0).toLocaleString()}`,
          saved ? `已存为脚本「${saved}」，可直接：#队伍伤害 队伍=${names.join(',')} 脚本=${saved}` : '',
          `想在此基础上找更优轴：#队伍伤害 ${names.join(',')} 优化手法`,
        ].filter(Boolean).join('\n'))
        rotation = { rawScript: kqmHit.cand.script, summary: `KQM 手法（${kqmHit.cand.id?.slice(0, 14)}）`, durationSec: null }
        opt.duration = null
        // 跳过后面的 LLM 生成段，直接走完整计算
        let result
        try {
          result = await runAxisAuto({ uid, specs, enemyLv, rotation, opts: opt })
        } catch (err) {
          logger.error(`[队伍整轴] KQM 套用计算失败: ${err.stack || err.message}`)
          await e.reply(`整轴计算失败：${err.message}`)
          return true
        }
        if (result.noPreset) { await e.reply(result.notes.join('\n')); return true }
        if (!result.members?.length) {
          await e.reply([`UID${uid} 没有可计算的角色`, result.missing?.length ? `缺少面板：${result.missing.join('、')}` : ''].filter(Boolean).join('\n'))
          return true
        }

        const cardData = buildAxisView(result)
        const kqmImg = await renderCard(e, 'team-damage-axis', cardData)
        await e.reply([kqmImg, `手法来源：KQM 手法库 ${kqmHit.cand.id}`].filter(Boolean).join('\n'))
        return true
      }

      // ② KQM 没有现成手法 → 回落搜索 + LLM 生成（原流程）
      if (!aiCfg.enabled) {
        await e.reply([
          `KQM 手法库没有这支队伍的现成手法${kqmNote}`,
          'AI 手法生成未启用（锅巴 → 整轴计算 → AI 手法生成）',
          '也可以直接给显式手法：#队伍伤害 桑多涅:重击x2+E+Q, 奥黛塔:E+Q+EE',
        ].join('\n'))
        return true
      }
      if (!aiCfg.tavilyKeys?.length || !aiCfg.llmUrl || !aiCfg.llmKey) {
        await e.reply([
          `KQM 手法库没有这支队伍的现成手法${kqmNote}`,
          'AI 手法生成缺少配置：需要 Tavily key 与 LLM 端点（锅巴 → 整轴计算）',
        ].join('\n'))
        return true
      }
      await e.reply(`KQM 库无现成手法${kqmNote}，改用 AI 生成（搜索 + 校验，约 20-40 秒）\n${names.join(' / ')}`)
      const progress = []
      let aiRes
      try {
        const ai = await import('./model/rotation-ai.js')
        const { rotationOf, actionDuration } = await import('./model/rotations.js')
        const frames = loadFrames()
        const mainZh = names.find(n => rotationOf(n).role === 'dps') || names[names.length - 1]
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
              duration: aiCfg.duration || null,
              dualCaliber: false,
            })
            return { ok: g.ok, reason: g.reason, total: g.total }
          },
        })
      } catch (err) {
        logger.error(`[队伍整轴] AI 生成失败: ${err.stack || err.message}`)
        await e.reply(`AI 生成失败：${err.message}`)
        return true
      }

      if (!aiRes.ok) {
        await e.reply([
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
        fs.mkdirSync(SCRIPT_DIR, { recursive: true })
        const file = path.join(SCRIPT_DIR, `${saveName}.txt`)
        fs.writeFileSync(file, [
          `# AI 生成 · ${names.join(' / ')}`,
          `# 资料：${(aiRes.sources || []).slice(0, 5).map(s => s.url).join(' ')}`,
          `# 理由：${aiRes.reasoning || ''}`,
          aiRes.durationSec ? `# duration: ${aiRes.durationSec}` : '',
          '',
          aiRes.script,
        ].filter(Boolean).join('\n'), 'utf8')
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

      await e.reply([
        `AI 手法（${aiRes.confidence}）已生成并通过实跑校验`,
        aiRes.reasoning ? `理由：${aiRes.reasoning}` : '',
        aiRes.padded ? '已自动补齐站场主 C 的输出循环（模型原本只写了一次）' : '',
        `校验：${aiRes.attempts.map(a => `第${a.round}次 ${a.ok ? '✓' : '✗'}`).join(' ')}${aiRes.repairsUsed ? `（自动修 ${aiRes.repairsUsed} 次）` : ''}`,
        `资料：${aiRes.searchedCount} 条${usedSourcesText ? `，用到 ${usedSourcesText}` : ''}`,
        progress.length ? `过程：${progress.slice(-3).join(' → ')}` : '',
        saved ? `已存为脚本「${saved}」，之后可直接：#队伍伤害 队伍=${names.join(',')} 脚本=${saved}` : '',
        '',
        aiRes.script,
      ].filter(Boolean).join('\n'))

      // 用生成的脚本跑完整卡片
      rotation = { rawScript: aiRes.script, summary: `AI 生成（${aiRes.confidence}）`, durationSec: aiRes.durationSec }
      opt.duration = null
    }

    let result
    try {
      result = await runAxisAuto({ uid, specs, enemyLv, rotation, opts: opt })
    } catch (err) {
      logger.error(`[队伍整轴] 计算失败: ${err.stack || err.message}`)
      await e.reply(`整轴计算失败：${err.message}`)
      return true
    }
    if (inputUnknown?.length) {
      result.unknown = [...new Set([...(result.unknown || []), ...inputUnknown])]
    }

    if (result.noPreset) {
      await e.reply(result.notes.join('\n'))
      return true
    }
    if (!result.members?.length) {
      const miss = result.missing?.length ? `缺少面板：${result.missing.join('、')}` : ''
      const rule = result.noRule?.length ? `无伤害规则：${result.noRule.join('、')}` : ''
      await e.reply([`UID${uid} 没有可计算的角色`, miss, rule, '请先 #更新面板 后重试'].filter(Boolean).join('\n'))
      return true
    }
    // 手法里有无法识别的动作/角色时先提示（卡片底部也会列）
    const metaWarns = []
    if (result.missing?.length) metaWarns.push(`缺少面板：${result.missing.join('、')}（已跳过）`)
    if (result.unknown?.length) metaWarns.push(`未识别角色：${result.unknown.join('、')}（已跳过）`)
    if (result.noRule?.length) metaWarns.push(`缺少伤害规则：${result.noRule.join('、')}（未计入）`)
    const actionWarns = (result.notes || []).filter(n => /未识别角色|无「/.test(n))
    if (metaWarns.length || actionWarns.length) await e.reply([...metaWarns, ...actionWarns].join('\n'), true)

    const cardData = buildAxisView(result)
    let img = null
    try {
      img = await renderCard(e, 'team-damage-axis', cardData)
    } catch (err) {
      logger.error(`[队伍整轴] 渲染失败: ${err.stack || err.message}`)
    }
    if (img) await e.reply(img)
    else await e.reply(buildAxisText(result))
    return true
  }

  /* ==================== AI 面板养成评价（原 miao-ai-rate） ==================== */

  async rateHelp () {
    const cfg = rateCfg()
    const { listGuideChars, guideMeta } = await import('./model/guide.js')
    const chars = listGuideChars()
    const meta = guideMeta()
    const hasLlm = !!(cfg.llmKey || process.env.MIAO_RATE_LLM_KEY)
    await this.e.reply([
      '【AI 面板评价】',
      '#角色评价 胡桃 — 评价当前绑定账号的胡桃（出图）',
      '#角色评价 胡桃 文字 — 只回文字',
      '',
      '· UID 取【当前绑定】：没有该角色时会提示切换 UID（#uid 查看/切换）',
      '· 数据来自 miao 面板（精确到每件圣遗物词条）',
      '· 图片含武器/套装/圣遗物图标与换装建议',
      '· 实测试算：武器对比 / 词条优化 / 套装成型 / 命座曲线',
      '',
      `· 内置攻略库：${meta.version || '?'} 版，${meta.charCount} 角色 + ${meta.weaponCount} 把武器（五档梯度）`,
      '  AI 会对照攻略库的毕业面板逐项指出差距、要调什么',
      chars.length ? `  含：${chars.slice(0, 12).join('、')}${chars.length > 12 ? ` 等 ${chars.length} 位` : ''}` : '  （未内置角色攻略）',
      '',
      hasLlm
        ? `· 接口：${cfg.llmUrl || '未配置'}（${cfg.llmModel}）`
        : '· 未配置评价接口：锅巴 → AI 面板评价 → 接口地址/Key',
    ])
    return true
  }

  async rate () {
    if (!hasMiao) return this.replyNoMiao()
    const cfg = rateCfg()
    if (cfg.enabled === false) return false

    const m = this.e.msg.match(/#?角色评价\s+([\s\S]+)$/)
    let arg = (m?.[1] || '').trim()
    let textOnly = false
    if (/\s文字$/.test(arg)) { textOnly = true; arg = arg.replace(/\s文字$/, '') }
    const charName = arg.trim()
    if (!charName) return this.rateHelp()

    const cdKey = `Yz:ai-rate:cd:${this.e.user_id}`
    if (await redis.get(cdKey)) {
      await this.e.reply(`评价冷却中，${cfg.cooldown || 30} 秒后再试`)
      return true
    }
    if (!cfg.llmUrl || !(cfg.llmKey || process.env.MIAO_RATE_LLM_KEY)) {
      await this.e.reply('未配置评价接口：锅巴 → AI 面板评价 → 接口地址 / 模型 / Key')
      return true
    }
    await redis.set(cdKey, '1', { EX: cfg.cooldown || 30 })

    // 1) 当前绑定 UID（与 miao 同源）
    const uid = await resolveUid(this.e)
    if (!/^(18|[1-9])[0-9]{8}$/.test(uid)) {
      await this.e.reply('未绑定 UID：请先发送 #绑定UID 绑定，或发送 #uid 查看当前绑定')
      return true
    }

    // 2) 该 UID 下取角色面板；没有就明确报找不到（不做跨 UID 兜底）
    const { getAvatar, evaluate, buildCardData } = await import('./model/rate.js')
    const found = await getAvatar(uid, charName)
    if (found.error) { await this.e.reply(found.error); return true }
    const av = found.av
    if (!av?.artis) {
      await this.e.reply(`当前绑定 UID ${uid} 里找不到「${charName}」的面板数据\n若该角色在别的号上，请发送 #uid 切换到对应 UID 后再评价`)
      return true
    }

    await this.e.reply(`正在分析 ${av.name} 的面板（UID ${uid}）…`, true)

    // 3) 评价（含真实伤害模拟）
    let ret
    try {
      ret = await evaluate(uid, charName)
      if (ret.error) { await this.e.reply(ret.error); return true }
    } catch (err) {
      logger.error(`[AI面板评价] ${err.stack || err.message}`)
      await this.e.reply(`评价失败：${String(err.message || err).slice(0, 200)}`)
      return true
    }

    // 4) 输出：出图（失败则回退文字）
    if (!textOnly) {
      try {
        const data = await buildCardData(ret.panel, ret.review, cfg.llmModel, ret.sim)
        const img = await renderCard(this.e, 'rate/rate', { ...data, saveId: `rate-${ret.panel.uid}-${ret.panel.name}-${Date.now()}` })
        if (img) { await this.e.reply(img); return true }
        logger.error('[AI面板评价] 渲染返回空，回退文字')
      } catch (err) {
        logger.error(`[AI面板评价] 渲染失败，回退文字: ${err.message}`)
      }
    }
    const maxLen = 800
    let rest = ret.review
    while (rest.length > 0) {
      const cut = rest.length > maxLen
        ? (rest.lastIndexOf('\n', maxLen) > maxLen * 0.4 ? rest.lastIndexOf('\n', maxLen) : maxLen)
        : rest.length
      await this.e.reply(rest.slice(0, cut))
      rest = rest.slice(cut).replace(/^\n+/, '')
    }
    return true
  }
}

/* 供离线测试直接调用
 * ⚠ 不能把带 .prototype 的类（TeamProfileDmg）放进这里：Yunzai/TRSS 加载器会遍历
 * 模块所有导出并 new 一遍当插件类，TeamProfileDmg 不继承 plugin 基类、没有 task
 * 字段，collectTask 读 undefined.cron 直接抛「插件加载错误 team-damage」。
 * 需要它时用 export const TeamProfileDmg 单独导出？同样会被遍历 —— 挂到函数属性上。 */
export const __internals = {
  CONFIG, parseTeamInput, parseMemberMods, loadTeamMembers, buildCtx,
  buffsForTarget, runTeamCalc, buildCardView, buildTeamText, fillTitle,
  ROLE_TEAM_BUFFS, WEAPON_TEAM_BUFFS, ARTIS_TEAM_BUFFS, RESONANCE,
  runAxisCalc, runAxisAuto, buildAxisView, buildAxisText, parseAxisOptions, stripAxisOptions,
  EXTRA_DETAILS, AXIS_ACTIONS, filterBuffsByState, parseRotationSpec,
  /** 函数属性不会被加载器 new（无 .prototype 判断走 loadPlugin 的 p?.prototype 检查前的 forEach，
   *  但 forEach 是对所有导出值做 loadPlugin —— loadPlugin 有 p?.prototype 守卫，类不能放这里） */
  get TeamProfileDmg () { return TeamProfileDmg },
}
