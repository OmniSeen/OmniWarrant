import { Select } from "./controls";
import { LOCALES, locale, setLocale, t } from "../i18n";
import { savedLocale } from "../i18n/translate";

/**
 * The language of the dashboard, a row of Settings > Workspace. The choice is kept in this browser (web/src/i18n/) and takes effect by
 * reloading the page, so it is applied the moment it is chosen. A sentence with no translation yet is shown in English. The names of
 * the languages are written in their own language, so a person who cannot read the page can still find theirs.
 */
export function LanguageRow() {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <label className="settings-row-title" htmlFor="settings-language">{t("Language")}</label>
        <span className="settings-row-desc">{t("The language of the dashboard, kept in this browser. The page reloads when you change it. Anything not translated yet stays in English.")}</span>
      </div>
      <div className="settings-row-control">
        <Select
          id="settings-language"
          aria-label={t("Language")}
          value={locale}
          onValueChange={(next) => setLocale(savedLocale(next))}
          options={LOCALES.map((entry) => ({ value: entry.code, label: entry.label }))}
        />
      </div>
    </div>
  );
}
