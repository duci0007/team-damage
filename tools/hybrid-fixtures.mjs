import fs from 'node:fs'
const metadata = JSON.parse(fs.readFileSync(new URL('../data/character-mechanisms.json', import.meta.url)))
const weapons = { sword: 'favoniussword', claymore: 'favoniusgreatsword', polearm: 'favoniuslance', catalyst: 'favoniuscodex', bow: 'favoniuswarbow' }
/** 公开固定测试面板，不读取UID、配置密钥或真实账号数据。 */
export function hybridMembers (names, cons = 0) {
  return names.map(name => {
    const { element: elem, weapon } = metadata[name]
    const main = [{ key: 'hpPlus', value: 4780 }, { key: 'atkPlus', value: 311 }, { key: 'atk', value: 46.6 }, { key: elem, value: 46.6 }, { key: 'cpct', value: 31.1 }]
    const artis = Object.fromEntries(main.map((m, i) => [i + 1, { main: m, attrs: [
      { key: 'cpct', value: 4 }, { key: 'cdmg', value: 12 }, { key: 'recharge', value: 12 }, { key: 'mastery', value: 20 },
    ] }]))
    return { name, cons, char: { name, elem, detail: { weapon } }, sets: {},
      av: { name, level: 90, cons, attr: {}, weapon: { name: weapons[weapon], type: weapon, level: 90, affix: 3 },
        artis, talent: { a: { original: 9 }, e: { original: 9 }, q: { original: 9 } },
      },
    }
  })
}
