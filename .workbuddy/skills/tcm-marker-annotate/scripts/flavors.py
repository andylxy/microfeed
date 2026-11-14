# 性味标注策略（命名策略，供 annotate.py 按 profile 的 flavor 字段选用）。
# 每个策略是一个 mark 函数 flavor(text,i,n)->(token,new_i)|None，签名与 tokenizer 对齐。
# 只在这里实现"已被真实数据验证过"的策略；新增书若行文不同，加一个命名策略，不改 tokenizer。
# 规则 SSOT = docs/plan/2026-11-13-shennong-bencao-markers.md §标注规则（$x 标性味属性词，不标功效词）
import re


# ---- 策略 xing：味+性(+发散/伤胃后缀) 整体标 $x。卷二/续序例用（甘寒/苦寒/辛温发散…）----
_XING_RE = re.compile(r"[甘苦辛酸咸淡](?:寒|热|温|凉|平)(?:发散|伤胃)?")


def flavor_xing(text, i, n):
    mx = _XING_RE.match(text, i)
    if mx and len(mx.group(0)) >= 2:
        return ("$x{%s}" % mx.group(0), mx.end())
    return None


# ---- 策略 standalone：只在真性味语境标，叙述句单字寒热温平不误标。卷三~三十药条 note 用。----
# 1) 带前缀 味/气：味甘 / 气平 / 味甘微寒(=味甘+微寒，整体标)
# 2) 「性+程度+性类」：性微寒/性温。 才标；「性温良/性平」等叙述或单字不误标
# 3) 无前缀要接合法边界：微寒，/ 大热。/ 无毒，  （标点/停用字/句末）
_FLAVOR_PREFIXED = re.compile(r"(?:味|气)[甘苦辛酸咸淡](?:而)?(?:[微大小]?(?:寒|热|温|凉|平))?")
_FLAVOR_XING = re.compile(r"性[微大小](?:寒|热|温|凉|平)")
_FLAVOR_STANDALONE = re.compile(r"[微大小]?(?:寒|热|温|凉)|无毒|小毒|微毒|大毒")
_STOP_AFTER = set("，。；、）（():：\n \r\t之而其亦皆故则矣云日也者病主")  # 性味词后合法边界


def flavor_standalone(text, i, n):
    # ① 味/气 + 五味(+尾随程度性类)，如 味甘 / 气平 / 味甘微寒
    mp = _FLAVOR_PREFIXED.match(text, i)
    if mp and len(mp.group(0)) >= 2:
        return ("$x{%s}" % mp.group(0), mp.end())
    # ② 性 + 程度 + 性类，如 性微寒 / 性温。
    mx = _FLAVOR_XING.match(text, i)
    if mx and len(mx.group(0)) >= 2:
        return ("$x{%s}" % mx.group(0), mx.end())
    # ③ 无前缀性味词：微寒/无毒 等，需接合法边界（标点/停用字/句末）
    ms = _FLAVOR_STANDALONE.match(text, i)
    if ms and len(ms.group(0)) >= 2:
        end = ms.end()
        if end >= n or text[end] in _STOP_AFTER:
            return ("$x{%s}" % ms.group(0), end)
    return None


# 策略注册表：profile 的 flavor 字段名 -> mark 函数（显式映射，不加数据驱动间接层）
FLAVOR_STRATEGIES = {
    "xing": flavor_xing,
    "standalone": flavor_standalone,
}


def get_flavor(name):
    if name not in FLAVOR_STRATEGIES:
        raise SystemExit("未知性味策略 %r，可选: %s" % (name, ", ".join(FLAVOR_STRATEGIES)))
    return FLAVOR_STRATEGIES[name]