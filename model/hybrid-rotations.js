import fs from 'node:fs'
import { toGcsimChar } from './config.js'
import { enumerateOrders, effectiveDpsOf } from './rotations.js'
import { canonicalCharacterName, characterMechanism, characterPreActions, characterSupport, characterCarries } from './character-mechanisms.js'
import { buildMechanismContext, equipmentVariants, applyEquipmentVariant, mechanismSummary } from './mechanism-registry.js'
import { buildReviewedPhases } from './reviewed-phases.js'
import { COMMON_TEAMS, commonRotationPlans } from './common-rotations.js'
import { COMMUNITY_TEAMS, communityRotationPlans } from './community-rotations.js'
import { MORE_COMMUNITY_TEAMS, moreCommunityRotationPlans } from './more-community-rotations.js'
import { phaseVariantsForSeed } from './constellation-rotations.js'
const presetData = JSON.parse(fs.readFileSync(new URL('../data/team-rotation-presets.json', import.meta.url), 'utf8'))
for (const t of COMMON_TEAMS) if (!presetData.some(p => p.names.length === 4 && p.names.every(n => t.names.includes(n)))) {
  presetData.push({ id: t.presetId, label: t.label, names: [...t.names], main: t.main,
    order: t.names.filter(n => n !== t.main).concat(t.main), origin: 'source-informed-candidate',
    sourceRefs: [{ platform: 'kqm', url: t.source }], communityStatus: 'established-team-family-candidate' })
}
for (const t of [...COMMUNITY_TEAMS, ...MORE_COMMUNITY_TEAMS]) if (!presetData.some(p => p.names.length === 4 && p.names.every(n => t.names.includes(n)))) {
  presetData.push({ id: t.presetId, label: t.label, names: [...t.names], main: t.main,
    order: t.names.filter(n => n !== t.main).concat(t.main), origin: 'miyoushe-text-candidate',
    sourceRefs: t.sourceRefs ? t.sourceRefs.map(r => ({ ...r })) : [{ platform: 'miyoushe', url: t.source, postId: t.postId }],
    communityStatus: 'readable-text-rotation-not-universal-optimum' })
}
export const TEAM_PRESETS = Object.freeze(presetData.map(p => Object.freeze(p)))

/** 匹配只看规范角色集合；不按输入顺序、不把别名当成两个人。 */
export function rankTeamPresets (names, presets = TEAM_PRESETS) {
  const ids = names.map(toGcsimChar)
  if (ids.length !== 4 || ids.some(id => !id) || new Set(ids).size !== 4) return []
  return presets.map(p => {
    const common = p.names.filter(n => ids.includes(toGcsimChar(n)))
    return { ...p, matchCount: common.length, matchedNames: common }
  }).filter(p => p.matchCount >= 3).sort((a, b) => b.matchCount - a.matchCount ||
    Number(!!b.memberBlocks) - Number(!!a.memberBlocks) ||
    Number(!!b.rotationPhases?.length) - Number(!!a.rotationPhases?.length) || a.id.localeCompare(b.id))
}

function safeOrder (names, main, preference = [], fixedCore = [], extraEdges = [], lastSupport = null, preApplied = []) {
  const rest = names.filter(n => n !== main)
  const preferred = [...new Set([...preference.filter(n => rest.includes(n)), ...rest.slice().sort()])]
  const edges = extraEdges.filter(([a, b]) => rest.includes(a) && rest.includes(b) && a !== b)
  const core = fixedCore.filter(n => rest.includes(n))
  for (let i = 1; i < core.length; i++) edges.push([core[i - 1], core[i]])
  const prefer = (a, b) => {
    const reached = new Set([b])
    let changed = true
    while (changed) {
      changed = false
      for (const [x, y] of edges) if (reached.has(x) && !reached.has(y)) { reached.add(y); changed = true }
    }
    // 角色/反应偏好不能推翻已保留的核心或装备候选显式约束。
    if (!reached.has(a)) edges.push([a, b])
  }
  for (const n of rest) {
    const p = characterMechanism(n, names)
    if (rest.includes('芙宁娜') && n !== '芙宁娜' && p.healer) prefer('芙宁娜', n)
    if (p.snapshot) for (const m of rest) if (m !== n && m !== lastSupport && characterMechanism(m, names).role === 'support') {
      // 已保留的三人核心优先；快照偏好不能反向添加一条边使已验证核心成环。
      if (core.includes(m) && core.includes(n) && core.indexOf(m) > core.indexOf(n)) continue
      prefer(m, n)
    }
  }
  // 插入扩散辅助前，先由实际队友挂上主C对应元素，再避免其他元素提前覆盖。
  for (const n of rest) {
    const dependency = characterMechanism(n, names).swirlSetup
    const element = characterMechanism(main, names).element
    if (!dependency?.elements.includes(element)) continue
    if (preApplied.includes(element)) continue
    const applier = rest.find(m => m !== n && characterMechanism(m, names).element === element &&
      characterMechanism(m, names).role !== 'dps')
    if (!applier) continue
    prefer(applier, n)
    // 接力装备候选允许先处理其他挂元素角色，再补目标元素；真实扩散与收益交给实跑。
    if (n === lastSupport) continue
    for (const other of rest) {
      if (other === n || other === applier) continue
      const p = characterMechanism(other, names)
      if (dependency.elements.includes(p.element) && p.element !== element) prefer(n, other)
    }
  }
  const out = []
  while (out.length < rest.length) {
    const next = preferred.find(n => !out.includes(n) && edges.every(([a, b]) => b !== n || out.includes(a)))
    if (!next) return null
    out.push(next)
  }
  return out.concat(main)
}

