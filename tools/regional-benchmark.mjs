import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REGIONAL_CASES } from '../test/fixtures/regional-cases.js'
import { regionalPlans } from '../model/regional-search.js'
import { CHAR_TEMPLATES, buildTemplateCandidates } from '../model/rotation-templates.js'
import { actionToGcsim, wrapEnergyAwareLoop, segsToGcsimScript, loadLocalRotationCandidates } from '../model/axis-gcsim.js'
import { buildAutoRotation, enumerateOrders } from '../model/rotations.js'
import { lunarPlans } from '../model/lunar-search.js'
import { drivers, starPlans, honorOpeners } from '../model/star-search.js'
import { honorCombos, honorPlans } from '../model/anastasya-search.js'
import { toGcsimChar } from '../model/config.js'
import { runEngine } from '../model/gcsim-engine.js'

const args = process.argv.slice(2)
const phase = args.find(a => a.startsWith('--phase='))?.split('=')[1] || 'smoke'
const out = path.resolve(args.find(a => a.startsWith('--out='))?.slice(6) || 'temp/regional-benchmark')
fs.mkdirSync(out, { recursive: true })
const write = (name, data) => { const f = path.join(out, name + '.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(data, null, 2)); fs.renameSync(f + '.tmp', f) }
const baseline = JSON.parse(fs.readFileSync(new URL('../test/fixtures/regional-baseline.json', import.meta.url)))
const metadata = JSON.parse(fs.readFileSync(new URL('../test/fixtures/regional-metadata.json', import.meta.url)))
const elements = {
  pyro: '玛薇卡 班尼特 夏沃蕾 阿蕾奇诺 香菱 杜林',
  hydro: '玛拉妮 芙宁娜 爱诺 哥伦比娅 达达利亚 沃雅妮莎',
  electro: '瓦雷莎 伊安珊 欧洛伦 伊涅芙 菲林斯 达妮卡 米提亚 瓦列里',
  cryo: '茜特菈莉 桑多涅 奥黛塔 安娜丝塔夏 七七 洛恩 丝柯克 爱可菲',
  anemo: '恰斯卡 砂糖 伊法 薇斯纳 珐露珊 布伦妮 法尔伽 雅珂达 枫原万叶',
  dendro: '基尼奇 艾梅莉埃 菈乌玛 奈芙尔',
  geo: '希诺宁 卡齐娜 叶洛亚 莉奈娅 兹白',
}
const elementOf = Object.fromEntries(Object.entries(elements).flatMap(([e, ns]) => ns.split(' ').map(n => [n, e])))
const weapons = { sword: 'favoniussword', claymore: 'favoniusgreatsword', polearm: 'favoniuslance', catalyst: 'favoniuscodex', bow: 'favoniuswarbow' }
const four = new Set('班尼特 夏沃蕾 砂糖 伊安珊 欧洛伦 卡齐娜 伊法 七七 爱诺 雅珂达 叶洛亚 瓦列里 阿罗夏 珐露珊 香菱'.split(' ').filter(n => n !== '七七'))

// 统一的公开测试面板：90级、9级天赋、西风R3、三主词条、20次强化。
// 不读取真实账号，不把这里的数值当成用户面板或武器/配队推荐。
export function header (names, consMode = 'c0') {
  return names.map(name => {
    const id = toGcsimChar(name), elem = metadata[name]?.elem, weapon = weapons[metadata[name]?.weapon]
    if (!id || !elem || !weapon) throw new Error('Missing fixture metadata: ' + name)
    const cons = consMode === 'c6' ? 6 : consMode === 'mixed' && four.has(name) ? 6 : 0
    const def = ['希诺宁', '卡齐娜', '兹白'].includes(name)
    const hp = ['玛拉妮', '芙宁娜', '哥伦比娅'].includes(name)
    const em = ['奈芙尔', '菈乌玛', '砂糖', '伊法', '叶洛亚'].includes(name)
    const scale = def ? 'def%' : hp ? 'hp%' : em ? 'em' : 'atk%'
    const sand = em ? 'em=187' : scale + (def ? '=0.583' : '=0.466')
    const cup = em ? 'em=187' : elem + '%=0.466'
    return [
      id + ' char lvl=90/90 cons=' + cons + ' talent=9,9,9;',
      id + ' add weapon="' + weapon + '" refine=3 lvl=90/90;',
      id + ' add stats hp=4780 atk=311 ' + sand + ' ' + cup + ' cr=0.311;',
      // 固定初始各2条；强化分配：暴击5 + 暴伤10 + 充能5 = 20。
      id + ' add stats hp=507.88 atk=33.08 def=39.36 hp%=0.0992 atk%=0.0992 def%=0.124 cr=0.2317 cd=0.7944 er=0.3857 em=39.64;',
    ].join('\n')
  }).join('\n') + '\ntarget lvl=103 resist=0.1 pos=0,2.4 radius=2;\n'
}

function cases () {
  const byTeam = new Map()
  for (const c of REGIONAL_CASES) {
    const key = c.names.slice().sort().join('/')
    if (!byTeam.has(key)) byTeam.set(key, { ...c, focals: [] })
    byTeam.get(key).focals.push(c.focal)
  }
  return [...byTeam.values()].map((c, i) => ({ ...c, id: String(i + 1).padStart(2, '0') }))
}
async function simulate (c, p, consMode, n, sample = false) {
  const script = 'options iteration=' + n + ' workers=4 duration=120 swap_delay=12;\n' + header(c.names, consMode) + p.body
  const result = await runEngine(script, { prefer: 'exe', iterations: n, sample, timeoutMs: 120000 })
  const s = result.stats
  if (result.error || result.failedIterations || s?.iterations !== n || !Number.isFinite(s?.dps?.mean) || s.dps.mean <= 0 ||
    Math.abs((s?.duration?.mean || 0) - 120) > 1 / 60 || s.character_dps?.length !== 4) {
    return { error: result.error || 'Incomplete 120s result', iterations: s?.iterations }
  }
  const sources = s.source_damage_instances?.map(r => Object.fromEntries(Object.entries(r.sources || {}).map(([k, v]) => [k, v.mean])))
  const trace = sample ? {
    lastAction: result.sampleLogs?.filter(e => e.event === 'action').at(-1)?.frame,
    actors: [...new Set(result.sampleLogs?.filter(e => e.event === 'action').map(e => e.char_index))],
    actions: result.sampleLogs?.filter(e => e.event === 'action').map(e => [e.frame, e.char_index, e.logs.action]),
    hits: result.sampleLogs?.filter(e => e.event === 'calc').map(e => [e.frame, e.char_index, e.logs.abil]),
  } : undefined
  return { dps: s.dps.mean, sd: s.dps.sd, iterations: s.iterations, duration: s.duration.mean, totalDamage: s.total_damage.mean, sources, trace }
}
const only = args.find(a => a.startsWith('--only='))?.slice(7).split(',')
const all = cases().filter(c => !only || only.includes(c.id))
let complete = 0
for (const c of all) {
  const modes = phase === 'smoke' ? ['c0', 'c6'] : ['mixed']
  for (const mode of modes) {
    const key = phase + '-' + c.id + '-' + mode
    if (fs.existsSync(path.join(out, key + '.json'))) continue
    const cons = Object.fromEntries(c.names.map(n => [n, mode === 'c6' ? 6 : mode === 'mixed' && four.has(n) ? 6 : 0]))
    const plans = regionalPlans({ names: c.names, duration: 120, cons, actionToGcsim, wrap: wrapEnergyAwareLoop })
    if (phase === 'smoke') {
      const results = []
      for (let k = 0; k < plans.length; k++) {
        const r = await simulate(c, plans[k], mode, 1)
        results.push({ k, ...r })
      }
      write(key, { ...c, mode, results })
      console.log(key, results.filter(r => !r.error).length + '/' + results.length, results.filter(r => r.error).map(r => [r.k, r.error]).slice(0, 2))
    } else if (phase === 'trace') {
      const compared = JSON.parse(fs.readFileSync(path.join(out, 'compare-' + c.id + '-mixed.json')))
      const verified = JSON.parse(fs.readFileSync(path.join(out, 'verify-' + c.id + '-mixed.json')))
      const priorTemplate = buildTemplateCandidates({ names: c.names, durationSec: 120, actionToGcsim }).find(p => p.main === c.main) || plans[0]
      compared.controls[0].plan = priorTemplate
      const control = compared.controls.filter(r => !r.error).sort((a, b) => b.dps - a.dps)[0]
      const chosen = compared.changed ? plans[compared.regional.k] : control.plan
      const sample = await simulate(c, chosen, mode, 1, true)
      if (sample.error || sample.trace?.actors.length !== 4 || sample.trace.lastAction < 6500) throw new Error('Trace failed: ' + key + ' ' + JSON.stringify(sample))
      const count = i => sample.trace.hits.filter(h => h[1] === i).length
      const stats = r => ({ dps: r.dps, sd: r.sd, iterations: r.iterations, duration: r.duration })
      write(key, { ...c, control: stats(control), regional: stats(compared.regional), changed: compared.changed,
        gainPercent: compared.gainPercent, baselineCandidates: compared.baselineCandidates,
        source: chosen.source, text: chosen.text, body: chosen.body,
        trace: { lastAction: sample.trace.lastAction, actors: sample.trace.actors, hitCounts: c.names.map((_, i) => count(i)) },
      })
      console.log(key, '4/4 actors', sample.trace.lastAction, compared.changed ? 'regional selected' : 'existing rotation retained')
    } else if (phase === 'compare') {
      const tested = JSON.parse(fs.readFileSync(path.join(out, 'verify-' + c.id + '-mixed.json')))
      const frames = JSON.parse(fs.readFileSync(new URL('../data/gcsim-frames.json', import.meta.url)))
      const oldPlans = buildTemplateCandidates({ names: c.names, durationSec: 120, actionToGcsim })
      oldPlans.push(...loadLocalRotationCandidates(c.names).filter(p => p.duration === 120))
      oldPlans.push(...lunarPlans(c.names, 120, cons))
      const members = c.names.map(name => ({ name, elem: metadata[name].elem }))
      for (const main of drivers(members)) oldPlans.push(...starPlans(members, main, 120, wrapEnergyAwareLoop))
      if (c.names.includes('安娜丝塔夏')) for (const combo of honorCombos(cons.安娜丝塔夏, 120)) {
        oldPlans.push(...honorPlans(honorOpeners(c.names, actionToGcsim), combo, 120, wrapEnergyAwareLoop))
      }
      for (const order of enumerateOrders(c.names, { mainDps: c.main }) || [c.names]) {
        const auto = buildAutoRotation(c.names, frames, { order, mainDps: c.main })
        oldPlans.push({ body: wrapEnergyAwareLoop(segsToGcsimScript(auto.segs), 120, { danicaOffField: c.main !== '达妮卡' }).scriptBody,
          source: '既有自动轴', text: '既有默认动作与辅助排列' })
      }
      const unique = [...new Map(oldPlans.map(p => [p.body, p])).values()]
      const scored = []
      for (let k = 0; k < unique.length; k++) {
        const r = await simulate(c, unique[k], mode, 20)
        if (!r.error) scored.push({ k, ...r })
      }
      const priorTemplate = oldPlans.find(p => p.main === c.main) || plans[0]
      const controls = [{ plan: priorTemplate, ...tested.control }]
      for (const r of scored.sort((a, b) => b.dps - a.dps).slice(0, 2)) controls.push({ plan: unique[r.k], ...await simulate(c, unique[r.k], mode, 1000) })
      const control = controls.filter(r => !r.error).sort((a, b) => b.dps - a.dps)[0]
      const fresh = tested.confirmed.filter(r => !r.error).sort((a, b) => b.dps - a.dps)[0]
      const threshold = Math.max(control.dps * 0.005, 2 * Math.hypot(control.sd, fresh?.sd || 0) / Math.sqrt(1000))
      const changed = fresh && fresh.dps - control.dps > threshold
      write(key, { ...c, baselineCandidates: unique.length, validBaselines: scored.length, controls, control,
        regional: fresh, changed, gainPercent: changed ? (fresh.dps / control.dps - 1) * 100 : 0,
        note: '比较既有模板、本地120秒脚本、自动轴、月反应/星反应/荣耀候选；不是只与单个EQ模板对比。',
      })
      console.log(key, unique.length, 'baselines', Math.round(control.dps), '->', changed ? Math.round(fresh.dps) : 'retained', changed ? ((fresh.dps / control.dps - 1) * 100).toFixed(2) + '%' : '')
    } else {
      const old = baseline[c.main]
      const currentTpl = CHAR_TEMPLATES[c.main]
      const backup = currentTpl && { ...currentTpl }
      if (old) CHAR_TEMPLATES[c.main] = old
      let oldPlan = buildTemplateCandidates({ names: c.names, durationSec: 120, actionToGcsim }).find(p => p.main === c.main)
      if (backup) CHAR_TEMPLATES[c.main] = backup
      if (!oldPlan) oldPlan = plans[0]
      const screened = []
      for (let k = 0; k < plans.length; k++) {
        const r = await simulate(c, plans[k], mode, 20)
        if (!r.error) screened.push({ k, ...r })
      }
      const selected = screened.sort((a, b) => b.dps - a.dps).slice(0, 2)
      const control = await simulate(c, oldPlan, mode, 1000)
      const confirmed = []
      for (const row of selected) confirmed.push({ k: row.k, ...await simulate(c, plans[row.k], mode, 1000) })
      const best = confirmed.filter(r => !r.error).sort((a, b) => b.dps - a.dps)[0]
      const threshold = best && Math.max(control.dps * 0.005, 2 * Math.hypot(best.sd, control.sd) / Math.sqrt(1000))
      const changed = !control.error && best && best.dps - control.dps > threshold
      const chosen = changed ? plans[best.k] : oldPlan
      const trace = await simulate(c, chosen, mode, 1, true)
      const row = { ...c, mode, screened: screened.length, control, confirmed, changed, gainPercent: changed ? (best.dps / control.dps - 1) * 100 : 0, chosen, trace }
      write(key, row)
      console.log(key, control.error || Math.round(control.dps), '->', changed ? Math.round(best.dps) : 'retained', 'gain', row.gainPercent.toFixed(2) + '%')
    }
  }
  console.log('Completed teams', ++complete + '/' + all.length)
}
console.log('DONE', phase, all.length, 'teams', REGIONAL_CASES.length, 'focal characters')
