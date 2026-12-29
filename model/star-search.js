import { toGcsimChar } from './config.js'
import { CHAR_TEMPLATES, supportPlan } from './rotation-templates.js'
import { enablesConduct } from './stellar-conduct.js'

export const starPool = '迪奥娜 七七 北斗 莱欧斯利 赛诺 八重神子 梦见月瑞希 奥黛塔 安娜丝塔夏 阿罗夏 达妮卡 薇斯纳 沃雅妮莎 瓦列里 米提亚 桑多涅 尼可 珐露珊 砂糖'.split(' ')
export const carries = '梦见月瑞希 米提亚 桑多涅 安娜丝塔夏 达妮卡 薇斯纳 莱欧斯利 赛诺'.split(' ')
const swirl = ['奥黛塔','安娜丝塔夏','薇斯纳','桑多涅']
export function channels (team) {
  const has = e => team.some(m => m.elem === e)
  return { field: has('cryo') && has('electro') && team.some(m => enablesConduct(m.name)),
    swirl: has('cryo') && has('anemo') && team.some(m => swirl.includes(m.name)) }
}
export function needsField (name) { return ['莱欧斯利','赛诺'].includes(name) }
export function fieldActive (sources) {
  return Object.entries(sources || {}).some(([key,v]) => /stellar[ -]?conduct/i.test(key) && v.mean > 0)
}
export function drivers (team) {
  return carries.filter(n => team.some(m => m.name === n) && (!needsField(n) || channels(team).field))
}
const perms = a => a.length ? a.flatMap(n => perms(a.filter(x => x !== n)).map(t => [n, ...t])) : [[]]
const support = { 尼可:'skill', 瓦列里:'skill, attack, burst', 奥黛塔:'skill, burst, skill', 米提亚:'skill[hold=0], burst', 八重神子:'skill, skill, skill, burst', 梦见月瑞希:'burst, skill', 珐露珊:'skill, burst' }
function block (n, main, alt) {
  const g = toGcsimChar(n)
  if (n !== main) return g + ' ' + (support[n] || 'skill, burst') + ';'
  switch (n) {
    case '梦见月瑞希': return (alt ? 'if .mizuki.burst.ready { mizuki burst; }\n' : '') + 'if .mizuki.skill.ready { mizuki skill; wait(540); }'
    case '米提亚': return 'mitya charge, burst, charge' + (alt ? ', charge' : '') + ';'
    case '桑多涅': return 'sandrone attack, charge[frames=181], skill, charge[frames=181], burst' + (alt ? ', charge[frames=181]' : '') + ';'
    case '安娜丝塔夏': return 'anastasya skill[hold=1], attack:5, burst, attack:5, skill, skill, skill;'
    case '达妮卡': return 'danica skill, burst;'
    case '薇斯纳': return CHAR_TEMPLATES[n].lines.join('\n')
    case '莱欧斯利': return 'wriothesley skill, attack:5, charge, attack:5, charge, burst;'
    case '赛诺': return 'cyno skill, burst, attack:4, skill, attack:4, skill, attack:4, skill;'
  }
}
function supportLabel (n) {
  if (n === '达妮卡') return n + '放锚护持Q'
  return n + ({ 尼可:'E', 瓦列里:'EAQ', 奥黛塔:'EQE', 米提亚:'短EQ', 八重神子:'EEEQ', 梦见月瑞希:'QE' }[n] || 'EQ')
}

// 女皇专项只枚举辅助，站场段交给独立的解封分支。队外角色沿用插件本身的动作模板。
export function honorOpeners (names, actionToGcsim) {
  const main = '安娜丝塔夏'
  if (names.length !== 4 || !names.includes(main) || new Set(names).size !== 4) return []
  const allies = names.filter(n => n !== main)
  const parts = new Map()
  for (const n of allies) {
    const plan = starPool.includes(n)
      ? { lines: [block(n, main, false)], text: supportLabel(n) }
      : supportPlan(n, names, actionToGcsim)
    if (!plan.lines.length || !toGcsimChar(n)) return []
    parts.set(n, plan)
  }
  return perms(allies).map(order => ({
    script: ['active ' + toGcsimChar(order[0]) + ';', ...order.flatMap(n => parts.get(n).lines)].join('\n'),
    sequence: order.map(n => parts.get(n).text).join(' → '),
  }))
}

export function starPlans (team, main, duration, wrap) {
  const names = team.map(m => m.name)
  if (names.length !== 4 || names.some(n => !starPool.includes(n))) return []
  if (main && !drivers(team).includes(main)) return []
  const rest = names.filter(n => n !== main)
  const plans = []
  for (const alt of [false,true]) for (const others of (main ? perms(rest) : [rest])) {
    const order = main ? [...others, main] : others
    const first = main === '米提亚' ? 'mitya' : toGcsimChar(order[0])
    const actions = ['active ' + first + ';']
    if (main === '米提亚') actions.push('mitya skill[hold=1];')
    for (const n of order) actions.push(block(n, main, alt))
    const body = wrap(actions.join('\n'), duration, { danicaOffField: main !== '达妮卡' }).scriptBody
    if (plans.some(p => p.body === body)) continue
    const note = main === '梦见月瑞希' ? (alt ? ' QE留场9秒' : ' E留场9秒') : alt ? ' 追加重击' : ''
    const details = { 桑多涅:'A重击E重击Q', 米提亚:'重击Q重击', 达妮卡:'放锚后普攻叠心意转形态', 安娜丝塔夏:'长E普攻×5 Q普攻×5 E×3', 薇斯纳:'E普攻×4 特殊EQ普攻×4', 赛诺:'EQ（普攻×4 E）×3', 莱欧斯利:'E（普攻×5 重击）×2 Q' }
    const sequence = order.map(n => {
      if (n === main) return n + (details[n] || '')
      return supportLabel(n)
    }).join(' → ')
    plans.push({ main, order, body, text: (main || '无指定主C') + '：' + (main === '米提亚' ? '米提亚长E → ' : '') + sequence + note + '（按就绪条件）', source: '星反应分支' })
  }
  return plans
}
