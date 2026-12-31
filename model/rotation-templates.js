/**
 * 角色机制模板（按角色而非成型队伍）
 *
 * 来源：2026-12 对 gcsim 源码（internal/characters/*）与 KQM Sim Database
 * 近 990 条配置的统计。多数角色命座只在 gcsim 状态机内部加数值/加状态；
 * 真正会改变「动作序列」的机制主要是：
 *   · 瓦雷莎：E/重击 → high_plunge[collision=1]，apex-drive 且能量≥30 时 Q
 *   · 法尔伽：C0 与 C1+ 的特殊 E 段数不同（`if .varka.cons == 0`）；
 *             持有「狼的武功歌」时重击后追加一次 charge
 *   · 兹白：E 进月相后 4 次「N4 → E」，Q 就绪时在循环内插 Q N1
 *   · 丝柯克：E 后 A2→Q→A5D→A5D→A5D→A2CD→A5D→A2
 *   · 恰斯卡：aim:4 / aim:6 是射击次数；单次装填使用引擎默认 6 发
 *   · 甘雨（主C）：E→A5→Q（未就绪则续 A）→N1
 *
 * 模板只描述「该角色自己的动作块」，同队其他角色仍按各自默认手法拼入；
 * 命座/武器条件直接写进 gcsim 脚本（.char.cons / .char.weapon），
 * 由当前 UID 面板的状态机求值，因此同一模板可跨面板、跨命座复用；
 * 最终是否采用由 runGcsimAxis 的候选实跑按本 UID DPS 决定。
 */

import { rotationOf, roleOf } from './rotations.js'
import { toGcsimChar } from './config.js'
import { formatRotationDisplay } from './rotation-display.js'

const ROLE_RANK = { support: 0, sustain: 1, sub: 2, dps: 3 }

