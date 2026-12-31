import { toGcsimChar } from './config.js'
import { CHAR_TEMPLATES, supportPlan } from './rotation-templates.js'
import { roleOf } from './rotations.js'
import { honorCombos } from './anastasya-search.js'

// 区域归属按角色资料分组；同期蒙德/璃月角色和愚人众旧角色单列，不混作纳塔人。
export const REGIONAL_ROSTER = Object.freeze({
  纳塔: Object.freeze('玛薇卡 玛拉妮 基尼奇 恰斯卡 瓦雷莎 希诺宁 茜特菈莉 伊安珊 欧洛伦 卡齐娜 伊法'.split(' ')),
  至冬: Object.freeze('桑多涅 奥黛塔 阿罗夏 薇斯纳 沃雅妮莎 安娜丝塔夏 达妮卡 米提亚 瓦列里'.split(' ')),
  挪德卡莱: Object.freeze('伊涅芙 菈乌玛 爱诺 菲林斯 奈芙尔 雅珂达 哥伦比娅 叶洛亚 莉奈娅'.split(' ')),
  同期及关联: Object.freeze('法尔伽 洛恩 尼可 布伦妮 杜林 兹白 达达利亚 阿蕾奇诺 丝柯克'.split(' ')),
})
const roster = new Set(Object.values(REGIONAL_ROSTER).flat())
const permutations = a => a.length ? a.flatMap((n, i) => permutations(a.filter((_, j) => j !== i)).map(p => [n, ...p])) : [[]]
const q = id => 'if .' + id + '.burst.ready { ' + id + ' burst; }'
const e = (id, actions = 'skill') => 'if .' + id + '.skill.ready { ' + id + ' ' + actions + '; }'
const ordinaryE = (id, actions = 'skill') => 'if .' + id + '.skill.cd == 0 { ' + id + ' ' + actions + '; }'
const join = (...parts) => parts.flat().filter(Boolean).join('\n')
const plan = (text, lines) => ({ text, lines })

/** style=0 保留默认；1 比较 Q 前置/吃球；2 比较缩轴或补附着。只改动作，不注入装备或能量。 */
export function regionalSupport (name, names, actionToGcsim, style = 0) {
  const id = toGcsimChar(name)
  if (!id) return plan('', [])
  if (name === '达妮卡') return plan(name + '放锚护持Q', ['danica skill, burst;'])
  if (name === '米提亚') return plan('米提亚短EQ（不站场）', [ordinaryE(id, 'skill[hold=0]'), q(id)])
  if (name === '安娜丝塔夏') return plan('安娜丝塔夏短EQ（慈爱后台）', [ordinaryE(id, 'skill[hold=0]'), q(id)])
  // E 是站场钩索，不能把另一个主C的出场间隙当成完整钩索窗口。
  if (name === '基尼奇') return plan('基尼奇仅Q后台协同', [q(id)])
  if (id === 'nilou') return plan('妮露四E水环', [e(id, 'skill:4')])
  if (id === 'kazuha') return plan('枫原万叶E下落Q', [e(id, 'skill, high_plunge'), q(id)])
  if (style === 0) return supportPlan(name, names, actionToGcsim)
  const qe = () => plan(name + 'Q就绪先放→E', [q(id), e(id)])
  switch (id) {
    case 'xilonen': return style === 1
      ? plan('希诺宁EQN2（Q未就绪则EN2）', ['if .xilonen.skill.ready { xilonen skill; ' + q(id) + ' xilonen attack:2; }'])
      : plan('希诺宁EN2', [e(id, 'skill, attack:2')])
    case 'iansan': return plan('伊安珊Q→EA', [q(id), e(id, 'skill, attack')])
    case 'valeriy': return plan('瓦列里Q→EA', [q(id), ordinaryE(id, 'skill, attack')])
    case 'mitya': return plan('米提亚短EQ（不站场）', [ordinaryE(id, 'skill[hold=0]'), q(id)])
    case 'anastasya': return plan('安娜丝塔夏短EQ（慈爱后台）', [ordinaryE(id, 'skill[hold=0]'), q(id)])
    case 'mavuika': return plan('玛薇卡短E后台挂火', [ordinaryE(id)])
    case 'nicole': return plan('尼可只E', [ordinaryE(id)])
    case 'kachina': return style === 2 ? plan('卡齐娜只E', [ordinaryE(id)]) : qe()
    case 'linnea': return style === 2 ? plan('莉奈娅只E召露米', [e(id)]) : plan('莉奈娅EQ', [e(id), q(id)])
    case 'odette': return plan('奥黛塔双E→Q→特殊E', [ordinaryE(id), ordinaryE(id), q(id), ordinaryE(id)])
    case 'prune': return plan('布伦妮EQ（不重复染色E）', [ordinaryE(id), q(id)])
    case 'durin': return plan('杜林Q→EE', [q(id), ordinaryE(id), ordinaryE(id)])
    case 'citlali': return style === 1 ? qe() : plan('茜特菈莉EQA', [ordinaryE(id), q(id), id + ' attack;'])
    case 'lauma': return style === 1 ? qe() : plan('菈乌玛草露≥2长E，否则短E，Q就绪释放', [
      'if .lauma.skill.cd == 0 { lauma swap; if .dew >= 2 { lauma skill[hold=1]; } else { lauma skill; } }', q(id),
    ])
    case 'illuga': return style === 1 ? qe() : plan('叶洛亚长EQ', [ordinaryE(id, 'skill[hold=1]'), q(id)])
    case 'ineffa': case 'columbina': return style === 1 ? qe() : plan(name + 'EAQ', [e(id, 'skill, attack'), q(id)])
    case 'aino': case 'ororon': case 'alyosha': case 'vodyanitsa': case 'jahoda': return qe()
    case 'ifa': return plan('伊法Q→E三次援护射击', [q(id), 'if !.ifa.nightsoul.state && .ifa.skill.ready { ifa skill, attack:3; }'])
    default: return supportPlan(name, names, actionToGcsim)
  }
}

