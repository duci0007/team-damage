/**
 * gcsim 驱动层 —— 用官方 WASM 跑真实战斗模拟
 *
 * 为什么用 gcsim：
 *   它实现了完整机制（帧级轴长 / 元素附着与 ICD / 充能与吃球时机 /
 *   复杂角色状态机如哥伦比娅引力值、伊涅芙薇尔琪塔、尼可奥迹造影），
 *   是社区公认的参考实现。自己复刻这些没有意义且准确度上限就是它。
 *
 * 我们的独特部分在别处：miao 面板接入 / 中文指令 / 骨架枚举 / 出图。
 *
 * 组成：
 *   bin/wasm_exec.js  Go 官方引导（需与编译 wasm 的 Go 版本匹配）
 *   bin/main.wasm     gcsim 官方构建（42MB，来自 gcsim.app）
 *   node_modules/@msgpack/msgpack  结果解码（gcsim 用 msgpack 返回 Summary）
 *
 * 用法：
 *   const sim = await Gcsim.create()
 *   const r = sim.run(configString)      // 一次仿真
 *   sim.dispose()
 */

import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const _dir = path.dirname(fileURLToPath(import.meta.url))
/** 插件根（本文件在 model/ 下） */
const PLUGIN_ROOT = path.join(_dir, '..')

/**
 * 从一条伤害日志里提取「这一击实际生效的增益」。
 *
 * gcsim 把每个 buff 记成一个数组，首项是状态：
 *   ["status: added", "expiry_frame: 260", "atk: 1203.03", "pyro%: 0.15"]
 *   ["status: rejected", "reason: conditions not met"]
 * 只有 added 的算生效；expiry_frame = -1 表示常驻（无到期）。
 *
 * @param {Object} inner 日志的 logs 字段
 * @returns {Array<{key:string, label:string, mods:string[], permanent:boolean}>}
 */
export function extractHitBuffs (inner) {
  const out = []
  const add = (key, value, group) => {
    if (typeof key !== 'string' || !Array.isArray(value) || value[0] !== 'status: added') return
    const mods = []
    let expiryFrame = null
    for (const item of value.slice(1)) {
      if (typeof item !== 'string') continue
      if (item.startsWith('expiry_frame:')) {
        const f = Number(item.split(':')[1])
        if (Number.isFinite(f)) expiryFrame = f
      } else mods.push(item)
    }
    out.push({ key, group, mods, permanent: expiryFrame != null && expiryFrame < 0, expiryFrame })
  }
  for (const [key, val] of Object.entries(inner || {})) {
    if (!Array.isArray(val)) continue
    // 原生日志：两种嵌套字段是交替的 [名称, 状态数组, ...]。岩共鸣同名的
    // 增伤和减抗属于不同乘区，不能按名称直接去重，也不能再乘一次伤害。
    if (key === 'pre_damage_mods' || key === 'resist_mods') {
      for (let i = 0; i + 1 < val.length; i += 2) add(val[i], val[i + 1], key)
    } else add(key, val, 'stats')
  }
  return out
}

