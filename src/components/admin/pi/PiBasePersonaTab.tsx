/**
 * Pi 共享底座人设独立页（ADR-0100 D5 的页面归属调整）。
 *
 * 底座人设叠加给全站所有 agent，是全局系统级配置，从 `pi/agents` 页迁出为独立页，
 * 与「每条预设 CRUD」职责分离。本页只管这一份底座：超管见 Textarea + 保存，只读
 * 角色见纯文本。写操作按 canManage prop 显隐，端点仍走 manage 码二次鉴权。
 *
 * 读走 `GET /ajax/pi/base-persona`（拆页新增的独立读端点），写走
 * `PATCH /ajax/pi/base-persona`，两者同守 agents 码（底座与预设同属配置域）。
 */

import {useCallback, useEffect, useState} from "react";

import {showToast} from "@/client/ToastUtils";
import {useTranslation} from "@/client/i18n";
import {Button} from "@/components/ui/button";
import {PageHeader} from "@/components/ui/page-header";
import {Textarea} from "@/components/ui/textarea";
import {ADMIN_URLS} from "@/shared/StringUtils";
import {readErrorMessage} from "./piFormat";

interface BasePersonaResponse {
  basePrompt: string;
}

export function PiBasePersonaTab({canManage}: {canManage: boolean}) {
  const {t} = useTranslation();
  /**
   * 共享底座人设。用 string | null 区分两种态：null = 尚未拉取（编辑区留空待加载）；
   * 空串 = 已加载且底座被主动清空（合法持久值，不回落常量），照常展示空内容。
   */
  const [basePrompt, setBasePrompt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiBasePersona(), {cache: "no-store"});
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      const data = (await res.json()) as BasePersonaResponse;
      setBasePrompt(data.basePrompt ?? "");
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 保存底座人设：PATCH 单行配置，全站所有 agent 立即生效（新建 DO 实例），免部署。
   * 成功后不重新 load——basePrompt 就是本地刚保存的值，避免一次多余请求。
   */
  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(ADMIN_URLS.ajaxPiBasePersona(), {
        method: "PATCH",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({instructions: basePrompt ?? ""}),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, t("common.networkError")));
      showToast(t("common.updated"), "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("common.networkError"), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t("pageTitle.piBasePersona")}
        description={t("pi.basePersona.hint")}
      />

      {/* 底座是全局的，叠加给所有 agent；与「每条 agent 预设」分页管理，职责不混。 */}
      <section className="border-border bg-card rounded-lg border p-4">
        <h2 className="text-sm font-medium">{t("pi.basePersona.title")}</h2>
        <p className="text-muted-foreground mt-1 text-xs">
          {t("pi.basePersona.description")}
        </p>
        {canManage ? (
          <>
            <Textarea
              rows={12}
              className="mt-3"
              value={basePrompt ?? ""}
              onChange={(event) => setBasePrompt(event.target.value)}
            />
            <div className="mt-3 flex justify-end">
              <Button size="sm" onClick={() => void save()} disabled={saving}>
                {t("pi.basePersona.save")}
              </Button>
            </div>
          </>
        ) : (
          <pre className="text-foreground mt-3 max-h-96 overflow-y-auto text-xs leading-5 whitespace-pre-wrap">
            {basePrompt ?? ""}
          </pre>
        )}
      </section>
    </>
  );
}
