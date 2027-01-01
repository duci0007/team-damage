/**
 * 命座动作候选：只加入会改变按键顺序或资源循环的命座分支。
 * 只改动作，不注入属性、能量、冷却或圣遗物；其余纯数值命座交给 gcsim 状态机。
 */
import { toGcsimChar } from './config.js'
import { canonicalCharacterName } from './character-mechanisms.js'

const articleUrl = id => 'https://www.miyoushe.com/ys/article/' + id
const ref = (postId, title) => Object.freeze({
  platform: 'miyoushe',
  postId: String(postId),
  title,
  url: articleUrl(postId),
  evidence: '公开正文已取回；用于角色命座动作分支或队伍手法参考，不承诺四人轴逐字复现。',
})
const repeat = (line, n) => Array.from({ length: n }, () => line)

export const CONSTELLATION_SOURCES = Object.freeze({
  胡桃: Object.freeze([
    ref(66091717, '胡桃手法以及抽取建议'),
    ref(37394551, '【手法攻略（上）】胡桃绫华配队手法详解！有配队不会玩？教你！'),
    ref(59107634, '【V5.1攻略】雪霁梅香——胡桃攻略'),
  ]),
  优菈: Object.freeze([ref(73507796, '【月之五攻略】「优菈」的全面解析攻略')]),
  荒泷一斗: Object.freeze([ref(64629743, '【V5.6攻略】「荒泷一斗」的全面解析攻略')]),
  魈: Object.freeze([ref(72123451, '珐露珊培养攻略：风系主C的专属增幅核心')]),
  夜兰: Object.freeze([
    ref(35481836, '夜兰配队及输出手法'),
    ref(78879694, '原神全角色攻略大百科 第九章（七七 夜兰 申鹤 白术 闲云)'),
  ]),
  芙宁娜: Object.freeze([
    ref(78459313, '【7.0攻略征集】芙宁娜角色攻略'),
    ref(79352727, '【V7.2】芙宁娜 角色攻略'),
    ref(79312107, '主C芙宁娜绕不开的阵容——下落蒸芙入门攻略'),
  ]),
  阿蕾奇诺: Object.freeze([
    ref(77357111, '【V7.0攻略】仆人「阿蕾奇诺」的全面解析攻略'),
    ref(69802464, '原神角色深度测评：阿蕾奇诺篇'),
  ]),
  恰斯卡: Object.freeze([
    ref(79704912, '【V7.2攻略】「恰斯卡」的全面解析攻略'),
    ref(59528994, '【月光】恰斯卡 全面解析 | 武器/配队/手法/命座等'),
  ]),
  瓦雷莎: Object.freeze([
    ref(79762168, '【V7.2攻略】「瓦雷莎」的全面解析攻略'),
    ref(78276980, '原神瓦雷莎体系研究：雷系下落主C的养成与配队全解析'),
  ]),
  甘雨: Object.freeze([ref(76199849, '原神（冰系主C&冰后台）角色攻略：甘雨篇')]),
  菲林斯: Object.freeze([ref(78019612, '【7.0攻略】菲林斯角色攻略')]),
  兹白: Object.freeze([
    ref(79765249, '兹白一般输出手法(战技穿插4普攻)'),
    ref(79767862, '【V7.2】原神 · 兹白角色养成完全手册'),
  ]),
  申鹤: Object.freeze([ref(78879694, '原神全角色攻略大百科 第九章（七七 夜兰 申鹤 白术 闲云)')]),
})

