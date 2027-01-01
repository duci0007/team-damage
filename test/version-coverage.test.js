import test from 'node:test'
import assert from 'node:assert/strict'
import { buildVersionCoverage } from '../tools/audit-version-coverage.mjs'

test('版本覆盖审计：当前角色、机制、calc73、武器和预设结构一致', () => {
  const report = buildVersionCoverage()
  assert.equal(report.summaries.strictOk, true, JSON.stringify({
    errors: report.errors, unexpected: report.unexpected,
  }))
  assert.equal(report.summaries.characters.mapped, 129)
  assert.equal(report.summaries.characters.mapEntries, 132)
  assert.equal(report.summaries.characters.aliases, 3)
  assert.equal(report.characters.mechanisms.records, 129)
  assert.deepEqual(report.characters.mechanisms.unreviewed, [])
  assert.equal(report.characters.calc73.total, 133)
  assert.equal(report.characters.calc73.matched, 129)
  assert.deepEqual(report.characters.calc73.missingForMapped, [])
  assert.deepEqual(new Set(report.known.calc73OnlyCharacters), new Set(['水主', '雷主', '萍末', '青枰']))
  assert.equal(report.weapons.calc73.total, 258)
  assert.equal(report.weapons.gcsimNames, 256)
  assert.equal(report.weapons.catalog, 256)
  assert.deepEqual(new Set(report.known.calc73OnlyWeapons), new Set(['武器-长柄', '7.4测试长柄武器1']))
  assert.deepEqual(report.characters.wasmSupported.extra, [])
  assert.equal(report.weapons.gcsimOnly.length, 0)
  assert.equal(report.weapons.sets.gcsimNames, 57)
  assert.equal(report.weapons.sets.catalog, 57)
  assert.equal(report.characters.templates.unknown.length, 0)
  assert.equal(report.characters.presets.unknown.length, 0)
  assert.equal(report.summaries.staleAllowlistCount, 0)
})

test('版本覆盖审计：空允许清单会把已知差异识别为意外缺口', () => {
  const report = buildVersionCoverage({ allowlist: {} })
  assert.equal(report.summaries.strictOk, false)
  assert.deepEqual(new Set(report.unexpected.calc73Characters), new Set(['水主', '雷主', '萍末', '青枰']))
  assert.deepEqual(new Set(report.unexpected.calc73Weapons), new Set(['武器-长柄', '7.4测试长柄武器1']))
  assert.equal(report.unexpected.wasmUnsupportedCharacters.length, 5)
  assert.equal(report.summaries.errorCount, 0)
  assert.equal(report.summaries.unexpectedCount, 11)
})
