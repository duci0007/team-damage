/**
 * 角色默认手法库（per-character default rotation）
 *
 * 用途：按「每个角色的默认手法」自动拼轴（出场序由排列搜索实跑挑选）。
 *
 * ── 设计 ─────────────────────────────────────────────────
 * 每个角色一条默认手法，描述「他在队伍里该做什么」：
 *   open    开场动作（如班尼特 EQ、砂糖 E）
 *   loop    循环动作（默认空 = 只放一次）
 *   burst   是否放大招（'start' | 'end' | 'none'）
 *   role    定位（决定插入顺序）
 *
 * 时序：按 role 排序展开 → 每步消耗 gcsim 帧数据的动作时长 → 得到带时间戳的动作序列。
 *
 * 队伍增益由 gcsim 按实际施放和命中时刻结算。
 */

/**
 * 定位权重：越小越先出场
 *
 * 为什么 support 内部还要再分先后：同档角色如果按输入顺序排，
 * 同一支队伍换个输入顺序就会算出不同结果（实测 DPS 差 6%）。
 * 因此同级内用下面的 `order` 显式排序；没写 order 的按 hold 倒序。
 */
export const ROLE_ORDER = { support: 0, sustain: 1, sub: 2, dps: 3 }

/**
 * 同 role 内的出场顺序（越小越先）。
 *
 * 原则：
 *   ① 纯加攻/加伤拐先上（班尼特、九条、申鹤），让后面所有人的增益都吃到
 *   ② 减抗类后上（希诺宁、茜特菈莉、珐露珊），因为减抗要对齐主 C 输出窗口
 *   ③ 需要「先有元素附着」才生效的（茜特菈莉要冻结/融化）排在同档最后
 */
export const ROLE_TIEBREAK = {
  // support
  班尼特: 10, 九条裟罗: 11, 申鹤: 12, 云堇: 13, 五郎: 14, 闲云: 15,
  纳西妲: 20, 砂糖: 21, 枫原万叶: 22, 莫娜: 23, 芙宁娜: 24, 妮露: 25,
  夏沃蕾: 30, 卡齐娜: 31, 伊安珊: 32, 达妮卡: 33,
  希诺宁: 40, 珐露珊: 41, 茜特菈莉: 45,   // 减抗/易伤类，靠后
  尼可: 50,                                // E 领域 20s，最后上也能覆盖
  // sustain
  钟离: 10, 迪奥娜: 11, 莱依拉: 12,
  // sub（后台副 C）：持续长的先挂
  阿贝多: 10, 甘雨: 11, 夜兰: 12, 行秋: 13, 香菱: 14, 北斗: 15,
  哥伦比娅: 20, 伊涅芙: 21, 爱可菲: 22, 千织: 23,
  八重神子: 30, 菲谢尔: 31, 伊安珊副C: 32,
  奥黛塔: 40, 阿罗夏: 41, 罗莎莉亚: 42, 凯亚: 43, 重云: 44,
  迪希雅: 45, 欧洛伦: 46,
}

/** 带治疗/回血的角色：芙宁娜在有他们的队伍里要排在他们前面开 Q 叠气氛值 */
export const HEALERS = new Set([
  '芭芭拉', '七七', '琴', '迪奥娜', '白术', '夏洛蒂', '希格雯', '多莉', '早柚', '瑶瑶',
  '雅珂达', '梦见月瑞希', '沃雅妮莎', '米卡', '莉奈娅', '久岐忍', '珊瑚宫心海',
])

/** 锁面板技能角色：Q/E 在释放瞬间快照，必须排在辅助上完 buff 之后 */
export const SNAPSHOT_CHARS = new Set([
  '香菱', '北斗', '甘雨', '菲谢尔', '罗莎莉亚', '凯亚', '重云', '阿贝多', '迪希雅', '千织', '爱可菲',
])
// 行秋雨帘剑在每次剑雨生成时重新取面板，不是施放Q时锁定全程；参见引擎xingqiu/burst.go。

export function isHealer (charName) {
  return HEALERS.has(charName)
}

export function isSnapshotChar (charName) {
  return SNAPSHOT_CHARS.has(charName)
}

/**
 * 角色默认手法。
 * open/loop 用动作名（E/Q/重击/普攻），逗号分隔。
 * hold: 该角色「脱手/站场窗口」持续秒数（排轴与轴长用）
 * pre:  true = 开场先手（在所有人之前放，如雷神 E 的 25 秒脱手增伤）
 */
