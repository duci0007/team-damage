/** 第二轮米游社可读文字队伍候选；动作仍按引擎实际冷却、能量与状态执行。 */
import { toGcsimChar } from './config.js'

const source = id => 'https://www.miyoushe.com/ys/article/' + id
const ref = id => ({ platform: 'miyoushe', url: source(id), postId: id })
const team = (id, label, names, main, sources, text, presetId) => {
  const refs = sources.map(ref)
  return Object.freeze({ id, presetId: presetId || 'community-more-' + id, label,
    names: Object.freeze(names.split(' ')), main, postId: refs[0].postId, source: refs[0].url,
    sourceRefs: Object.freeze(refs), text })
}

export const MORE_COMMUNITY_TEAMS = Object.freeze([
  team('wanderer-nicole-durin', '散珐杜尼',
    '流浪者 珐露珊 杜林 尼可', '流浪者', ['75343150'],
    '尼可E → 杜林Q/E → 珐露珊E蓄力Q → 流浪者重击E → 普通攻击或AA重击连段 → 状态末Q'),
  team('mavuika-xilonen-citlali-bennett', '玛茜希班',
    '玛薇卡 茜特菈莉 希诺宁 班尼特', '玛薇卡', ['75777287'], '玛薇卡E → 班尼特EQA → 希诺宁EAA → 茜特菈莉EQA → 玛薇卡E/Q接驰轮车重击落剑', 'team-19'),
  team('mavuika-xilonen-citlali-nicole', '玛茜希尼',
    '玛薇卡 茜特菈莉 希诺宁 尼可', '玛薇卡', ['75777287', '75825599'],
    '玛薇卡E → 尼可E → 希诺宁EAA → 茜特菈莉EQA → 玛薇卡Q接驰轮车重击落剑'),
  team('varesa-chevreuse-bennett-iansan', '瓦伊夏班',
    '瓦雷莎 夏沃蕾 班尼特 伊安珊', '瓦雷莎', ['78788958', '79762419'],
    '班尼特E → 伊安珊EAQ → 夏沃蕾Q长E → 班尼特Q → 瓦雷莎EAA下落 → 强化下落接特殊Q循环', 'team-25'),
  team('varesa-chevreuse-mavuika-iansan', '瓦玛夏伊',
    '瓦雷莎 夏沃蕾 玛薇卡 伊安珊', '瓦雷莎', ['78276980', '79762419'],
    '玛薇卡E/后台火 → 夏沃蕾长E → 伊安珊EAQ → 瓦雷莎EAA下落接特殊Q循环', 'team-23'),
  team('chasca-furina-bennett-xiangling', '恰芙班香',
    '恰斯卡 芙宁娜 班尼特 香菱', '恰斯卡', ['59528994'],
    '芙宁娜EQ → 班尼特EQ → 香菱EQ → 恰斯卡E四炮Q'),
  team('chasca-furina-bennett-shenhe', '恰芙班鹤',
    '恰斯卡 芙宁娜 班尼特 申鹤', '恰斯卡', ['59528994'],
    '芙宁娜EQ → 申鹤长EQ → 班尼特EQ → 恰斯卡E四炮Q'),
  team('mualani-xiangling-kazuha-zhongli', '玛香万钟',
    '玛拉妮 香菱 枫原万叶 钟离', '玛拉妮', ['57106271'],
    '钟离长E → 玛拉妮A挂水 → 香菱E → 万叶EQ扩水染火 → 玛拉妮E三层撕咬Q'),
  team('ganyu-xilonen-xiangling-bennett', '甘希香班',
    '甘雨 希诺宁 香菱 班尼特', '甘雨', ['58505550', '76199849'],
    '甘雨E挂冰 → 香菱E → 希诺宁EQ停顿AA双结晶 → 班尼特EQ → 香菱Q → 甘雨EQ蓄力箭'),
  team('ganyu-mona-venti-diona', '莫甘娜温',
    '甘雨 莫娜 温迪 迪奥娜', '甘雨', ['39448470'],
    '迪奥娜长E → 甘雨Q → 温迪Q短E冲刺 → 莫娜QE → 甘雨E蓄力箭3至4箭', 'classic-079'),
  team('kinich-emilie-nicole-durin', '基艾尼杜',
    '基尼奇 艾梅莉埃 尼可 杜林', '基尼奇', ['75825599', '79705115'],
    '艾梅莉埃EQ → 尼可E → 杜林Q/E → 基尼奇E接Q环绕射击 → 满夜魂贯鳞炮循环'),
  team('cyno-nahida-xingqiu-kuki', '赛纳行久',
    '赛诺 纳西妲 行秋 久岐忍', '赛诺', ['29896869', '77313883'],
    '纳西妲EQ → 行秋EQAEA → 久岐忍EAQ → 赛诺EQ接4A技能与5A技能QTE循环', 'classic-028'),
  team('arlecchino-fischl-chevreuse-nicole', '仆皇夏尼',
    '阿蕾奇诺 菲谢尔 夏沃蕾 尼可', '阿蕾奇诺', ['76808300', '75825599'],
    '阿蕾奇诺E → 尼可E → 菲谢尔E/Q交替 → 夏沃蕾EQ → 阿蕾奇诺重击收契 → 3A闪或5A闪连段'),
  team('arlecchino-yelan-kazuha-bennett', '仆夜万班',
    '阿蕾奇诺 夜兰 枫原万叶 班尼特', '阿蕾奇诺', ['69719753', '52162192'],
    '阿蕾奇诺E → 夜兰EQ → 万叶Q染水 → 班尼特EQ清水挂火 → 万叶短E扩火 → 阿蕾奇诺重击收契接5A1Z'),
  team('tighnari-yaemiko-nahida-zhongli', '提八纳钟',
    '提纳里 八重神子 纳西妲 钟离', '提纳里', ['69262619', '76738712'],
    '钟离长E → 纳西妲EQ → 八重神子EEEQ → 提纳里E三次二段蓄力Q', 'team-16'),
])

