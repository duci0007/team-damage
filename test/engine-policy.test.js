import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readAxisArgs } from '../model/command-options.js'
import { configureEngine, engineIssue, engineStatus, canRun, toWarnList } from '../model/gcsim-engine.js'
import { runGcsimAxis, createAxisEvaluator } from '../model/axis-gcsim.js'
import { DEFAULT_CONFIG, readConfig, supportGuoba } from '../guoba.support.js'

test('锅巴与指令解析：不再读旧华彩字段，保留强制模式、后端及默认值', t => {
  const file = fileURLToPath(new URL('../config/config.json', import.meta.url))
  const exists = fs.existsSync
  const read = fs.readFileSync
  const cfg = { huacaiTransferStacks: 4, axis: { engine: 'gcsim' }, gcsim: { backend: 'wasm' } }
  t.mock.method(fs, 'existsSync', path => path === file || exists(path))
  t.mock.method(fs, 'readFileSync', (path, ...args) => path === file ? JSON.stringify(cfg) : read(path, ...args))
  assert.ok(!supportGuoba().configInfo.schemas.some(s => s.field === 'huacaiTransferStacks'))
  const loaded = readConfig()
  assert.ok(!('huacaiTransferStacks' in loaded))
  assert.deepEqual(loaded.gcsim, { ...DEFAULT_CONFIG.gcsim, backend: 'wasm' })
  assert.equal(readAxisArgs('木偶 奥黛塔 阿罗夏 77 轴长120', loaded.axis).opt.engine, 'gcsim')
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