export const CHAR_ROTATIONS = {
  // ── 攻击拐（先手上 buff）──
  达妮卡: {
    role: 'sub', starReaction: true, open: 'E,Q', loop: '', burst: 'start', hold: 25,
    note: '后台副C：E 放锚点 → Q，不站场打锚击/荡除之志。锚点由前台角色冰/雷命中触发协同攻击并积攒涤尘的心意；满 100 后切她入场触发护持之志（皇家护卫）再放 Q，提供全队攻击加成。若队内没有其他主C，长轴仍保留前台锚击→荡除之志循环。',
  },
  米提亚: {
    role: 'dps', starReaction: true, pre: true, preOpen: 'E长按[hold=1]', open: '重击,Q,重击', loop: '', burst: 'none', hold: 12,
    note: '先手长按 E 开过载炉心（25 秒，全队星超导反应每 1.5 秒生成递变信标）→ 队友上 buff 顺便攒信标 → 米提亚入场重击（递变聚爆消耗信标）→ Q（补 3 枚信标）→ 重击。不是普通 E/Q，必须打特殊重击。',
  },
  瓦列里: {
    role: 'sub', open: 'E,普攻,Q', loop: '', burst: 'start', hold: 12,
    note: 'E 获得 40 点冲击势能 → 紧接着普攻转为特殊重击「臼炮直射·抵近轰击」（消耗势能、发放 15 层攻斥指令）→ Q 雷霰急袭弹幕。',
  },
  班尼特: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 12, note: 'E 起手接 Q，Q 领域 12 秒给场上加攻' },
  九条裟罗: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 6, note: 'E 加攻 6 秒' },
  申鹤: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 15 },
  云堇: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 12 },
  五郎: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 10 },
  珐露珊: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 12 },
  砂糖: { role: 'support', open: 'E,Q', loop: 'E', burst: 'start', hold: 8, skipBurstInStarTeam: true, note: 'E 给全队精通 8 秒；Q 6 秒风场。星/月反应队里星反应直伤不吃元素增伤（Q 的 6 命增伤无效），自动改为只 E 不开 Q' },
  枫原万叶: { role: 'support', open: 'E,Q', loop: 'E', burst: 'start', hold: 8 },
  莫娜: { role: 'support', open: 'Q,E', loop: '', burst: 'start', hold: 5, note: 'Q 星异 5 秒（泡影 8 秒）' },
  纳西妲: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 15 },
  钟离: { role: 'sustain', open: 'E', loop: '', burst: 'none', hold: 20, note: 'E 护盾 20 秒，减抗 20' },
  迪奥娜: { role: 'sustain', open: 'E,Q', loop: '', burst: 'start', hold: 12 },
  莱依拉: { role: 'sustain', open: 'E', loop: '', burst: 'none', hold: 12 },
  白术: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 15, note: 'E 护盾 + Q 领域薄盾/治疗 15 秒' },
  芭芭拉: { role: 'sustain', open: 'E,Q', loop: '', burst: 'start', hold: 15, note: 'E 水环 15 秒回血挂水；Q 全队治疗' },
  夏洛蒂: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 6, note: 'E 标记治疗；Q 范围冰伤 + 持续治疗' },
  希格雯: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 18, note: 'E 弹跳泡泡持续治疗/水伤；Q 大范围水伤 + 治疗' },
  琴: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 10, note: 'Q 蒲公英领域 10 秒全队治疗 + 持续回血' },
  七七: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 15, note: 'E 鬼差 15 秒治疗/冰伤；Q 标记攻击回血 15 秒' },
  多莉: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 12, note: 'Q 神灯 12 秒治疗 + 回能' },
  早柚: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 12, note: 'Q 不倒貉貉 12 秒治疗/风伤' },
  瑶瑶: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 10, note: 'E 月桂 10 秒投萝卜治疗/挂草；Q 强化回血' },
  雅珂达: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 12, note: 'Q 领域 12 秒治疗 + 精通加成' },
  塔利雅: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 12, note: 'Q 圣眷护盾 12 秒；普攻叠注视层数补盾' },
  托马: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 15, note: 'E 护盾 + Q 大铠 15 秒（普攻刷新护盾）' },
  辛焱: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 12, note: 'E 火盾 12 秒（按防御力生成，3 级盾持续挂火）' },
  梦见月瑞希: { role: 'sustain', open: 'E,Q', loop: '', burst: 'start', hold: 12, note: 'E 梦浮结界 5 秒治疗/牵引；Q 12 秒持续治疗 + 扩散增伤' },
  希诺宁: { role: 'support', open: 'E,普攻,普攻,Q', loop: '', burst: 'start', hold: 15, note: '至少两枚转化采样时，E 后两次命中激活采样减抗' },
  茜特菈莉: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 12, note: '减抗（需冻结/融化）' },
  夏沃蕾: { role: 'support', open: 'E,Q', loop: 'E', burst: 'start', hold: 12 },
  芙宁娜: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 18, note: 'Q 气氛值增伤' },
  妮露: { role: 'support', open: 'E', loop: '', burst: 'none', hold: 30 },
  闲云: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 16 },
  卡齐娜: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 12 },
  温迪: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 8, note: 'Q 风眼聚怪 ~8 秒，结束回全队 15 能量' },
  杜林: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 20, note: '点 E 后直接 Q 走白龙形态：20 秒火/草反应减抗 + 增伤领域' },
  菈乌玛: { role: 'support', starReaction: true, open: 'E,Q', loop: '', burst: 'start', hold: 15, note: 'E 领域 15 秒挂草并降草/水抗，绽放转月绽放；Q 增伤 15 秒' },
  沃雅妮莎: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 16, note: 'E 角笛 16 秒全队增益 + 回血；Q 降水/冰/风抗' },
  米卡: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 12, note: 'E 攻速 12 秒；Q 领域物伤加成 + 治疗' },
  蓝砚: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 12, note: '点 E 护盾 12.5 秒（可染色扩散），四命护盾期间全队 +60 精通' },
  叶洛亚: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 20, note: 'Q 领域 20 秒把精通转岩伤/月结晶增伤' },
  莉奈娅: { role: 'support', starReaction: true, open: 'E×4,Q', loop: '', burst: 'start', hold: 25, note: 'E×4 连按打出「百万吨压碎」并召露米 25 秒，Q 治疗 + 减岩抗' },
  坎蒂丝: { role: 'support', open: 'E,Q', loop: '', burst: 'start', hold: 9, note: 'Q 9 秒普攻水附魔 + 水伤加成（按生命值）' },

  // ── 后台副 C（挂上脱手技能）──
  香菱: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 14, note: 'Q 旋火轮 14 秒，锁面板' },
  行秋: { role: 'sub', open: 'E,Q,E', loop: '', burst: 'start', hold: 15, note: 'E 起手挂剑雨 → Q → 尾 E（祭礼刷新 E，产球留给下一轮）；Q 剑雨 15 秒，锁面板' },
  北斗: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 15, note: 'Q 斫雷 15 秒，锁面板' },
  菲谢尔: { role: 'sub', open: 'E', loop: 'E', burst: 'start', hold: 10, note: 'E 奥兹 10 秒，锁面板' },
  八重神子: { role: 'sub', open: 'E,E,E', loop: '', burst: 'start', hold: 14, note: '三 E 杀生樱' },
  夜兰: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 15, note: 'Q 玄掷玲珑 15 秒' },
  甘雨: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 15, note: 'Q 冰灵珠 15 秒，锁面板' },
  罗莎莉亚: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 12 },
  凯亚: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 8, note: 'Q 锁面板' },
  重云: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 12 },
  迪希雅: { role: 'sub', open: 'E', loop: 'E', burst: 'none', hold: 12 },
  阿贝多: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 30 },
  千织: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 17 },
  爱可菲: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 20 },
  伊涅芙: { role: 'sub', starReaction: true, open: 'E,Q', loop: 'E', burst: 'start', hold: 20 },
  哥伦比娅: { role: 'sub', starReaction: true, open: 'E,Q', loop: 'E', burst: 'start', hold: 25 },
  伊安珊: { role: 'sub', open: 'E,普攻,Q', loop: '', burst: 'start', hold: 12 },
  欧洛伦: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 15 },
  爱诺: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 14, note: 'E 后 Q 启动后台水弹 14 秒（Q 期间持续挂水）' },
  丽莎: { role: 'sub', open: 'E长按[hold=1],Q', loop: '', burst: 'start', hold: 15, note: '长按 E 引爆导电层，Q 蔷薇雷光 15 秒脱手落雷 + 减防' },
  琳妮特: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 12, note: 'Q 大黑猫 12 秒嘲讽 + 染色吹风' },
  久岐忍: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 15, note: 'E 雷轮 12 秒（2命 15 秒）脱手治疗 + 挂雷' },
  柯莱: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 6, note: 'Q 花冠草域 6 秒脱手挂草' },
  布伦妮: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 12, note: 'Q 诱巫饵铃 12 秒跟随场上角色后台风伤' },
  艾梅莉埃: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 22, note: 'E 柔灯之匣 22 秒脱手草伤（燃烧升二阶）；Q 强化匣子' },
  安柏: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 8, note: 'E 兔兔伯爵脱手嘲讽 8 秒；Q 箭雨 2 秒（蓄力瞄准流需改主C）' },

  // ── 站场主 C ──
  安娜丝塔夏: {
    role: 'dps', starReaction: true, open: 'E长按[hold=1],普攻×5,Q,普攻×5,E×3', loop: '', burst: 'none', hold: 0,
    note: '星超导站场：长 E 进荣耀，Q 后普攻解封；自动长轴比较裁灭连按、穿插普攻与提前切人，六命另计额外裁灭。',
  },
  桑多涅: { role: 'dps', starReaction: true, open: '普攻,重击[frames=181],E,重击[frames=181],Q', loop: '重击[frames=181],E', burst: 'end', hold: 10, note: '按帧结束重击；自动长轴会按命座复验两段时长，实际光束和过载由引擎结算' },
  奥黛塔: { role: 'sub', starReaction: true, open: 'E,Q,E', loop: '', burst: 'start', hold: 20, note: 'E Q E（破晓终奏）' },
  阿罗夏: { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 14 },
  尼可: { role: 'support', open: 'E', loop: '', burst: 'none', hold: 20, note: 'E 虚己之赐 20 秒；不开 Q' },
  胡桃: { role: 'dps', open: 'E', loop: '重击,跳', burst: 'end', hold: 9, note: 'E 后 A重跳循环 9 秒（跳打断重击后摇；重击前 attack 由翻译层自动补）' },
  宵宫: { role: 'dps', open: 'E', loop: '普攻', burst: 'none', hold: 10 },
  那维莱特: { role: 'dps', open: 'E,Q', loop: '重击', burst: 'start', hold: 0 },
  // 雷电将军：E 是 25 秒脱手（全队 Q 增伤 + 协同攻击），必须最先手放；
  //   站场是梦想一心 7 秒内的「4A重3A」= 4普攻 + 1重击 + 3普攻 = 8 次攻击。
  雷电将军: {
    role: 'dps', pre: true,
    open: 'E',                       // 先手 E（25s 脱手）
    preOpen: 'E',                    // 在全员之前放
    burstOpen: 'Q',                  // 自己的 Q
    loop: '普攻,普攻,普攻,普攻,重击,普攻,普攻,普攻',
    burst: 'start', hold: 7,
    note: 'E 先手挂雷（25s）→ Q → 梦想一心 7 秒 4A重3A',
  },
  神里绫华: { role: 'dps', open: 'E,Q', loop: '重击', burst: 'start', hold: 0 },
  菲林斯: { role: 'dps', starReaction: true, open: 'E,E,Q', loop: '重击', burst: 'start', hold: 10, note: 'E 进状态 → E 枪暴 → Q 雷震交响' },
  莱欧斯利: { role: 'dps', open: 'E', loop: '重击', burst: 'start', hold: 0 },
  克洛琳德: { role: 'dps', open: 'E', loop: '普攻', burst: 'start', hold: 0 },
  阿蕾奇诺: { role: 'dps', open: 'E', loop: '普攻', burst: 'end', hold: 0 },
  // 死生之炉基础持续 7 秒；逐帧状态、卡肉和夜魂消耗由 gcsim 判定。
  玛薇卡: {
    role: 'dps', open: 'E,Q', loop: '重击', burst: 'start', hold: 7,
    note: 'E → Q 进入死生之炉 → 重击站场 7 秒（冲撞重击需要贴身）',
  },
  恰斯卡: { role: 'dps', open: 'E', loop: '瞄准', burst: 'start', hold: 0 },
  瓦雷莎: { role: 'dps', open: 'E', loop: '普攻', burst: 'start', hold: 0 },
  基尼奇: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 0 },
  玛拉妮: { role: 'dps', open: 'E', loop: '普攻', burst: 'start', hold: 0 },
  流浪者: { role: 'dps', open: 'E', loop: '普攻', burst: 'end', hold: 10 },
  魈: { role: 'dps', open: 'E,E,Q', loop: '跳,下落', burst: 'start', hold: 15, note: 'Q 15s 窗口；gcsim 要求每次 low_plunge 前必须紧邻 jump（不能连 plunge）' },
  赛诺: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 10 },
  提纳里: { role: 'dps', open: 'E,Q', loop: '瞄准', burst: 'start', hold: 0 },
  刻晴: { role: 'dps', open: 'E,E,Q', loop: '重击', burst: 'start', hold: 0 },
  迪卢克: { role: 'dps', open: 'E,E,E,Q', loop: '普攻', burst: 'start', hold: 0 },
  优菈: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 7 },
  达达利亚: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 0 },
  娜维娅: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 0 },
  丝柯克: { role: 'dps', open: 'E,Q', loop: '重击', burst: 'start', hold: 0 },
  艾尔海森: { role: 'dps', open: 'Q,E', loop: '重击', burst: 'start', hold: 10, note: 'Q 补光镜 → E 突进 → 重击站场 10 秒（镜数提升追击伤害）' },
  神里绫人: { role: 'dps', open: 'Q,E', loop: '普攻', burst: 'start', hold: 6, note: 'E 瞬水剑 6 秒普攻连斩；Q 水阵 18 秒' },
  可莉: { role: 'dps', open: 'E,Q', loop: '重击', burst: 'start', hold: 10, note: 'E 炸弹 → Q 轰轰火花 10 秒 → 重击站场' },
  林尼: { role: 'dps', open: 'E,Q', loop: '瞄准', burst: 'start', hold: 0, note: '蓄力瞄准射击叠层；E 引爆怪猫' },
  荒泷一斗: { role: 'dps', open: 'E,普攻,重击', loop: '普攻,重击', burst: 'start', hold: 11, note: 'Q 鬼王 11 秒；重击需普攻交替（gcsim 禁止连打 Saichi Slash）' },
  烟绯: { role: 'dps', open: 'E,Q', loop: '重击', burst: 'start', hold: 15, note: 'E/Q 产丹火印 → 重击消耗站场 15 秒' },
  凝光: { role: 'dps', open: 'E,Q', loop: '重击', burst: 'start', hold: 0, note: 'E 璇玑屏 → Q 宝石 → 重击站场' },
  雷泽: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 15, note: 'Q 雷狼 15 秒普攻雷伤' },
  赛索斯: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 8, note: 'E 强化蓄力 → Q 8 秒普攻；Q 状态内禁止瞄准（gcsim），故用普攻' },
  法尔伽: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 12, note: 'E 狂飙突进 12 秒站场普攻（强化战技/重击穿插）；Q 苍噬' },
  洛恩: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 13, note: 'E 奇谋 13 秒冰附魔普攻（每 4 次普攻触发特殊战技）' },
  薇斯纳: { role: 'dps', starReaction: true, open: 'E,Q', loop: '普攻', burst: 'start', hold: 15, note: 'E 巡风列装 15 秒风伤普攻 + 剑气翔风剑' },
  奈芙尔: { role: 'dps', starReaction: true, open: 'E,Q', loop: '重击', burst: 'start', hold: 9, note: 'E 影舞 9 秒，持草露重击转幻戏' },
  兹白: { role: 'dps', starReaction: true, open: 'E,Q', loop: '普攻', burst: 'start', hold: 15, note: 'E 附魔 15 秒普攻（浮光≥70 再按 E 灵驹飞踏）；Q 补伤' },
  菲米尼: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 10, note: 'E 叠层 → 普攻叠 4 层后 E 引爆；Q 10 秒加快叠层' },
  鹿野院平藏: { role: 'dps', open: 'E长按[hold=1],Q', loop: '普攻,重击', burst: 'start', hold: 0, note: '长按 E 满层勠心拳；重击需先普攻（gcsim 平藏重击限制）' },
  嘉明: { role: 'dps', open: 'E,Q', loop: 'E,下落', burst: 'start', hold: 12, note: 'Q 12 秒龙舞；每轮 E 后接下落（gcsim 必须 skill 紧接 low_plunge 同块）' },
  卡维: { role: 'dps', open: 'E,Q', loop: '普攻', burst: 'start', hold: 12, note: 'Q 领域 12 秒普攻草伤（gcsim 卡维无重击）' },
  诺艾尔: { role: 'sustain', driver: true, open: 'E,Q', loop: '重击', burst: 'start', hold: 15, note: 'E 护盾 + Q 15 秒岩附魔；队内无主 C 时六命站场重击输出，有主 C 时当盾奶' },
  珊瑚宫心海: { role: 'sustain', driver: true, open: 'E,Q', loop: '普攻', burst: 'start', hold: 10, note: 'E 水母挂水治疗；Q 10 秒站场普攻；队内无主 C 时当驾驶员' },
  埃洛伊: { role: 'sub', driver: true, open: 'E,Q', loop: '普攻', burst: 'start', hold: 10, note: 'E 冰炸弹进 coil → 普攻速射；队内无主 C 时站场驾驶员' },
  安柏: { role: 'sub', driver: true, open: 'E,Q', loop: '瞄准', burst: 'start', hold: 0, note: 'E 兔兔伯爵脱手嘲讽；Q 箭雨；队内无主 C 时瞄准站场' },
  伊法: { role: 'sustain', open: 'E,普攻×3,Q', burst: 'start', hold: 10, note: 'E 升空进入夜魂状态 → 普攻转化疗弹；Q 镇静域' },
  绮良良: { role: 'sustain', open: 'E,Q', loop: 'E', burst: 'start', hold: 12, note: 'E 草盾 12 秒；六命护盾期间全队 12% 元素增伤' },
}