const e = (id, action = 'skill') => 'if .' + id + '.skill.ready { ' + id + ' ' + action + '; }'
const q = id => 'if .' + id + '.burst.ready { ' + id + ' burst; }'
const kazuha = ['kazuha skill[hold=1], high_plunge;']
const bennettOpen = ['bennett attack, skill;', q('bennett')]
const furinaOpen = [e('furina'), q('furina')]
const nahidaOpen = [e('nahida'), q('nahida')]
const xingqiuOpen = [e('xingqiu'), q('xingqiu'), 'xingqiu attack;', e('xingqiu')]
const yelanOpen = [e('yelan'), 'if .yelan.cons >= 1 && .yelan.skill.ready { yelan skill; }', q('yelan'),
  'if .yelan.cons >= 6 { yelan attack:4; }', 'yelan attack;']

function loop (t, duration, seconds, lines, tail = 'wait(1);') {
  const end = Math.round(duration * 60)
  const first = t.names.find(n => n !== t.main)
  return ['active ' + toGcsimChar(first) + ';', 'while f() < ' + end + ' {',
    'let rotation_end = f() + ' + Math.round(seconds * 60) + ';', ...lines,
    'while f() < rotation_end && f() < ' + end + ' {', tail, '}', '}'].join('\n')
}

function wanderer (t, duration, variant) {
  const end = Math.round(duration * 60)
  const lines = [e('nicole'), e('durin'), q('durin'),
    'if .faruzan.skill.ready { faruzan skill, aim; }', q('faruzan')]
  if (variant) lines.push(q('nicole'))
  lines.push('if .wanderer.skill.ready {', '  wanderer charge;', '  wanderer skill;',
    '  let wind_end = f() + 600;',
    '  while .wanderer.status.windfavored-state && f() < wind_end && f() < rotation_end && f() < ' + end + ' {',
    variant ? '    wanderer attack:2, charge;' : '    wanderer attack:3;',
    '  }', '  if .wanderer.burst.ready { wanderer burst; }', '}')
  return loop(t, duration, variant ? 21 : 20, lines)
}

