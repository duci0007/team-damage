# 队伍伤害插件 — 项目状态

> 最后更新：2026-10-18
> 相关文档：[四源参考规范](./reference-sources.md) ｜ [伤害乘区模型](./damage-model.md)

---

## 一、项目要做什么

### 背景

现有的原神队伍伤害工具（TD-plugin、xhh-TL 等）**全部依赖第三方小程序后端**（`api.lelaer.com` 提瓦特小助手）。
问题：服务端更新不及时（新角色/新套装缺失）、接口随时可能失效、无法离线使用。

### 目标

做一个**完全本地**的队伍伤害计算插件（`plugins/team-damage/`），不依赖任何小程序接口：

1. **真实面板** — 直接读 miao-plugin 缓存的米游社面板数据（用户 `#更新面板` 后的数据）
2. **真实机制** — 元素附着量、强/弱元素、元素残留、ICD、元素微粒与充能、技能冷却与持续时间、姿态与状态机
3. **多手法对比** — 同一队伍枚举多种输出手法，算 120 秒总伤，给出理论最优轴
4. **保留自定义** — 用户可指定手法，也支持插件自动生成
5. **无面板兜底** — 缺角色面板时生成假设面板，保证能算
6. **出图** — 复用 miao 的渲染器输出图片（对标 TD-plugin 的展示效果）

### 已确定的口径

- **敌人**：100 级遗迹守卫（HP 257,356 / 元素抗性 10% / 物理抗性 70%）
- **比较方式**：`duration=120` 硬截止 + 不带 `hp=` 的 target（非伤害模式，敌人不死但伤害照常统计）
- **精度要求**：与实战数据对齐到 1% 以内（菲林斯队已做到 0.008%）

---

## 二、数据来源

### 四个必看参考源（详见 [reference-sources.md](./reference-sources.md)）

| 源 | 提供什么 | 位置 |
|---|---|---|
| **① lunaris** | 元素附着量、ICD、元素微粒、能量 | `api.lunaris.moe/data/7.1.52/chs/char/{ID}.json` |
| **② gcsim** | 角色状态机、帧数据、套装/武器触发条件、反应乘区（**权威口径**） | `temp/gcsim-src/` + `temp/gcsim-repo/` + `bin/main.wasm` |
| **③ miao-plugin** | 伤害项定义、天赋倍率表、玩家面板 | `plugins/miao-plugin/resources/meta-gs/character/{角色}/` |
| **④ 自定义伤害计算工具** | **倍率第一权威源**（完整 1–15 级表） | `自定义原神伤害计算工具(7.1)/角色/{元素}/{角色}.xlsx`（128 角色） |

### 辅助数据源

| 源 | 提供什么 | 状态 |
|---|---|---|
| **队伍使用率** | 100 队配队与使用率 | `temp/har-team2/teams-parsed.json` ✓ |
| **AnimeGameData**（Dimbreath 官方解包） | 角色白值、武器白值、天赋、套装被动数值、元素系数 | 见下方评估 |
| **miao 伤害引擎** | 乘区计算（`models/dmg/`） | `#队伍单击`（单次代表技能口径）走这条线 |

### AnimeGameData 评估（2026-10-16 核查）

**仓库**：`github.com/DimbreathBot/AnimeGameData`（Dimbreath 官方解包，社区最权威 Genshin 数据源）
**版本**：7.1.0（2026-10-01 更新），167 个角色（含木偶）

**可用文件**（已用 API 验证存在）

| 文件 | 大小 | 用途 |
|---|---|---|
| `ExcelBinOutput/AvatarExcelConfigData.json` | 351 KB | 角色白值、武器类型、突破暴击 |
| `ExcelBinOutput/WeaponExcelConfigData.json` | 369 KB | 武器白值 + 副属性 |
| `ExcelBinOutput/AvatarTalentExcelConfigData.json` | 338 KB | 天赋 |
| `ExcelBinOutput/EquipAffixExcelConfigData.json` | 511 KB | 武器/套装被动数值 |
| `ExcelBinOutput/ElementCoeffExcelConfigData.json` | 31 KB | 元素系数 |
| `ExcelBinOutput/AvatarPromoteExcelConfigData.json` | — | 突破属性 |
| `ExcelBinOutput/AvatarCurveExcelConfigData.json` | — | 成长曲线 |
| `TextMap/TextMapCHS.json` | — | 中文文本（名称/描述） |

**验证样例**（木偶 10000133）
```
iconName: UI_AvatarIcon_MarionetteNew
qualityType: QUALITY_ORANGE
weaponType: WEAPON_CLAYMORE
hpBase: 1029.5856   attackBase: 26.6266   defenseBase: 58.57357
critical: 0.05      skillDepotId: 13301
```