function template (name) {
  const tpl = CHAR_TEMPLATES[name]
  if (!tpl) return []
  return [plan(tpl.label, Array.from({ length: tpl.repeat || 1 }, () => tpl.lines).flat())]
}

export function regionalCarries (name, seconds, cons = {}) {
  const end = Math.round(seconds * 60)
  const base = template(name)
  switch (name) {
    case '玛拉妮': return base.concat(plan('玛拉妮Q起手→E满三层撕咬至夜魂结束', [
      q('mualani'), ...base[0].lines.filter(l => l !== q('mualani')),
    ]))
    case '基尼奇': return base.concat(plan('基尼奇E内Q延长夜魂→环射满20开炮', [
      'if .kinich.skill.cd == 0 {', 'kinich skill;', q('kinich'),
      'while .kinich.nightsoul.state && f() < ' + end + ' {',
      'if .kinich.nightsoul.points >= 20 { kinich skill[hold=1]; } else { kinich attack[direction=1]; }', '}', '}',
    ]))
    case '恰斯卡': return [4, 5].map(n => plan('恰斯卡E→满装六发×' + n + '→Q', [
      'if .chasca.skill.cd == 0 { chasca skill; chasca aim[bullets=6]:' + n + '; }', q('chasca'),
    ]))
    case '瓦雷莎': return [4, 6].map(n => plan('瓦雷莎EA下落/重击下落×' + n + '，强化Q就绪释放', Array.from({ length: n }, () => [
      'if .varesa.skill.ready { varesa skill, attack, high_plunge[collision=1]; } else { varesa charge, high_plunge[collision=1]; }',
      'if .varesa.status.apex-drive && .varesa.burst.ready { varesa burst; }',
    ]).flat()))
    case '伊法': return [false, true].map(first => plan('伊法' + (first ? 'QE' : 'E后Q') + '，夜魂内持续援护射击', [
      first && q('ifa'),
      'if !.ifa.nightsoul.state && .ifa.skill.ready { ifa skill; }',
      !first && q('ifa'),
      'while .ifa.nightsoul.state && f() < ' + end + ' { ifa attack; }',
    ].filter(Boolean)))
    case '薇斯纳': return base.concat(plan('薇斯纳EA重EA重Q，特殊E就绪优先，缺剑意补A重', [
      'if !.vesna.armed && .vesna.skill.cd == 0 { vesna skill; }',
      'if .vesna.armed {', 'vesna attack, charge;',
      'if .vesna.skill.ready { vesna skill; }', 'vesna attack, charge;',
      'if .vesna.skill.ready { vesna skill; }', q('vesna'),
      'while .vesna.armed && f() < ' + end + ' {',
      'if .vesna.skill.ready { vesna skill; } else { vesna attack, charge; }', '}', '}',
    ]))
    case '安娜丝塔夏': return honorCombos(cons[name] || 0, seconds).slice(0, 2).map(c => plan('安娜丝塔夏' + c.label, c.lines))
    case '米提亚': return [plan('米提亚长E先手→队友→重击Q重击（按信标门控）', ['mitya charge, burst, charge;'])]
    case '达妮卡': return [plan('达妮卡锚击叠心意→荡除→Q→荡除', ['danica skill, burst;'])]
    case '奈芙尔': return [3, 4].map(n => plan('奈芙尔E→长按重击闪避×' + n + '→Q', [
      'if .nefer.skill.cd == 0 { nefer skill; ' + 'nefer charge[hold=60], dash; '.repeat(n) + '}', q('nefer'),
    ]))
    case '菲林斯': return [2, 4].map(n => plan('菲林斯双E→' + n + 'A小Q→4AE小Q→4A闪2A', [
      'flins skill, skill, attack:' + n + ', burst, attack:4, skill, burst, attack:4, dash, attack:2;',
    ]))
    case '洛恩': return base.concat(plan('洛恩E→A重穿插就绪特殊E→Q', [
      'if .lohen.skill.cd == 0 { lohen skill; }',
      'if .lohen.masterstroke {',
      ...Array.from({ length: 6 }, () => 'lohen attack, charge; if .lohen.will >= 100 && .lohen.skill.ready { lohen skill; }'), q('lohen'), '}',
    ]))
    case '阿蕾奇诺': return [4, 6].map(n => ({
      ...plan('阿蕾奇诺先手E→队友→重击回契→' + n + 'A闪×4', [
        'arlecchino charge;', ...Array(4).fill('arlecchino attack:' + n + ', dash;'),
      ]), pre: ['if .arlecchino.skill.ready { arlecchino skill; }'],
    }))
    case '达达利亚': return [2, 3].map(n => plan('达达利亚远程Q→E→' + n + 'A重闪×4（近战状态门控）', [
      q('tartaglia'), 'if !.tartaglia.status.tartagliamelee && .tartaglia.skill.ready { tartaglia skill; }',
      'if .tartaglia.status.tartagliamelee {', ...Array(4).fill('tartaglia attack:' + n + ', charge, dash;'), '}',
    ]))
    default: return base
  }
}

