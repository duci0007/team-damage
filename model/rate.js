/**
 * AI 面板养成评价（原 plugins/miao-ai-rate 合并而来）
 *
 * ── 面板数据（全部走 miao 模型层，只读）──
 *  Player.create(uid).getProfile(charId) → av.attr（最终属性）/ av.artis（每件 set 归属）
 *  av.artisSet（生效套装）/ av.getArtisMark(true)（中文词条+有效词条+评分）/ av.getWeaponDetail()
 *
 * ── 伤害模拟（gcsim 单人固定轴，面板变化仅在内存中）──
 *  换武器对比 / 圣遗物词条优化 / 套装成型 / 命座曲线，四个组合用临时 Avatar 实算，
 *  不改用户面板；无可比条件时只做养成评价，不估算技能伤害或组队收益。
 *
 * ── 配置 ──
 *  由 index.js 的 CONFIG.rate 注入（configureRate），锅巴可改；
 *  环境变量 MIAO_RATE_LLM_KEY 仍可临时覆盖 key。
 */

import fs from 'node:fs'
import { DEFAULT_CONFIG } from './defaults.js'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const _dirname = path.dirname(fileURLToPath(import.meta.url))
/** 插件根目录（model/ 的上一层） */
const PLUGIN_ROOT = path.resolve(_dirname, '..')
const MIAO_DIR = path.resolve(PLUGIN_ROOT, '../miao-plugin')
const MIAO_RES = path.join(MIAO_DIR, 'resources')
const KNOWLEDGE_DIR = path.join(PLUGIN_ROOT, 'resources', 'knowledge')

const log = () => globalThis.logger

/* ============================== 运行配置（由 index.js 注入） ============================== */

let RATE_CFG = structuredClone(DEFAULT_CONFIG.rate)
/** 被 index.js 在加载与热重载时调用 */
export function configureRate (cfg = {}) {
  RATE_CFG = { ...RATE_CFG, ...cfg }
  return RATE_CFG
}
export function rateConfig () {
  return RATE_CFG
}

/** Key：环境变量可临时覆盖，否则用配置值 */
function llmKey () {
  return (process.env.MIAO_RATE_LLM_KEY || RATE_CFG.llmKey || '').trim()
}

/* ============================== miao 模型层（动态导入+缓存） ============================== */

let models = null
async function loadModels () {
  if (models) return models
  models = await import(pathToFileURL(path.join(MIAO_DIR, 'models', 'index.js')).href)
  return models
}

/** 取当前绑定 UID 对应的面板 Avatar（不存在返回 null） */
export async function getAvatar (uid, charName) {
  const { Player, Character } = await loadModels()
  const char = Character.get(charName)
  if (!char) return { error: `不认识角色「${charName}」，请用游戏内官方名（如 胡桃）` }
  const av = Player.create(String(uid), 'gs').getProfile(char.id)
  return { char, av }
}

/* ============================== 面板数据组装 ============================== */

const POS_NAME = { 1: '生之花', 2: '死之羽', 3: '时之沙', 4: '空之杯', 5: '理之冠' }

/**
 * 角色定位判定——完全基于 miao 的评分数据（权威）。
 * miao 的 charWeight 已含：角色自定义规则（如班尼特双暴>180 自动转输出权重）、
 * 武器动态适配（如胡桃-护摩）、套装适配（绝缘4 拉高充能）等。
 *
 * 判定依据（对应 miao 的权重语义）：
 *  - 双暴+元素伤 ≥150 → 输出角色（miao 对输出这三项通常各 100）
 *  - 双暴 ≤20（miao 认为双暴对该角色无价值）→ 非输出：
 *      · 治疗/生命/防御 ≥80 → 盾奶（堆生存/治疗量）
 *      · 否则 → 增益辅助（靠白值/充能/精通影响队友）
 *  - 中间态：知识文件标注优先
 */
function detectRole (weight = {}, hint = '') {
  const cpct = weight.cpct || 0
  const cdmg = weight.cdmg || 0
  const dmg = weight.dmg || 0
  const heal = weight.heal || 0
  const hp = weight.hp || 0
  const def = weight.def || 0
  const atk = weight.atk || 0
  const recharge = weight.recharge || 0
  const dmgSide = cpct + cdmg + dmg
  if (dmgSide >= 150) return recharge >= 80 ? '副C/输出' : '主C/输出'
  if (cpct + cdmg <= 20) {
    if (heal >= 80 || hp >= 80 || def >= 80) {
      // 治疗/生存为主；但若同时攻击权重高，说明主要是加攻辅助（如班尼特/妮可）
      if (atk >= 50 && heal < 80) return '辅助/增益'
      return heal >= 80 ? '辅助/盾奶+增益' : '辅助/盾奶'
    }
    if (atk >= 50 || recharge >= 40 || (weight.mastery || 0) >= 50) return '辅助/增益'
    return '辅助/增益'
  }
  if (hint && /输出|辅助|盾奶|副C|主C/.test(hint)) return hint
  return '输出'
}

/**
 * 从角色知识文件读取明确的定位标注。
 * 只认标准格式（## 定位 段落里的首行加粗），不做正文关键词模糊匹配
 * —— 避免"不要带奶妈"这类正文词误触发。
 */
function panelRoleHint (charName) {
  try {
    const text = readKnowledgeFile(path.join(KNOWLEDGE_DIR, 'characters', `${charName}.md`))
    if (!text) return ''
    const m = /定位[^\n]*\n+(?:\*\*|·|\s)*([^\n]{2,24})/.exec(text)
    if (!m) return ''
    const line = m[1].replace(/\*\*/g, '').trim()
    if (/^(纯)?辅助|盾奶|奶妈|护盾型/.test(line)) return /盾|奶/.test(line) ? '辅助/盾奶' : '辅助/增益'
    if (/^(主C|输出|副C|站场)/.test(line)) return '输出'
    return ''
  } catch { return '' }
}

