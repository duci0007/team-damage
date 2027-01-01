import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAR_MAP, toGcsimChar } from '../model/config.js'
import { actionToGcsim, wrapEnergyAwareLoop } from '../model/axis-gcsim.js'
import { CHARACTER_MECHANISMS, canonicalCharacterName, characterMechanism, characterSupport } from '../model/character-mechanisms.js'
import { TEAM_PRESETS, rankTeamPresets, buildHybridPlans, searchHybrid } from '../model/hybrid-rotations.js'
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const options = { duration: 120, frames, actionToGcsim, wrap: wrapEnergyAwareLoop }

test('所有已映射角色/元素形态都有独立机制记录，别名不重复计数', () => {
  assert.equal(Object.keys(CHARACTER_MECHANISMS).length, new Set(Object.values(CHAR_MAP)).size)
  for (const [name, id] of Object.entries(CHAR_MAP)) {
    const m = characterMechanism(name)
    assert.equal(m.id, id, name)
    assert.ok(m.description && m.element && m.weapon, name)
    assert.notEqual(m.source, 'unreviewed', name)
  }
  assert.equal(canonicalCharacterName('丹妮卡'), '达妮卡')
  assert.notEqual(characterMechanism('旅行者·冰（空）').id, characterMechanism('旅行者·草（空）').id)
})

test('固定队仅接受4或3人匹配，输入顺序和别名不影响匹配数', () => {
  assert.ok(TEAM_PRESETS.length >= 40)
  const a = rankTeamPresets(['胡桃', '行秋', '夜兰', '钟离'])
  assert.equal(a[0].matchCount, 4)
  assert.deepEqual(a, rankTeamPresets(['钟离', '夜兰', '行秋', '胡桃']))
  assert.deepEqual(rankTeamPresets(['丹妮卡', '达妮卡', '七七', '砂糖']), [])
  assert.deepEqual(rankTeamPresets(['未知角色', '七七', '砂糖', '钟离']), [])
})

test('只有两人或一人相同不借固定队，直接按实际角色机制生成', async () => {
  const names = ['胡桃', '行秋', '迪奥娜', '丽莎']
  const presets = [{ id: 'two', names: ['胡桃', '行秋', '夜兰', '钟离'], main: '胡桃', order: ['钟离', '行秋', '夜兰', '胡桃'] }]
  assert.deepEqual(rankTeamPresets(names, presets), [])
  const plans = buildHybridPlans({ ...options, names, presets })
  assert.ok(plans.length)
  assert.ok(plans.every(p => p.matchCount === 0 && p.presetId === null))
  const calls = []
  const r = await searchHybrid({ duration: 120, plans: [{ body: 'bad-two', matchCount: 2 }, { body: 'pure', matchCount: 0 }],
    evaluate: async body => { calls.push(body); return { dps: body === 'bad-two' ? 999999 : 50 } },
  })
  assert.equal(r.body, 'pure')
  assert.ok(!calls.includes('bad-two'))
})

test('火神融化三人核心沿用原连段，删除希诺宁并在挂火后、挂冰前插入万叶', () => {
  const names = ['玛薇卡', '班尼特', '茜特菈莉', '枫原万叶']
  const plans = buildHybridPlans({ ...options, names }).filter(p => p.matchCount === 3)
  assert.ok(plans.length)
  assert.ok(plans.every(p => p.presetId === 'team-19'))
  for (const p of plans) {
    assert.deepEqual(p.replacement, { removed: ['希诺宁'], added: ['枫原万叶'] })
    assert.doesNotMatch(p.body, /\bxilonen\b/)
    assert.match(p.body, /mavuika charge:2, charge\[hold=32\], charge\[final=1\]/)
    assert.ok(p.body.indexOf('bennett attack, skill') < p.body.indexOf('kazuha skill'))
    assert.ok(p.body.indexOf('kazuha skill') < p.body.indexOf('citlali skill'))
    assert.ok(p.body.indexOf('citlali attack:2') < p.body.indexOf('mavuika skill[hold=1]'))
    assert.doesNotMatch(p.body, /add set|add stats|resist=|energy/)
  }
  assert.ok(plans.some(p => !p.body.includes('kazuha burst')))
  assert.ok(plans.some(p => p.body.includes('kazuha burst')))
})

