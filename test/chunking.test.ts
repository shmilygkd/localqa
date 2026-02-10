import { describe, it, expect } from "vitest";
import { chunkText, estimateCharsPerToken } from "../src/utils/chunking.js";

describe("chunkText", () => {
  it("returns single empty chunk for empty string", () => {
    // "".split("\n") yields [""], which produces one chunk
    const chunks = chunkText("", { tokens: 400, overlap: 80 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.text).toBe("");
  });

  it("returns single chunk for small content", () => {
    const content = "Line 1\nLine 2\nLine 3";
    const chunks = chunkText(content, { tokens: 400, overlap: 80 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.startLine).toBe(1);
    expect(chunks[0]!.endLine).toBe(3);
    expect(chunks[0]!.text).toBe(content);
    expect(chunks[0]!.hash).toBeTruthy();
  });

  it("splits content into multiple chunks when exceeding token limit", () => {
    // 400 tokens ≈ 1600 chars, create content that exceeds it
    const lines = Array.from({ length: 100 }, (_, i) => `Line ${i + 1}: ${"x".repeat(20)}`);
    const content = lines.join("\n");
    const chunks = chunkText(content, { tokens: 400, overlap: 80 });
    expect(chunks.length).toBeGreaterThan(1);

    // Check line numbers are contiguous
    for (let i = 1; i < chunks.length; i++) {
      // With overlap, start of next chunk may be <= end of previous
      expect(chunks[i]!.startLine).toBeLessThanOrEqual(chunks[i - 1]!.endLine + 1);
    }
  });

  it("carries overlap from previous chunk", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}: content here`);
    const content = lines.join("\n");
    const chunks = chunkText(content, { tokens: 100, overlap: 20 });
    expect(chunks.length).toBeGreaterThan(2);

    // Second chunk should start from within first chunk (overlap)
    if (chunks.length >= 2) {
      expect(chunks[1]!.startLine).toBeLessThanOrEqual(chunks[0]!.endLine);
    }
  });

  it("handles very long single lines by splitting", () => {
    const longLine = "x".repeat(5000);
    const chunks = chunkText(longLine, { tokens: 100, overlap: 0 });
    expect(chunks.length).toBeGreaterThan(1);
    // All chunks should reference line 1 since it's a single line split
    for (const chunk of chunks) {
      expect(chunk.startLine).toBe(1);
      expect(chunk.endLine).toBe(1);
    }
  });

  it("produces unique hashes for different content", () => {
    const content = "AAA\nBBB\nCCC\nDDD\nEEE";
    const chunks = chunkText(content, { tokens: 2, overlap: 0 });
    if (chunks.length >= 2) {
      const hashes = chunks.map((c) => c.hash);
      const unique = new Set(hashes);
      expect(unique.size).toBe(hashes.length);
    }
  });

  it("handles content with empty lines", () => {
    const content = "Line 1\n\n\nLine 4\n\nLine 6";
    const chunks = chunkText(content, { tokens: 400, overlap: 80 });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0]!.text).toContain("Line 1");
  });

  it("produces smaller chunks for CJK content than English of same char length", () => {
    // Same number of characters, but CJK needs ~2.5x more tokens
    const cjkContent = "中文内容测试数据用于验证分块算法".repeat(200);
    const cjkChunks = chunkText(cjkContent, { tokens: 400, overlap: 0 });

    const enContent = "a".repeat(cjkContent.length);
    const enChunks = chunkText(enContent, { tokens: 400, overlap: 0 });

    // Same char count, but CJK chunks must be shorter → more chunks
    expect(cjkChunks.length).toBeGreaterThan(enChunks.length);
  });

  it("keeps CJK chunk text under embedding model limits", () => {
    // Pure CJK: 400 tokens * ~1.5 chars/token = ~600 chars max per chunk
    const cjkContent = "这是一段中文测试内容用于验证分块算法的正确性".repeat(50);
    const chunks = chunkText(cjkContent, { tokens: 400, overlap: 0 });
    for (const chunk of chunks) {
      // Each CJK char ≈ 2-3 tokens, so 600 chars ≈ 1200-1800 tokens, safely under 2048
      expect(chunk.text.length).toBeLessThanOrEqual(650);
    }
  });
});

describe("estimateCharsPerToken", () => {
  it("returns ~4 for pure English", () => {
    const cpt = estimateCharsPerToken("Hello world this is English text");
    expect(cpt).toBeGreaterThan(3.5);
    expect(cpt).toBeLessThanOrEqual(4);
  });

  it("returns ~1.5 for pure CJK", () => {
    const cpt = estimateCharsPerToken("这是纯中文内容没有任何英文字符");
    expect(cpt).toBeGreaterThan(1.0);
    expect(cpt).toBeLessThanOrEqual(1.8);
  });

  it("returns intermediate value for mixed content", () => {
    const cpt = estimateCharsPerToken("Hello 你好 World 世界 Test 测试");
    expect(cpt).toBeGreaterThan(1.5);
    expect(cpt).toBeLessThan(4);
  });

  it("returns 4 for empty string", () => {
    expect(estimateCharsPerToken("")).toBe(4);
  });
});
