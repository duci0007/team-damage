// 以真实附着事件定时。伤害帧不一定通过 ICD；融化归属以引擎 amp 为准。
export function meltSample (logs = [], duration = 120) {
  const hits = logs.filter(x => x.event === 'damage')
  const q = hits.filter(x => x.logs.abil === 'Sunfell Slice')
  const ca = hits.filter(x => x.logs.abil?.startsWith('Flamestrider Charged Attack'))
  const apps = logs.filter(x => x.event === 'element' && x.msg === 'application')
  const gaps = []
  for (const hit of q) {
    const next = apps.filter(x => x.logs.target === hit.logs.target && x.frame > hit.frame && x.frame <= hit.frame + 150)
    const fire = next.find(x => x.char_index === hit.char_index && x.logs.applied_ele === 'pyro' && x.logs.abil?.startsWith('Flamestrider Charged Attack'))
    const ice = next.find(x => x.logs.applied_ele === 'cryo')
    if (fire && ice && ice.frame > fire.frame && ice.logs.after?.some(a => a.startsWith('pyro:'))) {
      gaps.push(ice.frame - fire.frame)
    }
  }
  const melts = a => a.filter(x => x.logs.amp === 'melt').length
  return {
    bursts: q.length, qMelt: melts(q), charges: ca.length, caMelt: melts(ca),
    gap: gaps.sort((a,b) => a-b)[Math.floor(gaps.length/2)] || 0,
    tail: Math.max(0, duration - (hits.at(-1)?.frame || 0)/60),
  }
}

export function isMeltTeam (names) {
  return names.length === 4 && ['玛薇卡','班尼特','希诺宁','茜特菈莉'].every(n => names.includes(n))
}

export function meltPlan (duration, { ice = 'skill, burst, attack', pre = 'skill[hold=1], dash',
  delay = 0, travel = 6, cuts = 5, hold = 40, iceReady = false, pickup = true, guard = false,
  pattern = 'D'.repeat(cuts - 1), beforeQ = false, finishWait = 0 } = {}) {
  // 第一刀以后：D 冲刺接两段，S 冲刺接收尾，N 不冲刺直接接收尾，T 延迟冲刺。
  const actions = finishWait ? ['mavuika charge;', 'wait(' + finishWait + ');', 'mavuika charge[final=1];'] : ['mavuika charge, charge[final=1];']
  const dash = 'dash[charge_cancel=1, travel=' + travel + ']'
  const ready = 'while !.mavuika.dash.ready { wait(1); }'
  // 冲刺消耗 10 点；按 6 帧一次扣除预留行进消耗。爆发期间不扣夜魂。
  // 从静止直接收尾至少 50 + 45 帧；按 1.1 点/6 帧预留 18 点。
  const canFinish = '.mavuika.status.mavuika-burst || .mavuika.nightsoul.points > 18'
  const canDash = '.mavuika.status.mavuika-burst || .mavuika.nightsoul.points > ' + (10 + Math.ceil(0.9 * (Math.ceil(travel / 6) + 2)))
  for (const [i, mode] of [...pattern].entries()) {
    if (mode === 'N') {
      actions.push('wait(1);', 'if ' + canFinish + ' { mavuika charge[final=1]; }')
      continue
    }
    if (mode === 'T') actions.push('wait(17);')
    actions.push(ready)
    if (mode === 'S' || mode === 'T') {
      actions.push('if ' + canDash + ' { mavuika ' + dash + ', charge[final=1]; }')
      continue
    }
    const last = i === pattern.length - 1 && hold ? '[hold=' + hold + ']' : ''
    // 跳过整段而非跳跃后无条件续重击；夜魂耗尽时不让收尾变成物理重击。
    actions.push('if ' + canDash + ' {',
      '  mavuika ' + dash + ', charge;',
      '  if .mavuika.nightsoul.points > 0 { mavuika charge' + last + '; }',
      '  if .mavuika.nightsoul.points > 0 { mavuika charge[final=1]; }',
      '}')
  }
  const combo = [...pattern].map(k => ({ D: '双', S: '单', N: '直收', T: '延冲单' })[k]).join('→')
  const body = [
    beforeQ ? 'active bennett;' : 'active mavuika;', 'while f() < ' + Math.round(duration * 60) + ' {',
    !beforeQ && 'mavuika ' + pre + ';',
    'bennett attack;',
    'bennett skill;',
    guard > 0 && 'let deadline = f() + ' + guard + '; while !.bennett.burst.ready && f() < deadline { wait(1); }',
    guard !== false ? 'if .bennett.burst.ready { bennett burst; }' : 'bennett burst;',
    'xilonen skill, attack:2;', pickup && 'pick_up_crystallize("pyro");',
    iceReady ? ice.split(', ').map(a => a === 'burst' ? 'if .citlali.burst.ready { citlali burst; }' : 'citlali ' + a + ';').join('\n') : 'citlali ' + ice + ';', beforeQ ? 'mavuika skill[hold=1], charge, burst;' : 'mavuika burst;', delay && 'wait(' + delay + ');',
    ...actions, 'wait(1);', '}',
  ].filter(Boolean).join('\n')
  const text = [!beforeQ && '玛薇卡' + (pre === 'skill' ? '短E' : '长E冲刺'),
    '班尼特AE' + (guard !== false ? '最多等' + guard + '帧就绪Q' : 'Q'),
    '希诺宁EAA' + (pickup ? '拾火晶' : ''),
    '茜特菈莉' + ice.replace('skill','E').replace('burst','Q').replace('attack','A').replaceAll(', ','') + (iceReady ? '（Q就绪才放）' : ''),
    (beforeQ ? '玛薇卡长E重击Q' : '玛薇卡Q') + (delay ? '等' + delay + '帧' : '') + ' 首刀' + (finishWait ? '延后' + finishWait + '帧收尾' : '') + '→' + combo + '（冲刺' + travel + '帧' + (hold && pattern.endsWith('D') ? '，末段' + hold + '帧' : '') + '）'].filter(Boolean).join(' → ')
  return { body, text, source: '融化搜索' }
}

