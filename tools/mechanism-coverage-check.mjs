import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { MECHANISM_CATALOG as catalog } from '../model/mechanism-registry.js'
import { buildHybridPlans } from '../model/hybrid-rotations.js'
import { actionToGcsim, wrapEnergyAwareLoop, buildCharSections } from '../model/axis-gcsim.js'
import { runEngine, configureEngine } from '../model/gcsim-engine.js'
import { hybridMembers } from './hybrid-fixtures.mjs'
const out = path.resolve(process.argv.find(a => a.startsWith('--out='))?.slice(6) || 'temp/mechanism-coverage')
const only = process.argv.find(a => a.startsWith('--only='))?.slice(7)
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
fs.mkdirSync(out, { recursive: true })
const write = (f, value) => { fs.writeFileSync(f + '.tmp', JSON.stringify(value, null, 2)); fs.renameSync(f + '.tmp', f) }
const holders = { sword: '刻晴', claymore: '迪卢克', polearm: '雷电将军', catalyst: '烟绯', bow: '甘雨' }
const cases = []
for (const [id, w] of Object.entries(catalog.weapons)) for (const refine of [1, 5]) cases.push({ id: 'w-' + id + '-r' + refine,
  kind: 'weapon', key: id, label: w.names[0], refine, holder: holders[w.weaponType], rejected: w.engineSupport === 'incomplete-rejected' })
for (const [id, set] of Object.entries(catalog.sets)) for (const pieces of [2, 4]) cases.push({ id: 's-' + id + '-' + pieces,
  kind: 'set', key: id, label: set.names[0], pieces,
  holder: ({ viridescentvenerer: '枫原万叶', archaicpetra: '钟离', deepwoodmemories: '纳西妲', scrolloftheheroofcindercity: '茜特菈莉', desertpavilionchronicle: '流浪者' })[id] || '迪卢克',
  rejected: id === 'yaotianfengcuihuayin' && pieces === 4 })
for (const label of catalog.unsupported.weapons) cases.push({ id: 'unsupported-weapon-' + label, kind: 'weapon', label, refine: 1, holder: '刻晴', rejected: true })
for (const label of catalog.unsupported.sets) cases.push({ id: 'unsupported-set-' + label.replaceAll('?', '_'), kind: 'set', label, pieces: 4, holder: '迪卢克', rejected: true })
configureEngine({ backend: 'exe' })
try {
  let done = 0
  for (const c of cases.filter(c => !only || c.id.startsWith(only))) {
    const file = path.join(out, c.id + '.json')
    if (fs.existsSync(file)) continue
    const names = [...new Set([c.holder, '班尼特', '行秋', '钟离', '迪卢克'])].slice(0, 4)
    const members = hybridMembers(names)
    if (c.kind === 'weapon') { members[0].av.weapon.name = c.label; members[0].av.weapon.affix = c.refine }
    else members[0].sets = { [c.label]: c.pieces }
    const sections = await buildCharSections(members)
    if (c.rejected) {
      assert.ok(sections.unsupported.length > 0, 'Unsupported equipment unexpectedly accepted: ' + c.id)
      write(file, { ...c, expectedRejectionVerified: true, issues: sections.issues })
    } else {
      assert.equal(sections.unsupported.length, 0, c.id + ': ' + sections.issues.join(';'))
      const plans = buildHybridPlans({ names, members, duration: 120, frames, actionToGcsim, wrap: wrapEnergyAwareLoop })
      const tier = Math.max(...plans.map(p => p.matchCount))
      const pool = plans.filter(p => p.matchCount === tier)
      const selected = [...new Set([pool[0], pool.find(p => p.equipmentVariant?.includes('next-recipient')),
        pool.find(p => p.equipmentVariant && !p.equipmentVariant.includes('next-recipient'))])].filter(Boolean)
      assert.ok(selected.length, c.id + ': no candidates')
      const checks = []
      for (const p of selected) {
        const script = 'options iteration=1 duration=120 swap_delay=12;\ntarget lvl=103 resist=0.1 pos=0,2.4 radius=2;\n' + sections.lines.join('\n') + '\n' + p.body
        try {
          const r = await runEngine(script, { prefer: 'exe', sample: false })
          assert.equal(r.stats?.duration?.mean, 120, r.error || 'Wrong duration')
          assert.ok(r.stats?.dps?.mean > 0)
          checks.push({ matchCount: p.matchCount, variant: p.equipmentVariant, dps: r.stats.dps.mean })
        } catch (err) { checks.push({ matchCount: p.matchCount, variant: p.equipmentVariant, error: String(err.message || err).slice(0, 500) }) }
      }
      write(file, { ...c, names, checks })
    }
    done++
    if (done % 40 === 0) console.log('completed', done)
  }
  const rows = fs.readdirSync(out).filter(f => f.endsWith('.json') && f !== 'summary.json').map(f => JSON.parse(fs.readFileSync(path.join(out, f))))
  const checks = rows.flatMap(r => r.checks || [])
  const result = { cases: rows.length, checks: checks.length, expectedRejections: rows.filter(r => r.expectedRejectionVerified).length,
    errors: checks.filter(r => r.error).length, failedCases: rows.filter(r => r.checks?.some(c => c.error)).map(r => ({ id: r.id, checks: r.checks.filter(c => c.error) })) }
  write(path.join(out, 'summary.json'), result)
  console.log(JSON.stringify(result))
  if (result.errors) process.exitCode = 1
} finally { configureEngine({ backend: 'auto' }) }
