import fs from 'node:fs'
import { toGcsimWeapon, toGcsimSet, toGcsimChar } from './config.js'
import { canonicalCharacterName, characterMechanism } from './character-mechanisms.js'
export const MECHANISM_CATALOG = Object.freeze(JSON.parse(fs.readFileSync(new URL('../data/mechanism-catalog.json', import.meta.url))))
export const MECHANISM_RULES = Object.freeze(JSON.parse(fs.readFileSync(new URL('../data/mechanism-planner-rules.json', import.meta.url))).rules)
const phec = ['pyro', 'hydro', 'electro', 'cryo']
const allowed = { pyro: ['hydro', 'cryo', 'electro', 'dendro'], hydro: ['pyro', 'cryo', 'electro', 'dendro'],
  cryo: ['pyro', 'hydro', 'electro'], electro: ['pyro', 'hydro', 'cryo', 'dendro'], dendro: ['pyro', 'hydro', 'electro'], anemo: phec, geo: phec }

/** 只有当前四人和真实激活件数进入图；未知装备和不完整实现不获虚构的通用机制。 */
export function buildMechanismContext (names, members = []) {
  const actual = names.map(canonicalCharacterName).filter(Boolean)
  const byName = new Map(), rules = [], nodes = []
  for (const name of actual) {
    const profile = characterMechanism(name, actual)
    const member = members.find(m => canonicalCharacterName(m.name || m.char?.name || m.av?.name) === name)
    const character = MECHANISM_CATALOG.characters[profile.id]
    nodes.push({ owner: name, kind: 'character', id: profile.id, planner: character?.planner, engineSupport: character?.engineSupport })
    const weapon = toGcsimWeapon(member?.av?.weapon?.name || member?.weapon?.name)
    const equipment = []
    const w = MECHANISM_CATALOG.weapons[weapon]
    if (w) equipment.push({ kind: 'weapon', id: weapon, record: w, refine: Number(member?.av?.weapon?.affix ?? member?.weapon?.affix ?? 1) })
    for (const [label, count] of Object.entries(member?.sets ?? member?.av?.artis?.sets ?? {})) {
      const id = toGcsimSet(label), record = MECHANISM_CATALOG.sets[id], n = Number(count)
      if (record && Number.isInteger(n) && n >= 2 && n <= 5) equipment.push({ kind: 'set', id, record, pieces: n >= 4 ? 4 : 2 })
    }
    for (const e of equipment) {
      nodes.push({ owner: name, kind: e.kind, id: e.id, planner: e.record.planner, engineSupport: e.record.engineSupport, ...(e.pieces ? { pieces: e.pieces } : { refine: e.refine }) })
      if (e.kind === 'weapon' && e.record.weaponType !== profile.weapon) continue
      if (e.record.engineSupport !== 'modeled' && !(e.record.engineSupport === '2pc-only-4pc-rejected' && e.pieces === 2)) continue
      for (const rule of MECHANISM_RULES) if (rule.kind === e.kind && rule.ids.includes(e.id) && (!rule.pieces || e.pieces >= rule.pieces)) rules.push({ ...rule, owner: name, equipmentId: e.id })
    }
    byName.set(name, { profile, member, equipment })
  }
  return { names: actual, byName, nodes, rules }
}

export function mechanismSummary (context, variant = null) {
  return { catalog: 1, settlement: 'engine-only',
    characterCount: context.nodes.filter(n => n.kind === 'character').length,
    weaponCount: context.nodes.filter(n => n.kind === 'weapon').length,
    activeSetCount: context.nodes.filter(n => n.kind === 'set').length,
    applicablePlannerRules: context.rules.map(r => ({ id: r.id, owner: r.owner })),
    appliedCandidate: variant?.id || 'baseline',
    warning: '适用规则不表示已触发；层数、收益和覆盖率须由实际引擎事件确定',
  }
}

/** 软约束只构造额外候选；遇到固定三人核心顺序冲突就丢弃该候选，基线保留。 */
export function equipmentVariants (context, main) {
  if (!context.rules.length) return []
  const base = { id: 'gear-trigger-window', edges: [], rules: context.rules.filter(r => r.operation !== 'next-recipient') }
  for (const rule of base.rules) {
    if (rule.owner === main) continue
    if (['reaction-setup', 'petra-pickup'].includes(rule.operation)) {
      const own = context.byName.get(rule.owner)?.profile.element
      const target = context.byName.get(main)?.profile.element
      const candidates = context.names.filter(n => n !== rule.owner && n !== main && allowed[own]?.includes(context.byName.get(n)?.profile.element))
      const applier = candidates.find(n => context.byName.get(n)?.profile.element === target) || candidates[0]
      if (applier) {
        base.edges.push([applier, rule.owner])
        if (['anemo', 'geo'].includes(own) && phec.includes(target)) {
          for (const other of candidates) if (other !== applier && context.byName.get(other)?.profile.element !== target) base.edges.push([rule.owner, other])
        }
      }
    }
    if (['team-window', 'burst-window'].includes(rule.operation)) {
      for (const [n, row] of context.byName) if (n !== rule.owner && n !== main && row.profile.snapshot) base.edges.push([rule.owner, n])
    }
  }
  const variants = [base]
  for (const rule of context.rules.filter(r => r.operation === 'next-recipient' && r.owner !== main)) {
    // 最后一位辅助切走后必须直接进入目标主C；不靠替换角色名或虚构瞬间切人。
    variants.push({ ...base, id: 'gear-next-recipient-' + toGcsimChar(rule.owner), lastSupport: rule.owner,
      edges: base.edges.filter(([a]) => a !== rule.owner).concat(context.names.filter(n => n !== main && n !== rule.owner).map(n => [n, rule.owner])), rules: base.rules.concat(rule) })
  }
  return variants
}

