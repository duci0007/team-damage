/**
 * Guoba（锅巴）配置面板适配
 *
 * 让用户能在锅巴网页里改本插件的配置，不用手改代码。
 * 配置持久化到 plugins/team-damage/config/config.json。
 *
 * 接入方式：Guoba-Plugin 会自动扫描 plugins/ 下的 guoba.support.js，
 * 读取 supportGuoba() 返回的 pluginInfo + configInfo。
 */
import { DEFAULT_CONFIG } from './model/defaults.js'
import { bounds, readConfig, readRawConfig, writeConfig } from './model/plugin-config.js'
export { DEFAULT_CONFIG, readConfig, writeConfig }

const schemas = [
  { component: 'SOFT_GROUP_BEGIN', label: '基础设置' },
  {
    field: 'enabled',
    label: '启用插件',
    bottomHelpMessage: '关闭后不再接管本插件指令，完整用法见 #队伍伤害帮助',
    component: 'Switch',
  },
  {
    field: 'priority',
    label: '指令优先级',
    bottomHelpMessage: '数值越小越优先。默认 -200（xhh-TL 默认 -98，比它优先；改完需重启 Yunzai 生效）',
    component: 'InputNumber',
    componentProps: { step: 10 },
  },
  {
    field: 'defaultEnemyLv',
    label: '默认敌人等级',
    bottomHelpMessage: '优先使用喵喵用户的敌人等级配置，未设置时用此项。',
    component: 'InputNumber',
    componentProps: { step: 1 },
  },

  { field: 'maxMembers', label: '单队人数上限', component: 'InputNumber',
    bottomHelpMessage: '队伍伤害等指令的面板读取上限，自动推荐固定搜索四人队。' },

  { component: 'SOFT_GROUP_BEGIN', label: '整轴计算（#队伍伤害）' },
  {
    field: 'axis.engine',
    label: '计算引擎',
    bottomHelpMessage: '自动：gcsim 失败时标明原因并使用本地近似；强制 gcsim：失败只显示原因，不切换到 miao；强制 miao：只用本地近似。',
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
    bottomHelpMessage: '整轴和推荐队伍复验次数；月反应队接近时可加跑至 1000 次。',
    component: 'InputNumber',
    componentProps: { step: 50 },
  },
  {
    field: 'axis.duration',
    label: '轴长（秒）',
    bottomHelpMessage: '0 = 自动（按手法/主C站场窗口）。填 >0 则强制该轴长',
    component: 'InputNumber',
    componentProps: { step: 1 },
  },
  {
    field: 'axis.startEnergy',
    label: '开局能量',
    bottomHelpMessage: '-1 = gcsim 默认（满能量）。0 = 从零能量开始攒',
    component: 'InputNumber',
    componentProps: { step: 1 },
  },
  { field: 'axis.extraEnergy', label: '额外回能掉落', component: 'Switch',
    bottomHelpMessage: '默认关闭，能量0只设置开局。开启后每 120~180 帧额外掉落 1 个能量球；直接指定的脚本若自带掉落，优先用脚本值。' },
  { field: 'axis.enemyResPct', label: '敌人基础抗性（%）', component: 'InputNumber',
    bottomHelpMessage: 'gcsim 单体木桩和本地时序共用，默认 10。' },
  { field: 'axis.swapDelay', label: '切人延迟（帧）', component: 'InputNumber' },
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
  {
    field: 'axis.useKqm',
    label: '社区手法',
    bottomHelpMessage: '默认关闭：只用本地排轴 + config/scripts 同队脚本。开启后额外查社区手法；指令里可用「社区」/「本地排轴」临时切换',
    component: 'Switch',
  },

  { component: 'SOFT_GROUP_BEGIN', label: '队伍推荐' },
  { field: 'recommend.budget', label: '普通搜索队数上限', component: 'InputNumber' },
  { field: 'recommend.deepBudget', label: '深搜队数上限', component: 'InputNumber',
    bottomHelpMessage: '深搜从普通搜索继续，生效值不低于普通搜索上限。' },

  { component: 'SOFT_GROUP_BEGIN', label: 'gcsim 引擎' },
  {
    field: 'gcsim.backend',
    label: '引擎后端',
    bottomHelpMessage: '仅在使用 gcsim 时生效。自动先用原生程序，失败再试 WASM；强制只用指定后端。角色支持取决于本机版本。',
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
    bottomHelpMessage: '缺少可用引擎时后台下载原生程序；强制 WASM 需自行安装 bin/main.wasm。',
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
    componentProps: { step: 30 },
  },
  { field: 'gcsim.downloadTimeoutSec', label: '每个下载源超时（秒）', component: 'InputNumber' },
  { field: 'gcsim.retrySec', label: '下载失败重试间隔（秒）', component: 'InputNumber',
    bottomHelpMessage: '冷却结束后由下次计算请求触发重试。' },

  { component: 'SOFT_GROUP_BEGIN', label: '本地机制库（回退路径）' },
  {
    field: 'dummyEnemyFullHp',
    label: '敌人始终满血',
    bottomHelpMessage: '木桩/测试口径：开启后不计「敌人生命值低于X%」类条件增益（如狼的末路残血加攻）',
    component: 'Switch',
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
  { field: 'ai.tavilyTopic', label: '搜索主题', component: 'Input', componentProps: { placeholder: 'general' } },
  { field: 'ai.llmTimeout', label: '手法模型超时（毫秒）', component: 'InputNumber' },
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
    bottomHelpMessage: '不带 Bearer 前缀，直接填密钥',
    component: 'InputPassword',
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
    componentProps: { step: 1 },
  },
  {
    field: 'ai.duration',
    label: '固定轴长（秒）',
    bottomHelpMessage: '0 = 由模型决定 / 自动推算',
    component: 'InputNumber',
    componentProps: { step: 1 },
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
    componentProps: { step: 10 },
  },
  {
    field: 'rate.cooldown',
    label: '同用户冷却（秒）',
    bottomHelpMessage: '防止连续刷评价消耗额度',
    component: 'InputNumber',
    componentProps: { step: 5 },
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

for (const row of schemas) {
  if (row.component !== 'InputNumber') continue
  const [min, max] = bounds[row.field]
  row.componentProps = { ...row.componentProps, min, max }
}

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
        const cfg = readRawConfig()
        for (const [key, val] of Object.entries(data || {})) {
          const parts = key.split('.')
          if (parts.length > 2 || !Object.hasOwn(DEFAULT_CONFIG, parts[0])) continue
          const [section, field] = parts
          const sectionDefaults = DEFAULT_CONFIG[section]
          if (typeof sectionDefaults !== 'object') {
            if (parts.length === 1) cfg[key] = val
            continue
          }
          if (parts.length === 2 && !Object.hasOwn(sectionDefaults, field)) continue
          const values = parts.length === 2 ? { [field]: val } : val
          if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('配置组格式错误：' + section)
          if (!cfg[section] || typeof cfg[section] !== 'object' || Array.isArray(cfg[section])) cfg[section] = {}
          for (const [name, value] of Object.entries(values)) {
            if (Object.hasOwn(sectionDefaults, name)) cfg[section][name] = value
          }
        }
        writeConfig(cfg)
        return Result.ok({}, '保存成功')
      },
    },
  }
}

export default { supportGuoba, readConfig, writeConfig, DEFAULT_CONFIG }
