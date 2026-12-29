import test from 'node:test'
import assert from 'node:assert/strict'
import { wrapEnergyAwareLoop, formatRotationText, chooseBestRotationCandidate, stripGlobalLines, loadLocalRotationCandidates } from '../model/axis-gcsim.js'

test('script keeps actions but strips source panel lines (char/add/options/target)', () => {
  const raw = [
    'options iteration=3; target lvl=90;',
    'flins char lvl=90/90 cons=6 talent=10,10,10;',
    'flins add weapon="dummy" refine=5 lvl=90/90; flins add set="nightoftheskysunveiling" count=4;',
    'flins add stats atk=700 cr=0.9;',
    'flins add options foo=1;',
    'energy every interval=120,180 amount=1;',
    'active flins;',
    'flins skill, skill, burst;',
  ].join('\n')
  const body = stripGlobalLines(raw)
  assert.doesNotMatch(body, /char lvl|add weapon|add set|add stats|add options|target lvl/)
  assert.match(body, /energy every/)
  assert.match(body, /active flins;/)
  assert.match(body, /flins skill, skill, burst;/)
  // energy 行在显式 start_energy 时剥掉
  assert.doesNotMatch(stripGlobalLines(raw, { keepEnergy: false }), /energy/)
})

test('local script library matches on action roster and ignores the bundled panel', () => {
  // config/scripts/菲林斯队.txt 在仓库内，动作覆盖 flins/ineffa/columbina/sucrose
  const all = loadLocalRotationCandidates(['菲林斯', '伊涅芙', '哥伦比娅', '砂糖'])
  const hit = all.find(c => c.source === '本地脚本 菲林斯队')
  assert.ok(hit, '菲林斯队 script should be discovered for the matching team')
  assert.doesNotMatch(hit.body, /char lvl|add stats|add weapon|add set|options /)
  assert.match(hit.body, /while f\(\) < 7200/)
  // 缺一个人就不匹配（严格按动作花名册，不靠文件名）
  assert.ok(!loadLocalRotationCandidates(['菲林斯', '伊涅芙', '哥伦比娅']).some(c => c.source === '本地脚本 菲林斯队'))
  // 其他队伍不应误命中
  assert.ok(!loadLocalRotationCandidates(['胡桃', '夜兰', '钟离', '莫娜']).some(c => c.source === '本地脚本 菲林斯队'))
})

test('candidate selection compares valid local DPS and ignores failed results', () => {
  const auto = { source: '自动排轴', dps: 110 }
  const kqm = { source: 'KQM sample', dps: 125 }
  assert.equal(chooseBestRotationCandidate([auto, { source: 'failed', dps: NaN }, kqm]), kqm)
  assert.equal(chooseBestRotationCandidate([{ source: 'failed', dps: 0 }, { source: 'failed', dps: Infinity }]), null)
})