function mavuikaBurst (variant) {
  const lines = ['if .mavuika.burst.ready {']
  if (variant === 0) {
    lines.push('  mavuika burst;', '  mavuika charge, charge[final=1];')
    for (let i = 0; i < 4; i++) lines.push('  mavuika dash[charge_cancel=1, travel=6], charge' +
      (i === 3 ? '[hold=40]' : '') + ', charge[final=1];')
  } else {
    lines.push('  if .mavuika.skill.cd == 0 { mavuika skill[hold=1], dash; }', '  mavuika burst;',
      '  mavuika charge:2, charge[hold=40], charge[final=1];')
    for (let i = 0; i < 4; i++) lines.push('  while !.mavuika.dash.ready { wait(1); }',
      '  if .mavuika.status.mavuika-burst || .mavuika.nightsoul.points > 13 { mavuika ' +
      (i ? 'dash[charge_cancel=1, travel=6], ' : '') + 'charge, charge[final=1]; }')
  }
  lines.push('} else {', '  if .mavuika.skill.cd == 0 { mavuika skill; }', '}')
  return lines
}

function mavuika (t, duration, variant) {
  const nicole = t.id.endsWith('-nicole')
  const lines = [e('mavuika')]
  if (nicole) {
    lines.push(e('nicole'))
    if (variant) lines.push(q('nicole'))
    lines.push('if .xilonen.skill.ready { xilonen skill, attack:2; }',
      e('citlali'), q('citlali'), 'citlali attack;',
      variant ? 'wait(60);' : 'wait(20);')
  } else {
    lines.push('bennett attack;', e('bennett'), q('bennett'),
      'if .xilonen.skill.ready { xilonen skill, attack:2; }',
      e('citlali'), q('citlali'), 'citlali attack;')
  }
  lines.push(...mavuikaBurst(variant))
  return loop(t, duration, variant ? 23 : 21, lines)
}

function varesa (t, duration, variant) {
  const lines = []
  if (t.id.includes('bennett')) {
    if (variant) {
      lines.push('bennett attack;', e('bennett'), q('bennett'),
        'if .chevreuse.burst.ready { chevreuse burst; }',
        'if .chevreuse.skill.ready { chevreuse skill[hold=1]; }',
        e('iansan', 'skill, attack'), q('iansan'))
    } else {
      lines.push(e('bennett'), e('iansan', 'skill, attack'), q('iansan'),
        q('chevreuse'), 'if .chevreuse.skill.ready { chevreuse skill[hold=1]; }', q('bennett'))
    }
  } else {
    lines.push(e('mavuika'))
    if (variant) lines.push(q('mavuika'))
    lines.push('if .chevreuse.skill.ready { chevreuse skill[hold=1]; }',
      e('iansan', 'skill, attack'), q('iansan'))
  }
  lines.push('if .varesa.cons >= 6 && .varesa.burst.ready { varesa burst; }')
  lines.push('let varesa_end = f() + ' + (variant ? 660 : 780) + ';',
    'while f() < varesa_end && f() < rotation_end && f() < ' + Math.round(duration * 60) + ' {',
    '  if .varesa.skill.ready { varesa skill, attack, high_plunge[collision=1]; }',
    '  else { varesa charge, high_plunge[collision=1]; }',
    '  if .varesa.energy >= 30 && .varesa.status.apex-drive { varesa burst; }',
    '}')
  return loop(t, duration, variant ? 21 : 20, lines)
}

function chasca (t, duration, variant) {
  const shenhe = t.names.includes('申鹤')
  const lines = [...furinaOpen]
  if (shenhe) {
    if (variant) lines.push(...bennettOpen, 'shenhe skill[hold=1];', q('shenhe'))
    else lines.push('shenhe skill[hold=1];', q('shenhe'), ...bennettOpen)
  } else {
    if (variant) lines.push(e('xiangling'), q('xiangling'), ...bennettOpen)
    else lines.push(...bennettOpen, e('xiangling'), q('xiangling'))
  }
  lines.push('if .chasca.skill.ready { chasca skill;',
    '  if .chasca.cons >= 6 { chasca aim:6; } else { chasca aim:4; }',
    '  if .chasca.burst.ready { chasca burst; }', '}')
  return loop(t, duration, variant ? 20 : 18, lines)
}

function mualani (t, duration, variant) {
  const end = Math.round(duration * 60)
  const lines = [e('zhongli', 'skill[hold=1]'), 'mualani attack;', e('xiangling'),
    ...kazuha, q('kazuha')]
  if (variant) lines.push(q('xiangling'))
  lines.push('if .mualani.skill.ready {', '  mualani skill;', '  let surf_end = f() + 540;',
    '  while .mualani.nightsoul.state && f() < surf_end && f() < rotation_end && f() < ' + end + ' {',
    '    if .mualani.momentum >= 3 { mualani attack; } else { mualani walk[f=4]; }',
    '  }', '}', q('mualani'))
  return loop(t, duration, variant ? 20 : 18, lines)
}

