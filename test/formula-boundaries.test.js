import test from 'node:test'
import assert from 'node:assert/strict'
import { calcHit, calcHits, defenseZone, REACTIONS } from '../model/dmg-core.js'
import { runTimeline } from '../model/axis-timeline.js'

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' != '+b)
const attr={atk:1000,mastery:0,cpct:50,cdmg:100,dmg:200}

test('7.3：减防90%与无视防御100%独立封顶，超限不产生负防御或伤害反转',()=>{
  for(const reduction of [0,0.3,0.9,0.98,1,1.2]) for(const ignore of [0,0.6,1,1.2]) {
    const expected=190/(190+203*(1-Math.min(reduction,0.9))*(1-Math.min(ignore,1)))
    near(defenseZone(90,103,ignore,reduction),expected)
    assert.ok(expected>0 && expected<=1)
  }
  near(defenseZone(90,103,0,1),0.9034712315739419)
})

test('负减防仍表示敌人防御提高，不被错误归零或封顶',()=>{
  near(defenseZone(90,103,0,-1.2),190/(190+203*2.2))
  assert.ok(defenseZone(90,103,0,-1.2)<defenseZone(90,103))
})

test('7.3反应月感电：单贡献者50暴击100暴伤有3906.5004期望伤害',()=>{
  const r=calcHit({reaction:'lunarCharged',charLv:90,enemyRes:0,attr})
  near(r.nocrit,2604.3336);near(r.avg,3906.5004);near(r.crit,5208.6672)
  near(r.zones.crit,1.5);assert.equal(r.zones.def,1);assert.equal(r.zones.dmg,1)
})

test('明确可暴击的星月反应尊重critMode，暴击率按0至100%截断',()=>{
  for(const reaction of ['lunarCharged','lunarCrystallize','stellarSwirl','stellarConduct']) {
    assert.equal(REACTIONS[reaction].canCrit,true)
    for(const [critMode,field] of [['expect','avg'],['crit','crit'],['nocrit','nocrit']]) {
      const r=calcHit({reaction,charLv:90,enemyRes:0,attr,critMode})
      near(r.dmg,r[field]);near(r.avg,r.nocrit*1.5);near(r.crit,r.nocrit*2)
    }
    const negative=calcHit({reaction,attr:{...attr,cpct:-20}})
    near(negative.avg,negative.nocrit)
    const over=calcHit({reaction,attr:{...attr,cpct:120}})
    near(over.avg,over.crit)
  }
})

test('普通剧变仍不暴击、不吃防御与常规增伤，不能随星月修正一起翻倍',()=>{
  for(const [reaction,def] of Object.entries(REACTIONS).filter(([,v])=>v.kind==='transform' && v.curve==='fusion')) {
    const r=calcHit({reaction,charLv:90,enemyRes:0,ignoreDef:1.2,defReduction:1.2,attr:{...attr,cpct:100,cdmg:300},critMode:'crit'})
    near(r.avg,1446.852*def.base);near(r.dmg,r.avg);near(r.crit,r.avg);near(r.nocrit,r.avg)
    assert.equal(r.zones.crit,1)
  }
})

test('逐击汇总保留星月反应的期望和暴击值，不污染后一击',()=>{
  const r=calcHits([{reaction:'lunarCharged'},{reaction:'overloaded'}],{attr,charLv:90,enemyRes:0})
  near(r.total,1446.852*(1.8*1.5+2.75));near(r.totalCrit,1446.852*(1.8*2+2.75))
  assert.equal(attr.cpct,50)
})

test('本地时序中的显式单贡献者月感电事件传递双暴并保持不重复附着',async()=>{
  const r=await runTimeline({duration:2,enemyRes:0,
    members:[{name:'测试',attr,level:90,element:'雷'}],
    rotation:[{owner:'测试',name:'反应事件',at:0,duration:1,hits:[{at:0.5,label:'月感电',reaction:'lunarCharged',elem:'雷',u:0}]}],
  })
  assert.equal(r.hits.length,1);near(r.total,3906.5004);near(r.totalCrit,5208.6672)
  assert.equal(r.hits[0].appliedU,0)
})