test('long axis loops until the frame limit and guards burst/skill readiness', () => {
  const source = [
    'active anastasya;',
    'anastasya skill[hold=1], attack:5, burst, attack, attack, skill:3;',
    'active odette;',
    'odette skill, burst, skill;',
  ].join('\n')
  const { scriptBody, hasEnergyGuards } = wrapEnergyAwareLoop(source, 120)
  assert.equal(hasEnergyGuards, true)
  assert.match(scriptBody, /^active anastasya;\nwhile f\(\) < 7200 \{/)
  // 长按 E 要看普通 E 的 CD（不能只看 skill.ready，否则解封窗口会误判导致 Q 变成慈爱形态）。
  assert.match(scriptBody, /if \.anastasya\.skill\.cd == 0 && \.anastasya\.edict == 0 \{\n\s+anastasya skill\[hold=1\];/)
  assert.match(scriptBody, /if \.anastasya\.burst\.ready && \.anastasya\.blessing == 2 \{\n\s+anastasya burst;/)
  // Q 只差 <=3 秒冷却时先等，避免每两轮才放一次永夜将明。
  assert.match(scriptBody, /while \.anastasya\.burst\.cd > 0 && \.anastasya\.blessing == 2 && f\(\) < 7200/)
  // 普攻后的 E 只在解封特殊 E 可用时释放，不能退化成点 E 进慈爱。
  assert.equal((scriptBody.match(/if \(\.anastasya\.edict == 2 \|\| \.anastasya\.c6doom\) && \.anastasya\.skill\.ready \{\n\s+anastasya skill;/g) || []).length, 3)
  assert.match(scriptBody, /if \.odette\.skill\.ready \{\n\s+odette skill;/)
  assert.match(scriptBody, /if \.odette\.burst\.ready \{\n\s+odette burst;/)
  // 不依赖 Q 的后续普攻仍应无条件执行；Q 被跳过后由后续 E/下一轮继续充能重试。
  assert.match(scriptBody, /\n  anastasya attack, attack;\n/)
  assert.match(scriptBody, /\n  wait\(1\);\n\}/)
  // 循环体内不能有 active 语句，否则 gcsim 报 no prefix parse function for active。
  assert.ok(!/^  active /m.test(scriptBody))
})

test('bracketed action parameters with commas are preserved', () => {
  const { scriptBody } = wrapEnergyAwareLoop('active mavuika;\nmavuika charge[hold=6, final=1], burst;', 120)
  assert.match(scriptBody, /mavuika charge\[hold=6, final=1\];/)
  assert.match(scriptBody, /if \.mavuika\.burst\.ready/)
})

test('Danica long axis expands anchor, anchor attacks and Will to Purge blocks', () => {
  const { scriptBody } = wrapEnergyAwareLoop('active danica;\ndanica skill, burst;', 120)
  assert.match(scriptBody, /if \.danica\.anchor == 0 \{\n\s+if \.danica\.skill\.ready \{ danica skill; \}/)
  assert.match(scriptBody, /if \.danica\.anchor \{\n\s+danica attack:4;\n\s+if \.danica\.will >= 100 \{ danica skill; \}/)
  assert.match(scriptBody, /if \.danica\.burst\.ready \{ danica burst; \}/)
  // Q 之后清扫者形态回满心意，再来一次荡除之志。
  assert.match(scriptBody, /if \.danica\.will >= 100 \{ danica skill; \}\n  if \.anastasya|if \.danica\.will >= 100 \{ danica skill; \}\n  wait\(1\);/)
  assert.ok(!/danica skill, burst;/.test(scriptBody))
})

test('Danica as sub-DPS stays off-field: anchor E only, Q can open via C2 guard or after main DPS fills Will', () => {
  const source = [
    'active danica;',
    'danica skill, burst;',
    'anastasya skill[hold=1], attack:5, burst;',
  ].join('\n')
  const { scriptBody } = wrapEnergyAwareLoop(source, 120, { danicaOffField: true })
  // 后台模式只放锚，不站场普攻、不放荡除之志。
  assert.match(scriptBody, /if \.danica\.anchor == 0 \{\n\s+if \.danica\.skill\.ready \{ danica skill; \}/)
  assert.doesNotMatch(scriptBody, /danica attack/)
  assert.doesNotMatch(scriptBody, /if \.danica\.will >= 100 \{ danica skill; \}/)
  // 首位先手：C2 开局护持之志（form==1）或已攒满心意时先 Q，让女皇第一轮就吃加攻。
  assert.match(scriptBody, /if \.danica\.anchor && \.danica\.burst\.ready && \.danica\.form == 1 \{\n\s+danica burst;/)
  assert.match(scriptBody, /if \.danica\.anchor && \.danica\.burst\.ready && \.danica\.will >= 100 \{\n\s+danica burst;/)
  // 循环末尾保留兜底：若首位刚补锚/心意未满，等安娜命中攒满后再切她入场护持+Q。
  const lastAna = scriptBody.lastIndexOf('anastasya')
  const danicaQ = scriptBody.lastIndexOf('if .danica.anchor && .danica.burst.ready && .danica.will >= 100')
  assert.ok(lastAna > 0 && danicaQ > lastAna, 'Danica Q should be after the main DPS block')
  assert.match(scriptBody, /if \.danica\.anchor && \.danica\.burst\.ready && \.danica\.will >= 100 \{\n\s+danica burst;\n\s+\}\n\s+wait\(1\);/)
})

test('Danica sub-DPS rotation text marks opening anchor and guarded burst', () => {
  const auto = {
    timeline: [
      { char: '达妮卡', action: 'E' },
      { char: '达妮卡', action: 'Q' },
      { char: '安娜丝塔夏', action: 'E长按[hold=1]' },
      { char: '安娜丝塔夏', action: '普攻×5' },
      { char: '安娜丝塔夏', action: 'Q' },
    ],
  }
  assert.equal(
    formatRotationText(auto, { danicaOffField: true }),
    '达妮卡E（放锚） → 达妮卡Q（护持之志后） → 安娜丝塔夏E长按[hold=1] → 安娜丝塔夏普攻×5 → 安娜丝塔夏Q',
  )
  // C0 没有开局护持之志：先手 E 后不能立即 Q，显示应把 Q 放到其他人之后。
  assert.equal(
    formatRotationText(auto, { danicaOffField: true, danicaC2: false }),
    '达妮卡E（放锚后下场） → 安娜丝塔夏E长按[hold=1] → 安娜丝塔夏普攻×5 → 安娜丝塔夏Q → 达妮卡Q（其他人打完后护持之志切入）',
  )
  // 达妮卡自己主C时仍保留前台 E→Q/锚击循环的显示顺序。
  assert.equal(formatRotationText({ timeline: [{ char: '达妮卡', action: 'E' }, { char: '达妮卡', action: 'Q' }] }), '达妮卡E → 达妮卡Q')
})

test('Mitya long axis uses skill.cd (not skill.ready) and gates special charge by beacons', () => {
  const source = [
    'active mitya;',
    'mitya skill[hold=1], charge, burst, charge;',
  ].join('\n')
  const { scriptBody } = wrapEnergyAwareLoop(source, 120)
  // E 用 cd == 0：.skill.ready 在切换窗口内会误报 true（ActionReady p=nil）
  assert.match(scriptBody, /if \.mitya\.skill\.cd == 0 \{\n\s+mitya skill\[hold=1\];/)
  // 第一次重击等 3 枚信标（过载炉心 + 递变信标≥3 才是递变聚爆），Q 后第二次清掉剩余（≥1）
  assert.match(scriptBody, /if \.mitya\.core == 2 && \.mitya\.beacons >= 3 \{\n\s+mitya charge;/)
  assert.match(scriptBody, /if \.mitya\.core == 2 && \.mitya\.beacons >= 1 \{\n\s+mitya charge;/)
  // Q 仍按能量就绪判断
  assert.match(scriptBody, /if \.mitya\.burst\.ready \{\n\s+mitya burst;/)
})
