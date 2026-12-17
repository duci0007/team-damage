#!/usr/bin/env python3
"""
从 gcsim 源码解析角色动作帧数据 → gcsim-frames.json  (v2)

── gcsim 帧数据的真实写法（v2.50.0 实际代码）────────────
① 常量式
     const skillStart = 14
     QueueAttack(ai, t, skillStart, skillStart)
② 数组字面量（普攻/重击最常见）
     attackHitmarks = []int{24, 25, 49}
     attackFrames[0] = frames.InitNormalCancelSlice(attackHitmarks[0], 53)
     QueueAttack(ai, ap, attackHitmarks[c.NormalCounter], ...)
③ 表达式
     QueueAttack(ai, ap, 5, 5+travel)
   → 求不出就记录原文，不硬猜

── 关键理解（上一版踩的坑）──────────────────────────────
- `QueueAttack(ai, target, start, hit)`：**start 是排队起点、hit 是额外延迟**。
  两者都为 0 表示「当场结算」，不是「第 0 帧出伤」。
  真正的出伤时刻 = start（多数情况）；hit>0 时表示延迟 hit 帧。
- `frames.InitNormalCancelSlice(hitmark, cancel)` 的**第 1 参数就是命中帧**。
- 数组形式取**第 1 个元素**作为代表（普攻第一段），另存全部段便于后续按段取。
"""
import os, re, json, sys

SRC = sys.argv[1] if len(sys.argv) > 1 else r'D:\Yunzai\temp\gcsim-v250\internal\characters'
OUT = sys.argv[2] if len(sys.argv) > 2 else r'D:\Yunzai\temp\frames-new.json'

ACTION_FILES = ['attack', 'charge', 'plunge', 'skill', 'burst', 'dash', 'aimed']
ACTION_KEYS = {
    'ActionAttack': 'Attack', 'ActionCharge': 'Charge', 'ActionPlunge': 'Plunge',
    'ActionSkill': 'Skill', 'ActionBurst': 'Burst', 'ActionDash': 'Dash',
    'ActionJump': 'Jump', 'ActionSwap': 'Swap', 'ActionWalk': 'Walk', 'ActionAim': 'Aim',
}


def strip_comments(text):
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    out = []
    for line in text.split('\n'):
        idx = line.find('//')
        if idx >= 0 and line[:idx].count('"') % 2 == 0:
            line = line[:idx]
        out.append(line)
    return '\n'.join(out)


def split_args(body):
    """按顶层逗号切分函数参数"""
    args, cur, depth = [], '', 0
    for ch in body:
        if ch in '([{':
            depth += 1
        elif ch in ')]}':
            depth -= 1
        if ch == ',' and depth == 0:
            args.append(cur.strip())
            cur = ''
        else:
            cur += ch
    if cur.strip():
        args.append(cur.strip())
    return args


def grab_call(text, fname):
    """抓取指定函数名的全部调用参数列表"""
    out = []
    for m in re.finditer(re.escape(fname) + r'\s*\(', text):
        start = m.end()
        depth, i = 1, start
        while i < len(text) and depth > 0:
            if text[i] == '(':
                depth += 1
            elif text[i] == ')':
                depth -= 1
            i += 1
        out.append(split_args(text[start:i - 1]))
    return out


def parse_int_arrays(text):
    """`name = []int{1,2,3}` → {name: [1,2,3]}"""
    out = {}
    for m in re.finditer(r'(\w+)\s*=\s*\[\]int\{([^}]*)\}', text):
        vals = []
        for p in m.group(2).split(','):
            p = p.strip()
            if re.fullmatch(r'-?\d+', p):
                vals.append(int(p))
        if vals:
            out[m.group(1)] = vals
    return out


def parse_consts(text):
    consts = {}
    for block in re.findall(r'const\s*\(([^)]*)\)', text, flags=re.S):
        for line in block.split('\n'):
            m = re.match(r'\s*([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?)\s*$', line)
            if m:
                consts[m.group(1)] = float(m.group(2))
    for m in re.finditer(r'^\s*const\s+([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?)\s*$', text, flags=re.M):
        consts[m.group(1)] = float(m.group(2))
    return consts