/** 组装面板结构化数据（供 AI 提示词 + 出图共用） */
export async function buildPanelData (uid, charName) {
  const { Player, Character, Artifact } = await loadModels()
  const char = Character.get(charName)
  if (!char) return { error: `不认识角色「${charName}」，请用游戏内官方名（如 胡桃）` }

  const av = Player.create(String(uid), 'gs').getProfile(char.id)
  if (!av) return { error: `UID ${uid} 面板里没有「${charName}」（需在游戏内展柜并 #更新面板）` }
  if (!av.artis || !av.getArtisMark) return { error: `「${charName}」数据不完整，请重新 #更新面板` }

  const titles = Artifact.getArtisKeyTitle('gs')
  const title = k => titles[k] || k
  const a = av.attr || {}
  const f1 = n => Number(n || 0).toFixed(1)

  // 套装归属（按件计数，miao 用 data.json 部位表判定）
  const setCount = {}
  av.artis.forEach(arti => { setCount[arti.set] = (setCount[arti.set] || 0) + 1 })
  const setLine = Object.entries(setCount).map(([n, c]) => `${n}×${c}`).join(' + ')
  const activeSet = av.artisSet?.name ? `生效套装：${av.artisSet.name}` : '未触发套装效果'

  // 逐件（miao 评分与中文词条）
  const mk = av.getArtisMark(true)
  const pieces = Object.keys(mk.artis || {}).sort().map(idx => {
    const p = mk.artis[idx]
    if (!p) return null
    return {
      idx: Number(idx),
      pos: POS_NAME[idx] || idx + '号位',
      name: p.name,
      set: p.set,
      level: p.level,
      mark: p.mark,
      markClass: p.markClass,
      main: p.main?.key ? { label: title(p.main.key), value: p.main.value } : null,
      subs: (p.attrs || []).map(s => ({ label: title(s.key), value: s.value, eff: s.eff })),
      img: `meta-gs/artifact/imgs/${p.set}/${idx}.webp`,
    }
  }).filter(Boolean)

  const w = av.getWeaponDetail ? av.getWeaponDetail() : av.weapon
  const t = av.originalTalent || {}
  const imgs = char.getImgs?.() || {}

  // 代码预判（避免模型算错）
  const isHutao = av.name === '胡桃'
  const facts = []
  const cpct = a.cpct || 0, cdmg = a.cdmg || 0, mastery = a.mastery || 0
  if (cpct > 0 && cdmg > 0) {
    const ratio = cdmg / cpct
    if (ratio > 2.6) facts.push(`双暴比例失衡：暴击${f1(cpct)}% 对 暴伤${f1(cdmg)}%（比值1:${ratio.toFixed(1)}，目标1:2），暴伤溢出，补暴击收益更高`)
    else if (ratio < 1.5) facts.push(`双暴比例失衡：暴伤相对暴击偏低（比值1:${ratio.toFixed(1)}，目标1:2），补暴伤收益更高`)
    else facts.push(`双暴比例健康（1:${ratio.toFixed(1)}，接近目标1:2）`)
  }
  const counts = Object.values(setCount)
  if (!counts.some(c => c >= 4) && counts.length > 1) facts.push(`套装未成型：${setLine}，无4件套效果，应优先凑齐主套装4件`)
  if (isHutao && mastery < 150) facts.push(`精通${f1(mastery)}低于蒸发流合格线（100~200），是主要短板`)
  if (isHutao && (a.recharge || 0) > 120) facts.push(`充能${f1(a.recharge)}%超出需求（胡桃无需充能），属废词条`)
  if (a.hp && isHutao) {
    if (a.hp > 41000) facts.push(`生命${Math.round(a.hp)}超过E转攻击上限触顶点（约4.1万），溢出部分无收益`)
    else if (a.hp >= 30000) facts.push(`生命${Math.round(a.hp)}已达优秀线（≥3万）`)
    else if (a.hp < 28000) facts.push(`生命${Math.round(a.hp)}低于合格线（2.8万）`)
  }

  const attrLine = `生命${Math.round(a.hp || 0)} 攻击${f1(a.atk)} 防御${f1(a.def)} 精通${f1(a.mastery)} | ` +
    `暴击${f1(a.cpct)}% 暴伤${f1(a.cdmg)}% 充能${f1(a.recharge)}% 增伤${f1(a.dmg)}%`

  const text = [
    `【面板】UID:${uid} ${av.name} Lv${av.level} ${av.cons}命`,
    `武器：${w?.name || '未装备'} 精${w?.affix || 1} Lv${w?.level || '?'}`,
    `天赋：A${t.a ?? '?'} / E${t.e ?? '?'} / Q${t.q ?? '?'}`,
    `最终属性：${attrLine}`,
    `圣遗物：${setLine}（${activeSet}） 总评分：${mk.mark || '?'} ${mk.markClass || ''}`,
    '代码预判（已核对，直接采用，不要复算）：',
    ...facts.map(f => '· ' + f),
    '逐件详情：',
    ...pieces.map(p => {
      const subs = p.subs.map(s => `${s.label}+${s.value}${s.eff && s.eff !== '-' ? `(${s.eff})` : ''}`).join(' ')
      return `${p.idx}号位【${p.name}】+${p.level} 评分${p.mark}${p.markClass ? '/' + p.markClass : ''} | 主词条 ${p.main ? p.main.label + p.main.value : '?'} | 副词条 ${subs}`
    }),
    '（括号内为该词条的有效词条数；评分为 miao 规则，仅供参考）',
  ].join('\n')

  const f0 = n => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const setsList = Object.entries(setCount).map(([name, count]) => ({
    name, count,
    active: count >= 2,
    img: `meta-gs/artifact/imgs/${name}/1.webp`,
  }))

  // 角色定位判定（决定评价维度：输出看伤害，辅助看充能/生命）
  const role = detectRole(mk.charWeight || {}, panelRoleHint(av.name))

  return {
    uid, name: av.name, level: av.level, cons: av.cons,
    elem: char.elem, elemName: char.elemName,
    role,
    weaponType: char.weaponType || 'polearm',
    weapon: { name: w?.name || '未装备', affix: w?.affix || 1, level: w?.level || 0, star: w?.star || 5, type: w?.type || 'polearm' },
    talent: { a: t.a, e: t.e, q: t.q },
    attr: { hp: a.hp, atk: a.atk, def: a.def, mastery: a.mastery, cpct: a.cpct, cdmg: a.cdmg, recharge: a.recharge, dmg: a.dmg },
    attrText: { hp: f0(a.hp), atk: f0(a.atk), def: f0(a.def), mastery: f1(a.mastery), cpct: f1(a.cpct), cdmg: f1(a.cdmg), recharge: f1(a.recharge), dmg: f1(a.dmg) },
    weight: mk.charWeight || {},
    sets: setCount, setsList, activeSet, setLine,
    mark: { total: mk.mark, class: mk.markClass, perPiece: mk.artis },
    pieces, facts, text,
    imgs: {
      face: imgs.face || '',
      gacha: imgs.gacha || '',
      splash: imgs.splash || '',
      talentA: imgs.a || '',
      talentE: imgs.e || '',
      talentQ: imgs.q || '',
      weapon: w?.name ? `meta-gs/weapon/${w.type || 'polearm'}/${w.name}/icon.webp` : '',
      weaponGacha: w?.name ? `meta-gs/weapon/${w.type || 'polearm'}/${w.name}/gacha.webp` : '',
    },
  }
}

/* ============================== 知识库（文件驱动） ============================== */

/**
 * 知识库放在 resources/knowledge/ 下，改知识不用改代码：
 *  - base.md           原神基础机制常识（所有角色评价都会带上）
 *  - characters/<名>.md 角色专属知识，按角色名加载
 * 加载策略：基础文件 + 角色文件拼接；角色文件缺失时只用基础文件。
 * 缓存 mtime，文件改动自动生效（插件热重载友好）。
 */
const knowledgeCache = new Map() // filePath → { mtime, text }

function readKnowledgeFile (filePath) {
  try {
    if (!fs.existsSync(filePath)) return ''
    const mtime = fs.statSync(filePath).mtimeMs
    const hit = knowledgeCache.get(filePath)
    if (hit && hit.mtime === mtime) return hit.text
    const text = fs.readFileSync(filePath, 'utf8').trim()
    knowledgeCache.set(filePath, { mtime, text })
    return text
  } catch (err) {
    log()?.warn?.(`[AI面板评价] 读取知识文件失败 ${filePath}: ${err.message}`)
    return ''
  }
}

