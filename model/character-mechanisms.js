import fs from 'node:fs'
import { CHAR_MAP, toGcsimChar } from './config.js'
import { CHAR_ROTATIONS, CHAR_MODES, rotationFor, buildAutoRotation, isHealer, isSnapshotChar } from './rotations.js'
import { regionalCarries, regionalSupport } from './regional-search.js'

const metadata = JSON.parse(fs.readFileSync(new URL('../data/character-mechanisms.json', import.meta.url), 'utf8'))
const canonical = new Map()
for (const [name, id] of Object.entries(CHAR_MAP)) if (!canonical.has(id)) canonical.set(id, name)
const traveller = Object.fromEntries(['草', '岩', '冰', '风', '火'].map(elem => ['旅行者·' + elem + '（空）', {
  role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 12,
  note: '明确元素形态的旅行者：E产球、Q就绪释放；附着、转换、冷却与能量由对应元素引擎模型结算。',
}]))
const offFieldBurstOnly = new Set('胡桃 宵宫 流浪者 魈 赛诺 神里绫人 克洛琳德 瓦雷莎 恰斯卡 玛拉妮 阿蕾奇诺 丝柯克 达达利亚'.split(' '))
const split = text => String(text || '').split(/[,，+]/).map(s => s.trim()).filter(Boolean)
export const canonicalCharacterName = name => canonical.get(toGcsimChar(name)) || null

/** 每个已映射元素形态都有独立记录；别名指向同一机制，不借用其他角色。 */
export function characterMechanism (name, names = [], mode = null) {
  const key = canonicalCharacterName(name)
  if (!key) return null
  const base = traveller[key] || rotationFor(key, names.map(n => canonicalCharacterName(n) || n), { mode })
  return {
    name: key, id: toGcsimChar(key), element: metadata[key]?.element, weapon: metadata[key]?.weapon,
    ...base, healer: isHealer(key), snapshot: isSnapshotChar(key), modes: Object.keys(CHAR_MODES[key] || {}),
    ...(['枫原万叶', '砂糖'].includes(key) ? { swirlSetup: { elements: ['pyro', 'hydro', 'electro', 'cryo'],
      requirement: '实际队友先挂目标元素；扩散、增伤和装备减抗按引擎事件触发，不预置生效' } } : {}),
    description: base.note || key + '：' + base.open + '；循环' + (base.loop || '后台技能') + '；资源由引擎判定',
    source: traveller[key] ? 'explicit-traveller-rotation' : CHAR_ROTATIONS[key] ? 'character-rotation' : 'unreviewed',
  }
}
export const CHARACTER_MECHANISMS = Object.freeze(Object.fromEntries([...canonical.values()].map(n => [n, Object.freeze(characterMechanism(n))])))

function gatedTokens (name, tokens, actionToGcsim, { landAfterJump = false } = {}) {
  const profile = characterMechanism(name)
  const id = profile.id, out = []
  let previousNormal = false
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    let mapped = actionToGcsim(token, id)
    if (!mapped) continue
    if (landAfterJump && /^jump$/.test(mapped) && !/下落|plunge/.test(tokens[index + 1] || '')) {
      out.push('if .' + id + '.status.xianyun-airborne-buff { ' + id + ' jump, low_plunge; } else { ' + id + ' jump; }')
      previousNormal = false
      continue
    }
    // Jump/plunge must share a live Q or Xianyun airborne window.
    const next = actionToGcsim(tokens[index + 1], id)
    if (id === 'xiao' && mapped === 'jump' && /^(low_plunge|high_plunge)/.test(next || '')) {
      out.push('if .xiao.status.xiaoburst > 12 || .xiao.status.xianyun-airborne-buff > 60 { xiao jump, ' + next + '; } else { xiao attack; }')
      previousNormal = false
      index++
      continue
    }
    const needsNormal = ['sword', 'polearm'].includes(profile.weapon) || ['heizou', 'wriothesley', 'prune', 'tartaglia'].includes(id)
    if (/^charge\b/.test(mapped) && needsNormal && !previousNormal && !['skirk', 'arlecchino', 'furina'].includes(id)) mapped = 'attack, ' + mapped
    if (/^skill\b/.test(mapped)) out.push('if .' + id + '.skill.ready { ' + id + ' ' + mapped + '; }')
    else if (/^burst\b/.test(mapped)) out.push('if .' + id + '.burst.ready { ' + id + ' ' + mapped + '; }')
    else out.push(id + ' ' + mapped + ';')
    previousNormal = /^attack\b/.test(mapped.split(',').at(-1).trim())
  }
  return out
}

export function characterPreActions (name, names, main, actionToGcsim) {
  const key = canonicalCharacterName(name)
  const p = characterMechanism(key, names, key !== main && CHAR_MODES[key]?.support ? 'support' : null)
  if (key === main && key === '芙宁娜' && names.some(n => isHealer(n))) return gatedTokens(key, ['Q', 'E'], actionToGcsim)
  if (!p?.pre || !p.preOpen) return []
  if (key !== main && p.role === 'dps') return []
  return gatedTokens(key, split(p.preOpen), actionToGcsim)
}