/**
 * 双形态角色：同一角色在不同队伍里可以当主C或辅助，动作逻辑完全不同。
 * 由 flexibleDpsAssignments 按「是否主C / 命座高低 / 实跑伤害」决定用哪一套。
 */
export const CHAR_MODES = {
  米提亚: {
    dps: {
      role: 'dps', starReaction: true, pre: true, preOpen: 'E长按[hold=1]', open: '重击,Q,重击', loop: '', burst: 'none', hold: 12,
      note: '主C：先手长按 E 开过载炉心 → 队友上 buff 攒信标 → 入场重击（递变聚爆）→ Q 补 3 信标 → 重击',
    },
    support: {
      role: 'sub', starReaction: true, pre: false, open: 'E短按[hold=0],Q', loop: '', burst: 'none', hold: 25,
      note: '辅助：点按 E 放稳态炉心（后台每 1.5 秒挂雷 + 每枚信标给全队 30 精通）→ Q 补信标/伤害，不打站场重击',
    },
  },
  达妮卡: {
    dps: {
      role: 'dps', starReaction: true, open: 'E,Q', loop: '普攻', burst: 'start', hold: 25,
      note: '主C：站场锚击（普攻）叠心意 → 荡除之志（Cleaner）→ Q → 继续荡除；锚点 25 秒',
    },
    support: {
      role: 'sub', starReaction: true, pre: true, preOpen: 'E', open: 'Q', loop: '', burst: 'start', hold: 25,
      note: '辅助：先手 E 放锚点，不站场；等队友触发锚点协同把心意攒满，下次切入护持之志再 Q 给全队加攻',
    },
  },
  安娜丝塔夏: {
    dps: {
      role: 'dps', starReaction: true, open: 'E长按[hold=1],普攻×5,Q,普攻×5,E×3', loop: '', burst: 'none', hold: 0,
      note: '主C：长按 E 进入荣耀→普攻×5→Q（永夜将明）→普攻×5→裁灭×3',
    },
    support: {
      role: 'sub', starReaction: true, open: 'E,Q', loop: '', burst: 'start', hold: 20,
      note: '辅助：点按 E 放王冠（后台 20 秒 + 全队暴伤）→ Q 开星辉增伤领域，不站场',
    },
  },
  雷电将军: {
    dps: {
      role: 'dps', pre: true, preOpen: 'E', open: 'E', loop: '普攻,普攻,普攻,普攻,重击,普攻,普攻,普攻', burst: 'start', hold: 7,
      note: '主C：先手 E 挂雷 → Q 梦想一心 7 秒 4A重3A',
    },
    support: {
      role: 'sub', pre: true, preOpen: 'E', open: 'E', loop: '', burst: 'none', hold: 25,
      note: '辅助：先手 E 挂雷（25 秒全队 Q 增伤 + 协同攻击），不站场',
    },
  },
}

