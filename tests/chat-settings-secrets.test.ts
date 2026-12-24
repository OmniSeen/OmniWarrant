import { expect, test } from "bun:test";
import { runChatTool, type ChatActions } from "../src/core/chat-tools";
import { customStatuses } from "../src/providers";
import type { SettingsView } from "../src/shared/contracts";
import { customKeyName, endpointAddress, type CustomEndpoint } from "../src/shared/providers";

/**
 * What the Assistant reads about a custom endpoint goes to its model provider, which may not be that endpoint. Some gateways carry the
 * key in the address (a user name and password, or a query), so only the address without them is ever handed over.
 */

const ID = "22222222-2222-4222-8222-222222222222";
const ADDRESS = "https://user:PASSWORD-IN-URL@gateway.example.test/v1/?api-key=SECRET-IN-QUERY#SECRET-IN-FRAGMENT";
const endpoint: CustomEndpoint = { id: ID, name: "Lab gateway", baseUrl: ADDRESS, api: "chat_completions", auth: "bearer", header: "" };
const SECRETS = ["PASSWORD-IN-URL", "SECRET-IN-QUERY", "SECRET-IN-FRAGMENT", "user:"];

test("endpointAddress keeps the origin and the path, and nothing that could carry a key", () => {
  expect(endpointAddress(ADDRESS)).toBe("https://gateway.example.test/v1");
  expect(endpointAddress("http://127.0.0.1:8080/")).toBe("http://127.0.0.1:8080");
  expect(endpointAddress("not a url")).toBe("an address that is not valid");
});

test("get_settings hands the model the endpoint's address without its user name, password or query", async () => {
  const view = {
    provider: "openai", model: "gpt-5-mini", models: {}, workers: 4, steps: 20, context: "", port: 6969, home: "/home", apiKeyConfigured: true,
    customEndpoints: [endpoint],
    // The status rows are the ones the workspace builds from the saved endpoints.
    providers: [{ id: "openai", ready: true, detail: "" }, ...customStatuses([endpoint], { [customKeyName(ID)]: "sk-test-key" })],
  } as unknown as SettingsView;
  const { result } = await runChatTool({ getSettings: async () => view } as unknown as ChatActions, "get_settings", {});
  const text = JSON.stringify(result);
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(result).toMatchObject({
    customEndpoints: [{ ref: `custom:${ID}`, name: "Lab gateway", baseUrl: "https://gateway.example.test/v1", api: "chat_completions" }],
    providers: [{ id: "openai" }, { id: `custom:${ID}`, label: "Lab gateway", ready: true, detail: "Lab gateway at https://gateway.example.test/v1" }],
  });
});

test("a provider refresh and the status rows never repeat the address in full", async () => {
  const rows = customStatuses([endpoint], { [customKeyName(ID)]: "sk-test-key" });
  for (const secret of SECRETS) expect(JSON.stringify(rows)).not.toContain(secret);
  // The refresh tool returns the same rows to the model.
  const { result } = await runChatTool({ refreshProviders: async () => rows } as unknown as ChatActions, "refresh_providers", {});
  for (const secret of SECRETS) expect(JSON.stringify(result)).not.toContain(secret);
  // A key still missing says so, and never shows the address.
  expect(customStatuses([endpoint], {})[0]!.detail).toBe("Add the API key for Lab gateway.");
});
