import type { Command } from "commander";
import { indexFiles } from "../file-watcher.js";
import type { LMClient } from "../lm-client.js";
import type { Storage } from "../storage.js";
import type { Memory } from "../memory.js";
import type { LocalQAConfig } from "../types.js";

type Deps = {
  config: LocalQAConfig;
  lm: LMClient;
  storage: Storage;
  memory: Memory;
};

export function registerIndexCommand(
  program: Command,
  createDeps: () => Promise<Deps>,
): void {
  program
    .command("index")
    .description("Index knowledge base files")
    .option("--force", "Force full re-index (ignore cache)")
    .action(async (opts: { force: boolean }) => {
      const deps = await createDeps();
      const paths = deps.config.knowledgeBase.paths;

      if (paths.length === 0) {
        console.error("No knowledge base paths configured.");
        console.error("Add paths with: localqa config set knowledgeBase.paths /path/to/docs");
        process.exit(1);
      }

      console.log(`Indexing ${paths.length} path(s)...`);
      for (const p of paths) {
        console.log(`  - ${p}`);
      }
      console.log();

      if (opts.force) {
        console.log("Force mode: resetting chunks table and embedding cache...");
        await deps.storage.resetChunksTable();
        await deps.storage.clearEmbeddingCache();
      }

      const start = Date.now();
      const result = await indexFiles(
        deps.lm,
        deps.storage,
        deps.config,
        console.log,
        opts.force,
      );
      const elapsed = ((Date.now() - start) / 1000).toFixed(1);

      console.log();
      console.log(`Done in ${elapsed}s:`);
      console.log(`  Added:   ${result.added}`);
      console.log(`  Updated: ${result.updated}`);
      console.log(`  Removed: ${result.removed}`);
    });
}
