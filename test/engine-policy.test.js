import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildConfig } from '../model/config.js'
import { targetLine } from '../model/enemy.js'
import { readAxisArgs } from '../model/command-options.js'
import { configureEngine, engineIssue, engineStatus, canRun, toWarnList } from '../model/gcsim-engine.js'
import { runGcsimAxis, createAxisEvaluator } from '../model/axis-gcsim.js'
import { DEFAULT_CONFIG, readConfig, supportGuoba } from '../guoba.support.js'

test('锅巴与指令解析：清除旧计算和下载设置，保留本地后端、个人设置与未知项', t => {
  const file = fileURLToPath(new URL('../config/config.json', import.meta.url))
  const exists = fs.existsSync
  const read = fs.readFileSync
  const cfg = {
    huacaiTransferStacks: 4, dummyEnemyFullHp: false,
    axis: { engine: 'miao', duration: 90, future: 1 },
    gcsim: { backend: 'wasm', timeoutSec: 240, autoDownload: true, downloadUrl: 'old', downloadTimeoutSec: 0, retrySec: 0 },
  }
  t.mock.method(fs, 'existsSync', path => path === file || exists(path))
  t.mock.method(fs, 'readFileSync', (path, ...args) => path === file ? JSON.stringify(cfg) : read(path, ...args))
  const fields = supportGuoba().configInfo.schemas.map(row => row.field).filter(Boolean)
  const expected = Object.entries(DEFAULT_CONFIG).flatMap(([k, v]) => typeof v === 'object'
    ? Object.keys(v).map(field => k + '.' + field) : [k])
  assert.deepEqual(fields.sort(), expected.sort())
  const loaded = readConfig({ strict: true })
  assert.equal(loaded.defaultEnemyLv, 103)
  cfg.defaultEnemyLv = 111
  assert.equal(readConfig({ strict: true }).defaultEnemyLv, 111)
  assert.ok(!('huacaiTransferStacks' in loaded || 'dummyEnemyFullHp' in loaded || 'engine' in loaded.axis))
  assert.deepEqual(loaded.axis, { ...DEFAULT_CONFIG.axis, duration: 90, future: 1 })
  assert.deepEqual(loaded.gcsim, { backend: 'wasm', timeoutSec: 240 })
  const { opt } = readAxisArgs('木偶 奥黛塔 阿罗夏 77 轴长120', cfg.axis)
  assert.equal(opt.duration, 120)
  assert.ok(!('engine' in opt))
})

test('缺后端时先报安装问题，不把四人都误报成 WASM 不支持', async t => {
  const bin = fileURLToPath(new URL('../bin/', import.meta.url))
  const exists = fs.existsSync
  const stat = fs.statSync
  t.mock.method(fs, 'existsSync', path => !String(path).startsWith(bin) && exists(path))
  t.mock.method(fs, 'statSync', (path, ...args) => String(path).startsWith(bin) ? undefined : stat(path, ...args))
  t.after(() => configureEngine({ backend: 'auto' }))
  for (const backend of ['exe', 'wasm', 'auto']) {
    configureEngine({ backend })
    assert.equal(engineStatus().active, 'none')
    assert.equal(engineStatus().prefer, backend)
    assert.equal(await canRun('sandrone'), false)
    const result = await runGcsimAxis({ calcable: ['桑多涅', '奥黛塔', '阿罗夏', '七七'].map(name => ({ name })) })
    assert.equal(result.ok, false)
    assert.equal(result.reason, engineIssue())
    assert.match(result.reason, backend === 'wasm' ? /main\.wasm/ : /bin\/gcsim/)
  }
})

test('排轴失败保留真实错误；布尔警告不显示成次数', async () => {
  const evaluate = createAxisEvaluator({ charLines: [] }, async () => { throw new Error('模拟器错误：错误动作') })
  assert.equal(await evaluate('x', 120, 20), null)
  assert.equal(evaluate.failure(), '模拟器错误：错误动作')
  assert.deepEqual(toWarnList({ swap_cd: true, ignored: false, skill: 3 }), ['swap_cd', 'skill（×3）'])
})

test('生成的模拟目标默认 103 级，显式等级覆盖默认值，真实血量预设保留对应等级', async () => {
  assert.equal(DEFAULT_CONFIG.defaultEnemyLv, 103)
  assert.match(targetLine(), /^target lvl=103 /)
  assert.match(targetLine('遗迹守卫', { realHp: true }), /^target lvl=100 .*hp=257356;/)
  for (const [enemyLv, expected] of [[undefined, 103], [111, 111]]) {
    const { config } = buildConfig([], { duration: 120, enemyLv })
    assert.ok(config.includes('target lvl=' + expected + ' resist=0.1;'))
    let script
    const evaluate = createAxisEvaluator({ charLines: [], enemyLv }, async input => {
      script = input
      return { stats: { iterations: 20, duration: { mean: 120 }, total_damage: { mean: 1200 }, dps: { mean: 10 } } }
    })
    assert.equal((await evaluate('x', 120, 20)).dps, 10)
    assert.ok(script.includes('target lvl=' + expected + ' resist=0.1 '))
  }
})