/** 每个模板：gcsim 角色 id、说明、动作块（数组，可 repeat） */
export const CHAR_TEMPLATES = {
  瓦雷莎: {
    gcsim: 'varesa',
    label: '瓦雷莎下落连段：E→普攻→高跳下落（E 冷却改重击→高跳下落），apex-drive 且能量≥30 时 Q',
    lines: [
      'if .varesa.skill.ready { varesa skill, attack, high_plunge[collision=1]; } else { varesa charge, high_plunge[collision=1]; }',
      'if .varesa.energy >= 30 && .varesa.status.apex-drive { varesa burst; }',
    ],
    repeat: 6,
  },
  法尔伽: {
    gcsim: 'varka',
    label: '法尔伽：E→普攻接特殊 E/重击；C0/C1+ 段数按 .varka.cons 分支，持狼的武功歌追加一次重击',
    lines: [
      'if .varka.skill.ready { varka skill; }',
      'if .varka.cons == 0 { varka attack:5, skill; } else { varka attack, skill; varka attack:4, skill; }',
      'varka attack:4, skill;',
      'varka attack, charge;',
      'varka attack, charge;',
      'if .varka.weapon == .keys.weapon.gestofthemightywolf { varka attack, charge; }',
    ],
  },
  兹白: {
    gcsim: 'zibai',
    label: '兹白月相：E 进状态后循环 N4/ Q N1 接 E（E 需 70 浮光，.skill.ready 自动门控；C1 多一次）',
    lines: [
      'if .zibai.skill.ready { zibai skill; }',
      'if .zibai.burst.ready { zibai burst, attack; } else { zibai attack:4; }',
      'if .zibai.skill.ready { zibai skill; }',
      'if .zibai.burst.ready { zibai burst, attack; } else { zibai attack:4; }',
      'if .zibai.skill.ready { zibai skill; }',
      'if .zibai.burst.ready { zibai burst, attack; } else { zibai attack:4; }',
      'if .zibai.skill.ready { zibai skill; }',
      'if .zibai.burst.ready { zibai burst, attack; } else { zibai attack:4; }',
      'if .zibai.cons >= 1 && .zibai.skill.ready { zibai skill; if .zibai.burst.ready { zibai burst, attack; } else { zibai attack:4; } }',
    ],
  },
  丝柯克: {
    gcsim: 'skirk',
    label: '丝柯克：E 后 A2→Q→A5D→A5D→A5D→A2CD→A5D→A2（七相一闪连段）',
    lines: [
      'if .skirk.skill.ready { skirk skill; }',
      'skirk attack:2;',
      'if .skirk.burst.ready { skirk burst; }',
      'skirk attack:5, dash;',
      'skirk attack:5, dash;',
      'skirk attack:5, dash;',
      'skirk attack:2, charge, dash;',
      'skirk attack:5, dash;',
      'skirk attack:2;',
    ],
  },
  恰斯卡: {
    gcsim: 'chasca',
    label: '恰斯卡染色弹：E 后 Q 就绪优先，六命瞄准 6 次，否则 4 次（每次默认装填 6 发）',
    lines: [
      'if .chasca.skill.ready { chasca skill; }',
      'if .chasca.burst.ready { chasca burst; }',
      'if .chasca.cons >= 6 { chasca aim:6; } else { chasca aim:4; }',
    ],
  },
  奥黛塔: {
    gcsim: 'odette',
    label: '奥黛塔：E 召舞偶→Q 进「汪洋梦」→6 秒内特殊 E（Adagio: Coda）收尾；舞偶在则重召刷新（E×2 → Q → E）',
    lines: [
      'if .odette.skill.cd == 0 { odette skill; }',
      'if .odette.burst.ready { odette burst; }',
      'if .odette.skill.cd == 0 { odette skill; }',
    ],
  },
  阿罗夏: {
    gcsim: 'alyosha',
    label: '阿罗夏：E 标记猎人印记（点按近距/长按远距）→ Q 隼猎场 14 秒协同；E→Q 铺场，Q 就绪优先',
    lines: [
      'if .alyosha.skill.cd == 0 { alyosha skill; }',
      'if .alyosha.burst.ready { alyosha burst; }',
    ],
  },
  薇斯纳: {
    gcsim: 'vesna',
    label: '薇斯纳：E 列装武装（18 秒）后普攻攒风羽/剑意，特殊 E 触发风刃连段（.vesna.essence/.vesna.armed）',
    lines: [
      'if .vesna.skill.cd == 0 { vesna skill; }',
      'vesna attack:4;',
      'if .vesna.armed && .vesna.essence >= 1 { vesna skill; }',
      'if .vesna.burst.ready { vesna burst; }',
      'vesna attack:4;',
    ],
  },
  沃雅妮莎: {
    gcsim: 'vodyanitsa',
    label: '沃雅妮莎：E 角笛→Q 降抗/治疗，E 冷却好就补角笛（.vodyanitsa.lead-vocal 叠层）',
    lines: [
      'if .vodyanitsa.skill.cd == 0 { vodyanitsa skill; }',
      'if .vodyanitsa.burst.ready { vodyanitsa burst; }',
    ],
  },
  桑多涅: {
    gcsim: 'sandrone',
    label: '桑多涅：E → 重击 → Q → 重击',
    lines: [
      'if .sandrone.skill.cd == 0 { sandrone skill; }',
      'sandrone charge[frames=181];',
      'if .sandrone.burst.ready { sandrone burst; }',
      'sandrone charge[frames=181];',
    ],
  },
  布伦妮: {
    gcsim: 'prune',
    label: '布伦妮：E 铃铛扩散（扩散后 6 秒内可切特殊 E 染色追击）；Q 诱巫饵铃 12 秒后台风伤',
    lines: [
      'if .prune.skill.cd == 0 { prune skill; }',
      'if .prune.skill.cd == 0 { prune skill; }',
      'if .prune.burst.ready { prune burst; }',
    ],
  },
  尼可: {
    gcsim: 'nicole',
    label: '尼可：E 虚己之赐 20 秒（攻击加成+护盾），不站场；Q 领域按需',
    lines: [
      'if .nicole.skill.cd == 0 { nicole skill; }',
      'if .nicole.burst.ready { nicole burst; }',
    ],
  },
  杜林: {
    gcsim: 'durin',
    label: '杜林：E 后直接 Q 进白龙形态 20 秒（火/草减抗 + 增伤领域），循环内 E 补层',
    lines: [
      'if .durin.skill.cd == 0 { durin skill; }',
      'if .durin.burst.ready { durin burst; }',
    ],
  },
  菲林斯: {
    gcsim: 'flins',
    label: '菲林斯：E 进入幽焰显迹 → E 北国枪阵 → Q 雷霆交响；Q 就绪优先、无 Q 则重击',
    lines: [
      'if .flins.skill.cd == 0 { flins skill; }',
      'if .flins.skill.cd == 0 { flins skill; }',
      'flins attack;',
      'if .flins.burst.ready { flins burst; } else { flins charge; }',
    ],
  },

  玛薇卡: {
    gcsim: 'mavuika',
    // 战意与冷却都由引擎判定。Q 未就绪时点按 E 补后台伤害，不在车外排队重击。
    label: '玛薇卡：Q 就绪时长 E 冲刺接 Q，驰轮车重击落剑五轮；否则点按 E 维持焚曜之环',
    lines: [
      'if .mavuika.burst.ready {',
      '  if .mavuika.skill.cd == 0 { mavuika skill[hold=1], dash; }',
      '  mavuika burst;',
      '  mavuika charge, charge[final=1];',
      '  mavuika dash[charge_cancel=1, travel=6], charge, charge[final=1];',
      '  mavuika dash[charge_cancel=1, travel=6], charge, charge[final=1];',
      '  mavuika dash[charge_cancel=1, travel=6], charge, charge[final=1];',
      '  mavuika dash[charge_cancel=1, travel=6], charge[hold=40], charge[final=1];',
      '} else {',
      '  if .mavuika.skill.cd == 0 { mavuika skill; }',
      '}',
    ],
  },
  茜特菈莉: {
    gcsim: 'citlali',
    label: '茜特菈莉：E 挂冰/防护（.citlali.nightsoul），Q 冰风暴 + 骷髅协同；E→Q 铺场',
    lines: [
      'if .citlali.skill.cd == 0 { citlali skill; }',
      'if .citlali.burst.ready { citlali burst; }',
    ],
  },
  爱可菲: {
    gcsim: 'escoffier',
    label: '爱可菲：E 布阵后台治疗/减抗（.escoffier.c2-count 等），Q 就绪优先',
    lines: [
      'if .escoffier.skill.cd == 0 { escoffier skill; }',
      'if .escoffier.burst.ready { escoffier burst; }',
    ],
  },
  伊安珊: {
    gcsim: 'iansan',
    label: '伊安珊：E 后点按普攻触发雷霆飞缒，Q 就绪增攻',
    lines: [
      'if .iansan.skill.ready { iansan skill, attack; }',
      'if .iansan.burst.ready { iansan burst; }',
    ],
  },
  梦见月瑞希: {
    gcsim: 'mizuki',
    label: '梦见月瑞希：E 入梦浮状态（扩散延长 2.5 秒），Q 召唤小貘；E 后普攻/重击输出',
    lines: [
      'if .mizuki.skill.cd == 0 { mizuki skill; }',
      'if .mizuki.burst.ready { mizuki burst; }',
    ],
  },
  蓝砚: {
    gcsim: 'lanyan',
    label: '蓝砚：E 护盾（可染色扩散，C4 护盾期全队+60 精通），Q 领域；E 冷却好就补盾',
    lines: [
      'if .lanyan.skill.cd == 0 { lanyan skill; }',
      'if .lanyan.burst.ready { lanyan burst; }',
    ],
  },
  欧洛伦: {
    gcsim: 'ororon',
    label: '欧洛伦：E 夜魂（后台感电增伤），Q 起跳落雷；E 先铺、Q 就绪优先',
    lines: [
      'if .ororon.skill.cd == 0 { ororon skill; }',
      'if .ororon.burst.ready { ororon burst; }',
    ],
  },
  希诺宁: {
    gcsim: 'xilonen',
    label: '希诺宁：E 后两段普攻，至少两枚转化采样时激活减抗，Q 就绪释放',
    lines: [
      'if .xilonen.skill.ready { xilonen skill, attack:2; }',
      'if .xilonen.burst.ready { xilonen burst; }',
    ],
  },
  玛拉妮: {
    gcsim: 'mualani',
    label: '玛拉妮：E 后移动叠浪势，满三层撕咬，夜魂结束后 Q 就绪释放',
    lines: [
      'if .mualani.skill.ready {',
      '  mualani skill;',
      '  while .mualani.nightsoul.state {',
      '    if .mualani.momentum >= 3 { mualani attack; } else { mualani walk[f=4]; }',
      '  }',
      '}',
      'if .mualani.burst.ready { mualani burst; }',
    ],
  },
  基尼奇: {
    gcsim: 'kinich',
    label: '基尼奇：E 钩索后环绕射击，满 20 夜魂发射贯鳞炮，结束后 Q 就绪释放',
    lines: [
      'if .kinich.skill.cd == 0 {',
      '  kinich skill;',
      '  while .kinich.nightsoul.state {',
      '    if .kinich.nightsoul.points >= 20 { kinich skill[hold=1]; } else { kinich attack[direction=1]; }',
      '  }',
      '}',
      'if .kinich.burst.ready { kinich burst; }',
    ],
  },
  卡齐娜: {
    gcsim: 'kachina',
    label: '卡齐娜：E 冲撞拾取结晶（.kachina 夜魂），Q 领域；E 冷却好就补，Q 就绪优先',
    lines: [
      'if .kachina.skill.cd == 0 { kachina skill; }',
      'if .kachina.burst.ready { kachina burst; }',
    ],
  },
  艾梅莉埃: {
    gcsim: 'emilie',
    label: '艾梅莉埃：E 柔灯之匣 22 秒后台草伤（燃烧升二阶段），Q 强化匣子；E 先铺，Q 就绪优先',
    lines: [
      'if .emilie.skill.cd == 0 { emilie skill; }',
      'if .emilie.burst.ready { emilie burst; }',
    ],
  },
  克洛琳德: {
    gcsim: 'clorinde',
    label: '克洛琳德：E 进夜巡（.clorinde-night-watch），普攻/重击输出，Q 就绪优先',
    lines: [
      'if .clorinde.skill.cd == 0 { clorinde skill; }',
      'if .clorinde.burst.ready { clorinde burst; }',
    ],
  },
  赛索斯: {
    gcsim: 'sethos',
    label: '赛索斯：E 强化蓄力（.sethos），Q 8 秒普攻；E→Q 铺场',
    lines: [
      'if .sethos.skill.cd == 0 { sethos skill; }',
      'if .sethos.burst.ready { sethos burst; }',
    ],
  },
  阿蕾奇诺: {
    gcsim: 'arlecchino',
    label: '阿蕾奇诺：E 血偿勒令 → 普攻输出，Q 收尾；E 冷却好就补，Q 就绪优先',
    lines: [
      'if .arlecchino.skill.cd == 0 { arlecchino skill; }',
      'if .arlecchino.burst.ready { arlecchino burst; }',
    ],
  },
  希格雯: {
    gcsim: 'sigewinne',
    label: '希格雯：E 弹跳泡泡持续治疗/水伤（.sigewinne），Q 大范围水伤',
    lines: [
      'if .sigewinne.skill.cd == 0 { sigewinne skill; }',
      'if .sigewinne.burst.ready { sigewinne burst; }',
    ],
  },
  千织: {
    gcsim: 'chiori',
    label: '千织：E 召唤唐人（自动攻击），Q 双刀；E 冷却好就补，Q 就绪优先',
    lines: [
      'if .chiori.skill.cd == 0 { chiori skill; }',
      'if .chiori.burst.ready { chiori burst; }',
    ],
  },
  闲云: {
    gcsim: 'xianyun',
    label: '闲云：E 升空（.xianyun.adeptal-assistance），Q 领域治疗，普攻触发下落增益',
    lines: [
      'if .xianyun.skill.cd == 0 { xianyun skill; }',
      'if .xianyun.burst.ready { xianyun burst; }',
    ],
  },
  伊法: {
    gcsim: 'ifa',
    label: '伊法：E 升空后点按三次援护射击，Q 就绪释放',
    lines: [
      // 夜魂期间再次点按 E 会主动结束飞行，此时 skill.ready 也为真。
      'if !.ifa.nightsoul.state && .ifa.skill.ready { ifa skill, attack:3; }',
      'if .ifa.burst.ready { ifa burst; }',
    ],
  },
  布伦妮: {
    gcsim: 'prune',
    label: '布伦妮：E 铃铛扩散（6 秒内可切特殊 E 染色追击），Q 诱巫饵铃 12 秒',
    lines: [
      'if .prune.skill.cd == 0 { prune skill; }',
      'if .prune.skill.cd == 0 { prune skill; }',
      'if .prune.burst.ready { prune burst; }',
    ],
  },
  杜林: {
    gcsim: 'durin',
    label: '杜林：E 后 Q 进白龙形态 20 秒（火/草减抗 + 增伤领域），E 冷却好补层',
    lines: [
      'if .durin.skill.cd == 0 { durin skill; }',
      'if .durin.burst.ready { durin burst; }',
    ],
  },
  尼可: {
    gcsim: 'nicole',
    label: '尼可：E 虚己之赐 20 秒（攻击加成 + 护盾），不站场',
    lines: [
      'if .nicole.skill.cd == 0 { nicole skill; }',
      'if .nicole.burst.ready { nicole burst; }',
    ],
  },
  瓦列里: {
    gcsim: 'valeriy',
    label: '瓦列里：E 得 40 冲击势能、0.8 秒内普攻自动变臼炮直射（.valeriy.momentum/.directive）→ Q 弹幕',
    lines: [
      'if .valeriy.skill.cd == 0 { valeriy skill, attack; }',
      'if .valeriy.burst.ready { valeriy burst; }',
    ],
  },
  莉奈娅: {
    gcsim: 'linnea',
    label: '莉奈娅：E 连按 4 次（.linnea 重召）召露米 25 秒，Q 治疗/减岩抗',
    lines: [
      'if .linnea.skill.ready { linnea skill; linnea skill; linnea skill; linnea skill; }',
      'if .linnea.burst.ready { linnea burst; }',
    ],
  },
  洛恩: {
    gcsim: 'lohen',
    label: '洛恩：E 无妄之击（Masterstroke 13 秒，普攻/重击转冰），Q 爆发',
    lines: [
      'if .lohen.skill.cd == 0 { lohen skill; }',
      'if .lohen.burst.ready { lohen burst; }',
    ],
  },
  叶洛亚: {
    gcsim: 'illuga',
    label: '叶洛亚：E 点按/长按（.illuga hold），Q 领域 20 秒精通转月结晶增伤',
    lines: [
      'if .illuga.skill.cd == 0 { illuga skill; }',
      'if .illuga.burst.ready { illuga burst; }',
    ],
  },
  哥伦比娅: {
    gcsim: 'columbina',
    label: '哥伦比娅：E 领域 25 秒（.columbina.gravity 重力叠层），Q 月域增伤',
    lines: [
      'if .columbina.skill.cd == 0 { columbina skill; }',
      'if .columbina.burst.ready { columbina burst; }',
    ],
  },
  雅珂达: {
    gcsim: 'jahoda',
    label: '雅珂达：E 状态机（.jahoda），Q 增益，E 冷却好就补',
    lines: [
      'if .jahoda.skill.cd == 0 { jahoda skill; }',
      'if .jahoda.burst.ready { jahoda burst; }',
    ],
  },
  奈芙尔: {
    gcsim: 'nefer',
    label: '奈芙尔：E 影舞 9 秒，重击（.nefer.hold）转幻戏，Q 就绪优先',
    lines: [
      'if .nefer.skill.cd == 0 { nefer skill; }',
      'if .nefer.burst.ready { nefer burst; }',
    ],
  },
  爱诺: {
    gcsim: 'aino',
    label: '爱诺：E 后 Q 启动后台水弹 14 秒，E 冷却好补',
    lines: [
      'if .aino.skill.cd == 0 { aino skill; }',
      'if .aino.burst.ready { aino burst; }',
    ],
  },
  菈乌玛: {
    gcsim: 'lauma',
    label: '菈乌玛：E 领域 15 秒挂草/降抗（绽放转月绽放），Q 增伤 15 秒',
    lines: [
      'if .lauma.skill.cd == 0 { lauma skill; }',
      'if .lauma.burst.ready { lauma burst; }',
    ],
  },
  伊涅芙: {
    gcsim: 'ineffa',
    label: '伊涅芙：E 护盾 + Birgitta 20 秒后台雷，Q 能量 15 秒；E 冷却好就补',
    lines: [
      'if .ineffa.skill.cd == 0 { ineffa skill; }',
      'if .ineffa.burst.ready { ineffa burst; }',
    ],
  },
  塔利雅: {
    gcsim: 'dahlia',
    label: '塔利雅：E 护盾（.dahlia short_hold），Q 圣眷护盾 12 秒',
    lines: [
      'if .dahlia.skill.cd == 0 { dahlia skill; }',
      'if .dahlia.burst.ready { dahlia burst; }',
    ],
  },
  甘雨: {
    gcsim: 'ganyu',
    label: '甘雨主C：E→A5→Q（未就绪继续瞄准）→N1（C6 E 后自动免费二段瞄准）',
    lines: [
      'if .ganyu.skill.ready { ganyu skill; }',
      'ganyu aim:5;',
      'if .ganyu.burst.ready { ganyu burst; } else { ganyu aim; }',
      'ganyu attack;',
    ],
  },
}