/** 获取评价用知识：基础常识 + 该角色专属（角色文件不存在则仅基础） */
export function getKnowledge (charName) {
  const base = readKnowledgeFile(path.join(KNOWLEDGE_DIR, 'base.md'))
  const charFile = path.join(KNOWLEDGE_DIR, 'characters', `${charName}.md`)
  const charText = readKnowledgeFile(charFile)
  const parts = []
  if (base) parts.push(base)
  if (charText) parts.push(charText)
  return parts.join('\n\n---\n\n') || '（知识库为空）'
}

/** 列出已收录角色知识的角色名（供帮助/调试） */
export function listKnowledgeChars () {
  try {
    return fs.readdirSync(path.join(KNOWLEDGE_DIR, 'characters'))
      .filter(f => f.endsWith('.md'))
      .map(f => f.replace(/\.md$/, ''))
  } catch { return [] }
}

/* ============================== 通用接口调用 ============================== */

const SYSTEM_PROMPT = [
  '你是原神角色面板养成顾问。基于给出的面板数据与攻略知识做点评。',
  '【机制铁律，违反即为错误输出】',
  '- 圣遗物一件只有一个主词条，副词条不会有与主词条相同的属性（如爆伤冠不可能带爆伤副词条）。',
  '- 套装只有2件套与4件套效果；5个位置中凑4件套+1件散件是正常毕业形态，不存在"5件套"，也不要把散件说成需要补齐成第5件。',
  '- 元素伤害加成（火伤/水伤等）只能作为空之杯主词条，不可能出现在副词条里。',
  '【攻略库优先】',
  '若提供了【攻略库·角色名】段落，那是该角色的权威配装基准：',
  '- 评价必须逐项对照它的「毕业面板参考」指出当前面板哪一项没达标、差多少（用面板里的数字对比参考区间）；',
  '- 「圣遗物」段落给出的是首选套装与主词条方向，若当前套装/主词条与之不符，必须点名为需要调整的内容；',
  '- 「武器优先级」给出该角色公认的武器排序，结合实测伤害数字说明该换成哪一把；',
  '- 「配队」「天赋」段落可用于指出体系或天赋等级的问题；',
  '- 攻略库与通用机制常识冲突时，以攻略库为准（它更新、更针对该角色）。',
  '【冲突处理】',
  '- 攻略库的「武器优先级」与【真实伤害模拟】的数字冲突时（例：攻略说某把是专武首选，实测却低于当前武器），',
  '  说明该手法下的模拟差异，单人对照不能替代配队评估，尤其不能判定反应队的武器排名。',
  '要求：',
  '1. 全中文、口语化，总长不超过350字；',
  '2. 开头一句总评：套装是否成型、整体档位（结合总评分）；',
  '3. 3~4条优化建议，按性价比排序；每条必须引用面板中的具体数值或具体位置（如「3号位沙漏」「暴伤261%」），并给出下一步（刷什么/换什么词条）；',
  '4. 明确写出「需要调节的内容」：属性缺口、套装不符、主词条错位、武器不匹配，各占一条；',
  '5. 结尾按10分制给总分（可带0.5）并一句话总结。',
  '重要：若提供了【真实伤害模拟】数据，涉及武器/伤害的结论必须直接采用那些实测数字（如「换成XX提升N%」），禁止自己估算或改写数值；',
  '模拟仅适用于单人固定手法，未包含队友增益；数字未提供、差异在波动内或未评估时，禁止编造伤害和提升幅度。',
  '不要客套话，不要复述全部数据。',
].join('\n')

/** 调通用接口，返回评价文本 */
async function askLLM (userText) {
  const key = llmKey()
  if (!key) throw new Error('未配置 API Key：锅巴 → AI 面板评价 → 接口 Key，或设置环境变量 MIAO_RATE_LLM_KEY')
  const resp = await fetch(RATE_CFG.llmUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: RATE_CFG.llmModel,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userText },
      ],
      temperature: 0.7,
      max_tokens: 1200,
    }),
    signal: AbortSignal.timeout((RATE_CFG.llmTimeoutSec || 240) * 1000),
  })
  if (!resp.ok) {
    const body = await resp.text().catch(() => '')
    throw new Error(`接口 HTTP ${resp.status} ${body.slice(0, 200)}`)
  }
  const j = await resp.json()
  const text = String(j?.choices?.[0]?.message?.content || '').trim()
  if (!text) throw new Error('接口返回空内容')
  return text
}

/* ============================== 联网搜索武器候选（Tavily） ============================== */

/**
 * 调 Tavily 搜索（多 key 轮换）。
 * @returns {Promise<Array<{title, url, snippet}>>}
 */
async function tavilySearch (query, count = 6, includeAnswer = false) {
  const keys = (RATE_CFG.tavilyKeys || []).filter(Boolean)
  if (!keys.length) return []
  const redis = globalThis.redis
  // 从 redis 取游标轮换 key（避免总是用第一个）
  let cursor = 0
  try { cursor = Number(await redis?.get('Yz:miao-rate:tavily:cursor')) || 0 } catch { /* 忽略 */ }
  for (let i = 0; i < keys.length; i++) {
    const key = keys[(cursor + i) % keys.length]
    try {
      const r = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          query,
          topic: 'general',
          search_depth: RATE_CFG.tavilyDepth || 'advanced',
          max_results: count,
          include_answer: includeAnswer,
          include_raw_content: false,
        }),
        signal: AbortSignal.timeout(30000),
      })
      if (!r.ok) {
        log()?.warn?.(`[AI面板评价] Tavily key#${(cursor + i) % keys.length + 1} HTTP ${r.status}`)
        continue
      }
      const j = await r.json()
      try { await redis?.set('Yz:miao-rate:tavily:cursor', String((cursor + i + 1) % keys.length)) } catch { /* 忽略 */ }
      const list = (j.results || []).map(x => ({ title: x.title || '', url: x.url || '', snippet: x.content || x.snippet || '' })).filter(x => x.url)
      // answer 是 Tavily 综合多篇结果生成的摘要，往往直接点名专武/推荐武器——作为高质量片段并入
      if (includeAnswer && j.answer) list.unshift({ title: '【搜索摘要】', url: 'tavily://answer', snippet: String(j.answer) })
      return list
    } catch (err) {
      log()?.warn?.(`[AI面板评价] Tavily 搜索失败: ${err.message}`)
    }
  }
  return []
}

/**
 * 联网搜该角色最新武器攻略 → 提取武器名（对照 miao 素材库防幻觉）。
 * 流程：Tavily 搜索 → 搜索结果 + miao 全武器名喂模型 → 只保留真实存在的武器名。
 */
