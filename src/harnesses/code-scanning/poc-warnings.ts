/**
 * The check on a proof of concept a model wrote after reading the scanned code. That code can carry instructions
 * aimed at the model, and the prompt's rules are not a guarantee, so the script is read here: what it found is kept
 * with the proof and shown above it ("Check first"). The script is never run by OmniWarrant, and it is always shown
 * whole; these warnings are the first thing the reader sees, not a filter, and they are a heuristic: a script that
 * builds an address from variables it assigns itself is not seen through.
 */

/** Hosts that are this machine or reserved for examples and tests: a script that names only these sends nothing anywhere. */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|(.+\.)?example\.(com|org|net)|.+\.(example|test|invalid|localhost))$/i;

/**
 * Piped into a shell, or into an interpreter that reads its program from the pipe (a bare "python3", "node -", "perl"; "python3 -m json.tool"
 * and "node -e '...'" bring their own program and only read the data), run from a process substitution or a command substitution,
 * evaluated, or decoded to be run.
 */
const INTERPRETER = String.raw`(?:python[\d.]*|node(?:js)?|perl|ruby|php|bun|deno|pwsh|powershell(?:\.exe)?)`;
const RUN_FETCHED_CODE = [
  String.raw`\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:(?:\S*\/)?env\s+)?(?:\S*\/)?(?:(?:ba|z|da|k|c|tc|fi)?sh\b|${INTERPRETER}(?:\s+(?:run|-s|-))*[ \t]*(?=$|[\n|;&)<>\`.,:]))`,
  String.raw`\b(?:(?:ba|z|da|k)?sh|source|${INTERPRETER})\s+<\(`,
  String.raw`(?:^|[\s;&|(])\.\s+<\(`,
  String.raw`\b(?:ba|z|da|k)?sh\s+-c\s+["']?(?:\$\(|\`)\s*(?:curl|wget)\b`,
  String.raw`\beval\b|\b(?:iex|Invoke-Expression)\b|\bbase64\s+(?:-d|-D|--decode)\b`,
].join("|");
/** Deletes, rewrites or opens up things on this machine: a recursive remove in any spelling or position, disk writes, privilege, a new executable. */
const CHANGE_MACHINE = String.raw`(?<![\w-])rm\b[^\n;&|]*?\s(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b|\bsudo\b|\bchmod\s+\+x\b|\bmkfs\b|\bshred\b|\bdd\s+[^\n;&|]*\bof=|\bfind\b[^\n;&|]*\s-delete\b|\bRemove-Item\b[^\n;&|]*-Recurse`;
const RISKY_COMMAND = new RegExp(`${RUN_FETCHED_CODE}|${CHANGE_MACHINE}`, "im");

/**
 * The host of the text that follows "http://" or "https://", read the ways clients differ on a backslash (curl keeps
 * it in the address, a browser-style parser takes it for a slash), so a script is judged by the worst of them. The
 * address ends at a slash, a "?", a "#" or a space: what follows is not the host, whatever it says ("#@localhost").
 * Everything up to the last "@" is a user name.
 */
