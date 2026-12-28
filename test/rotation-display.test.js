import test from 'node:test'
import assert from 'node:assert/strict'
import { displaySandroneWindows, formatActionCounts, formatMeanCount, formatRotationDisplay } from '../model/rotation-display.js'
import { rotationOf } from '../model/rotations.js'
import { actionToGcsim, formatRotationText } from '../model/axis-gcsim.js'

test('手法显示：隐藏桑多涅帧数而不影响实际蓄力参数', () => {
  const action = rotationOf('桑多涅').open.split(',')[1]
  const timeline = [{ char: '桑多涅', action }, { char: '奥黛塔', action: 'Q' }]
  assert.equal(formatRotationDisplay(formatRotationText({ timeline })), '桑多涅重击 → 奥黛塔Q')
  assert.equal(actionToGcsim(timeline[0].action), 'charge[frames=181]')
})

test('手法显示：手写轴、社区动作和多参数保留次数、间隔及说明', () => {
  const manual = '桑多涅 重击[frames=181]×2+Q ｜ 米提亚 E长按[hold=1]+普攻×4'
  assert.equal(formatRotationDisplay(manual), '桑多涅 重击×2+Q ｜ 米提亚 E长按+普攻×4')
  const community = 'charge[hold=6, final=1], dash[charge_cancel=1, travel=d_travel_f], skill [recast=1]'
  assert.equal(formatRotationDisplay(community), 'charge, dash, skill')
  assert.equal(formatRotationDisplay('dash[charge_cancel] → Q（就绪时）'), 'dash → Q（就绪时）')
  const notes = '[1] 【手法】达妮卡E（放锚） → 重击×3 [推荐]'
  assert.equal(formatRotationDisplay(notes), notes)
  assert.equal(formatRotationDisplay(null), '')
})

test('实际动作均值独立于命中统计，未返回统计时不虚构一次', () => {
  assert.equal(formatActionCounts({ sources: { charge: { mean: 26.375 }, skill: { mean: 12 }, burst: 4.5, swap: 8 } }), 'E ×12 · Q ×4.5 · 重击 ×26.38')
  assert.equal(formatActionCounts(null), '')
  assert.equal(formatMeanCount(0.001), '<0.01')
  assert.equal(formatMeanCount(0.25), '0.25')
  assert.equal(formatMeanCount(undefined), '')
})

test('时长写在两段重击处，不误标队友的重击', () => {
  const text = '米提亚重击Q重击 → 桑多涅：E → 重击[frames=181] → Q → 重击'
  assert.equal(displaySandroneWindows(text, 5, 3), '米提亚重击Q重击 → 桑多涅：E → 重击约5秒 → Q → 重击约3秒')
})
