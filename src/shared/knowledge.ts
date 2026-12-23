/**
 * What the dashboard shows beside a finding's CWE. The catalogue itself (src/core/knowledge.ts) stays on the server:
 * only this small record and the link builder reach the page, so the page never carries the catalogue.
 */

/** MITRE's page for a CWE number, built from the number alone. */
export const cweUrl = (number: number) => `https://cwe.mitre.org/data/definitions/${number}.html`;

/**
 * What the embedded catalogue says about a finding's CWE.
 *
 * - `known`: it is in the catalogue, so it has a name and a link.
 * - `listed`: a real CWE the catalogue's snapshot leaves out (a category such as CWE-264): a link, no name.
 * - `unrecognised`: the number is not a CWE the catalogue knows. A new finding carries CWE-0 and keeps the number it was
 *   given in `claimed`; a finding from before the catalogue shows its stored number in `id` and the same in `claimed`.
 * - `none`: no CWE was given (CWE-0).
 */
export interface CweInfo {
  /** The CWE as the finding records it: "CWE-639", or "CWE-0" when none is usable. */
  id: string;
  status: "known" | "listed" | "unrecognised" | "none";
  name?: string;
  /** Present for `known` and `listed`. Built from the number, never taken from the finding. */
  url?: string;
  /** The number that is not a CWE, when the status is `unrecognised`. */
  claimed?: string;
}
