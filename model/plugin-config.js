/** 锅巴和运行中的插件共用配置。热加载的 index.js 可能带时间戳，不能靠重新 import 入口刷新。 */
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { DEFAULT_CONFIG } from './defaults.js'

const file = fileURLToPath(new URL('../config/config.json', import.meta.url))
let onSave
export function onConfigSaved (fn) { onSave = fn }

export function readConfig ({ strict = false } = {}) {
  const defaults = structuredClone(DEFAULT_CONFIG)
  if (!fs.existsSync(file)) return defaults
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    delete raw.huacaiTransferStacks
    const cfg = { ...defaults, ...raw }
    for (const key of ['axis', 'gcsim', 'display', 'ai', 'rate']) {
      cfg[key] = { ...defaults[key], ...raw[key] }
    }
    return cfg
  } catch (err) {
    if (strict) throw err
    globalThis.logger?.warn?.('[队伍伤害] 配置文件读取失败，使用默认值：' + err.message)
    return defaults
  }
}

export function writeConfig (cfg) {
  const data = { ...cfg }
  delete data.huacaiTransferStacks
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
  }
  onSave?.()
}
