/**
 * 手法生成（搜索 + LLM）
 *
 * 为什么不是「让 AI 直接想手法」：
 *   大模型没有帧数据，凭空写出的 `charge:3` / `attack:4` 大多跑不通，
 *   而且会把数值/机制记混（实测网上攻略把行秋放在班尼特前，实际更低效）。
 *
 * 所以流程是：
 *   ① 搜真实资料（gcsim 配队库 / Discord 转录 / 攻略站）
 *   ② 让 LLM 从检索结果里「抄」出动作序列，并标注出处
 *   ③ 生成 gcsim 脚本 → 用 WASM 实跑校验
 *   ④ 校验失败把错误回灌给 LLM 修一次（最多 N 轮）
 *
 * 最终产出的一定是「能跑通、有实测数字」的脚本，不是一段描述性文字。
 */
import { createSearch, formatResults } from './search.js'
import { createLlm } from './llm.js'

/** 生成脚本用的系统提示：强约束 gcsim 语法 */
const SYSTEM_PROMPT = `你是原神 gcsim 脚本专家。你的唯一任务是产出「能直接在 gcsim 里跑通」的动作序列。

## 硬性规则
1. 只输出 JSON，不要任何解释文字。
2. 动作序列里只能用 gcsim 合法动作：attack / charge / skill / burst / dash / jump / plunge / walk / wait / delay / aim。
3. 动作可带参数：attack:4（连续4段）、charge[hold=6]（长按6帧）、charge[final=1]。
4. 切人前必须先 active <角色英文ID>;。
5. 角色英文ID用小写，如 raiden / xingqiu / xiangling / bennett / mavuika / xilonen / citlali / kazuha。
6. 不要写 char / weapon / set / stats 行（由宿主程序按真实面板生成）。
7. 不要写 options / target / energy 行（由宿主程序统一重写）。
8. 不要写 fn 定义、for/while 循环，除非资料里明确给了完整代码；优先给线性动作序列。

## 判断依据
- 机制优先于攻略文字：元素附着 / ICD / 快照 / 愿力 / 充能球时序。
- 如果检索资料里有 gcsim 代码块，优先照抄其动作顺序。
- 资料里没有可靠手法的队伍，action 给空数组并说明原因，不要编。

## 输出格式
{
  "rotation": [
    { "char": "raiden", "actions": "skill" },
    { "char": "bennett", "actions": "burst, skill" }
  ],
  "durationSec": 20,
  "reasoning": "为什么这样排（机制层面的 2-3 句）",
  "sources": ["用到的资料序号，如 1,3"],
  "confidence": "high | medium | low"
}`

/** 校验结果的修复提示 */
const FIX_PROMPT = `你之前生成的 gcsim 动作序列运行失败了。下面是真实报错。请只修动作序列，保持 JSON 格式不变，不要改变队伍成员。

常见原因：
- 角色 ID 拼错（应用 gcsim 内部小写 ID）
- 动作在角色状态下不可用（如没开 Q 就用 burst 相关动作、能量不足）
- 缺少 active 切人
- 动作参数越界（hold 太大、attack 段数超过该角色普攻段数）`

/** 自动补循环的上限：防止 holdSec 异常大时拼出超长脚本把 WASM 卡死 */
const MAX_PAD_LOOPS = 24
const MAX_PAD_ACTIONS = 240

/**
 * gcsim 动作白名单：LLM 输出是外部不可信文本，绝不能原样拼进脚本。
 * 只接受 动作关键字 + 可选的 `:N` 段数 + 可选的 `[hold=N]/[delay=N]` 参数；
 * `;`、换行、括号、options/target/energy/while 等注入片段一律过滤。
 */
const ACTION_KEYS = new Set(['attack', 'charge', 'charged', 'plunge', 'skill', 'burst', 'dash', 'jump', 'walk', 'wait'])
const ACTION_RE = /^([a-z]+)(?:\s*:\s*(\d{1,2}))?(?:\s*(\[[^\]]{0,24}\]))?$/i
const PARAM_RE = /^\[\s*(hold|delay)\s*=\s*(\d+(?:\.\d+)?)\s*\]$/i
/** 角色名只允许小写字母/数字/下划线；关键字名一律拒绝 */
const CHAR_RE = /^[a-z][a-z0-9_]{0,31}$/
const RESERVED = new Set([
  'options', 'target', 'energy', 'char', 'add', 'active', 'let', 'while', 'for',
  'if', 'else', 'fn', 'return', 'break', 'continue', 'switch', 'case', 'default',
])

