/** 计算参数与队伍正文同时解析，避免 UID、换装和显式动作被误拆。 */
const axisTokens = /(^|[\s,，、;；])(?:(轴长|迭代|能量)\s*(?:[=＝:：]\s*)?(\d+(?:\.\d+)?)|(优化手法|优化(?=\s*[=＝:：]?\s*\d))(?:\s*(?:[=＝:：]\s*)?(\d+))?|脚本\s*(?:[=＝:：]\s*)?([\w\u4e00-\u9fa5-]+)|(忽略能量|双口径|单口径|社区|本地排轴|生成手法))(?=$|[\s,，、;；])/g

export function readAxisArgs (text, defaults = {}) {
  const opt = {
    iterations: defaults.iterations > 1 ? defaults.iterations : 1,
    duration: defaults.duration >= 0 ? defaults.duration : null,
    explicitDuration: false,
    startEnergy: defaults.startEnergy >= 0 ? defaults.startEnergy : null,
    ignoreBurstEnergy: !!defaults.ignoreBurstEnergy,
    dualCaliber: !!defaults.dualCaliber,
    engine: defaults.engine || 'auto',
    useKqm: defaults.useKqm === true,
    optimize: null,
    generate: false,
    scriptName: '',
  }
  const body = String(text || '')
    .replace(/^\s*队伍\s*(?:[=＝:：]\s*)?/, '')
    .replace(axisTokens, (_, boundary, numberKey, value, optimizeKey, budget, scriptName, flag) => {
      // 非整数的迭代、能量不能静默截断；保留原词，由上层图片提示参数错误。
      if (numberKey && (!Number.isFinite(Number(value)) || (numberKey !== '轴长' && !Number.isSafeInteger(Number(value))))) return _
      if (numberKey === '轴长') {
        opt.duration = Number(value)
        opt.explicitDuration = true
      } else if (numberKey === '迭代') opt.iterations = Math.max(1, Math.min(2000, Number(value)))
      else if (numberKey === '能量') opt.startEnergy = Number(value)
      else if (optimizeKey) opt.optimize = Math.max(2, Math.min(8, Number(budget) || 4))
      else if (scriptName) opt.scriptName = scriptName
      else if (flag === '忽略能量') opt.ignoreBurstEnergy = true
      else if (flag === '双口径') opt.dualCaliber = true
      else if (flag === '单口径') opt.dualCaliber = false
      else if (flag === '社区') opt.useKqm = true
      else if (flag === '本地排轴') opt.useKqm = false
      else if (flag === '生成手法') opt.generate = true
      return boundary
    }).trim()
  return { body, opt }
}

/** 本地时序只接受轴长，不接受整轴的迭代、能量等参数。 */
export function readTimelineArgs (text) {
  const durationToken = /(^|[\s,，、;；])(?:轴长\s*(?:[=＝:：]\s*)?(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:秒|s))(?=$|[\s,，、;；])/gi
  let duration = 0
  const body = String(text || '').replace(durationToken, (_, boundary, named, legacy) => {
    duration = Number(named ?? legacy)
    return boundary
  }).trim()
  return { body, duration }
}

/** 填写基础天赋等级（普攻 / 战技 / 爆发），命座加成由角色模型处理。 */
export function parseTalentLevels (value) {
  const m = /^(10|[1-9])(\/?)(10|[1-9])\2(10|[1-9])$/.exec(value)
  return m ? { a: Number(m[1]), e: Number(m[3]), q: Number(m[4]) } : null
}
