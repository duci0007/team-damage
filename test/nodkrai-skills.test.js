import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { runEngine, findExe, disposeWasm } from '../model/gcsim-engine.js'
import { segsToGcsimScript } from '../model/axis-gcsim.js'

const native = { skip: !findExe() }
after(() => disposeWasm())
const weapons = {
  flins: 'beginnersprotector', ineffa: 'beginnersprotector', aino: 'wastergreatsword',
  linnea: 'huntersbow', jahoda: 'huntersbow',
}
async function sample (members, body, duration = 15, prefer = 'exe') {
  const cfg = [
    'options iteration=1 workers=1 duration=' + duration + ';',
    ...members.flatMap(([id, c = 0, em = 100]) => [
      id + ' char lvl=90/90 cons=' + c + ' talent=1,10,9;',
      id + ' add weapon="' + (weapons[id] || 'apprenticesnotes') + '" refine=1 lvl=1/20;',
      id + ' add stats em=' + em + ';',
    ]),
    'target lvl=103 resist=0.1 pos=0,2.4 radius=2;',
    'active ' + members[0][0] + ';', body,
  ].join('\n')
  const result = await runEngine(cfg, { prefer, iterations: 1, sample: true, timeoutMs: 90000 })
  assert.equal(result.error, undefined)
  assert.equal(result.backend, prefer)
  assert.ok(result.sampleLogs?.length)
  return result.sampleLogs
}
const hits = (log, name) => log.filter(e => e.event === 'calc' && e.logs.abil === name).map(e => e.logs)
const energy = (log, key) => log.filter(e => e.event === 'energy' && e.logs.source === key).map(e => e.logs["rec'd"])
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' != ' + b)
const bloom = 'Gravity Interference (Lunar-Bloom)'

test('菲林斯：区分普攻与战技重击等级，满辉大招额外两段仍要求雷暴云', native, async () => {
  const log = await sample([['flins'], ['aino']], 'flins attack, charge; flins skill, attack, charge; flins burst;')
  assert.deepEqual(hits(log, 'Charge').map(h => h.talent), [1.03028, 2.06928])
  assert.equal(hits(log, 'Cometh the Night (Mid)').length, 2)
  const cloud = await sample([['aino'], ['flins']], 'aino skill; flins attack, skill, burst;')
  assert.equal(hits(cloud, 'Cometh the Night (Mid)').length, 4)
})

test('菲林斯：普通爆发冷却20秒，北国枪阵仍可解锁低能耗特殊爆发', native, async () => {
  const log = await sample([['flins']], 'flins burst; wait(960); if .flins.burst.cd == 0 { flins attack; } wait(220); if .flins.burst.cd == 0 { flins attack; }', 24)
  const attacks = log.filter(e => e.event === 'action' && e.logs.action === 'attack')
  assert.equal(attacks.length, 1)
  assert.ok(attacks[0].frame >= 1200)
  const skill = await sample([['flins']], 'flins skill, skill, burst;')
  assert.equal(hits(skill, 'Thunderous Symphony').length, 1)
})

test('菈乌玛：战技增伤随精通变化并封顶32%，四命每次只回4能量', native, async () => {
  const log = await sample([['lauma', 4]], 'lauma burst, skill;', 18)
  for (const name of ['Hymn of Hunting (Press)', 'Frostgrove Sanctuary']) {
    const [hit] = hits(log, name)
    assert.ok(hit.em > 80 && hit.em < 800)
    near(hit.bonus_dmg, hit.em * 0.0004)
  }
  assert.deepEqual(energy(log, 'lauma-c4'), [4, 4, 4])
  const capped = await sample([['lauma', 0, 1000]], 'lauma skill;')
  near(hits(capped, 'Hymn of Hunting (Press)')[0].bonus_dmg, 0.32)
})

test('菈乌玛：未施放战技时不得提前享受满辉月绽放双暴', native, async () => {
  const log = await sample([['columbina', 1], ['lauma']], 'columbina skill; wait(140); lauma skill; columbina attack:3; lauma attack:3;', 17)
  const list = hits(log, bloom)
  assert.ok(list.length >= 10)
  near(list[0].cd, 0.5)
  near(list[5].cd, 0.7)
  // 哥伦比娅自身第二层月诱另加5%暴击。
  near(list[5].cr - list[0].cr, 0.15)
})

test('哥伦比娅：一命初辉仍有引力干涉，但只有满辉月感电才回6能量', native, async () => {
  for (const ally of ['lisa', 'ineffa']) {
    const log = await sample([['columbina', 1], [ally]], 'columbina burst, skill;')
    assert.equal(hits(log, 'Gravity Interference (Lunar-Charged)').length, 1)
    assert.deepEqual(energy(log, 'columbina-c1'), ally === 'lisa' ? [] : [6])
  }
})

async function checkC4 (prefer) {
  const log = await sample([['columbina', 4], ['nefer']], 'columbina burst, skill; nefer skill, attack:4, charge:3;', 18, prefer)
  const list = hits(log, bloom)
  assert.ok(list.length >= 10)
  assert.equal(list.length % 5, 0)
  assert.deepEqual(energy(log, 'columbina-c4'), Array(list.length / 5).fill(4))
  for (const h of list.slice(0, 5)) near(h.flat_dmg, h.total_scaling * 0.025)
  for (const h of list.slice(5, 10)) near(h.flat_dmg, 0)
}
test('哥伦比娅四命：引力干涉五段共用一次回能和一次增伤冷却', native, () => checkC4('exe'))
test('WASM：哥伦比娅四命按同样的逐次干涉规则结算', () => checkC4('wasm'))

test('哥伦比娅六命：月感电与月绽放并存时水伤暴伤不叠加', native, async () => {
  const log = await sample([['columbina', 6], ['ineffa'], ['lauma']], 'columbina burst, skill; ineffa skill; columbina attack:2; lauma skill; columbina attack:3; ineffa burst; columbina attack:3;', 18)
  const normal = hits(log, 'Normal 0')
  assert.ok(normal.length >= 3)
  for (const h of normal) near(h.cd, 1.3)
  near(hits(log, 'Frostgrove Sanctuary')[0].cd, 1.3)
})

test('雅珂达、莉奈娅的重击走蓄力瞄准；非弓重击保留参数', native, async () => {
  for (const [name, id] of [['雅珂达', 'jahoda'], ['莉奈娅', 'linnea']]) {
    const body = segsToGcsimScript([[name, '重击×2']])
    assert.ok(body.includes(id + ' aim, aim;'))
    const log = await sample([[id]], body.split('\n').slice(1).join('\n'))
    assert.equal(hits(log, 'Fully-Charged Aimed Shot').length, 2)
  }
  assert.ok(segsToGcsimScript([['奈芙尔', '重击[hold=60]']]).includes('nefer charge[hold=60];'))
})
