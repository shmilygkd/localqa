export type LocalQAConfig = {
  lmStudio: {
    baseUrl: string;
    chatModel: string;
    embeddingModel: string;
  };
  knowledgeBase: {
    paths: string[];
    watchEnabled: boolean;
    watchDebounceMs: number;
  };
  chunking: { tokens: number; overlap: number };
  search: {
    vectorWeight: number;
    textWeight: number;
    maxResults: number;
    maxPerFile: number;
    minScore: number;
  };
  memory: {
    autoCapture: boolean;
    autoRecall: boolean;
    duplicateThreshold: number;
  };
  storage: { dbPath: string };
};

export type DocumentChunk = {
  id: string;
  text: string;
  hash: string;
  path: string;
  startLine: number;
  endLine: number;
};

export type IndexedChunk = DocumentChunk & {
  vector: Float32Array;
  createdAt: number;
};

export type MemoryEntry = {
  id: string;
  text: string;
  vector: Float32Array;
  importance: number;
  category: MemoryCategory;
  createdAt: number;
};

export type MemoryCategory =
  | "preference"
  | "fact"
  | "decision"
  | "entity"
  | "other";

export type SearchResult = {
  path: string;
  startLine: number;
  endLine: number;
  score: number;
  snippet: string;
};

export type MemorySearchResult = {
  entry: MemoryEntry;
  score: number;
};

export type FileIndexEntry = {
  path: string;
  hash: string;
  mtimeMs: number;
  chunkCount: number;
};

export type FileIndex = Record<string, FileIndexEntry>;

export type EmbeddingCache = Record<string, number[]>;

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type Conversation = {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
};

export const VALID_MEMORY_CATEGORIES: readonly MemoryCategory[] = [
  "preference",
  "fact",
  "decision",
  "entity",
  "other",
] as const;
