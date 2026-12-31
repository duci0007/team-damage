import test from 'node:test'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { TEAM_PRESETS, buildHybridPlans, rankTeamPresets } from '../model/hybrid-rotations.js'
import { buildReviewedPhases } from '../model/reviewed-phases.js'
import { actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const defaults = { duration: 120, frames, actionToGcsim, wrap: wrapEnergyAwareLoop }
const byLabel = label => TEAM_PRESETS.find(p => p.label === label)

test('社区分段轴来源可追溯，成员唯一且每段仅引用自身，不出现免费属性或能量', () => {
  const seeds = TEAM_PRESETS.filter(p => p.rotationPhases)
  assert.ok(seeds.length >= 80)
  assert.equal(new Set(TEAM_PRESETS.map(p => p.id)).size, TEAM_PRESETS.length)
  for (const s of seeds) {
    assert.equal(new Set(s.names).size, 4)
    assert.deepEqual(s.names.slice().sort(), s.order.slice().sort())
    assert.ok(s.sourceRefs.every(r => r.platform === 'miyoushe' && r.postId && r.title))
    assert.ok(s.rotationPhases.every(p => s.names.includes(p.owner) && p.lines.length))
    const r = buildReviewedPhases({ ...defaults, seed: s, names: s.names, main: s.main, order: s.order })
    assert.ok(r?.body, s.label)
  }
})

test('完整队保留多次访问：申鹤补冰翎、那维莱特中途刷新扩散、优菈雷神双站场', () => {
  for (const [label, owner] of [['神鹤万心', '申鹤'], ['那皇万钟', '枫原万叶'], ['优雷修米', '雷电将军']]) {
    const seed = byLabel(label)
    const plans = buildHybridPlans({ ...defaults, names: seed.names })
    const p = plans.find(p => p.matchCount === 4 && p.reviewedTimeline && p.presetId === seed.id)
    assert.ok(p, label)
    assert.ok(p.phaseOwners.filter(n => n === owner).length > 1, label)
  }
})

test('三人替换移除缺席者全部分段，不留双站场旧队友；不足三人不借分段轴', () => {
  const seed = byLabel('优雷修米')
  const names = seed.names.map(n => n === '雷电将军' ? '北斗' : n)
  const p = buildHybridPlans({ ...defaults, names, presets: [seed] }).find(p => p.reviewedTimeline)
  assert.ok(p)
  assert.equal(p.matchCount, 3)
  assert.doesNotMatch(p.body, /\braiden\b/)
  assert.match(p.body, /beidou (?:skill|burst)/)
  assert.deepEqual(p.replacement, { removed: ['雷电将军'], added: ['北斗'] })
  const less = ['优菈', '米卡', '丽莎', '琴']
  assert.deepEqual(rankTeamPresets(less, [seed]), [])
  assert.ok(buildHybridPlans({ ...defaults, names: less, presets: [seed] }).every(p => !p.reviewedTimeline))
})

test('三人核心插入万叶不虚构挂火和扩火成功，缺席岩角色全部删除', () => {
  const seed = byLabel('胡行夜钟')
  const names = ['胡桃', '行秋', '夜兰', '枫原万叶']
  const plans = buildHybridPlans({ ...defaults, names, presets: [seed] })
  assert.ok(plans.length)
  for (const p of plans) assert.doesNotMatch(p.body, /\bzhongli\b/)
  // 无独立火辅助时不承诺扩火成功；真实水/火扩散由引擎，不写减抗。
  assert.ok(plans.every(p => !/add stats|resist=/.test(p.body)))
})

test('分段安全校验拒绝跨成员命令、跨成员状态及属性注入', () => {
  const original = byLabel('那皇万钟')
  for (const line of ['raiden skill;', 'if .raiden.burst.ready { neuvillette attack; }', 'add stats atk=100;']) {
    const seed = { ...original, rotationPhases: [{ owner: '那维莱特', stage: 'carry', lines: [line] }] }
    assert.equal(buildReviewedPhases({ ...defaults, seed, names: seed.names, main: seed.main, order: seed.order }), null)
  }
})

test('近战与下落受真实状态门控，不能因攻略写了连段就跳过动作前提', () => {
  const diluc = byLabel('卢芙闲万').rotationPhases.find(p => p.owner === '迪卢克' && p.stage === 'carry').lines.join('\n')
  assert.match(diluc, /jump; wait\(1\); if \.airborne \{ diluc low_plunge/)
  const childe = byLabel('万达国际').rotationPhases.find(p => p.owner === '达达利亚' && p.stage === 'carry').lines.join('\n')
  assert.match(childe, /if \.tartaglia.status.tartagliamelee \{ tartaglia attack:2, charge/)
  const bennett = byLabel('万达国际').rotationPhases.find(p => p.owner === '班尼特').lines.join('\n')
  assert.ok(bennett.includes('burst') && !bennett.includes('skill'), '双扩散开场不能提前用E清掉水底')
})

test('本轮角色范围逐一保留检索记录，不把代表队伍覆盖说成全部玩法最优', () => {
  const r = JSON.parse(fs.readFileSync(new URL('../data/classic-rotation-research.json', import.meta.url)))
  assert.equal(r.roster.length, 91)
  assert.equal(new Set(r.roster.map(c => c.name)).size, 91)
  assert.ok(r.roster.every(c => c.searches.every(s => s.status === 200 && s.retcode === 0)))
  assert.ok(r.roster.every(c => c.representedBy.length && c.status === 'represented-in-candidate-not-every-role-optimized'))
  assert.ok(r.teams.some(c => c.communityStatus === 'mechanism-compatible-option-not-certified-common'))
})
