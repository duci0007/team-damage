import { toGcsimChar, toGcsimWeapon } from './config.js'

const reactions = { 奈芙尔: '月绽放', 菲林斯: '月感电', 兹白: '月结晶' }
const hydro = new Set(['哥伦比娅', '爱诺', '妮露', '芙宁娜', '夜兰', '行秋', '莫娜', '珊瑚宫心海', '芭芭拉', '坎蒂丝', '达达利亚', '神里绫人', '那维莱特', '希格雯', '玛拉妮', '塔利雅'])
export const isHydro = m => m.elem === 'hydro' || hydro.has(m.name)
const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
const q = id => 'if .' + id + '.burst.ready { ' + id + ' burst; }'
const sucroseQ = 'sucrose skill; if .sucrose.burst.ready { sucrose burst; } else { sucrose attack:2; }'

function support (id, opts) {
  // CD只差少量帧时允许预排队；执行仍由引擎等待就绪，不清空CD或额外发能量。
  const ready = opts.buffer ? 'cd <= ' + opts.buffer : 'ready'
  const e = actions => 'if .' + id + '.skill.' + ready + ' { ' + id + ' ' + actions + '; }'
  // 两条舞步都以E结束生成水环；圣显叠层、丰穰条件及冷却由模拟器处理。
  if (id === 'nilou') {
    const steps = opts.dance ? 'skill, attack:2, skill' : 'skill, skill, skill, skill'
    return e(steps) + (opts.nilouQ ? ' ' + q(id) : '')
  }
  if (id === 'zhongli') return e('skill[hold=1]')
  if (id === 'chiori' && opts.recast) return (opts.chioriQ ? q(id) + ' ' : '') + e('skill, skill')
  if (id === 'albedo' && opts.flower) return e('skill')
  if (id === 'linnea') return e(opts.crush ? 'skill:4' : 'skill') + (opts.heal === false ? '' : ' ' + q(id))
  if (id === 'illuga' && opts.hold) return opts.burstFirst?.includes(id) ? q(id) + ' ' + e('skill[hold=1]') : e('skill[hold=1]') + ' ' + q(id)
  if (id === 'gorou') return (opts.gorouQE ? q(id) + ' ' + e('skill') : e('skill') + ' ' + q(id)) + (opts.gorouNA ? ' gorou attack;' : '')
  if (id === 'nahida' && opts.mark) return e('skill')
  if (id === 'sucrose') return 'if .sucrose.skill.ready { ' + (opts.absorb ? sucroseQ : 'sucrose skill, attack;') + ' }'
  if (id === 'xilonen') return e('skill, attack:2')
  if (id === 'furina' && opts.skipQ) return e('skill')
  if (id === 'furina' && opts.hits) return q(id) + ' ' + e('skill, attack:' + opts.hits)
  if (id === 'lauma' && opts.dew) {
    // 上一发幻戏可能在换人期间扣草露，必须等切到菈乌玛且E转好后再判定。
    const wait = opts.buffer ? 'while .lauma.skill.cd > 0 { wait(1); } ' : ''
    return 'if .lauma.skill.' + ready + ' { lauma swap; ' + wait + 'if .dew >= ' + opts.dew + ' { lauma skill[hold=1]; } else { lauma skill; } } ' + q(id)
  }
  return opts.burstFirst?.includes(id) ? q(id) + ' ' + e('skill') : e('skill') + ' ' + q(id)
}

// 形态外普通E冷却结束不等于能释放灵驹飞踏。
const zibaiE = 'if .zibai.radiance >= 70 && .zibai.skill.ready { zibai skill; } '
const n4e = 'zibai attack:4; ' + zibaiE
function finishers (id) {
  if (id === 'nefer') return [3, 4, 5].map(n => 'nefer skill; nefer charge:' + n + '; ' + q(id)).concat('nefer skill; ' + q(id) + ' nefer charge:4;')
  if (id === 'flins') return [2, 3, 4].map(n => 'flins skill, skill; flins attack:' + n + '; ' + q(id) + ' flins attack:4, skill; ' + q(id) + ' flins attack:4, dash, attack:2;')
  return [3, 4, 5].map(n => 'zibai skill; ' + n4e + q(id) + ' ' + n4e.repeat(n - 1))
}

