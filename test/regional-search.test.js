import test from 'node:test'
import assert from 'node:assert/strict'
import { REGIONAL_ROSTER, regionalPlans, regionalSupport, searchRegional } from '../model/regional-search.js'
import { actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { REGIONAL_CASES } from './fixtures/regional-cases.js'
const plansFor = (names, extra = {}) => regionalPlans({ names, duration: 120, actionToGcsim, wrap: wrapEnergyAwareLoop, ...extra })

test('三个区域29人及9位关联角色逐一有固定四人夹具和可执行候选', () => {
  const names = Object.values(REGIONAL_ROSTER).flat()
  assert.equal(names.length, 38)
  assert.equal(new Set(names).size, 38)
  assert.deepEqual(REGIONAL_CASES.map(c => c.focal), names)
  for (const c of REGIONAL_CASES) {
    const plans = plansFor(c.names)
    assert.ok(plans.length > 0 && plans.length <= 36, c.focal)
    assert.equal(new Set(plans.map(p => p.body)).size, plans.length)
    assert.ok(plans.every(p => p.body.includes('f() < 7200') && p.order.length === 3))
    assert.ok(plans.every(p => !/(?:^|[;{}])\s*(?:options|target|energy|\w+\s+(?:char|add))\b/m.test(p.body)))
  }
})

test('辅助六排列且输入顺序不影响候选；非法队伍及短轴保持旧路径', () => {
  const names = ['玛薇卡', '希诺宁', '班尼特', '茜特菈莉']
  const a = plansFor(names), b = plansFor(names.slice().reverse())
  assert.deepEqual(a, b)
  assert.equal(new Set(a.map(p => p.order.join('/'))).size, 6)
  for (const bad of [[], ['爱诺', '爱诺', '菲林斯', '砂糖'], ['不存在', ...names.slice(1)]]) assert.deepEqual(plansFor(bad), [])
  for (const duration of [0, -1, 20, NaN, Infinity, '120', 301]) assert.deepEqual(plansFor(names, { duration }), [])
  assert.deepEqual(plansFor(['胡桃', '夜兰', '行秋', '钟离']), [])
})

test('辅助状态保留：希诺宁不丢N2、瓦列里EA绑定、米提亚和女皇不用站场形态', () => {
  const support = (n, style = 0) => regionalSupport(n, [n], actionToGcsim, style).lines.join('\n')
  assert.match(support('希诺宁', 1), /skill;.*burst\.ready.*attack:2/s)
  assert.match(support('瓦列里', 1), /skill\.cd == 0 \{ valeriy skill, attack;/)
  assert.match(support('米提亚'), /skill\[hold=0\]/)
  assert.doesNotMatch(support('米提亚'), /charge/)
  assert.match(support('安娜丝塔夏'), /skill\[hold=0\]/)
  assert.doesNotMatch(support('安娜丝塔夏'), /attack|hold=1/)
  assert.match(support('妮露'), /skill:4/)
})

test('玛拉妮只满层咬、基尼奇有E内Q、伊法持续射击而非三次后等待', () => {
  const one = n => plansFor(REGIONAL_CASES.find(c => c.focal === n).names).filter(p => p.main === n).map(p => p.body).join('\n')
  assert.match(one('玛拉妮'), /momentum >= 3/)
  assert.match(one('基尼奇'), /kinich skill;\s*}\s*if \.kinich\.burst\.ready.*while \.kinich\.nightsoul\.state/s)
  assert.match(one('伊法'), /while \.ifa\.nightsoul\.state && f\(\) < 7200 \{ ifa attack;/)
  assert.match(one('恰斯卡'), /aim\[bullets=6\]:5/)
  assert.match(one('薇斯纳'), /while \.vesna\.armed && f\(\) < 7200/)
  assert.match(one('奈芙尔'), /charge\[hold=60\], dash/)
})

test('区域复验使用同预算对照；筛选成绩再高也不得直接替换原轴', async () => {
  const original = { body: 'old', dps: 100, source: '旧轴', text: '旧动作' }
  const calls = [], warnings = []
  const evaluate = async (body, duration, count) => {
    calls.push([body, duration, count])
    return { body, dps: count === 20 ? 999 : body === 'old' ? 100 : 99, dpsSD: 1 }
  }
  const best = await searchRegional({ plans: [{ body: 'new' }], original, duration: 120, iterations: 300, evaluate, warnings })
  assert.equal(best.body, 'old')
  assert.deepEqual(calls, [['new', 120, 20], ['old', 120, 300], ['new', 120, 300]])
  assert.match(warnings[0], /保留旧轴/)
})

test('小差异保留旧轴；显著提升采用复验新轴；失败不得伪造成提升', async () => {
  const original = { body: 'old', dps: 100 }
  const run = (gain, sd = 0, failOld = false) => searchRegional({
    plans: [{ body: 'new' }], original, duration: 120, iterations: 100,
    evaluate: async body => failOld && body === 'old' ? null : ({ body, dps: body === 'old' ? 100 : 100 + gain, dpsSD: sd }),
  })
  assert.equal((await run(0.3)).body, 'old')
  assert.equal((await run(1, 10)).body, 'old')
  assert.equal((await run(4, 1)).body, 'new')
  assert.equal((await run(20, 0, true)), original)
})
