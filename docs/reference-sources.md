# 四源参考规范（必看）

> 任何**角色数值、技能机制、伤害计算、配队**相关的任务，动手前必须核对下列四个源。
> 这不是建议，是硬要求：单一数据源都出过错（见文末「事故记录」）。

---

## 四个必看源

### ① lunaris — 附着量 / ICD / 能量 / 微粒 / 倍率描述

```
接口   https://api.lunaris.moe/data/{版本}/chs/char/{ID}.json
版本   当前 7.1.52（写脚本时从 temp/lun-charlist.json 同目录确认，别写死）
索引   temp/lun-charlist.json          （ID → chsName/element/weaponType）
缓存   temp/lun-chars/{ID}.json        （已下载 139 个，缺失时用 temp/fetch-lunaris-chars.mjs 补）
```

**用途**：招式附着量与 ICD（`attacks[]` 的 `U`/`icd`/`icdGroup`）、元素微粒与产球 CD（`energy[]`）、技能描述与冷却、命座/天赋文本。

**取数要点**
- `skills.{normalattack,elementalskill,elementalburst}.multipliers` 是**倍率表**，值为 `"140.2%"` 形式字符串数组，索引 = 天赋等级-1
- `skills.*.params` 是另一套数值（部分角色用它，数值已转小数），两套口径需交叉验证
- `energy[]`：`source`（Ball/DropBall/Elemball_Proc…）+ `particles` + `chance` + `cd`
- `passives` 是对象（p1/p2/p3/p4），不是数组

---

### ② gcsim — 状态机 / 帧数据 / 乘区实现（权威口径）

```
源码   temp/gcsim-src/internal/characters/{name}/     （角色状态机、技能条件、冷却）
       temp/gcsim-src/internal/artifacts/{set}/       （套装触发条件）
       temp/gcsim-src/internal/weapons/{type}/{w}/    （武器被动）
仓库   temp/gcsim-repo/                                （sparse clone：pkg/ + internal/template + internal/weapons + cmd）
       temp/gcsim-repo/pkg/gcs/                       （脚本语言：条件语法、词法器）
       temp/gcsim-repo/pkg/reactable/                 （反应实现，含月感电/星超导）
       temp/gcsim-repo/pkg/agg/summary.go             （结果结构，字段位置）
       temp/gcsim-repo/pkg/shortcut/character.dm.go   （角色名 keys，判断是否实装）
 EXE    plugins/team-damage/bin/gcsim.exe                （Windows 优先执行；本机 2026-12-22 校验通过）
 WASM   plugins/team-damage/bin/main.wasm                （exe 缺失/失败时兜底）
```

**用途**：技能的前置条件与状态（如菲林斯 E→E→Q 链条、切人清状态）、动作帧数、套装/武器触发条件、反应乘区公式、脚本条件语法。

**必须知道的坑**
- **`hp=` 会让 gcsim 进 DamageMode，`duration=` 被忽略** → 手法对比一律用不带 `hp=` 的 target
- **词法器不支持科学计数法**（`lexNumber` 只认 `[+-]digits[.digits]`）→ 脚本里绝不能出现 `1e-5`
- **`.stats.atk/hp/def` 是白值增量字段**，`.stats.atk%/hp%/def%` 才是百分比；`cr/cd/er/em` 含基础值
- 结果 `Summary` 位置：`[1]=Duration(帧)`、`[2]=TotalDamage`、`[3]=DPS`、`[12]=Characters[]`
- 判断角色是否实装：看 `internal/characters/` 目录 **且** `character.dm.go` 里有 key（只查一个会误判）

**支持状态不能固定写成历史名单**：当前使用 `model/gcsim-engine.js` 按已检测的 exe 版本判定；exe 不在时才回退到 `data/gcsim-supported.json`。本机当前 exe 标识为 `2e76a50406c4dcdd3042750c06b86c5d069a6bc4`（v2.52.1 + patched），插件实跑校验通过。部署到其他机器应重新查 `engineStatus()` / `canRun()`，不能照抄本机角色支持结论。

---

### ③ miao-plugin — 伤害项定义 / 天赋倍率表 / 面板

```
角色   plugins/miao-plugin/resources/meta-gs/character/{角色}/
         calc.js     伤害项定义（details[]）+ 增益（buffs[]）+ defDmgIdx/mainAttr
         data.json   天赋倍率表、命座、技能文本
         artis.js    推荐圣遗物
面板   Player.create(UID).getProfile(charId)   → av.attr / av.staticAttr / av.talent / av.weapon / av.artis.sets
```

**用途**：`#队伍单击`（单次代表技能口径；旧名 `#队伍伤害`）的伤害引擎来源（插件 `index.js` 的 `loadCalcRule` 走这条线）；无 gcsim 支持的角色（木偶等）**只能走这条路**。