test('部分匹配只借出场偏好，所有动作和状态只能引用当前四人', () => {
  const names = ['胡桃', '行秋', '夜兰', '迪奥娜']
  const plans = buildHybridPlans({ ...options, names })
  assert.ok(plans.some(p => p.matchCount === 3))
  assert.ok(plans.length <= 30)
  for (const p of plans) {
    assert.doesNotMatch(p.body, /\bzhongli\b/)
    for (const n of names) assert.match(p.body, new RegExp('\\b' + toGcsimChar(n) + '\\s+(?:skill|burst|attack|charge)'))
  }
  assert.deepEqual(plans.map(p => p.body), buildHybridPlans({ ...options, names: names.slice().reverse() }).map(p => p.body))
})

test('完全无预设时仍按每人机制排轴；缺少原主C时不保留其动作', () => {
  const names = ['凝光', '阿贝多', '迪奥娜', '丽莎']
  const plans = buildHybridPlans({ ...options, names, presets: [] })
  assert.ok(plans.length > 0)
  assert.ok(plans.every(p => p.matchCount === 0 && p.presetId === null))
  const missingMain = buildHybridPlans({ ...options, names, presets: [
    { id: 'missing', names: ['胡桃', '阿贝多', '迪奥娜', '丽莎'], order: ['丽莎', '迪奥娜', '阿贝多', '胡桃'], main: '胡桃' },
  ] })
  assert.ok(missingMain.some(p => p.matchCount === 3))
  for (const p of missingMain) { assert.equal(p.main, '凝光'); assert.doesNotMatch(p.body, /\bhutao\b/) }
})

test('双形态后台位不强制站场，E绑定动作、特殊资源与命座交给角色块', () => {
  const r = characterSupport('雷电将军', ['胡桃', '雷电将军', '行秋', '钟离'], actionToGcsim)
  assert.doesNotMatch(r.lines.join('\n'), /raiden burst/)
  assert.match(r.lines.join('\n'), /raiden skill/)
  const plans = buildHybridPlans({ ...options, names: ['玛拉妮', '希诺宁', '砂糖', '玛薇卡'] })
  assert.ok(plans.some(p => /mualani\.momentum/.test(p.body)))
  assert.ok(plans.some(p => p.text.includes('Q起手')))
})

test('匹配数优先，不让低匹配高分覆盖固定队；同档复验后选高分', async () => {
  const calls = []
  const result = await searchHybrid({ duration: 120, iterations: 200,
    plans: [{ body: 'four-a', matchCount: 4 }, { body: 'four-b', matchCount: 4 }, { body: 'three', matchCount: 3 }],
    evaluate: async (body, seconds, count) => { calls.push([body, seconds, count]); return { dps: body === 'four-b' ? 60 : body === 'three' ? 1000 : 50 } },
  })
  assert.equal(result.body, 'four-b')
  assert.equal(result.matchCount, 4)
  assert.ok(calls.filter(c => c[2] === 200).length === 2)
  assert.ok(!calls.some(c => c[0] === 'three'))
})

test('穷举候选先做空白规范化去重，同体保留更高匹配档并只实跑一次', async () => {
  const calls = []
  const result = await searchHybrid({ duration: 120,
    plans: [{ body: 'active hu tao;\nwhile f() < 7200 {\n  wait(1);\n}\n', matchCount: 4, source: '高匹配' }],
    candidates: [{ body: 'active hu tao;\nwhile f() < 7200 {\n wait(1);\n}', matchCount: 0, source: '低匹配' }],
    evaluate: async body => { calls.push(body); return { dps: 80 } },
  })
  assert.equal(result.source, '高匹配')
  assert.equal(calls.filter(body => body.includes('wait(1)')).length, 2)
  assert.equal(calls.filter(body => body.includes('active hu tao')).length, 2)
})

