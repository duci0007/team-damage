import test from 'node:test'
import assert from 'node:assert/strict'
import { isMeltTeam, meltPlan, meltSample, searchMelt } from '../model/melt-search.js'

test('仅目标队启用融化搜索；按装备拾取和按时长续轮', () => {
  assert.ok(isMeltTeam(['玛薇卡','希诺宁','班尼特','茜特菈莉']))
  assert.ok(!isMeltTeam(['胡桃','希诺宁','班尼特','茜特菈莉']))
  const { body } = meltPlan(90, { pickup: false, guard: 12 })
  assert.ok(body.includes('while f() < 5400') && body.includes('deadline = f() + 12'))
  assert.ok(!body.includes('pick_up_crystallize'))
  assert.equal(body.split('charge_cancel=1').length-1, 4)
})

test('附着样本忽略无附着的冰伤、区分融化归属', () => {
  const hit = (frame,abil,amp) => ({ frame, event: 'damage', char_index: 0, logs: { abil, amp } })
  const app = (frame,abil,applied_ele) => ({ frame, event: 'element', msg: 'application', char_index: 0, logs: { abil, applied_ele, after: ['pyro: 6.904'] } })
  const ca = 'Flamestrider Charged Attack (Cyclic)'
  const r = meltSample([hit(557,'Sunfell Slice','melt'),hit(586,ca),app(586,ca,'pyro'),hit(600,'Frostfall Storm DMG'),hit(603,'Frostfall Storm DMG','melt'),app(603,'Frostfall Storm DMG','cryo')])
  assert.deepEqual([r.gap,r.qMelt,r.caMelt,r.charges],[17,1,0,1])
})

test('按有效挂冰帧差搜索；复验劣于原轴时不替换', async () => {
  const seen = []
  const original = { body: 'baseline', source: '原轴' }
  const result = await searchMelt({ duration: 120, original, warnings: [], evaluate: async (body,d,n) => {
    seen.push(body)
    return { body, dps: n === 30 ? 300 : body === 'baseline' ? 200 : 100, sample: { gap: 17, tail: 0 } }
  } })
  assert.ok(seen.some(s => s.includes('wait(18);')))
  assert.equal(result.body, original.body)
})

test('低分初筛不淘汰EAQ就绪分支，复验保留高分轴', async () => {
  const target = meltPlan(120, { guard:12, ice:'skill, attack, burst', iceReady:true, hold:0, pickup:true })
  const best = await searchMelt({duration:120, iterations:500, pickup:true, warnings:[], evaluate: async (body,d,n) => ({body, dps:body === target.body ? (n === 500 ? 200 : 1) : 100})})
  assert.equal(best.body,target.body)
})

test('单、双衔接独立组合，Q前重击不提前放火环，保留等待与拾取条件', () => {
  const { body } = meltPlan(120,{ beforeQ:true, iceReady:true, guard:12, pattern:'DSNS', finishWait:32, pickup:false })
  assert.ok(body.startsWith('active bennett;'))
  assert.equal(body.match(/mavuika skill/g).length,1)
  assert.ok(body.includes('citlali attack;') && body.includes('mavuika skill[hold=1], charge, burst;'))
  assert.ok(body.indexOf('citlali attack;') < body.indexOf('mavuika skill'))
  assert.equal(body.match(/charge_cancel=1/g).length,3)
  assert.equal(body.match(/nightsoul.points/g).length,1)
  assert.ok(body.includes('wait(32);') && !body.includes('pick_up_crystallize'))
})

test('两种起手各覆盖16种衔接，按复验队伍DPS而非融化数决定是否采用混合轴', async () => {
  const seen = new Set()
  const target = meltPlan(120,{beforeQ:true, guard:12, iceReady:true, hold:0, finishWait:32, pattern:'SDDS'})
  const best = await searchMelt({ duration:120, pickup:true, iterations:500, warnings:[], original:{body:'old'},
    evaluate: async (body,d,n) => {
      assert.equal(d,120)
      seen.add(body)
      return {body, dps: body === target.body ? 300 : 200, sample: {caMelt:body === target.body ? 0 : 20}}
    } })
  assert.equal(best.body,target.body)
  for (const beforeQ of [true,false]) for (let i=0;i<16;i++) {
    const pattern = i.toString(2).padStart(4,'0').replaceAll('0','D').replaceAll('1','S')
    const options = beforeQ ? {beforeQ,guard:12,iceReady:true,finishWait:32} : {}
    assert.ok(seen.has(meltPlan(120,{...options,hold:0,pattern}).body))
  }
})
