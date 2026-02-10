import OpenAI from "openai";
import type { LocalQAConfig } from "./types.js";
import type { ChatMessage } from "./types.js";

/**
 * Sanitize and L2-normalize an embedding vector.
 * Ported from OpenClaw's sanitizeAndNormalizeEmbedding.
 */
function sanitizeAndNormalize(vec: number[]): number[] {
  const sanitized = vec.map((v) => (Number.isFinite(v) ? v : 0));
  const magnitude = Math.sqrt(
    sanitized.reduce((sum, v) => sum + v * v, 0),
  );
  if (magnitude < 1e-10) {
    return sanitized;
  }
  return sanitized.map((v) => v / magnitude);
}

export class LMClient {
  private client: OpenAI;
  private chatModel: string;
  private embeddingModel: string;

  constructor(config: LocalQAConfig["lmStudio"]) {
    this.client = new OpenAI({
      baseURL: config.baseUrl,
      apiKey: "lm-studio", // LM Studio doesn't need a real key
    });
    this.chatModel = config.chatModel;
    this.embeddingModel = config.embeddingModel;
  }

  async embed(text: string): Promise<number[]> {
    const response = await this.client.embeddings.create({
      model: this.embeddingModel,
      input: text,
      // LM Studio doesn't support base64 encoding; the OpenAI SDK defaults
      // to base64 and silently corrupts the result (wrong dim, all zeros).
      encoding_format: "float",
    });
    const raw = response.data[0]!.embedding;
    return sanitizeAndNormalize(raw);
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }
    const BATCH_SIZE = 50;
    const allResults: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const response = await this.client.embeddings.create({
        model: this.embeddingModel,
        input: batch,
        encoding_format: "float",
      });
      const sorted = response.data
        .sort((a, b) => a.index - b.index)
        .map((d) => sanitizeAndNormalize(d.embedding));
      allResults.push(...sorted);
    }
    return allResults;
  }

  async chat(
    messages: ChatMessage[],
    opts?: { stream?: boolean; onChunk?: (text: string) => void },
  ): Promise<string> {
    if (opts?.stream && opts.onChunk) {
      const stream = await this.client.chat.completions.create({
        model: this.chatModel,
        messages,
        stream: true,
      });
      let full = "";
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content ?? "";
        if (delta) {
          full += delta;
          opts.onChunk(delta);
        }
      }
      return full;
    }

    const response = await this.client.chat.completions.create({
      model: this.chatModel,
      messages,
    });
    return response.choices[0]?.message?.content ?? "";
  }

  /**
   * Detect the embedding dimension by making a test call.
   * Caches the result for subsequent calls.
   */
  private cachedDim: number | null = null;
  async getEmbeddingDim(): Promise<number> {
    if (this.cachedDim) {
      return this.cachedDim;
    }
    const vec = await this.embed("dimension probe");
    this.cachedDim = vec.length;
    return this.cachedDim;
  }

  async ping(): Promise<{ ok: boolean; models: string[] }> {
    try {
      const models = await this.client.models.list();
      const ids = [];
      for await (const m of models) {
        ids.push(m.id);
      }
      return { ok: true, models: ids };
    } catch {
      return { ok: false, models: [] };
    }
  }
}
