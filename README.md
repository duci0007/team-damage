# team-damage · 原神队伍伤害本地计算

在本地算队伍伤害，**不依赖提瓦特小助手/任何小程序接口**。

TD-plugin、xhh-TL 的 `#队伍伤害` 都只是把面板打包发给 `api.lelaer.com`（提瓦特小助手小程序后端）
算完再取回渲染——服务端更新不及时或异常时整条链路就废。本插件用 **gcsim 真状态机 + miao 伤害引擎**
在本地把这件事做掉，更新跟随 miao / gcsim，没有中间服务。
另外内置了**元素附着 / 反应 / ICD 引擎**（miao 没有），能推演「哪一下吃到反应、场上有多少残留」。

---

## 安装

把整个 `team-damage/` 目录拷进 Yunzai 的 `plugins/` 下即可：

```
Yunzai/
└── plugins/
    ├── miao-plugin/            ← 必需（提供面板缓存与伤害引擎）
    └── team-damage/
        ├── index.js            插件主体（指令 / 出图 / 换装 / 反应 / 循环 / 整轴）
        ├── guoba.support.js    锅巴配置面板
        ├── package.json
        ├── .gitignore
        ├── bin/
        │   ├── gcsim.exe        gcsim 引擎（Win 37MB，不入库，首次运行自动下载）
        │   ├── main.wasm       gcsim 引擎 WASM 兜底（44.7MB，不入库）
        │   └── wasm_exec.js    Go wasm 引导（与 main.wasm 同版本 Go）
        ├── config/
        │   ├── config.json     用户配置（不进 git；不存在则用内置默认值）
        │   ├── config.example.json  默认值样例（给手改参考，代码不读）
        │   └── scripts/        用户保存的 gcsim 脚本
        ├── data/               只读数据（11 个 json + calc72/guide 目录）
        ├── docs/               设计 / 状态 / 参考文档（4 篇）
        ├── model/              计算模块（33 个 js）
        ├── node_modules/       @msgpack/msgpack（结果解码，可 npm install 生成）
        └── resources/          卡片模板 team-damage.html / team-damage-axis.html
```

### 依赖

- **miao-plugin**：必需（peer 依赖，就是 `plugins/` 下的本地目录）。未安装时本插件不接管指令
  （`return false`），不会报错。
- **@msgpack/msgpack ≥ 3.1.3**：必需，gcsim 结果（MessagePack）解码用。已写入 `package.json`
  的 `dependencies`；`node_modules/` 默认不进 git，**干净部署二选一**：
  ```bash
  cd Yunzai/plugins/team-damage && npm install --omit=dev
  ```
  或者把随包携带的 `node_modules/@msgpack/` 目录一起拷过去。
  缺失时整轴命令会明确报「缺少 @msgpack/msgpack（结果解码需要）」，不会静默算 0。
- **lodash / puppeteer / art-template**：复用 Yunzai 根目录已有的，**不要装**。

### gcsim 引擎（exe 优先 / WASM 兜底）

插件有两条 gcsim 后端，默认 `auto`（先 exe、失败回退 WASM）：

| 后端 | 文件 | 优势 | 局限 |
| --- | --- | --- | --- |
| **exe**（推荐） | `bin/gcsim.exe`（Linux/Mac 为 `bin/gcsim`） | **支持 sandrone/nefer/linnea 等全部新角色**，原生执行快 3-5 倍，多迭代在引擎内完成 | 37MB，需按平台各放一份 |
| WASM | `bin/main.wasm` | 跨平台，无子进程 | 44MB，自行编译的旧版**不支持 sandrone 等新角色** |

**首装无需手工操作**：`model/gcsim-fetch.js` 会在首次启动时后台自动下载对应平台的官方二进制
（`GCSIM_VERSION = v2.51.0`），来源按顺序为 `GCSIM_EXE_URL` 环境变量 → 配置 `gcsim.downloadUrl`
→ GitHub Release（**自动附加 `ghproxy.net` / `gh-proxy.com` 镜像**，国内可直连）。
下载完会跑一次最小脚本校验（`verifyBinary`），通过后才认为就绪。

**手工安装**（无网 / 想指定版本时）：

```bash
# Windows
curl -L -o plugins/team-damage/bin/gcsim.exe \
  https://github.com/genshinsim/gcsim/releases/download/v2.51.0/gcsim_windows_amd64.exe
# Linux / macOS（记得 chmod +x）
curl -L -o plugins/team-damage/bin/gcsim \
  https://github.com/genshinsim/gcsim/releases/download/v2.51.0/gcsim_linux_amd64
chmod +x plugins/team-damage/bin/gcsim
```