/** 固定核心和角色块先保留；真实装备规则只增加额外候选，不剪裁原始整段脚本。 */
export function buildHybridPlans ({ names = [], members = [], duration = 120, cons = {}, frames, actionToGcsim, wrap, presets = TEAM_PRESETS } = {}) {
  const ids = names.map(toGcsimChar)
  if (names.length !== 4 || ids.some(id => !id) || new Set(ids).size !== 4 || !Number.isFinite(duration) || duration < 10 || duration > 300 ||
      typeof actionToGcsim !== 'function' || typeof wrap !== 'function') return []
  names = names.map(canonicalCharacterName).sort()
  const context = buildMechanismContext(names, members)
  cons = Object.fromEntries(Object.entries(cons).map(([n, c]) => [canonicalCharacterName(n) || n, c]))
  const ranked = rankTeamPresets(names, presets)
  const mains = names.filter(n => characterMechanism(n, names).role === 'dps')
  if (!mains.length) {
    const preferred = effectiveDpsOf(names) || names.find(n => characterMechanism(n, names).driver)
    mains.push(...(preferred ? [preferred, ...names.filter(n => n !== preferred)] : names))
  }
  const out = [], seen = new Set()
  for (const count of [4, 3, 0]) {
    const coreKeys = new Set()
    const seeds = count ? ranked.filter(p => p.matchCount === count).filter(p => {
      // 同一三人核心不重复借用多个缺席的第四人；优先有分成员动作块的固定轴。
      const key = p.matchedNames.slice().sort().join('/') + '|' + p.main
      if (coreKeys.has(key)) return false
      coreKeys.add(key)
      return true
    }).slice(0, 4) : [{ id: null, names: [], order: [], main: null }]
    const tierPlans = [], tierSeen = new Set(), reviewedPlans = []
    for (const seed of seeds) {
      const drivers = names.includes(seed.main) ? [seed.main] : mains
      for (const main of drivers) {
        let canonicalOrders = enumerateOrders(names, { mainDps: main })
        if (!canonicalOrders?.length) canonicalOrders = [names]
        const preferred = seed.order?.length ? seed.order : canonicalOrders[0]
        const fixedCore = count === 3 ? (seed.order || []).filter(n => seed.matchedNames.includes(n)) : []
        if (seed.rotationPhases?.length) {
          // 先保留原分段轴，再追加只在实际命座命中时生成的动作变体。
          for (const phaseSeed of [seed, ...phaseVariantsForSeed(seed, cons)]) {
            const preApplied = phaseSeed.rotationPhases.filter(p => p.stage === 'opener' && names.includes(p.owner)).map(p => characterMechanism(p.owner, names).element)
            const phaseOrder = count === 4 ? seed.order : safeOrder(names, main, preferred, fixedCore, [], null, preApplied)
            const phasePlan = phaseOrder && buildReviewedPhases({ seed: phaseSeed, names, main, order: phaseOrder, actionToGcsim, duration, wrap })
            if (phasePlan && !seen.has(phasePlan.body) && !reviewedPlans.some(p => p.body === phasePlan.body)) reviewedPlans.push({
              ...phasePlan, duration, main, order: phaseOrder, matchCount: count, presetId: seed.id, reviewedTimeline: true,
              equipmentVariant: null, mechanisms: mechanismSummary(context, null),
              constellationVariant: phaseSeed.constellationVariant || null,
              constellationSupport: phaseSeed.constellationSupport || null,
              source: (phaseSeed === seed ? '社区分成员分段轴 ' : '命座分段轴 ') + count + '/4 · ' + seed.id,
              replacement: count === 3 ? { removed: seed.names.filter(n => !names.includes(n)), added: names.filter(n => !seed.names.includes(n)) } : null,
            })
          }
        }
        const coreMove = seed.memberBlocks?.[main]
        const moves = coreMove ? [coreMove] : characterCarries({ name: main, names, duration, cons, frames, actionToGcsim }).slice(0, 2)
        for (const move of moves) {
          for (const variant of [null, ...equipmentVariants(context, main)]) {
          const orders = [safeOrder(names, main, preferred, fixedCore, variant?.edges, variant?.lastSupport),
            ...canonicalOrders.map(o => safeOrder(names, main, o, fixedCore, variant?.edges, variant?.lastSupport))].filter(Boolean)
          for (const style of [0, 1]) for (const order of orders.slice(0, 3)) {
            const allies = order.filter(n => n !== main)
            const rawSupport = allies.map(n => ({ name: n, ...(seed.memberBlocks?.[n] || characterSupport(n, names, actionToGcsim,
              count === 3 && seed.names.includes(n) ? 0 : style)) }))
            const adjusted = applyEquipmentVariant({ context, variant, main, support: rawSupport, move })
            const support = adjusted.support, carry = adjusted.move
            if (support.some(p => !p.lines.length) || !carry.lines.length) continue
            const pre = order.flatMap(n => characterPreActions(n, names, main, actionToGcsim))
            const lines = ['active ' + toGcsimChar(order[0]) + ';', ...pre, ...(carry.pre || []), ...support.flatMap(p => p.lines), ...carry.lines]
            if (main === '米提亚' && !pre.length) lines.splice(1, 0, 'if .mitya.skill.cd == 0 { mitya skill[hold=1]; }')
            const body = wrap(lines.join('\n'), duration, { danicaOffField: main !== '达妮卡' }).scriptBody
            if (!body || seen.has(body) || tierSeen.has(body)) continue
            tierSeen.add(body)
            tierPlans.push({ body, duration, main, order, matchCount: count, presetId: seed.id, moveKey: move.text,
              equipmentVariant: variant?.id || null, mechanisms: mechanismSummary(context, variant),
              source: count ? '混合排轴 ' + count + '/4 · ' + seed.id : '全角色机制排轴',
              replacement: count === 3 ? { removed: seed.names.filter(n => !names.includes(n)), added: names.filter(n => !seed.names.includes(n)) } : null,
              text: (count ? '参考' + seed.names.join('/') + '，匹配' + count + '/4；' : '未使用固定队伍；') + support.map(p => p.text).concat(move.text).join(' → '),
            })
          }
          }
        }
      }
    }
    // 分段轴另限2条，不挤掉原有6条角色基线和6条装备候选预算。
    const reviewedLimit = Object.values(cons).some(v => Number(v) > 0) ? 3 : 2
    for (const p of reviewedPlans.slice(0, reviewedLimit)) { seen.add(p.body); out.push(p) }
    // 先让每个主C/连段得到机会，再增加同一连段的辅助顺序，避免首个模板占满预算。
    const groups = new Map()
    for (const p of tierPlans) {
      const key = p.main + '/' + p.moveKey + '/' + (p.equipmentVariant || 'baseline')
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(p)
    }
    // 基线仍有完整6条预算；装备候选另给6条，不挤掉既有连段。
    for (const gear of [false, true]) {
      const pools = [...groups.values()].map(g => g.filter(p => !!p.equipmentVariant === gear))
      let selected = 0
      while (selected < 6 && pools.some(g => g.length)) {
        for (const g of pools) {
          if (!g.length || selected >= 6) continue
          const { moveKey, ...p } = g.shift()
          if (seen.has(p.body)) continue
          seen.add(p.body); out.push(p); selected++
        }
      }
    }
  }
  // 专项只精确整队匹配，额外候选不挤掉原有分段、角色或装备轴预算。
  for (const p of presets === TEAM_PRESETS ? commonRotationPlans({ names, duration, cons }) : []) if (!seen.has(p.body)) {
    seen.add(p.body); out.push(p)
  }
  if (presets === TEAM_PRESETS) {
    for (const p of [...communityRotationPlans({ names, duration, cons }), ...moreCommunityRotationPlans({ names, duration, cons })]) if (!seen.has(p.body)) {
      seen.add(p.body); out.push(p)
    }
  }
  // 新增整队登记不应仅靠4/4优先级挤掉先前3/4或无预设的可执行基线。
  // 基线仍只引用当前四人；归入已识别的整队候选比较，原参考匹配数另存，不冒充原来源。
  const addedTeam = presets === TEAM_PRESETS && ranked.find(p => p.matchCount === 4 && p.origin === 'miyoushe-text-candidate')
  if (addedTeam) {
    const prior = buildHybridPlans({ names, members, duration, cons, frames, actionToGcsim, wrap,
      presets: TEAM_PRESETS.filter(p => p.origin !== 'miyoushe-text-candidate') })
    const priorTier = Math.max(0, ...prior.map(p => p.matchCount || 0))
    for (const p of prior.filter(p => (p.matchCount || 0) === priorTier)) {
      const preserved = { ...p, preservedBaseline: true, originalMatchCount: p.matchCount || 0, referencePresetId: p.presetId,
        matchCount: 4, presetId: addedTeam.id, source: '整队原机制基线 · 原参考' + (p.matchCount || 0) + '/4' }
      const index = out.findIndex(r => r.body === p.body)
      if (index >= 0) out[index] = preserved
      else { seen.add(p.body); out.push(preserved) }
    }
  }
  return out
}

