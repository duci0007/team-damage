import test from 'node:test'
import assert from 'node:assert/strict'
import {equipmentWarnings,resolveEquipment,EquipmentError,charSection,injectMiao} from '../model/config.js'
const member=(weapon,sets={})=>({name:'迪卢克',char:{name:'迪卢克',weaponType:'claymore'},sets,av:{level:90,weapon:{name:weapon,affix:1,level:90},attr:{},talent:{}}})
test('registered but no-effect Talking Stick is rejected instead of silently losing its passive',()=>{
  assert.throws(()=>resolveEquipment(member('聊聊棒')),e=>e instanceof EquipmentError&&/被动尚未实现/.test(e.message))
  assert.throws(()=>resolveEquipment(member('talkingstick')),/未完整实装武器/)
  assert.throws(()=>charSection(member('聊聊棒')),/被动尚未实现/)
})
test('weapon and set assumptions are exposed, not silently promoted to full buffs',()=>{
  assert.match(equipmentWarnings(member('森林王器')).join(' '),/不拾取.*不含拾取精通/)
  assert.match(equipmentWarnings(member('贯月矢')).join(' '),/不拾取.*不含拾取攻击/)
  assert.match(equipmentWarnings(member('「究极霸王超级魔剑」')).join(' '),/6位美露莘/)
  assert.match(equipmentWarnings(member('黑缨枪')).join(' '),/对史莱姆增伤未实现/)
  assert.deepEqual(equipmentWarnings(member('有乐御簾切')),[])
  assert.match(equipmentWarnings(member('喜多院十文字')).join(' '),/默认在命中后23帧.*22～24帧/)
  assert.match(equipmentWarnings(member('桂木斩长正')).join(' '),/默认在命中后23帧.*22～24帧/)
  assert.match(equipmentWarnings(member('西风大剑',{祭火之人:1})).join(' '),/附着时长缩短未实现/)
  assert.match(equipmentWarnings(member('螭骨剑')).join(' '),/0层/)
  assert.match(equipmentWarnings(member('西风大剑',{华馆梦醒形骸记:4})).join(' '),/未预置开战前满层/)
  assert.deepEqual(equipmentWarnings(member('西风大剑',{华馆梦醒形骸记:2})),[])
})
test('effect warnings never add pseudo-stats or bypass energy, and unrelated gear remains usable',()=>{
  injectMiao(null)
  const m=member('森林王器'),before=JSON.stringify(m),lines=charSection(m).join('\n')
  equipmentWarnings(m)
  assert.equal(JSON.stringify(m),before)
  assert.doesNotMatch(lines,/pickup_delay|melusines|ignore_burst_energy|em=60|em=120/)
  assert.equal(resolveEquipment(member('西风大剑')).weapon,'favoniusgreatsword')
})
