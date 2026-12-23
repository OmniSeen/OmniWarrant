import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OUTBOUND_FILE, Outbound, type NameLookup } from "../src/core/outbound";
import { OutboundRefusedError, providerHosts, reasonLabel, summarize, type OutboundEntry, type OutboundPolicy } from "../src/shared/outbound";

/**
 * A name the consent dialog asks to look up leaves this machine like any other connection, so it is held to the policy and
 * recorded: the name and how it ended, never what it answered. Nothing here asks a real resolver; the lookup is a fake.
 */

const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))); });

async function gate(strict: boolean, lookup: NameLookup) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-lookup-"));
  homes.push(home);
  const policy: OutboundPolicy = { strict, provider: providerHosts("openai") };
  const outbound = new Outbound({ home, policy: async () => policy, lookup });
  const written = async (): Promise<OutboundEntry[]> => {
    await outbound.flush();
    return (await readFile(join(home, OUTBOUND_FILE), "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => JSON.parse(line) as OutboundEntry);
  };
  return { outbound, written, home };
}

test("a lookup answers with the addresses and records the name, the reason and that it was answered", async () => {
  const asked: string[] = [];
  const { outbound, written } = await gate(false, async host => { asked.push(host); return ["93.184.216.34", "2606:4700:4700::1111"]; });
  expect(await outbound.lookup("target-lookup", "app.example.com")).toEqual(["93.184.216.34", "2606:4700:4700::1111"]);
  expect(asked).toEqual(["app.example.com"]);
  const [entry, ...rest] = await written();
  expect(rest).toEqual([]);
  expect(entry).toMatchObject({ host: "app.example.com", reason: "target-lookup", via: "app", outcome: "done" });
  expect(reasonLabel("target-lookup")).toBe("Target address lookup");
});

test("the record never keeps what the resolver answered, nor anything but the name", async () => {
  const { outbound, home } = await gate(false, async () => ["93.184.216.34", "10.0.0.5"]);
  await outbound.lookup("target-lookup", "app.example.com");
  await outbound.flush();
  const text = await readFile(join(home, OUTBOUND_FILE), "utf8");
  expect(text).not.toContain("93.184.216.34");
  expect(text).not.toContain("10.0.0.5");
  expect(Object.keys(JSON.parse(text.trim()) as object).sort()).toEqual(["at", "host", "outcome", "reason", "via"]);
});

test("a name that does not exist is an answer, and a resolver that does not answer is a failure that is recorded and thrown", async () => {
  const none = await gate(false, async () => []);
  expect(await none.outbound.lookup("target-lookup", "gone.example.com")).toEqual([]);
  expect((await none.written()).map(entry => entry.outcome)).toEqual(["done"]);

  const broken = await gate(false, async () => { throw new Error("the resolver did not answer"); });
  await expect(broken.outbound.lookup("target-lookup", "app.example.com")).rejects.toThrow("the resolver did not answer");
  expect((await broken.written()).map(entry => [entry.host, entry.outcome])).toEqual([["app.example.com", "failed"]]);
});

test("strict offline mode refuses the lookup before anything is asked, and the refusal is recorded", async () => {
  let asked = 0;
  const { outbound, written } = await gate(true, async () => { asked++; return ["93.184.216.34"]; });
  const refused = await outbound.lookup("target-lookup", "app.example.com").catch(error => error);
  expect(refused).toBeInstanceOf(OutboundRefusedError);
  expect((refused as OutboundRefusedError).host).toBe("app.example.com");
  expect((refused as Error).message).toContain("Strict offline mode is on");
  expect(asked).toBe(0);
  expect((await written()).map(entry => [entry.host, entry.reason, entry.outcome])).toEqual([["app.example.com", "target-lookup", "refused"]]);
  // The record sums them up as refused, not as a connection.
  expect(summarize(await written())).toMatchObject([{ host: "app.example.com", reason: "target-lookup", calls: 0, refused: 1 }]);
});

test("a gate nobody asked a lookup of has recorded nothing, so nothing looks anything up by itself", async () => {
  let asked = 0;
  const { outbound, written } = await gate(false, async () => { asked++; return []; });
  await outbound.flush();
  expect(await written()).toEqual([]);
  expect(asked).toBe(0);
});
