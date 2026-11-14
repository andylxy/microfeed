# 按 profile 从本地 D1 抽「待标原文」-> originals.jsonl（只读探针 mode=ro，绝不写库）。
# 用法：python extract_scope.py <profile> <out_originals.jsonl> [--chapter-like '卷之二\_%']
#   <profile>     = config/<name>.profile.txt（定 source_book_id + column）
#   --chapter-like = 可选，按 book_chapter.chapter_header 精确前缀过滤（含 ESCAPE，防 卷之二 命中 卷之二十）
# 抽取判据（沿用本草经疏两类 body 分列事实）：
#   column=section_text -> 抽 section_note 为空、section_text 非空的无药名类（正文在 section_text）
#   column=section_note -> 抽 section_note 非空的有药名药条（正文在 section_note）
# 注意：一律不按 body.is_enable 筛范围（本草 body.is_enable 语义与字面相反，见 plan §B3）。
import json, os, sqlite3, sys, argparse

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, _HERE)
from annotate import load_profile  # noqa: E402

DB_DEFAULT = (".microfeed/instances/ctwh-881019-xyz/local-state/v3/d1/"
              "miniflare-D1DatabaseObject/"
              "e60aa88374e950a08be5ad11bdf5fb22c7e803a0aa157cfb660080323535bcb8.sqlite")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("profile")
    ap.add_argument("out")
    ap.add_argument("--chapter-like", default=None,
                    help="chapter_header LIKE 模式，含反斜杠转义须在 shell 里用单引号")
    ap.add_argument("--db", default=os.environ.get("MF_D1_SQLITE", DB_DEFAULT))
    args = ap.parse_args()

    prof = load_profile(args.profile)
    bk = prof["source_book_id"]
    col = prof["column"]
    other = "section_note" if col == "section_text" else "section_text"

    # 判据：抽的是「正文真身所在列」。section_text 批 -> 该列非空且 note 空；
    #       section_note 批 -> note 非空。不按 is_enable 过滤。
    if col == "section_text":
        cond = "bcb.section_text IS NOT NULL AND bcb.section_text!='' AND (bcb.section_note IS NULL OR bcb.section_note='')"
    else:
        cond = "bcb.section_note IS NOT NULL AND bcb.section_note!=''"

    sql = ("SELECT bcb.id, bcb.receipt_no, bc.chapter_no, bcb.%s AS body "
           "FROM book_chapter_body bcb JOIN book_chapter bc ON bc.id=bcb.book_chapter_id "
           "WHERE bc.source_book_id=? AND bcb.deleted_at IS NULL AND %s" % (col, cond))
    params = [bk]
    if args.chapter_like:
        sql += " AND bc.chapter_header LIKE ? ESCAPE '\\'"
        params.append(args.chapter_like)
    sql += " ORDER BY bcb.receipt_no"

    c = sqlite3.connect("file:%s?mode=ro" % args.db, uri=True)  # 只读
    rows = c.execute(sql, params).fetchall()
    c.close()

    with open(args.out, "w", encoding="utf-8", newline="") as f:  # newline="" 防 CR 污染
        for rid, rc, cno, body in rows:
            f.write(json.dumps({"id": rid, "receipt_no": rc, "chapter_no": cno,
                                "original": body}, ensure_ascii=False) + "\n")
    print("抽取完成 %d 条 -> %s（书 %s，列 %s，章节过滤 %s）"
          % (len(rows), args.out, bk, col, args.chapter_like or "无"))


if __name__ == "__main__":
    main()