**结论：部分有用，但不是关键补充**
- ✓ 可校验/补齐**白值、突破加成、武器副属性**（我们目前靠 miao 面板反推，有它可以直接对账）
- ✓ 可校验**套装/武器被动的数值**（对照 ② gcsim 的实现）
- ✗ **补不上技能倍率** — `BinOutput/Ability/` 下只有 UGC 内容（`AvatarAbilities` 仅 5 个 UGC 文件），角色技能逻辑不在可读位置
- ✗ 因此对「木偶队伍计算」的**核心缺口（技能循环/帧数据）没有帮助**

**访问限制（重要）**
- `raw.githubusercontent.com` 与 `cdn.jsdelivr.net` 在本机网络下**均不通**（HTTP 000）
- **只有 `api.github.com` 可用**，需走 base64 contents 接口：
  ```
  GET https://api.github.com/repos/DimbreathBot/AnimeGameData/contents/ExcelBinOutput/{文件名}.json
  → base64 解码 data.content
  ```
- 351 KB 文件约 10 秒，有 API 速率限制（未认证 60 次/小时）

---

## 三、目前进展

### ✓ 已完成

**1. gcsim WASM 端到端链路**
- 本地加载 gcsim WASM（44,731,177 字节 / 约 42.7MiB，懒加载 + 空闲 10 分钟回收）并驱动模拟
- 修复结果解析（`Summary` 字段位置错位：真实时长在 `raw[1]`，旧代码读 `raw[9]` 恒为 0）
- 新增 `duration=` 硬截止模式（关键：`target` 带 `hp=` 会进 DamageMode 使 duration 失效）

**2. 面板精确校准**（`model/calibrate.js`）
- **print-only 探针**：用 gcsim 脚本二分搜索 + `print` 直读属性，不执行任何动作（避免触发武器/套装效果）
- 闭环迭代处理属性耦合（如菲林斯 A4 精通随攻击力变化）
- `TALENT_STAT_BONUS` 登记**面板外的常驻被动**
- 精度：四人全部收敛，与手工基准误差 < 0.02%；冷启动 319ms，缓存后 2ms

**3. 菲林斯队完整验证**（UID 178648548，202185692）
- 读通四人真实机制（菲林斯 E→E→Q 链条、切人清状态；哥伦比娅/伊涅芙/砂糖）
- 读通风套触发条件（砂糖本人触发扩散 + 触发时须在前台 + 敌人须有元素附着）
- **最强一击 349,293 ↔ 实战 349,322，差 0.008%**
- 用属性变动测试交叉验证（暴伤 ±50%、攻击 ±50%、雷伤 +46.6%）——确认星超导/月感电**不吃元素伤害加成**

**4. 四源规范落地**
- `docs/reference-sources.md`：取数方法、已知坑、事故记录
- 覆盖核查工具 `temp/check-four-sources.mjs`
- **支持状态以运行时数据为准**：`data/gcsim-supported.json` 是当前插件的角色判断清单；本文件旧版记录的“未支持角色”清单可能落后于随插件附带的 gcsim 版本，不能作为当前判定依据。

**5. 木偶队伍部分完成**
- 四人面板实拉（UID 116155779）
- 星超导机制读通（极星场 12 层倍率、满层 +40% 冰/雷伤、物理抗性 -40%）
- 套装机制读通（幻灭套星超导 +40%、炉火套星烁 +50%、天之美赐 +20% 属伤）
- 倍率表读取（④ xlsx）+ 发现陷阱（「清除N层」10 行数值相同，需另乘层数系数）

**6. 出图（单次 + 整轴）**
- 两张卡片模板 `resources/team-damage.html`（单次代表技能）/ `resources/team-damage-axis.html`（整轴）
- 走宿主 `runtime.render`（art-template + 宿主 puppeteer）；宿主渲染异常时回退自带 puppeteer
  （`waitUntil: networkidle0` + 60s 超时，`finally` 关闭浏览器）
- 无外链、无内联脚本，`{{}}` 默认转义；颜色/表情/伤害条全部内联

**7. 面板校准接入**
- `model/calibrate.js` 导出两个入口：
  - `loadCalibratedStats(members, { uid })` —— 只读缓存、同步、不加载 wasm、绝不抛错；签名不匹配静默不用
  - `calibrateTeamFromMembers(members, { uid })` —— **async**（内部懒加载引擎）、绝不抛错，返回结构化摘要
- `#队伍校准 <队伍> [UID]` 指令：逐角色容错，结果写 `data/panel-calibration.json`，供整轴自动复用
- 缓存签名 = UID + 装备/命座/天赋/面板指纹 + 引擎指纹（`bin/main.wasm` size+mtime），换 wasm 自动失效
  （读取侧 `loadCalibratedStats` 按角色名 + 签名匹配，不区分 UID；同一角色多 UID 校准过时取 `at` 最新）