function ganyuXilonen (t, duration, variant) {
  const lines = [e('ganyu'), e('xiangling')]
  if (variant) {
    lines.push('if .xilonen.skill.ready { xilonen skill, attack:2; }', q('xilonen'))
  } else {
    lines.push('if .xilonen.skill.ready { xilonen skill;',
      '  if .xilonen.burst.ready { xilonen burst; }',
      '  xilonen attack:2;', '}')
  }
  lines.push('bennett attack;', e('bennett'), q('bennett'), q('xiangling'),
    e('ganyu'), q('ganyu'), 'ganyu aim:' + (variant ? 4 : 3) + ';')
  return loop(t, duration, variant ? 24 : 21, lines)
}

function ganyuFreeze (t, duration, variant) {
  const lines = [e('diona', 'skill[hold=1]'), q('diona'), q('ganyu'), q('venti'),
    e('venti'), 'venti dash;', q('mona'), e('mona'),
    e('ganyu'), 'ganyu aim:' + (variant ? 4 : 3) + ';']
  return loop(t, duration, variant ? 24 : 21, lines)
}

function kinich (t, duration, variant) {
  const end = Math.round(duration * 60)
  const lines = [e('emilie'), q('emilie'), e('nicole')]
  if (variant) {
    lines.push(q('nicole'))
    lines.push(e('durin'), q('durin'))
  } else {
    lines.push(q('durin'), e('durin'))
  }
  lines.push('if .kinich.skill.ready {', '  kinich skill;',
    variant ? q('kinich') : '',
    '  let hunt_end = f() + 600;',
    '  while .kinich.nightsoul.state && f() < hunt_end && f() < rotation_end && f() < ' + end + ' {',
    '    if .kinich.nightsoul.points >= 20 { kinich skill[hold=1]; } else { kinich attack[direction=1]; }',
    '  }',
    variant ? '' : '  if .kinich.burst.ready { kinich burst; }', '}')
  return loop(t, duration, variant ? 20 : 18, lines.filter(Boolean))
}

function cyno (t, duration, variant) {
  const end = Math.round(duration * 60)
  const lines = [...nahidaOpen, ...xingqiuOpen, e('kuki'), 'kuki attack;', q('kuki')]
  lines.push(e('cyno'))
  lines.push('if .cyno.burst.ready { cyno burst;')
  if (variant) {
    lines.push('  cyno attack:4;', '  if .cyno.skill.ready { cyno skill; }',
      '  cyno attack:5;', '  if .cyno.skill.ready { cyno skill; }',
      '  cyno attack:5;', '  if .cyno.skill.ready { cyno skill; }',
      '  cyno attack:5;', '  if .cyno.skill.ready { cyno skill; }')
  } else {
    lines.push('  let qte_end = f() + 900;',
      '  while f() < qte_end && f() < rotation_end && f() < ' + end + ' {',
      '    if .cyno.status.cyno-a1 && .cyno.skill.ready { cyno skill; } else { cyno attack:2; }',
      '  }')
  }
  lines.push('}')
  return loop(t, duration, variant ? 20 : 18, lines)
}

function arlecchinoVape (t, duration, variant) {
  const lines = [e('arlecchino'), ...yelanOpen]
  if (variant) {
    lines.push(q('kazuha'), ...bennettOpen, ...kazuha)
  } else {
    lines.push(...kazuha, q('kazuha'), ...bennettOpen)
  }
  lines.push('arlecchino charge;')
  if (variant === 2) {
    lines.push('if .arlecchino.burst.ready { arlecchino burst; }',
      'if .arlecchino.skill.ready { arlecchino skill; }',
      'arlecchino charge;')
    for (let i = 0; i < 4; i++) lines.push('arlecchino attack:5, dash;')
    return loop(t, duration, 21, lines)
  }
  const combos = variant ? 4 : 3
  for (let i = 0; i < combos; i++) lines.push('arlecchino attack:5, charge;')
  lines.push(q('arlecchino'))
  return loop(t, duration, variant ? 22 : 20, lines)
}

