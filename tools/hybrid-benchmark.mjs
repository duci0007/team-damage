import fs from 'node:fs'
import path from 'node:path'
import { CHARACTER_MECHANISMS } from '../model/character-mechanisms.js'
import { TEAM_PRESETS, buildHybridPlans } from '../model/hybrid-rotations.js'
import { actionToGcsim, wrapEnergyAwareLoop, buildCharSections } from '../model/axis-gcsim.js'
import { configureEngine, runEngine } from '../model/gcsim-engine.js'
import { hybridMembers } from './hybrid-fixtures.mjs'
const arg = (name, fallback) => process.argv.find(a => a.startsWith('--' + name + '='))?.split('=').slice(1).join('=') || fallback
const out = path.resolve(arg('out', 'temp/hybrid-benchmark'))
const only = arg('only', '').split(',').filter(Boolean)
fs.mkdirSync(out, { recursive: true })
configureEngine({ backend: 'exe' })
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const cases = Object.values(CHARACTER_MECHANISMS).map(p => {
  const main = p.role === 'dps' || p.driver ? p.name : '迪卢克'
  return { id: p.id, focal: p.name, names: [...new Set([p.name, main, '钟离', '行秋', '班尼特'])].slice(0, 4), pure: true }
}).concat(TEAM_PRESETS.map(p => ({ id: p.id, names: p.names })), [
  { id: 'partial-hutao', names: ['胡桃', '行秋', '夜兰', '迪奥娜'] },
  { id: 'partial-mualani', names: ['玛拉妮', '希诺宁', '砂糖', '托马'] },
  { id: 'partial-mavuika-kazuha', names: ['玛薇卡', '班尼特', '茜特菈莉', '枫原万叶'] },
  { id: 'no-presets', names: ['安柏', '丽莎', '凯亚', '辛焱'], pure: true },
])
let completed = 0
for (const c of cases.filter(c => !only.length || only.includes(c.id))) {
  const file = path.join(out, c.id + '.json')
  if (fs.existsSync(file)) continue
  const rows = []
  for (const cons of [0, 6]) {
    const members = hybridMembers(c.names, cons)
    const sections = await buildCharSections(members)
    if (sections.unsupported.length) { rows.push({ cons, unsupported: sections.unsupported, issues: sections.issues }); continue }
    const plans = buildHybridPlans({ names: c.names, members, duration: 120, frames,
      cons: Object.fromEntries(c.names.map(n => [n, cons])), actionToGcsim, wrap: wrapEnergyAwareLoop,
      ...(c.pure ? { presets: [] } : {}),
    })
    const tier = Math.max(...plans.map(p => p.matchCount))
    const selected = plans.filter(p => p.matchCount === tier)
    const tests = []
    for (let k = 0; k < selected.length; k++) {
      const p = selected[k]
      const script = 'options iteration=1 duration=120 swap_delay=12;\ntarget lvl=103 resist=0.1 pos=0,2.4 radius=2;\n' + sections.lines.join('\n') + '\n' + p.body
      try {
        const result = await runEngine(script, { prefer: 'exe', sample: false })
        if (!Number.isFinite(result.stats?.dps?.mean) || result.stats.duration.mean !== 120) throw new Error(result.error || 'Invalid result: ' + JSON.stringify(result.stats))
        tests.push({ k, main: p.main, matchCount: p.matchCount, dps: result.stats.dps.mean })
      } catch (err) { tests.push({ k, main: p.main, matchCount: p.matchCount, error: String(err.message || err).slice(0, 500) }) }
    }
    rows.push({ cons, candidateCount: selected.length, results: tests })
  }
  const result = { ...c, rows }
  fs.writeFileSync(file + '.tmp', JSON.stringify(result, null, 2)); fs.renameSync(file + '.tmp', file)
  console.log(c.id, rows.reduce((n, r) => n + (r.results?.length || 0), 0), 'checks',
    rows.flatMap(r => r.results || []).filter(r => r.error).length, 'errors', rows.some(r => r.unsupported) ? 'UNSUPPORTED' : '')
  completed++
}
configureEngine({ backend: 'auto' })
console.log('Completed', completed, 'cases')
