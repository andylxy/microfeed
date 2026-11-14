# 共享 TCM 标注 tokenizer（书无关、可复用核心）。
# 主循环 + 五步公共匹配：方剂名 / 炮制前缀+药名 / 合并药名(注:) / 药名 / 剂量。
# 词典(herbs/combined/formulas)、炮制前缀(prefix)、性味规则(flavor_match) 全部由调用方作参数传入，
# 本文件不 import 任何具体书词典 —— 换书只换参数，不改这里。
# 规则 SSOT = docs/plan/2026-11-13-shennong-bencao-markers.md §标注规则
import re

# 单字量词（剂量正则）；与具体书无关
DOSE_RE = re.compile(r"[一二三四五六七八九十两钱分半\d]+(?:钱五分|钱|两|分|勺|合|升|斤|个|枚|片|条|张|粒|丸)")


def longest(text, i, vocab):
    # 从 i 起最长匹配 vocab 中的词（2~6 字），返回 (词, 长度) 或 None
    for L in range(min(6, len(text) - i), 1, -1):
        w = text[i:i + L]
        if w in vocab:
            return (w, L)
    return None


def match_common(text, i, prefix, herbs, combined, formulas=None):
    # 公共匹配五步：方剂名 / 炮制前缀+药名 / 合并药名 / 药名 / 剂量。
    # herbs = 单味药名集合；combined = 合并药名->{展开项}；formulas = 成方名集合（可 None）。
    # 命中返回 (标记token, 新下标)，否则 None。
    # 注意：方剂名必须优先于药名匹配——否则「小柴胡汤」会被拆成 $u{柴胡}，方剂外壳丢失。
    n = len(text)
    ch = text[i]
    # 0) 方剂名（成方名整体标 $f{}，最长匹配，优先于药名）
    if formulas:
        mf = longest(text, i, formulas)
        if mf:
            return ("$f{%s}" % mf[0], i + mf[1])
    # 1) 炮制前缀 + 词典药名（前缀不在词典、且下一个字能匹配药名时并入，如 炙+甘草=炙甘草）
    if ch in prefix and i + 1 < n:
        m = longest(text, i + 1, herbs)
        if m:
            return ("$u{%s%s}" % (ch, m[0]), i + 1 + m[1])
    # 2) 合并药名 -> $u{原文}(注:$u{a}、$u{b})（不拆开，保持原样）
    mc = longest(text, i, combined)
    if mc:
        parts = "、".join("$u{%s}" % p for p in combined[mc[0]])
        return ("$u{%s}(注:%s)" % (mc[0], parts), i + mc[1])
    # 3) 词典药名（最长匹配）
    m = longest(text, i, herbs)
    if m:
        return ("$u{%s}" % m[0], i + m[1])
    # 4) 剂量（数字/中文数字 + 量词）
    if ch.isdigit() or ch in "一二三四五六七八九十两半":
        md = DOSE_RE.match(text, i)
        if md and md.group(0):
            return ("$w{%s}" % md.group(0), md.end())
    return None


def mark_text(text, prefix, flavor_match, herbs, combined, formulas=None):
    # 公共主循环：先试公共五步，再试引擎专属性味规则 flavor_match(text,i,n)->(token,new_i)|None。
    out = []
    i = 0
    n = len(text)
    while i < n:
        m = match_common(text, i, prefix, herbs, combined, formulas)
        if m:
            out.append(m[0])
            i = m[1]
            continue
        fm = flavor_match(text, i, n)
        if fm:
            out.append(fm[0])
            i = fm[1]
            continue
        out.append(text[i])
        i += 1
    return "".join(out)