const carryRules = {
  胡桃: ({ cons }) => cons >= 1 ? [{
    id: 'c1-dash',
    minCons: 1,
    text: '胡桃一命：A重冲刺取消后摇（对照零命跳取消）',
    lines: [
      'if .hutao.skill.ready { hutao skill; }',
      ...repeat('if .hutao.cons >= 1 { hutao attack, charge, dash; } else { hutao attack, charge, jump; }', 9),
      'if .hutao.burst.ready { hutao burst; }',
    ],
  }] : [],
  优菈: ({ cons }) => cons >= 2 ? [{
    id: 'c2-hold-e-first',
    minCons: 2,
    text: '优菈二命以上：Q→长E→A4→E→A5（对照零/一命Q→A4→长E→A5）',
    lines: [
      'if .eula.burst.ready { eula burst; }',
      'if .eula.cons >= 2 {',
      '  if .eula.skill.ready { eula skill[hold=1]; }',
      '  eula attack:4;',
      '  if .eula.skill.ready { eula skill; }',
      '  eula attack:5;',
      '} else {',
      '  eula attack:4;',
      '  if .eula.skill.ready { eula skill[hold=1]; }',
      '  eula attack:5;',
      '}',
    ],
  }] : [],
  荒泷一斗: ({ cons }) => cons >= 1 ? [{
    id: 'c1-shorter-normals',
    minCons: 1,
    text: '荒泷一斗一命以上：Q→E→2A后接连续重击（对照零命Q→E→4A）',
    lines: [
      'if .itto.burst.ready { itto burst; }',
      'if .itto.skill.ready { itto skill; }',
      'if .itto.cons >= 1 { itto attack:2; } else { itto attack:4; }',
      'itto charge;',
      ...repeat('itto attack, charge;', 4),
    ],
  }] : [],
  魈: ({ cons }) => cons >= 6 ? [{
    id: 'c6-plunge-skill',
    minCons: 6,
    text: '魈六命：Q后每次高空下落触发对群双段时连打三次免冷却E',
    lines: [
      'if .xiao.skill.ready { xiao skill; }',
      'if .xiao.skill.ready { xiao skill; }',
      'if .xiao.skill.ready { xiao skill; }',
      'if .xiao.burst.ready { xiao burst; }',
      ...repeat([
        'if .xiao.status.xiaoburst > 12 || .xiao.status.xianyun-airborne-buff > 60 {',
        '  xiao jump, high_plunge;',
        '  if .xiao.status.xiao-c6 { xiao skill; xiao skill; xiao skill; }',
        '} else { xiao attack; }',
      ].join('\n'), 8),
    ],
  }] : cons >= 1 ? [{
    id: 'c1-three-skill',
    minCons: 1,
    maxCons: 5,
    text: '魈一命至五命：Q前使用第三段E储球',
    lines: [
      'if .xiao.skill.ready { xiao skill; }',
      'if .xiao.skill.ready { xiao skill; }',
      'if .xiao.skill.ready { xiao skill; }',
      'if .xiao.burst.ready { xiao burst; }',
      ...repeat('if .xiao.status.xiaoburst > 12 || .xiao.status.xianyun-airborne-buff > 60 { xiao jump, high_plunge; } else { xiao attack; }', 10),
    ],
  }] : [],
  夜兰: ({ cons }) => cons >= 1 ? [{
    id: 'c1-double-e',
    minCons: 1,
    text: '夜兰一命以上：双E起手；六命Q后四段普攻倾泻五发破局矢',
    lines: [
      'if .yelan.skill.ready { yelan skill; }',
      'if .yelan.skill.ready { yelan skill; }',
      'if .yelan.burst.ready { yelan burst; }',
      'if .yelan.cons >= 6 { yelan attack:4; } else { yelan attack, attack, attack, attack, attack, attack; }',
    ],
  }] : [],
  芙宁娜: ({ cons }) => cons >= 6 ? [{
    id: 'c6-six-attacks',
    minCons: 6,
    text: '芙宁娜六命：E/Q后连续六次强化普攻耗尽六层',
    lines: [
      'if .furina.skill.ready { furina skill; }',
      'if .furina.burst.ready { furina burst; }',
      'furina attack:6;',
    ],
  }] : [],
  阿蕾奇诺: ({ cons }) => cons >= 6 ? [{
    id: 'c6-refresh-e',
    minCons: 6,
    text: '阿蕾奇诺六命：重击收契→Q回血刷新E→再E收契→5A闪连段',
    lines: [
      'if .arlecchino.skill.ready { arlecchino skill; }',
      'arlecchino charge;',
      'if .arlecchino.burst.ready { arlecchino burst; }',
      'if .arlecchino.skill.ready { arlecchino skill; }',
      'arlecchino charge;',
      ...repeat('arlecchino attack:5, dash;', 4),
    ],
  }] : [],
  恰斯卡: ({ cons }) => cons >= 6 ? [{
    id: 'c6-six-volleys',
    minCons: 6,
    text: '恰斯卡六命：E后六轮重击（满蓄与秒蓄由引擎按C6状态交替）',
    lines: [
      'if .chasca.skill.ready { chasca skill; }',
      'chasca aim:6;',
      'if .chasca.burst.ready { chasca burst; }',
    ],
  }] : [],
  瓦雷莎: ({ cons }) => cons >= 6 ? [{
    id: 'c6-opener-q',
    minCons: 6,
    text: '瓦雷莎六命：先Q起手，再E下落循环接超·大招',
    lines: [
      'if .varesa.burst.ready { varesa burst; }',
      ...repeat([
        'if .varesa.skill.ready { varesa skill, attack, high_plunge[collision=1]; } else { varesa charge, high_plunge[collision=1]; }',
        'if .varesa.status.apex-drive && .varesa.burst.ready { varesa burst; }',
      ].join('\n'), 8),
    ],
  }] : [],
  甘雨: ({ cons }) => cons >= 6 ? [{
    id: 'c6-free-aim',
    minCons: 6,
    text: '甘雨六命：E后先打一发免蓄力霜华矢，再Q与蓄力循环',
    lines: [
      'if .ganyu.skill.ready { ganyu skill; }',
      'if .ganyu.burst.ready { ganyu burst; }',
      'ganyu aim:5;',
    ],
  }] : [],
  菲林斯: ({ cons }) => cons >= 1 ? [{
    id: 'c1-third-special-q',
    minCons: 1,
    text: '菲林斯一命：四秒短E循环多打一轮特殊战技接特殊大招',
    lines: [
      'if .flins.skill.ready { flins skill; }',
      'if .flins.skill.ready { flins skill; }',
      'flins attack:4, dash, attack:2;',
      'if .flins.status.thunderous-symphony && .flins.burst.ready { flins burst; }',
      'if .flins.skill.ready { flins skill; }',
      'flins attack:4, dash, attack:2;',
      'if .flins.status.thunderous-symphony && .flins.burst.ready { flins burst; }',
      'flins attack:4, dash, attack:2;',
    ],
  }] : [],
  兹白: ({ cons }) => cons >= 1 ? [{
    id: 'c1-double-stride',
    minCons: 1,
    text: '兹白一命：E后立即倾泻一次灵驹飞踏，再接4A/特殊E与Q',
    lines: [
      'if .zibai.skill.ready { zibai skill; }',
      'if .zibai.radiance >= 70 && .zibai.skill.ready { zibai skill; }',
      'if .zibai.burst.ready { zibai burst; }',
      'if .zibai.radiance >= 70 && .zibai.skill.ready { zibai skill; }',
      ...repeat([
        'zibai attack:4;',
        'if .zibai.radiance >= 70 && .zibai.skill.ready { zibai skill; }',
      ].join('\n'), 3),
      'if .zibai.burst.ready { zibai burst; }',
    ],
  }] : [],
}

