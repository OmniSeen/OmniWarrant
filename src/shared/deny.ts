/**
 * The owner's exclusion list: hosts, domains and addresses a test must never reach, even where the scope covers them.
 * A scope such as *.example.com also covers a payment or production host; the egress proxy refuses every request to
 * an excluded one, and a refusal always wins over the scope. The engine reads the same entries the same way
 * (src/harnesses/pentest/engine/src/ph4/deny.py), and so does the proxy's own copy; the cases all three run are in
 * src/harnesses/pentest/engine/tests/deny_cases.json.
 *
 * One entry is one of:
 *   host      pay.example.com                  that name only
 *   suffix    *.pay.example.com                that name and everything under it
 *   address   203.0.113.5   [2001:db8::1]      one address
 *   range     10.0.0.0/8    2001:db8::/32      every address in the range
 *
 * A host, a suffix or an address may end in :port ("pay.example.com:8443", "[2001:db8::1]:22"), and then only that
 * port is excluded. A range has no port. An entry that cannot be read is an error, never skipped: a list that
 * silently dropped a rule would let the test reach what the owner excluded.
 *
 * This file checks and normalizes the list when a pentest is saved, and finds out whether the target itself is
 * excluded (a test that could not send one request). The proxy does the real matching, on every request, and also
 * on every address a name resolves to; names are never resolved here.
 */
import { say } from "./i18n-mark";

export const MAX_DENY_RULES = 100;
export const MAX_DENY_RULE_LENGTH = 300;
/** This machine's own names are one place: excluding one of them excludes all. */
const LOCAL_ALIASES: readonly string[] = ["localhost", "127.0.0.1", "::1", "host.docker.internal"];

export type DenyKind = "host" | "suffix" | "address" | "range";

export interface DenyRule {
  /** The normalized entry: what is stored and handed to the proxy. */
  text: string;
  kind: DenyKind;
  /** The name, for a host or a suffix. */
  name: string;
  /** The one port that is excluded, or null for every port. */
  port: number | null;
  /** 4 or 6 for an address or a range, 0 for a name. */
  version: 0 | 4 | 6;
  /** The first and last address of an address or a range. */
  first: bigint;
  last: bigint;
}

export type DenyParse = { rule: DenyRule; error?: undefined } | { rule?: undefined; error: string };

const NOT_ONE_ENTRY = /[\s,\u0000-\u001f\u007f]/;
const NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
const BRACKETED = /^\[([^\]]*)\](?::([0-9]{1,5}))?$/;
const PREFIX = /^(0|[1-9][0-9]{0,2})$/;
const PORT = /^[0-9]{1,5}$/;
const HEXTET = /^[0-9a-f]{1,4}$/;
/** The top 96 bits of an address behind the NAT64 prefix 64:ff9b::/96, as a number shifted right by 32. */
const NAT64 = (0x0064n << 80n) | (0xff9bn << 64n);
const MAPPED = 0xffffn;

function ipv4(text: string): bigint | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0n;
  for (const part of parts) {
    // Plain decimal, no leading zeros: tools read "010" as octal or as ten, and "127.1" in other ways again.
    if (!PREFIX.test(part) || Number(part) > 255) return undefined;
    value = (value << 8n) | BigInt(part);
  }
  return value;
}

