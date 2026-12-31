import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { TEAM_PRESETS, buildHybridPlans } from '../model/hybrid-rotations.js'
import { buildCharSections, actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { configureEngine, runEngine } from '../model/gcsim-engine.js'
import { toGcsimChar } from '../model/config.js'
import { hybridMembers } from './hybrid-fixtures.mjs'
const out = path.resolve(process.argv.find(a => a.startsWith('--out='))?.slice(6) || 'temp/classic-rotation-check')
const trace = process.argv.includes('--trace')
const only = process.argv.find(a => a.startsWith('--only='))?.slice(7).split(',')
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
fs.mkdirSync(out, { recursive: true })
const write = (f, v) => { fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(f + '.tmp', f) }
const seeds = TEAM_PRESETS.filter(p => p.rotationPhases && (!only || only.includes(p.id)))
configureEngine({ backend: 'exe' })
try {
  let done = 0
  for (const seed of seeds) {
    const file = path.join(out, seed.id + '.json')
    if (fs.existsSync(file) && (!process.argv.includes('--retry-failed') || !JSON.parse(fs.readFileSync(file)).rows.some(r => r.error))) continue
    const rows = []
    const cases = [{ tag: 'full', names: seed.names, removed: null }]
    for (const removed of seed.names.filter(n => n !== seed.main)) {
      const added = ['枫原万叶', '菲谢尔', '迪奥娜', '琴', '行秋'].find(n => !seed.names.includes(n))
      cases.push({ tag: 'replace-' + toGcsimChar(removed), removed, added, names: seed.names.map(n => n === removed ? added : n) })
    }
    for (const c of cases) for (const cons of [0, 6]) {
      const members = hybridMembers(c.names, cons)
      for (const m of members) if (m.name === '枫原万叶') m.sets = { 翠绿之影: 4 }
      const sections = await buildCharSections(members)
      assert.equal(sections.unsupported.length, 0, seed.id + ':' + sections.issues.join(';'))
      const plans = buildHybridPlans({ names: c.names, members, duration: 120, cons: Object.fromEntries(c.names.map(n => [n, cons])), frames,
        actionToGcsim, wrap: wrapEnergyAwareLoop, presets: [seed] })
      const tier = c.removed ? 3 : 4
      const phase = plans.find(p => p.matchCount === tier && p.reviewedTimeline)
      if (!phase && !c.removed) throw Error('Full source phase missing: ' + seed.id)
      const p = phase || plans.find(p => p.matchCount === tier)
      if (!p) { rows.push({ ...c, cons, error: 'no candidate at matched tier' }); continue }
      if (c.removed) assert.ok(!new RegExp('(?:\\b' + toGcsimChar(c.removed) + '\\s+(?:skill|burst|attack|charge|aim|dash|jump)|\\.' + toGcsimChar(c.removed) + '\\.)').test(p.body), 'Absent actor retained: ' + seed.id + '/' + c.tag)
      const sample = trace && !c.removed && cons === 0 && ['雷国', '神鹤万心', '那皇万钟', '优雷修米', '万达国际'].includes(seed.label)
      const script = 'options iteration=' + (sample ? 100 : 1) + ' duration=120 swap_delay=12;\ntarget lvl=103 resist=0.1 pos=0,2.4 radius=2;\n' + sections.lines.join('\n') + '\n' + p.body
      try {
        const r = await runEngine(script, { prefer: 'exe', sample })
        assert.equal(r.stats?.duration?.mean, 120, r.error || 'wrong duration')
        assert.ok(r.stats?.dps?.mean > 0)
        const row = { tag: c.tag, cons, names: c.names, removed: c.removed, added: c.added || null,
          matched: tier, reviewedTimeline: !!phase, dps: r.stats.dps.mean, iterations: r.stats.iterations }
        if (sample) {
          const logs = r.sampleLogs || []
          const action = (who, act) => logs.filter(l => c.names[l.char_index] === who && l.event === 'action' && l.logs?.action === act)
          const vv = ele => logs.filter(l => l.msg === 'vv 4pc proc: vv' + ele)
          const proof = {}
          if (seed.label === '万达国际') {
            assert.ok(vv('hydro').some(l => l.frame < 600) && vv('pyro').some(l => l.frame < 600), 'First rotation did not actually double-swirl')
            proof.firstHydroVV = vv('hydro')[0].frame; proof.firstPyroVV = vv('pyro')[0].frame
          }
          if (seed.label === '神鹤万心') {
            assert.ok(vv('cryo').length && vv('cryo')[0].frame < action('神里绫华', 'burst')[0].frame)
            assert.ok(action('申鹤', 'skill').length >= 2)
            proof.firstCryoVV = vv('cryo')[0].frame; proof.shenheSkills = action('申鹤', 'skill').length
          }
          if (seed.label === '那皇万钟') {
            assert.ok(vv('hydro').length && vv('hydro')[0].frame < action('那维莱特', 'charge')[0].frame)
            assert.ok(action('枫原万叶', 'skill').some(l => l.frame > action('那维莱特', 'charge')[0].frame))
            proof.firstHydroVV = vv('hydro')[0].frame; proof.kazuhaSkills = action('枫原万叶', 'skill').length
          }
          if (seed.label === '优雷修米') {
            assert.ok(action('雷电将军', 'burst')[0].frame > action('优菈', 'burst')[0].frame)
            proof.eulaBursts = action('优菈', 'burst').length; proof.raidenBursts = action('雷电将军', 'burst').length
          }
          if (seed.label === '雷国') {
            assert.ok(logs.some(l => c.names[l.char_index] === '香菱' && l.event === 'snapshot' && l.logs?.['bennett-field']))
            proof.xianglingBennettSnapshot = true
          }
          row.triggerEvidence = proof
          write(path.join(out, seed.id + '-sample.json'), { label: seed.label, names: c.names, script, logs: r.sampleLogs })
          row.sampleEvents = r.sampleLogs?.length || 0
        }
        rows.push(row)
      } catch (err) { rows.push({ tag: c.tag, cons, error: String(err.message || err).slice(0, 450) }) }
    }
    write(file, { id: seed.id, label: seed.label, rows })
    if (++done % 12 === 0) console.log('completed', done, '/', seeds.length)
  }
  const results = fs.readdirSync(out).filter(f => f.endsWith('.json') && !f.endsWith('-sample.json') && f !== 'summary.json').map(f => JSON.parse(fs.readFileSync(path.join(out, f))))
  const rows = results.flatMap(r => r.rows)
  const summary = { presets: results.length, checks: rows.length, errors: rows.filter(r => r.error).length,
    fullPhaseChecks: rows.filter(r => r.tag === 'full' && r.reviewedTimeline).length,
    replacementPhaseChecks: rows.filter(r => r.tag !== 'full' && r.reviewedTimeline).length,
    constrainedReplacementFallbacks: rows.filter(r => r.tag !== 'full' && !r.reviewedTimeline && !r.error).length,
    samples: rows.filter(r => r.sampleEvents).length,
    failed: results.filter(r => r.rows.some(r => r.error)) }
  write(path.join(out, 'summary.json'), summary)
  console.log(JSON.stringify(summary))
  if (summary.errors) process.exitCode = 1
} finally { configureEngine({ backend: 'auto' }) }
