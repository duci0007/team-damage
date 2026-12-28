/**
 * 面板精确校准（Panel Calibration）
 *
 * ── 为什么需要 ────────────────────────────────────────────
 * 面板（游戏接口值）只是**基础数据**；gcsim 里所有技能、天赋、武器、套装的加成
 * 都必须在触发之后才叠加。两者对不上的地方有三类：
 *
 *   1. 双计：面板已含「套装 + 武器 + 突破」的合计值，而 gcsim 会按名字自行挂载
 *      套装与武器被动 —— 直接填面板会算两遍；
 *   2. 漏项：只填「面板 − 白值」又会漏掉百分比词条（atk%/hp%/def%）；
 *   3. 面板外常驻：按属性转化的天赋（如菲林斯 A4 按 ATK 转精通，封顶 +160）
 *      不在米游社面板里，但 gcsim 开局即挂 —— 不补进校准目标就会少一截。
 *
 * 实测教训（菲林斯）：
 *   漏掉 A4 的 160 精通 → 雷震交响最强一击 326283，实战 349322（低 6.6%）。
 *   补上后 349289 ↔ 实战 349322（差 0.009%）。
 *
 * ── 怎么做：print-only 直读 ────────────────────────────────
 * gcsim 脚本的 `print` 能直接输出 `.char.stats.X`，精度是完整浮点，
 * 且**不执行任何动作** —— 因此不会触发任何"触发后才有"的效果。
 * 这正是「只测基础面板」所需的口径：
 *
 *   应填增量 = 目标值 − gcsim 自带值
 *   目标值   = 面板 + 面板外常驻被动（注册在 TALENT_STAT_BONUS）
 *
 * 每个属性用脚本内二分搜索收敛到 1e-5 相对精度，一次仿真测完全部属性。
 * 闭环迭代 2–5 轮：处理属性间耦合（A4 精通随攻击力变化）。
 *
 * 反例（不要再用）：早期版本用「布置 N 个阈值条件、每个触发一次普攻、数攻击次数」
 * 来反推属性。普攻会触发武器/套装/技能效果，测到的不是基础面板，已废弃。
 *
 * ── 缓存 ──────────────────────────────────────────────────
 * 按 (uid, 角色, 装备指纹) 缓存到 json；装备/命座/天赋/面板任一变化都会自动失效。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { charSection, missingWeaponAtkRate, resolveEquipment, toGcsimChar, toGcsimWeapon } from './config.js'
import { findExe, engineStatus, engineIssue, withWasm } from './gcsim-engine.js'

const PLUGIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// v5 按实际后端、安装文件和突破阶段区分缓存；v4 固定读 main.wasm，可能混用两个版本。
const CACHE_VERSION = 5

function engineStamp (prefer) {
  const state = engineStatus({ prefer })
  const file = state[state.active]
  if (!file) return null
  return [state.active, path.basename(file.path), file.size, file.mtimeMs]
}

/** 二分收敛精度（相对值） */
export const BISECT_EPS = 1e-5
/** 二分迭代上限（防死循环） */
export const BISECT_MAX_STEPS = 80
/** 闭环迭代上限 */
export const MAX_ITERATIONS = 5
/** 收敛阈值（相对误差） */
export const TOLERANCE = 0.004

/**
 * 校准属性表。key 同时是 gcsim 的 stats 键与 `.char.stats.X` 条件键。
 *
 * 语义注意（读 gcsim 源码确认）：
 *   - `.stats.atk / hp / def` 返回**白值增量字段**（不含 BaseATK/BaseHP/BaseDEF）
 *     → 目标 = staticAttr.X.plus
 *   - `.stats.atk% / hp% / def%` 返回百分比字段 → 目标 = staticAttr.X.pct
 *   - `.stats.cr / cd / er / em` 返回**含基础值的整字段**
 *     （基础 5% / 50% / 100% / 0 由 gcsim 的角色基础属性写入）
 *     → 目标 = 面板最终值
 */
export const CALIBRATED_STATS = [
  { key: 'atk%', pct: true, defHi: 3 },
  { key: 'atk', pct: false, defHi: 4000 },
  { key: 'hp%', pct: true, defHi: 3 },
  { key: 'hp', pct: false, defHi: 80000 },
  { key: 'def%', pct: true, defHi: 3 },
  { key: 'def', pct: false, defHi: 3000 },
  { key: 'cr', pct: true, defHi: 2 },
  { key: 'cd', pct: true, defHi: 5 },
  { key: 'em', pct: false, defHi: 2000 },
  { key: 'er', pct: true, defHi: 3 },
]

