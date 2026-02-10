import * as lancedb from "@lancedb/lancedb";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  DocumentChunk,
  EmbeddingCache,
  FileIndex,
  FileIndexEntry,
  MemoryCategory,
  MemoryEntry,
  MemorySearchResult,
} from "./types.js";

const CHUNKS_TABLE = "document_chunks";
const MEMORIES_TABLE = "memories";
const MAX_EMBEDDING_CACHE_SIZE = 50_000; // evict oldest entries above this

/**
 * LanceDB storage layer for document chunks and memories.
 * Uses lazy init + schema sentinel row pattern (ported from OpenClaw).
 */
export class Storage {
  private db: lancedb.Connection | null = null;
  private chunksTable: lancedb.Table | null = null;
  private memoriesTable: lancedb.Table | null = null;
  private initPromise: Promise<void> | null = null;

  private fileIndex: FileIndex = {};
  private embeddingCache: EmbeddingCache = {};

  constructor(
    private readonly dbPath: string,
    private readonly vectorDim: number,
  ) {}

  // ---------- lazy init ----------

  private async ensureInit(): Promise<void> {
    if (this.chunksTable && this.memoriesTable) {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = this.doInit();
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    await fs.mkdir(this.dbPath, { recursive: true });
    this.db = await lancedb.connect(this.dbPath);
    const tables = await this.db.tableNames();

    // -- chunks table --
    if (tables.includes(CHUNKS_TABLE)) {
      const dimOk = await this.checkTableDim(CHUNKS_TABLE);
      if (dimOk) {
        this.chunksTable = await this.db.openTable(CHUNKS_TABLE);
      } else {
        console.log(`[storage] Dimension mismatch in ${CHUNKS_TABLE}, recreating...`);
        await this.db.dropTable(CHUNKS_TABLE);
        this.chunksTable = await this.createChunksTable();
        this.fileIndex = {};
      }
    } else {
      this.chunksTable = await this.createChunksTable();
    }

    // -- memories table --
    if (tables.includes(MEMORIES_TABLE)) {
      const dimOk = await this.checkTableDim(MEMORIES_TABLE);
      if (dimOk) {
        this.memoriesTable = await this.db.openTable(MEMORIES_TABLE);
      } else {
        console.log(`[storage] Dimension mismatch in ${MEMORIES_TABLE}, recreating...`);
        await this.db.dropTable(MEMORIES_TABLE);
        this.memoriesTable = await this.createMemoriesTable();
      }
    } else {
      this.memoriesTable = await this.createMemoriesTable();
    }

    // Load auxiliary files
    await this.loadFileIndex();
    await this.loadEmbeddingCache();
  }

  /** Probe a table's vector dimension by attempting a search. */
  private async checkTableDim(tableName: string): Promise<boolean> {
    try {
      const table = await this.db!.openTable(tableName);
      const probe = new Array(this.vectorDim).fill(0);
      await table.vectorSearch(probe).limit(1).toArray();
      return true;
    } catch {
      return false;
    }
  }

  private async createChunksTable(): Promise<lancedb.Table> {
    const sentinel = {
      id: "__schema__",
      text: "",
      vector: new Array(this.vectorDim).fill(0),
      path: "",
      startLine: 0,
      endLine: 0,
      hash: "",
      createdAt: 0,
    };
    const table = await this.db!.createTable(CHUNKS_TABLE, [sentinel]);
    await table.delete('id = "__schema__"');
    return table;
  }

  private async createMemoriesTable(): Promise<lancedb.Table> {
    const sentinel = {
      id: "__schema__",
      text: "",
      vector: new Array(this.vectorDim).fill(0),
      importance: 0,
      category: "other",
      createdAt: 0,
    };
    const table = await this.db!.createTable(MEMORIES_TABLE, [sentinel]);
    await table.delete('id = "__schema__"');
    return table;
  }

  /**
   * Drop and recreate the chunks table (for force reindex).
   */
  async resetChunksTable(): Promise<void> {
    await this.ensureInit();
    await this.db!.dropTable(CHUNKS_TABLE);
    this.chunksTable = await this.createChunksTable();
    this.fileIndex = {};
    await this.saveFileIndex();
  }

  /**
   * Drop and recreate the memories table (for dimension change).
   */
  async resetMemoriesTable(): Promise<void> {
    await this.ensureInit();
    await this.db!.dropTable(MEMORIES_TABLE);
    this.memoriesTable = await this.createMemoriesTable();
  }

  // ---------- file index ----------

  private fileIndexPath(): string {
    return path.join(path.dirname(this.dbPath), "file-index.json");
  }

  private async loadFileIndex(): Promise<void> {
    try {
      const raw = await fs.readFile(this.fileIndexPath(), "utf-8");
      this.fileIndex = JSON.parse(raw) as FileIndex;
    } catch {
      this.fileIndex = {};
    }
  }

  async saveFileIndex(): Promise<void> {
    const dir = path.dirname(this.fileIndexPath());
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      this.fileIndexPath(),
      JSON.stringify(this.fileIndex, null, 2),
    );
  }

  getFileIndex(): FileIndex {
    return this.fileIndex;
  }

  setFileEntry(filePath: string, entry: FileIndexEntry): void {
    this.fileIndex[filePath] = entry;
  }

  removeFileEntry(filePath: string): void {
    delete this.fileIndex[filePath];
  }

  // ---------- embedding cache ----------

  private embeddingCachePath(): string {
    return path.join(path.dirname(this.dbPath), "embedding-cache.json");
  }

