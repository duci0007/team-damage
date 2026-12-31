import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {runEngine,findExe,disposeWasm} from '../model/gcsim-engine.js'
after(()=>disposeWasm())
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' != '+b)
const capScript=[
 'options iteration=1 workers=1 duration=12;',
 ...[['nahida',2],['lisa',0],['klee',2],['ayaka',4]].flatMap(([id,c])=>[
  id+' char lvl=90/90 cons='+c+' talent=1,1,1;',
  id+' add weapon="'+(id==='ayaka'?'dullblade':'apprenticesnotes')+'" refine=1 lvl=1/20;',
 ]),
 'target lvl=103 resist=0.1 radius=2 pos=0,2.4;',
 'active nahida; nahida skill; lisa burst; klee skill[mine=2,mine_delay=240]; ayaka burst; lisa attack:8;',
].join(String.fromCharCode(10))
const huScript=[
 'options iteration=1 workers=1 duration=5;',
 'hutao char lvl=90/90 cons=0 talent=1,1,1 +params=[start_hp=1];',
 'hutao add weapon="beginnersprotector" refine=1 lvl=1/20;',
 'target lvl=103 resist=0.1 pos=0,2.4 radius=2;',
 'active hutao; hutao burst;',
].join(String.fromCharCode(10))
const lunarScript=[
 'options iteration=1 workers=1 duration=12;',
 'ineffa char lvl=90/90 cons=0 talent=1,1,1;',
 'ineffa add weapon="beginnersprotector" refine=1 lvl=1/20;',
 'ineffa add stats cr=1 cd=0.5;',
 'barbara char lvl=90/90 cons=0 talent=1,1,1;',
 'barbara add weapon="apprenticesnotes" refine=1 lvl=1/20;',
 'barbara add stats cr=1 cd=0.5;',
 'target lvl=103 resist=0.1 pos=0,2.4 radius=2;',
 'active ineffa; ineffa skill; barbara attack:12;',
].join(String.fromCharCode(10))
async function sample(script,prefer){
 const r=await runEngine(script,{prefer,iterations:1,sample:true})
 assert.ifError(r.error);assert.equal(r.backend,prefer);return r.sampleLogs
}
for(const prefer of ['exe','wasm']){
 const opts={skip:prefer==='exe'&&!findExe()}
 test('四角色真实98.3%叠减防封顶90%，逐击防御乘区不超限 '+prefer,opts,async()=>{
  const logs=await sample(capScript,prefer)
  const hits=logs.filter(l=>l.event==='calc'&&Number.isFinite(l.logs.def_adj))
  assert.ok(hits.length>50)
  assert.ok(hits.every(h=>h.logs.def_adj>=-0.9))
  const capped=hits.filter(h=>Math.abs(h.logs.def_adj+0.9)<1e-12)
  assert.ok(capped.length>0,'必须实际命中减防封顶窗口')
  // sample日志不含debug专用的原始modifier明细；用多个真实命中验证封顶。
  // 同一手法在修复前的原生样本为-0.983，会被上面的逐击断言直接拦截。
  assert.ok(capped.length>=3,'封顶窗口必须覆盖多个实际命中')
  // 普通剧变不吃防御；只对明确的普攻和绫华Q直伤检查等级防御系数。
  const direct=capped.filter(h=>h.logs.abil.startsWith('Normal ')||h.logs.abil.includes('Soumetsu')||h.logs.abil.includes('Mini-Frostflake'))
  assert.ok(direct.length>=3)
  for(const h of direct)near(h.logs.def_mod,190/(190+203*0.1))
 })
 test('固定7.3：胡桃残血A4仍为33%，不混入7.3.52改动 '+prefer,opts,async()=>{
  const logs=await sample(huScript,prefer)
  const hit=logs.find(l=>l.event==='calc'&&l.logs.abil.includes('Spirit Soother'))
  assert.ok(hit);near(hit.logs.bonus_dmg,0.33)
 })
 test('整轴月感电贡献者仍按各自双暴判定，100%暴击样本全部暴击 '+prefer,opts,async()=>{
  const logs=await sample(lunarScript,prefer)
  const contributors=logs.filter(l=>l.msg.startsWith('lunarcharged contributor '))
  assert.ok(contributors.length>0,'必须实际产生月感电贡献者记录')
  for(const l of contributors)assert.equal(l.logs.crit,true)
 })
}
