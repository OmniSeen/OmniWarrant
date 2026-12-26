import { Menu } from "@base-ui/react/menu";
import { Check, Globe } from "./icons";
import { LOCALES, locale, setLocale, t } from "../i18n";
import { savedLocale } from "../i18n/translate";

/**
 * The language switch at the bottom of the sidebar, just above the theme's (and in the phone's drawer): a globe and the name of the
 * page's language, or the globe alone on the collapsed rail. Its menu lists every language, each written in its own language, so that
 * a person who cannot read the page can still find theirs. A choice is saved and the page reloads, exactly as in Settings > Workspace.
 */
export function LanguageMenu({ rail }: { rail: boolean }) {
  const current = LOCALES.find((entry) => entry.code === locale)!;
  const label = t("Language: {language}", { language: current.label });
  return (
    <Menu.Root>
      <Menu.Trigger className="sidebar-link sidebar-language" aria-label={label} title={rail ? label : undefined}>
        <Globe size={16} />
        <span lang={current.intl}>{current.label}</span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="select-positioner" side="top" align="start" sideOffset={6} collisionPadding={8}>
          <Menu.Popup className="sidebar-menu language-menu">
            <Menu.RadioGroup value={locale} onValueChange={(next) => setLocale(savedLocale(String(next)))}>
              {LOCALES.map((entry) => (
                <Menu.RadioItem key={entry.code} value={entry.code} closeOnClick className="sidebar-menu-item">
                  <span lang={entry.intl}>{entry.label}</span>
                  <Menu.RadioItemIndicator><Check size={14} /></Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
