import test from 'node:test'
import assert from 'node:assert/strict'
import { GEAR_APPROX, approxGearStats, charSection, injectMiao, panelStats } from '../model/config.js'
import { actionDuration, rotationOf } from '../model/rotations.js'

const NL = '\n'

function anaMember () {
  const av = {
    level: 90, cons: 6,
    talent: { a: { original: 6, level: 6 }, e: { original: 8, level: 11 }, q: { original: 10, level: 13 } },
    weapon: { name: '银昼', level: 90, affix: 1 },
    attr: {
      hpBase: 12735.75, hp: 19063.43,
      atkBase: 1030.71, atk: 2857.23,
      defBase: 778.55, def: 961.91,
      mastery: 20.98, cpct: 48.13, cdmg: 211.0, recharge: 128.5,
    },
  }
  return {
    name: '安娜丝塔夏',
    char: { name: '安娜丝塔夏', weaponType: 'bow', detail: { growAttr: { key: 'cdmg', value: 38.4 } } },
    av,
    sets: { 肇史之遗: 4 },
  }
}

test('银昼/肇史之遗 不再静默换成西风弓并丢掉套装', () => {
  // 不加载整个 miao-plugin（测试里会拉起外部初始化）；这里只注入武器白值查询。
  injectMiao({
    Weapon: {
      get (name) {
        const atk = { 银昼: 674.33, 春潮: 740.58 }[name]
        return atk ? { detail: { attr: { atk: { '90': atk } } } } : null
      },
    },
  })
  const member = anaMember()
  assert.deepEqual(approxGearStats(member.av, member.char, { 肇史之遗: 4 }).slice(0, 1), ['atk=2889.89'])
  const warnings = []
  const lines = charSection(member, { warnings })
  const text = lines.join(NL)
  assert.match(text, /anastasya add weapon="huntersbow" refine=1 lvl=1\/20;/)
  assert.match(text, /anastasya add stats atk=2889\.89 /)
  assert.match(text, /cr=0\.8313/)
  // 安娜突破自带暴伤 38.4%，gcsim 会自动附加；add stats 中必须扣掉，最终才是 251%。
  assert.match(text, /cd=1\.626/)
  assert.match(text, /er=1\.285/)
  assert.ok(!/favoniuswarbow/.test(text))
  assert.ok(!/add set=/.test(text)) // 肇史2件套已在面板里，不能重复写
  assert.ok(warnings.some(w => /银昼/.test(w) && /18秒回10能量以\+100%充能等效近似/.test(w)))
  assert.ok(warnings.some(w => /肇史之遗/.test(w)))
})

test('delta 面板也扣除角色突破属性（暴伤/充能/攻击%）', () => {
  // Ana-like final panel: CR 48.13 / CD 211.0 with CD ascension 38.4, no weapon sub.
  const av = {
    attr: {
      hpBase: 12735.75, hp: 19063.43,
      atkBase: 1030.71, atk: 2857.23,
      defBase: 778.55, def: 961.91,
      mastery: 20.98, cpct: 48.13, cdmg: 211.0, recharge: 128.5,
      staticAttr: {
        atk: { pct: 142.15 }, hp: { pct: 5.83 }, def: { pct: 11.66 },
      },
    },
    weapon: { name: '', level: 90, affix: 1 },
  }
  const stats = panelStats(av, { char: { detail: { growAttr: { key: 'cdmg', value: 38.4 } } } })
  const map = Object.fromEntries(stats.map(x => x.split('=')))
  assert.equal(map.cd, '1.226') // 211 - 50 - 38.4 = 122.6%，不是 172.6%
  assert.equal(map.cr, '0.4313') // 48.13 - 5
  assert.equal(map.er, '0.285')
})

test('未实装武器参数与静态化近似写在 GEAR_APPROX，不会静默', () => {
  assert.equal(GEAR_APPROX.weapons['银昼'].atkPct, 40)
  assert.equal(GEAR_APPROX.weapons['春潮'].atkPct, 32)
  assert.equal(GEAR_APPROX.sets['肇史之遗'][4].cpct, 40)
  assert.match(GEAR_APPROX.weapons['银昼'].note, /回10能量以\+100%充能等效近似/)
  assert.match(GEAR_APPROX.weapons['春潮'].note, /星超导增伤未计入/)
})

test('重复动作与长按 E 的时长按实际次数计入，避免短轴截断', () => {
  const frames = { x: { actions: { attack: { animation: 30 }, skill: { animation: 45 } } } }
  assert.equal(actionDuration(frames, 'x', '普攻×4'), 2)
  assert.equal(actionDuration(frames, 'x', 'E长按[hold=1]'), 0.75)
})

test('达妮卡默认是后台副C E→Q，不再排前台锚击/荡除循环；女皇保留长按起手', () => {
  const danica = rotationOf('达妮卡')
  assert.equal(danica.role, 'sub')
  assert.equal(danica.open, 'E,Q')
  assert.doesNotMatch(danica.open, /普攻|荡除/)
  assert.match(danica.note, /后台副C/)
  assert.match(danica.note, /护持之志/)
  assert.match(rotationOf('安娜丝塔夏').open, /E长按\[hold=1\]/)
})

test('米提亚先手长E（Q 留到队友上完 buff 后），收尾重击→Q→重击；瓦列里 E→臼炮普攻→Q', () => {
  const mitya = rotationOf('米提亚')
  assert.equal(mitya.role, 'dps')
  assert.equal(mitya.pre, true)
  assert.equal(mitya.preOpen, 'E长按[hold=1]')
  assert.equal(mitya.open, '重击,Q,重击')
  assert.match(mitya.note, /递变聚爆/)
  const valeriy = rotationOf('瓦列里')
  assert.equal(valeriy.open, 'E,普攻,Q')
  assert.match(valeriy.note, /臼炮直射/)
})

test('星/月反应队里砂糖自动只 E 不开 Q（星反应直伤不吃元素增伤）；普通队保留 Q', async () => {
  const { isStarReactionTeam } = await import('../model/rotations.js')
  const starTeam = ['米提亚', '奥黛塔', '瓦列里', '砂糖']
  const normalTeam = ['胡桃', '夜兰', '行秋', '砂糖']
  assert.equal(isStarReactionTeam(starTeam), true)
  assert.equal(isStarReactionTeam(normalTeam), false)
  const inStar = rotationOf('砂糖', starTeam)
  assert.equal(inStar.open, 'E')
  assert.equal(inStar.burst, 'none')
  const inNormal = rotationOf('砂糖', normalTeam)
  assert.equal(inNormal.open, 'E,Q')
  assert.equal(inNormal.burst, 'start')
})
