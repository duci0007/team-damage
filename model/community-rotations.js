/** 米游社文字手法的整队候选；参考顺序不是最优保证，装备和增益只由引擎结算。 */
import { toGcsimChar } from './config.js'

const source = id => 'https://www.miyoushe.com/ys/article/' + id
const team = (id, label, names, main, postId, text) => Object.freeze({ id, presetId: 'community-' + id, label,
  names: Object.freeze(names.split(' ')), main, postId, source: source(postId), text })
export const COMMUNITY_TEAMS = Object.freeze([
  team('yoimiya-yunjin', '宵夜云钟', '宵宫 夜兰 云堇 钟离', '宵宫', '32129784', '钟离长E → 夜兰EQ → 云堇长EQ → 宵宫E完整五段普攻闪避'),
  team('yoimiya-bennett', '宵夜班钟', '宵宫 夜兰 班尼特 钟离', '宵宫', '32129784', '钟离长E → 夜兰EQ → 班尼特EQA → 宵宫E五段普攻闪避 → 班尼特补球'),
  team('yoimiya-double-hydro', '宵宫双水', '宵宫 夜兰 行秋 钟离', '宵宫', '32129784', '钟离长E → 行秋EQA重置才补E → 夜兰QAE → 宵宫E五段普攻闪避'),
  team('yoimiya-fireworks', '宵行北皇', '宵宫 行秋 北斗 菲谢尔', '宵宫', '32129784', '行秋EQA → 北斗EQ → 皇女E/Q续奥兹 → 宵宫E五段普攻闪避'),
  team('yoimiya-monopyro', '宵钟万班', '宵宫 钟离 枫原万叶 班尼特', '宵宫', '32129784', '钟离长E → 班尼特挂火 → 万叶扩火 → 班尼特Q → 宵宫E五段普攻闪避'),
  team('clorinde-furina', '克草芙钟', '克洛琳德 纳西妲 芙宁娜 钟离', '克洛琳德', '53548081', '钟离长E → 草神EQ → 芙宁娜EQ → 克洛琳德QEE后三普攻接E'),
  team('clorinde-quickbloom', '克草行久', '克洛琳德 纳西妲 行秋 久岐忍', '克洛琳德', '53548081', '草神EQ → 行秋EQA → 久岐忍E → 克洛琳德QEE后三普攻接E'),
  team('clorinde-aggravate', '克皇万白', '克洛琳德 菲谢尔 枫原万叶 白术', '克洛琳德', '53548081', '皇女召奥兹 → 白术EQ → 万叶扩雷 → 克洛琳德QEE后三普攻接E'),
  team('clorinde-overload', '克皇夏托', '克洛琳德 菲谢尔 夏沃蕾 托马', '克洛琳德', '53548081', '托马EQ → 皇女召奥兹触发超载 → 夏沃蕾Q长E → 克洛琳德QEE后三普攻接E'),
  team('ayato-hyperbloom', '绫草夜久', '神里绫人 纳西妲 夜兰 久岐忍', '神里绫人', '31248065', '草神EQ → 夜兰EQ → 久岐忍E → 绫人Q/E持续瞬水剑'),
  team('keqing-aggravate', '刻皇草万', '刻晴 菲谢尔 纳西妲 枫原万叶', '刻晴', '33753285', '刻晴挂雷 → 草神EQ → 万叶扩雷 → 皇女召奥兹 → 刻晴EQE普攻重击，分段刷新扩散'),
  team('nilou-budget', '妮露双草芭芭拉', '妮露 旅行者·草（空） 柯莱 芭芭拉', '芭芭拉', '30340114', '草主QE → 妮露四E水环 → 柯莱QE → 妮露Q → 芭芭拉E普攻，空窗补草'),
])

