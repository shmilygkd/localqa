import type { Command } from "commander";
import { hybridSearch } from "../search.js";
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

export function registerSearchCommand(
  program: Command,
  createDeps: () => Promise<Deps>,
): void {
  program
    .command("search")
    .description("Search your knowledge base")
    .argument("<query>", "Search query")
    .option("-n, --limit <n>", "Max results", "10")
    .option("--json", "Output as JSON")
    .action(async (query: string, opts: { limit: string; json: boolean }) => {
      const deps = await createDeps();
      const maxResults = parseInt(opts.limit, 10);
      if (isNaN(maxResults) || maxResults < 1) {
        console.error("Invalid --limit value, must be a positive integer.");
        process.exit(1);
      }
      const config = { ...deps.config.search, maxResults };
      const results = await hybridSearch(query, deps.lm, deps.storage, config);

      if (results.length === 0) {
        console.log("No results found.");
        return;
      }

      if (opts.json) {
        console.log(JSON.stringify(results, null, 2));
        return;
      }

      for (const [i, r] of results.entries()) {
        const score = (r.score * 100).toFixed(0);
        console.log(`${i + 1}. ${r.path}:${r.startLine}-${r.endLine} (${score}%)`);
        console.log(`   ${r.snippet.slice(0, 120).replace(/\n/g, " ")}`);
        console.log();
      }
    });
}
