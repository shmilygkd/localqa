import type { Command } from "commander";
import readline from "node:readline";
import type { EventEmitter } from "node:events";
import { RAGPipeline } from "../rag.js";
import type { LMClient } from "../lm-client.js";
import type { Storage } from "../storage.js";
import type { Memory } from "../memory.js";
import type { LocalQAConfig } from "../types.js";
import { FileWatcher } from "../file-watcher.js";

type Deps = {
  config: LocalQAConfig;
  lm: LMClient;
  storage: Storage;
  memory: Memory;
};

export function registerChatCommand(
  program: Command,
  createDeps: () => Promise<Deps>,
): void {
  program
    .command("chat")
    .description("Interactive RAG chat with your knowledge base")
    .option("--no-watch", "Disable file watching")
    .option("--no-stream", "Disable streaming output")
    .action(async (opts: { watch: boolean; stream: boolean }) => {
      const deps = await createDeps();
      const rag = new RAGPipeline(deps.lm, deps.storage, deps.memory, deps.config);

      // Start file watcher if enabled
      let watcher: FileWatcher | null = null;
      if (opts.watch && deps.config.knowledgeBase.watchEnabled) {
        watcher = new FileWatcher(deps.lm, deps.storage, deps.config);
        watcher.start();
      }

      console.log("LocalQA Chat (type /quit to exit, /clear to reset history)\n");

      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });

      const prompt = () => {
        process.stdout.write("you> ");
      };

      prompt();

      const handleLine = async (line: string) => {
        const input = line.trim();
        if (!input) {
          prompt();
          return;
        }

        if (input === "/quit" || input === "/exit") {
          watcher?.stop();
          rl.close();
          return;
        }

        if (input === "/clear") {
          rag.clearHistory();
          console.log("(conversation cleared)\n");
          prompt();
          return;
        }

        if (input === "/history") {
          const history = rag.getHistory();
          if (history.length === 0) {
            console.log("(no history)\n");
          } else {
            for (const msg of history) {
              console.log(`[${msg.role}] ${msg.content.slice(0, 100)}...`);
            }
            console.log();
          }
          prompt();
          return;
        }

        try {
          if (opts.stream) {
            process.stdout.write("\nassistant> ");
            await rag.query(input, {
              stream: true,
              onChunk: (chunk) => process.stdout.write(chunk),
            });
            process.stdout.write("\n\n");
          } else {
            const response = await rag.query(input);
            console.log(`\nassistant> ${response}\n`);
          }
        } catch (err) {
          console.error(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        }

        prompt();
      };

      // Node 24 types restrict `.on()` on readline.Interface;
      // cast to EventEmitter for event binding.
      const emitter = rl as unknown as EventEmitter;
      emitter.on("line", handleLine);
      emitter.on("close", () => {
        watcher?.stop();
        process.exit(0);
      });
    });
}