def make_eval(consts, arrays):
    """构造求值器：支持常量、数组下标（取对应元素，越界取首）、简单算术。
    还支持 **包前缀引用** `timing.ChargeHit` → 去掉 `timing.` 查 consts
    （kirara-sim 2026-12 重构：常量搬到 timing/ 子包后用 timing.X 引用）。"""
    def strip_pkg(e):
        return re.sub(r'\btiming\.', '', e)

    def ev(expr):
        e = (expr or '').strip().rstrip(';').strip()
        if not e:
            return None
        e = strip_pkg(e)
        # []int{...}[0] 或 数组名[idx] 或 数组名[c.Field]
        m = re.fullmatch(r'(\w+)\s*\[\s*([^\]]+)\s*\]', e)
        if m and m.group(1) in arrays:
            arr = arrays[m.group(1)]
            idx_e = m.group(2).strip()
            if re.fullmatch(r'\d+', idx_e):
                i = int(idx_e)
                return float(arr[i]) if 0 <= i < len(arr) else float(arr[0])
            # c.NormalCounter 这类 → 取首元素作代表（普攻第一段）
            if e.startswith('c.') or re.fullmatch(r'[A-Za-z_]\w*', idx_e):
                return float(arr[0])
            return float(arr[0])
        # 纯数字
        if re.fullmatch(r'-?\d+(?:\.\d+)?', e):
            return float(e)
        # 纯变量
        if re.fullmatch(r'[A-Za-z_]\w*', e):
            return consts.get(e)
        # 简单算式
        if re.fullmatch(r'[A-Za-z_]\w*|\d+(?:\.\d+)?|[+\-*/() ]+', e):
            parts = re.split(r'([+\-*/()])', e)
            acc = ''
            ok = True
            for p in parts:
                p = p.strip()
                if not p:
                    continue
                if p in '+-*/()':
                    acc += p
                elif re.fullmatch(r'\d+(?:\.\d+)?', p):
                    acc += p
                elif p in consts:
                    acc += str(consts[p])
                else:
                    ok = False
                    break
            if ok and acc and re.fullmatch(r'[\d.+\-*/() ]+', acc):
                try:
                    return float(eval(acc))
                except Exception:
                    return None
        return None
    return ev


