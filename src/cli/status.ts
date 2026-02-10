import type { Command } from "commander";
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

type LocalDeps = {
  config: LocalQAConfig;
  storage: Storage;
};

export function registerStatusCommand(
  program: Command,
  _createDeps: () => Promise<Deps>,
  createLocalDeps?: () => Promise<LocalDeps>,
): void {
  program
    .command("status")
    .description("Show knowledge base statistics")
    .action(async () => {
      const deps = createLocalDeps
        ? await createLocalDeps()
        : await _createDeps();

      const fileIndex = deps.storage.getFileIndex();
      const fileCount = Object.keys(fileIndex).length;
      const totalChunks = Object.values(fileIndex).reduce(
        (sum, entry) => sum + entry.chunkCount,
        0,
      );

      let chunkCount = 0;
      let memoryCount = 0;
      try {
        chunkCount = await deps.storage.countChunks();
        memoryCount = await deps.storage.countMemories();
      } catch {
        // DB may not be initialized yet
      }

      console.log("LocalQA Status");
      console.log("==============");
      console.log(`Files indexed:    ${fileCount}`);
      console.log(`Chunks (index):   ${totalChunks}`);
      console.log(`Chunks (DB):      ${chunkCount}`);
      console.log(`Memories:         ${memoryCount}`);
      console.log();
      console.log(`Knowledge paths:  ${deps.config.knowledgeBase.paths.length > 0 ? deps.config.knowledgeBase.paths.join(", ") : "(none)"}`);
      console.log(`Watch enabled:    ${deps.config.knowledgeBase.watchEnabled}`);
      console.log(`Chat model:       ${deps.config.lmStudio.chatModel || "(not set)"}`);
      console.log(`Embedding model:  ${deps.config.lmStudio.embeddingModel}`);
      console.log(`DB path:          ${deps.config.storage.dbPath}`);
    });
}
