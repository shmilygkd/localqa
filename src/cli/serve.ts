import type { Command } from "commander";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { LMClient } from "../lm-client.js";
import type { Storage } from "../storage.js";
import type { Memory } from "../memory.js";
import type { LocalQAConfig } from "../types.js";
import { createServer } from "../server.js";

type Deps = {
  config: LocalQAConfig;
  lm: LMClient;
  storage: Storage;
  memory: Memory;
};

const DATA_DIR = path.join(os.homedir(), ".localqa");
const PID_FILE = path.join(DATA_DIR, "server.pid");
const LOG_FILE = path.join(DATA_DIR, "server.log");
const PLIST_NAME = "com.localqa.server";
const PLIST_PATH = path.join(
  os.homedir(),
  "Library",
  "LaunchAgents",
  `${PLIST_NAME}.plist`,
);

async function writePid(pid: number): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(PID_FILE, String(pid));
}

async function readPid(): Promise<number | null> {
  try {
    const raw = await fs.readFile(PID_FILE, "utf-8");
    return parseInt(raw.trim(), 10);
  } catch {
    return null;
  }
}

async function removePid(): Promise<void> {
  try {
    await fs.unlink(PID_FILE);
  } catch {
    // ignore
  }
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function registerServeCommand(
  program: Command,
  createDeps: () => Promise<Deps>,
): void {
  const serve = program
    .command("serve")
    .description("Start the HTTP API server");

  // localqa serve (start)
  serve
    .option("-p, --port <port>", "Port number")
    .option("-H, --host <host>", "Host address")
    .action(async (opts: { port?: string; host?: string }) => {
      const deps = await createDeps();
      const port = opts.port
        ? parseInt(opts.port, 10)
        : deps.config.server.port;
      const host = opts.host ?? deps.config.server.host;

      const server = createServer(deps);

      server.listen(port, host, () => {
        console.log(`LocalQA server listening on http://${host}:${port}`);
        console.log("Press Ctrl+C to stop\n");
        console.log("Endpoints:");
        console.log(`  GET  /api/health`);
        console.log(`  GET  /api/search?q=...&n=...`);
        console.log(`  POST /api/chat`);
        console.log(`  POST /api/chat/clear`);
        console.log(`  GET  /api/status`);
        console.log(`  GET  /api/memories/search?q=...&n=...`);
        console.log(`  DELETE /api/memories/:id`);
      });

      await writePid(process.pid);

      const shutdown = () => {
        console.log("\nShutting down...");
        server.close(() => {
          removePid().then(() => process.exit(0));
        });
        // Force exit after 5s
        setTimeout(() => process.exit(0), 5000);
      };

      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    });

  // localqa serve stop
  serve
    .command("stop")
    .description("Stop the running server")
    .action(async () => {
      const pid = await readPid();
      if (!pid) {
        console.log("No server PID file found.");
        return;
      }
      if (!isProcessRunning(pid)) {
        console.log(`Server process (PID ${pid}) is not running. Cleaning up PID file.`);
        await removePid();
        return;
      }
      process.kill(pid, "SIGTERM");
      console.log(`Sent SIGTERM to server (PID ${pid}).`);
      await removePid();
    });

  // localqa serve status
  serve
    .command("status")
    .description("Check if the server is running")
    .action(async () => {
      const pid = await readPid();
      if (!pid) {
        console.log("Server: not running (no PID file)");
        return;
      }
      if (isProcessRunning(pid)) {
        console.log(`Server: running (PID ${pid})`);
      } else {
        console.log(`Server: not running (stale PID ${pid})`);
        await removePid();
      }
    });

  // localqa serve install — launchd plist
  serve
    .command("install")
    .description("Install launchd plist for auto-start on login")
    .action(async () => {
      const config = (await createDeps()).config;

      // Resolve tsx path
      const tsxPath = path.join(
        process.cwd(),
        "node_modules",
        ".bin",
        "tsx",
      );
      const entryPath = path.join(process.cwd(), "src", "index.ts");

      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_NAME}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${tsxPath}</string>
    <string>${entryPath}</string>
    <string>serve</string>
    <string>--port</string>
    <string>${config.server.port}</string>
    <string>--host</string>
    <string>${config.server.host}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${process.cwd()}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${LOG_FILE}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_FILE}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
</dict>
</plist>`;

      await fs.mkdir(path.dirname(PLIST_PATH), { recursive: true });
      await fs.writeFile(PLIST_PATH, plist);
      console.log(`Wrote plist to ${PLIST_PATH}`);

      const { execSync } = await import("node:child_process");
      try {
        execSync(`launchctl load ${PLIST_PATH}`, { stdio: "inherit" });
        console.log("Loaded launchd service. Server will start on login.");
      } catch {
        console.error(
          "Failed to load launchd service. You may need to load it manually:",
        );
        console.error(`  launchctl load ${PLIST_PATH}`);
      }
    });

  // localqa serve uninstall
  serve
    .command("uninstall")
    .description("Uninstall launchd plist")
    .action(async () => {
      const { execSync } = await import("node:child_process");
      try {
        execSync(`launchctl unload ${PLIST_PATH}`, { stdio: "inherit" });
        console.log("Unloaded launchd service.");
      } catch {
        // May not be loaded
      }
      try {
        await fs.unlink(PLIST_PATH);
        console.log(`Removed ${PLIST_PATH}`);
      } catch {
        console.log("Plist file not found (already removed?).");
      }
    });
}