**自编译 WASM**（可选，需要 Go；`bin/wasm_exec.js` 必须与编译它的 Go 版本一致，
当前仓库由 **Go 1.27.0** 生成）：

```bash
git clone https://github.com/genshinsim/gcsim
cd gcsim/cmd/wasm
GOOS=js GOARCH=wasm go build -trimpath -o main.wasm .
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" .../team-damage/bin/
```

**配置项**（`config.json` 的 `gcsim` 段 / 锅巴）：

| 键 | 说明 |
| --- | --- |
| `backend` | `auto`（默认）/ `exe` / `wasm` |
| `autoDownload` | 缺二进制时是否自动下载（默认 true） |
| `downloadUrl` | 自定义下载地址（自建镜像 / 内网），留空用默认 |
| `timeoutSec` | 单次模拟超时（默认 180） |

> 两个二进制都不入库（`.gitignore` 忽略）。缺失且下载失败时，整轴自动回退 miao 机制库并标注
> 「近似」，其余指令不受影响；日志会打印可手工执行的下载命令。

### 独立伤害引擎（不依赖 miao 的 `calc.js`）

`model/dmg-core.js` + `model/buff-parse.js` + `model/dmg-independent.js` 组成了**第二条计算路径**：
直接读 7.2 数据算伤害，不加载任何 `resources/meta-gs/character/<名>/calc.js`。
只要 7.2 数据里有该角色的天赋倍率，就能算——不受 miao 更新节奏限制。

```
单次伤害 = 基础区(属性×倍率) × 增伤区 × 暴击区 × 反应区 × 防御区 × 抗性区
```

- **反应**：6 条精通曲线（增幅 `2.78M/(M+1400)`、剧变 `16M/(M+2000)`、激化 `5M/(M+1200)`、
  结晶 `4.44M/(M+1400)`、月曜/星烁 `6M/(M+2000)`），覆盖蒸发/融化/超激化/蔓激化/超载/感电/
  超导/扩散/绽放/超绽放/烈绽放/碎冰 + 星超导/星扩散/月感电/月绽放/月结晶。
- **增益解析**：`buff-parse.js` 把 7.2 的**文本描述**读成数值
  （`"攻击力提高20%/25%/30%/35%/40%"` → `atkPct: 0.2/0.25/...`，按精炼取档），
  支持「基于生命值上限的X%获得攻击力」这类转化、以及「最多叠加N层」。
- **⚠️ 核心口径（踩过的坑）**：**面板属性已是游戏内最终值**，其中已含武器常驻被动、
  圣遗物套装、主副词条。所以独立引擎只叠加「面板里没有的」——条件类（残血敌人+60%攻击、
  超导敌人+16%暴击）与队伍类（双冰+15%暴击）；无条件增益由 `trustPanel` 自动跳过，
  否则桑多涅重击扫射会从 3804 虚增到 4330（+14%）。

**与 miao 对账**（`crossCheckWithMiao`）：桑多涅「重击扫射伤害」独立引擎 **3804** vs miao **3804**，
差 **0.00%**。对账需三处同口径：`lowHpEnemy: true`（miao 把狼末残血增益按触发算）、
`enemySuperconduct: true`（幻灭4 的暴击率）、`teamElems: ['冰','冰']`（双冰共鸣 +15% 暴击）。

> 这套引擎目前主要用于「给评价提示词提供权威数值」和「与 miao 交叉校验」；
> 整轴 DPS 仍走 gcsim（真状态机更准）。

### 装完

- 重启 Yunzai（或等热重载）。
- **改配置后**：锅巴面板保存即热重载（`guoba.support.js` 写完 `config.json` 会调 `index.js` 的
  `reloadConfig()`）；**手改 `config.json` 需要重启**（或去锅巴点一次保存）。`priority` 改动必须重启
  —— 触发器在插件构造时已固化。
- 锅巴面板（`guoba.support.js`）与手改 `config/config.json` 等价；`config.json` 不存在时直接用
  `model/defaults.js` 里的内置默认值跑（`config.example.json` 只是给手改参考的样例，代码不读它）。

## 命令

