import type { CweInfo } from "../../../src/shared/knowledge";
import { cweChipView } from "../cwe-chip";
import { Tooltip } from "./controls/Tooltip";
import { ArrowUpRight } from "./nucleo-icons";

/** A finding's CWE with its name, linked to MITRE's page when the catalogue knows the number. */
export function CweChip({ cwe, info }: { cwe: string; info?: CweInfo }) {
  const view = cweChipView(cwe, info);
  const text = (
    <span className="truncate">
      {view.label}
      {view.name && <span className="fd-chip-name"> · {view.name}</span>}
    </span>
  );
  if (view.href) {
    return (
      <Tooltip content={view.tooltip}>
        <a className="fd-chip fd-chip-link" href={view.href} target="_blank" rel="noopener noreferrer">
          {text}
          <ArrowUpRight size={11} />
        </a>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={view.tooltip}>
      <span className={view.tone === "warn" ? "fd-chip fd-chip-warn" : "fd-chip"}>{text}</span>
    </Tooltip>
  );
}