/**
 * 面板外的常驻被动天赋（按 gcsim 角色名注册）
 *
 * 只登记「战斗中常驻、且 miao 面板不含」的属性转化型被动。
 * 条件触发的天赋（如伊涅芙 A4 需开 Q）不需要登记：
 * gcsim 与面板双方都按条件处理，天然一致。
 *
 * 新增条目后请用实战数值验证（最强一击 / 总伤），再提交。
 */
export const TALENT_STAT_BONUS = {
  /**
   * 菲林斯 A4「……」：每 100 攻击力提升元素精通
   *   C0–C3：ATK×0.08，上限 160；C4+：ATK×0.10，上限 220
   * 验证（测试面板，C1）：+160 后最强一击 349289 ↔ 实战 349322（差 0.009%）
   */
  flins: ({ panel, cons }) => {
    const cap = cons >= 4 ? 220 : 160
    const scale = cons >= 4 ? 0.1 : 0.08
    return { em: Math.min((panel.atk || 0) * scale, cap) }
  },
  /**
   * 桑多涅 A4「……」：每 100 攻击力提升 8 点元素精通，上限 160
   *   gcsim `sandrone/asc.go:80`：`min(TotalATK * 0.08, 160)`，开局常驻（与命座无关）。
   *   面板 em 39.63 + A4 160 = 199.63（校准目标须含这 160，否则面板 em 会被少算）。
   */
  sandrone: ({ panel }) => {
    return { em: Math.min((panel.atk || 0) * 0.08, 160) }
  },
}

/** 面板目标值（与 gcsim stats 键同口径） */
export function panelTarget (av, extraAtk = missingWeaponAtkRate(av)) {
  const a = av?.attr || {}
  const sa = a.staticAttr || {}
  return {
    'atk%': (sa.atk?.pct ?? 0) / 100 + extraAtk,
    atk: sa.atk?.plus ?? Math.max(0, (a.atk || 0) - (a.atkBase || 0)),
    'hp%': (sa.hp?.pct ?? 0) / 100,
    hp: sa.hp?.plus ?? 0,
    'def%': (sa.def?.pct ?? 0) / 100,
    def: sa.def?.plus ?? 0,
    cr: (a.cpct || 0) / 100,
    cd: (a.cdmg || 0) / 100,
    em: a.mastery || 0,
    er: (a.recharge || 0) / 100,
  }
}

const round6 = (v) => Number(Number(v).toFixed(6))
/**
 * 输出为 gcsim 可解析的十进制字面量。
 * gcsim 词法器（pkg/gcs/ast/lex.go lexNumber）只认 [+-]digits[.digits]，
 * **不认科学计数法** —— `1e-5` 会被读成 `1`，导致二分区间塌缩。
 */
const dec = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return '0'
  // 固定小数位，去掉尾随 0，但至少保留一位小数
  let s = n.toFixed(10).replace(/0+$/, '')
  if (s.endsWith('.')) s += '0'
  return s
}
const memberNameOf = (m) => m?.char?.name || m?.av?.name || m?.name || ''

export class PanelCalibrator {
  /**
   * @param sim        已初始化的 Gcsim 实例
   * @param opts.uid   用于缓存分桶（同一 UID 的面板通常不变）
   * @param opts.cacheFile 缓存文件路径（默认 data/panel-calibration.json）
   */
  constructor (sim, { uid = 'unknown', cacheFile = path.join(PLUGIN_ROOT, 'data', 'panel-calibration.json'), quiet = false } = {}) {
    this.sim = sim
    this.backend = sim ? 'wasm' : 'exe'
    this.saved = false
    this.uid = uid
    this.cacheFile = cacheFile
    this.quiet = quiet
    this.cache = this._loadCache()
    this.counters = { probes: 0, cacheHits: 0, calibrated: 0 }
  }

  _log (...args) {
    if (!this.quiet) console.log(...args)
  }

