/**
 * `src/shared/Pi.ts` 的 Zod 边界（方案 §12）。
 *
 * 这些 schema 是 30 个 ajax 端点与 19 个工具的唯一入参闸门：handler 只判
 * `parsed.success`，没有第二道校验。边界写错的表现是「空标题建出空会话」这种
 * 静默脏数据，不会抛错，所以逐条钉住上下界。
 */

import {describe, expect, it} from "vitest";

import {
  PI_FACT_CONTENT_MAX,
  PI_NOTE_CONTENT_MAX,
  PI_NOTE_CREATE_CONTENT_MAX,
  PI_NOTE_TAGS_MAX,
  PI_NOTE_TAG_DICTIONARY_MAX,
  PI_NOTE_TAG_NAME_MAX,
  PI_PROMPT_MAX_LENGTH,
  piFactCorrectSchema,
  piFactCreateSchema,
  piFactReviewCreateSchema,
  piNoteCreateSchema,
  piNoteOverwriteSchema,
  piNoteTagDictionaryInputSchema,
  piNoteTagDictionarySchema,
  piNoteTagsFieldSchema,
  piNoteUpdateSchema,
  piProjectCreateSchema,
  piProjectUpdateSchema,
  piPromptSchema,
  piRuleCreateSchema,
  piRuleUpdateSchema,
  piSessionCreateSchema,
  piTaskCreateSchema,
  piTaskUpdateSchema,
} from "@/shared/Pi";

/** 反复填同一个字符到指定长度，比 `"a".repeat(n)` 更能看清是哪个字段越界。 */
function fill(length: number): string {
  return "x".repeat(length);
}

describe("piSessionCreateSchema", () => {
  it("空对象通过（标题可省略）", () => {
    expect(piSessionCreateSchema.safeParse({}).success).toBe(true);
  });

  it("纯空白标题被 trim 成空串 → 失败", () => {
    expect(piSessionCreateSchema.safeParse({title: "   "}).success).toBe(false);
  });

  it("200 字通过、201 字失败", () => {
    expect(piSessionCreateSchema.safeParse({title: fill(200)}).success).toBe(true);
    expect(piSessionCreateSchema.safeParse({title: fill(201)}).success).toBe(false);
  });
});

describe("piPromptSchema", () => {
  it("空文本失败（不能提交空 prompt）", () => {
    expect(piPromptSchema.safeParse({text: "", operationId: "op1"}).success).toBe(false);
  });

  it(`文本上界 ${PI_PROMPT_MAX_LENGTH}：等长通过、多 1 字失败`, () => {
    expect(piPromptSchema.safeParse({text: fill(PI_PROMPT_MAX_LENGTH), operationId: "op1"}).success)
      .toBe(true);
    expect(piPromptSchema.safeParse({text: fill(PI_PROMPT_MAX_LENGTH + 1), operationId: "op1"}).success)
      .toBe(false);
  });

  it("缺 operationId 失败（幂等键必填）", () => {
    expect(piPromptSchema.safeParse({text: "hi"}).success).toBe(false);
  });
});

describe("piFactCreateSchema", () => {
  it("空内容与纯空白内容都失败", () => {
    expect(piFactCreateSchema.safeParse({content: ""}).success).toBe(false);
    expect(piFactCreateSchema.safeParse({content: "  \n "}).success).toBe(false);
  });

  it(`内容上界 ${PI_FACT_CONTENT_MAX}`, () => {
    expect(piFactCreateSchema.safeParse({content: fill(PI_FACT_CONTENT_MAX)}).success).toBe(true);
    expect(piFactCreateSchema.safeParse({content: fill(PI_FACT_CONTENT_MAX + 1)}).success).toBe(false);
  });

  it("category / source 各 64 字上界", () => {
    expect(piFactCreateSchema.safeParse({content: "c", category: fill(64)}).success).toBe(true);
    expect(piFactCreateSchema.safeParse({content: "c", category: fill(65)}).success).toBe(false);
    expect(piFactCreateSchema.safeParse({content: "c", source: fill(65)}).success).toBe(false);
  });

  it("status 只接受三档枚举", () => {
    for (const status of ["active", "historical", "uncertain"]) {
      expect(piFactCreateSchema.safeParse({content: "c", status}).success).toBe(true);
    }
    expect(piFactCreateSchema.safeParse({content: "c", status: "deleted"}).success).toBe(false);
  });
});

