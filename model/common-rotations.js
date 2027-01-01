/** 常见整队专项轴。只做四人精确匹配；不外借跨角色状态机到三人替换队。
 * 所有增益/产球/水滴/命座由引擎结算，新旧候选同预算实跑，参考轴不等于最优轴。
 */
import { toGcsimChar } from './config.js'

export const COMMON_TEAMS = Object.freeze([
  { id: 'rational', presetId: 'team-03', label: '雷国', names: ['雷电将军', '行秋', '班尼特', '香菱'], main: '雷电将军', source: 'https://keqingmains.com/raiden/' },
  { id: 'raiden-hyper', presetId: 'team-04', label: '雷九万班', names: ['雷电将军', '九条裟罗', '枫原万叶', '班尼特'], main: '雷电将军', source: 'https://keqingmains.com/raiden/' },
  { id: 'international', presetId: 'team-18', label: '万达国际', names: ['达达利亚', '枫原万叶', '香菱', '班尼特'], main: '达达利亚', source: 'https://keqingmains.com/tartaglia/' },
  { id: 'neuv-furina', presetId: 'common-neuv-furina', label: '百万伏特', names: ['那维莱特', '芙宁娜', '枫原万叶', '白术'], main: '那维莱特', source: 'https://keqingmains.com/q/neuvillette-quickguide/' },
  { id: 'ffxx', presetId: 'team-11', label: '赫鲁晓夫', names: ['魈', '珐露珊', '闲云', '芙宁娜'], main: '魈', source: 'https://keqingmains.com/q/xiao-quickguide/' },
  { id: 'ayaka-freeze', presetId: 'team-05', label: '神鹤万心', names: ['神里绫华', '申鹤', '枫原万叶', '珊瑚宫心海'], main: '神里绫华', source: 'https://keqingmains.com/q/ayaka-quickguide/' },
  { id: 'hutao-double-hydro', presetId: 'team-01', label: '胡行夜钟', names: ['胡桃', '行秋', '夜兰', '钟离'], main: '胡桃', source: 'https://keqingmains.com/q/hu-tao-quickguide/' },
  { id: 'alhaitham-quickbloom', presetId: 'team-07', label: '海草行久', names: ['艾尔海森', '纳西妲', '行秋', '久岐忍'], main: '艾尔海森', source: 'https://keqingmains.com/q/nahida-quickguide/' },
])

const skill = (id, actions = 'skill') => 'if .' + id + '.skill.ready { ' + id + ' ' + actions + '; }'
const burst = id => 'if .' + id + '.burst.ready { ' + id + ' burst; }'
const repeat = (line, n) => Array(n).fill(line).join('\n')
const kazuhaE = skill('kazuha', 'skill[hold=1], high_plunge')
const faruzanE = skill('faruzan', 'skill, aim')
const funnel = [skill('bennett'), 'xiangling attack;', 'wait(12);'].join('\n')

function raidenCombo (normalOnly) {
  const combo = normalOnly ? repeat('raiden attack:4, dash;', 4)
    : repeat('raiden attack:3, charge, dash;', 3) + '\nraiden attack, charge;'
  return 'if .raiden.burst.ready {\nraiden burst;\n' + combo + '\n} else {\n' + skill('raiden') + '\nraiden attack:4;\n}'
}

function cycle (active, duration, seconds, lines, tail = 'wait(1);') {
  const end = Math.round(duration * 60)
  return ['active ' + active + ';', 'while f() < ' + end + ' {',
    'let cycle_end = f() + ' + Math.round(seconds * 60) + ';', ...lines,
    'while f() < cycle_end && f() < ' + end + ' {', tail, '}', '}'].join('\n')
}