```
#队伍伤害帮助               总帮助（单击 + 整轴）
#队伍反应帮助

#队伍单击 胡桃,钟离,夜兰,莫娜                  单次代表技能口径，查当前绑定 UID
#队伍单击 胡桃,钟离,夜兰,莫娜 116155779        指定 UID（9 位数字，位置随意）
#队伍单击文本 胡桃,钟离,夜兰,莫娜              纯文字版（不出图）
#队伍单击 胡桃换6命换若水换魔女4,钟离,夜兰     单角色换装模拟

#队伍伤害 雷电将军,行秋,香菱,班尼特             整轴伤害（gcsim 真状态机）
#队伍伤害 雷电将军,行秋,香菱,班尼特 迭代=200 双口径  跑 200 次取分布 + 双口径
#队伍伤害 雷电将军:E+Q,行秋:E+Q,香菱:E+Q    显式手法（仅 gcsim 支持的角色）
#队伍伤害 雷电将军,行秋,香菱,班尼特 能量=0 忽略能量  开局 0 能量且忽略爆发能量限制
#队伍伤害 桑多涅,奥黛塔,八重神子,七七 优化手法        KQM 套用 + 变异搜索找最高 DPS
#队伍伤害 桑多涅,奥黛塔,八重神子,七七 生成手法        KQM 优先，无则 AI 搜索+校验
#队伍伤害 桑多涅,奥黛塔,八重神子,七七 参考=<id>       用参考手法库（KQM/工作台）跑本 UID
#队伍参考手法 [关键词]                          浏览参考手法库（data/ref-rotations.json）
#队伍伤害文本 …                                纯文字版

#队伍反应 胡桃E,A1,重击,重击,重击              元素附着/反应/ICD 逐击推演
#队伍反应 胡桃E,A1,重击 | 夜兰Q,水箭,水箭      用 | 分段不同角色
#队伍循环 胡桃,夜兰,莫娜,钟离                   元素微粒产出 + 充能估算

#队伍校准 胡桃,钟离,夜兰,莫娜                  可选：面板精确校准（见下）

#队伍时序 胡桃,夜兰,E Q 重击5                  本地离散事件模拟（逐击可审计）
#队伍时序 胡桃,夜兰,20秒,E Q 重击5             指定轴长
#队伍时序帮助                                   时序模拟说明

#角色评价 胡桃                                  AI 面板养成评价（单人，出图）
#角色评价 胡桃 文字                             只回文字，不出图
#评价帮助                                       评价功能说明 + 已收录角色知识
```

指令别名（都指向同一实现）：

| 口径 | 主名 | 别名 |
| --- | --- | --- |
| 单次代表技能 | `#队伍单击` | `#队伍单次`（文本版 `#队伍单击文本` / `#队伍单次文本`） |
| 整轴总伤 | `#队伍伤害` | `#队伍轴`、`#队伍手法`、`#队伍轴伤`、`#队伍整轴`（文本版 `#队伍伤害文本` / `#队伍轴文本`） |
| 总帮助 | `#队伍伤害帮助` | `#队伍轴帮助`、`#队伍单击帮助`、`#队伍单次帮助` |
| 充能估算 | `#队伍循环` | `#队伍充能`、`#队伍回转` |
| 本地时序模拟 | `#队伍时序` | `#队伍时序文本`（纯文字，默认就是文字） |
| AI 面板评价 | `#角色评价` | `#评价帮助`（说明） |

### 整轴可选参数

| 参数 | 作用 |
| --- | --- |
| `迭代=200` | 跑 N 次取分布（min/max/mean/sd/分位数）—— 真实多迭代，见下 |
| `轴长=17.88` | 指定轴长秒数（默认 120，配置 `axis.duration` 可改；`0` = 按预设/主C站场窗口自动） |
| `双口径` | 同时输出「期望」（按暴击率加权）与「全暴击」（cr=1，对应测试环境） |
| `能量=0` | 开局能量（gcsim 默认是满能量开局：`char.Energy = char.EnergyMax`） |
| `忽略能量` | 忽略爆发能量限制（`ignore_burst_energy=true`，0 能量也能放 Q） |
| `优化=N` | `优化手法` 每代变异数（默认 4，越大越慢越细） |

### 引擎选择（自动）

```
4 人都在 gcsim WASM 支持列表（data/gcsim-supported.json，113 角色）→ gcsim 真状态机逐帧模拟
有未实装角色（木偶/奈芙尔/莉奈娅/布伦妮 等）→ 回退本地机制库（输出标注「近似」）
```

gcsim 路径的优势：跳数、层数、锁面板、能量、反应全部是**涌现结果**，无需人工填参数。
面板翻译用 delta 模式（`add stats` 是纯增量，填总值会把武器算两遍，实测偏高 7-8 倍）。

### 两种伤害口径（别混用）

| 命令 | 口径 | 用途 |
| --- | --- | --- |
| `#队伍单击`（旧 `#队伍伤害`） | **单次代表技能**期望：每人取一个代表技能 | 快速横向对比谁伤害高 |
| `#队伍伤害`（旧 `#队伍轴`） | **整轴总伤**：手法逐段展开 + DPS + 占比 + 最强一击 | 与实战 / TD 卡对账 |

