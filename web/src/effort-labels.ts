import type { ReasoningEffort } from "../../src/shared/efforts";
import { t } from "./i18n";

/** The name of each reasoning effort; which ones a model takes is in shared/efforts. */
export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: t("None"), minimal: t("Minimal"), low: t("Low"), medium: t("Medium@@effort"), high: t("High@@effort"), xhigh: t("Extra high"), max: t("Max@@effort"),
};
