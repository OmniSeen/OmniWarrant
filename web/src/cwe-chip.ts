import type { CweInfo } from "../../src/shared/knowledge";
import { t } from "./i18n";

/** What the CWE chip of a finding shows, decided from what the finding records and what the server's catalogue said. */
export interface CweChipView {
  /** The number, as it reads on the chip. */
  label: string;
  /** The name from the catalogue, shown after the number. */
  name?: string;
  /** Where the chip goes: MITRE's page for the number. Only a number the catalogue accepted has one. */
  href?: string;
  /** "link" opens MITRE; "warn" is a CWE that is not valid; "plain" is only text. */
  tone: "link" | "warn" | "plain";
  /** Said on hover. */
  tooltip: string;
}

/**
 * The chip beside a finding's severity. A finding the server could not describe (an older response, or none) keeps the plain
 * text it always had. A link is only ever MITRE's address for a number the catalogue accepted: it is built on the server from
 * the number, so a finding cannot point the chip anywhere else.
 */
export function cweChipView(cwe: string, info?: CweInfo): CweChipView {
  if (!info) return { label: cwe, tone: "plain", tooltip: t("The CWE this finding was filed under") };
  if (info.status === "known" && info.url) return { label: info.id, name: info.name, href: info.url, tone: "link", tooltip: t("Open {id} on cwe.mitre.org", { id: info.id }) };
  if (info.status === "listed" && info.url) {
    return { label: info.id, href: info.url, tone: "link", tooltip: t("Open {id} on cwe.mitre.org. OmniWarrant's catalogue has no name for it.", { id: info.id }) };
  }
  if (info.status === "unrecognised") {
    // A new finding keeps CWE-0 and the number it was given; one saved before the check shows that number itself.
    const claimed = info.claimed ?? info.id;
    return {
      label: info.id === "CWE-0" ? t("No valid CWE") : info.id, name: info.id === "CWE-0" ? undefined : t("not in the CWE catalogue"), tone: "warn",
      tooltip: t("{cwe} is not a CWE in OmniWarrant's catalogue, so it is not shown as one.", { cwe: claimed }),
    };
  }
  return { label: t("No CWE"), tone: "plain", tooltip: t("No CWE was recorded for this finding") };
}