def parse_action(path, action_name='', shared_text=''):
    """解析一个动作文件。
    shared_text：同包 frames.go / timing.go 的内容——kirara-sim 把帧常量
    （skillHitmark = 38）放在独立文件里，只读 skill.go 会全部取不到。"""
    text = strip_comments(open(path, encoding='utf-8', errors='replace').read())
    # 把共享的常量文件拼进来，只用于取常量（不影响动作体解析）
    merged = text + '\n' + (shared_text or '')
    consts = parse_consts(merged)
    arrays = parse_int_arrays(merged)
    ev = make_eval(consts, arrays)

    # ── 动画总长 ──
    # 三种写法都要支持（kirara-sim 用第 2、3 种，主线 gcsim 多用第 1 种）：
    #   ① attackFrames = frames.InitAbilSlice(42)
    #   ② f := frames.InitAbilSlice(42)                    ← 短变量声明
    #   ③ action.Info{ AnimationLength: 42, CanQueueAfter: 28 }  ← 直接写在结构体里
    anim = None
    m = re.search(r'[:=]\s*frames\.InitAbilSlice\(\s*([^)]+)\)', text)
    if m:
        anim = ev(m.group(1))
    if anim is None:
        m = re.search(r'[:=]\s*frames\.InitNormalCancelSlice\(\s*([^,]+),', text)
        if m:
            anim = ev(m.group(1))
    if anim is None:
        m = re.search(r'[:=]\s*make\(\[\]int,\s*(\d+)\)', text)
        if m:
            anim = float(m.group(1))
    if anim is None:
        # 结构体字段直给（kirara-sim 常见）
        # 注意可能是数组下标引用（迪希雅 `AnimationLength: kickFrames[action.ActionAttack]`），
        # 这种 ev() 求不出值，跳过即可 —— 上面 InitAbilSlice 已经给了动画长度。
        m = re.search(r'AnimationLength:\s*([^,\n}]+)', text)
        if m:
            expr = m.group(1).strip()
            if not re.search(r'\[\s*action\.', expr):
                anim = ev(expr)

    # ── 取消帧 ──
    # 形态可能用「数字索引」或「命名变量」两种方式区分：
    #   班尼特：skillFrames[0] / skillFrames[1]              ← 数字索引（点按/长按）
    #   绮良良：skillPressFrames / skillShortHoldFrames / ...  ← 命名变量
    # 若不分形态，长按的值会覆盖点按，导致 cancel > animation。
    # 这里同时按「变量名 + 数字索引」分组，默认优先 press/normal 形态。
    cancelGroups = {}   # {(varname, idx) or varname: {key: frame}}

    # a) 二维：skillFrames[0][action.ActionSwap] = 96
    for m in re.finditer(r'(\w+)\s*\[(\d+)\]\s*\[\s*action\.(Action\w+)\s*\]\s*=\s*([^;\n]+)', text):
        var, idx, actk, val = m.group(1), m.group(2), m.group(3), m.group(4)
        k = ACTION_KEYS.get(actk)
        if not k:
            continue
        v = ev(val)
        if v is not None:
            cancelGroups.setdefault(f'{var}[{idx}]', {})[k] = int(round(v))

    # b) 一维带变量名：skillPressFrames[action.ActionSwap] = 33
    for m in re.finditer(r'(\w+)\s*\[\s*action\.(Action\w+)\s*\]\s*=\s*([^;\n]+)', text):
        var, actk, val = m.group(1), m.group(2), m.group(3)
        k = ACTION_KEYS.get(actk)
        if not k:
            continue
        v = ev(val)
        if v is not None:
            cancelGroups.setdefault(var, {})[k] = int(round(v))

    # 选默认形态：变量名含 press/normal 优先，其次数字索引 0，最后第一个
    def group_score(name):
        low = name.lower()
        if 'press' in low:
            return 0
        if 'normal' in low:
            return 1
        if name.endswith('[0]'):
            return 2
        return 3 + len(name)

    if cancelGroups:
        best = sorted(cancelGroups.keys(), key=group_score)[0]
        cancel = dict(cancelGroups[best])
    else:
        cancel = {}

    # ── 命中帧 ────────────────────────────────────────────
    # 一个动作常有多形态/多段：
    #   优菈 skill: skillPressHitmark=20（点按）、skillHoldHitmark=49（长按）、icewhirlHitmarks={79,92}
    #   可莉 skill: bounceHitmarks={71,111,140}、mineHitmark=240
    # 没有唯一"正确值"，所以全部保留，另给一个 default（取最短形态）。
    variants = {}   # {形态名: [帧...]}

    # 1) 命名常量：xxxHitmark = N（含单行 const 与 const 块）
    for m in re.finditer(r'^\s*(?:const\s+)?([A-Za-z_]\w*[Hh]itmark)\s*=\s*(-?\d+(?:\.\d+)?)\s*$', text, flags=re.M):
        name, val = m.group(1), float(m.group(2))
        if val > 0:
            variants.setdefault(name, []).append(val)

    # 2) 数组字面量：xxxHitmarks = []int{...}
    for name, arr in arrays.items():
        if re.search(r'hitmarks?$', name, re.I) and arr:
            variants.setdefault(name, []).extend(float(x) for x in arr)

    # 3) InitNormalCancelSlice(hitmark, ...) 的第 1 参数（正常形态）
    for m in re.finditer(r'frames\.InitNormalCancelSlice\(\s*([^,]+),', text):
        v = ev(m.group(1))
        if v is not None and v > 0:
            variants.setdefault('normalCancel', []).append(v)

    # 4) QueueAttack 系列命中帧。
    #   ⚠️ 两种参数写法（都见过）：
    #     a) `QueueAttack(ai, t, start, start)`       ← 主线常见，3/4 同值
    #     b) `QueueAttack(ai, t, 0, achievementHit)`  ← kirara-sim 重构后常见，3=0 是
    #        排队起点、**第 4 个才是命中延迟**（alyosha charge `(ai, ap, 0, timing.ChargeHit)`）
    #   所以要同时看第 3 与第 4 个：取「>0 的较小值」——3 有值就用 3，3 是 0 就用 4。
    for fname in ('QueueAttack', 'QueueAttackWithSnap', 'QueueAttackWithSnapCB'):
        for args in grab_call(text, fname):
            if len(args) >= 3:
                v3 = ev(args[2])
                v4 = ev(args[3]) if len(args) >= 4 else None
                if v3 is not None and v3 > 0:
                    variants.setdefault('queueAttack', []).append(v3)
                elif v4 is not None and v4 > 0:
                    variants.setdefault('queueAttack', []).append(v4)

    # default 选取优先级（对齐 KQM 口径）：
    #   ① <action>Hitmark（如 burstHitmark）—— 最权威，KQM/gcsim 都用它
    #   ② 点按/普通形态（press/tap/normal）
    #   ③ queueAttack（实际调用参数，可能含协同/延迟）
    #   ④ 其余全部里的最小值（兜底）
    def pick_default(vs, action):
        alts = [
            rf'^{action}[A-Z]?[Hh]itmarks?$',   # burstHitmark / attackHitmarks / skillHitmark
            rf'^{action}[A-Za-z]*[Hh]itmarks?$',
        ]
        for pat in alts:
            for k, arr in vs.items():
                if re.search(pat, k) and arr:
                    return min(x for x in arr if x > 0) if any(x > 0 for x in arr) else None
        for k, arr in vs.items():
            if re.search(r'press|tap|normal', k, re.I) and arr:
                good = [x for x in arr if x > 0]
                if good:
                    return min(good)
        if 'queueAttack' in vs:
            good = [x for x in vs['queueAttack'] if x > 0]
            if good:
                return min(good)
        allv = [x for arr in vs.values() for x in arr if x > 0]
        return min(allv) if allv else None

    hitmark = pick_default(variants, action_name)
    hits = [x for arr in variants.values() for x in arr if x > 0]

    # CanQueueAfter
    canq = None
    m = re.search(r'CanQueueAfter:\s*([^,\n}]+)', text)
    if m:
        expr = m.group(1).strip()
        # 数组下标引用（kickFrames[action.X] / hitmarks[c.Index]）求不出，跳过
        if not re.search(r'\[\s*(?:action\.|c\.)', expr):
            canq = ev(expr)
    if canq is None and cancel:
        canq = min(cancel.values())

    # 兜底钳制：cancel 不应晚于动画太多（多为形态混用导致的误匹配）。
    # 允许 hitmark 略超动画（晚出伤是真实机制），但 cancel 超太多说明取错了形态。
    if canq is not None and anim is not None and canq > anim + 5:
        canq = anim

    out = {
        'animation': int(round(anim)) if anim is not None else None,
        'hitmark': int(round(hitmark)) if hitmark is not None else None,
        'cancel': cancel,
        'cancelFastest': int(round(canq)) if canq is not None else None,
    }
    # 多形态命中帧：全部保留（上层可按需选点按/长按/多段）
    if variants:
        out['hitVariants'] = {
            k: sorted({int(round(x)) for x in v if x > 0})
            for k, v in variants.items() if v
        }
    if len(set(int(round(h)) for h in hits)) > 1:
        out['hitFrames'] = sorted({int(round(h)) for h in hits})
    # 普攻多段：保存整数组（N1/N2/N3 各自的命中帧）
    for name, arr in arrays.items():
        if re.search(r'attackHitmark|normalHitmark', name, re.I):
            out['hitFrames'] = arr
            break
    return out


