import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCalibratedStats } from '../model/calibrate.js'

test('校准缓存按文件元数据复用，文件变化后重新读取', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-damage-calibration-'))
  const file = path.join(dir, 'panel-calibration.json')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(file, JSON.stringify({ version: 0, entries: {} }))

  const member = { name: '胡桃', av: { artis: {} } }
  const read = fs.readFileSync
  let reads = 0
  t.mock.method(fs, 'readFileSync', (filePath, ...args) => {
    if (String(filePath) === file) reads++
    return read.call(fs, filePath, ...args)
  })

  loadCalibratedStats([member], { uid: '1', cacheFile: file })
  loadCalibratedStats([member], { uid: '1', cacheFile: file })
  assert.equal(reads, 1)

  fs.writeFileSync(file, JSON.stringify({ version: 0, entries: { '1:hutao': { at: 'x' } } }))
  loadCalibratedStats([member], { uid: '1', cacheFile: file })
  assert.equal(reads, 2)
})
