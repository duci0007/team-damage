/**
 * 敌人预设表
 *
 * 数据来源：biligame 怪物页「抗性」表（2026-10-14 抓取）
 * gcsim 的 target 只接受单一 resist 值（元素与物理同值），
 * 所以物理抗性不同的敌人（如遗迹守卫 70%）需要在报告里说明，
 * 或按打法流派选「以元素伤害为主」的口径。
 *
 * 结构：
 *   key: 内部标识
 *   name: 中文名
 *   level: 默认等级
 *   hp: 该等级血量
 *   elementResist: 元素抗性（gcsim 用）
 *   physicalResist: 物理抗性（仅展示，gcsim 不单独支持）
 *   resistOverride: 若该敌人的元素抗性各异，这里给完整表
 */

import { DEFAULT_CONFIG } from './defaults.js'

export const ENEMIES = {
  ruinGuard: {
    key: 'ruinGuard',
    name: '遗迹守卫',
    alias: ['独眼小宝', '小宝', '遗迹守卫'],
    level: 100,
    hp: 257356,
    elementResist: 0.1,
    physicalResist: 0.7,
    /** 备注：物理抗性 70%，物理输出流派需注意 */
    note: '全元素抗性 10%、物理抗性 70%（gcsim 只支持单一抗性，物理流派会有偏差）',
    elite: true,
  },
  ruinHunter: {
    key: 'ruinHunter',
    name: '遗迹猎者',
    alias: ['遗迹猎者', '飞行小宝'],
    level: 100,
    hp: 226576,
    elementResist: 0.1,
    physicalResist: 0.7,
    note: '全元素抗性 10%、物理抗性 70%',
    elite: true,
  },
  ruinGrader: {
    key: 'ruinGrader',
    name: '遗迹重机',
    alias: ['遗迹重机'],
    level: 100,
    hp: 377295,
    elementResist: 0.1,
    physicalResist: 0.7,
    note: '全元素抗性 10%、物理抗性 70%',
    elite: true,
  },
  hilichurl: {
    key: 'hilichurl',
    name: '丘丘人',
    alias: ['丘丘人', '小丘丘'],
    level: 100,
    hp: 44784,
    elementResist: 0.1,
    physicalResist: 0.1,
    note: '全抗性 10%',
    elite: false,
  },
  /** 通用木桩（无抗性）——适合比较纯伤害上限 */
  dummy: {
    key: 'dummy',
    name: '木桩（无抗性）',
    alias: ['木桩', '无抗性'],
    level: 100,
    hp: 999999999,
    elementResist: 0,
    physicalResist: 0,
    note: '全抗性 0%，仅用于对比手法间的相对优劣',
    elite: false,
  },
}

/** 默认抗性取遗迹守卫；预设等级与真实血量成对保留。 */
export const DEFAULT_ENEMY = 'ruinGuard'

/**
 * 无缝血量：用于「手法对比 / DPS 测量」。
 *
 * 为什么要它：遗迹守卫 100 级只有 257,356 血，手法好一点 1–2 秒就打死了，
 * 模拟会在敌人死亡处截断 —— 此时比较两套手法的 DPS 没有意义（都在比"谁先打死"）。
 * 所以比较手法时把血量拉满、**保留抗性**，让循环完整跑完。
 */
export const ENDLESS_HP = 999999999

/**
 * 按名称/别名查敌人
 * @returns 敌人定义 或 null
 */
export function findEnemy (query) {
  if (!query) return null
  const q = String(query).trim()
  for (const e of Object.values(ENEMIES)) {
    if (e.key === q || e.name === q) return e
    if (e.alias?.some(a => a === q)) return e
  }
  // 模糊：单字查询不匹配（否则「人」「小」会命中任意带该字的敌人），至少 2 个字才做包含匹配
  if (q.length < 2) return null
  const fuzzy = Object.values(ENEMIES).filter(e =>
    e.name.includes(q) || q.includes(e.name) ||
    e.alias?.some(a => a.includes(q) || q.includes(a)))
  return fuzzy[0] || null
}

/**
 * 生成 gcsim 的 target 行
 * @param enemy    敌人（对象或名称）
 * @param opts.level 覆盖等级
 * @param opts.timed 按时长统计时不带 hp，防止切换为击杀模式
 * @param opts.hp    覆盖血量；传 'endless' 用无缝血量（保抗性，用于手法对比）
 * @param opts.realHp 是否用真实血量（默认 false = 无缝血量）
 */
export function targetLine (enemy, opts = {}) {
  const preset = typeof enemy === 'string' ? findEnemy(enemy) : enemy
  const e = preset || ENEMIES[DEFAULT_ENEMY]
  const lv = opts.level ?? (preset || opts.realHp ? e.level : DEFAULT_CONFIG.defaultEnemyLv)
  const target = 'target lvl=' + lv + ' resist=' + e.elementResist
  if (opts.timed) return target + ';'
  const hp = opts.hp === 'endless' ? ENDLESS_HP
    : (opts.hp ?? (opts.realHp ? e.hp : ENDLESS_HP))
  return target + ' hp=' + hp + ';'
}

/** 该敌人的真实一击必杀线（用于报告） */
export function ttkNote (enemy) {
  const e = typeof enemy === 'string' ? findEnemy(enemy) : enemy
  if (!e) return ''
  const pct = ((e.physicalResist ?? 0) * 100).toFixed(0)
  return `Lv${e.level} ${e.name}：HP ${(e.hp ?? 0).toLocaleString('en-US')}，元素抗性 ${((e.elementResist ?? 0) * 100).toFixed(0)}%，物理抗性 ${pct}%`
}

export default { ENEMIES, DEFAULT_ENEMY, ENDLESS_HP, findEnemy, targetLine, ttkNote }
