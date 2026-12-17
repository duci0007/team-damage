/**
 * Guoba（锅巴）配置面板适配
 *
 * 让用户能在锅巴网页里改本插件的配置，不用手改代码。
 * 配置持久化到 plugins/team-damage/config/config.json。
 *
 * 接入方式：Guoba-Plugin 会自动扫描 plugins/ 下的 guoba.support.js，
 * 读取 supportGuoba() 返回的 pluginInfo + configInfo。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CFG_DIR = path.join(__dirname, 'config')
const CFG_FILE = path.join(CFG_DIR, 'config.json')

/** 默认配置：与 index.js 共用 model/defaults.js，避免两份配置各自漂移 */
import { DEFAULT_CONFIG } from './model/defaults.js'
export { DEFAULT_CONFIG }

/** 读配置（文件不存在时返回默认值） */
export function readConfig () {
  try {
    if (!fs.existsSync(CFG_FILE)) return structuredClone(DEFAULT_CONFIG)
    const raw = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'))
    return {
      ...structuredClone(DEFAULT_CONFIG),
      ...raw,
      axis: { ...DEFAULT_CONFIG.axis, ...(raw.axis || {}) },
      display: { ...DEFAULT_CONFIG.display, ...(raw.display || {}) },
      ai: { ...DEFAULT_CONFIG.ai, ...(raw.ai || {}) },
      rate: { ...DEFAULT_CONFIG.rate, ...(raw.rate || {}) },
    }
  } catch (_) {
    return structuredClone(DEFAULT_CONFIG)
  }
}

/** 写配置 */
export function writeConfig (cfg) {
  fs.mkdirSync(CFG_DIR, { recursive: true })
  fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2), 'utf8')
}

/** 保存后让运行中的插件重新读配置（display 等立即生效；priority 仍需重载插件） */
async function reloadRuntimeConfig () {
  try {
    const mod = await import('./index.js')
    mod.reloadConfig?.()
  } catch (err) {
    globalThis.logger?.warn?.(`[队伍伤害] 配置已保存，但热重载失败（重启后生效）：${err.message}`)
  }
}

