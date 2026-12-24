import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { MOBILE_NAV_QUERY, linkClosesDrawer } from "../mobile-nav";
import { Button } from "./controls/Button";
import { PanelLeftOpen, Search, X } from "./icons";
import { OmniWarrantMark } from "./OmniWarrantMark";
import { t } from "../i18n";

// Its styles are in web/src/mobile.css, loaded last (main.tsx) so that they win over the desktop sidebar's.

/** True while the window is as narrow as a phone's: the sidebar is then a drawer (mobile-nav.ts). */
export function useMobileNav() {
  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE_NAV_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia(MOBILE_NAV_QUERY);
    const change = () => setMobile(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return mobile;
}

/** The bar across the top of a phone: the menu button, the brand and Find. */
export function MobileBar({
  menuRef,
  open,
  onMenu,
  onFind,
}: {
  menuRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onMenu: () => void;
  onFind: () => void;
}) {
  return (
    <header className="mobile-bar">
      <Button ref={menuRef} className="icon-button mobile-bar-button" aria-label={t("Open menu")} aria-haspopup="dialog" aria-expanded={open} onClick={onMenu}>
        <PanelLeftOpen size={18} />
      </Button>
      <a href="#/" className="brand" aria-label={t("OmniWarrant home")}>
        <OmniWarrantMark size={18} />
        <span className="brand-name">OmniWarrant</span>
      </a>
      <Button className="icon-button mobile-bar-button" aria-label={t("Find")} onClick={onFind}>
        <Search size={16} />
      </Button>
    </header>
  );
}

/**
 * On a phone, the sidebar (the children) slides in over the page from the left, with every label, and
 * closes on Escape, on a tap outside it, on the close button and on a link to another page. On a wider
 * window it is not a drawer: the sidebar is drawn in place, as before.
 */
export function NavDrawer({
  enabled,
  open,
  onOpenChange,
  returnFocus,
  children,
}: {
  enabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What takes the focus back when the drawer closes: the button that opened it. */
  returnFocus: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  if (!enabled) return <>{children}</>;
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="dialog-backdrop nav-drawer-backdrop" />
        <BaseDialog.Popup
          className="nav-drawer"
          finalFocus={returnFocus}
          onClick={(event) => {
            const link = event.target instanceof Element ? event.target.closest("a") : null;
            if (link && linkClosesDrawer(link.getAttribute("href"), link.getAttribute("target"))) onOpenChange(false);
          }}
        >
          <BaseDialog.Title className="sr-only">{t("Menu")}</BaseDialog.Title>
          <BaseDialog.Description className="sr-only">{t("The pages of OmniWarrant, its settings and the theme.")}</BaseDialog.Description>
          <BaseDialog.Close className="icon-button nav-drawer-close" aria-label={t("Close menu")}>
            <X size={16} />
          </BaseDialog.Close>
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
