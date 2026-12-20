/**
 * The release notes of a version: the body of its `## [x.y.z]` section in CHANGELOG.md, without the heading and
 * without the blank lines around it. It is undefined when the section is missing or holds nothing but blank lines,
 * so the release workflow can refuse to publish a release with no notes.
 *
 * The heading must be exactly `## [x.y.z]`, alone or followed by a space and a date, so `2.2.0` never picks up the
 * section of `2.2.01` or `2.2.0-rc.1`. The section ends at the next level-2 heading, or at the link definitions
 * (`[x.y.z]: <address>`) that some changelogs keep at the very end.
 */
export function releaseNotes(changelog: string, version: string): string | undefined {
  const lines = changelog.split(/\r\n?|\n/);
  const heading = `## [${version}]`;
  const start = lines.findIndex(line => line.startsWith(heading) && /^(?:\s.*)?$/.test(line.slice(heading.length)));
  if (start < 0) return undefined;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ") || /^\[[^\]]+\]:\s*\S/.test(line)) break;
    body.push(line);
  }
  const blank = (line: string) => line.trim() === "";
  while (body.length && blank(body[0]!)) body.shift();
  while (body.length && blank(body[body.length - 1]!)) body.pop();
  return body.length ? body.join("\n") : undefined;
}
