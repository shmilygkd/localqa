import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ConversationStore } from "../src/conversation-store.js";

let tmpDir: string;
let store: ConversationStore;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "localqa-conv-test-"));
  store = new ConversationStore(tmpDir);
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("ConversationStore", () => {
  it("create returns a conversation with UUID and title", () => {
    const conv = store.create("Hello, how are you today?");
    expect(conv.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(conv.title).toBe("Hello, how are you today?");
    expect(conv.messages).toEqual([]);
    expect(conv.createdAt).toBeGreaterThan(0);
    expect(conv.updatedAt).toBe(conv.createdAt);
  });

  it("create truncates title to 50 chars", () => {
    const long = "a".repeat(100);
    const conv = store.create(long);
    expect(conv.title).toBe("a".repeat(50));
  });

  it("save and load roundtrip", async () => {
    const conv = store.create("test message");
    conv.messages.push({ role: "user", content: "test message" });
    await store.save(conv);

    const loaded = await store.load(conv.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.id).toBe(conv.id);
    expect(loaded!.title).toBe("test message");
    expect(loaded!.messages).toHaveLength(1);
    expect(loaded!.messages[0]).toEqual({ role: "user", content: "test message" });
  });

  it("load returns null for non-existent id", async () => {
    const result = await store.load("non-existent-id");
    expect(result).toBeNull();
  });

  it("appendExchange adds messages and persists", async () => {
    const conv = store.create("first question");
    await store.save(conv);

    await store.appendExchange(conv, "first question", "first answer");
    expect(conv.messages).toHaveLength(2);
    expect(conv.messages[0]).toEqual({ role: "user", content: "first question" });
    expect(conv.messages[1]).toEqual({ role: "assistant", content: "first answer" });

    // Verify persisted
    const loaded = await store.load(conv.id);
    expect(loaded!.messages).toHaveLength(2);
  });

  it("list returns conversations sorted by updatedAt desc", async () => {
    const c1 = store.create("first");
    await store.save(c1);

    // Ensure different timestamps
    await new Promise((r) => setTimeout(r, 10));
    const c2 = store.create("second");
    await store.save(c2);

    await new Promise((r) => setTimeout(r, 10));
    const c3 = store.create("third");
    await store.save(c3);

    const list = await store.list();
    expect(list).toHaveLength(3);
    expect(list[0]!.id).toBe(c3.id);
    expect(list[1]!.id).toBe(c2.id);
    expect(list[2]!.id).toBe(c1.id);
  });

  it("list respects limit", async () => {
    const c1 = store.create("first");
    await store.save(c1);
    await new Promise((r) => setTimeout(r, 10));
    const c2 = store.create("second");
    await store.save(c2);

    const list = await store.list(1);
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe(c2.id);
  });

  it("list returns empty when directory does not exist", async () => {
    const emptyStore = new ConversationStore("/tmp/non-existent-dir-xyz");
    const list = await emptyStore.list();
    expect(list).toEqual([]);
  });

  it("loadLatest returns the most recent conversation", async () => {
    const c1 = store.create("first");
    await store.save(c1);

    await new Promise((r) => setTimeout(r, 10));
    const c2 = store.create("second");
    await store.save(c2);

    const latest = await store.loadLatest();
    expect(latest).not.toBeNull();
    expect(latest!.id).toBe(c2.id);
  });

  it("loadLatest returns null when no conversations", async () => {
    const result = await store.loadLatest();
    expect(result).toBeNull();
  });

  it("delete removes the conversation file", async () => {
    const conv = store.create("to delete");
    await store.save(conv);

    const deleted = await store.delete(conv.id);
    expect(deleted).toBe(true);

    const loaded = await store.load(conv.id);
    expect(loaded).toBeNull();
  });

  it("delete returns false for non-existent id", async () => {
    const result = await store.delete("non-existent");
    expect(result).toBe(false);
  });
});