// 只统计直接月反应命中时日志记录的状态，不把状态覆盖率当作伤害乘区。
// 例如芙宁娜Q虽记录了 dmg%，不会把普通增伤套给无视该乘区的月反应。
const directLunar = { 菲林斯: 32, 奈芙尔: 33, 兹白: 34 }
// 模拟器状态覆盖按命中数，不表示这些事件的伤害占比。
const lunarKeys = {
  'gleaming-moon-intent-cr': '穹境暴击', 'gleaming-moon-devotion-em': '纺月精通',
  'dm-4pc': '深林减抗', 'lauma-skill-shred-dendro': '菈乌玛减抗',
  'linnea-a1': '莉奈娅减抗', vvelectro: '翠绿减雷抗', ttds: '讨龙攻击',
  'khaj-nisut-team-buff': '圣显团队精通', 'nilou-a1-em': '妮露精通', 'nilou-c2-dendro': '妮露减草抗',
  'nahida-a1': '纳西妲共享精通', 'nahida-c2-lunarbloom': '纳西妲二命',
  'zhongli-geo': '玉璋减岩抗', 'albedo-a4': '阿贝多精通', 'illuga-a1-em': '叶洛亚精通'
}
function coverageNote (name, hits, buffs, logs, names) {
  const counts = buffs.filter(b => lunarKeys[b.key]).map(b => lunarKeys[b.key] + ' ' + b.hits + '/' + hits)
  const notes = counts.length ? [name + '直接月反应（单次取样）：' + counts.join('、')] : []
  // 水环本身零伤害，只计成功施加水元素的事件。千织、人偶和阳华按各自伤害来源计数。
  const nilou = names.indexOf('妮露'), chiori = names.indexOf('千织'), albedo = names.indexOf('阿贝多')
  if (nilou >= 0) {
    const apps = logs.filter(e => e.char_index === nilou && e.event === 'element' && e.logs?.abil === 'Tranquility Aura' && e.logs.applied_ele === 'hydro')
    notes.push('妮露水环挂水 ' + apps.length + ' 次')
  }
  const hitsBy = (idx, abil) => logs.filter(e => e.char_index === idx && e.event === 'damage' && e.logs?.damage > 0 && e.logs.abil === abil).length
  if (albedo >= 0) notes.push('阳华后台命中 ' + hitsBy(albedo, 'Abiogenesis: Solar Isotoma (Tick)') + ' 次')
  if (chiori >= 0) {
    const dolls = ['Tamato', 'Tamato - Construct'].map(key => hitsBy(chiori, 'Fluttering Hasode (' + key + ')'))
    notes.push('千织人偶命中 ' + dolls[0] + ' 次，第二人偶 ' + dolls[1] + ' 次')
  }
  return notes.join('；')
}
export function lunarBuffAudit (logs, names) {
  const slots = names.map((name, i) => ({ name, i, tag: directLunar[name] })).filter(s => s.tag)
  const results = []
  for (const { name, i, tag } of slots) {
    const buffs = new Map()
    let hits = 0
    for (const e of logs || []) {
      if (e.event !== 'damage' || e.char_index !== i || !(e.logs?.damage > 0) || e.logs['attack-tag'] !== tag) continue
      hits++
      const seen = new Set()
      for (const { key, group, mods } of extractHitBuffs(e.logs)) {
        const id = group + ':' + key
        if (seen.has(id)) continue
        seen.add(id)
        if (!buffs.has(id)) buffs.set(id, { key, group, example: mods, hits: 0 })
        buffs.get(id).hits++
      }
    }
    if (hits) {
      const list = [...buffs.values()]
      results.push({ name, hits, buffs: list, note: coverageNote(name, hits, list, logs, names) })
    }
  }
  return results
}

/** 读目标身上的元素附着（日志里是 "aura": [...] 或 "target-aura" 之类，缺则忽略） */
function readAura (inner) {
  for (const [k, v] of Object.entries(inner || {})) {
    if (!/aura/i.test(k)) continue
    if (Array.isArray(v) && v.length) return v.map(String)
    if (typeof v === 'string' && v) return [v]
  }
  return null
}

/**
 * 从 calc 事件里提取这一击的乘区，转成卡片能直接显示的形状。
 *
 * 字段含义（gcsim pkg/enemy/damage.go）：
 *   talent / total_scaling  倍率与攻击力（伤害值区）
 *   atk_per / flat_atk      攻击力百分比与固定值
 *   bonus_dmg               增伤区（1 + Σdmg%）
 *   cr / cd / is_crit       暴击率 / 暴击伤害 / 本次是否暴击
 *   def_mod / def_per       防御区系数 / 敌方减防
 *   res / res_mod           抗性 / 抗性区系数
 *   react_mult / reaction_type  反应倍率与类型（星超导等直接反应）
 *   em / em_bonus           精通与精通加成
 *   elevation_bonus         擢升
 */
