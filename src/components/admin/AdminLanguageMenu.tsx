import {useEffect, useState} from "react";
import {LanguagesIcon} from "lucide-react";
import {detectBrowserLanguage, useTranslation} from "@/client/i18n";

import {Button} from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ADMIN_LANGUAGES,
  ADMIN_LANGUAGE_TAGS,
  type AdminLanguage,
  parseAdminLanguage,
} from "@/shared/AdminLanguage";
import {
  ADMIN_LANGUAGE_CHANGE_EVENT,
  setAdminLanguage,
} from "@/client/admin-language";

export default function AdminLanguageMenu() {
  const {t} = useTranslation();
  const [language, setLanguageState] = useState<AdminLanguage>("en");

  useEffect(() => {
    // 与 i18n 初始化同一套判定：localStorage → cookie → 服务端渲染的 lang → 浏览器语言。
    // 原先只读 localStorage，未设偏好时默认 en，页面却是服务端渲染的中文，
    // 菜单勾在 English 上，用户再点一下就把真偏好写成 en，整页变英文。
    const update = () => setLanguageState(detectBrowserLanguage());
    update();
    window.addEventListener(ADMIN_LANGUAGE_CHANGE_EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(ADMIN_LANGUAGE_CHANGE_EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, []);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("languageMenu.switchLanguage")}
            className="rounded-full"
            size="icon"
            variant="ghost"
          />
        }
      >
        <LanguagesIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>{t("languageMenu.language")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={language}
          onValueChange={(value) => {
            const nextLanguage = parseAdminLanguage(value);
            setLanguageState(nextLanguage);
            setAdminLanguage(nextLanguage);
            window.location.reload();
          }}
        >
          {ADMIN_LANGUAGES.map((code) => (
            <DropdownMenuRadioItem key={code} value={code}>
              {ADMIN_LANGUAGE_TAGS[code]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