describe("piFactCorrectSchema", () => {
  it("factId 上界 11 字符（randomShortUUID 的长度）", () => {
    expect(piFactCorrectSchema.safeParse({factId: fill(11), content: "c"}).success).toBe(true);
    expect(piFactCorrectSchema.safeParse({factId: fill(12), content: "c"}).success).toBe(false);
  });

  it("reason 上界 500", () => {
    expect(piFactCorrectSchema.safeParse({factId: "a", content: "c", reason: fill(500)}).success)
      .toBe(true);
    expect(piFactCorrectSchema.safeParse({factId: "a", content: "c", reason: fill(501)}).success)
      .toBe(false);
  });
});

describe("piFactReviewCreateSchema", () => {
  it("relationship 只接受四档枚举", () => {
    for (const relationship of ["contradiction", "possible_update", "supersedes", "refines"]) {
      expect(
        piFactReviewCreateSchema.safeParse({factId: "a", otherId: "b", relationship}).success,
      ).toBe(true);
    }
    expect(
      piFactReviewCreateSchema.safeParse({factId: "a", otherId: "b", relationship: "merge"}).success,
    ).toBe(false);
  });
});

describe("piNoteCreateSchema / piNoteUpdateSchema", () => {
  it("create 必填 title 与 content（方案 §6：title 1–200、content 0–50,000）", () => {
    expect(piNoteCreateSchema.safeParse({}).success).toBe(false);
    expect(piNoteCreateSchema.safeParse({title: "标题"}).success).toBe(false);
    expect(piNoteCreateSchema.safeParse({title: "标题", content: ""}).success).toBe(true);
    expect(piNoteCreateSchema.safeParse({title: "", content: ""}).success).toBe(false);
  });

  it(`create 正文上界 ${PI_NOTE_CREATE_CONTENT_MAX}（patch 才放行到 ${PI_NOTE_CONTENT_MAX}）`, () => {
    expect(piNoteCreateSchema.safeParse({title: "t", content: fill(PI_NOTE_CREATE_CONTENT_MAX)}).success).toBe(true);
    expect(piNoteCreateSchema.safeParse({title: "t", content: fill(PI_NOTE_CREATE_CONTENT_MAX + 1)}).success).toBe(false);
  });

  it("update 的 content 是追加语义：空串拒、非空过", () => {
    expect(piNoteUpdateSchema.safeParse({content: ""}).success).toBe(false);
    expect(piNoteUpdateSchema.safeParse({content: "补一句"}).success).toBe(true);
    expect(piNoteUpdateSchema.safeParse({content: fill(PI_NOTE_CONTENT_MAX + 1)}).success).toBe(false);
  });

  it("update 的 title 不能是空串", () => {
    expect(piNoteUpdateSchema.safeParse({title: ""}).success).toBe(false);
  });

  it("overwrite 允许空串清空（ADR-0085），上界同 patch", () => {
    expect(piNoteOverwriteSchema.safeParse({content: ""}).success).toBe(true);
    expect(piNoteOverwriteSchema.safeParse({content: "整段新正文"}).success).toBe(true);
    expect(piNoteOverwriteSchema.safeParse({content: fill(PI_NOTE_CONTENT_MAX + 1)}).success).toBe(false);
    expect(piNoteOverwriteSchema.safeParse({content: "x", title: ""}).success).toBe(true);
  });
});

