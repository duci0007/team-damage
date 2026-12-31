import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { buildAutoRotation } from '../model/rotations.js'
import { calcHit } from '../model/dmg-core.js'
import { runEngine, findExe, disposeWasm } from '../model/gcsim-engine.js'

after(() => disposeWasm())

test('玛薇卡默认轴：Q 后按死生之炉 7 秒排站场，不多填一秒', () => {
  const { timeline, notes } = buildAutoRotation(['玛薇卡','希诺宁','班尼特','茜特菈莉'], {})
  const q = timeline.find(a => a.char === '玛薇卡' && a.action === 'Q')
  const last = timeline.at(-1)
  assert.ok(notes.some(s => s.includes('玛薇卡 站场填满 7s')))
  assert.ok(last.at + last.dur - (q.at + q.dur) <= 7.001)
})

// 用零命、无套装、无额外加值的独立样本核对战意，不把 gcsim 的 flat_dmg 当作输入。
const script = [
  'options iteration=1 workers=1 duration=10;',
  'mavuika char lvl=90/90 cons=0 talent=9,9,9;',
  'mavuika add weapon="wastergreatsword" refine=1 lvl=1/20;',
  'mavuika add stats em=286.1 cr=0.4 cd=0.9 pyro%=0.466;',
  'citlali char lvl=90/90 cons=0 talent=9,9,9;',
  'citlali add weapon="apprenticesnotes" refine=1 lvl=1/20;',
  'target lvl=103 resist=0.1 radius=2 pos=0,2.4;',
  'active citlali; citlali skill; mavuika burst, charge, charge[final=1];',
].join('\n')
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' ≠ ' + b)
for (const prefer of ['exe', 'wasm']) {
  test('零命9级Q：战意加值与正融化逐乘区复算 ' + prefer, { skip: prefer === 'exe' && !findExe() }, async () => {
    const r = await runEngine(script, { iterations:1, prefer, sample:true, timeoutMs:60000 })
    assert.equal(r.error, undefined)
    assert.equal(r.backend, prefer)
    const spirit = r.sampleLogs.find(e => e.msg === 'fighting spirit consumed').logs.amount
    assert.equal(spirit, 200)
    const calc = name => r.sampleLogs.find(e => e.event === 'calc' && e.logs.abil === name).logs
    const x = calc('Sunfell Slice')
    assert.equal(x.reaction_type, 'melt')
    const atk = x.base_atk * (1 + x.atk_per) + x.flat_atk
    const hit = calcHit({ attr:{ atk, mastery:x.em, cpct:x.cr * 100, cdmg:x.cd * 100 }, elem:'pyro', reaction:'melt',
      mult:7.5616, flatDmg:atk * spirit * 0.0272, dmgBonus:x.bonus_dmg, enemyRes:x.res, charLv:90, enemyLv:103 })
    near(hit.base, x.base_dmg)
    near(hit.zones.reaction, x.amp_mult_total)
    near(hit.nocrit, x.pre_crit_dmg_react)
    near(hit.crit, x.dmg_if_crit_react)
    near(hit.avg, x.avg_crit_dmg_react)
    for (const part of ['Cyclic', 'Final']) {
      const ca = calc('Flamestrider Charged Attack (' + part + ')')
      near(ca.flat_dmg, ca.total_scaling * spirit * 0.00948)
    }
  })
}
