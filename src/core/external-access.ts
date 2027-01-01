/*
 * An AI app of the person's own (Claude Code, the Claude app, any MCP client) working OmniWarrant: the Assistant's tools, offered
 * to a model that OmniWarrant does not run. `omniwarrant mcp` (src/cli/mcp.ts) speaks the protocol and forwards each call here,
 * to the dashboard.
 *
 * It is off until the person turns it on, every call is recorded, and strict offline mode refuses it: what the app reads goes to
 * the app's own provider.
 *
 * The app gets no more say than the Assistant, and less after reading: what the Assistant may do only once the person pressed Run
 * waits for that Run here too, and so does everything the Assistant does freely until it has read outside text, since there is no
 * telling what such an app has read. A card that creates or starts a pentest, resumes a run or moves a target still needs the
 * consent dialog (src/core/chat-consent.ts). Nothing here can press Run.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { confirmedAfterUntrustedRead, prepareCard } from "./chat-approvals";
import { consentExpiry, CONSENT_CARD_MINUTES } from "./chat-consent";
import { chatToolSet, confirmedTools, runChatTool, type ChatActions } from "./chat-tools";
import type { LocalChats } from "./chats";
import type { ChatAction } from "../shared/chat";
import { withoutHiddenCharacters } from "../shared/hidden-text";

export const ACCESS_OFF = "AI apps are not allowed to work OmniWarrant yet. Ask the person to turn on \"Let a connected AI app in\" in the dashboard, under Settings, Tools.";
export const ACCESS_STRICT = "Strict offline mode is on, so nothing is handed to an AI app. The person can turn the mode off in Settings, under Privacy.";

/** The most text one answer hands back. */
const MAX_RESULT_CHARS = 200_000;
const MAX_SESSIONS = 50;

const requestSpec = { name: "get_request", description: "Where a request that waits for the person stands: pending (they have not decided), done (with what happened), failed, cancelled or expired. Ask again later rather than at once, and never say something ran before this says done.", args: z.object({ request_id: z.string().min(3).max(200).describe("The request_id an earlier call returned") }).strict() };

export interface ExternalTool { name: string; description: string; inputSchema: Record<string, unknown> }
export interface ExternalReply { text: string; isError: boolean }

export const externalCallSchema = z.object({
  /** The app's name, as it gave it when it connected. */
  client: z.string().max(200),
  /** One connection of the app: its requests are kept together. */
  session: z.string().uuid(),
  tool: z.string().min(1).max(80),
  arguments: z.record(z.string(), z.unknown()).default({}),
}).strict();
export type ExternalCall = z.infer<typeof externalCallSchema>;

export interface ExternalAccessDependencies {
  actions: ChatActions;
  chats: Pick<LocalChats, "hold" | "get">;
  /** Whether the person turned it on, and whether strict offline mode is on. Read for every call. */
  settings(): Promise<{ mcpAccess?: boolean | undefined; strictOffline?: boolean | undefined; vulnLookups?: boolean | undefined }>;
  /** Writes one line in the record of connections. Throws when the call may not be handed over. */
  record(app: string): Promise<void>;
}

/** The app's name as a card and the record show it. */
const appName = (client: string): string => withoutHiddenCharacters(client, " ", "").replace(/\s+/g, " ").trim().slice(0, 40) || "An AI app";
const appHost = (client: string): string => appName(client).toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "mcp-client";

export class ExternalAccess {
  /** The chat that keeps each connection's requests. */
  private readonly sessions = new Map<string, string>();
  constructor(private readonly deps: ExternalAccessDependencies) {}

  private async toolSet() {
    const lookups = !!this.deps.actions.intel && (await this.deps.settings()).vulnLookups === true;
    return chatToolSet(false, { lookups });
  }

  /** What an app is offered. Listing changes nothing and says nothing about the person's work, so it answers even while switched off. */
  async tools(): Promise<ExternalTool[]> {
    const set = await this.toolSet();
    const described = [...set.definitions.map(item => ({ name: item.name, description: item.description, args: set.argumentSchema(item.name)! })), requestSpec];
    return described.map(({ name, description, args }) => {
      const { $schema: _, ...inputSchema } = z.toJSONSchema(args) as Record<string, unknown>;
      return { name, description, inputSchema };
    });
  }

  async call(input: ExternalCall, signal?: AbortSignal): Promise<ExternalReply> {
    const settings = await this.deps.settings();
    if (settings.mcpAccess !== true) return refused(ACCESS_OFF);
    try { await this.deps.record(appHost(input.client)); }
    catch (error) { return refused(settings.strictOffline === true ? ACCESS_STRICT : reason(error)); }
    try {
      return answered(input.tool === requestSpec.name ? await this.status(input.arguments) : await this.run(input, signal));
    } catch (error) { return refused(reason(error)); }
  }

  private async run(input: ExternalCall, signal?: AbortSignal): Promise<unknown> {
    const set = await this.toolSet();
    const schema = set.argumentSchema(input.tool);
    if (!schema) throw new Error(`Unknown tool ${input.tool}.`);
    const args = set.parse(input.tool, input.arguments) as Record<string, unknown>;
    if (!confirmedTools.has(input.tool) && !confirmedAfterUntrustedRead.has(input.tool))
      return (await runChatTool(this.deps.actions, input.tool, args, undefined, signal)).result;

    const app = appName(input.client);
    const prepared = await prepareCard(this.deps.actions, input.tool, args);
    const action: ChatAction = {
      id: `${Date.now()}-${randomBytes(4).toString("hex")}`, ...prepared, state: "pending",
      detail: [...prepared.detail, `Asked by ${app}, an AI app connected to OmniWarrant, which may have read text written by someone else. Run this only if it is what you asked for.`],
      ...(prepared.consent ? { expiresAt: consentExpiry(Date.now()) } : {}),
    };
    const chat = await this.deps.chats.hold(this.sessions.get(input.session), `${app} (MCP)`, action);
    this.sessions.delete(input.session);
    this.sessions.set(input.session, chat);
    if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value!);
    return {
      status: "waiting_for_the_person", request_id: `${chat}/${action.id}`, title: action.title, details: action.detail, link: `#/chat/${chat}`,
      note: prepared.consent
        ? `It has NOT run. The person must open the link, press Run on the card and confirm in the consent dialog that they are authorized; you cannot do that for them. The card expires after ${CONSENT_CARD_MINUTES} minutes. Give them the link, then use get_request.`
        : "It has NOT run. The person must open the link and press Run on the card; you cannot do that for them. Give them the link, then use get_request.",
    };
  }

  private async status(args: Record<string, unknown>): Promise<unknown> {
    const parsed = requestSpec.args.safeParse(args);
    const [chat, action, ...rest] = parsed.success ? parsed.data.request_id.split("/") : [];
    if (!chat || !action || rest.length) throw new Error("That is not a request_id an earlier call returned.");
    const found = (await this.deps.chats.get(chat)).messages.flatMap(message => message.actions ?? []).find(item => item.id === action);
    if (!found) throw new Error("No such request.");
    return { state: found.state, title: found.title, ...(found.result ? { result: found.result } : {}), link: found.link ?? `#/chat/${chat}` };
  }
}

const reason = (error: unknown): string => error instanceof Error ? error.message : "The action failed.";
const refused = (text: string): ExternalReply => ({ text, isError: true });
function answered(result: unknown): ExternalReply {
  const text = JSON.stringify(result ?? null);
  return { text: text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[cut: ask for less at a time]` : text, isError: false };
}
