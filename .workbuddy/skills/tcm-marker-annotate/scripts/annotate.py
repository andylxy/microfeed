# 通用 TCM 标注引擎：读 profile + originals.jsonl -> annotated.jsonl（纯文本进出，不触库）。
# 用法：python annotate.py <profile> <originals.jsonl> <annotated.jsonl>
#   <profile>         = config/<name>.profile.txt（定 source_book_id/dict/prefix/flavor/column）
#   <originals.jsonl> = 待标原文，每行 {receipt_no, chapter_no, original}
#   <annotated.jsonl> = 输出，每行追加 original/marked 并自校验
# 校验：去标记外壳 + 去 (注:…) 后必须与原文全等（原文一字不动），不一致>0 则报错退出。
# 规则 SSOT = docs/plan/2026-11-13-shennong-bencao-markers.md §标注规则
import json, re, os, sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_SKILL_ROOT = os.path.dirname(_HERE)
sys.path.insert(0, _HERE)
from tokenizer import mark_text          # noqa: E402
from dict_loader import load_dict, config_path  # noqa: E402
from flavors import get_flavor           # noqa: E402


def load_profile(name):
    # 解析 config/<name>.profile.txt 的 [profile] 段为 dict
    path = config_path(_SKILL_ROOT, "%s.profile.txt" % name)
    if not os.path.exists(path):
        raise SystemExit("profile 不存在: %s" % path)
    cfg, section = {}, None
    with open(path, encoding="utf-8") as f:
        for raw in f:
            line = raw.split("#", 1)[0].strip()
            if not line:
                continue
            if line.startswith("[") and line.endswith("]"):
                section = line[1:-1]
                continue
            if section == "profile" and "=" in line:
                k, v = line.split("=", 1)
                cfg[k.strip()] = v.strip()
    for key in ("source_book_id", "dict", "prefix", "flavor", "column"):
        if key not in cfg:
            raise SystemExit("profile 缺字段 %s: %s" % (key, path))
    return cfg


# 去壳：$码{ 外壳 + (注:…) 注释。原文自带历史标记时，比对前两侧都要去壳。
_SHELL = re.compile(r"\$[a-zA-Z]{1,10}\{|\}")
_NOTE = re.compile(r"\(注:[^)]*\)")


def strip_marked(marked):
    return _NOTE.sub("", _SHELL.sub("", marked))


def strip_original(original):
    # 原文里可能自带历史标记（如 $m{旋复花}$w{殊别}），校验时同样去壳
    return re.sub(r"\$[a-zA-Z]{1,10}\{", "", original).replace("}", "")


def main():
    if len(sys.argv) != 4:
        raise SystemExit("用法: python annotate.py <profile> <originals.jsonl> <annotated.jsonl>")
    prof_name, src, dst = sys.argv[1], sys.argv[2], sys.argv[3]
    prof = load_profile(prof_name)
    herbs, combined, formulas = load_dict(config_path(_SKILL_ROOT, prof["dict"]))
    prefix = set(prof["prefix"])
    flavor = get_flavor(prof["flavor"])

    recs = [json.loads(l) for l in open(src, encoding="utf-8") if l.strip()]
    bad = 0
    counts = {}
    zero = 0
    code = re.compile(r"\$([a-zA-Z]{1,10})\{")
    with open(dst, "w", encoding="utf-8", newline="") as f:  # newline="" 防 Windows CR 污染
        for r in recs:
            marked = mark_text(r["original"], prefix, flavor, herbs, combined, formulas)
            if strip_marked(marked) != strip_original(r["original"]):
                bad += 1
            for c in code.findall(marked):
                counts[c] = counts.get(c, 0) + 1
            if not code.search(marked):
                zero += 1
            f.write(json.dumps({
                "id": r.get("id"), "receipt_no": r["receipt_no"],
                "chapter_no": r.get("chapter_no"),
                "original": r["original"], "marked": marked,
            }, ensure_ascii=False) + "\n")
    print("标注完成 %d 条 -> %s" % (len(recs), dst))
    print("profile=%s column=%s flavor=%s prefix含汁=%s" % (
        prof_name, prof["column"], prof["flavor"], "汁" in prefix))
    print("标记码:", dict(sorted(counts.items())), "总:", sum(counts.values()))
    print("标记数=0 条目: %d（正文确无药名/剂量/性味词，属正常）" % zero)
    print("去壳+去注释还原与原文不一致=%d（应为0）" % bad)
    if bad:
        raise SystemExit("校验失败：有 %d 条标注破坏了原文，禁止进入写库步骤" % bad)


if __name__ == "__main__":
    main()