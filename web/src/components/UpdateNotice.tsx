import { useEffect, useState } from "react";
import { Button } from "./controls/Button";
import { RefreshCw, X } from "./icons";
import { Spinner } from "./ui";
import { useStaleBuild } from "../stale-build";
import { installUpdate, loadUpdate, useUpdate } from "../update";
import { t, tServer } from "../i18n";

const dismissedKey = "omniwarrant-update-dismissed";

/**
 * Bottom-right notice. It offers a new version of OmniWarrant with one button to install it, follows
 * the install, and separately tells a tab left open across an update to reload. Reloading and
 * updating are always the user's choice, so nothing they typed is lost.
 */
export function UpdateNotice() {
  const stale = useStaleBuild();
  const { view, target, error } = useUpdate();
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(dismissedKey));
  useEffect(() => {
    void loadUpdate();
    const timer = setInterval(() => void loadUpdate(), 60 * 60_000);
    return () => clearInterval(timer);
  }, []);

  if (target) {
    const step = view?.state === "installing" ? t("Installing OmniWarrant {target}…", { target })
      : view?.state === "restarting" ? t("Restarting on OmniWarrant {target}…", { target })
      : view?.state === "downloading" && view.progress !== undefined ? t("Downloading OmniWarrant {target}… {percent}%", { target, percent: Math.round(view.progress * 100) })
      : t("Downloading OmniWarrant {target}…", { target });
    return (
      <div className="update-notice" role="status">
        <Spinner size={12} />
        <span>{step}</span>
      </div>
    );
  }
  if (stale) {
    return (
      <div className="update-notice" role="status">
        <span>{t("OmniWarrant was updated. Reload to use the latest version.")}</span>
        <Button className="button primary" onClick={() => window.location.reload()}>
          <RefreshCw size={12} />
          {t("Reload")}
        </Button>
      </div>
    );
  }
  if (!view?.available || !view.latest || dismissed === view.latest) return null;
  const dismiss = () => { sessionStorage.setItem(dismissedKey, view.latest!); setDismissed(view.latest!); };
  return (
    <div className="update-notice" role="status">
      <span className="update-notice-text">
        <span>{t("OmniWarrant {latest} is available. You have {current}.", { latest: view.latest, current: view.current })}</span>
        {error && <span className="update-notice-error">{tServer(error)}</span>}
        {!view.canInstall && view.reason && <span className="update-notice-how">{tServer(view.reason)}</span>}
      </span>
      {view.canInstall && (
        <Button className="button primary" onClick={() => void installUpdate()}>
          {error ? t("Try again") : t("Update")}
        </Button>
      )}
      <Button className="icon-button" aria-label={t("Not now")} onClick={dismiss}>
        <X size={12} />
      </Button>
    </div>
  );
}