def main():
    out = {}
    for dirname in sorted(os.listdir(SRC)):
        p = os.path.join(SRC, dirname)
        if not os.path.isdir(p):
            continue
        # 同包的共享常量文件（kirara-sim 把 skillHitmark=38 这类放在 frames.go）
        # 2026-12 kirara-sim 又重构出 **timing/ 子包**（timing/timing.go 里放
        # ChargeHit=24 / ChargeFrames=InitAbilSlice(63) / NormalHits 等），
        # 不读它会导致重击/普攻帧全部判空（实测 alyosha/odette 的 charge 变 None）。
        shared = ''
        for shared_rel in ('frames.go', 'timing.go',
                           os.path.join('timing', 'timing.go'),
                           os.path.join('timing', 'frames.go'),
                           os.path.join('timing', 'hits.go')):
            sp = os.path.join(p, shared_rel)
            if os.path.exists(sp):
                try:
                    shared += strip_comments(open(sp, encoding='utf-8', errors='replace').read()) + '\n'
                except Exception:
                    pass
        actions = {}
        for fname in ACTION_FILES:
            fp = os.path.join(p, f'{fname}.go')
            if not os.path.exists(fp):
                continue
            try:
                actions[fname] = parse_action(fp, fname, shared)
            except Exception as e:
                actions[fname] = {'error': str(e)[:80]}
        if actions:
            out[dirname] = {'dir': dirname, 'actions': actions}

    json.dump(out, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

    na = sum(len(v['actions']) for v in out.values())
    wa = sum(1 for v in out.values() for a in v['actions'].values() if a.get('animation'))
    wh = sum(1 for v in out.values() for a in v['actions'].values() if a.get('hitmark') is not None)
    wc = sum(1 for v in out.values() for a in v['actions'].values() if a.get('cancelFastest') is not None)
    print(f'角色: {len(out)} | 动作: {na}')
    print(f'  animation {wa}/{na} = {wa/na*100:.1f}%')
    print(f'  hitmark   {wh}/{na} = {wh/na*100:.1f}%')
    print(f'  cancel    {wc}/{na} = {wc/na*100:.1f}%')
    print(f'→ {OUT}')


if __name__ == '__main__':
    main()
