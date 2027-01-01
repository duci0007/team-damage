import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { COMMON_TEAMS, commonRotationPlans } from '../model/common-rotations.js'
import { buildHybridPlans, rankTeamPresets, searchHybrid } from '../model/hybrid-rotations.js'
import { actionToGcsim, wrapEnergyAwareLoop, runGcsimAxis } from '../model/axis-gcsim.js'
import { charSection, toGcsimChar } from '../model/config.js'
import { runEngine, findExe } from '../model/gcsim-engine.js'
import { applyStartEnergy } from '../model/gcsim-runner.js'
import { commonMembers } from '../tools/common-rotation-fixtures.mjs'

const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const defaults = { frames, actionToGcsim, wrap: wrapEnergyAwareLoop }
const header = (members, duration = 120) => ['options iteration=1 workers=1 duration=' + duration + ';',
  ...members.flatMap(m => charSection(m)), 'target lvl=103 resist=0.1 pos=0,2.4 radius=2;'].join('\n')
const team = id => COMMON_TEAMS.find(t => t.id === id)
const body = id => commonRotationPlans({ names: team(id).names })[0].body

test('八支常见队均精确匹配，与旧轴共同参与；输入顺序不改变候选', () => {
  assert.equal(COMMON_TEAMS.length, 8)
  for (const t of COMMON_TEAMS) {
    const plans = commonRotationPlans({ names: t.names })
    assert.equal(plans.length, 2)
    assert.deepEqual(plans, commonRotationPlans({ names: t.names.slice().reverse() }))
    assert.equal(rankTeamPresets(t.names)[0].matchCount, 4, t.label)
    const all = buildHybridPlans({ ...defaults, names: t.names })
    assert.equal(all.filter(p => p.commonTeam).length, 2)
    assert.ok(all.some(p => !p.commonTeam && p.matchCount === 4), t.label + ' retains exact old baseline')
    for (const p of plans) {
      assert.equal(p.matchCount, 4)
      assert.match(p.body, /while f\(\) < 7200/)
      assert.doesNotMatch(p.body, /ignore_burst_energy|add stats|energy every|reset/)
      assert.match(p.text, /→/)
      for (const actor of [...p.body.matchAll(/\b([a-z][a-z0-9]*)\s+(?:skill|burst|charge|attack|aim|high_plunge)\b/g)].map(m => m[1])) {
        assert.ok(t.names.map(toGcsimChar).includes(actor), actor)
      }
    }
  }
})

test('不向缺成员队或显式禁用预设的调用泄露专项轴，非法轴长不生成', () => {
  const t = team('rational')
  for (const names of [t.names.slice(0, 3), [...t.names, '钟离'], ['雷电将军', '雷电将军', '香菱', '行秋'], ['未知', ...t.names.slice(1)]]) {
    assert.deepEqual(commonRotationPlans({ names }), [])
  }
  for (const duration of [0, 9, 301, NaN, Infinity, '120']) assert.deepEqual(commonRotationPlans({ names: t.names, duration }), [])
  assert.ok(buildHybridPlans({ ...defaults, names: t.names, presets: [] }).every(p => !p.commonTeam))
  for (const t of COMMON_TEAMS) for (const duration of [10, 60, 300]) {
    assert.match(commonRotationPlans({ names: t.names, duration })[0].body, new RegExp('while f\\(\\) < ' + duration * 60))
  }
})

