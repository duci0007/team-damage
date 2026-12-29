import test from 'node:test'
import assert from 'node:assert/strict'
import { toGcsimChar } from '../model/config.js'
import { actionToGcsim, createAxisEvaluator, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { honorOpeners } from '../model/star-search.js'
import { honorCombos, honorPlans, searchAnastasya } from '../model/anastasya-search.js'
import { timingVariants } from '../model/timing-search.js'
import { rotationOf } from '../model/rotations.js'

test('Anastasya has a gcsim mapping and a dedicated on-field rotation', () => {
  assert.equal(toGcsimChar('安娜丝塔夏'), 'anastasya')
  assert.equal(toGcsimChar('安娜斯塔夏'), 'anastasya')
  assert.equal(toGcsimChar('达妮卡'), 'danica')
  assert.equal(toGcsimChar('丹妮卡'), 'danica')
  assert.equal(toGcsimChar('米提亚'), 'mitya')
  assert.equal(toGcsimChar('瓦列里'), 'valeriy')
  assert.equal(toGcsimChar('瓦莱里'), 'valeriy')
  assert.equal(actionToGcsim('E长按[hold=1]'), 'skill[hold=1]')
  assert.equal(actionToGcsim('普攻×5'), 'attack, attack, attack, attack, attack')
  assert.equal(actionToGcsim('E×3'), 'skill, skill, skill')
  assert.match(rotationOf('安娜丝塔夏').note, /星超导/)
})

const roster = ['安娜丝塔夏', '奥黛塔', '达妮卡', '七七']

test('女皇：各队友顺序分别试连按、穿插普攻与提前换人，不给低命额外 E', () => {
  const openers = honorOpeners(roster, actionToGcsim)
  assert.equal(openers.length, 6)
  for (const cons of [0, 2, 5, 6]) {
    const combos = honorCombos(cons, 95, true)
    const plans = combos.flatMap(combo => honorPlans(openers, combo, 95, wrapEnergyAwareLoop))
    assert.equal(new Set(plans.map(p => p.body)).size, plans.length)
    assert.equal(plans.length, 6 * combos.length)
    assert.ok(plans.some(p => p.third && p.text.includes('二段 3A 三段')))
    assert.ok(plans.some(p => !p.third && p.text.includes('3A闪3A闪3A')))
    assert.equal(plans.some(p => p.third === null), cons === 6)
    for (const { body, text } of plans) {
      assert.equal(body.includes('.anastasya.c6doom'), cons === 6)
      assert.equal(text.includes('六命E'), cons === 6)
      assert.match(body, /while f\(\) < 5700/)
      assert.match(body, /if \.anastasya\.burst\.ready && \.anastasya\.blessing == 2/)
      assert.match(body, /if \.anastasya\.edict == 2 && \.anastasya\.skill\.ready/)
      assert.ok(body.lastIndexOf('danica burst;') > body.lastIndexOf('anastasya skill;'))
      assert.doesNotMatch(text, /\[|\]/)
    }
  }
  const mixed = honorOpeners(['安娜丝塔夏', '七七', '雷电将军', '钟离'], actionToGcsim)
  assert.equal(mixed.length, 6)
  assert.ok(mixed.every(p => p.script.includes('zhongli') && p.script.includes('raiden')))
  assert.deepEqual(honorOpeners(roster.slice(0, 3), actionToGcsim), [])
})

test('初筛暴击不覆盖复验，保留原轴并让保留/舍弃三段两支都有机会入围', async () => {
  const original = { body: 'control', dps: 11, text: '原轴' }
  const checked = new Set()
  const evaluate = async (body, seconds, count) => {
    assert.equal(seconds, 120)
    const presses = (body.match(/\.edict == 2 &&/g) || []).length
    if (count === 100) checked.add(presses)
    return { body, dps: count === 12 ? 1000 * presses : presses === 2 ? 20 : presses === 0 ? 15 : 10 }
  }
  const opts = { original, names: roster, cons: 6, duration: 120, wrap: wrapEnergyAwareLoop, actionToGcsim, evaluate, budget: 100, warnings: [] }
  const best = await searchAnastasya(opts)
  assert.deepEqual(checked, new Set([0, 1, 2, 3]))
  assert.equal(best.third, false)
  assert.equal(best.dps, 20)
  const fallback = await searchAnastasya({ ...opts, evaluate: async () => null })
  assert.equal(fallback, original)
})

test('二段收尾按指定轴长留出 74 帧，只有普通第三段实际命中且整轴更高才改轴', async () => {
  const original = { body: 'control', dps: 1, text: '原轴' }
  const names = roster
  for (const hit of ['(C6) (Stellar-Conduct)', '(Stellar-Conduct)']) {
    let probes = 0
    const evaluate = createAxisEvaluator({ charLines: [] }, async (script, { iterations }) => {
      const finisher = script.includes('if f() >= ')
      if (finisher) {
        probes++
        assert.ok(script.includes('if f() >= 5340 && f() < 5626 && .anastasya.edict == 2'))
        assert.ok(script.indexOf('if f() >= ') < script.lastIndexOf('danica burst;'))
      }
      const mean = finisher ? 200 : script.includes('control') ? 100 : 110
      const sources = { ['Palestar Edict: Doom 3 ' + hit]: { mean: 1 } }
      return { stats: { iterations, duration: { mean: 95 }, dps: { mean }, total_damage: { mean: 95 * mean },
        source_damage_instances: [{ sources }] } }
    })
    const best = await searchAnastasya({ original, names, cons: 6, duration: 95, wrap: wrapEnergyAwareLoop,
      actionToGcsim, evaluate, budget: 100, warnings: [] })
    assert.ok(probes > 0)
    assert.equal(best.text.includes('末轮补三段'), !hit.includes('(C6)'))
    assert.equal(best.dps, hit.includes('(C6)') ? 110 : 200)
  }
})

test('岔路已检查 Q 就绪，不再重复生成同一时序', () => {
  for (const body of ['if .danica.anchor && .danica.burst.ready && .danica.will >= 100 {\n  danica burst;\n}',
    'if .anastasya.burst.ready && .anastasya.blessing == 2 {\n  anastasya burst;\n}']) {
    assert.deepEqual(timingVariants(body), [])
  }
})

test('荣耀六命额外 E 为独立动作；长 E 不等于解封，过轴的三段不提前记伤', async () => {
  const { runEngine, disposeWasm } = await import('../model/gcsim-engine.js')
  const native = process.arch === 'x64' && ['win32', 'linux'].includes(process.platform)
  const execute = async (prefer, cons, actions, duration = 14) => {
    const script = [
      'options iteration=1 workers=1 duration=' + duration + ' swap_delay=12;',
      ...['anastasya', 'odette', 'danica', 'qiqi'].flatMap((id, i) => [
        id + ' char lvl=90/90 cons=' + (i ? 0 : cons) + ' talent=9,9,9;',
        id + ' add weapon="' + ['yinzhou', 'primordialjadecutter', 'chunchao', 'amenomakageuchi'][i] + '" refine=1 lvl=90/90;',
      ]),
      'target lvl=103 resist=0.1 pos=0,2.4 radius=2;', 'active danica;', 'danica skill;',
      'anastasya skill[hold=1], ' + actions + ';',
      'if .anastasya.c6doom { anastasya skill; }',
      ...Array(3).fill('if .anastasya.edict == 2 { anastasya skill; }'), 'wait(300);',
    ].join('\n')
    const r = await runEngine(script, { iterations: 1, sample: true, prefer })
    assert.ifError(r.error)
    assert.equal(r.backend, prefer)
    const logs = r.sampleLogs.filter(e => e.char_index === 0)
    const presses = logs.filter(e => e.msg === 'executed skill').map(e => e.frame)
    const hits = logs.filter(e => e.event === 'damage' && e.msg.includes('Doom ') && !e.msg.includes('(Cryo)'))
    return { presses, hits }
  }
  try {
    for (const prefer of native ? ['exe', 'wasm'] : ['wasm']) {
      for (const c of [0, 2]) assert.equal((await execute(prefer, c, 'attack:3')).presses.length, 0)
      const bonus = await execute(prefer, 6, 'attack:3')
      assert.equal(bonus.presses.length, 1)
      assert.match(bonus.hits[0].msg, /Doom 3 \(C6\)/)
      assert.equal(bonus.hits[0].frame - bonus.presses[0], 74)
      const full = await execute(prefer, 6, 'burst, attack:5')
      assert.equal(full.presses.length, 3)
      assert.deepEqual(full.hits.map(e => e.frame - full.presses[0]), [35, 53, 153])
      assert.deepEqual(full.presses.map(f => f - full.presses[0]), [0, 34, 79])
      assert.ok(full.hits.every(e => !e.msg.includes('(C6)')))
      const cutoff = await execute(prefer, 0, 'burst, attack:5', 8)
      assert.equal(cutoff.presses.length, 3)
      assert.equal(cutoff.hits.length, 2)
    }
  } finally { await disposeWasm() }
})