**8. 指令面板改名（2026-10-18）**
- 单次代表技能：`#队伍单击`（别名 `#队伍单次`；旧 `#队伍伤害` 不再指单次口径）
- 整轴：`#队伍伤害`（旧 `#队伍轴`，别名 `#队伍轴` / `#队伍手法` / `#队伍轴伤` / `#队伍整轴`）
- 文本版：`#队伍单击文本` / `#队伍伤害文本`（旧 `#队伍轴文本` 仍认）
- 总帮助：`#队伍伤害帮助`（别名 `#队伍轴帮助` / `#队伍单击帮助` / `#队伍单次帮助`）

### ⚠ 进行中 / 有问题

**木偶队最强一击差 16%**（未定位）

| 来源 | 最强一击 |
|---|---|
| 实战（UID 116155779） | 568,961 |
| TD-plugin | 585,404 |
| **当前计算** | **490,334** |
| 缺口 | -78,627 |

补齐「极星场 +40%」和「幻灭套 +40%」后从 419,395 → 490,334，仍差 16%。
候选原因（均未验证）：尼可 C4 先导之佑、狼末 R3 覆盖率、极星场层数是否稳定满 12、是否有未读到的乘区。

### ✗ 未做

1. **木偶队完整循环 DPS** — 缺她的状态机（法洁欧解算功率随时间变化、E 浮行 6 秒是否占站场时间），gcsim 未实装、xlsx 只给倍率不给帧数据
2. **木偶队队友伤害** — 奥黛塔（第二输出 24%）、尼可、阿罗夏的完整计算
3. **充能闭环** — 桑多涅 Q 需 60 能量 / 15s CD，自产 1 颗/2.5s，缺口需队友补
4. **队友面板校准** — 奥黛塔/尼可/阿罗夏都支持 gcsim，直接 `#队伍校准 奥黛塔,尼可,阿罗夏`
   （桑多涅不在 gcsim 支持列表，只能走 miao 引擎，不能校准）
5. **手法枚举对比** — 目前只有 TD-plugin 报告的一个手法
6. **前 30 队重跑** — 旧报告（`temp/top30-rotation-*.json`）因解析错位 + 无技能语义 + 无套装时序，**全部作废**

---

## 四、未来计划

### 近期（优先级高）

1. **定位木偶队 16% 缺口**
   方法：请你做对照测试（同一次打桩只换一件装备，如不用狼末 / 不带尼可），用差量二分定位乘区

2. **校准体验优化**（基础接入已完成：`#队伍校准` + 整轴自动复用）
   后续：可选「首次整轴自动校准」开关、批量校准进度提示、缓存过期提示

3. **重跑前 30 队**
   用新方法（读源码 → 状态驱动脚本 → `duration=120` → 多迭代）替换旧骨架枚举

4. **补木偶队完整计算**
   - 奥黛塔伤害（机制已读全，可直接算）
   - 充能闭环验证
   - 队友面板校准

### 中期

5. **手法枚举器重写**
   从「字符串骨架」升级为「状态驱动脚本生成」——用 gcsim 的 `if`/`while` + 角色状态/能量/冷却条件

6. **套装触发时序纳入生成逻辑**
   条件触发的套装（风套/草套/烬城勇者绘卷等）必须在手法里安排正确顺序

7. **出图迭代**
   已做单次 `/` 整轴两张卡片；后续补饼图 / buff 表可视化，对标 TD-plugin 的展示

### 长期

8. **AnimeGameData 接入**（可选）
   用于白值/武器副属性/套装被动数值的自动对账，减少手工校准依赖

9. **新角色跟进机制**
   以 `data/gcsim-supported.json` 和实际引擎启动校验判断覆盖，不沿用本文件中的历史角色名单；
   清单外角色走 miao 引擎近似路线，按「核对倍率 + 建模循环」流程补充。

10. **给 gcsim 上游提 issue/PR**
    对经当前版本确认未实现的角色/机制，先核对 gcsim 源码与角色 key，再反馈上游。

---

## 五、关键文件索引

| 文件 | 内容 |
|---|---|
| `plugins/team-damage/index.js` | 插件主命令（`#队伍单击` 走 miao 引擎；`#队伍伤害` 走 gcsim WASM） |
| `plugins/team-damage/model/calibrate.js` | 面板校准（print-only 探针 + 闭环 + 缓存） |
| `plugins/team-damage/model/config.js` | gcsim 配置生成（支持 calibratedStats） |
| `plugins/team-damage/model/gcsim.js` | WASM 驱动 + 结果解析 |
| `plugins/team-damage/docs/reference-sources.md` | **四源规范** |
| `plugins/team-damage/docs/damage-model.md` | 伤害乘区公式 |
| `plugins/team-damage/docs/marionette-team-status.md` | 木偶队详细进度 |
| `temp/har-team2/teams-parsed.json` | 队伍使用率（100 队） |
| `自定义原神伤害计算工具(7.1)/` | ④ 权威倍率（128 角色 xlsx） |
| `temp/gcsim-repo/` | ② gcsim 源码（sparse clone） |
| `temp/lun-chars/` | ① lunaris 数据缓存（139 角色） |
