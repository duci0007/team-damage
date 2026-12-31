import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { buildHybridPlans } from '../model/hybrid-rotations.js'
import { buildMechanismContext, auditMechanismEvents } from '../model/mechanism-registry.js'
import { actionToGcsim, wrapEnergyAwareLoop, buildCharSections } from '../model/axis-gcsim.js'
import { runEngine, configureEngine } from '../model/gcsim-engine.js'
import { hybridMembers } from './hybrid-fixtures.mjs'
const out = path.resolve(process.argv.find(a => a.startsWith('--out='))?.slice(6) || 'temp/mechanism-triggers')
fs.mkdirSync(out, { recursive: true })
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const write = (f, value) => { fs.writeFileSync(f + '.tmp', JSON.stringify(value, null, 2)); fs.renameSync(f + '.tmp', f) }
const cases = [
  { id: 'ttds', names: ['香菱', '行秋', '班尼特', '砂糖'], weapon: '讨龙英杰谭', owner: '砂糖', main: '香菱', variant: 'next-recipient' },
  { id: 'petra4', names: ['玛薇卡', '班尼特', '茜特菈莉', '钟离'], set: '悠古的磐岩', pieces: 4, owner: '钟离', main: '玛薇卡', variant: 'gear-' },
  { id: 'petra2', names: ['玛薇卡', '班尼特', '茜特菈莉', '钟离'], set: '悠古的磐岩', pieces: 2, owner: '钟离', main: '玛薇卡', variant: 'baseline' },
  { id: 'deepwood4', names: ['纳西妲', '菲谢尔', '行秋', '久岐忍'], set: '深林的记忆', pieces: 4, owner: '纳西妲', main: '纳西妲', variant: 'baseline' },
  { id: 'noblesse4', names: ['香菱', '行秋', '班尼特', '砂糖'], set: '昔日宗室之仪', pieces: 4, owner: '班尼特', main: '香菱', variant: 'gear-' },
  { id: 'combined-relay-swirl-noblesse', names: ['香菱', '行秋', '班尼特', '砂糖'], owner: '砂糖', main: '香菱', variant: 'next-recipient' },
  { id: 'duplicate-noblesse-no-double-count', names: ['香菱', '行秋', '班尼特', '砂糖'], owner: '班尼特', main: '香菱', variant: 'gear-' },
]
configureEngine({ backend: 'exe' })
try {
  for (const c of cases) {
    const members = hybridMembers(c.names)
    const owner = members.find(m => m.name === c.owner)
    if (c.weapon) owner.av.weapon.name = c.weapon
    if (c.set) owner.sets = { [c.set]: c.pieces }
    if (c.id.startsWith('combined-')) {
      members[0].av.weapon.name = '「渔获」'
      members[1].av.weapon.name = '祭礼剑'
      members[2].sets = { 昔日宗室之仪: 4 }
      members[3].av.weapon.name = '讨龙英杰谭'
      members[3].sets = { 翠绿之影: 4 }
    }
    if (c.id.startsWith('duplicate-')) {
      members[2].sets = { 昔日宗室之仪: 4 }
      members[3].sets = { 昔日宗室之仪: 4 }
    }
    const sections = await buildCharSections(members)
    assert.equal(sections.unsupported.length, 0, sections.issues.join(';'))
    const presets = ['ttds', 'noblesse4', 'deepwood4'].includes(c.id) || /^(combined|duplicate)-/.test(c.id) ? [{ id: 'trigger-case', names: c.names, main: c.main, order: ['砂糖', '行秋', '班尼特', '香菱'].filter(n => c.names.includes(n)) }] : undefined
    const plans = buildHybridPlans({ names: c.names, members, duration: 120, frames, actionToGcsim, wrap: wrapEnergyAwareLoop, presets })
    const tier = Math.max(...plans.map(p => p.matchCount))
    const p = plans.find(p => p.matchCount === tier && (c.variant === 'baseline' ? !p.equipmentVariant : p.equipmentVariant?.includes(c.variant)))
    assert.ok(p, c.id + ': no requested candidate')
    const script = 'options iteration=100 duration=120 swap_delay=12;\ntarget lvl=103 resist=0.1 pos=0,2.4 radius=2;\n' + sections.lines.join('\n') + '\n' + p.body
    const r = await runEngine(script, { prefer: 'exe', sample: true })
    assert.equal(r.stats?.iterations, 100, r.error || 'wrong iterations')
    assert.equal(r.stats?.duration?.mean, 120)
    const logs = r.sampleLogs || []
    if (c.id === 'ttds' || c.id.startsWith('combined-')) {
      const mods = logs.filter(l => l.msg === 'stat mod added' && l.logs?.key === 'ttds')
      assert.ok(mods.length > 0, 'No real TTDS buff applications')
      assert.ok(mods.every(l => c.names[l.char_index] === c.main), 'TTDS given to wrong recipient')
    }
    if (c.id === 'petra4') {
      const procs = logs.filter(l => l.msg === "archaic petra proc'd" && l.logs?.ele === 'pyro')
      const q = logs.find(l => l.event === 'damage' && l.logs?.abil === 'Sunfell Slice')
      assert.ok(procs.length && procs.every(l => c.names[l.char_index] === c.owner))
      assert.ok(q && procs[0].frame < q.frame, 'Petra must activate before first burst in this fixture')
    }
    if (c.id === 'petra2') assert.ok(!logs.some(l => l.msg === "archaic petra proc'd"))
    if (c.id === 'deepwood4') assert.ok(logs.some(l => l.msg === 'dm 4pc proc' && c.names[l.char_index] === c.owner))
    if (c.id === 'noblesse4') assert.ok(logs.some(l => l.msg === 'noblesse 4pc proc' && c.names[l.char_index] === c.owner))
    if (c.id.startsWith('combined-')) {
      assert.ok(logs.some(l => l.msg === 'noblesse 4pc proc' && l.char_index === 2))
      assert.ok(logs.some(l => l.msg?.includes('vv 4pc proc: vvpyro') && l.char_index === 3), 'No actual pyro VV in combined fixture')
    }
    if (c.id.startsWith('duplicate-')) {
      const holders = new Set(logs.filter(l => l.msg === 'noblesse 4pc proc').map(l => l.char_index))
      assert.ok(holders.has(2) && holders.has(3), 'Both real Noblesse holders must cast Q')
      const buffs = logs.filter(l => l.event === 'snapshot' && l.char_index === 0 && Array.isArray(l.logs?.['nob-4pc']))
      assert.ok(buffs.length, 'No main snapshots with Noblesse')
      assert.ok(buffs.every(l => l.logs['nob-4pc'].includes('atk%: 0.2')), 'Noblesse doubled or wrong value')
    }
    write(path.join(out, c.id + '-logs.json'), logs)
    write(path.join(out, c.id + '.json'), { ...c, plan: p, dps: r.stats.dps.mean, audit: auditMechanismEvents(logs, buildMechanismContext(c.names, members)) })
    console.log(c.id, 'DPS', Math.round(r.stats.dps.mean), 'events', logs.length,
      'messages', [...new Set(logs.filter(l => /ttds|archaic|noblesse|dm 4pc/.test(l.msg || '')).map(l => l.msg))])
  }
} finally { configureEngine({ backend: 'auto' }) }
