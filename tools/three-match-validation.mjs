import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { buildHybridPlans } from '../model/hybrid-rotations.js'
import { actionToGcsim, wrapEnergyAwareLoop, buildCharSections } from '../model/axis-gcsim.js'
import { configureEngine, runEngine } from '../model/gcsim-engine.js'
import { hybridMembers } from './hybrid-fixtures.mjs'
const output = path.resolve(process.argv.find(x => x.startsWith('--out='))?.slice(6) || 'temp/three-match-validation')
fs.mkdirSync(output, { recursive: true })
const write = (name, value) => { const f = path.join(output, name); fs.writeFileSync(f + '.tmp', JSON.stringify(value, null, 2)); fs.renameSync(f + '.tmp', f) }
const names = ['玛薇卡', '班尼特', '茜特菈莉', '枫原万叶']
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const rows = []
configureEngine({ backend: 'exe' })
try {
  for (const cons of [0, 6]) for (const vv of [false, true]) {
    const members = hybridMembers(names, cons)
    if (vv) members[3].sets = { 翠绿之影: 4 }
    const sections = await buildCharSections(members)
    assert.equal(sections.unsupported.length, 0, sections.issues.join(';'))
    const plans = buildHybridPlans({ names, members, duration: 120, cons: Object.fromEntries(names.map(n => [n, cons])),
      frames, actionToGcsim, wrap: wrapEnergyAwareLoop }).filter(p => p.matchCount === 3)
    assert.ok(plans.length)
    for (let i = 0; i < plans.length; i++) {
      const p = plans[i]
      assert.equal(p.presetId, 'team-19')
      assert.doesNotMatch(p.body, /\bxilonen\b/)
      const script = 'options iteration=100 duration=120 swap_delay=12;\ntarget lvl=103 resist=0.1 pos=0,2.4 radius=2;\n' + sections.lines.join('\n') + '\n' + p.body
      const r = await runEngine(script, { prefer: 'exe', sample: true })
      assert.equal(r.stats?.iterations, 100, r.error || 'incomplete iterations')
      const logs = r.sampleLogs || []
      const a4 = logs.filter(x => x.msg === 'kazuha a4 proc')
      const pyroA4 = a4.filter(x => String(x.logs?.reaction).includes('pyro'))
      const shred = logs.filter(x => x.msg?.includes('vv 4pc proc: vvpyro'))
      const firstBurst = logs.find(x => x.event === 'damage' && x.char_index === 0 && x.logs?.abil === 'Sunfell Slice')?.frame
      assert.ok(pyroA4.length > 0, 'No pyro A4 trigger: ' + JSON.stringify(a4.slice(0, 2)))
      assert.ok(pyroA4.some(x => x.frame < firstBurst), 'No pyro A4 before main burst')
      if (vv) assert.ok(shred.some(x => x.frame < firstBurst), 'No VV pyro before main burst')
      else assert.equal(shred.length, 0, 'No VV set must not produce VV shred')
      const key = 'c' + cons + '-vv' + Number(vv) + '-' + i
      write(key + '.json', { cons, vv, plan: p, dps: r.stats.dps.mean, sd: r.stats.dps.sd,
        iterations: r.stats.iterations, firstBurst, pyroA4Frames: pyroA4.map(x => x.frame), pyroVVFrames: shred.map(x => x.frame),
      })
      rows.push({ key, cons, vv, iterations: r.stats.iterations, firstBurst, pyroA4Triggers: pyroA4.length, pyroVVTriggers: shred.length })
      console.log(key, '火附着 A4', pyroA4.length, '翠绿减抗', shred.length, '已验证')
    }
  }
  write('summary.json', { date: '2026-12-31', names, baseTeam: ['玛薇卡', '希诺宁', '茜特菈莉', '班尼特'],
    threshold: 3, sample: '公开固定测试面板；VV仅在对照组实际装备，不向用户面板强加套装', rows })
} finally { configureEngine({ backend: 'auto' }) }
