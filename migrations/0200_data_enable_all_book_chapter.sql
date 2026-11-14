-- 0200_data_enable_all_book_chapter.sql
--
-- 背景：book_chapter.is_enable 是卷级的展示开关（迁移 0181/0182 从源 .NET 的
-- Status.ENABLE 保真导入，导入时全量含禁用）。App 端目录读取 getAppBookChapters
-- 此前刻意不筛 is_enable（见 src/server/tcm/reads.ts 注释：筛了会让禁用卷在 App
-- 整本消失），但仍有一批源数据里 is_enable = 0 的卷悬空。用户要求把这些禁用卷
-- 全部点亮为启用，使目录数据层全量可用；读取层过滤不变（仍不筛 is_enable，
-- 是否展示由数据本身决定）。
--
-- 处理范围：book_chapter 中 is_enable = 0 且未软删的行。实测分布（2026-11-14
-- 本地真库）：只有两本书有禁用卷——神农本草经疏（book_no=400100）77 行、
-- 金匮要略・(人纪)（book_no=9020000）25 行，合计 102 行；其余 8 本书全部 is_enable = 1。
--
-- 幂等：WHERE is_enable = 0 让已启用行自动跳过，重复执行无副作用（第二次起 0 行受影响）。
--
-- 连带影响：这两本书的目录在数据层变为全量启用。因 getAppBookChapters 不筛
-- is_enable，App 目录条数实际不变（此前就全量返回）；改变的是后台看板的
-- isEnable 标记与任何按 is_enable 过滤的读取口径——点亮后这些卷在「启用」侧。
-- book_chapter_body（行级）的 is_enable 不在本次范围，未触碰。

UPDATE book_chapter
SET is_enable = 1,
    updated_at = datetime('now')
WHERE deleted_at IS NULL
  AND is_enable = 0;

-- rollback: 可逆。回退时把本次点亮的卷重新置 0。因迁移只改 is_enable 一列且
-- updated_at 会变，无法凭 updated_at 反查「哪些是本次点亮的」，回退按处理范围
-- 的书口径还原（经疏 400100 与金匮要略人纪 9020000 里、原本禁用的那批卷）。
-- 若当时只部分点亮，需从源 .NET 的 Status.ENABLE 重新比对 chapter_section 后还原。
--
-- rollback:
-- UPDATE book_chapter
-- SET is_enable = 0, updated_at = datetime('now')
-- WHERE deleted_at IS NULL AND is_enable = 1
--   AND source_book_legacy_id IN ('400100', '9020000');
