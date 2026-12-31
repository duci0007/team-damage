import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CHAR_MAP } from '../model/config.js'
import { MECHANISM_CATALOG as catalog, MECHANISM_RULES, buildMechanismContext, equipmentVariants, auditMechanismEvents } from '../model/mechanism-registry.js'
import { buildHybridPlans } from '../model/hybrid-rotations.js'
import { actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { hybridMembers } from '../tools/hybrid-fixtures.mjs'
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const options = { duration: 120, frames, actionToGcsim, wrap: wrapEnergyAwareLoop }
const names = ['香菱', '行秋', '班尼特', '砂糖']
const presets = [{ id: 'test-snapshot', names, main: '香菱', order: ['砂糖', '行秋', '班尼特', '香菱'] }]

test('全量目录与固定引擎源码可复现一致，不把事件索引冒充语义完整审查', () => {
  assert.equal(Object.keys(catalog.characters).length, new Set(Object.values(CHAR_MAP)).size)
  const mapping = JSON.parse(fs.readFileSync(new URL('../data/gcsim-names.json', import.meta.url)))
  assert.equal(Object.keys(catalog.weapons).length, new Set(Object.values(mapping.weapons)).size)
  assert.equal(Object.keys(catalog.sets).length, new Set(Object.values(mapping.sets)).size)
  assert.equal(catalog.counts.sourceUnresolved, 0)
  for (const kind of ['characters', 'weapons', 'sets']) for (const entry of Object.values(catalog[kind])) {
    assert.ok(entry.sourceFacts.files.length)
    for (const f of entry.sourceFacts.files) assert.match(f.sha256, /^[a-f\d]{64}$/)
  }
  execFileSync(process.execPath, ['tools/build-mechanism-catalog.mjs', '--check'], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'pipe' })
})

test('公共被动和未实装状态不混淆，规则指向真实目录实体', () => {
  assert.ok(catalog.weapons.favoniussword.sourceFacts.events.includes('OnEnemyDamage'))
  assert.ok(catalog.weapons.thrillingtalesofdragonslayers.sourceFacts.events.includes('OnCharacterSwap'))
  assert.equal(catalog.weapons.talkingstick.engineSupport, 'incomplete-rejected')
  assert.equal(catalog.sets.yaotianfengcuihuayin.engineSupport, '2pc-only-4pc-rejected')
  assert.ok(catalog.unsupported.weapons.length > 0 && catalog.unsupported.sets.length > 0)
  for (const r of MECHANISM_RULES) for (const id of r.ids) assert.ok(catalog[r.kind === 'weapon' ? 'weapons' : 'sets'][id], id)
})

test('只采纳实际成员、实际武器和激活件数，不替换用户装备或读入缺席者', () => {
  const members = hybridMembers(names)
  members[3].av.weapon.name = '讨龙英杰谭'
  members[3].sets = { 翠绿之影: 2 }
  const outsider = hybridMembers(['枫原万叶'])[0]
  outsider.sets = { 翠绿之影: 4 }
  const before = JSON.stringify(members)
  const context = buildMechanismContext(names, members.concat(outsider))
  assert.ok(context.rules.some(r => r.id === 'ttds-next-recipient'))
  assert.ok(!context.rules.some(r => r.id === 'vv-on-field-reaction'))
  assert.ok(!context.nodes.some(n => n.owner === '枫原万叶'))
  assert.equal(JSON.stringify(members), before)
  members[3].sets = { 翠绿之影: 4 }
  assert.ok(buildMechanismContext(names, members).rules.some(r => r.id === 'vv-on-field-reaction'))
})

test('讨龙接力候选不会被通用装备候选挤没，持有者最后一位辅助直接切主C', () => {
  const members = hybridMembers(names)
  members[3].av.weapon.name = '讨龙英杰谭'
  const plans = buildHybridPlans({ ...options, names, members, presets })
  const relay = plans.filter(p => p.matchCount === 4 && p.equipmentVariant?.includes('next-recipient'))
  assert.ok(relay.length)
  assert.ok(plans.some(p => !p.equipmentVariant && p.matchCount === 4))
  for (const p of relay) {
    assert.equal(p.order.at(-2), '砂糖')
    assert.equal(p.order.at(-1), '香菱')
    assert.doesNotMatch(p.body, /add stats|add energy|ignore_burst_energy|set_status/)
    assert.equal(p.mechanisms.weaponCount, 4)
  }
})

