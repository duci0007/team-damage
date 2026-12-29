import test from 'node:test'
import assert from 'node:assert/strict'
import { timingVariants, refineTiming, sandroneWindows, searchSandrone } from '../model/timing-search.js'
import { artifactStats, charSection } from '../model/config.js'
import { CALIBRATED_STATS, PanelCalibrator } from '../model/calibrate.js'

test('固定队保持脚本时长，未就绪可跳过，初筛高分复验低则不换轴', async () => {
  const body = 'active citlali;\nwhile f() < 7200 {\ncitlali skill, attack, burst;\nmavuika charge, charge;\n}'
  const list = timingVariants(body)
  assert.equal(list.length, 3)
  assert.ok(list.every(v => v.body.includes('7200')))
  assert.ok(list[0].body.includes('if .citlali.burst.ready'))
  const r = await refineTiming({ body }, 120, async (b, d, n) => ({ body: b, dps: n === 24 ? 300 : b === body ? 200 : 100 }), {}, [])
  assert.equal(r.body, body)
})

test('圣遗物增量单独读取火伤杯，不混入狼末被动', () => {
  const pieces = {}
  for (let i = 1; i <= 5; i++) pieces[i] = { main: { key: i === 4 ? 'pyro' : 'hpPlus', value: 46.62 }, attrs: [{ key: 'atk', value: 5 }] }
  const stats = artifactStats(pieces)
  assert.ok(stats.includes('pyro%=0.4662'))
  assert.ok(stats.includes('atk%=0.25'))
  assert.equal(artifactStats({}), null)
})

test('完整词条优先于旧校准值；面板反推时保留火伤和治疗加成', () => {
  const artis = {}
  for (let i = 1; i <= 5; i++) {
    const key = i === 4 ? 'pyro' : (i === 5 ? 'heal' : 'hpPlus')
    artis[i] = { main: { key, value: 46.62 }, attrs: [{ key: 'atk', value: 5 }] }
  }
  const member = { name: '胡桃', av: { artis, level: 90, weapon: { name: '护摩之杖' } } }
  const calibratedStats = ['atk%=0.8123', 'hp=456']
  const line = charSection(member, { calibratedStats }).find(s => s.includes(' add stats '))
  assert.match(line, /atk%=0\.25\b/)
  assert.match(line, /pyro%=0\.4662/)
  assert.match(line, /heal=0\.4662/)
  assert.doesNotMatch(line, /atk%=0\.8123|hp=456/)
  const av = { ...member.av, artis: {}, attr: { pyro: 46.62, heal: 35.9 } }
  const fallback = charSection({ ...member, av }, { calibratedStats }).join(' ')
  assert.match(fallback, /atk%=0\.8123 hp=456/)
  assert.match(fallback, /pyro%=0\.4662/)
  assert.match(fallback, /heal=0\.359/)
  assert.equal(calibratedStats.length, 2)
})

test('开局额外攻击保留在武器被动里；高充能、负数和缺失探针字段不截断', () => {
  const artis = {}
  for (let i = 1; i <= 5; i++) artis[i] = { main: { key: 'atkPlus', value: 60 }, attrs: [{ key: 'recharge', value: 45 }] }
  const attr = { staticAttr: { atk: { plus: 300, pct: 0 } }, cpct: 5, cdmg: 50, recharge: 325 }
  const m = { name: '胡桃', av: { level: 90, weapon: { name: '护摩之杖' }, artis, attr } }
  const c = new PanelCalibrator(null, { cacheFile: null })
  const opening = { atk: 573.79, cr: 0.05, cd: 0.5, er: 3.25 }
  const logs = CALIBRATED_STATS.map(({ key }) => ({ event: 'user', msg: 'Z|' + key + '|' + (opening[key] ?? 0) }))
  c._readStatsExe = () => ({ logs })
  const result = c.calibrateMember(m)
  assert.equal(result.converged, true)
  assert.equal(result.source, 'artifact')
  assert.equal(result.final.atk.measured, 573.79)
  assert.deepEqual(result.stats, ['atk=300', 'er=2.25'])
  assert.ok(result.warnings.some(w => w.includes('+273.79')))
  assert.equal(c.calibrateMember(m).cached, true)
  assert.equal(c.counters.probes, 1)
  logs.find(row => row.msg.startsWith('Z|cr|')).msg = 'Z|cr|-9.5e-1'
  assert.equal(c.measureAll([], 'hutao').cr, -0.95)
  logs.pop()
  assert.throws(() => c.measureAll([], 'hutao'), /未返回属性/)
})