function extractZones (c) {
  if (!c) return null
  const n = v => (Number.isFinite(v) ? v : 0)
  const pct = v => `${(n(v) * 100).toFixed(1)}%`
  return {
    talent: n(c.talent),
    atkPer: n(c.atk_per),
    flatAtk: n(c.flat_atk),
    baseAtk: n(c.base_atk),
    em: n(c.em),
    emBonus: n(c.em_bonus),
    bonusDmg: n(c.bonus_dmg),
    critRate: n(c.cr),
    critDmg: n(c.cd),
    isCrit: !!c.is_crit,
    defMod: n(c.def_mod),
    defPer: n(c.def_per),
    ignoreDef: n(c.ignore_def),
    res: n(c.res),
    resMod: n(c.res_mod),
    reactMult: n(c.react_mult),
    reactBonus: n(c.react_bonus),
    reactBaseDmgBonus: n(c.react_base_dmg_bonus),
    reactionType: String(c.reaction_type || ''),
    elevation: n(c.elevation_bonus),
    // 已经格式化的展示串（模板直接用，省得在 art-template 里算）
    text: {
      atk: `倍率 ${(n(c.talent) * 100).toFixed(1)}%`,
      dmgBonus: `${n(c.bonus_dmg) >= 0 ? '+' : ''}${pct(c.bonus_dmg)}`,
      crit: `${(n(c.cr) * 100).toFixed(1)}% / ${(n(c.cd) * 100).toFixed(1)}%`,
      def: `${(n(c.def_mod) * 100).toFixed(1)}%`,
      res: `${(n(c.res_mod) * 100).toFixed(1)}%`,
      react: n(c.react_mult) ? `×${n(c.react_mult).toFixed(2)}` : '',
      em: `${Math.round(n(c.em))} 精通`,
      elevation: n(c.elevation_bonus) ? pct(c.elevation_bonus) : '',
    },
  }
}
const BIN = path.join(PLUGIN_ROOT, 'bin')

const require_ = createRequire(import.meta.url)

/**
 * 结果数组的位置映射。
 *
 * 依据 gcsim 源码 pkg/agg/summary.go 的 `Summary` 结构（msgp:tuple 编码为位置数组）：
 *
 *   type Summary struct {
 *     Seed          uint64             // 0
 *     Duration      int                // 1   ← 真实轴长（帧），与 iteration 无关
 *     TotalDamage   float64            // 2
 *     DPS           float64            // 3
 *     DamageBuckets []float64          // 4
 *     ShieldResults stats.ShieldResult // 5
 *     TargetOverlap bool               // 6
 *     EndStats      []stats.EndStats   // 7
 *     Reactions     int                // 8
 *     Heal          float64            // 9
 *     Energy        float64            // 10
 *     Failures      FailureTimes       // 11
 *     Characters    []CharacterSummary // 12
 *     Enemies       []EnemySummary     // 13
 *   }
 *
 * 注意：Duration 是固定值（等于 options duration 设定的秒数 × 60），
 * 不是「所有 iteration 的平均」，所以直接读即可，不要按条数相除。
 */
const IDX = {
  seed: 0,
  durationFrames: 1,
  totalDamage: 2,
  dps: 3,
  characters: 12,
}

/** CharacterSummary 内部位置（见 pkg/agg/summary.go） */
const CHAR_IDX = {
  activeTime: 0,
  failures: 1,
  actions: 2, // Sums: { Keys: [动作名], Values: [次数] }
  reactions: 3, // Sums: { Keys: [反应名], Values: [次数] }
  energy: 4, // Sums: { Keys: [能量来源], Values: [获得量] }
  damage: 5,
  damageByElement: 6, // Sums
  damageByTarget: 7, // [{Target, Damage}]
  damageBySource: 8, // Sums：招式名（含反应后缀）→ 伤害
  damageInstances: 9, // Sums：招式名 → 命中次数
  cumulative: 10,
}