// KQM 单冰 C3F D C3F 和本地社区连招独立复验，不让低预算混合轴挤掉整个分支。
// 只构造动作，角色、面板、起始战意和冷却均沿用调用方的模拟环境。
export function meltReferencePlan (duration, { pickup = false, guide = false, wait = 54, hold = 32, normals = 2 } = {}) {
  const ben = guide ? ['bennett skill;', 'if .bennett.burst.ready { bennett burst; }'] : [
    'bennett attack, skill;',
    'let deadline = f() + 12;',
    'while !.bennett.burst.ready && f() < deadline { wait(1); }',
    'if .bennett.burst.ready { bennett burst; }',
  ]
  const xil = ['xilonen skill, attack:2;']
  if (pickup) xil.push('pick_up_crystallize("pyro");')
  const benFirst = !guide || pickup
  const actions = benFirst ? [...ben, ...xil] : [...xil, ...ben]
  const label = guide ? '班尼特E（Q就绪才放）' : '班尼特AE（Q最多等12帧）'
  const geo = '希诺宁EAA' + (pickup ? '拾火晶' : '')
  const text = benFirst ? [label, geo] : [geo, label]
  if (guide) {
    actions.unshift('mavuika skill;')
    text.unshift('玛薇卡短E')
    actions.push('citlali skill;', 'if .citlali.burst.ready { citlali burst; }')
    if (normals) actions.push('citlali attack;')
    actions.push(
      'mavuika burst, charge:3, charge[final=1];',
      'while !.mavuika.dash.ready { wait(1); }',
      'if .mavuika.status.mavuika-burst || .mavuika.nightsoul.points > 13 { mavuika dash[charge_cancel=1,travel=6], charge:3, charge[final=1]; }')
    text.push('茜特菈莉E（Q就绪才放）' + (normals ? 'A' : ''), '玛薇卡Q → 转3圈落剑 → 冲刺转3圈落剑')
  } else {
    actions.push('citlali skill;', 'let stop = f() + ' + wait + ';',
      'while !.citlali.burst.ready && f() < stop { wait(1); }',
      'if .citlali.burst.ready { citlali burst; }', 'citlali attack:' + normals + ';',
      'mavuika skill[hold=1], charge, burst;',
      'mavuika charge:2, charge[hold=' + hold + '], charge[final=1];')
    for (let i = 0; i < 4; i++) {
      const dash = i ? 'dash[charge_cancel=1,travel=6], ' : ''
      actions.push('while !.mavuika.dash.ready { wait(1); }',
        'if .mavuika.status.mavuika-burst || .mavuika.nightsoul.points > 13 { mavuika ' + dash + 'charge, charge[final=1]; }')
    }
    text.push('茜特菈莉E（Q最多等' + wait + '帧）普攻' + normals + '次',
      '玛薇卡长E重击Q → 转2圈延长' + hold + '帧落剑 → 直接重击落剑 → 冲刺重击落剑最多3次')
  }
  return {
    body: [guide ? 'active mavuika;' : 'active bennett;', 'while f() < ' + Math.round(duration * 60) + ' {',
      ...actions, 'wait(1);', '}'].join('\n'),
    text: text.join(' → '), source: guide ? '单冰攻略' : '社区融化',
  }
}

