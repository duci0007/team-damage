import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { TEAM_PRESETS, buildHybridPlans } from '../model/hybrid-rotations.js'
import { CONSTELLATION_CARRY_ROSTER, CONSTELLATION_SOURCES, phaseVariantsForSeed } from '../model/constellation-rotations.js'
import { buildReviewedPhases } from '../model/reviewed-phases.js'
import { actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'

const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const defaults = { duration: 120, frames, actionToGcsim, wrap: wrapEnergyAwareLoop }
const seed = id => TEAM_PRESETS.find(p => p.id === id)
const reviewed = plan => plan.matchCount === 4 && plan.reviewedTimeline

test('命座动作表覆盖会改变按键顺序的高人气角色，来源均为米游社正文', () => {
  for (const name of ['胡桃', '优菈', '荒泷一斗', '魈', '夜兰', '芙宁娜', '阿蕾奇诺', '恰斯卡', '瓦雷莎', '甘雨', '菲林斯', '兹白']) {
    assert.ok(CONSTELLATION_CARRY_ROSTER.includes(name), name)
    assert.ok(CONSTELLATION_SOURCES[name]?.length > 0, name)
    for (const ref of CONSTELLATION_SOURCES[name]) {
      assert.equal(ref.platform, 'miyoushe')
      assert.match(ref.postId, /^\d+$/)
      assert.ok(ref.title && ref.title.length > 2)
      assert.match(ref.url, /^https:\/\/www\.miyoushe\.com\/ys\/article\/\d+$/)
    }
  }
})

test('无命座不扩展候选；有命座时仅加入可执行的动作变体', () => {
  const eula = seed('classic-031')
  assert.deepEqual(phaseVariantsForSeed(eula, {}), [])
  assert.deepEqual(phaseVariantsForSeed(eula, { 优菈: 0 }), [])
  const variants = phaseVariantsForSeed(eula, { 优菈: 2 })
  assert.ok(variants.some(v => v.constellationVariant?.id === 'c2-hold-e-first'))
  for (const v of variants) {
    assert.ok(v.sourceRefs.every(r => r.platform === 'miyoushe' && r.postId && r.title))
    const plan = buildReviewedPhases({ ...defaults, seed: v, names: eula.names, main: eula.main, order: eula.order })
    assert.ok(plan?.body)
    assert.doesNotMatch(plan.body, /add stats|energy\s*=|reset/)
  }
})

test('主C零命时，辅助命座仍能生成独立候选', () => {
  const arle = seed('team-13')
  const yelan = phaseVariantsForSeed(arle, { 夜兰: 1 })
  assert.ok(yelan.some(v => v.constellationSupport?.includes('夜兰')))
  const yelanBody = yelan.find(v => v.constellationSupport?.includes('夜兰'))
  assert.equal(yelanBody.rotationPhases.find(p => p.owner === '夜兰').lines.filter(l => /yelan skill/.test(l)).length, 2)

  const huTao = seed('team-02')
  const furina = phaseVariantsForSeed(huTao, { 芙宁娜: 6 })
  const furinaBody = furina.find(v => v.constellationSupport?.includes('芙宁娜'))
  assert.ok(furinaBody)
  assert.match(furinaBody.rotationPhases.find(p => p.owner === '芙宁娜').lines.join('\n'), /furina attack:6/)
})

test('混合候选按当前命座加入分支，零命输出保持不变，旧分段仍在', () => {
  for (const [id, cons, idSuffix] of [
    ['team-13', { 阿蕾奇诺: 6 }, 'c6-refresh-e'],
    ['team-11', { 魈: 1 }, 'c1-three-skill'],
    ['team-11', { 魈: 6 }, 'c6-plunge-skill'],
    ['team-37', { 菲林斯: 1 }, 'c1-third-special-q'],
    ['classic-031', { 优菈: 2 }, 'c2-hold-e-first'],
  ]) {
    const s = seed(id)
    const base = buildHybridPlans({ ...defaults, names: s.names, cons: {}, presets: [s] }).filter(reviewed)
    const plans = buildHybridPlans({ ...defaults, names: s.names, cons, presets: [s] }).filter(reviewed)
    assert.ok(base.length >= 1, id)
    assert.ok(plans.some(p => !p.constellationVariant && !p.constellationSupport), id)
    assert.ok(plans.some(p => p.constellationVariant?.id === idSuffix), id + ':' + idSuffix)
    for (const p of plans) assert.doesNotMatch(p.body, /add stats|energy\s*=|reset/)
  }
  const s = seed('team-01')
  const base = buildHybridPlans({ ...defaults, names: s.names, presets: [s] }).map(p => p.body)
  const zero = buildHybridPlans({ ...defaults, names: s.names, cons: { 胡桃: 0 }, presets: [s] }).map(p => p.body)
  assert.deepEqual(base, zero)
})

test('高人气补充队均有真实来源、精确分段和可执行审查轴', () => {
  const ids = ['team-02', 'team-06', 'team-07', 'team-08', 'team-10', 'team-12', 'team-15', 'team-17',
    'team-20', 'team-21', 'team-22', 'team-23', 'team-24', 'team-25', 'team-26',
    'team-37', 'team-38', 'team-42', 'team-46', 'team-47']
  for (const id of ids) {
    const s = seed(id)
    assert.ok(s?.rotationPhases?.length, id)
    assert.ok(s.sourceRefs?.length, id)
    assert.ok(s.sourceRefs.every(r => r.platform === 'miyoushe' && r.postId && r.title), id)
    const p = buildHybridPlans({ ...defaults, names: s.names, presets: [s] }).find(reviewed)
    assert.ok(p && p.presetId === id, id)
  }
})

test('全部已登记固定队伍均有候选，六命变体不挤掉原分段基线', () => {
  for (const s of TEAM_PRESETS) {
    const base = buildHybridPlans({ ...defaults, names: s.names, presets: [s] })
    assert.ok(base.length, s.id)
    assert.equal(Math.max(...base.map(p => p.matchCount || 0)), 4, s.id)
    if (s.rotationPhases?.length) {
      assert.ok(base.some(p => p.reviewedTimeline && p.presetId === s.id), s.id)
      const cons = Object.fromEntries(s.names.map(n => [n, 6]))
      const c6 = buildHybridPlans({ ...defaults, names: s.names, cons, presets: [s] })
      assert.ok(c6.length, s.id)
      assert.ok(c6.some(p => p.reviewedTimeline && p.presetId === s.id && !p.constellationVariant && !p.constellationSupport), s.id)
    }
  }
})
