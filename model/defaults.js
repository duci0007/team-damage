/** 打包的脱敏默认值仅维护一份，实际设置由 plugin-config.js 合并到 config/config.json。 */
import fs from 'node:fs'

const template = new URL('../config/config.example.json', import.meta.url)
export const DEFAULT_CONFIG = JSON.parse(fs.readFileSync(template, 'utf8').replace(/^\uFEFF/, ''))
