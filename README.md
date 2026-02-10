# LocalQA

**100% Local Personal Knowledge Assistant** powered by LM Studio + LanceDB

LocalQA is a privacy-first, fully local knowledge management system that runs entirely on your machine with zero external API calls. It combines vector search with full-text search to provide intelligent document retrieval and conversational AI capabilities.

## ✨ Key Features

- **🔒 Fully Local**: No cloud APIs, no data leaks - everything runs on your machine
- **🧠 Hybrid Search**: Combines semantic vector search (70%) with keyword matching (30%) for better accuracy
- **💬 Conversational Memory**: Automatically captures and recalls relevant conversation context
- **💾 Session Persistence**: Auto-save and resume chat sessions across restarts
- **📄 Multi-format Support**: Markdown, PDF, code files, and plain text
- **⚡ Real-time Sync**: File watcher with automatic incremental indexing
- **🎯 Smart Chunking**: Intelligent document segmentation with overlap for better context preservation
- **🔍 CLI Interface**: Simple command-line interface for all operations
- **🚀 Interactive Setup**: Guided `init` wizard for first-time configuration

## 🚀 Quick Start

### Prerequisites

1. **LM Studio** (or Ollama) running locally
2. **Node.js** v18+ and pnpm
3. Two models loaded in LM Studio:
   - Chat model (e.g., Gemma, Qwen, Llama)
   - Embedding model: `nomic-embed-text-v1.5` (768-dim, ~300MB)

### Installation

```bash
# Clone repository
git clone https://github.com/yourusername/localqa.git
cd localqa

# Install dependencies
pnpm install

# Interactive setup (recommended for first-time users)
npx tsx src/index.ts init

# Or configure manually
npx tsx src/index.ts config set lmStudio.chatModel google/gemma-3-27b
npx tsx src/index.ts config set knowledgeBase.paths /path/to/your/documents
npx tsx src/index.ts health
npx tsx src/index.ts index

# Start chatting!
npx tsx src/index.ts chat
```

## 📖 Usage

### Basic Commands

```bash
# Interactive setup wizard
npx tsx src/index.ts init

# Health check
npx tsx src/index.ts health

# View configuration
npx tsx src/index.ts config

# Index documents (incremental)
npx tsx src/index.ts index

# Rebuild index from scratch
npx tsx src/index.ts index --force

# Search knowledge base
npx tsx src/index.ts search "your query"

# Interactive chat with RAG
npx tsx src/index.ts chat

# Resume last chat session
npx tsx src/index.ts chat --resume

# Resume a specific session by ID
npx tsx src/index.ts chat --resume <session-id>

# View statistics
npx tsx src/index.ts status

# Memory management
npx tsx src/index.ts memory list
npx tsx src/index.ts memory search "query"
npx tsx src/index.ts memory forget <id>
```

### Chat Commands

Inside the chat REPL, the following slash commands are available:

| Command | Description |
|---------|-------------|
| `/quit` or `/exit` | Exit the chat |
| `/clear` | Clear conversation and start a new session |
| `/history` | Show current conversation history |
| `/sessions` | List recently saved sessions |

### Configuration

Configuration is stored in `~/.localqa/config.json`. Key settings:

```json
{
  "lmStudio": {
    "baseUrl": "http://localhost:1234/v1",
    "chatModel": "google/gemma-3-27b",
    "embeddingModel": "text-embedding-nomic-embed-text-v1.5@q8_0"
  },
  "knowledgeBase": {
    "paths": ["/path/to/documents"],
    "watchEnabled": true
  },
  "search": {
    "vectorWeight": 0.7,
    "textWeight": 0.3,
    "maxResults": 10
  }
}
```

Modify settings via CLI:

```bash
npx tsx src/index.ts config set lmStudio.chatModel <model-name>
npx tsx src/index.ts config set knowledgeBase.paths /new/path
```

## 🏗️ Architecture

```
User Query
  │
  ├─ Memory Recall ──── embed(query) → search memories
  │
  ├─ Document Search ── embed(query) → vector search ──┐
  │                     FTS query → keyword search ────┤
  │                     Hybrid merge (0.7 vec + 0.3 text)
  │
  ├─ Context Assembly ─ <memories> + <knowledge> + history
  │
  ├─ Streaming LLM ──── LM Studio /v1/chat/completions
  │
  ├─ History Update ─── conversationHistory.push()
  │
  └─ Memory Capture ─── Auto-detect & store important info
```

## 🛠️ Tech Stack