// 同一面板粗筛，原轴与各起手的优胜分支使用相同预算复验。
export async function searchMelt ({ duration, pickup, original, evaluate, iterations, warnings }) {
  const tried = new Map()
  const order = new Map()
  const scores = []
  const attempt = async (options, sample = true, build = meltPlan) => {
    const plan = build(duration, { pickup, ...options })
    if (tried.has(plan.body)) return await tried.get(plan.body)
    order.set(plan.body, order.size)
    // 并发提交时先占位，避免同一脚本被重复模拟；模拟失败也保留占位（与串行语义一致）。
    const job = (async () => {
      const result = await evaluate(plan.body, duration, 30, sample)
      const candidate = result && { ...plan, ...result, options }
      if (candidate) scores.push(candidate)
      return candidate
    })()
    tried.set(plan.body, job)
    const candidate = await job
    tried.set(plan.body, candidate)
    return candidate
  }
  await Promise.all([
    {}, { guard: 0 }, { guard: 12 }, { guard: 32 },
    { guard: 12, ice: 'skill, burst' }, { guard: 12, ice: 'skill, attack, burst' },
    { guard: 12, ice: 'burst, skill' }, { guard: 12, pre: 'skill' },
    { guard: 12, cuts: 4, hold: 0 }, { guard: 12, travel: 8 },
    ...[12, 32].flatMap(guard => ['skill, burst', 'skill, attack, burst'].map(ice => ({ guard, ice, iceReady: true, hold: 0 }))),
  ].map(options => attempt(options)))
  if (!scores.length) {
    warnings.push('混合连招候选均未跑通，保留原选轴结果')
    return original
  }
  // 同分沿用提交顺序，不能让进程/Promise 的完成先后决定复验名额。
  const byOrder = (a,b) => order.get(a.body) - order.get(b.body)
  const ranked = (a,b) => b.dps - a.dps || byOrder(a,b)
  // 每个起手有自己的冰风暴相位。延后只作对照，不强制等冰。
  for (const c of scores.slice().sort(ranked).slice(0, 2)) {
    const gap = c.sample?.gap
    const follow = []
    if (gap > 0 && gap <= 40) {
      follow.push({ ...c.options, delay: gap + 1 }, { ...c.options, delay: gap + 3 })
    }
    follow.push({ ...c.options, hold: 0 }, { ...c.options, travel: 10 })
    await Promise.all(follow.map(options => attempt(options)))
  }
  // EQ/EAQ 与班尼特等待窗口会改变后续挂冰相位，不让低预算初筛淘汰整个分支。
  // 同一轮的四个衔接点独立选择，不按融化数筛选。两种起手分别保留复验名额。
  const branches = scores.filter(c => c.options.iceReady && !c.options.delay && !c.options.travel).sort(byOrder)
  const controls = scores.slice().sort(ranked).slice(0, 2)
  const seeds = [controls[0].options,
    { beforeQ: true, guard: 12, iceReady: true, hold: 0, finishWait: 32 }]
  const promoted = []
  for (const seed of seeds) {
    const group = []
    const probe = async options => {
      const c = await attempt({ ...seed, ...options }, false)
      if (c && !group.includes(c)) group.push(c)
    }
    const masks = Array.from({ length: 16 }, (_, mask) => ({ pattern: Array.from({ length: 4 }, (_, i) => mask & (1 << i) ? 'S' : 'D').join(''), hold: 0 }))
    await Promise.all([...masks, { pattern: 'NTNN', hold: 0 }].map(probe))
    for (const c of group.sort(ranked).slice(0, 2)) {
      const { pattern } = c.options
      if (!pattern) continue
      const tails = []
      for (const tail of ['', 'D', 'S']) {
        tails.push({ pattern: tail ? pattern + tail : pattern.slice(0, -1), hold: 0 })
      }
      tails.push({ pattern, hold: 0, finishWait: seed.beforeQ ? 0 : 32 })
      await Promise.all(tails.map(probe))
    }
    promoted.push(...group.sort(ranked).slice(0, 2))
    const hybrid = group.find(c => /D/.test(c.options.pattern) && /S/.test(c.options.pattern))
    if (hybrid) promoted.push(hybrid)
  }
  const references = await Promise.all([
    { guide: true, normals: 0 }, { guide: true, normals: 1 },
    {}, { wait: 72 }, { wait: 36 }, { hold: 40 }, { normals: 1 },
  ].map(options => attempt(options, false, meltReferencePlan)))
  // 固定保留 54/32 社区对照，不能因 30 次初筛的暴击波动把它淘汰。
  const control = references.find(c => c && !Object.keys(c.options).length)
  if (control) promoted.push(control)
  for (const guide of [true, false]) {
    const group = references.filter(c => c && c !== control && !!c.options.guide === guide).sort(ranked)
    if (group.length) promoted.push(group[0])
  }
  const pool = [original, ...controls, ...branches, ...promoted].filter(Boolean)
  const finalists = [...new Map(pool.map(c => [c.body, c])).values()]
  if (original) finalists[0] = original // 同体时保留原始来源和展示信息
  const budget = Math.max(100, Math.min(500, Number(iterations) || 100))
  const verified = (await Promise.all(finalists.map(async c => {
    const result = await evaluate(c.body, duration, budget, false)
    return result && { ...c, ...result }
  }))).filter(Boolean)
  if (!verified.length) {
    warnings.push('混合连招复验失败，保留初筛结果')
    return original || scores.slice().sort(byOrder)[0]
  }
  // 原轴在复验列表中排首位；复验同分保留原轴，与串行语义一致。
  const best = verified.sort((a,b) => b.dps - a.dps)[0]
  warnings.push('混合连招搜索：' + scores.length + '/' + tried.size + ' 条有效，复验 ' + budget + ' 次：' +
    verified.map(c => c.source + (c.options ? '（' + c.text + '）' : '') + ' ' + Math.round(c.dps) + ' DPS').join('；'))
  return best
}
