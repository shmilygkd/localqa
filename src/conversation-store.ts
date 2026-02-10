import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Conversation } from "./types.js";

/**
 * JSON-file-based conversation persistence.
 * Each conversation is stored as ~/.localqa/data/conversations/{id}.json.
 */
export class ConversationStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "conversations");
  }

  /** Create a new conversation in memory (not yet persisted). */
  create(firstUserMessage: string): Conversation {
    const now = Date.now();
    return {
      id: randomUUID(),
      title: firstUserMessage.slice(0, 50),
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
  }

  /** Persist a conversation to disk. */
  async save(conv: Conversation): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    conv.updatedAt = Date.now();
    const filePath = path.join(this.dir, `${conv.id}.json`);
    await fs.writeFile(filePath, JSON.stringify(conv, null, 2));
  }

  /** Load a conversation by ID. Returns null if not found. */
  async load(id: string): Promise<Conversation | null> {
    try {
      const filePath = path.join(this.dir, `${id}.json`);
      const raw = await fs.readFile(filePath, "utf-8");
      return JSON.parse(raw) as Conversation;
    } catch {
      return null;
    }
  }

  /** List conversations sorted by updatedAt descending. */
  async list(limit = 20): Promise<Conversation[]> {
    let files: string[];
    try {
      files = await fs.readdir(this.dir);
    } catch {
      return [];
    }

    const convs: Conversation[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = await fs.readFile(path.join(this.dir, file), "utf-8");
        convs.push(JSON.parse(raw) as Conversation);
      } catch {
        // skip corrupted files
      }
    }

    convs.sort((a, b) => b.updatedAt - a.updatedAt);
    return convs.slice(0, limit);
  }

  /** Load the most recently updated conversation. */
  async loadLatest(): Promise<Conversation | null> {
    const convs = await this.list(1);
    return convs[0] ?? null;
  }

  /** Delete a conversation file. */
  async delete(id: string): Promise<boolean> {
    try {
      await fs.unlink(path.join(this.dir, `${id}.json`));
      return true;
    } catch {
      return false;
    }
  }

  /** Append a user+assistant exchange and auto-save. */
  async appendExchange(
    conv: Conversation,
    userMsg: string,
    assistantMsg: string,
  ): Promise<void> {
    conv.messages.push(
      { role: "user", content: userMsg },
      { role: "assistant", content: assistantMsg },
    );
    await this.save(conv);
  }
}