**取数要点**
- `calc.js` 的 `details[]` 每项有 `title` / `dmg(...)` / 可选 `cons`（命座门槛）
- `defDmgIdx` 是默认代表伤害项下标
- **不能用 miao 的 `CharCfg.getCalcRule`**——用户开启 teamCalc 时会切到 `calc_auto.js`，里面写死了固定队友增益，会与本插件注入的真实增益重复计数。一律优先 `calc_user > calc > calc_auto` 中的 `calc.js`
- 面板口径：`av.attr.hp/atk/def` 是最终值，`cpct/cdmg/recharge` 是 0–100 百分数
- **`av.attr.staticAttr.{atk,hp,def}` = `{base, plus, pct}`** 是拆解关键：`pct` 给百分比词条、`plus` 给白值增量（`av.staticAttr` 顶层是 undefined，在 `av.attr.staticAttr` 里）

---

### ④ 自定义伤害计算工具 — 权威倍率表 / 天赋命座数值

```
路径   D:/Yunzai/自定义原神伤害计算工具(7.3)/角色/{元素}/{角色}.xlsx
       D:/Yunzai/自定义原神伤害计算工具(7.3)/原神伤害计算(1).xlsm   （分乘区公式说明）
插件快照 data/calc73/{characters,weapons,formulas}.json（2026-12-22 抽取）
覆盖   133 个角色、258 把武器（以 JSON 元数据为准）
```

**用途**：**倍率数值的第一权威源**。lunaris 的倍率是字符串百分比、miao 的是另一套口径，xlsx 是策划口径的完整 1–15 级表，且天赋/命座数值单列。

**取数方法**（xlsx 是 zip，用 python 读 XML）
```python
import zipfile
from xml.etree import ElementTree as ET
NS='{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
z = zipfile.ZipFile(path)
ss = ET.fromstring(z.read('xl/sharedStrings.xml'))
strings = [''.join(t.text or '' for t in si.iter(NS+'t')) for si in ss.findall('{%s}si' % NS[1:-1])]
# sheet1=属性成长  sheet2=天赋/命座文本  sheet3=倍率表  sheet4=圣遗物
```

**sheet 布局**
- `sheet1`：等级 → 基础生命/攻击/防御、突破加成（含暴击率）
- `sheet2`：天赋与命座**文本**（`名称 | 效果`），命座顺序 = C1…C6
- `sheet3`：**倍率表**，行=技能项（如「重击扫射伤害」「星超导聚能光束伤害」），列 C–Q = LV1–LV15
- `sheet4`：圣遗物主副词条模板（含各部位可出的词条）

**注意**：`sheet3` 里的「天赋1清除N层…」这类行是**逐层单列**的，不是公式；同名的多段伤害（如「轰炸伤害*3」）倍率是**每段**值。

---

## 使用顺序（写任何角色计算前）

1. **② gcsim 查实装**：`internal/characters/{name}` 目录 + `character.dm.go` 的 key。未实装 → 明确标注「gcsim 不支持」，**不要用其他角色替代**、不要当零伤害
2. **④ 计算工具取倍率**：`角色/{元素}/{角色}.xlsx` 的 `sheet3` 拿准确倍率，`sheet2` 拿天赋/命座数值
3. **① lunaris 取附着/能量**：`attacks[]` 的 ICD 与附着量、`energy[]` 的产球，用于反应与充能建模
4. **③ miao 取伤害项与面板**：`calc.js` 的 details 结构决定怎么组伤害项；面板走 `getProfile`
5. **交叉验证**：四源不一致时**记录差异**并在结论里标注，不要静默选一个
6. **有实战数据时**：用实战数值反推验证（见下）

---

## 事故记录（为什么这四源是硬要求）

| 事故 | 根因 | 教训 |
|---|---|---|
| 菲林斯最强一击低 6.6%（326283 vs 实战 349322） | 只用 miao 面板，漏了 A4 天赋的 +160 精通（面板外常驻被动） | 面板只是基础数据；天赋加成要单独核对 ④/① 的天赋文本 |
| 木偶倍率算错（用 lunaris 描述推算） | 没查 ④ 的 xlsx（里面有 `桑多涅.xlsx`） | ④ 是倍率第一权威源，动手前先查它有没有该角色 |
| 风套减抗空转 | 只读角色技能，没读 ② 的 `internal/artifacts/viridescent` | 套装/武器触发条件必须读 gcsim 实现，不能靠描述推断 |
| 轴长全部低报 4 倍 | 解析 `Summary` 时读了 `raw[9]`（恒 0），没读 ② 的 `pkg/agg/summary.go` | 结果字段结构以 ② 源码为准 |
| 木偶队伍配错队友 | 没查队伍使用率（`temp/har-team2/teams-parsed.json`） | 配队先看使用率，再谈机制 |

---

## 相关文件