| Component | Technology | Purpose |
|-----------|-----------|---------|
| Runtime | Node.js + TypeScript | Core execution |
| LLM Server | LM Studio / Ollama | Local inference |
| Vector DB | LanceDB | Embeddings storage & search |
| Full-text Search | LanceDB FTS | Keyword matching |
| File Watching | chokidar | Real-time sync |
| PDF Parsing | pdfjs-dist | PDF document support |
| CLI | Commander.js | Command-line interface |
| Testing | Vitest | Unit tests (54 passing) |

## 📂 Project Structure

```
src/
├── index.ts              # CLI entry point
├── types.ts              # TypeScript types
├── config.ts             # Configuration management
├── lm-client.ts          # LM Studio client (chat + embeddings)
├── storage.ts            # LanceDB storage layer
├── conversation-store.ts # Chat session persistence (JSON files)
├── document-processor.ts # File parsing & chunking
├── search.ts             # Hybrid search implementation
├── rag.ts                # RAG pipeline orchestration
├── file-watcher.ts       # File system monitoring
├── memory.ts             # Conversation memory management
├── utils/
│   ├── hash.ts           # SHA256 utilities
│   ├── chunking.ts       # Document chunking algorithm
│   └── hybrid-merge.ts   # Hybrid search scoring
└── cli/                  # CLI command implementations
    ├── index.ts
    ├── init.ts           # Interactive setup wizard
    ├── chat.ts           # Chat REPL with session persistence
    ├── search.ts
    ├── index-cmd.ts
    ├── status.ts
    └── memory-cmd.ts
```

## 🔧 Development

```bash
# Type checking
npx tsc --noEmit

# Run tests
npx vitest run

# Run tests in watch mode
npx vitest

# Test coverage
npx vitest run --coverage
```

## 🎯 Key Implementation Details

### Hybrid Search

LocalQA uses a weighted combination of vector similarity and keyword matching:

- **70% semantic search**: Finds documents by meaning using embeddings
- **30% keyword search**: Finds exact term matches using full-text search
- Results are merged and ranked by combined score

### Memory System

Automatically captures important conversation context:

- **Auto-capture**: Detects preferences, decisions, entities, and facts
- **Auto-recall**: Retrieves relevant memories for each query
- **Deduplication**: Prevents storing duplicate information (95% similarity threshold)
- **Categories**: preference, decision, entity, fact, other

### Document Chunking

Intelligent text segmentation:

- Default: 400 tokens (~1600 chars) per chunk
- 80 tokens (~320 chars) overlap between chunks
- Preserves line boundaries for better readability
- SHA256-based chunk IDs for consistency

### Embedding Cache

Optimizes indexing performance:

- Caches embeddings by content hash (SHA256)
- Shared across files for identical content
- Persisted to `~/.localqa/data/embedding-cache.json`

## 🔐 Privacy & Security

- **No telemetry**: Zero tracking or analytics
- **No network calls**: Everything runs locally (except LM Studio API)
- **Your data stays yours**: Documents never leave your machine
- **Open source**: Fully auditable codebase

## ⚠️ Known Issues & Solutions

### Issue: Vector dimension mismatch

**Solution**: The code explicitly sets `encoding_format: "float"` to avoid OpenAI SDK's base64 default which LM Studio doesn't support. If you encounter dimension errors, rebuild the index:

```bash
npx tsx src/index.ts index --force
```

### Issue: Using Ollama instead of LM Studio

**Solution**: Ollama is compatible with OpenAI API. Update the base URL:

```bash
npx tsx src/index.ts config set lmStudio.baseUrl http://localhost:11434/v1
npx tsx src/index.ts config set lmStudio.embeddingModel nomic-embed-text
npx tsx src/index.ts config set lmStudio.chatModel <your-ollama-model>
npx tsx src/index.ts index --force
```

## 🗺️ Roadmap

- [x] Persistent chat history with session management
- [x] Interactive setup wizard (`init` command)
- [ ] Web UI (optional)
- [ ] Support for Office documents (Word, Excel, PowerPoint)
- [ ] OCR for images and scanned PDFs
- [ ] Multi-workspace support
- [ ] Export/import knowledge base
- [ ] Advanced search filters (by file type, date, etc.)

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## 📄 License

MIT License - see LICENSE file for details

## 🙏 Acknowledgments

This project draws inspiration and patterns from [OpenClaw](https://github.com/openclaw/openclaw), particularly:

- Document chunking algorithm
- Hybrid search scoring
- Memory capture rules
- LanceDB lazy initialization pattern

## 📬 Contact

For issues, questions, or suggestions, please open an issue on GitHub.

---

**Made with ❤️ for privacy-conscious knowledge workers**
