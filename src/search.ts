import type { LMClient } from "./lm-client.js";
import type { Storage } from "./storage.js";
import type { LocalQAConfig, SearchResult } from "./types.js";
import {
  bm25RankToScore,
  buildFtsQuery,
  mergeHybridResults,
} from "./utils/hybrid-merge.js";

/**
 * Hybrid search: vector + FTS, merged with weighted scoring.
 * Falls back to pure vector search if FTS is unavailable.
 */
export async function hybridSearch(
  query: string,
  lm: LMClient,
  storage: Storage,
  config: LocalQAConfig["search"],
): Promise<SearchResult[]> {
  const queryVector = await lm.embed(query);
  const limit = config.maxResults * 2; // fetch more for merging

  // Run vector search and FTS search in parallel
  const ftsQuery = buildFtsQuery(query);
  const [vectorResults, keywordResults] = await Promise.all([
    storage.vectorSearchChunks(queryVector, limit),
    ftsQuery
      ? storage.ftsSearchChunks(ftsQuery, limit)
      : Promise.resolve([] as Array<{
          id: string;
          text: string;
          path: string;
          startLine: number;
          endLine: number;
          rank: number;
        }>),
  ]);

  // If no FTS results, use pure vector search
  if (keywordResults.length === 0) {
    return vectorResults
      .filter((r) => r.score >= config.minScore)
      .slice(0, config.maxResults)
      .map((r) => ({
        path: r.path,
        startLine: r.startLine,
        endLine: r.endLine,
        score: r.score,
        snippet: r.text.slice(0, 200),
      }));
  }

  // Merge hybrid results
  const merged = mergeHybridResults({
    vector: vectorResults.map((r) => ({
      id: r.id,
      path: r.path,
      startLine: r.startLine,
      endLine: r.endLine,
      snippet: r.text.slice(0, 200),
      vectorScore: r.score,
    })),
    keyword: keywordResults.map((r) => ({
      id: r.id,
      path: r.path,
      startLine: r.startLine,
      endLine: r.endLine,
      snippet: r.text.slice(0, 200),
      textScore: bm25RankToScore(r.rank),
    })),
    vectorWeight: config.vectorWeight,
    textWeight: config.textWeight,
  });

  return merged
    .filter((r) => r.score >= config.minScore)
    .slice(0, config.maxResults);
}