const charge = 'sandrone charge[frames=181];'
const skill = 'if .sandrone.skill.ready { sandrone skill; }'
const burst = 'if .sandrone.burst.ready { sandrone burst; }'
const seed = { text: '桑多涅E重击Q重击', body: [skill, charge, burst, charge].join('\n'), dps: 100 }

test('两段时长按命座生成，固定其他动作，单段、三段和自定义时长不动', () => {
  for (const cons of [0, 1, 2, 3, 4, 5, 6]) {
    const windows = sandroneWindows(seed, cons)
    assert.equal(new Set(windows.map(w => w.body)).size, cons ? 18 : 8)
    assert.ok(windows.every(w => w.body !== seed.body && w.body.includes(burst) && w.body.includes(skill)))
    assert.equal(windows.some(w => w.body.includes('frames=361')), cons > 0)
    assert.ok(windows.every(w => !w.text.includes('[frames=')))
  }
  for (const body of [charge, seed.body + '\n' + charge, seed.body.replace('181', '90')]) {
    assert.deepEqual(sandroneWindows({ body }, 0), [])
  }
})

test('分别保留 E 起手与重击起手；低分模板缩短后也能获选，复验失败则保留原轴', async () => {
  const other = { text: 'A重击E重击Q', body: ['sandrone attack, charge[frames=181];', skill, charge, burst].join('\n'), dps: 200 }
  const winner = seed.body.replace('181', '121').replace('181', '61')
  const runs = []
  const opts = { original: other, seeds: [seed, other, seed], cons: 0, duration: 120, budget: 100, warnings: [] }
  const evaluate = async (body, seconds, n) => {
    assert.equal(seconds, 120)
    runs.push(n)
    return { body, dps: body === winner ? 250 : body === other.body ? 200 : 150 }
  }
  const output = await searchSandrone({ ...opts, evaluate })
  assert.equal(output.body, winner)
  assert.match(output.text, /桑多涅E重击约2秒Q重击约1秒/)
  assert.equal(runs.filter(n => n === 20).length, 16)
  assert.equal(runs.filter(n => n === 100).length, 5)
  const fallback = await searchSandrone({ ...opts, evaluate: (b, d, n) => n === 100 && b !== other.body ? null : evaluate(b, d, n) })
  assert.equal(fallback.body, other.body)
})

test('已有 Q 门控不重复包裹；两个相同 Q 等待位置独立，复验保留站场约束', async () => {
  const body = 'if .cyno.burst.ready {\n  cyno burst;\n}'
  const original = { body: body + '\n' + body, fieldIndex: 2, text: '赛诺Q' }
  const variants = timingVariants(original.body)
  assert.equal(variants.length, 2)
  assert.ok(variants.every(v => v.note.includes('等0.3秒')))
  assert.ok(variants[1].body.startsWith(body))
  const result = await refineTiming(original, 120, async (script, d, n, sample, field) => {
    assert.equal(field, 2)
    return { body: script, dps: script === original.body ? 1 : 2 }
  }, {}, [])
  assert.equal(result.fieldIndex, 2)
})

test('同为重击起手，默认 3+3 秒较低的队友顺序在 3+1 秒仍能胜出，重复脚本只算一次', async () => {
  const make = (order, dps) => ({
    body: [...order.map(id => 'if .' + id + '.skill.ready { ' + id + ' skill; }'),
      'sandrone attack, charge[frames=181];', skill, charge, burst].join('\n'),
    text: order.join(' → ') + ' → 桑多涅A重击E重击Q', dps,
  })
  const first = make(['mitya', 'odette', 'qiqi'], 126500)
  const second = make(['mitya', 'qiqi', 'odette'], 126000)
  const target = second.body.replace(charge + '\n' + burst, 'sandrone charge[frames=61];\n' + burst)
  const seen = new Set()
  const evaluate = async (body, seconds, n) => {
    assert.equal(seconds, 120)
    const key = n + ':' + body
    assert.ok(!seen.has(key))
    seen.add(key)
    const dps = body === target ? 137000 : body === first.body ? first.dps : 130000
    return { body, dps }
  }
  const result = await searchSandrone({
    original: first, seeds: [first, second, { ...second }], cons: 0, duration: 120, budget: 100, evaluate, warnings: [],
  })
  assert.equal(result.body, target)
  assert.match(result.text, /mitya → qiqi → odette → 桑多涅A重击约3秒E重击约1秒Q/)
  assert.ok(seen.has('100:' + target))
  assert.equal(seen.size, 16 + 4 + 1)
})
