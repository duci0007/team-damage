import { DEFAULT_CONFIG } from './defaults.js'
import { roleOf } from './rotations.js'
import { probeTeam, runGcsimAxis, buildCharSections } from './axis-gcsim.js'
import { isHydro } from './lunar-search.js'

// 按本地技能资料分组。这里只影响候选优先级，不向模拟器注入任何 buff。
const ice = ['奥黛塔', '安娜丝塔夏', '桑多涅']
const thunder = ['阿罗夏', '达妮卡', '瓦列里', '米提亚']
const wind = ['薇斯纳', '沃雅妮莎']
export const northern = [...ice, ...thunder, ...wind, '阿蕾奇诺', '达达利亚']
const lunarPartner = { 奈芙尔: '菈乌玛', 菲林斯: '伊涅芙', 兹白: '莉奈娅' }
// 预留一个挂水位，另两格可同时换人。这里只分配初筛名额，不指定赢家。
const lunarPairs = {
  奈芙尔: ['菈乌玛', '妮露', '纳西妲', '芙宁娜'],
  兹白: ['莉奈娅', '叶洛亚', '钟离', '阿贝多', '千织', '芙宁娜']
}
const partners = {
  奈芙尔: ['哥伦比娅', '爱诺', ...lunarPairs.奈芙尔, '砂糖', '久岐忍'],
  菲林斯: ['哥伦比娅', '伊涅芙', '爱诺', '砂糖', '枫原万叶', '雅珂达', '钟离', '尼可'],
  兹白: ['哥伦比娅', '爱诺', ...lunarPairs.兹白, '五郎'],
  阿蕾奇诺: ['班尼特', '希诺宁', '枫原万叶', '茜特菈莉', '夜兰', '行秋', '夏沃蕾', '菲谢尔'],
  达达利亚: ['香菱', '班尼特', '枫原万叶', '砂糖', '芙宁娜', '纳西妲', '久岐忍'],
  玛薇卡: ['希诺宁', '班尼特', '茜特菈莉', '伊安珊', '芙宁娜']
}

function reservePairs (ranked, pool, name) {
  const pairs = lunarPairs[name]
  if (!pairs) return []
  const water = pool.filter(({ m }) => isHydro(m)).map(({ m }) => m)
  const anchor = water.find(m => m.name === '哥伦比娅') || water.find(m => m.name === '爱诺') || water[0]
  if (!anchor) return []
  const rows = ranked.filter(({ team }) => team.includes(anchor) && team.slice(1).every(m => m === anchor || pairs.includes(m.name)))
  // 同时保留替换主挂水位的组合，例如爱诺带双岩、妮露带双草。
  for (const sub of water.filter(m => (m.name === '爱诺' || (name === '奈芙尔' && m.name === '妮露')) && m !== anchor)) {
    const backups = ranked.filter(({ team }) => !team.includes(anchor) && team.includes(sub) &&
      team.slice(1).every(m => m === sub || (pairs.includes(m.name) && !isHydro(m))))
    if (backups.length) rows.push(backups.find(r => r.team.some(m => m.name === '叶洛亚') && r.team.some(m => m.name === '莉奈娅')) || backups[0])
  }
  return rows
}

// 千织二段E强制切到编队下一位。推荐时让她能直接交棒给首位兹白；固定队不改用户站位。
function partyOrder (team) {
  if (team[0]?.name !== '兹白' || !team.some(m => m.name === '千织')) return team
  return team.slice().sort((a, b) => Number(a.name === '千织') - Number(b.name === '千织'))
}

