import { sha256 } from "./hash.js";

export type RawChunk = {
  startLine: number;
  endLine: number;
  text: string;
  hash: string;
};

/**
 * Estimate chars-per-token based on CJK character ratio.
 * English ≈ 4 chars/token, CJK ≈ 1.5 chars/token (each CJK char is ~2-3 tokens).
 * Uses a weighted blend based on the CJK ratio of the content.
 */
export function estimateCharsPerToken(content: string): number {
  const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g;
  const cjkCount = content.match(CJK_RE)?.length ?? 0;
  const total = content.length;
  if (total === 0) return 4;
  const cjkRatio = cjkCount / total;
  // Blend: pure English=4, pure CJK=1.5
  return 4 - cjkRatio * 2.5;
}

/**
 * Split content into chunks by line accumulation.
 * Ported from OpenClaw's chunkMarkdown algorithm.
 *
 * - Accumulates lines until reaching maxChars (tokens * charsPerToken)
 * - CJK-aware: detects Chinese content and adjusts chunk size accordingly
 * - Long lines are split at maxChars boundaries
 * - Overlap carried from tail of previous chunk
 */
export function chunkText(
  content: string,
  chunking: { tokens: number; overlap: number },
): RawChunk[] {
  const lines = content.split("\n");
  if (lines.length === 0) {
    return [];
  }

  const cpt = estimateCharsPerToken(content);
  const maxChars = Math.max(32, Math.floor(chunking.tokens * cpt));
  const overlapChars = Math.max(0, Math.floor(chunking.overlap * cpt));
  const chunks: RawChunk[] = [];

  let current: Array<{ line: string; lineNo: number }> = [];
  let currentChars = 0;

  const flush = () => {
    if (current.length === 0) {
      return;
    }
    const firstEntry = current[0];
    const lastEntry = current[current.length - 1];
    if (!firstEntry || !lastEntry) {
      return;
    }
    const text = current.map((entry) => entry.line).join("\n");
    chunks.push({
      startLine: firstEntry.lineNo,
      endLine: lastEntry.lineNo,
      text,
      hash: sha256(text),
    });
  };

  const carryOverlap = () => {
    if (overlapChars <= 0 || current.length === 0) {
      current = [];
      currentChars = 0;
      return;
    }
    let acc = 0;
    const kept: Array<{ line: string; lineNo: number }> = [];
    for (let i = current.length - 1; i >= 0; i -= 1) {
      const entry = current[i];
      if (!entry) {
        continue;
      }
      acc += entry.line.length + 1;
      kept.unshift(entry);
      if (acc >= overlapChars) {
        break;
      }
    }
    current = kept;
    currentChars = kept.reduce(
      (sum, entry) => sum + entry.line.length + 1,
      0,
    );
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const lineNo = i + 1;
    const segments: string[] = [];
    if (line.length === 0) {
      segments.push("");
    } else {
      for (let start = 0; start < line.length; start += maxChars) {
        segments.push(line.slice(start, start + maxChars));
      }
    }
    for (const segment of segments) {
      const lineSize = segment.length + 1;
      if (currentChars + lineSize > maxChars && current.length > 0) {
        flush();
        carryOverlap();
      }
      current.push({ line: segment, lineNo });
      currentChars += lineSize;
    }
  }
  flush();
  return chunks;
}