`#队伍伤害` 的手法来源（优先级从高到低）：

1. **显式手法**：`角色:动作+动作xN`（全部按满 buff 计）
2. **队伍预设**：`model/axis.js` 的 `ROTATION_PRESETS`（固定队伍，含逐动作增益档位）
3. **角色默认手法自动拼轴**：`model/rotations.js` 的 `CHAR_ROTATIONS`（70+ 角色），
   动作时长取自 `data/gcsim-frames.json`（gcsim 帧数据）。
   出场序用**排列搜索**：主C 固定末位，其余角色全排列（4人队 = 6 种）逐一实跑，
   取 DPS 最高的序（见 `model/axis-gcsim.js` 的 `buildAutoBest`）——
   不靠启发式规则，让仿真自己挑（实测胡桃队最优序比默认序高 ~23%）。

动作名见 `model/axis.js` 的 `AXIS_ACTIONS`（如桑多涅：`重击`/`E`/`Q`；奥黛塔：`E`/`Q`/`EE`/`倒影`）。
未收录的角色/动作会从该角色自己的 miao `details` 里按关键词自动挑伤害项（`genericActionRows`）。

### 增益生命周期（模型层）

增益不是「全开」，而是按时间轴挂载与失效（`model/buffs.js`）：

| 失效模式 | 含义 | 例子 |
| --- | --- | --- |
| `expire` | 到时失效 | 班尼特Q（12s）、九条E（6s）、砂糖E（8s） |
| `onLeave` | 目标退场即失效 | 阿罗夏猎者之准、尼可圣祝之引（给别人的那份） |
| `persistent` | 角色下场不消失，但仍按时长结束 | 班尼特Q 领域（人走了领域还在） |

**锁面板**（正确语义）：技能在释放瞬间冻结「施放者面板 + 此刻生效的所有增益」，整段技能持续
期间都用这份快照 —— 即使施放者下场、原增益过期，技能只要还在持续就仍享受该加成。
数据在 `model/buffs.js` 的 `SNAPSHOT_SKILLS`（香菱Q 10s、行秋Q 15s、北斗Q 15s、甘雨Q 15s、
菲谢尔E 10s 等）。

### 角色机制库

三层数据（优先级从高到低）：

1. `model/mechanics.js` 的 `MANUAL_OVERRIDES` —— 人工核对过的条目（可信）
2. `data/char-mechanics.json` —— 从 lunaris 自动提取（125 角色 / 248 技能 / 57 条增益候选）
3. `model/buffs.js` 的 `CHAR_BUFFS` —— 硬编码兜底

自动提取的质量：技能持续时间/冷却/能量几乎全对；增益条目靠 `buffRows`（lunaris 把
「攻击力加成比例」「元素精通」这类带数值的行单列），比从描述文本猜可靠得多。

**增益数值单位**（`resolveBuffData`）：`flat`（固定值）/ `pctOfBaseAtk`（白值×比例）/
`talentRow`（取天赋表某行）/ `talentCap`（min(攻击力×比例, 上限)）/ `formula`（自定义公式）。

**人工核对进展**：班尼特、香菱、行秋、砂糖、钟离、阿罗夏、尼可（7 个）。

**队伍预设的档位制**（`model/axis.js` 的 `AXIS_STATES`）：木偶队这类固定预设仍按逐动作
档位注入（开场 / 尼可E后 / 尼可E+圣祝 / 满buff / 后台），精确复现实战窗口。

### 面板精确校准（可选，提高整轴精度）

```bash
#队伍校准 胡桃,钟离,夜兰,莫娜 [UID]
```

- **原理**：gcsim 脚本的 `print` 直读 `.char.stats.X`，**不执行任何动作**（因此不会触发任何
  「触发后才有」的武器/套装/技能效果）；对每个属性二分搜索，闭环迭代 2–5 轮收敛到 1e-5。
- **为什么需要**：面板是「基础值 + 套装 + 武器 + 突破」的合计，直接填给 gcsim 会算两遍；
  只填「面板 − 白值」又会漏百分比词条；面板外常驻被动（如菲林斯 A4）还要补。
- **缓存**：`data/panel-calibration.json`，按 `UID + 装备指纹 + 引擎指纹（main.wasm size/mtime）`
  签名；换装备/换 wasm 自动失效重算。首次每人约 0.4–1 秒，之后命中缓存毫秒级。
  注意：整轴读取时只按「角色 + 签名」匹配、不区分 UID（多个 UID 都校准过同一角色时取最近一次），
  要切换账号口径就重跑一次 `#队伍校准`。
