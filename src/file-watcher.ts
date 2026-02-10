import * as chokidar from "chokidar";
import path from "node:path";
import {
  discoverFiles,
  getFileInfo,
  processFile,
} from "./document-processor.js";
import type { LMClient } from "./lm-client.js";
import type { Storage } from "./storage.js";
import type { LocalQAConfig } from "./types.js";

/**
 * File watcher with debounced incremental re-indexing.
 * Ported from OpenClaw's chokidar pattern.
 */
export class FileWatcher {
  private watcher: chokidar.FSWatcher | null = null;
  private dirty = false;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private syncing = false;

  constructor(
    private lm: LMClient,
    private storage: Storage,
    private config: LocalQAConfig,
    private log: (msg: string) => void = console.log,
  ) {}

  start(): void {
    if (this.watcher) {
      return;
    }
    const paths = this.config.knowledgeBase.paths;
    if (paths.length === 0) {
      return;
    }

    this.watcher = chokidar.watch(paths, {
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: this.config.knowledgeBase.watchDebounceMs,
        pollInterval: 100,
      },
    });

    const markDirty = () => {
      this.dirty = true;
      this.scheduleSync();
    };

    this.watcher.on("add", markDirty);
    this.watcher.on("change", markDirty);
    this.watcher.on("unlink", markDirty);

    this.log("[watch] Watching for file changes...");
  }

  stop(): void {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.watcher) {
      void this.watcher.close();
      this.watcher = null;
    }
  }

  private scheduleSync(): void {
    if (this.syncTimer) {
      return;
    }
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      if (this.dirty && !this.syncing) {
        this.dirty = false;
        void this.incrementalSync().catch((err) => {
          this.log(`[watch] Sync error: ${String(err)}`);
        });
      }
    }, this.config.knowledgeBase.watchDebounceMs);
  }

  private async incrementalSync(): Promise<void> {
    this.syncing = true;
    try {
      const { added, updated, removed } = await indexFiles(
        this.lm,
        this.storage,
        this.config,
        this.log,
      );
      if (added + updated + removed > 0) {
        this.log(
          `[watch] Synced: ${added} added, ${updated} updated, ${removed} removed`,
        );
      }
    } finally {
      this.syncing = false;
    }
  }
}

/**
 * Full or incremental indexing of configured paths.
 * Returns counts of added/updated/removed files.
 */
export async function indexFiles(
  lm: LMClient,
  storage: Storage,
  config: LocalQAConfig,
  log: (msg: string) => void = console.log,
  force = false,
): Promise<{ added: number; updated: number; removed: number }> {
  const fileIndex = storage.getFileIndex();
  let added = 0;
  let updated = 0;
  let removed = 0;

  // Discover all current files
  const allFiles = new Set<string>();
  for (const dir of config.knowledgeBase.paths) {
    const files = await discoverFiles(dir);
    for (const f of files) {
      allFiles.add(f);
    }
  }

  // Find removed files
  for (const indexedPath of Object.keys(fileIndex)) {
    if (!allFiles.has(indexedPath)) {
      const entry = fileIndex[indexedPath]!;
      await storage.deleteChunksByPath(entry.path);
      storage.removeFileEntry(indexedPath);
      removed++;
    }
  }

  // Process new/changed files
  const BATCH_SIZE = 10;
  const filesToProcess: string[] = [];

  for (const filePath of allFiles) {
    const info = await getFileInfo(filePath, log);
    if (!info) {
      continue;
    }

    const existing = fileIndex[filePath];
    if (!force && existing && existing.hash === info.hash) {
      continue; // unchanged
    }

    filesToProcess.push(filePath);
    if (existing) {
      updated++;
    } else {
      added++;
    }
  }

  // Process in batches
  for (let i = 0; i < filesToProcess.length; i += BATCH_SIZE) {
    const batch = filesToProcess.slice(i, i + BATCH_SIZE);
    log(
      `[index] Processing batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(filesToProcess.length / BATCH_SIZE)}...`,
    );

    for (const filePath of batch) {
      try {
        // Determine base path (first matching knowledge base path)
        const basePath =
          config.knowledgeBase.paths.find((p) => filePath.startsWith(p)) ??
          path.dirname(filePath);

        // Delete old chunks if updating
        const relPath = path.relative(basePath, filePath).replace(/\\/g, "/");
        await storage.deleteChunksByPath(relPath);

        // Process and chunk file (returns chunks + hash + mtime in one read)
        const result = await processFile(filePath, basePath, config.chunking);
        if (!result || result.chunks.length === 0) {
          continue;
        }
        const { chunks, contentHash, mtimeMs } = result;

        // Generate embeddings (use cache when available)
        const textsToEmbed: string[] = [];
        const textIndices: number[] = [];

        for (let j = 0; j < chunks.length; j++) {
          const chunk = chunks[j]!;
          const cached = storage.getCachedEmbedding(chunk.hash);
          if (!cached) {
            textsToEmbed.push(chunk.text);
            textIndices.push(j);
          }
        }

        // Batch embed uncached texts
        if (textsToEmbed.length > 0) {
          const newEmbeddings = await lm.embedBatch(textsToEmbed);
          for (let j = 0; j < newEmbeddings.length; j++) {
            const chunkIndex = textIndices[j]!;
            const chunk = chunks[chunkIndex]!;
            storage.setCachedEmbedding(chunk.hash, newEmbeddings[j]!);
          }
        }

        // Build chunk rows with vectors
        const chunkRows = chunks.map((chunk) => {
          const vector = storage.getCachedEmbedding(chunk.hash)!;
          return { ...chunk, vector };
        });

        await storage.addChunks(chunkRows);

        // Update file index (using hash/mtime from processFile, no re-read)
        storage.setFileEntry(filePath, {
          path: relPath,
          hash: contentHash,
          mtimeMs,
          chunkCount: chunks.length,
        });
      } catch (err) {
        log(`[index] Error processing ${filePath}: ${String(err)}`);
      }
    }
  }

  // Persist auxiliary files
  await storage.saveFileIndex();
  await storage.saveEmbeddingCache();

  // Try to create FTS index (best-effort)
  if (added + updated > 0) {
    await storage.createFtsIndex();
  }

  return { added, updated, removed };
}