function splitActions (text) {
  return String(text || '').split(/[,，+]/).map(s => s.trim()).filter(Boolean)
}

/** 把默认手法动作转成带 .ready 门控的 gcsim 行（用于非模板队友） */
export function supportPlan (name, names, actionToGcsim) {
  const g = toGcsimChar(name)
  if (!g) return { lines: [], text: '' }
  const actions = []
  // E 和依赖它的追击必须一起通过就绪判断；冷却时不打普通白字。
  if (g === 'iansan' || g === 'xilonen' || g === 'ifa') {
    const tpl = CHAR_TEMPLATES[name]
    if (tpl) return { lines: [...tpl.lines], text: tpl.label }
  }
  const r = rotationOf(name, names)
  const lines = []
  const emit = (token, optional = false) => {
    const mapped = actionToGcsim(token, g)
    if (!mapped) return
    const acts = String(mapped).split(',').map(s => s.trim()).filter(Boolean)
    if (!acts.length) return
    const shown = formatRotationDisplay(token).replace('普攻', 'A')
    actions.push(optional ? '（可补' + shown + '）' : shown)
    const first = acts[0]
    if (/^burst/i.test(first)) lines.push(`if .${g}.burst.ready { ${g} ${acts.join(', ')}; }`)
    else if (acts.every(a => /^skill/i.test(a))) lines.push(`if .${g}.skill.ready { ${g} ${acts.join(', ')}; }`)
    else lines.push(`${g} ${acts.join(', ')};`)
  }
  const open = splitActions(r.open)
  for (const a of open) emit(a)
  if (r.burst === 'start' && !open.some(a => /^Q$/i.test(a))) emit('Q')
  // 非主C后台位：把循环动作（如砂糖/伊涅芙的 E）也带上
  if (r.loop && r.loop !== r.open && r.role !== 'dps') {
    for (const token of splitActions(r.loop)) emit(token, true)
  }
  return { lines, text: lines.length ? name + actions.join('') : '' }
}

