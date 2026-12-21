#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从「自定义原神伤害计算工具(7.3)」抽取结构化 JSON → data/calc73/

用法：
  python tools/extract-calc73.py
  → 写到 temp/_calc73_out/{characters,weapons,formulas}.json
     （合并 wiki 补录 萍末/青枰 + 武器-长柄 后拷入 data/calc73/）

结构对准 calc72.js 的消费口径（base/talents/constellations/levels/skill/sheets）。
"""
# -*- coding: utf-8 -*-
"""从 7.3 工具提取 characters/weapons/formulas → JSON，结构对齐 calc72"""
import os, json, sys
import openpyxl

ROOT = r'D:\Yunzai\自定义原神伤害计算工具(7.3)'
OUT = r'D:\Yunzai\temp\_calc73_out'
os.makedirs(OUT, exist_ok=True)

def num(v):
    if v is None: return None
    if isinstance(v, (int, float)): return float(v)
    s = str(v).strip().replace(',', '')
    try: return float(s)
    except: return None

def parse_base(ws):
    """基础面板 sheet: 等级 | 生命 前/后 | 攻击 前/后 | 防御 前/后 | 暴伤 前/后 (+更多属性列)"""
    # header row1 = 属性名, row2 = 突破前/后
    cols = {}
    maxc = ws.max_column
    c = 1
    while c <= maxc:
        name = ws.cell(1, c).value
        if name:
            # check merged: next cell row1 empty means this attr spans 2 cols
            nxt = ws.cell(1, c+1).value if c+1 <= maxc else None
            if nxt is None:
                cols[str(name).strip()] = (c, c+1)  # before, after
                c += 2
            else:
                cols[str(name).strip()] = (c, None)
                c += 1
        else:
            c += 1
    out = {}
    for r in range(3, ws.max_row+1):
        lv = ws.cell(r, 1).value
        if lv is None: continue
        lv = str(int(float(lv))) if str(lv).replace('.','',1).isdigit() else str(lv).strip()
        rec = {}
        for name, (bc, ac) in cols.items():
            if name in ('等级', '等级 '): continue
            b = num(ws.cell(r, bc).value) if bc else None
            a = num(ws.cell(r, ac).value) if ac else None
            if b is None and a is None: continue
            rec[name] = {'before': b, 'after': a}
        if rec: out[lv] = rec
    return out

def parse_talents(ws):
    """天赋 sheet: 每个技能块以 (块名, 详细属性, LV1...) 开始，属性行紧跟 15 个等级值"""
    out = {}
    cur = None
    for r in range(1, ws.max_row+1):
        a = ws.cell(r, 1).value
        b = ws.cell(r, 2).value
        if a and str(a).strip():
            cur = str(a).strip()
            if cur not in out: out[cur] = {}
        if cur and b is not None and str(b).strip():
            name = str(b).strip()
            if name in ('详细属性', 'LV1'): continue
            vals = {}
            for lv in range(1, 16):
                v = ws.cell(r, 2+lv).value
                n = num(v)
                if n is not None: vals[str(lv)] = n
                else:
                    s = str(v).strip() if v is not None else ''
                    if s: vals[str(lv)] = s
            if vals: out[cur][name] = vals
    return out

def parse_cons(ws):
    """命座 sheet: 名称|效果，续行效果合并；空白行之后是固有天赋，只取前 6 条命座"""
    out = []
    cur = None
    for r in range(2, ws.max_row+1):
        a = ws.cell(r, 1).value; b = ws.cell(r, 2).value
        if a and str(a).strip():
            if len(out) >= 6: break
            if cur: out.append(cur)
            cur = {'name': str(a).replace(' ','').strip(), 'effect': str(b or '').strip()}
        elif b and cur:
            cur['effect'] += str(b).strip()
    if cur and len(out) < 6: out.append(cur)
    return out[:6]

def elem_of(dirname):
    return dirname.replace('元素', '')

chars = {}
for el in os.listdir(os.path.join(ROOT, '角色')):
    p = os.path.join(ROOT, '角色', el)
    if not os.path.isdir(p): continue
    for f in sorted(os.listdir(p)):
        if not f.endswith('.xlsx') or f == '模板.xlsx': continue
        name = f[:-5]
        wb = openpyxl.load_workbook(os.path.join(p, f), data_only=True)
        rec = {'file': f, 'elem': elem_of(el), 'base': {}, 'talents': {}, 'constellations': []}
        if '基础面板' in wb.sheetnames: rec['base'] = parse_base(wb['基础面板'])
        if '天赋' in wb.sheetnames: rec['talents'] = parse_talents(wb['天赋'])
        if '命座' in wb.sheetnames: rec['constellations'] = parse_cons(wb['命座'])
        chars[name] = rec

json.dump({'source': '自定义原神伤害计算工具(7.3)', 'version': '7.3', 'count': len(chars), 'characters': chars},
          open(os.path.join(OUT, 'characters.json'), 'w', encoding='utf-8'), ensure_ascii=False)
print('chars extracted:', len(chars))

# weapons
WDIR = os.path.join(ROOT, '武器')
wt_map = {'单手剑': 'sword', '双手剑': 'claymore', '弓': 'bow', '法器': 'catalyst', '长柄武器': 'polearm'}
weapons = {'sword': {}, 'claymore': {}, 'bow': {}, 'catalyst': {}, 'polearm': {}}
for wt in os.listdir(WDIR):
    p = os.path.join(WDIR, wt)
    if not os.path.isdir(p) or wt not in wt_map: continue
    for f in sorted(os.listdir(p)):
        if not f.endswith('.xlsx') or f == '模板.xlsx': continue
        name = f[:-5]
        wb = openpyxl.load_workbook(os.path.join(p, f), data_only=True)
        ws = wb[wb.sheetnames[0]]
        # header: 等级 | 基础攻击力 前/后 | 副属性 前/后 + 武器技能 title
        levels = {}
        for r in range(1, ws.max_row+1):
            lv = ws.cell(r, 1).value
            if lv is None: continue
            s = str(lv).strip()
            if not s.replace('.','',1).isdigit(): continue
            lvnum = str(int(float(s)))
            atk_b = num(ws.cell(r, 2).value); atk_a = num(ws.cell(r, 3).value)
            sub_b = num(ws.cell(r, 4).value); sub_a = num(ws.cell(r, 5).value)
            levels[lvnum] = {'atkBefore': atk_b, 'atkAfter': atk_a, 'subBefore': sub_b, 'subAfter': sub_a}
        # weapon skill: 标题行是「武器技能 - xxx」，正文在标题下方一格（可能跨多行/多列），取最长文本
        title = ''
        body = ''
        for r in range(1, ws.max_row+1):
            for c in range(1, ws.max_column+1):
                v = ws.cell(r, c).value
                if not v or not isinstance(v, str): continue
                t = v.strip()
                if t.startswith('武器技能'): title = t
                elif len(t) > len(body) and len(t) > 20: body = t
        skill = body or title
        weapons[wt_map[wt]][name] = {'file': f, 'levels': levels, 'skill': skill, 'skillTitle': title}

types = {
  'sword': {'label': '单手剑', 'count': len(weapons['sword']), 'weapons': weapons['sword']},
  'claymore': {'label': '双手剑', 'count': len(weapons['claymore']), 'weapons': weapons['claymore']},
  'bow': {'label': '弓', 'count': len(weapons['bow']), 'weapons': weapons['bow']},
  'catalyst': {'label': '法器', 'count': len(weapons['catalyst']), 'weapons': weapons['catalyst']},
  'polearm': {'label': '长柄武器', 'count': len(weapons['polearm']), 'weapons': weapons['polearm']},
}
json.dump({'source': '自定义原神伤害计算工具(7.3)', 'version': '7.3', 'types': types},
          open(os.path.join(OUT, 'weapons.json'), 'w', encoding='utf-8'), ensure_ascii=False)
print('weapons extracted:', sum(t['count'] for t in types.values()))