- **自动复用**：整轴会读校准结果（`loadCalibratedStats`，签名不匹配则静默不用）。
- 校准默认不自动跑，需要显式 `#队伍校准`；未校准时按未校准口径计算。

> 注：`#队伍校准` 需要 gcsim 引擎（`bin/main.wasm`）；引擎不可用时指令会返回原因。

### AI 面板评价（`#角色评价`）

单人面板点评，读 miao 面板 → 攻略库 + 真实伤害模拟 → LLM 点评 → 出图。原 `plugins/miao-ai-rate`
插件已并入本插件（旧目录挪到 `plugins-disabled/`，不要同时启用，会重复注册同一指令）。

- **数据源**：`Player.create(uid).getProfile(charId)`，只读当前绑定 UID 的面板；该 UID 没有该角色时
  直接提示切换，不跨账号挑面板。
- **内置攻略库**（`data/guide/*.json`，版本 7.1）：由桌面「原神全解」7 份 docx 结构化而来，
  | 文件 | 内容 |
  | --- | --- |
  | `characters.json` | 121 位角色 × 7 字段：作用 / 技能分析 / 适用圣遗物 / 武器 / 毕业面板 / 配队 / 天赋（全角色图鉴 + 辅助角色全解合并去重） |
  | `weapons.json` | 5 类共 196 把武器：白值 / 副属性 / 适用角色说明 + 五档梯度（夯 > 人上人 > 一般 > 拉 > 拉完了） |

  AI 被要求**对照攻略库的毕业面板逐项指出差距**（哪项没达标、差多少）、对照「适用圣遗物」指出
  套装/主词条要改什么、对照「武器优先级」给出换装建议。攻略库与通用常识冲突时以攻略库为准。
  重新生成：解析脚本逻辑见 `model/guide.js` 顶部注释（docx → JSON，纯 python-docx，无额外依赖）。
- **实测试算**（喂给 LLM 的数字，禁止模型自己估算）：
  | 项目 | 做法 |
  | --- | --- |
  | 换武器对比 | 临时 Avatar 换武器 → miao 伤害引擎重算，取代表输出项。**精炼口径：五星一律精 1、四星同时算精 1 与精 5（卡片上各占一行，带「精1/精5」标签）、当前装备那把用面板真实精炼度作基准** |
  | 圣遗物词条优化 | 按 miao 权重表找无效词条，替换成核心词条满档后重算 |
  | 套装成型 | 目标套装优先取攻略库给该角色指定的首选套装，把不符的那件换成同部位后重算 |
  | 命座曲线 | 0~6 命各跑一次，按「全输出项合计」口径（单项会看不到提升） |
  | 辅助/盾奶 | 走 miao 的功能项（加攻/治疗/护盾），不按输出打分 |
- **武器候选优先级**：① `RECOMMEND` 内置表 → ② **攻略库**（角色条目点名的武器，不足则用五档梯度榜
  按副属性契合度筛）→ ③ Tavily 联网搜（结果连 redis 缓存 7 天）→ ④ 本武器类型默认。
  攻略库的武器榜单（含档位/白值/副属性）也会进提示词。**攻略优先级与实测伤害冲突时以实测数字为准**，
  提示词里明确要求点明「按档位更强但你这套面板下实测不如XX」这类差异原因。
- **知识库**：`resources/knowledge/base.md`（通用常识）+ `characters/<角色名>.md`（80 个角色），
  按 mtime 缓存，改文件即生效，不用重启。攻略库（`data/guide`）负责版本内具体配装，
  knowledge 负责通用机制，两者都喂。
- **7.2 权威数值**（`data/calc72/*.json`，由根目录 `自定义原神伤害计算工具(7.2)/` 结构化）：
  | 文件 | 内容 |
  | --- | --- |
  | `characters.json` | 129 角色（含 7 元素主）：各等级（1/20/40/50/60/70/80/90/95/100）突破前后三围 + 天赋倍率 LV1~15 + 6 命座 |
  | `weapons.json` | 253 把武器（5 类）：Lv1~90 白值与副属性 + 武器技能说明 |
  | `formulas.json` | 分乘区公式表（基础/倍率/增伤/暴击/反应/防御/抗性），含星超导·月感电等 7.x 新反应 |

  用途：给评价提示词注入【权威数值·7.2工具】段（基础三围），并对 miao 数据做交叉校验，
  差异 ≥1% 时才在提示词里点名（`model/calc72.js` 的 `crossCheck`）。

  **与 miao 的实测对账（2026-11-28，全量）**：
  | 项目 | 项数 | 结果 |
  | --- | --- | --- |
  | 角色基础三围 | 389 | 最大差 1.31%（诺艾尔防御），0 项 ≥1% 除该例外，其余 <1% |
  | 武器白值+副属性 | 484 | **0 项 ≥1%** |
  | 天赋倍率 | 1258 | **0 项真实误差**（99.92% 在 0.01% 内，唯一"差异"是埃洛伊三档增益的聚合方式不同，逐档核对差 0~0.11%） |

  结论：两套数据同源，差异全部来自 7.2 表格取整到 3 位小数（如 0.932 vs 93.2%）。
  逐击验证样例：桑多涅重击扫射 7.2 倍率 79.00% vs miao 79.00%，差 **0.0000%**。
