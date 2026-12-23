import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { httpsCaptureView, TUNNEL_REASON } from "../web/src/pages/pentests/https-capture";
import { Traffic } from "../web/src/pages/pentests/PentestRunPage";
import { mergeTraffic } from "../src/harnesses/pentest/traffic";
import type { PentestTraffic } from "../src/shared/pentest";

const recorded = (extra: Record<string, unknown> = {}): PentestTraffic => ({
  requests_allowed: 10,
  https_capture: { mode: "recorded", exchanges: 120, ...extra } as PentestTraffic["https_capture"],
});

test("a run that recorded HTTPS says how many exchanges it kept and which tunnels it could not read", () => {
  const view = httpsCaptureView(recorded({ tunnels: 3, tunnel_reasons: { client_rejected: 2, remembered: 1 }, tunnel_hosts: { "api.pinned.test": "client_rejected", "x.test": "upstream_certificate" } }));
  expect(view?.summary).toBe("Recorded: 120 exchanges · Not recorded (tunnel): 3 connections");
  expect(view?.tunnels).toEqual([
    { host: "api.pinned.test", reason: TUNNEL_REASON.client_rejected! },
    { host: "x.test", reason: TUNNEL_REASON.upstream_certificate! },
  ]);
});

test("a run with no tunnel left unread says only what was recorded, and the singular is the singular", () => {
  expect(httpsCaptureView(recorded({ exchanges: 1, tunnels: 0 }))?.summary).toBe("Recorded: 1 exchange");
  expect(httpsCaptureView(recorded({ exchanges: 0 }))?.summary).toBe("Recorded: 0 exchanges");
  expect(httpsCaptureView(recorded({ exchanges: 5, tunnels: 1 }))?.summary).toBe("Recorded: 5 exchanges · Not recorded (tunnel): 1 connection");
});

test("a run whose HTTPS stayed a tunnel says that, why, and that plain HTTP was recorded", () => {
  const view = httpsCaptureView({ https_capture: { mode: "metadata", reason: "the certificate self-test failed (RuntimeError)", exchanges: 12, tunnels: 4 } });
  expect(view?.summary).toBe("HTTPS not recorded (tunnel): 4 connections · Why: the certificate self-test failed (RuntimeError) · Plain HTTP recorded: 12 exchanges");
  expect(view?.tunnels).toEqual([]);
});

test("exchanges the file had no room for are said, and a reason this version does not know is shown as it is", () => {
  const view = httpsCaptureView(recorded({ tunnels: 1, tunnel_hosts: { "new.test": "a_reason_from_a_newer_engine" }, exchanges_not_written: 7 }));
  expect(view?.summary).toContain("7 exchanges not written, the file reached its size limit");
  expect(view?.tunnels).toEqual([{ host: "new.test", reason: "a_reason_from_a_newer_engine" }]);
});

test("a report that says nothing of HTTPS, or says it in a shape the engine does not write, gives no line", () => {
  expect(httpsCaptureView(undefined)).toBeUndefined();
  expect(httpsCaptureView({})).toBeUndefined();
  expect(httpsCaptureView({ https_capture: { mode: "maybe" } } as unknown as PentestTraffic)).toBeUndefined();
  expect(httpsCaptureView({ https_capture: "yes" } as unknown as PentestTraffic)).toBeUndefined();
  const odd = httpsCaptureView({ https_capture: { mode: "recorded", exchanges: "many", tunnels: -3, tunnel_hosts: { "a.test": 5, "": "client_rejected" }, reason: 7 } } as unknown as PentestTraffic);
  expect(odd).toEqual({ summary: "Recorded: 0 exchanges", tunnels: [] });
});

