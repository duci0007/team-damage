import test from 'node:test'
import assert from 'node:assert/strict'
import { timingVariants, refineTiming } from '../model/timing-search.js'
import { artifactStats, charSection } from '../model/config.js'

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

test('校准增量优先且不覆盖圣遗物的火伤杯、治疗加成', () => {
  const artis = {}
  for (let i = 1; i <= 5; i++) {
    const key = i === 4 ? 'pyro' : (i === 5 ? 'heal' : 'hpPlus')
    artis[i] = { main: { key, value: 46.62 }, attrs: [{ key: 'atk', value: 5 }] }
  }
  const member = { name: '胡桃', av: { artis, level: 90, weapon: { name: '护摩之杖' } } }
  const calibratedStats = ['atk%=0.8123', 'hp=456']
  const line = charSection(member, { calibratedStats }).find(s => s.includes(' add stats '))
  assert.match(line, /atk%=0\.8123 hp=456/)
  assert.match(line, /pyro%=0\.4662/)
  assert.match(line, /heal=0\.4662/)
  assert.doesNotMatch(line, /atk%=0\.25\b/)
  assert.equal(calibratedStats.length, 2)
})
