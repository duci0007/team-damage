import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadAtlasCandidates } from '../model/rotation-atlas.js'

const team = ['mavuika', 'citlali', 'xilonen', 'bennett']
const makeMembers = () => [
  { name: '玛薇卡', av: { name: '玛薇卡', cons: 0, weapon: { name: '焚曜千阳', affix: 1 } } },
  { name: '茜特菈莉', av: { cons: 0, weapon: { name: '祭星者之望', affix: 1 } } },
  { name: '希诺宁', av: { cons: 0, weapon: { name: '岩峰巡歌', affix: 1 } } },
  { name: '班尼特', av: { cons: 6, weapon: { name: '西风剑', affix: 3 } } },
]
const makeRecord = changes => ({
  id: 'mavuika-c0-sig1', team: [...team], focalHero: 'mavuika', constellation: 0,
  weapon: { name: 'athousandblazingsuns', refine: 1 },
  body: 'active mavuika;\nwhile f() < 7200 { bennett skill, burst; xilonen skill, attack:2; citlali skill; mavuika burst, charge; }',
  verifiedDuration: 120, verifiedIterations: 1000, comparative: true, traceAudit: true,
  engineModelCaveats: [], source: { url: 'https://keqingmains.com/q/mavuika-quickguide/', authors: ['source-author'] },
  ...changes,
})

function fixture (t, candidates = [makeRecord()]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'team-damage-atlas-'))
  const file = path.join(directory, 'verified.json')
  const save = value => fs.writeFileSync(file, JSON.stringify(value))
  save({ schemaVersion: 1, candidates })
  t.after(() => {
    const resolved = path.resolve(directory)
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep), 'test cleanup must stay in OS tmp')
    fs.rmSync(resolved, { recursive: true, force: true })
  })
  return { file, save, load: changes => loadAtlasCandidates({ file, members: makeMembers(), names: [...team], durationSec: 120, ...changes }) }
}

test('精确四人队与真实命座武器匹配，仅返回动作及来源元数据', t => {
  const f = fixture(t)
  const warnings = []
  const records = f.load({ warnings })
  assert.equal(records.length, 1)
  assert.deepEqual(Object.keys(records[0]).sort(), ['body', 'provenance', 'source', 'text'])
  assert.equal(records[0].provenance.constellation, 0)
  assert.equal(records[0].provenance.verifiedIterations, 1000)
  assert.deepEqual(records[0].provenance.source.authors, ['source-author'])
  assert.deepEqual(warnings, [])
  assert.equal(f.load({ names: [...team].reverse(), members: makeMembers().reverse() }).length, 1)
})

test('角色中文与canonical成员上下文均可；缺少真实av不能按names臆测投资', t => {
  const f = fixture(t)
  const members = makeMembers().map((member, index) => ({ ...member, name: team[index], av: { ...member.av, name: undefined } }))
  assert.equal(f.load({ members, names: ['玛薇卡', '茜特菈莉', '希诺宁', '班尼特'] }).length, 1)
  for (const input of [undefined, [], team.map(name => ({ name })), makeMembers().slice(0, 3)]) assert.deepEqual(f.load({ members: input }), [])
  assert.deepEqual(loadAtlasCandidates({ file: f.file, names: team, durationSec: 120 }), [])
})

test('错队、重复角色、names不一致及冲突角色字段不匹配', t => {
  const f = fixture(t)
  const wrong = makeMembers(); wrong[3].name = '香菱'
  const duplicate = makeMembers(); duplicate[3] = duplicate[0]
  const conflicting = makeMembers(); conflicting[0].char = { name: '玛拉妮' }
  assert.deepEqual(f.load({ members: wrong }), [])
  assert.deepEqual(f.load({ members: duplicate }), [])
  assert.deepEqual(f.load({ names: ['mavuika', 'citlali', 'xilonen', 'xiangling'] }), [])
  assert.deepEqual(f.load({ members: conflicting }), [])
})

test('实际命座须完全相等；字符串或非法命座不强制转换', t => {
  const f = fixture(t)
  for (const cons of [1, 6, '0', -1, 7, NaN, undefined]) {
    const members = makeMembers(); members[0].av.cons = cons
    assert.deepEqual(f.load({ members }), [], String(cons))
  }
})

test('武器与可选精炼精确匹配，不把另一把同类型武器视为通用适配', t => {
  const f = fixture(t)
  const wrong = makeMembers(); wrong[0].av.weapon.name = '螭骨剑'
  const refine = makeMembers(); refine[0].av.weapon.affix = 5
  const missing = makeMembers(); delete missing[0].av.weapon.affix
  assert.deepEqual(f.load({ members: wrong }), [])
  assert.deepEqual(f.load({ members: refine }), [])
  assert.deepEqual(f.load({ members: missing }), [])
  f.save({ schemaVersion: 1, candidates: [makeRecord({ weapon: { name: '焚曜千阳' } })] })
  assert.equal(f.load({ members: refine }).length, 1)
})