/** 通用兜底手法（未收录角色） */
export const GENERIC_ROTATION = { role: 'sub', open: 'E,Q', loop: '', burst: 'start', hold: 10, note: '通用：E 接 Q' }

/** 动作时长下限（秒）：过滤帧数据里的异常小值 */
export const MIN_ACTION_SEC = 0.4
/** 动作时长兜底（秒）：帧数据缺失时按 0.8s 估 */
export const FALLBACK_ACTION_SEC = 0.8

/**
 * 是否「星/月反应队」：队内有能让超导/扩散/绽放转成星超导、星扩散、月反应的角色。
 * 这类队伍里星反应直伤占大头，而元素增伤对星反应直伤无效（gcsim `calcDirectReaction`
 * 明确 no DMG%，插件 dmg-core 也走 astralDirectHit 独立公式），所以纯增伤型大招
 * （如砂糖 6 命 Q 的 20% 雷伤）可以省掉、只保留功能性 E。
 */
export function isStarReactionTeam (teamNames) {
  return (teamNames || []).some(n => !!rotationOf(n).starReaction)
}

/**
 * 取角色默认手法（未收录则用兜底）。
 * 传入团队名列表时支持按队伍条件调整（如星反应队里砂糖只 E 不开 Q）。
 */
export function rotationOf (charName, teamNames = null) {
  return rotationFor(charName, teamNames)
}

