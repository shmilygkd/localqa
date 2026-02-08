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
    // 1. Memory recall
    let memoryContext = "";
    if (this.config.memory.autoRecall) {
      const memories = await this.memory.recall(userMessage, 3, 0.3);
      if (memories.length > 0) {
        const items = memories
          .map((m) => `- [${m.entry.category}] ${m.entry.text}`)
          .join("\n");
        memoryContext = `<relevant-memories>\nThe following memories may be relevant:\n${items}\n</relevant-memories>\n\n`;
      }
    }

    // 2. Document retrieval
    let docContext = "";
    const results = await hybridSearch(
      userMessage,
      this.lm,
      this.storage,
      this.config.search,
    );
    if (results.length > 0) {
      docContext = formatDocContext(results);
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

    // Add conversation history (last 10 exchanges)
    const recentHistory = this.conversationHistory.slice(-20);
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

    // 6. Auto-capture memory from user message
    if (this.config.memory.autoCapture) {
      await this.memory.tryCapture(userMessage);
    }

    return response;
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
