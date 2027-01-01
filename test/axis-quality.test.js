import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSimulationQuality, formatSimulationQuality } from '../model/axis-gcsim.js'

test('结果质量摘要保留后端、复验决策、候选来源与提示数量', () => {
  const decision = { tier: 4, screened: 9, valid: 7, confirmations: 2, iterations: 100, topGapPct: 2.4, adaptive: true }
  const quality = buildSimulationQuality({
    backend: 'exe', engineVersion: 'cc50429+patches-22',
    iterations: 100, failedIterations: 0,
    searchStats: { runs: 18, reused: 27 },
    rotationMatch: { kind: 'fixed', count: 4, presetId: 'team-01', source: '固定队' },
    searchDecision: decision,
    warnings: ['装备条件：测试', '混合排轴匹配 4/4：有效 7/9', '手法适用说明：示例'],
  })
  assert.equal(quality.backend, 'exe')
  assert.equal(quality.engineVersion, 'cc50429+patches-22')
  assert.equal(quality.iterations, 100)
  assert.equal(quality.failedIterations, 0)
  assert.equal(quality.complete, true)
  assert.deepEqual(quality.searchStats, { runs: 18, reused: 27 })
  assert.deepEqual(quality.searchDecision, decision)
  assert.deepEqual(quality.candidate, {
    kind: 'fixed', matchCount: 4, presetId: 'team-01', source: '固定队', adaptive: true,
  })
  assert.equal(quality.warningCount, 3)
  assert.equal(quality.equipmentWarningCount, 1)
  assert.equal(quality.mechanismNoteCount, 1)
  const text = formatSimulationQuality(quality)
  assert.match(text, /^质量：exe · cc50429\+patches-22 · 100 次迭代 · 匹配 4\/4 · 自适应复验 2 条 · 首二差 2\.4% · 候选实跑 18 \/ 缓存 27 · 提示 3 条$/)
  assert.equal(formatSimulationQuality(null), '')
})

test('单次或非自适应结果不虚构复验说明，失败迭代明确标记未完整', () => {
  const quality = buildSimulationQuality({
    backend: 'wasm', iterations: 1, failedIterations: 1,
    warnings: ['装备条件：测试'],
  })
  assert.equal(quality.complete, false)
  assert.equal(quality.searchDecision, null)
  assert.equal(quality.candidate, null)
  assert.equal(formatSimulationQuality(quality), '质量：wasm · 1 次迭代 · 失败 1 次 · 提示 1 条')
})
