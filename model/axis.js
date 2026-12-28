/**
 * 解析显式手法串：`桑多涅:重击x2+E+Q, 奥黛塔:E+Q+EE, 阿罗夏:E+Q, 尼可:E+Q`
 *
 * 分隔：角色之间用 , ; ； ， ｜ 动作之间用 +
 * 次数：动作后可跟 x2 / ×2 / *2
 * 返回 { list: [{ name, actions: [{ action, n }] }], unknown: [...] }
 */
export function parseRotationSpec (raw) {
  const list = []
  const unknown = []
  const parts = String(raw || '').split(/[,，;；|｜]+/).map(s => s.trim()).filter(Boolean)
  for (const part of parts) {
    const m = /^([^:：]+)[:：](.+)$/.exec(part)
    if (!m) { unknown.push(part); continue }
    const name = m[1].trim()
    const actions = []
    // 不跳过空动作或零次动作，否则会悄悄把用户指定的轴改短。
    const tokens = m[2].split('+')
    for (const token of tokens) {
      const am = /^(.+?)(?:[xX×*](\d+))?$/.exec(token.trim())
      const action = am?.[1]?.trim()
      const n = Number(am?.[2] ?? 1)
      if (!action || !Number.isSafeInteger(n) || n < 1 || /[xX×*]\d+$/.test(action)) {
        unknown.push(part)
        break
      }
      actions.push({ action, n })
    }
    if (actions.length !== tokens.length) continue
    list.push({ name, actions })
  }
  return { list, unknown }
}