/** 清洗单条动作；非法返回 null（规范化 charged→charge、段数夹到 1–30） */
function sanitizeAction (raw) {
  const t = String(raw || '').trim()
  if (!t || t.length > 40) return null
  const m = ACTION_RE.exec(t)
  if (!m) return null
  const key = m[1].toLowerCase()
  if (!ACTION_KEYS.has(key)) return null
  const k = key === 'charged' ? 'charge' : key
  const times = m[2] ? Math.max(1, Math.min(30, parseInt(m[2], 10))) : 1
  let param = ''
  if (m[3]) {
    // 只接受 hold/delay 数值参数，其余括号内容视为注入
    if (!PARAM_RE.test(m[3])) return null
    const pm = PARAM_RE.exec(m[3])
    param = `[${pm[1].toLowerCase()}=${pm[2]}]`
  }
  return `${k}${m[2] && times > 1 ? `:${times}` : ''}${param}`
}

/** 写注释时把非法内容裁成安全短串（去掉换行/分号等） */
function safeNote (s) {
  return String(s || '').replace(/[^\w\u4e00-\u9fa5\-+=:.[\]]/g, '').slice(0, 24)
}

/**
 * 把 LLM 给的 rotation 数组翻成可跑的脚本片段。
 * 所有 char/actions 都经白名单校验，非法项丢弃并以 `#` 注释保留（gcsim 支持 # 注释）。
 *
 * @param {Array<{char:string, actions:string}>} rotation
 * @param {string} firstChar 开场角色（gcsim 英文 ID）
 * @returns {string} gcsim 脚本片段（active + 动作行）
 */
export function rotationToScript (rotation, firstChar) {
  const firstRaw = String(firstChar || rotation?.[0]?.char || '').toLowerCase().trim()
  const first = CHAR_RE.test(firstRaw) && !RESERVED.has(firstRaw) ? firstRaw : 'raiden'
  const lines = [`active ${first};`]
  let cur = first
  const dropped = []
  for (const step of (rotation || [])) {
    if (!step?.char) continue
    const gRaw = String(step.char).toLowerCase().trim()
    if (!CHAR_RE.test(gRaw) || RESERVED.has(gRaw)) {
      dropped.push(`角色名 ${safeNote(step.char)}`)
      continue
    }
    const acts = []
    for (const piece of String(step.actions || '').split(',')) {
      const a = sanitizeAction(piece)
      if (a) acts.push(a)
      else if (piece.trim()) dropped.push(`动作 ${safeNote(piece)}`)
    }
    if (!acts.length) continue
    if (cur !== gRaw) {
      lines.push(`active ${gRaw};`)
      cur = gRaw
    }
    lines.push(`${gRaw} ${acts.join(', ')};`)
  }
  if (dropped.length) {
    lines.unshift(`# rotation-ai: 已过滤 ${dropped.length} 个非法动作/角色`)
    lines.unshift(...dropped.slice(0, 8).map(d => `# drop ${d}`))
  }
  return lines.join('\n')
}

/**
 * 补全站场主 C 的输出循环。
 *
 * 为什么需要：LLM 从攻略里抄出来的动作序列常常只写「Q 接重击」一次，
 * 而实际站场窗口有 8~10 秒，等于白丢一整轮输出。
 *
 * 补齐策略按「轮」而不是「单动作」：
 *   · 识别这段里的循环单元（如 4A重3A = attack:4, charge, attack:3）
 *   · 估算这段已覆盖多少秒，不足窗口就整轮复制循环单元
 *   · 没有明显循环结构时，退化为补同类型动作
 *
 * @param {Array} rotation  LLM 给的动作序列
 * @param {Object} ctx
 * @param {string} ctx.mainChar   站场主 C 的 gcsim ID
 * @param {number} ctx.holdSec    该角色输出窗口秒数
 * @param {number} ctx.unitSec    单个动作的平均耗时（秒）
 * @param {string} [ctx.loopPattern] 该角色的标准循环动作串（来自默认手法库）
 * @param {number} [ctx.extra]    额外补几次
 */