/**
 * 为当前队伍生成角色模板候选。
 * 每个模板角色一个候选（优先放到末尾，buff 角按 role 排在前面）；
 * 模板内命座/武器分支由 gcsim 状态机按当前 UID 面板求值。
 *
 * @param {Object} o
 * @param {string[]} o.names    中文角色名
 * @param {number} o.durationSec 轴长（秒）
 * @param {Function} o.actionToGcsim 动作翻译（由 axis-gcsim 传入，避免循环依赖）
 * @returns {Array<{main:string, source:string, text:string, body:string}>}
 */
export function buildTemplateCandidates ({ names = [], durationSec = 120, actionToGcsim }) {
  const templates = names.filter(n => CHAR_TEMPLATES[n])
  if (!templates.length || typeof actionToGcsim !== 'function') return []
  const frames = Math.max(1, Math.round((Number(durationSec) > 0 ? Number(durationSec) : 120) * 60))
  const out = []
  for (const tplName of templates) {
    const tpl = CHAR_TEMPLATES[tplName]
    const tplG = toGcsimChar(tplName)
    if (!tplG) continue
    const others = names
      .filter(n => n !== tplName)
      .slice()
      .sort((a, b) => (ROLE_RANK[roleOf(a)] ?? 2) - (ROLE_RANK[roleOf(b)] ?? 2))
    const firstG = others.length ? toGcsimChar(others[0]) : tplG
    const lines = [`active ${firstG};`, `while f() < ${frames} {`]
    const sequence = []
    for (const n of others) {
      const support = supportPlan(n, names, actionToGcsim)
      for (const line of support.lines) lines.push('  ' + line)
      if (support.text) sequence.push(support.text)
    }
    sequence.push(tpl.label)
    const block = []
    for (let i = 0; i < (tpl.repeat || 1); i++) block.push(...tpl.lines)
    for (const line of block) lines.push(`  ${line}`)
    lines.push('  wait(1);', '}')
    out.push({
      main: tplName,
      source: `角色模板 ${tplName}`,
      text: sequence.join(' → ') + (others.length ? '（队友技能就绪时施放）' : ''),
      body: lines.join('\n'),
    })
  }
  return out
}