// 只有 style=1 的对照候选才加入可选命座动作；style=0 保留无命座追加的基线。
function extendConstellationSupport (key, block, style) {
  if (!style || !block?.lines?.length) return block
  const lines = [...block.lines]
  if (key === '夜兰') {
    const skillIndex = lines.map((line, i) => /\byelan\s+skill\b/.test(line) ? i : -1).filter(i => i >= 0)
    if (skillIndex.length === 1) lines.splice(skillIndex[0] + 1, 0, 'if .yelan.cons >= 1 && .yelan.skill.ready { yelan skill; }')
    const burstIndex = lines.findIndex(line => /\byelan\s+burst\b/.test(line))
    if (burstIndex >= 0 && !lines.some(line => /\byelan\s+attack\b/.test(line))) {
      lines.splice(burstIndex + 1, 0, 'if .yelan.cons >= 6 { yelan attack:4; }')
    }
  }
  if (key === '芙宁娜') {
    const burstIndex = lines.findIndex(line => /\bfurina\s+burst\b/.test(line))
    if (burstIndex >= 0 && !lines.some(line => /\bfurina\s+attack\b/.test(line))) {
      lines.splice(burstIndex + 1, 0, 'if .furina.cons >= 6 { furina attack:6; }')
    }
  }
  if (key === '申鹤') {
    const skillIndex = lines.map((line, i) => /\bshenhe\s+skill\b/.test(line) ? i : -1).filter(i => i >= 0)
    if (skillIndex.length === 1) lines.splice(skillIndex[0] + 1, 0, 'if .shenhe.cons >= 1 && .shenhe.skill.ready { shenhe skill; }')
  }
  return lines.length === block.lines.length ? block : { ...block, lines }
}

export function characterSupport (name, names, actionToGcsim, style = 0) {
  const key = canonicalCharacterName(name)
  if (!key) return { lines: [], text: '' }
  const p = characterMechanism(key, names, CHAR_MODES[key]?.support ? 'support' : null)
  if (key === '枫原万叶') return { text: '枫原万叶：目标元素附着后E下落' + (style ? 'Q就绪释放' : '（省Q对照）'), lines: [
    'if .kazuha.skill.ready { kazuha skill, high_plunge; }',
    ...(style ? ['if .kazuha.burst.ready { kazuha burst; }'] : []),
  ] }
  if (offFieldBurstOnly.has(key)) return extendConstellationSupport(key, { lines: gatedTokens(key, ['Q'], actionToGcsim), text: key + '仅Q（不占用站场强化）' }, style)
  if (CHAR_MODES[key]?.support || traveller[key]) {
    const tokens = split(p.open)
    if (p.burst === 'start' && !tokens.includes('Q')) tokens.push('Q')
    return extendConstellationSupport(key, { lines: gatedTokens(key, tokens, actionToGcsim), text: key + '：' + tokens.join('→') }, style)
  }
  return extendConstellationSupport(key, regionalSupport(key, names.map(n => canonicalCharacterName(n) || n), actionToGcsim, style), style)
}

export function characterCarries ({ name, names, duration, cons = {}, frames, actionToGcsim }) {
  const key = canonicalCharacterName(name)
  if (!key) return []
  if (key === '嘉明') return [{ text: '嘉明Q就绪先放，E腾空与下落绑定，E未就绪普攻过渡', lines: [
    'if .gaming.burst.ready { gaming burst; }',
    ...Array(6).fill('if .gaming.skill.ready { gaming skill, low_plunge; } else { gaming attack; }'),
  ] }]
  const explicit = regionalCarries(key, duration, cons)
  if (explicit.length) {
    const profile = characterMechanism(key, names)
    return explicit.map(p => profile.role !== 'dps' && !/普攻|重击|下落|瞄准|attack|charge|aim|plunge/.test(profile.loop || '')
      ? { ...p, text: p.text + '，普攻站场过渡', lines: p.lines.concat(toGcsimChar(key) + ' attack:6;') } : p)
  }
  const p = characterMechanism(key, names, CHAR_MODES[key]?.dps ? 'dps' : null)
  const auto = buildAutoRotation([key], frames, { mainDps: key, modes: { [key]: 'dps' }, maxDuration: 30 })
  const pre = p.pre && p.preOpen ? split(p.preOpen) : []
  const actions = auto.segs.map(s => s[1])
  for (const token of pre) {
    const index = actions.indexOf(token)
    if (index >= 0) actions.splice(index, 1)
  }
  if (!actions.length) actions.push(...split(p.open))
  if (p.burst === 'none') for (let i = actions.length - 1; i >= 0; i--) if (actions[i] === 'Q') actions.splice(i, 1)
  if (traveller[key]) { actions.length = 0; actions.push('E', 'Q', '普攻×4') }
  if (p.role !== 'dps' && !/普攻|重击|下落|瞄准|attack|charge|aim|plunge/.test(p.loop || '') && !traveller[key]) actions.push('普攻×6')
  return [{ text: p.description, lines: gatedTokens(key, actions, actionToGcsim, { landAfterJump: names.includes('闲云') }) }]
}