async function searchWeaponCandidates (charName, weaponType, hasWeapons) {
  const key = llmKey()
  if (!key) return null
  const redis = globalThis.redis
  const typeName = weaponTypeName(weaponType)
  const cacheKey = `Yz:miao-rate:wcand:${charName}:${weaponType}`
  // 0) 缓存（7天）：同一角色同一武器类型的搜索结果稳定，避免重复消耗额度/结果波动
  try {
    const cached = await redis?.get(cacheKey)
    if (cached) {
      const arr = JSON.parse(cached)
      if (Array.isArray(arr) && arr.length) return { weapons: arr, note: '缓存结果' }
    }
  } catch { /* 忽略 */ }
  // 1) 搜索（三条查询：攻略、排行、专武定向；专武那条要 answer 摘要，它常直接点名专武）
  const queries = [
    { q: `原神 ${charName} 武器推荐 攻略 ${typeName}`, answer: false },
    { q: `原神 ${charName} 专武 毕业武器 排行`, answer: true },
    { q: `原神 ${charName}专武 名称 武器详情`, answer: true },
  ]
  let results = []
  for (const { q, answer } of queries) {
    const r = await tavilySearch(q, 6, answer)
    results = results.concat(r)
    if (results.length >= 12) break
  }
  if (!results.length) {
    log()?.warn?.('[AI面板评价] 联网搜索无结果，回退内置推荐表')
    return null
  }
  // 2) 先从原始搜索结果文本里直接匹配真实武器名（不依赖模型，专武常在内）
  const rawText = results.map(x => `${x.title}\n${x.snippet}`).join('\n')
  const directHits = []
  for (const name of [...hasWeapons].sort((a, b) => b.length - a.length)) {
    if (name.length >= 2 && rawText.includes(name) && !directHits.includes(name)) directHits.push(name)
  }
  // 专武识别：优先找「角色名+专武+武器名」这种明确表述（如"奥黛塔专武白湖冬羽"）
  let signatureWeapon = ''
  const sigRe = new RegExp(`${charName}[^。；\\n]{0,6}专武[^。；\\n]{0,4}([^。；\\n，,]{2,8})`)
  const sigM = sigRe.exec(rawText) || new RegExp(`专武[「『]?([^」』。；\\n，,]{2,8})[」』]?`).exec(rawText)
  if (sigM) {
    const cand = sigM[1].replace(/[「』」『"'\s]/g, '')
    const hit = hasWeapons.find(w => cand.includes(w) || w.includes(cand))
    if (hit) signatureWeapon = hit
  }
  if (signatureWeapon) {
    const idx = directHits.indexOf(signatureWeapon)
    if (idx > 0) directHits.unshift(directHits.splice(idx, 1)[0])
    else if (idx < 0) directHits.unshift(signatureWeapon)
  }
  // 3) 模型再从搜索结果里挑选并排序（模型失败则只用直接匹配结果）
  const searchText = results.slice(0, 8).map((x, i) => `[${i + 1}] ${x.title}\n${x.snippet.slice(0, 300)}`).join('\n\n')
  const candidateList = hasWeapons.join('、')
  const prompt = [
    `下面是关于【原神】角色「${charName}」的联网搜索结果：`,
    searchText,
    '',
    `请从搜索结果中找出该角色适配的${typeName}武器，按推荐优先级排序。`,
    `只能从下面这个武器名单里选（这是游戏内真实武器，其他名字一律不要）：`,
    candidateList,
    '',
    `注意：专武（该角色专属五星武器）应排在最前；搜索结果里已经出现过的武器名必须收录。`,
    '输出要求：只输出武器名，每行一个，最多 6 个，不要解释、不要编号、不要其他文字。',
  ].join('\n')
  let text = ''
  for (let attempt = 1; attempt <= 3 && !text; attempt++) {
    try {
      const resp = await fetch(RATE_CFG.llmUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: RATE_CFG.llmModel,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.2,
          max_tokens: 300,
        }),
        signal: AbortSignal.timeout((RATE_CFG.llmTimeoutSec || 240) * 1000),
      })
      if (!resp.ok) {
        log()?.warn?.(`[AI面板评价] 提取武器名 HTTP ${resp.status}（第${attempt}次）`)
        continue
      }
      const j = await resp.json()
      text = String(j?.choices?.[0]?.message?.content || '')
    } catch (err) {
      log()?.warn?.(`[AI面板评价] 引擎提取第${attempt}次失败: ${err.message}`)
    }
  }
  // 合并：模型结果 + 直接匹配结果（直接匹配的专武/漏项补进来）
  const weapons = []
  const lines = text.split('\n').map(s => s.replace(/^[\s*\-\d.、)]+/, '').replace(/[（(【\[].*$/, '').trim()).filter(Boolean)
  for (const line of lines) {
    const hit = hasWeapons.find(w => line === w || line.includes(w))
    if (hit && !weapons.includes(hit)) weapons.push(hit)
    if (weapons.length >= 6) break
  }
  for (const w of directHits) {
    if (weapons.length >= 6) break
    if (!weapons.includes(w)) weapons.push(w)
  }
  if (!weapons.length) return null
  // 缓存结果（7天），后续调用不再消耗搜索额度
  try { await redis?.set(cacheKey, JSON.stringify(weapons), { EX: 7 * 86400 }) } catch { /* 忽略 */ }
  return { weapons, note: `Tavily搜索(${results.length}条${directHits.length ? `，直匹${directHits.length}把` : ''})` }
}

const WEAPON_TYPE_NAME = { polearm: '长柄武器', sword: '单手剑', claymore: '双手剑', bow: '弓', catalyst: '法器' }
const weaponTypeName = t => WEAPON_TYPE_NAME[t] || '武器'

/* ============================== 命座伤害模拟 ============================== */

/** 复用当前命座结果，整条曲线使用同一个零命基准。 */
async function simulateConstellations (baseAv, base, calc) {
  const out = []
  for (let cons = 0; cons <= 6; cons++) {
    const isCurrent = cons === Number(baseAv.cons)
    const trial = isCurrent ? base : await calc(await buildTempAvatar(baseAv, { cons }))
    if (!trial) return []
    out.push({ ...trial, cons, isCurrent })
  }
  return out.map(r => ({ ...r, ...compare(r, out[0]) }))
}

/* ============================== 建议配图（武器/套装图标识别） ============================== */

/** 推荐武器（出图用；装备中的那件会高亮） */
const RECOMMEND = {
  胡桃: ['护摩之杖', '赤沙之杖', '峡湾长歌', '匣里灭辰', '决斗之枪'],
}

/** 枚举本角色武器类型下的所有武器名（读 miao 素材目录） */
function listWeapons (weaponType) {
  const dir = path.join(MIAO_RES, 'meta-gs/weapon', weaponType || 'polearm')
  try {
    return fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, 'icon.webp')))
  } catch { return [] }
}

/** 枚举所有圣遗物套装名（读 miao 素材目录） */
function listSets () {
  const dir = path.join(MIAO_RES, 'meta-gs/artifact/imgs')
  try {
    return fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, '1.webp')))
  } catch { return [] }
}

/** 圣遗物部位名 → {set, idx}（来自 miao data.json 的套装部位表，用于精确配图） */
let partMap = null
function loadPartMap () {
  if (partMap) return partMap
  partMap = {}
  try {
    const data = JSON.parse(fs.readFileSync(path.join(MIAO_RES, 'meta-gs/artifact/data.json'), 'utf8'))
    for (const set of Object.values(data)) {
      if (!set?.name || !set.idxs) continue
      for (const [idx, part] of Object.entries(set.idxs)) {
        if (part?.name) partMap[part.name] = { set: set.name, idx }
      }
    }
  } catch { /* 忽略 */ }
  return partMap
}