test('同档候选较多时按分差自适应复验，首选复验失败会回退确认后续候选', async () => {
  const calls = []
  const far = await searchHybrid({ duration: 120, iterations: 200,
    plans: [
      { body: 'far-a', matchCount: 4, source: 'a' },
      { body: 'far-b', matchCount: 4, source: 'b' },
      { body: 'far-c', matchCount: 4, source: 'c' },
    ],
    evaluate: async (body, _, count) => {
      calls.push([body, count])
      return { dps: body === 'far-a' ? 100 : body === 'far-b' ? 70 : 50 }
    },
  })
  assert.equal(far.body, 'far-a')
  assert.equal(far.searchDecision.confirmations, 1)
  assert.equal(calls.filter(c => c[0] === 'far-a' && c[1] === 200).length, 1)
  assert.equal(calls.filter(c => c[0] === 'far-b' && c[1] === 200).length, 0)
  calls.length = 0
  const close = await searchHybrid({ duration: 120, iterations: 200,
    plans: [
      { body: 'close-a', matchCount: 4, source: 'a' },
      { body: 'close-b', matchCount: 4, source: 'b' },
      { body: 'close-c', matchCount: 4, source: 'c' },
    ],
    evaluate: async (body, _, count) => {
      calls.push([body, count])
      return { dps: body === 'close-a' ? 100 : body === 'close-b' ? (count === 20 ? 98 : 120) : 50 }
    },
  })
  assert.equal(close.body, 'close-b')
  assert.equal(close.searchDecision.confirmations, 2)
  assert.equal(calls.filter(c => c[1] === 200).length, 2)
  calls.length = 0
  const fallback = await searchHybrid({ duration: 120, iterations: 200,
    plans: [
      { body: 'fallback-a', matchCount: 4, source: 'a' },
      { body: 'fallback-b', matchCount: 4, source: 'b' },
      { body: 'fallback-c', matchCount: 4, source: 'c' },
    ],
    evaluate: async (body, _, count) => {
      calls.push([body, count])
      if (count === 200 && (body === 'fallback-a' || body === 'fallback-b')) return null
      return { dps: body === 'fallback-a' ? 100 : body === 'fallback-b' ? 60 : 40 }
    },
  })
  assert.equal(fallback.body, 'fallback-c')
  assert.equal(fallback.searchDecision.confirmations, 3)
})

test('高匹配初筛或复验全失败才降档，失败结果和旧分数不冒充复验', async () => {
  const warnings = []
  const r = await searchHybrid({ duration: 120, warnings,
    candidates: [{ body: 'four', dps: 99999, matchCount: 4 }], plans: [{ body: 'three', matchCount: 3 }, { body: 'zero', matchCount: 0 }],
    evaluate: async (body, _, count) => body === 'four' && count > 20 ? null : { dps: body === 'four' ? 900 : 80 },
  })
  assert.equal(r.body, 'three')
  assert.equal(r.matchCount, 3)
  assert.ok(warnings.some(w => /4\/4.*继续降档/.test(w)))
})

test('无常规主C时比较不同驾驶员，雷神不多补第五A，闲云跳跃后必须落地', () => {
  const support = buildHybridPlans({ ...options, names: ['钟离', '迪奥娜', '七七', '丽莎'], presets: [] })
  assert.ok(new Set(support.map(p => p.main)).size >= 2)
  assert.ok(support.some(p => /\b(?:lisa|diona|zhongli|qiqi) attack/.test(p.body)))
  const raiden = buildHybridPlans({ ...options, names: ['雷电将军', '钟离', '行秋', '班尼特'], presets: [] })
  assert.ok(raiden.length)
  for (const p of raiden) assert.doesNotMatch(p.body, /raiden attack;\s+raiden attack;\s+raiden attack;\s+raiden attack;\s+raiden attack, charge/)
  const plunge = buildHybridPlans({ ...options, names: ['胡桃', '夜兰', '芙宁娜', '闲云'] })
  assert.ok(plunge.length)
  assert.ok(plunge.some(p => /hutao jump, low_plunge/.test(p.body)))
  assert.ok(plunge.some(p => /\.hutao\.status\.xianyun-airborne-buff/.test(p.body)))
  const xiao = buildHybridPlans({ ...options, names: ['魈', '珐露珊', '芙宁娜', '闲云'] })
  // 魈可由自身Q或闲云提供腾空，不再假设普通跳跃也能下落。
  for (const p of xiao.filter(p => p.main === '魈')) assert.match(p.body, /\.xiao\.status\.xiaoburst > 12 \|\| \.xiao\.status\.xianyun-airborne-buff > 60/)
})

test('角色别名保持命座分支，纯辅助预设的空排列也能正常补全', () => {
  const base = { ...options, names: ['安娜丝塔夏', '奥黛塔', '达妮卡', '阿罗夏'], cons: { 安娜丝塔夏: 6, 达妮卡: 2 } }
  const alias = { ...options, names: ['安娜斯塔夏', '奥黛塔', '丹妮卡', '阿罗夏'], cons: { 安娜斯塔夏: 6, 丹妮卡: 2 } }
  assert.deepEqual(buildHybridPlans(base).map(p => p.body), buildHybridPlans(alias).map(p => p.body))
  const pureSupport = buildHybridPlans({ ...options, names: ['纳西妲', '行秋', '夜兰', '久岐忍'] })
  assert.ok(pureSupport.length)
  assert.ok(pureSupport.some(p => p.matchCount === 4))
})
