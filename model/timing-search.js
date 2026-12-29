import { displaySandroneWindows } from './rotation-display.js'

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
    add(body.slice(0, m.index) + indent + wait + '\n' + body.slice(m.index), (labels[id] || id) + 'Q最多等0.3秒')
  }
  for (const m of body.matchAll(/^([ \t]*)(\w+) ((?:skill|attack|burst)(?:, (?:skill|attack|burst))*);[ \t]*$/gm)) {
    const [, indent, id, actions] = m
    const seq = actions.split(', ')
    if (!seq.includes('burst')) continue
    // 换行展开的 if .x.burst.ready 已有能量/CD检查。重复套 if 只会重新抽一次暴击。
    const before = body.slice(0, m.index).trimEnd()
    const guard = before.slice(before.lastIndexOf('\n') + 1).trim()
    if (guard.startsWith('if ') && guard.endsWith('{') && !guard.includes('||') && guard.includes('.' + id + '.burst.ready')) continue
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

// 只调整内置的两段重击，不改用户手法、队友动作或能量/CD 条件。
// 随包 sandrone/charge.go 中首束在 60 帧，之后每 60 帧一次；C1 起解码积累减半。
// 用时间窗而非 beams=N：剩余解码值由引擎逐帧决定，不能保证每段都打满。
const sandroneCharge = /^([ \t]*sandrone (?:attack, )?)charge\[frames=181\];[ \t]*$/gm
export function sandroneWindows (candidate, cons) {
  const { body, text } = candidate
  if ([...body.matchAll(sandroneCharge)].length !== 2) return []
  const lengths = cons >= 1 ? [3, 4, 5, 6] : [1, 2, 3]
  const pairs = lengths.flatMap(a => lengths.map(b => [a, b]))
  if (cons >= 1) pairs.push([2, 3], [3, 2], [2, 2])
  const out = []
  for (const [a, b] of pairs) {
    if (a === 3 && b === 3) continue
    const frames = [a * 60 + 1, b * 60 + 1]
    let index = 0
    const adjusted = body.replace(sandroneCharge, (_, prefix) =>
      prefix + 'charge[frames=' + frames[index++] + '];')
    out.push({ body: adjusted, text: displaySandroneWindows(text, a, b), source: '桑多涅分段重击' })
  }
  return out
}

// 同一起手的不同队友顺序也要分别试时长。默认 3+3 秒时领先的顺序，改成 3+1 秒可能落后。
export async function searchSandrone ({ original, seeds, cons, duration, evaluate, budget, warnings }) {
  const tried = new Set([original.body])
  const finalists = []
  let groups = 0
  // 按组提交；原生引擎限制并发数，WASM 通过自身的队列串行执行。
  const scoreAll = async (variants, count) => {
    const results = await Promise.all(variants.map(async v => {
      const r = await evaluate(v.body, duration, count, false, v.fieldIndex)
      return r && { ...v, ...r }
    }))
    return results.filter(Boolean).sort((a, b) => b.dps - a.dps)
  }
  for (const seed of seeds) {
    if (!seed.body.includes('sandrone skill;')) continue
    const variants = []
    for (const v of sandroneWindows(seed, cons)) {
      if (tried.has(v.body)) continue
      tried.add(v.body)
      variants.push({ ...v, fieldIndex: seed.fieldIndex })
    }
    if (!variants.length) continue
    groups++
    const ranked = await scoreAll(variants, 20)
    finalists.push(...ranked.slice(0, 2))
  }
  if (!finalists.length) return original
  const control = await evaluate(original.body, duration, budget, false, original.fieldIndex)
  if (!control) return original
  const verified = await scoreAll(finalists, budget)
  const best = verified[0]?.dps > control.dps ? verified[0] : { ...original, ...control }
  warnings.push('桑多涅分段重击初筛 ' + (tried.size - 1) + ' 条（' + groups + ' 组顺序与起手），' + verified.length + ' 条与原轴各复验 ' + budget + ' 次：' + Math.round(control.dps) + ' → ' + Math.round(best.dps))
  return best
}

export async function refineTiming (original, duration, evaluate, labels, warnings, budget = 100) {
  const options = [...(original.tune?.() || []), ...timingVariants(original.body, labels)]
  const tried = new Set([original.body])
  const score = (body, count) => evaluate(body, duration, count, false, original.fieldIndex)
  const probes = []
  for (const v of options) {
    if (tried.has(v.body)) continue
    tried.add(v.body)
    probes.push(v)
  }
  // 初筛互不依赖，统一并发提交；exe 后端有并发闸门，WASM 队列串行以免共用聚合器。
  const ranked = (await Promise.all(probes.map(async v => {
    const r = await score(v.body, 24)
    return r && { ...v, ...r }
  }))).filter(Boolean)
  if (!ranked.length) return original
  const control = await score(original.body, budget)
  if (!control) return original
  let best = { ...original, ...control }
  // 复验两条候选互不依赖，并发跑完再统一比较；结果与串行等价。
  const verified = await Promise.all(ranked.sort((a, b) => b.dps - a.dps).slice(0, 2).map(async v => {
    const r = await score(v.body, budget)
    return r && { ...r, fieldIndex: original.fieldIndex, source: '时序优化', text: v.text || original.text + '（' + v.note + '）' }
  }))
  for (const r of verified) {
    if (r && r.dps > best.dps) best = r
  }
  warnings.push('固定队时序初筛 ' + ranked.length + ' 条，复验 ' + Math.round(control.dps) + ' → ' + Math.round(best.dps))
  return best
}