/** Sums 是 { Keys, Values } 两元素数组 */
function sumsToObject (sums) {
  if (!Array.isArray(sums) || sums.length !== 2) return {}
  const [keys, values] = sums
  const out = {}
  ;(keys || []).forEach((k, i) => { out[k] = Number(values?.[i]) || 0 })
  return out
}

let _decode = null
function getDecode () {
  if (_decode) return _decode
  // 优先用 Node 的解析（兼容 pnpm 提升、自定义 node_modules 布局、包版本升级后的入口变化），
  // 再退回插件内固定路径；都失败才报错。旧实现只认 dist.cjs/index.cjs，换版本即挂。
  const ids = [
    '@msgpack/msgpack',
    '@msgpack/msgpack/dist.cjs/index.cjs',
    '@msgpack/msgpack/dist/index.cjs',
  ]
  for (const id of ids) {
    try {
      const m = require_(id)
      if (typeof m?.decode === 'function') { _decode = m.decode; return _decode }
    } catch (_) { /* 试下一个入口 */ }
  }
  const candidates = [
    path.join(PLUGIN_ROOT, 'node_modules/@msgpack/msgpack/dist.cjs/index.cjs'),
    path.join(PLUGIN_ROOT, 'node_modules/@msgpack/msgpack/dist.cjs/index.js'),
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        const decode = require_(p)?.decode
        if (typeof decode === 'function') { _decode = decode; return _decode }
      } catch (_) { /* 继续尝试 */ }
    }
  }
  throw new Error('缺少 @msgpack/msgpack（结果解码需要）。请查看 plugins/team-damage/README.md 的安装说明。')
}

let wasmCheck

export class Gcsim {
  constructor (sandbox, inst) {
    this.sandbox = sandbox
    this.inst = inst
    this._runs = 0
  }

  /** 不实例化 Go；文件未变时复用格式校验结果。缺解码依赖不缓存，可在安装后重试。 */
  static installation () {
    try {
      const file = path.join(BIN, 'main.wasm')
      const js = path.join(BIN, 'wasm_exec.js')
      const wasm = fs.statSync(file, { throwIfNoEntry: false })
      if (!wasm?.isFile()) return { issue: '缺少 bin/main.wasm' }
      if (wasm.size < 1_000_000) return { issue: 'bin/main.wasm 文件过小或不完整' }
      const loader = fs.statSync(js, { throwIfNoEntry: false })
      if (!loader?.isFile() || !loader.size) return { issue: '缺少或损坏 bin/wasm_exec.js' }
      const stamp = [wasm.size, wasm.mtimeMs, loader.size, loader.mtimeMs].join(':')
      if (wasmCheck?.stamp !== stamp) {
        fs.accessSync(js, fs.constants.R_OK)
        // validate 同时验证 magic、版本和各段边界，避免把只有正确文件头的截断文件判为可用。
        const valid = WebAssembly.validate(fs.readFileSync(file))
        wasmCheck = { stamp, issue: valid ? '' : 'bin/main.wasm 格式错误、文件截断或当前 Node 不支持' }
      }
      if (!wasmCheck.issue) getDecode()
      return wasmCheck
    } catch (err) { return { issue: err.message } }
  }

  static available () { return !Gcsim.installation().issue }

