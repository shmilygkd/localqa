import { getPreferenceValues } from "@raycast/api";
import type {
  ChatResponse,
  HealthResponse,
  MemoryItem,
  Preferences,
  SearchResult,
  StatusResponse,
} from "../types/index.js";

function getBaseUrl(): string {
  const prefs = getPreferenceValues<Preferences>();
  return (prefs.serverUrl || "http://127.0.0.1:19820").replace(/\/$/, "");
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getBaseUrl()}${path}`;
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text();
    let message: string;
    try {
      message = JSON.parse(body).error ?? body;
    } catch {
      message = body;
    }
    throw new Error(`HTTP ${res.status}: ${message}`);
  }
  return res.json() as Promise<T>;
}

export async function health(): Promise<HealthResponse> {
  return fetchJson("/api/health");
}

export async function search(
  query: string,
  limit = 10,
): Promise<SearchResult[]> {
  const params = new URLSearchParams({ q: query, n: String(limit) });
  const data = await fetchJson<{ results: SearchResult[] }>(
    `/api/search?${params}`,
  );
  return data.results;
}

export async function chat(message: string): Promise<string> {
  const data = await fetchJson<ChatResponse>("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, stream: false }),
  });
  return data.response;
}

export async function chatStream(
  message: string,
  onChunk: (chunk: string) => void,
): Promise<string> {
  const url = `${getBaseUrl()}/api/chat`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, stream: true }),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error("No response body");
  }

  const decoder = new TextDecoder();
  let fullResponse = "";
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const json = line.slice(6);
      try {
        const data = JSON.parse(json);
        if (data.done) {
          fullResponse = data.response;
        } else if (data.chunk) {
          onChunk(data.chunk);
        }
      } catch {
        // skip malformed
      }
    }
  }

  return fullResponse;
}

export async function clearChat(): Promise<void> {
  await fetchJson("/api/chat/clear", { method: "POST" });
}

export async function status(): Promise<StatusResponse> {
  return fetchJson("/api/status");
}

export async function searchMemories(
  query: string,
  limit = 5,
): Promise<MemoryItem[]> {
  const params = new URLSearchParams({ q: query, n: String(limit) });
  const data = await fetchJson<{ memories: MemoryItem[] }>(
    `/api/memories/search?${params}`,
  );
  return data.memories;
}

export async function deleteMemory(id: string): Promise<void> {
  await fetchJson(`/api/memories/${id}`, { method: "DELETE" });
}

export async function isServerRunning(): Promise<boolean> {
  try {
    await health();
    return true;
  } catch {
    return false;
  }
}