export function padMainDpsLoop (rotation, { mainChar, holdSec, unitSec, loopPattern = '', loopSec = 0, loopCnt = 0, extra = 0 }) {
  if (!Array.isArray(rotation) || !mainChar || !(holdSec > 0) || !(unitSec > 0)) return rotation
  const out = rotation.map(x => ({ ...x }))
  // 合并同一角色的连续段再判断：
  //   模型常把主 C 的输出写成多条独立的 raiden 行（attack:5, jump ×3），
  //   只看最后一条会误判「只写了 5 段」而重复灌水。
  let idx = -1
  for (let i = out.length - 1; i >= 0; i--) {
    if (String(out[i].char).toLowerCase() === String(mainChar).toLowerCase()) { idx = i; break }
  }
  if (idx < 0) return rotation
  const mainId = String(mainChar).toLowerCase()
  let start = idx
  while (start > 0 && String(out[start - 1].char).toLowerCase() === mainId) start--
  const segs = out.slice(start, idx + 1).map(x => String(x.actions || '')).filter(Boolean)
  const acts = segs.join(', ')
  const cnt = countOutputActions(acts)
  if (cnt <= 0) return out          // 这段没有输出动作（纯 buff 段），不动

  // 覆盖秒数一律按「段数 × 单段耗时」算 —— 这是能拿到的最准的估计。
  // 超过窗口 70% 就当模型已经写够，绝不介入：
  //   模型给的 attack:4, charge ×5 = 25 段，早够 7 秒了，再补就是灌水。
  const coveredSec = cnt * unitSec
  if (coveredSec >= holdSec * 0.7) return out

  const loop = String(loopPattern || '').trim()
  const loopN = countOutputActions(loop)
  let merged
  if (loopN >= 2) {
    const oneLoopSec = loopSec > 0 ? loopSec : loopN * unitSec
    const loopsNeeded = Math.min(MAX_PAD_LOOPS, Math.max(1, Math.ceil((holdSec - coveredSec) / oneLoopSec)))
    merged = `${acts}, ${Array(loopsNeeded).fill(loop).join(', ')}`
  } else {
    const add = Math.min(MAX_PAD_ACTIONS, Math.max(1, Math.ceil((holdSec - coveredSec) / unitSec) + extra))
    const unit = /charge/i.test(acts) ? 'charge' : 'attack'
    merged = `${acts}, ${Array(add).fill(unit).join(', ')}`
  }
  // 写回：把同一角色的连续段并成一行，避免留下多条空壳
  out[start] = { ...out[start], actions: merged }
  out.splice(start + 1, idx - start)
  return out
}

/** 统计动作串里的「输出次数」：attack:4 → 4，charge[hold=6] → 1，普攻段数按 :N 展开 */
export function countOutputActions (actions) {
  const s = String(actions || '')
  let n = 0
  // 先按逗号切，再逐段解析（attack:4 的 :4 是段数）
  for (const piece of s.split(',')) {
    const t = piece.trim()
    if (!t) continue
    const m = /^(attack|charge)(?:\s*:\s*(\d+))?/i.exec(t)
    if (!m) continue
    const times = m[2] ? Math.max(1, parseInt(m[2], 10)) : 1
    // 一次 charge 只算 1 次（重击没有 :N 展开语义），attack:N 按 N 算
    n += /^attack/i.test(m[1]) ? times : 1
  }
  return n
}

/**
 * 搜资料 → 生成动作序列。
 *
 * @param {Object} o
 * @param {string[]} o.charNames   中文角色名
 * @param {string[]} o.gcsimIds    对应 gcsim 英文 ID（顺序一致）
 * @param {Object} o.searchCfg     createSearch 配置
 * @param {Object} o.llmCfg        createLlm 配置
 * @param {string} [o.extraHint]   额外提示（如「我只想测 20 秒」）
 * @param {number} [o.maxResults]
 * @param {(msg:string)=>void} [o.log]
 * @returns {Promise<Object>}
 */
export async function generateRotation ({
  charNames, gcsimIds, searchCfg, llmCfg, extraHint = '', maxResults = 6, log = () => {},
}) {
  const search = createSearch(searchCfg)
  const llm = createLlm(llmCfg)
  const teamZh = charNames.join(' / ')
  const teamEn = gcsimIds.join(' / ')

  // ① 检索：三路并行（gcsim 配队 / 机制 / 中文攻略）
  const queries = [
    `gcsim rotation ${gcsimIds.join(' ')} script`,
    `${charNames.join(' ')} 输出手法 轴 元素附着`,
    `site:docs.gcsim.app ${gcsimIds[0]} rotation`,
  ]
  log(`搜索中：${queries.length} 路查询`)
  const settled = await Promise.allSettled(queries.map(q => search.search(q, { maxResults })))
  // 单路搜索失败不拖垮整次生成：失败的那一路转成 { ok: false, error } 参与后续判断
  const searchAll = settled.map((r, i) => r.status === 'fulfilled'
    ? r.value
    : { ok: false, error: `查询 ${i + 1} 失败：${r.reason?.message || r.reason}` })
  const all = []
  const seen = new Set()
  for (const r of searchAll) {
    if (!r.ok) continue
    for (const x of r.results) {
      if (!x.url || seen.has(x.url)) continue
      seen.add(x.url)
      all.push(x)
    }
  }
  if (!all.length) {
    return { ok: false, error: `检索失败：${searchAll.find(r => !r.ok)?.error || '无结果'}` }
  }
  log(`检索到 ${all.length} 条资料，正在提炼`)

  const context = formatResults(all, { perResult: 2600, total: 16000 })
  const userPrompt = [
    `队伍（中文 / gcsim ID）：${teamZh} / ${teamEn}`,
    extraHint ? `额外要求：${extraHint}` : '',
    '',
    '下面是检索到的资料。请从中提取该队伍的实际动作序列，按 gcsim 动作语法输出。',
    '如果资料里有 gcsim 代码块，优先照抄动作顺序；没有可靠资料就返回空 rotation。',
    '',
    context,
  ].filter(Boolean).join('\n')

  // ② 让 LLM 提炼
  const gen = await llm.chatJson(
    [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: userPrompt }],
    { temperature: 0.1, maxTokens: 2000 },
  )
  if (!gen.ok) return { ok: false, error: `LLM 调用失败：${gen.error}`, ms: gen.ms }
  const data = gen.data || {}
  if (!Array.isArray(data.rotation) || !data.rotation.length) {
    return {
      ok: false,
      error: `模型未能从资料中提取出手法（confidence=${data.confidence || '?'}）${data.reasoning ? `\n理由：${data.reasoning}` : ''}`,
      sources: all,
    }
  }

  // ③ 转脚本
  const script = rotationToScript(data.rotation, gcsimIds[0])
  return {
    ok: true,
    script,
    rotation: data.rotation,
    reasoning: data.reasoning || '',
    confidence: data.confidence || 'medium',
    durationSec: Number(data.durationSec) || null,
    sources: all.map((r, i) => ({ no: i + 1, title: r.title, url: r.url })),
    usedSources: data.sources || [],
    llm: { model: llm.model, ms: gen.ms, usage: gen.usage },
    searchedCount: all.length,
  }
}

