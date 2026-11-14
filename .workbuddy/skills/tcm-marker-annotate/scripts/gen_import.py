# 从标注产物生成参数化导入数据（规避 SQL 字符串拼接的单引号转义 / CR 污染两类风险）。
# 用法：python gen_import.py <annotated.jsonl> <column> <out.jsonl>
#   <annotated.jsonl> = annotate.py 产出，每行含 receipt_no + marked
#   <column>          = 目标列 section_text | section_note
#   <out.jsonl>       = 每行 {"receipt_no":..., "value":...}，交 apply_import.py 绑定执行
# 不在此处拼 SQL：值原样落 JSONL。
import json, os, sys

VALID_COLUMNS = ("section_text", "section_note")


def main():
    if len(sys.argv) != 4:
        raise SystemExit("用法: python gen_import.py <annotated.jsonl> <column> <out.jsonl>")
    src, column, dst = sys.argv[1], sys.argv[2], sys.argv[3]
    if column not in VALID_COLUMNS:
        raise SystemExit("column 必须是 %s 之一，收到: %s" % (VALID_COLUMNS, column))

    n = 0
    with open(src, encoding="utf-8") as f, open(dst, "w", encoding="utf-8", newline="") as g:
        for line in f:
            line = line.strip()
            if not line:
                continue
            d = json.loads(line)
            g.write(json.dumps({"receipt_no": d["receipt_no"], "value": d["marked"]},
                               ensure_ascii=False) + "\n")
            n += 1
    print("参数数据 %d 条 -> %s（列 %s）" % (n, dst, column))


if __name__ == "__main__":
    main()