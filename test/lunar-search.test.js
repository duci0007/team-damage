import test from 'node:test'
import assert from 'node:assert/strict'
import { lunarPlans } from '../model/lunar-search.js'
import { Gcsim, extractHitBuffs, lunarBuffAudit } from '../model/gcsim.js'
import { candidates } from '../model/recommend.js'

test('月反应：三位主C均覆盖六种辅助顺序，按轴长循环，保留充能门控', () => {
  for (const [main, partner, count, move] of [['奈芙尔','菈乌玛',24,'nefer charge:3'],['菲林斯','伊涅芙',18,'flins skill, skill'],['兹白','莉奈娅',18,'zibai attack:4']]) {
    const plans = lunarPlans([main,partner,'哥伦比娅','砂糖'],90).filter(p => p.kind === 'base')
    assert.equal(new Set(plans.map(p=>p.body)).size,count)
    assert.equal(new Set(plans.map(p=>p.text.split(main)[0])).size,6)
    assert.ok(plans[0].body.includes(move))
    assert.ok(plans.every(p=>p.body.includes('f() < 5400') && p.body.includes('.burst.ready')))
  }
})
test('无水、无主C或重复面板不启用月反应专项', () => {
  for (const s of ['兹白 钟离 莉奈娅 五郎','爱诺 砂糖 钟离 五郎','菲林斯 爱诺 爱诺 砂糖']) assert.deepEqual(lunarPlans(s.split(' '),120),[])
})
test('月绽放缺哥伦比娅时仍按本账号的爱诺组队', () => {
  const roster = ['奈芙尔','菈乌玛','爱诺','砂糖','妮露','钟离'].map(name=>({name,level:90,elem:name==='爱诺'||name==='妮露'?'hydro':'geo'}))
  const first = candidates(roster,'奈芙尔',1)[0]
  assert.ok(first.some(m=>m.elem==='hydro') && first.every(m=>roster.includes(m)))
})

test('菲林斯按面板比较短轴和砂糖尾轴，不依赖输入顺序', () => {
  const plans = lunarPlans(['砂糖','哥伦比娅','伊涅芙','菲林斯'], 120)
  assert.equal(new Set(plans.map(p => p.body)).size, 45)
  const short = plans.filter(p => p.probe)
  assert.equal(short.length, 1)
  assert.match(short[0].body, /flins attack:2;/)
  assert.doesNotMatch(short[0].body, /qEnd|sucrose attack:/)
  assert.ok(plans.some(p => p.body.includes('f() + 18') && p.body.includes('sucrose attack:2, charge;')))
  assert.equal(lunarPlans(['奈芙尔','芙宁娜','菈乌玛','哥伦比娅'],120).filter(p => !p.body.includes('.furina.burst.ready')).length, 6)
})

test('逐击增益：平铺、同名的前置与减抗分开，过滤未触发、空字段和残缺配对', () => {
  const logs = {
    abil: 'test', 'attack-tag': 34, damage: 321,
    'gleaming-moon-devotion-em': ['status: added', 'expiry_frame: 555', 'em: 120'],
    pre_damage_mods: ['x', ['status: rejected'], 'geo-res', ['status: added', 'expiry_frame: -1', 'dmg%: 0.15']],
    resist_mods: ['geo-res', ['status: added', 'amount: -0.2'], 'incomplete']
  }
  assert.deepEqual(extractHitBuffs({ resist_mods: null }), [])
  const e = { event: 'damage', char_index: 1, frame: 43, logs }
  const entries = [e, { ...e, char_index: 0 }, { ...e, logs: { ...logs, 'attack-tag': 1 } }, { ...e, logs: { ...logs, damage: 0 } }]
  const [r] = lunarBuffAudit(entries, ['莉奈娅', '兹白'])
  assert.equal(r.hits, 1)
  assert.deepEqual(r.buffs.map(b => b.group), ['stats', 'pre_damage_mods', 'resist_mods'])
  const calc = { event: 'calc', char_index: 1, frame: 43, logs: { abil: 'test', react_bonus: 0.8, react_base_dmg_bonus: 0.35 } }
  const { hits } = Gcsim.prototype.damageLogs.call({ sample: () => ({ logs: [e, calc] }) }, '')
  assert.equal(hits[0].damage, 321)
  assert.equal(hits[0].zones.reactBaseDmgBonus, 0.35)
  assert.equal(hits[0].zones.reactBonus, 0.8)
  assert.equal(hits[0].buffs[1].permanent, true)
  assert.equal(hits[0].buffs[0].expiryFrame, 555)
  assert.equal(hits[0].buffs.length, 3)
})