/** 武器/套装简称表（miao 素材自带），用于卡片标签 */
async function loadAliasMaps () {
  const maps = { weapon: {}, set: {}, setAbbr: {} }
  try {
    const w = await import(pathToFileURL(path.join(MIAO_RES, 'meta-gs/weapon/alias.js')).href)
    for (const [full, abbr] of Object.entries(w.abbr || {})) {
      for (const a of String(abbr).split(',')) if (a) maps.weapon[a] = full
    }
  } catch { /* 忽略 */ }
  try {
    const s = await import(pathToFileURL(path.join(MIAO_RES, 'meta-gs/artifact/alias.js')).href)
    for (const [full, alias] of Object.entries(s.setAlias || {})) {
      for (const a of String(alias).split(',')) if (a) maps.set[a] = full
    }
    maps.setAbbr = { ...(s.setAbbr || {}) }
  } catch { /* 忽略 */ }
  return maps
}

/** 扫描文本命中的武器 / 圣遗物（套装或具体部位），返回 [{kind, img, label}] */
function scanIcons (text, panel, weaponNames, setNames, aliasMaps) {
  const hits = []
  const seen = new Set()
  const push = (key, full, img, label) => {
    if (seen.has(key) || hits.length >= 4) return
    seen.add(key)
    hits.push({ kind: key.split(':')[0], label, full, img })
  }
  // 具体部位名优先（可带出对应套装与部位图），如「魔女的炎之花」
  const parts = loadPartMap()
  for (const name of Object.keys(parts).sort((a, b) => b.length - a.length)) {
    if (name.length >= 3 && text.includes(name)) {
      const p = parts[name]
      push(`part:${name}`, p.set, `meta-gs/artifact/imgs/${p.set}/${p.idx}.webp`, name)
    }
  }
  // 武器名（含简称表）
  const wDir = panel.weaponType || 'polearm'
  for (const name of [...weaponNames].sort((a, b) => b.length - a.length)) {
    if (name.length >= 2 && text.includes(name)) {
      push(`weapon:${name}`, name, `meta-gs/weapon/${wDir}/${name}/icon.webp`, name)
    }
  }
  for (const [alias, full] of Object.entries(aliasMaps.weapon)) {
    if (alias.length >= 2 && text.includes(alias)) {
      push(`weapon:${full}`, full, `meta-gs/weapon/${wDir}/${full}/icon.webp`, full)
    }
  }
  // 套装名（含简称）；已命中具体部位的套装不再重复出现；
  // 别名若是已命中武器名的子串则跳过（如文本"磐岩结绿"会误触套装别名"磐岩"）
  const matchedSets = new Set(hits.filter(h => h.kind === 'part').map(h => h.full))
  const weaponHits = hits.filter(h => h.kind === 'weapon').map(h => h.full)
  const aliasShadowed = a => weaponHits.some(w => w.includes(a))
  const pushSet = (full, label) => {
    if (matchedSets.has(full)) return
    if (label && aliasShadowed(label)) return
    push(`set:${full}`, full, `meta-gs/artifact/imgs/${full}/1.webp`, label || aliasMaps.setAbbr[full] || full)
  }
  for (const name of [...setNames].sort((a, b) => b.length - a.length)) {
    if (name.length >= 2 && text.includes(name)) pushSet(name)
  }
  for (const [alias, full] of Object.entries(aliasMaps.set)) {
    if (alias.length >= 2 && text.includes(alias)) pushSet(full, alias)
  }
  return hits
}

/** 给每条建议配图标 */
async function decorateTips (panel, tips) {
  const weaponNames = listWeapons(panel.weaponType)
  const setNames = listSets()
  const aliasMaps = await loadAliasMaps()
  return tips.map(text => ({ text, icons: scanIcons(text, panel, weaponNames, setNames, aliasMaps) }))
}

/** 推荐武器列表（含图标，当前装备高亮） */
async function buildRecommend (panel) {
  const list = RECOMMEND[panel.name] || []
  if (!list.length) return []
  const { Weapon } = await loadModels()
  const ret = []
  for (const name of list) {
    const w = Weapon.get(name, 'gs')
    if (!w?.type) continue
    ret.push({ name, star: w.star || 5, img: `meta-gs/weapon/${w.type}/${name}/icon.webp`, equipped: name === panel.weapon.name })
  }
  return ret
}

/* ============================== gcsim 单人固定手法对照 ============================== */

/**
 * 构造一个可自由修改的临时 Avatar（复刻 miao ProfileChange 的做法，全程内存操作、不写任何文件）。
 */
async function buildTempAvatar (baseAv, { weapon, artis, affix, cons } = {}) {
  const { Avatar, Weapon } = await loadModels()
  const tp = new Avatar({
    uid: baseAv.uid, id: baseAv.id, level: baseAv.level,
    cons: cons === undefined ? baseAv.cons : cons,
    fetter: baseAv.fetter,
    elem: baseAv.elem, promote: baseAv.promote, dataSource: 'change', _source: 'change',
  }, 'gs')
  const wn = weapon || baseAv.weapon?.name
  const w = Weapon.get(wn, 'gs')
  if (!w) throw new Error('角色评价：武器资料缺失 ' + wn)
  tp.setWeapon({ name: w.name, level: weapon ? 90 : baseAv.weapon.level, promote: weapon ? 6 : baseAv.weapon.promote, affix: affix || baseAv.weapon.affix || 1 })
  tp.setTalent(baseAv.originalTalent, 'original')
  tp.setArtis(artis || (baseAv.artis.toJSON ? baseAv.artis.toJSON() : baseAv.getData('artis')))
  tp.calcAttr()
  return tp
}

// 面板评价只比较同一单人手法。不使用队伍搜索结论，也不把治疗/增益估成伤害。
const RATE_ITERATIONS = 20
async function ratingAxis (panel) {
  const enemyLv = RATE_CFG.enemyLv ?? DEFAULT_CONFIG.defaultEnemyLv
  const { buildAutoRotation, CHAR_ROTATIONS } = await import('./rotations.js')
  const plan = CHAR_ROTATIONS[panel.name]
  if (/辅助|盾奶/.test(panel.role) || ['support', 'sustain'].includes(plan?.role)) {
    return { reason: '单人伤害不能衡量队伍增益、治疗或护盾，请结合面板属性和实际配队判断。' }
  }
  if (!plan) return { reason: '该角色暂无可对比的固定手法。' }
  if (plan.starReaction) return { reason: '星烁或月曜反应依赖队友，请用 #队伍伤害 比较实际队伍。' }
  const { ensureMiao, runGcsimAxis, segsToGcsimScript } = await import('./axis-gcsim.js')
  const { EquipmentError, resolveEquipment, toGcsimChar } = await import('./config.js')
  if (!toGcsimChar(panel.name)) return { reason: '该角色暂无有效 gcsim 映射。' }
  const { Character } = await loadModels()
  const char = Character.get(panel.name, 'gs')
  await ensureMiao()
  const frames = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'data/gcsim-frames.json'), 'utf8'))
  const auto = buildAutoRotation([panel.name], frames)
  const warnings = []
  const body = segsToGcsimScript(auto.segs, { warnings })
  if (!body || warnings.length) return { reason: '当前手法存在未映射的动作。' }
  const duration = Math.ceil(auto.totalSec)
  const rotation = { rawScript: body, durationSec: duration }
  const skipped = new Set()
  const calc = async (av, required = false) => {
    const sets = av.artis?.sets || {}
    const member = { uid: panel.uid, name: panel.name, char, av, sets, cons: av.cons, level: av.level, weapon: av.weapon }
    // 当前装备异常需要上报。仅对自动生成的换装候选允许排除，并在对照中注明原因。
    try { resolveEquipment(member) } catch (err) {
      if (required || !(err instanceof EquipmentError)) throw err
      skipped.add(err.message)
      return null
    }
    const r = await runGcsimAxis({ calcable: [member], rotation, duration, enemyLv, iterations: RATE_ITERATIONS })
    if (!r.ok) throw new Error('gcsim 角色评价：' + (r.reason || '未返回有效结果'))
    if (r.failedIterations || r.iterations !== RATE_ITERATIONS || !Number.isFinite(r.durationSec) || Math.abs(r.durationSec - duration) > 0.2) {
      throw new Error('gcsim 角色评价：迭代或时长不完整')
    }
    if (!Number.isFinite(r.total)) throw new Error('gcsim 角色评价：未返回有效总伤')
    if (r.total <= 0) { skipped.add('无有效输出'); return null }
    return { avg: Math.round(r.total), stderr: r.distribution?.sd / Math.sqrt(r.iterations) }
  }
  return { calc, skipped, duration }
}

