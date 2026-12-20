/**
 * Text helpers for the project documents the dashboard shows: the changelog and the security policy.
 * No imports, so that tests can load this file without the dashboard.
 */

const normalize = (text: string) => text.replace(/\r\n?/g, "\n");

/** The changelog from its first release heading on: the release notes, without the maintainers' how-to above them. */
export function releaseNotes(changelog: string): string {
  const lines = normalize(changelog).split("\n");
  const first = lines.findIndex(line => /^##\s+\[/.test(line));
  return (first < 0 ? lines : lines.slice(first)).join("\n").trim();
}

/** A document without its top-level title, which the dialog shows as its own title. */
export function withoutTitle(markdown: string): string {
  const lines = normalize(markdown).split("\n");
  const first = lines.findIndex(line => line.trim() !== "");
  return (first >= 0 && /^#\s+\S/.test(lines[first]!) ? lines.slice(first + 1) : lines).join("\n").trim();
}
