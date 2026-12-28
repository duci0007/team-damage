/** 仅清理卡片手法中的模拟参数，保留动作次数、中文说明和资料序号。绝不用于生成脚本。 */
export function formatRotationDisplay (value) {
  return String(value ?? '').replace(/[ \t]?\[[ \t]*(?:[a-z_][\w-]*[ \t]*=[^[\]\r\n]*|(?:hold|final|recast|collision|charge_cancel)[ \t]*)\]/gi, '').trim()
}
