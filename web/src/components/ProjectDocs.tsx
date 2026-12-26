import { useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import changelog from "../../../CHANGELOG.md?raw";
import security from "../../../SECURITY.md?raw";
import { releaseNotes, withoutTitle } from "../project-docs";
import { Button } from "./controls/Button";
import { Dialog, DialogTitle } from "./controls/Dialog";
import { Notes, ShieldCheck } from "./icons";
import "./project-docs.css";
import { msg, t } from "../i18n";

/**
 * The project's own documents, CHANGELOG.md and SECURITY.md at the repository root, are compiled into
 * the dashboard. Nothing is fetched, so they work offline and send nothing anywhere.
 */
const DOCS = [
  { key: "release-notes", label: msg("Release notes"), Icon: Notes, text: releaseNotes(changelog) },
  { key: "security", label: msg("Report a vulnerability"), Icon: ShieldCheck, text: withoutTitle(security) },
] as const;

const COMPONENTS: Components = {
  // Only web links are followed; anything else (a relative path, a script) renders as text.
  a: ({ href, children }) => /^https?:\/\//i.test(href ?? "")
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <>{children}</>,
  img: ({ alt }) => <>{alt}</>,
};

/** Two entries for the bottom of the sidebar: the release notes, and how to report a vulnerability. */
export function ProjectDocLinks({ rail }: { rail: boolean }) {
  const [open, setOpen] = useState<(typeof DOCS)[number]["key"] | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  const current = DOCS.find(doc => doc.key === open);
  return (
    <>
      {DOCS.map(({ key, label, Icon }) => (
        <button key={key} type="button" className="sidebar-link" aria-label={t(label)} title={rail ? t(label) : undefined} onClick={() => setOpen(key)}>
          <Icon size={16} />
          <span>{t(label)}</span>
        </button>
      ))}
      <Dialog open={current !== undefined} onOpenChange={(next) => { if (!next) setOpen(null); }} className="project-doc-dialog" initialFocus={close}>
        <div className="dialog-header">
          <DialogTitle>{current && t(current.label)}</DialogTitle>
        </div>
        <div className="dialog-body project-doc">
          {current && <Markdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>{current.text}</Markdown>}
        </div>
        <div className="dialog-footer">
          <Button ref={close} className="button" onClick={() => setOpen(null)}>{t("Close")}</Button>
        </div>
      </Dialog>
    </>
  );
}