function ipv6(text: string): bigint | undefined {
  if (!text.includes(":")) return undefined;
  let body = text;
  const lastColon = body.lastIndexOf(":");
  const tail = body.slice(lastColon + 1);
  if (tail.includes(".")) {
    const embedded = ipv4(tail);
    if (embedded === undefined) return undefined;
    body = `${body.slice(0, lastColon + 1)}${(embedded >> 16n).toString(16)}:${(embedded & 0xffffn).toString(16)}`;
  }
  const halves = body.split("::");
  if (halves.length > 2) return undefined;
  const groups = (part: string): number[] | undefined => {
    if (part === "") return [];
    const out: number[] = [];
    for (const group of part.split(":")) {
      if (!HEXTET.test(group)) return undefined;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const head = groups(halves[0]!);
  if (!head) return undefined;
  let all: number[];
  if (halves.length === 2) {
    const rest = groups(halves[1]!);
    // "::" stands for at least one group of zeros.
    if (!rest || head.length + rest.length > 7) return undefined;
    all = [...head, ...new Array<number>(8 - head.length - rest.length).fill(0), ...rest];
  } else {
    if (head.length !== 8) return undefined;
    all = head;
  }
  return all.reduce((value, group) => (value << 16n) | BigInt(group), 0n);
}

/** An address written as text (a zone after % is ignored). An IPv4-mapped IPv6 address is the IPv4 address it carries. */
function address(text: string): { version: 4 | 6; value: bigint } | undefined {
  const clean = text.split("%", 1)[0]!;
  const six = ipv6(clean);
  if (six !== undefined) return six >> 32n === MAPPED ? { version: 4, value: six & 0xffffffffn } : { version: 6, value: six };
  const four = ipv4(clean);
  return four === undefined ? undefined : { version: 4, value: four };
}

function showV4(value: bigint): string {
  return [24n, 16n, 8n, 0n].map(shift => String((value >> shift) & 0xffn)).join(".");
}

/** The shortest form, as the engine's ipaddress module writes it: the first longest run of zero groups becomes "::". */
function showV6(value: bigint): string {
  const groups = Array.from({ length: 8 }, (_, index) => Number((value >> BigInt((7 - index) * 16)) & 0xffffn));
  let start = -1, length = 0;
  for (let index = 0; index < 8;) {
    if (groups[index] !== 0) { index++; continue; }
    let end = index;
    while (end < 8 && groups[end] === 0) end++;
    if (end - index > length) { start = index; length = end - index; }
    index = end;
  }
  const hex = (items: number[]) => items.map(group => group.toString(16)).join(":");
  return length < 2 ? hex(groups) : `${hex(groups.slice(0, start))}::${hex(groups.slice(start + length))}`;
}

const show = (version: 4 | 6, value: bigint) => (version === 4 ? showV4(value) : showV6(value));
const withPort = (base: string, port: number | null) => (port === null ? base : `${base}:${port}`);
const shown = (text: string) => text.slice(0, 80);

function portError(entry: string): DenyParse {
  return { error: say("\"{entry}\" must have a port between 1 and 65535, or none.", { entry }) };
}

/** Reads one entry. The error says what is wrong and what to write instead. */
export function parseDenyRule(value: unknown): DenyParse {
  if (typeof value !== "string") return { error: say("Each excluded host must be written as text.") };
  // Only plain spaces, tabs and line breaks around an entry are dropped; any other odd character is an error.
  const text = value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "").toLowerCase();
  const entry = shown(text);
  if (!text) return { error: say("An excluded host can't be empty.") };
  if (text.length > MAX_DENY_RULE_LENGTH || NOT_ONE_ENTRY.test(text)) {
    return { error: say("\"{entry}\" must be one host, address or range, without commas, spaces or control characters. Write one per line, or separate them with commas.", { entry }) };
  }

  if (text.includes("/")) {
    const slash = text.indexOf("/");
    const base = text.slice(0, slash).split("%", 1)[0]!, bits = text.slice(slash + 1);
    if (text.startsWith("[")) return { error: say("\"{entry}\" must be an address range such as 10.0.0.0/8, without brackets. A path or a URL can't be excluded.", { entry }) };
    // The address is read as written: an IPv4-mapped IPv6 range becomes an IPv4 range only once its length is applied.
    const six = ipv6(base);
    const four = six === undefined ? ipv4(base) : undefined;
    const limit = six !== undefined ? 128 : 32;
    const prefix = PREFIX.test(bits) ? Number(bits) : Number.NaN;
    if ((six === undefined && four === undefined) || !(prefix <= limit)) {
      return { error: say("\"{entry}\" must be an address range such as 10.0.0.0/8. A path or a URL can't be excluded, only hosts, addresses and ranges.", { entry }) };
    }
    const everyAddress = { error: say("\"{entry}\" would cover every address, so it can't be used. A range must be narrower than /0.", { entry }) };
    if (prefix === 0) return everyAddress;
    const hostBits = BigInt(limit - prefix);
    const first = ((six ?? four!) >> hostBits) << hostBits;
    if (six !== undefined && prefix >= 96 && first >> 32n === MAPPED) {
      // ::ffff:0:0/96 is every IPv4 address, as 0.0.0.0/0 is.
      return prefix === 96 ? everyAddress : rangeRule(4, first & 0xffffffffn, prefix - 96, 32);
    }
    return rangeRule(six !== undefined ? 6 : 4, first, prefix, limit);
  }

  let port: number | null = null;
  let host: string;
  if (text.startsWith("[")) {
    const bracketed = BRACKETED.exec(text);
    if (!bracketed) return { error: say("\"{entry}\" must be an address in brackets, such as [2001:db8::1], with an optional :port.", { entry }) };
    host = bracketed[1]!;
    if (bracketed[2]) {
      port = Number(bracketed[2]);
      if (port < 1 || port > 65535) return portError(entry);
    }
    if (!host.includes(":")) return { error: say("\"{entry}\" puts a name in brackets. Brackets are for an IPv6 address, so a host name must be written without them.", { entry }) };
  } else if (text.split(":").length - 1 >= 2) {
    host = text;
  } else if (text.includes(":")) {
    const colon = text.indexOf(":");
    host = text.slice(0, colon);
    const portText = text.slice(colon + 1);
    if (!PORT.test(portText)) return { error: say("\"{entry}\" must end in a port number, such as :8443, or have no port.", { entry }) };
    port = Number(portText);
    if (port < 1 || port > 65535) return portError(entry);
  } else {
    host = text;
  }

  const ip = address(host);
  if (ip) {
    const canonical = show(ip.version, ip.value);
    const bare = ip.version === 6 ? `[${canonical}]` : canonical;
    return { rule: { text: withPort(bare, port), kind: "address", name: "", port, version: ip.version, first: ip.value, last: ip.value } };
  }
  if (host.includes(":")) return { error: say("\"{entry}\" is not a valid address. An IPv6 address must be written like 2001:db8::1, and a host name has no more than one :port.", { entry }) };

  const suffix = host.startsWith("*.");
  const name = (suffix ? host.slice(2) : host).replace(/\.+$/, "");
  if (!name || !NAME.test(name) || name.length > 253 || name.split(".").some(label => label.length > 63)) {
    return { error: say("\"{entry}\" is not a host name. It must look like pay.example.com, *.pay.example.com, 203.0.113.5 or 10.0.0.0/8 (an international name is written in punycode).", { entry }) };
  }
  if (/^[0-9]+$/.test(name.slice(name.lastIndexOf(".") + 1))) {
    return { error: say("\"{entry}\" must be a complete address such as 203.0.113.5, or a name. A partly written address is read in different ways by different tools.", { entry }) };
  }
  return { rule: { text: withPort(suffix ? `*.${name}` : name, port), kind: suffix ? "suffix" : "host", name, port, version: 0, first: 0n, last: 0n } };
}

function rangeRule(version: 4 | 6, first: bigint, prefix: number, size: number): DenyParse {
  const last = first | ((1n << BigInt(size - prefix)) - 1n);
  return { rule: { text: `${show(version, first)}/${prefix}`, kind: "range", name: "", port: null, version, first, last } };
}

/** Reads a whole list: every entry must be valid, the list is limited, and repeats are kept once, in the order written. */
export function parseDenyList(entries: unknown): { rules: DenyRule[]; error?: undefined } | { rules?: undefined; error: string } {
  if (entries === undefined || entries === null) return { rules: [] };
  if (!Array.isArray(entries)) return { error: say("The excluded hosts must be a list of hosts, addresses or ranges.") };
  if (entries.length > MAX_DENY_RULES) return { error: say("The list of excluded hosts can't have more than {count} entries.", { count: MAX_DENY_RULES }) };
  const rules = new Map<string, DenyRule>();
  for (const entry of entries) {
    const parsed = parseDenyRule(entry);
    if (parsed.error !== undefined) return { error: parsed.error };
    if (!rules.has(parsed.rule.text)) rules.set(parsed.rule.text, parsed.rule);
  }
  return { rules: [...rules.values()] };
}

/** The normalized entries of a valid list. Throws the sentence `denyError` would give for one that is not. */
export function normalizeDeny(entries: unknown): string[] {
  const parsed = parseDenyList(entries);
  if (parsed.error !== undefined) throw new Error(parsed.error);
  return parsed.rules.map(rule => rule.text);
}

/** What a person typed or pasted, as entries: separated by commas, spaces or line breaks. */
export const splitDeny = (text: string): string[] => text.split(/[\s,]+/).map(item => item.trim()).filter(Boolean);

function reached(ip: { version: 4 | 6; value: bigint }): { version: 4 | 6; value: bigint }[] {
  if (ip.version === 6 && ip.value >> 32n === NAT64) return [ip, { version: 4, value: ip.value & 0xffffffffn }];
  return [ip];
}

/** The first entry that excludes this address on this port, or undefined. A literal address, with or without brackets. */
export function denyMatchAddress(text: string, port: number | null, rules: readonly DenyRule[]): DenyRule | undefined {
  const ip = address(text.trim().replace(/^[[\]]+|[[\]]+$/g, "").toLowerCase());
  if (!ip) return undefined;
  const candidates = reached(ip);
  return rules.find(rule => rule.version !== 0 && (rule.port === null || rule.port === port)
    && candidates.some(candidate => candidate.version === rule.version && candidate.value >= rule.first && candidate.value <= rule.last));
}

/** The first entry that excludes this host name or address literal on this port, or undefined. Resolves nothing. */
export function denyMatch(host: string, port: number | null, rules: readonly DenyRule[]): DenyRule | undefined {
  const name = host.trim().replace(/^[[\]]+|[[\]]+$/g, "").toLowerCase().replace(/\.+$/, "");
  if (!name) return undefined;
  for (const place of LOCAL_ALIASES.includes(name) ? LOCAL_ALIASES : [name]) {
    if (address(place)) {
      const hit = denyMatchAddress(place, port, rules);
      if (hit) return hit;
      continue;
    }
    const hit = rules.find(rule => (rule.kind === "host" || rule.kind === "suffix") && (rule.port === null || rule.port === port)
      && (place === rule.name || (rule.kind === "suffix" && place.endsWith(`.${rule.name}`))));
    if (hit) return hit;
  }
  return undefined;
}

/** The entry that excludes the engagement's own target (host and port), or undefined. */
export function denyTarget(targetUrl: string, rules: readonly DenyRule[]): DenyRule | undefined {
  let url: URL;
  try { url = new URL(targetUrl); } catch { return undefined; }
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  return denyMatch(url.hostname, port, rules);
}

/**
 * Why a pentest cannot be saved or run with this list, as a sentence for the person: an entry that cannot be read, or
 * an entry that covers the target itself (that test could not send one request). Undefined when the list is fine.
 * The wording keeps "can't" and "must": the dashboard server turns messages like these into a 400.
 */
export function denyError(targetUrl: string, entries: readonly string[] | undefined): string | undefined {
  const parsed = parseDenyList(entries ?? []);
  if (parsed.error !== undefined) return parsed.error;
  const covering = denyTarget(targetUrl, parsed.rules);
  if (!covering) return undefined;
  let host = targetUrl;
  try { host = new URL(targetUrl).hostname; } catch { /* shown as written */ }
  return say("The target's host {host} is on the excluded list ({rule}), so nothing could be tested. The target must not be excluded: remove that entry or choose another target.", { host, rule: covering.text });
}