function normalizeCons (cons = {}) {
  const out = {}
  for (const [name, value] of Object.entries(cons || {})) {
    const canonical = canonicalCharacterName(name) || name
    const n = Math.max(0, Math.min(6, Math.trunc(Number(value) || 0)))
    if (n) out[canonical] = n
  }
  return out
}

function mergeRefs (...groups) {
  const seen = new Set(), out = []
  for (const list of groups) for (const r of list || []) {
    const key = (r.platform || '') + ':' + (r.postId || r.url || '')
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({ ...r })
  }
  return out
}

const consSources = name => Array.isArray(CONSTELLATION_SOURCES[name]) ? CONSTELLATION_SOURCES[name] : []

function addSupportVariants (seed, cons) {
  const phases = seed.rotationPhases.map(p => ({ ...p, lines: [...p.lines] }))
  const changed = new Set()
  for (const phase of phases) {
    if (phase.owner === seed.main || !phase.lines?.length) continue
    const c = cons[phase.owner] || 0
    if (!c) continue
    const lines = phase.lines
    if (phase.owner === '夜兰') {
      const skillIndexes = lines.map((line, i) => /\byelan\s+skill\b/.test(line) ? i : -1).filter(i => i >= 0)
      if (c >= 1 && skillIndexes.length === 1) {
        lines.splice(skillIndexes[0] + 1, 0, 'if .yelan.skill.ready { yelan skill; }')
        changed.add('夜兰')
      }
      if (c >= 6 && !lines.some(line => /\byelan\s+attack\b/.test(line))) {
        const burstIndex = lines.findIndex(line => /\byelan\s+burst\b/.test(line))
        if (burstIndex >= 0) {
          lines.splice(burstIndex + 1, 0, 'yelan attack:4;')
          changed.add('夜兰')
        }
      }
    }
    if (phase.owner === '芙宁娜' && c >= 6 && !lines.some(line => /\bfurina\s+attack\b/.test(line))) {
      const burstIndex = lines.findIndex(line => /\bfurina\s+burst\b/.test(line))
      if (burstIndex >= 0) lines.splice(burstIndex + 1, 0, 'furina attack:6;')
      else lines.push('furina attack:6;')
      changed.add('芙宁娜')
    }
    if (phase.owner === '申鹤' && c >= 1) {
      const skillIndexes = lines.map((line, i) => /\bshenhe\s+skill\b/.test(line) ? i : -1).filter(i => i >= 0)
      if (skillIndexes.length === 1) {
        lines.splice(skillIndexes[0] + 1, 0, 'if .shenhe.skill.ready { shenhe skill; }')
        changed.add('申鹤')
      }
    }
  }
  if (!changed.size) return null
  return {
    ...seed,
    id: seed.id + '-cons-support',
    variantOf: seed.id,
    rotationPhases: phases,
    sourceRefs: mergeRefs(seed.sourceRefs, ...[...changed].map(consSources)),
    constellationSupport: [...changed],
  }
}

