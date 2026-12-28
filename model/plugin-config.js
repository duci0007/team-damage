/** 锅巴和运行中的插件共用一份用户配置。读操作默认不写盘，只有启动迁移和显式保存会写文件。 */
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { DEFAULT_CONFIG } from './defaults.js'

const file = fileURLToPath(new URL('../config/config.json', import.meta.url))
let onSave
export function onConfigSaved (fn) { onSave = fn }

const retired = new Set([
  'axis.engine', 'dummyEnemyFullHp', 'gcsim.autoDownload', 'gcsim.downloadUrl',
  'gcsim.downloadTimeoutSec', 'gcsim.retrySec',
  'huacaiTransferStacks', 'stellarConductStacks', 'display.showHitLog',
  'display.hitLogWithBuffs', 'display.hitLogSort', 'display.hitLogLimit',
])
const choices = {
  'gcsim.backend': ['auto', 'exe', 'wasm'],
  'ai.tavilyDepth': ['basic', 'advanced'], 'rate.tavilyDepth': ['basic', 'advanced'],
}
// 只约束用户输入；程序内部的特殊值不走这里。锅巴数字框也复用这些上下限。
export const bounds = {
  priority: [-9999, 9999], defaultEnemyLv: [1, 200], maxMembers: [1, 4],
  'axis.iterations': [1, 2000], 'axis.duration': [0, 3600], 'axis.startEnergy': [-1, 999],
  'axis.enemyResPct': [-100, 1000], 'axis.swapDelay': [0, 120],
  'recommend.budget': [1, 256], 'recommend.deepBudget': [1, 512],
  'gcsim.timeoutSec': [1, 600],
  'ai.llmTimeout': [1000, 600000], 'ai.repairs': [0, 5], 'ai.duration': [0, 3600],
  'rate.llmTimeoutSec': [1, 600], 'rate.cooldown': [0, 86400],
}
const isGroup = v => v !== null && typeof v === 'object' && !Array.isArray(v)
function normalize (raw, errors = [], base = DEFAULT_CONFIG, prefix = '') {
  if (!isGroup(raw)) {
    errors.push(prefix.slice(0, -1) || '根节点')
    return structuredClone(base)
  }
  const out = structuredClone(base)
  for (const [k, v] of Object.entries(raw)) {
    const key = prefix + k
    if (retired.has(key) || ['__proto__', 'prototype', 'constructor'].includes(k)) continue
    // 保留新版本添加的未知字段，避免回滚版本时丢失用户的配置。
    if (!Object.hasOwn(base, k)) { out[k] = v; continue }
    if (isGroup(base[k])) { out[k] = normalize(v, errors, base[k], key + '.'); continue }
    const range = bounds[key]
    const list = Array.isArray(base[k])
    if ((list ? !Array.isArray(v) || v.some(s => typeof s !== 'string') : typeof v !== typeof base[k]) ||
        (Object.hasOwn(choices, key) && !choices[key].includes(v)) ||
        (range && (!Number.isFinite(v) || v < range[0] || v > range[1] ||
          (!['axis.duration', 'axis.enemyResPct', 'ai.duration'].includes(key) && !Number.isInteger(v))))) {
      errors.push(key)
    } else out[k] = v
  }
  return out
}

function save (data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
  }
}

// 锅巴保存时先合并用户的修正，再做字段校验，允许修复过期配置；损坏的 JSON 不覆盖。
export function readRawConfig () {
  if (!fs.existsSync(file)) return {}
  const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  if (!isGroup(raw)) throw new Error('配置根节点应为对象')
  return raw
}

export function readConfig ({ strict = false, sync = false } = {}) {
  let raw
  try {
    raw = readRawConfig()
  } catch (err) {
    if (strict) throw err
    // JSON.parse 的异常可能带有密钥原文，日志只记录错误类型。
    globalThis.logger?.warn?.('[队伍伤害] config/config.json 读取失败，原文件未改动，本次使用默认值：' + (err.code || err.name))
    return structuredClone(DEFAULT_CONFIG)
  }
  const errors = []
  const cfg = normalize(raw, errors)
  if (errors.length) {
    const msg = '配置项格式或范围不正确：' + errors.join('、')
    if (strict) throw new Error(msg)
    globalThis.logger?.warn?.('[队伍伤害] ' + msg + '；仅这些项暂用默认值，原文件未改动')
  } else if (sync && JSON.stringify(cfg) !== JSON.stringify(raw)) {
    try { save(cfg) } catch (err) {
      if (strict) throw err
      globalThis.logger?.warn?.('[队伍伤害] 配置无法写回，本次使用合并后的值：' + err.message)
    }
  }
  return cfg
}

export function writeConfig (cfg) {
  const errors = []
  const data = normalize(cfg, errors)
  if (errors.length) throw new Error('配置项格式或范围不正确：' + errors.join('、'))
  save(data)
  onSave?.()
}
