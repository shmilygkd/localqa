import type { LMClient } from "./lm-client.js";
import type { Memory } from "./memory.js";
import { hybridSearch } from "./search.js";
import type { Storage } from "./storage.js";
import type { ChatMessage, LocalQAConfig, SearchResult } from "./types.js";

const SYSTEM_PROMPT = `You are a knowledgeable personal assistant powered by a local knowledge base.
You answer questions using the provided context from the user's documents and memories.
If the context doesn't contain enough information to answer, say so honestly.
Always cite the source file and line numbers when referencing specific documents.
Respond in the same language as the user's question.`;

// Rough token budget: ~1 token ≈ 4 chars. Reserve space for model output.
const MAX_CONTEXT_CHARS = 24_000; // ~6000 tokens for context (memories + docs)
const RESERVED_HISTORY_CHARS = 8_000; // ~2000 tokens for conversation history

export class RAGPipeline {
  private conversationHistory: ChatMessage[] = [];

  constructor(
    private lm: LMClient,
    private storage: Storage,
    private memory: Memory,
    private config: LocalQAConfig,
  ) {}

  async query(
    userMessage: string,
    opts?: { stream?: boolean; onChunk?: (text: string) => void },
  ): Promise<string> {
    // 1 & 2. Memory recall + Document retrieval (in parallel)
    const [memories, results] = await Promise.all([
      this.config.memory.autoRecall
        ? this.memory.recall(userMessage, 3, 0.3)
        : Promise.resolve([]),
      hybridSearch(userMessage, this.lm, this.storage, this.config.search),
    ]);

    let memoryContext = "";
    if (memories.length > 0) {
      const items = memories
        .map((m) => `- [${m.entry.category}] ${m.entry.text}`)
        .join("\n");
      memoryContext = `<relevant-memories>\nThe following memories may be relevant:\n${items}\n</relevant-memories>\n\n`;
    }

    let docContext = "";
    if (results.length > 0) {
      docContext = formatDocContext(results);
    }

    // Token budget: truncate doc context if too large
    let contextChars = memoryContext.length + docContext.length;
    if (contextChars > MAX_CONTEXT_CHARS && results.length > 0) {
      // Progressively remove lowest-scored results until within budget
      let truncatedResults = [...results];
      while (
        truncatedResults.length > 1 &&
        memoryContext.length + formatDocContext(truncatedResults).length >
          MAX_CONTEXT_CHARS
      ) {
        truncatedResults.pop();
      }
      docContext = formatDocContext(truncatedResults);
      contextChars = memoryContext.length + docContext.length;
    }

    // 3. Build messages
    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
    ];

    // Add context
    if (memoryContext || docContext) {
      const ctx = [memoryContext, docContext].filter(Boolean).join("\n");
      messages.push({ role: "system", content: ctx });
    }

    // Add conversation history (last 10 exchanges), trimmed by token budget
    let recentHistory = this.conversationHistory.slice(-20);
    let historyChars = recentHistory.reduce(
      (sum, m) => sum + m.content.length,
      0,
    );
    while (recentHistory.length > 2 && historyChars > RESERVED_HISTORY_CHARS) {
      recentHistory = recentHistory.slice(2); // drop oldest exchange
      historyChars = recentHistory.reduce(
        (sum, m) => sum + m.content.length,
        0,
      );
    }
    messages.push(...recentHistory);

    // Add current user message
    messages.push({ role: "user", content: userMessage });

    // 4. Generate response
    const response = await this.lm.chat(messages, {
      stream: opts?.stream,
      onChunk: opts?.onChunk,
    });

    // 5. Update conversation history
    this.conversationHistory.push(
      { role: "user", content: userMessage },
      { role: "assistant", content: response },
    );

    // 6. Auto-capture memory from user message (non-fatal)
    if (this.config.memory.autoCapture) {
      try {
        await this.memory.tryCapture(userMessage);
      } catch {
        // Memory capture failure should not crash the chat loop
      }
    }

    return response;
  }

  loadHistory(messages: ChatMessage[]): void {
    this.conversationHistory = [...messages];
  }

  clearHistory(): void {
    this.conversationHistory = [];
  }

  getHistory(): ChatMessage[] {
    return [...this.conversationHistory];
  }
}

function formatDocContext(results: SearchResult[]): string {
  const items = results.map((r, i) => {
    const loc = `${r.path}:${r.startLine}-${r.endLine}`;
    return `[${i + 1}] ${loc} (score: ${(r.score * 100).toFixed(0)}%)\n${r.snippet}`;
  });
  return `<knowledge-base>\nRelevant documents:\n\n${items.join("\n\n")}\n</knowledge-base>`;
}
