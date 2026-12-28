import test from 'node:test'
import assert from 'node:assert/strict'
import { drivers, channels, starPlans, fieldActive } from '../model/star-search.js'
import { wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
const elem = { 莱欧斯利:'cryo', 赛诺:'electro', 奥黛塔:'cryo', 七七:'cryo', 北斗:'electro', 米提亚:'electro', 桑多涅:'cryo', 薇斯纳:'anemo', 梦见月瑞希:'anemo' }
const members = str => str.split(' ').map(name => ({name, elem:elem[name]}))
test('极星辉域：冰雷与星超导转换角色缺一不可，不能用星扩散替代', () => {
  assert.deepEqual(drivers(members('莱欧斯利 七七 北斗 砂糖')), [])
  assert.deepEqual(drivers(members('赛诺 七七 北斗 薇斯纳')), ['薇斯纳'])
  assert.deepEqual(drivers(members('莱欧斯利 七七 奥黛塔 砂糖')), [])
  assert.deepEqual(drivers(members('莱欧斯利 赛诺 奥黛塔 砂糖')), ['莱欧斯利','赛诺'])
  assert.ok(fieldActive({'Hit (Stellar-Conduct)':{mean:100}}))
  assert.ok(!fieldActive({'Stellar Swirl':{mean:100}}))
})
test('多主C分别试站场与后台', () => {
  const team = members('梦见月瑞希 桑多涅 米提亚 奥黛塔')
  assert.deepEqual(channels(team),{field:true,swirl:true})
  assert.equal(drivers(team).length,3)
  for (const n of drivers(team)) {
    const plans = starPlans(team,n,120,wrapEnergyAwareLoop)
    assert.equal(new Set(plans.map(p=>p.body)).size,12)
    assert.ok(plans.every(p=>p.order.at(-1)===n && p.body.includes('7200')))
  }
})
