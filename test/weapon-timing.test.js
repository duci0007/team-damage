import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {runEngine,findExe,disposeWasm} from '../model/gcsim-engine.js'

const native={skip:!findExe()}
after(()=>disposeWasm())
const energyScript=(actor,key,fast=false,delay)=>[
 'options iteration=1 workers=1 duration=8;',
 actor+' char lvl=90/90 cons=0 talent=9,9,9;',
 actor+' add weapon="'+key+'" refine=5 lvl=90/90'+(delay==null?'':' +params=[drain_delay='+delay+']')+';',
 'target lvl=103 resist=0.1 radius=2 pos=0,2.4;',
 'active '+actor+';',actor+' skill;',
 fast?'if .'+actor+'.burst.ready { '+actor+' burst; }':''
].join('\n')
async function logs(script,prefer='exe'){
 const r=await runEngine(script,{prefer,iterations:1,sample:true,timeoutMs:60000})
 assert.equal(r.error,undefined);assert.equal(r.backend,prefer);assert.ok(r.sampleLogs?.length)
 return r.sampleLogs
}
function energy(log,source){
 const hit=log.find(e=>e.event==='damage'&&e.char_index===0&&[4,5].includes(e.logs?.['attack-tag']))
 const ticks=log.filter(e=>e.event==='energy'&&e.logs?.source===source)
 return {hit,drain:ticks.find(e=>e.logs["rec'd"]===-3),ticks}
}
test('喜多院默认扣能延迟23帧，22/24帧参数与0帧旧行为可显式对照',native,async()=>{
 for(const delay of [undefined,0,22,24]){
  const e=energy(await logs(energyScript('illuga','kitaincrossspear',false,delay)),'kitain')
  assert.equal(e.drain.frame-e.hit.frame,delay??23)
  assert.equal(e.ticks.filter(t=>t.logs["rec'd"]===-3).length,1)
  assert.deepEqual(e.ticks.filter(t=>t.logs["rec'd"]>0).map(t=>t.logs["rec'd"]),[5,5,5])
 }
})
test('桂木扣能在命中后23帧；双段E不重复扣能，R5仍回能三次',native,async()=>{
 const e=energy(await logs(energyScript('aino','katsuragikirinagamasa')),'nagamasa')
 assert.equal(e.drain.frame-e.hit.frame,23)
 assert.equal(e.ticks.filter(t=>t.logs["rec'd"]===-3).length,1)
 assert.deepEqual(e.ticks.filter(t=>t.logs["rec'd"]>0).map(t=>t.logs["rec'd"]),[5,5,5])
})
test('叶洛亚快速EQ可在扣能前放Q，旧0帧对照仍跳过Q，不忽略能量',native,async()=>{
 const fresh=await logs(energyScript('illuga','kitaincrossspear',true)),old=await logs(energyScript('illuga','kitaincrossspear',true,0))
 const burst=fresh.find(e=>e.event==='action'&&e.logs?.action==='burst'),drain=energy(fresh,'kitain').drain
 assert.ok(burst.frame<drain.frame)
 assert.equal(old.filter(e=>e.event==='action'&&e.logs?.action==='burst').length,0)
 assert.ok(energy(fresh,'kitain').ticks.every(t=>t.logs.post_recovery>=0))
})
test('扣能延迟不保证所有角色EQ成功：爱诺E转Q较慢，仍按实际能量门控',native,async()=>{
 const log=await logs(energyScript('aino','katsuragikirinagamasa',true))
 assert.equal(log.filter(e=>e.event==='action'&&e.logs?.action==='burst').length,0)
 assert.equal(energy(log,'nagamasa').drain.frame,39)
})
function urakuScript(until){return [
 'options iteration=1 workers=1 duration=24;',
 'kaeya char lvl=90/90 cons=0 talent=9,9,9;',
 'kaeya add weapon="urakumisugiri" refine=1 lvl=90/90;',
 'albedo char lvl=90/90 cons=0 talent=9,9,9;',
 'albedo add weapon="dullblade" refine=1 lvl=90/90;',
 'barbara char lvl=90/90 cons=0 talent=9,9,9;',
 'barbara add weapon="apprenticesnotes" refine=1 lvl=90/90;',
 'target lvl=103 resist=0.1 radius=2 pos=0,2.4;',
 'active albedo;','albedo skill;','while f() < '+until+' { barbara attack; }','kaeya attack;'
].join('\n')}
function naBonus(log){
 const hit=log.find(e=>e.event==='damage'&&e.char_index===0&&e.logs?.['attack-tag']===1),mods=hit.logs.pre_damage_mods,index=mods.indexOf('urakumisugiri-na')
 return Number(mods[index+1].find(v=>v.startsWith('dmg%: ')).slice(6))
}
test('有乐：阿贝多后台伤害不能延长翻倍增伤',native,async()=>{
 const log=await logs(urakuScript(1250));assert.equal(naBonus(log),0.16)
 assert.ok(log.some(e=>e.event==='damage'&&e.char_index===1&&e.frame>1100))
})
test('有乐：前台岩队友仍能触发，武器持有者无需在前台',native,async()=>{
 assert.equal(naBonus(await logs(urakuScript(180))),0.32)
})
test('WASM：喜多院和桂木使用相同的23帧扣能实现',async()=>{
 // Go's runtime can retain timers after dispose; isolate it rather than keep a
 // node:test worker alive or force-exit the host test suite.
 const module=new URL('../model/gcsim-engine.js',import.meta.url).href
 const script="import assert from 'node:assert/strict';import {runEngine,disposeWasm} from "+JSON.stringify(module)+";const energyScript="+energyScript.toString()+";"+energy.toString()+";for(const [actor,key,source]of [['illuga','kitaincrossspear','kitain'],['aino','katsuragikirinagamasa','nagamasa']]){const r=await runEngine(energyScript(actor,key),{prefer:'wasm',iterations:1,sample:true,timeoutMs:60000});assert.equal(r.error,undefined);assert.equal(r.backend,'wasm');const e=energy(r.sampleLogs,source);assert.equal(e.drain.frame-e.hit.frame,23)}disposeWasm();console.log('wasm-drain-tests-passed');process.exit(0);"
 const output=execFileSync(process.execPath,['--input-type=module','-e',script],{windowsHide:true,encoding:'utf8',timeout:90000,maxBuffer:65536})
 assert.match(output,/wasm-drain-tests-passed/)
})
test('发布清单中的源码、三端程序均保持真实摘要',()=>{
 const bundle=new URL('../bin/bundled/',import.meta.url),manifest=JSON.parse(fs.readFileSync(new URL('sha256.json',bundle)))
 for(const name of ['gcsim-source.zip','gcsim-win32-x64.exe','gcsim-linux-x64','main.wasm'])assert.equal(createHash('sha256').update(fs.readFileSync(new URL(name,bundle))).digest('hex'),manifest[name])
})
