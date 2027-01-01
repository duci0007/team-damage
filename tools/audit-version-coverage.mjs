#!/usr/bin/env node
/**
 * 本地版本覆盖审计：不联网、不跑模拟，只盘点各份角色/武器/机制/手法数据是否对齐。
 *
 * 用法：
 *   node tools/audit-version-coverage.mjs
 *   node tools/audit-version-coverage.mjs --strict
 *   node tools/audit-version-coverage.mjs --json --out=temp/version-coverage.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAR_MAP, toGcsimChar } from '../model/config.js'
import { CHARACTER_MECHANISMS } from '../model/character-mechanisms.js'
import { CHAR_TEMPLATES } from '../model/rotation-templates.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EMPTY_ALLOWLIST = {
  calc73OnlyCharacters: [],
  calc73OnlyWeapons: [],
  wasmUnsupportedCharacters: [],
  knowledgeDocOnly: [],
}

function readJson (root, rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'))
}

function readAllowlist (root, override) {
  if (override) return { ...EMPTY_ALLOWLIST, ...override }
  try {
    return { ...EMPTY_ALLOWLIST, ...readJson(root, 'data/version-coverage-allowlist.json') }
  } catch {
    return { ...EMPTY_ALLOWLIST }
  }
}

const uniqueSorted = values => [...new Set(values)].sort()
const difference = (wanted, present) => uniqueSorted(wanted.filter(value => !present.has(value)))
const percent = (part, total) => total > 0 ? Number((part / total * 100).toFixed(1)) : 100
const arrayCount = value => Array.isArray(value) ? value.length : 0

function partitionAllowlist (values, known) {
  const knownSet = new Set(known)
  return {
    known: values.filter(value => knownSet.has(value)),
    unexpected: values.filter(value => !knownSet.has(value)),
    stale: known.filter(value => !values.includes(value)),
  }
}

export function buildVersionCoverage ({ root = ROOT, allowlist: allowlistOverride = null } = {}) {
  const allowlist = readAllowlist(root, allowlistOverride)
  const mapEntries = Object.entries(CHAR_MAP)
  const canonicalById = new Map()
  for (const [name, id] of mapEntries) if (!canonicalById.has(id)) canonicalById.set(id, name)
  const canonicalNames = [...canonicalById.values()]
  const canonicalIds = [...canonicalById.keys()]
  const canonicalNameSet = new Set(canonicalNames)
  const canonicalIdSet = new Set(canonicalIds)
  const aliases = mapEntries
    .filter(([name, id]) => canonicalById.get(id) !== name)
    .map(([name, id]) => ({ name, id, canonical: canonicalById.get(id) }))
  const canonicalOf = name => {
    const id = toGcsimChar(name)
    return id ? canonicalById.get(id) || null : null
  }

  // ── calc73 基础数据 ──
  const calcCharactersJson = readJson(root, 'data/calc73/characters.json')
  const calcCharacters = calcCharactersJson.characters || {}
  const travelerByElem = new Map()
  for (const name of canonicalNames) {
    const match = /^旅行者·(.+)（空）$/.exec(name)
    if (match) travelerByElem.set(match[1], name)
  }
  const calcToCanonical = new Map()
  for (const [name, entry] of Object.entries(calcCharacters)) {
    const canonical = canonicalOf(name)
    if (canonical) {
      calcToCanonical.set(name, canonical)
      continue
    }
    if (/^[火水雷冰风岩草]主$/.test(name) && travelerByElem.has(entry?.elem)) {
      calcToCanonical.set(name, travelerByElem.get(entry.elem))
    }
  }
  const calcMatchedNames = new Set([...calcToCanonical.values()])
  const calcOnlyCharacters = difference(Object.keys(calcCharacters), new Set(calcToCanonical.keys()))
  const calcMissingForMapped = canonicalNames.filter(name => !calcMatchedNames.has(name))

  // ── 代码侧机制、模板、预设 ──
  const mechanismRecordNames = Object.keys(CHARACTER_MECHANISMS)
  const mechanismMissing = canonicalNames.filter(name => !CHARACTER_MECHANISMS[name])
  const mechanismExtra = difference(mechanismRecordNames, canonicalNameSet)
  const mechanismUnreviewed = canonicalNames.filter(name => CHARACTER_MECHANISMS[name]?.source === 'unreviewed')
  const mechanismMetadata = readJson(root, 'data/character-mechanisms.json')
  const metadataNames = Object.keys(mechanismMetadata)
  const metadataMissing = canonicalNames.filter(name => !(name in mechanismMetadata))
  const metadataExtra = difference(metadataNames, canonicalNameSet)

  const templateNames = Object.keys(CHAR_TEMPLATES)
  const templateUnknown = difference(templateNames, canonicalNameSet)
  const templateUncovered = canonicalNames.filter(name => !(name in CHAR_TEMPLATES))

  const presets = readJson(root, 'data/team-rotation-presets.json')
  const presetNames = []
  for (const preset of Array.isArray(presets) ? presets : []) {
    for (const field of ['names', 'order']) {
      if (Array.isArray(preset?.[field])) presetNames.push(...preset[field])
    }
    if (preset?.main) presetNames.push(preset.main)
  }
  const presetUnknown = difference(presetNames.filter(name => !canonicalOf(name)), new Set())
  const presetReferenced = new Set(presetNames.map(canonicalOf).filter(Boolean))
  const presetUncovered = canonicalNames.filter(name => !presetReferenced.has(name))

  // ── 机制目录、天赋、WASM 支持表 ──
  const catalog = readJson(root, 'data/mechanism-catalog.json')
  const catalogCharacterIds = new Set(Object.keys(catalog.characters || {}))
  const catalogWeaponIds = new Set(Object.keys(catalog.weapons || {}))
  const catalogSetIds = new Set(Object.keys(catalog.sets || {}))
  const catalogCharacterMissing = canonicalIds.filter(id => !catalogCharacterIds.has(id))
  const catalogCharacterExtra = difference([...catalogCharacterIds], canonicalIdSet)
  const talentJson = readJson(root, 'data/character-talent-levels.json')
  const talentIds = new Set(Object.keys(talentJson.characters || {}))
  const talentMissing = canonicalIds.filter(id => !talentIds.has(id))
  const talentExtra = difference([...talentIds], canonicalIdSet)
  const supportedList = readJson(root, 'data/gcsim-supported.json')
  const supportedIds = new Set(Array.isArray(supportedList) ? supportedList : [])
  const supportedMissing = canonicalIds.filter(id => !supportedIds.has(id))
  const supportedExtra = difference([...supportedIds], canonicalIdSet)
  const supportedPartition = partitionAllowlist(supportedMissing, allowlist.wasmUnsupportedCharacters || [])

  // ── 武器与圣遗物映射 ──
  const namesJson = readJson(root, 'data/gcsim-names.json')
  const gcsimWeaponNames = Object.keys(namesJson.weapons || {})
  const gcsimWeaponIdSet = new Set(Object.values(namesJson.weapons || {}))
  const gcsimSetIdSet = new Set(Object.values(namesJson.sets || {}))
  const calcWeaponsJson = readJson(root, 'data/calc73/weapons.json')
  const calcWeaponNames = Object.values(calcWeaponsJson.types || {}).flatMap(type => Object.keys(type?.weapons || {}))
  const calcWeaponNameSet = new Set(calcWeaponNames)
  const gcsimWeaponNameSet = new Set(gcsimWeaponNames)
  const calcOnlyWeapons = difference(calcWeaponNames, gcsimWeaponNameSet)
  const gcsimOnlyWeapons = difference(gcsimWeaponNames, calcWeaponNameSet)
  const catalogWeaponMissing = difference([...gcsimWeaponIdSet], catalogWeaponIds)
  const catalogWeaponExtra = difference([...catalogWeaponIds], gcsimWeaponIdSet)
  const catalogSetMissing = difference([...gcsimSetIdSet], catalogSetIds)
  const catalogSetExtra = difference([...catalogSetIds], gcsimSetIdSet)

  // ── 知识库文档 ──
  const docsDir = path.join(root, 'resources/knowledge/characters')
  const docNames = fs.existsSync(docsDir)
    ? fs.readdirSync(docsDir).filter(file => file.endsWith('.md')).map(file => file.slice(0, -3))
    : []
  const docCanonical = new Map()
  for (const name of docNames) {
    const canonical = canonicalNameSet.has(name) ? name : canonicalOf(name)
    if (canonical) docCanonical.set(name, canonical)
  }
  const docUnknown = docNames.filter(name => !docCanonical.has(name))
  const docCovered = canonicalNames.filter(name => [...docCanonical.values()].includes(name))
  const docPartition = partitionAllowlist(docUnknown, allowlist.knowledgeDocOnly || [])

  const calcCharPartition = partitionAllowlist(calcOnlyCharacters, allowlist.calc73OnlyCharacters || [])
  const calcWeaponPartition = partitionAllowlist(calcOnlyWeapons, allowlist.calc73OnlyWeapons || [])

  const characters = {
    mapped: canonicalNames.length,
    mapEntries: mapEntries.length,
    aliases,
    mechanisms: {
      records: mechanismRecordNames.length,
      missing: mechanismMissing,
      extra: mechanismExtra,
      unreviewed: mechanismUnreviewed,
    },
    mechanismMetadata: {
      records: metadataNames.length,
      missing: metadataMissing,
      extra: metadataExtra,
    },
    catalog: {
      records: catalogCharacterIds.size,
      missing: catalogCharacterMissing,
      extra: catalogCharacterExtra,
    },
    talentLevels: {
      records: talentIds.size,
      missing: talentMissing,
      extra: talentExtra,
    },
    wasmSupported: {
      records: supportedIds.size,
      missing: supportedMissing,
      knownMissing: supportedPartition.known,
      unexpectedMissing: supportedPartition.unexpected,
      extra: supportedExtra,
    },
    templates: {
      records: templateNames.length,
      coveragePct: percent(templateNames.length, canonicalNames.length),
      unknown: templateUnknown,
      uncovered: templateUncovered,
    },
    presets: {
      records: Array.isArray(presets) ? presets.length : 0,
      referenced: presetReferenced.size,
      covered: canonicalNames.length - presetUncovered.length,
      coveragePct: percent(canonicalNames.length - presetUncovered.length, canonicalNames.length),
      unknown: presetUnknown,
      uncovered: presetUncovered,
    },
    knowledgeDocs: {
      files: docNames.length,
      covered: docCovered.length,
      coveragePct: percent(docCovered.length, canonicalNames.length),
      unknown: docUnknown,
      knownUnknown: docPartition.known,
      unexpectedUnknown: docPartition.unexpected,
    },
    calc73: {
      source: calcCharactersJson.source || null,
      version: calcCharactersJson.version || null,
      total: Object.keys(calcCharacters).length,
      matched: calcMatchedNames.size,
      missingForMapped: calcMissingForMapped,
      only: calcOnlyCharacters,
      knownOnly: calcCharPartition.known,
      unexpectedOnly: calcCharPartition.unexpected,
    },
  }

  const weapons = {
    calc73: {
      source: calcWeaponsJson.source || null,
      version: calcWeaponsJson.version || null,
      total: calcWeaponNames.length,
    },
    gcsimNames: gcsimWeaponNames.length,
    catalog: catalogWeaponIds.size,
    only: calcOnlyWeapons,
    knownOnly: calcWeaponPartition.known,
    unexpectedOnly: calcWeaponPartition.unexpected,
    gcsimOnly: gcsimOnlyWeapons,
    catalogMissing: catalogWeaponMissing,
    catalogExtra: catalogWeaponExtra,
    sets: {
      gcsimNames: gcsimSetIdSet.size,
      catalog: catalogSetIds.size,
      catalogMissing: catalogSetMissing,
      catalogExtra: catalogSetExtra,
    },
  }

  const errors = {
    mechanismsMissing: mechanismMissing,
    mechanismsExtra: mechanismExtra,
    mechanismUnreviewed,
    metadataMissing,
    metadataExtra,
    calc73MissingForMapped: calcMissingForMapped,
    templatesUnknown: templateUnknown,
    presetsUnknown: presetUnknown,
    catalogCharacterMissing,
    catalogCharacterExtra,
    talentMissing,
    talentExtra,
    wasmSupportedExtra: supportedExtra,
    gcsimOnlyWeapons,
    catalogWeaponMissing,
    catalogWeaponExtra,
    catalogSetMissing,
    catalogSetExtra,
  }
  const unexpected = {
    calc73Characters: calcCharPartition.unexpected,
    calc73Weapons: calcWeaponPartition.unexpected,
    wasmUnsupportedCharacters: supportedPartition.unexpected,
  }
  const staleAllowlist = {
    calc73OnlyCharacters: calcCharPartition.stale,
    calc73OnlyWeapons: calcWeaponPartition.stale,
    wasmUnsupportedCharacters: supportedPartition.stale,
    knowledgeDocOnly: docPartition.stale,
  }
  const errorCount = Object.values(errors).reduce((sum, list) => sum + list.length, 0)
  const unexpectedCount = Object.values(unexpected).reduce((sum, list) => sum + list.length, 0)
  const staleAllowlistCount = Object.values(staleAllowlist).reduce((sum, list) => sum + list.length, 0)

  let pluginVersion = null
  try { pluginVersion = readJson(root, 'package.json').version || null } catch {}

  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    pluginVersion,
    summaries: {
      characters: {
        mapped: canonicalNames.length,
        mapEntries: mapEntries.length,
        aliases: aliases.length,
        calc73Total: Object.keys(calcCharacters).length,
        calc73Matched: calcMatchedNames.size,
        mechRecords: mechanismRecordNames.length,
        catalogRecords: catalogCharacterIds.size,
        talentRecords: talentIds.size,
        templateRecords: templateNames.length,
        presetRecords: Array.isArray(presets) ? presets.length : 0,
        docFiles: docNames.length,
      },
      weapons: {
        calc73: calcWeaponNames.length,
        gcsimNames: gcsimWeaponNames.length,
        catalog: catalogWeaponIds.size,
        setsGcsimNames: gcsimSetIdSet.size,
        setsCatalog: catalogSetIds.size,
      },
      errorCount,
      unexpectedCount,
      staleAllowlistCount,
      strictOk: errorCount === 0 && unexpectedCount === 0,
    },
    versions: {
      plugin: pluginVersion,
      calc73Characters: calcCharactersJson.version || null,
      calc73Weapons: calcWeaponsJson.version || null,
      mechanismCatalogSha256: catalog.sourceBundleSha256 || null,
    },
    characters,
    weapons,
    errors,
    unexpected,
    known: {
      calc73OnlyCharacters: calcCharPartition.known,
      calc73OnlyWeapons: calcWeaponPartition.known,
      wasmUnsupportedCharacters: supportedPartition.known,
      knowledgeDocOnly: docPartition.known,
    },
    staleAllowlist,
  }
}

function printSummary (report) {
  const s = report.summaries
  const c = report.characters
  const w = report.weapons
  console.log('版本覆盖审计')
  console.log('- 角色：映射 ' + s.characters.mapEntries + ' 条 → ' + s.characters.mapped + ' 个唯一形态（别名 ' + s.characters.aliases + '）')
  console.log('- 机制：' + s.characters.mechRecords + '/' + s.characters.mapped + '，未审查 ' + c.mechanisms.unreviewed.length +
    '；目录 ' + s.characters.catalogRecords + '/' + s.characters.mapped +
    '；天赋等级 ' + s.characters.talentRecords + '/' + s.characters.mapped)
  console.log('- calc73：' + s.characters.calc73Total + ' 角色，已映射覆盖 ' + s.characters.calc73Matched + '/' + s.characters.mapped +
    '；未映射 ' + c.calc73.only.length + '（已知 ' + c.calc73.knownOnly.length + '，新增 ' + c.calc73.unexpectedOnly.length + '）')
  console.log('- 部分覆盖：角色模板 ' + s.characters.templateRecords + '/' + s.characters.mapped +
    '（' + c.templates.coveragePct + '%），预设 ' + s.characters.presetRecords + ' 套覆盖 ' +
    c.presets.covered + '/' + s.characters.mapped + '，知识库 ' + c.knowledgeDocs.covered + '/' + s.characters.mapped + '（' + c.knowledgeDocs.coveragePct + '%）')
  console.log('- 武器：calc73 ' + s.weapons.calc73 + ' / gcsim 映射 ' + s.weapons.gcsimNames + ' / 目录 ' + s.weapons.catalog +
    '；未映射 ' + w.only.length + '（已知 ' + w.knownOnly.length + '，新增 ' + w.unexpectedOnly.length + '）')
  console.log('- 圣遗物：映射 ' + s.weapons.setsGcsimNames + ' / 目录 ' + s.weapons.setsCatalog)
  console.log('- 严格模式：' + (s.strictOk ? '通过' : '失败') + '（结构错误 ' + s.errorCount + '，意外缺口 ' + s.unexpectedCount +
    '，过期允许项 ' + s.staleAllowlistCount + '）')
  if (!s.strictOk) {
    for (const [key, list] of Object.entries(report.errors)) if (list.length) console.log('  ERR ' + key + ': ' + list.join(', '))
    for (const [key, list] of Object.entries(report.unexpected)) if (list.length) console.log('  NEW ' + key + ': ' + list.join(', '))
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = process.argv.slice(2)
  const outArg = args.find(arg => arg.startsWith('--out='))?.slice(6)
  const report = buildVersionCoverage()
  if (outArg) {
    const out = path.resolve(outArg)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    const temp = out + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(report, null, 2) + '\n')
    fs.renameSync(temp, out)
  }
  if (args.includes('--json')) console.log(JSON.stringify(report, null, 2))
  else if (!args.includes('--quiet')) printSummary(report)
  if (args.includes('--strict') && !report.summaries.strictOk) process.exitCode = 1
}
