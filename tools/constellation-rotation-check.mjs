import fs from 'node:fs'
import path from 'node:path'
import { TEAM_PRESETS, buildHybridPlans } from '../model/hybrid-rotations.js'
import { actionToGcsim, wrapEnergyAwareLoop, buildCharSections } from '../model/axis-gcsim.js'
import { configureEngine, runEngine } from '../model/gcsim-engine.js'
import { hybridMembers } from './hybrid-fixtures.mjs'

const outArg = process.argv.find(a => a.startsWith('--out='))
const out = path.resolve(outArg?.slice(6) || 'temp/constellation-rotation-validation.json')
const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
const newTeams = [
  'team-02', 'team-06', 'team-07', 'team-08', 'team-10',
  'team-12', 'team-15', 'team-17', 'team-20', 'team-21',
  'team-22', 'team-23', 'team-24', 'team-25', 'team-26',
  'team-37', 'team-38', 'team-42', 'team-46', 'team-47',
]
const variantCases = [
  { id: 'team-01', cons: { 胡桃: 1 }, label: '胡桃C1' },
  { id: 'team-17', cons: { 优菈: 2 }, label: '优菈C2' },
  { id: 'team-15', cons: { 荒泷一斗: 1 }, label: '一斗C1' },
  { id: 'team-11', cons: { 魈: 1 }, label: '魈C1' },
  { id: 'team-11', cons: { 魈: 6 }, label: '魈C6' },
  { id: 'team-13', cons: { 阿蕾奇诺: 6 }, label: '阿蕾奇诺C6' },
  { id: 'team-22', cons: { 恰斯卡: 6 }, label: '恰斯卡C6' },
  { id: 'team-23', cons: { 瓦雷莎: 6 }, label: '瓦雷莎C6' },
  { id: 'team-42', cons: { 兹白: 1 }, label: '兹白C1' },
  { id: 'team-37', cons: { 菲林斯: 1 }, label: '菲林斯C1' },
  { id: 'team-02', cons: { 芙宁娜: 6 }, label: '芙宁娜C6辅助' },
  { id: 'team-13', cons: { 夜兰: 1 }, label: '夜兰C1辅助' },
]

const seedById = new Map(TEAM_PRESETS.map(p => [p.id, p]))
const membersFor = (names, cons = {}) => hybridMembers(names).map(m => {
  m.cons = m.av.cons = Math.max(0, Math.trunc(Number(cons[m.name]) || 0))
  return m
})
const scriptFor = (lines, body, duration = 120) => [
  'options iteration=1 workers=1 duration=' + duration + ' swap_delay=12;',
  'target lvl=103 resist=0.1 pos=0,2.4 radius=2;',
  lines.join('\n'),
  body,
].join('\n')

async function run (seed, cons, preferVariant) {
  const members = membersFor(seed.names, cons)
  const sections = await buildCharSections(members)
  if (sections.unsupported.length) return { error: 'unsupported: ' + sections.unsupported.join(',') }
  const plans = buildHybridPlans({
    names: seed.names, members, duration: 120, cons, frames, actionToGcsim,
    wrap: wrapEnergyAwareLoop, presets: [seed],
  }).filter(p => p.matchCount === 4 && p.reviewedTimeline)
  const baseline = plans.find(p => !p.constellationVariant && !p.constellationSupport)
  const variant = plans.find(p => p.constellationVariant) || plans.find(p => p.constellationSupport)
  let plan = preferVariant ? variant : baseline
  let baselineHandlesCons = false
  if (preferVariant && !plan && baseline?.body?.includes('.cons')) {
    plan = baseline
    baselineHandlesCons = true
  }
  if (!plan) return { error: preferVariant ? 'no constellation variant' : 'no baseline phase plan' }
  const r = await runEngine(scriptFor(sections.lines, plan.body), { prefer: 'exe', iterations: 1 })
  if (r.error) return { error: r.error }
  return {
    dps: r.stats?.dps?.mean,
    duration: r.stats?.duration?.mean,
    iterations: r.stats?.iterations,
    constellationVariant: plan.constellationVariant?.id || null,
    constellationSupport: plan.constellationSupport || null,
    baselineHandlesCons,
  }
}

configureEngine({ backend: 'exe' })
const rows = []
for (const id of newTeams) {
  const seed = seedById.get(id)
  rows.push({ id, names: seed.names, kind: 'phase', ...await run(seed, {}, false) })
}
for (const c of variantCases) {
  const seed = seedById.get(c.id)
  rows.push({
    id: c.id, label: c.label, kind: 'constellation', cons: c.cons,
    control: await run(seed, c.cons, false),
    variant: await run(seed, c.cons, true),
  })
}
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out + '.tmp', JSON.stringify({
  note: '固定公开测试面板、单目标、120秒、1次迭代；仅验证候选可执行与候选生成，不代表真实账号或配装推荐。',
  rows,
}, null, 2) + '\n')
fs.renameSync(out + '.tmp', out)
const errors = rows.filter(r => r.error || r.control?.error || r.variant?.error)
console.log('rows', rows.length, 'errors', errors.length, 'out', out)
if (errors.length) process.exitCode = 1
