import { describe, it, expect } from "vitest";
import { chunkText } from "../src/utils/chunking.js";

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
});