// 两次均值之差未超过约 2 个标准误时，不把暴击波动当作确定提升。
function compare (row, base) {
  const error = Math.hypot(row.stderr, base.stderr)
  const uncertain = row !== base && (!Number.isFinite(error) || Math.abs(row.avg - base.avg) <= 2 * error)
  return { diff: +((row.avg / base.avg - 1) * 100).toFixed(1), uncertain }
}

/** 同一轴对照当前武器与候选武器，五星精 1、四星精 1/精 5。 */
async function simulateWeapons (baseAv, weaponNames, panel, base, calc) {
  const { Weapon } = await loadModels()
  const rows = [{ ...base, name: panel.weapon.name, star: panel.weapon.star, affix: panel.weapon.affix,
    equipped: true, diff: 0, uncertain: false }]
  for (const name of weaponNames) {
    const w = Weapon.get(name, 'gs')
    if (!w || w.name === panel.weapon.name || rows.some(row => row.name === w.name)) continue
    const star = Number(w.star) || 5
    for (const affix of star === 4 ? [1, 5] : [1]) {
      const r = await calc(await buildTempAvatar(baseAv, { weapon: w.name, affix }))
      if (r) rows.push({ name: w.name, star, affix, avg: r.avg, ...compare(r, base) })
    }
  }
  return rows.sort((a, b) => b.avg - a.avg)
}

/* ---------- 圣遗物词条优化模拟（内存改词条直接重算，不写文件） ---------- */

