import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { runEngine, findExe, disposeWasm } from '../model/gcsim-engine.js'
import { CHAR_TEMPLATES, buildTemplateCandidates, supportPlan } from '../model/rotation-templates.js'
import { actionToGcsim } from '../model/axis-gcsim.js'

const native = { skip: !findExe() }
after(() => disposeWasm())
const weapons = {
  mavuika: 'wastergreatsword', kinich: 'wastergreatsword', iansan: 'beginnersprotector',
  xilonen: 'dullblade', ororon: 'huntersbow',
}
const block = name => CHAR_TEMPLATES[name].lines.join('\n')
async function sample (ids, body, { talent = '1,10,9', prefer = 'exe', duration = 22, cons = 0, energy } = {}) {
  const script = [
    'options iteration=1 workers=1 duration=' + duration + ';',
    ...ids.flatMap((id, i) => [
      id + ' char lvl=90/90 cons=' + (i ? 0 : cons) + ' talent=' + talent +
        (!i && energy != null ? ' +params=[start_energy=' + energy + ']' : '') + ';',
      id + ' add weapon="' + (weapons[id] || 'apprenticesnotes') + '" refine=1 lvl=1/20;',
    ]),
    'target lvl=103 resist=0.1 radius=2 pos=0,2.4;',
    body.startsWith('active ') ? body : 'active ' + ids[0] + ';\n' + body,
  ].join('\n')
  const r = await runEngine(script, { prefer, iterations: 1, sample: true, timeoutMs: 60000 })
  assert.equal(r.error, undefined)
  assert.equal(r.backend, prefer)
  assert.ok(r.sampleLogs?.length)
  return r.sampleLogs
}
const hits = (log, name) => log.filter(e => e.event === 'calc' && e.logs.abil === name)
const status = (log, key) => log.some(e => e.event === 'status' && e.logs.key === key)

async function checkTalents (prefer) {
  const bike = await sample(['mavuika'], 'mavuika skill[hold=1], attack:5;', { prefer })
  const normal = bike.filter(e => e.event === 'calc' && e.logs.abil.startsWith('Flamestrider Normal'))
  assert.deepEqual(normal.map(e => e.logs.talent), [1.131979, 1.168903, 1.38346, 1.377884, 1.798906])
  const swift = await sample(['iansan'], block('伊安珊'), { prefer })
  assert.equal(hits(swift, 'Swift Stormflight')[0].logs.talent, 0.84194)
  assert.ok(status(swift, 'precise-movement'))
}
test('纳塔 #3322：驰轮车普攻读战技等级，雷霆飞缒读普攻等级并触发标准动作', native, () => checkTalents('exe'))
test('纳塔 #3322：WASM 与原生引擎结算相同', () => checkTalents('wasm'))

test('玛薇卡：战意不足只开环，不排物理重击；战意充足才接坠日斩与落剑', native, async () => {
  const low = await sample(['mavuika'], block('玛薇卡'), { energy: 0 })
  assert.equal(hits(low, 'Charge').length + hits(low, 'Sunfell Slice').length, 0)
  assert.ok(hits(low, 'Rings of Searing Radiance').length)
  const full = await sample(['mavuika'], block('玛薇卡'))
  assert.equal(hits(full, 'Sunfell Slice').length, 1)
  assert.equal(hits(full, 'Flamestrider Charged Attack (Final)').length, 5)
})

test('希诺宁：两枚转化采样下 EN2 激活火冰减抗，一枚时不虚构激活', native, async () => {
  const body = supportPlan('希诺宁', ['希诺宁', '玛薇卡', '茜特菈莉'], actionToGcsim).lines.join('\n')
  const yes = await sample(['xilonen', 'mavuika', 'citlali'], body)
  for (const key of ['xilonen-samplers-activated', 'xilonen-e-shred-pyro', 'xilonen-e-shred-cryo']) assert.ok(status(yes, key))
  const no = await sample(['xilonen', 'kinich', 'citlali'], body)
  assert.equal(status(no, 'xilonen-samplers-activated'), false)
})

test('玛拉妮：移动叠满三层浪势才撕咬，夜魂结束后能继续释放 Q', native, async () => {
  const log = await sample(['mualani'], block('玛拉妮'))
  const bites = hits(log, "Sharky's Surging Bite")
  assert.equal(bites.length, 3)
  assert.ok(hits(log, 'Boomsharka-laka')[0].frame > bites.at(-1).frame)
})

test('基尼奇：有无燃烧均能攒满开炮，两轮不在夜魂外误放 E', native, async () => {
  const alone = await sample(['kinich'], block('基尼奇'))
  assert.ok(hits(alone, 'Loop Shot 0').length && hits(alone, 'Scalespiker Cannon').length)
  const names = ['基尼奇', '玛薇卡', '伊安珊', '欧洛伦']
  const plan = buildTemplateCandidates({ names, durationSec: 40, actionToGcsim }).find(t => t.main === '基尼奇')
  const log = await sample(['kinich', 'mavuika', 'iansan', 'ororon'], plan.body, { duration: 40 })
  const shots = hits(log, 'Scalespiker Cannon')
  assert.ok(shots.length >= 6 && shots.at(-1).frame > 1200)
  assert.ok(hits(log, 'Swift Stormflight').length)
})

test('伊法：E 和三次援护射击一起判断就绪，冷却时不偷打普通攻击', native, async () => {
  const body = supportPlan('伊法', ['伊法'], actionToGcsim).lines.join('\n')
  const log = await sample(['ifa'], body + '\n' + body)
  assert.equal(hits(log, 'Tonic Shot').length, 3)
  assert.equal(hits(log, 'Normal 0').length, 0)
})