function buildBody (id, duration, variant) {
  switch (id) {
    case 'rational': return cycle('raiden', duration, 21, [
      skill('raiden'), skill('xingqiu'), burst('xingqiu'), 'xingqiu attack;', skill('xingqiu'),
      burst('bennett'), 'bennett attack;', skill('bennett'),
      burst('xiangling'), skill('xiangling'), 'xiangling attack;', raidenCombo(variant === 0),
    ], funnel)
    case 'raiden-hyper': return cycle('raiden', duration, 21, [
      skill('raiden'), kazuhaE, skill('sara', 'skill, aim'),
      burst('bennett'), burst('kazuha'), burst('sara'), raidenCombo(variant === 0),
    ], skill('bennett') + '\n' + kazuhaE + '\nraiden attack;')
    case 'international': return cycle('tartaglia', duration, variant === 0 ? 23 : 25, [
      // 首轮开E挂强水；后续蓄力挂水，不在辅助阶段白白消耗近战冷却。
      'if f() < 60 { ' + skill('tartaglia') + ' } else { tartaglia aim; }',
      burst('bennett'), kazuhaE, burst('kazuha'), 'kazuha attack;', burst('xiangling'), skill('xiangling'),
      burst('tartaglia'),
      'if !.tartaglia.status.tartagliamelee { let skill_deadline = f() + 120; while !.tartaglia.skill.ready && f() < skill_deadline && f() < ' + Math.round(duration * 60) + ' { wait(1); } if .tartaglia.skill.ready { tartaglia skill; } }',
      'let melee_end = f() + ' + (variant === 0 ? 420 : 480) + ';',
      'while f() < melee_end && .tartaglia.status.tartagliamelee { tartaglia attack:2, charge, dash; }',
      // 切人实际退出近战，不强行reset CD；班尼特E由香菱接球。
      funnel,
    ], funnel)
    case 'neuv-furina': return cycle('furina', duration, variant === 0 ? 25 : 28, [
      skill('furina'), burst('furina'),
      // 首轮那维E既产水滴也供后续水扩散，后轮有水滴才提前重击。
      'if .neuvillette.droplets >= 3 { neuvillette charge; }', skill('neuvillette'),
      burst('kazuha'), skill('baizhu'), burst('baizhu'), kazuhaE,
      burst('neuvillette'),
      'if .neuvillette.droplets >= 3 { neuvillette charge; }',
      'if .neuvillette.droplets >= 3 { neuvillette charge; }',
      kazuhaE,
      'if .neuvillette.droplets >= 3 { neuvillette charge; }',
      skill('neuvillette'),
      'if .neuvillette.droplets >= 3 { neuvillette charge; }',
    ], 'if .neuvillette.skill.ready { neuvillette skill; }\nif .neuvillette.droplets >= 3 { neuvillette charge; } else { neuvillette attack; }')
    case 'ffxx': return cycle('furina', duration, variant === 0 ? 22 : 24, [
      'if .faruzan.cons >= 6 { ' + burst('faruzan') + ' }',
      'if .faruzan.cons >= 2 && .faruzan.cons < 6 { ' + faruzanE + ' ' + burst('faruzan') + ' }',
      skill('furina'), burst('furina'), skill('xianyun', 'skill, high_plunge'), burst('xianyun'),
      'if .faruzan.cons < 2 { ' + faruzanE + ' ' + burst('faruzan') + ' }',
      skill('xiao'), skill('xiao'), 'if .xiao.cons >= 1 && .xiao.skill.ready { xiao skill; }', burst('xiao'),
      'let plunge_end = f() + ' + (variant === 0 ? 810 : 870) + ';',
      'while f() < plunge_end && (.xiao.status.xiaoburst > 12 || .xiao.status.xianyun-airborne-buff > 60) { xiao jump, high_plunge; if .xiao.cons >= 6 && .xiao.status.xiao-c6 { xiao skill; xiao skill; xiao skill; } }',
    ], faruzanE + '\nxiao attack;')
    case 'ayaka-freeze': return cycle('ayaka', duration, 21, [
      'ayaka dash;', kazuhaE, burst('kazuha'), skill('shenhe'),
      'if .shenhe.cons >= 1 && .shenhe.skill.ready { shenhe skill; }', burst('shenhe'), skill('kokomi'),
      // 心海直接接绫华，保留讨龙接力；E后冲刺普攻满足冰附魔和雾切叠层。
      ...(variant === 0 ? ['ayaka dash, attack;', burst('ayaka'), skill('ayaka')]
        : [skill('ayaka'), 'ayaka dash, attack;', burst('ayaka')]),
      repeat('ayaka attack:2, charge;', variant === 0 ? 2 : 3),
      skill('shenhe'), kazuhaE, 'ayaka dash, attack:2, charge;',
    ], skill('ayaka') + '\nayaka dash, attack:2, charge;')
    case 'hutao-double-hydro': return cycle('zhongli', duration, variant === 0 ? 21 : 22, [
      skill('zhongli', 'skill[hold=1]'), skill('xingqiu'), burst('xingqiu'), 'xingqiu attack;', skill('xingqiu'),
      skill('yelan'), 'if .yelan.cons >= 1 && .yelan.skill.ready { yelan skill; }', burst('yelan'),
      'if .yelan.cons >= 6 { yelan attack:4; }', 'yelan attack;',
      'if .hutao.skill.ready {', 'hutao skill;',
      // 不在E未就绪时排队九次物理重击；Q提前到附魔末尾，避免吃不到生命转攻。
      'if .hutao.cons >= 1 {', repeat('hutao attack:2, charge, dash;', variant === 0 ? 8 : 9),
      '} else {', repeat('hutao attack, charge, jump;', variant === 0 ? 7 : 8), '}',
      burst('hutao'), '}',
    ], 'if .yelan.skill.ready { yelan skill; }\nxingqiu attack;')
    case 'alhaitham-quickbloom': return cycle('nahida', duration, variant === 0 ? 22 : 24, [
      skill('nahida'), burst('nahida'), skill('xingqiu'), burst('xingqiu'), 'xingqiu attack;', skill('xingqiu'),
      skill('kuki'), 'kuki attack;',
      'if .alhaitham.burst.ready {', 'alhaitham burst;',
      repeat('alhaitham attack:3, dash;', 3), 'alhaitham attack:2;',
      skill('alhaitham'), repeat('alhaitham attack:3, dash;', 2),
      'alhaitham attack, charge;', repeat('alhaitham attack:3, dash;', variant === 0 ? 3 : 4),
      '} else {', skill('alhaitham'), 'alhaitham attack, charge;', repeat('alhaitham attack:3, dash;', 3), '}',
    ], skill('kuki') + '\n' + skill('nahida') + '\nalhaitham attack:3;')
    default: return null
  }
}