/** 修改的是结构化成员块，不剪裁整段gcsim脚本；每次额外动作均有真实时间成本。 */
export function applyEquipmentVariant ({ context, variant, main, support, move }) {
  if (!variant) return { support, move }
  const mainBlock = { ...move, lines: move.lines.slice() }
  const blocks = new Map(support.map(b => [b.name, { ...b, lines: b.lines.slice() }]))
  blocks.set(main, mainBlock)
  for (const rule of variant.rules) {
    const b = blocks.get(rule.owner), row = context.byName.get(rule.owner)
    if (!b || !row) continue
    const id = row.profile.id
    if (rule.operation === 'normal-probe' && rule.owner !== main) b.lines.push(id + ' attack;')
    if (rule.operation === 'reset-probe' && rule.owner !== main) {
      const line = b.lines.find(l => l.startsWith('if .' + id + '.skill.ready') && l.includes(id + ' skill'))
      if (line) b.lines.push(line)
    }
    if (rule.operation === 'burst-window' && rule.owner !== main && row.profile.burst !== 'none' && !b.lines.some(l => l.includes(id + ' burst'))) {
      b.lines.push('if .' + id + '.burst.ready { ' + id + ' burst; }')
    }
    if (rule.operation === 'qe-probe' && rule.owner !== main) {
      const e = b.lines.findIndex(l => l.startsWith('if .' + id + '.skill.ready') && l.includes(id + ' skill'))
      const q = b.lines.findIndex(l => l.startsWith('if .' + id + '.burst.ready') && l.includes(id + ' burst'))
      if (e >= 0 && q > e) [b.lines[e], b.lines[q]] = [b.lines[q], b.lines[e]]
    }
    if (rule.operation === 'petra-pickup' && rule.owner !== main) {
      const target = context.byName.get(main)?.profile.element
      if (phec.includes(target) && row.profile.element === 'geo') b.lines.push(id + ' attack;', 'wait(36);', 'pick_up_crystallize("' + target + '");')
    }
    if (rule.operation === 'charged-primer' && rule.owner === main && row.profile.weapon !== 'bow') b.lines.unshift(id + ' attack, charge;')
    if (rule.operation === 'normal-before-burst' && rule.owner === main) {
      const q = b.lines.findIndex(l => l.includes(id + ' burst'))
      if (q >= 0) b.lines.splice(q, 0, id + ' attack;')
    }
  }
  return { support: support.map(b => blocks.get(b.name)), move: mainBlock }
}

/** 日志只报告可见证据；没有日志不等于没有生效，更不据此合成伤害或覆盖率。 */
export function auditMechanismEvents (logs, context) {
  const rows = [], keys = new Map()
  for (const node of context.nodes) {
    const entry = MECHANISM_CATALOG[node.kind === 'character' ? 'characters' : node.kind === 'weapon' ? 'weapons' : 'sets'][node.id]
    const messages = entry?.sourceFacts?.logMessages || []
    for (const key of entry?.sourceFacts?.states || []) {
      if (!keys.has(key)) keys.set(key, [])
      keys.get(key).push({ owner: node.owner, kind: node.kind, id: node.id })
    }
    const actor = context.names.indexOf(node.owner)
    const events = (logs || []).filter(l => l.char_index === actor && messages.some(m =>
      l.msg === m || (m.length >= 8 && /[: ]$/.test(m) && l.msg?.startsWith(m))))
    if (events.length) rows.push({ owner: node.owner, kind: node.kind, id: node.id, observedEvents: events.length,
      firstFrame: events[0].frame, lastFrame: events.at(-1).frame, messages: [...new Set(events.map(l => l.msg))] })
  }
  const applications = new Map()
  for (const log of logs || []) {
    if (log.msg !== 'stat mod added' || !keys.has(log.logs?.key)) continue
    const key = log.logs.key, recipient = context.names[log.char_index]
    if (!recipient) continue
    const id = key + '/' + recipient
    if (!applications.has(id)) applications.set(id, { key, recipient, observedApplications: 0, firstFrame: log.frame,
      candidateSources: keys.get(key) })
    const row = applications.get(id)
    row.observedApplications++; row.lastFrame = log.frame
  }
  return { interpretation: 'single-sample-observed-logs-not-uptime', rows, modifiers: [...applications.values()] }
}