function arlecchinoOverload (t, duration, variant) {
  const lines = [e('arlecchino'), e('nicole'),
    'if .fischl.skill.ready { fischl skill; } else { if .fischl.burst.ready { fischl burst; } }']
  if (variant) lines.push(q('chevreuse'), 'if .chevreuse.skill.ready { chevreuse skill[hold=1]; }')
  else lines.push('if .chevreuse.skill.ready { chevreuse skill[hold=1]; }', q('chevreuse'))
  lines.push('wait(18);', 'arlecchino charge;')
  if (variant === 2) {
    lines.push('if .arlecchino.burst.ready { arlecchino burst; }',
      'if .arlecchino.skill.ready { arlecchino skill; }',
      'arlecchino charge;')
    for (let i = 0; i < 4; i++) lines.push('arlecchino attack:5, dash;')
  } else if (variant) {
    for (let i = 0; i < 4; i++) lines.push('if f() < rotation_end { arlecchino attack:5, dash; }')
  } else {
    for (let i = 0; i < 6; i++) lines.push('if f() < rotation_end { arlecchino attack:3, dash; }')
  }
  return loop(t, duration, variant ? 17 : 16, lines)
}

function tighnari (t, duration, variant) {
  const lines = [
    e('zhongli', 'skill[hold=1]'), ...nahidaOpen,
    e('yaemiko'), e('yaemiko'), e('yaemiko'), q('yaemiko'),
  ]
  if (variant) {
    lines.push('if .tighnari.skill.ready { tighnari skill, aim:2; }',
      q('tighnari'), 'tighnari aim;')
  } else {
    lines.push('if .tighnari.skill.ready { tighnari skill, aim:3; }', q('tighnari'))
  }
  return loop(t, duration, variant ? 17 : 15, lines)
}

function body (t, duration, variant) {
  if (t.id === 'wanderer-nicole-durin') return wanderer(t, duration, variant)
  if (t.id.startsWith('mavuika-')) return mavuika(t, duration, variant)
  if (t.id.startsWith('varesa-')) return varesa(t, duration, variant)
  if (t.id.startsWith('chasca-')) return chasca(t, duration, variant)
  if (t.id === 'mualani-xiangling-kazuha-zhongli') return mualani(t, duration, variant)
  if (t.id === 'ganyu-xilonen-xiangling-bennett') return ganyuXilonen(t, duration, variant)
  if (t.id === 'ganyu-mona-venti-diona') return ganyuFreeze(t, duration, variant)
  if (t.id === 'kinich-emilie-nicole-durin') return kinich(t, duration, variant)
  if (t.id === 'cyno-nahida-xingqiu-kuki') return cyno(t, duration, variant)
  if (t.id === 'arlecchino-yelan-kazuha-bennett') return arlecchinoVape(t, duration, variant)
  if (t.id === 'arlecchino-fischl-chevreuse-nicole') return arlecchinoOverload(t, duration, variant)
  if (t.id === 'tighnari-yaemiko-nahida-zhongli') return tighnari(t, duration, variant)
  return ''
}

export function moreCommunityRotationPlans ({ names = [], duration = 120, cons = {} } = {}) {
  if (names.length !== 4 || new Set(names).size !== 4 || names.some(n => !toGcsimChar(n)) ||
    !Number.isFinite(duration) || duration < 10 || duration > 300) return []
  const t = MORE_COMMUNITY_TEAMS.find(t => t.names.every(n => names.includes(n)))
  if (!t) return []
  const variants = [0, 1]
  if (Number(cons['阿蕾奇诺'] || 0) >= 6 && (t.main === '阿蕾奇诺')) variants.push(2)
  return variants.map(variant => ({ body: body(t, duration, variant), main: t.main, duration,
    order: t.names.filter(n => n !== t.main).concat(t.main), source: '米游社补充整队候选 · ' + t.label + ' · ' + variant,
    text: t.text + '；按实际能量和冷却执行，变体' + (variant + 1), matchCount: 4, presetId: t.presetId,
    moreCommunityTeam: t.id, variant, sourceRefs: t.sourceRefs.map(r => ({ ...r })),
  }))
}
