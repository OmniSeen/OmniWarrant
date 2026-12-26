import { File, GitHub, IconNavSettings, Monitor, Moon, Sun } from "./icons";
import { DOCS_URL, SOURCE_URL, projectLinks } from "../../../src/shared/identity";
import { LanguageMenu } from "./LanguageMenu";
import { ProjectDocLinks } from "./ProjectDocs";
import type { ThemeChoice } from "../theme";
import { msg, t } from "../i18n";

/** The documentation and source links, only when src/shared/identity.ts has them: OmniWarrant has no address of its own yet. */
const LINKS = projectLinks(DOCS_URL, SOURCE_URL).map(({ kind, label, href }) => ({ href, label, Icon: kind === "docs" ? File : GitHub }));

export type { ThemeChoice };

const THEMES = [
  { value: "system", label: msg("System theme"), Icon: Monitor },
  { value: "light", label: msg("Light theme"), Icon: Sun },
  { value: "dark", label: msg("Dark theme"), Icon: Moon },
] as const;

/**
 * The bottom of the sidebar, shown in place: the Docs and Source code links when
 * they exist, Settings, the language switch and the theme switch. On the collapsed rail the links and the
 * language switch are icons and the theme switch is one button that steps through the three themes.
 */
export function SidebarLinks({
  rail,
  settingsHref,
  active,
  theme,
  onThemeChange,
}: {
  rail: boolean;
  settingsHref: string;
  /** Settings is the current page. */
  active: boolean;
  theme: ThemeChoice;
  onThemeChange: (theme: ThemeChoice) => void;
}) {
  const index = Math.max(0, THEMES.findIndex((item) => item.value === theme));
  const current = THEMES[index]!;
  const next = THEMES[(index + 1) % THEMES.length]!;
  return (
    <>
      {LINKS.map(({ href, label, Icon }) => (
        <a key={href} className="sidebar-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={t(label)} title={rail ? t(label) : undefined}>
          <Icon size={16} />
          <span>{t(label)}</span>
        </a>
      ))}
      <ProjectDocLinks rail={rail} />
      <a className="sidebar-link" href={settingsHref} aria-label={t("Settings")} title={rail ? t("Settings") : undefined} aria-current={active ? "page" : undefined}>
        <IconNavSettings size={16} />
        <span>{t("Settings")}</span>
      </a>
      <LanguageMenu rail={rail} />
      {rail ? (
        <button
          type="button"
          className="sidebar-link sidebar-theme-step"
          aria-label={t("{current}. Switch to {next}", { current: t(current.label), next: t(next.label).toLowerCase() })}
          title={t("{current}. Click for {next}", { current: t(current.label), next: t(next.label).toLowerCase() })}
          onClick={() => onThemeChange(next.value)}
        >
          <current.Icon size={16} />
        </button>
      ) : (
        <div className="sidebar-theme">
          <div className="theme-segments" role="radiogroup" aria-label={t("Theme")}>
            {THEMES.map(({ value, label, Icon }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={theme === value}
                aria-label={t(label)}
                title={t(label)}
                className="theme-segment"
                data-checked={theme === value ? "" : undefined}
                onClick={() => onThemeChange(value)}
              >
                <Icon size={12} />
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
