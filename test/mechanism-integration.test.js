import test from 'node:test'
import assert from 'node:assert/strict'
import { runGcsimAxis } from '../model/axis-gcsim.js'
import { findExe } from '../model/gcsim-engine.js'
import { hybridMembers } from '../tools/hybrid-fixtures.mjs'

test('真实整轴入口接收装备上下文且返回同次取样的机制证据', { skip: !findExe(), timeout: 180000 }, async () => {
  const names = ['玛薇卡', '班尼特', '茜特菈莉', '枫原万叶']
  const members = hybridMembers(names)
  members[1].sets = { 昔日宗室之仪: 4 }
  members[3].sets = { 翠绿之影: 4 }
  const before = JSON.stringify(members)
  const r = await runGcsimAxis({ calcable: members, duration: 120, iterations: 20 })
  assert.equal(r.ok, true, r.reason)
  assert.equal(r.rotationMatch.count, 3)
  assert.equal(r.rotationMatch.mechanisms.weaponCount, 4)
  assert.equal(r.rotationMatch.mechanisms.activeSetCount, 2)
  assert.ok(r.mechanismAudit.rows.some(n => n.kind === 'set' && n.id === 'viridescentvenerer' && n.owner === '枫原万叶'))
  assert.ok(r.mechanismAudit.rows.some(n => n.kind === 'set' && n.id === 'noblesseoblige' && n.owner === '班尼特'))
  assert.doesNotMatch(r.script, /\bxilonen\b/)
  assert.equal(JSON.stringify(members), before)
})

test('两件套不进入四件触发规则，已有显式手法仍原样执行', { skip: !findExe(), timeout: 30000 }, async () => {
  const names = ['迪卢克', '行秋', '班尼特', '钟离']
  const members = hybridMembers(names)
  members[3].sets = { 悠古的磐岩: 2 }
  const r = await runGcsimAxis({ calcable: members, duration: 120, iterations: 1,
    rotation: { rawScript: 'active diluc;\nwhile f() < 7200 { diluc attack:4; wait(1); }' } })
  assert.equal(r.ok, true, r.reason)
  assert.equal(r.rotationMatch ?? null, null)
  assert.ok(!r.script.includes('pick_up_crystallize'))
  assert.ok(!r.mechanismAudit.rows.some(n => n.id === 'archaicpetra'))
})
