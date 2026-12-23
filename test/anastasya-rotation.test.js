import test from 'node:test'
import assert from 'node:assert/strict'
import { toGcsimChar } from '../model/config.js'
import { actionToGcsim } from '../model/axis-gcsim.js'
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
