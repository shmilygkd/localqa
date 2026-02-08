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

export function registerMemoryCommand(
  program: Command,
  createDeps: () => Promise<Deps>,
): void {
  const memCmd = program
    .command("memory")
    .description("Manage conversation memories");

  memCmd
    .command("list")
    .description("Show memory count and stats")
    .action(async () => {
      const deps = await createDeps();
      const count = await deps.memory.count();
      console.log(`Total memories: ${count}`);
    });

  memCmd
    .command("search")
    .description("Search memories")
    .argument("<query>", "Search query")
    .option("-n, --limit <n>", "Max results", "5")
    .option("--json", "Output as JSON")
    .action(async (query: string, opts: { limit: string; json: boolean }) => {
      const deps = await createDeps();
      const results = await deps.memory.recall(query, parseInt(opts.limit), 0.1);

      if (results.length === 0) {
        console.log("No memories found.");
        return;
      }

      if (opts.json) {
        const output = results.map((r) => ({
          id: r.entry.id,
          text: r.entry.text,
          category: r.entry.category,
          importance: r.entry.importance,
          score: r.score,
          createdAt: new Date(r.entry.createdAt).toISOString(),
        }));
        console.log(JSON.stringify(output, null, 2));
        return;
      }

      for (const [i, r] of results.entries()) {
        const score = (r.score * 100).toFixed(0);
        const date = new Date(r.entry.createdAt).toLocaleDateString();
        console.log(
          `${i + 1}. [${r.entry.category}] ${r.entry.text} (${score}%, ${date})`,
        );
        console.log(`   ID: ${r.entry.id}`);
        console.log();
      }
    });

  memCmd
    .command("store")
    .description("Manually store a memory")
    .argument("<text>", "Memory text")
    .option("-c, --category <cat>", "Category: preference/fact/decision/entity/other")
    .option("-i, --importance <n>", "Importance 0-1", "0.7")
    .action(
      async (
        text: string,
        opts: { category?: string; importance: string },
      ) => {
        const deps = await createDeps();
        const entry = await deps.memory.store(text, {
          importance: parseFloat(opts.importance),
          category: (opts.category as any) ?? undefined,
        });
        if (entry) {
          console.log(`Stored memory: ${entry.id}`);
          console.log(`  Category: ${entry.category}`);
          console.log(`  Text: ${entry.text.slice(0, 100)}`);
        } else {
          console.log("Similar memory already exists (duplicate detected).");
        }
      },
    );

  memCmd
    .command("forget")
    .description("Delete a memory by ID or search query")
    .argument("<id-or-query>", "Memory ID (UUID) or search query")
    .action(async (input: string) => {
      const deps = await createDeps();
      const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

      if (uuidRegex.test(input)) {
        await deps.memory.forget(input);
        console.log(`Memory ${input} deleted.`);
      } else {
        const result = await deps.memory.forgetByQuery(input);
        if (result.deleted.length > 0) {
          console.log(`Deleted memory: ${result.deleted[0]}`);
        } else if (result.candidates.length > 0) {
          console.log("Multiple matches found. Specify an ID:");
          for (const c of result.candidates) {
            console.log(
              `  ${c.entry.id.slice(0, 8)}... ${c.entry.text.slice(0, 60)}`,
            );
          }
        } else {
          console.log("No matching memories found.");
        }
      }
    });
}