/** 匹配数量是第一优先级，同档再按实跑DPS选择；高档全失败才降档。 */
export async function searchHybrid ({ plans = [], candidates = [], duration, evaluate, iterations = 100, warnings = [], adaptiveGap = 0.05 }) {
  const bodyKey = body => String(body || '').replace(/\r\n?/g, '\n').split('\n')
    .map(line => line.trim()).filter(Boolean).join('\n')
  const merged = new Map()
  for (const p of [...candidates, ...plans]) {
    if (!p?.body) continue
    if (p.matchCount > 0 && p.matchCount < 3) continue
    const key = bodyKey(p.body)
    const old = merged.get(key)
    if (!old || (p.matchCount || 0) > (old.matchCount || 0)) merged.set(key, p)
  }
  const count = Math.max(100, Math.min(1000, Math.trunc(Number(iterations) || 100)))
  for (const tier of [4, 3, 0]) {
    const pool = [...merged.values()].filter(p => (p.matchCount || 0) === tier)
    if (!pool.length) continue
    const trials = []
    for (let i = 0; i < pool.length; i += 2) {
      const scored = await Promise.all(pool.slice(i, i + 2).map(async p => {
        const r = await evaluate(p.body, duration, 20, false, p.fieldIndex)
        return r && Number.isFinite(r.dps) && r.dps > 0 ? { ...p, ...r } : null
      }))
      trials.push(...scored.filter(Boolean))
    }
    const ranked = trials.slice().sort((a, b) => b.dps - a.dps)
    if (!ranked.length) {
      warnings.push('混合排轴匹配 ' + tier + '/4：有效 0/' + pool.length + '，本档无可用初筛，继续降档')
      continue
    }
    const gap = (a, b) => a > 0 ? Math.max(0, (a - b) / a) : 0
    const confirm = [ranked[0]]
    if (ranked[1] && (pool.length <= 2 || gap(ranked[0].dps, ranked[1].dps) <= adaptiveGap)) confirm.push(ranked[1])
    const tried = new Set()
    let confirmationAttempts = 0
    for (const p of confirm) {
      tried.add(p)
      confirmationAttempts++
      const r = await evaluate(p.body, duration, count, false, p.fieldIndex)
      if (r && Number.isFinite(r.dps) && r.dps > 0) p.confirmed = { ...p, ...r, matchCount: tier }
    }
    if (!confirm.some(p => p.confirmed)) {
      for (const p of ranked) {
        if (tried.has(p)) continue
        tried.add(p)
        confirmationAttempts++
        const r = await evaluate(p.body, duration, count, false, p.fieldIndex)
        if (r && Number.isFinite(r.dps) && r.dps > 0) {
          p.confirmed = { ...p, ...r, matchCount: tier }
          break
        }
      }
    }
    const winner = ranked.filter(p => p.confirmed).map(p => p.confirmed).sort((a, b) => b.dps - a.dps)[0]
    if (winner) {
      winner.searchDecision = {
        tier, screened: pool.length, valid: trials.length,
        confirmations: confirmationAttempts, iterations: count,
        topGapPct: ranked[1] ? gap(ranked[0].dps, ranked[1].dps) * 100 : 0,
        adaptive: pool.length > 2,
      }
    }
    warnings.push('混合排轴匹配 ' + tier + '/4：有效 ' + trials.length + '/' + pool.length + '，复验 ' +
      confirmationAttempts + ' 条 ' + count + ' 次' + (pool.length > 2 ? '（自适应）' : '') +
      (winner ? '，采用 ' + winner.source : '；本档无可用复验，继续降档'))
    if (winner) return winner
  }
  return null
}