/**
 * 按队伍/形态取角色手法。mode='dps'|'support' 时优先用 CHAR_MODES 的形态覆盖；
 * 星反应队里砂糖这类「纯增伤大招」自动改为只 E（skipBurstInStarTeam）。
 */
export function rotationFor (charName, teamNames = null, { mode = null } = {}) {
  const base = CHAR_ROTATIONS[charName] || GENERIC_ROTATION
  const modeDef = mode && CHAR_MODES[charName]?.[mode]
  const merged = modeDef ? { ...base, ...modeDef } : base
  if (teamNames && merged.skipBurstInStarTeam && isStarReactionTeam(teamNames)) {
    const open = String(merged.open || '').split(/[,，+]/).map(a => a.trim()).filter(a => a && !/^Q$/i.test(a)).join(',')
    return { ...merged, open, burst: 'none' }
  }
  return merged
}

/**
 * 决定队伍里「谁当主C、谁转辅助」的候选分配。
 *
 * 规则：
 *   ① 双形态角色（CHAR_MODES）既能当主C也能当辅助；
 *   ② 队伍已有固定主C（非双形态的 role=dps）时，双形态角色自动转辅助；
 *   ③ 没有固定主C、有多个双形态主C候选时：优先命座高的当主C，其余转辅助；
 *   ④ 命座相同：每个候选主C各生成一份分配，由上层实跑比较队伍 DPS 取最高。
 *
 * @returns {Array<{modes: Object, mainDps: string|null, reason: string}>}
 */
export function flexibleDpsAssignments (teamNames, { consMap = {} } = {}) {
  const names = [...(teamNames || [])]
  const flex = names.filter(n => CHAR_MODES[n]?.dps)
  const hasSupport = n => !!CHAR_MODES[n]?.support
  if (!flex.length) return [{ modes: {}, mainDps: effectiveDpsOf(names), reason: '默认定位' }]
  const fixedDps = names.filter(n => roleOf(n) === 'dps' && !CHAR_MODES[n])
  if (fixedDps.length) {
    const modes = {}
    for (const n of flex) if (hasSupport(n)) modes[n] = 'support'
    return [{ modes, mainDps: fixedDps[0], reason: `固定主C ${fixedDps[0]}；${flex.join('/')} 转辅助` }]
  }
  if (flex.length === 1) {
    const n = flex[0]
    return [{ modes: { [n]: 'dps' }, mainDps: n, reason: `${n} 主C` }]
  }
  const consOf = n => Math.max(0, Number(consMap[n]) || 0)
  const maxCons = Math.max(...flex.map(consOf))
  const top = flex.filter(n => consOf(n) === maxCons)
  const build = (main) => {
    const modes = {}
    for (const n of flex) modes[n] = n === main ? 'dps' : (hasSupport(n) ? 'support' : 'dps')
    return { modes, mainDps: main }
  }
  if (top.length === 1) {
    const main = top[0]
    return [{ ...build(main), reason: `命座优先：${main} C${maxCons} 主C，其余双形态转辅助` }]
  }
  return top.map(main => ({ ...build(main), reason: `命座相同（C${maxCons}）：比较 ${main} 主C 与其他候选主C` }))
}

/** 角色的定位（用于排轴顺序） */
export function roleOf (charName) {
  return rotationOf(charName).role || 'sub'
}

/**
 * 队伍里实际站场的主 C（含「驾驶员」兜底）。
 *
 * 正常情况取 role=dps 的唯一成员；整支队伍没有主 C 时，挑一个带 `driver: true`
 * 的角色当驾驶员（如诺艾尔/心海/埃洛伊/安柏——他们平时是盾奶/后台位，
 * 但队里没有主 C 时必须有人站场打循环，否则整队几乎 0 输出）。
 * 都拼凑不出时返回 null。
 *
 * @param {string[]} teamNames
 * @returns {string|null}
 */
export function effectiveDpsOf (teamNames) {
  const dps = (teamNames || []).find(n => roleOf(n) === 'dps')
  if (dps) return dps
  const driver = (teamNames || []).find(n => rotationOf(n).driver)
  return driver || null
}