- **配置**：`config.json` 的 `rate` 段（锅巴 → AI 面板评价）。`llmUrl`/`llmKey` 必填，
  否则指令直接提示未配置；环境变量 `MIAO_RATE_LLM_KEY` 可临时覆盖 key。

### 本地时序模拟（`#队伍时序`）

第三条计算路径：**不依赖 gcsim，也不依赖 miao 的 `calc.js`**，完全本地按离散事件推进。

```
#队伍时序 胡桃,夜兰,E Q 重击5
#队伍时序 胡桃,夜兰,20秒,E Q 重击5
```

- **离散事件而非逐帧**：只在实际状态变化的时刻推进（动作开始/命中/增益到期/冷却结束），
  30 秒轴通常几十到几百个事件，比 1/60 帧步进快一到两个数量级且完全确定性。
- **排序规则** `(time, phase, seq)`：毫秒整数避免浮点误差；同一毫秒内按
  `expire(0) < effect(10) < hit(20) < proc(30)` 执行，先清过期状态再结算。
- **逐击可审计**：每一下都记录「当时吃了什么增益、敌人身上有什么元素、是否过 ICD、触发什么反应」。
- **附着按时间衰减**：`element.js` 的 `AuraState.tick(dt)` 在每次命中前推进，
  蒸发/融化会正确消耗元素量（实测：水 1.45U → 0.81U+火 0.72U → 水 0.18U）。
- **条件增益实时判定**：双冰共鸣的 +15% 暴击**只在敌人处于冰附着/冻结时**生效，
  由当次命中前的 aura 快照决定，不是无条件加。
- **充能反推**：`energy-calc.js` 的 `requiredRecharge()` 一步解出「要堆多少充能才能循环」，
  公式 `需求充能% = (大招消耗 − 固定回能) / 基准粒子能量 × 100`。
  基准粒子能量 = 球数 × 单颗值（同色3/无色2/异色1）× 前后台系数（后台 1人1.0/2人0.8/3人0.7/4人0.6），
  **不含充能效率**（否则除出来的斜率是错的）。

| 对比 | `#队伍伤害`（gcsim） | `#队伍时序`（本地） |
| --- | --- | --- |
| 精度 | 真状态机，最高 | 近似（次数需人工给） |
| 角色支持 | 受 gcsim 上游限制 | 只要 7.2 有倍率就能算 |
| 可解释性 | 黑盒 | 逐击可审计 |
| 速度 | 快（exe 2~3 秒） | 极快（毫秒级） |

### 木桩测试口径

- **狼末不触发**：木桩/测试敌人永远满血，狼的末路「命中生命值低于 30% 的敌人」条件不成立
  （`CONFIG.dummyEnemyFullHp`，实测反推验证：A3=10393 → ATK 4364 ≈ 无狼末 4358.6）。
  打真实残血敌人时把该项置 `false`。
- **华彩转移**：奥黛塔退场后每秒向队友转移 1 层华彩（每层星烁反应伤害 +15%），
  转移是渐进的，取 `CONFIG.huacaiTransferStacks`（默认 2，按实战反推的最优拟合）。

换装写法（可组合，跟在角色名后）：

| 写法 | 含义 |
| --- | --- |
| `胡桃换6命` / `换满命` | 换命座（含 `换一命`…`换六命`） |
| `胡桃换若水` | 换武器（类型不符会提示并跳过该项） |
| `胡桃换精5` / `换5精` | 换武器精炼 |
| `胡桃换魔女4` / `换4魔女` / `换千岩牢固4` | 换圣遗物套装（词条沿用当前面板，只替换套装效果） |

## 计算口径

