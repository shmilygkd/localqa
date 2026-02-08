import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { LocalQAConfig } from "./types.js";

const CONFIG_DIR = path.join(os.homedir(), ".localqa");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");

const DEFAULT_CONFIG: LocalQAConfig = {
  lmStudio: {
    baseUrl: "http://localhost:1234/v1",
    chatModel: "",
    embeddingModel: "nomic-embed-text-v1.5",
  },
  knowledgeBase: {
    paths: [],
    watchEnabled: true,
    watchDebounceMs: 1500,
  },
  chunking: { tokens: 400, overlap: 80 },
  search: {
    vectorWeight: 0.7,
    textWeight: 0.3,
    maxResults: 10,
    minScore: 0.1,
  },
  memory: {
    autoCapture: true,
    autoRecall: true,
    duplicateThreshold: 0.95,
  },
  storage: {
    dbPath: path.join(CONFIG_DIR, "data", "lancedb"),
  },
  server: {
    port: 19820,
    host: "127.0.0.1",
  },
};

export async function loadConfig(): Promise<LocalQAConfig> {
  try {
    const raw = await fs.readFile(CONFIG_FILE, "utf-8");
    const user = JSON.parse(raw) as Partial<LocalQAConfig>;
    return mergeConfig(DEFAULT_CONFIG, user);
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function saveConfig(config: LocalQAConfig): Promise<void> {
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true });
  await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2));
}

export function getConfigPath(): string {
  return CONFIG_FILE;
}

export function getDataDir(): string {
  return path.join(CONFIG_DIR, "data");
}

function mergeConfig(
  defaults: LocalQAConfig,
  user: Partial<LocalQAConfig>,
): LocalQAConfig {
  return {
    lmStudio: { ...defaults.lmStudio, ...user.lmStudio },
    knowledgeBase: { ...defaults.knowledgeBase, ...user.knowledgeBase },
    chunking: { ...defaults.chunking, ...user.chunking },
    search: { ...defaults.search, ...user.search },
    memory: { ...defaults.memory, ...user.memory },
    storage: { ...defaults.storage, ...user.storage },
    server: { ...defaults.server, ...user.server },
  };
}

/**
 * Set a nested config value by dot-path (e.g. "lmStudio.chatModel").
 */
export function setConfigValue(
  config: LocalQAConfig,
  key: string,
  value: string,
): LocalQAConfig {
  const parts = key.split(".");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let obj: any = config;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i]!;
    if (obj[part] === undefined || typeof obj[part] !== "object") {
      throw new Error(`Invalid config key: ${key}`);
    }
    obj = obj[part];
  }
  const last = parts[parts.length - 1]!;
  if (!(last in obj)) {
    throw new Error(`Invalid config key: ${key}`);
  }

  // Coerce types
  const current = obj[last];
  if (typeof current === "number") {
    obj[last] = Number(value);
  } else if (typeof current === "boolean") {
    obj[last] = value === "true" || value === "1";
  } else if (Array.isArray(current)) {
    obj[last] = value.split(",").map((s: string) => s.trim());
  } else {
    obj[last] = value;
  }

  return config;
}
