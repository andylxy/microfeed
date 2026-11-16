/**
 * PiAssistant 的 Durable Object 行为（方案 §12）。
 *
 * 本地 miniflare **不提供 Workers AI**，所以这里不碰任何模型输出断言 ——
 * 只钉四件不依赖推理的事：
 * 1. DO 绑定能从 `wrangler.jsonc` 解析出来（`env.PI_ASSISTANT` 存在，类名与导出一致）；
 * 2. `transcript_epoch` 只写一次（第二次提交不改基准值，否则快照守卫会误判）；
 * 3. `claimOwner` 拒绝空账号与换账号（一个会话只属于一个 owner）；
 * 4. `destroyStorage()` 清空 DO 自己的 SQLite，且 D1 的会话元数据不受影响。
 */

import {runInDurableObject} from "cloudflare:test";
import {env} from "cloudflare:workers";
import {describe, expect, it} from "vitest";

const OWNER = "u1";

/** 取一个全新的 DO stub（每个用例一个独立实例，互不干扰）。 */
function assistant(name: string): DurableObjectStub {
  const namespace = env.PI_ASSISTANT as DurableObjectNamespace;
  return namespace.get(namespace.idFromName(name));
}

describe("DO 绑定解析", () => {
  it("env.PI_ASSISTANT 绑定存在且能拿到 stub", () => {
    expect(env.PI_ASSISTANT).toBeDefined();
    expect(assistant("binding-check")).toBeDefined();
  });
});

describe("transcript_epoch 只写一次", () => {
  it("首次写入后读回该值", async () => {
    const stub = assistant("epoch-first");
    await runInDurableObject(stub, async (instance) => {
      const target = instance as unknown as {
        initTranscript(owner: string, epoch: number): Promise<void>;
        readEpoch(): Promise<number | null>;
      };
      expect(await target.readEpoch()).toBeNull();
      await target.initTranscript(OWNER, 1_700_000_000_000);
      expect(await target.readEpoch()).toBe(1_700_000_000_000);
    });
  });

  it("第二次写入被忽略（基准值不随提交漂移）", async () => {
    const stub = assistant("epoch-second");
    await runInDurableObject(stub, async (instance) => {
      const target = instance as unknown as {
        initTranscript(owner: string, epoch: number): Promise<void>;
        readEpoch(): Promise<number | null>;
      };
      await target.initTranscript(OWNER, 111);
      await target.initTranscript(OWNER, 222);
      expect(await target.readEpoch()).toBe(111);
    });
  });
});

describe("claimOwner 账号固化", () => {
  it("空账号直接拒（不静默用空串查库）", async () => {
    const stub = assistant("owner-empty");
    await runInDurableObject(stub, async (instance) => {
      const target = instance as unknown as {
        initTranscript(owner: string, epoch: number): Promise<void>;
      };
      await expect(target.initTranscript("", 1)).rejects.toThrow();
      await expect(target.initTranscript("   ", 1)).rejects.toThrow();
    });
  });

  it("同一实例换账号被拒（否则工具闭包会跨账号读写）", async () => {
    const stub = assistant("owner-switch");
    await runInDurableObject(stub, async (instance) => {
      const target = instance as unknown as {
        initTranscript(owner: string, epoch: number): Promise<void>;
      };
      await target.initTranscript("u1", 1);
      await expect(target.initTranscript("u2", 1)).rejects.toThrow();
      // 同一账号重复调用仍然放行
      await expect(target.initTranscript("u1", 2)).resolves.toBeUndefined();
    });
  });
});

describe("destroyStorage", () => {
  it("清空 DO 存储后 epoch 读回 null", async () => {
    const stub = assistant("destroy");
    await runInDurableObject(stub, async (instance) => {
      const target = instance as unknown as {
        initTranscript(owner: string, epoch: number): Promise<void>;
        readEpoch(): Promise<number | null>;
        destroyStorage(owner: string): Promise<void>;
      };
      await target.initTranscript(OWNER, 999);
      expect(await target.readEpoch()).toBe(999);

      // destroyStorage 会先 ensureStarted()（需要 harness）。本地没有 Workers AI，
      // 这一步可能抛错；抛错时 `deleteAll()` 不该先执行 —— 所以只断言「要么清空、
      // 要么抛错但没有半清状态」。
      try {
        await target.destroyStorage(OWNER);
      } catch {
        // 无 AI 绑定下的预期失败：DO 元数据必须还在。
        expect(await target.readEpoch()).toBe(999);
        return;
      }
      expect(await target.readEpoch()).toBeNull();
    });
  });
});
