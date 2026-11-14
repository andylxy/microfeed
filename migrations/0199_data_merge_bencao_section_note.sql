-- 0199_data_merge_bencao_section_note.sql
--
-- 背景：神农本草经疏（book_no=400100）与神农本草经・(人纪)（book_no=9020000）
-- 两本书的 book_chapter_body 把「编号+药名」标题放在 section_text、正文/笺注放在
-- section_note。后台看板与前台阅读页按两列分别读取；用户要求把注释追加到正文
-- 下方、注释列为空，格式保持原样（$码{} 标记、前导缩进、段内换行一字不改）。
--
-- 处理范围：bencao_yao_name 非空的 930 行（实测 545 + 385，全库只属这两本书），
-- 且行级 / 章级 / 书级都未软删。分隔符只在正文末尾与注释首部都不带换行时补
-- 一个 char(10)；任一侧已有换行则直接拼接，避免多出空行（353 行保持原样，
-- 577 行补换行）。930 行里含 \r 的行数为 0，单个 \n 不会与原有 CR 冲突。
--
-- 幂等：WHERE section_note IS NOT NULL AND section_note != '' 让已合并行自动跳过，
-- 重复执行无副作用。SQLite 单条 UPDATE 的所有 SET 右值取更新前的行值，故
-- section_note = NULL 不影响前一段拼接表达式读取原 section_note。
--
-- 连带影响：getAppAllYao 把 section_text 当药名标题、section_note 当正文按 \r\n
-- 聚合 601 味药；清空注释列后，注释全文随 title 一并返回（内容不丢），每味文本
-- 末尾多 1~2 个 \r\n、标题与正文之间由 \r\n 变为 \n。tcm-app-reads.test.ts 的
-- 真实种子断言已同步到该形态。getAppChapterContent 的 text 变成合并后全文，
-- 会员档 note 变 null；App 按 signatureId 缓存后不重拉既有内容。
--
-- type = data。
-- rollback: 本合并不可逆。section_note 置 NULL 后无法从 section_text 精确拆回
--   （353 行两侧原本已有换行、没有唯一分隔符；577 行的分隔 \n 与正文内换行同形）。
--   需要回滚时从 0182_seed_book_chapter_rows.sql 的 book_chapter_body 种子或
--   11-13 导入源重建这两本书的正文行。不要按第一个 \n 反拆，那会把正文首行
--   误当成标题、并把原本自带的换行吃掉。

UPDATE book_chapter_body
SET section_text = coalesce(section_text, '') ||
      (CASE
         WHEN substr(coalesce(section_text, ''), -1) IN (char(10), char(13)) THEN ''
         WHEN substr(section_note, 1, 1) IN (char(10), char(13)) THEN ''
         ELSE char(10)
       END) || section_note,
    section_note = NULL
WHERE deleted_at IS NULL
  AND bencao_yao_name IS NOT NULL AND bencao_yao_name != ''
  AND section_note IS NOT NULL AND section_note != ''
  AND book_chapter_id IN (
    SELECT bc.id FROM book_chapter bc
    JOIN book_info bi ON bi.book_no = bc.source_book_legacy_id
    WHERE bi.book_no IN ('400100', '9020000')
      AND bc.deleted_at IS NULL AND bi.deleted_at IS NULL
  );