// 小Q窗口与普通爆发共用按键；补普攻后必须重新检查窗口，避免误放大Q。
const symphony = '.flins.status.thunderous-symphony'
const smallQ = 'if ' + symphony + ' && .flins.burst.ready { flins burst; }'
const recoverQ = 'if ' + symphony + ' && !.flins.burst.ready { flins attack:4; } ' + smallQ
const delayedE = 'flins skill, attack:4, skill; ' + smallQ + ' flins attack:4, dash, attack:2; flins attack:4; flins skill; ' + recoverQ + ' flins attack:4;'

// 一命把第二段E的CD从6秒缩到4秒。每个小Q仍逐次检查实际能量。
function triple (hits, finish) {
  const segment = 'flins attack:4, dash, attack:' + hits + '; ' + smallQ + ' flins skill; '
  return 'flins skill, skill; ' + segment.repeat(2) + finish
}

function flinsCombos (add, cons) {
  const start = ['ineffa skill, attack;', q('ineffa'), 'columbina skill, attack;', q('columbina')]
  const label = '伊涅芙EAQ → 哥伦比娅EAQ → 砂糖'
  const emit = (actions, text, probe, absorb = false) => add('ineffa', [
    ...start, absorb ? sucroseQ : 'sucrose skill, attack:2;', ...actions, 'wait(10);'
  ], label + (absorb ? 'EQ（缺能改EAA）' : 'EAA') + ' → 菲林斯EE ' + text, 'combo', probe)
  const tails = ['', 'sucrose attack:2;', 'sucrose attack:2, charge;']
  for (const hits of [2, 3, 4]) for (const frames of [0, 18, 36]) for (const [i, tail] of tails.entries()) {
    const actions = [
      'flins skill, skill;', 'flins attack:4, dash;', 'flins attack:' + hits + ';',
      frames && 'let qEnd = f() + ' + frames + '; while !.flins.burst.ready && f() < qEnd { wait(1); }',
      q('flins'), 'flins attack:4;', 'flins skill;', q('flins'), 'flins attack:4, dash, attack:2;', tail
    ]
    const text = '4A冲刺' + hits + 'A 小Q 4AE小Q 4A冲刺2A → ' + ['直接循环', '砂糖2A', '砂糖2A重击'][i] + '（Q就绪释放，首个小Q最多等' + frames + '帧）'
    const short = frames === 0 && hits === 2 && !tail
    emit(actions, text, short)
    if (cons.砂糖 >= 6 && (short || (frames === 18 && hits === 3 && i === 2))) emit(actions, text, false, true)
  }
  if (cons.菲林斯 >= 1) {
    for (const hits of [1, 2, 3]) for (const tail of [false, true]) {
      const text = '(4A冲刺' + hits + 'A 小Q E)×2 ' + (tail ? '2A ' : '') + '小Q（就绪释放）'
      const body = triple(hits, tail ? 'flins attack:2; ' + smallQ : smallQ)
      emit([body], text, hits === 2 && !tail)
      if (cons.砂糖 >= 6 && tail) emit([body], text, false, true)
    }
    for (const hits of [2, 3]) {
      const text = '(4A冲刺' + hits + 'A 小Q E)×2 末次小Q未就绪先补4A再判定'
      emit([triple(hits, recoverQ)], text, false)
      if (cons.砂糖 >= 6) emit([triple(hits, recoverQ)], text, false, true)
    }
  }
}