  private async loadEmbeddingCache(): Promise<void> {
    try {
      const raw = await fs.readFile(this.embeddingCachePath(), "utf-8");
      this.embeddingCache = JSON.parse(raw) as EmbeddingCache;
    } catch {
      this.embeddingCache = {};
    }
  }

  async saveEmbeddingCache(): Promise<void> {
    const dir = path.dirname(this.embeddingCachePath());
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      this.embeddingCachePath(),
      JSON.stringify(this.embeddingCache),
    );
  }

  getCachedEmbedding(hash: string): number[] | undefined {
    return this.embeddingCache[hash];
  }

  setCachedEmbedding(hash: string, vector: number[]): void {
    this.embeddingCache[hash] = vector;
    // Evict oldest entries if cache grows too large
    const keys = Object.keys(this.embeddingCache);
    if (keys.length > MAX_EMBEDDING_CACHE_SIZE) {
      const toRemove = keys.slice(0, keys.length - MAX_EMBEDDING_CACHE_SIZE);
      for (const k of toRemove) {
        delete this.embeddingCache[k];
      }
    }
  }

  async clearEmbeddingCache(): Promise<void> {
    this.embeddingCache = {};
    await this.saveEmbeddingCache();
  }

  // ---------- document chunks ----------

  async addChunks(
    chunks: Array<DocumentChunk & { vector: number[] }>,
  ): Promise<void> {
    await this.ensureInit();
    if (chunks.length === 0) {
      return;
    }
    const rows = chunks.map((c) => ({
      id: c.id,
      text: c.text,
      vector: c.vector,
      path: c.path,
      startLine: c.startLine,
      endLine: c.endLine,
      hash: c.hash,
      createdAt: Date.now(),
    }));
    await this.chunksTable!.add(rows);
  }

  async deleteChunksByPath(filePath: string): Promise<void> {
    await this.ensureInit();
    // Escape single quotes in path
    const escaped = filePath.replace(/'/g, "''");
    await this.chunksTable!.delete(`path = '${escaped}'`);
  }

  async vectorSearchChunks(
    vector: number[],
    limit: number,
  ): Promise<
    Array<{
      id: string;
      text: string;
      path: string;
      startLine: number;
      endLine: number;
      score: number;
    }>
  > {
    await this.ensureInit();
    const results = await this.chunksTable!.vectorSearch(vector)
      .limit(limit)
      .toArray();

    return results.map((row) => {
      const distance = (row._distance as number) ?? 0;
      // L2 distance → similarity: sim = 1 / (1 + d)
      const score = 1 / (1 + distance);
      return {
        id: row.id as string,
        text: row.text as string,
        path: row.path as string,
        startLine: row.startLine as number,
        endLine: row.endLine as number,
        score,
      };
    });
  }

  async ftsSearchChunks(
    query: string,
    limit: number,
  ): Promise<
    Array<{
      id: string;
      text: string;
      path: string;
      startLine: number;
      endLine: number;
      rank: number;
    }>
  > {
    await this.ensureInit();
    try {
      const results = await this.chunksTable!
        .search(query, "fts")
        .limit(limit)
        .toArray();

      return results.map((row, index) => ({
        id: row.id as string,
        text: row.text as string,
        path: row.path as string,
        startLine: row.startLine as number,
        endLine: row.endLine as number,
        rank: index,
      }));
    } catch {
      // FTS not available, return empty
      return [];
    }
  }

  async createFtsIndex(): Promise<boolean> {
    await this.ensureInit();
    try {
      await this.chunksTable!.createIndex("text", {
        config: lancedb.Index.fts(),
      });
      return true;
    } catch {
      return false;
    }
  }

  async countChunks(): Promise<number> {
    await this.ensureInit();
    return this.chunksTable!.countRows();
  }

  // ---------- memories ----------

  async storeMemory(entry: {
    text: string;
    vector: number[];
    importance: number;
    category: MemoryCategory;
  }): Promise<MemoryEntry> {
    await this.ensureInit();
    const id = randomUUID();
    const createdAt = Date.now();
    await this.memoriesTable!.add([
      {
        id,
        text: entry.text,
        vector: entry.vector,
        importance: entry.importance,
        category: entry.category,
        createdAt,
      },
    ]);
    return {
      id,
      text: entry.text,
      vector: new Float32Array(entry.vector),
      importance: entry.importance,
      category: entry.category,
      createdAt,
    };
  }

  async searchMemories(
    vector: number[],
    limit = 5,
    minScore = 0.3,
  ): Promise<MemorySearchResult[]> {
    await this.ensureInit();
    const results = await this.memoriesTable!.vectorSearch(vector)
      .limit(limit)
      .toArray();

    const mapped = results.map((row) => {
      const distance = (row._distance as number) ?? 0;
      const score = 1 / (1 + distance);
      return {
        entry: {
          id: row.id as string,
          text: row.text as string,
          vector: new Float32Array(row.vector as number[]),
          importance: row.importance as number,
          category: row.category as MemoryCategory,
          createdAt: row.createdAt as number,
        },
        score,
      };
    });

    return mapped.filter((r) => r.score >= minScore);
  }

  async deleteMemory(id: string): Promise<boolean> {
    await this.ensureInit();
    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(id)) {
      throw new Error(`Invalid memory ID format: ${id}`);
    }
    await this.memoriesTable!.delete(`id = '${id}'`);
    return true;
  }

  async countMemories(): Promise<number> {
    await this.ensureInit();
    return this.memoriesTable!.countRows();
  }
}