/** 专项候选保留原固定队presetId；新增队也标记4/4，不能用缺成员的旧轴替代。 */
export function commonRotationPlans ({ names = [], duration = 120, cons = {} } = {}) {
  const ids = names.map(toGcsimChar)
  if (ids.length !== 4 || new Set(ids).size !== 4 || ids.some(id => !id) || !Number.isFinite(duration) || duration < 10 || duration > 300) return []
  const team = COMMON_TEAMS.find(t => t.names.every(n => ids.includes(toGcsimChar(n))))
  if (!team) return []
  return [0, 1].map(variant => ({
    body: buildBody(team.id, duration, variant), duration, main: team.main, order: [...team.names],
    matchCount: 4, presetId: team.presetId, commonTeam: team.id, variant,
    source: '常见队专项轴 ' + team.label + '·' + (variant + 1),
    text: team.label + '：' + ROTATION_TEXT[team.id] + '；' + (variant === 0 ? '紧凑循环' : '连段/窗口变体') + '，按真实能量与冷却执行',
    sourceRefs: [team.source],
  }))
}

const ROTATION_TEXT = {
  rational: '雷电E → 行秋EQA（祭礼重置才补E）→ 班尼特QAE → 香菱QEA → 雷电Q普攻/重击 → 班E香菱接球',
  'raiden-hyper': '雷电E → 万叶长E下落 → 九条E蓄力 → 班Q → 万叶Q → 九条Q → 雷电Q连段 → 补球',
  international: '首轮公子E／续轮蓄力挂水 → 班Q → 万叶长E下落Q → 香菱QE → 公子远程QE近战 → 班E香菱接球',
  'neuv-furina': '芙EQ → 那维有水滴才提前重击、E → 万Q → 白EQ → 万E下落 → 那维Q重击 → 中途补扩散、E产水滴',
  ffxx: '珐六命先Q／二至五命先E蓄力Q → 芙EQ → 闲云E下落Q → 低命珐补E蓄力Q → 魈EEQ跳跃下落',
  'ayaka-freeze': '绫华冲刺挂冰 → 万叶E下落Q → 申鹤EQ → 心海E → 绫华冲刺普攻QE／E冲刺普攻Q重击 → 申鹤补E、万叶补扩散',
  'hutao-double-hydro': '钟离长E → 行秋EQA（重置才补E）→ 夜兰EQA → 胡桃E普攻重击（零命跳取消／一命冲刺取消）Q收尾',
  'alhaitham-quickbloom': '纳西妲EQ → 行秋EQA（重置才补E）→ 久岐忍EA → 海森Q普攻 → E补镜 → 普攻重击补镜 → 普攻输出',
}