describe("piProjectCreateSchema / piProjectUpdateSchema", () => {
  it("create 必填 name（1–200）、status 四态", () => {
    expect(piProjectCreateSchema.safeParse({}).success).toBe(false);
    expect(piProjectCreateSchema.safeParse({name: "项目"}).success).toBe(true);
    expect(piProjectCreateSchema.safeParse({name: ""}).success).toBe(false);
    expect(piProjectCreateSchema.safeParse({name: fill(201)}).success).toBe(false);
    expect(piProjectCreateSchema.safeParse({name: "x", status: "active"}).success).toBe(true);
    expect(piProjectCreateSchema.safeParse({name: "x", status: "unknown"}).success).toBe(false);
  });

  it("update 全字段可选、status 仍受四态约束", () => {
    expect(piProjectUpdateSchema.safeParse({}).success).toBe(true);
    expect(piProjectUpdateSchema.safeParse({status: "archived"}).success).toBe(true);
    expect(piProjectUpdateSchema.safeParse({status: "paused", description: fill(2001)}).success).toBe(false);
  });
});

describe("piTaskCreateSchema", () => {
  // ADR-0094：startAt / dueAt 必填，本组用例只测标题/priority，补一组合法时间作基线。
  const times = {startAt: "2026-11-22 00:00:00", dueAt: "2026-11-23 23:59:59"};

  it("空标题失败、200 字上界", () => {
    expect(piTaskCreateSchema.safeParse({title: "", ...times}).success).toBe(false);
    expect(piTaskCreateSchema.safeParse({title: fill(200), ...times}).success).toBe(true);
    expect(piTaskCreateSchema.safeParse({title: fill(201), ...times}).success).toBe(false);
  });

  it("priority 是四档枚举：数字与未知串全部失败，四档通过", () => {
    // priority 已从 0–9 整数改为四档枚举（ADR-0084），旧数字/未知串都要拒。
    for (const priority of [-1, 10, 1.5, 0, 9, "unknown"]) {
      expect(piTaskCreateSchema.safeParse({title: "t", priority, ...times}).success).toBe(false);
    }
    for (const priority of ["low", "medium", "high", "urgent"]) {
      expect(piTaskCreateSchema.safeParse({title: "t", priority, ...times}).success).toBe(true);
    }
  });

  it("update 允许把 dueAt 显式置 null（清空截止时间）", () => {
    expect(piTaskUpdateSchema.safeParse({dueAt: null}).success).toBe(true);
    // create 不接受 null：新建时没有「清空」语义。
    expect(piTaskCreateSchema.safeParse({title: "t", dueAt: null, startAt: times.startAt}).success).toBe(false);
  });

  it("startAt / dueAt 必填，且 startAt 不得晚于 dueAt（ADR-0094）", () => {
    expect(piTaskCreateSchema.safeParse({title: "t", dueAt: times.dueAt}).success).toBe(false);
    expect(piTaskCreateSchema.safeParse({title: "t", startAt: times.startAt}).success).toBe(false);
    expect(piTaskCreateSchema.safeParse({title: "t", startAt: "", dueAt: times.dueAt}).success).toBe(false);
    expect(piTaskCreateSchema.safeParse({title: "t", startAt: "2026-11-24 00:00:00", dueAt: times.dueAt}).success).toBe(false);
    expect(piTaskCreateSchema.safeParse({title: "t", ...times}).success).toBe(true);
  });

  it("taskType 是 ai_agent / normal 两值枚举（ADR-0094）", () => {
    for (const taskType of ["ai_agent", "normal", undefined]) {
      expect(piTaskCreateSchema.safeParse({title: "t", ...times, taskType}).success).toBe(true);
    }
    expect(piTaskCreateSchema.safeParse({title: "t", ...times, taskType: "unknown"}).success).toBe(false);
  });
});

describe("piRuleCreateSchema / piRuleUpdateSchema", () => {
  it("名称与 scheduleSpec 都不能为空", () => {
    expect(piRuleCreateSchema.safeParse({name: "", scheduleSpec: "daily:09:00"}).success).toBe(false);
    expect(piRuleCreateSchema.safeParse({name: "r", scheduleSpec: "  "}).success).toBe(false);
  });

  it("scheduleSpec 上界 200", () => {
    expect(piRuleCreateSchema.safeParse({name: "r", scheduleSpec: fill(200)}).success).toBe(true);
    expect(piRuleCreateSchema.safeParse({name: "r", scheduleSpec: fill(201)}).success).toBe(false);
  });

  it("kind 只接受三档枚举", () => {
    for (const kind of ["reminder", "digest", "agent_prompt"]) {
      expect(piRuleCreateSchema.safeParse({name: "r", scheduleSpec: "daily:09:00", kind}).success)
        .toBe(true);
    }
    expect(piRuleCreateSchema.safeParse({name: "r", scheduleSpec: "daily:09:00", kind: "push"}).success)
      .toBe(false);
  });

  it("update 全部可选，空对象就能过", () => {
    expect(piRuleUpdateSchema.safeParse({}).success).toBe(true);
  });
});

