import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { runEngine, findExe } from '../model/gcsim-engine.js'

async function verifyTraveler (run, prefer) {
  const ids = ['aetheranemo', 'aethergeo', 'aetherdendro', 'aetherpyro', 'aethercryo']
  const rows = []
  for (const id of ids) for (const lv of [1, 90]) {
    const cap = lv === 1 ? 20 : 90
    const cases = []
    for (const enabled of [false, true]) {
      const params = enabled ? '' : ' +params=[base_atk_buff=0,skirk_story_buff=0,true_moon_story_buff=0]'
      const cfg = ['options iteration=1 workers=1 duration=4;',
        id + ' char lvl=' + lv + '/' + cap + ' cons=0 talent=1,1,1' + params + ';',
        id + ' add weapon="dullblade" refine=1 lvl=1/20;',
        'target lvl=103 resist=0.1 pos=0,2.4 radius=2;', 'active ' + id + ';', id + ' attack, charge;'].join('\n')
      const r = await run(cfg, { prefer, iterations: 1, sample: true })
      assert.ifError(r.error); assert.equal(r.backend, prefer)
      const hit = r.sampleLogs.find(l => l.event === 'calc').logs
      const charge = r.sampleLogs.filter(l => l.event === 'calc' && /^Charge /.test(l.msg)).map(l => l.logs.talent)
      assert.deepEqual(charge, [.559, .6072], id + ' male CA')
      cases.push({ baseHP: hit.base_hp, baseATK: hit.base_atk - 23.245, charge })
    }
    const expected = lv === 1 ? [911.79, 17.81] : [10874.91, 212.4]
    assert.ok(Math.abs(cases[0].baseHP - expected[0]) < .025, id + ' base HP')
    assert.ok(Math.abs(cases[0].baseATK - expected[1]) < .025, id + ' base ATK')
    assert.ok(Math.abs(cases[1].baseHP - cases[0].baseHP - 50) < 1e-8)
    assert.ok(Math.abs(cases[1].baseATK - cases[0].baseATK - 10) < 1e-8)
    rows.push({ id, lv, cases })
  }
  return rows
}

test('旅行者五元素：剧情加成开关解释基础属性差异，空的重击不混用荧倍率', { skip: !findExe() }, async () => {
  const rows = await verifyTraveler(runEngine, 'exe')
  assert.equal(rows.length, 10)
})

test('WASM复验旅行者五元素、两档等级、剧情开关及男女主重击区分', () => {
  const module = new URL('../model/gcsim-engine.js', import.meta.url).href
  const code = "import assert from 'node:assert/strict'; import {runEngine,disposeWasm} from " + JSON.stringify(module) + ';' + verifyTraveler.toString() + ';' +
    "const rows=await verifyTraveler(runEngine,'wasm');disposeWasm();console.log(rows.length);process.exit(0);"
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 8192 })
  assert.equal(result.trim(), '10')
})