/** 该角色在队伍里是否按站场主 C 处理（真主 C 或兜底驾驶员） */
export function isEffectiveDps (charName, teamNames) {
  return effectiveDpsOf(teamNames) === charName
}

/**
 * 动作时长（秒）——从 gcsim 帧数据取，60 帧 = 1 秒。
 *
 * 取值优先级：animation（技能动画总长，最贴近「这个动作占多久」）
 *            → cancel.Swap（可切人时机）
 *            → cancelFastest（最快取消，可能靠冲刺/跳跃，仅兜底）
 *
 * 为什么不用 cancelFastest：它可能对应冲刺/跳跃取消，实战排轴不会用；
 * 且部分角色的 cancel 表记录的是「蓄力版」时长（如班尼特 E 的 Swap=175 帧是
 * 三段蓄力的切人时机，点按版实际 42 帧 = 0.7s），animation 更稳。
 *
 * 下限保护：普攻/技能动画至少 0.4s（个别角色帧数据缺失或异常）。
 */
export function actionDuration (frames, charName, action, fallback = FALLBACK_ACTION_SEC) {
  const honor = frames?.[charName]?.actions?.honor
  if (honor && /^E长按/.test(action)) return honor.hold / 60
  // 仅内置荣耀连段用分段帧数；点按 E、弓普攻与慈爱 Q 保留原估时。
  if (honor && /^E[×xX]3$/.test(action)) return honor.doom.reduce((a, b) => a + b, 0) / 60
  // 支持动作重复写法（普攻×4 / E×3）：按单次动画乘以次数。
  // 不处理会导致 autoDur 严重低估（整轮只算一次普攻），短轴直接被 duration 截断。
  const repeated = /^(.+?)\s*[×xX]\s*(\d+)$/.exec(String(action || '').trim())
  if (repeated) {
    const count = Math.min(20, Math.max(1, Number(repeated[2])))
    return count * actionDuration(frames, charName, repeated[1], fallback)
  }
  // 「跳」是取消动作用（胡桃 A重跳 跳断重击后摇 / 魈 跳→下落），
  // gcsim 帧数据没有 jump 项。实测 gcsim：单独 jump 31 帧，但在取消链里
  // 净周期被压缩 —— 胡桃 A重 82 帧(1.367s) vs A重跳 75 帧(1.25s)；
  // 魈 跳+下落 12 轮/15s 窗口 = 1.25s/轮。这里按 0.2s 计（≈13 帧），
  // 让「重击+跳」= 1.033+0.2 ≈ 1.25s，与实测周期一致。
  if (/^跳$|^jump$/i.test(String(action || '').trim())) return 0.2
  const a = frames?.[charName]?.actions
  if (!a) return fallback
  const key = /^重击|charge/i.test(action) ? 'charge'
    : /^E(?:\b|$|长按|短按|\[)|skill/i.test(action) ? 'skill'
      : /^Q(?:\b|$|\[)|burst/i.test(action) ? 'burst'
        : /^普攻|attack/i.test(action) ? 'attack'
          : /^下落|plunge/i.test(action) ? 'plunge'
            : null
  if (!key || !a[key]) return fallback
  const d = a[key]
  const cands = [d.animation, d.cancel?.Swap, d.cancelFastest]
    .map(f => (typeof f === 'number' && f > 0 ? f / 60 : null))
    .filter(v => v != null)
  if (!cands.length) return fallback
  // 取第一个 >= 0.4s 的候选（过滤异常小值），否则取最大值；再兜底到 fallback
  const ok = cands.find(v => v >= MIN_ACTION_SEC)
  const val = ok ?? Math.max(...cands)
  return val >= MIN_ACTION_SEC ? val : fallback
}

export default { CHAR_ROTATIONS, CHAR_MODES, GENERIC_ROTATION, ROLE_ORDER, ROLE_TIEBREAK, HEALERS, SNAPSHOT_CHARS, rotationOf, rotationFor, flexibleDpsAssignments, isHealer, isSnapshotChar, roleOf, effectiveDpsOf, isEffectiveDps, isStarReactionTeam, actionDuration, buildAutoRotation, enumerateOrders }

/* ============================ 自动拼轴 ============================ */

/** 把 'E,Q' 这样的串切成动作数组 */
function splitActions (s) {
  return String(s || '').split(/[,，+]/).map(x => x.trim()).filter(Boolean)
}

/**
 * 生成排列候选序：主C（role=dps）固定末位，其余角色全排列。
 * 「拉表式」自动排手法 —— 不靠启发式规则，让仿真自己挑 DPS 最高的出场序。
 *
 * 4 人队 = 3! = 6 种；3 人队 = 2 种；主C未识别/无 dps 时退回 null（不搜索）。
 * 主C 多于 1 个时不枚举（乱枚举没有意义），返回 null。
 *
 * @returns {string[][] | null} 候选出场序数组（每个元素是完整 teamNames 排列），
 *          首个元素保证是启发式默认序，失败时上层可直接用它兜底。
 */
export function enumerateOrders (teamNames, { mainDps = null, modes = null } = {}) {
  const names = [...teamNames]
  const rotOf = n => rotationFor(n, teamNames, { mode: modes?.[n] || null })
  const roleOfT = n => rotOf(n).role || 'sub'
  const realDps = names.filter(n => roleOfT(n) === 'dps')
  // 没有形态分配时，多主C沿用旧行为不搜索；有 mainDps 时只固定该主C
  if (!mainDps && realDps.length > 1) return null
  const dpsName = mainDps || (realDps.length === 1 ? realDps[0] : effectiveDpsOf(names))
  if (!dpsName) return null
  const rest = names.filter(n => n !== dpsName)

  // 约束检查：香菱/行秋等锁面板角色必须排在所有辅助之后；芙宁娜必须在治疗之前开 Q
  const supportNames = names.filter(n => roleOfT(n) === 'support')
  const validOrder = (order) => {
    const pos = new Map(order.map((n, i) => [n, i]))
    if (names.includes('芙宁娜')) {
      const fp = pos.get('芙宁娜')
      for (const n of names) if (isHealer(n) && pos.get(n) < fp) return false
    }
    for (const n of names) {
      if (!isSnapshotChar(n)) continue
      const p = pos.get(n)
      for (const s of supportNames) if (s !== n && pos.get(s) > p) return false
    }
    return true
  }
  const sortOrder = (arr) => arr.slice().sort((a, b) => {
    if (a === '芙宁娜' && isHealer(b)) return -1
    if (b === '芙宁娜' && isHealer(a)) return 1
    if (isSnapshotChar(a) && roleOfT(b) === 'support') return 1
    if (isSnapshotChar(b) && roleOfT(a) === 'support') return -1
    const ra = a === dpsName && roleOfT(a) !== 'dps' ? ROLE_ORDER.dps : (ROLE_ORDER[roleOfT(a)] ?? 2)
    const rb = b === dpsName && roleOfT(b) !== 'dps' ? ROLE_ORDER.dps : (ROLE_ORDER[roleOfT(b)] ?? 2)
    if (ra !== rb) return ra - rb
    const ta = ROLE_TIEBREAK[a]
    const tb = ROLE_TIEBREAK[b]
    if (ta != null || tb != null) return (ta ?? 99) - (tb ?? 99)
    const ha = Number(rotOf(a).hold) || 0
    const hb = Number(rotOf(b).hold) || 0
    if (ha !== hb) return hb - ha
    return String(a).localeCompare(String(b), 'zh')
  })
  const defaultOrder = sortOrder(names)
  const out = [defaultOrder]
  const perm = (arr) => {
    if (arr.length <= 1) return [arr]
    const res = []
    for (let i = 0; i < arr.length; i++) {
      const head = arr[i]
      const tail = perm([...arr.slice(0, i), ...arr.slice(i + 1)])
      for (const t of tail) res.push([head, ...t])
    }
    return res
  }
  for (const p of perm(rest)) out.push([...p, dpsName])
  const seen = new Set()
  return out.filter(o => {
    const k = o.join('|')
    if (seen.has(k) || !validOrder(o)) return false
    seen.add(k)
    return true
  })
}

/**
 * 按角色默认手法拼出一支队伍的完整轴。
 *
 * 顺序：support → sustain → sub → dps（先上 buff，再挂脱手，最后站场）
 * 每个角色：open 动作 → burst（start 时插在 open 后 / end 时放最后）
 * 时间戳：按 gcsim 帧数据的 Swap 时长累加。
 *
 * ⚠ 轴长与主C站场（重要，实测教训）：
 *   错误做法：把轴长延长到「最长技能持续」——那只是让主C空转等脱手技能，
 *             实测同 12.2s 下总伤 53万（空转）vs 106万（主C打满），差一倍。
 *   正确做法：**主C站场时间要打满**（其 Q/状态持续期内持续输出），
 *             脱手技能在后台自然跳完。
 *   因此这里按「主C 站场窗口」而不是「最长技能持续」决定循环次数。
 *
 * @param {string[]} teamNames  队伍成员名（含「木偶」等别名时请先转正式名）
 * @param {Object} frames       gcsim-frames.json
 * @param {Object} [opts]
 * @param {number} [opts.mainLoopTimes]  主 C 循环次数（默认 6）
 * @param {number} [opts.maxDuration]    轴长上限（秒，默认 30）
 * @returns {{ segs: Array, timeline: Array, totalSec: number, notes: string[] }}
 *          segs 元素：[角色名, 动作, 状态占位('auto'), 时间戳, 动作时长]
 */
export function buildAutoRotation (teamNames, frames, opts = {}) {
  const durationOf = opts.durationOf || actionDuration
  const mainLoopTimes = opts.mainLoopTimes ?? 6
  const maxDuration = opts.maxDuration ?? 30
  const notes = []
  const modes = opts.modes || null
  // 形态 + 团队感知的手法（星反应队砂糖只 E、双形态角色按分配走 dps/support）
  const rot = (n) => {
    const r = rotationFor(n, teamNames, { mode: modes?.[n] || null })
    const open = opts.plan?.open?.[n]
    if (!open) return r
    return { ...r, open, burst: 'none', pre: opts.plan.pre === n, preOpen: 'E' }
  }

  // 排列搜索（自动排手法）：外部指定角色出场序（如全排列枚举后的胜者），
  // 直接按给定顺序拼轴 —— 手法内容（每个角色的 open/loop/Q）不变，只变位置。
  const effDps = opts.mainDps || effectiveDpsOf(teamNames)
  const ordered = Array.isArray(opts.order) && opts.order.length === teamNames.length
    ? [...opts.order]
    : [...teamNames].sort((a, b) => {
      // 芙宁娜必须在治疗之前开 Q 叠气氛值；锁面板角色在辅助上完 buff 之后
      if (a === '芙宁娜' && isHealer(b)) return -1
      if (b === '芙宁娜' && isHealer(a)) return 1
      if (isSnapshotChar(a) && rot(b).role === 'support') return 1
      if (isSnapshotChar(b) && rot(a).role === 'support') return -1
      // 队内无主 C 时，兜底驾驶员（driver）按主 C 排最后（同样最后站场输出）
      const ra = a === effDps && rot(a).role !== 'dps' ? ROLE_ORDER.dps : (ROLE_ORDER[rot(a).role] ?? 2)
      const rb = b === effDps && rot(b).role !== 'dps' ? ROLE_ORDER.dps : (ROLE_ORDER[rot(b).role] ?? 2)
      if (ra !== rb) return ra - rb
      // 同 role：显式 order 优先，其次 hold 长的先上（后台技能覆盖更久），
      // 最后按名字兜底，保证「同队伍不同输入顺序」结果完全一致
      const ta = ROLE_TIEBREAK[a]
      const tb = ROLE_TIEBREAK[b]
      if (ta != null || tb != null) return (ta ?? 99) - (tb ?? 99)
      const ha = Number(rot(a).hold) || 0
      const hb = Number(rot(b).hold) || 0
      if (ha !== hb) return hb - ha
      return String(a).localeCompare(String(b), 'zh')
    })
  // 「先手动作」角色（pre/preOpen）单独排在最前：可选顺序由 opts.preOrder 指定，
  // 这样多个先手角色（如米提亚长E + 达妮卡放锚）可以枚举先后，实跑比较伤害。
  // 注意：达妮卡作为后台辅助时要求 E 先手放锚（首位），否则贴不上锚点。
  const preNames = ordered.filter(n => { const r = rot(n); return r.pre && r.preOpen })
  const preOrdered = Array.isArray(opts.preOrder)
    ? [...preNames].sort((a, b) => {
      const ia = opts.preOrder.indexOf(a); const ib = opts.preOrder.indexOf(b)
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
    })
    : [...preNames]

  const segs = []
  const timeline = []
  let t = 0
  // 记录每个技能释放时刻 + 持续，用于最后算「轴应该多长」
  const pending = []
  const push = (name, action) => {
    const honor = frames?.[name]?.actions?.honor
    const inHonor = honor && segs.some(([n, a]) => n === name && /^E长按/.test(a))
    const dur = inHonor && action === 'Q' ? honor.burst / 60
      : inHonor && action === '普攻×5' ? honor.spear.reduce((a, b) => a + b, 0) / 60
        : durationOf(frames, name, action)
    const at = t
    segs.push([name, action, 'auto', Number(at.toFixed(2)), Number(dur.toFixed(2))])
    timeline.push({ char: name, action, at: Number(at.toFixed(2)), dur: Number(dur.toFixed(2)) })
    // Q/E 可能产生脱手效果：按其 hold 记结束时刻
    if (/^Q$|^Q/i.test(action) || /^E$|^E/i.test(action)) {
      const hold = Number(rot(name).hold) || 0
      if (hold > 0) pending.push({ char: name, action, at, endsAt: at + hold })
    }
    t += dur
    return t <= maxDuration
  }

  // ── 阶段 0：先手动作（pre）──
  // 在所有人之前放「覆盖整场的脱手技能」（如雷神 E：25 秒全队 Q 增伤 + 挂雷协同）。
  // 必须在主循环之前统一处理，否则会按 role 排序排到最后就没意义了。
  // preOrdered 决定多个先手角色的先后（如米提亚长E vs 达妮卡放锚），由上层枚举比较。
  for (const name of preOrdered) {
    const r = rot(name)
    if (!r.pre || !r.preOpen) continue
    for (const a of splitActions(r.preOpen)) {
      if (!push(name, a)) break
    }
    notes.push(`${name} 先手 ${r.preOpen}（脱手覆盖整轴）`)
  }

  for (const name of ordered) {
    const r = rot(name)
    if (t > maxDuration) { notes.push(`轴长超过 ${maxDuration}s，${name} 及之后未排入`); break }

    const preActs = r.pre && r.preOpen ? splitActions(r.preOpen) : []
    const open = splitActions(r.open).filter(a => !preActs.includes(a))
    const burstAtStart = r.burst === 'start'
    // open 里若已含 Q，不重复插
    const openHasQ = open.some(a => /^Q$|^Q/i.test(a))
    for (const a of open) {
      if (!push(name, a)) break
    }
    if (burstAtStart && !openHasQ) {
      if (!push(name, 'Q')) break
    }
    if (r.loop && (r.role === 'dps' || name === effDps)) {
      // 主C站场：严格填满 hold（输出技能窗口）
      //
      // 用户要求：「站场轮数应该持续到主C输出技能结束」
      //   雷神 hold=7（梦想一心），4A重3A 一轮 5.75s → 剩余 1.25s 用普攻补齐，
      //   而不是凑整后浪费掉窗口尾巴。
      const loopActions = splitActions(r.loop)
      const perLoop = loopActions.reduce((s, a) => s + durationOf(frames, name, a), 0) || 1
      const holdSec = Number(r.hold) || 0
      const space = Math.max(0, maxDuration - t)
      const window = holdSec > 0 ? Math.min(holdSec, space) : space

      if (holdSec > 0) {
        // ① 整轮填充：能放几套完整 loop
        const fullRounds = Math.floor(window / perLoop)
        let used = 0
        for (let i = 0; i < fullRounds; i++) {
          let ok = true
          for (const a of loopActions) { if (!push(name, a)) { ok = false; break } }
          if (!ok) break
          used += perLoop
        }
        // ② 剩余窗口用 loop 里的「普攻」补齐（不浪费技能尾巴）
        const remain = window - used
        const unit = durationOf(frames, name, '普攻')
        if (remain >= unit * 0.8) {
          const extra = Math.floor(remain / unit)
          for (let i = 0; i < extra; i++) { if (!push(name, '普攻')) break }
          used += extra * unit
        }
        const extraCount = unit > 0 ? Math.round(Math.max(0, used - fullRounds * perLoop) / unit) : 0
        notes.push(`${name} 站场填满 ${holdSec}s 窗口：${fullRounds} 轮 + ${extraCount} 次补招 = ${used.toFixed(2)}s（每轮 ${perLoop.toFixed(2)}s）`)
      } else {
        const times = Math.max(1, Math.min(mainLoopTimes, Math.floor(window / perLoop)))
        for (let i = 0; i < times; i++) {
          let ok = true
          for (const a of loopActions) { if (!push(name, a)) { ok = false; break } }
          if (!ok) break
        }
        notes.push(`${name} 站场 ${times} 轮（无状态窗口，按兜底次数）`)
      }
    }
    if (r.burst === 'end') {
      if (!push(name, 'Q')) break
    }
  }

  // ── 轴长 = max(动作结束, 所有脱手技能结束) ──
  // 为什么：动作排完时，香菱旋火轮(14s)/行秋剑雨(15s) 往往还没打完 →
  //   截断会把后半段的持续伤害全丢掉（实测雷神队差 26%）。
  // 注意：这里只是「让模拟继续跑到技能自然结束」，不是让主C空转 ——
  //   主C动作已在上面的循环里按 hold 打满。
  const actionEnd = Number(t.toFixed(2))
  let effectEnd = 0
  let longest = null
  for (const p of pending) {
    if (p.endsAt > effectEnd) { effectEnd = p.endsAt; longest = p }
  }
  let totalSec = actionEnd
  if (effectEnd > actionEnd + 0.2) {
    totalSec = Number(Math.min(effectEnd, maxDuration).toFixed(2))
    if (longest) {
      notes.push(`${longest.char} ${longest.action} 持续到 ${longest.endsAt.toFixed(1)}s → 轴长延长到 ${totalSec}s（动作排完 ${actionEnd}s）`)
    }
  }

  notes.push(`按角色默认手法拼轴：${ordered.map(n => `${n}(${rot(n).role})`).join(' → ')}`)
  notes.push(`轴长 ${totalSec}s（动作时长取自 gcsim 帧数据 Swap 时机）`)

  return { segs, timeline, totalSec, notes, order: ordered }
}