- 队伍使用率：`temp/har-team2/teams-parsed.json`（100 队，`parsed[].names` + `useRate`）
- 四源覆盖核查：`temp/check-four-sources.mjs` → `temp/four-source-coverage.json`
- 面板校准：`plugins/team-damage/model/calibrate.js`（print-only 探针 + `TALENT_STAT_BONUS` 登记面板外被动）
- 云崽内运行入口：`#队伍伤害`（miao 本地面板 → 插件组装 → gcsim 引擎）
- 乘区公式：`plugins/team-damage/docs/damage-model.md`

---

## 近期外部计算器参考（2026-12-23 核查）

这些项目用于**交叉校验算法/寻找候选设计**，不是角色数值的无条件权威源；代码许可、游戏数据许可、更新频率要分开判断。

| 来源 | 可参考内容 | 集成/复用判断 |
|---|---|---|
| [羽化哲公式页](https://yuhuazhe.cn/zlk/gongshi.html)（页面标注 2026-10-19 更新） | 直伤、蒸发融化、激化、剧变、月曜/星烁的乘区口径；可拿来设计独立引擎回归样例 | 公式可对照，但页面也存在同页扩散倍率文字不一致（表格 0.6、另一处写 0.65）；以本地 7.3 表及 gcsim/实测复核，不照抄矛盾值 |
| [GenshinDamageCalculator](https://github.com/WYH827/GenshinDamageCalculator) | TypeScript 队伍时间轴、实时 buff、事件计算；与本插件技术栈最接近 | ISC 源码许可；仓库预设库为空且第三方游戏数据/素材单独处理。适合借鉴 DSL/事件建模，不是即插即用依赖 |
| [gs_ai_calculator](https://github.com/Aiur-wzy/gs_ai_calculator) | 角色/武器/排轴数据组织、工具化和版本同步流程 | Python 工具，不应把未核验数据库直接导入；游戏数据与第三方素材按其 notice 分别检查 |
| [GIDpsCalculate](https://github.com/zisniwubrits/GIDpsCalculate) | Python 伤害函数及公式测试设计；包含直伤、增幅/激化/剧变、星月体系 | MIT 源码可参考，Python 不能直接由 Node 导入；其公开说明中的部分曲线/类型需与本地 7.3 公式表逐项对齐 |
| [霜月工坊 / genshin_artifact](https://github.com/TwiceDrop/genshin_artifact) | DSL 手法、队伍模拟和圣遗物联合优化的设计思路；API 元数据在 2026-12-22 有推送 | MIT；Rust 核心不能直接 require，适合作为优化器设计参考，移植/绑定前须保留许可并核查第三方数据 |
| [lolomi-calc 入口](https://gitee.com/land-route_lu/lolomi-calc) | Yunzai 插件工程接入方向 | 主页确认有 Gitee 项目；在检查该仓库具体 LICENSE/更新记录前不要复用代码或数据 |
| [gicalculate](https://gicalculate.up.railway.app/)、[gi.nanoka](https://gi.nanoka.cc/)、[lolomi](https://lolomi.cn) | 在线交互和结果展示参考 | 网站可访问不等于允许抓取/复用计算逻辑、角色数据、图片或图标；当前只作为展示/功能参考 |

### 已核对的 7.3 对照点

- 本机 `自定义原神伤害计算工具(7.3)/原神伤害计算(1).xlsm` 的反应倍率行：扩散 `0.6`、超载 `2.75`、燃烧 `0.25`、超绽放/烈绽放 `3`、星扩散风/冰 `0.75/2`、月感电/结晶 `1.8/0.96`。与 `model/dmg-core.js` 的已实现值一致。
- 羽化哲页面同一处扩散倍率存在 `0.6` 与 `0.65` 的冲突；不能据其单独覆盖本地 7.3 工作簿数据。
- `gicalculate.up.railway.app` 当前可见页面只显示“原神伤害模拟器”标题，未找到可验证的源码授权或模型版本，故没有导入代码/数据。

### 可直接回归的公式入口

- `model/dmg-core.js`：`defenseZone`、`resistanceZone`、`critZone`、`reactionZone`、`calcHit`。
- 当前 7.3 数据源：`data/calc73/formulas.json`（原表公式说明）及 `model/calc72.js`（数据访问器）。
- 外部来源公式若与工作簿冲突：先保留差异记录，不能以热门网站/第三方项目的单一值静默覆盖。

### 云崽面板模拟入口（不提交个人档案）

- 实际使用应在云崽消息里运行 `#队伍伤害`；云崽由 miao 读取本机面板，再由插件组装配置调用 gcsim 后端。
- `node --test` 仅跑纯开发回归，不模拟聊天机器人事件；不要将单独脚本误作云崽线上使用入口。
- 不把玩家 profile、UID、武器或圣遗物拷贝进仓库。需要验证特定账号时，通过本机运行的云崽在本地测试，分享时只保留脱敏聚合结果。
