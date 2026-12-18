/**
 * 插件默认配置（唯一来源）
 *
 * index.js（运行时读取/热重载）与 guoba.support.js（锅巴面板 schema 与保存）
 * 都从这里 import，避免两份 DEFAULT_CONFIG 各自漂移。
 * 用户覆盖值存放在 `config/config.json`，由 index.js 的 loadConfig 深合并。
 */
export const DEFAULT_CONFIG = {
  enabled: true,
  /** 比 xhh-TL 默认(-98，锅巴可调 -9999~9999) / TD-plugin(3141) 都小：
   *  同名指令由本地计算抢答。留 100 的余量（-200），即使把 xhh-TL 调到
   *  更低也仍可再往下调；设为 false 时 query 返回 false，自动回落到原插件 */
  priority: -200,
  defaultEnemyLv: 103,
  maxMembers: 4,
  /** 木桩/测试口径：敌人始终满血 → 「敌人生命值低于X%」类条件增益一律不计
   *  （如狼的末路的残血全队加攻）。打真实残血敌人时可置 false。 */
  dummyEnemyFullHp: true,
  /** 奥黛塔华彩转移层数（她退场后每秒向队友转移 1 层，每层星烁反应伤害 +15%）。
   *  机制上上限 4 层（C1 6 层），但转移是渐进的；按 UID116155779 实战反推
   *  （最强一击 568,961 / 桑多涅总伤 1,483,662）2 层吻合最好（误差 <0.3%）。 */
  huacaiTransferStacks: 2,
  axis: {
    engine: 'auto',        // auto | gcsim | miao
    iterations: 100,
    duration: 0,           // 默认轴长秒数；0 = 自动（一轮：按预设/主C站场窗口）；要包循环用 轴长=120
    startEnergy: -1,       // -1 = gcsim 默认（满能量）
    ignoreBurstEnergy: false,
    dualCaliber: true,
  },
  /** gcsim 引擎（exe 优先、WASM 兜底）。
   *  exe 支持 sandrone 等新角色且快 3-5 倍；二进制不入库，首次运行自动下载。 */
  gcsim: {
    backend: 'auto',           // auto | exe | wasm
    autoDownload: true,        // 缺少二进制时自动从 GitHub Release 下载（走镜像）
    downloadUrl: '',           // 自定义下载地址（自建镜像/内网），留空用默认
    timeoutSec: 180,           // 单次模拟超时
  },
  /** 卡片显示开关：控制整轴卡片里每个区块是否渲染（锅巴可改） */
  display: {
    showOverview: true,     // 顶部总伤/DPS/轴长概览
    showMaxHit: true,       // 最强一击
    showCritCaliber: true,  // 全暴击口径
    showDistribution: true, // 多次模拟的期望分布（min~max）
    showRotation: true,     // 手法
    showShareStack: true,   // 输出占比堆叠条
    showMembers: true,      // 角色卡（头像/武器/占比）
    showAbilityRows: true,  // 招式明细（每招 单次/次数/合计）
    showHitLog: true,       // 逐击伤害列表
    hitLogWithBuffs: true,  // 逐击列表里标注每击生效的增益
    hitLogSort: 'time',     // time = 按时间排序 | damage = 按伤害降序
    hitLogLimit: 40,        // 逐击列表最多显示多少条
    showTimeline: true,     // 伤害时间分布柱状图
    showHistogram: true,    // 模拟次数分布直方图
    showSources: false,     // 伤害来源排行（默认关：与招式明细重复）
    showHeader: true,       // 顶部标题栏
    showStellarStacks: true, // 星超导叠层数（角色卡右侧标注）
  },
  /** 星超导·极星辉域叠层：gcsim 每 4s 刷新一次，取这段时间内的冰/雷附着次数（0.1s ICD，上限 12）
   *  miao 引擎不会自己算，这里给一个固定值兜底（gcsim 路径会覆盖成本次模拟的实际值） */
  stellarConductStacks: 0,
  /** AI 面板评价（#角色评价）：读 miao 面板 → 知识库 + 伤害模拟 → LLM 点评出图 */
  rate: {
    enabled: true,           // 关闭后 #角色评价 不再接管（回落到其他同类插件）
    llmUrl: '',
    llmKey: '',
    llmModel: 'deepseek-v4.1-flash',
    llmTimeoutSec: 240,
    cooldown: 30,            // 同用户冷却秒数
    tavilyKeys: [],          // 联网搜武器候选；留空 → 只用内置推荐表/本类型默认
    tavilyDepth: 'advanced',
  },
  /** AI 手法生成：搜索真实资料 → LLM 提炼动作序列 → gcsim 实跑校验 */
  ai: {
    enabled: false,          // 默认关（需要配置 key 才有用）
    tavilyKeys: [],
    tavilyDepth: 'advanced',
    tavilyTopic: 'general',
    llmUrl: '',
    llmKey: '',
    llmModel: 'deepseek-v4.1-flash',
    llmTimeout: 60000,
    repairs: 2,              // 校验失败后自动修几次
    duration: 0,             // 0 = 让模型给/自动推算
    hint: '',
  },
}
