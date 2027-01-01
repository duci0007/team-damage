/**
 * 校准分两层：先核对圣遗物与面板拆出的词条，再读 gcsim 的开局属性。
 * 开局已含护摩按生命转攻击、夜兰固有天赋等战斗加成，不能倒扣到圣遗物。
 * 完整词条始终为准；缺件时才使用同一面板、装备和后端的校准记录。
 */
import fs from 'node:fs'
import { DEFAULT_CONFIG } from './defaults.js'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { artifactStats, charSection, missingWeaponAtkRate, panelStats, resolveEquipment, toGcsimChar, toGcsimWeapon } from './config.js'
import { findExe, engineStatus, engineIssue, withWasm } from './gcsim-engine.js'
import { engineTalentLevels } from './talent-levels.js'

const PLUGIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// v5 及更早的记录可能把战斗被动误减到真实词条上。
const CACHE_VERSION = 6

function engineStamp (prefer) {
  const state = engineStatus({ prefer })
  const file = state[state.active]
  if (!file) return null
  return [state.active, path.basename(file.path), file.size, file.mtimeMs]
}

export const TOLERANCE = 0.004
export const CALIBRATED_STATS = ['atk%', 'atk', 'hp%', 'hp', 'def%', 'def', 'cr', 'cd', 'em', 'er']
  .map(key => ({ key, pct: !['atk', 'hp', 'def', 'em'].includes(key) }))