test('只有明确数值120秒启用，不隐式拉伸null、负值、数字字符串或其他轴长', t => {
  const f = fixture(t)
  for (const durationSec of [undefined, null, 0, -120, 60, 119.99, 180, '120', NaN, Infinity]) assert.deepEqual(f.load({ durationSec }), [], String(durationSec))
})

test('1000次、120秒、对照与逐帧证据缺一不可且不接受字符串', t => {
  const f = fixture(t, [
    makeRecord({ id: 'too-few', verifiedIterations: 999 }),
    makeRecord({ id: 'string-iterations', verifiedIterations: '1000' }),
    makeRecord({ id: 'string-duration', verifiedDuration: '120' }),
    makeRecord({ id: 'short-duration', verifiedDuration: 60 }),
    makeRecord({ id: 'no-comparison', comparative: false }),
    makeRecord({ id: 'no-trace', traceAudit: undefined }),
    makeRecord({ id: 'string-cons', constellation: '0' }),
    makeRecord(),
  ])
  const warnings = []
  assert.equal(f.load({ warnings }).length, 1)
  assert.equal(warnings.length, 7)
})

test('任何位置残留装备、词条、敌人、options或额外掉能都拒绝', t => {
  const fragments = [
    'options duration=120;', 'target lvl=103 resist=0.1;', 'energy every interval=480 amount=1;',
    'mavuika char lvl=90/90 cons=6 talent=10,10,10;', 'mavuika add weapon="serpentspine" refine=1 lvl=90/90;',
    'mavuika add set="obsidiancodex" count=4;', 'mavuika add stats cr=1;',
  ]
  const candidates = fragments.map((fragment, i) => makeRecord({ id: 'global-' + i, body: 'active mavuika; ' + fragment + '\nmavuika burst;' }))
  candidates.push(makeRecord({ id: 'nested-global', body: 'fn bad() { energy every interval=480 amount=1; } active mavuika; mavuika skill;' }))
  const f = fixture(t, candidates)
  const warnings = []
  assert.deepEqual(f.load({ warnings }), [])
  assert.equal(warnings.length, candidates.length)
})

test('注释和字符串中的配置文字允许，未闭合注释/字符串与空动作体拒绝', t => {
  const good = makeRecord({ body: '# options duration=60; target hp=1;\nprint("mavuika add stats cr=1; { ");\n/* energy every interval=1 amount=1; */\nactive mavuika; mavuika skill;' })
  const f = fixture(t, [good, makeRecord({ id: 'broken-string', body: 'print("never closed); mavuika skill;' }), makeRecord({ id: 'broken-comment', body: 'active mavuika; /* never closed' }), makeRecord({ id: 'comment-only', body: '# just a comment' })])
  const warnings = []
  assert.equal(f.load({ warnings }).length, 1)
  assert.equal(warnings.length, 3)
})

test('动作体不能引用队外角色、未知别名或只有无战斗文字', t => {
  const f = fixture(t, [
    makeRecord({ id: 'foreign-action', body: 'active mavuika; xiangling burst; mavuika skill;' }),
    makeRecord({ id: 'foreign-active', body: 'active xiangling; mavuika skill;' }),
    makeRecord({ id: 'unknown-action', body: 'active mavuika; mav skill;' }),
    makeRecord({ id: 'no-action', body: 'print("verified"); wait(7200);' }),
    makeRecord({ id: 'good-functions', body: 'fn combo() { mavuika skill; } active mavuika; while f()<7200 { bennett burst; combo(); }' }),
  ])
  const warnings = []
  assert.deepEqual(f.load({ warnings }).map(row => row.provenance.id), ['good-functions'])
  assert.equal(warnings.length, 4)
})

test('附加队友投资条件必须满足，未知条件fail-closed', t => {
  const requirements = { members: [
    { name: 'bennett', constellation: 6, weapon: { name: 'favoniussword', refine: 3 } },
    { name: 'xilonen', minConstellation: 0, maxConstellation: 1 },
  ] }
  const f = fixture(t, [makeRecord({ requirements })])
  assert.equal(f.load().length, 1)
  const wrongSupport = makeMembers(); wrongSupport[3].av.cons = 5
  assert.deepEqual(f.load({ members: wrongSupport }), [])
  const wrongSupportWeapon = makeMembers(); wrongSupportWeapon[3].av.weapon.affix = 1
  assert.deepEqual(f.load({ members: wrongSupportWeapon }), [])
  f.save({ schemaVersion: 1, candidates: [makeRecord({ requirements: { unknown: true } })] })
  const warnings = []
  assert.deepEqual(f.load({ warnings }), [])
  assert.equal(warnings.length, 1)
})