const e = (id, action = 'skill') => 'if .' + id + '.skill.ready { ' + id + ' ' + action + '; }'
const q = id => 'if .' + id + '.burst.ready { ' + id + ' burst; }'
const kazuha = e('kazuha', 'skill[hold=1], high_plunge')
const nahida = [e('nahida'), q('nahida')]
const xingqiu = [e('xingqiu'), q('xingqiu'), 'xingqiu attack;', e('xingqiu')]
const yelan = [e('yelan'), 'if .yelan.cons >= 1 && .yelan.skill.ready { yelan skill; }', q('yelan'),
  'if .yelan.cons >= 6 { yelan attack:4; }', 'yelan attack;']
const oz = 'if !.fischl.status.oz-active { if .fischl.skill.ready { fischl skill; } else { ' + q('fischl') + ' } }'
function loop (t, duration, seconds, lines, tail) {
  const end = Math.round(duration * 60)
  return ['active ' + toGcsimChar(t.names.find(n => n !== t.main)) + ';', 'while f() < ' + end + ' {',
    'let rotation_end = f() + ' + Math.round(seconds * 60) + ';', ...lines,
    'while f() < rotation_end && f() < ' + end + ' {', tail || 'wait(1);', '}', '}'].join('\n')
}
function yoimiya (t, duration, variant) {
  const lines = [], shield = e('zhongli', 'skill[hold=1]')
  if (t.names.includes('钟离')) lines.push(shield)
  if (t.id === 'yoimiya-yunjin') lines.push(...yelan, e('yunjin', 'skill[hold=2]'), q('yunjin'))
  if (t.id === 'yoimiya-bennett') lines.push(...yelan, e('bennett'), q('bennett'), 'bennett attack;')
  if (t.id === 'yoimiya-double-hydro') lines.push(...xingqiu, q('yelan'),
    'if .yelan.cons >= 1 && .yelan.skill.ready { yelan skill; }',
    'if .yelan.cons >= 6 { yelan attack:4; }', 'yelan attack;', e('yelan'))
  if (t.id === 'yoimiya-fireworks') lines.push(...xingqiu, e('beidou'), q('beidou'), oz)
  if (t.id === 'yoimiya-monopyro') lines.push(e('bennett'), kazuha, q('kazuha'), q('bennett'))
  // 比较不放Q和E前Q，追忆扣能量/飞雷层数由实际装备决定，不硬编码装备假设。
  if (variant) lines.push(q('yoimiya'))
  lines.push('if .yoimiya.skill.ready { yoimiya skill;',
    'let arrows_end = f() + 590;',
    'while .yoimiya.status.yoimiyaskill > 100 && f() < arrows_end && f() < ' + Math.round(duration * 60) + ' { yoimiya attack:5, dash; }',
    'while .yoimiya.status.yoimiyaskill > 20 && f() < ' + Math.round(duration * 60) + ' { yoimiya attack; }', '}')
  if (t.names.includes('班尼特')) lines.push(e('bennett'), 'yoimiya attack;')
  if (t.names.includes('北斗')) lines.push(e('beidou'))
  if (t.names.includes('云堇')) lines.push(e('yunjin', 'skill[hold=2]'))
  return loop(t, duration, variant ? 21 : 20, lines, 'yoimiya attack:5, dash;')
}
function clorinde (t, duration, variant) {
  const lines = []
  if (t.id === 'clorinde-furina') lines.push(e('zhongli', 'skill[hold=1]'), ...nahida, e('furina'), q('furina'))
  if (t.id === 'clorinde-quickbloom') lines.push(...nahida, ...xingqiu, e('kuki'), 'kuki attack;')
  if (t.id === 'clorinde-aggravate') lines.push(oz, e('baizhu'), q('baizhu'), kazuha, q('kazuha'))
  if (t.id === 'clorinde-overload') lines.push(e('thoma'), q('thoma'), 'thoma attack;', oz, q('chevreuse'), e('chevreuse', 'skill[hold=1]'))
  lines.push('if .clorinde.skill.ready {')
  if (variant === 0) lines.push('if .clorinde.burst.ready { clorinde burst, skill, skill; } else { clorinde skill; }')
  else lines.push('clorinde skill;')
  lines.push('while .clorinde.status.clorinde-night-watch > 55 && f() < ' + Math.round(duration * 60) + ' {',
    'clorinde attack:3;', 'if .clorinde.status.clorinde-night-watch > 12 { clorinde skill; }', '}', '}')
  if (variant) lines.push(q('clorinde'))
  if (t.names.includes('菲谢尔')) lines.push(oz)
  return loop(t, duration, t.names.includes('行秋') || t.names.includes('托马') ? 20 : 17, lines, 'clorinde attack:3;')
}
function body (t, duration, variant) {
  if (t.id.startsWith('yoimiya-')) return yoimiya(t, duration, variant)
  if (t.id.startsWith('clorinde-')) return clorinde(t, duration, variant)
  if (t.id === 'ayato-hyperbloom') return loop(t, duration, variant ? 22 : 21, [
    ...nahida, ...yelan, e('kuki'), 'kuki attack;',
    ...(variant ? [e('ayato'), q('ayato')] : [q('ayato'), e('ayato')]),
    'while .ayato.status.soukaikanka > 20 && f() < ' + Math.round(duration * 60) + ' { ayato attack; }',
    e('nahida'), e('kuki'),
    'let second_skill_end = f() + 180;', 'while !.ayato.skill.ready && f() < second_skill_end && f() < ' + Math.round(duration * 60) + ' { ayato attack; }',
    'if .ayato.skill.ready { ayato skill; while .ayato.status.soukaikanka > 20 && f() < ' + Math.round(duration * 60) + ' { ayato attack; } }',
  ])
  if (t.id === 'keqing-aggravate') return loop(t, duration, variant ? 16 : 15, [
    'if f() < 60 && .keqing.skill.ready { keqing skill, skill; }', ...nahida,
    ...(variant ? [oz, kazuha, q('kazuha')] : [kazuha, q('kazuha'), oz]),
    'if .keqing.skill.ready { keqing skill; ' + q('keqing') + ' keqing skill; } else { ' + q('keqing') + ' }',
    'keqing attack, charge; keqing attack, charge; keqing attack, charge;',
    kazuha, oz,
    'if .keqing.skill.ready { keqing skill, skill; }',
    'keqing attack, charge; keqing attack, charge; keqing attack, charge;',
  ])
  return loop(t, duration, variant ? 21 : 20, [
    ...(variant ? [e('nilou', 'skill:4'), e('aetherdendro'), q('aetherdendro')]
      : [q('aetherdendro'), e('aetherdendro'), e('nilou', 'skill:4')]),
    q('collei'), e('collei'), ...(variant ? [] : [q('nilou')]), e('barbara'),
    'let bloom_end = f() + 300;',
    'while f() < bloom_end && f() < ' + Math.round(duration * 60) + ' { barbara attack:3, dash; }',
    e('aetherdendro'), e('collei'), q('barbara'), 'barbara attack:3, dash;',
  ], e('aetherdendro') + '\n' + e('collei') + '\nbarbara attack:3, dash;')
}
export function communityRotationPlans ({ names = [], duration = 120, cons = {} } = {}) {
  if (names.length !== 4 || new Set(names).size !== 4 || names.some(n => !toGcsimChar(n)) ||
    !Number.isFinite(duration) || duration < 10 || duration > 300) return []
  const t = COMMUNITY_TEAMS.find(t => t.names.every(n => names.includes(n)))
  if (!t) return []
  return [0, 1].map(variant => ({ body: body(t, duration, variant), main: t.main, duration,
    order: t.names.filter(n => n !== t.main).concat(t.main), source: '米游社整队候选 · ' + t.label + ' · ' + variant,
    text: t.text + '；按真实能量和冷却执行，变体' + (variant + 1), matchCount: 4, presetId: t.presetId,
    communityTeam: t.id, variant, sourceRefs: [{ platform: 'miyoushe', url: t.source, postId: t.postId }],
  }))
}
