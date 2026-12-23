import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { calcHit } from '../model/dmg-core.js'

const formulas = JSON.parse(fs.readFileSync(new URL('../data/calc73/formulas.json', import.meta.url), 'utf8'))
const reactionRows = formulas.sheets['反应区']

test('7.3 workbook reaction coefficients agree with plugin formulas', () => {
  const names = reactionRows[17]
  const values = reactionRows[18]
  const expected = { 扩散: 0.6, 超载: 2.75, 燃烧: 0.25, 烈绽放: 3, 超绽放: 3 }
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(values[names.indexOf(name)], value, `${name} coefficient in 7.3 workbook`)
  }

  const swirl = calcHit({ reaction: 'swirl', charLv: 90, enemyRes: 0, attr: { mastery: 0 } })
  const lunarCharged = calcHit({ reaction: 'lunarCharged', charLv: 90, enemyRes: 0, attr: { mastery: 0 } })
  assert.ok(Math.abs(swirl.dmg - 1446.852 * 0.6) < 1e-9)
  assert.ok(Math.abs(lunarCharged.dmg - 1446.852 * 1.8) < 1e-9)
})