const schemas = [
  { component: 'SOFT_GROUP_BEGIN', label: '基础设置' },
  {
    field: 'enabled',
    label: '启用插件',
    bottomHelpMessage: '关闭后 #队伍伤害 / #队伍单击 不再接管（回落到其他同类插件）',
    component: 'Switch',
  },
  {
    field: 'priority',
    label: '指令优先级',
    bottomHelpMessage: '数值越小越优先。默认 -200（xhh-TL 默认 -98，比它优先；改完需重启 Yunzai 生效）',
    component: 'InputNumber',
    componentProps: { min: -9999, max: 9999, step: 10 },
  },
  {
    field: 'defaultEnemyLv',
    label: '默认敌人等级',
    bottomHelpMessage: '未在指令里指定时使用。100 = 木桩常用等级',
    component: 'InputNumber',
    componentProps: { min: 1, max: 100, step: 1 },
  },

  { component: 'SOFT_GROUP_BEGIN', label: '整轴计算（#队伍伤害）' },
  {
    field: 'axis.engine',
    label: '计算引擎',
    bottomHelpMessage: 'auto = 全员被 gcsim 支持时用 gcsim，否则回退本地机制库；gcsim = 强制 gcsim；miao = 强制本地机制库',
    component: 'Select',
    componentProps: {
      options: [
        { label: '自动（推荐）', value: 'auto' },
        { label: '强制 gcsim', value: 'gcsim' },
        { label: '强制本地机制库', value: 'miao' },
      ],
    },
  },
  {
    field: 'axis.iterations',
    label: '模拟次数',
    bottomHelpMessage: 'gcsim 路径下跑多少次取分布。100 次约 1.3 秒，200 次约 2.7 秒（已足够收敛）',
    component: 'InputNumber',
    componentProps: { min: 1, max: 2000, step: 50 },
  },
  { component: 'SOFT_GROUP_BEGIN', label: 'gcsim 引擎' },
  {
    field: 'gcsim.backend',
    label: '引擎后端',
    bottomHelpMessage: 'exe 支持 sandrone 等全部新角色且快 3-5 倍；wasm 仅作兜底（旧版缺新角色）',
    component: 'Select',
    componentProps: {
      options: [
        { label: '自动（exe 优先，失败回退 wasm）', value: 'auto' },
        { label: '强制 exe', value: 'exe' },
        { label: '强制 WASM', value: 'wasm' },
      ],
    },
  },
  {
    field: 'gcsim.autoDownload',
    label: '自动下载引擎',
    bottomHelpMessage: '缺少二进制时后台自动从 GitHub Release 下载（约 37MB，自动走镜像）',
    component: 'Switch',
  },
  {
    field: 'gcsim.downloadUrl',
    label: '自定义下载地址',
    bottomHelpMessage: '留空用默认（GitHub Release + ghproxy 镜像）；可填自建镜像/内网地址',
    component: 'Input',
    componentProps: { placeholder: '可留空' },
  },
  {
    field: 'gcsim.timeoutSec',
    label: '单次模拟超时（秒）',
    bottomHelpMessage: '超过该时间强制终止 gcsim 进程（防止卡死）',
    component: 'InputNumber',
    componentProps: { min: 30, max: 600, step: 30 },
  },  {
    field: 'axis.duration',
    label: '轴长（秒）',
    bottomHelpMessage: '0 = 自动（按手法/主C站场窗口）。填 >0 则强制该轴长',
    component: 'InputNumber',
    componentProps: { min: 0, max: 120, step: 1 },
  },
  {
    field: 'axis.startEnergy',
    label: '开局能量',
    bottomHelpMessage: '-1 = gcsim 默认（满能量）。0 = 从零能量开始攒',
    component: 'InputNumber',
    componentProps: { min: -1, max: 999, step: 1 },
  },
  {
    field: 'axis.ignoreBurstEnergy',
    label: '忽略爆发能量限制',
    bottomHelpMessage: '开启后 0 能量也能放大招（模拟满能量测试环境）',
    component: 'Switch',
  },
  {
    field: 'axis.dualCaliber',
    label: '输出双口径',
    bottomHelpMessage: '同时输出「期望」（按暴击率加权）与「全暴击」（暴击率视为 100%）',
    component: 'Switch',
  },

  { component: 'SOFT_GROUP_BEGIN', label: '本地机制库（回退路径）' },
  {
    field: 'dummyEnemyFullHp',
    label: '敌人始终满血',
    bottomHelpMessage: '木桩/测试口径：开启后不计「敌人生命值低于X%」类条件增益（如狼的末路残血加攻）',
    component: 'Switch',
  },
  {
    field: 'huacaiTransferStacks',
    label: '奥黛塔华彩转移层数',
    bottomHelpMessage: '她退场后每秒向队友转移 1 层，每层星烁反应伤害 +15%。按实战反推默认 2 层（上限 4，C1 6）',
    component: 'InputNumber',
    componentProps: { min: 0, max: 6, step: 1 },
  },
  {
    field: 'stellarConductStacks',
    label: '星超导叠层数',
    bottomHelpMessage: '极星辉域层数（0~12，影响 1.00~2.00 倍率）。0 = 不覆盖：gcsim 路径用本次模拟的真实层数；本地机制库用 miao 默认',
    component: 'InputNumber',
    componentProps: { min: 0, max: 12, step: 1 },
  },

  { component: 'SOFT_GROUP_BEGIN', label: '卡片显示（#队伍伤害 出图内容）' },
  {
    field: 'display.showHeader',
    label: '显示标题栏',
    bottomHelpMessage: '顶部「队伍整轴 + UID + 全队期望总伤」标题区',
    component: 'Switch',
  },
  {
    field: 'display.showOverview',
    label: '显示概览（总伤 / DPS / 轴长）',
    bottomHelpMessage: '关闭后卡片顶部不再显示这三项',
    component: 'Switch',
  },
  {
    field: 'display.showMaxHit',
    label: '显示最强一击',
    bottomHelpMessage: '',
    component: 'Switch',
  },
  {
    field: 'display.showCritCaliber',
    label: '显示全暴击口径',
    bottomHelpMessage: '「全暴击总伤 / 全暴击 DPS」两个数字',
    component: 'Switch',
  },
  {
    field: 'display.showDistribution',
    label: '显示期望分布（min~max）',
    bottomHelpMessage: '多次模拟得到的总伤区间',
    component: 'Switch',
  },
  {
    field: 'display.showRotation',
    label: '显示手法',
    bottomHelpMessage: '',
    component: 'Switch',
  },
  {
    field: 'display.showShareStack',
    label: '显示输出占比条',
    bottomHelpMessage: '横向彩色堆叠条',
    component: 'Switch',
  },
  {
    field: 'display.showMembers',
    label: '显示角色卡',
    bottomHelpMessage: '头像 / 武器 / 轴总伤 / 占比',
    component: 'Switch',
  },
  {
    field: 'display.showAbilityRows',
    label: '显示招式伤害明细',
    bottomHelpMessage: '关闭后不再列「每招 单次/次数/合计」，卡片会短很多',
    component: 'Switch',
  },
  {
    field: 'display.showHitLog',
    label: '显示逐击伤害',
    bottomHelpMessage: 'gcsim 单次取样得到的每一击明细',
    component: 'Switch',
  },
  {
    field: 'display.hitLogWithBuffs',
    label: '逐击显示生效增益',
    bottomHelpMessage: '每击下方标注乘区（倍率/增伤/暴击/防御/抗性/反应）与该击生效的 buff',
    component: 'Switch',
  },
  {
    field: 'display.hitLogSort',
    label: '逐击排序方式',
    bottomHelpMessage: 'time = 按时间（推荐，能看轴内节奏）；damage = 按伤害降序',
    component: 'Select',
    componentProps: {
      options: [
        { label: '按时间', value: 'time' },
        { label: '按伤害降序', value: 'damage' },
      ],
    },
  },
  {
    field: 'display.hitLogLimit',
    label: '逐击显示条数',
    bottomHelpMessage: '太多会让卡片过长，默认 40',
    component: 'InputNumber',
    componentProps: { min: 5, max: 500, step: 5 },
  },
  {
    field: 'display.showTimeline',
    label: '显示伤害时间分布',
    bottomHelpMessage: '每 0.5s 一段的柱状图',
    component: 'Switch',
  },
  {
    field: 'display.showHistogram',
    label: '显示 DPS 分布直方图',
    bottomHelpMessage: '多次模拟的 DPS 直方图',
    component: 'Switch',
  },
  {
    field: 'display.showSources',
    label: '显示伤害来源排行',
    bottomHelpMessage: '',
    component: 'Switch',
  },
  {
    field: 'display.showStellarStacks',
    label: '显示星超导叠层',
    bottomHelpMessage: '队伍里有星超导反应时，在手法下方显示极星辉域峰值/均值层数与反应倍率',
    component: 'Switch',
  },

  { component: 'SOFT_GROUP_BEGIN', label: 'AI 手法生成（搜索 + 校验）' },
  {
    field: 'ai.enabled',
    label: '启用 AI 手法生成',
    bottomHelpMessage: '指令：#队伍伤害 雷电将军,行秋,香菱,班尼特 生成手法（需要下面的 key）',
    component: 'Switch',
  },
  {
    field: 'ai.tavilyKeys',
    label: 'Tavily API Keys',
    bottomHelpMessage: '每行一个，用满自动换下一个。申请：tavily.com',
    component: 'GTags',
    componentProps: { allowAdd: true, allowDel: true, valueIsNumber: false },
  },
  {
    field: 'ai.tavilyDepth',
    label: '搜索深度',
    bottomHelpMessage: 'advanced 更准但消耗更多额度；basic 便宜',
    component: 'Select',
    componentProps: {
      options: [
        { label: 'advanced（推荐）', value: 'advanced' },
        { label: 'basic（省额度）', value: 'basic' },
      ],
    },
  },
  {
    field: 'ai.llmUrl',
    label: 'LLM 接口地址',
    bottomHelpMessage: 'OpenAI 兼容的 /v1/chat/completions 端点',
    component: 'Input',
    componentProps: { placeholder: 'https://.../v1/chat/completions' },
  },
  {
    field: 'ai.llmKey',
    label: 'LLM API Key',
    bottomHelpMessage: '不带 Bearer 前缀，直接填 sk- 开头那串',
    component: 'Input',
    componentProps: { placeholder: 'sk-...' },
  },
  {
    field: 'ai.llmModel',
    label: 'LLM 模型名',
    bottomHelpMessage: '',
    component: 'Input',
    componentProps: { placeholder: 'deepseek-v4.1-flash' },
  },
  {
    field: 'ai.repairs',
    label: '校验失败自动修几次',
    bottomHelpMessage: '生成的脚本跑不通时，把报错回灌给模型重写。0 = 不重试',
    component: 'InputNumber',
    componentProps: { min: 0, max: 5, step: 1 },
  },
  {
    field: 'ai.duration',
    label: '固定轴长（秒）',
    bottomHelpMessage: '0 = 由模型决定 / 自动推算',
    component: 'InputNumber',
    componentProps: { min: 0, max: 180, step: 1 },
  },
  {
    field: 'ai.hint',
    label: '额外提示词',
    bottomHelpMessage: '会附加给模型，例如「只要一轮循环」「优先保蒸发」',
    component: 'Input',
    componentProps: { placeholder: '可留空' },
  },

  { component: 'SOFT_GROUP_BEGIN', label: 'AI 面板评价（#角色评价）' },
  {
    field: 'rate.enabled',
    label: '启用 AI 面板评价',
    bottomHelpMessage: '关闭后 #角色评价 不再接管',
    component: 'Switch',
  },
  {
    field: 'rate.llmUrl',
    label: '接口地址',
    bottomHelpMessage: 'OpenAI 兼容的 chat/completions 完整地址',
    component: 'Input',
    componentProps: { placeholder: 'https://xxx/v1/chat/completions' },
  },
  {
    field: 'rate.llmKey',
    label: '接口 Key',
    bottomHelpMessage: '也可用环境变量 MIAO_RATE_LLM_KEY 临时覆盖',
    component: 'InputPassword',
  },
  {
    field: 'rate.llmModel',
    label: '模型名',
    component: 'Input',
    componentProps: { placeholder: 'deepseek-v4.1-flash' },
  },
  {
    field: 'rate.llmTimeoutSec',
    label: '接口超时（秒）',
    bottomHelpMessage: '长点评 + 模拟数据体量较大，建议 ≥180',
    component: 'InputNumber',
    componentProps: { min: 30, max: 600, step: 10 },
  },
  {
    field: 'rate.cooldown',
    label: '同用户冷却（秒）',
    bottomHelpMessage: '防止连续刷评价消耗额度',
    component: 'InputNumber',
    componentProps: { min: 0, max: 600, step: 5 },
  },
  {
    field: 'rate.tavilyKeys',
    label: 'Tavily Key（武器候选搜索）',
    bottomHelpMessage: '留空则只用内置推荐表/本武器类型默认；多个 key 轮换使用',
    component: 'GTags',
    componentProps: { allowAdd: true, allowDel: true },
  },
  {
    field: 'rate.tavilyDepth',
    label: '搜索深度',
    component: 'Select',
    componentProps: {
      options: [
        { label: 'basic（快、省额度）', value: 'basic' },
        { label: 'advanced（更准）', value: 'advanced' },
      ],
    },
  },
]

