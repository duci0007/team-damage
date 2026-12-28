/** 仅清理卡片手法中的模拟参数，保留动作次数、中文说明和资料序号。绝不用于生成脚本。 */
export function formatRotationDisplay (value) {
  return String(value ?? '').replace(/[ \t]?\[[ \t]*(?:[a-z_][\w-]*[ \t]*=[^[\]\r\n]*|(?:hold|final|recast|collision|charge_cancel)[ \t]*)\]/gi, '').trim()
}

// 均值来自多轮模拟，小于一次的命中不能四舍五入成零；缺失统计也不能假定命中一次。
export function formatMeanCount (mean) {
  if (!Number.isFinite(mean) || mean < 0) return ''
  return mean > 0 && mean < 0.01 ? '<0.01' : String(Number(mean.toFixed(2)))
}

// character_actions 记录动作次数，source_damage_instances 记录造成伤害的命中次数。
export function formatActionCounts (row) {
  const parts = []
  for (const [key, label] of Object.entries({ skill: 'E', burst: 'Q', attack: '普攻', charge: '重击' })) {
    const stat = row?.sources?.[key]
    const mean = formatMeanCount(typeof stat === 'number' ? stat : stat?.mean)
    if (mean) parts.push(label + ' ×' + mean)
  }
  return parts.join(' · ')
}

/** 只标注桑多涅自己的两段重击，避免把前一名队友的重击写成同样的时长。 */
export function displaySandroneWindows (text, first, second) {
  const clean = formatRotationDisplay(text)
  const start = clean.lastIndexOf('桑多涅')
  const actions = clean.slice(start).split('重击')
  if (start < 0 || actions.length !== 3) return clean + '（桑多涅两段重击约' + first + '秒、' + second + '秒）'
  return clean.slice(0, start) + actions[0] + '重击约' + first + '秒' + actions[1] + '重击约' + second + '秒' + actions[2]
}
