import type { Command } from "commander";
import readline from "node:readline";
import fs from "node:fs/promises";
import { CONFIG_DIR, loadConfig, saveConfig } from "../config.js";
import { LMClient } from "../lm-client.js";
import { Storage } from "../storage.js";
import { Memory } from "../memory.js";
import { indexFiles } from "../file-watcher.js";

export function registerInitCommand(program: Command): void {
  program
    .command("init")
    .description("Interactive setup wizard for LocalQA")
    .action(async () => {
      console.log("LocalQA Setup\n");

      // 1. Ensure config directory
      await fs.mkdir(CONFIG_DIR, { recursive: true });
      console.log(`Config directory: ${CONFIG_DIR}`);

      const config = await loadConfig();

      // 2. Check LM Studio connection
      const lm = new LMClient(config.lmStudio);
      const ping = await lm.ping();

      if (ping.ok) {
        console.log(`LM Studio: connected (${ping.models.length} models loaded)\n`);

        // 3. Select chat model
        if (ping.models.length > 0) {
          console.log("Available models:");
          for (let i = 0; i < ping.models.length; i++) {
            console.log(`  [${i + 1}] ${ping.models[i]}`);
          }
          const chatAnswer = await ask(
            `\nChat model${config.lmStudio.chatModel ? ` (current: ${config.lmStudio.chatModel})` : ""}: `,
          );
          if (chatAnswer.trim()) {
            const num = parseInt(chatAnswer, 10);
            if (num >= 1 && num <= ping.models.length) {
              config.lmStudio.chatModel = ping.models[num - 1]!;
            } else {
              config.lmStudio.chatModel = chatAnswer.trim();
            }
          }
          console.log(`  -> ${config.lmStudio.chatModel}\n`);

          // 4. Confirm embedding model
          const embedAnswer = await ask(
            `Embedding model (Enter to keep: ${config.lmStudio.embeddingModel}): `,
          );
          if (embedAnswer.trim()) {
            config.lmStudio.embeddingModel = embedAnswer.trim();
          }
          console.log(`  -> ${config.lmStudio.embeddingModel}\n`);
        }
      } else {
        console.log("LM Studio: not reachable");
        console.log(`  Tried: ${config.lmStudio.baseUrl}`);
        console.log("  Start LM Studio and load models, then run:");
        console.log("    localqa config set lmStudio.chatModel <model-name>\n");
      }

      // 5. Knowledge base paths
      console.log("Knowledge base paths:");
      if (config.knowledgeBase.paths.length > 0) {
        for (const p of config.knowledgeBase.paths) {
          console.log(`  - ${p}`);
        }
      }

      let addMore = true;
      while (addMore) {
        const pathAnswer = await ask(
          "Add path (or Enter to skip): ",
        );
        if (!pathAnswer.trim()) {
          addMore = false;
          break;
        }
        const resolved = pathAnswer.trim().replace(/^~/, process.env.HOME ?? "~");
        try {
          const stat = await fs.stat(resolved);
          if (stat.isDirectory()) {
            if (!config.knowledgeBase.paths.includes(resolved)) {
              config.knowledgeBase.paths.push(resolved);
              console.log(`  Added: ${resolved}`);
            } else {
              console.log(`  Already configured: ${resolved}`);
            }
          } else {
            console.log(`  Not a directory: ${resolved}`);
          }
        } catch {
          console.log(`  Path not found: ${resolved}`);
        }
      }
      console.log();

      // 6. Save config
      await saveConfig(config);
      console.log("Configuration saved.\n");
      console.log("Summary:");
      console.log(`  Chat model:      ${config.lmStudio.chatModel || "(not set)"}`);
      console.log(`  Embedding model: ${config.lmStudio.embeddingModel}`);
      console.log(`  KB paths:        ${config.knowledgeBase.paths.length > 0 ? config.knowledgeBase.paths.join(", ") : "(none)"}`);
      console.log();

      // 7. Optional first index
      if (ping.ok && config.lmStudio.chatModel && config.knowledgeBase.paths.length > 0) {
        const indexAnswer = await ask("Run initial index now? (Y/n) ");
        if (indexAnswer.toLowerCase() !== "n") {
          console.log("\nIndexing...\n");
          const fullLm = new LMClient(config.lmStudio);
          const dim = await fullLm.getEmbeddingDim();
          const storage = new Storage(config.storage.dbPath, dim);
          const memory = new Memory(fullLm, storage, config.memory);
          void memory; // memory not used during indexing, but deps pattern kept consistent
          const result = await indexFiles(fullLm, storage, config, console.log);
          console.log(`\nDone: ${result.added} added, ${result.updated} updated, ${result.removed} removed.`);
        }
      }

      console.log("\nSetup complete. Run `localqa chat` to start chatting.");
    });
}

function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}
