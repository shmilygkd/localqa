import { describe, it, expect } from "vitest";
import {
  buildFtsQuery,
  bm25RankToScore,
  mergeHybridResults,
} from "../src/utils/hybrid-merge.js";

describe("buildFtsQuery", () => {
  it("returns null for empty string", () => {
    expect(buildFtsQuery("")).toBeNull();
  });

  it("returns null for only punctuation", () => {
    expect(buildFtsQuery("!@#$%")).toBeNull();
  });

  it("builds AND query from tokens", () => {
    expect(buildFtsQuery("hello world")).toBe('"hello" AND "world"');
  });

  it("escapes double quotes", () => {
    expect(buildFtsQuery('say "hello"')).toBe('"say" AND "hello"');
  });

  it("handles single token", () => {
    expect(buildFtsQuery("typescript")).toBe('"typescript"');
  });

  it("supports Chinese characters", () => {
    const result = buildFtsQuery("hello 你好");
    expect(result).toContain('"hello"');
    expect(result).toContain('"你好"');
  });
});

describe("bm25RankToScore", () => {
  it("rank 0 returns 1.0", () => {
    expect(bm25RankToScore(0)).toBe(1);
  });

  it("rank 1 returns 0.5", () => {
    expect(bm25RankToScore(1)).toBe(0.5);
  });

  it("higher rank gives lower score", () => {
    expect(bm25RankToScore(10)).toBeLessThan(bm25RankToScore(1));
  });

  it("handles NaN", () => {
    expect(bm25RankToScore(NaN)).toBeCloseTo(1 / 1000, 4);
  });

  it("handles negative rank", () => {
    // Clamped to 0
    expect(bm25RankToScore(-5)).toBe(1);
  });
});

describe("mergeHybridResults", () => {
  it("returns empty array for no results", () => {
    const merged = mergeHybridResults({
      vector: [],
      keyword: [],
      vectorWeight: 0.7,
      textWeight: 0.3,
    });
    expect(merged).toEqual([]);
  });

  it("returns vector-only results when no keyword results", () => {
    const merged = mergeHybridResults({
      vector: [
        { id: "a", path: "f.md", startLine: 1, endLine: 5, snippet: "hello", vectorScore: 0.9 },
      ],
      keyword: [],
      vectorWeight: 0.7,
      textWeight: 0.3,
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]!.score).toBeCloseTo(0.63, 2);
  });

  it("merges overlapping results by ID", () => {
    const merged = mergeHybridResults({
      vector: [
        { id: "a", path: "f.md", startLine: 1, endLine: 5, snippet: "vec", vectorScore: 0.8 },
      ],
      keyword: [
        { id: "a", path: "f.md", startLine: 1, endLine: 5, snippet: "kw", textScore: 0.6 },
      ],
      vectorWeight: 0.7,
      textWeight: 0.3,
    });
    expect(merged).toHaveLength(1);
    // 0.7 * 0.8 + 0.3 * 0.6 = 0.56 + 0.18 = 0.74
    expect(merged[0]!.score).toBeCloseTo(0.74, 2);
  });

  it("sorts by score descending", () => {
    const merged = mergeHybridResults({
      vector: [
        { id: "a", path: "a.md", startLine: 1, endLine: 1, snippet: "a", vectorScore: 0.5 },
        { id: "b", path: "b.md", startLine: 1, endLine: 1, snippet: "b", vectorScore: 0.9 },
      ],
      keyword: [],
      vectorWeight: 0.7,
      textWeight: 0.3,
    });
    expect(merged[0]!.path).toBe("b.md");
    expect(merged[1]!.path).toBe("a.md");
  });

  it("includes keyword-only results", () => {
    const merged = mergeHybridResults({
      vector: [],
      keyword: [
        { id: "a", path: "f.md", startLine: 1, endLine: 5, snippet: "kw", textScore: 0.8 },
      ],
      vectorWeight: 0.7,
      textWeight: 0.3,
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]!.score).toBeCloseTo(0.24, 2);
  });
});
