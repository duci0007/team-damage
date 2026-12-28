import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTalentLevels, readAxisArgs, readTimelineArgs } from '../model/command-options.js'

test('等号可选，参数不误拆换装、招式或脚本名称', () => {
  const squad = '胡桃换护魔换4魔女换天赋101010换烟菲头,钟离,夜兰,行秋'
  const result = readAxisArgs(squad + ' 轴长120 迭代100 能量0 社区 优化6 单口径')
  assert.equal(result.body, squad)
  assert.deepEqual(result, readAxisArgs('队伍=' + squad + ' 轴长=120 迭代=100 能量=0 社区 优化=6 单口径'))
  const { opt } = result
  assert.deepEqual([opt.duration, opt.iterations, opt.startEnergy, opt.useKqm, opt.optimize, opt.dualCaliber], [120, 100, 0, true, 6, false])
  assert.equal(readAxisArgs('胡桃 本地排轴', { useKqm: true }).opt.useKqm, false)
  assert.equal(readAxisArgs('夜兰:E+Q,胡桃:E+重击x4 轴长0').opt.duration, 0)
  assert.equal(readAxisArgs('胡桃 迭代3.5 能量1.5').body, '胡桃 迭代3.5 能量1.5')
  assert.equal(readAxisArgs('胡桃 脚本OPT-胡桃').opt.scriptName, 'OPT-胡桃')
  assert.equal(readTimelineArgs('胡桃重击3 轴长20').duration, 20)
  assert.deepEqual(readTimelineArgs('胡桃重击3 20秒'), readTimelineArgs('胡桃重击3 轴长=20'))
})

test('基础天赋 1～10 级的所有组合，紧凑和斜杠两种格式一致', () => {
  for (let a = 1; a <= 10; a++) for (let e = 1; e <= 10; e++) for (let q = 1; q <= 10; q++) {
    for (const sep of ['', '/']) assert.deepEqual(parseTalentLevels([a, e, q].join(sep)), { a, e, q })
  }
  for (const value of ['0', '1234', '10/910', '10/0/9', '10/13/10', '10101010']) {
    assert.equal(parseTalentLevels(value), null)
  }
})