  /** 启动一个实例（约 1.5–2.5 秒；实例可复用，建议常驻） */
  static async create ({ timeoutMs = 90000 } = {}) {
    const { issue } = Gcsim.installation()
    if (issue) throw new Error('gcsim WASM 未就绪：' + issue)
    const src = fs.readFileSync(path.join(BIN, 'wasm_exec.js'), 'utf8')
    const sandbox = {
      console,
      TextEncoder,
      TextDecoder,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      crypto,
      performance,
    }
    sandbox.globalThis = sandbox
    sandbox.self = sandbox
    // vm 沙箱自带另一 realm 的 WebAssembly，会让 wasm_exec 的
    // `instance instanceof WebAssembly.Instance` 判否 → 注入外层实现
    sandbox.WebAssembly = WebAssembly

    vm.createContext(sandbox)
    vm.runInContext(src, sandbox, { filename: 'wasm_exec.js' })

    const inst = new sandbox.Go()
    const mod = await WebAssembly.compile(fs.readFileSync(path.join(BIN, 'main.wasm')))
    inst.run(new WebAssembly.Instance(mod, inst.importObject))

    // Go 把全局函数挂到它自己的 globalThis（即沙箱）
    await new Promise((res, rej) => {
      const t0 = Date.now()
      const tick = () => {
        if (typeof sandbox.initializeWorker === 'function') return res()
        if (Date.now() - t0 > timeoutMs) {
          // 启动失败必须释放 Go 实例，否则 44MB wasm 内存泄漏且无法重建
          try { inst.exit(0) } catch (_) {}
          return rej(new Error('gcsim 启动超时'))
        }
        setTimeout(tick, 50)
      }
      tick()
    })
    return new Gcsim(sandbox, inst)
  }

  /** 校验配置，返回 { error } 或解析后的配置对象 */
  validate (cfg) {
    const ret = this.sandbox.validateConfig(String(cfg))
    try { return JSON.parse(ret) } catch { return { error: String(ret) } }
  }

  /**
   * 跑一次仿真。
   * @returns 解析后的结果，或 { error }
   */
  run (cfg) {
    const init = this.sandbox.initializeWorker(String(cfg))
    if (typeof init === 'string' && init) {
      try { return { error: JSON.parse(init).error } } catch { return { error: String(init) } }
    }
    const ret = this.sandbox.simulate()
    if (typeof ret === 'string') {
      try { return { error: JSON.parse(ret).error } } catch { return { error: String(ret) } }
    }
    let raw
    try {
      const decode = getDecode()
      const u8 = Buffer.from(ret.buffer || ret, ret.byteOffset || 0, ret.byteLength || ret.length)
      raw = decode(u8)
    } catch (e) {
      return { error: '结果解码失败: ' + e.message }
    }
    this._runs++
    return parseSummary(raw)
  }