| 部分 | 来源 |
| --- | --- |
| 面板 | miao 的角色面板缓存（先 `#更新面板`），缺谁提示谁 |
| 乘区/反应/防御/抗性 | miao `models/dmg` 引擎（与 miao 单体 `#胡桃伤害` 同源同口径） |
| 整轴 | gcsim WASM 真状态机（`bin/main.wasm`，缺引擎时回退 miao 机制库） |
| 队伍增益 | 本插件注册表，按**支援角色的真实面板与当前天赋等级**现算 |
| 元素附着/残留/ICD | 本插件 `model/element.js`（数据：lunaris + biligame + gcsim 常量） |
| 元素微粒/充能 | 本插件 `model/rotation.js`（lunaris 的角色产球数据） |
| 敌人等级 | 跟随 miao 的 `char.enemyLv` 设置（默认 103） |

### 元素附着引擎（这是 miao 没有的部分）

按原神「元素量」体系逐击推演，公式与常量对齐 gcsim（公认参考实现）：

- **附着量**：攻击自带 1U/2U/4U，实际附着 = `U × 0.8`
- **衰减**：附着后线性衰减，1U 约 9.5 秒、2U 约 12 秒耗完
- **反应消耗**：蒸发火打水 `×0.5`、水打火 `×2`；融化同理；超载/超导 `×1`；感电/结晶/扩散 `×0.5`
- **残留**：攻击量扣掉被反应吃掉的部分后**剩余继续附着**（所以重击蒸发后仍能挂火）
- **ICD**：按招式的元素量序列判定，默认组 `[1,0,0]` 每 2.5 秒重置 → 普攻每 3 下附着 1 次；
  重击属「突进攻击」组（0.5 秒重置）→ 每次附着

**已用抓包验证**：把服务端返回的 18 秒手法逐击回放，**20 击中 19 击判定一致**
（唯一差异在轴尾 Q 的同段附着边界）。这保证了「哪一下蒸发、哪一下不蒸发」的判断可信。

### 队伍增益覆盖

- **元素共鸣**：双火/双水/双冰/双草/双岩（角色自己的 calc.js 若已建模则跳过，不重复计数）
- **支援角色技能**：班尼特Q攻击、九条裟罗E、莫娜星异、夜兰增伤、芙宁娜Q气氛值、
  万叶精通增伤、砂糖精通、纳西妲Q精通、珐露珊风套、希诺宁减抗、茜特菈莉减抗、
  钟离减抗、行秋2命、北斗6命、云堇普攻加伤、申鹤冰翎、五郎、闲云下落、
  夏沃蕾、迪奥娜6命、托马6命、香菱6命
- **武器**：讨龙英杰谭（切换上场，只给主输出）、终末嗟叹之诗、苍古自由之誓、流浪的晚星
- **套装**：翠绿之影4、深林的记忆4、千岩牢固4、昔日宗室之仪4、教官4

### 与小程序版的区别（需要知道的口径差）

- `#队伍单击` 的参考值是「**单次代表技能**」的暴击/期望，**不是完整循环轴 DPS**。
  卡片上的「占比」只用于粗略对比（各角色代表技能不同）。
- 增益在**进队即生效**的假设下注入，不模拟触发时序（如讨龙按「主输出吃得到」处理）。
- 支援角色的增益只注入队友、不加自己，避免与 miao 自建模重复。
- `#队伍循环` 的充能用「同色 3 / 异色 1 / 无色 2 能量每球」的简化模型，只给量级判断。

## 上游优先级

`priority: -200`，比 xhh-TL 默认的 `-98`（锅巴可调）与 TD-plugin 的 `3141` 都小，同名指令由本插件抢答。
若你把 xhh-TL 的「队伍伤害优先级」调得更低，把本插件 `config.json` 的 `priority` 再调小即可（改完需重启 Yunzai）。
想让原插件出图：把 `config/config.json` 里 `enabled` 改成 `false`，或临时关掉本插件。

## 数据来源

| 数据 | 来源 |
| --- | --- |
| 招式附着量、元素微粒 | `api.lunaris.moe`（138 角色 / 1971 条，2026-10-14 抓取） |
| ICD 组别与元素量序列 | biligame「元素附着论/角色数据」（79 组） |
| 衰减速率、反应消耗比例 | gcsim `pkg/reactable` 源码常量 |
| 伤害乘区公式 | `D:\自定义原神伤害计算工具(7.1)\原神伤害计算(1).xlsm`（分乘区工作表） |

详见 [docs/damage-model.md](docs/damage-model.md)。

## 文件