test("a host called __proto__ or constructor is shown as a host and reads nothing that is not its own", () => {
  const traffic = JSON.parse('{"https_capture":{"mode":"recorded","exchanges":2,"tunnels":2,"tunnel_hosts":{"__proto__":"toString","constructor":"client_rejected"}}}') as PentestTraffic;
  const view = httpsCaptureView(traffic);
  expect(view?.tunnels.map(row => row.host).sort()).toEqual(["__proto__", "constructor"]);
  expect(view?.tunnels.find(row => row.host === "__proto__")?.reason).toBe("toString");
});

test("the run's table shows the HTTPS line with the hosts, and shows none for a run that did not report it", () => {
  const report = (traffic: PentestTraffic) => ({ findings: [], unproven: [], rejected: [], traffic });
  const html = renderToStaticMarkup(createElement(Traffic, { report: report(recorded({ tunnels: 1, tunnel_hosts: { "api.pinned.test": "client_rejected" } })) }));
  expect(html).toContain("HTTPS");
  expect(html).toContain("Recorded: 120 exchanges");
  expect(html).toContain("api.pinned.test");
  expect(html).toContain("did not accept the run&#x27;s certificate");
  expect(renderToStaticMarkup(createElement(Traffic, { report: report({ requests_allowed: 4 }) }))).not.toContain("Recorded:");
});

test("the two parts of a resumed run add their exchanges and tunnels, and the run counts as recorded only when both were", () => {
  const first = { requests_allowed: 5, https_capture: { mode: "recorded", exchanges: 10, tunnels: 1, tunnel_reasons: { client_rejected: 1 }, tunnel_hosts: { "a.test": "client_rejected" } } };
  const second = { requests_allowed: 7, https_capture: { mode: "recorded", exchanges: 4, tunnels: 2, tunnel_reasons: { client_rejected: 1, not_tls: 1 }, tunnel_hosts: { "a.test": "remembered", "b.test": "not_tls" }, exchanges_not_written: 3 } };
  expect(mergeTraffic(first, second).https_capture).toEqual({
    mode: "recorded", exchanges: 14, tunnels: 3, tunnel_reasons: { client_rejected: 2, not_tls: 1 }, tunnel_hosts: { "a.test": "client_rejected", "b.test": "not_tls" },
    exchanges_not_written: 3,
  });
  const failed = { https_capture: { mode: "metadata", reason: "the sandbox could not install the run's certificate, so HTTPS was left as a tunnel", exchanges: 2, tunnels: 5 } };
  const mixed = mergeTraffic(first, failed).https_capture;
  expect(mixed?.mode).toBe("metadata");
  expect(mixed?.reason).toContain("could not install");
  expect(mixed?.exchanges).toBe(12);
});

test("a part that says nothing of HTTPS is left out of the merge, and when neither does the merged traffic says nothing", () => {
  expect(mergeTraffic({ requests_allowed: 1 }, { requests_allowed: 1 })).not.toHaveProperty("https_capture");
  const only = { https_capture: { mode: "recorded", exchanges: 3 } };
  expect(mergeTraffic({ requests_allowed: 1 }, only).https_capture).toEqual({ mode: "recorded", exchanges: 3, tunnels: 0 });
  expect(mergeTraffic({ https_capture: "no" }, [])).not.toHaveProperty("https_capture");
});

test("tunnel hosts of the merge stop at twenty, and a host named __proto__ is kept as a host", () => {
  const hosts = Object.fromEntries(Array.from({ length: 25 }, (_, number) => [`h${number}.test`, "not_tls"]));
  const merged = mergeTraffic({ https_capture: { mode: "recorded", exchanges: 1, tunnel_hosts: hosts } }, JSON.parse('{"https_capture":{"mode":"recorded","tunnel_hosts":{"__proto__":"not_tls"}}}'));
  expect(Object.keys(merged.https_capture!.tunnel_hosts!)).toHaveLength(20);
  const own = mergeTraffic(JSON.parse('{"https_capture":{"mode":"recorded","tunnel_hosts":{"__proto__":"not_tls"}}}'), undefined);
  expect(Object.keys(own.https_capture!.tunnel_hosts!)).toEqual(["__proto__"]);
});
