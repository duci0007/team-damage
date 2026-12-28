/**
 * 奥黛塔 A1 华彩（gcsim odette/asc.go、skill.go、burst.go、cons.go）。
 * 独立公式按命中时间查询，不参与 gcsim 整轴。输入 { owner, act, at } 或 { char, action, at, off? }，at 单位秒。
 * 可传入完整动作表，或在本地时序中按实际施放顺序调用 recordAction。保留转移帧，支持逆序查询。
 */
export function buildHuacai (timeline, member) {
  const odetteRecasts = new Set()
  const level = member?.av?.level ?? member?.level
  if (!member || Number(member.av?.promote ?? member.promote ?? (level <= 20 ? 0 : 1)) < 1) {
    return { recordAction () {}, huacaiAt: () => null, odetteRecasts }
  }
  const cons = Number(member.cons ?? member.av?.cons ?? 0)
  const max = cons >= 1 ? 6 : 4
  const step = cons >= 1 ? 2 : 1
  const lifetime = 1262 // 独舞倒影从召唤起算，60 帧/秒
  const dances = []
  let skillReady = 0
  let burstReady = 0
  let specialReady = 0
  let recastUntil = 0
  let dance
  let onField = false
  let nextTick = 0

  // 推进到指定帧之前；同帧先处理换人再转移。前台跳过本次转移，不改变 59.25 帧节拍。
  function advanceBefore (frame) {
    if (!dance) return
    while (dance.ticks.length * step < max) {
      const tick = dance.start + Math.floor(nextTick * 59.25)
      if (tick >= dance.end || tick >= frame) break
      nextTick++
      if (!onField) dance.ticks.push(tick)
    }
  }

  function recordAction ({ owner, char = owner, act, action = act, at, off }) {
    if (!Number.isFinite(at) || off || action === '倒影') return
    const frame = Math.round(at * 60)
    advanceBefore(frame)
    onField = char === '奥黛塔'
    if (!onField) return
    const active = dance && frame >= dance.start && frame < dance.end
    let start
    if (/^(Q|爆发|burst)$/i.test(action)) {
      if (frame < burstReady) return
      burstReady = frame + 900
      start = frame + 1
      recastUntil = start + 360
      if (active) {
        dance.end = start + lifetime // Q 续时不重置层数，也不改变转移节拍
        return
      }
    } else if (/^(E|战技|skill|EE|破晓终奏)$/i.test(action)) {
      // E、Q 后窗口内的 E 是破晓终奏，而不是重新召唤。
      if (active && frame < recastUntil) {
        if (frame >= specialReady) {
          odetteRecasts.add(frame)
          specialReady = frame + 900
          recastUntil = 0
        }
        return
      }
      if (/^(EE|破晓终奏)$/i.test(action) || frame < skillReady) return
      skillReady = frame + 914
      recastUntil = frame + 394
      start = frame + 23
    } else return
    if (active) dance.end = Math.min(dance.end, start)
    dance = { start, end: start + lifetime, ticks: [] }
    nextTick = 0
    dances.push(dance)
  }

  for (const turn of [...timeline].sort((a, b) => a.at - b.at)) recordAction(turn)

  function huacaiAt (t, who) {
    if (!Number.isFinite(t) || !who) return null
    const frame = Math.round(t * 60)
    advanceBefore(frame + 1)
    const d = dances.find(d => d.start <= frame && frame < d.end)
    if (!d) return null
    const moved = d.ticks.filter(f => f <= frame).length * step
    const self = who === '奥黛塔'
    const stacks = self ? (cons >= 6 ? max : max - moved) : moved
    if (!stacks) return null
    const data = { stellarConduct: stacks * 15, stellarSwirl: stacks * 15 }
    if (cons >= 2) data.atkPct = stacks * 7
    if (cons >= 6) data.elevated = self ? 45 : 25
    return { title: `奥黛塔华彩（${stacks}层）`, stacks, data }
  }
  return { recordAction, huacaiAt, odetteRecasts }
}
