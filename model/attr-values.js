/** 面板字段可为数值或 { total/value }；在进行属性加法前统一取数值。 */
export function attrValue (value) {
  if (value && typeof value === 'object') value = value.total ?? value.value ?? 0
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

/** 创建数值快照，不修改调用者面板及其嵌套字段。 */
export function numericAttrs (attr = {}) {
  return Object.fromEntries(Object.entries(attr).map(([key, value]) => [key, attrValue(value)]))
}
