-- 0197: `book_info.case_tag` 回填（源 `WorkInfo.Case`）。
--
-- 背景：App `GetNav` 的 `caseTag` 决定客户端行为（1/2/3 隐方药页、5=伤寒显单位页、
-- 9=人纪书），源数据是 netcore `WorkInfo.Case`（字符串数字）。0175 播种 10 行典籍书时
-- `case_tag` 一律写空串，切源后 `getAppNav` 的 `caseTagOf('')` 全部落 0——App 会把每本书
-- 都当成「未知标签」，方药页与单位页的显隐跟着变。2026-11-10 golden 比对发现。
--
-- 回填取值来自本库自有真源 `channels.data._microfeed.case`（10 行逐一有值，与切换前
-- 旧端 wire 逐字相同，也与 netcore 9991 对得上其中的 3/5）。只补空值：后台手工改过的
-- `case_tag` 不被覆盖，重复执行无副作用。
--
-- 另注：`GetAllZhongYao` 的药条源**不**依赖本列（它按源书号 `book_no='400100'` 定位），
-- 见方案 §4 D4。本列只服务 `GetNav.caseTag`。
--
-- rollback:
--   UPDATE book_info SET case_tag = '' WHERE id IN (
--     '5IGM9t76quT', 'q6u5siNb2hT', 'ydyQltIuQv6', 'XNK0VFX39Xv', 'Kcb7X2K5LTh',
--     'ZhuBd0Vj7kl', 'OsOP62cyp3j', 'tZYk25WiJ0R', 'drsRImTi5tv', 'ghBqURJwurj'
--   );

UPDATE book_info
SET case_tag = CASE id
  WHEN '5IGM9t76quT' THEN '5'
  WHEN 'q6u5siNb2hT' THEN '5'
  WHEN 'ydyQltIuQv6' THEN '5'
  WHEN 'XNK0VFX39Xv' THEN '9'
  WHEN 'Kcb7X2K5LTh' THEN '9'
  WHEN 'ZhuBd0Vj7kl' THEN '9'
  WHEN 'OsOP62cyp3j' THEN '3'
  WHEN 'tZYk25WiJ0R' THEN '2'
  WHEN 'drsRImTi5tv' THEN '2'
  WHEN 'ghBqURJwurj' THEN '2'
  ELSE case_tag
END
WHERE id IN (
  '5IGM9t76quT', 'q6u5siNb2hT', 'ydyQltIuQv6', 'XNK0VFX39Xv', 'Kcb7X2K5LTh',
  'ZhuBd0Vj7kl', 'OsOP62cyp3j', 'tZYk25WiJ0R', 'drsRImTi5tv', 'ghBqURJwurj'
)
AND (case_tag IS NULL OR case_tag = '');
