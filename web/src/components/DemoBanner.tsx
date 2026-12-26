import { useEffect } from "react";
import { DEMO_BANNER_TEXT, DEMO_BANNER_TITLE } from "../../../src/shared/demo";
import { demoTitle, useDemoMode } from "../demo-mode";
import { t } from "../i18n";
import "./demo-banner.css";

/**
 * The permanent banner of a demonstration (src/demo/). It is drawn over every page, above dialogs, with no button to close it, and it
 * shows as soon as the server's first answer says the data is made up. The tab's title says it too. It is never drawn by the dashboard
 * `omniwarrant` starts: that server does not send the header the banner waits for.
 */
export function DemoBanner() {
  const demo = useDemoMode();
  useEffect(() => {
    if (!demo) return;
    // The stylesheet makes room for the banner from this attribute.
    document.documentElement.dataset.demo = "true";
    document.title = demoTitle(document.title, t(DEMO_BANNER_TITLE));
    return () => { delete document.documentElement.dataset.demo; };
  }, [demo]);
  if (!demo) return null;
  return (
    <div className="demo-banner" role="status">
      <strong>{t(DEMO_BANNER_TITLE)}</strong>
      <span className="demo-banner-text" title={t(DEMO_BANNER_TEXT)}>{t(DEMO_BANNER_TEXT)}</span>
    </div>
  );
}