// 只对已选中的手法二次微调，避免所有辅助顺序再乘一遍时序组合。
function tuneLunar (main, order, end, move, opts, build) {
  const out = []
  const emit = (buffer, tail = end, label = move, extra = {}) => {
    out.push(build({ ...opts, ...extra, buffer }, tail, label))
  }
  for (const frames of [60, 100]) if (frames !== opts.buffer) emit(frames)
  if (main === '奈芙尔') {
    const fill = 'if .nefer.skill.cd > 60 { nefer attack:2; } '
    for (const frames of [0, 60, 100]) emit(frames, fill + end, 'E剩余>1秒先2A，' + move)
    if (end.includes('charge:3')) {
      const held = end.replace('charge:3', 'charge[hold=60]:3')
      const label = 'E重击×3Q（缺草露时每击最多长按60帧）'
      emit(0, held, label)
      if (order.includes('妮露')) for (const frames of [90, 120]) emit(frames, held, label)
      emit(0, 'nefer skill; nefer charge:2; ' + q('nefer') + ' nefer charge;', 'E重击×2Q重击')
    }
  } else {
    // 第4次灵驹飞踏后零命会退月相；和继续打到第5组相比，尝试提前一组回辅助。
    const shorten = end.endsWith(n4e.repeat(4))
    const tail = shorten ? end.slice(0, -n4e.length) : end
    const label = shorten ? 'E后4组4A接E' : move
    if (shorten) for (const frames of [60, 120]) emit(frames, tail, label)
    // 喜多院的先Q后E也要比较长按；不依赖莉奈娅是否在队。
    if (opts.burstFirst?.includes('illuga')) emit(60, tail, label, { hold: true })
    if (order.includes('莉奈娅')) {
      emit(90, tail, label, { heal: false })
      if (order.includes('叶洛亚')) {
        emit(60, tail, label, { heal: false, crush: true, hold: true })
        emit(90, tail, label, { heal: false, hold: !opts.hold })
      }
    }
    const burst = q('zibai')
    // KQM短轴：第二组N4由N1Q替代，而非打完N4再额外插Q；仍由真实能量门控。
    const n1qe = 'if .zibai.burst.ready { zibai attack, burst; } else { zibai attack:4; } ' + zibaiE
    const compressed = tail.replace(burst + ' ' + n4e, n1qe)
    if (compressed !== tail) {
      for (const frames of [0, 60]) emit(frames, compressed, label + '，第二组Q就绪以N1Q替代N4')
    }
    if (main === '兹白') {
      // KQM允许任意一组N4换N1Q，不能只尝试第二组。队友1A也实际消耗帧数，
      // 是否暴击、是否触发西风和获得多少能量均由引擎判定，不预置产球。
      const withoutQ = tail.replace(burst + ' ', '')
      const blocks = withoutQ.split(n4e)
      for (let i = 1; i < blocks.length; i++) {
        const shifted = blocks.map((part, j) => part + (j < blocks.length - 1 ? (j === i - 1 ? n1qe : n4e) : '')).join('')
        for (const frames of [60, 120]) {
          if (!order.includes('五郎')) emit(frames, shifted, label + '，第' + i + '组Q就绪以N1Q替代N4')
          else for (const gorouQE of [false, true]) emit(frames, shifted, label + '，第' + i + '组Q就绪以N1Q替代N4', { gorouQE, gorouNA: true })
        }
      }
    }
    emit(0, burst + ' ' + tail.replace(burst, ''), 'Q起手，' + label)
  }
  return out
}

