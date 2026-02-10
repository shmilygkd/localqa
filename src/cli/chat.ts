import type { Command } from "commander";
import readline from "node:readline";
import type { EventEmitter } from "node:events";
import { RAGPipeline } from "../rag.js";
import type { LMClient } from "../lm-client.js";
import type { Storage } from "../storage.js";
import type { Memory } from "../memory.js";
import type { LocalQAConfig, Conversation } from "../types.js";
import { FileWatcher } from "../file-watcher.js";
import { indexFiles } from "../file-watcher.js";
import { ConversationStore } from "../conversation-store.js";
import { getDataDir } from "../config.js";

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
    .option("--resume [id]", "Resume a previous session (latest if no id)")
    .action(async (opts: { watch: boolean; stream: boolean; resume?: string | true }) => {
      const deps = await createDeps();
      const rag = new RAGPipeline(deps.lm, deps.storage, deps.memory, deps.config);
      const convStore = new ConversationStore(getDataDir());

      // Auto-index check
      await checkAndPromptIndex(deps);

      // Session management
      let conversation: Conversation | null = null;

      if (opts.resume !== undefined) {
        // --resume was passed (with or without id)
        const id = typeof opts.resume === "string" ? opts.resume : undefined;
        const loaded = id ? await convStore.load(id) : await convStore.loadLatest();
        if (loaded) {
          conversation = loaded;
          rag.loadHistory(loaded.messages);
          console.log(`Resumed session: ${loaded.title} (${loaded.messages.length / 2} exchanges)`);
          console.log(`Session ID: ${loaded.id}\n`);
        } else {
          console.log(id ? `Session ${id} not found, starting new.` : "No previous session found, starting new.\n");
        }
      }

      // Start file watcher if enabled
      let watcher: FileWatcher | null = null;
      if (opts.watch && deps.config.knowledgeBase.watchEnabled) {
        watcher = new FileWatcher(deps.lm, deps.storage, deps.config);
        watcher.start();
      }

      console.log("LocalQA Chat (type /quit to exit, /clear to reset, /sessions to list)\n");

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
          conversation = null;
          console.log("(conversation cleared — next message starts a new session)\n");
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

        if (input === "/sessions") {
          const sessions = await convStore.list(10);
          if (sessions.length === 0) {
            console.log("(no saved sessions)\n");
          } else {
            console.log("Recent sessions:");
            for (const s of sessions) {
              const date = new Date(s.updatedAt).toLocaleString();
              const exchanges = s.messages.length / 2;
              console.log(`  ${s.id.slice(0, 8)}  ${date}  (${exchanges} exchanges)  ${s.title}`);
            }
            console.log("\nResume with: chat --resume <id>\n");
          }
          prompt();
          return;
        }

        // Lazy-create conversation on first user message
        if (!conversation) {
          conversation = convStore.create(input);
        }

        try {
          let response: string;
          if (opts.stream) {
            process.stdout.write("\nassistant> ");
            response = await rag.query(input, {
              stream: true,
              onChunk: (chunk) => process.stdout.write(chunk),
            });
            process.stdout.write("\n\n");
          } else {
            response = await rag.query(input);
            console.log(`\nassistant> ${response}\n`);
          }

          // Auto-save conversation
          await convStore.appendExchange(conversation, input, response);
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

/**
 * Check if index is empty and prompt user to run indexing.
 */
async function checkAndPromptIndex(deps: Deps): Promise<void> {
  const paths = deps.config.knowledgeBase.paths;
  if (paths.length === 0) return;

  let count: number;
  try {
    count = await deps.storage.countChunks();
  } catch {
    return;
  }

  if (count > 0) return;

  const answer = await askOnce("No index found. Index now? (Y/n) ");
  if (answer.toLowerCase() === "n") {
    console.log("Skipping indexing. Run `localqa index` later.\n");
    return;
  }

  console.log("Indexing knowledge base...\n");
  const result = await indexFiles(deps.lm, deps.storage, deps.config, console.log);
  console.log(`\nDone: ${result.added} added, ${result.updated} updated, ${result.removed} removed.\n`);
}

function askOnce(question: string): Promise<string> {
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