export function candidates (roster, name, budget = 24) {
  const core = roster.find(m => m.name === name)
  if (!core) return []
  const partner = lunarPartner[name]
  const requireWater = partner && roster.some(isHydro)
  const star = ice.includes(name) || thunder.includes(name) || wind.includes(name)
  const pool = roster.filter(m => m.name !== name).map(m => {
    let score = (+m.level || 0) / 20 + (+m.cons || 0) * 0.4 + (+m.weapon?.affix || 1) * 0.2
    if (partners[name]?.includes(m.name)) score += 12
    if (star && [...ice, ...thunder, ...wind].includes(m.name)) score += 7
    if (star && ['尼可', '八重神子', '菲谢尔', '申鹤', '珐露珊', '枫原万叶', '爱可菲'].includes(m.name)) score += 5
    if (!star && ['班尼特', '希诺宁', '芙宁娜', '枫原万叶', '钟离'].includes(m.name)) score += 3
    return { m, score, dps: Number(roleOf(m.name) === 'dps') }
  }).sort((a, b) => b.score - a.score)
  // 给每种元素和前后台保留位置，避免全被同一种辅助挤掉。
  const counts = new Map()
  const shortlist = pool.filter(({ m, dps }, i) => {
    const key = m.elem + dps
    counts.set(key, (counts.get(key) || 0) + 1)
    return i < 14 || counts.get(key) <= 3 || (partner && partners[name].includes(m.name))
  })
  const ranked = []
  for (const [i, a] of shortlist.entries()) {
    for (let j = i + 1; j < shortlist.length; j++) {
      const b = shortlist[j]
      for (const c of shortlist.slice(j + 1)) {
        const team = [core, a.m, b.m, c.m]
        if (requireWater && !team.some(isHydro)) continue
        const el = team.map(m => m.elem)
        const main = Number(roleOf(name) === 'dps') + a.dps + b.dps + c.dps
        let score = a.score + b.score + c.score - Math.abs(main - 1) * 6

        if (partner) {
          if (team.some(m => m.name === partner)) score += 9
          if (team.some(m => m.name === '哥伦比娅')) score += 8
          if (name === '奈芙尔' && team.some(m => m.name === '妮露') && team.slice(1).some(m => !isHydro(m) && m.elem !== 'dendro')) score -= 6
        }
        if (star && el.includes('cryo')) {
          if (el.includes('electro')) score += wind.includes(name) ? 2 : 12
          if (el.includes('anemo')) score += wind.includes(name) ? 10 : 1
          if (team.some(m => ice.includes(m.name))) score += 5
          if (wind.includes(name) && team.some(m => m.name === '沃雅妮莎') && el.includes('anemo')) score += 6
        }
        if (el.includes('pyro') && el.includes('hydro')) score += 3
        if (team.some(m => m.name === '夏沃蕾') && el.some(e => !['pyro', 'electro'].includes(e))) score -= 10
        ranked.push({ team, score })
      }
    }
  }
  ranked.sort((a, b) => b.score - a.score)
  const reserve = reservePairs(ranked, shortlist, name)
  const selected = [...new Set([...ranked.slice(0, 1), ...reserve, ...ranked.slice(0, Math.ceil(budget / 2))])].slice(0, budget)
  const used = new Set(selected.flatMap(r => r.team))
  for (const row of ranked) {
    if (selected.length >= budget) break
    if (row.team.some(m => !used.has(m))) {
      selected.push(row)
      row.team.forEach(m => used.add(m))
    }
  }
  return [...new Set([...selected, ...ranked.slice(0, budget)])].slice(0, budget).map(r => partyOrder(r.team))
}

export async function available (player, Character, rejected = new Map()) {
  const candidates = []
  const seenNames = new Set()
  let firstFailure
  for (const id of player.getAvatarIds()) {
    try {
      const char = Character.get(id, 'gs')
      const av = player.getProfile(id)
      if (!char || !av?.hasData || seenNames.has(char.name)) continue
      seenNames.add(char.name)
      candidates.push({
        uid: player.uid, char, av, name: char.name, id: char.id, elem: char.elem,
        cons: +av.cons, level: +av.level, weapon: av.weapon, sets: av.artis?.sets || {},
      })
    } catch (err) { firstFailure ||= err } // 单个残缺面板不阻塞其余角色
  }
  if (!candidates.length) return []
  const roster = []
  try {
    // 一次批量转换共用后端检查与校准缓存，避免每个角色重复读盘/探针。
    const result = await buildCharSections(candidates)
    const blocked = new Set(result.unsupported)
    for (const m of candidates) {
      if (!blocked.has(m.name)) { roster.push(m); continue }
      rejected.set(m.name, result.issuesByName?.[m.name] || '当前引擎不支持或面板无法转换')
    }
  } catch {
    // 极端情况下某个异常面板导致整批失败，退回逐人隔离，保留其余可用角色。
    for (const m of candidates) {
      try {
        const result = await buildCharSections([m])
        if (result.unsupported.length) rejected.set(m.name, result.issues?.[0] || '当前引擎不支持或面板无法转换')
        else roster.push(m)
      } catch (err) { firstFailure ||= err }
    }
  }
  if (!roster.length && firstFailure) throw firstFailure
  return roster
}

