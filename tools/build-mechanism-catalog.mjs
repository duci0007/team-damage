import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { inflateRawSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { CHAR_MAP, equipmentWarnings } from '../model/config.js'
import { CHARACTER_MECHANISMS } from '../model/character-mechanisms.js'
const root = fileURLToPath(new URL('..', import.meta.url))
const nameData = JSON.parse(fs.readFileSync(path.join(root, 'data/gcsim-names.json')))
const plannerRules = JSON.parse(fs.readFileSync(path.join(root, 'data/mechanism-planner-rules.json'))).rules
const sha = b => crypto.createHash('sha256').update(b).digest('hex')
const archive = fs.readFileSync(path.join(root, 'bin/bundled/gcsim-source.zip'))
const expected = JSON.parse(fs.readFileSync(path.join(root, 'bin/bundled/sha256.json')))['gcsim-source.zip']
if (sha(archive) !== expected) throw new Error('Pinned source digest mismatch')
// 只读中央目录和所需条目，不把ZIP路径写入文件系统；拒绝加密、超大条目和未知压缩。
let end = archive.length - 22
while (end >= Math.max(0, archive.length - 65557) && archive.readUInt32LE(end) !== 0x06054b50) end--
if (end < 0) throw new Error('ZIP directory missing')
const sources = new Map()
let offset = archive.readUInt32LE(end + 16)
const entries = archive.readUInt16LE(end + 10)
for (let i = 0; i < entries; i++) {
  if (archive.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid ZIP entry')
  const flags = archive.readUInt16LE(offset + 8), method = archive.readUInt16LE(offset + 10)
  const size = archive.readUInt32LE(offset + 20), expanded = archive.readUInt32LE(offset + 24)
  const nl = archive.readUInt16LE(offset + 28), el = archive.readUInt16LE(offset + 30), cl = archive.readUInt16LE(offset + 32)
  const local = archive.readUInt32LE(offset + 42)
  const name = archive.subarray(offset + 46, offset + 46 + nl).toString('utf8').replace(/^gcsim\//, '')
  offset += 46 + nl + el + cl
  if (!/^internal\/(characters|weapons|artifacts)\/.*\.(go|yml)$/.test(name) || /(_test|\.dm)\.go$/.test(name)) continue
  if ((flags & 1) || expanded > 5e6 || ![0, 8].includes(method)) throw new Error('Unsupported source ZIP entry: ' + name)
  if (archive.readUInt32LE(local) !== 0x04034b50) throw new Error('Invalid ZIP local entry')
  const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28)
  const raw = archive.subarray(start, start + size)
  const content = method === 8 ? inflateRawSync(raw, { maxOutputLength: 5e6 }) : raw
  if (content.length !== expanded || sources.has(name)) throw new Error('Invalid/duplicate source entry: ' + name)
  sources.set(name, content.toString('utf8'))
}
const configs = [...sources.entries()].filter(([p]) => p.endsWith('/config.yml')).map(([file, text]) => {
  const id = /^name:\s*(\S+)/m.exec(text)?.[1]
  const aliases = [...text.matchAll(/^  - ([a-z][a-z0-9]*)\s*$/gm)].map(x => x[1])
  return { file, directory: path.posix.dirname(file), id, aliases }
})
const unique = a => [...new Set(a)].sort()
function facts (config) {
  if (!config) return null
  const files = [...sources.keys()].filter(p => p.startsWith(config.directory + '/') && p.endsWith('.go')).sort()
  // 武器公共实现必须并入索引，不能把西风/祭礼的包装文件当作无被动。
  for (const file of files.slice()) {
    for (const [, symbol] of sources.get(file).matchAll(/common\.([A-Za-z]+)/g)) {
      const declaration = new RegExp('(?:func|type|const|var)\\s+' + symbol + '\\b|(?:^|\\n)\\s*' + symbol + '\\s*=')
      for (const [shared, source] of sources) {
        if (shared.startsWith('internal/weapons/common/') && shared.endsWith('.go') && declaration.test(source) && !files.includes(shared)) files.push(shared)
      }
    }
  }
  const blocks = files.map(p => sources.get(p))
  const text = blocks.join('\n')
  return { directory: config.directory, files: files.map(p => ({ path: p, sha256: sha(sources.get(p)) })),
    events: unique([...text.matchAll(/event\.(On[A-Za-z]+|ReactionEventStartDelim|ReactionEventEndDelim)/g)].map(x => x[1])),
    actions: unique([...text.matchAll(/action\.([A-Za-z]+Action)/g)].map(x => x[1])),
    params: unique([...text.matchAll(/(?:Params|param)\["([^"\n]+)"\]/g)].map(x => x[1])),
    states: unique([...text.matchAll(/(?:NewBase(?:WithHitlag)?|StatusIsActive|AddStatus)\("([^"\n]+)"/g)].map(x => x[1])
      .concat([...text.matchAll(/\b[A-Za-z0-9_]*[Kk]ey\s*=\s*"([^"\n]+)"/g)].map(x => x[1]))),
    logMessages: unique([...text.matchAll(/NewEvent\("([^"\n]+)"/g)].map(x => x[1])
      .concat([...text.matchAll(/NewEventBuildMsg\([^,\n]+,\s*[^,\n]+,\s*"([^"\n]+)"/g)].map(x => x[1]))),
    gates: files.flatMap(file => sources.get(file).split('\n').flatMap((line, i) => {
      const code = line.trim()
      return /^if\s/.test(code) && /Active\(|ActorIndex|AttackTag|Status|stacks|hp|count|Refine|Constellation|Nightsoul|Energy|Crit/i.test(code)
        ? [{ file: files.indexOf(file), line: i + 1, code }] : []
    })),
    stateChanges: files.flatMap(file => sources.get(file).split('\n').flatMap((line, i) => {
      const code = line.trim()
      return /(?:NewBase(?:WithHitlag)?|AddStatus|SetCD|AddEnergy|stacks\+\+|stacks--|stacks =)/.test(code)
        ? [{ file: files.indexOf(file), line: i + 1, code }] : []
    })),
    features: { partyMods: /Player\.Chars\(\)/.test(text), critCondition: /if !crit|if crit/.test(text),
      snapshots: /Snapshot\(/.test(text), energyEvents: /AddEnergy|QueueParticle|AddEnergyModifier/.test(text),
      hpEvents: /OnPlayerHP|OnHeal|MaxHP\(|CurrentHPRatio|CurrentHP\(/.test(text),
      reactionEvents: /event\.(OnSwirl|OnCrystallize|OnMelt|OnVaporize|OnBloom|OnLunar|ReactionEvent)/.test(text),
      onFieldCheckPresent: /Player\.Active\(\)\s*!?=/.test(text),
      noEffectWrapper: /common\.NewNoEffect\(/.test(text) },
  }
}
const find = (kind, id) => configs.find(p => p.directory.startsWith('internal/' + kind + '/') && (p.id === id || p.aliases.includes(id) || p.directory.split('/').at(-1) === id)) ||
  [...sources.keys()].filter(p => p.startsWith('internal/' + kind + '/') && p.endsWith('.go'))
    .map(p => path.posix.dirname(p)).filter(p => p.split('/').at(-1) === id).map(directory => ({ directory, id, aliases: [] }))[0]
const aliasMap = mapping => Object.entries(mapping).reduce((out, [name, id]) => { (out[id] ||= []).push(name); return out }, {})
const characterAliases = aliasMap(CHAR_MAP), weapons = {}, sets = {}, characters = {}
for (const profile of Object.values(CHARACTER_MECHANISMS)) {
  const f = facts(find('characters', profile.id))
  characters[profile.id] = { names: characterAliases[profile.id], engineSupport: f ? 'modeled' : 'source-unresolved',
    planner: 'character-action-block', element: profile.element, weaponType: profile.weapon,
    rotation: { role: profile.role, open: profile.open, loop: profile.loop, burst: profile.burst, hold: profile.hold,
      preOpen: profile.preOpen || null, snapshot: profile.snapshot, healer: profile.healer, modes: profile.modes, description: profile.description }, sourceFacts: f }
}
for (const [id, names] of Object.entries(aliasMap(nameData.weapons))) {
  const config = find('weapons', id), f = facts(config)
  const type = config?.directory.split('/')[2]
  weapons[id] = { names, weaponType: type === 'spear' ? 'polearm' : type,
    engineSupport: id === 'talkingstick' ? 'incomplete-rejected' : f ? 'modeled' : 'source-unresolved',
    planner: 'engine-event-only', notes: equipmentWarnings({ name: '持有者', av: { weapon: { name: names[0] } } }), sourceFacts: f }
}
for (const [id, names] of Object.entries(aliasMap(nameData.sets))) {
  const f = facts(find('artifacts', id))
  sets[id] = { names, engineSupport: id === 'yaotianfengcuihuayin' ? '2pc-only-4pc-rejected' : f ? 'modeled' : 'source-unresolved',
    planner: 'engine-event-only', activation: [2, 4],
    notes: equipmentWarnings({ name: '持有者', sets: { [names[0]]: 4 }, av: {} }), sourceFacts: f }
}
for (const [kind, records] of [['weapon', weapons], ['set', sets]]) for (const [id, record] of Object.entries(records)) {
  record.plannerRuleIds = plannerRules.filter(r => r.kind === kind && r.ids.includes(id)).map(r => r.id)
  if (record.plannerRuleIds.length) record.planner = 'candidate-action-rules'
}
const record = { schema: 1, sourceBundleSha256: expected,
  description: '索引覆盖插件已知实体。sourceFacts是固定源码的静态证据，不等于所有机制已人工审查；数值与状态结算仅由引擎负责。planner=engine-event-only表示尚无额外排轴动作规则，不应伪称精细优化。',
  counts: { characters: Object.keys(characters).length, weapons: Object.keys(weapons).length, sets: Object.keys(sets).length },
  characters, weapons, sets,
  unsupported: { weapons: nameData.weaponMissing, sets: nameData.setMissing },
}
const unresolved = ['characters', 'weapons', 'sets'].flatMap(k => Object.entries(record[k]).filter(([, v]) => !v.sourceFacts).map(([id]) => k + '/' + id))
record.counts.sourceUnresolved = unresolved.length
record.unresolved = unresolved
const target = path.join(root, 'data/mechanism-catalog.json')
const content = JSON.stringify(record, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n') !== content) throw new Error('Catalog is stale; rebuild from pinned source')
} else { fs.writeFileSync(target + '.tmp', content); fs.renameSync(target + '.tmp', target) }
console.log(JSON.stringify({ ...record.counts, unsupportedWeapons: record.unsupported.weapons.length, unsupportedSets: record.unsupported.sets.length, bytes: Buffer.byteLength(content), unresolved }))