// 同一队伍内比较手法。命座只解锁候选，不修改倍率、技能CD或能量。
export function lunarPlans (names, seconds, cons = {}, weapons = {}) {
  if (names.length !== 4 || new Set(names).size !== 4 || !names.some(n => hydro.has(n)) || !Number.isFinite(seconds) || seconds <= 0) return []
  const mains = names.filter(n => Object.hasOwn(reactions, n))
  if (mains.length !== 1) return []
  const main = mains[0], rest = names.filter(n => n !== main)
  if (!rest.every(n => toGcsimChar(n))) return []
  // 喜多院/桂木在E命中时先扣3能量，EQ后的ready判定可能整轴跳过Q。
  // 只为实际携带者加入QE对照，原EQ保留；由当前面板实跑决定，不填能量。
  const drainSupports = rest.filter(name => {
    if (!['叶洛亚', '爱诺'].includes(name)) return false
    try { return ['kitaincrossspear', 'katsuragikirinagamasa'].includes(toGcsimWeapon(weapons[name]?.name || weapons[name])) } catch { return false }
  }).map(toGcsimChar)
  const plans = []
  const loop = (active, actions) => ['active ' + active + ';', 'while f() < ' + Math.round(seconds * 60) + ' {', ...actions, '}'].filter(Boolean).join('\n')
  const add = (active, actions, text, kind, probe) => plans.push({ body: loop(active, actions), source: reactions[main], text, kind, probe })
  const labels = { 奈芙尔: ['E重击×3Q', 'E重击×4Q', 'E重击×5Q', 'EQ重击×4'], 菲林斯: ['双E起手2A双小Q', '双E起手3A双小Q', '双E起手4A双小Q'], 兹白: ['E后3组4A接E', 'E后4组4A接E', 'E后5组4A接E'] }
  const ends = finishers(toGcsimChar(main))
  // 初筛除了两条基础轴，给容易因站位或命座漏掉的手法各留一个名额。
  const probeOrder = (i, opts, kind) => {
    if (opts.flinsProbe != null) {
      if (!opts.flinsProbe) return
      if (['伊涅芙', '爱诺', '砂糖'].every(n => rest.includes(n))) return ['伊涅芙', '爱诺', '砂糖']
      return rest.includes('砂糖') ? [...rest.filter(n => n !== '砂糖'), '砂糖'] : rest
    }
    if (drainSupports.length && opts.burstFirst?.length === drainSupports.length && i === (main === '兹白' ? 1 : 0)) return rest
    const between = (a, b) => [a, rest.find(n => n !== a && n !== b), b]
    if (opts.buffer && rest.includes('纳西妲')) return between('菈乌玛', rest.find(n => n !== '菈乌玛' && n !== '纳西妲'))
    if (main === '奈芙尔' && !opts.hits && !opts.mark && !opts.nilouQ) {
      if (opts.dance && Boolean(opts.dew) === rest.includes('菈乌玛')) {
        if (opts.dew) return between('菈乌玛', '妮露')
        return ['妮露', ...rest.filter(n => n !== '妮露')]
      }
      if (!opts.dance && opts.dew === 2) {
        const lead = ['芙宁娜', '哥伦比娅', '爱诺', ...rest].find(n => n !== '菈乌玛' && rest.includes(n))
        return between(lead, '菈乌玛')
      }
    }
    if (main === '兹白' && i === (cons.兹白 >= 1 ? 1 : 2) && !opts.hits && !opts.flower && !opts.hold && !opts.crush) {
      if (rest.includes('千织')) {
        if (opts.recast && Boolean(opts.chioriQ) === (cons.千织 >= 2)) return [...rest.filter(n => n !== '千织'), '千织']
      } else if ((cons.兹白 >= 1) === (kind === 'variant')) return rest
    }
  }
  const variants = (i, opts = {}, suffix = '', end = ends[i], move = labels[main][i]) => {
    const kind = suffix || Object.keys(opts).length ? 'variant' : 'base'
    const preferred = probeOrder(i, opts, kind)
    for (const perm of orders) {
      const order = perm.map(j => rest[j]), ids = order.map(n => toGcsimChar(n))
      const build = (o, tail, label) => {
        const actions = {
          妮露: (o.dance ? 'EAAE' : 'EEEE') + (o.nilouQ ? 'Q' : ''), 纳西妲: o.mark ? 'E' : 'EQ',
          钟离: '长E', 阿贝多: o.flower ? 'E' : 'EQ', 千织: o.recast ? (o.chioriQ ? 'QEE' : 'EE') : 'EQ',
          叶洛亚: o.hold ? '长EQ' : 'EQ', 莉奈娅: (o.crush ? 'EEEE' : 'E') + (o.heal === false ? '' : 'Q'),
          哥伦比娅: 'EQ', 菈乌玛: 'EQ', 五郎: (o.gorouQE ? 'QE' : 'EQ') + (o.gorouNA ? '1A' : ''), 爱诺: 'EQ', 芙宁娜: o.hits ? 'QE' + o.hits + 'A' : o.skipQ ? 'E' : 'EQ'
        }
        for (const n of order) if (o.burstFirst?.includes(toGcsimChar(n))) actions[n] = 'Q就绪先Q再' + (n === '叶洛亚' && o.hold ? '长E' : 'E')
        const note = o.buffer ? '，辅助E剩余≤' + o.buffer + '帧时等转好' : ''
        const text = [...order.map(n => n + (actions[n] || '')), main].join(' → ') + ' ' + label + '（Q就绪释放）' + suffix + note
        const body = loop(ids[0], [...ids.map(id => support(id, o)), tail, 'wait(1);'])
        return { body, text }
      }
      const probe = preferred?.every((n, j) => n === order[j]) || undefined
      const plan = { ...build(opts, end, move), source: reactions[main], kind, probe }
      if (main !== '菲林斯') plan.tune = () => tuneLunar(main, order, end, move, opts, build)
      plans.push(plan)
    }
  }
  for (let i = 0; i < ends.length; i++) variants(i)
  for (let mask = 1; mask < (1 << drainSupports.length); mask++) {
    const burstFirst = drainSupports.filter((_, i) => mask & (1 << i))
    for (let i = 0; i < ends.length; i++) {
      const end = main === '兹白' && cons.兹白 >= 1 && i === 1 ? ends[i].replace('zibai skill; ', 'zibai skill; ' + zibaiE) : ends[i]
      variants(i, { burstFirst }, '，保留喜多院/桂木扣能与回能', end)
    }
  }
  if (main === '奈芙尔') {
    if (rest.includes('芙宁娜')) variants(0, { skipQ: true }, '，芙宁娜仅E')
    if (rest.includes('菈乌玛')) {
      for (const dew of [1, 2, 3]) variants(0, { dew }, '，菈乌玛草露≥' + dew + '长E，否则短E')
      if (drainSupports.includes('aino')) variants(0, { dew: 2, burstFirst: drainSupports }, '，菈乌玛草露≥2长E，否则短E')
    }
    const dew = rest.includes('菈乌玛') ? 2 : 0
    const detail = dew ? '，菈乌玛草露≥2长E，否则短E' : ''
    if (rest.includes('妮露')) {
      variants(0, { dance: true })
      if (dew) variants(0, { dance: true, dew }, detail)
      variants(0, { dance: true, nilouQ: true, dew }, detail)
    }
    if (rest.includes('纳西妲')) {
      variants(0, { mark: true, dew }, detail)
      // 双草短轴容易踏空菈乌玛下一轮E，等待分支也要跨六个顺序比较。
      if (dew) variants(0, { dew, buffer: 60 }, detail)
    }
  }
  if (main === '兹白') {
    const early = cons.兹白 >= 1
    const end = early ? ends[1].replace('zibai skill; ', 'zibai skill; ' + zibaiE) : ends[2]
    const geo = opts => variants(early ? 1 : 2, opts, early ? '，首段满浮光优先E' : '', end)
    if (early) geo({})
    if (rest.includes('千织')) {
      geo({ recast: true })
      geo({ recast: true, chioriQ: true })
    }
    if (rest.includes('阿贝多')) geo({ flower: true, recast: true })
    if (rest.includes('莉奈娅')) geo({ crush: true })
    if (rest.includes('叶洛亚')) geo({ hold: true })
  }
  if (rest.includes('芙宁娜') && cons.芙宁娜 >= 6) {
    for (const hits of [1, 2, 3]) {
      const suffix = '，芙宁娜Q就绪先放，E后' + hits + 'A'
      variants(main === '兹白' ? 2 : 0, { hits }, suffix)
      if (main === '奈芙尔' && rest.includes('菈乌玛')) variants(0, { hits, dew: 2 }, suffix + '，菈乌玛草露≥2长E')
    }
  }
  if (main === '菲林斯') {
    if (['伊涅芙', '哥伦比娅', '砂糖'].every(n => rest.includes(n))) flinsCombos(add, cons)
    else {
      const c1 = cons.菲林斯 >= 1
      const opts = drainSupports.length ? { burstFirst: drainSupports } : {}
      variants(0, { ...opts, flinsProbe: !c1 }, '，末次小Q未就绪先补4A再判定', delayedE, 'E 4AE小Q 4A冲刺2A 4AE小Q 4A')
      if (c1) {
        variants(0, {}, '，一命缩短E间隔', triple(2, 'flins attack:2; ' + smallQ), '双E起手(4A冲刺2A小QE)×2 2A小Q')
        variants(0, { ...opts, flinsProbe: true }, '，末次小Q未就绪先补4A再判定', triple(3, recoverQ), '双E起手(4A冲刺3A小QE)×2 小Q')
      }
      if (rest.includes('砂糖') && cons.砂糖 >= 6) variants(0, { absorb: true }, '，砂糖EQ尝试染色')
    }
  }
  return plans
}

// 引擎限制原生并发、串行执行 WASM；按输入顺序收集，同分不受完成顺序影响。
export async function searchLunar (plans, duration, evaluate, iterations, warnings) {
  const score = async (list, count) => {
    const rows = await Promise.all(list.map(async plan => {
      const result = await evaluate(plan.body, duration, count)
      return result && { ...plan, ...result }
    }))
    return rows.filter(Boolean)
  }
  const trials = await score(plans, 20)
  if (plans.length) warnings.push(plans[0].source + '专项手法有效 ' + trials.length + '/' + plans.length)
  return score(trials.sort((a, b) => b.dps - a.dps).slice(0, 2), iterations)
}
