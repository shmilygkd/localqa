import { Command } from "commander";
import { loadConfig, saveConfig, getConfigPath, setConfigValue } from "../config.js";
import { LMClient } from "../lm-client.js";
import { Storage } from "../storage.js";
import { Memory } from "../memory.js";
import { registerChatCommand } from "./chat.js";
import { registerSearchCommand } from "./search.js";
import { registerIndexCommand } from "./index-cmd.js";
import { registerStatusCommand } from "./status.js";
import { registerMemoryCommand } from "./memory-cmd.js";
import { registerInitCommand } from "./init.js";

export function createCli(): Command {
  const program = new Command();
  program
    .name("localqa")
    .description("Local personal knowledge assistant powered by LM Studio + LanceDB")
    .version("0.1.0");

  // health command
  program
    .command("health")
    .description("Check LM Studio connection and available models")
    .action(async () => {
      const config = await loadConfig();
      const lm = new LMClient(config.lmStudio);
      const result = await lm.ping();

      if (result.ok) {
        console.log("LM Studio: connected");
        console.log(`Models loaded: ${result.models.length}`);
        for (const m of result.models) {
          console.log(`  - ${m}`);
        }
        if (config.lmStudio.chatModel) {
          const hasChatModel = result.models.some((m) =>
            m.includes(config.lmStudio.chatModel),
          );
          console.log(
            `Chat model (${config.lmStudio.chatModel}): ${hasChatModel ? "available" : "NOT loaded"}`,
          );
        } else {
          console.log("Chat model: not configured (set with: localqa config set lmStudio.chatModel <model>)");
        }
        if (config.lmStudio.embeddingModel) {
          const hasEmbed = result.models.some((m) =>
            m.includes(config.lmStudio.embeddingModel),
          );
          console.log(
            `Embedding model (${config.lmStudio.embeddingModel}): ${hasEmbed ? "available" : "NOT loaded"}`,
          );
        }
      } else {
        console.error("LM Studio: not reachable");
        console.error(`Tried: ${config.lmStudio.baseUrl}`);
        console.error("Make sure LM Studio is running with the local server enabled.");
        process.exit(1);
      }
    });

  // config command
  const configCmd = program
    .command("config")
    .description("View or modify configuration");

  configCmd
    .command("show")
    .description("Show current configuration")
    .action(async () => {
      const config = await loadConfig();
      console.log(`Config file: ${getConfigPath()}\n`);
      console.log(JSON.stringify(config, null, 2));
    });

  configCmd
    .command("set")
    .description("Set a configuration value")
    .argument("<key>", "Dot-path key (e.g. lmStudio.chatModel)")
    .argument("<value>", "Value to set")
    .action(async (key: string, value: string) => {
      const config = await loadConfig();
      try {
        const updated = setConfigValue(config, key, value);
        await saveConfig(updated);
        console.log(`Set ${key} = ${value}`);
      } catch (err) {
        console.error(String(err));
        process.exit(1);
      }
    });

  // Default config show when no subcommand
  configCmd.action(async () => {
    const config = await loadConfig();
    console.log(`Config file: ${getConfigPath()}\n`);
    console.log(JSON.stringify(config, null, 2));
  });

  // Create shared deps factory - auto-detects embedding dimension
  const createDeps = async () => {
    const config = await loadConfig();
    const lm = new LMClient(config.lmStudio);
    const dim = await lm.getEmbeddingDim();
    const storage = new Storage(config.storage.dbPath, dim);
    const memory = new Memory(lm, storage, config.memory);
    return { config, lm, storage, memory };
  };

  // Lightweight factory for commands that don't need LM Studio connection
  const createLocalDeps = async () => {
    const config = await loadConfig();
    // Use a default dim (768) for read-only operations; the actual dim
    // only matters when writing vectors, and status just reads counts.
    const storage = new Storage(config.storage.dbPath, 768);
    return { config, storage };
  };

  registerInitCommand(program);
  registerChatCommand(program, createDeps);
  registerSearchCommand(program, createDeps);
  registerIndexCommand(program, createDeps);
  registerStatusCommand(program, createDeps, createLocalDeps);
  registerMemoryCommand(program, createDeps);

  return program;
}