  /**
   * 跑 N 次迭代并聚合（真正的多迭代统计）。
   *
   * ── 为什么不用 options iteration=N ────────────────────────
   * WASM 暴露的是 `initializeWorker` + `simulate`（单次仿真），
   * `options iteration=N` 在这个 API 下【被忽略】——实测 1 次和 1000 次耗时相同。
   * 真多迭代要用 aggregator API：
   *   initializeAggregator(cfg) → [initializeWorker + simulate + aggregate] × N → flush()
   *
   * @param {string} cfg      配置
   * @param {Object} [opts]
   * @param {number} [opts.iterations] 迭代次数（默认 200）
   * @param {number} [opts.onProgress] 进度回调 (done, total)
   * @returns {Promise<Object>} { stats, iterations, failedIterations, warnings, elapsedMs } 或 { error }
   *   stats 含 dps/total_damage 等的 min/max/mean/sd/q1/q2/q3/histogram；
   *   failedIterations > 0 表示有迭代在 aggregate 阶段失败被跳过（warnings 里带原因）。
   *
   * 注意：本方法为 async，每 20 次迭代让出一次事件循环，
   * 否则 200 迭代 / 双口径会把 Yunzai 主线程同步冻结数十秒。
   */
  async runIterations (cfg, opts = {}) {
    const iterations = Math.max(1, opts.iterations || 200)
    const s = String(cfg)

    // 先校验，避免无效配置跑到一半
    const v = this.validate(s)
    if (v.error) return { error: `validate: ${v.error}` }

    const t0 = Date.now()
    // ① 初始化聚合器（解析配置 + 建 aggregators）
    const aggInit = this.sandbox.initializeAggregator(s)
    if (typeof aggInit === 'string' && aggInit) {
      // 成功时返回整份 SimulationResult 的 JSON；失败时返回 {"error":"..."}。
      // 解析失败说明 Go 侧给了非预期内容 → 直接判错，不能带着坏聚合器继续跑。
      try {
        const j = JSON.parse(aggInit)
        if (j?.error) return { error: `aggregator init: ${j.error}` }
      } catch (_) {
        return { error: `aggregator init: ${String(aggInit).slice(0, 200)}` }
      }
    }

    // ② 循环：每次重新初始化 worker（换随机种子）→ simulate → aggregate
    let doneIters = 0
    let failedIters = 0
    const failures = []
    for (let i = 0; i < iterations; i++) {
      const initErr = this.sandbox.initializeWorker(s)
      if (typeof initErr === 'string' && initErr) {
        try { const j = JSON.parse(initErr); if (j.error) return { error: `iteration ${i + 1}: ${j.error}` } } catch (_) { return { error: `iteration ${i + 1}: ${String(initErr).slice(0, 200)}` } }
      }
      const buf = this.sandbox.simulate()
      if (typeof buf === 'string') {
        try { const j = JSON.parse(buf); if (j.error) return { error: `iteration ${i + 1}: ${j.error}` } } catch (_) { return { error: String(buf).slice(0, 200) } }
      }
      // aggregate 成功返回 nil、失败返回 JSON 错误串（Go cmd/wasm/main.go）。
      // 失败的那次迭代没有进聚合器：必须计数并上报，否则少算伤害还显示成功。
      const aggErr = this.sandbox.aggregate(buf)
      if (aggErr != null) {
        failedIters++
        if (failures.length < 3) failures.push(String(aggErr).slice(0, 200))
      } else {
        doneIters++
      }
      if (opts.onProgress && (i + 1) % 50 === 0) opts.onProgress(i + 1, iterations)
      // 每 20 次让出一次事件循环：单次 simulate 是同步 WASM 调用，不让出会冻结主线程
      if ((i + 1) % 20 === 0) await new Promise(r => setImmediate(r))
    }

    if (doneIters === 0) {
      return { error: `聚合失败：${iterations} 次迭代全部未计入（${failures[0] || 'unknown'}）` }
    }

    // ③ 取统计
    const flushed = this.sandbox.flush()
    const elapsedMs = Date.now() - t0

    // flush 成功返回 { result: <SimulationResult JSON>, hash }；失败返回 {"error":"..."} 字符串。
    // 旧实现把 flush 的 {error} 当结果继续走 → stats 空、0 伤却返回成功。
    let result = null
    if (flushed && typeof flushed === 'object' && !Array.isArray(flushed)) {
      try {
        result = flushed.result ? JSON.parse(flushed.result) : null
      } catch (e) {
        return { error: `flush 解析失败: ${e.message}` }
      }
      if (result?.error) return { error: `flush: ${result.error}` }
    } else if (typeof flushed === 'string') {
      let j = null
      try { j = JSON.parse(flushed) } catch (e) { return { error: `flush 解析失败: ${e.message}` } }
      if (j?.error) return { error: `flush: ${j.error}` }
      result = j
    } else {
      return { error: 'flush 返回类型异常' }
    }
    if (!result) return { error: 'flush 未返回结果' }

    const stats = result.statistics
    if (!stats || typeof stats !== 'object') {
      return { error: 'flush 结果缺少 statistics（聚合器未产出统计）' }
    }
    // iterations 为 0 说明聚合器一个样本都没收到 → 统计不可用，绝不能当 0 伤成功返回
    if (!stats.iterations) {
      return { error: `聚合统计为空（iterations=${stats.iterations ?? 0}，失败 ${failedIters}/${iterations} 次）` }
    }
    this._runs += doneIters

    return {
      iterations: doneIters,
      failedIterations: failedIters,
      warnings: failedIters
        ? [`${failedIters}/${iterations} 次迭代聚合失败（已跳过）`, ...failures]
        : [],
      elapsedMs,
      result,
      stats,
    }
  }