test('队伍机制边界：远程公子Q、接球、水滴、魈腾空、胡桃取消与分段补镜', () => {
  const international = body('international')
  assert.match(international, /if f\(\) < 60.*tartaglia skill.*else \{ tartaglia aim/)
  assert.ok(international.indexOf('tartaglia burst;') < international.indexOf('if !.tartaglia.status.tartagliamelee'))
  assert.match(international, /while.*tartagliamelee.*attack:2, charge, dash/)
  assert.match(international, /bennett skill;.*\nxiangling attack;/)
  assert.match(body('neuv-furina'), /if \.neuvillette\.droplets >= 3 \{ neuvillette charge; \}/)
  assert.match(body('ffxx'), /\.faruzan\.cons >= 6/)
  assert.match(body('ffxx'), /\.faruzan\.cons < 2/)
  assert.match(body('ffxx'), /status\.xiaoburst > 12 \|\| \.xiao.status.xianyun-airborne-buff > 60/)
  assert.match(body('ffxx'), /xiao jump, high_plunge/)
  assert.match(body('hutao-double-hydro'), /zhongli skill\[hold=1\]/)
  assert.match(body('hutao-double-hydro'), /\.hutao\.cons >= 1/)
  assert.match(body('hutao-double-hydro'), /charge, jump/)
  assert.match(body('hutao-double-hydro'), /charge, dash/)
  assert.ok(body('alhaitham-quickbloom').indexOf('alhaitham burst;') < body('alhaitham-quickbloom').indexOf('alhaitham skill;'))
})

test('新专项低分时保留旧轴，初筛与复验同档比较且不采用免费旧分数', async () => {
  const t = team('rational')
  const plans = buildHybridPlans({ ...defaults, names: t.names }).filter(p => p.matchCount === 4)
  const candidate = plans.find(p => p.commonTeam)
  const old = plans.find(p => !p.commonTeam)
  const result = await searchHybrid({ duration: 120, plans: [old, candidate], iterations: 100,
    evaluate: async script => ({ dps: script === old.body ? 100 : 80 }) })
  assert.equal(result.body, old.body)
})

for (const t of COMMON_TEAMS) test(t.label + '：带真实套装与武器的120秒专项轴可执行且非首轮截断', { skip: !findExe(), timeout: 60000 }, async () => {
  const cons = t.id === 'raiden-hyper' ? { 雷电将军: 2, 九条裟罗: 6 } : t.id === 'ffxx' ? { 珐露珊: 6 } : {}
  const members = commonMembers(t.names, cons)
  for (const p of commonRotationPlans({ names: t.names })) {
    const r = await runEngine(header(members) + '\n' + p.body, { prefer: 'exe', sample: true })
    assert.ifError(r.error)
    assert.equal(r.stats.iterations, 1)
    assert.ok(Math.abs(r.stats.duration.mean - 120) < 0.02)
    assert.ok(r.stats.dps.mean > 0)
    assert.ok(r.sampleLogs.some(l => l.event === 'damage' && l.frame > 6000), 'damage must persist beyond 100s')
  }
})

test('低命珐露珊、胡桃C1和零开局能量不跳过真实释放条件', { skip: !findExe(), timeout: 90000 }, async () => {
  for (const [id, cons] of [['ffxx', { 珐露珊: 0 }], ['ffxx', { 珐露珊: 2 }], ['hutao-double-hydro', { 胡桃: 1 }], ['neuv-furina', {}]]) {
    const t = team(id), members = commonMembers(t.names, cons)
    const script = applyStartEnergy(header(members) + '\n' + body(id), 0)
    const r = await runEngine(script, { prefer: 'exe', sample: true })
    assert.ifError(r.error)
    assert.ok(r.stats.dps.mean > 0)
    const bursts = r.sampleLogs.filter(l => l.event === 'action' && l.logs?.action === 'burst')
    assert.ok(bursts.every(l => l.frame > 0))
    if (id === 'ffxx') assert.ok(r.sampleLogs.some(l => l.event === 'action' && l.logs?.action === 'aim'), 'low cons Faruzan must generate particles')
  }
})

test('八队专项WASM可运行，与原生共用状态条件；隔离运行避免Go定时器残留', { timeout: 90000 }, () => {
  const module = new URL('../model/common-rotations.js', import.meta.url).href
  const engine = new URL('../model/gcsim-engine.js', import.meta.url).href
  const fixture = new URL('../tools/common-rotation-fixtures.mjs', import.meta.url).href
  const config = new URL('../model/config.js', import.meta.url).href
  const code = 'import assert from "node:assert/strict"; import {COMMON_TEAMS,commonRotationPlans} from ' + JSON.stringify(module) + ';' +
    'import {runEngine,disposeWasm} from ' + JSON.stringify(engine) + '; import {commonMembers} from ' + JSON.stringify(fixture) + '; import {charSection} from ' + JSON.stringify(config) + ';' +
    'for(const t of COMMON_TEAMS){const members=commonMembers(t.names,{珐露珊:6,九条裟罗:6});' +
    'const header=["options iteration=1 workers=1 duration=120;",...members.flatMap(m=>charSection(m)),"target lvl=103 resist=0.1 pos=0,2.4 radius=2;"].join("\\n");' +
    'const r=await runEngine(header+"\\n"+commonRotationPlans({names:t.names})[0].body,{prefer:"wasm",iterations:1});assert.ifError(r.error);assert.ok(r.stats.dps.mean>0);assert.equal(r.stats.iterations,1);}' +
    'await disposeWasm(); console.log("common-wasm-eight-passed");process.exit(0);'
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true, timeout: 85000, maxBuffer: 32768 })
  assert.match(result, /common-wasm-eight-passed/)
})

test('百万伏特自动排轴入口具备4/4标记且不绕过当前装备与能量', { skip: !findExe(), timeout: 180000 }, async () => {
  const r = await runGcsimAxis({ calcable: commonMembers(team('neuv-furina').names), duration: 120, iterations: 1 })
  assert.equal(r.ok, true, r.reason)
  assert.equal(r.rotationMatch?.count, 4)
  assert.equal(r.rotationMatch?.presetId, 'common-neuv-furina')
  assert.doesNotMatch(r.script, /ignore_burst_energy=true/)
})