export function supportGuoba () {
  return {
    pluginInfo: {
      name: 'team-damage',
      title: '队伍伤害·本地计算',
      author: '@duci0007',
      authorLink: '',
      link: '',
      isV3: true,
      isV2: false,
      description: '原神队伍伤害本地计算：gcsim 真状态机模拟 + miao 真实面板，不依赖任何小程序接口',
      // 本插件没有 resources/icon.png，不要传 iconPath（指向缺失文件会让锅巴面板图标 404）
    },
    configInfo: {
      schemas,
      getConfigData () {
        return readConfig()
      },
      setConfigData (data, { Result }) {
        const old = readConfig()
        const cfg = structuredClone(old)
        for (const [key, val] of Object.entries(data || {})) {
          const parts = key.split('.')
          if (parts.length === 2) {
            cfg[parts[0]] = cfg[parts[0]] || {}
            cfg[parts[0]][parts[1]] = val
          } else {
            cfg[key] = val
          }
        }
        writeConfig(cfg)
        // 不 await：不同 Guoba 版本对 setConfigData 是否 await 不一致，
        // 保持同步返回 Result 最稳；热重载在同 tick 后自行完成（失败仅告警）。
        reloadRuntimeConfig()
        return Result.ok({}, '保存成功')
      },
    },
  }
}

export default { supportGuoba, readConfig, writeConfig, DEFAULT_CONFIG }
