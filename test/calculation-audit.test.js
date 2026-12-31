import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { runEngine, findExe } from '../model/gcsim-engine.js'

async function verifyTalentSources (run, prefer) {
  const weapons = { alhaitham: 'dullblade', baizhu: 'apprenticesnotes', sigewinne: 'huntersbow', aetheranemo: 'dullblade' }
  const sample = async (id, talents, body) => {
    const script = [
      'options iteration=1 workers=1 duration=12;', id + ' char lvl=90/90 cons=0 talent=' + talents + ';',
      id + ' add weapon="' + weapons[id] + '" refine=1 lvl=1/20;', id + ' add stats em=500;',
      'target lvl=103 resist=0.1 pos=0,2.4 radius=2;', 'active ' + id + ';', body || id + ' burst;',
    ].join('\n')
    const r = await run(script, { prefer, iterations: 1, sample: true })
    assert.ifError(r.error); assert.equal(r.backend, prefer)
    return r.sampleLogs
  }
  const first = logs => logs.find(l => l.event === 'calc').logs
  const h1 = first(await sample('alhaitham', '1,1,10'))
  const h2 = first(await sample('alhaitham', '1,10,10'))
  const h0 = first(await sample('alhaitham', '1,1,1'))
  assert.equal(h1.flat_dmg, 875.52)
  assert.equal(h1.flat_dmg, h2.flat_dmg, '海森Q精通项不得随E级别变化')
  assert.equal(h0.flat_dmg, 486.4)
  const s1 = first(await sample('sigewinne', '1,1,10'))
  const s2 = first(await sample('sigewinne', '10,1,10'))
  const s0 = first(await sample('sigewinne', '1,1,1'))
  assert.equal(s1.flat_dmg, s2.flat_dmg, '希格雯Q不得随普攻级别变化')
  // Use the actual rounded table values, not an assumed exact 1.8 growth ratio.
  assert.ok(Math.abs(s1.flat_dmg / (s1.base_hp * (1 + s1.hp_per) + s1.flat_hp) - 0.211874) < 1e-10)
  assert.ok(Math.abs(s0.flat_dmg / (s0.base_hp * (1 + s0.hp_per) + s0.flat_hp) - 0.117708) < 1e-10)
  const heal = logs => logs.find(l => l.event === 'heal' && l.msg === 'Universal Diagnosis Healing').logs['base amount']
  const b1 = heal(await sample('baizhu', '1,10,1', 'baizhu skill;'))
  const b2 = heal(await sample('baizhu', '1,10,10', 'baizhu skill;'))
  const b0 = heal(await sample('baizhu', '1,1,1', 'baizhu skill;'))
  assert.equal(b1, b2, '白术E治疗不得随Q级别变化'); assert.ok(b1 > b0)
  const a1 = first(await sample('aetheranemo', '1,1,1'))
  const a10 = first(await sample('aetheranemo', '1,1,10'))
  assert.equal(a1.talent, 0.808); assert.equal(a10.talent, 1.4544)
  return { alhaithamQFlat: h1.flat_dmg, sigewinneQRatio: s1.flat_dmg / s0.flat_dmg, baizhuEHeal: b1, anemoQ1: a1.talent, anemoQ10: a10.talent }
}

test('数值串级回归：海森、希格雯、白术和风主使用各自技能的真实等级', { skip: !findExe() }, async () => {
  await verifyTalentSources(runEngine, 'exe')
})

async function verifyStateIsolation (run, prefer) {
  const cfg = travel => [
    'options iteration=1 workers=1 duration=10;', 'yelan char lvl=90/90 cons=0 talent=1,1,1;',
    'yelan add weapon="huntersbow" refine=1 lvl=1/20;', 'target lvl=103 resist=0.1 pos=0,2.4 radius=2;',
    'active yelan;', 'yelan burst' + (travel == null ? '' : '[travel=' + travel + ']') + ', attack:3;',
  ].join('\n')
  const times = async travel => {
    const r = await run(cfg(travel), { prefer, iterations: 1, sample: true })
    assert.ifError(r.error)
    return r.sampleLogs.filter(l => l.event === 'calc' && l.msg.includes('Exquisite Throw')).map(l => l.frame)
  }
  const first = await times(null)
  const custom = await times(90)
  const second = await times(null)
  assert.ok(first.length > 0); assert.notDeepEqual(custom, first)
  assert.deepEqual(second, first, 'WASM中上次Q弹道参数不得污染下一次模拟')
}

test('WASM逐项复验数值串级，并在同一实例内验证夜兰跨模拟参数隔离', () => {
  const module = new URL('../model/gcsim-engine.js', import.meta.url).href
  const code = "import assert from 'node:assert/strict'; import {runEngine,disposeWasm} from " + JSON.stringify(module) + ';' +
    verifyTalentSources.toString() + ';' + verifyStateIsolation.toString() + ';' +
    "const result=await verifyTalentSources(runEngine,'wasm');await verifyStateIsolation(runEngine,'wasm');disposeWasm();console.log(JSON.stringify(result));process.exit(0);"
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 65536 })
  assert.equal(JSON.parse(result.trim().split('\n').at(-1)).anemoQ1, 0.808)
})

test('魈普通跳跃不再冒充Q下落；烟绯离场清除Q增益', { skip: !findExe() }, async () => {
  const header = ['options iteration=1 workers=1 duration=8;', 'xiao char lvl=90/90 cons=0 talent=1,1,1;',
    'xiao add weapon="beginnersprotector" refine=1 lvl=1/20;', 'target lvl=103 resist=0.1;', 'active xiao;'].join('\n')
  const bad = await runEngine(header + '\nxiao jump, high_plunge;', { prefer: 'exe', iterations: 1 })
  assert.match(bad.error, /only.*airborne/)
  const good = await runEngine(header + '\nxiao burst, jump, high_plunge;', { prefer: 'exe', iterations: 1, sample: true })
  assert.ifError(good.error)
  assert.ok(good.sampleLogs.some(l => l.event === 'calc' && l.msg.includes('Plunge')))
  const script = ['options iteration=1 workers=1 duration=5;',
    'yanfei char lvl=90/90 cons=0 talent=1,1,1;', 'yanfei add weapon="apprenticesnotes" refine=1 lvl=1/20;',
    'kaeya char lvl=90/90 cons=0 talent=1,1,1;', 'kaeya add weapon="dullblade" refine=1 lvl=1/20;',
    'target lvl=103 resist=0.1;', 'active yanfei;', 'yanfei burst;', 'print("BEFORE|", .yanfei.status.yanfei-q);',
    'kaeya attack;', 'print("AFTER|", .yanfei.status.yanfei-q);'].join('\n')
  const y = await runEngine(script, { prefer: 'exe', iterations: 1, sample: true })
  assert.ifError(y.error)
  const users = y.sampleLogs.filter(l => l.event === 'user').map(l => l.msg)
  assert.ok(Number(users.find(l => l.startsWith('BEFORE|')).split('|')[1]) > 0)
  assert.equal(Number(users.find(l => l.startsWith('AFTER|')).split('|')[1]), 0)
})