  _loadCache () {
    if (!this.cacheFile) return { version: CACHE_VERSION, entries: {} }
    try {
      const d = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'))
      if (d?.version !== CACHE_VERSION) {
        // 版本不匹配就整份作废：旧缓存的 stats 口径可能已不适用，不能混用
        this._log(`[校准] 缓存版本 ${d?.version ?? '缺失'} ≠ ${CACHE_VERSION}，已忽略旧缓存（${this.cacheFile}）`)
        return { version: CACHE_VERSION, entries: {} }
      }
      return d
    } catch (e) {
      // 无缓存文件是正常首次运行；其余读取/解析错误必须可见
      if (e?.code !== 'ENOENT') this._log(`[校准] 读取缓存失败（${this.cacheFile}）: ${e.message}`)
      return { version: CACHE_VERSION, entries: {} }
    }
  }

  /**
   * 落盘缓存
   * @returns {boolean} 是否写成功（失败已通过 _log 报出，不影响校准结果）
   */
  _saveCache () {
    if (!this.cacheFile) return false
    const tmp = this.cacheFile + '.' + randomUUID() + '.tmp'
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(this.cache, null, 1), 'utf8')
      fs.renameSync(tmp, this.cacheFile)
      return true
    } catch (e) {
      // 写失败不打断校准，但必须可见：否则下次启动仍是「未校准」，用户会以为校准没跑
      this._log(`[校准] 缓存写入失败（${this.cacheFile}）: ${e.message}`)
      return false
    } finally {
      try { fs.unlinkSync(tmp) } catch { /* 未创建或已改名 */ }
    }
  }

  /** 装备指纹：任一变化都会让缓存自动失效（含引擎指纹） */
  static signature (member, gName, backend) {
    const av = member?.av || {}
    const a = av.attr || {}
    return JSON.stringify([
      gName,
      av.level, av.promote, av.cons,
      av.talent?.a?.original, av.talent?.e?.original, av.talent?.q?.original,
      av.weapon?.name, av.weapon?.affix, av.weapon?.level, av.weapon?.promote,
      member?.sets ?? av.artis?.sets ?? {},
      // 仅春潮缓存需区分面板是否已含常驻攻击被动。
      ...(toGcsimWeapon(av.weapon?.name) === 'chunchao' ? [missingWeaponAtkRate(av)] : []),
      [a.hp, a.atk, a.def, a.mastery, a.cpct, a.cdmg, a.recharge].map((v) => (v == null ? null : Math.round(v * 1000) / 1000)),
      // 引擎变了，gcsim 自带的基础值可能一起变 → 旧校准值不再成立
      engineStamp(backend),
    ])
  }

  // ────────────────────────── 探针 ──────────────────────────

  /**
   * print-only 探针：一次仿真内用脚本二分搜索直读全部属性。
   *
   * 为什么不用动作：`print` 不是动作，所有条件在开局求值，
   * 因此**不会触发任何"触发后才有"的武器/套装/技能效果** —— 只测基础面板。
   *
   * 注意 gcsim 词法器不支持科学计数法（lexNumber 只认 [+-]digits[.digits]），
   * 因此所有数值必须用十进制字面量输出，绝不能出现 `1e-5` 这类写法。
   *
   * @param declLines  角色声明行（角色 + 武器 + 套装 + 待测的 add stats）
   * @param gName      gcsim 角色名
   * @returns { [statKey]: number }  直读值（完整浮点精度）
   */
  _readStats (declLines, gName) {
    const script = CALIBRATED_STATS.map((spec, i) => {
      const v = `v${i}`
      const hi = spec.defHi
      const eps = spec.pct ? BISECT_EPS : Math.max(BISECT_EPS, BISECT_EPS * hi)
      return [
        `let ${v}_lo = 0;`,
        `let ${v}_hi = ${dec(hi)};`,
        `let ${v}_i = 0;`,
        `while ${v}_hi - ${v}_lo > ${dec(eps)} && ${v}_i < ${BISECT_MAX_STEPS} {`,
        `  let ${v}_m = (${v}_lo + ${v}_hi) * 0.5;`,
        `  if .${gName}.stats.${spec.key} >= ${v}_m { ${v}_lo = ${v}_m; } else { ${v}_hi = ${v}_m; }`,
        `  ${v}_i = ${v}_i + 1;`,
        `}`,
        `print("Z|${spec.key}|", ${v}_lo);`,
      ].join('\n')
    }).join('\n')

    const cfg = [
      'options iteration=1 workers=1 duration=1;', '',
      ...declLines, '',
      'target lvl=100 resist=0.1;', '',
      `active ${gName};`,
      script,
    ].join('\n')

    // 与整轴使用相同后端：原生探针不创建 WASM，强制 WASM 也不会偷换到 exe。
    const data = this.sim ? this._readStatsWasm(cfg) : this._readStatsExe(cfg)
    this.counters.probes++

    const out = {}
    for (const l of data.logs || []) {
      if (l.event !== 'user' || typeof l.msg !== 'string') continue
      const m = /^Z\|([^|]+)\|([\d.eE+-]+)$/.exec(l.msg.trim())
      if (m) out[m[1]] = Number(m[2])
    }
    const missing = CALIBRATED_STATS.filter((s) => out[s.key] == null).map((s) => s.key)
    if (missing.length) throw new Error(`校准探针未返回属性（${gName}）: ${missing.join(', ')}`)
    return out
  }

  /** WASM print-only 探针（旧路径，保持原行为） */
  _readStatsWasm (cfg) {
    const v = this.sim.validate(cfg)
    if (v.error) throw new Error(`校准探针配置非法: ${v.error}`)

    let data
    if (typeof this.sim.sample === 'function') {
      data = this.sim.sample(cfg, 1)
    } else {
      const ret = this.sim.sandbox.sample(String(cfg), '1')
      try {
        data = JSON.parse(String(ret))
      } catch (e) {
        throw new Error(`校准探针返回异常: ${String(ret).slice(0, 200)}`)
      }
    }
    if (!data || data.error) throw new Error(`校准探针执行失败: ${data?.error || '无返回'}`)
    return data
  }

  /**
   * exe 后端 print-only 探针：用 `gcsim.exe -c cfg -nr -sample out.json`。
   * `-nr` 跳过完整仿真（不发动作），sample 输出开局日志与 print 行。
   * 注意 exe 的 sample 日志里 print 的输出在 `event === 'user'` 的 msg 中，
   * 与 WASM 结构一致（都是同一套 Sample 序列化）。
   */
  _readStatsExe (cfg) {
    const exe = findExe()
    if (!exe) throw new Error(engineIssue({ prefer: 'exe' }) || '原生引擎不可用')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calib-'))
    const cfgFile = path.join(tmpDir, 'probe.txt')
    const outFile = path.join(tmpDir, 'sample.json')
    try {
      fs.writeFileSync(cfgFile, cfg, 'utf8')
      const r = spawnSync(exe, ['-c', cfgFile, '-nr', '-sample', outFile], {
        encoding: 'utf8',
        timeout: 60_000,
        windowsHide: true,
      })
      if (r.error) throw new Error(`exe 探针启动失败: ${r.error.message}`)
      if (r.status !== 0) {
        const msg = (r.stderr || r.stdout || '').toString().trim()
        throw new Error(`exe 探针配置非法: ${msg.split('\n').slice(0, 2).join(' ') || `exit ${r.status}`}`)
      }
      const raw = fs.readFileSync(outFile, 'utf8')
      const data = JSON.parse(raw)
      if (data?.error) throw new Error(`exe 探针执行失败: ${data.error}`)
      return data
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (_) {}
    }
  }

  /** 测量一组属性（保持旧签名以兼容 verifyTeam） */
  measureAll (declLines, gName) {
    return this._readStats(declLines, gName)
  }

  _hiFor (spec, target) {
    return Math.max(spec.defHi, Math.abs(target) * 2 + (spec.pct ? 0.2 : 20))
  }

  // ──────────────────────── 单角色校准 ────────────────────────

  /**
   * 校准一名角色
   * @returns { gcsimName, stats: ["atk%=1.0898", ...], line: "flins add stats ...;", targets, final, warnings, cached }
   */
  calibrateMember (member, { force = false } = {}) {
    const name = memberNameOf(member)
    const gName = toGcsimChar(name)
    if (!gName) return { name, error: `未收录角色：${name}` }

    // 即使旧缓存收敛，也不能复用占位武器或忽略的套装。
    resolveEquipment(member)
    const sig = PanelCalibrator.signature(member, gName, this.backend)
    const key = `${this.uid}:${gName}`

    if (!force) {
      const hit = this.cache.entries?.[key]
      if (hit?.converged && hit.sig === sig) {
        this.counters.cacheHits++
        return { name, gcsimName: gName, stats: hit.stats, line: hit.line, targets: hit.targets, final: hit.final, warnings: hit.warnings || [], converged: true, cached: true }
      }
    }

    // 声明行（角色 + 武器 + 套装），不加 stats —— 这就是「gcsim 自带」的基准
    const full = charSection({ ...member, name }, { mode: 'final' })
    const declLines = full.filter((l) => !/\sadd stats\s/.test(l)).map((l) => l.trim()).filter(Boolean).filter((l) => !/^add stats/.test(l))
    if (!declLines.length) return { name, error: `无法生成配置段：${name}` }

    // 目标值 = 面板 + 面板外常驻被动
    const extraAtk = missingWeaponAtkRate(member.av)
    const targets = panelTarget(member.av, extraAtk)
    const attr = member.av?.attr || {}
    const panelAtk = (attr.atk || 0) + (attr.atkBase || attr.staticAttr?.atk?.base || 0) * extraAtk
    const hasA4 = member.av?.promote != null ? member.av.promote >= 4 : (member.av?.level || 90) > 60
    const bonusFn = hasA4 && TALENT_STAT_BONUS[gName]
    const talentBonus = bonusFn ? (bonusFn({ panel: { atk: panelAtk, hp: attr.hp || 0, def: attr.def || 0 }, cons: member.av?.cons || 0 }) || {}) : {}
    for (const [k, v] of Object.entries(talentBonus)) {
      if (targets[k] == null) targets[k] = 0
      targets[k] += v
    }

    const warnings = []

    /** 当前增量（从目标值起猜，闭环迅速收敛） */
    const add = {}
    for (const spec of CALIBRATED_STATS) add[spec.key] = Math.max(0, targets[spec.key] || 0)

    const buildLine = () => {
      const parts = CALIBRATED_STATS
        .map((s) => [s.key, add[s.key]])
        .filter(([, v]) => v != null && Math.abs(v) > 1e-6)
        .map(([k, v]) => `${k}=${round6(Math.max(0, v))}`)
      return `${gName} add stats ${parts.join(' ')};`
    }

    const final = {}
    let converged = false
    for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
      const line = buildLine()
      const ctx = [...declLines, line, '']
      // print-only 探针：一次仿真直读全部属性，不执行任何动作
      const measured = this._readStats(ctx, gName)
      let maxErr = 0
      for (const spec of CALIBRATED_STATS) {
        const target = targets[spec.key] || 0
        const got = measured[spec.key]
        const diff = target - got
        const denom = Math.max(Math.abs(target), spec.pct ? 0.05 : 5)
        maxErr = Math.max(maxErr, Math.abs(diff) / denom)
        if (Math.abs(diff) > 1e-6) {
          const next = add[spec.key] + diff
          if (next < 0) {
            // gcsim 自带值已高于目标：无法用负数抵消（通常意味着漏登记了面板外被动天赋）。
            // 只有超出量本身有意义时才警告 —— 二分残差是测量噪声。
            const builtinExcess = -next
            const noiseFloor = spec.pct ? 0.005 : 1
            if (builtinExcess > noiseFloor && !warnings.some((w) => w.stat === spec.key)) {
              warnings.push({ stat: spec.key, target: round6(target), builtin: round6(got - add[spec.key]) })
            }
            add[spec.key] = 0
          } else {
            add[spec.key] = next
          }
        }
        final[spec.key] = { target: round6(target), measured: round6(got) }
      }
      if (maxErr < TOLERANCE) { converged = true; break }
    }

    const stats = CALIBRATED_STATS
      .map((s) => [s.key, add[s.key]])
      .filter(([, v]) => v != null && Math.abs(v) > 1e-6)
      .map(([k, v]) => `${k}=${round6(Math.max(0, v))}`)
    const line = `${gName} add stats ${stats.join(' ')};`

    const result = {
      name,
      gcsimName: gName,
      stats,
      line,
      targets: Object.fromEntries(Object.entries(targets).map(([k, v]) => [k, round6(v)])),
      final,
      warnings,
      converged,
      cached: false,
    }

    this.cache.entries[key] = { sig, stats, line, targets: result.targets, final, warnings, converged, at: new Date().toISOString() }
    this.counters.calibrated++
    return result
  }

  /**
   * 校准整队（逐角色容错）
   *
   * 单个角色探针失败（角色未收录、配置非法、wasm 报错）只记录 error 并继续，
   * 不让一个坏角色拖掉整队；已成功的角色仍然落盘，下次可直接命中缓存。
   *
   * @param members 成员数组（含 av / char / sets）
   * @returns Map: 角色名 → 校准结果（失败项形如 { name, error }）
   */
  calibrateTeam (members, opts = {}) {
    const out = new Map()
    for (const m of members || []) {
      const name = memberNameOf(m)
      try {
        out.set(name, this.calibrateMember(m, opts))
      } catch (e) {
        out.set(name, { name, error: e?.message || String(e) })
      }
    }
    this.saved = this._saveCache()
    return out
  }

  /**
   * 校验：重新直读校准后配置里的实际属性（print-only，不执行动作）
   * @returns [{ name, checks: [{ stat, target, measured, ok }] }]
   */
  verifyTeam (members, calibration) {
    const out = []
    for (const m of members) {
      const name = memberNameOf(m)
      const cal = calibration.get(name)
      if (!cal?.line) continue
      const gName = cal.gcsimName
      const full = charSection({ ...m, name }, { mode: 'final' })
      const declLines = full.filter((l) => !/\sadd stats\s/.test(l)).map((l) => l.trim()).filter(Boolean)
      const ctx = [...declLines, cal.line, '']
      const measured = this._readStats(ctx, gName)
      const checks = CALIBRATED_STATS.map((spec) => {
        const target = cal.targets[spec.key] || 0
        const got = measured[spec.key]
        const denom = Math.max(Math.abs(target), spec.pct ? 0.05 : 5)
        return { stat: spec.key, target: round6(target), measured: round6(got), ok: Math.abs(got - target) / denom < TOLERANCE * 2 }
      })
      out.push({ name, gcsimName: gName, checks })
    }
    return out
  }

  /** 把校准结果转成 charSection/buildConfig 可用的 { 角色名: ["k=v", ...] } */
  static toStatsMap (calibration) {
    const map = {}
    for (const [name, cal] of calibration) {
      if (cal?.converged && cal.stats?.length) map[name] = cal.stats
    }
    return map
  }
}