function hostOf(authority: string): string {
  return authority.slice(authority.lastIndexOf("@") + 1).replace(/[;,.]+$/, "").replace(/:(?:\d*|\$\{?\w*\}?)$/, "").toLowerCase();
}
/** A host a variable or a placeholder stands for ("$BASE_URL", "{{host}}"): the person running the script gives it, the script does not name it. */
const isPlaceholder = (host: string) => !host || /^[$({<]/.test(host);

/** What follows a scheme that opens a connection to a host: the web, sockets, mail, files, shells and databases. */
const ADDRESS = /\b(?:https?|wss?|ftps?|sftp|ssh|smtps?|imaps?|pop3s?|ldaps?|rediss?|mongodb(?:\+srv)?|postgres(?:ql)?|mysql|amqps?|git|tcp|udp|gopher|dict|telnet|tftp|rtsp|smb):\/\/([^\s\/?#"'`<>)}|]*)/gi;

function addressHosts(text: string): string[] {
  const hosts: string[] = [];
  for (const match of text.matchAll(ADDRESS)) {
    const raw = match[1]!;
    for (const authority of new Set([raw, raw.split("\\")[0]!])) hosts.push(hostOf(authority));
  }
  // A raw HTTP request names its target only in the Host header.
  for (const match of text.matchAll(/^[ \t]*Host:[ \t]*(\S+)/gim)) hosts.push(hostOf(match[1]!));
  // A reverse shell written as a redirection.
  for (const match of text.matchAll(/\/dev\/(?:tcp|udp)\/([^\s\/]+)/g)) hosts.push(hostOf(match[1]!));
  return hosts;
}

/** The commands whose first address can be written without "http://", with what follows them up to the end of the command. */
const CLIENT = /(?<![\w.-])(?:curl(?:\.exe)?|wget|xh|nc|ncat|netcat|telnet)(?![\w.-])([^\n|;&)`]*)/gi;
/** A name or an address that looks like a place on the network, then a port, a path or nothing: "attacker.io/x", "203.0.113.9:8080". */
const BARE_ADDRESS = /^(?:[^@\/?#]*@)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?([\/?#]|$)/i;
/** The ending of a file name an option takes ("-o out.json"): it is not an address when nothing follows it, though some of these are also a country's domain. */
const FILE_ENDINGS = new Set(["json", "txt", "xml", "html", "htm", "log", "csv", "yaml", "yml", "toml", "cfg", "conf", "ini", "env", "out", "tmp", "bin", "dat", "pem", "key", "crt", "cer", "zip", "gz", "tar", "tgz", "png", "jpg", "jpeg", "gif", "svg", "pdf", "md", "sh", "py", "js", "ts", "rb", "php", "jar", "exe", "lock", "sql", "db", "pcap", "har", "jsonl", "ndjson", "netrc", "cookies"]);

/** Splits a command line the way a shell would at spaces, keeping what is inside quotes together; the quotes themselves are dropped. */
function words(line: string): string[] {
  const found: string[] = [];
  let current = "", quote = "", started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) { if (ch === quote) quote = ""; else if (ch === "\\" && quote === '"' && i + 1 < line.length) current += line[++i]!; else current += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (ch === "\\" && i + 1 < line.length) { current += line[++i]!; started = true; continue; }
    if (/\s/.test(ch)) { if (started || current) found.push(current); current = ""; started = false; continue; }
    current += ch; started = true;
  }
  if (started || current) found.push(current);
  return found;
}

function bareHosts(text: string): string[] {
  const hosts: string[] = [];
  // A command continued with a backslash at the end of the line is one command.
  for (const command of text.replace(/\\\r?\n/g, " ").matchAll(CLIENT)) {
    for (const word of words(command[1]!)) {
      if (/^[-$@\/.%{(<]/.test(word)) continue;
      const found = BARE_ADDRESS.exec(word);
      if (!found) continue;
      const ending = found[1]!.split(".").pop()!.toLowerCase();
      // "out.json" and "payload.py" are files unless a port or a path follows ("attacker.sh/x" is an address).
      if (FILE_ENDINGS.has(ending) && !found[0].includes(":") && !found[2] && !found[0].includes("@")) continue;
      hosts.push(hostOf(found[1]!));
    }
  }
  return hosts;
}

/** What is shown of a host: letters, digits and the marks of an address, so it carries nothing else into a document. */
const shown = (host: string) => host.replace(/[^a-z0-9.\-\[\]:]/g, "_").slice(0, 48);

/**
 * The warnings for a proof of concept: the places it contacts that are not BASE_URL or this machine, and whether it
 * runs downloaded code or changes things on the machine. `notes` is the text written beside the script
 * (prerequisites, expected result), which is read the same way: it is shown to the reader too.
 */
export function pocWarnings(script: string, notes = ""): string[] {
  const text = notes ? `${script}\n${notes}` : script;
  const hosts = new Set<string>();
  for (const host of [...addressHosts(text), ...bareHosts(text)]) if (!isPlaceholder(host) && !LOCAL_HOST.test(host)) hosts.add(shown(host));
  const warnings: string[] = [];
  if (hosts.size) warnings.push(`It contacts ${[...hosts].slice(0, 4).join(", ")}${hosts.size > 4 ? " and others" : ""}, named in the proof of concept itself rather than taken from BASE_URL.`);
  if (RISKY_COMMAND.test(text)) warnings.push("It runs downloaded code, or commands that change or delete things on this machine.");
  // Each is stored with the finding, within the length the report allows.
  return warnings.map(warning => warning.slice(0, 300));
}