/**
 * 为已登记的分段队生成实际命座对应的动作变体。
 * 只用于已有 rotationPhases 的预设；未命中命座时返回空数组，保持旧候选池完全不变。
 */
export function phaseVariantsForSeed (seed, cons = {}) {
  if (!seed?.rotationPhases?.length || !seed.main) return []
  const normalized = normalizeCons(cons)
  if (!Object.keys(normalized).length) return []
  const mainCons = normalized[seed.main] || 0
  const out = []
  if (mainCons) {
    const ruleSet = carryRules[seed.main]
    const mainId = toGcsimChar(seed.main)
    const existingCarry = seed.rotationPhases.find(p => p.owner === seed.main && p.stage === 'carry')
    const alreadyBranchesCons = existingCarry?.lines?.some(line => new RegExp('\\.' + mainId + '\\.cons\\b').test(line))
    for (const rule of ruleSet ? ruleSet({ cons: mainCons, seed }) : []) {
      if (mainCons < rule.minCons || (rule.maxCons != null && mainCons > rule.maxCons)) continue
      if (alreadyBranchesCons) continue
      const phases = seed.rotationPhases.map(p => ({ ...p, lines: [...p.lines] }))
      const index = phases.findIndex(p => p.owner === seed.main && p.stage === 'carry')
      if (index < 0) continue
      phases[index] = { ...phases[index], lines: [...rule.lines], text: rule.text || phases[index].text }
      out.push({
        ...seed,
        id: seed.id + '-cons-' + rule.id,
        variantOf: seed.id,
        rotationPhases: phases,
        sourceRefs: mergeRefs(seed.sourceRefs, consSources(seed.main)),
        constellationVariant: {
          character: seed.main,
          id: rule.id,
          minCons: rule.minCons,
          maxCons: rule.maxCons ?? null,
        },
      })
    }
  }
  const support = addSupportVariants(seed, normalized)
  if (support) out.push(support)
  return out
}

/** 只供测试/文档核对哪些角色存在会改变按键顺序的命座分支。 */
export const CONSTELLATION_CARRY_ROSTER = Object.freeze(Object.keys(carryRules))
