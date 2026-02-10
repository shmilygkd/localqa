import type { LMClient } from "./lm-client.js";
import type { Storage } from "./storage.js";
import type { LocalQAConfig, MemoryCategory, MemoryEntry, MemorySearchResult } from "./types.js";

/**
 * Memory trigger patterns.
 * Ported from OpenClaw LanceDB plugin.
 */
const MEMORY_TRIGGERS = [
  /remember/i,
  /prefer|like|love|hate|want|need/i,
  /decided|will use/i,
  /\+\d{10,}/,
  /[\w.-]+@[\w.-]+\.\w+/,
  /my\s+\w+\s+is|is\s+my/i,
  /i (like|prefer|hate|love|want|need)/i,
  /always|never|important/i,
];

function shouldCapture(text: string): boolean {
  if (text.length < 10 || text.length > 500) {
    return false;
  }
  if (text.includes("<relevant-memories>")) {
    return false;
  }
  if (text.startsWith("<") && text.includes("</")) {
    return false;
  }
  if (text.includes("**") && text.includes("\n-")) {
    return false;
  }
  const emojiCount = (text.match(/[\u{1F300}-\u{1F9FF}]/gu) || []).length;
  if (emojiCount > 3) {
    return false;
  }
  return MEMORY_TRIGGERS.some((r) => r.test(text));
}

function detectCategory(text: string): MemoryCategory {
  const lower = text.toLowerCase();
  if (/prefer|like|love|hate|want/i.test(lower)) {
    return "preference";
  }
  if (/decided|will use/i.test(lower)) {
    return "decision";
  }
  if (/\+\d{10,}|@[\w.-]+\.\w+|is called/i.test(lower)) {
    return "entity";
  }
  if (/\bis\b|\bare\b|\bhas\b|\bhave\b/i.test(lower)) {
    return "fact";
  }
  return "other";
}

/**
 * Conversation memory with auto-capture and recall.
 * Ported from OpenClaw LanceDB plugin.
 */
export class Memory {
  constructor(
    private lm: LMClient,
    private storage: Storage,
    private config: LocalQAConfig["memory"],
  ) {}

  /**
   * Search memories by semantic similarity.
   */
  async recall(
    query: string,
    limit = 3,
    minScore = 0.3,
  ): Promise<MemorySearchResult[]> {
    const vector = await this.lm.embed(query);
    return this.storage.searchMemories(vector, limit, minScore);
  }

  /**
   * Manually store a memory.
   */
  async store(
    text: string,
    opts?: { importance?: number; category?: MemoryCategory },
  ): Promise<MemoryEntry | null> {
    const vector = await this.lm.embed(text);

    // Check for duplicates
    const existing = await this.storage.searchMemories(
      vector,
      1,
      this.config.duplicateThreshold,
    );
    if (existing.length > 0) {
      return null; // duplicate
    }

    return this.storage.storeMemory({
      text,
      vector,
      importance: opts?.importance ?? 0.7,
      category: opts?.category ?? detectCategory(text),
    });
  }

  /**
   * Auto-capture: check if user message triggers memory storage.
   */
  async tryCapture(text: string): Promise<MemoryEntry | null> {
    if (!shouldCapture(text)) {
      return null;
    }
    return this.store(text);
  }

  /**
   * Delete a memory by ID.
   */
  async forget(id: string): Promise<boolean> {
    return this.storage.deleteMemory(id);
  }

  /**
   * Find and delete memories by query.
   */
  async forgetByQuery(
    query: string,
  ): Promise<{ deleted: string[]; candidates: MemorySearchResult[] }> {
    const vector = await this.lm.embed(query);
    const results = await this.storage.searchMemories(vector, 5, 0.7);

    if (results.length === 0) {
      return { deleted: [], candidates: [] };
    }

    // Auto-delete if single high-confidence match
    if (results.length === 1 && results[0]!.score > 0.9) {
      await this.storage.deleteMemory(results[0]!.entry.id);
      return { deleted: [results[0]!.entry.id], candidates: [] };
    }

    return { deleted: [], candidates: results };
  }

  async count(): Promise<number> {
    return this.storage.countMemories();
  }
}

// Export for testing
export { shouldCapture, detectCategory };
