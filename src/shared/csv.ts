/*
 * CSV for a spreadsheet, made so that a finding cannot run anything when its file is opened.
 *
 * A spreadsheet program reads a cell that begins with =, +, - or @ as a formula, and some also a cell that begins with a tab or a
 * line break (or one that has only spaces before the sign). A finding's title, summary or endpoint comes from a model and from a
 * target, so any of them may begin that way: `=HYPERLINK(...)` in a title is an attack on whoever opens the file, not a finding.
 * Every text cell therefore goes through `csvCell`, which puts an apostrophe in front of such a cell. The apostrophe is how a
 * spreadsheet is told "this is text"; a person who looks at the cell sees it, and nothing in it is evaluated.
 *
 * Numbers are written by `csvNumber` and never go through that: a count or a line number is not text, and `-1` is a number.
 *
 * The file is UTF-8 with a byte order mark (a spreadsheet program that finds none reads the accents of a title wrongly), with
 * CRLF between records, and with a field in quotes when it holds a comma, a quote or a line break (RFC 4180).
 */

/** The longest a cell is written: a spreadsheet keeps 32,767 characters of one and drops the rest without saying so. */
export const MAX_CELL = 32_000;

/** A cell the program would take for a formula: the sign comes first, or after spaces, tabs or line breaks; or it begins with a tab or a carriage return. */
const FORMULA = /^[\t\r\n ]*[=+\-@]|^[\t\r]/;

/**
 * What a cell holds when the record is not as its type says: nothing for a missing value, one line for each item of a list, the JSON of an
 * object. One damaged finding then costs its own cell and not the whole file.
 */
function cellText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(cellText).join("\n");
  if (typeof value === "object") return JSON.stringify(value) ?? "";
  return String(value);
}

/** A text for a cell: a formula is made text with an apostrophe, and a text that is too long for a cell is cut and says so. */
export function csvCell(value: unknown): string {
  const whole = cellText(value);
  const text = whole.length > MAX_CELL ? `${whole.slice(0, MAX_CELL)} [cut]` : whole;
  return FORMULA.test(text) ? `'${text}` : text;
}

/** A number for a cell. Anything that is not a finite number is an empty cell. */
export const csvNumber = (value: number | undefined): string => (typeof value === "number" && Number.isFinite(value) ? String(value) : "");

/** A field as RFC 4180 writes it: quoted, with its quotes doubled, when it holds a comma, a quote or a line break. */
export function csvField(field: string): string {
  return /[",\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
}

/** One record: the fields are written as given, so a text cell is passed through `csvCell` by whoever builds it. */
export const csvLine = (fields: readonly string[]): string => fields.map(csvField).join(",");

/** The byte order mark that tells a spreadsheet program the file is UTF-8. */
export const CSV_BOM = "\uFEFF";

/** A whole file: the byte order mark, a header and the records, each ended by CRLF. */
export function csvText(header: readonly string[], rows: readonly (readonly string[])[]): string {
  return `${CSV_BOM}${[header, ...rows].map(csvLine).join("\r\n")}\r\n`;
}
