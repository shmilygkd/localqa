export type SearchResult = {
  path: string;
  startLine: number;
  endLine: number;
  score: number;
  snippet: string;
};

export type MemoryItem = {
  id: string;
  text: string;
  category: string;
  importance: number;
  createdAt: number;
  score: number;
};

export type HealthResponse = {
  ok: boolean;
  models: string[];
  chatModel: string;
  embeddingModel: string;
};

export type StatusResponse = {
  filesIndexed: number;
  chunkCount: number;
  memoryCount: number;
  chatModel: string | null;
  embeddingModel: string;
  knowledgePaths: string[];
  watchEnabled: boolean;
};

export type ChatResponse = {
  response: string;
};

export type Preferences = {
  serverUrl: string;
};
