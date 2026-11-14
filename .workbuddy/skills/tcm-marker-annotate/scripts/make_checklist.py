# 通用抽查清单生成：从标注 jsonl 抽样，供人工核对标注风格。
# 用法：python make_checklist.py <annotated.jsonl> <title> <out.md>
# 按形态（药名/合并(注)/剂量/药性）抽样，每条列出该条用到的标记码。
import json, re, os, sys

base = os.path.dirname(os.path.abspath(__file__))
if len(sys.argv) != 4:
    raise SystemExit("用法: python make_checklist.py <annotated.jsonl> <title> <out.md>")
src, title, out = sys.argv[1], sys.argv[2], sys.argv[3]
recs = [json.loads(l) for l in open(src, encoding="utf-8") if l.strip()]

CODE = re.compile(r"\$([a-zA-Z]{1,10})\{")


def codes_of(marked):
    # 该条用到的标记码（去重，保持出现顺序）
    seen, out_codes = set(), []
    for c in CODE.findall(marked):
        if c not in seen:
            seen.add(c)
            out_codes.append(c)
    return out_codes


def has(r, pat):
    return re.search(pat, r["marked"]) is not None


# 各形态抽样；marked 字段已是带标记正文
categories = [
    ("药名 $u", r"\$u\{"),
    ("合并药名(注)", r"\(注:"),
    ("剂量 $w", r"\$w\{"),
    ("药性词 $x", r"\$x\{"),
]
picked, seen = [], set()
for cname, pat in categories:
    cand = [r for r in recs if has(r, pat) and r["receipt_no"] not in seen]
    for r in cand[:6]:
        if r["receipt_no"] not in seen:
            picked.append((cname, r))
            seen.add(r["receipt_no"])

zero = sum(1 for r in recs if not CODE.search(r["marked"]))
lines = ["# %s 标注抽查清单" % title, "",
         "> %d 条全量见 `%s`；本清单按形态抽样 %d 条供核对标注风格。" % (len(recs), src, len(picked)),
         "> 其中 %d 条标注后无任何标记码（正文确无药名/剂量/性味词，属正常 0 标记）。" % zero, "",
         "标记码：`$u{}`中药 `$w{}`剂量 `$x{}`性味属性词（甘寒/苦寒等，非功效词）`$m{}`强调；合并药名保留原文并 `(注:…)` 展开。", ""]
cur = None
for cname, r in picked:
    if cname != cur:
        lines += ["## %s" % cname, ""]
        cur = cname
    body = r.get("marked", "")
    orig = r.get("original", "")
    used = "、".join("$%s" % c for c in codes_of(body)) or "（无标记码）"
    lines += ["### receipt_no = %s（章 %s）　用到的码：%s" % (r["receipt_no"], r.get("chapter_no"), used), "",
              "**原文（前400字）**", "", "```", orig[:400], "```", "",
              "**标注（前500字）**", "", "```", body[:500], "```", ""]

with open(out, "w", encoding="utf-8", newline="") as f:
    f.write("\n".join(lines))
print("清单 %d 条（全量 %d，0标记 %d）-> %s" % (len(picked), len(recs), zero, out))