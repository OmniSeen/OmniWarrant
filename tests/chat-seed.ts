import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Chat, ChatAction } from "../src/shared/chat";

/**
 * A chat file with a conversation already in it, written the way the workspace saves one. A test that needs a long
 * conversation seeds it instead of asking a fake provider for every turn, and sends only the turns it is about.
 */
export interface SeededExchange { question: string; answer: string; actions?: ChatAction[] }

export async function seedChat(home: string, id: string, exchanges: readonly SeededExchange[], over: Partial<Chat> = {}): Promise<Chat> {
  const at = "2026-12-20T10:00:00.000Z";
  const chat: Chat = {
    version: 1, id, title: exchanges[0]?.question.slice(0, 40) ?? "Seeded", createdAt: at, updatedAt: at,
    messages: exchanges.flatMap((item, index) => [
      { id: `u${index + 1}`, role: "user" as const, content: item.question, at, root: null },
      { id: `a${index + 1}`, role: "assistant" as const, content: item.answer, at, state: "complete" as const, finishedAt: at, provider: "codex", model: "gpt-6-sol", ...(item.actions ? { actions: item.actions } : {}) },
    ]),
    ...over,
  };
  await mkdir(join(home, "chats"), { recursive: true });
  await writeFile(join(home, "chats", `${id}.json`), JSON.stringify(chat));
  return chat;
}