const tracked = new Set(CALIBRATED_STATS.map(s => s.key))
const numericStats = parts => Object.fromEntries(parts.map(part => {
  const [k, n] = part.split('=')
  return [k, Number(n)]
}))
const tolerance = (s, target) => Math.max(s.pct ? 0.0005 : 0.05, Math.abs(target) * TOLERANCE)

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
   *   示例：面板 em 39.63 + A4 160 = 199.63；战斗精通由引擎计算，不再写入圣遗物。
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
      if (!d.entries || typeof d.entries !== 'object' || Array.isArray(d.entries)) {
        throw new Error('缺少有效的校准条目')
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
      ...engineTalentLevels(av, gName).levels,
      av.weapon?.name, av.weapon?.affix, av.weapon?.level, av.weapon?.promote,
      member?.sets ?? av.artis?.sets ?? {},
      // 同样的总攻击可能来自不同的百分比和固定值，换装后不能共用增量。
      artifactStats(av.artis),
      ['atk', 'def', 'hp'].map(k => [a.staticAttr?.[k]?.pct, a.staticAttr?.[k]?.plus]),
      // 仅春潮缓存需区分面板是否已含常驻攻击被动。
      ...(toGcsimWeapon(av.weapon?.name) === 'chunchao' ? [missingWeaponAtkRate(av)] : []),
      [a.hp, a.atk, a.def, a.mastery, a.cpct, a.cdmg, a.recharge].map((v) => (v == null ? null : Math.round(v * 1000) / 1000)),
      // 引擎变了，gcsim 自带的基础值可能一起变 → 旧校准值不再成立
      engineStamp(backend),
    ])
  }

  // ────────────────────────── 探针 ──────────────────────────

  // 直接读浮点数（含负值）。旧二分把充能限制在 300% 以内，
  // 并在迭代时把暂时越界的中间值当成了真实属性。
  _readStats (declLines, gName) {
    const script = CALIBRATED_STATS.map(({ key }) =>
      'print("Z|' + key + '|", .' + gName + '.stats.' + key + ');'
    ).join('\n')
    const cfg = [
      'options iteration=1 workers=1 duration=1;', '',
      ...declLines, '',
      'target lvl=' + DEFAULT_CONFIG.defaultEnemyLv + ' resist=0.1;', '',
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
    const missing = CALIBRATED_STATS.filter((s) => !Number.isFinite(out[s.key])).map((s) => s.key)
    if (missing.length) throw new Error(`校准探针未返回属性（${gName}）: ${missing.join(', ')}`)
    return out
  }

  /** WASM print-only 探针 */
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
    const { mappedSets } = resolveEquipment(member)
    const sig = PanelCalibrator.signature(member, gName, this.backend)
    const key = `${this.uid}:${gName}`

    if (!force) {
      const hit = this.cache.entries?.[key]
      if (hit?.converged && hit.sig === sig) {
        this.counters.cacheHits++
        return { name, gcsimName: gName, source: hit.source, stats: hit.stats, line: hit.line, targets: hit.targets, final: hit.final, warnings: hit.warnings || [], converged: true, cached: true }
      }
    }

    const raw = artifactStats(member.av.artis)
    const inferred = panelStats(member.av, { char: member.char, mappedSets })
    const source = raw ? 'artifact' : 'panel'
    const stats = (raw || inferred).filter(part => tracked.has(part.split('=')[0]))
    const line = stats.length ? gName + ' add stats ' + stats.join(' ') + ';' : ''
    const measured = this._readStats(charSection(member), gName)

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
    const final = {}
    let converged = true
    const fromPanel = numericStats(inferred)
    const fromGear = numericStats(stats)
    for (const spec of CALIBRATED_STATS) {
      const k = spec.key
      const target = targets[k]
      const got = measured[k]
      if (!Number.isFinite(got) || !Number.isFinite(target)) throw new Error('校准属性无效：' + k)
      const delta = got - target
      final[k] = { target: round6(target), measured: round6(got) }
      // 有独立词条时，对账比较的是两份战斗前输入，而非带被动的开局值。
      const expected = fromPanel[k] ?? 0
      const actual = fromGear[k] ?? 0
      if (raw && Math.abs(expected - actual) > tolerance(spec, expected)) {
        converged = false
        warnings.push(k + ' 词条 ' + actual + ' 与面板反推 ' + expected + ' 不符，保留原词条')
      }
      if (Math.abs(delta) <= tolerance(spec, target)) continue
      if (delta < 0) converged = false
      warnings.push(k + ' 开局 ' + round6(got) + '，参考 ' + round6(target) + '（差值 ' + (delta > 0 ? '+' : '') + round6(delta) + '，不改写词条）')
    }

    const result = {
      name,
      gcsimName: gName,
      source,
      stats,
      line,
      targets: Object.fromEntries(Object.entries(targets).map(([k, v]) => [k, round6(v)])),
      final,
      warnings,
      converged,
      cached: false,
    }

    this.cache.entries[key] = { sig, source, stats, line, targets: result.targets, final, warnings, converged, at: new Date().toISOString() }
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
      if (!cal?.converged || !cal.final) continue
      const gName = cal.gcsimName
      const full = charSection({ ...m, name }, { calibratedStats: cal.stats })
      const measured = this._readStats(full, gName)
      const checks = CALIBRATED_STATS.map((spec) => {
        const target = cal.final[spec.key].measured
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

/** 只读校准缓存按文件元数据复用，避免推荐/复验反复同步读盘与 JSON.parse。 */
const cacheFileMemo = new Map()
function readCalibrationFile (file) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) { cacheFileMemo.delete(file); return null }
    const stamp = [stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
    const hit = cacheFileMemo.get(file)
    if (hit?.stamp === stamp) return hit.data
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    cacheFileMemo.set(file, { stamp, data })
    return data
  } catch {
    cacheFileMemo.delete(file)
    return null
  }
}

/**
 * 只读入口：仅在圣遗物词条不完整时复用已核对的面板反推值。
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
    // 推荐时会反复生成多队配置。完整面板无需为每队读盘、解析缓存或查询后端签名。
    const incomplete = members.filter(m => !artifactStats(m.av?.artis))
    if (!incomplete.length) return map
    const file = cacheFile === undefined ? path.join(PLUGIN_ROOT, 'data', 'panel-calibration.json') : cacheFile
    if (!file) return map
    const d = readCalibrationFile(file)
    // 版本不符说明口径已变，宁可不校准也不用错值
    if (d?.version !== CACHE_VERSION || !d.entries) return map
    for (const member of incomplete) {
      try {
        const name = memberNameOf(member)
        const gName = name ? toGcsimChar(name) : null
        if (!name || !gName) continue
        const hit = findCacheEntry(d.entries, uid, gName)
        if (!hit?.converged || hit.source !== 'panel' || hit.sig !== PanelCalibrator.signature(member, gName, backend)) continue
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
    if (r?.converged) summary.matched++
    else summary.failed++
    const hit = calibrator.cache.entries?.[`${bucket}:${r.gcsimName}`]
    summary.entries[name] = {
      gcsimName: r.gcsimName,
      source: r.source,
      stats: r.stats || [],
      at: hit?.at || null,
      cached: !!r.cached,
      converged: !!r.converged,
    }
    for (const w of r.warnings || []) {
      summary.warnings.push(name + ': ' + w)
    }
  }
  summary.statsMap = PanelCalibrator.toStatsMap(calibration)
  summary.ok = summary.matched > 0 && !summary.failed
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
  TOLERANCE,
}
