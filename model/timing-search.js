// 仅调整动作体，不改队员、装备、目标、循环长度或能量规则。
export function timingVariants (body, labels = {}) {
  const variants = []
  const seen = new Set([body])
  const add = (script, note) => {
    if (!seen.has(script)) {
      seen.add(script)
      variants.push({ body: script, note })
    }
  }
  for (const m of body.matchAll(/^([ \t]*)if \.(\w+)\.burst\.ready\s*\{\s*\2 burst;\s*\}/gm)) {
    const [, indent, id] = m
    const wait = 'let end' + m.index + ' = f() + 18; while !.' + id + '.burst.ready && f() < end' + m.index + ' { wait(1); }'
    add(body.replace(m[0], indent + wait + '\n' + m[0]), (labels[id] || id) + 'Q额外最多等18帧')
  }
  for (const m of body.matchAll(/^([ \t]*)(\w+) ((?:skill|attack|burst)(?:, (?:skill|attack|burst))*);[ \t]*$/gm)) {
    const [, indent, id, actions] = m
    const seq = actions.split(', ')
    if (!seq.includes('burst')) continue
    const guarded = seq.map(a => indent + (a === 'burst' ? 'if .' + id + '.burst.ready { ' + id + ' burst; }' : id + ' ' + a + ';')).join('\n')
    add(body.slice(0, m.index) + guarded + body.slice(m.index + m[0].length), (labels[id] || id) + 'Q未就绪跳过')
  }
  const attacks = [...body.matchAll(/^([ \t]*)(\w+) ((?:attack|charge)(?:, (?:attack|charge))+);[ \t]*$/gm)]
  const last = attacks.at(-1)
  if (last) {
    const [, indent, id, actions] = last
    const seq = actions.split(', ')
    const label = (labels[id] || id) + (seq.at(-1) === 'attack' ? '普攻' : '重击')
    for (const delta of [-1, 1]) {
      const next = delta < 0 ? seq.slice(0, -1) : [...seq, seq.at(-1)]
      add(body.slice(0, last.index) + indent + id + ' ' + next.join(', ') + ';' + body.slice(last.index + last[0].length), label + (delta < 0 ? '减一次' : '加一次'))
    }
  }
  return variants.slice(0, 10)
}

export async function refineTiming (original, duration, evaluate, labels, warnings, budget = 100) {
  const options = [...(original.tune?.() || []), ...timingVariants(original.body, labels)]
  const ranked = []
  for (const v of options) {
    const r = await evaluate(v.body, duration, 24)
    if (r) ranked.push({ ...v, ...r })
  }
  if (!ranked.length) return original
  const control = await evaluate(original.body, duration, budget)
  if (!control) return original
  let best = { ...original, ...control }
  for (const v of ranked.sort((a, b) => b.dps - a.dps).slice(0, 2)) {
    const r = await evaluate(v.body, duration, budget)
    if (r && r.dps > best.dps) best = { ...r, source: '时序优化', text: v.text || original.text + '（' + v.note + '）' }
  }
  warnings.push('固定队时序初筛 ' + ranked.length + ' 条，复验 ' + Math.round(control.dps) + ' → ' + Math.round(best.dps))
  return best
}