```
index.js                       插件主体（指令 + 出图 + 换装 + 反应/循环/整轴）
guoba.support.js               锅巴配置面板（保存后写 config.json 并热重载，priority 需重启）
model/element.js               元素附着/反应/ICD 引擎
model/rotation.js              循环推演 + 元素微粒/充能
model/axis.js                  整轴口径：动作表 / 增益状态 / 手法预设与解析 / 通用动作映射
model/axis-gcsim.js            整轴 → gcsim 脚本（逐段展开 + 结果解析）
model/rotations.js             角色默认手法库 + 自动拼轴（无队伍预设时启用）
model/buffs.js                 增益生命周期引擎（挂载/下场失效/到期 + 锁面板）+ 角色增益库
model/mechanics.js             角色机制库（手动覆盖 / lunaris 提取 / 硬编码兜底）
model/config.js                miao 面板 → gcsim 配置生成（delta 模式）
model/defaults.js              默认配置（index.js 与 guoba.support.js 共用同一份）
model/gcsim.js                 WASM 驱动 + 结果解析（MessagePack）
model/gcsim-runner.js          引擎生命周期（懒加载 / 失败冷却 / 空闲回收）+ 角色覆盖判定
model/calibrate.js             面板精确校准（print-only 探针 + 闭环 + 缓存）
model/rotation-ai.js           AI 生成手法（可选，需配置 llm）
model/rate.js                  AI 面板评价（面板组装 / 知识库 / 伤害+武器+词条+命座模拟 / LLM）
model/guide.js                 攻略库读取（data/guide/*.json）：角色配装 / 武器五档梯度 / 提示词组装
model/calc72.js                7.2 计算工具数据读取（data/calc72/*.json）：基础面板 / 天赋倍率 / 武器 / 公式表 / 交叉校验
model/dmg-core.js              独立伤害引擎：分乘区计算 + 6 类反应精通曲线（不依赖 miao calc.js）
model/buff-parse.js            增益解析：武器/套装/共鸣的文本描述 → 可计算数值
model/dmg-independent.js       独立计算门面：7.2 数据 + 面板 → 伤害（含与 miao 对账）
model/gcsim-engine.js          gcsim 双后端适配（exe 子进程 / WASM），结果归一化
model/gcsim-fetch.js           gcsim 二进制自动下载 + 校验（GitHub Release + 镜像）
model/timeline.js              离散事件调度器（事件队列 / 动作锁 / 附着推进 / 逐击结算）
model/axis-timeline.js         整轴编排：面板 + 手法 + 增益 → 时序模拟
model/energy-calc.js           能量与充能反推（需要多少充能才能循环）
model/llm.js / model/search.js AI 客户端与检索
data/element-gauge.json        ICD 组别序列表
data/move-gauge.json           招式附着量 + 元素微粒表
data/char-mechanics.json       角色机制库（lunaris 提取：技能时长/CD/能量/增益候选）
data/char-kits.json            早期 lunaris 原始快照（138 角色，**当前代码不读取**，仅存档参考）
data/gcsim-frames.json         动作帧数据（114 角色 / 515 动作）：命中帧 / 动画总长 / 取消帧
                               由 gcsim 源码 v2.50.0 解析而来（tools/parse-gcsim-frames.py），
                               含全部新角色（桑多涅/丝柯克等）；与 KQM 基准命中帧一致率 94.4%
tools/parse-gcsim-frames.py    帧数据解析器：gcsim internal/characters/*/*.go → JSON
data/gcsim-names.json          插件角色名 → gcsim 角色键映射
data/gcsim-supported.json      gcsim WASM 支持的角色清单（113）
data/skill-timing.json         技能时间轴快照（**当前代码不读取**，仅存档）
data/panel-calibration.json    面板校准缓存（运行期生成，可删）
docs/damage-model.md           伤害公式与机制参考（权威来源整理）
docs/PROJECT-STATUS.md         项目状态与已知缺口
docs/marionette-team-status.md 木偶队详细进度
docs/reference-sources.md      四源取数规范与事故记录
resources/team-damage.html     卡片模板（单次代表技能口径）
resources/team-damage-axis.html 卡片模板（整轴口径）
resources/rate/rate.html       卡片模板（AI 面板评价）
resources/knowledge/           评价知识库：base.md + characters/*.md（80 角色）
data/guide/characters.json     攻略库：121 角色 × 7 字段（圣遗物/武器/毕业面板/配队/天赋）
data/guide/weapons.json        攻略库：196 把武器（白值/副属性/适用说明/五档梯度）
data/calc72/characters.json    7.2 工具：129 角色各等级三围 + 天赋倍率 LV1~15 + 命座
data/calc72/weapons.json       7.2 工具：253 把武器 Lv1~90 数值 + 技能说明
data/calc72/formulas.json      7.2 工具：分乘区公式表（含星超导/月反应）
```