  /**
   * 取样：返回逐击日志（用于「最强一击」与逐击对账）。
   *
   * 依据 gcsim cmd/wasm/main.go 的 doSample：
   *   sample(cfg, seed) → { config, character_details, target_details, logs[] }
   *   logs 里 event:"damage" 的条目含 damage / ele / abil / crit / frame
   *
   * @param {string} cfg
   * @param {number|string} [seed]
   * @returns {Object} { logs, character_details, ... } 或 { error }
   */
  sample (cfg, seed = 1) {
    if (typeof this.sandbox.sample !== 'function') return { error: 'WASM 不支持 sample()' }
    let ret
    try {
      ret = this.sandbox.sample(String(cfg), String(seed))
    } catch (e) {
      return { error: `sample 调用失败: ${e.message}` }
    }
    if (typeof ret === 'string') {
      try {
        const j = JSON.parse(ret)
        if (j.error) return { error: j.error }
        return j
      } catch (_) { return { error: String(ret).slice(0, 200) } }
    }
    return { error: 'sample 返回类型异常' }
  }

  /**
   * 从逐击日志里取最强一击。
   *
   * 日志结构（实测 cmd/wasm/main.go 的 doSample）：
   *   { char_index, event:'damage', frame, ended, logs: { abil, damage, ele, crit, 'attack-tag', ... } }
   *   —— 伤害值在嵌套的 logs.damage，不在顶层。
   *
   * @param {string} cfg
   * @param {number|string} [seed]
   * @param {string[]} [charNames] 下标 → 角色名（gcsim 日志只给 char_index）
   * @returns {{ char, ability, value, frame, crit }|{ error }}
   */
  maxHitOf (cfg, seed = 1, charNames = null) {
    const s = this.sample(cfg, seed)
    if (s.error) return { error: s.error }
    const logs = Array.isArray(s.logs) ? s.logs : []
    let best = null
    for (const l of logs) {
      if (l.event !== 'damage') continue
      const inner = l.logs || {}
      const v = Number(inner.damage) || 0
      if (v <= 0) continue
      if (!best || v > best.value) {
        const idx = l.char_index
        best = {
          value: v,
          char: charNames?.[idx] ?? (idx != null ? `#${idx}` : null),
          charIndex: idx ?? null,
          ability: inner.abil ?? inner.ability ?? null,
          frame: l.frame ?? null,
          crit: inner.crit ?? null,
          element: inner.ele ?? null,
        }
      }
    }
    return best || { error: '未找到伤害日志' }
  }

  /**
   * 逐击伤害列表（对账 / 逐击明细用）。
   *
   * 日志里每条命中会成对出现 `calc` 与 `damage` 事件（同 frame、同 abil）：
   *   calc   = 这一击的完整乘区明细（atk_per / bonus_dmg / cr / cd / def_mod /
   *            res_mod / react_mult / talent / em_bonus …），即「这一击吃到了什么」
   *   damage = 最终伤害值
   * 另外 logs 里还平铺着每个 buff 的状态：
   *   "bennett-field": ["status: added", "expiry_frame: 260", "atk: 1203.03", "pyro%: 0.15"]
   *   "bennett-c2":    ["status: rejected", "reason: conditions not met"]   ← 未生效
   *
   * @param {string} cfg
   * @param {number|string} [seed]
   * @param {string[]} [charNames] 下标 → 角色名
   * @param {Object} [opts]
   * @param {boolean} [opts.withBuffs] 是否提取每击增益与乘区（默认 true）
   * @returns {{hits:Array}}
   */
  damageLogs (cfg, seed = 1, charNames = null, opts = {}) {
    const withBuffs = opts.withBuffs !== false
    const s = this.sample(cfg, seed)
    if (s.error) return { error: s.error }
    const all = s.logs || []

    // calc 事件按 frame 建索引：同一 frame 可能多段伤害，用 abil 再区分
    const calcByFrame = new Map()
    for (const l of all) {
      if (l.event !== 'calc' || !l.logs) continue
      const abil = String(l.logs.abil || '')
      if (!calcByFrame.has(l.frame)) calcByFrame.set(l.frame, [])
      calcByFrame.get(l.frame).push(l.logs)
    }
    const usedCalc = new Set()

    const out = []
    for (const l of all) {
      if (l.event !== 'damage') continue
      const inner = l.logs || {}
      const v = Number(inner.damage) || 0
      if (v <= 0) continue
      const hit = {
        frame: l.frame,
        char: charNames?.[l.char_index] ?? l.char_index,
        ability: inner.abil ?? '',
        damage: v,
        crit: !!inner.crit,
        element: inner.ele ?? '',
      }
      if (withBuffs) {
        // 优先取同 frame 且 abil 名一致的 calc 日志（多段伤害时不会串）
        const cands = calcByFrame.get(l.frame) || []
        const idx = cands.findIndex((c, i) => !usedCalc.has(`${l.frame}|${i}`) && String(c.abil || '') === String(inner.abil || ''))
        const fallback = cands.findIndex((c, i) => !usedCalc.has(`${l.frame}|${i}`))
        const useIdx = idx >= 0 ? idx : fallback
        if (useIdx >= 0) {
          usedCalc.add(`${l.frame}|${useIdx}`)
          hit.zones = extractZones(cands[useIdx])
        }
        hit.buffs = extractHitBuffs(inner)
      }
      out.push(hit)
    }
    return { hits: out }
  }