/** 所有候选保留原 UID，辅助六排列；每种主C动作都先获得一轮顺序试验，最多36条。 */
export function regionalPlans ({ names = [], duration = 120, cons = {}, actionToGcsim, wrap } = {}) {
  if (names.length !== 4 || new Set(names).size !== 4 || names.some(n => !toGcsimChar(n)) ||
    !names.some(n => roster.has(n)) || !Number.isFinite(duration) || duration < 60 || duration > 300 ||
    typeof actionToGcsim !== 'function' || typeof wrap !== 'function') return []
  const mains = names.filter(n => roleOf(n) === 'dps').sort()
  if (!mains.length && names.includes('达妮卡')) mains.push('达妮卡')
  if (!mains.length && names.includes('伊法')) mains.push('伊法')
  const out = [], seen = new Set()
  for (const style of [0, 1, 2]) for (const main of mains) {
    const allies = names.filter(n => n !== main).sort()
    for (const move of regionalCarries(main, duration, cons)) for (const order of permutations(allies)) {
      const parts = order.map(n => regionalSupport(n, names, actionToGcsim, style))
      if (parts.some(p => !p.lines.length)) continue
      const first = main === '米提亚' ? 'mitya' : move.pre?.length ? toGcsimChar(main) : toGcsimChar(order[0])
      const lines = ['active ' + first + ';', ...(move.pre || [])]
      if (main === '米提亚') lines.push('mitya skill[hold=1];')
      lines.push(...parts.flatMap(p => p.lines), ...move.lines)
      const body = wrap(join(lines), duration, { danicaOffField: main !== '达妮卡' }).scriptBody
      if (!body || seen.has(body)) continue
      seen.add(body)
      out.push({ main, order, body, source: '区域手法比较',
        text: parts.map(p => p.text).concat(move.text).join(' → '),
      })
      if (out.length >= 36) return out
    }
  }
  return out
}

/** 初筛不能直接胜出；与旧轴同预算复验，差异不显著保留旧轴，避免仅抽样噪声换轴。 */
export async function searchRegional ({ plans, original, duration, evaluate, iterations = 100, warnings = [] }) {
  if (!original || !plans?.length) return original
  const unique = [...new Map(plans.filter(p => p.body !== original.body).map(p => [p.body, p])).values()].slice(0, 36)
  if (!unique.length) return original
  const score = async (p, n) => {
    const r = await evaluate(p.body, duration, n, false, p.fieldIndex)
    return r && Number.isFinite(r.dps) && r.dps > 0 ? { ...p, ...r } : null
  }
  const trials = []
  // 两个任务一批；引擎内部仍执行全局并发上限，避免一次提交几十个原生子进程。
  for (let i = 0; i < unique.length; i += 2) {
    trials.push(...(await Promise.all(unique.slice(i, i + 2).map(p => score(p, 20)))).filter(Boolean))
  }
  const count = Math.max(100, Math.min(1000, Math.trunc(Number(iterations) || 100)))
  const control = await score(original, count)
  if (!control) {
    warnings.push('区域手法：原轴复验失败，保留此前结果，不采用初筛成绩')
    return original
  }
  const finalists = await Promise.all(trials.sort((a, b) => b.dps - a.dps).slice(0, 2).map(p => score(p, count)))
  const threshold = row => Math.max(control.dps * 0.005,
    2 * Math.hypot(Number(row.dpsSD) || 0, Number(control.dpsSD) || 0) / Math.sqrt(count))
  const best = finalists.filter(Boolean).sort((a, b) => b.dps - a.dps).find(p => p.dps - control.dps > threshold(p)) || control
  warnings.push('区域手法初筛 ' + trials.length + '/' + unique.length + '，旧轴与前二各复验 ' + count + ' 次：' +
    Math.round(control.dps) + ' → ' + Math.round(best.dps) + (best.body === control.body ? '（保留旧轴）' : ''))
  return best
}
