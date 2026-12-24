/**
 * Phone layout of the dashboard shell. At or below this width the sidebar is a drawer, opened from a top bar,
 * and the lists of scans, pentests, projects and scopes become stacked cards.
 *
 * web/src/mobile.css states the same width in each of its media queries; tests/web/mobile-nav.test.ts fails
 * when the two drift apart.
 */
export const MOBILE_NAV_MAX_WIDTH = 720;
export const MOBILE_NAV_QUERY = `(max-width: ${MOBILE_NAV_MAX_WIDTH}px)`;

/**
 * Whether a click on this link, inside the open drawer, should close it: a link to another place of
 * the dashboard does (the hash route changes, or stays when it is the current page), while a link
 * that opens elsewhere (the documentation, the source code) leaves the menu where it is.
 */
export function linkClosesDrawer(href: string | null | undefined, target?: string | null): boolean {
  if (!href || !href.startsWith("#")) return false;
  return !target || target === "_self";
}