/**
 * 按 (uid, gcsim 名) 取缓存条目。
 * uid 给定 → 严格 `${uid}:${gName}`；uid 未给定 → 不按 UID 过滤，取该角色 at 最新的一条
 * （签名仍会校验装备/面板/引擎，跨 UID 误用的概率极低；仅作为调用方拿不到 UID 时的兜底）。
 */
function findCacheEntry (entries, uid, gName) {
  if (uid != null) return entries[`${uid}:${gName}`] || null
  const suffix = `:${gName}`
  let best = null
  for (const k of Object.keys(entries)) {
    if (!k.endsWith(suffix)) continue
    const v = entries[k]
    if (!best || String(v?.at || '') > String(best.at || '')) best = v
  }
  return best
}

/**
 * 只读入口：取「已校准」的 stats，供轴路径（axis-gcsim / buildConfig）复用。
 *
 * 同步读 data/panel-calibration.json，**不加载 wasm、不跑仿真**；是否命中由
 * PanelCalibrator.signature（装备/面板/引擎指纹一致）判定。
 * 任何异常都吞掉 —— 最坏返回 {}，绝不让轴路径因校准缓存缺失/损坏而失败。
 *
 * @param {Array} members 成员数组（与校准端同构：含 name / char.name 与 av / sets）
 * @param {{uid?: string|null, cacheFile?: string}} [opts]
 *   uid 为 null 时不按 UID 过滤（取最新一条，见 findCacheEntry）
 * @returns {{ [角色名: string]: string[] }} 插件角色名 → ["atk%=1.0898", ...]
 */
