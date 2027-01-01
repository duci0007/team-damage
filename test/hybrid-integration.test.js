import test from 'node:test'
import assert from 'node:assert/strict'
import { runGcsimAxis, probeTeam } from '../model/axis-gcsim.js'
import { findExe } from '../model/gcsim-engine.js'
import { hybridMembers } from '../tools/hybrid-fixtures.mjs'
const cases = [
  ['完整固定队', ['胡桃', '行秋', '夜兰', '钟离'], 4, 'fixed'],
  ['三人匹配后补齐新队友', ['胡桃', '行秋', '夜兰', '迪奥娜'], 3, 'partial'],
  ['完全无匹配由角色机制组合', ['安柏', '丽莎', '凯亚', '辛焱'], 0, 'mechanisms'],
  ['没有三人匹配由机制排驾驶员', ['钟离', '迪奥娜', '七七', '丽莎'], 0, 'mechanisms'],
]
for (const [title, names, count, kind] of cases) test(title + '：真实入口保留实际四人、充能和120秒', { skip: !findExe(), timeout: 180000 }, async () => {
  const r = await runGcsimAxis({ calcable: hybridMembers(names), duration: 120, iterations: 20 })
  assert.equal(r.ok, true, r.reason)
  assert.equal(r.rotationMatch?.count, count, JSON.stringify(r.warnings))
  assert.equal(r.rotationMatch?.kind, kind)
  assert.ok(r.warnings.some(w => /混合排轴匹配/.test(w)))
  assert.equal(r.quality?.backend, r.backend)
  assert.equal(r.quality?.iterations, 20)
  assert.equal(r.quality?.failedIterations, 0)
  assert.equal(r.quality?.candidate?.kind, kind)
  assert.equal(r.quality?.candidate?.matchCount, count)
  assert.equal(r.quality?.searchDecision?.tier, count)
  assert.equal(r.rotationMatch?.searchDecision?.tier, count)
  assert.ok(r.quality?.searchStats?.runs > 0)
  assert.equal(r.quality?.warningCount, r.warnings.length)
  assert.match(r.script, /duration=120/)
  assert.doesNotMatch(r.script, /ignore_burst_energy=true/)
  assert.deepEqual(r.members.map(m => m.name), names)
  if (count === 3) assert.doesNotMatch(r.script, /\bzhongli\b/)
})

test('火神队希诺宁换万叶：保留三人固定核心，并实际删除缺席角色', { skip: !findExe(), timeout: 180000 }, async () => {
  const names = ['玛薇卡', '班尼特', '茜特菈莉', '枫原万叶']
  const r = await runGcsimAxis({ calcable: hybridMembers(names), duration: 120, iterations: 20 })
  assert.equal(r.ok, true, r.reason)
  assert.equal(r.rotationMatch?.count, 3)
  assert.equal(r.rotationMatch?.presetId, 'team-19')
  assert.deepEqual(r.rotationMatch?.replacement, { removed: ['希诺宁'], added: ['枫原万叶'] })
  assert.doesNotMatch(r.script, /\bxilonen\b/)
  assert.match(r.script, /mavuika charge:2, charge\[hold=32\]/)
})

test('最终只请求单次迭代也会执行匹配，不绕回旧通用轴', { skip: !findExe(), timeout: 180000 }, async () => {
  const r = await runGcsimAxis({ calcable: hybridMembers(['胡桃', '行秋', '夜兰', '钟离']), duration: 120, iterations: 1 })
  assert.equal(r.ok, true, r.reason)
  assert.equal(r.rotationMatch?.count, 4)
})

test('推荐初筛也使用同一混合排轴入口，不因旧通用重击错误丢弃队伍', { skip: !findExe(), timeout: 30000 }, async () => {
  const dps = await probeTeam(hybridMembers(['胡桃', '行秋', '夜兰', '迪奥娜']), { duration: 120 })
  assert.ok(Number.isFinite(dps) && dps > 0)
})
