// 只用增益条件筛选可尝试的动作，不把预期反应当成已发生的伤害加成。
export function buffPlans (orders, members, main) {
  const byName = new Map(members.map(m => [m.name, m]))
  const four = (n, set) => Number(byName.get(n)?.sets?.[set]) >= 4
  const elem = n => byName.get(n)?.elem || ({ 玛薇卡: 'pyro', 班尼特: 'pyro', 希诺宁: 'geo', 茜特菈莉: 'cryo' })[n]
  const target = elem(main)
  const melt = target === 'pyro' && byName.has('茜特菈莉')
  const sample = byName.has('希诺宁') && main !== '希诺宁' && members.filter(m => ['pyro','hydro','cryo','electro'].includes(elem(m.name))).length >= 2
  const petra = members.find(m => elem(m.name) === 'geo' && four(m.name, '悠古的磐岩') && m.name !== main)?.name
  const aura = members.filter(m => m.name !== main && elem(m.name) === target).map(m => m.name)
  const plans = []
  for (const order of orders) {
    const before = (a,b) => order.indexOf(a) < order.indexOf(b)
    if (melt && order.indexOf('茜特菈莉') !== order.indexOf(main)-1) continue
    for (const pre of melt && main === '玛薇卡' && !aura.length ? ['E','Q'] : ['Q']) {
      const primed = n => pre === 'E' || aura.some(a => before(a,n))
      const pickup = petra && primed(petra) && ['pyro','hydro','cryo','electro'].includes(target) ? { name: petra, element: target } : null
      const scroll = melt && four('茜特菈莉','烬城勇者绘卷') && primed('茜特菈莉')
      const open = {}
      if (sample) open.希诺宁 = 'E,普攻,普攻'
      if (melt && main === '玛薇卡') open[main] = 'Q'
      const base = { order, open, pickup, pre: pre === 'E' ? main : null, scroll }
      plans.push(base)
      if (melt && byName.has('班尼特')) {
        plans.push({ ...base, open: { ...open, 班尼特: 'Q' } })
        if (scroll || main === '玛薇卡') plans.push({ ...base, open: { ...open, 茜特菈莉: 'E,Q,普攻' } })
        if (main === '玛薇卡') {
          const early = { ...base, pre: main, pickup: petra ? { name: petra, element: target } : null }
          plans.push(early, { ...early, open: { ...open, 茜特菈莉: 'E,Q,普攻' } })
        }
      }
    }
  }
  return plans.length ? plans : orders.map(order => ({ order }))
}
