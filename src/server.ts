import http from "node:http";
import type { LMClient } from "./lm-client.js";
import type { Storage } from "./storage.js";
import type { Memory } from "./memory.js";
import type { LocalQAConfig } from "./types.js";
import { RAGPipeline } from "./rag.js";
import { hybridSearch } from "./search.js";

type ServerDeps = {
  lm: LMClient;
  storage: Storage;
  memory: Memory;
  config: LocalQAConfig;
};

function parseUrl(url: string): { pathname: string; params: URLSearchParams } {
  const parsed = new URL(url, "http://localhost");
  return { pathname: parsed.pathname, params: parsed.searchParams };
}

function jsonResponse(
  res: http.ServerResponse,
  data: unknown,
  status = 200,
): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify(data));
}

function errorResponse(
  res: http.ServerResponse,
  message: string,
  status = 500,
): void {
  jsonResponse(res, { error: message }, status);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

export function createServer(deps: ServerDeps): http.Server {
  const { lm, storage, memory, config } = deps;
  const rag = new RAGPipeline(lm, storage, memory, config);

  const server = http.createServer(async (req, res) => {
    // CORS preflight
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    const { pathname, params } = parseUrl(req.url ?? "/");

    try {
      // GET /api/health
      if (pathname === "/api/health" && req.method === "GET") {
        const ping = await lm.ping();
        jsonResponse(res, {
          ok: ping.ok,
          models: ping.models,
          chatModel: config.lmStudio.chatModel,
          embeddingModel: config.lmStudio.embeddingModel,
        });
        return;
      }

      // GET /api/search?q=...&n=...
      if (pathname === "/api/search" && req.method === "GET") {
        const q = params.get("q");
        if (!q) {
          errorResponse(res, "Missing query parameter: q", 400);
          return;
        }
        const n = parseInt(params.get("n") ?? "10", 10);
        const searchConfig = { ...config.search, maxResults: n };
        const results = await hybridSearch(q, lm, storage, searchConfig);
        jsonResponse(res, { results });
        return;
      }

      // POST /api/chat
      if (pathname === "/api/chat" && req.method === "POST") {
        const body = JSON.parse(await readBody(req));
        const message = body.message;
        if (!message || typeof message !== "string") {
          errorResponse(res, "Missing or invalid field: message", 400);
          return;
        }

        const stream = body.stream === true;

        if (stream) {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            "Access-Control-Allow-Origin": "*",
          });

          const response = await rag.query(message, {
            stream: true,
            onChunk: (chunk) => {
              res.write(`data: ${JSON.stringify({ chunk })}\n\n`);
            },
          });

          res.write(
            `data: ${JSON.stringify({ done: true, response })}\n\n`,
          );
          res.end();
        } else {
          const response = await rag.query(message);
          jsonResponse(res, { response });
        }
        return;
      }

      // POST /api/chat/clear
      if (pathname === "/api/chat/clear" && req.method === "POST") {
        rag.clearHistory();
        jsonResponse(res, { ok: true });
        return;
      }

      // GET /api/status
      if (pathname === "/api/status" && req.method === "GET") {
        const fileIndex = storage.getFileIndex();
        const fileCount = Object.keys(fileIndex).length;
        let chunkCount = 0;
        let memoryCount = 0;
        try {
          chunkCount = await storage.countChunks();
          memoryCount = await storage.countMemories();
        } catch {
          // DB may not be initialized
        }

        jsonResponse(res, {
          filesIndexed: fileCount,
          chunkCount,
          memoryCount,
          chatModel: config.lmStudio.chatModel || null,
          embeddingModel: config.lmStudio.embeddingModel,
          knowledgePaths: config.knowledgeBase.paths,
          watchEnabled: config.knowledgeBase.watchEnabled,
        });
        return;
      }

      // GET /api/memories/search?q=...&n=...
      if (pathname === "/api/memories/search" && req.method === "GET") {
        const q = params.get("q");
        if (!q) {
          errorResponse(res, "Missing query parameter: q", 400);
          return;
        }
        const n = parseInt(params.get("n") ?? "5", 10);
        const results = await memory.recall(q, n, 0.1);
        const memories = results.map((r) => ({
          id: r.entry.id,
          text: r.entry.text,
          category: r.entry.category,
          importance: r.entry.importance,
          createdAt: r.entry.createdAt,
          score: r.score,
        }));
        jsonResponse(res, { memories });
        return;
      }

      // DELETE /api/memories/:id
      const memoryDeleteMatch = pathname.match(
        /^\/api\/memories\/([0-9a-f-]+)$/,
      );
      if (memoryDeleteMatch && req.method === "DELETE") {
        const id = memoryDeleteMatch[1]!;
        await memory.forget(id);
        jsonResponse(res, { ok: true });
        return;
      }

      // 404
      errorResponse(res, `Not found: ${req.method} ${pathname}`, 404);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[server] Error handling ${req.method} ${pathname}:`, message);
      errorResponse(res, message);
    }
  });

  return server;
}
