import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { COMMUNITY_TEAMS, communityRotationPlans } from '../model/community-rotations.js'
import { TEAM_PRESETS, rankTeamPresets, buildHybridPlans, searchHybrid } from '../model/hybrid-rotations.js'
import { actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { charSection, toGcsimChar } from '../model/config.js'
import { runEngine, findExe } from '../model/gcsim-engine.js'
import { applyStartEnergy } from '../model/gcsim-runner.js'
import { communityMembers } from '../tools/community-rotation-fixtures.mjs'
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const settings = { duration: 120, frames, actionToGcsim, wrap: wrapEnergyAwareLoop }
const config = (t, p, count = 1) => ['options iteration=' + count + ' workers=1 swap_delay=12 duration=120;',
  ...communityMembers(t.names).flatMap(charSection), 'target lvl=103 resist=0.1 pos=0,2.4 radius=2;', p.body].join('\n')

test('米游社十二队有来源且均精确匹配，倒序输入不改变候选', () => {
  assert.equal(COMMUNITY_TEAMS.length, 12)
  for (const t of COMMUNITY_TEAMS) {
    const p = communityRotationPlans({ names: t.names })
    assert.equal(p.length, 2)
    assert.deepEqual(p, communityRotationPlans({ names: t.names.slice().reverse() }))
    assert.equal(rankTeamPresets(t.names)[0].matchCount, 4)
    assert.match(t.source, /^https:\/\/www\.miyoushe\.com\/ys\/article\/\d+$/)
    for (const r of p) {
      assert.match(r.text, /→/)
      assert.equal(r.matchCount, 4)
      assert.equal(r.sourceRefs[0].postId, t.postId)
      assert.doesNotMatch(r.body, /add stats|add set|reset|energy every|ignore_burst_energy|resist=/)
      const actors = [...r.body.matchAll(/\b([a-z][a-z0-9]*)\s+(?:skill|burst|attack|charge|high_plunge)\b/g)].map(m => m[1])
      assert.ok(actors.every(id => t.names.map(toGcsimChar).includes(id)))
      assert.match(r.body, /while f\(\) < 7200/)
    }
  }
})

test('专项保留原机制候选预算，显式禁用预设和部分匹配不泄露整队轴', () => {
  for (const t of COMMUNITY_TEAMS) {
    const all = buildHybridPlans({ ...settings, names: t.names })
    assert.equal(all.filter(p => p.communityTeam).length, 2)
    assert.ok(all.some(p => !p.communityTeam && p.matchCount === 4), t.id)
    assert.ok(buildHybridPlans({ ...settings, names: t.names, presets: [] }).every(p => !p.communityTeam))
    assert.deepEqual(communityRotationPlans({ names: t.names.slice(0, 3) }), [])
  }
  for (const duration of [0, 9, 301, NaN, Infinity, '120']) assert.deepEqual(communityRotationPlans({ names: COMMUNITY_TEAMS[0].names, duration }), [])
  for (const duration of [10, 60, 300]) for (const t of COMMUNITY_TEAMS) assert.match(
    communityRotationPlans({ names: t.names, duration })[0].body, new RegExp('while f\\(\\) < ' + duration * 60))
  assert.deepEqual(communityRotationPlans({ names: ['宵宫', '宵宫', '云堇', '钟离'] }), [])
})

test('连段保留宵宫第五段、实际追忆能量、奥兹续期和克洛琳德QEE/三AE状态门控', () => {
  for (const t of COMMUNITY_TEAMS) {
    const p = communityRotationPlans({ names: t.names })
    if (t.main === '宵宫') {
      for (const r of p) assert.match(r.body, /yoimiyaskill > 100.*yoimiya attack:5, dash/)
      assert.doesNotMatch(p[0].body, /yoimiya burst/)
      assert.match(p[1].body, /if \.yoimiya.burst.ready.*yoimiya burst/)
    }
    if (t.main === '克洛琳德') {
      assert.match(p[0].body, /clorinde burst, skill, skill/)
      assert.match(p[0].body, /clorinde-night-watch > 55/)
      assert.match(p[0].body, /clorinde attack:3/)
      assert.ok(p[1].body.indexOf('clorinde burst') > p[1].body.indexOf('clorinde attack:3'))
    }
    if (t.names.includes('菲谢尔')) assert.match(p[0].body, /if !.fischl.status.oz-active/)
  }
})

test('同档比较不强制选择社区候选，新增前的既有精确队仍在候选中', async () => {
  for (const names of [COMMUNITY_TEAMS[0].names, COMMUNITY_TEAMS.at(-1).names]) {
    const original = buildHybridPlans({ ...settings, names, presets: TEAM_PRESETS.filter(p => p.origin !== 'miyoushe-text-candidate') }).filter(p => p.matchCount === 4)
    const all = buildHybridPlans({ ...settings, names })
    assert.ok(original.every(p => all.some(r => r.body === p.body)))
  }
  const plans = [{ body: 'old', matchCount: 4, source: 'old' }, { body: 'new', matchCount: 4, source: 'new' }]
  const best = await searchHybrid({ plans, duration: 120, evaluate: async body => ({ dps: body === 'old' ? 100 : 80 }) })
  assert.equal(best.body, 'old')
})

test('新增四人登记也保留此前低匹配基线，不靠匹配档位强行挤掉更高分旧轴', async () => {
  for (const t of COMMUNITY_TEAMS.filter(t => TEAM_PRESETS.some(p => p.id === t.presetId && p.origin === 'miyoushe-text-candidate'))) {
    const old = buildHybridPlans({ ...settings, names: t.names, presets: TEAM_PRESETS.filter(p => p.origin !== 'miyoushe-text-candidate') })
    const tier = Math.max(...old.map(p => p.matchCount || 0))
    const all = buildHybridPlans({ ...settings, names: t.names })
    for (const p of old.filter(p => p.matchCount === tier)) {
      const kept = all.find(r => r.body === p.body)
      assert.equal(kept.matchCount, 4, t.id)
      assert.equal(kept.originalMatchCount, tier)
      assert.equal(kept.preservedBaseline, true)
    }
    const preserved = all.find(p => p.preservedBaseline)
    const result = await searchHybrid({ plans: all, duration: 120, evaluate: async body => ({ dps: body === preserved.body ? 1000 : 1 }) })
    assert.equal(result.body, preserved.body)
  }
})

for (const t of COMMUNITY_TEAMS) test(t.label + '：两条专项均可执行120秒并在100秒后继续造成伤害', { skip: !findExe(), timeout: 60000 }, async () => {
  for (const p of communityRotationPlans({ names: t.names })) {
    const r = await runEngine(config(t, p), { prefer: 'exe', sample: true })
    assert.ifError(r.error)
    assert.equal(r.stats.iterations, 1)
    assert.ok(Math.abs(r.stats.duration.mean - 120) < 0.03)
    assert.ok(r.stats.dps.mean > 0)
    assert.ok(r.sampleLogs.some(l => l.event === 'damage' && l.frame > 6000))
    const index = t.names.indexOf(t.main)
    assert.ok(r.sampleLogs.filter(l => l.event === 'action' && l.char_index === index && l.logs?.action === 'skill').length > 2)
  }
})

test('零开局能量不注入大招能量，种门及超载不因能量不足阻塞', { skip: !findExe(), timeout: 60000 }, async () => {
  for (const id of ['yoimiya-double-hydro', 'clorinde-overload', 'nilou-budget', 'ayato-hyperbloom']) {
    const t = COMMUNITY_TEAMS.find(t => t.id === id), p = communityRotationPlans({ names: t.names })[0]
    const r = await runEngine(applyStartEnergy(config(t, p), 0), { prefer: 'exe', sample: true })
    assert.ifError(r.error)
    assert.ok(r.stats.dps.mean > 0)
    assert.ok(r.sampleLogs.some(l => l.event === 'damage' && l.frame > 6000))
    assert.ok(r.sampleLogs.filter(l => l.event === 'action' && l.logs?.action === 'burst').every(l => l.frame > 0))
  }
})

test('原生实际迭代数取脚本而非仅传opts，社区轴复验配置计数生效', { skip: !findExe(), timeout: 60000 }, async () => {
  const t = COMMUNITY_TEAMS[0], p = communityRotationPlans({ names: t.names })[0]
  const r = await runEngine(config(t, p, 3), { prefer: 'exe', iterations: 3 })
  assert.ifError(r.error); assert.equal(r.stats.iterations, 3)
})

test('十二队专项均可走WASM后端，隔离Go定时器', { timeout: 110000 }, () => {
  const mod = new URL('../model/community-rotations.js', import.meta.url).href
  const engine = new URL('../model/gcsim-engine.js', import.meta.url).href
  const fixture = new URL('../tools/community-rotation-fixtures.mjs', import.meta.url).href
  const cfg = new URL('../model/config.js', import.meta.url).href
  const code = 'import assert from "node:assert/strict"; import {COMMUNITY_TEAMS,communityRotationPlans} from ' + JSON.stringify(mod) + ';' +
    'import {runEngine,disposeWasm} from ' + JSON.stringify(engine) + '; import {communityMembers} from ' + JSON.stringify(fixture) + '; import {charSection} from ' + JSON.stringify(cfg) + ';' +
    'for(const t of COMMUNITY_TEAMS){const header=["options iteration=1 workers=1 swap_delay=12 duration=120;",...communityMembers(t.names).flatMap(m=>charSection(m)),"target lvl=103 resist=0.1 pos=0,2.4 radius=2;"].join("\\n");' +
    'const r=await runEngine(header+"\\n"+communityRotationPlans({names:t.names})[0].body,{prefer:"wasm",iterations:1});assert.ifError(r.error);assert.ok(r.stats.dps.mean>0);}' +
    'await disposeWasm();console.log("community-wasm-twelve-passed");process.exit(0);'
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', code], { windowsHide: true, encoding: 'utf8', timeout: 105000, maxBuffer: 32768 })
  assert.match(result, /community-wasm-twelve-passed/)
})
