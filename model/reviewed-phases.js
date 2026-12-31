import { toGcsimChar } from './config.js'
import { characterSupport } from './character-mechanisms.js'

/** 攻略中的分段轴：每段仅属于一个成员，可重复访问；移除成员时移除其全部段。 */
export function buildReviewedPhases ({ seed, names, main, order, actionToGcsim, duration, wrap }) {
  if (main !== seed.main || !seed.rotationPhases?.length) return null
  const phases = seed.rotationPhases.filter(p => names.includes(p.owner)).map(p => ({ ...p, lines: [...p.lines] }))
  for (const added of names.filter(n => !seed.names.includes(n))) {
    const block = characterSupport(added, names, actionToGcsim, 0)
    if (!block.lines.length) return null
    const later = order.slice(order.indexOf(added) + 1).filter(n => n !== main)
    let index = phases.findIndex(p => p.stage !== 'opener' && later.includes(p.owner))
    if (index < 0) index = phases.findIndex(p => p.owner === main && p.stage === 'carry')
    if (index < 0) return null
    phases.splice(index, 0, { owner: added, stage: 'inserted-support', lines: block.lines })
  }
  if (!phases.length || phases.some(p => !p.lines?.length)) return null
  // 攻略配置不接受属性注入或跨角色状态引用：避免缺席角色的条件遗留在别人的段内。
  for (const p of phases) {
    const id = toGcsimChar(p.owner)
    if (!id || p.lines.some(line => /(?:add\s+(?:stats|set)|energy\s*=|reset)/i.test(line))) return null
    const text = p.lines.join('\n')
    const actors = [...text.matchAll(/\b([a-z][a-z0-9_]*)\s+(?:skill|burst|attack|charge|aim|high_plunge|low_plunge|dash|jump)\b/g)].map(m => m[1])
    const states = [...text.matchAll(/\.([a-z][a-z0-9_]*)\.(?:skill|burst|status|cons|energy|weapon)/g)].map(m => m[1])
    if ([...actors, ...states].some(actor => actor !== id)) return null
  }
  const lines = ['active ' + toGcsimChar(phases[0].owner) + ';', ...phases.flatMap(p => p.lines)]
  const body = wrap(lines.join('\n'), duration, { danicaOffField: main !== '达妮卡' }).scriptBody
  return body ? { body, phaseOwners: phases.map(p => p.owner),
    text: phases.map(p => p.text || p.owner + '·' + p.stage).join(' → ') } : null
}