export async function recommend (roster, name, {
  budget = 24, regularBudget = 24, probe = probeTeam, simulate = runGcsimAxis,
  duration = 120, iterations = 100, enemyLv = DEFAULT_CONFIG.defaultEnemyLv, enemyResPct = 10, swapDelay = 12,
  startEnergy = null, ignoreBurstEnergy = false, extraEnergy = false,
} = {}) {
  const baseline = reference(roster, name)
  const requireWater = lunarPartner[name] && roster.some(isHydro)
  const trials = []
  const attempted = new Set()
  // 搜索中允许排除坏候选；整轮无结果时将真实错误传回命令层记录日志。
  let firstFailure
  const settings = { duration, enemyLv, enemyResPct, swapDelay, startEnergy, ignoreBurstEnergy, extraEnergy }
  const valid = (r, n) => r?.ok && !r.failedIterations && Number.isFinite(r.dps) && r.dps > 0 &&
    Math.abs(r.durationSec - settings.duration) <= 0.2 && (r.stats?.iterations ?? r.iterations ?? n) === n
  const keyOf = team => team.map(m => m.name).sort().join('/')
  const SCREEN_BATCH = 4
  async function screenMany (teams = []) {
    const queue = []
    for (const team of teams) {
      if (!team || (requireWater && !team.some(isHydro))) continue
      const key = keyOf(team)
      if (attempted.has(key) || attempted.size >= budget) continue
      attempted.add(key)
      queue.push(team)
    }
    for (let i = 0; i < queue.length; i += SCREEN_BATCH) {
      const outcomes = await Promise.all(queue.slice(i, i + SCREEN_BATCH).map(async team => {
        try {
          const dps = await probe(team, settings)
          return Number.isFinite(dps) && dps > 0 ? { row: { team, dps } } : {}
        } catch (err) { return { err } }
      }))
      for (const outcome of outcomes) {
        if (outcome.err) firstFailure ||= outcome.err
        else if (outcome.row) trials.push(outcome.row)
      }
    }
  }
  await screenMany(candidates(roster, name, Math.min(regularBudget, budget)))
  const finals = []
  const replay = new Map()
  const seen = new Set()
  async function confirm (limit) {
    const queue = trials.sort((a, b) => b.dps - a.dps).map(t => t.team)
    if (baseline) queue.unshift(baseline)
    for (const team of queue) {
      if (finals.length >= limit || seen.size >= limit + 4) break
      const key = keyOf(team)
      if (seen.has(key)) continue
      seen.add(key)
      try {
        const r = await simulate({ ...settings, calcable: team, iterations })
        if (valid(r, iterations)) {
          const row = { team: team.map(m => m.name), dps: r.dps, total: r.total, rotation: r.rotationText, iterations, warnings: r.warnings || [] }
          finals.push(row)
          if (r.rotationBody) replay.set(row, { calcable: team, rotation: { rawScript: r.rotationBody } })
        } else if (!firstFailure) {
          firstFailure = new Error(r?.reason || r?.error || 'gcsim 复验未返回有效的伤害、轴长或完整迭代')
        }
      } catch (err) { firstFailure ||= err }
    }
    finals.sort((a, b) => b.dps - a.dps)
  }
  await confirm(3 + Number(!!baseline))
  if (budget > regularBudget) {
    const more = candidates(roster, name, budget)
    // 先保留普通搜索的复验结果，再用高分队换人探索未入围角色。
    if (finals.length) {
      const best = finals[0].team.map(n => roster.find(m => m.name === n))
      const pool = new Set([...more.flat(), ...roster])
      for (const sub of pool) {
        if (attempted.size >= budget * 0.75) break
        if (best.includes(sub)) continue
        const swapped = best.filter(slot => slot.name !== name)
          .map(slot => partyOrder(best.map(m => m === slot ? sub : m)))
        await screenMany(swapped)
      }
    }
    await screenMany(more)
    await confirm(6 + Number(!!baseline))
  }
  // 月反应队伍分数接近时固定各自胜出的轴再跑，不用低迭代的暴击波动决定名次。
  if (iterations < 1000 && lunarPairs[name] && finals.length > 1) {
    const close = finals.filter(row => row.dps >= finals[0].dps * 0.98)
    if (close.length > 1 && close.every(row => replay.has(row))) {
      const results = []
      for (const row of close) {
        try {
          const r = await simulate({ ...settings, ...replay.get(row), iterations: 1000 })
          if (!valid(r, 1000)) break
          results.push({ dps: r.dps, total: r.total, iterations: 1000 })
        } catch { break }
      }
      // 部分失败则整组保留原有口径，不把残缺结果混入排名。
      if (results.length === close.length) {
        close.forEach((row, i) => Object.assign(row, results[i]))
        finals.sort((a, b) => b.dps - a.dps)
      }
    }
  }
  if (!finals.length && (attempted.size || seen.size)) {
    throw firstFailure || new Error('gcsim 没有可用结果：初筛 ' + attempted.size + ' 队，复验 ' + seen.size + ' 队')
  }
  return { tested: trials.length, finals }
}

