import test from 'node:test'
import assert from 'node:assert/strict'
import { CHAR_TEMPLATES, buildTemplateCandidates } from '../model/rotation-templates.js'
import { actionToGcsim } from '../model/axis-gcsim.js'

test('template registry covers mechanism-heavy characters with gcsim conditions', () => {
  for (const [name, tpl] of Object.entries(CHAR_TEMPLATES)) {
    assert.ok(tpl.gcsim, `${name} should have gcsim id`)
    assert.ok(tpl.label && tpl.label.length > 4, `${name} should describe its mechanism`)
    assert.ok(Array.isArray(tpl.lines) && tpl.lines.length > 0, `${name} should have action lines`)
    assert.ok(tpl.lines.every(l => l.trim().endsWith(';') || /[{}]$/.test(l.trim())), `${name} lines should end as gcsim statements`)
  }
})

test('template embeds cons/weapon branches for cross-account reuse', () => {
  const varka = CHAR_TEMPLATES['法尔伽'].lines.join('\n')
  assert.match(varka, /\.varka\.cons == 0/)
  assert.match(varka, /\.varka\.weapon == \.keys\.weapon\.gestofthemightywolf/)
  const chasca = CHAR_TEMPLATES['恰斯卡'].lines.join('\n')
  assert.match(chasca, /\.chasca\.cons >= 6 \{ chasca aim:6; \} else \{ chasca aim:4; \}/)
  const varesa = CHAR_TEMPLATES['瓦雷莎'].lines.join('\n')
  assert.match(varesa, /\.varesa\.status\.apex-drive/)
  assert.match(varesa, /high_plunge\[collision=1\]/)
})

test('buildTemplateCandidates generates one looped candidate per template character', () => {
  const names = ['瓦雷莎', '芙宁娜', '希诺宁', '班尼特']
  const out = buildTemplateCandidates({ names, durationSec: 120, actionToGcsim })
  // 瓦雷莎与希诺宁都有模板 → 各自生成一个候选
  assert.equal(out.length, 2)
  const c = out.find(x => x.source === '角色模板 瓦雷莎')
  assert.ok(c)
  assert.match(c.body, /^active \w+;\nwhile f\(\) < 7200 \{/)
  // 模板角色的动作块在循环内，且按 repeat=6 展开 6 次
  assert.equal((c.body.match(/apex-drive/g) || []).length, 6)
  // 队友按默认手法生成带 .ready 门控的行
  assert.match(c.body, /if \.furina\.burst\.ready \{ furina burst; \}/)
  // 队伍没有模板角色时返回空
  assert.deepEqual(buildTemplateCandidates({ names: ['胡桃', '夜兰', '钟离', '莫娜'], durationSec: 120, actionToGcsim }), [])
})

test('角色模板文字与实际队友顺序一致，不暴露重击帧数', () => {
  const names = ['桑多涅', '奥黛塔', '阿罗夏', '七七']
  const c = buildTemplateCandidates({ names, actionToGcsim }).find(c => c.main === '桑多涅')
  assert.match(c.text, /^七七EQ（可补E） → 奥黛塔EQE → 阿罗夏EQ → 桑多涅：E → 重击 → Q → 重击/)
  assert.doesNotMatch(c.text, /frames=|角色模板/)
  assert.equal(c.body.split('sandrone charge[frames=181];').length, 3)
  assert.ok(c.body.indexOf('qiqi skill;') < c.body.indexOf('odette skill;'))
  assert.ok(c.body.indexOf('odette skill;') < c.body.indexOf('alyosha skill;'))
})
