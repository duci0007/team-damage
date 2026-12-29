import { honorOpeners } from './star-search.js'

// 只生成动作；解封、加护、能量、冷却和六命额外裁灭的失效都由引擎逐帧判定。
const attack = n => 'anastasya attack:' + n + ';'
const dash = n => 'anastasya attack:' + n + ', dash;'
const bonus = 'if .anastasya.c6doom && .anastasya.edict == 0 { anastasya skill; }'
const doom = 'if .anastasya.edict == 2 && .anastasya.skill.ready { anastasya skill; }'

export function honorCombos (cons, duration, deep = false) {
  const c6 = Number(cons) >= 6
  const frames = Math.max(1, Math.round(duration * 60))
  const combos = []
  // 每条分支都分别试停在二段和打满三段，不能只按单击倍率或单次动画决定。
  const add = (before, after, spaced, third) => {
    const lines = ['if .anastasya.skill.cd == 0 && .anastasya.edict == 0 { anastasya skill[hold=1]; }']
    const steps = ['长E']
    if (before) { lines.push(attack(before)); steps.push(before + 'A') }
    const mid = after === 'wait' || after === 'extra'
    if (c6 && !mid) { lines.push(bonus); steps.push('六命E') }
    lines.push(
      'if .anastasya.blessing == 2 && .anastasya.burst.cd > 0 && .anastasya.burst.cd <= 180 {',
      '  while .anastasya.burst.cd > 0 && .anastasya.blessing == 2 && f() < ' + frames + ' { wait(1); }',
      '}',
      'if .anastasya.burst.ready && .anastasya.blessing == 2 {',
      '  anastasya burst;'
    )
    steps.push('Q')
    const emit = (...actions) => lines.push(...actions.map(s => '  ' + s))
    if (mid) {
      if (after === 'wait') emit('if .anastasya.c6doom {')
      emit(attack(3), bonus, attack(3))
      steps.push('3A六命E', '3A')
      if (after === 'wait') {
        // 3A 后通常还差数帧。限时等待，不能把整轮卡在未解封状态。
        emit('let unlockLimit = f() + 18;', 'while .anastasya.edict == 0 && f() < unlockLimit { wait(1); }')
        steps.push('等解封≤0.3秒')
      }
      emit('if .anastasya.edict == 0 { anastasya attack; }')
      if (after === 'wait') emit('} else { anastasya attack:5; }')
      steps.push('未解封补A')
    } else {
      for (const n of after.slice(0, -1)) emit(dash(n))
      emit(attack(after.at(-1)))
      steps.push([...after].map(n => n + 'A').join('闪'))
    }
    emit(doom)
    if (spaced) emit(attack(3))
    if (third !== null) {
      emit(doom)
      if (spaced) emit(attack(3))
      if (third) emit(doom)
    }
    if (third === null) steps.push('裁灭一段 3A')
    else if (spaced) steps.push('裁灭一段 3A 二段 3A' + (third ? ' 三段' : ''))
    else steps.push('裁灭×' + (third ? 3 : 2))
    lines.push('} else { anastasya attack:5; }')
    combos.push({ lines, label: steps.join(' '), third, mid, spaced })
  }
  const pair = (before, after, spaced = true) => {
    for (const third of [false, true]) add(before, after, spaced, third)
  }
  pair(5, '5')
  pair(0, '5')
  pair(3, '333')
  pair(3, '53')
  pair(3, '5')
  pair(0, '5', false)
  if (c6) {
    pair(0, 'extra')
    pair(0, 'wait')
    add(0, 'wait', true, null) // Q → 3A额外E → 3A裁灭 → 3A，提前切人
  }
  if (deep) {
    pair(0, '333')
    pair(0, '53')
    pair(3, '5', false)
    // 非六命长 E → 5A → Q → 5A → 连按三段已在常规候选里。
    add(5, '5', false, false)
    if (c6) add(5, '5', false, true)
  }
  return combos
}

export function honorPlans (openers, combo, duration, wrap) {
  const end = Math.round(duration * 60)
  return openers.map(({ script, sequence }) => {
    const build = (onField, suffix) => ({
      body: wrap(script, duration, { danicaOffField: true, onField }).scriptBody,
      text: sequence + ' → 安娜丝塔夏' + combo.label + suffix + '（按就绪条件）',
      source: '安娜丝塔夏裁灭', third: combo.third,
    })
    const plan = build(combo.lines, '')
    // 仅对二段后已穿插 3A 的入围轴试收尾。末 6 秒是搜索窗口，
    // 不是技能机制；第三段需在第 74 帧命中，结束帧不计入本轮。
    if (combo.third === false && combo.spaced) {
      plan.finish = () => {
        const gate = '    if f() >= ' + (end - 360) + ' && f() < ' + (end - 74) +
          ' && .anastasya.edict == 2 && .anastasya.skill.ready { anastasya skill; }'
        return build([...combo.lines.slice(0, -1), gate, combo.lines.at(-1)], ' 末轮补三段')
      }
    }
    return plan
  })
}

export async function searchAnastasya ({ original, names, cons, duration, wrap, actionToGcsim, evaluate, budget, warnings }) {
  const openers = honorOpeners(names, actionToGcsim)
  if (!openers.length) return original
  const scores = []
  const tried = new Set([original.body])
  const score = async (plan, n) => {
    const r = await evaluate(plan.body, duration, n)
    return r && { ...plan, ...r }
  }
  // 各起手独立枚举队友顺序。原生有并发限额，WASM 使用自身队列。
  for (const combo of honorCombos(cons, duration, budget >= 200)) {
    const plans = honorPlans(openers, combo, duration, wrap).filter(p => {
      if (tried.has(p.body)) return false
      tried.add(p.body)
      return true
    })
    scores.push(...(await Promise.all(plans.map(p => score(p, 12)))).filter(Boolean))
  }
  scores.sort((a, b) => b.dps - a.dps)
  const finalists = new Set(scores.slice(0, budget >= 200 ? 6 : 3))
  for (const third of [true, false, null]) {
    const best = scores.find(p => p.third === third)
    if (best) finalists.add(best)
  }
  const control = await evaluate(original.body, duration, budget, false, original.fieldIndex)
  if (!control || !scores.length) {
    warnings.push('安娜丝塔夏裁灭对照或专项候选无有效结果，保留原轴')
    return original
  }
  let best = { ...original, ...control }
  const checked = (await Promise.all([...finalists].map(p => score(p, budget)))).filter(Boolean)
  // 每轮都打/每轮都跳以外，单独复验混合手法，并保留对应的固定手法作对照。
  const closers = scores.filter(p => p.finish).slice(0, budget >= 200 ? 4 : 2)
  // 各裁灭方案的对照与末段互不依赖，统一并发提交。
  const endings = await Promise.all(closers.map(async plan => {
    const control = checked.find(p => p.body === plan.body) || await score(plan, budget)
    if (!control) return []
    const end = await score(plan.finish(), budget)
    // 没有普通第三段实际命中时，忽略同轴重复抽样；六命的额外 E 不算。
    return [!finalists.has(plan) && control, end?.doomThird && end].filter(Boolean)
  }))
  // Promise.all 保持候选顺序，再统一比较，避免同分结果由完成先后决定。
  checked.push(...endings.flat())
  for (const next of checked) if (next.dps > best.dps) best = next
  warnings.push('安娜丝塔夏裁灭初筛有效 ' + scores.length + '/' + (tried.size - 1) + '，' + checked.length + ' 条与原轴各复验 ' + budget + ' 次：' + Math.round(control.dps) + ' → ' + Math.round(best.dps))
  return best
}
