/**
 * Pi 写操作的 404 / 409 收尾：记忆页 5 处、笔记页 2 处，四步固定同形 ——
 * 弹可读文案、收掉发起操作的面板、退出搜索态、重拉列表对齐后端。
 * 文案与要收的面板各不相同，留在调用处当参数。
 */

import {useCallback} from "react";

import {showToast} from "@/client/ToastUtils";

/**
 * 生成收尾函数。`load` 是列表重拉，`exitSearch` 是退出搜索态：搜索结果都是写操作
 * 之前的旧快照，留着会让已被删 / 改的行继续留在屏上。
 *
 * 返回的函数命中 404 / 409 时做完四步并返回 true，调用方直接 `return`；其它状态
 * 返回 false，交回调用方按原有的 `throw new Error(\`HTTP ${status}\`)` 处理。
 *
 * 文案传 `t()` 的结果而不是键名：`scripts/check-i18n.ts` 只认 t 调用里的字符串
 * 字面量参数，键挪进变量就从扫描里消失，拼错的键再没人拦。
 */
export function useStaleWriteSettler(load: () => void, exitSearch: () => void) {
  return useCallback(
    (status: number, message: string, reset?: () => void) => {
      if (status !== 404 && status !== 409) return false;
      showToast(message, "error");
      reset?.();
      exitSearch();
      void load();
      return true;
    },
    [exitSearch, load],
  );
}
