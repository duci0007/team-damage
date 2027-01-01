import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { MORE_COMMUNITY_TEAMS, moreCommunityRotationPlans } from '../model/more-community-rotations.js'
import { TEAM_PRESETS, rankTeamPresets, buildHybridPlans, searchHybrid } from '../model/hybrid-rotations.js'
import { actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { charSection, toGcsimChar } from '../model/config.js'
import { runEngine, findExe } from '../model/gcsim-engine.js'
import { applyStartEnergy } from '../model/gcsim-runner.js'
import { moreCommunityMembers } from '../tools/more-community-rotation-fixtures.mjs'
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const settings = { duration: 120, frames, actionToGcsim, wrap: wrapEnergyAwareLoop }
const config = (t, p, count = 1) => ['options iteration=' + count + ' workers=1 swap_delay=12 duration=120;',
  ...moreCommunityMembers(t.names).flatMap(charSection), 'target lvl=103 resist=0.1 pos=0,2.4 radius=2;', p.body].join('\n')

test('米游社新增十五队有来源且均精确匹配，倒序输入不改变候选', () => {
  assert.equal(MORE_COMMUNITY_TEAMS.length, 15)
  assert.equal(new Set(MORE_COMMUNITY_TEAMS.map(t => t.id)).size, 15)
  assert.equal(new Set(MORE_COMMUNITY_TEAMS.map(t => t.presetId)).size, 15)
  for (const t of MORE_COMMUNITY_TEAMS) {
    const p = moreCommunityRotationPlans({ names: t.names })
    assert.equal(p.length, 2)
    assert.deepEqual(p, moreCommunityRotationPlans({ names: t.names.slice().reverse() }))
    assert.equal(rankTeamPresets(t.names)[0].matchCount, 4)
    assert.ok(TEAM_PRESETS.some(x => x.id === t.presetId && t.names.every(n => x.names.includes(n))), t.id)
    assert.ok(t.sourceRefs.length >= 1)
    for (const ref of t.sourceRefs) {
      assert.match(ref.url, /^https:\/\/www\.miyoushe\.com\/ys\/article\/\d+$/)
      assert.equal(ref.postId, ref.url.match(/\d+$/)[0])
    }
    assert.match(t.text, /→/)
    for (const r of p) {
      assert.match(r.text, /→/)
      assert.equal(r.matchCount, 4)
      assert.equal(r.sourceRefs[0].postId, t.postId)
      assert.doesNotMatch(r.body, /add stats|add set|reset|energy every|ignore_burst_energy|resist=/)
      const actors = [...r.body.matchAll(/\b([a-z][a-z0-9]*)\s+(?:skill|burst|attack|charge|aim|high_plunge|walk)\b/g)].map(m => m[1])
      assert.ok(actors.every(id => t.names.map(toGcsimChar).includes(id)), t.id + ' var' + r.variant)
      assert.match(r.body, /while f\(\) < 7200/)
    }
  }
})

test('专项保留原机制候选预算，显式禁用预设和部分匹配不泄露整队轴', () => {
  for (const t of MORE_COMMUNITY_TEAMS) {
    const all = buildHybridPlans({ ...settings, names: t.names })
    assert.equal(all.filter(p => p.moreCommunityTeam).length, 2)
    assert.ok(all.some(p => !p.moreCommunityTeam && p.matchCount === 4), t.id)
    assert.ok(buildHybridPlans({ ...settings, names: t.names, presets: [] }).every(p => !p.moreCommunityTeam))
    assert.deepEqual(moreCommunityRotationPlans({ names: t.names.slice(0, 3) }), [])
  }
  for (const duration of [0, 9, 301, NaN, Infinity, '120']) {
    assert.deepEqual(moreCommunityRotationPlans({ names: MORE_COMMUNITY_TEAMS[0].names, duration }), [])
  }
  for (const duration of [10, 60, 300]) for (const t of MORE_COMMUNITY_TEAMS) {
    assert.match(moreCommunityRotationPlans({ names: t.names, duration })[0].body, new RegExp('while f\\(\\) < ' + duration * 60))
  }
  assert.deepEqual(moreCommunityRotationPlans({ names: ['流浪者', '流浪者', '杜林', '尼可'] }), [])
})

test('新增专项保留关键状态门控：流浪者状态、瓦雷莎强化Q、恰斯卡四炮、玛拉妮浪势、基尼奇夜魂、赛诺QTE与仆人连段', () => {
  const plan = id => moreCommunityRotationPlans({ names: MORE_COMMUNITY_TEAMS.find(t => t.id === id).names })
  let p = plan('wanderer-nicole-durin')
  assert.match(p[0].body, /wanderer charge;.*wanderer skill;/s)
  assert.match(p[0].body, /wanderer\.status\.windfavored-state/)
  assert.doesNotMatch(p[0].body, /nicole burst/)
  assert.match(p[1].body, /nicole burst/)
  p = plan('mavuika-xilonen-citlali-nicole')
  assert.match(p[0].body, /wait\(20\);\s*if \.mavuika\.burst\.ready/s)
  assert.match(p[1].body, /wait\(60\);/)
  assert.match(p[0].body + '\n' + p[1].body, /mavuika\.status\.mavuika-burst \|\| \.mavuika\.nightsoul\.points > 13/)
  p = plan('varesa-chevreuse-bennett-iansan')
  assert.match(p[0].body, /varesa skill, attack, high_plunge\[collision=1\]/)
  assert.match(p[0].body, /varesa\.energy >= 30 && \.varesa\.status\.apex-drive/)
  assert.match(p[0].body, /chevreuse skill\[hold=1\]/)
  p = plan('chasca-furina-bennett-xiangling')
  assert.match(p[0].body, /chasca aim:4/)
  assert.match(p[1].body, /xiangling skill;.*xiangling burst;.*bennett attack/s)
  p = plan('mualani-xiangling-kazuha-zhongli')
  assert.match(p[0].body, /mualani\.momentum >= 3/)
  assert.match(p[0].body, /mualani walk\[f=4\]/)
  assert.doesNotMatch(p[0].body, /xiangling burst/)
  assert.match(p[1].body, /xiangling burst/)
  p = plan('ganyu-xilonen-xiangling-bennett')
  assert.match(p[0].body, /ganyu skill;[\s\S]*xiangling skill;[\s\S]*xilonen skill;/)
  assert.match(p[0].body, /ganyu aim:3/)
  assert.match(p[1].body, /ganyu aim:4/)
  p = plan('kinich-emilie-nicole-durin')
  assert.match(p[0].body, /kinich\.nightsoul\.points >= 20/)
  assert.match(p[0].body, /kinich skill\[hold=1\]/)
  assert.match(p[0].body, /kinich attack\[direction=1\]/)
  p = plan('cyno-nahida-xingqiu-kuki')
  assert.match(p[0].body, /cyno\.status\.cyno-a1 && \.cyno\.skill\.ready/)
  assert.match(p[1].body, /cyno skill;[\s\S]*cyno burst;[\s\S]*cyno attack:4/)
  p = plan('arlecchino-fischl-chevreuse-nicole')
  assert.match(p[0].body, /wait\(18\);[\s\S]*arlecchino charge;/)
  assert.equal((p[0].body.match(/arlecchino attack:3, dash;/g) || []).length, 6)
  assert.match(p[1].body, /arlecchino attack:5, dash;/)
  p = plan('arlecchino-yelan-kazuha-bennett')
  assert.match(p[0].body, /kazuha burst;[\s\S]*bennett attack, skill;[\s\S]*bennett burst;/)
  assert.match(p[1].body, /bennett burst;[\s\S]*kazuha skill\[hold=1\]/)
  assert.match(p[1].body, /arlecchino attack:5, charge;/)
  p = plan('tighnari-yaemiko-nahida-zhongli')
  assert.match(p[0].body, /tighnari skill, aim:3/)
  assert.match(p[1].body, /tighnari skill, aim:2;[\s\S]*tighnari burst;[\s\S]*tighnari aim;/)
})

test('新增四人登记保留旧候选，且同档比较不强制选择社区候选', async () => {
  for (const t of MORE_COMMUNITY_TEAMS) {
    const original = buildHybridPlans({ ...settings, names: t.names,
      presets: TEAM_PRESETS.filter(p => p.origin !== 'miyoushe-text-candidate') })
    const all = buildHybridPlans({ ...settings, names: t.names })
    const tier = original.length ? Math.max(0, ...original.map(p => p.matchCount || 0)) : 0
    for (const p of original.filter(p => (p.matchCount || 0) === tier)) {
      const kept = all.find(r => r.body === p.body)
      assert.ok(kept, t.id)
      if (TEAM_PRESETS.some(x => x.id === t.presetId && x.origin === 'miyoushe-text-candidate')) {
        assert.equal(kept.matchCount, 4)
        assert.equal(kept.preservedBaseline, true)
        assert.equal(kept.originalMatchCount, tier)
      }
    }
  }
  const plans = [{ body: 'old', matchCount: 4, source: 'old' }, { body: 'new', matchCount: 4, source: 'new' }]
  const best = await searchHybrid({ plans, duration: 120, evaluate: async body => ({ dps: body === 'old' ? 100 : 80 }) })
  assert.equal(best.body, 'old')
})

for (const t of MORE_COMMUNITY_TEAMS) test(t.label + '：新增两条专项均可执行120秒并在100秒后继续造成伤害', { skip: !findExe(), timeout: 90000 }, async () => {
  for (const p of moreCommunityRotationPlans({ names: t.names })) {
    const r = await runEngine(config(t, p), { prefer: 'exe', sample: true })
    assert.ifError(r.error)
    assert.equal(r.stats.iterations, 1)
    assert.ok(Math.abs(r.stats.duration.mean - 120) < 0.03)
    assert.ok(r.stats.dps.mean > 0)
    assert.ok(r.sampleLogs.some(l => l.event === 'damage' && l.frame > 6000), t.id)
    const mainIndex = t.names.indexOf(t.main)
    assert.ok(r.sampleLogs.some(l => l.event === 'damage' && l.char_index === mainIndex), t.id)
  }
})

test('零开局能量不注入大招能量，散兵/恰斯卡/玛拉妮/仆人超载仍持续出伤', { skip: !findExe(), timeout: 90000 }, async () => {
  for (const id of ['wanderer-nicole-durin', 'chasca-furina-bennett-xiangling',
    'mualani-xiangling-kazuha-zhongli', 'arlecchino-fischl-chevreuse-nicole']) {
    const t = MORE_COMMUNITY_TEAMS.find(t => t.id === id)
    const p = moreCommunityRotationPlans({ names: t.names })[0]
    const r = await runEngine(applyStartEnergy(config(t, p), 0), { prefer: 'exe', sample: true })
    assert.ifError(r.error)
    assert.ok(r.stats.dps.mean > 0)
    assert.ok(r.sampleLogs.some(l => l.event === 'damage' && l.frame > 6000), id)
    assert.ok(r.sampleLogs.filter(l => l.event === 'action' && l.logs?.action === 'burst').every(l => l.frame > 0))
  }
})

test('原生实际迭代数取脚本而不是仅传opts，新增轴复验配置计数生效', { skip: !findExe(), timeout: 60000 }, async () => {
  const t = MORE_COMMUNITY_TEAMS[0]
  const p = moreCommunityRotationPlans({ names: t.names })[0]
  const r = await runEngine(config(t, p, 3), { prefer: 'exe', iterations: 3 })
  assert.ifError(r.error)
  assert.equal(r.stats.iterations, 3)
})

test('十五队专项均可走WASM后端，隔离Go定时器', { timeout: 150000 }, () => {
  const mod = new URL('../model/more-community-rotations.js', import.meta.url).href
  const engine = new URL('../model/gcsim-engine.js', import.meta.url).href
  const fixture = new URL('../tools/more-community-rotation-fixtures.mjs', import.meta.url).href
  const cfg = new URL('../model/config.js', import.meta.url).href
  const code = 'import assert from "node:assert/strict"; import {MORE_COMMUNITY_TEAMS,moreCommunityRotationPlans} from ' + JSON.stringify(mod) + ';' +
    'import {runEngine,disposeWasm} from ' + JSON.stringify(engine) + '; import {moreCommunityMembers} from ' + JSON.stringify(fixture) + '; import {charSection} from ' + JSON.stringify(cfg) + ';' +
    'for(const t of MORE_COMMUNITY_TEAMS){const header=["options iteration=1 workers=1 swap_delay=12 duration=120;",...moreCommunityMembers(t.names).flatMap(m=>charSection(m)),"target lvl=103 resist=0.1 pos=0,2.4 radius=2;"].join("\\n");' +
    'const r=await runEngine(header+"\\n"+moreCommunityRotationPlans({names:t.names})[0].body,{prefer:"wasm",iterations:1});assert.ifError(r.error);assert.ok(r.stats.dps.mean>0);}' +
    'await disposeWasm();console.log("more-community-wasm-fifteen-passed");process.exit(0);'
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', code], { windowsHide: true, encoding: 'utf8', timeout: 145000, maxBuffer: 32768 })
  assert.match(result, /more-community-wasm-fifteen-passed/)
})