export function loadCalibratedStats (members, { uid = null, cacheFile, backend } = {}) {
  const map = {}
  try {
    if (!Array.isArray(members) || !members.length) return map
    const file = cacheFile === undefined ? path.join(PLUGIN_ROOT, 'data', 'panel-calibration.json') : cacheFile
    if (!file) return map
    const d = JSON.parse(fs.readFileSync(file, 'utf8'))
    // 版本不符说明口径已变，宁可不校准也不用错值
    if (d?.version !== CACHE_VERSION || !d.entries) return map
    for (const member of members) {
      try {
        const name = memberNameOf(member)
        const gName = name ? toGcsimChar(name) : null
        if (!name || !gName) continue
        const hit = findCacheEntry(d.entries, uid, gName)
        if (!hit?.converged || hit.sig !== PanelCalibrator.signature(member, gName, backend)) continue
        if (!Array.isArray(hit.stats) || !hit.stats.length) continue
        map[name] = hit.stats
      } catch (_) { /* 单个角色异常不影响其它角色 */ }
    }
  } catch (_) { /* 缓存缺失/损坏/权限问题 → 视为未校准 */ }
  return map
}

/**
 * 便捷入口：校准一队（供 #队伍校准 指令用），返回结构化摘要。
 *
 * 原生探针不依赖 WASM；WASM 探针与整轴共用队列，避免污染正在聚合的结果。
 * 引擎不可用、单角色失败会收进 error/warnings，供指令直接回显。
 *
 * @param {Array} members 成员数组（与校准端同构：含 name / char.name 与 av / sets）
 * @param {{
 *   uid?: string|null, cacheFile?: string, force?: boolean,
 *   sim?: object|null, quiet?: boolean
 * }} [opts]
 *   uid 为 null 时缓存归入 'unknown' 桶（读取侧 loadCalibratedStats 按签名兜底匹配）
 *   force 为 true 时忽略缓存强制重测
 *   sim 可注入已创建的引擎（测试用），缺省则懒加载
 * @returns {Promise<{
 *   ok: boolean, total: number, matched: number, failed: number, backend: string, saved: boolean,
 *   entries: { [角色名: string]: { gcsimName: string, stats: string[], at: string|null, cached: boolean, converged: boolean } },
 *   statsMap: { [角色名: string]: string[] },
 *   warnings: string[], error?: string, cacheFile: string, elapsedMs: number
 * }>}
 */