// 梦浮退场即结束。把留场窗口作为动作的一部分，避免把纯辅助队误排成瞬切队。
export function dreamPlans (names, duration, actionToGcsim, seconds = 10, useQ = true) {
  const driver = '梦见月瑞希'
  if (!names.includes(driver) || names.length !== 4 || duration < 60) return []
  const perm = a => a.length ? a.flatMap(n => perm(a.filter(x => x !== n)).map(t => [n, ...t])) : [[]]
  return perm(names).map(order => {
    const lines = ['active ' + toGcsimChar(order[0]) + ';', 'while f() < ' + Math.round(duration * 60) + ' {']
    const text = []
    for (const name of order) {
      if (name === driver) {
        if (useQ) lines.push('if .mizuki.burst.ready { mizuki burst; }')
        lines.push('if .mizuki.skill.ready { mizuki skill; wait(' + seconds * 60 + '); }')
        text.push(name + (useQ ? 'QE' : 'E') + '留场' + seconds + '秒')
      } else {
        const support = supportPlan(name, names, actionToGcsim)
        lines.push(...support.lines)
        if (support.text) text.push(support.text)
      }
    }
    lines.push('wait(1);', '}')
    return { order, body: lines.join('\n'), text: text.join(' → ') + '（技能就绪释放）', source: '梦浮留场' }
  })
}