test('磐岩需要实际四件套和持有者上场拾取，三人核心内仍先挂火再结晶', () => {
  const ns = ['玛薇卡', '班尼特', '茜特菈莉', '钟离']
  const members = hybridMembers(ns)
  members[3].sets = { 悠古的磐岩: 4 }
  const plans = buildHybridPlans({ ...options, names: ns, members })
  const gear = plans.filter(p => p.matchCount === 3 && p.body.includes('pick_up_crystallize'))
  assert.ok(gear.length)
  for (const p of gear) {
    assert.ok(p.body.indexOf('bennett attack, skill') < p.body.indexOf('pick_up_crystallize'))
    assert.ok(p.body.indexOf('pick_up_crystallize') < p.body.indexOf('citlali skill'))
    assert.match(p.body, /zhongli attack;\nwait\(36\);\npick_up_crystallize\("pyro"\)/)
    assert.doesNotMatch(p.body, /\bxilonen\b/)
  }
  members[3].sets = { 悠古的磐岩: 2 }
  assert.ok(!buildHybridPlans({ ...options, names: ns, members }).some(p => p.body.includes('pick_up_crystallize')))
})

test('装备约束与固定核心冲突时保留基线，不强行破坏三人顺序', () => {
  const members = hybridMembers(names)
  members[3].av.weapon.name = '讨龙英杰谭'
  const context = buildMechanismContext(names, members)
  assert.ok(equipmentVariants(context, '香菱').some(p => p.id.includes('next-recipient')))
  const current = ['神里绫人', '行秋', '班尼特', '砂糖']
  const equipment = hybridMembers(current)
  equipment[3].av.weapon.name = '讨龙英杰谭'
  const coreNames = ['宵宫', '行秋', '砂糖', '班尼特']
  const plans = buildHybridPlans({ ...options, names: current, members: equipment, presets: [{ id: 'three-order', names: coreNames,
    main: '宵宫', order: ['行秋', '砂糖', '班尼特', '宵宫'] }] })
  assert.ok(plans.some(p => p.matchCount === 3 && !p.equipmentVariant))
  assert.ok(!plans.some(p => p.matchCount === 3 && p.equipmentVariant?.includes('next-recipient')))
})

test('不完整实现和错误武器类型不激活排轴规则，未知效果不套通用被动', () => {
  const members = hybridMembers(names)
  members[0].av.weapon.name = '讨龙英杰谭' // 香菱是长柄，不能获取法器接力规则
  members[1].av.weapon.name = '未知武器'
  members[2].sets = { 遥天奉翠华引: 4 }
  const context = buildMechanismContext(names, members)
  assert.ok(!context.rules.some(r => r.id === 'ttds-next-recipient'))
  assert.ok(!context.rules.some(r => r.equipmentId === 'yaotianfengcuihuayin'))
})

test('没有事件不等于没有生效；观察日志不产生虚构覆盖率或属性', () => {
  const context = buildMechanismContext(names, hybridMembers(names))
  assert.deepEqual(auditMechanismEvents([], context).rows, [])
  const observed = auditMechanismEvents([{ char_index: 0, frame: 22, msg: "favonius proc'd" }], context)
  assert.ok(observed.rows.some(r => r.owner === '香菱' && r.observedEvents === 1))
  assert.ok(!('uptime' in observed) && !('bonus' in observed))
  const ttdsMembers = hybridMembers(names)
  ttdsMembers[3].av.weapon.name = '讨龙英杰谭'
  const shared = auditMechanismEvents([{ char_index: 0, frame: 390, msg: 'stat mod added', logs: { key: 'ttds' } }], buildMechanismContext(names, ttdsMembers))
  assert.equal(shared.modifiers[0].recipient, '香菱')
  assert.equal(shared.modifiers[0].candidateSources[0].owner, '砂糖')
  ttdsMembers[3].sets = { 翠绿之影: 4 }
  const vv = auditMechanismEvents([{ char_index: 3, frame: 400, msg: 'vv 4pc proc: vvpyro' }], buildMechanismContext(names, ttdsMembers))
  assert.ok(vv.rows.some(n => n.id === 'viridescentvenerer'))
})
