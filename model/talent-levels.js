import fs from 'node:fs'

const profiles = JSON.parse(fs.readFileSync(new URL('../data/character-talent-levels.json', import.meta.url), 'utf8')).characters

/** 引擎只接收不含命座的1–10级。level是显示等级，不能直接再交给引擎加3。 */
export function engineTalentLevels (av = {}, id) {
  const profile = profiles[id]
  const rawCons = Number(av.cons ?? 0)
  if (!Number.isInteger(rawCons) || rawCons < 0 || rawCons > 6) throw new Error('命座必须是0–6的整数')
  // 埃洛伊没有可解锁命座；比较夹具或旧缓存中的C6不能凭空增加技能等级。
  const cons = profile?.maxConstellation === 0 ? 0 : rawCons
  const talent = av.talent || {}
  const levels = ['a', 'e', 'q'].map(key => {
    const entry = talent[key]
    const original = entry?.original ?? entry?.level_original ?? av.originalTalent?.[key]
    let value
    if (original != null) value = Number(original)
    else if (typeof entry === 'number') value = entry
    else {
      const shown = entry?.level ?? entry?.level_current
      if (shown == null) return 1
      const gate = profile?.constellations?.[key] || 0
      if (!profile) throw new Error('缺少角色天赋加级定义：' + id)
      value = Number(shown) - (gate > 0 && cons >= gate ? 3 : 0)
    }
    if (!Number.isFinite(value)) throw new Error('天赋等级不是有效数字：' + id + ' ' + key)
    return Math.min(10, Math.max(1, Math.round(value)))
  })
  return { cons, levels }
}

/** 本地逐技能展示读有效等级；只有original时也要正确加入自身命座，不能默认成9级。 */
export function effectiveTalentLevel (av = {}, id, key, fallback = 9) {
  const entry = av.talent?.[key]
  if (entry == null && av.originalTalent?.[key] == null) return fallback
  const shown = entry?.level ?? entry?.level_current
  if (shown != null) {
    if (!Number.isFinite(Number(shown))) throw new Error('显示天赋等级不是有效数字：' + id + ' ' + key)
    return Math.min(15, Math.max(1, Math.round(Number(shown))))
  }
  const { cons, levels } = engineTalentLevels(av, id)
  const gate = profiles[id]?.constellations?.[key] || 0
  return levels[['a', 'e', 'q'].indexOf(key)] + (gate > 0 && cons >= gate ? 3 : 0)
}