  dispose () {
    try { this.inst?.exit?.(0) } catch (_) {}
    this.sandbox = null
    this.inst = null
  }
}

/**
 * 把 gcsim 的位置数组 Summary 转成可读对象。
 *
 * 字段依据 pkg/agg/summary.go；Duration 直接取顶层值（固定 = 设定秒数 × 60），
 * 不再按 iteration 数相除。
 *
 * 注意：Summary 里不含角色名，`byCharacter` 按下标（与配置中 char 声明顺序一致）返回，
 * 需要名字时由调用方映射。
 */
export function parseSummary (raw) {
  if (!Array.isArray(raw)) return { error: '结果格式异常' }

  const totalDamage = Number(raw[IDX.totalDamage]) || 0
  const dps = Number(raw[IDX.dps]) || 0
  const durationFrames = Number(raw[IDX.durationFrames]) || 0
  const durationSec = durationFrames / 60

  const byAbility = {}
  const byElement = {}
  const actionCounts = {}
  const byCharacter = []
  const failures = []
  const energyGained = []

  const chars = Array.isArray(raw[IDX.characters]) ? raw[IDX.characters] : []
  chars.forEach((c) => {
    if (!Array.isArray(c)) return

    byCharacter.push(Number(c[CHAR_IDX.damage]) || 0)

    const src = sumsToObject(c[CHAR_IDX.damageBySource])
    for (const [k, v] of Object.entries(src)) byAbility[k] = (byAbility[k] || 0) + v

    const ele = sumsToObject(c[CHAR_IDX.damageByElement])
    for (const [k, v] of Object.entries(ele)) byElement[k] = (byElement[k] || 0) + v

    const act = sumsToObject(c[CHAR_IDX.actions])
    for (const [k, v] of Object.entries(act)) actionCounts[k] = (actionCounts[k] || 0) + v

    const f = c[CHAR_IDX.failures]
    failures.push(Array.isArray(f)
      ? { energy: Number(f[0]) || 0, stamina: Number(f[1]) || 0, swap: Number(f[2]) || 0, skill: Number(f[3]) || 0, dash: Number(f[4]) || 0, burstCd: Number(f[5]) || 0 }
      : null)

    energyGained.push(sumsToObject(c[CHAR_IDX.energy]))
  })

  return {
    iterations: 1,
    totalDamage,
    durationFrames,
    durationSec,
    dps,
    byAbility,
    byElement,
    actionCounts,
    byCharacter,
    failures,
    energyGained,
    seeds: 1,
  }
}

export default { Gcsim, parseSummary }
