# 功能列表（进程日志）

> 所有功能增加/修改记在这**一张表**里（不是一功能一文件），按日期倒序排。改「状态」列即更新进度。
> 触发词命中（改功能 / 加功能 / 加页面 / 加端点 / 加迁移 / 新增模块）→ 先在这里**加一行**，同时建对应 plan 设计文档并回填链接。
> 字段：**类型** = 新增 / 修改；**状态** = 📋 规划中 / 🔨 进行中 / ✅ 已完成。
> 两层分工：本表行状态 = 进度总开关；plan 设计文档 = 执行细节（落点 / 影响面 / 完成记录证据）。改进度只动本表状态。
> 标 ✅ 前 plan「完成记录」段必须贴真实证据，见 `feature-template.md`；用户可 `/process-log-audit` 抽查。

| 日期 | 类型 | 功能描述 | 关联 Plan | 状态 |
| --- | --- | --- | --- | --- |
| 2026-11-15 | 新增 | 项目级技能 `api-explorer-endpoint`（4 文件：SKILL.md + 2 references + 1 assets）：固化「新增 App 接口登记到 API Explorer」流程，5 组触发词含「把 X 接口加到 API Explorer / API 浏览器」；含两条命名空间必改清单（含 `DOMAIN_RULES` 与 `api-permissions.test.ts`）、4 个 helper 选择表、测试 7 处硬编码清单 + 4 处标题数字、真源核对路径；`src/` 源码零改动 | [plan](./2026-11-15-api-explorer-endpoint-skill.md) | 🔨 进行中 |
| 2026-11-14 | 修改 | API Explorer 详情页补使用示例与参数说明：29 端点各 1 段 curl 派生示例 + 响应示例，参数表覆盖 query 4 条 / body 36 条 / header 4 类，新增 20 个双语叶子键 | [plan](./2026-11-14-api-explorer-usage-examples.md) | ✅ 已完成 |
| 2026-11-14 | 修改 | API Explorer 接入 App 相关功能 API 目录：用分组树展示 29 个 `/api/AppBookRequest/*` + `/api/app/*` 端点（5 分类），恢复 retired v1 后空白的 explorer 页 | [plan](./2026-11-14-api-explorer-app-catalog.md) | ✅ 已完成 |
| 2026-11-14 | 修改 | 本草经疏标记粒度修正·方剂整名 `$f{}`（对齐伤寒样板）：外科手术式补丁只把裸奔成方名就地包 `$f{}`，78 条新增 102 个 `$f{}`（33 去重），原有 `$u{}/$w{}/$x{}` 与卷一历史 `$m{}` 零改动，原文一字未动 | [plan](./2026-11-13-shennong-bencao-markers.md) | ✅ 已完成 |
| 2026-11-14 | 修改 | 卷级启用全量点亮 + `0200` 幂等迁移：`book_chapter` 102 行 `is_enable=0`→1（经疏 77 + 金匮人纪 25），读取层 `getAppBookChapters` 不筛 `is_enable` 保持不变，避免「整本丢卷」回归 | （本轮小改，证据见今日 agent 日志） | ✅ 已完成 |
| 2026-11-14 | 修改 | 本草两书数据层合并 + `0199` 幂等迁移固化：930 行注释并入正文、清空 `section_note`（577 行补 `\n`）；回退读取层误修、同步 601 味测试断言，`$码{}` 标记 12432 前后相等 | [plan](./2026-11-14-bencao-note-leading-newline.md) | ✅ 已完成 |
| 2026-11-13 | 修改 | 中药跳转接别名回退（`findYaoRefByName` 正名直查落空后认 `getDerivedYaoAliases` 别名映射，懒加载整页共享） | （本轮小改，证据见今日 agent 日志） | ✅ 已完成 |
| 2026-11-13 | 修改 | 神农本草经疏·标记标注（按卷分批写入 `$码{}`，先卷之二试点） | [plan](./2026-11-13-shennong-bencao-markers.md) | ✅ 已完成 |
| 2026-11-17 | 修改 | Pi 模块 9 tab UI 重构：参照 talorys 对话/记忆/任务/笔记/定时提醒形态，保留 AdminTreeNavLayout 外壳，Chat/Notes 做局部两栏；优先复用项目 ui/ + admin/shared/ 组件，仅新建缺失原语（Badge/EmptyState/PageHeader/状态 Tabs）；保持项目配色；纯前端派生 tabs/徽章/相对时间/Markdown 只读全做，砍无端点的改 priority 与会话重命名/删除；打字机逐字播放 | [plan](./2026-11-17-pi-ui-redesign.md) | ✅ 已完成 |
| 2026-11-18 | 修改 | Pi 对话页三项修正：transcript 翻正序（最新在底，对齐 talorys）、主区改「固定头 → 消息滚动区 → composer」并去掉重复会话列表、assistant 正文走共享 AdminMarkdownPreview（新增 bare 变体 + skipHtml 拦原始 HTML）、提交后 45 秒轮询宽限窗让回复无需刷新自动出现；打字机改码点计数，新增可测轮询裁决纯函数 | [plan](./2026-11-18-pi-chat-ui-fix.md) | ✅ 已完成 |
| 2026-11-18 | 修改 | Pi 9 tab 布局复刻 talorys 第二期（骨架 + 交互元素）：7 个单列页统一 mx-auto max-w-3xl 居中窄栏、Notes 左栏 lg:w-80；PageHeader/StatusTabs/EmptyState 形态对齐；PiApp 9 tab 加 lucide 图标；Chat 新增欢迎页/会话 hover 重命名删除/assistant 复制/composer 提示；Rule 新增运行筛选 Tabs + 编辑；新增 22 个双语键；typecheck 0 error、i18n 3087/3087、vitest 21/21、CDP 9/9 页通过 | [plan](./2026-11-18-pi-layout-talorys-phase2.md) | ✅ 已完成 |
| 2026-11-18 | 修改 | Pi UI 交互操作复刻 talorys 第三期：任务行点击全字段编辑（PUT tasks/[id]）、记忆行「编辑」原地改（区别于「纠错」新建历史行，PUT facts/[id]）、笔记标题改名（PUT notes/[id] {title}）；补 14 个双语键；顺带修复新建笔记 400 bug（createNote 缺 content 必填字段）；typecheck 0 error、i18n 3101/3101、CDP 三链路（任务/记忆/笔记 各 创建→打开对话框→保存→数据更新）全通过 | [plan](./2026-11-18-pi-interaction-talorys-phase3.md) | ✅ 已完成 |
| <!-- 新功能加在这一行上面，倒序 --> | | | | |