export async function calibrateTeamFromMembers (members, { uid = null, cacheFile, force = false, sim = null, quiet = false } = {}) {
  const t0 = Date.now()
  const file = cacheFile === undefined ? path.join(PLUGIN_ROOT, 'data', 'panel-calibration.json') : cacheFile
  const summary = {
    ok: false, total: 0, matched: 0, failed: 0, backend: 'none', saved: false,
    entries: {}, statsMap: {}, warnings: [], cacheFile: file, elapsedMs: 0,
  }
  if (!Array.isArray(members) || !members.length) {
    summary.error = '没有可校准的成员'
    return summary
  }
  summary.total = members.length

  const bucket = uid == null ? 'unknown' : String(uid)
  let calibrator
  let calibration
  const probe = engine => {
    calibrator = new PanelCalibrator(engine, { uid: bucket, cacheFile: file, quiet })
    calibration = calibrator.calibrateTeam(members, { force })
    summary.saved = calibrator.saved
  }
  try {
    summary.backend = sim ? 'wasm' : engineStatus().active
    if (summary.backend === 'none') throw new Error(engineIssue() || 'gcsim 引擎未就绪')
    if (!sim && summary.backend === 'wasm') await withWasm(probe)
    else probe(sim)
  } catch (err) {
    summary.error = '校准失败：' + (err?.message || String(err))
    summary.elapsedMs = Date.now() - t0
    return summary
  }

  for (const [name, r] of calibration) {
    if (r?.error) {
      summary.failed++
      summary.warnings.push(`${name}: ${r.error}`)
      continue
    }
    summary.matched++
    const hit = calibrator.cache.entries?.[`${bucket}:${r.gcsimName}`]
    summary.entries[name] = {
      gcsimName: r.gcsimName,
      stats: r.stats || [],
      at: hit?.at || null,
      cached: !!r.cached,
      converged: !!r.converged,
    }
    for (const w of r.warnings || []) {
      summary.warnings.push(`${name}: ${w.stat} 目标 ${w.target} 低于 gcsim 自带值 ${w.builtin}`)
    }
  }
  summary.statsMap = PanelCalibrator.toStatsMap(calibration)
  summary.ok = summary.matched > 0
  summary.elapsedMs = Date.now() - t0
  return summary
}

/**
 * 便捷入口：校准一队并返回配置用的 stats map
 * @returns { Map, statsMap, calibrator }
 */
export function calibrateTeam (sim, members, opts = {}) {
  const calibrator = new PanelCalibrator(sim, opts)
  const calibration = calibrator.calibrateTeam(members, opts)
  return { calibration, statsMap: PanelCalibrator.toStatsMap(calibration), calibrator }
}

export default {
  PanelCalibrator, calibrateTeam, calibrateTeamFromMembers, loadCalibratedStats,
  TALENT_STAT_BONUS, CALIBRATED_STATS, panelTarget,
  BISECT_EPS, BISECT_MAX_STEPS, MAX_ITERATIONS, TOLERANCE,
}