describe("piNoteTagsFieldSchema（ADR-0086 笔记标签引用）", () => {
  it("重复 id 折叠成唯一集合", () => {
    const parsed = piNoteTagsFieldSchema.safeParse(["a", "a", "b"]);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual(["a", "b"]);
  });

  it("先去重再判上限：11 条但去重后 ≤10 通过（不先被 max 拦成 400）", () => {
    const elevenWithDup = Array.from({length: PI_NOTE_TAGS_MAX + 1}, (_, i) => `t${i % PI_NOTE_TAGS_MAX}`);
    expect(elevenWithDup).toHaveLength(PI_NOTE_TAGS_MAX + 1);
    expect(piNoteTagsFieldSchema.safeParse(elevenWithDup).success).toBe(true);
  });

  it(`去重后仍 > ${PI_NOTE_TAGS_MAX} 条失败`, () => {
    const eleven = Array.from({length: PI_NOTE_TAGS_MAX + 1}, (_, i) => `t${i}`);
    expect(piNoteTagsFieldSchema.safeParse(eleven).success).toBe(false);
  });

  it("空串与超 64 字符的元素失败", () => {
    expect(piNoteTagsFieldSchema.safeParse([""]).success).toBe(false);
    expect(piNoteTagsFieldSchema.safeParse([fill(65)]).success).toBe(false);
    expect(piNoteTagsFieldSchema.safeParse([fill(64)]).success).toBe(true);
  });
});

describe("piNoteTagDictionarySchema / piNoteTagDictionaryInputSchema（ADR-0086 全局字典）", () => {
  const tag = (i: number) => ({id: `id${i}`, name: `n${i}`});

  it(`重复 id 折叠、上限 ${PI_NOTE_TAG_DICTIONARY_MAX}`, () => {
    expect(piNoteTagDictionarySchema.safeParse([tag(0), tag(0)]).success).toBe(true);
    const fifty = Array.from({length: PI_NOTE_TAG_DICTIONARY_MAX}, (_, i) => tag(i));
    expect(piNoteTagDictionarySchema.safeParse(fifty).success).toBe(true);
    const overflow = Array.from({length: PI_NOTE_TAG_DICTIONARY_MAX + 1}, (_, i) => tag(i));
    expect(piNoteTagDictionarySchema.safeParse(overflow).success).toBe(false);
  });

  it(`name 1–${PI_NOTE_TAG_NAME_MAX}、color 必须是 #RRGGBB`, () => {
    expect(piNoteTagDictionarySchema.safeParse([{id: "a", name: ""}]).success).toBe(false);
    expect(piNoteTagDictionarySchema.safeParse([{id: "a", name: fill(PI_NOTE_TAG_NAME_MAX)}]).success).toBe(true);
    expect(piNoteTagDictionarySchema.safeParse([{id: "a", name: fill(PI_NOTE_TAG_NAME_MAX + 1)}]).success).toBe(false);
    expect(piNoteTagDictionarySchema.safeParse([{id: "a", name: "n", color: "#a1b2c3"}]).success).toBe(true);
    expect(piNoteTagDictionarySchema.safeParse([{id: "a", name: "n", color: "red"}]).success).toBe(false);
  });

  it("整份写入载荷要求 {tags: [...]}", () => {
    expect(piNoteTagDictionaryInputSchema.safeParse({tags: [tag(0)]}).success).toBe(true);
    expect(piNoteTagDictionaryInputSchema.safeParse({}).success).toBe(false);
  });
});