/**
 * 生成 + 实跑校验 + 失败自动修（最多 repairs 轮）。
 *
 * @param {Object} o
 * @param {Function} o.runner  async (script: string) => { ok, reason?, total?, members? }
 * @param {number} [o.repairs] 修复轮数（默认 2）
 * @returns {Promise<Object>} 含 script / result / attempts
 */
export async function generateAndVerify ({
  charNames, gcsimIds, searchCfg, llmCfg, runner, extraHint = '', repairs = 2, log = () => {},
  mainDps = null, holdSec = 0, unitSec = 0, loopPattern = '', loopSec = 0, loopCnt = 0,
}) {
  const llm = createLlm(llmCfg)
  const gen = await generateRotation({ charNames, gcsimIds, searchCfg, llmCfg, extraHint, log })
  if (!gen.ok) return { ...gen, attempts: 0 }

  // 补全站场主 C 的循环（LLM 常只写「Q 接重击」一次，浪费整个窗口）
  let padded = false
  if (mainDps && holdSec > 0 && unitSec > 0) {
    const before = JSON.stringify(gen.rotation)
    const after = padMainDpsLoop(gen.rotation, { mainChar: mainDps, holdSec, unitSec, loopPattern, loopSec, loopCnt })
    if (JSON.stringify(after) !== before) {
      gen.rotation = after
      gen.script = rotationToScript(after, gcsimIds[0])
      padded = true
      log(`站场窗口 ${holdSec}s 未被填满，已按标准循环补齐主 C 输出`)
    }
  }

  const attempts = []
  let script = gen.script
  let lastReason = ''
  for (let i = 0; i <= repairs; i++) {
    log(`实跑校验第 ${i + 1} 次`)
    let run
    try {
      run = await runner(script)
    } catch (err) {
      // runner 自己抛错（如 WASM 启动失败）不能把整次生成打崩，转成一次「运行失败」继续修
      run = { ok: false, reason: `runner 异常：${err?.message || err}` }
    }
    attempts.push({ round: i + 1, ok: !!run.ok, reason: run.reason || '', total: run.total || 0 })
    if (run.ok) {
      return { ...gen, script, result: run, attempts, repairsUsed: i, padded }
    }
    lastReason = run.reason || '未知错误'
    if (i === repairs) break
    // 回灌错误让模型修
    log(`运行失败，回灌修复：${lastReason.slice(0, 80)}`)
    const fix = await llm.chatJson([
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: [
          FIX_PROMPT,
          '',
          `队伍：${charNames.join(' / ')}（${gcsimIds.join(' / ')}）`,
          '',
          '之前生成的动作序列：',
          '```',
          script,
          '```',
          '',
          '真实报错：',
          lastReason,
          '',
          '原始提炼结果（供参考）：',
          JSON.stringify(gen.rotation),
        ].join('\n'),
      },
    ], { temperature: 0.1, maxTokens: 2000 })
    if (!fix.ok || !Array.isArray(fix.data?.rotation)) break
    script = rotationToScript(fix.data.rotation, gcsimIds[0])
  }
  return {
    ...gen,
    ok: false,
    script,
    error: `脚本运行失败（已尝试 ${attempts.length} 次）：${lastReason}`,
    attempts,
  }
}

export default { generateRotation, generateAndVerify, rotationToScript }
