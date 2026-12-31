import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { characterCarries } from '../model/character-mechanisms.js'
import { runEngine, findExe } from '../model/gcsim-engine.js'
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const carry = () => characterCarries({ name: '魈', names: ['魈', '钟离', '行秋', '班尼特'], duration: 120, cons: {}, frames, actionToGcsim })[0].lines.join('\n')
const head = duration => ['options iteration=1 workers=1 duration=' + duration + ';',
  'xiao char lvl=90/90 cons=0 talent=9,9,9;', 'xiao add weapon="beginnersprotector" refine=1 lvl=1/20;',
  'target lvl=103 resist=0.1 pos=0,2.4 radius=2;', 'active xiao;'].join('\n')

test('魈混合与旧通用轴：跳下落按真实Q或闲云窗口门控，不凭空腾空', () => {
  const body = carry()
  assert.match(body, /status\.xiaoburst > 12/)
  assert.match(body, /status\.xianyun-airborne-buff > 60/)
  assert.match(body, /xiao jump, low_plunge;/)
  const legacy = wrapEnergyAwareLoop('active xiao;\nxiao skill, skill, burst;\nxiao jump;\nxiao low_plunge;', 45).scriptBody
  assert.match(legacy, /status\.xiaoburst > 12/)
  assert.doesNotMatch(legacy, /xiao jump;\s*xiao low_plunge;/)
})

test('魈120秒低充能不会在Q空窗继续非法下落；已开Q仍保留真实下落伤害', { skip: !findExe() }, async () => {
  const mixed = wrapEnergyAwareLoop(carry(), 120).scriptBody
  const r = await runEngine(head(120) + '\n' + mixed, { prefer: 'exe', iterations: 1, sample: true })
  assert.ifError(r.error)
  assert.ok(r.sampleLogs.some(l => l.event === 'calc' && /Plunge/.test(l.msg)))
  const guarded = wrapEnergyAwareLoop('xiao jump;\nxiao low_plunge;', 20).scriptBody
  const empty = await runEngine(head(20) + '\nxiao burst;\nwait(1000);\n' + guarded, { prefer: 'exe', iterations: 1, sample: true })
  assert.ifError(empty.error)
  assert.ok(empty.sampleLogs.some(l => l.event === 'calc' && /Normal|Attack/.test(l.msg)))
})