test('benchmarkDPS只作metadata，既不决定入选也不改变候选顺序', t => {
  const f = fixture(t, [makeRecord({ id: 'low', benchmarkDPS: 1 }), makeRecord({ id: 'high', benchmarkDPS: 999999999 })])
  assert.deepEqual(f.load().map(row => row.provenance.id), ['low', 'high'])
  f.save({ schemaVersion: 1, candidates: [makeRecord({ id: 'low', benchmarkDPS: 999999999 }), makeRecord({ id: 'high', benchmarkDPS: 1 })] })
  assert.deepEqual(f.load().map(row => row.provenance.id), ['low', 'high'])
})

test('缺少文件安静跳过，坏JSON和版本格式发出告警并可原地恢复', t => {
  const f = fixture(t)
  fs.unlinkSync(f.file)
  const missingWarnings = []
  assert.deepEqual(f.load({ warnings: missingWarnings }), [])
  assert.deepEqual(missingWarnings, [])
  fs.writeFileSync(f.file, '{')
  const malformedWarnings = []
  assert.deepEqual(f.load({ warnings: malformedWarnings }), [])
  assert.equal(malformedWarnings.length, 1)
  f.save({ schemaVersion: 2, candidates: [] })
  const versionWarnings = []
  assert.deepEqual(f.load({ warnings: versionWarnings }), [])
  assert.equal(versionWarnings.length, 1)
  f.save({ schemaVersion: 1, candidates: [makeRecord()] })
  assert.equal(f.load().length, 1)
})

test('mtime和size变化使缓存失效；同大小原地编辑也读取新内容', t => {
  const f = fixture(t)
  assert.equal(f.load()[0].provenance.id, 'mavuika-c0-sig1')
  const before = fs.statSync(f.file)
  f.save({ schemaVersion: 1, candidates: [makeRecord({ id: 'mavuika-c0-sig2' })] })
  const changed = new Date(before.mtimeMs + 2000)
  fs.utimesSync(f.file, changed, changed)
  assert.equal(fs.statSync(f.file).size, before.size)
  assert.equal(f.load()[0].provenance.id, 'mavuika-c0-sig2')
  f.save({ schemaVersion: 1, candidates: [makeRecord({ id: 'longer-id-to-change-the-size' })] })
  assert.equal(f.load()[0].provenance.id, 'longer-id-to-change-the-size')
})

test('读取失败不能固化为空缓存，同样元数据在文件恢复可读后重试', t => {
  const f = fixture(t)
  const originalRead = fs.readFileSync
  const mocked = t.mock.method(fs, 'readFileSync', function (file, ...args) {
    if (path.resolve(file) === path.resolve(f.file)) throw Object.assign(new Error('temporary sharing violation'), { code: 'EBUSY' })
    return originalRead.call(this, file, ...args)
  })
  const warnings = []
  assert.deepEqual(f.load({ warnings }), [])
  assert.equal(warnings.length, 1)
  const metadata = fs.statSync(f.file)
  mocked.mock.restore()
  assert.equal(fs.statSync(f.file).mtimeMs, metadata.mtimeMs)
  assert.equal(f.load().length, 1)
})

test('并发与缓存命中返回各自独立的嵌套metadata，不共享可变结果', async t => {
  const f = fixture(t, [makeRecord({ engineModelCaveats: ['documented caveat'], requirements: { members: [{ name: 'bennett', constellation: 6 }] } })])
  const [first, second] = await Promise.all([Promise.resolve().then(() => f.load()), Promise.resolve().then(() => f.load())])
  first[0].provenance.team.pop()
  first[0].provenance.source.authors.push('mutation')
  first[0].provenance.engineModelCaveats.push('mutation')
  first[0].provenance.requirements.members[0].constellation = 0
  assert.deepEqual(second[0].provenance.team, team)
  assert.deepEqual(second[0].provenance.source.authors, ['source-author'])
  assert.deepEqual(second[0].provenance.engineModelCaveats, ['documented caveat'])
  assert.equal(second[0].provenance.requirements.members[0].constellation, 6)
  assert.deepEqual(f.load(), second)
})

test('结构、来源和重复id无效的条目独立跳过，不吞掉有效候选', t => {
  const f = fixture(t, [
    null, makeRecord({ id: 'duplicate-team', team: ['mavuika', 'mavuika', 'xilonen', 'bennett'] }),
    makeRecord({ id: 'noncanonical-team', team: ['玛薇卡', 'citlali', 'xilonen', 'bennett'] }),
    makeRecord({ id: 'wrong-focal', focalHero: 'mualani' }),
    makeRecord({ id: 'bad-refine', weapon: { name: 'athousandblazingsuns', refine: '1' } }),
    makeRecord({ id: 'no-source', source: {} }),
    makeRecord({ id: 'bad-source', source: { url: 'javascript:alert(1)' } }),
    makeRecord({ id: 'bad-caveats', engineModelCaveats: false }), makeRecord(), makeRecord(),
  ])
  const warnings = []
  assert.equal(f.load({ file: pathToFileURL(f.file), warnings }).length, 1)
  assert.equal(warnings.length, 9)
})
