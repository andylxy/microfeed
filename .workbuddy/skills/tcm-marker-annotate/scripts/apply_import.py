# 参数化执行导入：读 gen_import.py 产出的 JSONL，用 ? 占位绑定值，逐条 UPDATE。
# 用法：python apply_import.py <param.jsonl> <column>
# 值走 params（? 占位），不经 SQL 文本拼接 —— 对齐 core-rules「D1 导入一律绑定参数」。
# ⚠️ 写库红线：写前必须停 manage dev（独占 sqlite，WAL 写冲突），或改用 backup API 拷贝演练。
#   确认无 dev server 运行后，设 MF_APPLY_CONFIRM=1 才肯写库（防误触）。
import json, os, sqlite3, sys

VALID_COLUMNS = ("section_text", "section_note")

DB_DEFAULT = (".microfeed/instances/ctwh-881019-xyz/local-state/v3/d1/"
              "miniflare-D1DatabaseObject/"
              "e60aa88374e950a08be5ad11bdf5fb22c7e803a0aa157cfb660080323535bcb8.sqlite")


def main():
    if len(sys.argv) != 3:
        raise SystemExit("用法: python apply_import.py <param.jsonl> <column>")
    src, column = sys.argv[1], sys.argv[2]
    if column not in VALID_COLUMNS:
        raise SystemExit("column 必须是 %s 之一，收到: %s" % (VALID_COLUMNS, column))

    db = os.environ.get("MF_D1_SQLITE", DB_DEFAULT)
    if not os.environ.get("MF_APPLY_CONFIRM"):
        raise SystemExit("拒绝执行：这是写库操作。确认无 dev server 运行后，设 MF_APPLY_CONFIRM=1 再跑。"
                         "（或先用 backup API 拷贝一份演练，见 SKILL.md）")

    sql = "UPDATE book_chapter_body SET %s=? WHERE receipt_no=?" % column  # 列名白名单，值走 ? 绑定
    rows = []
    with open(src, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                d = json.loads(line)
                rows.append((d["value"], d["receipt_no"]))

    c = sqlite3.connect(db)
    try:
        with c:
            c.executemany(sql, rows)
        done = c.execute("SELECT changes()").fetchone()[0]
    finally:
        c.close()
    print("参数化导入完成：列 %s，提交 %d 条（最后 changes=%d）" % (column, len(rows), done))


if __name__ == "__main__":
    main()