/** 副词条档位表：key → [{id, value}] 升序（从 meta-gs/artifact/extra.js 抽取） */
let subAttrs = null
function loadSubAttrs () {
  if (subAttrs) return subAttrs
  subAttrs = {}
  try {
    const src = fs.readFileSync(path.join(MIAO_RES, 'meta-gs/artifact/extra.js'), 'utf8')
    src.replace(/(\d{6}):\s*\{\s*key:\s*"([a-zA-Z]+)",\s*value:\s*([\d.]+)/g, (m, id, k, v) => {
      subAttrs[k] = subAttrs[k] || []
      subAttrs[k].push({ id: Number(id), value: +v })
      return m
    })
    for (const k of Object.keys(subAttrs)) subAttrs[k].sort((a, b) => a.value - b.value)
  } catch (err) {
    log()?.error?.(`[AI面板评价] 读取词条表失败: ${err.message}`)
  }
  return subAttrs
}

/** 主词条表：部位 → {key: id}（mainIdMap 反查） */
let mainIDs = null
function loadMainIDs () {
  if (mainIDs) return mainIDs
  mainIDs = {}
  try {
    const src = fs.readFileSync(path.join(MIAO_RES, 'meta-gs/artifact/extra.js'), 'utf8')
    const id2key = {}
    src.replace(/(\d{5}):\s*"([a-zA-Z]+)"/g, (m, id, k) => { id2key[id] = k; return m })
    // 已知部位主词条：3=沙 4=杯 5=冠（1花2羽固定）
    mainIDs = id2key
  } catch { /* 忽略 */ }
  return mainIDs
}

/** 词条 key → 中文名 */
const SUB_NAME = {
  hpPlus: '小生命', atkPlus: '小攻击', defPlus: '小防御',
  hp: '大生命', atk: '大攻击', def: '大防御',
  cpct: '暴击率', cdmg: '暴击伤害', mastery: '精通', recharge: '充能', dmg: '元素伤',
}
/** 统计某件圣遗物上各词条占用的条数（每个 attrIds 项 = 1 条） */
function countSubs (attrIds) {
  const attrs = loadSubAttrs()
  const cnt = {}
  const idx2key = {}
  for (const id of attrIds || []) {
    for (const [k, list] of Object.entries(attrs)) {
      if (list.some(x => x.id === id)) { cnt[k] = (cnt[k] || 0) + 1; idx2key[id] = k; break }
    }
  }
  return { cnt, idx2key }
}

/** 取某词条最高档 ID（满档替换用） */
const topSubId = key => (loadSubAttrs()[key] || []).slice(-1)[0]?.id

/**
 * 圣遗物优化试算：基于角色权重表，找出「无效词条最多的件」，
 * 模拟把无效词条替换成核心词条（满档）后的伤害变化。
 * @returns {Array<{piece, pos, from, to, avg, diff, note}>}
 */
async function simulateArtisUpgrade (baseAv, panel, base, calc) {
  const artisJson = baseAv.artis.toJSON ? baseAv.artis.toJSON() : baseAv.getData('artis')
  const weight = panel.weight || {}
  const out = []
  const coreKeys = Object.entries(weight).filter(([, w]) => w >= 75).map(([k]) => k)
  if (!coreKeys.length) return out
  // 找权重高的核心词条（双暴/精通优先）；不含 dmg/元素伤——它只能做主词条，不可能刷成副词条
  const preferOrder = ['cpct', 'cdmg', 'mastery', 'hp', 'atk', 'def'].filter(k => coreKeys.includes(k))

  for (let idx = 1; idx <= 5; idx++) {
    const piece = artisJson[idx]
    if (!piece) continue
    const { cnt, idx2key } = countSubs(piece.attrIds)
    // 该件上权重=0 的词条位置（无效词条）
    const badIds = (piece.attrIds || []).filter(id => {
      const k = idx2key[id]
      return k && !weight[k] // 权重表没有或为 0
    })
    if (!badIds.length) continue
    // 副词条不可能与主词条同属性（如爆伤冠不会再有爆伤副词条），先排除主词条
    const mainKey = loadMainIDs()[piece.mainId] || ''
    const targetKeys = preferOrder.filter(k => k !== mainKey)
    const target = targetKeys.find(k => (cnt[k] || 0) < 2) || targetKeys[0]
    const tid = topSubId(target)
    if (!tid) continue
    // 模拟：无效词条 → 目标词条满档
    const next = structuredClone(artisJson)
    next[idx].attrIds = next[idx].attrIds.map(id => badIds.includes(id) ? tid : id)
    const r = await calc(await buildTempAvatar(baseAv, { artis: next }))
    if (!r) continue
    const { diff, uncertain } = compare(r, base)
    if (uncertain || diff <= 0.3) continue
    const setInfo = loadPartMap()[piece.name] || {}
    out.push({
      piece: idx + '号位', pos: POS_NAME[idx], name: piece.name, mainKey, targetKey: target,
      from: [...new Set(badIds.map(id => idx2key[id]))].map(k => SUB_NAME[k] + '×' + badIds.filter(i => idx2key[i] === k).length).join('、'),
      to: SUB_NAME[target] + '满档×' + badIds.length,
      avg: r.avg, diff, img: 'meta-gs/artifact/imgs/' + (setInfo.set || '') + '/' + idx + '.webp',
    })
  }
  return out.sort((a, b) => b.diff - a.diff)
}

/** 套装效果模拟：把非套装的1件换成主套装，凑齐4件套（若当前不足4件） */
async function simulateSetFix (baseAv, panel, base, calc) {
  const { ArtifactSet } = await loadModels()
  const artisJson = baseAv.artis.toJSON ? baseAv.artis.toJSON() : baseAv.getData('artis')
  // toJSON 里没有 set 字段，用部位表反查套装
  const partMap = loadPartMap()
  const bySet = {}
  const setOf = {}
  for (let idx = 1; idx <= 5; idx++) {
    const s = partMap[artisJson[idx]?.name]?.set
    if (!s) continue
    bySet[s] = (bySet[s] || 0) + 1
    setOf[idx] = s
  }

  // 目标套装：优先攻略库给该角色指定的首选套装（这是「该刷什么」的权威答案），
  // 攻略库没有或该套装不在素材库里时才退回「件数最多的那套」
  let targetSet = ''
  try {
    const { getCharGuide } = await import('./guide.js')
    const g = getCharGuide(panel.name)
    const sets = listSets()
    if (g?.适用圣遗物) {
      // 攻略写的是「影中沉凝的幻灭四件套首选」这类中文，取素材库套装名做最长匹配
      targetSet = [...sets].filter(s => s.length >= 3 && g.适用圣遗物.includes(s))
        .sort((a, b) => b.length - a.length)[0] || ''
    }
  } catch { /* 忽略 */ }

  const top = targetSet
    ? [targetSet, bySet[targetSet] || 0]
    : Object.entries(bySet).sort((a, b) => b[1] - a[1])[0]
  if (!top || top[1] !== 3) return null // 只模拟更换一件即可凑齐 4 件套的情形
  // 找出不属于目标套装的件，把它的 set/name 换成目标套装同部位（保留原词条，用主套装的部件名）
  const as = ArtifactSet.get(top[0], 'gs')
  if (!as) return null
  const out = []
  for (let idx = 1; idx <= 5; idx++) {
    if (!setOf[idx] || setOf[idx] === top[0]) continue
    const part = as.getArtiName ? as.getArtiName(idx) : ''
    if (!part) continue
    const next = structuredClone(artisJson)
    next[idx].set = as.name
    next[idx].name = part
    const r = await calc(await buildTempAvatar(baseAv, { artis: next }))
    if (!r) continue
    const { diff, uncertain } = compare(r, base)
    if (uncertain) continue
    out.push({
      piece: idx + '号位', pos: POS_NAME[idx], from: setOf[idx], to: as.name,
      avg: r.avg, diff, img: 'meta-gs/artifact/imgs/' + as.name + '/' + idx + '.webp',
    })
  }
  return out.sort((a, b) => b.diff - a.diff)[0] || null
}

/** 给当前角色跑伤害模拟：武器对比 + 圣遗物词条优化 + 套装成型 */
export async function runSimulation (panel, baseAv) {
  const axis = await ratingAxis(panel)
  if (axis.reason) return { rows: [], unassessed: axis.reason }
  const base = await axis.calc(baseAv, true)
  if (!base) return { rows: [], unassessed: '当前配置缺少有效的单人对照：' + [...axis.skipped].join('、') }
  const allWeapons = listWeapons(panel.weaponType)
  let list = [...(RECOMMEND[panel.name] || [])]
  let source = list.length ? '内置推荐' : ''

  // ① 内置攻略库优先（桌面「原神全解」结构化数据：角色条目点名的武器 + 五档梯度榜）
  if (list.length < 3) {
    try {
      const { recommendWeaponsByGuide } = await import('./guide.js')
      const g = recommendWeaponsByGuide({ name: panel.name, weaponType: panel.weaponType }, panel)
      if (g.weapons.length >= 2) {
        list = g.weapons
        source = `${g.source}·${g.note}`
      }
    } catch (err) {
      log()?.debug?.(`[AI面板评价] 攻略库武器推荐失败: ${err.message}`)
    }
  }

  // ② 攻略库也没覆盖到的角色：联网搜最新攻略
  if (list.length < 3) {
    const found = await searchWeaponCandidates(panel.name, panel.weaponType, allWeapons)
    if (found?.weapons?.length) {
      list = found.weapons
      source = found.note
    } else if (!list.length) {
      // 联网也失败：退化为该武器类型的前若干把（仅作粗略参考）
      list = allWeapons.slice(0, 5)
      source = '本类型默认（未经攻略筛选）'
    }
  }
  // 与其他调用共用 gcsim；串行试算避免同时抢占 WASM 实例。
  const rows = await simulateWeapons(baseAv, list.slice(0, 8), panel, base, axis.calc)
  const artis = await simulateArtisUpgrade(baseAv, panel, base, axis.calc)
  const setFix = await simulateSetFix(baseAv, panel, base, axis.calc)
  const consRows = await simulateConstellations(baseAv, base, axis.calc)
  const withBar = arr => {
    const max = Math.max(...arr.map(x => x.avg), 1)
    return arr.map(x => ({ ...x, barPct: Math.max(1, Math.round(x.avg / max * 100)) }))
  }
  return {
    mainTitle: '单人固定手法 ' + axis.duration + ' 秒 × ' + RATE_ITERATIONS + ' 次，取平均总伤，不含队友增益',
    affix: panel.weapon.affix,
    base, attr: panel.attrText, weaponSource: source,
    rows: withBar(rows.map(r => ({ ...r, starTag: r.star === 4 ? '精' + r.affix : '' }))),
    artis, setFix, consRows: withBar(consRows),
    skipped: [...axis.skipped].join('、'),
  }
}

function simulationText (sim) {
  if (!sim || sim.unassessed) return '【伤害未评估】' + (sim?.unassessed || '当前无完整面板') + ' 只按面板和攻略评价，不得估算伤害、增益数值或收益百分比。'
  const lines = [
    '【真实伤害模拟】gcsim ' + sim.mainTitle + '。不能据此断言实际配队强弱。',
    '当前武器按真实等级和精炼，候选武器按 90 级。只列出与基准差异超出随机波动范围的项。没有列出不代表等效或没有提升。',
    '当前配置总伤：' + sim.base.avg,
  ]
  for (const r of sim.rows) {
    if (!r.equipped && !r.uncertain) lines.push('换 ' + r.name + ' 精' + r.affix + '：' + r.avg + '，相对当前 ' + r.diff + '%')
  }
  for (const a of sim.artis) lines.push(a.piece + a.name + '：' + a.from + ' → ' + a.to + '，总伤 ' + a.avg + '（+' + a.diff + '%）')
  const s = sim.setFix
  if (s) lines.push(s.piece + '换成' + s.to + '，总伤 ' + s.avg + '，相对当前 ' + s.diff + '%')
  for (const r of sim.consRows) if (r.cons && !r.uncertain) lines.push(r.cons + '命相对零命 ' + r.diff + '%')
  if (sim.skipped) lines.push('未评估：' + sim.skipped)
  return lines.join('\n')
}

/* ============================== 评价主流程 ============================== */

/** 完整评价：返回 {panel, review, sim} 或 {error} */
export async function evaluate (uid, charName) {
  const panel = await buildPanelData(uid, charName)
  if (panel.error) return panel
  const knowledge = getKnowledge(panel.name)
  // 内置攻略库（桌面「原神全解」7 份 docx 结构化）：圣遗物/武器/毕业面板/配队，比通用常识更具体
  let guideText = ''
  try {
    const { charGuideText } = await import('./guide.js')
    guideText = charGuideText(panel.name)
  } catch (err) {
    log()?.debug?.(`[AI面板评价] 攻略库读取失败: ${err.message}`)
  }
  // 只有明确不适用的情况标注未评估；实际模拟异常交由命令层统一记录日志。
  const { av } = await getAvatar(uid, panel.name)
  const sim = av?.isProfile ? await runSimulation(panel, av) : { rows: [], unassessed: '当前面板不完整。' }
  // 计算工具数据：补 miao 缺的值 + 交叉校验（差异 >=1% 才提示模型）
  let calc72Text = ''
  let calc72Check = []
  try {
    const c72 = await import('./calc72.js')
    if (c72.hasCalc72()) {
      calc72Check = c72.crossCheck(panel, av)
      const b = c72.baseStats(panel.name, 90, true)
      if (b?.hp) {
        calc72Text = `【权威数值·7.3工具】${panel.name} Lv90 基础：` +
          `生命${Math.round(b.hp)} 攻击${Math.round(b.atk)} 防御${Math.round(b.def)}` +
          (b.cdmg != null ? ` 暴伤${b.cdmg}%` : '') +
          (b.cpct != null ? ` 暴击${b.cpct}%` : '')
      }
      if (calc72Check.length) {
        calc72Text += '\n数据源差异（7.2工具 vs 本地引擎，>=1% 才列）：\n' +
          calc72Check.map(x => `- ${x.item}：本地${x.miao} vs 7.2工具${x.c72}（${x.diffPct >= 0 ? '+' : ''}${x.diffPct.toFixed(2)}%）`).join('\n')
      }
    }
  } catch (err) {
    log()?.debug?.(`[AI面板评价] 计算工具数据读取失败: ${err.message}`)
  }
  const simText = simulationText(sim)
  // 武器榜单（该类型五档梯度 + 白值/副属性/适用说明），只在模拟出了候选武器时给
  let weaponGuide = ''
  try {
    if (sim?.rows?.length) {
      const { weaponGuideText } = await import('./guide.js')
      weaponGuide = weaponGuideText(sim.rows.map(r => r.name), panel.weaponType)
    }
  } catch (err) {
    log()?.debug?.(`[AI面板评价] 武器榜单读取失败: ${err.message}`)
  }
  // 辅助角色：明确告知 AI 不要用输出标准评价
  const roleNote = /辅助|盾奶/.test(panel.role || '')
    ? `\n【定位提示】该角色是「${panel.role}」。评价必须以充能效率、${/盾奶/.test(panel.role) ? '生命/防御上限、治疗或护盾量' : '增益依赖属性、套装效果'}为主轴；伤害模拟数字仅供参考（她的价值不在自身伤害），不要用输出标准打分。\n`
    : ''
  const review = await askLLM(
    (guideText ? `${guideText}\n\n` : '') +
    (weaponGuide ? `${weaponGuide}\n\n` : '') +
    (calc72Text ? `${calc72Text}\n\n` : '') +
    `【通用机制知识】\n${knowledge}\n\n【面板数据】\n${panel.text}\n${roleNote}\n` +
    simText + '\n\n' +
    '请对照攻略库的「毕业面板」逐项指出差距，并明确说明需要调节什么，输出评价。'
  )
  return { panel, review, sim, calc72Check }
}

/** 从评论文本提取 10 分制评分（用于卡片角标） */
function pickScore (text) {
  const m = /(?:总分|评分|得分)[^\d]{0,6}(\d+(?:\.\d)?)\s*\/?\s*10/.exec(text)
    || /(\d+(?:\.\d)?)\s*\/\s*10/.exec(text)
  return m ? Number(m[1]) : null
}

/** 从评论文本拆出「总评 / 建议 / 总结」层次（出图用） */
function parseReview (text) {
  const score = pickScore(text)
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean)
  const summary = []
  const tips = []
  const tail = []
  let mode = 'head'
  for (const line of lines) {
    const isTip = /^\s*(?:\d+[.、)]|[-*·•])\s+/.test(line) || /^\*\*\d+[.、]/.test(line)
    if (isTip) { mode = 'tips'; tips.push(line.replace(/^\s*(?:\d+[.、)]|[-*·•])\s+/, '').replace(/\*\*/g, '')); continue }
    if (/^(总分|评分|总结|一句话|机制)[:：]?/.test(line) || /(\d+(?:\.\d)?)\s*\/\s*10/.test(line)) { mode = 'tail'; tail.push(line.replace(/\*\*/g, '')); continue }
    if (mode === 'head') summary.push(line.replace(/\*\*/g, ''))
    else if (mode === 'tips') tips[tips.length - 1] += ' ' + line.replace(/\*\*/g, '')
    else tail.push(line.replace(/\*\*/g, ''))
  }
  return { score, summary: summary.join(' '), tips, tail: tail.join(' ') }
}

/** 组装出图数据：解析点评文本 + 给建议配图标 + 推荐武器 + 伤害模拟 + 攻略库脚注 */
export async function buildCardData (panel, review, model = RATE_CFG.llmModel, sim = null) {
  const parsed = parseReview(review)
  const [tips, recommend] = await Promise.all([
    decorateTips(panel, parsed.tips),
    buildRecommend(panel),
  ])
  // 模拟rows 补图标（当前装备高亮）
  if (sim?.rows?.length) {
    const wDir = panel.weaponType || 'polearm'
    sim.rows = sim.rows.map(r => ({
      ...r,
      img: `meta-gs/weapon/${wDir}/${r.name}/icon.webp`,
      star: r.star || 5,
    }))
  }
  // 攻略库脚注（版本/收录量），没内置时不显示
  let guide = { version: '', charCount: 0, weaponCount: 0 }
  try {
    const { guideMeta } = await import('./guide.js')
    guide = guideMeta()
  } catch { /* 忽略 */ }
  return {
    panel,
    review,
    parsed: { ...parsed, tips },
    recommend,
    sim,
    guide,
    score: parsed.score,
    model,
    date: new Date().toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-'),
  }
}