// 只保存历史阵容，不保存账号或伤害；缺任意一人就跳过。
export function reference (roster, name) {
  const index = new Map(roster.map(m => [m.name, m]))
  return references.find(team => team.includes(name) && team.every(n => index.has(n)))?.map(n => index.get(n))
}
const references = [
  ["安娜丝塔夏","奥黛塔","达妮卡","米提亚"],
  ["桑多涅","奥黛塔","八重神子","尼可"],
  ["米提亚","瓦列里","奥黛塔","八重神子"],
  ["米提亚","达妮卡","阿罗夏","奥黛塔"],
  ["米提亚","沃雅妮莎","达妮卡","奥黛塔"],
  ["薇斯纳","沃雅妮莎","奥黛塔","尼可"],
  ["阿蕾奇诺","班尼特","希诺宁","茜特菈莉"],
  ["达达利亚","班尼特","芙宁娜","香菱"],
  ["菲林斯","哥伦比娅","伊涅芙","尼可"],
  ["兹白","哥伦比娅","莉奈娅","叶洛亚"],
  ["桑多涅","奥黛塔","八重神子","阿罗夏"],
  ["莱欧斯利","奥黛塔","八重神子","尼可"],
  ["桑多涅","奥黛塔","八重神子","爱可菲"],
  ["桑多涅","奥黛塔","八重神子","七七"],
  ["奈芙尔","哥伦比娅","菈乌玛","纳西妲"],
  ["桑多涅","奥黛塔","八重神子","希诺宁"],
  ["法尔伽","杜林","尼可","温迪"],
  ["菲林斯","哥伦比娅","伊涅芙","砂糖"],
  ["雅珂达","菲林斯","哥伦比娅","伊涅芙"],
  ["奈芙尔","哥伦比娅","菈乌玛","白术"],
  ["丝柯克","沃雅妮莎","芙宁娜","爱可菲"],
  ["法尔伽","杜林","尼可","布伦妮"],
  ["奈芙尔","妮露","哥伦比娅","菈乌玛"],
  ["米提亚","达妮卡","安娜丝塔夏","瓦列里"],
  ["杜林","尼可","温迪","珐露珊"],
  ["玛薇卡","希诺宁","茜特菈莉","班尼特"],
  ["哥伦比娅","伊涅芙","砂糖","菲谢尔"],
  ["奥黛塔","梦见月瑞希","七七","珐露珊"],
  ["塔利雅","丝柯克","爱可菲","芙宁娜"],
  ["丝柯克","爱可菲","莫娜","芙宁娜"],
  ["恰斯卡","芙宁娜","班尼特","茜特菈莉"],
  ["菲林斯","爱诺","伊涅芙","砂糖"],
  ["洛恩","爱可菲","芙宁娜","申鹤"],
  ["瓦雷莎","伊安珊","夏沃蕾","香菱"],
  ["玛拉妮","希诺宁","香菱","砂糖"],
  ["娜维娅","千织","芙宁娜","希诺宁"],
  ["提纳里","八重神子","纳西妲","钟离"],
  ["诺艾尔","芙宁娜","五郎","千织"],
  ["希格雯","芙宁娜","那维莱特","枫原万叶"],
  ["多莉","芙宁娜","纳西妲","菲谢尔"],
  ["赛诺","纳西妲","芙宁娜","白术"],
  ["流浪者","杜林","尼可","珐露珊"],
  ["艾尔海森","纳西妲","行秋","久岐忍"],
  ["早柚","芙宁娜","香菱","班尼特"],
  ["基尼奇","艾梅莉埃","迪希雅","班尼特"],
  ["林尼","香菱","班尼特","钟离"],
  ["琴","芙宁娜","那维莱特","钟离"],
  ["卡齐娜","玛拉妮","香菱","砂糖"],
  ["魈","闲云","芙宁娜","珐露珊"],
  ["绮良良","刻晴","菲谢尔","纳西妲"],
  ["夏洛蒂","那维莱特","芙宁娜","枫原万叶"],
  ["琳妮特","林尼","班尼特","迪希雅"],
  ["克洛琳德","菲谢尔","纳西妲","枫原万叶"],
  ["雷电将军","香菱","行秋","班尼特"],
  ["坎蒂丝","阿蕾奇诺","班尼特","希诺宁"],
  ["迪卢克","闲云","芙宁娜","班尼特"],
  ["雷电将军","九条裟罗","枫原万叶","班尼特"],
  ["胡桃","行秋","夜兰","钟离"],
  ["莱依拉","胡桃","夜兰","行秋"],
  ["伊法","欧洛伦","芙宁娜","菲谢尔"],
  ["赛索斯","纳西妲","菲谢尔","钟离"],
  ["甘雨","香菱","班尼特","钟离"],
  ["丽莎","雷电将军","枫原万叶","班尼特"],
  ["神里绫人","夜兰","云堇","班尼特"],
  ["宵宫","夜兰","云堇","钟离"],
  ["嘉明","闲云","班尼特","芙宁娜"],
  ["优菈","米卡","雷电将军","罗莎莉亚"],
  ["芭芭拉","妮露","纳西妲","柯莱"],
  ["菲米尼","米卡","雷电将军","行秋"],
  ["雷泽","行秋","纳西妲","班尼特"],
  ["辛焱","优菈","雷电将军","班尼特"],
  ["达达利亚","香菱","班尼特","枫原万叶"],
  ["蓝砚","胡桃","行秋","班尼特"],
  ["荒泷一斗","五郎","阿贝多","钟离"],
  ["安柏","胡桃","行秋","枫原万叶"],
  ["托马","纳西妲","行秋","珊瑚宫心海"],
  ["迪奥娜","甘雨","莫娜","温迪"],
  ["可莉","香菱","班尼特","枫原万叶"],
  ["重云","凯亚","香菱","班尼特"],
  ["神里绫华","申鹤","枫原万叶","珊瑚宫心海"],
  ["瑶瑶","妮露","纳西妲","行秋"],
  ["鹿野院平藏","香菱","行秋","班尼特"],
  ["凝光","钟离","香菱","班尼特"],
  ["北斗","菲谢尔","行秋","砂糖"],
  ["埃洛伊","申鹤","班尼特","枫原万叶"],
  ["卡维","妮露","纳西妲","珊瑚宫心海"],
  ["烟绯","行秋","夜兰","班尼特"]
]
