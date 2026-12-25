import { afterEach, expect, spyOn, test } from "bun:test";
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { customEndpointSchema, endpointAddress, type CustomEndpoint } from "../src/shared/providers";
import { isLoopbackHost, normalizeHost } from "../src/shared/outbound";

const ID = "11111111-2222-4333-8444-555555555555";
const endpoint = (baseUrl: string, auth: CustomEndpoint["auth"] = "bearer", id = ID): CustomEndpoint => ({ id, name: "Gateway", baseUrl, api: "chat_completions", auth, header: auth === "header" ? "X-Gateway-Key" : "" });
const accepts = (baseUrl: string, auth: CustomEndpoint["auth"] = "bearer") => customEndpointSchema.safeParse(endpoint(baseUrl, auth)).success;
const refusal = (baseUrl: string, auth: CustomEndpoint["auth"] = "bearer") => {
  const parsed = customEndpointSchema.safeParse(endpoint(baseUrl, auth));
  return parsed.success ? undefined : parsed.error.issues.map(issue => issue.message).join(" ");
};

test("an endpoint's address cannot carry a user name, a password, a query or a fragment, where a key could be hidden", () => {
  for (const address of [
    "https://user:hunter2pass@llm.example.test/v1",
    "https://sk-live-abcdef123456@llm.example.test/v1",
    "https://llm.example.test/v1?api_key=sk-live-abcdef123456",
    "https://llm.example.test/v1?",
    "https://llm.example.test/v1#sk-live-abcdef123456",
    "https://llm.example.test/v1/?key=abc#top",
    "http://127.0.0.1:11434/v1?token=abc",
    "http://user:pw@127.0.0.1:11434/v1",
  ]) {
    expect(accepts(address), address).toBe(false);
    expect(accepts(address, "none"), `${address} with no key`).toBe(false);
  }
  expect(refusal("https://user:pw@llm.example.test/v1")).toContain("user name or password");
  expect(refusal("https://llm.example.test/v1?api_key=x")).toContain("query or a fragment");
  // The addresses people really use are still fine.
  for (const address of ["https://openrouter.ai/api/v1", "https://llm.example.test/v1/", "https://llm.example.test:8443/v1", "http://127.0.0.1:11434/v1", "http://localhost:1234/v1"])
    expect(accepts(address), address).toBe(true);
});

test("a key is sent only over https, or to this machine", () => {
  for (const auth of ["bearer", "header"] as const) {
    expect(accepts("http://llm.example.test/v1", auth), `http, ${auth}`).toBe(false);
    expect(accepts("http://192.168.1.20:8000/v1", auth), `LAN address, ${auth}`).toBe(false);
    expect(accepts("HTTP://llm.example.test/v1", auth), `upper-case scheme, ${auth}`).toBe(false);
    expect(accepts("https://llm.example.test/v1", auth), `https, ${auth}`).toBe(true);
    for (const local of ["http://127.0.0.1:11434/v1", "http://localhost:11434/v1", "http://[::1]:11434/v1", "http://127.1.2.3/v1"]) expect(accepts(local, auth), `${local}, ${auth}`).toBe(true);
  }
  expect(refusal("http://llm.example.test/v1")).toContain("https");
  // With no key there is nothing to send in the clear: a model server elsewhere on the network can still be reached over http.
  expect(accepts("http://192.168.1.20:8000/v1", "none")).toBe(true);
  expect(accepts("http://llm.example.test/v1", "none")).toBe(true);
  // Other schemes stay refused.
  expect(accepts("ftp://llm.example.test/v1", "none")).toBe(false);
});

test("the loopback test the schema uses is the one the outbound gate uses", () => {
  expect(isLoopbackHost("127.0.0.1") && isLoopbackHost("localhost") && isLoopbackHost("::1")).toBe(true);
  expect(isLoopbackHost("192.168.1.20") || isLoopbackHost("llm.example.test") || isLoopbackHost("127.0.0.1.example.test")).toBe(false);
  expect(normalizeHost(" [::1] ")).toBe("::1");
});

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function home(settings: unknown) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-endpoint-")));
  roots.push(directory);
  await chmod(directory, 0o700);
  await writeFile(join(directory, "settings.json"), JSON.stringify(settings));
  return directory;
}

test("settings saved with an address that holds a key leave out that endpoint, keep the others, and drop the address at the next save", async () => {
  const good = endpoint("https://llm.example.test/v1", "bearer", "aaaaaaaa-2222-4333-8444-555555555555");
  const leaking = endpoint("https://user:hunter2pass@gateway.example.test/v1?api_key=sk-live-abcdef123456", "bearer", "bbbbbbbb-2222-4333-8444-555555555555");
  const clear = endpoint("http://gateway.example.test/v1", "bearer", "cccccccc-2222-4333-8444-555555555555");
  const directory = await home({ provider: "openai", model: "gpt-5-mini", customEndpoints: [leaking, good, clear], workers: 8, steps: 20, context: "", port: 6969 });
  const warn = spyOn(console, "error").mockImplementation(() => {});
  try {
    const workspace = new LocalWorkspace({ home: directory });
    const settings = await workspace.getConfiguration();
    expect(settings.provider).toBe("openai");
    expect(settings.customEndpoints).toEqual([good]);
    // The warning counts what it left out and never prints an address or a name.
    const said = warn.mock.calls.map(call => String(call[0])).join("\n");
    expect(said).toContain("2 saved custom endpoints");
    expect(said).not.toContain("hunter2pass");
    expect(said).not.toContain("sk-live");
    expect(said).not.toContain("gateway.example.test");
    // The file is only rewritten when settings are next saved, and then the address is gone from it.
    expect(await readFile(join(directory, "settings.json"), "utf8")).toContain("hunter2pass");
    await workspace.updateSettings({ steps: 15 });
    const written = await readFile(join(directory, "settings.json"), "utf8");
    expect(written).not.toContain("hunter2pass");
    expect(written).not.toContain("sk-live");
    expect(JSON.parse(written).customEndpoints).toEqual([good]);
  } finally { warn.mockRestore(); }
});

test("saving an endpoint whose address holds a key is refused", async () => {
  const directory = await home({ provider: "openai", model: "gpt-5-mini", workers: 8, steps: 20, context: "", port: 6969 });
  const workspace = new LocalWorkspace({ home: directory });
  await expect(workspace.updateSettings({ customEndpoints: [endpoint("https://llm.example.test/v1?api_key=sk-live-abcdef123456")] })).rejects.toThrow();
  await expect(workspace.updateSettings({ customEndpoints: [endpoint("http://llm.example.test/v1")] })).rejects.toThrow();
  expect((await workspace.getConfiguration()).customEndpoints).toBeUndefined();
  await workspace.updateSettings({ customEndpoints: [endpoint("https://llm.example.test/v1")] });
  expect((await workspace.getConfiguration()).customEndpoints?.[0]?.baseUrl).toBe("https://llm.example.test/v1");
});

test("what is shown of an address leaves a login and a query out, as before", () => {
  expect(endpointAddress("https://user:pw@llm.example.test/v1/?api_key=abc#x")).toBe("https://llm.example.test/v1");
});
